// Periodic maintenance logic for tasks/cleanup.js (schedule: every 30 min).
// Every step is individually guarded: one failing section must not abort the
// rest, and the task must be safe to run repeatedly (idempotent).

import { db } from 'sdk';
import { sql } from 'sdk/db';
import { CONFIG } from './config.js';
import { describeError } from './errors.js';
import { cleanupAssetIfUnused } from './assets.js';
import {
  cleanupOrphans,
  deleteStaleBotUploads,
  expireStalePendingUploads,
} from './repo.js';
import { cleanupOldChannelPosts } from './channelPosts.js';
import { nowSeconds } from './util.js';

export async function runCleanup() {
  const summary = {
    expiredUploads: 0,
    deletedUploads: 0,
    orphanItems: 0,
    orphanFavorites: 0,
    orphanViews: 0,
    orphanClicks: 0,
    deletedAssets: 0,
    deletedChannelPosts: 0,
    errors: 0,
  };

  const step = async (name, operation) => {
    try {
      return await operation();
    } catch (error) {
      summary.errors += 1;
      console.warn(`cleanup step ${name} failed: ${describeError(error)}`);
      return null;
    }
  };

  const expiredUploads = await step('expire-pending-uploads', () => expireStalePendingUploads());
  if (expiredUploads !== null) summary.expiredUploads = expiredUploads;

  const deletedUploads = await step('delete-old-uploads', () => deleteStaleBotUploads());
  if (deletedUploads !== null) summary.deletedUploads = deletedUploads;

  const orphans = await step('sweep-orphans', () => cleanupOrphans());
  if (orphans) {
    summary.orphanItems = orphans.items;
    summary.orphanFavorites = orphans.favorites;
    summary.orphanViews = orphans.views;
    summary.orphanClicks = orphans.clicks;
  }

  const assetCutoff = nowSeconds() - CONFIG.orphanAssetTtlSeconds;
  const candidates = await step('list-stale-assets', () =>
    db.all(
      sql`SELECT id FROM assets WHERE created_at < ${assetCutoff} ORDER BY created_at ASC, id ASC`,
    ),
  );
  if (Array.isArray(candidates)) {
    // Include bot_upload_requests.asset_url as a live reference so an asset a
    // completed bot upload still points at is not swept before that row ages
    // out (old rows were deleted above).
    for (const row of candidates) {
      const assetUrl = `asset://${row.id}`;
      const deleted = await cleanupAssetIfUnused(assetUrl, { includeUploadRequests: true });
      if (deleted) summary.deletedAssets += 1;
    }
  }

  // Channel posting drafts/cancelled rows older than 24h and failed rows older
  // than 30 days are removed; published history and scheduled posts are kept.
  const channelPosts = await step('cleanup-channel-posts', () => cleanupOldChannelPosts());
  if (channelPosts) {
    summary.deletedChannelPosts = Number(channelPosts.drafts || 0) + Number(channelPosts.failed || 0);
  }

  console.log('cleanup summary', summary);
  return summary;
}
