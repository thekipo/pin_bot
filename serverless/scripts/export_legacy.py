#!/usr/bin/env python3
"""Export the legacy PinBot SQLite database into JSON for the serverless import.

Usage (from anywhere; run with the repo virtualenv):
    .venv/bin/python serverless/scripts/export_legacy.py [--db PATH] [--out PATH]

Reads the legacy database strictly read-only and never modifies it. The output
is written to serverless/seed/legacy-data.json by default and can be fed to:

    cd serverless
    npx tgcloud run endpoints/importLegacy "$(cat seed/legacy-data.json)" \
        --ctx '{ initData: { user: { id: <admin_id> } } }'
"""

from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SERVERLESS_DIR = REPO_ROOT / "serverless"
DEFAULT_DB = REPO_ROOT / "pinbot.db"
DEFAULT_OUT = SERVERLESS_DIR / "seed" / "legacy-data.json"

# app.db imports app.config, whose Settings reads .env from the current
# directory. Run from the repo root so defaults stay the single source of truth.
os.chdir(REPO_ROOT)
sys.path.insert(0, str(REPO_ROOT))

from app.db import BOOL_SETTING_KEYS, DEFAULT_APP_SETTINGS, _coerce_bool  # noqa: E402


def parse_ts(value: object) -> int:
    """Convert a legacy SQLite timestamp to unix seconds (UTC)."""
    if value is None:
        return int(datetime.now(timezone.utc).timestamp())
    if isinstance(value, (int, float)):
        return int(value)
    text = str(value).strip()
    if not text:
        return int(datetime.now(timezone.utc).timestamp())
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M:%SZ"):
        try:
            return int(datetime.strptime(text, fmt).replace(tzinfo=timezone.utc).timestamp())
        except ValueError:
            continue
    try:
        # Handles ISO strings with an explicit offset / fractional seconds.
        return int(datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp())
    except ValueError:
        return int(datetime.now(timezone.utc).timestamp())


def rows(conn: sqlite3.Connection, table: str) -> list[dict]:
    exists = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)
    ).fetchone()
    if not exists:
        return []
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute(f"SELECT * FROM {table}")]
    finally:
        conn.row_factory = None


def parse_tags(raw: object) -> list[str]:
    if isinstance(raw, list):
        items = raw
    else:
        try:
            items = json.loads(raw or "[]")
        except (TypeError, ValueError):
            items = []
    if not isinstance(items, list):
        return []
    return [str(x).strip() for x in items if str(x).strip()]


def export_settings(conn: sqlite3.Connection) -> dict:
    merged = dict(DEFAULT_APP_SETTINGS)
    legacy = rows(conn, "app_settings")
    if legacy:
        row = legacy[0]
        for key in merged:
            if key in row and row[key] is not None:
                merged[key] = row[key]
    else:
        kv = {r.get("key"): r.get("value") for r in rows(conn, "settings_kv")}
        for key in merged:
            if key in kv and kv[key] is not None:
                merged[key] = kv[key]
    out: dict = {}
    for key, value in merged.items():
        if key in BOOL_SETTING_KEYS:
            out[key] = bool(_coerce_bool(value))
        elif value is None:
            out[key] = None
        else:
            out[key] = str(value)
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", default=str(DEFAULT_DB))
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    args = parser.parse_args()

    db_path = Path(args.db).resolve()
    if not db_path.is_file():
        print(f"error: database not found: {db_path}", file=sys.stderr)
        return 1
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)

    categories = []
    for r in rows(conn, "categories"):
        categories.append(
            {
                "id": int(r["id"]),
                "title": r.get("title") or "",
                "sort_order": int(r.get("sort_order") or 0),
                "background_image": r.get("background_image") or None,
                "banner_image": r.get("banner_image") or None,
                "description": r.get("description") or "",
                "card_style": r.get("card_style") or "wide",
                "show_progress": bool(r.get("show_progress", 1)),
            }
        )

    items = []
    for r in rows(conn, "items"):
        items.append(
            {
                "id": int(r["id"]),
                "category_id": int(r["category_id"]),
                "title": r.get("title") or "",
                "post_url": r.get("post_url") or "",
                "description": r.get("description") or "",
                "image_url": r.get("image_url") or None,
                "tags": parse_tags(r.get("tags")),
                "sort_order": int(r.get("sort_order") or 0),
            }
        )

    favorites = [
        {
            "user_id": int(r["user_id"]),
            "item_id": int(r["item_id"]),
            "created_at": parse_ts(r.get("created_at")),
        }
        for r in rows(conn, "favorites")
    ]
    item_views = [
        {
            "user_id": int(r["user_id"]),
            "item_id": int(r["item_id"]),
            "viewed_at": parse_ts(r.get("viewed_at")),
        }
        for r in rows(conn, "item_views")
    ]
    clicks = [
        {
            "id": int(r["id"]) if r.get("id") is not None else None,
            "user_id": int(r["user_id"]),
            "item_id": int(r["item_id"]),
            "clicked_at": parse_ts(r.get("clicked_at")),
        }
        for r in rows(conn, "item_click_events")
    ]

    local_assets = sorted(
        {
            u
            for u in (
                [c.get("background_image") for c in categories]
                + [c.get("banner_image") for c in categories]
                + [i.get("image_url") for i in items]
            )
            if isinstance(u, str) and u.startswith("/static/uploads/")
        }
    )

    payload = {
        "schema_version": 1,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "source_db": str(db_path.name),
        "categories": categories,
        "items": items,
        "favorites": favorites,
        "item_views": item_views,
        "item_click_events": clicks,
        "settings": export_settings(conn),
        "local_assets_to_migrate": local_assets,
    }
    conn.close()

    out_path = Path(args.out).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(f"wrote {out_path}")
    print(
        f"categories={len(categories)} items={len(items)} favorites={len(favorites)} "
        f"views={len(item_views)} clicks={len(clicks)} settings={len(payload['settings'])}"
    )
    if local_assets:
        print(f"WARNING: {len(local_assets)} local /static/uploads asset(s) found; they need manual migration:")
        for url in local_assets:
            print(f"  {url}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
