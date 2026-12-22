// Small, dependency-free helpers shared across the serverless modules.

export const ASSET_ID_RE = /^[a-f0-9]{32}$/;
export const ASSET_URL_RE = /^asset:\/\/[a-f0-9]{32}$/;
export const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
// Characters rejected in asset URLs (same set as app/schemas.py), plus the
// backtick/backslash/quote characters that break HTML/CSS embedding.
export const FORBIDDEN_URL_CHARS_RE = /["'<>`\\]/;

export function hasOwn(value, key) {
  return value !== null && value !== undefined && Object.prototype.hasOwnProperty.call(value, key);
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Endpoints coerce missing/null/non-object input to {} so every handler can
// treat input as a plain object.
export function coerceInput(input) {
  return isPlainObject(input) ? input : {};
}

export function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

export function toSeconds(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value);
  return null;
}

export function formatUtcDateTime(value) {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(Number(value) * 1000);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
  );
}

export function nowIso() {
  return new Date().toISOString();
}

// Mirrors Python pathlib's suffix for a plain filename: ".png", ".woff2", ...
export function getExtension(filename) {
  if (typeof filename !== 'string') return '';
  const slash = filename.lastIndexOf('/');
  const base = slash >= 0 ? filename.slice(slash + 1) : filename;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot).toLowerCase();
}

// Python app/db.py _coerce_bool semantics, used for legacy DB strings and
// import/export round-trips.
export function coerceBool(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Boolean(value);
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on', 'y', 't'].includes(normalized)) return true;
    if (['0', 'false', 'no', 'off', 'n', 'f', ''].includes(normalized)) return false;
    return Boolean(normalized);
  }
  return Boolean(value);
}

// Query/input flags like `refresh` / `full`: only explicit true-ish values.
export function isTruthyFlag(value) {
  if (value === true) return true;
  if (value === 1) return true;
  if (typeof value === 'string') {
    return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
  }
  return false;
}

// Loose integer parsing matching Pydantic's lax int coercion for ids: safe
// integer numbers or decimal numeric strings. Returns null when invalid.
export function toIntValue(value) {
  if (typeof value === 'boolean' || value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^[+-]?\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

export function chunkArray(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}
