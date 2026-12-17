import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { selectCoverageAccounts, selectCoverageHashtags, accountCoverageSummary, accountRescanHours } from '../scraper/instagram-source-scheduler.js';
import { buildConfig, loadAccountCatalog, normalizeGraphMediaItem, runMetaInstagramCollector, isGlobalMetaGraphError } from '../scraper/meta-instagram-deals.js';
import { selectDiscoveryAccounts } from '../scraper/vienna-merchant-discovery.js';
import { createSharedQuotaFetch } from '../scraper/instagram-shared-quota.js';

const HOUR = 3600000;
const start = new Date('2026-10-07T08:00:00Z');
const config = { ...buildConfig({}, start), coverageMode: true, discoveryPoolLimit: 5000, maxAccountsPerRun: 180, foodAccountShare: 0.9, maxHashtagsPerRun: 8 };
assert.equal(isGlobalMetaGraphError({ status: 400, code: 100, message: 'Object does not exist or cannot be loaded due to missing permissions' }), false);
assert.equal(isGlobalMetaGraphError({ status: 400, code: 803, message: 'Some of the aliases you requested do not exist' }), false);
assert.equal(isGlobalMetaGraphError({ status: 400, code: 110, message: 'Invalid user id' }), false);
for (const code of [10, 190, 613, 80002]) assert.equal(isGlobalMetaGraphError({ status: 400, code }), true);
const merchants = Array.from({ length: 891 }, (_, index) => ({
  username: `new.cafe${String(index).padStart(4, '0')}`, accountType: 'merchant', category: 'food', priority: 25,
  evidenceKind: 'directory-and-website-link', discoveryEvidenceKind: 'directory-and-website-link', origins: ['vienna-directory'],
  merchants: [{ merchant: `Cafe ${index}`, postcode: String(1010 + index % 23 * 10) }],
}));
const proven = Array.from({ length: 30 }, (_, index) => ({ username: `proven${index}`, accountType: 'merchant', category: 'food', manualApprovedDeals: 10, priority: 104 }));
const scouts = Array.from({ length: 15 }, (_, index) => ({ username: `scout${index}`, accountType: 'creator', category: 'food', scoutApprovedDeals: 2 }));
const other = Array.from({ length: 20 }, (_, index) => ({ username: `other${index}`, accountType: 'merchant', category: 'shopping' }));
const accounts = [...merchants, ...proven, ...scouts, ...other];
const state = { accountPerformance: Object.fromEntries(proven.map((account) => [account.username, { lastRunAt: new Date(+start - 6 * HOUR).toISOString(), runs: 20, recentFetched: 100, recentNewAccepted: 2 }])) };
const first = selectCoverageAccounts(accounts, config, state, start);
assert.equal(first.length, 180);
assert(first.filter((account) => account.selectionLane === 'first-check').length >= 90);
assert(first.some((account) => account.selectionLane === 'proven-food'));
assert(first.some((account) => account.selectionLane === 'food-scout'));
assert(first.slice(0, 3).some((account) => account.selectionLane === 'first-check'));
assert(new Set(first.filter((account) => account.selectionLane === 'first-check').slice(0, 23).map((account) => account.merchants[0].postcode)).size >= 20);
assert.equal(new Set(first.map((account) => account.username)).size, first.length);

// A partial hourly run must still traverse the entire large directory. Only
// actually attempted accounts update the state, not the unspent planned tail.
const visited = new Set();
for (let hour = 0; hour < 48; hour += 1) {
  const now = new Date(+start + hour * HOUR);
  const selected = selectCoverageAccounts(accounts, config, state, now).slice(0, 80);
  for (const account of selected) {
    if (account.origins?.includes('vienna-directory')) visited.add(account.username);
    const previous = state.accountPerformance[account.username] || {};
    state.accountPerformance[account.username] = { ...previous, runs: Number(previous.runs || 0) + 1, lastRunAt: now.toISOString() };
  }
}
assert.equal(visited.size, 891, 'priority incumbents cannot starve directory first checks');
assert.equal(accountCoverageSummary(accounts, state.accountPerformance, new Date(+start + 48 * HOUR)).directoryUnchecked, 0);
assert.equal(accountRescanHours({ ...merchants[0], manualRejectedDeals: 3 }, {}, start), 168);
assert.equal(accountRescanHours(merchants[0], { runs: 8, accepted: 0 }, start), 72);
assert.equal(selectCoverageAccounts([merchants[0]], config, { accountPerformance: { [merchants[0].username]: { lastRunAt: start.toISOString() } } }, start).length, 0);
assert.equal(selectDiscoveryAccounts({ generatedAt: start.toISOString(), accounts: merchants }, start, 5000).length, 891);

// Centre branches only enter the small focus reservation when the current
// directory still links the public merchant profile on the expected host.
const venue = { sourceUrl: 'https://www.openstreetmap.org/node/7', website: 'https://akakiko.at/', observedAt: start.toISOString() };
const branch = { ...merchants[0], username: 'akakiko_official', verifiedVienna: false, merchants: [venue] };
const oldRun = { lastRunAt: new Date(+start - 96 * HOUR).toISOString(), runs: 15 };
const branchHistory = { accountPerformance: { ...Object.fromEntries(proven.map(a => [a.username, oldRun])), [branch.username]: oldRun } };
const pickBranch = profile => selectCoverageAccounts([...accounts, profile], config, branchHistory, start);
const branches = pickBranch(branch);
assert.equal(branches.length, config.maxAccountsPerRun);
assert.equal(branches[3].selectionLane, 'food-branch');
assert.equal(branches[3].username, branch.username);
assert.equal(branches[3].verifiedVienna, false);
assert.equal(branches[3].rescanHours, 72);
assert.equal(new Set(branches.map(a => a.username)).size, branches.length);
for (const invalid of [{ discoveryEvidenceKind: 'directory-tag' },
  { merchants: [{ ...venue, website: 'https://akakiko.at.other.example/' }] },
  { merchants: [{ ...venue, observedAt: '2026-01-01' }] }, { merchants: [{ ...venue, observedAt: '2026-12-01' }] },
  { manualRejectedDeals: 3 }]) {
  assert.ok(!pickBranch({ ...branch, ...invalid }).some(a => a.selectionLane === 'food-branch'));
}
assert.ok(!selectCoverageAccounts([...accounts, branch], config,
  { accountPerformance: { [branch.username]: { ...oldRun, lastRunAt: new Date(+start - HOUR).toISOString() } } }, start)
  .some(a => a.username === branch.username), 'branch discovery cannot shorten the cooldown');

const tagState = { hashtagPerformance: {
  wienkaffee: { recentFetched: 100, recentNewAccepted: 4, lastRunAt: new Date(+start - 4 * HOUR).toISOString() },
  wienrabatt: { recentFetched: 0, runs: 10, lastRunAt: start.toISOString() },
} };
const pool = ['wienkaffee', 'wienrabatt', 'wiengastro', 'wienessen', 'wien', 'vienna', 'gratisinwien', 'wienaktion', 'viennaeats', 'wienangebote'];
const tags = selectCoverageHashtags(pool, config, tagState, start);
assert(tags.includes('wienkaffee'));
assert(!tags.includes('wienrabatt'));
assert(tags.filter((tag) => ['wien', 'vienna'].includes(tag)).length <= 1);
assert(tags.every((tag) => pool.includes(tag)));
const broadLeaders = { hashtagPerformance: Object.fromEntries(['wien', 'vienna'].map((tag) => [tag, {
  recentFetched: 100, recentNewAccepted: 80, lastRunAt: new Date(+start - 4 * HOUR).toISOString(),
}])) };
const broadLimited = selectCoverageHashtags(pool, config, broadLeaders, start);
assert.equal(broadLimited.length, 8, 'skip the second broad leader without losing a food or discovery slot');
assert.equal(broadLimited.filter((tag) => ['wien', 'vienna'].includes(tag)).length, 1);
assert.deepEqual(selectCoverageHashtags(pool, { ...config, maxHashtagsPerRun: 0 }, broadLeaders, start), []);

const foodTagConfig = { ...config, foodSourcesOnly: true, maxHashtagsPerRun: 3 };
const openTag = 'neueröffnungwien';
const venueTags = ['viennafood', 'wienessen', 'wienisst', 'wienfood', 'wienkaffee', 'wiengastro', 'wienangebot', 'gratisinwien', openTag];
const venueTagConfig = { ...foodTagConfig, maxHashtagsPerRun: 8 };
const openingTags = selectCoverageHashtags(venueTags, venueTagConfig, {}, start);
assert.ok(openingTags.includes(openTag) && openingTags.length === 8);
assert.ok(!selectCoverageHashtags(venueTags, venueTagConfig, { hashtagPerformance: { [openTag]: { lastRunAt: start.toISOString() } } }, start).includes(openTag));
assert.ok(!selectCoverageHashtags(venueTags.slice(0, -1), venueTagConfig, {}, start).includes(openTag));
const recentSlowTag = { runs: 152, newAccepted: 1, recentNewAccepted: 0.002, recentFetched: 0.002,
  lastRunAt: new Date(+start - 30 * HOUR).toISOString(), lastNewAcceptedAt: new Date(+start - 40 * 24 * HOUR).toISOString() };
const dueProductive = { runs: 470, newAccepted: 142, recentNewAccepted: 1.727, recentFetched: 81,
  lastRunAt: new Date(+start - 4 * HOUR).toISOString(), lastNewAcceptedAt: new Date(+start - 5 * HOUR).toISOString() };
const discoveryTags = ['viennafood', 'wienessen', 'wienisst', 'wienangebot'];
const tagPerformance = { viennafood: dueProductive, wienessen: dueProductive,
  wienisst: { ...dueProductive, recentNewAccepted: 0.5 }, wienangebot: recentSlowTag };
assert.deepEqual(selectCoverageHashtags(discoveryTags, foodTagConfig, { hashtagPerformance: tagPerformance }, start),
  ['viennafood', 'wienessen', 'wienisst'], 'mature low-yield tags wait longer while proven sources stay due');
const oldestDueTag = { ...recentSlowTag, lastRunAt: new Date(+start - 72 * HOUR).toISOString() };
assert.deepEqual(selectCoverageHashtags(discoveryTags, foodTagConfig,
  { hashtagPerformance: { ...tagPerformance, wienangebot: oldestDueTag } }, start),
  ['viennafood', 'wienessen', 'wienangebot'], 'one eligible oldest due tag gets an exploration slot');
const fewerFoodTags = ['viennafood', 'wienessen', 'wien', 'vienna', 'gratisinwien', 'wienangebot'];
const broadCompetition = { hashtagPerformance: {
  ...Object.fromEntries(fewerFoodTags.map((tag) => [tag, dueProductive])),
  wien: { ...dueProductive, recentNewAccepted: 100 },
  vienna: oldestDueTag,
} };
assert.deepEqual(selectCoverageHashtags(fewerFoodTags, { ...foodTagConfig, maxHashtagsPerRun: 0 }, broadCompetition, start), []);
assert.deepEqual(selectCoverageHashtags(fewerFoodTags, { ...foodTagConfig, maxHashtagsPerRun: 1 }, broadCompetition, start),
  ['vienna'], 'the single food-mode slot goes to the oldest due source');
const reservedWhenFoodIsScarce = selectCoverageHashtags(fewerFoodTags,
  { ...foodTagConfig, maxHashtagsPerRun: 8 }, broadCompetition, start);
assert(reservedWhenFoodIsScarce.includes('vienna'), 'reserve the oldest discovery tag before other tags exhaust the discovery slots');
assert(!reservedWhenFoodIsScarce.includes('wien'), 'the older broad tag shares the existing one-broad ceiling');
assert.equal(reservedWhenFoodIsScarce.length, 4, 'two due food tags and at most two discovery tags');

const makeStore = () => {
  let state = { version: 1, reservations: [], pausedUntil: 0 }; let revision = 0;
  return { async read() { return { state: structuredClone(state), revision }; },
    async compareAndSwap(expected, next) { if (expected !== revision) return false; state = structuredClone(next); revision += 1; return true; } };
};
let now = +start;
let store = makeStore(); let calls = 0;
const fetch = async () => { calls += 1; return Response.json({}); };
const worker = () => createSharedQuotaFetch(fetch, { store, clock: () => now, maxRequestsPerHour: 190, usageThreshold: 95 });
const a = worker(), b = worker();
for (let index = 0; index < 95; index += 1) await Promise.all([a('unused'), b('unused')]);
assert.equal(calls, 190);
await assert.rejects(worker()('unused'), { code: 'SCAN_BUDGET' });
assert.equal(calls, 190);
now += HOUR;
const waiting = createSharedQuotaFetch(fetch, { store, clock: () => now, maxRequestsPerHour: 190, waitForBudgetMs: 360000, sleep: async (ms) => { now += ms; } });
await waiting('unused');
assert(waiting.quotaStats.waitedMs <= 360000);
assert.equal(calls, 191);
store = makeStore();
const started = [];
const paced = createSharedQuotaFetch(async () => { started.push(now); return Response.json({}); }, {
  store, clock: () => now, minRequestIntervalMs: 15000, sleep: async (ms) => { now += ms; },
});
await Promise.all([paced('unused'), paced('unused'), paced('unused')]);
assert.deepEqual(started.map((at) => at - started[0]), [0, 15000, 30000]);
store = makeStore();
await createSharedQuotaFetch(async () => Response.json({}, { headers: { 'x-app-usage': '{"call_count":30,"total_cputime":95}' } }), { store, clock: () => now, usageThreshold: 95 })('unused');
assert.equal((await store.read()).state.pausedUntil, now + 10 * 60000);
await assert.rejects(createSharedQuotaFetch(fetch, { store, clock: () => now })('unused'), { code: 'SCAN_BUDGET' });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-max-coverage-'));
try {
  const write = (name, data) => { const file = path.join(dir, name); fs.writeFileSync(file, JSON.stringify(data)); return file; };
  const paths = { watchlistPath: write('watch.json', { accounts: [] }), registryPath: write('registry.json', { accounts: [] }), discoveryPath: write('directory.json', { generatedAt: start.toISOString(), accounts: merchants }), candidatePaths: [] };
  const catalog = loadAccountCatalog({ ...config, scanNow: start }, paths, {});
  assert.equal(catalog.length, 891);
  assert(catalog.every((account) => account.verifiedVienna === false));
  assert(catalog.every((account) => account.discoveryEvidenceKind === 'directory-and-website-link'));
  const opening = { username: 'testcafe.wien', accountType: 'merchant', category: 'food' };
  const mentioned = { ...opening, username: 'photocafe.wien' };
  const source = { ownerUsername: opening.username, sourceAccountType: 'merchant', category: 'food',
    title: 'Pizza gratis zur Neueröffnung', description: 'Neueröffnung in 1220 Wien am 8. Oktober! Foto @photocafe.wien',
    source: 'Meta Instagram', expirySource: 'content-date', validOn: '2026-10-08' };
  const openingCatalog = overrides => loadAccountCatalog({ ...config, scanNow: start }, {
    ...paths, watchlistPath: write('opening-watch.json', { accounts: [opening, mentioned] }),
    candidatePaths: [write('openings.json', { deals: [{ ...source, ...overrides }] })],
  }, {});
  const openingPicks = overrides => selectCoverageAccounts(openingCatalog(overrides), config, {
    accountPerformance: { [opening.username]: oldRun, [mentioned.username]: oldRun },
  }, start).filter(row => row.selectionLane === 'food-opening');
  assert.deepEqual(openingPicks({}).map(a => a.username), [opening.username]);
  assert.deepEqual(openingPicks({ expirySource: 'estimated' }), []);
  assert.deepEqual(openingPicks({ validOn: '2026-09-06' }), []);
  assert.deepEqual(openingPicks({ description: 'Nur in Graz' }), []);
  const historical = Object.fromEntries(merchants.slice(0, 600).map((account) => [account.username, { lastRunAt: start.toISOString(), runs: 1 }]));
  const testConfig = { ...config, instagramAccessToken: 'FAKE', instagramUserId: '123', hashtags: ['wienkaffee', 'wiengastro'], maxGraphRequests: 30, maxRetries: 0,
    statePath: write('state.json', {}), outputPath: path.join(dir, 'pending.json'), reportPath: path.join(dir, 'report.json'), mediaOcrEnabled: false, mediaLlmEnabled: false, mediaVisionEnabled: false };
  const requests = [];
  const result = await runMetaInstagramCollector({ config: testConfig, env: {}, now: start, paths, write: false, fetchImpl: async (url) => {
    const parsed = new URL(url); requests.push(parsed);
    if (parsed.pathname.endsWith('/ig_hashtag_search')) return Response.json({ data: [{ id: `tag-${parsed.searchParams.get('q')}` }] });
    if (parsed.pathname.endsWith('/recent_media')) return Response.json({ data: [] });
    const username = parsed.searchParams.get('fields').match(/username\(([^)]+)\)/)[1];
    return Response.json({ business_discovery: { username, name: 'Cafe', media: { data: [] } } });
  } });
  assert.equal(result.shouldFail, false);
  assert(requests.some((url) => url.pathname.endsWith('/recent_media')), 'account breadth cannot starve reserved hashtag calls');
  assert(requests.length <= 30);
  assert.equal(requests.length, 30, 'unused hashtag reservations return to merchant discovery');
  assert(result.report.accountCoverage.firstChecksThisRun > 0);
  assert(result.report.accountCoverage.directoryUnchecked < 891);
  assert.equal(Object.keys(result.state.accountPerformance).length, result.report.selectedAccounts.length);
  const sharedLimitedCalls = [];
  const sharedLimited = await runMetaInstagramCollector({ config: { ...testConfig, maxGraphRequests: 300 },
    env: {}, now: start, paths, write: false, fetchImpl: async (url) => {
      if (sharedLimitedCalls.length >= 12) throw Object.assign(new Error('shared budget exhausted'), { code: 'SCAN_BUDGET' });
      const parsed = new URL(url); sharedLimitedCalls.push(parsed);
      if (parsed.pathname.endsWith('/ig_hashtag_search')) return Response.json({ data: [{ id: `tag-${parsed.searchParams.get('q')}` }] });
      if (parsed.pathname.endsWith('/recent_media')) return Response.json({ data: [] });
      return Response.json({ business_discovery: { media: { data: [] } } });
    } });
  assert(sharedLimitedCalls.some(url => url.pathname.endsWith('/recent_media')),
    'real shared headroom can stop well before the configured 300-call ceiling; admit hashtags early');
  assert(sharedLimited.report.selectedAccounts.length > 0, 'hashtag coverage must retain merchant discovery');
  assert.equal(sharedLimitedCalls.length, 12, 'never work around or extend the shared quota');
  let blockedUsername = '';
  const oneUnavailable = await runMetaInstagramCollector({ config: { ...testConfig, hashtags: [], maxAccountsPerRun: 3 }, env: {}, now: start, paths, write: false, fetchImpl: async (url) => {
    const username = new URL(url).searchParams.get('fields').match(/username\(([^)]+)\)/)[1];
    blockedUsername ||= username;
    if (username === blockedUsername) return Response.json({ error: { code: 100, message: 'Object cannot be loaded due to missing permissions' } }, { status: 400 });
    return Response.json({ business_discovery: { username, media: { data: [] } } });
  } });
  assert.equal(oneUnavailable.shouldFail, false);
  assert.equal(oneUnavailable.report.sources.instagramGraph.successfulAccounts, 3);
  assert.equal(oneUnavailable.report.sources.instagramGraph.globalError, null);
  assert(oneUnavailable.state.sourceFailures.accounts[blockedUsername].cooldownUntil);
  assert.equal(oneUnavailable.state.accountPerformance[blockedUsername], undefined, 'a failed source must not count as a successful read');
  write('state.json', { accountPerformance: historical });
  const largeState = await runMetaInstagramCollector({ config: testConfig, env: {}, now: start, paths, write: false, fetchImpl: async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/ig_hashtag_search')) return Response.json({ data: [{ id: `tag-${parsed.searchParams.get('q')}` }] });
    if (parsed.pathname.endsWith('/recent_media')) return Response.json({ data: [] });
    const username = parsed.searchParams.get('fields').match(/username\(([^)]+)\)/)[1];
    return Response.json({ business_discovery: { username, media: { data: [] } } });
  } });
  assert(Object.keys(largeState.state.accountPerformance).length > 600, 'coverage history must not truncate to 500 accounts and revive already scanned leads');
  const retained = { lastUpdated: start.toISOString(), deals: [{ id: 'last-good' }] };
  write('pending.json', retained);
  const deferred = await runMetaInstagramCollector({ config: testConfig, env: {}, now: start, paths, write: false, fetchImpl: async () => { throw Object.assign(new Error('shared cooldown'), { code: 'SCAN_BUDGET' }); } });
  assert.equal(deferred.shouldFail, false);
  assert.equal(deferred.report.sources.instagramGraph.budgetDeferred, true);
  assert.equal(deferred.report.selectedAccounts.length, 0);
  assert.equal(deferred.payload.deals[0].id, 'last-good');
  let attempts = 0;
  const partialEmpty = await runMetaInstagramCollector({ config: testConfig, env: {}, now: start, paths, write: false, fetchImpl: async () => {
    if (attempts++ >= 3) throw Object.assign(new Error('shared budget exhausted'), { code: 'SCAN_BUDGET' });
    return Response.json({ business_discovery: { media: { data: [] } } });
  } });
  assert.equal(partialEmpty.report.selectedAccounts.length, 3);
  assert.equal(Object.keys(partialEmpty.state.accountPerformance).length, 603, 'an empty but successful query must keep progress when a later shared pause occurs');
  assert.equal(partialEmpty.payload.deals[0].id, 'last-good');
  write('state.json', { accountPerformance: historical, mediaLlmUsage: [
    { at: new Date(+start - 2 * HOUR).toISOString(), calls: 47 },
    { at: new Date(+start - 25 * HOUR).toISOString(), calls: 99 },
  ] });
  const dailyBounded = await runMetaInstagramCollector({ config: { ...testConfig, maxAccountsPerRun: 1, hashtags: [], mediaLlmMaxCallsPerRun: 6 }, env: {}, now: start, paths, write: false,
    fetchImpl: async () => Response.json({ business_discovery: { media: { data: [] } } }),
    enrichGraphMedia: async (entries, config) => {
      assert.equal(config.mediaLlmMaxCallsPerRun, 1);
      return { entries, cache: {}, report: { aiCalls: 1 } };
    },
  });
  assert.equal(dailyBounded.report.mediaClassificationBudget.remaining, 0);
  assert.equal(dailyBounded.state.mediaLlmUsage.reduce((sum, row) => sum + row.calls, 0), 48);
  write('state.json', dailyBounded.state);
  const allPosts = await runMetaInstagramCollector({ config: { ...testConfig, maxAccountsPerRun:1, hashtags:[],
    mediaProcessAll:true, mediaLlmMaxCallsPerRun:0 }, env:{}, now:start, paths, write:false,
    fetchImpl:async()=>Response.json({business_discovery:{media:{data:[]}}}),
    enrichGraphMedia:async(entries, config, now, options)=>{
      assert.equal(config.mediaLlmMaxCallsPerRun,null);
      assert.ok(options.deadline > Date.now());
      return { entries,cache:{},report:{aiCalls:205,textScreen:{calls:12},totalModelCalls:217} };
    },
  });
  const unbounded = allPosts.report.mediaClassificationBudget;
  assert.equal(unbounded.mode,'all-eligible');
  assert.equal(unbounded.callsThisRun,217);
  for(const key of ['maxPer24Hours','maxPerPacingWindow','allowedThisRun','remaining','pacingRemainingAfterRun','limitReason']) {
    assert.equal(unbounded[key],null,key);
  }
  assert.equal(allPosts.state.mediaLlmUsage.reduce((sum,row)=>sum+row.calls,0),265);

  await runMetaInstagramCollector({ config: { ...testConfig, maxAccountsPerRun: 1, hashtags: [] }, env: {}, now: start, paths, write: false,
    fetchImpl: async () => Response.json({ business_discovery: { media: { data: [] } } }),
    enrichGraphMedia: async (entries, config) => {
      assert.equal(config.mediaLlmMaxCallsPerRun, 0, 'daily exhaustion must not reset with a new process');
      return { entries, cache: {}, report: { aiCalls: 0 } };
    },
  });
  const discoveredAccounts = Object.fromEntries(['wien.orf.at', 'cafe.vienna', 'tagged.co.at', 'owner.ac.at'].map((username) => [username, {
    username, lastSeenAt: start.toISOString(), origins: [username.startsWith('tagged.') ? 'tagged-mention:#wien' : username.startsWith('owner.') ? 'owner:#wien' : 'mention:#wien'],
  }]));
  const migrationPaths = { ...paths, discoveryPath: write('empty-directory.json', {}) };
  assert.deepEqual(loadAccountCatalog(config, migrationPaths, { discoveredAccounts }).map((row) => row.username).sort(),
    ['cafe.vienna', 'owner.ac.at', 'tagged.co.at'], 'legacy website-only discovery is excluded without blocking proven owners/tags');
  write('state.json', { discoveredAccounts, mediaLlmUsage: [{ at: start.toISOString(), calls: 4 }] });
  // This case checks catalog migration, including uncategorized owners, not the
  // separate food reservation policy exercised by the scheduler regressions.
  const migrated = await runMetaInstagramCollector({ config: { ...testConfig, maxAccountsPerRun: 3, foodAccountShare: 0, hashtags: [] }, env: {}, now: start, paths: migrationPaths, write: false,
    fetchImpl: async (url) => {
      assert(!String(url).includes('wien.orf.at'));
      return Response.json({ business_discovery: { media: { data: [] } } });
    },
    enrichGraphMedia: async (entries, config) => {
      assert.equal(config.mediaLlmMaxCallsPerRun, 0, 'pacing is enforced by the actual collector, not just the helper');
      return { entries, cache: {}, report: { aiCalls: 0 } };
    },
  });
  assert.equal(migrated.state.discoveredAccounts['wien.orf.at'], undefined);
  assert(migrated.state.discoveredAccounts['cafe.vienna']);
  assert.deepEqual(migrated.report.discardedWebsiteLeads, ['wien.orf.at']);
  assert.equal(migrated.report.mediaClassificationBudget.limitReason, 'pacing-window');
  assert.equal(migrated.report.sources.instagramGraph.successfulAccounts, 3);

  const yieldAt = new Date('2026-12-02T18:00:27.382Z');
  const account = { username: 'gustolab.vienna', name: 'GustoLab', accountType: 'merchant', category: 'food', verifiedVienna: true };
  const graphContext = { sourceName: '@gustolab.vienna', sourceType: 'account', account };
  const offerCaption = '🎒 SCHÜLERANGEBOT bei GUSTOLAB! 😎 Schnapp dir dein Hühnersandwich + Pepsi oder Ayran für nur 5,99 €! '
    + '📍 Modecenterstraße 20 | 1030 Wien 📍 Josefstädter Str. 5 | 1080 Wien 📍 WIEN MITTE – The Mall | 1030 Wien '
    + '📅 Angebot gültig bis 31.12.2026';
  const graphRows = [
    ['18102469580324737', 'https://www.instagram.com/reel/DeJ-khqi39u/', '2026-10-06T14:17:45.000Z'],
    ['18407811460095766', 'https://www.instagram.com/reel/Dd_srESCz9E/', '2026-10-02T14:29:49.000Z'],
    ['18086912018688238', 'https://www.instagram.com/reel/Dd6qpf0ibm3/', '2026-09-30T15:34:29.000Z'],
    ['17931305937142855', 'https://www.instagram.com/p/DdUVJtRCs5D/', '2026-09-15T18:17:42.000Z'],
  ].map(([id, permalink, timestamp]) => ({ id, permalink, timestamp, caption: offerCaption, username: account.username, name: account.name }));
  const novel = { ...graphRows[0], id: '18100000000000123', permalink: 'https://www.instagram.com/p/newOfferFixture/',
    timestamp: '2026-12-02T12:00:00.000Z', caption: '1+1 gratis: Zwei Pizzen zum Preis von einer bei GustoLab. '
      + 'Modecenterstraße 20, 1030 Wien. Angebot gültig bis 10.12.2026.' };
  const backlog = { ...novel, id: '18100000000000456', permalink: 'https://www.instagram.com/p/backlogOnlyFixture/',
    caption: 'Gratis Kaffee für alle ab 8 Uhr bei GustoLab. Modecenterstraße 20, 1030 Wien. Angebot gültig bis 11.12.2026.' };
  const learningConfig = { ...testConfig, explicitAccounts: [account.username], maxAccountsPerRun: 1, foodAccountShare: 0,
    hashtags: ['viennafood'], verifiedAccounts: new Set([account.username]), outputAllVerified: true };
  const learningPaths = { ...migrationPaths, watchlistPath: path.join(dir, 'none'),
    registryPath: write('learning-registry.json', { accounts: [account] }), candidatePaths: [] };
  const prior = normalizeGraphMediaItem(graphRows[0], graphContext, learningConfig, yieldAt).deal;
  assert(prior, 'fixture preserves the source-backed offer with explicit December expiry');
  const lastScanAt = new Date(+yieldAt - 12 * HOUR).toISOString();
  const existingPerformance = { runs: 1, fetched: 2, accepted: 1, newAccepted: 1, recentNewAccepted: 1,
    lastRunAt: lastScanAt, lastNewAcceptedAt: lastScanAt };
  write('pending.json', { deals: [prior] });
  write('state.json', { acceptedSeenIds: { [prior.id]: lastScanAt }, hashtagIds: { viennafood: '789' },
    accountPerformance: { [account.username]: existingPerformance } });
  const runLearning = (options = {}) => runMetaInstagramCollector({ config: learningConfig, env: {}, now: yieldAt,
    paths: learningPaths, write: false, ...options });
  let liveRows = 0;
  const learned = await runLearning({
    fetchImpl: async (value) => {
      liveRows += 1;
      const url = new URL(value);
      if (url.pathname.endsWith('/recent_media')) return Response.json({ data: [novel] });
      assert.match(url.searchParams.get('fields'), /username\(gustolab\.vienna\)/);
      return Response.json({ business_discovery: { ...account, media: { data: [...graphRows, novel] } } });
    },
    enrichGraphMedia: async (entries) => ({
      entries: [...entries, { item: backlog, context: graphContext }], cache: {}, report: {},
    }),
  });
  assert.equal(liveRows, 2);
  assert.equal(learned.report.sources.instagramGraph.newAccepted, 6, 'diagnostic still exposes new source observations before dedupe');
  assert.equal(learned.report.sources.instagramGraph.newUniqueAccepted, 2, 'new offer and recovered backlog offer survive final dedupe');
  assert.deepEqual(new Set(learned.payload.deals.map(({ id }) => id)), new Set([prior.id, `meta-ig-${novel.id}`, `meta-ig-${backlog.id}`]));
  assert.equal(learned.state.accountPerformance[account.username].fetched, 7, 'backlog alone does not count as a current source observation');
  assert.equal(learned.state.accountPerformance[account.username].newAccepted, 2, 'three copies of the known offer do not inflate source priority');
  assert.equal(learned.state.hashtagPerformance.viennafood.newAccepted, 1, 'a truly new winner can be credited once to each source that observed it');

  const taggedNovel = { ...novel, id: '18100000000000789', permalink: 'https://www.instagram.com/p/taggedOfferFixture/',
    timestamp: '2026-12-02T13:00:00.000Z' };
  const secondProfilePost = { ...novel, id: '18100000000000788', permalink: 'https://www.instagram.com/p/secondProfileOffer/',
    timestamp: '2026-12-02T11:00:00.000Z' };
  const taggedWinner = await runLearning({
    fetchImpl: async (value) => new URL(value).pathname.endsWith('/recent_media')
      ? Response.json({ data: [taggedNovel] })
      : Response.json({ business_discovery: { ...account, media: { data: [novel, secondProfilePost] } } }),
  });
  assert.deepEqual(taggedWinner.payload.deals.filter((deal) => deal.id !== prior.id).map((deal) => deal.id),
    [`meta-ig-${taggedNovel.id}`], 'the newer post wins the established offer dedupe');
  assert.equal(taggedWinner.report.sources.instagramGraph.newAccepted, 3);
  assert.equal(taggedWinner.report.sources.instagramGraph.newUniqueAccepted, 1);
  assert.deepEqual(taggedWinner.report.sources.instagramGraph.newUniqueDealIds, [`meta-ig-${taggedNovel.id}`]);
  assert(Date.parse(taggedWinner.report.finishedAt) >= Date.parse(taggedWinner.report.generatedAt));
  assert.equal(taggedWinner.state.accountPerformance[account.username].newAccepted, 2,
    'the profile learns once from two distinct posts for the same new campaign');
  assert.equal(taggedWinner.state.hashtagPerformance.viennafood.newAccepted, 1, 'the hashtag learns the same campaign once');

  const onlyRepeated = await runLearning({
    config: { ...learningConfig, hashtags: [] },
    fetchImpl: async () => Response.json({ business_discovery: { ...account, media: { data: graphRows.slice(1) } } }),
  });
  assert.equal(onlyRepeated.report.sources.instagramGraph.newAccepted, 3);
  assert.equal(onlyRepeated.report.sources.instagramGraph.newUniqueAccepted, 0, 'a different post winning this scan still matches the known campaign');
  assert.equal(onlyRepeated.state.accountPerformance[account.username].lastNewAcceptedAt, lastScanAt);

  const cached = await runLearning({
    config: { ...learningConfig, hashtags: [] },
    scanState: { scope: `${learningConfig.graphVersion}:${learningConfig.instagramUserId}`, sources: {
      [`account:${account.username}`]: {
        rows: [novel], report: { pages: 1, incomplete: false }, updatedAt: new Date(+yieldAt - 5 * 60000).toISOString(),
      },
    } },
    fetchImpl: () => assert.fail('cached Graph proof should not contact the provider'),
  });
  assert.equal(cached.report.sources.instagramGraph.coverage[0].cacheHit, true);
  assert.equal(cached.report.sources.instagramGraph.newUniqueAccepted, 1, 'cached proof still flows through existing candidate validation');
  assert.deepEqual(cached.state.accountPerformance[account.username], existingPerformance, 'cache replay must not affect learning or the due clock');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log('Maximum Instagram coverage: 891-account starvation simulation, fair lanes, hashtag rotation, shared 190-call ceiling, CPU headroom, budget waiting and collector integration passed');
