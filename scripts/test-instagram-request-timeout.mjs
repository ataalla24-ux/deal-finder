import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createSharedQuotaFetch, fetchWithGraphRequestTimeout, inheritGraphRequestTimeout } from '../scraper/instagram-shared-quota.js';
import { runCheck } from './check-meta-instagram-graph.mjs';

const now = new Date('2026-12-02T18:20:00Z');
const graphUrl = 'https://graph.facebook.com/v26.0/me';
const token = 'offline-timeout-fixture-token';
const healthEnv = {
  INSTAGRAM_SHARED_QUOTA_ENABLED: '0',
  META_INSTAGRAM_REQUEST_TIMEOUT_MS: '1000',
  INSTAGRAM_ACCESS_TOKEN: token,
  INSTAGRAM_USER_ID: 'offline-ig',
  META_INSTAGRAM_APP_ID: 'offline-app',
  META_INSTAGRAM_HEALTHCHECK_HASHTAG: '',
  META_INSTAGRAM_TAGGED_MEDIA_ENABLED: '0',
  META_INSTAGRAM_TOKEN_EXPIRES_AT: '',
};

function makeStore(initial = {}, onWrite = () => {}) {
  let state = { version: 1, reservations: [], pausedUntil: 0, ...initial };
  let revision = 0;
  return {
    async read() { return { state: structuredClone(state), revision }; },
    async compareAndSwap(expected, next) {
      if (expected !== revision) return false;
      state = structuredClone(next);
      revision++;
      onWrite(state);
      return true;
    },
  };
}

function metaHealthResponse(rawUrl) {
  const url = new URL(rawUrl);
  const endpoint = url.pathname.split('/').pop();
  if (endpoint === 'me') return Response.json({ id: 'offline-page' });
  if (endpoint === 'debug_token') return Response.json({
    data: { is_valid: true, app_id: 'offline-app', expires_at: (+now + 60 * 86400000) / 1000 },
  });
  if (['permissions', 'media'].includes(endpoint)) return Response.json({ data: [] });
  assert.match(url.searchParams.get('fields') || '', /business_discovery/);
  return Response.json({ business_discovery: { username: 'ciosgrill', media: { data: [] } } });
}

test('the real health path starts its 1s transport timeout after waiting over 1s for a quota slot', async () => {
  let clock = +now;
  const store = makeStore({ reservations: [{ id: 'offline-fully-used', count: 8, expiresAt: clock + 1200 }] });
  const calls = [];
  const quotaFetch = createSharedQuotaFetch(async (url, init) => {
    init.signal.throwIfAborted();
    calls.push(new URL(url).pathname.split('/').pop());
    return metaHealthResponse(url);
  }, { store, clock: () => clock, maxRequestsPerHour: 8, blockSize: 1, waitForBudgetMs: 2000,
    sleep: async ms => { await wait(ms); clock += ms; } });
  const result = await runCheck({ env: healthEnv, now, write: false, fetchImpl: quotaFetch });

  assert(result.ok, JSON.stringify(result.report));
  assert.equal(result.report.status, 'ok');
  assert.deepEqual(calls, ['me', 'debug_token', 'permissions', 'media', 'offline-ig']);
  assert.equal(quotaFetch.quotaStats.waitedMs, 1201);
  assert.equal(quotaFetch.quotaStats.requests, 5);
  assert.doesNotMatch(JSON.stringify(result.report), new RegExp(token));
});

test('a provider pause or wait beyond the admission budget forbids any transport', async () => {
  const nextAt = +now + 120_000;
  for (const { initial, stopKind } of [
    { initial: { pausedUntil: nextAt }, stopKind: 'cooldown' },
    { initial: { reservations: [{ id: 'offline-full', count: 1, expiresAt: nextAt }] }, stopKind: 'budget' },
  ]) {
    const store = makeStore(initial, () => assert.fail('refused admission must not reserve a slot'));
    const quotaFetch = createSharedQuotaFetch(() => assert.fail('refused admission must not call Meta'), {
      store, clock: () => +now, blockSize: 1, maxRequestsPerHour: 1, waitForBudgetMs: 1000,
      sleep: () => assert.fail('a refusal should not wait beyond the admission budget'),
    });
    const result = await runCheck({ env: healthEnv, now, write: false, fetchImpl: quotaFetch });

    assert.equal(result.ok, false);
    assert.equal(result.deferred, true);
    assert.equal(result.report.status, 'quota-deferred');
    assert.equal(quotaFetch.quotaStats.stopKind, stopKind);
    assert.equal(result.report.sharedQuota.retryAt, new Date(nextAt).toISOString());
    assert.equal(result.report.sharedQuota.requests, 0);
    assert.equal(result.report.sharedQuota.reserved, 0);
  }
});

test('the raw transport remains bounded through reading a response body', async t => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.write('{"partial":');
  });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await once(server, 'listening');
  const response = await fetchWithGraphRequestTimeout(fetch, 'http://127.0.0.1:' + server.address().port, {}, 350);
  assert.equal(response.status, 200);
  await assert.rejects(response.json(), error => ['TimeoutError', 'AbortError'].includes(error.name));
});

test('caller cancellation while queued does not reach Meta or poison the next admitted call', async () => {
  let started;
  let release;
  const firstStarted = new Promise(resolve => { started = resolve; });
  const firstDone = new Promise(resolve => { release = resolve; });
  const calls = [];
  const shared = createSharedQuotaFetch(async (url, init, ...extra) => {
    assert.deepEqual(extra, [], 'timing metadata is internal to the quota wrapper');
    const kind = new URL(url).searchParams.get('case');
    calls.push(kind);
    if (kind === 'first') { started(); await firstDone; }
    init.signal.throwIfAborted();
    return Response.json({ data: [] });
  }, { store: makeStore(), clock: () => +now, blockSize: 1, maxRequestsPerHour: 3 });
  const forwarded = (...args) => shared(...args);
  inheritGraphRequestTimeout(forwarded, shared);
  const controller = new AbortController();
  const reason = Object.assign(new Error('offline caller cancelled'), { code: 'SCAN_BUDGET' });

  const first = fetchWithGraphRequestTimeout(forwarded, graphUrl + '?case=first', {}, 1500);
  await firstStarted;
  const queued = fetchWithGraphRequestTimeout(forwarded, graphUrl + '?case=cancelled', { signal: controller.signal }, 1500);
  const result = assert.rejects(queued, error => error === reason);
  controller.abort(reason);
  release();
  await Promise.all([first, result]);

  assert.equal((await fetchWithGraphRequestTimeout(forwarded, graphUrl + '?case=next', {}, 1500)).status, 200);
  assert.deepEqual(calls, ['first', 'next']);
  assert.equal(shared.quotaStats.requests, 2);
  assert.equal(shared.quotaStats.stopped, false);
});

for (const stage of ['pacing', 'capacity']) {
  test('caller cancellation during ' + stage + ' preserves the next admitted call', async () => {
    let clock = +now;
    let entered;
    let release;
    const sleeping = new Promise(resolve => { entered = resolve; });
    const completeSleep = new Promise(resolve => { release = resolve; });
    const store = makeStore(stage === 'capacity'
      ? { reservations: [{ id: 'offline-full', count: 1, expiresAt: clock + 1200 }] } : {});
    const calls = [];
    let waits = 0;
    const shared = createSharedQuotaFetch(async (url, init) => {
      init.signal.throwIfAborted();
      calls.push(new URL(url).searchParams.get('case'));
      return Response.json({ data: [] });
    }, { store, clock: () => clock, blockSize: 1, maxRequestsPerHour: stage === 'capacity' ? 1 : 3,
      waitForBudgetMs: 1500, minRequestIntervalMs: stage === 'pacing' ? 1200 : 0,
      sleep: async ms => {
        if (waits++ === 0) { entered(); await completeSleep; }
        clock += ms;
      } });
    if (stage === 'pacing') await fetchWithGraphRequestTimeout(shared, graphUrl + '?case=first', {}, 1000);
    const controller = new AbortController();
    const reason = new Error('offline caller cancelled during ' + stage);
    const cancelled = fetchWithGraphRequestTimeout(shared, graphUrl + '?case=cancelled',
      { signal: controller.signal }, 1000);
    const result = assert.rejects(cancelled, error => error === reason);
    await sleeping;
    controller.abort(reason);
    try {
      await result;
      // The cancelled wait is still pending. Its planned duration must not
      // consume the allowance of the next task on the same wrapper.
      assert.equal((await fetchWithGraphRequestTimeout(shared, graphUrl + '?case=next', {}, 1000)).status, 200);
      assert.deepEqual(calls, stage === 'pacing' ? ['first', 'next'] : ['next']);
      assert.equal(shared.quotaStats.stopped, false);
      if (stage === 'capacity') assert.equal(shared.quotaStats.waitedMs, 1201);
    } finally { release(); }
  });
}

test('a 429 Retry-After is durably recorded while the response body is still readable', async () => {
  let bodyTimedOut = false;
  let persistedBeforeBodyTimeout = false;
  const store = makeStore({}, state => {
    if (state.pausedUntil > +now) persistedBeforeBodyTimeout ||= !bodyTimedOut;
  });
  const shared = createSharedQuotaFetch(async (_url, init) => {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"error":'));
        init.signal.addEventListener('abort', () => {
          bodyTimedOut = true;
          controller.error(init.signal.reason);
        }, { once: true });
      },
    });
    return new Response(body, { status: 429, headers: { 'retry-after': '7200', 'content-type': 'application/json' } });
  }, { store, clock: () => +now, blockSize: 1, maxRequestsPerHour: 5 });

  // Preserve a timer handle for the injected body, as AbortSignal.timeout is unref'ed.
  const keepAlive = wait(220);
  try {
    const response = await fetchWithGraphRequestTimeout(shared, graphUrl, {}, 120);
    assert.equal(response.status, 429);
    await assert.rejects(response.text(), error => ['TimeoutError', 'AbortError'].includes(error.name));
    assert.equal(bodyTimedOut, true);
    assert.equal(persistedBeforeBodyTimeout, true);
    assert.equal((await store.read()).state.pausedUntil, +now + 7_200_000);
    assert.equal(shared.quotaStats.stopKind, 'rate-limit');
  } finally { await keepAlive; }
});

test('Meta code 4 under HTTP 400 still keeps a full hour hold with 95% header usage', async () => {
  const store = makeStore();
  let requests = 0;
  const shared = createSharedQuotaFetch(async () => {
    requests++;
    return Response.json({ error: { code: 4 } }, {
      status: 400, headers: { 'x-app-usage': '{"call_count":95}' },
    });
  }, { store, clock: () => +now, blockSize: 1, maxRequestsPerHour: 5, usageThreshold: 95 });

  assert.equal((await fetchWithGraphRequestTimeout(shared, graphUrl, {}, 1000)).status, 400);
  assert.equal(shared.quotaStats.stopKind, 'rate-limit');
  assert.equal((await store.read()).state.pausedUntil, +now + 3600000);
  await assert.rejects(fetchWithGraphRequestTimeout(shared, graphUrl, {}, 1000), { code: 'SCAN_BUDGET' });
  assert.equal(requests, 1);
});

test('a concurrent quota storage failure remains visible after the caller cancelled', async () => {
  let entered;
  let rejectRead;
  const reading = new Promise(resolve => { entered = resolve; });
  const readResult = new Promise((_, reject) => { rejectRead = reject; });
  const controller = new AbortController();
  const reason = new Error('offline cancellation during quota storage read');
  const storage = { provider: 'github', operation: 'read-state', httpStatus: 429, rateLimited: true,
    retryAt: new Date(+now + 3600000).toISOString() };
  let reads = 0;
  const store = {
    async read() { reads++; entered(); return readResult; },
    async compareAndSwap() { assert.fail('failure before admission must leave reservations untouched'); },
  };
  const shared = createSharedQuotaFetch(() => assert.fail('no named caller may fetch Meta'), { store, clock: () => +now });

  const cancelled = fetchWithGraphRequestTimeout(shared, graphUrl, { signal: controller.signal }, 1000);
  const result = assert.rejects(cancelled, error => error === reason);
  await reading;
  controller.abort(reason);
  await result;
  rejectRead(Object.assign(new Error('Instagram shared quota paused: GitHub quota storage read-state: HTTP 429'), {
    code: 'SCAN_BUDGET', quotaReason: 'unavailable', storage,
  }));

  await assert.rejects(fetchWithGraphRequestTimeout(shared, graphUrl, {}, 1000), { code: 'SCAN_BUDGET' });
  assert.deepEqual(shared.quotaStats.storageFailure, storage);
  assert.equal(shared.quotaStats.retryAt, storage.retryAt);
  assert.equal(shared.quotaStats.stopped, true);
  assert.equal(shared.quotaStats.requests, 0);
  assert.equal(reads, 1);
});

test('a quota reservation committed during cancellation survives and the next call uses its block', async () => {
  let entered;
  let release;
  const writing = new Promise(resolve => { entered = resolve; });
  const commit = new Promise(resolve => { release = resolve; });
  const memory = makeStore();
  let writes = 0;
  let providerCalls = 0;
  const store = {
    read: memory.read,
    async compareAndSwap(revision, state) {
      writes++;
      if (writes === 1) { entered(); await commit; }
      return memory.compareAndSwap(revision, state);
    },
  };
  const shared = createSharedQuotaFetch(async (_url, init) => {
    providerCalls++;
    init.signal.throwIfAborted();
    return Response.json({ data: [] });
  }, { store, clock: () => +now, blockSize: 2, maxRequestsPerHour: 2 });
  const controller = new AbortController();
  const reason = new Error('offline cancellation during quota CAS');
  const cancelled = fetchWithGraphRequestTimeout(shared, graphUrl, { signal: controller.signal }, 1000);
  const result = assert.rejects(cancelled, error => error === reason);
  await writing;
  controller.abort(reason);
  try {
    await result;
    assert.equal(providerCalls, 0);
  } finally { release(); }

  assert.equal((await fetchWithGraphRequestTimeout(shared, graphUrl, {}, 1000)).status, 200);
  assert.equal(providerCalls, 1);
  assert.equal(writes, 1, 'the committed block is reused after cancellation');
  const { state } = await memory.read();
  assert.equal(state.reservations.length, 1);
  assert.equal(state.reservations[0].count, 2, 'cancellation did not optimistically refund the block');
  assert.equal(shared.quotaStats.reserved, 2);
});

test('a request already cancelled performs no quota storage or transport operation', async () => {
  const shared = createSharedQuotaFetch(() => assert.fail('a pre-aborted request must not reach Meta'), {
    store: {
      read: () => assert.fail('a pre-aborted request must not read quota storage'),
      compareAndSwap: () => assert.fail('a pre-aborted request must not reserve capacity'),
    },
  });
  const controller = new AbortController();
  const reason = new Error('offline pre-abort');
  controller.abort(reason);
  await assert.rejects(fetchWithGraphRequestTimeout(shared, graphUrl, { signal: controller.signal }, 1000),
    error => error === reason);
  assert.equal(shared.quotaStats.requests, 0);
  assert.equal(shared.quotaStats.reserved, 0);
  assert.equal(shared.quotaStats.stopped, false);
});
