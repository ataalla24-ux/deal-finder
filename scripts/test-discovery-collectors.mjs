import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { collectorState,openCollectorState } from '../scraper/discovery-collector-state.js';
import { discoveryReceiptKey,discoveryStateFiles } from '../scraper/discovery-work-state.js';
import { attachDiscoveryReceipts,acknowledgeDiscoveryOutbox,discoveryCandidateHash } from '../scraper/discovery-work-handoff.js';
import { registerDailyPage } from './vienna-daily.mjs';
import { registerInstagramInputs,makeCandidate } from '../scraper/instagram-ai-agent.js';
import { processDiscoveryItems,registerDiscoveryItems } from '../scraper/apify-food-discovery.js';
import { registerApifyImport,resumeApifyImport } from '../scraper/import-apify-instagram-deals.js';
import { resumeTikTokBrowserPosts } from './import-tiktok-browser-posts.mjs';
import { recordTikTokLead,recordTikTokOriginal,finishTikTokWork,buildDealFromPost,dedupeTikTokDeals } from '../scraper/tiktok-deals-scanner.js';

const now=new Date('2026-11-23T12:00:00Z');
const instagram='https://www.instagram.com/p/TestCoffee1/';
const caption='Zweiter Kaffee gratis bei Cafe Milano. Kaiserstraße 105, 1070 Wien. Gültig bis 30.11.2026.';
const seconds=+now/1000-1800;
const tiktok='https://www.tiktok.com/@cafemilano/video/'+String(BigInt(seconds)<<32n);
function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'discovery-work-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return {root,now,key:randomBytes(32).toString('hex')};
}

test('version-bound outboxes survive restarts, require exact receipts and reject double staging',t=>{
  const opts=fixture(t),work=openCollectorState('instagram-ai',opts);
  const post={url:instagram,caption};
  const row=work.receive(instagram,post);
  const deal={...post,id:'test',title:'Kaffee gratis',_discoveryWork:{key:'forged'}};
  work.stage(row,deal);
  assert.throws(()=>work.stage(row,deal),/handoff/);
  assert.equal(work.checkpoint().awaitingDelivery,1);
  const next=openCollectorState('instagram-ai',opts);
  assert.equal(next.receive(instagram,post),undefined);
  const changed=next.receive(instagram,{...post,caption:caption+' Nur mit Gutschein.'});
  assert.notEqual(changed.version,row.version);
  next.checkpoint();
  const attached=attachDiscoveryReceipts([deal],opts).deals[0];
  const ack={...opts,slackTs:'1795435200.000001',stage:'slack-delivered'};
  assert.equal(acknowledgeDiscoveryOutbox({...attached,title:'Changed offer'},ack).acknowledged,0);
  assert.equal(acknowledgeDiscoveryOutbox(attached,ack).acknowledged,1);
  const recovered=openCollectorState('instagram-ai',opts);
  assert.equal(recovered.receive(instagram,post),undefined);
  assert.equal(recovered.outgoing().length,0);
  assert.equal(recovered.pending()[0].version,changed.version);
  for(const file of discoveryStateFiles('instagram-ai',opts)) {
    assert.doesNotMatch(fs.readFileSync(path.join(opts.root,file),'utf8'),/TestCoffee1|Kaiserstraße|forged/);
  }
});

test('website pages with two offers remain unresolved until every action receives its own confirmation',()=>{
  const work=collectorState('vienna-websites',null,{now});
  const task={url:'https://demo.invalid/'};
  const row={status:'ok',checkedAt:now.toISOString(),homepageDeals:[
    {url:task.url,title:'Gratis Kaffee',id:'a',address:'1020 Wien'},
    {url:task.url,title:'Gratis Kaffee',id:'b',address:'1070 Wien'},
  ]};
  registerDailyPage(work,task,row);
  registerDailyPage(work,task,row);
  assert.equal(work.checkpoint().awaitingDelivery,2);
  const state=work.store;
  assert.equal(state.queue.length,1);
  assert.equal(state.queue[0].children.length,2);
  for(const stage of ['candidate-retained','slack-delivered','review-delivered']) {
    const child=state.outbox[0];
    state.receipts[discoveryReceiptKey(child.key,child.version)]={stage,key:child.key,version:child.version,
      candidateHash:discoveryCandidateHash(child.deal),slackTs:'1795435200.000001',at:now.toISOString()};
    if(stage!=='candidate-retained')state.outbox.shift();
    const resumed=collectorState('vienna-websites',state,{now});
    const counts=resumed.checkpoint();
    assert.equal(counts.pending,stage==='review-delivered'?0:1);
  }
});

test('one interrupted Apify carousel resumes from the first unread image and retains its prior OCR text',async t=>{
  const opts=fixture(t), work=openCollectorState('apify-discovery',opts);
  const item={url:instagram,caption:'Wien: Kaffee gratis!',timestamp:new Date(seconds*1000).toISOString(),
    ownerUsername:'cafemilano',displayUrl:'https://a.cdninstagram.com/a.jpg?sign=private',
    childPosts:[{displayUrl:'https://a.cdninstagram.com/b.jpg?sign=private'}]};
  registerDiscoveryItems(work,[item]);
  const first=await processDiscoveryItems([],{work,now,ocr:async raw=>{
    if(raw.displayUrl.includes('b.jpg'))throw Error('interrupted');
    return {ocrText:'Nur bei Abholung.'};
  }});
  assert.equal(first.report.openMedia,1);
  assert.equal(first.deals.length,0);
  const seen=[];
  const retry=await processDiscoveryItems([],{work:openCollectorState('apify-discovery',opts),now,ocr:async raw=>{
    seen.push(raw.displayUrl);return {ocrText:'Nur heute.'};
  }});
  assert.deepEqual(seen,[item.childPosts[0].displayUrl]);
  assert.equal(retry.report.openMedia,0);
  assert.match(retry.deals[0].ocrText,/Abholung/);
  assert.doesNotMatch(JSON.stringify(retry.report),/sign=private/);
});

test('technical pauses block media retrieval while keeping the open Apify input',async()=>{
  const work=collectorState('apify-discovery',null,{now});
  work.store.mediaHold='review';
  const item={url:instagram,caption,timestamp:seconds,ownerUsername:'cafemilano',displayUrl:'https://a.cdninstagram.com/a.jpg'};
  const result=await processDiscoveryItems([item],{work,now,ocr:()=>assert.fail()});
  assert.equal(result.report.ocrCalls,0);
  assert.equal(result.report.openMedia,1);
  assert.equal(result.report.candidateAudit[0].status,'pending');
});

test('Apify import resumes saved records, cannot extend review TTL and never forges an offer end',()=>{
  const work=collectorState('apify-import',null,{now});
  const item={url:instagram,caption:'Wien: Zweiter Kaffee gratis!',description:'Wien: Zweiter Kaffee gratis!',
    ownerUsername:'cafemilano',timestamp:seconds,locationText:'Wien',offerKind:'bogo'};
  registerApifyImport(work,[item]);
  const later=new Date(+now+3600000);
  const result=resumeApifyImport(collectorState('apify-import',work.store,{now:later}),[],later);
  assert.equal(result.deals.length,1);
  assert.equal(result.deals[0].expires,new Date(+now+72*3600000).toISOString());
  assert.equal(result.deals[0].expiryKind,'review-ttl');
});

test('Instagram keeps all inputs before ranking and preserves a paused original when no new results arrive',()=>{
  const work=collectorState('instagram-ai',null,{now});
  const candidates=Array.from({length:350},(_,i)=>makeCandidate({url:'https://www.instagram.com/p/Input'+i+'/',source:'deferred-web'}));
  const rows=registerInstagramInputs(work,candidates);
  assert.equal(rows.size,350);
  for(const row of rows.values()) work.defer(row,'web-access-paused');
  work.checkpoint();
  const resumed=collectorState('instagram-ai',work.store,{now:new Date(+now+9*86400000)});
  assert.equal(registerInstagramInputs(resumed,[]).size,350);
  assert.ok(resumed.pending().every(row=>row.firstSeenAt===now.toISOString()));
});

test('TikTok imports and anonymous originals retain their distinct trust boundaries',()=>{
  const work=collectorState('tiktok-import',null,{now});
  const imported=resumeTikTokBrowserPosts(work,[{url:tiktok,caption,createTime:seconds}],{now,previous:[]});
  assert.equal(imported.deals.length,1);
  assert.equal(work.outgoing().length,1);
  const browser=collectorState('tiktok-browser',null,{now});
  recordTikTokLead(browser,tiktok,true);
  const data={url:tiktok,accountHandle:'cafemilano',description:caption,timeDateTime:new Date(seconds*1000).toISOString()};
  assert.equal(recordTikTokOriginal(browser,tiktok,{...data,url:tiktok+'1'}),undefined);
  assert.equal(browser.pending().length,1);
  recordTikTokOriginal(browser,tiktok,data);
  const {deal}=buildDealFromPost(tiktok,data,{now});
  const result=finishTikTokWork(browser,[deal],new Map(),now);
  assert.equal(result.processing.awaitingDelivery,1);
  assert.equal(result.processing.pending,0);
  assert.equal(dedupeTikTokDeals([{...deal,validOn:'2026-11-23'},{...deal,validOn:'2026-11-24'}]).length,2);
  const stale=finishTikTokWork(browser,[],new Map(),new Date(+now+10*86400000));
  assert.equal(stale.deals.length,0);
  assert.equal(stale.processing.pending,1);
});

test('actual Slack delivery binds current terms, ignores injected handles and never exposes private references',async t=>{
  const opts=fixture(t),prior=process.env.DISCOVERY_STATE_KEY;
  process.env.DISCOVERY_STATE_KEY=opts.key;
  t.after(()=>{if(prior===undefined)delete process.env.DISCOVERY_STATE_KEY;else process.env.DISCOVERY_STATE_KEY=prior;});
  const {normalizeDealWithGraphEvidence,acknowledgeSlackDiscovery}=await import('../scraper/slack-notify.js');
  const source='instagram-ai';
  const work=openCollectorState(source,opts);
  const post={url:instagram,caption};
  const deal={...post,id:'test',title:'Kaffee gratis',price:0,conditions:'Nur heute',address:'Kaiserstraße 105, 1070 Wien'};
  work.stage(work.receive(instagram,post),deal);
  work.checkpoint();
  const raw={...deal,_discoveryWork:{key:'forged',source:'instagram-ai'}};
  const sent={...normalizeDealWithGraphEvidence(raw,source,new Map()),slackTs:'1795435200.000001'};
  assert.doesNotMatch(JSON.stringify(sent),/forged|_discoveryWork/);
  const ack=candidate=>acknowledgeSlackDiscovery(candidate,'slack-delivered',now,opts.root);
  await ack(sent); // No active pending file is not a valid match.
  assert.equal(openCollectorState(source,opts).outgoing().length,1);
  const dir=path.join(opts.root,'docs');
  fs.mkdirSync(dir);
  const file=path.join(dir,'deals-pending-instagram-ai.json');
  fs.writeFileSync(file,JSON.stringify({deals:[deal]}));
  for (const change of [{price:10},{conditions:'Nur für Mitglieder'},{address:'Schwedenplatz 1, 1010 Wien'}]) {
    await ack({...sent,...change});
  }
  assert.equal(openCollectorState(source,opts).outgoing().length,1);
  assert.equal((await ack(sent)).acknowledged,1);
  assert.equal(openCollectorState(source,opts).outgoing().length,0);
  assert.equal(fs.readFileSync(file,'utf8'),JSON.stringify({deals:[deal]}));
});

test('a negative TikTok verdict needs an actual readable complete video, confident exclusion and all speech and visual evidence',()=>{
  const data={url:tiktok,accountHandle:'cafemilano',description:'Das neue Café in Wien.',mediaType:'VIDEO',
    mediaUrl:'https://videos.invalid/video.mp4',timeDateTime:new Date(seconds*1000).toISOString()};
  const proof={ai:{isDeal:false,confidence:.95,exclusion:'generic-content'},visionImageCount:1,
    segments:{0:{complete:true,frames:['welcome'],positions:[0],audioTrack:true,duration:15,voice:['welcome']}}};
  const run=(delta,change={})=>{
    const work=collectorState('tiktok-browser',null,{now});
    recordTikTokOriginal(work,tiktok,{...data,...change},{allowMedia:true});
    finishTikTokWork(work,[],new Map([[tiktok,{...proof,...delta}]]),now,{mediaLlmMinConfidence:.84});
    return work.pending().length;
  };
  assert.equal(run({}),0);
  for(const delta of [{ai:{}},{ai:{...proof.ai,confidence:.4}},{ai:{...proof.ai,exclusion:'unreadable'}},
    {reviewGap:'video-next'},{truncatedText:true},{segments:{}},{retryableFailure:true},{warnings:['audio-unavailable']}]){
    assert.equal(run(delta),1);
  }
  assert.equal(run({},{mediaType:'IMAGE'}),1,'a thumbnail cannot exclude a full TikTok video');
});

test('incomplete Apify media and a post with no URL remain open even if the caption does not establish a deal',async()=>{
  const base={caption:'Unser Kaffee in Wien',timestamp:seconds,ownerUsername:'cafemilano'};
  const displayUrl='https://a.cdninstagram.com/a.jpg';
  const work=collectorState('apify-discovery',null,{now});
  const inputs=[{type:'Video',displayUrl},{type:'Image'},{type:'Image',displayUrl},
    {type:'Sidecar',displayUrl,childPosts:[{type:'Video',displayUrl}]},{type:'Image',displayUrl},
    {type:'Image',displayUrl},{type:'Image',displayUrl,childPosts:[{}]}]
    .map((fields,i)=>({...base,...fields,url:'https://www.instagram.com/p/Unclear'+i+'/'}));
  inputs.push({...base,caption:'Private body not in public report'});
  const answer=await processDiscoveryItems(inputs,{work,now,ocr:async raw=>{
    if(raw.url.includes('Unclear2'))return {ocrText:'',errors:[],warnings:['tesseract timeout']};
    if(raw.url.includes('Unclear4'))return {ocrText:'',errors:[]};
    if(raw.url.includes('Unclear5'))return {ocrText:'Wien',truncatedText:true};
    return {ocrText:'Wien',errors:[]};
  }});
  assert.equal(work.pending().length,8);
  assert.equal(Object.keys(work.store.decisions).length,0);
  assert.equal(answer.report.processing.closed,0);
  assert.equal(answer.deals.length,0);
  assert.doesNotMatch(JSON.stringify(answer.report),/Private body/);
});

import {classifyInstagramWork} from '../scraper/instagram-ai-agent.js';
const synthetic=i=>({url:'https://www.instagram.com/p/MockReview'+i+'/',title:'Unser Kaffee in Wien',
  description:'Aktuelle Informationen zum Café.',pubDate:new Date().toISOString(),pubDateSource:'instagram-graph-timestamp'});
const verdict=index=>({index,accept:false,confidence:.95,brand:'',title:'',description:'',category:'',
  expires:'',type:'rabatt',reason:'No discount'});
const answer=deals=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({deals})}}],
  usage:{prompt_tokens:100,completion_tokens:10,total_tokens:110}});
const noBill={enabled:true,apiKey:'fixture-only',now};

test('empty or repeated Instagram model rows are incomplete and halt the remaining batches with truthful metering',async()=>{
  for(const entries of [[],[0,0,2,3].map(verdict)]) {
    const work=collectorState('instagram-ai',null,{now});
    const batch=Array.from({length:6},(_,i)=>synthetic(i));
    const ready=registerInstagramInputs(work,batch);
    let calls=0;
    const {result}=await classifyInstagramWork(batch,work,ready,{...noBill,fetchImpl:async()=>{calls++;return answer(entries);}});
    assert.equal(calls,1);
    assert.equal(result.usage.totalTokens,110);
    assert.equal(result.health.code,'response-invalid');
    assert.equal(result.health.completedCandidates,0);
    assert.equal(result.health.deferredCandidates,6);
    assert.equal(work.pending().length,6);
    assert.ok(batch.every(c=>!c.modelReviewed));
  }
});

test('an interrupted Instagram submission never buys the same batch again and a completed batch is reused privately',async()=>{
  const candidate=synthetic(9),saved=[];
  const work=collectorState('instagram-ai',null,{now,save:(payload,commit)=>{
    if(commit.force)saved.push(structuredClone(payload));
  }});
  const ready=registerInstagramInputs(work,[candidate]);
  let sent=0;
  const {result}=await classifyInstagramWork([candidate],work,ready,{...noBill,fetchImpl:async()=>{
    sent++;assert.equal(saved[0].queue[0].model.status,'submitted');return answer([verdict(0)]);
  }});
  assert.equal(result.health.status,'ok');assert.equal(sent,1);
  assert.equal(saved[1].queue[0].model.status,'complete');
  for(const [index,snapshot] of saved.entries()) {
    const resume=collectorState('instagram-ai',snapshot,{now});
    const next={...candidate,modelReviewed:true};
    const active=registerInstagramInputs(resume,[next]);
    const replay=await classifyInstagramWork([next],resume,active,{...noBill,fetchImpl:()=>assert.fail('duplicate paid request')});
    assert.equal(replay.requested.length,0);
    assert.equal(Boolean(next.modelReviewed),index===1);
    if(!index)assert.equal(replay.result.health.receiptPending,1);
  }
});
