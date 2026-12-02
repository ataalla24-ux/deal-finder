import assert from 'node:assert/strict';
import test from 'node:test';
import { runBoundedTikTokLogin } from '../scraper/tiktok-cloud-login-guard.js';

const credentials = { username: 'test-account@example.invalid', password: 'only-a-test-secret' };
const state = changes => ({
  trustedOrigin: true, safeForm: true, challenge: false, otp: false,
  rateLimited: false, authenticated: false, ...changes,
});

function fixture({ initial = state(), beforeSubmit = state(), after = state({ authenticated: true, safeForm: false }), failAt } = {}) {
  const calls = [];
  let inspections = 0;
  const fail = method => {
    if (failAt === method) throw new Error(`${credentials.username} ${credentials.password} private response`);
  };
  const adapter = {
    async inspect() {
      calls.push('inspect');
      fail('inspect');
      return inspections++ === 0 ? initial : beforeSubmit;
    },
    async fillCredentials(username, password) {
      calls.push('fill');
      assert.equal(username, credentials.username);
      assert.equal(password, credentials.password);
      fail('fill');
    },
    async submitOnce() { calls.push('submit'); fail('submit'); },
    async waitForResult() { calls.push('wait'); fail('wait'); return after; },
  };
  return { adapter, calls };
}

function assertSanitized(result) {
  assert.deepEqual(Object.keys(result).sort(), ['authenticated', 'credentialsUsed', 'loginSubmitted', 'outcome']);
  for (const key of ['authenticated', 'credentialsUsed', 'loginSubmitted']) assert.equal(typeof result[key], 'boolean');
  const serialized = JSON.stringify(result);
  for (const secret of Object.values(credentials)) assert.equal(serialized.includes(secret), false);
  assert.equal(serialized.includes('private response'), false);
}

test('missing credentials never touch the browser adapter', async () => {
  for (const missing of [undefined, {}, { username: '', password: 'x' }, { username: 'x', password: '' },
    { username: '   ', password: 'x' }, { username: 'x', password: 42 }]) {
    const { adapter, calls } = fixture();
    const result = await runBoundedTikTokLogin(adapter, missing);
    assert.deepEqual(result, { outcome: 'missing-credentials', credentialsUsed: false, loginSubmitted: false, authenticated: false });
    assert.deepEqual(calls, []);
  }
});

test('untrusted origin or unsafe form never receive credentials', async () => {
  for (const [changes, outcome] of [[{ trustedOrigin: false }, 'untrusted-origin'], [{ safeForm: false }, 'unsafe-form']]) {
    const { adapter, calls } = fixture({ initial: state(changes) });
    const result = await runBoundedTikTokLogin(adapter, credentials);
    assert.equal(result.outcome, outcome);
    assert.equal(result.credentialsUsed, false);
    assert.equal(result.loginSubmitted, false);
    assert.deepEqual(calls, ['inspect']);
  }
});

test('challenge, OTP and rate limits prevent credential entry', async () => {
  for (const [flag, outcome] of [['challenge', 'challenge-required'], ['otp', 'otp-required'], ['rateLimited', 'rate-limited']]) {
    const { adapter, calls } = fixture({ initial: state({ [flag]: true, authenticated: true }) });
    const result = await runBoundedTikTokLogin(adapter, credentials);
    assert.equal(result.outcome, outcome);
    assert.equal(result.authenticated, false);
    assert.equal(result.credentialsUsed, false);
    assert.deepEqual(calls, ['inspect']);
  }
});

test('a changed origin, form or challenge after filling prevents submission', async () => {
  for (const [changes, outcome] of [[{ trustedOrigin: false }, 'untrusted-origin'], [{ safeForm: false }, 'unsafe-form'],
    [{ challenge: true }, 'challenge-required'], [{ otp: true }, 'otp-required'], [{ rateLimited: true }, 'rate-limited']]) {
    const { adapter, calls } = fixture({ beforeSubmit: state(changes) });
    const result = await runBoundedTikTokLogin(adapter, credentials);
    assert.equal(result.outcome, outcome);
    assert.equal(result.credentialsUsed, true);
    assert.equal(result.loginSubmitted, false);
    assert.deepEqual(calls, ['inspect', 'fill', 'inspect']);
  }
});

test('malformed or incomplete inspection fails closed before filling or submitting', async () => {
  for (const invalid of [null, {}, state({ trustedOrigin: 'true' }), state({ otp: undefined })]) {
    for (const stage of ['initial', 'beforeSubmit']) {
      const { adapter, calls } = fixture({ [stage]: invalid });
      const result = await runBoundedTikTokLogin(adapter, credentials);
      assert.equal(result.outcome, 'inspection-unavailable');
      assert.equal(result.loginSubmitted, false);
      assert.equal(calls.includes('fill'), stage === 'beforeSubmit');
    }
  }
});

test('verified existing authentication requires no credential fill or submission', async () => {
  const { adapter, calls } = fixture({ initial: state({ authenticated: true, safeForm: false }) });
  const result = await runBoundedTikTokLogin(adapter, credentials);
  assert.deepEqual(result, { outcome: 'authenticated', credentialsUsed: false, loginSubmitted: false, authenticated: true });
  assert.deepEqual(calls, ['inspect']);
});

test('a successful login submits exactly once and only returns sanitized fields', async () => {
  const { adapter, calls } = fixture({ after: state({ authenticated: true, safeForm: false, privateText: credentials.password }) });
  const result = await runBoundedTikTokLogin(adapter, credentials);
  assert.deepEqual(result, { outcome: 'authenticated', credentialsUsed: true, loginSubmitted: true, authenticated: true });
  assert.deepEqual(calls, ['inspect', 'fill', 'inspect', 'submit', 'wait']);
  assertSanitized(result);
});

test('post-submit challenge, OTP, rate limit or origin change never count as authentication', async () => {
  for (const [changes, outcome] of [[{ trustedOrigin: false }, 'untrusted-origin'], [{ challenge: true }, 'challenge-required'],
    [{ otp: true }, 'otp-required'], [{ rateLimited: true }, 'rate-limited']]) {
    const { adapter, calls } = fixture({ after: state({ authenticated: true, ...changes }) });
    const result = await runBoundedTikTokLogin(adapter, credentials);
    assert.equal(result.outcome, outcome);
    assert.equal(result.authenticated, false);
    assert.equal(calls.filter(call => call === 'submit').length, 1);
    assertSanitized(result);
  }
});

test('an unconfirmed login is never retried or reported as authenticated', async () => {
  const { adapter, calls } = fixture({ after: state() });
  const result = await runBoundedTikTokLogin(adapter, credentials);
  assert.equal(result.outcome, 'not-authenticated');
  assert.equal(result.authenticated, false);
  assert.equal(calls.filter(call => call === 'submit').length, 1);
  assertSanitized(result);
});

test('errors containing credentials never leak and preserve ambiguous attempt flags', async () => {
  for (const method of ['inspect', 'fill', 'submit', 'wait']) {
    const { adapter, calls } = fixture({ failAt: method });
    const result = await runBoundedTikTokLogin(adapter, credentials);
    assert.equal(result.outcome, 'login-error');
    assert.equal(result.credentialsUsed, method !== 'inspect');
    assert.equal(result.loginSubmitted, method === 'submit' || method === 'wait');
    assert.equal(result.authenticated, false);
    assert.ok(calls.filter(call => call === 'submit').length <= 1);
    assertSanitized(result);
  }
});
