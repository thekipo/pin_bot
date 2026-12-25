// Admin-only channel posting composer.
//
// Everything is driven from the admin's private chat with the bot:
// media -> text (HTML + premium emoji) -> optional button(s) -> preview ->
// publish now / schedule. Scheduled posts are persisted in `channel_posts` and
// published by tasks/publishPosts.js (cron every minute + an exact-time task).

import { api, tasks } from 'sdk';
import { CONFIG } from './config.js';
import { describeError } from './errors.js';
import { nowSeconds } from './util.js';
import {
  formatLocalDateTime,
  formatTzLabel,
  normalizeTzOffset,
  parseScheduleText,
  quickScheduleTarget,
} from './postTime.js';
import { convertIncomingText, plainTextFromHtml } from './postText.js';
import { validateButtonText, validateButtonUrl } from './postingRules.js';
import {
  POST_STATUS,
  POST_STEP,
  EDITABLE_STATUSES,
  createChannelPost,
  updateChannelPost,
  cancelDraftPosts,
  findInputPost,
  getChannelPostForAdmin,
  listAdminPosts,
  claimPostForPublish,
  markPostPublished,
  markPostFailed,
  markPostCancelled,
  postHasContent,
  publishPostToChannel,
  sendPostToChat,
  getAdminPostingTzOffset,
  formatPostError,
} from './channelPosts.js';
import * as panels from './postingPanels.js';

function isAdminId(userId) {
  return Number.isSafeInteger(userId) && CONFIG.adminIds.includes(userId);
}

// ---------------------------------------------------------------------------
// Telegram message helpers
// ---------------------------------------------------------------------------

async function answerCallback(query, text = '', showAlert = false) {
  if (!query || !query.id) return;
  try {
    const params = { callback_query_id: query.id };
    if (text) params.text = String(text).slice(0, 200);
    if (showAlert) params.show_alert = true;
    await api.answerCallbackQuery(params);
  } catch (error) {
    // Synthetic test callbacks / expired queries cannot be answered; that is
    // harmless because the UI edit (if any) still happened.
    const description = String(error?.description || error?.message || '');
    if (!description.includes('query is too old') && !description.includes('query ID is invalid')) {
      console.warn(`answerCallbackQuery failed: ${describeError(error)}`);
    }
  }
}

async function sendAdmin(adminId, text, replyMarkup, { silent = true } = {}) {
  const params = {
    chat_id: adminId,
    text: String(text),
    parse_mode: 'HTML',
    disable_notification: Boolean(silent),
    link_preview_options: { is_disabled: true },
  };
  if (replyMarkup && replyMarkup.inline_keyboard && replyMarkup.inline_keyboard.length) {
    params.reply_markup = replyMarkup;
  }
  const sent = await api.sendMessage(params);
  // Message ids in logs let E2E scripts/operators clean up test conversations
  // (the composer itself stores only the currently active preview/control).
  console.log('posting: admin message sent', {
    adminId,
    messageId: sent && sent.message_id,
    silent: Boolean(silent),
  });
  return sent;
}

async function deleteMessageSafe(chatId, messageId) {
  if (!chatId || !messageId) return false;
  try {
    await api.deleteMessage({ chat_id: chatId, message_id: Number(messageId) });
    return true;
  } catch (error) {
    const code = Number(error?.code);
    if (code !== 400) {
      console.warn(`deleteMessage(${chatId}/${messageId}) failed: ${describeError(error)}`);
    }
    return false;
  }
}

async function editControl(post, panelData) {
  if (!post.controlMessageId) return false;
  const params = {
    chat_id: post.adminId,
    message_id: Number(post.controlMessageId),
    text: panelData.text,
    parse_mode: 'HTML',
    reply_markup: panelData.reply_markup,
    link_preview_options: { is_disabled: true },
  };
  try {
    await api.editMessageText(params);
    return true;
  } catch (error) {
    const description = String(error?.description || error?.message || '');
    if (description.includes('message is not modified')) return true;
    return false;
  }
}

async function savePost(post, patch) {
  const updated = await updateChannelPost(post.id, patch);
  Object.assign(post, updated);
  return post;
}

async function deletePrompt(post) {
  const messageId = post.promptMessageId;
  if (messageId) {
    await deleteMessageSafe(post.adminId, messageId);
    post.promptMessageId = null;
  }
}

async function cleanupPostMessages(post) {
  await deleteMessageSafe(post.adminId, post.previewMessageId);
  await deleteMessageSafe(post.adminId, post.controlMessageId);
  await deleteMessageSafe(post.adminId, post.promptMessageId);
  post.previewMessageId = null;
  post.controlMessageId = null;
  post.promptMessageId = null;
}

async function sendPrompt(post, panelData, { step, silent = true } = {}) {
  await deletePrompt(post);
  const sent = await sendAdmin(post.adminId, panelData.text, panelData.reply_markup, { silent });
  await savePost(post, { step, promptMessageId: sent.message_id });
  return sent;
}

// Edits the control message in place when possible, otherwise sends a new one.
async function showPanel(post, panelData, { step = POST_STEP.PREVIEW } = {}) {
  await deletePrompt(post);
  let edited = await editControl(post, panelData);
  let controlId = post.controlMessageId;
  if (!edited) {
    const sent = await sendAdmin(post.adminId, panelData.text, panelData.reply_markup, {
      silent: true,
    });
    controlId = sent.message_id;
  }
  await savePost(post, {
    step,
    promptMessageId: null,
    controlMessageId: controlId,
  });
  return post;
}

async function restorePreviewPanel(post) {
  await deletePrompt(post);
  await savePost(post, { buttonDraft: null });
  if (post.previewMessageId) {
    await showPanel(post, panels.buildControlPanel(post), { step: POST_STEP.PREVIEW });
  } else {
    await renderPreviewOrReport(post);
  }
}

// Sends the real post as a preview, then the control panel under it. The old
// preview/control are deleted only after the new preview was accepted by
// Telegram, so a validation error never destroys the previous preview.
async function renderPreview(post) {
  const preview = await sendPostToPreview(post);
  const oldPreview = post.previewMessageId;
  const oldControl = post.controlMessageId;
  await deletePrompt(post);
  if (oldPreview) await deleteMessageSafe(post.adminId, oldPreview);
  if (oldControl) await deleteMessageSafe(post.adminId, oldControl);

  const panelData = panels.buildControlPanel(post);
  const control = await sendAdmin(post.adminId, panelData.text, panelData.reply_markup, {
    silent: true,
  });
  await savePost(post, {
    step: POST_STEP.PREVIEW,
    promptMessageId: null,
    previewMessageId: preview.message_id,
    controlMessageId: control.message_id,
  });
  console.log('posting: preview sent', {
    postId: post.id,
    previewMessageId: preview.message_id,
    controlMessageId: control.message_id,
  });
  return { preview, control };
}

async function sendPostToPreview(post) {
  return sendPostToChat({
    chatId: post.adminId,
    post,
    disableNotification: true,
  });
}

async function renderPreviewOrReport(post) {
  try {
    await renderPreview(post);
    return true;
  } catch (error) {
    console.error('posting: preview failed', error);
    const message = formatPostError(error);
    await deletePrompt(post);
    await savePost(post, {
      step: POST_STEP.PREVIEW,
      promptMessageId: null,
      buttonDraft: null,
    });
    try {
      await sendAdmin(
        post.adminId,
        `⚠️ <b>Telegram не принял предпросмотр</b>\n${panels.escapeHtml(message)}\n\nИзмените текст или медиа и попробуйте снова.`,
        null,
        { silent: true },
      );
    } catch (sendError) {
      console.error('posting: could not report preview failure', sendError);
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// Validation / scheduling
// ---------------------------------------------------------------------------

export function validatePostContent(post) {
  if (!postHasContent(post)) return 'Добавьте текст или медиа.';
  const hasMedia = post.mediaType && post.mediaType !== 'none';
  const maxLength = hasMedia ? CONFIG.postingCaptionMaxLength : CONFIG.postingTextMaxLength;
  const length = plainTextFromHtml(post.textHtml || '').length;
  if (length > maxLength) {
    return hasMedia
      ? `Текст для поста с медиа — до ${maxLength} символов.`
      : `Текст поста — до ${maxLength} символов.`;
  }
  if (!hasMedia && length === 0) return 'Для поста без медиа нужен текст.';
  if (hasMedia && !post.mediaFileId) {
    return 'Медиа не загружено. Пришлите фото, видео или GIF ещё раз.';
  }
  if (Array.isArray(post.buttons) && post.buttons.length > CONFIG.postingMaxButtons) {
    return `Можно добавить не больше ${CONFIG.postingMaxButtons} кнопок.`;
  }
  return null;
}

async function applySchedule(post, scheduledAt) {
  const now = nowSeconds();
  if (!Number.isSafeInteger(scheduledAt) || scheduledAt < now + CONFIG.postingMinScheduleLeadSeconds) {
    return { ok: false, error: 'Время публикации должно быть минимум через минуту.' };
  }
  const validationError = validatePostContent(post);
  if (validationError) return { ok: false, error: validationError };

  await deletePrompt(post);
  await savePost(post, {
    status: POST_STATUS.SCHEDULED,
    scheduledAt,
    errorText: null,
    step: POST_STEP.PREVIEW,
    promptMessageId: null,
  });
  await showPanel(post, panels.buildControlPanel(post), { step: POST_STEP.PREVIEW });

  // The cron schedule is the safety net; an exact-time task gives minute
  // precision when the target is within the platform's 24h enqueue window.
  const remaining = scheduledAt - now;
  if (remaining > 0 && remaining <= 24 * 3600) {
    try {
      await tasks.enqueue('publishPosts', {}, { at: scheduledAt + 1 });
    } catch (error) {
      console.warn(`posting: could not enqueue exact publish task: ${describeError(error)}`);
    }
  }
  return { ok: true };
}

async function prepareEditable(post) {
  if (!EDITABLE_STATUSES.includes(post.status)) {
    return {
      ok: false,
      error:
        post.status === POST_STATUS.PUBLISHED
          ? 'Пост уже опубликован — его нельзя изменить.'
          : post.status === POST_STATUS.PUBLISHING
            ? 'Пост сейчас публикуется.'
            : 'Пост уже отменён.',
    };
  }
  if (post.status === POST_STATUS.FAILED) {
    await savePost(post, {
      status: POST_STATUS.DRAFT,
      errorText: null,
      scheduledAt: null,
      publishedMessageId: null,
      emojiStripped: false,
    });
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Commands / flow entry points
// ---------------------------------------------------------------------------

export async function startNewPostFlow(adminId, { tzOffsetMinutes } = {}) {
  const drafts = await cancelDraftPosts(adminId);
  for (const draft of drafts) await cleanupPostMessages(draft);
  const offset = normalizeTzOffset(
    tzOffsetMinutes === undefined || tzOffsetMinutes === null
      ? await getAdminPostingTzOffset(adminId)
      : tzOffsetMinutes,
  );
  const post = await createChannelPost(adminId, offset);
  const prompt = panels.mediaPrompt(post);
  const sent = await sendAdmin(adminId, prompt.text, prompt.reply_markup, { silent: true });
  await savePost(post, { promptMessageId: sent.message_id, step: POST_STEP.MEDIA });
  return post;
}

export async function listPosts(adminId, { send = true } = {}) {
  const posts = await listAdminPosts(adminId, 12);
  const data = panels.postsList(posts);
  if (!send) return data;
  await sendAdmin(adminId, data.text, data.reply_markup, { silent: true });
  return data;
}

export async function openPost(adminId, postId) {
  const post = await getChannelPostForAdmin(postId, adminId);
  if (!post) {
    await sendAdmin(adminId, 'Пост не найден или уже удалён.', null);
    return null;
  }

  const resumeStep = post.step;
  await deletePrompt(post);
  await deleteMessageSafe(adminId, post.previewMessageId);
  await deleteMessageSafe(adminId, post.controlMessageId);
  post.previewMessageId = null;
  post.controlMessageId = null;
  post.promptMessageId = null;

  if (post.status === POST_STATUS.PUBLISHED || post.status === POST_STATUS.CANCELLED || post.status === POST_STATUS.PUBLISHING) {
    await savePost(post, { previewMessageId: null, controlMessageId: null, promptMessageId: null });
    const panelData = panels.buildControlPanel(post);
    const sent = await sendAdmin(adminId, panelData.text, panelData.reply_markup, { silent: true });
    await savePost(post, { controlMessageId: sent.message_id });
    return post;
  }

  // Draft with no content yet: resume the composer prompt instead of trying to
  // preview an empty post.
  if (post.status === POST_STATUS.DRAFT && !postHasContent(post)) {
    const step = resumeStep === POST_STEP.TEXT ? POST_STEP.TEXT : POST_STEP.MEDIA;
    const panelData = step === POST_STEP.TEXT ? panels.textPrompt(post) : panels.mediaPrompt(post);
    await savePost(post, { previewMessageId: null, controlMessageId: null, promptMessageId: null, step });
    await sendPrompt(post, panelData, { step });
    return post;
  }

  await savePost(post, { previewMessageId: null, controlMessageId: null, promptMessageId: null, step: POST_STEP.PREVIEW });
  await renderPreviewOrReport(post);
  return post;
}

export async function handlePostingCommand(message, startArg) {
  if (!message || typeof message !== 'object') return false;
  const from = message.from;
  const userId = from && Number.isSafeInteger(from.id) ? from.id : null;
  const chat = message.chat;
  if (!isAdminId(userId)) return false;

  const text = typeof message.text === 'string' ? message.text.trim() : '';
  let command = null;
  if (startArg === null || startArg === undefined) {
    const match = /^\/(post|posts)(?:@[^\s]+)?(?:\s|$)/i.exec(text);
    if (match) command = match[1].toLowerCase();
    if (!command) return false;
  }

  const isPrivate = Boolean(chat && chat.type === 'private' && chat.id === userId);
  if (!isPrivate) {
    try {
      await api.sendMessage({
        chat_id: chat && chat.id ? chat.id : userId,
        text: 'Постинг в канал доступен только в личном чате с ботом. Напишите /post там.',
        disable_notification: true,
      });
    } catch (error) {
      console.warn(`posting: could not reply in non-private chat: ${describeError(error)}`);
    }
    return true;
  }

  if (startArg !== null && startArg !== undefined && startArg !== '') {
    if (startArg === 'posts') {
      await listPosts(userId);
      return true;
    }
    const openMatch = /^post_open_(\d+)$/.exec(startArg);
    if (openMatch) {
      await openPost(userId, Number(openMatch[1]));
      return true;
    }
    const startMatch = /^post(?:_(-?\d+))?$/.exec(startArg);
    if (startMatch) {
      const offset =
        startMatch[1] !== undefined ? normalizeTzOffset(Number(startMatch[1])) : undefined;
      await startNewPostFlow(userId, { tzOffsetMinutes: offset });
      return true;
    }
    return false;
  }

  if (command === 'post') {
    await startNewPostFlow(userId);
    return true;
  }
  if (command === 'posts') {
    await listPosts(userId);
    return true;
  }
  return false;
}

function extractMedia(message) {
  const photos = Array.isArray(message.photo) ? message.photo : [];
  if (photos.length) {
    const photo = photos[photos.length - 1];
    if (photo && typeof photo.file_id === 'string' && photo.file_id) {
      return { type: 'photo', fileId: photo.file_id };
    }
  }
  if (message.animation && typeof message.animation.file_id === 'string' && message.animation.file_id) {
    return { type: 'animation', fileId: message.animation.file_id };
  }
  if (message.video && typeof message.video.file_id === 'string' && message.video.file_id) {
    return { type: 'video', fileId: message.video.file_id };
  }
  return null;
}

async function resendMediaPrompt(post, note) {
  await sendPrompt(post, panels.mediaPrompt(post, { note }), { step: POST_STEP.MEDIA });
}

async function resendTextPrompt(post, note) {
  await sendPrompt(post, panels.textPrompt(post, { note }), { step: POST_STEP.TEXT });
}

async function resendButtonTitlePrompt(post, note) {
  await sendPrompt(post, panels.buttonTitlePrompt(post, { note }), { step: POST_STEP.BUTTON_TEXT });
}

async function resendButtonUrlPrompt(post, note) {
  await sendPrompt(post, panels.buttonUrlPrompt(post, { note }), { step: POST_STEP.BUTTON_URL });
}

async function resendButtonColorPrompt(post, note) {
  await sendPrompt(post, panels.buttonColorPrompt(post, { note }), { step: POST_STEP.BUTTON_COLOR });
}

async function resendScheduleInputPrompt(post, note) {
  await sendPrompt(post, panels.scheduleInputPrompt(post, { note }), { step: POST_STEP.SCHEDULE_INPUT });
}

export async function handlePostingMessage(message) {
  if (!message || typeof message !== 'object') return false;
  const from = message.from;
  const userId = from && Number.isSafeInteger(from.id) ? from.id : null;
  const chat = message.chat;
  if (!isAdminId(userId)) return false;
  if (!chat || chat.type !== 'private' || chat.id !== userId) return false;

  const post = await findInputPost(userId);
  if (!post) return false;

  const media = extractMedia(message);
  const text = typeof message.text === 'string' ? message.text : null;
  const unsupportedMedia = Boolean(message.document || message.video_note || message.sticker);

  try {
    switch (post.step) {
      case POST_STEP.MEDIA:
        if (media) {
          // A media prompt opened from an existing preview ("Изменить/Добавить
          // медиа") keeps the current text and returns to the preview; the
          // initial step (no preview yet) moves on to the caption/text step.
          await handleMediaInput(post, media, { editing: Boolean(post.previewMessageId) });
          return true;
        }
        await resendMediaPrompt(
          post,
          unsupportedMedia
            ? 'Файлом не принимаю: отправьте изображение как фото, а видео или GIF — как видео/GIF.'
            : 'Сейчас нужно прислать фото, видео или GIF (или нажать «Без медиа»).',
        );
        return true;
      case POST_STEP.TEXT:
        if (text !== null) {
          await handleTextInput(post, message);
          return true;
        }
        await resendTextPrompt(post, 'Сейчас нужен текст поста, а не медиа.');
        return true;
      case POST_STEP.BUTTON_TEXT:
        if (text !== null) {
          await handleButtonTitleInput(post, text);
          return true;
        }
        await resendButtonTitlePrompt(post, 'Сейчас нужно название кнопки текстом.');
        return true;
      case POST_STEP.BUTTON_URL:
        if (text !== null) {
          await handleButtonUrlInput(post, text);
          return true;
        }
        await resendButtonUrlPrompt(post, 'Сейчас нужна ссылка для кнопки текстом.');
        return true;
      case POST_STEP.BUTTON_COLOR:
        await resendButtonColorPrompt(post, 'Выберите цвет кнопки кнопками ниже.');
        return true;
      case POST_STEP.SCHEDULE_INPUT:
        if (text !== null) {
          await handleScheduleInput(post, text);
          return true;
        }
        await resendScheduleInputPrompt(post, 'Сейчас нужна дата и время сообщением.');
        return true;
      case POST_STEP.PREVIEW:
        if (post.status === POST_STATUS.DRAFT) {
          if (media) {
            await handleMediaInput(post, media, { editing: true });
            return true;
          }
          if (text !== null) {
            await handleTextInput(post, message);
            return true;
          }
          await sendAdmin(
            post.adminId,
            'Пришлите новый текст или медиа, либо выберите действие кнопками выше.',
            null,
          );
          return true;
        }
        await sendAdmin(
          post.adminId,
          post.status === POST_STATUS.SCHEDULED
            ? 'Пост запланирован. Нажмите «Изменить текст» или «Изменить медиа» на панели управления.'
            : 'Нажмите «Повторить» или «Изменить текст/медиа» на панели управления.',
          null,
        );
        return true;
      default:
        return false;
    }
  } catch (error) {
    console.error('posting: message handling failed', error);
    try {
      await sendAdmin(
        userId,
        `⚠️ Не удалось обработать сообщение: ${panels.escapeHtml(formatPostError(error))}`,
        null,
      );
    } catch (sendError) {
      console.error('posting: could not report message failure', sendError);
    }
    return true;
  }
}

async function handleMediaInput(post, media, { editing }) {
  if (editing) {
    const textLength = plainTextFromHtml(post.textHtml || '').length;
    if (textLength > CONFIG.postingCaptionMaxLength) {
      await resendMediaPrompt(
        post,
        `Текст поста длиннее ${CONFIG.postingCaptionMaxLength} символов — сначала сократите его через «Изменить текст», затем добавьте медиа.`,
      );
      return;
    }
    await deletePrompt(post);
    await savePost(post, {
      mediaType: media.type,
      mediaFileId: media.fileId,
      step: POST_STEP.PREVIEW,
      promptMessageId: null,
      errorText: null,
      buttonDraft: null,
    });
    await renderPreviewOrReport(post);
    return;
  }

  await deletePrompt(post);
  await savePost(post, {
    mediaType: media.type,
    mediaFileId: media.fileId,
    step: POST_STEP.TEXT,
    promptMessageId: null,
    errorText: null,
    buttonDraft: null,
  });
  await sendPrompt(post, panels.textPrompt(post), { step: POST_STEP.TEXT });
}

async function handleTextInput(post, message) {
  const raw = typeof message.text === 'string' ? message.text : '';
  const entities = Array.isArray(message.entities) ? message.entities : [];
  const hasMedia = post.mediaType && post.mediaType !== 'none';
  const maxLength = hasMedia ? CONFIG.postingCaptionMaxLength : CONFIG.postingTextMaxLength;
  const result = convertIncomingText(raw, entities, {
    kind: hasMedia ? 'caption' : 'text',
    limit: maxLength,
    requireText: true,
  });
  if (!result || !result.ok) {
    await resendTextPrompt(post, (result && result.error) || 'Не удалось обработать текст.');
    return;
  }
  await deletePrompt(post);
  await savePost(post, {
    textHtml: result.html,
    step: POST_STEP.PREVIEW,
    promptMessageId: null,
    errorText: null,
    buttonDraft: null,
  });
  const ok = await renderPreviewOrReport(post);
  if (!ok) {
    await sendPrompt(
      post,
      panels.textPrompt(post, {
        note: 'Telegram не принял разметку. Проверьте HTML-теги и премиум-эмодзи.',
      }),
      { step: POST_STEP.TEXT },
    );
  }
}

async function handleButtonTitleInput(post, rawText) {
  const result = validateButtonText(rawText);
  if (!result || !result.ok) {
    await resendButtonTitlePrompt(post, (result && result.error) || 'Некорректное название кнопки.');
    return;
  }
  const draft = post.buttonDraft || { mode: 'add', index: null, field: 'text', text: '', url: '' };
  if (draft.mode === 'edit') {
    const buttons = Array.isArray(post.buttons) ? post.buttons.map((button) => ({ ...button })) : [];
    const index = Number(draft.index);
    if (!Number.isInteger(index) || !buttons[index]) {
      await restorePreviewPanel(post);
      return;
    }
    buttons[index] = { ...buttons[index], text: result.value };
    await deletePrompt(post);
    await savePost(post, {
      buttons,
      buttonDraft: null,
      step: POST_STEP.PREVIEW,
      promptMessageId: null,
    });
    await renderPreviewOrReport(post);
    return;
  }
  const nextDraft = { mode: 'add', index: null, field: 'url', text: result.value, url: '' };
  await savePost(post, { buttonDraft: nextDraft, step: POST_STEP.BUTTON_URL });
  await sendPrompt(post, panels.buttonUrlPrompt(post), { step: POST_STEP.BUTTON_URL });
}

async function handleButtonUrlInput(post, rawText) {
  const result = validateButtonUrl(rawText);
  if (!result || !result.ok) {
    await resendButtonUrlPrompt(post, (result && result.error) || 'Некорректная ссылка для кнопки.');
    return;
  }
  const draft = post.buttonDraft || {};
  if (draft.mode === 'edit') {
    const buttons = Array.isArray(post.buttons) ? post.buttons.map((button) => ({ ...button })) : [];
    const index = Number(draft.index);
    if (!Number.isInteger(index) || !buttons[index]) {
      await restorePreviewPanel(post);
      return;
    }
    buttons[index] = { ...buttons[index], url: result.value };
    await deletePrompt(post);
    await savePost(post, {
      buttons,
      buttonDraft: null,
      step: POST_STEP.PREVIEW,
      promptMessageId: null,
    });
    await renderPreviewOrReport(post);
    return;
  }
  if (!draft.text) {
    await restorePreviewPanel(post);
    return;
  }
  const nextDraft = { ...draft, field: 'color', url: result.value };
  await savePost(post, { buttonDraft: nextDraft, step: POST_STEP.BUTTON_COLOR });
  await sendPrompt(post, panels.buttonColorPrompt(post), { step: POST_STEP.BUTTON_COLOR });
}

async function handleScheduleInput(post, rawText) {
  const parsed = parseScheduleText(rawText, post.tzOffsetMinutes, nowSeconds());
  if (!parsed || !parsed.ok) {
    await resendScheduleInputPrompt(post, (parsed && parsed.error) || 'Не удалось распознать дату и время.');
    return;
  }
  const applied = await applySchedule(post, parsed.scheduledAt);
  if (!applied.ok) {
    await resendScheduleInputPrompt(post, applied.error);
  }
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

async function publishCurrentPost(post, query, answer) {
  const validationError = validatePostContent(post);
  if (validationError) {
    await answer(query, validationError, true);
    return;
  }
  const { claimed, post: latest } = await claimPostForPublish(post.id);
  if (!claimed) {
    const status = latest ? latest.status : null;
    const message =
      status === POST_STATUS.PUBLISHED
        ? 'Пост уже опубликован.'
        : status === POST_STATUS.PUBLISHING
          ? 'Пост уже публикуется.'
          : status === POST_STATUS.CANCELLED
            ? 'Пост уже отменён.'
            : 'Не удалось начать публикацию — обновите предпросмотр.';
    await answer(query, message, false);
    return;
  }

  Object.assign(post, latest);
  await deletePrompt(post);

  let sent;
  try {
    sent = await publishPostToChannel(post);
  } catch (error) {
    console.error('posting: publish failed', error);
    const message = formatPostError(error);
    const updated = await markPostFailed(post.id, message);
    Object.assign(post, updated);
    await answer(query, `Не удалось опубликовать: ${message}`, true);
    try {
      await showPanel(post, panels.buildControlPanel(post), { step: POST_STEP.PREVIEW });
    } catch (panelError) {
      console.error('posting: could not show failure panel', panelError);
    }
    return;
  }

  let updated;
  try {
    updated = await markPostPublished(post.id, {
      messageId: sent.message_id,
      emojiStripped: sent.emojiStripped,
    });
  } catch (dbError) {
    console.error('posting: published but could not save status', dbError);
    await answer(query, 'Пост отправлен в канал, но не удалось сохранить статус. Проверьте канал.', true);
    return;
  }
  Object.assign(post, updated);
  try {
    await showPanel(post, panels.buildControlPanel(post), { step: POST_STEP.PREVIEW });
  } catch (panelError) {
    console.error('posting: published but could not update control panel', panelError);
  }
  await answer(query, 'Пост опубликован.', false);
}

// ---------------------------------------------------------------------------
// Callback router
// ---------------------------------------------------------------------------

export async function handlePostingCallback(query) {
  if (!query || typeof query !== 'object') return;
  const from = query.from;
  const userId = from && Number.isSafeInteger(from.id) ? from.id : null;
  const message = query.message;
  const chat = message && message.chat;

  let answered = false;
  const answer = async (text = '', showAlert = false) => {
    if (answered) return;
    answered = true;
    await answerCallback(query, text, showAlert);
  };

  try {
    if (!isAdminId(userId)) {
      await answer('Недостаточно прав.', true);
      return;
    }
    if (!chat || chat.type !== 'private' || chat.id !== userId) {
      await answer('Откройте личный чат с ботом, чтобы управлять постами.', true);
      return;
    }
    const data = typeof query.data === 'string' ? query.data : '';
    if (!data.startsWith('p:')) {
      await answer('Неизвестное действие.', false);
      return;
    }
    const tokens = data.split(':');
    const action = tokens[1];

    if (action === 'new') {
      await startNewPostFlow(userId);
      await answer('');
      return;
    }
    if (action === 'list') {
      await listPosts(userId);
      await answer('');
      return;
    }

    const postId = Number(tokens[2]);
    if (!Number.isSafeInteger(postId) || postId <= 0) {
      await answer('Некорректный пост.', false);
      return;
    }
    const post = await getChannelPostForAdmin(postId, userId);
    if (!post) {
      await answer('Пост не найден или уже удалён.', false);
      return;
    }

    if (action === 'open') {
      await openPost(userId, postId);
      await answer('');
      return;
    }

    if (post.status === POST_STATUS.PUBLISHED) {
      if (action === 'publish') await answer('Пост уже опубликован.', false);
      else await answer('Пост уже опубликован — изменения недоступны.', false);
      return;
    }
    if (post.status === POST_STATUS.CANCELLED) {
      await answer('Пост уже отменён.', false);
      return;
    }
    if (post.status === POST_STATUS.PUBLISHING) {
      await answer('Пост уже публикуется.', false);
      return;
    }

    switch (action) {
      case 'publish': {
        await publishCurrentPost(post, query, answer);
        return;
      }
      case 'cancel': {
        await deletePrompt(post);
        await deleteMessageSafe(userId, post.previewMessageId);
        post.previewMessageId = null;
        await savePost(post, { previewMessageId: null, promptMessageId: null });
        const updated = await markPostCancelled(post.id);
        Object.assign(post, updated, { previewMessageId: null });
        await showPanel(post, panels.cancelledPanel(), { step: POST_STEP.PREVIEW });
        await answer('Публикация отменена.', false);
        return;
      }
      case 'edittext': {
        const prepared = await prepareEditable(post);
        if (!prepared.ok) {
          await answer(prepared.error, true);
          return;
        }
        await savePost(post, { step: POST_STEP.TEXT, buttonDraft: null });
        await sendPrompt(post, panels.textPrompt(post), { step: POST_STEP.TEXT });
        await answer('');
        return;
      }
      case 'editmedia': {
        const prepared = await prepareEditable(post);
        if (!prepared.ok) {
          await answer(prepared.error, true);
          return;
        }
        await savePost(post, { step: POST_STEP.MEDIA, buttonDraft: null });
        await sendPrompt(post, panels.mediaPrompt(post), { step: POST_STEP.MEDIA });
        await answer('');
        return;
      }
      case 'addbtn': {
        const prepared = await prepareEditable(post);
        if (!prepared.ok) {
          await answer(prepared.error, true);
          return;
        }
        if ((post.buttons?.length || 0) >= CONFIG.postingMaxButtons) {
          await answer(`Можно добавить не больше ${CONFIG.postingMaxButtons} кнопок.`, true);
          return;
        }
        await savePost(post, {
          step: POST_STEP.BUTTON_TEXT,
          buttonDraft: { mode: 'add', index: null, field: 'text', text: '', url: '' },
        });
        await sendPrompt(post, panels.buttonTitlePrompt(post), { step: POST_STEP.BUTTON_TEXT });
        await answer('');
        return;
      }
      case 'btnmenu': {
        await showPanel(post, panels.buttonsManager(post), { step: POST_STEP.PREVIEW });
        await answer('');
        return;
      }
      case 'btnitem': {
        const index = Number(tokens[3]);
        if (!Number.isInteger(index) || !post.buttons?.[index]) {
          await answer('Кнопка не найдена.', false);
          return;
        }
        await showPanel(post, panels.buttonItemMenu(post, index), { step: POST_STEP.PREVIEW });
        await answer('');
        return;
      }
      case 'btnfield': {
        const index = Number(tokens[3]);
        const field = tokens[4];
        const button = post.buttons?.[index];
        if (!Number.isInteger(index) || !button) {
          await answer('Кнопка не найдена.', false);
          return;
        }
        const prepared = await prepareEditable(post);
        if (!prepared.ok) {
          await answer(prepared.error, true);
          return;
        }
        if (field === 't') {
          await savePost(post, {
            step: POST_STEP.BUTTON_TEXT,
            buttonDraft: {
              mode: 'edit',
              index,
              field: 'text',
              text: button.text,
              url: button.url,
            },
          });
          await sendPrompt(post, panels.buttonTitlePrompt(post), { step: POST_STEP.BUTTON_TEXT });
        } else if (field === 'u') {
          await savePost(post, {
            step: POST_STEP.BUTTON_URL,
            buttonDraft: {
              mode: 'edit',
              index,
              field: 'url',
              text: button.text,
              url: button.url,
            },
          });
          await sendPrompt(post, panels.buttonUrlPrompt(post), { step: POST_STEP.BUTTON_URL });
        } else if (field === 'c') {
          await savePost(post, {
            step: POST_STEP.BUTTON_COLOR,
            buttonDraft: {
              mode: 'edit',
              index,
              field: 'color',
              text: button.text,
              url: button.url,
            },
          });
          await sendPrompt(post, panels.buttonColorPrompt(post), { step: POST_STEP.BUTTON_COLOR });
        } else {
          await answer('Неизвестное действие с кнопкой.', false);
          return;
        }
        await answer('');
        return;
      }
      case 'btndelete': {
        const index = Number(tokens[3]);
        if (!Number.isInteger(index) || !post.buttons?.[index]) {
          await answer('Кнопка не найдена.', false);
          return;
        }
        const prepared = await prepareEditable(post);
        if (!prepared.ok) {
          await answer(prepared.error, true);
          return;
        }
        const buttons = post.buttons.map((button) => ({ ...button }));
        buttons.splice(index, 1);
        await deletePrompt(post);
        await savePost(post, {
          buttons,
          buttonDraft: null,
          step: POST_STEP.PREVIEW,
          promptMessageId: null,
        });
        await renderPreviewOrReport(post);
        await answer('Кнопка удалена.', false);
        return;
      }
      case 'btncolor': {
        const code = tokens[3];
        const option = panels.colorOption(code);
        const draft = post.buttonDraft;
        if (!option || !draft) {
          await answer('Не удалось определить цвет кнопки.', true);
          return;
        }
        const prepared = await prepareEditable(post);
        if (!prepared.ok) {
          await answer(prepared.error, true);
          return;
        }
        let buttons = Array.isArray(post.buttons) ? post.buttons.map((button) => ({ ...button })) : [];
        if (draft.mode === 'edit') {
          const index = Number(draft.index);
          if (!Number.isInteger(index) || !buttons[index]) {
            await answer('Кнопка не найдена.', false);
            return;
          }
          buttons[index] = { ...buttons[index], style: option.style || undefined };
        } else {
          if (!draft.text || !draft.url) {
            await answer('Данные кнопки потеряны — начните добавление заново.', true);
            return;
          }
          if (buttons.length >= CONFIG.postingMaxButtons) {
            await answer(`Можно добавить не больше ${CONFIG.postingMaxButtons} кнопок.`, true);
            return;
          }
          buttons.push(option.style ? { text: draft.text, url: draft.url, style: option.style } : { text: draft.text, url: draft.url });
        }
        await deletePrompt(post);
        await savePost(post, {
          buttons,
          buttonDraft: null,
          step: POST_STEP.PREVIEW,
          promptMessageId: null,
        });
        await renderPreviewOrReport(post);
        await answer('Цвет выбран.', false);
        return;
      }
      case 'btnback': {
        const draft = post.buttonDraft || {};
        if (post.step === POST_STEP.BUTTON_URL && draft.mode === 'add') {
          const nextDraft = { ...draft, field: 'text', url: '' };
          await savePost(post, { step: POST_STEP.BUTTON_TEXT, buttonDraft: nextDraft });
          await sendPrompt(post, panels.buttonTitlePrompt(post), { step: POST_STEP.BUTTON_TEXT });
        } else if (post.step === POST_STEP.BUTTON_COLOR && draft.mode === 'add') {
          const nextDraft = { ...draft, field: 'url' };
          await savePost(post, { step: POST_STEP.BUTTON_URL, buttonDraft: nextDraft });
          await sendPrompt(post, panels.buttonUrlPrompt(post), { step: POST_STEP.BUTTON_URL });
        } else {
          await restorePreviewPanel(post);
        }
        await answer('');
        return;
      }
      case 'preview': {
        await restorePreviewPanel(post);
        await answer('');
        return;
      }
      case 'schedule': {
        if (![POST_STATUS.DRAFT, POST_STATUS.SCHEDULED].includes(post.status)) {
          await answer('Сначала исправьте пост или опубликуйте его.', true);
          return;
        }
        const validationError = validatePostContent(post);
        if (validationError) {
          await answer(validationError, true);
          return;
        }
        await showPanel(post, panels.schedulePicker(post), { step: POST_STEP.PREVIEW });
        await answer('');
        return;
      }
      case 'quicksched': {
        const kind = tokens[3];
        const target = quickScheduleTarget(kind, post.tzOffsetMinutes, nowSeconds());
        if (!target || !target.ok) {
          await answer((target && target.error) || 'Не удалось выбрать время.', true);
          return;
        }
        const applied = await applySchedule(post, target.scheduledAt);
        if (!applied.ok) {
          await answer(applied.error, true);
          return;
        }
        await answer(
          `Запланировано на ${formatLocalDateTime(target.scheduledAt, post.tzOffsetMinutes)} (${formatTzLabel(post.tzOffsetMinutes)}).`,
          false,
        );
        return;
      }
      case 'customsched': {
        const validationError = validatePostContent(post);
        if (validationError) {
          await answer(validationError, true);
          return;
        }
        await savePost(post, { step: POST_STEP.SCHEDULE_INPUT });
        await sendPrompt(post, panels.scheduleInputPrompt(post), { step: POST_STEP.SCHEDULE_INPUT });
        await answer('');
        return;
      }
      case 'back': {
        if (post.step === POST_STEP.SCHEDULE_INPUT) {
          await deletePrompt(post);
          await savePost(post, { step: POST_STEP.PREVIEW, promptMessageId: null });
          if (post.status === POST_STATUS.SCHEDULED) {
            await showPanel(post, panels.buildControlPanel(post), { step: POST_STEP.PREVIEW });
          } else {
            await showPanel(post, panels.schedulePicker(post), { step: POST_STEP.PREVIEW });
          }
          await answer('');
          return;
        }
        if (
          post.step === POST_STEP.TEXT &&
          !post.previewMessageId &&
          post.status === POST_STATUS.DRAFT
        ) {
          await deletePrompt(post);
          await savePost(post, { step: POST_STEP.MEDIA, buttonDraft: null });
          await sendPrompt(post, panels.mediaPrompt(post), { step: POST_STEP.MEDIA });
          await answer('');
          return;
        }
        await restorePreviewPanel(post);
        await answer('');
        return;
      }
      case 'nomedia': {
        const prepared = await prepareEditable(post);
        if (!prepared.ok) {
          await answer(prepared.error, true);
          return;
        }
        await deletePrompt(post);
        if (!post.textHtml || !post.textHtml.trim()) {
          if (post.status === POST_STATUS.SCHEDULED) {
            await answer('Нельзя убрать медиа: у запланированного поста нет текста.', true);
            return;
          }
          await savePost(post, {
            mediaType: 'none',
            mediaFileId: null,
            step: POST_STEP.TEXT,
            buttonDraft: null,
            promptMessageId: null,
            errorText: null,
          });
          await sendPrompt(post, panels.textPrompt(post), { step: POST_STEP.TEXT });
          await answer('');
          return;
        }
        await savePost(post, {
          mediaType: 'none',
          mediaFileId: null,
          step: POST_STEP.PREVIEW,
          buttonDraft: null,
          promptMessageId: null,
          errorText: null,
        });
        await renderPreviewOrReport(post);
        await answer('');
        return;
      }
      case 'notext': {
        if (!post.mediaType || post.mediaType === 'none') {
          await answer('Для поста без медиа нужен текст.', true);
          return;
        }
        const prepared = await prepareEditable(post);
        if (!prepared.ok) {
          await answer(prepared.error, true);
          return;
        }
        await deletePrompt(post);
        await savePost(post, {
          textHtml: '',
          step: POST_STEP.PREVIEW,
          buttonDraft: null,
          promptMessageId: null,
          errorText: null,
        });
        await renderPreviewOrReport(post);
        await answer('');
        return;
      }
      default: {
        await answer('Неизвестное действие.', false);
      }
    }
  } catch (error) {
    console.error('posting: callback handling failed', error);
    await answer('Произошла ошибка. Попробуйте ещё раз.', true);
  }
}
