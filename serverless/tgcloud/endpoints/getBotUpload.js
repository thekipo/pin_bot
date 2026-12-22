import { requireAdmin } from '../lib/auth.js';
import { endpoint, endpointError } from '../lib/errors.js';
import { getBotUploadRequest } from '../lib/repo.js';
import { coerceInput } from '../lib/util.js';

export default endpoint(async function (input, ctx) {
  const caller = requireAdmin(ctx);
  const payload = coerceInput(input);
  const token = typeof payload.token === 'string' ? payload.token.trim() : '';
  if (!token) throw endpointError('Upload request not found', 404);
  // Ownership is part of the lookup: another admin's token is a 404, not a leak.
  const row = await getBotUploadRequest(token, caller.id);
  if (!row) throw endpointError('Upload request not found', 404);
  return row;
});
