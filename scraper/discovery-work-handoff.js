import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {loadDiscoveryState,saveDiscoveryState,listDiscoverySources,discoveryReceiptKey,discoveryContentHash,hasDiscoveryStateKey} from './discovery-work-state.js';
const ROOT=fileURLToPath(new URL('../',import.meta.url));
const hex=/^[a-f0-9]{64}$/;
const keyHash=key=>createHash('sha256').update(String(key)).digest('hex');
// Match the collector's own gated output, never a queue, legacy aggregate,
// business input, or untrusted file named after another discovery source.
export const discoveryPendingSources=Object.freeze({
  'meta-instagram':'meta-instagram','instagram-ai':'instagram-ai','apify-discovery':'instagram-apify2',
  'apify-import':'instagram-apify','tiktok-browser':'tiktok','tiktok-import':'tiktok-browser',
  'vienna-websites':'vienna-websites',power:'power',google:'google',food3:'food3',
  gastro2:'gastro2',firecrawl2:'firecrawl2',firecrawl4:'firecrawl4',firecrawl5:'firecrawl5',
  'wien-combined':'wien-combined','instagram-daily':'instagram-discovery','social-tavily-index':null,
  joe:'joe','vienna-promo-radar':'vienna-promo-radar','food-providers':'food-providers',
  'vienna-merchants':'vienna-websites',
  'member-benefits':'member-benefits',gutscheine:'gutscheine',flights:'flights',
  churches:['church-events','church-gemeinde','church-gottesdienste'],freikirchen:'freikirchen',
});
// Leave out observation timestamps, presentation, scoring and transport state.
// Unknown commercial fields count as material. A changed condition or branch
// in nested evidence must not inherit another campaign's delivery.
const ephemeral=new Set(['_discoveryWork','discoveredAt','lastUpdated','lastCheckedAt','lastVerifiedAt','checkedAt','collectedAt',
  'qualityScore','score','priority','votes','hot','isNew','logo','logoUrl','order','metaGraphVerifiedAt',
  'slackSentAt','slackTs','slackThreadTs','slackPostFormatVersion','newsQuery']);
const operationalTime=new Set(['checkedAt','verifiedAt','lastCheckedAt','discoveredAt','fetchedAt','readAt','observedAt']);
const material=value=>Array.isArray(value)?value.map(material):value&&typeof value==='object'&&!(value instanceof Date)
  ?Object.fromEntries(Object.entries(value).filter(([field])=>!operationalTime.has(field)).map(([k,v])=>[k,material(v)])):value;
export const discoveryCandidateHash=deal=>discoveryContentHash(Object.fromEntries(
  Object.entries(deal||{}).filter(([field])=>!ephemeral.has(field)&&!operationalTime.has(field)
    &&!(field==='pubDate'&&deal.pubDateSource==='sourcePage'&&/^jö Bonus Club/.test(deal.source))).map(([k,v])=>[k,material(v)])));
const protectedInput=deal=>/^(?:(?:community|business)[:_-]|merchant:|merchant[-_]submission[:_-])/i.test(deal?.id||'')
  || ['community-submission','business-submission'].includes(deal?.originSource)
  || deal?.submissionId || deal?.businessSubmissionId || deal?.submittedContent;
const identifiable=deal=>!protectedInput(deal)&&typeof deal?.id==='string'&&deal.id.trim()
  &&typeof deal.url==='string'&&deal.url.trim()&&typeof deal.title==='string'&&deal.title.trim();
const terminal=r=>['slack-delivered','review-delivered'].includes(r?.stage);
// A re-verification proves selection of an exact second representation.
// It is never a delivery, and cannot be supplied by a candidate JSON file.
function verifiedHash(source,state,row,original) {
  const proof=state.receipts?.[discoveryReceiptKey(row.key,row.version)];
  if(proof?.stage==='candidate-retained' && proof.proof==='firecrawl-graph' && !proof.suspended
    && proof.source===source && proof.key===row.key && proof.version===row.version
    && proof.originalHash===original && hex.test(proof.verifiedCandidateHash)
    && hex.test(proof.inputHash) && Number.isFinite(Date.parse(proof.at))) return proof.verifiedCandidateHash;
}
function selectedHash(source,state,row,pending) {
  const original=discoveryCandidateHash(row.deal);
  if(!pending || pending.has(original))return original;
  const checked=verifiedHash(source,state,row,original);
  if(checked && pending.has(checked))return checked;
}
export function discoveryDeliveryReceipt(token,row) {
  return terminal(row) && typeof row.key==='string' && !!row.key && typeof row.version==='string' && !!row.version
    && token===discoveryReceiptKey(row.key,row.version) && typeof row.at==='string' && Number.isFinite(Date.parse(row.at))
    && typeof row.candidateHash==='string' && hex.test(row.candidateHash)
    && typeof row.slackTs==='string' && /^\d{10}\.\d{6}$/.test(row.slackTs);
}
// A partial voucher snapshot retains old rows for comparison only. The
// collector, central delivery and receipt reuse must select the same rows.
export function selectedVoucherDeals(content) {
  if (content.status !== 'partial') return content.deals;
  if (!Array.isArray(content.retainedVoucherIds)) return [];
  const retained = new Set(content.retainedVoucherIds);
  if (retained.size !== content.retainedUnverified) return [];
  return content.deals.filter(deal => deal?.voucherId && !retained.has(deal.voucherId));
}
function pendingHashes(source,options) {
  const name=discoveryPendingSources[source];
  if(!name||!Object.hasOwn(discoveryPendingSources,source)) return new Set();
  const hashes=new Set();
  for(const suffix of Array.isArray(name)?name:[name]){
  const dir=path.join(options.root||ROOT,'docs'),file=path.join(dir,'deals-pending-'+suffix+'.json');
  let content;
  try {
    if(!fs.lstatSync(dir).isDirectory()||!fs.lstatSync(file).isFile()) throw Error('invalid-discovery-candidate-path');
    content=JSON.parse(fs.readFileSync(file,'utf8'));
  } catch(e) {if(e.code==='ENOENT') continue;throw e;}
  if(!Array.isArray(content?.deals)) throw Error('invalid-discovery-candidate-input');
  const selected=source==='gutscheine'?selectedVoucherDeals(content):content.deals;
  for(const deal of selected.filter(identifiable))hashes.add(discoveryCandidateHash(deal));
  }
  return hashes;
}
// A selected version still has to pass moderation, duplicate checks and
// validation. An unselected outbox row is never permission to send it.
export function discoveryDeliverySelection(source,state,options={}) {
  const pending=pendingHashes(source,options),now=+new Date(options.now??Date.now());
  const result={selected:0,notSelected:0,over24HoursSelected:0,over24HoursNotSelected:0};
  for (const row of state.outbox||[]) {
    const selected=!!selectedHash(source,state,row,pending);
    result[selected?'selected':'notSelected']++;
    if (now-Date.parse(row.firstSeenAt)>=86400000) result[selected?'over24HoursSelected':'over24HoursNotSelected']++;
  }
  return result;
}
function referenceIndex(options,requirePending,delivered) {
  const index=new Map();
  if(!hasDiscoveryStateKey(options.key??process.env.DISCOVERY_STATE_KEY)) return index;
  for(const source of options.sources||listDiscoverySources(options)) {
    const pending=requirePending?pendingHashes(source,options):null;
    if(pending&&!pending.size) continue;
    const state=loadDiscoveryState(source,options);if(!state) continue;
    if (delivered) for (const [token,r] of Object.entries(state.receipts||{})) {
      if (!discoveryDeliveryReceipt(token,r) || r.reusedFrom || r.verifiedCandidateHash
          || !pending.has(r.candidateHash)) continue;
      const stamp=Math.floor(Number(r.slackTs)*1000);
      if (Math.abs(stamp-Date.parse(r.at))>300000) continue;
      for (const suffix of [discoveryPendingSources[source]].flat()) {
        const key=suffix+':'+r.candidateHash;
        const at=Math.max(stamp,Date.parse(r.at));
        if (at>(delivered.get(key)||0)) delivered.set(key,at);
      }
    }
    for(const row of state.outbox||[]) {
      const hash=selectedHash(source,state,row,pending);
      if(!hash)continue;
      const refs=index.get(hash)||[];refs.push({source,keyHash:keyHash(row.key),version:row.version,candidateHash:hash});index.set(hash,refs);
    }
  }
  return index;
}
// The attach helper is for explicit in-process selection. Its capability is
// tied to the object instance and cannot be supplied by a JSON submission.
const attached=new WeakMap();
export function attachDiscoveryReceipts(deals,options={}) {
  const index=referenceIndex(options,false);
  let matched=0;
  return {deals:deals.map(deal=>{
    const {_discoveryWork,...clean}=deal;
    if(protectedInput(clean)) return clean;
    const refs=index.get(discoveryCandidateHash(clean));
    if(refs?.length) {attached.set(clean,refs);matched++;}
    return clean;
  }),matched};
}
// Each sender process takes a private snapshot. Writes still re-read and
// compare current authenticated state before accepting any delivery.
export function createDiscoveryLookup(options={}) {
  let index;
  const delivered=new Map();
  const lookup=input=>{
    if(!identifiable(input)) return;
    if(attached.has(input)) return attached.get(input);
    index??=referenceIndex(options,true,delivered);
    return index.get(discoveryCandidateHash(input));
  };
  // The shared queue and the encrypted source checkpoint can commit
  // independently. An exact, recent delivery in the latter still suppresses
  // a duplicate if the former was lost. This never creates a receipt.
  lookup.alreadyDelivered=(input,suffix,now,days)=>{
    if (!identifiable(input)) return false;
    index??=referenceIndex(options,true,delivered);
    const age=+now-delivered.get(suffix+':'+discoveryCandidateHash(input));
    return age>=0 && age<days*86400000;
  };
  return lookup;
}
export function acknowledgeDiscoveryOutbox(deal,options={}) {
  const refs=options.lookup?.(deal) || attached.get(deal);
  if(protectedInput(deal)||!refs?.length) return {acknowledged:0};
  if(!hasDiscoveryStateKey(options.key??process.env.DISCOVERY_STATE_KEY)) throw Error('discovery-state-key-required');
  if(!terminal(options)||typeof options.slackTs!=='string'||!/^\d{10}\.\d{6}$/.test(options.slackTs))
    throw Error('invalid-discovery-delivery-receipt');
  const at=new Date(options.now??Date.now()).toISOString(),hash=discoveryCandidateHash(deal);
  let acknowledged=0;
  const groups=new Map();
  for(const ref of refs) {
    if(!ref||!hex.test(ref.keyHash)||!hex.test(ref.version)||ref.candidateHash!==hash) continue;
    const group=groups.get(ref.source)||new Set();group.add(ref.keyHash+ref.version);groups.set(ref.source,group);
  }
  for(const [source,group] of groups) {
    const state=loadDiscoveryState(source,options);if(!state) continue;
    const found=new Set();
    state.receipts??={};
    state.outbox=(state.outbox||[]).filter(row=>{
      const identity=keyHash(row.key)+row.version;
      if(!group.has(identity))return true;
      const original=discoveryCandidateHash(row.deal);
      if(original!==hash && verifiedHash(source,state,row,original)!==hash)return true;
      if(found.has(identity)) throw Error('duplicate-discovery-delivery-reference');
      found.add(identity);
      const token=discoveryReceiptKey(row.key,row.version);
      if(terminal(state.receipts[token])) throw Error('conflicting-discovery-receipt');
      state.receipts[token]={key:row.key,version:row.version,stage:options.stage,at,slackTs:options.slackTs,
        firstSeenAt:row.firstSeenAt,candidateHash:original,...(original!==hash&&{verifiedCandidateHash:hash,
          verifiedAt:state.receipts[token].at,verificationInputHash:state.receipts[token].inputHash}),
        ...(row.parent&&{parent:row.parent})};
      return false;
    });
    if(found.size) {saveDiscoveryState(source,state,options);acknowledged+=found.size;}
  }
  return {acknowledged};
}

// Retain the original Slack delivery time. A new interpretation with identical
// customer terms is a new work receipt, never another message or approval.
export function stageDiscoveryOutboxes(options={}) {
  let matched=0,files=0,reused=0;
  const now=new Date(options.now??Date.now()).toISOString();
  for(const source of options.sources||listDiscoverySources(options)) {
    const pending=pendingHashes(source,options);
    if(!pending.size) continue;
    const state=loadDiscoveryState(source,options);if(!state)continue;
    const prior=new Map();
    for(const [token,r] of Object.entries(state.receipts||{})) {
      if(!r?.reusedFrom && !r?.verifiedCandidateHash && discoveryDeliveryReceipt(token,r) && Date.parse(r.at)<=Date.parse(now)) {
        const last=prior.get(r.candidateHash);
        if(!last||Date.parse(last.receipt.at)<Date.parse(r.at)) prior.set(r.candidateHash,{token,receipt:r});
      }
    }
    const before=matched;
    const retained=(state.outbox||[]).filter(row=>{
      const hash=selectedHash(source,state,row,pending);
      if(!hash)return true;
      matched++;
      // A new evidence chain still needs an actual Slack send.
      if(hash!==discoveryCandidateHash(row.deal))return true;
      const proof=prior.get(hash);
      if(!proof||!identifiable(row.deal))return true;
      const key=discoveryReceiptKey(row.key,row.version);
      if(key===proof.token||terminal(state.receipts[key]))throw Error('conflicting-discovery-receipt');
      state.receipts[key]={key:row.key,version:row.version,stage:proof.receipt.stage,at:proof.receipt.at,
        slackTs:proof.receipt.slackTs,firstSeenAt:row.firstSeenAt,candidateHash:hash,
        reusedFrom:proof.token,reusedAt:now,...(row.parent&&{parent:row.parent})};
      reused++;
      return false;
    });
    if(matched>before)files++;
    if(retained.length!==state.outbox?.length) {
      state.outbox=retained;
      saveDiscoveryState(source,state,options);
    }
  }
  return {matched,files,reused};
}
