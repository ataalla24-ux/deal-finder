import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {historicalHolds} from './vienna-hold-review.mjs';
import {joinedDailyRecovery} from './vienna-daily.mjs';
import {reserveDaily,recordDailyStart,dailyCompletion,recordDailyCompletion,interruptedCompletion,
  recoverDailyCompletion,mergeDaily,assertViennaTransition} from '../scraper/vienna-daily-plan.js';
const at=new Date('2026-12-29T11:01:00Z');
const hash=s=>createHash('sha256').update(s).digest('hex');
const legacy=hash('legacy.example');
function batch(n=9) {
  const ledger={version:1,websites:{},offers:{},unconfirmed:[legacy]};
  const tasks=Array.from({length:n},(_,i)=>({url:'https://shop'+i+'.example/'}));
  const plan={tasks,localDay:'2026-12-29',slot:Math.floor(+at/3600000),report:{day:'2026-12-29'}};
  const claim=reserveDaily(ledger,plan,at);
  const proof=dailyCompletion(claim);
  return {ledger,tasks,claim,proof};
}
test('interruption fallback only returns the untouched suffix, despite simultaneous 429, completion and parse loss',()=>{
  const {tasks,claim,proof}=batch();
  for(const task of tasks.slice(0,4))recordDailyStart(proof,task,at);
  const until=new Date(+at+86400000*31).toISOString();
  recordDailyCompletion(proof,tasks[0],{status:'deferred',checkedAt:at.toISOString(),httpStatus:429,
    dailyHostUntil:until,retryAt:until},{});
  recordDailyCompletion(proof,tasks[1],{status:'ok',checkedAt:at.toISOString()},{});
  let result;
  assert.throws(()=>joinedDailyRecovery(claim,proof,4,at,{
    save(){throw Error('unavailable');},publish:v=>{result=v;}}),/unavailable/);
  assert.deepEqual(result.unconfirmed,claim.unconfirmed.slice(0,5));
  assert.deepEqual(result.websites,{});
  assert.equal(mergeDaily(result,{}, {},at)(tasks[4].url),true);
  assert.equal(mergeDaily(result,{}, {},at)(tasks[0].url),false);
  const next=interruptedCompletion(claim,proof,proof,4);
  const saved=recoverDailyCompletion(result,next,at);
  assert.equal(mergeDaily(saved,{}, {},new Date(+at+15*86400000))(tasks[0].url),false);
  assert.equal(mergeDaily(saved,{}, {},at)(tasks[1].url),true);
  assert.equal(mergeDaily(saved,{}, {},at)(tasks[3].url),false);
  assert.equal(saved.unconfirmed[0],legacy);
  assert.equal(recoverDailyCompletion(saved,next,at),saved);
});
test('mismatched cursor, mismatched claim and rejected publication cannot remove reservations',()=>{
  const {tasks,claim,proof}=batch();
  recordDailyStart(proof,tasks[0],at);
  let calls=0;
  const before=structuredClone(claim);
  const ops={save:()=>calls++,publish:()=>{calls++;throw Error('conflict');},warn:()=>calls++};
  for(const bad of [{claim:'x'}, {binding:'x'},{started:{}},{slot:proof.slot+1}])
    assert.throws(()=>joinedDailyRecovery(claim,{...proof,...bad},1,at,ops));
  assert.throws(()=>joinedDailyRecovery(claim,proof,2,at,ops));
  assert.equal(calls,0);
  joinedDailyRecovery(claim,proof,1,at,ops);
  assert.equal(calls,3);
  assert.deepEqual(claim,before);
  assert.throws(()=>joinedDailyRecovery(claim,proof,1,at,{...ops,save(){throw Error();}}),/not persisted/);
});
test('all-started pool cannot claim a suffix and unassigned IDs may never be swapped or dropped',()=>{
  const {ledger,claim,tasks,proof}=batch(1);
  recordDailyStart(proof,tasks[0],at);
  joinedDailyRecovery(claim,proof,1,at,{save:assert.fail,publish:assert.fail});
  assertViennaTransition(ledger,claim);
  for(const unconfirmed of [[],[hash('other.at')],[legacy,legacy]])assert.throws(
    ()=>assertViennaTransition(ledger,{...ledger,unconfirmed}));
});
test('history checks ordered IDs, differences, predecessor and successor, never grants admission',()=>{
  const {claim,ledger}=batch(2);
  const ids=claim.unconfirmed.slice(1);
  const g={slot:claim.lastSlot,reservedAt:claim.reservedAt,count:2,digest:hash(JSON.stringify(ids)),targets:2,
    claim:'a'.repeat(40),previous:'b'.repeat(40),next:'c'.repeat(40)};
  const lookup=key=>key===g.claim?claim:key===g.previous?{...ledger,lastSlot:g.slot-1}:{...claim,lastSlot:g.slot+1};
  const current={...ledger,unconfirmed:ids};
  assert.equal(historicalHolds(current,[g],lookup).size,2);
  assert.equal(historicalHolds({...current,unconfirmed:ids.toReversed()},[g]).size,0);
  assert.throws(()=>historicalHolds(current,[g],k=>k===g.next?ledger:lookup(k)));
  assert.throws(()=>historicalHolds(current,[g],k=>k===g.previous?current:lookup(k)));
  assert.equal(mergeDaily(current,{}, {},at)('https://shop1.example/'),false);
});
