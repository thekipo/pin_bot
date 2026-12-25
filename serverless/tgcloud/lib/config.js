// Static configuration for the serverless build.
//
// The platform manages the bot token (it is never available to modules and is
// not needed here). Everything below is deployment-specific configuration that
// used to live in .env. Values are not secrets.
export const CONFIG = {
  // Telegram user ids allowed to manage content (formerly ADMIN_IDS).
  adminIds: [502176948],

  // Channel whose members get access to the catalogue (formerly CHANNEL_ID).
  // Public username or numeric chat id (e.g. -1001234567890).
  channelId: '@Voronin_PR',

  // Public URL of the Mini App hosted by Telegram Serverless. `tgcloud push`
  // prints the exact address; used by the bot's "open Mini App" buttons.
  webappUrl: 'https://app7681611405.tgcloud.ai/',

  // Optional fallback if Bot API getMe() is unavailable.
  botUsername: '',

  // Subscription check caching (same policy as the Python app).
  subscriptionCacheTtlSeconds: 300,
  subscriptionFailureCacheTtlSeconds: 5,
  forceRefreshMinIntervalSeconds: 2,

  // Upload limits. The Serverless endpoint result envelope is capped at about
  // 2 MiB serialized, so one stored asset must stay comfortably below that
  // after base64 expansion (4/3 + JSON overhead). The platform SQLite also
  // rejects any single value over 1,048,576 bytes (verified: a 1,048,576-byte
  // blob is stored, 1,389,855 bytes fails with "Sqlite string is too long"),
  // so 1,000,000 raw bytes is the safe ceiling for one asset.
  maxAssetBytes: 1_000_000,
  maxImagePixels: 40_000_000,
  maxImageDimension: 12_000,
  maxAnimationFrames: 200,
  maxAnimationTotalPixels: 60_000_000,

  // Content validation limits (formerly app/schemas.py).
  maxTitleLength: 200,
  maxDescriptionLength: 5000,
  maxSettingsTextLength: 5000,
  maxFontChoiceLength: 200,
  maxTagCount: 20,
  maxTagLength: 50,
  maxUrlLength: 2000,

  // Bot upload requests.
  botUploadPendingMaxAgeSeconds: 30 * 60,
  botUploadRetentionSeconds: 24 * 3600,

  // Click dedupe and orphan asset retention.
  clickDedupeWindowSeconds: 5,
  orphanAssetTtlSeconds: 24 * 3600,

  // Admin-only channel posting (bot composer). Text/button limits mirror the
  // Bot API; the timezone offset is only a fallback for /post started outside
  // the Mini App (the Mini App sends the device offset in the deep link).
  postingDefaultTzOffsetMinutes: 180,
  postingMinScheduleLeadSeconds: 60,
  postingMaxScheduleDays: 365,
  postingMaxButtons: 5,
  postingButtonTextMaxLength: 64,
  postingButtonUrlMaxLength: 2000,
  postingTextMaxLength: 4096,
  postingCaptionMaxLength: 1024,
  postingDraftTtlSeconds: 24 * 3600,
  postingFailedTtlSeconds: 30 * 24 * 3600,
  postingPublishingStaleSeconds: 5 * 60,
};

export function isAdminUserId(userId) {
  return CONFIG.adminIds.includes(Number(userId));
}
