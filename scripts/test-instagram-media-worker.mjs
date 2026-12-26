import test from 'node:test';
import assert from 'node:assert/strict';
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
import {workerSummary,mediaState,delegateMedia} from '../scraper/instagram-media-worker.js';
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
