import { requireAdmin } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import { createItem } from '../lib/repo.js';
import { coerceInput } from '../lib/util.js';
import { parseItemCreate } from '../lib/validation.js';

export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  const data = parseItemCreate(coerceInput(input));
  const id = await createItem(data);
  return { id };
});
