import assert from 'node:assert/strict';
import test from 'node:test';
import {
  instagramLoginCredentials, instagramLoginPageState, instagramLoginRequestEndpoint, instagramLoginResponseResult,
  instagramLoginRetryAt, instagramSameOriginPostFamily, instagramSessionRoute, loginConfigurationAudit, workflowMaskValue,
} from './lib/instagram-login-policy.mjs';

test('anonymous session route categories distinguish normal onboarding from challenges without exposing URLs', () => {
  for (const [route, expected] of [
    ['/fixture_owner/', 'own-profile'], ['/', 'home'], ['/accounts/onetap/?next=%2Fprivate_owner', 'save-login'],
    ['/challenge/private-code/', 'challenge'], ['/auth_platform/codeentry/?token=private', 'challenge'],
    ['/accounts/login/two_factor/', 'challenge'], ['/accounts/login/?next=private', 'login'],
    ['/consent/?token=private', 'consent'], ['/accounts/password/change/', 'account-restricted'],
    ['/accounts/edit/', 'edit-profile'], ['/private_owner/', 'other-profile'], ['/unknown/private-path/', 'other'],
  ]) {
    assert.equal(instagramSessionRoute('https://www.instagram.com' + route, 'fixture_owner'), expected);
  }
  assert.equal(instagramSessionRoute('https://instagram.com.example/fixture_owner/', 'fixture_owner'), 'foreign-origin');
});

test('preserves password bytes including significant whitespace', () => {
  const password = '  fixture  with\ttab %\r\n';
  const env = { INSTAGRAM_USERNAME: ' dermarollerdesign ', INSTAGRAM_PASSWORD: password };
  assert.deepEqual(instagramLoginCredentials(env), { username: 'dermarollerdesign', password });
  assert.equal(loginConfigurationAudit(env).legacyPasswordNormalizationWouldChange, true);
  assert.equal(JSON.stringify(loginConfigurationAudit(env)).includes(password), false);
});

test('legacy names and empty credentials stay explicit', () => {
  assert.deepEqual(instagramLoginCredentials({ IG_USERNAME: 'legacy', IG_PASSWORD: 'fixture' }), { username: 'legacy', password: 'fixture' });
  assert.throws(() => instagramLoginCredentials({}), /USERNAME/);
  assert.throws(() => instagramLoginCredentials({ INSTAGRAM_USERNAME: 'user' }), /PASSWORD/);
  assert.equal(loginConfigurationAudit({}).legacyPasswordNormalizationWouldChange, null);
  assert.equal(loginConfigurationAudit({ INSTAGRAM_PASSWORD: 'fixture' }).legacyPasswordNormalizationWouldChange, false);
});

test('workflow mask escapes command characters without normalizing the secret', () => {
  assert.equal(workflowMaskValue(' x%\r\ny '), ' x%25%0D%0Ay ');
});

for (const text of [
  'Die eingegebenen Login-Informationen sind nicht korrekt.',
  'Sorry, your password was incorrect.',
  'Your login info is not correct.',
  'Das Passwort ist falsch.',
]) test(`rejects the actual login response: ${text}`, () => {
  assert.equal(instagramLoginPageState('https://www.instagram.com/', text), 'login-rejected');
});

test('does not treat root URL, a required field or ordinary login labels as success/challenge', () => {
  assert.equal(instagramLoginPageState('https://www.instagram.com/', 'Username required. Handynummer, Benutzername oder E-Mail-Adresse Passwort Anmelden'), 'unknown');
  assert.equal(instagramLoginPageState('https://www.instagram.com/', ''), 'unknown');
});

test('email and authenticator challenges require different handlers', () => {
  assert.equal(instagramLoginPageState('https://www.instagram.com/auth_platform/codeentry/', 'Sieh in deinen E-Mails nach. Gib den Code ein.'), 'email-code');
  assert.equal(instagramLoginPageState('https://www.instagram.com/auth_platform/codeentry/', 'Enter the code from your authentication app'), 'two-factor');
  assert.equal(instagramLoginPageState('https://www.instagram.com/auth_platform/codeentry/', 'Gib den Code ein'), 'challenge');
  assert.equal(instagramLoginPageState('https://www.instagram.com/accounts/login/two_factor/', 'Enter code'), 'two-factor');
});

test('rate limits and unexplained challenges stop instead of retrying credentials', () => {
  assert.equal(instagramLoginPageState('https://www.instagram.com/', 'Please wait a few minutes before you try again.'), 'rate-limited');
  assert.equal(instagramLoginPageState('https://www.instagram.com/challenge/', 'Confirm it is you'), 'challenge');
});

test('whole-page copy, foreign documents and verification help never count as a login rejection', () => {
  const home = 'https://www.instagram.com/';
  assert.equal(instagramSessionRoute(home, ''), 'home');
  assert.equal(instagramLoginPageState(home, 'That description is incorrect.'), 'unknown');
  assert.equal(instagramLoginPageState(home, 'Wrong password policy', { loginFeedback: '' }), 'unknown');
  assert.equal(instagramLoginPageState(home + 'myprofile/', 'Wrong password'), 'unknown');
  assert.equal(instagramLoginPageState('https://example.invalid/', 'Incorrect username or password'), 'unknown');
  assert.equal(instagramLoginPageState(home + 'challenge/', 'Check your email. If a password was incorrect, ignore the old message.'), 'email-code');
});

test('only allowlisted login POSTs and structured responses earn fixed diagnostic categories', () => {
  const login = 'https://www.instagram.com/api/v1/web/accounts/login/ajax/';
  assert.equal(instagramLoginRequestEndpoint(login + '?marker=private', 'POST'), 'web-login');
  assert.equal(instagramLoginRequestEndpoint(login, 'GET'), '');
  assert.equal(instagramLoginRequestEndpoint(login + 'other', 'POST'), '');
  assert.equal(instagramLoginRequestEndpoint(login.replace('instagram.com', 'instagram.com.example'), 'POST'), '');
  assert.equal(instagramLoginRequestEndpoint(login.replace('https:', 'http:'), 'POST'), '');
  assert.equal(instagramLoginResponseResult({ authenticated: false, user: true }), 'not-authenticated');
  assert.equal(instagramLoginResponseResult({ authenticated: false, user: false }), 'user-not-found');
  assert.equal(instagramLoginResponseResult({ error_type: 'bad_password', checkpoint_url: '/private-token' }), 'credentials-rejected');
  assert.equal(instagramLoginResponseResult({ error_type: 'sensitive reason' }), 'unknown');
  const now = Date.parse('2026-12-10T10:00:00Z');
  assert.equal(instagramLoginRetryAt('120', now), '2026-12-10T10:02:00.000Z');
  assert.equal(instagramLoginRetryAt('Thu, 10 Dec 2026 10:02:00 GMT', now), '2026-12-10T10:02:00.000Z');
  assert.equal(instagramLoginRetryAt('120 private-data', now), '');
});

test('same-origin POST families label observations without granting login authority', () => {
  const origin = 'https://www.instagram.com';
  for (const [path, family] of [
    ['/accounts/login/?private=1', 'login-form-post'],
    ['/api/v1/web/accounts/login/ajax/', 'web-login'],
    ['/api/v1/bloks/apps/unrecognized-operation/', 'other-bloks'],
    ['/api/graphql', 'graphql'], ['/graphql/query/', 'graphql'], ['/logging/', 'other'],
  ]) assert.equal(instagramSameOriginPostFamily(origin + path, 'POST'), family);
  assert.equal(instagramSameOriginPostFamily(origin + '/accounts/login/', 'GET'), '');
  assert.equal(instagramSameOriginPostFamily('https://instagram.com/accounts/login/', 'POST'), '');
  assert.equal(instagramSameOriginPostFamily('https://www.instagram.com.evil.test/accounts/login/', 'POST'), '');
});
