// Replay only the frozen, authenticated December 29 intake. This runner has
// no provider, model or messaging credentials. All counts are version based.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {archivedCollectorRows,collectorState} from '../scraper/discovery-collector-state.js';
import {loadDiscoveryState,saveDiscoveryState,discoveryReceiptKey,discoveryContentHash as hash} from '../scraper/discovery-work-state.js';
import {discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';
import {discoveryProcessingSummary} from './discovery-work.mjs';
import {publishDiscoveryCheckpoint} from './discovery-work-publish.mjs';

const BASE='fe361ba6f39d7016d6a872cd4248a1a3c7a96322';
const counts={'instagram-ai':16,'meta-instagram':115,'vienna-merchants':1,'vienna-websites':29,firecrawl2:2,firecrawl5:6};
const token=r=>discoveryReceiptKey(r.key,r.version);
const check=value=>{if(!value)throw Error('recovery-invariant');};
const read=name=>JSON.parse(fs.readFileSync('docs/'+name+'.json','utf8'));
const inactive=new Set(['historical-current-proof-required','metadata-missing','review-window-ended','superseded-version','version-changed','age-window-unreviewed']);
export function openEntries(state,now) {
  const {source}=state;
  const summary=discoveryProcessingSummary(source,state,now);
  const old=archivedCollectorRows(source,state);
  const rows=state.queue.filter(r=>!old.has(r)&&!inactive.has(r.reason)&&!r.parked);
  check(summary.balanceStatus==='balanced'&&!summary.counts.duplicateOpen&&!summary.counts.invalidRecords
    &&rows.length===summary.counts.openOperational);
  return {rows,summary};
}
export function compareRecovery(state,old,now){
  check(Object.hasOwn(counts,state.source)&&state.source===old.source);
  const start=openEntries(old,now),current=openEntries(state,now);
  const original=new Map(start.rows.map(r=>[token(r),r]));
  const rows=current.rows.filter(r=>original.has(token(r)));
  return {rows,current,original,stats:{before:original.size,matched:rows.length,
    newActive:current.rows.length-rows.length,priorMoved:original.size-rows.length}};
}

async function examineMeta(state,rows,now){
  const {normalizeAdLibraryItem,normalizeGraphMediaItem,buildConfig}=await import('../scraper/meta-instagram-deals.js');
  const {originalAdItem,historicalGraphRecord,inspectModelReceipts}=await import('../scraper/instagram-media-checkpoint.js');
  const {assessMediaText}=await import('../scraper/instagram-media-triage.js');
  const config=buildConfig({META_INSTAGRAM_FOOD_SOURCES_ONLY:'1',META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',
    META_INSTAGRAM_ALLOW_WATCHLIST_VIENNA:'0',META_INSTAGRAM_MAX_POST_AGE_HOURS:'72',
    META_INSTAGRAM_MAX_POST_AGE_WITH_EXPIRY_DAYS:'7',META_INSTAGRAM_REQUIRE_SOURCE:'1',
    META_AD_LIBRARY_FOOD_ONLY:'1',META_INSTAGRAM_BACKLOG_ONLY:'1'},now);
  const stats={ads:0,posts:0,signals:0,adsWithoutOriginal:0,withoutVienna:0,withoutRedemption:0,
    provisional:0,otherAdHold:0,receipts:inspectModelReceipts(state,rows)};
  for(const r of rows) {
    if(r.kind==='ad'){
      const input=originalAdItem(r);
      check(hash(input)===r.version);
      const review=normalizeAdLibraryItem(input,config,now);
      stats.ads++;
      if(!input.ad_creative_bodies?.length&&!input.ad_creative_link_titles?.length)stats.adsWithoutOriginal++;
      else if(review.rejection==='missing-vienna-evidence')stats.withoutVienna++;
      else if(review.rejection==='missing-vienna-redemption-evidence')stats.withoutRedemption++;
      else stats.otherAdHold++;
    }else{
      const ident=historicalGraphRecord(r);
      check(ident.key===r.key&&ident.version===r.version);
      const result=normalizeGraphMediaItem({...r.item,_mediaEvidence:r.evidence||{}},r.context,config,now);
      if(result.deal)stats.provisional++;
      if(['possible-offer','offer-hint'].includes(assessMediaText(r,r.evidence,now)))stats.signals++;
      stats.posts++;
    }
  }
  return stats;
}
function inspectParent(state,rows){
  const out={children:0,confirmed:0,unmatched:0,awaiting:0};
  for(const row of rows)for(const child of row.children||[]){
    out.children++;
    const k=token(child),target=state.outbox.find(t=>token(t)===k);
    if(discoveryDeliveryReceipt(k,state.receipts?.[k]))out.confirmed++;
    else if(target?.parent&&token(target.parent)===token(row))out.awaiting++;
    else out.unmatched++;
  }
  return out;
}
export function validateTransition(state,next,rows,now) {
  const a=openEntries(state,now),b=openEntries(next,now);
  check(state.source===next.source&&a.summary.counts.recordedVersions===b.summary.counts.recordedVersions);
  const privateFields=({queue,outbox,counts,...rest})=>rest;
  check(hash(privateFields(state))===hash(privateFields(next)));
  const selected=new Set(rows.map(token));
  const eligible=new Set(a.rows.map(token));
  check(selected.size===rows.length&&rows.every(r=>eligible.has(token(r))&&a.rows.includes(r)));
  const before=new Map(state.queue.map(r=>[token(r),r]));
  const web=state.source==='vienna-websites';
  check(web||['firecrawl2','firecrawl5'].includes(state.source));
  const remaining=new Set();
  for(const r of next.queue){
    const t=token(r),old=before.get(t);
    check(old&&!remaining.has(t));remaining.add(t);
    if(web&&selected.has(t)) {
      const strip=({mediaInspection,...rest})=>rest;
      check(hash(strip(old))===hash(strip(r)));
    }else check(hash(old)===hash(r));
  }
  const transferred=[...before.keys()].filter(k=>!remaining.has(k));
  check(hash(next.outbox.slice(0,state.outbox.length))===hash(state.outbox));
  const outgoing=next.outbox.slice(state.outbox.length);
  check(new Set(outgoing.map(token)).size===outgoing.length&&transferred.length===outgoing.length&&a.rows.length-b.rows.length===outgoing.length);
  if(web)check(!outgoing.length&&hash(next.counts)===hash(state.counts));
  for(const r of outgoing)check(transferred.includes(token(r))&&selected.has(token(r))&&r.deal?.id
    &&!r.deal.slackTs&&!r.deal.approvedAt&&!r.deal.pipelineLifecycle?.manualDecision
    && r.deal.postVerification?.status==='verified-meta-graph');
  return outgoing.length;
}

let phase='context';
async function run(lane) {
  globalThis.fetch=()=>{throw Error('No external transports');};
  const env=process.env,now=new Date();
  const lanes={inspect:['meta-instagram','instagram-ai','vienna-merchants'],web:['vienna-websites'],
    firecrawl2:['firecrawl2'],firecrawl5:['firecrawl5']};
  check(Object.hasOwn(lanes,lane)&&env.GITHUB_REPOSITORY==='ataalla24-ux/deal-finder'
    &&env.GITHUB_EVENT_NAME==='workflow_dispatch'&&env.GITHUB_REF==='refs/heads/main'
    &&env.GITHUB_RUN_ATTEMPT==='1'&&env.DISCOVERY_STATE_REQUIRED==='1'&&env.DISCOVERY_STATE_DURABLE==='1');
  const root=path.resolve(env.GITHUB_WORKSPACE,'frozen');
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  check(git(root,'rev-parse','HEAD')===BASE&&!git(root,'status','--porcelain','--untracked-files=all'));
  const out={lane,at:now,head:git('.','rev-parse','HEAD'),sources:{}};
  for(const source of lanes[lane]){
    phase='authenticate-'+source;
    const state=loadDiscoveryState(source),frozen=loadDiscoveryState(source,{root});
    const {rows,current,original,stats}=compareRecovery(state,frozen,now);
    check(stats.before===counts[source]);
    const entry=out.sources[source]={...stats,actions:current.summary.actions};
    phase='inspect-'+source;
    let next;
    if(source==='meta-instagram')entry.meta=await examineMeta(state,rows,now);
    else if(source==='instagram-ai'){
      const {reconcileCurrentInstagramCards}=await import('../scraper/instagram-ai-agent.js');
      const w=collectorState(source,structuredClone(state),{now});
      const {loadInstagramGraphEvidence}=await import('../scraper/instagram-graph-evidence.js');
      const {canonicalInstagramPostKey}=await import('../scraper/deal-evidence-utils.js');
      const evidence=loadInstagramGraphEvidence().byKey;
      entry.linked=rows.filter(r=>evidence.has(canonicalInstagramPostKey(r.item?.url))).length;
      entry.matches=reconcileCurrentInstagramCards(w,{live:read('deals').deals,pending:read('deals-pending-all').deals},now);
    }else if(source==='vienna-merchants')entry.delivery=inspectParent(state,rows);
    else if(source==='vienna-websites'){
      const {reviewViennaMedia,linkedMerchantPages}=await import('../scraper/vienna-daily-media.js');
      const hints=new Set();
      for(const src of ['meta-instagram','instagram-ai','firecrawl2','firecrawl5','apify-discovery','apify-import','social-tavily-index'])
        for(const hint of linkedMerchantPages([loadDiscoveryState(src)],now))hints.add(hint);
      entry.distinctLinkHints=hints.size;
      const same=!stats.newActive&&rows.every(r=>hash(r)===hash(original.get(token(r))));
      const local=structuredClone(state);
      entry.web=reviewViennaMedia(local,{root:'.',attach:same}).summary;
      if(same&&entry.web.recorded)next=local;
    }else{
      const {recoverFirecrawlEvidence}=await import('../scraper/firecrawl-evidence-recovery.js');
      const result=await recoverFirecrawlEvidence({source,state,frozen,now});
      entry.originals=result.stats;
      if(result.stats.changed)next=result.state;
    }
    entry.transferred=0;
    if(!next)continue;
    phase='transition-'+source;
    entry.transferred=validateTransition(state,next,rows,now);
    phase='encrypted-readback-'+source;
    check(saveDiscoveryState(source,next).changed&&hash(loadDiscoveryState(source))===hash(next));
    phase='publish-'+source;
    const saved=publishDiscoveryCheckpoint(source,{force:true});
    check(saved.published&&/^[a-f0-9]{40}$/.test(saved.head));
    entry.checkpoint=saved.head;
  }
  return out;
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{console.log('AUDIT',JSON.stringify(await run(process.argv[2])));}
  catch{console.error('Recovery stopped during',phase);process.exitCode=1;}
}
