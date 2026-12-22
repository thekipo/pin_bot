import { cleanupAssetIfUnused } from '../lib/assets.js';
import { requireAdmin } from '../lib/auth.js';
import { endpoint, endpointError } from '../lib/errors.js';
import { deleteItem, getItem } from '../lib/repo.js';
import { coerceInput } from '../lib/util.js';
import { parseIdInput } from '../lib/validation.js';

export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  const id = parseIdInput(coerceInput(input));

  const oldItem = await getItem(id);
  if (!oldItem) throw endpointError('Item not found', 404);
  const oldImage = oldItem.imageUrl ?? null;

  const ok = await deleteItem(id);
  if (!ok) throw endpointError('Item not found', 404);
  await cleanupAssetIfUnused(oldImage);
  return { ok: true };
});
