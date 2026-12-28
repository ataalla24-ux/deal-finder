// Historical repairs require a failure in beforeBatch, never a timeout or
// failed result checkpoint. Both jobs stopped at the forced Git publication
// BEFORE the OpenAI transport. The final save preserved the submitted marker.
import {isDeepStrictEqual as same} from 'node:util';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';

export const failedPreparations=Object.freeze([
  // Run 51164164835, job 158017390815, Dec 22
  ['1b4e201c550a02983c91e6737b6a64f301306ccd','673cd1192b31ecaffb356a5e987f46e402b384e3',1],
  // Run 52109795282, job 161130051098, Dec 27
  ['0d50f5bf5a4fd71a7aa64e1ed6cd2fc6116d6036','5c23798295ad6a247dbf456634cbcca3b06e55b6',2],
]);
import {needsSettlement} from '../scraper/discovery-archive.js';
const cutoff=Date.parse('2026-12-28T20:09:30.753Z')-86400000;
const id=r=>discoveryReceiptKey(r.key,r.version);
function sole(s,t){
  if(s.source!=='instagram-ai'||s.version!==1||s.receipts?.[t]||s.decisions?.[t]
      ||s.receiptPending?.includes(t)||(s.inFlight&&id(s.inFlight)===t)
      ||s.outbox.some(r=>id(r)===t))return;
  const rows=s.queue.filter(r=>id(r)===t);
  if(rows.length!==1)return;
  const r=rows[0];
  if(r.deal||r.revisedCandidate||r.retainedCandidate||r.parked||r.parkedCandidateHash
      ||needsSettlement({...r,reason:'',model:undefined})
      ||r.model?.status!=='submitted'||r.version!==r.model.version
      ||!Number.isFinite(Date.parse(r.model.at))||!same(Object.keys(r.model).sort(),['at','status','version']))return;
  return r;
}
export function recoverUnsent({state,frozen,snapshots,now,archivedVersion}) {
  const planned=new Map();
  for(const [prior,ref,expected] of failedPreparations){
    const pre=snapshots[prior],post=snapshots[ref];
    if(!pre||!post||pre.source!=='instagram-ai'||pre.version!==1)throw Error('Missing preparation proof');
    const before=new Set([...pre.queue.filter(r=>r.model),...pre.outbox,...(pre.inFlight?[pre.inFlight]:[])].map(id));
    const batch=post.queue.filter(r=>r.model?.status==='submitted'&&r.reason==='model-submitted'&&!before.has(id(r)));
    if(batch.length!==4 || new Set(batch.map(id)).size!==4 || new Set(batch.map(r=>r.model.at)).size!==1)
      throw Error('Unexpected interrupted batch');
    let verified=0;
    for(const submitted of batch) {
      const t=id(submitted), original=sole(frozen,t);
      if(!original||original.reason!=='model-receipt-pending'||!(Date.parse(original.firstSeenAt)<=cutoff))continue;
      if(sole(post,t)!==submitted||pre.receipts?.[t]||pre.decisions?.[t]||pre.receiptPending?.includes(t)
          ||!same(original.model,submitted.model)||!archivedVersion('instagram-ai',original.key,original.version))throw Error('Unproven submission');
      verified++;
      const r=sole(state,t);
      if(!r||r.reason!=='model-receipt-pending'||!same(r.model,original.model)
          ||r.firstSeenAt!==original.firstSeenAt||state.unsentPreparations?.[t])continue;
      if(planned.has(t))throw Error('Conflicting proof');
      planned.set(t,{r,prior,ref});
    }
    if(verified!==expected)throw Error('Mismatched frozen cohort');
  }
  for(const [t,{r,prior,ref}] of planned) {
    // Preserve immutable provenance. These rows already passed the one-time
    // triage filter. This does not claim an AI decision or authorize a retry.
    state.unsentPreparations??={};
    state.unsentPreparations[t]={prior,ref,marker:r.model,priorReason:r.reason,at:now.toISOString()};
    delete r.model;
    r.reason='model-pending';
    r.updatedAt=now.toISOString();
  }
  return planned.size;
}
