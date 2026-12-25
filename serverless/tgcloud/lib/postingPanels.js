// Pure UI builders for the admin-only channel posting composer.
//
// No sdk imports here: panels are plain data ({ text, reply_markup }) so they
// can be reused by the flow, the scheduled publisher and local unit tests.

import { CONFIG } from './config.js';
import { formatLocalDateTime, formatTzLabel } from './postTime.js';
import { plainTextFromHtml } from './postText.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const COLOR_OPTIONS = [
  { code: 'p', style: 'primary', emoji: '🔵', label: 'Синий' },
  { code: 's', style: 'success', emoji: '🟢', label: 'Зелёный' },
  { code: 'd', style: 'danger', emoji: '🔴', label: 'Красный' },
  { code: 'n', style: null, emoji: '⚪️', label: 'Без цвета' },
];

export function colorOption(code) {
  return COLOR_OPTIONS.find((option) => option.code === code) || null;
}

export function styleLabel(style) {
  const found = COLOR_OPTIONS.find((option) => option.style === (style || null));
  return found ? found.label : 'Без цвета';
}

export const cb = {
  newPost: () => 'p:new',
  list: () => 'p:list',
  open: (id) => `p:open:${id}`,
  editText: (id) => `p:edittext:${id}`,
  editMedia: (id) => `p:editmedia:${id}`,
  addButton: (id) => `p:addbtn:${id}`,
  buttons: (id) => `p:btnmenu:${id}`,
  buttonItem: (id, index) => `p:btnitem:${id}:${index}`,
  buttonField: (id, index, field) => `p:btnfield:${id}:${index}:${field}`,
  buttonDelete: (id, index) => `p:btndelete:${id}:${index}`,
  buttonColor: (id, code) => `p:btncolor:${id}:${code}`,
  buttonBack: (id) => `p:btnback:${id}`,
  preview: (id) => `p:preview:${id}`,
  publish: (id) => `p:publish:${id}`,
  schedule: (id) => `p:schedule:${id}`,
  quickSchedule: (id, kind) => `p:quicksched:${id}:${kind}`,
  customSchedule: (id) => `p:customsched:${id}`,
  back: (id) => `p:back:${id}`,
  cancel: (id) => `p:cancel:${id}`,
  noMedia: (id) => `p:nomedia:${id}`,
  noText: (id) => `p:notext:${id}`,
};

function btn(text, data, style) {
  const button = { text, callback_data: data };
  if (style) button.style = style;
  return button;
}

function urlBtn(text, url, style) {
  const button = { text, url };
  if (style) button.style = style;
  return button;
}

function keyboard(rows) {
  return { inline_keyboard: rows.filter((row) => Array.isArray(row) && row.length > 0) };
}

function panel(text, rows) {
  return { text, reply_markup: keyboard(rows) };
}

function tzSuffix(offsetMinutes) {
  return formatTzLabel(offsetMinutes);
}

function hasMedia(post) {
  return Boolean(post && post.mediaType && post.mediaType !== 'none' && post.mediaFileId);
}

function buttonsCount(post) {
  return Array.isArray(post?.buttons) ? post.buttons.length : 0;
}

function canAddButton(post) {
  return buttonsCount(post) < CONFIG.postingMaxButtons;
}

function truncate(value, max) {
  const text = String(value || '');
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

function snippetFor(post, max = 28) {
  const plain = plainTextFromHtml(post?.textHtml || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return hasMedia(post) ? 'Медиа без текста' : 'Без текста';
  return truncate(plain, max);
}

function statusIcon(status) {
  if (status === 'scheduled') return '🕒';
  if (status === 'failed') return '⚠️';
  if (status === 'publishing') return '⏳';
  if (status === 'published') return '✅';
  if (status === 'cancelled') return '❌';
  return '📝';
}

function statusTitle(status) {
  if (status === 'scheduled') return 'Запланирован';
  if (status === 'failed') return 'Ошибка публикации';
  if (status === 'publishing') return 'Публикуется';
  if (status === 'published') return 'Опубликован';
  if (status === 'cancelled') return 'Отменён';
  return 'Черновик';
}

function scheduleLine(post) {
  if (!post?.scheduledAt) return 'Время публикации будет выбрано при планировании.';
  return `Время публикации: <b>${formatLocalDateTime(post.scheduledAt, post.tzOffsetMinutes)}</b> (${tzSuffix(post.tzOffsetMinutes)}).`;
}

// ---------------------------------------------------------------------------
// Preview / control panel
// ---------------------------------------------------------------------------

export function buildControlPanel(post) {
  const id = post.id;
  const link = post.publishedMessageId ? channelUrl(post.publishedMessageId) : null;
  if (post.status === 'published') {
    const lines = ['<b>✅ Пост опубликован</b>'];
    if (link) lines.push(`<a href="${escapeHtml(link)}">Открыть пост в канале</a>`);
    if (post.emojiStripped) {
      lines.push(
        '<i>Telegram заменил премиум-эмодзи на обычные. Кастомные эмодзи бот может отправлять, если у владельца бота активна подписка Telegram Premium.</i>',
      );
    }
    const rows = [];
    if (link) rows.push([urlBtn('🔗 Открыть пост', link, 'success')]);
    rows.push([btn('➕ Новый пост', cb.newPost(), 'primary'), btn('📋 Мои посты', cb.list())]);
    return panel(lines.join('\n'), rows);
  }

  if (post.status === 'publishing') {
    return panel('<b>⏳ Публикую пост в канал…</b>', [[btn('📋 Мои посты', cb.list())]]);
  }

  if (post.status === 'cancelled') {
    return panel('<b>❌ Публикация отменена</b>', [
      [btn('➕ Новый пост', cb.newPost(), 'primary'), btn('📋 Мои посты', cb.list())],
    ]);
  }

  if (post.status === 'failed') {
    const error = escapeHtml(post.errorText || 'Не удалось опубликовать пост.');
    const rows = [
      [btn('🔁 Повторить', cb.publish(id), 'success')],
      [
        btn('✏️ Изменить текст', cb.editText(id)),
        btn(hasMedia(post) ? '🖼 Изменить медиа' : '🖼 Добавить медиа', cb.editMedia(id)),
      ],
    ];
    if (buttonsCount(post) > 0) rows.push([btn('🎛 Изменить кнопки', cb.buttons(id))]);
    rows.push([btn('❌ Отменить', cb.cancel(id), 'danger')]);
    rows.push([btn('📋 Мои посты', cb.list())]);
    return panel(
      `<b>⚠️ Не удалось опубликовать пост</b>\n<i>${error}</i>\n\nИсправьте текст или медиа и повторите попытку.`,
      rows,
    );
  }

  const rows = [];
  if (post.status === 'scheduled') {
    rows.push([
      btn('✅ Опубликовать сейчас', cb.publish(id), 'success'),
      btn('🕒 Изменить время', cb.schedule(id), 'primary'),
    ]);
  } else {
    rows.push([
      btn('✅ Опубликовать', cb.publish(id), 'success'),
      btn('🕒 Запланировать', cb.schedule(id), 'primary'),
    ]);
  }
  rows.push([
    btn('✏️ Изменить текст', cb.editText(id)),
    btn(hasMedia(post) ? '🖼 Изменить медиа' : '🖼 Добавить медиа', cb.editMedia(id)),
  ]);
  const buttonRow = [];
  if (canAddButton(post)) buttonRow.push(btn('➕ Добавить кнопку', cb.addButton(id), 'primary'));
  if (buttonsCount(post) > 0) buttonRow.push(btn('🎛 Изменить кнопки', cb.buttons(id)));
  if (buttonRow.length) rows.push(buttonRow);
  rows.push([
    btn(
      post.status === 'scheduled' ? '❌ Отменить публикацию' : '❌ Отмена',
      cb.cancel(id),
      'danger',
    ),
  ]);
  rows.push([btn('📋 Мои посты', cb.list())]);

  if (post.status === 'scheduled') {
    const lines = [
      '<b>🕒 Пост запланирован</b>',
      `${scheduleLine(post)}`,
      'До публикации можно изменить текст, медиа, кнопки или время.',
    ];
    return panel(lines.join('\n'), rows);
  }
  const lines = [
    '<b>👀 Предпросмотр поста</b>',
    'Опубликуйте сейчас или запланируйте время. Текст и медиа можно заменить, просто прислав новое сообщение.',
  ];
  return panel(lines.join('\n'), rows);
}

function channelUrl(messageId) {
  // Kept local to avoid importing sdk/repository into the pure panels module.
  // Keep this format in sync with channelPosts.channelPostUrl().
  const id = Number(messageId);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const channel = String(CONFIG.channelId || '').trim();
  if (channel.startsWith('@') && channel.length > 1) {
    return `https://t.me/${channel.slice(1)}/${id}`;
  }
  if (/^-\d+$/.test(channel)) {
    const internal = channel.replace(/^-100/, '');
    if (internal && internal !== channel) return `https://t.me/c/${internal}/${id}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Step prompts
// ---------------------------------------------------------------------------

export function mediaPrompt(post, { note = '' } = {}) {
  const editing = Boolean(post.previewMessageId);
  const title = editing
    ? '<b>🖼 Медиа поста</b>'
    : '<b>Шаг 1 из 4 — медиа</b>';
  const body = editing
    ? 'Пришлите новое изображение (фото), видео или GIF. Если медиа не нужно — нажмите «Без медиа».'
    : 'Пришлите изображение (фото), видео или GIF для поста.\nЕсли медиа не нужно — нажмите «Без медиа».';
  const lines = [title, body];
  if (note) lines.push(`\n⚠️ ${escapeHtml(note)}`);
  const rows = [];
  const top = [btn('Без медиа', cb.noMedia(post.id))];
  if (editing) top.push(btn('⬅️ Назад', cb.back(post.id)));
  rows.push(top);
  rows.push([
    btn('❌ Отмена', editing ? cb.preview(post.id) : cb.cancel(post.id), 'danger'),
  ]);
  return panel(lines.join('\n'), rows);
}

export function textPrompt(post, { note = '' } = {}) {
  const editing = Boolean(post.previewMessageId);
  const maxLength = hasMedia(post)
    ? CONFIG.postingCaptionMaxLength
    : CONFIG.postingTextMaxLength;
  const title = editing ? '<b>✏️ Текст поста</b>' : '<b>Шаг 2 из 4 — текст</b>';
  const lines = [
    title,
    hasMedia(post)
      ? 'Пришлите текст поста (подпись к медиа) — до ' + maxLength + ' символов.'
      : 'Пришлите текст поста — до ' + maxLength + ' символов.',
    '',
    'Поддерживаются HTML-теги: <code>&lt;b&gt;</code> жирный, <code>&lt;i&gt;</code> курсив, <code>&lt;u&gt;</code> подчёркнутый, <code>&lt;s&gt;</code> зачёркнутый, <code>&lt;code&gt;</code> код, <code>&lt;a href="..."&gt;</code> ссылка, <code>&lt;tg-emoji emoji-id="..."&gt;🔥&lt;/tg-emoji&gt;</code> и другие.',
    'Премиум-эмодзи из Telegram и выделение, сделанное в клиенте, тоже переносятся.',
  ];
  if (note) lines.push('', `⚠️ ${escapeHtml(note)}`);
  const rows = [];
  const top = [];
  if (hasMedia(post)) top.push(btn('Без текста', cb.noText(post.id)));
  top.push(btn('⬅️ Назад', cb.back(post.id)));
  rows.push(top);
  rows.push([
    btn('❌ Отмена', editing ? cb.preview(post.id) : cb.cancel(post.id), 'danger'),
  ]);
  return panel(lines.join('\n'), rows);
}

export function buttonTitlePrompt(post, { note = '' } = {}) {
  const draft = post.buttonDraft || {};
  const editing = draft.mode === 'edit';
  const current = editing && Array.isArray(post.buttons) && post.buttons[draft.index]
    ? post.buttons[draft.index]
    : null;
  const lines = ['<b>➕ Кнопка: название</b>'];
  if (current) lines.push(`Сейчас: <b>${escapeHtml(current.text)}</b>`);
  lines.push(
    editing
      ? 'Пришлите новое название кнопки (обычный текст, до 64 символов).'
      : 'Пришлите название кнопки (обычный текст, до 64 символов).',
    'Без HTML-разметки — она нужна только для текста поста.',
  );
  if (note) lines.push('', `⚠️ ${escapeHtml(note)}`);
  return panel(lines.join('\n'), [
    [btn('⬅️ Назад', cb.buttonBack(post.id)), btn('❌ Отмена', cb.preview(post.id))],
  ]);
}

export function buttonUrlPrompt(post, { note = '' } = {}) {
  const draft = post.buttonDraft || {};
  const editing = draft.mode === 'edit';
  const current = editing && draft.index !== null && Array.isArray(post.buttons)
    ? post.buttons[draft.index]
    : null;
  const lines = ['<b>🔗 Кнопка: ссылка</b>'];
  lines.push(`Название: <b>${escapeHtml(draft.text || current?.text || '')}</b>`);
  lines.push(
    editing
      ? 'Пришлите новую ссылку для кнопки (https://, http:// или tg://).'
      : 'Пришлите ссылку для кнопки (https://, http:// или tg://).',
  );
  if (note) lines.push('', `⚠️ ${escapeHtml(note)}`);
  return panel(lines.join('\n'), [
    [btn('⬅️ Назад', cb.buttonBack(post.id)), btn('❌ Отмена', cb.preview(post.id))],
  ]);
}

export function buttonColorPrompt(post, { note = '' } = {}) {
  const draft = post.buttonDraft || {};
  const title = draft.text || '';
  const lines = ['<b>🎨 Кнопка: цвет</b>'];
  lines.push(`Кнопка: <b>${escapeHtml(title)}</b>`);
  lines.push('Выберите цвет кнопки. Он будет виден в опубликованном посте.');
  if (note) lines.push('', `⚠️ ${escapeHtml(note)}`);
  const rows = [
    [btn('🔵 Синий', cb.buttonColor(post.id, 'p'), 'primary'), btn('🟢 Зелёный', cb.buttonColor(post.id, 's'), 'success')],
    [btn('🔴 Красный', cb.buttonColor(post.id, 'd'), 'danger'), btn('⚪️ Без цвета', cb.buttonColor(post.id, 'n'))],
    [btn('⬅️ Назад', cb.buttonBack(post.id)), btn('❌ Отмена', cb.preview(post.id))],
  ];
  return panel(lines.join('\n'), rows);
}

export function schedulePicker(post) {
  const lines = [
    '<b>🕒 Когда опубликовать пост?</b>',
    `Время — по вашему часовому поясу (${tzSuffix(post.tzOffsetMinutes)}).`,
  ];
  return panel(lines.join('\n'), [
    [
      btn('Через 15 минут', cb.quickSchedule(post.id, '15m')),
      btn('Через 1 час', cb.quickSchedule(post.id, '1h')),
    ],
    [
      btn('Через 3 часа', cb.quickSchedule(post.id, '3h')),
      btn('Завтра в 10:00', cb.quickSchedule(post.id, 'tomorrow10')),
    ],
    [btn('📅 Указать дату и время', cb.customSchedule(post.id), 'primary')],
    [btn('⬅️ Назад', cb.back(post.id)), btn('❌ Отмена', cb.preview(post.id), 'danger')],
  ]);
}

export function scheduleInputPrompt(post, { note = '' } = {}) {
  const lines = [
    '<b>📅 Дата и время публикации</b>',
    'Пришлите дату и время в формате <b>ДД.ММ.ГГГГ ЧЧ:ММ</b>, например <b>25.12.2026 18:30</b>.',
    'Можно короче: <b>25.12 18:30</b> или <b>18:30</b> (ближайшее будущее время).',
    `Время — по вашему часовому поясу (${tzSuffix(post.tzOffsetMinutes)}).`,
    'Минимум — через минуту; максимум — через 365 дней.',
  ];
  if (note) lines.push('', `⚠️ ${escapeHtml(note)}`);
  return panel(lines.join('\n'), [
    [btn('⬅️ Назад', cb.back(post.id)), btn('❌ Отмена', cb.preview(post.id), 'danger')],
  ]);
}

// ---------------------------------------------------------------------------
// Buttons manager
// ---------------------------------------------------------------------------

export function buttonsManager(post) {
  const buttons = Array.isArray(post.buttons) ? post.buttons : [];
  const lines = [
    '<b>🎛 Кнопки поста</b>',
    `Добавлено: ${buttons.length} из ${CONFIG.postingMaxButtons}. Нажмите на кнопку, чтобы изменить название, ссылку или цвет.`,
  ];
  const rows = buttons.map((button, index) => [
    btn(`✏️ ${button.text}`, cb.buttonItem(post.id, index)),
  ]);
  if (buttons.length < CONFIG.postingMaxButtons) {
    rows.push([btn('➕ Добавить кнопку', cb.addButton(post.id), 'primary')]);
  }
  rows.push([btn('👁 К предпросмотру', cb.preview(post.id))]);
  return panel(lines.join('\n'), rows);
}

export function buttonItemMenu(post, index) {
  const buttons = Array.isArray(post.buttons) ? post.buttons : [];
  const button = buttons[index];
  if (!button) return buttonsManager(post);
  const lines = [
    `<b>Кнопка «${escapeHtml(button.text)}»</b>`,
    `Ссылка: <code>${escapeHtml(button.url)}</code>`,
    `Цвет: ${escapeHtml(styleLabel(button.style))}`,
  ];
  return panel(lines.join('\n'), [
    [
      btn('✏️ Название', cb.buttonField(post.id, index, 't')),
      btn('🔗 Ссылка', cb.buttonField(post.id, index, 'u')),
    ],
    [
      btn('🎨 Цвет', cb.buttonField(post.id, index, 'c')),
      btn('🗑 Удалить', cb.buttonDelete(post.id, index), 'danger'),
    ],
    [btn('⬅️ К списку кнопок', cb.buttons(post.id))],
    [btn('👁 К предпросмотру', cb.preview(post.id))],
  ]);
}

// ---------------------------------------------------------------------------
// Posts list / notifications
// ---------------------------------------------------------------------------

export function postsList(posts) {
  const list = Array.isArray(posts) ? posts : [];
  if (!list.length) {
    return panel('<b>📋 Постов пока нет</b>\nСоздайте первый пост — он появится здесь.', [
      [btn('➕ Запланировать пост', cb.newPost(), 'primary')],
    ]);
  }
  const lines = ['<b>📋 Ваши посты</b>', 'Нажмите на пост, чтобы открыть предпросмотр и управление.'];
  const rows = [];
  list.slice(0, 12).forEach((post, index) => {
    const time = post.scheduledAt
      ? formatLocalDateTime(post.scheduledAt, post.tzOffsetMinutes)
      : post.status === 'published' && post.publishedAt
        ? formatLocalDateTime(post.publishedAt, post.tzOffsetMinutes)
        : '';
    const label = `${index + 1}. ${statusIcon(post.status)} ${time ? `${time} · ` : ''}${snippetFor(post, 26)}`;
    rows.push([btn(label, cb.open(post.id))]);
    lines.push(
      `${index + 1}. ${statusIcon(post.status)} <b>${escapeHtml(statusTitle(post.status))}</b>${time ? ` · ${time}` : ''} — ${escapeHtml(snippetFor(post, 60))}`,
    );
  });
  if (list.length > 12) lines.push(`…и ещё ${list.length - 12}.`);
  rows.push([
    btn('➕ Новый пост', cb.newPost(), 'primary'),
    btn('🔄 Обновить', cb.list()),
  ]);
  return panel(lines.join('\n'), rows);
}

export function cancelledPanel() {
  return panel('<b>❌ Публикация отменена</b>', [
    [btn('➕ Новый пост', cb.newPost(), 'primary'), btn('📋 Мои посты', cb.list())],
  ]);
}

export function publishedNotice(post) {
  const link = post.publishedMessageId ? channelUrl(post.publishedMessageId) : null;
  const lines = ['<b>✅ Пост опубликован в канале</b>'];
  if (link) lines.push(`<a href="${escapeHtml(link)}">Открыть пост</a>`);
  if (post.emojiStripped) {
    lines.push(
      '<i>Telegram заменил премиум-эмодзи на обычные. Кастомные эмодзи бот может отправлять, если у владельца бота активна подписка Telegram Premium.</i>',
    );
  }
  const rows = [];
  if (link) rows.push([urlBtn('🔗 Открыть пост', link, 'success')]);
  rows.push([btn('➕ Новый пост', cb.newPost(), 'primary'), btn('📋 Мои посты', cb.list())]);
  return panel(lines.join('\n'), rows);
}

export function failedNotice(post) {
  const lines = ['<b>⚠️ Не удалось опубликовать пост</b>'];
  if (post.scheduledAt) {
    lines.push(
      `Публикация была запланирована на <b>${formatLocalDateTime(post.scheduledAt, post.tzOffsetMinutes)}</b> (${tzSuffix(post.tzOffsetMinutes)}).`,
    );
  }
  lines.push(`<i>${escapeHtml(post.errorText || 'Неизвестная ошибка')}</i>`);
  return panel(lines.join('\n'), [
    [btn('🔁 Повторить', cb.publish(post.id), 'success')],
    [btn('✏️ Открыть и изменить', cb.open(post.id)), btn('❌ Отменить', cb.cancel(post.id), 'danger')],
    [btn('📋 Мои посты', cb.list())],
  ]);
}

export function staleNotice(post) {
  return failedNotice(post);
}

export function listButton() {
  return btn('📋 Мои посты', cb.list());
}

export function mediaTypeLabel(mediaType) {
  if (mediaType === 'photo') return 'фото';
  if (mediaType === 'video') return 'видео';
  if (mediaType === 'animation') return 'GIF';
  return 'текст';
}
