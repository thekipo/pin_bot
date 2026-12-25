// Admin-only entry point for the channel posting composer: returns a deep link
// to the bot chat with the Mini App's timezone offset encoded in the start
// parameter (`post_<offset>`). The bot itself re-checks admin rights.

import { requireAdmin } from '../lib/auth.js';
import { getBotUsername } from '../lib/botname.js';
import { endpoint } from '../lib/errors.js';
import { formatTzLabel, normalizeTzOffset } from '../lib/postTime.js';
import { coerceInput } from '../lib/util.js';

export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  const payload = coerceInput(input);
  const offset = normalizeTzOffset(payload.tz_offset_minutes);
  const botUsername = await getBotUsername();
  return {
    deep_link: `https://t.me/${botUsername}?start=post_${offset}`,
    bot_username: botUsername,
    tz_offset_minutes: offset,
    tz_label: formatTzLabel(offset),
  };
});
