from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    bot_token: str = Field(alias="BOT_TOKEN")
    webapp_url: str = Field(alias="WEBAPP_URL")
    channel_id: str = Field(alias="CHANNEL_ID")
    admin_ids: str = Field(alias="ADMIN_IDS")
    db_path: str = Field(default="./pinbot.db", alias="DB_PATH")
    host: str = Field(default="0.0.0.0", alias="HOST")
    port: int = Field(default=8000, alias="PORT")
    dev_mode: bool = Field(default=False, alias="DEV_MODE")
    dev_user_id: int = Field(default=1, alias="DEV_USER_ID")
    dev_username: str = Field(default="local_admin", alias="DEV_USERNAME")
    dev_is_subscriber: bool = Field(default=True, alias="DEV_IS_SUBSCRIBER")
    dev_is_admin: bool = Field(default=True, alias="DEV_IS_ADMIN")

    @property
    def admin_id_set(self) -> set[int]:
        return {int(x.strip()) for x in self.admin_ids.split(",") if x.strip()}


settings = Settings()
