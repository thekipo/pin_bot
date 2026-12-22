// Asset validation, storage and lookup for the serverless build.
//
// No filesystem/Pillow in V8: uploads are validated from magic bytes + parsed
// headers (dimensions/frames) and stored verbatim as BLOBs in the `assets`
// table, addressed as asset://<32 lowercase hex>. Images are NOT re-encoded.

import { db } from 'sdk';
import { eq, sql } from 'sdk/db';
import { assets } from '../schema.js';
import { CONFIG } from './config.js';
import {
  apiError,
  describeError,
  UploadValidationError,
} from './errors.js';
import {
  decodeBase64,
  encodeBase64,
  isValidBase64,
  toUint8Array,
} from './base64.js';
import {
  ASSET_ID_RE,
  ASSET_URL_RE,
  CONTROL_CHAR_RE,
  getExtension,
  hasOwn,
} from './util.js';

export const HEIC_UNSUPPORTED_MESSAGE =
  'HEIC/HEIF не поддерживается. Сохраните изображение как JPG или PNG и попробуйте снова.';

const IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.gif',
  '.webp',
  '.bmp',
  '.tif',
  '.tiff',
  '.heic',
  '.heif',
]);
export const FONT_EXTENSIONS = new Set(['.woff', '.woff2', '.ttf', '.otf']);

const IMAGE_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/pjpeg',
  'image/png',
  'image/x-png',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/x-ms-bmp',
  'image/tiff',
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence',
]);
const FONT_CONTENT_TYPES = new Set([
  'font/woff',
  'font/woff2',
  'font/ttf',
  'font/otf',
  'application/font-woff',
  'application/font-woff2',
  'application/x-font-woff',
  'application/x-font-ttf',
  'application/x-font-truetype',
  'application/x-font-otf',
  'application/x-font-opentype',
  'application/font-sfnt',
]);
const GENERIC_CONTENT_TYPES = new Set(['', 'application/octet-stream']);
const HEIF_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1', 'heif'];

const MIME_BY_EXTENSION = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

const MAX_FILENAME_LENGTH = 255;
const MAX_CONTENT_TYPE_LENGTH = 100;
const MAX_ENCODED_BASE64_LENGTH = Math.ceil(CONFIG.maxAssetBytes / 3) * 4;

// ---------------------------------------------------------------------------
// Byte helpers
// ---------------------------------------------------------------------------

function corrupt() {
  return new UploadValidationError('Invalid or corrupted image file');
}

function u16be(b, o) {
  return (b[o] << 8) | b[o + 1];
}
function u16le(b, o) {
  return b[o] | (b[o + 1] << 8);
}
function u24le(b, o) {
  return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
}
function u32be(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}
function u32le(b, o) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}
function i32le(b, o) {
  return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
}
function asciiAt(b, o, length) {
  if (o < 0 || o + length > b.length) return '';
  let out = '';
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(b[o + i]);
  return out;
}
function startsWithBytes(raw, signature) {
  if (raw.length < signature.length) return false;
  for (let i = 0; i < signature.length; i += 1) {
    if (raw[i] !== signature[i]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Magic sniffing (mirrors app/main.py _sniff_payload_kind)
// ---------------------------------------------------------------------------

export function sniffPayloadKind(raw) {
  const len = raw.length;
  if (startsWithBytes(raw, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { kind: 'image', extension: '.png' };
  }
  if (len >= 3 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff) {
    return { kind: 'image', extension: '.jpg' };
  }
  if (len >= 6 && (asciiAt(raw, 0, 6) === 'GIF87a' || asciiAt(raw, 0, 6) === 'GIF89a')) {
    return { kind: 'image', extension: '.gif' };
  }
  if (len >= 12 && asciiAt(raw, 0, 4) === 'RIFF' && asciiAt(raw, 8, 4) === 'WEBP') {
    return { kind: 'image', extension: '.webp' };
  }
  if (len >= 2 && raw[0] === 0x42 && raw[1] === 0x4d) {
    return { kind: 'image', extension: '.bmp' };
  }
  if (
    len >= 4 &&
    ((raw[0] === 0x49 && raw[1] === 0x49 && raw[2] === 0x2a && raw[3] === 0x00) ||
      (raw[0] === 0x4d && raw[1] === 0x4d && raw[2] === 0x00 && raw[3] === 0x2a))
  ) {
    return { kind: 'image', extension: '.tiff' };
  }
  if (len >= 12 && asciiAt(raw, 4, 4) === 'ftyp') {
    const boxSize = u32be(raw, 0);
    const boxEnd = Math.min(len, boxSize >= 8 && boxSize <= 512 ? boxSize : 64);
    const brands = [asciiAt(raw, 8, 4)];
    for (let offset = 16; offset + 4 <= boxEnd; offset += 4) brands.push(asciiAt(raw, offset, 4));
    if (brands.some((brand) => HEIF_BRANDS.includes(brand))) {
      return { kind: 'image', extension: '.heic' };
    }
  }
  if (len >= 4 && asciiAt(raw, 0, 4) === 'wOFF') return { kind: 'font', extension: '.woff' };
  if (len >= 4 && asciiAt(raw, 0, 4) === 'wOF2') return { kind: 'font', extension: '.woff2' };
  if (len >= 4 && asciiAt(raw, 0, 4) === 'OTTO') return { kind: 'font', extension: '.otf' };
  if (
    len >= 4 &&
    ((raw[0] === 0x00 && raw[1] === 0x01 && raw[2] === 0x00 && raw[3] === 0x00) ||
      asciiAt(raw, 0, 4) === 'true')
  ) {
    return { kind: 'font', extension: '.ttf' };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Declared metadata validation (mirrors app/main.py _declared_upload_kind)
// ---------------------------------------------------------------------------

export function sanitizeUploadMetadata(filename, contentType) {
  let name = null;
  if (filename !== undefined && filename !== null) {
    if (typeof filename !== 'string') throw new UploadValidationError('Invalid filename');
    if (filename.length > MAX_FILENAME_LENGTH || CONTROL_CHAR_RE.test(filename)) {
      throw new UploadValidationError('Invalid filename');
    }
    const trimmed = filename.trim();
    name = trimmed || null;
  }
  let rawContentType = '';
  if (contentType !== undefined && contentType !== null) {
    if (typeof contentType !== 'string') throw new UploadValidationError('Invalid content type');
    if (contentType.length > MAX_CONTENT_TYPE_LENGTH || CONTROL_CHAR_RE.test(contentType)) {
      throw new UploadValidationError('Invalid content type');
    }
    rawContentType = contentType;
  }
  const extension = name ? getExtension(name) : '';
  const ctype = rawContentType.split(';')[0].trim().toLowerCase();
  return { name, extension, contentType: ctype };
}

export function declaredUploadKind(name, ctype) {
  const extension = name ? getExtension(name) : '';
  if (extension && !IMAGE_EXTENSIONS.has(extension) && !FONT_EXTENSIONS.has(extension)) {
    throw new UploadValidationError('Only image and font files are allowed');
  }
  if (
    ctype &&
    !GENERIC_CONTENT_TYPES.has(ctype) &&
    !IMAGE_CONTENT_TYPES.has(ctype) &&
    !FONT_CONTENT_TYPES.has(ctype)
  ) {
    throw new UploadValidationError('Only image and font files are allowed');
  }
  if (IMAGE_EXTENSIONS.has(extension) && FONT_CONTENT_TYPES.has(ctype)) {
    throw new UploadValidationError('File content type does not match its extension');
  }
  if (FONT_EXTENSIONS.has(extension) && IMAGE_CONTENT_TYPES.has(ctype)) {
    throw new UploadValidationError('File content type does not match its extension');
  }
  if (IMAGE_CONTENT_TYPES.has(ctype)) return 'image';
  if (FONT_CONTENT_TYPES.has(ctype)) return 'font';
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (FONT_EXTENSIONS.has(extension)) return 'font';
  return null;
}

// ---------------------------------------------------------------------------
// Image header parsers (dimensions + animation frames; no pixel decoding)
// ---------------------------------------------------------------------------

function checkImageDimensions(width, height, frames) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new UploadValidationError('Invalid image dimensions');
  }
  if (width > CONFIG.maxImageDimension || height > CONFIG.maxImageDimension) {
    throw new UploadValidationError('Image dimensions are too large');
  }
  const pixels = width * height;
  if (pixels > CONFIG.maxImagePixels) {
    throw new UploadValidationError('Image is too large');
  }
  const frameCount =
    typeof frames === 'number' && Number.isFinite(frames) && frames > 1 ? Math.floor(frames) : 1;
  if (frameCount > CONFIG.maxAnimationFrames) {
    throw new UploadValidationError('Image has too many frames');
  }
  if (frameCount > 1 && pixels * frameCount > CONFIG.maxAnimationTotalPixels) {
    throw new UploadValidationError('Animated image is too large');
  }
}

function parsePng(raw) {
  const len = raw.length;
  let offset = 8;
  let ihdr = null;
  let sawIdat = false;
  let sawIend = false;
  let sawActl = false;
  let frames = 1;
  while (offset + 8 <= len) {
    const chunkLength = u32be(raw, offset);
    const type = asciiAt(raw, offset + 4, 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLength;
    if (chunkLength > 0x7fffffff || dataEnd + 4 > len) throw corrupt();
    if (type === 'IHDR') {
      if (ihdr || chunkLength < 13) throw corrupt();
      const bitDepth = raw[dataStart + 8];
      const colorType = raw[dataStart + 9];
      if (![1, 2, 4, 8, 16].includes(bitDepth) || ![0, 2, 3, 4, 6].includes(colorType)) {
        throw corrupt();
      }
      ihdr = { width: u32be(raw, dataStart), height: u32be(raw, dataStart + 4) };
    } else if (type === 'IDAT') {
      sawIdat = true;
    } else if (type === 'acTL') {
      if (chunkLength < 8) throw corrupt();
      const declaredFrames = u32be(raw, dataStart);
      if (declaredFrames > 0) {
        frames = declaredFrames;
        sawActl = true;
      }
    } else if (type === 'IEND') {
      sawIend = true;
      offset = dataEnd + 4;
      break;
    }
    offset = dataEnd + 4;
  }
  if (!ihdr || !sawIdat || !sawIend) throw corrupt();
  return { width: ihdr.width, height: ihdr.height, frames: sawActl ? frames : 1 };
}

function isJpegSofMarker(marker) {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 &&
    marker !== 0xc8 &&
    marker !== 0xcc
  );
}

function parseJpeg(raw) {
  const len = raw.length;
  let offset = 2;
  let width = 0;
  let height = 0;
  let foundSof = false;
  let foundSos = false;
  while (offset < len) {
    if (raw[offset] !== 0xff) throw corrupt();
    while (offset < len && raw[offset] === 0xff) offset += 1;
    if (offset >= len) throw corrupt();
    const marker = raw[offset];
    offset += 1;
    if (marker === 0xd8) continue; // SOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone
    if (marker === 0xd9) break; // EOI
    if (offset + 2 > len) throw corrupt();
    const segmentLength = u16be(raw, offset);
    if (segmentLength < 2) throw corrupt();
    const segmentEnd = offset + segmentLength;
    if (segmentEnd > len) throw corrupt();
    if (marker === 0xda) {
      foundSos = true;
      if (segmentEnd >= len) throw corrupt(); // no scan data after SOS header
      break;
    }
    if (isJpegSofMarker(marker)) {
      if (segmentLength < 7) throw corrupt();
      if (!foundSof) {
        height = u16be(raw, offset + 3);
        width = u16be(raw, offset + 5);
        foundSof = true;
      }
    }
    offset = segmentEnd;
  }
  if (!foundSof || !foundSos) throw corrupt();
  return { width, height, frames: 1 };
}

function parseGif(raw) {
  const len = raw.length;
  if (len < 13) throw corrupt();
  const width = u16le(raw, 6);
  const height = u16le(raw, 8);
  const packed = raw[10];
  let offset = 13;
  if (packed & 0x80) {
    offset += 3 * (1 << ((packed & 0x07) + 1));
    if (offset > len) throw corrupt();
  }
  let frames = 0;
  let sawTrailer = false;
  while (offset < len) {
    const block = raw[offset];
    offset += 1;
    if (block === 0x3b) {
      sawTrailer = true;
      break;
    }
    if (block === 0x21) {
      if (offset >= len) throw corrupt();
      offset += 1; // extension label
      for (;;) {
        if (offset >= len) throw corrupt();
        const size = raw[offset];
        offset += 1;
        if (size === 0) break;
        offset += size;
        if (offset > len) throw corrupt();
      }
      continue;
    }
    if (block === 0x2c) {
      if (offset + 9 > len) throw corrupt();
      const localPacked = raw[offset + 8];
      offset += 9;
      if (localPacked & 0x80) {
        offset += 3 * (1 << ((localPacked & 0x07) + 1));
        if (offset > len) throw corrupt();
      }
      if (offset >= len) throw corrupt();
      offset += 1; // LZW minimum code size
      for (;;) {
        if (offset >= len) throw corrupt();
        const size = raw[offset];
        offset += 1;
        if (size === 0) break;
        offset += size;
        if (offset > len) throw corrupt();
      }
      frames += 1;
      continue;
    }
    throw corrupt();
  }
  if (!sawTrailer || frames < 1) throw corrupt();
  return { width, height, frames };
}

function parseWebp(raw) {
  const len = raw.length;
  if (len < 12) throw corrupt();
  const declaredEnd = u32le(raw, 4) + 8;
  if (declaredEnd < 12 || declaredEnd > len) throw corrupt();
  let offset = 12;
  let vp8xDims = null;
  let vp8Dims = null;
  let vp8lDims = null;
  let animatedFlag = false;
  let anmfCount = 0;
  let sawChunk = false;
  while (offset + 8 <= declaredEnd) {
    const fourcc = asciiAt(raw, offset, 4);
    const size = u32le(raw, offset + 4);
    const payloadStart = offset + 8;
    if (payloadStart + size > declaredEnd) throw corrupt();
    if (fourcc === 'VP8X') {
      if (size < 10) throw corrupt();
      animatedFlag = (raw[payloadStart] & 0x02) !== 0;
      vp8xDims = {
        width: 1 + u24le(raw, payloadStart + 4),
        height: 1 + u24le(raw, payloadStart + 7),
      };
    } else if (fourcc === 'VP8 ') {
      if (size < 10) throw corrupt();
      if (raw[payloadStart + 3] !== 0x9d || raw[payloadStart + 4] !== 0x01 || raw[payloadStart + 5] !== 0x2a) {
        throw corrupt();
      }
      vp8Dims = {
        width: u16le(raw, payloadStart + 6) & 0x3fff,
        height: u16le(raw, payloadStart + 8) & 0x3fff,
      };
    } else if (fourcc === 'VP8L') {
      if (size < 5) throw corrupt();
      if (raw[payloadStart] !== 0x2f) throw corrupt();
      const bits = u32le(raw, payloadStart + 1);
      vp8lDims = {
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
      };
    } else if (fourcc === 'ANMF') {
      if (size < 16) throw corrupt();
      anmfCount += 1;
    }
    sawChunk = true;
    offset = payloadStart + size;
    if (size & 1) {
      if (offset < declaredEnd) offset += 1;
    }
  }
  if (!sawChunk) throw corrupt();
  const dims = vp8xDims || vp8Dims || vp8lDims;
  if (!dims) throw corrupt();
  if (animatedFlag && anmfCount === 0) throw corrupt();
  const frames = anmfCount > 0 ? anmfCount : 1;
  return { width: dims.width, height: dims.height, frames };
}

function parseBmp(raw) {
  const len = raw.length;
  if (len < 26) throw corrupt();
  const pixelOffset = u32le(raw, 10);
  const dibSize = u32le(raw, 14);
  if (dibSize < 12 || 14 + dibSize > len) throw corrupt();
  let width;
  let height;
  if (dibSize === 12) {
    width = u16le(raw, 18);
    height = u16le(raw, 20);
  } else {
    width = i32le(raw, 18);
    height = i32le(raw, 22);
    if (height < 0) height = -height;
    if (dibSize >= 40) {
      if (14 + 40 > len) throw corrupt();
      const bitCount = u16le(raw, 28);
      if (![1, 4, 8, 16, 24, 32].includes(bitCount)) throw corrupt();
    }
  }
  if (pixelOffset < 14 + dibSize || pixelOffset >= len) throw corrupt();
  return { width, height, frames: 1 };
}

export function validateImageFile(raw, extension) {
  let info;
  if (extension === '.png') info = parsePng(raw);
  else if (extension === '.jpg') info = parseJpeg(raw);
  else if (extension === '.gif') info = parseGif(raw);
  else if (extension === '.webp') info = parseWebp(raw);
  else if (extension === '.bmp') info = parseBmp(raw);
  else throw new UploadValidationError('Unsupported image format');
  checkImageDimensions(info.width, info.height, info.frames);
  return info;
}

// ---------------------------------------------------------------------------
// Font container validation (mirrors app/main.py _process_font_bytes)
// ---------------------------------------------------------------------------

export function validateFontFile(raw, extension) {
  if (extension === '.woff' || extension === '.woff2') {
    const minHeader = extension === '.woff' ? 44 : 48;
    if (raw.length < minHeader) throw new UploadValidationError('Invalid or corrupted font file');
    const declaredLength = u32be(raw, 8);
    if (declaredLength < minHeader || declaredLength > raw.length) {
      throw new UploadValidationError('Invalid or corrupted font file');
    }
    // Strip trailing bytes beyond the declared WOFF/WOFF2 container size.
    return raw.slice(0, declaredLength);
  }
  if (extension === '.ttf' || extension === '.otf') {
    if (raw.length < 12) throw new UploadValidationError('Invalid or corrupted font file');
    const numTables = u16be(raw, 4);
    if (numTables < 1 || numTables > 200 || 12 + numTables * 16 > raw.length) {
      throw new UploadValidationError('Invalid or corrupted font file');
    }
    for (let index = 0; index < numTables; index += 1) {
      const recordStart = 12 + index * 16;
      const offset = u32be(raw, recordStart + 8);
      const length = u32be(raw, recordStart + 12);
      if (offset > raw.length || offset + length > raw.length) {
        throw new UploadValidationError('Invalid or corrupted font file');
      }
    }
    return raw;
  }
  throw new UploadValidationError('Unsupported font format');
}

// ---------------------------------------------------------------------------
// Upload preparation (shared by uploadAsset and the Telegram bot handler)
// ---------------------------------------------------------------------------

export function prepareUpload(rawInput, filename, contentType) {
  const raw = toUint8Array(rawInput);
  if (!raw) throw new UploadValidationError('Unsupported or invalid file type');

  const metadata = sanitizeUploadMetadata(filename, contentType);
  const declaredKind = declaredUploadKind(metadata.name, metadata.contentType);
  if (raw.length === 0) throw new UploadValidationError('File is empty');
  if (raw.length > CONFIG.maxAssetBytes) throw new UploadValidationError('File is too large');

  const sniffed = sniffPayloadKind(raw);
  if (!sniffed) throw new UploadValidationError('Unsupported or invalid file type');
  if (declaredKind && declaredKind !== sniffed.kind) {
    throw new UploadValidationError('File content does not match its declared type');
  }

  if (sniffed.kind === 'image') {
    if (sniffed.extension === '.heic') throw new UploadValidationError(HEIC_UNSUPPORTED_MESSAGE);
    if (sniffed.extension === '.tiff') throw new UploadValidationError('Unsupported image format');
    validateImageFile(raw, sniffed.extension);
    return {
      bytes: raw,
      kind: 'image',
      extension: sniffed.extension,
      mime: MIME_BY_EXTENSION[sniffed.extension],
      size: raw.length,
      name: metadata.name || `upload${sniffed.extension}`,
    };
  }

  const fontBytes = validateFontFile(raw, sniffed.extension);
  return {
    bytes: fontBytes,
    kind: 'font',
    extension: sniffed.extension,
    mime: MIME_BY_EXTENSION[sniffed.extension],
    size: fontBytes.length,
    name: metadata.name || `upload${sniffed.extension}`,
  };
}

async function insertAssetRow(processed) {
  const id = crypto.randomUUID().replace(/-/g, '');
  await db
    .insert(assets)
    .values({
      id,
      mime: processed.mime,
      kind: processed.kind,
      size: processed.size,
      name: processed.name,
      data: processed.bytes,
    })
    .run();
  return id;
}

// Validate + store raw bytes (used by the Telegram bot upload handler, which
// downloads bytes via api.getFileContent without a base64 round trip).
export async function storeUploadBytes(rawInput, filename, contentType) {
  const processed = prepareUpload(rawInput, filename, contentType);
  const id = await insertAssetRow(processed);
  return {
    url: `asset://${id}`,
    mime: processed.mime,
    kind: processed.kind,
    size: processed.size,
    name: processed.name,
  };
}

// uploadAsset endpoint core. Throws UploadValidationError (-> 400) or an
// EndpointError (missing/invalid base64 type -> 422).
export async function uploadAssetFromInput(input) {
  if (!hasOwn(input, 'data_base64') || input.data_base64 === undefined) {
    throw apiError('Field required', 422);
  }
  const rawBase64 = input.data_base64;
  if (typeof rawBase64 !== 'string') throw apiError('Input should be a valid string', 422);
  const normalizedBase64 = rawBase64.trim();
  if (!normalizedBase64) throw new UploadValidationError('File is empty');
  // Reject absurd base64 lengths before allocating/decoding.
  if (normalizedBase64.length > MAX_ENCODED_BASE64_LENGTH) {
    throw new UploadValidationError('File is too large');
  }
  if (!isValidBase64(normalizedBase64)) {
    throw new UploadValidationError('Unsupported or invalid file type');
  }
  let rawBytes;
  try {
    rawBytes = decodeBase64(normalizedBase64);
  } catch {
    throw new UploadValidationError('Unsupported or invalid file type');
  }
  if (rawBytes.length > CONFIG.maxAssetBytes) {
    throw new UploadValidationError('File is too large');
  }

  const processed = prepareUpload(rawBytes, input.filename, input.content_type);
  const id = await insertAssetRow(processed);
  return {
    url: `asset://${id}`,
    data_url: `data:${processed.mime};base64,${encodeBase64(processed.bytes)}`,
    mime: processed.mime,
    kind: processed.kind,
    size: processed.size,
    name: processed.name,
  };
}

// getAsset endpoint core.
export async function getAssetFromInput(input) {
  let id = null;
  if (hasOwn(input, 'url') && input.url !== undefined && input.url !== null) {
    if (typeof input.url !== 'string') throw apiError('Asset URL must be a string', 422);
    const trimmed = input.url.trim();
    if (trimmed) {
      if (!trimmed.startsWith('asset://')) throw apiError('Asset not found', 404);
      if (!ASSET_URL_RE.test(trimmed)) throw apiError('Invalid uploaded asset URL', 422);
      id = trimmed.slice('asset://'.length);
    }
  }
  if (id === null && hasOwn(input, 'id') && input.id !== undefined && input.id !== null) {
    if (typeof input.id !== 'string') throw apiError('Invalid uploaded asset URL', 422);
    const trimmedId = input.id.trim();
    if (!ASSET_ID_RE.test(trimmedId)) throw apiError('Invalid uploaded asset URL', 422);
    id = trimmedId;
  }
  if (id === null) throw apiError('Asset not found', 404);

  const row = await db.select().from(assets).where(eq(assets.id, id)).get();
  if (!row) throw apiError('Asset not found', 404);
  const bytes = toUint8Array(row.data);
  if (!bytes) throw apiError('Asset not found', 404);
  return {
    url: `asset://${row.id}`,
    mime: row.mime,
    kind: row.kind,
    size: Number(row.size),
    name: row.name ?? null,
    data_url: `data:${row.mime};base64,${encodeBase64(bytes)}`,
  };
}

// ---------------------------------------------------------------------------
// References / cleanup
// ---------------------------------------------------------------------------

export async function isAssetInUse(assetUrl, { includeUploadRequests = false } = {}) {
  if (typeof assetUrl !== 'string' || !ASSET_URL_RE.test(assetUrl)) return false;
  const row = includeUploadRequests
    ? await db.get(sql`
        SELECT 1 AS found FROM categories
        WHERE background_image = ${assetUrl} OR banner_image = ${assetUrl}
        UNION ALL
        SELECT 1 FROM items WHERE image_url = ${assetUrl}
        UNION ALL
        SELECT 1 FROM settings_kv
        WHERE key IN ('main_background_image', 'body_font_url', 'heading_font_url')
          AND value = ${assetUrl}
        UNION ALL
        SELECT 1 FROM bot_upload_requests WHERE asset_url = ${assetUrl}
        LIMIT 1
      `)
    : await db.get(sql`
        SELECT 1 AS found FROM categories
        WHERE background_image = ${assetUrl} OR banner_image = ${assetUrl}
        UNION ALL
        SELECT 1 FROM items WHERE image_url = ${assetUrl}
        UNION ALL
        SELECT 1 FROM settings_kv
        WHERE key IN ('main_background_image', 'body_font_url', 'heading_font_url')
          AND value = ${assetUrl}
        LIMIT 1
      `);
  return row !== null && row !== undefined;
}

// Best-effort delete-if-unused: never throws, so write endpoints do not fail
// because of cleanup problems. Non-asset URLs (external https, null, old
// /static/uploads paths) are ignored.
export async function cleanupAssetIfUnused(assetUrl, options = {}) {
  if (typeof assetUrl !== 'string' || !ASSET_URL_RE.test(assetUrl)) return false;
  try {
    if (await isAssetInUse(assetUrl, options)) return false;
    const id = assetUrl.slice('asset://'.length);
    const result = await db.delete(assets).where(eq(assets.id, id)).run();
    return (result && result.rowsAffected ? result.rowsAffected : 0) > 0;
  } catch (error) {
    console.warn(`Asset cleanup failed for ${assetUrl}: ${describeError(error)}`);
    return false;
  }
}

export async function listAssetMetadata() {
  const rows = await db.all(
    sql`SELECT id, mime, kind, size, name FROM assets ORDER BY created_at ASC, id ASC`,
  );
  return rows.map((row) => ({
    id: row.id,
    mime: row.mime,
    kind: row.kind,
    size: Number(row.size),
    name: row.name ?? null,
  }));
}
