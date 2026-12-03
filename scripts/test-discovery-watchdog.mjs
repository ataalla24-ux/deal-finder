import assert from 'node:assert/strict';
import { runDiscoveryWatchdog } from '../referrals-worker/src/discovery-watchdog.js';
import worker from '../referrals-worker/src/index.js';
import { acknowledgeCommunitySubmissions } from '../scraper/ack-community-submissions.js';
import { readPublicDealRecords, invalidatePublicDealRecords } from '../referrals-worker/src/public-deal-state-cache.js';

class MemoryKV {
  data = new Map();
  writes = 0;
  reads = 0;
  async get(key, type) { this.reads += 1; const value = this.data.get(key); return value == null ? null : type === 'json' ? JSON.parse(value) : value; }
  async put(key, value) { this.writes += 1; this.data.set(key, value); }
  async list({ prefix }) { return { keys: [...this.data.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; }
}
const now = new Date('2026-10-07T18:00:00Z');
const meta = 'meta-instagram-deals.yml';
const central = 'daily-digest.yml';
const intake = 'community-submissions.yml';
const approval = 'approve-deals.yml';
const jobs = [meta, central, intake, approval];

function watchdogFixture({ enabled = '1', state = 'active', runs = {}, failure, lostResponse = false } = {}) {
  const dispatched = [];
  const env = { META_DISCOVERY_WATCHDOG_ENABLED: '1', GITHUB_WORKFLOW_TOKEN: 'test', REFERRAL_KV: new MemoryKV() };
  const fetchImpl = async (url, init) => {
    if (url.includes('/variables/')) {
      if (failure === 'variable') return new Response('', { status: 503 });
      return Response.json({ value: enabled });
    }
    const job = jobs.find(name => url.includes('/workflows/' + name));
    if (!job && url.includes('/actions/workflows/') && !url.includes('/dispatches')) return Response.json({ state: 'disabled_manually' });
    assert.ok(job, 'Only existing repository workflows may be requested');
    if (job === failure) return new Response('', { status: 503 });
    if (url.endsWith('/dispatches')) {
      dispatched.push([job, JSON.parse(init.body)]);
      if (lostResponse) throw new Error('Response lost');
      return new Response(null, { status: 204 });
    }
    if (url.includes('/runs?')) return Response.json({ workflow_runs: runs[job] || [] });
    return Response.json({ state });
  };
  return { dispatched, run: (time = now) => runDiscoveryWatchdog(env, { fetchImpl, now: time }) };
}
const regularResults = report => {
  const recovery = report.results.find(row => row.workflow === 'deal-moderation.yml');
  assert.equal(recovery?.action, 'idle', 'without saved owner removal intents no moderation workflow may dispatch');
  return report.results.filter(row => jobs.includes(row.workflow));
};
const actions = report => Object.fromEntries(regularResults(report).map(({ workflow, action }) => [workflow, action]));
const approvalRun = (properties = {}) => ({ event: 'schedule', status: 'completed', conclusion: 'success',
  created_at: '2026-10-07T16:30:00Z', updated_at: '2026-10-07T17:55:00Z', ...properties });

assert.equal((await runDiscoveryWatchdog({}, { fetchImpl: () => assert.fail('disabled') })).status, 'disabled');
const paused = watchdogFixture({ enabled: '0' });
assert.deepEqual(actions(await paused.run()), { [meta]: 'paused', [central]: 'paused', [intake]: 'requested', [approval]: 'requested' });
assert.deepEqual(paused.dispatched, [
  [intake, { ref: 'main', inputs: { watchdog_recovery: 'true' } }],
  [approval, { ref: 'main', inputs: { cached_review_only: 'true' } }],
]);
const disabled = watchdogFixture({ state: 'disabled_manually' });
assert(regularResults(await disabled.run()).every(row => row.action === 'disabled'));
assert.equal(disabled.dispatched.length, 0);

for (const state of ['queued', 'in_progress', 'waiting', 'pending']) {
  const active = watchdogFixture({ runs: {
    [meta]: [{ status: state }], [central]: [{ status: state }],
    [intake]: [{ status: state }], [approval]: [approvalRun({ status: state })],
  } });
  assert(regularResults(await active.run()).every(row => row.action === 'already-running'));
  assert.equal(active.dispatched.length, 0);
}
const recent = watchdogFixture({ runs: {
  [meta]: [{ status: 'completed', created_at: '2026-10-07T17:50:00Z' }],
  [central]: [{ status: 'completed', created_at: '2026-10-07T17:50:00Z' }],
  [intake]: [approvalRun({ event: 'workflow_dispatch' })],
  [approval]: [approvalRun({ event: 'workflow_dispatch', display_title: 'Slack approval full scan' })],
} });
assert(regularResults(await recent.run()).every(row => row.action === 'recent'));
assert.equal(recent.dispatched.length, 0);

for (const status of ['completed', 'queued']) {
  const followup = watchdogFixture({ runs: {
    [central]: [
      { status, display_title: 'Central community intake catch-up', created_at: '2026-10-07T17:55:00Z' },
      { status: 'completed', display_title: 'Central Deal Dispatch', created_at: '2026-10-07T16:55:00Z' },
    ],
  } });
  assert.equal(actions(await followup.run())[central], status === 'completed' ? 'requested' : 'already-running');
}

const overdue = watchdogFixture({ runs: {
  [intake]: [approvalRun({ conclusion: 'failure' })],
  [approval]: [
    approvalRun({ event: 'workflow_dispatch', display_title: 'Slack approval targeted' }),
    approvalRun({ event: 'workflow_dispatch', display_title: 'Legacy dispatch' }),
    approvalRun({ conclusion: 'cancelled' }),
    approvalRun({ updated_at: '2026-10-07T18:01:00Z' }),
    approvalRun({ updated_at: '2026-10-07T17:44:59Z' }),
  ],
} });
assert(regularResults(await overdue.run()).every(row => row.action === 'requested'));
assert.deepEqual(overdue.dispatched.slice(0, 2), [[meta, { ref: 'main' }], [central, { ref: 'main' }]]);
assert(regularResults(await overdue.run(new Date(+now + 60_000))).every(row => row.action === 'cooldown'));
assert.equal(overdue.dispatched.length, 4);
const mixed = await overdue.run(new Date(+now + 35 * 60_000));
assert.deepEqual(actions(mixed), { [meta]: 'cooldown', [central]: 'requested', [intake]: 'requested', [approval]: 'requested' });

for (const failure of [meta, 'variable', approval]) {
  const broken = watchdogFixture({ failure });
  const result = await broken.run();
  assert.equal(result.status, 'degraded');
  assert.equal(actions(result)[intake], 'requested');
  assert.equal(actions(result)[approval], failure === approval ? 'failed' : 'requested');
  assert.equal(actions(result)[central], failure === 'variable' ? 'failed' : 'requested');
}

const lost = watchdogFixture({ lostResponse: true });
assert(regularResults(await lost.run()).every(row => row.action === 'failed'));
assert(regularResults(await lost.run(new Date(+now + 60_000))).every(row => row.action === 'cooldown'));
assert.equal(lost.dispatched.length, 4, 'No immediate retry after an ambiguous dispatch');

const kv = new MemoryKV();
const workerEnv = { REFERRAL_KV: kv, COMMUNITY_SYNC_TOKEN: 'test-sync' };
const ids = Array.from({ length: 34 }, (_, i) => `submission${i}`);
const submittedAt = Date.now();
for (const id of ids) await kv.put(`deal:submission:${id}`, JSON.stringify({ id, status: 'pending', submittedAt }));
await kv.put('deal:submission:submission0', JSON.stringify({ id: ids[0], status: 'approved', postedAt: 123, submittedAt }));
await kv.put('deal:submission:submission1', JSON.stringify({ id: ids[1], status: 'rejected', postedAt: 123, submittedAt }));
await kv.put('deal:submission:submission2', JSON.stringify({ id: ids[2], status: 'queued', postedAt: 123, submittedAt }));
let calls = 0; const sizes = [];
const fetchWorker = async (url, init) => {
  calls += 1; sizes.push(JSON.parse(init.body).ids.length);
  if (calls === 1) return new Response('', { status: 500 });
  return worker.fetch(new Request(url, init), workerEnv);
};
const options = { apiBase: 'https://worker.example', token: 'test-sync', ids: [...ids, ids[0]], fetchImpl: fetchWorker, sleep: async () => {} };
assert.equal(await acknowledgeCommunitySubmissions(options), 31);
assert.deepEqual(sizes, [10, 10, 10, 10, 4]);
assert.equal((await kv.get('deal:submission:submission0', 'json')).status, 'approved');
assert.equal((await kv.get('deal:submission:submission1', 'json')).status, 'rejected');
assert.equal((await kv.get('deal:submission:submission2', 'json')).postedAt, 123);
const writes = kv.writes;
assert.equal(await acknowledgeCommunitySubmissions(options), 0);
assert.equal(kv.writes, writes, 'repeated acknowledgements do not rewrite KV or timestamps');
const unauthorized = await worker.fetch(new Request('https://worker.example/api/discovery/watchdog'), workerEnv);
assert.equal(unauthorized.status, 401);
const oversized = await worker.fetch(new Request('https://worker.example/api/deals/submissions/admin/mark-posted', {
  method: 'POST', headers: { authorization: 'Bearer test-sync', 'content-type': 'application/json' }, body: JSON.stringify({ ids }),
}), workerEnv);
assert.equal(oversized.status, 400);
let forbiddenCalls = 0;
await assert.rejects(acknowledgeCommunitySubmissions({ ...options, fetchImpl: async () => {
  forbiddenCalls += 1; return new Response('', { status: 403 });
} }), /403/);
assert.equal(forbiddenCalls, 1, 'permanent permission failures are not retried');

const cacheStorage = {};
let loads = 0, clock = 0;
const load = async () => { loads += 1; return { overrides: [], dailyDeal: null }; };
const cached = () => readPublicDealRecords(cacheStorage, load, () => clock);
await Promise.all(Array.from({ length: 50 }, cached));
assert.equal(loads, 1, 'simultaneous public requests share one set of KV reads');
await cached(); assert.equal(loads, 1);
clock += 30001;
await cached(); assert.equal(loads, 2);
invalidatePublicDealRecords(cacheStorage);
await cached(); assert.equal(loads, 3);
let resolveOld;
invalidatePublicDealRecords(cacheStorage);
const old = readPublicDealRecords(cacheStorage, () => new Promise((resolve) => { resolveOld = resolve; }), () => clock);
await Promise.resolve();
invalidatePublicDealRecords(cacheStorage);
const fresh = await cached();
resolveOld({ old: true }); await old;
assert.deepEqual(await cached(), fresh, 'late stale read cannot replace a cache invalidated by an admin write');
invalidatePublicDealRecords(cacheStorage);
await assert.rejects(readPublicDealRecords(cacheStorage, () => { throw new Error('KV unavailable'); }), /unavailable/);
await cached(); assert.equal(loads, 5, 'failed loads are retried and never cached');
const publicKV = new MemoryKV();
await publicKV.put('deal:override:1', JSON.stringify({ dealId: '1', title: 'Public offer' }));
const publicEnv = { REFERRAL_KV: publicKV, ADMIN_API_TOKEN: 'test-admin' };
for (let i = 0; i < 20; i += 1) {
  const response = await worker.fetch(new Request('https://worker.example/api/deals/state'), publicEnv);
  assert.equal(response.status, 200);
}
assert.equal(publicKV.reads, 2, 'public route loads override plus daily once, not twenty times');
const adminPost = (path, body) => worker.fetch(new Request(`https://worker.example${path}`, {
  method: 'POST', headers: { authorization: 'Bearer test-admin', 'content-type': 'application/json' },
  body: JSON.stringify(body),
}), publicEnv);
const publicState = async () => (await worker.fetch(new Request('https://worker.example/api/deals/state'), publicEnv)).json();
assert.equal((await adminPost('/api/deals/admin/override', { dealId: '1', title: 'Updated offer', hidden: true })).status, 200);
const updated = await publicState();
assert.equal(updated.overrides[0].title, 'Updated offer');
assert.equal(updated.overrides[0].hidden, true, 'manual removal is visible immediately in the writing isolate');
assert.equal((await adminPost('/api/deals/admin/daily-deal', { dealId: '1', note: 'Current daily offer' })).status, 200);
assert.equal((await publicState()).dailyDeal.dealId, '1', 'daily selection invalidates the same cache');
console.log('Discovery watchdog and community delivery: pauses, schedule gaps, cooldowns, retry isolation, batching, idempotence and public cache passed');
