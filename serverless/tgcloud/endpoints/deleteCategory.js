import { cleanupAssetIfUnused } from '../lib/assets.js';
import { requireAdmin } from '../lib/auth.js';
import { endpoint, endpointError } from '../lib/errors.js';
import {
  deleteCategory,
  getCategory,
  getItemAssetsByCategory,
} from '../lib/repo.js';
import { coerceInput } from '../lib/util.js';
import { parseIdInput } from '../lib/validation.js';

export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  const id = parseIdInput(coerceInput(input));

  const oldCategory = await getCategory(id);
  if (!oldCategory) throw endpointError('Category not found', 404);
  const oldBackground = oldCategory.backgroundImage ?? null;
  const oldBanner = oldCategory.bannerImage ?? null;
  const itemAssets = await getItemAssetsByCategory(id);

  const ok = await deleteCategory(id);
  if (!ok) throw endpointError('Category not found', 404);

  const toCleanup = [
    ...new Set(
      [oldBackground, oldBanner, ...itemAssets].filter(
        (url) => typeof url === 'string' && url.length > 0,
      ),
    ),
  ];
  for (const url of toCleanup) await cleanupAssetIfUnused(url);
  return { ok: true };
});
