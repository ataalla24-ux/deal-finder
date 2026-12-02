import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { captureTikTokStorageState, encryptTikTokSession, decryptTikTokSession } from '../scraper/tiktok-cloud-session.js';

const NOW = new Date('2026-12-03T22:00:00.000Z');
const KEY = Buffer.alloc(32, 7).toString('base64');
const COOKIE_SECRET = 'fixture-cookie-private-value';
const STORAGE_SECRET = 'fixture-local-storage-private-value';
const proof = changes => ({ authenticated: true, trustedOrigin: true, origin: 'https://www.tiktok.com', inspectedAt: NOW.toISOString(), ...changes });
const cookie = changes => ({ name: 'sessionid', value: COOKIE_SECRET, domain: '.tiktok.com', path: '/',
  expires: +NOW / 1000 + 30 * 86400, httpOnly: true, secure: true, sameSite: 'None', ...changes });
const state = changes => ({ cookies: [cookie()], origins: [{ origin: 'https://www.tiktok.com', localStorage: [{ name: 'fixture', value: STORAGE_SECRET }] }], ...changes });
const encode = changes => encryptTikTokSession({ storageState: state(), proof: proof(), key: KEY, now: NOW, ...changes });
const decode = (envelope, changes) => decryptTikTokSession({ envelope, key: KEY, now: NOW, ...changes });
function rejectsSafe(fn, code) {
  assert.throws(fn, error => {
    assert.equal(error.code, `tiktok-session-${code}`);
    for (const secret of [COOKIE_SECRET, STORAGE_SECRET, KEY]) assert.equal(String(error).includes(secret), false);
    return true;
  });
}

test('authenticated state roundtrips and ciphertext/metadata reveal no session values', () => {
  const envelope = encode();
  const restored = decode(envelope);
  assert.deepEqual(restored.storageState, state());
  assert.equal(restored.metadata.authenticatedAt, NOW.toISOString());
  assert.equal(restored.metadata.cookieCount, 1);
  assert.equal(restored.metadata.originCount, 1);
  for (const secret of [COOKIE_SECRET, STORAGE_SECRET, KEY, 'sessionid', 'localStorage']) {
    assert.equal(envelope.includes(secret), false);
    assert.equal(JSON.stringify(restored.metadata).includes(secret), false);
  }
  assert.equal(JSON.parse(envelope).expiresAt, new Date(+NOW + 7 * 86400000).toISOString());
});

test('encryption generates a distinct nonce and ciphertext for each snapshot', () => {
  const first = JSON.parse(encode());
  const second = JSON.parse(encode());
  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.ciphertext, second.ciphertext);
});

test('unverified, stale, future or wrong-origin authentication cannot create a session', () => {
  for (const changes of [{ authenticated: false }, { trustedOrigin: false }, { origin: 'https://other.invalid' }]) {
    rejectsSafe(() => encode({ proof: proof(changes) }), 'unverified-auth');
  }
  for (const delta of [-300001, 1]) {
    rejectsSafe(() => encode({ proof: proof({ inspectedAt: new Date(+NOW + delta).toISOString() }) }), 'stale-auth-proof');
  }
});

test('foreign cookies/origins, domain lookalikes and unexpected state fields are rejected', () => {
  for (const domain of ['tiktok.com.evil.invalid', 'eviltiktok.com', 'tiktok.com:443', '.tiktok.com.', '.TIKTOK.com', 'https://tiktok.com']) {
    rejectsSafe(() => encode({ storageState: state({ cookies: [cookie({ domain })] }) }), 'invalid-state');
  }
  for (const origin of ['http://www.tiktok.com', 'https://www.tiktok.com.evil.invalid', 'https://accounts.tiktok.com']) {
    rejectsSafe(() => encode({ storageState: state({ origins: [{ origin, localStorage: [] }] }) }), 'invalid-state');
  }
  rejectsSafe(() => encode({ storageState: { ...state(), secretDebug: COOKIE_SECRET } }), 'invalid-state');
  rejectsSafe(() => encode({ storageState: state({ origins: [{ origin: 'https://www.tiktok.com', localStorage: [], indexedDB: [] }] }) }), 'invalid-state');
});

test('bounded state rejects oversized values, totals and duplicate entries', () => {
  rejectsSafe(() => encode({ storageState: state({ cookies: [cookie({ value: 'x'.repeat(8193) })] }) }), 'invalid-state');
  rejectsSafe(() => encode({ storageState: state({ cookies: [cookie(), cookie()] }) }), 'invalid-state');
  rejectsSafe(() => encode({ storageState: state({ cookies: Array.from({ length: 129 }, (_, n) => cookie({ name: `c${n}` })) }) }), 'invalid-state');
  rejectsSafe(() => encode({ storageState: state({ origins: [{ origin: 'https://www.tiktok.com', localStorage:
    Array.from({ length: 4 }, (_, n) => ({ name: `large${n}`, value: 'x'.repeat(30000) })) }] }) }), 'state-too-large');
});

test('a live secure authentication cookie is mandatory', () => {
  rejectsSafe(() => encode({ storageState: state({ cookies: [] }) }), 'no-live-auth-cookie');
  rejectsSafe(() => encode({ storageState: state({ cookies: [cookie({ name: 'analytics' })] }) }), 'no-live-auth-cookie');
  rejectsSafe(() => encode({ storageState: state({ cookies: [cookie({ expires: +NOW / 1000 })] }) }), 'no-live-auth-cookie');
  rejectsSafe(() => encode({ storageState: state({ cookies: [cookie({ secure: false, sameSite: 'Lax' })] }) }), 'invalid-auth-cookie');
  rejectsSafe(() => encode({ storageState: state({ cookies: [cookie({ value: '' })] }) }), 'invalid-auth-cookie');
});

test('session lifetime never exceeds authentication-cookie expiry or seven days', () => {
  const expires = +NOW / 1000 + 86400;
  const envelope = encode({ storageState: state({ cookies: [cookie({ expires })] }) });
  assert.equal(JSON.parse(envelope).expiresAt, new Date(expires * 1000).toISOString());
  rejectsSafe(() => decode(envelope, { now: new Date(expires * 1000) }), 'expired');
  const sessionCookie = encode({ storageState: state({ cookies: [cookie({ expires: -1 })] }) });
  assert.equal(JSON.parse(sessionCookie).expiresAt, new Date(+NOW + 7 * 86400000).toISOString());
  rejectsSafe(() => decode(sessionCookie, { now: new Date(+NOW + 7 * 86400000) }), 'expired');
});

test('expired auxiliary cookies are omitted on restore without extending authentication expiry', () => {
  const envelope = encode({ storageState: state({ cookies: [cookie(), cookie({ name: 'auxiliary', expires: +NOW / 1000 + 60 })] }) });
  const restored = decode(envelope, { now: new Date(+NOW + 120000) });
  assert.equal(restored.storageState.cookies.length, 1);
  assert.equal(restored.storageState.cookies[0].name, 'sessionid');
  assert.equal(restored.metadata.expiresAt, new Date(+NOW + 7 * 86400000).toISOString());
});

test('wrong keys and tampering in ciphertext, nonce or tag fail authentication', () => {
  const envelope = encode();
  rejectsSafe(() => decode(envelope, { key: randomBytes(32).toString('base64') }), 'authentication-failed');
  for (const field of ['ciphertext', 'iv', 'tag']) {
    const changed = JSON.parse(envelope);
    const bytes = Buffer.from(changed[field], 'base64');
    bytes[0] ^= 1;
    changed[field] = bytes.toString('base64');
    rejectsSafe(() => decode(JSON.stringify(changed)), 'authentication-failed');
  }
});

test('AAD binds repository, purpose, algorithm and all lifetime metadata', () => {
  const envelope = encode();
  for (const [field, value] of [['repository', 'someone/other'], ['purpose', 'different-session'], ['algorithm', 'aes-128-gcm'], ['version', 2]]) {
    rejectsSafe(() => decode(JSON.stringify({ ...JSON.parse(envelope), [field]: value })), 'wrong-context');
  }
  for (const field of ['createdAt', 'expiresAt']) {
    const changed = JSON.parse(envelope);
    changed[field] = new Date(Date.parse(changed[field]) - 1000).toISOString();
    // Keep the modified duration within the allowed maximum so this reaches GCM.
    if (field === 'createdAt') changed.expiresAt = new Date(Date.parse(changed.expiresAt) - 1000).toISOString();
    rejectsSafe(() => decode(JSON.stringify(changed)), 'authentication-failed');
  }
});

test('malformed key, malformed ciphertext, overlarge envelope and future snapshot fail closed', () => {
  for (const key of ['', KEY + '\n', Buffer.alloc(16).toString('base64'), 'not-a-key']) rejectsSafe(() => encode({ key }), 'invalid-key');
  rejectsSafe(() => decode('{"private":"' + COOKIE_SECRET), 'invalid-envelope');
  rejectsSafe(() => decode('x'.repeat(145 * 1024)), 'invalid-envelope');
  rejectsSafe(() => decode(encode(), { now: new Date(+NOW - 1) }), 'future-session');
});

test('unexpected getter failures never expose their private error text', () => {
  const unsafe = state();
  Object.defineProperty(unsafe, 'cookies', { enumerable: true, get() { throw new Error(COOKIE_SECRET); } });
  rejectsSafe(() => encode({ storageState: unsafe }), 'encryption-failed');
});

test('capture excludes security-SDK and unrelated storage while preserving actual TikTok state', () => {
  const browserState = state({ cookies: [cookie(), cookie({ domain: '.tiktokw.us', value: 'security-sdk-private-value' }),
    cookie({ domain: 'tiktok.com.evil.invalid', value: 'foreign-private-value' })], origins: [...state().origins,
    { origin: 'https://verification.tiktokw.us', localStorage: [{ name: 'token', value: 'security-sdk-private-value' }] }] });
  const captured = captureTikTokStorageState(browserState, { now: NOW });
  assert.deepEqual(captured, state());
  assert.equal(browserState.cookies.length, 3);
  assert.notEqual(captured.cookies[0], browserState.cookies[0]);
  assert.deepEqual(decode(encode({ storageState: captured })).storageState, state());
  // The direct archive path still refuses mixed/foreign state.
  rejectsSafe(() => encode({ storageState: browserState }), 'invalid-state');
});

test('capture cannot manufacture TikTok authentication from a foreign auth cookie', () => {
  rejectsSafe(() => captureTikTokStorageState(state({ cookies: [cookie({ domain: '.tiktokw.us' })] }), { now: NOW }), 'no-live-auth-cookie');
  rejectsSafe(() => captureTikTokStorageState(state({ cookies: [cookie({ domain: 'eviltiktok.com' })] }), { now: NOW }), 'no-live-auth-cookie');
});

test('capture keeps strict validation for retained state and rejects unbounded browser snapshots', () => {
  rejectsSafe(() => captureTikTokStorageState(state({ cookies: [cookie({ value: 'x'.repeat(8193) })] }), { now: NOW }), 'invalid-state');
  rejectsSafe(() => captureTikTokStorageState(state({ cookies: Array.from({ length: 1025 }, () => cookie({ domain: '.tiktokw.us' })) }), { now: NOW }), 'invalid-state');
  const unsafe = state();
  Object.defineProperty(unsafe, 'cookies', { enumerable: true, get() { throw new Error(COOKIE_SECRET); } });
  rejectsSafe(() => captureTikTokStorageState(unsafe, { now: NOW }), 'capture-failed');
});
