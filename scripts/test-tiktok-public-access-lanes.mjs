import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authenticatedTikTokSearchPrevious, isTikTokSearchLoginOnlyPause, runTikTokApiDiscovery,
  selectTikTokPostVisits, tikTokDiscoveryHealth, tikTokPublicOnlyAccess, tikTokPublicPostRetryAt,
} from '../scraper/tiktok-search-discovery.js';

const failedAt = new Date('2026-12-02T20:57:14.412Z');
const now = new Date('2026-12-03T05:15:00Z');
const deadline = '2026-12-03T20:57:14.412Z';
const lead = 'https://www.tiktok.com/@vienna.cafe/video/7551234567891234567';
const never = async () => assert.fail('offline test must not request or wait');
const loginFailure = () => ({ status: 200, code: 'provider-error', providerCode: '2483', providerSignal: 'login-required' });
const previous = () => ({
  rows: [], errors: [loginFailure()], attemptedRequests: 1, rawItems: 0,
  nextRetryAt: deadline, stoppedReason: 'provider-error', nextKeywordIndex: 4,
  boundedRetry: { mode: 'single-request', failures: 2 },
  lastSearchResponse: { status: 200, retryAfterProvided: false },
  lastFailure: { ...loginFailure(), failedAt: failedAt.toISOString(), retryAfterProvided: false,
    runProvenance: { runId: 'offline-fixture' } },
});

test('proven search-only login pause permits public originals while preserving the direct clock and evidence', async () => {
  const original = previous();
  const snapshot = structuredClone(original);
  const access = tikTokPublicOnlyAccess({ apiDiscovery: original }, now);
  assert.equal(access.nextRetryAt, deadline);
  assert.equal(access.publicNextRetryAt, '');
  assert.equal(access.searchLoginOnlyPause, true);
  assert.equal(access.stoppedReason, 'public-only');
  assert.deepEqual(access.lastFailure, original.lastFailure);
  assert.deepEqual(access.boundedRetry, original.boundedRetry);
  assert.deepEqual(selectTikTokPostVisits(access, [lead], 120), { urls: [lead], deferredWebVisits: 0 });
  const repeated = tikTokPublicOnlyAccess({ apiDiscovery: access }, new Date(+now + 3600000));
  assert.equal(repeated.nextRetryAt, deadline);
  assert.equal(repeated.publicNextRetryAt, '');
  const direct = await runTikTokApiDiscovery({ previous: repeated, now, keywords: ['food'], request: never, wait: never });
  assert.equal(direct.attemptedRequests, 0);
  assert.equal(direct.nextRetryAt, deadline);
  assert.deepEqual(original, snapshot);
});

test('actual response parser requires observed absent Retry-After before separating search and public access', async () => {
  for (const [retryAfter, allowed] of [[null, true], [undefined, false], ['', false], ['3600', false], ['172800', false]]) {
    let requests = 0;
    const api = await runTikTokApiDiscovery({ keywords: ['food', 'coffee'], now: failedAt,
      request: async () => { requests++; return { ok: true, status: 200, retryAfter,
        body: { status_code: 2483, status_msg: 'Please login your account first' } }; }, wait: never });
    assert.equal(requests, 1);
    assert.equal(isTikTokSearchLoginOnlyPause(api), allowed);
    const access = tikTokPublicOnlyAccess({ apiDiscovery: api }, now);
    assert.equal(selectTikTokPostVisits(access, [lead], 120).urls.length, allowed ? 1 : 0);
    assert.equal(access.nextRetryAt, api.nextRetryAt);
  }
});

test('unknown, contradictory, provider-timed, global and session refusals fail closed even with forged derived fields', () => {
  const variants = [
    { lastFailure: { ...previous().lastFailure, status: 403 } },
    { lastFailure: { ...previous().lastFailure, status: 429 } },
    { lastFailure: { ...previous().lastFailure, providerSignal: 'access-challenge' } },
    { lastFailure: { ...previous().lastFailure, providerSignal: undefined } },
    { lastFailure: { ...previous().lastFailure, providerCode: '7' } },
    { lastFailure: { ...previous().lastFailure, retryAfterProvided: undefined } },
    { lastFailure: { ...previous().lastFailure, retryAfterProvided: true } },
    { lastFailure: { ...previous().lastFailure, failedAt: null } },
    { lastFailure: { ...previous().lastFailure, transportReason: 'access-challenge' } },
    { lastFailure: { ...previous().lastFailure, retryAfter: '3600' } },
    { nextRetryAt: new Date(Date.parse(deadline) + 1).toISOString() },
    { stoppedReason: 'session-unavailable' },
    { lastSearchResponse: { status: 403, retryAfterProvided: false } },
    { lastSearchResponse: { status: 200 } },
    { errors: [{ ...loginFailure(), status: 429 }] },
    { errors: [{ ...loginFailure(), retryAt: deadline }] },
    { retryAfter: '3600' },
  ];
  for (const variant of variants) {
    const api = { ...previous(), publicNextRetryAt: '', searchLoginOnlyPause: true, ...variant };
    assert.equal(isTikTokSearchLoginOnlyPause(api), false, JSON.stringify(variant));
    assert.ok(tikTokPublicPostRetryAt(api));
    const held = tikTokPublicOnlyAccess({ apiDiscovery: api }, now);
    assert.deepEqual(selectTikTokPostVisits(held, [lead], 120).urls, []);
    const repeated = tikTokPublicOnlyAccess({ apiDiscovery: held }, new Date(+now + 1));
    assert.deepEqual(selectTikTokPostVisits(repeated, [lead], 120).urls, []);
    assert.equal(authenticatedTikTokSearchPrevious({ apiDiscovery: api }, { verifiedAuthentication: true, now }), api);
  }
});

test('an original-video refusal blocks all public links until its own deadline without extending search holds', () => {
  const publicDeadline = '2026-12-03T06:00:00.000Z';
  const api = previous();
  api.postVisitStop = { status: 403, transportReason: 'access-challenge', retryAt: publicDeadline };
  const held = tikTokPublicOnlyAccess({ apiDiscovery: api }, now);
  assert.equal(held.nextRetryAt, deadline);
  assert.equal(held.publicNextRetryAt, publicDeadline);
  held.publicVideoLinks = [lead];
  assert.deepEqual(selectTikTokPostVisits(held, [lead], 120).urls, []);
  assert.equal(authenticatedTikTokSearchPrevious({ apiDiscovery: api }, { verifiedAuthentication: true, now }), api);
  const ready = tikTokPublicOnlyAccess({ apiDiscovery: held }, new Date(publicDeadline));
  assert.equal(ready.nextRetryAt, deadline);
  assert.equal(ready.publicNextRetryAt, '');
  assert.deepEqual(selectTikTokPostVisits(ready, [lead], 120).urls, [lead]);
  const laterDeadline = '2026-12-04T06:00:00.000Z';
  const later = tikTokPublicOnlyAccess({ apiDiscovery: api,
    searchDiscovery: { postVisitStop: { status: 429, retryAt: laterDeadline } } }, now);
  assert.equal(later.nextRetryAt, laterDeadline);
  assert.equal(later.publicNextRetryAt, laterDeadline);
});

test('a public refusal observed after planning overrides an earlier cleared public deadline', () => {
  const access = tikTokPublicOnlyAccess({ apiDiscovery: previous() }, now);
  assert.equal(access.publicNextRetryAt, '');
  access.postVisitStop = { status: 429, retryAt: '2026-12-03T06:00:00.000Z' };
  assert.equal(tikTokPublicPostRetryAt(access), access.postVisitStop.retryAt);
  assert.deepEqual(selectTikTokPostVisits(access, [lead], 120).urls, []);
  assert.equal(tikTokDiscoveryHealth(access, { attemptedQueries: 1 }).status, 'discovery-degraded');
});

test('authenticated transition requires verified authentication and only clears a proven local search hold', () => {
  const api = previous();
  const report = { apiDiscovery: api };
  const snapshot = structuredClone(api);
  assert.equal(authenticatedTikTokSearchPrevious(report, { now }), api);
  assert.equal(authenticatedTikTokSearchPrevious(report, { verifiedAuthentication: 'true', now }), api);
  const ready = authenticatedTikTokSearchPrevious(report, { verifiedAuthentication: true, now });
  assert.equal(ready.nextRetryAt, '');
  assert.equal(ready.boundedRetry, undefined);
  assert.deepEqual(ready.errors, api.errors);
  assert.deepEqual(ready.lastFailure, api.lastFailure);
  assert.equal(ready.nextKeywordIndex, api.nextKeywordIndex);
  assert.equal(ready.authenticatedSearchTransition.reason, 'verified-authentication-after-search-login-required');
  for (const stop of [{ retryAt: deadline }, { status: 429 }]) {
    assert.equal(authenticatedTikTokSearchPrevious({ ...report, searchDiscovery: { postVisitStop: stop } },
      { verifiedAuthentication: true, now }), api);
  }
  assert.deepEqual(api, snapshot);
});

test('a later search-side public refusal also holds direct requests after the old API clock expires', async () => {
  const api = previous();
  const afterSearchPause = new Date(Date.parse(deadline) + 3600000);
  const publicDeadline = '2026-12-05T05:00:00.000Z';
  const report = { apiDiscovery: api, searchDiscovery: { postVisitStop: { status: 429, retryAt: publicDeadline } } };
  for (const verifiedAuthentication of [false, true]) {
    const held = authenticatedTikTokSearchPrevious(report, { verifiedAuthentication, now: afterSearchPause });
    assert.equal(held.nextRetryAt, publicDeadline);
    assert.deepEqual(held.boundedRetry, api.boundedRetry);
    assert.deepEqual(held.lastFailure, api.lastFailure);
    const result = await runTikTokApiDiscovery({ previous: held, now: afterSearchPause,
      keywords: ['food'], request: never, wait: never });
    assert.equal(result.attemptedRequests, 0);
    assert.equal(result.nextRetryAt, publicDeadline);
  }
  assert.equal(api.nextRetryAt, deadline);
});

test('public health reports actual public failures and deferred transient reads without treating a search-only pause as failure', () => {
  const api = tikTokPublicOnlyAccess({ apiDiscovery: previous() }, now);
  const search = { attemptedQueries: 1, errors: [] };
  assert.deepEqual(tikTokDiscoveryHealth(api, search, 1, { publicVisits: [{ originalUrl: lead }] }),
    { status: 'completed', outputPreserved: false });
  assert.equal(tikTokDiscoveryHealth(api, search, 0, { publicVisits: [{}] }).status, 'discovery-degraded');
  assert.equal(tikTokDiscoveryHealth(api, { ...search, deferredUnavailableOriginals: 1 }, 1,
    { publicVisits: [{ originalUrl: lead }] }).status, 'discovery-degraded');
  assert.equal(tikTokDiscoveryHealth(api, { ...search, nextRetryAt: deadline }).status, 'discovery-degraded');
});
