import asyncio
import hashlib
import hmac
import io
import json
import re
import sqlite3
import time
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qsl, urlencode

import pytest
from PIL import Image
from starlette.testclient import TestClient

from app import auth as auth_module
from app import bot as bot_module
from app import db as db_module
from app import main as main_module
from app.config import settings
from app.main import app

ADMIN_ID = 1001
REGULAR_ID = 2002
SUBSCRIBER_ID = 3003

EXPECTED_CSP = (
    "default-src 'self'; "
    "script-src 'self' https://telegram.org; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob: https:; "
    "font-src 'self' data: https:; "
    "connect-src 'self'; "
    "frame-src https://telegram.org; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "form-action 'self'; "
    "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org"
)


# ---------------------------------------------------------------------------
# Auth helpers
# ---------------------------------------------------------------------------


def sign_init_pairs(pairs: dict[str, str]) -> str:
    data_check_string = "\n".join(f"{key}={value}" for key, value in sorted(pairs.items()))
    secret_key = hmac.new(b"WebAppData", settings.bot_token.encode(), hashlib.sha256).digest()
    digest = hmac.new(secret_key, data_check_string.encode(), hashlib.sha256).hexdigest()
    return urlencode({**pairs, "hash": digest})


def make_init_data(
    user_id: int = ADMIN_ID,
    *,
    auth_date: int | str | None = None,
    include_auth_date: bool = True,
    user_extra: dict | None = None,
    raw_user: str | None = None,
    pairs_extra: dict | None = None,
    omit_user: bool = False,
) -> str:
    if raw_user is None:
        user_data = {"id": user_id, "first_name": "Test", "username": f"user{user_id}"}
        if user_extra:
            user_data.update(user_extra)
        raw_user = json.dumps(user_data, separators=(",", ":"))
    pairs: dict[str, str] = {}
    if not omit_user:
        pairs["user"] = raw_user
    if include_auth_date:
        pairs["auth_date"] = str(int(time.time()) if auth_date is None else auth_date)
    if pairs_extra:
        pairs.update({key: str(value) for key, value in pairs_extra.items()})
    return sign_init_pairs(pairs)


def auth_headers(init_data: str) -> dict[str, str]:
    return {"X-Telegram-Init-Data": init_data}


def headers_for(user_id: int = ADMIN_ID, **kwargs) -> dict[str, str]:
    return auth_headers(make_init_data(user_id, **kwargs))


def tamper_query(init_data: str, key: str, value: str) -> str:
    pairs = dict(parse_qsl(init_data, keep_blank_values=True))
    pairs[key] = value
    return urlencode(pairs)


def settings_payload(**overrides) -> dict:
    payload = {
        "app_title": "Test App",
        "locked_title": "Доступ закрыт",
        "locked_text": "Вступите в канал",
        "join_button_text": "Вступить",
        "recheck_button_text": "Я вступил",
        "categories_title": "Категории",
        "item_count_label": "Пунктов",
        "items_section_title": "Пункты",
        "favorites_button_text": "Избранное",
        "favorites_back_text": "Назад",
        "favorites_title_text": "Избранные пункты",
        "favorites_empty_text": "Пусто",
        "back_to_categories_text": "← Назад",
        "tag_filters_title": "Теги",
        "tag_all_text": "Все",
        "body_font_choice": "manrope",
        "body_font_label": "",
        "body_font_url": None,
        "heading_font_choice": "manrope",
        "heading_font_label": "",
        "heading_font_url": None,
        "category_not_found_text": "Категория не найдена",
        "category_banner_empty_text": "Баннер",
        "category_description_empty_text": "Описание",
        "item_description_empty_text": "Без описания",
        "no_items_filtered_text": "Нет пунктов",
        "category_card_photo_hint_text": "Фон",
        "item_photo_hint_text": "Фото",
        "progress_label_text": "Прогресс",
        "progress_page_title_text": "Прогресс чтения",
        "progress_page_meta_text": "Вы просмотрели {viewed} из {total}",
        "progress_card_meta_text": "Прогресс: {viewed}/{total}",
        "show_progress_enabled": True,
        "show_tags_enabled": True,
        "admin_toggle_text": "Админ-режим",
        "admin_title": "Управление",
        "create_category_button_text": "Добавить категорию",
        "create_item_button_text": "Добавить пункт",
        "main_background_image": None,
    }
    payload.update(overrides)
    return payload


OLD_FRONTEND_SETTINGS_KEYS = (
    "app_title",
    "locked_title",
    "locked_text",
    "join_button_text",
    "recheck_button_text",
    "categories_title",
    "item_count_label",
    "items_section_title",
    "favorites_button_text",
    "favorites_title_text",
    "back_to_categories_text",
    "tag_filters_title",
    "tag_all_text",
    "progress_label_text",
    "progress_page_title_text",
    "body_font_choice",
    "body_font_label",
    "body_font_url",
    "heading_font_choice",
    "heading_font_label",
    "heading_font_url",
    "show_progress_enabled",
    "show_tags_enabled",
    "admin_title",
    "main_background_image",
)


# ---------------------------------------------------------------------------
# Upload helpers
# ---------------------------------------------------------------------------


def make_image_bytes(fmt: str, *, mode: str = "RGB", size=(8, 8), **save_kwargs) -> bytes:
    if mode == "RGB":
        color = save_kwargs.pop("color", (200, 30, 30))
    elif mode == "RGBA":
        color = save_kwargs.pop("color", (200, 30, 30, 255))
    else:
        color = save_kwargs.pop("color", 128)
    img = Image.new(mode, size, color)
    buffer = io.BytesIO()
    img.save(buffer, format=fmt, **save_kwargs)
    return buffer.getvalue()


def make_animated_image(fmt: str) -> bytes:
    frames = [
        Image.new("RGBA", (8, 8), (255, 0, 0, 255)),
        Image.new("RGBA", (8, 8), (0, 255, 0, 255)),
    ]
    buffer = io.BytesIO()
    kwargs = {"save_all": True, "append_images": frames[1:], "duration": [100, 100], "loop": 0}
    if fmt == "GIF":
        kwargs["disposal"] = 2
    frames[0].save(buffer, format=fmt, **kwargs)
    return buffer.getvalue()


def make_ttf() -> bytes:
    return b"\x00\x01\x00\x00" + (1).to_bytes(2, "big") + b"\x00" * 6 + b"\x00" * 16


def make_woff() -> bytes:
    data = bytearray(44)
    data[0:4] = b"wOFF"
    data[4:8] = b"OTTO"
    data[8:12] = (44).to_bytes(4, "big")
    return bytes(data)


def make_woff2() -> bytes:
    data = bytearray(48)
    data[0:4] = b"wOF2"
    data[4:8] = b"\x00\x01\x00\x00"
    data[8:12] = (48).to_bytes(4, "big")
    return bytes(data)


def assert_security_headers(response) -> None:
    assert response.headers["Content-Security-Policy"] == EXPECTED_CSP
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert response.headers["Referrer-Policy"] == "same-origin"
    assert "camera=()" in response.headers["Permissions-Policy"]
    assert "microphone=()" in response.headers["Permissions-Policy"]


# ---------------------------------------------------------------------------
# Auth and /api/me
# ---------------------------------------------------------------------------


def test_me_valid_init_data_and_response_shape(client, fake_bot):
    response = client.get("/api/me", headers=headers_for(ADMIN_ID))
    assert response.status_code == 200
    data = response.json()
    assert data["user_id"] == ADMIN_ID
    assert data["username"] == f"user{ADMIN_ID}"
    assert data["display_name"] == "Test"
    assert data["is_admin"] is True
    assert data["is_subscriber"] is True
    assert data["has_access"] is True
    assert data["subscription_reason"] is None
    assert data["channel_id"] == "@test_channel"
    assert set(data) == {
        "user_id",
        "username",
        "first_name",
        "last_name",
        "display_name",
        "is_admin",
        "is_subscriber",
        "has_access",
        "subscription_reason",
        "channel_id",
    }
    assert fake_bot.calls == [("@test_channel", ADMIN_ID)]


def test_me_display_name_variants(client):
    response = client.get(
        "/api/me",
        headers=headers_for(REGULAR_ID, user_extra={"first_name": "Ivan", "last_name": "Petrov"}),
    )
    assert response.status_code == 200
    assert response.json()["display_name"] == "Ivan Petrov"

    response = client.get(
        "/api/me",
        headers=headers_for(SUBSCRIBER_ID, raw_user=json.dumps({"id": SUBSCRIBER_ID, "username": "solo"})),
    )
    assert response.status_code == 200
    assert response.json()["display_name"] == "@solo"

    response = client.get(
        "/api/me",
        headers=headers_for(REGULAR_ID, raw_user=json.dumps({"id": REGULAR_ID})),
    )
    assert response.status_code == 200
    assert response.json()["display_name"] == f"ID {REGULAR_ID}"


def test_auth_rejects_missing_and_invalid_signature(client):
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/me", headers={"X-Telegram-Init-Data": "garbage"}).status_code == 401

    valid = make_init_data(ADMIN_ID)
    tampered = tamper_query(valid, "user", json.dumps({"id": ADMIN_ID, "first_name": "Evil"}))
    assert client.get("/api/me", headers=auth_headers(tampered)).status_code == 401
    assert client.get("/api/me", headers=auth_headers(tamper_query(valid, "hash", "0" * 64))).status_code == 401

    pairs = dict(parse_qsl(valid, keep_blank_values=True))
    pairs.pop("hash")
    missing_hash = urlencode(pairs)
    assert client.get("/api/me", headers=auth_headers(missing_hash)).status_code == 401

    no_user = sign_init_pairs({"auth_date": str(int(time.time()))})
    assert client.get("/api/me", headers=auth_headers(no_user)).status_code == 401


def test_auth_rejects_duplicate_query_keys(client):
    valid = make_init_data(ADMIN_ID)
    duplicate_auth_date = valid + "&auth_date=" + str(int(time.time()))
    duplicate_user = valid + "&user=" + json.dumps({"id": REGULAR_ID})
    duplicate_hash = valid + "&hash=" + "0" * 64
    for init_data in (duplicate_auth_date, duplicate_user, duplicate_hash):
        assert client.get("/api/me", headers=auth_headers(init_data)).status_code == 401


def test_auth_rejects_bad_auth_date(client):
    now = int(time.time())
    bad_cases = [
        make_init_data(ADMIN_ID, include_auth_date=False),
        make_init_data(ADMIN_ID, auth_date="abc"),
        make_init_data(ADMIN_ID, auth_date="1.5"),
        make_init_data(ADMIN_ID, auth_date="-1"),
        make_init_data(ADMIN_ID, auth_date="²"),  # Unicode digit: must be 401, not 500
        make_init_data(ADMIN_ID, auth_date="1" * 13),  # >12 ASCII digits: reject before int()
        make_init_data(ADMIN_ID, auth_date="9" * 5000),  # would hit CPython int() digit limit
        make_init_data(ADMIN_ID, auth_date=now - 86400 - 10),
        make_init_data(ADMIN_ID, auth_date=now + 3600),
    ]
    for init_data in bad_cases:
        response = client.get("/api/me", headers=auth_headers(init_data))
        assert response.status_code == 401, response.text

    # Slightly old (within TTL) and slight future skew (within 60s) are accepted.
    assert client.get("/api/me", headers=headers_for(ADMIN_ID, auth_date=now - 3600)).status_code == 200
    assert client.get("/api/me", headers=headers_for(ADMIN_ID, auth_date=now + 30)).status_code == 200


def test_auth_rejects_malformed_user_payloads(client):
    bad_users = [
        "{not-json",
        "[]",
        "null",
        json.dumps({"first_name": "NoId"}),
        json.dumps({"id": "123"}),
        json.dumps({"id": True}),
        json.dumps({"id": 0}),
        json.dumps({"id": 2002, "username": 123}),
    ]
    for raw_user in bad_users:
        init_data = make_init_data(ADMIN_ID, raw_user=raw_user)
        response = client.get("/api/me", headers=auth_headers(init_data))
        assert response.status_code == 401, (raw_user, response.status_code, response.text)


def test_dev_mode_fallback_restricted_to_direct_local_requests(make_client):
    settings.dev_mode = True

    local = make_client("127.0.0.1", "http://127.0.0.1:8000")
    response = local.get("/api/me")
    assert response.status_code == 200
    data = response.json()
    assert data["user_id"] == settings.dev_user_id
    assert data["is_admin"] is True
    assert data["is_subscriber"] is True
    assert data["has_access"] is True

    localhost = make_client("testclient", "http://localhost:8000")
    assert localhost.get("/api/me").status_code == 200

    # Default TestClient (client "testclient", Host "testserver") still works.
    default_client = make_client()
    assert default_client.get("/api/me").status_code == 200

    remote = make_client("203.0.113.10", "http://127.0.0.1:8000")
    assert remote.get("/api/me").status_code == 401

    # Reverse proxy on loopback: forwarding headers must disable the fallback.
    proxied = make_client("127.0.0.1", "http://127.0.0.1:8000")
    for header_name in ("X-Forwarded-For", "X-Real-IP", "Forwarded", "CF-Connecting-IP", "True-Client-IP"):
        response = proxied.get("/api/me", headers={header_name: "203.0.113.10"})
        assert response.status_code == 401, header_name

    # Public Host header (reverse proxy preserving Host) must disable fallback.
    public_host = make_client("127.0.0.1", "http://pinbot.example.com")
    assert public_host.get("/api/me").status_code == 401

    weird_host = make_client("127.0.0.1", "http://testserver")
    assert weird_host.get("/api/me").status_code == 401

    # An invalid initData header must never fall back to dev admin.
    assert local.get("/api/me", headers={"X-Telegram-Init-Data": "garbage"}).status_code == 401

    # Valid initData still works from a non-loopback client.
    response = remote.get("/api/me", headers=headers_for(ADMIN_ID))
    assert response.status_code == 200
    assert response.json()["user_id"] == ADMIN_ID

    assert main_module._is_loopback_host("127.0.0.1")
    assert main_module._is_loopback_host("::1")
    assert main_module._is_loopback_host("localhost")
    assert main_module._is_loopback_host("testclient")
    assert not main_module._is_loopback_host("203.0.113.10")
    assert not main_module._is_loopback_host(None)
    assert main_module._parse_host_header("127.0.0.1:8000") == "127.0.0.1"
    assert main_module._parse_host_header("[::1]:8000") == "::1"
    assert main_module._parse_host_header("localhost") == "localhost"
    assert main_module._parse_host_header("evil.example:80") == "evil.example"
    assert main_module._parse_host_header("127.0.0.1:bad") is None


def test_subscription_cache_and_refresh_flag(client, fake_bot):
    fake_bot.status = "left"
    headers = headers_for(REGULAR_ID)

    response = client.get("/api/me", headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert data["is_subscriber"] is False
    assert data["has_access"] is False
    assert data["subscription_reason"] == "status=left"
    assert len(fake_bot.calls) == 1

    # Cached false is reused by normal calls (this used to block "Я вступил").
    fake_bot.status = "member"
    response = client.get("/api/me?refresh=0", headers=headers)
    assert response.json()["is_subscriber"] is False
    assert len(fake_bot.calls) == 1

    # refresh=1 forces a fresh Telegram check immediately.
    response = client.get("/api/me?refresh=1", headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert data["is_subscriber"] is True
    assert data["has_access"] is True
    assert data["subscription_reason"] is None
    assert len(fake_bot.calls) == 2

    # Subsequent normal calls use the refreshed cache.
    response = client.get("/api/me", headers=headers)
    assert response.json()["is_subscriber"] is True
    assert len(fake_bot.calls) == 2

    # Repeated forced refreshes inside the throttle window reuse the cache.
    response = client.get("/api/me?refresh=1", headers=headers)
    assert response.json()["is_subscriber"] is True
    assert len(fake_bot.calls) == 2


def test_subscription_errors_are_sanitized(client, fake_bot):
    fake_bot.error = RuntimeError("secret telegram error detail")
    headers = headers_for(REGULAR_ID)
    response = client.get("/api/me", headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert data["is_subscriber"] is False
    assert data["subscription_reason"] == "subscription_check_failed"
    assert "secret" not in json.dumps(data)
    assert len(fake_bot.calls) == 1

    # Failures are negatively cached briefly: normal calls reuse the error
    # instead of retrying Telegram on every request.
    for _ in range(5):
        response = client.get("/api/me", headers=headers)
        assert response.status_code == 200
        assert response.json()["subscription_reason"] == "subscription_check_failed"
    assert len(fake_bot.calls) == 1
    cached = auth_module._subscription_cache[REGULAR_ID]
    assert cached[0] is False
    assert cached[1] == auth_module.SUBSCRIPTION_CHECK_ERROR_REASON
    assert cached[2] <= time.monotonic() + auth_module.SUBSCRIPTION_FAILURE_CACHE_TTL_SECONDS

    # refresh=1 inside the 2s force throttle also reuses the negative cache,
    # even after the Telegram/network failure has been fixed.
    fake_bot.error = None
    fake_bot.status = "member"
    response = client.get("/api/me?refresh=1", headers=headers)
    assert response.status_code == 200
    assert response.json()["is_subscriber"] is False
    assert response.json()["subscription_reason"] == "subscription_check_failed"
    assert len(fake_bot.calls) == 1

    # Once the force throttle window has elapsed, refresh=1 retries and
    # recovers immediately (so "Я вступил" works without waiting for the
    # negative cache TTL to expire).
    auth_module._force_refresh_timestamps[REGULAR_ID] = time.monotonic() - (
        auth_module.FORCE_REFRESH_MIN_INTERVAL_SECONDS + 1
    )
    response = client.get("/api/me?refresh=1", headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert data["is_subscriber"] is True
    assert data["has_access"] is True
    assert data["subscription_reason"] is None
    assert len(fake_bot.calls) == 2


def test_subscription_failure_negative_cache_expires_and_retries(client, fake_bot):
    fake_bot.error = RuntimeError("temporary telegram outage")
    headers = headers_for(REGULAR_ID)
    assert client.get("/api/me", headers=headers).json()["subscription_reason"] == "subscription_check_failed"
    assert len(fake_bot.calls) == 1

    fake_bot.error = None
    fake_bot.status = "member"
    # Normal call still inside the 5s negative cache window -> no Telegram call.
    assert client.get("/api/me", headers=headers).json()["is_subscriber"] is False
    assert len(fake_bot.calls) == 1

    # Expire the negative cache and the throttle window: a normal call retries.
    auth_module._subscription_cache[REGULAR_ID] = (
        False,
        auth_module.SUBSCRIPTION_CHECK_ERROR_REASON,
        time.monotonic() - 1,
    )
    auth_module._force_refresh_timestamps[REGULAR_ID] = time.monotonic() - 10
    response = client.get("/api/me", headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert data["is_subscriber"] is True
    assert data["subscription_reason"] is None
    assert len(fake_bot.calls) == 2


def test_forced_refresh_failures_are_throttled(client, fake_bot):
    fake_bot.error = RuntimeError("telegram is down")
    headers = headers_for(REGULAR_ID)

    # Repeated refresh=1 calls inside the 2s throttle make at most one Telegram
    # call (negative cache + force throttle).
    for _ in range(6):
        response = client.get("/api/me?refresh=1", headers=headers)
        assert response.status_code == 200
        assert response.json()["is_subscriber"] is False
        assert response.json()["subscription_reason"] == "subscription_check_failed"
    assert len(fake_bot.calls) == 1

    # Normal calls also reuse the negative cache.
    assert client.get("/api/me", headers=headers).json()["is_subscriber"] is False
    assert len(fake_bot.calls) == 1

    # After the force throttle window, refresh=1 retries and recovers.
    fake_bot.error = None
    fake_bot.status = "member"
    auth_module._force_refresh_timestamps[REGULAR_ID] = time.monotonic() - (
        auth_module.FORCE_REFRESH_MIN_INTERVAL_SECONDS + 1
    )
    response = client.get("/api/me?refresh=1", headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert data["is_subscriber"] is True
    assert data["subscription_reason"] is None
    assert len(fake_bot.calls) == 2


def test_subscription_cache_is_pruned_and_bounded():
    now = time.monotonic()
    auth_module._subscription_cache.clear()
    auth_module._force_refresh_timestamps.clear()
    for user_id in range(1, auth_module.SUBSCRIPTION_CACHE_MAX_ENTRIES + 10):
        auth_module._subscription_cache[user_id] = (False, "status=left", now + 100)
    auth_module._subscription_cache[0] = (True, None, now - 1)

    class _MemberBot:
        async def get_chat_member(self, chat_id, user_id):
            return SimpleNamespace(status="member")

    ok, reason = asyncio.run(auth_module.check_subscription(_MemberBot(), 999999))
    assert ok is True
    assert reason is None
    assert len(auth_module._subscription_cache) <= auth_module.SUBSCRIPTION_CACHE_MAX_ENTRIES
    assert 0 not in auth_module._subscription_cache
    assert 999999 in auth_module._subscription_cache


# ---------------------------------------------------------------------------
# Authorization
# ---------------------------------------------------------------------------


def test_non_subscriber_forbidden_but_admin_has_access(client, fake_bot):
    fake_bot.status = "left"
    admin = headers_for(ADMIN_ID)
    regular = headers_for(REGULAR_ID)

    category_id = client.post("/api/categories", json={"title": "Cat"}, headers=admin).json()["id"]
    item_id = client.post(
        "/api/items",
        json={"category_id": category_id, "title": "Item", "post_url": "https://t.me/x/1"},
        headers=admin,
    ).json()["id"]

    # Admin bypasses subscription gating while is_subscriber stays truthful.
    me_admin = client.get("/api/me", headers=admin).json()
    assert me_admin["is_admin"] is True
    assert me_admin["is_subscriber"] is False
    assert me_admin["has_access"] is True
    assert client.get("/api/navigation", headers=admin).status_code == 200
    assert client.post(f"/api/favorites/{item_id}", headers=admin).status_code == 200

    # Non-admin non-subscriber is blocked from subscriber-only endpoints.
    me_regular = client.get("/api/me", headers=regular).json()
    assert me_regular["is_admin"] is False
    assert me_regular["is_subscriber"] is False
    assert me_regular["has_access"] is False
    blocked = [
        ("get", "/api/navigation", {}),
        ("get", "/api/favorites", {}),
        ("post", f"/api/favorites/{item_id}", {}),
        ("delete", f"/api/favorites/{item_id}", {}),
        ("post", f"/api/views/{item_id}", {}),
    ]
    for method, path, kwargs in blocked:
        response = getattr(client, method)(path, headers=regular, **kwargs)
        assert response.status_code == 403, (method, path, response.text)

    # Locked-screen text remains readable for authenticated non-subscribers.
    settings_response = client.get("/api/settings", headers=regular)
    assert settings_response.status_code == 200
    assert settings_response.json()["is_admin"] is False


def test_non_admin_forbidden_everywhere(client, env):
    regular = headers_for(REGULAR_ID)
    (env.upload_dir / "keep.png").write_bytes(make_image_bytes("PNG"))
    png = make_image_bytes("PNG")
    requests = [
        ("post", "/api/categories", {"json": {"title": "Cat"}}),
        ("put", "/api/categories/1", {"json": {"title": "Cat"}}),
        ("delete", "/api/categories/1", {}),
        ("put", "/api/reorder/categories", {"json": {"category_ids": []}}),
        ("post", "/api/items", {"json": {"category_id": 1, "title": "Item", "post_url": "https://t.me/x/1"}}),
        ("put", "/api/items/1", {"json": {"title": "Item", "post_url": "https://t.me/x/1"}}),
        ("delete", "/api/items/1", {}),
        ("put", "/api/reorder/items", {"json": {"category_id": 1, "item_ids": []}}),
        ("put", "/api/settings", {"json": {"app_title": "Hacked"}}),
        ("get", "/api/stats/clicks", {}),
        ("post", "/api/uploads/cleanup", {"json": {"asset_url": "/static/uploads/keep.png"}}),
        ("post", "/api/bot-uploads", {}),
        ("get", "/api/bot-uploads/some-token", {}),
        ("post", "/api/uploads", {"files": {"file": ("tiny.png", png, "image/png")}}),
    ]
    for method, path, kwargs in requests:
        response = getattr(client, method)(path, headers=regular, **kwargs)
        assert response.status_code == 403, (method, path, response.status_code, response.text)

    assert (env.upload_dir / "keep.png").exists()
    assert list(env.upload_dir.iterdir()) == [env.upload_dir / "keep.png"]


# ---------------------------------------------------------------------------
# Settings
# ---------------------------------------------------------------------------


def test_settings_get_put_old_payload_full_payload_and_partial_update(client):
    admin = headers_for(ADMIN_ID)

    response = client.get("/api/settings", headers=admin)
    assert response.status_code == 200
    initial = response.json()
    assert initial["is_admin"] is True
    assert initial["settings"]["app_title"]
    assert initial["settings"]["show_progress_enabled"] in (True, False)
    assert "main_background_image" in initial["settings"]

    # Existing frontend payload (subset of keys) is still accepted.
    old_payload = {key: settings_payload()[key] for key in OLD_FRONTEND_SETTINGS_KEYS}
    old_payload["app_title"] = "Old Payload App"
    old_payload["admin_title"] = "Old Admin Title"
    response = client.put("/api/settings", json=old_payload, headers=admin)
    assert response.status_code == 200, response.text
    got = client.get("/api/settings", headers=admin).json()["settings"]
    assert got["app_title"] == "Old Payload App"
    assert got["admin_title"] == "Old Admin Title"

    # Full payload with the newly supported setting keys.
    full_payload = settings_payload(
        app_title="Full App",
        favorites_back_text="Back Custom",
        favorites_empty_text="Empty Custom",
        category_not_found_text="Not found custom",
        admin_title="Admin Custom",
        show_tags_enabled=False,
        body_font_url="https://fonts.example.com/body.woff2",
    )
    response = client.put("/api/settings", json=full_payload, headers=admin)
    assert response.status_code == 200, response.text
    got = client.get("/api/settings", headers=admin).json()["settings"]
    assert got["app_title"] == "Full App"
    assert got["favorites_back_text"] == "Back Custom"
    assert got["favorites_empty_text"] == "Empty Custom"
    assert got["category_not_found_text"] == "Not found custom"
    assert got["admin_title"] == "Admin Custom"
    assert got["show_tags_enabled"] is False
    assert got["body_font_url"] == "https://fonts.example.com/body.woff2"

    # Partial update preserves every omitted key.
    response = client.put("/api/settings", json={"app_title": "Partial App"}, headers=admin)
    assert response.status_code == 200, response.text
    got = client.get("/api/settings", headers=admin).json()["settings"]
    assert got["app_title"] == "Partial App"
    assert got["favorites_back_text"] == "Back Custom"
    assert got["admin_title"] == "Admin Custom"
    assert got["body_font_url"] == "https://fonts.example.com/body.woff2"
    assert got["show_tags_enabled"] is False

    # Explicit null for a text setting is rejected (omitted is how you skip it).
    assert client.put("/api/settings", json={"app_title": None}, headers=admin).status_code == 422
    # Explicit null clears an asset URL.
    assert client.put("/api/settings", json={"body_font_url": None}, headers=admin).status_code == 200
    assert client.get("/api/settings", headers=admin).json()["settings"]["body_font_url"] is None


def test_settings_validation(client):
    admin = headers_for(ADMIN_ID)
    bad_payloads = [
        {"app_title": "x" * 5001},
        {"locked_text": "x" * 5001},
        {"body_font_url": "/static/uploads/../font.woff2"},
        {"body_font_url": "http://cdn.example.com/font.woff2"},
        {"heading_font_url": "javascript:alert(1)"},
        {"main_background_image": "/static/uploads/a b.png"},
        {"main_background_image": "not-a-url"},
        {"body_font_url": "https://example.com/" + "a" * 2000},
    ]
    for payload in bad_payloads:
        response = client.put("/api/settings", json=payload, headers=admin)
        assert response.status_code == 422, (payload, response.status_code, response.text)

    # Valid local and remote https asset URLs are accepted.
    payload = settings_payload(
        main_background_image="/static/uploads/bg.png",
        body_font_url="https://cdn.example.com/font.woff2",
        heading_font_url="/static/uploads/font.woff2",
    )
    assert client.put("/api/settings", json=payload, headers=admin).status_code == 200


# ---------------------------------------------------------------------------
# Category / item CRUD, ordering, favorites, views
# ---------------------------------------------------------------------------


def test_category_item_crud_reorder_favorites_and_views(client):
    admin = headers_for(ADMIN_ID)
    regular = headers_for(REGULAR_ID)

    response = client.post(
        "/api/categories",
        json={
            "title": "  Cat One  ",
            "description": "  Desc one  ",
            "card_style": "tile",
            "show_progress": False,
        },
        headers=admin,
    )
    assert response.status_code == 200
    cat1 = response.json()["id"]
    cat2 = client.post("/api/categories", json={"title": "Cat Two"}, headers=admin).json()["id"]

    item1 = client.post(
        "/api/items",
        json={
            "category_id": cat1,
            "title": "  Item One  ",
            "post_url": "https://t.me/x/1",
            "description": "  Item desc  ",
            "tags": ["  Tag1 ", "tag1", "tag2", ""],
        },
        headers=admin,
    ).json()["id"]
    item2 = client.post(
        "/api/items",
        json={"category_id": cat1, "title": "Item Two", "post_url": "https://example.com"},
        headers=admin,
    ).json()["id"]
    item3 = client.post(
        "/api/items",
        json={"category_id": cat2, "title": "Item Three", "post_url": "https://t.me/x/3"},
        headers=admin,
    ).json()["id"]

    # Item creation in a missing category is a 400.
    response = client.post(
        "/api/items",
        json={"category_id": 99999, "title": "Orphan", "post_url": "https://t.me/x/4"},
        headers=admin,
    )
    assert response.status_code == 400

    assert client.put("/api/reorder/categories", json={"category_ids": [cat2, cat1]}, headers=admin).status_code == 200
    assert client.put("/api/reorder/items", json={"category_id": cat1, "item_ids": [item2, item1]}, headers=admin).status_code == 200

    navigation = client.get("/api/navigation", headers=regular).json()
    assert [c["id"] for c in navigation["categories"]] == [cat2, cat1]
    first_cat = navigation["categories"][1]
    assert first_cat["title"] == "Cat One"
    assert first_cat["description"] == "Desc one"
    assert first_cat["card_style"] == "tile"
    assert first_cat["show_progress"] is False
    assert [item["id"] for item in first_cat["items"]] == [item2, item1]
    assert set(first_cat) == {
        "id",
        "title",
        "sort_order",
        "background_image",
        "banner_image",
        "description",
        "card_style",
        "show_progress",
        "items",
    }
    stored_item1 = first_cat["items"][1]
    assert set(stored_item1) == {"id", "title", "post_url", "description", "image_url", "sort_order", "tags"}
    assert stored_item1["title"] == "Item One"
    assert stored_item1["description"] == "Item desc"
    assert stored_item1["tags"] == ["Tag1", "tag2"]
    assert first_cat["items"][0]["post_url"] == "https://example.com/"
    assert navigation["favorite_item_ids"] == []
    assert navigation["viewed_item_ids"] == []

    # Partial category update preserves show_progress/description/card_style.
    response = client.put(
        f"/api/categories/{cat1}",
        json={"title": "Cat One Updated"},
        headers=admin,
    )
    assert response.status_code == 200
    navigation = client.get("/api/navigation", headers=regular).json()
    updated_cat = next(c for c in navigation["categories"] if c["id"] == cat1)
    assert updated_cat["title"] == "Cat One Updated"
    assert updated_cat["description"] == "Desc one"
    assert updated_cat["card_style"] == "tile"
    assert updated_cat["show_progress"] is False

    # Old frontend-style update (omits show_progress) also preserves it.
    response = client.put(
        f"/api/categories/{cat1}",
        json={
            "title": "Cat One Updated",
            "description": "New desc",
            "background_image": None,
            "banner_image": None,
            "card_style": "wide",
        },
        headers=admin,
    )
    assert response.status_code == 200
    navigation = client.get("/api/navigation", headers=regular).json()
    updated_cat = next(c for c in navigation["categories"] if c["id"] == cat1)
    assert updated_cat["description"] == "New desc"
    assert updated_cat["card_style"] == "wide"
    assert updated_cat["show_progress"] is False

    # Partial item update preserves description/tags.
    response = client.put(
        f"/api/items/{item1}",
        json={"title": "Item One Updated", "post_url": "https://t.me/x/9"},
        headers=admin,
    )
    assert response.status_code == 200
    navigation = client.get("/api/navigation", headers=regular).json()
    updated_item = next(i for i in navigation["categories"][1]["items"] if i["id"] == item1)
    assert updated_item["title"] == "Item One Updated"
    assert updated_item["post_url"] == "https://t.me/x/9"
    assert updated_item["description"] == "Item desc"
    assert updated_item["tags"] == ["Tag1", "tag2"]

    # Favorites.
    assert client.post(f"/api/favorites/{item1}", headers=regular).status_code == 200
    assert client.post(f"/api/favorites/{item1}", headers=regular).status_code == 200
    assert client.post("/api/favorites/99999", headers=regular).status_code == 404
    assert client.get("/api/favorites", headers=regular).json() == {"item_ids": [item1]}
    assert client.delete(f"/api/favorites/{item1}", headers=regular).status_code == 200
    assert client.get("/api/favorites", headers=regular).json() == {"item_ids": []}
    assert client.delete("/api/favorites/99999", headers=regular).status_code == 200

    # Views (click + view record).
    assert client.post(f"/api/views/{item1}", headers=regular).status_code == 200
    assert client.post("/api/views/99999", headers=regular).status_code == 404
    navigation = client.get("/api/navigation", headers=regular).json()
    assert navigation["viewed_item_ids"] == [item1]

    # Missing entities return 404.
    assert client.put("/api/categories/99999", json={"title": "Nope"}, headers=admin).status_code == 404
    assert client.put(
        "/api/items/99999", json={"title": "Nope", "post_url": "https://t.me/x/1"}, headers=admin
    ).status_code == 404
    assert client.delete("/api/items/99999", headers=admin).status_code == 404
    assert client.delete("/api/categories/99999", headers=admin).status_code == 404

    assert client.delete(f"/api/items/{item3}", headers=admin).status_code == 200
    assert client.delete(f"/api/items/{item3}", headers=admin).status_code == 404
    assert client.delete(f"/api/categories/{cat2}", headers=admin).status_code == 200
    assert client.delete(f"/api/categories/{cat2}", headers=admin).status_code == 404
    navigation = client.get("/api/navigation", headers=regular).json()
    assert [c["id"] for c in navigation["categories"]] == [cat1]


def test_input_validation_category_item_and_tags(client):
    admin = headers_for(ADMIN_ID)

    assert client.post("/api/categories", json={"title": ""}, headers=admin).status_code == 422
    assert client.post("/api/categories", json={"title": "   "}, headers=admin).status_code == 422
    assert client.post("/api/categories", json={"title": "x" * 201}, headers=admin).status_code == 422
    assert client.post("/api/categories", json={"title": "Cat", "description": "x" * 5001}, headers=admin).status_code == 422
    for bad_url in (
        "/static/uploads/../secret.png",
        "/static/uploads/..",
        "/static/uploads/a b.png",
        "/static/uploads/a'b.png",
        "javascript:alert(1)",
        "http://example.com/bg.png",
        "https://example.com/" + "a" * 2000,
    ):
        response = client.post(
            "/api/categories",
            json={"title": "Cat", "background_image": bad_url},
            headers=admin,
        )
        assert response.status_code == 422, (bad_url, response.status_code, response.text)

    # Valid local and https asset URLs, plus 200-char title boundary.
    response = client.post(
        "/api/categories",
        json={
            "title": "x" * 200,
            "background_image": "/static/uploads/ok.png",
            "banner_image": "https://cdn.example.com/banner.png",
        },
        headers=admin,
    )
    assert response.status_code == 200
    category_id = response.json()["id"]

    assert client.post("/api/items", json={"category_id": category_id, "title": " ", "post_url": "https://t.me/x/1"}, headers=admin).status_code == 422
    assert client.post("/api/items", json={"category_id": category_id, "title": "x" * 201, "post_url": "https://t.me/x/1"}, headers=admin).status_code == 422
    assert client.post("/api/items", json={"category_id": category_id, "title": "Item", "post_url": "ftp://example.com/x"}, headers=admin).status_code == 422
    assert client.post("/api/items", json={"category_id": category_id, "title": "Item", "post_url": "not-a-url"}, headers=admin).status_code == 422
    assert client.post("/api/items", json={"category_id": category_id, "title": "Item", "post_url": "https://example.com/" + "a" * 2000}, headers=admin).status_code == 422
    assert client.post("/api/items", json={"category_id": category_id, "title": "Item", "post_url": "https://t.me/x/1", "description": "x" * 5001}, headers=admin).status_code == 422
    assert client.post("/api/items", json={"category_id": category_id, "title": "Item", "post_url": "https://t.me/x/1", "image_url": "javascript:alert(1)"}, headers=admin).status_code == 422
    assert client.post("/api/items", json={"category_id": category_id, "title": "Item", "post_url": "https://t.me/x/1", "image_url": "/static/uploads/../x.png"}, headers=admin).status_code == 422
    assert client.post("/api/items", json={"category_id": category_id, "title": "Item", "post_url": "https://t.me/x/1", "tags": ["t"] * 21}, headers=admin).status_code == 422
    assert client.post("/api/items", json={"category_id": category_id, "title": "Item", "post_url": "https://t.me/x/1", "tags": ["x" * 51]}, headers=admin).status_code == 422

    # Cleanup payload also validates asset URLs.
    assert client.post("/api/uploads/cleanup", json={"asset_url": "javascript:alert(1)"}, headers=admin).status_code == 422
    assert client.post("/api/uploads/cleanup", json={"asset_url": "/static/uploads/../x.png"}, headers=admin).status_code == 422


# ---------------------------------------------------------------------------
# Asset cleanup and path safety
# ---------------------------------------------------------------------------


def test_asset_cleanup_on_fresh_schema_regression(client, env):
    headers = headers_for(ADMIN_ID)

    # Regression: a fresh DB has settings_kv, NOT the legacy app_settings table.
    connection = sqlite3.connect(env.db_path)
    tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    connection.close()
    assert "app_settings" not in tables
    assert "settings_kv" in tables

    for name in ("bg.png", "banner.png", "item.png", "new.png", "orphan.png"):
        (env.upload_dir / name).write_bytes(b"file-" + name.encode())

    cat_id = client.post(
        "/api/categories",
        json={
            "title": "Cat",
            "background_image": "/static/uploads/bg.png",
            "banner_image": "/static/uploads/banner.png",
        },
        headers=headers,
    ).json()["id"]
    item_id = client.post(
        "/api/items",
        json={
            "category_id": cat_id,
            "title": "Item",
            "post_url": "https://t.me/x/1",
            "image_url": "/static/uploads/item.png",
        },
        headers=headers,
    ).json()["id"]

    # Unreferenced file is deleted; referenced files survive cleanup.
    response = client.post("/api/uploads/cleanup", json={"asset_url": "/static/uploads/orphan.png"}, headers=headers)
    assert response.status_code == 200
    assert not (env.upload_dir / "orphan.png").exists()
    response = client.post("/api/uploads/cleanup", json={"asset_url": "/static/uploads/bg.png"}, headers=headers)
    assert response.status_code == 200
    assert (env.upload_dir / "bg.png").exists()

    # Replacing the category background removes the old file, keeps omitted banner.
    response = client.put(
        f"/api/categories/{cat_id}",
        json={"title": "Cat", "background_image": "/static/uploads/new.png"},
        headers=headers,
    )
    assert response.status_code == 200
    assert not (env.upload_dir / "bg.png").exists()
    assert (env.upload_dir / "banner.png").exists()

    # Clearing an item image removes the old file.
    response = client.put(
        f"/api/items/{item_id}",
        json={"title": "Item", "post_url": "https://t.me/x/1", "image_url": None},
        headers=headers,
    )
    assert response.status_code == 200
    assert not (env.upload_dir / "item.png").exists()

    # Deleting the category removes its remaining local assets.
    response = client.delete(f"/api/categories/{cat_id}", headers=headers)
    assert response.status_code == 200
    assert not (env.upload_dir / "new.png").exists()
    assert not (env.upload_dir / "banner.png").exists()


def test_asset_cleanup_via_settings_flow(client, env):
    headers = headers_for(ADMIN_ID)
    for name in ("bg1.png", "bg2.png", "font1.woff2", "font2.woff2"):
        (env.upload_dir / name).write_bytes(b"asset-" + name.encode())

    assert client.put(
        "/api/settings",
        json={
            "app_title": "Keep Me",
            "main_background_image": "/static/uploads/bg1.png",
            "body_font_url": "/static/uploads/font1.woff2",
        },
        headers=headers,
    ).status_code == 200

    # All three settings_kv asset keys must be recognized as "in use".
    for asset in ("/static/uploads/bg1.png", "/static/uploads/font1.woff2"):
        response = client.post("/api/uploads/cleanup", json={"asset_url": asset}, headers=headers)
        assert response.status_code == 200
        assert (env.upload_dir / asset.rsplit("/", 1)[-1]).exists()

    # Replacing background/font cleans old files and preserves unrelated settings.
    response = client.put(
        "/api/settings",
        json={
            "main_background_image": "/static/uploads/bg2.png",
            "body_font_url": None,
        },
        headers=headers,
    )
    assert response.status_code == 200
    assert not (env.upload_dir / "bg1.png").exists()
    assert not (env.upload_dir / "font1.woff2").exists()
    assert (env.upload_dir / "bg2.png").exists()
    got = client.get("/api/settings", headers=headers).json()["settings"]
    assert got["app_title"] == "Keep Me"
    assert got["main_background_image"] == "/static/uploads/bg2.png"
    assert got["body_font_url"] is None

    # Heading font cleanup.
    assert client.put(
        "/api/settings",
        json={"heading_font_url": "/static/uploads/font2.woff2"},
        headers=headers,
    ).status_code == 200
    assert (env.upload_dir / "font2.woff2").exists()
    assert client.put("/api/settings", json={"heading_font_url": None}, headers=headers).status_code == 200
    assert not (env.upload_dir / "font2.woff2").exists()

    # Clearing the background removes it.
    assert client.put("/api/settings", json={"main_background_image": None}, headers=headers).status_code == 200
    assert not (env.upload_dir / "bg2.png").exists()


def test_asset_cleanup_cannot_escape_upload_dir(client, env):
    admin = headers_for(ADMIN_ID)
    outside = env.tmp_path / "outside-secret.txt"
    outside.write_text("do not delete me")
    (env.upload_dir / "orphan.png").write_bytes(b"orphan")
    symlink = env.upload_dir / "link.png"
    symlink.symlink_to(outside)

    # Schema-level traversal rejection.
    for bad_url in (
        "/static/uploads/../outside-secret.txt",
        "/static/uploads/..",
        "/static/uploads/sub/orphan.png",
        "/static/uploads/a'b.png",
    ):
        response = client.post("/api/uploads/cleanup", json={"asset_url": bad_url}, headers=admin)
        assert response.status_code == 422, (bad_url, response.status_code, response.text)

    # Direct helper calls with hostile legacy values must not delete anything.
    asyncio.run(main_module._cleanup_asset_if_unused("/static/uploads/../outside-secret.txt"))
    asyncio.run(main_module._cleanup_asset_if_unused("/static/uploads/.."))
    asyncio.run(main_module._cleanup_asset_if_unused("/static/uploads/sub/orphan.png"))
    assert outside.exists()
    assert (env.upload_dir / "orphan.png").exists()

    # A symlink in the upload dir pointing outside is refused.
    asyncio.run(main_module._cleanup_asset_if_unused("/static/uploads/link.png"))
    assert outside.exists()
    assert symlink.is_symlink()

    # External https URL cleanup is accepted but never touches local files.
    response = client.post("/api/uploads/cleanup", json={"asset_url": "https://cdn.example.com/x.png"}, headers=admin)
    assert response.status_code == 200
    assert outside.exists()
    assert (env.upload_dir / "orphan.png").exists()


# ---------------------------------------------------------------------------
# Legacy DB migration
# ---------------------------------------------------------------------------


LEGACY_SCHEMA_SQL = """
CREATE TABLE categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    post_url TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(category_id) REFERENCES categories(id) ON DELETE CASCADE
);
CREATE TABLE favorites (
    user_id INTEGER NOT NULL,
    item_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, item_id),
    FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE
);
CREATE TABLE item_views (
    user_id INTEGER NOT NULL,
    item_id INTEGER NOT NULL,
    viewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, item_id),
    FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE
);
CREATE TABLE item_click_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    item_id INTEGER NOT NULL,
    clicked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE
);
CREATE TABLE app_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    app_title TEXT NOT NULL DEFAULT 'Навигация канала',
    locked_title TEXT NOT NULL DEFAULT 'Доступ закрыт',
    locked_text TEXT NOT NULL DEFAULT '',
    join_button_text TEXT NOT NULL DEFAULT '',
    categories_title TEXT NOT NULL DEFAULT '',
    admin_toggle_text TEXT NOT NULL DEFAULT '',
    admin_title TEXT NOT NULL DEFAULT '',
    create_category_button_text TEXT NOT NULL DEFAULT '',
    create_item_button_text TEXT NOT NULL DEFAULT '',
    main_background_image TEXT,
    recheck_button_text TEXT NOT NULL DEFAULT 'Я вступил',
    item_count_label TEXT NOT NULL DEFAULT 'Пунктов',
    items_section_title TEXT NOT NULL DEFAULT 'Пункты',
    show_progress_enabled INTEGER NOT NULL DEFAULT 1,
    show_tags_enabled INTEGER NOT NULL DEFAULT 1,
    favorites_button_text TEXT NOT NULL DEFAULT 'Избранное',
    favorites_back_text TEXT NOT NULL DEFAULT 'Назад',
    favorites_title_text TEXT NOT NULL DEFAULT 'Избранные пункты',
    favorites_empty_text TEXT NOT NULL DEFAULT '',
    back_to_categories_text TEXT NOT NULL DEFAULT '',
    tag_filters_title TEXT NOT NULL DEFAULT '',
    tag_all_text TEXT NOT NULL DEFAULT '',
    category_not_found_text TEXT NOT NULL DEFAULT '',
    category_banner_empty_text TEXT NOT NULL DEFAULT '',
    category_description_empty_text TEXT NOT NULL DEFAULT '',
    item_description_empty_text TEXT NOT NULL DEFAULT '',
    no_items_filtered_text TEXT NOT NULL DEFAULT '',
    category_card_photo_hint_text TEXT NOT NULL DEFAULT '',
    item_photo_hint_text TEXT NOT NULL DEFAULT '',
    progress_label_text TEXT NOT NULL DEFAULT '',
    progress_page_title_text TEXT NOT NULL DEFAULT '',
    progress_page_meta_text TEXT NOT NULL DEFAULT '',
    progress_card_meta_text TEXT NOT NULL DEFAULT '',
    body_font_choice TEXT NOT NULL DEFAULT 'manrope',
    body_font_label TEXT NOT NULL DEFAULT '',
    body_font_url TEXT,
    heading_font_choice TEXT NOT NULL DEFAULT 'manrope',
    heading_font_label TEXT NOT NULL DEFAULT '',
    heading_font_url TEXT
);
"""


def _create_legacy_db(db_path: Path) -> None:
    connection = sqlite3.connect(db_path)
    try:
        connection.executescript(LEGACY_SCHEMA_SQL)
        connection.execute("INSERT INTO categories (id, title, sort_order) VALUES (1, 'Legacy Cat', 0)")
        connection.execute(
            "INSERT INTO items (id, category_id, title, post_url, sort_order) VALUES (1, 1, 'Legacy Item', 'https://t.me/legacy/1', 0)"
        )
        connection.execute(
            """
            INSERT INTO app_settings (
                id, app_title, locked_title, locked_text, join_button_text, categories_title,
                main_background_image, show_tags_enabled, body_font_url, favorites_back_text,
                category_not_found_text
            ) VALUES (1, 'Legacy Title', 'Legacy Locked', 'Legacy text', 'Join', 'Cats',
                      '/static/uploads/legacy-bg.png', 'false', '/static/uploads/legacy-font.woff2',
                      'Back', 'Legacy not found')
            """
        )
        connection.commit()
    finally:
        connection.close()


def test_legacy_db_migration_cleanup_and_backfill(env, fake_bot):
    (env.upload_dir / "legacy-bg.png").write_bytes(b"legacy-bg")
    (env.upload_dir / "legacy-font.woff2").write_bytes(make_woff2())
    _create_legacy_db(env.db_path)
    headers = headers_for(ADMIN_ID)

    with TestClient(app) as legacy_client:
        response = legacy_client.get("/api/settings", headers=headers)
        assert response.status_code == 200
        migrated = response.json()["settings"]
        assert migrated["app_title"] == "Legacy Title"
        assert migrated["locked_title"] == "Legacy Locked"
        assert migrated["locked_text"] == "Legacy text"
        assert migrated["favorites_back_text"] == "Back"
        assert migrated["category_not_found_text"] == "Legacy not found"
        assert migrated["show_tags_enabled"] is False
        assert migrated["show_progress_enabled"] is True
        assert migrated["main_background_image"] == "/static/uploads/legacy-bg.png"
        assert migrated["body_font_url"] == "/static/uploads/legacy-font.woff2"

        connection = sqlite3.connect(env.db_path)
        tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        connection.close()
        assert "app_settings" in tables  # legacy table is kept for safety
        assert "settings_kv" in tables
        assert "bot_upload_requests" in tables

        # Migrated legacy data is usable by the app.
        navigation = legacy_client.get("/api/navigation", headers=headers)
        assert navigation.status_code == 200
        categories = navigation.json()["categories"]
        assert [c["title"] for c in categories] == ["Legacy Cat"]
        assert [item["title"] for item in categories[0]["items"]] == ["Legacy Item"]

        # Asset cleanup works on migrated legacy data (settings_kv, not app_settings).
        for asset in ("/static/uploads/legacy-bg.png", "/static/uploads/legacy-font.woff2"):
            response = legacy_client.post("/api/uploads/cleanup", json={"asset_url": asset}, headers=headers)
            assert response.status_code == 200, response.text
            assert (env.upload_dir / asset.rsplit("/", 1)[-1]).exists()

        assert legacy_client.put("/api/settings", json={"main_background_image": None}, headers=headers).status_code == 200
        assert not (env.upload_dir / "legacy-bg.png").exists()
        assert (env.upload_dir / "legacy-font.woff2").exists()
        assert legacy_client.put("/api/settings", json={"body_font_url": None}, headers=headers).status_code == 200
        assert not (env.upload_dir / "legacy-font.woff2").exists()

    # Simulate a partial migration + stale/bot upload rows, then re-run startup.
    connection = sqlite3.connect(env.db_path)
    try:
        connection.execute("DELETE FROM settings_kv WHERE key = 'category_not_found_text'")
        connection.execute("UPDATE settings_kv SET value = 'Custom title' WHERE key = 'app_title'")
        connection.execute(
            "INSERT INTO bot_upload_requests (token, user_id, kind, status, created_at) "
            "VALUES ('old-pending', ?, 'image', 'pending', datetime('now', '-2 days'))",
            (ADMIN_ID,),
        )
        connection.execute(
            "INSERT INTO bot_upload_requests (token, user_id, kind, status, created_at) "
            "VALUES ('old-completed', ?, 'image', 'completed', datetime('now', '-2 days'))",
            (ADMIN_ID,),
        )
        connection.execute(
            "INSERT INTO bot_upload_requests (token, user_id, kind, status, created_at) "
            "VALUES ('fresh-pending', ?, 'image', 'pending', CURRENT_TIMESTAMP)",
            (ADMIN_ID,),
        )
        connection.commit()
    finally:
        connection.close()

    with TestClient(app) as reloaded_client:
        settings_after = reloaded_client.get("/api/settings", headers=headers).json()["settings"]
        assert settings_after["app_title"] == "Custom title"
        # Missing key was individually backfilled from the retained legacy row;
        # existing keys were left untouched.
        assert settings_after["category_not_found_text"] == "Legacy not found"
        assert settings_after["favorites_back_text"] == "Back"

        connection = sqlite3.connect(env.db_path)
        tokens = {row[0] for row in connection.execute("SELECT token FROM bot_upload_requests")}
        connection.close()
        assert "old-pending" not in tokens
        assert "old-completed" not in tokens
        assert "fresh-pending" in tokens


def test_bool_setting_decode_handles_legacy_text():
    assert db_module._decode_setting_value("show_tags_enabled", "1") is True
    assert db_module._decode_setting_value("show_tags_enabled", "true") is True
    assert db_module._decode_setting_value("show_tags_enabled", "YES") is True
    assert db_module._decode_setting_value("show_tags_enabled", "0") is False
    assert db_module._decode_setting_value("show_tags_enabled", "false") is False
    assert db_module._decode_setting_value("show_tags_enabled", "no") is False
    assert db_module._decode_setting_value("show_tags_enabled", "") is False
    assert db_module._decode_setting_value("show_progress_enabled", "on") is True
    assert db_module._decode_setting_value("show_progress_enabled", "off") is False


# ---------------------------------------------------------------------------
# Uploads
# ---------------------------------------------------------------------------


def test_upload_accepts_valid_images_fonts_and_normalizes_formats(client, env):
    headers = headers_for(ADMIN_ID)

    def upload(name: str, data: bytes, content_type: str):
        return client.post("/api/uploads", files={"file": (name, data, content_type)}, headers=headers)

    cases = [
        ("tiny.png", make_image_bytes("PNG"), "image/png", ".png", b"\x89PNG\r\n\x1a\n"),
        ("tiny.jpg", make_image_bytes("JPEG"), "image/jpeg", ".jpg", b"\xff\xd8\xff"),
        ("tiny.webp", make_image_bytes("WEBP"), "image/webp", ".webp", b"RIFF"),
        ("tiny.bmp", make_image_bytes("BMP"), "image/bmp", ".png", b"\x89PNG\r\n\x1a\n"),
        ("tiny.tiff", make_image_bytes("TIFF"), "image/tiff", ".jpg", b"\xff\xd8\xff"),
        ("alpha.tiff", make_image_bytes("TIFF", mode="RGBA"), "image/tiff", ".png", b"\x89PNG\r\n\x1a\n"),
        ("tiny.gif", make_image_bytes("GIF"), "image/gif", ".png", b"\x89PNG\r\n\x1a\n"),
    ]
    for name, data, content_type, extension, magic in cases:
        response = upload(name, data, content_type)
        assert response.status_code == 200, (name, response.text)
        url = response.json()["url"]
        assert re.fullmatch(rf"/static/uploads/[0-9a-f]{{32}}{re.escape(extension)}", url), (name, url)
        stored = env.upload_dir / url.rsplit("/", 1)[-1]
        assert stored.read_bytes().startswith(magic), name

    for fmt, name, content_type, extension in (
        ("GIF", "anim.gif", "image/gif", ".gif"),
        ("WEBP", "anim.webp", "image/webp", ".webp"),
    ):
        response = upload(name, make_animated_image(fmt), content_type)
        assert response.status_code == 200, (fmt, response.text)
        url = response.json()["url"]
        assert url.endswith(extension)
        stored = env.upload_dir / url.rsplit("/", 1)[-1]
        with Image.open(stored) as animated:
            assert animated.n_frames == 2

    for name, data, content_type, extension in (
        ("font.woff2", make_woff2(), "font/woff2", ".woff2"),
        ("font.woff", make_woff(), "font/woff", ".woff"),
        ("font.ttf", make_ttf(), "font/ttf", ".ttf"),
    ):
        response = upload(name, data, content_type)
        assert response.status_code == 200, (name, response.text)
        url = response.json()["url"]
        assert url.endswith(extension)
        stored = env.upload_dir / url.rsplit("/", 1)[-1]
        assert stored.read_bytes() == data


def test_upload_rejects_fake_oversized_and_disallowed_payloads(client, env):
    headers = headers_for(ADMIN_ID)
    png = make_image_bytes("PNG")

    def upload(name: str, data: bytes, content_type: str):
        return client.post("/api/uploads", files={"file": (name, data, content_type)}, headers=headers)

    cases = [
        ("fake.png", b"<html><script>alert(1)</script></html>", "image/png", "Unsupported"),
        ("fake.woff2", b"not a font at all" * 4, "font/woff2", "Unsupported"),
        ("pic.png", png, "text/html", "Only image and font"),
        ("note.txt", png, "image/png", "Only image and font"),
        ("font.png", make_ttf(), "image/png", "does not match"),
        ("img.woff2", png, "font/woff2", "does not match"),
        ("empty.png", b"", "image/png", "empty"),
    ]
    for name, data, content_type, fragment in cases:
        response = upload(name, data, content_type)
        assert response.status_code == 400, (name, response.status_code, response.text)
        detail = response.json()["detail"]
        assert fragment.lower() in detail.lower(), (name, detail)
        assert "Traceback" not in detail

    # HEIC/HEIF must get a clear message, never a generic crash/500.
    heic = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic" + b"\x00" * 16
    response = upload("photo.heic", heic, "image/heic")
    assert response.status_code == 400
    assert "HEIC/HEIF" in response.json()["detail"]

    # Oversized image (> 8 MiB) and font (> 15 MiB).
    oversized_image = b"\x89PNG\r\n\x1a\n" + b"\x00" * (8 * 1024 * 1024)
    response = upload("big.png", oversized_image, "image/png")
    assert response.status_code == 400
    assert "too large" in response.json()["detail"].lower()

    oversized_font = make_woff2() + b"\x00" * (15 * 1024 * 1024)
    response = upload("big.woff2", oversized_font, "font/woff2")
    assert response.status_code == 400
    assert "too large" in response.json()["detail"].lower()

    # Nothing invalid was stored.
    assert list(env.upload_dir.iterdir()) == []


def test_request_body_size_cap_returns_413(client):
    headers = headers_for(ADMIN_ID)
    headers["Content-Length"] = str(21 * 1024 * 1024)
    response = client.post("/api/categories", content=b"{}", headers=headers)
    assert response.status_code == 413
    assert response.json() == {"detail": "Request body is too large"}
    assert_security_headers(response)


def test_chunked_api_requests_are_rejected(client):
    admin = headers_for(ADMIN_ID)

    def chunked_json():
        yield b'{"title": "Chunked"}'

    # No Content-Length: Transfer-Encoding: chunked would bypass the 20MiB cap.
    response = client.post(
        "/api/categories",
        content=chunked_json(),
        headers={**admin, "Content-Type": "application/json"},
    )
    assert response.status_code == 411
    assert response.json() == {
        "detail": "Transfer-Encoding is not supported; Content-Length is required"
    }
    assert_security_headers(response)

    # Also rejected before auth/body parsing (unauthenticated client), and for
    # multipart uploads, which are the highest-value chunked target.
    response = client.post("/api/categories", content=chunked_json())
    assert response.status_code == 411
    assert_security_headers(response)
    response = client.post(
        "/api/uploads",
        content=chunked_json(),
        headers={**admin, "Content-Type": "multipart/form-data; boundary=x"},
    )
    assert response.status_code == 411
    assert_security_headers(response)

    # Even a request carrying both Transfer-Encoding and Content-Length is
    # rejected: conflicting framing is a classic request-smuggling vector and
    # the body would still not be bounded by the Content-Length pre-check.
    response = client.post(
        "/api/categories",
        content=b'{"title": "Smuggled"}',
        headers={**admin, "Transfer-Encoding": "chunked", "Content-Type": "application/json"},
    )
    assert response.status_code == 411
    assert_security_headers(response)

    # Nothing was created, and normal Content-Length requests still work.
    assert client.get("/api/navigation", headers=admin).json()["categories"] == []
    response = client.post("/api/categories", json={"title": "Normal"}, headers=admin)
    assert response.status_code == 200
    categories = client.get("/api/navigation", headers=admin).json()["categories"]
    assert [category["title"] for category in categories] == ["Normal"]


def test_validation_errors_do_not_echo_submitted_input(client):
    admin = headers_for(ADMIN_ID)
    huge_title = "echo-marker-" + "x" * 50_000
    response = client.post("/api/categories", json={"title": huge_title}, headers=admin)
    assert response.status_code == 422
    assert_security_headers(response)
    detail = response.json()["detail"]
    assert detail
    for error in detail:
        assert set(error) == {"loc", "msg", "type"}
    assert "echo-marker-" not in response.text
    assert huge_title not in response.text
    assert "x" * 1000 not in response.text

    # Malformed JSON: parser internals/context and the raw body are not echoed.
    raw_body = b'{"title": "malformed-marker"'
    response = client.post(
        "/api/categories",
        content=raw_body,
        headers={**admin, "Content-Type": "application/json"},
    )
    assert response.status_code == 422
    assert_security_headers(response)
    detail = response.json()["detail"]
    assert detail
    for error in detail:
        assert set(error) == {"loc", "msg", "type"}
    assert "malformed-marker" not in response.text
    assert "JSONDecodeError" not in response.text


# ---------------------------------------------------------------------------
# Security headers / error handling
# ---------------------------------------------------------------------------


def test_security_headers_on_all_responses(client, monkeypatch):
    response = client.get("/")
    assert response.status_code == 200
    assert_security_headers(response)

    response = client.get("/static/index.html")
    assert response.status_code == 200
    assert_security_headers(response)

    # No directory listing for the uploads directory.
    response = client.get("/static/uploads/")
    assert response.status_code == 404
    assert "index of" not in response.text.lower()
    assert "directory listing" not in response.text.lower()
    assert_security_headers(response)

    response = client.get("/api/me")
    assert response.status_code == 401
    assert_security_headers(response)

    response = client.get("/does-not-exist")
    assert response.status_code == 404
    assert_security_headers(response)

    async def boom():
        raise RuntimeError("super-secret-error-detail")

    monkeypatch.setattr(db_module, "get_app_settings", boom)
    response = client.get("/api/settings", headers=headers_for(ADMIN_ID))
    assert response.status_code == 500
    assert response.json() == {"detail": "Internal server error"}
    assert "super-secret-error-detail" not in response.text
    assert "Traceback" not in response.text
    assert_security_headers(response)


# ---------------------------------------------------------------------------
# Stats
# ---------------------------------------------------------------------------


def test_stats_totals_click_dedupe_and_per_category_views(client, env):
    admin = headers_for(ADMIN_ID)
    regular = headers_for(REGULAR_ID)
    subscriber = headers_for(SUBSCRIBER_ID)

    cat1 = client.post("/api/categories", json={"title": "Cat 1"}, headers=admin).json()["id"]
    cat2 = client.post("/api/categories", json={"title": "Cat 2"}, headers=admin).json()["id"]
    item1 = client.post(
        "/api/items",
        json={"category_id": cat1, "title": "Item 1", "post_url": "https://t.me/x/1"},
        headers=admin,
    ).json()["id"]
    item2 = client.post(
        "/api/items",
        json={"category_id": cat1, "title": "Item 2", "post_url": "https://t.me/x/2"},
        headers=admin,
    ).json()["id"]
    item3 = client.post(
        "/api/items",
        json={"category_id": cat2, "title": "Item 3", "post_url": "https://t.me/x/3"},
        headers=admin,
    ).json()["id"]

    # User 2002: favorite item1, view item1 twice within the dedupe window.
    assert client.post(f"/api/favorites/{item1}", headers=regular).status_code == 200
    assert client.post(f"/api/views/{item1}", headers=regular).status_code == 200
    assert client.post(f"/api/views/{item1}", headers=regular).status_code == 200

    # User 3003: favorite item2, view item2.
    assert client.post(f"/api/favorites/{item2}", headers=subscriber).status_code == 200
    assert client.post(f"/api/views/{item2}", headers=subscriber).status_code == 200

    # User 1001: view item3.
    assert client.post(f"/api/views/{item3}", headers=admin).status_code == 200

    response = client.get("/api/stats/clicks", headers=admin)
    assert response.status_code == 200
    stats = response.json()
    assert stats["is_full"] is False
    assert stats["summary_limit"] == 10
    assert stats["total_categories"] == 2
    assert stats["total_items"] == 3
    assert stats["total_clicks"] == 3  # duplicate click from user 2002 was ignored
    assert stats["unique_users"] == 3
    assert stats["total_views"] == 3
    assert stats["total_favorites"] == 2
    assert stats["total_users"] == 3
    assert len(stats["top_categories"]) == 2
    assert len(stats["top_items"]) == 3
    assert len(stats["weak_items"]) == 3
    for item_row in stats["top_items"] + stats["weak_items"]:
        assert set(item_row) == {
            "id",
            "title",
            "category_id",
            "category_title",
            "clicks",
            "unique_users",
            "favorites_marks",
        }

    by_category = {row["id"]: row for row in stats["top_categories"]}
    assert set(by_category[cat1]) == {
        "id",
        "title",
        "clicks",
        "unique_users",
        "favorites_marks",
        "items_count",
        "total_views",
        "viewed_users",
    }
    assert by_category[cat1]["items_count"] == 2
    assert by_category[cat1]["clicks"] == 2
    assert by_category[cat1]["unique_users"] == 2
    assert by_category[cat1]["favorites_marks"] == 2
    assert by_category[cat1]["total_views"] == 2
    assert by_category[cat1]["viewed_users"] == 2
    assert by_category[cat1]["total_views"] + by_category[cat2]["total_views"] == stats["total_views"]
    assert by_category[cat2]["items_count"] == 1
    assert by_category[cat2]["clicks"] == 1
    assert by_category[cat2]["unique_users"] == 1
    assert by_category[cat2]["favorites_marks"] == 0
    assert by_category[cat2]["total_views"] == 1
    assert by_category[cat2]["viewed_users"] == 1
    assert stats["top_categories"][0]["id"] == cat1  # sorted by clicks DESC

    full_response = client.get("/api/stats/clicks?full=1", headers=admin)
    assert full_response.status_code == 200
    full_stats = full_response.json()
    assert full_stats["is_full"] is True
    assert full_stats["summary_limit"] == 10
    for key in ("total_categories", "total_items", "total_clicks", "unique_users", "total_views", "total_favorites", "total_users"):
        assert full_stats[key] == stats[key]
    assert len(full_stats["top_categories"]) == 2
    assert len(full_stats["top_items"]) == 3
    assert len(full_stats["weak_items"]) == 3

    # After the 5s dedupe window, the same user+item click counts again.
    connection = sqlite3.connect(env.db_path)
    try:
        connection.execute(
            "UPDATE item_click_events SET clicked_at = datetime('now', '-10 seconds') "
            "WHERE user_id = ? AND item_id = ?",
            (REGULAR_ID, item1),
        )
        connection.commit()
    finally:
        connection.close()
    assert client.post(f"/api/views/{item1}", headers=regular).status_code == 200
    stats_after = client.get("/api/stats/clicks", headers=admin).json()
    assert stats_after["total_clicks"] == 4
    assert stats_after["unique_users"] == 3
    assert stats_after["total_views"] == 3  # view rows are upserted per user+item


# ---------------------------------------------------------------------------
# Bot uploads and bot handlers
# ---------------------------------------------------------------------------


def test_bot_upload_requests_lifecycle_and_ownership(client, env, fake_bot, monkeypatch):
    admin = headers_for(ADMIN_ID)

    response = client.post("/api/bot-uploads", headers=admin)
    assert response.status_code == 200
    first = response.json()
    assert first["bot_username"] == "test_bot"
    assert first["deep_link"].startswith("https://t.me/test_bot?start=upload_")
    first_token = first["token"]

    response = client.get(f"/api/bot-uploads/{first_token}", headers=admin)
    assert response.status_code == 200
    assert response.json()["status"] == "pending"

    # Creating a new request supersedes the previous pending one.
    second = client.post("/api/bot-uploads", headers=admin).json()
    second_token = second["token"]
    old_row = client.get(f"/api/bot-uploads/{first_token}", headers=admin).json()
    assert old_row["status"] == "failed"
    assert old_row["error_text"] == "superseded"

    # Pending requests older than 30 minutes expire on read.
    connection = sqlite3.connect(env.db_path)
    try:
        connection.execute(
            "INSERT INTO bot_upload_requests (token, user_id, kind, status, created_at) "
            "VALUES ('stale-token', ?, 'image', 'pending', datetime('now', '-45 minutes'))",
            (ADMIN_ID,),
        )
        connection.commit()
    finally:
        connection.close()
    stale_row = client.get("/api/bot-uploads/stale-token", headers=admin).json()
    assert stale_row["status"] == "failed"
    assert stale_row["error_text"] == "expired"

    # Upload tokens stay scoped to their owner (only admins can call the API).
    monkeypatch.setattr(settings, "admin_ids", "1001,1002")
    other_admin = headers_for(1002)
    assert client.get(f"/api/bot-uploads/{second_token}", headers=other_admin).status_code == 404
    assert client.get(f"/api/bot-uploads/{second_token}", headers=admin).status_code == 200


class FakeMessage:
    def __init__(self, user_id: int, *, photo=None, document=None):
        self.from_user = SimpleNamespace(id=user_id)
        self.photo = photo or []
        self.document = document
        self.answers: list[str] = []

    async def answer(self, text: str, reply_markup=None) -> None:
        self.answers.append(text)


def test_bot_upload_requires_admin_and_hides_exception_details(client, env, fake_bot):
    # A pending request owned by a non-admin must never be processed.
    asyncio.run(db_module.create_bot_upload_request(token="nonadmin-token", user_id=REGULAR_ID))
    fake_bot.download_bytes = make_image_bytes("PNG")
    fake_bot.file_path = "photos/file.png"
    message = FakeMessage(REGULAR_ID, photo=[SimpleNamespace(file_id="photo-nonadmin")])
    asyncio.run(bot_module.receive_photo(message, fake_bot))
    assert fake_bot.get_file_calls == []
    row = asyncio.run(db_module.get_bot_upload_request(token="nonadmin-token"))
    assert row["status"] == "failed"
    assert "Недостаточно прав" in message.answers[0]
    assert list(env.upload_dir.iterdir()) == []

    # Admin upload succeeds through the same normalization path.
    asyncio.run(db_module.create_bot_upload_request(token="admin-token", user_id=ADMIN_ID))
    fake_bot.download_bytes = make_image_bytes("PNG")
    fake_bot.file_path = "photos/file.png"
    message = FakeMessage(ADMIN_ID, photo=[SimpleNamespace(file_id="photo-admin")])
    asyncio.run(bot_module.receive_photo(message, fake_bot))
    assert fake_bot.get_file_calls == ["photo-admin"]
    row = asyncio.run(db_module.get_bot_upload_request(token="admin-token"))
    assert row["status"] == "completed"
    assert re.fullmatch(r"/static/uploads/[0-9a-f]{32}\.png", row["asset_url"])
    stored = env.upload_dir / row["asset_url"].rsplit("/", 1)[-1]
    assert stored.read_bytes().startswith(b"\x89PNG\r\n\x1a\n")

    # Invalid payload: reply/DB get a safe message, never the raw payload or traceback.
    asyncio.run(db_module.create_bot_upload_request(token="bad-payload-token", user_id=ADMIN_ID))
    fake_bot.download_bytes = b"<html><body>definitely not an image</body></html>"
    message = FakeMessage(ADMIN_ID, photo=[SimpleNamespace(file_id="photo-bad")])
    asyncio.run(bot_module.receive_photo(message, fake_bot))
    row = asyncio.run(db_module.get_bot_upload_request(token="bad-payload-token"))
    assert row["status"] == "failed"
    assert "html" not in (row["error_text"] or "").lower()
    assert "html" not in message.answers[0].lower()
    assert "Traceback" not in message.answers[0]

    # Unexpected exception: raw error text is logged, never shown/stored.
    asyncio.run(db_module.create_bot_upload_request(token="boom-token", user_id=ADMIN_ID))

    async def boom_get_file(file_id):
        raise RuntimeError("secret-telegram-token-xyz")

    fake_bot.get_file = boom_get_file  # type: ignore[method-assign]
    message = FakeMessage(ADMIN_ID, photo=[SimpleNamespace(file_id="photo-boom")])
    asyncio.run(bot_module.receive_photo(message, fake_bot))
    row = asyncio.run(db_module.get_bot_upload_request(token="boom-token"))
    assert row["status"] == "failed"
    assert "secret" not in (row["error_text"] or "")
    assert "secret" not in message.answers[0]
    assert "Traceback" not in message.answers[0]


def test_bot_store_telegram_image_size_cap(env, fake_bot):
    fake_bot.file_size = 21 * 1024 * 1024
    fake_bot.download_bytes = b"x"
    with pytest.raises(main_module.UploadValidationError):
        asyncio.run(bot_module._store_telegram_image(fake_bot, "file-1", "big.jpg", "image/jpeg"))
    assert fake_bot.download_calls == []
