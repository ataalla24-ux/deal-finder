// The caller supplies only the ordinary, authenticated Vienna collector state.
// No public input, raw page or archive reference can replace a task journal.
import { claimBinding, dailyHostKey, dailyTaskKey, heldClaims, recoverDailyCompletion } from './vienna-daily-plan.js';

const DAY=86400000;
const MAX_JOURNALS=8;
const MAX_BYTES=1024*1024;
const MAX_WORK=96*1024*1024; // normal worker admission ceiling, below the private state limit
const laneFor={homepage:'websites',city:'websites',offer:'offers',sitemap:'sitemaps'};
const own=(o,k)=>Object.hasOwn(o,k);
const plain=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const bytes=value=>Buffer.byteLength(JSON.stringify(value));
const matches=(manifest,proof)=>manifest && proof?.version===1 && proof.claim===manifest.claim
  && proof.slot===manifest.slot && proof.binding===claimBinding(manifest);
const retained=(manifest,now)=>Date.parse(manifest.reservedAt)<=+now && +now-Date.parse(manifest.reservedAt)<30*DAY;

function indexedClaims(ledger) {
  const index=new Map(), owners=new Map();
  for(const manifest of heldClaims(ledger)) {
    if(index.has(manifest.slot)) throw Error('Repeated Vienna reservation slot');
    index.set(manifest.slot,manifest);
    manifest.targets.forEach((key,i)=>{
      if(own(manifest.resolved,key))return;
      const host=manifest.hosts[i];
      if(owners.has(host))throw Error('Ambiguous Vienna reservation owner');
      owners.set(host,{manifest,key});
    });
  }
  return {index,owners};
}

// Diagnostics only. A matching archived body lacks response status, policy
// decisions and proof that a later request was never made. Never replay it.
function inventory(ledger,work,now,owners) {
  const exact=new Set(), other=new Set(), latest=new Map();
  const observe=(url,at,lane,isPrivate)=>{
    if(!url)return;
    let host;
    try {host=dailyHostKey(url);} catch {return;}
    const owner=owners.get(host);
    if(!owner)return;
    const time=Date.parse(at);
    if(!(time>=Date.parse(owner.manifest.reservedAt)))return;
    latest.set(host,Math.max(latest.get(host)||0,time));
    if(isPrivate && time<=+now) {
      if(lane && dailyTaskKey(url,lane)===owner.key)exact.add(host);
      else other.add(host);
    }
  };
  for(const lane of ['websites','offers','sitemaps'])
    for(const [url,row] of Object.entries(ledger[lane]||{})) observe(url,row.checkedAt,lane,false);
  for(const record of [...work.evidenceRows(), ...Object.values(work.store.decisions||{})]) {
    const item=record.item;
    if(!item?.url || record.key!=='page:'+item.url)continue;
    observe(item.url,item.observedAt||item.checkedAt||record.firstSeenAt,laneFor[item.kind],true);
  }
  return {latest,exact:exact.size,other:other.size};
}

function sealed(manifest,proof,latest,now) {
  if(!matches(manifest,proof) || !retained(manifest,now)
    || !plain(proof.started) || !plain(proof.completed) || !Array.isArray(proof.neverStarted)) return false;
  const {targets,hosts}=manifest;
  const started=Object.keys(proof.started);
  if(started.length+proof.neverStarted.length!==targets.length
    || (proof.interruptedAt===undefined && started.length!==Object.keys(proof.completed).length)
    || started.some(k=>!targets.includes(k) || !(Date.parse(proof.started[k])>=Date.parse(manifest.reservedAt))
      || !(Date.parse(proof.started[k])<=+now)))return false;
  return targets.every((key,i)=>{
    if(own(manifest.resolved,key))return true;
    const row=proof.completed[key]?.row;
    const last=latest.get(hosts[i]);
    if(proof.neverStarted.includes(key))return last===undefined && !own(proof.started,key);
    if(!row)return proof.interruptedAt!==undefined && own(proof.started,key);
    // Success rows can carry the reservation clock. Deferrals are stamped
    // at failure. The ordinary verifier also requires checkedAt >= reservedAt.
    return own(proof.started,key) && (row.status==='ok' && row.checkedAt===manifest.reservedAt
        || Date.parse(row.checkedAt)>=Date.parse(proof.started[key]))
      && (last===undefined || last<Date.parse(row.checkedAt));
  });
}

// Read before replacing the one live journal. Keep the existing primary
// recovery path. Older copies additionally require a joined worker seal,
// a current exact binding, and no competing later host observation.
export function inspectDailyJournals(ledger,work,now) {
  const {store}=work;
  if(store.source!=='vienna-websites'||store.version!==1)throw Error('Invalid Vienna private state');
  const history=store.viennaCompletionHistory??[];
  if(!Array.isArray(history)||history.length>MAX_JOURNALS||bytes(history)>MAX_BYTES
      ||new Set(history.map(p=>p?.slot)).size!==history.length)throw Error('Invalid Vienna completion history');
  const {index,owners}=indexedClaims(ledger);
  const proof=store.completion;
  const facts=inventory(ledger,work,now,owners);
  const counts={assigned:owners.size,unassigned:(ledger.unconfirmed||[]).length-owners.size,
    matchingPageObservations:facts.exact,otherPageObservations:facts.other,
    liveJournalMatched:Number(Boolean(matches(index.get(proof?.slot),proof))),
    savedJournals:history.length,historyRecovered:0};
  let next=recoverDailyCompletion(ledger,proof,now);
  for(const prior of history) {
    // The active journal is authoritative. Never combine portions of two
    // versions or let a stale copy fill in a newer journal's unknown starts.
    if(proof?.slot===prior.slot || !sealed(index.get(prior.slot),prior,facts.latest,now))continue;
    const after=recoverDailyCompletion(next,prior,now);
    counts.historyRecovered+=(next.unconfirmed?.length||0)-(after.unconfirmed?.length||0);
    next=after;
  }
  return {ledger:next,counts};
}

// Only redundant copies go into history. Pruning never changes the live
// journal, work queue, denials, retry clocks, or the public held host set.
// The new slot must already have been conditionally published by its owner.
export function replaceDailyJournal(reservation,store,next,now) {
  const {index}=indexedClaims(reservation);
  if(store.source!=='vienna-websites'||store.version!==1
    || !matches(index.get(reservation.lastSlot),next) || reservation.report.status!=='reserved')
    throw Error('Invalid Vienna journal rollover');
  const old=store.viennaCompletionHistory??[];
  if(!Array.isArray(old)||old.length>MAX_JOURNALS||bytes(old)>MAX_BYTES)
    throw Error('Invalid Vienna completion history');
  const {completion, viennaCompletionHistory, ...rest}=store;
  const history=[];
  let limited=0;
  // Retain a bounded backup of open, exactly bound slots. Never truncate a
  // journal. No unresolved original is evicted to make room for a copy.
  let remaining;
  for(const proof of [completion,...old]) {
    const manifest=index.get(proof?.slot);
    if(!matches(manifest,proof)||proof.slot===next.slot||!retained(manifest,now)
      ||history.some(p=>p.slot===proof.slot))continue;
    remaining??=Math.min(MAX_BYTES,MAX_WORK-bytes(rest)-bytes(next)-1024);
    if(history.length===MAX_JOURNALS || bytes([...history,proof])>remaining){limited++;continue;}
    history.push(proof);
  }
  if(history.length)store.viennaCompletionHistory=history;
  else delete store.viennaCompletionHistory;
  store.completion=next;
  return {retainedJournals:history.length,historyBytes:history.length?bytes(history):0,historyLimited:limited};
}
