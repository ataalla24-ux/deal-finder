import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {reconcile,verifyDispatch} from './reconcile-confirmed-slack-receipt.mjs';
import {historicalGraphRecord} from '../scraper/instagram-media-checkpoint.js';
import {discoveryCandidateHash,discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';
import {discoveryContentHash as hash,discoveryReceiptKey,loadDiscoveryState,saveDiscoveryState} from '../scraper/discovery-work-state.js';

// The repair workflow fetches both pinned commits before running this test.
// The Git inputs are real. No test reads a private checkpoint or uses its key.
const source='meta-instagram',ts='1798587232.390659',rootDir=fileURLToPath(new URL('../',import.meta.url));
process.env.DISCOVERY_STATE_KEY=randomBytes(32).toString('hex');
globalThis.fetch=async()=>assert.fail('offline replay only');
function history(sha,file) {
  return JSON.parse(execFileSync('git',['show',sha+':'+file],{cwd:rootDir,stdio:'pipe',maxBuffer:40*1024*1024,
    env:{PATH:process.env.PATH,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1'}}));
}
function fixture(t,input) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'test-receipt-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const docs=path.join(root,'docs'),selection=path.join(docs,'deals-pending-meta-instagram.json');
  fs.mkdirSync(docs);
  const select=deals=>fs.writeFileSync(selection,JSON.stringify({deals}));
  select([input]);
  const {key,version}=historicalGraphRecord({item:{id:input.evidence.mediaId,caption:input.caption,permalink:input.url}});
  const at=input.discoveredAt,token=discoveryReceiptKey(key,version);
  const row={key,version,firstSeenAt:at,lastSeenAt:at,reviewedAt:at,at,
    reason:'verified-candidate',status:'candidate',deal:input};
  const frozen={version:1,source,queue:[{key:'other',version:hash(1)}],outbox:[row],receipts:{},decisions:{},
    updatedAt:at,counts:{opening:2,added:0,received:0,repeated:0,closed:0,pending:1,awaitingDelivery:1}};
  const save=state=>saveDiscoveryState(source,state,{root});
  const load=()=>loadDiscoveryState(source,{root});
  save(frozen);
  const original=path.join(root,'historical');
  saveDiscoveryState(source,frozen,{root:original});
  const run=()=>reconcile(root,original);
  const unchanged=async (fn=run,status)=>{
    const digest=hash(load());
    if(status)assert.equal(await fn(),status);
    else await assert.rejects(fn,/unverified-receipt/);
    assert.equal(hash(load()),digest);
  };
  return {root,docs,select,frozen,row,token,load,save,run,unchanged};
}

test('replays the pinned original, graph evidence, validation, sent card and feedback offline',async()=>{
  const {input,projection}=await verifyDispatch();
  assert.equal(projection.slackTs,ts);
  assert.equal(discoveryCandidateHash(input),'d4ed43a3edd2640f8bf58641de1d89cb2e3d794a6515cc31eebcdbf0b0c0ecac');
  for(const [name,change] of [
    ['deals-pending-meta-instagram',d=>d.deals.find(r=>r.id===input.id).title+='!'],
    ['deals-pending-meta-instagram',d=>d.deals.push({...input,id:'other'})],
    ['deals-pending-all',d=>d.deals.find(r=>r.id===input.id).slackThreadTs=ts],
    ['deal-review-feedback',d=>d.events.find(r=>r.dealId===input.id).slackTs='1798587232.390658'],
    ['deal-review-feedback',d=>d.events.push(d.events.find(r=>r.dealId===input.id))],
    ['deal-validity-report',d=>d.runProvenance.runAttempt='2'],
    ['deal-validity-report',d=>d.allowed.find(r=>r.id===input.id).urlStatus='HTTP 404'],
    ['instagram-graph-post-evidence',d=>d.posts.find(p=>p.url===input.url).caption+='!'],
    ['slack-seen-posts',d=>d.seenAtByKey={}],
  ]) {
    await assert.rejects(verifyDispatch((sha,file)=>{
      const data=history(sha,file);
      if(file==='docs/'+name+'.json')change(data);
      return data;
    }),/unverified-receipt/);
  }
});

test('one encrypted receipt, exact timestamp, no public writes even after the aggregate rolled forward',async t=>{
  const {input}=await verifyDispatch();
  const f=fixture(t,input);
  const rolled=path.join(f.docs,'deals-pending-all.json');
  fs.writeFileSync(rolled,JSON.stringify({deals:[{id:'later'}]}));
  const publicSnapshot=()=>hash(fs.readdirSync(f.docs).sort().map(name=>[name,fs.readFileSync(path.join(f.docs,name),'utf8')]));
  const before=publicSnapshot();
  assert.equal(await f.run(),'reconciled');
  const next=f.load(),receipt=next.receipts[f.token];
  assert.ok(discoveryDeliveryReceipt(f.token,receipt));
  assert.equal(receipt.slackTs,ts);
  assert.equal(receipt.at,'2026-12-29T23:33:52.390Z');
  assert.equal(receipt.stage,'slack-delivered');
  assert.equal(receipt.candidateHash,discoveryCandidateHash(input));
  assert.equal(hash(next),hash({...f.frozen,receipts:{[f.token]:receipt},outbox:[],
    counts:{...f.frozen.counts,closed:1,awaitingDelivery:0}}));
  await f.unchanged(f.run,'already-confirmed');
  assert.equal(publicSnapshot(),before);
  const version=hash('mismatched');
  f.save({...next,receipts:{[discoveryReceiptKey(receipt.key,version)]:{...receipt,version}}});
  await f.unchanged();
  receipt.slackTs='1798587232.390658';
  f.save(next);
  await f.unchanged();
});

test('no pending entry, different public terms, changed encrypted terms or version stay open',async t=>{
  const {input}=await verifyDispatch();
  const f=fixture(t,input);
  const other={...input,validUntil:'2027-01-01'};
  for(const deals of [[],[other]]) {
    f.select(deals);
    await f.unchanged(f.run,'not-pending');
  }
  f.select([input]);
  for(const rows of [[],[{...f.row,deal:other}],[{...f.row,version:hash('new revision')}],[{...f.row,key:hash('wrong key')}]]){
    f.save({...f.frozen,outbox:rows});
    await f.unchanged(f.run,'not-pending');
  }
});

test('rejects duplicate drafts, conflicting work, substituted source key and a broken encrypted state',async t=>{
  const {input}=await verifyDispatch();
  const f=fixture(t,input);
  f.select([input,input]);
  await f.unchanged();
  f.select([input]);
  for(const conflict of [{outbox:[f.row,f.row]},{queue:[f.row]},{receiptPending:[f.token]},
    {receipts:{[f.token]:{...f.row,stage:'candidate-retained'}}}]) {
    f.save({...f.frozen,...conflict});
    await f.unchanged();
  }
  f.save(f.frozen);
  const key=process.env.DISCOVERY_STATE_KEY;
  try {
    process.env.DISCOVERY_STATE_KEY=randomBytes(32).toString('hex');
    await assert.rejects(f.run,/invalid-discovery-state/);
  } finally {process.env.DISCOVERY_STATE_KEY=key;}
  assert.equal(hash(f.load()),hash(f.frozen));
});
