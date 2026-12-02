import assert from 'node:assert/strict';
import test from 'node:test';
import { TIKTOK_OBSERVED_AUTH_ORIGINS, recognizedTikTokAuthOrigin,
  classifyTikTokLoginErrorText, sanitizeTikTokPassportResponse } from '../scraper/tiktok-cloud-login-diagnostics.js';

const endpoint = 'https://login-eu.www.tiktok.com/passport/web/user/login/';
const secret = 'fixture-password-never-output';
const response = (payload, changes = {}) => sanitizeTikTokPassportResponse({
  url: endpoint, status: 200, body: JSON.stringify(payload), ...changes,
});

test('only exact observed HTTPS origins are recognized, never lookalikes or userinfo', () => {
  assert.equal(Object.isFrozen(TIKTOK_OBSERVED_AUTH_ORIGINS), true);
  for (const origin of ['https://www.tiktok.com', ...TIKTOK_OBSERVED_AUTH_ORIGINS]) {
    assert.equal(recognizedTikTokAuthOrigin(origin + '/passport/web/user/login/?token=private'), origin);
  }
  for (const url of ['https://login-eu.www.tiktok.com.evil.invalid/', 'http://web-sg.tiktok.com/',
    'https://user:pass@login-eu.www.tiktok.com/', 'https://api.tiktok.com/', 'https://verification.tiktokw.us/',
    'https://login-eu.www.tiktok.com:8443/', 'not-a-url']) assert.equal(recognizedTikTokAuthOrigin(url), null);
});

test('visible messages produce fixed categories without reflecting input', () => {
  for (const [message, category] of [
    [`Incorrect account or password: ${secret}`, 'bad-credentials'],
    ['Maximum number of attempts reached. Try again later.', 'rate-limited'],
    ['Complete the CAPTCHA to continue', 'challenge-required'],
    ['Enter your 6-digit verification code', 'otp-required'],
    ['Your account has been suspended', 'account-restricted'],
    [`Unknown diagnostic ${secret}`, 'other-error'],
  ]) assert.equal(classifyTikTokLoginErrorText(message), category);
  assert.equal(classifyTikTokLoginErrorText('a'.repeat(2049)), 'other-error');
  assert.equal(classifyTikTokLoginErrorText({ message: secret }), 'other-error');
});

test('only explicitly named numeric error fields are exposed; all other payload data is discarded', () => {
  const actual = response({ data: { error_code: 1001, description: `Incorrect password ${secret}`,
    code: '654321', session_key: secret, user_id: 123456789 }, log_id: secret, access_token: secret });
  assert.deepEqual(actual, { httpStatus: 200, errorCode: '1001', errorCategory: 'bad-credentials' });
  for (const value of [secret, '654321', '123456789']) assert.equal(JSON.stringify(actual).includes(value), false);
  assert.deepEqual(response({ code: 123456, data: { code: 654321 }, log_id: secret }),
    { httpStatus: 200, errorCode: null, errorCategory: 'other-error' });
});

test('code length, integers and primitive types are bounded', () => {
  for (const value of ['12345678901', 1.5, {}, true, ['123'], `12${secret}`, NaN, Infinity]) {
    assert.equal(response({ error_code: value }).errorCode, null);
  }
  assert.equal(response({ status_code: '-1234567890' }).errorCode, '-1234567890');
  assert.equal(response({ data: { status_code: '2483' } }).errorCode, '2483');
});

test('malformed, oversized and non-object JSON never leaks body or throws', () => {
  for (const body of [secret, JSON.stringify(['private']), JSON.stringify(null), 'x'.repeat(32769),
    JSON.stringify({ message: 'ä'.repeat(20000), token: secret })]) {
    assert.deepEqual(response({}, { body }), { httpStatus: 200, errorCode: null, errorCategory: 'unreadable-response' });
  }
});

test('other hosts and non-Passport paths cannot be summarized as authentication responses', () => {
  for (const url of ['https://example.invalid/passport/web/user/login/',
    'https://www.tiktok.com/api/search/general/full/', 'https://login-eu.www.tiktok.com/passport/web/login/private@example.invalid']) {
    assert.deepEqual(response({ status_code: 0 }, { url }),
      { httpStatus: 200, errorCode: null, errorCategory: 'untrusted-response' });
  }
});

test('HTTP throttling dominates even an unreadable or success-shaped payload', () => {
  assert.deepEqual(response({ status_code: 0 }, { status: 429 }),
    { httpStatus: 429, errorCode: '0', errorCategory: 'rate-limited' });
  assert.deepEqual(response({}, { status: 429, body: secret }),
    { httpStatus: 429, errorCode: null, errorCategory: 'rate-limited' });
});

test('a zero code is only response metadata and never authenticates the user', () => {
  const actual = response({ status_code: 0, message: 'success', access_token: secret });
  assert.deepEqual(actual, { httpStatus: 200, errorCode: '0', errorCategory: 'none' });
  assert.equal('authenticated' in actual, false);
  assert.equal(response({ status_code: 0, data: { description: 'Enter the verification code' } }).errorCategory, 'otp-required');
  assert.equal(response({ status_code: 0 }, { status: 403 }).errorCategory, 'other-error');
});

test('invalid HTTP metadata is bounded and arbitrary input cannot add output fields', () => {
  for (const status of ['200', 999, 99, NaN, Infinity]) assert.equal(response({ status_code: 0 }, { status }).httpStatus, 0);
  assert.deepEqual(Object.keys(response({ outcome: secret, authenticated: true, error_code: 1 })).sort(),
    ['errorCategory', 'errorCode', 'httpStatus']);
});
