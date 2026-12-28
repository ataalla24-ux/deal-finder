import test from 'node:test';
import assert from 'node:assert/strict';
import {gastroOperations,gastroWindow} from './gastro-operations.mjs';

const end=Date.parse('2026-12-17T19:05:37.000Z'),start=end-14*86400000;
const card={dealId:'secret-id',slackTs:'1797526058.275159',slackSentAt:'2026-12-17T16:47:38Z',category:'essen',
  originSource:'Meta Instagram Graph',title:'Gratis Kaffee',url:'https://test.invalid/',
  decisionSource:'reaction-scan',decision:'approved',decidedAt:'2026-12-17T18:52:00Z',publicationStatus:'validator-blocked'};
const windowOf=(events,extra={})=>gastroWindow({feedback:{events},start,end,...extra});
test('Slack receipt time controls the window, a late decision alone never creates a new deal',()=>{
  const r=windowOf([card]);
  assert.equal(r.total.slack,1);
  assert.equal(r.total.approvedStrongHints,1);
  assert.equal(r.bySource.meta.approvedBlocked,1);
  assert.equal(windowOf([card],{start:end-3600000}).total.slack,0);
  assert.equal(windowOf([{...card,slackThreadTs:card.slackTs}]).total.slack,0);
  assert.equal(windowOf([{...card,decisionSource:'test'}]).total.approved,0);
  assert.equal(windowOf([card,{...card,dealId:'other'}]).total.slack,0);
  assert.equal(windowOf([{...card,slackSentAt:'broken'}]).total.slack,0);
  assert.equal(windowOf([{...card,title:'Gratis Kaffee ab 25 €'}]).total.strongHints,0);
  assert.equal(windowOf([{...card,title:'Gewinnspiel gratis Kaffee'}]).total.strongHints,0);
});
test('delivery, decision, recorded publication and same-receipt observation remain distinct',()=>{
  const duplicate={...card,slackTs:'1797526059.100000'};
  const a=windowOf([card,duplicate],{feed:{deals:[{id:card.dealId,slackTs:'another'}]}});
  assert.equal(a.total.repeatCards,1);
  assert.equal(a.total.approved,1);
  assert.equal(a.total.recordedPublished,0);
  assert.equal(a.total.observedStrongInFeed,0);
  const c={id:card.dealId,url:card.url,description:'1110 Wien',sourcePublishedAt:'2026-12-17T12:15:00Z',
    sourcePublishedAtSource:'instagram-graph',discoveredAt:'2026-12-17T13:15:00Z'};
  const b=windowOf([card],{feed:{deals:[{id:card.dealId,slackTs:card.slackTs}]},candidateIndex:{candidates:[c]}});
  assert.equal(b.total.observedStrongInFeed,1);
  assert.equal(b.byDistrict['1110'].slack,1);
  assert.equal(b.detection.medianMinutes,60);
  assert.equal(windowOf([card],{candidateIndex:{candidates:[c,c]}}).detection.timed,0);
  assert.equal(windowOf([card],{candidateIndex:{candidates:[{...c,description:'1110 Wien, 1220 Wien'}]}}).byDistrict.unknown.slack,1);
  assert.equal(JSON.stringify(b).includes('secret'),false);
});
test('broken inputs, failed collectors, idle media, late receipts and dated offers have separate indicators',()=>{
  const empty=gastroOperations({now:new Date(end)});
  assert.equal(empty.fortnight,null);
  assert.equal(empty.media.open,null);
  const result=gastroOperations({now:new Date(end),feedback:{events:[card]},
    meta:{generatedAt:new Date(end).toISOString(),mediaClassificationBudget:{allowedThisRun:3,callsThisRun:0},
      sources:{instagramGraph:{mediaEvidence:{eligible:5,analyzed:0,aiRetryBudgetDeferred:2}}}},
    sourceHealth:{sources:[{lastRun:{outcome:'failure'},sevenDayDeliveryCohort:{confirmedSlack:0},fresh7dCount:40}]},
    validity:{summary:{total:50,blocked:49}},web:{unconfirmed:['private']},
    state:{mediaBacklog:[{mediaQueuedAt:new Date(start).toISOString()}]},
    feed:{deals:[{validUntil:'2026-12-16'},{validUntil:'2026-12-17'},{validUntil:'2026-12-11',expiryKind:'review-ttl'}]}});
  assert.equal(result.elapsedEndDates,1);
  for (const key of ['aged-media','approved-held','high-filter-rate','unconfirmed-website-reservations','traffic-without-slack',
    'review-unused-vision-capacity','no-media-progress','source-health','review-feed-expiry'])assert.ok(result.flags.includes(key),key);
  assert.doesNotMatch(JSON.stringify(result),/private|secret|test\.invalid/);
});

test('all-eligible counters exclude batching from individual work and omit prices and raw IDs',()=>{
  const result=gastroOperations({now:new Date(end),meta:{generatedAt:new Date(end).toISOString(),
    mediaClassificationBudget:{mode:'all-eligible',allowedThisRun:null,callsThisRun:8,limitReason:'instagram-provider-limit-invalid',private:'do-not-show'},
    sources:{instagramGraph:{mediaEvidence:{aiCalls:5,totalModelCalls:8,aiRetryBudgetDeferred:4,
      textScreen:{calls:3,reviewed:44,reused:2,private:'do-not-show'}}}}}});
  assert.equal(result.media.aiAllowed,null);
  assert.equal(result.media.aiCalls,5);
  assert.equal(result.media.totalModelCalls,8);
  assert.equal(result.media.textReviewed,44);
  assert.ok(result.flags.includes('instagram-provider-limit-invalid'));
  assert.ok(!result.flags.includes('review-unused-vision-capacity'));
  assert.doesNotMatch(JSON.stringify(result),/do-not-show/);
});

test('operational intake, worker and account reads are independent, safe counts',()=>{
  const at=new Date(end-360000).toISOString();
  const worker={version:1,generatedAt:at,finishedAt:at,backlogPending:1,unconfirmedRequests:6,secret:'private-note'};
  const row={source:'meta-instagram',updatedAt:at,balanceStatus:'balanced',counts:{openOperational:20,
    invalidRecords:0,duplicateOpen:0,openHistorical:100},metaWork:{version:1,total:20,groups:{awaitingVienna:7,
    awaitingMedia:5,awaitingOriginal:1,awaitingAdCreative:1,awaitingModelResponse:6,retryLater:0,candidateFollowUp:0,review:0}}};
  const processing={generatedAt:at,sources:[row]};
  const meta={generatedAt:at,sources:{instagramGraph:{accountTiming:{version:1,control:{reads:2},timed:{reads:1,names:'private-note'}}}}};
  const read=(offset=0)=>gastroOperations({processing,worker,meta,now:new Date(end+offset)}).instagram;
  assert.equal(read().intake.groups.awaitingMedia,5);
  assert.equal(read().intake.openOperational,20);
  assert.equal(read().media.backlogPending,1);
  assert.equal(read().repeatReads.timed.reads,1);
  assert.equal(read().repeatReads.control.reads,2);
  assert.equal(read().repeatReads.control.shifted,null);
  assert.equal(read(4*3600000).intake.stale,true);
  assert.ok(!JSON.stringify(read()).includes('private-note'));
  row.metaWork.total=21;
  assert.equal(read().intake.groups,null);
  row.metaWork.total=20;row.counts.invalidRecords=1;
  assert.equal(read().intake.groups,null);
  assert.equal(read(-720000).intake,null);
  assert.equal(read(-720000).media,null);
});
