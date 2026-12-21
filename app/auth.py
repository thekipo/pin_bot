import hashlib
import hmac
import json
import logging
import time
from urllib.parse import parse_qsl

from aiogram import Bot
from fastapi import HTTPException

from app.config import settings

logger = logging.getLogger(__name__)

SUBSCRIPTION_CACHE_TTL_SECONDS = 300
# Failed Telegram checks are negatively cached for a short window so a client
# cannot trigger an unbounded number of getChatMember calls (a hard outage must
# not turn /api/me into a Telegram API flood). refresh=1 can still retry once
# the force-refresh throttle below has elapsed.
SUBSCRIPTION_FAILURE_CACHE_TTL_SECONDS = 5
SUBSCRIPTION_CACHE_MAX_ENTRIES = 1000
# Forced /api/me?refresh=1 checks are throttled per user so a client cannot
# hammer Telegram's getChatMember method. Normal requests stay cached.
FORCE_REFRESH_MIN_INTERVAL_SECONDS = 2.0
SUBSCRIPTION_CHECK_ERROR_REASON = "subscription_check_failed"
MAX_INIT_DATA_LENGTH = 65536

_subscription_cache: dict[int, tuple[bool, str | None, float]] = {}
_force_refresh_timestamps: dict[int, float] = {}


class AuthContext:
    def __init__(
        self,
        user_id: int,
        username: str | None,
        first_name: str | None,
        last_name: str | None,
        is_admin: bool,
        is_subscriber: bool,
        subscription_reason: str | None = None,
    ):
        self.user_id = user_id
        self.username = username
        self.first_name = first_name
        self.last_name = last_name
        self.is_admin = is_admin
        self.is_subscriber = is_subscriber
        self.subscription_reason = subscription_reason

    @property
    def has_access(self) -> bool:
        """Admins keep content access even if they are not channel members."""
        return self.is_subscriber or self.is_admin


def _prune_subscription_cache(now: float) -> None:
    expired = [user_id for user_id, (_, _, expires_at) in _subscription_cache.items() if expires_at <= now]
    for user_id in expired:
        _subscription_cache.pop(user_id, None)
    if len(_subscription_cache) >= SUBSCRIPTION_CACHE_MAX_ENTRIES:
        overflow = len(_subscription_cache) - SUBSCRIPTION_CACHE_MAX_ENTRIES + 1
        oldest = sorted(_subscription_cache.items(), key=lambda item: item[1][2])[:overflow]
        for user_id, _ in oldest:
            _subscription_cache.pop(user_id, None)

    stale_force = [
        user_id
        for user_id, checked_at in _force_refresh_timestamps.items()
        if now - checked_at > FORCE_REFRESH_MIN_INTERVAL_SECONDS * 10
    ]
    for user_id in stale_force:
        _force_refresh_timestamps.pop(user_id, None)
    if len(_force_refresh_timestamps) > SUBSCRIPTION_CACHE_MAX_ENTRIES:
        for user_id in list(_force_refresh_timestamps)[: len(_force_refresh_timestamps) - SUBSCRIPTION_CACHE_MAX_ENTRIES]:
            _force_refresh_timestamps.pop(user_id, None)


async def check_subscription(bot: Bot, user_id: int, force: bool = False) -> tuple[bool, str | None]:
    now = time.monotonic()
    cached = _subscription_cache.get(user_id)
    if not force and cached and cached[2] > now:
        return cached[0], cached[1]
    if force:
        last_force = _force_refresh_timestamps.get(user_id)
        if last_force is not None and now - last_force < FORCE_REFRESH_MIN_INTERVAL_SECONDS:
            if cached is not None:
                return cached[0], cached[1]
            # Cache was pruned but a check just ran; do not hit Telegram again
            # inside the throttle window.
            return False, SUBSCRIPTION_CHECK_ERROR_REASON
        _force_refresh_timestamps[user_id] = now

    try:
        member = await bot.get_chat_member(chat_id=settings.channel_id, user_id=user_id)
    except Exception:
        # Never expose raw Telegram/network errors to the client.
        logger.warning("Subscription check failed for user_id=%s", user_id, exc_info=True)
        now = time.monotonic()
        _prune_subscription_cache(now)
        _subscription_cache[user_id] = (
            False,
            SUBSCRIPTION_CHECK_ERROR_REASON,
            now + SUBSCRIPTION_FAILURE_CACHE_TTL_SECONDS,
        )
        # Treat a failed check (normal or forced) as the start of the throttle
        # window: an immediate refresh=1 must reuse the negative cache instead
        # of calling Telegram again within FORCE_REFRESH_MIN_INTERVAL_SECONDS.
        _force_refresh_timestamps[user_id] = now
        return False, SUBSCRIPTION_CHECK_ERROR_REASON

    member_status = getattr(member, "status", None)
    status_value = getattr(member_status, "value", member_status)
    if not isinstance(status_value, str) or not status_value or len(status_value) > 32:
        status_value = "unknown"
    is_ok = status_value in {"member", "administrator", "creator"}
    reason = None if is_ok else f"status={status_value}"

    now = time.monotonic()
    _prune_subscription_cache(now)
    _subscription_cache[user_id] = (is_ok, reason, now + SUBSCRIPTION_CACHE_TTL_SECONDS)
    return is_ok, reason


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(status_code=401, detail=detail)


def _parse_init_data_pairs(init_data: str) -> dict[str, str]:
    if not isinstance(init_data, str) or not init_data.strip():
        raise _unauthorized("Missing initData")
    if len(init_data) > MAX_INIT_DATA_LENGTH:
        raise _unauthorized("initData is too large")
    pairs: dict[str, str] = {}
    # Telegram signs each key exactly once; reject duplicate keys because
    # dict(parse_qsl(...)) would silently keep only the last value.
    for key, value in parse_qsl(init_data, keep_blank_values=True, strict_parsing=False):
        if key in pairs:
            raise _unauthorized("Duplicate key in initData")
        pairs[key] = value
    return pairs


def _validate_auth_date(pairs: dict[str, str]) -> None:
    raw_auth_date = pairs.get("auth_date")
    if raw_auth_date is None or raw_auth_date == "":
        raise _unauthorized("Missing auth_date in initData")
    # Unicode digits (e.g. superscripts) pass str.isdigit() but can crash
    # int(); require plain ASCII decimal digits. Bound the length before int()
    # as well so a huge signed value cannot trigger int() conversion limits
    # (or a 500) and 12 digits is already far beyond any plausible timestamp.
    if (
        len(raw_auth_date) > 12
        or not raw_auth_date.isascii()
        or not raw_auth_date.isdigit()
    ):
        raise _unauthorized("Invalid auth_date in initData")
    auth_date = int(raw_auth_date)
    now = int(time.time())
    max_age = int(settings.init_data_max_age_seconds)
    max_future_skew = int(settings.init_data_max_future_skew_seconds)
    if auth_date > now + max_future_skew:
        raise _unauthorized("initData auth_date is in the future")
    if now - auth_date > max_age:
        raise _unauthorized("initData has expired")


def _extract_user(pairs: dict[str, str]) -> dict:
    raw_user = pairs.get("user")
    if not raw_user:
        raise _unauthorized("Missing user in initData")
    try:
        user_data = json.loads(raw_user)
    except (json.JSONDecodeError, TypeError, ValueError):
        raise _unauthorized("Invalid user payload in initData") from None
    if not isinstance(user_data, dict):
        raise _unauthorized("Invalid user payload in initData")
    user_id = user_data.get("id")
    if isinstance(user_id, bool) or not isinstance(user_id, int) or user_id <= 0:
        raise _unauthorized("Invalid user id in initData")
    for field in ("username", "first_name", "last_name"):
        value = user_data.get(field)
        if value is not None and not isinstance(value, str):
            raise _unauthorized("Invalid user payload in initData")
    return user_data


def extract_user_from_init_data(pairs: dict) -> dict:
    """Return the validated Telegram user payload from parsed initData."""
    return _extract_user(pairs)


def parse_and_validate_init_data(init_data: str) -> dict:
    pairs = _parse_init_data_pairs(init_data)
    received_hash = pairs.pop("hash", None)
    if not received_hash:
        raise _unauthorized("Missing hash in initData")
    if len(received_hash) != 64:
        raise _unauthorized("Invalid initData signature")

    data_check_string = "\n".join(f"{k}={v}" for k, v in sorted(pairs.items()))
    secret_key = hmac.new(b"WebAppData", settings.bot_token.encode(), hashlib.sha256).digest()
    calculated_hash = hmac.new(secret_key, data_check_string.encode(), hashlib.sha256).hexdigest()

    if not hmac.compare_digest(calculated_hash, received_hash):
        raise _unauthorized("Invalid initData signature")

    _validate_auth_date(pairs)
    _extract_user(pairs)
    return pairs
