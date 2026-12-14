// Offline transport check only. No account, real profile, page or navigation.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import {
  captureTikTokStorageState, decryptTikTokSession, encryptTikTokSession,
} from '../scraper/tiktok-cloud-session.js';

async function offlineBrowser(check) {
  const browser = await chromium.launch({
    headless: true, env: {},
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  let requests = 0;
  try {
    const context = async storageState => {
      const instance = await browser.newContext({
        offline: true, serviceWorkers: 'block', acceptDownloads: false, storageState,
      });
      instance.on('request', () => { requests++; });
      await instance.route('**/*', route => route.abort());
      assert.equal(instance.pages().length, 0);
      return instance;
    };
    return await check(context);
  } finally {
    await browser.close();
    assert.equal(browser.isConnected(), false);
    assert.equal(requests, 0);
  }
}

async function checkRestart() {
  const now = Date.now();
  const expires = Math.floor(now / 1000) + 3600;
  const fresh = () => randomBytes(32).toString('base64');
  const key = fresh();
  const fixture = { name: 'sessionid', value: fresh(), domain: 'offline-fixture.tiktok.com',
    path: '/', httpOnly: true, secure: true, sameSite: 'Strict', expires };
  const foreign = { ...fixture, domain: 'foreign.invalid', value: fresh() };
  const expected = { cookies: [fixture], origins: [] };
  // This synthetic proof is only a fixture for the production serializer.
  const proof = { authenticated: true, trustedOrigin: true,
    origin: 'https://www.tiktok.com', inspectedAt: new Date(now).toISOString() };

  const envelope = await offlineBrowser(async create => {
    const context = await create();
    assert.deepEqual(await context.storageState(), { cookies: [], origins: [] });
    await context.addCookies([fixture, foreign]);
    const snapshot = await context.storageState();
    assert.equal(snapshot.cookies.length, 2);
    const storageState = captureTikTokStorageState(snapshot, { now });
    assert.deepEqual(storageState, expected);
    assert.throws(() => encryptTikTokSession({ storageState, key, now, proof: { ...proof, authenticated: false } }),
      { code: 'tiktok-session-unverified-auth' });
    return encryptTikTokSession({ storageState, proof, key, now });
  });

  // Only the in-memory envelope crosses the restart. No storageState path,
  // recording, trace or artifact is created by this check.
  const parsed = JSON.parse(envelope);
  assert.deepEqual(Object.keys(parsed).sort(),
    ['algorithm', 'ciphertext', 'createdAt', 'expiresAt', 'iv', 'purpose', 'repository', 'tag', 'version']);
  assert.equal(parsed.expiresAt, new Date(expires * 1000).toISOString());
  const decode = overrides => decryptTikTokSession({ envelope, key, now, ...overrides });
  assert.throws(() => decode({ key: fresh() }), { code: 'tiktok-session-authentication-failed' });
  assert.throws(() => decode({ now: expires * 1000 }), { code: 'tiktok-session-expired' });
  const changed = Buffer.from(parsed.ciphertext, 'base64');
  changed[0] ^= 1;
  assert.throws(() => decode({ envelope: JSON.stringify({ ...parsed, ciphertext: changed.toString('base64') }) }),
    { code: 'tiktok-session-authentication-failed' });

  await offlineBrowser(async create => {
    const empty = await create();
    assert.deepEqual(await empty.storageState(), { cookies: [], origins: [] });
    const { storageState, metadata } = decode({ now: now + 1 });
    for (const value of [key, fixture.value, foreign.value, fixture.name, fixture.domain, 'storageState']) {
      assert.equal(envelope.includes(value) || JSON.stringify(metadata).includes(value), false);
    }
    const restored = await create(storageState);
    assert.deepEqual(await restored.storageState(), expected);
    assert.deepEqual(await empty.storageState(), { cookies: [], origins: [] });
  });
}

try {
  await checkRestart();
  console.log('PASS: offline Chromium restart, encrypted fixture restore, isolation and rejection checks.');
} catch {
  // Browser and assertion errors can include raw state. Keep output fixed.
  process.exitCode = 1;
}
