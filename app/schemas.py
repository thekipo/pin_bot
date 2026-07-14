from pydantic import BaseModel, Field, HttpUrl, field_validator
from typing import Literal


def _validate_asset_url(value: str | None) -> str | None:
    if value in (None, ""):
        return None
    if isinstance(value, str) and value.startswith("/static/uploads/"):
        return value
    HttpUrl(value)
    return value


class CategoryCreate(BaseModel):
    title: str
    background_image: str | None = None
    banner_image: str | None = None
    description: str = ""
    card_style: Literal["wide", "tile"] = "wide"
    show_progress: bool = True

    _validate_background_image = field_validator("background_image", mode="before")(_validate_asset_url)
    _validate_banner_image = field_validator("banner_image", mode="before")(_validate_asset_url)


class CategoryUpdate(BaseModel):
    title: str
    background_image: str | None = None
    banner_image: str | None = None
    description: str = ""
    card_style: Literal["wide", "tile"] = "wide"
    show_progress: bool = True

    _validate_background_image = field_validator("background_image", mode="before")(_validate_asset_url)
    _validate_banner_image = field_validator("banner_image", mode="before")(_validate_asset_url)


class CategoryReorder(BaseModel):
    category_ids: list[int]


class ItemCreate(BaseModel):
    category_id: int
    title: str
    post_url: HttpUrl
    description: str = ""
    image_url: str | None = None
    tags: list[str] = Field(default_factory=list)

    _validate_image_url = field_validator("image_url", mode="before")(_validate_asset_url)


class ItemUpdate(BaseModel):
    title: str
    post_url: HttpUrl
    description: str = ""
    image_url: str | None = None
    tags: list[str] = Field(default_factory=list)

    _validate_image_url = field_validator("image_url", mode="before")(_validate_asset_url)


class ItemReorder(BaseModel):
    category_id: int
    item_ids: list[int]


class AppSettingsUpdate(BaseModel):
    app_title: str
    locked_title: str
    locked_text: str
    join_button_text: str
    recheck_button_text: str
    categories_title: str
    item_count_label: str
    items_section_title: str
    favorites_button_text: str
    favorites_title_text: str
    back_to_categories_text: str
    tag_filters_title: str
    tag_all_text: str
    progress_label_text: str
    progress_page_title_text: str
    body_font_choice: str = "manrope"
    body_font_label: str = ""
    body_font_url: str | None = None
    heading_font_choice: str = "manrope"
    heading_font_label: str = ""
    heading_font_url: str | None = None
    show_progress_enabled: bool = True
    show_tags_enabled: bool = True
    main_background_image: str | None = None

    _validate_main_background_image = field_validator("main_background_image", mode="before")(_validate_asset_url)


class AssetCleanupRequest(BaseModel):
    asset_url: str

    _validate_asset_url = field_validator("asset_url", mode="before")(_validate_asset_url)
