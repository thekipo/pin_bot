import { cleanupAssetIfUnused } from '../lib/assets.js';
import { requireAdmin } from '../lib/auth.js';
import { endpoint, endpointError } from '../lib/errors.js';
import { getItem, updateItem } from '../lib/repo.js';
import { coerceInput, hasOwn } from '../lib/util.js';
import { normalizeTagsForRead, parseItemUpdate } from '../lib/validation.js';

export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  const { id, fields } = parseItemUpdate(coerceInput(input));

  const oldItem = await getItem(id);
  if (!oldItem) throw endpointError('Item not found', 404);
  const oldImage = oldItem.imageUrl ?? null;

  const next = {
    title: fields.title,
    post_url: fields.post_url,
    description: hasOwn(fields, 'description') ? fields.description : oldItem.description,
    image_url: hasOwn(fields, 'image_url') ? fields.image_url : oldImage,
    tags: hasOwn(fields, 'tags') ? fields.tags : normalizeTagsForRead(oldItem.tags),
  };

  const ok = await updateItem(id, next);
  if (!ok) throw endpointError('Item not found', 404);
  if (oldImage !== next.image_url) await cleanupAssetIfUnused(oldImage);
  return { ok: true };
});
