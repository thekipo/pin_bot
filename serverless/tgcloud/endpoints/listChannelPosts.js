// Admin-only list of channel posts / drafts for the Mini App "Постинг" tab.
// Management actions stay in the bot chat; each manageable post gets a
// `post_open_<id>` deep link.

import { requireAdmin } from '../lib/auth.js';
import { getBotUsername } from '../lib/botname.js';
import { CONFIG } from '../lib/config.js';
import { endpoint } from '../lib/errors.js';
import {
  POST_STATUS,
  channelPostUrl,
  listAdminPosts,
} from '../lib/channelPosts.js';
import { plainTextFromHtml } from '../lib/postText.js';
import { formatLocalDateTime, formatTzLabel, normalizeTzOffset } from '../lib/postTime.js';
import { coerceInput, formatUtcDateTime, toIntValue } from '../lib/util.js';

const PREVIEW_LENGTH = 180;

function previewText(html) {
  const plain = plainTextFromHtml(html || '').replace(/\s+/g, ' ').trim();
  if (plain.length <= PREVIEW_LENGTH) return plain;
  return `${plain.slice(0, PREVIEW_LENGTH - 1)}…`;
}

async function resolveBotUsername() {
  try {
    return await getBotUsername();
  } catch (error) {
    console.warn('listChannelPosts: bot username unavailable', error?.description || error?.message);
    return CONFIG.botUsername || '';
  }
}

export default endpoint(async function (input, ctx) {
  const caller = requireAdmin(ctx);
  const payload = coerceInput(input);
  const requested = toIntValue(payload.limit);
  const limit = requested === null ? 20 : Math.max(1, Math.min(50, requested));

  const [rows, botUsername] = await Promise.all([
    listAdminPosts(caller.id, limit),
    resolveBotUsername(),
  ]);

  const posts = rows.map((post) => {
    const publishedUrl =
      post.status === POST_STATUS.PUBLISHED && post.publishedMessageId
        ? channelPostUrl(post.publishedMessageId)
        : null;
    const manageable = [
      POST_STATUS.DRAFT,
      POST_STATUS.SCHEDULED,
      POST_STATUS.FAILED,
    ].includes(post.status);
    const openDeepLink =
      manageable && botUsername
        ? `https://t.me/${botUsername}?start=post_open_${post.id}`
        : null;
    const plain = plainTextFromHtml(post.textHtml || '');
    return {
      id: post.id,
      status: post.status,
      media_type: post.mediaType,
      text_preview: previewText(post.textHtml),
      text_length: plain.length,
      buttons_count: Array.isArray(post.buttons) ? post.buttons.length : 0,
      scheduled_at: formatUtcDateTime(post.scheduledAt),
      scheduled_at_local: post.scheduledAt
        ? formatLocalDateTime(post.scheduledAt, post.tzOffsetMinutes)
        : null,
      tz_offset_minutes: normalizeTzOffset(post.tzOffsetMinutes),
      tz_label: formatTzLabel(post.tzOffsetMinutes),
      published_at: formatUtcDateTime(post.publishedAt),
      post_url: publishedUrl,
      error_text: post.errorText || null,
      created_at: formatUtcDateTime(post.createdAt),
      updated_at: formatUtcDateTime(post.updatedAt),
      open_deep_link: openDeepLink,
    };
  });

  return {
    bot_username: botUsername || '',
    posts,
  };
});
