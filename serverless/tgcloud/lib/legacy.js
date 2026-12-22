// Legacy import / backup export (PORT-SPEC §9).
//
// importLegacy validates the ENTIRE payload before deleting anything, then
// replaces all content tables in one pass. exportData returns the same shape
// without asset bytes (assets metadata + referenced asset_urls only).

import { db } from 'sdk';
import {
  assets,
  botUploadRequests,
  categories,
  favorites,
  itemClickEvents,
  items,
  itemViews,
  settingsKv,
} from '../schema.js';
import {
  DEFAULT_APP_SETTINGS,
  SETTINGS_ASSET_FIELDS,
  SETTINGS_BOOL_FIELDS,
  SETTINGS_CHOICE_FIELDS,
  SETTINGS_TEXT_FIELDS,
} from './defaults.js';
import { apiError } from './errors.js';
import { listAssetMetadata } from './assets.js';
import { collectReferencedAssetUrls, fetchExportRows } from './repo.js';
import { getAppSettings, encodeSettingValue } from './settings.js';
import {
  ASSET_URL_RE,
  chunkArray,
  isPlainObject,
  nowIso,
  toIntValue,
} from './util.js';
import {
  cleanPostUrl,
  cleanTags,
  normalizeTags,
  normalizeTagsForRead,
  parseBooleanField,
  validateAssetUrl,
} from './validation.js';

function failLegacy(detail) {
  throw apiError(`Invalid legacy data: ${detail}`, 400);
}

function legacyInt(value, label, { min = null, defaultValue = undefined } = {}) {
  if ((value === undefined || value === null) && defaultValue !== undefined) return defaultValue;
  const parsed = toIntValue(value);
  if (parsed === null) failLegacy(`${label} must be an integer`);
  if (min !== null && parsed < min) failLegacy(`${label} must be >= ${min}`);
  return parsed;
}

function legacyString(value, label, { max, allowEmpty = true, defaultValue = undefined } = {}) {
  if ((value === undefined || value === null) && defaultValue !== undefined) return defaultValue;
  if (typeof value !== 'string') failLegacy(`${label} must be a string`);
  if (max !== undefined && value.length > max) failLegacy(`${label} must be at most ${max} characters`);
  if (!allowEmpty && !value.trim()) failLegacy(`${label} must not be empty`);
  return value;
}

function legacyAssetUrl(value, label) {
  if (value === null || value === undefined || value === '') return null;
  try {
    return validateAssetUrl(value);
  } catch (error) {
    failLegacy(`${label}: ${error.message}`);
  }
}

function legacyPostUrl(value, label) {
  try {
    return cleanPostUrl(value);
  } catch (error) {
    failLegacy(`${label}: ${error.message}`);
  }
}

function legacyTags(value, label) {
  try {
    return normalizeTags(cleanTags(value === undefined || value === null ? [] : value));
  } catch (error) {
    failLegacy(`${label}: ${error.message}`);
  }
}

function legacyCardStyle(value, label) {
  if (value === null || value === undefined || value === '') return 'wide';
  if (value === 'wide' || value === 'tile') return value;
  failLegacy(`${label} must be 'wide' or 'tile'`);
}

function legacyBool(value, label, defaultValue) {
  if (value === undefined || value === null) return defaultValue;
  const parsed = parseBooleanField(value);
  if (parsed === null) failLegacy(`${label} must be a boolean`);
  return parsed;
}

function requireArray(payload, key) {
  const value = payload[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) failLegacy(`${key} must be an array`);
  return value;
}

// Validate every section and build ready-to-insert rows. Throws before any
// destructive DB operation.
export function validateLegacyPayload(payload) {
  if (!isPlainObject(payload)) throw apiError('Invalid legacy data: payload must be an object', 400);

  const rawCategories = requireArray(payload, 'categories');
  const rawItems = requireArray(payload, 'items');
  const rawFavorites = requireArray(payload, 'favorites');
  const rawViews = requireArray(payload, 'item_views');
  const rawClicks = requireArray(payload, 'item_click_events');
  const rawSettings = payload.settings;
  if (rawSettings !== undefined && rawSettings !== null && !isPlainObject(rawSettings)) {
    failLegacy('settings must be an object');
  }

  const categoryIds = new Set();
  const validatedCategories = rawCategories.map((entry, index) => {
    const label = `categories[${index}]`;
    if (!isPlainObject(entry)) failLegacy(`${label} must be an object`);
    const id = legacyInt(entry.id, `${label}.id`, { min: 1 });
    if (categoryIds.has(id)) failLegacy(`${label}.id duplicates category id ${id}`);
    categoryIds.add(id);
    return {
      id,
      title: legacyString(entry.title, `${label}.title`, { max: 200, allowEmpty: false }),
      sortOrder: legacyInt(entry.sort_order, `${label}.sort_order`, { defaultValue: 0 }),
      backgroundImage: legacyAssetUrl(entry.background_image, `${label}.background_image`),
      bannerImage: legacyAssetUrl(entry.banner_image, `${label}.banner_image`),
      description: legacyString(entry.description, `${label}.description`, {
        max: 5000,
        allowEmpty: true,
        defaultValue: '',
      }),
      cardStyle: legacyCardStyle(entry.card_style, `${label}.card_style`),
      showProgress: legacyBool(entry.show_progress, `${label}.show_progress`, true),
    };
  });

  const itemIds = new Set();
  const validatedItems = rawItems.map((entry, index) => {
    const label = `items[${index}]`;
    if (!isPlainObject(entry)) failLegacy(`${label} must be an object`);
    const id = legacyInt(entry.id, `${label}.id`, { min: 1 });
    if (itemIds.has(id)) failLegacy(`${label}.id duplicates item id ${id}`);
    itemIds.add(id);
    const categoryId = legacyInt(entry.category_id, `${label}.category_id`, { min: 1 });
    if (!categoryIds.has(categoryId)) {
      failLegacy(`${label}.category_id references missing category ${categoryId}`);
    }
    return {
      id,
      categoryId,
      title: legacyString(entry.title, `${label}.title`, { max: 200, allowEmpty: false }),
      postUrl: legacyPostUrl(entry.post_url, `${label}.post_url`),
      description: legacyString(entry.description, `${label}.description`, {
        max: 5000,
        allowEmpty: true,
        defaultValue: '',
      }),
      imageUrl: legacyAssetUrl(entry.image_url, `${label}.image_url`),
      tags: legacyTags(entry.tags, `${label}.tags`),
      sortOrder: legacyInt(entry.sort_order, `${label}.sort_order`, { defaultValue: 0 }),
    };
  });

  const favoriteKeys = new Set();
  const validatedFavorites = rawFavorites.map((entry, index) => {
    const label = `favorites[${index}]`;
    if (!isPlainObject(entry)) failLegacy(`${label} must be an object`);
    const userId = legacyInt(entry.user_id, `${label}.user_id`, { min: 1 });
    const itemId = legacyInt(entry.item_id, `${label}.item_id`, { min: 1 });
    if (!itemIds.has(itemId)) failLegacy(`${label}.item_id references missing item ${itemId}`);
    const key = `${userId}:${itemId}`;
    if (favoriteKeys.has(key)) failLegacy(`${label} duplicates favorite (${userId}, ${itemId})`);
    favoriteKeys.add(key);
    return {
      userId,
      itemId,
      createdAt: legacyInt(entry.created_at, `${label}.created_at`, { min: 0 }),
    };
  });

  const viewKeys = new Set();
  const validatedViews = rawViews.map((entry, index) => {
    const label = `item_views[${index}]`;
    if (!isPlainObject(entry)) failLegacy(`${label} must be an object`);
    const userId = legacyInt(entry.user_id, `${label}.user_id`, { min: 1 });
    const itemId = legacyInt(entry.item_id, `${label}.item_id`, { min: 1 });
    if (!itemIds.has(itemId)) failLegacy(`${label}.item_id references missing item ${itemId}`);
    const key = `${userId}:${itemId}`;
    if (viewKeys.has(key)) failLegacy(`${label} duplicates view (${userId}, ${itemId})`);
    viewKeys.add(key);
    return {
      userId,
      itemId,
      viewedAt: legacyInt(entry.viewed_at, `${label}.viewed_at`, { min: 0 }),
    };
  });

  const clickIds = new Set();
  let maxClickId = 0;
  const preliminaryClicks = rawClicks.map((entry, index) => {
    const label = `item_click_events[${index}]`;
    if (!isPlainObject(entry)) failLegacy(`${label} must be an object`);
    const userId = legacyInt(entry.user_id, `${label}.user_id`, { min: 1 });
    const itemId = legacyInt(entry.item_id, `${label}.item_id`, { min: 1 });
    if (!itemIds.has(itemId)) failLegacy(`${label}.item_id references missing item ${itemId}`);
    const clickedAt = legacyInt(entry.clicked_at, `${label}.clicked_at`, { min: 0 });
    const rawId = entry.id;
    if (rawId !== undefined && rawId !== null) {
      const id = legacyInt(rawId, `${label}.id`, { min: 1 });
      if (clickIds.has(id)) failLegacy(`${label}.id duplicates click id ${id}`);
      clickIds.add(id);
      if (id > maxClickId) maxClickId = id;
      return { id, userId, itemId, clickedAt };
    }
    return { id: null, userId, itemId, clickedAt };
  });
  const validatedClicks = preliminaryClicks.map((row) => {
    if (row.id !== null) return row;
    maxClickId += 1;
    return { ...row, id: maxClickId };
  });

  // Settings: merge provided values over defaults; bools stay booleans until
  // encoded ("1"/"0"); unset asset fields become null.
  const mergedSettings = { ...DEFAULT_APP_SETTINGS };
  if (rawSettings) {
    for (const key of SETTINGS_TEXT_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(rawSettings, key)) continue;
      const value = rawSettings[key];
      if (value === null || value === undefined) continue;
      if (typeof value !== 'string') failLegacy(`settings.${key} must be a string`);
      if (value.length > 5000) failLegacy(`settings.${key} must be at most 5000 characters`);
      mergedSettings[key] = value;
    }
    for (const key of SETTINGS_CHOICE_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(rawSettings, key)) continue;
      const value = rawSettings[key];
      if (value === null || value === undefined) continue;
      if (typeof value !== 'string') failLegacy(`settings.${key} must be a string`);
      if (value.length > 200) failLegacy(`settings.${key} must be at most 200 characters`);
      mergedSettings[key] = value;
    }
    for (const key of SETTINGS_BOOL_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(rawSettings, key)) continue;
      const value = rawSettings[key];
      if (value === null || value === undefined) continue;
      const parsed = parseBooleanField(value);
      if (parsed === null) failLegacy(`settings.${key} must be a boolean`);
      mergedSettings[key] = parsed;
    }
    for (const key of SETTINGS_ASSET_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(rawSettings, key)) continue;
      const value = rawSettings[key];
      mergedSettings[key] = legacyAssetUrl(value, `settings.${key}`);
    }
  }
  const settingRows = Object.keys(DEFAULT_APP_SETTINGS).map((key) => ({
    key,
    value: encodeSettingValue(mergedSettings[key]),
  }));

  return {
    categories: validatedCategories,
    items: validatedItems,
    favorites: validatedFavorites,
    itemViews: validatedViews,
    clicks: validatedClicks,
    settingRows,
  };
}

async function insertChunks(table, rows, chunkSize = 100) {
  for (const chunk of chunkArray(rows, chunkSize)) {
    if (chunk.length) await db.insert(table).values(chunk).run();
  }
}

// Destructive replace. Validation completes before the first delete.
export async function importLegacyData(payload) {
  const data = validateLegacyPayload(payload);
  for (const table of [
    assets,
    botUploadRequests,
    favorites,
    itemViews,
    itemClickEvents,
    items,
    categories,
    settingsKv,
  ]) {
    await db.delete(table).run();
  }
  await insertChunks(categories, data.categories);
  await insertChunks(items, data.items);
  await insertChunks(favorites, data.favorites);
  await insertChunks(itemViews, data.itemViews);
  await insertChunks(itemClickEvents, data.clicks);
  await insertChunks(settingsKv, data.settingRows);
  return {
    ok: true,
    categories: data.categories.length,
    items: data.items.length,
    favorites: data.favorites.length,
    views: data.itemViews.length,
    clicks: data.clicks.length,
    settings: data.settingRows.length,
  };
}

export async function exportLegacyData() {
  const rows = await fetchExportRows();
  const settings = await getAppSettings();
  const referenced = await collectReferencedAssetUrls();
  const assetUrls = [
    ...new Set(
      referenced.filter((url) => typeof url === 'string' && ASSET_URL_RE.test(url)),
    ),
  ].sort();
  const assetMetadata = await listAssetMetadata();

  return {
    schema_version: 1,
    exported_at: nowIso(),
    source_db: 'tgcloud',
    categories: rows.categories.map((row) => ({
      id: Number(row.id),
      title: row.title,
      sort_order: Number(row.sort_order),
      background_image: row.background_image ?? null,
      banner_image: row.banner_image ?? null,
      description: row.description ?? '',
      card_style: row.card_style ?? 'wide',
      show_progress: Boolean(Number(row.show_progress)),
    })),
    items: rows.items.map((row) => ({
      id: Number(row.id),
      category_id: Number(row.category_id),
      title: row.title,
      post_url: row.post_url,
      description: row.description ?? '',
      image_url: row.image_url ?? null,
      tags: normalizeTagsForRead(row.tags),
      sort_order: Number(row.sort_order),
    })),
    favorites: rows.favorites.map((row) => ({
      user_id: Number(row.user_id),
      item_id: Number(row.item_id),
      created_at: Number(row.created_at),
    })),
    item_views: rows.item_views.map((row) => ({
      user_id: Number(row.user_id),
      item_id: Number(row.item_id),
      viewed_at: Number(row.viewed_at),
    })),
    item_click_events: rows.item_click_events.map((row) => ({
      id: Number(row.id),
      user_id: Number(row.user_id),
      item_id: Number(row.item_id),
      clicked_at: Number(row.clicked_at),
    })),
    settings,
    asset_urls: assetUrls,
    assets: assetMetadata,
  };
}
