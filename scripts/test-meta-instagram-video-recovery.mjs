import test from 'node:test';
import assert from 'node:assert/strict';
import {buildConfig, runMetaInstagramCollector} from '../scraper/meta-instagram-deals.js';
import {createGraphCheckpoint} from '../scraper/instagram-media-checkpoint.js';
import {mediaContentKey} from '../scraper/instagram-media-evidence.js';

const now = new Date('2026-12-27T10:28:38.000Z');
const at = h=>new Date(+now+h*3600000).toISOString();
const preview={id:'123456789',username:'cafewien',caption:'Unser Wiener Kaffee im Advent',
  timestamp:at(-2),permalink:'https://www.instagram.com/reel/CafeWien/',media_type:'VIDEO',
  thumbnail_url:'https://scontent.cdninstagram.com/cafe.jpg?sig=photo'};
const original={...preview,media_url:'https://scontent.cdninstagram.com/cafe.mp4?sig=video'};
const account={username:'cafewien',category:'food',accountType:'merchant',verifiedVienna:true};
const context={sourceType:'account',sourceName:'@cafewien',account};
const gap={imageCount:1,videoFrameCount:0,reviewGap:'missing-original',analyzedAt:at(-1),
  contentKey:mediaContentKey(preview)};
const page=(rows,more=false,owner='cafewien')=>({business_discovery:{username:owner,name:'Café Wien',
  media:{data:rows,...(more&&{paging:{next:'not-followed',cursors:{after:'cursor2'}}})}}});
const offline='/__freefinder_offline_fixture__';
const config={...buildConfig({INSTAGRAM_ACCESS_TOKEN:'offline',INSTAGRAM_USER_ID:'9876',
  META_INSTAGRAM_ACCOUNTS:account.username,META_INSTAGRAM_VERIFIED_ACCOUNTS:account.username,
  META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1',
  META_INSTAGRAM_MEDIA_OCR_ENABLED:'1',META_INSTAGRAM_MEDIA_VISION_ENABLED:'1',
  META_INSTAGRAM_MEDIA_LLM_ENABLED:'1'},now),coverageMode:true,dailyCoverage:false,foodSourcesOnly:false,foodAccountShare:0,
  hashtags:[],taggedMediaEnabled:false,adLibraryToken:'',maxAccountsPerRun:1,maxAccountBackfill:0,
  maxRetries:0,maxGraphRequests:3,maxPagesPerSource:3,
  statePath:offline+'/state',outputPath:offline+'/output',graphEvidencePath:offline+'/evidence'};
async function scan(pages,{item=preview,evidence=gap,queued=at(-1),retry,history=false,coverage=true,
    hold=false,limit=3,cache=false}={}) {
  const row={item:{...item},context,mediaQueuedAt:queued,...(retry&&{mediaRetry:retry})};
  let saved;
  const save=p=>{saved=structuredClone(p);};
  const seed=createGraphCheckpoint({owner:'prior',now:new Date(queued),config,save});
  seed.intake([row]);
  if(evidence) seed.packet([{...row,item:{...row.item,_mediaEvidence:evidence}}]);
  if(history) saved.queue[0].historicalMedia=true;
  if(hold) seed.beforeModel(row,{...gap,aiPending:true});
  const calls=[],bad=[];
  const forbidden=()=>{bad.push('unexpected');throw Error('offline');};
  const collector=await runMetaInstagramCollector({
    now,write:false,config:{...config,coverageMode:coverage,maxGraphRequests:limit},env:{META_INSTAGRAM_DEFER_REVIEW:'1'},
    discoveryStore:{load:()=>saved,save},
    paths:{watchlistPath:offline+'/watch',registryPath:offline+'/registry',candidatePaths:[]},
    ...(cache&&{scanState:{scope:config.graphVersion+':9876',sources:{'account:cafewien':{
      updatedAt:at(-.01),rows:[preview],report:{pages:1,incomplete:false}}}}}),
    fetchImpl:async raw=>{
      const url=new URL(raw);
      const fields=url.searchParams.get('fields')||'';
      if(url.hostname!=='graph.facebook.com'||!url.pathname.endsWith('/9876')
          ||!fields.includes('business_discovery.username(cafewien)')||!fields.includes('media_url'))return forbidden();
      const p=pages[calls.length];
      calls.push(fields.includes('.after(')?'next':'head');
      if(!p)return forbidden();
      return Response.json(p);
    },
    mediaTools:{tesseract:true},mediaFetchImpl:forbidden,analyzeMediaItem:forbidden,openAiFetchImpl:forbidden,
  });
  assert.deepEqual(bad,[]);
  const graph=collector.report.sources.instagramGraph;
  assert.equal(graph.requestBudget.requests,calls.length);
  assert.equal(graph.mediaEvidence.totalModelCalls,0);
  assert.equal(collector.report.newDeals,0);
  assert.equal(collector.shouldFail,false);
  assert.doesNotMatch(JSON.stringify(collector),/sig=video|sig=photo/);
  const reopened=createGraphCheckpoint({owner:'next',now:new Date(at(.1)),config,previous:saved,save});
  return {calls,summary:graph.videoRecovery,backlog:reopened.resume().backlog,cache:reopened.resume().cache,saved,graph};
}

test('deeper regular profile read restores a missing original to private work, with no extra reads',async()=>{
  const result=await scan([page([preview],true),page([original])]);
  assert.deepEqual(result.calls,['head','head']);
  assert.deepEqual(result.summary,{waiting:1,observed:1,withOriginal:1,retained:0});
  assert.equal(result.backlog.length,1);
  assert.equal(result.backlog[0].item.media_url,original.media_url);
  assert.equal(result.backlog[0].mediaQueuedAt,at(-1));
  assert.equal(result.cache[original.id]?.reviewGap,undefined);
  assert.equal(result.saved.outbox.length,0);
  assert.equal(result.graph.fetched,1);
});

test('overlapping Graph pages cannot downgrade the video to a thumbnail',async()=>{
  const r=await scan([page([original],true),page([preview])],{coverage:false});
  assert.deepEqual(r.calls,['head','next']);
  assert.equal(r.backlog[0].item.media_url,original.media_url);
  assert.equal(r.summary.withOriginal,1);
});

test('a fresh private original survives an identical preview, without renewing its clock',async()=>{
  const r=await scan([page([preview])],{item:original,evidence:null});
  assert.deepEqual(r.calls,['head']);
  assert.equal(r.summary.retained,1);
  assert.equal(r.backlog[0].item.media_url,original.media_url);
  assert.equal(r.backlog[0].mediaQueuedAt,at(-1));
});

test('no speculation from a cached scan, an expired original, a changed preview, or held work',async()=>{
  for (const options of [{queued:at(-25)},{history:true},{hold:true},{cache:true},
      {retry:{attempts:2,until:at(3)}},{evidence:{...gap,aiFailure:{needsReceipt:true}}}]) {
    const r=await scan([page([preview])],{item:original,evidence:null,...options});
    assert.equal(r.summary.retained,0);
    assert.deepEqual(r.calls,options.cache?[]:['head']);
    if(options.hold) assert.equal(r.saved.receiptPending.length,1);
  }
  const r=await scan([page([{...preview,thumbnail_url:preview.thumbnail_url+'&changed=1'}])],{item:original,evidence:null});
  assert.equal(r.summary.retained,0);
});

test('no alternate media-node request, no certification from a thumbnail, no quota extension',async()=>{
  for (const [limit,pages] of [[1,[page([preview],true)]],[3,[page([preview])]]]) {
    const r=await scan(pages,{limit});
    assert.deepEqual(r.calls,['head']);
    assert.equal(r.summary.withOriginal,0);
    assert.equal(r.backlog[0].item.media_url,undefined);
    assert.equal(r.cache[preview.id]?.reviewGap,'missing-original');
  }
});

test('a repeated ID never joins unrelated versions or unauthorized media',async()=>{
  for(const delta of [{caption:'Anderer Preis'}, {username:'other'}, {timestamp:at(-3)},
      {permalink:'https://www.instagram.com/reel/Other/'},{media_type:'IMAGE'},
      {thumbnail_url:'https://cdninstagram.com/other.jpg'},{is_repost:true},
      {media_url:preview.thumbnail_url},{media_url:'https://other.invalid/example.mp4'},
      {media_url:original.media_url+'&access_token=invalid'}]) {
    const r=await scan([page([preview],true),page([{...original,...delta}])]);
    assert.deepEqual(r.calls,['head','head']);
    assert.equal(r.summary.withOriginal,0);
    assert.equal(r.backlog[0].item.media_url,undefined);
  }
  const other=await scan([page([preview],true),page([original],false,'unrelated')]);
  assert.equal(other.summary.withOriginal,0);
  assert.equal(other.backlog[0].item.media_url,undefined);
});

test('a later fresh video outranks an earlier restored download target',async()=>{
  const fresh={...original,media_url:'https://scontent.cdninstagram.com/cafe.mp4?sig=renewed'};
  const r=await scan([page([preview],true),page([fresh])],{item:original,evidence:null});
  assert.deepEqual(r.calls,['head','head']);
  assert.equal(r.backlog[0].item.media_url,fresh.media_url);
  assert.equal(r.summary.retained,0);
});

test('a fresh original does not consume any extra slot and stays subject to pending review',async()=>{
  const r=await scan([page([original])]);
  assert.deepEqual(r.calls,['head']);
  assert.equal(r.backlog[0].item.media_url,original.media_url);
  assert.equal(r.summary.withOriginal,1);
  assert.equal(r.graph.mediaEvidence.backlogPending,1);
  assert.equal(r.saved.outbox.length,0);
});

test('a stronger repeated observation cannot evade an outstanding retry or model receipt',async()=>{
  for (const options of [{retry:{attempts:2,until:at(3)}},{hold:true}]) {
    const r=await scan([page([preview],true),page([original])],options);
    assert.deepEqual(r.calls,['head','head']);
    assert.equal(r.summary.withOriginal,0);
    assert.equal(r.backlog[0].item.media_url,undefined);
    if(options.retry) assert.deepEqual(r.backlog[0].mediaRetry,options.retry);
    if(options.hold) assert.equal(r.saved.receiptPending.length,1);
  }
});
