import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {historicalJSON,verifyPowerDispatch,reconcilePower} from './reconcile-power-slack-receipt.mjs';
import {collectorState} from '../scraper/discovery-collector-state.js';
import {powerDiscoveryWork} from '../scraper/power-discovery-work.js';
import {discoveryContentHash as hash,loadDiscoveryState,saveDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {discoveryCandidateHash,discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';

process.env.DISCOVERY_STATE_KEY=randomBytes(32).toString('hex');
globalThis.fetch=async()=>assert.fail('offline only');
const {input}=verifyPowerDispatch();
const siblings=historicalJSON('5f3a90927f842b00eff6489da17bc914b298cf62:docs/deals-pending-power.json')
  .deals.filter(d=>d.url===input.url);
const target=r=>r.deal.id===input.id;
const source='power',ts='1798588849.601279';

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'power-confirmed-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const archive=path.join(root,'original'),docs=path.join(root,'docs');
  fs.mkdirSync(docs);
  const select=deals=>fs.writeFileSync(path.join(docs,'deals-pending-power.json'),JSON.stringify({deals}));
  select(siblings);
  // Build the real split and version bindings with a disposable key. Neither
  // a raw page nor any production decryption key is needed for this test.
  const now=new Date('2026-12-29T22:41:52.350Z'),state=collectorState(source,null,{now});
  const work=powerDiscoveryWork({state,now});
  const observation=work.received({url:input.url,source:{name:input.source},
    response:{status:200,html:'offline fixture',browserFallback:true}});
  work.processed({observation,status:'parsed',deals:siblings});
  saveDiscoveryState(source,state.store,{root:archive});
  const save=s=>saveDiscoveryState(source,s,{root});
  save(state.store);
  const load=()=>loadDiscoveryState(source,{root});
  const run=()=>reconcilePower(root,archive);
  const unchanged=status=>{
    const prior=hash(load());
    if(status)assert.equal(run(),status);
    else assert.throws(run,/unverified-power-receipt/);
    assert.equal(hash(load()),prior);
  };
  return {docs,run,unchanged,save,load,select};
}

test('replays the exact original, validation, sent preview and feedback without a provider',()=>{
  assert.equal(verifyPowerDispatch().sent.toISOString(),'2026-12-30T00:00:49.646Z');
  for(const [name,mutate] of [
    ['deals-pending-power',d=>d.deals.find(r=>r.id===input.id).title+='!'],
    ['deals-pending-all',d=>d.deals.find(r=>r.id===input.id).pendingDealImage.sentAt=input.discoveredAt],
    ['deals-pending-all',d=>d.deals.find(r=>r.id===input.id).slackThreadTs=ts],
    ['deal-review-feedback',d=>d.events.push(d.events.find(r=>r.dealId===input.id))],
    ['deal-review-feedback',d=>d.events.find(r=>r.dealId===input.id).slackTs='1798588849.601278'],
    ['deal-validity-report',d=>d.runProvenance.runAttempt='2'],
    ['deal-validity-report',d=>d.allowed.find(r=>r.id===input.id).reasons.push('blocked')],
  ])assert.throws(()=>verifyPowerDispatch(ref=>{
    const data=historicalJSON(ref);
    if(ref.endsWith('/'+name+'.json'))mutate(data);
    return data;
  }),/unverified-power-receipt/);
});

test('one receipt for three siblings on a shared URL, even after the aggregate changes',t=>{
  const f=fixture(t),prior=f.load(),row=prior.outbox.find(target);
  assert.equal(prior.outbox.length,3);
  assert.equal(siblings.filter(d=>d.evidence.contentHash===input.evidence.contentHash).length,2);
  fs.writeFileSync(path.join(f.docs,'deals-pending-all.json'),JSON.stringify({deals:[]}));
  const snapshot=()=>hash(fs.readdirSync(f.docs).sort().map(file=>fs.readFileSync(path.join(f.docs,file),'utf8')));
  const before=snapshot();
  assert.equal(f.run(),'reconciled');
  const next=f.load(),handle=discoveryReceiptKey(row.key,row.version),receipt=next.receipts[handle];
  assert.ok(discoveryDeliveryReceipt(handle,receipt));
  assert.equal(receipt.slackTs,ts);
  assert.equal(receipt.stage,'slack-delivered');
  assert.equal(receipt.at,'2026-12-30T00:00:49.646Z');
  assert.equal(receipt.candidateHash,discoveryCandidateHash(input));
  assert.equal(hash(receipt.parent),hash(row.parent));
  assert.equal(hash(next),hash({...prior,outbox:prior.outbox.filter(r=>!target(r)),receipts:{[handle]:receipt}}));
  f.unchanged('already-confirmed');
  assert.equal(snapshot(),before);
  receipt.slackTs='1798588849.601278';
  f.save(next);
  f.unchanged();
});

test('changes to parent, version, original evidence, public selection and duplicate rows cannot close work',t=>{
  const f=fixture(t),original=f.load();
  for(const change of [r=>r.version=hash('new version'),r=>r.parent.version=hash('new parent'),
    r=>r.item.deal.title+='!',r=>r.deal.title+='!']) {
    const state=structuredClone(original);
    change(state.outbox.find(target));
    f.save(state);
    f.unchanged('not-pending');
  }
  f.save({...original,outbox:original.outbox.filter(r=>!target(r))});
  f.unchanged('not-pending');
  f.save({...original,outbox:[...original.outbox,original.outbox.find(target)]});
  f.unchanged();
  f.save(original);
  f.select(siblings.filter(d=>d.id!==input.id));
  f.unchanged('not-pending');
  f.select([...siblings,input]);
  f.unchanged();
  const key=process.env.DISCOVERY_STATE_KEY;
  try {
    process.env.DISCOVERY_STATE_KEY=randomBytes(32).toString('hex');
    assert.throws(f.run,/invalid-discovery-state/);
  } finally {process.env.DISCOVERY_STATE_KEY=key;}
  assert.equal(hash(f.load()),hash(original));
});
