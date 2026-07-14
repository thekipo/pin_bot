import hashlib
import hmac
import logging
import time
from urllib.parse import parse_qsl

from aiogram import Bot
from fastapi import HTTPException

from app.config import settings

logger = logging.getLogger(__name__)

SUBSCRIPTION_CACHE_TTL_SECONDS = 300
_subscription_cache: dict[int, tuple[bool, str | None, float]] = {}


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


async def check_subscription(bot: Bot, user_id: int) -> tuple[bool, str | None]:
    cached = _subscription_cache.get(user_id)
    now = time.monotonic()
    if cached and cached[2] > now:
        return cached[0], cached[1]

    try:
        member = await bot.get_chat_member(chat_id=settings.channel_id, user_id=user_id)
        is_ok = member.status in {"member", "administrator", "creator"}
        reason = None if is_ok else f"status={member.status}"
    except Exception as exc:
        logger.warning("Subscription check failed for user_id=%s: %s", user_id, exc)
        return False, str(exc)

    _subscription_cache[user_id] = (is_ok, reason, now + SUBSCRIPTION_CACHE_TTL_SECONDS)
    return is_ok, reason


def parse_and_validate_init_data(init_data: str) -> dict:
    pairs = dict(parse_qsl(init_data, keep_blank_values=True))
    received_hash = pairs.pop("hash", None)
    if not received_hash:
        raise HTTPException(status_code=401, detail="Missing hash in initData")

    data_check_string = "\n".join(f"{k}={v}" for k, v in sorted(pairs.items()))
    secret_key = hmac.new(b"WebAppData", settings.bot_token.encode(), hashlib.sha256).digest()
    calculated_hash = hmac.new(secret_key, data_check_string.encode(), hashlib.sha256).hexdigest()

    if not hmac.compare_digest(calculated_hash, received_hash):
        raise HTTPException(status_code=401, detail="Invalid initData signature")

    return pairs
