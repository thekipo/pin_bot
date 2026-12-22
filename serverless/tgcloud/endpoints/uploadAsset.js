import { uploadAssetFromInput } from '../lib/assets.js';
import { requireAdmin } from '../lib/auth.js';
import { endpoint, endpointError, UploadValidationError } from '../lib/errors.js';
import { coerceInput } from '../lib/util.js';

export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  try {
    return await uploadAssetFromInput(coerceInput(input));
  } catch (error) {
    if (error instanceof UploadValidationError) {
      throw endpointError(error.message, 400);
    }
    throw error;
  }
});
