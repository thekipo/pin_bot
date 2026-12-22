import { cleanupAssetIfUnused } from '../lib/assets.js';
import { requireAdmin } from '../lib/auth.js';
import { SETTINGS_ASSET_FIELDS } from '../lib/defaults.js';
import { endpoint } from '../lib/errors.js';
import { getAppSettings, saveAppSettings } from '../lib/settings.js';
import { coerceInput } from '../lib/util.js';
import { parseSettingsUpdate } from '../lib/validation.js';

export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  const updated = parseSettingsUpdate(coerceInput(input));
  const oldSettings = await getAppSettings();
  const mergedSettings = { ...oldSettings, ...updated };
  await saveAppSettings(mergedSettings);

  for (const assetKey of SETTINGS_ASSET_FIELDS) {
    const oldValue = oldSettings[assetKey] ?? null;
    const newValue = mergedSettings[assetKey] ?? null;
    if (oldValue !== newValue) await cleanupAssetIfUnused(oldValue);
  }
  return { ok: true };
});
