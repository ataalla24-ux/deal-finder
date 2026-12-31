import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { rotateRecommendations, rotationPath, updateRecommendations } from './feed-rotation.mjs';
import { stampDealsFeedBundle } from './deals-feed-contract.mjs';
import { buildAppFeed } from './build-app-feed.mjs';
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
    assert.equal(second.state.picks.length, 3);
    assert.equal(new Set(second.deals.map(d => d.pinnedRank)).size, pool.length);
    assert.ok(second.deals.every(d => d.pinnedRank && d.pinnedRank === d.feedRotationRank));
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

test('hotel discounts with a restaurant extra stay in the feed, outside the food slots', () => {
  const hotel = fresh('hotel', {category:'reisen', title:'20 % auf Hotelaufenthalte 2027 in Wien',
    description:'Bei Direktbuchung gibt es zusätzlich ein Guthaben für das Restaurant.', type:'rabatt',
    pinnedRank:9997,feedRotationRank:9997});
  const result = rotate([hotel,...pool]);
  assert.equal(result.deals[0].pinnedRank,undefined);
  assert.equal(result.deals[0].title,hotel.title);
  assert.equal(ids(result).length,3);
  assert.ok(!ids(result).includes(hotel.id));
});

test('same photo with a different deal prefix cannot repeat across the featured and regular cards', () => {
  const photo = (id, hash) => 'https://freefinder.at/assets/approved-deal-photos/'+id+'-'+hash.repeat(64)+'.jpg';
  const deals = [fresh('a',{photoUrl:photo('01','a')}),fresh('b',{photoUrl:photo('02','a')}),
    fresh('c',{photoUrl:photo('03','b')}),fresh('day',{photoUrl:photo('04','b')}), ...pool];
  const result = rotate(deals,empty,now,[{dealId:'day'}]);
  assert.deepEqual(ids(result),['a','0','1']);
  assert.deepEqual(rotate(result.deals,result.state,now,[{dealId:'day'}]),result);
});

test('replaced weekly merchant stays out of automatic slots until the next Vienna week', () => {
  const deals = [fresh('another',{brand:'Same shop'}),offer('previous',{brand:'Same shop'}),...pool];
  const week = {week:'2026-12-14',dealId:'weekly',selectionHistory:[{week:'2026-12-14',dealId:'previous'}]};
  const result = rotate(deals,empty,now,[week]);
  assert.deepEqual(ids(result),['0','1','2']);
  const monday = rotate(result.deals,result.state,new Date('2026-12-20T23:01Z'),[{...week,week:'2026-12-21'}]);
  assert.equal(ids(monday)[0],'another');
});

test('switch up older standbys for two days if enough alternatives exist, keep fresh offers first', () => {
  const history = { ...empty, recent:[{day:'2026-12-15',id:'star',merchant:'pizzeriastar',first:true}] };
  const star = offer('star',{title:'Pizza gratis',type:'gratis'});
  assert.deepEqual(ids(rotate([star,...pool],history)),['0','1','2']);
  assert.equal(ids(rotate([star],history))[0],'star');
  assert.equal(ids(rotate([{...star,approvedAt:'2026-12-14T06:00:00Z'},...pool],history))[0],'star');
});

test('only automatic hot flags for undated organic food lapse after 30 days, without editing the offer', () => {
  const old = offer('coffee',{title:'Kaffee und Kuchen', category:'kaffee',hot:true,
    validUntil:'',expiryKind:'unknown',approvedAt:'2026-10-31T09:32:11Z',updatedAt:now.toISOString()});
  const protectedRows = [{pinnedRank:5},{liveEditedFields:['hot']},{slackEditedFields:['hot']},
    {isBusinessAdvertisement:true},{campaignId:'promo'},{isAd:true},{isSponsored:true},{category:'reisen'},
    {expires:'2026-12-31'},{validUntil:'2026-12-31'},{validOn:'2026-12-17'},{validity:{expiryDate:'2026-12-31'}},
    {approvedAt:undefined},{approvedAt:new Date(+now-30*86400000).toISOString()}]
    .map((fields,i)=>({...old,...fields,id:'keep'+i}));
  const deals = [old, ...protectedRows];
  const result = rotate(deals);
  assert.deepEqual(result.deals,[{...old,hot:false},...protectedRows]);
  assert.equal(old.hot,true);
  assert.deepEqual(rotate(result.deals,result.state),result);
});

test('app order uses real value, publication, Vienna deadlines and explicit owner edits', () => {
  const at = '2026-12-31T12:00:00Z';
  const food = (id, patch = {}) => ({id, title:'1+1 Pizza', type:'bogo', category:'essen', ...patch});
  const run = (rows, when = at) => rotate(rows, empty, new Date(when));
  const pins = (rows, when) => run(rows, when).deals.filter(d => d.pinnedRank)
    .sort((a,b) => a.pinnedRank - b.pinnedRank).map(d => d.id);
  const fresh = {pipelineLifecycle:{publishedAt:'2026-12-31T11:00:00Z'}};
  const old = {pipelineLifecycle:{publishedAt:'2026-10-20T11:00:00Z'}};
  const sampleRows = [food('old',old),food('new',fresh),food('today',{...old,validUntil:'2026-12-31'}),
    food('next',{...old,validUntil:'2027-01-01'}),food('far',{...old,validUntil:'2027-01-02'}),
    food('latte',{type:'gratis',title:'Gratis Latte',category:'kaffee'}),
    food('weak',{...fresh,validUntil:'2026-12-31',type:'rabatt',title:'10 % Rabatt',hot:true,isNew:true,priority:1}),
    food('new2',{...fresh,validUntil:'2026-12-31'})];
  const order = ['new2','today','new','next','latte','far','old'];
  assert.deepEqual(pins(sampleRows),order);
  assert.deepEqual(pins([...sampleRows].reverse()),order);
  assert.deepEqual(pins([food('a',{...old,publishedAt:fresh.pipelineLifecycle.publishedAt,isNew:true}),food('b',fresh)]),['b','a']);
  assert.deepEqual(pins([food('a',old),food('z',{...old,editedAt:at,updatedAt:at,createdAt:at,discoveredAt:at})]),['a','z']);
  assert.deepEqual(pins([food('a'),food('z',{publishedAt:'2027-01-01T10:00:00Z'})]),['a']);
  for (const category of ['kaffee','getränke','getraenke','essen','trinken','drinks','food'])
    assert.deepEqual(pins([food(category,{category})]),[category]);
  for (const category of ['reisen','kultur','fitness','shopping','kirche','fluege'])
    assert.deepEqual(pins([food(category,{category})]),[]);
  for (const patch of [{validFrom:'2027-01-01'},{validOn:'2027-01-01'},{validUntil:'2026-12-30'},
      {validFrom:'2026-12-31T14:00:00+01:00'}, {validUntil:'2026-12-31T11:59:59Z'},
      {validUntil:'2026-02-31'},{validOn:'2026-12-31',validUntil:'2027-01-01'},
      {title:'Gratis Pizza am 10.1.2027',type:'gratis'}, {title:'1+1 Pizza ab 1. Jänner 2027'},
      {description:'Nur bis 23.12.2026'}, {title:'1+1 Pizza erst ab 01.01.2027',validUntil:'2027-01-03'},
      {title:'Freitags 1+1 Burger'}, {title:'1+1 Pizza bis 11 Uhr'},
      {hidden:true},{status:'expired'},{validity:{status:'invalid'}},{isBusiness:true},
      {source:'Business-Anzeige'},{sponsored:true},{campaignId:'business'}, {proOnly:true},
      {queueValidationBlocked:true}, {isAd:true}, {approvalBlock:true}, {status:'rejected'}, {liveEditedFields:['pinnedRank']}]) {
    const x = food('x',patch);
    assert.deepEqual(pins([x]),[],JSON.stringify(patch));
    assert.equal(run([x]).deals.length,1);
  }
  for (const patch of [{expires:'2026-12-31T13:00:00Z'}, {validity:{expiryDate:'2026-12-31'}},
      {validUntil:'2026-12-31',expiryEstimated:true}, {validUntil:'2026-12-31',dateConfidence:'low'},
      {validUntil:'2026-12-31',expiresSource:'short-review-ttl'}, {validUntil:'2026-12-31',expiryKind:'review'},
      {validUntil:'2026-12-31',validity:{expirySource:'review-ttl'}}, {redemption:{reviewUntil:'2026-12-31'}}])
    assert.deepEqual(pins([food('z',patch),food('a')]),['a','z'],JSON.stringify(patch));
  for(const [time, end, boosted] of [
    ['2026-03-28T22:30:00Z','2026-03-29',true], // 23.5h, Vienna spring transition
    ['2026-10-24T21:30:00Z','2026-10-25',false], // 25.5h, autumn
    ['2026-12-31T23:00:00Z','2027-01-01',true],
    ['2026-12-31T22:59:59Z','2027-01-01',false],
    ['2026-12-31T12:00:00Z','2027-01-01T12:00:00Z',true],
    ['2026-12-31T12:00:00Z','2027-01-01T12:00:01Z',false],
  ]) {
    const ranked = pins([food('z',{validUntil:end}),food('a',{publishedAt:time})],time);
    assert.equal(ranked[0],boosted?'z':'a',time);
  }
  assert.deepEqual(pins([food('z',{validUntil:'2027-01-02T12:00:00Z'}),food('a')]),['z','a']);
  assert.deepEqual(pins([food('z',{validUntil:'2027-01-02T12:00:01Z'}),food('a')]),['a','z']);
  assert.deepEqual(pins([food('x',{validOn:'2026-12-31'})],'2026-12-31T23:00:00Z'),[]);
  assert.deepEqual(pins([food('x',{validOn:'2026-12-31'})],'2026-12-31T22:59:59Z'),['x']);
  const rankedTitles = titles => pins(titles.map(title => food(title,{title,type:'rabatt'})));
  for (const title of ['50 % Rabatt auf Pizza','1 + 1 Pasta','2 für 1 Burger','5,50 € statt 11,00 €','8 € Rabatt ab 16 €','30 % auf Getränke'])
    assert.deepEqual(rankedTitles([title]),[title],title);
  for (const title of ['2 für 1,99 €','nur 12 €','bis zu 80 % Rabatt','50 % auf die zweite Pizza','50 % Rabatt für das zweite Gericht',
      '1+1 Pizza ab 30 €','1+1 Menü nur bei Mindestbestellwert von 60 €','50 % auf jede zweite Pizza',
      '1+1 zum halben Preis','10 % Rabatt','20 € statt 10 €','30 € Rabatt ab 20 €','5 € Rabatt ab 100 €','1+1 Gewinnspiel','kein 1+1 Pizza'])
    assert.deepEqual(rankedTitles([title]),[],title);
  for (const title of ['Jedes zehnte Menü gratis','Gratis Pizza ab 20 €','Essen gratis zum Geburtstag',
      'Dazu ein Kaffee gratis','Gratis Kaffee zu einem Croissant','Kaffee gratis dazu','Gratis Cola bei jeder Bestellung',
      'Gratis Versand','Kaffee gratis beim Kauf eines Menüs','Kinderbuffet gratis in Begleitung','Gratis Kaffee zu jeder Pizza','Gratis Kaffee mit jedem Menü','Gratis WLAN','Kostenlose Lieferung'])
    assert.deepEqual(pins([food('bad',{title,type:'gratis'})]),[],title);
  assert.deepEqual(pins([food('a',{title:'30 % Rabatt',description:'Bis zu 30 % auf Pizza',type:'rabatt'}),
    food('b',{description:'Zwei Pizzen kosten 20 €. Einzeln kostet eine Pizza 10 €.'})]),[]);
  assert.deepEqual(pins([food('z',{validUntil:'2026-12-31',expirySource:'deal.reviewed-period'}),food('a')]),['z','a']);
  const mixed = [food('editor',{pinnedRank:15}),food('removed',{pinnedRank:9997,feedRotationRank:9997,validOn:'2026-01-01'}),
    food('override',{pinnedRank:9998,feedRotationRank:9998,slackEditedFields:['pinnedRank']}), food('auto'),food('zz')];
  const deepBefore=JSON.stringify(mixed),ranks=run(mixed).deals.map(d=>d.pinnedRank);
  assert.deepEqual(ranks,[15,undefined,9998,9999,undefined]);
  assert.equal(JSON.stringify(mixed),deepBefore);
  assert.deepEqual(pins([food('editor',{pinnedRank:9999}),food('auto')]),['editor']);
  const districts=Array.from({length:23},(_,i)=>food(String(i+1).padStart(2,'0'),{address:'Gasse 1, '+(1010+i*10)+' Wien'}));
  assert.deepEqual(pins(districts),districts.map(d=>d.id));
  assert.deepEqual(pins(districts.map((d,i)=>({...d,address:districts[22-i].address}))),pins(districts));
  assert.equal(pins(Array.from({length:70},(_,i)=>food('id'+i))).length,32);
  assert.deepEqual(pins([food('n',{title:'Gratis Kaffee, kein Mindestbestellwert',type:'gratis'})]),['n']);
  const again=run(sampleRows);
  assert.deepEqual(rotate(again.deals,again.state,new Date(at)),again);
  assert.deepEqual(pins([food('a',{id:'merchant-123'})]),[]);
  assert.deepEqual(pins([food('x',{pinnedRank:9977,feedRotationRank:9977,validUntil:'2026-12-15'})]),[]);
  assert.deepEqual(pins([food('x',{pinnedRank:9977,feedRotationRank:9977,liveEditedFields:['pinnedRank'],validUntil:'2026-12-15'})]),['x']);
  const withFeatures = rotate([food('day'), food('week'), food('third')],empty,new Date(at),[{dealId:'day'},{dealId:'week'}]);
  assert.deepEqual(withFeatures.deals.filter(row => row.pinnedRank).map(row=>row.id),['third']);
  const pool = Array.from({length:50},(_,i)=>offer('choice'+i));
  const first = run(pool);
  assert.deepEqual(rotate(first.deals, first.state, new Date(at)),first);
  assert.equal(first.state.picks.length,3);
  assert.equal(first.deals.filter(d=>d.pinnedRank).length,32);
  assert.equal(new Set(first.deals.map(d=>d.pinnedRank).filter(Boolean)).size,32);
  assert.deepEqual(pins([food('x',{pinnedRank:9999,feedRotationRank:9999,title:'10 % Rabatt',type:'rabatt'})]),[]);
  for (const patch of [
    {description:'Nur vom 10. Jänner 2027 bis 31.12.2027',validUntil:'2027-12-31'},
    {description:'Nur vom 01.01.2027 bis 10.01.2027',validUntil:'2027-01-10'},
    {title:'Gratis Kaffee nach 10 Besuchen',type:'gratis'},
    {description:'Zweites Produkt 50 % Rabatt.'},
  ]) assert.deepEqual(pins([food('x',patch)]),[],JSON.stringify(patch));
  assert.deepEqual(pins([food('x',{description:'Vom 2. November 2026 bis 31. Jänner 2027'})]),['x']);
  assert.deepEqual(pins([food('a',{brand:'Shop A',photoUrl:'a'}),food('b',{brand:'Shop A',photoUrl:'b'}),
    food('c',{brand:'Shop C',photoUrl:'a'}),food('d',{brand:'Shop D',photoUrl:'d'})]),['a','d']);
  const ranked = { ...food('a'),pinnedRank:9999,feedRotationRank:9999,distance:'Wien',redemption:{method:'onsite'} };
  assert.equal(JSON.stringify(run([ranked]).deals[0]),JSON.stringify(ranked));
});

test('common v1 feed, compact feed and byte-exact writer replay agree without touching any offer field', () => {
  const snapshot = { nowIso: now.toISOString(), redemptionManifest: null };
  const rows = [offer('weak',{title:'10 % Rabatt',type:'rabatt',isNew:true}),
    offer('pair'),offer('end',{validUntil:'2026-12-17'}),offer('tomorrow',{validFrom:'2026-12-18'})];
  const before = stampDealsFeedBundle({deals:rows}, snapshot);
  const next = rotate(before.deals);
  const after = stampDealsFeedBundle({...before,deals:next.deals},snapshot);
  const strip = list => list.map(({pinnedRank,feedRotationRank,...rest}) => rest);
  assert.deepEqual(strip(after.deals),before.deals);
  assert.deepEqual(strip(buildAppFeed(after).deals),strip(buildAppFeed(before).deals));
  assert.equal(after.lastUpdated,before.lastUpdated);
  assert.notEqual(after.feedVersion,before.feedVersion);
  assert.equal(JSON.stringify(rotate(after.deals).deals),JSON.stringify(after.deals));
  for (const feed of [after, buildAppFeed(after)]) {
    const order = feed.deals.filter(row => row.pinnedRank).sort((a,b)=>a.pinnedRank-b.pinnedRank);
    assert.deepEqual(order.map(row=>row.id),['end','pair']);
  }
});

test('a change in rotation history alone never creates an unverifiable state-only update', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'feed-ranking-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const write = (file,data) => {
    fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
    fs.writeFileSync(path.join(root,file),JSON.stringify(data));
  };
  write('docs/deals.json',{ deals:[offer('a'),offer('b'),offer('c')] });
  write(rotationPath,empty);
  write('docs/deal-of-the-day.json',{});
  write('docs/deal-of-the-week.json',{});
  const read = file => fs.readFileSync(path.join(root,file),'utf8');
  assert.equal(updateRecommendations({root,now}),true);
  const prior = read(rotationPath), feed = read('docs/deals.json');
  const tomorrow = new Date(+now+86400000);
  assert.equal(updateRecommendations({root,now:tomorrow}),false);
  assert.equal(read(rotationPath),prior);
  assert.equal(read('docs/deals.json'),feed);
});
