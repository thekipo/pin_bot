// Unit tests for the channel-posting pure modules:
//   serverless/tgcloud/lib/postText.js
//   serverless/tgcloud/lib/postTime.js
//   serverless/tgcloud/lib/postingRules.js
//
// Run with: node serverless/tests/posting_unit.mjs
// No dependencies; Node's built-in assert only.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  POST_TEXT_LIMITS,
  LINK_MAX_LENGTH,
  convertIncomingText,
  normalizeHtml,
  plainTextFromHtml,
  stripHtml,
  escapeHtml,
  validateLinkUrl,
  looksLikeHtml,
  hasLoneSurrogate,
} from '../tgcloud/lib/postText.js';
import {
  DEFAULT_TZ_OFFSET_MINUTES,
  MIN_TZ_OFFSET_MINUTES,
  MAX_TZ_OFFSET_MINUTES,
  MIN_SCHEDULE_LEAD_SECONDS,
  MAX_SCHEDULE_DAYS,
  MAX_SCHEDULE_AHEAD_SECONDS,
  QUICK_SCHEDULE_KINDS,
  QUICK_SCHEDULE_LABELS,
  normalizeTzOffset,
  formatTzLabel,
  formatLocalDateTime,
  parseScheduleText,
  quickScheduleTarget,
} from '../tgcloud/lib/postTime.js';
import {
  POST_TEXT_LIMITS as RULES_POST_TEXT_LIMITS,
  MAX_BUTTONS,
  MAX_BUTTON_TEXT_LENGTH,
  MAX_BUTTON_URL_LENGTH,
  BUTTON_STYLES,
  BUTTON_STYLE_LABELS,
  BUTTON_STYLE_OPTIONS,
  validateButtonText,
  validateButtonUrl,
  normalizeButtonStyle,
  validateButton,
  buildInlineKeyboard,
  buildInlineKeyboardOrNull,
  hasValidButtons,
} from '../tgcloud/lib/postingRules.js';

// ---------------------------------------------------------------------------
// Tiny test harness
// ---------------------------------------------------------------------------

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
    console.error(`FAIL: ${name}\n  ${error.message}`);
  }
}

function expectOk(result) {
  assert.equal(result.ok, true, `expected ok, got error: ${result.error}`);
  assert.equal(result.error, null, 'successful result must have error:null');
  if ('html' in result) {
    assert.equal(typeof result.html, 'string');
    assert.equal(typeof result.plainText, 'string');
    assert.equal(typeof result.plainLength, 'number');
    assert.equal(result.plainLength, result.plainText.length);
  }
  return result;
}

function expectFail(result, pattern) {
  assert.equal(result.ok, false, 'expected a failure');
  if ('html' in result) {
    assert.equal(result.html, '', 'failed result must not contain html');
    assert.equal(typeof result.plainText, 'string');
    assert.equal(typeof result.plainLength, 'number');
  }
  assert.equal(typeof result.error, 'string');
  assert.ok(result.error.length > 0, 'failed result must have a non-empty error');
  if (pattern) assert.match(result.error, pattern);
  return result;
}

function expectHtml(source, expectedHtml, opts, expectedPlain) {
  const result = expectOk(normalizeHtml(source, opts));
  assert.equal(result.html, expectedHtml);
  if (expectedPlain !== undefined) assert.equal(result.plainText, expectedPlain);
  return result;
}

function expectEntityHtml(text, entities, expectedHtml, opts, expectedPlain) {
  const result = expectOk(convertIncomingText(text, entities, opts));
  assert.equal(result.html, expectedHtml);
  if (expectedPlain !== undefined) assert.equal(result.plainText, expectedPlain);
  return result;
}

const NOW = Math.floor(Date.UTC(2026, 11, 25, 9, 0, 0) / 1000); // 2026-12-25 09:00 UTC = 12:00 UTC+3
const utcSeconds = (y, mo, d, h = 0, mi = 0, s = 0) => Math.floor(Date.UTC(y, mo - 1, d, h, mi, s) / 1000);

// ---------------------------------------------------------------------------
// 1. Constants and module purity
// ---------------------------------------------------------------------------

test('constants: post limits, link/button limits, buttons', () => {
  assert.equal(POST_TEXT_LIMITS.text, 4096);
  assert.equal(POST_TEXT_LIMITS.caption, 1024);
  assert.equal(LINK_MAX_LENGTH, 2000);
  assert.equal(RULES_POST_TEXT_LIMITS, POST_TEXT_LIMITS);
  assert.equal(MAX_BUTTONS, 5);
  assert.equal(MAX_BUTTON_TEXT_LENGTH, 64);
  assert.equal(MAX_BUTTON_URL_LENGTH, 2000);
  assert.deepEqual(BUTTON_STYLES, ['primary', 'success', 'danger']);
  assert.deepEqual(BUTTON_STYLE_LABELS, {
    primary: 'Синий',
    success: 'Зелёный',
    danger: 'Красный',
  });
  assert.deepEqual(
    BUTTON_STYLE_OPTIONS.map((option) => option.value),
    ['primary', 'success', 'danger'],
  );
  assert.equal(DEFAULT_TZ_OFFSET_MINUTES, 180);
  assert.equal(MIN_TZ_OFFSET_MINUTES, -720);
  assert.equal(MAX_TZ_OFFSET_MINUTES, 840);
  assert.equal(MIN_SCHEDULE_LEAD_SECONDS, 60);
  assert.equal(MAX_SCHEDULE_DAYS, 365);
  assert.equal(MAX_SCHEDULE_AHEAD_SECONDS, 365 * 86400);
  assert.deepEqual(QUICK_SCHEDULE_KINDS, ['15m', '1h', '3h', 'tomorrow10']);
  assert.equal(QUICK_SCHEDULE_LABELS.tomorrow10, 'Завтра в 10:00');
});

test('purity: modules do not import sdk or sdk-dependent modules', () => {
  const files = ['postText.js', 'postTime.js', 'postingRules.js'];
  for (const file of files) {
    const source = readFileSync(
      new URL(`../tgcloud/lib/${file}`, import.meta.url),
      'utf8',
    );
    assert.doesNotMatch(
      source,
      /from\s+['"]sdk(?:\/[^'"]*)?['"]/,
      `${file} must not import sdk`,
    );
    assert.doesNotMatch(source, /require\s*\(/, `${file} must not use require()`);
    // Allowed imports: none in postText/postTime, only ./postText.js in postingRules.
    const imports = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const specifier of imports) {
      assert.ok(
        specifier === './postText.js' || specifier === './postTime.js',
        `${file} imports unexpected module ${specifier}`,
      );
    }
    if (file === 'postText.js' || file === 'postTime.js') {
      assert.deepEqual(imports, [], `${file} must not import any module`);
    }
  }
});

// ---------------------------------------------------------------------------
// 2. convertIncomingText — Telegram entities -> HTML
// ---------------------------------------------------------------------------

test('entities: bold + adjacent italic + nested bold/italic', () => {
  expectEntityHtml('Hello world', [{ type: 'bold', offset: 0, length: 5 }], '<b>Hello</b> world');
  expectEntityHtml(
    'Hello world',
    [
      { type: 'bold', offset: 0, length: 5 },
      { type: 'italic', offset: 5, length: 6 },
    ],
    '<b>Hello</b><i> world</i>',
  );
  expectEntityHtml(
    'Hello world',
    [
      { type: 'bold', offset: 0, length: 11 },
      { type: 'italic', offset: 6, length: 5 },
    ],
    '<b>Hello <i>world</i></b>',
  );
  expectEntityHtml(
    'Hello',
    [
      { type: 'bold', offset: 0, length: 5 },
      { type: 'italic', offset: 0, length: 5 },
    ],
    '<b><i>Hello</i></b>',
  );
});

test('entities: bold, italic, underline, strikethrough, spoiler, code', () => {
  expectEntityHtml('word', [{ type: 'bold', offset: 0, length: 4 }], '<b>word</b>');
  expectEntityHtml('word', [{ type: 'italic', offset: 0, length: 4 }], '<i>word</i>');
  expectEntityHtml('word', [{ type: 'underline', offset: 0, length: 4 }], '<u>word</u>');
  expectEntityHtml('word', [{ type: 'strikethrough', offset: 0, length: 4 }], '<s>word</s>');
  expectEntityHtml('word', [{ type: 'spoiler', offset: 0, length: 4 }], '<tg-spoiler>word</tg-spoiler>');
  expectEntityHtml('word', [{ type: 'code', offset: 0, length: 4 }], '<code>word</code>');
});

test('entities: pre with/without language, invalid language dropped', () => {
  expectEntityHtml('print(1)', [{ type: 'pre', offset: 0, length: 8 }], '<pre>print(1)</pre>');
  expectEntityHtml(
    'print(1)',
    [{ type: 'pre', offset: 0, length: 8, language: 'python' }],
    '<pre><code class="language-python">print(1)</code></pre>',
  );
  expectEntityHtml(
    'print(1)',
    [{ type: 'pre', offset: 0, length: 8, language: 'c++' }],
    '<pre><code class="language-c++">print(1)</code></pre>',
  );
  expectEntityHtml(
    'print(1)',
    [{ type: 'pre', offset: 0, length: 8, language: 'py thon' }],
    '<pre>print(1)</pre>',
  );
});

test('entities: blockquote and expandable_blockquote', () => {
  expectEntityHtml('quote', [{ type: 'blockquote', offset: 0, length: 5 }], '<blockquote>quote</blockquote>');
  expectEntityHtml(
    'hidden',
    [{ type: 'expandable_blockquote', offset: 0, length: 6 }],
    '<blockquote expandable>hidden</blockquote>',
  );
  expectEntityHtml(
    'abcdef',
    [
      { type: 'blockquote', offset: 0, length: 6 },
      { type: 'code', offset: 2, length: 2 },
    ],
    '<blockquote>ab<code>cd</code>ef</blockquote>',
  );
});

test('entities: text_link safe URLs and escaping', () => {
  expectEntityHtml(
    'site',
    [{ type: 'text_link', offset: 0, length: 4, url: 'https://example.com/?a=1&b=2' }],
    '<a href="https://example.com/?a=1&amp;b=2">site</a>',
    undefined,
    'site',
  );
  expectEntityHtml(
    'user',
    [{ type: 'text_link', offset: 0, length: 4, url: 'tg://user?id=123' }],
    '<a href="tg://user?id=123">user</a>',
  );
  expectEntityHtml(
    'site',
    [{ type: 'text_link', offset: 0, length: 4, url: 'HTTP://Example.com/Path' }],
    '<a href="http://Example.com/Path">site</a>',
  );
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    '//example.com',
    '/relative',
    'mailto:a@b.c',
    '',
  ]) {
    const result = convertIncomingText('x', [
      { type: 'text_link', offset: 0, length: 1, url: bad },
    ]);
    expectFail(result, /Неверная ссылка в разметке сообщения/);
  }
});

test('entities: custom_emoji -> tg-emoji with fallback', () => {
  expectEntityHtml(
    'Hi 🔥!',
    [{ type: 'custom_emoji', offset: 3, length: 2, custom_emoji_id: '5794182096603847292' }],
    'Hi <tg-emoji emoji-id="5794182096603847292">🔥</tg-emoji>!',
    undefined,
    'Hi 🔥!',
  );
  const ok = convertIncomingText('🔥', [
    { type: 'custom_emoji', offset: 0, length: 2, custom_emoji_id: '123' },
  ]);
  expectOk(ok);
  assert.equal(ok.plainLength, 2);
  expectFail(
    convertIncomingText('ab', [{ type: 'custom_emoji', offset: 0, length: 2, custom_emoji_id: '1' }]),
    /премиум-эмодзи/,
  );
  expectFail(
    convertIncomingText('🔥', [{ type: 'custom_emoji', offset: 0, length: 2, custom_emoji_id: 'abc' }]),
    /премиум-эмодзи/,
  );
  // Numeric ids are accepted only while exact; Telegram normally sends strings.
  expectEntityHtml(
    '🔥',
    [{ type: 'custom_emoji', offset: 0, length: 2, custom_emoji_id: 123 }],
    '<tg-emoji emoji-id="123">🔥</tg-emoji>',
  );
  expectFail(
    convertIncomingText('🔥', [
      { type: 'custom_emoji', offset: 0, length: 2, custom_emoji_id: 5794182096603847292 },
    ]),
    /премиум-эмодзи/,
  );
});

test('entities: date_time -> tg-time', () => {
  expectEntityHtml(
    'today 10:00',
    [{ type: 'date_time', offset: 6, length: 5, unix_time: 1700000000, date_time_format: 't' }],
    'today <tg-time unix="1700000000" format="t">10:00</tg-time>',
    undefined,
    'today 10:00',
  );
  expectEntityHtml(
    'today 10:00',
    [{ type: 'date_time', offset: 6, length: 5, unix_time: 1700000000 }],
    'today <tg-time unix="1700000000">10:00</tg-time>',
  );
  expectEntityHtml(
    'today 10:00',
    [{ type: 'date_time', offset: 6, length: 5, unix_time: 1700000000, date_time_format: 'wDT' }],
    'today <tg-time unix="1700000000" format="wDT">10:00</tg-time>',
  );
  expectFail(
    convertIncomingText('10:00', [{ type: 'date_time', offset: 0, length: 5 }]),
    /Некорректная разметка даты/,
  );
  expectFail(
    convertIncomingText('10:00', [
      { type: 'date_time', offset: 0, length: 5, unix_time: 1, date_time_format: 'x' },
    ]),
    /формат даты/,
  );
});

test('entities: raw text is escaped; UTF-16 offsets around emoji', () => {
  expectEntityHtml(
    '<b>& "quote"',
    [{ type: 'bold', offset: 0, length: 3 }],
    '<b>&lt;b&gt;</b>&amp; "quote"',
    undefined,
    '<b>& "quote"',
  );
  expectEntityHtml(
    '😀 bold',
    [{ type: 'bold', offset: 3, length: 4 }],
    '😀 <b>bold</b>',
    undefined,
    '😀 bold',
  );
  const result = expectEntityHtml(
    'Привет, мир!',
    [{ type: 'bold', offset: 0, length: 6 }],
    '<b>Привет</b>, мир!',
    undefined,
    'Привет, мир!',
  );
  assert.equal(result.plainLength, 12);
  // Offsets are UTF-16 code units: emoji occupies 2 units.
  expectFail(
    convertIncomingText('😀x', [{ type: 'bold', offset: 1, length: 1 }]),
    /разрезает символ/,
  );
});

test('entities: unknown types are ignored and stay plain text', () => {
  const text = '@user #tag https://t.me/x /start +7 999 mail@example.com';
  const entities = [
    { type: 'mention', offset: 0, length: 5 },
    { type: 'hashtag', offset: 6, length: 4 },
    { type: 'url', offset: 11, length: 14 },
    { type: 'bot_command', offset: 26, length: 6 },
    { type: 'phone_number', offset: 33, length: 5 },
    { type: 'email', offset: 39, length: 16 },
    { type: 'text_mention', offset: 0, length: 5, user: { id: 1 } },
  ];
  const result = expectOk(convertIncomingText(text, entities));
  assert.equal(result.html, escapeHtml(text));
  assert.equal(result.plainText, text);
  assert.equal(result.plainLength, text.length);
});

test('entities: malformed / overlapping / invalid entities fail with Russian errors', () => {
  expectFail(convertIncomingText('abc', [{ type: 'bold', offset: 2, length: 5 }]), /границы текста/);
  expectFail(convertIncomingText('abc', [{ type: 'bold', offset: -1, length: 1 }]), /границы текста/);
  expectFail(convertIncomingText('abc', [{ type: 'bold', offset: 0, length: 0 }]), /границы текста/);
  expectFail(convertIncomingText('abc', [{ type: 'bold', offset: 0.5, length: 1 }]), /границы текста/);
  expectFail(
    convertIncomingText('abcdef', [
      { type: 'bold', offset: 0, length: 4 },
      { type: 'italic', offset: 2, length: 4 },
    ]),
    /пересекающиеся/,
  );
  expectFail(
    convertIncomingText('abc', [
      { type: 'bold', offset: 0, length: 3 },
      { type: 'code', offset: 0, length: 3 },
    ]),
    /код нельзя вкладывать/,
  );
  expectFail(
    convertIncomingText('abcde', [
      { type: 'code', offset: 0, length: 5 },
      { type: 'bold', offset: 1, length: 3 },
    ]),
    /внутри кода нельзя/,
  );
  expectFail(
    convertIncomingText('abcd', [
      { type: 'blockquote', offset: 0, length: 4 },
      { type: 'blockquote', offset: 1, length: 2 },
    ]),
    /вложенные цитаты/,
  );
  expectFail(
    convertIncomingText('abcd', [
      { type: 'text_link', offset: 0, length: 4, url: 'https://a.test' },
      { type: 'text_link', offset: 1, length: 2, url: 'https://b.test' },
    ]),
    /вложенные ссылки/,
  );
  // custom_emoji / date_time cannot contain other entities (their HTML form
  // only allows text content).
  expectFail(
    convertIncomingText('🔥', [
      { type: 'custom_emoji', offset: 0, length: 2, custom_emoji_id: '1' },
      { type: 'bold', offset: 0, length: 2 },
    ]),
    /внутри премиум-эмодзи или даты/,
  );
  expectFail(
    convertIncomingText('abcdef', [
      { type: 'date_time', offset: 0, length: 6, unix_time: 1700000000 },
      { type: 'bold', offset: 2, length: 2 },
    ]),
    /внутри премиум-эмодзи или даты/,
  );
  expectFail(
    convertIncomingText('🔥', [
      { type: 'custom_emoji', offset: 0, length: 2, custom_emoji_id: '1' },
      { type: 'custom_emoji', offset: 0, length: 2, custom_emoji_id: '2' },
    ]),
    /внутри премиум-эмодзи или даты/,
  );
  expectFail(convertIncomingText(123, []), /должен быть строкой/);
  expectFail(convertIncomingText('abc', 'nope'), /Некорректный список сущностей/);
});

test('entities: limits, requireText defaults and overrides', () => {
  const emptyText = convertIncomingText('', []);
  expectFail(emptyText, /Текст поста не может быть пустым/);
  expectFail(convertIncomingText('   ', []), /Текст поста не может быть пустым/);
  const emptyCaption = convertIncomingText('', [], { kind: 'caption' });
  expectOk(emptyCaption);
  assert.equal(emptyCaption.html, '');
  assert.equal(emptyCaption.plainText, '');
  assert.equal(emptyCaption.plainLength, 0);
  const optionalText = expectOk(convertIncomingText('   ', [], { requireText: false }));
  assert.equal(optionalText.plainText, '');
  expectFail(
    convertIncomingText('', [], { kind: 'caption', requireText: true }),
    /Подпись к медиа не может быть пустой/,
  );
  expectOk(convertIncomingText('', [], { caption: true }));

  // 4096 / 1024 UTF-16 visible units.
  assert.equal(expectOk(convertIncomingText('a'.repeat(4096), [])).plainLength, 4096);
  const tooLongText = convertIncomingText('a'.repeat(4097), []);
  expectFail(tooLongText, /Текст поста слишком длинный: 4097 из 4096 символов/);
  assert.equal(tooLongText.plainLength, 4097);

  assert.equal(expectOk(convertIncomingText('a'.repeat(1024), [], { kind: 'caption' })).plainLength, 1024);
  const tooLongCaption = convertIncomingText('a'.repeat(1025), [], { kind: 'caption' });
  expectFail(tooLongCaption, /Подпись к медиа слишком длинная: 1025 из 1024 символов/);

  // Emoji are 2 UTF-16 units each.
  assert.equal(
    expectOk(convertIncomingText('😀'.repeat(2048), [])).plainLength,
    4096,
  );
  expectFail(convertIncomingText('😀'.repeat(2049), []), /4098 из 4096/);
  assert.equal(
    expectOk(convertIncomingText('😀'.repeat(512), [], { kind: 'caption' })).plainLength,
    1024,
  );
  expectFail(convertIncomingText('😀'.repeat(513), [], { kind: 'caption' }), /1026 из 1024/);

  // Explicit limit override.
  expectOk(convertIncomingText('hello', [], { limit: 5 }));
  expectFail(convertIncomingText('hello', [], { limit: 4 }), /5 из 4/);
});

test('entities: text includes URL-like content unchanged and stays HTML-safe', () => {
  const text = 'go to https://example.com/?a=1&b=2 <script>alert(1)</script>';
  const result = expectOk(convertIncomingText(text, []));
  assert.equal(result.html, 'go to https://example.com/?a=1&amp;b=2 &lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(result.plainText, text);
});

// ---------------------------------------------------------------------------
// 3. normalizeHtml — raw HTML input
// ---------------------------------------------------------------------------

test('html: basic formatting and aliases', () => {
  expectHtml('<b>bold</b> <i>italic</i>', '<b>bold</b> <i>italic</i>', undefined, 'bold italic');
  expectHtml(
    '<strong>a</strong><em>b</em><ins>c</ins><strike>d</strike><del>e</del>',
    '<b>a</b><i>b</i><u>c</u><s>d</s><s>e</s>',
    undefined,
    'abcde',
  );
  expectHtml('<span class="tg-spoiler">secret</span>', '<tg-spoiler>secret</tg-spoiler>', undefined, 'secret');
  expectHtml('<tg-spoiler>x</tg-spoiler>', '<tg-spoiler>x</tg-spoiler>');
  expectHtml('<b>x</strong>', '<b>x</b>');
  expectHtml('<strong>x</b>', '<b>x</b>');
  expectHtml('<b>a</b><i>b</i><u>c</u><s>d</s>', '<b>a</b><i>b</i><u>c</u><s>d</s>');
});

test('html: bare &, <, > and entities are escaped/normalised', () => {
  expectHtml('1 < 2 & 3 > 2', '1 &lt; 2 &amp; 3 &gt; 2', undefined, '1 < 2 & 3 > 2');
  expectHtml('<>', '&lt;&gt;', undefined, '<>');
  expectHtml('x <b', 'x &lt;b', undefined, 'x <b');
  expectHtml('a < b > c', 'a &lt; b &gt; c', undefined, 'a < b > c');
  // A '<' followed by letters and punctuation (not a valid tag boundary) is
  // bare text, e.g. code-like expressions inside <pre>.
  expectHtml('a<b) and c>d', 'a&lt;b) and c&gt;d', undefined, 'a<b) and c>d');
  expectHtml('<pre>a<b</pre>', '<pre>a&lt;b</pre>', undefined, 'a<b');
  expectHtml('<pre>if (a<b) {}</pre>', '<pre>if (a&lt;b) {}</pre>', undefined, 'if (a<b) {}');
  expectHtml('<code>x<y</code>', '<code>x&lt;y</code>', undefined, 'x<y');
  expectHtml('&amp;', '&amp;', undefined, '&');
  expectHtml('&lt;b&gt;', '&lt;b&gt;', undefined, '<b>');
  expectHtml('&quot;', '"', undefined, '"');
  expectHtml('&#33;', '!', undefined, '!');
  expectHtml('&#x1F525;', '🔥', undefined, '🔥');
  expectHtml('&bogus;', '&amp;bogus;', undefined, '&bogus;');
  expectHtml('&apos;', '&amp;apos;', undefined, '&apos;');
  expectHtml('&#0;', '&amp;#0;', undefined, '&#0;');
  expectHtml('&#xD800;', '&amp;#xD800;', undefined, '&#xD800;');
  expectHtml('&#x110000;', '&amp;#x110000;', undefined, '&#x110000;');
  expectHtml('a<!--x-->b', 'ab', undefined, 'ab');
  expectHtml('a < b <!-- comment --> c', 'a &lt; b  c', undefined, 'a < b  c');
});

test('html: <a href> links — safe schemes only, attributes validated, URL normalised', () => {
  expectHtml(
    '<a href="https://example.com/?a=1&amp;b=2">link</a>',
    '<a href="https://example.com/?a=1&amp;b=2">link</a>',
    undefined,
    'link',
  );
  expectHtml(
    '<a href="https://example.com/?a=1&b=2">link</a>',
    '<a href="https://example.com/?a=1&amp;b=2">link</a>',
  );
  expectHtml('<a href="HTTPS://Example.com/A">x</a>', '<a href="https://Example.com/A">x</a>');
  expectHtml('<a href="tg://user?id=1">u</a>', '<a href="tg://user?id=1">u</a>');
  expectHtml('<a href="http://example.com:8080/p?q=1#f">x</a>', '<a href="http://example.com:8080/p?q=1#f">x</a>');
  expectHtml('<a href="https://example.com/?q=Привет">x</a>', '<a href="https://example.com/?q=Привет">x</a>');
  const forbidden = [
    '<a href="javascript:alert(1)">x</a>',
    '<a href="JaVaScRiPt:alert(1)">x</a>',
    '<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>',
    '<a href="vbscript:msgbox(1)">x</a>',
    '<a href="mailto:a@b.c">x</a>',
    '<a href="file:///etc/passwd">x</a>',
    '<a href="//example.com">x</a>',
    '<a href="/relative">x</a>',
    '<a href="">x</a>',
  ];
  for (const source of forbidden) {
    expectFail(normalizeHtml(source), /Неверная ссылка в теге <a>/);
  }
  expectFail(normalizeHtml('<a>x</a>'), /нужен атрибут href/);
  expectFail(normalizeHtml('<a href="https://example.com" target="_blank">x</a>'), /Атрибут "target"/);
  expectFail(normalizeHtml('<a href="https://example.com" onclick="x">x</a>'), /Атрибут "onclick"/);
  expectFail(
    normalizeHtml('<a href="https://a.test">a<a href="https://b.test">b</a></a>'),
    /Ссылки нельзя вкладывать/,
  );
  expectFail(normalizeHtml('<a href="https://a.test" href="https://b.test">x</a>'), /указан дважды/);
});

test('html: unsupported tags and attributes are rejected; unclosed tags error', () => {
  for (const source of [
    '<script>alert(1)</script>',
    '<div>x</div>',
    '<img src=x onerror=alert(1)>',
    '<br>',
    '<br/>',
    '<svg onload=alert(1)>',
    '<iframe src="https://x"></iframe>',
  ]) {
    expectFail(normalizeHtml(source), /не поддерживается/);
  }
  expectFail(normalizeHtml('<b class="x">x</b>'), /Атрибут "class" не поддерживается/);
  expectFail(normalizeHtml('<b onclick="x">x</b>'), /Атрибут "onclick" не поддерживается/);
  expectFail(normalizeHtml('<b/>'), /нельзя закрывать через/);
  expectFail(normalizeHtml('<b>x'), /Не закрыт тег <b>/);
  expectFail(normalizeHtml('x</b>'), /Лишний закрывающий тег/);
  expectFail(normalizeHtml('<b><i>x</b></i>'), /Некорректная вложенность/);
  expectFail(normalizeHtml('<b>x</i>'), /Некорректная вложенность/);
  expectFail(normalizeHtml('<span>x</span>'), /только в виде <span class="tg-spoiler">/);
  expectFail(normalizeHtml('<span class="other">x</span>'), /только в виде/);
  expectFail(normalizeHtml('<span class="tg-spoiler" id="a">x</span>'), /Атрибут "id"/);
  expectFail(normalizeHtml('<tg-spoiler class="x">x</tg-spoiler>'), /Атрибут "class"/);
  expectFail(normalizeHtml('<blockquote>x'), /Не закрыт тег <blockquote>/);
  expectFail(normalizeHtml('</blockquote>'), /Лишний закрывающий тег/);
  expectFail(normalizeHtml('<b><i>x</b>'), /Некорректная вложенность/);
});

test('html: blockquote, expandable blockquote, nesting restrictions', () => {
  expectHtml('<blockquote>quote</blockquote>', '<blockquote>quote</blockquote>', undefined, 'quote');
  expectHtml(
    '<blockquote expandable>hidden</blockquote>',
    '<blockquote expandable>hidden</blockquote>',
    undefined,
    'hidden',
  );
  expectFail(
    normalizeHtml('<blockquote>a<blockquote>b</blockquote></blockquote>'),
    /Вложенные <blockquote>/,
  );
  expectFail(normalizeHtml('<blockquote expandable="1">x</blockquote>'), /expandable/);
  expectFail(normalizeHtml('<blockquote foo="x">x</blockquote>'), /Атрибут "foo"/);
  expectHtml(
    '<blockquote expandable="expandable">x</blockquote>',
    '<blockquote expandable>x</blockquote>',
  );
});

test('html: <pre> and <pre><code class="language-...">', () => {
  expectHtml('<pre>print(1)</pre>', '<pre>print(1)</pre>', undefined, 'print(1)');
  expectHtml(
    '<pre><code class="language-python">print(1)</code></pre>',
    '<pre><code class="language-python">print(1)</code></pre>',
    undefined,
    'print(1)',
  );
  expectHtml('<pre><code>foo</code></pre>', '<pre>foo</pre>', undefined, 'foo');
  expectHtml(
    '<pre>a &lt; b &amp;&amp; c</pre>',
    '<pre>a &lt; b &amp;&amp; c</pre>',
    undefined,
    'a < b && c',
  );
  expectHtml(
    '<pre><code class="language-python">a\nb</code></pre>',
    '<pre><code class="language-python">a\nb</code></pre>',
    undefined,
    'a\nb',
  );
  expectHtml(
    '<pre>\n<code class="language-python">x</code>\n</pre>',
    '<pre><code class="language-python">x</code></pre>',
    undefined,
    'x',
  );
  expectHtml(
    '<pre><code class="language-python">x</code>   </pre>',
    '<pre><code class="language-python">x</code></pre>',
  );
  expectFail(normalizeHtml('<pre><b>x</b></pre>'), /Внутри <code> и <pre> нельзя/);
  expectFail(
    normalizeHtml('<pre><code class="language-python"><b>x</b></code></pre>'),
    /Внутри <code> и <pre> нельзя/,
  );
  expectFail(
    normalizeHtml('<pre>x<code class="language-python">y</code></pre>'),
    /нельзя добавлять текст до <code>/,
  );
  expectFail(
    normalizeHtml('<pre><code class="language-python">x</code>y</pre>'),
    /после <\/code> нельзя добавлять текст/,
  );
  expectFail(
    normalizeHtml('<pre><code class="language-bad lang">x</code></pre>'),
    /укажите язык/,
  );
  expectFail(
    normalizeHtml('<pre><code class="language-python">x</code><code class="language-python">y</code></pre>'),
    /только один тег <code>/,
  );
  expectFail(normalizeHtml('<pre>a<pre>b</pre></pre>'), /Внутри <code> и <pre> нельзя/);
  expectFail(normalizeHtml('<b><pre>x</pre></b>'), /нельзя вкладывать/);
  expectFail(normalizeHtml('<a href="https://x.test"><code>y</code></a>'), /нельзя вкладывать/);
});

test('html: code tag attributes and nesting', () => {
  expectHtml('<code>x &lt; y</code>', '<code>x &lt; y</code>', undefined, 'x < y');
  expectHtml('<code>a &amp; b</code>', '<code>a &amp; b</code>', undefined, 'a & b');
  expectHtml(
    '<blockquote>ab<code>cd</code>ef</blockquote>',
    '<blockquote>ab<code>cd</code>ef</blockquote>',
    undefined,
    'abcdef',
  );
  expectFail(
    normalizeHtml('<code class="language-python">x</code>'),
    /вне <pre> не может быть атрибутов/,
  );
  expectFail(normalizeHtml('<code><b>x</b></code>'), /Внутри <code> и <pre> нельзя/);
  expectFail(normalizeHtml('<b><code>x</code></b>'), /нельзя вкладывать/);
  expectFail(normalizeHtml('<pre><code><b>x</b></code></pre>'), /Внутри <code> и <pre> нельзя/);
});

test('html: raw <tg-emoji> is validated and normalised', () => {
  expectHtml(
    '<tg-emoji emoji-id="5368324170671202286">👍</tg-emoji>',
    '<tg-emoji emoji-id="5368324170671202286">👍</tg-emoji>',
    undefined,
    '👍',
  );
  expectHtml(
    '<b><tg-emoji emoji-id="1">🔥</tg-emoji></b>',
    '<b><tg-emoji emoji-id="1">🔥</tg-emoji></b>',
    undefined,
    '🔥',
  );
  expectHtml(
    '<tg-emoji emoji-id="1">❤️</tg-emoji>',
    '<tg-emoji emoji-id="1">❤️</tg-emoji>',
    undefined,
    '❤️',
  );
  expectHtml(
    '<tg-emoji emoji-id="1">1️⃣</tg-emoji>',
    '<tg-emoji emoji-id="1">1️⃣</tg-emoji>',
    undefined,
    '1️⃣',
  );
  expectHtml(
    '<tg-emoji emoji-id=" 123 ">🔥</tg-emoji>',
    '<tg-emoji emoji-id="123">🔥</tg-emoji>',
  );
  const emojiInvalid = [
    '<tg-emoji>🔥</tg-emoji>',
    '<tg-emoji emoji-id="">🔥</tg-emoji>',
    '<tg-emoji emoji-id="abc">🔥</tg-emoji>',
    '<tg-emoji emoji-id="1-2">🔥</tg-emoji>',
    '<tg-emoji emoji-id="1">abc</tg-emoji>',
    '<tg-emoji emoji-id="1"></tg-emoji>',
    '<tg-emoji emoji-id="1">🔥 🔥</tg-emoji>',
    '<tg-emoji emoji-id="1">🔥<b>x</b></tg-emoji>',
    '<tg-emoji emoji-id="1" extra="x">🔥</tg-emoji>',
  ];
  for (const source of emojiInvalid) {
    expectFail(normalizeHtml(source));
  }
  expectFail(normalizeHtml('<tg-emoji emoji-id="1">🔥</tg-emoji'), /Не закрыт тег <tg-emoji>/);
  expectFail(normalizeHtml('<tg-emoji emoji-id="1">🔥'), /Не закрыт тег <tg-emoji>/);
});

test('html: raw <tg-time> is validated and normalised', () => {
  expectHtml(
    '<tg-time unix="1647531900" format="wDT">22:45 tomorrow</tg-time>',
    '<tg-time unix="1647531900" format="wDT">22:45 tomorrow</tg-time>',
    undefined,
    '22:45 tomorrow',
  );
  expectHtml(
    '<tg-time unix="1647531900">22:45 tomorrow</tg-time>',
    '<tg-time unix="1647531900">22:45 tomorrow</tg-time>',
  );
  expectHtml('<tg-time unix="-100">then</tg-time>', '<tg-time unix="-100">then</tg-time>');
  expectHtml('<tg-time unix="1647531900" format="">x</tg-time>', '<tg-time unix="1647531900">x</tg-time>');
  const timeInvalid = [
    '<tg-time>x</tg-time>',
    '<tg-time unix="">x</tg-time>',
    '<tg-time unix="abc">x</tg-time>',
    '<tg-time unix="1.5">x</tg-time>',
    '<tg-time unix="1647531900" format="x">x</tg-time>',
    '<tg-time unix="1647531900"></tg-time>',
    '<tg-time unix="1647531900">   </tg-time>',
    '<tg-time unix="1647531900">a\nb</tg-time>',
    '<tg-time unix="1647531900"><b>x</b></tg-time>',
    '<tg-time unix="1647531900" extra="x">x</tg-time>',
  ];
  for (const source of timeInvalid) {
    expectFail(normalizeHtml(source));
  }
});

test('html: limits, requireText and visible-text length', () => {
  const ok = expectHtml(`<b>${'a'.repeat(4096)}</b>`, `<b>${'a'.repeat(4096)}</b>`);
  assert.equal(ok.plainLength, 4096);
  const tooLong = normalizeHtml(`<b>${'a'.repeat(4097)}</b>`);
  expectFail(tooLong, /Текст поста слишком длинный: 4097 из 4096 символов/);
  assert.equal(tooLong.plainLength, 4097);

  const captionOk = expectHtml(`<i>${'a'.repeat(1024)}</i>`, `<i>${'a'.repeat(1024)}</i>`, { kind: 'caption' });
  assert.equal(captionOk.plainLength, 1024);
  expectFail(
    normalizeHtml(`<i>${'a'.repeat(1025)}</i>`, { kind: 'caption' }),
    /Подпись к медиа слишком длинная: 1025 из 1024 символов/,
  );

  // Tags are not counted; entities are decoded to visible characters.
  assert.equal(expectHtml('<b>abc</b>', '<b>abc</b>').plainLength, 3);
  assert.equal(expectHtml('&amp;', '&amp;').plainLength, 1);
  assert.equal(expectHtml('&lt;b&gt;', '&lt;b&gt;').plainLength, 3);
  assert.equal(expectHtml('&#x1F525;', '🔥').plainLength, 2);

  expectFail(normalizeHtml(''), /Текст поста не может быть пустым/);
  expectFail(normalizeHtml('   '), /Текст поста не может быть пустым/);
  expectFail(normalizeHtml('<b></b>'), /Текст поста не может быть пустым/);
  expectFail(normalizeHtml('<b>  </b>'), /Текст поста не может быть пустым/);

  const captionEmpty = expectOk(normalizeHtml('', { kind: 'caption' }));
  assert.equal(captionEmpty.html, '');
  assert.equal(captionEmpty.plainText, '');
  const captionTagsOnly = expectOk(normalizeHtml('<b></b>', { kind: 'caption' }));
  assert.equal(captionTagsOnly.html, '');
  assert.equal(captionTagsOnly.plainText, '');
  expectOk(normalizeHtml('<b>x</b>', { requireText: false }));
  expectOk(normalizeHtml('', { requireText: false }));
  expectFail(normalizeHtml('', { kind: 'caption', requireText: true }), /Подпись к медиа не может быть пустой/);
});

test('html: lone surrogates are rejected in both modes', () => {
  expectFail(normalizeHtml('a\uD800b'), /некорректные символы/);
  expectFail(normalizeHtml('a\uDC00b'), /некорректные символы/);
  expectFail(convertIncomingText('a\uD800b', []), /некорректные символы/);
  assert.equal(hasLoneSurrogate('😀'), false);
  assert.equal(hasLoneSurrogate('a\uD800b'), true);
  assert.equal(hasLoneSurrogate('a\uDC00b'), true);
  assert.equal(hasLoneSurrogate(''), false);
});

// ---------------------------------------------------------------------------
// 4. Mixed HTML + custom_emoji/date_time entities and auto mode
// ---------------------------------------------------------------------------

test('mixed: normalizeHtml overlay expands custom_emoji and date_time ranges', () => {
  // "<b>" (3) + "Привет" (6) + " " (1) = 10, emoji at 10..12.
  const r = expectOk(
    normalizeHtml('<b>Привет 🔥</b>', {
      entities: [{ type: 'custom_emoji', offset: 10, length: 2, custom_emoji_id: '123' }],
    }),
  );
  assert.equal(r.html, '<b>Привет <tg-emoji emoji-id="123">🔥</tg-emoji></b>');
  assert.equal(r.plainText, 'Привет 🔥');
  assert.equal(r.plainLength, 9);

  const time = expectOk(
    normalizeHtml('<b>22:45</b>', {
      entities: [
        {
          type: 'date_time',
          offset: 3,
          length: 5,
          unix_time: 1647531900,
          date_time_format: 't',
        },
      ],
    }),
  );
  assert.equal(time.html, '<b><tg-time unix="1647531900" format="t">22:45</tg-time></b>');
  assert.equal(time.plainText, '22:45');
});

test('mixed: invalid overlay entities fail cleanly', () => {
  expectFail(
    normalizeHtml('<b>🔥</b>', {
      entities: [{ type: 'custom_emoji', offset: 10, length: 2, custom_emoji_id: '1' }],
    }),
    /границы текста/,
  );
  expectFail(
    normalizeHtml('<b>🔥</b>', {
      entities: [{ type: 'custom_emoji', offset: 2, length: 2, custom_emoji_id: '1' }],
    }),
    /разрезает символ/,
  );
  expectFail(
    normalizeHtml('<b>🔥🔥</b>', {
      entities: [
        { type: 'custom_emoji', offset: 3, length: 4, custom_emoji_id: '1' },
        { type: 'custom_emoji', offset: 5, length: 2, custom_emoji_id: '2' },
      ],
    }),
    /пересекающиеся/,
  );
  expectFail(
    normalizeHtml('<b>🔥</b>', {
      entities: [{ type: 'custom_emoji', offset: 3, length: 2, custom_emoji_id: 'abc' }],
    }),
    /emoji-id/,
  );
});

test('auto mode: raw HTML + auto-detected entities (url/mention/bot_command) takes HTML path', () => {
  const html = '<b>bold</b> https://t.me/x';
  const urlEntity = { type: 'url', offset: 12, length: 14 };
  assert.equal(html.length, 26);
  const withUrl = expectOk(convertIncomingText(html, [urlEntity]));
  assert.equal(withUrl.html, html);
  assert.equal(withUrl.plainText, 'bold https://t.me/x');
  assert.equal(withUrl.plainLength, 19);

  const withMention = expectOk(
    convertIncomingText('<b>bold</b> @admin', [{ type: 'mention', offset: 12, length: 6 }]),
  );
  assert.equal(withMention.html, '<b>bold</b> @admin');
  assert.equal(withMention.plainText, 'bold @admin');

  const withCommand = expectOk(
    convertIncomingText('<b>bold</b> /start', [{ type: 'bot_command', offset: 12, length: 6 }]),
  );
  assert.equal(withCommand.html, '<b>bold</b> /start');
});

test('auto mode: raw HTML + custom_emoji and url overlay keeps both HTML and emoji', () => {
  // "<b>" 3 + "🔥" 2 + "</b>" 4 = 9, " " = 10, url 14 -> 24.
  const text = '<b>🔥</b> https://t.me/x';
  assert.equal(text.length, 24);
  const result = expectOk(
    convertIncomingText(text, [
      { type: 'custom_emoji', offset: 3, length: 2, custom_emoji_id: '123' },
      { type: 'url', offset: 10, length: 14 },
    ]),
  );
  assert.equal(result.html, '<b><tg-emoji emoji-id="123">🔥</tg-emoji></b> https://t.me/x');
  assert.equal(result.plainText, '🔥 https://t.me/x');
  assert.equal(result.plainLength, 17);
});

test('auto mode: an explicit formatting entity switches to entities path', () => {
  // Raw tags are then literal text and get escaped, while the bold entity is
  // converted normally.
  const text = '<b>bold</b>';
  assert.equal(text.length, 11);
  const result = expectOk(
    convertIncomingText(text, [{ type: 'bold', offset: 0, length: 11 }]),
  );
  assert.equal(result.html, '<b>&lt;b&gt;bold&lt;/b&gt;</b>');
  assert.equal(result.plainText, text);

  // text_mention also counts as an explicit formatting entity.
  const mentionText = '<b>x</b> @user';
  const mentionResult = expectOk(
    convertIncomingText(mentionText, [
      { type: 'text_mention', offset: 9, length: 5, user: { id: 1 } },
    ]),
  );
  assert.equal(mentionResult.html, '&lt;b&gt;x&lt;/b&gt; @user');
  assert.equal(mentionResult.plainText, mentionText);
});

test('auto mode: plain text without HTML tags uses entities path', () => {
  const result = expectOk(
    convertIncomingText('Hi 🔥', [{ type: 'custom_emoji', offset: 3, length: 2, custom_emoji_id: '123' }]),
  );
  assert.equal(result.html, 'Hi <tg-emoji emoji-id="123">🔥</tg-emoji>');
  assert.equal(result.plainText, 'Hi 🔥');
});

test('forced modes: mode html/entities override auto detection', () => {
  const entitiesHtml = expectOk(
    convertIncomingText(
      '<b>bold</b>',
      [{ type: 'bold', offset: 0, length: 11 }],
      { mode: 'html' },
    ),
  );
  assert.equal(entitiesHtml.html, '<b>bold</b>');
  assert.equal(entitiesHtml.plainText, 'bold');

  const rawEntities = expectOk(
    convertIncomingText(
      '<b>bold</b> https://t.me/x',
      [{ type: 'url', offset: 12, length: 14 }],
      { mode: 'entities' },
    ),
  );
  assert.equal(rawEntities.html, '&lt;b&gt;bold&lt;/b&gt; https://t.me/x');
  assert.equal(rawEntities.plainText, '<b>bold</b> https://t.me/x');

  // Raw tg-emoji text works through convertIncomingText auto as well.
  const tgEmoji = expectOk(
    convertIncomingText('<tg-emoji emoji-id="1">🔥</tg-emoji>', []),
  );
  assert.equal(tgEmoji.html, '<tg-emoji emoji-id="1">🔥</tg-emoji>');
  assert.equal(tgEmoji.plainText, '🔥');
});

test('entities: generated HTML is accepted by normalizeHtml unchanged (idempotence)', () => {
  const cases = [
    ['<b>& "q"', [{ type: 'bold', offset: 0, length: 3 }]],
    [
      'Hello world',
      [
        { type: 'bold', offset: 0, length: 11 },
        { type: 'italic', offset: 6, length: 5 },
      ],
    ],
    ['print(1)', [{ type: 'pre', offset: 0, length: 8, language: 'python' }]],
    ['print(1)', [{ type: 'pre', offset: 0, length: 8 }]],
    ['Hi 🔥!', [{ type: 'custom_emoji', offset: 3, length: 2, custom_emoji_id: '123' }]],
    [
      'today 10:00',
      [{ type: 'date_time', offset: 6, length: 5, unix_time: 1700000000, date_time_format: 't' }],
    ],
    ['site', [{ type: 'text_link', offset: 0, length: 4, url: 'https://example.com/?a=1&b=2' }]],
    [
      'abcdef',
      [
        { type: 'blockquote', offset: 0, length: 6 },
        { type: 'code', offset: 2, length: 2 },
      ],
    ],
    ['hidden', [{ type: 'expandable_blockquote', offset: 0, length: 6 }]],
    ['code', [{ type: 'pre', offset: 0, length: 4, language: 'c++' }]],
  ];
  for (const [text, entities] of cases) {
    const result = expectOk(convertIncomingText(text, entities));
    const again = expectOk(normalizeHtml(result.html));
    assert.equal(again.html, result.html, `HTML changed on re-normalize for: ${text}`);
    assert.equal(again.plainText, result.plainText, `plain text changed for: ${text}`);
    assert.equal(plainTextFromHtml(result.html), result.plainText);
  }
});

test('html: entity-encoded attribute tricks cannot bypass link/attribute validation', () => {
  expectFail(
    normalizeHtml('<a href="jav&#x61;script:alert(1)">x</a>'),
    /Неверная ссылка в теге <a>/,
  );
  expectFail(
    normalizeHtml('<a href="java&#115;cript:alert(1)">x</a>'),
    /Неверная ссылка в теге <a>/,
  );
  expectFail(
    normalizeHtml('<a href="https://example.com&#34; onclick=&#34;x">x</a>'),
    /Неверная ссылка в теге <a>/,
  );
  expectFail(
    normalizeHtml('<a href="https://example.com/&lt;script&gt;">x</a>'),
    /Неверная ссылка в теге <a>/,
  );
  expectFail(
    normalizeHtml('<tg-emoji emoji-id="1&#34; onclick=&#34;x">🔥</tg-emoji>'),
    /emoji-id/,
  );
  expectFail(
    normalizeHtml('<blockquote expandable="&#34;x">q</blockquote>'),
    /expandable/,
  );
  // Legitimate encoded ampersand in a query string is decoded and re-escaped.
  expectHtml(
    '<a href="https://example.com/?a=1&amp;b=2">x</a>',
    '<a href="https://example.com/?a=1&amp;b=2">x</a>',
  );
});

// ---------------------------------------------------------------------------
// 5. plainTextFromHtml / stripHtml / escapeHtml / looksLikeHtml / validateLinkUrl
// ---------------------------------------------------------------------------

test('plainTextFromHtml and stripHtml', () => {
  assert.equal(plainTextFromHtml('<b>Hello</b> <i>world</i>'), 'Hello world');
  assert.equal(stripHtml('<b>Hello</b> <i>world</i>'), 'Hello world');
  assert.equal(plainTextFromHtml('&lt;b&gt; &amp; &quot;x&quot; &#33;'), '<b> & "x" !');
  assert.equal(plainTextFromHtml('<b>a<!--x-->b</b>'), 'ab');
  assert.equal(plainTextFromHtml('<tg-emoji emoji-id="1">🔥</tg-emoji> ok'), '🔥 ok');
  assert.equal(plainTextFromHtml('<tg-time unix="1">22:45</tg-time>'), '22:45');
  assert.equal(plainTextFromHtml('a < b'), 'a < b');
  assert.equal(plainTextFromHtml('<pre>a<b</pre>'), 'a<b');
  assert.equal(plainTextFromHtml('<b>x'), 'x');
  assert.equal(plainTextFromHtml(''), '');
  assert.equal(plainTextFromHtml(null), '');
  assert.equal(plainTextFromHtml(undefined), '');
  // Lenient preview helper: unknown tags are stripped, content kept.
  assert.equal(plainTextFromHtml('<script>alert(1)</script>'), 'alert(1)');
  // Consistency with normalizeHtml plainText.
  const html = '<b>a &amp; b</b> <a href="https://x.test">link</a>';
  const normalized = expectOk(normalizeHtml(html));
  assert.equal(plainTextFromHtml(normalized.html), normalized.plainText);
});

test('escapeHtml escapes &, <, > only', () => {
  assert.equal(escapeHtml('<b>& "quote"</b>'), '&lt;b&gt;&amp; "quote"&lt;/b&gt;');
  assert.equal(escapeHtml(''), '');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml('😀'), '😀');
});

test('looksLikeHtml detects supported tags only', () => {
  assert.equal(looksLikeHtml('<b>x</b>'), true);
  assert.equal(looksLikeHtml('<tg-emoji emoji-id="1">🔥</tg-emoji>'), true);
  assert.equal(looksLikeHtml('<a href="https://x.test">x</a>'), true);
  assert.equal(looksLikeHtml('plain text'), false);
  assert.equal(looksLikeHtml('1 < 2'), false);
  assert.equal(looksLikeHtml('<script>x</script>'), false);
  assert.equal(looksLikeHtml(null), false);
});

test('validateLinkUrl (shared helper) accepts only http/https/tg and normalises', () => {
  assert.deepEqual(validateLinkUrl('https://example.com'), {
    ok: true,
    url: 'https://example.com',
    scheme: 'https',
  });
  assert.equal(validateLinkUrl('HTTP://Example.com/X').url, 'http://Example.com/X');
  assert.equal(validateLinkUrl('tg://user?id=1').url, 'tg://user?id=1');
  assert.equal(validateLinkUrl('TG://user?id=1').url, 'tg://user?id=1');
  assert.equal(validateLinkUrl('https://[2001:db8::1]:443/p').ok, true);
  assert.equal(validateLinkUrl('https://user:pass@example.com:443/').ok, true);
  assert.equal(validateLinkUrl(' https://example.com ').url, 'https://example.com');
  for (const bad of [
    '',
    '   ',
    'example.com',
    '//example.com',
    'http:example.com',
    'https://',
    'https:///path',
    'https://example.com:99999',
    'https://example.com:abc',
    'https://[::1',
    'https://exa mple.com',
    'https://example.com/a"b',
    'https://example.com/a<b',
    'https://example.com/a\\b',
    'https://example.com/a\nb',
    'javascript:alert(1)',
    'data:text/html,x',
    'vbscript:x',
    'file:///etc/passwd',
    'mailto:a@b.c',
    'tg:',
    'tg://',
    'tg:///x',
    'tg:user?id=1',
    'https://example.com/\uD800',
    123,
    null,
  ]) {
    assert.equal(validateLinkUrl(bad).ok, false, `expected rejection for ${String(bad)}`);
  }
});

// ---------------------------------------------------------------------------
// 6. postTime
// ---------------------------------------------------------------------------

test('time: normalizeTzOffset', () => {
  assert.equal(normalizeTzOffset(undefined), 180);
  assert.equal(normalizeTzOffset(null), 180);
  assert.equal(normalizeTzOffset(''), 180);
  assert.equal(normalizeTzOffset('abc'), 180);
  assert.equal(normalizeTzOffset(NaN), 180);
  assert.equal(normalizeTzOffset(Infinity), 180);
  assert.equal(normalizeTzOffset(180), 180);
  assert.equal(normalizeTzOffset('240'), 240);
  assert.equal(normalizeTzOffset(-300), -300);
  assert.equal(normalizeTzOffset(330), 330);
  assert.equal(normalizeTzOffset(345), 345);
  assert.equal(normalizeTzOffset(0), 0);
  assert.equal(Object.is(normalizeTzOffset(-0), 0), true);
  assert.equal(normalizeTzOffset(180.4), 180);
  assert.equal(normalizeTzOffset(180.6), 181);
  assert.equal(normalizeTzOffset(900), 180);
  assert.equal(normalizeTzOffset(-800), 180);
  assert.equal(normalizeTzOffset(840), 840);
  assert.equal(normalizeTzOffset(-720), -720);
});

test('time: formatTzLabel', () => {
  assert.equal(formatTzLabel(180), 'UTC+3');
  assert.equal(formatTzLabel(0), 'UTC+0');
  assert.equal(formatTzLabel(-240), 'UTC-4');
  assert.equal(formatTzLabel(330), 'UTC+5:30');
  assert.equal(formatTzLabel(345), 'UTC+5:45');
  assert.equal(formatTzLabel(840), 'UTC+14');
  assert.equal(formatTzLabel(-720), 'UTC-12');
  assert.equal(formatTzLabel(undefined), 'UTC+3');
  assert.equal(formatTzLabel(99999), 'UTC+3');
});

test('time: formatLocalDateTime', () => {
  assert.equal(formatLocalDateTime(0, 0), '01.01.1970 00:00');
  assert.equal(formatLocalDateTime(0, 180), '01.01.1970 03:00');
  assert.equal(formatLocalDateTime(1700000000, 180), '15.11.2023 01:13');
  assert.equal(formatLocalDateTime(1700000000, 0), '14.11.2023 22:13');
  assert.equal(formatLocalDateTime(1700000000, -300), '14.11.2023 17:13');
  assert.equal(formatLocalDateTime(1700000000, 330), '15.11.2023 03:43');
  assert.equal(formatLocalDateTime(null, 0), '');
  assert.equal(formatLocalDateTime(undefined, 0), '');
  assert.equal(formatLocalDateTime('', 0), '');
  assert.equal(formatLocalDateTime(true, 0), '');
  assert.equal(formatLocalDateTime('abc', 0), '');
  assert.equal(formatLocalDateTime(NOW, 180), '25.12.2026 12:00');
});

test('time: parseScheduleText full date DD.MM.YYYY HH:MM', () => {
  // Local 15:30 UTC+3 -> 12:30 UTC.
  const r = expectOk(parseScheduleText('25.12.2026 15:30', 180, NOW));
  assert.equal(r.scheduledAt, utcSeconds(2026, 12, 25, 12, 30));
  assert.equal(formatLocalDateTime(r.scheduledAt, 180), '25.12.2026 15:30');
  // Lenient leading zeros and comma separator.
  const r2 = expectOk(parseScheduleText('5.1.2027, 9:05', 180, NOW));
  assert.equal(r2.scheduledAt, utcSeconds(2027, 1, 5, 6, 5));
  assert.equal(formatLocalDateTime(r2.scheduledAt, 180), '05.01.2027 09:05');
  // Exactly now + 60 s is allowed.
  const r3 = expectOk(parseScheduleText('25.12.2026 12:01', 180, NOW));
  assert.equal(r3.scheduledAt, NOW + 60);
});

test('time: parseScheduleText full date validation and window', () => {
  expectFail(parseScheduleText('', 180, NOW), /Укажите дату и время/);
  expectFail(parseScheduleText('   ', 180, NOW), /Укажите дату и время/);
  expectFail(parseScheduleText(null, 180, NOW), /Укажите дату и время/);
  expectFail(parseScheduleText('бла', 180, NOW), /Не удалось разобрать/);
  expectFail(parseScheduleText('25.12.2026', 180, NOW), /Не удалось разобрать/);
  expectFail(parseScheduleText('25.12 2026 10:00', 180, NOW), /Не удалось разобрать/);
  expectFail(parseScheduleText('10:00 25.12.2026', 180, NOW), /Не удалось разобрать/);
  expectFail(parseScheduleText('31.02.2027 10:00', 180, NOW), /не существует/);
  expectFail(parseScheduleText('29.02.2027 10:00', 180, NOW), /не существует/);
  expectFail(parseScheduleText('25.13.2026 10:00', 180, NOW), /не существует/);
  expectFail(parseScheduleText('00.12.2026 10:00', 180, NOW), /не существует/);
  expectFail(parseScheduleText('25.12.2026 24:00', 180, NOW), /не существует/);
  expectFail(parseScheduleText('25.12.2026 10:60', 180, NOW), /не существует/);
  // Leap day valid when the reference date is close enough.
  const nearLeap = utcSeconds(2027, 12, 1, 9, 0);
  const leap = expectOk(parseScheduleText('29.02.2028 10:00', 180, nearLeap));
  assert.equal(leap.scheduledAt, utcSeconds(2028, 2, 29, 7, 0));
  // Past and too-soon.
  expectFail(parseScheduleText('24.12.2026 10:00', 180, NOW), /уже прошло/);
  expectFail(parseScheduleText('25.12.2026 12:00', 180, NOW), /уже прошло/);
  const almostNow = NOW - 30; // local 11:59:30
  expectFail(parseScheduleText('25.12.2026 12:00', 180, almostNow), /не раньше чем через минуту/);
  // Max 365 days boundary (local 12:00 exactly 365 days ahead from local 12:00).
  const maxOk = expectOk(parseScheduleText('25.12.2027 12:00', 180, NOW));
  assert.equal(maxOk.scheduledAt, NOW + MAX_SCHEDULE_AHEAD_SECONDS);
  expectFail(parseScheduleText('25.12.2027 12:01', 180, NOW), /не более чем на 365 дней/);
  expectFail(parseScheduleText('01.01.2030 10:00', 180, NOW), /не более чем на 365 дней/);
});

test('time: parseScheduleText DD.MM HH:MM (current year, no auto-roll)', () => {
  // NOW is 2026-12-25 12:00 local (UTC+3).
  const r = expectOk(parseScheduleText('26.12 10:00', 180, NOW));
  assert.equal(r.scheduledAt, utcSeconds(2026, 12, 26, 7, 0));
  assert.equal(formatLocalDateTime(r.scheduledAt, 180), '26.12.2026 10:00');

  const todayLater = expectOk(parseScheduleText('25.12 13:00', 180, NOW));
  assert.equal(todayLater.scheduledAt, utcSeconds(2026, 12, 25, 10, 0));

  const todayMin = expectOk(parseScheduleText('25.12 12:01', 180, NOW));
  assert.equal(todayMin.scheduledAt, NOW + 60);

  // Past date in the current year is rejected, not rolled to next year.
  expectFail(parseScheduleText('25.12 12:00', 180, NOW), /уже прошло/);
  expectFail(parseScheduleText('24.12 10:00', 180, NOW), /уже прошло/);
  expectFail(parseScheduleText('01.01 10:00', 180, NOW), /укажите дату полностью/);
  // Impossible date with the current year.
  expectFail(parseScheduleText('30.02 10:00', 180, NOW), /не существует/);
  expectFail(parseScheduleText('31.04 10:00', 180, NOW), /не существует/);
  expectFail(parseScheduleText('25.12 24:00', 180, NOW), /не существует/);
});

test('time: parseScheduleText HH:MM (next occurrence)', () => {
  // NOW local 12:00:00.
  const plus60 = expectOk(parseScheduleText('12:01', 180, NOW));
  assert.equal(plus60.scheduledAt, NOW + 60);

  const laterToday = expectOk(parseScheduleText('13:00', 180, NOW));
  assert.equal(laterToday.scheduledAt, utcSeconds(2026, 12, 25, 10, 0));

  const latestToday = expectOk(parseScheduleText('23:59', 180, NOW));
  assert.equal(latestToday.scheduledAt, utcSeconds(2026, 12, 25, 20, 59));

  // Same minute/earlier -> tomorrow at that local time.
  const sameMinute = expectOk(parseScheduleText('12:00', 180, NOW));
  assert.equal(sameMinute.scheduledAt, NOW + 86400);
  const midnight = expectOk(parseScheduleText('00:00', 180, NOW));
  assert.equal(midnight.scheduledAt, utcSeconds(2026, 12, 25, 21, 0)); // 26.12 00:00 local
  assert.equal(formatLocalDateTime(midnight.scheduledAt, 180), '26.12.2026 00:00');
  const morning = expectOk(parseScheduleText('9:05', 180, NOW));
  assert.equal(morning.scheduledAt, utcSeconds(2026, 12, 26, 6, 5));
  assert.equal(formatLocalDateTime(morning.scheduledAt, 180), '26.12.2026 09:05');

  // Near midnight: 23:58:30 local + "00:00" -> tomorrow 00:00 is 90 s away, ok.
  const nearMidnightOk = utcSeconds(2026, 12, 25, 20, 58, 30);
  const okMidnight = expectOk(parseScheduleText('00:00', 180, nearMidnightOk));
  assert.equal(okMidnight.scheduledAt, utcSeconds(2026, 12, 25, 21, 0));

  // 23:59:30 local + "00:00" -> next occurrence is 30 s away (< 60 s lead).
  const nearMidnightTooSoon = utcSeconds(2026, 12, 25, 20, 59, 30);
  expectFail(parseScheduleText('00:00', 180, nearMidnightTooSoon), /не раньше чем через минуту/);

  // 12:00:30 local: "12:00" already passed -> tomorrow; "12:01" is only 30 s
  // away (< 60 s lead) -> error, not a silent jump to tomorrow; "12:02" -> ok.
  const plusSeconds = utcSeconds(2026, 12, 25, 9, 0, 30); // local 12:00:30
  assert.equal(
    expectOk(parseScheduleText('12:00', 180, plusSeconds)).scheduledAt,
    utcSeconds(2026, 12, 26, 9, 0),
  );
  expectFail(parseScheduleText('12:01', 180, plusSeconds), /не раньше чем через минуту/);
  assert.equal(
    expectOk(parseScheduleText('12:02', 180, plusSeconds)).scheduledAt,
    utcSeconds(2026, 12, 25, 9, 2),
  );

  // Invalid clock times.
  expectFail(parseScheduleText('24:00', 180, NOW), /не существует/);
  expectFail(parseScheduleText('12:60', 180, NOW), /не существует/);
  expectFail(parseScheduleText('12', 180, NOW), /Не удалось разобрать/);
  expectFail(parseScheduleText('12:5', 180, NOW), /Не удалось разобрать/);
});

test('time: parseScheduleText honours timezone offsets', () => {
  // local 15:00 -> UTC = 15:00 - offset.
  assert.equal(expectOk(parseScheduleText('25.12 15:00', 0, NOW)).scheduledAt, utcSeconds(2026, 12, 25, 15, 0));
  assert.equal(expectOk(parseScheduleText('25.12 15:00', 180, NOW)).scheduledAt, utcSeconds(2026, 12, 25, 12, 0));
  assert.equal(expectOk(parseScheduleText('25.12 15:00', -300, NOW)).scheduledAt, utcSeconds(2026, 12, 25, 20, 0));
  assert.equal(expectOk(parseScheduleText('25.12 15:00', 330, NOW)).scheduledAt, utcSeconds(2026, 12, 25, 9, 30));
  // Invalid offsets fall back to UTC+3.
  assert.equal(expectOk(parseScheduleText('25.12 15:00', 99999, NOW)).scheduledAt, utcSeconds(2026, 12, 25, 12, 0));
  // HH:MM local day boundary differs per timezone: 23:00 UTC is already
  // 02:00 next day at UTC+3.
  const lateUtc = utcSeconds(2026, 12, 25, 23, 0);
  assert.equal(expectOk(parseScheduleText('02:30', 180, lateUtc)).scheduledAt, utcSeconds(2026, 12, 25, 23, 30));
});

test('time: parseScheduleText without nowSeconds uses the current clock', () => {
  const far = parseScheduleText('01.01.2099 10:00', 180);
  expectFail(far, /не более чем на 365 дней/);
  const now = Math.floor(Date.now() / 1000);
  const hh = new Date((now + 180 * 60) * 1000).getUTCHours();
  const mm = new Date((now + 180 * 60) * 1000).getUTCMinutes();
  const input = `${String((hh + 2) % 24).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  const r = expectOk(parseScheduleText(input, 180));
  assert.ok(r.scheduledAt >= now + 60);
  assert.ok(r.scheduledAt <= now + 2 * 3600 + 120);
});

test('time: quickScheduleTarget', () => {
  const nowWithSeconds = utcSeconds(2026, 12, 25, 9, 0, 30);
  // now + 15m = 12:15:30 local -> rounded up to 12:16 local = 09:16 UTC.
  assert.equal(expectOk(quickScheduleTarget('15m', 180, nowWithSeconds)).scheduledAt, utcSeconds(2026, 12, 25, 9, 16, 0));
  assert.equal(expectOk(quickScheduleTarget('1h', 180, nowWithSeconds)).scheduledAt, utcSeconds(2026, 12, 25, 10, 1, 0));
  assert.equal(expectOk(quickScheduleTarget('3h', 180, nowWithSeconds)).scheduledAt, utcSeconds(2026, 12, 25, 12, 1, 0));
  assert.equal(
    expectOk(quickScheduleTarget('tomorrow10', 180, nowWithSeconds)).scheduledAt,
    utcSeconds(2026, 12, 26, 7, 0),
  );
  assert.equal(
    formatLocalDateTime(quickScheduleTarget('15m', 180, nowWithSeconds).scheduledAt, 180),
    '25.12.2026 12:16',
  );
  // Whole-minute now does not round up.
  assert.equal(expectOk(quickScheduleTarget('15m', 180, NOW)).scheduledAt, utcSeconds(2026, 12, 25, 9, 15, 0));
  assert.equal(expectOk(quickScheduleTarget('tomorrow10', 180, NOW)).scheduledAt, utcSeconds(2026, 12, 26, 7, 0));
  // Half-hour timezone: tomorrow 10:00 at UTC+5:30 = 04:30 UTC.
  assert.equal(expectOk(quickScheduleTarget('tomorrow10', 330, NOW)).scheduledAt, utcSeconds(2026, 12, 26, 4, 30));
  // 23:30 local: "tomorrow 10:00" is still the next local calendar day.
  const lateLocal = utcSeconds(2026, 12, 25, 20, 30); // 23:30 UTC+3
  assert.equal(expectOk(quickScheduleTarget('tomorrow10', 180, lateLocal)).scheduledAt, utcSeconds(2026, 12, 26, 7, 0));
  // All quick targets are within the allowed window.
  for (const kind of QUICK_SCHEDULE_KINDS) {
    const target = quickScheduleTarget(kind, 180, NOW);
    expectOk(target);
    assert.ok(target.scheduledAt >= NOW + MIN_SCHEDULE_LEAD_SECONDS);
    assert.ok(target.scheduledAt <= NOW + MAX_SCHEDULE_AHEAD_SECONDS);
  }
  expectFail(quickScheduleTarget('2h', 180, NOW), /Неизвестный вариант/);
  expectFail(quickScheduleTarget('', 180, NOW), /Неизвестный вариант/);
  expectFail(quickScheduleTarget(null, 180, NOW), /Неизвестный вариант/);
});

// ---------------------------------------------------------------------------
// 7. postingRules
// ---------------------------------------------------------------------------

test('buttons: validateButtonText', () => {
  assert.deepEqual(validateButtonText('  Открыть  '), { ok: true, value: 'Открыть', error: null });
  assert.equal(validateButtonText('🔥').value, '🔥');
  assert.equal(validateButtonText('a'.repeat(64)).ok, true);
  assert.equal(validateButtonText('🔥'.repeat(32)).ok, true); // 64 UTF-16 units
  expectFail(validateButtonText('a'.repeat(65)), /слишком длинное/);
  expectFail(validateButtonText('🔥'.repeat(33)), /слишком длинное/);
  expectFail(validateButtonText(''), /Укажите название кнопки/);
  expectFail(validateButtonText('   '), /Укажите название кнопки/);
  expectFail(validateButtonText(null), /должно быть текстом/);
  expectFail(validateButtonText(42), /должно быть текстом/);
  expectFail(validateButtonText('a\nb'), /переносы строк/);
  expectFail(validateButtonText('a\rb'), /переносы строк/);
  expectFail(validateButtonText('a\tb'), /переносы строк/);
  expectFail(validateButtonText('a\u0000b'), /переносы строк/);
  expectFail(validateButtonText('a\u007fb'), /переносы строк/);
  expectFail(validateButtonText('a\u0085b'), /переносы строк/);
  expectFail(validateButtonText('a\u2028b'), /переносы строк/);
  expectFail(validateButtonText('a\u2029b'), /переносы строк/);
  expectFail(validateButtonText('a\uD800b'), /некорректные символы/);
  expectFail(validateButtonText('<b>'), /символы < и >/);
  expectFail(validateButtonText('a>b'), /символы < и >/);
  // Emoji / unicode text is allowed.
  assert.equal(validateButtonText('Читать пост →').ok, true);
});

test('buttons: validateButtonUrl', () => {
  assert.deepEqual(validateButtonUrl('https://example.com'), {
    ok: true,
    value: 'https://example.com',
    error: null,
  });
  assert.equal(validateButtonUrl('https://t.me/Voronin_PR').value, 'https://t.me/Voronin_PR');
  assert.equal(validateButtonUrl('HTTPS://Example.COM/Path?x=1').value, 'https://Example.COM/Path?x=1');
  assert.equal(validateButtonUrl('http://example.com:8080/a?b=1#c').ok, true);
  assert.equal(validateButtonUrl('https://user:pass@example.com:443/').ok, true);
  assert.equal(validateButtonUrl('https://[2001:db8::1]:443/').ok, true);
  assert.equal(validateButtonUrl('https://example.com/?a=1&b=2').value, 'https://example.com/?a=1&b=2');
  assert.equal(validateButtonUrl('https://example.com/?q=Привет').ok, true);
  assert.equal(validateButtonUrl('tg://user?id=123').value, 'tg://user?id=123');
  assert.equal(validateButtonUrl('TG://user?id=123').value, 'tg://user?id=123');
  assert.equal(validateButtonUrl('https://example.com/').ok, true);
  assert.equal(validateButtonUrl('  https://example.com  ').value, 'https://example.com');

  const tooLong = `https://example.com/${'a'.repeat(2000 - 'https://example.com/'.length)}`;
  assert.equal(tooLong.length, 2000);
  assert.equal(validateButtonUrl(tooLong).ok, true);
  expectFail(validateButtonUrl(`${tooLong}a`), /слишком длинная: максимум 2000/);

  const invalid = [
    ['', /Укажите ссылку для кнопки/],
    ['   ', /Укажите ссылку для кнопки/],
    [null, /должна быть текстом/],
    [123, /должна быть текстом/],
    ['example.com', /http:\/\/, https:\/\/ или tg:\/\//],
    ['//example.com', /http:\/\/, https:\/\/ или tg:\/\//],
    ['/relative', /http:\/\/, https:\/\/ или tg:\/\//],
    ['http:example.com', /Некорректная ссылка/],
    ['https://', /Некорректная ссылка/],
    ['https:///path', /Некорректная ссылка/],
    ['https://example.com:99999', /Некорректная ссылка/],
    ['https://example.com:0', /Некорректная ссылка/],
    ['https://example.com:abc', /Некорректная ссылка/],
    ['https://[::1', /Некорректная ссылка/],
    ['https://[::1]x', /Некорректная ссылка/],
    ['tg:user?id=1', /Некорректная ссылка tg:\/\//],
    ['tg://', /Некорректная ссылка tg:\/\//],
    ['tg:///x', /Некорректная ссылка tg:\/\//],
    ['javascript:alert(1)', /http:\/\/, https:\/\/ или tg:\/\//],
    ['JaVaScRiPt:alert(1)', /http:\/\/, https:\/\/ или tg:\/\//],
    ['data:text/html,x', /http:\/\/, https:\/\/ или tg:\/\//],
    ['vbscript:x', /http:\/\/, https:\/\/ или tg:\/\//],
    ['file:///etc/passwd', /http:\/\/, https:\/\/ или tg:\/\//],
    ['mailto:a@b.c', /http:\/\/, https:\/\/ или tg:\/\//],
    ['https://exa mple.com', /пробелы и управляющие/],
    ['https://example.com/a\nb', /пробелы и управляющие/],
    ['https://example.com/a\tb', /пробелы и управляющие/],
    ['https://example.com/a"b', /недопустимые символы/],
    ["https://example.com/a'b", /недопустимые символы/],
    ['https://example.com/a<b', /недопустимые символы/],
    ['https://example.com/a>b', /недопустимые символы/],
    ['https://example.com/a\\b', /недопустимые символы/],
    ['https://example.com/a`b', /недопустимые символы/],
    ['https://example.com/a{b', /недопустимые символы/],
    ['https://example.com/a|b', /недопустимые символы/],
    ['https://example.com/\uD800', /некорректные символы/],
  ];
  for (const [raw, pattern] of invalid) {
    expectFail(validateButtonUrl(raw), pattern);
  }
});

test('buttons: normalizeButtonStyle', () => {
  assert.equal(normalizeButtonStyle('primary'), 'primary');
  assert.equal(normalizeButtonStyle('success'), 'success');
  assert.equal(normalizeButtonStyle('danger'), 'danger');
  assert.equal(normalizeButtonStyle(' SUCCESS '), 'success');
  assert.equal(normalizeButtonStyle('PRIMARY'), 'primary');
  assert.equal(normalizeButtonStyle('blue'), null);
  assert.equal(normalizeButtonStyle(''), null);
  assert.equal(normalizeButtonStyle(null), null);
  assert.equal(normalizeButtonStyle(undefined), null);
  assert.equal(normalizeButtonStyle(1), null);
  assert.equal(normalizeButtonStyle(true), null);
});

test('buttons: validateButton', () => {
  const good = validateButton({ text: '  Кнопка  ', url: 'https://example.com', style: 'success' });
  assert.deepEqual(good, {
    ok: true,
    value: { text: 'Кнопка', url: 'https://example.com', style: 'success' },
    error: null,
  });
  const noStyle = validateButton({ text: 'Кнопка', url: 'https://example.com', style: 'blue', extra: 1 });
  assert.deepEqual(noStyle.value, { text: 'Кнопка', url: 'https://example.com' });
  assert.equal(Object.prototype.hasOwnProperty.call(noStyle.value, 'style'), false);
  assert.equal(validateButton({ text: 'x', url: 'https://x.test', style: 'DANGER' }).value.style, 'danger');
  expectFail(validateButton({ text: '', url: 'https://x.test' }), /Укажите название кнопки/);
  expectFail(validateButton({ text: 'ok', url: 'javascript:alert(1)' }), /http:\/\/, https:\/\/ или tg:\/\//);
  expectFail(validateButton({ text: 'ok' }), /Укажите ссылку для кнопки/);
  expectFail(validateButton(null), /Кнопка должна быть объектом/);
  expectFail(validateButton('x'), /Кнопка должна быть объектом/);
  expectFail(validateButton([]), /Кнопка должна быть объектом/);
  // Output only contains text/url/style.
  assert.deepEqual(Object.keys(good.value).sort(), ['style', 'text', 'url']);
});

test('buttons: buildInlineKeyboard — rows, styles, invalid buttons, max 5', () => {
  assert.deepEqual(buildInlineKeyboard([]), { inline_keyboard: [] });
  assert.deepEqual(buildInlineKeyboard(null), { inline_keyboard: [] });
  assert.deepEqual(buildInlineKeyboard('nope'), { inline_keyboard: [] });
  assert.deepEqual(buildInlineKeyboard({}), { inline_keyboard: [] });

  const two = buildInlineKeyboard([
    { text: 'Первая', url: 'https://a.test', style: 'primary' },
    { text: 'Вторая', url: 'https://b.test', style: 'success' },
  ]);
  assert.deepEqual(two, {
    inline_keyboard: [
      [{ text: 'Первая', url: 'https://a.test', style: 'primary' }],
      [{ text: 'Вторая', url: 'https://b.test', style: 'success' }],
    ],
  });
  assert.equal(two.inline_keyboard.length, 2);
  assert.ok(two.inline_keyboard.every((row) => row.length === 1), 'one button per row');

  const three = buildInlineKeyboard([
    { text: 'a', url: 'https://a.test', style: 'danger' },
    { text: 'b', url: 'https://b.test', style: 'blue' },
    { text: 'c', url: 'https://c.test', style: 123 },
  ]);
  assert.deepEqual(three.inline_keyboard, [
    [{ text: 'a', url: 'https://a.test', style: 'danger' }],
    [{ text: 'b', url: 'https://b.test' }],
    [{ text: 'c', url: 'https://c.test' }],
  ]);

  const withInvalid = buildInlineKeyboard([
    { text: '', url: 'https://a.test' },
    { text: 'bad url', url: 'javascript:alert(1)' },
    { text: '<bad>', url: 'https://a.test' },
    { text: 'ok', url: 'https://ok.test' },
  ]);
  assert.deepEqual(withInvalid.inline_keyboard, [
    [{ text: 'ok', url: 'https://ok.test' }],
  ]);

  const many = Array.from({ length: 7 }, (_, i) => ({
    text: `b${i + 1}`,
    url: `https://example.com/${i + 1}`,
  }));
  const capped = buildInlineKeyboard(many);
  assert.equal(capped.inline_keyboard.length, 5);
  assert.deepEqual(
    capped.inline_keyboard.map((row) => row[0].text),
    ['b1', 'b2', 'b3', 'b4', 'b5'],
  );

  // Invalid entries do not consume the cap of 5 valid buttons.
  const withInvalidBefore = buildInlineKeyboard([
    { text: '', url: 'https://x.test' },
    { text: 'x', url: 'javascript:alert(1)' },
    ...many,
  ]);
  assert.equal(withInvalidBefore.inline_keyboard.length, 5);
  assert.deepEqual(
    withInvalidBefore.inline_keyboard.map((row) => row[0].text),
    ['b1', 'b2', 'b3', 'b4', 'b5'],
  );

  // Invalid URL is normalised before being placed into the keyboard.
  const normalised = buildInlineKeyboard([
    { text: 'site', url: '  HTTPS://Example.com/Path  ' },
  ]);
  assert.deepEqual(normalised.inline_keyboard, [
    [{ text: 'site', url: 'https://Example.com/Path' }],
  ]);
});

test('buttons: buildInlineKeyboardOrNull and hasValidButtons', () => {
  assert.equal(buildInlineKeyboardOrNull([]), null);
  assert.equal(buildInlineKeyboardOrNull([{ text: 'x', url: 'javascript:alert(1)' }]), null);
  assert.deepEqual(buildInlineKeyboardOrNull([{ text: 'ok', url: 'https://x.test' }]), {
    inline_keyboard: [[{ text: 'ok', url: 'https://x.test' }]],
  });
  assert.equal(hasValidButtons([]), false);
  assert.equal(hasValidButtons([{ text: '', url: 'https://x.test' }]), false);
  assert.equal(hasValidButtons([{ text: 'ok', url: 'https://x.test' }]), true);
});

test('buttons: URL safety matches HTML link safety for common vectors', () => {
  const vectors = [
    'https://example.com',
    'http://example.com',
    'tg://user?id=1',
    'javascript:alert(1)',
    'data:text/html,x',
    'vbscript:x',
    'file:///etc/passwd',
    '//evil.test',
    '/relative',
    'mailto:a@b.c',
    'https://example.com/?a=1&b=2',
    'https://example.com/a b',
  ];
  for (const url of vectors) {
    const link = validateLinkUrl(url);
    const button = validateButtonUrl(url);
    assert.equal(button.ok, link.ok, `button/link disagreement for ${url}`);
    if (link.ok) assert.equal(button.value, link.url);
  }
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

if (failures.length) {
  console.error(`\n${failures.length} test(s) failed, ${passed} passed.`);
  process.exit(1);
}
console.log(`OK: ${passed} tests passed.`);
