import io
import ipaddress
import logging
import re
import warnings
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4

from aiogram import Bot
from fastapi import Depends, FastAPI, File, Header, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps, ImageSequence, UnidentifiedImageError, features as pil_features

from app import db
from app.auth import (
    AuthContext,
    check_subscription,
    extract_user_from_init_data,
    parse_and_validate_init_data,
)
from app.config import settings
from app.schemas import (
    AssetCleanupRequest,
    AppSettingsUpdate,
    CategoryCreate,
    CategoryReorder,
    CategoryUpdate,
    ItemCreate,
    ItemReorder,
    ItemUpdate,
)

logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
UPLOAD_DIR = STATIC_DIR / "uploads"

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".heic", ".heif"}
FONT_EXTENSIONS = {".woff", ".woff2", ".ttf", ".otf"}
MAX_IMAGE_UPLOAD_BYTES = 8 * 1024 * 1024
MAX_FONT_UPLOAD_BYTES = 15 * 1024 * 1024
MAX_BOT_DOWNLOAD_BYTES = 20 * 1024 * 1024
MAX_REQUEST_BODY_BYTES = 20 * 1024 * 1024
UPLOAD_READ_CHUNK_SIZE = 1024 * 1024
# Methods for which an API client may send a request body. Browsers' fetch and
# FormData always include Content-Length; none of our clients stream a body.
_BODIED_HTTP_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
_MAX_VALIDATION_ERRORS = 50
_MAX_VALIDATION_LOC_PARTS = 20
_MAX_VALIDATION_MSG_CHARS = 300
MAX_IMAGE_PIXELS = 40_000_000
MAX_IMAGE_DIMENSION = 12_000
MAX_ANIMATION_FRAMES = 200
MAX_ANIMATION_TOTAL_PIXELS = 60_000_000
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS

LOCAL_UPLOAD_PATH_RE = re.compile(r"^/static/uploads/[A-Za-z0-9._-]+$")
_IMAGE_CONTENT_TYPES = {
    "image/jpeg",
    "image/jpg",
    "image/pjpeg",
    "image/png",
    "image/x-png",
    "image/gif",
    "image/webp",
    "image/bmp",
    "image/x-ms-bmp",
    "image/tiff",
    "image/heic",
    "image/heif",
    "image/heic-sequence",
    "image/heif-sequence",
}
_FONT_CONTENT_TYPES = {
    "font/woff",
    "font/woff2",
    "font/ttf",
    "font/otf",
    "application/font-woff",
    "application/font-woff2",
    "application/x-font-woff",
    "application/x-font-ttf",
    "application/x-font-truetype",
    "application/x-font-otf",
    "application/x-font-opentype",
    "application/font-sfnt",
}
_GENERIC_CONTENT_TYPES = {"", "application/octet-stream"}
_HEIF_BRANDS = {b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"hevm", b"hevs", b"mif1", b"msf1", b"heif"}
_PIL_IMAGE_FORMATS = {"JPEG", "MPO", "PNG", "GIF", "WEBP", "BMP", "TIFF"}
_WEBP_SAVE_SUPPORTED = pil_features.check("webp")
_FORWARDING_HEADERS = (
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-forwarded-port",
    "x-real-ip",
    "forwarded",
    "cf-connecting-ip",
    "true-client-ip",
    "x-client-ip",
    "x-original-forwarded-for",
    "via",
)
_LOCAL_DEV_HOSTNAMES = {"localhost", "127.0.0.1", "::1"}

SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; "
        "script-src 'self' https://telegram.org; "
        "style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data: blob: https:; "
        "font-src 'self' data: https:; "
        "connect-src 'self'; "
        "frame-src https://telegram.org; "
        "object-src 'none'; "
        "base-uri 'self'; "
        "form-action 'self'; "
        "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org"
    ),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
}

@asynccontextmanager
async def _lifespan(_app: FastAPI):
    await startup()
    yield


app = FastAPI(title="PinBot Mini App API", lifespan=_lifespan)


def _apply_security_headers(response) -> None:
    for header_name, header_value in SECURITY_HEADERS.items():
        response.headers[header_name] = header_value


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    """Apply security headers to every response, including static and errors."""
    path = request.url.path or ""
    is_api_request = path == "/api" or path.startswith("/api/")
    if (
        is_api_request
        and request.method in _BODIED_HTTP_METHODS
        and "transfer-encoding" in request.headers
    ):
        # Transfer-Encoding: chunked omits Content-Length, so the size pre-check
        # below would be bypassed and FastAPI would buffer an unbounded body
        # before auth/validation runs. The frontend never streams request
        # bodies, so require a Content-Length for body-bearing API calls.
        response = JSONResponse(
            status_code=411,
            content={"detail": "Transfer-Encoding is not supported; Content-Length is required"},
        )
        _apply_security_headers(response)
        return response
    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            parsed_length = int(content_length)
        except ValueError:
            parsed_length = -1
        if parsed_length < 0:
            response = JSONResponse(status_code=400, content={"detail": "Invalid Content-Length"})
            _apply_security_headers(response)
            return response
        if parsed_length > MAX_REQUEST_BODY_BYTES:
            response = JSONResponse(status_code=413, content={"detail": "Request body is too large"})
            _apply_security_headers(response)
            return response
    try:
        response = await call_next(request)
    except Exception:
        logger.exception("Unhandled error while processing %s %s", request.method, request.url.path)
        response = JSONResponse(status_code=500, content={"detail": "Internal server error"})
    _apply_security_headers(response)
    return response


@app.exception_handler(RequestValidationError)
async def request_validation_exception_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    """Return compact 422 errors without echoing the submitted input.

    FastAPI's default payload includes `input` (the offending value, which may
    be a multi-megabyte string) and sometimes `ctx`, allowing a client to
    amplify a small invalid request into a large response. Keep only
    loc/msg/type, bounded in size and count.
    """
    errors: list[dict] = []
    for error in exc.errors()[:_MAX_VALIDATION_ERRORS]:
        raw_loc = error.get("loc", ())
        if not isinstance(raw_loc, (list, tuple)):
            raw_loc = (raw_loc,)
        location = []
        for part in raw_loc[:_MAX_VALIDATION_LOC_PARTS]:
            if isinstance(part, str):
                location.append(part[:_MAX_VALIDATION_MSG_CHARS])
            elif isinstance(part, int) and not isinstance(part, bool):
                location.append(part)
            else:
                location.append(str(part)[:_MAX_VALIDATION_MSG_CHARS])
        errors.append(
            {
                "loc": location,
                "msg": str(error.get("msg", "Invalid value"))[:_MAX_VALIDATION_MSG_CHARS],
                "type": str(error.get("type", "value_error"))[:100],
            }
        )
    return JSONResponse(status_code=422, content={"detail": errors})


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

bot = Bot(token=settings.bot_token)
bot_username_cache: str | None = None


class UploadValidationError(Exception):
    """Safe, user-facing validation failure for uploaded assets."""

    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


def _safe_upload_filename(url: str | None) -> str | None:
    if not isinstance(url, str) or not LOCAL_UPLOAD_PATH_RE.fullmatch(url):
        return None
    filename = url.rsplit("/", 1)[-1]
    if filename in {".", ".."} or filename.startswith(".") or len(filename) > 255:
        return None
    return filename


def _is_local_upload_url(url: str | None) -> bool:
    return _safe_upload_filename(url) is not None


def _upload_url_to_path(url: str) -> Path:
    filename = _safe_upload_filename(url)
    if filename is None:
        raise ValueError("Invalid upload URL")
    base = UPLOAD_DIR.resolve()
    candidate = base / filename
    resolved = candidate.resolve()
    if resolved.parent != base:
        raise ValueError("Upload path escapes upload directory")
    return candidate


async def _cleanup_asset_if_unused(url: str | None) -> None:
    if not _is_local_upload_url(url):
        return
    if await db.is_asset_in_use(url):
        return
    try:
        file_path = _upload_url_to_path(url)
    except ValueError:
        logger.warning("Refusing to delete unsafe asset path: %r", url)
        return
    try:
        if file_path.is_file() or file_path.is_symlink():
            file_path.unlink(missing_ok=True)
    except OSError:
        logger.warning("Could not remove unused asset: %r", url, exc_info=True)


def _sniff_payload_kind(raw: bytes) -> tuple[str, str] | None:
    """Identify an upload from its magic bytes, ignoring client metadata."""
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image", ".png"
    if raw.startswith(b"\xff\xd8\xff"):
        return "image", ".jpg"
    if raw.startswith((b"GIF87a", b"GIF89a")):
        return "image", ".gif"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image", ".webp"
    if raw.startswith(b"BM"):
        return "image", ".bmp"
    if raw.startswith((b"II*\x00", b"MM\x00*")):
        return "image", ".tiff"
    if len(raw) >= 12 and raw[4:8] == b"ftyp":
        box_size = int.from_bytes(raw[0:4], "big")
        box_end = min(len(raw), box_size if 8 <= box_size <= 512 else 64)
        brands = [raw[8:12]]
        brands.extend(raw[offset : offset + 4] for offset in range(16, max(16, box_end - 3), 4))
        if any(brand in _HEIF_BRANDS for brand in brands):
            return "image", ".heic"
    if raw.startswith(b"wOFF"):
        return "font", ".woff"
    if raw.startswith(b"wOF2"):
        return "font", ".woff2"
    if raw.startswith(b"OTTO"):
        return "font", ".otf"
    if raw.startswith((b"\x00\x01\x00\x00", b"true")):
        return "font", ".ttf"
    return None


def _declared_upload_kind(filename: str | None, content_type: str | None) -> str | None:
    extension = Path(filename or "").suffix.lower()
    ctype = (content_type or "").split(";", 1)[0].strip().lower()
    if extension and extension not in IMAGE_EXTENSIONS and extension not in FONT_EXTENSIONS:
        raise UploadValidationError("Only image and font files are allowed")
    if ctype not in _GENERIC_CONTENT_TYPES and ctype not in _IMAGE_CONTENT_TYPES and ctype not in _FONT_CONTENT_TYPES:
        raise UploadValidationError("Only image and font files are allowed")
    if extension in IMAGE_EXTENSIONS and ctype in _FONT_CONTENT_TYPES:
        raise UploadValidationError("File content type does not match its extension")
    if extension in FONT_EXTENSIONS and ctype in _IMAGE_CONTENT_TYPES:
        raise UploadValidationError("File content type does not match its extension")

    if ctype in _IMAGE_CONTENT_TYPES:
        return "image"
    if ctype in _FONT_CONTENT_TYPES:
        return "font"
    if extension in IMAGE_EXTENSIONS:
        return "image"
    if extension in FONT_EXTENSIONS:
        return "font"
    return None


async def _read_upload_limited(file: UploadFile, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(UPLOAD_READ_CHUNK_SIZE)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise UploadValidationError("File is too large")
        chunks.append(chunk)
    return b"".join(chunks)


def _check_image_dimensions(img: Image.Image) -> int:
    width, height = img.size
    if width <= 0 or height <= 0:
        raise UploadValidationError("Invalid image dimensions")
    if width > MAX_IMAGE_DIMENSION or height > MAX_IMAGE_DIMENSION:
        raise UploadValidationError("Image dimensions are too large")
    if width * height > MAX_IMAGE_PIXELS:
        raise UploadValidationError("Image is too large")
    n_frames = getattr(img, "n_frames", 1) or 1
    if n_frames > MAX_ANIMATION_FRAMES:
        raise UploadValidationError("Image has too many frames")
    if n_frames > 1 and width * height * n_frames > MAX_ANIMATION_TOTAL_PIXELS:
        raise UploadValidationError("Animated image is too large")
    return n_frames


def _prepare_static_image(img: Image.Image) -> Image.Image:
    try:
        img = ImageOps.exif_transpose(img)
    except Exception:
        logger.debug("Could not apply EXIF orientation; continuing without it", exc_info=True)
    has_alpha = img.mode in {"RGBA", "LA", "PA"} or (img.mode == "P" and "transparency" in img.info)
    if has_alpha:
        return img.convert("RGBA")
    return img.convert("RGB")


def _encode_image(img: Image.Image, target_format: str) -> bytes:
    buffer = io.BytesIO()
    if target_format == "JPEG":
        if img.mode == "RGBA":
            background = Image.new("RGB", img.size, (255, 255, 255))
            background.paste(img, mask=img.getchannel("A"))
            img = background
        elif img.mode != "RGB":
            img = img.convert("RGB")
        img.save(buffer, format="JPEG", quality=90, optimize=True, progressive=True)
    elif target_format == "PNG":
        if img.mode not in {"RGB", "RGBA"}:
            img = img.convert("RGBA" if "A" in img.getbands() else "RGB")
        img.save(buffer, format="PNG", optimize=True)
    elif target_format == "WEBP":
        if img.mode not in {"RGB", "RGBA"}:
            img = img.convert("RGBA" if "A" in img.getbands() else "RGB")
        img.save(buffer, format="WEBP", quality=90, method=4)
    else:
        raise UploadValidationError("Unsupported image format")
    return buffer.getvalue()


def _reencode_static(img: Image.Image, image_format: str) -> tuple[bytes, str]:
    prepared = _prepare_static_image(img)
    if image_format in {"JPEG", "MPO"}:
        target_format, extension = "JPEG", ".jpg"
    elif image_format in {"PNG", "GIF", "BMP"}:
        target_format, extension = "PNG", ".png"
    elif image_format == "TIFF":
        target_format, extension = ("PNG", ".png") if prepared.mode == "RGBA" else ("JPEG", ".jpg")
    elif image_format == "WEBP":
        target_format, extension = ("WEBP", ".webp") if _WEBP_SAVE_SUPPORTED else ("PNG", ".png")
    else:
        raise UploadValidationError("Unsupported image format")

    data = _encode_image(prepared, target_format)
    if len(data) > MAX_IMAGE_UPLOAD_BYTES and target_format == "PNG" and prepared.mode == "RGB":
        data = _encode_image(prepared, "JPEG")
        extension = ".jpg"
    return data, extension


def _reencode_animated(img: Image.Image, image_format: str) -> tuple[bytes, str]:
    frames: list[Image.Image] = []
    durations: list[int] = []
    loop = img.info.get("loop", 0)
    try:
        loop = max(int(loop), 0)
    except (TypeError, ValueError):
        loop = 0

    for frame in ImageSequence.Iterator(img):
        frame.load()
        frames.append(frame.convert("RGBA").copy())
        if len(frames) > MAX_ANIMATION_FRAMES:
            raise UploadValidationError("Image has too many frames")
        duration = frame.info.get("duration", img.info.get("duration", 100))
        try:
            duration = int(duration)
        except (TypeError, ValueError):
            duration = 100
        durations.append(max(duration, 20))

    buffer = io.BytesIO()
    if image_format == "GIF":
        frames[0].save(
            buffer,
            format="GIF",
            save_all=True,
            append_images=frames[1:],
            duration=durations,
            loop=loop,
            disposal=2,
            optimize=False,
        )
        return buffer.getvalue(), ".gif"
    if image_format == "WEBP" and _WEBP_SAVE_SUPPORTED:
        frames[0].save(
            buffer,
            format="WEBP",
            save_all=True,
            append_images=frames[1:],
            duration=durations,
            loop=loop,
            quality=90,
            method=4,
        )
        return buffer.getvalue(), ".webp"
    # Fallback: keep the first frame as a safe static image.
    return _reencode_static(img, image_format)


def _verify_reencoded_output(data: bytes, expected_extension: str) -> None:
    sniffed = _sniff_payload_kind(data)
    if not sniffed or sniffed[0] != "image" or sniffed[1] != expected_extension:
        raise UploadValidationError("Image conversion produced an unexpected format")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as reencoded:
                reencoded.load()
    except Exception as exc:
        logger.warning("Re-encoded image failed verification: %s", exc)
        raise UploadValidationError("Image conversion failed") from exc


def _process_image_bytes(raw: bytes) -> tuple[bytes, str]:
    if len(raw) > MAX_IMAGE_UPLOAD_BYTES:
        raise UploadValidationError("File is too large")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(raw)) as probe:
                image_format = (probe.format or "").upper()
                if image_format not in _PIL_IMAGE_FORMATS:
                    raise UploadValidationError("Unsupported image format")
                n_frames = _check_image_dimensions(probe)
                probe.verify()
            with Image.open(io.BytesIO(raw)) as img:
                img.load()
                if n_frames > 1 and image_format in {"GIF", "WEBP"}:
                    data, extension = _reencode_animated(img, image_format)
                else:
                    data, extension = _reencode_static(img, image_format)
    except UploadValidationError:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise UploadValidationError("Image is too large") from exc
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, EOFError, IndexError) as exc:
        logger.warning("Rejected invalid image upload: %s", exc)
        raise UploadValidationError("Invalid or corrupted image file") from exc
    except Exception as exc:
        logger.warning("Failed to process uploaded image: %s", exc)
        raise UploadValidationError("Invalid or corrupted image file") from exc

    if len(data) > MAX_IMAGE_UPLOAD_BYTES:
        raise UploadValidationError("Image is too large after processing")
    _verify_reencoded_output(data, extension)
    return data, extension


def _process_font_bytes(raw: bytes, extension: str) -> tuple[bytes, str]:
    if len(raw) > MAX_FONT_UPLOAD_BYTES:
        raise UploadValidationError("File is too large")
    if extension in {".woff", ".woff2"}:
        min_header = 44 if extension == ".woff" else 48
        if len(raw) < min_header:
            raise UploadValidationError("Invalid or corrupted font file")
        declared_length = int.from_bytes(raw[8:12], "big")
        if declared_length < min_header or declared_length > len(raw):
            raise UploadValidationError("Invalid or corrupted font file")
        # Strip trailing bytes beyond the declared WOFF/WOFF2 container size.
        raw = raw[:declared_length]
    elif extension in {".ttf", ".otf"}:
        if len(raw) < 12:
            raise UploadValidationError("Invalid or corrupted font file")
        num_tables = int.from_bytes(raw[4:6], "big")
        if num_tables < 1 or num_tables > 200 or 12 + num_tables * 16 > len(raw):
            raise UploadValidationError("Invalid or corrupted font file")
        for index in range(num_tables):
            record_start = 12 + index * 16
            offset = int.from_bytes(raw[record_start + 8 : record_start + 12], "big")
            length = int.from_bytes(raw[record_start + 12 : record_start + 16], "big")
            if offset > len(raw) or offset + length > len(raw):
                raise UploadValidationError("Invalid or corrupted font file")
    else:
        raise UploadValidationError("Unsupported font format")
    return raw, extension


def _prepare_upload(raw: bytes, filename: str | None, content_type: str | None) -> tuple[bytes, str]:
    if not raw:
        raise UploadValidationError("File is empty")
    declared_kind = _declared_upload_kind(filename, content_type)
    sniffed = _sniff_payload_kind(raw)
    if sniffed is None:
        raise UploadValidationError("Unsupported or invalid file type")
    kind, extension = sniffed
    if declared_kind is not None and declared_kind != kind:
        raise UploadValidationError("File content does not match its declared type")
    if kind == "image":
        if extension == ".heic":
            raise UploadValidationError(
                "HEIC/HEIF не поддерживается. Сохраните изображение как JPG или PNG и попробуйте снова."
            )
        if len(raw) > MAX_IMAGE_UPLOAD_BYTES:
            raise UploadValidationError("File is too large")
        return _process_image_bytes(raw)
    if len(raw) > MAX_FONT_UPLOAD_BYTES:
        raise UploadValidationError("File is too large")
    return _process_font_bytes(raw, extension)


def _normalize_uploaded_image(raw: bytes, suffix: str, content_type: str | None) -> tuple[bytes, str]:
    """Backward-compatible helper used by the bot; raises HTTPException(400)."""
    filename = f"upload{suffix}" if suffix else None
    try:
        return _prepare_upload(raw, filename, content_type)
    except UploadValidationError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc


async def _get_bot_username() -> str:
    global bot_username_cache
    if bot_username_cache:
        return bot_username_cache
    me = await bot.get_me()
    bot_username_cache = me.username or ""
    if not bot_username_cache:
        raise HTTPException(status_code=500, detail="Bot username is not available")
    return bot_username_cache


async def startup() -> None:
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    await db.init_db()
    if settings.dev_mode:
        logger.warning(
            "DEV_MODE is enabled: headerless requests are treated as a dev admin only from loopback "
            "clients (127.0.0.1, ::1, localhost, testclient). Disable DEV_MODE in production."
        )
    logger.info("PinBot API started")


@app.get("/")
async def root() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


def _is_loopback_host(host: str | None) -> bool:
    if not host:
        return False
    if host.lower() in {"localhost", "testclient"}:
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    if address.is_loopback:
        return True
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        return address.ipv4_mapped.is_loopback
    return False


def _parse_host_header(value: str | None) -> str | None:
    """Extract the hostname from a Host header (with optional port)."""
    if not value:
        return None
    value = value.strip().lower()
    if value.startswith("["):
        closing = value.find("]")
        if closing == -1:
            return None
        host = value[1:closing]
        remainder = value[closing + 1 :]
        if remainder and not (remainder.startswith(":") and remainder[1:].isdigit()):
            return None
        return host
    if value.count(":") > 1:
        return None
    if ":" in value:
        host, port = value.rsplit(":", 1)
        if not port.isdigit():
            return None
        return host
    return value


def _has_proxy_headers(request: Request) -> bool:
    for header_name in request.headers:
        if header_name in _FORWARDING_HEADERS or header_name.startswith("x-forwarded-"):
            return True
    return False


def _dev_fallback_allowed(request: Request) -> bool:
    """DEV_MODE headerless admin is only allowed for direct local requests.

    A local reverse proxy makes every remote request look loopback, so we also
    require a local Host header and reject any forwarding/proxy headers.
    """
    client_host = request.client.host if request.client else None
    if not _is_loopback_host(client_host):
        return False
    if _has_proxy_headers(request):
        return False
    hostname = _parse_host_header(request.headers.get("host"))
    if hostname is None:
        return False
    allowed_hostnames = set(_LOCAL_DEV_HOSTNAMES)
    # Starlette's TestClient uses client "testclient" and Host "testserver".
    if client_host == "testclient":
        allowed_hostnames.add("testserver")
    return hostname in allowed_hostnames


def _query_flag_is_truthy(value: str | None) -> bool:
    return bool(value and value.strip().lower() in {"1", "true", "yes", "on"})


def _wants_subscription_refresh(request: Request) -> bool:
    return request.url.path == "/api/me" and _query_flag_is_truthy(request.query_params.get("refresh"))


async def get_auth_context(request: Request, x_telegram_init_data: str = Header(default="")) -> AuthContext:
    if settings.dev_mode and not x_telegram_init_data:
        client_host = request.client.host if request.client else None
        if not _dev_fallback_allowed(request):
            logger.warning(
                "Rejected DEV_MODE fallback: client_host=%s host=%r forwarded=%s",
                client_host,
                request.headers.get("host"),
                _has_proxy_headers(request),
            )
            raise HTTPException(status_code=401, detail="Missing Telegram auth header")
        return AuthContext(
            user_id=settings.dev_user_id,
            username=settings.dev_username,
            first_name="Local",
            last_name="Admin",
            is_admin=settings.dev_is_admin,
            is_subscriber=settings.dev_is_subscriber,
            subscription_reason=None,
        )

    if not x_telegram_init_data:
        raise HTTPException(status_code=401, detail="Missing Telegram auth header")

    parsed = parse_and_validate_init_data(x_telegram_init_data)
    user_data = extract_user_from_init_data(parsed)
    user_id = user_data["id"]
    username = user_data.get("username")
    first_name = user_data.get("first_name")
    last_name = user_data.get("last_name")

    is_subscriber, subscription_reason = await check_subscription(
        bot,
        user_id,
        force=_wants_subscription_refresh(request),
    )
    is_admin = user_id in settings.admin_id_set

    return AuthContext(
        user_id=user_id,
        username=username,
        first_name=first_name,
        last_name=last_name,
        is_admin=is_admin,
        is_subscriber=is_subscriber,
        subscription_reason=subscription_reason,
    )


@app.get("/api/me")
async def me(ctx: AuthContext = Depends(get_auth_context)) -> dict:
    name_parts = [x for x in [ctx.first_name, ctx.last_name] if x]
    display_name = " ".join(name_parts).strip()
    if not display_name and ctx.username:
        display_name = f"@{ctx.username}"
    if not display_name:
        display_name = f"ID {ctx.user_id}"
    return {
        "user_id": ctx.user_id,
        "username": ctx.username,
        "first_name": ctx.first_name,
        "last_name": ctx.last_name,
        "display_name": display_name,
        "is_admin": ctx.is_admin,
        "is_subscriber": ctx.is_subscriber,
        "has_access": ctx.has_access,
        "subscription_reason": ctx.subscription_reason,
        "channel_id": settings.channel_id,
    }


@app.get("/api/navigation")
async def navigation(ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.has_access:
        raise HTTPException(status_code=403, detail="Subscription required")
    return {
        "categories": await db.fetch_categories_with_items(),
        "favorite_item_ids": await db.fetch_favorite_item_ids(ctx.user_id),
        "viewed_item_ids": await db.fetch_viewed_item_ids(ctx.user_id),
    }


@app.get("/api/favorites")
async def favorites(ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.has_access:
        raise HTTPException(status_code=403, detail="Subscription required")
    return {"item_ids": await db.fetch_favorite_item_ids(ctx.user_id)}


@app.post("/api/favorites/{item_id}")
async def add_favorite(item_id: int, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.has_access:
        raise HTTPException(status_code=403, detail="Subscription required")
    ok = await db.add_favorite(ctx.user_id, item_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Item not found")
    return {"ok": True}


@app.delete("/api/favorites/{item_id}")
async def remove_favorite(item_id: int, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.has_access:
        raise HTTPException(status_code=403, detail="Subscription required")
    await db.remove_favorite(ctx.user_id, item_id)
    return {"ok": True}


@app.post("/api/views/{item_id}")
async def mark_view(item_id: int, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.has_access:
        raise HTTPException(status_code=403, detail="Subscription required")
    click_ok = await db.log_item_click(ctx.user_id, item_id)
    if not click_ok:
        raise HTTPException(status_code=404, detail="Item not found")
    ok = await db.mark_item_viewed(ctx.user_id, item_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Item not found")
    return {"ok": True}


@app.get("/api/stats/clicks")
async def click_stats(full: bool = False, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    return await db.fetch_click_stats(full=full, summary_limit=10)


@app.get("/api/settings")
async def app_settings(ctx: AuthContext = Depends(get_auth_context)) -> dict:
    settings_payload = await db.get_app_settings()
    return {
        "settings": settings_payload,
        "is_admin": ctx.is_admin,
    }


@app.put("/api/settings")
async def edit_app_settings(payload: AppSettingsUpdate, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    old_settings = await db.get_app_settings()
    updated = payload.model_dump(exclude_unset=True)
    for asset_key in ("main_background_image", "body_font_url", "heading_font_url"):
        if asset_key in updated:
            value = updated[asset_key]
            updated[asset_key] = str(value) if value else None
    merged_settings = {**old_settings, **updated}
    await db.update_app_settings(merged_settings)

    for asset_key in ("main_background_image", "body_font_url", "heading_font_url"):
        old_value = old_settings.get(asset_key)
        new_value = merged_settings.get(asset_key)
        if old_value != new_value:
            await _cleanup_asset_if_unused(old_value)
    return {"ok": True}


@app.post("/api/categories")
async def add_category(payload: CategoryCreate, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    category_id = await db.create_category(
        title=payload.title,
        background_image=str(payload.background_image) if payload.background_image else None,
        banner_image=str(payload.banner_image) if payload.banner_image else None,
        description=payload.description,
        card_style=payload.card_style,
        show_progress=payload.show_progress,
    )
    return {"id": category_id}


@app.put("/api/categories/{category_id}")
async def edit_category(
    category_id: int,
    payload: CategoryUpdate,
    ctx: AuthContext = Depends(get_auth_context),
) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    old_category = await db.get_category(category_id)
    if not old_category:
        raise HTTPException(status_code=404, detail="Category not found")

    fields_set = payload.model_fields_set
    old_bg = old_category.get("background_image")
    old_banner = old_category.get("banner_image")
    if "background_image" in fields_set:
        new_bg = str(payload.background_image) if payload.background_image else None
    else:
        new_bg = old_bg
    if "banner_image" in fields_set:
        new_banner = str(payload.banner_image) if payload.banner_image else None
    else:
        new_banner = old_banner
    description = payload.description if "description" in fields_set else old_category["description"]
    card_style = payload.card_style if "card_style" in fields_set else old_category["card_style"]
    show_progress = payload.show_progress if "show_progress" in fields_set else old_category["show_progress"]

    ok = await db.update_category(
        category_id,
        payload.title,
        new_bg,
        new_banner,
        description,
        card_style,
        show_progress,
    )
    if not ok:
        raise HTTPException(status_code=404, detail="Category not found")
    if old_bg != new_bg:
        await _cleanup_asset_if_unused(old_bg)
    if old_banner != new_banner:
        await _cleanup_asset_if_unused(old_banner)
    return {"ok": True}


@app.delete("/api/categories/{category_id}")
async def remove_category(category_id: int, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    old_assets = await db.get_category_assets(category_id)
    old_item_assets = await db.get_item_assets_by_category(category_id)
    ok = await db.delete_category(category_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Category not found")
    to_cleanup = []
    if old_assets:
        to_cleanup.extend([old_assets.get("background_image"), old_assets.get("banner_image")])
    to_cleanup.extend(old_item_assets)
    for url in set(filter(None, to_cleanup)):
        await _cleanup_asset_if_unused(url)
    return {"ok": True}


@app.put("/api/reorder/categories")
async def reorder_categories(payload: CategoryReorder, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    await db.reorder_categories(payload.category_ids)
    return {"ok": True}


@app.post("/api/items")
async def add_item(payload: ItemCreate, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    try:
        item_id = await db.create_item(
            payload.category_id,
            payload.title,
            str(payload.post_url),
            payload.description,
            str(payload.image_url) if payload.image_url else None,
            payload.tags,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"id": item_id}


@app.put("/api/items/{item_id}")
async def edit_item(item_id: int, payload: ItemUpdate, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    old_item = await db.get_item(item_id)
    if not old_item:
        raise HTTPException(status_code=404, detail="Item not found")

    fields_set = payload.model_fields_set
    old_image = old_item.get("image_url")
    if "image_url" in fields_set:
        new_image = str(payload.image_url) if payload.image_url else None
    else:
        new_image = old_image
    description = payload.description if "description" in fields_set else old_item["description"]
    tags = payload.tags if "tags" in fields_set else old_item["tags"]

    ok = await db.update_item(
        item_id,
        payload.title,
        str(payload.post_url),
        description,
        new_image,
        tags,
    )
    if not ok:
        raise HTTPException(status_code=404, detail="Item not found")
    if old_image != new_image:
        await _cleanup_asset_if_unused(old_image)
    return {"ok": True}


@app.delete("/api/items/{item_id}")
async def remove_item(item_id: int, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    old_image = await db.get_item_asset(item_id)
    ok = await db.delete_item(item_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Item not found")
    await _cleanup_asset_if_unused(old_image)
    return {"ok": True}


@app.put("/api/reorder/items")
async def reorder_items(payload: ItemReorder, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    await db.reorder_items(payload.category_id, payload.item_ids)
    return {"ok": True}


@app.post("/api/uploads")
async def upload_image(file: UploadFile = File(...), ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    try:
        declared_kind = _declared_upload_kind(file.filename, file.content_type)
        read_limit = MAX_IMAGE_UPLOAD_BYTES if declared_kind == "image" else MAX_FONT_UPLOAD_BYTES
        raw = await _read_upload_limited(file, read_limit)
        processed, extension = _prepare_upload(raw, file.filename, file.content_type)
    except UploadValidationError as exc:
        raise HTTPException(status_code=400, detail=exc.message) from exc

    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid4().hex}{extension}"
    target = UPLOAD_DIR / filename
    target.write_bytes(processed)
    return {"url": f"/static/uploads/{filename}"}


@app.post("/api/bot-uploads")
async def create_bot_upload(ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    token = uuid4().hex
    await db.create_bot_upload_request(token=token, user_id=ctx.user_id, kind="image")
    bot_username = await _get_bot_username()
    deep_link = f"https://t.me/{bot_username}?start={quote(f'upload_{token}')}"
    return {
        "token": token,
        "deep_link": deep_link,
        "bot_username": bot_username,
    }


@app.get("/api/bot-uploads/{token}")
async def get_bot_upload(token: str, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    row = await db.get_bot_upload_request(token=token, user_id=ctx.user_id)
    if not row:
        raise HTTPException(status_code=404, detail="Upload request not found")
    return row


@app.post("/api/uploads/cleanup")
async def cleanup_uploaded_asset(payload: AssetCleanupRequest, ctx: AuthContext = Depends(get_auth_context)) -> dict:
    if not ctx.is_admin:
        raise HTTPException(status_code=403, detail="Admin only")
    await _cleanup_asset_if_unused(payload.asset_url)
    return {"ok": True}
