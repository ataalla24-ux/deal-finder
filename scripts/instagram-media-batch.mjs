// A historic public backlog is a selection of IDs, never a source of assets,
// paid-call authorization, or evidence for the current publisher.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {archivedVersion, isArchived} from '../scraper/discovery-archive.js';
import {discoveryReceiptKey, readInstagramPublicationState} from '../scraper/discovery-work-state.js';
import {graphDiscoveryRecords, historicalGraphRecord} from '../scraper/instagram-media-checkpoint.js';
import {mediaRetryDeferred} from '../scraper/instagram-media-backlog.js';

const source='meta-instagram', file='docs/meta-instagram-state.json';
const invalid=()=>{throw Error('Invalid Instagram media selection');};
const id=e=>String(e?.item?.id??'');
const token=r=>discoveryReceiptKey(r.key,r.version);
export function snapshotIDs(state) {
  if(state?.version!==4 || !Array.isArray(state.mediaBacklog) || state.mediaBacklog.length>10000) invalid();
  const ids=new Set();
  for(const entry of state.mediaBacklog) {
    if(!/^\d{5,30}$/.test(id(entry)) || ids.has(id(entry))) invalid();
    ids.add(id(entry));
  }
  return ids;
}
export function batchSnapshot(sha) {
  if(!/^[a-f0-9]{40}$/.test(sha)) invalid();
  const body=execFileSync('git',['show',sha+':'+file],{stdio:['ignore','pipe','pipe'],maxBuffer:48*1024*1024,
    env:{PATH:process.env.PATH,GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1'}});
  const state=JSON.parse(body);
  if(!snapshotIDs(state).size) invalid();
  return state;
}
export function batchSelection(snapshot,current) {
  const prior=snapshotIDs(snapshot), active=snapshotIDs(current);
  return new Set([...prior].filter(key=>active.has(key)));
}
// Fixed labels only. No private plaintext, item identifiers, tokens or
// model responses may pass into the log or step summary.
const gapNames=new Set(['uncertain-model','missing-original','partial-original','carousel-incomplete',
  'video-or-audio-unsampled','carousel-visual-coverage','truncated-text','visual-coverage','carousel-next',
  'video-next','audio-unavailable','unreadable','age-window-unreviewed','version-changed','metadata-missing',
  'model-receipt-pending','historical-current-proof-required','candidate-handoff-pending','media-or-evidence-missing',
  'media-retry','model-error','pending','reel-prefilter','local-evidence','non-vienna-location','expired',
  'non-public-offer','self-syndicated-deal','source-owner-mismatch','offer-expired','non-offer-content','non-original-repost']);
const count=(o,k)=>{o[k]=(o[k]||0)+1;};
export function inventory(snapshot,current,state,now,archive={archivedVersion,isArchived}) {
  const selected=batchSelection(snapshot,current);
  const byVersion=new Map(graphDiscoveryRecords(state).map(r=>[token(r),r]));
  const queue=new Map(state.queue.map(r=>[token(r),r]));
  const held=new Set(state.receiptPending||[]);
  if(state.inFlight) held.add(token(state.inFlight));
  const result={total:snapshot.mediaBacklog.length,stillListed:selected.size,
    originalVersions:{},listedReasons:{},closedReasons:{},unreviewedPanels:0,waitingForResponse:0};
  for(const entry of snapshot.mediaBacklog) {
    const ref=entry.privateWork ? null : historicalGraphRecord(entry);
    const key=ref && token(ref), match=byVersion.get(key), row=queue.get(key);
    let status='unconfirmed';
    if(!ref) status='redacted-version';
    else if(match?.status==='handed-off') status='delivered';
    else if(match?.status==='candidate') status='candidate';
    else if(match?.status==='excluded') {
      status='excluded';
      count(result.closedReasons,gapNames.has(match.reason)?match.reason:
        String(match.reason).startsWith('model-')?'model-exclusion':'other-exclusion');
    } else if(held.has(key)) status='waiting-for-response';
    else if(row ? archive.isArchived(source,row) : archive.archivedVersion(source,ref.key,ref.version)) status='archived';
    else if(row) status=gapNames.has(row.reason)?row.reason:'open';
    count(result.originalVersions,status);
    if(!selected.has(id(entry))) continue;
    // The compatibility cache is keyed by ID only. It can describe a
    // different revision, even when there is only one active queue row.
    if(!row || row.kind==='ad' || id(row)!==id(entry)) {
      count(result.listedReasons,'unmatched-version');
      continue;
    }
    if(status==='archived' || ['age-window-unreviewed','version-changed','metadata-missing',
        'historical-current-proof-required'].includes(row.reason)) {
      count(result.listedReasons,status);
      continue;
    }
    const evidence=row.evidence;
    const panels=evidence?.panels;
    if(panels && Array.isArray(panels.reviewed) && Array.isArray(row.item.children?.data)) {
      result.unreviewedPanels+=row.item.children.data.filter((_,i)=>!panels.reviewed.includes(i)).length;
    }
    const waiting=held.has(key)||evidence?.aiFailure?.needsReceipt;
    if(waiting)result.waitingForResponse++;
    const reason=waiting?'waiting-for-response':mediaRetryDeferred(row,now)?'retry-delay'
      :gapNames.has(evidence?.reviewGap)?evidence.reviewGap:evidence?.aiPending?'model-pending':
      row.mediaRetry?'media-retry':evidence?.aiError?'model-error':gapNames.has(row.reason)?row.reason:'other-open';
    count(result.listedReasons,reason);
  }
  return result;
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const base=batchSnapshot(process.env.INSTAGRAM_MEDIA_SNAPSHOT);
    const current=JSON.parse(fs.readFileSync(file,'utf8'));
    const {state}=readInstagramPublicationState({root:process.cwd()});
    const result=inventory(base,current,state,new Date());
    console.log('Instagram media batch '+JSON.stringify(result));
    if(process.env.GITHUB_STEP_SUMMARY)
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,'### Instagram media batch\n\n    '+JSON.stringify(result)+'\n');
  } catch {
    console.error('Instagram media inventory unavailable');
    process.exitCode=1;
  }
}
