import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { checkPublicInstagramLoginPage } from './check-instagram-login-page.mjs';

let browser;
before(async () => {
  const channel = process.env.PLAYWRIGHT_CHROMIUM_CHANNEL;
  browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
});
after(async () => { await browser?.close(); });

async function runFixture(initialHtml, initialStatus = 200, initialHeaders = {}) {
  const calls = [];
  const browserType = {
    async launch() {
      const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
      await context.route('**/*', route => {
        const { pathname } = new URL(route.request().url());
        calls.push({ pathname, method: route.request().method() });
        if (pathname === '/accounts/login/') return route.fulfill({
          status: initialStatus, headers: initialHeaders, contentType: 'text/html', body: initialHtml,
        });
        if (pathname === '/private-script.js') return route.fulfill({
          status: 200, contentType: 'text/javascript', body: "throw new Error('private-exception');",
        });
        if (pathname === '/api/graphql') return route.fulfill({
          status: 200, contentType: 'application/json', body: '{"private":"server-body"}',
        });
        return route.abort();
      });
      return { newContext: async () => context, close: async () => context.close() };
    },
  };
  return { report: await checkPublicInstagramLoginPage({ browserType, settleMs: 0 }), calls };
}

test('reads only anonymous native form and request metadata from a public fixture', async () => {
  const { report, calls } = await runFixture(`
    <form method="post" action="/accounts/login/?private-form=private-token"
      onsubmit="fetch('/unwanted-submit',{method:'POST'});event.preventDefault()">
      <input name="username" required aria-label="private-field-label">
      <input name="password" type="password" required>
      <button type="submit">Log in</button>
    </form>
    <div role="dialog">Only required cookies</div>
    <script src="/private-script.js?private-script-query=secret-fragment"></script>
    <script>fetch('/api/graphql?private-graphql=token', {method:'POST', body:'private-query'})</script>
  `);
  assert.equal(report.status, 'observed');
  assert.equal(report.route, 'login');
  assert.equal(report.settled.form, 'html-form');
  assert.equal(report.settled.action, 'named-login-button');
  assert.equal(report.settled.actionFamily, 'login-route');
  assert.equal(report.settled.method, 'post');
  assert.equal(report.settled.username.missing, true);
  assert.equal(report.settled.password.missing, true);
  assert.equal(report.settled.button.associated, true);
  assert.equal(report.settled.cookieDialogVisible, true);
  assert.equal(report.network.scriptRequests, 1);
  assert.equal(report.network.pageErrors, 1);
  assert.equal(report.network.families.graphql.writes, 1);
  assert.deepEqual(calls, [
    { pathname: '/accounts/login/', method: 'GET' },
    { pathname: '/private-script.js', method: 'GET' },
    { pathname: '/api/graphql', method: 'POST' },
  ]);
  assert.doesNotMatch(JSON.stringify(report), /private|Only required|secret-fragment|server-body|exception/);
});

test('exposes an Enter fallback on a role form without invoking it', async () => {
  const { report, calls } = await runFixture(`
    <div role="form">
      <input name="username">
      <input name="password" type="password" onkeydown="fetch('/unwanted-keypress')">
      <button type="button">Continue</button>
    </div>
    <button type="button" aria-label="Log in" onclick="fetch('/unwanted-click')">Private unrelated caption</button>
    <div role="button">Anmelden</div>
  `);
  assert.equal(report.status, 'observed');
  assert.equal(report.settled.form, 'role-form');
  assert.equal(report.settled.action, 'enter-fallback');
  assert.equal(report.settled.nativeSubmitters, 0);
  assert.equal(report.settled.username.associated, false);
  assert.equal(report.settled.password.associated, false);
  assert.equal(report.settled.button, null);
  assert.deepEqual(report.settled.buttonMatches, {
    globalExactName: 2, scopedExactName: 0, globalExactText: 1, scopedExactText: 0,
    outsideNamedTargets: [
      { tag: 'button', type: 'button', associatedWithSelectedForm: false, disabled: false },
      { tag: 'role-only', type: 'role-only', associatedWithSelectedForm: false, disabled: false },
    ],
  });
  assert.doesNotMatch(JSON.stringify(report), /Private unrelated caption/);
  assert.equal(calls.length, 1);
});

test('a provider wait is recorded after the only navigation without inspecting the form', async () => {
  const { report, calls } = await runFixture('private refusal', 429, { 'Retry-After': '120' });
  assert.equal(report.status, 'rate-limited');
  assert.equal(report.httpStatus, 429);
  assert.ok(Date.parse(report.retryAt) > Date.now());
  assert.equal(report.initial, null);
  assert.equal(report.settled, null);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(JSON.stringify(report), /private refusal/);
});
