import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { instagramLoginRequestEndpoint, instagramLoginRetryAt, instagramSessionRoute } from './lib/instagram-login-policy.mjs';

const origin = 'https://www.instagram.com';
const loginUrl = origin + '/accounts/login/?hl=en';
const cap = count => Math.min(count, 1000);

function requestFamily(value, method) {
  const knownLogin = instagramLoginRequestEndpoint(value, method);
  if (knownLogin) return knownLogin;
  try {
    const { hostname, pathname, protocol } = new URL(value);
    if (protocol !== 'https:') return 'other-origin';
    if (/(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/.test(hostname)) return 'platform-assets';
    if (!/^(?:www\.|m\.|i\.)?instagram\.com$/.test(hostname)) return 'other-origin';
    if (/^\/(?:api\/graphql|graphql)(?:\/|$)/.test(pathname)) return 'graphql';
    if (/^\/(?:api\/v1\/)?bloks(?:\/|$)/.test(pathname)) return 'bloks';
    if (/^\/accounts\/login(?:\/|$)/.test(pathname)) return 'login-route';
    if (/^\/api\/v1(?:\/|$)/.test(pathname)) return 'instagram-api';
    return 'instagram-other';
  } catch { return 'other-origin'; }
}

function observePublicPage(page) {
  const requests = new WeakMap();
  const families = {};
  const summary = { pageErrors: 0, consoleErrors: 0, scriptRequests: 0, scriptFailures: 0, families };
  page.on('pageerror', () => { summary.pageErrors = cap(summary.pageErrors + 1); });
  page.on('console', message => {
    if (message.type() === 'error') summary.consoleErrors = cap(summary.consoleErrors + 1);
  });
  page.on('request', request => {
    const method = request.method();
    const family = requestFamily(request.url(), method);
    const row = families[family] ||= { reads: 0, writes: 0, responses: 0, http4xx: 0, http5xx: 0, rateLimited: 0, failed: 0 };
    const field = ['GET', 'HEAD', 'OPTIONS'].includes(method) ? 'reads' : 'writes';
    row[field] = cap(row[field] + 1);
    const script = request.resourceType() === 'script';
    if (script) summary.scriptRequests = cap(summary.scriptRequests + 1);
    requests.set(request, { row, script });
  });
  page.on('response', response => {
    const entry = requests.get(response.request());
    if (!entry) return;
    const { row, script } = entry;
    const status = response.status();
    row.responses = cap(row.responses + 1);
    if (status >= 400 && status < 500) row.http4xx = cap(row.http4xx + 1);
    if (status >= 500) row.http5xx = cap(row.http5xx + 1);
    if (status === 429) row.rateLimited = cap(row.rateLimited + 1);
    if (script && status >= 400) summary.scriptFailures = cap(summary.scriptFailures + 1);
  });
  page.on('requestfailed', request => {
    const entry = requests.get(request);
    if (!entry) return;
    entry.row.failed = cap(entry.row.failed + 1);
    if (entry.script) summary.scriptFailures = cap(summary.scriptFailures + 1);
  });
  return summary;
}

// Match the deployed selector order so the passive snapshot shows its first available target.
async function firstVisible(scope, selectors) {
  for (const selector of selectors) {
    const first = scope.locator(selector).first();
    if (await first.isVisible()) return first;
  }
  return null;
}

async function fieldMetadata(locator) {
  return locator?.evaluate(node => ({
    required: node.required === true, readOnly: node.readOnly === true, disabled: node.matches(':disabled'),
    willValidate: node.willValidate === true, missing: node.validity?.valueMissing === true,
    patternMismatch: node.validity?.patternMismatch === true, typeMismatch: node.validity?.typeMismatch === true,
    tooShort: node.validity?.tooShort === true, tooLong: node.validity?.tooLong === true,
    customError: node.validity?.customError === true, badInput: node.validity?.badInput === true,
    associated: Boolean(node.form) && node.form === node.closest('form'),
  })) ?? null;
}

const loginLabel = /^(Log in|Einloggen|Anmelden)$/i;

async function loginButtonMatches(page, form) {
  const nameMatches = scope => scope.getByRole('button', { name: loginLabel }).filter({ visible: true });
  const textMatches = scope => scope.locator('button, [role="button"]').filter({ hasText: loginLabel, visible: true });
  const globalNames = nameMatches(page);
  const globalExactName = cap(await globalNames.count());
  const scopedExactName = form ? cap(await nameMatches(form).count()) : 0;
  const globalExactText = cap(await textMatches(page).count());
  const scopedExactText = form ? cap(await textMatches(form).count()) : 0;
  const chosenForm = form ? await form.elementHandle() : null;
  let outsideNamedTargets;
  try {
    outsideNamedTargets = await globalNames.evaluateAll((nodes, selectedForm) => {
      return nodes.filter(node => !selectedForm?.contains(node)).slice(0, 6).map(node => ({
        tag: node.tagName === 'BUTTON' ? 'button' : node.tagName === 'INPUT' ? 'input' : 'role-only',
        type: ['submit', 'button', 'reset', 'image'].includes(node.type) ? node.type : 'role-only',
        associatedWithSelectedForm: Boolean(selectedForm) && node.form === selectedForm,
        disabled: node.matches(':disabled') || node.getAttribute('aria-disabled') === 'true',
      }));
    }, chosenForm);
  } finally { await chosenForm?.dispose(); }
  return { globalExactName, scopedExactName, globalExactText, scopedExactText, outsideNamedTargets };
}

export async function inspectPublicLoginForm(page) {
  const basics = await page.evaluate(() => {
    const visible = node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    const dialogs = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')].filter(visible);
    return {
      readyState: ['loading', 'interactive', 'complete'].includes(document.readyState) ? document.readyState : 'unknown',
      cookieDialogVisible: dialogs.some(node => /cookies?|erforderliche/i.test((node.innerText || '').slice(0, 1000))),
      scriptElements: Math.min(document.scripts.length, 1000),
      externalScriptElements: Math.min(document.querySelectorAll('script[src]').length, 1000),
      visiblePasswordFields: Math.min([...document.querySelectorAll('input[type="password"]')].filter(visible).length, 1000),
    };
  });
  const password = await firstVisible(page, ['input[name="password"]', 'input[autocomplete="current-password"]', 'input[type="password"]']);
  const candidateForm = password?.locator('xpath=ancestor::*[self::form or @role="form"][1]');
  const form = candidateForm && await candidateForm.count() === 1 ? candidateForm : null;
  const buttonMatches = await loginButtonMatches(page, form);
  if (!form) return { ...basics, buttonMatches, form: 'none', action: 'no-form', username: null, password: await fieldMetadata(password), button: null };

  const formMetadata = await form.evaluate(node => {
    const native = node.tagName === 'FORM';
    const action = native ? new URL(node.action, document.baseURI) : null;
    return {
      form: native ? 'html-form' : 'role-form',
      actionFamily: !action ? 'none' : action.origin !== 'https://www.instagram.com' ? 'foreign-origin'
        : /^\/accounts\/login(?:\/|$)/.test(action.pathname) ? 'login-route' : 'same-origin-other',
      actionExplicit: native && node.hasAttribute('action'),
      method: native && ['get', 'post', 'dialog'].includes(node.method) ? node.method : 'none',
      noValidate: native && node.noValidate,
      nativeSubmitters: native ? Math.min([...node.elements].filter(control => ['submit', 'image'].includes(control.type)).length, 1000) : 0,
    };
  });
  const username = await firstVisible(form, ['input[name="username"]', 'input[autocomplete="username"]', 'input[aria-label*="Phone"]',
    'input[aria-label*="Telefon"]', 'input[aria-label*="Benutzer"]', 'input[type="text"]']);
  const byName = form.getByRole('button', { name: loginLabel }).first();
  const byType = form.locator('button[type="submit"]').first();
  const named = await byName.isVisible();
  const selected = named ? byName : await byType.isVisible() ? byType : null;
  let button = null;
  if (selected) {
    button = await selected.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      const native = node.tagName === 'BUTTON' || node.tagName === 'INPUT';
      return {
        type: native && ['submit', 'button', 'reset', 'image'].includes(node.type) ? node.type : 'role-only',
        associated: Boolean(node.form) && node.form === node.closest('form'),
        disabled: node.matches(':disabled'), ariaDisabled: node.getAttribute('aria-disabled') === 'true',
        centerHit: !hit ? 'outside' : node.contains(hit) ? 'target' : 'covered',
        overridesAction: node.hasAttribute('formaction'), noValidate: node.formNoValidate === true,
      };
    });
    button.label = named ? 'login' : 'other';
  }
  return { ...basics, ...formMetadata, buttonMatches, action: named ? 'named-login-button' : selected ? 'native-submit-button' : 'enter-fallback',
    username: await fieldMetadata(username), password: await fieldMetadata(password), button };
}

export async function checkPublicInstagramLoginPage({ browserType = chromium, settleMs = 2500 } = {}) {
  const report = { status: 'unavailable', httpStatus: 0, retryAt: '', route: 'other', initial: null, settled: null, network: null };
  let browser;
  try {
    browser = await browserType.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, locale: 'de-AT', timezoneId: 'Europe/Vienna' });
    const page = await context.newPage();
    report.network = observePublicPage(page);
    const response = await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    report.httpStatus = response?.status() || 0;
    report.retryAt = instagramLoginRetryAt(response?.headers()['retry-after']);
    report.route = instagramSessionRoute(page.url(), '');
    if (report.retryAt || report.httpStatus === 429) { report.status = 'rate-limited'; return report; }
    if ([401, 403].includes(report.httpStatus)) { report.status = 'access-refused'; return report; }
    if (new URL(page.url()).origin !== origin || report.httpStatus !== 200 || !['login', 'home', 'consent'].includes(report.route)) {
      report.status = 'unexpected-page';
      return report;
    }
    report.initial = await inspectPublicLoginForm(page).catch(() => null);
    await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
    await page.waitForTimeout(settleMs);
    report.route = instagramSessionRoute(page.url(), '');
    if (new URL(page.url()).origin === origin && ['login', 'home', 'consent'].includes(report.route)) {
      report.settled = await inspectPublicLoginForm(page).catch(() => null);
    }
    report.status = report.settled ? 'observed' : 'unexpected-page';
    return report;
  } catch {
    return report;
  } finally { await browser?.close().catch(() => {}); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const payload = JSON.stringify(await checkPublicInstagramLoginPage(), null, 2) + '\n';
    if (process.argv[2]) await fs.writeFile(process.argv[2], payload);
    else process.stdout.write(payload);
  } catch {
    console.error('Instagram login page diagnostic could not write its metadata.');
    process.exitCode = 1;
  }
}
