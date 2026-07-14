const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
}

const DEFAULT_SETTINGS = {
  app_title: "Навигация канала",
  locked_title: "Доступ закрыт",
  locked_text: "Мы не видим вас среди участников канала.",
  join_button_text: "Вступить в канал",
  recheck_button_text: "Я вступил",
  categories_title: "Категории",
  item_count_label: "Пунктов",
  items_section_title: "Пункты",
  favorites_button_text: "Избранное",
  favorites_back_text: "Назад",
  favorites_title_text: "Избранные пункты",
  favorites_empty_text: "Вы еще не добавили пункты в избранное.",
  back_to_categories_text: "← Назад к категориям",
  tag_filters_title: "Подборки по тегам",
  tag_all_text: "Все",
  body_font_choice: "manrope",
  body_font_label: "",
  body_font_url: null,
  heading_font_choice: "manrope",
  heading_font_label: "",
  heading_font_url: null,
  category_not_found_text: "Категория не найдена",
  category_banner_empty_text: "Баннер не задан. Рекомендовано 1600x600 (8:3)",
  category_description_empty_text: "Описание не указано",
  item_description_empty_text: "Без описания",
  no_items_filtered_text: "Пока нет пунктов по выбранному тегу",
  category_card_photo_hint_text: "Фон: wide 16:9, tile 1:1",
  item_photo_hint_text: "Нужно фото 3:4",
  progress_label_text: "Прогресс",
  progress_page_title_text: "Прогресс чтения",
  progress_page_meta_text: "Вы просмотрели {viewed} из {total} пунктов",
  progress_card_meta_text: "Прогресс: {viewed}/{total}",
  show_progress_enabled: true,
  show_tags_enabled: true,
  admin_toggle_text: "Админ-режим",
  admin_title: "Управление",
  create_category_button_text: "Добавить категорию",
  create_item_button_text: "Добавить пункт",
  main_background_image: null,
};

const state = {
  isAdmin: false,
  isSubscriber: false,
  authHeader: "",
  settings: { ...DEFAULT_SETTINGS },
  previewAsUser: false,
  categories: [],
  selectedCategoryId: null,
  showFavoritesView: false,
  categorySortable: null,
  itemSortable: null,
  accessPollTimer: null,
  justDragged: false,
  selectedTag: null,
  favoriteItemIds: [],
  viewedItemIds: [],
  clickStats: null,
  clickStatsFull: null,
  clickStatsExpanded: false,
  clickStatsTimer: null,
  clickStatsUpdatedAt: null,
  clickStatsFullUpdatedAt: null,
  debugLogEntries: [],
  debugLoggingEnabled: false,
  pendingFilePicker: null,
  pendingBotUploads: {},
  botUploadPollTimer: null,
  swipeBackGesture: null,
};

const FONT_PRESETS = {
  manrope: '"Manrope", "Segoe UI", sans-serif',
  trebuchet: '"Trebuchet MS", "Segoe UI", sans-serif',
  georgia: 'Georgia, serif',
  arial: 'Arial, "Helvetica Neue", sans-serif',
  courier: '"Courier New", monospace',
};

const loadedFontCache = new Set();

const el = {
  appTitle: document.getElementById("app-title"),
  lockedTitle: document.getElementById("locked-title"),
  lockedText: document.getElementById("locked-text"),
  categoriesTitle: document.getElementById("categories-title"),
  adminTitle: document.getElementById("admin-title"),
  userLine: document.getElementById("user-line"),
  locked: document.getElementById("locked"),
  content: document.getElementById("content"),
  admin: document.getElementById("admin"),
  adminToggle: document.getElementById("admin-toggle"),
  categoriesView: document.getElementById("categories-view"),
  categoryView: document.getElementById("category-view"),
  backToCategories: document.getElementById("back-to-categories"),
  categoryPage: document.getElementById("category-page"),
  categories: document.getElementById("categories"),
  favoritesToggle: document.getElementById("favorites-toggle"),
  favoritesPanel: document.getElementById("favorites-panel"),
  tagFilters: document.getElementById("tag-filters"),
  inlineAddCategorySection: document.getElementById("inline-add-category-section"),
  joinLink: document.getElementById("join-link"),
  recheckAccess: document.getElementById("recheck-access"),
  toggleAddCategory: document.getElementById("toggle-add-category"),
  addCategoryForm: document.getElementById("add-category-form"),
  cancelAddCategory: document.getElementById("cancel-add-category"),
  createCategory: document.getElementById("create-category"),
  newCategoryTitle: document.getElementById("new-category-title"),
  newCategoryDescription: document.getElementById("new-category-description"),
  newCategoryImage: document.getElementById("new-category-image"),
  newCategoryBanner: document.getElementById("new-category-banner"),
  newCategoryStyle: document.getElementById("new-category-style"),
  adminError: document.getElementById("admin-error"),
  settingsAppTitle: document.getElementById("settings-app-title"),
  settingsLockedTitle: document.getElementById("settings-locked-title"),
  settingsLockedText: document.getElementById("settings-locked-text"),
  settingsJoinButtonText: document.getElementById("settings-join-button-text"),
  settingsRecheckButtonText: document.getElementById("settings-recheck-button-text"),
  settingsCategoriesTitle: document.getElementById("settings-categories-title"),
  settingsItemCountLabel: document.getElementById("settings-item-count-label"),
  settingsItemsSectionTitle: document.getElementById("settings-items-section-title"),
  settingsFavoritesButtonText: document.getElementById("settings-favorites-button-text"),
  settingsFavoritesTitleText: document.getElementById("settings-favorites-title-text"),
  settingsBackToCategoriesText: document.getElementById("settings-back-to-categories-text"),
  settingsTagFiltersTitle: document.getElementById("settings-tag-filters-title"),
  settingsTagAllText: document.getElementById("settings-tag-all-text"),
  settingsProgressLabelText: document.getElementById("settings-progress-label-text"),
  settingsProgressPageTitleText: document.getElementById("settings-progress-page-title-text"),
  toggleTextSettings: document.getElementById("toggle-text-settings"),
  textSettingsCollapsible: document.getElementById("text-settings-collapsible"),
  toggleFontSettings: document.getElementById("toggle-font-settings"),
  fontSettingsCollapsible: document.getElementById("font-settings-collapsible"),
  settingsBodyFontChoice: document.getElementById("settings-body-font-choice"),
  settingsBodyFontLabel: document.getElementById("settings-body-font-label"),
  settingsBodyFontUrl: document.getElementById("settings-body-font-url"),
  settingsBodyFontFile: document.getElementById("settings-body-font-file"),
  settingsHeadingFontChoice: document.getElementById("settings-heading-font-choice"),
  settingsHeadingFontLabel: document.getElementById("settings-heading-font-label"),
  settingsHeadingFontUrl: document.getElementById("settings-heading-font-url"),
  settingsHeadingFontFile: document.getElementById("settings-heading-font-file"),
  settingsShowProgressEnabled: document.getElementById("settings-show-progress-enabled"),
  settingsShowTagsEnabled: document.getElementById("settings-show-tags-enabled"),
  settingsMainBg: document.getElementById("settings-main-bg"),
  settingsMainBgFile: document.getElementById("settings-main-bg-file"),
  saveSettings: document.getElementById("save-settings"),
  toggleClickStats: document.getElementById("toggle-click-stats"),
  clickStatsCollapsible: document.getElementById("click-stats-collapsible"),
  clickStats: document.getElementById("click-stats"),
  openFullClickStats: document.getElementById("open-full-click-stats"),
  closeFullClickStats: document.getElementById("close-full-click-stats"),
  statsPage: document.getElementById("stats-page"),
  clickStatsFullContent: document.getElementById("click-stats-full-content"),
  debugLog: document.getElementById("debug-log"),
  toggleDebugLog: document.getElementById("toggle-debug-log"),
  debugLogCollapsible: document.getElementById("debug-log-collapsible"),
  copyDebugLog: document.getElementById("copy-debug-log"),
  clearDebugLog: document.getElementById("clear-debug-log"),
  toggleUserPreview: document.getElementById("toggle-user-preview"),
  newCategoryImageFile: document.getElementById("new-category-image-file"),
  newCategoryBannerFile: document.getElementById("new-category-banner-file"),
  toggleAddCategoryFallback: document.getElementById("toggle-add-category-fallback"),
  addCategoryFormFallback: document.getElementById("add-category-form-fallback"),
  cancelAddCategoryFallback: document.getElementById("cancel-add-category-fallback"),
  createCategoryFallback: document.getElementById("create-category-fallback"),
  newCategoryTitleFallback: document.getElementById("new-category-title-fallback"),
  newCategoryDescriptionFallback: document.getElementById("new-category-description-fallback"),
  newCategoryImageFallback: document.getElementById("new-category-image-fallback"),
  newCategoryImageFileFallback: document.getElementById("new-category-image-file-fallback"),
  newCategoryBannerFallback: document.getElementById("new-category-banner-fallback"),
  newCategoryBannerFileFallback: document.getElementById("new-category-banner-file-fallback"),
  newCategoryStyleFallback: document.getElementById("new-category-style-fallback"),
};

function canManage() {
  return state.isAdmin && !state.previewAsUser;
}

function persistPendingBotUploads() {
  try {
    window.localStorage.setItem("pinbot.pendingBotUploads", JSON.stringify(state.pendingBotUploads));
  } catch {
    // ignore storage failures
  }
}

function restorePendingBotUploads() {
  try {
    const raw = window.localStorage.getItem("pinbot.pendingBotUploads");
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    state.pendingBotUploads = parsed;
  } catch {
    state.pendingBotUploads = {};
  }
}

function formatDebugValue(value) {
  if (value == null || value === "") return "-";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function appendDebugLine(event, details = {}) {
  const ts = new Date().toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const suffix = Object.entries(details)
    .map(([key, value]) => `${key}=${formatDebugValue(value)}`)
    .join(" | ");
  const line = `[${ts}] ${event}${suffix ? ` | ${suffix}` : ""}`;
  state.debugLogEntries.push(line);
  if (state.debugLogEntries.length > 120) state.debugLogEntries.shift();
  if (el.debugLog) {
    el.debugLog.value = state.debugLogEntries.join("\n");
    el.debugLog.scrollTop = el.debugLog.scrollHeight;
  }
  console.log("[PinBot Debug]", line);
}

function logDebug(event, details = {}) {
  if (!state.debugLoggingEnabled) return;
  appendDebugLine(event, details);
}

function setDebugLoggingEnabled(enabled) {
  state.debugLoggingEnabled = Boolean(enabled);
  if (el.debugLogCollapsible) {
    el.debugLogCollapsible.classList.toggle("hidden", !state.debugLoggingEnabled);
  }
  if (el.toggleDebugLog) {
    el.toggleDebugLog.textContent = state.debugLoggingEnabled ? "Скрыть логи" : "Показать логи";
  }
  if (!state.debugLoggingEnabled) {
    if (state.pendingFilePicker?.timer) window.clearTimeout(state.pendingFilePicker.timer);
    state.pendingFilePicker = null;
    return;
  }
  appendDebugLine("debug-enabled", {
    ua: navigator.userAgent,
    platform: navigator.platform,
    telegram_version: tg?.version || "-",
    color_scheme: tg?.colorScheme || "-",
    viewport: `${window.innerWidth}x${window.innerHeight}`,
  });
}

function getFileInputLabel(input) {
  return input?.id || input?.name || input?.dataset?.itemImageFile || input?.outerHTML?.slice(0, 80) || "unknown-file-input";
}

function trackPendingFilePicker(input) {
  const label = getFileInputLabel(input);
  if (state.pendingFilePicker?.timer) {
    window.clearTimeout(state.pendingFilePicker.timer);
  }
  state.pendingFilePicker = {
    label,
    startedAt: Date.now(),
    timer: window.setTimeout(() => {
      if (!state.pendingFilePicker || state.pendingFilePicker.label !== label) return;
      logDebug("file-picker-timeout", {
        input: label,
        files: input?.files?.length || 0,
        visibility: document.visibilityState,
      });
      state.pendingFilePicker = null;
    }, 4000),
  };
}

function clearPendingFilePicker(reason, extra = {}) {
  if (!state.pendingFilePicker) return;
  const pending = state.pendingFilePicker;
  if (pending.timer) window.clearTimeout(pending.timer);
  logDebug(reason, {
    input: pending.label,
    elapsed_ms: Date.now() - pending.startedAt,
    ...extra,
  });
  state.pendingFilePicker = null;
}

function bindDebugLogging() {
  document.addEventListener("click", (event) => {
    if (!state.debugLoggingEnabled) return;
    const input = event.target.closest("input[type='file']");
    if (!input) return;
    logDebug("file-input-click", {
      input: getFileInputLabel(input),
      accept: input.accept || "-",
      multiple: input.multiple,
      capture: input.capture || "-",
    });
    trackPendingFilePicker(input);
  }, true);

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-bot-upload-target]");
    if (!button) return;
    event.preventDefault();
    void startBotUpload(button.dataset.botUploadTarget, button.dataset.botUploadLabel || "изображение");
  });

  document.addEventListener("change", (event) => {
    if (!state.debugLoggingEnabled) return;
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "file") return;
    const file = input.files?.[0];
    if (file) {
      clearPendingFilePicker("file-input-change", {
        input: getFileInputLabel(input),
        name: file.name,
        type: file.type || "-",
        size: file.size,
      });
      return;
    }
    clearPendingFilePicker("file-input-change-empty", {
      input: getFileInputLabel(input),
    });
  }, true);

  document.addEventListener("cancel", (event) => {
    if (!state.debugLoggingEnabled) return;
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "file") return;
    clearPendingFilePicker("file-input-cancel", {
      input: getFileInputLabel(input),
    });
  }, true);

  document.addEventListener("visibilitychange", () => {
    logDebug("visibilitychange", { state: document.visibilityState });
  });
  window.addEventListener("focus", () => logDebug("window-focus"));
  window.addEventListener("focus", () => {
    void pollPendingBotUploads();
  });
  window.addEventListener("blur", () => logDebug("window-blur"));
  window.addEventListener("pagehide", () => logDebug("pagehide"));
  window.addEventListener("pageshow", () => {
    logDebug("pageshow");
    void pollPendingBotUploads();
  });
  window.addEventListener("error", (event) => {
    logDebug("window-error", {
      message: event.message,
      source: event.filename,
      line: event.lineno,
      col: event.colno,
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    logDebug("unhandled-rejection", {
      reason: event.reason?.message || formatDebugValue(event.reason),
    });
  });

  el.copyDebugLog?.addEventListener("click", async () => {
    const text = state.debugLogEntries.join("\n");
    try {
      await navigator.clipboard.writeText(text);
      logDebug("debug-log-copied", { lines: state.debugLogEntries.length });
    } catch (error) {
      logDebug("debug-log-copy-failed", { error: error?.message || String(error) });
      showAdminError("Не удалось скопировать лог. Удержите текст в поле ниже и скопируйте вручную.");
    }
  });

  el.clearDebugLog?.addEventListener("click", () => {
    state.debugLogEntries = [];
    if (el.debugLog) el.debugLog.value = "";
    if (state.debugLoggingEnabled) appendDebugLine("debug-log-cleared");
  });

  el.toggleDebugLog?.addEventListener("click", () => {
    setDebugLoggingEnabled(!state.debugLoggingEnabled);
  });
}

function resolveBotUploadTarget(selector) {
  if (!selector) return null;
  return document.querySelector(selector);
}

function isLocalUploadUrl(url) {
  return typeof url === "string" && url.startsWith("/static/uploads/");
}

async function cleanupReplacedAsset(url) {
  if (!isLocalUploadUrl(url)) return;
  try {
    await api("/api/uploads/cleanup", {
      method: "POST",
      body: JSON.stringify({ asset_url: url }),
    });
    logDebug("asset-cleanup-ok", { url });
  } catch (error) {
    logDebug("asset-cleanup-error", {
      url,
      error: error?.message || String(error),
    });
  }
}

async function assignUploadedAsset(target, nextUrl) {
  if (!target || !nextUrl) return;
  const prevUrl = target.value || "";
  target.value = nextUrl;
  target.dispatchEvent(new Event("input", { bubbles: true }));
  target.dispatchEvent(new Event("change", { bubbles: true }));
  if (prevUrl && prevUrl !== nextUrl) {
    await cleanupReplacedAsset(prevUrl);
  }
}

function ensureBotUploadPolling() {
  if (state.botUploadPollTimer || !Object.keys(state.pendingBotUploads).length) return;
  state.botUploadPollTimer = window.setInterval(() => {
    void pollPendingBotUploads();
  }, 2500);
}

function stopBotUploadPollingIfIdle() {
  if (Object.keys(state.pendingBotUploads).length) return;
  if (state.botUploadPollTimer) {
    window.clearInterval(state.botUploadPollTimer);
    state.botUploadPollTimer = null;
  }
}

async function pollPendingBotUploads() {
  const entries = Object.entries(state.pendingBotUploads);
  if (!entries.length) {
    stopBotUploadPollingIfIdle();
    return;
  }
  for (const [token, meta] of entries) {
    try {
      const status = await api(`/api/bot-uploads/${token}`);
      logDebug("bot-upload-status", {
        token,
        status: status.status,
        url: status.asset_url || "-",
      });
      if (status.status === "completed" && status.asset_url) {
        const target = resolveBotUploadTarget(meta.targetSelector);
        if (target) {
          await assignUploadedAsset(target, status.asset_url);
        }
        delete state.pendingBotUploads[token];
        persistPendingBotUploads();
        showAdminError(`Фото из бота загружено: ${status.asset_url}`);
      } else if (status.status === "failed") {
        delete state.pendingBotUploads[token];
        persistPendingBotUploads();
        showAdminError(`Бот не смог обработать изображение: ${status.error_text || "неизвестная ошибка"}`);
      }
    } catch (error) {
      logDebug("bot-upload-poll-error", {
        token,
        error: error?.message || String(error),
      });
    }
  }
  stopBotUploadPollingIfIdle();
}

async function startBotUpload(targetSelector, label) {
  if (!canManage()) return;
  showAdminError("");
  const target = resolveBotUploadTarget(targetSelector);
  if (!target) {
    showAdminError("Не найдено поле для подстановки URL изображения.");
    return;
  }
  const payload = await api("/api/bot-uploads", { method: "POST" });
  state.pendingBotUploads[payload.token] = {
    targetSelector,
    label,
    startedAt: Date.now(),
  };
  persistPendingBotUploads();
  ensureBotUploadPolling();
  logDebug("bot-upload-created", {
    token: payload.token,
    target: targetSelector,
    label,
  });
  showAdminError(`Открыл бота для загрузки "${label}". Отправьте фото боту и вернитесь в Mini App.`);
  if (tg?.openTelegramLink) {
    tg.openTelegramLink(payload.deep_link);
  } else {
    window.open(payload.deep_link, "_blank", "noopener");
  }
}

function bindButtonPressFeedback() {
  const clearPressed = () => {
    document.querySelectorAll(".btn.is-pressed").forEach((node) => node.classList.remove("is-pressed"));
  };
  document.addEventListener("pointerdown", (event) => {
    const btn = event.target.closest(".btn");
    if (!btn) return;
    btn.classList.add("is-pressed");
  });
  document.addEventListener("pointerup", clearPressed);
  document.addEventListener("pointercancel", clearPressed);
  document.addEventListener("pointerleave", clearPressed);
}

function bindCollapsibleToggle(button, panel, labels) {
  if (!button || !panel) return;
  const updateLabel = () => {
    button.textContent = panel.classList.contains("hidden") ? labels.closed : labels.open;
  };
  button.addEventListener("click", () => {
    panel.classList.toggle("hidden");
    updateLabel();
  });
  updateLabel();
}

function showStatsPage() {
  el.statsPage?.classList.remove("hidden");
  el.admin?.classList.add("hidden");
  updateClickStatsAutoRefresh();
}

function hideStatsPage() {
  el.statsPage?.classList.add("hidden");
  updateClickStatsAutoRefresh();
}

function formatUpdatedAt(ts) {
  if (!ts) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function applyTemplate(text, values) {
  return String(text || "").replace(/\{(\w+)\}/g, (_, key) => {
    const v = values?.[key];
    return v === undefined || v === null ? "" : String(v);
  });
}

function pulseStatsBlock(node) {
  if (!node) return;
  node.classList.remove("stats-refresh");
  window.requestAnimationFrame(() => {
    node.classList.add("stats-refresh");
    window.setTimeout(() => node.classList.remove("stats-refresh"), 360);
  });
}

function detailToText(detail) {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((part) => {
        if (typeof part === "string") return part;
        const msg = part?.msg || JSON.stringify(part);
        const loc = Array.isArray(part?.loc) ? part.loc.filter((x) => x !== "body").join(".") : "";
        return loc ? `${loc}: ${msg}` : msg;
      })
      .join("; ");
  }
  if (detail && typeof detail === "object") return JSON.stringify(detail);
  return "Неизвестная ошибка";
}

function headers() {
  const baseHeaders = {
    "Content-Type": "application/json",
  };
  if (state.authHeader) {
    baseHeaders["X-Telegram-Init-Data"] = state.authHeader;
  }
  return baseHeaders;
}

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, { ...opts, headers: { ...headers(), ...(opts.headers || {}) } });
  } catch {
    logDebug("api-network-error", {
      path,
      method: opts.method || "GET",
    });
    throw new Error("Проблема сети: сервер или туннель временно недоступен");
  }
  if (!res.ok) {
    let detail = `Request failed ${res.status}`;
    let payload = null;
    try {
      payload = await res.json();
      detail = detailToText(payload?.detail || payload);
    } catch {
      detail = await res.text() || detail;
    }
    console.error("[PinBot API Error]", {
      path,
      status: res.status,
      method: opts.method || "GET",
      detail,
      payload,
    });
    logDebug("api-error", {
      path,
      status: res.status,
      method: opts.method || "GET",
      detail,
    });
    throw new Error(detail);
  }
  logDebug("api-ok", {
    path,
    status: res.status,
    method: opts.method || "GET",
  });
  return res.json();
}

async function uploadImageFile(file) {
  const form = new FormData();
  form.append("file", file);
  logDebug("upload-start", {
    name: file?.name || "-",
    type: file?.type || "-",
    size: file?.size || 0,
  });
  const authHeaders = {};
  if (state.authHeader) authHeaders["X-Telegram-Init-Data"] = state.authHeader;
  const res = await fetch("/api/uploads", {
    method: "POST",
    headers: authHeaders,
    body: form,
  });
  if (!res.ok) {
    let detail = "Upload failed";
    try {
      const payload = await res.json();
      detail = detailToText(payload?.detail || payload);
    } catch {
      detail = await res.text() || detail;
    }
    logDebug("upload-error", {
      status: res.status,
      detail,
    });
    throw new Error(detail);
  }
  const payload = await res.json();
  logDebug("upload-ok", {
    status: res.status,
    url: payload?.url || "-",
  });
  return payload;
}

async function uploadAssetFile(file) {
  const form = new FormData();
  form.append("file", file);
  logDebug("asset-upload-start", {
    name: file?.name || "-",
    type: file?.type || "-",
    size: file?.size || 0,
  });
  const authHeaders = {};
  if (state.authHeader) authHeaders["X-Telegram-Init-Data"] = state.authHeader;
  const res = await fetch("/api/uploads", {
    method: "POST",
    headers: authHeaders,
    body: form,
  });
  if (!res.ok) {
    let detail = "Upload failed";
    try {
      const payload = await res.json();
      detail = detailToText(payload?.detail || payload);
    } catch {
      detail = await res.text() || detail;
    }
    logDebug("asset-upload-error", {
      status: res.status,
      detail,
    });
    throw new Error(detail);
  }
  const payload = await res.json();
  logDebug("asset-upload-ok", {
    status: res.status,
    url: payload?.url || "-",
  });
  return payload;
}

function showAdminError(message) {
  if (!message) {
    el.adminError.textContent = "";
    el.adminError.classList.add("hidden");
    return;
  }
  el.adminError.textContent = message;
  el.adminError.classList.remove("hidden");
  logDebug("admin-error", { message });
}

function isLocalDevHost() {
  return ["localhost", "127.0.0.1"].includes(window.location.hostname);
}

function showTelegramLaunchHint() {
  el.userLine.textContent = "Откройте приложение внутри Telegram";
  el.lockedTitle.textContent = "Нужен запуск через Telegram";
  el.lockedText.textContent = "Этот адрес нужно открывать из кнопки бота как Mini App. Если открыть сайт напрямую в браузере, Telegram не передает данные авторизации.";
  el.joinLink.classList.add("hidden");
  el.recheckAccess?.classList.add("hidden");
  el.locked.classList.remove("hidden");
  el.content.classList.add("hidden");
  el.admin.classList.add("hidden");
}

function sanitizeFontName(value, fallback) {
  const cleaned = String(value || "")
    .trim()
    .replace(/[^a-zA-Z0-9 _-]/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

async function ensureCustomFontLoaded(slot, url, label) {
  if (!url || !window.FontFace) return null;
  const family = sanitizeFontName(label, slot === "body" ? "PinBotBodyCustom" : "PinBotHeadingCustom");
  const cacheKey = `${slot}:${family}:${url}`;
  if (!loadedFontCache.has(cacheKey)) {
    const font = new FontFace(family, `url(${JSON.stringify(url)})`);
    await font.load();
    document.fonts.add(font);
    loadedFontCache.add(cacheKey);
  }
  return family;
}

async function applyFontSettings() {
  const root = document.documentElement;
  const bodyPreset = FONT_PRESETS[state.settings.body_font_choice] || FONT_PRESETS.manrope;
  const headingPreset = FONT_PRESETS[state.settings.heading_font_choice] || FONT_PRESETS.manrope;

  root.style.setProperty("--font-body", bodyPreset);
  root.style.setProperty("--font-heading", headingPreset);

  const bodyFamily = await ensureCustomFontLoaded("body", state.settings.body_font_url, state.settings.body_font_label);
  if (bodyFamily) root.style.setProperty("--font-body", `"${bodyFamily}", ${bodyPreset}`);

  const headingFamily = await ensureCustomFontLoaded("heading", state.settings.heading_font_url, state.settings.heading_font_label);
  if (headingFamily) root.style.setProperty("--font-heading", `"${headingFamily}", ${headingPreset}`);
}

function applySettingsToUi() {
  const s = state.settings;
  el.appTitle.textContent = s.app_title;
  el.lockedTitle.textContent = s.locked_title;
  el.lockedText.textContent = s.locked_text;
  el.joinLink.textContent = s.join_button_text;
  el.recheckAccess.textContent = s.recheck_button_text;
  el.categoriesTitle.textContent = s.categories_title;
  if (el.backToCategories) el.backToCategories.textContent = s.back_to_categories_text;
  el.adminToggle.textContent = s.admin_toggle_text;
  el.adminTitle.textContent = s.admin_title;
  if (el.createCategory) el.createCategory.textContent = s.create_category_button_text;
  if (el.toggleAddCategory) el.toggleAddCategory.textContent = `+ ${s.create_category_button_text}`;
  if (el.createCategoryFallback) el.createCategoryFallback.textContent = s.create_category_button_text;
  if (el.toggleAddCategoryFallback) el.toggleAddCategoryFallback.textContent = `+ ${s.create_category_button_text}`;

  if (el.toggleUserPreview && state.isAdmin) {
    el.toggleUserPreview.textContent = state.previewAsUser ? "Вернуться в админ-вид" : "Смотреть как пользователь";
  }

  if (s.main_background_image) {
    document.body.style.background = `radial-gradient(circle at 50% 10%, rgba(13, 32, 72, 0.7) 0%, rgba(2, 3, 5, 0.95) 45%), url('${s.main_background_image}')`;
    document.body.style.backgroundSize = "cover";
    document.body.style.backgroundPosition = "center";
    document.body.style.backgroundAttachment = "fixed";
  } else {
    document.body.style.background = "radial-gradient(circle at 50% 10%, #0d2048 0%, #020305 45%)";
    document.body.style.backgroundSize = "";
    document.body.style.backgroundPosition = "";
    document.body.style.backgroundAttachment = "";
  }

  applyFontSettings().catch((err) => console.error("[PinBot Font Error]", err));
}

function fillSettingsForm() {
  const s = state.settings;
  el.settingsAppTitle.value = s.app_title;
  el.settingsLockedTitle.value = s.locked_title;
  el.settingsLockedText.value = s.locked_text;
  el.settingsJoinButtonText.value = s.join_button_text;
  el.settingsRecheckButtonText.value = s.recheck_button_text;
  el.settingsCategoriesTitle.value = s.categories_title;
  el.settingsItemCountLabel.value = s.item_count_label;
  el.settingsItemsSectionTitle.value = s.items_section_title;
  el.settingsFavoritesButtonText.value = s.favorites_button_text;
  el.settingsFavoritesTitleText.value = s.favorites_title_text;
  el.settingsBackToCategoriesText.value = s.back_to_categories_text;
  el.settingsTagFiltersTitle.value = s.tag_filters_title;
  el.settingsTagAllText.value = s.tag_all_text;
  el.settingsProgressLabelText.value = s.progress_label_text;
  el.settingsProgressPageTitleText.value = s.progress_page_title_text;
  el.settingsBodyFontChoice.value = s.body_font_choice || "manrope";
  el.settingsBodyFontLabel.value = s.body_font_label || "";
  el.settingsBodyFontUrl.value = s.body_font_url || "";
  el.settingsHeadingFontChoice.value = s.heading_font_choice || "manrope";
  el.settingsHeadingFontLabel.value = s.heading_font_label || "";
  el.settingsHeadingFontUrl.value = s.heading_font_url || "";
  el.settingsShowProgressEnabled.checked = Boolean(s.show_progress_enabled);
  el.settingsShowTagsEnabled.checked = Boolean(s.show_tags_enabled);
  el.settingsMainBg.value = s.main_background_image || "";
}

function byId(id) {
  return state.categories.find((c) => c.id === id) || null;
}

function isFavorite(itemId) {
  return state.favoriteItemIds.includes(Number(itemId));
}

function isViewed(itemId) {
  return state.viewedItemIds.includes(Number(itemId));
}

function setFavorite(itemId, enabled) {
  const id = Number(itemId);
  if (!Number.isFinite(id)) return;
  const current = new Set(state.favoriteItemIds);
  if (enabled) current.add(id);
  else current.delete(id);
  state.favoriteItemIds = Array.from(current);
}

function setViewed(itemId, enabled) {
  const id = Number(itemId);
  if (!Number.isFinite(id)) return;
  const current = new Set(state.viewedItemIds);
  if (enabled) current.add(id);
  else current.delete(id);
  state.viewedItemIds = Array.from(current);
}

function getCategoryProgress(category) {
  const total = (category.items || []).length;
  if (!total) return { total: 0, viewed: 0, percent: 0 };
  const viewed = (category.items || []).filter((item) => isViewed(item.id)).length;
  const percent = Math.round((viewed / total) * 100);
  return { total, viewed, percent };
}

function updateCategoryProgressUi(category) {
  const progress = getCategoryProgress(category);
  const cardMeta = document.querySelector(`[data-card-progress-meta='${category.id}']`);
  const cardBar = document.querySelector(`[data-card-progress-bar='${category.id}']`);
  if (cardMeta) {
    cardMeta.textContent = applyTemplate(state.settings.progress_card_meta_text, {
      viewed: progress.viewed,
      total: progress.total,
      percent: progress.percent,
      label: state.settings.progress_label_text,
    });
  }
  if (cardBar) cardBar.style.width = `${progress.percent}%`;

  const pageMeta = document.querySelector(`[data-page-progress-meta='${category.id}']`);
  const pageBar = document.querySelector(`[data-page-progress-bar='${category.id}']`);
  if (pageMeta) {
    pageMeta.textContent = applyTemplate(state.settings.progress_page_meta_text, {
      viewed: progress.viewed,
      total: progress.total,
      percent: progress.percent,
      label: state.settings.progress_label_text,
    });
  }
  if (pageBar) pageBar.style.width = `${progress.percent}%`;
}

function getFlatItems() {
  const list = [];
  state.categories.forEach((cat) => {
    (cat.items || []).forEach((item) => {
      list.push({ ...item, category_title: cat.title, category_id: cat.id });
    });
  });
  return list;
}

function renderFavoritesPanel() {
  if (!el.favoritesPanel) return;
  el.favoritesPanel.classList.add("hidden");
  el.favoritesPanel.innerHTML = "";
}

function renderFavoritesToggle() {
  if (!el.favoritesToggle) return;
  if (!state.isSubscriber) {
    el.favoritesToggle.classList.add("hidden");
    return;
  }
  el.favoritesToggle.classList.remove("hidden");
  el.favoritesToggle.classList.toggle("active", state.showFavoritesView);
  if (state.showFavoritesView) {
    el.favoritesToggle.textContent = state.settings.favorites_back_text;
    return;
  }
  const count = state.favoriteItemIds.length;
  el.favoritesToggle.textContent = count > 0 ? `${state.settings.favorites_button_text} (${count})` : state.settings.favorites_button_text;
}

function renderClickStats() {
  if (!el.clickStats) return;
  if (!canManage()) {
    el.clickStats.innerHTML = "<p class='stats-empty'>Статистика доступна только в админ-режиме.</p>";
    if (el.clickStatsFullContent) {
      el.clickStatsFullContent.innerHTML = "<p class='stats-empty'>Статистика доступна только в админ-режиме.</p>";
    }
    return;
  }
  if (!state.clickStats) {
    el.clickStats.innerHTML = "<p class='stats-empty'>Пока нет данных по кликам.</p>";
    return;
  }
  const stats = state.clickStats;
  const topCategories = stats.top_categories || [];
  const topItems = stats.top_items || [];
  const weakItems = stats.weak_items || [];
  const updatedAtText = formatUpdatedAt(state.clickStatsUpdatedAt);
  el.clickStats.innerHTML = `
    <div class="stats-topline">
      <div class="stats-pill">Всего кликов: <strong>${stats.total_clicks || 0}</strong></div>
      <div class="stats-pill">Уникальных пользователей: <strong>${stats.unique_users || 0}</strong></div>
      <div class="stats-pill">Краткий анализ: <strong>топ ${stats.summary_limit || 10}</strong></div>
      ${updatedAtText ? `<div class="stats-pill stats-updated">Обновлено: <strong>${updatedAtText}</strong></div>` : ""}
    </div>
    <div class="stats-grid">
      <section class="stats-card">
        <h4>Топ категорий</h4>
        <div class="stats-list">
          ${
            topCategories.length
              ? topCategories
                  .map(
                    (row, index) =>
                      `<div class="stats-row"><strong>${index + 1}. ${row.title}</strong><span>${row.clicks} кликов · ${row.favorites_marks || 0} в избранном</span></div>`,
                  )
                  .join("")
              : "<p class='stats-empty'>Нет данных</p>"
          }
        </div>
      </section>
      <section class="stats-card">
        <h4>Топ пунктов</h4>
        <div class="stats-list">
          ${
            topItems.length
              ? topItems
                  .map(
                    (row, index) =>
                      `<div class="stats-row"><strong>${index + 1}. ${row.title}</strong><span>${row.clicks} кликов · ${row.favorites_marks || 0} в избранном</span></div>`,
                  )
                  .join("")
              : "<p class='stats-empty'>Нет данных</p>"
          }
        </div>
      </section>
      <section class="stats-card">
        <h4>Слабые места (мало кликов)</h4>
        <div class="stats-list">
          ${
            weakItems.length
              ? weakItems
                  .map(
                    (row) =>
                      `<div class="stats-row"><strong>${row.title}</strong><span>${row.clicks} кликов · ${row.favorites_marks || 0} в избранном</span></div>`,
                  )
                  .join("")
              : "<p class='stats-empty'>Нет данных</p>"
          }
        </div>
      </section>
    </div>
  `;
}

function renderFullClickStats() {
  if (!el.clickStatsFullContent) return;
  if (!canManage()) {
    el.clickStatsFullContent.innerHTML = "<p class='stats-empty'>Статистика доступна только в админ-режиме.</p>";
    return;
  }
  if (!state.clickStatsFull) {
    el.clickStatsFullContent.innerHTML = "<p class='stats-empty'>Пока нет данных полного анализа.</p>";
    return;
  }
  const stats = state.clickStatsFull;
  const topCategories = stats.top_categories || [];
  const topItems = stats.top_items || [];
  const weakItems = stats.weak_items || [];
  const updatedAtText = formatUpdatedAt(state.clickStatsFullUpdatedAt);
  el.clickStatsFullContent.innerHTML = `
    <div class="stats-topline">
      <div class="stats-pill">Всего кликов: <strong>${stats.total_clicks || 0}</strong></div>
      <div class="stats-pill">Уникальных пользователей: <strong>${stats.unique_users || 0}</strong></div>
      <div class="stats-pill"><strong>Полный анализ</strong></div>
      ${updatedAtText ? `<div class="stats-pill stats-updated">Обновлено: <strong>${updatedAtText}</strong></div>` : ""}
    </div>
    <div class="stats-grid">
      <section class="stats-card">
        <h4>Все категории (по кликам)</h4>
        <div class="stats-list">
          ${
            topCategories.length
              ? topCategories
                  .map(
                    (row, index) =>
                      `<div class="stats-row"><strong>${index + 1}. ${row.title}</strong><span>${row.clicks} кликов · ${row.favorites_marks || 0} в избранном</span></div>`,
                  )
                  .join("")
              : "<p class='stats-empty'>Нет данных</p>"
          }
        </div>
      </section>
      <section class="stats-card">
        <h4>Все пункты (по кликам)</h4>
        <div class="stats-list">
          ${
            topItems.length
              ? topItems
                  .map(
                    (row, index) =>
                      `<div class="stats-row"><strong>${index + 1}. ${row.title}</strong><span>${row.clicks} кликов · ${row.favorites_marks || 0} в избранном · ${row.category_title}</span></div>`,
                  )
                  .join("")
              : "<p class='stats-empty'>Нет данных</p>"
          }
        </div>
      </section>
      <section class="stats-card">
        <h4>Все пункты (слабые места)</h4>
        <div class="stats-list">
          ${
            weakItems.length
              ? weakItems
                  .map(
                    (row) =>
                      `<div class="stats-row"><strong>${row.title}</strong><span>${row.clicks} кликов · ${row.favorites_marks || 0} в избранном · ${row.category_title}</span></div>`,
                  )
                  .join("")
              : "<p class='stats-empty'>Нет данных</p>"
          }
        </div>
      </section>
    </div>
  `;
}

function updateClickStatsToggleUi() {
  if (el.clickStatsCollapsible) {
    el.clickStatsCollapsible.classList.toggle("hidden", !state.clickStatsExpanded);
  }
  if (el.toggleClickStats) {
    el.toggleClickStats.textContent = state.clickStatsExpanded ? "Скрыть статистику" : "Показать статистику";
  }
}

function shouldRefreshClickStats() {
  if (!canManage()) return false;
  if (!state.clickStatsExpanded) return false;
  const adminVisible = el.admin && !el.admin.classList.contains("hidden");
  const statsPageVisible = el.statsPage && !el.statsPage.classList.contains("hidden");
  return Boolean(adminVisible || statsPageVisible);
}

function stopClickStatsAutoRefresh() {
  if (state.clickStatsTimer) {
    window.clearInterval(state.clickStatsTimer);
    state.clickStatsTimer = null;
  }
}

function updateClickStatsAutoRefresh() {
  if (!shouldRefreshClickStats()) {
    stopClickStatsAutoRefresh();
    return;
  }
  if (state.clickStatsTimer) return;
  state.clickStatsTimer = window.setInterval(async () => {
    if (!shouldRefreshClickStats()) {
      stopClickStatsAutoRefresh();
      return;
    }
    await loadClickStats(false, { silent: true });
    if (el.statsPage && !el.statsPage.classList.contains("hidden")) {
      await loadClickStats(true, { silent: true, preserveScroll: true });
    }
  }, 60_000);
}

async function loadClickStats(full = false, options = {}) {
  const silent = Boolean(options.silent);
  const preserveScroll = Boolean(options.preserveScroll);
  if (!canManage()) {
    state.clickStats = null;
    state.clickStatsFull = null;
    renderClickStats();
    renderFullClickStats();
    return;
  }
  if (!silent && !full && el.clickStats) el.clickStats.innerHTML = "<p class='stats-empty'>Загрузка статистики...</p>";
  if (!silent && full && el.clickStatsFullContent) el.clickStatsFullContent.innerHTML = "<p class='stats-empty'>Загрузка полного анализа...</p>";
  const scrollY = preserveScroll ? window.scrollY : 0;
  try {
    const payload = await api(`/api/stats/clicks${full ? "?full=1" : ""}`);
    if (full) {
      state.clickStatsFull = payload;
      state.clickStatsFullUpdatedAt = Date.now();
      renderFullClickStats();
      if (preserveScroll) {
        window.requestAnimationFrame(() => window.scrollTo({ top: scrollY }));
      }
      pulseStatsBlock(el.clickStatsFullContent);
    } else {
      state.clickStats = payload;
      state.clickStatsUpdatedAt = Date.now();
      renderClickStats();
      pulseStatsBlock(el.clickStats);
    }
  } catch (e) {
    if (!full && el.clickStats) {
      el.clickStats.innerHTML = `<p class='stats-empty'>Ошибка загрузки статистики: ${e.message}</p>`;
    }
    if (full && el.clickStatsFullContent) {
      el.clickStatsFullContent.innerHTML = `<p class='stats-empty'>Ошибка загрузки полного анализа: ${e.message}</p>`;
    }
  }
}

function normalizeTag(tag) {
  return String(tag || "").trim().toLowerCase();
}

function parseTagsInput(value) {
  const raw = String(value || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const seen = new Set();
  const tags = [];
  raw.forEach((tag) => {
    const key = normalizeTag(tag);
    if (!key || seen.has(key)) return;
    seen.add(key);
    tags.push(tag);
  });
  return tags;
}

function collectAllTags(categories) {
  const map = new Map();
  categories.forEach((cat) => {
    (cat.items || []).forEach((item) => {
      (item.tags || []).forEach((tag) => {
        const key = normalizeTag(tag);
        if (!key) return;
        if (!map.has(key)) map.set(key, String(tag).trim());
      });
    });
  });
  return Array.from(map.entries())
    .sort((a, b) => a[1].localeCompare(b[1], "ru"))
    .map(([key, label]) => ({ key, label }));
}

function buildTagSuggestions(tagsAlreadyUsed = []) {
  const used = new Set((tagsAlreadyUsed || []).map((t) => normalizeTag(t)));
  return collectAllTags(state.categories)
    .map((t) => t.label)
    .filter((tag) => !used.has(normalizeTag(tag)));
}

function appendTagToInput(input, tag) {
  if (!input) return;
  const next = parseTagsInput(input.value || "");
  const key = normalizeTag(tag);
  if (!next.some((t) => normalizeTag(t) === key)) next.push(tag);
  input.value = next.join(", ");
}

function renderTagFilters() {
  if (!el.tagFilters) return;
  if (!state.settings.show_tags_enabled) {
    state.selectedTag = null;
    el.tagFilters.classList.add("hidden");
    el.tagFilters.innerHTML = "";
    return;
  }
  const tags = collectAllTags(state.categories);
  if (!tags.length || !state.isSubscriber) {
    el.tagFilters.classList.add("hidden");
    el.tagFilters.innerHTML = "";
    return;
  }
  el.tagFilters.classList.remove("hidden");
  el.tagFilters.innerHTML = `
    <div class="tag-filter-label">${state.settings.tag_filters_title}</div>
    <div class="tag-chip-list">
      <button class="tag-chip ${state.selectedTag ? "" : "active"}" data-tag-key="">${state.settings.tag_all_text}</button>
      ${tags
        .map(
          (t) =>
            `<button class="tag-chip ${state.selectedTag === t.key ? "active" : ""}" data-tag-key="${t.key}">${t.label}</button>`,
        )
        .join("")}
    </div>
  `;
  el.tagFilters.querySelectorAll("[data-tag-key]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.tagKey || null;
      state.selectedTag = key || null;
      renderCategoryCards();
      if (state.selectedCategoryId) renderCategoryPage(byId(state.selectedCategoryId));
    });
  });
}

function showCategoryList() {
  state.selectedCategoryId = null;
  el.categoriesView.classList.remove("hidden");
  el.categoryView.classList.add("hidden");
}

function showCategoryPage(categoryId) {
  state.selectedCategoryId = categoryId;
  el.categoriesView.classList.add("hidden");
  el.categoryView.classList.remove("hidden");
  renderCategoryPage(byId(categoryId));
}

function bindSwipeBackNavigation() {
  if (document.body.dataset.swipeBound === "1") return;

  document.addEventListener("touchstart", (event) => {
    if (state.selectedCategoryId == null || el.categoryView?.classList.contains("hidden")) return;
    const target = event.target;
    if (target instanceof Element && target.closest("button, a.btn, input, textarea, select, .item-star, .tag-chip, .tag-suggest-chip")) {
      state.swipeBackGesture = null;
      return;
    }
    const touch = event.touches?.[0];
    if (!touch) return;
    state.swipeBackGesture = {
      startX: touch.clientX,
      startY: touch.clientY,
      active: true,
      decided: false,
    };
  }, { passive: true, capture: true });

  document.addEventListener("touchmove", (event) => {
    const gesture = state.swipeBackGesture;
    if (!gesture || !gesture.active || gesture.decided) return;
    const touch = event.touches?.[0];
    if (!touch) return;
    const dx = touch.clientX - gesture.startX;
    const dy = touch.clientY - gesture.startY;
    if (Math.abs(dy) > 18 && Math.abs(dy) > Math.abs(dx)) {
      gesture.active = false;
      gesture.decided = true;
      return;
    }
    if (dx > 18 && Math.abs(dx) > Math.abs(dy)) {
      gesture.decided = true;
    }
  }, { passive: true, capture: true });

  document.addEventListener("touchend", (event) => {
    const gesture = state.swipeBackGesture;
    state.swipeBackGesture = null;
    if (!gesture || !gesture.active || state.selectedCategoryId == null || el.categoryView?.classList.contains("hidden")) return;
    const touch = event.changedTouches?.[0];
    if (!touch) return;
    const dx = touch.clientX - gesture.startX;
    const dy = touch.clientY - gesture.startY;
    if (dx >= 72 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      logDebug("swipe-back");
      showCategoryList();
    }
  }, { passive: true, capture: true });

  document.body.dataset.swipeBound = "1";
}

async function loadSettings() {
  const data = await api("/api/settings");
  state.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  applySettingsToUi();
  if (canManage()) fillSettingsForm();
}

async function persistCategoryOrder() {
  const ids = Array.from(el.categories.querySelectorAll(".category-card[data-category-id]"))
    .map((n) => Number(n.dataset.categoryId))
    .filter(Boolean);
  await api("/api/reorder/categories", {
    method: "PUT",
    body: JSON.stringify({ category_ids: ids }),
  });
}

async function persistItemOrder(categoryId) {
  const itemList = el.categoryPage.querySelector(".item-list[data-public-item-list]");
  if (!itemList) return;
  const ids = Array.from(itemList.querySelectorAll(".item-public-row[data-item-id]"))
    .map((n) => Number(n.dataset.itemId))
    .filter(Boolean);
  await api("/api/reorder/items", {
    method: "PUT",
    body: JSON.stringify({ category_id: categoryId, item_ids: ids }),
  });
}

function resetSortables() {
  if (state.categorySortable) {
    state.categorySortable.destroy();
    state.categorySortable = null;
  }
  if (state.itemSortable) {
    state.itemSortable.destroy();
    state.itemSortable = null;
  }
}

function refreshCategorySortable() {
  if (state.categorySortable) {
    state.categorySortable.destroy();
    state.categorySortable = null;
  }
  if (!canManage() || !window.Sortable) return;
  state.categorySortable = new window.Sortable(el.categories, {
    animation: 150,
    draggable: ".category-card",
    delay: 180,
    delayOnTouchOnly: true,
    forceFallback: true,
    fallbackOnBody: true,
    fallbackTolerance: 0,
    touchStartThreshold: 3,
    ghostClass: "sortable-ghost",
    chosenClass: "sortable-chosen",
    dragClass: "sortable-drag",
    onStart: () => {
      state.justDragged = false;
    },
    onEnd: async () => {
      state.justDragged = true;
      window.setTimeout(() => {
        state.justDragged = false;
      }, 200);
      try {
        await persistCategoryOrder();
        await loadNavigation();
      } catch (e) {
        showAdminError(`Ошибка сортировки категорий: ${e.message}`);
      }
    },
  });
}

function refreshItemSortable(categoryId) {
  if (state.itemSortable) {
    state.itemSortable.destroy();
    state.itemSortable = null;
  }
  const list = el.categoryPage.querySelector(".item-list[data-public-item-list]");
  if (!canManage() || !window.Sortable || !list) return;
  state.itemSortable = new window.Sortable(list, {
    animation: 150,
    draggable: ".item-public-row",
    delay: 180,
    delayOnTouchOnly: true,
    forceFallback: true,
    fallbackOnBody: true,
    fallbackTolerance: 0,
    touchStartThreshold: 3,
    ghostClass: "sortable-ghost",
    chosenClass: "sortable-chosen",
    dragClass: "sortable-drag",
    onStart: () => {
      state.justDragged = false;
    },
    onEnd: async () => {
      state.justDragged = true;
      window.setTimeout(() => {
        state.justDragged = false;
      }, 200);
      try {
        await persistItemOrder(categoryId);
        const current = byId(categoryId);
        const list = el.categoryPage.querySelector(".item-list[data-public-item-list]");
        if (current && list) {
          const order = Array.from(list.querySelectorAll(".item-public-row[data-item-id]"))
            .map((n) => Number(n.dataset.itemId))
            .filter(Boolean);
          const map = new Map(current.items.map((it) => [it.id, it]));
          current.items = order.map((id) => map.get(id)).filter(Boolean);
        }
      } catch (e) {
        showAdminError(`Ошибка сортировки пунктов: ${e.message}`);
      }
    },
  });
}

function renderCategoryCards() {
  renderFavoritesPanel();
  renderFavoritesToggle();
  if (state.showFavoritesView) {
    const flatItems = getFlatItems();
    const byIdMap = new Map(flatItems.map((item) => [item.id, item]));
    const favoriteItems = state.favoriteItemIds.map((id) => byIdMap.get(id)).filter(Boolean);
    el.tagFilters.classList.add("hidden");
    if (el.inlineAddCategorySection) el.inlineAddCategorySection.classList.add("hidden");
    if (el.toggleAddCategoryFallback) {
      el.toggleAddCategoryFallback.closest(".admin-section")?.classList.add("hidden");
    }
    el.categories.classList.remove("categories-grid");
    el.categories.innerHTML = `
      <section class="favorites-view">
        <h3>${state.settings.favorites_title_text}</h3>
        <div class="favorites-list">
          ${
            favoriteItems.length
              ? favoriteItems
                  .map(
                    (item) => `
                <a class="favorite-link" href="${item.post_url}" target="_blank" rel="noopener">
                  <strong>${item.title}</strong>
                  <span>${item.category_title}</span>
                </a>
              `,
                  )
                  .join("")
              : `<p class='favorites-empty'>${state.settings.favorites_empty_text}</p>`
          }
        </div>
      </section>
    `;
    return;
  }
  el.categories.classList.add("categories-grid");
  renderTagFilters();
  el.categories.innerHTML = "";
  const categoriesCount = state.categories.length;
  const showInlineCategoryAdd = canManage() && categoriesCount > 0;
  if (el.inlineAddCategorySection) {
    el.inlineAddCategorySection.classList.toggle("hidden", !showInlineCategoryAdd);
  }
  if (el.toggleAddCategoryFallback) {
    el.toggleAddCategoryFallback.closest(".admin-section")?.classList.toggle("hidden", !canManage() || categoriesCount > 0);
  }

  state.categories.forEach((cat) => {
    const filteredItems = state.settings.show_tags_enabled && state.selectedTag
      ? (cat.items || []).filter((it) => (it.tags || []).some((tag) => normalizeTag(tag) === state.selectedTag))
      : (cat.items || []);
    if (state.settings.show_tags_enabled && state.selectedTag && !filteredItems.length) return;
    const progress = getCategoryProgress(cat);
    const showCardProgress = Boolean(state.settings.show_progress_enabled && cat.show_progress);
    const card = document.createElement("article");
    card.className = `category-card ${cat.card_style === "tile" ? "tile" : "wide"}`;
    card.dataset.categoryId = String(cat.id);
    if (cat.background_image) {
      card.style.backgroundImage = `linear-gradient(rgba(3, 8, 20, 0.72), rgba(3, 8, 20, 0.86)), url('${cat.background_image}')`;
      card.style.backgroundSize = "cover";
      card.style.backgroundPosition = "center";
    }

    card.innerHTML = `
      <div class="category-card-head">
        <h3>${cat.title}</h3>
      </div>
      ${
        !showCardProgress
          ? `<p class="category-card-count">${state.settings.item_count_label}: ${filteredItems.length}</p>`
          : ""
      }
      ${!cat.background_image ? `<p class='photo-hint'>${state.settings.category_card_photo_hint_text}</p>` : ""}
      ${
        showCardProgress
          ? `<div class="category-progress-wrap">
              <div class="progress-meta" data-card-progress-meta='${cat.id}'>${applyTemplate(state.settings.progress_card_meta_text, {
                viewed: progress.viewed,
                total: progress.total,
                percent: progress.percent,
                label: state.settings.progress_label_text,
              })}</div>
              <div class="progress-track"><div class="progress-bar" data-card-progress-bar='${cat.id}' style="width:${progress.percent}%"></div></div>
            </div>`
          : ""
      }
    `;

    card.addEventListener("click", (e) => {
      if (state.justDragged) return;
      showCategoryPage(cat.id);
    });

    el.categories.appendChild(card);
  });

  refreshCategorySortable();
}

async function createCategoryFromForm(values, afterSuccess) {
  if (!canManage()) return;
  showAdminError("");
  try {
    await api("/api/categories", {
      method: "POST",
      body: JSON.stringify({
        title: values.titleEl.value,
        description: values.descriptionEl.value,
        background_image: values.imageEl.value || null,
        banner_image: values.bannerEl.value || null,
        card_style: values.styleEl.value,
      }),
    });
    values.titleEl.value = "";
    values.descriptionEl.value = "";
    values.imageEl.value = "";
    values.bannerEl.value = "";
    values.styleEl.value = "wide";
    if (afterSuccess) afterSuccess();
    await loadNavigation();
  } catch (e) {
    showAdminError(`Ошибка категории: ${e.message}`);
  }
}

function renderCategoryPage(category) {
  if (!category) {
    el.categoryPage.innerHTML = `<p>${state.settings.category_not_found_text}</p>`;
    return;
  }

  const banner = category.banner_image
    ? `<div class='category-banner' style="background-image: linear-gradient(rgba(0,0,0,.25), rgba(0,0,0,.45)), url('${category.banner_image}')"></div>`
    : "";
  const progress = getCategoryProgress(category);

  const tagsEnabled = Boolean(state.settings.show_tags_enabled);
  const progressEnabled = Boolean(state.settings.show_progress_enabled && category.show_progress);

  const publicItems = category.items
    .filter((item) =>
      tagsEnabled && state.selectedTag ? (item.tags || []).some((tag) => normalizeTag(tag) === state.selectedTag) : true,
    )
    .map((item) => {
      const tagsLine = tagsEnabled ? (item.tags || []).map((tag) => `<span class='item-tag'>#${tag}</span>`).join("") : "";
      const itemTagSuggestions = tagsEnabled ? buildTagSuggestions(item.tags || []) : [];
      const controls = canManage()
        ? `
          <div class='admin-actions item-public-controls'>
            <button class='btn ghost' data-open-item-editor='${item.id}'>Редактировать пункт</button>
            <button class='btn danger' data-del-item='${item.id}'>Удалить пункт</button>
          </div>
          <div class='item-editor hidden' data-item-editor='${item.id}'>
            <div class='admin-block'>
              <div class='field'>
                <label class='field-label'>Название пункта</label>
                <input data-item-title='${item.id}' value='${item.title}' />
              </div>
              <div class='field'>
                <label class='field-label'>Ссылка на пост</label>
                <input data-item-url='${item.id}' value='${item.post_url}' />
              </div>
              <div class='field'>
                <label class='field-label'>URL изображения пункта (3:4)</label>
                <input data-item-image='${item.id}' value='${item.image_url || ""}' placeholder='https://site.com/item.jpg' />
              </div>
              <div class='field'>
                <label class='field-label'>Или загрузите изображение пункта</label>
                <input data-item-image-file='${item.id}' type='file' accept='image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.gif,.heic,.heif' />
                <div class='admin-actions'>
                  <button class='btn ghost' type='button' data-bot-upload-target="[data-item-image='${item.id}']" data-bot-upload-label='изображение пункта'>Загрузить через бота</button>
                </div>
              </div>
              <div class='field'>
                <label class='field-label'>Описание пункта</label>
                <textarea data-item-description='${item.id}' rows='2' placeholder='Краткое описание пункта'>${item.description || ""}</textarea>
              </div>
              ${
                tagsEnabled
                  ? `<div class='field'>
                      <label class='field-label'>Теги (через запятую)</label>
                      <input data-item-tags='${item.id}' value='${(item.tags || []).join(", ")}' placeholder='блог, продажи, контент' />
                    </div>
                    <div class='field'>
                      <label class='field-label'>Быстрый выбор из существующих тегов</label>
                      <div class='tag-suggestions'>
                        ${
                          itemTagSuggestions.length
                            ? itemTagSuggestions
                                .map(
                                  (tag) =>
                                    `<button type='button' class='tag-suggest-chip' data-add-item-tag='${item.id}' data-tag='${encodeURIComponent(tag)}'>#${tag}</button>`,
                                )
                                .join("")
                            : "<span class='tag-suggest-empty'>Нет доступных тегов</span>"
                        }
                      </div>
                    </div>`
                  : ""
              }
            </div>
            <div class='admin-actions'>
              <button class='btn save-btn' data-save-item='${item.id}'>Сохранить</button>
              <button class='btn ghost' data-cancel-item-editor='${item.id}'>Отмена</button>
            </div>
          </div>
        `
        : "";

      const progressClass = progressEnabled ? (isViewed(item.id) ? "viewed" : "unviewed") : "";
      return `
        <div class='item-public-row ${progressClass}' data-item-id='${item.id}'>
          <div class='item-public-top'>
            <a class='item-card ${item.image_url ? "" : "item-card-no-image"}' href='${item.post_url}' target='_blank' rel='noopener' data-item-link='${item.id}'>
              ${item.image_url ? `<div class='item-card-image-wrap'><img class='item-card-image' src='${item.image_url}' alt='${item.title}' /></div>` : ""}
              <div class='item-card-content'>
                <h4>${item.title}</h4>
                <p>${item.description || state.settings.item_description_empty_text}</p>
                ${tagsLine ? `<div class='item-tags'>${tagsLine}</div>` : ""}
              </div>
            </a>
            <button class='item-star ${isFavorite(item.id) ? "active" : ""}' type='button' data-toggle-favorite='${item.id}' title='${state.settings.favorites_button_text}'>♥</button>
          </div>
          ${controls}
        </div>
      `;
    })
    .join("");

  const adminMeta = canManage()
    ? `
      <section class='category-admin panel-internal'>
        <h3>Управление категорией</h3>
        <div class='admin-actions'>
          <button class='btn ghost' id='toggle-cat-editor'>Редактировать категорию</button>
          <button class='btn danger' id='delete-cat'>Удалить категорию</button>
        </div>
        <div class='item-editor hidden' id='cat-editor'>
          <div class='admin-block'>
            <div class='field'>
              <label class='field-label' for='edit-cat-title'>Название категории</label>
              <input id='edit-cat-title' value='${category.title}' />
            </div>
            <div class='field'>
              <label class='field-label' for='edit-cat-description'>Описание категории</label>
              <textarea id='edit-cat-description' rows='3' placeholder='Кратко опишите категорию'>${category.description || ""}</textarea>
            </div>
            <div class='field'>
              <label class='field-label' for='edit-cat-style'>Вид карточки</label>
              <select id='edit-cat-style'>
                <option value='wide' ${category.card_style === "wide" ? "selected" : ""}>Широкая</option>
                <option value='tile' ${category.card_style === "tile" ? "selected" : ""}>Квадрат</option>
              </select>
            </div>
            <div class='field'>
              <label class='field-label' for='edit-cat-bg'>URL фона карточки (wide 16:9, tile 1:1)</label>
              <input id='edit-cat-bg' value='${category.background_image || ""}' placeholder='https://site.com/category-bg.jpg' />
            </div>
            <div class='field'>
              <label class='field-label' for='edit-cat-bg-file'>Или загрузите фон карточки</label>
              <input id='edit-cat-bg-file' type='file' accept='image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.gif,.heic,.heif' />
              <div class='admin-actions'>
                <button class='btn ghost' type='button' data-bot-upload-target="#edit-cat-bg" data-bot-upload-label='фон категории'>Загрузить через бота</button>
              </div>
            </div>
            <div class='field'>
              <label class='field-label' for='edit-cat-banner'>URL баннера категории (8:3)</label>
              <input id='edit-cat-banner' value='${category.banner_image || ""}' placeholder='https://site.com/category-banner.jpg' />
            </div>
            <div class='field'>
              <label class='field-label' for='edit-cat-banner-file'>Или загрузите баннер категории</label>
              <input id='edit-cat-banner-file' type='file' accept='image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.gif,.heic,.heif' />
              <div class='admin-actions'>
                <button class='btn ghost' type='button' data-bot-upload-target="#edit-cat-banner" data-bot-upload-label='баннер категории'>Загрузить через бота</button>
              </div>
            </div>
          </div>
          <div class='admin-actions'>
            <button class='btn save-btn' id='save-cat-meta'>Сохранить категорию</button>
            <button class='btn ghost' id='cancel-cat-editor'>Отмена</button>
          </div>
        </div>
      </section>
    `
    : "";

  const addItemControls = canManage()
    ? `
      <div class='admin-actions'>
        <button class='btn ghost' id='toggle-add-item'>+ ${state.settings.create_item_button_text}</button>
      </div>
      <div class='admin-block add-item-form hidden' id='add-item-form'>
        <div class='field'>
          <label class='field-label' for='new-item-title'>Название пункта</label>
          <input id='new-item-title' placeholder='Например: Кто я такой?' />
        </div>
        <div class='field'>
          <label class='field-label' for='new-item-url'>Ссылка на пост</label>
          <input id='new-item-url' placeholder='https://t.me/channel/123' />
        </div>
        <div class='field'>
          <label class='field-label' for='new-item-image'>URL изображения пункта (3:4, опционально)</label>
          <input id='new-item-image' placeholder='https://site.com/item.jpg' />
        </div>
        <div class='field'>
          <label class='field-label' for='new-item-image-file'>Или загрузите изображение пункта</label>
          <input id='new-item-image-file' type='file' accept='image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.gif,.heic,.heif' />
          <div class='admin-actions'>
            <button class='btn ghost' type='button' data-bot-upload-target="#new-item-image" data-bot-upload-label='изображение пункта'>Загрузить через бота</button>
          </div>
        </div>
        <div class='field'>
          <label class='field-label' for='new-item-description'>Описание пункта</label>
          <textarea id='new-item-description' rows='2' placeholder='Краткое описание пункта'></textarea>
        </div>
        ${
          tagsEnabled
            ? `<div class='field'>
                <label class='field-label' for='new-item-tags'>Теги (через запятую)</label>
                <input id='new-item-tags' placeholder='блог, продажи, контент' />
              </div>
              <div class='field'>
                <label class='field-label'>Быстрый выбор из существующих тегов</label>
                <div class='tag-suggestions'>
                  ${
                    buildTagSuggestions([])
                      .map(
                        (tag) =>
                          `<button type='button' class='tag-suggest-chip' data-add-new-item-tag='1' data-tag='${encodeURIComponent(tag)}'>#${tag}</button>`,
                      )
                      .join("") || "<span class='tag-suggest-empty'>Пока нет тегов</span>"
                  }
                </div>
              </div>`
            : ""
        }
        <div class='admin-actions'>
        <button class='btn save-btn' id='add-item'>${state.settings.create_item_button_text}</button>
        <button class='btn ghost' id='cancel-add-item'>Отмена</button>
        </div>
      </div>
    `
    : "";

  el.categoryPage.innerHTML = `
    ${banner}
    <h2>${category.title}</h2>
    <p class='category-page-desc'>${category.description || state.settings.category_description_empty_text}</p>
    ${
      progressEnabled
        ? `<section class='panel-internal'>
            <h3>${state.settings.progress_page_title_text}</h3>
            <div class="progress-meta" data-page-progress-meta='${category.id}'>${applyTemplate(state.settings.progress_page_meta_text, {
              viewed: progress.viewed,
              total: progress.total,
              percent: progress.percent,
              label: state.settings.progress_label_text,
            })}</div>
            <div class="progress-track"><div class="progress-bar" data-page-progress-bar='${category.id}' style="width:${progress.percent}%"></div></div>
          </section>`
        : ""
    }
    <section class='panel-internal'>
      <h3>${state.settings.items_section_title}</h3>
      <div class='item-list' data-public-item-list='${category.id}'>${publicItems || `<p>${state.settings.no_items_filtered_text}</p>`}</div>
      ${addItemControls}
    </section>
    ${adminMeta}
  `;

  el.categoryPage.querySelectorAll(".item-card").forEach((link) => {
    link.addEventListener("click", async (event) => {
      if (state.justDragged) {
        event.preventDefault();
        return;
      }
      const itemId = Number(link.dataset.itemLink);
      if (!Number.isFinite(itemId)) return;
      setViewed(itemId, true);
      renderFavoritesPanel();
      const row = link.closest(".item-public-row");
      if (progressEnabled && row) {
        row.classList.remove("unviewed");
        row.classList.add("viewed");
      }
      updateCategoryProgressUi(category);
      try {
        await fetch(`/api/views/${itemId}`, {
          method: "POST",
          headers: {
            "X-Telegram-Init-Data": state.authHeader,
          },
          keepalive: true,
        });
      } catch {
        // silent fallback: local mark is enough for UX
      }
    });
  });

  document.querySelectorAll("[data-toggle-favorite]").forEach((b) => {
    b.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const id = Number(b.dataset.toggleFavorite);
      showAdminError("");
      try {
        if (isFavorite(id)) {
          await api(`/api/favorites/${id}`, { method: "DELETE" });
          setFavorite(id, false);
        } else {
          await api(`/api/favorites/${id}`, { method: "POST" });
          setFavorite(id, true);
        }
        renderFavoritesToggle();
        renderCategoryPage(byId(category.id));
      } catch (e) {
        showAdminError(`Ошибка избранного: ${e.message}`);
      }
    });
  });

  if (!canManage()) return;

  function getCategoryEditorValues() {
    return {
      title: document.getElementById("edit-cat-title")?.value || "",
      description: document.getElementById("edit-cat-description")?.value || "",
      style: document.getElementById("edit-cat-style")?.value || "wide",
      background_image: document.getElementById("edit-cat-bg")?.value || "",
      banner_image: document.getElementById("edit-cat-banner")?.value || "",
    };
  }

  function isCategoryEditorDirty() {
    const editor = document.getElementById("cat-editor");
    if (!editor || !editor.dataset.openSnapshot) return false;
    const current = JSON.stringify(getCategoryEditorValues());
    return current !== editor.dataset.openSnapshot;
  }

  function getItemEditorValues(itemId) {
    return {
      title: document.querySelector(`[data-item-title='${itemId}']`)?.value || "",
      post_url: document.querySelector(`[data-item-url='${itemId}']`)?.value || "",
      image_url: document.querySelector(`[data-item-image='${itemId}']`)?.value || "",
      description: document.querySelector(`[data-item-description='${itemId}']`)?.value || "",
      tags: document.querySelector(`[data-item-tags='${itemId}']`)?.value || "",
    };
  }

  function isItemEditorDirty(itemId) {
    const editor = document.querySelector(`[data-item-editor='${itemId}']`);
    if (!editor || !editor.dataset.openSnapshot) return false;
    const current = JSON.stringify(getItemEditorValues(itemId));
    return current !== editor.dataset.openSnapshot;
  }

  document.querySelectorAll("[data-open-item-editor]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const itemId = btn.dataset.openItemEditor;
      const editor = document.querySelector(`[data-item-editor='${itemId}']`);
      if (!editor) return;
      const willOpen = editor.classList.contains("hidden");
      if (!willOpen && isItemEditorDirty(itemId)) {
        const ok = window.confirm("Закрыть редактор пункта? Несохраненные изменения будут потеряны.");
        if (!ok) return;
      }
      editor.classList.toggle("hidden");
      if (editor.classList.contains("hidden")) {
        editor.dataset.openSnapshot = "";
        btn.textContent = "Редактировать пункт";
      } else {
        editor.dataset.openSnapshot = JSON.stringify(getItemEditorValues(itemId));
        btn.textContent = "Скрыть редактор";
      }
    });
  });

  document.querySelectorAll("[data-cancel-item-editor]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const itemId = btn.dataset.cancelItemEditor;
      const editor = document.querySelector(`[data-item-editor='${itemId}']`);
      if (!editor) return;
      if (isItemEditorDirty(itemId)) {
        const ok = window.confirm("Отменить редактирование? Несохраненные изменения будут потеряны.");
        if (!ok) return;
      }
      editor.classList.add("hidden");
      editor.dataset.openSnapshot = "";
      const toggleBtn = document.querySelector(`[data-open-item-editor='${itemId}']`);
      if (toggleBtn) toggleBtn.textContent = "Редактировать пункт";
    });
  });

  document.getElementById("edit-cat-bg-file")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    showAdminError("");
    try {
      const uploaded = await uploadImageFile(file);
      await assignUploadedAsset(document.getElementById("edit-cat-bg"), uploaded.url);
    } catch (err) {
      showAdminError(`Ошибка загрузки: ${err.message}`);
    }
  });

  document.getElementById("edit-cat-banner-file")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    showAdminError("");
    try {
      const uploaded = await uploadImageFile(file);
      await assignUploadedAsset(document.getElementById("edit-cat-banner"), uploaded.url);
    } catch (err) {
      showAdminError(`Ошибка загрузки: ${err.message}`);
    }
  });

  document.getElementById("save-cat-meta")?.addEventListener("click", async () => {
    showAdminError("");
    try {
      await api(`/api/categories/${category.id}`, {
        method: "PUT",
        body: JSON.stringify({
          title: document.getElementById("edit-cat-title").value,
          description: document.getElementById("edit-cat-description").value,
          background_image: document.getElementById("edit-cat-bg").value || null,
          banner_image: document.getElementById("edit-cat-banner").value || null,
          card_style: document.getElementById("edit-cat-style").value,
        }),
      });
      const editor = document.getElementById("cat-editor");
      if (editor) editor.dataset.openSnapshot = JSON.stringify(getCategoryEditorValues());
      await loadNavigation();
    } catch (e) {
      showAdminError(`Ошибка категории: ${e.message}`);
    }
  });

  document.getElementById("toggle-cat-editor")?.addEventListener("click", () => {
    const editor = document.getElementById("cat-editor");
    if (!editor) return;
    const willOpen = editor.classList.contains("hidden");
    if (!willOpen && isCategoryEditorDirty()) {
      const ok = window.confirm("Закрыть редактор категории? Несохраненные изменения будут потеряны.");
      if (!ok) return;
    }
    editor.classList.toggle("hidden");
    const btn = document.getElementById("toggle-cat-editor");
    if (editor.classList.contains("hidden")) {
      editor.dataset.openSnapshot = "";
      if (btn) btn.textContent = "Редактировать категорию";
    } else {
      editor.dataset.openSnapshot = JSON.stringify(getCategoryEditorValues());
      if (btn) btn.textContent = "Скрыть редактор категории";
    }
  });

  document.getElementById("cancel-cat-editor")?.addEventListener("click", () => {
    const editor = document.getElementById("cat-editor");
    if (!editor) return;
    if (isCategoryEditorDirty()) {
      const ok = window.confirm("Отменить редактирование категории? Несохраненные изменения будут потеряны.");
      if (!ok) return;
    }
    editor.classList.add("hidden");
    editor.dataset.openSnapshot = "";
    const btn = document.getElementById("toggle-cat-editor");
    if (btn) btn.textContent = "Редактировать категорию";
  });

  document.getElementById("delete-cat")?.addEventListener("click", async () => {
    showAdminError("");
    try {
      await api(`/api/categories/${category.id}`, { method: "DELETE" });
      showCategoryList();
      await loadNavigation();
    } catch (e) {
      showAdminError(`Ошибка категории: ${e.message}`);
    }
  });

  document.querySelectorAll("[data-save-item]").forEach((b) => {
    b.addEventListener("click", async () => {
      const id = Number(b.dataset.saveItem);
      showAdminError("");
      try {
        const tagsInput = document.querySelector(`[data-item-tags='${id}']`);
        const existing = (category.items || []).find((it) => it.id === id);
        await api(`/api/items/${id}`, {
          method: "PUT",
          body: JSON.stringify({
            title: document.querySelector(`[data-item-title='${id}']`).value,
            post_url: document.querySelector(`[data-item-url='${id}']`).value,
            image_url: document.querySelector(`[data-item-image='${id}']`).value || null,
            description: document.querySelector(`[data-item-description='${id}']`).value || "",
            tags: tagsInput ? parseTagsInput(tagsInput.value || "") : (existing?.tags || []),
          }),
        });
        const editor = document.querySelector(`[data-item-editor='${id}']`);
        if (editor) editor.dataset.openSnapshot = JSON.stringify(getItemEditorValues(id));
        await loadNavigation();
      } catch (e) {
        showAdminError(`Ошибка пункта: ${e.message}`);
      }
    });
  });

  document.querySelectorAll("[data-item-image-file]").forEach((inp) => {
    inp.addEventListener("change", async (e) => {
      const itemId = inp.dataset.itemImageFile;
      const file = e.target.files?.[0];
      if (!file) return;
      showAdminError("");
      try {
        const uploaded = await uploadImageFile(file);
        const target = document.querySelector(`[data-item-image='${itemId}']`);
        if (target) await assignUploadedAsset(target, uploaded.url);
      } catch (err) {
        showAdminError(`Ошибка загрузки: ${err.message}`);
      }
    });
  });

  document.querySelectorAll("[data-add-item-tag]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const itemId = btn.dataset.addItemTag;
      const tag = decodeURIComponent(btn.dataset.tag || "");
      appendTagToInput(document.querySelector(`[data-item-tags='${itemId}']`), tag);
    });
  });

  document.querySelectorAll("[data-del-item]").forEach((b) => {
    b.addEventListener("click", async () => {
      const id = Number(b.dataset.delItem);
      showAdminError("");
      try {
        await api(`/api/items/${id}`, { method: "DELETE" });
        await loadNavigation();
      } catch (e) {
        showAdminError(`Ошибка пункта: ${e.message}`);
      }
    });
  });

  document.getElementById("toggle-add-item")?.addEventListener("click", () => {
    const form = document.getElementById("add-item-form");
    form?.classList.toggle("hidden");
  });

  document.getElementById("cancel-add-item")?.addEventListener("click", () => {
    document.getElementById("add-item-form")?.classList.add("hidden");
  });

  document.getElementById("add-item")?.addEventListener("click", async () => {
    showAdminError("");
    try {
      await api("/api/items", {
        method: "POST",
        body: JSON.stringify({
          category_id: category.id,
          title: document.getElementById("new-item-title").value,
          post_url: document.getElementById("new-item-url").value,
          image_url: document.getElementById("new-item-image").value || null,
          description: document.getElementById("new-item-description").value || "",
          tags: tagsEnabled ? parseTagsInput(document.getElementById("new-item-tags")?.value || "") : [],
        }),
      });
      await loadNavigation();
    } catch (e) {
      showAdminError(`Ошибка пункта: ${e.message}`);
    }
  });

  document.getElementById("new-item-image-file")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    showAdminError("");
    try {
      const uploaded = await uploadImageFile(file);
      await assignUploadedAsset(document.getElementById("new-item-image"), uploaded.url);
    } catch (err) {
      showAdminError(`Ошибка загрузки: ${err.message}`);
    }
  });

  document.querySelectorAll("[data-add-new-item-tag]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tag = decodeURIComponent(btn.dataset.tag || "");
      appendTagToInput(document.getElementById("new-item-tags"), tag);
    });
  });

  refreshItemSortable(category.id);
}

async function loadNavigation() {
  const data = await api("/api/navigation");
  state.categories = data.categories || [];
  state.favoriteItemIds = (data.favorite_item_ids || []).map((x) => Number(x)).filter(Number.isFinite);
  state.viewedItemIds = (data.viewed_item_ids || []).map((x) => Number(x)).filter(Number.isFinite);
  renderCategoryCards();
  if (state.selectedCategoryId) {
    renderCategoryPage(byId(state.selectedCategoryId));
  }
}

function ensureAdminToggleBound() {
  if (!el.adminToggle || el.adminToggle.dataset.bound === "1") return;
  el.adminToggle.addEventListener("click", () => {
    el.admin.classList.toggle("hidden");
    updateClickStatsAutoRefresh();
  });
  el.adminToggle.dataset.bound = "1";
}

async function unlockToNavigation() {
  el.locked.classList.add("hidden");
  el.content.classList.remove("hidden");
  await loadNavigation();
  renderFavoritesToggle();
  if (state.isAdmin) {
    el.adminToggle.classList.remove("hidden");
    applySettingsToUi();
    ensureAdminToggleBound();
  }
}

async function boot() {
  restorePendingBotUploads();
  ensureBotUploadPolling();
  state.authHeader = tg?.initData || "";
  if (!state.authHeader) {
    if (isLocalDevHost()) {
      el.userLine.textContent = "Локальный запуск (без Telegram initData)";
    } else {
      showTelegramLaunchHint();
      return;
    }
  }

  try {
    const me = await api("/api/me");
    state.isAdmin = me.is_admin;
    state.isSubscriber = me.is_subscriber;
    const usernamePart = me.username ? ` (@${me.username})` : "";
    el.userLine.textContent = `${me.display_name}${usernamePart}`;

    const channelLink = String(me.channel_id).startsWith("@") ? `https://t.me/${String(me.channel_id).slice(1)}` : "https://t.me";
    el.joinLink.href = channelLink;

    await loadSettings();

    if (!state.isSubscriber) {
      el.lockedText.textContent = state.settings.locked_text;
      el.locked.classList.remove("hidden");
      if (!state.accessPollTimer) {
        state.accessPollTimer = window.setInterval(async () => {
          try {
            const probe = await api("/api/me");
            if (probe.is_subscriber) {
              window.clearInterval(state.accessPollTimer);
              state.accessPollTimer = null;
              state.isSubscriber = true;
              await unlockToNavigation();
            }
          } catch {
            // ignore transient probe errors
          }
        }, 4000);
      }
      return;
    }

    el.content.classList.remove("hidden");
    await loadNavigation();
    renderFavoritesToggle();

    if (state.isAdmin) {
      el.adminToggle.classList.remove("hidden");
      applySettingsToUi();
      ensureAdminToggleBound();
    }
  } catch (e) {
    el.userLine.textContent = `Ошибка: ${e.message}`;
  }
}

el.recheckAccess?.addEventListener("click", async () => {
  try {
    const me = await api("/api/me");
    if (me.is_subscriber) {
      state.isSubscriber = true;
      if (state.accessPollTimer) {
        window.clearInterval(state.accessPollTimer);
        state.accessPollTimer = null;
      }
      await unlockToNavigation();
      return;
    }
    el.lockedText.textContent = "Пока не видим подписку на канал. Подождите 3-10 секунд и нажмите снова.";
  } catch {
    el.lockedText.textContent = "Не удалось проверить подписку. Проверьте интернет и попробуйте снова.";
  }
});

el.joinLink?.addEventListener("click", () => {
  el.recheckAccess?.classList.remove("hidden");
});

el.backToCategories?.addEventListener("click", () => {
  showCategoryList();
});

el.favoritesToggle?.addEventListener("click", () => {
  state.showFavoritesView = !state.showFavoritesView;
  showCategoryList();
  renderCategoryCards();
});

el.openFullClickStats?.addEventListener("click", async () => {
  if (!canManage()) return;
  showStatsPage();
  await loadClickStats(true);
  updateClickStatsAutoRefresh();
});

el.closeFullClickStats?.addEventListener("click", () => {
  hideStatsPage();
  if (canManage()) el.admin.classList.remove("hidden");
  updateClickStatsAutoRefresh();
});

el.toggleClickStats?.addEventListener("click", async () => {
  state.clickStatsExpanded = !state.clickStatsExpanded;
  updateClickStatsToggleUi();
  if (state.clickStatsExpanded && canManage()) {
    await loadClickStats();
  }
  updateClickStatsAutoRefresh();
});

el.saveSettings?.addEventListener("click", async () => {
  if (!canManage()) return;
  showAdminError("");
  try {
    await api("/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        app_title: el.settingsAppTitle.value,
        locked_title: el.settingsLockedTitle.value,
        locked_text: el.settingsLockedText.value,
        join_button_text: el.settingsJoinButtonText.value,
        recheck_button_text: el.settingsRecheckButtonText.value,
        categories_title: el.settingsCategoriesTitle.value,
        item_count_label: el.settingsItemCountLabel.value,
        items_section_title: el.settingsItemsSectionTitle.value,
        favorites_button_text: el.settingsFavoritesButtonText.value,
        favorites_title_text: el.settingsFavoritesTitleText.value,
        back_to_categories_text: el.settingsBackToCategoriesText.value,
        tag_filters_title: el.settingsTagFiltersTitle.value,
        tag_all_text: el.settingsTagAllText.value,
        progress_label_text: el.settingsProgressLabelText.value,
        progress_page_title_text: el.settingsProgressPageTitleText.value,
        body_font_choice: el.settingsBodyFontChoice.value,
        body_font_label: el.settingsBodyFontLabel.value,
        body_font_url: el.settingsBodyFontUrl.value || null,
        heading_font_choice: el.settingsHeadingFontChoice.value,
        heading_font_label: el.settingsHeadingFontLabel.value,
        heading_font_url: el.settingsHeadingFontUrl.value || null,
        show_progress_enabled: Boolean(el.settingsShowProgressEnabled?.checked),
        show_tags_enabled: Boolean(el.settingsShowTagsEnabled?.checked),
        admin_title: state.settings.admin_title,
        main_background_image: el.settingsMainBg.value || null,
      }),
    });
    await loadSettings();
    await loadNavigation();
  } catch (e) {
    showAdminError(`Ошибка настроек: ${e.message}`);
  }
});

el.createCategory?.addEventListener("click", async () => {
  await createCategoryFromForm(
    {
      titleEl: el.newCategoryTitle,
      descriptionEl: el.newCategoryDescription,
      imageEl: el.newCategoryImage,
      bannerEl: el.newCategoryBanner,
      styleEl: el.newCategoryStyle,
    },
    () => el.addCategoryForm?.classList.add("hidden"),
  );
});

el.toggleAddCategory?.addEventListener("click", () => {
  el.addCategoryForm?.classList.toggle("hidden");
});

el.cancelAddCategory?.addEventListener("click", () => {
  el.addCategoryForm?.classList.add("hidden");
});

el.createCategoryFallback?.addEventListener("click", async () => {
  await createCategoryFromForm(
    {
      titleEl: el.newCategoryTitleFallback,
      descriptionEl: el.newCategoryDescriptionFallback,
      imageEl: el.newCategoryImageFallback,
      bannerEl: el.newCategoryBannerFallback,
      styleEl: el.newCategoryStyleFallback,
    },
    () => el.addCategoryFormFallback?.classList.add("hidden"),
  );
});

el.toggleAddCategoryFallback?.addEventListener("click", () => {
  el.addCategoryFormFallback?.classList.toggle("hidden");
});

el.cancelAddCategoryFallback?.addEventListener("click", () => {
  el.addCategoryFormFallback?.classList.add("hidden");
});

el.settingsMainBgFile?.addEventListener("change", async (e) => {
  if (!canManage()) return;
  const file = e.target.files?.[0];
  if (!file) return;
  showAdminError("");
  try {
    const uploaded = await uploadImageFile(file);
    await assignUploadedAsset(el.settingsMainBg, uploaded.url);
  } catch (err) {
    showAdminError(`Ошибка загрузки: ${err.message}`);
  }
});

el.settingsBodyFontFile?.addEventListener("change", async (e) => {
  if (!canManage()) return;
  const file = e.target.files?.[0];
  if (!file) return;
  showAdminError("");
  try {
    const uploaded = await uploadAssetFile(file);
    el.settingsBodyFontUrl.value = uploaded.url;
    if (!el.settingsBodyFontLabel.value.trim()) {
      el.settingsBodyFontLabel.value = file.name.replace(/\.[^.]+$/, "");
    }
  } catch (err) {
    showAdminError(`Ошибка загрузки шрифта: ${err.message}`);
  }
});

el.settingsHeadingFontFile?.addEventListener("change", async (e) => {
  if (!canManage()) return;
  const file = e.target.files?.[0];
  if (!file) return;
  showAdminError("");
  try {
    const uploaded = await uploadAssetFile(file);
    el.settingsHeadingFontUrl.value = uploaded.url;
    if (!el.settingsHeadingFontLabel.value.trim()) {
      el.settingsHeadingFontLabel.value = file.name.replace(/\.[^.]+$/, "");
    }
  } catch (err) {
    showAdminError(`Ошибка загрузки шрифта: ${err.message}`);
  }
});

el.newCategoryImageFile?.addEventListener("change", async (e) => {
  if (!canManage()) return;
  const file = e.target.files?.[0];
  if (!file) return;
  showAdminError("");
  try {
    const uploaded = await uploadImageFile(file);
    await assignUploadedAsset(el.newCategoryImage, uploaded.url);
  } catch (err) {
    showAdminError(`Ошибка загрузки: ${err.message}`);
  }
});

el.newCategoryBannerFile?.addEventListener("change", async (e) => {
  if (!canManage()) return;
  const file = e.target.files?.[0];
  if (!file) return;
  showAdminError("");
  try {
    const uploaded = await uploadImageFile(file);
    await assignUploadedAsset(el.newCategoryBanner, uploaded.url);
  } catch (err) {
    showAdminError(`Ошибка загрузки: ${err.message}`);
  }
});

el.newCategoryImageFileFallback?.addEventListener("change", async (e) => {
  if (!canManage()) return;
  const file = e.target.files?.[0];
  if (!file) return;
  showAdminError("");
  try {
    const uploaded = await uploadImageFile(file);
    await assignUploadedAsset(el.newCategoryImageFallback, uploaded.url);
  } catch (err) {
    showAdminError(`Ошибка загрузки: ${err.message}`);
  }
});

el.newCategoryBannerFileFallback?.addEventListener("change", async (e) => {
  if (!canManage()) return;
  const file = e.target.files?.[0];
  if (!file) return;
  showAdminError("");
  try {
    const uploaded = await uploadImageFile(file);
    await assignUploadedAsset(el.newCategoryBannerFallback, uploaded.url);
  } catch (err) {
    showAdminError(`Ошибка загрузки: ${err.message}`);
  }
});

el.toggleUserPreview?.addEventListener("click", async () => {
  state.previewAsUser = !state.previewAsUser;
  if (state.previewAsUser) {
    el.admin.classList.add("hidden");
    hideStatsPage();
    stopClickStatsAutoRefresh();
  } else {
    fillSettingsForm();
  }
  applySettingsToUi();
  renderClickStats();
  await loadNavigation();
});

updateClickStatsToggleUi();
bindButtonPressFeedback();
bindSwipeBackNavigation();
bindCollapsibleToggle(el.toggleTextSettings, el.textSettingsCollapsible, {
  closed: "Показать тексты",
  open: "Скрыть тексты",
});
bindCollapsibleToggle(el.toggleFontSettings, el.fontSettingsCollapsible, {
  closed: "Показать шрифты",
  open: "Скрыть шрифты",
});

bindDebugLogging();
boot();
