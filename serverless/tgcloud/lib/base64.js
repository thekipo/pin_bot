// Base64 encoding/decoding implemented by hand: the V8 runtime has no Buffer,
// atob or btoa. Standard padded alphabet (RFC 4648) only.

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const DECODE_TABLE = new Int16Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i += 1) {
  DECODE_TABLE[ALPHABET.charCodeAt(i)] = i;
}

export const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function isValidBase64(text) {
  return typeof text === 'string' && text.length % 4 === 0 && BASE64_RE.test(text);
}

export function encodeBase64(input) {
  const bytes = toUint8Array(input);
  if (!bytes) return '';
  const len = bytes.length;
  const parts = [];
  let chunk = '';
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    chunk +=
      ALPHABET[(n >> 18) & 63] +
      ALPHABET[(n >> 12) & 63] +
      ALPHABET[(n >> 6) & 63] +
      ALPHABET[n & 63];
    if (chunk.length >= 65536) {
      parts.push(chunk);
      chunk = '';
    }
  }
  const remaining = len - i;
  if (remaining === 1) {
    const n = bytes[i] << 16;
    chunk += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63] + '==';
  } else if (remaining === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    chunk +=
      ALPHABET[(n >> 18) & 63] +
      ALPHABET[(n >> 12) & 63] +
      ALPHABET[(n >> 6) & 63] +
      '=';
  }
  if (chunk) parts.push(chunk);
  return parts.join('');
}

export function decodeBase64(text) {
  if (!isValidBase64(text)) {
    throw new Error('Invalid base64 data');
  }
  let padding = 0;
  if (text.endsWith('==')) padding = 2;
  else if (text.endsWith('=')) padding = 1;
  const outLength = (text.length / 4) * 3 - padding;
  const output = new Uint8Array(outLength);
  let outIndex = 0;
  for (let i = 0; i < text.length; i += 4) {
    const c0 = DECODE_TABLE[text.charCodeAt(i)];
    const c1 = DECODE_TABLE[text.charCodeAt(i + 1)];
    const c2 = text.charCodeAt(i + 2) === 61 ? 0 : DECODE_TABLE[text.charCodeAt(i + 2)];
    const c3 = text.charCodeAt(i + 3) === 61 ? 0 : DECODE_TABLE[text.charCodeAt(i + 3)];
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIndex < outLength) output[outIndex++] = (n >> 16) & 255;
    if (outIndex < outLength) output[outIndex++] = (n >> 8) & 255;
    if (outIndex < outLength) output[outIndex++] = n & 255;
  }
  return output;
}

export function toUint8Array(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) return Uint8Array.from(value);
  return null;
}
