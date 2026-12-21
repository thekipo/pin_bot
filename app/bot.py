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
from app import main as api_main
from app.config import settings

logger = logging.getLogger(__name__)

dp = Dispatcher()


def _is_admin_user(user_id: int) -> bool:
    return user_id in settings.admin_id_set


def _mini_app_back_markup() -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[[InlineKeyboardButton(text="Вернуться в Mini App", web_app=WebAppInfo(url=settings.webapp_url))]]
    )


async def _store_telegram_image(
    bot: Bot,
    file_id: str,
    file_name: str | None,
    content_type: str | None,
) -> tuple[str, str | None]:
    telegram_file = await bot.get_file(file_id)
    file_size = getattr(telegram_file, "file_size", None)
    if isinstance(file_size, int) and file_size > api_main.MAX_BOT_DOWNLOAD_BYTES:
        raise api_main.UploadValidationError("File is too large")
    buffer = BytesIO()
    await bot.download_file(telegram_file.file_path, destination=buffer)
    raw = buffer.getvalue()
    if len(raw) > api_main.MAX_BOT_DOWNLOAD_BYTES:
        raise api_main.UploadValidationError("File is too large")

    suffix = Path(file_name or getattr(telegram_file, "file_path", "") or "").suffix.lower()
    allowed_suffixes = api_main.IMAGE_EXTENSIONS | api_main.FONT_EXTENSIONS
    declared_name = file_name if suffix in allowed_suffixes else None
    processed, extension = api_main._prepare_upload(raw, declared_name, content_type)

    api_main.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    stored_name = f"{uuid4().hex}{extension}"
    target = api_main.UPLOAD_DIR / stored_name
    target.write_bytes(processed)
    return f"/static/uploads/{stored_name}", file_name


@dp.message(CommandStart())
async def start(message: Message) -> None:
    parts = (message.text or "").split(maxsplit=1)
    start_arg = parts[1].strip() if len(parts) > 1 else ""
    if start_arg.startswith("upload_"):
        if not _is_admin_user(message.from_user.id):
            logger.warning("Rejected bot upload start from non-admin user_id=%s", message.from_user.id)
            await message.answer(
                "Запрос на загрузку не найден или принадлежит другому администратору.",
                reply_markup=_mini_app_back_markup(),
            )
            return
        token = start_arg.removeprefix("upload_")
        request = await db.get_bot_upload_request(token=token)
        if not request or request["user_id"] != message.from_user.id:
            await message.answer(
                "Запрос на загрузку не найден или принадлежит другому администратору.",
                reply_markup=_mini_app_back_markup(),
            )
            return
        if request["status"] == "completed" and request.get("asset_url"):
            await message.answer(
                "Этот файл уже загружен. Вернитесь в Mini App и выберите результат.",
                reply_markup=_mini_app_back_markup(),
            )
            return
        if request["status"] != "pending":
            await message.answer(
                "Запрос на загрузку больше не активен. Создайте новый запрос в Mini App.",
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
    if not _is_admin_user(message.from_user.id):
        logger.warning("Rejected bot photo upload from non-admin user_id=%s", message.from_user.id)
        await db.mark_bot_upload_failed(pending["token"], "Недостаточно прав для загрузки файла.")
        await message.answer("Недостаточно прав для загрузки файла.", reply_markup=_mini_app_back_markup())
        return
    try:
        photo = message.photo[-1]
        asset_url, file_name = await _store_telegram_image(bot, photo.file_id, "telegram-photo.jpg", "image/jpeg")
        await db.mark_bot_upload_completed(pending["token"], asset_url=asset_url, file_name=file_name)
        await message.answer(
            "Фото сохранено. Вернитесь в Mini App, URL подтянется автоматически.",
            reply_markup=_mini_app_back_markup(),
        )
    except api_main.UploadValidationError as exc:
        logger.warning("Rejected bot photo upload for user_id=%s: %s", message.from_user.id, exc.message)
        await db.mark_bot_upload_failed(pending["token"], exc.message)
        await message.answer(f"Не удалось обработать фото: {exc.message}", reply_markup=_mini_app_back_markup())
    except Exception:
        logger.exception("Failed to process uploaded photo for user_id=%s", message.from_user.id)
        await db.mark_bot_upload_failed(pending["token"], "Не удалось обработать фото.")
        await message.answer(
            "Не удалось обработать фото. Попробуйте JPG или PNG.",
            reply_markup=_mini_app_back_markup(),
        )


@dp.message(F.document)
async def receive_document(message: Message, bot: Bot) -> None:
    pending = await db.get_pending_bot_upload_request_for_user(message.from_user.id)
    if not pending:
        return
    if not _is_admin_user(message.from_user.id):
        logger.warning("Rejected bot document upload from non-admin user_id=%s", message.from_user.id)
        await db.mark_bot_upload_failed(pending["token"], "Недостаточно прав для загрузки файла.")
        await message.answer("Недостаточно прав для загрузки файла.", reply_markup=_mini_app_back_markup())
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
    except api_main.UploadValidationError as exc:
        logger.warning("Rejected bot document upload for user_id=%s: %s", message.from_user.id, exc.message)
        await db.mark_bot_upload_failed(pending["token"], exc.message)
        await message.answer(f"Не удалось обработать файл: {exc.message}", reply_markup=_mini_app_back_markup())
    except Exception:
        logger.exception("Failed to process uploaded document for user_id=%s", message.from_user.id)
        await db.mark_bot_upload_failed(pending["token"], "Не удалось обработать файл.")
        await message.answer(
            "Не удалось обработать файл. Попробуйте JPG или PNG.",
            reply_markup=_mini_app_back_markup(),
        )


async def run_bot() -> None:
    bot = Bot(token=settings.bot_token)
    await dp.start_polling(bot, handle_signals=False)


if __name__ == "__main__":
    asyncio.run(run_bot())
