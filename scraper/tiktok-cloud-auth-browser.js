import fs from 'node:fs';
import { chromium } from 'playwright';
import { runBoundedTikTokLogin } from './tiktok-cloud-login-guard.js';
import { createTikTokLoginAdapter } from './tiktok-cloud-login-browser.js';
import { TIKTOK_OBSERVED_AUTH_ORIGINS, recognizedTikTokAuthOrigin, observeTikTokLoginEvents, classifyTikTokLoginErrorText, tikTokLoginVerdict, recordTikTokLoginRetry } from './tiktok-cloud-login-diagnostics.js';

import { cloudBrowserEnvironment } from './tiktok-cloud-session-runtime.js';
import { captureTikTokStorageState, encryptTikTokSession } from './tiktok-cloud-session.js';

// Keep the adapter's form, origin and uniqueness checks. Recheck the live
// network evidence after its asynchronous locator checks, at each action.
export function monitoredLoginAdapter(page, report, barrier) {
  const ready = () => barrier.initialized() && report.blockedRequests.credentialUrl === 0
    && report.blockedRequests.unreadableRequest === 0;
  const guard = () => {
    if (!ready()) throw new Error('login-initialization-unverified');
  };
  const adapter = createTikTokLoginAdapter(page, {
    beforeFill: guard,
    beforeClick() { guard(); barrier.submitted(); },
  });
  return {
    ...adapter,
    inspectUi: adapter.inspect,
    async inspect() {
      const ui = await adapter.inspect();
      if (!await barrier.ready()) return null;
      const block = report.providerBlock;
      const state = { ...ui, rateLimited: ui.rateLimited || block.rateLimited || block.retryAfter,
        challenge: ui.challenge || block.challenge, otp: ui.otp || block.otp };
      return state.rateLimited || state.challenge || state.otp || ready() ? state : null;
    },
    async submitOnce() {
      await adapter.submitOnce();
      // This only proves the browser action returned, not a POST or login.
      report.submitReturned = true;
    },
  };
}

export async function attemptTikTokCloudLogin({ username, password, key, encryptedPath }) {
const report = {
  checkedAt: new Date().toISOString(), mode: 'password-login',
  runId: process.env.GITHUB_RUN_ID || null, checkout: process.env.GITHUB_SHA || null,
  outcome: 'not-started', credentialsUsed: false, loginSubmitted: false, submitReturned: false, authenticated: false,
  search: { attempted: false, configuredMaximum: 1200, uniqueVideoRecordsChecked: 0, potentialDeals: 0 },
  slackMessagesSent: 0,
  blockedRequests: { credentialUrl: 0, externalNavigation: 0, externalWrite: 0, unreadableRequest: 0 },
  passportResponses: [], authResponsesComplete: false, retryAfterProvided: null,
  passportRequests: { beforeSubmit: 0, afterSubmit: 0, credentialLogin: 0, locallyBlocked: 0 },
};
let browser, sealed, documentObserved = false;
const providerBlock = { rateLimited: false, challenge: false, otp: false, retryAfter: false };
let barrier;
const verdict = () => tikTokLoginVerdict(report, { documentObserved, responsesReady: barrier?.isReady() === true });
try {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REPOSITORY !== 'ataalla24-ux/deal-finder') {
    report.outcome = 'github-runner-required';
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
    report.providerBlock = providerBlock;
    barrier = observeTikTokLoginEvents(context, report, providerBlock);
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
    recordTikTokLoginRetry(providerBlock, retry);
    documentObserved = document?.status() === 200 && retry === null;
    if (!documentObserved) {
      report.outcome = 'login-page-unavailable';
    } else {
      await page.getByRole('link', { name: 'Use phone / email / username', exact: true }).click({ timeout: 8000 });
      await page.getByRole('link', { name: 'Log in with email or username', exact: true }).click({ timeout: 8000 });
      await page.getByPlaceholder('Password', { exact: true }).waitFor({ state: 'visible', timeout: 8000 });
      await page.waitForTimeout(3000);
      const adapter = monitoredLoginAdapter(page, report, barrier);
      Object.assign(report, await runBoundedTikTokLogin(adapter, { username, password }));
      try {
        report.finalUi = await adapter.inspectUi();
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
  await barrier?.ready();
  await browser?.close().catch(() => { documentObserved = false; });
  await barrier?.ready();
  if (barrier) report.responseAudit = barrier.summary();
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
