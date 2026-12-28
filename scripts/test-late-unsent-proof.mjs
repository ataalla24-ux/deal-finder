import test from 'node:test';
import assert from 'node:assert/strict';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {needsSettlement} from '../scraper/discovery-archive.js';
import {failedPreparations,recoverUnsent} from './late-unsent-proof.mjs';

const source='instagram-ai';
const now=new Date('2026-12-28T21:15:00Z');
const id=r=>discoveryReceiptKey(r.key,r.version);
const checkpoint=queue=>({source,version:1,queue,outbox:[],decisions:{},receipts:{},receiptPending:[]});
const times=['2026-12-22T20:40:39.000Z','2026-12-27T12:40:44.000Z'];
function fixture(){
  const snapshots={},held=[],expectedCalls=[],calls=[];
  for(const [i,[prior,ref]] of failedPreparations.entries()){
    const batch=Array.from({length:4},(_,j)=>{
      const version=(4*i+j+1).toString(16).repeat(64);
      return {key:'post-'+i+'-'+j,version,item:{id:'ig-'+i+'-'+j},
        firstSeenAt:new Date(Date.parse(times[i])-60000).toISOString(),
        reason:'model-submitted',model:{version,status:'submitted',at:times[i]}};
    });
    // A previous reservation appearing on both sides must not count as a
    // fifth member of this interrupted batch.
    const old={...structuredClone(batch[0]),key:'older-'+i};
    snapshots[prior]=checkpoint([structuredClone(old),...batch.map(({model,...row})=>({...row,reason:'model-pending'}))]);
    snapshots[ref]=checkpoint([old,...batch]);
    for (const row of batch.slice(0,i+1)){
      held.push({...structuredClone(row),reason:'model-receipt-pending'});
      expectedCalls.push([source,row.key,row.version]);
    }
  }
  const frozen=checkpoint(held),state=structuredClone(frozen);
  const archivedVersion=(...args)=>{
    calls.push(args);
    return expectedCalls.some(([s,k,v])=>args.length===3&&args[0]===s&&args[1]===k&&args[2]===v);
  };
  return {state,frozen,snapshots,now,archivedVersion,expectedCalls,calls};
}

test('only the frozen 1 + 2 exact archived revisions are restored once, with the original proof',()=>{
  assert.deepEqual(failedPreparations.map(([, ,count])=>count),[1,2]);
  const f=fixture(),{state,frozen,snapshots,expectedCalls,calls}=f;
  const unrelated={...structuredClone(state.queue[0]),reason:'model-receipt-pending',version:'a'.repeat(64)};
  unrelated.model.version=unrelated.version;
  state.queue.unshift(unrelated);
  state.queue.reverse();
  const prior=structuredClone({frozen,snapshots}),expected=structuredClone(state);
  expected.unsentPreparations={};
  for(const [i,held] of frozen.queue.entries()){
    const [before,ref]=failedPreparations[i===0?0:1];
    const row=expected.queue.find(r=>id(r)===id(held));
    expected.unsentPreparations[id(held)]={prior:before,ref,marker:held.model,
      priorReason:'model-receipt-pending',at:now.toISOString()};
    delete row.model;
    row.reason='model-pending';
    row.updatedAt=now.toISOString();
  }
  assert.equal(recoverUnsent(f),3);
  assert.deepEqual(calls,expectedCalls);
  assert.deepEqual(state,expected);
  assert.deepEqual(state.queue.filter(needsSettlement),[unrelated]);
  assert.deepEqual({frozen,snapshots},prior);
  const replay=structuredClone(state);
  assert.equal(recoverUnsent({...f,state:replay,now:new Date(+now+60000)}),0);
  assert.deepEqual(replay,expected);
  assert.deepEqual(calls,[...expectedCalls,...expectedCalls]);
});

test('a malformed or incomplete second proof aborts before changing the first batch',()=>{
  const [prior,ref]=failedPreparations[1];
  for(const damage of [
    f=>delete f.snapshots[prior],
    f=>f.snapshots[prior].source='other',
    f=>f.snapshots[ref].queue.pop(),
    f=>f.snapshots[ref].queue[4]=structuredClone(f.snapshots[ref].queue[3]),
    f=>f.snapshots[ref].queue[4].model.at=times[0],
    f=>f.snapshots[prior].receiptPending.push(id(f.frozen.queue[2])),
    f=>f.snapshots[ref].outbox.push(f.frozen.queue[2]),
    f=>f.frozen.queue[2].firstSeenAt='2026-12-27T20:09:30.754Z',
    f=>f.frozen.queue[2].model.at=times[0],
    f=>f.frozen.queue[2].reason='candidate-handoff-pending',
    f=>f.frozen.queue[2].item.originSource='community-submission',
    f=>f.frozen.queue.push(structuredClone(f.frozen.queue[2])),
    f=>f.archivedVersion=(s,k,v)=>s===source&&f.expectedCalls.slice(0,2).some(([,a,b])=>a===k&&b===v),
  ]){
    const f=fixture();
    damage(f);
    const before=structuredClone(f.state);
    assert.throws(()=>recoverUnsent(f),/Missing preparation proof|Unexpected interrupted batch|Unproven submission|Mismatched frozen cohort/);
    assert.deepEqual(f.state,before);
  }
});

test('changed rows, prior receipts and protected community or business submissions remain untouched',()=>{
  for(const protect of [
    (s,r)=>s.receipts[id(r)]={stage:'candidate-retained'},
    (s,r)=>s.decisions[id(r)]={status:'excluded'},
    (s,r)=>s.receiptPending.push(id(r)),
    (s,r)=>s.inFlight={key:r.key,version:r.version},
    (s,r)=>s.outbox.push(structuredClone(r)),
    (s,r)=>s.queue.push(structuredClone(r)),
    (s,r)=>s.unsentPreparations={[id(r)]:{at:times[0]}},
    (s,r)=>r.reason='candidate-handoff-pending',
    (s,r)=>r.model.status='uncertain',
    (s,r)=>r.model.response={status:'completed'},
    (s,r)=>r.model.at=times[1],
    (s,r)=>r.firstSeenAt=times[1],
    (s,r)=>r.retainedCandidate={},
    (s,r)=>r.revisedCandidate={},
    (s,r)=>r.parked=true,
    (s,r)=>r.item.submissionId='some-submission',
    (s,r)=>r.item.businessSubmissionId='business-123',
    (s,r)=>r.item.submittedContent={},
    (s,r)=>r.item.originSource='community-submission',
    (s,r)=>r.item.originSource='business-submission',
    (s,r)=>r.item.id='community:12',
    (s,r)=>r.item.id='BUSINESS-23',
    (s,r)=>r.item.id='merchant_submission:34',
  ]){
    const f=fixture(),{state}=f;
    protect(state,state.queue[0]);
    const before=structuredClone(state),token=id(before.queue[0]);
    assert.equal(recoverUnsent(f),2);
    assert.deepEqual(state.queue.filter(r=>id(r)===token),before.queue.filter(r=>id(r)===token));
    assert.deepEqual(state.unsentPreparations[token],before.unsentPreparations?.[token]);
    for (const key of ['receipts','decisions','outbox','receiptPending','inFlight']) assert.deepEqual(state[key],before[key]);
  }
});
