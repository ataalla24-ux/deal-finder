import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {discoveryContentHash,loadDiscoveryState,saveDiscoveryState} from '../scraper/discovery-work-state.js';
import {createGraphCheckpoint} from '../scraper/instagram-media-checkpoint.js';
import {localFailedInstagramScanIntake,failedInstagramScanIntakeRecords,recoverFailedInstagramScanIntake}
  from '../scraper/instagram-scan-intake-recovery.js';
const root=fileURLToPath(new URL('../',import.meta.url));
const plan=JSON.parse(readFileSync(join(root,'scraper/instagram-scan-intake-recovery.json'),'utf8'));
const digest=value=>createHash('sha256').update(value).digest('hex');
const now=new Date('2026-12-20T14:00:00.000Z');
const local=localFailedInstagramScanIntake(root);
const pinned={skip:local?false:'Shallow checkout: immutable failed-run snapshot is not fetched by tests.'};
const scope=local?JSON.parse(local.scan).scope:'';
const memory=(initial=null)=>{let value=structuredClone(initial);return {load:()=>structuredClone(value),save:next=>{value=structuredClone(next);}};};
const empty=()=>({version:1,source:'meta-instagram',queue:[],outbox:[],decisions:{},receipts:{}});
const force=event=>{assert.equal(event.force,true);return {published:true};};

test('repair plan binds exactly 52 opaque identities and versions to the failed run',()=>{
  const members=plan.groups.flatMap(group=>group.members);
  assert.equal(members.length,52);assert.equal(new Set(members.map(([id])=>id)).size,52);
  assert.deepEqual(plan.groups.map(group=>group.members.length),[20,20,1,11]);
  assert.ok(members.every(pair=>pair.length===2&&pair.every(value=>/^[a-f0-9]{64}$/.test(value))));
  assert.ok(plan.groups.every(group=>Date.parse(group.observedAt)>=Date.parse(plan.sourceAt)&&Date.parse(group.observedAt)<=Date.parse(plan.finishedAt)));
  assert.equal(plan.runId,'50631024839');assert.equal(plan.scan.bytes,77526903);
  assert.doesNotMatch(JSON.stringify(plan),/https?:|caption|media_url|ocrText|access_token/);
});

test('offline reader never fetches a missing object and rejects unverified remotes before fetch',()=>{
  const dir=mkdtempSync(join(tmpdir(),'ig-scan-missing-'));
  try {assert.equal(localFailedInstagramScanIntake(dir),null);
    assert.throws(()=>localFailedInstagramScanIntake(dir,{allowFetch:true}),/invalid-instagram-failed-intake-proof/);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('interrupted registration is forced durable before confirmation; tampering cannot skip it',async()=>{
  const queue=Array.from({length:52},(_,n)=>({key:digest('id'+n),version:digest('version'+n),
    historicalMedia:{source:plan.source,category:'failed-intake'}}));
  const pending={planHash:digest(JSON.stringify(plan)),rowsHash:discoveryContentHash(queue),addedKeys:queue.map(row=>row.key),added:52,existing:0};
  const store=memory({...empty(),queue,failedIntakeRegistration:pending});
  const run=publish=>recoverFailedInstagramScanIntake({store,now,scope,read:assert.fail,publish});
  await assert.rejects(run(()=>({published:false,reason:'checkpoint-interval'})),/publication-failed/);
  assert.ok(store.load().failedIntakeRegistration);assert.equal(store.load().dec20FailedIntakeRecovery,undefined);
  const altered=store.load();altered.queue[0].version='altered';store.save(altered);
  await assert.rejects(run(force),/invalid-instagram-failed-intake-proof/);
  altered.queue=queue;store.save(altered);
  const phases=[];const state=await run(event=>{phases.push(event.phase);return force(event);});
  assert.deepEqual(phases,['failed-intake-register','failed-intake-confirm']);
  assert.equal(state.dec20FailedIntakeRecovery.added,52);assert.equal(state.failedIntakeRegistration,undefined);
  assert.deepEqual(await run(assert.fail),state);
});

test('actual capture preserves exact response times and versions without importing proof or freshness',pinned,()=>{
  const rows=failedInstagramScanIntakeRecords(local,now,scope);
  assert.equal(rows.length,52);
  for(const row of rows) {
    assert.equal(row.reason,'historical-current-proof-required');assert.equal(row.historicalMedia.category,'failed-intake');
    assert.equal(row.firstSeenAt,row.lastSeenAt);assert.equal(row.mediaQueuedAt,row.firstSeenAt);
    assert.ok(Date.parse(row.item.timestamp)<=Date.parse(row.firstSeenAt));
    assert.ok(Date.parse(row.firstSeenAt)<+now);assert.equal(row.evidence,undefined);assert.equal(row.deal,undefined);
    assert.equal(row.context.sourceType,'hashtag');
  }
  assert.throws(()=>failedInstagramScanIntakeRecords(local,new Date(plan.sourceAt),scope));
  assert.throws(()=>failedInstagramScanIntakeRecords(local,now,'different-scope'));
  const changed=Buffer.from(local.report);changed[0]^=1;
  assert.throws(()=>failedInstagramScanIntakeRecords({...local,report:changed},now,scope));
});

test('any known post version, closed result, receipt or protected identity wins over recovery',pinned,async()=>{
  const rows=failedInstagramScanIntakeRecords(local,now,scope);
  const original={...empty(),queue:[{...rows[0],version:digest('newer')}],outbox:[rows[1]],
    decisions:{closed:{...rows[2],status:'excluded'}},receipts:{done:{key:rows[3].key,version:digest('other')}},
    inFlight:{key:rows[4].key,version:rows[4].version},hold:{retryAt:'2026-12-21T00:00:00Z',haltBatch:true},
    mediaHoldUntil:'2026-12-22T00:00:00Z',receiptPending:['unchanged'],mediaCache:{sentinel:{aiPending:true}}};
  const store=memory(original),current={mediaBacklog:[{item:{id:rows[5].item.id},privateWork:true}],
    acceptedSeenIds:{['meta-ig-'+rows[9].item.id]:now.toISOString()},seenIds:{['meta-ig-'+rows[10].item.id]:now.toISOString()}};
  const state=await recoverFailedInstagramScanIntake({store,now,current,scope,read:()=>local,publish:force,options:{
    blockedIds:[{id:'meta-ig-'+rows[6].item.id}],blockedUrls:[{url:rows[7].item.permalink.replace('www.instagram.com','m.instagram.com').replace('/p/','/reel/').replace(/\/$/,'')+'?utm_source=review'}],protectedDeals:[{id:'meta-ig-'+rows[8].item.id}]}});
  assert.equal(state.dec20FailedIntakeRecovery.added,44);assert.equal(state.dec20FailedIntakeRecovery.existing,8);
  for(const field of ['outbox','decisions','receipts','inFlight','hold','mediaHoldUntil','receiptPending','mediaCache'])assert.deepEqual(state[field],original[field]);
  assert.deepEqual(state.queue[0],original.queue[0]);
  assert.ok(state.queue.some(row=>row.key===rows[10].key),'failed public seenIds are not a closed private decision');
  assert.ok(state.queue.some(row=>row.key===rows[9].key),'failed public acceptedSeenIds are not durable delivery receipts');
  assert.ok(state.queue.some(row=>row.key===rows[5].key),'public privateWork marker cannot replace encrypted raw intake');
  assert.ok(!state.queue.slice(1).some(row=>[...rows.slice(0,5),...rows.slice(6,9)].some(old=>old.key===row.key)));
});

test('all recovered raw rows are encrypted, never resume as fresh media or create an outbox',pinned,async()=>{
  const dir=mkdtempSync(join(tmpdir(),'ig-scan-encrypted-'));
  try {
    const settings={root:dir,key:'10'.repeat(32)};
    const store={load:()=>loadDiscoveryState('meta-instagram',settings),save:payload=>saveDiscoveryState('meta-instagram',payload,settings)};
    const state=await recoverFailedInstagramScanIntake({store,now,scope,read:()=>local,publish:force});
    assert.equal(state.queue.length,52);assert.equal(state.outbox.length,0);assert.equal(Object.keys(state.decisions).length,0);
    const checkpoint=createGraphCheckpoint({previous:state,now,save:store.save});
    assert.equal(checkpoint.resume().backlog.length,0);assert.ok(state.queue.every(row=>checkpoint.historical(row)));
    assert.doesNotMatch(JSON.stringify(state.dec20FailedIntakeRecovery),/caption|https?:|media_url|sourceName|item/);
    assert.deepEqual(await recoverFailedInstagramScanIntake({store,now,scope,read:assert.fail,publish:assert.fail}),state);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('failed first publication leaves unconfirmed work and the retry does not reread or duplicate',pinned,async()=>{
  const store=memory();
  await assert.rejects(recoverFailedInstagramScanIntake({store,now,scope,read:()=>local,publish:()=>({published:false})}),/publication-failed/);
  assert.equal(store.load().queue.length,52);assert.equal(store.load().dec20FailedIntakeRecovery,undefined);
  const final=await recoverFailedInstagramScanIntake({store,now,scope,read:assert.fail,publish:force});
  assert.equal(final.queue.length,52);assert.equal(final.dec20FailedIntakeRecovery.added,52);
});
