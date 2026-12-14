import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { SOURCE_RECOVERY_LANES as lanes, latestSourceSlot, recoverScheduledSources } from '../src/scheduled-source-recovery.js';

const now = new Date('2026-12-03T19:00:00Z');
function fixture({ runs = [], state = 'active', enabled = 'true', loseResponse = false, corruptReadback = false, failWrite = false } = {}) {
  const data = new Map(), posts = [], calls = [], writes = [];
  const env = { GITHUB_WORKFLOW_TOKEN: 'test-secret', REFERRAL_KV: {
    async get(key) { const result = data.get(key); return corruptReadback && result?.status === 'requesting' ? null : result || null; },
    async put(key, value) { writes.push(key); if (failWrite && !key.endsWith('cursor')) throw new Error('KV write failed'); data.set(key, JSON.parse(value)); },
  } };
  const fetchImpl = async (url, init) => {
    calls.push(url); assert.ok(url.startsWith('https://api.github.com/repos/ataalla24-ux/deal-finder/'));
    assert.equal(init.headers.authorization, 'Bearer test-secret');
    if (url.includes('/variables/')) return Response.json({ value: enabled });
    if (url.endsWith('/dispatches')) {
      posts.push({ workflow: url.split('/workflows/')[1].split('/')[0], ...JSON.parse(init.body) });
      if (loseResponse) throw new Error('Ambiguous connection closed');
      return new Response(null, { status: 204 });
    }
    if (url.includes('/runs?')) return Response.json({ workflow_runs: runs });
    return Response.json({ state });
  };
  return { data, posts, calls, writes, run: (time = now, maxChecks = 4) => recoverScheduledSources(env, { fetchImpl, now: time, maxChecks }) };
}
const runAt = at => ({ status: 'completed', conclusion: 'success', created_at: at, event: 'schedule' });

test('bounded latest-slot catch-up and fair cursor never replay all missed days', async () => {
  const f = fixture(); const report = await f.run();
  assert.equal(report.length, 4); assert.equal(f.posts.length, 2);
  assert.deepEqual(f.posts.map(x => x.workflow), ['tiktok-deals.yml', 'apify-discovery.yml']);
  assert.deepEqual(f.posts[0].inputs, { text_only: 'true', scheduled_recovery: 'true' });
  assert.deepEqual(f.posts[1].inputs, { mode: 'scan' });
  assert.equal(f.posts[0].ref, 'main');
  for (const { workflow } of f.posts) {
    assert.equal(f.writes.filter(key => key === 'watchdog:scheduled-source:' + workflow).length, 1);
    assert.equal(report.find(row => row.workflow === workflow).action, 'requested');
  }
  assert.equal(report[0].slotAt, '2026-12-03T17:15:00.000Z');
  assert(f.calls.length <= 12, 'bounded additional GitHub requests');
  const next = await f.run(new Date(+now + 15 * 60_000));
  assert.equal(next[0].workflow, lanes[4].workflow);
  assert.equal(f.posts.length, 4);
  f.data.set('watchdog:scheduled-source:cursor', { next: 0 });
  const replay = await f.run(new Date(+now + 30 * 60_000));
  assert.equal(replay[0].action, 'cooldown'); assert.equal(replay[1].action, 'cooldown');
  assert.deepEqual(f.posts.slice(-2).map(x => x.workflow), ['power-scraper.yml', 'food-provider-discovery.yml']);
});

test('existing starts, including failed provider attempts, consume the slot or rolling interval', async () => {
  for (const conclusion of ['success', 'failure', 'cancelled']) {
    const f = fixture({ runs: [{ ...runAt('2026-12-03T18:00:00Z'), conclusion }] });
    assert((await f.run()).every(x => x.action === 'recent')); assert.equal(f.posts.length, 0);
  }
  const f = fixture({ runs: [runAt('2026-12-03T08:00:00Z')] });
  const rows = await f.run();
  assert.equal(rows[0].action, 'requested', 'a previous TikTok slot cannot delay recovery');
  assert.equal(rows[1].action, 'recent', 'Apify 2 still observes its 12h cadence');
});

test('all active states and explicit workflow or source pauses suppress dispatch', async () => {
  for (const status of ['queued', 'in_progress', 'waiting', 'pending']) {
    const f = fixture({ runs: [{ status }] });
    assert((await f.run()).every(x => x.action === 'already-running')); assert.equal(f.posts.length, 0);
  }
  const f = fixture({ state: 'disabled_manually' });
  assert((await f.run()).every(x => x.action === 'disabled')); assert.equal(f.posts.length, 0);
  const paused = fixture({ enabled: 'false' }); const rows = await paused.run();
  assert.equal(rows[1].action, 'paused'); assert.equal(rows[3].action, 'paused');
});

test('ambiguous acceptance consumes dispatch allowance and persists cooldown', async () => {
  const f = fixture({ loseResponse: true });
  const result = await f.run(); assert.equal(f.posts.length, 2);
  assert.equal(result.filter(x => x.action === 'failed').length, 2);
  f.data.set('watchdog:scheduled-source:cursor', { next: 0 });
  const again = await f.run(new Date(+now + 60_000));
  assert.equal(again[0].action, 'cooldown'); assert.equal(again[1].action, 'cooldown');
  assert(!f.posts.slice(2).some(x => ['tiktok-deals.yml', 'apify-discovery.yml'].includes(x.workflow)));
});

test('write and readback failure cannot dispatch an unrecorded source run', async () => {
  for (const options of [{ failWrite: true }, { corruptReadback: true }]) {
    const f = fixture(options); assert((await f.run()).every(x => x.action === 'failed')); assert.equal(f.posts.length, 0);
  }
});

test('invalid saved clocks and future/invalid actual run timestamps fail closed', async () => {
  for (const created_at of ['nonsense', '2026-12-04T00:00:00Z', null]) {
    const f = fixture({ runs: [{ ...runAt(created_at) }] });
    assert((await f.run()).every(x => x.action === 'failed')); assert.equal(f.posts.length, 0);
  }
  const f = fixture(); f.data.set('watchdog:scheduled-source:tiktok-deals.yml', { requestedAt: 'bad' });
  assert.equal((await f.run())[0].action, 'failed'); assert(!f.posts.some(x => x.workflow === 'tiktok-deals.yml'));
});

test('grace and midnight selection use original UTC slots', () => {
  assert.equal(new Date(latestSourceSlot(lanes[0], new Date('2026-12-03T17:29:59Z'))).toISOString(), '2026-12-03T05:15:00.000Z');
  assert.equal(new Date(latestSourceSlot(lanes[0], new Date('2026-12-03T17:30:00Z'))).toISOString(), '2026-12-03T17:15:00.000Z');
  assert.equal(new Date(latestSourceSlot(lanes[0], new Date('2026-12-03T00:01:00Z'))).toISOString(), '2026-12-02T17:15:00.000Z');
});

test('TikTok imported captions and labelled credential audits do not prove a scan', async () => {
  for (const display_title of ['TikTok browser candidate import', 'Apify 2 credential audit', 'Food provider credential audit']) {
    const f = fixture({ runs: [{ ...runAt('2026-12-03T18:58:00Z'), display_title }] });
    await f.run(); assert.equal(f.posts.length, 2);
  }
});

test('busy deletion recovery can reduce source work without losing fair progress', async () => {
  const f = fixture(); assert.equal((await f.run(now, 1)).length, 1);
  assert.equal((await f.run(now, 1))[0].workflow, lanes[1].workflow);
});

test('recovery mirrors existing cron slots and never changes production limits', async () => {
  for (const lane of lanes) {
    const source = await readFile(new URL(`../../.github/workflows/${lane.workflow}`, import.meta.url), 'utf8');
    const hours = lane.workflow === 'apify-instagram-daily.yml' ? '*/6' : lane.hours.join(',');
    assert(source.includes(`cron: '${lane.minute} ${hours} * * *'`), `${lane.workflow} cron changed; recovery policy must be reviewed`);
    if (lane.workflow === 'tiktok-deals.yml') {
      assert.equal(lane.interval, 0);
      assert.match(source, /scheduled_recovery:/);
      assert.match(source, /TikTok manual deal scan/);
    } else {
      assert(lane.interval >= Math.min(...lane.hours.map((hour, i, a) => ((a[(i + 1) % a.length] - hour + 24) % 24 || 24) * 60)));
    }
  }
  const source = await readFile(new URL('../src/scheduled-source-recovery.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /TIKTOK_USERNAME|TIKTOK_PASSWORD|OPENAI_API_KEY|retryAt\s*[:=]/);
});

test('reruns consume cadence using actual start time across every branch', async () => {
  const f = fixture({ runs: [{ ...runAt('2026-12-01T18:00:00Z'), head_branch: 'diagnostic', run_attempt: 2, run_started_at: '2026-12-03T18:59:00Z' }] });
  assert((await f.run()).every(row => row.action === 'recent'));
  assert.equal(f.posts.length, 0);
  assert(f.calls.filter(url => url.includes('/runs?')).every(url => !url.includes('branch=')));
  const bad = fixture({ runs: [{ ...runAt('2026-12-01T18:00:00Z'), run_attempt: 2 }] });
  assert((await bad.run()).every(row => row.action === 'failed')); assert.equal(bad.posts.length, 0);
  const incomplete = fixture({ runs: [{ event: 'schedule', created_at: '2026-12-01T18:00:00Z' }] });
  assert((await incomplete.run()).every(row => row.action === 'failed')); assert.equal(incomplete.posts.length, 0);
});

test('known denied admissions do not count as real source attempts in recovery',async()=>{
  const f=fixture({runs:[{...runAt('2026-12-03T18:58:00Z'),id:'100'}]});
  f.data.set('watchdog:scheduled-source:denied:tiktok-deals.yml',{'100':'2026-12-03T18:58:01.000Z'});
  assert.equal((await f.run())[0].action,'requested');
  assert.deepEqual(f.posts.map(row=>row.workflow),['tiktok-deals.yml']);
});

test('a late Apify 2 claim still requires a full 12h before reserving another slot', async () => {
  const f = fixture();
  f.data.set('watchdog:scheduled-source:cursor', { next: 1 });
  f.data.set('watchdog:scheduled-source:admission:apify-discovery.yml',
    { runId: '98', claimedAt: new Date(+now - 720 * 60_000 + 1).toISOString() });
  assert.equal((await f.run(now, 1))[0].action, 'recent');
  assert.equal(f.calls.length, 0);
  assert.equal(f.data.has('watchdog:scheduled-source:apify-discovery.yml'), false);
  f.data.set('watchdog:scheduled-source:cursor', { next: 1 });
  assert.equal((await f.run(new Date(+now + 1), 1))[0].action, 'requested');
  assert.equal(f.posts.length, 1);
});

test('TikTok watchdog keeps its grace period and deduplicates a claim, intent or real run within each slot', async () => {
  const key = 'watchdog:scheduled-source:';
  const workflow = 'tiktok-deals.yml';
  const slot = Date.parse('2026-12-03T17:15:00Z');
  const graceEnds = slot + 15 * 60_000;
  for (const kind of ['claim', 'intent', 'history']) {
    for (const delta of [-1, 0]) {
      const start = new Date(slot + delta).toISOString();
      const f = fixture({ runs: kind === 'history' ? [runAt(start)] : [] });
      if (kind === 'claim') f.data.set(key + 'admission:' + workflow, { runId: '98', claimedAt: start });
      if (kind === 'intent') f.data.set(key + workflow, {
        requestedAt: start, slotAt: delta < 0 ? '2026-12-03T05:15:00.000Z' : start,
      });
      const prior = (await f.run(new Date(graceEnds - 1), 1))[0];
      assert.equal(prior.action, kind === 'intent' ? 'cooldown' : 'recent', kind);
      assert.equal(f.posts.length, 0);
      f.data.set(key + 'cursor', { next: 0 });
      const result = (await f.run(new Date(graceEnds), 1))[0];
      if (delta < 0) {
        assert.equal(result.action, 'requested', kind);
        assert.equal(result.slotAt, new Date(slot).toISOString());
        assert.equal(f.posts.length, 1);
      } else {
        assert.equal(result.action, kind === 'intent' ? 'cooldown' : 'recent', kind);
        assert.equal(f.posts.length, 0);
      }
      if (kind === 'claim' && delta === 0) assert.equal(f.calls.length, 0);
    }
  }
});

test('the last watchdog result rotates across thirteen lanes without a cursor write on normal ticks', async () => {
  const f = fixture({ state: 'disabled' });
  const key = 'watchdog:discovery:health';
  const report = rows => [{ workflow: 'deal-moderation.yml' }, ...rows];
  let previous = [10, 11, 12, 0].map(i => ({ workflow: lanes[i].workflow, action: 'recent' }));
  let next = 1;
  for (const [i, count] of [1, 4, 4, 4, 4, 1, 1].entries()) {
    const time = new Date(+now + i * 900000);
    f.data.set(key, { checkedAt: new Date(+time - 900000).toISOString(), results: report(previous) });
    previous = await f.run(time, count);
    assert.deepEqual(previous.map(row => row.workflow),
      Array.from({ length: count }, (_, n) => lanes[(next + n) % lanes.length].workflow));
    next = (next + count) % lanes.length;
    assert.equal(f.data.has('watchdog:scheduled-source:cursor'), false);
  }
  assert.equal(f.posts.length, 0);
});

test('stale, malformed and incomplete health cannot select lanes or disable durable claim checks', async () => {
  const row = { workflow: lanes[3].workflow, action: 'failed' };
  const prefix = { workflow: 'deal-moderation.yml' };
  const current = new Date(+now - 600000).toISOString();
  for (const [checkedAt, results] of [
    [current, [row]], [current, [prefix, row, row, row, row]], [current, [prefix, row, row]],
    [current, [prefix, { workflow: 'scheduled-sources', action: 'failed' }]],
    ['broken', [prefix, row]], [new Date(+now + 1).toISOString(), [prefix, row]],
    [new Date(+now - 3600000).toISOString(), [prefix, row]],
  ]) {
    const f = fixture();
    f.data.set('watchdog:discovery:health', { checkedAt, results });
    f.data.set('watchdog:scheduled-source:cursor', { next: 2 });
    f.data.set('watchdog:scheduled-source:admission:power-scraper.yml', { runId: '99', claimedAt: current });
    assert.deepEqual(await f.run(now, 1), [{ workflow: lanes[2].workflow, action: 'recent' }]);
    assert.equal(f.posts.length, 0);
    assert.equal(f.data.get('watchdog:scheduled-source:cursor').next, 3);
  }
});
