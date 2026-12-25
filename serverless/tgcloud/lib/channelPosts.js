// Channel posting repository + publication helpers.
//
// A `channel_posts` row is both the composer draft and the publication record.
// Handlers/endpoints must check admin rights before calling anything here;
// repository functions additionally scope reads/writes by admin id.

import { api, db } from 'sdk';
import { and, asc, desc, eq, inArray, lt, lte, ne, sql } from 'sdk/db';
import { channelPosts } from '../schema.js';
import { CONFIG } from './config.js';
import { describeError } from './errors.js';
import { buildInlineKeyboard } from './postingRules.js';
import { nowSeconds } from './util.js';

export const POST_STATUS = {
  DRAFT: 'draft',
  SCHEDULED: 'scheduled',
  PUBLISHING: 'publishing',
  PUBLISHED: 'published',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
};

export const POST_STEP = {
  MEDIA: 'media',
  TEXT: 'text',
  BUTTON_TEXT: 'button_text',
  BUTTON_URL: 'button_url',
  BUTTON_COLOR: 'button_color',
  PREVIEW: 'preview',
  SCHEDULE_INPUT: 'schedule_input',
};

export const INPUT_STEPS = [
  POST_STEP.MEDIA,
  POST_STEP.TEXT,
  POST_STEP.BUTTON_TEXT,
  POST_STEP.BUTTON_URL,
  POST_STEP.BUTTON_COLOR,
  POST_STEP.SCHEDULE_INPUT,
];

export const EDITABLE_STATUSES = [
  POST_STATUS.DRAFT,
  POST_STATUS.SCHEDULED,
  POST_STATUS.FAILED,
];

const EMPTY_BUTTONS = [];

function normalizeStoredButtons(value) {
  let parsed = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return EMPTY_BUTTONS;
    }
  }
  if (!Array.isArray(parsed)) return EMPTY_BUTTONS;
  const result = [];
  for (const raw of parsed) {
    if (!raw || typeof raw !== 'object') continue;
    const text = typeof raw.text === 'string' ? raw.text : '';
    const url = typeof raw.url === 'string' ? raw.url : '';
    if (!text || !url) continue;
    const style = ['primary', 'success', 'danger'].includes(raw.style) ? raw.style : undefined;
    result.push(style ? { text, url, style } : { text, url });
  }
  return result;
}

function mapRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    adminId: Number(row.adminId),
    status: row.status,
    step: row.step,
    mediaType: row.mediaType || 'none',
    mediaFileId: row.mediaFileId || null,
    textHtml: row.textHtml || '',
    buttons: normalizeStoredButtons(row.buttons),
    buttonDraft: row.buttonDraft && typeof row.buttonDraft === 'object' ? row.buttonDraft : null,
    tzOffsetMinutes: Number(row.tzOffsetMinutes) || CONFIG.postingDefaultTzOffsetMinutes,
    scheduledAt: row.scheduledAt === null || row.scheduledAt === undefined ? null : Number(row.scheduledAt),
    publishedAt: row.publishedAt === null || row.publishedAt === undefined ? null : Number(row.publishedAt),
    publishedMessageId:
      row.publishedMessageId === null || row.publishedMessageId === undefined
        ? null
        : Number(row.publishedMessageId),
    previewMessageId:
      row.previewMessageId === null || row.previewMessageId === undefined
        ? null
        : Number(row.previewMessageId),
    controlMessageId:
      row.controlMessageId === null || row.controlMessageId === undefined
        ? null
        : Number(row.controlMessageId),
    promptMessageId:
      row.promptMessageId === null || row.promptMessageId === undefined
        ? null
        : Number(row.promptMessageId),
    errorText: row.errorText || null,
    emojiStripped: Boolean(row.emojiStripped),
    disableNotification: Boolean(row.disableNotification),
    createdAt: Number(row.createdAt) || 0,
    updatedAt: Number(row.updatedAt) || 0,
  };
}

// ---------------------------------------------------------------------------
// Drafts / CRUD
// ---------------------------------------------------------------------------

export async function getChannelPost(id) {
  const row = await db.select().from(channelPosts).where(eq(channelPosts.id, id)).get();
  return mapRow(row);
}

export async function getChannelPostForAdmin(id, adminId) {
  const row = await db
    .select()
    .from(channelPosts)
    .where(and(eq(channelPosts.id, id), eq(channelPosts.adminId, adminId)))
    .get();
  return mapRow(row);
}

export async function createChannelPost(adminId, tzOffsetMinutes) {
  const now = nowSeconds();
  const inserted = await db
    .insert(channelPosts)
    .values({
      adminId,
      status: POST_STATUS.DRAFT,
      step: POST_STEP.MEDIA,
      mediaType: 'none',
      textHtml: '',
      buttons: [],
      tzOffsetMinutes,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .run();
  return mapRow(inserted[0]);
}

const PATCH_KEYS = new Set([
  'status',
  'step',
  'mediaType',
  'mediaFileId',
  'textHtml',
  'buttons',
  'buttonDraft',
  'tzOffsetMinutes',
  'scheduledAt',
  'publishedAt',
  'publishedMessageId',
  'previewMessageId',
  'controlMessageId',
  'promptMessageId',
  'errorText',
  'emojiStripped',
  'disableNotification',
]);

export async function updateChannelPost(id, patch) {
  const values = {};
  for (const key of Object.keys(patch || {})) {
    if (PATCH_KEYS.has(key)) values[key] = patch[key];
  }
  values.updatedAt = nowSeconds();
  await db.update(channelPosts).set(values).where(eq(channelPosts.id, id)).run();
  return getChannelPost(id);
}

export async function listDraftPosts(adminId) {
  const rows = await db
    .select()
    .from(channelPosts)
    .where(and(eq(channelPosts.adminId, adminId), eq(channelPosts.status, POST_STATUS.DRAFT)))
    .orderBy(desc(channelPosts.updatedAt), desc(channelPosts.id))
    .all();
  return rows.map(mapRow);
}

export async function getAdminPostingTzOffset(adminId, fallback = CONFIG.postingDefaultTzOffsetMinutes) {
  const row = await db
    .select({ tzOffsetMinutes: channelPosts.tzOffsetMinutes })
    .from(channelPosts)
    .where(eq(channelPosts.adminId, adminId))
    .orderBy(desc(channelPosts.updatedAt), desc(channelPosts.id))
    .limit(1)
    .get();
  const value = row && Number(row.tzOffsetMinutes);
  return Number.isSafeInteger(value) ? value : fallback;
}

// Cancels every draft of the admin and returns the rows (so the caller can
// clean up their bot messages). Scheduled/published posts are left untouched.
export async function cancelDraftPosts(adminId) {
  const drafts = await listDraftPosts(adminId);
  if (!drafts.length) return [];
  await db
    .update(channelPosts)
    .set({ status: POST_STATUS.CANCELLED, updatedAt: nowSeconds() })
    .where(and(eq(channelPosts.adminId, adminId), eq(channelPosts.status, POST_STATUS.DRAFT)))
    .run();
  return drafts;
}

export async function getLatestDraft(adminId) {
  const row = await db
    .select()
    .from(channelPosts)
    .where(and(eq(channelPosts.adminId, adminId), eq(channelPosts.status, POST_STATUS.DRAFT)))
    .orderBy(desc(channelPosts.updatedAt), desc(channelPosts.id))
    .limit(1)
    .get();
  return mapRow(row);
}

// Incoming text/media is routed to the row that is waiting for input. A
// scheduled post being edited also qualifies; a plain preview draft is the
// fallback so the admin can simply send a new text/media to replace content.
export async function findInputPost(adminId) {
  const row = await db
    .select()
    .from(channelPosts)
    .where(and(eq(channelPosts.adminId, adminId), inArray(channelPosts.step, INPUT_STEPS)))
    .orderBy(desc(channelPosts.updatedAt), desc(channelPosts.id))
    .limit(1)
    .get();
  if (row) return mapRow(row);
  const draft = await db
    .select()
    .from(channelPosts)
    .where(and(eq(channelPosts.adminId, adminId), eq(channelPosts.status, POST_STATUS.DRAFT)))
    .orderBy(desc(channelPosts.updatedAt), desc(channelPosts.id))
    .limit(1)
    .get();
  return mapRow(draft);
}

export async function listAdminPosts(adminId, limit = 20) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
  const rows = await db
    .select()
    .from(channelPosts)
    .where(
      and(
        eq(channelPosts.adminId, adminId),
        ne(channelPosts.status, POST_STATUS.CANCELLED),
      ),
    )
    .orderBy(desc(channelPosts.updatedAt), desc(channelPosts.id))
    .limit(200)
    .all();
  const posts = rows.map(mapRow);
  const rank = {
    [POST_STATUS.SCHEDULED]: 0,
    [POST_STATUS.PUBLISHING]: 1,
    [POST_STATUS.FAILED]: 2,
    [POST_STATUS.DRAFT]: 3,
    [POST_STATUS.PUBLISHED]: 4,
  };
  posts.sort((a, b) => {
    const ra = rank[a.status] ?? 9;
    const rb = rank[b.status] ?? 9;
    if (ra !== rb) return ra - rb;
    if (a.status === POST_STATUS.SCHEDULED) {
      return (a.scheduledAt || 0) - (b.scheduledAt || 0) || b.id - a.id;
    }
    if (a.status === POST_STATUS.PUBLISHED) {
      return (b.publishedAt || 0) - (a.publishedAt || 0) || b.id - a.id;
    }
    return b.updatedAt - a.updatedAt || b.id - a.id;
  });
  return posts.slice(0, safeLimit);
}

// ---------------------------------------------------------------------------
// Claiming / publish state transitions
// ---------------------------------------------------------------------------

// Atomic claim: only the caller that moves the row into `publishing` may send
// it. `scheduledOnly` additionally enforces status=scheduled and due time, so
// an early task run or a concurrent manual publish cannot double-post.
export async function claimPostForPublish(id, { scheduledOnly = false } = {}) {
  const now = nowSeconds();
  let where;
  if (scheduledOnly) {
    where = and(
      eq(channelPosts.id, id),
      eq(channelPosts.status, POST_STATUS.SCHEDULED),
      lte(channelPosts.scheduledAt, now),
    );
  } else {
    where = and(
      eq(channelPosts.id, id),
      inArray(channelPosts.status, [
        POST_STATUS.DRAFT,
        POST_STATUS.SCHEDULED,
        POST_STATUS.FAILED,
      ]),
    );
  }
  const result = await db
    .update(channelPosts)
    .set({ status: POST_STATUS.PUBLISHING, errorText: null, updatedAt: now })
    .where(where)
    .run();
  const claimed = Boolean(result && result.rowsAffected > 0);
  return { claimed, post: await getChannelPost(id) };
}

export async function markPostPublished(id, { messageId, emojiStripped = false } = {}) {
  const now = nowSeconds();
  await db
    .update(channelPosts)
    .set({
      status: POST_STATUS.PUBLISHED,
      publishedAt: now,
      publishedMessageId: messageId,
      emojiStripped: Boolean(emojiStripped),
      errorText: null,
      promptMessageId: null,
      updatedAt: now,
    })
    .where(eq(channelPosts.id, id))
    .run();
  return getChannelPost(id);
}

export async function markPostFailed(id, errorText) {
  const now = nowSeconds();
  await db
    .update(channelPosts)
    .set({
      status: POST_STATUS.FAILED,
      errorText: String(errorText || 'Не удалось опубликовать пост.').slice(0, 1000),
      publishedMessageId: null,
      emojiStripped: false,
      promptMessageId: null,
      updatedAt: now,
    })
    .where(eq(channelPosts.id, id))
    .run();
  return getChannelPost(id);
}

export async function markPostCancelled(id) {
  const now = nowSeconds();
  await db
    .update(channelPosts)
    .set({
      status: POST_STATUS.CANCELLED,
      promptMessageId: null,
      errorText: null,
      updatedAt: now,
    })
    .where(eq(channelPosts.id, id))
    .run();
  return getChannelPost(id);
}

export async function listDuePosts(now = nowSeconds(), limit = 20) {
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
  const rows = await db
    .select()
    .from(channelPosts)
    .where(
      and(
        eq(channelPosts.status, POST_STATUS.SCHEDULED),
        lte(channelPosts.scheduledAt, now),
      ),
    )
    .orderBy(asc(channelPosts.scheduledAt), asc(channelPosts.id))
    .limit(safeLimit)
    .all();
  return rows.map(mapRow);
}

// A task can be killed between claiming and sending. Old `publishing` rows are
// marked failed (not auto-retried) and the admin gets a Retry button.
export async function recoverStalePublishing(
  cutoff = nowSeconds() - CONFIG.postingPublishingStaleSeconds,
) {
  const rows = await db
    .select()
    .from(channelPosts)
    .where(
      and(
        eq(channelPosts.status, POST_STATUS.PUBLISHING),
        lt(channelPosts.updatedAt, cutoff),
      ),
    )
    .all();
  const recovered = [];
  for (const row of rows) {
    const result = await db
      .update(channelPosts)
      .set({
        status: POST_STATUS.FAILED,
        errorText: 'Публикация была прервана. Попробуйте опубликовать пост ещё раз.',
        publishedMessageId: null,
        updatedAt: nowSeconds(),
      })
      .where(
        and(
          eq(channelPosts.id, row.id),
          eq(channelPosts.status, POST_STATUS.PUBLISHING),
        ),
      )
      .run();
    if (result && result.rowsAffected > 0) recovered.push(await getChannelPost(row.id));
  }
  return recovered;
}

export async function cleanupOldChannelPosts({ draftCutoff, failedCutoff } = {}) {
  const draftBefore = draftCutoff ?? nowSeconds() - CONFIG.postingDraftTtlSeconds;
  const failedBefore = failedCutoff ?? nowSeconds() - CONFIG.postingFailedTtlSeconds;
  const deletedDrafts = await db.run(sql`
    DELETE FROM channel_posts
    WHERE status IN ('draft', 'cancelled')
      AND updated_at < ${draftBefore}
  `);
  const deletedFailed = await db.run(sql`
    DELETE FROM channel_posts
    WHERE status = 'failed'
      AND updated_at < ${failedBefore}
  `);
  return {
    drafts: deletedDrafts && deletedDrafts.rowsAffected ? deletedDrafts.rowsAffected : 0,
    failed: deletedFailed && deletedFailed.rowsAffected ? deletedFailed.rowsAffected : 0,
  };
}

// ---------------------------------------------------------------------------
// Telegram publication
// ---------------------------------------------------------------------------

export function channelPostUrl(messageId) {
  const id = Number(messageId);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const channel = String(CONFIG.channelId || '').trim();
  if (channel.startsWith('@') && channel.length > 1) {
    return `https://t.me/${channel.slice(1)}/${id}`;
  }
  if (/^-\d+$/.test(channel)) {
    const internal = channel.replace(/^-100/, '');
    if (internal && internal !== channel) return `https://t.me/c/${internal}/${id}`;
  }
  return null;
}

export function postHasContent(post) {
  if (!post) return false;
  if (post.mediaType && post.mediaType !== 'none' && post.mediaFileId) return true;
  return typeof post.textHtml === 'string' && post.textHtml.trim().length > 0;
}

export function formatPostError(error) {
  const raw = describeError(error);
  const text = String(raw || '');
  const lower = text.toLowerCase();
  if (
    lower.includes('not enough rights') ||
    lower.includes('chat_write_forbidden') ||
    lower.includes('chat not found') ||
    lower.includes('chat_admin_required') ||
    lower.includes('bot was blocked')
  ) {
    return 'Бот не может публиковать в канал. Проверьте, что он администратор канала с правом публикации.';
  }
  if (
    lower.includes("can't parse entities") ||
    lower.includes('unsupported start tag') ||
    lower.includes('entity_text_invalid') ||
    lower.includes('custom_emoji') ||
    lower.includes('valid emoji') ||
    lower.includes('html')
  ) {
    return 'Telegram отклонил разметку поста. Проверьте HTML-теги и премиум-эмодзи.';
  }
  if (lower.includes('too long') || lower.includes('message is too long')) {
    return 'Текст поста слишком длинный для Telegram.';
  }
  if (
    lower.includes('photo_invalid') ||
    lower.includes('wrong file') ||
    lower.includes('file') ||
    lower.includes('media')
  ) {
    return 'Telegram не принял медиафайл. Попробуйте отправить другое фото, видео или GIF.';
  }
  const cleaned = text.replace(/^\[\d+\]\s*/, '').trim();
  if (!cleaned) return 'Не удалось опубликовать пост.';
  return cleaned.length > 300 ? `${cleaned.slice(0, 297)}…` : cleaned;
}

function hasCustomEmojiTag(html) {
  return /<tg-emoji\b/i.test(String(html || ''));
}

function responseEntities(sent) {
  if (!sent || typeof sent !== 'object') return [];
  if (Array.isArray(sent.caption_entities)) return sent.caption_entities;
  if (Array.isArray(sent.entities)) return sent.entities;
  return [];
}

// Sends the post exactly as it will appear (or as it appears in the channel).
// Used for the admin preview (chatId=adminId, silent) and for publication
// (chatId=CONFIG.channelId).
export async function sendPostToChat({ chatId, post, disableNotification = false }) {
  if (!post) throw new Error('Post is missing');
  const buttons = normalizeStoredButtons(post.buttons);
  const builtKeyboard = buttons.length ? buildInlineKeyboard(buttons) : null;
  const replyMarkup =
    builtKeyboard && Array.isArray(builtKeyboard.inline_keyboard) && builtKeyboard.inline_keyboard.length
      ? builtKeyboard
      : undefined;
  const text = typeof post.textHtml === 'string' ? post.textHtml : '';
  const hasText = text.trim().length > 0;
  const mediaType = post.mediaType || 'none';
  const common = {
    chat_id: chatId,
    disable_notification: Boolean(disableNotification),
  };
  if (replyMarkup) common.reply_markup = replyMarkup;

  let sent;
  if (mediaType === 'photo' || mediaType === 'video' || mediaType === 'animation') {
    if (!post.mediaFileId) throw new Error('Post media is missing');
    const params = { ...common };
    if (mediaType === 'photo') params.photo = post.mediaFileId;
    if (mediaType === 'video') {
      params.video = post.mediaFileId;
      params.supports_streaming = true;
    }
    if (mediaType === 'animation') params.animation = post.mediaFileId;
    if (hasText) {
      params.caption = text;
      params.parse_mode = 'HTML';
    }
    if (mediaType === 'photo') sent = await api.sendPhoto(params);
    else if (mediaType === 'video') sent = await api.sendVideo(params);
    else sent = await api.sendAnimation(params);
  } else {
    if (!hasText) throw new Error('Post has no text or media');
    sent = await api.sendMessage({
      ...common,
      text,
      parse_mode: 'HTML',
    });
  }

  const preserved = responseEntities(sent).some(
    (entity) => entity && entity.type === 'custom_emoji',
  );
  return {
    ...sent,
    emojiStripped: hasCustomEmojiTag(text) && !preserved,
  };
}

export async function publishPostToChannel(post) {
  return sendPostToChat({
    chatId: CONFIG.channelId,
    post,
    disableNotification: Boolean(post.disableNotification),
  });
}

export async function sendAdminMessage(
  adminId,
  text,
  { replyMarkup, disableNotification = true, parseMode = 'HTML' } = {},
) {
  const params = {
    chat_id: adminId,
    text: String(text),
    link_preview_options: { is_disabled: true },
    disable_notification: Boolean(disableNotification),
  };
  if (parseMode) params.parse_mode = parseMode;
  if (replyMarkup) params.reply_markup = replyMarkup;
  const sent = await api.sendMessage(params);
  console.log('posting: notification sent', {
    adminId,
    messageId: sent && sent.message_id,
  });
  return sent;
}

// Best-effort update of the composer's control message from background tasks
// (scheduled publish/failure). Keeps the admin's preview panel in sync with
// the DB status even when no callback is involved.
export async function editPostControlMessage(post, panelData) {
  if (!post || !post.controlMessageId || !panelData) return false;
  try {
    await api.editMessageText({
      chat_id: post.adminId,
      message_id: Number(post.controlMessageId),
      text: panelData.text,
      parse_mode: 'HTML',
      reply_markup: panelData.reply_markup,
      link_preview_options: { is_disabled: true },
    });
    return true;
  } catch (error) {
    const description = String(error?.description || error?.message || '');
    if (description.includes('message is not modified')) return true;
    console.warn(`posting: could not update control message: ${describeError(error)}`);
    return false;
  }
}
