import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {discoveryCandidateHash} from '../scraper/discovery-work-handoff.js';
import {discoveryContentHash as hash,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {historicalGraphRecord} from '../scraper/instagram-media-checkpoint.js';
import {receiptSummary} from './verify-instagram-dec30-receipts.mjs';

const pins=[
  ['18667398313058865','1798659902.758999','46fb739d93802e5b29864a779a32fd14cf40906eec631d4f4e3778111f0c1a64'],
  ['17917943259669905','1798659914.130279','2771acaaa0d69405a5c55eedc7e4d060cd485710176ced261a7cf6e1ed31f03e'],
  ['18127416269069869','1798659924.334089','7443c671cd3ea0f940e90cb9d798e0935eca9b50270205bba5c663126e13c876'],
  ['18220479031361844','1798659948.047329','613660cf1e1298de15340bff0c354dfce06b9cbdc9cb041a9a34c017397f816c'],
];
const token=r=>discoveryReceiptKey(r.key,r.version);
const empty=()=>({version:1,source:'meta-instagram',queue:[],outbox:[],decisions:{},receipts:{}});
const firstSeenAt='2026-12-30T18:00:00.000Z';
const refs=pins.map(([id,slackTs,candidateHash])=>{
  const {key,version}=historicalGraphRecord({item:{id}});
  return {key,version,slackTs,candidateHash,firstSeenAt,stage:'slack-delivered',
    at:new Date(Math.floor(+slackTs*1000)).toISOString()};
});
const withReceipts=()=>({...empty(),receipts:Object.fromEntries(refs.map(r=>[token(r),{...r}]))});

test('only four exact direct replies count, no changes or identifying output',()=>{
  const s=withReceipts(),before=hash(s);
  assert.deepEqual(receiptSummary(s),{total:4,matchedReceipt:4,pendingExact:0,heldExact:0,otherVersion:0,unconfirmed:0,conflict:0});
  assert.equal(hash(s),before);
  assert.equal(receiptSummary(empty()).unconfirmed,4);
  for(const s of [null,{}, {...empty(),source:'power'}, {...empty(),receipts:[]}, {...empty(),version:2}])
    assert.throws(()=>receiptSummary(s),/Invalid Instagram receipt inventory/);
});

test('rejects mismatched timestamp, source, terms, token, reuse and duplicate receipts',()=>{
  for(const change of [
    {key:hash(1)},{version:hash(2)},{stage:'review-delivered'},{candidateHash:hash(3)},
    {slackTs:'1798659902.758998'},{slackThreadTs:'1798659901.527918'},
    {at:firstSeenAt},{firstSeenAt:'2026-12-31T00:00:00.000Z'},{reusedFrom:hash(4)},{verifiedCandidateHash:hash(5)},
  ]) {
    const s=withReceipts();
    Object.assign(s.receipts[token(refs[0])],change);
    assert.equal(receiptSummary(s).matchedReceipt,3);
    assert.equal(receiptSummary(s).conflict,1);
  }
  const s=withReceipts(),dup={...refs[0],version:hash('duplicate')};
  s.receipts[token(dup)]=dup;
  assert.equal(receiptSummary(s).conflict,1);
});

test('held drafts and other versions are not acknowledgements or exact pending outbox entries',()=>{
  const s=empty();
  s.queue.push({key:refs[0].key,version:refs[0].version,parkedCandidateHash:refs[0].candidateHash},
    {key:refs[1].key,version:hash('other')});
  assert.deepEqual(receiptSummary(s),{total:4,matchedReceipt:0,pendingExact:0,heldExact:1,otherVersion:1,unconfirmed:2,conflict:0});
});

test('exact public drafts pending at dispatch are distinct from modified or conflicting rows',t=>{
  // The normal checkout can rotate these public inputs. Never fetch history
  // or require credentials for this additional integration check.
  const file=new URL('../docs/deals-pending-meta-instagram.json',import.meta.url);
  const deals=JSON.parse(readFileSync(file,'utf8')).deals;
  const s=empty();
  for(const {key,version,candidateHash} of refs) {
    const deal=deals.find(d=>discoveryCandidateHash(d)===candidateHash);
    if(!deal)return t.skip('Public selection has rotated');
    s.outbox.push({key,version,deal,firstSeenAt,status:'candidate',reason:'verified-candidate'});
  }
  const before=hash(s);
  assert.equal(receiptSummary(s).pendingExact,4);
  assert.equal(hash(s),before);
  s.receipts[token(refs[0])]=refs[0];
  s.outbox[1].deal.title+='!';
  s.receiptPending=[token(refs[2])];
  assert.deepEqual(receiptSummary(s),{total:4,matchedReceipt:0,pendingExact:1,heldExact:0,otherVersion:1,unconfirmed:0,conflict:2});
});
