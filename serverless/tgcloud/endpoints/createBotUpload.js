import { getBotUsername } from '../lib/botname.js';
import { requireAdmin } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import { createBotUploadRequest } from '../lib/repo.js';

export default endpoint(async function (input, ctx) {
  const caller = requireAdmin(ctx);
  const botUsername = await getBotUsername();
  const token = crypto.randomUUID().replace(/-/g, '');
  await createBotUploadRequest(token, caller.id, 'image');
  return {
    token,
    deep_link: `https://t.me/${botUsername}?start=upload_${token}`,
    bot_username: botUsername,
  };
});
