import fs from 'node:fs';
import path from 'node:path';
import { captureTikTokStorageState, encryptTikTokSession, decryptTikTokSession } from './tiktok-cloud-session.js';
import { createTikTokLoginAdapter } from './tiktok-cloud-login-browser.js';
import { githubCloudAuthApi, TIKTOK_AUTH_REPO } from './tiktok-cloud-auth-control.js';
import { tikTokRetryAt } from './tiktok-search-discovery.js';

export const cloudBrowserEnvironment = (env = process.env) => Object.fromEntries(
  ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ', 'LD_LIBRARY_PATH', 'SYSTEMROOT']
    .filter(name => typeof env[name] === 'string').map(name => [name, env[name]]));

export const cloudSessionPaths = root => ({
  input: path.join(root, 'freefinder-tiktok-session', 'session.enc.json'),
  output: path.join(root, 'freefinder-tiktok-session', 'verified', 'session.enc.json'),
});
export const trustedCloudSessionRun = env => env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === TIKTOK_AUTH_REPO
  && env.GITHUB_REF === 'refs/heads/main' && ['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME);

// A provider stop while opening the verified home page applies to the
// subsequent guest fallback too. A new stop must not shorten an older one.
export function withTikTokSessionPause(report, session, now = new Date()) {
  const until = Date.parse(session.accessPauseUntil);
  if (!(until > +now)) return report;
  const api = report.apiDiscovery || {};
  const nextRetryAt = new Date(Math.max(until, Date.parse(api.nextRetryAt) || 0,
    Date.parse(api.postVisitStop?.retryAt) || 0, Date.parse(report.searchDiscovery?.postVisitStop?.retryAt) || 0)).toISOString();
  return { ...report, apiDiscovery: { ...api, nextRetryAt, searchLoginOnlyPause: false,
    postVisitStop: { retryAt: nextRetryAt, transportReason: 'session-access-refused' } } };
}

// These are candidate URLs only. They always enter the anonymous original-page
// lane, including its access deadlines and bounded visit budget.
export function mergeTikTokPublicCandidateLinks(authenticatedLinks, indexedLinks, hint, isDue = () => true) {
  const seen = new Set();
  return [...authenticatedLinks, ...indexedLinks, ...(hint ? [hint] : [])].filter(url => {
    const match = typeof url === 'string' && url.match(/^https:\/\/www\.tiktok\.com\/@[a-z0-9._-]{2,40}\/video\/(\d{8,30})$/i);
    if (!match || seen.has(match[1]) || !isDue(url)) return false;
    seen.add(match[1]);
    return true;
  });
}

// Called only by the GitHub scanner. Original-video verification keeps its own
// anonymous context: an authenticated search result alone never becomes a deal.
export async function restoreVerifiedTikTokSession(browser, { env = process.env } = {}) {
  const key = env.TIKTOK_SESSION_ENCRYPTION_KEY;
  delete env.TIKTOK_SESSION_ENCRYPTION_KEY;
  const result = { status: 'not-configured', authenticated: false, context: null, page: null };
  if (!trustedCloudSessionRun(env) || !key || !env.RUNNER_TEMP) return result;
  const files = cloudSessionPaths(env.RUNNER_TEMP);
  if (!fs.existsSync(files.input)) return { ...result, status: 'no-saved-session' };
  let context, client, remote;
  async function stop(status, accessPauseUntil = '') {
    await context?.close().catch(() => {});
    try { fs.rmSync(files.output, { force: true }); } catch {}
    // Do not repeatedly test an invalid session at every scheduled run. This
    // metadata contains no account or credential data and requires explicit repair.
    if (remote && client) {
      try { await client.writeState(remote, { ...remote.state, sessionBlockedAt: new Date().toISOString(), sessionBlockReason: status,
        ...(accessPauseUntil ? { accessPauseUntil } : {}) }); }
      catch { /* No retry; an ambiguous state write never authorizes a login. */ }
    }
    return { ...result, status, ...(accessPauseUntil ? { accessPauseUntil } : {}) };
  }
  try {
    client = githubCloudAuthApi({ token: env.GH_TOKEN });
    remote = await client.readState();
    if (remote.state.sessionBlockedAt) return { ...result, status: 'session-needs-manual-review' };
    if (fs.statSync(files.input).size > 150000) return await stop('invalid-encrypted-session');
    const { storageState } = decryptTikTokSession({ envelope: fs.readFileSync(files.input, 'utf8'), key });
    context = await browser.newContext({ storageState, locale: 'en-US', timezoneId: 'Europe/Vienna', viewport: { width: 1366, height: 900 } });
    await context.route('**/*', async route => {
      try {
        const request = route.request(), url = new URL(request.url());
        if (request.isNavigationRequest() && request.frame() === request.frame().page().mainFrame()
            && url.origin !== 'https://www.tiktok.com') return await route.abort();
        return await route.continue();
      } catch { return await route.abort().catch(() => {}); }
    });
    const page = await context.newPage();
    const document = await page.goto('https://www.tiktok.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    const retryAfter = document ? await document.headerValue('retry-after') : null;
    if (document?.status() !== 200 || retryAfter !== null) {
      return await stop('session-access-refused', tikTokRetryAt(retryAfter));
    }
    const adapter = createTikTokLoginAdapter(page);
    const state = await adapter.waitForResult();
    if (!state.trustedOrigin || !state.authenticated || state.challenge || state.otp || state.rateLimited) {
      return await stop('session-verification-required', state.challenge || state.otp || state.rateLimited ? tikTokRetryAt(null) : '');
    }
    const encrypted = encryptTikTokSession({ storageState: captureTikTokStorageState(await context.storageState()), key,
      proof: { trustedOrigin: true, authenticated: true, origin: 'https://www.tiktok.com', inspectedAt: new Date().toISOString() } });
    fs.mkdirSync(path.dirname(files.output), { recursive: true, mode: 0o700 });
    fs.writeFileSync(files.output, encrypted, { mode: 0o600 });
    return { status: 'verified', authenticated: true, context, page };
  } catch { return await stop('session-unavailable'); }
}
