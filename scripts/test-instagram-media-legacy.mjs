import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {loadDiscoveryState,saveDiscoveryState,discoveryContentHash} from '../scraper/discovery-work-state.js';
import {mediaContentKey} from '../scraper/instagram-media-evidence.js';
import {createGraphCheckpoint} from '../scraper/instagram-media-checkpoint.js';
import {checkInstagramHistoryDates,localInstagramHistory,fetchInstagramHistory,
  instagramHistoryRecords,recoverInstagramHistory} from '../scraper/instagram-media-legacy.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const plan=JSON.parse(readFileSync(join(root,'scraper/instagram-media-legacy.json'),'utf8'));
const digest=value=>createHash('sha256').update(value).digest('hex');
const now=new Date(plan.asOf);
const memory=(initial=null)=>{
  let state=initial;
  return {save:value=>{state=structuredClone(value);},load:()=>structuredClone(state)};
};
const local=localInstagramHistory(root);
const force=event=>{assert.equal(event.force,true);return {published:true};};
const pinned={skip:local?false:'Shallow checkout. The immutable snapshot stays offline during tests.'};

test('fixed 394 hashes have non-overlapping categories and no public source fields',()=>{
  const all=Object.values(plan.groups).flat();
  assert.deepEqual(Object.values(plan.groups).map(v=>v.length),[18,2,80,285,2,7]);
  assert.equal(new Set(all.map(([id])=>id)).size,394);
  assert.ok(all.every(([id,start,attempt])=>/^[a-f0-9]{64}$/.test(id) && Date.parse(start)<=+now && (!attempt || Date.parse(attempt)<=+now)));
  assert.doesNotMatch(JSON.stringify(plan),/https?:|media_url|caption|ocrText/);
});

test('rejects invented publication, original queue and last attempted clocks',()=>{
  const input={item:{timestamp:'2026-12-11T04:22:13Z'},mediaQueuedAt:'2026-12-11T04:25:00Z'};
  const valid=()=>checkInstagramHistoryDates(input,input.mediaQueuedAt,null,now);
  valid();
  assert.throws(()=>checkInstagramHistoryDates(input,now.toISOString(),null,now));
  assert.throws(()=>checkInstagramHistoryDates(input,input.mediaQueuedAt,'2026-12-19T00:00:00Z',now));
  input.item.timestamp=now.toISOString();assert.throws(valid);
  input.item.timestamp='';assert.throws(valid);
});

test('a single unauthenticated immutable read rejects redirect, oversize, wrong bytes and provider errors',async()=>{
  for(const sample of [new Response(null,{status:302}),new Response('no',{status:429}),new Response('x',{headers:{'content-length':String(8*1024*1024+1)}}),
    new Response(Buffer.alloc(plan.sourceBytes)),new Response(Buffer.alloc(plan.sourceBytes+1))]) {
    const attempts=[];
    await assert.rejects(fetchInstagramHistory(async(url,init)=>{attempts.push({url,init});return sample;}));
    assert.equal(attempts.length,1);
    const {url,init}=attempts[0];
    assert.equal(url,'https://raw.githubusercontent.com/ataalla24-ux/deal-finder/'+plan.source+'/'+plan.sourcePath);
    assert.equal(init.redirect,'error');assert.equal(init.credentials,'omit');assert.equal(init.headers,undefined);
    assert.equal(init.method,'GET');assert.ok(init.signal instanceof AbortSignal);
  }
  const store=memory();
  await assert.rejects(recoverInstagramHistory({store,now,current:{},read:()=>Buffer.alloc(plan.sourceBytes),publish:assert.fail}));
  assert.equal(store.load(),null);
});

test('an interrupted encrypted registration is confirmed before marking applied, no second read or duplicate',async()=>{
  const queue=Array.from({length:394},(_,n)=>({key:digest('id'+n),version:digest('revision'+n),historicalMedia:{source:plan.source}}));
  const historyRegistration={rowsHash:discoveryContentHash(queue),added:394,existing:0,additional:0,planHash:digest(JSON.stringify(plan))};
  const store=memory({queue,version:1,source:'meta-instagram',outbox:[],decisions:{},receipts:{},historyRegistration});
  const run=publish=>recoverInstagramHistory({store,now,current:{},read:assert.fail,publish});
  await assert.rejects(run(()=>({published:false,reason:'checkpoint-interval'})));
  assert.ok(store.load().historyRegistration);assert.equal(store.load().dec17MediaRecovery,undefined);
  const tampered=store.load();tampered.queue[0].version='altered';store.save(tampered);
  await assert.rejects(run(force),/invalid-instagram-history-proof/);
  tampered.queue=queue;store.save(tampered);
  const phases=[];
  const confirmed=await run(event=>{phases.push(event.phase);return force(event);});
  assert.deepEqual(phases,['history-register','history-confirm']);
  assert.equal(confirmed.dec17MediaRecovery.added,394);assert.equal(confirmed.historyRegistration,undefined);
  assert.deepEqual(await run(assert.fail),confirmed);
});

test('exact original cohort repairs only 394 missing or partial cases, with unchanged public dates and no outbox',pinned,async()=>{
  const dir=mkdtempSync(join(tmpdir(),'ig-legacy-'));
  try {
    const settings={root:dir,key:'10'.repeat(32)};
    const store={load:()=>loadDiscoveryState('meta-instagram',settings),save:value=>saveDiscoveryState('meta-instagram',value,settings)};
    const source=JSON.parse(local);
    const expected=new Map(source.mediaBacklog.map(v=>[v.item.id,v]));
    const recovered=await recoverInstagramHistory({store,now,current:{},read:()=>local,publish:force});
    assert.equal(recovered.queue.length,394);assert.equal(recovered.dec17MediaRecovery.added,394);
    assert.equal(recovered.queue.filter(v=>v.reason==='age-window-unreviewed').length,19);
    assert.equal(recovered.queue.filter(v=>v.reason==='historical-current-proof-required').length,2);
    assert.equal(Object.keys(recovered.decisions).length,0);assert.equal(recovered.outbox.length,0);
    for(const row of recovered.queue) {
      const first=expected.get(row.item.id);
      assert.deepEqual(row.item,first.item);assert.deepEqual(row.context,first.context);
      assert.equal(row.firstSeenAt,first.mediaQueuedAt);assert.equal(row.lastSeenAt,plan.sourceAt);
      assert.equal(row.evidence?.ai,undefined);
    }
    const checkpoint=createGraphCheckpoint({previous:recovered,now,save:store.save});
    const {backlog}=checkpoint.resume();assert.equal(backlog.length,373);
    assert.ok(!recovered.queue.some(r=>r.historicalMedia.category==='changed-original'&&backlog.some(b=>b.item.id===r.item.id)));
    assert.ok(backlog.every(row=>checkpoint.historical(row)));
    checkpoint.intake(backlog);
    assert.ok(store.load().queue.every(row=>row.lastSeenAt===plan.sourceAt));
    await recoverInstagramHistory({store,now,current:{},read:assert.fail,publish:assert.fail});
    assert.equal(store.load().queue.length,394);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('preserves newer decisions, pending work, successful approvals and failed model receipts',pinned,async()=>{
  const cases=instagramHistoryRecords(local,now);
  const [a,b,d,e]=cases.filter(r=>r.historicalMedia.category==='partial-negative');
  const c=cases.find(r=>r.item.media_type==='IMAGE');
  const later=new Date(+now+1000);
  const current={acceptedSeenIds:{['meta-ig-'+a.item.id]:later.toISOString()},mediaBacklog:[b],mediaEvidence:{
    [c.item.id]:{analyzedAt:later.toISOString(),ai:{isDeal:false,confidence:.95},assetCount:1,availableAssetCount:1,imageCount:1,visionImageCount:1},
    [d.item.id]:{analyzedAt:later.toISOString(),ai:{isDeal:false},assetCount:1,availableAssetCount:8}}};
  const initial={version:1,source:'meta-instagram',queue:[{...e,historicalMedia:undefined,reason:'model-receipt-pending'}],
    outbox:[],decisions:{},receipts:{},inFlight:{key:e.key,version:e.version}};
  const store=memory(initial);
  const recovered=await recoverInstagramHistory({store,now:later,current,read:()=>local,publish:force});
  assert.equal(recovered.dec17MediaRecovery.added,390);assert.equal(recovered.dec17MediaRecovery.existing,4);
  assert.deepEqual(recovered.inFlight,initial.inFlight);
  assert.deepEqual(recovered.queue[0],initial.queue[0]);
  const reopened=recovered.queue.find(row=>d.key===row.key);
  assert.equal(reopened.evidence.ai,undefined);assert.equal(reopened.evidence.aiPending,true);
  assert.ok(reopened.evidence.reviewGap);
  assert.ok(!recovered.queue.some(r=>[a.key,b.key,c.key].includes(r.key)));
});

test('only an absent commit in a shallow checkout permits fallback with the same file on disk',()=>{
  const dir=mkdtempSync(join(tmpdir(),'ig-legacy-shallow-'));
  try {
    execFileSync('git',['init','-q',dir]);
    mkdirSync(join(dir,'docs'));writeFileSync(join(dir,plan.sourcePath),'{}');
    assert.throws(()=>localInstagramHistory(dir));
    writeFileSync(join(dir,'.git/shallow'),'1'.repeat(40)+'\n');
    assert.equal(localInstagramHistory(dir),null);
    const objectDir=join(dir,'.git/objects',plan.source.slice(0,2));
    mkdirSync(objectDir,{recursive:true});
    writeFileSync(join(objectDir,plan.source.slice(2)),'corrupt-commit');
    assert.throws(()=>localInstagramHistory(dir));
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('an older parallel scan cannot settle a partial video, changed caption or local-only rejection',pinned,async()=>{
  const planned=instagramHistoryRecords(local,now);
  const known=new Set(planned.map(row=>row.item.id));
  const others=JSON.parse(local).mediaBacklog.filter(row=>!known.has(row.item.id));
  const [a,b,c,d,e,f]=others.filter(r=>r.item.media_type==='VIDEO'&&r.item.media_url);
  const figure=planned.find(row=>row.historicalMedia.category==='coverage-negative'&&row.item.media_type==='VIDEO');
  const at=new Date(+now+3000),later=at.toISOString();
  const partial=row=>({analyzedAt:later,contentKey:mediaContentKey(row.item),assetCount:2,
    availableAssetCount:2,visionImageCount:2,videoFrameCount:4,ai:{isDeal:false,confidence:.95}});
  const current={updatedAt:later,mediaEvidence:{
    [a.item.id]:partial(a),
    [b.item.id]:{...partial(b),contentKey:digest('new-caption')},
    [c.item.id]:{...partial(c),ai:{isDeal:true,confidence:.99,exclusion:'none',offerText:'test'}},
    [e.item.id]:partial(e),[f.item.id]:partial(f),
    [figure.item.id]:partial(figure),
  }};
  const report={generatedAt:later,sources:{instagramGraph:{mediaEvidence:{audit:{localReviewIds:[digest(d.item.id)]}}}}};
  const store=memory();
  const result=await recoverInstagramHistory({store,current,now:at,read:()=>local,publish:force,
    options:{report,protectedDeals:[{id:'meta-ig-'+e.item.id}],blockedUrls:[f.item.permalink]}});
  const lookup=(r)=>result.queue.find(v=>v.item.id===r.item.id);
  assert.equal(result.dec17MediaRecovery.additional,5);
  assert.equal(result.queue.length,397);
  assert.ok(lookup(a));assert.ok(lookup(figure));
  assert.equal(lookup(b).reason,'historical-current-proof-required');
  assert.equal(lookup(d).reason,'historical-current-proof-required');
  assert.ok(!lookup(c)&&!lookup(e)&&!lookup(f));
  const withoutReport=instagramHistoryRecords(local,at,current,{}, {report:{...report,generatedAt:plan.asOf}});
  assert.equal(withoutReport.some(r=>r.item.id===d.item.id),false);
});

test('old four-frame negatives stay open even when a provider pause prevents fresh media',async()=>{
  const {enrichInstagramGraphMedia}=await import('../scraper/instagram-media-evidence.js');
  const {buildConfig}=await import('../scraper/meta-instagram-deals.js');
  const cfg=buildConfig({META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1',
    META_INSTAGRAM_MEDIA_OCR_ENABLED:'1',META_INSTAGRAM_MEDIA_LLM_ENABLED:'1'},now);
  const original={item:{id:'4711',caption:'Unser Café',timestamp:new Date(+now-3600000).toISOString(),
    media_type:'VIDEO',media_url:'https://cdninstagram.com/media/test.mp4',permalink:'https://www.instagram.com/reel/abc/'}};
  const prior={analyzedAt:now.toISOString(),assetCount:1,availableAssetCount:1,videoFrameCount:4,
    visionImageCount:2,ai:{isDeal:false,confidence:.95,exclusion:'generic-content'}};
  const result=await enrichInstagramGraphMedia([],cfg,now,{prioritizeOffers:true,localOnly:true,
    backlog:[original],cache:{4711:prior},analyzeItem:assert.fail,mediaFetchImpl:assert.fail,openAiFetchImpl:assert.fail});
  assert.equal(result.report.aiCalls,0);assert.equal(result.backlog.length,1);
  assert.equal(result.cache['4711'].reviewGap,'video-or-audio-unsampled');
  const store=memory();
  const cp=createGraphCheckpoint({now,save:store.save});
  cp.intake([original]);
  original.item._mediaEvidence=prior;
  cp.resolve({report:{audit:{}},cache:{},backlog:[]},[{entry:original,outcome:{deal:null,rejection:'no-concrete-offer'}}],new Map());
  assert.equal(store.load().queue[0].reason,'video-or-audio-unsampled');
  assert.equal(Object.keys(store.load().decisions).length,0);
});
