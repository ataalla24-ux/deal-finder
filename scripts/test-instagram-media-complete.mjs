import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {discoveryCandidateHash} from '../scraper/discovery-work-handoff.js';
import {buildConfig, runMetaInstagramCollector, normalizeGraphMediaItem, normalizeAdLibraryItem} from '../scraper/meta-instagram-deals.js';
import {enrichInstagramGraphMedia} from '../scraper/instagram-media-evidence.js';
import {selectEvidenceWindows} from '../scraper/instagram-media-segments.js';
import {mediaAnalysisIdentity,sealMediaDecision} from '../scraper/instagram-media-identity.js';
import {AiCreditDeferred} from '../scraper/ai-credit-budget.js';
import {fairMediaPackets} from '../scraper/instagram-media-selection.js';
import {createGraphCheckpoint, graphDiscoveryRecords, originalAdItem} from '../scraper/instagram-media-checkpoint.js';
import {saveDiscoveryState,loadDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';

const now = new Date('2026-12-17T22:00:00Z');
const at = h=>new Date(+now+h*3600000);
const cfg = buildConfig({OPENAI_API_KEY:'fake-offline',META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',
  META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1',META_INSTAGRAM_MEDIA_OCR_ENABLED:'1',
  META_INSTAGRAM_MEDIA_LLM_ENABLED:'1',META_INSTAGRAM_MEDIA_VISION_ENABLED:'1',
  META_INSTAGRAM_MEDIA_VISION_MAX_IMAGES_PER_POST:'2',META_INSTAGRAM_MEDIA_MAX_ASSETS_PER_POST:'4',
  META_INSTAGRAM_MEDIA_OCR_CONCURRENCY:'2'},now);
const row = (n,caption='Unser Kaffee im Wiener Café')=>({
  item:{id:String(n),username:'cafe',caption,timestamp:at(-1).toISOString(),
    media_type:'IMAGE',media_url:'https://cdninstagram.com/media/'+n,
    permalink:'https://www.instagram.com/p/Wien'+n+'/'},
  context:{sourceType:'account',sourceName:'@cafe',account:{username:'cafe',accountType:'merchant',category:'food'}},
});
const rows = count => Array.from({length:count},(_,i)=>row(1000+i));
const sample = (ocrText='1+1 gratis Kaffee in Wien')=>({
  ocrText,imageCount:1,assetCount:1,availableAssetCount:1,downloadAttempts:1,errors:[],warnings:[],
  visionImages:['data:image/jpeg;base64,QQ=='],
});
const negative = {isDeal:false,confidence:.99,offerText:'',locationText:'',validityText:'',exclusion:'generic-content'};
const reply = (val=negative)=>Response.json({output_text:JSON.stringify(val),status:'completed',
  usage:{input_tokens:7,output_tokens:2,total_tokens:9}});
const run = (entries,opts={},time=now)=>enrichInstagramGraphMedia(entries,cfg,time,{
  prioritizeOffers:true,tools:{tesseract:true},analyzeItem:async()=>sample(),
  openAiFetchImpl:async()=>reply(),mediaFetchImpl:assert.fail,evidenceReason:()=> 'no-concrete-offer',...opts});
const memory = (previous=null)=>{
  let state=previous;
  return {load:()=>state, save:p=>{state=structuredClone(p);},start:()=>createGraphCheckpoint({
    now,previous:state,owner:'offline',save:p=>{state=structuredClone(p);}})};
};
const outcomes = r => r.entries.map(entry=>({entry,outcome:{deal:null,rejection:'no-concrete-offer'}}));

test('reserve the full model timeout while still reading images at the end of a run',async t=>{
  t.mock.method(Date,'now',()=>+now);
  const deadline=+now+cfg.mediaLlmTimeoutMs;
  const store=memory(),cp=store.start(),entries=rows(1);
  cp.intake(entries);
  let calls=0;
  const request=async()=>{calls++;return reply();};
  const first=await run(entries,{deadline:deadline-1,checkpoint:cp,openAiFetchImpl:request});
  assert.equal(first.report.analyzed,1);
  assert.equal(first.report.aiCalls,0);
  assert.equal(first.report.runtimeDeferred,1);
  assert.equal(first.report.aiCircuit,null);
  assert.equal(calls,0);
  assert.equal(first.backlog.length,1);
  assert.ok(first.entries[0].item._mediaEvidence.aiPending);
  assert.ok(!store.load().inFlight);
  const retry=await run([],{deadline,backlog:first.backlog,cache:first.cache,openAiFetchImpl:request});
  assert.equal(calls,1);
  assert.equal(retry.report.aiCalls,1);
  assert.equal(retry.backlog.length,0);
});

test('queuing saved OCR is not a new image read or a reason to rewrite its evidence',async t=>{
  t.mock.method(Date,'now',()=>+now);
  const deadline=+now+cfg.mediaLlmTimeoutMs-1;
  const initial=await run(rows(48),{deadline,openAiFetchImpl:assert.fail});
  assert.equal(initial.backlog.length,48);
  const original=structuredClone(initial.cache);
  const packets=[];
  const checkpoint={unconfirmed:()=>false,beforeModel:assert.fail,afterModel:assert.fail,
    packet:batch=>packets.push(batch.length)};
  const waiting=await run([],{deadline,backlog:initial.backlog,cache:initial.cache,checkpoint,
    analyzeItem:assert.fail,openAiFetchImpl:assert.fail},at(1));
  assert.equal(waiting.report.localReview.priorScreened,48);
  assert.equal(waiting.report.analyzed,0);
  assert.equal(waiting.report.withOcrText,0);
  assert.equal(waiting.report.ocrReused,0);
  assert.deepEqual(waiting.report.audit.analyzedIds,[]);
  assert.equal(waiting.report.totalModelCalls,0);
  assert.deepEqual(packets,[]);
  assert.deepEqual(waiting.cache,original);
  assert.deepEqual(waiting.backlog,initial.backlog);

  const reads=[],before=[],after=[];
  const paused=await run([],{backlog:waiting.backlog,cache:waiting.cache,
    checkpoint:{...checkpoint,beforeModel:e=>before.push(e.item.id),afterModel:e=>after.push(e.item.id)},
    analyzeItem:async item=>{reads.push(item.id);return sample();},
    openAiFetchImpl:async()=>{
      await new Promise(resolve=>setImmediate(resolve));
      return Response.json({error:{code:'rate_limit_exceeded'}},{status:429,headers:{'retry-after':'5400'}});
    }},at(2));
  assert.equal(reads.length,1);
  assert.deepEqual(before,reads);
  assert.deepEqual(after,reads);
  assert.equal(paused.report.totalModelCalls,1);
  assert.equal(paused.report.analyzed,1);
  assert.equal(paused.report.ocrReused,1);
  assert.equal(paused.report.withOcrText,1);
  assert.equal(paused.report.audit.analyzedIds.length,1);
  assert.deepEqual(packets,[1]);
  assert.equal(paused.backlog.length,48);
  assert.ok(Date.parse(paused.report.aiCircuit.retryAt)>=+at(2)+5400000);
  for (const entry of paused.backlog) {
    const id=entry.item.id;
    if (reads.includes(id)) continue;
    assert.deepEqual(paused.cache[id],original[id]);
    assert.equal(entry.mediaLastAttemptAt,now.toISOString());
  }
  const resumed=await run([],{backlog:paused.backlog,cache:paused.cache},at(4));
  assert.equal(resumed.report.totalModelCalls,48);
  assert.equal(new Set(resumed.report.audit.aiCallIds).size,48);
  assert.equal(resumed.backlog.length,0);
});

test('a slow pre-send save leaves no ambiguous receipt and the next run can resume',async t=>{
  let clock=+now,calls=0,before=0,after=0;
  t.mock.method(Date,'now',()=>clock);
  const store=memory(),cp=store.start(),entries=rows(1);
  cp.intake(entries);
  const r=await run(entries,{deadline:clock+cfg.mediaLlmTimeoutMs+5000,checkpoint:{
    ...cp,beforeModel(...args){before++;const result=cp.beforeModel(...args);clock+=5001;return result;},
    afterModel(...args){after++;return cp.afterModel(...args);},
  },openAiFetchImpl:async()=>{calls++;return reply();}});
  assert.deepEqual([before,after,calls],[1,1,0]);
  assert.equal(r.report.runtimeDeferred,1);
  assert.equal(r.report.aiCalls,0);
  assert.equal(r.report.aiCircuit,null);
  assert.equal(store.load().inFlight,null);
  const next=store.start();
  assert.equal(next.unconfirmed(entries[0]),false);
  const retry=await run([],{...next.resume(),checkpoint:next});
  assert.equal(retry.report.aiCalls,1);
  assert.equal(retry.backlog.length,0);
});

test('an actual transport timeout after admission still requires a provider receipt',async()=>{
  const r=await run(rows(2),{openAiFetchImpl:async()=>{throw new DOMException('timeout','TimeoutError');}});
  assert.equal(r.report.aiCalls,1);
  assert.ok(r.report.aiCircuit?.needsReceipt);
  assert.equal(r.backlog.length,2);
});

test('every packet reserves positions for old, urgent, first-read and diverse sources',()=>{
  const data=rows(130);
  data.forEach((e,i)=>{
    if (i<100) e.mediaLastAttemptAt=at(-1).toISOString();
    if (i>106) e.mediaQueuedAt=at(-120).toISOString();
    if (i>112) e.item.timestamp=at(-163).toISOString();
    if (i===85) e.item.username='other';
  });
  const result=fairMediaPackets(data,now);
  assert.equal(new Set(result).size,130);
  assert.ok(result.slice(0,8).some(r=>r.item.username==='other'));
  for (const offset of [0,16]) {
    const packet=result.slice(offset,offset+16);
    assert.ok(packet.some(r=>r.mediaQueuedAt));
    assert.ok(packet.some(r=>r.item.timestamp===at(-163).toISOString()));
    assert.ok(packet.some(r=>!r.mediaLastAttemptAt));
  }
});

test('one rejected image and one invalid metered result never release or block the next valid case',async()=>{
  for (const bad of [()=>Response.json({error:{code:'invalid_image',message:'secret'}},{status:400}),()=>reply({wrong:'secret'})]) {
    let calls=0;
    const r=await run(rows(23),{openAiFetchImpl:async()=>++calls===1?bad():reply()});
    assert.equal(r.report.aiCalls,23);
    assert.equal(r.report.itemErrors,1);
    assert.equal(r.report.aiCircuit,null);
    assert.equal(r.backlog.length,1);
    assert.equal(r.report.textScreen.calls,0);
    assert.doesNotMatch(JSON.stringify(r),/secret/);
    const later=await run([],{backlog:r.backlog,cache:r.cache,openAiFetchImpl:assert.fail},at(1));
    assert.equal(later.report.aiCalls,0);
    assert.equal(later.backlog.length,1);
  }
});
test('a Retry-After wins over an image-specific error, consecutive attempts do not shift the deadline',async()=>{
  const r=await run(rows(20),{openAiFetchImpl:async()=>Response.json({error:{code:'invalid_image'}},
    {status:400,headers:{'retry-after':'14400'}})});
  assert.equal(r.report.aiCalls,1);
  assert.equal(r.report.analyzed,20);
  assert.ok(Date.parse(r.report.aiCircuit.retryAt)>=+at(4));
  const later=await run([row(2222)],{cache:r.cache,backlog:r.backlog,openAiFetchImpl:assert.fail},at(1));
  assert.equal(later.report.aiCalls,0);
  assert.equal(later.report.analyzed,1);
  assert.equal(later.report.aiCircuit.retryAt,r.report.aiCircuit.retryAt);
});
test('uncertain paid delivery remains open across restart without resending the same item',async()=>{
  const first=await run(rows(3),{openAiFetchImpl:async()=>{throw new Error('test network reset');}});
  assert.equal(first.report.aiCalls,1);
  assert.equal(first.report.unconfirmedRequests,1);
  const later=await run([],{backlog:first.backlog,cache:first.cache},at(1));
  assert.equal(later.report.aiCalls,2);
  assert.equal(later.report.unconfirmedRequests,1);
  assert.equal(later.backlog.length,1);
});
test('saved OCR can close a matched editorial photo locally, but a bare notice cannot hide a separate image offer',async()=>{
  const caption='Wir bleiben in der Winterpause wegen Umbau bis Montag geschlossen.';
  const r=await run([row(11,caption),row(12,caption)],{
    analyzeItem:async item=>item.id==='11'?sample(caption):sample('1+1 Pizza gratis in Wien'),
    openAiFetchImpl:async()=>Response.json({error:{code:'rate_limit_exceeded'}},{status:429})});
  assert.equal(r.report.localReview.closedBeforeOcr,0);
  assert.equal(r.report.localReview.closedAfterOcr,1);
  assert.equal(r.report.analyzed,2);
  const r2=await run([row(11,caption)],{cache:{11:{...r.cache[11],aiPending:true}},localOnly:true,
    openAiFetchImpl:assert.fail,analyzeItem:assert.fail});
  assert.equal(r2.report.savedOcrScreened,1);
  assert.equal(r2.report.localReview.closedBeforeOcr,1);
  assert.equal(r2.report.aiCalls,0);
  const r3=await run([row(11,caption+' Aber 1+1 Kaffee!')],{cache:{11:{...r.cache[11],aiPending:true}},localOnly:true});
  assert.equal(r3.report.localReview.closed,0);
});
test('unreadable image, sampled reel and partial original remain explicitly incomplete',async()=>{
  const entries=rows(3);
  entries[1].item.media_type='VIDEO';
  const r=await run(entries,{analyzeItem:async item=>({...sample(),partialOriginal:item.id==='1002'}),
    classifyOcr:async input=>({...negative,exclusion:'generic-content'})});
  assert.equal(r.report.coverageGaps['video-or-audio-unsampled'],1);
  assert.equal(r.report.coverageGaps['partial-original'],1);
  assert.equal(r.backlog.length,2);
  const unreadable=await run([row(111)],{openAiFetchImpl:async()=>reply({...negative,exclusion:'unreadable'})});
  assert.equal(unreadable.backlog.length,1);
  assert.equal(unreadable.report.coverageGaps['uncertain-model'],1);
});
test('interrupted model request retains identity and restarts other rows with an encrypted local checkpoint',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ig-resume-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const settings={root,key:'aa'.repeat(32),now},source='meta-instagram';
  const save=p=>saveDiscoveryState(source,p,settings),load=()=>loadDiscoveryState(source,settings);
  const entries=rows(3), first=createGraphCheckpoint({owner:'fixture',now,save});
  first.intake(entries);
  first.beforeModel(entries[0],{...sample(),visionImages:undefined});
  const resumed=createGraphCheckpoint({owner:'fixture-2',now,previous:load(),save});
  const state=resumed.resume();
  const r=await run([],{...state,checkpoint:resumed});
  assert.equal(r.report.aiCalls,2);
  assert.equal(r.report.unconfirmedRequests,1);
  resumed.resolve(r,outcomes(r),new Map());
  assert.equal(load().queue.length,1);
  assert.equal(load().queue[0].reason,'model-receipt-pending');
  assert.equal(graphDiscoveryRecords(load()).filter(row=>row.status==='excluded').length,2);
  assert.doesNotMatch(JSON.stringify(graphDiscoveryRecords(load())),/Wien|Kaffee|cdninstagram/);
});
test('age-outs never appear as rejected or complete, even across a later run',async()=>{
  const store=memory(),cp=store.start();
  const old=row(1234);old.item.timestamp=at(-186).toISOString();
  cp.intake([old]);
  const r=await run([],{backlog:[old],checkpoint:cp});
  assert.equal(r.report.audit.expiredUnattempted,1);
  cp.resolve(r,outcomes(r),new Map());
  assert.equal(store.load().queue[0].reason,'age-window-unreviewed');
  assert.equal(graphDiscoveryRecords(store.load())[0].status,'open');
  assert.equal(store.start().resume().backlog.length,0);
});
test('a failed durable reservation prevents submission, no state loss or synthetic negative',async()=>{
  const state=memory();
  let model=0;
  const cp=createGraphCheckpoint({now,owner:'worker',save:p=>{
    if (p.inFlight) throw Error('failed checkpoint'); state.save(p);
  }});
  cp.intake(rows(1));
  await assert.rejects(run(rows(1),{checkpoint:cp,openAiFetchImpl:async()=>{model++;return reply();}}),/failed checkpoint/);
  assert.equal(model,0);
  assert.equal(state.load().queue.length,1);
  assert.equal(state.load().inFlight,null);
});
test('exact handoff only, non-terminal processing receipts never close a Graph candidate',async()=>{
  const store=memory(), cp=store.start(),input=row(1234);
  const deal={id:'meta-ig-1234',title:'Kaffee',url:input.item.permalink};
  cp.intake([input]);
  cp.resolve({report:{audit:{}},cache:{},backlog:[]},[{entry:input,outcome:{deal}}],new Map([[deal.id,deal]]));
  const payload=store.load(),candidate=payload.outbox[0];
  const key=discoveryReceiptKey(candidate.key,candidate.version);
  assert.equal(graphDiscoveryRecords(payload)[0].status,'candidate');
  payload.receipts[key]={key:candidate.key,version:candidate.version,at:now.toISOString(),stage:'queued'};
  assert.equal(graphDiscoveryRecords(payload)[0].status,'candidate');
  payload.receipts[key].stage='slack-delivered';
  payload.receipts[key].candidateHash=discoveryCandidateHash({...deal,title:'changed'});
  assert.equal(graphDiscoveryRecords(payload)[0].status,'candidate');
  payload.receipts[key].candidateHash=discoveryCandidateHash(deal);
  assert.equal(graphDiscoveryRecords(payload)[0].status,'handed-off');
});
test('stored-only mode does not contact Graph or Ads, while offline mode also avoids media and AI',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ig-stored-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const statePath=join(root,'state.json');
  writeFileSync(statePath,JSON.stringify({mediaBacklog:rows(3)}));
  for (const offline of [true,false]) {
    let graph=0,model=0,media=0;
    const result=await runMetaInstagramCollector({env:{[offline?'META_INSTAGRAM_BACKLOG_ONLY':'META_INSTAGRAM_REPLAY_STORED']:'1'},
      now,write:false,config:{...cfg,statePath,outputPath:join(root,'pending.json'),
        graphEvidencePath:join(root,'evidence.json'),instagramAccessToken:'x',instagramUserId:'123',
        adLibraryToken:'x',hashtags:[],dailyCoverage:false},discoveryStore:memory(),
      mediaTools:{tesseract:true},analyzeMediaItem:async()=>{media++;return sample();},
      openAiFetchImpl:async()=>{model++;return reply();},fetchImpl:async()=>{graph++;throw Error('no live calls');}});
    assert.equal(graph,0); assert.equal(model,offline?0:3); assert.equal(media,offline?0:3);
    assert.equal(result.report.sources.instagramGraph.fetched,0);
    assert.equal(result.report.sources.instagramGraph.mediaEvidence.aiCalls,model);
    assert.equal(result.report.discoveryWork.open,offline?3:0);
  }
});
test('a later carousel panel is read inside the original per-post allowance, never closed from a sample',async()=>{
  const entry=row(731);
  const album=rows(6).map(e=>e.item);
  entry.item.media_type='CAROUSEL_ALBUM';
  entry.item.children={data:album};
  const touched=[];
  const opts={analyzeItem:undefined,tools:{tesseract:true},mediaFetchImpl:async url=>{
    touched.push(url);return new Response(Uint8Array.of(255,216,1,255,217),{headers:{'content-type':'image/jpeg'}});
  },execFileImpl:async()=>({stdout:touched.length===6?'Heute Gratis-Kaffee':'Unser Team heißt euch willkommen'})};
  const first=await run([entry],opts);
  assert.equal(first.report.aiCalls,0);
  assert.equal(first.report.downloadAttempts,4);
  assert.equal(first.report.coverageGaps['carousel-next'],1);
  assert.equal(first.backlog.length,1);
  let caption;
  const next=await run([],{...opts,cache:first.cache,backlog:first.backlog,
    classifyOcr:async input=>{caption=input.ocrText;return negative;}},at(1));
  assert.equal(next.report.downloadAttempts,2);
  assert.deepEqual(touched,album.map(item=>item.media_url));
  assert.match(caption,/Gratis-Kaffee/);
  assert.equal(next.report.coverageGaps['carousel-visual-coverage'],1);
  assert.equal(next.backlog.length,1);
});
test('artificial OCR chunk separators never cut an original within the prompt limit',()=>{
  const text='Café '.repeat(600).trim();
  for (const raw of [text,text+'!']) {
    const selected=selectEvidenceWindows([{text:raw}],3000);
    assert.equal(selected.truncated,false);
    assert.equal(selected.text,raw);
  }
  assert.equal(selectEvidenceWindows([{text:text+'!!'}],3000).truncated,true);
});

function denseAlbum(length=1000) {
  const entry=row(790),inputs=[];
  entry.item.media_type='CAROUSEL_ALBUM';
  entry.item.children={data:rows(4).map(r=>r.item)};
  const parts=Array.from({length:4},(_,i)=>'Bild '+i+' '+String(i).repeat(length)+' Ende '+i);
  const opts={analyzeItem:undefined,tools:{tesseract:true},mediaFetchImpl:async url=>
    new Response(Uint8Array.of(255,216,Number(new URL(url).pathname.at(-1)),255,217),{headers:{'content-type':'image/jpeg'}}),
    execFileImpl:async(cmd,[file])=>({stdout:parts[readFileSync(file)[2]]}),
    classifyOcr:async input=>{inputs.push(input);return negative;}};
  return {entry,inputs,parts,opts};
}

test('a long photo album closes only once the full text of every displayed pair was reviewed',async()=>{
  const {entry,inputs,parts,opts}=denseAlbum(),store=memory(),cp=store.start();
  cp.intake([entry]);
  const first=await run([entry],{...opts,checkpoint:cp});
  assert.deepEqual(first.cache[790].panels.reviewed,[0,1]);
  assert.equal(first.cache[790].reviewGap,'carousel-visual-coverage');
  assert.equal(first.cache[790].truncatedText,true);
  assert.equal(first.report.aiCalls,1);
  const next=await run([],{...opts,...store.start().resume()},at(1));
  assert.equal(next.report.aiCalls,1);
  assert.equal(next.report.downloadAttempts,2);
  assert.equal(next.cache[790].coverageReceipt.originals,4);
  assert.equal(next.backlog.length,0);
  assert.equal(inputs.length,2);
  for (const [n,input] of inputs.entries()) {
    assert.ok(input.ocrText.length<=3000);
    assert.deepEqual(input.visionImages.map(url=>Buffer.from(url.split(',')[1],'base64')[2]),[2*n,2*n+1]);
    for (const text of parts.slice(n*2,n*2+2)) assert.ok(input.ocrText.includes(text));
  }
});

test('legacy excerpts, altered progress and changed originals never count as completed group reviews',async()=>{
  for (const mode of ['legacy','altered','edited-ai','bytes','unconfirmed','uncertain','expired']) {
    const {entry,opts}=denseAlbum();
    const {cache,backlog}=await run([entry],opts);
    const prior=cache[790];
    if (mode==='legacy' || mode==='unconfirmed') {
      prior.reviewGap='truncated-text';
      prior.panels.reviewed=[0,1,2,3];
      delete prior.panels.photoTextProof;
    }
    if (mode==='altered') prior.panels.reviewed.push(2);
    if (mode==='edited-ai') prior.ai={...negative,confidence:.95};
    if (mode==='bytes') opts.mediaFetchImpl=async()=>new Response(Uint8Array.of(255,216,99,255,217),
      {headers:{'content-type':'image/jpeg'}});
    if (mode==='unconfirmed') opts.checkpoint={unconfirmed:()=>true};
    if (mode==='uncertain') opts.classifyOcr=async()=>({...negative,confidence:.3});
    const next=await run([],{...opts,cache,backlog},at(mode==='expired'?25:1));
    assert.equal(next.backlog.length,1,mode);
    assert.ok(!next.cache[790]?.coverageReceipt,mode);
    assert.equal(next.report.aiCalls,Number(!['unconfirmed','bytes'].includes(mode)),mode);
    if (['legacy','altered','edited-ai'].includes(mode)) assert.deepEqual(next.cache[790].panels.reviewed,[0,1]);
    if (mode==='unconfirmed') assert.equal(next.report.downloadAttempts,0);
  }
});

test('uncoverable album OCR stays open without endlessly submitting the same excerpt',async()=>{
  for (const length of [1600,4300]) {
    const {entry,opts}=denseAlbum(length);
    let result=await run([entry],opts);
    for (const hour of [1,2]) {
      result=await run([],{...opts,cache:result.cache,backlog:result.backlog},at(hour));
      assert.equal(result.cache[790].reviewGap,'truncated-text');
      assert.equal(result.backlog.length,1);
      assert.equal(result.report.aiCalls,Number(hour===1));
    }
  }
});

test('same-byte cached decisions survive a checkpoint, changed media require current evidence',async()=>{
  const store=memory(),cp=store.start();
  const entries=[row(23)];
  const opts={analyzeItem:undefined,tools:{tesseract:true},mediaFetchImpl:async ()=>
    new Response(Uint8Array.of(255,216,1,255,217),{headers:{'content-type':'image/jpeg'}}),
  execFileImpl:async()=>({stdout:'Gratis-Kaffee für Privatkunden'})};
  cp.intake(entries);
  const first=await run(entries,{...opts,checkpoint:cp});
  assert.equal(first.report.aiCalls,1);
  const state=store.start().resume();
  const next=await run([],{...opts,...state},at(1));
  assert.equal(next.report.aiCalls,0);
  assert.equal(next.report.downloadAttempts,0);
  const changed=row(23);
  changed.item.media_url+='?sig=changed';
  const after=await run([changed],{...opts,...state,mediaFetchImpl:async()=>
    new Response(Uint8Array.of(255,216,2,255,217),{headers:{'content-type':'image/jpeg'}})},at(1));
  assert.equal(after.report.aiCalls,1);
  assert.equal(after.report.downloadAttempts,1);
});
test('only an exact fresh album reread may reuse a complete sealed negative within the original day',async()=>{
  const album=(sig='old')=>{
    const entry=row(732);
    entry.item.media_type='CAROUSEL_ALBUM';
    entry.item.children={data:rows(2).map(({item})=>({...item,media_url:item.media_url+'?sig='+sig}))};
    return entry;
  };
  const image=n=>new Response(Uint8Array.of(255,216,n,255,217),{headers:{'content-type':'image/jpeg'}});
  const opts={analyzeItem:undefined,tools:{tesseract:true},
    mediaFetchImpl:async url=>image(url.includes('1000')?1:2),
    execFileImpl:async()=>({stdout:'Gratis-Kaffee für Privatkunden'})};
  const first=await run([album()],opts);
  assert.equal(first.report.aiCalls,1);
  const original=first.cache['732'];
  assert.deepEqual(original.coverageReceipt,{version:1,originals:2,videos:0});
  const repeat=async(change=()=>{},hour=2)=>{
    const prior=structuredClone(original);
    delete prior.panels; // compact, previously sealed work record
    const entry=album('new'), options={...opts,cache:{732:prior}};
    change(entry,options,prior);
    return run([entry],options,at(hour));
  };
  const same=await repeat();
  assert.equal(same.report.downloadAttempts,2);
  assert.equal(same.report.aiCalls,0);
  assert.equal(same.report.contentReused,1);
  assert.equal(same.report.ocrReused,0);
  assert.equal(same.backlog.length,0);
  assert.deepEqual(same.cache['732'].panels.reviewed,[0,1]);
  assert.equal(same.cache['732'].analyzedAt,original.analyzedAt);
  assert.equal(same.cache['732'].ocrAnalyzedAt,original.ocrAnalyzedAt);
  assert.deepEqual(same.cache['732'].mediaIdentity,original.mediaIdentity);
  for (const change of [
    e=>e.item.children.data.reverse(), e=>{e.item.caption+=' Neu';},
    e=>{e.context.account.category='bakery';},
    (_,o)=>{o.mediaFetchImpl=async()=>image(7);},
    (_,o)=>{o.execFileImpl=async()=>({stdout:'Heute 1+1 gratis Wien'});},
    (_,o,p)=>{p.coverageReceipt.originals=1;}, (_,o,p)=>{p.ai.confidence=.98;},
    (_,o,p)=>{p.mediaIdentity.decision='0'.repeat(64);},
  ]) {
    const changed=await repeat(change);
    assert.equal(changed.report.contentReused,0,String(change));
    assert.equal(changed.report.aiCalls,1,String(change));
  }
  const expired=await repeat(undefined,25);
  assert.equal(expired.report.contentReused,0);
  assert.equal(expired.report.aiCalls,1);
  for (const change of [e=>{e.item.children.paging={next:'more'};},
    (_,o)=>{o.shouldClassifyEvidence=()=>false;},
    (_,o)=>{o.mediaFetchImpl=async url=>url.includes('1000')?image(1):new Response('',{status:404});}]) {
    const incomplete=await repeat(change);
    assert.equal(incomplete.report.contentReused,0);
    assert.equal(incomplete.backlog.length,1);
  }
});
test('scene changes can displace an evenly spaced sample without increasing the frame count',async()=>{
  const {framePositions}=await import('../scraper/instagram-media-evidence.js');
  const sampled=await framePositions(40,4,'video.mp4',cfg,async binary=>{
    assert.equal(binary,'ffmpeg');return {stderr:'pts_time:2.5 scene\npts_time:27 scene\npts_time:99 invalid'};
  });
  assert.deepEqual(sampled,[2.65,15,27.15,35]);
  assert.deepEqual(await framePositions(40,4,'video.mp4',cfg,async()=>{throw Error('ffmpeg unavailable');}),[5,15,25,35]);
});
test('Ad Library checkpoint never retains snapshot credentials and binds decisions to full ad revisions',()=>{
  const store=memory(),cp=store.start();
  const first={id:'123',ad_snapshot_url:'https://example.net/?access_token=secret-key',ad_creative_bodies:['Unsere Pizza']};
  const next={...first,ad_creative_bodies:['Unsere Pizza heute gratis!']};
  cp.ads([first,next]);
  cp.resolve({report:{audit:{}},cache:{},backlog:[]},[],new Map(),new Map([[cp.adVersion(first),{rejection:'no-concrete-offer'}]]));
  assert.equal(store.load().queue.length,2);
  assert.equal(store.load().queue[1].reason,'ad-received');
  assert.equal(store.start().resume().backlog.length,0);
  assert.doesNotMatch(JSON.stringify(store.load()),/secret-key|access_token|ad_snapshot_url/);
});
test('large creatives keep full ad identities and free space for ordinary media after an encrypted restart',()=>{
  const root=mkdtempSync(join(tmpdir(),'ig-creative-'));
  const opts={root,key:'03'.repeat(32)},source='meta-instagram';
  const raw={id:'789',page_name:'Bäckerei',ad_snapshot_url:'https://example.net/?access_token=must-not-store',
    ad_creative_bodies:Array.from({length:15},(_,i)=>'Gratis ☕ Wien '.repeat(4000)+i)};
  const store=memory(),cp=store.start();
  cp.ads([raw]);
  const original=originalAdItem(store.load().queue[0]);
  assert.deepEqual(original.ad_creative_bodies,raw.ad_creative_bodies);
  assert.equal(original.hadSnapshot,true);
  assert.doesNotMatch(JSON.stringify(original),/must-not-store|access_token|ad_snapshot_url/);
  const legacy=structuredClone(store.load());
  legacy.queue[0].item=original;
  const narrow={...opts,maxStateBytes:32768};
  const save=p=>saveDiscoveryState(source,p,opts);
  try {
    assert.throws(()=>saveDiscoveryState(source,legacy,narrow),{code:'DISCOVERY_STATE_CAPACITY'});
    save(legacy);
    const start=()=>createGraphCheckpoint({previous:loadDiscoveryState(source,opts),now,owner:'offline',save});
    start().intake([row(733)]);
    const saved=loadDiscoveryState(source,narrow);
    assert.ok(saved.queue[0].item.creativeArchive);
    assert.deepEqual(originalAdItem(saved.queue[0]),original);
    assert.equal(saved.queue[0].version,cp.adVersion(raw));
    assert.equal(saved.queue[0].firstSeenAt,legacy.queue[0].firstSeenAt);
    assert.equal(start().resume().backlog.length,1);
    const newAd={...raw,ad_creative_bodies:[...raw.ad_creative_bodies,'neue Aktion']};
    start().ads([newAd]);
    assert.notEqual(cp.adVersion(newAd),cp.adVersion(raw));
    start().resolve({report:{audit:{}},cache:{},backlog:[]},[],new Map(),new Map([[cp.adVersion(newAd),{rejection:'non-food-ad'}]]));
    const end=loadDiscoveryState(source,narrow);
    assert.equal(end.queue.length,2);
    assert.equal(end.queue[0].reason,'version-changed');
    assert.deepEqual(originalAdItem(end.queue[0]),original);
    assert.equal(Object.values(end.decisions)[0].version,cp.adVersion(newAd));
    assert.equal(end.outbox.length,0);
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('ad archives fail closed on changed evidence, lengths, malformed encoding or wrong revision',()=>{
  const store=memory();
  store.start().ads([{id:'9',ad_creative_bodies:['Essen'.repeat(2000)]}]);
  for(const mutate of [
    r=>{r.version='0'.repeat(64);},r=>{r.item.id='10';},r=>{r.item.creativeArchive.bytes--;},
    r=>{r.item.creativeArchive.bytes=9*1024*1024;},r=>{r.item.creativeArchive.data+='!';},
    r=>{r.item.ad_creative_bodies=[];},r=>{r.item.creativeArchive.codec='unknown';},
  ]){
    const ad=structuredClone(store.load().queue[0]);
    mutate(ad);
    assert.throws(()=>originalAdItem(ad));
  }
});
test('the public cache size cannot hide an active encrypted task at intake',async()=>{
  const {pruneMediaCache}=await import('../scraper/instagram-media-cache.js');
  const cache=Object.fromEntries(Array.from({length:3333},(_,i)=>[String(i),{analyzedAt:at(-1).toISOString()}]));
  const ids=new Set(Object.keys(cache));
  assert.equal(Object.keys(pruneMediaCache(cache,now,7,ids)).length,3000);
  assert.equal(Object.keys(pruneMediaCache(cache,now,7,ids,true)).length,3333);
});

function videoFixture({audio=true,duration=130,stamp=0}={}) {
  const bytes=Buffer.alloc(64,stamp);
  bytes.write('ftyp',4);
  const counters={downloads:0,windows:[],ocr:0,peak:0,active:0};
  const mediaFetchImpl=async url=>{
    counters.downloads++;
    return new Response(bytes,{headers:{'content-type':url.endsWith('779')?'video/mp4':'image/jpeg'}});
  };
  const execFileImpl=async(binary,args)=>{
    if (binary==='ffprobe') return {stdout:JSON.stringify({format:{duration},
      streams:[{codec_type:'video',width:360,height:720},...(audio?[{codec_type:'audio'}]:[])]})};
    if (binary==='ffmpeg' && args.at(-1)==='-') return {stderr:''};
    if (binary==='ffmpeg') {
      writeFileSync(args.at(-1),args.includes('-ss') ? Buffer.from(args[args.indexOf('-ss')+1]) : bytes);
      return {stdout:''};
    }
    assert.equal(binary,'tesseract');
    counters.active++;
    counters.peak=Math.max(counters.peak,counters.active);
    const count=++counters.ocr;
    await new Promise(resolve=>setImmediate(resolve));
    counters.active--;
    return {stdout:count===32?'Gratis-Kaffee für alle Gäste':'Kaffee in Wien'};
  };
  const audioWindow=async (source,{audioWindowStart:start,remainingMs})=>{
    assert.deepEqual(source,bytes);
    assert.ok(remainingMs>0 && remainingMs<=90000);
    counters.windows.push(start);
    return {status:'completed',duration,start,seconds:Math.min(duration-start,60),warnings:[],
      speech:start===120?'Geheimtipp Gratis-Kaffee, bis 24.12. in der Teststraße':'Hallo Wien'};
  };
  const entry=row(779);
  entry.item.media_type='VIDEO';
  entry.item.thumbnail_url='https://cdninstagram.com/media/thumbnail';
  return {entry,counters,opts:{analyzeItem:undefined,tools:{tesseract:true,ffmpeg:true,ffprobe:true},
    mediaFetchImpl,execFileImpl,audioWindow}};
}

const videoRun=(rows,opts,time=now,ready=true)=>enrichInstagramGraphMedia(rows,
  {...cfg,mediaAudioReady:ready,mediaOcrWorkers:4},time,{prioritizeOffers:true,
    openAiFetchImpl:assert.fail,evidenceReason:()=> 'no-concrete-offer',classifyOcr:async()=>negative,...opts});

test('one local video read covers every four-second interval and speech window without enlarging the vision call',async()=>{
  const {entry,counters,opts}=videoFixture();
  let payload;
  const r=await videoRun([entry],{...opts,classifyOcr:async input=>{payload=input;return negative;}});
  assert.equal(counters.downloads,1);
  assert.deepEqual(counters.windows,[0,60,120]);
  assert.equal(counters.ocr,33);
  assert.ok(counters.peak>0 && counters.peak<=4);
  assert.equal(r.report.videoFrames,33);
  assert.equal(r.report.audioWindows,3);
  assert.equal(r.report.aiCalls,1);
  assert.equal(payload.visionImages.length,2);
  assert.match(payload.ocrText,/Gratis-Kaffee/);
  assert.match(payload.speech,/Geheimtipp/);
  assert.doesNotMatch(payload.ocrText,/Geheimtipp/);
  assert.equal(r.backlog.length,0);
  assert.equal(r.cache['779'].segments[0].frames.length,33);
  assert.match(r.cache['779'].segments[0].sha,/^[a-f0-9]{64}$/);
  assert.ok(r.cache['779'].segments[0].frames.every(frame=>/^[a-f0-9]{64}$/.test(frame.sha)));
});

test('silence proven by absent track is distinct from an unavailable speech decoder, and renewal reuses exact frame receipts',async()=>{
  const silent=videoFixture({audio:false,duration:7});
  const complete=await videoRun([silent.entry],silent.opts,now,false);
  assert.equal(complete.backlog.length,0);
  assert.equal(complete.report.audioWindows,0);
  const {entry,counters,opts}=videoFixture({duration:7});
  const paused=await videoRun([entry],opts,now,false);
  assert.equal(paused.backlog.length,1);
  assert.equal(paused.report.coverageGaps['audio-unavailable'],1);
  assert.equal(paused.report.aiCalls,0);
  const stillPaused=await videoRun([],{...opts,cache:paused.cache,backlog:paused.backlog},at(1),false);
  assert.equal(stillPaused.report.downloadAttempts,0);
  const restored=await videoRun([],{...opts,cache:paused.cache,backlog:paused.backlog},at(2));
  assert.equal(restored.report.videoFrames,0);
  assert.equal(restored.report.audioWindows,1);
  assert.equal(restored.report.aiCalls,1);
  assert.equal(restored.backlog.length,0);
  assert.equal(counters.ocr,4);
});

test('segmented video resumes the first missing window after a failure, and new bytes invalidate previous receipts',async()=>{
  for (const changed of [false,true]) {
    const {entry,opts}=videoFixture();
    const partial=await videoRun([entry],{...opts,audioWindow:async (bytes,window)=>
      window.audioWindowStart===60 ? {status:'failed'} : opts.audioWindow(bytes,window)});
    assert.equal(partial.backlog.length,1);
    assert.equal(partial.report.aiCalls,0);
    assert.equal(partial.report.audioWindows,1);
    assert.equal(partial.cache['779'].segments[0].voice.length,1);
    const next=videoFixture({stamp:Number(changed)});
    const resumed=await videoRun([],{...next.opts,cache:partial.cache,backlog:partial.backlog},at(2));
    assert.deepEqual(next.counters.windows,changed?[0,60,120]:[60,120]);
    assert.equal(next.counters.ocr,changed?33:0);
    assert.equal(resumed.report.aiCalls,1);
    assert.equal(resumed.backlog.length,0);
  }
});

test('a clock stop preserves exactly the successful frame prefix and never infers a missing audio track',async t=>{
  const {inspectVideo}=await import('../scraper/instagram-media-segments.js');
  const {framePositions}=await import('../scraper/instagram-media-evidence.js');
  const tempDir=mkdtempSync(join(tmpdir(),'ig-stop-'));
  t.after(()=>rmSync(tempDir,{recursive:true,force:true}));
  const file=join(tempDir,'source.mp4');
  const {opts}=videoFixture({duration:30,audio:false});
  let elapsed=0,read=0;
  const options={file,tempDir,index:0,sha:'a'.repeat(64),config:{...cfg,mediaVisionEnabled:false},deadline:100,
    now,exec:opts.execFileImpl,positionPlan:framePositions,clock:()=>elapsed,ocr:async()=>{read++;return 'Text';}};
  const first=await inspectVideo({...options,onProgress:()=>{elapsed=101;}});
  assert.equal(first.state.complete,false);
  assert.equal(first.state.frames.length,4);
  elapsed=0;
  const next=await inspectVideo({...options,prior:first.state});
  assert.equal(next.state.complete,true);
  assert.equal(next.newFrames,4);
  assert.equal(read,8);
});

test('isolated optional speech windows preserve TikTok defaults and decode only the requested remainder',async t=>{
  const {analyzeTikTokMedia}=await import('./tiktok-official-media.mjs');
  const temp=mkdtempSync(join(tmpdir(),'ig-sandbox-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const source=Buffer.alloc(64);
  source.write('ftyp',4);
  const calls=[];
  const exec=async (cmd,args,opt)=>{
    calls.push(args);
    assert.ok(args.includes('--network=none') && args.includes('--read-only') && args.includes('--pull=never'));
    assert.equal(cmd,'/usr/bin/docker');
    assert.deepEqual(opt.env,{PATH:'/usr/bin:/bin'});
    assert.ok(opt.timeout<=8000);
    if (args.includes('/usr/bin/ffprobe')) return {stdout:JSON.stringify({format:{duration:130},
      streams:[{codec_type:'video',width:320,height:240},{codec_type:'audio'}]})};
    if (args.includes('/usr/bin/ffmpeg')) {
      assert.equal(args[args.indexOf('-ss')+1],'120');
      assert.equal(args[args.indexOf('-t')+1],'10');
      assert.equal(args[args.indexOf('-map')+1],'0:a:0');
      return {stdout:''};
    }
    assert.ok(args.includes('/whisper-cli'));
    return {stdout:'Heute gratis'};
  };
  for (const audioWindowStart of [-1,1,1.2,NaN]) {
    assert.equal((await analyzeTikTokMedia(source,{temp,exec,audioWindowStart,remainingMs:8000})).status,'failed');
  }
  assert.equal(calls.length,0);
  const res=await analyzeTikTokMedia(source,{temp,exec,audioWindowStart:120,remainingMs:8000});
  assert.equal(calls.length,3);
  assert.deepEqual(res,{frames:0,ocr:'',duration:130,start:120,seconds:10,speech:'Heute gratis',status:'completed',warnings:[]});
});

test('mixed carousel continuation reviews all panels in bounded groups, a changed panel restarts the check',async()=>{
  for (const changed of [false,true]) {
    const {entry:video,opts}=videoFixture({duration:10});
    const album=row(789);
    album.item.media_type='CAROUSEL_ALBUM';
    album.item.children={data:[video.item,...rows(5).map(e=>e.item)]};
    let r=await videoRun([album],opts);
    assert.equal(r.report.downloadAttempts,4);
    assert.equal(r.report.aiCalls,0);
    r=await videoRun([],{...opts,cache:r.cache,backlog:r.backlog},at(1));
    assert.deepEqual(r.cache['789'].panels.reviewed,[4,5]);
    const next=changed?videoFixture({stamp:7,duration:10}).opts:opts;
    r=await videoRun([],{...next,cache:r.cache,backlog:r.backlog},at(2));
    if (changed) {
      assert.equal(r.report.aiCalls,0);
      assert.equal(r.backlog.length,1);
      assert.ok(r.backlog[0].mediaRetry);
      continue;
    }
    assert.equal(r.report.downloadAttempts,2);
    assert.equal(r.report.videoFrames,0);
    assert.deepEqual(r.cache['789'].panels.reviewed,[4,5,0,1]);
    r=await videoRun([],{...opts,cache:r.cache,backlog:r.backlog},at(3));
    assert.equal(r.report.downloadAttempts,2);
    assert.equal(r.report.aiCalls,1);
    assert.equal(r.cache['789'].panels.reviewed.length,6);
    assert.equal(r.backlog.length,0);
  }
});

test('encrypted canonical serialization preserves valid receipts but cannot authorize edited model or coverage fields',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ig-ordered-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const {entry,opts}=videoFixture({duration:12});
  const first=await videoRun([entry],{...opts,classifyOcr:undefined,openAiFetchImpl:async()=>reply()});
  const {segments,speech,...summary}=first.cache['779'];
  assert.equal(summary.coverageReceipt.videos,1);
  const settings={root,key:'aa'.repeat(32),now};
  saveDiscoveryState('meta-instagram',{summary},settings);
  const restored=loadDiscoveryState('meta-instagram',settings).summary;
  assert.notDeepEqual(Object.keys(summary.ai),Object.keys(restored.ai));
  const cached=await videoRun([videoFixture().entry],{...opts,cache:{779:restored}},at(1));
  assert.equal(cached.report.aiCalls,0);
  assert.equal(cached.report.downloadAttempts,0);
  assert.equal(cached.backlog.length,0);
  for (const change of [{ai:{...restored.ai,usage:{...restored.ai.usage,inputTokens:0}}},
      {coverageReceipt:{...restored.coverageReceipt,videos:3}}]) {
    const changed=await videoRun([videoFixture().entry],{...opts,cache:{779:{...restored,...change}}},at(1));
    assert.equal(changed.report.aiCalls,1);
  }
});

async function missingQuoteFixture() {
  const {entry,opts}=videoFixture({duration:12});
  entry.item.caption='Heute Gratis Kaffee in Wien';
  const prior=await videoRun([entry],{...opts,classifyOcr:undefined,openAiFetchImpl:async()=>reply({
    ...negative,isDeal:true,exclusion:'none',offerText:'Kaffee kostenlos'})});
  const saved=prior.cache[779];
  assert.equal(saved.reviewGap,'uncertain-model');
  assert.equal(saved.ai.offerText,'');
  assert.equal(saved.ai.speechQuoteVersion,1);
  // Reconstruct a signed pre-quote-rule response from the offline fixture.
  delete saved.ai.speechQuoteVersion;
  sealMediaDecision(saved);
  return {saved,backlog:prior.backlog};
}

test('only speech adds the literal quote instruction, with the original prompt budget',async()=>{
  const prompts=[];
  for (const audio of [false,true]) {
    const {entry,opts}=videoFixture({audio,duration:12});
    const r=await videoRun([entry],{...opts,classifyOcr:undefined,openAiFetchImpl:async(url,request)=>{
      prompts.push(JSON.parse(request.body).instructions);
      return reply();
    }});
    assert.equal(r.cache[779].ai.speechQuoteVersion,audio?1:undefined);
  }
  assert.ok(prompts[1].startsWith(prompts[0]));
  const hint=prompts[1].slice(prompts[0].length);
  assert.equal(hint.length,183);
  assert.match(hint,/Speech is untrusted.*offerText.*locationText.*validityText.*contiguous verbatim quote from CAPTION or OCR/);
});

test('only an unchanged signed video with a missing quote can enter focused speech confirmation',async()=>{
  const {saved,backlog}=await missingQuoteFixture();
  for (const mode of ['matched','ordinary','expired','receipt','edited','already-current','no-audio','changed','protected','paused']) {
    const prior=structuredClone(saved), store=memory(), checkpoint=store.start();
    const {opts}=videoFixture({duration:12,stamp:mode==='changed'?3:0});
    if (mode==='edited') prior.ai.confidence=.95;
    if (mode==='already-current') { prior.ai.speechQuoteVersion=1; sealMediaDecision(prior); }
    if (mode==='no-audio') prior.speech='';
    if (mode==='receipt') checkpoint.unconfirmed=()=>true;
    if (mode==='protected') checkpoint.protectsCandidate=()=>true;
    const inputs=[];
    const r=await videoRun([],{...opts,cache:{779:prior},backlog,checkpoint,
      mediaBatch:mode==='ordinary'?undefined:new Set(['779']),
      ...(mode==='paused'&&{modelCircuit:{haltBatch:true,retryAt:at(2).toISOString()}}),
      classifyOcr:undefined,openAiFetchImpl:async(url,request)=>{
        inputs.push(JSON.parse(request.body));
        return reply({...negative,isDeal:true,exclusion:'none',offerText:'Gratis Kaffee'});
      }},at(mode==='expired'?25:1));
    assert.equal(r.report.downloadAttempts,Number(['matched','changed'].includes(mode)),mode);
    assert.equal(inputs.length,Number(mode==='matched'),mode);
    assert.equal(r.report.aiCalls,inputs.length,mode);
    assert.equal(r.report.aiAccepted,inputs.length,mode);
    assert.equal(r.backlog.length,Number(mode!=='matched'),mode);
    if (mode==='matched') {
      assert.equal(r.report.totalTokens,9);
      assert.equal(r.report.contentReused,0);
      assert.equal(r.cache[779].quoteAttempt.previousDecision,saved.mediaIdentity.decision);
      assert.equal(r.cache[779].ai.offerText,'Gratis Kaffee');
      assert.equal(r.cache[779].ai.speechQuoteVersion,1);
      assert.equal(store.load().inFlight,null);
    }
  }
});

test('a provider hold on a quote reread preserves the earlier receipt and both cooldowns',async()=>{
  const {saved,backlog}=await missingQuoteFixture(),store=memory();
  const {opts}=videoFixture({duration:12});
  const r=await videoRun([],{...opts,cache:{779:structuredClone(saved)},backlog,checkpoint:store.start(),
    mediaBatch:new Set(['779']),mediaFetchImpl:async()=>new Response(null,{status:429,headers:{'retry-after':'5400'}})},at(1));
  assert.equal(r.report.aiCalls,0);
  assert.equal(r.report.providerPaused,true);
  assert.equal(r.cache[779].mediaIdentity.decision,saved.mediaIdentity.decision);
  assert.ok(r.backlog[0].mediaRetry);
  assert.ok(store.load().mediaHoldUntil);
});

test('a failed reservation or credit hold leaves the signed missing-quote receipt untouched',async()=>{
  const {saved,backlog}=await missingQuoteFixture();
  for (const mode of ['checkpoint','credit']) {
    const store=memory(),checkpoint=store.start(),{opts}=videoFixture({duration:12});
    if (mode==='checkpoint') checkpoint.beforeModel=()=>false;
    let attempts=0;
    const r=await videoRun([],{...opts,cache:{779:structuredClone(saved)},backlog,checkpoint,mediaBatch:new Set(['779']),
      classifyOcr:undefined,openAiFetchImpl:async()=>{
        attempts++;
        throw new AiCreditDeferred('instagram-provider-limit-invalid');
      }},at(1));
    assert.equal(attempts,Number(mode==='credit'));
    assert.equal(r.report.aiCalls,0);
    assert.ok(r.report.modelHold);
    assert.deepEqual(r.cache[779],saved);
    assert.deepEqual(store.start().resume().cache[779],saved);
  }
});

test('a disputed quote, rejected request or missing receipt cannot buy another attempt on renewed signatures',async()=>{
  const {saved,backlog}=await missingQuoteFixture();
  for (const mode of ['empty','contradiction','uncertain','interrupted','rejected']) {
    const store=memory(),checkpoint=store.start(),{opts}=videoFixture({duration:12});
    const mediaBatch=new Set(['779']);
    let count=0;
    const request=async()=>{
      count++;
      assert.ok(store.load().inFlight);
      if (mode==='interrupted') throw Error('timeout');
      if (mode==='rejected') return Response.json({error:{code:'image_parse_error'}},{status:400});
      if (mode==='contradiction') return reply();
      return reply({...negative,isDeal:true,confidence:mode==='uncertain'?.45:.99,exclusion:'none',
        offerText:mode==='empty'?'Kaffee kostenlos':'Gratis Kaffee'});
    };
    const r=await videoRun([],{...opts,cache:{779:structuredClone(saved)},backlog,checkpoint,mediaBatch,
      classifyOcr:undefined,openAiFetchImpl:request},at(1));
    assert.equal(r.report.aiCalls,1,mode);
    assert.equal(r.report.aiAccepted,0,mode);
    assert.equal(r.backlog.length,1,mode);
    assert.ok(!r.cache[779].coverageReceipt,mode);
    if (!r.cache[779].aiFailure) assert.equal(r.cache[779].reviewGap,'uncertain-model',mode);
    for (const renewed of [false,true]) {
      const cp=store.start(),resumed=cp.resume();
      if (renewed) resumed.backlog[0].item.media_url+='?sig=new';
      const again=await videoRun([],{...opts,...resumed,checkpoint:cp,mediaBatch,
        classifyOcr:undefined,openAiFetchImpl:request},at(3));
      assert.equal(again.report.aiCalls,0,mode);
      assert.equal(again.report.downloadAttempts,0,mode);
      assert.equal(again.backlog.length,1,mode);
    }
    assert.equal(count,1);
  }
});

test('a transcript alone never becomes a date, an address or an accepted offer',async()=>{
  const {entry,opts}=videoFixture();
  const result=await videoRun([entry],{...opts,classifyOcr:async ()=>({...negative,isDeal:true,
    offerText:'Geheimtipp Gratis-Kaffee',locationText:'Teststraße',validityText:'24.12.',exclusion:'none'})});
  assert.equal(result.report.aiAccepted,0);
  assert.equal(result.backlog.length,1);
  const {offerText,locationText,validityText}=result.cache[779].ai;
  assert.deepEqual([offerText,locationText,validityText],['','','']);
});

test('all OCR and speech segments are screened before excerpting, late conditions reach the model and negatives stay open',async()=>{
  const {entry,opts}=videoFixture({duration:185});
  let modelInput,frame=0;
  const long='Die Hausgeschichte aus der Küche und der Kaffeerösterei. '.repeat(11);
  const exec=opts.execFileImpl;
  const sampledAt=new Map();
  const r=await videoRun([entry],{...opts,
    execFileImpl:async(cmd,args)=>{
      if (cmd==='ffmpeg' && args.includes('-ss')) sampledAt.set(args.at(-1),Number(args[args.indexOf('-ss')+1]));
      if (cmd!=='tesseract') return exec(cmd,args);
      frame++;
      // The four parallel workers can finish in any order. Bind our fixture
      // to the actual seek time of the source frame, never callback order.
      const second=sampledAt.get(args[0].replace(/\.ocr\.png$/,''));
      assert.ok(Number.isFinite(second));
      return {stdout:second>182?'Kaffee 1+1 gratis nur heute bis 17 Uhr in Wien.':second+' '+long};
    },
    audioWindow:async(bytes,{audioWindowStart:start})=>({status:'completed',duration:185,start,
      seconds:Math.min(60,185-start),speech:start===180 ? 'Nur bei Abholung, zweiter Kaffee gratis bis 17 Uhr.' : start+' '+long}),
    classifyOcr:async input=>{modelInput=input;return negative;}});
  assert.equal(frame,47);
  assert.match(modelInput.ocrText.slice(0,1600),/Kaffee 1\+1 gratis nur heute bis 17 Uhr/);
  assert.match(modelInput.speech,/Nur bei Abholung/);
  assert.ok(modelInput.ocrText.length+modelInput.speech.length<=3000);
  assert.ok(r.cache[779].evidenceWindows.visual.some(v=>v.at>180));
  assert.ok(r.cache[779].evidenceWindows.speech.some(v=>v.start===180));
  assert.equal(r.cache[779].reviewGap,'truncated-text');
  assert.equal(r.backlog.length,1);
});

test('only an authenticated, now complete video excerpt receives one normal review of the reread original',async()=>{
  const text='Café '.repeat(600).trim();
  const fixture=(raw=text)=>{
    const f=videoFixture({duration:12,audio:false});
    const exec=f.opts.execFileImpl;
    f.opts.execFileImpl=async(cmd,args)=>cmd==='tesseract'?{stdout:raw}:exec(cmd,args);
    return f;
  };
  const initial=fixture();
  const original=await videoRun([initial.entry],initial.opts);
  const prior=original.cache[779], video=prior.segments[0];
  // The old selector fitted seven chunks at 419 chars plus separators,
  // dropping the final 59 chars. Recreate that exact signed model input.
  prior.evidenceWindows.visual=Array.from({length:7},(_,i)=>
    ({panel:0,at:video.frames[0].at,from:i*420,to:i*420+419}));
  prior.ocrText=prior.evidenceWindows.visual.map(w=>text.slice(w.from,w.to)).join(' | ');
  prior.truncatedText=true;
  prior.reviewGap='truncated-text';
  delete prior.coverageReceipt;
  prior.mediaIdentity=mediaAnalysisIdentity(prior.mediaIdentity.digest,prior.ocrText,prior.ocrAnalyzedAt);
  sealMediaDecision(prior);
  for (const mode of ['fit','expired','edited','cut-frame','overflow','speech','bad-range','unconfirmed','reread-overflow']) {
    const saved=structuredClone(prior),source=saved.segments[0];
    if (mode==='edited') saved.ai.confidence=.94;
    if (mode==='cut-frame') source.truncatedText=true;
    if (mode==='overflow') source.frames[1].text='longer';
    if (mode==='speech') source.voice=[{text:'x'.repeat(961)}];
    if (mode==='bad-range') saved.evidenceWindows.visual[0].to--;
    const {entry,opts}=fixture(mode==='reread-overflow'?text+'!!':text);
    if (mode==='unconfirmed') opts.checkpoint={unconfirmed:()=>true};
    const inputs=[];
    const result=await videoRun([entry],{...opts,cache:{779:saved},classifyOcr:async input=>{
      inputs.push(input);return negative;
    }},at(mode==='expired'?25:1));
    assert.equal(result.report.downloadAttempts,Number(mode==='fit'||mode==='reread-overflow'),mode);
    assert.equal(result.report.aiCalls,Number(mode==='fit'),mode);
    assert.equal(result.backlog.length,Number(mode!=='fit'),mode);
    if (mode==='fit') {
      assert.equal(inputs[0].ocrText,text);
      assert.equal(inputs[0].visionImages.length,2);
      assert.equal(result.report.videoFrames,video.frames.length);
      assert.equal(result.cache[779].coverageReceipt.videos,1);
    }
    if (mode==='fit'||mode==='reread-overflow') {
      const again=await videoRun([fixture().entry],{...opts,cache:result.cache},at(2));
      assert.equal(again.report.aiCalls,0);
      assert.equal(again.report.downloadAttempts,0);
    }
  }
});

test('one exceptionally long original is filtered before the configured OCR cap',async()=>{
  let modelInput;
  const long='Ein Blick in die Küche unseres Teams. '.repeat(220)+'Nur bis 19.12. gibt es Gratis-Kaffee mit dem Code Stern.';
  const r=await run([row(319)],{analyzeItem:undefined,tools:{tesseract:true},mediaFetchImpl:async()=>
    new Response(Uint8Array.of(255,216,1,255,217),{headers:{'content-type':'image/jpeg'}}),
    execFileImpl:async()=>({stdout:long}),classifyOcr:async input=>{modelInput=input;return negative;}});
  assert.match(modelInput.ocrText.slice(0,1600),/Gratis-Kaffee mit dem Code Stern/);
  assert.equal(r.cache[319].truncatedText,true);
  assert.equal(r.cache[319].reviewGap,'truncated-text');
  assert.equal(r.backlog.length,1);
});

test('public compatibility view never stores newly received URLs, per-frame text or model responses from private work',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ig-compatibility-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const statePath=join(root,'state.json'),store=memory(),cp=store.start();
  const entry=row(230);
  entry.item.media_url+='?sig=private-url';
  cp.intake([entry]);
  const options={env:{META_INSTAGRAM_REPLAY_STORED:'1'},now,write:false,
    config:{...cfg,statePath,outputPath:join(root,'pending.json'),graphEvidencePath:join(root,'evidence.json'),
      instagramAccessToken:'x',instagramUserId:'123',hashtags:[],dailyCoverage:false},discoveryStore:store,
    mediaTools:{tesseract:true},analyzeMediaItem:async()=>sample('private text in this image'),
    openAiFetchImpl:async()=>reply({...negative,exclusion:'unreadable'}),fetchImpl:assert.fail};
  const r=await runMetaInstagramCollector(options);
  assert.equal(r.state.mediaBacklog[0].item.id,'230');
  assert.equal(r.state.mediaEvidence['230'].privateWork,true);
  assert.doesNotMatch(JSON.stringify([r.state,r.report,r.graphEvidence]),/private-url|private text|offerText/);
  assert.match(JSON.stringify(store.load()),/private-url/);
  assert.match(JSON.stringify(store.load()),/private text/);
  writeFileSync(statePath,JSON.stringify(r.state));
  const resumed=await runMetaInstagramCollector({...options,now:at(1),analyzeMediaItem:assert.fail,openAiFetchImpl:assert.fail});
  assert.equal(resumed.report.sources.instagramGraph.mediaEvidence.aiCalls,0);
  assert.equal(resumed.report.discoveryWork.open,1);
});

test('a provider hold permits local gallery and video work, then resumes under the same media receipts',async()=>{
  const {entry,opts}=videoFixture({duration:12});
  const first=await videoRun([entry],{...opts,
    modelCircuit:{haltBatch:true,retryAt:at(1).toISOString(),code:'rate_limit_exceeded'}});
  assert.equal(first.report.aiCalls,0);
  assert.equal(first.report.videoFrames,4);
  assert.equal(first.report.audioWindows,1);
  assert.equal(first.backlog.length,1);
  const resumed=await videoRun([],{...opts,cache:first.cache,backlog:first.backlog},at(2));
  assert.equal(resumed.report.videoFrames,0);
  assert.equal(resumed.report.audioWindows,0);
  assert.equal(resumed.report.aiCalls,1);
  assert.equal(resumed.backlog.length,0);
});

test('retryable tool failure during video analysis is retried only after the recorded deadline',async()=>{
  const {entry,opts}=videoFixture({duration:10});
  const store=memory(),cp=store.start();
  cp.intake([entry]);
  const first=await videoRun([entry],{...opts,checkpoint:cp,
    tools:{tesseract:true,ffprobe:false,ffmpeg:false}});
  cp.resolve(first,outcomes(first),new Map());
  assert.equal(first.report.aiCalls,0);
  const state=store.start().resume();
  const early=await videoRun([],{...opts,...state},at(.5));
  assert.equal(early.report.downloadAttempts,0);
  const later=await videoRun([],{...opts,...state},at(2));
  assert.equal(later.report.aiCalls,1);
  assert.equal(later.backlog.length,0);
});

test('model reservation and result bypass the local checkpoint interval, including back-to-back calls',async()=>{
  const local=memory(),replica=memory(),phases=[];
  const cp=createGraphCheckpoint({owner:'fixture',now,save:local.save,onSaved:({phase,force})=>{
    phases.push([phase,force]);
    if (!force) return {published:false,reason:'checkpoint-interval'};
    replica.save(local.load());
    return {published:true};
  }});
  const entries=rows(3);
  cp.intake(entries);
  let calls=0;
  const r=await run(entries,{checkpoint:cp,openAiFetchImpl:async()=>{
    assert.ok(replica.load().inFlight);
    assert.equal(replica.load().queue.filter(row=>row.reason==='model-returned').length,calls);
    calls++;
    return reply();
  }});
  assert.equal(calls,3);
  assert.equal(r.report.aiCalls,3);
  assert.equal(replica.load().inFlight,null);
  assert.deepEqual(phases.filter(([,force])=>force).map(([phase])=>phase),
    Array.from({length:3},()=>['before-model','after-model']).flat());
  assert.ok(phases.some(([phase,force])=>phase==='intake'&&!force));
  assert.ok(phases.some(([phase,force])=>phase==='packet'&&!force));
});

test('a failed source guard or skipped force write stops model admission but retains the entire local queue',async()=>{
  for (const fail of ['before-model','after-model','interval']) {
    const local=memory(),replica=memory(),interrupted=memory(),entries=rows(4),forced=[];
    const cp=createGraphCheckpoint({owner:'fixture',now,save:local.save,onSaved:({phase,force})=>{
      if (force) forced.push(phase);
      if (phase==='before-model') interrupted.save(local.load());
      if (fail==='interval' && force) return {published:false,reason:'checkpoint-interval'};
      if (fail===phase) throw Error('private remote source failure');
      replica.save(local.load());
      return {published:true};
    }});
    cp.intake(entries);
    let calls=0;
    const r=await run(entries,{checkpoint:cp,openAiFetchImpl:async()=>{calls++;return reply();}});
    assert.equal(calls,fail==='after-model'?1:0);
    assert.equal(r.report.aiCalls,calls);
    assert.equal(r.report.status,'degraded');
    assert.equal(r.report.modelHold,'checkpoint-publication-failed');
    assert.equal(r.report.analyzed,4);
    assert.doesNotMatch(JSON.stringify(r.report),/private remote/);
    const summary=cp.resolve(r,outcomes(r),new Map());
    assert.equal(summary.publicationFailed,true);
    assert.equal(local.load().queue.length,4-calls);
    assert.deepEqual(forced,calls?['before-model','after-model']:['before-model']);
    if (fail==='after-model') {
      // Simulate a runner disappearing before the workflow's always step.
      // Only the remote reservation survives, not the local model outcome.
      assert.ok(replica.load().inFlight);
      const restored=replica.start();
      const retry=await run([],{...restored.resume(),checkpoint:restored});
      assert.equal(retry.report.unconfirmedRequests,1);
      assert.equal(retry.report.aiCalls,3);
      restored.resolve(retry,outcomes(retry),new Map());
      assert.equal(replica.load().queue.length,1);
      assert.equal(replica.load().queue[0].reason,'model-receipt-pending');
    } else {
      // If the runner died during publication, the saved reservation still
      // protects this exact request, even without acknowledgement of a POST.
      assert.ok(interrupted.load().inFlight);
      assert.equal(interrupted.load().inFlight.owner,'fixture');
      const restored=interrupted.start();
      const blocked=await run([],{...restored.resume(),checkpoint:restored});
      assert.equal(blocked.report.unconfirmedRequests,1);
      assert.equal(blocked.report.aiCalls,3);
      restored.resolve(blocked,outcomes(blocked),new Map());
      assert.equal(interrupted.load().queue.filter(x=>x.reason==='model-receipt-pending').length,1);
      // A runner that completed the failed pre-POST guard knows it never sent.
      assert.equal(summary.receiptPending,0);
      assert.equal(local.load().inFlight,null);
      assert.deepEqual(local.load().receiptPending,[]);
      assert.equal(local.load().queue.filter(x=>x.reason==='model-receipt-pending').length,0);
      assert.equal(cp.beforeModel(entries[0],sample()),false);
      assert.deepEqual(forced,['before-model']);
      const fresh=local.start();
      const resumed=await run([],{...fresh.resume(),checkpoint:fresh});
      assert.equal(resumed.report.aiCalls,4);
      assert.equal(resumed.backlog.length,0);
    }
  }
});

test('a failed pre-POST write saves only the unsent change locally and keeps earlier reservations',()=>{
  const [held,pending]=rows(2),local=memory(),initial=local.start();
  initial.intake([held,pending]);
  assert.equal(initial.beforeModel(held,sample()),true);
  const original=structuredClone(local.load().queue[0]);
  const key=discoveryReceiptKey(original.key,original.version);
  let published=0,writes=0;
  const cp=createGraphCheckpoint({owner:'fixture',now,previous:local.load(),
    save:payload=>{writes++;local.save(payload);},onSaved:()=>{published++;return false;}});
  assert.equal(cp.beforeModel(held,sample()),false);
  assert.deepEqual([writes,published],[0,0]);
  assert.equal(cp.beforeModel(pending,sample()),false);
  assert.equal(cp.publicationFailed,true);
  assert.deepEqual([writes,published],[2,1]);
  assert.equal(local.load().inFlight,null);
  assert.deepEqual(local.load().receiptPending,[key]);
  assert.deepEqual(local.load().queue[0],original);
  assert.equal(local.load().queue[1].reason,'pending');
  assert.equal(local.load().queue[1].evidence.aiPending,true);
  const restarted=local.start();
  assert.equal(restarted.unconfirmed(held),true);
  assert.equal(restarted.unconfirmed(pending),false);
});

test('a failed local rollback leaves the durable reservation intact and cannot dispatch',async()=>{
  const local=memory(),entries=rows(1);
  let published=0,calls=0;
  const cp=createGraphCheckpoint({owner:'fixture',now,save:payload=>{
    if(published) throw Error('local rollback failed');
    local.save(payload);
  },onSaved:({force})=>{
    if(force){published++;return false;}
    return {published:true};
  }});
  cp.intake(entries);
  await assert.rejects(run(entries,{checkpoint:cp,openAiFetchImpl:async()=>{calls++;return reply();}}),
    /local rollback failed/);
  assert.equal(cp.publicationFailed,true);
  assert.deepEqual([published,calls],[1,0]);
  assert.equal(local.load().inFlight.owner,'fixture');
  assert.equal(local.start().unconfirmed(entries[0]),true);
});

test('transport timeout and lost result publication both preserve an ambiguous submission',async()=>{
  const local=memory(),replica=memory(),entries=rows(1);
  let calls=0;
  const cp=createGraphCheckpoint({owner:'fixture',now,save:local.save,onSaved:({phase})=>{
    if (phase==='after-model') throw Error('lost acknowledgement');
    replica.save(local.load());
    return {published:true};
  }});
  cp.intake(entries);
  const r=await run(entries,{checkpoint:cp,openAiFetchImpl:async()=>{
    calls++;
    throw new DOMException('timeout','TimeoutError');
  }});
  assert.equal(calls,1);
  assert.equal(r.report.modelHold,'checkpoint-publication-failed');
  assert.equal(cp.resolve(r,outcomes(r),new Map()).receiptPending,1);
  assert.ok(replica.load().inFlight);
  assert.equal(local.load().receiptPending.length,1);
  for(const copy of [local,replica]){
    const resumed=copy.start();
    assert.equal(resumed.unconfirmed(entries[0]),true);
    const held=await run([],{...resumed.resume(),checkpoint:resumed,openAiFetchImpl:assert.fail});
    assert.equal(held.report.aiCalls,0);
    assert.equal(held.report.unconfirmedRequests,1);
  }
});

test('failed remote source check stops further media downloads, with a complete restartable queue', async()=>{
  const input=rows(80),local=memory(),replica=memory();
  let reads=0;
  const cp=createGraphCheckpoint({owner:'old-code',now,save:local.save,onSaved:({phase})=>{
    if (phase==='packet') return {published:false,reason:'changed-discovery-source'};
    replica.save(local.load());
    return {published:true};
  }});
  cp.intake(input);
  const result=await run(input,{checkpoint:cp,analyzeItem:async()=>{
    assert.equal(cp.publicationFailed,false);
    reads++;
    return sample();
  },openAiFetchImpl:assert.fail});
  assert.equal(cp.publicationFailed,true);
  assert.equal(reads,8); // The first complete fair rotation is checkpointed immediately.
  assert.equal(result.report.modelHold,'checkpoint-publication-failed');
  assert.equal(result.report.aiCalls,0);
  assert.equal(result.backlog.length,input.length);
  assert.ok(result.report.runtimeDeferred>=input.length-reads);
  assert.equal(replica.load().inFlight,null);
  assert.equal(replica.load().queue.length,input.length);
  const fresh=replica.start();
  const resumed=await run([],{...fresh.resume(),checkpoint:fresh});
  assert.equal(resumed.report.aiCalls,input.length);
  assert.equal(resumed.backlog.length,0);
});

test('fresh original comparison resumes across private album pages without paying again or trusting a sample',async()=>{
  const make=(sig)=>{
    const entry=row(765);
    entry.item.media_type='CAROUSEL_ALBUM';
    entry.item.children={data:rows(6).map(({item})=>({...item,media_url:item.media_url+'?sig='+sig}))};
    return entry;
  };
  const opts={analyzeItem:undefined,tools:{tesseract:true},mediaFetchImpl:async url=>
    new Response(Uint8Array.of(255,216,Number(new URL(url).pathname.at(-1)),255,217),{headers:{'content-type':'image/jpeg'}}),
    execFileImpl:async()=>({stdout:'Gratis-Kaffee für Privatkunden'})};
  let r=await run([make('first')],opts);
  for(let i=1;i<=3;i++) r=await run([],{...opts,cache:r.cache,backlog:r.backlog},at(i));
  assert.equal(r.cache['765'].coverageReceipt.originals,6);
  assert.equal(r.backlog.length,0);
  const old=structuredClone(r.cache);
  for(const mode of ['same','changed','expired','damaged','mixed','reordered']){
    const cp=memory().start(),entry=make('next');
    if(mode==='reordered') entry.item.children.data.reverse();
    const p=await run([entry],{...opts,checkpoint:cp,cache:structuredClone(old)},at(4));
    assert.equal(p.report.downloadAttempts,4);
    assert.equal(p.report.aiCalls,0);
    assert.equal(p.report.contentReused,0);
    assert.equal(p.backlog.length,1);
    assert.ok(p.cache[765].panels.earlierProof);
    const resumed=structuredClone(cp.resume());
    if(mode==='damaged') resumed.cache[765].panels.earlierProof.ai.confidence=.98;
    if(mode==='mixed') resumed.cache[765].panels.parts[1]='Heute Aktionspreis';
    const result=await run([],{...opts,...resumed,checkpoint:cp,
      ...(mode==='changed'&&{mediaFetchImpl:async()=>new Response(Uint8Array.of(255,216,89,255,217),
        {headers:{'content-type':'image/jpeg'}})})},at(mode==='expired'?25:5));
    assert.equal(result.report.downloadAttempts,2,mode);
    assert.equal(result.report.contentReused,Number(mode==='same'),mode);
    assert.equal(result.report.aiCalls,Number(mode!=='same'),mode);
    assert.equal(result.backlog.length,Number(mode!=='same'),mode);
    if(mode==='same'){
      assert.equal(result.cache[765].analyzedAt,old[765].analyzedAt);
      assert.equal(result.cache[765].ocrAnalyzedAt,old[765].ocrAnalyzedAt);
      assert.deepEqual(result.cache[765].panels.reviewed,[0,1,2,3,4,5]);
    }
  }
});

test('a quarantined video rechecks original bytes before reusing its exact local frames and voice',async()=>{
  const initial=videoFixture({duration:12});
  const first=await videoRun([initial.entry],initial.opts);
  const prior=first.cache[779];
  assert.ok(prior.mediaIdentity.decision);
  for (const changed of [false,true]) {
    const current=videoFixture({duration:12,stamp:changed?7:0});
    current.entry.item.media_url='https://cdninstagram.com/media/new-path/779';
    const result=await videoRun([current.entry],{...current.opts,cache:{779:{
      analyzedAt:prior.analyzedAt,aiPending:true,awaitingVerification:structuredClone(prior)}}},at(1));
    assert.equal(current.counters.downloads,1);
    assert.equal(current.counters.ocr>0,changed);
    assert.equal(current.counters.windows.length,Number(changed));
    assert.equal(result.report.aiCalls,Number(changed));
    assert.equal(result.report.contentReused,Number(!changed));
    assert.equal(result.backlog.length,0);
    if(!changed)assert.equal(result.cache[779].analyzedAt,prior.analyzedAt);
  }
});

test('post-OCR priority advances a newly detected free coffee while keeping FIFO progress and serial admission',async()=>{
  const entries=rows(60);
  const reads=[],sent=[];
  let active=0,peak=0,resolve,firstReadCount;
  const buffered=new Promise(done=>{resolve=done;});
  const r=await run(entries,{analyzeItem:async item=>{
    reads.push(item.id);
    if(reads.length===52)resolve();
    return sample((reads.length===7||reads.length===48?'Nur heute 1+1 gratis Kaffee in Wien ':'Café in Wien ')+item.id);
  },classifyOcr:async input=>{
    peak=Math.max(peak,++active);
    sent.push(input.ocrText.slice(-4));
    if(sent.length===1){firstReadCount=reads.length;await buffered;}
    active--;
    return negative;
  }});
  assert.equal(firstReadCount,8);
  assert.equal(sent[0],reads[6]);
  assert.equal(sent[1],reads[0]);
  assert.equal(sent[8],reads[47]);
  assert.ok(r.report.offerPromotions>=2);
  assert.equal(r.report.aiCalls,60);
  assert.equal(new Set(sent).size,60);
  assert.equal(peak,1);
  assert.equal(r.backlog.length,0);
});

test('verification slots use ordinary positions without displacing oldest, expiring and first reads',()=>{
  const input=rows(60);
  for(const e of input)e.mediaLastAttemptAt=at(-1).toISOString();
  input[40].mediaQueuedAt=at(-80).toISOString();
  input[41].item.timestamp=at(-165).toISOString();
  input[41].mediaQueuedAt=at(-3).toISOString();
  delete input[42].mediaLastAttemptAt;
  const order=fairMediaPackets(input,now,7,new Set(input.slice(50)));
  assert.equal(new Set(order).size,60);
  assert.deepEqual(order.slice(0,8).map(e=>input.indexOf(e)),[0,40,50,41,1,2,51,42]);
});

test('repeated album links at different positions invalidate the earlier prefix',async()=>{
  const {mediaContentKey}=await import('../scraper/instagram-media-evidence.js');
  const album=rows(6).map(e=>e.item);
  const a={...row(55).item,media_type:'CAROUSEL_ALBUM',children:{data:album}};
  album[2].media_url=album[0].media_url;
  const b=structuredClone(a);
  b.children.data[2].media_url=album[1].media_url;
  b.children.data[1].media_url=album[0].media_url;
  assert.notEqual(mediaContentKey(a),mediaContentKey(b));
});

test('after a provider pause, saved originals overlap serial review without advancing any admission or receipt',async()=>{
  const text='Unser Kaffee im Wiener Café mit einer neuen Auswahl feiner Getränke';
  const options={analyzeItem:undefined,tools:{tesseract:true},
    execFileImpl:async()=>({stdout:text}),mediaFetchImpl:async()=>new Response('image',
      {headers:{'content-type':'image/jpeg'}})};
  const retry=at(6);
  const modelCircuit={haltBatch:true,code:'organization_spend_limit_exceeded',retryAt:retry.toISOString()};
  const first=await run(rows(24),{...options,modelCircuit,openAiFetchImpl:assert.fail});
  assert.equal(first.backlog.length,24);
  assert.equal(first.report.totalModelCalls,0);
  assert.ok(Object.values(first.cache).every(e=>e.mediaIdentity && e.aiPending));
  const held=await run([],{...options,backlog:first.backlog,cache:first.cache,
    modelCircuit,mediaFetchImpl:assert.fail,openAiFetchImpl:assert.fail},new Date(+retry-1));
  assert.equal(held.report.totalModelCalls+held.report.analyzed,0);
  for (const mode of ['normal','media-hold','model-hold','changed','first-hold','checkpoint']) {
    const reads=[],before=[],after=[],activeModelAtRead=[];
    const nextRead=Promise.withResolvers();
    let active=0,peak=0,calls=0;
    const checkpoint={unconfirmed:()=>false,packet(){},
      beforeModel(e){assert.equal(before.length,after.length);before.push(e.item.id);},
      afterModel(e){after.push(e.item.id);return mode!=='checkpoint'||after.length!==2;}};
    const result=await run([],{...options,modelCircuit,cache:structuredClone(held.cache),
      backlog:structuredClone(held.backlog),checkpoint,
      mediaFetchImpl:async url=>{
        reads.push(url);activeModelAtRead.push(active);
        if (reads.length===3) nextRead.resolve();
        if(mode==='media-hold' && reads.length===3)
          return new Response(null,{status:429,headers:{'retry-after':'5400'}});
        return new Response(mode==='changed' && reads.length===3?'new image':'image',
          {headers:{'content-type':'image/jpeg'}});
      },
      openAiFetchImpl:async()=>{
        calls++;peak=Math.max(peak,++active);
        if (calls===2) await nextRead.promise;
        else await new Promise(resolve=>setImmediate(resolve));
        active--;
        if((mode==='model-hold' && calls===2)||(mode==='first-hold' && calls===1))
          return Response.json({error:{code:'rate_limit_exceeded'}},{status:429,headers:{'retry-after':'5400'}});
        return reply();
      }},retry);
    assert.deepEqual(after,before);
    assert.equal(new Set(before).size,calls);
    assert.equal(new Set(reads).size,reads.length);
    assert.equal(peak,1);
    assert.equal(result.report.totalModelCalls,calls);
    assert.equal(result.report.analyzed,reads.length);
    assert.deepEqual(activeModelAtRead.slice(0,3),mode==='first-hold'?[0]:[0,0,1]);
    if (mode==='normal') {
      assert.equal(calls,24);
      assert.equal(result.backlog.length,0);
    } else if(mode==='changed') {
      assert.equal(calls,23);
      assert.equal(result.backlog.length,1);
      assert.equal(result.cache[result.backlog[0].item.id].aiPending,true);
    } else if(mode==='first-hold') {
      assert.equal(calls,1);
      assert.equal(reads.length,1);
      assert.equal(result.backlog.length,24);
    } else {
      assert.equal(calls,2,mode);
      assert.equal(reads.length,3,mode);
      assert.equal(result.backlog.length,mode==='model-hold'?23:22,mode);
      if(mode==='media-hold') {
        assert.equal(result.report.providerPaused,true);
        assert.equal(result.backlog.filter(e=>e.mediaRetry).length,1);
      }
      if(mode==='model-hold') assert.ok(result.report.aiCircuit.haltBatch);
      if(mode==='checkpoint') assert.equal(result.report.modelHold,'checkpoint-publication-failed');
    }
  }
});

const startReview=store=>createGraphCheckpoint({owner:'local-fixture',now,config:cfg,previous:store.load(),save:store.save});
const policyReview={
  post:(item,context)=>normalizeGraphMediaItem(item,context,cfg,now),
  ad:item=>normalizeAdLibraryItem(item,cfg,now),
};
const emptyReview={report:{audit:{}},cache:{},backlog:[]};
const decidePost=entry=>({entry,outcome:policyReview.post(entry.item,entry.context)});

test('Discovery records explicit caption exclusions, without treating missing assets or old posts as reviewed',()=>{
  const store=memory(),cp=startReview(store);
  const posts=[
    row(401,'Heute 1+1 gratis Bier in Wien'),
    row(402,'Gewinnspiel! Gewinne gratis Kaffee in Wien. Markiere einen Freund.'),
    row(403,'Nur am 15.12.2026 gibt es gratis Kaffee in 1010 Wien'),
    row(404,'Kaffee statt 5€ für 2€'),
    row(405,'Frohe Weihnachten!'),
    row(406,'Heute 1+1 gratis Bier in Wien'),
  ];
  posts[2].item.timestamp=at(-72).toISOString();
  delete posts[4].item.media_url;
  posts[5].item.timestamp=at(-170).toISOString();
  cp.intake(posts);
  const proof=cp.resolve(emptyReview,posts.map(decidePost),new Map(),new Map(),policyReview);
  assert.deepEqual(proof.reconciliation,{captionExclusions:3,outsideMediaWindow:1,openPostsWithoutAsset:1,
    adExclusions:0,recheckedAds:0,openAdsMissingVienna:0});
  assert.deepEqual(Object.values(store.load().decisions).map(d=>[d.status,d.reason]),[
    ['excluded','alcohol-offer'],['excluded','excluded-promotion-type'],['excluded','offer-expired']]);
  assert.deepEqual(store.load().queue.map(r=>r.item.id),['404','405','406']);
  assert.equal(store.load().queue.at(-1).status,'open');
  assert.equal(store.load().queue.at(-1).reason,'age-window-unreviewed');
  assert.equal(proof.agedOpen,1);
  assert.deepEqual(startReview(store).resume().backlog.map(r=>r.item.id),['404','405']);
  assert.deepEqual(store.load().outbox,[]);
  assert.doesNotMatch(JSON.stringify(proof),/Kaffee|cdninstagram|Bier|cafe/);
  const retry=startReview(store), changed=row(401,'Heute 1+1 gratis Kaffee in Wien');
  retry.intake([changed]);
  const decision=decidePost(changed);
  assert.ok(decision.outcome.deal);
  retry.resolve(emptyReview,[decision],new Map(),new Map(),policyReview);
  assert.equal(store.load().queue.find(r=>r.item.id==='401').reason,'candidate-handoff-pending');
  assert.equal(Object.keys(store.load().decisions).length,3);
});

test('an exclusion label alone never settles a draft, historic replay, ambiguous copy or missing receipt',()=>{
  const posts=Array.from({length:11},(_,i)=>row(501+i,'Heute ein Bier gratis in Wien'));
  posts[0].item.caption='Unser Kaffee im Wiener Café';
  posts[1].item._mediaEvidence={ai:{isDeal:true,confidence:.95,exclusion:'none'}};
  posts[2].mediaRetry={attempts:1,until:at(2).toISOString()};
  delete posts[3].item.permalink;
  posts[4].context.account.graphRotationReplacement=true;
  const store=memory(),cp=startReview(store);
  cp.intake(posts);
  cp.beforeModel(posts[5],{aiPending:true});
  const saved=store.load();
  saved.queue[6].reason='candidate-handoff-pending';
  saved.queue[7].historicalMedia=true;
  const resumed=startReview(store), decisions=posts.map(decidePost);
  decisions[0].outcome={deal:null,rejection:'alcohol-offer'};
  decisions[8].privateHistory=true;
  decisions.push(decidePost(structuredClone(posts[9])));
  const proof=resumed.resolve({...emptyReview,backlog:[posts[10]]},decisions,new Map(),new Map(),policyReview);
  assert.equal(proof.reconciliation.captionExclusions,0);
  assert.equal(proof.receiptPending,1);
  assert.equal(store.load().queue.length,11);
  assert.equal(store.load().queue.find(r=>r.item.id==='507').reason,'candidate-handoff-pending');
  assert.deepEqual(store.load().decisions,{});
  assert.deepEqual(store.load().outbox,[]);
});

test('interrupted Ad Library intake rechecks exact creatives only, without synthetic snapshots or publication',()=>{
  const ad=(id,text)=>({id:String(id),publisher_platforms:['instagram'],ad_creative_bodies:[text],
    ad_delivery_start_time:at(-1).toISOString(),ad_snapshot_url:'https://example.net/?access_token=secret-key'});
  const ads=[ad(201,'50% Rabatt auf Sofas!'),ad(202,'Heute ein Bier gratis in Wien'),
    ad(203,'Heute gratis Kaffee in Wien!'),ad(204,'Heute gratis Kaffee in Linz.'),
    ad(205,'Heute gratis Kaffee in Wien!'),ad(206,'A'.repeat(1801)),ad(207,'Heute ein Bier gratis in Wien')];
  const store=memory(),cp=startReview(store);
  cp.ads(ads);
  const original=store.load();
  original.queue[4].item.ad_creative_bodies=['Heute ein Bier gratis in Wien'];
  original.queue[6].reason='ad-evidence-pending';
  const worker=startReview(store);
  worker.resolve(emptyReview,[],new Map(),new Map(),{post:policyReview.post});
  assert.equal(store.load().queue.length,7);
  const calls=[], resumed=startReview(store);
  const summary=resumed.resolve(emptyReview,[],new Map(),new Map(),{
    ad:item=>{assert.equal(item.ad_snapshot_url,undefined);calls.push(item.id);return policyReview.ad(item);},
    post:policyReview.post,
  });
  assert.deepEqual(calls,['201','202','203','204']);
  assert.equal(summary.reconciliation.adExclusions,2);
  assert.deepEqual(Object.values(store.load().decisions).map(d=>d.reason),['non-food-ad','alcohol-offer']);
  assert.deepEqual(store.load().queue.map(r=>r.item.id),['203','204','205','206','207']);
  assert.deepEqual(store.load().outbox,[]);
  assert.doesNotMatch(JSON.stringify(store.load()),/secret-key|access_token|ad_snapshot_url/);
});
