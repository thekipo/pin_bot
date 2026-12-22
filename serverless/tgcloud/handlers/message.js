// Telegram bot update handler (the only update type the bot needs).
//
// Port of app/bot.py:
//  - /start: open-Mini-App button;
//  - /start upload_<token>: admin-only deep link created by createBotUpload;
//  - photo / image document: store the Telegram file as an asset and complete
//    the pending upload request, so the Mini App picks it up via polling.

import { api } from 'sdk';
import { CONFIG } from '../lib/config.js';
import { isAdmin } from '../lib/auth.js';
import { cleanupAssetIfUnused, storeUploadBytes } from '../lib/assets.js';
import { UploadValidationError } from '../lib/errors.js';
import {
  getBotUploadRequest,
  getPendingBotUploadForUser,
  markBotUploadCompleted,
  markBotUploadFailed,
} from '../lib/repo.js';

const MSG_OPEN_HINT = 'Открой Mini App для навигации по закрепам.';
const MSG_UPLOAD_NOT_FOUND = 'Запрос на загрузку не найден или принадлежит другому администратору.';
const MSG_ALREADY_UPLOADED = 'Этот файл уже загружен. Вернитесь в Mini App и выберите результат.';
const MSG_UPLOAD_INACTIVE = 'Запрос на загрузку больше не активен. Создайте новый запрос в Mini App.';
const MSG_SEND_PHOTO =
  'Отправьте сюда одну фотографию. Бот сохранит ее и вы сможете подставить URL обратно в Mini App.';
const MSG_NO_RIGHTS = 'Недостаточно прав для загрузки файла.';
const MSG_NEED_IMAGE = 'Нужен именно файл изображения.';
const MSG_PHOTO_SAVED = 'Фото сохранено. Вернитесь в Mini App, URL подтянется автоматически.';
const MSG_IMAGE_SAVED = 'Изображение сохранено. Вернитесь в Mini App, URL подтянется автоматически.';

function backMarkup() {
  return {
    inline_keyboard: [
      [{ text: 'Вернуться в Mini App', web_app: { url: CONFIG.webappUrl } }],
    ],
  };
}

function openMarkup() {
  return {
    inline_keyboard: [
      [{ text: 'Открыть навигацию', web_app: { url: CONFIG.webappUrl } }],
    ],
  };
}

function reply(chatId, text, replyMarkup) {
  return api.sendMessage({ chat_id: chatId, text, reply_markup: replyMarkup });
}

async function failPending(token, message) {
  try {
    await markBotUploadFailed(token, message);
  } catch (error) {
    console.error('Could not mark bot upload failed', error);
  }
}

async function completePending(token, asset, fileName) {
  const completed = await markBotUploadCompleted(token, asset.url, fileName);
  if (!completed) {
    // The request was superseded/expired while we were downloading: do not
    // leave an unreferenced asset behind.
    await cleanupAssetIfUnused(asset.url);
    return false;
  }
  return true;
}

function pickStartArg(message) {
  if (typeof message.text !== 'string') return null;
  const match = /^\/start(?:@[^\s]+)?(?:\s+([\s\S]*))?$/.exec(message.text.trim());
  if (!match) return null;
  return (match[1] || '').trim();
}

async function handleStart(message, chatId, userId, startArg) {
  if (startArg.startsWith('upload_')) {
    if (!isAdmin(userId)) {
      console.warn(`Rejected bot upload start from non-admin user_id=${userId}`);
      await reply(chatId, MSG_UPLOAD_NOT_FOUND, backMarkup());
      return;
    }
    const token = startArg.slice('upload_'.length);
    const request = token ? await getBotUploadRequest(token) : null;
    if (!request || request.user_id !== userId) {
      await reply(chatId, MSG_UPLOAD_NOT_FOUND, backMarkup());
      return;
    }
    if (request.status === 'completed' && request.asset_url) {
      await reply(chatId, MSG_ALREADY_UPLOADED, backMarkup());
      return;
    }
    if (request.status !== 'pending') {
      await reply(chatId, MSG_UPLOAD_INACTIVE, backMarkup());
      return;
    }
    await reply(chatId, MSG_SEND_PHOTO, backMarkup());
    return;
  }
  await reply(chatId, MSG_OPEN_HINT, openMarkup());
}

async function handlePhoto(message, chatId, userId, pending) {
  if (!isAdmin(userId)) {
    console.warn(`Rejected bot photo upload from non-admin user_id=${userId}`);
    await failPending(pending.token, MSG_NO_RIGHTS);
    await reply(chatId, MSG_NO_RIGHTS, backMarkup());
    return;
  }
  const photo = Array.isArray(message.photo) ? message.photo[message.photo.length - 1] : null;
  const fileId = photo && photo.file_id;
  if (!fileId) return;
  try {
    const raw = await api.getFileContent(fileId);
    const asset = await storeUploadBytes(raw, 'telegram-photo.jpg', 'image/jpeg');
    if (await completePending(pending.token, asset, 'telegram-photo.jpg')) {
      await reply(chatId, MSG_PHOTO_SAVED, backMarkup());
    }
  } catch (error) {
    if (error instanceof UploadValidationError) {
      console.warn(`Rejected bot photo upload for user_id=${userId}: ${error.message}`);
      await failPending(pending.token, error.message);
      await reply(chatId, `Не удалось обработать фото: ${error.message}`, backMarkup());
      return;
    }
    console.error(`Failed to process uploaded photo for user_id=${userId}`, error);
    await failPending(pending.token, 'Не удалось обработать фото.');
    await reply(chatId, 'Не удалось обработать фото. Попробуйте JPG или PNG.', backMarkup());
  }
}

async function handleDocument(message, chatId, userId, pending) {
  if (!isAdmin(userId)) {
    console.warn(`Rejected bot document upload from non-admin user_id=${userId}`);
    await failPending(pending.token, MSG_NO_RIGHTS);
    await reply(chatId, MSG_NO_RIGHTS, backMarkup());
    return;
  }
  const document = message.document;
  if (!document || typeof document.mime_type !== 'string' || !document.mime_type.startsWith('image/')) {
    await reply(chatId, MSG_NEED_IMAGE, backMarkup());
    return;
  }
  try {
    const raw = await api.getFileContent(document.file_id);
    const fileName = typeof document.file_name === 'string' && document.file_name ? document.file_name : null;
    const asset = await storeUploadBytes(raw, fileName, document.mime_type);
    if (await completePending(pending.token, asset, fileName)) {
      await reply(chatId, MSG_IMAGE_SAVED, backMarkup());
    }
  } catch (error) {
    if (error instanceof UploadValidationError) {
      console.warn(`Rejected bot document upload for user_id=${userId}: ${error.message}`);
      await failPending(pending.token, error.message);
      await reply(chatId, `Не удалось обработать файл: ${error.message}`, backMarkup());
      return;
    }
    console.error(`Failed to process uploaded document for user_id=${userId}`, error);
    await failPending(pending.token, 'Не удалось обработать файл.');
    await reply(chatId, 'Не удалось обработать файл. Попробуйте JPG или PNG.', backMarkup());
  }
}

export default async function (message) {
  if (!message || typeof message !== 'object') return;
  const from = message.from;
  const userId = from && Number.isSafeInteger(from.id) ? from.id : null;
  const chatId = message.chat && message.chat.id ? message.chat.id : userId;
  if (!userId || !chatId) return;

  const startArg = pickStartArg(message);
  if (startArg !== null) {
    await handleStart(message, chatId, userId, startArg);
    return;
  }

  // Only media messages can complete an upload; ignore everything else (same
  // as app/bot.py, whose photo/document handlers return when no pending
  // request exists).
  const hasPhoto = Array.isArray(message.photo) && message.photo.length > 0;
  const hasDocument = Boolean(message.document);
  if (!hasPhoto && !hasDocument) return;

  const pending = await getPendingBotUploadForUser(userId);
  if (!pending) return;

  if (hasPhoto) {
    await handlePhoto(message, chatId, userId, pending);
  } else {
    await handleDocument(message, chatId, userId, pending);
  }
}
