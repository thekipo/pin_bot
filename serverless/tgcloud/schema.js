import {
  table,
  integer,
  text,
  blob,
  boolean,
  json,
  index,
  primaryKey,
  sql,
} from 'sdk/db';

// PinBot database schema for Telegram Serverless.
// No foreign keys: the runtime disables PRAGMA foreign_keys; all integrity
// (cascade deletes, orphan cleanup) is enforced in application code.

export const categories = table('categories', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  title: text('title').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  backgroundImage: text('background_image'),
  bannerImage: text('banner_image'),
  description: text('description').notNull().default(''),
  cardStyle: text('card_style').notNull().default('wide'),
  showProgress: boolean('show_progress').notNull().default(true),
});

export const items = table(
  'items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    categoryId: integer('category_id').notNull(),
    title: text('title').notNull(),
    postUrl: text('post_url').notNull(),
    description: text('description').notNull().default(''),
    imageUrl: text('image_url'),
    tags: json('tags').notNull().default([]),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (t) => ({
    categoryIdx: index('idx_items_category_id').on(t.categoryId),
  }),
);

export const favorites = table(
  'favorites',
  {
    userId: integer('user_id').notNull(),
    itemId: integer('item_id').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.itemId] }),
    userIdx: index('idx_favorites_user_id').on(t.userId),
    itemIdx: index('idx_favorites_item_id').on(t.itemId),
  }),
);

export const itemViews = table(
  'item_views',
  {
    userId: integer('user_id').notNull(),
    itemId: integer('item_id').notNull(),
    viewedAt: integer('viewed_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.itemId] }),
    userIdx: index('idx_item_views_user_id').on(t.userId),
    itemIdx: index('idx_item_views_item_id').on(t.itemId),
  }),
);

export const itemClickEvents = table(
  'item_click_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull(),
    itemId: integer('item_id').notNull(),
    clickedAt: integer('clicked_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    itemIdx: index('idx_item_click_events_item_id').on(t.itemId),
    userIdx: index('idx_item_click_events_user_id').on(t.userId),
    userItemTimeIdx: index('idx_item_click_events_user_item_time').on(
      t.userId,
      t.itemId,
      t.clickedAt,
    ),
  }),
);

export const settingsKv = table('settings_kv', {
  key: text('key').primaryKey(),
  value: text('value'),
});

export const botUploadRequests = table('bot_upload_requests', {
  token: text('token').primaryKey(),
  userId: integer('user_id').notNull(),
  kind: text('kind').notNull().default('image'),
  status: text('status').notNull().default('pending'),
  assetUrl: text('asset_url'),
  fileName: text('file_name'),
  errorText: text('error_text'),
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  completedAt: integer('completed_at', { mode: 'timestamp' }),
});

export const assets = table(
  'assets',
  {
    id: text('id').primaryKey(),
    mime: text('mime').notNull(),
    kind: text('kind').notNull().default('image'),
    size: integer('size').notNull().default(0),
    name: text('name'),
    data: blob('data').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (t) => ({
    createdIdx: index('idx_assets_created_at').on(t.createdAt),
  }),
);

// Admin-only channel posts (bot composer + scheduled publishing). One row is
// used both as an editable draft and as the publication record; `step` drives
// the bot dialog, `status` drives the lifecycle. Message ids let the bot edit
// or delete its own prompts/preview/control messages in the admin's DM.
export const channelPosts = table(
  'channel_posts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    adminId: integer('admin_id').notNull(),
    status: text('status').notNull().default('draft'),
    step: text('step').notNull().default('media'),
    mediaType: text('media_type').notNull().default('none'),
    mediaFileId: text('media_file_id'),
    textHtml: text('text_html').notNull().default(''),
    buttons: json('buttons').notNull().default([]),
    buttonDraft: json('button_draft'),
    tzOffsetMinutes: integer('tz_offset_minutes').notNull().default(180),
    scheduledAt: integer('scheduled_at'),
    publishedAt: integer('published_at'),
    publishedMessageId: integer('published_message_id'),
    previewMessageId: integer('preview_message_id'),
    controlMessageId: integer('control_message_id'),
    promptMessageId: integer('prompt_message_id'),
    errorText: text('error_text'),
    emojiStripped: boolean('emoji_stripped').notNull().default(false),
    disableNotification: boolean('disable_notification').notNull().default(false),
    createdAt: integer('created_at').notNull().default(sql`(unixepoch())`),
    updatedAt: integer('updated_at').notNull().default(sql`(unixepoch())`),
  },
  (t) => ({
    adminStatusIdx: index('idx_channel_posts_admin_status').on(t.adminId, t.status),
    scheduleIdx: index('idx_channel_posts_status_scheduled').on(t.status, t.scheduledAt),
  }),
);
