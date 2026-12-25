# AGENTS.md — памятка для AI-агентов по PinBot

Читай этот файл перед любой задачей в репозитории. Если работаешь внутри
`serverless/`, сначала прочитай ещё и [`serverless/AGENTS.md`](serverless/AGENTS.md) —
там правила платформы Telegram Serverless и SDK (модули, БД, tasks, деплой);
он дополняет этот файл и имеет приоритет для `serverless/`.

## Что это за проект

PinBot — Telegram Mini App «навигация по полезным постам» + бот. В репозитории
две реализации:

| Реализация | Где | Статус |
|---|---|---|
| **Serverless (боевая)** | `serverless/`: V8-изолят, управляемая SQLite, статика на `https://app7681611405.tgcloud.ai/` | Production, бот `@OnlyDostup_bot`. Сюда — изменения для пользователей |
| Python (исходная) | `app/`, `run.py`, `tests/`, `pinbot.db`, `.env` | Остаётся рабочей и нетронутой; не ломать её тесты, не менять `pinbot.db` и `.env` |

- Админ: Telegram id `502176948` (`serverless/tgcloud/lib/config.js` → `adminIds`).
- Доступ к каталогу: подписчики канала `@Voronin_PR` (`channelId`); остальные видят экран блокировки.
- Фронтенд serverless — `serverless/public/` (vanilla JS, без сборки), ходит в API только через `Telegram.WebApp.Serverless.call`.
- API serverless — 26 endpoint'ов в `serverless/tgcloud/endpoints/`: 24 навигации + `startPostFlow`/`listChannelPosts` для админ-постинга; контракт и отличия от FastAPI — в `serverless/docs/PORT-SPEC.md`.

## Карта репозитория

| Путь | Что внутри |
|---|---|
| `README.md` | Пользовательское описание, Python-версия, запуск/тесты/бэкап, раздел про serverless |
| `AGENTS.md` | Этот файл |
| `app/`, `run.py`, `tests/` | Python-версия: FastAPI + aiogram, `app/static/` — её фронтенд |
| `serverless/tgcloud/` | Код для платформы: `schema.js`, `lib/`, `endpoints/`, `handlers/`, `tasks/` |
| `serverless/public/` | Статика боевого Mini App (`index.html`, `app.js`, `styles.css`, fonts, vendor) |
| `serverless/tests/` | `harness.py` (cloud `/run` + HTTPS-клиент), `e2e_api.py` (10 E2E-тестов) |
| `serverless/scripts/` | `export_legacy.py` (read-only экспорт `pinbot.db`), `initdata.py` (подпись тестового initData) |
| `serverless/seed/legacy-data.json` | Снимок данных старого приложения = эталон облачного состояния |
| `serverless/docs/` | `PORT-SPEC.md` (контракт порта), `tgcloud-sdk.md` (справочник SDK) |
| `serverless/README.md` | Serverless: деплой, перенос данных, тесты, ограничения |
| `serverless/.tgcloud/` | Учётные данные и состояние CLI. **Gitignored; не читать, не печатать, не коммитить** |

## Документация — источник правды

- `README.md` — общее описание, Python-версия, раздел «Serverless-версия».
- `serverless/README.md` — деплой, миграция данных, тесты, ограничения и остаточные риски.
- `serverless/docs/PORT-SPEC.md` — контракт endpoint'ов (§6), маппинг фронтенда (§8), отличия и ограничения (§10).
- `serverless/docs/tgcloud-sdk.md` — SDK: db, api, fetch, cache/kv, tasks.
- `serverless/AGENTS.md` — правила платформы и деплоя.

Меняешь поведение, лимиты, контракт или команды — **в том же коммите** обнови
README/PORT-SPEC/AGENTS. Документ должен описывать реальность, а не намерения.

## Рабочий цикл (Definition of Done)

Пользователь ждёт, что результат будет **закоммичен и запушен** — не оставляй
готовую работу только в рабочей копии.

1. `git status` — проверь, что в рабочей копии нет чужих/недоделанных правок; нет ли фоновых задач, меняющих облако.
2. Делай изменения в своей зоне ответственности; не трогай чужие файлы.
3. Проверь результат (см. «Как проверять»): синтаксис, релевантные тесты; после деплоя — облачные проверки и состояние данных.
4. Обнови документацию (README/PORT-SPEC/AGENTS), если поменялись команды, лимиты или грабли.
5. `git diff` → `git add <файлы>` → коммит → `git push origin master`.
   - В коммит **не** должны попасть: `.env`, `pinbot.db*`, `serverless/.tgcloud/`, `serverless/node_modules/`, `app/static/uploads/*` (кроме `.gitkeep`), `__pycache__/`, артефакты из `/tmp`. Они в `.gitignore` — после `git add` ещё раз проверь `git status`.
   - Сообщение коммита — по-английски, кратко о сути (история: `Initial commit: PinBot Mini App`, `Security hardening, Mini App redesign and tests`).
6. После `git push`: `git status` чистый, `git log origin/master..HEAD` пуст.

Субагенты (backend/frontend/auditor) **не** коммитят, не пушут и не выходят за
свою зону; коммит, деплой и итоговую проверку делает lead. Аудитор по умолчанию
read-only. Несколько агентов не должны одновременно запускать разрушительные
облачные проверки (см. ниже).

## Как проверять

### Python-версия (локально, без сети)

```bash
.venv/bin/python -m pytest -q      # 33 теста: временная БД, Telegram замокан
```

Python 3.13 venv в `.venv`. Поднимать сервер без нужды не нужно; `DEV_MODE=true`
работает только с loopback. `.env` не редактировать. Старая БД `pinbot.db` —
локальный read-only источник; `serverless/scripts/export_legacy.py` её не меняет.

### Serverless: синтаксис, деплой, вебхук

```bash
node --check serverless/public/app.js
cd serverless
npx tgcloud status        # локальная ревизия vs облако; ожидается "Working directory clean"
npx tgcloud push          # модули + статика + расписания + webhook; схему БД НЕ меняет
npx tgcloud webhook       # ожидается "in sync with your deployed handlers"
npx tgcloud tasks         # очередь и расписания (cleanup: */30 * * * * UTC)
```

- Менял `serverless/tgcloud/schema.js` → `npx tgcloud migrate --yes`; `push` только сообщит о расхождении.
- `push` без аргументов деплоит расписания; блок `"schedules"` в `tgcloud.jsonc` — полный набор (убрал из блока = удалил расписание).
- После `push` проверь live-адрес: `curl -sI https://app7681611405.tgcloud.ai/` (200 + CSP/Referrer-Policy/Permissions-Policy) и что `index.html` отдаёт актуальную версию статики.
- `X-Frame-Options` не добавлять (Telegram открывает Mini App в iframe). `X-Content-Type-Options` платформа добавляет сама; в `tgcloud.jsonc` его выставлять нельзя — `push` отклоняет.
- Изменил `app.js`/`styles.css`/`index.html` — бампни версию в query (`?v=…`) в `index.html`, иначе Telegram закеширует старую статику.

### Serverless: E2E API на реальной облачной БД

```bash
.venv/bin/python -u serverless/tests/e2e_api.py               # полный прогон, 20+ минут
.venv/bin/python -u serverless/tests/e2e_api.py -k assets
.venv/bin/python -u serverless/tests/e2e_api.py -k "categories and items"
.venv/bin/python serverless/tests/harness.py exportData '{}'  # точечный вызов
```

- **Строго по одному.** Каждый тест делает `importLegacy(confirm=replace)` и сносит все строки: параллельный запуск, параллельный `tgcloud run` с мутацией или активное использование бота пользователем ломают тест и данные. Перед запуском убедись, что никто не работает в облаке; после — восстанови seed и сверь состояние.
- `/run` ограничен ~10–20 вызовами/мин; harness ждёт `RATE_LIMITED` и повторяет. Полный прогон долгий — не запускай без необходимости.
- E2E сам импортирует seed до/после и сам генерирует фикстуры загрузок в `/tmp/pinbot-sl`; внешние файлы не нужны.
- Разрушительная проверка = бэкап/фиксация состояния → проверка → восстановление. После любых разрушительных действий сверь облако с seed: `exportData` → `categories=3`, `items=3`, `favorites=1`, `item_views=2`, `item_click_events=3`, `settings` совпадают, `assets=0`, порядок категорий `[3,1,2]`.
- `/tmp` эфемерен (перезагрузка машины его чистит): важные отчёты, скрипты и скриншоты не оставляй только в `/tmp` — сохраняй в репозиторий или в итоговый отчёт.

### Реальный вход в Mini App

- Синтетически подписанный `initData` платформа по HTTPS отклоняет (`401 Unauthorized`), поэтому автоматические API-тесты идут через cloud `/run` (как `npx tgcloud run`), а не через HTTPS.
- Реальный вход проверяется только из Telegram: попроси пользователя открыть `@OnlyDostup_bot` → «Открыть навигацию» (или `/start`); ожидается каталог из 3 категорий. **Подтверждено пользователем 22.12.2026 — каталог открывается.**
- В браузере без Telegram UI проверяй через Playwright с mock-сервером или проксированием `/api/*` на cloud `/run`; в проде фронтенд ходит только через `Serverless.call`.
- `harness.call()` (HTTPS) с синтетическим initData вернёт 401 — это ожидаемо, не баг; для тестов используй `run_endpoint`/`run_module`.
- Пример прямого вызова endpoint'а в облаке:
  `cd serverless && npx tgcloud run endpoints/getMe '{}' --ctx '{ initData: { user: { id: 502176948 } } }'`.

## Критичные факты и грабли

### Платформа и лимиты

- Одно значение SQLite ≤ 1 048 576 Б → **лимит одного ассета 1 000 000 Б** (`CONFIG.maxAssetBytes`); ответ endpoint'а ≤ ~2 МиБ. Фронтенд сжимает большие изображения (canvas → WebP/JPEG, цель ≤ 0,9 МБ); шрифты больше лимита отклоняются с понятной ошибкой; HEIC/HEIF и TIFF не поддерживаются (нет ImageMagick).
- Загруженные файлы хранятся в таблице `assets` как BLOB и адресуются `asset://<32hex>`; фронтенд получает их через `getAsset` (data URL) и кэширует в памяти. Внешние `https://` URL разрешены. Не сохраняй `data:` как значение в БД.
- В модулях `tgcloud/` нет файловой системы, `setTimeout` и npm-пакетов: только `sdk` и относительные импорты с `.js`. «Позже» = `tasks.enqueue`; периодика = `schedules` (UTC, cron из 5 полей); задача выполняется максимум один раз, без автоповторов.
- `initData` проверяет платформа (`ctx.initData`); наш код проверяет форму `user` и роли (админ/подписчик). Токен бота модулям недоступен. Секреты — только в `serverless/.tgcloud/` (gitignored).
- Кэш подписки — `cache` платформы (может теряться): TTL 300 с, негативный 5 с, `refresh` не чаще 2 с. Быстрое разблокирование после вступления — `getMe` с `refresh` (фронтенд вызывает `/api/me?refresh=1`).
- У платформы нет транзакций в SDK: `importLegacy` (delete → insert) и многошаговые удаления при сбое БД могут оставить частичное состояние — лечится повторным импортом seed/бэкапа.

### Данные

- Эталон облака = `serverless/seed/legacy-data.json`: 3 категории, 3 пункта, 1 избранное, 2 просмотра, 3 клика, 39 настроек, 0 ассетов. Старое `pinbot.db` — локальный источник, read-only.
- `importLegacy` — деструктивная замена (`confirm: "replace"`), только админ.
- **`exportData` не содержит байты ассетов**, а `importLegacy` не восстанавливает их: `exportData` → `importLegacy` — полный бэкап только для контента без `asset://`. При наличии ассетов ссылки останутся, а `getAsset` начнёт отвечать `Asset not found`. Полный бэкап: сохранить байты каждого ассета через `getAsset` + `mime/name`, после импорта загрузить заново через `uploadAsset` и перепривязать URL (автоматического ремаппинга нет). Процедура — в `serverless/README.md` → «Бэкап и восстановление». Известное ограничение Medium; для текущего seed (0 ассетов) не проявляется.
- После миграции/экспорта проверяй, что внешние URL остались `https://…` (был баг нормализации, где `https://` превращался в `https//`; исправлен, покрыт тестами).

### Бот и вебхук

- `serverless/tgcloud/handlers/message.js`: `/start`, `/post`, `/posts`, deep-link `upload_<token>` (загрузка фото/документа админом через бота), deep-link `post_<offset>` / `post_open_<id>`; `handlers/callback_query.js` — кнопки постинга (`p:*`). `allowed updates` включают `message` и `callback_query`. Менял handler → `push`, затем `npx tgcloud webhook` = in sync.
- Кнопка меню бота настроена на Mini App (`setChatMenuButton`); URL — `CONFIG.webappUrl`. Сменится домен — обновить `webappUrl` и кнопку.
- `serverless/.tgcloud/test-bot-token` — тестовый бот; не путать с продовым, не печатать.

### Постинг в канал

- Админ-постинг живёт в `lib/postingFlow.js`, `postingPanels.js`, `channelPosts.js`, `postText.js`, `postTime.js`, `postingRules.js`, `endpoints/startPostFlow.js`, `listChannelPosts.js`, `tasks/publishPosts.js`, таблица `channel_posts`. Полное описание — `serverless/README.md` → «Постинг в канал».
- Запуск: `/post` в личном чате бота или вкладка «Постинг» в Mini App (deep-link `?start=post_<tz_offset_minutes>`). Время планирования — в часовом поясе поста (по умолчанию UTC+3).
- `publishPosts` — cron `* * * * *` UTC + точный enqueue; захват `scheduled → publishing` атомарный, двойной публикации нет; автоповторов нет, `failed` лечится кнопкой «Повторить».
- **Премиум-эмодзи:** бот может отправлять кастомные эмодзи, если у **владельца бота** активна подписка Telegram Premium; username на Fragment для этого не нужен. Если Telegram заменил эмодзи обычными, панель показывает предупреждение (`emojiStripped`).

### Фронтенд (`serverless/public/`)

- Без сборки. Никаких inline-скриптов и inline-обработчиков; CSP в `tgcloud.jsonc` (script-src только self + telegram.org). XSS-безопасность: DOM через `textContent`/экранирование, ссылки только http(s), картинки — https/`asset://`/локальные, `rel="noopener noreferrer"`.
- Ассеты: `safeAssetUrl`/`assetCache`, поля форм хранят `asset://`, перед рендером — предзагрузка через `getAsset`. Не ломай маппинг путей `/static/...` → `/...` и `resolveEndpointCall` (в нём был баг с токеном bot-upload).
- Кнопки «Назад» (`#back-to-categories`, `#favorites-back`) уже имеют SVG-стрелку; настраиваемый текст прогоняется через `backLabelText()`, которая срезает ведущие стрелки (`←`, `⬅`, …), иначе получится две стрелки. В БД/seed значение по-прежнему legacy `← Назад к категориям` — это нормально.
- Аватар в шапке: `setUserUi()` берёт `photo_url` из `getMe` (сервер отдаёт `ctx.initData.user.photo_url` только https) или из `Telegram.WebApp.initDataUnsafe.user.photo_url`, проверяет через `safeAvatarUrl()` (только https) и при ошибке/отсутствии показывает инициал. CSP `img-src https:` это разрешает.
- Drag&drop категорий (SortableJS fallback): тянется за карточку/строку целиком (`filter` исключает кнопки, `preventOnFilter: false`), ghost следует за указателем 1:1. **Не возвращай `transition`/`transform` на `.category-card` для ghost** (`.sortable-fallback`/`.sortable-drag` должны иметь `transition: none !important`; `.sortable-chosen:not(.sortable-fallback)` обнуляет hover/active-трансформ) — иначе карточка отстаёт от пальца. Порядок для API собирай только по `.category-card[data-category-id]` / `.admin-cat-row[data-category-id]`: внутри карточек/строк есть кнопки с тем же `data-category-id` (раньше уходили дубли). Клик после drag гасится `state.justDragged` в `handleActionClick`. Пункты внутри категории по-прежнему тянутся только за ручку `.item-drag-handle`.
- Валидация картинок/шрифтов на сервере — по magic bytes и заголовкам, без полного декодирования; EXIF не вычищается (осознанно, загрузка только админом). Битый файл с валидным заголовком может сохраниться и не отрисоваться.

## Что уже проверено (на 23.12.2026)

- Python-версия: `pytest` — **33/33**.
- Serverless: ревизия **7**, 40 модулей, `tgcloud status` — clean, webhook `in sync`, расписание `cleanup` включено, очередь пуста; статика и заголовки отдаются.
- E2E API: 10 тестов, при последовательном запуске проходят все (полный прогон ранее дал 8/10 только из-за параллельного запуска другим агентом; оба упавших теста прошли изолированно). На rev7 точечно перепройдены `-k "auth and roles"` (включая `getMe.photo_url`) и `-k "categories and items"` — PASS, seed восстановлен.
- Независимый аудит (read-only): нет открытых High/Critical. Во время аудита исправлены и проверены в rev5: нормализация URL с `:`, отсутствующий экспорт `endpointError` в `lib/auth.js`, маппинг токена bot-upload во фронтенде, удалены dev-probe endpoint'ы, лимит ассета снижен до 1 МБ под ограничение SQLite.
- Проверено аудитом: матрица ролей 71/71, mock-E2E UI 125 проверок (включая XSS), граница 1 000 000/1 000 001 Б, TTL очистки, backup/restore 8/8, реальный запуск Mini App из Telegram (подтверждён пользователем).
- UI-правки 23.12.2026 (rev6–7): одна стрелка у «Назад», аватар из Telegram `photo_url` с фолбэком на инициал, drag&drop категорий за карточку/строку с tracking 1:1 и уникальным payload. Независимая проверка (свой mock + Playwright, live rev7): **438/438** (back+avatar 186, desktop drag 160, touch 58, XSS/CSP 34), 0 pageerror/CSP-нарушений; проверка lead: 29/29 (включая admin-строки, item-drag, swipe-скролл, фолбэки аватара). Живой хэш `app.js` совпал с локальным; данные облака = seed.
- Остаточные Low-риски: валидация изображений без декодирования; отсутствие транзакций; `getAsset` доступен любому аутентифицированному (нужен экрану блокировки); мелкие parity-отличия (хвостовой `/` у bare-host URL, лимиты длины в UTF-16 vs code points); `/favicon.ico` 404; неограниченные по размеру `exportData`/`getNavigation`/`getClickStats?full` при больших каталогах. Полный список — `serverless/README.md` → «Ограничения и остаточные риски», `PORT-SPEC.md` §10.

## Правила для агентов

- Сначала прочитай документацию (этот файл, `serverless/README.md`, `PORT-SPEC.md`), потом код.
- Работай в своей зоне; чужие файлы не правь. Несколько агентов одновременно — только с непересекающимися write-scope.
- Разрушительные операции в облаке — только после фиксации состояния, без параллельной работы пользователя/других агентов; после — сверь `exportData` с seed.
- Неясный баг платформы — воспроизведи минимальным примером через `npx tgcloud run` и зафиксируй факт в README (как лимит 1 МБ и 401 для синтетического initData).
- Финальный ответ пользователю (по-русски): что сделано, что проверено (числа/ревизия/ссылки), что осталось и какие ограничения. Ссылки на файлы — абсолютными путями в markdown.
- Не забывай `git commit` + `git push origin master` (см. «Рабочий цикл»).
