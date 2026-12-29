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

function watchdogFixture({ enabled = '1', state = 'active', runs = {}, failure, lostResponse = false,
  metadata, queuedJobs = {}, totalRuns = {}, intercept, requestTimeoutMs, elapsedClock = () => 0 } = {}) {
  const dispatched = [], requests = [];
  const env = { META_DISCOVERY_WATCHDOG_ENABLED: '1', GITHUB_WORKFLOW_TOKEN: 'test', REFERRAL_KV: new MemoryKV() };
  const fetchImpl = async (url, init = {}) => {
    const request = { url, method: init.method || 'GET', agent: init.headers?.['user-agent'] };
    requests.push(request);
    if (intercept) { const result = await intercept(url, init, requests); if (result !== undefined) return result; }
    if (url.endsWith('/actions/workflows?per_page=100')) return Response.json(metadata || {
      total_count: jobs.length, workflows: jobs.map(name => ({ path: `.github/workflows/${name}`, state })),
    });
    const jobProbe = url.match(/\/actions\/runs\/(\d+)\/jobs\?/);
    if (jobProbe) return Response.json(queuedJobs[jobProbe[1]] || { total_count: 0, jobs: [] });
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
    if (url.includes('/runs?')) return Response.json({ total_count: totalRuns[job] ?? (runs[job] || []).length, workflow_runs: runs[job] || [] });
    return Response.json({ state });
  };
  return { dispatched, requests, env, run: (time = now) => runDiscoveryWatchdog(env, { fetchImpl, now: time, requestTimeoutMs, elapsedClock }) };
}
const regularResults = report => {
  const recovery = report.results.find(row => row.workflow === 'deal-moderation.yml');
  assert.equal(recovery?.action, 'idle', 'without saved owner removal intents no moderation workflow may dispatch');
  return report.results.filter(row => jobs.includes(row.workflow));
};
const actions = report => Object.fromEntries(regularResults(report).map(({ workflow, action }) => [workflow, action]));
const approvalRun = (properties = {}) => ({ event: 'schedule', status: 'completed', conclusion: 'success',
  created_at: '2026-10-07T16:30:00Z', run_started_at: '2026-10-07T17:55:00Z', updated_at: '2026-10-07T17:56:00Z', ...properties });

assert.equal((await runDiscoveryWatchdog({}, { fetchImpl: () => assert.fail('disabled') })).status, 'disabled');
const paused = watchdogFixture({ enabled: '0' });
assert.deepEqual(actions(await paused.run()), { [meta]: 'paused', [central]: 'paused', [intake]: 'requested', [approval]: 'requested' });
assert.deepEqual(paused.dispatched, [
  [intake, { ref: 'main', inputs: { watchdog_recovery: 'true' } }],
  [approval, { ref: 'main', inputs: { cached_review_only: 'true' } }],
]);
// A healthy four-lane dispatch must never consume another KV write on the
// same cooldown key. Preserve the confirmed outcome in the health record.
const constrained = watchdogFixture();
const put = constrained.env.REFERRAL_KV.put.bind(constrained.env.REFERRAL_KV);
const intents = new Set();
constrained.env.REFERRAL_KV.put = async (key, value) => {
  if (jobs.some(job => key === 'watchdog:discovery:' + job)) {
    if (intents.has(key)) throw Error('redundant KV write');
    intents.add(key);
  }
  await put(key, value);
};
const constrainedResult = await constrained.run();
assert(regularResults(constrainedResult).every(row => row.action === 'requested'));
assert.equal(intents.size, 4);
assert.deepEqual(await constrained.env.REFERRAL_KV.get('watchdog:discovery:health', 'json'), constrainedResult);
assert(regularResults(await constrained.run(new Date(+now + 60000))).every(row => row.action === 'cooldown'));
assert.equal(constrained.dispatched.length, 4);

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

for (const title of ['Central community intake catch-up', 'Central community intake']) for (const status of ['completed', 'queued']) {
  const followup = watchdogFixture({ runs: {
    [central]: [
      { status, display_title: title, created_at: '2026-10-07T17:55:00Z' },
      { status: 'completed', display_title: 'Central Deal Dispatch', created_at: '2026-10-07T16:55:00Z' },
    ],
  } });
  assert.equal(actions(await followup.run())[central], status === 'completed' ? 'requested' : 'already-running');
}

// The existing exact health_only dispatch is diagnostic work, not a scan.
// Real attempts (including failures) retain the original sixty-minute guard.
const healthAudit = { event: 'workflow_dispatch', display_title: 'Meta Graph health audit', status: 'completed',
  conclusion: 'success', created_at: '2026-10-07T17:55:00Z' };
const oldMetaScan = { event: 'schedule', display_title: 'Meta Instagram Deal Discovery', status: 'completed',
  conclusion: 'success', created_at: '2026-10-07T16:30:00Z' };
for (const conclusion of ['success', 'failure', 'cancelled']) {
  const f = watchdogFixture({ runs: { [meta]: [{ ...healthAudit, conclusion }, oldMetaScan] } });
  assert.equal(actions(await f.run())[meta], 'requested', 'a completed diagnostic never renews real discovery freshness');
  assert.equal(f.dispatched.filter(([job]) => job === meta).length, 1);
  assert.equal(actions(await f.run(new Date(+now + 59 * 60000)))[meta], 'cooldown', 'a real recovery intent still consumes the full hour');
}
for (const status of ['queued', 'in_progress', 'waiting', 'pending']) {
  const f = watchdogFixture({ runs: { [meta]: [{ ...healthAudit, status, conclusion: null }, oldMetaScan] } });
  assert.equal(actions(await f.run())[meta], 'already-running', 'active diagnostics still hold the real collector concurrency');
  assert(!f.dispatched.some(([job]) => job === meta));
}
for (const patch of [
  { event: 'schedule' }, { event: undefined }, { display_title: 'Meta Graph health audit extra' },
  { display_title: 'Meta Graph Health Audit' }, { display_title: 'Meta Instagram Deal Discovery' },
]) {
  const f = watchdogFixture({ runs: { [meta]: [{ ...healthAudit, ...patch }, oldMetaScan] } });
  assert.equal(actions(await f.run())[meta], 'recent', 'only the exact known dispatch mode may be excluded');
}
for (const conclusion of ['success', 'failure', 'cancelled']) {
  const f = watchdogFixture({ runs: { [meta]: [healthAudit, { ...oldMetaScan, conclusion, created_at: '2026-10-07T17:30:00Z' }] } });
  assert.equal(actions(await f.run())[meta], 'recent', 'a recent real attempt still consumes the existing interval even if it failed');
}
const onlyKnownHealth = watchdogFixture({ runs: { [meta]: [healthAudit] } });
assert.equal(actions(await onlyKnownHealth.run())[meta], 'requested', 'a complete diagnostic-only history has no recent collection');
for (const totalCount of [21, '21']) {
  const f = watchdogFixture({ runs: { [meta]: Array.from({ length: 20 }, () => ({ ...healthAudit })) }, totalRuns: { [meta]: totalCount } });
  assert.equal(actions(await f.run())[meta], 'failed', 'a diagnostic-filled page must not hide an unknown recent scan');
  assert(!f.dispatched.some(([job]) => job === meta));
}
const pausedHealth = watchdogFixture({ enabled: '0', runs: { [meta]: [healthAudit, oldMetaScan] } });
assert.equal(actions(await pausedHealth.run())[meta], 'paused');
assert(!pausedHealth.dispatched.some(([job]) => job === meta));

const overdue = watchdogFixture({ runs: {
  [intake]: [approvalRun({ conclusion: 'failure' })],
  [approval]: [
    approvalRun({ event: 'workflow_dispatch', display_title: 'Slack approval targeted' }),
    approvalRun({ event: 'workflow_dispatch', display_title: 'Legacy dispatch' }),
    approvalRun({ conclusion: 'cancelled' }),
    approvalRun({ run_started_at: '2026-10-07T17:44:59Z', updated_at: '2026-10-07T17:59:59Z' }),
  ],
} });
assert(regularResults(await overdue.run()).every(row => row.action === 'requested'));
assert.deepEqual(overdue.dispatched.filter(([job]) => [meta, central].includes(job)), [[meta, { ref: 'main' }], [central, { ref: 'main' }]]);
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

// These are transport/admission simulations, not evidence that a production
// run has recovered. Every primary request stays inside the old 9 GET / 4 POST cap.
const primaryReads = fixture => fixture.requests.filter(row => row.agent === 'freefinder-discovery-watchdog' && row.method === 'GET');
assert(primaryReads(overdue).length <= 9 * 3);
const baseline = watchdogFixture();
await baseline.run();
assert.equal(primaryReads(baseline).length, 6, 'one complete metadata list replaces four individual metadata reads');
assert.equal(baseline.dispatched.length, 4);
assert(baseline.requests.every(row => new URL(row.url).origin === 'https://api.github.com'), 'the watchdog never calls a paid provider');

// The repository has more than 100 workflows, including old workflow paths.
// Put approval last to ensure that even a disabled second-page lane is read.
function inventoryFixture(size, change = () => {}) {
  const rows = Array.from({ length: size }, (_, i) => ({
    id: i + 1, state: 'active', path: '.github/workflows/' + (i === size - 1 ? approval
      : jobs.slice(0, -1)[i] || 'old-' + i + '.yml'),
  }));
  return watchdogFixture({ intercept(url) {
    if (!url.includes('/actions/workflows?')) return;
    const page = Number(new URL(url).searchParams.get('page') || 1);
    const data = { total_count: size, workflows: rows.slice(100 * (page - 1), 100 * page) };
    return change(page, data) || Response.json(data, { headers: { link: '<https://invalid.invalid/>; rel="next"' } });
  } });
}
for (const size of [100, 101, 127, 200, 201, 400]) {
  const f = inventoryFixture(size);
  assert(regularResults(await f.run()).every(row => row.action === 'requested'));
  assert.equal(primaryReads(f).length, 5 + Math.ceil(size / 100));
  assert.deepEqual(f.dispatched, baseline.dispatched);
  assert(f.requests.every(row => new URL(row.url).origin === 'https://api.github.com'));
}
const disabledTail = inventoryFixture(127, (page, data) => {
  if (page === 2) data.workflows.at(-1).state = 'disabled_manually';
});
assert.equal(actions(await disabledTail.run())[approval], 'disabled');
assert.equal(disabledTail.dispatched.length, 3);
assert(!disabledTail.dispatched.some(([job]) => job === approval));
for (const breakPage of [
  data => { data.workflows.pop(); }, data => { data.total_count += 1; },
  data => { data.workflows[0].id = 1; }, data => { delete data.workflows[1].id; },
  data => { data.workflows[0].path = '.github/workflows/' + intake; },
  data => { data.workflows[0].state = ''; }, () => new Response('', { status: 503 }),
  () => new Response('', { status: 429, headers: { 'Retry-After': '60' } }),
]) {
  const f = inventoryFixture(127, (page, data) => page === 2 ? breakPage(data) : undefined);
  assert(regularResults(await f.run()).every(row => row.action === 'failed'));
  assert.equal(f.dispatched.length, 0);
  assert.equal(primaryReads(f).length, 3);
}
const overCap = inventoryFixture(401);
assert(regularResults(await overCap.run()).every(row => row.action === 'failed'));
assert.equal(primaryReads(overCap).length, 2);
assert.equal(overCap.dispatched.length, 0);
let secondPageAttempts = 0;
const retriedList = inventoryFixture(127, page => {
  if (page === 2 && !secondPageAttempts++) throw new DOMException('timeout', 'TimeoutError');
});
assert(regularResults(await retriedList.run()).every(row => row.action === 'requested'));
assert.equal(primaryReads(retriedList).length, 8);
assert.equal(retriedList.dispatched.length, 4);
console.log('Complete workflow inventories across 1–4 pages, disabled tail, list drift, provider limits and timeout passed');

// A successful scan at 17:45 is due at 18:00 even if it completed at 17:49.
// A real 17:45:01 start is not yet due: no tolerance or extra scan is invented.
for (const [start, action] of [['17:45:00', 'requested'], ['17:45:01', 'recent']]) {
  const f = watchdogFixture({ runs: { [intake]: [approvalRun({ run_started_at: `2026-10-07T${start}Z`, updated_at: '2026-10-07T17:49:00Z' })],
    [approval]: [approvalRun({ run_started_at: `2026-10-07T${start}Z`, updated_at: '2026-10-07T17:49:00Z' })] } });
  const result = actions(await f.run());
  assert.equal(result[intake], action); assert.equal(result[approval], action);
}
for (const patch of [
  { updated_at: '2026-10-07T18:01:00Z' }, { run_started_at: '2026-10-07T18:01:00Z' },
  { created_at: 'bad' }, { run_started_at: 'bad' }, { updated_at: 'bad' },
  { run_started_at: '2026-10-07T16:29:00Z' }, { updated_at: '2026-10-07T17:54:00Z' },
  { run_attempt: 2, run_started_at: null },
]) {
  const f = watchdogFixture({ runs: { [intake]: [approvalRun(patch)], [approval]: [approvalRun(patch)] } });
  const result = actions(await f.run());
  assert.equal(result[intake], 'failed'); assert.equal(result[approval], 'failed');
  assert(!f.dispatched.some(([job]) => [intake, approval].includes(job)), 'invalid successful proof must fail closed');
}
const oldAttemptFallback = watchdogFixture({ runs: { [approval]: [approvalRun({ run_started_at: undefined, run_attempt: 1 })] } });
assert.equal(actions(await oldAttemptFallback.run())[approval], 'requested', 'initial missing start falls back to actual creation, not completion');
const targetedBusy = watchdogFixture({ runs: { [approval]: [approvalRun({ status: 'in_progress', conclusion: null,
  event: 'workflow_dispatch', display_title: 'Slack approval targeted' })] } });
assert.equal(actions(await targetedBusy.run())[approval], 'already-running', 'targeted work still holds the shared writer');

const ghost = { id: 1001, status: 'queued', conclusion: null, run_attempt: 1,
  created_at: '2026-10-04T18:00:00Z', run_started_at: '2026-10-04T18:00:00Z', updated_at: '2026-10-04T18:00:00Z' };
const newerSuccess = approvalRun({ id: 1002, run_attempt: 1, run_started_at: '2026-10-07T17:40:00Z', updated_at: '2026-10-07T17:42:00Z' });
for (const job of [intake, approval]) {
  const f = watchdogFixture({ runs: { [job]: [newerSuccess, ghost] } });
  const report = await f.run();
  const result = regularResults(report).find(row => row.workflow === job);
  assert.equal(result.action, 'requested');
  assert.deepEqual(result.ignoredQueuedRunIds, ['1001']);
  assert.equal(primaryReads(f).filter(row => row.url.includes('/actions/runs/1001/jobs?')).length, 1);
  assert(primaryReads(f).length <= 9); assert(f.dispatched.length <= 4);
  assert(!f.requests.some(row => /cancel|rerun/.test(row.url)), 'old no-job records are never cancelled or rerun');
  assert.equal(actions(await f.run(new Date(+now + 60000)))[job], 'cooldown');
}
for (const patch of [
  { status: 'in_progress' }, { status: 'waiting' }, { status: 'pending' }, { conclusion: 'success' },
  { run_attempt: 2 }, { id: 'invalid' }, { created_at: 'invalid' },
  { updated_at: '2026-10-07T18:01:00Z' }, { updated_at: '2026-10-07T17:30:00Z' },
  { run_started_at: '2026-10-04T18:01:00Z' },
]) {
  const f = watchdogFixture({ runs: { [intake]: [newerSuccess, { ...ghost, ...patch }] } });
  assert.equal(actions(await f.run())[intake], 'already-running');
  assert(!f.requests.some(row => row.url.includes('/actions/runs/')), 'unproven stale labels do not consume a job probe');
}
for (const companion of [[], [approvalRun({ ...newerSuccess, conclusion: 'failure' })],
  [approvalRun({ ...newerSuccess, id: 999 })],
  [newerSuccess, { status: 'queued', id: 1003 }]]) {
  const f = watchdogFixture({ runs: { [intake]: [ghost, ...companion] } });
  assert.equal(actions(await f.run())[intake], 'already-running', 'newer failed or genuinely active shared-queue work cannot authorize ignoring a ghost');
}
for (const proof of [{ total_count: 1, jobs: [{ status: 'queued' }] }, { total_count: 0, jobs: [{}] },
  { total_count: 1, jobs: [] }]) {
  const f = watchdogFixture({ runs: { [intake]: [ghost, newerSuccess] }, queuedJobs: { 1001: proof } });
  assert.equal(actions(await f.run())[intake], 'already-running', 'any actual allocated job preserves the queue');
}
for (const proof of [{ jobs: [] }, { total_count: 0 }, { total_count: '0', jobs: [] }]) {
  const f = watchdogFixture({ runs: { [intake]: [ghost, newerSuccess] }, queuedJobs: { 1001: proof } });
  assert.equal(actions(await f.run())[intake], 'failed', 'ambiguous job response cannot release the queue');
}
const probeBudget = watchdogFixture({ runs: { [intake]: [newerSuccess, ...[1001, 1000, 999, 998, 997, 996].map(id => ({ ...ghost, id }))] } });
const probeBudgetActions = actions(await probeBudget.run());
assert.equal(probeBudgetActions[intake], 'failed');
assert.equal(probeBudgetActions[approval], 'requested', 'multiple old Community ghosts reserve a history read for approvals');
assert.equal(primaryReads(probeBudget).length, 9, 'excess stale candidates are deferred rather than raising the request ceiling');
assert(!probeBudget.dispatched.some(([job]) => job === intake));

for (const metadata of [
  { total_count: 5, workflows: jobs.map(name => ({ path: `.github/workflows/${name}`, state: 'active' })) },
  { total_count: 101, workflows: [] }, { workflows: [] },
  { total_count: 4, workflows: jobs.map(name => ({ path: `.github/workflows/${name}` })) },
]) {
  const f = watchdogFixture({ metadata });
  assert(regularResults(await f.run()).every(row => row.action === 'failed'));
  assert.equal(f.dispatched.length, 0, 'partial metadata cannot bypass disabled workflow checks');
}
for (const requestedAt of ['bad', '2026-10-07T18:01:00.000Z']) {
  const f = watchdogFixture();
  await f.env.REFERRAL_KV.put(`watchdog:discovery:${intake}`, JSON.stringify({ requestedAt, status: 'requesting' }));
  assert.equal(actions(await f.run())[intake], 'failed');
  assert(!f.dispatched.some(([job]) => job === intake));
}
let timeouts = 0;
const transient = watchdogFixture({ intercept: url => {
  if (url.includes('/variables/ENABLE_META_') && timeouts++ === 0) throw new DOMException('timed out', 'TimeoutError');
} });
assert(regularResults(await transient.run()).every(row => row.action === 'requested'));
assert.equal(primaryReads(transient).length, 7);
const exhaustedTimeouts = watchdogFixture({ intercept: (url, init) => {
  if (init.headers?.['user-agent'] === 'freefinder-discovery-watchdog' && !init.method) throw new DOMException('aborted', 'AbortError');
} });
assert(regularResults(await exhaustedTimeouts.run()).every(row => row.action === 'failed'));
assert.equal(primaryReads(exhaustedTimeouts).length, 4, 'each failed GET gets at most one retry');
assert.equal(exhaustedTimeouts.dispatched.length, 0);
const unrelatedTimeouts = watchdogFixture({ intercept: (url, init) => {
  if ([meta, central].some(job => url.includes(`/workflows/${job}/runs?`))) throw new DOMException('timeout', 'TimeoutError');
} });
const isolatedActions = actions(await unrelatedTimeouts.run());
assert.equal(isolatedActions[intake], 'requested'); assert.equal(isolatedActions[approval], 'requested');
assert.equal(primaryReads(unrelatedTimeouts).length, 8);
assert.deepEqual(unrelatedTimeouts.dispatched.map(([job]) => job), [intake, approval], 'Community and approval receive priority within the same request cap');
let realTimeouts = 0;
const actualAbort = watchdogFixture({ requestTimeoutMs: 2, intercept: (url, init) => {
  if (!url.includes('/variables/ENABLE_META_')) return;
  realTimeouts++;
  return new Promise((resolve, reject) => {
    const keepAlive = setTimeout(() => reject(Error('test abort did not arrive')), 100);
    init.signal.addEventListener('abort', () => { clearTimeout(keepAlive); reject(init.signal.reason); }, { once: true });
  });
} });
assert.equal(actions(await actualAbort.run())[meta], 'failed');
assert.equal(realTimeouts, 2, 'the real AbortSignal bounds a hanging GET and its single retry');

for (const [status, headers, expected] of [
  [429, { 'retry-after': '3600' }, '2026-10-07T19:00:00.000Z'],
  [503, { 'retry-after': 'Wed, 07 Oct 2026 19:00:00 GMT' }, '2026-10-07T19:00:00.000Z'],
  [403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String((+now + 3600000) / 1000) }, '2026-10-07T19:00:00.000Z'],
  [429, {}, '2026-10-07T18:15:00.000Z'],
  [429, { 'retry-after': '9'.repeat(400) }, null],
  [429, { 'retry-after': 'not a time' }, null],
  [403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '9'.repeat(400) }, null],
]) {
  const f = watchdogFixture({ intercept: () => new Response(null, { status, headers }) });
  await f.run();
  assert.equal(f.requests.length, 1, 'provider pause applies to all later GitHub recovery requests in the tick');
  assert.equal((await f.env.REFERRAL_KV.get('watchdog:discovery:github-pause', 'json')).retryAt, expected);
  await f.run(new Date(+now + 60000));
  assert.equal(f.requests.length, 1, 'saved pause also applies to the next tick');
}
let elapsed = 0;
const slowProvider = watchdogFixture({ elapsedClock: () => elapsed, intercept: () => {
  elapsed += 60000; return new Response(null, { status: 429, headers: { 'retry-after': '3600' } });
} });
await slowProvider.run();
assert.equal((await slowProvider.env.REFERRAL_KV.get('watchdog:discovery:github-pause', 'json')).retryAt,
  '2026-10-07T19:01:00.000Z', 'relative provider wait begins at response receipt, including elapsed request time');
const postTimeout = watchdogFixture({ intercept: (url, init) => {
  if (init.method === 'POST') throw new DOMException('dispatch timeout', 'TimeoutError');
} });
await postTimeout.run();
assert.equal(postTimeout.requests.filter(row => row.method === 'POST').length, 4);
assert(regularResults(await postTimeout.run(new Date(+now + 60000))).every(row => row.action === 'cooldown'));
assert.equal(postTimeout.requests.filter(row => row.method === 'POST').length, 4, 'ambiguous timed-out POSTs retain their original admission');
const lostReadback = watchdogFixture();
const originalGet = lostReadback.env.REFERRAL_KV.get.bind(lostReadback.env.REFERRAL_KV);
lostReadback.env.REFERRAL_KV.get = async (key, type) => {
  const value = await originalGet(key, type);
  return value?.status === 'requesting' ? null : value;
};
assert(regularResults(await lostReadback.run()).every(row => row.action === 'failed'));
assert.equal(lostReadback.dispatched.length, 0, 'unconfirmed durable intent prevents dispatch');
for (const savedPause of [{ retryAt: null }, { retryAt: 'garbled' }, false, { retryAt: '2026-10-07 17:00:00' }]) {
  const f = watchdogFixture();
  await f.env.REFERRAL_KV.put('watchdog:discovery:github-pause', JSON.stringify(savedPause));
  await f.run(); assert.equal(f.requests.length, 0, 'malformed saved pause must not silently reopen GitHub requests');
}
const expiredPause = watchdogFixture();
await expiredPause.env.REFERRAL_KV.put('watchdog:discovery:github-pause', JSON.stringify({ retryAt: now.toISOString() }));
assert(regularResults(await expiredPause.run()).every(row => row.action === 'requested'));
console.log('Watchdog primary-lane recovery: cadence, stale no-job proof, live writer protection, metadata completeness, bounded transport and provider pauses passed');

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
