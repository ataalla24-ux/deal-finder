import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { createInstagramWebAccess } from '../scraper/instagram-web-access-policy.js';
import { fetchInstagramCodeFromGmail, gmailInstagramCodeConfigured } from './lib/gmail-instagram-code.mjs';
import {
  instagramLoginCredentials, instagramLoginPageState, instagramLoginRequestEndpoint,
  instagramLoginResponseResult, instagramLoginRetryAt, instagramSameOriginPostFamily, instagramSessionRoute, workflowMaskValue,
} from './lib/instagram-login-policy.mjs';

const ROOT = process.cwd();
const ENV_PATH = path.join(ROOT, '.env');
const INSTAGRAM_HOME = 'https://www.instagram.com/';
const INSTAGRAM_LOGIN = 'https://www.instagram.com/accounts/login/';
const COOKIE_ORDER = [
  'sessionid',
  'csrftoken',
  'ds_user_id',
  'ig_did',
  'mid',
  'rur',
  'datr',
  'wd',
  'ps_l',
  'ps_n',
];
const USERNAME_SELECTORS = [
  'input[name="username"]',
  'input[autocomplete="username"]',
  'input[aria-label*="Phone"]',
  'input[aria-label*="Telefon"]',
  'input[aria-label*="Benutzer"]',
  'input[type="text"]',
];
const PASSWORD_SELECTORS = [
  'input[name="password"]',
  'input[autocomplete="current-password"]',
  'input[type="password"]',
];
const INSTAGRAM_PROMPT_BUTTONS = [
  'Nur erforderliche Cookies erlauben',
  'Allow essential cookies',
  'Ablehnen',
  'Decline optional cookies',
  'Jetzt nicht',
  'Nicht jetzt',
  'Not now',
  'Später',
  'Skip',
];

class InstagramRefreshError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.name = 'InstagramRefreshError';
    this.status = status;
    this.details = details;
  }
}

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function loadEnv() {
  if (!fs.existsSync(ENV_PATH)) return {};
  const out = {};
  const lines = fs.readFileSync(ENV_PATH, 'utf-8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

const env = { ...loadEnv(), ...process.env };

function mask(value) {
  const text = String(value || '');
  if (text && process.env.GITHUB_ACTIONS) {
    console.log(`::add-mask::${workflowMaskValue(text)}`);
  }
}

function base32ToBuffer(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const normalized = cleanText(secret).replace(/=+$/g, '').replace(/\s+/g, '').toUpperCase();
  let bits = '';
  for (const char of normalized) {
    const value = alphabet.indexOf(char);
    if (value < 0) continue;
    bits += value.toString(2).padStart(5, '0');
  }

  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

function generateTotp(secret, now = Date.now()) {
  const key = base32ToBuffer(secret);
  if (key.length === 0) throw new Error('INSTAGRAM_TOTP_SECRET ist kein gültiger Base32-Secret');

  const counter = Math.floor(now / 1000 / 30);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuffer.writeUInt32BE(counter >>> 0, 4);

  const hmac = crypto.createHmac('sha1', key).update(counterBuffer).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = ((hmac[offset] & 0x7f) << 24)
    | ((hmac[offset + 1] & 0xff) << 16)
    | ((hmac[offset + 2] & 0xff) << 8)
    | (hmac[offset + 3] & 0xff);
  return String(binary % 1000000).padStart(6, '0');
}

async function clickButtonByText(page, labels, timeout = 700) {
  for (const label of labels) {
    try {
      const locator = page.getByRole('button', { name: label, exact: true }).first();
      if (await locator.isVisible({ timeout })) {
        await locator.click({ timeout: 1500 });
        await page.waitForTimeout(350);
        return true;
      }
    } catch {
      // Try next label.
    }
  }
  return false;
}

async function dismissInstagramPrompts(page) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const clicked = await clickButtonByText(page, INSTAGRAM_PROMPT_BUTTONS);
    if (!clicked) break;
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(700);
  }
  try {
    await page.keyboard.press('Escape');
  } catch {
    // Ignore.
  }
}

async function firstVisibleLocator(page, selectors, timeout = 15000, scope = page) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const selector of selectors) {
      try {
        const locator = scope.locator(selector).first();
        if (await locator.isVisible({ timeout: 400 })) return locator;
      } catch {
        // Try next selector.
      }
    }
    await page.waitForTimeout(500);
  }
  return null;
}

function containingLoginForm(passwordInput) {
  return passwordInput.locator('xpath=ancestor::*[self::form or @role="form"][1]');
}

async function verifyLoginControl(control) {
  const valid = await control.evaluate(node => {
    const form = node.closest('form, [role="form"]');
    if (!form) return false;
    if (form.tagName !== 'FORM') return !node.form;
    const sameOrigin = value => new URL(value, document.baseURI).origin === 'https://www.instagram.com';
    return node.form === form && sameOrigin(form.action)
      && [...form.elements].every(el => !el.hasAttribute('formaction') || sameOrigin(el.getAttribute('formaction')));
  }).catch(() => false);
  if (!valid) throw new InstagramRefreshError('form-mismatch', 'Instagram-Anmeldeformular nicht eindeutig demselben Ursprung zugeordnet.');
}

async function pageLoginState(page) {
  const body = await page.locator('body').innerText({ timeout: 1500 }).catch(() => '');
  const url = page.url();
  const route = instagramSessionRoute(url, '');
  const loginFeedback = ['home', 'login'].includes(route) && typeof page.evaluate === 'function'
    ? await page.evaluate(() => {
      const selector = '[role="alert"], [aria-live="assertive"], #slfErrorAlert, [data-testid="login-error-message"]';
      const visible = node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      const messages = [...document.querySelectorAll(selector)].filter(visible);
      for (const password of document.querySelectorAll('input[type="password"]')) {
        const form = password.closest('form, [role="form"]');
        if (form && visible(password) && visible(form)) messages.push(form);
      }
      return messages.map(node => (node.innerText || '').slice(0, 1000)).slice(0, 12).join(' ');
    }).catch(() => '') : '';
  return instagramLoginPageState(url, body, { loginFeedback });
}

export async function diagnosePage(page) {
  // Do not persist page text: challenge pages can contain email addresses and codes.
  return `state=${await pageLoginState(page)}; loginForm=${await loginFormVisible(page)}`;
}

function assertLoginOrigin(page) {
  if (new URL(page.url()).origin !== 'https://www.instagram.com') {
    throw new InstagramRefreshError('login-page-unavailable', 'Instagram-Anmeldeseite hat einen unerwarteten Ursprung.');
  }
}

async function openLoginPage(page) {
  const urls = [
    `${INSTAGRAM_LOGIN}?hl=en`,
    `${INSTAGRAM_LOGIN}?next=%2F&hl=en`,
    INSTAGRAM_HOME,
  ];

  for (const url of urls) {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    assertLoginOrigin(page);
    const httpStatus = response?.status() || 0;
    const retryAt = instagramLoginRetryAt(response?.headers()['retry-after']);
    if (retryAt || httpStatus === 429) throw new InstagramRefreshError('rate-limited', 'Instagram hat den Login gedrosselt; kein weiterer Versuch.', { httpStatus, ...(retryAt ? { retryAt } : {}) });
    if (httpStatus === 401 || httpStatus === 403) throw new InstagramRefreshError('login-refused', 'Instagram hat die Anmeldeseite abgewiesen.', { httpStatus });
    if (httpStatus < 200 || httpStatus >= 400) throw new InstagramRefreshError('login-page-unavailable', 'Instagram-Anmeldeseite konnte nicht geladen werden.', { httpStatus });
    await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
    await page.waitForTimeout(2500);
    assertLoginOrigin(page);
    const blocked = await detectBlockingState(page);
    if (blocked) throw blocked;
    await dismissInstagramPrompts(page);
    if (await firstVisibleLocator(page, PASSWORD_SELECTORS, 2500)) return;
    await clickButtonByText(page, ['Log in', 'Einloggen', 'Anmelden'], 900);
    if (await firstVisibleLocator(page, PASSWORD_SELECTORS, 2500)) return;
  }

}

export async function fillLoginForm(page, username, password, { openPage = true } = {}) {
  if (openPage) await openLoginPage(page);
  assertLoginOrigin(page);

  const passwordInput = await firstVisibleLocator(page, PASSWORD_SELECTORS, 20000);
  if (!passwordInput) {
    throw new InstagramRefreshError('form-unavailable', `Instagram Login-Formular nicht gefunden: ${await diagnosePage(page)}`);
  }
  const form = containingLoginForm(passwordInput);
  const scopeCount = await form.count();
  const usernameInput = scopeCount === 1 ? await firstVisibleLocator(page, USERNAME_SELECTORS, 2000, form) : null;
  if (!usernameInput) {
    throw new InstagramRefreshError('form-mismatch', 'Kein gemeinsames Instagram-Loginformular für beide Eingabefelder; kein Login gesendet.');
  }

  await verifyLoginControl(usernameInput);
  await verifyLoginControl(passwordInput);
  try {
    await usernameInput.fill(username, { timeout: 10000 });
    await passwordInput.fill(password, { timeout: 10000 });
    // Controlled forms may only commit the last field on change/blur.
    // Let that happen before checking the values and the submit control.
    await passwordInput.blur({ timeout: 3000 });
    assertLoginOrigin(page);
    if (await usernameInput.inputValue() !== username || await passwordInput.inputValue() !== password) {
      throw new Error('input mismatch');
    }
  } catch {
    throw new InstagramRefreshError('form-mismatch', 'Instagram-Eingabefelder stimmen nicht mit den konfigurierten Werten überein; kein Login gesendet.');
  }
  console.log('Instagram login fields verified: username=true; password=true');
  return { usernameInput, passwordInput };
}

async function loginFormVisible(page) {
  return Boolean(await firstVisibleLocator(page, PASSWORD_SELECTORS, 900));
}

export function createLoginDiagnostics() {
  return {
    stage: 'configuration', formFilled: false, submitActionCount: 0, observedRequests: 0, responses: [],
    actionKind: '', chosenButtonDisabled: null, submissionFields: { username: null, password: null },
    sameOriginPosts: 0, postFamilies: {},
    beforeRoute: '', afterRoute: '', pageState: '', sessionCookiePresent: false, ownerCookiePresent: false,
  };
}

function isNativeLoginNavigation(page, request, exactAction) {
  try {
    return Boolean(exactAction) && request.url() === exactAction && request.isNavigationRequest()
      && request.resourceType() === 'document' && request.frame() === page.mainFrame();
  } catch { return false; }
}

function observeLoginResponses(page, diagnostics, exactAction) {
  if (typeof page.on !== 'function') return { stop() {}, async finish() {} };
  const pending = [];
  const requests = new WeakMap();
  const onRequest = request => {
    const url = request.url(), method = request.method();
    const family = instagramSameOriginPostFamily(url, method);
    const endpoint = instagramLoginRequestEndpoint(url, method)
      || (family === 'login-form-post' && isNativeLoginNavigation(page, request, exactAction) ? family : '');
    const observeEndpoint = endpoint && diagnostics.observedRequests < 100;
    let aggregate;
    if (family && diagnostics.sameOriginPosts < 1000) {
      diagnostics.sameOriginPosts++;
      aggregate = diagnostics.postFamilies[family] ||= { requests: 0, responses: 0, failed: 0, statusCounts: {} };
      aggregate.requests++;
    }
    if (observeEndpoint) diagnostics.observedRequests++;
    if (aggregate || observeEndpoint) requests.set(request, { endpoint: observeEndpoint ? endpoint : '', aggregate });
  };
  const onResponse = response => {
    const recorded = requests.get(response.request());
    if (!recorded) return;
    const { endpoint, aggregate } = recorded;
    const status = response.status();
    if (aggregate) {
      aggregate.responses++;
      if (Number.isInteger(status) && status >= 100 && status <= 599) {
        aggregate.statusCounts[status] = (aggregate.statusCounts[status] || 0) + 1;
      }
    }
    if (!endpoint || diagnostics.responses.length >= 8) return;
    const headers = response.headers();
    const entry = { endpoint, status, retryAt: instagramLoginRetryAt(headers['retry-after']), result: 'unknown' };
    diagnostics.responses.push(entry);
    const length = Number(headers['content-length']);
    if (/^application\/json(?:;|$)/i.test(headers['content-type'] || '') && length > 0 && length <= 32_768) {
      // Inspect a response already received by the browser. Never keep its body.
      pending.push(response.body().then(body => {
        if (body.length <= 32_768) entry.result = instagramLoginResponseResult(JSON.parse(body.toString('utf8')));
      }).catch(() => {}));
    }
  };
  const onFailed = request => {
    const aggregate = requests.get(request)?.aggregate;
    if (aggregate) aggregate.failed++;
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfailed', onFailed);
  return {
    stop() {
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfailed', onFailed);
    },
    async finish() {
      if (!pending.length) return;
      let timer;
      try {
        await Promise.race([Promise.all(pending), new Promise(resolve => { timer = setTimeout(resolve, 350); })]);
      } finally { clearTimeout(timer); }
    },
  };
}

async function submissionValidity(input) {
  return input?.evaluate(node => {
    const validity = node.validity;
    if (!validity) return null;
    return {
      willValidate: node.willValidate === true, valid: validity.valid, missing: validity.valueMissing,
      typeMismatch: validity.typeMismatch, patternMismatch: validity.patternMismatch, badInput: validity.badInput,
      customError: validity.customError,
    };
  }).catch(() => null) ?? null;
}

async function nativeLoginAction(form, button) {
  const buttonTarget = await button?.evaluate(node => {
    if (!node.form || !['submit', 'image'].includes(node.type)) return null;
    if (!node.hasAttribute('formaction') && !node.hasAttribute('formmethod')) return null;
    const method = node.hasAttribute('formmethod') ? node.formMethod : node.form.method;
    return method === 'post' ? (node.hasAttribute('formaction') ? node.formAction : node.form.action) : '';
  }).catch(() => null);
  const target = buttonTarget ?? await form.evaluate(node => node.tagName === 'FORM' && node.method === 'post' ? node.action : '').catch(() => '');
  if (instagramSameOriginPostFamily(target, 'POST') !== 'login-form-post') return '';
  const url = new URL(target);
  url.hash = '';
  return url.href;
}

function loginTransportStop(diagnostics) {
  const rows = diagnostics?.responses || [];
  const retryAt = rows.map(row => row.retryAt).filter(Boolean).sort().at(-1);
  if (retryAt || rows.some(row => row.status === 429 || row.result === 'rate-limited')) {
    return new InstagramRefreshError('rate-limited', 'Instagram hat den Login gedrosselt; kein weiterer Versuch.', retryAt ? { retryAt } : {});
  }
  if (rows.some(row => row.status === 401 || row.status === 403)) {
    return new InstagramRefreshError('login-refused', 'Instagram hat die Anmeldeanfrage abgewiesen; kein weiterer Versuch.');
  }
  if (rows.some(row => row.result === 'credentials-rejected')) {
    return new InstagramRefreshError('login-rejected', 'Instagram meldet eine abgewiesene Anmeldung; kein weiterer Versuch.');
  }
  return null;
}

export async function waitForLoginAttemptResult(page, context, timeout = 15000, diagnostics) {
  const deadline = Date.now() + timeout;
  do {
    const cookies = await collectInstagramCookies(context);
    const session = cookies.some(cookie => cookie.name === 'sessionid');
    if (diagnostics) {
      diagnostics.sessionCookiePresent = session;
      diagnostics.ownerCookiePresent = cookies.some(cookie => cookie.name === 'ds_user_id');
      diagnostics.afterRoute = instagramSessionRoute(page.url(), '');
    }
    const transportStop = loginTransportStop(diagnostics);
    if (transportStop) throw transportStop;
    if (session) return 'session';

    const state = await pageLoginState(page);
    if (diagnostics) diagnostics.pageState = state;
    if (state === 'email-code') return state;
    if (state === 'two-factor' && await twoFactorInput(page).isVisible().catch(() => false)) return state;
    const blocked = blockingErrorForState(state);
    if (blocked) throw blocked;
    if (Date.now() >= deadline) break;
    await page.waitForTimeout(Math.min(700, deadline - Date.now()));
  } while (Date.now() < deadline);
  throw new InstagramRefreshError('login-unconfirmed', `Instagram hat den einmaligen Login noch nicht bestätigt (${await diagnosePage(page)}). Kein automatischer Neuversuch.`);
}

export async function submitLoginForm(page, context, passwordInput, {
  resultTimeout = 15000, diagnostics = createLoginDiagnostics(), usernameInput,
} = {}) {
  if (typeof page.url === 'function') assertLoginOrigin(page);
  const form = containingLoginForm(passwordInput);
  if (await form.count() !== 1 || diagnostics.submitActionCount !== 0) {
    throw new InstagramRefreshError('form-mismatch', 'Kein eindeutiges Anmeldeformular für den einmaligen Login.');
  }
  const loginButton = form.getByRole('button', { name: /^(Log in|Einloggen|Anmelden)$/i }).first();
  const submitButton = form.locator('button[type="submit"]').first();
  const named = await loginButton.isVisible();
  const button = named ? loginButton : await submitButton.isVisible() ? submitButton : null;
  await verifyLoginControl(passwordInput);
  diagnostics.actionKind = named ? 'named-login-button' : button ? 'native-submit-button' : 'enter-fallback';
  diagnostics.chosenButtonDisabled = button ? await button.isDisabled().catch(() => null) : null;
  diagnostics.submissionFields = {
    username: await submissionValidity(usernameInput),
    password: await submissionValidity(passwordInput),
  };
  const exactAction = await nativeLoginAction(form, button);
  diagnostics.stage = 'submit';
  if (typeof page.url === 'function') diagnostics.beforeRoute = instagramSessionRoute(page.url(), '');
  const observer = observeLoginResponses(page, diagnostics, exactAction);
  try {
    if (diagnostics.chosenButtonDisabled) {
      // Wait for the ordinary enabled state. Never click a disabled control
      // or switch to another submission path after an ambiguous click.
      try { await button.click({ trial: true, timeout: 5000 }); }
      catch {
        throw new InstagramRefreshError('form-unavailable', 'Instagram hat die Anmeldeschaltfläche nicht freigegeben. Keine Anmeldung gesendet.');
      }
      assertLoginOrigin(page);
      await verifyLoginControl(passwordInput);
    }
    diagnostics.submitActionCount = 1;
    try {
      if (button) await button.click({ timeout: 5000 });
      else await passwordInput.press('Enter', { timeout: 5000 });
    } catch {
      const blocked = loginTransportStop(diagnostics);
      if (blocked) throw blocked;
      throw new InstagramRefreshError('login-unconfirmed', 'Instagram-Login konnte nicht eindeutig bestätigt werden; kein weiterer Submit.');
    }
    console.log('Instagram login submit: one attempt');
    diagnostics.stage = 'login-result';
    const result = await waitForLoginAttemptResult(page, context, resultTimeout, diagnostics);
    await observer.finish();
    const blocked = loginTransportStop(diagnostics);
    if (blocked) throw blocked;
    return result;
  } catch (error) {
    await observer.finish();
    throw loginTransportStop(diagnostics) || error;
  } finally { observer.stop(); }
}

async function handleTwoFactor(page) {
  const totpSecret = cleanText(env.INSTAGRAM_TOTP_SECRET);
  const codeInput = twoFactorInput(page);
  const visible = await twoFactorInputVisible(page);

  if (!visible) return false;
  if (!totpSecret) {
    throw new InstagramRefreshError('blocked', 'Instagram fragt 2FA ab, aber INSTAGRAM_TOTP_SECRET fehlt');
  }

  const code = generateTotp(totpSecret);
  mask(code);
  await codeInput.fill(code);
  await Promise.all([
    page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {}),
    clickButtonByText(page, ['Confirm', 'Bestätigen', 'Weiter', 'Next'], 1500),
  ]);
  await page.waitForTimeout(3500);
  return true;
}

async function handleEmailCodeChallenge(page) {
  if (!await emailCodeChallengeVisible(page)) return false;

  let code = cleanText(env.INSTAGRAM_EMAIL_CODE);
  if (!code && gmailInstagramCodeConfigured(env)) {
    console.log('Instagram email challenge: fetching code via Gmail API');
    code = await fetchInstagramCodeFromGmail({ env, sinceMs: Date.now() - 15000 });
  }

  if (!code) {
    throw new InstagramRefreshError('blocked', 'Instagram verlangt einen E-Mail-Bestätigungscode. Konfiguriere die Gmail API Secrets oder das Repository Secret INSTAGRAM_EMAIL_CODE.');
  }

  mask(code);
  const input = page.locator('input[autocomplete="one-time-code"], input[inputmode="numeric"], input[type="tel"], input[type="text"]').first();
  await input.fill(code, { timeout: 10000 });
  await Promise.all([
    page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {}),
    clickButtonByText(page, ['Weiter', 'Continue', 'Confirm', 'Bestätigen', 'Submit'], 2500),
  ]);
  await page.waitForTimeout(3500);
  return true;
}

function twoFactorInput(page) {
  return page.locator('input[name="verificationCode"], input[autocomplete="one-time-code"], input[type="tel"]').first();
}

export async function twoFactorInputVisible(page) {
  if (await pageLoginState(page) !== 'two-factor') return false;
  try {
    return await twoFactorInput(page).isVisible({ timeout: 700 });
  } catch {
    return false;
  }
}

export async function emailCodeChallengeVisible(page) {
  return await pageLoginState(page) === 'email-code';
}

function blockingErrorForState(state) {
  if (state === 'login-rejected') return new InstagramRefreshError(state, 'Instagram meldet im Anmeldeformular eine abgewiesene Anmeldung.');
  if (state === 'rate-limited') return new InstagramRefreshError(state, 'Instagram hat den Login gedrosselt; kein weiterer Versuch.');
  if (['challenge', 'email-code', 'two-factor'].includes(state)) return new InstagramRefreshError('blocked', 'Instagram Challenge/Verifizierung noch nicht abgeschlossen.', { pageState: state });
  return null;
}

async function detectBlockingState(page) {
  return blockingErrorForState(await pageLoginState(page));
}

async function collectInstagramCookies(context) {
  const cookies = await context.cookies(INSTAGRAM_HOME);
  return sortCookies(
    cookies.filter((cookie) => cookie.name && cookie.value && /(^|\.)instagram\.com$/i.test(cookie.domain || '.instagram.com'))
  );
}

function cookieDiagnostics(cookies) {
  const cookieNames = cookies.map((cookie) => cookie.name);
  return {
    cookieCount: cookies.length,
    cookieNames,
    hasSessionCookie: cookieNames.includes('sessionid'),
    hasCsrfCookie: cookieNames.includes('csrftoken'),
  };
}

async function waitForSessionCookie(context, timeout = 20000) {
  const deadline = Date.now() + timeout;
  let cookies = [];

  while (Date.now() < deadline) {
    cookies = await collectInstagramCookies(context);
    if (cookies.some((cookie) => cookie.name === 'sessionid' && cookie.value)) {
      return cookies;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  return cookies;
}

function checkProfileResponse(response) {
  const httpStatus = response?.status() || 0;
  const retryAt = instagramLoginRetryAt(response?.headers?.()?.['retry-after']);
  if (httpStatus === 429 || retryAt) {
    throw new InstagramRefreshError('rate-limited', 'Instagram hat die Profilprüfung gedrosselt.', { httpStatus, retryAt });
  }
  if (httpStatus >= 400) throw new InstagramRefreshError('validation-failed', `Instagram Profilprüfung fehlgeschlagen (HTTP ${httpStatus}); keine Secrets aktualisiert.`, { httpStatus });
}

export async function validateBrowserSession(page, { username, expectedUserId = '', timeout = 20000 } = {}) {
  if (!/^[a-z0-9._]{1,30}$/i.test(username || '')) throw new InstagramRefreshError('wrong-account', 'Erwartetes Scraper-Konto fehlt; keine Secrets aktualisiert.');
  const targetPath = `/${username.toLowerCase()}/`;
  // Ordinary own-profile UI, not the obsolete private web_profile_info endpoint.
  let response = await page.goto(`${INSTAGRAM_HOME}${username}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  checkProfileResponse(response);
  const blockingBeforeChoice = await detectBlockingState(page);
  if (blockingBeforeChoice) throw blockingBeforeChoice;
  const optionalCookiesDeclined = await declineOptionalInstagramCookies(page);
  if (optionalCookiesDeclined) {
    // The ordinary cookie screen is not proof of account ownership. Reopen the
    // exact own profile once after its explicit optional-cookie rejection.
    await page.waitForTimeout(500);
    const blockingAfterChoice = await detectBlockingState(page);
    if (blockingAfterChoice) throw blockingAfterChoice;
    response = await page.goto(`${INSTAGRAM_HOME}${username}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    checkProfileResponse(response);
  }
  const editProfile = page.getByRole('link', { name: /^(Edit profile|Profil bearbeiten)$/i }).first();
  const editButton = page.getByRole('button', { name: /^(Edit profile|Profil bearbeiten)$/i }).first();
  const deadline = Date.now() + timeout;
  let ownProfileSignals = { httpStatus: response?.status() || 0 };
  while (Date.now() < deadline) {
    const current = new URL(page.url());
    const exactProfile = current.origin === 'https://www.instagram.com' && `${current.pathname.replace(/\/$/, '').toLowerCase()}/` === targetPath;
    const cookies = await collectInstagramCookies(page.context());
    const owner = cookies.find(cookie => cookie.name === 'ds_user_id')?.value;
    const sessionPresent = cookies.some(cookie => cookie.name === 'sessionid');
    const editControlVisible = await editProfile.isVisible() || await editButton.isVisible();
    ownProfileSignals = {
      httpStatus: response?.status() || 0,
      location: exactProfile ? 'own-profile' : /^\/accounts\/login(?:\/|$)/.test(current.pathname) ? 'login' : 'other',
      route: instagramSessionRoute(current.href, username),
      optionalCookiesDeclined,
      sessionCookiePresent: sessionPresent,
      ownerCookiePresent: Boolean(owner),
      ownerCookieMatchesExpected: expectedUserId ? owner === expectedUserId : null,
      editControlVisible,
    };
    if (exactProfile && owner && sessionPresent && (!expectedUserId || owner === expectedUserId)
      && editControlVisible) {
      return { ok: true, method: 'own-profile-ui', accountMatched: true, username, sessionUiAction: optionalCookiesDeclined ? 'declined-optional-cookies' : 'none' };
    }
    const blockingState = await detectBlockingState(page);
    if (blockingState) throw blockingState;
    await page.waitForTimeout(500);
  }
  // Diagnose the already loaded page using only fixed categories and booleans.
  // Never retain visible text, account names, URLs, codes, or cookie values.
  try {
    Object.assign(ownProfileSignals, await page.evaluate(targetPath => {
      const visible = node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      const bodyText = document.body?.innerText || '';
      return {
        documentState: document.readyState,
        bodyHasText: Boolean(bodyText.trim()),
        cookieTextVisible: /cookies?/i.test(bodyText),
        paidPlanChoiceVisible: /subscribe|subscription|abonnieren|abonnement|kostenpflichtig|pro monat|per month/i.test(bodyText),
        advertisingChoiceVisible: /use for free with ads|use without ads|werbefrei|less personali[sz]ed ads|weniger personali[sz]ierte[rsn]? werbung/i.test(bodyText),
        legalTermsVisible: /terms of use|terms of service|nutzungsbedingungen|agree to (?:the |our )?terms/i.test(bodyText),
        passwordInputVisible: [...document.querySelectorAll('input[type="password"]')].some(visible),
        editProfileHrefVisible: [...document.querySelectorAll('a[href]')].some(node => {
          try { const url = new URL(node.href); return url.origin === 'https://www.instagram.com' && /^\/accounts\/edit\/?$/.test(url.pathname) && visible(node); } catch { return false; }
        }),
        genericErrorVisible: /something went wrong|page could not be loaded|seite konnte nicht geladen werden|etwas ist schiefgelaufen/i.test(bodyText),
        cookieDialogVisible: [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')].some(node => visible(node) && /cookies?/i.test(node.innerText || '')),
        saveLoginPromptVisible: /save your login info|save (?:your )?login information|anmeldedaten speichern|login-informationen speichern|speichere deine anmeldedaten/i.test(bodyText),
        notNowVisible: [...document.querySelectorAll('button, [role="button"]')].some(node => visible(node) && /^(?:Not now|Jetzt nicht|Nicht jetzt|Später)$/i.test((node.innerText || '').trim())),
        loginLinkVisible: [...document.querySelectorAll('a[href]')].some(node => {
          try { const url = new URL(node.href); return url.origin === 'https://www.instagram.com' && /^\/accounts\/login(?:\/|$)/.test(url.pathname) && visible(node); } catch { return false; }
        }),
        ownProfileNavigationVisible: [...document.querySelectorAll('a[href]')].some(node => {
          try { const url = new URL(node.href); return url.origin === 'https://www.instagram.com' && `${url.pathname.replace(/\/$/, '').toLowerCase()}/` === targetPath && visible(node); } catch { return false; }
        }),
      };
    }, targetPath));
  } catch { ownProfileSignals.snapshotUnavailable = true; }
  throw new InstagramRefreshError('wrong-account', 'Eigene Profilansicht des erwarteten Scraper-Kontos nicht bestätigt; keine Secrets aktualisiert.', { ownProfileSignals });
}

export async function declineOptionalInstagramCookies(page) {
  if (instagramSessionRoute(page.url(), '') !== 'consent') return false;
  const current = new URL(page.url());
  if (current.origin !== 'https://www.instagram.com') return false;
  const state = await pageLoginState(page);
  if (state !== 'unknown') return false;
  const button = page.getByRole('button', { name: /^(?:(?:Decline|Reject) optional cookies|Only allow essential cookies|Allow essential cookies|Nur (?:erforderliche|notwendige) Cookies (?:erlauben|zulassen)|Optionale Cookies ablehnen|Nicht notwendige Cookies ablehnen)$/i }).first();
  if (!await button.isVisible()) {
    try { await button.waitFor({ state: 'visible', timeout: 2000 }); } catch { return false; }
  }
  if (instagramSessionRoute(page.url(), '') !== 'consent' || await pageLoginState(page) !== 'unknown') return false;
  try { await button.click({ timeout: 5000 }); }
  catch { throw new InstagramRefreshError('cookie-choice-unconfirmed', 'Optionale Cookie-Auswahl nicht bestätigt; kein weiterer Klick.'); }
  return true;
}

function sortCookies(cookies) {
  return cookies.slice().sort((left, right) => {
    const leftIdx = COOKIE_ORDER.indexOf(left.name);
    const rightIdx = COOKIE_ORDER.indexOf(right.name);
    if (leftIdx !== rightIdx) {
      if (leftIdx < 0) return 1;
      if (rightIdx < 0) return -1;
      return leftIdx - rightIdx;
    }
    return left.name.localeCompare(right.name);
  });
}

export async function extractCookieOutput(context) {
  const instagramCookies = await collectInstagramCookies(context);
  const session = instagramCookies.find((cookie) => cookie.name === 'sessionid');
  const csrf = instagramCookies.find((cookie) => cookie.name === 'csrftoken');

  if (!session?.value) throw new Error('Login erfolgreich, aber sessionid Cookie fehlt');
  if (!csrf?.value) throw new Error('Login erfolgreich, aber csrftoken Cookie fehlt');

  const cookieString = instagramCookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
  mask(cookieString);
  mask(session.value);

  return {
    cookieString,
    sessionId: session.value,
    diagnostics: cookieDiagnostics(instagramCookies),
  };
}

function writeSecretFiles(output) {
  const outDir = process.env.RUNNER_TEMP || path.join(ROOT, '.tmp');
  fs.mkdirSync(outDir, { recursive: true });

  const cookiesPath = path.join(outDir, 'instagram-cookies.txt');
  const sessionPath = path.join(outDir, 'instagram-sessionid.txt');
  fs.writeFileSync(cookiesPath, output.cookieString, { mode: 0o600 });
  fs.writeFileSync(sessionPath, output.sessionId, { mode: 0o600 });
  fs.chmodSync(cookiesPath, 0o600);
  fs.chmodSync(sessionPath, 0o600);

  const githubOutput = process.env.GITHUB_OUTPUT;
  if (githubOutput) {
    fs.appendFileSync(githubOutput, `cookies_path=${cookiesPath}\n`);
    fs.appendFileSync(githubOutput, `sessionid_path=${sessionPath}\n`);
    fs.appendFileSync(githubOutput, `ok=true\n`);
  }

  return { cookiesPath, sessionPath };
}

function writeReport(report) {
  const reportPath = cleanText(env.INSTAGRAM_COOKIE_REFRESH_REPORT_PATH);
  if (!reportPath) return;
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
}

function writeGithubStatus(report) {
  const githubOutput = process.env.GITHUB_OUTPUT;
  if (githubOutput) {
    fs.appendFileSync(githubOutput, `ok=${report.ok ? 'true' : 'false'}\n`);
    fs.appendFileSync(githubOutput, `status=${report.status}\n`);
    fs.appendFileSync(githubOutput, `should_retry_login=${report.shouldRetryLogin ? 'true' : 'false'}\n`);
  }

  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    fs.appendFileSync(summaryPath, [
      '### Instagram Cookie Refresh',
      '',
      `- Status: ${report.status}`,
      `- Login attempted: ${report.loginAttempted ? 'yes' : 'no'}`,
      `- Retry login: ${report.shouldRetryLogin ? 'yes' : 'no'}`,
      ...(report.reason ? [`- Reason: ${report.reason}`] : []),
      '',
    ].join('\n'));
  }
}

function refreshPermission() {
  const eventName = cleanText(process.env.GITHUB_EVENT_NAME).toLowerCase();
  const reason = cleanText(env.INSTAGRAM_COOKIE_REFRESH_REASON).toLowerCase();
  const manual = !process.env.GITHUB_ACTIONS || eventName === 'workflow_dispatch';
  const authFailure = ['login-wall', 'invalid-session', 'missing-session', 'blocked'].includes(reason);
  const automatedAllowed = env.INSTAGRAM_COOKIE_REFRESH_ALLOW_AUTOMATED === '1' && authFailure;

  if (manual || automatedAllowed) {
    return { allowed: true, eventName: eventName || 'local', reason: reason || (manual ? 'manual' : 'auth-failure') };
  }

  return {
    allowed: false,
    eventName: eventName || 'unknown',
    reason: eventName === 'schedule'
      ? 'scheduled-refresh-disabled'
      : 'refresh-requires-manual-run-or-confirmed-auth-failure',
  };
}

export function classifyRefreshFailure(error) {
  if (error instanceof InstagramRefreshError) {
    return {
      status: error.status,
      reason: error.message,
      details: error.details,
    };
  }

  const reason = cleanText(error?.message || error);
  if (/rate.?limit|http 429|please wait|try again later/i.test(reason)) {
    return { status: 'rate-limited', reason: 'Instagram hat den Zugriff gedrosselt.', details: {} };
  }
  if (/challenge|verifizierung|verification|checkpoint/i.test(reason)) {
    return { status: 'blocked', reason: 'Instagram-Verifizierung noch nicht abgeschlossen.', details: {} };
  }
  if (/login-daten|wrong password|passwort.*falsch|invalid-session/i.test(reason)) {
    return { status: 'invalid-session', reason: 'Instagram-Sitzung nicht bestätigt.', details: {} };
  }
  return { status: 'failed', reason: 'Instagram-Anmeldung konnte technisch nicht abgeschlossen werden.', details: {} };
}

export function instagramCookieRefreshWebPause({
  reportDir = path.join(ROOT, 'docs'), now = () => new Date(), requireReports = false,
} = {}) {
  const read = filename => {
    try {
      const report = JSON.parse(fs.readFileSync(path.join(reportDir, filename), 'utf8'));
      if (report && typeof report === 'object' && !Array.isArray(report)) return report;
    } catch (error) {
      if (error.code === 'ENOENT' && !requireReports) return {};
    }
    throw new InstagramRefreshError('web-access-state-unavailable', 'Gespeicherter Instagram-Webzugriffsstatus konnte nicht geprüft werden.');
  };
  return createInstagramWebAccess({
    previousReport: read('instagram-ai-report.json'),
    relatedReport: read('instagram-discovery-report.json'),
    healthReport: read('instagram-auth-health.json'),
    now,
  }).pause('all');
}

async function main(loginDiagnostics) {
  const permission = refreshPermission();
  if (!permission.allowed) {
    const report = {
      updatedAt: new Date().toISOString(),
      ok: false,
      status: 'manual-only',
      reason: permission.reason,
      eventName: permission.eventName,
      loginAttempted: false,
      shouldRetryLogin: false,
      loginDiagnostics,
    };
    writeReport(report);
    writeGithubStatus(report);
    console.log('Instagram cookie refresh: skipped');
    console.log(`- reason: ${report.reason}`);
    console.log('- no login request was sent to Instagram');
    return;
  }

  const cloud = process.env.GITHUB_ACTIONS === 'true';
  const reportDir = String(env.INSTAGRAM_WEB_ACCESS_REPORT_DIR || '').trim();
  if (cloud && process.env.GITHUB_REF !== 'refs/heads/main' && !reportDir) {
    throw new InstagramRefreshError('web-access-state-unavailable', 'Dieser Cloud-Branch benötigt die aktuellen Instagram-Webzugriffsberichte von main.');
  }
  const pause = instagramCookieRefreshWebPause({
    reportDir: reportDir || undefined, requireReports: cloud || Boolean(reportDir),
  });
  if (pause) {
    const report = {
      updatedAt: new Date().toISOString(), ok: false, status: 'web-access-cooldown',
      reason: 'Gespeicherte Instagram-Webzugriffspause aktiv; kein Login gesendet.',
      eventName: permission.eventName, loginAttempted: false, shouldRetryLogin: false,
      retryAt: pause.nextRetryAt, webAccessReason: pause.reason, loginDiagnostics,
    };
    writeReport(report);
    writeGithubStatus(report);
    console.log('Instagram cookie refresh: deferred by saved website cooldown');
    return;
  }

  const diagnosticOnly = env.INSTAGRAM_COOKIE_REFRESH_DIAGNOSTIC_ONLY === '1';
  const expectedUsername = cleanText(env.INSTAGRAM_EXPECTED_USERNAME);
  let credentials;
  try { credentials = instagramLoginCredentials(env); }
  catch { throw new InstagramRefreshError('credentials-unconfigured', 'Instagram-Anmeldedaten fehlen; kein Login gesendet.'); }
  const { username, password } = credentials;
  if ((expectedUsername || diagnosticOnly)
    && (!/^[a-z0-9._]{1,30}$/i.test(expectedUsername) || username.toLowerCase() !== expectedUsername.toLowerCase())) {
    throw new InstagramRefreshError('wrong-account', 'Konfiguriertes Instagram-Konto entspricht nicht dem erwarteten Konto; kein Login gesendet.');
  }
  mask(username);
  mask(password);
  const headless = cleanText(env.INSTAGRAM_COOKIE_REFRESH_HEADLESS || '1') !== '0';

  console.log('Instagram cookie refresh: starting login');
  console.log(`- headless: ${headless ? 'true' : 'false'}`);

  loginDiagnostics.stage = 'browser-launch';
  const browser = await chromium.launch({
    headless,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1366, height: 900 },
      locale: 'de-AT',
      timezoneId: 'Europe/Vienna',
    });
    const page = await context.newPage();
    loginDiagnostics.stage = 'form';
    const { usernameInput, passwordInput } = await fillLoginForm(page, username, password);
    loginDiagnostics.formFilled = true;
    await submitLoginForm(page, context, passwordInput, { diagnostics: loginDiagnostics, usernameInput });
    loginDiagnostics.stage = 'challenge-and-session';
    await handleEmailCodeChallenge(page);
    await handleTwoFactor(page);
    await dismissInstagramPrompts(page);

    const blockingState = await detectBlockingState(page);
    if (blockingState) throw blockingState;

    const sessionCookies = await waitForSessionCookie(context);
    if (!sessionCookies.some((cookie) => cookie.name === 'sessionid' && cookie.value)) {
      throw new InstagramRefreshError('session-unconfirmed', `Instagram hat keine Sitzung bestätigt (${await diagnosePage(page)}).`);
    }

    loginDiagnostics.sessionCookiePresent = true;
    loginDiagnostics.ownerCookiePresent = sessionCookies.some(cookie => cookie.name === 'ds_user_id');
    loginDiagnostics.stage = 'own-profile-validation';
    const { ok, method, accountMatched, sessionUiAction } = await validateBrowserSession(page, { username });
    loginDiagnostics.stage = 'verified';
    const status = diagnosticOnly ? 'verified-diagnostic' : 'ok';
    if (!diagnosticOnly) writeSecretFiles(await extractCookieOutput(context));

    writeReport({
      updatedAt: new Date().toISOString(),
      ok: true,
      status,
      reason: diagnosticOnly ? 'single-login-diagnostic' : 'own-profile-verified',
      eventName: permission.eventName,
      loginAttempted: loginDiagnostics.submitActionCount === 1,
      shouldRetryLogin: false,
      validation: { ok, method, accountMatched, sessionUiAction },
      loginDiagnostics,
    });
    writeGithubStatus({
      ok: !diagnosticOnly,
      status,
      loginAttempted: loginDiagnostics.submitActionCount === 1,
      shouldRetryLogin: false,
    });
    console.log(`Instagram cookie refresh: ${status}`);

  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const loginDiagnostics = createLoginDiagnostics();
  main(loginDiagnostics).catch((error) => {
    const failure = classifyRefreshFailure(error);
    const report = {
      updatedAt: new Date().toISOString(),
      ok: false,
      status: failure.status,
      reason: failure.reason,
      loginAttempted: loginDiagnostics.submitActionCount === 1,
      shouldRetryLogin: false,
      ...failure.details,
      loginDiagnostics,
    };
    writeReport(report);
    writeGithubStatus(report);
    // Never log provider text, form contents, identifiers, or cookie values.
    console.log('Instagram refresh signals ' + JSON.stringify({
      stage: loginDiagnostics.stage, fieldsFilled: loginDiagnostics.formFilled,
      submissions: loginDiagnostics.submitActionCount, loginRequests: loginDiagnostics.observedRequests,
      sameOriginPosts: loginDiagnostics.sameOriginPosts, sessionPresent: loginDiagnostics.sessionCookiePresent,
      ownerCookiePresent: loginDiagnostics.ownerCookiePresent,
      httpStatus: Number.isInteger(failure.details?.httpStatus) ? failure.details.httpStatus : null,
      retryAt: typeof failure.details?.retryAt === 'string' && Number.isFinite(Date.parse(failure.details.retryAt))
        ? new Date(failure.details.retryAt).toISOString() : '',
    }));
    console.error(`Instagram cookie refresh failed [${failure.status}]: ${failure.reason}`);
    process.exit(1);
  });
}
