/* ==========================================================================
 * PinBot Mini App — frontend application
 * --------------------------------------------------------------------------
 * Vanilla JS, no build step.
 *
 * Security model:
 *  - All dynamic UI is built with DOM APIs (h() + textContent). No innerHTML,
 *    no inline event handlers, no eval/new Function/document.write.
 *  - URLs coming from the DB/settings are validated before being used as
 *    href/src: external links must be http(s) (assets: https), uploaded files
 *    are addressed as asset://<32hex> and resolved through getAsset into a
 *    cached data: URL before they reach img.src / FontFace / CSS.
 *  - CSS background images are loaded through a validated <img> element.
 *
 * Transport: every API call goes through the official
 * Telegram.WebApp.Serverless.call SDK (all endpoints are POST + JSON; initData
 * is attached by the SDK). The legacy REST-style api(path, opts) call sites
 * are kept and mapped to endpoint names + inputs by resolveEndpointCall().
 * ========================================================================== */
(() => {
  "use strict";

  /* ------------------------------------------------------------------ *
   * Telegram WebApp bootstrap
   * ------------------------------------------------------------------ */
  const tg = window.Telegram?.WebApp;
  try {
    tg?.ready();
    tg?.expand();
    tg?.setHeaderColor?.("#0b0d14");
    tg?.setBackgroundColor?.("#080a10");
  } catch {
    // Telegram WebApp API may be partially unavailable in a plain browser.
  }

  /* ------------------------------------------------------------------ *
   * Constants
   * ------------------------------------------------------------------ */
  const SESSION_EXPIRED_MESSAGE = "Сессия устарела — переоткройте Mini App из Telegram.";
  const STORAGE_PENDING_UPLOADS = "pinbot.pendingBotUploads";
  const BOT_UPLOAD_STALE_MS = 30 * 60 * 1000;
  const BOT_UPLOAD_POLL_MS = 2500;
  const ACCESS_POLL_MS = 5000;
  const STATS_REFRESH_MS = 60_000;
  const MAX_DESC_LEN = 5000;
  const MAX_TAG_COUNT = 20;
  const MAX_TAG_LEN = 50;
  const ROUTE_ADMIN_TABS = ["overview", "categories", "analytics", "appearance", "posting", "service"];
  const ASSET_URL_RE = /^asset:\/\/[a-f0-9]{32}$/;
  const SAFE_TARGET_SELECTOR_RE = /^(#[A-Za-z0-9_-]+|\[data-item-image='\d+'\])$/;
  const FORBIDDEN_URL_CHARS_RE = /["'<>`\\]/;
  // Telegram Serverless asset limits (see CONFIG.maxAssetBytes in tgcloud/lib/config.js):
  // SQLite cannot store a single value > 1,048,576 bytes, so the server limit
  // is 1,000,000 decoded bytes. Images are compressed to ≤ 0.9 MB and the
  // remaining upload types keep some headroom under the 1 MB hard cap.
  const ASSET_CONCURRENCY = 4;
  const MAX_ASSET_BYTES = 1_000_000;
  const IMAGE_TARGET_BYTES = 900_000;
  const RAW_IMAGE_MAX_BYTES = 900_000;
  const GIF_RAW_MAX_BYTES = 950_000;
  const FONT_MAX_BYTES = 950_000;
  const IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  const FONT_EXTENSIONS = [".ttf", ".otf", ".woff", ".woff2"];
  const MIME_BY_EXT = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif",
    ttf: "font/ttf",
    otf: "font/otf",
    woff: "font/woff",
    woff2: "font/woff2",
  };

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

  const FONT_PRESETS = {
    manrope: '"Manrope", "Segoe UI", sans-serif',
    trebuchet: '"Trebuchet MS", "Segoe UI", sans-serif',
    georgia: "Georgia, serif",
    arial: 'Arial, "Helvetica Neue", sans-serif',
    courier: '"Courier New", monospace',
  };

  // element id ↔ settings key (all editable text settings)
  const SETTINGS_TEXT_FIELDS = {
    app_title: "settings-app-title",
    locked_title: "settings-locked-title",
    locked_text: "settings-locked-text",
    join_button_text: "settings-join-button-text",
    recheck_button_text: "settings-recheck-button-text",
    categories_title: "settings-categories-title",
    item_count_label: "settings-item-count-label",
    items_section_title: "settings-items-section-title",
    favorites_button_text: "settings-favorites-button-text",
    favorites_back_text: "settings-favorites-back-text",
    favorites_title_text: "settings-favorites-title-text",
    favorites_empty_text: "settings-favorites-empty-text",
    back_to_categories_text: "settings-back-to-categories-text",
    tag_filters_title: "settings-tag-filters-title",
    tag_all_text: "settings-tag-all-text",
    progress_label_text: "settings-progress-label-text",
    progress_page_title_text: "settings-progress-page-title-text",
    progress_card_meta_text: "settings-progress-card-meta-text",
    progress_page_meta_text: "settings-progress-page-meta-text",
    body_font_label: "settings-body-font-label",
    heading_font_label: "settings-heading-font-label",
    admin_title: "settings-admin-title",
    admin_toggle_text: "settings-admin-toggle-text",
    category_not_found_text: "settings-category-not-found-text",
    category_banner_empty_text: "settings-category-banner-empty-text",
    category_description_empty_text: "settings-category-description-empty-text",
    item_description_empty_text: "settings-item-description-empty-text",
    no_items_filtered_text: "settings-no-items-filtered-text",
    category_card_photo_hint_text: "settings-category-card-photo-hint-text",
    item_photo_hint_text: "settings-item-photo-hint-text",
  };
  const SETTINGS_SELECT_FIELDS = {
    body_font_choice: "settings-body-font-choice",
    heading_font_choice: "settings-heading-font-choice",
  };
  const SETTINGS_URL_FIELDS = {
    body_font_url: "settings-body-font-url",
    heading_font_url: "settings-heading-font-url",
    main_background_image: "settings-main-bg",
  };
  const SETTINGS_CHECKBOX_FIELDS = {
    show_progress_enabled: "settings-show-progress-enabled",
    show_tags_enabled: "settings-show-tags-enabled",
  };

  /* ------------------------------------------------------------------ *
   * State
   * ------------------------------------------------------------------ */
  const state = {
    viewMode: "boot", // boot | locked | fatal | app
    booting: false,
    authReady: false,
    sessionExpired: false,
    authHeader: "",
    me: null,
    isAdmin: false,
    isSubscriber: false,
    hasAccess: false,
    settings: { ...DEFAULT_SETTINGS },
    previewAsUser: false,
    adminReturnTab: "overview",
    adminTab: "overview",
    route: null,
    routeScheduled: false,
    routeInitialized: false,
    categoryEnteredDirectly: true,
    catalogScroll: 0,
    searchQuery: "",
    selectedTag: null,
    categoryTag: null,
    adminCategoryFilter: "",
    categories: [],
    favoriteItemIds: [],
    viewedItemIds: [],
    // stats / analytics
    clickStats: null,
    clickStatsFull: null,
    clickStatsUpdatedAt: null,
    clickStatsFullUpdatedAt: null,
    clickStatsLoading: false,
    clickStatsError: "",
    analyticsLoading: false,
    clickStatsFullError: "",
    statsInFlight: { summary: false, full: false },
    statsTimer: null,
    // channel posting
    postingPosts: [],
    postingLoading: false,
    postingLoaded: false,
    postingError: "",
    postingInFlight: false,
    postingStarting: false,
    postingBotUsername: "",
    postingTzOffsetMinutes: null,
    postingAutoRefreshAt: 0,
    // auth polling
    accessPollTimer: null,
    probingAccess: false,
    // bot uploads
    pendingBotUploads: {},
    botUploadPollTimer: null,
    // debug log
    debugLogEntries: [],
    debugLoggingEnabled: false,
    pendingFilePicker: null,
    // drag & drop
    categorySortable: null,
    adminCategorySortable: null,
    itemSortable: null,
    justDragged: false,
    // dirty / editors
    settingsSnapshot: "",
    pendingCategoryEditId: null,
    pendingAddItemCategoryId: null,
    // modal / fatal
    fatal: { kind: null, retry: null },
    confirmResolver: null,
    lastFocusedBeforeModal: null,
  };

  const loadedFontCache = new Set();
  // asset://<id> -> data:<mime>;base64,... (filled by preload/getAsset/uploadAsset).
  const assetCache = new Map();
  const assetInflight = new Map();
  const assetQueue = [];
  let assetActive = 0;
  let webpEncodeSupport = null;

  /* ------------------------------------------------------------------ *
   * DOM references (static shell elements from index.html)
   * ------------------------------------------------------------------ */
  const $id = (id) => document.getElementById(id);
  const el = {
    bootScreen: $id("boot-screen"),
    appShell: $id("app-shell"),
    appBgImg: $id("app-bg-img"),
    topbar: $id("topbar"),
    brandLink: $id("brand-link"),
    appTitle: $id("app-title"),
    userChip: $id("user-chip"),
    userAvatar: $id("user-avatar"),
    userLine: $id("user-line"),
    headerSearchBtn: $id("header-search-btn"),
    headerFavoritesBtn: $id("header-favorites-btn"),
    headerFavCount: $id("header-fav-count"),
    headerAdminBtn: $id("header-admin-btn"),
    previewBanner: $id("preview-banner"),
    exitPreview: $id("exit-preview"),
    main: $id("main"),

    fatalView: $id("fatal-view"),
    fatalIcon: $id("fatal-icon"),
    fatalEyebrow: $id("fatal-eyebrow"),
    fatalTitle: $id("fatal-title"),
    fatalText: $id("fatal-text"),
    fatalHint: $id("fatal-hint"),
    fatalRetry: $id("fatal-retry"),

    locked: $id("locked"),
    lockedTitle: $id("locked-title"),
    lockedText: $id("locked-text"),
    lockedFeedback: $id("locked-feedback"),
    joinLink: $id("join-link"),
    recheckAccess: $id("recheck-access"),

    catalogView: $id("catalog-view"),
    categoriesTitle: $id("categories-title"),
    catalogSubtitle: $id("catalog-subtitle"),
    searchInput: $id("search-input"),
    searchClear: $id("search-clear"),
    catalogAdminBar: $id("catalog-admin-bar"),
    catalogAdminHint: $id("catalog-admin-hint"),
    tagFilters: $id("tag-filters"),
    categories: $id("categories"),
    searchResults: $id("search-results"),
    catalogEmpty: $id("catalog-empty"),

    favoritesView: $id("favorites-view"),
    favoritesBack: $id("favorites-back"),
    favoritesBackLabel: $id("favorites-back-label"),
    favoritesTitle: $id("favorites-title"),
    favoritesSubtitle: $id("favorites-subtitle"),
    favoritesList: $id("favorites-list"),
    favoritesEmpty: $id("favorites-empty"),

    categoryView: $id("category-view"),
    backToCategories: $id("back-to-categories"),
    backToCategoriesLabel: $id("back-to-categories-label"),
    categoryPage: $id("category-page"),

    adminView: $id("admin-view"),
    adminTitle: $id("admin-title"),
    toggleUserPreview: $id("toggle-user-preview"),
    adminTabs: Array.from(document.querySelectorAll("[data-admin-tab]")),
    adminTabCatCount: $id("admin-tab-cat-count"),
    overviewContent: $id("overview-content"),
    adminCatFilter: $id("admin-cat-filter"),
    toggleAddCategory: $id("toggle-add-category"),
    toggleAddCategoryLabel: $id("toggle-add-category-label"),
    addCategoryWrap: $id("add-category-wrap"),
    cancelAddCategoryTop: $id("cancel-add-category-top"),
    addCategoryForm: $id("add-category-form"),
    newCategoryTitle: $id("new-category-title"),
    newCategoryDescription: $id("new-category-description"),
    newCategoryStyle: $id("new-category-style"),
    newCategoryShowProgress: $id("new-category-show-progress"),
    newCategoryImage: $id("new-category-image"),
    newCategoryImageFile: $id("new-category-image-file"),
    newCategoryBanner: $id("new-category-banner"),
    newCategoryBannerFile: $id("new-category-banner-file"),
    addCategoryError: $id("add-category-error"),
    createCategory: $id("create-category"),
    createCategoryLabel: $id("create-category-label"),
    cancelAddCategory: $id("cancel-add-category"),
    adminCatTotal: $id("admin-cat-total"),
    adminReorderHint: $id("admin-reorder-hint"),
    adminCategoryList: $id("admin-category-list"),
    adminCategoriesEmpty: $id("admin-categories-empty"),
    analyticsContent: $id("analytics-content"),
    postingStartBtn: $id("posting-start-btn"),
    postingRefreshBtn: $id("posting-refresh-btn"),
    postingPosts: $id("posting-posts"),
    postingBotHint: $id("posting-bot-hint"),
    postingCount: $id("posting-count"),

    settingsForm: $id("settings-form"),
    resetSettings: $id("reset-settings"),
    saveSettings: $id("save-settings"),
    settingsDirty: $id("settings-dirty"),
    settingsFormError: $id("settings-form-error"),
    settingsMainBgFile: $id("settings-main-bg-file"),
    settingsBodyFontFile: $id("settings-body-font-file"),
    settingsHeadingFontFile: $id("settings-heading-font-file"),

    debugLog: $id("debug-log"),
    toggleDebugLog: $id("toggle-debug-log"),
    debugLogCollapsible: $id("debug-log-collapsible"),
    copyDebugLog: $id("copy-debug-log"),
    clearDebugLog: $id("clear-debug-log"),
    botUploadsList: $id("bot-uploads-list"),

    bottomNav: $id("bottom-nav"),
    navItems: Array.from(document.querySelectorAll("[data-nav]")),
    navAdmin: $id("nav-admin"),
    navAdminLabel: $id("nav-admin-label"),
    navFavoritesLabel: $id("nav-favorites-label"),
    navFavCount: $id("nav-fav-count"),
    navCatalog: document.querySelector('[data-nav="catalog"]'),
    navFavorites: document.querySelector('[data-nav="favorites"]'),

    toasts: $id("toasts"),
    modalRoot: $id("modal-root"),
    modalBackdrop: $id("modal-backdrop"),
    modalCard: document.querySelector(".modal-card"),
    modalIcon: $id("modal-icon"),
    modalTitle: $id("modal-title"),
    modalMessage: $id("modal-message"),
    modalCancel: $id("modal-cancel"),
    modalConfirm: $id("modal-confirm"),
  };

  /* ------------------------------------------------------------------ *
   * Icons (static, trusted path data) and DOM helper
   * ------------------------------------------------------------------ */
  const SVG_NS = "http://www.w3.org/2000/svg";
  const ICONS = {
    search: ["M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z", "m21 21-4.35-4.35"],
    x: ["M18 6 6 18", "m6 6 12 12"],
    star: [
      "M12 2.6l2.95 5.98 6.6.96-4.78 4.66 1.13 6.58L12 17.68l-5.9 3.1 1.13-6.58L2.45 9.54l6.6-.96L12 2.6Z",
    ],
    arrowLeft: ["M19 12H5", "m12 19-7-7 7-7"],
    arrowUpRight: ["M7 17 17 7", "M7 7h10v10"],
    grid: ["M4 4h6v6H4z", "M14 4h6v6h-6z", "M4 14h6v6H4z", "M14 14h6v6h-6z"],
    sliders: [
      "M4 6h9",
      "M17 6h3",
      "M13 4v4",
      "M4 12h3",
      "M11 12h9",
      "M7 10v4",
      "M4 18h9",
      "M17 18h3",
      "M13 16v4",
    ],
    plus: ["M12 5v14", "M5 12h14"],
    edit: ["M12 20h9", "M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4L16.5 3.5Z"],
    trash: [
      "M3 6h18",
      "M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2",
      "M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6",
      "M10 11v6",
      "M14 11v6",
    ],
    upload: ["M12 16V4", "m7 9 5-5 5 5", "M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"],
    send: ["m22 2-7 20-4-9-9-4 20-7Z", "M22 2 11 13"],
    check: ["m5 12 4.5 4.5L19 7"],
    chevronDown: ["m6 9 6 6 6-6"],
    image: [
      "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z",
      "m4 16 5-5 4 4 3-3 5 5",
    ],
    lock: [
      "M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Z",
      "M8 11V8a4 4 0 0 1 8 0v3",
    ],
    refresh: [
      "M20 11a8 8 0 0 0-14.7-4L3 9",
      "M3 4v5h5",
      "M4 13a8 8 0 0 0 14.7 4L21 15",
      "M21 20v-5h-5",
    ],
    chart: ["M3 3v18h18", "M8 17V9", "M13 17V5", "M18 17v-5"],
    eye: ["M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"],
    terminal: ["m4 17 6-5-6-5", "M12 19h8"],
    grip: ["M9 6h.01", "M15 6h.01", "M9 12h.01", "M15 12h.01", "M9 18h.01", "M15 18h.01"],
    alert: [
      "M12 9v4",
      "M12 17h.01",
      "M10.3 3.9 2.6 17a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
    ],
    info: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M12 11v6", "M12 7h.01"],
    folder: ["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"],
    user: ["M20 21a8 8 0 0 0-16 0", "M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z"],
    copy: [
      "M9 9h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V10a1 1 0 0 1 1-1Z",
      "M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1",
    ],
    sparkles: [
      "m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z",
      "M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15Z",
    ],
    bookmark: ["M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z"],
    tag: ["M20.6 13.4 12 22l-9-9V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z", "M7 7h.01"],
  };

  function icon(name, size = 20, extraClass = "") {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("class", `icon icon-${name}${extraClass ? ` ${extraClass}` : ""}`);
    for (const d of ICONS[name] || []) {
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", d);
      svg.appendChild(path);
    }
    return svg;
  }

  function hydrateIcons(root = document) {
    root.querySelectorAll(".icon-slot[data-icon]").forEach((slot) => {
      if (slot.dataset.iconReady === "1") return;
      const name = slot.dataset.icon || "info";
      const size = Number(slot.dataset.iconSize || 20);
      slot.appendChild(icon(name, Number.isFinite(size) ? size : 20));
      slot.dataset.iconReady = "1";
    });
  }

  /**
   * Safe hyperscript helper. All text becomes a text node, all attributes are
   * set with setAttribute, event handlers are attached with addEventListener.
   * Never parses HTML strings.
   */
  function appendChildren(parent, children) {
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false || child === true) continue;
      parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
  }

  function h(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === "class" || key === "className") {
        node.className = String(value);
      } else if (key === "text") {
        node.textContent = String(value);
      } else if (key === "dataset") {
        for (const [dk, dv] of Object.entries(value)) {
          if (dv !== null && dv !== undefined) node.dataset[dk] = String(dv);
        }
      } else if (key === "style" && typeof value === "object") {
        Object.assign(node.style, value);
      } else if (key.startsWith("on") && typeof value === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === "value") {
        node.value = value;
      } else if (key === "checked") {
        node.checked = Boolean(value);
      } else if (key === "disabled") {
        node.disabled = Boolean(value);
      } else if (key === "selected") {
        node.selected = Boolean(value);
      } else if (value === true) {
        node.setAttribute(key, "");
      } else {
        node.setAttribute(key, String(value));
      }
    }
    appendChildren(node, children);
    return node;
  }

  /* ------------------------------------------------------------------ *
   * Small utilities
   * ------------------------------------------------------------------ */
  function canManage() {
    return Boolean(state.isAdmin && !state.previewAsUser);
  }

  function pluralRu(n, one, few, many) {
    const num = Math.abs(Number(n) || 0);
    const mod10 = num % 10;
    const mod100 = num % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
  }

  function formatCount(value) {
    if (value === null || value === undefined || value === "") return "—";
    const num = Number(value);
    if (!Number.isFinite(num)) return "—";
    return num.toLocaleString("ru-RU");
  }

  function hasNumber(value) {
    return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
  }

  function formatClock(ts) {
    if (!ts) return null;
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  function formatShortTime(ts) {
    if (!ts) return null;
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return null;
    return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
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

  function errorMessage(error) {
    if (!error) return "Неизвестная ошибка";
    if (typeof error === "string") return error;
    return error.message || String(error);
  }

  function initialsOf(value) {
    const text = String(value || "").trim();
    if (!text) return "•";
    const chars = Array.from(text.replace(/^@/, ""));
    return (chars[0] || "•").toUpperCase();
  }

  /**
   * The category / favorites "back" buttons already render an arrow icon, so
   * a leading arrow character in the configurable label (the legacy default
   * text is "← Назад к категориям") would draw a second arrow. Strip it at
   * render time; the stored setting is left untouched.
   */
  function backLabelText(value, fallback) {
    const raw = String(value ?? "").trim();
    const stripped = raw.replace(/^(?:\s*[←⬅⟵⇐])+\s*/u, "").trim();
    return stripped || fallback;
  }

  function detailToText(detail) {
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      return detail
        .map((part) => {
          if (typeof part === "string") return part;
          const msg = part?.msg || JSON.stringify(part);
          const loc = Array.isArray(part?.loc) ? part.loc.filter((x) => x !== "body").join(".") : "";
          const cleanMsg = String(msg).replace(/^Value error,\s*/i, "");
          return loc ? `${loc}: ${cleanMsg}` : cleanMsg;
        })
        .join("; ");
    }
    if (detail && typeof detail === "object") {
      if (typeof detail.msg === "string") return detail.msg.replace(/^Value error,\s*/i, "");
      if (typeof detail.message === "string") return detail.message;
      return JSON.stringify(detail);
    }
    return "Неизвестная ошибка";
  }

  const ERROR_TRANSLATIONS = [
    [/^Subscription required$/i, "Нужна подписка на канал"],
    [/^Admin only$/i, "Доступно только администратору"],
    [/^Item not found$/i, "Пункт не найден"],
    [/^Category not found$/i, "Категория не найдена"],
    [/^Category does not exist$/i, "Категория не найдена"],
    [/^Upload request not found$/i, "Запрос на загрузку не найден или устарел"],
    [/^Asset not found$/i, "Файл не найден или был удалён"],
    [/^Missing Telegram auth header$/i, "Нет данных авторизации Telegram"],
    [/^Missing user in initData$/i, "В данных Telegram нет информации о пользователе"],
    [/^Invalid Telegram auth data$/i, "Данные авторизации Telegram недействительны"],
    [/^Auth data is too old/i, "Сессия устарела — переоткройте Mini App из Telegram"],
    [/^Request failed (\d+)$/i, "Ошибка сервера ($1)"],
    // Telegram Serverless asset URL validation
    [/^Asset URL must be an https URL or an uploaded asset$/i, "Ссылка на файл должна начинаться с https:// или быть загруженным файлом"],
    [/^External asset URLs must use https$/i, "Внешние ссылки на файлы должны использовать https://"],
    [/^Invalid uploaded asset URL$/i, "Некорректная ссылка на загруженный файл"],
    [/^Asset URL must be a string$/i, "Ссылка на файл должна быть строкой"],
    [/^Asset URL contains invalid characters$/i, "Ссылка содержит недопустимые символы"],
    [/^Asset URL must be at most (\d+) characters$/i, "Ссылка слишком длинная (максимум $1 символов)"],
    [/^Bot username is not available$/i, "Не удалось определить имя бота. Попробуйте позже."],
    // Upload metadata / image-dimension messages from the server (backend assets.js)
    [/^Invalid filename$/i, "Некорректное имя файла"],
    [/^Invalid content type$/i, "Некорректный тип файла"],
    [/^File content type does not match its extension$/i, "Тип файла не совпадает с его расширением"],
    [/^Invalid image dimensions$/i, "Некорректные размеры изображения"],
    [/^Image dimensions are too large$/i, "Слишком большие размеры изображения (максимум 12000 px по стороне)"],
    [/^Image is too large$/i, "Изображение слишком большое (максимум 40 Мп)"],
    [/^Image has too many frames$/i, "Слишком много кадров в анимированном изображении (максимум 200)"],
    [/^Animated image is too large$/i, "Анимированное изображение слишком большое"],
    [/^Title must be a string$/i, "Название должно быть строкой"],
    [/^Description must be a string$/i, "Описание должно быть строкой"],
    [/^Setting text must be a string$/i, "Текст настройки должен быть строкой"],
    [/^Value must be a string$/i, "Значение должно быть строкой"],
    [/^Input should be a valid boolean$/i, "Некорректное значение переключателя"],
    [/^Input should be a valid integer$/i, "Некорректное числовое значение"],
    [/^Input should be a valid list$/i, "Некорректный список"],
    [/^Input should be 'wide' or 'tile'$/i, "Некорректный вид карточки"],
    [/^Title must not be empty$/i, "Укажите название"],
    [/^Title must be at most (\d+) characters$/i, "Название слишком длинное (максимум $1 символов)"],
    [/^Description must be at most (\d+) characters$/i, "Описание слишком длинное (максимум $1 символов)"],
    [/^Post URL must not be empty$/i, "Укажите ссылку на пост"],
    [/^Post URL contains invalid characters$/i, "Ссылка на пост содержит недопустимые символы"],
    [/^Post URL must be at most (\d+) characters$/i, "Ссылка на пост слишком длинная (максимум $1 символов)"],
    [/^Each tag must be at most (\d+) characters$/i, "Каждый тег должен быть не длиннее $1 символов"],
    [/^At most (\d+) tags are allowed$/i, "Можно добавить не более $1 тегов"],
    [/^Tags must be a list of strings$/i, "Теги должны быть списком"],
    [/^Tags must be strings$/i, "Теги должны быть строками"],
    [/^Setting text must be at most (\d+) characters$/i, "Текст настройки слишком длинный (максимум $1 символов)"],
    [/^Value must be at most (\d+) characters$/i, "Значение слишком длинное (максимум $1 символов)"],
    [/^\w+ must not be null$/i, "Поле не может быть пустым"],
    [/^HEIC\/HEIF (?:photos are not supported|не поддерживается)[^.]*\.?/i, "HEIC/HEIF не поддерживается. Сохраните изображение как JPG или PNG и попробуйте снова."],
    [/^File is too large$/i, "Файл слишком большой (лимит ~1 МБ)"],
    [/^File is empty$/i, "Файл пустой"],
    [/^Only image and font files are allowed$/i, "Можно загружать только изображения и шрифты"],
    [/^File content does not match its declared type$/i, "Содержимое файла не совпадает с его типом"],
    [/^Unsupported or invalid file type$/i, "Неподдерживаемый или повреждённый файл"],
    [/^Unsupported image format/i, "Неподдерживаемый формат изображения"],
    [/^Invalid or corrupted image file$/i, "Повреждённое или неподдерживаемое изображение"],
    [/^Invalid or corrupted font file$/i, "Повреждённый файл шрифта"],
    [/^Unsupported font format$/i, "Неподдерживаемый формат шрифта"],
    [/Input should be a valid URL/i, "Проверьте формат ссылки — нужен полный адрес вида https://…"],
    [/Input should be a valid string/i, "Некорректное текстовое значение"],
    [/String should have at most (\d+) characters/i, "Слишком длинный текст (максимум $1 символов)"],
    [/String should have at least (\d+) characters/i, "Слишком короткий текст (минимум $1 символов)"],
    [/Field required/i, "Заполните обязательное поле"],
    [/^Network error calling endpoint/i, "Проблема сети: сервер временно недоступен. Проверьте подключение и попробуйте снова."],
    [/^Unexpected response from endpoint/i, "Сервер вернул неожиданный ответ. Попробуйте ещё раз."],
    [/^Serverless endpoints need initData/i, "Нужен запуск через Telegram: откройте Mini App из бота."],
    [/^WebAppServerlessInitDataUnavailable$/i, "Нужен запуск через Telegram: откройте Mini App из бота."],
    [/^Value error,\s*/i, ""],
  ];

  function localizeError(message) {
    let text = String(message || "").trim();
    if (!text) return "Неизвестная ошибка";
    for (const [pattern, replacement] of ERROR_TRANSLATIONS) {
      if (pattern.test(text)) {
        const next = text.replace(pattern, replacement);
        if (next !== text) return next.trim();
      }
    }
    return text;
  }

  /* ------------------------------------------------------------------ *
   * URL safety
   * ------------------------------------------------------------------ */
  /** True for a stored uploaded-asset reference: asset://<32 lowercase hex>. */
  function isAssetUrl(value) {
    return typeof value === "string" && ASSET_URL_RE.test(value.trim());
  }

  /**
   * Validate an image/font/background URL: an external https:// URL or an
   * uploaded asset://<32hex> reference. Raw data: URLs and legacy local
   * upload paths are never accepted as stored values.
   */
  function safeAssetUrl(value) {
    if (typeof value !== "string") return null;
    const raw = value.trim();
    if (!raw) return null;
    if (ASSET_URL_RE.test(raw)) return raw;
    if (FORBIDDEN_URL_CHARS_RE.test(raw) || /[\u0000-\u001f]/.test(raw)) return null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "https:") return null;
      return parsed.href;
    } catch {
      return null;
    }
  }

  /**
   * Resolve a stored asset URL to something usable in img.src / FontFace /
   * background: https stays as-is, asset:// maps through the in-memory cache
   * (data: URL) and returns null when it has not been fetched yet.
   */
  function resolveAssetUrl(value) {
    const safe = safeAssetUrl(value);
    if (!safe) return null;
    if (isAssetUrl(safe)) return assetCache.get(safe) || null;
    return safe;
  }

  /** Validate a post link: http(s) only. */
  function safeLinkUrl(value) {
    if (typeof value !== "string") return null;
    const raw = value.trim();
    if (!raw) return null;
    if (FORBIDDEN_URL_CHARS_RE.test(raw) || /[\u0000-\u001f]/.test(raw)) return null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
      return parsed.href;
    } catch {
      return null;
    }
  }

  /** Validate a Telegram profile photo URL for the header avatar (https only). */
  function safeAvatarUrl(value) {
    if (typeof value !== "string") return null;
    const raw = value.trim();
    if (!raw) return null;
    if (FORBIDDEN_URL_CHARS_RE.test(raw) || /[\u0000-\u001f]/.test(raw)) return null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "https:") return null;
      return parsed.href;
    } catch {
      return null;
    }
  }

  function safeCategoryHref(categoryId) {
    const id = Number(categoryId);
    return Number.isFinite(id) ? `#/category/${id}` : "#/catalog";
  }

  /* ------------------------------------------------------------------ *
   * Debug log
   * ------------------------------------------------------------------ */
  function formatDebugValue(value) {
    if (value === null || value === undefined || value === "") return "-";
    if (typeof value === "string") return value;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }

  function appendDebugLine(event, details = {}) {
    const ts = new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const suffix = Object.entries(details)
      .map(([key, value]) => `${key}=${formatDebugValue(value)}`)
      .join(" | ");
    const line = `[${ts}] ${event}${suffix ? ` | ${suffix}` : ""}`;
    state.debugLogEntries.push(line);
    if (state.debugLogEntries.length > 200) state.debugLogEntries.shift();
    if (el.debugLog) {
      el.debugLog.value = state.debugLogEntries.join("\n");
      el.debugLog.scrollTop = el.debugLog.scrollHeight;
    }
    // eslint-disable-next-line no-console
    console.log("[PinBot Debug]", line);
  }

  function logDebug(event, details = {}) {
    if (!state.debugLoggingEnabled) return;
    appendDebugLine(event, details);
  }

  function updateDebugLogUi() {
    if (el.debugLogCollapsible) el.debugLogCollapsible.classList.toggle("hidden", !state.debugLoggingEnabled);
    if (el.toggleDebugLog) {
      el.toggleDebugLog.textContent = state.debugLoggingEnabled ? "Скрыть логи" : "Показать логи";
      el.toggleDebugLog.setAttribute("aria-expanded", state.debugLoggingEnabled ? "true" : "false");
    }
  }

  function setDebugLoggingEnabled(enabled) {
    state.debugLoggingEnabled = Boolean(enabled);
    updateDebugLogUi();
    if (!state.debugLoggingEnabled) {
      if (state.pendingFilePicker?.timer) window.clearTimeout(state.pendingFilePicker.timer);
      state.pendingFilePicker = null;
      return;
    }
    appendDebugLine("debug-enabled", {
      ua: navigator.userAgent,
      platform: navigator.platform || "-",
      telegram_version: tg?.version || "-",
      color_scheme: tg?.colorScheme || "-",
      viewport: `${window.innerWidth}x${window.innerHeight}`,
    });
  }

  function getFileInputLabel(input) {
    return input?.id || input?.name || input?.dataset?.itemImageFile || "unknown-file-input";
  }

  function trackPendingFilePicker(input) {
    const label = getFileInputLabel(input);
    if (state.pendingFilePicker?.timer) window.clearTimeout(state.pendingFilePicker.timer);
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
    document.addEventListener(
      "click",
      (event) => {
        if (!state.debugLoggingEnabled) return;
        const input = event.target.closest?.("input[type='file']");
        if (!input) return;
        logDebug("file-input-click", {
          input: getFileInputLabel(input),
          accept: input.accept || "-",
          multiple: input.multiple,
          capture: input.capture || "-",
        });
        trackPendingFilePicker(input);
      },
      true,
    );

    document.addEventListener(
      "change",
      (event) => {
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
        clearPendingFilePicker("file-input-change-empty", { input: getFileInputLabel(input) });
      },
      true,
    );

    document.addEventListener(
      "cancel",
      (event) => {
        if (!state.debugLoggingEnabled) return;
        const input = event.target;
        if (!(input instanceof HTMLInputElement) || input.type !== "file") return;
        clearPendingFilePicker("file-input-cancel", { input: getFileInputLabel(input) });
      },
      true,
    );

    document.addEventListener("visibilitychange", () => {
      logDebug("visibilitychange", { state: document.visibilityState });
    });
    window.addEventListener("focus", () => logDebug("window-focus"));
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
        showToast("Лог скопирован в буфер обмена", "success", { duration: 2200 });
      } catch (error) {
        logDebug("debug-log-copy-failed", { error: errorMessage(error) });
        if (!state.sessionExpired) {
          showToast("Не удалось скопировать лог. Выделите текст в поле и скопируйте вручную.", "error");
        }
      }
    });

    el.clearDebugLog?.addEventListener("click", () => {
      state.debugLogEntries = [];
      if (el.debugLog) el.debugLog.value = "";
    });

    el.toggleDebugLog?.addEventListener("click", () => {
      setDebugLoggingEnabled(!state.debugLoggingEnabled);
      logDebug("debug-toggle", { enabled: state.debugLoggingEnabled });
    });
  }

  /* ------------------------------------------------------------------ *
   * Toasts
   * ------------------------------------------------------------------ */
  const TOAST_ICONS = { success: "check", error: "alert", info: "info" };
  let toastSeq = 0;

  function dismissToast(node) {
    if (!node || !node.isConnected) return;
    if (node.dataset.closing === "1") return;
    node.dataset.closing = "1";
    node.classList.remove("is-visible");
    node.classList.add("is-leaving");
    window.setTimeout(() => node.remove(), 240);
  }

  function showToast(message, type = "info", options = {}) {
    if (!el.toasts) return;
    const text = String(message ?? "").trim();
    if (!text) return;
    const kind = TOAST_ICONS[type] ? type : "info";
    // Avoid stacking identical messages.
    const existing = Array.from(el.toasts.querySelectorAll(".toast-msg")).find((n) => n.textContent === text);
    if (existing) {
      const item = existing.closest(".toast");
      if (item) {
        if (item._timer) window.clearTimeout(item._timer);
        item._timer = window.setTimeout(() => dismissToast(item), options.duration ?? (kind === "error" ? 6500 : 3400));
      }
      return;
    }
    const id = `toast-${++toastSeq}`;
    const node = h(
      "div",
      { class: `toast toast-${kind}`, id, role: kind === "error" ? "alert" : "status" },
      h("span", { class: "toast-icon", "aria-hidden": "true" }, icon(TOAST_ICONS[kind], 18)),
      h("span", { class: "toast-msg" }, text),
      h(
        "button",
        {
          type: "button",
          class: "toast-close",
          "aria-label": "Закрыть уведомление",
          title: "Закрыть",
          onClick: () => dismissToast(node),
        },
        icon("x", 16),
      ),
    );
    el.toasts.appendChild(node);
    while (el.toasts.children.length > 4) {
      const first = el.toasts.firstElementChild;
      if (first) first.remove();
    }
    window.requestAnimationFrame(() => node.classList.add("is-visible"));
    const duration = options.duration ?? (kind === "error" ? 6500 : 3400);
    node._timer = window.setTimeout(() => dismissToast(node), duration);
  }

  /* ------------------------------------------------------------------ *
   * Confirm modal
   * ------------------------------------------------------------------ */
  function openCharacterModal() {
    // no-op placeholder to keep API symmetry (not used)
  }

  function confirmDialog({
    title = "Подтвердите действие",
    message = "",
    confirmText = "Подтвердить",
    cancelText = "Отмена",
    danger = true,
    iconName = "alert",
  } = {}) {
    return new Promise((resolve) => {
      if (state.confirmResolver) {
        const prev = state.confirmResolver;
        state.confirmResolver = null;
        prev(false);
      }
      state.confirmResolver = resolve;
      state.lastFocusedBeforeModal = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      el.modalTitle.textContent = title;
      el.modalMessage.textContent = message;
      el.modalConfirm.textContent = confirmText;
      el.modalCancel.textContent = cancelText;
      el.modalConfirm.className = `btn ${danger ? "btn-danger" : "btn-primary"}`;
      el.modalCard.classList.toggle("is-info", !danger);
      el.modalIcon.replaceChildren(icon(danger ? iconName : "info", 24));
      el.modalRoot.classList.remove("hidden");
      el.modalRoot.setAttribute("aria-hidden", "false");
      document.body.classList.add("modal-open");
      window.setTimeout(() => {
        if (el.modalRoot.classList.contains("hidden")) return;
        el.modalCancel.focus({ preventScroll: true });
      }, 30);
    });
  }

  function closeConfirm(result) {
    if (!state.confirmResolver) return;
    const resolve = state.confirmResolver;
    state.confirmResolver = null;
    el.modalRoot.classList.add("hidden");
    el.modalRoot.setAttribute("aria-hidden", "true");
    document.body.classList.remove("modal-open");
    const prev = state.lastFocusedBeforeModal;
    state.lastFocusedBeforeModal = null;
    if (prev && document.contains(prev)) {
      try {
        prev.focus({ preventScroll: true });
      } catch {
        // focus restore is best-effort
      }
    }
    resolve(Boolean(result));
  }

  function bindModal() {
    el.modalCancel.addEventListener("click", () => closeConfirm(false));
    el.modalConfirm.addEventListener("click", () => closeConfirm(true));
    el.modalBackdrop.addEventListener("click", () => closeConfirm(false));

    document.addEventListener("keydown", (event) => {
      if (el.modalRoot.classList.contains("hidden")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeConfirm(false);
        return;
      }
      if (event.key !== "Tab") return;
      const focusables = Array.from(
        el.modalCard.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])'),
      ).filter((n) => n.offsetParent !== null || n === document.activeElement);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && (document.activeElement === first || !el.modalCard.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !el.modalCard.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    });
  }

  /* ------------------------------------------------------------------ *
   * API layer
   * ------------------------------------------------------------------ */
  class ApiError extends Error {
    constructor(message, status = 0, payload = null) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.payload = payload;
    }
  }

  /* ------------------------------------------------------------------ *
   * Telegram Serverless transport (compatibility shim over Serverless.call)
   * ------------------------------------------------------------------ */
  /** Convert a Serverless.call error into an ApiError (handles 401 expiry). */
  function endpointErrorToApiError(endpoint, err) {
    const rawDetail = String(err?.message || err?.description || "Неизвестная ошибка");
    const rawParams = err?.parameters && typeof err.parameters === "object" ? err.parameters : {};
    const paramStatus = Number(rawParams.status);
    const rawStatus = Number(err?.status);
    const status =
      Number.isFinite(paramStatus) && paramStatus > 0
        ? paramStatus
        : Number.isFinite(rawStatus) && rawStatus > 0
          ? rawStatus
          : 0;
    const type = String(err?.type || "");
    const code = String(rawParams.code || "");
    const unauthorized =
      type === "UNAUTHORIZED" ||
      type === "Unauthorized" ||
      code === "UNAUTHORIZED" ||
      rawStatus === 401 ||
      paramStatus === 401;
    if (unauthorized) {
      logDebug("api-unauthorized", { endpoint, detail: rawDetail });
      handleSessionExpired();
      return new ApiError(SESSION_EXPIRED_MESSAGE, 401);
    }
    const localized = localizeError(rawDetail);
    // eslint-disable-next-line no-console
    console.error("[PinBot API Error]", { endpoint, status, detail: rawDetail });
    logDebug("api-error", { endpoint, status, detail: rawDetail });
    return new ApiError(localized, status);
  }

  /**
   * Promise wrapper around Telegram.WebApp.Serverless.call.
   * The SDK attaches initData and handles the POST/JSON/envelope transport.
   */
  function serverlessCall(endpoint, input = {}) {
    if (state.sessionExpired) return Promise.reject(new ApiError(SESSION_EXPIRED_MESSAGE, 401));
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        reject(endpointErrorToApiError(endpoint, err));
      };
      try {
        const sdk = window.Telegram?.WebApp?.Serverless;
        if (!sdk || typeof sdk.call !== "function") {
          fail({ message: "Telegram Serverless SDK недоступен. Откройте Mini App из Telegram.", status: 0 });
          return;
        }
        sdk.call(endpoint, input, (err, result) => {
          if (settled) return;
          if (err) {
            fail(err);
            return;
          }
          settled = true;
          resolve(result === undefined || result === null ? {} : result);
        });
      } catch (error) {
        fail(error);
      }
    });
  }

  function parseRequestBody(body) {
    if (body === null || body === undefined || body === "") return {};
    if (typeof body === "string") {
      try {
        const parsed = JSON.parse(body);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      } catch {
        return {};
      }
    }
    if (typeof body === "object" && !Array.isArray(body)) return body;
    return {};
  }

  function numericId(value, label = "id") {
    const num = Number(value);
    if (!Number.isFinite(num)) throw new ApiError(`Некорректный идентификатор (${label})`, 0);
    return num;
  }

  /**
   * Map a legacy REST-style call (path + method + JSON body) onto a Telegram
   * Serverless endpoint name and its input object (see PORT-SPEC §6/§8).
   * Every endpoint is invoked as POST + JSON by the SDK.
   */
  function resolveEndpointCall(path, method, body) {
    const [pathname, queryString = ""] = String(path || "").split("?");
    const params = new URLSearchParams(queryString);
    const segments = pathname
      .split("/")
      .filter(Boolean)
      .map((part) => decodeURIComponent(part));
    const payload = parseRequestBody(body);
    const m = String(method || "GET").toUpperCase();
    if (segments[0] !== "api") throw new ApiError("Неизвестный метод API", 0);
    const first = segments[1];
    const second = segments[2];

    if (first === "me" && segments.length === 2) {
      const refresh = params.get("refresh") === "1" || params.get("refresh") === "true";
      return { endpoint: "getMe", input: refresh ? { refresh: true } : {} };
    }
    if (first === "navigation" && segments.length === 2) {
      return { endpoint: "getNavigation", input: {} };
    }
    if (first === "settings" && segments.length === 2) {
      if (m === "PUT") return { endpoint: "updateSettings", input: payload };
      return { endpoint: "getSettings", input: {} };
    }
    if (first === "favorites" && segments.length === 2 && m === "GET") {
      return { endpoint: "listFavorites", input: {} };
    }
    if (first === "favorites" && segments.length === 3) {
      const itemId = numericId(second, "item_id");
      if (m === "POST") return { endpoint: "addFavorite", input: { item_id: itemId } };
      if (m === "DELETE") return { endpoint: "removeFavorite", input: { item_id: itemId } };
    }
    if (first === "views" && segments.length === 3 && m === "POST") {
      return { endpoint: "markView", input: { item_id: numericId(second, "item_id") } };
    }
    if (first === "stats" && second === "clicks" && segments.length === 3 && m === "GET") {
      const full = params.get("full") === "1" || params.get("full") === "true";
      return { endpoint: "getClickStats", input: { full } };
    }
    if (first === "categories" && segments.length === 2 && m === "POST") {
      return { endpoint: "createCategory", input: payload };
    }
    if (first === "categories" && segments.length === 3) {
      const id = numericId(second, "category_id");
      if (m === "PUT") return { endpoint: "updateCategory", input: { ...payload, id } };
      if (m === "DELETE") return { endpoint: "deleteCategory", input: { id } };
    }
    if (first === "items" && segments.length === 2 && m === "POST") {
      return { endpoint: "createItem", input: payload };
    }
    if (first === "items" && segments.length === 3) {
      const id = numericId(second, "item_id");
      if (m === "PUT") return { endpoint: "updateItem", input: { ...payload, id } };
      if (m === "DELETE") return { endpoint: "deleteItem", input: { id } };
    }
    if (first === "reorder" && second === "categories" && segments.length === 3 && m === "PUT") {
      return { endpoint: "reorderCategories", input: payload };
    }
    if (first === "reorder" && second === "items" && segments.length === 3 && m === "PUT") {
      return { endpoint: "reorderItems", input: payload };
    }
    if (first === "bot-uploads" && segments.length === 2 && m === "POST") {
      return { endpoint: "createBotUpload", input: {} };
    }
    if (first === "bot-uploads" && segments.length === 3 && m === "GET") {
      // /api/bot-uploads/{token}: segments = ["api", "bot-uploads", token]
      return { endpoint: "getBotUpload", input: { token: second } };
    }
    if (first === "posting" && second === "start" && segments.length === 3 && m === "POST") {
      return { endpoint: "startPostFlow", input: payload };
    }
    if (first === "posting" && second === "posts" && segments.length === 3 && m === "GET") {
      return { endpoint: "listChannelPosts", input: {} };
    }
    if (first === "uploads" && second === "cleanup" && segments.length === 3 && m === "POST") {
      return { endpoint: "cleanupAsset", input: payload };
    }
    throw new ApiError(`Неизвестный метод API: ${m} ${pathname}`, 0);
  }

  /**
   * Compatibility shim preserving the old `api(path, opts)` call sites.
   * Resolves with the endpoint result object; errors are ApiError instances
   * with localized messages and an HTTP-like status.
   */
  async function api(path, opts = {}) {
    if (state.sessionExpired) throw new ApiError(SESSION_EXPIRED_MESSAGE, 401);
    const method = String(opts.method || "GET").toUpperCase();
    const call = resolveEndpointCall(path, method, opts.body);
    logDebug("api-call", { endpoint: call.endpoint, path, method });
    const result = await serverlessCall(call.endpoint, call.input);
    logDebug("api-ok", { endpoint: call.endpoint, path, method, status: 200 });
    return result;
  }

  /* ------------------------------------------------------------------ *
   * Uploaded assets: cache, getAsset resolution and preloading
   * ------------------------------------------------------------------ */
  async function fetchAssetFromServer(url) {
    const result = await serverlessCall("getAsset", { url });
    const dataUrl =
      typeof result?.data_url === "string" && result.data_url.startsWith("data:") ? result.data_url : "";
    if (!dataUrl) throw new ApiError("Не удалось получить данные файла", 0);
    assetCache.set(url, dataUrl);
    return dataUrl;
  }

  function pumpAssetQueue() {
    while (assetActive < ASSET_CONCURRENCY && assetQueue.length) {
      const job = assetQueue.shift();
      assetActive += 1;
      fetchAssetFromServer(job.url)
        .then(job.resolve, job.reject)
        .finally(() => {
          assetActive -= 1;
          pumpAssetQueue();
        });
    }
  }

  function enqueueAssetFetch(url) {
    return new Promise((resolve, reject) => {
      assetQueue.push({ url, resolve, reject });
      pumpAssetQueue();
    });
  }

  /** Ensure an asset:// URL is in assetCache; dedupes concurrent calls (max 4 in flight). */
  function ensureAssetCached(url) {
    const safe = safeAssetUrl(url);
    if (!safe) return Promise.reject(new ApiError("Некорректная ссылка на файл", 0));
    if (!isAssetUrl(safe)) return Promise.resolve(safe);
    if (assetCache.has(safe)) return Promise.resolve(assetCache.get(safe));
    if (assetInflight.has(safe)) return assetInflight.get(safe);
    const promise = enqueueAssetFetch(safe)
      .then((dataUrl) => {
        assetCache.set(safe, dataUrl);
        assetInflight.delete(safe);
        return dataUrl;
      })
      .catch((error) => {
        assetInflight.delete(safe);
        throw error;
      });
    assetInflight.set(safe, promise);
    return promise;
  }

  function collectNavigationAssetUrls(categories) {
    const urls = [];
    (Array.isArray(categories) ? categories : []).forEach((category) => {
      if (category?.background_image) urls.push(category.background_image);
      if (category?.banner_image) urls.push(category.banner_image);
      (category?.items || []).forEach((item) => {
        if (item?.image_url) urls.push(item.image_url);
      });
    });
    return urls;
  }

  /** Preload all asset:// URLs a render is about to need (dedupe, concurrency ≤ 4). */
  async function preloadAssets(values) {
    const unique = [];
    const seen = new Set();
    (Array.isArray(values) ? values : []).forEach((value) => {
      const safe = safeAssetUrl(value);
      if (!safe || !isAssetUrl(safe) || seen.has(safe)) return;
      seen.add(safe);
      unique.push(safe);
    });
    if (!unique.length) return;
    const results = await Promise.allSettled(unique.map((url) => ensureAssetCached(url)));
    results.forEach((result, index) => {
      if (result.status === "rejected" && !state.sessionExpired) {
        logDebug("asset-preload-error", { url: unique[index], error: errorMessage(result.reason) });
      }
    });
  }

  /* ------------------------------------------------------------------ *
   * Uploads: client-side image compression + base64 + uploadAsset
   * ------------------------------------------------------------------ */
  function fileExtension(name) {
    const match = String(name || "")
      .toLowerCase()
      .match(/\.([a-z0-9]+)$/);
    return match ? match[1] : "";
  }

  function inferMimeFromName(name) {
    return MIME_BY_EXT[fileExtension(name)] || "";
  }

  function readFileAsBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        const comma = result.indexOf(",");
        if (comma < 0) {
          reject(new Error("Не удалось прочитать файл."));
          return;
        }
        resolve(result.slice(comma + 1));
      };
      reader.onerror = () => reject(new Error("Не удалось прочитать файл."));
      reader.readAsDataURL(blob);
    });
  }

  function loadImageFromBlob(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("Не удалось прочитать изображение. Попробуйте JPG, PNG или WebP."));
      };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => {
      try {
        canvas.toBlob((blob) => resolve(blob), type, quality);
      } catch {
        resolve(null);
      }
    });
  }

  function supportsWebpEncode() {
    if (webpEncodeSupport !== null) return webpEncodeSupport;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      webpEncodeSupport = canvas.toDataURL("image/webp").startsWith("data:image/webp");
    } catch {
      webpEncodeSupport = false;
    }
    return webpEncodeSupport;
  }

  /** Pick mime/ext for an image file and reject HEIC/HEIF, TIFF, SVG, etc. early. */
  function detectImageKind(file) {
    const ext = fileExtension(file.name || "");
    const mime = String(file.type || "").toLowerCase();
    if (["heic", "heif"].includes(ext) || mime === "image/heic" || mime === "image/heif") {
      return { error: "HEIC/HEIF не поддерживается. Сохраните изображение как JPG или PNG и попробуйте снова." };
    }
    if (["tiff", "tif", "svg", "bmp"].includes(ext) || ["image/tiff", "image/svg+xml", "image/bmp"].includes(mime)) {
      return { error: "Формат изображения не поддерживается. Используйте JPG, PNG, WebP или GIF." };
    }
    const mimeFromExt = inferMimeFromName(file.name || "");
    const resolvedMime = IMAGE_MIMES.includes(mime) ? mime : mimeFromExt;
    if (!resolvedMime) {
      return { error: "Формат изображения не поддерживается. Используйте JPG, PNG, WebP или GIF." };
    }
    return {
      mime: resolvedMime,
      ext: resolvedMime === "image/jpeg" ? "jpg" : resolvedMime.split("/")[1],
      isGif: resolvedMime === "image/gif",
    };
  }

  /**
   * Downscale/re-encode an image with <canvas> until it fits comfortably under
   * the server asset limit (target ≤ 0.9 MB, hard cap 1 MB). GIFs are kept
   * as-is by the caller when small enough; a large GIF loses animation here.
   */
  async function compressImageToTarget(file) {
    const img = await loadImageFromBlob(file);
    const srcW = img.naturalWidth || img.width || 0;
    const srcH = img.naturalHeight || img.height || 0;
    if (!srcW || !srcH) throw new Error("Не удалось определить размеры изображения. Попробуйте другой файл.");
    const maxSide = 4096;
    let scale = Math.min(1, maxSide / Math.max(srcW, srcH));
    let quality = 0.86;
    let useWebp = supportsWebpEncode();
    let best = null;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const width = Math.max(16, Math.round(srcW * scale));
      const height = Math.max(16, Math.round(srcH * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Браузер не поддерживает сжатие изображений.");
      if (!useWebp) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height);
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, width, height);
      let blob = await canvasToBlob(canvas, useWebp ? "image/webp" : "image/jpeg", quality);
      if (!blob && useWebp) {
        useWebp = false;
        continue;
      }
      if (!blob) throw new Error("Не удалось сжать изображение.");
      best = blob;
      if (blob.size <= IMAGE_TARGET_BYTES) break;
      if (quality > 0.62) quality = Math.max(0.6, quality - 0.1);
      else scale *= 0.82;
      if (scale < 0.12) break;
    }
    if (!best) throw new Error("Не удалось сжать изображение.");
    if (best.size > MAX_ASSET_BYTES) {
      throw new Error("Не удалось сжать изображение до допустимого размера. Уменьшите файл вручную или выберите другое фото.");
    }
    const mime = best.type || (useWebp ? "image/webp" : "image/jpeg");
    return { blob: best, mime };
  }

  async function uploadBase64Asset({ filename, content_type, data_base64 }) {
    const result = await serverlessCall("uploadAsset", {
      filename,
      content_type,
      data_base64,
    });
    const url = safeAssetUrl(result?.url);
    if (!url || !isAssetUrl(url)) throw new ApiError("Сервер вернул некорректную ссылку на файл", 0);
    const dataUrl =
      typeof result?.data_url === "string" && result.data_url.startsWith("data:")
        ? result.data_url
        : `data:${result?.mime || content_type};base64,${data_base64}`;
    assetCache.set(url, dataUrl);
    return {
      url,
      data_url: dataUrl,
      mime: result?.mime || content_type,
      kind: result?.kind || "",
      size: result?.size || 0,
      name: result?.name || filename,
    };
  }

  async function uploadImageFile(file) {
    if (state.sessionExpired) throw new ApiError(SESSION_EXPIRED_MESSAGE, 401);
    logDebug("upload-start", {
      name: file?.name || "-",
      type: file?.type || "-",
      size: file?.size || 0,
    });
    try {
      if (!file) throw new Error("Файл не выбран.");
      if (file.size === 0) throw new Error("Файл пустой.");
      const kind = detectImageKind(file);
      if (kind.error) throw new Error(kind.error);
      let uploadBlob = file;
      let filename = file.name || `image.${kind.ext}`;
      let contentType = kind.mime;
      const rawLimit = kind.isGif ? GIF_RAW_MAX_BYTES : RAW_IMAGE_MAX_BYTES;
      if (file.size > rawLimit) {
        if (kind.isGif) {
          showToast("GIF больше лимита — он будет сохранён как статичное изображение.", "info", { duration: 4200 });
        }
        const compressed = await compressImageToTarget(file);
        uploadBlob = compressed.blob;
        contentType = compressed.mime;
        const baseName = String(file.name || "image").replace(/\.[^.]+$/, "") || "image";
        filename = `${baseName}.${contentType === "image/webp" ? "webp" : "jpg"}`;
        logDebug("image-compressed", {
          original_size: file.size,
          compressed_size: compressed.blob.size,
          type: contentType,
        });
      }
      const base64 = await readFileAsBase64(uploadBlob);
      const result = await uploadBase64Asset({
        filename,
        content_type: contentType,
        data_base64: base64,
      });
      logDebug("upload-ok", {
        status: 200,
        url: result.url,
        size: result.size || uploadBlob.size,
        compressed: uploadBlob !== file,
      });
      return { url: result.url };
    } catch (error) {
      logDebug("upload-error", { detail: errorMessage(error) });
      throw error;
    }
  }

  async function uploadAssetFile(file) {
    if (state.sessionExpired) throw new ApiError(SESSION_EXPIRED_MESSAGE, 401);
    logDebug("asset-upload-start", {
      name: file?.name || "-",
      type: file?.type || "-",
      size: file?.size || 0,
    });
    try {
      if (!file) throw new Error("Файл не выбран.");
      if (file.size === 0) throw new Error("Файл пустой.");
      const ext = fileExtension(file.name || "");
      const mime = String(file.type || "").toLowerCase();
      const isFontExt = FONT_EXTENSIONS.includes(`.${ext}`);
      const isFontMime =
        mime.startsWith("font/") ||
        ["application/font-woff", "application/x-font-ttf", "application/x-font-otf", "application/octet-stream"].includes(mime);
      if (!isFontExt && !isFontMime) {
        throw new Error("Поддерживаются только файлы шрифтов .ttf, .otf, .woff или .woff2.");
      }
      if (file.size > FONT_MAX_BYTES) {
        throw new Error("Файл шрифта слишком большой (максимум ~1 МБ). Используйте .woff2 или уменьшите шрифт.");
      }
      const contentType =
        isFontMime && mime !== "application/octet-stream" ? mime : inferMimeFromName(file.name || "") || "font/woff2";
      const base64 = await readFileAsBase64(file);
      const result = await uploadBase64Asset({
        filename: file.name || "font.woff2",
        content_type: contentType,
        data_base64: base64,
      });
      logDebug("asset-upload-ok", {
        status: 200,
        url: result.url,
        size: result.size || file.size,
      });
      return { url: result.url };
    } catch (error) {
      logDebug("asset-upload-error", { detail: errorMessage(error) });
      throw error;
    }
  }

  /* ------------------------------------------------------------------ *
   * Form helpers
   * ------------------------------------------------------------------ */
  function showFormError(node, message) {
    if (!node) return;
    if (!message) {
      node.textContent = "";
      node.classList.add("hidden");
      return;
    }
    node.textContent = String(message);
    node.classList.remove("hidden");
    logDebug("form-error", { message: String(message) });
  }

  function clearFormError(node) {
    if (!node) return;
    node.textContent = "";
    node.classList.add("hidden");
  }

  function setBusy(btn, busy) {
    if (!btn) return;
    btn.classList.toggle("is-loading", Boolean(busy));
    btn.disabled = Boolean(busy);
    if (busy) btn.setAttribute("aria-busy", "true");
    else btn.removeAttribute("aria-busy");
  }

  async function withBusy(btn, fn) {
    if (btn?.dataset?.busy === "1") return undefined;
    if (btn) {
      btn.dataset.busy = "1";
      setBusy(btn, true);
    }
    try {
      return await fn();
    } finally {
      if (btn) {
        btn.dataset.busy = "";
        if (btn.isConnected) setBusy(btn, false);
      }
    }
  }

  function normalizeAssetUrlForSubmit(value) {
    const raw = String(value || "").trim();
    return raw || null;
  }

  /**
   * Returns an error string or null. Stored asset fields accept an external
   * https:// URL or an uploaded asset://<32hex> reference. Raw data: URLs,
   * legacy local upload paths and non-https links are rejected.
   */
  function validateAssetUrlField(value, label) {
    const raw = String(value || "").trim();
    if (!raw) return null;
    if (ASSET_URL_RE.test(raw)) return null;
    if (/^data:/i.test(raw)) {
      return `${label}: ссылки data: нельзя сохранять — загрузите файл или укажите https://…`;
    }
    if (/^\/static\//i.test(raw)) {
      return `${label}: старые локальные ссылки больше не поддерживаются — загрузите файл заново.`;
    }
    if (/^asset:/i.test(raw)) {
      return `${label}: некорректная ссылка на загруженный файл (ожидается asset:// и 32 hex-символа).`;
    }
    if (FORBIDDEN_URL_CHARS_RE.test(raw) || /[\u0000-\u001f]/.test(raw)) {
      return `${label}: уберите пробелы и недопустимые символы из ссылки.`;
    }
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return `${label}: укажите ссылку вида https://… или загрузите файл.`;
    }
    if (parsed.protocol !== "https:") {
      return `${label}: внешняя ссылка должна начинаться с https://`;
    }
    if (raw.length > 2000) return `${label}: ссылка слишком длинная (максимум 2000 символов).`;
    return null;
  }

  function validatePostUrlField(value) {
    const raw = String(value || "").trim();
    if (!raw) return "Укажите ссылку на пост.";
    if (raw.length > 2000) return "Ссылка на пост слишком длинная (максимум 2000 символов).";
    if (FORBIDDEN_URL_CHARS_RE.test(raw) || /[\u0000-\u001f]/.test(raw)) {
      return "Ссылка на пост содержит недопустимые символы.";
    }
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") return null;
    } catch {
      // fall through
    }
    return "Ссылка на пост должна начинаться с http:// или https:// (например, https://t.me/channel/123).";
  }

  /* ------------------------------------------------------------------ *
   * Tags helpers
   * ------------------------------------------------------------------ */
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

  function validateTagsValue(value) {
    const tags = parseTagsInput(value);
    if (tags.length > MAX_TAG_COUNT) return { tags, error: `Можно добавить не более ${MAX_TAG_COUNT} тегов.` };
    const tooLong = tags.find((tag) => tag.length > MAX_TAG_LEN);
    if (tooLong) return { tags, error: `Каждый тег должен быть не длиннее ${MAX_TAG_LEN} символов.` };
    return { tags, error: null };
  }

  function collectTagsFromItems(items) {
    const map = new Map();
    (items || []).forEach((item) => {
      (item.tags || []).forEach((tag) => {
        const key = normalizeTag(tag);
        if (!key) return;
        if (!map.has(key)) map.set(key, String(tag).trim());
      });
    });
    return Array.from(map.entries())
      .sort((a, b) => a[1].localeCompare(b[1], "ru"))
      .map(([key, label]) => ({ key, label }));
  }

  function collectAllTags(categories = state.categories) {
    const map = new Map();
    (categories || []).forEach((cat) => {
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

  function appendTagToInput(input, tag, { silent = false } = {}) {
    if (!input) return false;
    const clean = String(tag || "").trim();
    if (!clean) return false;
    if (clean.length > MAX_TAG_LEN) {
      if (!silent) showToast(`Тег слишком длинный (максимум ${MAX_TAG_LEN} символов).`, "info");
      return false;
    }
    const next = parseTagsInput(input.value || "");
    const key = normalizeTag(clean);
    if (next.some((t) => normalizeTag(t) === key)) return true;
    if (next.length >= MAX_TAG_COUNT) {
      if (!silent) showToast(`Можно добавить не более ${MAX_TAG_COUNT} тегов.`, "info");
      return false;
    }
    next.push(clean);
    input.value = next.join(", ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  function buildTagSuggestionsUi(input, existingTags = []) {
    const suggestions = buildTagSuggestions(existingTags);
    const wrap = h("div", { class: "tag-suggestions" });
    if (!suggestions.length) {
      wrap.appendChild(h("span", { class: "tag-suggest-empty" }, "Нет доступных тегов"));
      return wrap;
    }
    suggestions.forEach((tag) => {
      const btn = h(
        "button",
        {
          type: "button",
          class: "tag-suggest-chip",
          title: `Добавить тег #${tag}`,
          onClick: () => {
            appendTagToInput(input, tag);
            logDebug("tag-suggestion-picked", { tag });
          },
        },
        `#${tag}`,
      );
      wrap.appendChild(btn);
    });
    return wrap;
  }

  /* ------------------------------------------------------------------ *
   * Navigation data helpers
   * ------------------------------------------------------------------ */
  function normalizeIds(list) {
    return (Array.isArray(list) ? list : []).map((x) => Number(x)).filter((x) => Number.isFinite(x));
  }

  function byId(id) {
    const num = Number(id);
    if (!Number.isFinite(num)) return null;
    return state.categories.find((c) => Number(c.id) === num) || null;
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

  function getFlatItems() {
    const list = [];
    state.categories.forEach((cat) => {
      (cat.items || []).forEach((item) => {
        list.push({ ...item, category_title: cat.title, category_id: cat.id });
      });
    });
    return list;
  }

  function getCategoryProgress(category) {
    const items = category?.items || [];
    const total = items.length;
    if (!total) return { total: 0, viewed: 0, percent: 0 };
    const viewed = items.filter((item) => isViewed(item.id)).length;
    return { total, viewed, percent: Math.round((viewed / total) * 100) };
  }

  /* ------------------------------------------------------------------ *
   * Settings: fonts, background, apply, fill, collect
   * ------------------------------------------------------------------ */
  function sanitizeFontName(value, fallback) {
    const cleaned = String(value || "")
      .trim()
      .replace(/[^a-zA-Z0-9 _-]/g, "")
      .slice(0, 48);
    return cleaned || fallback;
  }

  async function ensureCustomFontLoaded(slot, url, label) {
    if (!url || !window.FontFace) return null;
    const safe = safeAssetUrl(url);
    if (!safe) {
      logDebug("font-url-invalid", { slot, url });
      return null;
    }
    let source = resolveAssetUrl(safe);
    if (!source && isAssetUrl(safe)) {
      try {
        source = await ensureAssetCached(safe);
      } catch (error) {
        if (!state.sessionExpired) logDebug("font-asset-error", { slot, url: safe, error: errorMessage(error) });
        return null;
      }
    }
    if (!source) {
      logDebug("font-asset-missing", { slot, url: safe });
      return null;
    }
    const family = sanitizeFontName(label, slot === "body" ? "PinBotBodyCustom" : "PinBotHeadingCustom");
    const cacheKey = `${slot}:${family}:${safe}`;
    if (!loadedFontCache.has(cacheKey)) {
      const font = new FontFace(family, `url(${JSON.stringify(source)})`);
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

    try {
      const bodyFamily = await ensureCustomFontLoaded("body", state.settings.body_font_url, state.settings.body_font_label);
      if (bodyFamily) root.style.setProperty("--font-body", `"${bodyFamily}", ${bodyPreset}`);
    } catch (error) {
      logDebug("custom-body-font-failed", { error: errorMessage(error) });
      root.style.setProperty("--font-body", bodyPreset);
    }

    try {
      const headingFamily = await ensureCustomFontLoaded(
        "heading",
        state.settings.heading_font_url,
        state.settings.heading_font_label,
      );
      if (headingFamily) root.style.setProperty("--font-heading", `"${headingFamily}", ${headingPreset}`);
    } catch (error) {
      logDebug("custom-heading-font-failed", { error: errorMessage(error) });
      root.style.setProperty("--font-heading", headingPreset);
    }
  }

  function applyBackground() {
    const safe = safeAssetUrl(state.settings.main_background_image);
    if (!safe) {
      el.appBgImg.classList.remove("is-visible");
      el.appBgImg.removeAttribute("src");
      return;
    }
    const resolved = resolveAssetUrl(safe);
    if (resolved) {
      el.appBgImg.src = resolved;
      el.appBgImg.classList.add("is-visible");
      return;
    }
    el.appBgImg.classList.remove("is-visible");
    if (isAssetUrl(safe)) {
      // Preload normally filled the cache; if not, fetch lazily and apply when ready.
      ensureAssetCached(safe)
        .then((dataUrl) => {
          if (safeAssetUrl(state.settings.main_background_image) !== safe) return;
          el.appBgImg.src = dataUrl;
          el.appBgImg.classList.add("is-visible");
        })
        .catch((error) => {
          if (!state.sessionExpired) logDebug("background-asset-error", { url: safe, error: errorMessage(error) });
        });
    }
  }

  function updateDocumentTitle() {
    const appTitle = String(state.settings.app_title || "PinBot");
    let title = appTitle;
    if (state.viewMode === "app" && state.route) {
      if (state.route.name === "catalog") {
        title = `${state.settings.categories_title || "Каталог"} — ${appTitle}`;
      } else if (state.route.name === "favorites") {
        title = `${state.settings.favorites_title_text || "Избранное"} — ${appTitle}`;
      } else if (state.route.name === "category") {
        const cat = byId(state.route.categoryId);
        title = `${cat?.title || state.settings.category_not_found_text || "Категория"} — ${appTitle}`;
      } else if (state.route.name === "admin") {
        title = `${state.settings.admin_title || "Управление"} — ${appTitle}`;
      }
    }
    document.title = title;
  }

  function applySettingsToUi() {
    const s = state.settings;
    const appTitle = String(s.app_title || "PinBot");
    el.appTitle.textContent = appTitle;
    el.lockedTitle.textContent = s.locked_title || "";
    el.lockedText.textContent = s.locked_text || "";
    el.joinLink.textContent = s.join_button_text || "Вступить в канал";
    el.recheckAccess.textContent = s.recheck_button_text || "Я вступил";
    el.categoriesTitle.textContent = s.categories_title || "Категории";
    el.backToCategoriesLabel.textContent = backLabelText(s.back_to_categories_text, "Назад к категориям");
    el.favoritesTitle.textContent = s.favorites_title_text || "Избранные пункты";
    el.favoritesBackLabel.textContent = backLabelText(s.favorites_back_text, "Назад");
    el.adminTitle.textContent = s.admin_title || "Управление";
    el.navFavoritesLabel.textContent = s.favorites_button_text || "Избранное";
    el.navAdminLabel.textContent = s.admin_toggle_text || "Админ";
    el.toggleAddCategoryLabel.textContent = s.create_category_button_text || "Добавить категорию";
    el.createCategoryLabel.textContent = s.create_category_button_text || "Добавить категорию";
    el.headerFavoritesBtn.title = s.favorites_button_text || "Избранное";
    el.headerFavoritesBtn.setAttribute("aria-label", s.favorites_button_text || "Избранное");
    el.headerAdminBtn.title = s.admin_toggle_text || "Админ-панель";
    el.headerAdminBtn.setAttribute("aria-label", s.admin_toggle_text || "Админ-панель");
    el.adminCatFilter.placeholder = "Фильтр по категориям и пунктам…";

    applyBackground();
    updateDocumentTitle();
    updateFavoriteCounters();
    applyFontSettings().catch((error) => {
      // eslint-disable-next-line no-console
      console.warn("[PinBot Font Error]", error);
      logDebug("font-apply-error", { error: errorMessage(error) });
    });
  }

  function fillSettingsForm() {
    if (!el.settingsForm) return;
    for (const [key, id] of Object.entries(SETTINGS_TEXT_FIELDS)) {
      const input = $id(id);
      if (input) input.value = state.settings[key] ?? "";
    }
    for (const [key, id] of Object.entries(SETTINGS_SELECT_FIELDS)) {
      const select = $id(id);
      if (select) select.value = state.settings[key] || "manrope";
    }
    for (const [key, id] of Object.entries(SETTINGS_URL_FIELDS)) {
      const input = $id(id);
      if (input) input.value = state.settings[key] || "";
    }
    for (const [key, id] of Object.entries(SETTINGS_CHECKBOX_FIELDS)) {
      const input = $id(id);
      if (input) input.checked = Boolean(state.settings[key]);
    }
    clearFormError(el.settingsFormError);
    state.settingsSnapshot = JSON.stringify(collectSettingsPayload());
    updateSettingsDirtyUi();
  }

  function collectSettingsPayload() {
    const payload = {};
    for (const [key, id] of Object.entries(SETTINGS_TEXT_FIELDS)) {
      const input = $id(id);
      payload[key] = input ? input.value : String(state.settings[key] ?? "");
    }
    for (const [key, id] of Object.entries(SETTINGS_SELECT_FIELDS)) {
      const select = $id(id);
      payload[key] = select ? select.value : state.settings[key] || "manrope";
    }
    for (const [key, id] of Object.entries(SETTINGS_URL_FIELDS)) {
      const input = $id(id);
      payload[key] = input ? normalizeAssetUrlForSubmit(input.value) : state.settings[key] || null;
    }
    for (const [key, id] of Object.entries(SETTINGS_CHECKBOX_FIELDS)) {
      const input = $id(id);
      payload[key] = input ? Boolean(input.checked) : Boolean(state.settings[key]);
    }
    return payload;
  }

  function isSettingsDirty() {
    if (!el.settingsForm || !state.settingsSnapshot) return false;
    try {
      return JSON.stringify(collectSettingsPayload()) !== state.settingsSnapshot;
    } catch {
      return false;
    }
  }

  function updateSettingsDirtyUi() {
    const dirty = isSettingsDirty();
    if (el.settingsDirty) el.settingsDirty.classList.toggle("hidden", !dirty);
  }

  function validateSettingsPayload(payload) {
    if (payload.main_background_image) {
      const err = validateAssetUrlField(payload.main_background_image, "Фон приложения");
      if (err) return err;
    }
    if (payload.body_font_url) {
      const err = validateAssetUrlField(payload.body_font_url, "Шрифт основного текста");
      if (err) return err;
    }
    if (payload.heading_font_url) {
      const err = validateAssetUrlField(payload.heading_font_url, "Шрифт заголовков");
      if (err) return err;
    }
    return null;
  }

  async function loadSettings(options = {}) {
    const data = await api("/api/settings");
    const incoming = data?.settings && typeof data.settings === "object" ? data.settings : {};
    const merged = { ...DEFAULT_SETTINGS };
    for (const [key, value] of Object.entries(incoming)) {
      if (value !== undefined && value !== null) merged[key] = value;
    }
    // getSettings returns raw asset:// URLs; fetch background + custom fonts
    // into assetCache before applySettingsToUi() renders them.
    await preloadAssets([merged.main_background_image, merged.body_font_url, merged.heading_font_url]);
    if (state.sessionExpired) return;
    state.settings = merged;
    if (typeof data?.is_admin === "boolean" && !state.me) state.isAdmin = data.is_admin;
    applySettingsToUi();
    if (canManage() && options.fillForm !== false) fillSettingsForm();
  }

  /* ------------------------------------------------------------------ *
   * View mode / fatal / locked states
   * ------------------------------------------------------------------ */
  function hideAllViews() {
    for (const node of [
      el.fatalView,
      el.locked,
      el.catalogView,
      el.favoritesView,
      el.categoryView,
      el.adminView,
    ]) {
      node?.classList.add("hidden");
    }
  }

  function updateAccessUi() {
    const mode = state.viewMode;
    const appVisible = mode === "app";
    const navVisible = appVisible && state.hasAccess && state.authReady;
    const headerActions = appVisible && state.hasAccess;
    el.bottomNav.classList.toggle("hidden", !navVisible);
    document.body.classList.toggle("has-nav", navVisible);
    el.headerSearchBtn.classList.toggle("hidden", !headerActions);
    el.headerFavoritesBtn.classList.toggle("hidden", !headerActions);
    el.headerAdminBtn.classList.toggle("hidden", !(headerActions && state.isAdmin && !state.previewAsUser));
    el.navAdmin.classList.toggle("hidden", !(state.isAdmin && !state.previewAsUser));
    el.previewBanner.classList.toggle("hidden", !(appVisible && state.isAdmin && state.previewAsUser));
    el.exitPreview.hidden = false;
    updateFavoriteCounters();
    updateNavActive();
  }

  function setViewMode(mode) {
    state.viewMode = mode;
    el.bootScreen.classList.toggle("hidden", mode !== "boot");
    el.appShell.classList.toggle("hidden", mode === "boot");
    updateAccessUi();
  }

  function setUserUi(me) {
    const name = String(me?.display_name || "Гость");
    el.userLine.textContent = name;
    // Telegram provides the profile photo in initData (photo_url). Show it in
    // the header circle when present; fall back to the name initial on error
    // or when the user has no photo.
    const tgPhoto = tg?.initDataUnsafe?.user?.photo_url;
    const photoUrl = safeAvatarUrl(me?.photo_url) || safeAvatarUrl(tgPhoto);
    if (photoUrl) {
      const img = h("img", {
        class: "user-avatar-img",
        src: photoUrl,
        alt: "",
        decoding: "async",
        referrerpolicy: "no-referrer",
      });
      img.addEventListener(
        "error",
        () => {
          el.userAvatar.replaceChildren(document.createTextNode(initialsOf(name)));
          el.userAvatar.classList.remove("has-photo");
        },
        { once: true },
      );
      el.userAvatar.replaceChildren(img);
      el.userAvatar.classList.add("has-photo");
    } else {
      el.userAvatar.replaceChildren(document.createTextNode(initialsOf(name)));
      el.userAvatar.classList.remove("has-photo");
    }
    const title = me?.username ? `${name} (@${me.username})` : name;
    el.userChip.title = title;
    el.userChip.setAttribute("aria-label", `Профиль: ${title}`);
  }

  function applyMe(me) {
    state.me = me || null;
    state.isAdmin = Boolean(me?.is_admin);
    state.isSubscriber = Boolean(me?.is_subscriber);
    state.hasAccess = Boolean(me?.has_access ?? me?.is_subscriber);
    setUserUi(me);
    updateAccessUi();
  }

  function setJoinLink(me) {
    const channel = String(me?.channel_id || "");
    let href = "https://t.me";
    if (channel.startsWith("@")) {
      href = `https://t.me/${encodeURIComponent(channel.slice(1))}`;
    } else if (/^-?\d+$/.test(channel)) {
      href = `https://t.me/c/${encodeURIComponent(channel.replace(/^-100/, ""))}`;
    }
    el.joinLink.href = href;
    el.joinLink.target = "_blank";
    el.joinLink.rel = "noopener noreferrer";
  }

  function showFatal({
    kind = "error",
    eyebrow = "PinBot",
    title = "Что-то пошло не так",
    text = "",
    hint = "",
    iconName = "alert",
    iconClass = "",
    retryLabel = "",
    retry = null,
  } = {}) {
    state.authReady = false;
    state.fatal = { kind, retry: typeof retry === "function" ? retry : null };
    hideAllViews();
    setViewMode("fatal");
    el.fatalView.classList.remove("hidden");
    el.fatalEyebrow.textContent = eyebrow;
    el.fatalTitle.textContent = title;
    el.fatalText.textContent = text;
    el.fatalHint.textContent = hint;
    el.fatalHint.classList.toggle("hidden", !hint);
    el.fatalIcon.className = `state-icon ${iconClass}`.trim();
    el.fatalIcon.replaceChildren(icon(iconName, 28));
    el.fatalRetry.classList.toggle("hidden", !retryLabel);
    if (retryLabel) el.fatalRetry.textContent = retryLabel;
    updateDocumentTitle();
  }

  function showTelegramHint() {
    el.userLine.textContent = "Откройте приложение внутри Telegram";
    el.userAvatar.textContent = "TG";
    el.userChip.title = "Откройте приложение внутри Telegram";
    showFatal({
      kind: "telegram",
      eyebrow: "PinBot",
      title: "Нужен запуск через Telegram",
      text: "Этот адрес нужно открывать из кнопки бота как Mini App. Если открыть сайт напрямую в браузере, Telegram не передаёт данные авторизации.",
      hint: "Откройте бота в Telegram и нажмите кнопку Mini App.",
      iconName: "lock",
      iconClass: "is-warning",
    });
  }

  function stopAllTimers() {
    stopAccessPolling();
    stopStatsAutoRefresh();
    stopBotUploadPolling();
  }

  function handleSessionExpired() {
    if (state.sessionExpired) return;
    state.sessionExpired = true;
    state.booting = false;
    logDebug("session-expired");
    stopAllTimers();
    if (state.confirmResolver) closeConfirm(false);
    hideAllViews();
    setViewMode("fatal");
    showFatal({
      kind: "session",
      eyebrow: "Авторизация",
      title: "Сессия устарела",
      text: "Переоткройте Mini App из Telegram, чтобы обновить данные авторизации. Ваши сохранённые изменения не потеряны.",
      hint: "Откройте бота в Telegram и запустите Mini App заново — после этого можно продолжить работу.",
      iconName: "lock",
      iconClass: "is-warning",
      retryLabel: "Перезагрузить",
      retry: () => window.location.reload(),
    });
  }

  function showLockedView() {
    const s = state.settings;
    stopStatsAutoRefresh();
    hideAllViews();
    setViewMode("locked");
    el.locked.classList.remove("hidden");
    el.lockedTitle.textContent = s.locked_title || "Доступ закрыт";
    el.lockedText.textContent = s.locked_text || "Мы не видим вас среди участников канала.";
    el.lockedFeedback.classList.add("hidden");
    el.lockedFeedback.classList.remove("is-error");
    el.lockedFeedback.textContent = "";
    el.recheckAccess.disabled = false;
    el.recheckAccess.classList.remove("is-loading");
    updateDocumentTitle();
  }

  function setLockedFeedback(message, isError = false) {
    if (!message) {
      el.lockedFeedback.classList.add("hidden");
      el.lockedFeedback.textContent = "";
      return;
    }
    el.lockedFeedback.textContent = String(message);
    el.lockedFeedback.classList.remove("hidden");
    el.lockedFeedback.classList.toggle("is-error", Boolean(isError));
  }

  /* ------------------------------------------------------------------ *
   * Access polling (subscription gate)
   * ------------------------------------------------------------------ */
  function stopAccessPolling() {
    if (state.accessPollTimer) {
      window.clearInterval(state.accessPollTimer);
      state.accessPollTimer = null;
    }
  }

  function startAccessPolling() {
    stopAccessPolling();
    if (state.sessionExpired || state.hasAccess) return;
    state.accessPollTimer = window.setInterval(() => {
      void autoProbeAccess();
    }, ACCESS_POLL_MS);
  }

  async function autoProbeAccess() {
    if (state.probingAccess || state.hasAccess || state.sessionExpired || state.booting) return;
    if (state.viewMode !== "locked") return;
    state.probingAccess = true;
    try {
      await probeAccess();
    } finally {
      state.probingAccess = false;
    }
  }

  /** Calls /api/me?refresh=1, unlocks the app if access was granted. */
  async function probeAccess() {
    if (state.sessionExpired) return { ok: false, unlocked: false };
    let probe;
    try {
      probe = await api("/api/me?refresh=1");
    } catch (error) {
      return { ok: false, unlocked: false, error };
    }
    const access = Boolean(probe?.has_access ?? probe?.is_subscriber);
    if (!access) return { ok: true, unlocked: false, probe };
    applyMe(probe);
    stopAccessPolling();
    await unlockAfterAccess();
    return { ok: true, unlocked: true, probe };
  }

  async function unlockAfterAccess() {
    stopAccessPolling();
    el.locked.classList.add("hidden");
    state.authReady = true;
    setViewMode("app");
    try {
      await loadNavigation();
    } catch (error) {
      if (state.sessionExpired) return;
      state.authReady = false;
      showLockedView();
      setLockedFeedback(`Доступ открыт, но не удалось загрузить каталог: ${errorMessage(error)}`, true);
      return;
    }
    if (state.sessionExpired) return;
    applyRoute();
    updateAccessUi();
    updateClickStatsAutoRefresh();
    ensureBotUploadPolling();
    showToast("Доступ открыт — добро пожаловать!", "success");
  }

  async function handleRecheckAccess() {
    if (state.sessionExpired || state.booting) return;
    const btn = el.recheckAccess;
    if (btn.dataset.busy === "1") return;
    btn.dataset.busy = "1";
    setBusy(btn, true);
    setLockedFeedback("");
    logDebug("recheck-access-click");
    try {
      const result = await probeAccess();
      if (result.unlocked) return;
      if (result.ok) {
        setLockedFeedback("Пока не видим подписку на канал. Подождите 3–10 секунд и нажмите снова.");
      } else if (!state.sessionExpired) {
        setLockedFeedback("Не удалось проверить подписку. Проверьте интернет и попробуйте снова.", true);
      }
    } finally {
      btn.dataset.busy = "";
      if (btn.isConnected) setBusy(btn, false);
    }
  }

  /* ------------------------------------------------------------------ *
   * Bot upload flow (deep link + polling + localStorage persistence)
   * ------------------------------------------------------------------ */
  function persistPendingBotUploads() {
    try {
      window.localStorage.setItem(STORAGE_PENDING_UPLOADS, JSON.stringify(state.pendingBotUploads));
    } catch {
      // storage may be unavailable (private mode / quota)
    }
  }

  function pruneStaleBotUploads() {
    const now = Date.now();
    let removed = 0;
    for (const [token, meta] of Object.entries(state.pendingBotUploads)) {
      const startedAt = Number(meta?.startedAt || 0);
      if (!startedAt || now - startedAt > BOT_UPLOAD_STALE_MS || typeof meta?.targetSelector !== "string") {
        delete state.pendingBotUploads[token];
        removed += 1;
      }
    }
    if (removed) {
      persistPendingBotUploads();
      logDebug("bot-uploads-pruned", { removed });
    }
    return removed;
  }

  function restorePendingBotUploads() {
    try {
      const raw = window.localStorage.getItem(STORAGE_PENDING_UPLOADS);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      const restored = {};
      const now = Date.now();
      for (const [token, meta] of Object.entries(parsed)) {
        if (typeof token !== "string" || !token) continue;
        if (!meta || typeof meta !== "object") continue;
        if (typeof meta.targetSelector !== "string" || typeof meta.label !== "string") continue;
        const startedAt = Number(meta.startedAt || 0);
        if (!startedAt || now - startedAt > BOT_UPLOAD_STALE_MS) continue;
        restored[token] = { targetSelector: meta.targetSelector, label: meta.label, startedAt };
      }
      state.pendingBotUploads = restored;
      persistPendingBotUploads();
      logDebug("bot-uploads-restored", { count: Object.keys(restored).length });
    } catch {
      state.pendingBotUploads = {};
    }
  }

  function resolveBotUploadTarget(selector) {
    if (typeof selector !== "string" || !SAFE_TARGET_SELECTOR_RE.test(selector)) return null;
    try {
      return document.querySelector(selector);
    } catch {
      return null;
    }
  }

  async function cleanupReplacedAsset(url) {
    const safe = safeAssetUrl(url);
    // Only uploaded assets (asset://<32hex>) live in the server-side assets table.
    if (!safe || !isAssetUrl(safe)) return;
    try {
      await api("/api/uploads/cleanup", { method: "POST", body: JSON.stringify({ asset_url: safe }) });
      assetCache.delete(safe);
      logDebug("asset-cleanup-ok", { url: safe });
    } catch (error) {
      if (!state.sessionExpired) logDebug("asset-cleanup-error", { url: safe, error: errorMessage(error) });
    }
  }

  async function assignUploadedAsset(target, nextUrl) {
    if (!target || !nextUrl || typeof target.value === "undefined") return;
    const safe = safeAssetUrl(nextUrl);
    if (!safe) throw new Error("Сервер вернул некорректный адрес файла");
    // Uploads and bot completions cache the data URL first; make sure the
    // preview cache is warm before the raw asset:// value goes into the field.
    if (isAssetUrl(safe) && !assetCache.has(safe)) {
      try {
        await ensureAssetCached(safe);
      } catch (error) {
        if (!state.sessionExpired) logDebug("asset-assign-cache-error", { url: safe, error: errorMessage(error) });
      }
    }
    const prevUrl = target.value || "";
    // Form fields and stored payloads always keep the short asset:// reference.
    target.value = safe;
    target.dispatchEvent(new Event("input", { bubbles: true }));
    target.dispatchEvent(new Event("change", { bubbles: true }));
    if (prevUrl && prevUrl !== safe) await cleanupReplacedAsset(prevUrl);
  }

  function stopBotUploadPolling() {
    if (state.botUploadPollTimer) {
      window.clearInterval(state.botUploadPollTimer);
      state.botUploadPollTimer = null;
    }
  }

  function stopBotUploadPollingIfIdle() {
    if (Object.keys(state.pendingBotUploads).length) return;
    stopBotUploadPolling();
  }

  function ensureBotUploadPolling() {
    pruneStaleBotUploads();
    if (state.botUploadPollTimer || !Object.keys(state.pendingBotUploads).length) return;
    state.botUploadPollTimer = window.setInterval(() => {
      void pollPendingBotUploads();
    }, BOT_UPLOAD_POLL_MS);
  }

  async function pollPendingBotUploads() {
    if (state.sessionExpired) {
      stopBotUploadPolling();
      return;
    }
    pruneStaleBotUploads();
    const entries = Object.entries(state.pendingBotUploads);
    if (!entries.length) {
      stopBotUploadPollingIfIdle();
      renderPendingBotUploads();
      return;
    }
    let changed = false;
    for (const [token, meta] of entries) {
      try {
        const status = await api(`/api/bot-uploads/${token}`);
        logDebug("bot-upload-status", { token, status: status?.status, url: status?.asset_url || "-" });
        if (status?.status === "completed" && status.asset_url) {
          const rawAsset = safeAssetUrl(status.asset_url);
          const target = resolveBotUploadTarget(meta.targetSelector);
          delete state.pendingBotUploads[token];
          persistPendingBotUploads();
          changed = true;
          if (!rawAsset) {
            showToast("Бот вернул некорректную ссылку на файл.", "error");
            continue;
          }
          // The bot stores an asset://<id>; resolve it through getAsset and cache
          // the data URL before assigning the raw asset URL to the form field.
          if (isAssetUrl(rawAsset)) {
            try {
              await ensureAssetCached(rawAsset);
            } catch (error) {
              if (state.sessionExpired) return;
              showToast(`Фото из бота загружено, но не удалось получить файл: ${errorMessage(error)}`, "error");
              continue;
            }
          }
          if (target) {
            try {
              await assignUploadedAsset(target, rawAsset);
              showToast("Фото из бота загружено — поле заполнено.", "success");
            } catch (error) {
              showToast(`Фото загружено, но не удалось подставить URL: ${errorMessage(error)}`, "error");
            }
          } else {
            showToast(
              `Фото из бота загружено, но поле уже закрыто. URL: ${rawAsset.slice(0, 120)}`,
              "info",
              { duration: 9000 },
            );
          }
        } else if (status?.status === "failed") {
          delete state.pendingBotUploads[token];
          persistPendingBotUploads();
          changed = true;
          showToast(
            `Бот не смог обработать изображение: ${status.error_text || "неизвестная ошибка"}`,
            "error",
          );
        }
      } catch (error) {
        if (state.sessionExpired) return;
        if (error?.status === 404) {
          delete state.pendingBotUploads[token];
          persistPendingBotUploads();
          changed = true;
          showToast("Запрос на загрузку через бота устарел. Попробуйте ещё раз.", "error");
        } else {
          logDebug("bot-upload-poll-error", { token, error: errorMessage(error) });
        }
      }
    }
    if (changed) renderPendingBotUploads();
    stopBotUploadPollingIfIdle();
    renderPendingBotUploads();
  }

  async function startBotUpload(button) {
    if (!canManage()) return;
    if (button?.dataset?.busy === "1") return;
    const targetSelector = button?.dataset?.botUploadTarget || "";
    const label = button?.dataset?.botUploadLabel || "изображение";
    const target = resolveBotUploadTarget(targetSelector);
    if (!target) {
      showToast("Не найдено поле для подстановки URL изображения.", "error");
      return;
    }
    await withBusy(button, async () => {
      try {
        logDebug("bot-upload-request", { target: targetSelector, label });
        const payload = await api("/api/bot-uploads", { method: "POST" });
        if (!payload?.token || !payload?.deep_link) {
          throw new Error("Сервер не вернул ссылку на бота");
        }
        state.pendingBotUploads[payload.token] = {
          targetSelector,
          label,
          startedAt: Date.now(),
        };
        persistPendingBotUploads();
        ensureBotUploadPolling();
        renderPendingBotUploads();
        logDebug("bot-upload-created", { token: payload.token, target: targetSelector, label });
        showToast(
          `Открыл бота для загрузки «${label}». Отправьте фото боту и вернитесь в Mini App — поле заполнится автоматически.`,
          "info",
          { duration: 7000 },
        );
        if (tg?.openTelegramLink) {
          tg.openTelegramLink(payload.deep_link);
        } else {
          window.open(payload.deep_link, "_blank", "noopener");
        }
      } catch (error) {
        if (state.sessionExpired) return;
        logDebug("bot-upload-create-error", { error: errorMessage(error) });
        showToast(`Не удалось открыть загрузку через бота: ${errorMessage(error)}`, "error");
      } finally {
        renderPendingBotUploads();
      }
    });
  }

  function cancelPendingBotUpload(token) {
    if (!token || !state.pendingBotUploads[token]) return;
    delete state.pendingBotUploads[token];
    persistPendingBotUploads();
    stopBotUploadPollingIfIdle();
    renderPendingBotUploads();
    showToast("Ожидание загрузки через бота отменено.", "info", { duration: 2200 });
  }

  function renderPendingBotUploads() {
    if (!el.botUploadsList) return;
    const entries = Object.entries(state.pendingBotUploads).sort(
      (a, b) => Number(a[1]?.startedAt || 0) - Number(b[1]?.startedAt || 0),
    );
    el.botUploadsList.replaceChildren();
    if (!entries.length) {
      el.botUploadsList.appendChild(h("p", { class: "bot-upload-empty" }, "Нет активных загрузок через бота."));
      return;
    }
    entries.forEach(([token, meta]) => {
      const started = formatShortTime(meta.startedAt);
      const row = h(
        "div",
        { class: "bot-upload-row" },
        h("span", { class: "pulse-dot", "aria-hidden": "true" }),
        h(
          "div",
          { class: "bot-upload-main" },
          h("span", { class: "bot-upload-title" }, `Ожидаем фото: ${meta.label || "изображение"}`),
          h(
            "span",
            { class: "bot-upload-meta" },
            `Поле ${meta.targetSelector || "—"}${started ? ` · начато в ${started}` : ""}`,
          ),
        ),
        h(
          "button",
          {
            type: "button",
            class: "icon-btn is-danger",
            "aria-label": "Отменить ожидание загрузки",
            title: "Отменить ожидание",
            dataset: { action: "cancel-bot-upload", token },
          },
          icon("x", 18),
        ),
      );
      el.botUploadsList.appendChild(row);
    });
  }

  /* ------------------------------------------------------------------ *
   * Auth boot
   * ------------------------------------------------------------------ */
  async function boot() {
    if (state.booting) return;
    state.booting = true;
    state.sessionExpired = false;
    state.authReady = false;
    state.route = null;
    state.routeScheduled = false;
    state.routeInitialized = false;
    state.categories = [];
    state.favoriteItemIds = [];
    state.viewedItemIds = [];
    state.selectedTag = null;
    state.categoryTag = null;
    state.searchQuery = "";
    state.previewAsUser = false;
    state.pendingCategoryEditId = null;
    state.pendingAddItemCategoryId = null;
    state.clickStats = null;
    state.clickStatsFull = null;
    state.clickStatsUpdatedAt = null;
    state.clickStatsFullUpdatedAt = null;
    state.clickStatsLoading = false;
    state.analyticsLoading = false;
    state.clickStatsError = "";
    state.clickStatsFullError = "";
    state.statsInFlight = { summary: false, full: false };
    state.postingPosts = [];
    state.postingLoading = false;
    state.postingLoaded = false;
    state.postingError = "";
    state.postingInFlight = false;
    state.postingStarting = false;
    state.postingBotUsername = "";
    state.postingTzOffsetMinutes = null;
    state.postingAutoRefreshAt = 0;
    state.adminTab = "overview";
    state.settings = { ...DEFAULT_SETTINGS };
    state.settingsSnapshot = "";
    if (state.confirmResolver) closeConfirm(false);
    stopAllTimers();
    hideAllViews();
    el.previewBanner.classList.add("hidden");
    el.userLine.textContent = "Загрузка…";
    el.userAvatar.textContent = "•";
    el.userChip.title = "Профиль";
    el.searchInput.value = "";
    el.searchClear.classList.add("hidden");
    state.pendingBotUploads = {};
    restorePendingBotUploads();
    applySettingsToUi();
    setViewMode("boot");

    state.authHeader = tg?.initData || "";
    // Telegram Serverless Mini App only works when opened from Telegram: the
    // SDK needs initData and provides Telegram.WebApp.Serverless.call. There is
    // no local headerless/dev fallback any more.
    if (!state.authHeader || !tg?.Serverless || typeof tg.Serverless.call !== "function") {
      state.booting = false;
      showTelegramHint();
      return;
    }

    try {
      const me = await api("/api/me");
      if (state.sessionExpired) {
        state.booting = false;
        return;
      }
      applyMe(me);
      setJoinLink(me);
      await loadSettings();
      if (state.sessionExpired) {
        state.booting = false;
        return;
      }
      state.authReady = true;
      if (!state.hasAccess) {
        state.booting = false;
        setViewMode("app");
        showLockedView();
        startAccessPolling();
        ensureBotUploadPolling();
        return;
      }
      setViewMode("app");
      await loadNavigation();
      if (state.sessionExpired) {
        state.booting = false;
        return;
      }
      state.booting = false;
      applyRoute();
      updateAccessUi();
      updateClickStatsAutoRefresh();
      ensureBotUploadPolling();
    } catch (error) {
      state.booting = false;
      if (state.sessionExpired) return;
      // eslint-disable-next-line no-console
      console.error("[PinBot Boot Error]", error);
      showFatal({
        kind: "network",
        eyebrow: "Ошибка загрузки",
        title: "Не удалось загрузить приложение",
        text: errorMessage(error),
        hint: "Проверьте подключение к интернету и попробуйте ещё раз.",
        iconName: "alert",
        iconClass: "is-danger",
        retryLabel: "Повторить",
        retry: () => {
          void boot();
        },
      });
    }
  }

  /* ------------------------------------------------------------------ *
   * Favorites counters, nav state, in-place patches
   * ------------------------------------------------------------------ */
  function updateFavoriteCounters() {
    const count = state.favoriteItemIds.length;
    const label = state.settings.favorites_button_text || "Избранное";
    if (el.headerFavCount) {
      el.headerFavCount.textContent = count > 99 ? "99+" : String(count);
      el.headerFavCount.classList.toggle("hidden", count === 0);
    }
    el.headerFavoritesBtn.classList.toggle("has-favorites", count > 0);
    el.headerFavoritesBtn.setAttribute("aria-label", count ? `${label}: ${count}` : label);
    if (el.navFavCount) {
      el.navFavCount.textContent = count > 99 ? "99+" : String(count);
      el.navFavCount.classList.toggle("hidden", count === 0);
    }
  }

  function updateNavActive() {
    const routeName = state.route?.name || "";
    const activeMap = {
      catalog: routeName === "catalog" || routeName === "category",
      favorites: routeName === "favorites",
      admin: routeName === "admin",
    };
    el.navItems.forEach((item) => {
      const key = item.dataset.nav;
      if (!key) return;
      const active = Boolean(activeMap[key]);
      item.classList.toggle("is-active", active);
      if (active) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    });
  }

  function syncFavoriteUi(itemId) {
    const id = Number(itemId);
    const fav = isFavorite(id);
    document.querySelectorAll('[data-action="toggle-favorite"]').forEach((btn) => {
      if (Number(btn.dataset.itemId) !== id) return;
      btn.classList.toggle("is-active", fav);
      btn.setAttribute("aria-pressed", fav ? "true" : "false");
      btn.setAttribute("aria-label", fav ? "Убрать из избранного" : "Добавить в избранное");
      btn.title = state.settings.favorites_button_text || "Избранное";
    });
  }

  function updateCategoryProgressUi(category) {
    if (!category) return;
    const progress = getCategoryProgress(category);
    const meta = document.getElementById("category-progress-meta");
    if (meta) {
      meta.textContent = applyTemplate(state.settings.progress_page_meta_text, {
        viewed: progress.viewed,
        total: progress.total,
        percent: progress.percent,
        label: state.settings.progress_label_text,
      });
    }
    const bar = document.getElementById("category-progress-bar");
    if (bar) bar.style.width = `${progress.percent}%`;
    const percent = document.getElementById("category-progress-percent");
    if (percent) percent.textContent = `${progress.percent}%`;
    const track = bar?.parentElement;
    if (track) track.setAttribute("aria-valuenow", String(progress.percent));
  }

  function syncViewedUi(itemId, categoryId) {
    const id = Number(itemId);
    const viewed = isViewed(id);
    document.querySelectorAll(".item-public-row").forEach((row) => {
      if (Number(row.dataset.itemId) !== id) return;
      row.classList.toggle("is-viewed", Boolean(viewed && row.dataset.showViewed === "1"));
      const badge = row.querySelector("[data-viewed-badge]");
      if (badge) badge.classList.toggle("hidden", !viewed);
    });
    const catId = Number(categoryId);
    if (Number.isFinite(catId)) {
      const category = byId(catId);
      if (category) updateCategoryProgressUi(category);
    }
  }

  /* ------------------------------------------------------------------ *
   * Routing (hash-based, history pushState + popstate/hashchange)
   * ------------------------------------------------------------------ */
  function parseHash(hash, fallbackTab = "overview") {
    const raw = String(hash || "")
      .replace(/^#\/?/, "")
      .replace(/\/+$/, "");
    if (!raw || raw === "catalog") return { name: "catalog", key: "#/catalog" };
    if (raw === "favorites") return { name: "favorites", key: "#/favorites" };
    let match = raw.match(/^category\/(\d+)$/);
    if (match) {
      const categoryId = Number(match[1]);
      return { name: "category", categoryId, key: `#/category/${categoryId}` };
    }
    if (raw === "admin") {
      const tab = ROUTE_ADMIN_TABS.includes(fallbackTab) ? fallbackTab : "overview";
      return { name: "admin", adminTab: tab, key: `#/admin/${tab}` };
    }
    match = raw.match(/^admin\/([a-z]+)$/);
    if (match) {
      const tab = ROUTE_ADMIN_TABS.includes(match[1]) ? match[1] : "overview";
      return { name: "admin", adminTab: tab, key: `#/admin/${tab}` };
    }
    return { name: "catalog", key: "#/catalog", unknown: true };
  }

  function scrollToTop(top = 0) {
    try {
      window.scrollTo({ top, left: 0, behavior: "instant" });
    } catch {
      window.scrollTo(0, top);
    }
  }

  function navigate(hash, { replace = false } = {}) {
    const raw = String(hash || "#/catalog");
    const normalized = raw.startsWith("#") ? raw : `#/${raw.replace(/^\/+/, "")}`;
    if (replace) {
      history.replaceState(null, "", normalized);
      applyRoute();
      return;
    }
    if (location.hash === normalized) {
      applyRoute();
      return;
    }
    history.pushState(null, "", normalized);
    applyRoute();
  }

  function handleLocationChange() {
    if (state.routeScheduled) return;
    state.routeScheduled = true;
    window.setTimeout(() => {
      state.routeScheduled = false;
      if (state.viewMode === "app" && state.authReady && !state.sessionExpired) applyRoute();
    }, 0);
  }

  function updateTelegramBackButton() {
    const bb = tg?.BackButton;
    if (!bb) return;
    try {
      if (!updateTelegramBackButton._bound) {
        const handler = () => {
          void goBackFromCategory();
        };
        if (typeof bb.onClick === "function") bb.onClick(handler);
        else if (typeof tg.onEvent === "function") tg.onEvent("backButtonClicked", handler);
        updateTelegramBackButton._bound = true;
      }
      if (state.route?.name === "category") bb.show?.();
      else bb.hide?.();
    } catch {
      // BackButton API is optional (Bot API 6.1+)
    }
  }

  function applyRoute() {
    if (state.sessionExpired) return;
    if (!state.authReady || state.viewMode !== "app") return;
    if (!state.hasAccess) {
      showLockedView();
      return;
    }
    let route = parseHash(location.hash, state.adminTab);
    if (route.unknown || (route.name === "admin" && (!state.isAdmin || state.previewAsUser))) {
      history.replaceState(null, "", "#/catalog");
      route = { name: "catalog", key: "#/catalog" };
    }
    const prev = state.route;
    if (route.name === "admin") state.adminTab = route.adminTab;
    if (route.name === "category") {
      if (prev === null) state.categoryEnteredDirectly = true;
      else if (prev.name !== "category") state.categoryEnteredDirectly = false;
    }
    if (prev?.name === "catalog" && state.routeInitialized) {
      state.catalogScroll = window.scrollY;
    }
    state.route = route;
    state.routeInitialized = true;

    resetSortables();
    hideAllViews();
    const viewMap = {
      catalog: el.catalogView,
      favorites: el.favoritesView,
      category: el.categoryView,
      admin: el.adminView,
    };
    viewMap[route.name]?.classList.remove("hidden");
    renderActiveView();
    updateAccessUi();
    updateTelegramBackButton();
    updateClickStatsAutoRefresh();

    const restoreCatalog = route.name === "catalog" && prev?.name === "category";
    scrollToTop(restoreCatalog ? state.catalogScroll || 0 : 0);

    if (route.name === "favorites") void refreshFavorites();
    if (state.pendingScrollTarget) {
      const targetId = state.pendingScrollTarget;
      state.pendingScrollTarget = null;
      window.setTimeout(() => {
        const target = document.getElementById(targetId);
        target?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 80);
    }
    logDebug("route", { to: route.key, direct_category: route.name === "category" ? state.categoryEnteredDirectly : undefined });
  }

  function renderActiveView() {
    if (!state.route || state.viewMode !== "app") return;
    switch (state.route.name) {
      case "catalog":
        renderCatalog();
        break;
      case "favorites":
        renderFavorites();
        break;
      case "category":
        renderCategoryPageById(state.route.categoryId);
        break;
      case "admin":
        renderAdminTab(state.adminTab);
        break;
      default:
        break;
    }
    updateNavActive();
    updateDocumentTitle();
  }

  async function loadNavigation() {
    const data = await api("/api/navigation");
    const categories = Array.isArray(data?.categories) ? data.categories : [];
    state.categories = categories;
    state.favoriteItemIds = normalizeIds(data?.favorite_item_ids);
    state.viewedItemIds = normalizeIds(data?.viewed_item_ids);
    // getNavigation returns raw asset:// URLs: preload every category banner /
    // cover and item image before the next render resolves them through cache.
    await preloadAssets(collectNavigationAssetUrls(categories));
    if (state.sessionExpired) return;
    updateFavoriteCounters();
    if (state.viewMode === "app" && state.route) renderActiveView();
  }

  async function refreshNavigationAfterMutation() {
    const y = window.scrollY;
    try {
      await loadNavigation();
    } catch (error) {
      if (!state.sessionExpired) showToast(`Не удалось обновить каталог: ${errorMessage(error)}`, "error");
    }
    if (state.sessionExpired) return;
    scrollToTop(y);
  }

  /* ------------------------------------------------------------------ *
   * Navigation guards (unsaved editors, admin forms)
   * ------------------------------------------------------------------ */
  async function guardLeaveCategoryIfDirty() {
    if (state.route?.name !== "category") return true;
    if (!hasDirtyCategoryPageChanges()) return true;
    return confirmDialog({
      title: "Покинуть категорию?",
      message: "В редакторах есть несохранённые изменения. Если уйти сейчас, они будут потеряны.",
      confirmText: "Покинуть",
      cancelText: "Остаться",
      danger: true,
    });
  }

  async function guardLeaveAdminIfDirty(title = "Покинуть админ-панель?") {
    if (state.route?.name !== "admin") return true;
    if (!isSettingsDirty() && !isAddCategoryFormDirty()) return true;
    const ok = await confirmDialog({
      title,
      message: "Есть несохранённые изменения настроек или формы новой категории. Если продолжить, они будут потеряны.",
      confirmText: "Продолжить",
      cancelText: "Остаться",
      danger: true,
    });
    if (!ok) return false;
    discardAdminUnsaved();
    return true;
  }

  async function navigateGuarded(hash) {
    const target = parseHash(hash, state.adminTab);
    if (state.route?.name === "category" && target.name !== "category") {
      if (!(await guardLeaveCategoryIfDirty())) return false;
    }
    if (state.route?.name === "admin" && (target.name !== "admin" || target.adminTab !== state.adminTab)) {
      if (!(await guardLeaveAdminIfDirty("Покинуть раздел?"))) return false;
    }
    navigate(hash);
    return true;
  }

  async function openCategoryGuarded(categoryId, options = {}) {
    const id = Number(categoryId);
    if (!Number.isFinite(id) || !byId(id)) {
      showToast("Категория не найдена", "error");
      return;
    }
    if (state.route?.name === "admin") {
      if (!(await guardLeaveAdminIfDirty("Открыть категорию?"))) return;
    } else if (state.route?.name === "category" && state.route.categoryId !== id) {
      if (!(await guardLeaveCategoryIfDirty())) return;
    }
    if (options.edit) state.pendingCategoryEditId = id;
    if (options.addItem) state.pendingAddItemCategoryId = id;
    navigate(`#/category/${id}`);
  }

  function backToCatalogSafe() {
    if (!state.categoryEnteredDirectly && history.length > 1) history.back();
    else navigate("#/catalog", { replace: true });
  }

  async function goBackFromCategory() {
    if (state.route?.name !== "category") return;
    if (!(await guardLeaveCategoryIfDirty())) return;
    logDebug("back-to-catalog", { direct: state.categoryEnteredDirectly });
    backToCatalogSafe();
  }

  /* ------------------------------------------------------------------ *
   * Empty / error state builders
   * ------------------------------------------------------------------ */
  function createEmptyState({
    iconName = "sparkles",
    title = "",
    text = "",
    actionLabel = "",
    onAction = null,
    secondaryLabel = "",
    onSecondary = null,
  } = {}) {
    const actions = [];
    if (actionLabel && typeof onAction === "function") {
      actions.push(h("button", { type: "button", class: "btn btn-primary", onClick: onAction }, actionLabel));
    }
    if (secondaryLabel && typeof onSecondary === "function") {
      actions.push(h("button", { type: "button", class: "btn btn-secondary", onClick: onSecondary }, secondaryLabel));
    }
    return h(
      "div",
      { class: "empty-state" },
      h("div", { class: "empty-icon", "aria-hidden": "true" }, icon(iconName, 28)),
      title ? h("h3", { class: "empty-title" }, title) : null,
      text ? h("p", { class: "empty-text" }, text) : null,
      actions.length ? h("div", { class: "empty-actions" }, actions) : null,
    );
  }

  function createErrorState({ title = "Не удалось загрузить данные", text = "", retryLabel = "Повторить", onRetry = null } = {}) {
    return h(
      "div",
      { class: "empty-state" },
      h("div", { class: "empty-icon", "aria-hidden": "true" }, icon("alert", 28)),
      h("h3", { class: "empty-title" }, title),
      text ? h("p", { class: "empty-text" }, text) : null,
      typeof onRetry === "function"
        ? h(
            "div",
            { class: "empty-actions" },
            h("button", { type: "button", class: "btn btn-secondary", onClick: onRetry }, icon("refresh", 16), retryLabel),
          )
        : null,
    );
  }

  /* ------------------------------------------------------------------ *
   * Item cards & view tracking
   * ------------------------------------------------------------------ */
  function buildMediaPlaceholder(showHint) {
    const hint = state.settings.item_photo_hint_text || "";
    return h(
      "div",
      { class: "media-placeholder", "aria-hidden": "true" },
      icon("image", 24),
      showHint && hint ? h("span", { class: "media-hint" }, hint) : null,
    );
  }

  function createItemRow(item, options = {}) {
    const s = state.settings;
    const category = options.category || byId(item.category_id) || null;
    const itemId = Number(item.id);
    const tagsEnabled = Boolean(s.show_tags_enabled);
    const showViewed =
      options.showViewed ?? Boolean(s.show_progress_enabled && (!category || category.show_progress !== false));
    const viewed = isViewed(itemId);
    const favorite = isFavorite(itemId);
    const imageUrl = resolveAssetUrl(item.image_url);
    const linkUrl = safeLinkUrl(item.post_url);
    const title = String(item.title || "");
    const description = String(item.description || "");
    const descText = description || s.item_description_empty_text || "Без описания";
    const tags = tagsEnabled && Array.isArray(item.tags) ? item.tags.filter((tag) => String(tag || "").trim()) : [];

    const row = h("div", {
      class: `item-public-row${showViewed && viewed ? " is-viewed" : ""}`,
      dataset: { itemId: String(itemId), showViewed: showViewed ? "1" : "0" },
    });

    if (options.showCategory && (category?.title || item.category_title)) {
      const catTitle = category?.title || item.category_title;
      const catId = category?.id ?? item.category_id;
      row.appendChild(
        h(
          "div",
          { class: "item-context-row" },
          h(
            "button",
            {
              type: "button",
              class: "chip",
              dataset: { action: "open-category", categoryId: String(catId) },
              "aria-label": `Открыть категорию ${catTitle}`,
            },
            icon("folder", 14),
            h("span", { class: "chip-label" }, catTitle),
          ),
        ),
      );
    }

    const media = h(
      "div",
      { class: `item-media${imageUrl ? " has-image" : ""}` },
      buildMediaPlaceholder(canManage()),
      imageUrl
        ? h("img", {
            class: "item-img",
            src: imageUrl,
            alt: "",
            loading: "lazy",
            decoding: "async",
            onError: (event) => {
              const img = event.currentTarget;
              const parent = img.parentElement;
              img.remove();
              parent?.classList.remove("has-image");
            },
          })
        : null,
    );

    const meta = h("div", { class: "item-meta" });
    if (showViewed) {
      meta.appendChild(
        h(
          "span",
          { class: `badge badge-viewed${viewed ? "" : " hidden"}`, dataset: { viewedBadge: "1" } },
          icon("check", 12),
          "Просмотрено",
        ),
      );
    }

    const body = h(
      "div",
      { class: "item-body" },
      meta,
      h("h3", { class: "item-title" }, title || "Без названия"),
      h("p", { class: `item-desc${description ? "" : " is-placeholder"}` }, descText),
      tags.length ? h("div", { class: "item-tags" }, tags.map((tag) => h("span", { class: "item-tag" }, `#${tag}`))) : null,
      h("span", { class: "item-open" }, "Открыть пост", icon("arrowUpRight", 13)),
    );

    const openHandler = (event) => {
      if (state.justDragged) {
        event.preventDefault();
        return;
      }
      if (!linkUrl && event.type === "keydown") event.preventDefault();
      recordItemOpen(item, category);
      if (!linkUrl) {
        if (event.type === "click") event.preventDefault();
        showToast("У этой записи некорректная ссылка на пост.", "error");
      }
    };

    let card;
    const cardAriaLabel = `${title || "Пункт"} — открыть пост`;
    if (linkUrl) {
      card = h(
        "a",
        {
          class: "item-card",
          href: linkUrl,
          target: "_blank",
          rel: "noopener noreferrer",
          dataset: { itemLink: String(itemId) },
          "aria-label": cardAriaLabel,
          onClick: openHandler,
        },
        media,
        body,
      );
    } else {
      card = h(
        "div",
        {
          class: "item-card",
          role: "button",
          tabindex: "0",
          dataset: { itemLink: String(itemId) },
          "aria-label": cardAriaLabel,
          onClick: openHandler,
          onKeydown: (event) => {
            if (event.target !== card) return;
            if (event.key !== "Enter" && event.key !== " ") return;
            openHandler(event);
          },
        },
        media,
        body,
      );
    }

    const star = h(
      "button",
      {
        type: "button",
        class: `star-btn${favorite ? " is-active" : ""}`,
        dataset: { action: "toggle-favorite", itemId: String(itemId) },
        "aria-pressed": favorite ? "true" : "false",
        "aria-label": favorite ? "Убрать из избранного" : "Добавить в избранное",
        title: s.favorites_button_text || "Избранное",
      },
      icon("star", 20),
    );

    row.appendChild(h("div", { class: "item-card-wrap" }, card, star));
    return row;
  }

  function recordItemOpen(item, category = null) {
    const id = Number(item?.id);
    if (!Number.isFinite(id)) return;
    const wasViewed = isViewed(id);
    if (!wasViewed) {
      setViewed(id, true);
      syncViewedUi(id, category?.id ?? item.category_id);
    }
    logDebug("item-open", { item_id: id, already_viewed: wasViewed });
    // Fire-and-forget: markView is a POST endpoint through the Serverless shim.
    api(`/api/views/${id}`, { method: "POST" })
      .then(() => logDebug("view-marked", { item_id: id }))
      .catch((error) => {
        if (error?.status !== 401) logDebug("view-mark-failed", { item_id: id, error: errorMessage(error) });
      });
  }

  async function toggleFavorite(itemId, triggerBtn = null) {
    const id = Number(itemId);
    if (!Number.isFinite(id) || !state.hasAccess) return;
    const btn = triggerBtn?.closest?.('[data-action="toggle-favorite"]') || triggerBtn;
    if (btn?.dataset?.busy === "1") return;
    const wasFav = isFavorite(id);
    if (btn) {
      btn.dataset.busy = "1";
      btn.disabled = true;
    }
    try {
      if (wasFav) await api(`/api/favorites/${id}`, { method: "DELETE" });
      else await api(`/api/favorites/${id}`, { method: "POST" });
      setFavorite(id, !wasFav);
      syncFavoriteUi(id);
      updateFavoriteCounters();
      if (state.route?.name === "favorites") renderFavorites();
      logDebug("favorite-toggle", { item_id: id, favorited: !wasFav });
      showToast(wasFav ? "Убрано из избранного" : "Добавлено в избранное", "success", { duration: 1800 });
    } catch (error) {
      if (!state.sessionExpired) {
        logDebug("favorite-toggle-error", { item_id: id, error: errorMessage(error) });
        showToast(`Не удалось обновить избранное: ${errorMessage(error)}`, "error");
      }
    } finally {
      if (btn && btn.isConnected) {
        btn.dataset.busy = "";
        btn.disabled = false;
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * Catalog, tag filters, search
   * ------------------------------------------------------------------ */
  function createCatalogEmptyState() {
    const s = state.settings;
    if (canManage()) {
      return createEmptyState({
        iconName: "folder",
        title: "Категорий пока нет",
        text: "Создайте первую категорию — она сразу появится в каталоге. Можно добавить обложку, баннер, описание и выбрать вид карточки.",
        actionLabel: s.create_category_button_text || "Добавить категорию",
        onAction: () => {
          void goToAddCategory();
        },
      });
    }
    return createEmptyState({
      iconName: "sparkles",
      title: "Каталог пока пуст",
      text: "Здесь появятся подборки полезных постов. Загляните чуть позже.",
    });
  }

  function renderCatalogTagFilters() {
    const s = state.settings;
    el.tagFilters.replaceChildren();
    if (!s.show_tags_enabled || !state.categories.length) {
      el.tagFilters.classList.add("hidden");
      return;
    }
    const tags = collectAllTags(state.categories);
    if (!tags.length) {
      el.tagFilters.classList.add("hidden");
      return;
    }
    el.tagFilters.classList.remove("hidden");
    const totalItems = state.categories.reduce((sum, cat) => sum + (cat.items || []).length, 0);
    const chipList = h("div", { class: "tag-chip-list" });
    const allActive = !state.selectedTag;
    chipList.appendChild(
      h(
        "button",
        {
          type: "button",
          class: `tag-chip${allActive ? " is-active" : ""}`,
          dataset: { action: "set-catalog-tag", tagKey: "" },
          "aria-pressed": allActive ? "true" : "false",
        },
        s.tag_all_text || "Все",
        h("span", { class: "tag-chip-count" }, String(totalItems)),
      ),
    );
    tags.forEach((tag) => {
      const count = state.categories.reduce(
        (sum, cat) =>
          sum + (cat.items || []).filter((item) => (item.tags || []).some((t) => normalizeTag(t) === tag.key)).length,
        0,
      );
      const active = state.selectedTag === tag.key;
      chipList.appendChild(
        h(
          "button",
          {
            type: "button",
            class: `tag-chip${active ? " is-active" : ""}`,
            dataset: { action: "set-catalog-tag", tagKey: tag.key },
            "aria-pressed": active ? "true" : "false",
          },
          `#${tag.label}`,
          h("span", { class: "tag-chip-count" }, String(count)),
        ),
      );
    });
    el.tagFilters.appendChild(
      h("div", { class: "tag-filter-label" }, icon("tag", 14), s.tag_filters_title || "Подборки по тегам"),
    );
    el.tagFilters.appendChild(chipList);
  }

  function buildCategoryCard(category, filteredItems) {
    const s = state.settings;
    const style = category.card_style === "tile" ? "tile" : "wide";
    const coverUrl = resolveAssetUrl(category.background_image);
    const progressEnabled = Boolean(s.show_progress_enabled && category.show_progress !== false);
    const progress = getCategoryProgress(category);
    const count = Array.isArray(filteredItems) ? filteredItems.length : (category.items || []).length;
    const countLabel = s.item_count_label || "Пунктов";
    const card = h("article", {
      class: `category-card ${style}${coverUrl ? " has-cover" : ""}`,
      role: "button",
      tabindex: "0",
      dataset: { categoryId: String(category.id), action: "open-category" },
      "aria-label": `${category.title || "Категория"}: ${countLabel}: ${count}. Открыть категорию`,
    });
    if (coverUrl) {
      card.appendChild(
        h("img", {
          class: "cat-cover",
          src: coverUrl,
          alt: "",
          loading: "lazy",
          decoding: "async",
          onError: (event) => {
            const img = event.currentTarget;
            const parent = img.closest(".category-card");
            img.remove();
            parent?.classList.remove("has-cover");
          },
        }),
      );
    }
    card.appendChild(
      h("div", { class: "cat-cover-fallback", "aria-hidden": "true" }, h("span", { class: "cat-initial" }, initialsOf(category.title))),
    );
    card.appendChild(h("div", { class: "cat-scrim", "aria-hidden": "true" }));
    if (canManage()) {
      card.appendChild(
        h(
          "div",
          { class: "cat-tools" },
          h(
            "button",
            {
              type: "button",
              class: "cat-tool-btn cat-drag-handle is-drag",
              dataset: { action: "drag-handle" },
              "aria-label": `Перетащить категорию ${category.title || ""}`,
              title: "Перетащить",
            },
            icon("grip", 18),
          ),
          h(
            "button",
            {
              type: "button",
              class: "cat-tool-btn",
              dataset: { action: "edit-category", categoryId: String(category.id) },
              "aria-label": `Редактировать категорию ${category.title || ""}`,
              title: "Редактировать",
            },
            icon("edit", 17),
          ),
        ),
      );
    }
    const content = h("div", { class: "cat-content" });
    if (canManage() && !coverUrl && s.category_card_photo_hint_text) {
      content.appendChild(h("p", { class: "cat-photo-hint" }, s.category_card_photo_hint_text));
    }
    content.appendChild(h("h3", { class: "cat-title" }, category.title || "Без названия"));
    if (style === "wide" && category.description) {
      content.appendChild(h("p", { class: "cat-desc" }, category.description));
    }
    const foot = h("div", { class: "cat-foot" }, h("span", { class: "cat-count" }, `${countLabel}: ${count}`));
    if (progressEnabled) {
      foot.appendChild(
        h(
          "div",
          { class: "cat-progress-wrap" },
          h(
            "div",
            { class: "progress-meta" },
            applyTemplate(s.progress_card_meta_text, {
              viewed: progress.viewed,
              total: progress.total,
              percent: progress.percent,
              label: s.progress_label_text,
            }),
          ),
          h(
            "div",
            {
              class: "progress-track",
              role: "progressbar",
              "aria-valuemin": "0",
              "aria-valuemax": "100",
              "aria-valuenow": String(progress.percent),
              "aria-label": `${s.progress_label_text || "Прогресс"}: ${progress.percent}%`,
            },
            h("div", { class: "progress-bar", style: { width: `${progress.percent}%` } }),
          ),
        ),
      );
    }
    content.appendChild(foot);
    card.appendChild(content);
    card.addEventListener("keydown", (event) => {
      if (event.target !== card) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      void openCategoryGuarded(category.id);
    });
    return card;
  }

  function buildSearchCategoryButton(category) {
    const coverUrl = resolveAssetUrl(category.background_image || category.banner_image);
    const thumb = h("span", { class: "search-cat-thumb", "aria-hidden": "true" }, initialsOf(category.title));
    if (coverUrl) {
      thumb.appendChild(
        h("img", {
          src: coverUrl,
          alt: "",
          loading: "lazy",
          decoding: "async",
          onError: (event) => event.currentTarget.remove(),
        }),
      );
    }
    return h(
      "button",
      {
        type: "button",
        class: "search-cat",
        dataset: { action: "open-category", categoryId: String(category.id) },
        "aria-label": `Открыть категорию ${category.title || ""}`,
      },
      thumb,
      h("span", { class: "search-cat-name" }, category.title || "Без названия"),
      h("span", { class: "search-cat-count" }, String((category.items || []).length)),
    );
  }

  function renderSearchResults() {
    const s = state.settings;
    const query = state.searchQuery.trim();
    const tokens = query.toLocaleLowerCase("ru").split(/\s+/).filter(Boolean);
    const matches = (haystack) => {
      const text = String(haystack || "").toLocaleLowerCase("ru");
      return tokens.every((token) => text.includes(token));
    };
    const flat = getFlatItems();
    const catMap = new Map(state.categories.map((cat) => [Number(cat.id), cat]));
    const matchedCategories = state.categories.filter((cat) => matches([cat.title, cat.description].join(" ")));
    const matchedItems = flat.filter((item) => {
      const categoryTitle = item.category_title || catMap.get(Number(item.category_id))?.title || "";
      return matches([item.title, item.description, (item.tags || []).join(" "), categoryTitle].join(" "));
    });

    el.searchResults.replaceChildren();
    el.searchResults.appendChild(
      h(
        "div",
        { class: "search-count" },
        `Найдено: ${matchedItems.length} ${pluralRu(matchedItems.length, "пункт", "пункта", "пунктов")} · ${matchedCategories.length} ${pluralRu(matchedCategories.length, "категория", "категории", "категорий")}`,
      ),
    );
    if (!matchedCategories.length && !matchedItems.length) {
      el.searchResults.appendChild(
        createEmptyState({
          iconName: "search",
          title: "Ничего не найдено",
          text: `По запросу «${query}» ничего не нашлось. Попробуйте изменить запрос или очистите поиск.`,
          actionLabel: "Очистить поиск",
          onAction: () => clearSearch(true),
        }),
      );
      return;
    }
    if (matchedCategories.length) {
      const catList = h("div", { class: "search-cats" });
      matchedCategories.forEach((cat) => catList.appendChild(buildSearchCategoryButton(cat)));
      el.searchResults.appendChild(
        h(
          "section",
          { class: "search-block", "aria-label": "Найденные категории" },
          h(
            "div",
            { class: "search-block-head" },
            h("h2", { class: "search-block-title" }, icon("folder", 16), "Категории"),
            h("span", { class: "search-count" }, String(matchedCategories.length)),
          ),
          catList,
        ),
      );
    }
    if (matchedItems.length) {
      const grid = h("div", { class: "item-grid" });
      matchedItems.forEach((item) => {
        const category =
          catMap.get(Number(item.category_id)) ||
          (item.category_id ? { id: item.category_id, title: item.category_title, show_progress: true } : null);
        grid.appendChild(
          createItemRow(item, {
            category,
            showCategory: Boolean(category?.title || item.category_title),
            showViewed: Boolean(s.show_progress_enabled && (!category || category.show_progress !== false)),
          }),
        );
      });
      el.searchResults.appendChild(
        h(
          "section",
          { class: "search-block", "aria-label": "Найденные пункты" },
          h(
            "div",
            { class: "search-block-head" },
            h("h2", { class: "search-block-title" }, icon("bookmark", 16), "Пункты"),
            h("span", { class: "search-count" }, String(matchedItems.length)),
          ),
          grid,
        ),
      );
    }
  }

  function renderCatalog() {
    const s = state.settings;
    el.categoriesTitle.textContent = s.categories_title || "Категории";
    const query = state.searchQuery.trim();
    if (document.activeElement !== el.searchInput) el.searchInput.value = state.searchQuery;
    el.searchClear.classList.toggle("hidden", !state.searchQuery);
    const totalItems = state.categories.reduce((sum, cat) => sum + (cat.items || []).length, 0);
    el.catalogSubtitle.textContent = query
      ? "Поиск по названиям, описаниям, тегам и категориям"
      : `Категорий: ${state.categories.length} · Пунктов: ${totalItems}`;
    el.catalogAdminBar.classList.toggle("hidden", !(canManage() && !query && state.categories.length > 0));
    if (canManage() && !query) {
      const tagActive = Boolean(s.show_tags_enabled && state.selectedTag);
      el.catalogAdminHint.textContent = tagActive
        ? "Сбросьте фильтр по тегу, чтобы менять порядок категорий."
        : "Перетаскивайте карточки, чтобы менять порядок категорий.";
    }
    el.catalogEmpty.replaceChildren();
    el.catalogEmpty.classList.add("hidden");
    if (query) {
      el.tagFilters.classList.add("hidden");
      el.tagFilters.replaceChildren();
      el.categories.classList.add("hidden");
      el.categories.replaceChildren();
      el.searchResults.classList.remove("hidden");
      renderSearchResults();
      refreshCategorySortable();
      return;
    }
    el.searchResults.classList.add("hidden");
    el.searchResults.replaceChildren();
    el.categories.classList.remove("hidden");
    renderCatalogTagFilters();
    const tagsEnabled = Boolean(s.show_tags_enabled);
    if (!tagsEnabled) state.selectedTag = null;
    const activeTag = tagsEnabled ? state.selectedTag : null;
    const visible = [];
    state.categories.forEach((cat) => {
      const filteredItems = activeTag
        ? (cat.items || []).filter((item) => (item.tags || []).some((tag) => normalizeTag(tag) === activeTag))
        : (cat.items || []).slice();
      if (activeTag && !filteredItems.length) return;
      visible.push({ cat, filteredItems });
    });
    el.categories.replaceChildren();
    if (!state.categories.length) {
      el.categories.classList.add("hidden");
      el.catalogEmpty.replaceChildren(createCatalogEmptyState());
      el.catalogEmpty.classList.remove("hidden");
    } else if (!visible.length) {
      el.categories.classList.add("hidden");
      el.catalogEmpty.replaceChildren(
        createEmptyState({
          iconName: "tag",
          title: "По этому тегу пока пусто",
          text: s.no_items_filtered_text || "Пока нет пунктов по выбранному тегу",
          actionLabel: "Сбросить фильтр",
          onAction: () => handleClearCatalogTag(),
        }),
      );
      el.catalogEmpty.classList.remove("hidden");
    } else {
      visible.forEach(({ cat, filteredItems }) => el.categories.appendChild(buildCategoryCard(cat, filteredItems)));
    }
    refreshCategorySortable();
  }

  function handleSearchInput() {
    state.searchQuery = el.searchInput.value;
    el.searchClear.classList.toggle("hidden", !state.searchQuery);
    if (state.route?.name === "catalog") renderCatalog();
  }

  function clearSearch(focus = true) {
    state.searchQuery = "";
    el.searchInput.value = "";
    el.searchClear.classList.add("hidden");
    if (state.route?.name === "catalog") renderCatalog();
    if (focus) window.requestAnimationFrame(() => el.searchInput.focus({ preventScroll: true }));
    logDebug("search-cleared");
  }

  async function focusGlobalSearch() {
    if (state.sessionExpired || !state.hasAccess) return;
    if (state.route?.name !== "catalog") {
      const ok = await navigateGuarded("#/catalog");
      if (!ok) return;
    }
    scrollToTop(0);
    window.requestAnimationFrame(() => {
      el.searchInput.focus({ preventScroll: true });
      el.searchInput.select?.();
    });
  }

  function handleSetCatalogTag(button) {
    const key = button?.dataset?.tagKey || null;
    const next = key || null;
    if ((state.selectedTag || null) === next) return;
    state.selectedTag = next;
    renderCatalog();
    logDebug("catalog-tag-filter", { tag: next || "all" });
  }

  function handleClearCatalogTag() {
    state.selectedTag = null;
    renderCatalog();
    logDebug("catalog-tag-filter", { tag: "all" });
  }

  /* ------------------------------------------------------------------ *
   * Favorites view
   * ------------------------------------------------------------------ */
  async function refreshFavorites() {
    if (!state.hasAccess || state.sessionExpired) return;
    try {
      const data = await api("/api/favorites");
      const next = normalizeIds(data?.item_ids);
      const prev = state.favoriteItemIds;
      const changed = next.length !== prev.length || next.some((id, index) => id !== prev[index]);
      if (changed) {
        state.favoriteItemIds = next;
        updateFavoriteCounters();
        if (state.route?.name === "favorites") renderFavorites();
      }
    } catch (error) {
      if (!state.sessionExpired) logDebug("favorites-refresh-error", { error: errorMessage(error) });
    }
  }

  function renderFavorites() {
    const s = state.settings;
    el.favoritesTitle.textContent = s.favorites_title_text || "Избранные пункты";
    el.favoritesBackLabel.textContent = backLabelText(s.favorites_back_text, "Назад");
    const flat = getFlatItems();
    const map = new Map(flat.map((item) => [Number(item.id), item]));
    const favoriteItems = state.favoriteItemIds.map((id) => map.get(Number(id))).filter(Boolean);
    el.favoritesSubtitle.textContent = favoriteItems.length
      ? `${favoriteItems.length} ${pluralRu(favoriteItems.length, "пункт", "пункта", "пунктов")} в подборке`
      : "";
    el.favoritesList.replaceChildren();
    el.favoritesEmpty.replaceChildren();
    if (!favoriteItems.length) {
      el.favoritesList.classList.add("hidden");
      el.favoritesEmpty.classList.remove("hidden");
      el.favoritesEmpty.appendChild(
        createEmptyState({
          iconName: "star",
          title: "В избранном пока пусто",
          text: s.favorites_empty_text || "Вы еще не добавили пункты в избранное.",
          actionLabel: "Перейти в каталог",
          onAction: () => {
            void navigateGuarded("#/catalog");
          },
        }),
      );
      updateNavActive();
      return;
    }
    el.favoritesEmpty.classList.add("hidden");
    el.favoritesList.classList.remove("hidden");
    favoriteItems.forEach((item) => {
      const category =
        byId(item.category_id) ||
        (item.category_id ? { id: item.category_id, title: item.category_title, show_progress: true } : null);
      el.favoritesList.appendChild(
        createItemRow(item, {
          category,
          showCategory: Boolean(category?.title || item.category_title),
          showViewed: Boolean(s.show_progress_enabled && (!category || category.show_progress !== false)),
        }),
      );
    });
    updateNavActive();
  }

  /* ------------------------------------------------------------------ *
   * Drag & drop reorder (SortableJS, self-hosted)
   * ------------------------------------------------------------------ */
  function resetSortables() {
    if (state.categorySortable) {
      state.categorySortable.destroy();
      state.categorySortable = null;
    }
    if (state.adminCategorySortable) {
      state.adminCategorySortable.destroy();
      state.adminCategorySortable = null;
    }
    if (state.itemSortable) {
      state.itemSortable.destroy();
      state.itemSortable = null;
    }
  }

  const SORTABLE_OPTIONS = {
    animation: 170,
    // Touch: long-press (160 ms) starts a drag, so a normal swipe still
    // scrolls the page and a normal tap still opens the card. Mouse drags
    // start immediately after a small movement threshold.
    delay: 160,
    delayOnTouchOnly: true,
    forceFallback: true,
    fallbackOnBody: true,
    fallbackTolerance: 5,
    touchStartThreshold: 4,
    // Auto-scroll when dragging near the viewport edge.
    scroll: true,
    scrollSensitivity: 90,
    scrollSpeed: 14,
    bubbleScroll: true,
    ghostClass: "sortable-ghost",
    chosenClass: "sortable-chosen",
    dragClass: "sortable-drag",
  };

  function reorderCategoriesInState(ids) {
    const order = new Map((ids || []).map((id, index) => [Number(id), index]));
    state.categories = state.categories
      .slice()
      .sort((a, b) => (order.get(Number(a.id)) ?? 9999) - (order.get(Number(b.id)) ?? 9999));
  }

  async function persistCategoryOrder(container, source = "catalog") {
    state.justDragged = true;
    window.setTimeout(() => {
      state.justDragged = false;
    }, 250);
    // Only the cards/rows themselves carry the order. Category cards also
    // contain action buttons with data-category-id (and admin rows carry
    // several), so a bare [data-category-id] query would send duplicate ids.
    const selector =
      source === "admin" ? ".admin-cat-row[data-category-id]" : ".category-card[data-category-id]";
    const ids = Array.from(
      new Set(
        Array.from(container.querySelectorAll(selector))
          .map((node) => Number(node.dataset.categoryId))
          .filter(Number.isFinite),
      ),
    );
    if (ids.length < 2) return;
    try {
      await api("/api/reorder/categories", {
        method: "PUT",
        body: JSON.stringify({ category_ids: ids }),
      });
      reorderCategoriesInState(ids);
      logDebug("categories-reordered", { ids, source });
      showToast("Порядок категорий сохранён", "success", { duration: 1800 });
    } catch (error) {
      if (state.sessionExpired) return;
      logDebug("categories-reorder-error", { error: errorMessage(error) });
      showToast(`Не удалось сохранить порядок категорий: ${errorMessage(error)}`, "error");
      try {
        await loadNavigation();
      } catch {
        // keep the current view; the error toast already explains the failure
      }
    }
  }

  function refreshCategorySortable() {
    if (state.categorySortable) {
      state.categorySortable.destroy();
      state.categorySortable = null;
    }
    const sortable = window.Sortable;
    const canSort =
      canManage() &&
      state.route?.name === "catalog" &&
      !state.searchQuery.trim() &&
      !(state.settings.show_tags_enabled && state.selectedTag) &&
      state.categories.length > 1 &&
      typeof sortable === "function";
    if (!canSort) return;
    state.categorySortable = new sortable(el.categories, {
      ...SORTABLE_OPTIONS,
      draggable: ".category-card",
      // Grab the card anywhere (cover, title, grip) and it follows the
      // pointer; the edit button stays a normal clickable button.
      filter: "button:not(.cat-drag-handle), a, input, textarea, select",
      preventOnFilter: false,
      onStart: () => {
        state.justDragged = false;
      },
      onEnd: async () => {
        await persistCategoryOrder(el.categories, "catalog");
      },
    });
  }

  async function persistItemOrder(categoryId) {
    const id = Number(categoryId);
    const category = byId(id);
    const list = el.categoryPage.querySelector(".item-list[data-public-item-list]");
    if (!category || !list) return;
    const ids = Array.from(list.querySelectorAll(".item-public-row[data-item-id]"))
      .map((node) => Number(node.dataset.itemId))
      .filter(Number.isFinite);
    if (!ids.length) return;
    try {
      await api("/api/reorder/items", {
        method: "PUT",
        body: JSON.stringify({ category_id: id, item_ids: ids }),
      });
      const map = new Map((category.items || []).map((item) => [Number(item.id), item]));
      const next = ids.map((itemId) => map.get(itemId)).filter(Boolean);
      if (next.length === (category.items || []).length) category.items = next;
      logDebug("items-reordered", { category_id: id, count: ids.length });
      showToast("Порядок пунктов сохранён", "success", { duration: 1800 });
    } catch (error) {
      if (state.sessionExpired) return;
      logDebug("items-reorder-error", { category_id: id, error: errorMessage(error) });
      showToast(`Не удалось сохранить порядок пунктов: ${errorMessage(error)}`, "error");
      try {
        await loadNavigation();
      } catch {
        // keep the current view
      }
    }
  }

  function refreshItemSortable(categoryId) {
    if (state.itemSortable) {
      state.itemSortable.destroy();
      state.itemSortable = null;
    }
    const list = el.categoryPage.querySelector(".item-list[data-public-item-list]");
    const category = byId(categoryId);
    const sortable = window.Sortable;
    const canSort =
      canManage() &&
      typeof sortable === "function" &&
      Boolean(list) &&
      Boolean(category) &&
      (category.items || []).length > 1 &&
      !state.categoryTag;
    if (!canSort) return;
    state.itemSortable = new sortable(list, {
      ...SORTABLE_OPTIONS,
      handle: ".item-drag-handle",
      draggable: ".item-public-row",
      onStart: () => {
        state.justDragged = false;
      },
      onEnd: async () => {
        state.justDragged = true;
        window.setTimeout(() => {
          state.justDragged = false;
        }, 250);
        await persistItemOrder(categoryId);
      },
    });
  }

  /* ------------------------------------------------------------------ *
   * Editor state helpers (shared by guards & delegated handlers)
   * ------------------------------------------------------------------ */
  function fillItemEditorValues(editor, item) {
    if (!editor || !item) return;
    const set = (selector, value) => {
      const input = editor.querySelector(selector);
      if (input) input.value = value ?? "";
    };
    set("[data-item-title]", item.title || "");
    set("[data-item-url]", item.post_url || "");
    set("[data-item-image]", item.image_url || "");
    set("[data-item-description]", item.description || "");
    const tagsInput = editor.querySelector("[data-item-tags]");
    if (tagsInput) tagsInput.value = (item.tags || []).join(", ");
    const err = editor.querySelector("[data-item-error]");
    if (err) {
      err.textContent = "";
      err.classList.add("hidden");
    }
  }

  function readItemEditorValues(editor) {
    if (!editor) return { title: "", post_url: "", image_url: "", description: "", tags: "" };
    const get = (selector) => editor.querySelector(selector)?.value ?? "";
    return {
      title: get("[data-item-title]"),
      post_url: get("[data-item-url]"),
      image_url: get("[data-item-image]"),
      description: get("[data-item-description]"),
      tags: get("[data-item-tags]"),
    };
  }

  function isItemEditorDirty(editor) {
    if (!editor || editor.classList.contains("hidden")) return false;
    const snapshot = editor.dataset.openSnapshot || "";
    if (!snapshot) return false;
    return JSON.stringify(readItemEditorValues(editor)) !== snapshot;
  }

  function readCategoryEditorValues() {
    const get = (id) => document.getElementById(id)?.value ?? "";
    return {
      title: get("edit-cat-title"),
      description: get("edit-cat-description"),
      style: get("edit-cat-style") || "wide",
      show_progress: Boolean(document.getElementById("edit-cat-show-progress")?.checked),
      background_image: get("edit-cat-bg"),
      banner_image: get("edit-cat-banner"),
    };
  }

  function isCategoryEditorDirty() {
    const editor = document.getElementById("cat-editor");
    if (!editor || editor.classList.contains("hidden")) return false;
    const snapshot = editor.dataset.openSnapshot || "";
    if (!snapshot) return false;
    return JSON.stringify(readCategoryEditorValues()) !== snapshot;
  }

  function getAddItemForm() {
    return document.getElementById("add-item-form");
  }

  function readAddItemFormValues() {
    const get = (id) => document.getElementById(id)?.value ?? "";
    return {
      title: get("new-item-title"),
      post_url: get("new-item-url"),
      image_url: get("new-item-image"),
      description: get("new-item-description"),
      tags: get("new-item-tags"),
    };
  }

  function isAddItemFormDirty() {
    const form = getAddItemForm();
    if (!form || form.classList.contains("hidden")) return false;
    const snapshot = form.dataset.openSnapshot || "";
    if (!snapshot) return false;
    return JSON.stringify(readAddItemFormValues()) !== snapshot;
  }

  function hasDirtyCategoryPageChanges() {
    if (isCategoryEditorDirty()) return true;
    if (isAddItemFormDirty()) return true;
    return Array.from(document.querySelectorAll("[data-item-editor]")).some((editor) => isItemEditorDirty(editor));
  }

  async function confirmDiscardOtherEdits(message, exceptEl = null) {
    const dirty = [];
    const catEditor = document.getElementById("cat-editor");
    if (catEditor && catEditor !== exceptEl && !catEditor.classList.contains("hidden") && isCategoryEditorDirty()) {
      dirty.push("category");
    }
    const addForm = getAddItemForm();
    if (addForm && addForm !== exceptEl && !addForm.classList.contains("hidden") && isAddItemFormDirty()) {
      dirty.push("add-item");
    }
    document.querySelectorAll("[data-item-editor]").forEach((editor) => {
      if (editor === exceptEl || editor === catEditor) return;
      if (!editor.classList.contains("hidden") && isItemEditorDirty(editor)) dirty.push("item");
    });
    if (!dirty.length) return true;
    return confirmDialog({
      title: "Есть несохранённые изменения",
      message,
      confirmText: "Продолжить",
      cancelText: "Остаться",
      danger: true,
    });
  }

  /* ------------------------------------------------------------------ *
   * Item validation
   * ------------------------------------------------------------------ */
  function validateItemDraft(values, tagsEnabled, existingTags = []) {
    const title = String(values.title || "").trim();
    if (!title) return { error: "Укажите название пункта.", field: "title" };
    if (title.length > 200) return { error: "Название пункта слишком длинное (максимум 200 символов).", field: "title" };
    const postError = validatePostUrlField(values.post_url);
    if (postError) return { error: postError, field: "url" };
    const imageError = validateAssetUrlField(values.image_url, "Изображение пункта");
    if (imageError) return { error: imageError, field: "image" };
    const description = String(values.description || "").trim();
    if (description.length > MAX_DESC_LEN) {
      return { error: `Описание слишком длинное (максимум ${MAX_DESC_LEN} символов).`, field: "description" };
    }
    let tags = Array.isArray(existingTags) ? existingTags.slice() : [];
    if (tagsEnabled) {
      const checked = validateTagsValue(values.tags);
      if (checked.error) return { error: checked.error, field: "tags" };
      tags = checked.tags;
    }
    return {
      payload: {
        title,
        post_url: String(values.post_url || "").trim(),
        image_url: normalizeAssetUrlForSubmit(values.image_url),
        description,
        tags,
      },
    };
  }

  /* ------------------------------------------------------------------ *
   * Category page
   * ------------------------------------------------------------------ */
  function renderCategoryPageById(categoryId) {
    const category = byId(categoryId);
    if (!category) {
      renderCategoryNotFound();
      return;
    }
    renderCategoryPage(category);
  }

  function renderCategoryNotFound() {
    const s = state.settings;
    if (state.itemSortable) {
      state.itemSortable.destroy();
      state.itemSortable = null;
    }
    el.backToCategoriesLabel.textContent = backLabelText(s.back_to_categories_text, "Назад к категориям");
    el.categoryPage.replaceChildren(
      createEmptyState({
        iconName: "folder",
        title: s.category_not_found_text || "Категория не найдена",
        text: "Возможно, категорию удалили или ссылка устарела.",
        actionLabel: "К категориям",
        onAction: () => backToCatalogSafe(),
      }),
    );
    const title = el.categoryPage.querySelector(".empty-title");
    if (title) title.id = "category-title";
  }

  async function deleteItem(item, triggerBtn, category) {
    const ok = await confirmDialog({
      title: "Удалить пункт?",
      message: `Пункт «${item.title || "Без названия"}» будет удалён из категории «${category?.title || ""}» без возможности восстановления.`,
      confirmText: "Удалить пункт",
      cancelText: "Отмена",
      danger: true,
    });
    if (!ok) return;
    await withBusy(triggerBtn, async () => {
      try {
        await api(`/api/items/${item.id}`, { method: "DELETE" });
        logDebug("item-deleted", { item_id: item.id, category_id: category?.id });
        showToast("Пункт удалён", "success");
        await refreshNavigationAfterMutation();
      } catch (error) {
        if (!state.sessionExpired) {
          logDebug("item-delete-error", { item_id: item.id, error: errorMessage(error) });
          showToast(`Не удалось удалить пункт: ${errorMessage(error)}`, "error");
        }
      }
    });
  }

  async function deleteCategory(categoryId, triggerBtn = null) {
    const id = Number(categoryId);
    const category = byId(id);
    if (!category) return;
    const itemCount = (category.items || []).length;
    const ok = await confirmDialog({
      title: "Удалить категорию?",
      message: `Категория «${category.title || "Без названия"}»${itemCount ? ` и ${itemCount} ${pluralRu(itemCount, "пункт", "пункта", "пунктов")}` : ""} будут удалены без возможности восстановления.`,
      confirmText: "Удалить категорию",
      cancelText: "Отмена",
      danger: true,
    });
    if (!ok) return;
    await withBusy(triggerBtn, async () => {
      try {
        await api(`/api/categories/${id}`, { method: "DELETE" });
        logDebug("category-deleted", { category_id: id });
        state.categories = state.categories.filter((cat) => Number(cat.id) !== id);
        const remainingItemIds = new Set();
        state.categories.forEach((cat) => (cat.items || []).forEach((item) => remainingItemIds.add(Number(item.id))));
        state.favoriteItemIds = state.favoriteItemIds.filter((favId) => remainingItemIds.has(Number(favId)));
        if (state.selectedTag && !collectAllTags(state.categories).some((tag) => tag.key === state.selectedTag)) {
          state.selectedTag = null;
        }
        if (state.categoryTag) state.categoryTag = null;
        updateFavoriteCounters();
        showToast("Категория удалена", "success");
        if (state.route?.name === "category" && Number(state.route.categoryId) === id) {
          try {
            await loadNavigation();
          } catch (error) {
            if (!state.sessionExpired) logDebug("post-delete-refresh-error", { error: errorMessage(error) });
          }
          backToCatalogSafe();
        } else {
          await refreshNavigationAfterMutation();
        }
      } catch (error) {
        if (!state.sessionExpired) {
          logDebug("category-delete-error", { category_id: id, error: errorMessage(error) });
          showToast(`Не удалось удалить категорию: ${errorMessage(error)}`, "error");
        }
      }
    });
  }

  async function setCategoryTag(key) {
    if (state.route?.name !== "category") return;
    const category = byId(state.route.categoryId);
    if (!category) return;
    const next = key || null;
    if ((state.categoryTag || null) === next) return;
    if (hasDirtyCategoryPageChanges()) {
      const ok = await confirmDialog({
        title: "Сменить фильтр по тегу?",
        message: "Несохранённые изменения в редакторах будут потеряны.",
        confirmText: "Сменить фильтр",
        cancelText: "Остаться",
        danger: true,
      });
      if (!ok) return;
    }
    state.categoryTag = next;
    renderCategoryPageById(category.id);
    logDebug("category-tag-filter", { tag: next || "all" });
  }

  function renderCategoryPage(category) {
    const s = state.settings;
    if (state.itemSortable) {
      state.itemSortable.destroy();
      state.itemSortable = null;
    }
    const tagsEnabled = Boolean(s.show_tags_enabled);
    const progressEnabled = Boolean(s.show_progress_enabled && category.show_progress !== false);
    const manage = canManage();
    const pendingEdit = state.pendingCategoryEditId === category.id;
    const pendingAdd = state.pendingAddItemCategoryId === category.id;
    if (pendingEdit) state.pendingCategoryEditId = null;
    if (pendingAdd) state.pendingAddItemCategoryId = null;

    const page = el.categoryPage;
    page.replaceChildren();
    el.backToCategoriesLabel.textContent = backLabelText(s.back_to_categories_text, "Назад к категориям");

    /* ---------- Banner hero ---------- */
    const bannerUrl = resolveAssetUrl(category.banner_image);
    page.appendChild(
      h(
        "div",
        { class: `cat-hero${bannerUrl ? " has-banner" : ""}` },
        bannerUrl
          ? h("img", {
              class: "cat-hero-img",
              src: bannerUrl,
              alt: "",
              decoding: "async",
              onError: (event) => {
                const img = event.currentTarget;
                const hero = img.closest(".cat-hero");
                img.remove();
                hero?.classList.remove("has-banner");
              },
            })
          : null,
        h("div", { class: "cat-hero-scrim", "aria-hidden": "true" }),
        h(
          "div",
          { class: "cat-hero-body" },
          h("p", { class: "eyebrow" }, "Категория"),
          h("h1", { class: "cat-hero-title", id: "category-title" }, category.title || "Без названия"),
          h(
            "p",
            { class: `cat-hero-desc${category.description ? "" : " is-placeholder"}` },
            category.description || s.category_description_empty_text || "",
          ),
        ),
      ),
    );
    if (manage && !bannerUrl) {
      page.appendChild(h("p", { class: "admin-hero-hint" }, icon("image", 14), s.category_banner_empty_text || ""));
    }

    /* ---------- Progress card ---------- */
    const progress = getCategoryProgress(category);
    if (progressEnabled) {
      page.appendChild(
        h(
          "section",
          { class: "progress-card", "aria-label": s.progress_page_title_text || "Прогресс" },
          h(
            "div",
            { class: "progress-card-head" },
            h("span", { class: "progress-card-title" }, icon("check", 16), s.progress_page_title_text || "Прогресс чтения"),
            h("span", { class: "progress-percent", id: "category-progress-percent" }, `${progress.percent}%`),
          ),
          h(
            "p",
            { class: "progress-meta", id: "category-progress-meta" },
            applyTemplate(s.progress_page_meta_text, {
              viewed: progress.viewed,
              total: progress.total,
              percent: progress.percent,
              label: s.progress_label_text,
            }),
          ),
          h(
            "div",
            {
              class: "progress-track",
              role: "progressbar",
              "aria-valuemin": "0",
              "aria-valuemax": "100",
              "aria-valuenow": String(progress.percent),
              "aria-label": `${s.progress_page_title_text || "Прогресс"}: ${progress.percent}%`,
            },
            h("div", { class: "progress-bar", id: "category-progress-bar", style: { width: `${progress.percent}%` } }),
          ),
        ),
      );
    }

    /* ---------- Items data & tag filter state ---------- */
    const categoryItems = category.items || [];
    const categoryTags = tagsEnabled ? collectTagsFromItems(categoryItems) : [];
    if (state.categoryTag && !categoryTags.some((tag) => tag.key === state.categoryTag)) state.categoryTag = null;
    const activeCategoryTag = tagsEnabled ? state.categoryTag : null;
    const filteredItems = activeCategoryTag
      ? categoryItems.filter((item) => (item.tags || []).some((tag) => normalizeTag(tag) === activeCategoryTag))
      : categoryItems.slice();

    /* ---------- Local editor helpers ---------- */
    let addItemForm = null;
    let addItemToggle = null;
    let addItemError = null;
    let addItemSaveBtn = null;
    let addItemTitleInput = null;
    let addItemUrlInput = null;
    let addItemImageInput = null;
    let addItemDescInput = null;
    let addItemTagsInput = null;
    let addItemImageFile = null;

    function resetAddItemForm() {
      const form = getAddItemForm();
      if (!form) return;
      const set = (id, value) => {
        const input = document.getElementById(id);
        if (input) input.value = value;
      };
      set("new-item-title", "");
      set("new-item-url", "");
      set("new-item-image", "");
      set("new-item-description", "");
      set("new-item-tags", "");
      const fileInput = document.getElementById("new-item-image-file");
      if (fileInput) fileInput.value = "";
      const err = document.getElementById("add-item-error");
      if (err) {
        err.textContent = "";
        err.classList.add("hidden");
      }
      form.dataset.openSnapshot = JSON.stringify(readAddItemFormValues());
    }

    function setAddItemFormOpen(open, { reset = true, focus = false, scroll = false } = {}) {
      if (!addItemForm) return;
      if (open) {
        if (reset) resetAddItemForm();
        addItemForm.classList.remove("hidden");
        addItemForm.dataset.openSnapshot = JSON.stringify(readAddItemFormValues());
        addItemToggle?.setAttribute("aria-expanded", "true");
        if (addItemToggle) addItemToggle.replaceChildren(icon("x", 16), h("span", {}, "Свернуть форму"));
        if (focus) window.requestAnimationFrame(() => addItemTitleInput?.focus({ preventScroll: true }));
        if (scroll) {
          window.requestAnimationFrame(() => addItemForm.scrollIntoView({ behavior: "smooth", block: "start" }));
        }
      } else {
        if (reset) resetAddItemForm();
        addItemForm.classList.add("hidden");
        addItemForm.dataset.openSnapshot = "";
        addItemToggle?.setAttribute("aria-expanded", "false");
        if (addItemToggle) {
          addItemToggle.replaceChildren(icon("plus", 16), h("span", {}, s.create_item_button_text || "Добавить пункт"));
        }
      }
    }

    function createAddItemSection() {
      addItemToggle = h(
        "button",
        {
          type: "button",
          class: "btn btn-secondary",
          id: "toggle-add-item",
          "aria-expanded": "false",
          "aria-controls": "add-item-form",
        },
        icon("plus", 16),
        h("span", {}, s.create_item_button_text || "Добавить пункт"),
      );
      addItemTitleInput = h("input", {
        class: "input",
        id: "new-item-title",
        type: "text",
        maxlength: "200",
        required: true,
        placeholder: "Например: Кто я такой?",
        autocomplete: "off",
      });
      addItemUrlInput = h("input", {
        class: "input",
        id: "new-item-url",
        type: "url",
        maxlength: "2000",
        required: true,
        placeholder: "https://t.me/channel/123",
        autocomplete: "off",
      });
      addItemImageInput = h("input", {
        class: "input",
        id: "new-item-image",
        type: "url",
        maxlength: "2000",
        placeholder: "https://site.com/item.jpg",
        autocomplete: "off",
      });
      addItemImageFile = h("input", {
        class: "file-input",
        id: "new-item-image-file",
        type: "file",
        accept: IMAGE_ACCEPT,
      });
      addItemDescInput = h("textarea", {
        class: "input textarea",
        id: "new-item-description",
        rows: "3",
        maxlength: "5000",
        placeholder: "Краткое описание пункта",
      });
      addItemTagsInput = tagsEnabled
        ? h("input", {
            class: "input",
            id: "new-item-tags",
            type: "text",
            maxlength: "1100",
            placeholder: "блог, продажи, контент",
            autocomplete: "off",
          })
        : null;
      addItemError = h("p", { class: "form-error hidden", id: "add-item-error", role: "alert" });
      addItemSaveBtn = h(
        "button",
        { type: "submit", class: "btn btn-primary", id: "add-item" },
        icon("plus", 16),
        h("span", {}, s.create_item_button_text || "Добавить пункт"),
      );
      const cancelBtn = h("button", { type: "button", class: "btn btn-ghost", id: "cancel-add-item" }, "Отмена");

      addItemForm = h(
        "form",
        { class: "editor-card hidden", id: "add-item-form", novalidate: true },
        h(
          "div",
          { class: "editor-card-head" },
          h(
            "div",
            {},
            h("h3", { class: "card-title" }, "Новый пункт"),
            h("p", { class: "hint" }, "Пункт появится в категории, поиске и избранном сразу после сохранения."),
          ),
        ),
        h(
          "div",
          { class: "form-stack" },
          h(
            "div",
            { class: "field-grid" },
            h("div", { class: "field" }, h("label", { class: "field-label", for: "new-item-title" }, "Название пункта ", h("span", { class: "req" }, "*")), addItemTitleInput),
            h("div", { class: "field" }, h("label", { class: "field-label", for: "new-item-url" }, "Ссылка на пост ", h("span", { class: "req" }, "*")), addItemUrlInput, h("p", { class: "field-hint" }, "Полная ссылка, например https://t.me/channel/123")),
          ),
          h(
            "div",
            { class: "field" },
            h("label", { class: "field-label", for: "new-item-image" }, "URL изображения пункта (3:4, опционально)"),
            addItemImageInput,
            h(
              "div",
              { class: "upload-row" },
              h("label", { class: "file-btn", for: "new-item-image-file" }, icon("upload", 15), h("span", {}, "Загрузить файл"), addItemImageFile),
              h(
                "button",
                {
                  type: "button",
                  class: "btn btn-ghost btn-sm",
                  dataset: { botUploadTarget: "#new-item-image", botUploadLabel: "изображение пункта" },
                },
                icon("send", 15),
                "Загрузить через бота",
              ),
            ),
            h("p", { class: "field-hint" }, "Изображения: JPG, PNG, WebP или GIF. Большие файлы сжимаются автоматически (до ~0,9 МБ). HEIC/HEIF не поддерживается."),
          ),
          h("div", { class: "field" }, h("label", { class: "field-label", for: "new-item-description" }, "Описание пункта"), addItemDescInput),
          tagsEnabled
            ? h(
                "div",
                { class: "field" },
                h("label", { class: "field-label", for: "new-item-tags" }, "Теги (через запятую)"),
                addItemTagsInput,
                h("p", { class: "field-hint" }, "До 20 тегов, каждый до 50 символов."),
                h("div", { class: "field" }, h("span", { class: "field-label" }, "Быстрый выбор из существующих тегов"), buildTagSuggestionsUi(addItemTagsInput, [])),
              )
            : null,
          addItemError,
          h("div", { class: "form-actions" }, addItemSaveBtn, cancelBtn),
        ),
      );

      addItemToggle.addEventListener("click", async () => {
        if (!addItemForm) return;
        if (addItemForm.classList.contains("hidden")) {
          setAddItemFormOpen(true, { reset: true, focus: true, scroll: true });
          return;
        }
        if (isAddItemFormDirty()) {
          const ok = await confirmDialog({
            title: "Закрыть форму нового пункта?",
            message: "Введённые данные будут потеряны.",
            confirmText: "Закрыть",
            cancelText: "Остаться",
            danger: true,
          });
          if (!ok) return;
        }
        setAddItemFormOpen(false, { reset: true });
      });

      cancelBtn.addEventListener("click", async () => {
        if (isAddItemFormDirty()) {
          const ok = await confirmDialog({
            title: "Отменить создание пункта?",
            message: "Введённые данные будут потеряны.",
            confirmText: "Отменить",
            cancelText: "Остаться",
            danger: true,
          });
          if (!ok) return;
        }
        setAddItemFormOpen(false, { reset: true });
      });

      addItemImageFile.addEventListener("change", async () => {
        const file = addItemImageFile.files?.[0];
        addItemImageFile.value = "";
        if (!file) return;
        clearFormError(addItemError);
        try {
          const uploaded = await uploadImageFile(file);
          await assignUploadedAsset(addItemImageInput, uploaded.url);
          showToast("Изображение загружено", "success", { duration: 1800 });
        } catch (error) {
          if (state.sessionExpired) return;
          showFormError(addItemError, `Не удалось загрузить изображение: ${errorMessage(error)}`);
          showToast(`Не удалось загрузить изображение: ${errorMessage(error)}`, "error");
        }
      });

      addItemForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!canManage()) return;
        clearFormError(addItemError);
        const values = readAddItemFormValues();
        const validation = validateItemDraft(values, tagsEnabled, []);
        if (validation.error) {
          showFormError(addItemError, validation.error);
          focusAddItemField(validation.field);
          addItemError?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          return;
        }
        const otherOk = await confirmDiscardOtherEdits(
          "Добавить пункт? Несохранённые изменения в других редакторах будут потеряны.",
          addItemForm,
        );
        if (!otherOk) return;
        await withBusy(addItemSaveBtn, async () => {
          try {
            await api("/api/items", {
              method: "POST",
              body: JSON.stringify({ category_id: category.id, ...validation.payload }),
            });
            logDebug("item-created", { category_id: category.id });
            setAddItemFormOpen(false, { reset: true });
            showToast("Пункт добавлен", "success");
            await refreshNavigationAfterMutation();
          } catch (error) {
            if (state.sessionExpired) return;
            showFormError(addItemError, `Не удалось добавить пункт: ${errorMessage(error)}`);
            showToast(`Не удалось добавить пункт: ${errorMessage(error)}`, "error");
          }
        });
      });

      return h("div", { class: "add-item-wrap" }, addItemToggle, addItemForm);
    }

    function focusAddItemField(field) {
      const map = {
        title: addItemTitleInput,
        url: addItemUrlInput,
        image: addItemImageInput,
        description: addItemDescInput,
        tags: addItemTagsInput,
      };
      map[field]?.focus?.({ preventScroll: true });
    }

    function createItemAdmin(item) {
      const id = item.id;
      const titleInput = h("input", {
        class: "input",
        id: `item-${id}-title`,
        type: "text",
        maxlength: "200",
        required: true,
        value: item.title || "",
        autocomplete: "off",
        dataset: { itemTitle: "" },
      });
      const urlInput = h("input", {
        class: "input",
        id: `item-${id}-url`,
        type: "url",
        maxlength: "2000",
        required: true,
        value: item.post_url || "",
        placeholder: "https://t.me/channel/123",
        autocomplete: "off",
        dataset: { itemUrl: "" },
      });
      const imageInput = h("input", {
        class: "input",
        id: `item-${id}-image`,
        type: "url",
        maxlength: "2000",
        value: item.image_url || "",
        placeholder: "https://site.com/item.jpg",
        autocomplete: "off",
        dataset: { itemImage: "" },
      });
      const imageFile = h("input", {
        class: "file-input",
        id: `item-${id}-image-file`,
        type: "file",
        accept: IMAGE_ACCEPT,
        dataset: { itemImageFile: String(id) },
      });
      const descInput = h("textarea", {
        class: "input textarea",
        id: `item-${id}-desc`,
        rows: "3",
        maxlength: "5000",
        placeholder: "Краткое описание пункта",
        value: item.description || "",
        dataset: { itemDescription: "" },
      });
      const tagsInput = tagsEnabled
        ? h("input", {
            class: "input",
            id: `item-${id}-tags`,
            type: "text",
            maxlength: "1100",
            value: (item.tags || []).join(", "),
            placeholder: "блог, продажи, контент",
            autocomplete: "off",
            dataset: { itemTags: "" },
          })
        : null;
      const errorEl = h("p", { class: "form-error hidden", role: "alert", dataset: { itemError: "" } });
      const saveBtn = h("button", { type: "submit", class: "btn btn-primary" }, icon("check", 16), "Сохранить");
      const cancelBtn = h("button", { type: "button", class: "btn btn-ghost" }, "Отмена");
      const form = h(
        "form",
        { class: "editor-card item-editor hidden", id: `item-editor-${id}`, dataset: { itemEditor: String(id) }, novalidate: true },
        h(
          "div",
          { class: "editor-card-head" },
          h("div", {}, h("h3", { class: "card-title" }, "Редактирование пункта"), h("p", { class: "hint" }, "Изменения появятся в каталоге после сохранения.")),
        ),
        h(
          "div",
          { class: "form-stack" },
          h(
            "div",
            { class: "field-grid" },
            h("div", { class: "field" }, h("label", { class: "field-label", for: `item-${id}-title` }, "Название пункта ", h("span", { class: "req" }, "*")), titleInput),
            h("div", { class: "field" }, h("label", { class: "field-label", for: `item-${id}-url` }, "Ссылка на пост ", h("span", { class: "req" }, "*")), urlInput),
          ),
          h(
            "div",
            { class: "field" },
            h("label", { class: "field-label", for: `item-${id}-image` }, "URL изображения пункта (3:4)"),
            imageInput,
            h(
              "div",
              { class: "upload-row" },
              h("label", { class: "file-btn", for: `item-${id}-image-file` }, icon("upload", 15), h("span", {}, "Загрузить файл"), imageFile),
              h(
                "button",
                {
                  type: "button",
                  class: "btn btn-ghost btn-sm",
                  dataset: { botUploadTarget: `[data-item-image='${id}']`, botUploadLabel: "изображение пункта" },
                },
                icon("send", 15),
                "Загрузить через бота",
              ),
            ),
            h("p", { class: "field-hint" }, "Изображения: JPG, PNG, WebP или GIF. Большие файлы сжимаются автоматически (до ~0,9 МБ). HEIC/HEIF не поддерживается."),
          ),
          h("div", { class: "field" }, h("label", { class: "field-label", for: `item-${id}-desc` }, "Описание пункта"), descInput),
          tagsEnabled
            ? h(
                "div",
                { class: "field" },
                h("label", { class: "field-label", for: `item-${id}-tags` }, "Теги (через запятую)"),
                tagsInput,
                h("p", { class: "field-hint" }, "До 20 тегов, каждый до 50 символов."),
                h("div", { class: "field" }, h("span", { class: "field-label" }, "Быстрый выбор из существующих тегов"), buildTagSuggestionsUi(tagsInput, item.tags || [])),
              )
            : null,
          errorEl,
          h("div", { class: "form-actions" }, saveBtn, cancelBtn),
        ),
      );

      const editBtn = h(
        "button",
        {
          type: "button",
          class: "btn btn-ghost",
          "aria-expanded": "false",
          "aria-controls": `item-editor-${id}`,
          dataset: { toggleItemEditor: "1" },
        },
        icon("edit", 15),
        h("span", {}, "Редактировать"),
      );
      const delBtn = h("button", { type: "button", class: "btn btn-ghost is-danger" }, icon("trash", 15), h("span", {}, "Удалить"));
      const dragBtn = h(
        "button",
        {
          type: "button",
          class: "icon-btn item-drag-handle",
          dataset: { action: "drag-handle" },
          "aria-label": `Перетащить пункт ${item.title || ""}`,
          title: "Перетащить",
        },
        icon("grip", 17),
      );
      const bar = h("div", { class: "item-admin-bar" }, dragBtn, editBtn, delBtn);

      const setEditorOpen = ({ open, reset = true }) => {
        if (open) {
          if (reset) fillItemEditorValues(form, item);
          form.classList.remove("hidden");
          form.dataset.openSnapshot = JSON.stringify(readItemEditorValues(form));
          editBtn.setAttribute("aria-expanded", "true");
          editBtn.replaceChildren(icon("eye", 15), h("span", {}, "Скрыть редактор"));
        } else {
          if (reset) fillItemEditorValues(form, item);
          form.classList.add("hidden");
          form.dataset.openSnapshot = "";
          editBtn.setAttribute("aria-expanded", "false");
          editBtn.replaceChildren(icon("edit", 15), h("span", {}, "Редактировать"));
        }
      };

      editBtn.addEventListener("click", async () => {
        if (form.classList.contains("hidden")) {
          setEditorOpen({ open: true });
          window.requestAnimationFrame(() => form.scrollIntoView({ behavior: "smooth", block: "nearest" }));
          return;
        }
        if (isItemEditorDirty(form)) {
          const ok = await confirmDialog({
            title: "Закрыть редактор пункта?",
            message: "Несохранённые изменения будут потеряны.",
            confirmText: "Закрыть",
            cancelText: "Остаться",
            danger: true,
          });
          if (!ok) return;
        }
        setEditorOpen({ open: false, reset: true });
      });

      cancelBtn.addEventListener("click", async () => {
        if (isItemEditorDirty(form)) {
          const ok = await confirmDialog({
            title: "Отменить редактирование?",
            message: "Несохранённые изменения пункта будут потеряны.",
            confirmText: "Отменить изменения",
            cancelText: "Остаться",
            danger: true,
          });
          if (!ok) return;
        }
        setEditorOpen({ open: false, reset: true });
      });

      delBtn.addEventListener("click", async () => {
        const otherOk = await confirmDiscardOtherEdits(
          "Удалить пункт? Несохранённые изменения в других редакторах будут потеряны.",
          form,
        );
        if (!otherOk) return;
        await deleteItem(item, delBtn, category);
      });

      imageFile.addEventListener("change", async () => {
        const file = imageFile.files?.[0];
        imageFile.value = "";
        if (!file) return;
        clearFormError(errorEl);
        try {
          const uploaded = await uploadImageFile(file);
          await assignUploadedAsset(imageInput, uploaded.url);
          showToast("Изображение загружено", "success", { duration: 1800 });
        } catch (error) {
          if (state.sessionExpired) return;
          showFormError(errorEl, `Не удалось загрузить изображение: ${errorMessage(error)}`);
          showToast(`Не удалось загрузить изображение: ${errorMessage(error)}`, "error");
        }
      });

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!canManage()) return;
        clearFormError(errorEl);
        const values = readItemEditorValues(form);
        const validation = validateItemDraft(values, tagsEnabled, item.tags || []);
        if (validation.error) {
          showFormError(errorEl, validation.error);
          const focusMap = {
            title: titleInput,
            url: urlInput,
            image: imageInput,
            description: descInput,
            tags: tagsInput,
          };
          focusMap[validation.field]?.focus?.({ preventScroll: true });
          errorEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
          return;
        }
        const otherOk = await confirmDiscardOtherEdits(
          "Сохранить пункт? Несохранённые изменения в других редакторах будут потеряны.",
          form,
        );
        if (!otherOk) return;
        await withBusy(saveBtn, async () => {
          try {
            await api(`/api/items/${item.id}`, { method: "PUT", body: JSON.stringify(validation.payload) });
            logDebug("item-updated", { item_id: item.id, category_id: category.id });
            showToast("Пункт сохранён", "success");
            await refreshNavigationAfterMutation();
          } catch (error) {
            if (state.sessionExpired) return;
            showFormError(errorEl, `Не удалось сохранить пункт: ${errorMessage(error)}`);
            showToast(`Не удалось сохранить пункт: ${errorMessage(error)}`, "error");
          }
        });
      });

      return { bar, form };
    }

    function createCategoryAdmin() {
      const titleInput = h("input", { class: "input", id: "edit-cat-title", type: "text", maxlength: "200", required: true, value: category.title || "", autocomplete: "off" });
      const descInput = h("textarea", { class: "input textarea", id: "edit-cat-description", rows: "3", maxlength: "5000", placeholder: "Кратко опишите категорию", value: category.description || "" });
      const styleSelect = h(
        "select",
        { class: "input select", id: "edit-cat-style" },
        h("option", { value: "wide", selected: category.card_style !== "tile" }, "Широкая (во всю ширину)"),
        h("option", { value: "tile", selected: category.card_style === "tile" }, "Квадрат (2 в ряд)"),
      );
      const progressCheck = h("input", { type: "checkbox", id: "edit-cat-show-progress", checked: category.show_progress !== false });
      const bgInput = h("input", { class: "input", id: "edit-cat-bg", type: "url", maxlength: "2000", value: category.background_image || "", placeholder: "https://site.com/category-bg.jpg", autocomplete: "off" });
      const bgFile = h("input", { class: "file-input", id: "edit-cat-bg-file", type: "file", accept: IMAGE_ACCEPT });
      const bannerInput = h("input", { class: "input", id: "edit-cat-banner", type: "url", maxlength: "2000", value: category.banner_image || "", placeholder: "https://site.com/category-banner.jpg", autocomplete: "off" });
      const bannerFile = h("input", { class: "file-input", id: "edit-cat-banner-file", type: "file", accept: IMAGE_ACCEPT });
      const errorEl = h("p", { class: "form-error hidden", id: "edit-cat-error", role: "alert" });
      const saveBtn = h("button", { type: "submit", class: "btn btn-primary", id: "save-cat-meta" }, icon("check", 16), "Сохранить категорию");
      const cancelBtn = h("button", { type: "button", class: "btn btn-ghost", id: "cancel-cat-editor" }, "Отмена");
      const form = h(
        "form",
        { id: "edit-cat-form", class: "form-stack", novalidate: true },
        h(
          "div",
          { class: "form-stack" },
          h("div", { class: "field" }, h("label", { class: "field-label", for: "edit-cat-title" }, "Название категории ", h("span", { class: "req" }, "*")), titleInput),
          h("div", { class: "field" }, h("label", { class: "field-label", for: "edit-cat-description" }, "Описание категории"), descInput),
          h(
            "div",
            { class: "field-grid" },
            h("div", { class: "field" }, h("label", { class: "field-label", for: "edit-cat-style" }, "Вид карточки"), styleSelect),
            h(
              "label",
              { class: "checkbox-row field-checkbox", for: "edit-cat-show-progress" },
              progressCheck,
              h("span", {}, h("span", { class: "checkbox-title" }, "Показывать прогресс"), h("span", { class: "checkbox-hint" }, "Прогресс чтения на карточке и внутри категории")),
            ),
          ),
          h(
            "div",
            { class: "field" },
            h("label", { class: "field-label", for: "edit-cat-bg" }, "URL фона карточки (wide 16:9, tile 1:1)"),
            bgInput,
            h(
              "div",
              { class: "upload-row" },
              h("label", { class: "file-btn", for: "edit-cat-bg-file" }, icon("upload", 15), h("span", {}, "Загрузить файл"), bgFile),
              h(
                "button",
                { type: "button", class: "btn btn-ghost btn-sm", dataset: { botUploadTarget: "#edit-cat-bg", botUploadLabel: "фон категории" } },
                icon("send", 15),
                "Загрузить через бота",
              ),
            ),
            h("p", { class: "field-hint" }, "Изображения: JPG, PNG, WebP или GIF. Большие файлы сжимаются автоматически (до ~0,9 МБ). HEIC/HEIF не поддерживается."),
          ),
          h(
            "div",
            { class: "field" },
            h("label", { class: "field-label", for: "edit-cat-banner" }, "URL баннера категории (8:3)"),
            bannerInput,
            h(
              "div",
              { class: "upload-row" },
              h("label", { class: "file-btn", for: "edit-cat-banner-file" }, icon("upload", 15), h("span", {}, "Загрузить файл"), bannerFile),
              h(
                "button",
                { type: "button", class: "btn btn-ghost btn-sm", dataset: { botUploadTarget: "#edit-cat-banner", botUploadLabel: "баннер категории" } },
                icon("send", 15),
                "Загрузить через бота",
              ),
            ),
            h("p", { class: "field-hint" }, s.category_banner_empty_text || "Баннер не задан. Рекомендовано 1600x600 (8:3)"),
          ),
        ),
        errorEl,
        h("div", { class: "form-actions" }, saveBtn, cancelBtn),
      );
      const editor = h("div", { class: "editor-card hidden", id: "cat-editor" }, form);
      const toggleBtn = h(
        "button",
        { type: "button", class: "btn btn-secondary", id: "toggle-cat-editor", "aria-expanded": "false", "aria-controls": "cat-editor" },
        icon("edit", 16),
        h("span", {}, "Редактировать категорию"),
      );
      const deleteBtn = h("button", { type: "button", class: "btn btn-danger", id: "delete-cat" }, icon("trash", 16), "Удалить категорию");
      const section = h(
        "section",
        { class: "card admin-cat-card" },
        h(
          "div",
          { class: "card-head card-head-between" },
          h(
            "div",
            { class: "card-head-group" },
            h("span", { class: "card-icon" }, icon("sliders", 18)),
            h(
              "div",
              {},
              h("h2", { class: "card-title" }, "Управление категорией"),
              h("p", { class: "hint" }, "Название, описание, обложка, баннер и вид карточки. Изменения появятся после сохранения."),
            ),
          ),
          h("div", { class: "cat-admin-actions" }, toggleBtn, deleteBtn),
        ),
        editor,
      );

      function fillCategoryEditor() {
        titleInput.value = category.title || "";
        descInput.value = category.description || "";
        styleSelect.value = category.card_style === "tile" ? "tile" : "wide";
        progressCheck.checked = category.show_progress !== false;
        bgInput.value = category.background_image || "";
        bannerInput.value = category.banner_image || "";
        if (bgFile) bgFile.value = "";
        if (bannerFile) bannerFile.value = "";
        clearFormError(errorEl);
      }

      function setCategoryEditorOpen(open, { reset = true, focus = false, scroll = false } = {}) {
        if (open) {
          if (reset) fillCategoryEditor();
          editor.classList.remove("hidden");
          editor.dataset.openSnapshot = JSON.stringify(readCategoryEditorValues());
          toggleBtn.setAttribute("aria-expanded", "true");
          toggleBtn.replaceChildren(icon("eye", 16), h("span", {}, "Скрыть редактор"));
          if (focus) window.requestAnimationFrame(() => titleInput.focus({ preventScroll: true }));
          if (scroll) window.requestAnimationFrame(() => editor.scrollIntoView({ behavior: "smooth", block: "start" }));
        } else {
          if (reset) fillCategoryEditor();
          editor.classList.add("hidden");
          editor.dataset.openSnapshot = "";
          toggleBtn.setAttribute("aria-expanded", "false");
          toggleBtn.replaceChildren(icon("edit", 16), h("span", {}, "Редактировать категорию"));
        }
      }

      toggleBtn.addEventListener("click", async () => {
        if (editor.classList.contains("hidden")) {
          setCategoryEditorOpen(true, { focus: true, scroll: true });
          return;
        }
        if (isCategoryEditorDirty()) {
          const ok = await confirmDialog({
            title: "Закрыть редактор категории?",
            message: "Несохранённые изменения будут потеряны.",
            confirmText: "Закрыть",
            cancelText: "Остаться",
            danger: true,
          });
          if (!ok) return;
        }
        setCategoryEditorOpen(false, { reset: true });
      });

      cancelBtn.addEventListener("click", async () => {
        if (isCategoryEditorDirty()) {
          const ok = await confirmDialog({
            title: "Отменить редактирование категории?",
            message: "Несохранённые изменения категории будут потеряны.",
            confirmText: "Отменить изменения",
            cancelText: "Остаться",
            danger: true,
          });
          if (!ok) return;
        }
        setCategoryEditorOpen(false, { reset: true });
      });

      bgFile.addEventListener("change", async () => {
        const file = bgFile.files?.[0];
        bgFile.value = "";
        if (!file) return;
        clearFormError(errorEl);
        try {
          const uploaded = await uploadImageFile(file);
          await assignUploadedAsset(bgInput, uploaded.url);
          showToast("Изображение загружено", "success", { duration: 1800 });
        } catch (error) {
          if (state.sessionExpired) return;
          showFormError(errorEl, `Не удалось загрузить изображение: ${errorMessage(error)}`);
          showToast(`Не удалось загрузить изображение: ${errorMessage(error)}`, "error");
        }
      });

      bannerFile.addEventListener("change", async () => {
        const file = bannerFile.files?.[0];
        bannerFile.value = "";
        if (!file) return;
        clearFormError(errorEl);
        try {
          const uploaded = await uploadImageFile(file);
          await assignUploadedAsset(bannerInput, uploaded.url);
          showToast("Изображение загружено", "success", { duration: 1800 });
        } catch (error) {
          if (state.sessionExpired) return;
          showFormError(errorEl, `Не удалось загрузить изображение: ${errorMessage(error)}`);
          showToast(`Не удалось загрузить изображение: ${errorMessage(error)}`, "error");
        }
      });

      deleteBtn.addEventListener("click", async () => {
        const otherOk = await confirmDiscardOtherEdits(
          "Удалить категорию? Несохранённые изменения в пунктах будут потеряны.",
          editor,
        );
        if (!otherOk) return;
        await deleteCategory(category.id, deleteBtn);
      });

      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!canManage()) return;
        clearFormError(errorEl);
        const values = readCategoryEditorValues();
        const title = values.title.trim();
        if (!title) {
          showFormError(errorEl, "Укажите название категории.");
          titleInput.focus({ preventScroll: true });
          return;
        }
        if (title.length > 200) {
          showFormError(errorEl, "Название категории слишком длинное (максимум 200 символов).");
          titleInput.focus({ preventScroll: true });
          return;
        }
        if (values.description.trim().length > MAX_DESC_LEN) {
          showFormError(errorEl, `Описание слишком длинное (максимум ${MAX_DESC_LEN} символов).`);
          descInput.focus({ preventScroll: true });
          return;
        }
        const bgError = validateAssetUrlField(values.background_image, "Фон карточки");
        if (bgError) {
          showFormError(errorEl, bgError);
          bgInput.focus({ preventScroll: true });
          return;
        }
        const bannerError = validateAssetUrlField(values.banner_image, "Баннер категории");
        if (bannerError) {
          showFormError(errorEl, bannerError);
          bannerInput.focus({ preventScroll: true });
          return;
        }
        const otherOk = await confirmDiscardOtherEdits(
          "Сохранить категорию? Несохранённые изменения в пунктах будут потеряны.",
          editor,
        );
        if (!otherOk) return;
        await withBusy(saveBtn, async () => {
          try {
            await api(`/api/categories/${category.id}`, {
              method: "PUT",
              body: JSON.stringify({
                title,
                description: values.description.trim(),
                background_image: normalizeAssetUrlForSubmit(values.background_image),
                banner_image: normalizeAssetUrlForSubmit(values.banner_image),
                card_style: values.style === "tile" ? "tile" : "wide",
                show_progress: Boolean(values.show_progress),
              }),
            });
            logDebug("category-updated", { category_id: category.id });
            showToast("Категория сохранена", "success");
            await refreshNavigationAfterMutation();
          } catch (error) {
            if (state.sessionExpired) return;
            showFormError(errorEl, `Не удалось сохранить категорию: ${errorMessage(error)}`);
            showToast(`Не удалось сохранить категорию: ${errorMessage(error)}`, "error");
          }
        });
      });

      return { section, setOpen: setCategoryEditorOpen };
    }

    /* ---------- Assemble items section ---------- */
    const itemsSection = h("section", { class: "items-section", "aria-label": s.items_section_title || "Пункты" });
    const countText = activeCategoryTag
      ? `${filteredItems.length} из ${categoryItems.length}`
      : `${categoryItems.length} ${pluralRu(categoryItems.length, "пункт", "пункта", "пунктов")}`;
    itemsSection.appendChild(
      h(
        "div",
        { class: "items-head" },
        h("h2", { class: "items-head-title" }, icon("bookmark", 18), s.items_section_title || "Пункты", h("span", { class: "items-count" }, countText)),
      ),
    );
    if (manage && categoryItems.length > 1) {
      itemsSection.appendChild(
        h(
          "p",
          { class: "items-hint" },
          icon("grip", 14),
          activeCategoryTag ? "Сбросьте фильтр по тегу, чтобы менять порядок пунктов." : "Перетаскивайте пункты за ручку, чтобы менять порядок.",
        ),
      );
    }
    if (tagsEnabled && categoryTags.length) {
      const chipList = h("div", { class: "tag-chip-list" });
      const allActive = !activeCategoryTag;
      chipList.appendChild(
        h(
          "button",
          {
            type: "button",
            class: `tag-chip${allActive ? " is-active" : ""}`,
            dataset: { action: "set-category-tag", tagKey: "" },
            "aria-pressed": allActive ? "true" : "false",
          },
          s.tag_all_text || "Все",
          h("span", { class: "tag-chip-count" }, String(categoryItems.length)),
        ),
      );
      categoryTags.forEach((tag) => {
        const count = categoryItems.filter((item) => (item.tags || []).some((t) => normalizeTag(t) === tag.key)).length;
        const active = activeCategoryTag === tag.key;
        chipList.appendChild(
          h(
            "button",
            {
              type: "button",
              class: `tag-chip${active ? " is-active" : ""}`,
              dataset: { action: "set-category-tag", tagKey: tag.key },
              "aria-pressed": active ? "true" : "false",
            },
            `#${tag.label}`,
            h("span", { class: "tag-chip-count" }, String(count)),
          ),
        );
      });
      itemsSection.appendChild(
        h(
          "div",
          { class: "tag-filters", "aria-label": s.tag_filters_title || "Подборки по тегам" },
          h("div", { class: "tag-filter-label" }, icon("tag", 14), s.tag_filters_title || "Подборки по тегам"),
          chipList,
        ),
      );
    }

    const itemList = h("div", {
      class: `item-grid item-list${manage ? " is-admin" : ""}`,
      dataset: { publicItemList: String(category.id) },
    });

    if (!filteredItems.length) {
      if (categoryItems.length === 0) {
        itemsSection.appendChild(
          createEmptyState({
            iconName: "bookmark",
            title: manage ? "В категории пока нет пунктов" : "Пока пусто",
            text: manage
              ? "Добавьте первый пункт — он сразу появится в каталоге, поиске и избранном."
              : "В этой категории ещё нет пунктов. Загляните позже.",
            actionLabel: manage ? s.create_item_button_text || "Добавить пункт" : "",
            onAction: manage
              ? () => {
                  setAddItemFormOpen(true, { reset: true, focus: true, scroll: true });
                }
              : null,
          }),
        );
      } else {
        itemsSection.appendChild(
          createEmptyState({
            iconName: "tag",
            title: "Ничего не найдено",
            text: s.no_items_filtered_text || "Пока нет пунктов по выбранному тегу",
            actionLabel: "Сбросить фильтр",
            onAction: () => {
              void setCategoryTag(null);
            },
          }),
        );
      }
    } else {
      filteredItems.forEach((item) => {
        const row = createItemRow(item, {
          category,
          showCategory: false,
          showViewed: progressEnabled,
        });
        if (manage) {
          const admin = createItemAdmin(item);
          row.appendChild(admin.bar);
          row.appendChild(admin.form);
        }
        itemList.appendChild(row);
      });
      itemsSection.appendChild(itemList);
    }

    let adminSection = null;
    let openCategoryEditor = null;
    if (manage) {
      itemsSection.appendChild(createAddItemSection());
      const admin = createCategoryAdmin();
      adminSection = admin.section;
      openCategoryEditor = admin.setOpen;
    }
    page.appendChild(itemsSection);
    if (adminSection) page.appendChild(adminSection);

    /* ---------- Pending actions (from admin list quick buttons) ---------- */
    if (pendingEdit && openCategoryEditor) {
      openCategoryEditor(true, { focus: false, scroll: false });
      state.pendingScrollTarget = "cat-editor";
    }
    if (pendingAdd && addItemForm) {
      setAddItemFormOpen(true, { reset: true, focus: false, scroll: false });
      state.pendingScrollTarget = "add-item-form";
    }

    refreshItemSortable(category.id);
  }

  /* ================================================================== *
   * ADMIN CONSOLE
   * ================================================================== */
  const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,image/gif,.jpg,.jpeg,.png,.webp,.gif";
  const FONT_ACCEPT = ".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2";

  /**
   * Keep the active admin tab visible in the horizontally scrollable tab bar
   * (it can overflow on narrow phones with six tabs). Adjusts only the tab
   * bar's own scrollLeft so the page never jumps.
   */
  function ensureAdminTabVisible(btn) {
    const bar = btn?.closest?.(".admin-tabs");
    if (!bar || bar.clientWidth <= 0) return;
    const btnRect = btn.getBoundingClientRect();
    const barRect = bar.getBoundingClientRect();
    if (!btnRect.width || !barRect.width) return;
    if (btnRect.left < barRect.left) {
      bar.scrollLeft = Math.max(0, bar.scrollLeft - (barRect.left - btnRect.left) - 8);
    } else if (btnRect.right > barRect.right) {
      bar.scrollLeft += btnRect.right - barRect.right + 8;
    }
  }

  function syncAdminTabsUi() {
    el.adminTabs.forEach((btn) => {
      const active = btn.dataset.adminTab === state.adminTab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
      btn.tabIndex = active ? 0 : -1;
    });
    const activeBtn = el.adminTabs.find((btn) => btn.dataset.adminTab === state.adminTab);
    if (activeBtn) ensureAdminTabVisible(activeBtn);
    ROUTE_ADMIN_TABS.forEach((tab) => {
      const panel = document.getElementById(`admin-panel-${tab}`);
      if (panel) panel.classList.toggle("hidden", tab !== state.adminTab);
    });
    const count = state.categories.length;
    if (el.adminTabCatCount) {
      el.adminTabCatCount.textContent = String(count);
      el.adminTabCatCount.classList.toggle("hidden", count === 0);
    }
  }

  function renderAdminTab(tab) {
    if (!canManage()) return;
    const activeTab = ROUTE_ADMIN_TABS.includes(tab) ? tab : "overview";
    state.adminTab = activeTab;
    syncAdminTabsUi();
    if (activeTab === "overview") {
      renderOverview();
      if (state.clickStats && !state.statsInFlight.summary) void loadClickStats(false, { background: true });
    } else if (activeTab === "categories") {
      renderAdminCategories();
    } else if (activeTab === "analytics") {
      renderAnalytics();
      if (state.clickStatsFull && !state.statsInFlight.full) void loadClickStats(true, { background: true });
    } else if (activeTab === "appearance") {
      if (!isSettingsDirty()) fillSettingsForm();
      updateSettingsDirtyUi();
    } else if (activeTab === "posting") {
      openPostingTab();
    } else if (activeTab === "service") {
      renderPendingBotUploads();
      updateDebugLogUi();
    }
    updateClickStatsAutoRefresh();
  }

  async function switchAdminTab(tab) {
    if (!canManage() || !ROUTE_ADMIN_TABS.includes(tab)) return false;
    if (state.route?.name !== "admin") return navigateGuarded(`#/admin/${tab}`);
    if (state.adminTab === tab) return true;
    if (isSettingsDirty() || isAddCategoryFormDirty()) {
      const ok = await confirmDialog({
        title: "Переключить раздел?",
        message: "Несохранённые изменения настроек или формы новой категории будут потеряны.",
        confirmText: "Переключить",
        cancelText: "Остаться",
        danger: true,
      });
      if (!ok) return false;
      discardAdminUnsaved();
    }
    navigate(`#/admin/${tab}`);
    return true;
  }

  /* ------------------------------------------------------------------ *
   * Stats / analytics
   * ------------------------------------------------------------------ */
  function shouldAutoRefreshStats() {
    return Boolean(
      canManage() &&
        !state.sessionExpired &&
        state.viewMode === "app" &&
        state.route?.name === "admin" &&
        (state.adminTab === "overview" || state.adminTab === "analytics"),
    );
  }

  function stopStatsAutoRefresh() {
    if (state.statsTimer) {
      window.clearInterval(state.statsTimer);
      state.statsTimer = null;
    }
  }

  function updateClickStatsAutoRefresh() {
    if (!shouldAutoRefreshStats()) {
      stopStatsAutoRefresh();
      return;
    }
    if (state.statsTimer) return;
    state.statsTimer = window.setInterval(() => {
      if (!shouldAutoRefreshStats()) {
        stopStatsAutoRefresh();
        return;
      }
      if (state.adminTab === "overview") void loadClickStats(false, { background: true });
      else if (state.adminTab === "analytics") void loadClickStats(true, { background: true });
    }, STATS_REFRESH_MS);
  }

  function pulseElement(node) {
    if (!node) return;
    node.classList.remove("stats-refresh");
    window.requestAnimationFrame(() => {
      node.classList.add("stats-refresh");
      window.setTimeout(() => node.classList.remove("stats-refresh"), 380);
    });
  }

  function isCurrentStatsTab(full) {
    return state.route?.name === "admin" && state.adminTab === (full ? "analytics" : "overview");
  }

  async function loadClickStats(full = false, { background = false } = {}) {
    if (!canManage() || state.sessionExpired) return false;
    const key = full ? "full" : "summary";
    if (state.statsInFlight[key]) return false;
    state.statsInFlight[key] = true;
    if (full) {
      state.clickStatsFullError = "";
      if (!background && !state.clickStatsFull) {
        state.analyticsLoading = true;
        if (isCurrentStatsTab(true)) renderAnalytics();
      }
    } else {
      state.clickStatsError = "";
      if (!background && !state.clickStats) {
        state.clickStatsLoading = true;
        if (isCurrentStatsTab(false)) renderOverview();
      }
    }
    try {
      const payload = await api(`/api/stats/clicks${full ? "?full=1" : ""}`);
      if (full) {
        state.clickStatsFull = payload || {};
        state.clickStatsFullUpdatedAt = Date.now();
        state.analyticsLoading = false;
      } else {
        state.clickStats = payload || {};
        state.clickStatsUpdatedAt = Date.now();
        state.clickStatsLoading = false;
      }
      if (isCurrentStatsTab(full)) {
        if (full) renderAnalytics();
        else renderOverview();
        if (background) pulseElement(full ? el.analyticsContent : el.overviewContent);
      }
      return true;
    } catch (error) {
      if (full) {
        state.analyticsLoading = false;
        state.clickStatsFullError = state.clickStatsFull ? "" : errorMessage(error);
      } else {
        state.clickStatsLoading = false;
        state.clickStatsError = state.clickStats ? "" : errorMessage(error);
      }
      if (!state.sessionExpired) {
        logDebug("stats-load-error", { full, error: errorMessage(error) });
        if (isCurrentStatsTab(full)) {
          if (full) renderAnalytics();
          else renderOverview();
        }
        if (!background) showToast(`Не удалось загрузить статистику: ${errorMessage(error)}`, "error");
      }
      return false;
    } finally {
      state.statsInFlight[key] = false;
    }
  }

  async function refreshOverview(btn = null) {
    if (!canManage() || state.sessionExpired) return;
    await withBusy(btn, async () => {
      const ok = await loadClickStats(false);
      if (ok) logDebug("overview-refreshed");
    });
  }

  async function refreshAnalytics(btn = null) {
    if (!canManage() || state.sessionExpired) return;
    await withBusy(btn, async () => {
      const ok = await loadClickStats(true);
      if (ok) logDebug("analytics-refreshed");
    });
  }

  function buildOverviewSkeleton() {
    return h(
      "div",
      { class: "overview-wrap" },
      h("div", { class: "skeleton skeleton-row", style: { height: "42px", marginBottom: "12px" } }),
      h("div", { class: "stats-grid" }, Array.from({ length: 6 }, () => h("div", { class: "skeleton skeleton-stat" }))),
      h("div", { class: "skeleton skeleton-card", style: { height: "230px" } }),
    );
  }

  function buildAnalyticsSkeleton() {
    return h(
      "div",
      { class: "analytics-wrap" },
      h("div", { class: "skeleton skeleton-row", style: { height: "42px", marginBottom: "12px" } }),
      h("div", { class: "stats-grid" }, Array.from({ length: 6 }, () => h("div", { class: "skeleton skeleton-stat" }))),
      h("div", { class: "analytics-grid" },
        h("div", { class: "skeleton skeleton-card", style: { height: "260px" } }),
        h("div", { class: "skeleton skeleton-card", style: { height: "260px" } }),
      ),
    );
  }

  function buildStatCards(stats) {
    const localItems = state.categories.reduce((sum, cat) => sum + (cat.items || []).length, 0);
    const totalCategories = hasNumber(stats.total_categories) ? Number(stats.total_categories) : state.categories.length;
    const totalItems = hasNumber(stats.total_items) ? Number(stats.total_items) : localItems;
    const totalClicks = hasNumber(stats.total_clicks) ? Number(stats.total_clicks) : 0;
    const totalUsers = hasNumber(stats.total_users)
      ? Number(stats.total_users)
      : hasNumber(stats.unique_users)
        ? Number(stats.unique_users)
        : null;
    const totalFavorites = hasNumber(stats.total_favorites) ? Number(stats.total_favorites) : null;
    const totalViews = hasNumber(stats.total_views) ? Number(stats.total_views) : null;
    const cards = [
      { iconName: "grid", value: formatCount(totalCategories), label: "Категории", sub: "в каталоге", empty: false },
      { iconName: "bookmark", value: formatCount(totalItems), label: "Пункты", sub: "во всех категориях", empty: false },
      { iconName: "chart", value: formatCount(totalClicks), label: "Клики", sub: "открытий постов", empty: false },
      {
        iconName: "user",
        value: totalUsers === null ? "—" : formatCount(totalUsers),
        label: "Пользователи",
        sub: hasNumber(stats.total_users) ? "уникальных за всё время" : "уникальных по кликам",
        empty: totalUsers === null,
      },
      {
        iconName: "star",
        value: totalFavorites === null ? "—" : formatCount(totalFavorites),
        label: "Избранное",
        sub: totalFavorites === null ? "нет данных" : "добавлений в избранное",
        empty: totalFavorites === null,
      },
      {
        iconName: "eye",
        value: totalViews === null ? "—" : formatCount(totalViews),
        label: "Просмотры",
        sub: totalViews === null ? "нет данных" : "отметок о прочтении",
        empty: totalViews === null,
      },
    ];
    return h(
      "div",
      { class: "stats-grid", role: "group", "aria-label": "Сводные показатели" },
      cards.map((card) =>
        h(
          "div",
          { class: "stat-card", role: "group", "aria-label": `${card.label}: ${card.value}` },
          h("span", { class: "stat-icon", "aria-hidden": "true" }, icon(card.iconName, 17)),
          h("span", { class: `stat-value${card.empty ? " is-empty" : ""}` }, card.value),
          h("span", { class: "stat-label" }, card.label),
          h("span", { class: "stat-sub" }, card.sub),
        ),
      ),
    );
  }

  function buildTopRow(row, index, { kind, weak, maxClicks }) {
    const clicks = Number(row.clicks) || 0;
    const favorites = Number(row.favorites_marks) || 0;
    const percent = maxClicks > 0 ? Math.max(0, Math.min(100, Math.round((clicks / maxClicks) * 100))) : 0;
    const metaParts = [];
    if (kind === "category") {
      if (row.items_count !== undefined) {
        const itemsCount = Number(row.items_count) || 0;
        metaParts.push(`${itemsCount} ${pluralRu(itemsCount, "пункт", "пункта", "пунктов")}`);
      }
    } else if (row.category_title) {
      metaParts.push(String(row.category_title));
    }
    metaParts.push(`${favorites} в избранном`);
    if (row.unique_users !== undefined) metaParts.push(`${Number(row.unique_users) || 0} польз.`);
    return h(
      "div",
      { class: `top-row${weak ? " is-weak" : ""}` },
      h("span", { class: "top-rank", "aria-hidden": "true" }, String(index + 1)),
      h(
        "div",
        { class: "top-main" },
        h("div", { class: "top-title" }, row.title || "Без названия"),
        h("div", { class: "top-meta" }, metaParts.join(" · ")),
        h(
          "div",
          { class: "top-bar", "aria-hidden": "true" },
          h("div", { class: "top-bar-fill", style: { width: `${percent}%` } }),
        ),
      ),
      h("div", { class: "top-clicks" }, formatCount(clicks), h("small", {}, "кликов")),
    );
  }

  function buildTopCard({ title, iconName = "chart", rows = [], kind = "item", weak = false, note = "", span = false, emptyText = "" }) {
    const list = Array.isArray(rows) ? rows : [];
    const maxClicks = list.reduce((max, row) => Math.max(max, Number(row.clicks) || 0), 0);
    const listNode = list.length
      ? h(
          "div",
          { class: "top-list" },
          list.map((row, index) => buildTopRow(row, index, { kind, weak, maxClicks })),
        )
      : h("p", { class: "empty-inline" }, emptyText || "Пока нет данных — статистика появится после первых открытий.");
    return h(
      "section",
      { class: `card${span ? " card-span" : ""}` },
      h(
        "div",
        { class: "card-head-row" },
        h("h3", {}, icon(iconName, 16), title),
        note ? h("span", { class: "card-meta-note" }, note) : null,
      ),
      listNode,
    );
  }

  function buildOverviewContent(stats) {
    const s = state.settings;
    const updated = formatUpdatedAt(state.clickStatsUpdatedAt);
    const topCats = Array.isArray(stats.top_categories) ? stats.top_categories : [];
    const topItems = Array.isArray(stats.top_items) ? stats.top_items : [];
    const weakItems = Array.isArray(stats.weak_items) ? stats.weak_items : [];
    const limit = Number(stats.summary_limit) || 10;
    return h(
      "div",
      { class: "overview-wrap" },
      h(
        "div",
        { class: "overview-toolbar" },
        h(
          "div",
          { class: "overview-updated" },
          h("span", { class: `live-dot${state.previewAsUser ? " is-paused" : ""}`, "aria-hidden": "true" }),
          updated ? `Обновлено: ${updated} · автообновление каждые 60 с` : "Автообновление каждые 60 с",
        ),
        h(
          "div",
          { class: "overview-actions" },
          h(
            "button",
            {
              type: "button",
              class: "btn btn-secondary btn-sm",
              onClick: (event) => {
                void refreshOverview(event.currentTarget);
              },
            },
            icon("refresh", 15),
            "Обновить",
          ),
          h(
            "button",
            { type: "button", class: "btn btn-ghost btn-sm", dataset: { action: "open-admin-tab", tab: "analytics" } },
            icon("chart", 15),
            "Полный анализ",
          ),
        ),
      ),
      buildStatCards(stats),
      h(
        "div",
        { class: "quick-actions" },
        h(
          "button",
          { type: "button", class: "btn btn-primary btn-sm", dataset: { action: "add-category-cta" } },
          icon("plus", 15),
          s.create_category_button_text || "Добавить категорию",
        ),
        h(
          "button",
          { type: "button", class: "btn btn-secondary btn-sm", dataset: { action: "open-admin-tab", tab: "posting" } },
          icon("send", 15),
          "Постинг",
        ),
        h(
          "button",
          { type: "button", class: "btn btn-secondary btn-sm", dataset: { action: "open-admin-categories" } },
          icon("grid", 15),
          "Категории",
        ),
        h(
          "button",
          { type: "button", class: "btn btn-secondary btn-sm", dataset: { action: "open-admin-tab", tab: "appearance" } },
          icon("sliders", 15),
          "Оформление",
        ),
        h(
          "button",
          { type: "button", class: "btn btn-secondary btn-sm", dataset: { action: "open-admin-tab", tab: "service" } },
          icon("terminal", 15),
          "Сервис и логи",
        ),
        h(
          "button",
          { type: "button", class: "btn btn-secondary btn-sm", dataset: { action: "open-catalog" } },
          icon("eye", 15),
          "Открыть каталог",
        ),
      ),
      h(
        "div",
        { class: "overview-columns" },
        buildTopCard({ title: "Топ категорий", iconName: "grid", rows: topCats, kind: "category", note: `топ ${limit}` }),
        buildTopCard({ title: "Топ пунктов", iconName: "star", rows: topItems, kind: "item", note: `топ ${limit}` }),
        buildTopCard({
          title: "Слабые места",
          iconName: "chart",
          rows: weakItems,
          kind: "item",
          weak: true,
          note: "мало кликов",
          span: true,
          emptyText: "Пока нет пунктов для анализа.",
        }),
      ),
    );
  }

  function renderOverview() {
    if (!el.overviewContent) return;
    const container = el.overviewContent;
    if (!state.clickStats) {
      if (state.clickStatsError) {
        container.replaceChildren(
          createErrorState({
            title: "Не удалось загрузить статистику",
            text: state.clickStatsError,
            retryLabel: "Повторить",
            onRetry: () => {
              void refreshOverview();
            },
          }),
        );
        return;
      }
      if (!state.clickStatsLoading && !state.statsInFlight.summary) {
        void loadClickStats(false);
        return;
      }
      container.replaceChildren(buildOverviewSkeleton());
      return;
    }
    container.replaceChildren(buildOverviewContent(state.clickStats));
  }

  function buildAnalyticsContent(stats) {
    const updated = formatUpdatedAt(state.clickStatsFullUpdatedAt);
    const topCats = Array.isArray(stats.top_categories) ? stats.top_categories : [];
    const topItems = Array.isArray(stats.top_items) ? stats.top_items : [];
    const weakItems = Array.isArray(stats.weak_items) ? stats.weak_items : [];
    return h(
      "div",
      { class: "analytics-wrap" },
      h(
        "div",
        { class: "analytics-toolbar" },
        h(
          "div",
          { class: "overview-updated" },
          h("span", { class: `live-dot${state.previewAsUser ? " is-paused" : ""}`, "aria-hidden": "true" }),
          updated ? `Полный анализ обновлён: ${updated} · автообновление 60 с` : "Автообновление каждые 60 с",
        ),
        h(
          "div",
          { class: "overview-actions" },
          h(
            "button",
            {
              type: "button",
              class: "btn btn-secondary btn-sm",
              onClick: (event) => {
                void refreshAnalytics(event.currentTarget);
              },
            },
            icon("refresh", 15),
            "Обновить",
          ),
          h(
            "button",
            { type: "button", class: "btn btn-ghost btn-sm", dataset: { action: "open-admin-tab", tab: "overview" } },
            icon("chart", 15),
            "К обзору",
          ),
        ),
      ),
      h(
        "div",
        { class: "analytics-summary-note" },
        icon("info", 15),
        "Полный анализ: все категории и пункты, отсортированные по кликам. «Слабые места» — пункты с наименьшим числом открытий.",
      ),
      buildStatCards(stats),
      h(
        "div",
        { class: "analytics-grid" },
        buildTopCard({
          title: "Все категории (по кликам)",
          iconName: "grid",
          rows: topCats,
          kind: "category",
          note: `${topCats.length} ${pluralRu(topCats.length, "категория", "категории", "категорий")}`,
          emptyText: "Категорий пока нет.",
        }),
        buildTopCard({
          title: "Все пункты (по кликам)",
          iconName: "star",
          rows: topItems,
          kind: "item",
          note: `${topItems.length} ${pluralRu(topItems.length, "пункт", "пункта", "пунктов")}`,
          emptyText: "Пунктов пока нет.",
        }),
        buildTopCard({
          title: "Слабые места (мало кликов)",
          iconName: "chart",
          rows: weakItems,
          kind: "item",
          weak: true,
          span: true,
          note: `${weakItems.length} ${pluralRu(weakItems.length, "пункт", "пункта", "пунктов")}`,
          emptyText: "Пунктов пока нет.",
        }),
      ),
    );
  }

  function renderAnalytics() {
    if (!el.analyticsContent) return;
    const container = el.analyticsContent;
    if (!state.clickStatsFull) {
      if (state.clickStatsFullError) {
        container.replaceChildren(
          createErrorState({
            title: "Не удалось загрузить полный анализ",
            text: state.clickStatsFullError,
            retryLabel: "Повторить",
            onRetry: () => {
              void refreshAnalytics();
            },
          }),
        );
        return;
      }
      if (!state.analyticsLoading && !state.statsInFlight.full) {
        void loadClickStats(true);
        return;
      }
      container.replaceChildren(buildAnalyticsSkeleton());
      return;
    }
    container.replaceChildren(buildAnalyticsContent(state.clickStatsFull));
  }

  /* ------------------------------------------------------------------ *
   * Channel posting (admin)
   * ------------------------------------------------------------------ */
  const POSTING_STATUS_META = {
    draft: { label: "Черновик", className: "is-draft", cardClass: "is-draft" },
    scheduled: { label: "Запланирован", className: "is-scheduled", cardClass: "is-scheduled" },
    publishing: { label: "Публикуется…", className: "is-publishing", cardClass: "is-publishing" },
    published: { label: "Опубликован", className: "is-published", cardClass: "is-published" },
    failed: { label: "Ошибка", className: "is-failed", cardClass: "is-failed" },
  };
  const POSTING_MEDIA_LABELS = {
    none: "Без медиа",
    photo: "Фото",
    video: "Видео",
    animation: "GIF",
  };
  // window focus + visibilitychange + pageshow often fire together when the
  // admin returns from the bot chat; collapse them into one list refresh.
  const POSTING_RETURN_REFRESH_MS = 1500;
  const POSTING_PREVIEW_MAX_CHARS = 800;

  function normalizeBotUsername(value) {
    const raw = String(value || "").trim().replace(/^@+/, "");
    return /^[A-Za-z0-9_]{3,64}$/.test(raw) ? raw : "";
  }

  function isPostingTabActive() {
    return Boolean(
      canManage() &&
        state.viewMode === "app" &&
        state.route?.name === "admin" &&
        state.adminTab === "posting",
    );
  }

  /**
   * Parse a post timestamp that may be unix seconds, unix ms, an ISO string,
   * or the server's UTC "YYYY-MM-DD HH:MM:SS" format (formatUtcDateTime).
   */
  function parsePostTimestamp(value) {
    if (value === null || value === undefined || value === "") return null;
    let ms = null;
    if (typeof value === "number" && Number.isFinite(value)) {
      ms = Math.abs(value) < 1e12 ? value * 1000 : value;
    } else {
      const raw = String(value).trim();
      if (!raw) return null;
      if (/^\d+(?:\.\d+)?$/.test(raw)) {
        const num = Number(raw);
        ms = Math.abs(num) < 1e12 ? num * 1000 : num;
      } else {
        // A naive date-time (no zone suffix) is parsed by JS as local time,
        // but the server sends UTC ("2026-12-25 10:00:00"). Normalize to UTC.
        let iso = raw;
        const naive = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)$/);
        if (naive) iso = `${naive[1]}T${naive[2]}Z`;
        const parsed = new Date(iso);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
      }
    }
    if (ms === null) return null;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  /**
   * Format a timestamp in the post's stored local time. tz_offset_minutes uses
   * the JS convention sent by /api/posting/start: minutes east of UTC
   * (e.g. UTC+4 → 240). Falls back to the browser timezone when unknown.
   */
  function formatPostDateTime(value, tzOffsetMinutes = null) {
    const date = parsePostTimestamp(value);
    if (!date) return "";
    const offset = hasNumber(tzOffsetMinutes) ? Number(tzOffsetMinutes) : null;
    if (offset === null || Math.abs(offset) > 24 * 60) {
      return date.toLocaleString("ru-RU", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    const shifted = new Date(date.getTime() + offset * 60_000);
    const pad = (num) => String(num).padStart(2, "0");
    // Same wall-clock format as the backend's formatLocalDateTime helper.
    return `${pad(shifted.getUTCDate())}.${pad(shifted.getUTCMonth() + 1)}.${shifted.getUTCFullYear()} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
  }

  function formatTzOffsetLabel(minutes) {
    if (!hasNumber(minutes)) return "";
    const total = Math.round(Number(minutes));
    if (!Number.isFinite(total) || Math.abs(total) > 24 * 60) return "";
    const sign = total < 0 ? "-" : "+";
    const abs = Math.abs(total);
    const hours = Math.floor(abs / 60);
    const mins = abs % 60;
    // Matches the backend's formatTzLabel: "UTC+3", "UTC+5:30", "UTC-4".
    return mins === 0 ? `UTC${sign}${hours}` : `UTC${sign}${hours}:${String(mins).padStart(2, "0")}`;
  }

  function postingTzFor(post) {
    if (hasNumber(post?.tz_offset_minutes)) return Number(post.tz_offset_minutes);
    if (hasNumber(state.postingTzOffsetMinutes)) return Number(state.postingTzOffsetMinutes);
    return null;
  }

  function appendTzLabel(text, tzLabel) {
    if (!text || !tzLabel) return text;
    if (/(?:UTC|GMT|[+-]\d{2}:?\d{2})/i.test(text)) return text;
    return `${text} (${tzLabel})`;
  }

  function buildPostingTimeText(post, tz) {
    const status = String(post?.status || "draft").toLowerCase();
    const serverLabel = typeof post?.tz_label === "string" ? post.tz_label.trim() : "";
    const tzLabel = serverLabel || formatTzOffsetLabel(tz);
    if (status === "published") {
      const published = formatPostDateTime(post?.published_at, tz) || formatPostDateTime(post?.updated_at, tz);
      if (published) return appendTzLabel(`Опубликован: ${published}`, tzLabel);
    }
    const labels = {
      draft: { scheduled: "Создан", created: "Создан" },
      scheduled: { scheduled: "Запланирован", created: "Создан" },
      publishing: { scheduled: "Запланирован", created: "Создан" },
      failed: { scheduled: "Был запланирован", created: "Создан" },
    };
    const label = labels[status] || { scheduled: "Обновлён", created: "Создан" };
    const localRaw = typeof post?.scheduled_at_local === "string" ? post.scheduled_at_local.trim() : "";
    if (localRaw) return appendTzLabel(`${label.scheduled}: ${localRaw}`, tzLabel);
    const scheduled = formatPostDateTime(post?.scheduled_at, tz);
    if (scheduled && status !== "draft") return appendTzLabel(`${label.scheduled}: ${scheduled}`, tzLabel);
    const created = formatPostDateTime(post?.created_at, tz) || formatPostDateTime(post?.updated_at, tz);
    if (created) return appendTzLabel(`${label.created}: ${created}`, tzLabel);
    return "";
  }

  function postingMediaLabel(mediaType) {
    const raw = String(mediaType || "none").trim().toLowerCase();
    return POSTING_MEDIA_LABELS[raw] || "Медиа";
  }

  function postingButtonsLabel(count) {
    const num = Math.max(0, Math.round(Number(count) || 0));
    if (!num) return "Без кнопок";
    return `${num} ${pluralRu(num, "кнопка", "кнопки", "кнопок")}`;
  }

  function buildPostingCard(post) {
    const rawStatus = String(post?.status || "draft").trim().toLowerCase();
    const status = POSTING_STATUS_META[rawStatus] ? rawStatus : "unknown";
    const statusMeta = POSTING_STATUS_META[rawStatus] || {
      label: rawStatus || "Неизвестно",
      className: "is-unknown",
      cardClass: "",
    };
    const tz = postingTzFor(post);
    const timeText = buildPostingTimeText({ ...post, status: rawStatus }, tz);
    const previewRaw = typeof post?.text_preview === "string" ? post.text_preview.trim() : "";
    const preview = previewRaw ? previewRaw.slice(0, POSTING_PREVIEW_MAX_CHARS) : "Без текста";
    const textLength = Math.max(0, Math.round(Number(post?.text_length) || 0));
    const buttonsCount = Math.max(0, Math.round(Number(post?.buttons_count) || 0));
    const metaPills = [
      h("span", { class: "meta-pill" }, postingMediaLabel(post?.media_type)),
      h("span", { class: "meta-pill" }, postingButtonsLabel(buttonsCount)),
    ];
    if (textLength > 0) {
      metaPills.push(
        h(
          "span",
          { class: "meta-pill" },
          `${formatCount(textLength)} ${pluralRu(textLength, "символ", "символа", "символов")}`,
        ),
      );
    }
    let errorNode = null;
    if (rawStatus === "failed") {
      const errorText =
        String(post?.error_text || "").trim() ||
        "Публикация не удалась. Откройте бота, чтобы посмотреть детали и повторить.";
      errorNode = h("p", { class: "posting-error", role: "alert" }, icon("alert", 15), h("span", {}, errorText));
    }
    const actions = [];
    if (rawStatus === "publishing") {
      actions.push(
        h(
          "button",
          {
            type: "button",
            class: "btn btn-secondary btn-sm",
            disabled: true,
            "aria-disabled": "true",
            dataset: { postingAction: "publishing-wait" },
          },
          icon("send", 14),
          "Публикуется…",
        ),
      );
    } else if (rawStatus === "published") {
      const postUrl = safeLinkUrl(post?.post_url);
      if (postUrl) {
        actions.push(
          h(
            "a",
            {
              class: "btn btn-primary btn-sm",
              href: postUrl,
              target: "_blank",
              rel: "noopener noreferrer",
              dataset: { postingAction: "open-post" },
            },
            icon("arrowUpRight", 14),
            "Открыть пост",
          ),
        );
      } else {
        actions.push(
          h(
            "button",
            {
              type: "button",
              class: "btn btn-secondary btn-sm",
              disabled: true,
              "aria-disabled": "true",
              dataset: { postingAction: "open-post" },
              title: "Ссылка на пост недоступна",
            },
            icon("arrowUpRight", 14),
            "Открыть пост",
          ),
        );
      }
    } else {
      const botLink = safeLinkUrl(post?.open_deep_link);
      if (botLink) {
        actions.push(
          h(
            "button",
            {
              type: "button",
              class: "btn btn-secondary btn-sm",
              dataset: { postingAction: "open-in-bot" },
              onClick: () => {
                openTelegramDeepLink(botLink);
              },
            },
            icon("send", 14),
            "Открыть в боте",
          ),
        );
      } else {
        actions.push(
          h(
            "button",
            {
              type: "button",
              class: "btn btn-secondary btn-sm",
              disabled: true,
              "aria-disabled": "true",
              dataset: { postingAction: "open-in-bot" },
              title: "Ссылка на бота недоступна",
            },
            icon("send", 14),
            "Открыть в боте",
          ),
        );
      }
    }
    const postId = post?.id !== null && post?.id !== undefined ? String(post.id) : "";
    return h(
      "article",
      { class: `posting-card ${statusMeta.cardClass}`.trim(), dataset: { postingId: postId, status } },
      h(
        "div",
        { class: "posting-card-head" },
        h("span", { class: `posting-status ${statusMeta.className}` }, statusMeta.label),
        timeText ? h("span", { class: "posting-time" }, timeText) : null,
      ),
      h("p", { class: `posting-preview${previewRaw ? "" : " is-placeholder"}` }, preview),
      h("div", { class: "posting-meta" }, metaPills),
      errorNode,
      h("div", { class: "posting-card-actions" }, actions),
    );
  }

  function buildPostingSkeleton() {
    return h(
      "div",
      { class: "posting-loading", role: "status", "aria-live": "polite" },
      h(
        "div",
        { class: "posting-loading-head" },
        h("span", { class: "spinner posting-spinner", "aria-hidden": "true" }),
        h("span", { class: "posting-loading-text" }, "Загружаем публикации…"),
      ),
      h("div", { class: "skeleton posting-skeleton" }),
      h("div", { class: "skeleton posting-skeleton" }),
    );
  }

  function buildPostingEmptyState() {
    return createEmptyState({
      iconName: "send",
      title: "Пока нет публикаций",
      text: "Нажмите «Запланировать пост», чтобы собрать пост в боте и опубликовать его сразу или по дате и времени.",
      actionLabel: "Запланировать пост",
      onAction: () => {
        void startPostingFlow(el.postingStartBtn);
      },
    });
  }

  function updatePostingHeaderMeta() {
    const bot = normalizeBotUsername(state.postingBotUsername);
    if (el.postingBotHint) {
      el.postingBotHint.textContent = bot
        ? `Бот для публикации: @${bot}. Нажмите «Запланировать пост» — откроется чат с ботом, продолжите создание поста там.`
        : "Нажмите «Запланировать пост» — откроется чат с ботом, продолжите создание поста там.";
    }
    if (el.postingCount) {
      const count = state.postingLoaded ? state.postingPosts.length : 0;
      el.postingCount.textContent = String(count);
      el.postingCount.classList.toggle("hidden", count === 0);
    }
  }

  function renderPostingList() {
    if (!el.postingPosts) return;
    const container = el.postingPosts;
    const posts = Array.isArray(state.postingPosts) ? state.postingPosts : [];
    container.setAttribute("aria-busy", state.postingLoading ? "true" : "false");
    if (state.postingLoading && !posts.length) {
      container.replaceChildren(buildPostingSkeleton());
      return;
    }
    if (state.postingError && !posts.length) {
      container.replaceChildren(
        createErrorState({
          title: "Не удалось загрузить публикации",
          text: state.postingError,
          retryLabel: "Повторить",
          onRetry: () => {
            void loadPostingPosts();
          },
        }),
      );
      return;
    }
    if (!state.postingLoaded) {
      container.replaceChildren(buildPostingSkeleton());
      return;
    }
    if (!posts.length) {
      container.replaceChildren(buildPostingEmptyState());
      return;
    }
    container.replaceChildren(...posts.map((post) => buildPostingCard(post)));
  }

  function renderPostingPanel() {
    if (!canManage()) return;
    updatePostingHeaderMeta();
    renderPostingList();
  }

  function openPostingTab() {
    if (!canManage()) return;
    // Paint the cached list first, then refresh quietly in the background.
    if (state.postingLoaded) renderPostingPanel();
    void loadPostingPosts({ background: state.postingLoaded });
  }

  async function loadPostingPosts({ background = false } = {}) {
    if (!canManage() || state.sessionExpired) return false;
    if (state.postingInFlight) return false;
    state.postingInFlight = true;
    const hasPosts = state.postingLoaded && state.postingPosts.length > 0;
    if (!background) state.postingError = "";
    // Show the skeleton only when there is no list to keep on screen.
    if (!hasPosts && !background) {
      state.postingLoading = true;
      if (isPostingTabActive()) renderPostingPanel();
    }
    try {
      const payload = await api("/api/posting/posts");
      const posts = Array.isArray(payload?.posts) ? payload.posts : [];
      state.postingPosts = posts;
      const bot = normalizeBotUsername(payload?.bot_username);
      if (bot) state.postingBotUsername = bot;
      state.postingLoaded = true;
      state.postingLoading = false;
      state.postingError = "";
      state.postingUpdatedAt = Date.now();
      if (isPostingTabActive()) {
        renderPostingPanel();
        if (background) pulseElement(el.postingPosts);
      }
      return true;
    } catch (error) {
      state.postingLoading = false;
      if (!state.sessionExpired) {
        logDebug("posting-load-error", { error: errorMessage(error) });
        if (!hasPosts) state.postingError = errorMessage(error);
        if (isPostingTabActive()) renderPostingPanel();
        if (!background) showToast(`Не удалось загрузить публикации: ${errorMessage(error)}`, "error");
      }
      return false;
    } finally {
      state.postingInFlight = false;
    }
  }

  async function refreshPostingPosts(btn = null) {
    if (!canManage() || state.sessionExpired) return;
    await withBusy(btn, async () => {
      const ok = await loadPostingPosts({ background: false });
      if (ok) logDebug("posting-refreshed");
    });
  }

  function maybeRefreshPostingOnReturn() {
    if (!isPostingTabActive() || state.sessionExpired || state.postingInFlight) return;
    const now = Date.now();
    if (now - state.postingAutoRefreshAt < POSTING_RETURN_REFRESH_MS) return;
    state.postingAutoRefreshAt = now;
    void loadPostingPosts({ background: true });
  }

  function openTelegramDeepLink(rawUrl) {
    const url = safeLinkUrl(rawUrl);
    if (!url) return false;
    try {
      if (tg && typeof tg.openTelegramLink === "function") {
        tg.openTelegramLink(url);
        return true;
      }
      window.open(url, "_blank", "noopener,noreferrer");
      return true;
    } catch (error) {
      logDebug("open-telegram-link-error", { error: errorMessage(error) });
      try {
        window.open(url, "_blank", "noopener,noreferrer");
        return true;
      } catch {
        return false;
      }
    }
  }

  async function startPostingFlow(btn = null) {
    if (!canManage() || state.sessionExpired || state.postingStarting) return;
    state.postingStarting = true;
    try {
      await withBusy(btn || el.postingStartBtn, async () => {
        try {
          logDebug("posting-start-request");
          const tzOffset = -new Date().getTimezoneOffset();
          const payload = await api("/api/posting/start", {
            method: "POST",
            body: { tz_offset_minutes: tzOffset },
          });
          if (state.sessionExpired) return;
          const deepLink = safeLinkUrl(payload?.deep_link);
          if (!deepLink) throw new Error("Сервер не вернул ссылку на бота");
          const bot = normalizeBotUsername(payload?.bot_username) || state.postingBotUsername;
          if (bot) state.postingBotUsername = bot;
          state.postingTzOffsetMinutes = hasNumber(payload?.tz_offset_minutes)
            ? Number(payload.tz_offset_minutes)
            : tzOffset;
          updatePostingHeaderMeta();
          logDebug("posting-start-created", {
            bot: bot || undefined,
            tz: payload?.tz_label || payload?.tz_offset_minutes,
          });
          showToast(
            `Открываю бота${bot ? ` @${bot}` : ""} — продолжите создание поста в чате.`,
            "info",
            { duration: 6000 },
          );
          openTelegramDeepLink(deepLink);
        } catch (error) {
          if (state.sessionExpired) return;
          logDebug("posting-start-error", { error: errorMessage(error) });
          showToast(`Не удалось открыть бота для публикации: ${errorMessage(error)}`, "error");
        }
      });
    } finally {
      state.postingStarting = false;
    }
  }

  /* ------------------------------------------------------------------ *
   * Admin categories management
   * ------------------------------------------------------------------ */
  function buildAdminCategoryRow(category) {
    const coverUrl = resolveAssetUrl(category.background_image || category.banner_image);
    const thumb = h("div", { class: "admin-cat-thumb", "aria-hidden": "true" }, initialsOf(category.title));
    if (coverUrl) {
      thumb.appendChild(
        h("img", {
          src: coverUrl,
          alt: "",
          loading: "lazy",
          decoding: "async",
          onError: (event) => event.currentTarget.remove(),
        }),
      );
    }
    const itemCount = (category.items || []).length;
    const info = h(
      "div",
      { class: "admin-cat-info" },
      h("span", { class: "admin-cat-title" }, category.title || "Без названия"),
      category.description ? h("span", { class: "admin-cat-desc" }, category.description) : null,
      h(
        "div",
        { class: "admin-cat-meta" },
        h("span", { class: "meta-pill" }, `${itemCount} ${pluralRu(itemCount, "пункт", "пункта", "пунктов")}`),
        h("span", { class: "meta-pill" }, category.card_style === "tile" ? "Квадрат" : "Широкая"),
        h("span", { class: "meta-pill" }, category.show_progress === false ? "Прогресс выкл." : "Прогресс вкл."),
      ),
    );
    return h(
      "article",
      { class: "admin-cat-row", dataset: { categoryId: String(category.id) } },
      h(
        "button",
        {
          type: "button",
          class: "admin-cat-handle",
          dataset: { action: "drag-handle" },
          "aria-label": `Перетащить категорию ${category.title || ""}`,
          title: "Перетащить",
        },
        icon("grip", 18),
      ),
      thumb,
      info,
      h(
        "div",
        { class: "admin-cat-actions" },
        h(
          "button",
          {
            type: "button",
            class: "icon-btn",
            dataset: { action: "open-category", categoryId: String(category.id) },
            "aria-label": `Открыть категорию ${category.title || ""}`,
            title: "Открыть",
          },
          icon("arrowUpRight", 18),
        ),
        h(
          "button",
          {
            type: "button",
            class: "icon-btn",
            dataset: { action: "edit-category", categoryId: String(category.id) },
            "aria-label": `Редактировать категорию ${category.title || ""}`,
            title: "Редактировать",
          },
          icon("edit", 17),
        ),
        h(
          "button",
          {
            type: "button",
            class: "icon-btn",
            dataset: { action: "add-item-to-category", categoryId: String(category.id) },
            "aria-label": `Добавить пункт в категорию ${category.title || ""}`,
            title: "Добавить пункт",
          },
          icon("plus", 18),
        ),
        h(
          "button",
          {
            type: "button",
            class: "icon-btn is-danger",
            dataset: { action: "delete-category", categoryId: String(category.id) },
            "aria-label": `Удалить категорию ${category.title || ""}`,
            title: "Удалить",
          },
          icon("trash", 17),
        ),
      ),
    );
  }

  function refreshAdminCategorySortable() {
    if (state.adminCategorySortable) {
      state.adminCategorySortable.destroy();
      state.adminCategorySortable = null;
    }
    const sortable = window.Sortable;
    const canSort =
      canManage() &&
      state.route?.name === "admin" &&
      state.adminTab === "categories" &&
      !state.adminCategoryFilter.trim() &&
      state.categories.length > 1 &&
      typeof sortable === "function";
    if (!canSort) return;
    state.adminCategorySortable = new sortable(el.adminCategoryList, {
      ...SORTABLE_OPTIONS,
      draggable: ".admin-cat-row",
      // Drag the row anywhere (thumb, title, grip); action buttons stay
      // normal clickable buttons.
      filter: "button:not(.admin-cat-handle), a, input, textarea, select",
      preventOnFilter: false,
      onStart: () => {
        state.justDragged = false;
      },
      onEnd: async () => {
        await persistCategoryOrder(el.adminCategoryList, "admin");
      },
    });
  }

  function renderAdminCategories() {
    if (!el.adminCategoryList) return;
    const s = state.settings;
    const rawFilter = state.adminCategoryFilter.trim();
    const tokens = rawFilter.toLocaleLowerCase("ru").split(/\s+/).filter(Boolean);
    const matches = (category) => {
      if (!tokens.length) return true;
      const haystack = [
        category.title,
        category.description,
        ...(category.items || []).flatMap((item) => [item.title, item.description, ...(item.tags || [])]),
      ]
        .join(" ")
        .toLocaleLowerCase("ru");
      return tokens.every((token) => haystack.includes(token));
    };
    const visible = state.categories.filter(matches);
    const total = state.categories.length;
    if (el.adminCatTotal) {
      el.adminCatTotal.textContent = String(total);
      el.adminCatTotal.classList.toggle("hidden", total === 0);
    }
    if (el.adminTabCatCount) {
      el.adminTabCatCount.textContent = String(total);
      el.adminTabCatCount.classList.toggle("hidden", total === 0);
    }
    if (el.adminCatFilter && el.adminCatFilter.value !== state.adminCategoryFilter) {
      el.adminCatFilter.value = state.adminCategoryFilter;
    }
    el.adminCategoryList.replaceChildren();
    el.adminCategoriesEmpty.replaceChildren();
    if (el.adminReorderHint) {
      el.adminReorderHint.textContent =
        total === 0
          ? "Добавьте первую категорию, чтобы начать."
          : rawFilter
            ? "Сбросьте фильтр, чтобы менять порядок категорий."
            : "Порядок категорий можно менять перетаскиванием — потяните карточку (или ручку), и он сохранится сразу.";
    }
    if (!total) {
      el.adminCategoryList.classList.add("hidden");
      el.adminCategoriesEmpty.classList.remove("hidden");
      el.adminCategoriesEmpty.appendChild(
        createEmptyState({
          iconName: "folder",
          title: "Категорий пока нет",
          text: "Создайте первую категорию — она сразу появится в каталоге. Можно добавить обложку, баннер, описание и выбрать вид карточки.",
          actionLabel: s.create_category_button_text || "Добавить категорию",
          onAction: () => openAddCategoryForm({ focus: true, scroll: true }),
        }),
      );
      refreshAdminCategorySortable();
      return;
    }
    if (!visible.length) {
      el.adminCategoryList.classList.add("hidden");
      el.adminCategoriesEmpty.classList.remove("hidden");
      el.adminCategoriesEmpty.appendChild(
        createEmptyState({
          iconName: "search",
          title: "Ничего не найдено",
          text: `По фильтру «${rawFilter}» категории не найдены.`,
          actionLabel: "Сбросить фильтр",
          onAction: () => {
            state.adminCategoryFilter = "";
            if (el.adminCatFilter) el.adminCatFilter.value = "";
            renderAdminCategories();
          },
        }),
      );
      refreshAdminCategorySortable();
      return;
    }
    el.adminCategoriesEmpty.classList.add("hidden");
    el.adminCategoryList.classList.remove("hidden");
    visible.forEach((category) => el.adminCategoryList.appendChild(buildAdminCategoryRow(category)));
    refreshAdminCategorySortable();
  }

  /* ------------------------------------------------------------------ *
   * Add category form
   * ------------------------------------------------------------------ */
  function getAddCategoryFormValues() {
    return {
      title: el.newCategoryTitle?.value ?? "",
      description: el.newCategoryDescription?.value ?? "",
      style: el.newCategoryStyle?.value || "wide",
      show_progress: Boolean(el.newCategoryShowProgress?.checked),
      background_image: el.newCategoryImage?.value ?? "",
      banner_image: el.newCategoryBanner?.value ?? "",
    };
  }

  function isAddCategoryFormOpen() {
    return Boolean(el.addCategoryWrap && !el.addCategoryWrap.classList.contains("hidden"));
  }

  function isAddCategoryFormDirty() {
    if (!isAddCategoryFormOpen() || !el.addCategoryForm) return false;
    const snapshot = el.addCategoryForm.dataset.openSnapshot || "";
    if (!snapshot) return false;
    return JSON.stringify(getAddCategoryFormValues()) !== snapshot;
  }

  function resetAddCategoryForm() {
    if (!el.addCategoryForm) return;
    if (el.newCategoryTitle) el.newCategoryTitle.value = "";
    if (el.newCategoryDescription) el.newCategoryDescription.value = "";
    if (el.newCategoryStyle) el.newCategoryStyle.value = "wide";
    if (el.newCategoryShowProgress) el.newCategoryShowProgress.checked = true;
    if (el.newCategoryImage) el.newCategoryImage.value = "";
    if (el.newCategoryBanner) el.newCategoryBanner.value = "";
    if (el.newCategoryImageFile) el.newCategoryImageFile.value = "";
    if (el.newCategoryBannerFile) el.newCategoryBannerFile.value = "";
    clearFormError(el.addCategoryError);
    el.addCategoryForm.dataset.openSnapshot = JSON.stringify(getAddCategoryFormValues());
  }

  function updateAddCategoryToggleUi(open) {
    if (el.addCategoryWrap) el.addCategoryWrap.classList.toggle("hidden", !open);
    if (el.toggleAddCategory) el.toggleAddCategory.setAttribute("aria-expanded", open ? "true" : "false");
    if (el.toggleAddCategoryLabel) {
      el.toggleAddCategoryLabel.textContent = open
        ? "Свернуть форму"
        : state.settings.create_category_button_text || "Добавить категорию";
    }
  }

  function openAddCategoryForm({ focus = true, scroll = true } = {}) {
    if (!el.addCategoryWrap) return;
    if (isAddCategoryFormOpen()) {
      if (focus) window.requestAnimationFrame(() => el.newCategoryTitle?.focus({ preventScroll: true }));
      if (scroll) window.requestAnimationFrame(() => el.addCategoryWrap.scrollIntoView({ behavior: "smooth", block: "start" }));
      return;
    }
    resetAddCategoryForm();
    updateAddCategoryToggleUi(true);
    if (focus) window.requestAnimationFrame(() => el.newCategoryTitle?.focus({ preventScroll: true }));
    if (scroll) window.requestAnimationFrame(() => el.addCategoryWrap.scrollIntoView({ behavior: "smooth", block: "start" }));
    logDebug("add-category-form-open");
  }

  function closeAddCategoryForm() {
    resetAddCategoryForm();
    updateAddCategoryToggleUi(false);
  }

  async function toggleAddCategoryForm() {
    if (!isAddCategoryFormOpen()) {
      openAddCategoryForm({ focus: true, scroll: true });
      return;
    }
    if (isAddCategoryFormDirty()) {
      const ok = await confirmDialog({
        title: "Закрыть форму новой категории?",
        message: "Введённые данные будут потеряны.",
        confirmText: "Закрыть",
        cancelText: "Остаться",
        danger: true,
      });
      if (!ok) return;
    }
    closeAddCategoryForm();
  }

  async function cancelAddCategoryForm() {
    if (isAddCategoryFormDirty()) {
      const ok = await confirmDialog({
        title: "Отменить создание категории?",
        message: "Введённые данные будут потеряны.",
        confirmText: "Отменить",
        cancelText: "Остаться",
        danger: true,
      });
      if (!ok) return;
    }
    closeAddCategoryForm();
  }

  function focusAddCategoryErrorField(field) {
    const map = {
      title: el.newCategoryTitle,
      description: el.newCategoryDescription,
      image: el.newCategoryImage,
      banner: el.newCategoryBanner,
    };
    map[field]?.focus?.({ preventScroll: true });
    el.addCategoryError?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  async function handleCreateCategorySubmit(event) {
    event?.preventDefault();
    if (!canManage() || state.sessionExpired) return;
    clearFormError(el.addCategoryError);
    const values = getAddCategoryFormValues();
    const title = values.title.trim();
    if (!title) {
      showFormError(el.addCategoryError, "Укажите название категории.");
      focusAddCategoryErrorField("title");
      return;
    }
    if (title.length > 200) {
      showFormError(el.addCategoryError, "Название категории слишком длинное (максимум 200 символов).");
      focusAddCategoryErrorField("title");
      return;
    }
    if (values.description.trim().length > MAX_DESC_LEN) {
      showFormError(el.addCategoryError, `Описание слишком длинное (максимум ${MAX_DESC_LEN} символов).`);
      focusAddCategoryErrorField("description");
      return;
    }
    const bgError = validateAssetUrlField(values.background_image, "Фон карточки");
    if (bgError) {
      showFormError(el.addCategoryError, bgError);
      focusAddCategoryErrorField("image");
      return;
    }
    const bannerError = validateAssetUrlField(values.banner_image, "Баннер категории");
    if (bannerError) {
      showFormError(el.addCategoryError, bannerError);
      focusAddCategoryErrorField("banner");
      return;
    }
    if (el.createCategory?.dataset?.busy === "1") return;
    await withBusy(el.createCategory, async () => {
      try {
        const result = await api("/api/categories", {
          method: "POST",
          body: JSON.stringify({
            title,
            description: values.description.trim(),
            background_image: normalizeAssetUrlForSubmit(values.background_image),
            banner_image: normalizeAssetUrlForSubmit(values.banner_image),
            card_style: values.style === "tile" ? "tile" : "wide",
            show_progress: Boolean(values.show_progress),
          }),
        });
        logDebug("category-created", { category_id: result?.id });
        const newId = Number(result?.id);
        state.adminCategoryFilter = "";
        if (el.adminCatFilter) el.adminCatFilter.value = "";
        closeAddCategoryForm();
        showToast("Категория добавлена", "success");
        await refreshNavigationAfterMutation();
        if (Number.isFinite(newId) && state.route?.name === "admin" && state.adminTab === "categories") {
          const row = el.adminCategoryList?.querySelector(`[data-category-id="${newId}"]`);
          row?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      } catch (error) {
        if (state.sessionExpired) return;
        logDebug("category-create-error", { error: errorMessage(error) });
        showFormError(el.addCategoryError, `Не удалось добавить категорию: ${errorMessage(error)}`);
        showToast(`Не удалось добавить категорию: ${errorMessage(error)}`, "error");
      }
    });
  }

  async function goToAddCategory() {
    if (!canManage()) return;
    if (state.route?.name === "admin") {
      const ok = await switchAdminTab("categories");
      if (!ok) return;
    } else {
      const ok = await navigateGuarded("#/admin/categories");
      if (!ok) return;
    }
    openAddCategoryForm({ focus: true, scroll: true });
  }

  /* ------------------------------------------------------------------ *
   * File upload helpers (images, fonts)
   * ------------------------------------------------------------------ */
  async function handleImageFileUpload(input, targetInput, errorEl, label = "изображение") {
    if (!canManage()) return;
    const file = input?.files?.[0];
    if (input) input.value = "";
    if (!file) return;
    clearFormError(errorEl);
    try {
      const uploaded = await uploadImageFile(file);
      if (!uploaded?.url) throw new Error("Сервер не вернул адрес файла");
      await assignUploadedAsset(targetInput, uploaded.url);
      showToast("Изображение загружено", "success", { duration: 1800 });
    } catch (error) {
      if (state.sessionExpired) return;
      logDebug("image-upload-handler-error", { label, error: errorMessage(error) });
      showFormError(errorEl, `Не удалось загрузить ${label}: ${errorMessage(error)}`);
      showToast(`Не удалось загрузить ${label}: ${errorMessage(error)}`, "error");
    }
  }

  async function handleFontFileUpload(input, urlInput, labelInput, errorEl, label = "шрифт") {
    if (!canManage()) return;
    const file = input?.files?.[0];
    if (input) input.value = "";
    if (!file) return;
    clearFormError(errorEl);
    try {
      const uploaded = await uploadAssetFile(file);
      if (!uploaded?.url) throw new Error("Сервер не вернул адрес файла");
      if (urlInput) {
        urlInput.value = uploaded.url;
        urlInput.dispatchEvent(new Event("input", { bubbles: true }));
        urlInput.dispatchEvent(new Event("change", { bubbles: true }));
      }
      if (labelInput && !labelInput.value.trim()) {
        labelInput.value = file.name.replace(/\.[^.]+$/, "");
        labelInput.dispatchEvent(new Event("input", { bubbles: true }));
        labelInput.dispatchEvent(new Event("change", { bubbles: true }));
      }
      updateSettingsDirtyUi();
      showToast("Шрифт загружен — не забудьте сохранить настройки", "success", { duration: 2400 });
    } catch (error) {
      if (state.sessionExpired) return;
      logDebug("font-upload-handler-error", { label, error: errorMessage(error) });
      showFormError(errorEl, `Не удалось загрузить ${label}: ${errorMessage(error)}`);
      showToast(`Не удалось загрузить ${label}: ${errorMessage(error)}`, "error");
    }
  }

  /* ------------------------------------------------------------------ *
   * Settings save / reset / discard
   * ------------------------------------------------------------------ */
  async function handleSaveSettings(event) {
    event?.preventDefault();
    if (!canManage() || state.sessionExpired) return;
    clearFormError(el.settingsFormError);
    const payload = collectSettingsPayload();
    const validationError = validateSettingsPayload(payload);
    if (validationError) {
      showFormError(el.settingsFormError, validationError);
      showToast(validationError, "error");
      el.settingsFormError?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    if (el.saveSettings?.dataset?.busy === "1") return;
    await withBusy(el.saveSettings, async () => {
      try {
        await api("/api/settings", { method: "PUT", body: JSON.stringify(payload) });
        logDebug("settings-saved");
        try {
          await loadSettings();
          state.settingsSnapshot = JSON.stringify(collectSettingsPayload());
          updateSettingsDirtyUi();
        } catch (refreshError) {
          if (state.sessionExpired) return;
          state.settings = { ...state.settings, ...payload };
          await preloadAssets([payload.main_background_image, payload.body_font_url, payload.heading_font_url]);
          if (state.sessionExpired) return;
          applySettingsToUi();
          state.settingsSnapshot = JSON.stringify(collectSettingsPayload());
          updateSettingsDirtyUi();
          showToast(`Настройки сохранены, но интерфейс не обновился: ${errorMessage(refreshError)}`, "error");
        }
        showToast("Настройки сохранены", "success");
      } catch (error) {
        if (state.sessionExpired) return;
        logDebug("settings-save-error", { error: errorMessage(error) });
        showFormError(el.settingsFormError, `Не удалось сохранить настройки: ${errorMessage(error)}`);
        showToast(`Не удалось сохранить настройки: ${errorMessage(error)}`, "error");
      }
    });
  }

  async function handleResetSettings() {
    if (!canManage()) return;
    if (isSettingsDirty()) {
      const ok = await confirmDialog({
        title: "Сбросить изменения?",
        message: "Несохранённые изменения настроек будут потеряны.",
        confirmText: "Сбросить",
        cancelText: "Остаться",
        danger: true,
      });
      if (!ok) return;
    }
    fillSettingsForm();
    showToast("Изменения сброшены", "info", { duration: 1800 });
  }

  function discardAdminUnsaved() {
    if (isSettingsDirty()) fillSettingsForm();
    if (isAddCategoryFormOpen()) closeAddCategoryForm();
    clearFormError(el.settingsFormError);
  }

  /* ------------------------------------------------------------------ *
   * Preview-as-user mode
   * ------------------------------------------------------------------ */
  async function togglePreview() {
    if (!state.isAdmin || state.sessionExpired || state.booting) return;
    if (!state.previewAsUser) {
      if (!(await guardLeaveAdminIfDirty("Включить режим просмотра?"))) return;
      state.previewAsUser = true;
      state.adminReturnTab = ROUTE_ADMIN_TABS.includes(state.adminTab) ? state.adminTab : "overview";
      logDebug("preview-enter", { tab: state.adminReturnTab });
      updateAccessUi();
      stopStatsAutoRefresh();
      if (state.route?.name === "admin") navigate("#/catalog");
      else applyRoute();
      showToast("Включён режим просмотра пользователя", "info", { duration: 2400 });
      updateClickStatsAutoRefresh();
      updateTelegramBackButton();
    } else {
      state.previewAsUser = false;
      logDebug("preview-exit", { tab: state.adminReturnTab });
      updateAccessUi();
      if (!isSettingsDirty()) fillSettingsForm();
      navigate(`#/admin/${state.adminReturnTab || "overview"}`);
      showToast("Возврат в админ-панель", "info", { duration: 1800 });
      updateClickStatsAutoRefresh();
    }
  }

  /* ================================================================== *
   * DELEGATED ACTIONS
   * ================================================================== */
  async function handleActionClick(actionEl, event) {
    const action = actionEl?.dataset?.action;
    if (!action || action === "drag-handle") return;
    // A drag ends with a click on the card/row it started on. Swallow that
    // click so reordering never opens/edits the item that was just moved.
    if (state.justDragged) {
      event.preventDefault();
      return;
    }
    switch (action) {
      case "open-category":
        event.preventDefault();
        await openCategoryGuarded(actionEl.dataset.categoryId);
        break;
      case "edit-category":
        event.preventDefault();
        await openCategoryGuarded(actionEl.dataset.categoryId, { edit: true });
        break;
      case "add-item-to-category":
        event.preventDefault();
        await openCategoryGuarded(actionEl.dataset.categoryId, { addItem: true });
        break;
      case "delete-category":
        event.preventDefault();
        await deleteCategory(actionEl.dataset.categoryId, actionEl);
        break;
      case "toggle-favorite":
        event.preventDefault();
        await toggleFavorite(actionEl.dataset.itemId, actionEl);
        break;
      case "set-catalog-tag":
        handleSetCatalogTag(actionEl);
        break;
      case "set-category-tag":
        await setCategoryTag(actionEl.dataset.tagKey || null);
        break;
      case "open-admin-tab":
        await switchAdminTab(actionEl.dataset.tab || "overview");
        break;
      case "open-admin-categories":
        await navigateGuarded("#/admin/categories");
        break;
      case "add-category-cta":
        await goToAddCategory();
        break;
      case "open-add-category":
        openAddCategoryForm({ focus: true, scroll: true });
        break;
      case "clear-admin-filter":
        state.adminCategoryFilter = "";
        if (el.adminCatFilter) el.adminCatFilter.value = "";
        renderAdminCategories();
        break;
      case "open-catalog":
        if (state.route?.name === "catalog") scrollToTop(0);
        else await navigateGuarded("#/catalog");
        break;
      case "toggle-preview":
        await togglePreview();
        break;
      case "refresh-overview":
        await refreshOverview(actionEl);
        break;
      case "refresh-analytics":
        await refreshAnalytics(actionEl);
        break;
      case "cancel-bot-upload":
        cancelPendingBotUpload(actionEl.dataset.token || "");
        break;
      default:
        break;
    }
  }

  /* ================================================================== *
   * EVENT BINDINGS & INIT
   * ================================================================== */
  function bindNavigation() {
    el.brandLink.addEventListener("click", async (event) => {
      event.preventDefault();
      if (state.route?.name === "catalog") {
        if (state.searchQuery) clearSearch(false);
        scrollToTop(0);
        return;
      }
      await navigateGuarded("#/catalog");
    });
    el.navCatalog?.addEventListener("click", async (event) => {
      event.preventDefault();
      if (state.route?.name === "catalog") {
        if (state.searchQuery) clearSearch(false);
        scrollToTop(0);
        return;
      }
      await navigateGuarded("#/catalog");
    });
    el.navFavorites?.addEventListener("click", async (event) => {
      event.preventDefault();
      if (state.route?.name === "favorites") {
        scrollToTop(0);
        void refreshFavorites();
        return;
      }
      await navigateGuarded("#/favorites");
    });
    el.navAdmin?.addEventListener("click", async (event) => {
      event.preventDefault();
      if (!state.isAdmin || state.previewAsUser) return;
      const tab = ROUTE_ADMIN_TABS.includes(state.adminTab) ? state.adminTab : "overview";
      if (state.route?.name === "admin") {
        scrollToTop(0);
        return;
      }
      await navigateGuarded(`#/admin/${tab}`);
    });
    el.headerSearchBtn.addEventListener("click", () => {
      void focusGlobalSearch();
    });
    el.headerFavoritesBtn.addEventListener("click", async () => {
      if (state.route?.name === "favorites") {
        scrollToTop(0);
        void refreshFavorites();
        return;
      }
      await navigateGuarded("#/favorites");
    });
    el.headerAdminBtn.addEventListener("click", async () => {
      if (!state.isAdmin || state.previewAsUser) return;
      const tab = ROUTE_ADMIN_TABS.includes(state.adminTab) ? state.adminTab : "overview";
      if (state.route?.name === "admin") {
        scrollToTop(0);
        return;
      }
      await navigateGuarded(`#/admin/${tab}`);
    });
    el.exitPreview.addEventListener("click", () => {
      void togglePreview();
    });
    window.addEventListener("popstate", handleLocationChange);
    window.addEventListener("hashchange", handleLocationChange);
  }

  function bindStaticEvents() {
    bindNavigation();

    /* Locked / fatal views */
    el.joinLink.addEventListener("click", () => {
      setLockedFeedback("После вступления нажмите «Я вступил» — проверим доступ. Обычно подписка подхватывается автоматически за 5–10 секунд.");
      logDebug("join-link-click");
    });
    el.recheckAccess.addEventListener("click", () => {
      void handleRecheckAccess();
    });
    el.fatalRetry.addEventListener("click", () => {
      const retry = state.fatal?.retry;
      if (typeof retry === "function") retry();
    });

    /* Search */
    el.searchInput.addEventListener("input", handleSearchInput);
    el.searchInput.addEventListener("search", () => {
      if (el.searchInput.value !== state.searchQuery) handleSearchInput();
    });
    el.searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && el.searchInput.value) {
        event.preventDefault();
        clearSearch(true);
      }
    });
    el.searchClear.addEventListener("click", () => {
      clearSearch(true);
      logDebug("search-clear-click");
    });

    /* Category / favorites navigation */
    el.backToCategories.addEventListener("click", () => {
      void goBackFromCategory();
    });
    el.favoritesBack.addEventListener("click", () => {
      void navigateGuarded("#/catalog");
    });

    /* Admin tabs */
    el.adminTabs.forEach((btn) => {
      btn.addEventListener("click", () => {
        void switchAdminTab(btn.dataset.adminTab);
      });
    });
    const tablist = document.querySelector(".admin-tabs");
    tablist?.addEventListener("keydown", (event) => {
      if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
      const currentIndex = el.adminTabs.findIndex((btn) => btn.dataset.adminTab === state.adminTab);
      let nextIndex = currentIndex;
      if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % el.adminTabs.length;
      else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + el.adminTabs.length) % el.adminTabs.length;
      else if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = el.adminTabs.length - 1;
      const next = el.adminTabs[nextIndex];
      if (!next) return;
      event.preventDefault();
      next.focus();
      void switchAdminTab(next.dataset.adminTab);
    });
    /* Channel posting */
    el.postingStartBtn?.addEventListener("click", () => {
      void startPostingFlow(el.postingStartBtn);
    });
    el.postingRefreshBtn?.addEventListener("click", () => {
      void refreshPostingPosts(el.postingRefreshBtn);
    });
    el.adminCatFilter.addEventListener("input", () => {
      state.adminCategoryFilter = el.adminCatFilter.value;
      renderAdminCategories();
    });

    /* Add category form */
    el.toggleAddCategory.addEventListener("click", () => {
      void toggleAddCategoryForm();
    });
    el.cancelAddCategory.addEventListener("click", () => {
      void cancelAddCategoryForm();
    });
    el.cancelAddCategoryTop.addEventListener("click", () => {
      void cancelAddCategoryForm();
    });
    el.addCategoryForm.addEventListener("submit", (event) => {
      void handleCreateCategorySubmit(event);
    });
    el.newCategoryImageFile.addEventListener("change", () => {
      void handleImageFileUpload(el.newCategoryImageFile, el.newCategoryImage, el.addCategoryError, "фон категории");
    });
    el.newCategoryBannerFile.addEventListener("change", () => {
      void handleImageFileUpload(el.newCategoryBannerFile, el.newCategoryBanner, el.addCategoryError, "баннер категории");
    });

    /* Settings / appearance */
    el.settingsForm.addEventListener("submit", (event) => {
      void handleSaveSettings(event);
    });
    el.settingsForm.addEventListener("input", updateSettingsDirtyUi);
    el.settingsForm.addEventListener("change", updateSettingsDirtyUi);
    el.resetSettings.addEventListener("click", () => {
      void handleResetSettings();
    });
    el.settingsMainBgFile.addEventListener("change", () => {
      void handleImageFileUpload(el.settingsMainBgFile, $id("settings-main-bg"), el.settingsFormError, "фон приложения");
    });
    el.settingsBodyFontFile.addEventListener("change", () => {
      void handleFontFileUpload(
        el.settingsBodyFontFile,
        $id("settings-body-font-url"),
        $id("settings-body-font-label"),
        el.settingsFormError,
        "шрифт текста",
      );
    });
    el.settingsHeadingFontFile.addEventListener("change", () => {
      void handleFontFileUpload(
        el.settingsHeadingFontFile,
        $id("settings-heading-font-url"),
        $id("settings-heading-font-label"),
        el.settingsFormError,
        "шрифт заголовков",
      );
    });

    /* Preview */
    el.toggleUserPreview.addEventListener("click", () => {
      void togglePreview();
    });

    /* Delegated actions & bot uploads */
    document.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const botBtn = target.closest("[data-bot-upload-target]");
      if (botBtn) {
        event.preventDefault();
        void startBotUpload(botBtn);
        return;
      }
      const actionEl = target.closest("[data-action]");
      if (actionEl) void handleActionClick(actionEl, event);
    });

    /* Window-level extras */
    const onForeground = () => {
      if (state.sessionExpired) return;
      if (state.viewMode === "locked" && !state.hasAccess) {
        void autoProbeAccess();
        return;
      }
      if (state.viewMode === "app" && Object.keys(state.pendingBotUploads).length) {
        void pollPendingBotUploads();
      }
      if (state.viewMode === "app") maybeRefreshPostingOnReturn();
    };
    window.addEventListener("focus", onForeground);
    document.addEventListener("visibilitychange", () => {
      logDebug("visibilitychange", { state: document.visibilityState });
      if (document.visibilityState === "visible") onForeground();
    });
    window.addEventListener("pageshow", () => {
      onForeground();
    });

    /* Keyboard shortcut: "/" focuses search */
    document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (!el.modalRoot.classList.contains("hidden")) return;
      if (state.viewMode !== "app" || !state.hasAccess) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) {
        return;
      }
      event.preventDefault();
      void focusGlobalSearch();
    });
  }

  /* ------------------------------------------------------------------ *
   * Swipe-back gesture on category page
   * ------------------------------------------------------------------ */
  function bindSwipeBackNavigation() {
    if (document.body.dataset.swipeBound === "1") return;
    const interactiveSelector =
      "button, a, input, textarea, select, label, .tag-chip, .star-btn, .editor-card, .modal-card, [data-action]";

    document.addEventListener(
      "touchstart",
      (event) => {
        state.swipeBackGesture = null;
        if (state.route?.name !== "category" || state.sessionExpired) return;
        if (!el.modalRoot.classList.contains("hidden")) return;
        const target = event.target;
        if (target instanceof Element && target.closest(interactiveSelector)) return;
        const touch = event.touches?.[0];
        if (!touch) return;
        state.swipeBackGesture = {
          startX: touch.clientX,
          startY: touch.clientY,
          active: true,
          decided: false,
        };
      },
      { passive: true, capture: true },
    );

    document.addEventListener(
      "touchmove",
      (event) => {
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
        if (dx > 18 && Math.abs(dx) > Math.abs(dy)) gesture.decided = true;
      },
      { passive: true, capture: true },
    );

    document.addEventListener(
      "touchend",
      (event) => {
        const gesture = state.swipeBackGesture;
        state.swipeBackGesture = null;
        if (!gesture || !gesture.active) return;
        if (state.route?.name !== "category" || state.sessionExpired) return;
        if (!el.modalRoot.classList.contains("hidden")) return;
        const touch = event.changedTouches?.[0];
        if (!touch) return;
        const dx = touch.clientX - gesture.startX;
        const dy = touch.clientY - gesture.startY;
        if (dx >= 72 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          logDebug("swipe-back");
          void goBackFromCategory();
        }
      },
      { passive: true, capture: true },
    );

    document.body.dataset.swipeBound = "1";
  }

  /* ------------------------------------------------------------------ *
   * Init
   * ------------------------------------------------------------------ */
  function init() {
    hydrateIcons();
    bindModal();
    bindDebugLogging();
    bindSwipeBackNavigation();
    bindStaticEvents();
    updateDebugLogUi();
    el.appBgImg?.addEventListener("error", () => {
      el.appBgImg.classList.remove("is-visible");
      logDebug("app-bg-image-error");
    });
    el.botUploadsList?.replaceChildren();
    updateDocumentTitle();
    boot();
  }

  init();
})();
