import {test} from 'node:test';
import assert from 'node:assert/strict';
import {profile,digest,midnightVienna,timeliness} from './offer-audit/profile.mjs';
import {campaignReport,formatCampaignReport} from './offer-audit/report.mjs';
import {probeLiveFeed} from './check-launch-readiness.mjs';

const now=new Date('2026-12-29T12:00Z');
const base={id:'a',brand:'Wien',title:'Kaffee 1+1',type:'bogo',description:'Zweiter Kaffee gratis.',validUntil:'2026-12-31',
  url:'https://example.test/angebote',originSource:'collector',address:'Weg 1, 1200 Wien'};
const get=patch=>profile({...base,...patch},now);
const read=(rows,previous=null,time=now)=>campaignReport(rows,[],{status:'ok',rowDigest:digest(rows)},previous,time);

test('one flyer can prove multiple offers and multiple sources can prove one offer',()=>{
  const a=get({}),b=get({id:'b',title:'Tee 1+1'}),c=get({url:'https://second.test/offer',id:'c'});
  assert.notEqual(a.campaign,b.campaign);
  assert.equal(a.campaign,c.campaign);
  assert.equal(a.version,c.version);
  assert.notEqual(a.proof,c.proof);
  assert.notEqual(get({evidence:{media:{index:1}}}).proof,get({evidence:{media:{index:2}}}).proof);
  assert.equal(a.version,get({title:'  Kaffee 1 + 1 ', lastUpdated:now.toISOString(),reviewUntil:'2027-01-21'}).version);
  assert.equal(a.version,get({redemption:{reviewUntil:'2027-01-21'}}).version);
});

test('outlet, membership, quantity, period, channel and price remain separable',()=>{
  const a=get({});
  for(const patch of [{channel:'online'},{membershipRequired:true},{address:'Weg 2, 1020 Wien'},{quantity:3}]) {
    const b=get(patch);
    assert.equal(a.campaign,b.campaign);
    assert.notEqual(a.variant,b.variant);
  }
  for(const patch of [{price:12},{validUntil:'2027-01-01'},{conditions:'Nicht an Feiertagen'}]) {
    assert.equal(a.variant,get(patch).variant);
    assert.notEqual(a.version,get(patch).version);
  }
  assert.equal(get({title:'Eintritt 7 € statt 10 €'}).variant,get({title:'Eintritt 6 € statt 10 €'}).variant);
  assert.notEqual(get({title:'Eintritt 7 € statt 10 €'}).version,get({title:'Eintritt 6 € statt 10 €'}).version);
  assert.equal(get({}).evidence.branch,null);
  assert.equal(get({}).minimum,null);
});

test('discount is evidence for one price basis only',()=>{
  const check=title=>get({title,description:'',type:'rabatt'});
  const price=check('Eintritt 7 € statt 10 €');
  assert.equal(price.kind,'discount');
  assert.deepEqual(price.price,{before:1000,after:700,currency:'EUR',basis:'title'});
  for(const text of ['2 für 1,99 €','Bis zu 90 % günstiger','50 % auf den zweiten Eintritt','25 % auf alle Speisen','1+1 gratis Gewinnspiel']) {
    assert(!['pair','discount','free'].includes(check(text).kind),text);
  }
  assert.equal(check('10 € statt 7 €').kind,'review');
});

test('Vienna calendar day and short-window cutoff handle DST, early bookings and uncertainty',()=>{
  assert.equal((midnightVienna('2026-03-30')-midnightVienna('2026-03-29'))/3600000,23);
  assert.equal((midnightVienna('2026-10-26')-midnightVienna('2026-10-25'))/3600000,25);
  const d={...base,validFrom:'2026-12-29T11:00:00Z',validUntil:'2026-12-29',expires:'2026-12-29T13:00:00Z',expiresPrecision:'time'};
  assert.equal(timeliness(d,+now),'in-window');
  assert.equal(timeliness(d,+now+1000),'late-observation');
  assert.equal(timeliness({...d,bookingDeadline:'2026-12-29T10:00:00Z'},+now),'expired');
  assert.equal(timeliness({...base,expiryEstimated:true},+now),'unknown');
  assert.equal(timeliness({...base,bookingRequired:true},+now),'unknown');
});

test('only exact HTTP readbacks advance weekly ledger, first snapshot and repeat periods excluded',async()=>{
  const snapshot=await probeLiveFeed(async()=>Response.json({deals:[base],totalDeals:1}),{includeRowDigest:true});
  assert.equal(snapshot.rowDigest,digest([base]));
  const first=read([base]);
  assert.deepEqual(first.weeks,{});
  const newRow={...base,id:'b',title:'Tee 1+1',publishedAt:'2026-12-29T14:00:00Z'};
  const later=new Date('2026-12-29T15:00:00Z');
  const stale=campaignReport([newRow],[],snapshot,first,later);
  assert.deepEqual(first.ledger,stale.ledger);
  assert.equal(stale.status,'different-version');
  const next=read([base,newRow],first,later);
  assert.equal(next.weeks['2026-12-28'].inWindow,1);
  assert.deepEqual(read([base,newRow],next,later).weeks,next.weeks);
  const renewal=read([{...newRow,validUntil:'2027-02-01'}],next,new Date('2027-01-04T12:00:00Z'));
  assert.equal(renewal.observed.changed,1);
  assert.deepEqual(renewal.weeks,next.weeks);
  const outage=campaignReport([],[],{status:'error'},renewal,new Date('2027-01-05T12:00:00Z'));
  assert.deepEqual(outage.ledger,renewal.ledger);
  assert.equal(outage.observed.campaigns,0);
});

test('alternates and contradictory versions are held apart and diagnostics contain no personal fields',()=>{
  const hidden={title:'Hidden',id:'ad',isBusiness:true};
  const deals=[{...base,slackTs:'1797445759.778929',user:'secret-user'}, {...base,id:'b',price:12},hidden];
  const r=campaignReport(deals,[base],{status:'ok',rowDigest:digest(deals)},null,now);
  assert.equal(r.observed.conflicts,1);
  assert.equal(r.observed.kinds.pair,0);
  assert.equal(r.pending.exactLiveMatches,1);
  assert.equal(r.observed.campaigns,1);
  assert.doesNotMatch(JSON.stringify(r)+formatCampaignReport(r),/1797445759|secret-user|Weg 1|example\.test|Kaffee/);
});

test('limits, partial savings and missing closing times remain explicit',()=>{
  for (const phrase of ['Mindestbestellwert: 4,99 €','Mindestumsatz von € 4,99','ab € 4,99 Einkaufswert']) {
    const offer=get({type:'gratis',title:'Gratis Wrap',description:phrase});
    assert.equal(offer.minimum,499,phrase);
    assert.equal(offer.purchase,true);
    assert.notEqual(offer.kind,'free');
  }
  assert.notEqual(get({type:'rabatt',title:'50 % auf den 2. Eintritt',description:''}).kind,'discount');
  assert.equal(timeliness({...base,validityText:'bis 17:30 Uhr'},+now),'unknown');
  assert.equal(timeliness({...base,description:'Anmeldung erforderlich'},+now),'unknown');
});

test('damaged prior records start a new baseline, never a successful launch',()=>{
  const prior=read([base]);
  const fresh={...base,id:'unique',title:'Kakao 1+1',publishedAt:'2026-12-29T14:00:00Z'};
  const later=new Date('2026-12-29T15:00:00Z');
  for(const ledger of [[],{},null,{...prior.ledger,invalid:[]}]){
    const reset=read([fresh],{...prior,ledger},later);
    assert.deepEqual(reset.weeks,{});
    assert.equal(reset.baselineReset,true);
  }
  const live=[{...base,originSource:'private-contact'}];
  const r=campaignReport(live,[{...base,submissionId:'private-id'}],{},null,now);
  assert.equal(r.pending.versions,0);
  assert.doesNotMatch(JSON.stringify(r),/private-contact|private-id/);
});
