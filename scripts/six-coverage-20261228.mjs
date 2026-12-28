import { previousMediaAnalysis } from '../scraper/instagram-media-identity.js';
import { mediaReviewGap } from '../scraper/instagram-media-evidence.js';
import {createGraphCheckpoint} from '../scraper/instagram-media-checkpoint.js';
import {discoveryProcessingSummary} from './discovery-work.mjs';
import {archivedVersion,needsSettlement} from '../scraper/discovery-archive.js';
import {loadDiscoveryState,discoveryReceiptKey,discoveryContentHash as digest} from '../scraper/discovery-work-state.js';
import {archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {buildConfig,normalizeGraphMediaItem} from '../scraper/meta-instagram-deals.js';
import {assessMediaText,completeEditorialPhoto} from '../scraper/instagram-media-triage.js';
const source='meta-instagram',cut=Date.parse('2026-12-28T20:49:27Z'),now=new Date();
const token=r=>discoveryReceiptKey(r.key,r.version);
const runs=[{"generatedAt": "2026-12-26T11:27:29.069Z", "finishedAt": "2026-12-26T11:53:13.252Z", "runId": "51940781937"}, {"generatedAt": "2026-12-26T12:55:54.806Z", "finishedAt": "2026-12-26T13:41:35.298Z", "runId": "51950432414"}, {"generatedAt": "2026-12-26T14:02:04.692Z", "finishedAt": "2026-12-26T14:25:56.496Z", "runId": "51957814162"}, {"generatedAt": "2026-12-26T14:45:04.783Z", "finishedAt": "2026-12-26T15:26:45.750Z", "runId": "51962762648"}, {"generatedAt": "2026-12-26T15:58:11.790Z", "finishedAt": "2026-12-26T16:42:00.660Z", "runId": "51970942005"}, {"generatedAt": "2026-12-26T17:15:35.720Z", "finishedAt": "2026-12-26T18:01:04.894Z", "runId": "51980641107"}, {"generatedAt": "2026-12-26T18:27:25.433Z", "finishedAt": "2026-12-26T19:12:45.309Z", "runId": "51989510213"}, {"generatedAt": "2026-12-26T19:29:13.475Z", "finishedAt": "2026-12-26T20:14:33.537Z", "runId": "51996913738"}, {"generatedAt": "2026-12-27T01:11:06.292Z", "finishedAt": "2026-12-27T01:56:40.687Z", "runId": "52034908332"}, {"generatedAt": "2026-12-27T02:28:20.966Z", "finishedAt": "2026-12-27T03:13:49.360Z", "runId": "52044110552"}, {"generatedAt": "2026-12-27T03:47:23.643Z", "finishedAt": "2026-12-27T04:32:58.845Z", "runId": "52052286320"}, {"generatedAt": "2026-12-27T05:01:58.830Z", "finishedAt": "2026-12-27T05:47:39.317Z", "runId": "52059838337"}, {"generatedAt": "2026-12-27T06:07:37.497Z", "finishedAt": "2026-12-27T06:52:59.299Z", "runId": "52066557857"}, {"generatedAt": "2026-12-27T07:14:04.579Z", "finishedAt": "2026-12-27T07:59:56.543Z", "runId": "52073304413"}, {"generatedAt": "2026-12-27T08:28:16.387Z", "finishedAt": "2026-12-27T09:13:45.090Z", "runId": "52081145335"}, {"generatedAt": "2026-12-27T09:39:08.548Z", "finishedAt": "2026-12-27T10:24:53.533Z", "runId": "52089030478"}, {"generatedAt": "2026-12-27T12:37:08.073Z", "finishedAt": "2026-12-27T13:22:53.187Z", "runId": "52109207920"}, {"generatedAt": "2026-12-27T14:13:23.047Z", "finishedAt": "2026-12-27T14:57:03.596Z", "runId": "52120585091"}, {"generatedAt": "2026-12-27T15:49:09.851Z", "finishedAt": "2026-12-27T16:32:52.318Z", "runId": "52132480474"}, {"generatedAt": "2026-12-27T16:42:35.910Z", "finishedAt": "2026-12-27T17:26:28.573Z", "runId": "52139061331"}, {"generatedAt": "2026-12-27T17:40:15.208Z", "finishedAt": "2026-12-27T18:24:03.361Z", "runId": "52146202542"}, {"generatedAt": "2026-12-27T18:42:40.646Z", "finishedAt": "2026-12-27T19:26:24.686Z", "runId": "52153899503"}, {"generatedAt": "2026-12-27T19:42:10.070Z", "finishedAt": "2026-12-27T20:26:02.301Z", "runId": "52161062876"}, {"generatedAt": "2026-12-27T20:35:50.938Z", "finishedAt": "2026-12-27T20:56:13.436Z", "runId": "52167559572"}, {"generatedAt": "2026-12-27T21:06:59.811Z", "finishedAt": "2026-12-27T21:18:43.451Z", "runId": "52171148402"}, {"generatedAt": "2026-12-27T21:59:47.944Z", "finishedAt": "2026-12-27T22:07:31.899Z", "runId": "52177431800"}, {"generatedAt": "2026-12-27T22:18:41.237Z", "finishedAt": "2026-12-27T22:23:42.064Z", "runId": "52179780626"}, {"generatedAt": "2026-12-27T23:56:07.569Z", "finishedAt": "2026-12-28T00:40:00.741Z", "runId": "52190931434"}, {"generatedAt": "2026-12-28T03:00:28.886Z", "finishedAt": "2026-12-28T03:44:17.781Z", "runId": "52213241775"}, {"generatedAt": "2026-12-28T04:16:58.004Z", "finishedAt": "2026-12-28T05:01:13.026Z", "runId": "52222555012"}, {"generatedAt": "2026-12-28T05:33:37.276Z", "finishedAt": "2026-12-28T06:17:21.792Z", "runId": "52232185592"}, {"generatedAt": "2026-12-28T07:02:34.109Z", "finishedAt": "2026-12-28T07:48:05.685Z", "runId": "52243868180"}, {"generatedAt": "2026-12-28T08:20:06.159Z", "finishedAt": "2026-12-28T08:41:42.908Z", "runId": "52255046505"}, {"generatedAt": "2026-12-28T10:38:09.554Z", "finishedAt": "2026-12-28T10:53:47.271Z", "runId": "52276985092"}, {"generatedAt": "2026-12-28T11:34:20.586Z", "finishedAt": "2026-12-28T11:36:08.709Z", "runId": "52285895677"}, {"generatedAt": "2026-12-28T12:51:11.838Z", "finishedAt": "2026-12-28T12:53:57.943Z", "runId": "52298232689"}, {"generatedAt": "2026-12-28T14:03:37.244Z", "finishedAt": "2026-12-28T14:04:29.546Z", "runId": "52310358502"}, {"generatedAt": "2026-12-28T15:19:46.724Z", "finishedAt": "2026-12-28T16:03:51.001Z", "runId": "52324015190"}, {"generatedAt": "2026-12-28T18:07:53.859Z", "finishedAt": "2026-12-28T18:51:40.529Z", "runId": "52353923789"}, {"generatedAt": "2026-12-28T18:59:34.485Z", "finishedAt": "2026-12-28T19:00:59.623Z", "runId": "52363117225"}, {"generatedAt": "2026-12-28T20:10:30.236Z", "finishedAt": "2026-12-28T20:15:30.679Z", "runId": "52375425035"}, {"generatedAt": "2026-12-28T20:27:13.511Z", "finishedAt": "2026-12-28T20:29:03.025Z", "runId": "52378402500"}];
const parsed=t=>Date.parse(t);
const locate=t=>runs.find(r=>parsed(r.generatedAt)-120000<=parsed(t)&&parsed(t)<=parsed(r.finishedAt)+30000)?.runId||'else';
const count=(f,k)=>{f[k]=(f[k]||0)+1};
const env={META_INSTAGRAM_FOOD_SOURCES_ONLY:'1',META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',META_INSTAGRAM_MEDIA_MAX_ASSETS_PER_POST:'4',
META_INSTAGRAM_OUTPUT_ALL_VERIFIED:'1',META_INSTAGRAM_ALLOW_WATCHLIST_VIENNA:'0',META_INSTAGRAM_MAX_POST_AGE_HOURS:'72',
META_INSTAGRAM_MAX_POST_AGE_WITH_EXPIRY_DAYS:'7',META_INSTAGRAM_UNKNOWN_EXPIRY_TTL_HOURS:'72',META_INSTAGRAM_SEEN_TTL_DAYS:'7',META_INSTAGRAM_REQUIRE_SOURCE:'1'};
const safe=(r)=>['source-owner-mismatch','self-syndicated-deal','non-vienna-location','non-offer-content','non-original-repost','post-too-old','expired','no-concrete-offer','general-recommendation','missing-source-published-at','non-public-offer','missing-vienna-evidence','media-ai-required-for-ocr-offer','media-ai-required-for-combined-offer','missing-text','weak-food-offer','vorteilsclub','ambiguous-merchant','missing-instagram-permalink','conditional-game-prize'].includes(r.rejection)?r.rejection:r.deal?'potential':'other';
let phase=0;
function audit(){
 const old=loadDiscoveryState(source,{root:'frozen'}),s=loadDiscoveryState(source);
 const archive=archivedCollectorRows(source,old);
 const chosen=old.queue.filter(r=>r.reason==='model-receipt-pending'&&old.receiptPending.includes(token(r))
 &&!archive.has(r)&&!r.parked&&cut-parsed(r.firstSeenAt)>=86400000&&archivedVersion(source,r.key,r.version));
 if(chosen.length!==6)throw Error();
 const cfg=buildConfig(env,now);
 const report=discoveryProcessingSummary(source,s,now);
 phase++;
 const check=createGraphCheckpoint({previous:structuredClone(s),now,owner:'audit',config:cfg,save:()=>{throw Error()}});
 const next=check.resume({forMedia:true}).backlog;
 const output={at:now,original:chosen.length,live:0,matching:0,noRetry:0,returns:0,safeSingle:0,profiles:{},workers:{},status:{},timing:{},operational:report.counts.openOperational,old:report.counts.over24HoursOperational,invalid:report.counts.invalidRecords,modelReceipts:report.counts.pendingModelReceipts,ready:next.length};
 if(report.counts.invalidRecords||report.counts.orphanModelReceipts||report.counts.duplicateOpen)throw Error();
 phase++;
 for(const ref of chosen){
  const t=token(ref);
  const x=s.queue.find(r=>token(r)===t);
  if(!x)continue;
  output.live++;
  if(digest(x)===digest(ref))output.matching++;
  if(check.receiptOnly(x)&&check.skipMedia(x)&&check.unconfirmed(x))output.noRetry++;
  if(next.some(n=>n.item.id===x.item.id))output.returns++;
  const e=x.evidence||{},m=x.item;
  const cap=normalizeGraphMediaItem(m,x.context,cfg,now);
  const both=normalizeGraphMediaItem({...m,_mediaEvidence:e},x.context,cfg,now);
  if(completeEditorialPhoto(m,e))output.safeSingle++;
  const tag=assessMediaText(x,e,now);
  const extra={children:!!m.children?.data?.length,partial:!!(e.partialOriginal||e.truncatedText||e.reviewGap),mediaUrl:!!m.media_url,ocr:!!e.ocrText,caption:!!m.caption,panels:!!e.panels,segments:!!e.segments,needsReceipt:!!e.aiFailure?.needsReceipt,ai:!!e.ai,active:!!s.receipts?.[t],candidate:!!(x.deal||x.retainedCandidate||x.revisedCandidate),ownerProof:!!e.awaitingVerification};
  count(output.status,[safe(cap),safe(both),['uncertain','notice','editorial','other-topic','possible-offer','offer-hint','media-needed','unknown'].includes(tag)?tag:'other'].join('/'));
  output.gaps??={};
  const items=m.media_type==='CAROUSEL_ALBUM'?(m.children?.data||[]):[m];
  const gaps={hasVideos:items.some(it=>it.media_type==='VIDEO'),allLinks:items.length>0&&items.every(it=>it.media_url),
    completeSet:!!e.panels?.parts&&e.panels.parts.length===items.length,
    allReviewed:e.panels?.reviewed&&items.length>0&&items.every((it,i)=>e.panels.reviewed.includes(i)),
    originalComplete:!!e.segments?.[0]?.complete,ocrIncomplete:!!e.partialOriginal,storedUsage:!!e.ai?.usage,
    errorTimeout:!!e.aiFailure?.needsReceipt&&e.aiFailure?.code==='unclassified',
    unreconciled:!!e.aiFailure?.needsReceipt,previewOnly:!m.media_url};
  count(output.gaps,[safe(both),...Object.keys(gaps).filter(k=>gaps[k])].join('/'));
  count(output.profiles,[['VIDEO','CAROUSEL_ALBUM','IMAGE'].includes(m.media_type)?m.media_type:'other',...Object.keys(extra).filter(k=>extra[k])].join('/'));
  count(output.workers,[locate(x.mediaLastAttemptAt),locate(e.analyzedAt),locate(e.ocrAnalyzedAt),e.aiFailure?.needsReceipt?'transmission':'awaiting'].join('/'));
  for(const time of [x.mediaLastAttemptAt,e.analyzedAt,e.ocrAnalyzedAt])if(parsed(time)>Date.parse('2026-12-25')&&parsed(time)<cut)count(output.timing,new Date(time).toISOString().slice(5,16));
 }

 const history=[["job52345947203", "3742f45e3fe374a00610da7615ac809bca7e4d5a"], ["job52337896979", "a205895551f88cfccf283a2bc53826d3adb66cf3"], ["job52127439375", "cd368bb5b7e21549b37e383461d5237b11386893"], ["job52104792179", "e59a330998d4984cbaace9c6826fab1111adeed7"], ["job52096881819", "aa093766a5ee701be444a31e826249fcdbe9de8e"], ["job51950432414", "f71b437bad6936e730b572b382911939a02dc812"]];
 output.runs={}; const entries=new Set(chosen.map(token)),flights=new Set();
 const nextDay=new Date('2026-12-29T05:00:00+01:00');
 const sim=createGraphCheckpoint({previous:structuredClone(s),now:nextDay,owner:'simulation',config:buildConfig(env,nextDay),save:()=>{throw Error()}});
 const candidates=sim.resume({forMedia:true}).backlog;
 output.tomorrow={held:0,backlog:0,resend:0};
 for(const ref of chosen) {
  const x=s.queue.find(r=>token(r)===token(ref)); if(!x)continue;
  if(sim.receiptOnly(x)&&sim.skipMedia(x)&&sim.unconfirmed(x))output.tomorrow.held++;
  if(candidates.some(n=>n.item.id===x.item.id))output.tomorrow.backlog++;
  if(sim.beforeModel(x,x.evidence)!==false)output.tomorrow.resend++;
 }
 function compare(dir){
  const before=loadDiscoveryState(source,{root:dir});
  const f=before.inFlight&&token(before.inFlight);
  const scope=before.queue.filter(r=>entries.has(token(r)));
  const index=new Set(before.receiptPending||[]);
  const result={bound:false,proof:0,pending:0,errored:0,cached:{}};
  for(const x of scope){
   const t=token(x);
   if(index.has(t))result.pending++;
   if(x.evidence?.aiFailure?.needsReceipt)result.errored++;
   const orig=chosen.find(y=>token(y)===t);
   if(x.evidence?.ai||x.evidence?.localDecision||x.evidence?.awaitingVerification?.ai||before.receipts?.[t])result.proof++;
   for(const [k,v]of Object.entries({evidence:x.evidence,awaiting:x.evidence?.awaitingVerification,cache:before.mediaCache?.[x.item.id]})){
     if(!v||!(v.ai||v.localDecision||before.receipts?.[t]))continue;
     const gap=mediaReviewGap(x.item,v,cfg);
     const equal=orig.evidence;
     const flags={positive:!!v.ai?.isDeal,negative:v.ai?.isDeal===false,local:!!v.localDecision,receipt:!!before.receipts?.[t],sameText:v.ocrText===equal.ocrText,
      sameInput:!!v.mediaIdentity?.digest&&v.mediaIdentity.digest===equal.mediaIdentity?.digest,
      reusable:!!previousMediaAnalysis(v.mediaIdentity?.digest,v,cfg,now)?.reusedAi,after:parsed(v.analyzedAt)>=parsed(equal.analyzedAt),
      prior:parsed(v.analyzedAt)<parsed(equal.analyzedAt),metered:!!v.ai?.usage?.total_tokens};
     count(result.cached,[k,gap||'complete',...Object.keys(flags).filter(t=>flags[t])].join('/'));
   }
   if(t===f&&x.reason==='model-submitted'&&x.evidence?.aiPending&&x.evidence?.analyzedAt===orig.evidence?.analyzedAt&&x.evidence?.ocrText===orig.evidence?.ocrText){
    result.bound=true;
    flights.add(t);
   }
  }
  return result;
 }
 for(const [dir,sha] of history){
   output.runs[dir]=compare(dir);
   global.gc?.();
 }
 output.distinct=flights.size;
 return output;
}
try{console.log('AUDIT',JSON.stringify(audit()));}catch{console.error('Aggregate check failed',phase); process.exitCode=1;}
