#!/usr/bin/env python3
"""Small stdlib-only harness for the deployed PinBot serverless cloud.

Two access paths:
- `run_endpoint` / `run_module` — call modules through the cloud `/run` API
  (same path as `npx tgcloud run`): the platform initData check is bypassed,
  the real cloud DB and Bot API are used. This is what e2e_api.py uses,
  because the platform rejects synthetically signed initData over public
  HTTPS with 401.
- `call` — POST /api/<name> over HTTPS with an Authorization: TMA header, like
  Telegram.WebApp.Serverless.call. Works with real Telegram initData; with a
  synthetic initData it returns 401 (expected, not a bug).

No external dependencies.
"""

from __future__ import annotations

import json
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "serverless" / "scripts"))

from initdata import make_init_data, tma_header  # noqa: E402

BASE_URL = "https://app7681611405.tgcloud.ai"
ADMIN_ID = 502176948
BOT_ID = 7681611405  # @OnlyDostup_bot — channel administrator, not in CONFIG.adminIds
SUBSCRIBER_ID = BOT_ID
LOCKED_ID = 1087968824  # real Telegram user, not in the channel -> getChatMember status 'left'
CHANNEL = "@Voronin_PR"


def call(
    name: str,
    payload: dict | None = None,
    *,
    user_id: int = ADMIN_ID,
    username: str | None = None,
    first_name: str = "Test",
    last_name: str | None = None,
    base_url: str = BASE_URL,
    timeout: float = 60.0,
    init_data: str | None = None,
):
    """POST /api/<name> with signed initData. Returns (status, envelope_or_json)."""
    data = json.dumps(payload if payload is not None else {}, ensure_ascii=False).encode()
    if init_data is None:
        init_data = make_init_data(
            user_id, username=username, first_name=first_name, last_name=last_name
        )
    req = urllib.request.Request(
        f"{base_url}/api/{name}",
        data=data,
        method="POST",
        headers={
            "Authorization": tma_header(init_data),
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
            try:
                return resp.status, json.loads(raw)
            except ValueError:
                return resp.status, raw
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            return exc.code, json.loads(raw)
        except ValueError:
            return exc.code, raw
    except Exception as exc:  # network / timeout
        return 0, {"transport_error": str(exc)}


def result_of(status: int, body):
    """Return the endpoint result or raise with the platform error envelope."""
    if isinstance(body, dict) and body.get("ok") is True:
        return body.get("result")
    raise AssertionError(f"endpoint failed: HTTP {status} {body!r}")


def error_of(status: int, body):
    if isinstance(body, dict) and body.get("ok") is False:
        return body
    raise AssertionError(f"expected error envelope, got HTTP {status} {body!r}")


if __name__ == "__main__":
    name = sys.argv[1] if len(sys.argv) > 1 else "getMe"
    raw = sys.argv[2] if len(sys.argv) > 2 else "{}"
    uid = int(sys.argv[3]) if len(sys.argv) > 3 else ADMIN_ID
    status, body = call(name, json.loads(raw), user_id=uid)
    print(json.dumps({"status": status, "body": body}, ensure_ascii=False, indent=2))


# ---------------------------------------------------------------------------
# Direct cloud /run client (same API the CLI uses, but returns real JSON)
# ---------------------------------------------------------------------------

def _load_token() -> str:
    creds = json.loads((REPO_ROOT / "serverless" / ".tgcloud" / "credentials").read_text())
    return creds["token"]


def _collect_sources() -> dict[str, str]:
    root = REPO_ROOT / "serverless" / "tgcloud"
    sources: dict[str, str] = {}
    for path in sorted(root.rglob("*.js")):
        rel = path.relative_to(root).with_suffix("").as_posix()
        sources[rel] = path.read_text(encoding="utf-8")
    return sources


class RunError(AssertionError):
    def __init__(self, message, *, description=None, parameters=None, status=None):
        super().__init__(message)
        self.description = description
        self.parameters = parameters or {}
        self.status = status


def run_module(module: str, args: dict | None = None, *, user_id: int = ADMIN_ID, ctx: dict | None = None, timeout: float = 120.0):
    """Execute a local module in the cloud (POST /run). Returns {result, log, time}.

    Platform initData auth is bypassed by /run, exactly like `tgcloud run`; the
    real cloud DB and Bot API are used. ctx.initData.user is synthesised.
    """
    if ctx is None:
        ctx = {"initData": {"user": {"id": int(user_id), "first_name": "Test"}}}
    body = {
        "module": module,
        "sources": _collect_sources(),
        "args": args if args is not None else {},
        "ctx": ctx,
    }
    token = _load_token()
    app = token.split(":", 1)[0]
    for attempt in range(1, 13):
        req = urllib.request.Request(
            f"https://cloud.telegram.org/{app}/manage/run",
            data=json.dumps(body, ensure_ascii=False).encode(),
            method="POST",
            headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode())
                status = resp.status
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", "replace")
            try:
                data = json.loads(raw)
            except ValueError:
                raise RunError(f"HTTP {exc.code}: {raw[:500]}", status=exc.code) from None
            status = exc.code
        if data.get("ok"):
            return data.get("result")
        error_type = data.get("error_type", "ERROR")
        description = data.get("description") or ""
        # The /run manage API is rate limited (~a few calls/second). Tests make
        # hundreds of calls, so wait out the advertised retry window instead of
        # failing; connection resets are retried the same way.
        rate_limited = error_type == "RATE_LIMITED" or "Too many requests" in description
        if rate_limited and attempt < 12:
            match = re.search(r"retry after (\d+)", description)
            delay = int(match.group(1)) if match else 1
            time.sleep(min(delay, 30) + 0.5)
            continue
        raise RunError(
            f"{error_type}: {description}",
            description=description,
            parameters=data.get("parameters") or {},
            status=status,
        )


def run_endpoint(name: str, payload: dict | None = None, *, user_id: int = ADMIN_ID, timeout: float = 120.0, raw: bool = False):
    """Run endpoints/<name> through /run.

    Returns the endpoint's return value. Raises RunError when the endpoint
    throws (under /run, EndpointError surfaces as an uncaught exception; the
    message is in RunError.description). Pass raw=True for {result,log,time}.
    """
    res = run_module(f"endpoints/{name}", payload if payload is not None else {}, user_id=user_id, timeout=timeout)
    return res if raw else res["result"]


def run_endpoint_error(name: str, payload: dict | None = None, *, user_id: int = ADMIN_ID, timeout: float = 120.0) -> str | None:
    """Run an endpoint that is expected to refuse; return its error text or None."""
    try:
        run_endpoint(name, payload, user_id=user_id, timeout=timeout)
    except RunError as exc:
        return str(exc.description or exc)
    return None
