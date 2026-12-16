import test from 'node:test';
import assert from 'node:assert/strict';
import { measureYield } from '../scraper/vienna-yield-study.js';
import { viennaYieldOutcomes } from '../scraper/vienna-yield-outcomes.js';
import { extractMerchantOfferCandidates } from '../scraper/merchant-offer-discovery.js';
import { advanceDealLifecycle } from '../scraper/deal-lifecycle.js';
import { upsertReviewFeedback } from '../scraper/deal-review-feedback.js';
const home='https://cafe.example/', list=home+'aktionen';
const other='https://bistro.example/';
const utc=n=>new Date(Date.parse('2026-12-16T23:00:00Z')+n*3600000);
const m={website:home,name:'Test Cafe',sourceUrl:'https://www.openstreetmap.org/node/4',observedAt:utc(-8).toISOString()};
const homepageMerchants=new Map([[home,m],[other,{name:'Bistro'}]]);
const blank=()=>({version:1,websites:{},offers:{}});
function deal(text,n){
  const [d]=extractMerchantOfferCandidates('<article><h2>'+text+'</h2><p>In Wien bei Abholung.</p></article>',{url:list,merchant:m},utc(n));
  assert.ok(d);
  return d;
}
function sample(ledger,n,stores={},files={}) {
  const now=utc(n);
  const out={...ledger,...stores,lastSlot:Math.floor(+now/3600000),report:{}};
  const source={'docs/deal-review-feedback.json':{version:1,events:[]},'docs/deals-pending-all.json':{deals:[]},
    'docs/deals.json':{deals:[]},...files};
  const outcomes=viennaYieldOutcomes(f=>source[f],now);
  measureYield({out,ledger,now,legacyHomes:{},legacyOffers:{},outcomes,homepageMerchants});
  assert.notEqual(out.report.yield?.status,'measurement-unavailable');
  return out;
}
test('seven complete Vienna days, known ID exclusion, late delivery and approval, no 8th day',()=>{
  const old=deal('Zweiter Kaffee gratis',-1), fresh=deal('20 % Rabatt auf Pizza',0);
  const row=(n,deals)=>({status:'ok',checkedAt:utc(n).toISOString(),deals,
    rejected:{date:2,'secret text':20,policy:-1}});
  let ledger=sample(blank(),-1,{offers:{[list]:row(-1,[old])}});
  assert.equal(ledger.yieldStudy.summary.distinctHints,0);
  for(let n=0;n<168;n++) {
    const patch=n%24===0?{offers:{[list]:row(n,[fresh,old])},websites:{
      [home]:row(n,[]),[other]:row(n,[]),'https://ambiguous.example/':row(n,[])}}:{};
    ledger=sample(ledger,n,patch);
  }
  const {summary}=ledger.yieldStudy;
  assert.equal(Object.keys(summary.days).length,7);
  for(const [date,r] of Object.entries(summary.days)) {
    assert.equal(r.percent,50);
    assert.equal(r.urls,3);
    assert.equal(r.childrenHit,1);
    assert.equal(r.firstSeen,date==='2026-12-17'?1:0);
    assert.equal(r.completedSlots,24);
    assert.equal(r.hints,2);
    assert.deepEqual(r.rejected,{date:6});
  }
  assert.equal(summary.distinctHints,2);
  assert.equal(summary.firstSeen,1);
  assert.equal(summary.results.delivered,0);
  const at=utc(168).toISOString();
  const queued=advanceDealLifecycle({...fresh,slackTs:+utc(168)/1000+'.000001'},'slack-sent',{at});
  const sent=upsertReviewFeedback({},queued,{at,slackSentAt:at});
  ledger=sample(ledger,168,{offers:{[list]:row(168,[deal('Pizza gratis',168)])}},
    {'docs/deal-review-feedback.json':sent,'docs/deals-pending-all.json':{deals:[queued]}});
  assert.equal(ledger.yieldStudy.summary.results.delivered,1);
  assert.equal(ledger.yieldStudy.summary.results.approved,0);
  const approved=advanceDealLifecycle(queued,'manually-approved',{at:utc(169).toISOString()});
  const live=advanceDealLifecycle(approved,'published',{at:utc(170).toISOString()});
  const fb=upsertReviewFeedback(sent,live,{decision:'approved',decisionSource:'reaction-scan',
    at:utc(170).toISOString(),publicationStatus:'published'});
  const later=sample(ledger,171,{}, {'docs/deal-review-feedback.json':fb,'docs/deals.json':{deals:[live]}});
  const r=later.yieldStudy.summary;
  assert.deepEqual(r.results,{available:true,delivered:1,approved:1,published:1,live:1});
  assert.equal(r.days['2026-12-17'].results.published,1);
  assert.equal(r.distinctHints,2);
  assert.ok(r.windowClosed);
  assert.equal(Object.keys(r.days).length,7);
  assert.doesNotMatch(JSON.stringify(later.yieldStudy),/example|slackTs|Pizza|secret text|Kaffee/);
  assert.deepEqual(sample(later,24*14).yieldStudy,later.yieldStudy);
});
test('failed and duplicate slots, unavailable approval data, unchanged negatives and late legacy success',()=>{
  const prior=sample(blank(),0,{websites:{[home]:{checkedAt:utc(0).toISOString(),status:'deferred'}}});
  assert.equal(prior.report.yield.day.percent,null);
  const copy=sample(prior,0,{}, {'docs/deal-review-feedback.json':null});
  assert.equal(copy.report.yield.day.completedSlots,1);
  assert.equal(copy.report.yield.results.available,false);
  const next=sample(copy,25,{websites:{[home]:{checkedAt:utc(23).toISOString(),status:'ok',
    dailyCache:{at:utc(0).toISOString()},rejected:{expired:8}}}});
  const r=next.yieldStudy.summary.days['2026-12-17'];
  assert.equal(r.domains,1);
  assert.equal(r.completedSlots,1);
  assert.deepEqual(r.rejected,{});
});
