import { requireAdmin } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import { fetchClickStats } from '../lib/repo.js';
import { coerceInput, isTruthyFlag } from '../lib/util.js';

export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  const payload = coerceInput(input);
  const full = isTruthyFlag(payload.full);
  return await fetchClickStats({ full, summaryLimit: 10 });
});
