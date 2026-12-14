import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { observeTikTokLoginEvents, tikTokLoginVerdict } from '../scraper/tiktok-cloud-login-diagnostics.js';
import { cloudLoginAdmission, TIKTOK_AUTH_BOOTSTRAP_ID, TIKTOK_AUTH_REPO } from '../scraper/tiktok-cloud-auth-control.js';

// These objects implement just the browser events we consume. No browser,
// network access, real provider responses or environment variables are needed.
function fixture(options) {
  const context = new EventEmitter();
  const providerBlock = { rateLimited: false, challenge: false, otp: false, retryAfter: false };
  const report = {
    passportRequests: { beforeSubmit: 0, afterSubmit: 0, credentialLogin: 0, locallyBlocked: 0 },
    passportResponses: [], providerBlock, loginSubmitted: false, authenticated: false, outcome: 'not-started',
  };
  const events = observeTikTokLoginEvents(context, report, providerBlock, options);
  function submit() {
    events.submitted();
    // Even an apparently successful UI cannot override missing or negative evidence.
    Object.assign(report, { loginSubmitted: true, authenticated: true, outcome: 'authenticated',
      finalUi: { trustedOrigin: true, authenticated: true } });
  }
  function request(path = '/passport/web/user/login/', method = 'POST') {
    const req = { method: () => method, url: () => 'https://www.tiktok.com' + path + '?username=private-marker' };
    context.emit('request', req);
    return req;
  }
  function reply(req, { status = 200, retry = null, body = '{"status_code":0,"details":"private-marker"}',
    onBody = () => {} } = {}) {
    context.emit('response', {
      request: () => req, url: req.url, status: () => status,
      headerValue: async name => name === 'retry-after' ? retry : null,
      text: async () => {
        onBody();
        if (body === null) throw new Error('private-marker');
        return body;
      },
    });
  }
  const fail = req => context.emit('requestfailed', req);
  const verdict = () => tikTokLoginVerdict(report, { documentObserved: true, responsesReady: events.isReady() });
  function checkPrivacy() {
    const summary = events.summary();
    assert.ok(Object.values(summary).every(n => Number.isSafeInteger(n) && n >= 0));
    assert.doesNotMatch(JSON.stringify({ summary, report }), /private-marker|https?:|tiktok\.com|\/passport|username/i);
  }
  return { events, report, request, reply, fail, submit, verdict, checkPrivacy };
}

test('Passport replies retain their request phase even if they arrive out of order', async () => {
  const f = fixture();
  f.reply(f.request('/passport/web/user/login/', 'GET'));
  f.fail(f.request('/analytics/'));
  const region = f.request('/passport/web/store_region/');
  f.submit();
  f.reply(f.request());
  f.reply(region);
  assert.equal(await f.events.ready(), true);
  assert.equal(f.events.isReady(), true);
  assert.deepEqual(f.report.passportRequests, { beforeSubmit: 1, afterSubmit: 1, credentialLogin: 1, locallyBlocked: 0 });
  assert.equal(f.report.passportResponses.length, 2);
  assert.equal(f.report.passportResponses.find(row => row.endpoint === 'region-bootstrap').afterSubmit, false);
  assert.equal(f.report.passportResponses.find(row => row.endpoint === 'credential-login').afterSubmit, true);
  assert.deepEqual(f.verdict(), { outcome: 'authenticated', authenticated: true,
    authResponsesComplete: true, retryAfterProvided: false });
  f.checkPrivacy();
});

test('requestfailed after response waits for pending headers and preserves Retry-After despite a lost body', async () => {
  const f = fixture();
  f.submit();
  let release;
  const header = new Promise(resolve => { release = resolve; });
  const req = f.request();
  f.reply(req, { retry: header, body: null });
  f.fail(req);
  let settled = false;
  const ready = f.events.ready().then(result => { settled = true; return result; });
  await new Promise(resolve => setImmediate(resolve));
  const premature = settled;
  release('120');
  assert.equal(await ready, false);
  assert.equal(premature, false);
  assert.equal(f.events.summary().failedAfterReply, 1);
  assert.equal(f.events.summary().failedBeforeReply, 0);
  assert.deepEqual(f.verdict(), { outcome: 'rate-limited', authenticated: false,
    authResponsesComplete: false, retryAfterProvided: true });
  f.checkPrivacy();
});

test('five replies for eight requests leave the login on hold even after the local pause', async () => {
  const f = fixture();
  f.submit();
  const requests = Array.from({ length: 8 }, () => f.request());
  for (const req of requests.slice(0, 3)) f.fail(req);
  for (const req of requests.slice(3, 7)) f.reply(req);
  f.reply(requests[7], { body: '{"data":{"error_code":7,"description":"Maximum number of attempts reached"}}' });
  assert.equal(await f.events.ready(), false);
  assert.equal(f.events.summary().failedBeforeReply, 3);
  assert.equal(f.report.passportRequests.afterSubmit, 8);
  assert.equal(f.report.passportResponses.length, 5);
  const verdict = f.verdict();
  assert.deepEqual(verdict, { outcome: 'rate-limited', authenticated: false,
    authResponsesComplete: false, retryAfterProvided: null });
  const state = { version: 1, bootstrapId: TIKTOK_AUTH_BOOTSTRAP_ID, attempt: null,
    notBefore: '2027-01-02T00:00:00Z', previousAttempt: { ...verdict, completedAt: '2027-01-01T00:00:00Z' } };
  assert.equal(cloudLoginAdmission(state, { now: new Date('2027-01-03T00:00:00Z'),
    env: { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: TIKTOK_AUTH_REPO, GITHUB_REF: 'refs/heads/main',
      GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ID: '99' },
    credentialsAvailable: true, keyAvailable: true, artifactLookup: 'absent' }), 'previous-login-hold');
  f.checkPrivacy();
});

test('unrecognized Passport paths and unreadable responses are distinct incomplete observations', async () => {
  for (const reason of ['pathMismatch', 'unreadable']) {
    const f = fixture({ timeout: 50 });
    f.submit();
    if (reason === 'pathMismatch') f.reply(f.request('/passport/web/private-marker.json'));
    else f.reply(f.request(), { body: 'private-marker' });
    assert.equal(await f.events.ready(), false);
    assert.equal(f.events.summary()[reason], 1);
    assert.equal(f.events.summary().timedOut, 0);
    assert.deepEqual(f.verdict(), { outcome: 'inspection-unavailable', authenticated: false,
      authResponsesComplete: false, retryAfterProvided: null });
    f.checkPrivacy();
  }
});

test('an unknown first-party path preserves the longest stop without exposing the body or a raw header', async () => {
  const f = fixture();
  f.submit();
  let reads = 0;
  f.reply(f.request('/passport/account/private-marker.json'), { retry: '7200', onBody: () => { reads++; } });
  assert.equal(await f.events.ready(), false);
  const until = f.report.providerBlock.retryAt;
  assert.equal(new Date(until).toISOString(), until);
  f.reply(f.request(), { retry: '10' });
  f.reply(f.request(), { retry: 'private-marker' });
  assert.equal(await f.events.ready(), false);
  assert.equal(f.report.providerBlock.retryAt, until);
  assert.equal(reads, 0);
  assert.equal(f.events.summary().pathMismatch, 1);
  assert.equal(f.verdict().outcome, 'rate-limited');
  assert.equal(f.verdict().retryAfterProvided, true);
  f.checkPrivacy();
});

test('a duplicate response never counts as a second login and a provider stop still wins', async () => {
  const f = fixture();
  f.submit();
  const req = f.request();
  f.reply(req);
  f.reply(req, { status: 429 });
  assert.equal(await f.events.ready(), false);
  assert.equal(f.report.passportResponses.length, 1);
  assert.equal(f.events.summary().unmatched, 1);
  assert.equal(f.verdict().outcome, 'rate-limited');
  assert.equal(f.verdict().authenticated, false);
  f.checkPrivacy();
});

test('a late successful response cannot revive a timed-out login', async () => {
  const f = fixture({ timeout: 15 });
  f.submit();
  const delayed = f.request();
  assert.equal(await f.events.ready(), false);
  assert.equal(f.events.summary().timedOut, 1);
  f.reply(delayed);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await f.events.ready(), false);
  assert.equal(f.events.isReady(), false);
  assert.equal(f.verdict().authenticated, false);
  assert.equal(f.verdict().retryAfterProvided, null);
  f.checkPrivacy();
});

test('exceeding the observation bound never silently drops a required reply', async () => {
  const f = fixture({ limit: 1, timeout: 50 });
  f.submit();
  f.reply(f.request());
  f.reply(f.request());
  assert.equal(await f.events.ready(), false);
  assert.equal(f.events.summary().overflow, 1);
  assert.equal(f.verdict().authResponsesComplete, false);
  assert.equal(f.verdict().authenticated, false);
  f.checkPrivacy();
});
