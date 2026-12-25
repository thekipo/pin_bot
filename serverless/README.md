# PinBot Serverless (Telegram Serverless)

Перенос PinBot Mini App на [Telegram Serverless](https://core.telegram.org/bots/serverless):
статика и API живут на `https://app7681611405.tgcloud.ai/`, база — управляемая
SQLite платформы, исходники запускаются в V8-изоляте через `@tgcloud/cli`.
Исходное Python-приложение (`app/`, `run.py`, `tests/`) остаётся в репозитории
нетронутым и продолжает работать как раньше.

## Что где

| Путь | Что это |
|---|---|
| `tgcloud/schema.js` | Схема БД: `categories`, `items`, `favorites`, `item_views`, `item_click_events`, `settings_kv`, `assets`, `bot_upload_requests`, `channel_posts` |
| `tgcloud/lib/` | Общие модули: `config`, `defaults`, `util`, `base64`, `errors`, `auth`, `validation`, `settings`, `repo`, `assets`, `legacy`, `cleanup`, `botname`; постинг: `channelPosts`, `postingFlow`, `postingPanels`, `postText`, `postTime`, `postingRules` |
| `tgcloud/endpoints/` | 26 endpoint'ов (`POST /api/<name>`): 24 навигации + `startPostFlow` и `listChannelPosts` для админ-постинга; контракт — в [docs/PORT-SPEC.md](docs/PORT-SPEC.md) §6 |
| `tgcloud/handlers/message.js` | `/start`, `/post`, `/posts`, deep-link `upload_<token>` (загрузка от админа), deep-link `post_<offset>` / `post_open_<id>` (постинг) |
| `tgcloud/handlers/callback_query.js` | Кнопки постинга в личном чате админа (`p:*`) |
| `tgcloud/tasks/cleanup.js` | Cron-задача (`*/30 * * * *` UTC): истечение заявок на загрузку, очистка сирот, неиспользуемых ассетов и старых постов |
| `tgcloud/tasks/publishPosts.js` | Cron-задача (`* * * * *` UTC) + точный enqueue: публикация запланированных постов в канал |
| `public/` | Mini App: `index.html`, `app.js`, `styles.css`, локальные шрифты Manrope, локальный SortableJS; у админа вкладка «Постинг» |
| `scripts/export_legacy.py` | Экспорт `pinbot.db` → `seed/legacy-data.json` (read-only, идемпотентно) |
| `scripts/initdata.py` | Подпись `initData` тестовым ботом для локальных проверок |
| `tests/harness.py` | Вызов endpoint'ов через cloud `/run` + HTTPS-клиент |
| `tests/e2e_api.py` | E2E API-тесты на реальной облачной БД (импорт seed, роли, CRUD, избранное/просмотры/статистика, ассеты, bot-upload, cleanup, export/import) |
| `tests/posting_unit.mjs` | Юнит-тесты чистых модулей постинга (`postText`, `postTime`, `postingRules`), запуск: `node serverless/tests/posting_unit.mjs` |
| `seed/legacy-data.json` | Снимок данных старого приложения для переноса |
| `docs/PORT-SPEC.md`, `docs/tgcloud-sdk.md` | Спецификация порта и справочник SDK |

## Отличия от Python-версии

- **Ассеты в БД, а не на диске.** Загрузки валидируются по magic bytes и
  заголовкам (размеры/кадры), хранятся как BLOB в `assets` и адресуются как
  `asset://<32 hex>`. Фронтенд получает их через `getAsset` (data URL) и держит
  в памяти; поля форм и БД хранят короткий `asset://`-URL. Внешние `https://`
  ссылки по-прежнему разрешены.
- **Лимит одного ассета — 1 МБ** (1 000 000 байт): платформа не хранит одно
  значение SQLite больше 1 048 576 байт, а ответ endpoint'а ограничен ~2 МиБ.
  Фронтенд сжимает большие изображения на клиенте (canvas → WebP/JPEG, цель
  ≤ 0,9 МБ); шрифты больше лимита отклоняются с понятной ошибкой. HEIC/HEIF и
  TIFF не поддерживаются (нет ImageMagick) — ошибка с подсказкой сохранить в
  JPG/PNG.
- **Нет файловой системы и `setTimeout`.** Периодическая уборка — задача
  `cleanup` по cron; всё, что «позже», — задача.
- **Авторизация.** Платформа сама проверяет `initData` и передаёт
  `ctx.initData`; endpoint'ы дополнительно проверяют форму `user` и роли
  (админ/подписчик). Токен бота модулям недоступен.
- **Ошибки.** Вместо HTTP-кодов FastAPI — `EndpointError` с
  `parameters.status` и `parameters.code`; фронтенд сохраняет прежнюю обработку
  `401` (сессия устарела), `403`, `404`, `422`.
- **Секреты.** В коде только несекретная конфигурация (`tgcloud/lib/config.js`:
  `adminIds`, `channelId`, `webappUrl`, лимиты). Учётные данные CLI лежат в
  `serverless/.tgcloud/` и в git не попадают.

## Деплой

```bash
cd serverless
# первичная привязка проекта (уже сделана; токен CLI — BotFather → Serverless → CLI Access)
# npx tgcloud login
npx tgcloud status          # что отличается от локального снапшота
npx tgcloud push            # модули + статика + расписания + webhook
npx tgcloud migrate --yes   # только при изменениях схемы; деплой сам БД не трогает
npx tgcloud webhook         # должен быть "in sync"
```

Live-адрес: `https://app7681611405.tgcloud.ai/` (бот `@OnlyDostup_bot`).
После `push` проверь, что `npx tgcloud webhook` показывает `in sync`, а
`GET /` отдаёт актуальный `index.html` и заголовки безопасности.

Кнопка меню бота настроена на открытие Mini App (`setChatMenuButton`,
`web_app: https://app7681611405.tgcloud.ai/`); также `/start` присылает кнопку
«Открыть навигацию». `X-Content-Type-Options: nosniff` платформа добавляет сама
(в `tgcloud.jsonc` этот заголовок выставлять нельзя — `push` его отклоняет).

## Постинг в канал (админ)

Админ (`adminIds`) создаёт и публикует посты в канал `CONFIG.channelId` прямо из
личного чата с ботом:

- **Вход:** `/post` в боте, `/posts` — список постов, либо вкладка «Постинг» в
  админ-разделе Mini App. Вкладка вызывает `startPostFlow` (передаёт смещение
  часового пояса устройства в минутах от UTC) и открывает бота ссылкой
  `https://t.me/<бот>?start=post_<offset>`; из списка в Mini App открывается
  пост (`post_open_<id>`). В боте время планирования вводится в часовом поясе
  поста; по умолчанию — UTC+3 (`CONFIG.postingDefaultTzOffsetMinutes`).
- **Сценарий:** тип медиа (фото/видео/анимация/без медиа) → текст → до 5
  inline-кнопок (текст, URL, цвет `primary`/`success`/`danger` или без) →
  предпросмотр (то же сообщение, что уйдёт в канал) → «Опубликовать» /
  «Запланировать» (быстрый выбор или `ДД.ММ.ГГГГ ЧЧ:ММ`). Текст можно прислать
  готовым HTML (`<b>`, `<i>`, `<u>`, `<s>`, `<a href>`, `<code>`, `<pre>`,
  `<blockquote>`, `<tg-emoji emoji-id="…">`) или обычным текстом с форматированием
  Telegram — форматирование из `message.entities` конвертируется в HTML. Ввод
  валидируется (теги, атрибуты, ссылки, лимиты); невалидный HTML отклоняется.
  Доступны отмена, «Повторить» для `failed` и отключение уведомления.
- **Публикация:** `publishPosts` запускается cron `* * * * *` (UTC) и точным
  enqueue для целей в пределах 24 ч. Строка атомарно захватывается
  `scheduled → publishing`, поэтому cron и точный запуск не публикуют дважды.
  Автоповторов нет: ошибка → `failed` + уведомление админу с кнопками
  «Повторить»/«Отменить». Зависшие `publishing` старше 5 минут возвращаются в
  `scheduled`/`failed` при следующем запуске. Ссылка на пост:
  `https://t.me/<канал>/<message_id>`.
- **Премиум-эмодзи:** бот может отправлять кастомные эмодзи, если у **владельца
  бота** активна подписка Telegram Premium (дополнительный username на Fragment
  не требуется). Если Telegram всё же заменил их обычными, в панели показывается
  предупреждение, а сообщение уходит с fallback-эмодзи.
- **Хранение и лимиты:** таблица `channel_posts`; `cleanup` удаляет черновики и
  отменённые старше 24 ч, `failed` — старше 30 дней; `published` и `scheduled`
  не трогает. Лимиты — `CONFIG.posting*`: текст 4096 / подпись 1024 (в единицах
  UTF-16), кнопки 5 × 64 символа, URL 2000, планирование от 60 с и до 365 дней.
- **Проверка:** `node serverless/tests/posting_unit.mjs`; вручную — `/post` в
  личном чате с ботом (предпросмотр, публикация, планирование).

## Перенос данных

```bash
# 1. Экспорт из старой базы (read-only; pinbot.db не изменяется)
.venv/bin/python serverless/scripts/export_legacy.py
# 2. Импорт в облако (админ 502176948; confirm=replace — деструктивная замена)
.venv/bin/python - <<'PY'
import json, sys
sys.path.insert(0, 'serverless/tests')
from harness import run_endpoint
seed = json.load(open('serverless/seed/legacy-data.json'))
print(run_endpoint('importLegacy', {**seed, 'confirm': 'replace'}))
PY
```

`importLegacy` сначала валидирует весь payload и только потом удаляет и
вставляет строки; id категорий/пунктов/кликов и timestamps сохраняются.
Транзакций в SDK нет: при сбое БД посреди вставки возможна частичная загрузка —
восстановление повторным `importLegacy` из seed или бэкапа `exportData`.

Текущий seed: 3 категории, 3 пункта, 1 избранное, 2 просмотра, 3 клика,
39 настроек. Загруженных ассетов в нём нет.

### Бэкап и восстановление: важное ограничение по ассетам

`exportData` (админ) отдаёт контент/настройки, `asset_urls` (используемые
`asset://`) и метаданные `assets` (`{id, mime, kind, size, name}`), но **не
байты**. `importLegacy` по контракту удаляет таблицу `assets` и не умеет
восстанавливать ассеты из `asset_urls`/`assets` (в payload их просто нет).

Поэтому:

- `exportData` → `importLegacy` — **полный бэкап только для контента без
  загруженных ассетов** (как текущий seed). Если в категориях/пунктах/настройках
  есть `asset://`, после такого восстановления ссылки останутся, а `getAsset`
  начнёт отвечать `Asset not found` — картинки/шрифты придётся загрузить заново
  и перепривязать в админке.
- Для полного бэкапа с ассетами сохрани отдельно байты: для каждого элемента
  `exportData().assets` вызови `getAsset({id})` (или `{url: 'asset://<id>'}`) и
  сохрани `data_url`/`base64` + `mime/name`. Восстановление: `importLegacy`
  восстанавливает контент и id, затем каждый ассет загружается заново через
  `uploadAsset`, после чего нужно заменить старые `asset://<id>` на новые в
  категориях/пунктах/настройках (`updateCategory`/`updateItem`/`updateSettings`).
  Автоматического ремаппинга в текущей версии нет.
- `exportData` не включает неиспользуемые (сиротские) ассеты в `asset_urls`, но
  перечисляет их в `assets`; после `importLegacy` они тоже удаляются.

Этот сценарий проверен независимым аудитом (finding Medium): потеря касается
только ассетов, для текущего seed (0 ассетов) перенос и восстановление точны.

## Тесты и проверка

```bash
# Полный E2E API на реальной облачной БД (через /run; БД в конце
# восстанавливается из seed). Идёт долго: manage /run ограничен по частоте
# (~10–20 вызовов/мин), harness ждёт retry_after и повторяет запросы.
.venv/bin/python -u serverless/tests/e2e_api.py

# Один тест (перед ним и после него seed переимпортируется):
.venv/bin/python -u serverless/tests/e2e_api.py -k assets
.venv/bin/python -u serverless/tests/e2e_api.py -k "categories and items"

# Отдельные проверки
.venv/bin/python serverless/tests/harness.py exportData '{}'
.venv/bin/python serverless/scripts/initdata.py --user-id 502176948 --header
```

**Важно:** запускай suite **по одному**: каждый тест делает `importLegacy`
(`confirm=replace`), который удаляет все строки, поэтому параллельный запуск
(или параллельный `tgcloud run` с мутацией) ломает соседний тест. Фикстуры для
загрузок (boundary 980 000 Б, oversized 1 050 000 Б, huge.png, fake.heic)
генерируются скриптом в `/tmp/pinbot-sl` — внешние файлы не нужны.

Проверка фронтенда без реального Telegram: локальный mock-сервер (или
проксирование `/api/*` на cloud `/run`), Playwright и браузер с подставленным
`#tgWebAppData` — так проходит реальный `telegram-web-app.js`, CSP и весь UI.
Готового mock-сценария в репозитории нет: артефакты прошлых прогонов жили в
`/tmp` и не пережили перезагрузку; при необходимости соберите заглушку заново
по контракту из `docs/PORT-SPEC.md` §6.

### Важно про HTTPS-авторизацию

Платформа проверяет `initData`, выпущенный Telegram, и отклоняет синтетически
подписанные `Authorization: TMA ...` с `401 Unauthorized` (проверены разные
кодировки заголовка, `auth_date`, `signature`, токены тестового/продакшн-бота и
CLI-токен; сам подписант сверен с Python-валидатором старого приложения).
Поэтому:

- автоматические API-тесты идут через cloud `/run` (как `npx tgcloud run`) —
  платформенная проверка `initData` там обходится, код и БД настоящие;
- живую Mini App в браузере проверяем с проксированием `/api/*` на `/run`;
- финальную проверку входа **нужно сделать из настоящего Telegram** (открыть
  Mini App у `@OnlyDostup_bot`): реальный клиент присылает валидный `initData`,
  и платформа должна его принять. Если вход из Telegram не работает — смотреть
  привязку приложения к боту (`npx tgcloud webhook`) и токен бота.

## Ограничения и остаточные риски

- `initData` можно переиспользовать в пределах сессии Telegram; платформа сама
  проверяет срок/подпись, наш код полагается на неё (плюс собственная проверка
  формы `user`).
- Кэш подписки — `cache` платформы (может терять значения): при потере будет
  лишний `getChatMember`; негативный кэш 5 с, троттлинг `refresh` 2 с на
  пользователя.
- `getAsset` доступен любому аутентифицированному пользователю (нужен экрану
  блокировки для фона/шрифтов); id ассетов — случайные 128-битные, но не
  являются секретом от других пользователей Mini App.
- Нет общей rate-limit-защиты endpoint'ов; есть точечные (кэш подписки,
  троттлинг `refresh`, дедупликация кликов 5 с, лимиты размеров).
- `importLegacy` без транзакции (см. выше); `exportData` не включает байты
  ассетов.
- Реальная доставка обновлений бота и валидация `initData` в Telegram зависят
  от платформы; webhook после `push` проверять через `npx tgcloud webhook`.
