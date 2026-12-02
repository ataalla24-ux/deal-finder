import assert from 'node:assert/strict';
import test from 'node:test';
import { createTikTokLoginAdapter } from '../scraper/tiktok-cloud-login-browser.js';

const state = changes => ({ trustedOrigin: true, safeForm: true, challenge: false, otp: false, rateLimited: false, authenticated: false, ...changes });
function fixture({ states = [state()], url = 'https://www.tiktok.com/login/phone-or-email/email', counts = {}, failClick = false } = {}) {
  const calls = [];
  let inspections = 0;
  function control(label) {
    return {
      filter(options) { assert.deepEqual(options, { visible: true }); return this; },
      async count() { return counts[label] ?? 1; },
      async fill(value, options) { calls.push({ action: 'fill', label, value, options }); },
      async click(options) { calls.push({ action: 'click', label, options }); if (failClick) throw new Error('private-site-error'); },
    };
  }
  const page = {
    url: () => url,
    async evaluate() { calls.push({ action: 'inspect' }); return states[Math.min(inspections++, states.length - 1)]; },
    getByPlaceholder(label, options) { assert.deepEqual(options, { exact: true }); return control(label); },
    getByRole(role, options) { assert.equal(role, 'button'); assert.deepEqual(options, { name: 'Log in', exact: true }); return control('Log in'); },
    async waitForTimeout(ms) { calls.push({ action: 'wait', ms }); },
  };
  return { adapter: createTikTokLoginAdapter(page), calls };
}

test('external origins never receive a DOM evaluation or credential fill', async () => {
  const { adapter, calls } = fixture({ url: 'https://example.invalid/login' });
  assert.equal((await adapter.inspect()).trustedOrigin, false);
  await assert.rejects(adapter.fillCredentials('user', 'test-password'), /login-form-unavailable/);
  assert.deepEqual(calls, []);
});

test('each credential field is preceded by a fresh safe-form inspection', async () => {
  const { adapter, calls } = fixture();
  await adapter.fillCredentials('user', 'test-password');
  assert.deepEqual(calls.map(call => call.action), ['inspect', 'fill', 'inspect', 'fill']);
  assert.deepEqual(calls.filter(call => call.action === 'fill').map(call => call.options), [{ timeout: 3000 }, { timeout: 3000 }]);
});

test('a form or origin change after username prevents writing the password', async () => {
  for (const change of [{ trustedOrigin: false }, { safeForm: false }, { challenge: true }, { otp: true }, { rateLimited: true }]) {
    const { adapter, calls } = fixture({ states: [state(), state(change)] });
    await assert.rejects(adapter.fillCredentials('user', 'test-password'), /login-form-unavailable/);
    assert.deepEqual(calls.filter(call => call.action === 'fill').map(call => call.label), ['Email or username']);
  }
});

test('ambiguous credential controls fail before filling', async () => {
  const { adapter, calls } = fixture({ counts: { 'Email or username': 2 } });
  await assert.rejects(adapter.fillCredentials('user', 'test-password'), /login-controls-ambiguous/);
  assert.equal(calls.some(call => call.action === 'fill'), false);
});

test('submit checks the form and cannot repeat after an ambiguous click failure', async () => {
  const { adapter, calls } = fixture({ failClick: true });
  await assert.rejects(adapter.submitOnce());
  await assert.rejects(adapter.submitOnce(), /login-already-submitted/);
  assert.equal(calls.filter(call => call.action === 'click').length, 1);
  assert.equal(calls.find(call => call.action === 'click').options.timeout, 4000);
});

test('result wait exits immediately for authentication, challenge, OTP, rate limit or origin loss', async () => {
  for (const change of [{ authenticated: true }, { challenge: true }, { otp: true }, { rateLimited: true }, { trustedOrigin: false }]) {
    const { adapter, calls } = fixture({ states: [state(change)] });
    assert.deepEqual(await adapter.waitForResult(), state(change));
    assert.deepEqual(calls.map(call => call.action), ['inspect']);
  }
});

test('inspection returns only the six flags and fixed errors', async () => {
  const { adapter } = fixture({ states: [state({ rawText: 'private value' })] });
  assert.deepEqual(await adapter.inspect(), state());
  const malformed = fixture({ states: [{ trustedOrigin: true }] });
  await assert.rejects(malformed.adapter.inspect(), /^Error: login-inspection-failed$/);
});
