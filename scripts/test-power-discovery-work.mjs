import test from 'node:test';
import assert from 'node:assert/strict';
import {collectorState} from '../scraper/discovery-collector-state.js';
import {powerDiscoveryWork,replayPowerObservation,powerRecoveryBlocks} from '../scraper/power-discovery-work.js';
import {crawlFoodSource} from '../scraper/power-food-crawler.js';
const now=new Date('2026-12-18T07:00:00Z');
const source={name:'Local Test',brand:'Local Test',url:'https://example.test/aktionen',hosts:['example.test'],category:'essen',city:'Wien'};
test('a received page is recorded before parsing and all offers get independent durable cases',()=>{
  let saved;const state=collectorState('power',null,{now,save:value=>{saved=structuredClone(value);}});
  const work=powerDiscoveryWork({state,now});
  const observation=work.received({url:source.url,source,response:{html:'private original',finalUrl:source.url}});
  assert.equal(saved.queue.length,1);assert.equal(saved.queue[0].item.html,'private original');
  const deals=Array.from({length:60},(_,i)=>({id:'deal-'+i,title:'Gratis Kaffee '+i,url:source.url,validUntil:'2026-12-20'}));
  work.processed({observation,status:'parsed',deals});
  assert.equal(saved.outbox.length,60);assert.equal(saved.queue.length,0);
  assert.equal(Object.keys(saved.decisions).length,1);
  assert.equal(saved.counts.opening+saved.counts.added,saved.counts.closed+saved.counts.merged+saved.counts.pending+saved.counts.awaitingDelivery);
  const second=powerDiscoveryWork({state:collectorState('power',saved,{now,save:v=>{saved=structuredClone(v);}}),now});
  const same=second.received({url:source.url,source,response:{html:'private original',finalUrl:source.url}});
  second.processed({observation:same,status:'parsed',deals});
  assert.equal(saved.outbox.length,60,'same page must not duplicate offers');
});
test('a partially read coupon page registers its proven deals but retains the missing media',()=>{
  let saved;const work=powerDiscoveryWork({state:collectorState('power',null,{now,save:v=>{saved=structuredClone(v);}}),now});
  const observation=work.received({url:source.url,source,response:{html:'partial coupons',status:200}});
  work.processed({observation,status:'media-incomplete',deals:[{id:'one',title:'Gratis Kaffee',url:source.url}]});
  assert.equal(saved.outbox.length,1);assert.equal(saved.queue.length,1);assert.equal(saved.queue[0].reason,'media-incomplete');
  work.processed({observation,status:'parsed',deals:[{id:'one',title:'Gratis Kaffee',url:source.url},{id:'two',title:'Gratis Tee',url:source.url}]});
  assert.equal(saved.outbox.length,2);assert.equal(saved.queue.length,0);
});
test('replay cannot bypass a browser, external coupon, exact cashback URL, HTTP or freshness requirement',()=>{
  const row={item:{url:source.url,finalUrl:source.url,sourceName:source.name,html:'visible original',httpStatus:200,readAt:now.toISOString()}};
  let calls=0;const extractHtml=()=>{calls++;return [{id:'restored'}];};
  for(const [input,merchant,status] of [
    [{...row,reason:'needs-browser'},source,'needs-browser'],
    [{...row,item:{...row.item,html:'Please enable javascript'}},source,'needs-browser'],
    [row,{...source,render:true},'needs-browser'],[row,{...source,couponMedia:true},'media-incomplete'],
    [{...row,item:{...row.item,finalUrl:source.url+'/other'}},{...source,cashbackCampaigns:true},'foreign-redirect'],
    [{...row,item:{...row.item,httpStatus:0}},source,'needs-current-source'],
    [{...row,item:{...row.item,readAt:'2026-12-16T07:00:00Z'}},source,'needs-current-source'],
  ]) assert.equal(replayPowerObservation(input,merchant,{now,extractHtml}).status,status);
  assert.equal(calls,0);assert.deepEqual(replayPowerObservation(row,source,{now,extractHtml}).deals,[{id:'restored'}]);
});
test('private storage failures are fatal and never become harmless source errors',async()=>{
  const work=powerDiscoveryWork({state:collectorState('power',null,{now,save:()=>{throw Error('disk full');}}),now});
  assert.throws(()=>work.received({url:source.url,source,response:{html:'original'}}),{code:'DISCOVERY_STATE_PERSISTENCE'});
  await assert.rejects(crawlFoodSource({...source,allowedHosts:['example.test']},{now,
    fetchPage:async url=>({html:'original',finalUrl:url,status:200}),onPageReceived:()=>{const e=Error('storage');e.code='DISCOVERY_STATE_PERSISTENCE';throw e;}}),{code:'DISCOVERY_STATE_PERSISTENCE'});
});
test('a crash after private handoff can restore the exact fresh candidate, never reset its evidence clock',()=>{
  let saved;const work=powerDiscoveryWork({state:collectorState('power',null,{now,save:v=>{saved=structuredClone(v);}}),now});
  const observation=work.received({url:source.url,source,response:{html:'original',status:200}});
  const deal={id:'one',title:'Gratis Kaffee',url:source.url,sourcePublishedAt:'2026-12-17T10:00:00Z'};
  work.processed({observation,status:'parsed',deals:[deal]});
  const restored=powerDiscoveryWork({state:collectorState('power',saved,{now}),now});
  assert.deepEqual(restored.recover([source],new Date(+now+3600000)),[deal]);
  assert.deepEqual(restored.recover([source],new Date(+now+86400001)),[]);
  assert.deepEqual(restored.recover([source],new Date(+now+86400000)),[]);
  assert.deepEqual(restored.recover([{...source,url:'https://other.test'}],now),[]);
  assert.deepEqual(restored.recover([{...source,cashbackCampaigns:true}],now),[],'cashback requires its existing current-listing gate');
  assert.deepEqual(restored.recover([source],now,{blockedSources:new Set([source.name])}),[]);
  assert.equal(restored.recover([source],now)[0]._discoveryWork,undefined);
  const changed=restored.received({url:source.url,source,response:{html:'Offer removed from current page',status:200}});
  restored.processed({observation:changed,status:'parsed',deals:[]});
  assert.deepEqual(restored.recover([source],now),[],'a new current read must not be overridden by an older outbox');
});
test('partial source failures and current reads block both replay entry points',()=>{
  const blocked=powerRecoveryBlocks([{source:source.name,status:'ok',pages:[{status:'ok'},{status:'error',httpStatus:403}]}],now);
  assert.equal(blocked.has(source.name),true);
  assert.equal(powerRecoveryBlocks([{source:source.name,status:'ok',pageCooldowns:{page:{nextRetryAt:new Date(+now+1000).toISOString()}}}],now).has(source.name),true);
  const work=powerDiscoveryWork({state:collectorState('power',null,{now}),now});
  const row={item:{url:source.url,sourceName:source.name}};
  assert.equal(work.canReplay(row,{blockedSources:blocked}),false);
  assert.equal(work.canReplay(row),true);
  work.received({url:source.url,source,response:{html:'current',status:200}});
  assert.equal(work.canReplay(row),false);
});
test('media/browser failures stay open while a fully parsed text result is recorded independently',()=>{
  let saved;const work=powerDiscoveryWork({state:collectorState('power',null,{now,save:v=>{saved=structuredClone(v);}}),now});
  const row=work.received({url:source.url,source,response:{html:'<script>render required</script>'}});
  work.processed({observation:row,status:'needs-browser'});
  assert.equal(saved.queue.length,1);assert.equal(Object.keys(saved.decisions).length,0);
  const rendered=work.received({url:source.url,source,response:{html:'Menu without offer'},replaces:row});
  work.processed({observation:rendered,status:'parsed',deals:[]});
  assert.equal(saved.queue.length,0);assert.equal(Object.keys(saved.decisions).length,2);
});
