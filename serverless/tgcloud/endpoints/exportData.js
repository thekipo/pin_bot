import { requireAdmin } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import { exportLegacyData } from '../lib/legacy.js';

// Backup snapshot: content/settings + asset metadata + referenced asset URLs,
// never asset bytes (each asset is fetched separately with getAsset).
export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  return await exportLegacyData();
});
