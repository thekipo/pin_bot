// Scheduled maintenance task (cron "*/30 * * * *" UTC in tgcloud.jsonc).
// Expires stale pending bot uploads, deletes old upload rows, sweeps orphan
// rows and deletes unreferenced assets older than CONFIG.orphanAssetTtlSeconds.

import { runCleanup } from '../lib/cleanup.js';

export default async function (input, ctx) {
  try {
    await runCleanup();
  } catch (error) {
    // Never let a maintenance run crash the schedule; individual steps already
    // log their own failures, this is the last line of defence.
    console.error('cleanup task failed', error);
  }
}
