import fs from 'node:fs';
import { chromium } from 'playwright';
import { runBoundedTikTokLogin } from '../scraper/tiktok-cloud-login-guard.js';
import { createTikTokLoginAdapter } from '../scraper/tiktok-cloud-login-browser.js';

const report = {
  checkedAt: new Date().toISOString(), mode: 'password-login',
  runId: process.env.GITHUB_RUN_ID || null, checkout: process.env.GITHUB_SHA || null,
  outcome: 'not-started', credentialsUsed: false, loginSubmitted: false, authenticated: false,
  search: { attempted: false, configuredMaximum: 1200, uniqueVideoRecordsChecked: 0, potentialDeals: 0 },
  slackMessagesSent: 0,
  blockedRequests: { credentialUrl: 0, externalNavigation: 0, externalWrite: 0, unreadableRequest: 0 },
};
const username = process.env.TIKTOK_USERNAME;
const password = process.env.TIKTOK_PASSWORD;
delete process.env.TIKTOK_USERNAME;
delete process.env.TIKTOK_PASSWORD;
let browser;
try {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REPOSITORY !== 'ataalla24-ux/deal-finder') {
    report.outcome = 'github-runner-required';
  } else if (!username?.trim() || !password?.trim()) {
    report.outcome = 'missing-credentials';
  } else {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ locale: 'en-US', timezoneId: 'Europe/Vienna', viewport: { width: 1366, height: 900 } });
    // Never trace, screenshot, export cookies, or print an exception in this mode.
    await context.route('**/*', async route => {
      try {
        const request = route.request();
        const u = new URL(request.url());
        const trusted = u.origin === 'https://www.tiktok.com';
        const credentialQuery = [...u.searchParams].some(([key, value]) => value &&
          (/^(?:password|username|email)$/i.test(key) || value === password || value === username));
        const passwordInUrl = u.href.includes(encodeURIComponent(password)) || u.href.includes(password);
        const reason = credentialQuery || passwordInUrl ? 'credentialUrl'
          : request.isNavigationRequest() && !trusted ? 'externalNavigation'
          : !['GET', 'HEAD', 'OPTIONS'].includes(request.method()) && !trusted ? 'externalWrite' : null;
        if (reason) { report.blockedRequests[reason]++; return await route.abort(); }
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
      Object.assign(report, await runBoundedTikTokLogin(createTikTokLoginAdapter(page), { username, password }));
      if (report.authenticated) {
        const previous = JSON.parse(fs.readFileSync('docs/tiktok-scanner-report.json', 'utf8'));
        const failure = previous.apiDiscovery?.lastFailure;
        // A newly authenticated context may test a prior login requirement. Never
        // clear the guest state or override a provider-supplied retry deadline.
        if (failure?.providerSignal !== 'login-required' || failure.retryAfterProvided !== false) {
          report.search.status = 'previous-refusal-requires-review';
        } else {
          const { fetchTikTokApiCandidates, buildDealFromPost } = await import('../scraper/tiktok-deals-scanner.js');
          report.search.attempted = true;
          const api = await fetchTikTokApiCandidates(page, { previous: {}, fullKeywordScan: true,
            pages: 3, count: 30, maxCandidates: 1200 });
          const unique = [...new Map(api.rows.map(row => [row.data.url, row])).values()];
          report.search.retrievedUniqueVideoRecords = unique.length;
          report.search.requests = api.attemptedRequests;
          report.search.status = api.errors?.length ? 'refused' : 'completed';
          const providerCode = api.errors?.[0]?.providerCode;
          if (/^-?\d{1,10}$/.test(String(providerCode || ''))) report.search.providerCode = String(providerCode);
          for (const { data } of unique) {
            const result = buildDealFromPost(data.url, data);
            report.search.uniqueVideoRecordsChecked++;
            if (result.deal) report.search.potentialDeals++;
          }
          // Candidate texts/URLs from an authenticated account are deliberately
          // not exported. Public-source verification must precede any Slack send.
        }
      }
    }
  }
} catch {
  if (report.outcome === 'not-started') report.outcome = 'login-preparation-failed';
  else report.search.status = report.search.attempted ? 'search-failed' : 'not-attempted';
} finally {
  await browser?.close().catch(() => {});
  fs.mkdirSync('output/playwright/tiktok-cloud-login', { recursive: true });
  fs.writeFileSync('output/playwright/tiktok-cloud-login/report.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
