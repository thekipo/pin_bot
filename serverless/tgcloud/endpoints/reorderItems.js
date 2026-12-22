import { requireAdmin } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import { reorderItems } from '../lib/repo.js';
import { coerceInput } from '../lib/util.js';
import { parseReorderItems } from '../lib/validation.js';

export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  const { category_id, item_ids } = parseReorderItems(coerceInput(input));
  await reorderItems(category_id, item_ids);
  return { ok: true };
});
