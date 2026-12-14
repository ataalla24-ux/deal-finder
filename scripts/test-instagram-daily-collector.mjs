import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildConfig, runMetaInstagramCollector } from '../scraper/meta-instagram-deals.js';
import { reviewedFoodGuides } from '../scraper/instagram-food-bloggers.js';

const start = new Date('2026-12-14T21:00:00Z'); // 22:00 in Vienna
const later = minutes => new Date(+start + minutes * 60_000);
const merchant = username => ({ username, accountType: 'merchant', category: 'food' });
const emptyHead = username => Response.json({ business_discovery: { username, media: { data: [] } } });
const graphError = code => Response.json({ error: { code, message: 'Fixture failure' } }, { status: 400 });
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

// Use real report, scan and collector persistence. Both scan stores, all JSON
// inputs and all write targets are local to the individual test.
function fixture(t, accounts, blocked = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-daily-collector-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name + '.json');
  const write = (name, value) => fs.writeFileSync(file(name), JSON.stringify(value));
  write('watch', { accounts });
  write('registry', { accounts: blocked.map(username => ({ username, blockedByModeration: true })) });
  const paths = { watchlistPath: file('watch'), registryPath: file('registry'), candidatePaths: [] };
  const env = {
    META_INSTAGRAM_DAILY_COVERAGE: '1',
    META_INSTAGRAM_MAX_COVERAGE: '1',
    META_INSTAGRAM_FOOD_SOURCES_ONLY: '1',
  };
  return async ({ now = start, reply = emptyHead, limit = 10, accountLimit = 20, peer, profileNow } = {}) => {
    const config = {
      ...buildConfig(env, now), instagramAccessToken: 'FAKE', instagramUserId: '123', hashtags: [],
      maxGraphRequests: limit, maxAccountsPerRun:accountLimit, maxRetries: 0, taggedMediaEnabled: false,
      mediaOcrEnabled: false, mediaLlmEnabled: false, mediaVisionEnabled: false,
      statePath: file('state'), reportPath: file('report'), outputPath: file('out'),
      graphEvidencePath: file('evidence'),
    };
    if (peer) write('peer', { scope: config.graphVersion + ':123', sources: {
      ['account:' + peer]: { updatedAt: later(-1).toISOString(), rows: [], report: { pages: 1 } },
    } });
    const calls = [];
    const result = await runMetaInstagramCollector({
      env, config, paths, now, profileNow, scanStatePath: file('scan'), peerScanStatePath: file('peer'),
      fetchImpl: async url => {
        const name = new URL(url).searchParams.get('fields')?.match(/^business_discovery\.username\(([^)]+)\)/)?.[1];
        calls.push(name);
        return reply(name, calls.length);
      },
    });
    assert.ok(calls.every(name => accounts.some(account => account.username === name)));
    const daily = result.report.accountCoverage.daily;
    assert.ok(daily);
    const { day, summary, previousDay } = daily;
    assert.deepEqual(daily, { day, summary, previousDay });
    const { attemptedAt } = result.state.dailyCoverage;
    assert.deepEqual(result.state.dailyCoverage, { day, summary, previousDay, attemptedAt });
    assert.deepEqual(read(file('state')).dailyCoverage, result.state.dailyCoverage);
    assert.deepEqual(read(file('report')).accountCoverage.daily, daily);
    return { ...result, calls, daily, summary, attemptedAt };
  };
}

test('empty business heads count once, moderation and food filters stay effective, and Vienna midnight rolls totals forward', async t => {
  const run = fixture(t, [merchant('.bad'),merchant('bad..name'),merchant('bad.'),
    merchant('alpha.cafe'), { ...merchant('test.scout'), accountType: 'creator' },
    merchant('blocked.cafe'), { username: 'test.fashion', category: 'shopping' }], ['blocked.cafe']);
  const first = await run();
  assert.equal(first.shouldFail, false);
  assert.deepEqual(first.calls.sort(), ['alpha.cafe', 'test.scout']);
  assert.equal(first.report.sources.instagramGraph.fetched, 0);
  assert.equal(first.daily.day, '2026-12-14');
  assert.equal(first.daily.previousDay, null);
  assert.equal(first.summary.total, 2);
  assert.equal(first.summary.checked, 2);
  assert.equal(first.summary.scouts.checked, 1);
  assert.deepEqual(first.summary.run, { attempted: 2, successful: 2, failed: 0 });
  assert.deepEqual(first.attemptedAt, { 'alpha.cafe': start.toISOString(), 'test.scout': start.toISOString() });
  const again = await run({ now: later(10) });
  assert.deepEqual(again.calls, []);
  assert.equal(again.summary.checked, 2);
  assert.equal(again.summary.run.successful, 0);
  assert.deepEqual(again.attemptedAt, first.attemptedAt);
  const next = await run({ now: later(120) });
  assert.equal(next.daily.day, '2026-12-15');
  assert.deepEqual(next.daily.previousDay, { day: again.daily.day, summary: again.summary });
  assert.deepEqual(next.calls, [], 'midnight does not bypass the minimum rescan gap');
  assert.equal(next.summary.checked, 0);
  assert.equal(next.summary.remaining, 2);
  assert.deepEqual(next.attemptedAt, {});
});

for (const username of [undefined, 'wrong.cafe']) {
  test((username ? 'mismatched' : 'missing') + ' business username fails and enforces a durable cooldown', async t => {
    const run = fixture(t, [merchant('expected.cafe')]);
    const first = await run({ reply: () => emptyHead(username) });
    assert.deepEqual(first.calls, ['expected.cafe']);
    assert.equal(first.report.sources.instagramGraph.errors[0].code, 'media-collection-unavailable');
    assert.equal(first.state.sourceFailures.accounts['expected.cafe'].cooldownUntil, later(360).toISOString());
    assert.equal(first.summary.pausedReasons['media-collection-unavailable'], 1);
    assert.equal(first.summary.checked, 0);
    assert.equal(first.summary.failedAttempts, 1);
    assert.deepEqual(first.attemptedAt, { 'expected.cafe': start.toISOString() });
    const paused = await run({ now: later(180) });
    assert.deepEqual(paused.calls, []);
    assert.equal(paused.summary.paused, 1);
    assert.equal(paused.summary.attempted, 0);
  });
}

test('a fresh peer cache replay counts as neither a request nor a daily check', async t => {
  const run = fixture(t, [merchant('cached.cafe')]);
  const replay = await run({ peer: 'cached.cafe' });
  assert.deepEqual(replay.calls, []);
  assert.equal(replay.report.sources.instagramGraph.coverage[0].cacheHit, true);
  assert.equal(replay.summary.remaining, 1);
  assert.equal(replay.summary.checked, 0);
  assert.equal(replay.summary.run.attempted, 0);
  assert.deepEqual(replay.attemptedAt, {});
  const fresh = await run({ now: later(31) });
  assert.deepEqual(fresh.calls, ['cached.cafe']);
  assert.equal(fresh.summary.checked, 1);
});

test('one-request cap and Graph 110 leave unattempted profiles available and retain the monthly hold', async t => {
  const run = fixture(t, ['alpha.cafe', 'beta.cafe', 'gamma.cafe'].map(merchant));
  const first = await run({ limit: 1, reply: () => graphError(110) });
  assert.equal(first.calls.length, 1);
  const [blocked] = first.calls;
  assert.equal(first.state.sourceFailures.accounts[blocked].cooldownHours, 720);
  assert.equal(first.summary.pausedReasons['110'], 1);
  assert.equal(first.summary.remaining, 2);
  assert.equal(first.summary.skipped, 2);
  const next = await run({ now: later(5), limit: 1 });
  assert.equal(next.calls.length, 1);
  assert.notEqual(next.calls[0], blocked);
  assert.equal(next.summary.paused, 1);
  assert.equal(next.summary.checked, 1);
  assert.equal(next.summary.remaining, 1);
  assert.equal(next.summary.skipped, 1);
});

test('a global Graph error preserves the preceding empty success and retry delay on restart', async t => {
  const run = fixture(t, ['alpha.cafe', 'beta.cafe', 'gamma.cafe'].map(merchant));
  const first = await run({ reply: (name, index) => index === 1 ? emptyHead(name) : graphError(190) });
  assert.equal(first.calls.length, 2);
  assert.equal(first.report.sources.instagramGraph.globalError.code, 190);
  assert.deepEqual(first.summary.run, { attempted: 2, successful: 1, failed: 1 });
  assert.equal(first.summary.checked, 1);
  assert.equal(first.summary.skipped, 1);
  assert.deepEqual(Object.keys(first.attemptedAt).sort(), [...first.calls].sort());
  const next = await run({ now: later(5) });
  assert.equal(next.calls.length, 1);
  assert.ok(!first.calls.includes(next.calls[0]));
  assert.equal(next.summary.checked, 2);
  assert.equal(next.summary.failedAttempts, 1);
});

test('shared quota rejection defers the second profile without recording it as attempted', async t => {
  const run = fixture(t, ['alpha.cafe', 'beta.cafe'].map(merchant));
  const result = await run({ reply: (name, index) => {
    if (index > 1) throw Object.assign(new Error('quota deferred'), { code: 'SCAN_BUDGET' });
    return emptyHead(name);
  } });
  assert.equal(result.report.sources.instagramGraph.budgetDeferred, true);
  assert.equal(result.calls.length, 2);
  assert.deepEqual(result.attemptedAt, { [result.calls[0]]: start.toISOString() });
  assert.deepEqual(result.summary.run, { attempted: 1, successful: 1, failed: 0 });
  assert.equal(result.summary.skipped, 1);
  assert.equal(result.summary.remaining, 1);
});

test('a head completing over midnight belongs to the receipt day and ends the previous queue', async t => {
  const run = fixture(t, ['alpha.cafe', 'beta.cafe', 'gamma.cafe'].map(merchant));
  const midnight = later(120);
  const before = new Date(+midnight - 1000);
  let clock = before;
  const result = await run({ now: before, profileNow: () => clock, reply: (name, index) => {
    if (index === 2) clock = midnight;
    return emptyHead(name);
  } });
  assert.equal(result.calls.length, 2);
  assert.equal(result.daily.day, '2026-12-15');
  assert.equal(result.daily.previousDay.day, '2026-12-14');
  assert.equal(result.daily.previousDay.summary.checked, 1);
  assert.equal(result.summary.checked, 1);
  assert.deepEqual(result.attemptedAt, { [result.calls[1]]: midnight.toISOString() });
});

test('a saved partial day resumes without re-counting successful reads, holds, platforms or blocked guides', async t => {
  const guides = reviewedFoodGuides().slice(0,110);
  assert.equal(guides.length,110);
  const blocked = guides[0].username;
  const run = fixture(t, [...guides, {username:'foodora.at',accountType:'platform',category:'food'},
    ...Array.from({length:50},(_,i)=>merchant('restaurant_'+i))], [blocked]);
  const first = await run({limit:64,accountLimit:300,
    reply:(name,i)=>i<=5 ? graphError(110) : emptyHead(name)});
  assert.equal(first.calls.length,64);
  assert.ok(first.calls[7].startsWith('restaurant_'));
  assert.equal(first.report.accountCoverage.firstChecksThisRun,59);
  assert.ok(!first.calls.includes(blocked));
  assert.equal(first.summary.foodGuides.total,109);
  assert.equal(first.summary.foodGuides.paused,5);
  assert.equal(first.summary.foodGuides.checked,51);
  assert.equal(first.summary.checked,59);
  const next = await run({limit:80,accountLimit:300,now:later(65)});
  assert.equal(next.calls.some(name=>first.calls.includes(name)),false);
  assert.deepEqual(next.summary.foodGuides,{total:109,checked:104,remaining:0,paused:5});
  assert.equal(next.summary.scouts.total,110);
  const tomorrow = await run({limit:1,accountLimit:300,now:later(540)});
  assert.equal(tomorrow.daily.previousDay.summary.foodGuides.checked,104);
  assert.equal(tomorrow.summary.foodGuides.checked,1);
  assert.equal(tomorrow.summary.foodGuides.paused,5);
});
