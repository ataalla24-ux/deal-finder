import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rotateRecommendations } from './feed-rotation.mjs';
import { rankDailyFeaturedDeals, rankWeeklyFeaturedDeals } from '../scraper/daily-featured-policy.js';

const offer = (id, changes = {}) => ({ id, brand: 'Pizzeria ' + id, title: '1+1 Pizza gratis',
  description: 'Pizza zum Mitnehmen in Wien.', category: 'essen', type: 'bogo',
  dateConfidence: 'high', expiryKind: 'end', validUntil: '2027-12-31',
  pipelineLifecycle: { manualDecision: 'approved' }, ...changes });
const now = new Date('2026-12-17T19:00Z');
const empty = { version: 1, day: '', recent: [], picks: [] };
const pool = Array.from({ length: 10 }, (_,i) => offer(String(i)));
const ids = result => result.state.picks.map(p => p.id);
const rotate = (deals, state = empty, clock = now, featured = []) =>
  rotateRecommendations(deals, state, featured, clock);

test('same-day approvals and reorder do not reshuffle the three chosen merchants', () => {
  const first = rotate([offer('a'),offer('b',{brand: 'Pizzéria A'}), ...pool]);
  assert.equal(first.state.picks.length, 3);
  assert.equal(new Set(first.state.picks.map(p => p.merchant)).size, 3);
  assert.deepEqual(rotate(first.deals, first.state), first);
  const next = rotate([offer('new',{ approvedAt: now.toISOString() }), ...first.deals.toReversed()], first.state);
  assert.deepEqual(next.state, first.state);
  const missing = first.state.picks[1];
  const rest = first.deals.filter(d => d.id !== missing.id);
  const repaired = rotate(rest, first.state);
  assert.deepEqual([ids(repaired)[0],ids(repaired)[2]],[ids(first)[0],ids(first)[2]]);
  assert.ok(!ids(repaired).includes(missing.id));
});

test('Vienna midnight changes all three when alternatives exist, including both DST changes', () => {
  for (const midnight of ['2026-12-17T23:00Z','2027-03-28T22:00Z','2027-10-31T23:00Z']) {
    const next = new Date(midnight);
    const first = rotate(pool, empty, new Date(+next - 1));
    const second = rotate(first.deals, first.state, next);
    assert.ok(ids(second).every(id => !ids(first).includes(id)));
    assert.equal(second.deals.filter(d => d.pinnedRank).length, 3);
    assert.deepEqual(second.deals.map(({pinnedRank,feedRotationRank,...copy}) => copy),pool);
  }
});

test('limited supply still changes first place and never duplicates merchants', () => {
  let result = {deals:pool.slice(0,2),state:empty};
  for(let i=0;i<20;i++) {
    const previous = ids(result)[0];
    result = rotate(result.deals,result.state,new Date(+now+i*86400000));
    assert.equal(ids(result).length,2);
    assert.notEqual(ids(result)[0],previous);
    assert.ok(result.state.recent.length <= 16);
  }
});

test('excludes paid, featured, unverified, blocked, expired and wrong-day offers', () => {
  const blocked = [{isBusinessAdvertisement:true},{campaignId:'paid'},{isBusiness:true},
    {source:'Business-Anzeige'},{id:'merchant-123'},{expiryEstimated:true},{validFrom:'2026-12-18'},
    {validUntil:'2026-12-16'},{dateConfidence:'low'},{queueValidationBlocked:true},
    {description:'Nur montags'},{description:'bis 14:30 Uhr'},{pipelineLifecycle:{manualDecision:'rejected'}},
    {brand:'Pizzeria today'},{id:'week'},{liveEditedFields:['pinnedRank']}];
  const list = [...blocked.map((fields,i)=>offer(String(i),fields)),offer('ok')];
  assert.deepEqual(ids(rotate(list,empty,now,[{dealId:'today',brand:'Pizzeria today'},{dealId:'week'}])),['ok']);
});

test('owner edits always win and restored old recommendations cannot stay stuck', () => {
  const first = rotate(pool);
  const [a,b,c] = first.deals.filter(d=>d.pinnedRank);
  const edited = [{...a,liveEditedFields:['pinnedRank']},{...b,pinnedRank:1},
    {...c,validUntil:'2026-11-30'},offer('owner',{pinnedRank:9999})];
  const after = rotate(edited,empty);
  assert.deepEqual(after.deals.map(d=>d.pinnedRank), [a.pinnedRank,1,undefined,9999]);
  assert.equal(after.deals.some(d=>d.feedRotationRank),false);
  assert.deepEqual(ids(after),[]);
});

test('price-only suggestion does not qualify as a daily or weekly saving', () => {
  const list=[offer('fixed',{title:'Pizza für 5,90 €',type:'rabatt'})];
  assert.deepEqual(ids(rotate(list)),['fixed']);
  assert.deepEqual(rankDailyFeaturedDeals(list,now),[]);
  assert.deepEqual(rankWeeklyFeaturedDeals(list,now),[]);
});

test('if five merchants compete for three slots, avoid showing the same one three days in a row', () => {
  let result = {deals:pool.slice(0,5),state:empty};
  let yesterday = [], before = [];
  for (let i=0;i<15;i++) {
    result = rotate(result.deals,result.state,new Date(+now+i*86400000));
    assert(!ids(result).some(id => yesterday.includes(id) && before.includes(id)));
    before = yesterday;
    yesterday = ids(result);
  }
});
