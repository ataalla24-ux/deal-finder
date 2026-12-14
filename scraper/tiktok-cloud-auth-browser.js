import fs from 'node:fs';
import { chromium } from 'playwright';
import { runBoundedTikTokLogin } from './tiktok-cloud-login-guard.js';
import { createTikTokLoginAdapter } from './tiktok-cloud-login-browser.js';
import { TIKTOK_OBSERVED_AUTH_ORIGINS, recognizedTikTokAuthOrigin, inspectTikTokPassportReply, classifyTikTokLoginErrorText, tikTokLoginVerdict, passportBarrier } from './tiktok-cloud-login-diagnostics.js';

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
  passportResponses: [], authResponsesComplete: false, retryAfterProvided: null,
  passportRequests: { beforeSubmit: 0, afterSubmit: 0, credentialLogin: 0, locallyBlocked: 0 },
};
let browser, sealed, documentObserved = false;
const providerBlock = { rateLimited: false, challenge: false, otp: false, retryAfter: false };
const barrier = passportBarrier();
const verdict = () => tikTokLoginVerdict(report, { documentObserved, responsesReady: barrier.isReady() });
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
    report.providerBlock = providerBlock;
    let repliesObserved = 0;
    context.on('requestfailed', request => barrier.settle(request, true));
    context.on('request', request => {
      requestPhase.set(request, submittedPhase);
      try { const u = new URL(request.url());
        if (request.method() === 'POST' && recognizedTikTokAuthOrigin(u.href) && /^\/passport\/(?:web|account)\//.test(u.pathname)) {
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
          || !/^\/passport\/(?:web|account)\/[a-z0-9_/-]{1,160}$/i.test(u.pathname)) return;
      const afterSubmit = requestPhase.get(request) === true;
      const endpoint = /\/store_region\/?$/.test(u.pathname) ? 'region-bootstrap'
        : /\/fido2\//.test(u.pathname) ? 'webauthn'
        : /\/login\/?$/.test(u.pathname) ? 'credential-login' : 'other-passport';
      if (response.status() === 429) providerBlock.rateLimited = true;
      if (++repliesObserved > 12) { barrier.settle(request, true); return; }
      void inspectTikTokPassportReply(response, providerBlock).then(({ readable, ...safe }) => {
        report.passportResponses.push({ endpoint, afterSubmit, ...safe });
        barrier.settle(request, !readable);
      }).catch(() => barrier.settle(request, true));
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
          if (recognizedTikTokAuthOrigin(u.href) && /^\/passport\/(?:web|account)\//.test(u.pathname)) report.passportRequests.locallyBlocked++;
          return await route.abort();
        }
        return await route.continue();
      } catch { report.blockedRequests.unreadableRequest++; return await route.abort().catch(() => {}); }
    });
    const page = await context.newPage();
    const document = await page.goto('https://www.tiktok.com/login', { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (document?.status() === 429) providerBlock.rateLimited = true;
    const retry = await document?.headerValue('retry-after');
    if (typeof retry === 'string') providerBlock.retryAfter = true;
    documentObserved = document?.status() === 200 && retry === null;
    if (!documentObserved) {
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
        report.finalUi = await adapter.inspect();
        if (report.loginSubmitted && report.finalUi.trustedOrigin && report.finalUi.safeForm) {
          const errorCopy = await page.evaluate(() => {
            if (location.origin !== 'https://www.tiktok.com' || window !== window.top
                || location.pathname.replace(/\/$/, '') !== '/login/phone-or-email/email') return '';
            const fields = [...document.querySelectorAll('input[type="password"][placeholder="Password"]')]
              .filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
            const form = fields.length === 1 ? fields[0].form : null;
            return [...(form?.querySelectorAll('[role="alert"],[data-e2e*="error"],[class*="Error"]') || [])]
              .filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
              .map(el => el.innerText || '').join(' ').slice(0, 2048);
          });
          report.visibleErrorCategory = classifyTikTokLoginErrorText(errorCopy);
        }
      } catch { report.visibleErrorCategory = 'unavailable'; }
      await barrier.ready();
      if (verdict().authenticated) {
        try {
          const storageState = captureTikTokStorageState(await context.storageState());
          if (verdict().authenticated) sealed = encryptTikTokSession({ storageState, key,
            proof: { authenticated: true, trustedOrigin: true, origin: 'https://www.tiktok.com', inspectedAt: new Date().toISOString() } });
        } catch { report.outcome = 'session-save-failed'; report.authenticated = false; }
      }
    }
  }
} catch {
  if (report.outcome === 'not-started') report.outcome = 'login-preparation-failed';
  else report.search.status = report.search.attempted ? 'search-failed' : 'not-attempted';
} finally {
  // No session leaves the browser until any late responses are accounted for.
  await barrier.ready();
  await browser?.close().catch(() => { documentObserved = false; });
  await barrier.ready();
  Object.assign(report, verdict());
  if (report.authenticated) {
    try {
      if (!sealed) throw new Error('session-unavailable');
      fs.writeFileSync(encryptedPath, sealed, { mode: 0o600 });
      report.sessionSaved = true;
    } catch { report.outcome = 'session-save-failed'; report.authenticated = false; }
  }
}
return report;
}
