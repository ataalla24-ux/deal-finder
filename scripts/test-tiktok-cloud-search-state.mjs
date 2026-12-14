import assert from 'node:assert/strict';
import test from 'node:test';
import {
  authenticatedTikTokSearchPrevious, isTikTokSearchLoginOnlyPause, runTikTokApiDiscovery,
  tikTokPublicOnlyAccess, tikTokPublicPostRetryAt,
} from '../scraper/tiktok-search-discovery.js';

const now = new Date('2026-12-14T12:30:00Z');
const later = new Date(+now + 3600000);
const deadline = new Date(+now + 86400000).toISOString();
const loginRequired = async () => ({ ok: true, status: 200, retryAfter: null,
  body: { status_code: 2483, status_msg: 'Please login your account first' } });
const verified = { now: later, verifiedAuthentication: true };
const refuse = options => runTikTokApiDiscovery({
  keywords: ['food', 'coffee'], now, request: loginRequired, runProvenance: { runId: '51' }, ...options,
});
const serialize = value => JSON.parse(JSON.stringify(value));

test('a verified-session rejection stays held through direct cooldowns and public-only runs', async () => {
  const first = await refuse({ verifiedAuthentication: true });
  assert.equal(first.attemptedRequests, 1);
  assert.equal(first.lastFailure.authenticatedSearch, true);
  assert.equal(first.searchLoginOnlyPause, false);
  assert.equal(isTikTokSearchLoginOnlyPause({ ...first, searchLoginOnlyPause: true }), false);
  let state = first;
  for (const step of ['direct', 'public', 'direct', 'direct']) {
    const report = { apiDiscovery: serialize(state) };
    const previous = authenticatedTikTokSearchPrevious(report, verified);
    assert.equal(previous.nextRetryAt, deadline);
    assert.equal(previous.authenticatedSearchTransition, undefined);
    state = step === 'direct' ? await refuse({ previous, ...verified }) : tikTokPublicOnlyAccess(report, later);
    assert.equal(state.stoppedReason, 'api-cooldown');
    assert.equal(state.attemptedRequests, 0);
    assert.equal(tikTokPublicPostRetryAt(state), deadline);
    assert.deepEqual(state.lastFailure, first.lastFailure);
  }
  const recovered = await runTikTokApiDiscovery({ keywords: ['food'], previous: state, now: new Date(deadline),
    verifiedAuthentication: true, request: async () => ({ ok: true, status: 200, body: { data: [] } }) });
  assert.equal(recovered.attemptedRequests, 1);
  assert.equal(recovered.lastFailure, undefined);
  assert.equal(recovered.nextRetryAt, '');
});

test('a guest hold can be lifted by verified login once, then a refusal belongs to that session', async () => {
  const guest = await refuse({ previous: { boundedRetry: { mode: 'single-request', failures: 1 } } });
  const held = await refuse({ previous: guest, now: later });
  assert.equal(held.attemptedRequests, 0);
  assert.equal(isTikTokSearchLoginOnlyPause(held), true);
  const previous = authenticatedTikTokSearchPrevious({ apiDiscovery: held }, verified);
  assert.equal(previous.nextRetryAt, '');
  assert.equal(previous.boundedRetry, undefined);
  const retry = await refuse({ previous, ...verified });
  assert.equal(retry.attemptedRequests, 1);
  assert.equal(isTikTokSearchLoginOnlyPause(retry), false);
  assert.equal(authenticatedTikTokSearchPrevious({ apiDiscovery: retry }, verified).nextRetryAt,
    new Date(+later + 86400000).toISOString());
});

test('legacy matching authenticated scans stay held while an independent guest probe uses its own run', async () => {
  const apiDiscovery = await refuse();
  const report = { cloudSession: { authenticated: true }, runProvenance: { runId: '51' }, apiDiscovery };
  const previous = authenticatedTikTokSearchPrevious(report, verified);
  assert.equal(previous.nextRetryAt, deadline);
  assert.equal(isTikTokSearchLoginOnlyPause(previous), false);
  assert.equal(tikTokPublicOnlyAccess(report, later).publicNextRetryAt, deadline);
  const separate = { ...report, runProvenance: { runId: '50' } };
  assert.equal(authenticatedTikTokSearchPrevious(separate, verified).nextRetryAt, '');
  const signedIn = await refuse({ verifiedAuthentication: true });
  assert.equal(authenticatedTikTokSearchPrevious({ ...separate, apiDiscovery: signedIn }, verified).nextRetryAt, deadline);
});

test('1,200 unique video IDs fit in one run despite handles changing between results', async () => {
  let index = 0;
  const result = await runTikTokApiDiscovery({
    keywords: Array.from({ length: 28 }, (_, i) => 'term-' + i), now, fullKeywordScan: true,
    verifiedAuthentication: true, normalize: item => item,
    request: async ({ count }) => ({ ok: true, status: 200, body: {
      data: Array.from({ length: count }, () => {
        const n = index++;
        const id = 7710000000000000000n + BigInt(Math.floor(n / 2));
        return { url: 'https://www.tiktok.com/@' + (n % 2 ? 'other' : 'first') + '/video/' + id };
      }),
    } }),
  });
  assert.equal(result.stoppedReason, 'candidate-limit');
  assert.equal(result.rows.length, 1200);
  assert.equal(result.attemptedRequests, 80);
  assert.equal(result.rawItems, 2400);
  assert.equal(result.normalizedItems, 2399);
  assert.equal(new Set(result.rows.map(row => row.data.url.split('/').pop())).size, 1200);
  assert.ok(result.rows.every(row => row.data.url.includes('/@first/')));
});

test('other hosts still deduplicate by exact URL and one-request bounds remain in force', async () => {
  const urls = ['https://fixture.invalid/@first/video/7710000000000000000',
    'https://fixture.invalid/@other/video/7710000000000000000'];
  const result = await runTikTokApiDiscovery({
    keywords: ['first', 'second'], now, fullKeywordScan: true,
    previous: { boundedRetry: { mode: 'single-request', failures: 2 } }, normalize: url => ({ url }),
    request: async () => ({ ok: true, status: 200, body: { data: [...urls, ...urls] } }),
  });
  assert.deepEqual(result.rows.map(row => row.data.url), urls);
  assert.equal(result.attemptedRequests, 1);
});
