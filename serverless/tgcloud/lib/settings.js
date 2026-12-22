// settings_kv encoding/decoding and CRUD, matching app/db.py semantics:
// booleans are stored as "1"/"0", unset asset fields as SQL NULL, and every
// read merges DEFAULT_APP_SETTINGS with the stored values.

import { db } from 'sdk';
import { sql } from 'sdk/db';
import { settingsKv } from '../schema.js';
import { BOOL_SETTING_KEYS, DEFAULT_APP_SETTINGS } from './defaults.js';
import { coerceBool, hasOwn } from './util.js';

export function encodeSettingValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? '1' : '0';
  return String(value);
}

export function decodeSettingValue(key, raw) {
  if (raw === null || raw === undefined) {
    const fallback = DEFAULT_APP_SETTINGS[key];
    return fallback === undefined ? null : fallback;
  }
  if (BOOL_SETTING_KEYS.has(key)) return coerceBool(raw);
  return raw;
}

export async function getAppSettings() {
  const rows = await db.select().from(settingsKv).all();
  const stored = new Map();
  for (const row of rows) stored.set(row.key, row.value);
  const result = {};
  for (const key of Object.keys(DEFAULT_APP_SETTINGS)) {
    if (!stored.has(key)) {
      result[key] = DEFAULT_APP_SETTINGS[key];
    } else {
      result[key] = decodeSettingValue(key, stored.get(key));
    }
  }
  return result;
}

// Writes every known key present in `settings` (callers pass the merged view,
// so this also backfills missing default rows like the Python updater did).
export async function saveAppSettings(settings) {
  for (const key of Object.keys(DEFAULT_APP_SETTINGS)) {
    if (!hasOwn(settings, key)) continue;
    const encoded = encodeSettingValue(settings[key]);
    await db.run(sql`
      INSERT INTO settings_kv (key, value) VALUES (${key}, ${encoded})
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
  }
}
