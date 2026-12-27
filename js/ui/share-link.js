/**
 * Shareable Athlete Plan Links (v17+)
 *
 * Encodes the selected athlete preset, planner overrides (7-day loads and
 * taper state), and head-to-head comparison state into a compact `#plan=`
 * URL hash. Zero backend: the whole plan travels in the URL fragment.
 *
 * Decoding is strictly validated. Any malformed, hostile, or unknown
 * payload decodes to null so the app falls back to its default state with
 * zero console errors. Only plain data is ever produced; nothing here
 * touches the DOM.
 *
 * Pure deterministic JS. Zero external dependencies.
 */

export const SHARE_VERSION = 1;
export const SHARE_HASH_PREFIX = '#plan=';
export const PLAN_DAYS = 7;
export const MAX_LOAD = 100000;
export const MAX_HASH_LENGTH = 512;

const ATHLETE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const PAYLOAD_KEYS = ['v', 'a', 'p', 'c'];
const PLAN_KEYS = ['l', 't'];

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/* ---------- base64url (no padding), implemented locally so the module
   behaves identically in Node and the browser ---------- */

function bytesToB64Url(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64_CHARS[b0 >> 2];
    out += B64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    if (i + 1 < bytes.length) out += B64_CHARS[((b1 & 15) << 2) | (b2 >> 6)];
    if (i + 2 < bytes.length) out += B64_CHARS[b2 & 63];
  }
  return out;
}

function b64UrlToBytes(str) {
  if (typeof str !== 'string' || !B64URL_RE.test(str)) return null;
  if (str.length % 4 === 1) return null;
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of str) {
    const idx = B64_CHARS.indexOf(ch);
    if (idx < 0) return null;
    buffer = (buffer << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return bytes;
}

/* ---------- validation ---------- */

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function hasOnlyKeys(obj, allowed) {
  return Object.keys(obj).every((k) => allowed.includes(k));
}

function isValidAthleteId(id, knownIds) {
  if (typeof id !== 'string' || !ATHLETE_ID_RE.test(id)) return false;
  if (Array.isArray(knownIds) && !knownIds.includes(id)) return false;
  return true;
}

function isValidLoad(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_LOAD;
}

/**
 * Strictly validate and normalize a decoded payload object.
 * Returns a normalized payload {v, a, p, c} or null when anything is off.
 */
export function validatePayload(obj, knownIds = null) {
  if (!isPlainObject(obj)) return null;
  if (!hasOnlyKeys(obj, PAYLOAD_KEYS)) return null;
  if (obj.v !== SHARE_VERSION) return null;
  if (!isValidAthleteId(obj.a, knownIds)) return null;

  let p = null;
  if (obj.p !== undefined && obj.p !== null) {
    if (!isPlainObject(obj.p)) return null;
    if (!hasOnlyKeys(obj.p, PLAN_KEYS)) return null;
    if (!Array.isArray(obj.p.l) || obj.p.l.length !== PLAN_DAYS) return null;
    if (!obj.p.l.every(isValidLoad)) return null;
    const t = obj.p.t === undefined ? 0 : obj.p.t;
    if (t !== 0 && t !== 1) return null;
    p = { l: obj.p.l.slice(), t };
  }

  let c = null;
  if (obj.c !== undefined && obj.c !== null) {
    if (!Array.isArray(obj.c) || obj.c.length !== 2) return null;
    if (!obj.c.every((id) => isValidAthleteId(id, knownIds))) return null;
    c = [obj.c[0], obj.c[1]];
  }

  return { v: SHARE_VERSION, a: obj.a, p, c };
}

/* ---------- encode ---------- */

/**
 * Encode a payload object into the compact base64url string that follows
 * `#plan=`. Returns null when the payload itself is invalid.
 */
export function encodePlanPayload(payload, knownIds = null) {
  const normalized = validatePayload(payload, knownIds);
  if (!normalized) return null;
  // Fixed key order keeps the encoding deterministic and compact.
  const json = JSON.stringify({
    v: normalized.v,
    a: normalized.a,
    p: normalized.p,
    c: normalized.c,
  });
  return bytesToB64Url(new TextEncoder().encode(json));
}

/** Build the full `#plan=...` hash for a payload, or null when invalid. */
export function buildShareHash(payload, knownIds = null) {
  const encoded = encodePlanPayload(payload, knownIds);
  if (encoded === null) return null;
  return SHARE_HASH_PREFIX + encoded;
}

/* ---------- decode ---------- */

/**
 * Decode the base64url string that follows `#plan=`. Strictly validated:
 * any malformed or hostile input returns null instead of throwing.
 */
export function decodePlanPayload(encoded, knownIds = null) {
  try {
    if (typeof encoded !== 'string') return null;
    if (encoded.length === 0 || encoded.length > MAX_HASH_LENGTH) return null;
    const bytes = b64UrlToBytes(encoded);
    if (bytes === null) return null;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
    const parsed = JSON.parse(text);
    return validatePayload(parsed, knownIds);
  } catch {
    return null;
  }
}

/**
 * Parse a full location.hash value (for example `#plan=eyJ2Ijox...`).
 * Returns the normalized payload, or null when the hash is absent,
 * malformed, or hostile. Never throws.
 */
export function parseShareHash(hash, knownIds = null) {
  try {
    if (typeof hash !== 'string') return null;
    if (!hash.startsWith(SHARE_HASH_PREFIX)) return null;
    return decodePlanPayload(hash.slice(SHARE_HASH_PREFIX.length), knownIds);
  } catch {
    return null;
  }
}
