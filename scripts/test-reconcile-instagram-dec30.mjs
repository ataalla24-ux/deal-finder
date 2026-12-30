import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {historicalGraphRecord} from '../scraper/instagram-media-checkpoint.js';
import {discoveryContentHash as hash,loadDiscoveryState,saveDiscoveryState} from '../scraper/discovery-work-state.js';
import {receiptSummary} from './verify-instagram-dec30-receipts.mjs';

process.env.DISCOVERY_STATE_KEY=randomBytes(32).toString('hex');
process.env.SENTRY_DISABLED='1';
process.env.FREEFINDER_DEAL_IMAGE_PILOT='1';
process.env.FREEFINDER_GENERATED_DEAL_PHOTOS='0';
globalThis.fetch=async()=>assert.fail('offline only');
const {reconcile,verifyDispatch}=await import('./reconcile-instagram-dec30.mjs');
const source='meta-instagram',rootDir=fileURLToPath(new URL('../',import.meta.url));
const history=(sha,file)=>JSON.parse(execFileSync('git',['show',sha+':'+file],{cwd:rootDir,stdio:'pipe',
  maxBuffer:64*1024*1024,env:{PATH:process.env.PATH,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1'}}));

test('four exact original messages need the original selection, approved URL checks, feedback and thread',async()=>{
  const proofs=await verifyDispatch();
  assert.equal(proofs.length,4);
  for(const [name,modify] of [
    ['deals-pending-meta-instagram',data=>{data.deals.find(q=>q.id===proofs[0].input.id).title+='!';}],
    ['deal-review-feedback',data=>{data.events.find(q=>q.slackTs===proofs[1].ts).slackThreadTs=proofs[0].ts;}],
    ['deals-pending-all',data=>{data.deals.find(q=>q.id===proofs[2].input.id).slackTs=proofs[1].ts;}],
    ['deal-validity-report',data=>{data.allowed.find(q=>q.id===proofs[3].input.id).urlStatus='HTTP 404';}],
    ['deal-validity-report',data=>{data.runProvenance.runAttempt='2';}],
  ])await assert.rejects(verifyDispatch((sha,file)=>{
    const data=history(sha,file);
    if(file==='docs/'+name+'.json')modify(data);
    return data;
  }),/unverified-dec30-receipt/);
});

test('match the authenticated origin, refuse altered drafts, save all four together and verify a no-op replay',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'test-instagram-dec30-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const root=path.join(dir,'live'),frozen=path.join(dir,'historical');
  fs.mkdirSync(path.join(root,'docs'),{recursive:true});
  const selection=path.join(root,'docs/deals-pending-meta-instagram.json');
  const proofs=await verifyDispatch();
  const deals=proofs.map(p=>p.input);
  const outbox=deals.map(deal=>{
    const ref=historicalGraphRecord({item:{id:deal.evidence.mediaId,caption:deal.caption,permalink:deal.url}});
    return {...ref,deal,status:'candidate',reason:'verified-candidate',at:deal.discoveredAt,firstSeenAt:deal.discoveredAt};
  });
  const state={version:1,source,queue:[{key:'other',version:hash(1)}],outbox,decisions:{},receipts:{},
    counts:{opening:5,added:0,received:0,repeated:0,closed:0,pending:1,awaitingDelivery:4}};
  const save=data=>saveDiscoveryState(source,data,{root});
  const load=()=>loadDiscoveryState(source,{root});
  const run=()=>reconcile(root,frozen);
  const select=items=>fs.writeFileSync(selection,JSON.stringify({deals:items}));
  saveDiscoveryState(source,state,{root:frozen});
  select(deals.slice(1));save(state);
  assert.equal(await run(),'not-pending');
  assert.equal(hash(load()),hash(state));
  select(deals);
  for(const alter of [
    r=>{r.version=hash('replacement');},r=>{r.firstSeenAt='2026-12-25T01:00:00Z';},
    r=>{r.deal.title+='!';},r=>{r.parent={key:hash('another')};},
  ]) {
    const changed=structuredClone(state);alter(changed.outbox[2]);save(changed);
    if(receiptSummary(changed).pendingExact===4)await assert.rejects(run,/unverified-dec30-receipt/);
    else assert.equal(await run(),'not-pending');
    assert.equal(hash(load()),hash(changed));
  }
  save(state);
  assert.equal(await run(),'reconciled');
  const saved=load();
  assert.equal(receiptSummary(saved).matchedReceipt,4);
  assert.equal(hash(saved),hash({...state,receipts:saved.receipts,outbox:[],counts:{...state.counts,closed:4,awaitingDelivery:0}}));
  assert.equal(await run(),'already-confirmed');
  assert.equal(hash(load()),hash(saved));
  assert.equal(hash(JSON.parse(fs.readFileSync(selection)).deals),hash(deals));
});
