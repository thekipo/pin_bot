import { requireAdmin } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import { reorderCategories } from '../lib/repo.js';
import { coerceInput } from '../lib/util.js';
import { parseReorderCategories } from '../lib/validation.js';

export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  const categoryIds = parseReorderCategories(coerceInput(input));
  await reorderCategories(categoryIds);
  return { ok: true };
});
