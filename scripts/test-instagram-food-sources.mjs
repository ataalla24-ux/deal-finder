import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FOOD_GRAPH_HASHTAGS, COMBINED_FOOD_HASHTAGS, foodGraphHashtags, selectInstagramFoodAccounts, isDedicatedFoodHashtag } from '../scraper/instagram-food-source-policy.js';

assert.deepEqual(selectInstagramFoodAccounts([{
  username: 'freefinder.at', approvedFoodSource: true, consumerFoodOfferEvidence: true,
  name: 'FreeFinder Essen und Trinken Wien', approvedDeals: 100,
}]).excluded, [{ username: 'freefinder.at', reason: 'own-deal-republication' }],
'our own reposts must not consume merchant slots even after historical false approvals');
import { buildConfig, loadAccountCatalog, runMetaInstagramCollector } from '../scraper/meta-instagram-deals.js';
import { selectCoverageAccounts, selectCoverageHashtags } from '../scraper/instagram-source-scheduler.js';
import { runWienDealsCombined } from '../scraper/wien-deals-combined.js';
import { VIENNA_TAG_COUNT, rotatingHashtags, captionHashtags, scanViennaHashtags } from '../scraper/instagram-vienna-hashtags.js';

const now = new Date('2026-10-30T14:00:00Z');

const rotationStart = Date.parse('2026-12-14T20:00:00Z');
const hour = 3600000;
const rotationConfig = {
  META_INSTAGRAM_FOOD_SOURCES_ONLY: '1', META_INSTAGRAM_MAX_COVERAGE: '1',
  META_INSTAGRAM_MAX_HASHTAGS_PER_RUN: '8', META_INSTAGRAM_HASHTAGS: FOOD_GRAPH_HASHTAGS.join(','),
};

test('the full production list enables rotation, restricted lists and Combined stay restricted', () => {
  const full = env => buildConfig(env, new Date(rotationStart)).hashtags;
  assert.deepEqual(full(rotationConfig), [...FOOD_GRAPH_HASHTAGS, '1010wien', 'newopeningvienna']);
  assert.deepEqual(full({ ...rotationConfig, META_INSTAGRAM_HASHTAGS: '' }), full(rotationConfig));
  assert.deepEqual(full({ ...rotationConfig, META_INSTAGRAM_HASHTAGS: '#wienessen,unknown' }), ['wienessen']);
  assert.deepEqual(full({ ...rotationConfig, META_INSTAGRAM_HASHTAGS: 'freevienna' }), []);
  assert.deepEqual(full({ ...rotationConfig, META_INSTAGRAM_HASHTAGS: '#1010WIEN, #wien, #1230Wien' }), ['wien', '1010wien']);
  assert.deepEqual(full({ ...rotationConfig, META_INSTAGRAM_HASHTAGS: 'sommerinwien' }), []);
  assert.deepEqual(full({ ...rotationConfig, META_INSTAGRAM_MAX_COVERAGE: '0' }), FOOD_GRAPH_HASHTAGS);
  assert.deepEqual(foodGraphHashtags('1010wien,gratisessenwien', COMBINED_FOOD_HASHTAGS), COMBINED_FOOD_HASHTAGS);
  assert.deepEqual(rotatingHashtags(rotationStart - 1), []);
  assert.deepEqual(rotatingHashtags(rotationStart + 21 * hour), []);
  assert.deepEqual(rotatingHashtags(new Date(NaN)), []);
});

test('each rolling seven days stays within 30 including Combined, reruns, retries and late media fetches', () => {
  const all = new Set(FOOD_GRAPH_HASHTAGS);
  const window = new Map();
  const topics = new Set();
  const areas = new Set();
  const finishDelay = 65 * 60_000;
  // A new distinct tag can only increase the rolling union at its opening.
  // Assume every search is used at both extremes, even with no saved state.
  for (let day = 0; day < 3 * 24; day++) {
    const start = rotationStart + day * 24 * hour;
    const end = start + 21 * hour - 1;
    const active = rotatingHashtags(start);
    assert.deepEqual(rotatingHashtags(end), active);
    assert.deepEqual(rotatingHashtags(end + 1), []);
    assert.deepEqual(rotatingHashtags(start + 24 * hour - 1), []);
    assert.equal(active.length, day % 2 ? 1 : 2);
    for (const [tag, last] of window) if (start - last > 168 * hour) window.delete(tag);
    for (const tag of active) {
      window.set(tag, end + finishDelay);
      all.add(tag);
      const hits = captionHashtags('#' + tag);
      hits.topics.forEach(t => topics.add(t));
      hits.districts.forEach(n => areas.add(n));
    }
    const union = new Set([...COMBINED_FOOD_HASHTAGS, ...FOOD_GRAPH_HASHTAGS, ...window.keys()]);
    assert(union.size <= 30, day + ' would search ' + union.size);
    if (day === 23) {
      assert.equal(all.size, 54);
      assert.equal(areas.size, 23);
      assert.deepEqual([...topics].sort(), ['discount', 'free', 'gratis', 'kostenlos', 'offer', 'opening']);
    }
  }
  assert.equal(VIENNA_TAG_COUNT, all.size);
});

test('real scheduler gives all 23 districts and 13 topics a turn inside existing food, retry and discovery rules', () => {
  const state = { hashtagPerformance: {} };
  const reached = new Set();
  for (let step = 0; step < 24 * 24; step++) {
    const now = new Date(rotationStart + step * hour);
    const config = buildConfig(rotationConfig, now);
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
  assert.equal(reached.size, 54);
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
    hashtags: rotatingHashtags(now), statePath: file('state'), reportPath: file('report'), graphEvidencePath: file('evidence'),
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
  config.hashtags = ['#FREEVIENNA', ' freevienna ', 'unknown', '1190wien'];
  const outside = await simulate();
  assert.equal(outside.calls.length, 0);
  assert.deepEqual(outside.graph.plannedHashtags, []);
});

test('both Graph searches share a bounded evergreen pool already used by these jobs', () => {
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
