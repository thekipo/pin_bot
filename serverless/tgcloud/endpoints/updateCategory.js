import { cleanupAssetIfUnused } from '../lib/assets.js';
import { requireAdmin } from '../lib/auth.js';
import { endpoint, endpointError } from '../lib/errors.js';
import { getCategory, updateCategory } from '../lib/repo.js';
import { coerceInput, hasOwn } from '../lib/util.js';
import { parseCategoryUpdate } from '../lib/validation.js';

export default endpoint(async function (input, ctx) {
  requireAdmin(ctx);
  const { id, fields } = parseCategoryUpdate(coerceInput(input));

  const oldCategory = await getCategory(id);
  if (!oldCategory) throw endpointError('Category not found', 404);

  const oldBackground = oldCategory.backgroundImage ?? null;
  const oldBanner = oldCategory.bannerImage ?? null;
  const next = {
    title: fields.title,
    background_image: hasOwn(fields, 'background_image')
      ? fields.background_image
      : oldBackground,
    banner_image: hasOwn(fields, 'banner_image') ? fields.banner_image : oldBanner,
    description: hasOwn(fields, 'description')
      ? fields.description
      : oldCategory.description,
    card_style: hasOwn(fields, 'card_style') ? fields.card_style : oldCategory.cardStyle,
    show_progress: hasOwn(fields, 'show_progress')
      ? fields.show_progress
      : oldCategory.showProgress,
  };

  const ok = await updateCategory(id, next);
  if (!ok) throw endpointError('Category not found', 404);

  if (oldBackground !== next.background_image) await cleanupAssetIfUnused(oldBackground);
  if (oldBanner !== next.banner_image) await cleanupAssetIfUnused(oldBanner);
  return { ok: true };
});
