// Authentication / role helpers. The platform verifies initData before the
// endpoint runs; we still validate ctx.initData.user defensively and port the
// Python subscription-caching policy.

import { api, cache } from 'sdk';
import { CONFIG, isAdminUserId } from './config.js';
import { describeError, endpointError, unauthorizedError } from './errors.js';
import { isTruthyFlag } from './util.js';

const SUBSCRIPTION_CACHE_PREFIX = 'sub:';
const SUBSCRIPTION_FORCE_PREFIX = 'sub-force:';
const SUBSCRIBED_STATUSES = new Set(['member', 'administrator', 'creator']);
const SUBSCRIPTION_CHECK_ERROR_REASON = 'subscription_check_failed';

async function cacheGetSafe(key) {
  try {
    return await cache.get(key);
  } catch (error) {
    console.warn(`cache.get(${key}) failed: ${describeError(error)}`);
    return null;
  }
}

async function cacheSetSafe(key, value, ttl) {
  try {
    await cache.set(key, value, { ttl });
  } catch (error) {
    console.warn(`cache.set(${key}) failed: ${describeError(error)}`);
  }
}

async function cacheAddSafe(key, value, ttl) {
  try {
    return await cache.add(key, value, { ttl });
  } catch (error) {
    // Cache unavailable: do not block a forced refresh, just skip throttling.
    console.warn(`cache.add(${key}) failed: ${describeError(error)}`);
    return true;
  }
}

// ctx.initData.user comes from the platform-verified init data. Validate id is
// a positive safe integer and the optional string fields are strings.
export function callerFromCtx(ctx) {
  const initData = ctx && typeof ctx === 'object' ? ctx.initData : null;
  const user = initData && typeof initData === 'object' ? initData.user : null;
  if (!user || typeof user !== 'object' || Array.isArray(user)) throw unauthorizedError();
  const id = user.id;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw unauthorizedError();
  const caller = { id, username: null, first_name: null, last_name: null, photo_url: null };
  for (const field of ['username', 'first_name', 'last_name']) {
    const value = user[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') throw unauthorizedError();
    caller[field] = value;
  }
  // Optional Telegram profile photo URL (present in initData when the user has
  // an avatar). Used by the Mini App header; the frontend accepts https only.
  if (typeof user.photo_url === 'string' && user.photo_url.startsWith('https://') && user.photo_url.length <= 2000) {
    caller.photo_url = user.photo_url;
  }
  return caller;
}

export function isAdmin(userId) {
  return isAdminUserId(userId);
}

function cachedResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return {
    isSubscriber: value.isSubscriber === true,
    reason: typeof value.reason === 'string' ? value.reason : null,
  };
}

function normalizeMemberStatus(member) {
  const raw = member && typeof member === 'object' ? member.status : undefined;
  if (typeof raw !== 'string' || !raw || raw.length > 32) return 'unknown';
  return raw;
}

// Port of app/auth.py check_subscription with the Phase-2 negative cache:
// - success / non-member result cached 300s; failed Telegram checks cached 5s
//   with reason subscription_check_failed;
// - refresh:true forced checks are throttled per user via an atomic cache.add
//   key (2s), and a failed normal check also starts that throttle window so a
//   client cannot exceed one getChatMember call per 2s per user on failures.
export async function checkSubscription(userId, { force = false } = {}) {
  const cacheKey = `${SUBSCRIPTION_CACHE_PREFIX}${userId}`;
  const cached = cachedResult(await cacheGetSafe(cacheKey));
  const nowCached = cached ?? null;

  if (!force && nowCached) return nowCached;

  if (force) {
    const acquired = await cacheAddSafe(
      `${SUBSCRIPTION_FORCE_PREFIX}${userId}`,
      1,
      CONFIG.forceRefreshMinIntervalSeconds,
    );
    if (!acquired) {
      if (nowCached) return nowCached;
      return { isSubscriber: false, reason: SUBSCRIPTION_CHECK_ERROR_REASON };
    }
  }

  try {
    const member = await api.getChatMember({
      chat_id: CONFIG.channelId,
      user_id: userId,
    });
    const statusValue = normalizeMemberStatus(member);
    const isSubscriber = SUBSCRIBED_STATUSES.has(statusValue);
    const reason = isSubscriber ? null : `status=${statusValue}`;
    const result = { isSubscriber, reason };
    await cacheSetSafe(cacheKey, result, CONFIG.subscriptionCacheTtlSeconds);
    return result;
  } catch (error) {
    console.warn(`Subscription check failed for user_id=${userId}: ${describeError(error)}`);
    const result = { isSubscriber: false, reason: SUBSCRIPTION_CHECK_ERROR_REASON };
    await cacheSetSafe(cacheKey, result, CONFIG.subscriptionFailureCacheTtlSeconds);
    // Start the same 2s throttle window on failure (Python parity), unless a
    // forced check already acquired it. cache.add does not overwrite.
    await cacheAddSafe(
      `${SUBSCRIPTION_FORCE_PREFIX}${userId}`,
      1,
      CONFIG.forceRefreshMinIntervalSeconds,
    );
    return result;
  }
}

// Admin-only endpoint gate. Returns the validated caller.
export function requireAdmin(ctx) {
  const caller = callerFromCtx(ctx);
  if (!isAdmin(caller.id)) throw endpointError('Admin only', 403);
  return caller;
}

// Access gate for catalogue endpoints: admins bypass the subscription check
// (and skip the Telegram call); other callers need an active membership.
export async function requireAccess(ctx) {
  const caller = callerFromCtx(ctx);
  if (isAdmin(caller.id)) {
    return {
      caller,
      isAdmin: true,
      isSubscriber: false,
      hasAccess: true,
      subscriptionReason: null,
    };
  }
  const subscription = await checkSubscription(caller.id);
  if (!subscription.isSubscriber) throw endpointError('Subscription required', 403);
  return {
    caller,
    isAdmin: false,
    isSubscriber: true,
    hasAccess: true,
    subscriptionReason: subscription.reason,
  };
}

// getMe computes the subscription state for everyone (also admins, to keep
// is_subscriber truthful); has_access is admin || subscriber.
export async function getMeForCaller(caller, refresh = false) {
  const subscription = await checkSubscription(caller.id, { force: refresh });
  const admin = isAdmin(caller.id);
  const nameParts = [caller.first_name, caller.last_name].filter((part) => part);
  let displayName = nameParts.join(' ').trim();
  if (!displayName && caller.username) displayName = `@${caller.username}`;
  if (!displayName) displayName = `ID ${caller.id}`;
  return {
    user_id: caller.id,
    username: caller.username,
    first_name: caller.first_name,
    last_name: caller.last_name,
    display_name: displayName,
    is_admin: admin,
    is_subscriber: subscription.isSubscriber,
    has_access: admin || subscription.isSubscriber,
    subscription_reason: subscription.reason,
    channel_id: CONFIG.channelId,
    photo_url: caller.photo_url || null,
  };
}

export function parseRefreshFlag(input) {
  return isTruthyFlag(input ? input.refresh : undefined);
}

export { SUBSCRIPTION_CHECK_ERROR_REASON };
