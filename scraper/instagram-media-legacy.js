// One-time repair of the audited 2026-12-17 queue. The public recipe names
// hashes, not captions, signed URLs or OCR. Neither the old decisions nor
// collecting the snapshot confers publication or delivery authority.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {discoveryContentHash} from './discovery-work-state.js';
import {historicalGraphRecord} from './instagram-media-checkpoint.js';
import {mediaContentKey} from './instagram-media-evidence.js';

const MAX_BYTES=8*1024*1024;
const REPOSITORY='ataalla24-ux/deal-finder';
const SOURCE='meta-instagram';
const RECEIPT='dec17MediaRecovery';
const PLAN_HASH='f897347dece9db2d9bc05b8f51f5f79d0345042c37c83720a0b1888f7a288ae7';
const PLAN=JSON.parse(readFileSync(new URL('./instagram-media-legacy.json',import.meta.url),'utf8'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const check=value=>{if(!value)throw Error('invalid-instagram-history-proof');};
check(hash(JSON.stringify(PLAN))===PLAN_HASH && PLAN.sourceBytes<=MAX_BYTES);
const GIT_OBJECT=PLAN.source+':'+PLAN.sourcePath;
const BLOB_URL='https://raw.githubusercontent.com/'+REPOSITORY+'/'+PLAN.source+'/'+PLAN.sourcePath;

export function localInstagramHistory(root) {
  // Partial clones must not start a lazy network fetch outside our one-read bound.
  const run=(args,input)=>{
    const result=spawnSync('git',['--no-replace-objects',...args],{cwd:root,input,timeout:15000,maxBuffer:MAX_BYTES,
      env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});
    if (result.error || result.signal || result.status!==0 || result.stderr.length)
      throw Error('instagram-history-read-failed');
    return result.stdout;
  };
  // Git's error prose for a missing revision changes if the same pathname
  // exists in HEAD. Only the machine-readable absent COMMIT in a shallow
  // checkout authorizes the fallback. A broken tree or blob never does.
  const info=run(['cat-file','--batch-check=%(objecttype) %(objectsize)'],PLAN.source+'\n').toString();
  if (info===PLAN.source+' missing\n') {
    check(run(['rev-parse','--is-shallow-repository']).toString()==='true\n');
    return null;
  }
  check(/^commit [0-9]+\n$/.test(info));
  return run(['cat-file','blob',GIT_OBJECT]);
}

export async function fetchInstagramHistory(fetchImpl) {
  const response=await fetchImpl(BLOB_URL,{method:'GET',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(15000)});
  const size=response.headers.get('content-length');
  if (response.status!==200 || !response.body || (response.url && response.url!==BLOB_URL)
      || (size!=null && (!/^\d+$/.test(size) || Number(size)>MAX_BYTES))) {
    await response.body?.cancel();
    throw Error('instagram-history-read-failed');
  }
  let length=0;
  const parts=[];
  for await (const chunk of response.body) {
    length+=chunk.byteLength;
    check(length<=MAX_BYTES && length<=PLAN.sourceBytes);
    parts.push(chunk);
  }
  const bytes=Buffer.concat(parts,length);
  check(bytes.length===PLAN.sourceBytes && hash(bytes)===PLAN.sha256);
  return bytes;
}

// Pure clock check also used for a partial recovery that resumes after a crash.
export function checkInstagramHistoryDates({item,mediaQueuedAt},firstSeenAt,lastAttempt,now) {
  check(mediaQueuedAt===firstSeenAt && Date.parse(item.timestamp)<=Date.parse(firstSeenAt)
    && Date.parse(firstSeenAt)<=Date.parse(PLAN.sourceAt) && Date.parse(PLAN.asOf)<=+now);
  if(lastAttempt!==null)check(Date.parse(firstSeenAt)<=Date.parse(lastAttempt) && Date.parse(lastAttempt)<=Date.parse(PLAN.asOf));
}

function restoredEvidence(item,reason,prior,now) {
  if(!prior || prior.privateWork || !(Date.parse(prior.analyzedAt)<=+now)) return null;
  // Do not turn incomplete historical results into new model receipts.
  // Normal content/context/TTL and original byte checks still apply to OCR.
  const match=prior.contentKey===mediaContentKey(item);
  const fields=['analyzedAt','aiFailure','aiError','mediaRetryAt','retryableFailure','errors','warnings'];
  if (match) fields.push('contentKey','contextKey','ocrText','ocrAnalyzedAt','imageCount','videoFrameCount','assetCount','availableAssetCount');
  const hint=Object.fromEntries(fields.filter(k=>Object.hasOwn(prior,k)).map(k=>[k,prior[k]]));
  hint.aiPending=true;
  if(reason==='partial-negative')hint.reviewGap=item.media_type==='CAROUSEL_ALBUM'?'carousel-next':'video-next';
  if(!match)hint.awaitingVerification={analyzedAt:prior.analyzedAt};
  return hint;
}

export function instagramHistoryRecords(bytes,now,current={},previous={}) {
  check(Buffer.isBuffer(bytes) && bytes.length===PLAN.sourceBytes && hash(bytes)===PLAN.sha256);
  const source=JSON.parse(bytes.toString('utf8'));
  check(source.updatedAt===PLAN.sourceAt && source.mediaBacklog?.length===1366);
  const index=new Map(source.mediaBacklog.map(entry=>[hash(entry.item.id),entry]));
  check(index.size===1366);
  const result=[];
  for(const [category,members] of Object.entries(PLAN.groups)) {
    for(const [idHash,firstSeenAt,lastAttempt] of members) {
      const entry=index.get(idHash);
      check(entry);
      index.delete(idHash);
      checkInstagramHistoryDates(entry,firstSeenAt,lastAttempt,now);
      const record=historicalGraphRecord(entry);
      const {id,timestamp,permalink}=record.item;
      check(id && permalink && timestamp===entry.item.timestamp);
      if(lastAttempt) record.mediaLastAttemptAt=lastAttempt;
      const olderThanWeek=+now-Date.parse(timestamp)>7*86400000;
      check(category!=='age-window'||olderThanWeek);
      const privateCache=previous?.mediaCache?.[id];
      const publicCache=current?.mediaEvidence?.[id];
      const hint=restoredEvidence(record.item,category,privateCache || publicCache || source.mediaEvidence?.[id],now);
      result.push({...record,firstSeenAt,lastSeenAt:source.updatedAt,status:'open',
        reason:olderThanWeek?'age-window-unreviewed':'historical-media-incomplete',
        historicalMedia:{category,source:PLAN.source},...(hint && {evidence:hint})});
    }
  }
  check(result.length===100 && new Set(result.map(r=>r.key)).size===100);
  return result;
}

function checkStage(state) {
  const pending=state.historyRegistration;
  const rows=state.queue.filter(row=>row.historicalMedia?.source===PLAN.source);
  check(pending?.planHash===PLAN_HASH && Number.isSafeInteger(pending.added) && pending.added===rows.length
    && pending.existing+pending.added===100 && pending.rowsHash===discoveryContentHash(rows));
  return pending;
}

// The publisher can durably save the registration even if the runner loses
// the response. A subsequent run confirms that exact registration first.
// No unconfirmed registration is treated as an applied migration.
export async function recoverInstagramHistory({store,now,current,root,publish,read}) {
  let state=store.load() ?? {version:1,source:SOURCE,queue:[],outbox:[],decisions:{},receipts:{}};
  check(state.source===SOURCE && state.version===1 && Array.isArray(state.queue)
    && Array.isArray(state.outbox) && state.receipts && typeof publish==='function');
  if(state[RECEIPT]) {
    check(state[RECEIPT].planHash===PLAN_HASH && state[RECEIPT].version===1
      && state[RECEIPT].added+state[RECEIPT].existing===100 && !state.historyRegistration);
    return state;
  }
  if(!state.historyRegistration) {
    const bytes=read?await read():localInstagramHistory(root)??await fetchInstagramHistory(fetch);
    const rows=instagramHistoryRecords(bytes,now,current,state);
    // Newer work, approved/retired deliveries and in-flight requests win.
    // Never resurrect or overwrite an existing version with older evidence.
    const known=new Set([...state.queue,...state.outbox,...Object.values(state.receipts),
      ...Object.values(state.decisions||{}),state.inFlight].filter(Boolean).map(r=>r.key));
    const active=new Set((current.mediaBacklog||[]).map(r=>String(r.item?.id)));
    const added=rows.filter(row=>{
      const id=row.item.id;
      const newer=value=>Date.parse(value)>Date.parse(PLAN.asOf);
      const laterResult=record=>newer(record?.analyzedAt) && !record.aiPending && !record.aiError
        && !record.reviewGap && !record.retryableFailure && !record.aiFailure
        && !record.partialOriginal && !record.errors?.length && !record.warnings?.length
        && (record.ai?.isDeal===true || (record.ai?.isDeal===false && record.assetCount>0
          && record.assetCount===record.availableAssetCount) || record.localDecision);
      return !known.has(row.key) && !active.has(id)
        && !newer(current.acceptedSeenIds?.['meta-ig-'+id]) && !newer(current.seenIds?.['meta-ig-'+id])
        && !laterResult(current.mediaEvidence?.[id]) && !laterResult(state.mediaCache?.[id]);
    });
    const opening=state.queue.length+state.outbox.length;
    state={...state,updatedAt:now.toISOString(),queue:[...state.queue,...added],
      historyRegistration:{planHash:PLAN_HASH,rowsHash:discoveryContentHash(added),added:added.length,existing:100-added.length},
      counts:{opening,received:100,added:added.length,repeated:100-added.length,closed:0,
        pending:state.queue.length+added.length,awaitingDelivery:state.outbox.length}};
    store.save(state);
  }
  const force=phase=>{
    const result=publish({source:SOURCE,phase,force:true});
    if(result?.published!==true)throw Error('instagram-history-publication-failed');
  };
  checkStage(store.load());
  force('history-register');
  state=store.load();
  const confirmed=checkStage(state);
  const {historyRegistration,...retained}=state;
  store.save({...retained,[RECEIPT]:{...confirmed,version:1,registeredAt:now.toISOString()}});
  force('history-confirm');
  const durable=store.load();
  check(durable?.[RECEIPT]?.planHash===PLAN_HASH && !durable.historyRegistration);
  return durable;
}
