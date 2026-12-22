import { requireAccess } from '../lib/auth.js';
import { endpoint, endpointError } from '../lib/errors.js';
import { markItemViewed } from '../lib/repo.js';
import { coerceInput } from '../lib/util.js';
import { parseItemIdInput } from '../lib/validation.js';

export default endpoint(async function (input, ctx) {
  const { caller } = await requireAccess(ctx);
  const itemId = parseItemIdInput(coerceInput(input));
  const ok = await markItemViewed(caller.id, itemId);
  if (!ok) throw endpointError('Item not found', 404);
  return { ok: true };
});
