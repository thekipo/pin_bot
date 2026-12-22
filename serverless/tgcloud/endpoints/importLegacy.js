import { requireAdmin } from '../lib/auth.js';
import { endpoint, endpointError } from '../lib/errors.js';
import { importLegacyData } from '../lib/legacy.js';
import { coerceInput } from '../lib/util.js';

// One-off migration tool. Destructive replace is explicit and admin-only;
// importLegacyData validates the whole payload before deleting anything.
export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  const payload = coerceInput(input);
  if (payload.confirm !== 'replace') {
    throw endpointError('confirm must be "replace"', 400);
  }
  return await importLegacyData(payload);
});
