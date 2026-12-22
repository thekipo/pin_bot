import { requireAccess } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import { fetchFavoriteItemIds } from '../lib/repo.js';

export default endpoint(async function (input, ctx) {
  const { caller } = await requireAccess(ctx);
  return { item_ids: await fetchFavoriteItemIds(caller.id) };
});
