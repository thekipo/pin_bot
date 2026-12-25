// Pure validation rules for the admin channel-post composer (buttons and
// posting limits). No platform/SDK imports: usable in the V8 isolate and in
// Node unit tests.
//
// Buttons are stored as plain objects `{ text, url, style? }` and rendered to
// a Telegram inline keyboard by `buildInlineKeyboard` (one button per row,
// max 5 buttons, style only primary/success/danger). Invalid buttons are
// ignored on build so a corrupted/unvalidated row can never produce a broken
// keyboard. Callers should still validate at input time and show the Russian
// error to the admin.

import { LINK_MAX_LENGTH, POST_TEXT_LIMITS, validateLinkUrl } from './postText.js';

export { POST_TEXT_LIMITS };

export const MAX_BUTTONS = 5;
export const MAX_BUTTON_TEXT_LENGTH = 64;
export const MAX_BUTTON_URL_LENGTH = LINK_MAX_LENGTH;

export const BUTTON_STYLES = Object.freeze(['primary', 'success', 'danger']);
export const BUTTON_STYLE_LABELS = Object.freeze({
  primary: 'Синий',
  success: 'Зелёный',
  danger: 'Красный',
});
export const BUTTON_STYLE_OPTIONS = Object.freeze([
  Object.freeze({ value: 'primary', label: 'Синий' }),
  Object.freeze({ value: 'success', label: 'Зелёный' }),
  Object.freeze({ value: 'danger', label: 'Красный' }),
]);

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

function hasLoneSurrogate(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
      return true;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
}

function fail(error) {
  return { ok: false, value: null, error };
}

// Button title: plain text, 1..64 UTF-16 units, single line, no control
// characters and no angle brackets (Telegram shows button text literally; the
// <> ban avoids HTML being pasted into the composer and rendered elsewhere).
export function validateButtonText(raw) {
  if (typeof raw !== 'string') return fail('Название кнопки должно быть текстом.');
  const text = raw.trim();
  if (!text) return fail('Укажите название кнопки.');
  if (text.length > MAX_BUTTON_TEXT_LENGTH) {
    return fail(
      `Название кнопки слишком длинное: максимум ${MAX_BUTTON_TEXT_LENGTH} символов.`,
    );
  }
  if (hasLoneSurrogate(text)) return fail('Название кнопки содержит некорректные символы.');
  if (CONTROL_RE.test(text)) {
    return fail('Название кнопки не должно содержать переносы строк и управляющие символы.');
  }
  if (text.includes('<') || text.includes('>')) {
    return fail('Название кнопки не может содержать символы < и >.');
  }
  return { ok: true, value: text, error: null };
}

// Button URL: absolute http://, https:// or tg:// link, at most 2000 chars,
// no whitespace/control/forbidden characters; scheme is lowercased.
export function validateButtonUrl(raw) {
  if (typeof raw !== 'string') return fail('Ссылка для кнопки должна быть текстом.');
  const trimmed = raw.trim();
  if (!trimmed) return fail('Укажите ссылку для кнопки.');
  if (trimmed.length > MAX_BUTTON_URL_LENGTH) {
    return fail(
      `Ссылка для кнопки слишком длинная: максимум ${MAX_BUTTON_URL_LENGTH} символов.`,
    );
  }
  const link = validateLinkUrl(trimmed);
  if (!link.ok) {
    if (link.code === 'length') {
      return fail(
        `Ссылка для кнопки слишком длинная: максимум ${MAX_BUTTON_URL_LENGTH} символов.`,
      );
    }
    if (link.code === 'empty') return fail('Укажите ссылку для кнопки.');
    return fail(link.error);
  }
  return { ok: true, value: link.url, error: null };
}

// Normalise a button style; unknown/empty styles become null (default button
// look, no `style` field sent to Telegram).
export function normalizeButtonStyle(style) {
  if (typeof style !== 'string') return null;
  const value = style.trim().toLowerCase();
  return BUTTON_STYLES.includes(value) ? value : null;
}

// Validate one button object `{ text, url, style? }`.
// Returns {ok, value: {text, url, style?}, error}. Unknown style values are
// silently dropped (the button keeps its default look); invalid text/url fail.
export function validateButton(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('Кнопка должна быть объектом с полями text и url.');
  }
  const textResult = validateButtonText(raw.text);
  if (!textResult.ok) return textResult;
  if (raw.url === undefined || raw.url === null) return fail('Укажите ссылку для кнопки.');
  const urlResult = validateButtonUrl(raw.url);
  if (!urlResult.ok) return urlResult;
  const value = { text: textResult.value, url: urlResult.value };
  const style = normalizeButtonStyle(raw.style);
  if (style) value.style = style;
  return { ok: true, value, error: null };
}

// Build a Telegram InlineKeyboardMarkup from stored button objects.
//
// - validates every button and ignores invalid ones;
// - "each button on its own row";
// - caps at MAX_BUTTONS valid buttons (extras ignored);
// - includes `style` only for primary/success/danger, and only when valid.
// Returns {inline_keyboard: [[button], ...]}; empty input/invalid rows result
// in {inline_keyboard: []}. Callers that pass it to the Bot API must check
// `.inline_keyboard.length` first (Telegram rejects an empty keyboard) or use
// `hasValidButtons`/`buildInlineKeyboardOrNull`.
export function buildInlineKeyboard(buttons) {
  const rows = [];
  if (Array.isArray(buttons)) {
    for (const raw of buttons) {
      if (rows.length >= MAX_BUTTONS) break;
      const result = validateButton(raw);
      if (!result.ok) continue;
      rows.push([result.value]);
    }
  }
  return { inline_keyboard: rows };
}

// Convenience for send paths that need `reply_markup` to be undefined when
// there are no valid buttons.
export function buildInlineKeyboardOrNull(buttons) {
  const markup = buildInlineKeyboard(buttons);
  return markup.inline_keyboard.length ? markup : null;
}

export function hasValidButtons(buttons) {
  return buildInlineKeyboard(buttons).inline_keyboard.length > 0;
}
