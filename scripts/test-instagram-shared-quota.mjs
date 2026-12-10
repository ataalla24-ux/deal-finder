import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createSharedQuotaFetch, githubQuotaStore, sharedInstagramFetch } from '../scraper/instagram-shared-quota.js';

const HOUR = 3600000;
let cachedReads = 0;
const conditionalStore = githubQuotaStore({ GITHUB_REPOSITORY: 'owner/repo', GH_TOKEN: 'test-token' }, async (url, init) => {
  if (url.includes('/git/ref/')) return Response.json({});
  cachedReads += 1;
  if (init.headers['If-None-Match'] === '"verified-state"') return new Response(null, { status: 304 });
  return Response.json({ content: Buffer.from(JSON.stringify({ version: 1, reservations: [], pausedUntil: 0 })).toString('base64'), sha: 'state-sha' },
    { headers: { etag: '"verified-state"' } });
});
const conditionalFirst = await conditionalStore.read();
conditionalFirst.state.pausedUntil = 999;
const conditionalSecond = await conditionalStore.read();
assert.equal(conditionalSecond.state.pausedUntil, 0, 'cached state cannot be mutated by callers');
assert.equal(conditionalSecond.revision, 'state-sha');
assert.equal(cachedReads, 2, 'still observe global pauses via conditional polling, not a stale local-only lease');

// A conflicting writer invalidates our ETag. Otherwise a stale conditional
// response can keep all bounded CAS retries on the same rejected revision.
for (const status of [409, 422]) {
  let conflict = false;
  const waits = [];
  const conflictingStore = githubQuotaStore({ GITHUB_REPOSITORY: 'owner/repo', GH_TOKEN: 'test-token' }, async (url, init) => {
    if (url.includes('/git/ref/')) return Response.json({});
    if (init.method === 'PUT') { conflict = true; return Response.json({}, { status }); }
    if (conflict) assert.equal(init.headers['If-None-Match'], undefined, 'SHA conflict must invalidate the cached ETag');
    return Response.json({ content: Buffer.from(JSON.stringify({ version: 1, reservations: [], pausedUntil: conflict ? 1234 : 0 })).toString('base64'),
      sha: conflict ? 'concurrent-sha' : 'old-sha' }, { headers: { etag: '"old-etag"' } });
  }, { sleep: async ms => waits.push(ms) });
  const original = await conflictingStore.read();
  assert.equal(await conflictingStore.compareAndSwap(original.revision, original.state), false);
  const current = await conflictingStore.read();
  assert.equal(current.revision, 'concurrent-sha');
  assert.equal(current.state.pausedUntil, 1234, 'never overwrite another runner\'s pause');
  assert.equal(waits.length, 1);
  assert(waits[0] >= 200 && waits[0] <= 500, 'conflict backoff is bounded within the existing retry count');
}
let now = Date.parse('2026-09-07T20:00:00Z');
const makeStore = (initial = {}) => {
  let state = { version: 1, reservations: [], pausedUntil: 0, ...initial };
  let revision = 0;
  return {
    async read() { return { state: structuredClone(state), revision }; },
    async compareAndSwap(expected, next) {
      if (expected !== revision) return false;
      state = structuredClone(next); revision += 1; return true;
    },
  };
};
let store = makeStore();
let calls = 0;
const response = async () => { calls += 1; return Response.json({ data: [] }); };
const worker = (s = store, fetcher = response) => createSharedQuotaFetch(fetcher, { store: s, clock: () => now });
const a = worker(), b = worker(), c = worker();
for (let i = 0; i < 50; i += 1) await Promise.all([a('unused'), b('unused'), c('unused')]);
assert.equal(calls, 150);
await assert.rejects(worker()('unused'), { code: 'SCAN_BUDGET' });
assert.equal(calls, 150);

// A normal run can fill the ledger. Once Wien Combined is actively waiting,
// simultaneous readers must leave the first released capacity to it.
const nearRelease = now + 389000;
const protectedStore = makeStore({ reservations: [
  { id: 'general-retained', count: 182, expiresAt: now + HOUR },
  { id: 'general-expiring', count: 8, expiresAt: nearRelease },
] });
let resumeCombined;
let reportWaiting;
const waiting = new Promise((resolve) => { reportWaiting = resolve; });
const combined = createSharedQuotaFetch(response, { store: protectedStore, clock: () => now,
  maxRequestsPerHour: 190, lane: 'wien-combined', waitForBudgetMs: 480000, minRequestIntervalMs: 3000,
  sleep: async (ms) => {
    if (!resumeCombined) {
      await new Promise((resume) => { resumeCombined = resume; reportWaiting(ms); });
    } else {
      now += ms;
    }
  },
});
const ordinary = () => createSharedQuotaFetch(response, { store: protectedStore, clock: () => now, maxRequestsPerHour: 190 });
calls = 0;
const firstCombined = combined('unused');
assert.equal(await waiting, 389001, 'the recent six-minute-and-29-second failure fits the bound');
now = nearRelease + 1;
await assert.rejects(ordinary()('unused'), { quotaReason: 'budget' });
assert.equal(calls, 0, 'regular runners cannot take the newly released priority capacity');
resumeCombined();
await firstCombined;
for (let call = 1; call < 8; call += 1) await combined('unused');
assert.equal(calls, 8);
assert.equal(combined.quotaStats.limitPerHour, 190);
assert.equal(combined.quotaStats.pacingMs, 21000);
assert.equal((await protectedStore.read()).state.reservations.reduce((sum, row) => sum + row.count, 0), 190);
await assert.rejects(combined('unused'), { quotaReason: 'budget' });
assert.equal(calls, 8);

// The priority claim is limited to the active wait. It does not lower ordinary
// capacity at other times and cannot bypass a provider cooldown.
const inactivePriority = makeStore({ wienCombinedPriorityUntil: now - 1, reservations: [
  { id: 'other-187', count: 187, expiresAt: now + HOUR },
] });
const idleOrdinary = createSharedQuotaFetch(response, { store: inactivePriority, clock: () => now, maxRequestsPerHour: 190 });
for (let call = 0; call < 3; call += 1) await idleOrdinary('unused');
await assert.rejects(idleOrdinary('unused'), { quotaReason: 'budget' });
const pauseStore = makeStore({ pausedUntil: now + HOUR });
const pausedCombined = createSharedQuotaFetch(response, { store: pauseStore, clock: () => now, maxRequestsPerHour: 190,
  lane: 'wien-combined', waitForBudgetMs: 480000 });
await assert.rejects(pausedCombined('unused'), { quotaReason: 'cooldown' });
assert.equal(calls, 11);
assert.equal((await pauseStore.read()).state.wienCombinedPriorityUntil, undefined);

// Reservations outlive their spend deadline by one hour; late spends cannot
// disappear from the ledger early, even if a runner stalls for several minutes.
store = makeStore(); calls = 0;
const slow = worker(); await slow('unused');
now += 4 * 60000; await slow('unused');
assert.equal(slow.quotaStats.reserved, 5);
now += 2 * 60000; await slow('unused');
assert.equal(slow.quotaStats.reserved, 10);
let snapshot = await store.read();
assert.equal(snapshot.state.reservations[0].expiresAt, now - 6 * 60000 + HOUR + 5 * 60000);

// A code-4 throttle returned as HTTP 400 pauses *other* jobs, including one
// already holding unused slots. This is not limited to HTTP 429.
store = makeStore(); calls = 0;
const other = worker(); await other('unused');
await worker(store, async () => Response.json({ error: { code: 4 } }, { status: 400 }))('unused');
await assert.rejects(other('unused'), { code: 'SCAN_BUDGET' });
assert.equal(calls, 1);
assert.equal(other.quotaStats.retryAt, new Date(now + HOUR).toISOString(), 'shared cooldown exposes its actual retry time');
now += HOUR + 1;
await worker()('unused');
assert.equal(calls, 2);

// CPU usage can throttle before call_count. Honor a longer Retry-After too.
store = makeStore();
await worker(store, async () => Response.json({}, { headers: { 'x-app-usage': '{"call_count":3,"total_cputime":86}', 'retry-after': '7200' } }))('unused');
assert.equal((await store.read()).state.pausedUntil, now + 2 * HOUR);

// Contention never admits calls without a committed reservation; corrupt or
// inaccessible storage fails closed instead of silently using a local budget.
calls = 0;
await assert.rejects(worker({ read: async () => { throw new Error('offline'); } })('unused'), { code: 'SCAN_BUDGET' });
await assert.rejects(worker({ read: makeStore().read, compareAndSwap: async () => false })('unused'), { code: 'SCAN_BUDGET' });
assert.equal(calls, 0);
assert.throws(() => sharedInstagramFetch(response, { INSTAGRAM_SHARED_QUOTA_ENABLED: '1' }), { code: 'SCAN_BUDGET' });

// Exercise GitHub adapter initialization, SHA conflicts and secret-free state.
const requests = [];
let saved = null;
const github = githubQuotaStore({ GITHUB_REPOSITORY: 'owner/repo', GH_TOKEN: 'private-test-token' }, async (url, init) => {
  requests.push({ url, method: init.method, body: init.body });
  if (url.includes('/git/ref/heads/automation')) return Response.json({}, { status: 404 });
  if (url.endsWith('/git/ref/heads/main')) return Response.json({ object: { sha: 'main-sha' } });
  if (url.endsWith('/git/refs')) return Response.json({}, { status: 201 });
  if (init.method === 'GET') return saved ? Response.json({ content: Buffer.from(JSON.stringify(saved)).toString('base64'), sha: 'current' }) : Response.json({}, { status: 404 });
  const body = JSON.parse(init.body);
  if (body.sha && body.sha !== 'current') return Response.json({}, { status: 409 });
  saved = JSON.parse(Buffer.from(body.content, 'base64').toString());
  assert(!JSON.stringify(saved).includes('private-test-token'));
  assert.equal(body.branch, 'automation/instagram-quota');
  return Response.json({}, { status: 201 });
});
const empty = await github.read();
assert.equal(empty.revision, 'current');
assert(empty.state.pausedUntil > Date.now() + HOUR);
assert.equal(await github.compareAndSwap('current', empty.state), true);
assert.equal((await github.read()).revision, 'current');
assert.equal(await github.compareAndSwap('stale', empty.state), false);
assert(requests.every((r) => r.url.startsWith('https://api.github.com/repos/owner/repo/')));

const limited = githubQuotaStore({ GITHUB_REPOSITORY: 'owner/repo', GH_TOKEN: 'secret-fixture' }, async () =>
  Response.json({ message: 'API rate limit exceeded secret-fixture' }, { status: 403, headers: {
    'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil(Date.now() / 1000) + 120),
  } }));
await assert.rejects(limited.read(), (error) => {
  assert.equal(error.code, 'SCAN_BUDGET');
  assert.equal(error.storage.provider, 'github');
  assert.equal(error.storage.httpStatus, 403);
  assert.equal(error.storage.rateLimited, true);
  assert(Date.parse(error.storage.retryAt) >= Date.now() + 119000);
  assert(!error.message.includes('secret-fixture'));
  return true;
});
const forbidden = githubQuotaStore({ GITHUB_REPOSITORY: 'owner/repo', GH_TOKEN: 'secret-fixture' }, async () =>
  Response.json({ message: 'Resource not accessible by integration' }, { status: 403 }));
await assert.rejects(forbidden.compareAndSwap('revision', {}), (error) => {
  assert.equal(error.storage.rateLimited, false, 'permission failure is not mislabeled as exhausted quota');
  assert.equal(error.storage.operation, 'write-state');
  return true;
});

// A paid-for/reserved successful Graph response must not be discarded merely
// because the subsequent telemetry write failed. No later call may slip through.
store = makeStore(); calls = 0;
const telemetryStore = { read: store.read, compareAndSwap: async (revision, next) => {
  if (next.metaUsage) throw Object.assign(new Error('GitHub unavailable'), { code: 'SCAN_BUDGET', storage: {
    provider: 'github', operation: 'write-state', httpStatus: 503, rateLimited: false, retryAt: '',
  } });
  return store.compareAndSwap(revision, next);
} };
const preserveResponse = worker(telemetryStore, async () => {
  calls += 1;
  return Response.json({ data: [{ id: 'fresh-post' }] }, { headers: { 'x-app-usage': '{"call_count":20}' } });
});
assert.equal((await (await preserveResponse('unused')).json()).data[0].id, 'fresh-post');
assert.equal(preserveResponse.quotaStats.stopped, true);
assert.equal(preserveResponse.quotaStats.storageFailure.httpStatus, 503);
await assert.rejects(preserveResponse('unused'), { code: 'SCAN_BUDGET' });
await assert.rejects(preserveResponse('unused'), { code: 'SCAN_BUDGET' });
assert.equal(calls, 1);
assert((preserveResponse.quotaStats.reason.match(/Instagram shared quota paused:/g) || []).length <= 1);

// A server error can arrive before OR after the conditional write commits.
// Reconcile without a cached response before retrying the same SHA once.
const originalQuota = { version: 1, reservations: [], pausedUntil: 0 };
const intendedQuota = { ...originalQuota, pausedUntil: 1234 };
for (const scenario of ['before-commit', 'after-commit', 'second-commit', 'persistent', 'concurrent', 'read-failed', 'malformed-read', 'rate-limit', 'long-retry']) {
  let writes = 0, reads = 0;
  const waits = [];
  const resilientStore = githubQuotaStore({ GITHUB_REPOSITORY: 'owner/repo', GH_TOKEN: 'secret-fixture' }, async (url, init) => {
    if (init.method === 'PUT') {
      writes += 1;
      const body = JSON.parse(init.body);
      assert.equal(body.sha, 'original-sha', 'never overwrite a concurrent revision');
      assert.deepEqual(JSON.parse(Buffer.from(body.content, 'base64').toString()), intendedQuota);
      if (scenario === 'before-commit' && writes === 2) return Response.json({}, { status: 200 });
      if (scenario === 'rate-limit') return Response.json({}, { status: 429 });
      return Response.json({}, { status: 500, headers: scenario === 'long-retry' ? { 'retry-after': '120' } : {} });
    }
    reads += 1;
    assert(!init.headers['If-None-Match'], 'uncertain writes require an uncached reconciliation');
    if (scenario === 'read-failed') return Response.json({}, { status: 503 });
    if (scenario === 'malformed-read') return Response.json({});
    const committed = scenario === 'after-commit' || scenario === 'second-commit' && writes === 2;
    return Response.json({ sha: committed ? 'committed-sha' : scenario === 'concurrent' ? 'other-sha' : 'original-sha',
      content: Buffer.from(JSON.stringify(committed ? intendedQuota : originalQuota) + '\n').toString('base64') });
  }, { sleep: async (ms) => waits.push(ms) });
  if (['persistent', 'read-failed', 'malformed-read', 'rate-limit', 'long-retry'].includes(scenario)) {
    await assert.rejects(resilientStore.compareAndSwap('original-sha', intendedQuota), { code: 'SCAN_BUDGET' });
  } else {
    assert.equal(await resilientStore.compareAndSwap('original-sha', intendedQuota), scenario !== 'concurrent');
  }
  assert.equal(writes, ['before-commit', 'second-commit', 'persistent'].includes(scenario) ? 2 : 1, `${scenario}: bounded writes`);
  assert.equal(reads, ['rate-limit', 'long-retry'].includes(scenario) ? 0 : ['persistent', 'second-commit'].includes(scenario) ? 2 : 1);
  assert(waits.every((ms) => ms >= 2000));
}
console.log('Shared Instagram quota: concurrent collectors, rolling window, cooldowns, failure safety and GitHub CAS tests passed');


// The real budget ledger passed GitHub Contents' 1 MiB inline boundary with
// 4,023 records. This generated fixture exercises that size and record count
// without publishing actual billing/reservation rows in a test fixture.
const largeQuota = {
  version: 1, creditPeriod: 'fixture-period', pausedUntil: 1796880000123,
  modelPausedUntil: { 'fixture-model': 1796883600123 },
  reservations: Array.from({ length: 4023 }, (_, index) => ({
    id: `fixture-reservation-${index}`, at: 1796600000000 + index,
    model: 'fixture-model', executionProfile: 'fixture-profile', reasoningEffort: 'medium',
    reasoningMode: 'standard', usd: .140001, dailyAuthorizedUsd: .140001,
    count: 1, expiresAt: 1797807600000, status: index < 116 ? 'reserved' : 'settled',
    auditContext: 'kept-existing-reservation-'.repeat(3),
  })),
};
const quotaBytes = value => Buffer.from(JSON.stringify(value) + '\n');
const gitBlobHash = bytes => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const largeBytes = quotaBytes(largeQuota);
assert(largeBytes.length > 1024 * 1024 && largeBytes.length < 8 * 1024 * 1024);
const largeMetadata = (bytes = largeBytes) => ({
  type: 'file', name: 'openai-free-credit-budget.json', size: bytes.length,
  sha: gitBlobHash(bytes), encoding: 'none', content: '',
  // Neither returned URL is authority for a credentialed request.
  url: 'https://api.github.com/repos/foreign/repo/contents/foreign-file',
  download_url: 'https://untrusted.invalid/credential-trap',
});
const largeBlob = (bytes = largeBytes) => ({ sha: gitBlobHash(bytes), size: bytes.length,
  encoding: 'base64', content: bytes.toString('base64').match(/.{1,60}/g).join('\n') + '\n' });
const quotaEnv = { GITHUB_REPOSITORY: 'owner/repo', GH_TOKEN: 'fixture-secret' };
const quotaOptions = { branch: 'automation/openai-free-credit-budget', file: 'openai-free-credit-budget.json' };
const contentsPath = '/repos/owner/repo/contents/openai-free-credit-budget.json';
const blobPath = bytes => '/repos/owner/repo/git/blobs/' + gitBlobHash(bytes);

function largeReadTransport({ metadata = largeMetadata(), blob = largeBlob(), blobResponse, conditional = false } = {}) {
  const requests = [];
  let contentReads = 0;
  return {
    requests,
    fetch: async (url, init) => {
      const target = new URL(url);
      assert.equal(target.origin, 'https://api.github.com');
      assert.equal(init.method, 'GET', 'large reads never initialize/reset/write an existing ledger');
      requests.push({ path: target.pathname, conditional: init.headers['If-None-Match'] });
      if (target.pathname.includes('/git/ref/heads/')) return Response.json({});
      if (target.pathname === contentsPath) {
        contentReads++;
        if (conditional && contentReads > 1) {
          assert.equal(init.headers['If-None-Match'], '"large-verified"');
          return new Response(null, { status: 304 });
        }
        return Response.json(metadata, { headers: { etag: '"large-verified"' } });
      }
      assert.equal(target.pathname, '/repos/owner/repo/git/blobs/' + metadata.sha,
        'only the exact same-repository SHA route may be followed');
      return blobResponse ? blobResponse() : Response.json(blob);
    },
  };
}

test('large GitHub ledger keeps all 4023 records, pauses, revisions and verified ETag reuse', async () => {
  const transport = largeReadTransport({ conditional: true });
  const largeStore = githubQuotaStore(quotaEnv, transport.fetch, quotaOptions);
  const first = await largeStore.read();
  assert.equal(first.revision, gitBlobHash(largeBytes));
  assert.deepEqual(first.state, largeQuota);
  first.state.reservations[0].usd = 0;
  first.state.modelPausedUntil['fixture-model'] = 0;
  const second = await largeStore.read();
  assert.deepEqual(second.state, largeQuota, 'no spend, reservation or provider pause can be changed through a returned object');
  assert.equal(second.state.reservations.length, 4023);
  assert.equal(transport.requests.filter(row => row.path.includes('/git/blobs/')).length, 1);
  assert.equal(transport.requests.filter(row => row.path === contentsPath).length, 2);
});

test('large ledger fallback rejects malformed metadata before a blob request', async () => {
  const cases = [
    ['foreign SHA/path', { sha: '../../foreign' }],
    ['non-file type', { type: 'dir' }],
    ['unsupported encoding', { encoding: 'gzip' }],
    ['unexpected inline content', { content: 'not-empty' }],
    ['not above inline threshold', { size: 1024 * 1024 }],
    ['fractional size', { size: largeBytes.length + .5 }],
    ['missing size', { size: undefined }],
    ['unbounded size', { size: 8 * 1024 * 1024 + 1 }],
  ];
  for (const [label, change] of cases) {
    const transport = largeReadTransport({ metadata: { ...largeMetadata(), ...change } });
    const largeStore = githubQuotaStore(quotaEnv, transport.fetch, quotaOptions);
    await assert.rejects(largeStore.read(), { code: 'SCAN_BUDGET' }, label);
    assert.equal(transport.requests.filter(row => row.path.includes('/git/blobs/')).length, 0, label);
  }
});

test('large ledger fallback requires exact SHA, size, base64 and Git blob checksum', async () => {
  const changedBytes = Buffer.from(largeBytes);
  const marker = changedBytes.indexOf('fixture-period');
  assert(marker > 0);
  changedBytes[marker] = 'F'.charCodeAt(0); // still valid JSON, but different content
  const cases = [
    ['different advertised SHA', { sha: 'a'.repeat(40) }],
    ['different advertised size', { size: largeBytes.length - 1 }],
    ['wrong encoding', { encoding: 'none' }],
    ['absent content', { content: undefined }],
    ['malformed base64', { content: '%%%not-base64%%%' }],
    ['truncated decoded bytes', { content: largeBytes.subarray(0, -1).toString('base64') }],
    ['same-length changed JSON bytes', { content: changedBytes.toString('base64') }],
  ];
  for (const [label, change] of cases) {
    const transport = largeReadTransport({ blob: { ...largeBlob(), ...change } });
    const largeStore = githubQuotaStore(quotaEnv, transport.fetch, quotaOptions);
    await assert.rejects(largeStore.read(), { code: 'SCAN_BUDGET' }, label);
    assert.equal(transport.requests.filter(row => row.path.includes('/git/blobs/')).length, 1, label);
  }
});

test('a SHA-valid large blob cannot silently replace malformed UTF-8 bytes', async () => {
  const malformedBytes = Buffer.from(largeBytes);
  const marker = malformedBytes.indexOf('fixture-period');
  assert(marker > 0);
  malformedBytes[marker] = 0x80;
  // UTF-8 replacement would still parse as JSON; the byte-bound source must
  // instead be rejected before it becomes authoritative state.
  assert.doesNotThrow(() => JSON.parse(malformedBytes.toString('utf8')));
  assert.notDeepEqual(Buffer.from(malformedBytes.toString('utf8')), malformedBytes);
  const transport = largeReadTransport({ metadata: largeMetadata(malformedBytes), blob: largeBlob(malformedBytes) });
  const largeStore = githubQuotaStore(quotaEnv, transport.fetch, quotaOptions);
  await assert.rejects(largeStore.read(), { code: 'SCAN_BUDGET' });
});

test('large blob rate limit retains the existing shared-storage pause and Retry-After', async () => {
  const transport = largeReadTransport({ blobResponse: () => Response.json({ message: 'fixture-secret' },
    { status: 429, headers: { 'retry-after': '120', 'x-ratelimit-remaining': '0' } }) });
  const largeStore = githubQuotaStore(quotaEnv, transport.fetch, quotaOptions);
  const before = Date.now();
  await assert.rejects(largeStore.read(), error => {
    assert.equal(error.code, 'SCAN_BUDGET');
    assert.equal(error.quotaReason, 'storage-rate-limit');
    assert.equal(error.storage.httpStatus, 429);
    assert.equal(error.storage.rateLimited, true);
    assert(Date.parse(error.storage.retryAt) >= before + 120000);
    assert(!error.message.includes('fixture-secret'));
    return true;
  });
  assert.equal(transport.requests.filter(row => row.path.includes('/git/blobs/')).length, 1,
    'provider pause cannot trigger an inline retry/fallback');
});

test('a verified large blob still passes the original ledger schema checks', async () => {
  const malformed = structuredClone(largeQuota);
  malformed.reservations[2000].count = 0;
  const data = quotaBytes(malformed);
  const transport = largeReadTransport({ metadata: largeMetadata(data), blob: largeBlob(data) });
  const largeStore = githubQuotaStore(quotaEnv, transport.fetch, quotaOptions);
  await assert.rejects(largeStore.read(), { code: 'SCAN_BUDGET' });
});

test('initial missing-file race reads a concurrent large ledger without resetting its records or pause', async () => {
  let reads = 0, writes = 0, blobs = 0;
  const initialStore = githubQuotaStore(quotaEnv, async (url, init) => {
    const route = new URL(url).pathname;
    if (route.includes('/git/ref/heads/')) return Response.json({});
    if (init.method === 'PUT') {
      writes++;
      const body = JSON.parse(init.body);
      assert.equal(body.sha, undefined, 'initialization must not overwrite an existing revision');
      return Response.json({}, { status: 409 }); // concurrent writer created it
    }
    if (route === contentsPath) {
      reads++;
      return reads === 1 ? Response.json({}, { status: 404 }) : Response.json(largeMetadata());
    }
    assert.equal(route, blobPath(largeBytes));
    blobs++;
    return Response.json(largeBlob());
  }, { ...quotaOptions, sleep: async () => {} });
  const existing = await initialStore.read();
  assert.equal(existing.revision, gitBlobHash(largeBytes));
  assert.deepEqual(existing.state, largeQuota);
  assert.equal(writes, 1, 'one conflict is not permission to reset a concurrent ledger');
  assert.equal(blobs, 1);
});

test('large ambiguous-write reconciliation distinguishes committed, concurrent and original bytes', async () => {
  for (const scenario of ['committed', 'concurrent', 'before-commit']) {
    const intended = { ...largeQuota, pausedUntil: largeQuota.pausedUntil + 1000 };
    const current = scenario === 'committed' ? intended
      : scenario === 'concurrent' ? { ...largeQuota, pausedUntil: largeQuota.pausedUntil + 2000 } : largeQuota;
    const currentBytes = quotaBytes(current);
    let writes = 0, contents = 0, blobs = 0;
    const waits = [];
    const ambiguousStore = githubQuotaStore(quotaEnv, async (url, init) => {
      const route = new URL(url).pathname;
      assert.equal(new URL(url).origin, 'https://api.github.com');
      if (init.method === 'PUT') {
        writes++;
        const body = JSON.parse(init.body);
        assert.equal(body.sha, gitBlobHash(largeBytes));
        assert.deepEqual(Buffer.from(body.content, 'base64'), quotaBytes(intended));
        return Response.json({}, { status: scenario === 'before-commit' && writes === 2 ? 200 : 503 });
      }
      assert.equal(init.headers['If-None-Match'], undefined, 'ambiguous writes require actual current state');
      if (route === contentsPath) {
        contents++;
        return Response.json(largeMetadata(currentBytes));
      }
      assert.equal(route, blobPath(currentBytes));
      blobs++;
      return Response.json(largeBlob(currentBytes));
    }, { ...quotaOptions, sleep: async ms => waits.push(ms) });
    const accepted = await ambiguousStore.compareAndSwap(gitBlobHash(largeBytes), intended);
    assert.equal(accepted, scenario !== 'concurrent', scenario);
    assert.equal(writes, scenario === 'before-commit' ? 2 : 1, scenario);
    assert.equal(contents, 1, scenario);
    assert.equal(blobs, 1, scenario);
    assert.deepEqual(waits, [2000], scenario);
  }
});

test('large ambiguous-write blob failure never retries a possibly committed reservation', async () => {
  let writes = 0, blobs = 0;
  const intended = { ...largeQuota, pausedUntil: largeQuota.pausedUntil + 1000 };
  const currentBytes = quotaBytes(intended);
  const uncertainStore = githubQuotaStore(quotaEnv, async (url, init) => {
    const route = new URL(url).pathname;
    if (init.method === 'PUT') { writes++; return Response.json({}, { status: 500 }); }
    if (route === contentsPath) return Response.json(largeMetadata(currentBytes));
    assert.equal(route, blobPath(currentBytes));
    blobs++;
    return Response.json({}, { status: 429, headers: { 'retry-after': '120' } });
  }, { ...quotaOptions, sleep: async () => {} });
  await assert.rejects(uncertainStore.compareAndSwap(gitBlobHash(largeBytes), intended), error => {
    assert.equal(error.code, 'SCAN_BUDGET');
    assert.equal(error.storage.httpStatus, 429);
    assert.equal(error.storage.rateLimited, true);
    return true;
  });
  assert.equal(writes, 1);
  assert.equal(blobs, 1);
});
