#!/usr/bin/env python3
"""Create Telegram Mini App initData signed with the bot token from ../.env.

Used only for local testing of the serverless endpoints and for opening the
hosted Mini App in a browser with a valid #tgWebAppData hash. It does not print
or store the bot token.

Examples:
    .venv/bin/python serverless/scripts/initdata.py --user-id 502176948
    .venv/bin/python serverless/scripts/initdata.py --user-id 502176948 --header
    .venv/bin/python serverless/scripts/initdata.py --user-id 502176948 --hash
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import os
import time
import urllib.parse
import uuid
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SERVERLESS_DIR = REPO_ROOT / "serverless"
ENV_FILE = REPO_ROOT / ".env"
# Token of the bot linked to the serverless project (gitignored). Different from
# the production bot in .env; used to sign initData for serverless tests.
TEST_BOT_TOKEN_FILE = SERVERLESS_DIR / ".tgcloud" / "test-bot-token"


def load_bot_token() -> str:
    test_token = os.environ.get("PINBOT_TEST_BOT_TOKEN", "").strip()
    if not test_token and TEST_BOT_TOKEN_FILE.is_file():
        test_token = TEST_BOT_TOKEN_FILE.read_text(encoding="utf-8").strip()
    if test_token:
        return test_token
    env_path = Path(os.environ.get("PINBOT_ENV_FILE", ENV_FILE))
    if env_path.is_file():
        for line in env_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                if key.strip() == "BOT_TOKEN":
                    token = value.strip().strip('"').strip("'")
                    if token:
                        return token
    token = os.environ.get("BOT_TOKEN", "").strip()
    if token:
        return token
    raise SystemExit("no bot token: set PINBOT_TEST_BOT_TOKEN or .tgcloud/test-bot-token or BOT_TOKEN")


def make_init_data(
    user_id: int,
    *,
    username: str | None = None,
    first_name: str = "Test",
    last_name: str | None = None,
    auth_date: int | None = None,
    query_id: str | None = None,
    bot_token: str | None = None,
    extra: dict[str, str] | None = None,
) -> str:
    """Build initData whose hash is valid for the bot token (Telegram WebApp algo)."""
    token = bot_token or load_bot_token()
    user: dict[str, object] = {"id": int(user_id), "first_name": first_name}
    if last_name:
        user["last_name"] = last_name
    if username:
        user["username"] = username
    params: dict[str, str] = {
        "auth_date": str(int(auth_date if auth_date is not None else time.time())),
        "query_id": query_id or ("AA" + uuid.uuid4().hex[:20]),
        "user": json.dumps(user, ensure_ascii=False, separators=(",", ":")),
    }
    if extra:
        params.update({str(k): str(v) for k, v in extra.items()})
    data_check_string = "\n".join(f"{k}={params[k]}" for k in sorted(params))
    secret_key = hmac.new(b"WebAppData", token.encode(), hashlib.sha256).digest()
    params["hash"] = hmac.new(secret_key, data_check_string.encode(), hashlib.sha256).hexdigest()
    return urllib.parse.urlencode(params)


def tma_header(init_data: str) -> str:
    """Authorization header value understood by Telegram Serverless endpoints."""
    return "TMA " + base64.b64encode(init_data.encode()).decode()


def hash_params(init_data: str) -> str:
    """Hash fragment that makes telegram-web-app.js pick up this initData."""
    return urllib.parse.urlencode(
        {
            "tgWebAppData": init_data,
            "tgWebAppVersion": "8.0",
            "tgWebAppPlatform": "tdesktop",
            "tgWebAppThemeParams": json.dumps(
                {
                    "bg_color": "#080a10",
                    "secondary_bg_color": "#0b0d14",
                    "text_color": "#e8ecf8",
                    "hint_color": "#8b93ad",
                    "link_color": "#8b9dff",
                    "button_color": "#5b6cff",
                    "button_text_color": "#ffffff",
                },
                separators=(",", ":"),
            ),
        }
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--user-id", type=int, default=502176948)
    parser.add_argument("--username", default=None)
    parser.add_argument("--first-name", default="Test")
    parser.add_argument("--last-name", default=None)
    parser.add_argument("--bot-token", default=None)
    parser.add_argument("--auth-date", type=int, default=None)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--header", action="store_true", help="print the TMA authorization value")
    group.add_argument("--hash", action="store_true", help="print the #tgWebAppData fragment (without #)")
    args = parser.parse_args()
    init_data = make_init_data(
        args.user_id,
        username=args.username,
        first_name=args.first_name,
        last_name=args.last_name,
        auth_date=args.auth_date,
        bot_token=args.bot_token,
    )
    if args.header:
        print(tma_header(init_data))
    elif args.hash:
        print(hash_params(init_data))
    else:
        print(init_data)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
