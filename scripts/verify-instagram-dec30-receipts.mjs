// Read-only inventory of Central run 52825405975. Pins from the Meta input,
// sent queue and feedback at 028c64ca25e40365be3dd2e863dcebe2f33f09e1.
// The private ACK format stores only the reply timestamp, not its parent.
// No inference about approval or authority to repair a missing receipt.
import {historicalGraphRecord} from '../scraper/instagram-media-checkpoint.js';
import {discoveryCandidateHash,discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';

const thread='1798659901.527919';
const pins=[
  ['18667398313058865','1798659902.758999','46fb739d93802e5b29864a779a32fd14cf40906eec631d4f4e3778111f0c1a64'],
  ['17917943259669905','1798659914.130279','2771acaaa0d69405a5c55eedc7e4d060cd485710176ced261a7cf6e1ed31f03e'],
  ['18127416269069869','1798659924.334089','7443c671cd3ea0f940e90cb9d798e0935eca9b50270205bba5c663126e13c876'],
  ['18220479031361844','1798659948.047329','613660cf1e1298de15340bff0c354dfce06b9cbdc9cb041a9a34c017397f816c'],
];
const token=r=>discoveryReceiptKey(r.key,r.version);
const validVersion=r=>typeof r.version==='string' && /^[a-f0-9]{64}$/.test(r.version);

function classify([id,ts,hash],state,receipts) {
  const {key}=historicalGraphRecord({item:{id}});
  const dealId='meta-ig-'+id, sent=Math.floor(Number(ts)*1000);
  const exact=d=>d?.id===dealId && discoveryCandidateHash(d)===hash;
  const delivered=receipts.filter(([,r])=>r.slackTs===ts || r.candidateHash===hash);
  const candidates=state.outbox.filter(r=>exact(r.deal));
  const queued=state.queue.filter(r=>r.key===key);
  const retained=queued.filter(r=>exact(r.retainedCandidate?.deal) || exact(r.revisedCandidate?.deal)
    || exact(r.deal) || r.parkedCandidateHash===hash);
  if(delivered.length+candidates.length+retained.length>1)return 'conflict';
  if(delivered.length) {
    const [handle,r]=delivered[0];
    return r.key===key && validVersion(r) && discoveryDeliveryReceipt(handle,r)
      && r.stage==='slack-delivered' && r.slackTs===ts && r.candidateHash===hash
      && (r.slackThreadTs===undefined || r.slackThreadTs===thread)
      && !r.reusedFrom && !r.verifiedCandidateHash && !r.parent
      && Math.abs(Date.parse(r.at)-sent)<300000 && Date.parse(r.firstSeenAt)<=sent
      && !state.outbox.some(o=>token(o)===handle) ? 'matchedReceipt' : 'conflict';
  }
  if(candidates.length) {
    const [r]=candidates, handle=token(r);
    // This proves the current exact draft is waiting. The original private
    // Graph revision is not recoverable from public card fields alone.
    return r.key===key && validVersion(r) && r.status==='candidate' && r.reason==='verified-candidate'
      && !r.parent && Date.parse(r.firstSeenAt)<=sent && !state.receipts[handle] && !state.decisions[handle]
      && !queued.some(q=>token(q)===handle) && !state.receiptPending?.includes(handle)
      && (!state.inFlight || token(state.inFlight)!==handle)
      && state.outbox.filter(o=>token(o)===handle).length===1 ? 'pendingExact' : 'conflict';
  }
  if(retained.length)return 'heldExact';
  if(queued.length || state.outbox.some(r=>r.key===key || r.deal?.id===dealId)
      || receipts.some(([,r])=>r.key===key))return 'otherVersion';
  return 'unconfirmed';
}

// Caller supplies readInstagramPublicationState(...).state. No key, file,
// repository, Slack API or mutable private state is needed by this module.
export function receiptSummary(state) {
  if(state?.source!=='meta-instagram' || state.version!==1 || !Array.isArray(state.queue)
      || !Array.isArray(state.outbox) || ![state.receipts,state.decisions].every(
        m=>m && typeof m==='object' && !Array.isArray(m)))throw Error('Invalid Instagram receipt inventory');
  const receipts=Object.entries(state.receipts);
  const result={total:pins.length,matchedReceipt:0,pendingExact:0,heldExact:0,otherVersion:0,unconfirmed:0,conflict:0};
  for(const pin of pins)result[classify(pin,state,receipts)]++;
  return result;
}
