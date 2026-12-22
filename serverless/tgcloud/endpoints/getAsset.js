import { getAssetFromInput } from '../lib/assets.js';
import { callerFromCtx } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import { coerceInput } from '../lib/util.js';

// Any authenticated Mini App user may resolve an asset by its unguessable id:
// the locked screen needs the app background/custom fonts, and catalogue
// assets are content for subscribed users. Only one asset per call (2 MiB cap).
export default endpoint(async function (input, ctx) {
  callerFromCtx(ctx);
  return await getAssetFromInput(coerceInput(input));
});
