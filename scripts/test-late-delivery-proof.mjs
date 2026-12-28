import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {discoveryCandidateHash,discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';
import {discoveryReceiptKey,discoveryContentHash as hash} from '../scraper/discovery-work-state.js';
import {historicalGraphRecord} from '../scraper/instagram-media-checkpoint.js';
import {reconcileDeliveries} from './late-delivery-proof.mjs';
const now=new Date('2026-12-28T20:45:00Z');
const token=r=>discoveryReceiptKey(r.key,r.version);
const file=new URL('./late-delivery-proof.mjs',import.meta.url);
const code=fs.readFileSync(file,'utf8');
const refs=[...code.matchAll(/\['([a-f0-9]{40})',/g)].map(m=>m[1]);
assert.equal(refs.length,3);
const modes=['retainedCandidate','retainedCandidate','revisedCandidate'];
function mock(i) {
  const extracted='2026-12-23T09:00:00.000Z',sent='2026-12-23T09:30:00.000Z';
  const d={id:'meta-ig-'+(100+i),title:'Kaffee gratis',location:'Wien',brand:'Test',originSource:'Meta Instagram',
    description:'Gültig heute',url:'https://www.instagram.com/p/TEST'+i+'/',category:'food',source:'Instagram',
    discoveredAt:extracted,pubDate:'2026-12-22T08:00:00.000Z',
    pipelineLifecycle:{stage:'extracted',extractedAt:extracted,discoveredAt:extracted}};
  const q={...d,slackTs:(Date.parse(sent)/1000)+'.12345'+i,slackThreadTs:'1798011000.000000',
    pipelineLifecycle:{...d.pipelineLifecycle,stage:'slack-sent',validatorPassedAt:extracted,slackSentAt:sent}};
  const e={...q,dealId:d.id,socialFoodReview:false,slackSentAt:sent};
  return {ref:refs[i],drafts:[d],queue:[q],feedback:[e]};
}
const mocks=refs.map((_,i)=>mock(i));
const fixturePins=mocks.map(({ref,drafts:[d],queue:[q],feedback:[e]},i)=>
  [ref,hash(d),discoveryCandidateHash(d),hash([q,e]),modes[i]]);
// Test-only, in-memory module copy. The production function exposes no
// caller-controlled allowlist. No credentials, writes, network or Git reads.
const testCode=code.replace(/const pins=\[[\s\S]*?\n\];/,'const pins='+JSON.stringify(fixturePins)+';')
  .replace(/from '(\.\.\/scraper\/[^']+)'/g,(_,name)=>"from '"+new URL(name,file).href+"'");
const run=(await import('data:text/javascript;base64,'+Buffer.from(testCode).toString('base64'))).reconcileDeliveries;

function fixture(list=mocks) {
  const s={source:'meta-instagram',version:1,queue:[],outbox:[],decisions:{},receipts:{},receiptPending:[]};
  const history=structuredClone(list),events=[];
  for(const [i,h] of history.entries()){
    const raw=h.drafts.find(d=>h.queue.some(q=>d.id===q.id) && (list===mocks || expected[i]===hash(d)));
    assert.ok(raw);
    const e=h.feedback.find(e=>e.dealId===raw.id);
    events.push({...e,decision:'approved',publicationStatus:'published'});
    const obs=historicalGraphRecord({item:{id:raw.id.slice(8),permalink:raw.url,timestamp:raw.pubDate,media_type:'IMAGE',caption:raw.description},context:{}});
    const rec={...obs,firstSeenAt:raw.discoveredAt,lastSeenAt:'2026-12-28T19:00:00.000Z',status:'open'};
    const deal=structuredClone(raw);
    if(i===2) {
      rec.reason='candidate-handoff-pending';
      const original=discoveryCandidateHash(raw);
      deal.discoveredAt=deal.pipelineLifecycle.discoveredAt=deal.pipelineLifecycle.extractedAt='2026-12-28T19:00:00.000Z';
      rec.revisedCandidate={deal,candidateHash:discoveryCandidateHash(deal)};
      s.receipts[token(rec)]={key:obs.key,version:obs.version,stage:'slack-delivered',at:e.slackSentAt,slackTs:e.slackTs,candidateHash:original};
    } else {
      rec.reason='media-or-evidence-missing';
      rec.retainedCandidate={key:obs.key,version:obs.version,deal,candidateHash:discoveryCandidateHash(deal)};
    }
    s.queue.push(rec);
  }
  return {state:s,frozen:structuredClone(s),history,events,now};
}
function verify(fn,input){
  const before=structuredClone(input),{state:s}=input;
  assert.equal(fn(input),3);
  assert.equal(s.queue.length,0);
  assert.equal(Object.keys(s.decisions).length,3);
  for(const original of before.state.queue){
    const t=token(original);
    assert.ok(discoveryDeliveryReceipt(t,s.receipts[t]));
    assert.equal(s.decisions[t].status,'handed-off');
    assert.deepEqual(s.lateDeliveryEvidence[t].row,original);
    if(original.retainedCandidate)assert.ok(s.receipts[t].verifiedCandidateHash);
    else assert.deepEqual(s.receipts[t],before.state.receipts[t]);
  }
  for(const key of ['events','history','frozen'])assert.deepEqual(input[key],before[key]);
  const done=structuredClone(s);assert.equal(fn(input),0);assert.deepEqual(s,done);
}
test('three exact deliveries, decisions independent, no replay',()=>verify(run,fixture()));
test('production pins reject synthetic evidence',()=>assert.equal(reconcileDeliveries(fixture()),0));
for(const [name,index,mutate] of [
  ['different price',0,x=>{const d=x.state.queue[0].retainedCandidate;d.deal.price=99;d.candidateHash=discoveryCandidateHash(d.deal)}],
  ['missing historical proof',0,x=>x.history[0].feedback=[]],
  ['changed historical sent card',0,x=>x.history[0].queue[0].location='changed'],
  ['changed current message',1,x=>x.events[1].slackTs=x.events[0].slackTs+'1'],
  ['duplicate feedback',1,x=>x.events.push(x.events[1])],
  ['new source revision',1,x=>x.state.queue[1].item.caption='new'],
  ['pending model',1,x=>x.state.receiptPending.push(token(x.state.queue[1]))],
  ['frozen unrelated',1,x=>x.frozen.queue[1].key='other'],
  ['concurrent output',1,x=>x.state.outbox.push(x.state.queue[1])],
  ['clocks not bound',2,x=>x.state.queue[2].revisedCandidate.deal.discoveredAt=now.toISOString()],
  ['receipt missing',2,x=>x.state.receipts={}],
  ['delivery time changed',2,x=>x.state.receipts[token(x.state.queue[2])].at=now.toISOString()],
  ['wrong original',2,x=>x.state.receipts[token(x.state.queue[2])].candidateHash='9'.repeat(64)],
  ['changed branch',2,x=>{const d=x.state.queue[2].revisedCandidate;d.deal.location='Graz';d.candidateHash=discoveryCandidateHash(d.deal)}],
]){
  test('preserve unmatched row: '+name,()=>{
    const x=fixture();mutate(x);const before=structuredClone(x.state.queue[index]);
    assert.equal(run(x),2);assert.deepEqual(x.state.queue,[before]);assert.equal(x.state.decisions[token(before)],undefined);
  });
}
const expected=[...code.matchAll(/\['[a-f0-9]{40}',\s*'([a-f0-9]{64})'/g)].map(m=>m[1]);
if(process.env.PROOF_ROOT) test('pinned real transport snapshots in the offline proof runner',()=>{
  const read=(i,n)=>JSON.parse(fs.readFileSync(path.join(process.env.PROOF_ROOT,'abc'[i],'docs',n+'.json'),'utf8'));
  const history=refs.map((ref,i)=>({ref,drafts:read(i,'deals-pending-meta-instagram').deals,
    queue:read(i,'deals-pending-all').deals,feedback:read(i,'deal-review-feedback').events}));
  verify(reconcileDeliveries,fixture(history));
});
