import os
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# Configure the app before app.config.Settings imports .env and builds its
# singleton. Tests must never touch the real .env values or the real pinbot.db.
os.environ["BOT_TOKEN"] = "123456789:AAHtest_token_for_unit_tests_1234567890"
os.environ["WEBAPP_URL"] = "https://example.com"
os.environ["CHANNEL_ID"] = "@test_channel"
os.environ["ADMIN_IDS"] = "1001"
os.environ["DB_PATH"] = "/tmp/pinbot_test_bootstrap.db"
os.environ["DEV_MODE"] = "false"
os.environ["INIT_DATA_MAX_AGE_SECONDS"] = "86400"
os.environ["INIT_DATA_MAX_FUTURE_SKEW_SECONDS"] = "60"

from starlette.testclient import TestClient  # noqa: E402

from app import auth as auth_module  # noqa: E402
from app import main as main_module  # noqa: E402
from app.config import settings  # noqa: E402
from app.main import app  # noqa: E402


class FakeBot:
    """Small async stand-in for aiogram.Bot used by auth and bot tests."""

    def __init__(self) -> None:
        self.status = "member"
        self.calls: list[tuple[str, int]] = []
        self.error: Exception | None = None
        self.get_file_calls: list[str] = []
        self.download_calls: list[str] = []
        self.download_bytes = b""
        self.file_size: int | None = None
        self.file_path = "photos/test.jpg"
        self.username = "test_bot"

    async def get_chat_member(self, chat_id: str, user_id: int) -> SimpleNamespace:
        self.calls.append((chat_id, user_id))
        if self.error is not None:
            raise self.error
        return SimpleNamespace(status=self.status)

    async def get_me(self) -> SimpleNamespace:
        return SimpleNamespace(username=self.username)

    async def get_file(self, file_id: str) -> SimpleNamespace:
        self.get_file_calls.append(file_id)
        return SimpleNamespace(file_id=file_id, file_path=self.file_path, file_size=self.file_size)

    async def download_file(self, file_path: str, destination) -> None:
        self.download_calls.append(file_path)
        destination.write(self.download_bytes)


@pytest.fixture(autouse=True)
def reset_runtime_state(monkeypatch):
    auth_module._subscription_cache.clear()
    auth_module._force_refresh_timestamps.clear()
    settings.dev_mode = False
    settings.dev_user_id = 1
    settings.dev_username = "local_admin"
    settings.dev_is_admin = True
    settings.dev_is_subscriber = True
    settings.init_data_max_age_seconds = 86400
    settings.init_data_max_future_skew_seconds = 60
    monkeypatch.setattr(main_module, "bot_username_cache", None)
    yield
    auth_module._subscription_cache.clear()
    auth_module._force_refresh_timestamps.clear()


@pytest.fixture
def fake_bot(monkeypatch):
    bot = FakeBot()
    monkeypatch.setattr(main_module, "bot", bot)
    return bot


@pytest.fixture
def env(tmp_path, monkeypatch, fake_bot):
    db_path = tmp_path / "pinbot_test.db"
    upload_dir = tmp_path / "uploads"
    upload_dir.mkdir()
    monkeypatch.setattr(settings, "db_path", str(db_path))
    monkeypatch.setattr(main_module, "UPLOAD_DIR", upload_dir)
    return SimpleNamespace(db_path=db_path, upload_dir=upload_dir, tmp_path=tmp_path)


@pytest.fixture
def client(env):
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def make_client(env):
    clients = []

    def _make(host: str = "testclient", base_url: str = "http://testserver"):
        test_client = TestClient(app, base_url=base_url, client=(host, 50000))
        test_client.__enter__()
        clients.append(test_client)
        return test_client

    yield _make
    for test_client in clients:
        test_client.__exit__(None, None, None)
