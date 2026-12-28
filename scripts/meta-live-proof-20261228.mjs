import {createGraphCheckpoint,originalAdItem,historicalGraphRecord} from '../scraper/instagram-media-checkpoint.js';
import {discoveryProcessingSummary} from './discovery-work.mjs';
import {archivedVersion,needsSettlement} from '../scraper/discovery-archive.js';
import {loadDiscoveryState,discoveryReceiptKey,discoveryContentHash as digest} from '../scraper/discovery-work-state.js';
import {archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {buildConfig,normalizeGraphMediaItem,normalizeAdLibraryItem,runMetaInstagramCollector} from '../scraper/meta-instagram-deals.js';
import {assessMediaText} from '../scraper/instagram-media-triage.js';
const source='meta-instagram',cut=new Date('2026-12-28T21:20:13.961Z'),now=new Date();
const token=r=>discoveryReceiptKey(r.key,r.version);
const env={META_INSTAGRAM_FOOD_SOURCES_ONLY:'1',META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',META_INSTAGRAM_MAX_COVERAGE:'1',META_INSTAGRAM_DAILY_COVERAGE:'1',
 META_INSTAGRAM_MEDIA_MAX_ASSETS_PER_POST:'4',META_INSTAGRAM_OUTPUT_ALL_VERIFIED:'1',META_INSTAGRAM_ALLOW_WATCHLIST_VIENNA:'0',META_INSTAGRAM_MAX_POST_AGE_HOURS:'72',
 META_INSTAGRAM_MAX_POST_AGE_WITH_EXPIRY_DAYS:'7',META_INSTAGRAM_UNKNOWN_EXPIRY_TTL_HOURS:'72',META_INSTAGRAM_SEEN_TTL_DAYS:'7',META_INSTAGRAM_REQUIRE_SOURCE:'1',
 META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1',META_INSTAGRAM_REEL_PREFILTER:'1',META_INSTAGRAM_MEDIA_MAX_POSTS_PER_RUN:'0',
 META_INSTAGRAM_MEDIA_OCR_ENABLED:'1',META_INSTAGRAM_MEDIA_LLM_ENABLED:'1',META_INSTAGRAM_MEDIA_VISION_ENABLED:'1',META_INSTAGRAM_BACKLOG_ONLY:'1',META_INSTAGRAM_DEFER_REVIEW:'0'};
const known=new Set(('missing-ad-snapshot-url ad-inactive ad-too-old ad-not-started ad-received ad-evidence-pending unsupported-ad-platform missing-ad-delivery-date non-food-ad no-consumer-food-benefit non-vienna-location alcohol-offer business-lead-generation excluded-promotion-type employment-only-food-benefit paid-upsell-without-saving non-offer-content missing-vienna-evidence missing-vienna-redemption-evidence candidate-handoff-pending model-receipt-pending pending received media-or-evidence-missing media-retry model-error partial-original uncertain-model weak-food-offer conditional-game-prize non-original-repost offer-expired no-concrete-offer general-recommendation missing-text missing-original carousel-next video-next carousel-visual-coverage truncated-text post-too-old expired age-window-unreviewed media-ai-required-for-ocr-offer media-ai-required-for-combined-offer historical-current-proof-required metadata-missing self-syndicated-deal source-owner-mismatch non-public-offer vorteilsclub vienna-vorteilsclub missing-instagram-permalink').split(' '));
const reason=x=>known.has(x)?x:'other';
const count=(f,k)=>{f[k]=(f[k]||0)+1};
const asset=m=>!!(m?.media_url||m?.thumbnail_url||m?.children?.data?.some(x=>x.media_url||x.thumbnail_url));
function active(s){
 const retired=new Set('age-window-unreviewed version-changed superseded-version review-window-ended historical-current-proof-required metadata-missing'.split(' '));
 const arch=archivedCollectorRows(source,s);
 const rows=s.queue.filter(r=>!retired.has(r.reason)&&!r.parked&&!arch.has(r));
 const summary=discoveryProcessingSummary(source,s,now);
 if(rows.length!==summary.counts.openOperational||summary.counts.invalidRecords||summary.counts.duplicateOpen){
  console.log('INCONSISTENCY',phase,JSON.stringify({rows:rows.length,operational:summary.counts.openOperational,dupe:summary.counts.duplicateOpen,invalid:summary.counts.invalidRecords,orphan:summary.counts.orphanModelReceipts,balanced:summary.balanceStatus,queue:s.queue.length,delivery:s.outbox.length,stats:Object.fromEntries(Object.entries(s.counts||{}).filter(([k,v])=>Number.isSafeInteger(v)&&['opening','received','added','pending','awaitingDelivery','closed','merged','repeated'].includes(k)))}));
  throw Error('mismatch');
 }
 return rows;
}
let phase='input',calls=0;
function deny(){calls++;throw Error('offline');}
globalThis.fetch=deny;
import {metaWorkSummary,prioritySources} from '../scraper/instagram-work-routing.js';
import fs from 'node:fs';
import {mergeDiscoveryPublication} from './discovery-work-publish.mjs';
function checkReceipt(){
 const base=loadDiscoveryState(source,{root:'scanBefore'}), central=loadDiscoveryState(source,{root:'centralBefore'}), observed=loadDiscoveryState(source,{root:'workerBefore'});
 const changed=base.outbox.filter(r=>!base.receipts?.[token(r)]?.slackTs && central.receipts?.[token(r)]?.slackTs && !central.outbox.some(n=>token(n)===token(r)));
 const result={before:base.outbox.length,central:central.outbox.length,worker:observed.outbox.length,workerCounter:observed.counts.awaitingDelivery,changed:changed.length};
 if(changed.length!==1)return result;
 const t=token(changed[0]),ack=central.receipts[t];
 result.earlier=Date.parse(ack.at)<Date.parse(observed.updatedAt);
 result.sameReceipt=digest(ack)===digest(observed.receipts[t]);
 if(!result.sameReceipt||!result.earlier||observed.outbox.some(x=>token(x)===t))return result;
 // Offline replay of the exact delivery, with the older confirmed draft
 // back in the producer's input. No state is ever stored.
 const local={...observed,outbox:[...observed.outbox,changed[0]],receipts:{...observed.receipts}};
 delete local.receipts[t];
 const replay=mergeDiscoveryPublication(base,central,local);
 const after=discoveryProcessingSummary(source,replay,now);
 result.invalidBefore=discoveryProcessingSummary(source,observed,now).counts.invalidRecords;
 result.invalidAfter=after.counts.invalidRecords;
 result.balanced=after.balanceStatus;
 result.counterAfter=replay.counts.awaitingDelivery;
 result.closed=replay.counts.closed;
 result.sameOpen=replay.queue.length===observed.queue.length&&replay.queue.every((r,i)=>r===observed.queue[i]);
 result.sameOutbox=replay.outbox.length===observed.outbox.length&&replay.outbox.every((r,i)=>r===observed.outbox[i]);
 result.sameReceipts=digest(replay.receipts)===digest(observed.receipts);
 return result;
}
async function audit(){
 const old=loadDiscoveryState(source,{root:'frozen'}),s=loadDiscoveryState(source);
 phase='frozen';const chosen=active(old);phase='current';const current=active(s);
 if(chosen.length!==104)throw Error();
 const cfg=buildConfig(env,now);
 const report=discoveryProcessingSummary(source,s,now);
 const before=new Set(chosen.map(token)),live=new Map(current.map(r=>[token(r),r]));
 const currentQueue=new Map(s.queue.map(r=>[token(r),r]));
 const boxes=new Map(s.outbox.map(r=>[token(r),r]));
 const all=[...s.queue,...s.outbox,...Object.values(s.decisions)];
 console.log('BASIC',JSON.stringify({original:chosen.length,live:current.length,same:current.filter(x=>before.has(token(x))).length,summary:report.metaWork}));const after=chosen.filter(x=>live.has(token(x))).map(x=>live.get(token(x)));
 phase='checkpoint';const oldCP=createGraphCheckpoint({previous:structuredClone(old),now,owner:'audit',config:cfg,save:()=>{throw Error()}});
 const cp=createGraphCheckpoint({previous:structuredClone(s),now,owner:'audit',config:cfg,save:()=>{throw Error()}});
 const pending=new Set(s.receiptPending||[]);
 if(s.inFlight)pending.add(token(s.inFlight));
 phase='routing';const originalSummary=metaWorkSummary(chosen,now,row=>(old.receiptPending||[]).includes(token(row)));
 const held=row=>pending.has(token(row));
 phase='public';const graph=JSON.parse(fs.readFileSync('docs/meta-instagram-report.json','utf8')),gr=graph.sources.instagramGraph;
 const worker=JSON.parse(fs.readFileSync('source-state/instagram-media-report.json','utf8'));
 let pr={tags:new Set(),accounts:new Set()};phase='priority';
 try{const resumed=oldCP.resume({forMedia:true});pr=prioritySources(resumed.backlog,resumed.cache,now,oldCP);}catch(e){safeTrace(e)}
 const keys=new Set((Array.isArray(gr.coverage)?gr.coverage:[]).filter(r=>r.pages>0&&!r.cacheHit).map(r=>r.source));
 phase='stats';const out={at:now,original:chosen.length,live:current.length,originalSummary,existing:after.length,
  fresh:current.filter(x=>!before.has(token(x))).length,summary:report.metaWork,unchangedSubset:metaWorkSummary(after,now,held),
  counts:{invalid:report.counts.invalidRecords,dupes:report.counts.duplicateOpen,overDay:report.counts.over24HoursOperational,balance:report.balanceStatus},
  statuses:{},signals:{},alternate:{},catchUp:{tags:pr.tags.size,accounts:pr.accounts.size,tagFresh:[...pr.tags].filter(t=>keys.has('#'+t)).length,accountFresh:[...pr.accounts].filter(t=>keys.has('@'+t)).length},
  six:{pending:0,protected:0,repeat:0,same:0},noMediaSkipped:0,video:{},ads:{},
  scan:{id:graph.runProvenance?.runId,at:graph.generatedAt,finished:graph.finishedAt,organic:gr.fetched,ads:graph.sources.adLibrary.fetched,
  savedAwaitingMedia:gr.savedAwaitingMedia||0,hashtagPages:gr.hashtagFieldPages,tags:graph.selectedHashtags?.length,profiles:graph.selectedAccounts?.length,
  rechecks:graph.discoveryWork?.reconciliation?.recheckedAds,exclusions:graph.discoveryWork?.reconciliation?.adExclusions,new:graph.newDeals,delegated:graph.mediaReviewDelegated},
  worker:{id:worker.runId,at:worker.generatedAt,finished:worker.finishedAt,backlog:worker.backlogPending,unconfirmed:worker.unconfirmedRequests,analyzed:worker.analyzed,ocr:worker.withOcrText,model:worker.modelCalls,status:worker.status,paused:worker.providerPaused}};
 phase='group';for(const row of current){
   const key=metaWorkSummary([row],now,held);
   const name=Object.entries(key.groups).find(a=>a[1]===1)[0];
   count(out.byType??={},[before.has(token(row))?'original':'new',row.kind==='ad'?'ad':'post',name,reason(row.reason)].join('/'));
 }
 phase='cohort';for(const x of chosen){
   const t=token(x),ad=x.kind==='ad',r=live.get(t),q=currentQueue.get(t),e=q?.evidence;
   const group=ad?'ad':x.reason==='weak-food-offer'?'video':x.reason==='model-receipt-pending'?'held':'hashtag';
   const status=r?'operational':q?'otherOpen':s.decisions[t]?.status==='excluded'?'excluded':boxes.has(t)?'outbox':s.decisions[t]?.status==='handed-off'?'delivered':s.receipts?.[t]?'receipted':'unknown';
   const bucket=group+'/'+status+'/'+(q?reason(q.reason):'closed');
   count(out.statuses,bucket);
   const potential=!ad&&['possible-offer','offer-hint'].includes(assessMediaText(x,x.evidence,now));
   if(potential) count(out.signals,bucket);
   if(ad){
     const result=normalizeAdLibraryItem(originalAdItem(x),cfg,now);
     count(out.ads,result.deal?'potential':reason(result.rejection));
   }else{
    if(r && cp.waitingForSource(r))out.noMediaSkipped++;
    if(group==='video')out.video={reason:r&&reason(r.reason),preview:!!q?.item?.thumbnail_url,original:!!q?.item?.media_url,evidence:!!e,ocr:!!e?.ocrText,attempted:!!q?.mediaLastAttemptAt,hasRetry:!!q?.mediaRetry,hasModel:!!e?.ai,hasErrors:!!e?.errors?.length,needsOriginal:e?.reviewGap==='missing-original',waiting:!!r};
    if(group==='held' && r){
      if(held(r))out.six.pending++;
      if(cp.receiptOnly(r)&&cp.skipMedia(r)&&cp.unconfirmed(r)){
        out.six.protected++;
        if(cp.beforeModel(r,r.evidence)!==false)out.six.repeat++;
      }
      if(digest(r)===digest(x))out.six.same++;
    }
   }
   if(all.some(a=>a.key===x.key&&a.version!==x.version&&Date.parse(a.firstSeenAt)>+cut))
     count(out.alternate,group);
 }
 phase='verify';if(out.counts.invalid||out.counts.dupes||out.six.repeat||out.summary.total!==out.live){out.requiresCheck=true;return out;}
 phase='ack';try{out.receiptReplay=checkReceipt();}catch(e){safeTrace(e);out.receiptReplay={error:true};}
 phase='worker';
 out.sim=[];
 for(const test of [now, new Date('2026-12-29T05:00:00+01:00')]){
  let sandbox;
  const w={...env,INSTAGRAM_MEDIA_WORKER:'1',META_INSTAGRAM_REPLAY_STORED:'1',META_INSTAGRAM_BACKLOG_ONLY:'0',OPENAI_API_KEY:'offline-dummy',META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_DAY:'48',META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_RUN:'0',META_INSTAGRAM_MEDIA_LLM_PACING_HOURS:'2',META_INSTAGRAM_MEDIA_LLM_CONCURRENCY:'1',META_INSTAGRAM_MEDIA_MAX_VIDEO_FRAMES:'4',META_AD_LIBRARY_RUNTIME_MINUTES:'50',META_INSTAGRAM_MEDIA_PER_ACCOUNT:'25',META_INSTAGRAM_MEDIA_OCR_CONCURRENCY:'2',META_INSTAGRAM_MEDIA_OCR_WORKERS:'4',META_INSTAGRAM_MEDIA_VISION_MAX_IMAGES_PER_POST:'2',META_INSTAGRAM_MEDIA_VISION_DETAIL:'low'};
  const temp=structuredClone(s);
  const cfgWorker=buildConfig(w,test);
  const summary={at:test};
  let times=0;
  try{
   const result=await runMetaInstagramCollector({env:w,config:cfgWorker,now:test,write:false,discoveryStore:{load:()=>temp,save:r=>{sandbox=r}},fetchImpl:deny,openAiFetchImpl:deny,mediaFetchImpl:deny,mediaTools:{tesseract:false},analyzeMediaItem:(...args)=>{times++;return deny()},execFileImpl:deny,classifyOcr:deny});
   const rows=active(sandbox);
   const report=result.report?.sources?.instagramGraph?.mediaEvidence||{};
   Object.assign(summary,{failed:!!result.shouldFail,heldBack:result.report?.sources?.instagramGraph?.savedAwaitingMedia||0,active:rows.length,overlap:rows.filter(r=>before.has(token(r))).length,analyses:times,
     unresolved:rows.filter(r=>r.reason==='model-receipt-pending').length,held:report.unconfirmedRequests,
     backlog:report.backlogPending,skippedResolved:report.skippedResolved,analyzed:report.analyzed,filtered:report.reelFiltered,calls});
  }catch(e){summary.problem=true;summary.calls=calls;summary.callsToAnalyze=times;summary.stack=String(e.stack).split('\n').slice(1,5).map(line=>line.match(/\/(?:scripts|scraper)\/[a-zA-Z0-9._-]+:\d+:\d+/)?.[0]||'other');}
  out.sim.push(summary);
 }
 return out;
}
function safeTrace(e){console.log('AT',phase,String(e.stack).split('\n').slice(1,6).map(line=>line.match(/\/(?:scripts|scraper)\/[a-zA-Z0-9._-]+:\d+:\d+/)?.[0]||'other').join(','))};
try{console.log('AUDIT',JSON.stringify(await audit()));}catch(e){safeTrace(e); console.error('Aggregate check failed',phase); process.exitCode=1;}
