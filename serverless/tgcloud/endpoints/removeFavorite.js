import { requireAccess } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import { removeFavorite } from '../lib/repo.js';
import { coerceInput } from '../lib/util.js';
import { parseItemIdInput } from '../lib/validation.js';

export default endpoint(async function (input, ctx) {
  const { caller } = await requireAccess(ctx);
  const itemId = parseItemIdInput(coerceInput(input));
  await removeFavorite(caller.id, itemId);
  return { ok: true };
});
