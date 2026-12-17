import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildConfig, runMetaInstagramCollector } from '../scraper/meta-instagram-deals.js';
import { createSharedQuotaFetch } from '../scraper/instagram-shared-quota.js';

const now = new Date('2026-12-17T17:00:00Z');
const env = { INSTAGRAM_USER_ID: '123', INSTAGRAM_ACCESS_TOKEN: 'PRIVATE_TOKEN', META_INSTAGRAM_ACCOUNTS: 'testcafe' };
const image = id => ({ id, media_type: 'IMAGE', media_url: 'https://cdninstagram.com/' + id + '?fresh' });
const discovery = { business_discovery: { username: 'testcafe', name: 'Test Cafe', media: {
  data: ['101', '102'].map(id => ({
    ...image(id), media_url: 'https://cdninstagram.com/' + id + '?expired',
    caption: 'Wien Pizza', username: 'testcafe', timestamp: '2026-12-17T16:30:00Z',
    permalink: 'https://www.instagram.com/p/TESTABC' + id + '/',
  })),
} } };
const failure = (status, error, headers = {}) => Response.json({
  error: { message: 'PRIVATE_MESSAGE', ...error },
}, { status, headers });

async function collect(t, { limit = 8, sharedLimit = 12, fresh, discoveryHeaders, ads = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ff-media-graph-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = {
    ...buildConfig(env, now), hashtags: [], adLibraryToken: ads ? 'AD_TEST' : '', maxGraphRequests: limit, graphUsageThreshold: 80,
    mediaOcrEnabled: true, mediaOcrConcurrency: 2, mediaVisionEnabled: false, mediaLlmEnabled: false,
    statePath: join(root, 'state.json'), outputPath: join(root, 'deals.json'), graphEvidencePath: join(root, 'evidence.json'),
  };
  const endpoints = [];
  let state = { version: 1, pausedUntil: 0, reservations: [] }, revision = 0;
  const store = {
    read: async () => ({ state: structuredClone(state), revision }),
    compareAndSwap: async (old, value) => {
      if (revision !== old) return false;
      revision += 1;
      state = structuredClone(value);
      return true;
    },
  };
  // Exercise the real collector, Graph budget, shared admission, timeout
  // forwarding, OCR and refresh path. Only the wire and tools are simulated.
  const fetchImpl = createSharedQuotaFetch(async (url, init) => {
    const parsed = new URL(url);
    const id = parsed.pathname.split('/').pop();
    endpoints.push(id);
    assert.equal(parsed.hostname, 'graph.facebook.com');
    assert.equal(parsed.searchParams.get('access_token'), env.INSTAGRAM_ACCESS_TOKEN);
    assert.ok(init.signal instanceof AbortSignal);
    if (id === env.INSTAGRAM_USER_ID) return Response.json(discovery, { headers: discoveryHeaders });
    assert.ok(['101', '102'].includes(id));
    return fresh ? fresh(id, endpoints.length - 1) : Response.json(image(id));
  }, { store, blockSize: 1, maxRequestsPerHour: sharedLimit, usageThreshold: 95 });
  const result = await runMetaInstagramCollector({
    env, config, now, write: false, fetchImpl,
    paths: { watchlistPath: join(root, 'watchlist.json'), registryPath: join(root, 'registry.json'), candidatePaths: [] },
    mediaTools: { tesseract: true, ffmpeg: false, ffprobe: false },
    mediaFetchImpl: async url => url.endsWith('?expired')
      ? new Response(null, { status: 403 })
      : new Response('JPEG fixture', { headers: { 'content-type': 'image/jpeg' } }),
    execFileImpl: async () => ({ stdout: 'Pizza in Wien' }),
  });
  const graph = result.report.sources.instagramGraph;
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_TOKEN|PRIVATE_MESSAGE/);
  assert.equal(graph.sharedQuota.requests, endpoints.length);
  assert.equal(graph.sharedQuota.reserved, endpoints.length);
  assert.equal(graph.requestBudget.requests <= limit, true);
  assert.equal(endpoints[0], '123');
  assert.equal(graph.mediaEvidence.aiCalls, 0);
  assert.equal(graph.mediaEvidence.analyzed, 2);
  return { graph, ads: result.report.sources.adLibrary, media: graph.mediaEvidence, endpoints, state, backlog: result.state.mediaBacklog };
}

test('discovery and two successful refreshes are charged once to each ledger', async t => {
  const { graph, media, endpoints } = await collect(t);
  assert.deepEqual(endpoints.sort(), ['101', '102', '123']);
  assert.equal(graph.requestBudget.requests, 3);
  assert.equal(graph.requestBudget.stopped, false);
  assert.equal(media.mediaRefreshRecovered, 2);
});

test('exhaustion during discovery or between concurrent refreshes never reaches shared admission twice', async t => {
  for (const limit of [1, 2]) {
    const { graph, media, endpoints } = await collect(t, { limit });
    assert.equal(endpoints.length, limit);
    assert.equal(graph.requestBudget.requests, limit);
    assert.equal(graph.requestBudget.reason, 'request-budget');
    assert.equal(graph.budgetDeferred, true);
    assert.equal(media.mediaRefreshRecovered, limit - 1);
  }
});

test('a usage threshold during discovery or refresh prevents the next Graph call', async t => {
  const headers = { 'x-app-usage': JSON.stringify({ call_count: 80 }) };
  for (const first of [true, false]) {
    const { graph, endpoints } = await collect(t, {
      discoveryHeaders: first ? headers : {}, fresh: id => Response.json(image(id), { headers }),
    });
    assert.equal(endpoints.length, first ? 1 : 2);
    assert.equal(graph.requestBudget.reason, 'api-usage');
    assert.equal(graph.sharedQuota.stopped, false);
    assert.equal(graph.budgetDeferred, true);
  }
});

test('a full shared window still prevents refresh with available local Graph budget', async t => {
  const { graph, endpoints } = await collect(t, { sharedLimit: 1 });
  assert.equal(endpoints.length, 1);
  assert.equal(graph.sharedQuota.stopped, true);
  assert.equal(graph.sharedQuota.stopKind, 'budget');
  assert.equal(graph.budgetDeferred, true);
});

test('HTTP 429 persists the real shared cooldown, blocks queued refreshes and respects the longer hold', async t => {
  const start = Date.now();
  const { graph, endpoints, state } = await collect(t, {
    fresh: () => failure(429, { code: 4 }, { 'retry-after': '32400' }),
  });
  assert.equal(endpoints.length, 2);
  assert.equal(graph.requestBudget.reason, 'rate-limit');
  assert.equal(graph.sharedQuota.stopKind, 'rate-limit');
  assert.ok(state.pausedUntil >= start + 32400000);
  assert.equal(graph.budgetDeferred, true);
});

test('only an identified object-specific error lets an unrelated refresh proceed', async t => {
  for (const error of [{ code: 100, error_subcode: 33 }, { code: 803 }]) {
    const { endpoints, media } = await collect(t, {
      fresh: (id, index) => index === 1 ? failure(400, error) : Response.json(image(id)),
    });
    assert.equal(endpoints.length, 3);
    assert.equal(media.mediaRefreshRecovered, 1);
  }
});

test('authentication, general query failure, Retry-After, malformed reply and wrong ID stop the queue', async t => {
  for (const fresh of [
    () => failure(400, { code: 190 }),
    () => failure(403, { code: 100, error_subcode: 33 }),
    () => failure(400, { code: 100 }),
    () => failure(400, { code: 100, error_subcode: 33, is_transient: true }),
    () => failure(400, { code: 100, error_subcode: 33 }, { 'retry-after': '3600' }),
    () => failure(400, { code: 803 }, { 'retry-after': 'malformed' }),
    () => failure(500, { code: 803 }),
    () => new Response('bad JSON'),
    () => Response.json(image('999')),
    () => { throw new Error('PRIVATE_MESSAGE'); },
  ]) {
    const { endpoints, media } = await collect(t, { fresh });
    assert.equal(endpoints.length, 2);
    assert.equal(media.mediaRefreshRecovered, 0);
  }
});

test('an explicit Retry-After on HTTP 400 is honored before ads on the same host', async t => {
  const started = Date.now();
  const { graph, ads, endpoints, backlog } = await collect(t, {
    ads: true, fresh: () => failure(400, { code: 803 }, { 'retry-after': '32400' }),
  });
  assert.equal(endpoints.length, 2);
  assert.equal(graph.sharedQuota.stopped, false);
  assert.equal(ads.coverage.stopReason, 'graph-retry-after-before-ads');
  assert.equal(ads.coverage.requests, 0);
  assert.ok(Date.parse(ads.retryAt) >= started + 32400000);
  assert.ok(backlog.some(entry => Date.parse(entry.mediaRetry?.until) >= started + 32400000));
});
