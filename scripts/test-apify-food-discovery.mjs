import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { collectorState } from '../scraper/discovery-collector-state.js';
import { RUN_CAP_USD } from '../scraper/apify-discovery-client.js';
import { DAY, LIMITS, TAGS, discoverySources, selectDiscoverySources, reservationReason, planDiscoverySources, discoveryPlanStillEligible,
  classifyDiscoveryPost, postFingerprint, postIdentity, mergeDiscoveryPending } from '../scraper/apify-food-discovery-policy.js';
import { reviewedFoodGuides } from '../scraper/instagram-food-bloggers.js';
import { actorBounds, actorInput, runBoundedActor, collectDiscoveryBatches, restrictedMediaFetch, safeMediaUrl, processDiscoveryItems, pipelineHealthReport, discoverySourceOutcomes } from '../scraper/apify-food-discovery.js';

const now = new Date('2026-10-22T18:00:00Z');
const freePreflight = async actorKey => ({
  user: { plan: { tier: 'FREE', monthlyUsageCreditsUsd: 5 } },
  limits: { current: { monthlyUsageUsd: 0 }, limits: { maxMonthlyUsageUsd: 5 },
    monthlyUsageCycle: { startAt: '2026-10-01', endAt: '2026-11-01' } },
  actor: { username: 'apify', name: actorKey.split('~')[1], isPublic: true,
    taggedBuilds: { latest: { buildNumber: actorKey.includes('hashtag') ? '0.0.748' : '0.0.870' } },
    pricingInfos: [{ startedAt: '2026-01-01', pricingModel: 'PAY_PER_EVENT', minimalMaxTotalChargeUsd: .0027 }] },
});

const post = overrides => ({ url: 'https://www.instagram.com/p/TestCoffee1/', caption: 'Wien: Nur heute 1+1 auf alle Kaffee!',
  ownerUsername: 'cafe_example', timestamp: '2026-10-22T09:00:00Z', locationName: 'Wien', ...overrides });
const emptyState = () => ({ reservations: [], sources: {}, seen: {} });
const budget = { allowed: true, runCapUsd: RUN_CAP_USD, cycle: { startAt: '2026-10-15', endAt: '2026-11-14' } };

test('expanded breadth checks 44 profiles and eight tags daily within included-credit reserve', () => {
  assert.equal(LIMITS.profiles, 22);
  assert.equal(LIMITS.hashtags, 4);
  assert.equal(LIMITS.perSource, 1);
  assert.equal(LIMITS.posts, 26);
  assert.equal(LIMITS.ocrPosts, 8);
  assert.equal(RUN_CAP_USD, .075);
  assert.equal(LIMITS.dailyUsd, .15);
  assert.equal(LIMITS.cycleUsd, 4.65);
  assert.ok(RUN_CAP_USD * 2 * 31 <= LIMITS.cycleUsd + 1e-9);
  assert.ok(LIMITS.cycleUsd + .35 <= 5);
  const watchlist = { accounts: Array.from({ length: 46 }, (_, i) => ({ username: `cafe${i}`, category: 'food' })) };
  const pool = discoverySources(watchlist), state = emptyState(), profiles = new Set(), tags = new Set();
  for (let i = 0; i < 2; i++) {
    const time = new Date(+now + i * 12 * 3_600_000);
    const selected = selectDiscoverySources(pool, state, time);
    assert.equal(selected.length, 26);
    for (const source of selected) {
      (source.kind === 'profile' ? profiles : tags).add(source.key);
      state.sources[source.key] = { lastAttemptAt: time.toISOString() };
    }
  }
  assert.equal(profiles.size, 44);
  assert.equal(tags.size, 8);
});
test('31-day reservation simulation fits included credit and preserves legacy usage', () => {
  const state = emptyState();
  const monthBudget = { ...budget, cycle: { startAt: '2026-10-01T00:00:00Z', endAt: '2026-10-31T23:59:59.999Z' } };
  for (let day = 1; day <= 31; day++) {
    for (const hour of [5, 17]) {
      const at = new Date(Date.UTC(2026, 9, day, hour, 25));
      const key = `${day}-${hour}`;
      assert.equal(reservationReason(state, monthBudget, key, at), '');
      state.reservations.push({ key, at: at.toISOString(), capUsd: RUN_CAP_USD });
    }
  }
  assert.ok(Math.abs(state.reservations.reduce((n, r) => n + r.capUsd, 0) - 4.65) < 1e-9);
  const legacy = { ...emptyState(), reservations: [
    { key: 'old-scan', capUsd: .04, at: '2026-10-21T10:00:00Z' },
    { key: 'old-test', capUsd: .01, at: '2026-10-21T11:00:00Z' },
    { key: 'other', capUsd: 4.53, at: '2026-10-21T12:00:00Z' },
  ], hashtagValidationReservedAt: '2026-10-21T11:00:00Z' };
  assert.equal(reservationReason(legacy, monthBudget, 'new', now), 'cycle-budget-reserved');
  assert.equal(reservationReason(legacy, { ...monthBudget, runCapUsd: .01 }, 'test', now, 'hashtag-test'), 'hashtag-validation-already-reserved');
});
test('full expanded batches are capped and old one-shot validation cannot expand', async () => {
  const sources = selectDiscoverySources(discoverySources({ accounts: Array.from({ length: 46 }, (_, i) => ({ username: `cafe${i}`, category: 'food' })) }), emptyState(), now);
  const starts = [];
  let chargedCap = 0;
  for (const kind of ['profile', 'hashtag']) {
    const batch = sources.filter(s => s.kind === kind);
    const bounds = actorBounds(batch);
    chargedCap += bounds.cap;
    const result = await runBoundedActor({ preflight: freePreflight, request: async (route, options) => {
      if (options?.method === 'POST') {
        starts.push({ route, body: options.body });
        return { id: 'fullRun', status: 'SUCCEEDED', defaultDatasetId: 'data' };
      }
      assert.match(route, new RegExp(`limit=${batch.length}$`));
      return Array.from({ length: 40 }, () => post());
    } }, batch, { now: () => now });
    assert.equal(result.items.length, kind === 'profile' ? 22 : 4);
  }
  assert.match(starts[0].route, /build=0\.0\.870&/);
  assert.match(starts[1].route, /build=0\.0\.748&/);
  assert.equal(starts.length, 2);
  assert.equal(chargedCap, RUN_CAP_USD);
  assert.equal(starts[0].body.directUrls.length, 22);
  assert.equal(starts[1].body.hashtags.length, 4);
  assert.ok(starts.every(s => s.body.resultsLimit === 1));
  assert.ok(22 * .0027 <= actorBounds(sources.filter(s => s.kind === 'profile')).cap);
  assert.ok(4 * .0026 <= actorBounds(sources.filter(s => s.kind === 'hashtag')).cap);
  assert.throws(() => actorBounds(Array(23).fill({ kind: 'profile' })), /invalid-source-count/);
  assert.throws(() => actorBounds(Array(5).fill({ kind: 'hashtag' })), /invalid-source-count/);
  const testSource = [{ kind: 'hashtag', key: 'hashtag:wienfood' }];
  assert.deepEqual(actorBounds(testSource, 'hashtag-test'), { cap: .01, maxItems: 2, perSource: 2 });
  assert.equal(actorInput(testSource, now, 'hashtag-test').resultsLimit, 2);
  assert.throws(() => actorBounds([...testSource, ...testSource], 'hashtag-test'), /invalid-validation-sources/);
});
test('processing keeps even surplus records while eight image analyses remain the external ceiling', async () => {
  let images = 0;
  const items = Array.from({ length: 31 }, (_, i) => post({
    url: `https://www.instagram.com/p/Expanded${i}/`, caption: `Wien: Kaffee gratis! Angebot ${i}.`,
    displayUrl: 'https://s.cdninstagram.com/image.jpg',
  }));
  const work=collectorState('apify-discovery',null,{now});
  const ocr=async () => { images++; return { ocrText: '', errors: [] }; };
  const result = await processDiscoveryItems(items, { now,work,ocr });
  assert.equal(result.report.candidateAudit.length, 31);
  assert.equal(result.report.freshAcceptedDeals, 8);
  assert.equal(images, 8);
  assert.equal(result.report.candidateAudit.filter(a => a.ocrDeferred && a.status==='pending').length, 23);
  let state=work.store;
  for (const remaining of [15,7,0]) {
    const recovery=collectorState('apify-discovery',structuredClone(state),{now});
    const next=await processDiscoveryItems([], {now,work:recovery,ocr});
    assert.equal(next.report.fetchedRecords,0);
    assert.equal(next.report.openMedia,remaining);
    assert.equal(next.deals.length,31-remaining);
    assert.ok(next.report.ocrCalls<=8);
    state=recovery.store;
  }
  assert.equal(images,31);
  assert.ok(result.deals.every(d => d.reviewRequired && d.votes === 0));
});

test('curated profiles rotate fairly; blocked merchants and bar-only seeds excluded', () => {
  const pool = discoverySources({ accounts: [
    { username: 'cafe_one', category: 'food', priority: 100 },
    { username: 'pizza_two', category: 'food', priority: 50 },
    { username: 'bad', category: 'food' }, { username: 'bar', category: 'drinks' },
  ] }, { accounts: [{ username: 'bad', blockedByModeration: true }] });
  assert.equal(pool.filter(s => s.kind === 'profile').length, 2);
  const state = { sources: { 'profile:cafe_one': { lastAttemptAt: now.toISOString() } } };
  assert.equal(selectDiscoverySources(pool, state, now)[0].username, 'pizza_two');
  state.sources['profile:pizza_two'] = { retryAt: new Date(+now + DAY).toISOString() };
  assert.equal(selectDiscoverySources(pool, state, now)[0].username, 'cafe_one');
});
test('only actual active first-party posts of approved Vienna food merchants fill unused profile slots', () => {
  const merchant = { username: 'cafe_active', accountType: 'merchant', viennaVerified: true, manualApprovedDeals: 1,
    foodDrinkHits: 1, topCategories: [{ value: 'kaffee' }] };
  const evidence = { ownerUsername: merchant.username, sourceAccountType: 'merchant', isRepost: false,
    postKey: 'instagram:Fresh1', url: 'https://www.instagram.com/p/Fresh1/', sourceTypes: ['account'],
    sourcePublishedAtSource: 'instagram-graph-timestamp', sourcePublishedAt: now.toISOString(), verifiedAt: now.toISOString() };
  const pool = (m, e, watchlist) => discoverySources(watchlist, { accounts: [m] }, { posts: [e] }, now).filter(s => s.kind === 'profile');
  assert.equal(pool(merchant, evidence)[0].verifiedMerchant, true);
  assert.equal(pool(merchant, evidence, { accounts: [{ username: merchant.username, category: 'drinks' }] }).length, 0);
  for (const delta of [{ blockedByModeration: true }, { accountType: 'creator' }, { viennaVerified: false },
    { manualApprovedDeals: 0 }, { topCategories: [{ value: 'alkohol' }] }]) assert.equal(pool({ ...merchant, ...delta }, evidence).length, 0);
  for (const delta of [{ sourceTypes: ['hashtag'] }, { ownerUsername: 'other' }, { isRepost: true }, { postKey: 'instagram:Different' },
    { sourcePublishedAt: '2026-09-01' }, { verifiedAt: '2026-10-23' }, { blockingReason: 'withdrawn' }])
    assert.equal(pool(merchant, { ...evidence, ...delta }).length, 0);
});

const ago = days => new Date(+now - days * DAY).toISOString();
function gapInputs() {
  const accountPerformance = Object.fromEntries(reviewedFoodGuides().map(({username}) =>
    [username, {lastRunAt:ago(.5)}]));
  return {now, state:emptyState(), registry:{accounts:[]}, watchlist:{accounts:[]}, graph:{posts:[]},
    moderation:{blockedUrls:[],blockedProviders:[],hiddenDeals:[],blockedText:[],blockedIds:[]},
    meta:{version:4, updatedAt:ago(.01), accountPerformance, dailyCoverage:{attemptedAt:{}},
      accountRetryAfter:{}, sourceFailures:{accounts:{},hashtags:{}}}};
}
const planned = input => selectDiscoverySources(planDiscoverySources(input).pool, input.state, input.now);
const profiles = input => planned(input).filter(s=>s.kind==='profile');

test('a fresh successful Graph day leaves the profile actor idle while all four hashtag slots still run', async () => {
  const input = gapInputs();
  const {coverage} = planDiscoverySources(input);
  assert.equal(coverage.gaps,0);
  assert.equal(coverage.metaChecked24h,reviewedFoodGuides().length);
  const selected = planned(input), calls = [];
  assert.equal(selected.length,4);
  const result = await collectDiscoveryBatches({preflight:freePreflight,request:async(route, options)=>{
    if(options?.method==='POST'){
      calls.push(route);
      assert.equal(options.body.hashtags.length,4);
      return {id:'tagsOnly',status:'SUCCEEDED',defaultDatasetId:'dataset'};
    }
    return [];
  }},selected,{now:()=>now});
  assert.equal(calls.length,1);
  assert.match(calls[0],/instagram-hashtag-scraper.*maxItems=4&maxTotalChargeUsd=0\.0125$/);
  assert.equal(result.errors.length,0);
  assert.equal(result.attemptedSources.size,4);
});

test('reviewed guides with missing or old receipts compete fairly without merchant privileges or automatic approval', async () => {
  const input = gapInputs(), names = reviewedFoodGuides().slice(0,44).map(s=>s.username);
  names.forEach((name,i)=>{
    if(i%2 === 0) delete input.meta.accountPerformance[name];
    else input.meta.accountPerformance[name].lastRunAt=ago(1.1);
  });
  const first = profiles(input);
  assert.equal(first.length,22);
  assert.ok(first.every(row=>!row.verifiedMerchant));
  for(const s of first) input.state.sources[s.key]={lastAttemptAt:ago(.2)};
  const second=profiles(input);
  assert.equal(second.length,22);
  assert.deepEqual(new Set([...first,...second].map(s=>s.username)),new Set(names));
  for (const s of first) input.state.sources[s.key].lastAttemptAt=ago(1.5);
  assert.deepEqual(profiles(input),second);
  const result=await processDiscoveryItems([post({ownerUsername:first[0].username})],{now});
  assert.equal(result.deals[0].reviewRequired,true);
  assert.equal(result.deals[0].votes,0);
  assert.throws(()=>actorBounds([first[0]],'profile-test'),/invalid-validation-sources/);
});

test('Meta and Apify pauses, moderation, private profiles and incomplete access are not gaps', () => {
  const input = gapInputs(), names = reviewedFoodGuides().slice(0,14).map(s=>s.username);
  for(const n of names) input.meta.accountPerformance[n].lastRunAt=ago(3);
  input.meta.sourceFailures.accounts[names[0]]={code:'110',lastAt:ago(2),cooldownUntil:ago(1)};
  input.meta.sourceFailures.accounts[names[1]]={code:'100',lastAt:ago(.5),cooldownUntil:ago(-2)};
  input.meta.accountRetryAfter[names[2]]=ago(-1);
  input.meta.accountRetryAfter[names[3]]='not-a-date';
  input.meta.dailyCoverage.attemptedAt[names[4]]=ago(.1);
  input.meta.accountPerformance[names[5]].lastRunAt=ago(-1);
  input.state.sources['profile:'+names[6]]={retryAt:ago(-1)};
  input.moderation.blockedProviders=[{provider:'@'+names[7]}];
  input.moderation.blockedUrls=['https://m.instagram.com/'+names[8]+'/'];
  input.registry.accounts=[{username:names[9],isPrivate:true},{username:names[10],blockedByModeration:true}];
  input.watchlist.accounts=[{username:names[11],category:'drinks'},{username:names[12],category:'food',private:true}];
  input.moderation.hiddenDeals=[{url:'https://www.instagram.com/'+names[13]+'/'}];
  input.meta.sourceFailures.hashtags.wienfood={code:'100',lastAt:ago(.1),cooldownUntil:ago(-2)};
  assert.deepEqual(profiles(input),[]);
  assert.ok(planned(input).every(t=>t.key!=='hashtag:wienfood'));
  for (const delta of [{meta:null},{moderation:null},{registry:{}},{meta:{...input.meta,accountPerformance:{}}},
    {meta:{...input.meta,updatedAt:ago(2)}},{meta:{...input.meta,updatedAt:ago(-1)}}]) {
    assert.deepEqual(planDiscoverySources({...input,...delta}).pool,[]);
  }
});

test('a reserved scan cannot substitute sources, repeat slots or ignore newer holds and successful reads',()=>{
  const input=gapInputs(), name='cafe_approved';
  input.registry.accounts=[{username:name,accountType:'merchant',viennaVerified:true,manualApprovedDeals:1,
    foodDrinkHits:1,topCategories:[{value:'food'}]}];
  input.graph.posts=[{ownerUsername:name,sourceAccountType:'merchant',isRepost:false,
    postKey:'instagram:Fresh2',url:'https://www.instagram.com/p/Fresh2/',sourceTypes:['account'],
    sourcePublishedAtSource:'instagram-graph-timestamp',sourcePublishedAt:ago(2),verifiedAt:ago(1.5)}];
  const original=planned(input);
  const check=sources=>discoveryPlanStillEligible(sources,planDiscoverySources(input).pool,input.state,now);
  assert.equal(original[0].verifiedMerchant,true);
  assert.ok(check(original));
  assert.ok(!check([...original,original[0]]));
  assert.ok(!check([{...original[0],url:'https://www.instagram.com/other/'}]));
  input.state.retryAt=ago(-1);
  assert.ok(!check(original));
  input.state.retryAt='';
  input.meta.accountPerformance[name]={lastRunAt:ago(.25)};
  assert.ok(!check(original));
  input.meta.accountPerformance[name]={lastRunAt:ago(2)};
  input.registry.accounts[0].blockedByModeration=true;
  assert.ok(!check(original));
});

test('private and moderated posts cannot consume OCR or enter review via a hashtag',async()=>{
  const {moderation,meta,state}=gapInputs();
  moderation.blockedUrls=[post().url,{url:'https://m.instagram.com/_u/moderated/'}];
  meta.accountRetryAfter.paused=ago(-1);
  state.sources['profile:later']={retryAt:ago(-2)};
  const rows=[{}, {owner:{isPrivate:true}}, {ownerUsername:'moderated'}, {ownerUsername:'paused'}, {ownerUsername:'later'}]
    .map((props,i)=>post({displayUrl:'https://s.cdninstagram.com/example.jpg',
      url:i ? 'https://www.instagram.com/p/Hidden'+i+'/' : post().url, ...props}));
  const result=await processDiscoveryItems(rows,{now,moderation,meta,state,ocr:async()=>{throw Error('must not fetch')}});
  assert.equal(result.report.ocrCalls,0);
  assert.deepEqual(result.report.candidateAudit.map(a=>a.reason).sort(),['moderation-blocked-post','moderation-blocked-post',
    'private-or-blocked-account','source-unavailable','source-unavailable']);
  assert.ok(result.report.candidateAudit.every(a=>!a.url && !a.key && !a.ownerUsername));
  assert.deepEqual(result.deals,[]);
});

test('one-time profile repair uses one full remaining reservation but only two verified profiles and one cent', () => {
  const verified = { kind: 'profile', key: 'profile:cafe', username: 'cafe', url: 'https://www.instagram.com/cafe/', verifiedMerchant: true };
  assert.deepEqual(actorBounds([verified], 'profile-test'), { cap: .01, maxItems: 1, perSource: 1 });
  for (const group of [[], [verified, verified, verified], [{ ...verified, verifiedMerchant: false }],
    [{ ...verified, url: 'https://www.instagram.com/other/' }], [{ kind: 'hashtag' }]])
    assert.throws(() => actorBounds(group, 'profile-test'));
  const s = { ...emptyState(), reservations: [{ key: 'previous', at: now.toISOString(), capUsd: .075 }] };
  assert.equal(reservationReason(s, budget, 'new', now, 'scan'), 'minimum-six-hour-spacing');
  assert.equal(reservationReason(s, budget, 'new', now, 'profile-test'), '');
  assert.equal(reservationReason(s, { ...budget, runCapUsd: .01 }, 'new', now, 'profile-test'), 'invalid-validation-cap');
  assert.equal(reservationReason({ ...s, profileValidationReservedAt: now.toISOString() }, budget, 'new', now, 'profile-test'), 'profile-validation-already-reserved');
  assert.equal(reservationReason({ ...s, retryAt: new Date(+now + DAY).toISOString() }, budget, 'new', now, 'profile-test'), 'channel-cooldown');
  s.reservations.push({ key: 'second', at: now.toISOString(), capUsd: .075 });
  assert.equal(reservationReason(s, budget, 'third', now, 'profile-test'), 'daily-budget-reserved');
});
test('eight search slots rotate fairly in two batches and retain offer-led seeds', () => {
  assert.equal(TAGS.length, 8);
  assert.ok(TAGS.includes('gratiswien'));
  assert.ok(TAGS.includes('neueroeffnungwien'));
  assert.ok(TAGS.includes('wienkaffee'));
  assert.equal(selectDiscoverySources(discoverySources(), emptyState(), now).length, 4);
  const state = emptyState(), visited = new Set();
  for (let i = 0; i < 2; i++) {
    for (const source of selectDiscoverySources(discoverySources(), state, now)) {
      visited.add(source.key);
      state.sources[source.key] = { lastAttemptAt: now.toISOString() };
    }
  }
  assert.equal(visited.size, 8);
});
test('reservations prevent duplicate retries, close spacing and exceeding free envelope', () => {
  assert.equal(reservationReason(emptyState(), budget, '1', now), '');
  const state = emptyState();
  state.reservations.push({ key: '1', capUsd: RUN_CAP_USD, at: '2026-10-22T10:00:00Z' });
  assert.equal(reservationReason(state, budget, '1', now), 'workflow-already-reserved');
  assert.equal(reservationReason(state, budget, '2', new Date('2026-10-22T11:00:00Z')), 'minimum-six-hour-spacing');
  state.reservations.push({ key: '2', capUsd: RUN_CAP_USD, at: '2026-10-22T01:00:00Z' });
  assert.equal(reservationReason(state, budget, '3', now), 'daily-budget-reserved');
  state.reservations = [{ key: 'old', capUsd: 4.6, at: '2026-10-20T01:00:00Z' }];
  assert.equal(reservationReason(state, budget, '3', now), 'cycle-budget-reserved');
  state.reservations[0].capUsd = 'broken';
  assert.equal(reservationReason(state, budget, '3', now), 'invalid-budget-ledger');
});
test('one-time hashtag validation stays inside existing budgets without changing scan cadence', () => {
  const state = emptyState();
  state.reservations.push({ key: 'old', capUsd: .04, at: now.toISOString() });
  const validation = { ...budget, runCapUsd: .01 };
  assert.equal(reservationReason(state, validation, 'new', now, 'hashtag-test'), '');
  assert.equal(reservationReason(state, budget, 'new', now), 'minimum-six-hour-spacing');
  assert.equal(reservationReason(state, budget, 'new', now, 'hashtag-test'), 'invalid-validation-cap');
  state.hashtagValidationReservedAt = now.toISOString();
  assert.equal(reservationReason(state, validation, 'new', now, 'hashtag-test'), 'hashtag-validation-already-reserved');
  delete state.hashtagValidationReservedAt;
  state.reservations[0].capUsd = .15;
  assert.equal(reservationReason(state, validation, 'new', now, 'hashtag-test'), 'daily-budget-reserved');
  state.reservations[0] = { key: 'old', capUsd: 4.65, at: '2026-10-20T10:00:00Z' };
  assert.equal(reservationReason(state, validation, 'new', now, 'hashtag-test'), 'cycle-budget-reserved');
  state.retryAt = new Date(+now + DAY).toISOString();
  assert.equal(reservationReason(state, validation, 'new', now, 'hashtag-test'), 'channel-cooldown');
});
test('bounded actor input and one charged start, terminal polling and dataset cap', async () => {
  const calls = [];
  let clock = +now;
  const sources = [{ kind: 'profile', url: 'https://www.instagram.com/cafe_example/' }];
  const client = { preflight: freePreflight, request: async (url, options) => {
    calls.push({ url, options });
    if (options?.method === 'POST') return { id: 'run123', status: 'RUNNING' };
    if (url.includes('/actor-runs/')) return { id: 'run123', status: 'SUCCEEDED', defaultDatasetId: 'dataset123', usageTotalUsd: .027 };
    return Array.from({ length: 12 }, () => post());
  } };
  const result = await runBoundedActor(client, sources, { now: () => new Date(clock), sleep: async ms => { clock += ms; } });
  assert.equal(result.items.length, 1);
  assert.equal(calls.filter(c => c.options?.method === 'POST').length, 1);
  assert.match(calls[0].url, /timeout=600&memory=512&maxItems=1&maxTotalChargeUsd=0.0625/);
  assert.deepEqual(calls[0].options.body, actorInput(sources, now));
});
test('missing or foreign provider build and paid account cannot start an Actor', async () => {
  for (const change of [
    x => { x.actor.name = 'different-actor'; },
    x => { x.actor.isPublic = false; },
    x => { x.actor.username = 'different-owner'; },
    x => { delete x.actor.taggedBuilds.latest; },
    x => { x.actor.taggedBuilds.latest.buildNumber = '1.2.3&maxItems=999'; },
    x => { x.user.plan.tier = 'STARTER'; },
  ]) {
    let starts = 0;
    const result = await collectDiscoveryBatches({
      preflight: async actor => { const x = await freePreflight(actor); change(x); return x; },
      request: async () => { starts++; throw Error('unexpected start'); },
    }, [{ kind: 'profile', key: 'profile:cafe', url: 'https://www.instagram.com/cafe/' }], { now: () => now });
    assert.equal(starts, 0);
    assert.equal(result.errors.length, 1);
  }
});
test('ambiguous start is never retried; polling deadline aborts bounded actor', async () => {
  let count = 0;
  const sources = [{ kind: 'profile', url: 'https://www.instagram.com/test/' }];
  await assert.rejects(runBoundedActor({ preflight: freePreflight, request: async () => { count++; throw new Error('uncertain'); } }, sources, { now: () => now }));
  assert.equal(count, 1);
  let clock = +now, aborted = false;
  await assert.rejects(runBoundedActor({ preflight: freePreflight, request: async url => {
    if (url.endsWith('/abort')) aborted = true;
    return { id: 'run123', status: 'RUNNING' };
  } }, sources, { now: () => new Date(clock), sleep: async () => { clock += 120_000; } }), /deadline/);
  assert.equal(aborted, true);
});
test('dedicated hashtag actor gets hashtag input and both actors share the .075 ceiling', async () => {
  const starts = [], checked = [];
  const sources = [{ kind: 'profile', key: 'profile:cafe', url: 'https://www.instagram.com/cafe/' },
    { kind: 'hashtag', key: 'hashtag:wienfood', url: 'https://www.instagram.com/explore/tags/wienfood/' }];
  const client = {
    preflight: async actor => {
      checked.push(actor);
      return freePreflight(actor);
    },
    request: async (route, options) => {
      if (options?.method === 'POST') {
        starts.push({ route, body: options.body });
        return { id: `run${starts.length}`, status: 'SUCCEEDED', defaultDatasetId: `data${starts.length}` };
      }
      return [post()];
    },
  };
  const result = await collectDiscoveryBatches(client, sources, { now: () => now });
  assert.equal(starts.length, 2);
  assert.equal(result.errors.length, 0);
  assert.deepEqual(checked, ['apify~instagram-scraper', 'apify~instagram-hashtag-scraper']);
  assert.deepEqual(starts[1].body, { hashtags: ['wienfood'], resultsType: 'posts', resultsLimit: 1, keywordSearch: false });
  const total = starts.reduce((sum, call) => sum + Number(new URL(`https://api.apify.com${call.route}`).searchParams.get('maxTotalChargeUsd')), 0);
  assert.equal(total, RUN_CAP_USD);
  const oldRequest = client.request;
  client.request = async (route, options) => {
    if (route.includes('instagram-hashtag-scraper/runs')) throw new Error('actor-failed');
    return oldRequest(route, options);
  };
  const partial = await collectDiscoveryBatches(client, sources, { now: () => now });
  assert.equal(partial.items.length, 1);
  assert.equal(partial.errors.length, 1);
  assert.equal(partial.failedSources.has('hashtag:wienfood'), true);
  client.preflight = async () => { throw Object.assign(new Error('apify-http-429'), { httpStatus: 429 }); };
  const paused = await collectDiscoveryBatches(client, sources, { now: () => now });
  assert.equal(paused.runs.length, 0);
  assert.ok(Date.parse(paused.retryAt) >= +now + DAY);
});

test('forbidden start reports the exact stage and never switches to another actor', async () => {
  const sources = [{ kind: 'profile', key: 'profile:cafe', url: 'https://www.instagram.com/cafe/' },
    { kind: 'hashtag', key: 'hashtag:wienfood', url: 'https://www.instagram.com/explore/tags/wienfood/' }];
  const calls = [];
  const client = {
    preflight: async actor => {
      calls.push(actor);
      return freePreflight(actor);
    },
    request: async (route, options) => {
      calls.push(options.method);
      throw Object.assign(new Error('apify-http-403'), {
        httpStatus: 403, operation: 'actor-start', providerType: 'missing-actor-rights',
        retryAt: new Date(+now + 2 * DAY).toISOString(),
      });
    },
  };
  const result = await collectDiscoveryBatches(client, sources, { now: () => now });
  assert.deepEqual(calls, ['apify~instagram-scraper', 'POST']);
  assert.deepEqual(result.errors, [{
    kind: 'profile', reason: 'apify-http-403', httpStatus: 403,
    operation: 'actor-start', providerType: 'missing-actor-rights',
  }]);
  assert.equal(result.retryAt, new Date(+now + 2 * DAY).toISOString());
  assert.deepEqual([...result.attemptedSources], ['profile:cafe']);
});

test('a missing provider build never attributes a lookup or a new cooldown to an unvisited profile', async () => {
  const s = { kind: 'profile', key: 'profile:restaurant', username: 'restaurant', url: 'https://www.instagram.com/restaurant/' };
  const result = await collectDiscoveryBatches({ preflight: freePreflight, request: async () => {
    throw Object.assign(Error('apify-http-403'), { httpStatus: 403, providerType: 'build-not-found', operation: 'actor-start', retryAfterStatus: 'absent' });
  } }, [s], { now: () => now });
  assert.equal(result.attemptedSources.size, 0);
  assert.equal(result.failedSources.size, 0);
  assert.equal(result.errors[0].providerType, 'build-not-found');
  assert.equal(result.retryAt, new Date(+now + DAY).toISOString());
});
test('only a first documented rate limit without Retry-After uses six hours', async () => {
  const sources = [{ kind: 'hashtag', key: 'hashtag:wienfood', url: 'https://www.instagram.com/explore/tags/wienfood/' }];
  const rateLimit = { httpStatus: 429, providerType: 'rate-limit-exceeded', retryAfterStatus: 'absent' };
  for (const [details, previousCooldown, wait] of [
    [rateLimit, null, DAY / 4],
    [rateLimit, { httpStatus: 429 }, DAY],
    [{ ...rateLimit, retryAfterStatus: 'invalid' }, null, DAY],
    [{ ...rateLimit, retryAfterStatus: undefined }, null, DAY],
    [{ ...rateLimit, providerType: undefined }, null, DAY],
    [{ ...rateLimit, httpStatus: 403 }, null, DAY],
    [{ ...rateLimit, httpStatus: 401 }, null, DAY],
    [{ ...rateLimit, uncertainStart: true }, null, DAY],
    [{ ...rateLimit, retryAfterStatus: 'valid', retryAt: new Date(+now + 2 * DAY).toISOString() }, null, 2 * DAY],
  ]) {
    let calls = 0;
    const result = await collectDiscoveryBatches({
      preflight: async () => { calls++; throw Object.assign(new Error('apify-request-blocked'), details); },
    }, sources, { now: () => now, previousCooldown });
    assert.equal(calls, 1);
    assert.equal(Date.parse(result.retryAt), +now + wait);
    assert.equal(result.cooldown.retryAfterStatus, details.retryAfterStatus);
    assert.equal(result.cooldown.until, result.retryAt);
    const outcomes = history => discoverySourceOutcomes(sources, [], history, result.failedSources, now,
      result.cooldown, result.cooldownSources)['hashtag:wienfood'];
    assert.equal(Date.parse(outcomes({}).retryAt), +now + wait);
    assert.ok(Date.parse(outcomes({ 'hashtag:wienfood': { consecutiveFailures: 1 } }).retryAt) >= +now + 2 * DAY);
  }
  const oldState = { ...emptyState(), retryAt: new Date(+now + 5 * DAY).toISOString() };
  assert.equal(reservationReason(oldState, budget, 'next', now), 'channel-cooldown');
});
test('concrete coffee BOGO is evidenced, not automatically published or fake voted', () => {
  const { deal } = classifyDiscoveryPost(post(), { now });
  assert.ok(deal);
  assert.equal(deal.type, 'bogo');
  assert.equal(deal.votes, 0);
  assert.equal(deal.reviewRequired, true);
  assert.equal(deal.expires, '2026-10-22T21:59:59.999Z');
  assert.ok(deal.qualityScore >= 85);
});
test('German inflection in the supplied free-sample example retains original evidence', () => {
  const caption = 'Gratis Probe unseres neuen veganen Burgers in Wien';
  const { deal } = classifyDiscoveryPost(post({ caption }), { now });
  assert.ok(deal);
  assert.equal(deal.type, 'gratis');
  assert.match(deal.description, /Burgers/);
});
test('alcohol, mixed alcohol, giveaways, ordinary meals, negations and nonfood are excluded', () => {
  for (const caption of [
    'Wien: Weinverkostung 20% Rabatt', 'Wien: Gratis Burger und Bier!',
    'Wien: Kaffee gratis! Gewinnspiel: markiere Freunde!', 'Wien: Leckere Pizza heute!',
    'Wien: Kein gratis Kaffee.', 'Wien: Gratis Lieferung auf Pizza.',
    'Wien: Kein 1+1 auf Kaffee.',
    'Wien: Kaffeemaschine 20% Rabatt', 'Gratis Burger in Graz #viennafood',
  ]) assert.equal(classifyDiscoveryPost(post({ caption, locationName: '' }), { now }).deal, null, caption);
});
test('dietary-free or free WiFi does not turn a priced offer into free food', () => {
  for (const caption of ['Wien: Gluten-free Pizza 20% Rabatt.', 'Wien: Pizza 20% Rabatt. Free WiFi!']) {
    assert.equal(classifyDiscoveryPost(post({ caption }), { now }).deal.type, 'rabatt');
  }
});
test('missing/stale/future dates and expired offers cannot be refreshed by crawling', () => {
  for (const raw of [post({ timestamp: '' }), post({ timestamp: '2026-10-10' }), post({ timestamp: '2026-11-01' }),
    post({ timestamp: '2026-10-21', caption: 'Wien: Nur heute Kaffee gratis!' }),
    post({ caption: 'Wien: Kaffee gratis am 21.10.2026!' })]) {
    assert.equal(classifyDiscoveryPost(raw, { now }).deal, null, JSON.stringify(raw));
  }
});
test('hashtag or unverified discovery profile alone is not Vienna proof', () => {
  const raw = post({ locationName: '', caption: 'Kaffee gratis! #wien #viennafood' });
  assert.equal(classifyDiscoveryPost(raw, { now }).rejectReason, 'missing-vienna-evidence');
  const registry = { accounts: [{ username: 'cafe_example', accountType: 'merchant', viennaVerified: true }] };
  assert.ok(classifyDiscoveryPost(raw, { now, registry }).deal);
  assert.equal(classifyDiscoveryPost({ ...raw, locationName: 'Graz' }, { now, registry }).deal, null);
  assert.equal(classifyDiscoveryPost(post({ caption: 'Gratis Kaffee in Berlin', locationName: 'Wien' }), { now, registry }).deal, null);
});
test('OCR adds evidence while caption, conditions and actual publication date survive', () => {
  const raw = post({ caption: 'Unsere Aktion in Wien.' });
  const result = classifyDiscoveryPost(raw, { now, ocrText: '1+1 Pizza mit Gutschein. Nur fuer die ersten 20 Kunden.' });
  assert.ok(result.deal);
  assert.equal(result.deal.originalCaption, raw.caption);
  assert.match(result.deal.description, /ersten 20/);
  assert.equal(Date.parse(result.deal.sourcePublishedAt), Date.parse(raw.timestamp));
  assert.equal(classifyDiscoveryPost(raw, { now, ocrText: 'Gratis Pizza und Wein' }).deal, null);
});
test('gallery-only assets contribute evidence once, respecting path, access and completeness checks', async () => {
  const first='https://s.cdninstagram.com/a.jpg', last='https://s.cdninstagram.com/b.jpg';
  const raw=post({type:'Sidecar',caption:'Unsere Aktion in Wien.',displayUrl:first,
    images:[first+'?signed=1','https://foreign.invalid/unsafe.jpg',last]});
  const calls=[];
  const ocr=async item=>{
    calls.push(item.displayUrl);
    return {ocrText:item.displayUrl===last?'1+1 Pizza mit Gutschein. Nur fuer die ersten 20 Kunden.':'Wien'};
  };
  const result=await processDiscoveryItems([raw],{now,ocr});
  assert.deepEqual(calls,[first,last]);
  assert.equal(result.report.freshAcceptedDeals,1);
  assert.match(result.deals[0].description,/ersten 20/);
  assert.doesNotMatch(JSON.stringify(result.deals),/cdninstagram/);
  const blank=await processDiscoveryItems([raw],{now,ocr:async()=>({ocrText:'Wien'})});
  assert.equal(blank.report.candidateAudit[0].reason,'ocr-gallery-incomplete');
  const work=collectorState('apify-discovery',null,{now});
  await processDiscoveryItems([raw],{now,work,allowMedia:false,ocr});
  const held=await processDiscoveryItems([{...raw,childPosts:[{isPrivate:true,displayUrl:last}]}],{now,work,ocr});
  assert.equal(held.report.candidateAudit[0].reason,'private-or-blocked-account');
  assert.deepEqual(calls,[first,last]);
});
test('a deferred gallery keeps its first slot and a single-image offer can still finish', async () => {
  const work=collectorState('apify-discovery',null,{now});
  const images=Array.from({length:9},(_,i)=>`https://s.cdninstagram.com/slide${i}.jpg`);
  const gallery=post({caption:'Unser Mittagstisch in Wien',childPosts:images.map(displayUrl=>({displayUrl}))});
  const fresh=post({url:'https://www.instagram.com/p/QuickCoffee/',displayUrl:'https://s.cdninstagram.com/fresh.jpg'});
  const calls=[];
  const ocr=async item=>{ calls.push(item.displayUrl);return {ocrText:'Wien'}; };
  await processDiscoveryItems([gallery],{now,work,allowMedia:false,ocr});
  assert.equal(calls.length,0);
  const result=await processDiscoveryItems([fresh],{now,work,ocr});
  assert.deepEqual(calls,[...images.slice(0,7),fresh.displayUrl]);
  assert.equal(result.report.freshAcceptedDeals,1);
  assert.equal(result.report.candidateAudit[0].reason,'ocr-deferred');
  await processDiscoveryItems([],{now,work,ocr});
  assert.deepEqual(calls.slice(8),images.slice(7));
});
test('media fetch is CDN-only, image-only, no redirects or access-error retries', async () => {
  for (const url of ['http://s.cdninstagram.com/a', 'https://127.0.0.1/a', 'https://cdninstagram.com.evil.test/a', 'https://a:b@s.fbcdn.net/a']) assert.equal(safeMediaUrl(url), '');
  const url = 'https://s.cdninstagram.com/image.jpg';
  for (const status of [302, 403, 429]) {
    let calls = 0;
    await assert.rejects(restrictedMediaFetch(async (_url, options) => {
      calls++; assert.equal(options.redirect, 'manual'); return new Response('', { status });
    })(url, {}), /media-refused/);
    assert.equal(calls, 1);
  }
});
test('canonical duplicates, fingerprint cursors and OCR limits avoid repeated work', async () => {
  let calls = 0;
  const ocr = async () => { calls++; return { ocrText: '', errors: [] }; };
  const raw = post({ displayUrl: 'https://s.cdninstagram.com/image.jpg?sig=abc' });
  assert.equal(postFingerprint(raw), postFingerprint({ ...raw, displayUrl: 'https://s.cdninstagram.com/image.jpg?sig=def' }));
  const first = await processDiscoveryItems([raw, raw], { now, ocr });
  assert.equal(calls, 1); assert.equal(first.deals.length, 1); assert.equal(first.report.duplicatePosts, 1);
  const second = await processDiscoveryItems([raw], { now, ocr, state: { seen: first.seen }, previous: first.deals });
  assert.equal(calls, 1); assert.equal(second.report.unchangedPosts, 1); assert.equal(second.report.freshAcceptedDeals, 0);
  assert.equal(second.deals.length, 1);
  const known = await processDiscoveryItems([raw], { now, ocr, knownPostKeys: new Set([postIdentity(raw)]) });
  assert.equal(known.deals.length, 0); assert.equal(calls, 1);
  calls = 0;
  await processDiscoveryItems(Array.from({ length: 10 }, (_, i) => ({ ...raw, url: `https://www.instagram.com/p/Test${i}/` })), { now, ocr });
  assert.equal(calls, LIMITS.ocrPosts);
});
test('bounded OCR prioritizes concrete offers over ordinary posts even when they arrive last', async () => {
  const raws = Array.from({ length: 10 }, (_, i) => post({
    url: `https://www.instagram.com/p/OcrOrder${i}/`, caption: 'Leckere Pizza in Wien.',
    displayUrl: 'https://s.cdninstagram.com/image.jpg',
  }));
  raws[9].caption = 'Wien: 1+1 Kaffee mit Gutschein. Details auf dem Bild.';
  const calls = [];
  const result = await processDiscoveryItems(raws, { now, ocr: async raw => {
    calls.push(raw.url); return { ocrText: 'Nur fuer die ersten 20 Kunden.', errors: [] };
  } });
  assert.equal(calls[0], raws[9].url);
  assert.equal(calls.length, LIMITS.ocrPosts);
  assert.match(result.deals[0].description, /ersten 20/);
  assert.equal(result.report.candidateAudit.find(a => a.url === raws[9].url).ocrDeferred, false);
});
test('foreign destinations and blocked sources never consume limited OCR slots', async () => {
  const image = 'https://s.cdninstagram.com/image.jpg';
  const raws = [post({ caption: 'Gratis Kaffee in Berlin', locationName: 'Wien', displayUrl: image }),
    post({ url: 'https://www.instagram.com/p/Blocked1/', ownerUsername: 'blocked', displayUrl: image })];
  let calls = 0;
  const result = await processDiscoveryItems(raws, { now,
    registry: { accounts: [{ username: 'blocked', blockedByModeration: true }] },
    ocr: async () => { calls++; return { ocrText: '', errors: [] }; } });
  assert.equal(calls, 0);
  assert.equal(result.deals.length, 0);
  assert.ok(result.report.candidateAudit.some(a => a.reason === 'non-vienna-offer-text'));
  assert.ok(result.report.candidateAudit.some(a => a.reason === 'moderation-blocked-account'));
});
test('our own reposts cannot become new independent deal evidence through hashtags', async () => {
  let calls = 0;
  const result = await processDiscoveryItems([post({ ownerUsername: 'FreeFinder.AT',
    displayUrl: 'https://s.cdninstagram.com/image.jpg' })], { now, ocr: async () => { calls++; return { ocrText: '', errors: [] }; } });
  assert.equal(result.deals.length, 0);
  assert.equal(calls, 0);
  assert.equal(result.report.candidateAudit[0].reason, 'own-promotional-repost');
});
test('changed expired caption removes pending item; incomplete OCR retries, source errors retain pending', async () => {
  const raw = post({ displayUrl: 'https://s.cdninstagram.com/image.jpg' });
  const first = await processDiscoveryItems([raw], { now });
  assert.equal(first.seen[postIdentity(raw)].ocrIncomplete, true);
  assert.equal(first.report.openMedia,1);
  assert.equal(first.report.candidateAudit[0].status,'pending');
  const verified=await processDiscoveryItems([raw],{now,ocr:async()=>({ocrText:'',errors:[]})});
  const failed = await processDiscoveryItems([{ error: 'private-account' }], { now, previous: verified.deals });
  assert.equal(failed.report.providerErrors, 1); assert.equal(failed.deals.length, 1);
  const changed = await processDiscoveryItems([{ ...raw, caption: 'Wien: Kaffee gratis am 20.10.2026!' }], { now, previous: verified.deals });
  assert.equal(changed.deals.length, 0);
});
test('empty and missing sources are attributed and pause without fabricating healthy coverage', async () => {
  const sources = [
    { key: 'profile:empty', kind: 'profile', username: 'empty', url: 'https://www.instagram.com/empty/' },
    { key: 'profile:gone', kind: 'profile', username: 'gone', url: 'https://www.instagram.com/gone/' },
    { key: 'hashtag:oldfood', kind: 'hashtag', url: 'https://www.instagram.com/explore/tags/oldfood/' },
  ];
  const items = [{ error: 'no_items', inputUrl: sources[0].url },
    { error: 'not_found', url: sources[1].url },
    post({ inputUrl: sources[2].url, timestamp: '2026-09-01T09:00:00Z' })];
  const first = discoverySourceOutcomes(sources, items, {}, new Set(), now);
  assert.equal(first['profile:empty'].status, 'no-items');
  assert.equal(first['profile:gone'].status, 'not-found');
  assert.equal(first['hashtag:oldfood'].status, 'stale-results');
  assert.equal(first['profile:empty'].retryAt, new Date(+now + 2 * DAY).toISOString());
  assert.equal(first['profile:gone'].retryAt, new Date(+now + 30 * DAY).toISOString());
  assert.equal(selectDiscoverySources(sources, { sources: first }, new Date(+now + DAY)).length, 0);
  const processed = await processDiscoveryItems(items, { now });
  assert.equal(processed.report.providerErrors, 1);
  assert.equal(processed.report.emptySourceRecords, 1);
  assert.equal(processed.deals.length, 0);
  const again = discoverySourceOutcomes(sources, items, first, new Set(), new Date(+now + 2 * DAY));
  assert.equal(again['profile:empty'].consecutiveEmpty, 2);
  assert.equal(again['profile:empty'].retryAt, new Date(+now + 6 * DAY).toISOString());
  const recovery = discoverySourceOutcomes([sources[0]], [post({ ownerUsername: 'empty', inputUrl: sources[0].url })], again, new Set(), now);
  assert.equal(recovery['profile:empty'].status, 'posts-returned');
  assert.equal(recovery['profile:empty'].consecutiveEmpty, 0);
  assert.equal(recovery['profile:empty'].retryAt, '');
});
test('source attribution rejects lookalikes and never retries an unavailable batch early', () => {
  const source = { key: 'profile:cafe', kind: 'profile', username: 'cafe', url: 'https://www.instagram.com/cafe/' };
  const result = discoverySourceOutcomes([source], [{ error: 'not_found', url: 'https://instagram.com.evil.test/cafe/' }], {}, new Set(), now);
  assert.equal(result[source.key].status, 'no-attributed-results');
  const failed = discoverySourceOutcomes([source], [], {}, new Set([source.key]), now);
  assert.equal(failed[source.key].status, 'failed');
  assert(Date.parse(failed[source.key].retryAt) >= +now + DAY);
});
test('unknown expiry is anchored to post date, no TTL refresh; content clones dedupe', () => {
  const raw = post({ caption: 'Wien: Kaffee gratis!' });
  const a = classifyDiscoveryPost(raw, { now }).deal;
  const b = classifyDiscoveryPost({ ...raw, url: 'https://www.instagram.com/p/Different1/' }, { now }).deal;
  assert.equal(a.expires, '2026-10-25T09:00:00.000Z');
  assert.equal(mergeDiscoveryPending([a], [b], [], now).length, 1);
  assert.equal(mergeDiscoveryPending([a], [], [], new Date('2026-10-26')).length, 0);
});
test('workflow separates secrets, persists reservation before start, keeps manual approval and fixed cadence', () => {
  const workflow = fs.readFileSync('.github/workflows/apify-discovery.yml', 'utf8');
  assert.ok(workflow.indexOf('Reserve bounded') < workflow.indexOf('Persist reservation'));
  assert.ok(workflow.indexOf('Persist reservation') < workflow.indexOf('apify-food-discovery.js --run'));
  assert.match(workflow, /APIFY_2_DISCOVERY_ENABLED/);
  assert.match(workflow, /25 5,17 \* \* \*/);
  assert.doesNotMatch(workflow, /SLACK_BOT_TOKEN|OPENAI_API_KEY|SCRAPINGBEE/);
  assert.doesNotMatch(fs.readFileSync('.github/workflows/daily-digest.yml', 'utf8'), /Apify 2 Vienna Food Discovery/);
  assert.match(fs.readFileSync('scraper/slack-notify.js', 'utf8'), /file\.startsWith\('deals-pending-'\)/);
});
test('health separates fresh accepted candidates from retained queue and source failures', () => {
  const health = pipelineHealthReport({ generatedAt: now.toISOString(), status: 'partial', fetchedRecords: 5,
    freshAcceptedDeals: 0, pendingDeals: 8, providerErrors: 1 });
  assert.equal(health.status, 'completed-with-errors');
  assert.equal(health.counts.acceptedDeals, 0);
  assert.equal(health.diagnostics.pendingDeals, 8);
  assert.equal(health.diagnostics.providerErrors, 1);
});
