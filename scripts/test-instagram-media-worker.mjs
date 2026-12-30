import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildConfig, runMetaInstagramCollector} from '../scraper/meta-instagram-deals.js';
import {enrichInstagramGraphMedia} from '../scraper/instagram-media-evidence.js';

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
  return {load:()=>state, save:p=>{state=structuredClone(p);}};
};
import {readFileSync} from 'node:fs';
import {workerSummary,mediaState,delegateMedia,instagramMediaCoverage} from '../scraper/instagram-media-worker.js';
import {due} from './instagram-media-admission.mjs';
import {storedItem} from '../scraper/instagram-media-backlog.js';
import {createGraphCheckpoint} from '../scraper/instagram-media-checkpoint.js';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {discoveryProcessingSummary} from './discovery-work.mjs';

const pending={source:'meta-instagram',lastUpdated:at(-1).toISOString(),totalDeals:0,deals:[]};
const evidence={source:'meta-instagram-graph-evidence',generatedAt:at(-1).toISOString(),totalPosts:0,blockedPosts:0,posts:[]};

test('ordinary scans including queued old definitions delegate work, validation and replay stay distinct',()=>{
  const env={GITHUB_ACTIONS:'true',
    GITHUB_WORKFLOW_REF:'ataalla24-ux/deal-finder/.github/workflows/meta-instagram-deals.yml@refs/heads/main'};
  for(const mode of [env,{META_INSTAGRAM_DEFER_REVIEW:'1'}]){
    assert.equal(delegateMedia(mode,cfg,false),true);
    assert.equal(delegateMedia(mode,cfg,true),false);
    assert.equal(delegateMedia(mode,{mediaProcessAll:false},false),false);
  }
  assert.equal(delegateMedia({},cfg,false),false);
});
test('intake retains every eligible original without a media or model read',async()=>{
  let reads=0;
  const r=await run(rows(1167),{deferReview:true,analyzeItem:async()=>{reads++;return sample();}});
  assert.equal(reads,0);
  assert.equal(r.backlog.length,1167);
  assert.equal(r.report.totalModelCalls,0);
  assert.equal(r.report.localReview.remaining.unattempted,1167);
  const noKey=await enrichInstagramGraphMedia(rows(1167),{...cfg,openAiApiKey:''},now,{
    deferReview:true,prioritizeOffers:true,tools:{tesseract:true},analyzeItem:assert.fail,openAiFetchImpl:assert.fail});
  assert.equal(noKey.report.totalModelCalls,0);
  assert.equal(noKey.backlog.length,1167);
});
test('only due renewal goes to Graph and the worker gets the refreshed link without a second Graph read',async()=>{
  const retry={...row(1234),mediaRetry:{attempts:1,until:at(-.5).toISOString()}};
  const held={...row(5678),mediaRetry:{attempts:1,until:at(2).toISOString()}};
  const renewed='https://cdninstagram.com/media/1234?v=2';
  let graph=0,model=0;
  const staged=await enrichInstagramGraphMedia([],{...cfg,openAiApiKey:''},now,{
    backlog:[retry,held],deferReview:true,prioritizeOffers:true,tools:{tesseract:true},
    analyzeItem:async item=>item.media_url===renewed ? sample() : {errors:['media HTTP 403']},
    refreshMediaItem:async entry=>{graph++;return {...entry.item,media_url:renewed};},
    openAiFetchImpl:assert.fail,mediaFetchImpl:assert.fail,evidenceReason:()=> 'no-concrete-offer'});
  assert.equal(graph,1);
  assert.equal(staged.report.totalModelCalls,0);
  assert.equal(staged.backlog.find(r=>r.item.id==='1234').item.media_url,renewed);
  const result=await run([],{backlog:staged.backlog,cache:staged.cache,refreshMediaItem:assert.fail,
    openAiFetchImpl:async()=>{model++;return reply();}},at(.1));
  assert.equal(model,1);
  assert.deepEqual(result.backlog.map(r=>r.item.id),['5678']);
  assert.equal(result.backlog[0].mediaRetry.until,held.mediaRetry.until);
});
test('media replay works without Graph and preserves acquisition state, summary has no content',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ig-eval-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const statePath=join(root,'state.json');
  const previous={version:4,mediaBacklog:rows(3),updatedAt:at(-1).toISOString(),
    hashtagIds:{wien:'a'},seenIds:{original:'value'},adLibraryScan:{queries:{a:{resumeAfter:'private'}}}};
  writeFileSync(statePath,JSON.stringify(previous));
  let graph=0,model=0,media=0;
  const options={env:{INSTAGRAM_MEDIA_WORKER:'1',META_INSTAGRAM_REPLAY_STORED:'1'},now,write:false,
    config:{...cfg,statePath,outputAllVerified:true,outputPath:join(root,'pending.json'),
      graphEvidencePath:join(root,'evidence.json'),instagramAccessToken:'',instagramUserId:'',
      adLibraryToken:'',hashtags:[],dailyCoverage:false},discoveryStore:memory(),
    mediaTools:{tesseract:true},analyzeMediaItem:async()=>{media++;return sample();},
    openAiFetchImpl:async(_url,_init,opts)=>{model++;assert.equal(opts.executionProfile,'instagram-evaluation');return reply();},
    fetchImpl:async()=>{graph++;throw Error('no live calls');}};
  writeFileSync(options.config.outputPath,JSON.stringify(pending));
  writeFileSync(options.config.graphEvidencePath,JSON.stringify(evidence));
  for (const key of ['adLibraryToken','instagramAccessToken'])
    await assert.rejects(runMetaInstagramCollector({...options,config:{...options.config,[key]:'bad'}}),/Invalid Instagram/);
  const {report,state}=await runMetaInstagramCollector(options);
  assert.deepEqual([graph,media,model],[0,3,3]);
  assert.deepEqual(state,mediaState(previous,state));
  assert.equal(state.updatedAt,previous.updatedAt);
  assert.equal(state.mediaLlmUsage.at(-1).calls,3);
  assert.equal(report.discoveryWork.open,0);
  report.runProvenance={runId:'12'};
  const data=workerSummary(report,state,'12');
  assert.equal(data.backlogPending,0);
  assert.equal(data.status,'ok');
  const c=data.dailyCoverage;
  assert.equal(c.available,1);
  assert.equal(data.contentReused,0);
  assert.ok(!Object.hasOwn(data,'reelPrefilter') && !Object.hasOwn(c,'prefilterExits'));
  assert.deepEqual([c.opening,c.retained,c.added,c.open,c.exited],[3,0,0,0,3]);
  assert.deepEqual([c.freshDecisions,c.reviewedExits,c.reusedExits,c.agedOut,c.unverifiedExits],[3,3,0,0,0]);
  assert.ok(Object.values(c).every(Number.isSafeInteger));
  const extra=structuredClone(report);
  extra.sources.instagramGraph.mediaEvidence.dailyCoverage.raw='https://private.invalid/secret';
  extra.sources.instagramGraph.mediaEvidence.dailyCoverage.sensitive=444;
  assert.deepEqual(workerSummary(extra,state,'12').dailyCoverage,c);
  for (const bad of [undefined,{...c,unknownAge:'secret'},{...c,added:1},{...c,reusedDecisions:-2}]) {
    extra.sources.instagramGraph.mediaEvidence.dailyCoverage=bad;
    assert.deepEqual(workerSummary(extra,state,'12').dailyCoverage,{version:1,available:0});
  }
  extra.sources.instagramGraph.mediaEvidence.dailyCoverage=c;
  delete extra.sources.instagramGraph.mediaEvidence.audit;
  const legacy=workerSummary(extra,state,'12');
  assert.deepEqual(legacy.dailyCoverage,{version:1,available:0});
  assert.equal(legacy.contentReused,undefined);
  const held=structuredClone(report);
  held.sources.instagramGraph.mediaEvidence.providerPaused=true;
  assert.equal(workerSummary(held,state,'12').status,'degraded');
  assert.equal(data.modelCalls,3);
  const missing=structuredClone(report);
  Object.assign(missing.sources.instagramGraph.mediaEvidence,{ocrAvailable:false,tools:{ffmpeg:true,ffprobe:false,private:'secret'},
    coverageGaps:{'missing-original':2,private:8,'uncertain-model':'secret'}});
  const summary=workerSummary(missing,state,'12');
  assert.equal(summary.status,'degraded');
  assert.deepEqual(summary.tools,{ffmpeg:true,ffprobe:false,tesseract:false});
  assert.deepEqual(summary.coverageGaps,{'missing-original':2});
  assert.doesNotMatch(JSON.stringify(data),/private|instagram\.com|Kaffee|cdninstagram/);
  assert.throws(()=>workerSummary(report,state,'13'));
  assert.throws(()=>workerSummary({...report,freshPostsFetched:1},state,'12'));
  assert.throws(()=>workerSummary(report,previous,'12'));
});

const coverage=(previous,media,time=now,activeBacklog=previous.mediaBacklog)=>instagramMediaCoverage({
  previous,media,report:{generatedAt:time.toISOString()},activeBacklog,config:cfg,
});
const digest=id=>createHash('sha256').update(String(id)).digest('hex');
test('real Reel screening counts a fresh and a saved preview separately from full reviews',async()=>{
  // ID 1001 is outside the deterministic sample.
  const entry=row(1001,'Lustiger Nachmittag mit unseren Kollegen in Wien.');
  Object.assign(entry.item,{media_type:'VIDEO',media_product_type:'REELS',
    permalink:'https://www.instagram.com/reel/Wien1001/',thumbnail_url:'https://cdninstagram.com/media/foo.jpg'});
  const previous={mediaBacklog:[entry]};
  let cache={},reads=0;
  for(const i of [0,1]) {
    const r=await enrichInstagramGraphMedia([],{...cfg,mediaReelPrefilter:true},at(i),{
      cache,backlog:previous.mediaBacklog,tools:{tesseract:true},prioritizeOffers:true,
      evidenceReason:()=> 'no-concrete-offer',openAiFetchImpl:assert.fail,
      mediaFetchImpl:async url=>{
        reads++;
        assert.equal(url,entry.item.thumbnail_url);
        return new Response(Uint8Array.of(255,216,1,255,217),{headers:{'content-type':'image/jpeg'}});
      },execFileImpl:async()=>({stdout:'Blick hinter die Kulissen'})});
    const c=coverage(previous,r,at(i));
    assert.deepEqual([c.available,c.prefilterExits,c.reviewedExits,c.freshDecisions,c.unverifiedExits],[1,1,0,0,0]);
    assert.deepEqual([r.report.reelPrefilter.savedFiltered,r.report.analyzed,r.report.totalModelCalls],[i,1-i,0]);
    cache=r.cache;
  }
  assert.equal(reads,1);
});

async function reelFixture() {
  const media=await run([row(1003)]);
  const stats=media.report;
  const previews=rows(3);
  previews.forEach(({item},i)=>{
    item.media_type=i===1?'REELS':'VIDEO';
    item._mediaEvidence={reelFiltered:true,imageCount:1,videoFrameCount:0,ocrText:i?'private text':'',
      analyzedAt:i===1?at(-1).toISOString():now.toISOString(),errors:[],warnings:[]};
  });
  media.entries.push(...previews);
  stats.reelPrefilter={previewed:3,filtered:3,savedFiltered:1,sampled:0,sampleWithFrames:0,
    sampleCandidates:0,priority:0,signals:0,missingPreview:0,previewFailed:0,selected:0};
  stats.audit.reelFilteredIds=previews.map(e=>digest(e.item.id));
  stats.analyzed+=2;
  stats.audit.analyzedIds.push(digest(1000),digest(1002));
  // Two of the three previews were in the opening queue. A fourth exit
  // lacks a receipt, so it must remain distinct from all checked outcomes.
  const previous={mediaBacklog:[...previews.slice(0,2).map(({item})=>({item:storedItem(item)})),row(1003),row(1004)]};
  const report={generatedAt:now.toISOString(),finishedAt:at(.5).toISOString(),runProvenance:{runId:'12'},
    mediaWorker:true,backlogOnly:true,replayMode:'stored-originals',discoveryWork:{},
    configured:{adLibrary:false},freshPostsFetched:0,newDeals:0,
    sources:{adLibrary:{fetched:0},instagramGraph:{fetched:0,requestBudget:{requests:0},mediaEvidence:stats}}};
  stats.dailyCoverage=coverage(previous,media);
  return {media,previous,report};
}

test('fresh and saved Reel previews have separate verified exits and only safe aggregate fields reach the worker report',async()=>{
  const {media,report}=await reelFixture();
  const stats=media.report,c=stats.dailyCoverage;
  assert.equal(c.available,1);
  assert.deepEqual([c.opening,c.exited,c.open,c.prefilterExits,c.reviewedExits,c.unverifiedExits],[4,4,0,2,1,1]);
  assert.deepEqual([c.freshDecisions,c.reusedDecisions,c.reusedExits,c.savedLocalExits],[1,0,0,0]);
  const expected={...stats.reelPrefilter};
  stats.reelPrefilter.privateUrl='https://private.invalid/secret';
  stats.reelPrefilter.numericId=987654321;
  stats.dailyCoverage.internalIds=stats.audit.reelFilteredIds;
  const summary=workerSummary(report,{mediaBacklog:[]},'12');
  assert.deepEqual(summary.reelPrefilter,expected);
  assert.equal(summary.dailyCoverage.prefilterExits,2);
  assert.equal(summary.dailyCoverage.available,1);
  assert.equal(summary.modelCalls,1);
  assert.doesNotMatch(JSON.stringify(summary),/private|987654321|[a-f0-9]{64}|internalIds|cdninstagram/);
});

test('Reel exit numbers require an exact unique non-overlapping digest and a clean thumbnail receipt outside the backlog',async()=>{
  const {previous,media}=await reelFixture();
  const check=modify=>{
    const m=structuredClone(media);
    modify(m,m.entries[1].item,m.report.audit);
    assert.deepEqual(coverage(previous,m),{version:1,available:0});
  };
  for(const delta of [{reelFiltered:false},{imageCount:2},{videoFrameCount:1},{localDecision:'notice'},
    {reviewGap:'missing-original'},{ai:negative},{aiPending:true},{warnings:['incomplete']}])
    check((_,item)=>Object.assign(item._mediaEvidence,delta));
  check((_,item)=>{item.media_type='IMAGE';});
  check((m,item)=>{m.backlog.push({item:storedItem(item)});m.report.backlogPending++;});
  check((_,item,a)=>{delete a.reelFilteredIds;});
  check((_,item,a)=>{a.reelFilteredIds[0]='not-a-digest';});
  check((_,item,a)=>{a.reelFilteredIds[0]=digest(1100);});
  check((_,item,a)=>{a.reelFilteredIds[0]=a.reelFilteredIds[1];});
  check((m,item,a)=>{a.localReviewIds.push(digest(item.id));m.report.localReview.closed++;});
  check((m,item,a)=>{a.aiCallIds[0]=digest(item.id);});
});

test('the public summary rechecks the optional Reel balance and counters after serialization',async()=>{
  const {report}=await reelFixture();
  const invalid=modify=>{
    const copy=JSON.parse(JSON.stringify(report));
    const stats=copy.sources.instagramGraph.mediaEvidence;
    modify(stats.dailyCoverage,stats.reelPrefilter,stats.audit);
    const summary=workerSummary(copy,{mediaBacklog:[]},'12');
    assert.deepEqual(summary.dailyCoverage,{version:1,available:0});
    assert.ok(!Object.hasOwn(summary,'reelPrefilter'));
  };
  invalid(c=>{delete c.prefilterExits;});
  invalid(c=>{c.prefilterExits++;});
  invalid(c=>{c.prefilterExits=4;c.reviewedExits=c.unverifiedExits=0;});
  invalid(c=>{c.freshDecisions=2;});
  invalid((c,r)=>{r.filtered++;});
  invalid((c,r)=>{r.previewed='private';});
  invalid((c,r)=>{r.selected=1;});
  invalid((c,r)=>{r.previewed=2;});
  invalid((c,r)=>{r.savedFiltered=2;});
  invalid((c,r)=>{r.savedFiltered=4;});
  invalid((c,r)=>{r.sampleWithFrames=1;});
  invalid((c,r)=>{r.sampleCandidates=1;});
  invalid((c,r,a)=>{a.reelFilteredIds.pop();});
});

test('daily snapshot reconciles exact IDs, separates old expirations and refuses to infer decisions from queue shrinkage',async()=>{
  const initial=rows(4);
  initial[0].item.timestamp=at(-170).toISOString();
  initial[0].mediaLastAttemptAt='';
  initial[1].item.timestamp=at(-171).toISOString();
  initial[1].mediaLastAttemptAt=at(-30).toISOString();
  const extra=row(2222);
  extra.item.timestamp=at(-174).toISOString();
  const replay=[...structuredClone(initial.slice(0,3)),extra];
  const result=await run([row(8888)],{backlog:replay,deferReview:true});
  const before=JSON.stringify(result);
  const c=coverage({mediaBacklog:initial},result,now,replay);
  assert.equal(c.available,1);
  assert.deepEqual([c.opening,c.retained,c.added,c.open,c.exited],[4,1,1,2,3]);
  assert.deepEqual([c.agedOut,c.agedOutNeverAttempted,c.expiredOutsideOpening],[2,1,1]);
  assert.deepEqual([c.reviewedExits,c.reusedExits,c.unverifiedExits],[0,0,1]);
  assert.equal(JSON.stringify(result),before);
  const repeat=coverage({mediaBacklog:result.backlog},result,now,replay);
  assert.deepEqual([repeat.agedOut,repeat.expiredOutsideOpening,repeat.exited],[0,3,0]);
  for(const broken of [undefined,{}, {...result.report.audit,expiredIds:['secret']}]){
    const invalid={...result,report:{...result.report,audit:broken}};
    assert.deepEqual(coverage({mediaBacklog:initial},invalid),{version:1,available:0});
  }
  assert.deepEqual(coverage({mediaBacklog:[initial[0],initial[0]]},result),{version:1,available:0});
});
test('24 hours is inclusive, an empty attempt marker is distinct from a saved attempt and from an unknown clock',async()=>{
  const pending=rows(7).map((e,i)=>({...e,mediaQueuedAt:at([-24,-36,-29,-3,-3,-1,1][i]).toISOString(),
    mediaLastAttemptAt:['',at(-24).toISOString(),'',at(-1).toISOString(),at(2).toISOString(),'','invalid'][i]}));
  const result=await run(pending,{deferReview:true});
  result.backlog=pending;
  pending[3].mediaRetry={attempts:1,until:at(2).toISOString()};
  result.cache={
    1001:{reviewGap:'missing-original'},
    1002:{analyzedAt:at(-25).toISOString(),imageCount:1,aiPending:true},
    1004:{reviewGap:'truncated-text'},
    1005:{analyzedAt:at(-.5).toISOString(),videoFrameCount:1,aiFailure:{needsReceipt:true}},
  };
  result.report.unconfirmedRequests=1;
  const c=coverage({mediaBacklog:pending},result);
  assert.deepEqual([c.over24Hours,c.oldestOpenHours,c.unknownAge,c.overdue],[3,36,1,3]);
  assert.deepEqual([c.neverAttempted,c.lastAttemptOver24Hours,c.attemptedWithin24Hours,c.unknownAttempt],[1,2,2,2]);
  assert.deepEqual([c.missingOriginal,c.missingEvidence,c.awaitingModel,c.mediaRetry,c.otherOpen],[1,2,1,1,2]);
  assert.equal(c.unconfirmedRequests,1);
  assert.doesNotMatch(JSON.stringify(c),/1002|secret|cdninstagram|Kaffee|truncated-text/);
});
test('a sealed album decision remains reuse after a signed URL refresh, never a new model verdict',async()=>{
  const album=sign=>{
    const e=row(8899);
    e.item.media_type='CAROUSEL_ALBUM';
    e.item.children={data:rows(2).map(({item})=>({...item,media_url:item.media_url+'?sig='+sign}))};
    return e;
  };
  const opts={analyzeItem:undefined,tools:{tesseract:true},
    mediaFetchImpl:async url=>new Response(Uint8Array.of(255,216,url.includes('1000')?1:2,255,217),
      {headers:{'content-type':'image/jpeg'}}),
    execFileImpl:async()=>({stdout:'Gratis-Kaffee für Privatkunden'})};
  const first=await run([album('old')],opts);
  assert.equal(first.report.aiCalls,1);
  const previous={mediaBacklog:[album('old')],mediaEvidence:structuredClone(first.cache)};
  delete previous.mediaEvidence['8899'].panels;
  const next=await run([album('fresh')],{...opts,cache:previous.mediaEvidence,backlog:previous.mediaBacklog,
    openAiFetchImpl:assert.fail},at(2));
  assert.equal(next.report.downloadAttempts,2);
  assert.equal(next.report.contentReused,1);
  assert.equal(next.cache['8899'].analyzedAt,now.toISOString());
  const c=coverage(previous,next,at(2));
  assert.deepEqual([c.open,c.freshDecisions,c.reviewedExits,c.reusedDecisions,c.reusedExits],[0,0,0,1,1]);
  // Neither an old result nor an unrelated model call proves this ID was checked again.
  next.report.audit.contentReusedIds=[];
  next.report.contentReused=0;
  next.report.aiCalls=1;
  next.report.audit.aiCallIds=[digest(8899)];
  assert.equal(coverage(previous,next,at(2)).unverifiedExits,1);
});
test('worker validates the actual outbox and Graph blocks before checkpoint, media or model access',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ig-eval-inputs-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const config={...cfg,statePath:join(root,'state.json'),outputPath:join(root,'pending.json'),
    graphEvidencePath:join(root,'evidence.json'),outputAllVerified:true,instagramAccessToken:'',
    instagramUserId:'',adLibraryToken:'',hashtags:[],dailyCoverage:false};
  writeFileSync(config.statePath,JSON.stringify({version:4,mediaBacklog:rows(1)}));
  let accesses=0;
  const unexpected=()=>{accesses++;throw Error('Unexpected access');};
  const options={env:{INSTAGRAM_MEDIA_WORKER:'1',META_INSTAGRAM_REPLAY_STORED:'1'},now,write:false,config,
    discoveryStore:{load:unexpected,save:unexpected},mediaTools:{tesseract:true},
    analyzeMediaItem:unexpected,openAiFetchImpl:unexpected,fetchImpl:unexpected};
  const deal={id:'meta-ig-1000',url:row(1000).item.permalink};
  const post={postKey:'instagram:Wien1000',mediaId:'1000',url:deal.url,verifiedAt:now.toISOString(),
    sourcePublishedAt:at(-1).toISOString(),isRepost:false,blockingReason:'source-owner-mismatch'};
  const blocked={...evidence,totalPosts:1,blockedPosts:1,posts:[post]};
  for(const [file,valid,expected,broken] of [
    [config.outputPath,pending,/worker pending deals/,[{...pending,source:'other'},{...pending,totalDeals:1},
      {...pending,deals:{}},{...pending,totalDeals:1,deals:[null]},{...pending,totalDeals:2,deals:[deal,deal]}]],
    [config.graphEvidencePath,evidence,/worker Graph evidence/,[{...evidence,source:'other'},
      {...evidence,posts:{}},{...evidence,totalPosts:1},{...blocked,blockedPosts:0},
      {...blocked,posts:[null]},{...blocked,posts:[{...post,postKey:'instagram:Wrong'}]},
      {...blocked,posts:[{...post,isRepost:undefined}]},{...blocked,totalPosts:2,blockedPosts:2,posts:[post,post]}]],
  ]){
    await assert.rejects(runMetaInstagramCollector(options),expected); // missing
    for (const bytes of ['{',...broken.map(value=>JSON.stringify(value))]) {
      writeFileSync(file,bytes);
      await assert.rejects(runMetaInstagramCollector(options),expected);
      assert.equal(readFileSync(file,'utf8'),bytes);
    }
    writeFileSync(file,JSON.stringify(valid));
  }
  assert.equal(accesses,0);
  writeFileSync(config.graphEvidencePath,JSON.stringify(blocked));
  const result=await runMetaInstagramCollector({...options,discoveryStore:memory()});
  assert.equal(accesses,0);
  assert.deepEqual(result.payload.deals,[]);
  assert.deepEqual(result.graphEvidence.posts,[post]);
});
test('manual selections preserve full-review timing without suppressing a newer Graph scan',async()=>{
  const {report}=await reelFixture();
  const base={event:'workflow_run',parent:'12',now:+at(.75),state:{version:4,mediaBacklog:[{}]},
    scan:{runProvenance:{runId:'12'},mediaReviewDelegated:true,finishedAt:at(-.5).toISOString()}};
  const full={generatedAt:at(-2).toISOString(),finishedAt:at(-1.5).toISOString()};
  const batch={...report,targetedReview:true};
  const first=workerSummary(batch,{mediaBacklog:[]},'12',{...full,other:'secret'});
  const previous=workerSummary(batch,{mediaBacklog:[]},'12',first);
  assert.deepEqual(previous.lastFullReview,full);
  assert.equal(previous.targetedReview,true);
  assert.ok(due({...base,previous}));
  assert.ok(due({...base,event:'schedule',previous}));
  assert.ok(!due({...base,previous,scan:{...base.scan,finishedAt:at(-3).toISOString()}}));
  const recent=workerSummary(batch,{mediaBacklog:[]},'12',{generatedAt:at(-.2).toISOString(),finishedAt:at(-.1).toISOString()});
  assert.ok(!due({...base,event:'schedule',previous:recent}));
  assert.ok(!due({...base,previous:recent}));
  const missing=workerSummary(batch,{mediaBacklog:[]},'12');
  assert.equal(missing.lastFullReview,null);
  assert.ok(due({...base,previous:missing}));
  const normal=workerSummary(report,{mediaBacklog:[]},'12',previous);
  assert.equal(normal.targetedReview,undefined);
  assert.equal(normal.lastFullReview,undefined);
  assert.ok(!due({...base,previous:normal}));
});

test('only current delegated scans can start an automatic follow-up and recovery ignores recent workers',()=>{
  const base={event:'workflow_run',parent:'12',now:+now,state:{version:4,mediaBacklog:[{}]},
    scan:{runProvenance:{runId:'12'},mediaReviewDelegated:true,finishedAt:at(-.5).toISOString()}};
  assert.ok(due(base));
  assert.ok(!due({...base,parent:'13'}));
  assert.ok(due({...base,parent:'13',parentStatus:'failure'}));
  assert.ok(!due({...base,parent:'13',parentStatus:'cancelled'}));
  assert.ok(!due({...base,parent:'13',parentStatus:'failure',previous:{finishedAt:at(-.5).toISOString()}}));
  assert.ok(!due({...base,scan:{...base.scan,backlogOnly:true}}));
  assert.ok(!due({...base,scan:{...base.scan,mediaReviewDelegated:false}}));
  assert.ok(!due({...base,event:'schedule',previous:{finishedAt:at(-.5).toISOString()}}));
  assert.ok(due({...base,event:'schedule',previous:{finishedAt:at(-2).toISOString()}}));
  assert.ok(!due({...base,event:'pull_request'}));
  assert.throws(()=>due({...base,state:{}}));
});
test('shared writer, preflight, single media lane, no Graph, Ads or Slack credentials in worker',()=>{
  const yaml=name=>readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
  const w=yaml('instagram-media-worker'), graph=yaml('meta-instagram-deals');
  for(const s of [graph,w]) assert.match(s,/group: meta-instagram-scan\n  cancel-in-progress: false\n  queue: max/);
  assert.match(w,/github\.ref == 'refs\/heads\/main'/);
  assert.match(w,/steps\.media\.outcome == 'success' \}\}\n +run: node scripts\/verify-meta-instagram-report/);
  assert.match(w,/CANDIDATES_VERIFIED: .*steps.validate_meta_report.outcome == 'success' && steps.save_discovery.outcome == 'success'/);
  assert.doesNotMatch(w,/INSTAGRAM_ACCESS_TOKEN|META_AD_LIBRARY_ACCESS_TOKEN|INSTAGRAM_USER_ID|SLACK_|--skip-conflicts/);
  assert.match(w,/node scripts\/discovery-work.mjs preflight\n +node scraper\/meta-instagram-deals.js/);
  assert.match(w,/META_INSTAGRAM_REPLAY_STORED: '1'/);
  assert.match(w,/META_INSTAGRAM_MEDIA_LLM_CONCURRENCY: '1'/);
  for (const key of ['isRepost','is_repost','metaGraphIsRepost']) assert.equal(storedItem({[key]:true})[key],true);
});
test('a saved image without a verdict resumes but provider, item and pending receipt holds still apply',async()=>{
  const entry=row(7221);
  const old={imageCount:1,reviewGap:'unreadable',analyzedAt:at(-1).toISOString()};
  const check=(modified,options={})=>run([structuredClone(entry)],{cache:{'7221':{...old,...modified}},...options});
  const resumed=await check({});
  assert.equal(resumed.report.totalModelCalls,1);
  assert.equal(resumed.backlog.length,0);
  assert.equal((await check({},{deferReview:true})).report.totalModelCalls,0);
  for (const blocked of [
    {aiFailure:{itemOnly:true}}, {aiFailure:{needsReceipt:true}},
    {aiFailure:{haltBatch:true,retryAt:at(2).toISOString()}},
    {ai:{isDeal:false,confidence:.3,exclusion:'unreadable'}},
  ]) {
    const held=await check(blocked);
    assert.equal(held.report.totalModelCalls,0);
    assert.equal(held.backlog.length,1);
  }
});

test('stored-text collector and media worker both restart an overlapping encrypted-work representation without resubmitting its interrupted model',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ig-eval-overlap-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const config={...cfg,statePath:join(root,'state.json'),outputPath:join(root,'pending.json'),
    graphEvidencePath:join(root,'evidence.json'),outputAllVerified:true,instagramAccessToken:'',
    instagramUserId:'',adLibraryToken:'',hashtags:[],dailyCoverage:false};
  const entry=row(8101), other=row(8102);
  const originalDeal={id:'meta-ig-8101',title:'Kaffee-Aktion',url:entry.item.permalink};
  let staged;
  const checkpoint=createGraphCheckpoint({owner:'first-run',now,save:p=>staged=structuredClone(p)});
  checkpoint.intake([entry,other]);
  checkpoint.resolve({report:{audit:{}},cache:{},backlog:[]},[{entry,outcome:{deal:originalDeal}}],
    new Map([[originalDeal.id,originalDeal]]));
  const {key,version,firstSeenAt}=staged.outbox[0];
  const token=discoveryReceiptKey(key,version);
  const broken={...staged,queue:[...staged.queue,{key,version,firstSeenAt,lastSeenAt:now.toISOString(),
    status:'open',reason:'pending',item:entry.item,context:entry.context,evidence:{aiPending:true}}],
    inFlight:{key,version,owner:'first-run',at:now.toISOString()}};
  writeFileSync(config.statePath,JSON.stringify({version:4,mediaBacklog:[],updatedAt:now.toISOString()}));
  writeFileSync(config.outputPath,JSON.stringify(pending));
  writeFileSync(config.graphEvidencePath,JSON.stringify(evidence));
  for (const worker of [false,true]) {
    const store=memory(structuredClone(broken));
    let calls=0;
    const fetchImpl=assert.fail;
    const result=await runMetaInstagramCollector({env:worker?{INSTAGRAM_MEDIA_WORKER:'1',META_INSTAGRAM_REPLAY_STORED:'1'}
      :{META_INSTAGRAM_BACKLOG_ONLY:'1'},now:at(.5),write:false,config,discoveryStore:store,
      mediaTools:{tesseract:true},analyzeMediaItem:worker?async()=>sample():assert.fail,
      openAiFetchImpl:worker?async()=>{calls++;return reply();}:assert.fail,mediaFetchImpl:assert.fail,fetchImpl});
    assert.equal(result.report.discoveryWork.reconciledOverlaps,1);
    assert.deepEqual(store.load().receiptPending,[token]);
    assert.deepEqual(store.load().outbox,[]);
    const stillOpen=store.load().queue.find(r=>r.key===key && r.version===version);
    assert.ok(stillOpen);
    assert.equal(stillOpen.reason,'model-receipt-pending');
    assert.deepEqual(stillOpen.retainedCandidate.deal,originalDeal);
    const summary=discoveryProcessingSummary('meta-instagram',store.load(),at(.5));
    assert.equal(summary.counts.duplicateOpen,0);
    assert.equal(summary.counts.orphanModelReceipts,0);
    assert.equal(calls,worker?1:0);
  }
});

test('the saved queue requires working OCR and video decoding independently of optional speech calibration',async t=>{
  const {spawnSync}=await import('node:child_process');
  const w=readFileSync('.github/workflows/instagram-media-worker.yml','utf8');
  const install=w.indexOf('name: Install missing Instagram');
  const speech=w.indexOf('name: Prepare and calibrate');
  const required=w.indexOf('name: Confirm Instagram media tools');
  const paid=w.indexOf('name: Evaluate saved media');
  assert.ok(install>0 && install<speech && speech<required && required<paid);
  assert.match(w.slice(install,speech),/DPkg::Lock::Timeout=90/);
  assert.match(w.slice(required,paid),/coupon-tools-preflight.mjs --instagram --require/);
  assert.doesNotMatch(w.slice(required,paid),/continue-on-error|secrets\./);
  assert.doesNotMatch(w.slice(install,paid),/OPENAI_API_KEY|DISCOVERY_STATE_KEY/);
  const script=readFileSync('scripts/tiktok-official-media-setup.sh','utf8').split('# A local empty filesystem')[0];
  assert.ok(script.includes('DPkg::Lock::Timeout=90'));
  for(const name of ['instagram-media-worker','meta-instagram-deals']){
    for(const mode of ['held','ready','recover']) {
      const root=mkdtempSync(join(tmpdir(),'ig-apt-'));
      t.after(()=>rmSync(root,{recursive:true,force:true}));
      const result=spawnSync('/bin/bash',['-c',`
        node(){ echo "probe $*"; [[ "$mode" == ready || -e tools ]]; }
        sudo(){
          echo "mock $*"
          if [[ "$*" == *"install "* ]]; then
            if [[ "$*" == *" ffmpeg "* ]]; then
              [[ "$mode" != held ]] || return 100
              touch tools
            else
              return 42
            fi
          fi
        }
        ${script}
      `],{env:{PATH:'/bin:/usr/bin',RUNNER_TEMP:root,GITHUB_WORKFLOW_REF:'fixture/repo/.github/workflows/'+name+'.yml@refs/heads/main',mode},
        encoding:'utf8',timeout:3000});
      assert.equal(result.status,mode==='held'?100:42,result.stderr);
      const lines=result.stdout.trim().split('\n');
      assert.ok(lines[0].includes('--instagram --require'));
      assert.ok(lines.filter(l=>l.startsWith('mock ')).every(l=>l.includes('DPkg::Lock::Timeout=90')));
      assert.equal(lines.some(l=>l.includes(' ffmpeg ')),mode!=='ready');
      assert.equal(lines.some(l=>l.includes(' espeak-ng ')),mode!=='held');
      assert.equal(lines.filter(l=>l.startsWith('probe ')).length,mode==='recover'?2:1);
    }
  }
});
