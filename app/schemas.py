import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, TypeAdapter, ValidationError, field_validator, model_validator

LOCAL_UPLOAD_PATH_RE = re.compile(r"^/static/uploads/[A-Za-z0-9._-]+$")
MAX_TITLE_LENGTH = 200
MAX_DESCRIPTION_LENGTH = 5000
MAX_SETTINGS_TEXT_LENGTH = 5000
MAX_FONT_CHOICE_LENGTH = 200
MAX_TAG_COUNT = 20
MAX_TAG_LENGTH = 50
MAX_URL_LENGTH = 2000

_HTTP_URL_ADAPTER = TypeAdapter(HttpUrl)
_FORBIDDEN_URL_CHARS = set("\"'<>`\\")


def _validate_asset_url(value: str | None) -> str | None:
    """Validate an asset URL.

    Local assets must be a plain filename directly under /static/uploads/.
    Remote assets must be valid https:// URLs (normalised via HttpUrl).
    """
    if value is None:
        return None
    if not isinstance(value, str):
        value = str(value)
    value = value.strip()
    if not value:
        return None
    if len(value) > MAX_URL_LENGTH:
        raise ValueError(f"Asset URL must be at most {MAX_URL_LENGTH} characters")
    if any(ord(ch) < 0x20 or ch in _FORBIDDEN_URL_CHARS for ch in value):
        raise ValueError("Asset URL contains invalid characters")
    if value.startswith("/static/uploads/"):
        if not LOCAL_UPLOAD_PATH_RE.fullmatch(value):
            raise ValueError("Invalid local upload path")
        filename = value.rsplit("/", 1)[-1]
        if filename in {".", ".."} or filename.startswith("."):
            raise ValueError("Invalid local upload path")
        return value
    try:
        parsed = _HTTP_URL_ADAPTER.validate_python(value)
    except ValidationError as exc:
        raise ValueError("Asset URL must be an https URL or a local /static/uploads/ path") from exc
    if parsed.scheme != "https":
        raise ValueError("External asset URLs must use https")
    return str(parsed)


def _clean_title(value: object) -> str:
    if not isinstance(value, str):
        raise ValueError("Title must be a string")
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("Title must not be empty")
    if len(cleaned) > MAX_TITLE_LENGTH:
        raise ValueError(f"Title must be at most {MAX_TITLE_LENGTH} characters")
    return cleaned


def _clean_description(value: object) -> str:
    if not isinstance(value, str):
        raise ValueError("Description must be a string")
    cleaned = value.strip()
    if len(cleaned) > MAX_DESCRIPTION_LENGTH:
        raise ValueError(f"Description must be at most {MAX_DESCRIPTION_LENGTH} characters")
    return cleaned


def _clean_optional_description(value: object) -> str | None:
    if value is None:
        return None
    return _clean_description(value)


def _clean_settings_text(value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("Setting text must be a string")
    cleaned = value.strip()
    if len(cleaned) > MAX_SETTINGS_TEXT_LENGTH:
        raise ValueError(f"Setting text must be at most {MAX_SETTINGS_TEXT_LENGTH} characters")
    return cleaned


def _clean_short_text(value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("Value must be a string")
    cleaned = value.strip()
    if len(cleaned) > MAX_FONT_CHOICE_LENGTH:
        raise ValueError(f"Value must be at most {MAX_FONT_CHOICE_LENGTH} characters")
    return cleaned


def _clean_post_url(value: object) -> str:
    if not isinstance(value, str):
        value = str(value)
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("Post URL must not be empty")
    if len(cleaned) > MAX_URL_LENGTH:
        raise ValueError(f"Post URL must be at most {MAX_URL_LENGTH} characters")
    if any(ord(ch) < 0x20 for ch in cleaned):
        raise ValueError("Post URL contains invalid characters")
    return cleaned


def _clean_tags(value: object) -> list[str]:
    if not isinstance(value, (list, tuple)):
        raise ValueError("Tags must be a list of strings")
    cleaned: list[str] = []
    for tag in value:
        if not isinstance(tag, str):
            raise ValueError("Tags must be strings")
        tag_value = tag.strip()
        if not tag_value:
            continue
        if len(tag_value) > MAX_TAG_LENGTH:
            raise ValueError(f"Each tag must be at most {MAX_TAG_LENGTH} characters")
        cleaned.append(tag_value)
    if len(cleaned) > MAX_TAG_COUNT:
        raise ValueError(f"At most {MAX_TAG_COUNT} tags are allowed")
    return cleaned


def _clean_optional_tags(value: object) -> list[str] | None:
    if value is None:
        return None
    return _clean_tags(value)


class CategoryCreate(BaseModel):
    title: str
    background_image: str | None = None
    banner_image: str | None = None
    description: str = ""
    card_style: Literal["wide", "tile"] = "wide"
    show_progress: bool = True

    _validate_title = field_validator("title", mode="before")(_clean_title)
    _validate_description = field_validator("description", mode="before")(_clean_description)
    _validate_background_image = field_validator("background_image", mode="before")(_validate_asset_url)
    _validate_banner_image = field_validator("banner_image", mode="before")(_validate_asset_url)


class CategoryUpdate(BaseModel):
    """Partial category update; omitted fields keep their existing DB values."""

    title: str
    background_image: str | None = None
    banner_image: str | None = None
    description: str | None = None
    card_style: Literal["wide", "tile"] | None = None
    show_progress: bool | None = None

    _validate_title = field_validator("title", mode="before")(_clean_title)
    _validate_description = field_validator("description", mode="before")(_clean_optional_description)
    _validate_background_image = field_validator("background_image", mode="before")(_validate_asset_url)
    _validate_banner_image = field_validator("banner_image", mode="before")(_validate_asset_url)

    @model_validator(mode="after")
    def _reject_explicit_nulls(self) -> "CategoryUpdate":
        for field in ("description", "card_style", "show_progress"):
            if field in self.model_fields_set and getattr(self, field) is None:
                raise ValueError(f"{field} must not be null")
        return self


class CategoryReorder(BaseModel):
    category_ids: list[int]


class ItemCreate(BaseModel):
    category_id: int
    title: str
    post_url: HttpUrl
    description: str = ""
    image_url: str | None = None
    tags: list[str] = Field(default_factory=list)

    _validate_title = field_validator("title", mode="before")(_clean_title)
    _validate_post_url = field_validator("post_url", mode="before")(_clean_post_url)
    _validate_description = field_validator("description", mode="before")(_clean_description)
    _validate_image_url = field_validator("image_url", mode="before")(_validate_asset_url)
    _validate_tags = field_validator("tags", mode="before")(_clean_tags)


class ItemUpdate(BaseModel):
    """Partial item update; omitted optional fields keep existing DB values."""

    title: str
    post_url: HttpUrl
    description: str | None = None
    image_url: str | None = None
    tags: list[str] | None = None

    _validate_title = field_validator("title", mode="before")(_clean_title)
    _validate_post_url = field_validator("post_url", mode="before")(_clean_post_url)
    _validate_description = field_validator("description", mode="before")(_clean_optional_description)
    _validate_image_url = field_validator("image_url", mode="before")(_validate_asset_url)
    _validate_tags = field_validator("tags", mode="before")(_clean_optional_tags)

    @model_validator(mode="after")
    def _reject_explicit_nulls(self) -> "ItemUpdate":
        for field in ("description", "tags"):
            if field in self.model_fields_set and getattr(self, field) is None:
                raise ValueError(f"{field} must not be null")
        return self


class ItemReorder(BaseModel):
    category_id: int
    item_ids: list[int]


_SETTINGS_TEXT_FIELDS = (
    "app_title",
    "locked_title",
    "locked_text",
    "join_button_text",
    "recheck_button_text",
    "categories_title",
    "item_count_label",
    "items_section_title",
    "favorites_button_text",
    "favorites_back_text",
    "favorites_title_text",
    "favorites_empty_text",
    "back_to_categories_text",
    "tag_filters_title",
    "tag_all_text",
    "body_font_label",
    "heading_font_label",
    "category_not_found_text",
    "category_banner_empty_text",
    "category_description_empty_text",
    "item_description_empty_text",
    "no_items_filtered_text",
    "category_card_photo_hint_text",
    "item_photo_hint_text",
    "progress_label_text",
    "progress_page_title_text",
    "progress_page_meta_text",
    "progress_card_meta_text",
    "admin_toggle_text",
    "admin_title",
    "create_category_button_text",
    "create_item_button_text",
)
_SETTINGS_NON_NULL_FIELDS = _SETTINGS_TEXT_FIELDS + (
    "body_font_choice",
    "heading_font_choice",
    "show_progress_enabled",
    "show_tags_enabled",
)


class AppSettingsUpdate(BaseModel):
    """Partial settings update.

    All fields are optional so both the full frontend payload and small
    partial updates (e.g. only ``main_background_image``) are accepted.
    Omitted fields are preserved by the endpoint via ``exclude_unset=True``.
    """

    model_config = ConfigDict(extra="ignore")

    app_title: str | None = None
    locked_title: str | None = None
    locked_text: str | None = None
    join_button_text: str | None = None
    recheck_button_text: str | None = None
    categories_title: str | None = None
    item_count_label: str | None = None
    items_section_title: str | None = None
    favorites_button_text: str | None = None
    favorites_back_text: str | None = None
    favorites_title_text: str | None = None
    favorites_empty_text: str | None = None
    back_to_categories_text: str | None = None
    tag_filters_title: str | None = None
    tag_all_text: str | None = None
    body_font_choice: str | None = None
    body_font_label: str | None = None
    body_font_url: str | None = None
    heading_font_choice: str | None = None
    heading_font_label: str | None = None
    heading_font_url: str | None = None
    category_not_found_text: str | None = None
    category_banner_empty_text: str | None = None
    category_description_empty_text: str | None = None
    item_description_empty_text: str | None = None
    no_items_filtered_text: str | None = None
    category_card_photo_hint_text: str | None = None
    item_photo_hint_text: str | None = None
    progress_label_text: str | None = None
    progress_page_title_text: str | None = None
    progress_page_meta_text: str | None = None
    progress_card_meta_text: str | None = None
    show_progress_enabled: bool | None = None
    show_tags_enabled: bool | None = None
    admin_toggle_text: str | None = None
    admin_title: str | None = None
    create_category_button_text: str | None = None
    create_item_button_text: str | None = None
    main_background_image: str | None = None

    _validate_text_fields = field_validator(*_SETTINGS_TEXT_FIELDS, mode="before")(_clean_settings_text)
    _validate_choice_fields = field_validator("body_font_choice", "heading_font_choice", mode="before")(_clean_short_text)
    _validate_asset_fields = field_validator(
        "body_font_url", "heading_font_url", "main_background_image", mode="before"
    )(_validate_asset_url)

    @model_validator(mode="after")
    def _reject_explicit_nulls(self) -> "AppSettingsUpdate":
        for field in _SETTINGS_NON_NULL_FIELDS:
            if field in self.model_fields_set and getattr(self, field) is None:
                raise ValueError(f"{field} must not be null")
        return self


class AssetCleanupRequest(BaseModel):
    asset_url: str

    _validate_asset_url_field = field_validator("asset_url", mode="before")(_validate_asset_url)
