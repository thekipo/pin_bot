// Pure text/HTML conversion for admin channel posts.
//
// These helpers have no platform/SDK imports so the exact same code runs in
// the V8 isolate (handlers, tasks, endpoints) and in plain Node unit tests.
//
// Two inputs are accepted:
//   1. Telegram message text + `entities` (what the admin's message looks like
//      when they format it in the Telegram client, incl. premium emoji).
//   2. Raw Telegram HTML (the admin can type/paste <b>, <a href>, ...).
//
// Everything is normalised to Telegram's "HTML" parse_mode subset. Untrusted
// text is always escaped; raw HTML is validated (balanced tags, allowed tags
// and attributes only, safe link schemes) and never passed through blindly.
//
// Limits are the Bot API limits counted in UTF-16 code units of the visible
// text (what Telegram calls "characters after entities parsing"):
//   text 4096, media caption 1024.

export const POST_TEXT_LIMITS = Object.freeze({ text: 4096, caption: 1024 });
export const LINK_MAX_LENGTH = 2000;

const URL_SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):/;
// Same forbidden set as the rest of the serverless build (quotes, angle
// brackets, backtick/backslash and a few characters that break URL parsers or
// HTML attribute embedding). `%` stays allowed for percent-encoding.
const URL_BAD_CHARS_RE = /["'<>`\\{}|^]/;
// C0 + DEL + C1 control characters. Whitespace is checked separately.
const URL_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
const URL_HOST_RE = /^[^\s/?#@:\[\]\\"'<>`{}|^]+$/;

const KNOWN_ENTITY_TYPES = new Set([
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'spoiler',
  'code',
  'pre',
  'blockquote',
  'expandable_blockquote',
  'text_link',
  'custom_emoji',
  'date_time',
]);

const SIMPLE_ENTITY_HTML = {
  bold: ['<b>', '</b>'],
  italic: ['<i>', '</i>'],
  underline: ['<u>', '</u>'],
  strikethrough: ['<s>', '</s>'],
  spoiler: ['<tg-spoiler>', '</tg-spoiler>'],
  code: ['<code>', '</code>'],
  blockquote: ['<blockquote>', '</blockquote>'],
  expandable_blockquote: ['<blockquote expandable>', '</blockquote>'],
};

// Attributes used by the custom-emoji / date-time / unknown-entity overlay.
const OVERLAY_ENTITY_TYPES = new Set(['custom_emoji', 'date_time']);

// In auto mode raw HTML tags win over Telegram's auto-detected entities
// (url, email, mention, hashtag, cashtag, bot_command, phone_number,
// bank_card_number, ton_address, ...). Only an explicit formatting entity
// means the admin formatted the text with the Telegram client instead of
// typing HTML; in that case the raw tags are treated as literal text.
const HTML_MODE_BLOCKING_ENTITIES = new Set([
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'spoiler',
  'blockquote',
  'expandable_blockquote',
  'code',
  'pre',
  'text_link',
  'text_mention',
]);

// Raw tag name -> canonical tag name in the normalised output. Aliases are
// resolved so `<strong>x</strong>` becomes `<b>x</b>` and `<b>x</strong>` is
// accepted as balanced.
const TAG_ALIASES = new Map([
  ['b', 'b'],
  ['strong', 'b'],
  ['i', 'i'],
  ['em', 'i'],
  ['u', 'u'],
  ['ins', 'u'],
  ['s', 's'],
  ['strike', 's'],
  ['del', 's'],
  ['span', 'tg-spoiler'],
  ['tg-spoiler', 'tg-spoiler'],
  ['code', 'code'],
  ['pre', 'pre'],
  ['blockquote', 'blockquote'],
  ['a', 'a'],
  ['tg-emoji', 'tg-emoji'],
  ['tg-time', 'tg-time'],
]);

// Hint used by `convertIncomingText` to decide whether a message is raw HTML.
const HTML_TAG_HINT_RE =
  /<\/?(?:b|strong|i|em|u|ins|s|strike|del|code|pre|blockquote|a|span|tg-spoiler|tg-emoji|tg-time)(?=[\s/>])/i;

// Characters that can form an emoji fallback inside <tg-emoji>. Telegram
// requires a real emoji as the fallback; this conservative allow-list covers
// all standard emoji blocks (BMP + astral), skin tones, ZWJ/variation
// selectors, keycaps and subdivision-flag tag characters.
const EMOJI_FALLBACK_RE =
  /^(?:[\u00A9\u00AE\u203C\u2049\u2122\u2139\u2194-\u21AA\u231A-\u23FA\u24C2\u25AA-\u25FE\u2600-\u27BF\u2934\u2935\u2B05-\u2B55\u3030\u303D\u3297\u3299]|[\uFE0E\uFE0F\u200D]|[\uD83C][\uDC00-\uDFFF]|[\uD83D][\uDC00-\uDFFF]|[\uD83E][\uDC00-\uDFFF]|[\uDB40][\uDC20-\uDC7F]|[0-9#*]\uFE0F?\u20E3)+$/;

// ---------------------------------------------------------------------------
// Small primitives
// ---------------------------------------------------------------------------

function isAsciiLetter(ch) {
  return (
    typeof ch === 'string' &&
    ch.length === 1 &&
    ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z'))
  );
}

export function hasLoneSurrogate(text) {
  if (typeof text !== 'string') return false;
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

// True when a UTF-16 offset falls in the middle of a surrogate pair.
function splitsSurrogate(text, offset) {
  if (offset <= 0 || offset >= text.length) return false;
  const prev = text.charCodeAt(offset - 1);
  const cur = text.charCodeAt(offset);
  return prev >= 0xd800 && prev <= 0xdbff && cur >= 0xdc00 && cur <= 0xdfff;
}

function escapeTextChar(ch) {
  if (ch === '&') return '&amp;';
  if (ch === '<') return '&lt;';
  if (ch === '>') return '&gt;';
  return ch;
}

// Public helper: escape a plain string for Telegram HTML text context.
export function escapeHtml(value) {
  const text = value === null || value === undefined ? '' : String(value);
  let out = '';
  for (let i = 0; i < text.length; i += 1) out += escapeTextChar(text[i]);
  return out;
}

// Escape a value for a double-quoted HTML attribute.
function escapeAttr(value) {
  const text = String(value);
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '&') out += '&amp;';
    else if (ch === '"') out += '&quot;';
    else if (ch === '<') out += '&lt;';
    else if (ch === '>') out += '&gt;';
    else out += ch;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Link validation (shared with postingRules for button URLs)
// ---------------------------------------------------------------------------

function malformedUrlError() {
  return 'Некорректная ссылка. Проверьте адрес (например, https://example.com).';
}

function parseHttpLikeUrl(value, scheme, rest) {
  if (!rest.startsWith('//')) return null;
  const afterSlashes = rest.slice(2);
  if (!afterSlashes) return null;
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
      if (!host || !URL_HOST_RE.test(host)) return null;
    } else if (!URL_HOST_RE.test(hostPort)) {
      return null;
    }
  }
  return { scheme, url: `${scheme}:${rest}` };
}

// Validate and normalise a link. Only http://, https:// and tg:// are allowed
// (no javascript:, data:, vbscript:, file:, mailto:, protocol-relative URLs).
// http(s) scheme case is lowercased; the rest of the URL is preserved.
// Returns {ok:true, url, scheme} or {ok:false, code, error}.
export function validateLinkUrl(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'type', error: 'Ссылка должна быть текстом.' };
  }
  const value = raw.trim();
  if (!value) return { ok: false, code: 'empty', error: 'Укажите ссылку.' };
  if (value.length > LINK_MAX_LENGTH) {
    return {
      ok: false,
      code: 'length',
      error: `Ссылка слишком длинная: максимум ${LINK_MAX_LENGTH} символов.`,
    };
  }
  if (hasLoneSurrogate(value)) {
    return { ok: false, code: 'chars', error: 'Ссылка содержит некорректные символы.' };
  }
  if (URL_CONTROL_RE.test(value) || /\s/.test(value)) {
    return {
      ok: false,
      code: 'chars',
      error: 'Ссылка не должна содержать пробелы и управляющие символы.',
    };
  }
  if (URL_BAD_CHARS_RE.test(value)) {
    return { ok: false, code: 'chars', error: 'Ссылка содержит недопустимые символы.' };
  }
  const match = URL_SCHEME_RE.exec(value);
  if (!match) {
    return {
      ok: false,
      code: 'scheme',
      error: 'Ссылка должна начинаться с http://, https:// или tg://.',
    };
  }
  const scheme = match[1].toLowerCase();
  if (scheme !== 'http' && scheme !== 'https' && scheme !== 'tg') {
    return {
      ok: false,
      code: 'scheme',
      error: 'Ссылка должна начинаться с http://, https:// или tg://.',
    };
  }
  const rest = value.slice(match[0].length);
  if (scheme === 'tg') {
    if (!rest.startsWith('//')) {
      return { ok: false, code: 'malformed', error: 'Некорректная ссылка tg://.' };
    }
    const afterSlashes = rest.slice(2);
    if (!afterSlashes || afterSlashes.startsWith('/')) {
      return { ok: false, code: 'malformed', error: 'Некорректная ссылка tg://.' };
    }
    return { ok: true, url: `tg://${afterSlashes}`, scheme };
  }
  const parsed = parseHttpLikeUrl(value, scheme, rest);
  if (!parsed) return { ok: false, code: 'malformed', error: malformedUrlError() };
  return { ok: true, url: parsed.url, scheme };
}

// ---------------------------------------------------------------------------
// Entity / fallback validation
// ---------------------------------------------------------------------------

function validateEmojiFallback(text) {
  if (!text) return 'В <tg-emoji> нужен эмодзи-заменитель.';
  if (text.length > 64) {
    return 'Эмодзи-заменитель в <tg-emoji> слишком длинный (максимум 64 символа).';
  }
  if (!EMOJI_FALLBACK_RE.test(text)) {
    return 'В <tg-emoji> должен быть настоящий эмодзи-заменитель (например, 🔥), без пробелов и спецсимволов.';
  }
  return null;
}

function validateTimeFallback(text) {
  if (!text || !text.trim()) return 'В <tg-time> нужен текст-заменитель даты.';
  if (text.length > 128) {
    return 'Текст-заменитель даты в <tg-time> слишком длинный (максимум 128 символов).';
  }
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    return 'Текст-заменитель даты в <tg-time> не должен содержать переносы строк и управляющие символы.';
  }
  if (hasLoneSurrogate(text)) {
    return 'Текст-заменитель даты в <tg-time> содержит некорректные символы.';
  }
  return null;
}

function parseUnixTime(value) {
  let number;
  if (typeof value === 'number') number = value;
  else if (typeof value === 'string' && /^-?\d{1,15}$/.test(value.trim())) {
    number = Number(value.trim());
  } else return null;
  if (!Number.isSafeInteger(number)) return null;
  return number;
}

function normalizeDateTimeFormat(value) {
  if (typeof value !== 'string') return '';
  const format = value.trim();
  if (!format) return '';
  return /^(?:r|w?[dD]?[tT]?)$/.test(format) ? format : null;
}

function validateEmojiId(value) {
  // Telegram sends custom_emoji_id as a string. A JS number above 2^53 would
  // already have lost precision (and would produce a wrong emoji id), so
  // reject unsafe numeric ids instead of silently casting them.
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  const id = value === null || value === undefined ? '' : String(value).trim();
  return /^\d{1,32}$/.test(id) ? id : null;
}

// ---------------------------------------------------------------------------
// HTML entities (supported: &lt; &gt; &amp; &quot; and numeric entities)
// ---------------------------------------------------------------------------

function parseEntityAt(text, start) {
  if (text[start] !== '&') return null;
  if (text[start + 1] === '#') {
    let i = start + 2;
    let hex = false;
    if (text[i] === 'x' || text[i] === 'X') {
      hex = true;
      i += 1;
    }
    const digitsStart = i;
    while (i < text.length) {
      const ch = text[i];
      const ok = hex ? /[0-9A-Fa-f]/.test(ch) : /[0-9]/.test(ch);
      if (!ok) break;
      i += 1;
    }
    if (i === digitsStart || text[i] !== ';') return null;
    if (i - digitsStart > 8) return null;
    const codePoint = parseInt(text.slice(digitsStart, i), hex ? 16 : 10);
    if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) return null;
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) return null;
    return { char: String.fromCodePoint(codePoint), end: i + 1 };
  }
  const semi = text.indexOf(';', start + 1);
  if (semi === -1 || semi - start > 12) return null;
  const name = text.slice(start + 1, semi);
  if (name === 'amp') return { char: '&', end: semi + 1 };
  if (name === 'lt') return { char: '<', end: semi + 1 };
  if (name === 'gt') return { char: '>', end: semi + 1 };
  if (name === 'quot') return { char: '"', end: semi + 1 };
  return null;
}

// Lenient one-pass decoder (bare '&' is kept as-is). Used for plain-text
// previews and attribute values.
function decodeEntities(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '&') {
      const entity = parseEntityAt(text, i);
      if (entity) {
        out += entity.char;
        i = entity.end;
        continue;
      }
    }
    out += text[i];
    i += 1;
  }
  return out;
}

// Strict text transform: valid entities are decoded once and the resulting
// visible characters are re-escaped; bare '&', '<' and '>' are escaped.
function transformText(rawText) {
  let escaped = '';
  let plain = '';
  let i = 0;
  while (i < rawText.length) {
    const ch = rawText[i];
    if (ch === '&') {
      const entity = parseEntityAt(rawText, i);
      if (entity) {
        escaped += escapeTextChar(entity.char);
        plain += entity.char;
        i = entity.end;
        continue;
      }
      escaped += '&amp;';
      plain += '&';
      i += 1;
      continue;
    }
    if (ch === '<') {
      escaped += '&lt;';
      plain += '<';
      i += 1;
      continue;
    }
    if (ch === '>') {
      escaped += '&gt;';
      plain += '>';
      i += 1;
      continue;
    }
    escaped += ch;
    plain += ch;
    i += 1;
  }
  return { escaped, plain };
}

// ---------------------------------------------------------------------------
// Raw HTML normalisation
// ---------------------------------------------------------------------------

function parseTagAttributes(rest) {
  const attrs = {};
  let i = 0;
  let selfClosing = false;
  while (i < rest.length) {
    while (i < rest.length && /\s/.test(rest[i])) i += 1;
    if (i >= rest.length) break;
    if (rest[i] === '/') {
      let j = i + 1;
      while (j < rest.length && /\s/.test(rest[j])) j += 1;
      if (j !== rest.length) {
        return { error: 'Некорректный тег: символ "/" может быть только в конце.' };
      }
      selfClosing = true;
      break;
    }
    const nameStart = i;
    while (i < rest.length && /[A-Za-z0-9-]/.test(rest[i])) i += 1;
    if (i === nameStart) return { error: 'Некорректный атрибут в HTML-теге.' };
    const name = rest.slice(nameStart, i).toLowerCase();
    while (i < rest.length && /\s/.test(rest[i])) i += 1;
    let value = true;
    if (rest[i] === '=') {
      i += 1;
      while (i < rest.length && /\s/.test(rest[i])) i += 1;
      if (i >= rest.length) return { error: `У атрибута "${name}" нет значения.` };
      const quote = rest[i];
      if (quote === '"' || quote === "'") {
        i += 1;
        const end = rest.indexOf(quote, i);
        if (end === -1) return { error: `Не закрыта кавычка у атрибута "${name}".` };
        value = decodeEntities(rest.slice(i, end));
        i = end + 1;
      } else {
        const valueStart = i;
        while (i < rest.length && !/\s/.test(rest[i])) i += 1;
        value = decodeEntities(rest.slice(valueStart, i));
      }
    }
    if (Object.prototype.hasOwnProperty.call(attrs, name)) {
      return { error: `Атрибут "${name}" указан дважды.` };
    }
    attrs[name] = value;
    while (i < rest.length && /\s/.test(rest[i])) i += 1;
  }
  return { attrs, selfClosing };
}

// Tokenise raw HTML. A '<' that does not start a complete tag/comment is kept
// as literal text (and later escaped), e.g. "1 < 2" or "5 <b".
function tokenizeHtml(raw) {
  const tokens = [];
  let textStart = 0;
  let i = 0;
  while (i < raw.length) {
    if (raw[i] !== '<') {
      i += 1;
      continue;
    }
    if (raw.startsWith('<!--', i)) {
      const close = raw.indexOf('-->', i + 4);
      if (close !== -1) {
        if (i > textStart) tokens.push({ type: 'text', raw: raw.slice(textStart, i) });
        i = close + 3;
        textStart = i;
        continue;
      }
      i += 1;
      continue;
    }
    let j = i + 1;
    let closing = false;
    if (raw[j] === '/') {
      closing = true;
      j += 1;
    }
    if (!isAsciiLetter(raw[j])) {
      i += 1;
      continue;
    }
    // A tag name must be followed by whitespace, '/' or '>'. Anything else
    // (e.g. "a<b)" or "if (a<b) {}" inside <pre>) means '<' is a bare less-than
    // sign in text, not a tag; keep it as literal text and escape it later.
    let nameEnd = j + 1;
    while (nameEnd < raw.length && /[A-Za-z0-9-]/.test(raw[nameEnd])) nameEnd += 1;
    const nextChar = raw[nameEnd];
    if (
      nextChar !== undefined &&
      nextChar !== '>' &&
      nextChar !== '/' &&
      !/\s/.test(nextChar)
    ) {
      i += 1;
      continue;
    }
    let k = nameEnd;
    let quote = null;
    let found = -1;
    while (k < raw.length) {
      const ch = raw[k];
      if (quote) {
        if (ch === quote) quote = null;
        k += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        k += 1;
        continue;
      }
      if (ch === '>') {
        found = k;
        break;
      }
      k += 1;
    }
    if (found === -1) {
      // Unterminated tag-like construct: treat '<' as literal text.
      i += 1;
      continue;
    }
    if (i > textStart) tokens.push({ type: 'text', raw: raw.slice(textStart, i) });
    const inner = raw.slice(i + 1, found);
    const rawTag = raw.slice(i, found + 1);
    if (closing) {
      const match = /^\/\s*([A-Za-z][A-Za-z0-9-]*)\s*$/.exec(inner);
      if (!match) return { error: `Некорректный закрывающий тег ${rawTag}.` };
      tokens.push({ type: 'close', name: match[1].toLowerCase(), raw: rawTag });
    } else {
      const name = raw.slice(j, nameEnd).toLowerCase();
      const attrResult = parseTagAttributes(raw.slice(nameEnd, found));
      if (attrResult.error) return { error: attrResult.error };
      tokens.push({
        type: 'open',
        name,
        attrs: attrResult.attrs,
        selfClosing: attrResult.selfClosing,
        raw: rawTag,
      });
    }
    i = found + 1;
    textStart = i;
  }
  if (textStart < raw.length) tokens.push({ type: 'text', raw: raw.slice(textStart) });
  return { tokens };
}

function checkAttrs(rawName, attrs, allowed) {
  for (const key of Object.keys(attrs)) {
    if (!allowed.includes(key)) {
      return `Атрибут "${key}" не поддерживается у тега <${rawName}>.`;
    }
  }
  return null;
}

function flushPendingWhitespace(preEntry, state) {
  const pending = preEntry.meta.pendingWhitespace;
  if (!pending || !pending.length) return;
  for (const piece of pending) {
    state.out.push(piece.escaped);
    state.plain.push(piece.plain);
  }
  preEntry.meta.pendingWhitespace = [];
}

function openCodeTag(attrs, state) {
  const stack = state.stack;
  const top = stack[stack.length - 1];
  const keys = Object.keys(attrs);
  if (top && top.canonical === 'pre') {
    if (top.meta.childUsed) {
      return 'Внутри <pre> может быть только один тег <code> с языком.';
    }
    if (top.meta.contentSeen) {
      return 'В <pre> с языком нельзя добавлять текст до <code>; используйте <pre><code class="language-...">текст</code></pre>.';
    }
    for (const key of keys) {
      if (key !== 'class') return `Атрибут "${key}" не поддерживается у <code> внутри <pre>.`;
    }
    let language = null;
    if (Object.prototype.hasOwnProperty.call(attrs, 'class')) {
      const cls = attrs.class;
      const trimmed = typeof cls === 'string' ? cls.trim() : '';
      if (!/^language-[A-Za-z0-9_+#.\-]{1,32}$/.test(trimmed)) {
        return 'У <code> внутри <pre> укажите язык так: <pre><code class="language-python">...</code></pre>.';
      }
      language = trimmed.slice('language-'.length);
    }
    top.meta.pendingWhitespace = [];
    top.meta.childUsed = true;
    stack.push({
      canonical: 'code',
      rawName: 'code',
      closeName: 'code',
      meta: { insidePre: true, language, suppress: !language },
    });
    if (language) state.out.push(`<code class="language-${language}">`);
    return null;
  }
  if (
    stack.length &&
    !(stack.length === 1 && stack[0].canonical === 'blockquote')
  ) {
    return 'Теги <code> и <pre> нельзя вкладывать в другую разметку — используйте их отдельными блоками.';
  }
  if (keys.length) {
    return 'У тега <code> вне <pre> не может быть атрибутов. Язык указывается так: <pre><code class="language-python">...</code></pre>.';
  }
  stack.push({
    canonical: 'code',
    rawName: 'code',
    closeName: 'code',
    meta: { insidePre: false, language: null, suppress: false },
  });
  state.out.push('<code>');
  return null;
}

function handleOpenTag(token, state) {
  const rawName = token.name;
  const canonical = TAG_ALIASES.get(rawName);
  if (!canonical) {
    return `Тег <${rawName}> не поддерживается. Разрешены только теги форматирования Telegram: b, i, u, s, code, pre, blockquote, a, tg-spoiler, tg-emoji, tg-time.`;
  }
  if (token.selfClosing) {
    return `Тег <${rawName}> нельзя закрывать через "/" — закройте его явно (</${rawName}>).`;
  }
  const attrs = token.attrs || {};
  const stack = state.stack;
  const ancestors = stack.map((entry) => entry.canonical);
  const hasAncestor = (name) => ancestors.includes(name);

  if (canonical === 'code') return openCodeTag(attrs, state);
  if (hasAncestor('code') || hasAncestor('pre')) {
    return 'Внутри <code> и <pre> нельзя использовать другие теги.';
  }
  if (hasAncestor('tg-emoji') || hasAncestor('tg-time')) {
    return 'Внутри <tg-emoji> и <tg-time> может быть только текст.';
  }

  if (canonical === 'b' || canonical === 'i' || canonical === 'u' || canonical === 's') {
    const err = checkAttrs(rawName, attrs, []);
    if (err) return err;
    stack.push({ canonical, rawName, closeName: canonical, meta: {} });
    state.out.push(`<${canonical}>`);
    return null;
  }

  if (canonical === 'tg-spoiler') {
    if (rawName === 'span') {
      for (const key of Object.keys(attrs)) {
        if (key !== 'class') return `Атрибут "${key}" не поддерживается у тега <span>.`;
      }
      const cls = attrs.class;
      if (typeof cls !== 'string' || cls.trim() !== 'tg-spoiler') {
        return 'Тег <span> поддерживается только в виде <span class="tg-spoiler">.';
      }
    } else {
      const err = checkAttrs('tg-spoiler', attrs, []);
      if (err) return err;
    }
    stack.push({ canonical, rawName, closeName: 'tg-spoiler', meta: {} });
    state.out.push('<tg-spoiler>');
    return null;
  }

  if (canonical === 'pre') {
    if (
      stack.length &&
      !(stack.length === 1 && stack[0].canonical === 'blockquote')
    ) {
      return 'Теги <code> и <pre> нельзя вкладывать в другую разметку — используйте их отдельными блоками.';
    }
    const err = checkAttrs('pre', attrs, []);
    if (err) return err;
    stack.push({
      canonical: 'pre',
      rawName,
      closeName: 'pre',
      meta: { childUsed: false, contentSeen: false, pendingWhitespace: [] },
    });
    state.out.push('<pre>');
    return null;
  }

  if (canonical === 'blockquote') {
    if (hasAncestor('blockquote')) {
      return 'Вложенные <blockquote> не поддерживаются Telegram.';
    }
    const err = checkAttrs(rawName, attrs, ['expandable']);
    if (err) return err;
    let expandable = false;
    if (Object.prototype.hasOwnProperty.call(attrs, 'expandable')) {
      const value = attrs.expandable;
      if (value !== true && value !== '' && value !== 'expandable') {
        return 'У тега <blockquote> атрибут expandable указывается без значения: <blockquote expandable>.';
      }
      expandable = true;
    }
    stack.push({ canonical, rawName, closeName: 'blockquote', meta: { expandable } });
    state.out.push(expandable ? '<blockquote expandable>' : '<blockquote>');
    return null;
  }

  if (canonical === 'a') {
    if (hasAncestor('a')) return 'Ссылки нельзя вкладывать друг в друга.';
    const err = checkAttrs('a', attrs, ['href']);
    if (err) return err;
    if (!Object.prototype.hasOwnProperty.call(attrs, 'href') || typeof attrs.href !== 'string') {
      return 'У тега <a> нужен атрибут href со ссылкой.';
    }
    const link = validateLinkUrl(attrs.href);
    if (!link.ok) return `Неверная ссылка в теге <a>: ${link.error}`;
    stack.push({ canonical, rawName, closeName: 'a', meta: {} });
    state.out.push(`<a href="${escapeAttr(link.url)}">`);
    return null;
  }

  if (canonical === 'tg-emoji') {
    const err = checkAttrs('tg-emoji', attrs, ['emoji-id']);
    if (err) return err;
    const id = Object.prototype.hasOwnProperty.call(attrs, 'emoji-id')
      ? validateEmojiId(attrs['emoji-id'])
      : null;
    if (!id) {
      return 'У тега <tg-emoji> нужен числовой атрибут emoji-id, например <tg-emoji emoji-id="5368324170671202286">👍</tg-emoji>.';
    }
    stack.push({ canonical, rawName, closeName: 'tg-emoji', meta: { content: '' } });
    state.out.push(`<tg-emoji emoji-id="${id}">`);
    return null;
  }

  if (canonical === 'tg-time') {
    const err = checkAttrs('tg-time', attrs, ['unix', 'format']);
    if (err) return err;
    if (!Object.prototype.hasOwnProperty.call(attrs, 'unix')) {
      return 'У тега <tg-time> нужен атрибут unix с Unix-временем.';
    }
    const unix = parseUnixTime(attrs.unix);
    if (unix === null) {
      return 'У тега <tg-time> атрибут unix должен быть целым числом (Unix-время в секундах).';
    }
    let format = '';
    if (Object.prototype.hasOwnProperty.call(attrs, 'format')) {
      const parsedFormat = normalizeDateTimeFormat(attrs.format);
      if (parsedFormat === null) {
        return 'Некорректный формат в <tg-time>. Допустимые значения: r, w, d, D, t, T и их сочетания (например, wDT).';
      }
      format = parsedFormat;
    }
    stack.push({ canonical, rawName, closeName: 'tg-time', meta: { content: '' } });
    state.out.push(`<tg-time unix="${unix}"${format ? ` format="${format}"` : ''}>`);
    return null;
  }

  return `Тег <${rawName}> не поддерживается.`;
}

function handleText(rawText, state) {
  const stack = state.stack;
  const top = stack[stack.length - 1];
  if (top && top.canonical === 'pre' && top.meta.childUsed) {
    const transformed = transformText(rawText);
    if (transformed.plain.trim() !== '') {
      return 'Внутри <pre> после </code> нельзя добавлять текст.';
    }
    return null;
  }
  if (top && top.canonical === 'pre') {
    const transformed = transformText(rawText);
    if (transformed.plain.trim() === '') {
      top.meta.pendingWhitespace.push(transformed);
      return null;
    }
    flushPendingWhitespace(top, state);
    top.meta.contentSeen = true;
    state.out.push(transformed.escaped);
    state.plain.push(transformed.plain);
    return null;
  }
  const transformed = transformText(rawText);
  if (top && (top.canonical === 'tg-emoji' || top.canonical === 'tg-time')) {
    top.meta.content += transformed.plain;
  }
  state.out.push(transformed.escaped);
  state.plain.push(transformed.plain);
  return null;
}

function handleCloseTag(token, state) {
  const rawName = token.name;
  const canonical = TAG_ALIASES.get(rawName);
  if (!canonical) {
    return `Закрывающий тег </${rawName}> не поддерживается.`;
  }
  const stack = state.stack;
  if (!stack.length) return `Лишний закрывающий тег </${rawName}>.`;
  const top = stack[stack.length - 1];
  if (top.canonical !== canonical) {
    return `Некорректная вложенность тегов: ожидался </${top.closeName}>, получен </${rawName}>.`;
  }
  if (top.canonical === 'pre') {
    if (!top.meta.childUsed) flushPendingWhitespace(top, state);
    else top.meta.pendingWhitespace = [];
  }
  if (top.canonical === 'tg-emoji') {
    const err = validateEmojiFallback(top.meta.content);
    if (err) return err;
  }
  if (top.canonical === 'tg-time') {
    const err = validateTimeFallback(top.meta.content);
    if (err) return err;
  }
  stack.pop();
  if (!top.meta.suppress) state.out.push(`</${top.closeName}>`);
  return null;
}

// ---------------------------------------------------------------------------
// Result helpers
// ---------------------------------------------------------------------------

function resolveOptions(opts) {
  const options = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const kind = options.kind === 'caption' || options.caption === true ? 'caption' : 'text';
  const limit =
    Number.isInteger(options.limit) && options.limit > 0
      ? options.limit
      : kind === 'caption'
        ? POST_TEXT_LIMITS.caption
        : POST_TEXT_LIMITS.text;
  const requireText =
    options.requireText !== undefined ? Boolean(options.requireText) : kind !== 'caption';
  let mode = 'auto';
  if (options.mode === 'html' || options.mode === 'entities' || options.mode === 'auto') {
    mode = options.mode;
  } else if (options.html === true || options.rawHtml === true) {
    mode = 'html';
  }
  return {
    kind,
    limit,
    requireText,
    mode,
    entities: Array.isArray(options.entities) ? options.entities : null,
  };
}

function errorResult(error, options) {
  return { ok: false, html: '', plainText: '', plainLength: 0, error: String(error) };
}

function tooLongMessage(options, length) {
  if (options.kind === 'caption') {
    return `Подпись к медиа слишком длинная: ${length} из ${options.limit} символов.`;
  }
  return `Текст поста слишком длинный: ${length} из ${options.limit} символов.`;
}

function finishResult(html, plainText, options) {
  const plainLength = plainText.length;
  if (plainLength > options.limit) {
    return {
      ok: false,
      html: '',
      plainText,
      plainLength,
      error: tooLongMessage(options, plainLength),
    };
  }
  if (plainText.trim() === '') {
    if (options.requireText) {
      return {
        ok: false,
        html: '',
        plainText: '',
        plainLength: 0,
        error:
          options.kind === 'caption'
            ? 'Подпись к медиа не может быть пустой.'
            : 'Текст поста не может быть пустым.',
      };
    }
    return { ok: true, html: '', plainText: '', plainLength: 0, error: null };
  }
  return { ok: true, html, plainText, plainLength, error: null };
}

// ---------------------------------------------------------------------------
// Overlay of mixed HTML + custom_emoji / date_time entity ranges
// ---------------------------------------------------------------------------

function applyOverlayEntities(raw, entities) {
  const ranges = [];
  for (const rawEntity of entities) {
    if (!rawEntity || typeof rawEntity !== 'object') continue;
    const type = rawEntity.type;
    if (!OVERLAY_ENTITY_TYPES.has(type)) continue;
    const offset = rawEntity.offset;
    const length = rawEntity.length;
    if (
      !Number.isInteger(offset) ||
      !Number.isInteger(length) ||
      offset < 0 ||
      length <= 0 ||
      offset + length > raw.length
    ) {
      return {
        ok: false,
        error: 'Некорректная разметка сообщения: сущность выходит за границы текста.',
      };
    }
    if (splitsSurrogate(raw, offset) || splitsSurrogate(raw, offset + length)) {
      return {
        ok: false,
        error: 'Некорректная разметка сообщения: граница сущности разрезает символ.',
      };
    }
    const end = offset + length;
    const fallbackRaw = raw.slice(offset, end);
    let openHtml;
    let closeHtml;
    if (type === 'custom_emoji') {
      const id = validateEmojiId(rawEntity.custom_emoji_id);
      if (!id) {
        return { ok: false, error: 'Некорректный премиум-эмодзи: не указан emoji-id.' };
      }
      const err = validateEmojiFallback(fallbackRaw);
      if (err) return { ok: false, error: `Некорректный премиум-эмодзи: ${err}` };
      openHtml = `<tg-emoji emoji-id="${id}">`;
      closeHtml = '</tg-emoji>';
    } else {
      const unix = parseUnixTime(rawEntity.unix_time);
      if (unix === null) {
        return { ok: false, error: 'Некорректная дата в разметке сообщения: не указано время.' };
      }
      const format = normalizeDateTimeFormat(rawEntity.date_time_format);
      if (format === null) {
        return { ok: false, error: 'Некорректный формат даты в разметке сообщения.' };
      }
      const err = validateTimeFallback(fallbackRaw);
      if (err) return { ok: false, error: `Некорректная дата в разметке сообщения: ${err}` };
      openHtml = `<tg-time unix="${unix}"${format ? ` format="${format}"` : ''}>`;
      closeHtml = '</tg-time>';
    }
    ranges.push({ offset, end, openHtml, closeHtml, fallbackRaw });
  }
  if (!ranges.length) return { ok: true, text: raw };
  ranges.sort((a, b) => a.offset - b.offset || a.end - b.end);
  for (let i = 1; i < ranges.length; i += 1) {
    if (ranges[i].offset < ranges[i - 1].end) {
      return { ok: false, error: 'Некорректная разметка сообщения: пересекающиеся сущности.' };
    }
  }
  let out = '';
  let cursor = 0;
  for (const range of ranges) {
    out += raw.slice(cursor, range.offset);
    out += range.openHtml + escapeHtml(range.fallbackRaw) + range.closeHtml;
    cursor = range.end;
  }
  out += raw.slice(cursor);
  return { ok: true, text: out };
}

// ---------------------------------------------------------------------------
// Raw HTML normalisation (public entry points)
// ---------------------------------------------------------------------------

function normalizeHtmlInternal(rawHtml, options, overlayEntities) {
  let raw = rawHtml === null || rawHtml === undefined ? '' : rawHtml;
  if (typeof raw !== 'string') return errorResult('HTML-текст должен быть строкой.', options);
  if (hasLoneSurrogate(raw)) {
    return errorResult(
      'Текст содержит некорректные символы (незавершённую суррогатную пару).',
      options,
    );
  }
  if (overlayEntities && overlayEntities.length) {
    const overlay = applyOverlayEntities(raw, overlayEntities);
    if (!overlay.ok) return errorResult(overlay.error, options);
    raw = overlay.text;
  }
  const tokenized = tokenizeHtml(raw);
  if (tokenized.error) return errorResult(tokenized.error, options);
  const state = { out: [], plain: [], stack: [] };
  for (const token of tokenized.tokens) {
    if (token.type === 'text') {
      const err = handleText(token.raw, state);
      if (err) return errorResult(err, options);
    } else if (token.type === 'open') {
      const err = handleOpenTag(token, state);
      if (err) return errorResult(err, options);
    } else if (token.type === 'close') {
      const err = handleCloseTag(token, state);
      if (err) return errorResult(err, options);
    }
  }
  if (state.stack.length) {
    const top = state.stack[state.stack.length - 1];
    return errorResult(`Не закрыт тег <${top.rawName}>: добавьте </${top.closeName}>.`, options);
  }
  return finishResult(state.out.join(''), state.plain.join(''), options);
}

// Validate and normalise raw Telegram HTML.
// opts: {kind: 'text'|'caption', limit, requireText, entities?}
// `opts.entities` may carry custom_emoji/date_time entities whose UTF-16 ranges
// refer to `rawHtml`; they are replaced with <tg-emoji>/<tg-time> before
// normalisation (mixed HTML + premium emoji case).
export function normalizeHtml(rawHtml, opts = {}) {
  const options = resolveOptions(opts);
  const overlay = Array.isArray(options.entities) ? options.entities : [];
  return normalizeHtmlInternal(rawHtml, options, overlay);
}

// ---------------------------------------------------------------------------
// Telegram entities -> HTML
// ---------------------------------------------------------------------------

function buildEntityHtml(text, entities) {
  const spans = [];
  for (const rawEntity of entities) {
    if (!rawEntity || typeof rawEntity !== 'object') continue;
    const type = typeof rawEntity.type === 'string' ? rawEntity.type : '';
    if (!KNOWN_ENTITY_TYPES.has(type)) continue;
    const offset = rawEntity.offset;
    const length = rawEntity.length;
    if (
      !Number.isInteger(offset) ||
      !Number.isInteger(length) ||
      offset < 0 ||
      length <= 0 ||
      offset + length > text.length
    ) {
      return { error: 'Некорректная разметка сообщения: сущность выходит за границы текста.' };
    }
    if (splitsSurrogate(text, offset) || splitsSurrogate(text, offset + length)) {
      return {
        error: 'Некорректная разметка сообщения: граница сущности разрезает символ.',
      };
    }
    const end = offset + length;
    let openHtml;
    let closeHtml;
    let spanType = type;
    if (Object.prototype.hasOwnProperty.call(SIMPLE_ENTITY_HTML, type)) {
      [openHtml, closeHtml] = SIMPLE_ENTITY_HTML[type];
    } else if (type === 'pre') {
      let language = null;
      if (typeof rawEntity.language === 'string' && /^[A-Za-z0-9_+#.\-]{1,32}$/.test(rawEntity.language)) {
        language = rawEntity.language;
      }
      if (language) {
        openHtml = `<pre><code class="language-${language}">`;
        closeHtml = '</code></pre>';
      } else {
        openHtml = '<pre>';
        closeHtml = '</pre>';
      }
    } else if (type === 'text_link') {
      const link = validateLinkUrl(typeof rawEntity.url === 'string' ? rawEntity.url : '');
      if (!link.ok) {
        return { error: `Неверная ссылка в разметке сообщения: ${link.error}` };
      }
      openHtml = `<a href="${escapeAttr(link.url)}">`;
      closeHtml = '</a>';
    } else if (type === 'custom_emoji') {
      const id = validateEmojiId(rawEntity.custom_emoji_id);
      if (!id) {
        return {
          error: 'Некорректный премиум-эмодзи в разметке сообщения: не указан emoji-id.',
        };
      }
      const fallback = text.slice(offset, end);
      const err = validateEmojiFallback(fallback);
      if (err) return { error: `Некорректный премиум-эмодзи в разметке сообщения: ${err}` };
      openHtml = `<tg-emoji emoji-id="${id}">`;
      closeHtml = '</tg-emoji>';
    } else if (type === 'date_time') {
      const unix = parseUnixTime(rawEntity.unix_time);
      if (unix === null) {
        return { error: 'Некорректная разметка даты в сообщении: не указано время.' };
      }
      const format = normalizeDateTimeFormat(rawEntity.date_time_format);
      if (format === null) {
        return { error: 'Некорректный формат даты в разметке сообщения.' };
      }
      const fallback = text.slice(offset, end);
      const err = validateTimeFallback(fallback);
      if (err) return { error: `Некорректная разметка даты в сообщении: ${err}` };
      openHtml = `<tg-time unix="${unix}"${format ? ` format="${format}"` : ''}>`;
      closeHtml = '</tg-time>';
    } else {
      continue;
    }
    spans.push({ offset, end, type: spanType, openHtml, closeHtml });
  }

  // Telegram entities form a laminar family (nested or disjoint). Enforce it
  // so the generated HTML is always well-balanced; also enforce the few
  // structural rules Telegram itself is strict about.
  spans.sort((a, b) => a.offset - b.offset || b.end - a.end);
  const active = [];
  const CODE_LIKE = new Set(['code', 'pre']);
  // Entities that cannot contain any other entity (code/pre) or whose HTML
  // form only allows plain text content (custom emoji / date-time fallback).
  const LEAF_ENTITIES = new Set(['code', 'pre', 'custom_emoji', 'date_time']);
  const FORMATTING_LIKE = new Set([
    'bold',
    'italic',
    'underline',
    'strikethrough',
    'spoiler',
    'code',
    'pre',
    'text_link',
    'custom_emoji',
    'date_time',
  ]);
  for (const span of spans) {
    while (active.length && active[active.length - 1].end <= span.offset) active.pop();
    if (active.length) {
      const parent = active[active.length - 1];
      if (parent.end < span.end) {
        return { error: 'Некорректная разметка сообщения: пересекающиеся сущности.' };
      }
      if (active.some((entry) => CODE_LIKE.has(entry.type))) {
        return {
          error: 'Некорректная разметка сообщения: внутри кода нельзя использовать другую разметку.',
        };
      }
      if (active.some((entry) => LEAF_ENTITIES.has(entry.type))) {
        return {
          error:
            'Некорректная разметка сообщения: внутри премиум-эмодзи или даты нельзя использовать другую разметку.',
        };
      }
      if (CODE_LIKE.has(span.type) && active.some((entry) => FORMATTING_LIKE.has(entry.type))) {
        return { error: 'Некорректная разметка сообщения: код нельзя вкладывать в другую разметку.' };
      }
      if (
        (span.type === 'blockquote' || span.type === 'expandable_blockquote') &&
        active.some((entry) => entry.type === 'blockquote' || entry.type === 'expandable_blockquote')
      ) {
        return { error: 'Некорректная разметка сообщения: вложенные цитаты.' };
      }
      if (span.type === 'text_link' && active.some((entry) => entry.type === 'text_link')) {
        return { error: 'Некорректная разметка сообщения: вложенные ссылки.' };
      }
    }
    active.push(span);
  }

  const byStart = new Map();
  for (const span of spans) {
    if (!byStart.has(span.offset)) byStart.set(span.offset, []);
    byStart.get(span.offset).push(span);
  }
  let html = '';
  const stack = [];
  let i = 0;
  while (i <= text.length) {
    while (stack.length && stack[stack.length - 1].end === i) {
      const done = stack.pop();
      html += done.closeHtml;
    }
    if (i === text.length) break;
    const starts = byStart.get(i);
    if (starts) {
      for (const span of starts) {
        stack.push(span);
        html += span.openHtml;
      }
    }
    html += escapeTextChar(text[i]);
    i += 1;
  }
  if (stack.length) return { error: 'Некорректная разметка сообщения.' };
  return { html };
}

function looksLikeHtml(text) {
  return typeof text === 'string' && HTML_TAG_HINT_RE.test(text);
}

// Convert an incoming Telegram message (text + entities) to normalised HTML.
//
// opts: {kind: 'text'|'caption', limit, requireText, mode: 'auto'|'entities'|'html'}
// Default mode 'auto': if the message text contains raw HTML tags, the text
// is treated as raw HTML. Telegram's auto-detected entities (url, email,
// mention, hashtag, cashtag, bot_command, phone_number, ...) do not change
// that; custom_emoji/date_time ranges are expanded into tags first. Only an
// explicit formatting entity (bold, italic, underline, strikethrough,
// spoiler, blockquote, expandable_blockquote, code, pre, text_link,
// text_mention) means the admin formatted the text with the Telegram client,
// in which case entities are converted and raw tags are escaped as literal
// text. Force either path with mode:'html' or mode:'entities'.
//
// Returns {ok, html, plainText, plainLength, error}; `error` is a Russian
// user-facing message on failure and null on success.
export function convertIncomingText(messageText, entities, opts = {}) {
  const options = resolveOptions(opts);
  const text = messageText === null || messageText === undefined ? '' : messageText;
  if (typeof text !== 'string') return errorResult('Текст поста должен быть строкой.', options);
  if (hasLoneSurrogate(text)) {
    return errorResult(
      'Текст содержит некорректные символы (незавершённую суррогатную пару).',
      options,
    );
  }
  let list = entities;
  if (list === null || list === undefined) list = [];
  if (!Array.isArray(list)) {
    return errorResult('Некорректный список сущностей сообщения.', options);
  }
  let useHtml = options.mode === 'html';
  if (options.mode === 'auto' && !useHtml && looksLikeHtml(text)) {
    const hasFormattingEntity = list.some(
      (entry) =>
        entry &&
        typeof entry === 'object' &&
        HTML_MODE_BLOCKING_ENTITIES.has(entry.type),
    );
    if (!hasFormattingEntity) useHtml = true;
  }
  if (useHtml) return normalizeHtmlInternal(text, options, list);
  const built = buildEntityHtml(text, list);
  if (built.error) return errorResult(built.error, options);
  return finishResult(built.html, text, options);
}

// ---------------------------------------------------------------------------
// Plain-text previews
// ---------------------------------------------------------------------------

// Lenient helper for previews: strips tags/comments and decodes the supported
// HTML entities. It never throws and keeps unknown tags' text content.
export function plainTextFromHtml(rawHtml) {
  if (rawHtml === null || rawHtml === undefined) return '';
  const raw = typeof rawHtml === 'string' ? rawHtml : String(rawHtml);
  let out = '';
  let i = 0;
  while (i < raw.length) {
    if (raw.startsWith('<!--', i)) {
      const end = raw.indexOf('-->', i + 4);
      if (end !== -1) {
        i = end + 3;
        continue;
      }
    }
    const ch = raw[i];
    if (ch === '<') {
      let j = i + 1;
      if (raw[j] === '/') j += 1;
      if (isAsciiLetter(raw[j])) {
        let nameEnd = j + 1;
        while (nameEnd < raw.length && /[A-Za-z0-9-]/.test(raw[nameEnd])) nameEnd += 1;
        const nextChar = raw[nameEnd];
        if (
          nextChar === undefined ||
          nextChar === '>' ||
          nextChar === '/' ||
          /\s/.test(nextChar)
        ) {
          let k = nameEnd;
          let quote = null;
          let found = -1;
          while (k < raw.length) {
            const c = raw[k];
            if (quote) {
              if (c === quote) quote = null;
            } else if (c === '"' || c === "'") {
              quote = c;
            } else if (c === '>') {
              found = k;
              break;
            }
            k += 1;
          }
          if (found !== -1) {
            i = found + 1;
            continue;
          }
        }
      }
      out += '<';
      i += 1;
      continue;
    }
    let next = raw.indexOf('<', i);
    if (next === -1) next = raw.length;
    out += decodeEntities(raw.slice(i, next));
    i = next;
  }
  return out;
}

export const stripHtml = plainTextFromHtml;

export { looksLikeHtml };
