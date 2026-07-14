import json
import logging
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4

from aiogram import Bot
from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app import db
from app.auth import AuthContext, check_subscription, parse_and_validate_init_data
from app.config import settings
from app.schemas import (
    AssetCleanupRequest,
    AppSettingsUpdate,
    CategoryCreate,
    CategoryReorder,
    CategoryUpdate,
    ItemCreate,
    ItemReorder,
    ItemUpdate,
)

logger = logging.getLogger(__name__)

app = FastAPI(title="PinBot Mini App API")
app.mount("/static", StaticFiles(directory="app/static"), name="static")
UPLOAD_DIR = Path("app/static/uploads")
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}
FONT_EXTENSIONS = {".ttf", ".otf", ".woff", ".woff2"}
CONVERTIBLE_IMAGE_CONTENT_TYPES = {
    "image/heic",
    "image/heif",
    "image/heic-sequence",
    "image/heif-sequence",
    "image/tiff",
    "image/bmp",
}

bot = Bot(token=settings.bot_token)
bot_username_cache: str | None = None


def _is_local_upload_url(url: str | None) -> bool:
    return bool(url and url.startswith("/static/uploads/"))


def _upload_url_to_path(url: str) -> Path:
    return UPLOAD_DIR / Path(url).name


async def _cleanup_asset_if_unused(url: str | None) -> None:
    if not _is_local_upload_url(url):
        return
    if await db.is_asset_in_use(url):
        return
    file_path = _upload_url_to_path(url)
    if file_path.exists():
        file_path.unlink()


def _normalize_uploaded_image(raw: bytes, suffix: str, content_type: str | None) -> tuple[bytes, str]:
    normalized_suffix = suffix.lower()
    if normalized_suffix in IMAGE_EXTENSIONS:
        return raw, normalized_suffix

    if not content_type or not content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="Unsupported image format")

    target_suffix = ".jpg" if content_type in CONVERTIBLE_IMAGE_CONTENT_TYPES else ".png"
    source_suffix = normalized_suffix or ".img"

    with tempfile.NamedTemporaryFile(suffix=source_suffix) as source_file:
        source_file.write(raw)
        source_file.flush()
        target_path = Path(source_file.name).with_suffix(target_suffix)
        result = subprocess.run(
            ["magick", source_file.name, "-auto-orient", "-strip", str(target_path)],
            capture_output=True,
            text=True,
        )
        if result.returncode != 0 or not target_path.exists():
            error_hint = (result.stderr or result.stdout or "conversion failed").strip()
            logger.warning("Image conversion failed for content_type=%s: %s", content_type, error_hint)
            if content_type in CONVERTIBLE_IMAGE_CONTENT_TYPES:
                raise HTTPException(
                    status_code=400,
                    detail="HEIC/HEIF photos are not supported on the server yet. Save or export the photo as JPG/PNG and try again.",
                )
            raise HTTPException(status_code=400, detail=f"Unsupported image format: {error_hint}")
        converted = target_path.read_bytes()
        target_path.unlink(missing_ok=True)
        return converted, target_suffix


async def _get_bot_username() -> str:
    global bot_username_cache
    if bot_username_cache:
        return bot_username_cache
    me = await bot.get_me()
    bot_username_cache = me.username or ""
    if not bot_username_cache:
        raise HTTPException(status_code=500, detail="Bot username is not available")
    return bot_username_cache


@app.on_event("startup")
async def startup() -> None:
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    await db.init_db()
    logger.info("PinBot API started")


@app.get("/")
async def root() -> FileResponse:
    return FileResponse("app/static/index.html")


async def get_auth_context(x_telegram_init_data: str = Header(default="")) -> AuthContext:
    if settings.dev_mode and not x_telegram_init_data:
        return AuthContext(
            user_id=settings.dev_user_id,
            username=settings.dev_username,
            first_name="Local",
            last_name="Admin",
            is_admin=settings.dev_is_admin,
            is_subscriber=settings.dev_is_subscriber,
            subscription_reason=None,
        )

    if not x_telegram_init_data:
        raise HTTPException(status_code=401, detail="Missing Telegram auth header")

    parsed = parse_and_validate_init_data(x_telegram_init_data)
    user_raw = parsed.get("user")
    if not user_raw:
        raise HTTPException(status_code=401, detail="Missing user in initData")

    user_data = json.loads(user_raw)
    user_id = int(user_data["id"])
    username = user_data.get("username")
    first_name = user_data.get("first_name")
    last_name = user_data.get("last_name")

    is_subscriber, subscription_reason = await check_subscription(bot, user_id)
    is_admin = user_id in settings.admin_id_set

    return AuthContext(
        user_id=user_id,
        username=username,
        first_name=first_name,
        last_name=last_name,
        is_admin=is_admin,
        is_subscriber=is_subscriber,
        subscription_reason=subscription_reason,
    )


@app.get("/api/me")
async def me(ctx: AuthContext = Depends(get_auth_context)) -> dict:
    name_parts = [x for x in [ctx.first_name, ctx.last_name] if x]
    display_name = " ".join(name_parts).strip()
    if not display_name and ctx.username:
        display_name = f"@{ctx.username}"
    if not display_name:
        display_name = f"ID {ctx.user_id}"
    return {
        "user_id": ctx.user_id,
        "username": ctx.username,
        "first_name": ctx.first_name,
        "last_name": ctx.last_name,
        "display_name": display_name,
        "is_admin": ctx.is_admin,
        "is_subscriber": ctx.is_subscriber,
        "subscription_reason": ctx.subscription_reason,
        "channel_id": settings.channel_id,
    }


@app.get("/api/navigation")
async def navigation(ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_subscriber:
        raise HTTPException(status_code=403, detail="Subscription required")
    return {
        "categories": await db.fetch_categories_with_items(),
        "favorite_item_ids": await db.fetch_favorite_item_ids(ctx.user_id),
        "viewed_item_ids": await db.fetch_viewed_item_ids(ctx.user_id),
    }


@app.get("/api/favorites")
async def favorites(ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_subscriber:
        raise HTTPException(status_code=403, detail="Subscription required")
    return {"item_ids": await db.fetch_favorite_item_ids(ctx.user_id)}


@app.post("/api/favorites/{item_id}")
async def add_favorite(item_id: int, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_subscriber:
        raise HTTPException(status_code=403, detail="Subscription required")
    ok = await db.add_favorite(ctx.user_id, item_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Item not found")
    return {"ok": True}


@app.delete("/api/favorites/{item_id}")
async def remove_favorite(item_id: int, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_subscriber:
        raise HTTPException(status_code=403, detail="Subscription required")
    await db.remove_favorite(ctx.user_id, item_id)
    return {"ok": True}


@app.post("/api/views/{item_id}")
async def mark_view(item_id: int, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_subscriber:
        raise HTTPException(status_code=403, detail="Subscription required")
    click_ok = await db.log_item_click(ctx.user_id, item_id)
    if not click_ok:
        raise HTTPException(status_code=404, detail="Item not found")
    ok = await db.mark_item_viewed(ctx.user_id, item_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Item not found")
    return {"ok": True}


@app.get("/api/stats/clicks")
async def click_stats(full: bool = False, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    return await db.fetch_click_stats(full=full, summary_limit=10)


@app.get("/api/settings")
async def app_settings(ctx: AuthContext = Depends(get_auth_context)) -> dict:
    settings_payload = await db.get_app_settings()
    return {
        "settings": settings_payload,
        "is_admin": ctx.is_admin,
    }


@app.put("/api/settings")
async def edit_app_settings(payload: AppSettingsUpdate, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    old_settings = await db.get_app_settings()
    old_bg = old_settings.get("main_background_image")
    old_body_font = old_settings.get("body_font_url")
    old_heading_font = old_settings.get("heading_font_url")
    new_bg = str(payload.main_background_image) if payload.main_background_image else None
    new_body_font = str(payload.body_font_url) if payload.body_font_url else None
    new_heading_font = str(payload.heading_font_url) if payload.heading_font_url else None

    updated = payload.model_dump()
    updated["body_font_url"] = new_body_font
    updated["heading_font_url"] = new_heading_font
    updated["main_background_image"] = new_bg
    merged_settings = {**old_settings, **updated}
    await db.update_app_settings(merged_settings)

    if old_bg != new_bg:
        await _cleanup_asset_if_unused(old_bg)
    if old_body_font != new_body_font:
        await _cleanup_asset_if_unused(old_body_font)
    if old_heading_font != new_heading_font:
        await _cleanup_asset_if_unused(old_heading_font)
    return {"ok": True}


@app.post("/api/categories")
async def add_category(payload: CategoryCreate, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    category_id = await db.create_category(
        title=payload.title,
        background_image=str(payload.background_image) if payload.background_image else None,
        banner_image=str(payload.banner_image) if payload.banner_image else None,
        description=payload.description,
        card_style=payload.card_style,
        show_progress=payload.show_progress,
    )
    return {"id": category_id}


@app.put("/api/categories/{category_id}")
async def edit_category(
    category_id: int,
    payload: CategoryUpdate,
    ctx: AuthContext = Depends(get_auth_context),
) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    old_assets = await db.get_category_assets(category_id)
    old_bg = old_assets.get("background_image") if old_assets else None
    old_banner = old_assets.get("banner_image") if old_assets else None
    new_bg = str(payload.background_image) if payload.background_image else None
    new_banner = str(payload.banner_image) if payload.banner_image else None
    ok = await db.update_category(
        category_id,
        payload.title,
        new_bg,
        new_banner,
        payload.description,
        payload.card_style,
        payload.show_progress,
    )
    if not ok:
        raise HTTPException(status_code=404, detail="Category not found")
    if old_bg != new_bg:
        await _cleanup_asset_if_unused(old_bg)
    if old_banner != new_banner:
        await _cleanup_asset_if_unused(old_banner)
    return {"ok": True}


@app.delete("/api/categories/{category_id}")
async def remove_category(category_id: int, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    old_assets = await db.get_category_assets(category_id)
    old_item_assets = await db.get_item_assets_by_category(category_id)
    ok = await db.delete_category(category_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Category not found")
    to_cleanup = []
    if old_assets:
        to_cleanup.extend([old_assets.get("background_image"), old_assets.get("banner_image")])
    to_cleanup.extend(old_item_assets)
    for url in set(filter(None, to_cleanup)):
        await _cleanup_asset_if_unused(url)
    return {"ok": True}


@app.put("/api/reorder/categories")
async def reorder_categories(payload: CategoryReorder, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    await db.reorder_categories(payload.category_ids)
    return {"ok": True}


@app.post("/api/items")
async def add_item(payload: ItemCreate, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    try:
        item_id = await db.create_item(
            payload.category_id,
            payload.title,
            str(payload.post_url),
            payload.description,
            str(payload.image_url) if payload.image_url else None,
            payload.tags,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"id": item_id}


@app.put("/api/items/{item_id}")
async def edit_item(item_id: int, payload: ItemUpdate, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    old_image = await db.get_item_asset(item_id)
    new_image = str(payload.image_url) if payload.image_url else None
    ok = await db.update_item(
        item_id,
        payload.title,
        str(payload.post_url),
        payload.description,
        new_image,
        payload.tags,
    )
    if not ok:
        raise HTTPException(status_code=404, detail="Item not found")
    if old_image != new_image:
        await _cleanup_asset_if_unused(old_image)
    return {"ok": True}


@app.delete("/api/items/{item_id}")
async def remove_item(item_id: int, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    old_image = await db.get_item_asset(item_id)
    ok = await db.delete_item(item_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Item not found")
    await _cleanup_asset_if_unused(old_image)
    return {"ok": True}


@app.put("/api/reorder/items")
async def reorder_items(payload: ItemReorder, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    await db.reorder_items(payload.category_id, payload.item_ids)
    return {"ok": True}


@app.post("/api/uploads")
async def upload_image(file: UploadFile = File(...), ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    raw = await file.read()

    suffix = Path(file.filename or "").suffix.lower()
    is_image = suffix in IMAGE_EXTENSIONS or bool(file.content_type and file.content_type.startswith("image/"))
    is_font = suffix in FONT_EXTENSIONS or bool(file.content_type and ("font" in file.content_type or file.content_type in {"application/font-sfnt", "application/x-font-ttf", "application/x-font-otf", "application/octet-stream"}))

    if not is_image and not is_font:
        raise HTTPException(status_code=400, detail="Only image and font files are allowed")

    size_limit = 8 * 1024 * 1024 if is_image else 15 * 1024 * 1024
    if len(raw) > size_limit:
        raise HTTPException(status_code=400, detail="File is too large")

    if is_image:
        raw, suffix = _normalize_uploaded_image(raw, suffix, file.content_type)
        if len(raw) > size_limit:
            raise HTTPException(status_code=400, detail="Image is too large after conversion")
    if is_font and suffix not in FONT_EXTENSIONS:
        suffix = ".woff2"

    filename = f"{uuid4().hex}{suffix}"
    target = UPLOAD_DIR / filename
    target.write_bytes(raw)
    return {"url": f"/static/uploads/{filename}"}


@app.post("/api/bot-uploads")
async def create_bot_upload(ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    token = uuid4().hex
    await db.create_bot_upload_request(token=token, user_id=ctx.user_id, kind="image")
    bot_username = await _get_bot_username()
    deep_link = f"https://t.me/{bot_username}?start={quote(f'upload_{token}')}"
    return {
        "token": token,
        "deep_link": deep_link,
        "bot_username": bot_username,
    }


@app.get("/api/bot-uploads/{token}")
async def get_bot_upload(token: str, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    row = await db.get_bot_upload_request(token=token, user_id=ctx.user_id)
    if not row:
        raise HTTPException(status_code=404, detail="Upload request not found")
    return row


@app.post("/api/uploads/cleanup")
async def cleanup_uploaded_asset(payload: AssetCleanupRequest, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    await _cleanup_asset_if_unused(payload.asset_url)
    return {"ok": True}
