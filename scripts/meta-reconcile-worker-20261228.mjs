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
 if(rows.length!==summary.counts.openOperational||summary.counts.invalidRecords||summary.counts.duplicateOpen)throw Error();
 return rows;
}
let phase='input',calls=0;
function deny(){calls++;throw Error('offline');}
globalThis.fetch=deny;
async function audit(){
 const old=loadDiscoveryState(source,{root:'frozen'}),s=loadDiscoveryState(source);
 const chosen=active(old),current=active(s);
 if(chosen.length!==104)throw Error();
 const cfg=buildConfig(env,now);
 const report=discoveryProcessingSummary(source,s,now);
 const before=new Set(chosen.map(token)),live=new Map(current.map(r=>[token(r),r]));
 const oldBefore=loadDiscoveryState(source,{root:'earlier'}),beforeTokens=new Set(active(oldBefore).map(token));
 phase='inputs';
 const check=createGraphCheckpoint({previous:structuredClone(old),now,owner:'audit',config:cfg,save:()=>{throw Error()}});
 const out={at:now,original:chosen.length,live:current.length,same:0,currentOriginal:0,types:{},recheck:{},ads:{},posts:{},age:{},origins:{},waiting:0,clock:{},replay:{},distinctAds:0,distinctPosts:0,start:beforeTokens.size};
 const ads=new Set(),posts=new Set();
 const originalFlags=(r)=>[r.kind==='ad'?'ad':'post',reason(r.reason)];
 for(const x of chosen){
  const t=token(x),ad=x.kind==='ad',m=ad?originalAdItem(x):x.item,e=x.evidence||{};
  const group=originalFlags(x).join('/');
  count(out.types,group);
  if(live.has(t)){out.currentOriginal++;if(digest(live.get(t))===digest(x))out.same++}
  count(out.age,[group,cut-Date.parse(x.firstSeenAt)>86400000?'old':'recent',beforeTokens.has(t)?'prior':'incoming'].join('/'));
  if(ad){
   ads.add(m.id);
   const more=normalizeAdLibraryItem(m,cfg,now);
   count(out.recheck,[group,more.deal?'potential':reason(more.rejection)].join('/'));
   const flags={target:!!m.target_locations?.length,copy:!!(m.ad_creative_bodies?.length||m.ad_creative_link_titles?.length),snapshot:!!m.hadSnapshot,review:!!(x.retainedCandidate||x.revisedCandidate||x.deal),receipt:!!old.receipts[t],ended:Date.parse(m.ad_delivery_stop_time)<+now};
   count(out.ads,[group,...Object.keys(flags).filter(k=>flags[k])].join('/'));
   continue;
  }
  posts.add(m.id);
  const tag=assessMediaText(x,x.evidence,now);
  count(out.triage??={},group+'/'+(['uncertain','notice','editorial','other-topic','possible-offer','offer-hint','media-needed'].includes(tag)?tag:'other'));
  if(x.reason==='weak-food-offer')out.weak={videoLink:!!m.media_url,preview:!!m.thumbnail_url,protected:!!check.protectsCandidate(x)};
  if(check.receiptOnly(x))out.waiting++;
  const raw=normalizeGraphMediaItem(m,x.context,cfg,now);
  const both=normalizeGraphMediaItem({...m,_mediaEvidence:e},x.context,cfg,now);
  count(out.recheck,[group,raw.deal?'potential':reason(raw.rejection),both.deal?'potential':reason(both.rejection)].join('/'));
  const other=old.queue.filter(q=>q.item?.id===m.id&&q.kind!=='ad'&&asset(q.item));
  const equivalent=other.filter(q=>q.item.caption===m.caption && q.item.timestamp===m.timestamp && q.item.username===m.username);
  const flags={media:asset(m),caption:!!m.caption,link:!!m.permalink,name:!!m.username,alternate:other.length>0,match:equivalent.length>0,evidence:!!x.evidence,held:check.receiptOnly(x),receipt:!!old.receipts[t],protected:!!needsSettlement(x),retry:!!x.mediaRetry,cache:!!old.mediaCache?.[m.id],safety:!!x.historicalMedia,rotation:!!x.context?.account?.graphRotationReplacement};
  const type=['IMAGE','CAROUSEL_ALBUM','VIDEO'].includes(m.media_type)?m.media_type:'other';
  const origin=['account','hashtag','tagged'].includes(x.context?.sourceType)?x.context.sourceType:'other';
  count(out.posts,[group,type,...Object.keys(flags).filter(k=>flags[k])].join('/'));
  count(out.origins,[group,origin].join('/'));
  const age=(+now-Date.parse(m.timestamp))/3600000;
  count(out.clock,[group,age>=168?'7d':age>=72?'72h':age>=24?'24h':'today'].join('/'));
 }
 out.distinctAds=ads.size;out.distinctPosts=posts.size;
 phase='replay';
 try{
 let saved=null;
 const clone=structuredClone(s);
 const result=await runMetaInstagramCollector({env,config:cfg,now,write:false,discoveryStore:{load:()=>clone,save:r=>{saved=r}},
 fetchImpl:deny,openAiFetchImpl:deny,mediaFetchImpl:deny,tools:{tesseract:false},analyzeMediaItem:deny});
 if(!saved)throw Error();
 const remain=active(saved);
 const blocked=new Set(remain.map(token));
 const transitioned=[...live.keys()].filter(k=>before.has(k)&&!blocked.has(k));
 out.replay={failed:!!result.shouldFail,active:remain.length,oldStillActive:remain.filter(v=>before.has(token(v))).length,
 left:transitioned.length,excluded:transitioned.filter(k=>saved.decisions[k]?.status==='excluded').length,
 staged:transitioned.filter(k=>saved.outbox.some(r=>token(r)===k)).length,adsRechecked:result.report.discoveryWork?.reconciliation?.recheckedAds,
 pending:result.report.discoveryWork?.receiptPending,called:calls};
 }catch{out.replay={error:true,called:calls}}
 phase='independent';
 try{
 const clone=structuredClone(old);
 let saved;
 const cp=createGraphCheckpoint({previous:clone,now,owner:'review',config:cfg,save:r=>{saved=r}});
 const published=new Map(clone.outbox.filter(r=>r.deal).map(r=>[r.deal.id,r.deal]));
 const summary=cp.resolve({backlog:[],cache:{},report:{audit:{}}},[],published,new Map(),{post:(m,c)=>normalizeGraphMediaItem(m,c,cfg,now),ad:m=>normalizeAdLibraryItem(m,cfg,now)});
 out.storedAds={reviewed:summary.reconciliation.recheckedAds,excluded:summary.reconciliation.adExclusions,remain:summary.reconciliation.openAdsMissingVienna};
 }catch{out.storedAds={error:true}}
 phase='worker';
 out.sim=[];
 for(const test of [now, new Date('2026-12-29T05:00:00+01:00')]){
  let sandbox;
  const w={...env,INSTAGRAM_MEDIA_WORKER:'1',META_INSTAGRAM_REPLAY_STORED:'1',META_INSTAGRAM_BACKLOG_ONLY:'0',OPENAI_API_KEY:'offline-dummy',META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_DAY:'48',META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_RUN:'0',META_INSTAGRAM_MEDIA_LLM_PACING_HOURS:'2',META_INSTAGRAM_MEDIA_LLM_CONCURRENCY:'1',META_INSTAGRAM_MEDIA_MAX_VIDEO_FRAMES:'4',META_AD_LIBRARY_RUNTIME_MINUTES:'50',META_INSTAGRAM_MEDIA_PER_ACCOUNT:'25',META_INSTAGRAM_MEDIA_OCR_CONCURRENCY:'2',META_INSTAGRAM_MEDIA_OCR_WORKERS:'4',META_INSTAGRAM_MEDIA_VISION_MAX_IMAGES_PER_POST:'2',META_INSTAGRAM_MEDIA_VISION_DETAIL:'low'};
  const temp=structuredClone(old);
  const cfgWorker=buildConfig(w,test);
  const summary={at:test};
  let times=0;
  try{
   const result=await runMetaInstagramCollector({env:w,config:cfgWorker,now:test,write:false,discoveryStore:{load:()=>temp,save:r=>{sandbox=r}},fetchImpl:deny,openAiFetchImpl:deny,mediaFetchImpl:deny,mediaTools:{tesseract:false},analyzeMediaItem:(...args)=>{times++;return deny()},execFileImpl:deny,classifyOcr:deny});
   const rows=active(sandbox);
   const report=result.report?.sources?.instagramGraph?.mediaEvidence||{};
   Object.assign(summary,{failed:!!result.shouldFail,active:rows.length,overlap:rows.filter(r=>before.has(token(r))).length,analyses:times,
     unresolved:rows.filter(r=>r.reason==='model-receipt-pending').length,held:report.unconfirmedRequests,
     backlog:report.backlogPending,skippedResolved:report.skippedResolved,analyzed:report.analyzed,filtered:report.reelFiltered,calls});
  }catch(e){summary.problem=true;summary.calls=calls;summary.callsToAnalyze=times;summary.stack=String(e.stack).split('\n').slice(1,5).map(line=>line.match(/\/(?:scripts|scraper)\/[a-zA-Z0-9._-]+:\d+:\d+/)?.[0]||'other');}
  out.sim.push(summary);
 }
 return out;
}
try{console.log('AUDIT',JSON.stringify(await audit()));}catch{console.error('Aggregate check failed',phase); process.exitCode=1;}
