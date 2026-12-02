import test from 'node:test';
import assert from 'node:assert/strict';
import { createTikTokBrowserSearch, createTikTokDirectSearch } from '../scraper/tiktok-browser-search.js';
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

const renderedFailure = (reason = 'ancillary-search-only') => ({
  rows: [], publicVideoLinks: [lead], transport: 'public-browser-search', attemptedRequests: 1,
  navigations: 1, searchRequests: 0, lastSearchResponse: null,
  stoppedReason: 'transport-unavailable', nextRetryAt: deadline,
  errors: [{ code: 'transport-unavailable', status: 0, transportReason: reason }],
  lastFailure: { code: 'transport-unavailable', status: 0, transportReason: reason,
    failedAt: failedAt.toISOString(), runProvenance: null },
});

test('both actual search transports stop on an HTTP200 document Retry-After before reading page state', async () => {
  for (const createTransport of [createTikTokBrowserSearch, createTikTokDirectSearch]) {
    const navigations = [];
    const page = {
      route: async () => {}, unroute: async () => {}, on: () => {}, off: () => {},
      goto: async url => {
        navigations.push(url);
        return { status: () => 200, ok: () => true, headerValue: async name => {
          assert.equal(name, 'retry-after'); return '172800';
        } };
      },
      title: never, locator: never, evaluate: never, waitForTimeout: never,
    };
    const transport = await createTransport(page);
    try {
      const result = await runTikTokApiDiscovery({ keywords: ['food', 'coffee'], now: failedAt,
        request: transport.request, wait: never });
      assert.equal(result.attemptedRequests, 1);
      assert.equal(result.errors[0].status, 200);
      assert.equal(result.errors[0].transportReason, 'document-http-error');
      assert.equal(result.nextRetryAt, '2026-12-04T20:57:14.412Z');
      assert.equal(navigations.length, 1);
      assert.equal(transport.stats.searchRequests, 0);
    } finally { await transport.close(); }
  }
});

test('proven local search absence retains only already rendered public links under the unchanged search pause', () => {
  const indexed = lead.replace('7551234567891234567', '7551234567891234568');
  for (const reason of ['ancillary-search-only', 'no-search-request', 'unrecognized-search-request', 'request-policy-blocked']) {
    const api = renderedFailure(reason);
    const snapshot = structuredClone(api);
    assert.deepEqual(selectTikTokPostVisits(api, [lead, indexed], 120), { urls: [lead], deferredWebVisits: 1 });
    assert.equal(tikTokPublicPostRetryAt(api), deadline, 'only rendered links get the local exception');
    assert.deepEqual(selectTikTokPostVisits(api, [lead, indexed], 0).urls, []);
    assert.deepEqual(api, snapshot);
  }
});

test('an observed empty HTTP200 can retain its rendered link, while unknown responses and all real refusals cannot', () => {
  const empty = renderedFailure('empty-response');
  empty.searchRequests = 1;
  empty.errors[0].status = 200;
  empty.lastFailure = { ...empty.lastFailure, status: 200, retryAfterProvided: false };
  empty.lastSearchResponse = { status: 200, retryAfterProvided: false, bodyState: 'declared-empty', declaredBytes: 0 };
  assert.deepEqual(selectTikTokPostVisits(empty, [lead], 120).urls, [lead]);
  for (const variant of [
    { postVisitStop: { status: 403, retryAt: deadline } },
    { postVisitStop: { status: 429 } },
    { retryAfter: '3600' },
    { errors: [{ ...empty.errors[0], retryAfter: '3600' }] },
    { lastFailure: { ...empty.lastFailure, retryAfterProvided: true } },
    { lastSearchResponse: { ...empty.lastSearchResponse, retryAfterProvided: true } },
    { lastSearchResponse: { ...empty.lastSearchResponse, retryAfterProvided: undefined } },
    { lastSearchResponse: { ...empty.lastSearchResponse, status: 429 } },
    { lastSearchResponse: { ...empty.lastSearchResponse, declaredBytes: 10 } },
    { nextRetryAt: new Date(Date.parse(deadline) + 1).toISOString() },
    { stoppedReason: 'api-cooldown' },
    { transport: 'direct-browser-search' },
  ]) assert.deepEqual(selectTikTokPostVisits({ ...empty, ...variant }, [lead], 120).urls, [], JSON.stringify(variant));
  for (const reason of ['access-challenge', 'login-wall', 'response-timeout', 'request-failed', 'document-http-error']) {
    assert.deepEqual(selectTikTokPostVisits(renderedFailure(reason), [lead], 120).urls, []);
  }
  const provider = previous();
  provider.publicVideoLinks = [lead];
  provider.lastFailure = { ...provider.lastFailure, providerSignal: 'throttled' };
  assert.deepEqual(selectTikTokPostVisits(provider, [lead], 120).urls, []);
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

test('fresh authentication after repeated post-expiry public runs releases only the proven guest request cap', async () => {
  const afterExpiry = new Date(Date.parse(deadline) + 3600000);
  const first = tikTokPublicOnlyAccess({ apiDiscovery: previous() }, afterExpiry);
  const second = tikTokPublicOnlyAccess({ apiDiscovery: first }, new Date(+afterExpiry + 3600000));
  assert.equal(first.nextRetryAt, '');
  assert.equal(second.nextRetryAt, '');
  assert.equal(second.searchLoginOnlyPause, true);
  assert.deepEqual(second.boundedRetry, previous().boundedRetry);
  const ready = authenticatedTikTokSearchPrevious({ apiDiscovery: second },
    { verifiedAuthentication: true, now: new Date(+afterExpiry + 7200000) });
  assert.equal(ready.boundedRetry, undefined);
  assert.deepEqual(ready.lastFailure, previous().lastFailure);
  let requests = 0;
  const result = await runTikTokApiDiscovery({ previous: ready, now: afterExpiry, fullKeywordScan: true,
    keywords: Array.from({ length: 14 }, (_, index) => `term${index}`), normalize: item => item,
    request: async () => {
      const start = requests++ * 30;
      return { ok: true, status: 200, retryAfter: null, body: { status_code: 0, has_more: true,
        data: Array.from({ length: 30 }, (_, index) => ({ url: `https://fixture.invalid/${start + index}` })) } };
    }, wait: async () => {} });
  assert.equal(requests, 40);
  assert.equal(result.rows.length, 1200);
  assert.equal(result.stoppedReason, 'candidate-limit');
  for (const changes of [{ searchLoginOnlyPause: false }, { searchLoginOnlyPause: undefined },
    { publicAccessCheckedAt: now.toISOString() }, { publicAccessCheckedAt: undefined },
    { lastFailure: { ...second.lastFailure, retryAfterProvided: true } }]) {
    const unknown = { ...second, ...changes };
    assert.equal(authenticatedTikTokSearchPrevious({ apiDiscovery: unknown },
      { verifiedAuthentication: true, now: afterExpiry }), unknown);
  }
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
