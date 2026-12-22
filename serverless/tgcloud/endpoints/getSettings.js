import { callerFromCtx, isAdmin } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import { getAppSettings } from '../lib/settings.js';

export default endpoint(async function (input, ctx) {
  const caller = callerFromCtx(ctx);
  const settings = await getAppSettings();
  return { settings, is_admin: isAdmin(caller.id) };
});
