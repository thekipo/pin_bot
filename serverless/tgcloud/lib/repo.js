// Database repository: all queries for categories, items, favourites, views,
// click stats, bot upload requests and cleanup/export snapshots.

import { db } from 'sdk';
import { and, asc, desc, eq, sql } from 'sdk/db';
import {
  botUploadRequests,
  categories,
  favorites,
  itemClickEvents,
  items,
  itemViews,
} from '../schema.js';
import { CONFIG } from './config.js';
import { apiError } from './errors.js';
import { formatUtcDateTime, nowSeconds } from './util.js';
import { normalizeTagsForRead } from './validation.js';

function rowsAffected(result) {
  return result && result.rowsAffected ? result.rowsAffected : 0;
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export async function fetchCategoriesWithItems() {
  const categoryRows = await db
    .select()
    .from(categories)
    .orderBy(asc(categories.sortOrder), asc(categories.id))
    .all();
  const itemRows = await db
    .select()
    .from(items)
    .orderBy(asc(items.categoryId), asc(items.sortOrder), asc(items.id))
    .all();

  const itemsByCategory = new Map();
  for (const row of itemRows) {
    const item = {
      id: row.id,
      title: row.title,
      post_url: row.postUrl,
      description: row.description,
      image_url: row.imageUrl ?? null,
      tags: normalizeTagsForRead(row.tags),
      sort_order: row.sortOrder,
    };
    if (!itemsByCategory.has(row.categoryId)) itemsByCategory.set(row.categoryId, []);
    itemsByCategory.get(row.categoryId).push(item);
  }

  return categoryRows.map((row) => ({
    id: row.id,
    title: row.title,
    sort_order: row.sortOrder,
    background_image: row.backgroundImage ?? null,
    banner_image: row.bannerImage ?? null,
    description: row.description,
    card_style: row.cardStyle,
    show_progress: Boolean(row.showProgress),
    items: itemsByCategory.get(row.id) || [],
  }));
}

export async function getCategory(categoryId) {
  const row = await db
    .select()
    .from(categories)
    .where(eq(categories.id, categoryId))
    .get();
  return row ?? null;
}

export async function createCategory(data) {
  const orderRow = await db.get(
    sql`SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM categories`,
  );
  const nextOrder = orderRow && orderRow.next_order !== null ? Number(orderRow.next_order) : 0;
  const inserted = await db
    .insert(categories)
    .values({
      title: data.title,
      sortOrder: nextOrder,
      backgroundImage: data.background_image ?? null,
      bannerImage: data.banner_image ?? null,
      description: data.description,
      cardStyle: data.card_style,
      showProgress: Boolean(data.show_progress),
    })
    .returning()
    .run();
  return inserted[0].id;
}

export async function updateCategory(categoryId, data) {
  const result = await db
    .update(categories)
    .set({
      title: data.title,
      backgroundImage: data.background_image ?? null,
      bannerImage: data.banner_image ?? null,
      description: data.description,
      cardStyle: data.card_style,
      showProgress: Boolean(data.show_progress),
    })
    .where(eq(categories.id, categoryId))
    .run();
  return rowsAffected(result) > 0;
}

export async function getItemAssetsByCategory(categoryId) {
  const rows = await db
    .select({ imageUrl: items.imageUrl })
    .from(items)
    .where(eq(items.categoryId, categoryId))
    .all();
  return rows
    .map((row) => row.imageUrl)
    .filter((url) => typeof url === 'string' && url.length > 0);
}

// Removes the category, its items and all user rows attached to those items.
export async function deleteCategory(categoryId) {
  const existing = await db.get(sql`SELECT id FROM categories WHERE id = ${categoryId}`);
  if (!existing) return false;
  await db.run(
    sql`DELETE FROM favorites WHERE item_id IN (SELECT id FROM items WHERE category_id = ${categoryId})`,
  );
  await db.run(
    sql`DELETE FROM item_views WHERE item_id IN (SELECT id FROM items WHERE category_id = ${categoryId})`,
  );
  await db.run(
    sql`DELETE FROM item_click_events WHERE item_id IN (SELECT id FROM items WHERE category_id = ${categoryId})`,
  );
  await db.run(sql`DELETE FROM items WHERE category_id = ${categoryId}`);
  const result = await db.run(sql`DELETE FROM categories WHERE id = ${categoryId}`);
  return rowsAffected(result) > 0;
}

export async function reorderCategories(categoryIds) {
  for (let index = 0; index < categoryIds.length; index += 1) {
    await db.run(sql`UPDATE categories SET sort_order = ${index} WHERE id = ${categoryIds[index]}`);
  }
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

export async function getItem(itemId) {
  const row = await db.select().from(items).where(eq(items.id, itemId)).get();
  return row ?? null;
}

export async function createItem(data) {
  const category = await db.get(sql`SELECT id FROM categories WHERE id = ${data.category_id}`);
  if (!category) throw apiError('Category does not exist', 400);
  const orderRow = await db.get(
    sql`SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM items WHERE category_id = ${data.category_id}`,
  );
  const nextOrder = orderRow && orderRow.next_order !== null ? Number(orderRow.next_order) : 0;
  const inserted = await db
    .insert(items)
    .values({
      categoryId: data.category_id,
      title: data.title,
      postUrl: data.post_url,
      description: data.description,
      imageUrl: data.image_url ?? null,
      tags: data.tags,
      sortOrder: nextOrder,
    })
    .returning()
    .run();
  return inserted[0].id;
}

export async function updateItem(itemId, data) {
  const result = await db
    .update(items)
    .set({
      title: data.title,
      postUrl: data.post_url,
      description: data.description,
      imageUrl: data.image_url ?? null,
      tags: data.tags,
    })
    .where(eq(items.id, itemId))
    .run();
  return rowsAffected(result) > 0;
}

export async function deleteItem(itemId) {
  const existing = await db.get(sql`SELECT id FROM items WHERE id = ${itemId}`);
  if (!existing) return false;
  await db.run(sql`DELETE FROM favorites WHERE item_id = ${itemId}`);
  await db.run(sql`DELETE FROM item_views WHERE item_id = ${itemId}`);
  await db.run(sql`DELETE FROM item_click_events WHERE item_id = ${itemId}`);
  const result = await db.run(sql`DELETE FROM items WHERE id = ${itemId}`);
  return rowsAffected(result) > 0;
}

export async function reorderItems(categoryId, itemIds) {
  for (let index = 0; index < itemIds.length; index += 1) {
    await db.run(
      sql`UPDATE items SET sort_order = ${index} WHERE id = ${itemIds[index]} AND category_id = ${categoryId}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Favourites / views / clicks
// ---------------------------------------------------------------------------

export async function fetchFavoriteItemIds(userId) {
  const rows = await db.all(
    sql`SELECT item_id FROM favorites WHERE user_id = ${userId} ORDER BY created_at DESC`,
  );
  return rows.map((row) => Number(row.item_id));
}

export async function addFavorite(userId, itemId) {
  const item = await db.get(sql`SELECT id FROM items WHERE id = ${itemId}`);
  if (!item) return false;
  await db.run(
    sql`INSERT OR IGNORE INTO favorites (user_id, item_id) VALUES (${userId}, ${itemId})`,
  );
  return true;
}

export async function removeFavorite(userId, itemId) {
  await db.run(sql`DELETE FROM favorites WHERE user_id = ${userId} AND item_id = ${itemId}`);
}

export async function fetchViewedItemIds(userId) {
  const rows = await db.all(
    sql`SELECT item_id FROM item_views WHERE user_id = ${userId} ORDER BY viewed_at DESC`,
  );
  return rows.map((row) => Number(row.item_id));
}

// Deduped click logging (5 s window) followed by the view upsert, matching
// app/db.py log_item_click + mark_item_viewed. Returns false for unknown items.
export async function markItemViewed(userId, itemId) {
  const item = await db.get(sql`SELECT id FROM items WHERE id = ${itemId}`);
  if (!item) return false;
  const now = nowSeconds();
  const cutoff = now - CONFIG.clickDedupeWindowSeconds;
  await db.run(sql`
    INSERT INTO item_click_events (user_id, item_id, clicked_at)
    SELECT ${userId}, ${itemId}, ${now}
    WHERE NOT EXISTS (
      SELECT 1 FROM item_click_events
      WHERE user_id = ${userId}
        AND item_id = ${itemId}
        AND clicked_at > ${cutoff}
    )
  `);
  await db.run(sql`
    INSERT INTO item_views (user_id, item_id, viewed_at)
    VALUES (${userId}, ${itemId}, ${now})
    ON CONFLICT(user_id, item_id) DO UPDATE SET viewed_at = excluded.viewed_at
  `);
  return true;
}

// Port of app/db.py fetch_click_stats (CTE SQL kept verbatim; raw SQL rows are
// already snake_case with integer counts).
export async function fetchClickStats({ full = false, summaryLimit = 10 } = {}) {
  const limit = Number(summaryLimit) || 10;
  const totals = await db.get(sql`
    SELECT COUNT(*) AS total_clicks, COUNT(DISTINCT user_id) AS unique_users
    FROM item_click_events
  `);
  const overall = await db.get(sql`
    SELECT
      (SELECT COUNT(*) FROM categories) AS total_categories,
      (SELECT COUNT(*) FROM items) AS total_items,
      (SELECT COUNT(*) FROM item_views) AS total_views,
      (SELECT COUNT(*) FROM favorites) AS total_favorites,
      (SELECT COUNT(*) FROM (
        SELECT user_id FROM favorites
        UNION
        SELECT user_id FROM item_views
        UNION
        SELECT user_id FROM item_click_events
      )) AS total_users
  `);

  const categoriesQuery = sql`
    WITH
      item_counts AS (
        SELECT category_id, COUNT(*) AS items_count
        FROM items
        GROUP BY category_id
      ),
      click_stats AS (
        SELECT i.category_id,
               COUNT(ice.id) AS clicks,
               COUNT(DISTINCT ice.user_id) AS unique_users
        FROM items i
        LEFT JOIN item_click_events ice ON ice.item_id = i.id
        GROUP BY i.category_id
      ),
      favorite_stats AS (
        SELECT i.category_id,
               COUNT(f.user_id) AS favorites_marks
        FROM items i
        LEFT JOIN favorites f ON f.item_id = i.id
        GROUP BY i.category_id
      ),
      view_stats AS (
        SELECT i.category_id,
               COUNT(iv.user_id) AS total_views,
               COUNT(DISTINCT iv.user_id) AS viewed_users
        FROM items i
        LEFT JOIN item_views iv ON iv.item_id = i.id
        GROUP BY i.category_id
      )
    SELECT
      c.id,
      c.title,
      COALESCE(cs.clicks, 0) AS clicks,
      COALESCE(cs.unique_users, 0) AS unique_users,
      COALESCE(fs.favorites_marks, 0) AS favorites_marks,
      COALESCE(ic.items_count, 0) AS items_count,
      COALESCE(vs.total_views, 0) AS total_views,
      COALESCE(vs.viewed_users, 0) AS viewed_users
    FROM categories c
    LEFT JOIN item_counts ic ON ic.category_id = c.id
    LEFT JOIN click_stats cs ON cs.category_id = c.id
    LEFT JOIN favorite_stats fs ON fs.category_id = c.id
    LEFT JOIN view_stats vs ON vs.category_id = c.id
    ORDER BY clicks DESC, c.sort_order ASC, c.id ASC
  `;
  const categoryRows = full
    ? await db.all(categoriesQuery)
    : await db.all(sql`${categoriesQuery} LIMIT ${limit}`);

  const itemsQuery = sql`
    SELECT
      i.id,
      i.title,
      i.category_id,
      c.title AS category_title,
      i.sort_order,
      COUNT(ice.id) AS clicks,
      COUNT(DISTINCT ice.user_id) AS unique_users,
      COALESCE(MAX(fs.favorites_marks), 0) AS favorites_marks
    FROM items i
    JOIN categories c ON c.id = i.category_id
    LEFT JOIN item_click_events ice ON ice.item_id = i.id
    LEFT JOIN (
      SELECT item_id, COUNT(*) AS favorites_marks
      FROM favorites
      GROUP BY item_id
    ) fs ON fs.item_id = i.id
    GROUP BY i.id, i.title, i.category_id, c.title, i.sort_order
  `;
  const rawItems = await db.all(itemsQuery);
  const allItems = rawItems.map((row) => ({
    id: Number(row.id),
    title: row.title,
    category_id: Number(row.category_id),
    category_title: row.category_title,
    sort_order: Number(row.sort_order),
    clicks: Number(row.clicks),
    unique_users: Number(row.unique_users),
    favorites_marks: Number(row.favorites_marks),
  }));

  const topItems = [...allItems].sort(
    (a, b) => b.clicks - a.clicks || a.sort_order - b.sort_order || a.id - b.id,
  );
  const weakItems = [...allItems].sort(
    (a, b) => a.clicks - b.clicks || a.sort_order - b.sort_order || a.id - b.id,
  );
  const stripSortOrder = (row) => {
    const { sort_order, ...rest } = row;
    return rest;
  };
  const topSlice = (full ? topItems : topItems.slice(0, limit)).map(stripSortOrder);
  const weakSlice = (full ? weakItems : weakItems.slice(0, limit)).map(stripSortOrder);

  return {
    total_clicks: Number(totals ? totals.total_clicks : 0) || 0,
    unique_users: Number(totals ? totals.unique_users : 0) || 0,
    total_categories: Number(overall ? overall.total_categories : 0) || 0,
    total_items: Number(overall ? overall.total_items : 0) || 0,
    total_views: Number(overall ? overall.total_views : 0) || 0,
    total_favorites: Number(overall ? overall.total_favorites : 0) || 0,
    total_users: Number(overall ? overall.total_users : 0) || 0,
    is_full: Boolean(full),
    summary_limit: limit,
    top_categories: categoryRows,
    top_items: topSlice,
    weak_items: weakSlice,
  };
}

// ---------------------------------------------------------------------------
// Bot upload requests
// ---------------------------------------------------------------------------

function mapBotUploadRow(row) {
  return {
    token: row.token,
    user_id: Number(row.userId),
    kind: row.kind,
    status: row.status,
    asset_url: row.assetUrl ?? null,
    file_name: row.fileName ?? null,
    error_text: row.errorText ?? null,
    created_at: formatUtcDateTime(row.createdAt),
    completed_at: formatUtcDateTime(row.completedAt),
  };
}

// Pending uploads older than 30 min become failed/expired (completed_at=now).
export async function expireStalePendingUploads() {
  const now = nowSeconds();
  const cutoff = now - CONFIG.botUploadPendingMaxAgeSeconds;
  const result = await db.run(sql`
    UPDATE bot_upload_requests
    SET status = 'failed',
        error_text = 'expired',
        completed_at = ${now}
    WHERE status = 'pending'
      AND created_at < ${cutoff}
  `);
  return rowsAffected(result);
}

// Only one pending upload per user: older pending rows become failed/superseded.
export async function createBotUploadRequest(token, userId, kind = 'image') {
  const now = nowSeconds();
  await db.run(sql`
    UPDATE bot_upload_requests
    SET status = 'failed',
        error_text = 'superseded',
        completed_at = ${now}
    WHERE user_id = ${userId}
      AND status = 'pending'
  `);
  await db
    .insert(botUploadRequests)
    .values({ token, userId, kind, status: 'pending', createdAt: now })
    .run();
}

export async function getBotUploadRequest(token, userId) {
  await expireStalePendingUploads();
  let row;
  if (userId === undefined || userId === null) {
    row = await db
      .select()
      .from(botUploadRequests)
      .where(eq(botUploadRequests.token, token))
      .get();
  } else {
    row = await db
      .select()
      .from(botUploadRequests)
      .where(
        and(
          eq(botUploadRequests.token, token),
          eq(botUploadRequests.userId, userId),
        ),
      )
      .get();
  }
  return row ? mapBotUploadRow(row) : null;
}

export async function getPendingBotUploadForUser(userId) {
  await expireStalePendingUploads();
  const row = await db
    .select()
    .from(botUploadRequests)
    .where(
      and(
        eq(botUploadRequests.userId, userId),
        eq(botUploadRequests.status, 'pending'),
      ),
    )
    .orderBy(desc(botUploadRequests.createdAt))
    .limit(1)
    .get();
  return row ? mapBotUploadRow(row) : null;
}

export async function markBotUploadCompleted(token, assetUrl, fileName) {
  const now = nowSeconds();
  const result = await db.run(sql`
    UPDATE bot_upload_requests
    SET status = 'completed',
        asset_url = ${assetUrl},
        file_name = ${fileName ?? null},
        error_text = NULL,
        completed_at = ${now}
    WHERE token = ${token}
      AND status = 'pending'
  `);
  return rowsAffected(result) > 0;
}

export async function markBotUploadFailed(token, errorText) {
  const now = nowSeconds();
  const result = await db.run(sql`
    UPDATE bot_upload_requests
    SET status = 'failed',
        error_text = ${String(errorText)},
        completed_at = ${now}
    WHERE token = ${token}
      AND status = 'pending'
  `);
  return rowsAffected(result) > 0;
}

export async function deleteStaleBotUploads() {
  const cutoff = nowSeconds() - CONFIG.botUploadRetentionSeconds;
  const result = await db.run(
    sql`DELETE FROM bot_upload_requests WHERE created_at < ${cutoff}`,
  );
  return rowsAffected(result);
}

// ---------------------------------------------------------------------------
// Cleanup / export snapshots
// ---------------------------------------------------------------------------

// Orphan items (missing category) plus favourites/views/clicks whose item no
// longer exists (including the ones removed in the first step).
export async function cleanupOrphans() {
  const orphanItems = await db.run(
    sql`DELETE FROM items WHERE category_id NOT IN (SELECT id FROM categories)`,
  );
  const orphanFavorites = await db.run(
    sql`DELETE FROM favorites WHERE item_id NOT IN (SELECT id FROM items)`,
  );
  const orphanViews = await db.run(
    sql`DELETE FROM item_views WHERE item_id NOT IN (SELECT id FROM items)`,
  );
  const orphanClicks = await db.run(
    sql`DELETE FROM item_click_events WHERE item_id NOT IN (SELECT id FROM items)`,
  );
  return {
    items: rowsAffected(orphanItems),
    favorites: rowsAffected(orphanFavorites),
    views: rowsAffected(orphanViews),
    clicks: rowsAffected(orphanClicks),
  };
}

export async function fetchExportRows() {
  const categoryRows = await db.all(sql`
    SELECT id, title, sort_order, background_image, banner_image, description,
           card_style, show_progress
    FROM categories
    ORDER BY id ASC
  `);
  const itemRows = await db.all(sql`
    SELECT id, category_id, title, post_url, description, image_url, tags, sort_order
    FROM items
    ORDER BY id ASC
  `);
  const favoriteRows = await db.all(sql`
    SELECT user_id, item_id, created_at FROM favorites ORDER BY user_id ASC, item_id ASC
  `);
  const viewRows = await db.all(sql`
    SELECT user_id, item_id, viewed_at FROM item_views ORDER BY user_id ASC, item_id ASC
  `);
  const clickRows = await db.all(sql`
    SELECT id, user_id, item_id, clicked_at FROM item_click_events ORDER BY id ASC
  `);
  return {
    categories: categoryRows,
    items: itemRows,
    favorites: favoriteRows,
    item_views: viewRows,
    item_click_events: clickRows,
  };
}

export async function collectReferencedAssetUrls() {
  const rows = await db.all(sql`
    SELECT background_image AS url FROM categories WHERE background_image IS NOT NULL
    UNION
    SELECT banner_image AS url FROM categories WHERE banner_image IS NOT NULL
    UNION
    SELECT image_url AS url FROM items WHERE image_url IS NOT NULL
    UNION
    SELECT value AS url FROM settings_kv
      WHERE key IN ('main_background_image', 'body_font_url', 'heading_font_url')
        AND value IS NOT NULL
  `);
  return rows.map((row) => row.url);
}
