import test from 'node:test';
import assert from 'node:assert/strict';
import {newlyApprovedFeedRows,verifySlackApprovalPublic} from './verify-slack-approval-public.mjs';

const hitomi = {id:'hitomi-fixture',title:'1+1 Lachsmaki',brand:'Hitomi Naschmarkt',photoUrl:'https://freefinder.at/photo.jpg',
  approvedAt:'2026-12-03T17:00:00Z',pipelineLifecycle:{manualDecision:'approved'}};
const other = {...hitomi,id:'already-live'};
test('only new committed human approvals require public readback', () => {
  assert.deepEqual(newlyApprovedFeedRows([other],[other,hitomi,{id:'discovered-only'}]),[hitomi]);
});
test('a late Pages deployment is checked without extra API calls or accepting an outdated offer', async () => {
  for (const publishedAt of [89_000, Infinity]) {
    let ms = 0, calls = 0;
    const result = await verifySlackApprovalPublic([hitomi], {attempts: 50, clock:()=>ms, wait: async delay => { ms += delay; },
      request: async () => {
        calls++;
        return Response.json({deals: [ms >= publishedAt ? hitomi : {...hitomi, title:'Stale'}]});
      }});
    assert.equal(result.confirmed, Number.isFinite(publishedAt) ? 1 : 0);
    assert.equal(calls, 8);
    // ms already includes the elapsed time at each probe. Reserve the full final timeout.
    assert.ok(ms + 6000 < 180_000);
  }
});
test('retries transport errors and old feed; accepts newer feed containing the exact offer', async () => {
  const requests = [];
  const result = await verifySlackApprovalPublic([hitomi],{wait:async()=>{},request:async url=>{
    requests.push(String(url));
    if(requests.length===1) throw Error('Network');
    return Response.json({deals:requests.length===2?[other]:[other,hitomi]});
  }});
  assert.equal(new Set(requests).size,3);
  assert.deepEqual(result,{status:'publicly-confirmed',expected:1,confirmed:1});
});
test('the same ID with an older photo is not a successful publication; an empty batch does not fetch', async () => {
  const result = await verifySlackApprovalPublic([hitomi],{attempts:2,wait:async()=>{},
    request:async()=>Response.json({deals:[{...hitomi,photoUrl:'old'}]})});
  assert.equal(result.status,'not-yet-publicly-confirmed');
  let requests=0;
  assert.equal((await verifySlackApprovalPublic([],{request:async()=>{requests++;}})).status,'no-new-approval');
  assert.equal(requests,0);
});

test('a concurrent newer map deployment can finish in 160 seconds within the same request and wall budgets', async () => {
  for (const duration of [200,6000]) {
    let ms=0, calls=0;
    const result=await verifySlackApprovalPublic([hitomi],{clock:()=>ms,wait:async delay=>{ms+=delay;},
      request:async()=>{calls++; const ready=ms>=160000; ms+=duration;
        return Response.json({deals:ready?[hitomi]:[]});}});
    assert.equal(result.confirmed,1);
    assert.equal(calls,8);
    assert.ok(ms<180000);
  }
});
