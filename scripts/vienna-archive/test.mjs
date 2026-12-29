import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {plan,compare} from './compare.mjs';
import {discoveryContentHash,loadDiscoveryState,saveDiscoveryState} from '../../scraper/discovery-work-state.js';

const sha=s=>createHash('sha256').update(s).digest('hex');
const urls=['https://first.example','https://two.example'];
const hosts=urls.map(s=>sha(new URL(s).hostname));
const targets=urls.map(s=>sha(JSON.stringify([s,'offers'])));
const meta={slot:499415,owner:'12345',attempt:'1',reservedAt:'2026-12-21T23:01:00Z'};
const row={...meta,targets:2,alreadyRecovered:1,immediatelyReservedAgain:1,stillHeld:1,laterReleased:0,
  previous:'a'.repeat(40),claim:'b'.repeat(40),next:'c'.repeat(40)};
const group={...row,count:1,reviewTargets:[targets[1]],digest:sha(JSON.stringify([hosts[1]]))};
const before={lastSlot:meta.slot-1,unconfirmed:[]};
const claim={lastSlot:meta.slot,reservedAt:meta.reservedAt,unconfirmed:hosts,report:{status:'reserved'},
  reservation:{...meta,targets,version:1}};
const after={lastSlot:meta.slot+1,report:claim.report,unconfirmed:[hosts[1],hosts[0]],
  lastRecovery:{slot:meta.slot,recovered:1,uncertain:1},reservation:{slot:meta.slot+1,version:1,targets:[targets[0]]}};
const p=plan(row,group,before,claim,after);
const journal=(...indices)=>({version:1,slot:row.slot,claim:discoveryContentHash(claim),
  completed:Object.fromEntries(indices.map(i=>[targets[i],{lane:'offers',url:urls[i],
    row:{status:'ok',checkedAt:'2026-12-21T23:02:00Z'}}]))});

test('the next reservation is distinct from the original hold',()=>{
  assert.equal(p.recovered.has(targets[0]),true);
  assert.throws(()=>plan(row,group,before,claim,{...after,unconfirmed:hosts}));
  assert.throws(()=>plan(row,group,before,{...claim,reservation:{...claim.reservation,attempt:'2'}},after));
  assert.throws(()=>plan(row,{...group,reviewTargets:[targets[0]]},before,claim,after));
  assert.throws(()=>plan(row,group,{...before,unconfirmed:[hosts[1]]},claim,after));
  assert.throws(()=>plan(row,group,before,{...claim,unconfirmed:[hosts[1],hosts[1]]},after));
});
test('receipts from the normal authenticated reader and empty prior sets produce counts only',t=>{
  const root=mkdtempSync(join(tmpdir(),'archive-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const key=randomBytes(32).toString('hex');
  saveDiscoveryState('vienna-websites',{completion:journal(0)},{root,key});
  const read=k=>loadDiscoveryState('vienna-websites',{root,key:k}).completion;
  assert.throws(()=>read(randomBytes(32).toString('hex')));
  const proof=read(key);
  assert.deepEqual(compare(p,[journal(),proof],proof),{earlierEntries:1,missing:0,conflicts:0,extraHeld:0});
});
test('missing and changed evidence cannot be merged or counted twice',()=>{
  const prior=journal(0,1);
  prior.completed[targets[0]].row.checkedAt='2026-12-21T23:03:00Z';
  const last=journal(0);
  assert.deepEqual(compare(p,[prior,prior],last),{earlierEntries:4,missing:1,conflicts:1,extraHeld:1});
  assert.deepEqual(last,journal(0));
  assert.throws(()=>compare(p,[prior],journal(1)));
  assert.throws(()=>compare(p,[prior],journal()));
});
test('mismatched or unverifiable proofs stop the entire comparison',()=>{
  for(const other of [{claim:'x'},{version:2},{slot:0},{binding:'z'},{neverStarted:[]},{completed:[]}])
    assert.throws(()=>compare(p,[{...journal(0),...other}],journal(0)));
  for(const other of [{lane:'websites'},{url:urls[1]},{row:{status:'ok',checkedAt:'2000-01-01'}},
    {row:{status:'deferred',checkedAt:'2026-12-21T23:02:00Z'}}]){
    const prior=journal(0);
    Object.assign(prior.completed[targets[0]],other);
    assert.throws(()=>compare(p,[prior],journal(0)));
  }
});
