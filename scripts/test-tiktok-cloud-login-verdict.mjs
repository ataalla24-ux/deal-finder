import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectTikTokPassportReply, passportBarrier, tikTokLoginVerdict } from '../scraper/tiktok-cloud-login-diagnostics.js';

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
