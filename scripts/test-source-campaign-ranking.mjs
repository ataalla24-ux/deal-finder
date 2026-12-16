import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {sourceCampaignRanking,dormantSource} from '../scraper/source-campaign-ranking.js';

const now=Date.parse('2026-12-16T17:00:00Z');
const iso=t=>new Date(t).toISOString();
const ago=n=>now-n*86400000;
function card(dealId,days,extra={}) {
  return {dealId,slackTs:(ago(days)/1000).toFixed(6),slackSentAt:iso(ago(days)),decidedAt:iso(ago(days)+1000),
    decision:'approved',decisionSource:'reaction-scan',originSource:'vienna-merchant-website',...extra};
}
const digest=e=>createHash('sha256').update(JSON.stringify([e.dealId,e.slackTs])).digest('hex');
function run(events,publicRows,extra={}) {
  return sourceCampaignRanking({feedback:{events,updatedAt:iso(now)},now,sources:[{sourceKey:'vienna-websites'},
    {sourceKey:'instagram-ai'},{sourceKey:'power'},{sourceKey:'telegram',activity:'dormant'}],
    baseline:{samples:[{checkedAt:iso(now),receipts:publicRows.map(digest)}]},...extra});
}
const a=card('a',1), b=card('b',2), c=card('c',23);
test('requires a matching public pair and approval even if feed or other card claims publication',()=>{
  const rejected={...b,decision:'rejected',publicationStatus:'published'};
  const r=run([a,rejected,c],[{...a,slackTs:b.slackTs},b,c],{feed:{deals:[{id:a.dealId,slackTs:a.slackTs}]}});
  assert.deepEqual(r.windows.map(w=>w.publicCampaigns),[0,1]);
  assert.deepEqual(r.dormant,['telegram']);
  assert.equal(r.windows[0].ranking.find(s=>s.sourceKey==='power').publicCampaigns,null);
  assert.equal(r.windows[0].ranking.find(s=>s.sourceKey==='instagram-ai').publicCampaigns,0);
  assert.equal(run([a,{...a,dealId:'collision'}],[a]).windows[0].observedIds,0);
});

test('one campaign, first source credit, distinct branch, repeated ID, no leaked customer data',()=>{
  const offerKey='offer:kaffee|bogo|espresso|2026-12-20|first-50|testgasse1';
  const d=card('d',3,{offerKey:offerKey+'0'});
  const later=card('b',0.5);
  const x={...a,offerKey,originSource:'instagram-ai-agent'}, y={...b,offerKey};
  const r=run([x,y,d,later],[x,y,d,later]);
  const w=r.windows[0];
  assert.equal(w.publicCampaigns,2);assert.equal(w.observedIds,3);assert.equal(w.fallbackIds,0);
  assert.equal(w.ranking[0].sourceKey,'vienna-websites');
  assert.equal(w.ranking.find(s=>s.sourceKey==='instagram-ai').secondaryIds,1);
  assert.doesNotMatch(JSON.stringify(r),/testgasse|espresso|1797\d{6}/);
});

test('prior public observations, chronology and stale or missing files',()=>{
  const prior={sourceYield:{lastPublicCheck:iso(ago(3)),publicObservations:{[digest(c)]:ago(3),[digest(a)]:ago(2)}}};
  const r=run([c,a],[],{operations:prior,baseline:null});
  assert.deepEqual(r.windows.map(w=>w.publicCampaigns),[null,1]);
  assert.equal(r.windows[1].fallbackIds,1);
  assert.equal(run([a],[a],{feedback:null}).windows[0].observedIds,null);
  assert.equal(run([a],[a],{feedback:{events:[a],updatedAt:iso(ago(4))}}).feedbackAvailable,false);
});

test('old empty inventories alone mark the known dormant collectors, fresh runs reopen them',()=>{
  const file={deals:[],lastUpdated:iso(ago(100))};
  for (const k of ['telegram','twitter']) {
    assert.equal(dormantSource(k,file,null,null,now),true);
    assert.equal(dormantSource(k,file,{observedAt:iso(ago(1))},null,now),false);
    assert.equal(dormantSource(k,{...file,deals:[a]},null,null,now),false);
    assert.equal(dormantSource(k,file,null,{events:[{...a,originSource:k}]},now),false);
  }
  assert.equal(dormantSource('food3',file,null,null,now),false);
});
