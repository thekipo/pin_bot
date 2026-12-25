// Scheduled channel post publisher.
//
// Runs from cron every minute (tgcloud.jsonc) and can also be enqueued for an
// exact scheduled time. A row is claimed atomically (status scheduled ->
// publishing) before sending, so cron + exact-time task cannot double-post.
// There are no automatic retries: failures are marked `failed` and the admin
// gets inline Retry/Cancel buttons in the bot chat.

import { describeError } from '../lib/errors.js';
import { nowSeconds } from '../lib/util.js';
import { CONFIG } from '../lib/config.js';
import {
  claimPostForPublish,
  editPostControlMessage,
  formatPostError,
  listDuePosts,
  markPostFailed,
  markPostPublished,
  publishPostToChannel,
  recoverStalePublishing,
  sendAdminMessage,
} from '../lib/channelPosts.js';
import { failedNotice, publishedNotice, staleNotice } from '../lib/postingPanels.js';

async function notifyAdmin(adminId, panelData) {
  try {
    await sendAdminMessage(adminId, panelData.text, {
      replyMarkup: panelData.reply_markup,
      disableNotification: false,
    });
  } catch (error) {
    console.warn(`posting: could not notify admin ${adminId}: ${describeError(error)}`);
  }
}

export default async function () {
  const summary = {
    due: 0,
    published: 0,
    failed: 0,
    recovered: 0,
    errors: 0,
  };

  // A run killed between claim and send leaves `publishing` stale. Mark those
  // failed (never auto-retry, to avoid duplicates) and let the admin retry.
  try {
    const recovered = await recoverStalePublishing(
      nowSeconds() - CONFIG.postingPublishingStaleSeconds,
    );
    for (const post of recovered) {
      summary.recovered += 1;
      await editPostControlMessage(post, staleNotice(post));
      await notifyAdmin(post.adminId, staleNotice(post));
    }
  } catch (error) {
    summary.errors += 1;
    console.error('publishPosts: stale publishing recovery failed', error);
  }

  let due = [];
  try {
    due = await listDuePosts(nowSeconds(), 20);
  } catch (error) {
    summary.errors += 1;
    console.error('publishPosts: could not list due posts', error);
    return summary;
  }
  summary.due = due.length;

  for (const duePost of due) {
    let claimed;
    try {
      claimed = await claimPostForPublish(duePost.id, { scheduledOnly: true });
    } catch (error) {
      summary.errors += 1;
      console.error(`publishPosts: claim failed for post ${duePost.id}`, error);
      continue;
    }
    if (!claimed.claimed || !claimed.post) continue;
    const post = claimed.post;

    let sent;
    try {
      sent = await publishPostToChannel(post);
    } catch (error) {
      summary.failed += 1;
      console.error(`publishPosts: publish failed for post ${post.id}`, error);
      let failedPost = post;
      try {
        failedPost = await markPostFailed(post.id, formatPostError(error));
      } catch (markError) {
        summary.errors += 1;
        console.error(`publishPosts: could not mark post ${post.id} failed`, markError);
      }
      await editPostControlMessage(failedPost, failedNotice(failedPost));
      await notifyAdmin(failedPost.adminId, failedNotice(failedPost));
      continue;
    }

    let publishedPost = post;
    try {
      publishedPost = await markPostPublished(post.id, {
        messageId: sent.message_id,
        emojiStripped: sent.emojiStripped,
      });
      summary.published += 1;
    } catch (error) {
      summary.errors += 1;
      console.error(`publishPosts: published post ${post.id} but could not save status`, error);
      publishedPost = {
        ...post,
        status: 'published',
        publishedMessageId: sent.message_id,
        emojiStripped: sent.emojiStripped,
      };
    }
    await editPostControlMessage(publishedPost, publishedNotice(publishedPost));
    await notifyAdmin(publishedPost.adminId, publishedNotice(publishedPost));
  }

  console.log('publishPosts summary', summary);
  return summary;
}
