// A historic public backlog is a selection of IDs, never a source of assets,
// paid-call authorization, or evidence for the current publisher.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {tmpdir} from 'node:os';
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
// Some snapshots intentionally omit the caption and asset paths required
// for a revision key. Read only the encrypted files from that same commit.
// Never check out a historical tree, import historical code or use its
// media as input for a new review. Only opaque version references leave.
export function privateVersions(sha,snapshot,root=process.cwd(),secret=process.env.DISCOVERY_STATE_KEY) {
  const versions=new Map();
  if(!snapshot.mediaBacklog.some(e=>e.privateWork))return versions;
  const {state:prior}=readArchivedInstagram(sha,root,secret);
  const selected=new Map(snapshot.mediaBacklog.filter(e=>e.privateWork).map(e=>[id(e),e]));
  for(const row of prior.queue) {
    const k=id(row), wanted=selected.get(k);
    if(!wanted || row.kind==='ad' || row.item.timestamp!==wanted.item.timestamp
        || row.item.media_type!==wanted.item.media_type || inactive.has(row.reason)
        || isArchived(source,row))continue;
    // A redacted row alone cannot disambiguate concurrent revisions.
    versions.set(k,versions.has(k) ? null : {key:row.key,version:row.version});
  }
  return versions;
}

// Read authenticated data from a historical tree without executing its
// code. Only ciphertext is written to the temporary directory.
export function readArchivedInstagram(sha,root=process.cwd(),secret=process.env.DISCOVERY_STATE_KEY) {
  if(!/^[a-f0-9]{40}$/.test(sha))invalid();
  const dir='source-state/discovery-work/meta-instagram/';
  const git=(args,input)=>execFileSync('git',args,{cwd:root,input,stdio:['pipe','pipe','pipe'],
    maxBuffer:192*1024*1024,timeout:60000,
    env:{PATH:process.env.PATH,GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1'}});
  const entries=git(['ls-tree','-rlz',sha,'--',dir]).toString().split('\0');
  if(entries.pop()!=='' || !entries.length || entries.length>20000)invalid();
  let total=0;
  const files=entries.map(line=>{
    const row=/^100644 blob ([0-9a-f]{40}) +([0-9]+)\t(.+)$/.exec(line);
    if(!row || !row[3].startsWith(dir))invalid();
    const name=row[3].slice(dir.length), size=Number(row[2]);
    if(!/^(?:manifest|[a-f0-9]{64})\.json$/.test(name) || !size || size>8*1024*1024
        || (total+=size)>180*1024*1024) invalid();
    return {oid:row[1],name,size};
  });
  const pack=git(['cat-file','--batch'],files.map(f=>f.oid+'\n').join(''));
  const temp=fs.mkdtempSync(resolve(tmpdir(),'instagram-history-'));
  try {
    fs.mkdirSync(resolve(temp,dir),{recursive:true,mode:0o700});
    let off=0;
    for(const {oid,name,size} of files) {
      const header=oid+' blob '+size+'\n';
      if(pack.toString('ascii',off,off+header.length)!==header)invalid();
      off+=header.length;
      fs.writeFileSync(resolve(temp,dir,name),pack.subarray(off,off+size),{flag:'wx',mode:0o600});
      off+=size;
      if(pack[off++]!==10)invalid();
    }
    if(off!==pack.length)invalid();
    const {state,digest}=readInstagramPublicationState({root:temp,key:secret});
    if(!state || !digest)invalid();
    return {state,digest};
  } finally { fs.rmSync(temp,{recursive:true,force:true}); }
}
const inactive=new Set(['age-window-unreviewed','version-changed','metadata-missing','historical-current-proof-required']);
// Fixed labels only. No private plaintext, item identifiers, tokens or
// model responses may pass into the log or step summary.
const gapNames=new Set(['uncertain-model','missing-original','partial-original','carousel-incomplete',
  'video-or-audio-unsampled','carousel-visual-coverage','truncated-text','visual-coverage','carousel-next',
  'video-next','audio-unavailable','unreadable','age-window-unreviewed','version-changed','metadata-missing',
  'model-receipt-pending','historical-current-proof-required','candidate-handoff-pending','media-or-evidence-missing',
  'media-retry','model-error','pending','reel-prefilter','local-evidence','non-vienna-location','expired',
  'non-public-offer','self-syndicated-deal','source-owner-mismatch','offer-expired','non-offer-content','non-original-repost']);
const count=(o,k)=>{o[k]=(o[k]||0)+1;};
export function inventory(snapshot,current,state,now,archive={archivedVersion,isArchived},versions=new Map()) {
  const selected=batchSelection(snapshot,current);
  const byVersion=new Map(graphDiscoveryRecords(state).map(r=>[token(r),r]));
  const queue=new Map(state.queue.map(r=>[token(r),r]));
  const held=new Set(state.receiptPending||[]);
  if(state.inFlight) held.add(token(state.inFlight));
  const result={total:snapshot.mediaBacklog.length,stillListed:selected.size,
    originalVersions:{},listedReasons:{},closedReasons:{},unreviewedPanels:0,waitingForResponse:0,uncertainReasons:{},retryWindows:{}};
  for(const entry of snapshot.mediaBacklog) {
    const ref=entry.privateWork ? versions.get(id(entry)) : historicalGraphRecord(entry);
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
    if(status==='archived' || inactive.has(row.reason)) {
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
    if(reason==='uncertain-model') {
      const ai=evidence.ai;
      count(result.uncertainReasons,ai?.exclusion==='unreadable'?'unreadable':
        ai?.isDeal && !ai.offerText?.trim() ? (evidence.speech?'speech-no-quote':'no-quote'):'other');
    }
    if(reason==='retry-delay') {
      const hours=(Date.parse(row.mediaRetry?.until)-Number(now))/3600000;
      count(result.retryWindows,!(hours>0)?'unknown':hours<=1?'within-hour':hours<=6?'one-six-hours':'later');
    }
  }
  return result;
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const base=batchSnapshot(process.env.INSTAGRAM_MEDIA_SNAPSHOT);
    const current=JSON.parse(fs.readFileSync(file,'utf8'));
    const versions=privateVersions(process.env.INSTAGRAM_MEDIA_SNAPSHOT,base);
    const {state}=readInstagramPublicationState({root:process.cwd()});
    const result=inventory(base,current,state,new Date(),undefined,versions);
    if(process.env.INSTAGRAM_MEDIA_SNAPSHOT==='f82466c4f02174a407ac12c73e497f1271641818') {
      const {receiptSummary}=await import('./verify-instagram-dec30-receipts.mjs');
      result.confirmedDispatch=receiptSummary(state);
    }
    console.log('Instagram media batch '+JSON.stringify(result));
    if(process.env.GITHUB_STEP_SUMMARY)
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,'### Instagram media batch\n\n    '+JSON.stringify(result)+'\n');
  } catch {
    console.error('Instagram media inventory unavailable');
    process.exitCode=1;
  }
}
