// Default UI/content settings. Identical keys and defaults to the Python app
// (app/db.py DEFAULT_APP_SETTINGS) so the existing content and Mini App
// contract carry over unchanged.

export const DEFAULT_APP_SETTINGS = {
  app_title: 'Навигация канала',
  locked_title: 'Доступ закрыт',
  locked_text: 'Мы не видим вас среди участников канала.',
  join_button_text: 'Вступить в канал',
  recheck_button_text: 'Я вступил',
  categories_title: 'Категории',
  item_count_label: 'Пунктов',
  items_section_title: 'Пункты',
  favorites_button_text: 'Избранное',
  favorites_back_text: 'Назад',
  favorites_title_text: 'Избранные пункты',
  favorites_empty_text: 'Вы еще не добавили пункты в избранное.',
  back_to_categories_text: '← Назад к категориям',
  tag_filters_title: 'Подборки по тегам',
  tag_all_text: 'Все',
  body_font_choice: 'manrope',
  body_font_label: '',
  body_font_url: null,
  heading_font_choice: 'manrope',
  heading_font_label: '',
  heading_font_url: null,
  category_not_found_text: 'Категория не найдена',
  category_banner_empty_text: 'Баннер не задан. Рекомендовано 1600x600 (8:3)',
  category_description_empty_text: 'Описание не указано',
  item_description_empty_text: 'Без описания',
  no_items_filtered_text: 'Пока нет пунктов по выбранному тегу',
  category_card_photo_hint_text: 'Фон: wide 16:9, tile 1:1',
  item_photo_hint_text: 'Нужно фото 3:4',
  progress_label_text: 'Прогресс',
  progress_page_title_text: 'Прогресс чтения',
  progress_page_meta_text: 'Вы просмотрели {viewed} из {total} пунктов',
  progress_card_meta_text: 'Прогресс: {viewed}/{total}',
  show_progress_enabled: true,
  show_tags_enabled: true,
  admin_toggle_text: 'Админ-режим',
  admin_title: 'Управление',
  create_category_button_text: 'Добавить категорию',
  create_item_button_text: 'Добавить пункт',
  main_background_image: null,
};

export const BOOL_SETTING_KEYS = new Set(['show_progress_enabled', 'show_tags_enabled']);

export const SETTINGS_ASSET_FIELDS = ['main_background_image', 'body_font_url', 'heading_font_url'];

// Settings accepted from AppSettingsUpdate (all optional in a PATCH-like call).
export const SETTINGS_TEXT_FIELDS = [
  'app_title',
  'locked_title',
  'locked_text',
  'join_button_text',
  'recheck_button_text',
  'categories_title',
  'item_count_label',
  'items_section_title',
  'favorites_button_text',
  'favorites_back_text',
  'favorites_title_text',
  'favorites_empty_text',
  'back_to_categories_text',
  'tag_filters_title',
  'tag_all_text',
  'body_font_label',
  'heading_font_label',
  'category_not_found_text',
  'category_banner_empty_text',
  'category_description_empty_text',
  'item_description_empty_text',
  'no_items_filtered_text',
  'category_card_photo_hint_text',
  'item_photo_hint_text',
  'progress_label_text',
  'progress_page_title_text',
  'progress_page_meta_text',
  'progress_card_meta_text',
  'admin_toggle_text',
  'admin_title',
  'create_category_button_text',
  'create_item_button_text',
];

export const SETTINGS_CHOICE_FIELDS = ['body_font_choice', 'heading_font_choice'];
export const SETTINGS_BOOL_FIELDS = ['show_progress_enabled', 'show_tags_enabled'];
export const SETTINGS_NON_NULL_FIELDS = [
  ...SETTINGS_TEXT_FIELDS,
  ...SETTINGS_CHOICE_FIELDS,
  ...SETTINGS_BOOL_FIELDS,
];

export const BOOL_TRUE_VALUES = new Set(['1', 'true', 'yes', 'on', 'y', 't']);
export const BOOL_FALSE_VALUES = new Set(['0', 'false', 'no', 'off', 'n', 'f', '']);
