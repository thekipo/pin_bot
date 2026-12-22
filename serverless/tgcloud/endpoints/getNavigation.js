import { requireAccess } from '../lib/auth.js';
import { endpoint } from '../lib/errors.js';
import {
  fetchCategoriesWithItems,
  fetchFavoriteItemIds,
  fetchViewedItemIds,
} from '../lib/repo.js';

export default endpoint(async function (input, ctx) {
  const { caller } = await requireAccess(ctx);
  const categories = await fetchCategoriesWithItems();
  const favoriteItemIds = await fetchFavoriteItemIds(caller.id);
  const viewedItemIds = await fetchViewedItemIds(caller.id);
  return {
    categories,
    favorite_item_ids: favoriteItemIds,
    viewed_item_ids: viewedItemIds,
  };
});
