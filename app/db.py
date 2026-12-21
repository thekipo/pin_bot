import aiosqlite
import json
import logging
from contextlib import asynccontextmanager

from app.config import settings

logger = logging.getLogger(__name__)

DEFAULT_APP_SETTINGS = {
    "app_title": "Навигация канала",
    "locked_title": "Доступ закрыт",
    "locked_text": "Мы не видим вас среди участников канала.",
    "join_button_text": "Вступить в канал",
    "recheck_button_text": "Я вступил",
    "categories_title": "Категории",
    "item_count_label": "Пунктов",
    "items_section_title": "Пункты",
    "favorites_button_text": "Избранное",
    "favorites_back_text": "Назад",
    "favorites_title_text": "Избранные пункты",
    "favorites_empty_text": "Вы еще не добавили пункты в избранное.",
    "back_to_categories_text": "← Назад к категориям",
    "tag_filters_title": "Подборки по тегам",
    "tag_all_text": "Все",
    "body_font_choice": "manrope",
    "body_font_label": "",
    "body_font_url": None,
    "heading_font_choice": "manrope",
    "heading_font_label": "",
    "heading_font_url": None,
    "category_not_found_text": "Категория не найдена",
    "category_banner_empty_text": "Баннер не задан. Рекомендовано 1600x600 (8:3)",
    "category_description_empty_text": "Описание не указано",
    "item_description_empty_text": "Без описания",
    "no_items_filtered_text": "Пока нет пунктов по выбранному тегу",
    "category_card_photo_hint_text": "Фон: wide 16:9, tile 1:1",
    "item_photo_hint_text": "Нужно фото 3:4",
    "progress_label_text": "Прогресс",
    "progress_page_title_text": "Прогресс чтения",
    "progress_page_meta_text": "Вы просмотрели {viewed} из {total} пунктов",
    "progress_card_meta_text": "Прогресс: {viewed}/{total}",
    "show_progress_enabled": True,
    "show_tags_enabled": True,
    "admin_toggle_text": "Админ-режим",
    "admin_title": "Управление",
    "create_category_button_text": "Добавить категорию",
    "create_item_button_text": "Добавить пункт",
    "main_background_image": None,
}

BOOL_SETTING_KEYS = {"show_progress_enabled", "show_tags_enabled"}
BOOL_TRUE_VALUES = {"1", "true", "yes", "on", "y", "t"}
BOOL_FALSE_VALUES = {"0", "false", "no", "off", "n", "f", ""}
CLICK_DEDUPE_WINDOW_SECONDS = 5
BOT_UPLOAD_PENDING_MAX_AGE_MINUTES = 30
BOT_UPLOAD_RETENTION_HOURS = 24


def _encode_setting_value(value: object) -> str | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return "1" if value else "0"
    return str(value)


def _decode_setting_value(key: str, raw: str | None) -> object:
    if raw is None:
        return DEFAULT_APP_SETTINGS.get(key)
    if key in BOOL_SETTING_KEYS:
        return _coerce_bool(raw)
    return raw


def _coerce_bool(value: object) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in BOOL_TRUE_VALUES:
            return True
        if normalized in BOOL_FALSE_VALUES:
            return False
        return bool(normalized)
    return bool(value)


@asynccontextmanager
async def _connect():
    async with aiosqlite.connect(settings.db_path) as db:
        await db.execute("PRAGMA foreign_keys = ON")
        await db.execute("PRAGMA busy_timeout = 5000")
        await db.execute("PRAGMA journal_mode = WAL")
        yield db


async def _backfill_settings(db: aiosqlite.Connection) -> None:
    """Ensure every default setting key exists in settings_kv.

    Existing keys are never overwritten, so partial migrations heal safely.
    Missing keys are copied from the legacy ``app_settings`` row when it
    exists (migration only; the legacy table is never queried at runtime).
    """
    cursor = await db.execute("SELECT key, value FROM settings_kv")
    existing = {row[0]: row[1] for row in await cursor.fetchall()}

    legacy_row = None
    legacy_table_cursor = await db.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'app_settings'"
    )
    if await legacy_table_cursor.fetchone():
        db.row_factory = aiosqlite.Row
        try:
            legacy_cursor = await db.execute("SELECT * FROM app_settings WHERE id = 1")
            legacy_row = await legacy_cursor.fetchone()
        finally:
            db.row_factory = None

    rows_to_insert: list[tuple[str, str | None]] = []
    for key, default in DEFAULT_APP_SETTINGS.items():
        if key in existing:
            continue
        value = default
        if legacy_row is not None and key in legacy_row.keys() and legacy_row[key] is not None:
            value = legacy_row[key]
        if key in BOOL_SETTING_KEYS:
            value = _coerce_bool(value)
        rows_to_insert.append((key, _encode_setting_value(value)))

    if rows_to_insert:
        await db.executemany("INSERT INTO settings_kv (key, value) VALUES (?, ?)", rows_to_insert)
        if legacy_row is not None:
            logger.info("Backfilled %d setting(s) into settings_kv from legacy app_settings", len(rows_to_insert))


async def init_db() -> None:
    async with _connect() as db:
        await db.execute(
            """
            CREATE TABLE IF NOT EXISTS categories (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                background_image TEXT,
                banner_image TEXT,
                description TEXT NOT NULL DEFAULT '',
                card_style TEXT NOT NULL DEFAULT 'wide',
                show_progress INTEGER NOT NULL DEFAULT 1
            )
            """
        )
        await db.execute(
            """
            CREATE TABLE IF NOT EXISTS items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                category_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                post_url TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                image_url TEXT,
                tags TEXT NOT NULL DEFAULT '[]',
                sort_order INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY(category_id) REFERENCES categories(id) ON DELETE CASCADE
            )
            """
        )
        await db.execute(
            """
            CREATE TABLE IF NOT EXISTS favorites (
                user_id INTEGER NOT NULL,
                item_id INTEGER NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (user_id, item_id),
                FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE
            )
            """
        )
        await db.execute(
            """
            CREATE TABLE IF NOT EXISTS item_views (
                user_id INTEGER NOT NULL,
                item_id INTEGER NOT NULL,
                viewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (user_id, item_id),
                FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE
            )
            """
        )
        await db.execute(
            """
            CREATE TABLE IF NOT EXISTS item_click_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                item_id INTEGER NOT NULL,
                clicked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(item_id) REFERENCES items(id) ON DELETE CASCADE
            )
            """
        )
        await db.execute(
            """
            CREATE TABLE IF NOT EXISTS settings_kv (
                key TEXT PRIMARY KEY,
                value TEXT
            )
            """
        )
        await db.execute(
            """
            CREATE TABLE IF NOT EXISTS bot_upload_requests (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                kind TEXT NOT NULL DEFAULT 'image',
                status TEXT NOT NULL DEFAULT 'pending',
                asset_url TEXT,
                file_name TEXT,
                error_text TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                completed_at TEXT
            )
            """
        )
        info_cursor = await db.execute("PRAGMA table_info(categories)")
        columns = [row[1] for row in await info_cursor.fetchall()]
        if "background_image" not in columns:
            await db.execute("ALTER TABLE categories ADD COLUMN background_image TEXT")
        if "banner_image" not in columns:
            await db.execute("ALTER TABLE categories ADD COLUMN banner_image TEXT")
        if "description" not in columns:
            await db.execute("ALTER TABLE categories ADD COLUMN description TEXT NOT NULL DEFAULT ''")
        if "card_style" not in columns:
            await db.execute("ALTER TABLE categories ADD COLUMN card_style TEXT NOT NULL DEFAULT 'wide'")
        if "show_progress" not in columns:
            await db.execute("ALTER TABLE categories ADD COLUMN show_progress INTEGER NOT NULL DEFAULT 1")
        items_info_cursor = await db.execute("PRAGMA table_info(items)")
        item_columns = [row[1] for row in await items_info_cursor.fetchall()]
        if "description" not in item_columns:
            await db.execute("ALTER TABLE items ADD COLUMN description TEXT NOT NULL DEFAULT ''")
        if "image_url" not in item_columns:
            await db.execute("ALTER TABLE items ADD COLUMN image_url TEXT")
        if "tags" not in item_columns:
            await db.execute("ALTER TABLE items ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'")
        await _backfill_settings(db)
        await db.execute("CREATE INDEX IF NOT EXISTS idx_items_category_id ON items(category_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_favorites_user_id ON favorites(user_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_favorites_item_id ON favorites(item_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_item_views_user_id ON item_views(user_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_item_views_item_id ON item_views(item_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_item_click_events_item_id ON item_click_events(item_id)")
        await db.execute("CREATE INDEX IF NOT EXISTS idx_item_click_events_user_id ON item_click_events(user_id)")
        await db.execute(
            "CREATE INDEX IF NOT EXISTS idx_item_click_events_user_item_time "
            "ON item_click_events(user_id, item_id, clicked_at)"
        )
        await db.execute(
            """
            DELETE FROM items
            WHERE category_id NOT IN (SELECT id FROM categories)
            """
        )
        await db.execute(
            """
            DELETE FROM bot_upload_requests
            WHERE created_at < datetime('now', ?)
            """,
            (f"-{BOT_UPLOAD_RETENTION_HOURS} hours",),
        )
        await db.commit()


async def fetch_categories_with_items() -> list[dict]:
    async with _connect() as db:
        db.row_factory = aiosqlite.Row

        categories_cursor = await db.execute(
            """
            SELECT id, title, sort_order, background_image, banner_image, description, card_style
                   , show_progress
            FROM categories
            ORDER BY sort_order, id
            """
        )
        category_rows = await categories_cursor.fetchall()

        # Fetch all items in one query instead of one query per category (N+1).
        items_cursor = await db.execute(
            """
            SELECT id, title, post_url, description, image_url, sort_order
                   , tags, category_id
            FROM items
            ORDER BY category_id, sort_order, id
            """
        )
        items_by_category: dict[int, list[dict]] = {}
        for item in await items_cursor.fetchall():
            item_dict = dict(item)
            category_id = item_dict.pop("category_id")
            raw_tags = item_dict.get("tags") or "[]"
            try:
                parsed = json.loads(raw_tags)
                item_dict["tags"] = [str(x).strip() for x in parsed if str(x).strip()] if isinstance(parsed, list) else []
            except (json.JSONDecodeError, TypeError):
                item_dict["tags"] = []
            items_by_category.setdefault(category_id, []).append(item_dict)

        result = []
        for row in category_rows:
            result.append(
                {
                    "id": row["id"],
                    "title": row["title"],
                    "sort_order": row["sort_order"],
                    "background_image": row["background_image"],
                    "banner_image": row["banner_image"],
                    "description": row["description"],
                    "card_style": row["card_style"],
                    "show_progress": bool(row["show_progress"]),
                    "items": items_by_category.get(row["id"], []),
                }
            )
        return result


async def create_category(
    title: str,
    background_image: str | None = None,
    banner_image: str | None = None,
    description: str = "",
    card_style: str = "wide",
    show_progress: bool = True,
) -> int:
    async with _connect() as db:
        cursor_order = await db.execute("SELECT COALESCE(MAX(sort_order), -1) + 1 FROM categories")
        next_order = (await cursor_order.fetchone())[0]
        cursor = await db.execute(
            """
            INSERT INTO categories (title, sort_order, background_image, banner_image, description, card_style, show_progress)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (title, next_order, background_image, banner_image, description, card_style, 1 if show_progress else 0),
        )
        await db.commit()
        return cursor.lastrowid


async def update_category(
    category_id: int,
    title: str,
    background_image: str | None,
    banner_image: str | None,
    description: str,
    card_style: str,
    show_progress: bool,
) -> bool:
    async with _connect() as db:
        cursor = await db.execute(
            """
            UPDATE categories
            SET title = ?, background_image = ?, banner_image = ?, description = ?, card_style = ?, show_progress = ?
            WHERE id = ?
            """,
            (title, background_image, banner_image, description, card_style, 1 if show_progress else 0, category_id),
        )
        await db.commit()
        return cursor.rowcount > 0


async def delete_category(category_id: int) -> bool:
    async with _connect() as db:
        await db.execute("DELETE FROM items WHERE category_id = ?", (category_id,))
        cursor = await db.execute("DELETE FROM categories WHERE id = ?", (category_id,))
        await db.commit()
        return cursor.rowcount > 0


async def reorder_categories(category_ids: list[int]) -> None:
    async with _connect() as db:
        await db.executemany(
            "UPDATE categories SET sort_order = ? WHERE id = ?",
            [(index, category_id) for index, category_id in enumerate(category_ids)],
        )
        await db.commit()


async def reorder_items(category_id: int, item_ids: list[int]) -> None:
    async with _connect() as db:
        await db.executemany(
            "UPDATE items SET sort_order = ? WHERE id = ? AND category_id = ?",
            [(index, item_id, category_id) for index, item_id in enumerate(item_ids)],
        )
        await db.commit()


async def fetch_favorite_item_ids(user_id: int) -> list[int]:
    async with _connect() as db:
        cursor = await db.execute(
            """
            SELECT item_id
            FROM favorites
            WHERE user_id = ?
            ORDER BY created_at DESC
            """,
            (user_id,),
        )
        rows = await cursor.fetchall()
        return [int(row[0]) for row in rows]


async def add_favorite(user_id: int, item_id: int) -> bool:
    async with _connect() as db:
        exists_cursor = await db.execute("SELECT 1 FROM items WHERE id = ?", (item_id,))
        exists = await exists_cursor.fetchone()
        if not exists:
            return False
        await db.execute(
            "INSERT OR IGNORE INTO favorites (user_id, item_id) VALUES (?, ?)",
            (user_id, item_id),
        )
        await db.commit()
        return True


async def remove_favorite(user_id: int, item_id: int) -> None:
    async with _connect() as db:
        await db.execute("DELETE FROM favorites WHERE user_id = ? AND item_id = ?", (user_id, item_id))
        await db.commit()


async def fetch_viewed_item_ids(user_id: int) -> list[int]:
    async with _connect() as db:
        cursor = await db.execute(
            """
            SELECT item_id
            FROM item_views
            WHERE user_id = ?
            ORDER BY viewed_at DESC
            """,
            (user_id,),
        )
        rows = await cursor.fetchall()
        return [int(row[0]) for row in rows]


async def mark_item_viewed(user_id: int, item_id: int) -> bool:
    async with _connect() as db:
        exists_cursor = await db.execute("SELECT 1 FROM items WHERE id = ?", (item_id,))
        exists = await exists_cursor.fetchone()
        if not exists:
            return False
        await db.execute(
            """
            INSERT INTO item_views (user_id, item_id)
            VALUES (?, ?)
            ON CONFLICT(user_id, item_id) DO UPDATE SET viewed_at = CURRENT_TIMESTAMP
            """,
            (user_id, item_id),
        )
        await db.commit()
        return True


async def log_item_click(user_id: int, item_id: int) -> bool:
    async with _connect() as db:
        exists_cursor = await db.execute("SELECT 1 FROM items WHERE id = ?", (item_id,))
        exists = await exists_cursor.fetchone()
        if not exists:
            return False
        # Ignore repeated clicks from the same user on the same item within a
        # short window so rapid taps or retries cannot inflate click stats.
        await db.execute(
            """
            INSERT INTO item_click_events (user_id, item_id)
            SELECT ?, ?
            WHERE NOT EXISTS (
                SELECT 1
                FROM item_click_events
                WHERE user_id = ?
                  AND item_id = ?
                  AND clicked_at > datetime('now', ?)
            )
            """,
            (user_id, item_id, user_id, item_id, f"-{CLICK_DEDUPE_WINDOW_SECONDS} seconds"),
        )
        await db.commit()
        return True


async def fetch_click_stats(full: bool = False, summary_limit: int = 10) -> dict:
    async with _connect() as db:
        db.row_factory = aiosqlite.Row

        totals_cursor = await db.execute(
            """
            SELECT
                COUNT(*) AS total_clicks,
                COUNT(DISTINCT user_id) AS unique_users
            FROM item_click_events
            """
        )
        totals_row = await totals_cursor.fetchone()

        overall_cursor = await db.execute(
            """
            SELECT
                (SELECT COUNT(*) FROM categories) AS total_categories,
                (SELECT COUNT(*) FROM items) AS total_items,
                (SELECT COUNT(*) FROM item_views) AS total_views,
                (SELECT COUNT(*) FROM favorites) AS total_favorites,
                (SELECT COUNT(*) FROM (
                    SELECT user_id FROM favorites
                    UNION
                    SELECT user_id FROM item_views
                    UNION
                    SELECT user_id FROM item_click_events
                )) AS total_users
            """
        )
        overall_row = await overall_cursor.fetchone()

        categories_query = """
            WITH
              item_counts AS (
                SELECT category_id, COUNT(*) AS items_count
                FROM items
                GROUP BY category_id
              ),
              click_stats AS (
                SELECT i.category_id,
                       COUNT(ice.id) AS clicks,
                       COUNT(DISTINCT ice.user_id) AS unique_users
                FROM items i
                LEFT JOIN item_click_events ice ON ice.item_id = i.id
                GROUP BY i.category_id
              ),
              favorite_stats AS (
                SELECT i.category_id,
                       COUNT(f.user_id) AS favorites_marks
                FROM items i
                LEFT JOIN favorites f ON f.item_id = i.id
                GROUP BY i.category_id
              ),
              view_stats AS (
                SELECT i.category_id,
                       COUNT(iv.user_id) AS total_views,
                       COUNT(DISTINCT iv.user_id) AS viewed_users
                FROM items i
                LEFT JOIN item_views iv ON iv.item_id = i.id
                GROUP BY i.category_id
              )
            SELECT
              c.id,
              c.title,
              COALESCE(cs.clicks, 0) AS clicks,
              COALESCE(cs.unique_users, 0) AS unique_users,
              COALESCE(fs.favorites_marks, 0) AS favorites_marks,
              COALESCE(ic.items_count, 0) AS items_count,
              COALESCE(vs.total_views, 0) AS total_views,
              COALESCE(vs.viewed_users, 0) AS viewed_users
            FROM categories c
            LEFT JOIN item_counts ic ON ic.category_id = c.id
            LEFT JOIN click_stats cs ON cs.category_id = c.id
            LEFT JOIN favorite_stats fs ON fs.category_id = c.id
            LEFT JOIN view_stats vs ON vs.category_id = c.id
            ORDER BY clicks DESC, c.sort_order ASC, c.id ASC
        """
        if not full:
            categories_query += "\nLIMIT ?"
            categories_cursor = await db.execute(categories_query, (summary_limit,))
        else:
            categories_cursor = await db.execute(categories_query)
        categories = [dict(row) for row in await categories_cursor.fetchall()]

        items_query = """
            SELECT
              i.id,
              i.title,
              i.category_id,
              c.title AS category_title,
              i.sort_order,
              COUNT(ice.id) AS clicks,
              COUNT(DISTINCT ice.user_id) AS unique_users,
              COALESCE(MAX(fs.favorites_marks), 0) AS favorites_marks
            FROM items i
            JOIN categories c ON c.id = i.category_id
            LEFT JOIN item_click_events ice ON ice.item_id = i.id
            LEFT JOIN (
              SELECT item_id, COUNT(*) AS favorites_marks
              FROM favorites
              GROUP BY item_id
            ) fs ON fs.item_id = i.id
            GROUP BY i.id, i.title, i.category_id, c.title, i.sort_order
        """
        items_cursor = await db.execute(items_query)
        all_items = [dict(row) for row in await items_cursor.fetchall()]

        top_items = sorted(all_items, key=lambda r: (-r["clicks"], r["sort_order"], r["id"]))
        weak_items = sorted(all_items, key=lambda r: (r["clicks"], r["sort_order"], r["id"]))
        if not full:
            top_items = top_items[:summary_limit]
            weak_items = weak_items[:summary_limit]
        for row in top_items:
            row.pop("sort_order", None)
        for row in weak_items:
            row.pop("sort_order", None)

        return {
            "total_clicks": int(totals_row["total_clicks"] if totals_row else 0),
            "unique_users": int(totals_row["unique_users"] if totals_row else 0),
            "total_categories": int(overall_row["total_categories"] if overall_row else 0),
            "total_items": int(overall_row["total_items"] if overall_row else 0),
            "total_views": int(overall_row["total_views"] if overall_row else 0),
            "total_favorites": int(overall_row["total_favorites"] if overall_row else 0),
            "total_users": int(overall_row["total_users"] if overall_row else 0),
            "is_full": bool(full),
            "summary_limit": int(summary_limit),
            "top_categories": categories,
            "top_items": top_items,
            "weak_items": weak_items,
        }


def _normalize_tags(tags: list[str] | None) -> list[str]:
    if not tags:
        return []
    seen: set[str] = set()
    normalized: list[str] = []
    for tag in tags:
        value = str(tag).strip()
        if not value:
            continue
        key = value.lower()
        if key in seen:
            continue
        seen.add(key)
        normalized.append(value)
    return normalized


async def create_item(
    category_id: int,
    title: str,
    post_url: str,
    description: str = "",
    image_url: str | None = None,
    tags: list[str] | None = None,
) -> int:
    async with _connect() as db:
        check = await db.execute("SELECT id FROM categories WHERE id = ?", (category_id,))
        if not await check.fetchone():
            raise ValueError("Category does not exist")
        cursor_order = await db.execute("SELECT COALESCE(MAX(sort_order), -1) + 1 FROM items WHERE category_id = ?", (category_id,))
        next_order = (await cursor_order.fetchone())[0]
        norm_tags = _normalize_tags(tags)
        cursor = await db.execute(
            "INSERT INTO items (category_id, title, post_url, description, image_url, tags, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (category_id, title, post_url, description, image_url, json.dumps(norm_tags, ensure_ascii=False), next_order),
        )
        await db.commit()
        return cursor.lastrowid


async def update_item(
    item_id: int,
    title: str,
    post_url: str,
    description: str,
    image_url: str | None,
    tags: list[str] | None = None,
) -> bool:
    async with _connect() as db:
        norm_tags = _normalize_tags(tags)
        cursor = await db.execute(
            "UPDATE items SET title = ?, post_url = ?, description = ?, image_url = ?, tags = ? WHERE id = ?",
            (title, post_url, description, image_url, json.dumps(norm_tags, ensure_ascii=False), item_id),
        )
        await db.commit()
        return cursor.rowcount > 0


async def delete_item(item_id: int) -> bool:
    async with _connect() as db:
        cursor = await db.execute("DELETE FROM items WHERE id = ?", (item_id,))
        await db.commit()
        return cursor.rowcount > 0


async def get_app_settings() -> dict:
    async with _connect() as db:
        cursor = await db.execute("SELECT key, value FROM settings_kv")
        rows = await cursor.fetchall()
        stored = {row[0]: row[1] for row in rows}
        result = dict(DEFAULT_APP_SETTINGS)
        for key in result:
            if key in stored:
                result[key] = _decode_setting_value(key, stored[key])
        return result


async def update_app_settings(payload: dict) -> None:
    async with _connect() as db:
        await db.executemany(
            """
            INSERT INTO settings_kv (key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
            """,
            [(key, _encode_setting_value(value)) for key, value in payload.items() if key in DEFAULT_APP_SETTINGS],
        )
        await db.commit()


async def get_category_assets(category_id: int) -> dict | None:
    async with _connect() as db:
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            "SELECT background_image, banner_image FROM categories WHERE id = ?",
            (category_id,),
        )
        row = await cursor.fetchone()
        return dict(row) if row else None


async def get_category(category_id: int) -> dict | None:
    async with _connect() as db:
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            """
            SELECT id, title, background_image, banner_image, description, card_style, show_progress
            FROM categories
            WHERE id = ?
            """,
            (category_id,),
        )
        row = await cursor.fetchone()
        if not row:
            return None
        result = dict(row)
        result["show_progress"] = bool(result["show_progress"])
        return result


async def get_item_asset(item_id: int) -> str | None:
    async with _connect() as db:
        cursor = await db.execute("SELECT image_url FROM items WHERE id = ?", (item_id,))
        row = await cursor.fetchone()
        return row[0] if row else None


async def get_item(item_id: int) -> dict | None:
    async with _connect() as db:
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            """
            SELECT id, category_id, title, post_url, description, image_url, tags
            FROM items
            WHERE id = ?
            """,
            (item_id,),
        )
        row = await cursor.fetchone()
        if not row:
            return None
        result = dict(row)
        raw_tags = result.get("tags") or "[]"
        try:
            parsed = json.loads(raw_tags)
            result["tags"] = [str(x).strip() for x in parsed if str(x).strip()] if isinstance(parsed, list) else []
        except (json.JSONDecodeError, TypeError):
            result["tags"] = []
        return result


async def get_item_assets_by_category(category_id: int) -> list[str]:
    async with _connect() as db:
        cursor = await db.execute(
            "SELECT image_url FROM items WHERE category_id = ? AND image_url IS NOT NULL AND image_url != ''",
            (category_id,),
        )
        rows = await cursor.fetchall()
        return [row[0] for row in rows]


async def is_asset_in_use(asset_url: str) -> bool:
    if not asset_url:
        return False
    async with _connect() as db:
        cursor = await db.execute(
            """
            SELECT 1
            FROM categories
            WHERE background_image = ? OR banner_image = ?
            UNION ALL
            SELECT 1
            FROM items
            WHERE image_url = ?
            UNION ALL
            SELECT 1
            FROM settings_kv
            WHERE key IN ('main_background_image', 'body_font_url', 'heading_font_url')
              AND value = ?
            LIMIT 1
            """,
            (asset_url, asset_url, asset_url, asset_url),
        )
        row = await cursor.fetchone()
        return row is not None


async def create_bot_upload_request(token: str, user_id: int, kind: str = "image") -> None:
    async with _connect() as db:
        # Only one pending bot upload per user: cancel any older pending one.
        await db.execute(
            """
            UPDATE bot_upload_requests
            SET status = 'failed',
                error_text = 'superseded',
                completed_at = CURRENT_TIMESTAMP
            WHERE user_id = ? AND status = 'pending'
            """,
            (user_id,),
        )
        await db.execute(
            """
            INSERT INTO bot_upload_requests (token, user_id, kind, status)
            VALUES (?, ?, ?, 'pending')
            """,
            (token, user_id, kind),
        )
        await db.commit()


async def _expire_stale_pending_uploads(db: aiosqlite.Connection) -> None:
    cursor = await db.execute(
        """
        UPDATE bot_upload_requests
        SET status = 'failed',
            error_text = 'expired',
            completed_at = CURRENT_TIMESTAMP
        WHERE status = 'pending'
          AND created_at < datetime('now', ?)
        """,
        (f"-{BOT_UPLOAD_PENDING_MAX_AGE_MINUTES} minutes",),
    )
    if cursor.rowcount:
        await db.commit()


async def get_bot_upload_request(token: str, user_id: int | None = None) -> dict | None:
    async with _connect() as db:
        await _expire_stale_pending_uploads(db)
        db.row_factory = aiosqlite.Row
        if user_id is None:
            cursor = await db.execute(
                """
                SELECT token, user_id, kind, status, asset_url, file_name, error_text, created_at, completed_at
                FROM bot_upload_requests
                WHERE token = ?
                """,
                (token,),
            )
        else:
            cursor = await db.execute(
                """
                SELECT token, user_id, kind, status, asset_url, file_name, error_text, created_at, completed_at
                FROM bot_upload_requests
                WHERE token = ? AND user_id = ?
                """,
                (token, user_id),
            )
        row = await cursor.fetchone()
        return dict(row) if row else None


async def mark_bot_upload_completed(token: str, asset_url: str, file_name: str | None = None) -> bool:
    async with _connect() as db:
        cursor = await db.execute(
            """
            UPDATE bot_upload_requests
            SET status = 'completed',
                asset_url = ?,
                file_name = ?,
                error_text = NULL,
                completed_at = CURRENT_TIMESTAMP
            WHERE token = ? AND status = 'pending'
            """,
            (asset_url, file_name, token),
        )
        await db.commit()
        return cursor.rowcount > 0


async def mark_bot_upload_failed(token: str, error_text: str) -> bool:
    async with _connect() as db:
        cursor = await db.execute(
            """
            UPDATE bot_upload_requests
            SET status = 'failed',
                error_text = ?,
                completed_at = CURRENT_TIMESTAMP
            WHERE token = ? AND status = 'pending'
            """,
            (error_text, token),
        )
        await db.commit()
        return cursor.rowcount > 0


async def get_pending_bot_upload_request_for_user(user_id: int) -> dict | None:
    async with _connect() as db:
        await _expire_stale_pending_uploads(db)
        db.row_factory = aiosqlite.Row
        cursor = await db.execute(
            """
            SELECT token, user_id, kind, status, asset_url, file_name, error_text, created_at, completed_at
            FROM bot_upload_requests
            WHERE user_id = ? AND status = 'pending'
            ORDER BY created_at DESC
            LIMIT 1
            """,
            (user_id,),
        )
        row = await cursor.fetchone()
        return dict(row) if row else None
