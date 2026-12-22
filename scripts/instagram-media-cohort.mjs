// Read-only, aggregate audit. Raw rows stay in process and the output has no post identifiers.
import {createHash} from 'node:crypto';

export const BASE='80b30b838d55f9a773756260ace8992a31919095';
export const BASE_FILE='df2d991fd6edec5319ae41addc6daad1ce5d3f4a';
export const BASE_TREE='0f514b7e9d8c168b41ec8e64fc9e9806b8865e6b';
export const SOURCE='meta-instagram';
export const PRIVATE_PATH='source-state/discovery-work/'+SOURCE;
const WINDOW=7*86400000;
const keyOf=id=>createHash('sha256').update(JSON.stringify(['instagram',String(id)])).digest('hex');
const validHash=h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h);
const check=value=>{if(!value)throw Error('invalid-cohort-data');};
const time=value=>Date.parse(value);
const count=(tally,k)=>{tally[k]=(tally[k]||0)+1;};
const sum=counts=>Object.values(counts).reduce((a,b)=>a+b,0);

function backlog(state) {
  check(state?.version===4&&Array.isArray(state.mediaBacklog)&&Number.isFinite(time(state.updatedAt)));
  const byKey=new Map();
  for(const entry of state.mediaBacklog){
    const id=entry.item?.id, published=time(entry.item?.timestamp);
    check(typeof id==='string'&&/^\d+$/.test(id)&&Number.isFinite(published));
    const key=keyOf(id);
    check(!byKey.has(key));
    byKey.set(key,{published,queued:time(entry.mediaQueuedAt),attempt:time(entry.mediaLastAttemptAt)});
  }
  return byKey;
}
export function verifyBaseline(state) {
  check(state?.updatedAt==='2026-12-22T15:33:44.982Z'&&backlog(state).size===1167
    &&state.mediaBacklog.every(row=>row.privateWork===true));
}

function privateIndex(state,tools){
  check(state?.source===SOURCE&&state.version===1&&Array.isArray(state.queue)&&Array.isArray(state.outbox)
    &&state.decisions&&state.receipts&&Number.isFinite(time(state.updatedAt)));
  const byPost=new Map(), byToken=new Map();
  const tokenOf=row=>tools.discoveryReceiptKey(row.key,row.version);
  function add(row,lane){
    if(row.kind==='ad')return;
    check(validHash(row.key)&&validHash(row.version));
    const token=tokenOf(row);
    let known=byToken.get(token);
    if(!known){
      known={key:row.key,version:row.version,token};
      byToken.set(token,known);
      const group=byPost.get(row.key)||[];
      group.push(known);byPost.set(row.key,group);
    }
    check(!known[lane]);
    known[lane]=row;
  }
  for(const row of state.queue)add(row,'open');
  for(const row of state.outbox)add(row,'candidate');
  for(const [token,row] of Object.entries(state.decisions)){check(token===tokenOf(row));add(row,'decision');}
  for(const [token,row] of Object.entries(state.receipts)){
    check(tools.discoveryDeliveryReceipt(token,row));
    if(row.reusedFrom){
      const prior=state.receipts[row.reusedFrom];
      check(tools.discoveryDeliveryReceipt(row.reusedFrom,prior)&&!prior.reusedFrom
        &&prior.candidateHash===row.candidateHash&&prior.stage===row.stage
        &&prior.at===row.at&&prior.slackTs===row.slackTs&&Number.isFinite(time(row.reusedAt)));
    }
    add(row,'receipt');
  }
  const pending=new Set(state.receiptPending||[]);
  if(state.inFlight)pending.add(tokenOf(state.inFlight));
  return {byPost,byToken,pending};
}
function originalVersion(index,key,base){
  const matching=(index.byPost.get(key)||[]).filter(({open})=>open?.item?.id
    &&keyOf(open.item.id)===key&&time(open.item.timestamp)===base.published
    &&!['age-window-unreviewed','version-changed','metadata-missing','historical-current-proof-required'].includes(open.reason));
  if(matching.length===1)return matching[0];
  const exact=matching.filter(({open})=>time(open.mediaQueuedAt)===base.queued&&time(open.mediaLastAttemptAt)===base.attempt);
  return exact.length===1?exact[0]:null;
}
function privateOutcome(original,current,start,asOf){
  if(!original)return 'ambiguousBaseline';
  const record=current.byToken.get(original.token);
  if(!record)return 'missingVersion';
  const {open,candidate,decision,receipt}=record;
  if((open&&candidate)||(candidate&&receipt)||(candidate&&decision)||(open&&decision))return 'conflictingState';
  if(current.pending.has(original.token))return 'receiptPending';
  if(open){
    if(open.reason==='age-window-unreviewed')return 'agedWithoutReview';
    if(open.reason==='version-changed')return 'superseded';
    return 'stillOpen';
  }
  const after=t=>time(t)>start&&time(t)<=asOf;
  if(decision?.status==='excluded'&&after(decision.reviewedAt||decision.at)){
    if(decision.reason==='expired'||decision.reason==='offer-expired')return 'explicitlyExpired';
    return 'excluded';
  }
  if(candidate?.status==='candidate'&&candidate.deal&&after(candidate.reviewedAt||candidate.at))return 'candidateAwaitingDelivery';
  if(receipt&&time(receipt.at)<=asOf){
    if(after(receipt.reusedAt||receipt.at))return receipt.reusedFrom?'deliveryReused':'delivered';
    if(decision?.status==='handed-off'&&after(decision.reviewedAt||decision.at))return 'matchedPriorDelivery';
  }
  return 'noTerminalProof';
}

// Every count of the original set is by post ID. A changed version cannot
// prove completion of the original. Current media queue membership wins.
export function compareCohort({baseline,current,asOf,basePrivate,currentPrivate,tools}){
  const prior=backlog(baseline),live=backlog(current),start=time(baseline.updatedAt);
  check(Number.isFinite(asOf)&&start<=time(current.updatedAt)&&time(current.updatedAt)<=asOf);
  check(!!basePrivate===!!currentPrivate);
  const a=basePrivate&&privateIndex(basePrivate,tools);
  const b=currentPrivate&&privateIndex(currentPrivate,tools);
  if(a)check(time(basePrivate.updatedAt)===start&&time(currentPrivate.updatedAt)>=start&&time(currentPrivate.updatedAt)<=asOf);
  const result={mode:a?'private-exact-version':'public-queue-only',checkedAt:new Date(asOf).toISOString(),
    baselineUpdatedAt:baseline.updatedAt,currentUpdatedAt:current.updatedAt,
    ...(a&&{privateUpdatedAt:currentPrivate.updatedAt}),original:prior.size,currentBacklog:live.size,
    originalInBacklog:0,originalOutsideBacklog:0,addedSinceBaseline:0,
    originalInBacklogOutsideSevenDays:0,addedOutsideSevenDays:0,
    originalOutsideBacklogWithoutTerminalProof:0,originalOutsideBacklogOutsideSevenDaysWithoutTerminalProof:0,
    originalCompletedWithProof:0,originalEvaluatedAwaitingDelivery:0,originalExplicitlyExpired:0,originalChangedTimestamp:0,
    ...(a&&{baselineExactVersionMatches:0,privateOriginalOutcomes:{},privateOutsideBacklogOutcomes:{}})};
  if(a){
    const until=value=>Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value)).toISOString() : null;
    result.guard={mediaUntil:until(currentPrivate.mediaHoldUntil),modelUntil:until(currentPrivate.hold?.retryAt),
      inFlight:Boolean(currentPrivate.inFlight),receiptsPending:(currentPrivate.receiptPending||[]).length};
    result.pendingOriginals={};
    result.originalWithNewProcessing=0;
    result.originalWithNewModelVerdict=0;
    result.byDayOfExpiry={};
  }
  for(const [key,{published}] of live)if(!prior.has(key)){
    result.addedSinceBaseline++;
    if(asOf-published>WINDOW)result.addedOutsideSevenDays++;
  }
  for(const [key,observation] of prior){
    const aged=asOf-observation.published>WINDOW;
    let outcome;
    if(a){
      const original=originalVersion(a,key,observation);
      if(original)result.baselineExactVersionMatches++;
      outcome=privateOutcome(original,b,start,asOf);
      count(result.privateOriginalOutcomes,outcome);
      if(original){
        const open=b.byToken.get(original.token)?.open, e=open?.evidence;
        if(open){
          const updated=time(e?.analyzedAt)>start;
          const changed=updated && JSON.stringify(original.open.evidence?.ai)!==JSON.stringify(e?.ai);
          if(updated)result.originalWithNewProcessing++;
          if(e?.ai&&changed)result.originalWithNewModelVerdict++;
          const reason=aged?'outsideAgeWindow':outcome==='receiptPending'?'receiptPending':
            open.reason==='version-changed'?'versionChanged':
            open.mediaRetry?.until && time(open.mediaRetry.until)>asOf?'mediaRetryWait':
            e?.aiFailure?.haltBatch?'batchHold': e?.aiError?'modelError':
            e?.retryableFailure?'mediaRetry':e?.awaitingVerification?'recheck':
            e?.aiPending?'modelPending':e?.reviewGap?'incomplete':
            e?.ai?'modelResult':e?.localDecision?'localResult':e?'evidence':'noReading';
          count(result.pendingOriginals,reason);
          if(!aged)count(result.byDayOfExpiry,new Date(observation.published+WINDOW).toISOString().slice(0,10));
        }
      }
    }
    if(live.has(key)){
      result.originalInBacklog++;
      if(aged)result.originalInBacklogOutsideSevenDays++;
      if(live.get(key).published!==observation.published)result.originalChangedTimestamp++;
      continue;
    }
    result.originalOutsideBacklog++;
    if(a)count(result.privateOutsideBacklogOutcomes,outcome);
    if(['excluded','deliveryReused','delivered','matchedPriorDelivery'].includes(outcome))
      result.originalCompletedWithProof++;
    else if(outcome==='candidateAwaitingDelivery')result.originalEvaluatedAwaitingDelivery++;
    else if(outcome==='explicitlyExpired')result.originalExplicitlyExpired++;
    else{
      result.originalOutsideBacklogWithoutTerminalProof++;
      if(aged)result.originalOutsideBacklogOutsideSevenDaysWithoutTerminalProof++;
    }
  }
  check(result.originalInBacklog+result.addedSinceBaseline===result.currentBacklog
    &&result.originalInBacklog+result.originalOutsideBacklog===result.original
    &&result.originalCompletedWithProof+result.originalEvaluatedAwaitingDelivery
      +result.originalExplicitlyExpired+result.originalOutsideBacklogWithoutTerminalProof===result.originalOutsideBacklog);
  if(a)check(sum(result.privateOriginalOutcomes)===result.original&&sum(result.privateOutsideBacklogOutcomes)===result.originalOutsideBacklog);
  return result;
}
