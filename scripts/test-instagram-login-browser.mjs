import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createLoginDiagnostics, instagramCookieRefreshWebPause, fillLoginForm, submitLoginForm, waitForLoginAttemptResult, emailCodeChallengeVisible, twoFactorInputVisible, diagnosePage, validateBrowserSession, declineOptionalInstagramCookies } from './refresh-instagram-cookies.mjs';
import { publishScraperSession } from './refresh-instagram-local.mjs';

let browser;
before(async () => {
  const channel = process.env.PLAYWRIGHT_CHROMIUM_CHANNEL;
  browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
});
after(async () => { await browser?.close(); });

async function fixture(t, html) {
  const context = await browser.newContext({ serviceWorkers: 'block', offline: true });
  t.after(() => context.close());
  // Every request is fulfilled locally, including the Instagram-shaped test URL.
  await context.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html', body: html }));
  const page = await context.newPage();
  await page.goto('https://www.instagram.com/');
  return { page, context };
}

const login = `<button type="submit" onclick="window.unrelated=true">Newsletter</button>
<form id="login"><input name="username" autocomplete="username"><input name="password" type="password"><button>Anmelden</button></form>
<div id="result" role="alert"></div><script>window.submits=0; document.querySelector('form').addEventListener('submit', event => {
event.preventDefault(); window.submits++; RESPONSE
});</script>`;

test('fills exact values and makes only one submit on the actual root-page rejection', async t => {
  const { page, context } = await fixture(t, login.replace('RESPONSE', `document.querySelector('#result').textContent='Die eingegebenen Login-Informationen sind nicht korrekt.';`));
  const { passwordInput } = await fillLoginForm(page, 'fixture-user', '  fixture  password  ', { openPage: false });
  assert.equal(await passwordInput.inputValue(), '  fixture  password  ');
  await assert.rejects(submitLoginForm(page, context, passwordInput), e => e.status === 'login-rejected');
  assert.equal(await page.evaluate(() => window.submits), 1);
  assert.equal(await page.evaluate(() => Boolean(window.unrelated)), false);
});

test('root login form without session is not a successful transition and never resubmits', async t => {
  const { page, context } = await fixture(t, login.replace('RESPONSE', ''));
  const { passwordInput } = await fillLoginForm(page, 'fixture-user', 'fixture-password', { openPage: false });
  await assert.rejects(submitLoginForm(page, context, passwordInput, { resultTimeout: 100 }), e => e.status === 'login-unconfirmed');
  assert.equal(await page.evaluate(() => window.submits), 1);
});

test('a title or browser alert unrelated to login does not certify rejection', async t => {
  const { page, context } = await fixture(t, login.replace('RESPONSE', `document.querySelector('#result').textContent='The item is incorrect.';`)
    + '<p>Support example: your password was incorrect.</p>');
  const { passwordInput } = await fillLoginForm(page, 'fixture-user', 'fixture-password', { openPage: false });
  await assert.rejects(submitLoginForm(page, context, passwordInput, { resultTimeout: 200 }), e => e.status === 'login-unconfirmed');
  assert.equal(await page.evaluate(() => window.submits), 1);
});

test('a username field in a different form cannot receive a credential', async t => {
  const { page } = await fixture(t, '<form><input name="username"></form><form><input type="password"><button>Log in</button></form>');
  await assert.rejects(fillLoginForm(page, 'fixture-user', 'fixture-password', { openPage: false }), e => e.status === 'form-mismatch');
  assert.equal(await page.locator('input[name="username"]').inputValue(), '');
  assert.equal(await page.locator('input[type="password"]').inputValue(), '');
});

test('a foreign form action stops credentials before fill or after a rerender before submit', async t => {
  const html = login.replace('RESPONSE', '');
  const foreign = await fixture(t, html.replace('<form id="login">', '<form id="login" action="https://example.invalid/">'));
  await assert.rejects(fillLoginForm(foreign.page, 'fixture-user', 'fixture-password', { openPage: false }), e => e.status === 'form-mismatch');
  assert.equal(await foreign.page.locator('input[type="password"]').inputValue(), '');

  const { page, context } = await fixture(t, html);
  const { passwordInput } = await fillLoginForm(page, 'fixture-user', 'fixture-password', { openPage: false });
  await page.locator('#login button').evaluate(node => node.setAttribute('formaction', 'https://example.invalid/'));
  const diagnostics = createLoginDiagnostics();
  await assert.rejects(submitLoginForm(page, context, passwordInput, { diagnostics }), e => e.status === 'form-mismatch');
  assert.equal(await page.evaluate(() => window.submits), 0);
  assert.equal(diagnostics.submitActionCount, 0);
});

test('a provider refusal on the first login page stops before filling or choosing another URL', async t => {
  const { page } = await fixture(t, login.replace('RESPONSE', ''));
  let pageRequests = 0;
  await page.route('**/accounts/login/**', route => {
    pageRequests++;
    return route.fulfill({ status: 403, body: 'private-provider-body' });
  });
  await assert.rejects(fillLoginForm(page, 'fixture-user', 'fixture-password'), e => {
    assert.equal(e.status, 'login-refused');
    assert.equal(e.details.httpStatus, 403);
    assert.doesNotMatch(e.message, /private-provider-body/);
    return true;
  });
  assert.equal(pageRequests, 1);
});

test('a single ordinary browser submit reports the exact observed HTTP hold without private material', async t => {
  const { page, context } = await fixture(t, login.replace('RESPONSE', `
    fetch('/api/v1/web/accounts/login/ajax/?private-query=redacted-value', {method:'POST', body:'private-request-body'});
  `));
  let requests = 0;
  await page.route('**/api/v1/web/accounts/login/ajax/**', route => {
    requests++;
    return route.fulfill({ status: 429, headers: { 'Retry-After': '120' }, body: 'private-response-body' });
  });
  const { passwordInput } = await fillLoginForm(page, 'fixture-user', 'fixture-password', { openPage: false });
  const diagnostics = createLoginDiagnostics();
  await assert.rejects(submitLoginForm(page, context, passwordInput, { diagnostics }), e => {
    assert.equal(e.status, 'rate-limited');
    assert.equal(e.details.retryAt, diagnostics.responses[0]?.retryAt);
    return true;
  });
  assert.equal(requests, 1);
  assert.equal(diagnostics.submitActionCount, 1);
  assert.equal(diagnostics.observedRequests, 1);
  assert.equal(diagnostics.responses[0].endpoint, 'web-login');
  assert.equal(diagnostics.responses[0].status, 429);
  assert.ok(Date.parse(diagnostics.responses[0].retryAt) > Date.now());
  assert.doesNotMatch(JSON.stringify(diagnostics), /private|redacted-value|fixture-password|fixture-user/);
});

test('an exact native main-frame login document POST retains transport proof and a provider stop', async t => {
  const { page, context } = await fixture(t, `
    <form method="post" action="/accounts/login/?private-action=fixture-token">
      <input name="username" required><input type="password" name="password" required>
      <button type="submit">Log in</button>
    </form>
  `);
  let posts = 0;
  await page.route('**/accounts/login/**', route => {
    assert.equal(route.request().method(), 'POST');
    posts++;
    return route.fulfill({ status: 403, body: 'private-response' });
  });
  const { passwordInput, usernameInput } = await fillLoginForm(page, 'fixture-user', 'fixture-password', { openPage: false });
  const diagnostics = createLoginDiagnostics();
  await assert.rejects(submitLoginForm(page, context, passwordInput, { diagnostics, usernameInput }), { status: 'login-refused' });
  assert.equal(posts, 1);
  assert.equal(diagnostics.submitActionCount, 1);
  assert.equal(diagnostics.actionKind, 'named-login-button');
  assert.equal(diagnostics.chosenButtonDisabled, false);
  assert.equal(diagnostics.submissionFields.username.valid, true);
  assert.equal(diagnostics.submissionFields.password.valid, true);
  assert.equal(diagnostics.observedRequests, 1);
  assert.equal(diagnostics.sameOriginPosts, 1);
  assert.deepEqual(diagnostics.responses, [{ endpoint: 'login-form-post', status: 403, retryAt: '', result: 'unknown' }]);
  assert.deepEqual(diagnostics.postFamilies['login-form-post'].statusCounts, { 403: 1 });
  assert.doesNotMatch(JSON.stringify(diagnostics), /private|fixture-token|fixture-password|fixture-user/);
});

test('scoped role login click records field validity and all same-origin POSTs without grading telemetry as login', async t => {
  const { page, context } = await fixture(t, `
    <form method="post" action="/accounts/login/?private-action=fixture-token" novalidate>
      <input name="username" pattern="[a-z]+" required><input type="password" name="password" required>
      <div role="button" tabindex="0" onclick="
        window.clicks = (window.clicks || 0) + 1;
        for (const url of ['/api/graphql?private-graphql=token','/api/v1/bloks/apps/fixture/','/accounts/login/?private-action=fixture-token','/logging/']) {
          fetch(url,{method:'POST',body:'private-body'}).then(response => response.text()).catch(() => {});
        }
      ">Log in</div>
    </form>
  `);
  let posts = 0;
  await page.route(/\/(?:api\/graphql|api\/v1\/bloks|accounts\/login|logging)/, route => {
    posts++;
    return route.fulfill({ status: 403, headers: { 'Retry-After': '120' }, json: { error_type: 'bad_password', private: 'private-response' } });
  });
  const { passwordInput, usernameInput } = await fillLoginForm(page, 'fixture-user', 'fixture-password', { openPage: false });
  const diagnostics = createLoginDiagnostics();
  await assert.rejects(submitLoginForm(page, context, passwordInput, { diagnostics, usernameInput, resultTimeout: 250 }), { status: 'login-unconfirmed' });
  assert.equal(posts, 4);
  assert.equal(await page.evaluate(() => window.clicks), 1);
  assert.equal(diagnostics.actionKind, 'named-login-button');
  assert.equal(diagnostics.chosenButtonDisabled, false);
  assert.equal(diagnostics.submissionFields.username.patternMismatch, true);
  assert.equal(diagnostics.observedRequests, 0);
  assert.equal(diagnostics.sameOriginPosts, 4);
  assert.deepEqual(diagnostics.responses, []);
  for (const family of ['graphql', 'other-bloks', 'login-form-post', 'other']) {
    assert.deepEqual(diagnostics.postFamilies[family], { requests: 1, responses: 1, failed: 0, statusCounts: { 403: 1 } });
  }
  assert.doesNotMatch(JSON.stringify(diagnostics), /private|fixture-token|fixture-password|fixture-user/);
});

test('a login route document POST in a subframe does not count as a login receipt', async t => {
  const { page, context } = await fixture(t, `
    <iframe name="secondary"></iframe>
    <form method="post" action="/accounts/login/" target="secondary">
      <input name="username"><input type="password" name="password"><button type="submit">Log in</button>
    </form>
  `);
  await page.route('**/accounts/login/**', route => route.fulfill({ status: 403, body: 'private-subframe-body' }));
  const { passwordInput, usernameInput } = await fillLoginForm(page, 'fixture-user', 'fixture-password', { openPage: false });
  const diagnostics = createLoginDiagnostics();
  await assert.rejects(submitLoginForm(page, context, passwordInput, { diagnostics, usernameInput, resultTimeout: 250 }), { status: 'login-unconfirmed' });
  assert.equal(diagnostics.sameOriginPosts, 1);
  assert.equal(diagnostics.observedRequests, 0);
  assert.deepEqual(diagnostics.postFamilies['login-form-post'].statusCounts, { 403: 1 });
});

test('a click failure may already have submitted and must not trigger a fallback submit', async () => {
  let clicks = 0;
  let enters = 0;
  const button = {
    first() { return this; }, isVisible: async () => true, isDisabled: async () => false, evaluate: async () => null,
    click: async () => { clicks++; throw new Error('ambiguous navigation timeout'); },
  };
  const form = { count: async () => 1, getByRole: () => button, locator: () => button, evaluate: async () => '' };
  const passwordInput = { locator: () => form, evaluate: async () => true, press: async () => { enters++; } };
  await assert.rejects(submitLoginForm({}, {}, passwordInput), e => e.status === 'login-unconfirmed');
  assert.equal(clicks, 1);
  assert.equal(enters, 0);
});

test('a verified session cookie completes waiting without another submit', async t => {
  const { page, context } = await fixture(t, login.replace('RESPONSE', ''));
  await context.addCookies([{ name: 'sessionid', value: 'offline-fixture', domain: '.instagram.com', path: '/' }]);
  assert.equal(await waitForLoginAttemptResult(page, context, 100), 'session');
});

test('email one-time-code input is not treated as authenticator 2FA', async t => {
  const { page, context } = await fixture(t, '<p>Sieh in deinen E-Mails nach</p><input autocomplete="one-time-code">');
  assert.equal(await emailCodeChallengeVisible(page), true);
  assert.equal(await twoFactorInputVisible(page), false);
  assert.equal(await waitForLoginAttemptResult(page, context, 100), 'email-code');
});

test('phone-number login fields do not falsely require TOTP', async t => {
  const { page } = await fixture(t, '<p>Bei Instagram anmelden</p><input type="tel"><input type="password">');
  assert.equal(await twoFactorInputVisible(page), false);
});

test('diagnostics exclude email, code and page content', async t => {
  const { page } = await fixture(t, '<title>secret-title</title><p>Check your email: private@example.test, code 123456</p><input autocomplete="one-time-code">');
  const result = await diagnosePage(page);
  assert.match(result, /state=email-code/);
  assert.doesNotMatch(result, /private|123456|secret-title/);
});

test('input changed by a page is rejected before any submit', async t => {
  const { page } = await fixture(t, login.replace('RESPONSE', '') + `<script>document.querySelector('[name=password]').addEventListener('input', e => e.target.value='changed');</script>`);
  await assert.rejects(fillLoginForm(page, 'fixture-user', 'fixture-password', { openPage: false }), e => e.status === 'form-mismatch');
  assert.equal(await page.evaluate(() => window.submits), 0);
});

test('login commits both fields before one click on a form enabled by a change event', async t => {
  const { page, context } = await fixture(t, login.replace('<button>Anmelden', '<button disabled>Anmelden')
    .replace('RESPONSE', '') + `<script>document.querySelector('[name=password]').addEventListener('change', () => {
      document.querySelector('form button').disabled = false;
    });</script>`);
  const { usernameInput, passwordInput } = await fillLoginForm(page, 'fixture-user', 'fixture-password', { openPage: false });
  const diagnostics = createLoginDiagnostics();
  await assert.rejects(submitLoginForm(page, context, passwordInput, { usernameInput, diagnostics, resultTimeout: 80 }),
    { status: 'login-unconfirmed' });
  assert.equal(diagnostics.submitActionCount, 1);
  assert.equal(await page.evaluate(() => window.submits), 1);
});

test('profile response stops before any navigation retry when the provider supplies a wait', async t => {
  const { page } = await fixture(t, '<div></div>');
  let visits = 0;
  await page.route('**/fixture_account/', route => {
    visits++;
    return route.fulfill({ status: 429, headers: { 'Retry-After': '86400' }, body: 'private' });
  });
  const before = Date.now();
  await assert.rejects(validateBrowserSession(page, { username: 'fixture_account' }),
    e => e.status === 'rate-limited' && Date.parse(e.details.retryAt) >= before + 86400000);
  assert.equal(visits, 1);
});

test('manual session requires own-profile controls, matching location and cookie owner', async t => {
  const { page, context } = await fixture(t, '<a href="/accounts/edit/">Profil bearbeiten</a>');
  await context.addCookies([{ name: 'sessionid', value: 'fixture-session', domain: '.instagram.com', path: '/' }, { name: 'ds_user_id', value: 'fixture-owner', domain: '.instagram.com', path: '/' }]);
  await assert.rejects(validateBrowserSession(page, { username: 'dermarollerdesign', expectedUserId: 'different-owner', timeout: 100 }), e => e.status === 'wrong-account');
  const result = await validateBrowserSession(page, { username: 'dermarollerdesign', expectedUserId: 'fixture-owner' });
  assert.equal(result.ok, true);
  assert.equal(result.method, 'own-profile-ui');
  assert.equal(Object.hasOwn(result, 'userId'), false);
  assert.equal(Object.hasOwn(result, 'bodySample'), false);
});

test('other accounts, public login walls and profile errors cannot validate a session', async t => {
  const { page, context } = await fixture(t, '<button>Follow</button>');
  await context.addCookies([{ name: 'sessionid', value: 'fixture-session', domain: '.instagram.com', path: '/' }, { name: 'ds_user_id', value: 'fixture-owner', domain: '.instagram.com', path: '/' }]);
  await assert.rejects(validateBrowserSession(page, { username: 'dermarollerdesign', timeout: 100 }), e => e.status === 'wrong-account');
  await page.route('**/dermarollerdesign/', route => route.fulfill({ status: 429, body: 'Too many requests' }));
  await assert.rejects(validateBrowserSession(page, { username: 'dermarollerdesign', timeout: 100 }), e => e.status === 'rate-limited');
});

test('own-profile challenge diagnostics contain only a fixed state, not the page content', async t => {
  const { page } = await fixture(t, '<p>Check your email private@example.test for code 123456</p>');
  await assert.rejects(validateBrowserSession(page, { username: 'fixture_account', timeout: 100 }), e => {
    assert.equal(e.status, 'blocked');
    assert.deepEqual(e.details, { pageState: 'email-code' });
    assert.doesNotMatch(e.message + JSON.stringify(e.details), /private|123456/);
    return true;
  });
});

test('unconfirmed own-profile exposes only anonymous UI and cookie-presence signals', async t => {
  const { page, context } = await fixture(t, '<p>private@example.test</p><a href="/accounts/edit/">Localized own-profile control</a>');
  await context.addCookies([{ name: 'sessionid', value: 'fixture-session', domain: '.instagram.com', path: '/' }, { name: 'ds_user_id', value: 'private-owner', domain: '.instagram.com', path: '/' }]);
  await assert.rejects(validateBrowserSession(page, { username: 'fixture_account', timeout: 100 }), e => {
    assert.equal(e.status, 'wrong-account');
    assert.deepEqual(e.details.ownProfileSignals, {
      httpStatus: 200, location: 'own-profile', route: 'own-profile', optionalCookiesDeclined: false, sessionCookiePresent: true, ownerCookiePresent: true,
      ownerCookieMatchesExpected: null, editControlVisible: false, documentState: 'complete', bodyHasText: true,
      cookieTextVisible: false, paidPlanChoiceVisible: false, advertisingChoiceVisible: false, legalTermsVisible: false,
      passwordInputVisible: false, editProfileHrefVisible: true, genericErrorVisible: false, cookieDialogVisible: false,
      saveLoginPromptVisible: false, notNowVisible: false, loginLinkVisible: false, ownProfileNavigationVisible: false,
    });
    assert.doesNotMatch(JSON.stringify(e.details), /private|fixture_account|Localized|fixture-session/);
    return true;
  });
});

test('normal optional-cookie rejection is clicked once and still requires the exact own profile', async t => {
  const context = await browser.newContext({ serviceWorkers: 'block', offline: true });
  t.after(() => context.close());
  await context.addCookies([{ name: 'sessionid', value: 'fixture-session', domain: '.instagram.com', path: '/' }, { name: 'ds_user_id', value: 'fixture-owner', domain: '.instagram.com', path: '/' }]);
  let choices = 0, profileRequests = 0;
  await context.route('**/*', route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/fixture-choice') { choices++; return route.fulfill({ body: 'ok' }); }
    if (pathname === '/fixture_account/') {
      profileRequests++;
      if (!choices) return route.fulfill({ contentType: 'text/html', body: '<script>history.replaceState(null,"","/consent/")</script><p>Cookies</p><button onclick="fetch(\'/fixture-choice\')">Decline optional cookies</button><button onclick="window.unwanted=true">Allow all cookies</button>' });
      return route.fulfill({ contentType: 'text/html', body: '<a href="/accounts/edit/">Profil bearbeiten</a>' });
    }
    return route.fulfill({ contentType: 'text/html', body: '<p>Cookies</p><button onclick="fetch(\'/fixture-choice\')">Decline optional cookies</button><button onclick="window.unwanted=true">Allow all cookies</button>' });
  });
  const page = await context.newPage();
  const result = await validateBrowserSession(page, { username: 'fixture_account', expectedUserId: 'fixture-owner' });
  assert.equal(result.ok, true);
  assert.equal(result.sessionUiAction, 'declined-optional-cookies');
  assert.equal(choices, 1);
  assert.equal(profileRequests, 2, 'one initial navigation and one exact profile verification');
  assert.equal(await page.evaluate(() => Boolean(window.unwanted)), false);
});

test('paid, ad-profile, legal, generic and hidden consent choices are never clicked', async t => {
  const { page } = await fixture(t, '<p>Consent settings</p>' +
    ['Subscribe', 'Use without ads', 'Use for free with ads', 'I agree', 'Continue', 'Allow all cookies', 'Jetzt nicht']
      .map(label => `<button onclick="window.unwanted=true">${label}</button>`).join('') +
    '<button hidden onclick="window.unwanted=true">Decline optional cookies</button>');
  await page.goto('https://www.instagram.com/consent/');
  assert.equal(await declineOptionalInstagramCookies(page), false);
  assert.equal(await page.evaluate(() => Boolean(window.unwanted)), false);
});

test('a challenge or foreign origin cannot borrow the optional-cookie button', async t => {
  const { page } = await fixture(t, '<p>Confirm it is you</p><button onclick="window.unwanted=true">Decline optional cookies</button>');
  for (const target of ['https://www.instagram.com/consent/', 'https://www.instagram.com/challenge/', 'https://instagram.com.example/consent/']) {
    await page.goto(target);
    assert.equal(await declineOptionalInstagramCookies(page), false);
    assert.equal(await page.evaluate(() => Boolean(window.unwanted)), false);
  }
});

test('an ambiguous optional-cookie click is never repeated', async () => {
  let clicks = 0;
  const button = { first() { return this; }, isVisible: async () => true, click: async () => { clicks++; throw new Error('private provider failure'); } };
  const page = { url: () => 'https://www.instagram.com/consent/', locator: () => ({ innerText: async () => 'Cookies' }), getByRole: () => button };
  await assert.rejects(declineOptionalInstagramCookies(page), e => e.status === 'cookie-choice-unconfirmed' && !e.message.includes('private'));
  assert.equal(clicks, 1);
});

test('cookie UI hydration is bounded and a newly appearing challenge still stops the click', async t => {
  const { page } = await fixture(t, '<div id="choice"></div><script>setTimeout(() => document.querySelector("#choice").innerHTML = \'<button onclick="window.chosen=true">Optionale Cookies ablehnen</button>\', 50)</script>');
  await page.goto('https://www.instagram.com/consent/');
  assert.equal(await declineOptionalInstagramCookies(page), true);
  assert.equal(await page.evaluate(() => window.chosen), true);
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body:
    '<div id="choice"></div><script>setTimeout(() => { history.replaceState(null,"","/challenge/"); document.querySelector("#choice").innerHTML = \'<button onclick="window.chosen=true">Decline optional cookies</button>\'; }, 50)</script>' }));
  await page.goto('https://www.instagram.com/consent/');
  assert.equal(await declineOptionalInstagramCookies(page), false);
  assert.equal(await page.evaluate(() => Boolean(window.chosen)), false);
});

test('local secret transfer is restricted to the two scraper secrets using stdin', () => {
  const calls = [];
  publishScraperSession({ cookieString: 'fixture-cookies', sessionId: 'fixture-session' }, (command, args, options) => {
    calls.push({ command, args, input: options.input });
    assert.equal(args.includes(options.input), false);
    return { status: 0 };
  });
  assert.deepEqual(calls.map(call => call.args[2]), ['INSTAGRAM_COOKIES', 'INSTAGRAM_SESSIONID']);
  assert.equal(calls.every(call => call.args.at(-1) === 'ataalla24-ux/deal-finder'), true);
  assert.throws(() => publishScraperSession({ cookieString: 'fixture' }, () => assert.fail('No partial update')), /unvollständig/);
  assert.throws(() => publishScraperSession({ cookieString: 'fixture', sessionId: 'fixture' }, () => ({ status: 1, stderr: 'sensitive-error' })), e => !e.message.includes('sensitive-error'));
});

function writeWebReports(t, { previous = {}, related = {}, health = {} } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'instagram-web-hold-offline-'));
  t.after(() => fs.rmSync(temp, { force: true, recursive: true }));
  const docs = path.join(temp, 'docs');
  fs.mkdirSync(docs);
  for (const [filename, value] of [
    ['instagram-ai-report.json', previous],
    ['instagram-discovery-report.json', related],
    ['instagram-auth-health.json', health],
  ]) fs.writeFileSync(path.join(docs, filename), JSON.stringify(value));
  return { temp, docs };
}

test('cookie refresh reuses the longest shared website hold and ignores a profiles-only pause', t => {
  const now = new Date('2026-12-10T12:00:00Z');
  const retryAt = '2026-12-12T09:25:16.272Z';
  const { docs } = writeWebReports(t, {
    previous: { webAccess: { all: { nextRetryAt: retryAt, reason: 'http-429' } } },
    related: { webAccess: { profiles: { nextRetryAt: '2026-12-15T00:00:00.000Z', reason: 'profile-unavailable' } } },
    health: { status: 'rate-limited', nextRetryAt: '2026-12-11T00:00:00.000Z' },
  });
  assert.deepEqual(instagramCookieRefreshWebPause({ reportDir: docs, now, requireReports: true }), {
    nextRetryAt: retryAt, reason: 'http-429', lastAttemptAt: '', consecutiveFailures: 1,
  });
  assert.equal(instagramCookieRefreshWebPause({ reportDir: docs, now: new Date(retryAt), requireReports: true }), null);
  fs.rmSync(path.join(docs, 'instagram-auth-health.json'));
  assert.throws(() => instagramCookieRefreshWebPause({ reportDir: docs, now, requireReports: true }),
    { status: 'web-access-state-unavailable' });
});

test('cloud cookie refresh checks shared holds before credentials or browser use and refuses stale branch defaults', t => {
  const retryAt = new Date(Date.now() + 86_400_000).toISOString();
  const { temp, docs } = writeWebReports(t, {
    previous: { webAccess: { all: { nextRetryAt: retryAt, reason: 'http-429' } } },
  });
  const resultPath = path.join(temp, 'report.json');
  const githubOutput = path.join(temp, 'step-output.txt');
  const entry = fileURLToPath(new URL('./refresh-instagram-cookies.mjs', import.meta.url));
  const run = (ref, extra = {}) => {
    fs.writeFileSync(githubOutput, '');
    const result = spawnSync(process.execPath, [entry], {
      cwd: temp, encoding: 'utf8',
      env: {
        GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: ref,
        GITHUB_OUTPUT: githubOutput, INSTAGRAM_COOKIE_REFRESH_REPORT_PATH: resultPath,
        PLAYWRIGHT_BROWSERS_PATH: path.join(temp, 'unavailable-browser'), ...extra,
      },
    });
    const report = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    assert.equal(report.ok, false);
    assert.equal(report.loginAttempted, false);
    assert.equal(report.loginDiagnostics.stage, 'configuration');
    assert.equal(report.loginDiagnostics.submitActionCount, 0);
    assert.equal(report.loginDiagnostics.observedRequests, 0);
    assert.match(fs.readFileSync(githubOutput, 'utf8'), /^ok=false$/m);
    assert.doesNotMatch(fs.readFileSync(githubOutput, 'utf8'), /cookies_path|sessionid_path/);
    return { exit: result.status, report };
  };
  const branch = 'refs/heads/codex/fresh-reports-required';
  const unpinned = run(branch);
  assert.equal(unpinned.exit, 1);
  assert.equal(unpinned.report.status, 'web-access-state-unavailable');
  for (const attempt of [run('refs/heads/main'), run(branch, { INSTAGRAM_WEB_ACCESS_REPORT_DIR: docs })]) {
    assert.equal(attempt.exit, 0);
    assert.equal(attempt.report.status, 'web-access-cooldown');
    assert.equal(attempt.report.retryAt, retryAt);
    assert.equal(attempt.report.webAccessReason, 'http-429');
  }
});
