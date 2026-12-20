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

test('equally ranked arrivals and reorder do not reshuffle the three chosen merchants', () => {
  const first = rotate([offer('a'),offer('b',{brand: 'Pizzéria A'}), ...pool]);
  assert.equal(first.state.picks.length, 3);
  assert.equal(new Set(first.state.picks.map(p => p.merchant)).size, 3);
  assert.deepEqual(rotate(first.deals, first.state), first);
  const next = rotate([offer('new'), ...first.deals.toReversed()], first.state);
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

const fresh = (id, fields = {}) => offer(id, { approvedAt: now.toISOString(), ...fields });

test('a better new approval enters the same day, preserving all ordinary feed data', () => {
  const start = rotate(pool);
  const incoming = [fresh('new'), ...start.deals.toReversed()];
  const copy = structuredClone(incoming);
  const next = rotate(incoming, start.state);
  assert.equal(ids(next)[0], 'new');
  assert.equal(ids(next).filter(id => ids(start).includes(id)).length, 2);
  assert.deepEqual(incoming, copy);
  const strip = rows => rows.map(({pinnedRank,feedRotationRank,...rest}) => rest);
  assert.deepEqual(strip(next.deals), strip(incoming));
  assert.deepEqual(rotate(next.deals, next.state), next);
  assert.deepEqual(rotate(next.deals.toReversed(),next.state).state,next.state);
  const removed = rotate(next.deals.filter(d => d.id !== 'new'),next.state);
  const back = rotate([fresh('new'), ...removed.deals],removed.state);
  assert.equal(ids(back)[0],'new');
  assert.equal(back.state.recent.filter(p => p.id==='new').length,1);
});

test('first publication beats a retouched old deal and an unseen old shop', () => {
  const [a,b] = [fresh('first'),fresh('retouched', {title:'Pizza gratis', updatedAt:now.toISOString(),
    pipelineLifecycle:{ manualDecision:'approved', publishedAt:'2026-09-10T09:00:00Z' }})];
  const old = rotate([offer('old', {brand:a.brand})],empty,new Date(+now-86400000));
  assert.equal(ids(rotate([b,...pool,a],old.state))[0],'first');
  assert.equal(ids(rotate([b,offer('old-strong',{title:'Pizza gratis'}),a]))[0],'first');
});

test('high value wins inside the new pool, with a penalty for a required purchase', () => {
  const rows = [fresh('family', {title:'Kinderspeise Pizza gratis bei Mitbestellung',type:'gratis'}),
    fresh('price', {title:'Pizza für 5,90 €',type:'rabatt'}),
    fresh('pair', {approvedAt:'2026-12-16T08:00:00Z'}),
    fresh('free', {title:'Pizza gratis',type:'gratis'})];
  assert.deepEqual(ids(rotate(rows)),['free','pair','price']);
  const before = rotate(rows.slice(1));
  assert.deepEqual(rotate([rows[0],...before.deals],before.state).state,before.state);
});

test('yesterday is a merchant rotation, a new flavour of an old deal cannot monopolise it', () => {
  let deals = [...pool,...['Latte','Espresso','Kaffee'].map(name=>offer(name,{
    brand:'Kaffeehaus',title:'Gratis '+name,type:'gratis',approvedAt:'2026-11-02T06:00:00Z'
  }))], state=empty, last;
  for(let i=0;i<8;i++){
    const result=rotate(deals,state,new Date(+now+i*86400000));
    const cafes=result.state.picks.filter(p=>p.merchant==='kaffeehaus');
    assert.ok(cafes.length<=1);
    assert.ok(!(last && cafes.length));
    last=cafes.length;
    ({deals,state}=result);
  }
});

test('Vienna calendar week of recency, including 25-hour autumn day, stays stable within a day', () => {
  const at=new Date('2026-10-30T22:57:00Z'); // Friday 23:57, after the clock change
  const weak=offer('recent',{title:'Pizza um 4,90 €',type:'rabatt',approvedAt:'2026-10-23T22:01:00Z'});
  const strong=offer('standby',{title:'Pizza gratis',type:'gratis',approvedAt:'2026-10-01T10:00:00Z'});
  assert.equal(ids(rotate([strong,weak],empty,at))[0],'recent');
  assert.equal(ids(rotate([strong,weak],empty,new Date('2026-10-30T23:00:00Z')))[0],'standby');
});

test('a new offer on hold, expired, locked, sponsored or otherwise unavailable cannot jump the queue', () => {
  const a=rotate(pool);
  const blocked=[{proOnly:true},{isProOnly:true},{requiresPro:true},{queueValidationBlocked:true},
    {hidden:true},{isAd:true},{isBusinessAdvertisement:true},{dateConfidence:'low'},
    {validUntil:'2026-12-16'},{validFrom:'2026-12-18'},{description:'nur samstags'},
    {description:'Nur bis 19:45 Uhr'}, {pipelineLifecycle:{manualDecision:'rejected'}}];
  const next=rotate([...a.deals,...blocked.map((fields,i)=>fresh('blocked'+i,fields))],a.state);
  assert.deepEqual(next.state,a.state);
});

test('only an actual larger pizza for the smaller price qualifies as a size upgrade in the feed', () => {
  const size=title=>fresh(title,{title,type:'rabatt'});
  const valid=size('Pizza-Aktion – 33 cm zum Preis von 26 cm, Mo–Do nur Abholung');
  const list=[valid, size('Pizza 22 cm zum Preis von 26 cm'),size('Pizza 22 cm zum Preis von 22 cm'),
    size('Pizza 33 cm zum Preis von 26 €')];
  assert.deepEqual(ids(rotate(list)),[valid.id]);
  assert.deepEqual(ids(rotate(list,empty,new Date('2026-12-20T13:00Z'))),[]);
  assert.deepEqual(rankDailyFeaturedDeals(list,now),[]);
  assert.deepEqual(rankWeeklyFeaturedDeals(list,now),[]);
});

test('three new leaders in one day all stay above old offers on the next day', () => {
  const cheap = fresh('cheap', {title:'Pizza um 4,90 €',type:'rabatt'});
  const pair = fresh('pair');
  const free = fresh('free', {title:'Pizza gratis',type:'gratis'});
  let result = rotate(pool);
  for (const deal of [cheap,pair,free]) {
    result = rotate([...result.deals,deal],result.state);
    assert.equal(ids(result)[0],deal.id);
  }
  const tomorrow = new Date(+now + 86400000);
  const next=rotate(result.deals,result.state,tomorrow);
  assert.deepEqual(ids(next),['pair','free','cheap']);
  assert.deepEqual(rotate(next.deals,next.state,tomorrow),next);
});

test('same-day ties keep their positions and a displaced incumbent wins a tie with an arrival', () => {
  const same = id => fresh(id,{approvedAt:'2026-12-17T17:00:00Z'});
  const initial=rotate([same('A'),same('B'),fresh('C',{title:'Pizza um 4,90 €',type:'rabatt'})]);
  const stable=rotate([...initial.deals, fresh('D'),fresh('E')],initial.state);
  assert.deepEqual(ids(stable),['A','B','D']);
  const better=rotate([...initial.deals, fresh('D'),fresh('X',{title:'Pizza gratis',type:'gratis'})],initial.state);
  assert.deepEqual(ids(better),['X','B','A']);
  assert.deepEqual(rotate(better.deals,better.state),better);
});
