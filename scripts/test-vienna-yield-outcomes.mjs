import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceDealLifecycle } from '../scraper/deal-lifecycle.js';
import { upsertReviewFeedback } from '../scraper/deal-review-feedback.js';
import { viennaYieldOutcomes, yieldCandidate } from '../scraper/vienna-yield-outcomes.js';

const url='https://cafe.example/aktionen', original='2026-12-13T23:40:00.000Z';
const day=86400000, monday='2026-12-21T09:00:00.000Z';
const shift=(at,ms)=>new Date(Date.parse(at)+ms).toISOString();
function receipt(n=1,at=original) {
  const id='merchant-web-'+n.toString(16).padStart(20,'0');
  const sent=shift(at,day+n*1000), approved=shift(sent,day), published=shift(approved,5000);
  const deal={id,url,originSource:'vienna-merchant-website',reviewRequired:true,
    discoveredAt:at,title:'Gratis Kaffee',evidence:{checkedAt:at,sourceUrl:url,contentHash:'a'.repeat(64),
      directoryLead:{website:'https://cafe.example/'},candidateLane:'merchant-website-review'}};
  const slackTs=Date.parse(sent)/1000+'.000001';
  const queued=advanceDealLifecycle({...deal,slackTs},'slack-sent',{at:sent});
  const accepted=advanceDealLifecycle(queued,'manually-approved',{at:approved});
  const live=advanceDealLifecycle(accepted,'published',{at:published});
  const feedback=upsertReviewFeedback({},queued,{at:sent,slackSentAt:sent});
  const {events:[event]}=upsertReviewFeedback(feedback,live,{decision:'approved',decisionSource:'reaction-scan',
    at:published,publicationStatus:'published'});
  return {deal,live,queued,event,record:yieldCandidate(deal)};
}
function readback(events,feed=[],pending=[],at=monday) {
  const files={'docs/deal-review-feedback.json':{version:1,events},
    'docs/deals.json':{deals:feed},'docs/deals-pending-all.json':{deals:pending}};
  const before=structuredClone(files);
  const result=viennaYieldOutcomes((file,fallback)=>files[file]??fallback,new Date(at));
  assert.deepEqual(files,before);
  return result;
}
const totals=(delivered=0,approved=0,published=0,live=0,available=true)=>({delivered,approved,published,live,available});

test('Daily attribution stores only an exact offer URL digest, merchant ID and original observation time',()=>{
  const {deal,record}=receipt();
  assert.deepEqual(Object.keys(record).sort(),['at','id','urlHash']);
  assert.match(record.urlHash,/^[0-9a-f]{64}$/);
  assert.equal(record.at,original);
  for(const change of [{originSource:'community'},{reviewRequired:false},{id:'other'},{url:url+'2'},
    {discoveredAt:monday},{evidence:{...deal.evidence,contentHash:'short'}},
    {evidence:{...deal.evidence,directoryLead:{website:'https://evil.example/'}}}])
    assert.equal(yieldCandidate({...deal,...change}),null);
  assert.equal(yieldCandidate(null),null);
});

test('Late feedback updates a fixed cohort, with inclusive cutoffs and one count per ID',()=>{
  const {event,live,record}=receipt();
  const outcomes=readback([event],[live]);
  const records=[record,record,null,{...record,at:shift(original,day)}];
  assert.deepEqual(outcomes.count(records,original),totals());
  assert.deepEqual(outcomes.count(records,event.slackSentAt),totals(1));
  assert.deepEqual(outcomes.count(records,shift(event.decidedAt,-1)),totals(1));
  assert.deepEqual(outcomes.count(records,event.decidedAt),totals(1,1,1,1));
  assert.deepEqual(outcomes.count(records),totals(1,1,1,1));
  assert.deepEqual(readback([event]).count(records),totals(1,1,1));
  assert.deepEqual(readback([event],[{...live,slackTs:'other'}]).count(records),totals(1,1,1));
  assert.equal(outcomes.knownBefore(record),false);
  assert.equal(outcomes.knownBefore({...record,at:shift(original,day/2)}),true);
  assert.deepEqual(outcomes.count([{...record,at:shift(original,day/2)}]),totals());
});

test('A later manual decision on an older Slack item never credits a new observation',()=>{
  const {event,record}=receipt();
  const outcomes=readback([event]);
  const newer={...record,at:shift(event.slackSentAt,1000)};
  assert.equal(outcomes.knownBefore(newer),true);
  assert.deepEqual(outcomes.count([newer]),totals());
  assert.deepEqual(outcomes.count([{...record,urlHash:'f'.repeat(64)}]),totals());
  assert.deepEqual(outcomes.count([{...record,id:receipt(2).record.id}]),totals());
});

test('A send, approval, validation hold and publication remain independent facts',()=>{
  const {event,record,queued}=receipt();
  for(const change of [{decision:'rejected'},{decision:''},{decisionSource:'bot'},
    {decidedAt:original},{decidedAt:shift(monday,day)}]) {
    const outcomes=readback([{...event,...change}],[],[queued]);
    assert.deepEqual(outcomes.count([record]),totals(1));
    assert.equal(outcomes.bonus(url),0);
  }
  for(const status of ['pending-validation','validator-blocked','moderation-blocked']) {
    const outcomes=readback([{...event,decisionSource:'targeted-event',publicationStatus:status}],[],[queued]);
    assert.deepEqual(outcomes.count([record]),totals(1,1));
    assert.equal(outcomes.bonus(url),0);
  }
});

test('Invalid, future and mismatched feedback cannot create matched website outcomes',()=>{
  const {event,record}=receipt();
  for(const change of [{key:'bad'},{originSource:'community'},{slackSentAt:original},
    {slackSentAt:'2026-12-42T23:40:00Z'},{url:'not a URL'},{dealId:'bad'},{slackTs:''}]) {
    const outcomes=readback([{...event,...change}]);
    assert.deepEqual(outcomes.count([record]),totals());
    assert.equal(outcomes.bonus(url),0);
  }
  assert.deepEqual(readback([event],[],[],original).count([record]),totals());
});

test('Published IDs reward only their own host, with a cap and distinct Vienna discovery weekdays',()=>{
  const data=[receipt(),receipt(2,shift(original,-7*day)),receipt(3,shift(original,-14*day)),receipt(4)];
  const rank=(rows,when=monday)=>readback(rows.map(r=>r.event),rows.map(r=>r.live),[],when);
  assert.equal(rank([data[0],data[0]]).bonus(url),2);
  assert.equal(rank([data[0],data[3]]).bonus(url),4);
  assert.equal(rank(data.slice(0,2)).bonus(url),8);
  assert.equal(rank(data).bonus('https://www.cafe.example/news'),10);
  assert.equal(rank(data).bonus('https://other.cafe.example/'),0);
  assert.equal(rank(data).bonus('https://evil.example@cafe.example/'),0);
  assert.equal(rank(data,shift(monday,day)).bonus(url),6);
  assert.equal(rank(data,shift(monday,100*day)).bonus(url),0);
  assert.equal(readback(data.map(r=>r.event)).bonus(url),6);
});

test('Missing local evidence degrades to unavailable without requests or a fabricated success',()=>{
  const {record}=receipt();
  for(const read of [()=>{throw Error('missing');},(_,fallback)=>fallback,()=>({events:42}),null]) {
    const o=viennaYieldOutcomes(read,new Date(monday));
    assert.deepEqual(o.count([record]),totals(0,0,0,0,false));
    assert.equal(o.bonus(url),0);
  }
  assert.deepEqual(readback([]).count([record],'bad'),totals(0,0,0,0,false));
});

test('Conflicting message records are never attributed by input order or brand alone',()=>{
  const {event,record,live}=receipt();
  const second=receipt(2);
  const conflict={...event,dealId:second.deal.id};
  for(const events of [[event,conflict],[conflict,event]]) {
    const o=readback(events);
    assert.deepEqual(o.count([record,second.record]),totals());
    assert.equal(o.bonus(url),0);
  }
  assert.deepEqual(readback([event],[{...live,id:second.deal.id}]).count([record]),totals());
  const mismatched={...live,pipelineLifecycle:{...live.pipelineLifecycle,publishedAt:monday}};
  assert.deepEqual(readback([event],[mismatched]).count([record]),totals(1,1,1));
});
