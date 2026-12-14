import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { inspectTikTokPassportReply, observeTikTokLoginEvents, passportBarrier, tikTokLoginVerdict } from '../scraper/tiktok-cloud-login-diagnostics.js';
import { monitoredLoginAdapter } from '../scraper/tiktok-cloud-auth-browser.js';
import { runBoundedTikTokLogin } from '../scraper/tiktok-cloud-login-guard.js';

const response = (body, { retry = null, status = 200, length = null } = {}) => ({
  status: () => status,
  url: () => 'https://www.tiktok.com/passport/web/user/login/',
  headerValue: async name => name === 'retry-after' ? retry : length,
  text: async () => { if (body === null) throw new Error('test response failure'); return body; },
});
const row = { endpoint: 'credential-login', afterSubmit: true, retryAfterProvided: false, errorCategory: 'none' };
const report = {
  authenticated: true, outcome: 'authenticated', loginSubmitted: true,
  finalUi: { trustedOrigin: true, authenticated: true },
  passportRequests: { beforeSubmit: 0, afterSubmit: 1, locallyBlocked: 0 },
  passportResponses: [row],
};
const verdict = (changes = {}, proof = {}) => tikTokLoginVerdict({ ...report, ...changes },
  { documentObserved: true, responsesReady: true, ...proof });

test('complete observations alone allow a verified session and a negative header indication', () => {
  assert.deepEqual(verdict(), { authenticated: true, outcome: 'authenticated', authResponsesComplete: true, retryAfterProvided: false });
  for (const result of [verdict({}, { documentObserved: false }), verdict({}, { responsesReady: false }),
    verdict({ passportResponses: [] }), verdict({ passportResponses: [{ ...row, afterSubmit: false }] }),
    verdict({ passportRequests: { ...report.passportRequests, locallyBlocked: 1 } }),
    verdict({ passportResponses: [{ ...row, retryAfterProvided: null }] })]) {
    assert.deepEqual(result, { authenticated: false, outcome: 'inspection-unavailable', authResponsesComplete: false, retryAfterProvided: null });
  }
  assert.equal(verdict({ finalUi: { ...report.finalUi, trustedOrigin: false } }).authenticated, false);
  assert.equal(verdict({ authenticated: false, outcome: 'not-authenticated' }).authenticated, false);
});

test('unreadable and oversized Passport replies fail closed even when the response had HTTP 200', async () => {
  for (const r of [response(''), response('invalid'), response('null'), response(null), response('[]'),
    response('{"status_code":0}', { length: '32769' }), response(' '.repeat(33000) + '{}')]) {
    const reply = await inspectTikTokPassportReply(r, {});
    assert.equal(reply.readable, false);
    const result = verdict({ passportResponses: [{ ...row, ...reply }] });
    assert.equal(result.authenticated, false);
    assert.equal(result.retryAfterProvided, null);
  }
});

test('an earlier failed request does not discard a later stop or header, including an empty header', async () => {
  const b = passportBarrier();
  b.start(1); b.start(2); b.settle(1, true);
  const block = {};
  const pending = b.ready();
  setImmediate(async () => {
    await inspectTikTokPassportReply(response(null, { retry: '' }), block);
    b.settle(2, true);
  });
  assert.equal(await pending, false);
  assert.equal(block.retryAfter, true);
  assert.deepEqual(verdict({ providerBlock: block }, { responsesReady: false }),
    { authenticated: false, outcome: 'rate-limited', retryAfterProvided: true, authResponsesComplete: false });
});

test('explicit provider holds take precedence even with missing responses', async () => {
  for (const [r, outcome] of [[response('', { status: 429 }), 'rate-limited'],
    [response('{"message":"Verify to continue"}'), 'challenge-required'],
    [response('{"message":"Enter your code"}'), 'otp-required']]) {
    const providerBlock = {};
    await inspectTikTokPassportReply(r, providerBlock);
    const result = verdict({ providerBlock }, { responsesReady: false });
    assert.deepEqual(result, { outcome, authenticated: false, authResponsesComplete: false, retryAfterProvided: null });
  }
});

test('explicit account errors are scoped to a submitted login response or a trusted login form', () => {
  const failed = { authenticated: false, outcome: 'not-authenticated', finalUi: { trustedOrigin: true, safeForm: true } };
  for (const reason of ['bad-credentials', 'account-restricted']) {
    const credential = { ...row, errorCategory: reason };
    assert.equal(verdict({ ...failed, passportResponses: [credential] }).outcome, reason);
    assert.equal(verdict({ ...failed, visibleErrorCategory: reason }).outcome, reason);
    for (const badProof of [{ loginSubmitted: false }, { finalUi: { safeForm: true } }, { finalUi: { trustedOrigin: true } }]) {
      assert.equal(verdict({ ...failed, visibleErrorCategory: reason, ...badProof }).outcome, 'not-authenticated');
    }
    for (const other of [{ endpoint: 'other-passport' }, { endpoint: 'webauthn' }, { afterSubmit: false }]) {
      assert.notEqual(verdict({ ...failed, passportResponses: [{ ...credential, ...other }] }).outcome, reason);
    }
    assert.equal(verdict({ ...failed, visibleErrorCategory: reason, providerBlock: { rateLimited: true } }).outcome, 'rate-limited');
  }
});

test('numeric code 7 needs independent provider evidence before it identifies a rate limit', async () => {
  for (const [description, limited] of [['', false], ['Maximum number of attempts reached', true]]) {
    const providerBlock = {};
    const reply = await inspectTikTokPassportReply(response(JSON.stringify({ data: { error_code: 7, description } })), providerBlock);
    assert.equal(reply.readable, true);
    assert.equal(!!providerBlock.rateLimited, limited);
    assert.equal(reply.errorCode, '7');
    assert.equal(Object.hasOwn(reply, 'description'), false);
  }
});

test('conflicting replies stop an otherwise verified session without guessing the reason', () => {
  for (const changes of [{ httpStatus: 403 }, { errorCategory: 'other-error' },
    { endpoint: 'other-passport', errorCategory: 'bad-credentials' }]) {
    const result = verdict({ passportResponses: [{ ...row, ...changes }] });
    assert.equal(result.authenticated, false);
    assert.equal(result.outcome, 'authentication-no-longer-verified');
  }
});

// Only mock browser events. Exercise the real form adapter and guard, including
// responses arriving between a form check and a locator action.
function initializationFixture({ interruptAt, clickFailure = false } = {}) {
  const context = new EventEmitter();
  const report = { passportRequests: { beforeSubmit: 0, afterSubmit: 0, credentialLogin: 0, locallyBlocked: 0 },
    passportResponses: [], blockedRequests: { credentialUrl: 0, unreadableRequest: 0 }, submitReturned: false,
    providerBlock: { rateLimited: false, challenge: false, otp: false, retryAfter: false } };
  const events = observeTikTokLoginEvents(context, report, report.providerBlock);
  const reply = ({ path = 'store_region', body = '{}', status, retry, failed } = {}) => {
    const request = { method: () => 'POST', url: () => 'https://www.tiktok.com/passport/web/' + path + '/' };
    context.emit('request', request);
    if (failed) context.emit('requestfailed', request);
    else context.emit('response', { ...response(body, { status, retry }), request: () => request, url: request.url });
  };
  const actions = [];
  function locator(label) {
    return {
      filter: options => {
        assert.deepEqual(options, { visible: true });
        return {
          async count() {
            if (interruptAt === label) reply({ status: 429 });
            return 1;
          },
          async fill() { actions.push(label); },
          async click() {
            actions.push(label);
            if (clickFailure) throw Error('private-marker');
            reply({ path: 'user/login', body: '{"status_code":0}' });
          },
        };
      },
    };
  }
  const page = {
    url: () => 'https://www.tiktok.com/login/phone-or-email/email',
    getByPlaceholder: locator, getByRole: locator,
    async evaluate() {
      const authenticated = actions.includes('button') && !clickFailure;
      return { trustedOrigin: true, safeForm: !authenticated, challenge: false, otp: false, rateLimited: false, authenticated };
    },
  };
  const adapter = monitoredLoginAdapter(page, report, events);
  return { actions, reply, report, async run() {
    Object.assign(report, await runBoundedTikTokLogin(adapter, { username: 'fixture', password: 'private-marker' }));
    await events.ready();
    assert.doesNotMatch(JSON.stringify(report), /fixture|private-marker|https?:|passport\/web/);
  } };
}

test('only clean initialization permits the two fields and one click, with or without a bootstrap code', async () => {
  for (const init of [{}, { path: 'fido2/init', body: '{"message":"success"}' }, { body: '{"status_code":0}' }]) {
    const f = initializationFixture();
    f.reply(init);
    await f.run();
    assert.deepEqual(f.actions, ['Email or username', 'Password', 'button']);
    assert.equal(f.report.loginSubmitted, true);
    assert.equal(f.report.submitReturned, true);
    assert.equal(f.report.passportRequests.credentialLogin, 1);
    assert.equal(f.report.passportResponses.at(-1).afterSubmit, true);
  }
});

test('absent, incomplete, negative, malformed and ambiguous initialization blocks all input', async () => {
  for (const bad of [null, { failed: true }, { status: 302 }, { status: 403 }, { status: 429 }, { retry: '' },
    { path: 'unrecognized' }, { path: 'user/login', body: '{"status_code":0}' }, { body: null },
    { body: '{"error_code":7}' }, { body: '{"error_code":"unknown"}' }, { body: '{"message":"private-marker"}' },
    { body: '{"status_code":0,"message":"private-marker"}' }, { body: '{"status_code":0,"data":{"status_code":1}}' },
    { body: '{"message":"Verify to continue"}' }, { body: '{"message":"Enter your code"}' },
    { body: '{"message":"Too many attempts"}' }, { body: '{"success":false}' }]) {
    const f = initializationFixture();
    if (bad) {
      f.reply();
      f.reply(bad);
    }
    await f.run();
    assert.deepEqual(f.actions, []);
    assert.equal(f.report.loginSubmitted, false);
    assert.equal(f.report.submitReturned, false);
  }
});

test('new provider stops during each locator lookup block the very next action', async () => {
  const steps = ['Email or username', 'Password', 'button'];
  for (const [index, interruptAt] of steps.entries()) {
    const f = initializationFixture({ interruptAt });
    f.reply();
    await f.run();
    assert.deepEqual(f.actions, steps.slice(0, index));
    assert.equal(f.report.submitReturned, false);
    assert.equal(f.report.passportRequests.credentialLogin, 0);
    assert.equal(f.report.providerBlock.rateLimited, true);
  }
});

test('a started submit that throws is never reported as a returned action or retried', async () => {
  const f = initializationFixture({ clickFailure: true });
  f.reply();
  await f.run();
  assert.equal(f.report.loginSubmitted, true);
  assert.equal(f.report.submitReturned, false);
  assert.equal(f.report.authenticated, false);
  assert.deepEqual(f.actions, ['Email or username', 'Password', 'button']);
});
