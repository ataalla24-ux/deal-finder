import test from 'node:test';
import assert from 'node:assert/strict';
import { AiCreditDeferred, createCreditBudget, loadAiCreditPolicy, prepareBudgetedRequest } from '../scraper/ai-credit-budget.js';
import { buildConfig } from '../scraper/meta-instagram-deals.js';
import { enrichInstagramGraphMedia } from '../scraper/instagram-media-evidence.js';

const now = new Date('2026-12-17T19:00:00Z');
const config = buildConfig({OPENAI_API_KEY:'fake-offline',META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',
  META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1', META_INSTAGRAM_MEDIA_LLM_ENABLED:'1',
  META_INSTAGRAM_MEDIA_VISION_ENABLED:'1', META_INSTAGRAM_MEDIA_OCR_CONCURRENCY:'2',
  META_INSTAGRAM_MEDIA_MAX_POSTS_PER_RUN:'0', META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_RUN:'0',
  META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_DAY:'0', META_INSTAGRAM_MEDIA_ADAPTIVE_OCR:'1'},now);
const posts = (count, caption='Pizza Wien') => Array.from({length:count}, (_,i)=>({
  item:{id:String(1000+i), username:'offline',caption,timestamp:'2026-12-17T18:00:00Z',
    media_type:'IMAGE',media_url:'https://cdninstagram.com/media/'+i,permalink:'https://www.instagram.com/p/Wien'+i+'/'},
  context:{sourceType:'account',sourceName:'@offline',account:{username:'offline',accountType:'merchant',category:'food'}},
}));
const sample = (ocrText='1+1 gratis Kaffee bei jeder Pizza in Wien') => ({
  ocrText, imageCount:1,assetCount:1,availableAssetCount:1,downloadAttempts:1,errors:[],warnings:[],
  visionImages:['data:image/jpeg;base64,QQ=='],
});
const run = (entries, options={}) => enrichInstagramGraphMedia(entries,config,now,{
  tools:{tesseract:true},prioritizeOffers:true,analyzeItem:async()=>sample(),
  openAiFetchImpl:async()=>{throw new Error('Unexpected request in offline fixture');},
  evidenceReason:()=> 'no-concrete-offer', ...options,
});
const noDeal = {isDeal:false,confidence:1,offerText:'',locationText:'',validityText:'',exclusion:'generic-content'};
const response = output => Response.json({output_text:JSON.stringify(output),
  usage:{input_tokens:7,output_tokens:2,total_tokens:9}});

test('all 1366 posts are read and retained after a single declined reservation, zero AI sent',async()=>{
  let reservations=0;
  const r=await run([], {backlog:posts(1366),openAiFetchImpl:async(url, init, options)=>{
    reservations++;
    const req=prepareBudgetedRequest(url,init,options);
    assert.deepEqual(JSON.parse(req.init.body).reasoning,{effort:'medium',mode:'standard'});
    throw new AiCreditDeferred('instagram-provider-limit-invalid');
  }});
  assert.equal(config.mediaProcessAll,true);
  assert.equal(r.report.modelHold,'instagram-provider-limit-invalid');
  assert.equal(r.report.localReview.priorScreened,1366);
  assert.equal(r.report.localReview.remaining.awaitingModel,1366);
  assert.equal(r.report.analyzed,1366);
  assert.equal(new Set(r.report.audit.analyzedIds).size,1366);
  assert.equal(r.report.downloadAttempts,1366);
  assert.equal(r.backlog.length,1366);
  assert.equal(reservations,1);
  assert.equal(r.report.totalModelCalls+r.report.visionCalls+r.report.audit.aiCallIds.length,0);
  assert.equal(r.report.aiCircuit,null);
});
test('drains beyond previous day, run, pacing and asset counters, no duplicate posts or concurrency burst',async()=>{
  let active=0,peak=0,ready=0,most=0,requests=0;
  const rows=posts(219);
  const r=await run([...rows,structuredClone(rows[0])],{
    analyzeItem:async()=>{most=Math.max(most,++ready);return sample();},
    openAiFetchImpl:async(url,init,options)=>{
      peak=Math.max(peak,++active);
      requests++;
      ready--;
      assert.equal(options.executionProfile,'instagram-evaluation');
      await Promise.resolve();
      active--;
      return response(noDeal);
    },
  });
  assert.equal(peak,1);
  assert.ok(most<=17);
  assert.equal(requests,219);
  assert.equal(r.report.totalModelCalls,219);
  assert.equal(r.report.aiCalls,219);
  assert.equal(r.report.visionCalls,219);
  assert.equal(r.report.inputTokens,7*219);
  assert.equal(r.report.duplicateEntries,1);
  assert.equal(r.report.audit.aiCallIds.length,219);
  assert.ok(r.cache['1000'].ai);
  assert.equal(r.backlog.length,0);
});
test('uncertain cases have one individual check without an extra paid screening, no raw data',async()=>{
  const sizes=[];
  const r=await run(posts(35,'Unser Team in Wien'),{
    analyzeItem:async()=>sample('Neue Saison mit köstlicher Pizza am Abend'),
    openAiFetchImpl:async(url,init,options)=>{
      const req=prepareBudgetedRequest(url,init,options);
      const body=JSON.parse(req.init.body);
      if (body.text.format.name==='social_media_deal_evidence') return response(noDeal);
      const {rows}=JSON.parse(body.input);
      sizes.push(rows.length);
      return response({decisions:rows.map(({key})=>({key,verdict:'unsure',reason:'uncertain',quote:''}))});
    }
  });
  assert.deepEqual(sizes,[]);
  assert.equal(r.report.textScreen.reviewed,0);
  assert.equal(r.report.audit.textScreenIds.length,0);
  assert.equal(r.report.totalModelCalls,35);
  assert.equal(r.report.totalTokens,35*9);
  assert.equal(r.report.aiCalls,35);
  assert.equal(r.report.aiAccepted,0);
  assert.doesNotMatch(JSON.stringify(r.report),/Saison|Pizza|offline/);
});
test('provider guard hold at individual admission leaves every original available for later verification',async()=>{
  const r=await run(posts(41,'Unser Team in Wien'),{
    analyzeItem:async()=>sample('Neue Saison mit köstlicher Pizza am Abend'),
    openAiFetchImpl:async()=>{throw new AiCreditDeferred('instagram-provider-limit-invalid');},
  });
  assert.equal(r.report.textScreen.calls,0);
  assert.equal(r.report.modelHold,'instagram-provider-limit-invalid');
  assert.equal(r.report.totalModelCalls,0);
  assert.equal(r.report.analyzed,41);
  assert.equal(r.backlog.length,41);
});
test('credit storage holds distinguish read, write and quota errors without leaking untrusted data or dispatching',async()=>{
  for (const [action,storage,expected] of [
    ['read',{operation:'read-state-blob',httpStatus:503},'credit-storage-read-state-blob-http-503'],
    ['write',{operation:'write-state',httpStatus:403,rateLimited:true},'credit-storage-write-state-rate-limit'],
    ['write',{operation:'sensitive',httpStatus:'sensitive'},'credit-storage-write'],
  ]) {
    let attempts=0, dispatched=0;
    function fail() { attempts++; throw Object.assign(new Error('sensitive'),{storage}); }
    const store={read:action==='read'?fail:async()=>({revision:'fixture',state:{version:1,pausedUntil:0,reservations:[]}}),
      compareAndSwap:fail};
    const budget=createCreditBudget({store,policy:loadAiCreditPolicy(),request:()=>{dispatched++;throw Error('unexpected');}});
    const r=await run(posts(3),{openAiFetchImpl:budget});
    assert.equal(r.report.modelHold,expected);
    assert.equal(attempts,1);
    assert.equal(dispatched,0);
    assert.equal(r.report.totalModelCalls,0);
    assert.equal(r.backlog.length,3);
    assert.doesNotMatch(JSON.stringify(r.report),/sensitive/);
  }
});
test('media admission exposes only fixed diagnostics and still stops after one refusal',async()=>{
  for (const [reason,expected] of [['model-provider-pause','model-provider-pause'],
    ['shared-storage-unavailable','shared-storage-unavailable'],['sensitive','credit-admission-deferred']]) {
    const r=await run(posts(3),{openAiFetchImpl:async()=>{
      throw Object.assign(new AiCreditDeferred(reason),{storageCode:'read-state-blob-http-403 sensitive'});
    }});
    assert.equal(r.report.modelHold,expected);
    assert.equal(r.report.totalModelCalls,0);
    assert.equal(r.backlog.length,3);
    assert.doesNotMatch(JSON.stringify(r.report),/sensitive/);
  }
});
test('a later checkpoint failure preserves the original credit hold independently',async()=>{
  const checkpoint={unconfirmed:()=>false,beforeModel:()=>true,afterModel:()=>false,packet:()=>{}};
  const r=await run(posts(2),{checkpoint,openAiFetchImpl:async()=>{
    throw Object.assign(new AiCreditDeferred('shared-storage-unavailable'),{storageCode:'write-state-rate-limit'});
  }});
  assert.equal(r.report.modelHold,'checkpoint-publication-failed');
  assert.equal(r.report.admissionHold,'credit-storage-write-state-rate-limit');
  assert.equal(r.report.totalModelCalls,0);
  assert.equal(r.backlog.length,2);
});
test('provider Retry-After stops new model calls but not local work, with no repost',async()=>{
  let attempts=0;
  const r=await run(posts(52),{openAiFetchImpl:async()=>{
    attempts++;
    return Response.json({error:{code:'rate_limit_exceeded'}},{status:429,headers:{'retry-after':'7400'}});
  }});
  assert.equal(attempts,1);
  assert.equal(r.report.aiCalls,1);
  assert.ok(Date.parse(r.report.aiCircuit.retryAt)>=+now+7400000);
  assert.equal(r.report.analyzed,52);
  assert.equal(r.backlog.length,52);
});
test('technical deadlines and media provider holds never manufacture completed reads',async()=>{
  const r=await run(posts(52),{deadline:Date.now()-1});
  assert.equal(r.report.analyzed,0);
  assert.equal(r.report.runtimeDeferred,52);
  assert.equal(r.backlog.length,52);
  const stopped=await run(posts(52),{analyzeItem:async()=>({mediaRetryAt:new Date(+now+86400000).toISOString(),
    errors:['media HTTP 429'],downloadAttempts:1})});
  assert.equal(stopped.report.downloadAttempts,2);
  assert.equal(stopped.report.providerDeferred,50);
  assert.equal(stopped.backlog.length,52);
  const partial=await run(posts(1),{analyzeItem:async()=>({runtimeDeferred:true,downloadAttempts:1})});
  assert.equal(partial.backlog.length,1);
  assert.equal(partial.report.analyzed,0);
  assert.ok(!partial.backlog[0].mediaLastAttemptAt);
});

test('isolated invalid metered responses are held for that item, repeated contract failures stop spending',async()=>{
  for (const [fail,n] of [[()=>response({decisions:[]}),2],[()=>Response.json({output_text:'{}'}),1]]) {
    const r=await run(posts(39,'Unser Team in Wien'),{
      analyzeItem:async()=>sample('Neue Saison mit köstlicher Pizza am Abend'),openAiFetchImpl:async()=>fail(),
    });
    assert.equal(r.report.aiCircuit.haltBatch,true);
    assert.equal(r.report.totalModelCalls,n);
    assert.equal(r.report.aiCalls,n);
    assert.equal(r.report.textScreen.calls,0);
    assert.equal(r.report.analyzed,39);
    assert.equal(r.backlog.length,39);
  }
});
test('provider and ambiguous delivery failures stop AI, preserve every unresolved item and redact errors',async()=>{
  for (const fail of [()=>{throw new Error('test secret');},()=>Response.json({untrusted:'test secret'}),
    ()=>Response.json({error:{message:'test secret'}},{status:400})]) {
    const r=await run(posts(39),{openAiFetchImpl:async()=>fail()});
    assert.equal(r.report.totalModelCalls,1);
    assert.equal(r.report.aiCircuit.haltBatch,true);
    assert.equal(r.report.analyzed,39);
    assert.equal(r.backlog.length,39);
    assert.doesNotMatch(JSON.stringify(r),/test secret/);
  }
});
test('long backoff starts at receipt including elapsed collection time',async()=>{
  const r=await run(posts(45),{clockStart:Date.now()-400000,
    openAiFetchImpl:async()=>Response.json({error:{code:'rate_limit_exceeded'}},{status:429,headers:{'retry-after':'172800'}})});
  assert.equal(r.report.totalModelCalls,1);
  assert.ok(Date.parse(r.report.aiCircuit.retryAt)>=+now+173200000);
  assert.equal(r.backlog.length,45);
});

test('OCR progresses during model latency, results rejoin the same run in bounded request groups',async()=>{
  let reads=0, release, calls=0, active=0, peak=0;
  const reading=new Promise(resolve=>{release=resolve;});
  const r=await run(posts(76),{
    analyzeItem:async()=>{
      if(++reads===60) release();
      return sample();
    },
    openAiFetchImpl:async()=>{
      peak=Math.max(peak,++active);
      if(++calls===1) await reading;
      active--;
      return response(noDeal);
    },
  });
  assert.equal(peak,1);
  assert.equal(calls,76);
  assert.equal(reads,76);
  assert.ok(r.report.extraDuringAi>=44);
  assert.equal(r.backlog.length,0);
  assert.equal(new Set(r.report.audit.aiCallIds).size,76);
});
test('refreshed media are governed by remaining shared Graph capacity and stop when it runs out',async()=>{
  let refresh=0;
  const r=await run(posts(28),{
    canRefreshMedia:()=>refresh<9,
    refreshMediaItem:async entry=>{refresh++;return {id:entry.item.id,media_url:entry.item.media_url+'?new'};},
    analyzeItem:async item=>item.media_url.includes('?new')?sample():{errors:['media HTTP 403'],downloadAttempts:1},
    openAiFetchImpl:async()=>response(noDeal),
  });
  assert.equal(refresh,9);
  assert.equal(r.report.mediaRefreshRecovered,9);
  assert.equal(r.report.aiCalls,9);
  assert.equal(r.backlog.length,19);
});
