import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {storedItem} from '../scraper/instagram-media-backlog.js';
import {buildConfig} from '../scraper/meta-instagram-deals.js';
import {createGraphCheckpoint} from '../scraper/instagram-media-checkpoint.js';
import {enrichInstagramGraphMedia} from '../scraper/instagram-media-evidence.js';
import {instagramMediaCoverage} from '../scraper/instagram-media-worker.js';
import {priorityReelAccounts,reelRoute,sampleReel,standaloneReel} from '../scraper/instagram-reel-prefilter.js';

const now=new Date('2026-12-27T18:00:00Z');
const ago=h=>new Date(+now-3600000*h).toISOString();
const cfg=buildConfig({META_INSTAGRAM_REEL_PREFILTER:'1',META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',
  META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1',META_INSTAGRAM_MEDIA_OCR_ENABLED:'1',
  META_INSTAGRAM_MEDIA_LLM_ENABLED:'1',META_INSTAGRAM_MEDIA_VISION_ENABLED:'1',
  META_INSTAGRAM_MEDIA_VISION_MAX_IMAGES_PER_POST:'2',META_INSTAGRAM_MEDIA_MAX_ASSETS_PER_POST:'4',
  META_INSTAGRAM_MEDIA_MAX_VIDEO_FRAMES:'4',META_INSTAGRAM_AUDIO_READY:'1',OPENAI_API_KEY:'fake-offline'},now);
const ids=Array.from({length:10000},(_,i)=>String(1800000+i));
const ordinary=ids.find(i=>!sampleReel(i)), control=ids.find(sampleReel);
function row(id=ordinary,caption='Unser Café in Wien #food #wien') {
  return {item:{id,username:'lokal',caption,timestamp:ago(2),media_type:'VIDEO',
    permalink:'https://www.instagram.com/reel/Wien'+id+'/',
    media_url:'https://cdninstagram.com/media/'+id+'.mp4',
    thumbnail_url:'https://cdninstagram.com/media/'+id+'.jpg'},
    context:{sourceType:'account',sourceName:'@lokal',account:{username:'lokal',accountType:'merchant',category:'food'}}};
}
const negative={isDeal:false,confidence:.99,exclusion:'generic-content',offerText:''};
const positive={isDeal:true,confidence:.99,exclusion:'none',offerText:'Kaffee gratis'};
const missing=(id,caption)=>{const entry=row(id,caption);delete entry.item.media_url;return entry;};
async function run(entries,{config={},preview='Team und Küche',model=negative,status=200,fail=false,
  speech=false,frame='Wien',time=now,...options}={}) {
  let images=0,videos=0,calls=0,windows=0;
  const r=await enrichInstagramGraphMedia(entries,{...cfg,...config},time,{
    prioritizeOffers:true,tools:{tesseract:true,ffmpeg:true,ffprobe:true},
    mediaFetchImpl:async url=>{
      const image=new URL(url).pathname.endsWith('.jpg'); if (image) images++;else videos++;
      return new Response('asset',{status:image?status:200,headers:{'content-type':image?'image/jpeg':'video/mp4'}});
    },
    execFileImpl:async(command,args)=>{
      if(command==='ffprobe') return {stdout:JSON.stringify({format:{duration:2},
        streams:[{codec_type:'video',width:320,height:240},...(speech?[{codec_type:'audio'}]:[])]})};
      if(command==='ffmpeg'){
        if(args.at(-1)!=='-') await writeFile(args.at(-1),args.at(-1).includes('asset-') ? 'cover' : 'still');
        return {stdout:'',stderr:''};
      }
      assert.equal(command,'tesseract');
      if(fail && !args[0].includes('sample-'))throw Error('tesseract timeout');
      return {stdout:args[0].includes('sample-') ? frame : preview};
    },
    audioWindow:async()=>{windows++;return {status:'completed',duration:2,seconds:2,start:0,speech:'Eine Stimme'};},
    classifyOcr:async input=>{calls++;assert.ok(input.visionImages.length<=2);return {...model};},
    evidenceReason:()=> 'no-concrete-offer',...options});
  return {...r,stats:r.report.reelPrefilter,images,videos,calls,windows};
}
function checkpoint(previous) {
  let payload;
  return {cp:createGraphCheckpoint({now,previous,owner:'offline',config:cfg,save:p=>{payload=structuredClone(p);}}),
    saved:()=>payload};
}
const resolve=(cp,r)=>cp.resolve(r,r.entries.map(entry=>({entry,outcome:{deal:null,rejection:'no-concrete-offer'}})),new Map());
test('stable ten percent control group is independent of signed links and time',()=>{
  const n=ids.filter(sampleReel).length;
  assert.ok(n>900 && n<1100,n);
  const a=row(control);
  assert.equal(reelRoute(a,'',null,now),'sampled');
  a.item.media_url+='?rotated=1';
  assert.equal(reelRoute(a,'',null,new Date(ago(-12))),'sampled');
  assert.equal(reelRoute(row(),'Unsere Tische',null,now),'filtered');
});
test('benefits, opening language and hashtags outrank a negative screen',()=>{
  for (const caption of ['#angebot','#1+1','Nur heute: 2 für 1','Gratis Kaffee','2 €','Kebab 3,50',
    'Neueröffnung','Wir öffnen bald die neuste Filiale','Ab morgen neue Filiale','#grandopening','açılış','افتتاح','5 Shawarma = 10€','#1plus1','Döner 1,-','Kaffee 1.-',
    'Ab sofort geöffnet','Wir sperren auf','#zwei_für_einen','#nurheute','Ab heute offen']) {
    assert.equal(reelRoute(row(ordinary,caption),'',null,now),'signals',caption);
    assert.equal(reelRoute(row(),caption,null,now),'signals',caption);
  }
  assert.equal(reelRoute(row(ordinary,''),'',null,now),'priority');
});
test('previously successful creators or opening accounts get extra review only',async()=>{
  const priority=priorityReelAccounts([{username:'Lokal',accountType:'creator'},
    {username:'neu',openingSourceAt:ago(2)},{username:'scout',scoutManualApprovedDeals:1}],
    {lokal:{newAccepted:2,lastNewAcceptedAt:ago(7)}},now);
  assert.deepEqual([...priority],['lokal','neu','scout']);
  const r=await run([row()],{config:{priorityReelAccounts:priority},speech:true});
  assert.equal(r.stats.priority,1);assert.equal(r.videos,1);assert.equal(r.windows,1);
  assert.equal(r.calls,1);assert.equal(r.stats.filtered,0);
});
test('an ordinary complete thumbnail needs no original, model or publication evidence',async()=>{
  for (const entry of [row(),missing()]) {
    const r=await run([entry]);
    assert.deepEqual([r.images,r.videos,r.calls,r.backlog.length],[1,0,0,0]);
    assert.equal(r.stats.filtered,1);
    const e=entry.item._mediaEvidence;
    assert.equal(e.reelFiltered,true);assert.equal(e.ocrText,'');
    assert.equal(e.ai,undefined);assert.equal(e.coverageReceipt,undefined);
    assert.equal(e.videoFrameCount,0);assert.equal(r.report.audit.localReviewIds.length,0);
  }
});
test('preview signals and sample read video, audio and model, once each',async()=>{
  for (const [entry,preview,route] of [[row(),'Kaffee gratis','signals'],[row(control),'Sommer','sampled'],
    [row(ordinary,'#angebot'),'Team','signals']]) {
    const r=await run([entry],{preview,speech:true,frame:'Kaffee gratis',model:positive});
    assert.deepEqual([r.images,r.videos,r.windows,r.calls,r.stats[route]],[1,1,1,1,1]);
    assert.equal(r.stats.sampleWithFrames,Number(route==='sampled'));
    assert.equal(r.stats.sampleCandidates,Number(route==='sampled'));
    assert.ok(entry.item._mediaEvidence.videoFrameCount>0);
  }
});
test('a hashtag result missing media_product_type cannot use a preview to close a video',async()=>{
  for (const product of [undefined, 'FEED', 'REELS']) {
    const entry=row();
    entry.context={sourceType:'hashtag',sourceName:'#wien'};
    if(product) entry.item.media_product_type=product;
    const result=await run([entry]);
    assert.equal(result.stats.filtered,Number(product==='REELS'));
    assert.equal(result.videos,Number(product!=='REELS'));
  }
});
test('a deal visible on the preview is kept alongside a frame within the two-image vision limit',async()=>{
  let input;
  const r=await run([row()],{preview:'1+1 Kaffee gratis',classifyOcr:async v=>{input=v;return negative;}});
  assert.equal(r.stats.signals,1);
  assert.deepEqual(input.visionImages.map(url=>Buffer.from(url.split(',')[1],'base64').toString()),['still','cover']);
  assert.doesNotMatch(input.ocrText,/gratis/);
  const old=storedItem({...row().item,media_product_type:'FEED'});
  assert.equal(standaloneReel(old),false);
});
test('missing sampled and promising originals remain explicitly open after a negative image verdict',async()=>{
  for(const entry of [missing(control),missing(ordinary,'#gratis')]) {
    const r=await run([entry]);
    assert.deepEqual([r.images,r.videos,r.calls,r.backlog.length],[1,0,1,1]);
    assert.equal(r.cache[entry.item.id].reviewGap,'missing-original');
    assert.equal(r.stats.filtered,0);
  }
});
test('original without preview, incomplete HTTP responses, OCR failures and retry-after cannot exclude',async()=>{
  const simple=row();delete simple.item.thumbnail_url;
  const full=await run([simple]);assert.equal(full.videos,1);assert.equal(full.stats.missingPreview,1);
  for(const opts of [{status:206},{fail:true}]) {
    const r=await run([row()],opts);assert.equal(r.stats.filtered,0);assert.equal(r.videos,1);
  }
  const pause=await run([row()],{status:429});
  assert.equal(pause.report.providerPaused,true);
  assert.deepEqual([pause.videos,pause.calls,pause.backlog.length],[0,0,1]);
});
test('exact private missing-original negative is screened once, with separate accounting and safe replay',async()=>{
  const initial=missing(), first=checkpoint();
  first.cp.intake([initial]);
  const old=await run([initial],{config:{mediaReelPrefilter:false},checkpoint:first.cp});
  assert.equal(old.cache[ordinary].reviewGap,'missing-original');
  resolve(first.cp,old);
  const next=checkpoint(first.saved()),resume=next.cp.resume();
  const r=await run([],{...resume,checkpoint:next.cp});
  assert.deepEqual([r.images,r.videos,r.calls,r.stats.savedFiltered,r.backlog.length],[0,0,0,1,0]);
  const work=resolve(next.cp,r);
  assert.equal(work.open,0);assert.equal(work.candidates,0);
  assert.equal(Object.values(next.saved().decisions)[0].reason,'reel-prefilter');
  const cover=instagramMediaCoverage({previous:{mediaBacklog:old.backlog},media:r,
    report:{generatedAt:now.toISOString(),discoveryWork:work},activeBacklog:resume.backlog,config:cfg});
  assert.deepEqual([cover.available,cover.prefilterExits,cover.reviewedExits,cover.freshDecisions],[1,1,0,0]);
  const again=checkpoint(next.saved()),repeated=missing();
  again.cp.intake([repeated]);
  const hit=await run([repeated],{...again.cp.resume(),checkpoint:again.cp,deferReview:true});
  assert.deepEqual([hit.images,hit.videos,hit.calls,hit.backlog.length],[0,0,0,0]);
  resolve(again.cp,hit);assert.equal(again.saved().queue.length,0);
  const changed=await run([row(ordinary,'1+1 Döner')],{cache:r.cache});
  assert.equal(changed.videos,1);assert.equal(changed.stats.filtered,0);
  const firstOriginal=await run([row()],{cache:r.cache,preview:'Neueröffnung'});
  assert.equal(firstOriginal.videos,1);
  const upgrade=await run([missing()],{cache:r.cache,config:{priorityReelAccounts:new Set(['lokal'])}});
  assert.equal(upgrade.stats.filtered,0);assert.equal(upgrade.backlog.length,1);
});
test('receipts, changed context, failed reads, old OCR and uncertain model results never count as saved filters',async()=>{
  const old=await run([missing()],{config:{mediaReelPrefilter:false}});
  for(const patch of [{contextKey:'other'},{warnings:['ocr']},{errors:['timeout']},{reviewGap:'uncertain-model'},
    {ai:{...positive}},{ai:{...negative,confidence:.1}},{visionImageCount:0},{aiFailure:{needsReceipt:true}},
    {truncatedText:true},{ocrAnalyzedAt:ago(26)},{aiPending:true}]) {
    const r=await run([],{cache:{[ordinary]:{...old.cache[ordinary],...patch}},backlog:old.backlog,deferReview:true});
    assert.equal(r.stats.filtered,0);
  }
  for(const guard of ['unconfirmed','protectsCandidate','historical']){
    const cp={unconfirmed:()=>false,packet(){},[guard]:()=>true};
    const r=await run([],{cache:old.cache,backlog:old.backlog,checkpoint:cp});
    assert.equal(r.stats.filtered,0);assert.equal(r.backlog.length,1);
  }
});
test('expired or empty legacy preview is refreshed locally without repeating paid review',async()=>{
  for (const preview of ['', 'Unsere Küche']) {
    const old=await run([missing()],{config:{mediaReelPrefilter:false},preview});
    const evidence={...old.cache[ordinary],...(preview && {analyzedAt:ago(25),ocrAnalyzedAt:ago(25)})};
    const r=await run([],{cache:{[ordinary]:evidence},backlog:old.backlog,preview});
    assert.deepEqual([r.images,r.calls,r.stats.filtered,r.stats.savedFiltered],[1,0,1,0]);
  }
});
test('intake keeps original for the worker and never reads a new thumbnail',async()=>{
  const r=await run([row()],{deferReview:true});
  assert.deepEqual([r.images,r.videos,r.calls,r.backlog.length],[0,0,0,1]);
  const w=await run([],{backlog:r.backlog});
  assert.equal(w.stats.filtered,1);
});
test('non-reels, duplicate contexts and partial analysis cannot be dropped by the reel filter',async()=>{
  for (const patch of [{media_type:'IMAGE'},{media_product_type:'FEED'},{media_type:'CAROUSEL_ALBUM'},
    {children:{incomplete:true}},{is_repost:true},{permalink:'https://www.instagram.com/p/Test/'}])
    assert.equal(standaloneReel({...row().item,...patch}),false);
  const a=row(),b=row();b.context.sourceType='hashtag';
  const r=await run([a,b]);
  assert.equal(r.stats.filtered,0);assert.equal(r.videos,1);
});
test('worker replays the private queue through actual collector admission, with no Slack, Graph or model request',async t=>{
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {runMetaInstagramCollector}=await import('../scraper/meta-instagram-deals.js');
  const {workerSummary}=await import('../scraper/instagram-media-worker.js');
  const root=await mkdtemp(join(tmpdir(),'ig-reels-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const config={...cfg,statePath:join(root,'state.json'),outputPath:join(root,'pending.json'),
    graphEvidencePath:join(root,'graph.json'),outputAllVerified:true,instagramAccessToken:'',
    instagramUserId:'',adLibraryToken:'',hashtags:[],dailyCoverage:false};
  const item=row();
  await writeFile(config.statePath,JSON.stringify({version:4,mediaBacklog:[item],updatedAt:ago(1)}));
  await writeFile(config.outputPath,JSON.stringify({source:'meta-instagram',lastUpdated:ago(1),totalDeals:0,deals:[]}));
  await writeFile(config.graphEvidencePath,JSON.stringify({source:'meta-instagram-graph-evidence',
    generatedAt:ago(1),totalPosts:0,blockedPosts:0,posts:[]}));
  let saved,reads=0,unexpected=0;
  const deny=()=>{unexpected++;throw Error('unexpected network or model request');};
  const result=await runMetaInstagramCollector({env:{INSTAGRAM_MEDIA_WORKER:'1',META_INSTAGRAM_REPLAY_STORED:'1'},
    now,write:false,config,discoveryStore:{load:()=>saved,save:p=>{saved=structuredClone(p);}},
    mediaTools:{tesseract:true},mediaFetchImpl:async url=>{
      if(url!==item.item.thumbnail_url)return deny();
      reads++;
      return new Response('preview',{headers:{'content-type':'image/jpeg'}});
    },execFileImpl:async()=>({stdout:'Unsere Küche in Wien'}),fetchImpl:deny,openAiFetchImpl:deny});
  result.report.runProvenance={runId:'12'};
  const s=workerSummary(result.report,result.state,'12');
  assert.deepEqual([reads,unexpected,s.modelCalls,s.backlogPending,s.dailyCoverage.prefilterExits],[1,0,0,0,1]);
  assert.equal(saved.queue.length,0);assert.equal(saved.outbox.length,0);
  assert.equal(result.payload.deals.length,0);
  assert.doesNotMatch(JSON.stringify([s,result.state]),/previewText|Unsere Küche|cdninstagram/);
});

test('identical restored thumbnails reuse only a current negative preview, never mark a missing video complete',async()=>{
  const {workerSummary}=await import('../scraper/instagram-media-worker.js');
  const entry=missing(control), {cp,saved}=checkpoint();
  cp.intake([entry]);
  const first=await run([entry],{checkpoint:cp});
  assert.equal(first.calls,1);
  assert.match(first.cache[control].previewReceipt,/^[a-f0-9]{64}$/);
  resolve(cp,first);
  let snapshot=saved();
  for (const age of [2,22]) {
    const next=checkpoint(snapshot);
    const changed=missing(control);
    changed.item.thumbnail_url+='?sig='+age;
    const intake=await run([changed],{...next.cp.resume(),checkpoint:next.cp,deferReview:true,time:new Date(ago(-age))});
    assert.equal(intake.calls+intake.images,0);
    resolve(next.cp,intake);
    const resume=checkpoint(next.saved()), prior=resume.cp.resume();
    const r=await run([],{...prior,checkpoint:resume.cp,time:new Date(ago(-age))});
    assert.deepEqual([r.images,r.videos,r.calls,r.stats.filtered,r.backlog.length],[1,0,0,0,1]);
    assert.equal(r.cache[control].reviewGap,'missing-original');
    assert.equal(r.cache[control].mediaIdentity,undefined);
    assert.equal(r.cache[control].coverageReceipt,undefined);
    assert.equal(r.cache[control].analyzedAt,now.toISOString());
    assert.equal(r.report.reusedOpenPreviews,1);
    assert.equal(r.report.contentReused,0);
    const work=resolve(resume.cp,r);
    assert.equal(work.open,1);
    const summary=instagramMediaCoverage({previous:{mediaBacklog:prior.backlog},media:r,
      report:{generatedAt:ago(-age),discoveryWork:work},activeBacklog:prior.backlog,config:cfg});
    assert.deepEqual([summary.open,summary.missingOriginal,summary.reusedExits,summary.freshDecisions],[1,1,0,0]);
    const report={generatedAt:ago(-age),finishedAt:ago(-age),runProvenance:{runId:'12'},
      mediaWorker:true,backlogOnly:true,replayMode:'stored-originals',discoveryWork:work,
      configured:{adLibrary:false},freshPostsFetched:0,newDeals:0,
      sources:{adLibrary:{fetched:0},instagramGraph:{fetched:0,requestBudget:{requests:0},
        mediaEvidence:{...r.report,dailyCoverage:summary}}}};
    const publicSummary=workerSummary(report,{mediaBacklog:r.backlog},'12');
    assert.equal(publicSummary.reusedOpenPreviews,1);
    assert.doesNotMatch(JSON.stringify(publicSummary),/previewReceipt|cdninstagram|[a-f0-9]{64}/);
    snapshot=resume.saved();
  }
  const recovered=checkpoint(snapshot);
  const original=await run([row(control)],{...recovered.cp.resume(),checkpoint:recovered.cp,time:new Date(ago(-23))});
  assert.deepEqual([original.videos,original.calls,original.backlog.length],[1,1,0]);
});

test('missing-original preview receipt requires complete identical bytes, OCR, posting, model and merchant',async()=>{
  const entry=missing(control), {cp}=checkpoint();
  cp.intake([entry]);
  const first=await run([entry],{checkpoint:cp});
  const old=first.cache[control];
  for (const mode of ['file','path','partial','caption','category','model','ocr','clock','stamp','verdict','receipt','protected']) {
    const current=missing(control), {cp}=checkpoint();
    current.item.thumbnail_url+='?sig=renewed';
    if (mode==='caption') current.item.caption+=' Heute';
    if (mode==='path') current.item.thumbnail_url='https://cdninstagram.com/media/replacement.jpg';
    if (mode==='category') current.context.account.category='bakery';
    cp.intake([current]);
    const prior=structuredClone(old);
    if (mode==='stamp') prior.analyzedAt=ago(1);
    if (mode==='verdict') prior.ai.confidence=.90;
    if (mode==='receipt') prior.previewReceipt='0'.repeat(64);
    if (mode==='protected') cp.protectsCandidate=()=>true;
    const r=await run([current],{checkpoint:cp,cache:{[control]:prior},
      ...(mode==='model' && {config:{mediaLlmModel:'changed-model'}}),
      ...(mode==='file' && {mediaFetchImpl:async()=>new Response('changed',{headers:{'content-type':'image/jpeg'}})}),
      ...(mode==='partial' && {status:206}),
      ...(mode==='clock' && {time:new Date(ago(-25))}),
      ...(mode==='ocr' && {preview:'Preiswerter Kaffee in Wien'})});
    assert.equal(r.calls,1,mode);
    assert.equal(r.backlog.length,1,mode);
    assert.equal(r.report.reusedOpenPreviews,undefined,mode);
  }
});
