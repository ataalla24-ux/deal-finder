import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { encryptTikTokSession, decryptTikTokSession } from '../scraper/tiktok-cloud-session.js';
import { restoreVerifiedTikTokSession, cloudSessionPaths, cloudBrowserEnvironment, withTikTokSessionPause } from '../scraper/tiktok-cloud-session-runtime.js';
import { tikTokPublicOnlyAccess, tikTokPublicPostRetryAt, authenticatedTikTokSearchPrevious } from '../scraper/tiktok-search-discovery.js';

const KEY = Buffer.alloc(32, 29).toString('base64');
const TOKEN = 'fixture-github-private-token';
const COOKIE = 'fixture-browser-private-session';
const SECRET_ERROR = `${KEY} ${TOKEN} ${COOKIE}`;
const authState = changes => ({ version: 1, bootstrapId: 'owner-approved-20261202', notBefore: '2026-12-03T21:25:00.603Z',
  attempt: { runId: '123', claimedAt: new Date().toISOString(), outcome: 'authenticated', completedAt: new Date().toISOString() }, ...changes });
const ui = changes => ({ trustedOrigin: true, safeForm: false, challenge: false, otp: false, rateLimited: false, authenticated: true, ...changes });
const storage = () => ({ cookies: [{ name: 'sessionid', value: COOKIE, domain: '.tiktok.com', path: '/',
  expires: Date.now() / 1000 + 30 * 86400, secure: true, httpOnly: true, sameSite: 'None' }], origins: [] });
const safe = value => {
  const serialized = JSON.stringify(value);
  for (const secret of [KEY, TOKEN, COOKIE]) assert.equal(serialized.includes(secret), false);
};

function fixture(t, { remote = authState(), readError = false, responseError = false, writeError = false, httpStatus = 200,
  retryAfter = null, inspected = ui(), snapshotError = false, badCiphertext = false, previousOutput = false } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-tiktok-session-runtime-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const files = cloudSessionPaths(temp);
  const original = storage();
  const ciphertext = encryptTikTokSession({ storageState: original, key: KEY,
    proof: { authenticated: true, trustedOrigin: true, origin: 'https://www.tiktok.com', inspectedAt: new Date().toISOString() } });
  fs.mkdirSync(path.dirname(files.input), { recursive: true });
  fs.writeFileSync(files.input, badCiphertext ? 'invalid private encrypted session' : ciphertext, { mode: 0o600 });
  if (previousOutput) {
    fs.mkdirSync(path.dirname(files.output), { recursive: true });
    fs.writeFileSync(files.output, ciphertext, { mode: 0o600 });
  }
  const calls = { github: [], contexts: [], routes: [], closes: 0, navigations: [] };
  let state = remote;
  const response = value => ({ ok: true, async text() { return JSON.stringify(value); } });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.startsWith('https://api.github.com/repos/ataalla24-ux/deal-finder/contents/source-state/tiktok-cloud-auth.json'));
    assert.equal(options.headers.authorization, `Bearer ${TOKEN}`);
    calls.github.push({ method: options.method, body: options.body ? JSON.parse(options.body) : null });
    if (options.method === 'PUT') {
      if (writeError) throw new Error(SECRET_ERROR);
      state = JSON.parse(Buffer.from(JSON.parse(options.body).content, 'base64').toString('utf8'));
      safe(state);
      return response({ commit: { sha: 'b'.repeat(40) } });
    }
    if (readError) throw new Error(SECRET_ERROR);
    if (responseError) return { ok: true, async text() { return '{"invalid":' + SECRET_ERROR; } };
    return response({ type: 'file', encoding: 'base64', size: Buffer.byteLength(JSON.stringify(state)),
      sha: 'a'.repeat(40), content: Buffer.from(JSON.stringify(state)).toString('base64') });
  });
  const page = {
    url: () => 'https://www.tiktok.com/foryou',
    async goto(url, options) {
      calls.navigations.push({ url, options });
      return { status: () => httpStatus, async headerValue(name) { assert.equal(name, 'retry-after'); return retryAfter; } };
    },
    async evaluate() { return inspected; },
    async waitForTimeout() { throw new Error('test expected immediate verified-or-refused state'); },
  };
  const context = {
    async route(pattern, handler) { calls.routes.push({ pattern, handler }); },
    async newPage() { return page; },
    async storageState() { if (snapshotError) throw new Error(SECRET_ERROR); return original; },
    async close() { calls.closes++; },
  };
  const guestMarker = { cookies: [] };
  const browser = {
    guestMarker,
    async newContext(options) { calls.contexts.push(options); return context; },
  };
  const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'ataalla24-ux/deal-finder', GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_NAME: 'schedule', GH_TOKEN: TOKEN, TIKTOK_SESSION_ENCRYPTION_KEY: KEY, RUNNER_TEMP: temp };
  return { browser, env, calls, files, original, context, page, guestMarker, getState: () => state };
}

test('browser environment excludes every application secret and unrelated variable', () => {
  const result = cloudBrowserEnvironment({ PATH: '/fixture/bin', HOME: '/fixture/home', TIKTOK_SESSION_ENCRYPTION_KEY: KEY,
    TIKTOK_PASSWORD: COOKIE, GH_TOKEN: TOKEN, OPENAI_API_KEY: COOKIE, UNRELATED: 'unused' });
  assert.deepEqual(result, { PATH: '/fixture/bin', HOME: '/fixture/home' });
  safe(result);
});

test('untrusted runs never access GitHub or create a browser context', async t => {
  const f = fixture(t);
  f.env.GITHUB_REF = 'refs/heads/another-branch';
  const result = await restoreVerifiedTikTokSession(f.browser, { env: f.env });
  assert.equal(result.status, 'not-configured');
  assert.equal(result.authenticated, false);
  assert.equal(f.env.TIKTOK_SESSION_ENCRYPTION_KEY, undefined);
  assert.equal(f.calls.github.length, 0);
  assert.equal(f.calls.contexts.length, 0);
  safe(result);
});

test('blocked session never opens a browser or writes the state again', async t => {
  const f = fixture(t, { remote: authState({ sessionBlockedAt: new Date().toISOString() }) });
  const result = await restoreVerifiedTikTokSession(f.browser, { env: f.env });
  assert.equal(result.status, 'session-needs-manual-review');
  assert.deepEqual(f.calls.github.map(call => call.method), ['GET']);
  assert.equal(f.calls.contexts.length, 0);
  safe(result);
});

test('GitHub errors containing keys and tokens return only a fixed safe outcome', async t => {
  const f = fixture(t, { readError: true });
  const result = await restoreVerifiedTikTokSession(f.browser, { env: f.env });
  assert.equal(result.status, 'session-unavailable');
  assert.equal(f.calls.contexts.length, 0);
  assert.equal(f.calls.github.length, 1);
  safe(result);
});

test('malformed GitHub response bodies cannot leak their private parse-error content', async t => {
  const f = fixture(t, { responseError: true });
  const result = await restoreVerifiedTikTokSession(f.browser, { env: f.env });
  assert.equal(result.status, 'session-unavailable');
  assert.equal(f.calls.contexts.length, 0);
  assert.equal(f.calls.github.length, 1);
  safe(result);
});

test('invalid ciphertext is held before browser creation and records only operational metadata', async t => {
  const f = fixture(t, { badCiphertext: true });
  const result = await restoreVerifiedTikTokSession(f.browser, { env: f.env });
  assert.equal(result.status, 'session-unavailable');
  assert.equal(f.calls.contexts.length, 0);
  assert.equal(f.calls.github.filter(call => call.method === 'PUT').length, 1);
  assert.equal(f.getState().sessionBlockReason, 'session-unavailable');
  safe(result); safe(f.getState());
});

test('verified session uses a separate context and persists only ciphertext with private file permissions', async t => {
  const f = fixture(t);
  const result = await restoreVerifiedTikTokSession(f.browser, { env: f.env });
  assert.equal(result.status, 'verified');
  assert.equal(result.authenticated, true);
  assert.equal(result.context, f.context);
  assert.equal(result.page, f.page);
  assert.equal(f.calls.contexts.length, 1);
  assert.deepEqual(f.calls.contexts[0].storageState, f.original);
  assert.deepEqual(f.guestMarker, { cookies: [] });
  assert.equal(f.calls.closes, 0);
  assert.equal(f.calls.github.filter(call => call.method === 'PUT').length, 0);
  const ciphertext = fs.readFileSync(f.files.output, 'utf8');
  safe(ciphertext);
  assert.deepEqual(decryptTikTokSession({ envelope: ciphertext, key: KEY }).storageState, f.original);
  assert.equal(fs.statSync(f.files.output).mode & 0o777, 0o600);
});

test('an HTTP refusal closes the session and no encrypted success artifact survives', async t => {
  const f = fixture(t, { httpStatus: 429, previousOutput: true });
  const result = await restoreVerifiedTikTokSession(f.browser, { env: f.env });
  assert.equal(result.status, 'session-access-refused');
  assert.equal(result.authenticated, false);
  assert.equal(f.calls.closes, 1);
  assert.equal(f.calls.navigations.length, 1);
  assert.equal(f.getState().sessionBlockReason, 'session-access-refused');
  assert.equal(fs.existsSync(f.files.output), false);
  safe(result);
});

test('a verification refusal holds direct and public fallback including longer provider waits', async t => {
  const f = fixture(t, { httpStatus: 429, retryAfter: '172800' });
  const now = new Date();
  const result = await restoreVerifiedTikTokSession(f.browser, { env: f.env });
  assert.ok(Date.parse(result.accessPauseUntil) >= +now + 172800000);
  assert.equal(f.getState().accessPauseUntil, result.accessPauseUntil);
  const longer = new Date(+now + 259200000).toISOString();
  for (const [previous, expected] of [[{}, result.accessPauseUntil], [{apiDiscovery:{nextRetryAt:longer}}, longer]]) {
    const report = withTikTokSessionPause(previous, result, now);
    assert.equal(tikTokPublicPostRetryAt(tikTokPublicOnlyAccess(report, now)), expected);
    assert.equal(authenticatedTikTokSearchPrevious(report, {verifiedAuthentication:true, now}).nextRetryAt, expected);
  }
});

test('challenge or explicit Retry-After prevents session reuse', async t => {
  for (const options of [{ inspected: ui({ authenticated: false, challenge: true }) }, { retryAfter: '600' }]) {
    await t.test(JSON.stringify(options), async child => {
      const f = fixture(child, options);
      const result = await restoreVerifiedTikTokSession(f.browser, { env: f.env });
      assert.equal(result.authenticated, false);
      assert.equal(f.calls.closes, 1);
      assert.equal(f.calls.github.filter(call => call.method === 'PUT').length, 1);
      assert.equal(fs.existsSync(f.files.output), false);
      safe(result);
    });
  }
});

test('an ambiguous block-state write is never retried and cannot leak its error', async t => {
  const f = fixture(t, { httpStatus: 429, writeError: true });
  const result = await restoreVerifiedTikTokSession(f.browser, { env: f.env });
  assert.equal(result.status, 'session-access-refused');
  assert.equal(f.calls.github.filter(call => call.method === 'PUT').length, 1);
  assert.equal(f.calls.closes, 1);
  safe(result);
});

test('a snapshot failure never returns an authenticated context or private errors', async t => {
  const f = fixture(t, { snapshotError: true });
  const result = await restoreVerifiedTikTokSession(f.browser, { env: f.env });
  assert.equal(result.status, 'session-unavailable');
  assert.equal(result.authenticated, false);
  assert.equal(result.context, null);
  assert.equal(f.calls.closes, 1);
  safe(result);
});
