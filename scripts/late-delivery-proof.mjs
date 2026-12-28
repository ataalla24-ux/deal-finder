// One-off encrypted Meta repair. The calling migration must authenticate both
// snapshots and check archivedVersion for every transitioned token before save.
// A delivery is never a review decision. Nothing here sends or approves a card.
import {discoveryCandidateHash,discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';
import {discoveryReceiptKey,discoveryContentHash as hash} from '../scraper/discovery-work-state.js';
import {historicalGraphRecord} from '../scraper/instagram-media-checkpoint.js';

const cutoff=Date.parse('2026-12-28T20:09:30.753Z');
// Immutable commit, entire source draft, commercial draft, [sent card, event], mode.
// The posted version may include edits from the validator. Pin BOTH versions.
// Matching only a URL, a title, an ID or a Slack timestamp is insufficient.
const pins=[
  ['8de346848f4aebfe7f98a4ae1d047913ff4aea59',
    'e18201a402ef898ef2522c1e4fe9732b8ff68e9072d04eed4a2fbe16e75308d3',
    '9bb98df8c97645628d6cfa2af55d3935854e0b9e247e8148c0c9a55098f4cb7e',
    '2bcce3f7b4e1c59eee6df7f0df12dd12f6644c2456512ac812de2c8c8dbe00c1','retainedCandidate'],
  ['8c7d74828ccaecee4848722b438a0f0092fb4928',
    '23ad215b587eed330f4128ac0cde898a33a8a4016782ce7ad8df6333e1403418',
    '1643a06e794ebc0cf4f3e309fd512fb39c1d89eebfbbd8d40a975f2687b6f509',
    'e368571512502076bf4b9578579e0532e9199f99cba070e55d9b58294383c5ef','retainedCandidate'],
  ['fef7ac65453ee8e87e5d1167affba2ab2e24a04d',
    '0a78a5e80e0a8b3bfe7a4c2e4ac34db13497b65ffe0ae67e64b6d6aca4b3e374',
    'b75886cb5c4edd304c42538f686ca9632795e0b76ec41effaade6a7daf224e2f',
    '4da1ad9825f9c3ada66a262224e80ab4db296d7889ded3fd7169acf571c7f1c2','revisedCandidate'],
];
const unique=(rows,where)=>{
  const found=Array.isArray(rows) ? rows.filter(where) : [];
  return found.length===1 ? found[0] : null;
};
const token=r=>discoveryReceiptKey(r.key,r.version);
const eventFields=['key','offerKey','postKey','dealId','url','brand','title','category','source','originSource',
  'slackTs','slackThreadTs','slackSentAt','socialFoodReview'];
function proofFor([ref,full,candidateHash,proof,mode],history,events) {
  const snapshot=unique(history,h=>h.ref===ref);
  const draft=unique(snapshot?.drafts,d=>hash(d)===full);
  if(!draft || !/^meta-ig-\d+$/.test(draft.id) || discoveryCandidateHash(draft)!==candidateHash
      || unique(snapshot.drafts,d=>d.id===draft.id)!==draft) return;
  const event=unique(snapshot.feedback,e=>e.dealId===draft.id);
  if(!event || event.socialFoodReview!==false || !/^\d{10}\.\d{6}$/.test(event.slackTs)
      || event.slackTs===event.slackThreadTs || unique(snapshot.feedback,e=>e.slackTs===event.slackTs)!==event) return;
  const card=unique(snapshot.queue,q=>q.id===draft.id || q.slackTs===event.slackTs);
  const current=unique(events,e=>e.dealId===draft.id || e.slackTs===event.slackTs);
  if(!card || !current || hash([card,event])!==proof || eventFields.some(k=>current[k]!==event[k])
      || card.id!==draft.id || card.slackTs!==event.slackTs || card.slackThreadTs!==event.slackThreadTs
      || ['url','brand','title','originSource'].some(k=>draft[k]!==card[k] || event[k]!==card[k])
      || draft.description!==card.description) return;
  const sent=Date.parse(event.slackSentAt),life=card.pipelineLifecycle;
  if(life?.stage!=='slack-sent' || life.slackSentAt!==event.slackSentAt
      || life.extractedAt!==draft.pipelineLifecycle?.extractedAt || life.discoveredAt!==draft.discoveredAt
      || !(Date.parse(life.extractedAt)<=Date.parse(life.validatorPassedAt) && Date.parse(life.validatorPassedAt)<=sent
        && sent<=cutoff && Math.abs(+event.slackTs*1000-sent)<1000)) return;
  return {ref,draft,candidateHash,proof,mode,event,card};
}
function match(s,p,now) {
  const {draft,mode,candidateHash,event}=p, revised=mode==='revisedCandidate';
  const row=unique(s.queue,r=>r.item?.id===draft.id.slice(8) && r[mode]?.deal?.id===draft.id);
  if(!row || row.status!=='open' || row.kind==='ad' || row.parked || row.deal || row.historicalMedia
      || row.model || row.evidence?.aiFailure?.needsReceipt || row.evidence?.aiPending || row.parkedCandidateHash
      || !(Date.parse(row.firstSeenAt)<=cutoff-86400000) || row[revised?'retainedCandidate':'revisedCandidate']
      || row.reason!==(revised?'candidate-handoff-pending':'media-or-evidence-missing')) return;
  const t=token(row),candidate=row[mode],d=candidate.deal,life=d.pipelineLifecycle;
  if(token(historicalGraphRecord(row))!==t || unique(s.queue,r=>token(r)===t)!==row
      || s.receiptPending?.includes(t) || (s.inFlight && token(s.inFlight)===t)
      || s.outbox.some(r=>token(r)===t) || s.decisions[t] || s.lateDeliveryEvidence?.[t]
      || candidate.candidateHash!==discoveryCandidateHash(d) || life?.stage!=='extracted' || d.slackTs
      || life.discoveredAt!==d.discoveredAt || life.extractedAt!==d.discoveredAt || !(Date.parse(d.discoveredAt)<=+now)
      || Date.parse(row.item.timestamp)!==Date.parse(draft.pubDate)) return;
  const rec=s.receipts[t];
  if(revised) {
    // Only the extraction clock may move on a replay. Retain the original
    // acknowledgement verbatim, including its millisecond precision.
    if(!discoveryDeliveryReceipt(t,rec) || rec.stage!=='slack-delivered' || rec.reusedFrom
        || rec.candidateHash!==candidateHash || rec.slackTs!==event.slackTs
        || Math.floor(Date.parse(rec.at)/1000)!==Math.floor(Date.parse(event.slackSentAt)/1000)
        || discoveryCandidateHash({...d,pipelineLifecycle:{...life,extractedAt:draft.pipelineLifecycle.extractedAt}})!==candidateHash) return;
  } else if(rec || token(candidate)!==t || candidate.candidateHash!==candidateHash || d.discoveredAt!==draft.discoveredAt) return;
  return row;
}
export function reconcileDeliveries({state,frozen,history,events,now}) {
  if(!(now instanceof Date && +now>=cutoff) || state===frozen || [state,frozen].some(s=>s?.source!=='meta-instagram'
      || s.version!==1 || !s.decisions || !s.receipts || !Array.isArray(s.queue) || !Array.isArray(s.outbox))) return 0;
  let changed=0;
  for(const pin of pins) {
    const p=proofFor(pin,history,events);
    if(!p) continue;
    const before=match(frozen,p,now),row=before && match(state,p,now);
    if(!row || token(row)!==token(before) || row.firstSeenAt!==before.firstSeenAt) continue;
    const {key,version,firstSeenAt,lastSeenAt}=row, t=token(row), {proof,event,ref,candidateHash,card}=p;
    const prior=state.receipts[t];
    if(prior && hash(prior)!==hash(frozen.receipts[t])) continue;
    // The pinned central queue is persisted after a successful send. Preserve
    // the posted hash separately to forbid material-only receipt reuse.
    const receipt=prior || {key,version,firstSeenAt,candidateHash,stage:'slack-delivered',
      at:event.slackSentAt,slackTs:event.slackTs,verifiedCandidateHash:discoveryCandidateHash(card),
      verifiedAt:card.pipelineLifecycle.validatorPassedAt,verificationInputHash:proof};
    if(!discoveryDeliveryReceipt(t,receipt)) continue;
    const at=now.toISOString();
    state.lateDeliveryEvidence??={};
    state.lateDeliveryEvidence[t]={row,ref,proof,at};
    state.receipts[t]=receipt;
    state.decisions[t]={key,version,firstSeenAt,lastSeenAt,status:'handed-off',reason:'delivered',at,reviewedAt:at};
    state.queue=state.queue.filter(r=>r!==row);
    changed++;
  }
  return changed;
}
