import asyncio
import logging
from io import BytesIO
from pathlib import Path
from uuid import uuid4

from aiogram import Bot, Dispatcher, F
from aiogram.filters import CommandStart
from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup, Message, WebAppInfo
from aiogram.utils.keyboard import InlineKeyboardBuilder

from app import db
from app.config import settings
from app.main import UPLOAD_DIR, _normalize_uploaded_image

logger = logging.getLogger(__name__)

dp = Dispatcher()


def _mini_app_back_markup() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[[InlineKeyboardButton(text="Вернуться в Mini App", web_app=WebAppInfo(url=settings.webapp_url))]]
    )


async def _store_telegram_image(bot: Bot, file_id: str, file_name: str | None, content_type: str | None) -> tuple[str, str | None]:
    telegram_file = await bot.get_file(file_id)
    buffer = BytesIO()
    await bot.download_file(telegram_file.file_path, destination=buffer)
    raw = buffer.getvalue()
    suffix = Path(file_name or telegram_file.file_path or "").suffix.lower()
    raw, suffix = _normalize_uploaded_image(raw, suffix, content_type)
    filename = f"{uuid4().hex}{suffix}"
    target = UPLOAD_DIR / filename
    target.write_bytes(raw)
    return f"/static/uploads/{filename}", file_name


@dp.message(CommandStart())
async def start(message: Message) -> None:
    parts = (message.text or "").split(maxsplit=1)
    start_arg = parts[1].strip() if len(parts) > 1 else ""
    if start_arg.startswith("upload_"):
        token = start_arg.removeprefix("upload_")
        request = await db.get_bot_upload_request(token=token)
        if not request or request["user_id"] != message.from_user.id:
            await message.answer("Запрос на загрузку не найден или принадлежит другому администратору.", reply_markup=_mini_app_back_markup())
            return
        if request["status"] == "completed" and request.get("asset_url"):
            await message.answer(
                "Этот файл уже загружен. Вернитесь в Mini App и выберите результат.",
                reply_markup=_mini_app_back_markup(),
            )
            return
        await message.answer(
            "Отправьте сюда одну фотографию. Бот сохранит ее и вы сможете подставить URL обратно в Mini App.",
            reply_markup=_mini_app_back_markup(),
        )
        return

    kb = InlineKeyboardBuilder()
    kb.button(text="Открыть навигацию", web_app=WebAppInfo(url=settings.webapp_url))
    await message.answer("Открой Mini App для навигации по закрепам.", reply_markup=kb.as_markup())


@dp.message(F.photo)
async def receive_photo(message: Message, bot: Bot) -> None:
    pending = await db.get_pending_bot_upload_request_for_user(message.from_user.id)
    if not pending:
        return
    try:
        photo = message.photo[-1]
        asset_url, file_name = await _store_telegram_image(bot, photo.file_id, "telegram-photo.jpg", "image/jpeg")
        await db.mark_bot_upload_completed(pending["token"], asset_url=asset_url, file_name=file_name)
        await message.answer(
            "Фото сохранено. Вернитесь в Mini App, URL подтянется автоматически.",
            reply_markup=_mini_app_back_markup(),
        )
    except Exception as exc:
        logger.exception("Failed to process uploaded photo for user_id=%s", message.from_user.id)
        await db.mark_bot_upload_failed(pending["token"], str(exc))
        await message.answer(f"Не удалось обработать фото: {exc}", reply_markup=_mini_app_back_markup())


@dp.message(F.document)
async def receive_document(message: Message, bot: Bot) -> None:
    pending = await db.get_pending_bot_upload_request_for_user(message.from_user.id)
    if not pending:
        return
    document = message.document
    if not document or not (document.mime_type or "").startswith("image/"):
        await message.answer("Нужен именно файл изображения.", reply_markup=_mini_app_back_markup())
        return
    try:
        asset_url, file_name = await _store_telegram_image(bot, document.file_id, document.file_name, document.mime_type)
        await db.mark_bot_upload_completed(pending["token"], asset_url=asset_url, file_name=file_name)
        await message.answer(
            "Изображение сохранено. Вернитесь в Mini App, URL подтянется автоматически.",
            reply_markup=_mini_app_back_markup(),
        )
    except Exception as exc:
        logger.exception("Failed to process uploaded document for user_id=%s", message.from_user.id)
        await db.mark_bot_upload_failed(pending["token"], str(exc))
        await message.answer(f"Не удалось обработать файл: {exc}", reply_markup=_mini_app_back_markup())


async def run_bot() -> None:
    bot = Bot(token=settings.bot_token)
    await dp.start_polling(bot, handle_signals=False)


if __name__ == "__main__":
    asyncio.run(run_bot())
