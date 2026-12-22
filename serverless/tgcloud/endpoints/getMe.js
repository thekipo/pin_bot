import { callerFromCtx, getMeForCaller, parseRefreshFlag } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import { coerceInput } from '../lib/util.js';

export default endpoint(async function (input, ctx) {
  const caller = callerFromCtx(ctx);
  const payload = coerceInput(input);
  return await getMeForCaller(caller, parseRefreshFlag(payload));
});
