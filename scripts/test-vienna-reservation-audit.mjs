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

import {inspectDailyJournals,replaceDailyJournal} from '../scraper/vienna-completion-history.js';
import {sealDailyCompletion} from '../scraper/vienna-daily-plan.js';
const later=new Date(+at+3600000);
const privateWork=(proof,rows=[])=>({store:{source:'vienna-websites',version:1,completion:proof},evidenceRows:()=>rows});
function nextClaim(ledger,clock=later) {
  const slot=Math.floor(+clock/3600000);
  return reserveDaily(ledger,{slot,tasks:[{url:'https://next'+slot+'.example/'}],
    localDay:'2026-12-29',report:{day:'2026-12-29'}},clock);
}
function heldPair() {
  const {claim,proof,tasks}=batch(3);
  const retryAt=new Date(+at+30*86400000).toISOString();
  recordDailyStart(proof,tasks[0],at);
  recordDailyCompletion(proof,tasks[0],{status:'deferred',checkedAt:at.toISOString(),httpStatus:429,
    dailyHostUntil:retryAt,retryAt},{});
  recordDailyStart(proof,tasks[1],new Date(+at+200));
  recordDailyCompletion(proof,tasks[1],{status:'ok',checkedAt:at.toISOString()},{});
  sealDailyCompletion(proof,claim.reservation,1);
  const current=nextClaim(claim), work=privateWork(proof);
  const counts=replaceDailyJournal(current,work.store,dailyCompletion(current),later);
  return {current,work,proof,tasks,counts};
}

test('Vienna backup can recover only a bound, joined journal, keeping the newer owner, legacy hold and long Retry-After',()=>{
  const {current,work,proof,tasks,counts}=heldPair();
  assert.equal(counts.retainedJournals,1);
  assert.ok(counts.historyBytes>0);
  assert.equal(work.store.completion.slot,current.lastSlot);
  const original=structuredClone(current);
  const recovery=inspectDailyJournals(current,work,later);
  assert.equal(recovery.counts.assigned,4);
  assert.equal(recovery.counts.unassigned,1);
  assert.equal(recovery.counts.historyRecovered,3);
  assert.deepEqual(current,original);
  assert.deepEqual(recovery.ledger.unconfirmed,[legacy,current.unconfirmed.at(-1)]);
  assert.equal(recovery.ledger.heldReservations[0].slot,current.lastSlot);
  assert.equal(mergeDaily(recovery.ledger,{}, {},new Date(+later+20*86400000))(tasks[0].url),false);
  assert.equal(mergeDaily(recovery.ledger,{}, {},later)(tasks[1].url),true);
  assert.deepEqual(inspectDailyJournals(recovery.ledger,work,later).ledger,recovery.ledger);
  const following=nextClaim(recovery.ledger,new Date(+later+3600000));
  replaceDailyJournal(following,work.store,dailyCompletion(following),later);
  assert.ok(!work.store.viennaCompletionHistory?.some(p=>p.slot===proof.slot));
});

test('aggregate observations never unlock hosts or leak an address, body, claim or key',()=>{
  const {current,work,tasks,proof}=heldPair();
  const url=tasks[1].url;
  const rows=[url,tasks[2].url+'other'].map(url=>({key:'page:'+url,item:{kind:'homepage',url,
    observedAt:later.toISOString(),content:'DO NOT PRINT'}}));
  work.evidenceRows=()=>rows;
  const recovery=inspectDailyJournals(current,work,later);
  assert.equal(recovery.counts.matchingPageObservations,1);
  assert.equal(recovery.counts.otherPageObservations,1);
  assert.equal(recovery.counts.historyRecovered,0);
  assert.strictEqual(recovery.ledger,current);
  const safe=JSON.stringify(recovery.counts);
  assert.doesNotMatch(safe,/shop|example|https|DO NOT PRINT|[a-f0-9]{64}/);
  assert.ok(Object.values(recovery.counts).every(Number.isSafeInteger));
  work.evidenceRows=()=>[];
  current.offers[url+'other']={status:'ok',checkedAt:later.toISOString()};
  assert.equal(inspectDailyJournals(current,work,later).counts.historyRecovered,0);
  delete current.offers[url+'other'];
  for(const edit of [{binding:''},{claim:'other'},{slot:proof.slot-1},{neverStarted:undefined},{started:{}},
    {started:{...proof.started,unexpected:at.toISOString()}}]) {
    work.store.viennaCompletionHistory=[{...proof,...edit}];
    assert.strictEqual(inspectDailyJournals(current,work,later).ledger,current);
  }
  work.store.viennaCompletionHistory=[proof,proof];
  assert.throws(()=>inspectDailyJournals(current,work,later),/Invalid Vienna completion history/);
});

test('no backup can replace an active version, an unknown start, or a stale public host assignment',()=>{
  const {current,work,proof}=heldPair();
  work.store.completion={...proof,completed:{},neverStarted:undefined};
  assert.strictEqual(inspectDailyJournals(current,work,later).ledger,current);
  delete work.store.completion;
  const moved=structuredClone(current);
  moved.heldReservations[0].hosts.reverse();
  assert.strictEqual(inspectDailyJournals(moved,work,later).ledger,moved);
  const unassigned={...current,heldReservations:[]};
  assert.strictEqual(inspectDailyJournals(unassigned,work,later).ledger,unassigned);
  const old=new Date(+later+31*86400000);
  assert.strictEqual(inspectDailyJournals(current,work,old).ledger,current);
  const future=nextClaim(current,old);
  const counts=replaceDailyJournal(future,work.store,dailyCompletion(future),old);
  assert.equal(counts.retainedJournals,0);
  assert.deepEqual(future.unconfirmed.slice(0,-1),current.unconfirmed);
});

test('Vienna backup budget never truncates the active journal, evicts unresolved pages or alters public holds',()=>{
  const {current,work,proof}=heldPair();
  const data=structuredClone(current);
  work.store.queue=[{item:{content:'unresolved'}}];
  proof.completed[Object.keys(proof.completed)[0]].row.test='x'.repeat(1024*1024);
  delete work.store.viennaCompletionHistory;
  work.store.completion=proof;
  const primary=dailyCompletion(current);
  const counts=replaceDailyJournal(current,work.store,primary,later);
  assert.equal(counts.historyLimited,1);
  assert.equal(counts.retainedJournals,0);
  assert.strictEqual(work.store.completion,primary);
  assert.deepEqual(work.store.queue,[{item:{content:'unresolved'}}]);
  assert.deepEqual(current,data);
  assert.throws(()=>replaceDailyJournal(current,work.store,{...primary,binding:'wrong'},later),/Invalid Vienna journal rollover/);
  assert.throws(()=>inspectDailyJournals(current,{...work,store:{...work.store,source:'other'}},later),/Invalid Vienna private state/);
});

test('historical task diagnostics are order-checked and observational only, including the no-target era',async()=>{
  const {historicalObservationCounts}=await import('./vienna-hold-review.mjs');
  const {ledger,claim,tasks}=batch(2);
  const old=legacy,ids=claim.unconfirmed.slice(1);
  const g={slot:claim.lastSlot,reservedAt:claim.reservedAt,count:2,digest:hash(JSON.stringify(ids)),targets:2,
    claim:'a'.repeat(40),previous:'b'.repeat(40),next:'c'.repeat(40),reviewTargets:[...claim.reservation.targets]};
  const lookup=key=>key===g.claim?claim:key===g.previous?{...ledger,lastSlot:g.slot-1}:{...claim,lastSlot:g.slot+1};
  const known={version:1,unconfirmed:ids};
  assert.equal(historicalHolds(known,[g],lookup).size,2);
  assert.throws(()=>historicalHolds(known,[{...g,reviewTargets:[...g.reviewTargets].reverse()}],lookup),/Inconsistent/);
  const prior={...g,slot:g.slot-1,reservedAt:new Date(+at-3600000).toISOString(),count:1,
    targets:0,digest:hash(JSON.stringify([old])),reviewTargets:undefined};
  const unbound={version:1,unconfirmed:[old,...ids]};
  const row=(url,clock,kind='homepage')=>({key:'page:'+url,item:{url,observedAt:clock,kind}});
  const rows=[row('https://legacy.example/',prior.reservedAt),row(tasks[0].url,at),row(tasks[0].url,at),
    row(tasks[1].url,at,'offer'),row(tasks[0].url,later),row('https://legacy.example/',new Date(+later+1000))];
  const before=structuredClone(unbound);
  assert.deepEqual(historicalObservationCounts(unbound,rows,later,[prior,g]),{
    unassignedWithHistory:3,sameHourHostHints:3,sameHourTaskHints:1,sameHourLegacyHints:1,laterHostHints:1});
  assert.deepEqual(unbound,before);
  assert.equal(historicalObservationCounts(claim,rows,later,[prior,g]).sameHourTaskHints,0);
  assert.equal(historicalObservationCounts({...unbound,unconfirmed:[old,...ids.reverse()]},rows,later,[prior,g]).sameHourTaskHints,0);
});

test('private journal backups use the existing authenticated state, and a wrong key cannot read or replace them',async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {randomBytes}=await import('node:crypto');
  const {saveDiscoveryState,loadDiscoveryState}=await import('../scraper/discovery-work-state.js');
  const root=mkdtempSync(join(tmpdir(),'vienna-backup-audit-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const options={root,key:randomBytes(32).toString('hex')};
  const {current,work}=heldPair();
  const state={...work.store,queue:[],outbox:[],decisions:{},receipts:{}};
  saveDiscoveryState('vienna-websites',state,options);
  const wrong={...options,key:randomBytes(32).toString('hex')};
  assert.throws(()=>loadDiscoveryState('vienna-websites',wrong));
  assert.throws(()=>saveDiscoveryState('vienna-websites',{...state,viennaCompletionHistory:[]},wrong));
  const result=loadDiscoveryState('vienna-websites',options);
  assert.deepEqual(result,state);
  assert.equal(inspectDailyJournals(current,{...work,store:result},later).counts.historyRecovered,3);
});
