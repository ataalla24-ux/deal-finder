import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildConfig,normalizeGraphMediaItem,runMetaInstagramCollector} from '../scraper/meta-instagram-deals.js';
import {createGraphCheckpoint} from '../scraper/instagram-media-checkpoint.js';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {enrichInstagramGraphMedia} from '../scraper/instagram-media-evidence.js';

const now=new Date('2026-12-28T21:40:00Z');
const ago=h=>new Date(+now-h*3600000).toISOString();
const cfg=buildConfig({META_INSTAGRAM_REEL_PREFILTER:'1',META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',
  META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1',META_INSTAGRAM_MEDIA_OCR_ENABLED:'1',
  META_INSTAGRAM_MEDIA_LLM_ENABLED:'1',META_INSTAGRAM_MEDIA_VISION_ENABLED:'1',
  META_INSTAGRAM_MEDIA_VISION_MAX_IMAGES_PER_POST:'2',OPENAI_API_KEY:'fake-offline'},now);
function post(id='998881',caption='Buffet für 21,90 € in Wien') {
  return {item:{id,username:'lokal',caption,timestamp:ago(2),media_type:'VIDEO',
    permalink:'https://www.instagram.com/reel/Wien'+id+'/',
    thumbnail_url:'https://cdninstagram.com/media/'+id+'.jpg'},
    context:{sourceType:'account',sourceName:'@lokal',account:{username:'lokal',accountType:'merchant',category:'food'}}};
}
async function fixture(t,entry) {
  const root=await mkdtemp(join(tmpdir(),'ig-weak-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const config={...cfg,statePath:join(root,'state.json'),outputPath:join(root,'pending.json'),
    graphEvidencePath:join(root,'graph.json'),outputAllVerified:true,instagramAccessToken:'',
    instagramUserId:'',adLibraryToken:'',hashtags:[],dailyCoverage:false};
  await writeFile(config.statePath,JSON.stringify({version:4,mediaBacklog:[],updatedAt:ago(1)}));
  await writeFile(config.outputPath,JSON.stringify({source:'meta-instagram',lastUpdated:ago(1),totalDeals:0,deals:[]}));
  await writeFile(config.graphEvidencePath,JSON.stringify({source:'meta-instagram-graph-evidence',
    generatedAt:ago(1),totalPosts:0,blockedPosts:0,posts:[]}));
  let saved;
  const save=p=>{saved=structuredClone(p);};
  const seed=createGraphCheckpoint({owner:'origin',now:new Date(ago(1)),config,save});
  seed.intake([entry]);
  saved.queue[0].reason='weak-food-offer';
  const actions=[];
  const fail=()=>{actions.push('unexpected');throw Error('external request');};
  async function run(ocr='Unser Lokal in Wien') {
    const result=await runMetaInstagramCollector({env:{INSTAGRAM_MEDIA_WORKER:'1',META_INSTAGRAM_REPLAY_STORED:'1'},
      now,write:false,config,discoveryStore:{load:()=>structuredClone(saved),save},
      mediaTools:{tesseract:true,ffmpeg:true,ffprobe:true},
      mediaFetchImpl:async url=>{
        if(entry.item.media_url && url===entry.item.media_url) {
          actions.push('video');
          return new Response('clip',{headers:{'content-type':'video/mp4'}});
        }
        if(url!==entry.item.thumbnail_url)return fail();
        actions.push('thumbnail');
        return new Response('preview',{headers:{'content-type':'image/jpeg'}});
      },execFileImpl:async(command,args)=>{
        if(command==='ffprobe') return {stdout:JSON.stringify({format:{duration:2},
          streams:[{codec_type:'video',width:320,height:240}]})};
        if(command==='ffmpeg'){
          if(args.at(-1)!=='-')await writeFile(args.at(-1),'image');
          return {stdout:'',stderr:''};
        }
        assert.equal(command,'tesseract');actions.push('ocr');return {stdout:ocr};
      },fetchImpl:fail,openAiFetchImpl:fail,classifyOcr:async()=>{
        actions.push('model');
        return {isDeal:false,confidence:.99,exclusion:'generic-content',offerText:''};
      }});
    assert.equal(result.payload.deals.length,0);
    assert.deepEqual(saved.outbox,[]);
    return result.report.sources.instagramGraph.mediaEvidence;
  }
  function addVideo() {
    entry.item.media_url='https://cdninstagram.com/media/'+entry.item.id+'.mp4';
    const cp=createGraphCheckpoint({owner:'next',now,config,save,previous:structuredClone(saved)});
    cp.intake([entry]);
  }
  return {actions,run,addVideo,get state(){return saved;}};
}
test('stored hashtag without a URL waits and a fresh original returns to the media worker',async t=>{
  const entry=post('123450','Unser normales Restaurant in Wien');
  entry.context={sourceType:'hashtag',sourceName:'#wien'};
  delete entry.item.thumbnail_url;
  const f=await fixture(t,entry);
  f.state.queue[0].reason='media-or-evidence-missing';
  const held=await f.run();
  assert.equal(held.analyzed,0);
  assert.deepEqual(f.actions,[]);
  assert.equal(f.state.queue[0].reason,'media-or-evidence-missing');
  assert.deepEqual(f.state.decisions,{});
  f.addVideo();
  const fresh=await f.run();
  assert.ok(fresh.videoFrames>0);
  assert.equal(f.actions.filter(a=>a==='video').length,1);
});
test('weak offer with only a preview gets one OCR read and waits for the video without model replay',async t=>{
  const entry=post();
  assert.equal(normalizeGraphMediaItem(entry.item,entry.context,cfg,now).rejection,'weak-food-offer');
  const f=await fixture(t,entry);
  const first=await f.run();
  assert.deepEqual(f.actions,['thumbnail','ocr']);
  assert.deepEqual([first.analyzed,first.videoFrames,first.totalModelCalls],[1,0,0]);
  assert.equal(f.state.queue[0].reason,'missing-original');
  assert.equal(f.state.queue[0].evidence.reviewGap,'missing-original');
  const replay=await f.run();
  assert.deepEqual(f.actions,['thumbnail','ocr']);
  assert.deepEqual([replay.analyzed,replay.totalModelCalls],[0,0]);
  assert.equal(f.state.queue[0].reason,'missing-original');
});
test('a concrete benefit in the preview still needs verification, a negative leaves the video open',async t=>{
  const f=await fixture(t,post());
  await f.run('Nur heute 1+1 Pizza gratis in Wien');
  assert.deepEqual(f.actions,['thumbnail','ocr','model']);
  assert.equal(f.state.queue[0].reason,'missing-original');
});
test('a later original is fresh work despite a cached missing-original preview',async t=>{
  const f=await fixture(t,post());
  await f.run();
  f.addVideo();
  const media=await f.run();
  assert.equal(f.actions.filter(a=>a==='video').length,1);
  assert.ok(media.videoFrames>0);
  assert.equal(f.actions.filter(a=>a==='model').length,1);
  assert.ok(!f.actions.includes('unexpected'));
});
test('an unconfirmed model request remains protected even for a weak offer',async t=>{
  const f=await fixture(t,post());
  const row=f.state.queue[0];
  const token=discoveryReceiptKey(row.key,row.version);
  row.reason='model-receipt-pending';
  f.state.receiptPending=[token];
  const media=await f.run();
  assert.equal(media.unconfirmedRequests,1);
  assert.deepEqual(f.actions,[]);
  assert.deepEqual(f.state.receiptPending,[token]);
});
test('the first offer slot favors a potential deal over routine high-priority copy and still serves both',async()=>{
  const normal=post('998880','Eine typische Pizza in Wien');
  normal.context.mediaPriorityBoost=500;
  const weak=post();
  const order=[];
  await enrichInstagramGraphMedia([normal,weak],cfg,now,{tools:{tesseract:true},prioritizeOffers:true,
    analyzeItem:async item=>{order.push(item.id);return {errors:['offline fixture']};},
    mediaFetchImpl:assert.fail,openAiFetchImpl:assert.fail});
  assert.deepEqual(order,[weak.item.id,normal.item.id]);
});
