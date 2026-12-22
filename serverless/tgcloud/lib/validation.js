// Input validation and normalisation, ported from app/schemas.py plus the
// asset:// URL model of the serverless build. All helpers throw EndpointError
// with the exact legacy messages (status 422) so the Mini App's localizeError
// table keeps working.

import { CONFIG } from './config.js';
import {
  BOOL_FALSE_VALUES,
  BOOL_TRUE_VALUES,
  SETTINGS_ASSET_FIELDS,
  SETTINGS_BOOL_FIELDS,
  SETTINGS_CHOICE_FIELDS,
  SETTINGS_TEXT_FIELDS,
} from './defaults.js';
import { failValidation } from './errors.js';
import {
  ASSET_URL_RE,
  CONTROL_CHAR_RE,
  FORBIDDEN_URL_CHARS_RE,
  hasOwn,
  isPlainObject,
  toIntValue,
} from './util.js';

const URL_SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):/;
// Characters that can never appear in an absolute http(s) URL we store.
const URL_BAD_CHARS_RE = /["'<>`\\{}|^]/;

function hasControlChars(text) {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) < 0x20) return true;
  }
  return false;
}

// Hand-rolled absolute http/https URL check (no URL/URLSearchParams in V8).
// Returns { scheme, normalized } or null for malformed/wrong-scheme values.
export function parseAbsoluteHttpUrl(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  if (CONTROL_CHAR_RE.test(raw) || /\s/.test(raw) || URL_BAD_CHARS_RE.test(raw)) return null;
  const match = URL_SCHEME_RE.exec(raw);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return null;
  const rest = raw.slice(match[0].length);
  if (!rest.startsWith('//')) return null;
  const afterSlashes = rest.slice(2);
  let authorityEnd = afterSlashes.length;
  for (const delimiter of ['/', '?', '#']) {
    const index = afterSlashes.indexOf(delimiter);
    if (index !== -1 && index < authorityEnd) authorityEnd = index;
  }
  const authority = afterSlashes.slice(0, authorityEnd);
  if (!authority) return null;

  const atIndex = authority.lastIndexOf('@');
  const hostPort = atIndex >= 0 ? authority.slice(atIndex + 1) : authority;
  if (!hostPort) return null;

  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']');
    if (close <= 1) return null;
    const remainder = hostPort.slice(close + 1);
    if (remainder) {
      if (!/^:\d{1,5}$/.test(remainder)) return null;
      const port = Number(remainder.slice(1));
      if (port < 1 || port > 65535) return null;
    }
  } else {
    const colon = hostPort.lastIndexOf(':');
    if (colon >= 0) {
      if (hostPort.indexOf(':') !== colon) return null;
      const portText = hostPort.slice(colon + 1);
      if (!/^\d{1,5}$/.test(portText)) return null;
      const port = Number(portText);
      if (port < 1 || port > 65535) return null;
      const host = hostPort.slice(0, colon);
      if (!host || !/^[^\s/?#@:\[\]\\"'<>`{}|^]+$/.test(host)) return null;
    } else if (!/^[^\s/?#@:\[\]\\"'<>`{}|^]+$/.test(hostPort)) {
      return null;
    }
  }

  return { scheme, normalized: scheme + ':' + raw.slice(match[0].length) };
}

// New asset URL model: asset://<32 lowercase hex> or an external https URL.
// Optional asset fields treat null/undefined/blank as "clear".
export function validateAssetUrl(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') failValidation('Asset URL must be a string');
  const raw = value.trim();
  if (!raw) return null;
  if (raw.length > CONFIG.maxUrlLength) {
    failValidation(`Asset URL must be at most ${CONFIG.maxUrlLength} characters`);
  }
  if (hasControlChars(raw) || FORBIDDEN_URL_CHARS_RE.test(raw)) {
    failValidation('Asset URL contains invalid characters');
  }
  if (raw.startsWith('asset://')) {
    if (!ASSET_URL_RE.test(raw)) failValidation('Invalid uploaded asset URL');
    return raw;
  }
  const parsed = parseAbsoluteHttpUrl(raw);
  if (!parsed) failValidation('Asset URL must be an https URL or an uploaded asset');
  if (parsed.scheme !== 'https') failValidation('External asset URLs must use https');
  return parsed.normalized;
}

export function cleanTitle(value) {
  if (typeof value !== 'string') failValidation('Title must be a string');
  const cleaned = value.trim();
  if (!cleaned) failValidation('Title must not be empty');
  if (cleaned.length > CONFIG.maxTitleLength) {
    failValidation(`Title must be at most ${CONFIG.maxTitleLength} characters`);
  }
  return cleaned;
}

export function cleanDescription(value) {
  if (typeof value !== 'string') failValidation('Description must be a string');
  const cleaned = value.trim();
  if (cleaned.length > CONFIG.maxDescriptionLength) {
    failValidation(`Description must be at most ${CONFIG.maxDescriptionLength} characters`);
  }
  return cleaned;
}

export function cleanSettingsText(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') failValidation('Setting text must be a string');
  const cleaned = value.trim();
  if (cleaned.length > CONFIG.maxSettingsTextLength) {
    failValidation(`Setting text must be at most ${CONFIG.maxSettingsTextLength} characters`);
  }
  return cleaned;
}

export function cleanShortText(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') failValidation('Value must be a string');
  const cleaned = value.trim();
  if (cleaned.length > CONFIG.maxFontChoiceLength) {
    failValidation(`Value must be at most ${CONFIG.maxFontChoiceLength} characters`);
  }
  return cleaned;
}

export function cleanPostUrl(value) {
  if (value === undefined) failValidation('Field required');
  const raw = typeof value === 'string' ? value : String(value);
  const cleaned = raw.trim();
  if (!cleaned) failValidation('Post URL must not be empty');
  if (cleaned.length > CONFIG.maxUrlLength) {
    failValidation(`Post URL must be at most ${CONFIG.maxUrlLength} characters`);
  }
  if (hasControlChars(cleaned)) failValidation('Post URL contains invalid characters');
  const parsed = parseAbsoluteHttpUrl(cleaned);
  if (!parsed) failValidation('Input should be a valid URL');
  return parsed.normalized;
}

export function cleanTags(value) {
  if (!Array.isArray(value)) failValidation('Tags must be a list of strings');
  const cleaned = [];
  for (const tag of value) {
    if (typeof tag !== 'string') failValidation('Tags must be strings');
    const trimmed = tag.trim();
    if (!trimmed) continue;
    if (trimmed.length > CONFIG.maxTagLength) {
      failValidation(`Each tag must be at most ${CONFIG.maxTagLength} characters`);
    }
    cleaned.push(trimmed);
  }
  if (cleaned.length > CONFIG.maxTagCount) {
    failValidation(`At most ${CONFIG.maxTagCount} tags are allowed`);
  }
  return cleaned;
}

// Trim, drop empty, drop case-insensitive duplicates (first spelling wins).
export function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const result = [];
  for (const tag of tags) {
    const value = String(tag).trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

export function normalizeTagsForRead(value) {
  let parsed = value;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.map((tag) => String(tag).trim()).filter(Boolean);
}

export function cleanCardStyle(value) {
  if (value === 'wide' || value === 'tile') return value;
  failValidation("Input should be 'wide' or 'tile'");
}

// Pydantic-like boolean coercion for create/update fields.
export function parseBooleanField(value) {
  if (typeof value === 'boolean') return value;
  if (value === 0) return false;
  if (value === 1) return true;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (BOOL_TRUE_VALUES.has(normalized)) return true;
    if (BOOL_FALSE_VALUES.has(normalized)) return false;
  }
  return null;
}

function cleanBooleanOrFail(value, nullMessage) {
  if (value === null || value === undefined) {
    if (nullMessage) failValidation(nullMessage);
    failValidation('Input should be a valid boolean');
  }
  const parsed = parseBooleanField(value);
  if (parsed === null) failValidation('Input should be a valid boolean');
  return parsed;
}

export function parseIdValue(value) {
  const parsed = toIntValue(value);
  if (parsed === null) failValidation('Input should be a valid integer');
  return parsed;
}

export function requireIntField(input, key) {
  if (!hasOwn(input, key) || input[key] === undefined) failValidation('Field required');
  return parseIdValue(input[key]);
}

export function requireIdList(input, key) {
  if (!hasOwn(input, key) || input[key] === undefined) failValidation('Field required');
  const value = input[key];
  if (!Array.isArray(value)) failValidation('Input should be a valid list');
  return value.map((entry) => parseIdValue(entry));
}

export function parseItemIdInput(input) {
  return requireIntField(input, 'item_id');
}

export function parseIdInput(input) {
  return requireIntField(input, 'id');
}

export function parseReorderCategories(input) {
  return requireIdList(input, 'category_ids');
}

export function parseReorderItems(input) {
  return {
    category_id: requireIntField(input, 'category_id'),
    item_ids: requireIdList(input, 'item_ids'),
  };
}

export function parseCategoryCreate(input) {
  if (!hasOwn(input, 'title') || input.title === undefined) failValidation('Field required');
  const title = cleanTitle(input.title);
  const background_image = hasOwn(input, 'background_image')
    ? validateAssetUrl(input.background_image)
    : null;
  const banner_image = hasOwn(input, 'banner_image') ? validateAssetUrl(input.banner_image) : null;
  const description = hasOwn(input, 'description') ? cleanDescription(input.description) : '';
  const card_style = hasOwn(input, 'card_style') ? cleanCardStyle(input.card_style) : 'wide';
  const show_progress = hasOwn(input, 'show_progress')
    ? cleanBooleanOrFail(input.show_progress, null)
    : true;
  return { title, background_image, banner_image, description, card_style, show_progress };
}

export function parseCategoryUpdate(input) {
  const id = requireIntField(input, 'id');
  if (!hasOwn(input, 'title') || input.title === undefined) failValidation('Field required');
  const fields = { title: cleanTitle(input.title) };
  if (hasOwn(input, 'background_image')) {
    fields.background_image = validateAssetUrl(input.background_image);
  }
  if (hasOwn(input, 'banner_image')) {
    fields.banner_image = validateAssetUrl(input.banner_image);
  }
  if (hasOwn(input, 'description')) {
    if (input.description === null || input.description === undefined) {
      failValidation('description must not be null');
    }
    fields.description = cleanDescription(input.description);
  }
  if (hasOwn(input, 'card_style')) {
    if (input.card_style === null || input.card_style === undefined) {
      failValidation('card_style must not be null');
    }
    fields.card_style = cleanCardStyle(input.card_style);
  }
  if (hasOwn(input, 'show_progress')) {
    fields.show_progress = cleanBooleanOrFail(input.show_progress, 'show_progress must not be null');
  }
  return { id, fields };
}

export function parseItemCreate(input) {
  const category_id = requireIntField(input, 'category_id');
  if (!hasOwn(input, 'title') || input.title === undefined) failValidation('Field required');
  const title = cleanTitle(input.title);
  const post_url = cleanPostUrl(hasOwn(input, 'post_url') ? input.post_url : undefined);
  const description = hasOwn(input, 'description') ? cleanDescription(input.description) : '';
  const image_url = hasOwn(input, 'image_url') ? validateAssetUrl(input.image_url) : null;
  const rawTags = hasOwn(input, 'tags') ? input.tags : [];
  const tags = normalizeTags(cleanTags(rawTags));
  return { category_id, title, post_url, description, image_url, tags };
}

export function parseItemUpdate(input) {
  const id = requireIntField(input, 'id');
  if (!hasOwn(input, 'title') || input.title === undefined) failValidation('Field required');
  const fields = { title: cleanTitle(input.title) };
  fields.post_url = cleanPostUrl(hasOwn(input, 'post_url') ? input.post_url : undefined);
  if (hasOwn(input, 'description')) {
    if (input.description === null || input.description === undefined) {
      failValidation('description must not be null');
    }
    fields.description = cleanDescription(input.description);
  }
  if (hasOwn(input, 'image_url')) {
    fields.image_url = validateAssetUrl(input.image_url);
  }
  if (hasOwn(input, 'tags')) {
    if (input.tags === null || input.tags === undefined) {
      failValidation('tags must not be null');
    }
    fields.tags = normalizeTags(cleanTags(input.tags));
  }
  return { id, fields };
}

// AppSettingsUpdate: unknown keys are ignored, omitted keys are preserved,
// explicit null is only allowed for the three asset URL fields (and clears
// them), blank asset URLs also clear (legacy semantics).
export function parseSettingsUpdate(input) {
  const updated = {};
  for (const key of SETTINGS_TEXT_FIELDS) {
    if (!hasOwn(input, key)) continue;
    if (input[key] === null || input[key] === undefined) failValidation(`${key} must not be null`);
    updated[key] = cleanSettingsText(input[key]);
  }
  for (const key of SETTINGS_CHOICE_FIELDS) {
    if (!hasOwn(input, key)) continue;
    if (input[key] === null || input[key] === undefined) failValidation(`${key} must not be null`);
    updated[key] = cleanShortText(input[key]);
  }
  for (const key of SETTINGS_BOOL_FIELDS) {
    if (!hasOwn(input, key)) continue;
    updated[key] = cleanBooleanOrFail(input[key], `${key} must not be null`);
  }
  for (const key of SETTINGS_ASSET_FIELDS) {
    if (!hasOwn(input, key)) continue;
    updated[key] = validateAssetUrl(input[key]);
  }
  return updated;
}

// cleanupAsset: lenient by design. Missing/null/blank/non-asset strings are
// ignored (no-op); only a non-string, non-null type is a validation error.
// Returns the asset:// URL to try deleting, or null for a no-op.
export function parseCleanupAssetInput(input) {
  if (!hasOwn(input, 'asset_url') || input.asset_url === undefined) {
    failValidation('Field required');
  }
  const value = input.asset_url;
  if (value === null) return null;
  if (typeof value !== 'string') failValidation('Asset URL must be a string');
  const trimmed = value.trim();
  if (!trimmed) return null;
  return ASSET_URL_RE.test(trimmed) ? trimmed : null;
}

export function isPlainPayload(input) {
  return isPlainObject(input);
}
