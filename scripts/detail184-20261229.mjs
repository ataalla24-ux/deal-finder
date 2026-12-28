// One-off reconciliation of the December 28 internal card imports. Never issue
// a Slack receipt or a verdict on a different revision of the same post.
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {collectorState,discoveryVersion as hash} from '../scraper/discovery-collector-state.js';
import {loadDiscoveryState,saveDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {needsSettlement} from '../scraper/discovery-archive.js';
import {isCommunitySubmission} from '../scraper/community-identity-utils.js';
import {canonicalInstagramPostKey} from '../scraper/deal-evidence-utils.js';
import {makeCandidate,knownInstagramPosts,registerInstagramInputs} from '../scraper/instagram-ai-agent.js';
import {discoveryProcessingSummary} from './discovery-work.mjs';
import {publishDiscoveryCheckpoint} from './discovery-work-publish.mjs';

const source='instagram-ai';
const token=r=>discoveryReceiptKey(r.key,r.version);
const requireTrue=value=>{if(!value)throw Error('reconciliation check failed');};
const frozenRef='0613d3cd52a1cc59025020b3d69b21d170ed6766';
const intakeRef='5e3b9376790569ed5a27e082459ad78db30ac323';
const inWindow=r=>Date.parse(r.firstSeenAt)>=Date.parse('2026-12-28T20:39:29Z')
  && Date.parse(r.firstSeenAt)<Date.parse('2026-12-28T20:40:46Z');
const card=(d,live)=>makeCandidate({
  url:d.url,title:d.title,source:live?'deals':'all',sourceDeal:d,
  snippet:[d.description,d.brand,d.distance,d.expires].filter(Boolean).join(' '),
});
function uniqueMatch(corpus,live,d,r,at) {
  if(knownInstagramPosts(corpus,at).get(r.key)!==r.reason)return;
  const rows=(live?corpus.live:corpus.pending).filter(x=>x.id===d.id || x.slackTs===d.slackTs
    || canonicalInstagramPostKey(x.url)===r.key);
  if(rows.length!==1)return;
  const [m]=rows;
  if(m.id!==d.id || m.slackTs!==d.slackTs || canonicalInstagramPostKey(m.url)!==r.key
      || isCommunitySubmission(m) || m.submissionId || m.businessSubmissionId || m.isBusinessAdvertisement
      || m.isBusiness || m.submittedContent || m.campaignId || /^(?:community|business|merchant)[:_-]/i.test(m.id)
      || /community|business|merchant-submission/i.test(m.originSource||''))return;
  const verdict=m.pipelineLifecycle?.manualDecision;
  if(live?verdict!=='approved':!!verdict)return;
  return m;
}
function eligible(row,state) {
  return inWindow(row) && ['already-live','already-queued-in-slack'].includes(row.reason)
    && !row.model && !row.parked && !row.parent && !row.children && !row.evidence
    && !row.parkedCandidateHash && !row.mediaRetry && !row.historicalMedia && !needsSettlement(row)
    && !state.receiptPending?.includes(token(row)) && !state.receipts?.[token(row)]
    && !state.decisions?.[token(row)] && state.inFlight?.key!==row.key;
}
export function reconcileCopies({state,frozen,intake,current,now=new Date()}) {
  const prior=new Map(collectorState(source,structuredClone(frozen),{now}).pending().map(r=>[token(r),r]));
  const work=collectorState(source,structuredClone(state),{now});
  const merged=new Map(),stats={matched:0,identified:0,reconstructed:0,live:0,pending:0};
  for(const row of work.pending()) {
    const k=token(row),old=prior.get(k);
    if(!old||!eligible(row,state)||!eligible(old,frozen)||hash(old)!==hash(row))continue;
    const d=row.item?.sourceDeal,at=new Date(row.firstSeenAt),live=row.reason==='already-live';
    if(!d?.id||!d.title||!d.description||!d.url||!/^https:\/\/(?:www\.)?instagram\.com\/(?:p|reels?|tv)\/[A-Za-z0-9_-]+\/?(?:\?.*)?$/.test(d.url)
      || typeof d.slackTs!=='string' || !/^\d{10}\.\d{6}$/.test(d.slackTs)
      || !(Number(d.slackTs)*1000<=+at && +at<=+now))continue;
    stats.matched++;
    const rows=(live?intake.live:intake.pending);
    const x=rows.find(m=>m.id===d.id&&m.slackTs===d.slackTs&&canonicalInstagramPostKey(m.url)===row.key);
    if(x&&hash(x)===hash(d)) {
      const flags=[
      live?'live':'pending',
      rows.filter(m=>m.id===d.id).length>1?'multiId':'',
      rows.filter(m=>m.slackTs===d.slackTs).length>1?'multiTs':'',
      rows.filter(m=>canonicalInstagramPostKey(m.url)===row.key).length>1?'multiUrl':'',
      x.submissionId?'submission':'',x.submittedContent?'submitted':'',x.isBusiness||x.isBusinessAdvertisement?'biz':'',x.campaignId?'campaign':'',
      /^(?:community|business|merchant)[:_-]/i.test(x.id)?'id':'',
      /community|business|merchant-submission/i.test(x.originSource||'')?'source':'',
      ['approved','rejected','removed','pending'].includes(x.pipelineLifecycle?.manualDecision)?x.pipelineLifecycle.manualDecision:x.pipelineLifecycle?.manualDecision?'other':'empty',
      uniqueMatch(intake,live,d,row,at)?'intakeOK':'',
      uniqueMatch(current,live,d,row,now)?'currentOK':'',
      hash(card(x,live))===hash(row.item)?'rebuild':''
      ].filter(Boolean).join('/');
      stats[flags]=(stats[flags]||0)+1;
    }
    const original=uniqueMatch(intake,live,d,row,at);
    // Compare the entire original, not just its URL or the sanitized card.
    // Later edits remain independent, including edits made directly in Slack.
    if(!original||hash(original)!==hash(d)||!uniqueMatch(current,live,d,row,now))continue;
    stats.identified++;
    const copy=card(original,live);
    if(!copy||hash(copy)!==hash(row.item))continue;
    stats.reconstructed++;
    const check=collectorState(source,null,{now:at});
    const expected=registerInstagramInputs(check,[copy]).get(row.key);
    if(!expected||expected.version!==row.version)continue;
    work.close(row,'exact-internal-instagram-copy',true);
    merged.set(k,row);
    stats[live?'live':'pending']++;
  }
  if(!merged.size)return {state,stats};
  const counts=work.checkpoint();
  requireTrue(counts.merged===merged.size && counts.closed===0);
  // Keep the scanner timestamp and previous audit samples. Only transfer the
  // proven inputs and their normal merge records, with no incidental changes.
  const next=structuredClone(state);
  next.queue=next.queue.filter(r=>!merged.has(token(r)));
  requireTrue(hash(next.queue)===hash(work.store.queue) && next.counts.pending>=merged.size
    && Number.isSafeInteger(next.counts.merged));
  for(const [k,row] of merged) {
    const receipt=work.store.decisions[k];
    requireTrue(receipt?.status==='merged' && receipt.originalHash===hash(row.item) && !next.decisions[k]);
    next.decisions[k]=receipt;
  }
  next.counts.pending-=merged.size;
  next.counts.merged+=merged.size;
  return {state:next,stats};
}

let phase='context';
function run(apply) {
  globalThis.fetch=()=>{throw Error('No external transports');};
  const now=new Date(),root=apply?resolve(process.env.GITHUB_WORKSPACE,'proof'):process.cwd();
  const proof=(dir,ref)=>{
    const cwd=resolve(root,dir);
    const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
    requireTrue(git('rev-parse','HEAD')===ref&&!git('status','--porcelain','--untracked-files=all'));
    return cwd;
  };
  if(apply)requireTrue(process.env.GITHUB_REF==='refs/heads/main'&&process.env.GITHUB_RUN_ATTEMPT==='1'
    &&process.env.GITHUB_REPOSITORY==='ataalla24-ux/deal-finder'&&process.env.GITHUB_EVENT_NAME==='workflow_dispatch'
    &&process.env.DISCOVERY_STATE_DURABLE==='1'&&process.env.DISCOVERY_STATE_REQUIRED==='1');
  phase='proof';
  const read=(dir,f)=>JSON.parse(readFileSync(resolve(dir,'docs',f+'.json'),'utf8')).deals;
  const corpus=dir=>({live:read(dir,'deals'),pending:read(dir,'deals-pending-all')});
  const frozen=loadDiscoveryState(source,{root:proof('frozen',frozenRef)});
  const intake=corpus(proof('intake',intakeRef)),current=corpus('.');
  const baseline=loadDiscoveryState(source);
  const counts=s=>{
    const report=discoveryProcessingSummary(source,s,now);
    requireTrue(report.balanceStatus==='balanced'&&!report.counts.invalidRecords&&!report.counts.duplicateOpen);
    return report.counts;
  };
  phase='match';
  const before=counts(baseline);
  const {state,stats}=reconcileCopies({state:baseline,frozen,intake,current,now});
  phase='balance';
  const changed=stats.live+stats.pending,after=counts(state);
  requireTrue(after.openOperational===before.openOperational-changed&&after.recordedVersions===before.recordedVersions
    &&after.pendingModelReceipts===before.pendingModelReceipts&&after.awaitingDelivery===before.awaitingDelivery);
  const out={...stats,changed,before:before.openOperational,after:after.openOperational};
  if(apply&&changed) {
    phase='encrypted-readback';
    requireTrue(saveDiscoveryState(source,state).changed && hash(loadDiscoveryState(source))===hash(state));
    phase='checkpoint';
    const result=publishDiscoveryCheckpoint(source,{force:true});
    requireTrue(result.published && /^[a-f0-9]{40}$/.test(result.head));
    out.head=result.head;
  }
  return out;
}
if(import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log('AUDIT',JSON.stringify(run(process.argv[2]==='--apply')));}
  catch{console.error('Reconciliation stopped during',phase);process.exitCode=1;}
}
