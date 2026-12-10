import test from 'node:test';
import assert from 'node:assert/strict';
import { enqueueDealRemoval, checkDealRemovalIntent, cancelDealRemovalRecovery, runDealRemovalRecovery } from '../src/deal-removal-recovery.js';

const START = new Date('2026-12-02T18:00:00.000Z');
const later = minutes => new Date(+START + minutes * 60_000);
const PREFIX = 'deal:removal:intent:';
const ARCHIVE = 'deal:removal:archive:';
const SHA = 'a'.repeat(40);
const OLD_SHA = 'b'.repeat(40);
const target = (id = 'deal-1') => ({ dealId: id, dealUrl: `https://merchant.example/offers/${id}`, reason: 'aus Slack Live-Review entfernt', title: 'Pizza Angebot', brand: 'Restaurant' });
const json = (body, status = 200) => Response.json(body, { status });
const emptyDocs = () => ({ 'deals.json': { deals: [] }, 'deal-map-locations.json': { locations: [] },
  'deal-of-the-day.json': { dealId: '', selectionHistory: [{ dealId: 'deal-1' }] },
  'deal-of-the-week.json': { dealId: '' }, 'deal-moderation.json': { hiddenDeals: [] } });

function fixture(options = {}) {
  const values = new Map(), writes = [], requests = [];
  const state = { source: emptyDocs(), public: emptyDocs(), workflow: { state: 'active' }, runs: [],
    pages: { build_type: 'legacy', source: { branch: 'main', path: '/docs' } },
    build: { status: 'built', commit: OLD_SHA }, pagesRuns: [], dispatchStatus: 204, pageStatus: 201,
    failPath: '', failPut: '', beforeFetch: null, pageSize: options.pageSize || 100, ...options };
  const kv = {
    async get(key) { return JSON.parse(values.get(key) || 'null'); },
    async put(key, value, opts) {
      writes.push({ key, value, opts });
      if (state.failPut && key.startsWith(state.failPut)) throw new Error('KV write failed');
      values.set(key, value);
    },
    async delete(key) { values.delete(key); },
    async list({ prefix, cursor = '', limit = 100 }) {
      const keys = [...values.keys()].filter(key => key.startsWith(prefix) && key > cursor).sort();
      const page = keys.slice(0, Math.min(limit, state.pageSize));
      return { keys: page.map(name => ({ name })), list_complete: page.length === keys.length, cursor: page.at(-1) || cursor };
    },
  };
  const env = { REFERRAL_KV: kv, GITHUB_WORKFLOW_TOKEN: 'test-secret' };
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input), path = url.pathname;
    const req = { url: String(input), path, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, headers: init.headers };
    requests.push(req);
    if (state.beforeFetch) await state.beforeFetch(req);
    if (state.failPath && path.includes(state.failPath)) return json({ message: 'unavailable' }, 503);
    if (url.hostname === 'freefinder.at') return state.publicStatus ? json({}, state.publicStatus) : json(state.public[path.slice(1)]);
    if (path.endsWith('/dispatches')) {
      if (state.dispatchThrows) throw new Error('Lost HTTP response');
      return state.dispatchStatus === 204 ? new Response(null, { status: 204 }) : json({}, state.dispatchStatus);
    }
    if (path.endsWith('/actions/workflows/deal-moderation.yml')) return json(state.workflow);
    if (path.endsWith('/actions/workflows/deal-moderation.yml/runs')) return json({ workflow_runs: state.runs });
    if (path.endsWith('/actions/workflows/pages-publication.yml/runs')) return json({ workflow_runs: state.pagesRuns });
    if (path.endsWith('/commits/main')) return json({ sha: SHA });
    if (path.includes('/contents/docs/')) {
      assert.equal(url.searchParams.get('ref'), SHA, 'source files must use one immutable commit');
      const name = path.split('/').at(-1);
      return json({ encoding: 'base64', content: Buffer.from(JSON.stringify(state.source[name])).toString('base64') });
    }
    if (path.endsWith('/pages')) return json(state.pages);
    if (path.endsWith('/pages/builds/latest')) return json(state.build);
    if (path.endsWith('/pages/builds') && req.method === 'POST') return json({ status: 'queued' }, state.pageStatus);
    throw new Error(`Unexpected request ${path}`);
  };
  const seed = async (removal = target(), overrides = {}) => {
    const requestId = crypto.randomUUID();
    const record = { version: 1, requestId, ...removal, createdAt: START.toISOString(), status: 'pending', attempts: 0,
      lastAttemptAt: null, restoreGenerations: {}, ...overrides };
    values.set(PREFIX + requestId, JSON.stringify(record));
    return record;
  };
  const sourceClean = removal => {
    state.source['deal-moderation.json'].hiddenDeals.push({ id: removal.dealId, url: removal.dealUrl });
  };
  const posts = () => requests.filter(row => row.method === 'POST');
  return { env, kv, values, writes, requests, state, fetchImpl, seed, sourceClean, posts };
}

// Acceptance and transport ambiguity: the real receipt must survive every exit.
test('exact normalized owner intent is durable before dispatch; unknown broad selectors never pass', async () => {
  const f = fixture();
  f.state.beforeFetch = request => {
    if (request.method === 'POST') assert.equal([...f.values.keys()].filter(key => key.startsWith(PREFIX)).length, 1);
  };
  const result = await enqueueDealRemoval(f.env, { ...target(), provider: 'all', text: '*', dealUrl: target().dealUrl + '#fragment' }, { fetchImpl: f.fetchImpl, now: START });
  assert.equal(result.dispatched, true);
  assert.equal(result.queued, true);
  const record = await f.kv.get(PREFIX + result.requestId);
  assert.equal(record.dealUrl, target().dealUrl);
  assert.equal(record.status, 'pending');
  assert.equal(record.attempts, 1);
  assert.equal(record.dispatchStatus, 'requested');
  assert.deepEqual(f.posts()[0].body.inputs, { deal_id: 'deal-1', deal_url: target().dealUrl, provider: '', text: '', reason: target().reason, removal_request_id: result.requestId });
  assert.ok(f.writes.every(row => !row.opts?.expiration && !row.opts?.expirationTtl));
});

test('initial storage failure or invalid target fails closed without GitHub requests', async () => {
  for (const removal of [{}, { dealId: 'bad\nID' }, { dealId: 'x'.repeat(257) }, { dealUrl: 'javascript:alert(1)' }, { dealUrl: 'https://user:password@example.com/' }]) {
    const f = fixture();
    await assert.rejects(enqueueDealRemoval(f.env, removal, { fetchImpl: f.fetchImpl, now: START }));
    assert.equal(f.requests.length, 0);
  }
  const f = fixture({ failPut: PREFIX });
  await assert.rejects(enqueueDealRemoval(f.env, target(), { fetchImpl: f.fetchImpl, now: START }), /KV write failed/);
  assert.equal(f.requests.length, 0);
});

test('GitHub error, missing credentials and lost response preserve an accepted request', async () => {
  for (const options of [{ dispatchStatus: 503 }, { dispatchThrows: true }, { noToken: true }]) {
    const f = fixture(options);
    if (options.noToken) delete f.env.GITHUB_WORKFLOW_TOKEN;
    const result = await enqueueDealRemoval(f.env, target(), { fetchImpl: f.fetchImpl, now: START });
    assert.equal(result.ok, true);
    assert.equal(result.dispatched, false);
    assert.equal((await checkDealRemovalIntent(f.env, result.requestId)).active, true);
    assert.ok(await f.kv.get(PREFIX + result.requestId));
  }
});

test('successful POST with metadata-write failure remains retryable without claiming unaccepted', async () => {
  const f = fixture();
  f.state.beforeFetch = req => { if (req.method === 'POST') f.state.failPut = PREFIX; };
  const result = await enqueueDealRemoval(f.env, target(), { fetchImpl: f.fetchImpl, now: START });
  assert.equal(result.dispatched, true);
  assert.equal(result.ok, true);
  assert.equal((await f.kv.get(PREFIX + result.requestId)).dispatchStatus, 'requesting');
});

test('no pending intents do not request GitHub or public files', async () => {
  const f = fixture(); delete f.env.GITHUB_WORKFLOW_TOKEN;
  const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
  assert.equal(result.action, 'idle');
  assert.equal(result.scanned, 0);
  assert.equal(f.requests.length, 0);
});

test('failed prior workflow is freshly dispatched on current main with exact request identity', async () => {
  const f = fixture(), row = await f.seed();
  f.state.runs = [{ event: 'workflow_dispatch', display_title: `Slack removal ${row.requestId}`, status: 'completed', conclusion: 'failure' }];
  const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
  assert.equal(result.dispatched, 1);
  assert.equal(f.posts()[0].body.ref, 'main');
  assert.equal(f.posts()[0].body.inputs.removal_request_id, row.requestId);
  assert.ok(!f.requests.some(req => req.path.includes('/rerun')));
});

test('request cooldown survives ambiguous POST and prevents immediate duplicates', async () => {
  const f = fixture({ dispatchThrows: true }), row = await f.seed();
  const first = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
  assert.equal(first.action, 'failed');
  assert.equal((await f.kv.get(PREFIX + row.requestId)).lastAttemptAt, later(20).toISOString());
  const second = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(30) });
  assert.equal(second.results[0].action, 'cooldown');
  assert.equal(f.posts().length, 1);
  f.state.dispatchThrows = false;
  assert.equal((await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(36) })).dispatched, 1);
});

test('each active workflow state blocks only its own request, not unrelated removal intents', async () => {
  for (const status of ['queued', 'pending', 'in_progress', 'requested', 'waiting']) {
    const f = fixture(), own = await f.seed(target('own')), other = await f.seed(target('other'));
    f.state.runs = [{ event: 'workflow_dispatch', display_title: `Slack removal ${own.requestId}`, status }];
    const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
    assert.equal(result.results.find(row => row.requestId === own.requestId).action, 'already-running');
    assert.equal(f.posts().length, 1);
    assert.equal(f.posts()[0].body.inputs.removal_request_id, other.requestId);
  }
});

test('unrelated successful run cannot complete a removal and disabled workflow stays disabled', async () => {
  const f = fixture(), row = await f.seed();
  f.state.runs = [{ event: 'workflow_dispatch', display_title: 'Slack removal other', status: 'completed', conclusion: 'success' }];
  assert.equal((await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) })).dispatched, 1);
  assert.equal((await checkDealRemovalIntent(f.env, row.requestId)).active, true);
  f.state.workflow.state = 'disabled_manually';
  assert.equal((await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(40) })).action, 'failed');
  assert.equal(f.posts().length, 1);
});

test('confirmation requires durable moderation plus source and public feed/map/featured absence', async () => {
  const f = fixture(), row = await f.seed();
  f.sourceClean(row);
  const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
  assert.equal(result.results[0].action, 'confirmed');
  assert.equal(f.posts().length, 0);
  assert.equal(await f.kv.get(PREFIX + row.requestId), null);
  assert.equal((await f.kv.get(ARCHIVE + row.requestId)).confirmedCommit, SHA);
  assert.equal((await checkDealRemovalIntent(f.env, row.requestId)).reason, 'completed');
  assert.equal(f.requests.filter(req => req.path.includes('/contents/docs/')).length, 5);
});

test('absence without a persistent moderation entry is not considered completed', async () => {
  const f = fixture(), row = await f.seed();
  assert.equal((await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) })).results[0].action, 'requested');
  assert.equal((await checkDealRemovalIntent(f.env, row.requestId)).active, true);
});

test('stale source references in feed, map or current featured selection prevent confirmation', async () => {
  for (const place of ['feed', 'map', 'daily', 'weekly']) {
    const f = fixture(), row = await f.seed(); f.sourceClean(row);
    if (place === 'feed') f.state.source['deals.json'].deals.push({ id: row.dealId });
    if (place === 'map') f.state.source['deal-map-locations.json'].locations.push({ dealIds: [row.dealId] });
    if (place === 'daily') f.state.source['deal-of-the-day.json'].dealId = row.dealId;
    if (place === 'weekly') f.state.source['deal-of-the-week.json'].dealId = row.dealId;
    const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
    assert.equal(result.results[0].action, 'requested', place);
    assert.equal((await checkDealRemovalIntent(f.env, row.requestId)).active, true);
  }
});

test('stale public references cause publication pending, never pointless moderation redispatch', async () => {
  for (const place of ['feed', 'map', 'daily', 'weekly']) {
    const f = fixture(), row = await f.seed(); f.sourceClean(row);
    if (place === 'feed') f.state.public['deals.json'].deals.push({ id: row.dealId });
    if (place === 'map') f.state.public['deal-map-locations.json'].locations.push({ automaticDealIds: [row.dealId], dealIds: [] });
    if (place === 'daily') f.state.public['deal-of-the-day.json'].dealId = row.dealId;
    if (place === 'weekly') f.state.public['deal-of-the-week.json'].dealId = row.dealId;
    const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
    assert.equal(result.results[0].action, 'publication-pending', place);
    assert.equal(result.action, 'failed');
    assert.equal(f.posts().length, 0);
  }
});

test('canonical source URL still live under another ID prevents false completion', async () => {
  const f = fixture(), row = await f.seed({ ...target(), dealUrl: 'https://www.instagram.com/reel/ExactCase/' }); f.sourceClean(row);
  f.state.source['deals.json'].deals.push({ id: 'alternate', url: 'https://instagram.com/p/ExactCase/?tracking=x' });
  assert.equal((await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) })).results[0].action, 'requested');
});

test('URL-only requests cannot confirm while an orphan map reference remains', async () => {
  const f = fixture(), row = await f.seed({ ...target(), dealId: '' }); f.sourceClean(row);
  f.state.source['deal-map-locations.json'].locations.push({ dealIds: ['unknown-removed-deal'] });
  assert.equal((await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) })).results[0].action, 'requested');
});

test('snapshots are shared across intents; public reads are unnecessary before source removal', async () => {
  const f = fixture();
  for (const id of ['one', 'two', 'three']) { const row = await f.seed(target(id)); f.sourceClean(row); }
  const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
  assert.equal(result.results.filter(row => row.action === 'confirmed').length, 3);
  assert.equal(f.requests.filter(req => req.path.endsWith('/commits/main')).length, 1);
  assert.equal(f.requests.filter(req => req.url.startsWith('https://freefinder.at/')).length, 4);
  const second = fixture({ failPath: '/deals.json' }); await second.seed();
  // Public failures cannot stop an authorized deletion whose source is still live.
  second.state.failPath = ''; second.state.public['deals.json'] = null;
  assert.equal((await runDealRemovalRecovery(second.env, { fetchImpl: second.fetchImpl, now: later(20) })).dispatched, 1);
  assert.equal(second.requests.filter(req => req.url.startsWith('https://freefinder.at/')).length, 0);
});

test('invalid source/public snapshots or denied reads never manufacture a success', async () => {
  for (const kind of ['source', 'public', 'fetch']) {
    const f = fixture(), row = await f.seed(); f.sourceClean(row);
    if (kind === 'source') f.state.source['deals.json'] = {};
    if (kind === 'public') f.state.public['deal-map-locations.json'] = {};
    if (kind === 'fetch') f.state.failPath = '/contents/';
    const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
    assert.equal(result.action, 'failed'); assert.equal(f.posts().length, 0);
    assert.ok(await f.kv.get(PREFIX + row.requestId));
  }
});

test('explicit restore cancels old intent by ID and by shared URL before any retry', async () => {
  for (const matching of ['id', 'url']) {
    const f = fixture(), row = await f.seed();
    await cancelDealRemovalRecovery(f.env, matching === 'id' ? { dealId: row.dealId } : { dealUrl: row.dealUrl }, { now: later(1) });
    assert.equal((await checkDealRemovalIntent(f.env, row.requestId)).reason, 'cancelled');
    const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
    assert.equal(result.results[0].action, 'cancelled'); assert.equal(f.posts().length, 0);
    assert.equal((await f.kv.get(ARCHIVE + row.requestId)).status, 'cancelled');
  }
});

test('ordinary content override does not cancel removal; a new request after restore remains active', async () => {
  const f = fixture(), row = await f.seed();
  f.values.set('deal:override:deal-1', JSON.stringify({ hidden: false, updatedAt: +later(2) }));
  assert.equal((await checkDealRemovalIntent(f.env, row.requestId)).active, true);
  await cancelDealRemovalRecovery(f.env, row, { now: later(2) });
  const result = await enqueueDealRemoval(f.env, target(), { fetchImpl: f.fetchImpl, now: later(2) });
  assert.equal((await checkDealRemovalIntent(f.env, result.requestId)).active, true, 'same millisecond explicit new intent binds known restore generation');
  assert.equal((await checkDealRemovalIntent(f.env, row.requestId)).active, false);
});

test('restore during evidence reads is rechecked before dispatch', async () => {
  const f = fixture(), row = await f.seed();
  f.state.beforeFetch = async req => { if (req.path.endsWith('/runs')) await cancelDealRemovalRecovery(f.env, row, { now: later(19) }); };
  const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
  assert.equal(result.results[0].action, 'superseded'); assert.equal(f.posts().length, 0);
});

test('current workflow guard becomes inactive after restore even for a previously accepted dispatch', async () => {
  const f = fixture();
  const accepted = await enqueueDealRemoval(f.env, target(), { fetchImpl: f.fetchImpl, now: START });
  assert.equal((await checkDealRemovalIntent(f.env, accepted.requestId)).active, true);
  await cancelDealRemovalRecovery(f.env, target(), { now: later(1) });
  assert.equal((await checkDealRemovalIntent(f.env, accepted.requestId)).active, false);
  assert.equal((await checkDealRemovalIntent(f.env, 'not-a-uuid')).reason, 'invalid-request');
  assert.equal((await checkDealRemovalIntent(f.env, crypto.randomUUID())).reason, 'unknown-request');
});

test('bounded scans paginate fairly, and bad row does not block unrelated requests', async () => {
  const f = fixture({ pageSize: 4 });
  for (let i = 0; i < 25; i++) await f.seed(target('item-' + i));
  const ids = [...f.values.keys()].filter(key => key.startsWith(PREFIX)).sort();
  f.values.set(ids[0], JSON.stringify({ invalid: true }));
  const first = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
  assert.equal(first.scanned, 20); assert.equal(first.dispatched, 3); assert.equal(first.action, 'failed');
  const second = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(21) });
  assert.equal(second.scanned, 5); assert.equal(second.dispatched, 3);
  assert.equal(f.posts().length, 6);
  assert.equal(new Set(f.posts().map(row => row.body.inputs.removal_request_id)).size, 6);
});

test('future retry clocks and unexpected pagination stop without writes to GitHub', async () => {
  const f = fixture(); await f.seed(target(), { lastAttemptAt: later(60).toISOString() });
  assert.equal((await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) })).action, 'failed');
  assert.equal(f.posts().length, 0);
  f.kv.list = async () => ({ keys: [], list_complete: false, cursor: '' });
  await assert.rejects(runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) }), /cursor did not advance/);
});

async function publicationFixture(options = {}) {
  const f = fixture(options), row = await f.seed(target(), { sourceConfirmedAt: START.toISOString() });
  f.sourceClean(row); f.state.public['deals.json'].deals.push({ id: row.dealId, url: row.dealUrl });
  return { ...f, row };
}

test('failed or obsolete legacy Pages publication is retried once on current source', async () => {
  for (const build of [{ status: 'errored', commit: SHA }, { status: 'built', commit: OLD_SHA }]) {
    const f = await publicationFixture({ build });
    const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
    assert.equal(result.results[0].action, 'publication-requested');
    assert.equal(f.posts().length, 1); assert.ok(f.posts()[0].path.endsWith('/pages/builds'));
    assert.deepEqual(f.posts()[0].body, {});
    const second = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(25) });
    assert.equal(second.results[0].action, 'publication-cooldown'); assert.equal(f.posts().length, 1);
  }
});

test('Pages recovery respects source configuration, build activity and current publication', async () => {
  for (const options of [
    { pages: { build_type: 'unknown', source: { branch: 'main', path: '/docs' } }, action: 'publication-config-unsupported' },
    { pages: { build_type: 'legacy', source: { branch: 'other', path: '/docs' } }, action: 'publication-config-unsupported' },
    { pages: { build_type: 'legacy', source: { branch: 'main', path: '/' } }, action: 'publication-config-unsupported' },
    { build: { status: 'building' }, action: 'publication-building' },
    { build: { status: 'queued' }, action: 'publication-building' },
    { build: { status: 'built', commit: SHA }, action: 'publication-awaiting-propagation' },
    { build: { status: 'mystery' }, action: 'publication-status-unknown' },
  ]) {
    const f = await publicationFixture(options);
    const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
    assert.equal(result.results[0].action, options.action); assert.equal(f.posts().length, 0);
  }
});

test('Pages failures keep pending intent and pre-POST cooldown, then confirm after propagation', async () => {
  const f = await publicationFixture({ pageStatus: 403 });
  const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
  assert.equal(result.action, 'failed'); assert.equal(f.posts().length, 1);
  const second = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(25) });
  assert.equal(second.results[0].action, 'publication-cooldown'); assert.equal(f.posts().length, 1);
  f.state.public = emptyDocs();
  const final = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(26) });
  assert.equal(final.results[0].action, 'confirmed'); assert.equal((await checkDealRemovalIntent(f.env, f.row.requestId)).reason, 'completed');
});

const workflowPages = { build_type: 'workflow', source: { branch: 'main', path: '/docs' } };
test('Actions Pages recovery retains the existing two-read/one-dispatch bound and never claims deployment', async () => {
  for (const pagesRuns of [[], [{ status: 'completed', conclusion: 'failure', head_sha: SHA }],
    [{ status: 'completed', conclusion: 'success', head_sha: SHA }]]) {
    const f = await publicationFixture({ pages: workflowPages, pagesRuns });
    const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
    assert.equal(result.results[0].action, 'publication-requested');
    assert.deepEqual(f.posts().map(row => ({ path: row.path, body: row.body })), [{
      path: '/repos/ataalla24-ux/deal-finder/actions/workflows/pages-publication.yml/dispatches',
      body: { ref: 'main', inputs: { verify_only: 'false' } },
    }]);
    assert.equal(f.requests.filter(row => row.path.endsWith('/pages') || row.path.includes('pages-publication.yml/runs')).length, 2);
    assert.ok(!f.requests.some(row => row.path.includes('/pages/builds')));
    assert.equal((await checkDealRemovalIntent(f.env, f.row.requestId)).active, true);
    const second = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(25) });
    assert.equal(second.results[0].action, 'publication-cooldown');
    assert.equal(f.posts().length, 1);
  }
});

test('Actions Pages active, invalid and unavailable histories fail closed', async () => {
  for (const pagesRuns of [[{ status: 'queued' }], [{ status: 'in_progress' }], [{ status: 'waiting' }],
    [{ status: 'future-unknown' }], null, [null], [{}], Array.from({ length: 21 }, () => ({ status: 'completed' }))]) {
    const f = await publicationFixture({ pages: workflowPages, pagesRuns });
    const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
    assert.equal(result.action, 'failed');
    assert.equal(f.posts().length, 0);
    assert.equal((await checkDealRemovalIntent(f.env, f.row.requestId)).active, true);
  }
  const f = await publicationFixture({ pages: workflowPages, failPath: 'pages-publication.yml/runs' });
  assert.equal((await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) })).action, 'failed');
  assert.equal(f.posts().length, 0);
});

test('Actions Pages ambiguous dispatch keeps cooldown and awaits actual public removal', async () => {
  for (const options of [{ dispatchStatus: 403 }, { dispatchThrows: true }]) {
    const f = await publicationFixture({ pages: workflowPages, ...options });
    const first = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
    assert.equal(first.action, 'failed');
    assert.equal(f.posts().length, 1);
    const second = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(25) });
    assert.equal(second.results[0].action, 'publication-cooldown');
    assert.equal(f.posts().length, 1);
    f.state.public = emptyDocs();
    assert.equal((await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(26) })).results[0].action, 'confirmed');
  }
});

test('Actions Pages needs original source and durable cooldown storage', async () => {
  for (const source of [null, { branch: 'other', path: '/docs' }, { branch: 'main', path: '/' }]) {
    const f = await publicationFixture({ pages: { build_type: 'workflow', source } });
    assert.equal((await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) })).results[0].action, 'publication-config-unsupported');
    assert.equal(f.posts().length, 0);
  }
  const f = await publicationFixture({ pages: workflowPages, failPut: 'deal:removal:pages-build' });
  assert.equal((await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) })).action, 'failed');
  assert.equal(f.posts().length, 0);
});

test('persistent first failures cannot starve the rest of a single twenty-row page', async () => {
  const f = fixture({ dispatchStatus: 503 });
  const records = [];
  for (let i = 0; i < 10; i++) records.push(await f.seed(target('persistent-' + i)));
  for (const minute of [20, 36, 52, 68]) {
    const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(minute) });
    assert.equal(result.dispatched, 3);
  }
  assert.equal(new Set(f.posts().map(row => row.body.inputs.removal_request_id)).size, 10);
  assert.ok(records.every(row => f.posts().some(req => req.body.inputs.removal_request_id === row.requestId)));
});

test('unavailable public site can trigger bounded Pages recovery after source confirmation grace', async () => {
  const f = await publicationFixture();
  f.state.publicStatus = 503;
  const result = await runDealRemovalRecovery(f.env, { fetchImpl: f.fetchImpl, now: later(20) });
  assert.equal(result.results[0].action, 'publication-requested');
  assert.match(result.results[0].publicError, /503/);
  assert.equal(result.action, 'failed');
  assert.equal(f.posts().length, 1);
  assert.ok(f.posts()[0].path.endsWith('/pages/builds'));
  assert.equal((await checkDealRemovalIntent(f.env, f.row.requestId)).active, true);
});

test('restore recognizes existing Instagram aliases and TikTok subdomain video identities', async () => {
  for (const [original, restored] of [
    ['https://www.instagram.com/testmerchant/reel/AbC123/', 'https://instagram.com/p/AbC123/'],
    ['https://m.instagram.com/testmerchant/REEL/AbC123/', 'https://www.instagram.com/reels/AbC123/?tracking=x'],
    ['https://instagram.com/accounts/login/?next=%2Freel%2FAbC123%2F', 'https://instagram.com/p/AbC123/'],
    ['https://m.tiktok.com/VIDEO/123456789/', 'https://www.tiktok.com/@merchant/video/123456789?lang=de'],
  ]) {
    const f = fixture();
    const queued = await enqueueDealRemoval(f.env, { dealUrl: original }, { fetchImpl: f.fetchImpl, now: START });
    await cancelDealRemovalRecovery(f.env, { dealId: 'new-id', dealUrl: restored }, { now: later(1) });
    assert.equal((await checkDealRemovalIntent(f.env, queued.requestId)).reason, 'cancelled', original);
  }
  const f = fixture();
  const queued = await enqueueDealRemoval(f.env, { dealUrl: 'https://instagram.com/reel/AbC123/' }, { fetchImpl: f.fetchImpl, now: START });
  await cancelDealRemovalRecovery(f.env, { dealUrl: 'https://instagram.com/reel/abc123/' }, { now: later(1) });
  assert.equal((await checkDealRemovalIntent(f.env, queued.requestId)).active, true, 'shortcode case is significant');
});

test('recovery URL identities agree with production moderation for supported aliases and distinct flights', async () => {
  const { normalizeUrl } = await import('../../scraper/deal-moderation-utils.js');
  const pairs = [
    ['https://www.instagram.com/merchant/REEL/AbC123/', 'https://m.instagram.com/p/AbC123/?utm=x'],
    ['https://instagram.com/accounts/login/?next=%2Freel%2FAbC123%2F', 'https://instagram.com/tv/AbC123/'],
    ['https://m.tiktok.com/video/123456/', 'https://www.tiktok.com/@merchant/VIDEO/123456/?utm=x'],
    ['https://www.example.com/Offer/?tracking=yes', 'https://example.com/offer'],
    ['https://example.com/trip/flights/select?originIata=VIE&destinationIata=BER&dateOut=2027-01-02&dateIn=2027-01-05&track=x',
      'https://example.com/trip/flights/select?dateIn=2027-01-05&dateOut=2027-01-02&destinationIata=ber&originIata=vie'],
  ];
  for (const [original, alias] of pairs) {
    assert.equal(normalizeUrl(original), normalizeUrl(alias));
    const f = fixture();
    const request = await enqueueDealRemoval(f.env, { dealUrl: original }, { fetchImpl: f.fetchImpl, now: START });
    await cancelDealRemovalRecovery(f.env, { dealUrl: alias }, { now: later(1) });
    assert.equal((await checkDealRemovalIntent(f.env, request.requestId)).active, false);
  }
  const first = 'https://example.com/trip/flights/select?originIata=VIE&destinationIata=BER&dateOut=2027-01-02&dateIn=2027-01-05';
  const other = first.replace('2027-01-02', '2027-01-03');
  assert.notEqual(normalizeUrl(first), normalizeUrl(other));
  const f = fixture();
  const request = await enqueueDealRemoval(f.env, { dealUrl: first }, { fetchImpl: f.fetchImpl, now: START });
  await cancelDealRemovalRecovery(f.env, { dealUrl: other }, { now: later(1) });
  assert.equal((await checkDealRemovalIntent(f.env, request.requestId)).active, true);
});
