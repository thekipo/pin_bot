# PinBot → Telegram Serverless: port specification

Authoritative contract for the migration. Read together with:

- `tgcloud/docs/tgcloud-sdk.md` (SDK reference, shipped with the project)
- `../app/main.py`, `../app/db.py`, `../app/schemas.py`, `../app/auth.py`, `../app/bot.py` (source of truth for behaviour)
- `../app/static/app.js` (Mini App behaviour; the adapted copy lives in `public/`)

The Python app stays untouched as a fallback. Everything new lives in `serverless/`.

## 1. Runtime facts (verified on this project's cloud bot)

- JS modules in `tgcloud/` only; no npm packages, no filesystem, no `process.env`.
- Available: `crypto.randomUUID()`, `crypto.getRandomValues()`, `TextEncoder`,
  `TextDecoder`, `Date`, `Uint8Array`, `console`. `setTimeout`/`setInterval` do **not** exist.
- **Not available:** `Buffer`, `URL`, `URLSearchParams`, `atob`, `btoa`, `Blob`,
  `structuredClone`. Implement base64/URL validation by hand (browser side has them).
- Endpoint result envelope is capped at **~2 MiB serialized** (a 2,090,000-char
  string passes, 2,100,000 fails) and the same order of magnitude applies to
  endpoint input. The platform SQLite additionally rejects any **single value
  over 1,048,576 bytes** (verified: a 1,048,576-byte blob is stored, 1,389,855
  bytes fails with `Sqlite string is too long`). That is why
  `CONFIG.maxAssetBytes = 1_000_000`: one asset's `data_url` (~1.33 MB) fits in
  one `getAsset` result with margin, the stored BLOB stays under the SQLite
  limit, and nothing else embeds asset bytes. Do not return arrays of asset
  data URLs.
- Platform validates `initData`; `ctx.initData.user` is the caller. Invalid
  initData is rejected with HTTP 401 before the module runs.
- Bot API is reached with `import { api } from 'sdk'` (no token anywhere).
- `db` calls are all async; no foreign keys; raw SQL rows are not mode-converted
  (timestamps are unix integers, booleans 0/1, json TEXT strings).
- `tgcloud run` executes local code in the cloud against the **real** DB and Bot
  API. Token is already saved in `.tgcloud/credentials` (never print it / commit it).

## 2. Files and ownership

- **Lead:** `tgcloud/schema.js`, `tgcloud/lib/config.js`, `tgcloud/lib/defaults.js`,
  `tgcloud.jsonc`, `public/` scaffolding, `scripts/`, `tests/`, deployment, data import.
- **Backend agent:** everything else under `tgcloud/` — `lib/*.js` (helpers, auth,
  validation, repo, assets), all `endpoints/*.js`, `handlers/message.js`,
  `tasks/cleanup.js`. Do not edit `schema.js`, `lib/config.js`, `lib/defaults.js`,
  `public/`, `scripts/`, `tests/`.
- **Frontend agent:** `public/**` only (adapted copy of `app/static`). Do not edit
  `tgcloud/**`.
- Shared convention: no `.env`, no secrets, no Python at runtime.

## 3. Database schema

Already written in `tgcloud/schema.js` (do not change without telling the lead):

- `categories` — id, title, sortOrder, backgroundImage, bannerImage, description,
  cardStyle (`wide`|`tile`), showProgress (boolean)
- `items` — id, categoryId, title, postUrl, description, imageUrl, tags (JSON
  array), sortOrder
- `favorites` — composite PK (userId, itemId), createdAt
- `item_views` — composite PK (userId, itemId), viewedAt
- `item_click_events` — id, userId, itemId, clickedAt + indexes
- `settings_kv` — key PK, value TEXT (same encoding as Python: bools "1"/"0", null for unset)
- `bot_upload_requests` — token PK, userId, kind, status, assetUrl, fileName,
  errorText, createdAt, completedAt
- `assets` — id TEXT PK (32 lowercase hex), mime, kind (`image`|`font`), size, name,
  data BLOB, createdAt

Timestamps are unix second integers in the DB (`mode: 'timestamp'`). API JSON for
`bot_upload_requests.created_at` / `completed_at` stays in the old
`"YYYY-MM-DD HH:MM:SS"` UTC format (null when unset).

## 4. Auth, roles, errors

`lib/auth.js`:

- `callerFromCtx(ctx)`: read `ctx.initData.user`, validate id is a positive safe
  integer, `username`/`first_name`/`last_name` strings or absent. Missing/invalid →
  `EndpointError` with message `Invalid Telegram auth data` and
  `{ status: 401, code: 'UNAUTHORIZED' }`.
- `isAdmin(userId)` = `CONFIG.adminIds.includes(id)`.
- Subscription: copy Python semantics (`app/auth.py`): `getChatMember` for
  `CONFIG.channelId`; statuses `member|administrator|creator` are subscribed;
  admin bypasses the gate (`hasAccess = isAdmin || isSubscriber`); a failed
  `getChatMember` is logged, never exposed, and cached negatively for 5 s with
  reason `subscription_check_failed`; positive/negative result cached 300 s;
  `getMe({ refresh: true })` forces a Telegram check but is throttled per user
  with an atomic `cache.add('sub-force:<userId>', 1, { ttl: 2 })` — if throttled,
  reuse the cached value, or return `{ isSubscriber: false, reason:
  'subscription_check_failed' }` when no cached value exists. Cache backend:
  `import { cache } from 'sdk'` (keys `sub:<userId>`); cache may vanish, code must
  work with a miss.
- `requireAdmin(ctx)`: `Admin only` (403 semantics; encode `status` in parameters).
- `requireAccess(ctx, refresh?)`: admin or subscriber; otherwise `Subscription required`.
- `getMe` computes the subscription check for everyone (also admins, to preserve
  the `is_subscriber` field); other access-gated endpoints may skip the Telegram
  call when the caller is an admin; admin-only endpoints never need the subscription
  check; `getSettings` needs auth only.
- `getSettings` returns `is_admin`; any authenticated user may read settings
  (locked screen needs them).
- `getAsset` needs auth only (locked screen may show background/custom fonts).

**Errors.** Always throw `new EndpointError(message, parameters)` via a helper, with
`parameters = { status: <desired HTTP-ish status>, code?: string }`; use the exact
old messages so the frontend's `localizeError` keeps working:

- `Subscription required`, `Admin only`, `Item not found`, `Category not found`,
  `Upload request not found`, `Category does not exist`, `Asset not found`,
  `Invalid Telegram auth data`.
- Validation messages: keep `app/schemas.py` strings exactly (`Title must not be
  empty`, `Title must be at most 200 characters`, `Description must be at most
  5000 characters`, `Post URL must not be empty`, `Post URL contains invalid
  characters`, `Post URL must be at most 2000 characters`, `Input should be a
  valid URL`, `Tags must be a list of strings`, `Tags must be strings`, `Each tag
  must be at most 50 characters`, `At most 20 tags are allowed`, `Setting text
  must be at most 5000 characters`, `Value must be at most 200 characters`,
  `File is too large`, `File is empty`, `Only image and font files are allowed`,
  `File content does not match its declared type`, `Unsupported or invalid file
  type`, `Unsupported image format`, `Invalid or corrupted image file`, `Invalid
  or corrupted font file`, `HEIC/HEIF не поддерживается. Сохраните изображение
  как JPG или PNG и попробуйте снова.`).
- Update-null rejections: `"<field> must not be null"` for non-nullable fields.
- New asset URL messages (frontend translations are updated to match):
  `Asset URL must be an https URL or an uploaded asset`, `External asset URLs
  must use https`, `Asset URL contains invalid characters`, `Asset URL must be at
  most 2000 characters`, `Invalid uploaded asset URL`, `Asset URL must be a string`.
- `Upload request not found` and `Asset not found` carry `{ status: 404 }`; the
  frontend relies on 404 for stale bot-upload requests.
- Unexpected exceptions: log with `console.error`, let the platform return its
  generic internal error (never leak internals).

## 5. Assets (the one real functional redesign)

No writable filesystem, no `/static/uploads/`. Uploads live in the `assets` table
and are addressed as `asset://<32 hex id>` (generate with
`crypto.randomUUID().replace(/-/g, '')`).

- DB columns store either an external `https://` URL, `asset://<id>`, or null.
  Validation: `asset://` must match `^asset://[a-f0-9]{32}$`; external URLs must
  be `https://` (≤2000 chars, no control chars or `"'<>`\\`), otherwise the
  messages above. Old `/static/uploads/...` values are not accepted; the current
  DB has none.
- `uploadAsset`: input `{ filename?, content_type?, data_base64 }`; admin only.
  Base64 is standard padded base64 of the raw bytes (no `data:` prefix).
  Enforce `CONFIG.maxAssetBytes` **on the decoded bytes** and also reject absurd
  base64 length before decoding. Sniff magic bytes; validate kind/extension/
  content-type; validate image dimensions/pixels (JPEG/PNG/GIF/WebP/BMP; parse
  headers by hand) and font container headers. Store and return
  `{ url: 'asset://<id>', data_url, mime, kind, size, name }`.
- `getAsset`: input `{ url }` (or `{ id }`), auth only; return
  `{ url, mime, kind, size, name, data_url }` where `data_url =
  'data:<mime>;base64,<base64>'`. Missing/invalid → `Asset not found` / validation.
  Never return more than one asset per call (2 MiB envelope).
- `cleanupAsset`: input `{ asset_url }`, admin only; if it is `asset://` and no
  category, item or setting references it, delete the row; external/null/invalid
  input is ignored except for type validation. Returns `{ ok: true }`.
- Endpoint updates/deletes that replace or remove an asset call the same
  "delete if unused" helper for the old URL (settings: 3 asset fields; category:
  background/banner; item: image; category delete: its own + all its items'
  images). This matches old `_cleanup_asset_if_unused` behaviour; cleanup is
  best-effort and must not fail the write.
- Scheduled cleanup (task `cleanup`): unreferenced assets older than
  `CONFIG.orphanAssetTtlSeconds` are deleted; expired pending bot uploads (>30 min)
  become `failed`/`expired`; bot upload rows older than 24 h are deleted; orphan
  items/favorites/views/clicks (broken ids) are swept.
- Images are **not** re-encoded (no Pillow in V8): no EXIF stripping. Enforce
  magic bytes, dimensions ≤12000, pixels ≤40M, animated frames ≤200 / total
  pixels ≤60M where parseable. GIF/WebP animation is preserved. HEIC/HEIF and
  TIFF are rejected with a friendly message (frontend compresses big images
  client-side before upload).
- Bot uploads: handler downloads bytes with `api.getFileContent(file_id)`
  (≤20 MB API cap), enforces the same `CONFIG.maxAssetBytes` (1 MB)/validation, stores an
  asset, and marks the request completed with `asset_url = asset://<id>` and the
  original `file_name`. The Mini App fetches the preview via `getAsset`.

**Frontend asset contract** (`public/app.js`):

- `assetCache: Map<assetUrl, dataUrl>`; `getAsset` is called lazily/on preload
  only for `asset://` URLs that are about to be displayed. Do **not** embed asset
  bytes in navigation/settings responses.
- `safeAssetUrl(value)` accepts external `https://` URLs and `asset://<32hex>`.
  A separate resolver maps `asset://` through the cache to the data URL for
  `img.src`, CSS background and `FontFace`; raw `data:` URLs from the DB/API are
  not accepted as stored values.
- Upload flow: compress/resize oversized images client-side (target comfortably
  under 1 MB — target ≤ 0.9 MB; skip animation loss where possible), read the file as base64,
  call `uploadAsset`, cache `data_url` under the returned `asset://` URL, return
  `{ url }` to existing code. Fonts > server limit get a friendly error.
- Bot upload completion: after polling sees `completed`, resolve `asset_url` via
  `getAsset`, cache it, then assign the `asset://` URL to the form field.
- Form fields and stored payloads use `asset://...` or `https://...` (short);
  previews resolve through the cache. `getSettings`/`getNavigation` return raw
  URLs, no assets map.
- `validateAssetUrlField`/translations updated for `asset://` and the new messages.
- `cleanupReplacedAsset` calls `cleanupAsset` for `asset://` URLs too.

## 6. Endpoints

All are `export default async function (input, ctx)`; input is a JSON object
(coerce `null`/missing to `{}`). Return shapes are the old JSON bodies exactly
(the platform wraps them in `{ ok: true, result }`). Do not add `{ ok: true }`
wrappers where the old body wasn't already one.

| # | Endpoint | Auth | Input | Result |
|---|----------|------|-------|--------|
| 1 | `getMe` | auth | `{ refresh?: boolean }` | old `/api/me` object incl. `display_name`, `is_admin`, `is_subscriber`, `has_access`, `subscription_reason`, `channel_id`, `photo_url` (new, optional) |
| 2 | `getNavigation` | access | `{}` | `{ categories, favorite_item_ids, viewed_item_ids }` (old shapes; `show_progress` bool, `tags` array) |
| 3 | `listFavorites` | access | `{}` | `{ item_ids }` |
| 4 | `addFavorite` | access | `{ item_id }` | `{ ok: true }`; 404 `Item not found` |
| 5 | `removeFavorite` | access | `{ item_id }` | `{ ok: true }` |
| 6 | `markView` | access | `{ item_id }` | `{ ok: true }`; dedupes click within 5 s; 404 `Item not found` |
| 7 | `getClickStats` | admin | `{ full?: boolean }` | old `/api/stats/clicks` object (`summary_limit: 10`, `is_full`, totals, `top_categories`, `top_items`, `weak_items`) |
| 8 | `getSettings` | auth | `{}` | `{ settings, is_admin }` (defaults merged; bools decoded) |
| 9 | `updateSettings` | admin | partial settings object | `{ ok: true }`; omitted keys preserved, explicit null only allowed for the 3 asset fields; unknown ignored |
| 10 | `createCategory` | admin | title, background_image?, banner_image?, description?, card_style?, show_progress? | `{ id }` |
| 11 | `updateCategory` | admin | `{ id, title, ...partial }` | `{ ok: true }`; 404 `Category not found` |
| 12 | `deleteCategory` | admin | `{ id }` | `{ ok: true }`; also deletes its items and their user rows; 404 |
| 13 | `reorderCategories` | admin | `{ category_ids: number[] }` | `{ ok: true }` |
| 14 | `createItem` | admin | `{ category_id, title, post_url, description?, image_url?, tags? }` | `{ id }`; 400 `Category does not exist` |
| 15 | `updateItem` | admin | `{ id, title, post_url, ...partial }` | `{ ok: true }`; 404 `Item not found` |
| 16 | `deleteItem` | admin | `{ id }` | `{ ok: true }`; deletes favorites/views/clicks; 404 |
| 17 | `reorderItems` | admin | `{ category_id, item_ids: number[] }` | `{ ok: true }` |
| 18 | `uploadAsset` | admin | `{ filename?, content_type?, data_base64 }` | `{ url, data_url, mime, kind, size, name }` |
| 19 | `getAsset` | auth | `{ url }` | `{ url, mime, kind, size, name, data_url }` |
| 20 | `cleanupAsset` | admin | `{ asset_url }` | `{ ok: true }` |
| 21 | `createBotUpload` | admin | `{}` | `{ token, deep_link, bot_username }` (one pending per user; older pending → failed `superseded`) |
| 22 | `getBotUpload` | admin | `{ token }` | row `{ token, user_id, kind, status, asset_url, file_name, error_text, created_at, completed_at }`; owned by caller; 404 `Upload request not found` with `{status:404}` |
| 23 | `importLegacy` | admin | legacy data JSON + `confirm: 'replace'` | counts; see §9 |
| 24 | `exportData` | admin | `{}` | backup object; see §9 |

Endpoint-specific notes:

- **`getMe`**: `display_name` = `"first last"` trimmed, else `@username`, else
  `ID <id>`. `has_access = is_admin || is_subscriber`. The serverless build also
  returns `photo_url`: `ctx.initData.user.photo_url` when it is an `https://`
  URL (≤ 2000 chars), otherwise `null`. The Mini App uses it for the header
  avatar and falls back to the name initial; it also reads
  `Telegram.WebApp.initDataUnsafe.user.photo_url` directly as a fallback.
- **Partial updates** (`updateCategory`, `updateItem`, `updateSettings`) use
  own-property presence, not truthiness: `{}` keeps the old value; explicit
  `null` clears asset fields; explicit `null` for non-nullable fields throws
  `"<field> must not be null"`. `title`/`post_url` remain required for
  updateCategory/updateItem (as in Python).
- **Category update** value set constraints: `card_style ∈ {wide, tile}`;
  `show_progress` boolean. **Item tags**: validate as in `schemas.py` then
  normalize (trim, drop empty, drop case-insensitive duplicates, keep first).
  `post_url` must be an absolute http(s) URL (no control chars, ≤2000);
  malformed → `Input should be a valid URL`.
- **Delete category**: old code relied on FKs for favorites/views/clicks; the
  new runtime has none, so delete those child rows for all items of the category
  explicitly (in addition to items).
- **`getClickStats`**: port the SQL from `app/db.py` verbatim (CTE etc.); summary
  mode limits categories to 10 and top/weak items to 10, full mode returns all;
  drop `sort_order` from item rows; `summary_limit: 10`.
- **`markView`**: click logging dedupe uses `clicked_at > now - 5s`; then upsert
  the view (`viewed_at = now`). Unknown item → 404 before writing.
- **`createBotUpload`**: token = 32 hex chars (`crypto.randomUUID().replace(/-/g,'')`),
  `deep_link = https://t.me/<username>?start=upload_<token>`; bot username from
  `api.getMe()` (cache in `cache` for 1 h), fallback `CONFIG.botUsername`;
  if neither → error `Bot username is not available`.
- **`getBotUpload`**: expire pending requests older than 30 min (`failed`/`expired`)
  before reading; caller must be owner; admin only.
- **`reorder*`**: update each given id's `sort_order` to its array index; no
  membership validation (same as Python); ignore duplicates gracefully.
- **`getNavigation`**: categories ordered `sort_order, id`; items ordered
  `category_id, sort_order, id`; favorite ids ordered `created_at DESC`; viewed
  ids ordered `viewed_at DESC`. All ids/ints; `show_progress` boolean; `tags`
  array.
- The old `GET /api/settings` and `GET /api/me` are read endpoints; the Mini App
  calls every endpoint through `Serverless.call` (all POST).

## 7. Bot handler and task

`tgcloud/handlers/message.js` (the only update type used; platform manages webhook):

- `/start` (optionally `/start@botname`) with no payload: reply
  `Открой Mini App для навигации по закрепам.` and inline keyboard
  `[[{ text: 'Открыть навигацию', web_app: { url: CONFIG.webappUrl } }]]`.
- `/start upload_<token>`: only admins; look up the request (expire stale first);
  must exist and belong to sender, otherwise reply `Запрос на загрузку не найден
  или принадлежит другому администратору.` with the back button; if completed
  with asset_url → `Этот файл уже загружен. Вернитесь в Mini App и выберите
  результат.`; if not pending → `Запрос на загрузку больше не активен. Создайте
  новый запрос в Mini App.`; else ask `Отправьте сюда одну фотографию. Бот
  сохранит ее и вы сможете подставить URL обратно в Mini App.`. Back button:
  `[[{ text: 'Вернуться в Mini App', web_app: { url: CONFIG.webappUrl } }]]`.
- Photo messages: if no pending request for the sender → ignore (return). If not
  admin → mark failed `Недостаточно прав для загрузки файла.` and reply. Else take
  the largest photo, download via `api.getFileContent`, validate/store, mark
  completed with `asset://<id>` and file name `telegram-photo.jpg`, reply
  `Фото сохранено. Вернитесь в Mini App, URL подтянется автоматически.`.
  Validation errors → mark failed with the safe message, reply `Не удалось
  обработать фото: <message>`; unexpected errors → log, mark failed `Не удалось
  обработать фото.`, reply `Не удалось обработать фото. Попробуйте JPG или PNG.`.
- Document messages: same pending/admin logic; require `document.mime_type`
  starting with `image/`, else reply `Нужен именно файл изображения.`; download,
  validate, store, mark completed, reply `Изображение сохранено. Вернитесь в
  Mini App, URL подтянется автоматически.`; validation errors → `Не удалось
  обработать файл: <message>`; unexpected → `Не удалось обработать файл.
  Попробуйте JPG или PNG.`.
- Other messages: ignore. Keep replies/markups identical to `app/bot.py`.
- `from_user.id` is `message.from.id`; `message.chat.id` is the reply target.

`tgcloud/tasks/cleanup.js` (schedule `*/30 * * * *` UTC in `tgcloud.jsonc`):
expire stale pending uploads; delete upload rows older than 24 h; sweep orphan
items/favorites/views/clicks; delete unreferenced assets older than 24 h. Log a
short summary with `console.log`; do not throw for individual cleanup failures.
Must be idempotent and cheap.

## 8. Frontend adaptation (`public/`)

Start from the copy of `app/static` already in `public/`. Keep the design and DOM
code intact; change the transport/auth/asset layer:

1. Paths: `/static/...` → `/...` in `index.html`, `styles.css`, `app.js`
   (fonts, vendor, styles, app.js). Bump `?v=` query strings.
2. Replace the REST `api(path, opts)` implementation with a thin compatibility
   shim over `window.Telegram.WebApp.Serverless.call` (all calls POST, JSON,
   initData handled by the SDK). Keep the old path/method call sites working via
   this mapping: `/api/me`→`getMe` (`refresh=1`→`{refresh:true}`),
   `/api/navigation`→`getNavigation`, `/api/settings` GET→`getSettings`,
   PUT→`updateSettings`, `/api/favorites` GET→`listFavorites`,
   POST/DELETE `/api/favorites/{id}`→`addFavorite`/`removeFavorite({item_id})`,
   POST `/api/views/{id}`→`markView({item_id})`,
   GET `/api/stats/clicks`→`getClickStats({full})`,
   `/api/categories` POST→`createCategory`, PUT/DELETE `/api/categories/{id}`
   →`updateCategory`/`deleteCategory({id, ...})`,
   `/api/items` similarly, `/api/reorder/categories`→`reorderCategories`,
   `/api/reorder/items`→`reorderItems`,
   `/api/bot-uploads`→`createBotUpload`, `/api/bot-uploads/{token}`→`getBotUpload`,
   `/api/uploads/cleanup`→`cleanupAsset`.
   Errors: `err.type === 'UNAUTHORIZED'` or `err.status === 401` → existing
   session-expired flow; otherwise detail = `err.message`, status =
   `err.parameters?.status ?? err.status ?? 0` (this is how 404 for stale bot
   uploads survives); run through `localizeError`, throw `ApiError`.
   Add translations for the new asset messages, `Asset not found`,
   `Category does not exist`, `Bot username is not available`, network errors.
   The `api()` shim must preserve `keepalive`-like fire-and-forget for `markView`
   (replace the direct `fetch` at the view-mark call site with the shim).
3. Replace `uploadFile` with: optional client-side image compression/resizing
   (canvas → JPEG/WebP, target under ~1.2 MB; keep GIF unless too large; fonts
   capped by server limit), `FileReader` base64, `Serverless.call('uploadAsset')`,
   cache `data_url`, return `{url}`; `uploadImageFile`/`uploadAssetFile` keep
   their names. Friendly error for oversize fonts.
4. Assets: add `assetCache` and `getAsset`-based resolution.
   `safeAssetUrl` accepts `https://` and `asset://<32hex>`; add a resolver used by
   every render site (category/item images, background, custom fonts, previews)
   that turns `asset://` into the cached `data:` URL (or null if absent).
   Preload the assets that the next render needs before rendering (settings:
   background + fonts; navigation: all category/item image URLs for now, with
   concurrency ≤4 and dedupe; re-render after preload). Form field values stay
   `asset://...`; uploads/ bot completions populate the cache before assigning.
   `cleanupReplacedAsset` handles `asset://` via `cleanupAsset`.
   `assignUploadedAsset` stores the raw `asset://` URL in the input, not the data
   URL. Bot upload completion resolves via `getAsset` before assigning.
   `validateAssetUrlField` accepts `asset://`; raw `data:` is not a valid stored
   value.
5. CSP/headers are configured in `tgcloud.jsonc`; the app must not need inline
   scripts/handlers. Keep `telegram-web-app.js` from `https://telegram.org`.
   The app is only functional when opened from Telegram (initData); show the
   existing "open from Telegram" hint otherwise. Dev-mode headerless access is gone.
6. Do not reintroduce `innerHTML`, inline handlers, or unvalidated URLs.

## 9. Data migration and backup

`scripts/export_legacy.py` reads `../pinbot.db` read-only and writes
`seed/legacy-data.json`:

```json
{
  "exported_at": "ISO-8601",
  "categories": [{ "id": 1, "title": "...", "sort_order": 1, "background_image": "...", "banner_image": "...", "description": "", "card_style": "tile", "show_progress": true }],
  "items": [{ "id": 4, "category_id": 1, "title": "...", "post_url": "...", "description": "", "image_url": "...", "tags": [], "sort_order": 0 }],
  "favorites": [{ "user_id": 1, "item_id": 5, "created_at": 1772713472 }],
  "item_views": [{ "user_id": 1, "item_id": 5, "viewed_at": 1772770207 }],
  "item_click_events": [{ "id": 1, "user_id": 1, "item_id": 6, "clicked_at": 1772713555 }],
  "settings": { "app_title": "Добро пожаловать", "...": "all DEFAULT_APP_SETTINGS keys, legacy values where present, bools as booleans" }
}
```

`importLegacy` (admin only; require `confirm === 'replace'`): in one call, delete
all rows from `assets`, `bot_upload_requests`, `favorites`, `item_views`,
`item_click_events`, `items`, `categories`, `settings_kv`; insert rows preserving
category/item/click ids and timestamps; write all default settings merged with
`input.settings` (encode bools "1"/"0", null for unset asset fields); return
`{ ok: true, categories: n, items: n, favorites: n, views: n, clicks: n, settings: n }`.
Validate shapes defensively; it is an admin one-off but should not corrupt data.
Invoke with `npx tgcloud run endpoints/importLegacy "$(cat seed/legacy-data.json)" --ctx '{ initData: { user: { id: 502176948 } } }'`.

`exportData` (admin only) returns the same shape (without asset bytes; include
`asset_urls` referenced and `assets` metadata `{id,mime,kind,size,name}` so a
backup can be completed with `getAsset` per asset). Used as a backup tool.
**Known limitation (verified by audit):** `importLegacy` deletes `assets` and
ignores `asset_urls`/`assets` in its payload, so `exportData`→`importLegacy` is
lossless for content/settings but leaves any `asset://` references dangling;
asset bytes must be backed up separately with `getAsset` and re-uploaded/remapped
via `uploadAsset` + update endpoints. Current seed has 0 assets.

## 10. Deployment / verification workflow (lead)

```
cd serverless
npx tgcloud status
npx tgcloud push                       # modules + static + schedules; wires webhook
npx tgcloud migrate --yes              # first deploy: apply schema (safe, additive)
npx tgcloud run endpoints/getMe '{}' --ctx '{ initData: { user: { id: 502176948 } } }'
npx tgcloud webhook                    # should be in sync
```

- The live Mini App URL is `https://app7681611405.tgcloud.ai/` (verify on push).
- The serverless bot is `@OnlyDostup_bot` (id 7681611405); its Bot API token is
  in `serverless/.tgcloud/test-bot-token` (gitignored), **not** the production
  bot token from `../.env`. Sign test initData with `scripts/initdata.py`.
- **HTTPS auth caveat (verified 2026-12-22):** the platform rejects synthetic
  `Authorization: TMA <base64(initData)>` with `401 Unauthorized` even when the
  HMAC is valid for the serverless bot token (the same signer is accepted by the
  Python validator with the production token). Real Telegram-issued initData
  could not be obtained in this environment, so HTTPS endpoint auth remains to
  be confirmed with a real client launch. Automated E2E therefore uses cloud
  `/run` (same API as `tgcloud run`, auth bypassed, real code + DB):
  `.venv/bin/python serverless/tests/e2e_api.py` (rate limited; the harness
  retries on `RATE_LIMITED`). Live browser checks proxy `/api/*` to `/run`
  while still exercising the real deployed static + `telegram-web-app.js` + CSP.
  Final check: open the Mini App from Telegram as `@OnlyDostup_bot`.
- Existing test data: 3 categories, 3 items, 1 favorite, 2 views, 3 clicks, user id 1;
  admin id 502176948; channel `@Voronin_PR`.
- Do not print or commit `.tgcloud/credentials`; `serverless/.gitignore` covers it.
