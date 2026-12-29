import test from 'node:test';
import assert from 'node:assert/strict';
import {selectCoverageAccounts,selectCoverageHashtags} from '../scraper/instagram-source-scheduler.js';
import {FOOD_GRAPH_HASHTAGS} from '../scraper/instagram-food-source-policy.js';
import {prioritySources} from '../scraper/instagram-work-routing.js';
import {fairMediaPackets} from '../scraper/instagram-media-selection.js';
import {buildConfig} from '../scraper/meta-instagram-deals.js';
import {enrichInstagramGraphMedia,mediaReviewGap} from '../scraper/instagram-media-evidence.js';
import {inspectModelReceipts,historicalGraphRecord} from '../scraper/instagram-media-checkpoint.js';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';

const now=new Date('2026-12-29T11:00:00Z');
const at=h=>new Date(+now+h*3600000).toISOString();
const base='https://cdninstagram.com/';
const post=id=>({
  item:{id:String(id),media_type:'VIDEO',timestamp:at(-1),caption:'Heute 1+1 gratis Kaffee in Wien',
    permalink:'https://www.instagram.com/reel/abc'+id+'/',username:'cafe',thumbnail_url:base+id+'.jpg'},
  context:{sourceType:'account',sourceName:'@cafe',account:{username:'cafe',accountType:'merchant',category:'food'}},
});

test('missing-original preview hints respect the existing version, candidate, age and receipt protections',()=>{
  const entry=post(1);
  const wants=(e={},cp={})=>prioritySources([entry],{1:{ai:{isDeal:false},reviewGap:'missing-original',...e}},
    now,cp).accounts.has('cafe');
  assert.equal(wants(),true);
  for (const prop of ['unconfirmed','historical','protectsCandidate'])
    assert.equal(wants({},{[prop]:()=>true}),false);
  for (const evidence of [{ai:{isDeal:true}},{aiPending:true},{reviewGap:'other'},{aiFailure:{needsReceipt:true}}])
    assert.equal(wants(evidence),false);
  entry.item.timestamp=at(-72);
  assert.equal(wants(),false);
});

test('merchant hints move due accounts into the finite selection, excluding cooldowns and new districts',()=>{
  const accounts=Array.from({length:8},(_,n)=>({username:'cafe0'+n,category:'food',accountType:'merchant',
    postcode:'1010',foodDiscoveryEligible:true}));
  const state={accountPerformance:Object.fromEntries(accounts.map(a=>[a.username,{lastRunAt:at(-36),runs:1}]))};
  const names=(...preferred)=>selectCoverageAccounts(accounts,{dailyCoverage:true,coverageMode:true,
    foodSourcesOnly:true,maxAccountsPerRun:2,foodAccountShare:1,originalPriority:{accounts:new Set(preferred)}},
    state,now).map(a=>a.username);
  const current=names(), target='cafe07';
  assert.equal(current.length,2);
  assert.ok(!current.includes(target));
  assert.equal(names(target).length,current.length);
  assert.ok(names(target).includes(target));
  accounts[7].postcode='1220';
  assert.deepEqual(names(target),names());
  accounts[7].postcode='1010';
  state.accountPerformance[target].lastRunAt=at(-.1);
  assert.ok(!names(target).includes(target));
  state.accountPerformance[target].lastRunAt=at(-36);
  state.sourceFailures={accounts:{[target]:{cooldownUntil:at(1)}}};
  assert.ok(!names(target).includes(target));
});

test('tag hints apply before the cut and preserve oldest, cooling, retry and rotation restrictions',()=>{
  const tags=FOOD_GRAPH_HASHTAGS.slice(0,12);
  const select=(preferred=[],cooling=[],retry=new Map())=>selectCoverageHashtags(tags,{maxHashtagsPerRun:2,
    foodSourcesOnly:true,originalPriority:{tags:new Set(preferred)},tagProgress:{cooling:new Set(cooling),retry}}, {}, now);
  const baseline=select(),target='wienkaffee';
  assert.equal(baseline.length,2);
  assert.deepEqual(select(['viennafood']),baseline);
  assert.deepEqual(select([target]),[baseline[0],target]);
  assert.deepEqual(select([target],[target]),baseline);
  assert.deepEqual(select(['outside']),baseline);
  const retry=new Map([[tags.at(-1),1]]);
  assert.ok(select([target],[],retry).includes(tags.at(-1)));
});

test('idle verification slots prioritize disappearing gallery originals and fresh media, never extra work',()=>{
  const entries=Array.from({length:10},(_,i)=>post(i));
  const last=entries.at(-1), soon=Math.floor((+now+60000)/1000).toString(16);
  const plan=(verify=new Set())=>fairMediaPackets(entries,now,7,verify,true);
  const baseline=fairMediaPackets(entries,now);
  last.item.thumbnail_url=base+'thumb.jpg?oe='+soon;
  assert.deepEqual(plan(),baseline);
  last.item.media_url='https://notcdninstagram.com/movie.mp4?oe='+soon;
  assert.deepEqual(plan(),baseline);
  delete last.item.media_url;
  last.item.media_type='CAROUSEL_ALBUM';
  const panel={media_type:'VIDEO',media_url:base+'movie.mp4?oe='+soon};
  last.item.children={data:[{media_type:'IMAGE',media_url:base+'image.jpg'},panel]};
  assert.equal(plan()[2],last);
  assert.equal(new Set(plan()).size,entries.length);
  assert.equal(plan(new Set([entries[7]]))[2],entries[7]);
  panel.media_url=base+'movie.mp4';
  assert.deepEqual(plan(),baseline);
  last.mediaQueuedAt=at(-.1);
  assert.equal(plan()[2],last);
  last.mediaRetry={retryAt:at(1)};
  assert.notEqual(plan()[2],last);
});

test('inspecting exact-version model holds is read only and reveals no identifiers or content',()=>{
  const queue=Array.from({length:6},(_,n)=>({...historicalGraphRecord(post(n+1)),reason:'model-receipt-pending'}));
  const state={source:'meta-instagram',queue,receipts:{},outbox:[]};
  const [unresolved,inFlight,local,changed,conflict]=queue;
  unresolved.evidence={aiFailure:{needsReceipt:true}};
  state.inFlight={key:inFlight.key,version:inFlight.version};
  local.evidence={ai:{isDeal:false,offerText:'private test'}};
  changed.item.caption='new terms';
  state.receipts[discoveryReceiptKey(conflict.key,conflict.version)]={};
  const before=structuredClone(state);
  assert.deepEqual(inspectModelReceipts(state),{total:6,mismatch:1,conflicting:1,ambiguous:1,interrupted:1,
    localResponse:1,missing:1});
  assert.equal(inspectModelReceipts(state,[structuredClone(local)]).mismatch,1);
  assert.equal(inspectModelReceipts(state,[unresolved]).total,1);
  assert.deepEqual(state,before);
});

const config=buildConfig({META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',META_INSTAGRAM_MEDIA_OCR_ENABLED:'1',
  META_INSTAGRAM_MEDIA_LLM_ENABLED:'0',META_INSTAGRAM_MEDIA_VISION_ENABLED:'0',
  META_INSTAGRAM_MEDIA_MAX_ASSETS_PER_POST:'4'},now);
const read=async (item,opts={})=>enrichInstagramGraphMedia([{...post(1),item:{...post(1).item,...item}}],
  config,now,{tools:{tesseract:true,ffmpeg:true,ffprobe:true},prioritizeOffers:true,prioritizeOriginals:true,
    mediaFetchImpl:async url=>new Response('1234',{headers:{'content-type':url.endsWith('mp4')?'video/mp4':'image/jpeg'}}),
    execFileImpl:async()=>({stdout:'Heute Gratis Kaffee Wien'}),openAiFetchImpl:assert.fail,
    shouldAnalyzeEntry:()=>true,...opts});
test('successful original transfers include video and gallery images, not previews or cache-only hits',async()=>{
  const img={media_type:'IMAGE',media_url:base+'2.jpg'};
  const video={media_type:'VIDEO',media_url:base+'3.mp4'};
  const gallery={media_type:'CAROUSEL_ALBUM',children:{data:[img,video]}};
  assert.equal((await read({})).report.originalDownloads,0);
  assert.equal((await read(img)).report.originalDownloads,1);
  assert.equal((await read(video)).report.originalDownloads,1);
  assert.equal((await read(gallery)).report.originalDownloads,2);
  assert.equal((await read(img,{localOnly:true,mediaFetchImpl:assert.fail})).report.originalDownloads,0);
});
test('partial bodies and incorrect MIME types cannot count as original files',async()=>{
  const img={media_type:'IMAGE',media_url:base+'2.jpg'};
  for (const options of [{status:206,headers:{'content-type':'image/jpeg','content-range':'bytes 0-3/8'}},
    {headers:{'content-type':'text/html'}},{headers:{'content-type':'image/jpeg','content-length':'8'}}])
    assert.equal((await read(img,{mediaFetchImpl:async()=>new Response('1234',options)})).report.originalDownloads,0);
});

test('negative gallery verdict requires all images and sampled videos even for old cache entries',()=>{
  const photos=[1,2].map(n=>({media_type:'IMAGE',media_url:base+n+'.jpg'}));
  const item={media_type:'CAROUSEL_ALBUM',children:{data:photos}};
  const prior={ai:{isDeal:false,confidence:.99,exclusion:'generic-content'},availableAssetCount:2};
  for (const visionImageCount of [undefined,NaN,'2',1])
    assert.equal(mediaReviewGap(item,{...prior,visionImageCount},config),'carousel-visual-coverage');
  const complete={...prior,visionImageCount:2};
  assert.equal(mediaReviewGap(item,complete,config),'');
  item.children.incomplete=true;
  assert.equal(mediaReviewGap(item,complete,config),'carousel-incomplete');
  item.children.incomplete=false;
  photos[1]={media_type:'VIDEO',media_url:base+'2.mp4'};
  assert.equal(mediaReviewGap(item,complete,config),'video-or-audio-unsampled');
});
