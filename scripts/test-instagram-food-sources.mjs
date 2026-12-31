import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSharedQuotaFetch } from '../scraper/instagram-shared-quota.js';
import { DAILY_VIENNA_START, DAILY_VIENNA_TAGS, DAILY_FOOD_TAGS } from '../scraper/instagram-daily-priorities.js';
import { admitDailyViennaTag, reserveViennaSlot, viennaWindow, fixedViennaTags, viennaCatalog, viennaCycleDays } from '../scraper/instagram-vienna-hashtags.js';
import { hashtagFetch, hashtagProgress } from '../scraper/instagram-hashtag-recovery.js';
import { FOOD_GRAPH_HASHTAGS, COMBINED_FOOD_HASHTAGS, foodGraphHashtags, selectInstagramFoodAccounts, isDedicatedFoodHashtag } from '../scraper/instagram-food-source-policy.js';

assert.deepEqual(selectInstagramFoodAccounts([{
  username: 'freefinder.at', approvedFoodSource: true, consumerFoodOfferEvidence: true,
  name: 'FreeFinder Essen und Trinken Wien', approvedDeals: 100,
}]).excluded, [{ username: 'freefinder.at', reason: 'own-deal-republication' }],
'our own reposts must not consume merchant slots even after historical false approvals');
import { buildConfig, loadAccountCatalog, runMetaInstagramCollector } from '../scraper/meta-instagram-deals.js';
import { selectCoverageAccounts, selectCoverageHashtags } from '../scraper/instagram-source-scheduler.js';
import { runWienDealsCombined } from '../scraper/wien-deals-combined.js';
import { FIXED_VIENNA_TAGS, VIENNA_TAG_COUNT, activeViennaTags, rotatingHashtags, captionHashtags, scanViennaHashtags } from '../scraper/instagram-vienna-hashtags.js';

const now = new Date('2026-10-30T14:00:00Z');

const rotationStart = Date.parse('2026-12-14T20:00:00Z');
const hour = 3600000;
// A failed or delayed collector must not turn a partial scan into a completed
// search, or make a second Graph lane spend an unreserved weekly slot.
function mockTagQuota(clock, transport, { conflicts = 0, ledger } = {}) {
  let state = { version: 1, reservations: [], pausedUntil: 0, viennaSlots: ledger }, revision = 0;
  const store = {
    read: async () => ({ state: structuredClone(state), revision }),
    compareAndSwap: async (base, next) => {
      if (base !== revision) return false;
      if (next.viennaSlots && !state.viennaSlots && conflicts-- > 0) {
        revision++;
        state.concurrent = true;
        return false;
      }
      state = structuredClone(next);
      revision++;
      return true;
    },
  };
  return { store, fetchImpl: createSharedQuotaFetch(transport, { store, clock: () => +clock() }),
    get state() { return state; } };
}

test('rotating slots cover failed and late lookups, including stale, missing and corrupt ledgers', () => {
  const opening = rotationStart;
  const previous = '1010wien', opposite = '1100wien';
  const next = opening + 192 * hour;
  const regular = reserveViennaSlot(undefined, previous, opening + 2 * hour);
  const extended = reserveViennaSlot(regular, previous, opening + 36 * hour - 1);
  assert(regular && extended && regular !== extended);
  assert(reserveViennaSlot(regular, opposite, next));
  assert.equal(reserveViennaSlot(extended, previous, opening + 36 * hour), false);
  for (const ledger of [extended, undefined, { version: 1, slots: Array(24).fill(null) }]) {
    assert.equal(reserveViennaSlot(ledger, opposite, next + 14 * hour - 1), false);
    assert(reserveViennaSlot(ledger, opposite, next + 14 * hour));
  }
  assert.equal(reserveViennaSlot({version: 1, slots: []}, opposite, next + 15 * hour), false);
  assert.equal(reserveViennaSlot(regular, 'unknown', next), false);
  assert.equal(reserveViennaSlot(regular, previous, NaN), false);
});

test('CAS conflict, cached-ID media and slot wait keep hourly headroom and later fixed requests intact', async () => {
  let now = new Date(rotationStart + 35 * hour);
  const sent = [];
  const quota = mockTagQuota(() => now, async (url, init) => {
    assert.deepEqual(Object.getOwnPropertySymbols(init || {}), []);
    sent.push(url);
    return Response.json({ data: [] });
  }, { conflicts: 2 });
  const first = hashtagFetch(quota.fetchImpl, '1010wien', () => now, true);
  await first('https://graph.facebook.com/123/recent_media', {});
  assert.equal(quota.state.viennaSlots.slots[0].tag, '1010wien');
  assert.equal(quota.state.concurrent, true);
  assert.equal(quota.fetchImpl.quotaStats.requests, 1);
  now = new Date(rotationStart + 192 * hour);
  const other = hashtagFetch(quota.fetchImpl, '1100wien', () => now, false);
  await assert.rejects(other('https://graph.facebook.com/ig_hashtag_search'), { code: 'HASHTAG_SLOT' });
  assert.equal(quota.fetchImpl.quotaStats.stopped, false);
  await hashtagFetch(quota.fetchImpl, 'wien', () => now, false)('https://graph.facebook.com/456/recent_media');
  now = new Date(rotationStart + 205 * hour);
  await other('https://graph.facebook.com/ig_hashtag_search');
  assert.equal(sent.length, 3);
  assert.equal(quota.state.viennaSlots.slots[0].tag, '1100wien');
  now = new Date(rotationStart + 213 * hour);
  await assert.rejects(other('https://graph.facebook.com/ig_hashtag_search'), { code: 'HASHTAG_SLOT' });
  assert.equal(sent.length, 3);
});

function tagSnapshot(at, partial = false) {
  const updatedAt = new Date(at).toISOString();
  return { updatedAt, rows: [],
    report: { pages: partial ? 3 : 1, incomplete: partial, stopReason: partial ? 'page-limit' : 'exhausted' },
    checkpoint: { lastAttemptAt: updatedAt, lastSuccessfulAt: partial ? new Date(at - hour).toISOString() : updatedAt,
      resumeAfter: partial ? 'OLDER' : '' } };
}

test('reconstruct the bounded queue after skipped jobs, cache eviction and Vienna midnight', () => {
  const at = rotationStart + hour;
  const sources = { 'hashtag:1010wien': tagSnapshot(at, true), 'hashtag:newopeningvienna': tagSnapshot(at),
    'hashtag:wien': tagSnapshot(at), 'hashtag:1020wien': tagSnapshot(at + 48 * hour),
    'hashtag:wienfood': { ...tagSnapshot(at), report: { pages: 0, cacheHit: true, incomplete: false } } };
  const get = key => sources[key] || {};
  const run = (now, previous, scope = 'scope') => hashtagProgress({ now: new Date(now), scope,
    scanStore: { get }, previous });
  const early = run(at);
  assert(early.cooling.has('1010wien'));
  assert(early.summary.complete.includes('wien'));
  assert(early.summary.missing.includes('1020wien') && early.summary.missing.includes('wienfood'));
  delete sources['hashtag:1020wien'];
  const late = run(at + 21 * hour, early.state);
  assert(late.summary.missing.includes('wien'));
  assert.deepEqual(late.catchUp, ['1010wien', '1020wien']);
  assert.deepEqual(late.summary.partial, ['1010wien']);
  assert.equal(late.summary.notDue.length, 45);
  for (const key of Object.keys(sources)) delete sources[key];
  const later = run(at + 8 * 24 * hour, early.state);
  assert(later.summary.waitingForRotation.includes('1010wien'));
  assert(later.summary.complete.includes('newopeningvienna'));
  assert(later.summary.missing.includes('1030wien'));
  assert(!run(at + 8 * 24 * hour, early.state, 'other').summary.complete.includes('newopeningvienna'));
  assert(!run(at + 16 * 24 * hour, early.state).summary.complete.includes('newopeningvienna'));
  assert(!JSON.stringify(early.state).includes('OLDER'));
});

test('real main collector resumes a partial before low-yield cooldown, observes bans and closes only fresh results', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-tag-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  fs.writeFileSync(file('empty'), '{"accounts":[]}');
  const paths = { watchlistPath: file('empty'), registryPath: file('empty'), publishedPath: file('empty'), candidatePaths: [] };
  const now = new Date(rotationStart + 22 * hour);
  const prior = +now - 4 * hour;
  const config = { ...buildConfig(rotationConfig, now), instagramAccessToken: 'FAKE', instagramUserId: '123',
    statePath: file('state'), reportPath: file('report'), graphEvidencePath: file('evidence'), outputPath: file('output'),
    mediaOcrEnabled: false, mediaLlmEnabled: false, maxGraphRequests: 8, maxPagesPerSource: 3 };
  const state = { hashtagIds: { '1010wien': '1234' },
    hashtagPerformance: { ...Object.fromEntries(FIXED_VIENNA_TAGS.map(tag => [tag, {lastRunAt:new Date(prior).toISOString()}])),
      '1010wien': { runs: 32, lastRunAt: new Date(prior).toISOString() } },
    sourceFailures: { hashtags: { '1020wien': { code: '100', count: 1, lastFailedAt: new Date(prior).toISOString(),
      cooldownUntil: new Date(+now + 72 * hour).toISOString() } } } };
  fs.writeFileSync(file('state'), JSON.stringify(state));
  const scope = config.graphVersion + ':123';
  const sources = Object.fromEntries([...FIXED_VIENNA_TAGS, '1010wien'].map(tag =>
    ['hashtag:' + tag, tagSnapshot(prior, tag === '1010wien')]));
  fs.writeFileSync(file('peer'), JSON.stringify({ scope, sources }));
  const queries = [];
  const quota = mockTagQuota(() => now, async url => {
    const { pathname, searchParams } = new URL(url);
    const q = searchParams.get('q');
    queries.push(q || searchParams.get('after') || pathname);
    if (q) return Response.json({ data: [{ id: '5678' }] });
    const first = pathname.includes('/1234/') && !searchParams.get('after');
    return Response.json({ data: [], ...(first ? { paging: { next: 'ignored', cursors: { after: 'HEAD' } } } : {}) });
  });
  const result = await runMetaInstagramCollector({ env: {}, now, config, paths, write: true,
    scanStatePath: file('scan'), peerScanStatePath: file('peer'), fetchImpl: quota.fetchImpl });
  const g = result.report.sources.instagramGraph;
  assert.equal(g.plannedHashtags[0], '1010wien');
  assert.match(queries[0], /\/1234\/recent_media$/);
  assert.equal(queries[1], 'OLDER');
  assert(queries.includes('newopeningvienna'));
  assert(!queries.includes('1020wien'));
  assert.equal(g.coverage.find(row => row.source === '#1010wien').resumed, true);
  assert.equal(result.state.hashtagRecovery.reads['1010wien'].partial, false);
  assert.deepEqual(g.viennaHashtags.catchUp, ['1010wien', 'newopeningvienna']);
  assert.deepEqual(g.viennaHashtags.progress.paused, ['1020wien']);
  assert(g.viennaHashtags.progress.complete.includes('newopeningvienna'));
  assert.equal(quota.state.viennaSlots.slots[0].tag, '1010wien');
  assert.equal(quota.state.viennaSlots.slots[1].tag, 'newopeningvienna');
  assert.equal(quota.state.viennaSlots.slots[2], null);
  const saved = JSON.parse(fs.readFileSync(file('state')));
  assert.deepEqual(saved.hashtagRecovery, result.state.hashtagRecovery);
  assert.equal(queries.length, 4);
});

test('simulated quota stop at Vienna midnight keeps partial results pending until headroom returns', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-tag-midnight-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  fs.writeFileSync(file('empty'), '{"accounts":[]}');
  const paths = { watchlistPath: file('empty'), registryPath: file('empty'), publishedPath: file('empty'), candidatePaths: [] };
  const midnight = Date.parse('2026-12-14T23:00:00Z');
  const now = new Date(midnight - 1000);
  let time = now;
  const config = { ...buildConfig(rotationConfig, now), instagramAccessToken: 'FAKE', instagramUserId: '123',
    statePath: file('state'), reportPath: file('report'), graphEvidencePath: file('evidence'), outputPath: file('output'),
    mediaOcrEnabled: false, mediaLlmEnabled: false, maxGraphRequests: 8, maxPagesPerSource: 3 };
  const clock = () => time;
  let tag;
  const quota = mockTagQuota(clock, async url => {
    const q = new URL(url).searchParams.get('q');
    if (q) {
      tag = q;
      return Response.json({ data: [{ id: '1234' }] });
    }
    time = new Date(midnight + 3000);
    return Response.json({ data: [], paging: { next: 'ignored', cursors: { after: 'MORE' } } },
      { headers: { 'x-app-usage': '{"call_count":95}' } });
  });
  const run = stamp => runMetaInstagramCollector({ env: {}, now: stamp, config, paths, write: true, profileNow: clock,
    scanStatePath: file('scan'), peerScanStatePath: file('peer'), fetchImpl: quota.fetchImpl });
  const first = await run(now);
  const graph = first.report.sources.instagramGraph;
  assert.equal(first.shouldFail, false);
  assert.equal(graph.budgetDeferred, true);
  assert.equal(graph.sharedQuota.stopped, true);
  assert.equal(graph.sharedQuota.requests, 2);
  assert.equal(graph.viennaHashtags.progress.day, '2026-12-15');
  assert.deepEqual(graph.viennaHashtags.progress.today.partial, [tag]);
  assert.equal(graph.viennaHashtags.progress.missing.length, 8);
  assert.equal(first.state.hashtagRecovery.reads[tag].at, +time);
  assert.equal(first.state.hashtagPerformance[tag].lastRunAt, time.toISOString());
  time = new Date(+time + 5 * 60000);
  const held = await run(time);
  assert.equal(quota.fetchImpl.quotaStats.requests, 2);
  assert.equal(held.report.sources.instagramGraph.plannedHashtags.includes(tag), false);
  assert.deepEqual(held.report.sources.instagramGraph.viennaHashtags.progress.partial, [tag]);
  assert.deepEqual(held.report.sources.instagramGraph.viennaHashtags.freshReads, []);
});

test('Combined catches up its configured food subset only, refuses after 36 h and uses the same slot store', async () => {
  const now = new Date(rotationStart + 46 * hour);
  const searches = [];
  const quota = mockTagQuota(() => now, async url => {
    const q = new URL(url).searchParams.get('q');
    if (q) searches.push(q);
    return Response.json({ data: q ? [{ id: '5678' }] : [] });
  });
  const options = { now, write: false, env: { INSTAGRAM_ACCESS_TOKEN: 'FAKE', INSTAGRAM_USER_ID: '123',
    META_INSTAGRAM_FOOD_SOURCES_ONLY: '1', WIEN_COMBINED_GRAPH_HASHTAGS: 'viennaeats,viennarestaurants' },
    metaState: {}, fetchImpl: quota.fetchImpl };
  const first = await runWienDealsCombined(options);
  assert.deepEqual(first.report.hashtags, ['viennaeats']);
  assert.deepEqual(searches, ['viennaeats']);
  assert.equal(quota.state.viennaSlots.slots[4].tag, 'viennaeats');
  const later = await runWienDealsCombined({ ...options, env: { ...options.env, WIEN_COMBINED_GRAPH_HASHTAGS: 'viennaeats' },
    now: new Date(rotationStart + 60 * hour) });
  assert.equal(later.report.hashtags.length, 0);
  assert.equal(searches.length, 1);
});

const deployedMain = 'viennafood,wienessen,viennaeats,viennarestaurants,wienfood,wienisst,wienfoodie,wienkaffee,wiengastro,wienergastro,essenwien,wienstreetfood,gratiswien,gratisinwien,wiengratis,neueröffnungwien,wienangebot,wien';
const deployedCombined = 'wienfood,viennafood,wienisst,viennarestaurants,wienkaffee,wienfoodie,wienergastro,essenwien,viennaeats';
const rotationConfig = {
  META_INSTAGRAM_FOOD_SOURCES_ONLY: '1', META_INSTAGRAM_MAX_COVERAGE: '1',
  META_INSTAGRAM_MAX_HASHTAGS_PER_RUN: '8', META_INSTAGRAM_HASHTAGS: deployedMain,
};

test('the full production list enables rotation, restricted lists and Combined stay restricted', () => {
  const full = env => buildConfig(env, new Date(rotationStart)).hashtags;
  assert.deepEqual(FIXED_VIENNA_TAGS, ['wien','viennafood','wiengastro','wienfood','wienessen','wienisst']);
  assert.deepEqual(full(rotationConfig), [...FIXED_VIENNA_TAGS, '1010wien', 'newopeningvienna', '1020wien']);
  assert.deepEqual(full({ ...rotationConfig, META_INSTAGRAM_HASHTAGS: '' }), full(rotationConfig));
  assert.deepEqual(full({ ...rotationConfig, META_INSTAGRAM_HASHTAGS: '#wienessen,unknown' }), ['wienessen']);
  assert.deepEqual(full({ ...rotationConfig, META_INSTAGRAM_HASHTAGS: 'freevienna' }), []);
  assert.deepEqual(full({ ...rotationConfig, META_INSTAGRAM_HASHTAGS: '#1010WIEN, #wien, #1230Wien' }), ['wien', '1010wien']);
  assert.deepEqual(full({ ...rotationConfig, META_INSTAGRAM_HASHTAGS: 'sommerinwien' }), []);
  assert.deepEqual(full({ ...rotationConfig, META_INSTAGRAM_MAX_COVERAGE: '0' }).sort(), [...FIXED_VIENNA_TAGS].sort());
  assert.deepEqual(full({ META_INSTAGRAM_HASHTAGS: 'unknown,gratiswien,wienfood,wienaktion' }), ['wienfood']);
  assert.deepEqual(foodGraphHashtags('1010wien,gratisessenwien', COMBINED_FOOD_HASHTAGS), COMBINED_FOOD_HASHTAGS);
  assert.deepEqual(rotatingHashtags(rotationStart - 1), []);
  assert.deepEqual(rotatingHashtags(rotationStart + 21 * hour), []);
  assert.deepEqual(rotatingHashtags(new Date(NaN)), []);
});

const cutover = Date.parse('2026-12-31T20:00:00Z');
const dayMs = 24 * hour;
const dailyFood = DAILY_VIENNA_TAGS.filter(isDedicatedFoodHashtag);
const allReleased = Date.parse('2027-01-09T10:00:00Z');

test('both deployed variables switch to the daily plan and custom subsets never widen', () => {
  assert.equal(DAILY_VIENNA_START, cutover);
  assert.equal(VIENNA_TAG_COUNT, 30);
  assert.equal(new Set(DAILY_VIENNA_TAGS).size, 30);
  assert.equal(dailyFood.length, 28);
  assert.deepEqual(DAILY_VIENNA_TAGS.filter(tag => !isDedicatedFoodHashtag(tag)), ['wien', 'gratisinwien']);
  assert(DAILY_FOOD_TAGS.every(tag => dailyFood.includes(tag)));
  assert.deepEqual(FOOD_GRAPH_HASHTAGS, deployedMain.split(','));
  assert.deepEqual(COMBINED_FOOD_HASHTAGS, deployedCombined.split(','));
  assert.deepEqual(rotatingHashtags(cutover - dayMs), ['1010wien', 'newopeningvienna', '1020wien']);
  assert.deepEqual([viennaCatalog(cutover - 1).length, viennaCycleDays(cutover - 1)], [54,16]);
  assert.deepEqual([viennaCatalog(cutover).length, viennaCycleDays(cutover)], [30,1]);
  assert.deepEqual(viennaCatalog(cutover), DAILY_VIENNA_TAGS);
  const tags = (stamp, list = deployedMain) => buildConfig({ ...rotationConfig, META_INSTAGRAM_HASHTAGS: list }, new Date(stamp)).hashtags;
  assert.deepEqual(tags(cutover), FIXED_VIENNA_TAGS);
  assert.deepEqual(tags(cutover + 14 * hour), [...FIXED_VIENNA_TAGS, 'viennaeats', 'gratisinwien']);
  assert.deepEqual(tags(cutover + 38 * hour).slice(-3), ['essenwien', 'pizzawien', 'dönerwien']);
  assert.deepEqual(tags(allReleased), DAILY_VIENNA_TAGS);
  assert.deepEqual(tags(allReleased, ''), DAILY_VIENNA_TAGS);
  assert.deepEqual(tags(allReleased, DAILY_VIENNA_TAGS.join(',')), DAILY_VIENNA_TAGS);
  assert.deepEqual(tags(allReleased, 'wienkaffee,1010wien'), []);
  assert.deepEqual(tags(allReleased, '#WienKaffee,#viennafoodguide'), ['viennafoodguide']);
  assert.deepEqual(tags(cutover, '#viennafoodguide'), []);
  assert.deepEqual(buildConfig({ ...rotationConfig, META_INSTAGRAM_MAX_COVERAGE: '0',
    META_INSTAGRAM_HASHTAGS: 'viennafoodguide' }, new Date(allReleased)).hashtags, ['viennafoodguide']);
  for (const [max, expected] of [[undefined,8],['20',8],['4',4]]) {
    assert.equal(buildConfig({ ...rotationConfig, META_INSTAGRAM_MAX_HASHTAGS_PER_RUN: max }, new Date(allReleased)).maxHashtagsPerRun, expected);
  }
  for (const [index, count] of [8,11,14,17,20,23,26,29,30].entries()) {
    const at = cutover + index * dayMs + 14 * hour;
    const before = fixedViennaTags(at - 1);
    const after = fixedViennaTags(at);
    assert.equal(after.length, count);
    assert(before.every(tag => after.includes(tag)));
    const attempt = () => assert.fail('transport must never run');
    for (const tag of after.filter(name => !before.includes(name))) {
      assert.equal(hashtagFetch(attempt, tag, () => at - 1, false), null);
      assert.equal(hashtagFetch(attempt, tag, () => at, false), attempt);
      assert.equal(hashtagFetch(attempt, tag, () => at, true), null);
      assert.equal(viennaWindow(tag, at), null);
    }
  }
});

test('legacy retries stop at cutover and daily state excludes removed, cached and pending sources', () => {
  const sources = { 'hashtag:1010wien': tagSnapshot(cutover - 3 * hour, true),
    'hashtag:wienfood': tagSnapshot(cutover - hour),
    'hashtag:wienessen': { ...tagSnapshot(cutover - hour), report: { pages: 0, cacheHit: true } } };
  const progress = (at, previous) => hashtagProgress({ now: new Date(at), scope: 'test',
    scanStore: { get: key => sources[key] || {} }, previous });
  const first = progress(cutover - 1);
  assert(first.summary.partial.includes('1010wien'));
  assert(first.catchUp.includes('newopeningvienna'));
  const next = progress(cutover, first.state);
  assert.deepEqual(next.catchUp, []);
  assert.deepEqual(next.summary.waitingForRotation, []);
  assert.deepEqual(next.summary.complete, ['wienfood']);
  assert(next.summary.missing.includes('wienessen'));
  assert.equal(next.summary.notDue.length, 24);
  assert(!next.state.reads['1010wien']);
  assert(!next.retry.has('pizzawien'));
  assert(progress(cutover + 3 * hour, next.state).retry.get('wienfood').daily);
  assert(progress(allReleased).retry.get('restaurantwien').daily);
  assert.deepEqual(progress(allReleased).summary.notDue, []);
});

test('last-second retries, a 65 minute job and all eight concurrent old opening combinations fit 30/7', () => {
  // Days 9 and 17 compete for the same three slots. At cutover each of
  // those slots may still belong to either name, never to both.
  const dayTags = d => rotatingHashtags(rotationStart + d % 16 * dayMs);
  const expires = d => rotationStart + d * dayMs + (36 + 168) * hour + 65 * 60000 - 1;
  for (let mask = 0; mask < 8; mask++) {
    const old = [];
    for (let d = 10; d < 17; d++) for (const tag of dayTags(d)) old.push([tag,expires(d)]);
    for (let i = 0; i < 3; i++) {
      const d = mask & (1 << i) ? 17 : 9;
      old.push([dayTags(d)[i],expires(d)]);
    }
    for (let h = 0; h <= 24 * 16; h++) {
      const at = cutover + h * hour;
      const used = old.filter(([, end]) => end >= at).map(([name]) => name);
      assert.deepEqual(rotatingHashtags(at), []);
      const fixed = fixedViennaTags(at);
      assert(new Set([...fixed, ...used]).size <= 30, new Date(at).toISOString());
      if (at >= allReleased) assert.deepEqual(fixed, DAILY_VIENNA_TAGS);
    }
  }
});

test('cached-ID admission blocks stale old jobs and honors malformed, missing and occupied slots in both lanes', async () => {
  let now = cutover - 1;
  const sent = [];
  const previous = reserveViennaSlot(undefined, 'meidling', cutover - 8 * dayMs + 36 * hour - 1);
  const ledger = reserveViennaSlot(previous, 'hietzing', cutover - 8 * dayMs + 36 * hour - 1);
  const quota = mockTagQuota(() => now, async url => { sent.push(url); return Response.json({data: []}); }, {ledger});
  const old = hashtagFetch(quota.fetchImpl, '1010wien', () => now, true);
  now = cutover;
  const page = 'https://graph.facebook.com/456/recent_media';
  await assert.rejects(old(page), {code: 'HASHTAG_SLOT'});
  assert.equal(hashtagFetch(quota.fetchImpl, '1030wien', () => now, false), null);
  now = cutover + 14 * hour - 1;
  assert.equal(hashtagFetch(quota.fetchImpl, 'viennaeats', () => now, false), null);
  assert.equal(admitDailyViennaTag(undefined, 'viennaeats', now), false);
  now++;
  assert(admitDailyViennaTag(undefined, 'viennaeats', now));
  await hashtagFetch(quota.fetchImpl, 'viennaeats', () => now, false)(page);
  assert.deepEqual(sent, [page]);
  assert.deepEqual(quota.state.viennaSlots, ledger);
  const corrupt = structuredClone(ledger);
  corrupt.slots[4].tag = 'meidling';
  assert.equal(admitDailyViennaTag(corrupt, 'viennaeats', now), false);
  assert.equal(admitDailyViennaTag({version: 1, slots: []}, 'viennaeats', now), false);
  assert.equal(admitDailyViennaTag(ledger, '1030wien', now), false);
  const oldOpening = structuredClone(ledger);
  oldOpening.slots[3] = {tag: '1030wien', until: cutover + 206 * hour};
  assert.equal(admitDailyViennaTag(oldOpening, 'restaurantwien', allReleased - 1), false);
  assert.equal(admitDailyViennaTag(oldOpening, 'restaurantwien', allReleased), oldOpening);
});

test('a combined lookup counts even if its window closes before page one', async () => {
  const now = new Date('2026-12-17T16:59:59Z');
  const tag = 'viennarestaurants';
  assert(rotatingHashtags(now).includes(tag));
  let time = +now;
  const searches = [], media = [];
  const {fetchImpl} = mockTagQuota(() => time, async url => {
    const {searchParams, pathname} = new URL(url);
    const name = searchParams.get('q');
    if (!name) {
      media.push(pathname);
      return Response.json({data: []});
    }
    searches.push(name);
    if (name === tag) time += 2200;
    return Response.json({data: [{id: String(10000 + searches.length)}]});
  });
  const sources = Object.fromEntries(fixedViennaTags(now).map(name =>
    ['hashtag:' + name, tagSnapshot(+now - 4 * hour)]));
  const {report} = await runWienDealsCombined({
    now, clock: () => new Date(time), write: false, metaState: {}, fetchImpl,
    env: {INSTAGRAM_ACCESS_TOKEN: 'TEST', INSTAGRAM_USER_ID: '987', META_INSTAGRAM_FOOD_SOURCES_ONLY: '1', META_INSTAGRAM_MAX_HASHTAGS_PER_RUN: '2'},
    scanState: {version: 1, scope: 'v26.0:987', sources},
  });
  assert.equal(searches[0], tag);
  assert(!media.some(url => url.includes('/10001/')));
  assert(report.pausedHashtags.includes(tag));
  assert.equal(new Set(searches).size, 2);
});

test('both collectors put first daily reads ahead of repeats and preserve the eight-tag cap', async () => {
  const at = Date.parse('2027-01-15T06:00:00Z');
  const sources = {};
  const scanStore = { get: key => sources[key] || {} };
  const main = stamp => {
    const now = new Date(stamp);
    const config = buildConfig(rotationConfig, now);
    config.tagProgress = hashtagProgress({ now, scope: 'test', scanStore });
    return selectCoverageHashtags(config.hashtags, config, {}, now);
  };
  const fresh = [];
  for (let i = 0; i < 4; i++) {
    const stamp = at + i * 3 * hour;
    const batch = main(stamp);
    assert(batch.length <= 8);
    assert(batch.filter(tag => !isDedicatedFoodHashtag(tag)).length <= 2);
    fresh.push(...batch);
    batch.forEach((tag, index) => { sources['hashtag:' + tag] = tagSnapshot(stamp, i === 0 && index === 0); });
  }
  assert.deepEqual(fresh.slice(0,30).sort(), [...DAILY_VIENNA_TAGS].sort());

  for (const key of Object.keys(sources)) delete sources[key];
  const hits = [];
  const combined = async (stamp, list = deployedCombined) => {
    const result = await runWienDealsCombined({
      now: new Date(stamp), write: false, env: { INSTAGRAM_ACCESS_TOKEN: 'FAKE', INSTAGRAM_USER_ID: '123',
        META_INSTAGRAM_FOOD_SOURCES_ONLY: '1', WIEN_COMBINED_GRAPH_HASHTAGS: list }, metaState: {},
      scanState: { version: 1, scope: 'v26.0:123', sources },
      fetchImpl: async url => {
        const tag = new URL(url).searchParams.get('q');
        if (tag) hits.push(tag);
        return Response.json({ data: tag ? [{ id: '456' }] : [] });
      },
    });
    assert(result.report.hashtags.length <= 8);
    return result.report.hashtags;
  };
  for (let i = 0; i < 4; i++) {
    const stamp = at + i * 3 * hour;
    const batch = await combined(stamp);
    batch.forEach(tag => { sources['hashtag:' + tag] = tagSnapshot(stamp); });
  }
  assert.deepEqual(hits.slice(0,28).sort(), [...dailyFood].sort());
  assert(hits.every(tag => dailyFood.includes(tag)));
  assert.deepEqual(await combined(at + dayMs, 'wien,gratisinwien,wienkaffee'), []);
  assert.deepEqual(await combined(at + dayMs, 'wien,gratisinwien,wienkaffee,viennafoodguide'), ['viennafoodguide']);
  // A full fresh scan by Combined leaves only the two general names for
  // main, even when both were low-yield sources in the past.
  const next = new Date(at + dayMs);
  for (const tag of dailyFood) sources['hashtag:' + tag] = tagSnapshot(+next - hour);
  const config = buildConfig(rotationConfig, next);
  config.tagProgress = hashtagProgress({ now: next, scope: 'test', scanStore });
  const slow = {runs: 40, lastRunAt: new Date(+next - 9 * hour).toISOString()};
  const due = selectCoverageHashtags(config.hashtags, config,
    {hashtagPerformance: {wien: slow, gratisinwien: slow}}, next);
  assert.deepEqual(due.sort(), ['gratisinwien', 'wien']);
});

test('alternating collectors cover 30 with one quota and peer receipts and report no invented Slack deliveries', async t => {
  const { collectorState } = await import('../scraper/discovery-collector-state.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-daily-hashtags-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir,name);
  fs.writeFileSync(file('empty'), '{"accounts":[]}');
  const paths = { watchlistPath: file('empty'), registryPath: file('empty'), publishedPath: file('empty'), candidatePaths: [] };
  const searches = [], pages = [];
  let now, state;
  const quota = mockTagQuota(() => now, async url => {
    const { pathname, searchParams } = new URL(url);
    const tag = searchParams.get('q');
    if (tag) {
      searches.push(tag);
      return Response.json({ data: [{ id: String(1000 + DAILY_VIENNA_TAGS.indexOf(tag)) }] });
    }
    assert(pathname.endsWith('/recent_media'));
    pages.push(pathname);
    return Response.json({data: []});
  }, {conflicts: 1});
  const env = { ...rotationConfig, INSTAGRAM_ACCESS_TOKEN: 'TEST', INSTAGRAM_USER_ID: '123',
    WIEN_COMBINED_GRAPH_HASHTAGS: deployedCombined };
  for (let i = 0; i < 5; i++) {
    now = new Date(Date.parse('2027-01-15T06:00:00Z') + i * 40 * 60000);
    if (i % 2 === 0) {
      const config = { ...buildConfig(env, now), statePath: file('state'), reportPath: file('report'),
        graphEvidencePath: file('evidence'), outputPath: file('output'), mediaOcrEnabled: false, mediaLlmEnabled: false };
      const result = await runMetaInstagramCollector({ env: {}, now, config, paths, write: true, hashtagReviewFeedback: [],
        scanStatePath: file('main'), peerScanStatePath: file('combined'), fetchImpl: quota.fetchImpl });
      state = result.state;
      const graph = result.report.sources.instagramGraph;
      assert.equal(graph.hashtagSlack.available, true);
      assert.equal(graph.hashtagSlack.rows.length, 30);
      assert.equal(graph.hashtagSlack.selected.today.delivered, 0);
      assert.equal(graph.viennaHashtags.progress.complete.length, Math.min(30, 8 * (i + 1)));
      assert.deepEqual(graph.viennaHashtags.rotating, []);
      assert.deepEqual(graph.viennaHashtags.catchUp, []);
    } else {
      const result = await runWienDealsCombined({ now, env, write: true, metaState: state, fetchImpl: quota.fetchImpl,
        work: collectorState('wien-combined', null, { now }), mediaCache: {}, mediaCachePath: file('cache'),
        scanStatePath: file('combined'), peerScanStatePath: file('main'),
        reportPath: file('combined-report'), outputPath: file('combined-output') });
      assert(result.report.hashtags.every(tag => dailyFood.includes(tag)));
    }
    assert.equal(pages.length, Math.min(30, (i + 1) * 8));
  }
  assert.equal(quota.state.concurrent, true);
  assert.deepEqual(searches.sort(), [...DAILY_VIENNA_TAGS].sort());
  assert.equal(new Set(pages).size, 30);
  assert.equal(quota.fetchImpl.quotaStats.requests, 60);
});

test('collector reports use the opening plan for requests and the finish time for recovery', async t => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-tag-verify-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir,name);
  fs.mkdirSync(file('docs'));
  fs.mkdirSync(file('scripts'));
  fs.symlinkSync(fileURLToPath(new URL('../scraper/', import.meta.url)), file('scraper'), 'dir');
  const cli = file('scripts/verify-meta-instagram-report.mjs');
  fs.copyFileSync(new URL('./verify-meta-instagram-report.mjs', import.meta.url), cli);
  fs.writeFileSync(file('empty'), '{"accounts":[]}');
  const paths = { watchlistPath: file('empty'), registryPath: file('empty'), publishedPath: file('empty'), candidatePaths: [] };
  const verify = report => {
    fs.writeFileSync(file('docs/meta-instagram-report.json'), JSON.stringify(report));
    return spawnSync(process.execPath, [cli], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
  };
  for (const delta of [-hour, -1, 0, 14 * hour - 1, 14 * hour, 8 * dayMs, 9 * dayMs]) {
    const now = new Date(cutover + delta);
    const finish = new Date(+now + 1000);
    const config = { ...buildConfig(rotationConfig, now), instagramAccessToken: 'FAKE', instagramUserId: '123',
      statePath: file('state'), reportPath: file('report'), graphEvidencePath: file('evidence'), outputPath: file('output'),
      mediaOcrEnabled: false, mediaLlmEnabled: false };
    const quota = mockTagQuota(() => now, async url =>
      Response.json({ data: new URL(url).searchParams.has('q') ? [{ id: '5678' }] : [] }));
    const { report } = await runMetaInstagramCollector({ env: {}, now, config, paths, write: false, hashtagReviewFeedback: [],
      scanStatePath: file('scan'), peerScanStatePath: file('peer'), fetchImpl: quota.fetchImpl, profileNow: () => finish });
    const tags = report.sources.instagramGraph.viennaHashtags;
    assert.equal(tags.cycleDays, delta < 0 ? 16 : 1);
    assert.deepEqual(tags.fixed, fixedViennaTags(now));
    assert.equal(tags.catalogSize, viennaCatalog(finish).length);
    assert.equal(tags.progress.asOf, finish.toISOString());
    assert(report.selectedHashtags.length <= 8);
    const check = verify(report);
    assert.equal(check.status, 0, check.stderr);
    tags.cycleDays = tags.cycleDays === 16 ? 1 : 16;
    assert.match(verify(report).stderr, /invalid Instagram rotation selection/);
  }
});

test('each rolling seven days stays within 30 including Combined, reruns, retries and late media fetches', () => {
  const all = new Set(FIXED_VIENNA_TAGS);
  const legacy = [...FOOD_GRAPH_HASHTAGS, '1010wien', 'newopeningvienna'];
  const window = new Map(legacy.map(tag => [tag, rotationStart + 21 * hour + 65 * 60_000]));
  const topics = new Set();
  const areas = new Set();
  const finishDelay = 65 * 60_000;
  // A new distinct tag can only increase the rolling union at its opening.
  // Assume every search is used at both extremes, even with no saved state.
  for (let day = 0; day < 17; day++) {
    const start = rotationStart + day * 24 * hour;
    const end = start + 21 * hour - 1;
    const active = rotatingHashtags(start);
    assert.deepEqual(rotatingHashtags(end), active);
    assert.deepEqual(rotatingHashtags(end + 1), []);
    assert.deepEqual(rotatingHashtags(start + 24 * hour - 1), []);
    assert.equal(active.length, 3);
    assert.equal(new Set(active).size, active.length);
    if (day < 16) assert(active.every(tag => !all.has(tag)));
    else assert.deepEqual(active, rotatingHashtags(start - 16 * 24 * hour));
    for (const [tag, last] of window) if (start - last > 168 * hour) window.delete(tag);
    for (const tag of active) {
      window.set(tag, end + finishDelay);
      all.add(tag);
      const hits = captionHashtags('#' + tag);
      hits.topics.forEach(t => topics.add(t));
      hits.districts.forEach(n => areas.add(n));
    }
    const combined = activeViennaTags(COMBINED_FOOD_HASHTAGS, start);
    const fixed = fixedViennaTags(start + 14 * hour);
    fixed.forEach(tag => all.add(tag));
    const union = new Set([...combined, ...fixed, ...window.keys()]);
    assert(union.size <= 30, day + ' would search ' + union.size);
    if (day === 7) {
      assert.equal(union.size, 30);
      assert(legacy.every(tag => all.has(tag)));
    }
    if (day === 15) {
      assert.equal(all.size, 54);
      assert(FOOD_GRAPH_HASHTAGS.every(tag => all.has(tag)));
      assert.equal(areas.size, 23);
      assert.deepEqual([...topics].sort(), ['discount', 'free', 'gratis', 'kostenlos', 'offer', 'opening']);
    }
  }
  assert.equal(viennaCatalog(cutover - 1).length, all.size);
});

test('real scheduler gives all 23 districts and 13 topics a turn inside existing food, retry and discovery rules', () => {
  const state = { hashtagPerformance: {} };
  const reached = new Set();
  for (let step = 0; step < 42 * 24; step++) {
    const now = new Date(rotationStart + step * hour);
    const config = buildConfig(rotationConfig, now);
    assert.deepEqual(config.hashtags, [...fixedViennaTags(now), ...rotatingHashtags(now)]);
    const tags = selectCoverageHashtags(config.hashtags, config, state, now);
    assert(tags.length <= 8);
    assert(tags.filter(tag => !isDedicatedFoodHashtag(tag)).length <= 2);
    for (const tag of tags) {
      reached.add(tag);
      const old = state.hashtagPerformance[tag];
      if (old) assert(+now - Date.parse(old.lastRunAt) >= 3 * hour);
      state.hashtagPerformance[tag] = { runs: (old?.runs || 0) + 1, recentFetched: 5,
        recentNewAccepted: isDedicatedFoodHashtag(tag) ? 5 : 0, lastRunAt: now.toISOString() };
    }
  }
  assert.deepEqual([...reached].sort(), [...new Set([...viennaCatalog(cutover - 1), ...DAILY_VIENNA_TAGS])].sort());
});

test('local hashtag matching handles exact German spellings, all postcodes and unique fresh captions only', () => {
  for (let i = 1; i <= 23; i++) {
    const postal = 1000 + i * 10;
    assert.deepEqual(captionHashtags('#' + postal + 'Wien #Wien' + postal).districts, [i]);
  }
  assert.deepEqual(captionHashtags('#Neueröffnung #Rabatte #Angebote #FREE #Kostenlos #Gratis #gratis').topics,
    ['opening', 'discount', 'offer', 'free', 'kostenlos', 'gratis']);
  assert.deepEqual(captionHashtags('#Landstraße #RudolfsheimFuenfhaus #Wa\u0308hring #Doebling').districts, [3,15,18,19]);
  assert.deepEqual(captionHashtags('sale#free #freezer #glutenfree #free_shipping #1010wiener #rabattcode'),
    { districts: [], topics: [] });
  assert.deepEqual(captionHashtags('#GratisDöner #gratiskaffee #GRATISFRÜHSTÜCK #GratisWaffel #freepunsch #freemeal #lunchdeal #1plus1').topics,
    ['gratis', 'free', 'offer', 'discount']);
  assert.deepEqual(captionHashtags('#freedomtravel #freezeyourbeans #newopeninghours #gutscheinidee #freecoffeehouse').topics, []);
  assert.deepEqual(captionHashtags('https://x.at/#1010wien www.x.at/?q=#free ##rabatt ##wien1 #gratis.pro #gratis-abo /#gratis'),
    { districts: [], topics: [] });
  const row = (id, caption) => ({ context: { sourceName: '@merchant' }, item: { id, caption } });
  const one = row('a', 'Pizza #gratis #gratis #1010Wien');
  const unrelated = row('b', 'Software #Free');
  const cached = row('c', 'Pizza #wien #kostenlos');
  const stats = scanViennaHashtags([one, structuredClone(one), unrelated, cached],
    new Map([['@merchant', new Map([['a', null], ['b', null]])]]));
  assert.deepEqual(stats, { posts: 2, matched: 2, districts: { 1: 1 }, topics: { gratis: 1, free: 1 } });
  assert.equal(one.context.mediaPriorityBoost, 15);
  assert.equal(unrelated.context.mediaPriorityBoost, undefined);
  assert.equal(cached.context.mediaPriorityBoost, undefined);
});

test('collector searches new tags, respects holds, cached IDs and cutoffs and never derives city proof from a district', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-tag-rotation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name + '.json');
  fs.writeFileSync(file('empty'), JSON.stringify({ accounts: [] }));
  const paths = { watchlistPath: file('empty'), registryPath: file('empty'), publishedPath: file('empty'), candidatePaths: [] };
  const now = new Date(rotationStart + hour);
  const config = {
    ...buildConfig(rotationConfig, now), instagramAccessToken: 'FAKE', instagramUserId: '123',
    hashtags: ['1010wien','newopeningvienna'], statePath: file('state'), reportPath: file('report'), graphEvidencePath: file('evidence'),
    outputPath: file('output'), mediaOcrEnabled: false, mediaLlmEnabled: false, maxGraphRequests: 8,
  };
  const simulate = async ({ state = {}, clock = now, stop = false } = {}) => {
    fs.writeFileSync(file('state'), JSON.stringify(state));
    const calls = [];
    const result = await runMetaInstagramCollector({ env: {}, now, config, paths, write: false, profileNow: () => clock,
      scanState: { version: 1, sources: {} }, peerScanStatePath: file('peer'), fetchImpl: async url => {
        const { pathname, searchParams } = new URL(url);
        const tag = searchParams.get('q');
        calls.push(tag || pathname);
        if (tag) return Response.json({ data: [{ id: tag === '1010wien' ? '1234' : '5678' }] },
          stop ? { headers: { 'x-app-usage': '{"call_count":95}' } } : undefined);
        assert(pathname.endsWith('/recent_media'));
        const post = { id: '17956370598344176', media_type: 'IMAGE', timestamp: now.toISOString(),
          permalink: 'https://www.instagram.com/p/DgATgxgNNlu/', caption: 'Heute 1+1 gratis auf alle Pizzen #gratis #1010wien' };
        return Response.json({ data: pathname.includes('/1234/') ? [post] : [] });
      } });
    return { calls, ...result, graph: result.report.sources.instagramGraph };
  };
  const first = await simulate();
  assert.equal(first.shouldFail, false);
  assert.equal(first.calls.length, 4);
  assert.deepEqual(first.graph.viennaHashtags.freshReads.sort(), ['1010wien', 'newopeningvienna']);
  assert.equal(first.graph.viennaHashtags.captions.districts[1], 1);
  assert.equal(first.graph.accepted, 0);
  assert.equal(first.report.totalDeals, 0);
  const state = { hashtagIds: { '1010wien': '1234' },
    sourceFailures: { hashtags: { newopeningvienna: { code: '100', count: 1, lastFailedAt: now.toISOString(),
      cooldownUntil: new Date(+now + 72 * hour).toISOString() } } } };
  const cached = await simulate({ state });
  assert.equal(cached.calls.length, 1);
  assert.match(cached.calls[0], /\/1234\/recent_media$/);
  assert.deepEqual(cached.graph.viennaHashtags.freshReads, ['1010wien']);
  const expired = await simulate({ state, clock: new Date(rotationStart + 21 * hour) });
  assert.equal(expired.calls.length, 0);
  assert.deepEqual(expired.graph.viennaHashtags.freshReads, []);
  const held = await simulate({ stop: true });
  assert.equal(held.calls.length, 1);
  assert.deepEqual(held.graph.viennaHashtags.freshReads, []);
  assert.equal(held.graph.requestBudget.stopped, true);
  config.hashtags = rotatingHashtags(now);
  const resume = await simulate({ state: { hashtagPerformance: Object.fromEntries(first.graph.viennaHashtags.freshReads
    .map(tag => [tag, {lastRunAt: now.toISOString()}])) } });
  assert.deepEqual(resume.graph.viennaHashtags.freshReads, ['1020wien']);
  assert.equal(resume.graph.viennaHashtags.cycleDays, 16);
  config.hashtags = ['#FREEVIENNA', ' freevienna ', 'unknown', '1190wien'];
  const outside = await simulate();
  assert.equal(outside.calls.length, 0);
  assert.deepEqual(outside.graph.plannedHashtags, []);
});

test('both deployment variables retain their legacy lists and food-only constraints', () => {
  const previousUnion = new Set('gratiswien gratisinwien wiengastro wienessen wienkaffee wienaktion wienrabatt wiengutschein neueröffnungwien wienangebote wienangebot wiengratis viennadeals wienerdeals happyhourvienna wien vienna viennafood wienevents wientipps wienfamilie sommerinwien wienergastro essenwien viennaeats viennaevents viennarestaurants wienfood wienisst wienfoodie wienstreetfood'.split(' '));
  assert.equal(previousUnion.size, 31);
  assert.equal(FOOD_GRAPH_HASHTAGS.length, 18);
  assert.equal(new Set([...FOOD_GRAPH_HASHTAGS, ...COMBINED_FOOD_HASHTAGS]).size, 18);
  assert(FOOD_GRAPH_HASHTAGS.every(tag => previousUnion.has(tag)));
  assert(COMBINED_FOOD_HASHTAGS.every(isDedicatedFoodHashtag));
  assert(!FOOD_GRAPH_HASHTAGS.some(tag => /sommer|winter|weihnacht|events|familie|happyhour/.test(tag)));
  const config = buildConfig({ META_INSTAGRAM_FOOD_SOURCES_ONLY: '1', META_INSTAGRAM_HASHTAGS: 'sommerinwien,wienevents,wienessen,viernamystery' }, now);
  assert.deepEqual(config.hashtags, ['wienessen']);
  assert.deepEqual(foodGraphHashtags('sommerinwien'), [...FOOD_GRAPH_HASHTAGS]);
});

test('Combined and main share the transition and daily terms through Vienna DST', async () => {
  const started = Date.parse('2026-12-14T20:00:00Z');
  const hour = 3600000;
  const calls = new Set();
  for (const day of [...Array.from({ length: 42 }, (_, index) => index),103,104,105,314,315,316]) {
    const now = new Date(started + day * 24 * hour + (day < 16 ? 1 : 15) * hour);
    const sent = [];
    const result = await runWienDealsCombined({
      now, write: false, env: { INSTAGRAM_ACCESS_TOKEN: 'FAKE', INSTAGRAM_USER_ID: '123',
        META_INSTAGRAM_FOOD_SOURCES_ONLY: '1', WIEN_COMBINED_GRAPH_HASHTAGS: deployedCombined },
      scanState: { version: 1, sources: {} }, metaState: {},
      fetchImpl: async url => {
        const u = new URL(url);
        if (u.pathname.endsWith('/ig_hashtag_search')) {
          const tag = u.searchParams.get('q');
          calls.add(tag);
          sent.push(tag);
          return Response.json({ data: [{ id: '456' }] });
        }
        assert(u.pathname.endsWith('/recent_media'));
        return Response.json({ data: [] });
      },
    });
    const main = buildConfig(rotationConfig, now).hashtags;
    const combined = day < 17 ? COMBINED_FOOD_HASHTAGS : dailyFood;
    const expected = combined.filter(tag => main.includes(tag));
    assert.equal(sent.length, Math.min(8, expected.length));
    assert(sent.every(tag => expected.includes(tag)));
    assert.deepEqual(result.report.hashtags, sent);
    assert.deepEqual(result.report.pausedHashtags.sort(), combined.filter(tag => !sent.includes(tag)).sort());
    assert.equal(result.report.requestBudget.requests, 2 * sent.length);
    assert(sent.length >= 3 && sent.length <= 8);
  }
  assert(COMBINED_FOOD_HASHTAGS.every(tag => calls.has(tag)));
});

test('Combined waits for inactive, held or closing sources without widening a subset or erasing valid deals', async () => {
  const now = new Date(rotationStart + hour);
  const prior = { id: 'held', originSource: 'Wien Deals Combined Graph', viennaVerified: true,
    sourcePublishedAt: now.toISOString(), expires: new Date(+now + 10 * hour).toISOString(),
    url: 'https://www.instagram.com/p/StillGood123/', title: '1+1 Pizza', description: '1+1 Pizza Wien',
    evidence: { sourceName: '#wienkaffee', mediaId: '4343' } };
  const expired = { ...prior, id:'expired', url: 'https://www.instagram.com/p/OldOffer123/',
    expires: new Date(+now - hour).toISOString(), evidence: { ...prior.evidence, mediaId: '4656' } };
  async function check(list, options = {}) {
    const sent = [];
    const {report, payload} = await runWienDealsCombined({
      now, write: false, env: { INSTAGRAM_ACCESS_TOKEN: 'FAKE', INSTAGRAM_USER_ID: '123',
        META_INSTAGRAM_FOOD_SOURCES_ONLY: '1', WIEN_COMBINED_GRAPH_HASHTAGS: list },
      scanState: { version: 1, sources: {} }, metaState: {}, previousPayload: { deals:[prior,expired] },
      fetchImpl: async url => {
        const u = new URL(url);
        sent.push(u.searchParams.get('q') || u.pathname);
        return Response.json({ data: u.pathname.endsWith('/ig_hashtag_search') ? [{ id: '1234' }] : [] });
      }, ...options,
    });
    return {sent, report, payload};
  }
  const fresh = { ...prior, sourcePublishedAt: new Date(cutover - hour).toISOString(),
    expires: new Date(cutover + hour).toISOString() };
  const retired = await check(deployedCombined, { now: new Date(cutover), previousPayload: { deals: [fresh, expired] } });
  assert(!retired.sent.includes('wienkaffee'));
  assert.deepEqual(retired.payload.deals, [fresh]);
  const paused = await check('wienkaffee');
  assert.equal(paused.report.status, 'deferred');
  assert.equal(paused.report.budgetDeferred, false);
  assert.equal(paused.report.windowDeferred, true);
  assert.equal(paused.report.retainedPreviousDeals, 1);
  assert.deepEqual(paused.sent, []);
  const partial = await check('wienkaffee,wienfood');
  assert.deepEqual(partial.report.hashtags, ['wienfood']);
  assert.deepEqual(partial.payload.deals, [prior]);
  const held = await check('viennafood', { metaState:{ sourceFailures:{ hashtags:{
    viennafood: { cooldownUntil: new Date(+now + hour).toISOString() },
  } } } });
  assert.deepEqual(held.sent, []);
  const legacyHold = await check('viennafood', { metaState:{ sourceFailures:{ hashtags:{
    viennafood: { code:'110', lastAt: new Date(+now - 50 * hour).toISOString(),
      cooldownUntil: new Date(+now - hour).toISOString() },
  } } } });
  assert.deepEqual(legacyHold.sent, []);
  assert.deepEqual((await check('###bad')).sent, []);
  const closing = await check('viennaeats', { now:new Date(rotationStart + 25 * hour),
    clock: () => new Date(rotationStart + 45 * hour) });
  assert.deepEqual(closing.sent, []);
  assert.equal(closing.report.windowDeferred, true);
});

test('Combined filters stale variable overrides before requesting hashtags', async () => {
  const queries = [];
  const result = await runWienDealsCombined({ env: { INSTAGRAM_ACCESS_TOKEN: 'FAKE', INSTAGRAM_USER_ID: '123', META_INSTAGRAM_FOOD_SOURCES_ONLY: '1', WIEN_COMBINED_GRAPH_HASHTAGS: 'sommerinwien,wien,wienfood' },
    now, write: false, scanState: { version: 1, sources: {} }, fetchImpl: async url => {
      const u = new URL(url);
      if (u.pathname.endsWith('/ig_hashtag_search')) { queries.push(u.searchParams.get('q')); return Response.json({ data: [{ id: '456' }] }); }
      return Response.json({ data: [] });
    } });
  assert.deepEqual(result.report.hashtags, ['wienfood']);
  assert.deepEqual(queries, ['wienfood']);
});

test('old high-yield event scores cannot consume reserved food hashtag slots', () => {
  const config = { foodSourcesOnly: true, maxHashtagsPerRun: 8 };
  const state = { hashtagPerformance: Object.fromEntries(['wien', 'gratiswien', 'wiengratis'].map(tag => [tag, { recentFetched: 100, recentNewAccepted: 100 }])) };
  const selected = selectCoverageHashtags([...FOOD_GRAPH_HASHTAGS], config, state, now);
  assert.equal(selected.length, 8);
  assert.equal(selected.filter(isDedicatedFoodHashtag).length, 6);
  assert.equal(selected.filter(tag => !isDedicatedFoodHashtag(tag)).length, 2);
  const active = Object.fromEntries(FOOD_GRAPH_HASHTAGS.filter(isDedicatedFoodHashtag).map(tag => [tag, { lastRunAt: now.toISOString() }]));
  assert(selectCoverageHashtags([...FOOD_GRAPH_HASHTAGS], config, { hashtagPerformance: active }, now).length <= 2);
});

test('wrong food labels and historical acceptance do not resurrect unrelated accounts', () => {
  const bad = ['flugninja.at', 'welovehandmade.at', 'howmuch.live', 'rhea_mat', 'holzhandwerk.wien', 'apotheke.at', 'juwel.wien', 'shop.klanglichtimpark.at', 'market.island_uae'];
  const sources = bad.map(username => ({ username, category: 'essen', foodOfferSamples: ['Gratis Kaffee in Wien'], manualApprovedDeals: 100, verifiedVienna: true }));
  sources.push({ username: 'unknown_software', category: 'essen', origins: ['registry'], foodOfferSamples: ['Gratis Software-Testmonat'] });
  const result = selectInstagramFoodAccounts(sources);
  assert.equal(result.accounts.length, 0);
  assert.equal(result.excluded.length, sources.length);
});

test('real food sources, named products, scouts, groceries and unfamiliar merchants survive', () => {
  const original = [
    { username: 'onlynoodle_', category: 'essen', foodOfferSamples: ['1+1 gratis Biang Biang Noodles'] },
    { username: 'boca.vienna', foodOfferSamples: ['Say hola to our Lunch Deal.'] },
    { username: 'rhulo1020', consumerFoodOfferEvidence: true },
    { username: 'new_unknown', consumerFoodOfferEvidence: true },
    { username: 'dieseeteufel', approvedFoodSource: true },
    { username: 'marin_kaffee' }, { username: 'eylulbaeckerei' },
    { username: 'viennawurstelstand', accountType: 'creator' },
    { username: 'wolt.oesterreich', category: 'delivery' },
    { username: 'lidloesterreich', category: 'supermarkt' },
    { username: 'obscure_venue', origins: ['vienna-directory'], merchants: [{ kind: 'restaurant' }] },
    { username: 'dahabdoener' }, { username: 'steakdoener_wien' }, { username: 'doener1020' },
  ];
  const before = structuredClone(original);
  const result = selectInstagramFoodAccounts(original);
  assert.equal(result.accounts.length, original.length);
  assert.deepEqual(original, before, 'source/history objects are never edited');
  const selected = selectCoverageAccounts(result.accounts, { maxAccountsPerRun: 20, foodAccountShare: 1 }, {}, now);
  assert.equal(selected.length, original.length, 'valid grocery/scout sources can use food slots');
});

test('Doener source identity does not admit a Londoner, software or a human-blocked account', () => {
  const result = selectInstagramFoodAccounts([{username:'londoner'},
    {username:'doener_software'}, {username:'dahabdoener',blockedByModeration:true}]);
  assert.equal(result.accounts.length,0);
});

test('published approved Vienna food sources survive without changing any live record', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'approved-food-source-'));
  try {
    const registryPath = path.join(dir, 'registry.json'), watchlistPath = path.join(dir, 'watchlist.json'), publishedPath = path.join(dir, 'live.json');
    fs.writeFileSync(registryPath, JSON.stringify({ accounts: [{ username: 'dieseeteufel' }, { username: 'unknown_app' }, { username: 'foreign_venue' }] }));
    fs.writeFileSync(watchlistPath, JSON.stringify({ accounts: [] }));
    const published = { deals: [{ ownerUsername: 'dieseeteufel', brand: 'Die Seeteufel', category: 'essen', title: 'Rabatt', city: 'Wien', approvedAt: now.toISOString() },
      { ownerUsername: 'unknown_app', brand: 'Application', category: 'technik', city: 'Wien', approvedAt: now.toISOString() },
      { ownerUsername: 'foreign_venue', brand: 'Another Venue', category: 'essen', city: 'Dubai', approvedAt: now.toISOString() }] };
    fs.writeFileSync(publishedPath, JSON.stringify(published));
    const catalog = loadAccountCatalog(buildConfig({}, now), { registryPath, watchlistPath, publishedPath, candidatePaths: [] });
    assert.deepEqual(selectInstagramFoodAccounts(catalog).accounts.map(a => a.username), ['dieseeteufel']);
    assert.deepEqual(JSON.parse(fs.readFileSync(publishedPath)), published);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a reviewed Wiener merchant shares existing Graph slots without reclassifying its posts', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewed-graph-food-source-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const registryPath = path.join(dir, 'registry.json'), watchlistPath = path.join(dir, 'watchlist.json');
  const scanNow = new Date('2026-11-23T12:00:00Z');
  fs.writeFileSync(watchlistPath, JSON.stringify({ accounts: [
    { username: 'cafe_test_a', category: 'food' }, { username: 'cafe_test_b', category: 'food' },
  ] }));
  const config = {
    ...buildConfig({ META_INSTAGRAM_FOOD_SOURCES_ONLY: '1', META_INSTAGRAM_MAX_COVERAGE: '1',
      INSTAGRAM_ACCESS_TOKEN: 'FAKE', INSTAGRAM_USER_ID: '123' }, scanNow),
    hashtags: [], foodAccountShare: 1, maxAccountsPerRun: 30,
    outputPath: path.join(dir, 'out.json'), reportPath: path.join(dir, 'report.json'),
    statePath: path.join(dir, 'state.json'), graphEvidencePath: path.join(dir, 'evidence.json'),
  };
  const publicId = '17956370598344176';
  async function run({ verifiedVienna = true, dueAt = '2026-11-22T16:00:00Z', denyReviewedSource = false } = {}) {
    fs.writeFileSync(registryPath, JSON.stringify({ accounts: [
      { username: 'tinmowien', accountType: 'merchant', viennaVerified: verifiedVienna,
        topCategories: [{ value: 'essen' }], sampleTitles: ['30 % RABATT'] },
      { username: 'info.at2026', accountType: 'merchant', topCategories: [{ value: 'essen' }] },
    ] }));
    fs.writeFileSync(config.statePath, JSON.stringify({
      accountPerformance: {
        cafe_test_a: { lastRunAt: dueAt }, cafe_test_b: { lastRunAt: dueAt },
        tinmowien: { lastRunAt: '2026-11-21T12:00:00Z' },
      },
      acceptedSeenIds: { [`meta-ig-${publicId}`]: '2026-11-21T17:07:00Z' },
    }));
    const calls = [];
    const result = await runMetaInstagramCollector({ config, now: scanNow, write: false, env: {},
      scanState: { version: 1, sources: {} }, paths: { registryPath, watchlistPath, candidatePaths: [] },
      fetchImpl: async url => {
        const username = new URL(url).searchParams.get('fields')?.match(/business_discovery\.username\(([^)]+)\)/)?.[1];
        assert(['cafe_test_a', 'cafe_test_b', 'tinmowien'].includes(username));
        calls.push(username);
        if (username === 'tinmowien' && denyReviewedSource) {
          return Response.json({ error: { code: 100, message: 'Mocked source refusal' } }, { status: 400 });
        }
        const data = username === 'tinmowien' ? [{ id: publicId, timestamp: '2026-11-21T13:10:34Z',
          permalink: 'https://www.instagram.com/reel/DgATgxgNNlu/', media_type: 'IMAGE',
          caption: 'Zur Neueröffnung 30 % Rabatt auf alle Speisen bis 29. November 2026. Getränke und Premium-Kuchen ausgenommen. TINMO Sushi & Asian Cuisine, Marc-Aurel-Straße 2a, 1010 Wien.' }] : [];
        return Response.json({ business_discovery: { username, media: { data } } });
      },
      enrichGraphMedia: async (entries, _config, _now, options) => {
        for (const entry of entries) assert.equal(options.shouldAnalyzeEntry(entry), false);
        return { entries, cache: {}, report: { aiCalls: 0 } };
      },
    });
    return { calls, report: result.report };
  }
  const baseline = await run({ verifiedVienna: false });
  assert.deepEqual(baseline.calls.sort(), ['cafe_test_a', 'cafe_test_b']);
  const restored = await run();
  assert.equal(restored.calls.length, baseline.calls.length);
  assert(restored.calls.includes('tinmowien'));
  assert.equal(restored.report.sources.instagramGraph.accepted, 1);
  assert.equal(restored.report.sources.instagramGraph.newAccepted, 0);
  assert.equal(restored.report.mediaClassificationBudget.callsThisRun, 0);
  assert.deepEqual((await run({ dueAt: '2026-11-23T11:45:00Z' })).calls, []);
  const refused = await run({ denyReviewedSource: true });
  assert.equal(refused.calls.length, baseline.calls.length);
  assert.equal(refused.calls.filter(username => username === 'tinmowien').length, 1);
});

test('collector excludes irrelevant accounts before any Graph request and retains generic food merchants', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-food-sources-'));
  try {
    const registryPath = path.join(dir, 'registry.json');
    const watchlistPath = path.join(dir, 'watchlist.json');
    const candidatePath = path.join(dir, 'candidates.json');
    fs.writeFileSync(watchlistPath, JSON.stringify({ accounts: [{ username: 'cafe_test', category: 'food' }] }));
    fs.writeFileSync(registryPath, JSON.stringify({ accounts: [{ username: 'flugninja.at', category: 'essen' }, { username: 'random_app', topCategories: [{ value: 'essen' }], sampleTitles: ['Free trial for software'] }] }));
    fs.writeFileSync(candidatePath, JSON.stringify({ deals: [{ ownerUsername: 'new_venue', brand: 'New Venue', title: 'Gratis Kaffee', description: 'Gratis Kaffee in Wien, 1010 Wien.', address: 'Testgasse 1, 1010 Wien', url: 'https://www.instagram.com/p/NewFood/' }] }));
    const config = { ...buildConfig({ META_INSTAGRAM_FOOD_SOURCES_ONLY: '1', META_INSTAGRAM_MAX_COVERAGE: '1', INSTAGRAM_ACCESS_TOKEN: 'FAKE', INSTAGRAM_USER_ID: '123' }, now),
      hashtags: [], foodAccountShare: 1, maxAccountsPerRun: 20, mediaMaxPostsPerRun: 0, mediaLlmMaxCallsPerRun: 0,
      outputPath: path.join(dir, 'out.json'), reportPath: path.join(dir, 'report.json'), statePath: path.join(dir, 'state.json'), graphEvidencePath: path.join(dir, 'evidence.json') };
    const calls = [];
    const result = await runMetaInstagramCollector({ config, env: {}, now, write: false, paths: { watchlistPath, registryPath, candidatePaths: [candidatePath] }, fetchImpl: async url => {
      const username = new URL(url).searchParams.get('fields')?.match(/business_discovery\.username\(([^)]+)\)/)?.[1];
      assert(['cafe_test', 'new_venue'].includes(username), `unexpected source ${username}`);
      calls.push(username);
      return Response.json({ business_discovery: { username, media: { data: [] } } });
    } });
    assert.deepEqual([...calls].sort(), ['cafe_test', 'new_venue']);
    assert.equal(result.report.accountSourceSelection.catalogBeforeFilter, 4);
    assert.equal(result.report.accountSourceSelection.excluded.length, 2);
    assert.equal(result.report.selectedAccounts.filter(a => a.foodFocused).length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
