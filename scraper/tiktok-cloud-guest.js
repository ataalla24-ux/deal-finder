import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { authenticatedTikTokSearchPrevious, isTikTokSearchLoginOnlyPause, runTikTokApiDiscovery, tikTokPublicPostRetryAt } from './tiktok-search-discovery.js';
import { TIKTOK_AUTH_BOOTSTRAP_ID } from './tiktok-cloud-auth-control.js';
import { cloudBrowserEnvironment, trustedCloudSessionRun } from './tiktok-cloud-session-runtime.js';

const hash = data => createHash('sha256').update(data).digest('hex');
const maxBytes = 32 * 1024 * 1024;
const file = env => path.join(env.RUNNER_TEMP, 'tiktok-guest-first.json');

export function needsTikTokLogin(api, previous, now = new Date()) {
  // A sparse result, timeout, challenge or quota stop is not a request to log in.
  if (!isTikTokSearchLoginOnlyPause(api) || api.rows.length || api.rawItems !== 0
      || !(Date.parse(api.nextRetryAt) > +now) || Date.parse(api.lastFailure?.failedAt) > +now) return false;
  // A cooldown has zero rows by construction. Do not lose evidence of partial
  // results from the refused run when carrying it into another scheduled slot.
  if (!api.attemptedRequests && (previous.guestSearch
    ? previous.guestSearch.loginRequired !== true || previous.guestSearch.loginHold?.lastFailure?.failedAt !== api.lastFailure.failedAt
    : previous.apiDiscovery?.rawItems !== 0 || previous.apiCandidates > 0)) return false;
  return [api.postVisitStop, previous.apiDiscovery?.postVisitStop, previous.searchDiscovery?.postVisitStop]
    .every(stop => !stop || Date.parse(stop.retryAt) <= +now);
}

// A manual check may refresh just the locally cached "login required" answer
// after a new approval. It cannot grant a password attempt. Keep the bounded
// retry and every shared access restriction, including uncertain headers.
function checkGuestAccess(prior, previous, run, approval, now) {
  if (!approval || run?.event !== 'workflow_dispatch' || String(run.runAttempt) !== '1'
      || approval.version !== 1 || approval.bootstrapId !== TIKTOK_AUTH_BOOTSTRAP_ID
      || approval.sessionBlockedAt || approval.attempt !== null
      || (approval.accessPauseUntil && !(Date.parse(approval.accessPauseUntil) <= +now))
      || previous.cloudSession?.authenticated !== false || previous.apiCandidates !== 0
      || previous.guestSearch?.loginRequired !== true || previous.guestSearch.candidates !== 0
      || previous.guestSearch.loginHold?.lastFailure?.failedAt !== prior.lastFailure?.failedAt
      || prior.rawItems !== 0 || !isTikTokSearchLoginOnlyPause(prior) || tikTokPublicPostRetryAt(prior)
      || prior.publicNextRetryAt || !(Date.parse(prior.nextRetryAt) > +now)) return false;
  const start = Date.parse(approval.notBefore);
  return start > Date.parse(prior.lastFailure?.failedAt) && start <= +now && Date.parse(approval.expiresAt) > +now
    && [prior.postVisitStop, previous.apiDiscovery?.postVisitStop, previous.searchDiscovery?.postVisitStop]
      .every(stop => !stop || Date.parse(stop.retryAt) <= +now);
}

export async function collectCloudGuest({ previous, run, launch, search, allowLogin, approval, clock = () => new Date() }) {
  const now = clock();
  if (!previous?.apiDiscovery || typeof previous.apiDiscovery !== 'object'
      || Array.isArray(previous.apiDiscovery)) throw new Error('Missing previous TikTok access state');
  let prior = authenticatedTikTokSearchPrevious(previous, { now });
  // An authenticated success must not erase the still-active guest-only pause.
  const guestHold = previous.guestSearch?.loginHold;
  if (!prior.nextRetryAt && guestHold && isTikTokSearchLoginOnlyPause(guestHold) && Date.parse(guestHold.nextRetryAt) > +now) {
    prior = guestHold;
  }
  for (const date of [prior.nextRetryAt, prior.postVisitStop?.retryAt, previous.searchDiscovery?.postVisitStop?.retryAt]) {
    if (date && !Number.isFinite(Date.parse(date))) throw new Error('Invalid TikTok access deadline');
  }
  const checkPublicAccess = checkGuestAccess(prior, previous, run, approval, now);
  if (checkPublicAccess) prior = { ...prior, nextRetryAt: '',
    boundedRetry: { mode: 'single-request', failures: prior.boundedRetry?.failures === 2 ? 2 : 1 } };
  const options = { previous: prior, previousRunProvenance: previous.runProvenance,
    runProvenance: run, fullKeywordScan: true, verifiedAuthentication: false };
  let api;
  if (Date.parse(prior.nextRetryAt) > +now) {
    // No browser, homepage or search request during an existing pause.
    api = await runTikTokApiDiscovery({ ...options, now });
    const stop = [prior.postVisitStop, previous.searchDiscovery?.postVisitStop]
      .filter(item => Date.parse(item?.retryAt) > +now).sort((a, b) => Date.parse(b.retryAt) - Date.parse(a.retryAt))[0];
    if (stop) api.postVisitStop = stop;
  } else {
    const browser = await launch({ headless: true, env: cloudBrowserEnvironment() });
    try {
      const context = await browser.newContext({ viewport: { width: 1366, height: 900 },
        locale: 'de-AT', timezoneId: 'Europe/Vienna' });
      api = await search(await context.newPage(), options);
    } finally { await browser.close(); }
  }
  const finished = clock();
  const loginRequired = needsTikTokLogin(api, previous, finished);
  return { api, startedAt: +now, durationMs: Math.max(0, finished - now), loginRequired, checkPublicAccess,
    fallback: allowLogin === true && loginRequired };
}

// Only normalized guest results pass between the two steps of the same job.
// No captions or URLs in Actions outputs, caches or artifacts.
function identity(run, previous, env) {
  if (!trustedCloudSessionRun(env) || !env.RUNNER_TEMP || !run?.runId || !run.runAttempt || !run.checkoutSha)
    throw new Error('Untrusted TikTok job');
  return hash(JSON.stringify([run, previous]));
}
export function writeCloudGuest(guest, run, previous, env = process.env) {
  const data = JSON.stringify({ identity: identity(run, previous, env), guest });
  if (guest.api.rows.length > 1200 || Buffer.byteLength(data) > maxBytes) throw new Error('Oversized TikTok guest data');
  fs.writeFileSync(file(env), data, { mode: 0o600, flag: 'wx' });
  return hash(data);
}

export function readCloudGuest(run, previous, env = process.env) {
  const expected = identity(run, previous, env);
  const name = file(env);
  const stat = fs.lstatSync(name);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error('Invalid TikTok guest file');
  const data = fs.readFileSync(name);
  fs.unlinkSync(name);
  if (hash(data) !== env.TIKTOK_GUEST_DIGEST) throw new Error('TikTok guest result mismatch');
  const receipt = JSON.parse(data);
  if (receipt.identity !== expected) throw new Error('Stale TikTok guest result');
  return receipt.guest;
}

export async function sessionAfterGuest(guest, previous, restore, env = process.env, now = new Date()) {
  const admission = env.TIKTOK_LOGIN_ADMISSION;
  if (guest.fallback && needsTikTokLogin(guest.api, previous, now)
      && (admission === 'saved-session' || (admission === 'eligible-once' && guest.api.attemptedRequests > 0))) return restore();
  delete env.TIKTOK_SESSION_ENCRYPTION_KEY;
  return { authenticated: false, context: null, page: null,
    status: !guest.fallback ? 'guest-only' : 'login-fallback-unavailable' };
}

export function guestSummary(guest, admission) {
  const { api } = guest;
  return { attemptedRequests: api.attemptedRequests, candidates: api.rows.length,
    checkedPublicAccess: guest.checkPublicAccess === true,
    stoppedReason: api.stoppedReason, nextRetryAt: api.nextRetryAt,
    loginRequired: guest.loginRequired, fallbackRequested: guest.fallback, admission,
    ...(guest.loginRequired ? { loginHold: { stoppedReason: api.stoppedReason, nextRetryAt: api.nextRetryAt,
      nextKeywordIndex: api.nextKeywordIndex, boundedRetry: api.boundedRetry, lastFailure: api.lastFailure } } : {}) };
}
