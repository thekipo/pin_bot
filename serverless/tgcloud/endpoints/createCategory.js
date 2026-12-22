import { requireAdmin } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import { createCategory } from '../lib/repo.js';
import { coerceInput } from '../lib/util.js';
import { parseCategoryCreate } from '../lib/validation.js';

export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  const data = parseCategoryCreate(coerceInput(input));
  const id = await createCategory(data);
  return { id };
});
