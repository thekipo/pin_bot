#!/usr/bin/env python3
"""End-to-end API tests for the serverless PinBot backend.

Runs local module code in the cloud via the same /run API the CLI uses
(platform initData auth is bypassed exactly like `tgcloud run`; the real cloud
DB and Bot API are used). Callers are synthesised with ctx.initData.user.

Usage (from repo root):
    .venv/bin/python -u serverless/tests/e2e_api.py
    .venv/bin/python -u serverless/tests/e2e_api.py -k assets

Notes:
- Run one suite at a time: every test resets the cloud DB from the legacy seed
  (importLegacy deletes all rows), so a concurrent run wipes data mid-test.
- The /run manage API is rate limited (~10-20 calls/min); the harness waits out
  RATE_LIMITED and retries, so a full suite takes ~20+ minutes.
- Upload fixtures are generated on demand under /tmp/pinbot-sl (stdlib only).
- Current asset cap is 1,000,000 bytes (platform SQLite max value 1,048,576).
- The legacy seed is imported before and re-imported after the test run so the
  cloud ends in the same state it started in.
"""

from __future__ import annotations

import base64
import json
import re
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
SERVERLESS = HERE.parent
REPO_ROOT = SERVERLESS.parent
sys.path.insert(0, str(HERE))

from harness import (  # noqa: E402
    ADMIN_ID,
    LOCKED_ID,
    SUBSCRIBER_ID,
    RunError,
    run_endpoint,
    run_endpoint_error,
    run_module,
)

SEED_PATH = SERVERLESS / "seed" / "legacy-data.json"
FIXTURES = Path("/tmp/pinbot-sl")
LEGACY = json.loads(SEED_PATH.read_text(encoding="utf-8"))

# --- Self-contained upload fixtures ----------------------------------------
# The upload tests used to rely on pre-generated files in /tmp/pinbot-sl.
# Generate them on demand so the suite works on a clean machine (stdlib only).
_SMALL_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAUUlEQVR42u3PMQ0AMAgAMJgaNKEYWVPBQdI6aFZPXPbiOAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAYF9H3PiAcoEQOt0AAAAAElFTkSuQmCC"
)
# PNG whose IHDR declares 12001 x 1 (over maxImageDimension), valid chunk layout.
_HUGE_DIM_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAATiAAAE4gCAIAAABsEtFuAAAACUlEQVR4nGMAAAABAAFe/335AAAAAElFTkSuQmCC"
)
# ISO-BMFF ftyp box with the heic brand (sniffed as HEIC, rejected with a hint).
_FAKE_HEIC = base64.b64decode(
    "AAAAGGZ0eXBoZWljAAAAAG1pZjFoZWljMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMA=="
)


def _pad_png(base_png: bytes, target_size: int) -> bytes:
    """Return a structurally valid PNG of exactly target_size bytes.

    Inserts one ignored ancillary chunk right before IEND (our header parser
    walks chunks by length and ignores unknown types; CRCs are not verified).
    """
    iend_index = base_png.rfind(b"IEND") - 4
    if iend_index < 8:
        raise ValueError("base PNG has no IEND")
    head, tail = base_png[:iend_index], base_png[iend_index:]
    data_len = target_size - len(base_png) - 12
    if data_len < 4:
        raise ValueError("target too small")
    chunk = data_len.to_bytes(4, "big") + b"tEXt" + b"pad\x00" + b"x" * (data_len - 4) + b"\x00\x00\x00\x00"
    return head + chunk + tail


def ensure_fixtures() -> None:
    """(Re)create the upload fixtures under /tmp/pinbot-sl."""
    FIXTURES.mkdir(parents=True, exist_ok=True)
    (FIXTURES / "small.png").write_bytes(_SMALL_PNG)
    (FIXTURES / "huge.png").write_bytes(_HUGE_DIM_PNG)
    (FIXTURES / "fake.heic").write_bytes(_FAKE_HEIC)
    # Boundary: comfortably under the server 1,000,000-byte cap (and the
    # platform's 1,048,576-byte single-value SQLite limit).
    (FIXTURES / "boundary.png").write_bytes(_pad_png(_SMALL_PNG, 980_000))
    # Oversized: > server cap, must be rejected before any DB write.
    (FIXTURES / "oversized.png").write_bytes(_pad_png(_SMALL_PNG, 1_050_000))


ensure_fixtures()
ADMIN = ADMIN_ID
SUB = SUBSCRIBER_ID
LOCKED = LOCKED_ID

RESULTS: list[tuple[str, bool, str]] = []
_CURRENT = ""


def test(name):
    def deco(fn):
        fn._test_name = name
        return fn

    return deco


def eq(actual, expected, what=""):
    if actual != expected:
        raise AssertionError(f"{what}: expected {expected!r}, got {actual!r}")


def ok(value, what=""):
    if not value:
        raise AssertionError(f"{what}: expected truthy, got {value!r}")
    return value


def has(text, *substrings):
    if text is None:
        raise AssertionError(f"expected error containing {substrings!r}, got success")
    for s in substrings:
        if s not in str(text):
            raise AssertionError(f"error {str(text)!r} does not contain {s!r}")


def run(name, payload=None, user=ADMIN, **kw):
    return run_endpoint(name, payload if payload is not None else {}, user_id=user, **kw)


def err(name, payload=None, user=ADMIN, **kw):
    return run_endpoint_error(name, payload if payload is not None else {}, user_id=user, **kw)


def reset_seed():
    return run("importLegacy", {**LEGACY, "confirm": "replace"})


def run_raw(module, args=None, user=ADMIN, ctx=None):
    return run_module(module, args if args is not None else {}, user_id=user, ctx=ctx)


# ---------------------------------------------------------------------------
# Bot API helpers (test bot from serverless/.tgcloud/test-bot-token)
# ---------------------------------------------------------------------------

def _test_bot_token() -> str:
    return (SERVERLESS / ".tgcloud" / "test-bot-token").read_text(encoding="utf-8").strip()


def bot_api(method, params=None, *, files=None, timeout=30.0):
    token = _test_bot_token()
    if files:
        boundary = "----pinbot-e2e" + str(int(time.time() * 1000))
        chunks: list[bytes] = []
        for key, value in (params or {}).items():
            chunks.append(
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n".encode()
            )
        for key, (filename, content, mime) in files.items():
            chunks.append(
                (
                    f"--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"; filename=\"{filename}\"\r\n"
                    f"Content-Type: {mime}\r\n\r\n"
                ).encode()
                + content
                + b"\r\n"
            )
        chunks.append(f"--{boundary}--\r\n".encode())
        req = urllib.request.Request(
            f"https://api.telegram.org/bot{token}/{method}",
            data=b"".join(chunks),
            method="POST",
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        )
    else:
        req = urllib.request.Request(
            f"https://api.telegram.org/bot{token}/{method}",
            data=urllib.parse.urlencode(params or {}).encode(),
            method="POST",
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode())


def handler_message(payload, *, update_id=900001):
    """Invoke handlers/message with a synthetic message update payload."""
    return run_module(
        "handlers/message",
        payload,
        ctx={"update": {"update_id": update_id, "message": payload}},
        user_id=ADMIN,
    )


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------

@test("legacy import (replace) restores the seed state")
def test_import_legacy():
    payload = {**LEGACY, "confirm": "replace"}
    res = run("importLegacy", payload)
    eq(res.get("categories"), len(LEGACY["categories"]), "categories count")
    eq(res.get("items"), len(LEGACY["items"]), "items count")
    eq(res.get("favorites"), len(LEGACY["favorites"]), "favorites count")
    eq(res.get("views"), len(LEGACY["item_views"]), "views count")
    eq(res.get("clicks"), len(LEGACY["item_click_events"]), "clicks count")
    eq(res.get("settings"), len(LEGACY["settings"]), "settings count")
    nav = run("getNavigation")
    eq([c["id"] for c in nav["categories"]], [3, 1, 2], "category order")
    eq([i["id"] for i in nav["categories"][0]["items"]], [], "cat3 items")
    eq([i["id"] for i in nav["categories"][1]["items"]], [4], "cat1 item ids")
    eq([i["id"] for i in nav["categories"][2]["items"]], [5, 6], "cat2 item ids")
    item6 = nav["categories"][2]["items"][1]
    eq(item6["tags"], ["блог", "личный бренд"], "item6 tags")
    eq(item6["title"], "Тестовый пункт 2", "item6 title")
    eq(nav["categories"][1]["card_style"], "tile", "cat1 card_style")
    eq(nav["categories"][1]["show_progress"], True, "cat1 show_progress")
    eq(nav["favorite_item_ids"], [], "admin favorites initially")
    eq(nav["viewed_item_ids"], [], "admin views initially")
    eq(nav["categories"][0]["title"], "Полезные посты", "first category title")


@test("importLegacy is guarded (admin only, confirm required)")
def test_import_guards():
    has(err("importLegacy", {**LEGACY}, user=ADMIN), "confirm")
    has(err("importLegacy", {**LEGACY, "confirm": "replace"}, user=LOCKED), "Admin only")
    has(err("importLegacy", {**LEGACY, "confirm": "replace"}, user=SUB), "Admin only")
    # Wrong confirm must not destroy data.
    nav = run("getNavigation")
    eq(len(nav["categories"]), 3, "data intact after rejected import")


@test("auth and roles: admin / subscriber / locked")
def test_roles():
    me = run("getMe", user=ADMIN)
    eq(me["user_id"], ADMIN, "admin id")
    eq(me["is_admin"], True, "admin flag")
    eq(me["has_access"], True, "admin access")
    eq(me["channel_id"], "@Voronin_PR", "channel")
    eq(me["display_name"], "Test", "admin display name")
    eq(me["photo_url"], None, "admin photo_url null without initData photo")

    # photo_url from initData is passed through for the header avatar (https only).
    photo_ctx = {
        "initData": {
            "user": {
                "id": ADMIN,
                "first_name": "Test",
                "photo_url": "https://t.me/i/userpic/320/test.jpg",
            }
        }
    }
    photo_me = run_module("endpoints/getMe", {}, ctx=photo_ctx)["result"]
    eq(photo_me["photo_url"], "https://t.me/i/userpic/320/test.jpg", "getMe photo_url passthrough")
    bad_photo_ctx = {
        "initData": {"user": {"id": ADMIN, "first_name": "Test", "photo_url": "javascript:alert(1)"}}
    }
    eq(
        run_module("endpoints/getMe", {}, ctx=bad_photo_ctx)["result"]["photo_url"],
        None,
        "getMe rejects non-https photo_url",
    )

    me_locked = run("getMe", user=LOCKED)
    eq(me_locked["user_id"], LOCKED, "locked id")
    eq(me_locked["is_admin"], False, "locked is_admin")
    eq(me_locked["is_subscriber"], False, "locked is_subscriber")
    eq(me_locked["has_access"], False, "locked has_access")
    eq(me_locked["subscription_reason"], "status=left", "locked reason")

    me_sub = run("getMe", user=SUB)
    eq(me_sub["is_admin"], False, "sub is_admin")
    eq(me_sub["is_subscriber"], True, "sub is_subscriber")
    eq(me_sub["has_access"], True, "sub has_access")
    eq(me_sub["subscription_reason"], None, "sub reason")

    # refresh path must work for both.
    eq(run("getMe", {"refresh": True}, user=LOCKED)["has_access"], False, "locked refresh")
    eq(run("getMe", {"refresh": True}, user=SUB)["has_access"], True, "sub refresh")

    # Missing/invalid user shape in ctx is rejected defensively.
    bad = run_endpoint_error("getMe", {}, user_id=ADMIN)  # sanity: normal ctx works
    ok(bad is None, "getMe error baseline")
    try:
        run_module("endpoints/getMe", {}, ctx={})
        raise AssertionError("getMe with empty ctx should fail")
    except RunError as exc:
        has(exc.description, "Invalid Telegram auth data")

    # Access-gated endpoints.
    for name in ["getNavigation", "listFavorites"]:
        has(err(name, user=LOCKED), "Subscription required")
        ok(run(name, user=SUB) is not None, f"{name} allowed for subscriber")
    has(err("addFavorite", {"item_id": 4}, user=LOCKED), "Subscription required")
    has(err("removeFavorite", {"item_id": 4}, user=LOCKED), "Subscription required")
    has(err("markView", {"item_id": 4}, user=LOCKED), "Subscription required")

    # Admin-only endpoints.
    admin_calls = [
        ("getClickStats", {}),
        ("updateSettings", {"app_title": "x"}),
        ("createCategory", {"title": "x"}),
        ("updateCategory", {"id": 1, "title": "x"}),
        ("deleteCategory", {"id": 1}),
        ("reorderCategories", {"category_ids": [1]}),
        ("createItem", {"category_id": 1, "title": "x", "post_url": "https://t.me/x/1"}),
        ("updateItem", {"id": 4, "title": "x", "post_url": "https://t.me/x/1"}),
        ("deleteItem", {"id": 4}),
        ("reorderItems", {"category_id": 1, "item_ids": [4]}),
        ("uploadAsset", {"filename": "x.png", "content_type": "image/png", "data_base64": "AA=="}),
        ("cleanupAsset", {"asset_url": "https://example.com/a.png"}),
        ("createBotUpload", {}),
        ("getBotUpload", {"token": "0" * 32}),
        ("exportData", {}),
    ]
    for name, payload in admin_calls:
        has(err(name, payload, user=LOCKED), "Admin only")
        has(err(name, payload, user=SUB), "Admin only")


@test("settings: defaults, legacy values, partial update, validation, asset clear")
def test_settings():
    locked_view = run("getSettings", user=LOCKED)
    eq(locked_view["is_admin"], False, "locked is_admin in settings")
    s = locked_view["settings"]
    eq(s["app_title"], "Добро пожаловать", "legacy app_title")
    eq(s["item_count_label"], "Постов", "legacy item_count_label")
    eq(s["items_section_title"], "Посты", "legacy items_section_title")
    eq(s["show_tags_enabled"], False, "legacy show_tags_enabled")
    eq(s["show_progress_enabled"], True, "legacy show_progress_enabled")
    eq(len(s), len(LEGACY["settings"]), "settings key count")
    eq(run("getSettings", user=ADMIN)["is_admin"], True, "admin is_admin in settings")

    # Partial update preserves everything else and trims text.
    res = run("updateSettings", {"app_title": "  E2E заголовок  ", "unknown_key": "ignored"})
    eq(res, {"ok": True}, "updateSettings result")
    s2 = run("getSettings")["settings"]
    eq(s2["app_title"], "E2E заголовок", "updated title trimmed")
    eq(s2["locked_title"], s["locked_title"], "locked_title preserved")
    eq(s2["show_tags_enabled"], False, "bool preserved")
    eq("unknown_key" in s2, False, "unknown key ignored")
    run("updateSettings", {"app_title": "Добро пожаловать"})

    # Validation.
    has(err("updateSettings", {"app_title": None}), "app_title must not be null")
    has(err("updateSettings", {"show_tags_enabled": None}), "show_tags_enabled must not be null")
    has(err("updateSettings", {"app_title": "x" * 5001}), "Setting text must be at most 5000 characters")
    has(err("updateSettings", {"body_font_choice": "x" * 201}), "Value must be at most 200 characters")
    has(err("updateSettings", {"main_background_image": "http://example.com/a.png"}), "External asset URLs must use https")
    has(err("updateSettings", {"main_background_image": "javascript:alert(1)"}), "Asset URL must be an https URL or an uploaded asset")
    has(err("updateSettings", {"main_background_image": 'https://example.com/a"b.png'}), "Asset URL contains invalid characters")
    has(err("updateSettings", {"main_background_image": "https://example.com/" + "a" * 2000}), "Asset URL must be at most 2000 characters")

    # Empty string clears asset fields (old frontend semantics).
    run("updateSettings", {"main_background_image": "https://example.com/bg.png"})
    eq(run("getSettings")["settings"]["main_background_image"], "https://example.com/bg.png", "bg set")
    run("updateSettings", {"main_background_image": ""})
    eq(run("getSettings")["settings"]["main_background_image"], None, "bg cleared by empty string")


@test("categories and items: CRUD, partial updates, ordering, validation")
def test_crud():
    # Create category.
    created = run(
        "createCategory",
        {
            "title": "  E2E категория  ",
            "description": "Описание E2E",
            "card_style": "tile",
            "show_progress": False,
        },
    )
    cid = created["id"]
    ok(isinstance(cid, int), "category id int")
    nav = run("getNavigation")
    cats = {c["id"]: c for c in nav["categories"]}
    cat = cats[cid]
    eq(cat["title"], "E2E категория", "trimmed title")
    eq(cat["sort_order"], 3, "new category sort_order")
    eq(cat["description"], "Описание E2E", "description")
    eq(cat["card_style"], "tile", "card_style")
    eq(cat["show_progress"], False, "show_progress bool")
    eq(cat["items"], [], "empty items")

    # Validation on create.
    has(err("createCategory", {"title": "   "}), "Title must not be empty")
    has(err("createCategory", {"title": "x" * 201}), "Title must be at most 200 characters")
    has(err("createCategory", {"title": "ok", "description": "x" * 5001}), "Description must be at most 5000 characters")
    has(err("createCategory", {"title": "ok", "card_style": "huge"}), "Input should be 'wide' or 'tile'")
    has(err("createCategory", {"title": "ok", "background_image": "http://x.test/bg.png"}), "External asset URLs must use https")

    # Create two items with tag normalization.
    i1 = run(
        "createItem",
        {
            "category_id": cid,
            "title": "  E2E пункт 1  ",
            "post_url": "https://t.me/Voronin_PR/198",
            "description": "Описание пункта",
            "tags": [" a ", "A", "", "b"],
            "image_url": "https://example.com/item.png",
        },
    )["id"]
    i2 = run(
        "createItem",
        {
            "category_id": cid,
            "title": "E2E пункт 2",
            "post_url": "http://example.com/post",
            "tags": ["c"],
        },
    )["id"]
    ok(isinstance(i1, int) and isinstance(i2, int), "item ids")
    nav = run("getNavigation")
    cat = next(c for c in nav["categories"] if c["id"] == cid)
    eq([i["id"] for i in cat["items"]], [i1, i2], "item insertion order")
    first = cat["items"][0]
    eq(first["title"], "E2E пункт 1", "item title trimmed")
    eq(first["tags"], ["a", "b"], "tags normalized")
    eq(first["sort_order"], 0, "first sort_order")
    eq(first["post_url"], "https://t.me/Voronin_PR/198", "post_url")
    eq(first["image_url"], "https://example.com/item.png", "image_url")

    # Item validation.
    has(err("createItem", {"category_id": 999999, "title": "x", "post_url": "https://t.me/x/1"}), "Category does not exist")
    has(err("createItem", {"category_id": cid, "title": "x", "post_url": "javascript:alert(1)"}), "Input should be a valid URL")
    has(err("createItem", {"category_id": cid, "title": "x", "post_url": "data:text/html,x"}), "Input should be a valid URL")
    has(err("createItem", {"category_id": cid, "title": "x", "post_url": "/relative"}), "Input should be a valid URL")
    has(err("createItem", {"category_id": cid, "title": "x", "post_url": ""}), "Post URL must not be empty")
    has(err("createItem", {"category_id": cid, "title": "x", "post_url": "https://t.me/x/" + "a" * 2000}), "Post URL must be at most 2000 characters")
    has(err("createItem", {"category_id": cid, "title": "x", "post_url": "https://t.me/x/1", "tags": ["t" * 51]}), "Each tag must be at most 50 characters")
    has(err("createItem", {"category_id": cid, "title": "x", "post_url": "https://t.me/x/1", "tags": [f"t{i}" for i in range(21)]}), "At most 20 tags are allowed")
    has(err("createItem", {"category_id": cid, "title": "x", "post_url": "https://t.me/x/1", "tags": "not-list"}), "Tags must be a list of strings")

    # Partial category update keeps omitted fields.
    eq(
        run("updateCategory", {"id": cid, "title": "E2E категория 2"}),
        {"ok": True},
        "updateCategory result",
    )
    cat = next(c for c in run("getNavigation")["categories"] if c["id"] == cid)
    eq(cat["title"], "E2E категория 2", "category title updated")
    eq(cat["description"], "Описание E2E", "description preserved")
    eq(cat["card_style"], "tile", "card_style preserved")
    eq(cat["show_progress"], False, "show_progress preserved")
    has(err("updateCategory", {"id": cid, "title": "x", "description": None}), "description must not be null")
    has(err("updateCategory", {"id": cid, "title": "x", "show_progress": None}), "show_progress must not be null")
    has(err("updateCategory", {"id": cid, "title": "x", "card_style": "huge"}), "Input should be 'wide' or 'tile'")
    has(err("updateCategory", {"id": 999999, "title": "x"}), "Category not found")

    # Partial item update keeps omitted fields.
    eq(
        run(
            "updateItem",
            {"id": i1, "title": "E2E пункт 1 обновлён", "post_url": "https://t.me/Voronin_PR/200"},
        ),
        {"ok": True},
        "updateItem result",
    )
    nav = run("getNavigation")
    item = next(i for c in nav["categories"] if c["id"] == cid for i in c["items"] if i["id"] == i1)
    eq(item["title"], "E2E пункт 1 обновлён", "item title updated")
    eq(item["description"], "Описание пункта", "item description preserved")
    eq(item["tags"], ["a", "b"], "item tags preserved")
    eq(item["image_url"], "https://example.com/item.png", "item image preserved")
    has(err("updateItem", {"id": i1, "title": "x", "post_url": "https://t.me/x/1", "tags": None}), "tags must not be null")
    has(err("updateItem", {"id": i1, "title": "x", "post_url": "https://t.me/x/1", "description": None}), "description must not be null")
    has(err("updateItem", {"id": 999999, "title": "x", "post_url": "https://t.me/x/1"}), "Item not found")

    # Reorder items and categories.
    eq(run("reorderItems", {"category_id": cid, "item_ids": [i2, i1]}), {"ok": True}, "reorderItems result")
    cat = next(c for c in run("getNavigation")["categories"] if c["id"] == cid)
    eq([i["id"] for i in cat["items"]], [i2, i1], "items reordered")
    eq(run("reorderCategories", {"category_ids": [cid, 3, 1, 2]}), {"ok": True}, "reorderCategories result")
    nav = run("getNavigation")
    eq([c["id"] for c in nav["categories"]], [cid, 3, 1, 2], "categories reordered")
    eq(run("reorderCategories", {"category_ids": [3, 1, 2, cid]}), {"ok": True}, "restore categories order")

    # Delete category (also deletes its items and user rows), then repeat -> 404.
    eq(run("deleteCategory", {"id": cid}), {"ok": True}, "deleteCategory result")
    nav = run("getNavigation")
    eq(cid in [c["id"] for c in nav["categories"]], False, "category deleted")
    eq(i1 in [i["id"] for c in nav["categories"] for i in c["items"]], False, "item deleted with category")
    has(err("deleteCategory", {"id": cid}), "Category not found")
    has(err("deleteItem", {"id": i1}), "Item not found")


@test("favorites, views, click dedupe and stats")
def test_favorites_views_stats():
    eq(run("listFavorites"), {"item_ids": []}, "admin favorites empty")
    eq(run("addFavorite", {"item_id": 4}), {"ok": True}, "add favorite")
    eq(run("addFavorite", {"item_id": 4}), {"ok": True}, "add favorite idempotent")
    eq(run("listFavorites"), {"item_ids": [4]}, "favorites list")
    eq(run("getNavigation")["favorite_item_ids"], [4], "navigation favorites")
    has(err("addFavorite", {"item_id": 999999}), "Item not found")
    eq(run("removeFavorite", {"item_id": 4}), {"ok": True}, "remove favorite")
    eq(run("removeFavorite", {"item_id": 4}), {"ok": True}, "remove favorite idempotent")
    eq(run("listFavorites"), {"item_ids": []}, "favorites cleared")

    stats0 = run("getClickStats", {})
    eq(stats0["total_clicks"], 3, "legacy clicks")
    eq(stats0["total_views"], 2, "legacy views")
    eq(stats0["total_favorites"], 1, "legacy favorites")
    eq(stats0["total_categories"], 3, "categories count")
    eq(stats0["total_items"], 3, "items count")
    eq(stats0["unique_users"], 1, "legacy unique users")
    eq(stats0["total_users"], 1, "legacy total users")
    eq(stats0["is_full"], False, "summary is_full")
    eq(stats0["summary_limit"], 10, "summary_limit")
    ok(len(stats0["top_categories"]) <= 10, "summary top categories limited")
    ok(len(stats0["top_items"]) <= 10 and len(stats0["weak_items"]) <= 10, "summary items limited")
    for row in stats0["top_categories"]:
        for key in ["id", "title", "clicks", "unique_users", "favorites_marks", "items_count", "total_views", "viewed_users"]:
            ok(key in row, f"category stat field {key}")
    for row in stats0["top_items"]:
        for key in ["id", "title", "category_id", "category_title", "clicks", "unique_users", "favorites_marks"]:
            ok(key in row, f"item stat field {key}")
        ok("sort_order" not in row, "sort_order dropped from stats rows")

    # markView item 4: click + view; immediate repeat deduped.
    eq(run("markView", {"item_id": 4}), {"ok": True}, "markView")
    stats1 = run("getClickStats", {})
    eq(stats1["total_clicks"], 4, "click logged")
    eq(stats1["total_views"], 3, "view logged")
    eq(stats1["unique_users"], 2, "unique users now 2")
    eq(stats1["total_users"], 2, "total users now 2")
    eq(4 in run("getNavigation")["viewed_item_ids"], True, "item 4 viewed")
    eq(run("markView", {"item_id": 4}), {"ok": True}, "markView duplicate")
    eq(run("getClickStats", {})["total_clicks"], 4, "rapid click deduped")
    has(err("markView", {"item_id": 999999}), "Item not found")

    # Wait out the 5s dedupe window; a second click must be counted.
    time.sleep(5.2)
    eq(run("markView", {"item_id": 4}), {"ok": True}, "markView after window")
    eq(run("getClickStats", {})["total_clicks"], 5, "click after window counted")

    full = run("getClickStats", {"full": True})
    eq(full["is_full"], True, "full is_full")
    eq(len(full["top_items"]), full["total_items"], "full returns all items")
    eq(len(full["top_categories"]), full["total_categories"], "full returns all categories")
    ok(len(full["weak_items"]) == full["total_items"], "full weak items count")


@test("assets: upload/get/cleanup, validation, replacement lifecycle")
def test_assets():
    small = (FIXTURES / "small.png").read_bytes()
    b64 = base64.b64encode(small).decode()
    up = run("uploadAsset", {"filename": "small.png", "content_type": "image/png", "data_base64": b64})
    ok(re.fullmatch(r"asset://[0-9a-f]{32}", up["url"]), f"asset url {up.get('url')}")
    eq(up["mime"], "image/png", "upload mime")
    eq(up["kind"], "image", "upload kind")
    eq(up["size"], len(small), "upload size")
    eq(up["name"], "small.png", "upload name")
    eq(up["data_url"], "data:image/png;base64," + b64, "upload data_url")
    a1 = up["url"]

    # getAsset is available to any authenticated caller (locked screen needs it).
    for user in [ADMIN, SUB, LOCKED]:
        got = run("getAsset", {"url": a1}, user=user)
        eq(got["data_url"], up["data_url"], "getAsset data_url")
        eq(got["mime"], "image/png", "getAsset mime")
    has(err("getAsset", {"url": "asset://" + "0" * 32}), "Asset not found")
    has(err("getAsset", {"url": "not-a-url"}), "Asset not found")
    try:
        run_module("endpoints/getAsset", {"url": a1}, ctx={})
        raise AssertionError("getAsset with empty ctx should fail")
    except RunError as exc:
        has(exc.description, "Invalid Telegram auth data")

    # Upload validation.
    has(err("uploadAsset", {"filename": "x.png", "content_type": "image/png", "data_base64": ""}), "File is empty")
    has(err("uploadAsset", {"filename": "x.png", "content_type": "image/png", "data_base64": "!!!not-base64!!!"}), "Unsupported or invalid file type")
    fake = base64.b64encode(b"<html><script>alert(1)</script></html>").decode()
    has(err("uploadAsset", {"filename": "x.png", "content_type": "image/png", "data_base64": fake}), "Unsupported or invalid file type")
    heic = base64.b64encode((FIXTURES / "fake.heic").read_bytes()).decode()
    has(err("uploadAsset", {"filename": "x.heic", "content_type": "image/heic", "data_base64": heic}), "HEIC/HEIF")
    huge = base64.b64encode((FIXTURES / "huge.png").read_bytes()).decode()
    has(err("uploadAsset", {"filename": "huge.png", "content_type": "image/png", "data_base64": huge}), "Image dimensions are too large")
    oversized = base64.b64encode((FIXTURES / "oversized.png").read_bytes()).decode()
    has(err("uploadAsset", {"filename": "oversized.png", "content_type": "image/png", "data_base64": oversized}), "File is too large")

    # Boundary: a 980,000-byte valid PNG fits (server cap is 1,000,000 bytes,
    # safely under the platform's 1,048,576-byte single SQLite value limit);
    # stored and returned intact.
    boundary = (FIXTURES / "boundary.png").read_bytes()
    up_b = run(
        "uploadAsset",
        {"filename": "boundary.png", "content_type": "image/png", "data_base64": base64.b64encode(boundary).decode()},
        timeout=180,
    )
    eq(up_b["size"], len(boundary), "boundary size")
    got_b = run("getAsset", {"url": up_b["url"]})
    eq(len(got_b["data_url"]), len("data:image/png;base64,") + len(base64.b64encode(boundary)), "boundary data length")
    a_boundary = up_b["url"]
    eq(run("cleanupAsset", {"asset_url": a_boundary}), {"ok": True}, "cleanup boundary asset")
    has(err("getAsset", {"url": a_boundary}), "Asset not found")

    # Font upload (Manrope woff2) + settings font lifecycle.
    font = (SERVERLESS / "public" / "fonts" / "manrope-latin.woff2").read_bytes()
    font_b64 = base64.b64encode(font).decode()
    up_font = run("uploadAsset", {"filename": "manrope.woff2", "content_type": "font/woff2", "data_base64": font_b64})
    eq(up_font["kind"], "font", "font kind")
    eq(up_font["mime"], "font/woff2", "font mime")
    eq(up_font["url"].startswith("asset://"), True, "font asset url")
    run("updateSettings", {"body_font_url": up_font["url"]})
    eq(run("getSettings")["settings"]["body_font_url"], up_font["url"], "font url stored")
    run("updateSettings", {"body_font_url": None})
    eq(run("getSettings")["settings"]["body_font_url"], None, "font url cleared")
    has(err("getAsset", {"url": up_font["url"]}), "Asset not found")

    # Settings background asset lifecycle.
    up_bg = run("uploadAsset", {"filename": "small.png", "content_type": "image/png", "data_base64": b64})
    run("updateSettings", {"main_background_image": up_bg["url"]})
    eq(run("getSettings")["settings"]["main_background_image"], up_bg["url"], "bg asset stored")
    run("updateSettings", {"main_background_image": None})
    has(err("getAsset", {"url": up_bg["url"]}), "Asset not found")

    # Category/item asset lifecycle and cascade cleanup on category delete.
    c = run("createCategory", {"title": "E2E assets", "background_image": a1})
    cid = c["id"]
    eq(
        next(x for x in run("getNavigation")["categories"] if x["id"] == cid)["background_image"],
        a1,
        "category asset URL stored raw",
    )
    up_img = run("uploadAsset", {"filename": "small.png", "content_type": "image/png", "data_base64": b64})
    item = run(
        "createItem",
        {"category_id": cid, "title": "E2E asset item", "post_url": "https://t.me/x/1", "image_url": up_img["url"]},
    )
    iid = item["id"]
    # Replace item image: old asset is unused -> deleted; a shared one survives.
    eq(
        run("updateItem", {"id": iid, "title": "E2E asset item", "post_url": "https://t.me/x/1", "image_url": a1}),
        {"ok": True},
        "item image replaced",
    )
    has(err("getAsset", {"url": up_img["url"]}), "Asset not found")
    eq(run("getAsset", {"url": a1})["mime"], "image/png", "shared image asset readable")
    # Clear item image: a1 is still the category background, so it must remain.
    run("updateItem", {"id": iid, "title": "E2E asset item", "post_url": "https://t.me/x/1", "image_url": None})
    eq(run("getAsset", {"url": a1})["mime"], "image/png", "asset still used by category kept")
    # Clearing the category background now frees a1.
    run("updateCategory", {"id": cid, "title": "E2E assets", "background_image": None})
    has(err("getAsset", {"url": a1}), "Asset not found")

    # New assets for category cascade.
    up_bg2 = run("uploadAsset", {"filename": "small.png", "content_type": "image/png", "data_base64": b64})
    up_img2 = run("uploadAsset", {"filename": "small.png", "content_type": "image/png", "data_base64": b64})
    run("updateCategory", {"id": cid, "title": "E2E assets", "background_image": up_bg2["url"]})
    run("updateItem", {"id": iid, "title": "E2E asset item", "post_url": "https://t.me/x/1", "image_url": up_img2["url"]})
    eq(run("deleteCategory", {"id": cid}), {"ok": True}, "delete asset category")
    has(err("getAsset", {"url": up_bg2["url"]}), "Asset not found")
    has(err("getAsset", {"url": up_img2["url"]}), "Asset not found")

    # cleanupAsset refuses to delete a referenced asset and ignores external URLs.
    up_keep = run("uploadAsset", {"filename": "small.png", "content_type": "image/png", "data_base64": b64})
    run("updateSettings", {"main_background_image": up_keep["url"]})
    eq(run("cleanupAsset", {"asset_url": up_keep["url"]}), {"ok": True}, "cleanup referenced no-op")
    eq(run("getAsset", {"url": up_keep["url"]})["mime"], "image/png", "referenced asset kept")
    run("updateSettings", {"main_background_image": None})
    has(err("getAsset", {"url": up_keep["url"]}), "Asset not found")
    eq(run("cleanupAsset", {"asset_url": "https://example.com/x.png"}), {"ok": True}, "external cleanup no-op")
    eq(run("cleanupAsset", {"asset_url": None}), {"ok": True}, "null cleanup no-op")
    has(err("cleanupAsset", {"asset_url": 123}), "Asset URL must be a string")
    has(err("cleanupAsset", {}), "Field required")


@test("bot upload requests: lifecycle, supersede, handler flow, deep link")
def test_bot_uploads():
    created = run("createBotUpload", {})
    token = created["token"]
    ok(re.fullmatch(r"[0-9a-f]{32}", token), f"token format {token}")
    eq(created["bot_username"], "OnlyDostup_bot", "bot username")
    eq(created["deep_link"], f"https://t.me/OnlyDostup_bot?start=upload_{token}", "deep link")

    row = run("getBotUpload", {"token": token})
    eq(row["status"], "pending", "pending")
    eq(row["user_id"], ADMIN, "owner")
    eq(row["kind"], "image", "kind")
    eq(row["asset_url"], None, "no asset yet")
    ok(isinstance(row["created_at"], str) and ":" in row["created_at"], f"created_at shape {row['created_at']!r}")
    has(err("getBotUpload", {"token": "0" * 32}), "Upload request not found")
    has(err("getBotUpload", {"token": token}, user=SUB), "Admin only")

    # Supersede: creating a new request fails the old pending one.
    created2 = run("createBotUpload", {})
    token2 = created2["token"]
    ok(token2 != token, "new token differs")
    old = run("getBotUpload", {"token": token})
    eq(old["status"], "failed", "old request failed")
    eq(old["error_text"], "superseded", "superseded reason")
    eq(run("getBotUpload", {"token": token2})["status"], "pending", "new request pending")

    # Handler: /start with an unknown token -> rejection message, request untouched.
    msg = {
        "message_id": 900001,
        "date": int(time.time()),
        "chat": {"id": ADMIN, "type": "private"},
        "from": {"id": ADMIN, "is_bot": False, "first_name": "Test"},
        "text": "/start upload_" + "f" * 32,
    }
    handler_message(msg)
    eq(run("getBotUpload", {"token": token2})["status"], "pending", "unknown token does not touch pending")

    # Handler: /start upload_<token> sends the "send a photo" prompt.
    msg["text"] = f"/start upload_{token2}"
    handler_message(msg)
    eq(run("getBotUpload", {"token": token2})["status"], "pending", "still pending after prompt")

    # Handler: non-admin must be rejected and must not complete the request.
    msg_nonadmin = {
        "message_id": 900002,
        "date": int(time.time()),
        "chat": {"id": ADMIN, "type": "private"},
        "from": {"id": LOCKED, "is_bot": False, "first_name": "Locked"},
        "text": f"/start upload_{token2}",
    }
    handler_message(msg_nonadmin)
    eq(run("getBotUpload", {"token": token2})["status"], "pending", "non-admin cannot consume")

    # Send a real photo from the test bot to the admin to obtain a file_id, then
    # feed it to handlers/message as an incoming photo update.
    small = (FIXTURES / "small.png").read_bytes()
    status, photo_resp = bot_api(
        "sendPhoto",
        {"chat_id": str(ADMIN), "disable_notification": "true"},
        files={"photo": ("small.png", small, "image/png")},
    )
    eq(status, 200, f"sendPhoto status {photo_resp}")
    ok(photo_resp.get("ok"), f"sendPhoto failed: {photo_resp}")
    photos = photo_resp["result"]["photo"]
    file_id = photos[-1]["file_id"]
    photo_msg = {
        "message_id": 900003,
        "date": int(time.time()),
        "chat": {"id": ADMIN, "type": "private"},
        "from": {"id": ADMIN, "is_bot": False, "first_name": "Test"},
        "photo": photos,
    }
    handler_message(photo_msg)
    done = run("getBotUpload", {"token": token2})
    eq(done["status"], "completed", f"completed after handler: {done}")
    ok(done["asset_url"].startswith("asset://"), f"completed asset url {done['asset_url']}")
    eq(done["file_name"], "telegram-photo.jpg", "completed file name")
    got = run("getAsset", {"url": done["asset_url"]})
    ok(got["data_url"].startswith("data:image/"), "asset data url")
    # No pending request left.
    eq(run("getBotUpload", {"token": token2})["status"], "completed", "stays completed")
    # Clean the completed asset via cleanupAsset.
    run("cleanupAsset", {"asset_url": done["asset_url"]})
    has(err("getAsset", {"url": done["asset_url"]}), "Asset not found")

    # Handler /start without payload and non-photo message must not throw.
    handler_message(
        {
            "message_id": 900004,
            "date": int(time.time()),
            "chat": {"id": ADMIN, "type": "private"},
            "from": {"id": ADMIN, "is_bot": False, "first_name": "Test"},
            "text": "/start",
        }
    )
    handler_message(
        {
            "message_id": 900005,
            "date": int(time.time()),
            "chat": {"id": ADMIN, "type": "private"},
            "from": {"id": ADMIN, "is_bot": False, "first_name": "Test"},
            "text": "hello",
        }
    )


@test("cleanup task runs and is idempotent")
def test_cleanup_task():
    first = run_module("tasks/cleanup", {}, ctx={"task": {"name": "cleanup"}})
    ok(isinstance(first, dict), "cleanup result wrapper")
    second = run_module("tasks/cleanup", {}, ctx={"task": {"name": "cleanup"}})
    ok(isinstance(second, dict), "cleanup idempotent")


@test("exportData: admin only, metadata-only, consistent counts")
def test_export():
    exp = run("exportData", {})
    eq(len(exp["categories"]), 3, "export categories")
    eq(len(exp["items"]), 3, "export items")
    eq(len(exp["settings"]), len(LEGACY["settings"]), "export settings")
    raw = json.dumps(exp, ensure_ascii=False)
    ok("data:image" not in raw and "base64" not in raw.lower(), "export must not embed asset bytes")
    ok(len(raw) < 1_000_000, "export stays well under envelope cap")
    has(err("exportData", {}, user=LOCKED), "Admin only")
    has(err("exportData", {}, user=SUB), "Admin only")


# ---------------------------------------------------------------------------
# Runner
# ---------------------------------------------------------------------------

def main() -> int:
    only = None
    if "-k" in sys.argv:
        only = sys.argv[sys.argv.index("-k") + 1]

    tests = [
        test_import_legacy,
        test_import_guards,
        test_roles,
        test_settings,
        test_crud,
        test_favorites_views_stats,
        test_assets,
        test_bot_uploads,
        test_cleanup_task,
        test_export,
    ]
    failed = 0
    reset_names = {
        "legacy import (replace) restores the seed state",
        "importLegacy is guarded (admin only, confirm required)",
    }
    try:
        for fn in tests:
            name = fn._test_name
            if only and only not in name:
                continue
            started = time.time()
            try:
                if name not in reset_names:
                    reset_seed()
                fn()
            except Exception as exc:  # noqa: BLE001 - test runner
                failed += 1
                RESULTS.append((name, False, f"{type(exc).__name__}: {exc}"))
                print(f"FAIL  {name}\n      {type(exc).__name__}: {exc}")
            else:
                RESULTS.append((name, True, f"{time.time() - started:.2f}s"))
                print(f"PASS  {name}  ({time.time() - started:.2f}s)")
    finally:
        # Always restore the legacy seed after the run, even on failure.
        print("\nrestoring legacy seed ...")
        try:
            res = run("importLegacy", {**LEGACY, "confirm": "replace"})
            print(f"restored: {res}")
        except Exception as exc:  # noqa: BLE001
            print(f"WARNING: restore failed: {type(exc).__name__}: {exc}")
            failed += 1
    print(f"\n{len(RESULTS) - failed if not failed else sum(1 for _, okk, _ in RESULTS if okk)}/{len(RESULTS)} passed, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
