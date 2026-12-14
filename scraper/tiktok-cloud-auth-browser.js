import fs from 'node:fs';
import { chromium } from 'playwright';
import { runBoundedTikTokLogin } from './tiktok-cloud-login-guard.js';
import { createTikTokLoginAdapter } from './tiktok-cloud-login-browser.js';
import { TIKTOK_OBSERVED_AUTH_ORIGINS, recognizedTikTokAuthOrigin, sanitizeTikTokPassportResponse, classifyTikTokLoginErrorText, recordTikTokAuthStop, passportBarrier } from './tiktok-cloud-login-diagnostics.js';

import { cloudBrowserEnvironment } from './tiktok-cloud-session-runtime.js';
import { captureTikTokStorageState, encryptTikTokSession } from './tiktok-cloud-session.js';

export async function attemptTikTokCloudLogin({ username, password, key, encryptedPath }) {
const report = {
  checkedAt: new Date().toISOString(), mode: 'password-login',
  runId: process.env.GITHUB_RUN_ID || null, checkout: process.env.GITHUB_SHA || null,
  outcome: 'not-started', credentialsUsed: false, loginSubmitted: false, authenticated: false,
  search: { attempted: false, configuredMaximum: 1200, uniqueVideoRecordsChecked: 0, potentialDeals: 0 },
  slackMessagesSent: 0,
  blockedRequests: { credentialUrl: 0, externalNavigation: 0, externalWrite: 0, unreadableRequest: 0 },
  passportResponses: [],
  passportRequests: { beforeSubmit: 0, afterSubmit: 0, credentialLogin: 0, locallyBlocked: 0 },
};
let browser;
// Local conservative pause after the actual rate-limited run 46973903630.
// TikTok supplied no Retry-After; this is not a promised provider unblock time.
const localLoginNotBefore = '2026-12-03T21:25:00.603Z';
try {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REPOSITORY !== 'ataalla24-ux/deal-finder') {
    report.outcome = 'github-runner-required';
  } else if (Date.now() < Date.parse(localLoginNotBefore)) {
    report.outcome = 'local-login-pause';
    report.localLoginNotBefore = localLoginNotBefore;
  } else if (!username?.trim() || !password?.trim()) {
    report.outcome = 'missing-credentials';
  } else {
    browser = await chromium.launch({ headless: true, env: cloudBrowserEnvironment() });
    const context = await browser.newContext({ locale: 'en-US', timezoneId: 'Europe/Vienna', viewport: { width: 1366, height: 900 } });
    // Exact credential-free page requests observed in GitHub run 46972356579.
    const observedBootstrap = new Set([
      ...TIKTOK_OBSERVED_AUTH_ORIGINS.map(origin => origin + '/passport/web/store_region/'),
      'https://verification.tiktokw.us/vc/setting',
    ]);
    // These are the official page's observed security SDKs, needed for its normal
    // login initialization. No proxy, stealth, or challenge-solving service is used.
    const observedSecurityOrigins = new Set(['https://verification.tiktokw.us', 'https://mssdk.tiktokw.us']);
    let submittedPhase = false;
    const requestPhase = new WeakMap();
    const providerBlock = { rateLimited: false, challenge: false, otp: false, retryAfter: false };
    const barrier = passportBarrier();
    context.on('requestfailed', request => barrier.settle(request, true));
    context.on('request', request => {
      requestPhase.set(request, submittedPhase);
      try { const u = new URL(request.url());
        if (request.method() === 'POST' && recognizedTikTokAuthOrigin(u.href) && /^\/passport\/web\//.test(u.pathname)) {
          barrier.start(request);
          report.passportRequests[submittedPhase ? 'afterSubmit' : 'beforeSubmit']++;
          if (/\/login\/?$/.test(u.pathname) && !/\/fido2\//.test(u.pathname)) report.passportRequests.credentialLogin++;
        }
      } catch {}
    });
    context.on('response', response => {
      const request = response.request();
      let u;
      try { u = new URL(response.url()); } catch { return; }
      if (request.method() !== 'POST' || !recognizedTikTokAuthOrigin(u.href)
          || !/^\/passport\/web\/[a-z0-9_/-]{1,160}$/i.test(u.pathname)) return;
      const afterSubmit = requestPhase.get(request) === true;
      const endpoint = /\/store_region\/?$/.test(u.pathname) ? 'region-bootstrap'
        : /\/fido2\//.test(u.pathname) ? 'webauthn'
        : /\/login\/?$/.test(u.pathname) ? 'credential-login' : 'other-passport';
      if (response.status() === 429) providerBlock.rateLimited = true;
      if (report.passportResponses.length >= 12) { barrier.settle(request, true); return; }
      void (async () => {
        try {
          const retryAfterProvided = await response.headerValue('retry-after') !== null;
          if (retryAfterProvided) providerBlock.retryAfter = true;
          const length = Number(await response.headerValue('content-length'));
          const body = length > 32768 ? '' : await response.text();
          const safe = sanitizeTikTokPassportResponse({ url: u.href, status: response.status(), body });
          report.passportResponses.push({ endpoint, afterSubmit, retryAfterProvided, ...safe });
          recordTikTokAuthStop(providerBlock, safe);
        } catch {
          barrier.settle(request, true);
          report.passportResponses.push({ endpoint, afterSubmit, httpStatus: response.status(), errorCode: null, errorCategory: 'unreadable-response' });
        } finally { barrier.settle(request); }
      })();
    });
    // Never trace, screenshot, write plaintext cookies, or print an exception in this mode.
    await context.route('**/*', async route => {
      try {
        const request = route.request();
        const u = new URL(request.url());
        const trusted = u.origin === 'https://www.tiktok.com';
        const regionalPassport = TIKTOK_OBSERVED_AUTH_ORIGINS.includes(u.origin)
          && /^\/passport\/web\/[a-z0-9_/-]{1,160}$/i.test(u.pathname);
        const credentialQuery = [...u.searchParams].some(([key, value]) => value &&
          (/^(?:password|username|email)$/i.test(key) || value === password || value === username));
        const passwordInUrl = u.href.includes(encodeURIComponent(password)) || u.href.includes(password);
        const reason = credentialQuery || passwordInUrl ? 'credentialUrl'
          : request.isNavigationRequest() && !trusted ? 'externalNavigation'
          : !['GET', 'HEAD', 'OPTIONS'].includes(request.method()) && !trusted
            && !(request.method() === 'POST' && (observedBootstrap.has(u.origin + u.pathname)
              || regionalPassport || observedSecurityOrigins.has(u.origin))) ? 'externalWrite' : null;
        if (reason) {
          report.blockedRequests[reason]++;
          if (recognizedTikTokAuthOrigin(u.href) && /^\/passport\/web\//.test(u.pathname)) report.passportRequests.locallyBlocked++;
          return await route.abort();
        }
        return await route.continue();
      } catch { report.blockedRequests.unreadableRequest++; return await route.abort().catch(() => {}); }
    });
    const page = await context.newPage();
    const document = await page.goto('https://www.tiktok.com/login', { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (document?.status() !== 200 || await document.headerValue('retry-after') !== null) {
      report.outcome = 'login-page-unavailable';
    } else {
      await page.getByRole('link', { name: 'Use phone / email / username', exact: true }).click({ timeout: 8000 });
      await page.getByRole('link', { name: 'Log in with email or username', exact: true }).click({ timeout: 8000 });
      await page.getByPlaceholder('Password', { exact: true }).waitFor({ state: 'visible', timeout: 8000 });
      await page.waitForTimeout(3000);
      const adapter = createTikTokLoginAdapter(page);
      const finalState = async () => { const ui = await adapter.inspect();
        if (!await barrier.ready()) return null;
        return { ...ui,
        rateLimited: ui.rateLimited || providerBlock.rateLimited || providerBlock.retryAfter,
        challenge: ui.challenge || providerBlock.challenge, otp: ui.otp || providerBlock.otp }; };
      Object.assign(report, await runBoundedTikTokLogin({ ...adapter, inspect: finalState, submitOnce: async () => {
        submittedPhase = true;
        return adapter.submitOnce();
      } }, { username, password }));
      try {
        report.finalUi = await finalState();
        if (report.finalUi?.trustedOrigin) {
          const errorCopy = await page.evaluate(() => [...document.querySelectorAll('[role="alert"],[data-e2e*="error"],[class*="Error"]')]
            .filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
            .map(el => el.innerText || '').join(' ').slice(0, 2048));
          report.visibleErrorCategory = classifyTikTokLoginErrorText(errorCopy);
        }
      } catch { report.visibleErrorCategory = 'unavailable'; }
      report.providerBlock = providerBlock;
      const final = report.finalUi;
      if (!barrier.isReady()) {
        report.authenticated = false;
        report.outcome = 'inspection-unavailable';
      }
      if (providerBlock.rateLimited || providerBlock.retryAfter || providerBlock.challenge || providerBlock.otp) {
        report.authenticated = false;
        report.outcome = providerBlock.rateLimited || providerBlock.retryAfter ? 'rate-limited'
          : providerBlock.challenge ? 'challenge-required' : 'otp-required';
      }
      if (report.authenticated && (!final?.authenticated || !final.trustedOrigin || final.challenge || final.otp || final.rateLimited)) {
        report.authenticated = false;
        report.outcome = 'authentication-no-longer-verified';
      }
      if (report.authenticated && final?.authenticated && final.trustedOrigin && !final.challenge && !final.otp && !final.rateLimited) {
        try {
          const storageState = captureTikTokStorageState(await context.storageState());
          if (!barrier.isReady() || Object.values(providerBlock).some(Boolean)) {
            report.authenticated = false;
            report.outcome = 'inspection-unavailable';
            return report;
          }
          const encrypted = encryptTikTokSession({ storageState, key,
            proof: { authenticated: true, trustedOrigin: true, origin: 'https://www.tiktok.com', inspectedAt: new Date().toISOString() } });
          fs.writeFileSync(encryptedPath, encrypted, { mode: 0o600 });
          report.sessionSaved = true;
        } catch { report.outcome = 'session-save-failed'; }

      }
    }
  }
} catch {
  if (report.outcome === 'not-started') report.outcome = 'login-preparation-failed';
  else report.search.status = report.search.attempted ? 'search-failed' : 'not-attempted';
} finally {
  await browser?.close().catch(() => {});
}
return report;
}
