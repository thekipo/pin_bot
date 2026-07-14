# PinBot Mini App

Telegram-бот + Mini App для визуальной навигации по постам канала.

## Что умеет проект

- Доступ к Mini App только для подписчиков канала.
- Категории с настраиваемым видом карточки:
  - `wide` (широкая)
  - `tile` (квадрат, 2 в ряд)
- Отдельная страница категории:
  - баннер
  - описание
  - список пунктов-постов
- Пункты с полями:
  - заголовок
  - описание
  - изображение
  - ссылка на пост
- Drag-and-drop сортировка:
  - категорий
  - пунктов
- Админ-режим в Mini App:
  - создание/редактирование/удаление категорий
  - создание/редактирование/удаление пунктов
  - редактирование текстов интерфейса
- Загрузка изображений файлом (не только URL).
- Автоочистка старых локальных изображений при замене/удалении (если файл больше нигде не используется).

## Технологии

- Python 3.11+
- FastAPI
- aiogram 3
- SQLite (aiosqlite)

## Структура данных (кратко)

- Категория:
  - `title`
  - `description`
  - `background_image`
  - `banner_image`
  - `card_style` (`wide`/`tile`)
- Пункт:
  - `title`
  - `description`
  - `image_url`
  - `post_url`

## Установка

1. Создай виртуальное окружение и активируй его.
2. Установи зависимости:

```bash
python -m pip install -r requirements.txt
```

3. Создай `.env`:

```bash
cp .env.example .env
```

4. Заполни `.env`:

- `BOT_TOKEN` — токен бота из BotFather
- `WEBAPP_URL` — URL Mini App (локальный для браузера или публичный для Telegram)
- `CHANNEL_ID` — `@channel_name` или `-100...`
- `ADMIN_IDS` — Telegram ID админов через запятую
- `DB_PATH` — путь к sqlite-файлу
- `HOST`, `PORT` — адрес/порт API
- `DEV_MODE` — `true`/`false`

Пример:

```env
BOT_TOKEN=...
WEBAPP_URL=http://localhost:8000
CHANNEL_ID=@your_channel
ADMIN_IDS=123456789
DB_PATH=./pinbot.db
HOST=0.0.0.0
PORT=8000
DEV_MODE=true
```

## Запуск

```bash
python run.py
```

После запуска приложение доступно по адресу:

`http://localhost:8000`

## Режимы тестирования

### 1) Локально в браузере (без Telegram)

Используй:

- `DEV_MODE=true`
- `WEBAPP_URL=http://localhost:8000`

Важно: в этом режиме Telegram initData и реальная проверка подписки не используются.

### 2) Внутри Telegram Mini App (локально, без домена)

Рабочий способ: локальный сервер + `cloudflared` quick tunnel.

Важно:

- `DEV_MODE=false` для реальной проверки подписки в Telegram.
- Нужно держать **два процесса одновременно**:
  - сервер `python run.py`
  - туннель `cloudflared tunnel --url http://localhost:8000`

#### Пошагово

1. В первом терминале запусти API:

```bash
python run.py
```

2. Во втором терминале запусти туннель:

```bash
~/.local/bin/cloudflared tunnel --url http://localhost:8000
```

3. Скопируй ссылку из строки:

`Your quick Tunnel has been created! Visit it at: https://...trycloudflare.com`

4. Обнови `.env`:

```env
WEBAPP_URL=https://...trycloudflare.com
DEV_MODE=false
```

5. В `@BotFather` настрой:

- `/setdomain` -> только домен без `https://`  
  пример: `facts-compile-norm-fiscal.trycloudflare.com`
- `/setmenubutton` -> полный URL с `https://`  
  пример: `https://facts-compile-norm-fiscal.trycloudflare.com`

6. Перезапусти только `python run.py` (туннель должен продолжать работать).

7. Открой Mini App в Telegram.

## Важное про cloudflared

- При перезапуске quick tunnel URL обычно меняется.
- Если URL изменился, обнови:
  - `WEBAPP_URL` в `.env`
  - `/setdomain`
  - `/setmenubutton`
- Если остановился `cloudflared`, ссылка сразу перестанет работать.
- Ошибки `530` / `1033` обычно означают, что туннель не запущен или уже завершился.

## Проблемы с DNS/VPN (часто)

Если видишь ошибки типа `Name or service not known` или `server misbehaving`:

1. Временно отключи VPN-интерфейс (`tun0`):

```bash
nmcli connection down tun0
```

2. Повтори команду (pip/cloudflared).

3. После настройки можно вернуть VPN:

```bash
nmcli connection up tun0
```

Проверки:

- локальный API должен отвечать:

```bash
curl http://localhost:8000
```

- туннель должен быть жив в терминале (без `Tunnel server stopped`).

## Хранение изображений

Загруженные файлы хранятся локально в:

- `app/static/uploads/`

В БД хранится путь вида:

- `/static/uploads/<filename>`

### Автоочистка файлов

При замене/удалении изображений проект удаляет старые локальные файлы, если они больше нигде не используются.

## Рекомендованные форматы изображений

- Баннер категории: `1600x600` (8:3)
- Фон карточки категории:
  - `wide`: 16:9
  - `tile`: 1:1
- Изображение пункта: `3:4` (вертикальное)
- Общий фон приложения: `1920x1080` (16:9)

Рекомендации по весу:

- лучше до `300–500 KB` на изображение
- формат `webp` или `jpg`

## Безопасность

- Не публикуй `BOT_TOKEN`.
- Если токен утек, сразу перевыпусти его в BotFather (`/revoke`).

## Бэкап

Для полного восстановления сохраняй:

1. `pinbot.db`
2. `app/static/uploads/`
