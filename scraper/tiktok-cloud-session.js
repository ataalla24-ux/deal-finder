import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const REPOSITORY = 'ataalla24-ux/deal-finder';
const PURPOSE = 'freefinder-tiktok-cloud-session';
const ALGORITHM = 'aes-256-gcm';
const MAX_TTL_MS = 7 * 86400000;
const MAX_PROOF_AGE_MS = 5 * 60000;
const MAX_STATE_BYTES = 96 * 1024;
const MAX_ENVELOPE_BYTES = 144 * 1024;
const ALLOWED_ORIGINS = new Set(['https://www.tiktok.com', 'https://tiktok.com']);
const AUTH_COOKIE_NAMES = new Set(['sessionid', 'sessionid_ss', 'sid_tt', 'sid_guard']);

class SessionError extends Error {
  constructor(code) {
    super(`tiktok-session-${code}`);
    this.name = 'TikTokSessionError';
    this.code = `tiktok-session-${code}`;
  }
}
const fail = code => { throw new SessionError(code); };
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
function exactKeys(value, required, optional = []) {
  if (!object(value) || !required.every(key => Object.hasOwn(value, key))
      || !Object.keys(value).every(key => required.includes(key) || optional.includes(key))) fail('invalid-state');
}
function boundedString(value, maximum, { empty = false } = {}) {
  if (typeof value !== 'string' || (!empty && !value.length) || Buffer.byteLength(value) > maximum) fail('invalid-state');
  return value;
}
function instant(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))
      || new Date(value).toISOString() !== value) fail('invalid-time');
  return Date.parse(value);
}
function nowMs(now) {
  const value = now === undefined ? Date.now() : now instanceof Date ? now.valueOf() : now;
  if (!Number.isSafeInteger(value) || value <= 0) fail('invalid-time');
  return value;
}
function decodeBase64(value, bytes, code) {
  if (typeof value !== 'string' || value.length > MAX_ENVELOPE_BYTES) fail(code);
  const decoded = Buffer.from(value, 'base64');
  if (!decoded.length || decoded.toString('base64') !== value || (bytes && decoded.length !== bytes)) {
    decoded.fill(0);
    fail(code);
  }
  return decoded;
}
export function validTikTokSessionKey(value) {
  try { decodeBase64(value, 32, 'invalid-key').fill(0); return true; }
  catch { return false; }
}
function parseJson(value, maximum, code) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > maximum) fail(code);
  try { return JSON.parse(value); } catch { fail(code); }
}
function trustedCookieDomain(value) {
  if (typeof value !== 'string' || value.length > 253 || value !== value.toLowerCase()) return false;
  const host = value.startsWith('.') ? value.slice(1) : value;
  return (host === 'tiktok.com' || host.endsWith('.tiktok.com'))
    && host.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part));
}

function validateStorageState(input, at) {
  exactKeys(input, ['cookies', 'origins']);
  if (!Array.isArray(input.cookies) || input.cookies.length > 128
      || !Array.isArray(input.origins) || input.origins.length > 2) fail('invalid-state');
  const cookieKeys = new Set();
  const cookies = input.cookies.map(cookie => {
    exactKeys(cookie, ['name', 'value', 'domain', 'path', 'expires', 'httpOnly', 'secure', 'sameSite'], ['partitionKey']);
    const name = boundedString(cookie.name, 128);
    const value = boundedString(cookie.value, 8192, { empty: true });
    const path = boundedString(cookie.path, 1024);
    if (!trustedCookieDomain(cookie.domain) || !path.startsWith('/') || /[\x00-\x1f\x7f]/.test(name + path)
        || typeof cookie.httpOnly !== 'boolean' || typeof cookie.secure !== 'boolean'
        || !['Strict', 'Lax', 'None'].includes(cookie.sameSite)
        || (cookie.sameSite === 'None' && !cookie.secure)
        || !Number.isFinite(cookie.expires) || (cookie.expires !== -1 && cookie.expires < 0)
        || cookie.expires > Number.MAX_SAFE_INTEGER / 1000) fail('invalid-state');
    if (AUTH_COOKIE_NAMES.has(name) && (!value || !cookie.secure)) fail('invalid-auth-cookie');
    if (Object.hasOwn(cookie, 'partitionKey') && !ALLOWED_ORIGINS.has(cookie.partitionKey)) fail('invalid-state');
    const identity = JSON.stringify([cookie.domain, path, name, cookie.partitionKey || '']);
    if (cookieKeys.has(identity)) fail('invalid-state');
    cookieKeys.add(identity);
    return { name, value, domain: cookie.domain, path, expires: cookie.expires,
      httpOnly: cookie.httpOnly, secure: cookie.secure, sameSite: cookie.sameSite,
      ...(cookie.partitionKey !== undefined ? { partitionKey: cookie.partitionKey } : {}) };
  });
  const originKeys = new Set();
  const origins = input.origins.map(origin => {
    exactKeys(origin, ['origin', 'localStorage']);
    if (!ALLOWED_ORIGINS.has(origin.origin) || originKeys.has(origin.origin)
        || !Array.isArray(origin.localStorage) || origin.localStorage.length > 128) fail('invalid-state');
    originKeys.add(origin.origin);
    const names = new Set();
    const localStorage = origin.localStorage.map(entry => {
      exactKeys(entry, ['name', 'value']);
      const name = boundedString(entry.name, 256);
      const value = boundedString(entry.value, 32768, { empty: true });
      if (names.has(name)) fail('invalid-state');
      names.add(name);
      return { name, value };
    });
    return { origin: origin.origin, localStorage };
  });
  const normalized = { cookies, origins };
  if (Buffer.byteLength(JSON.stringify(normalized)) > MAX_STATE_BYTES) fail('state-too-large');
  normalized.cookies = cookies.filter(cookie => cookie.expires === -1 || cookie.expires * 1000 > at);
  if (!normalized.cookies.some(cookie => AUTH_COOKIE_NAMES.has(cookie.name))) fail('no-live-auth-cookie');
  return normalized;
}

function validateProof(input, at) {
  exactKeys(input, ['authenticated', 'trustedOrigin', 'origin', 'inspectedAt']);
  if (input.authenticated !== true || input.trustedOrigin !== true || input.origin !== 'https://www.tiktok.com') fail('unverified-auth');
  const inspectedAt = instant(input.inspectedAt);
  if (inspectedAt > at || at - inspectedAt > MAX_PROOF_AGE_MS) fail('stale-auth-proof');
  return { authenticated: true, trustedOrigin: true, origin: input.origin, inspectedAt: input.inspectedAt };
}
function expiryForState(state, createdAt) {
  const cookieExpirations = state.cookies.filter(cookie => AUTH_COOKIE_NAMES.has(cookie.name) && cookie.expires !== -1)
    .map(cookie => Math.floor(cookie.expires * 1000));
  return Math.min(createdAt + MAX_TTL_MS, ...cookieExpirations);
}
function headerFor(createdAt, expiresAt) {
  return { version: 1, algorithm: ALGORITHM, repository: REPOSITORY, purpose: PURPOSE,
    createdAt: new Date(createdAt).toISOString(), expiresAt: new Date(expiresAt).toISOString() };
}
function metadataFor(header, proof, state) {
  return { ...header, authenticatedAt: proof.inspectedAt, cookieCount: state.cookies.length, originCount: state.origins.length };
}

/** Select only TikTok storage from a real browser snapshot; strict archive validation remains unchanged. */
export function captureTikTokStorageState(browserState, { now } = {}) {
  try {
    exactKeys(browserState, ['cookies', 'origins']);
    if (!Array.isArray(browserState.cookies) || browserState.cookies.length > 1024
        || !Array.isArray(browserState.origins) || browserState.origins.length > 64) fail('invalid-state');
    const cookies = browserState.cookies.filter(cookie => object(cookie) && trustedCookieDomain(cookie.domain));
    const origins = browserState.origins.filter(origin => object(origin) && ALLOWED_ORIGINS.has(origin.origin));
    // Foreign auth-looking cookies cannot satisfy the live TikTok session gate.
    // Allowed rows are cloned and validated, including bounds, expiry and scope.
    return validateStorageState({ cookies, origins }, nowMs(now));
  } catch (error) {
    if (error instanceof SessionError) throw error;
    throw new SessionError('capture-failed');
  }
}

/** Returns ciphertext JSON only. The caller must obtain proof from a fresh real authenticated UI inspection. */
export function encryptTikTokSession({ storageState, proof, key, now } = {}) {
  let keyBytes, plainBytes;
  try {
    const at = nowMs(now);
    keyBytes = decodeBase64(key, 32, 'invalid-key');
    const verified = validateProof(proof, at);
    const state = validateStorageState(storageState, at);
    const header = headerFor(at, expiryForState(state, at));
    const iv = randomBytes(12);
    plainBytes = Buffer.from(JSON.stringify({ storageState: state, proof: verified }));
    const cipher = createCipheriv(ALGORITHM, keyBytes, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(JSON.stringify(header)));
    const ciphertext = Buffer.concat([cipher.update(plainBytes), cipher.final()]);
    return JSON.stringify({ ...header, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64') });
  } catch (error) {
    if (error instanceof SessionError) throw error;
    throw new SessionError('encryption-failed');
  } finally {
    keyBytes?.fill(0);
    plainBytes?.fill(0);
  }
}

/** Decrypted state is memory-only; never log it or upload it as an artifact. Reverify authentication before use. */
export function decryptTikTokSession({ envelope, key, now } = {}) {
  let keyBytes, plainBytes;
  try {
    const at = nowMs(now);
    const encoded = parseJson(envelope, MAX_ENVELOPE_BYTES, 'invalid-envelope');
    exactKeys(encoded, ['version', 'algorithm', 'repository', 'purpose', 'createdAt', 'expiresAt', 'iv', 'tag', 'ciphertext']);
    if (encoded.version !== 1 || encoded.algorithm !== ALGORITHM || encoded.repository !== REPOSITORY || encoded.purpose !== PURPOSE) fail('wrong-context');
    const createdAt = instant(encoded.createdAt);
    const expiresAt = instant(encoded.expiresAt);
    if (createdAt > at) fail('future-session');
    if (expiresAt <= at) fail('expired');
    if (expiresAt <= createdAt || expiresAt - createdAt > MAX_TTL_MS) fail('invalid-expiry');
    const header = headerFor(createdAt, expiresAt);
    keyBytes = decodeBase64(key, 32, 'invalid-key');
    const iv = decodeBase64(encoded.iv, 12, 'invalid-envelope');
    const tag = decodeBase64(encoded.tag, 16, 'invalid-envelope');
    const ciphertext = decodeBase64(encoded.ciphertext, 0, 'invalid-envelope');
    try {
      const decipher = createDecipheriv(ALGORITHM, keyBytes, iv, { authTagLength: 16 });
      decipher.setAAD(Buffer.from(JSON.stringify(header)));
      decipher.setAuthTag(tag);
      plainBytes = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch { fail('authentication-failed'); }
    const plaintext = parseJson(plainBytes.toString('utf8'), MAX_STATE_BYTES + 1024, 'invalid-state');
    exactKeys(plaintext, ['storageState', 'proof']);
    const proof = validateProof(plaintext.proof, createdAt);
    const original = validateStorageState(plaintext.storageState, createdAt);
    if (expiresAt !== expiryForState(original, createdAt)) fail('invalid-expiry');
    const storageState = validateStorageState(original, at);
    return { storageState, metadata: metadataFor(header, proof, storageState) };
  } catch (error) {
    if (error instanceof SessionError) throw error;
    throw new SessionError('decryption-failed');
  } finally {
    keyBytes?.fill(0);
    plainBytes?.fill(0);
  }
}
