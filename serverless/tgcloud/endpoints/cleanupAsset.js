import { cleanupAssetIfUnused } from '../lib/assets.js';
import { requireAdmin } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import { coerceInput } from '../lib/util.js';
import { parseCleanupAssetInput } from '../lib/validation.js';

export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  const assetUrl = parseCleanupAssetInput(coerceInput(input));
  if (assetUrl) await cleanupAssetIfUnused(assetUrl);
  return { ok: true };
});
