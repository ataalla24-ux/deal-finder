import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfig } from '../scraper/meta-instagram-deals.js';
import { enrichInstagramGraphMedia, mediaContentKey, reusableOcrEvidence } from '../scraper/instagram-media-evidence.js';

const now = new Date('2026-12-17T17:00:00Z');
const config = buildConfig({
  META_INSTAGRAM_MEDIA_MAX_POSTS_PER_RUN:'48', META_INSTAGRAM_MEDIA_MAX_ASSETS_PER_POST:'4',
  META_INSTAGRAM_MEDIA_FLEX_POSTS:'12', META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_RUN:'1',
  OPENAI_API_KEY:'test-only',
}, now);
const item = i => ({ item:{ id:String(i), media_type:'IMAGE', media_url:'https://cdninstagram.com/x/'+i,
  timestamp:'2026-12-17T15:00:00Z', caption:'Wien Kaffee und Mehlspeisen',
  permalink:'https://www.instagram.com/p/TEST'+i+'/' }, context:{ sourceType:'account' } });
const rows = () => Array.from({length:80}, (_,i)=>item(i+1));
const evidence = { imageCount:1, errors:[], warnings:[], downloadAttempts:1, ocrText:'Ein Kaffee am Nachmittag in Wien' };
const denied = { downloadAttempts:3, errors:['media HTTP 403 after 3 attempts'] };
const run = (entries,options={},cfg={}) => enrichInstagramGraphMedia(entries, {
  ...config, mediaLlmMaxCallsPerRun:0, ...cfg,
}, now, {
  prioritizeOffers:true, tools:{tesseract:true}, allowExtra:()=>true,
  analyzeItem:async()=>evidence, classifyOcr:async()=>assert.fail('unexpected AI call'), ...options,
});

test('two confirmed missing media IDs leave the other 12 OCR slots usable', async()=>{
  let refresh=0, calls=0;
  const r=await run(rows(),{
    analyzeItem:async post=>{calls++;return Number(post.id)<=2 ? denied : evidence;},
    refreshMediaItem:async()=>{refresh++;throw Object.assign(new Error('missing'),{mediaRefreshScope:'item'});},
  });
  assert.deepEqual([refresh,calls,r.report.extraOcr,r.report.mediaRefreshItemFailures],[2,60,12,2]);
  assert.equal(new Set(r.report.audit.analyzedIds).size,60);
  assert.equal(r.report.aiCalls,0);
  assert.equal(r.backlog.filter(e=>e.mediaRetry).length,2);
  assert.equal(r.report.mediaRefreshBlocked,false);
});
test('successful scoped refresh counts original and replacement, while extra OCR cannot refresh',async()=>{
  let first=true, refresh=0, calls=0;
  const r=await run(rows(),{
    analyzeItem:async (post,cfg,opts)=>{
      calls++;
      if (first) {first=false;return denied;}
      if (opts.deadline) {
        assert.equal(cfg.mediaVisionEnabled,false);
        if(calls===50) return denied;
      }
      return evidence;
    },
    refreshMediaItem:async ({item})=>{refresh++;return {...item,media_url:item.media_url+'?rev=2'};},
  });
  assert.deepEqual([refresh,calls,r.report.extraOcr,r.report.mediaRefreshRecovered],[1,61,12,1]);
  assert.equal(r.report.downloadAttempts,65);
  assert.equal(r.report.aiCalls,0);
});
test('provider, unknown, mismatched and Retry-After failures never grant spare capacity',async()=>{
  const until='2026-12-19T13:00:00.000Z';
  for(const failure of [{mediaRefreshScope:'provider'}, {}, {mediaRefreshScope:'item', mediaRetryAt:until}, null]){
    const r=await run(rows(),{
      analyzeItem:async post=>post.id==='1'?denied:evidence,
      refreshMediaItem:async()=>{
        if(failure===null) return {id:'wrong'};
        throw Object.assign(new Error('hidden'), failure);
      },
    });
    assert.equal(r.report.mediaRefreshBlocked,true);
    assert.equal(r.report.extraOcr,0);
    if(failure?.mediaRetryAt)assert.equal(r.backlog.find(e=>e.item.id==='1').mediaRetry.until,until);
    assert.equal(JSON.stringify(r.report).includes('hidden'),false);
  }
});
test('a provider pause during extra OCR stops the next item and preserves its deadline',async()=>{
  const until='2026-12-18T04:00:00.000Z';
  let calls=0;
  const r=await run(rows(),{analyzeItem:async()=>++calls===49?
    {errors:['media HTTP 429'],mediaRetryAt:until,downloadAttempts:1}:evidence});
  assert.deepEqual([calls,r.report.extraOcr,r.report.providerPaused],[49,1,true]);
  assert.equal(r.backlog.filter(e=>e.mediaRetry?.until===until).length,1);
});
test('skip an oversized carousel, never truncate it and never exceed existing download envelope',async()=>{
  const entries=rows();
  for(const {item} of entries){
    item.timestamp='2026-12-13T17:00:00Z';
    if(item.id==='49') {
      item.media_type='CAROUSEL_ALBUM';
      item.children={data:[1,2,3,4].map(n=>({media_type:'IMAGE',media_url:item.media_url+'/'+n}))};
      entries[48].context.mediaPriorityBoost=-12;
    }
  }
  let calls=0;
  const r=await run(entries,{analyzeItem:async post=>{
    calls++;
    assert.notEqual(post.id,'49');
    return {...evidence,downloadAttempts:calls<=45?4:3};
  }});
  assert.equal(r.report.extraOcrSkippedForSize,1);
  assert.equal(r.report.extraOcr,1);
  assert.equal(r.report.downloadAttempts,192);
  assert.equal(r.report.analyzed,49);
  assert.equal(r.backlog.find(e=>e.item.id==='49').mediaLastAttemptAt,'');
});
test('fresh evidence from the queue is reused before it ages out, with the original capture time',async()=>{
  const entries=[item(1),item(2)];
  const saved=hours=>({...evidence,ocrText:'1+1 auf Kaffee in Wien',aiPending:true,
    analyzedAt:new Date(+now-hours*3600000).toISOString()});
  const cache=Object.fromEntries(entries.map(({item},i)=>[item.id,{...saved(i?23:1),contentKey:mediaContentKey(item)}]));
  let calls=0;
  const r=await run(entries,{
    cache,analyzeItem:async()=>assert.fail('no second OCR'),classifyOcr:async data=>{
      assert.equal(data.ocrText,cache['2'].ocrText);calls++;return {isDeal:false};
    },
  },{mediaMaxPostsPerRun:1,mediaVisionEnabled:false,mediaLlmMaxCallsPerRun:1});
  assert.deepEqual([calls,r.report.ocrReused,r.report.downloadAttempts],[1,1,0]);
  assert.equal(r.cache['2'].ocrAnalyzedAt,cache['2'].analyzedAt);
  assert.equal(r.cache['1'].aiPending,true);
  for (const bad of [{mediaRetryAt:now.toISOString()},{aiFailure:{}},{aiError:'held'},{retryableFailure:true},
    {warnings:{}},{ocrAnalyzedAt:new Date(+now-86400001).toISOString()}]){
    assert.equal(reusableOcrEvidence({...cache['1'],...bad},entries[0].item,now),false);
  }
});
test('an uncached retry cannot repeatedly crowd out an equivalent untried post',async()=>{
  const seen=item(1), unread=item(2);
  seen.mediaLastAttemptAt=new Date(+now-25*3600000).toISOString();
  const actual=[];
  await run([seen,unread],{analyzeItem:async post=>{actual.push(post.id);return evidence;}},{mediaMaxPostsPerRun:1});
  assert.deepEqual(actual,['2']);
});
