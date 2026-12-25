// Pure scheduling-time helpers for admin channel posts.
//
// No platform/SDK imports: usable from the V8 isolate and from Node tests.
//
// Timezone model: fixed offset in minutes east of UTC, default UTC+3 (180,
// Samara/Moscow). The Mini App sends `-new Date().getTimezoneOffset()`, so the
// same integer is used everywhere. No DST handling (fixed offset), which is
// intentional: the admin chooses the wall-clock time in their own timezone.

export const DEFAULT_TZ_OFFSET_MINUTES = 180;
export const MIN_TZ_OFFSET_MINUTES = -720; // UTC-12:00
export const MAX_TZ_OFFSET_MINUTES = 840; // UTC+14:00
export const MIN_SCHEDULE_LEAD_SECONDS = 60;
export const MAX_SCHEDULE_DAYS = 365;
export const MAX_SCHEDULE_AHEAD_SECONDS = MAX_SCHEDULE_DAYS * 86400;

export const QUICK_SCHEDULE_KINDS = Object.freeze(['15m', '1h', '3h', 'tomorrow10']);
export const QUICK_SCHEDULE_LABELS = Object.freeze({
  '15m': 'Через 15 минут',
  '1h': 'Через 1 час',
  '3h': 'Через 3 часа',
  tomorrow10: 'Завтра в 10:00',
});

function toFiniteInt(value) {
  let number;
  if (typeof value === 'number') number = value;
  else if (typeof value === 'string' && value.trim() !== '') number = Number(value.trim());
  else return null;
  if (!Number.isFinite(number)) return null;
  return Math.round(number);
}

function resolveNow(nowSeconds) {
  if (nowSeconds === null || nowSeconds === undefined || nowSeconds === '') {
    return Math.floor(Date.now() / 1000);
  }
  const value = toFiniteInt(nowSeconds);
  if (value === null) return Math.floor(Date.now() / 1000);
  return value;
}

// Normalise an arbitrary client value to a supported fixed offset. Anything
// missing, non-numeric, or outside [-720, 840] falls back to the default 180.
export function normalizeTzOffset(value) {
  const offset = toFiniteInt(value);
  if (offset === null) return DEFAULT_TZ_OFFSET_MINUTES;
  if (offset < MIN_TZ_OFFSET_MINUTES || offset > MAX_TZ_OFFSET_MINUTES) {
    return DEFAULT_TZ_OFFSET_MINUTES;
  }
  return offset === 0 ? 0 : offset;
}

// Human-readable label for the admin UI: "UTC+3", "UTC+5:30", "UTC-4".
export function formatTzLabel(offsetMinutes) {
  const offset = normalizeTzOffset(offsetMinutes);
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  const mm = String(minutes).padStart(2, '0');
  return minutes === 0 ? `UTC${sign}${hours}` : `UTC${sign}${hours}:${mm}`;
}

function localDateParts(epochSeconds, offsetMinutes) {
  const shifted = (Math.floor(epochSeconds) + offsetMinutes * 60) * 1000;
  const date = new Date(shifted);
  if (Number.isNaN(date.getTime())) return null;
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
  };
}

// Format an epoch as local wall-clock time in the chosen fixed-offset zone:
// "DD.MM.YYYY HH:MM". Returns '' for non-finite input.
export function formatLocalDateTime(epochSeconds, offsetMinutes) {
  if (
    epochSeconds === null ||
    epochSeconds === undefined ||
    epochSeconds === '' ||
    typeof epochSeconds === 'boolean'
  ) {
    return '';
  }
  const seconds = Number(epochSeconds);
  if (!Number.isFinite(seconds)) return '';
  const offset = normalizeTzOffset(offsetMinutes);
  const parts = localDateParts(seconds, offset);
  if (!parts) return '';
  const dd = String(parts.day).padStart(2, '0');
  const mo = String(parts.month).padStart(2, '0');
  const yyyy = String(parts.year).padStart(4, '0');
  const hh = String(parts.hour).padStart(2, '0');
  const mi = String(parts.minute).padStart(2, '0');
  return `${dd}.${mo}.${yyyy} ${hh}:${mi}`;
}

// Convert local wall-clock components in the fixed offset to epoch seconds.
// Returns null when the date does not exist (e.g. 31.02 or 29.02 in a non-leap
// year) or the time components are out of range.
function localPartsToEpoch(year, month, day, hour, minute, offsetMinutes) {
  if (!Number.isInteger(year) || year < 100 || year > 9999) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  const ms = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  if (!Number.isFinite(ms)) return null;
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute
  ) {
    return null;
  }
  return Math.floor(ms / 1000) - offsetMinutes * 60;
}

function tooSoonError() {
  return 'Публикацию можно запланировать не раньше чем через минуту.';
}

function validateWindow(scheduledAt, now, { pastMessage, dayMonth = false } = {}) {
  if (scheduledAt < now + MIN_SCHEDULE_LEAD_SECONDS) {
    if (scheduledAt <= now) {
      if (dayMonth) {
        return 'Это время уже прошло. Если нужен следующий год, укажите дату полностью: ДД.ММ.ГГГГ ЧЧ:ММ.';
      }
      return pastMessage || 'Это время уже прошло. Укажите будущие дату и время.';
    }
    return tooSoonError();
  }
  if (scheduledAt > now + MAX_SCHEDULE_AHEAD_SECONDS) {
    return `Публикацию можно запланировать не более чем на ${MAX_SCHEDULE_DAYS} дней вперёд.`;
  }
  return null;
}

// Parse an admin-entered publication time.
//
// Supported forms (local wall clock in `offsetMinutes`):
//   DD.MM.YYYY HH:MM  — exact date (year 0100..9999); must be >= now + 60 s.
//   DD.MM HH:MM       — current year in the admin's timezone; past dates are
//                       rejected (no automatic roll to next year).
//   HH:MM             — next occurrence: today if >= now + 60 s; if that
//                       local time already passed, tomorrow at the same
//                       local time; if it is less than 60 s away, an error.
// Leading zeros are optional; a comma between date and time is accepted.
//
// Returns {ok, scheduledAt, error} with scheduledAt in Unix seconds or null.
export function parseScheduleText(text, offsetMinutes, nowSeconds) {
  const now = resolveNow(nowSeconds);
  const offset = normalizeTzOffset(offsetMinutes);
  if (typeof text !== 'string') {
    return { ok: false, scheduledAt: null, error: 'Укажите дату и время публикации.' };
  }
  const normalized = text
    .replace(/\u00a0/g, ' ')
    .replace(/\s*,\s*/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  if (!normalized) {
    return { ok: false, scheduledAt: null, error: 'Укажите дату и время публикации.' };
  }

  const fullMatch = /^(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})$/.exec(normalized);
  const dayMonthMatch = fullMatch ? null : /^(\d{1,2})\.(\d{1,2})\s+(\d{1,2}):(\d{2})$/.exec(normalized);
  const timeMatch = fullMatch || dayMonthMatch ? null : /^(\d{1,2}):(\d{2})$/.exec(normalized);

  if (!fullMatch && !dayMonthMatch && !timeMatch) {
    return {
      ok: false,
      scheduledAt: null,
      error:
        'Не удалось разобрать дату и время. Используйте формат ДД.ММ.ГГГГ ЧЧ:ММ, ДД.ММ ЧЧ:ММ или ЧЧ:ММ.',
    };
  }

  if (fullMatch) {
    const [year, month, day, hour, minute] = [
      Number(fullMatch[3]),
      Number(fullMatch[2]),
      Number(fullMatch[1]),
      Number(fullMatch[4]),
      Number(fullMatch[5]),
    ];
    const scheduledAt = localPartsToEpoch(year, month, day, hour, minute, offset);
    if (scheduledAt === null) {
      return {
        ok: false,
        scheduledAt: null,
        error: 'Такой даты не существует. Проверьте число, месяц и время.',
      };
    }
    const windowError = validateWindow(scheduledAt, now);
    if (windowError) return { ok: false, scheduledAt: null, error: windowError };
    return { ok: true, scheduledAt, error: null };
  }

  if (dayMonthMatch) {
    const [day, month, hour, minute] = [
      Number(dayMonthMatch[1]),
      Number(dayMonthMatch[2]),
      Number(dayMonthMatch[3]),
      Number(dayMonthMatch[4]),
    ];
    const today = localDateParts(now, offset);
    if (!today) {
      return { ok: false, scheduledAt: null, error: 'Не удалось определить текущую дату.' };
    }
    const scheduledAt = localPartsToEpoch(today.year, month, day, hour, minute, offset);
    if (scheduledAt === null) {
      return {
        ok: false,
        scheduledAt: null,
        error: 'Такой даты не существует. Проверьте число, месяц и время.',
      };
    }
    const windowError = validateWindow(scheduledAt, now, { dayMonth: true });
    if (windowError) return { ok: false, scheduledAt: null, error: windowError };
    return { ok: true, scheduledAt, error: null };
  }

  // HH:MM — next occurrence in local time.
  const [hour, minute] = [Number(timeMatch[1]), Number(timeMatch[2])];
  if (hour > 23 || minute > 59) {
    return {
      ok: false,
      scheduledAt: null,
      error: 'Такой даты не существует. Проверьте число, месяц и время.',
    };
  }
  const today = localDateParts(now, offset);
  if (!today) {
    return { ok: false, scheduledAt: null, error: 'Не удалось определить текущую дату.' };
  }
  let scheduledAt = localPartsToEpoch(today.year, today.month, today.day, hour, minute, offset);
  if (scheduledAt === null) {
    return {
      ok: false,
      scheduledAt: null,
      error: 'Такой даты не существует. Проверьте число, месяц и время.',
    };
  }
  if (scheduledAt <= now) {
    // The local time has already passed today -> tomorrow at the same time.
    scheduledAt += 86400;
  }
  if (scheduledAt < now + MIN_SCHEDULE_LEAD_SECONDS) {
    // The next occurrence is less than a minute away (e.g. "00:00" typed at
    // 23:59:30, or the next minute typed in the last seconds of this one).
    return { ok: false, scheduledAt: null, error: tooSoonError() };
  }
  if (scheduledAt > now + MAX_SCHEDULE_AHEAD_SECONDS) {
    return {
      ok: false,
      scheduledAt: null,
      error: `Публикацию можно запланировать не более чем на ${MAX_SCHEDULE_DAYS} дней вперёд.`,
    };
  }
  return { ok: true, scheduledAt, error: null };
}

// Relative quick-schedule targets for inline buttons.
//   '15m'        -> now + 15 min, rounded up to the next minute
//   '1h'         -> now + 1 h, rounded up to the next minute
//   '3h'         -> now + 3 h, rounded up to the next minute
//   'tomorrow10' -> tomorrow 10:00 local time in the chosen timezone
// Returns {ok, scheduledAt, error}. Rounding to a minute keeps the time shown
// to the admin (formatLocalDateTime) identical to the moment of publication.
export function quickScheduleTarget(kind, offsetMinutes, nowSeconds) {
  const now = resolveNow(nowSeconds);
  const offset = normalizeTzOffset(offsetMinutes);
  const key = typeof kind === 'string' ? kind.trim() : '';
  const deltas = { '15m': 15 * 60, '1h': 60 * 60, '3h': 3 * 60 * 60 };
  if (Object.prototype.hasOwnProperty.call(deltas, key)) {
    const scheduledAt = Math.ceil((now + deltas[key]) / 60) * 60;
    if (scheduledAt < now + MIN_SCHEDULE_LEAD_SECONDS) {
      return { ok: false, scheduledAt: null, error: tooSoonError() };
    }
    if (scheduledAt > now + MAX_SCHEDULE_AHEAD_SECONDS) {
      return {
        ok: false,
        scheduledAt: null,
        error: `Публикацию можно запланировать не более чем на ${MAX_SCHEDULE_DAYS} дней вперёд.`,
      };
    }
    return { ok: true, scheduledAt, error: null };
  }
  if (key === 'tomorrow10') {
    const localNow = now + offset * 60;
    const localDay = Math.floor(localNow / 86400);
    const scheduledAt = (localDay + 1) * 86400 + 10 * 3600 - offset * 60;
    return { ok: true, scheduledAt, error: null };
  }
  return { ok: false, scheduledAt: null, error: 'Неизвестный вариант быстрого выбора времени.' };
}
