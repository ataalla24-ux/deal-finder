// The Firecrawl producer owns its intake. A new verified Graph original can
// wake a deferred row, but can never supply an approval or a delivery receipt.
import {collectorState,discoveryVersion as hash} from './discovery-collector-state.js';
import {discoveryReceiptKey} from './discovery-work-state.js';
import {needsSettlement} from './discovery-archive.js';
import {canonicalInstagramPostKey,decodeInstagramShortcodeDate} from './deal-evidence-utils.js';
import {isVorteilsclubDeal,discoveryRejection} from './deal-discovery-policy.js';
import {getNonGuaranteedPromotionReason} from './promotion-quality-utils.js';
import {matchesRetailPost,centreProfiles} from './centre-merchant-catalog.js';
import {loadInstagramGraphEvidence} from './instagram-graph-evidence.js';
import {evaluateInstagramOfferTiming} from './instagram-ai-validity-utils.js';
import {parseFirecrawlIndexRow,isConcreteFirecrawlSearchResult} from './firecrawl-search-utils.js';
import {verifyFirecrawlDeals} from './firecrawl-post-verifier.js';
import {normalizeConsumablesCandidate} from './firecrawl-consumables-candidate.js';
import {normalizeGastroCandidate} from './firecrawl-gastro5-candidate.js';

const token=r=>discoveryReceiptKey(r.key,r.version);
const sources={firecrawl2:'firecrawl-key3-consumables',firecrawl5:'firecrawl-key5-instagram-gastro'};
const waiting=new Set(['original-evidence-required','missing-original-offer','missing-concrete-offer',
  'missing-original-vienna','original-post-unverified','post-time-unavailable','verification-required']);
const direct=/^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel)\/[a-zA-Z0-9_-]{5,32}\/?(?:\?[^#\s]*)?$/;
const handle=/^[a-z0-9._]{2,30}$/;
const day=86400000;
const urlOf=raw=>raw?.original_post_url||raw?.post_url||raw?.url||raw?.metadata?.sourceURL||raw?.metadata?.url;
const code=r=>canonicalInstagramPostKey(urlOf(r.item?.raw)||r.deal?.url);
const protectedInput=(row,state)=>row.children || row.parked || row.parkedCandidateHash || row.model || needsSettlement(row)
  || state.receipts?.[token(row)] || state.decisions?.[token(row)] || state.receiptPending?.includes(token(row))
  || state.inFlight?.key===row.key;

// A snippet is a lead only. Never transfer its title, date, place, price or
// conditions onto a different offer from the same account. Do not mix multiple
// promotions at the same permalink or infer a new date from the crawl time.
function check(row,source,post,now) {
  const {kind,target,raw}=row.item;
  const url=urlOf(raw);
  if(typeof url!=='string' || typeof target?.url!=='string' || !direct.test(url) || !['instagram','agent'].includes(kind))return 'invalid-original';
  const encoded=decodeInstagramShortcodeDate(url);
  if(encoded && +now-encoded.getTime()>7*day)return 'outside-window';
  if(!post)return 'awaiting-graph';
  if(post.graphAccepted!==true || post.graphRejection || post.blockingReason || post.isRepost!==false
      || post.sourceAccountType!=='merchant' || typeof post.ownerUsername!=='string' || !handle.test(post.ownerUsername)
      || typeof post.mediaId!=='string' || !/^\d{8,25}$/.test(post.mediaId) || typeof post.url!=='string' || !direct.test(post.url)
      || post.postKey!==code(row) || post.postKey!==canonicalInstagramPostKey(post.url)
      || post.sourcePublishedAtSource!=='instagram-graph-timestamp')return 'original-unconfirmed';
  const verified=Date.parse(post.verifiedAt),published=Date.parse(post.sourcePublishedAt);
  const prior=row.deal;
  if(prior && (prior.postVerification?.status!=='verified-meta-graph' || prior.metaGraphMediaId!==post.mediaId
    || prior.metaGraphCaption!==post.caption || (prior.metaGraphOcrText||'')!==(post.ocrText||'')
    || prior.ownerUsername!==post.ownerUsername || prior.sourcePublishedAt!==post.sourcePublishedAt))return 'different-original';
  const recent=prior ? verified>=Date.parse(prior.metaGraphVerifiedAt) : verified>Date.parse(row.updatedAt);
  if(!(recent && verified<=+now && published<=verified && published>=+now-7*day
      && published<=Date.parse(row.firstSeenAt)+600000))return 'no-new-current-proof';
  const profile=target?.url?.match(/^https:\/\/(?:www\.)?instagram\.com\/([a-zA-Z0-9_.]{2,30})\/?$/);
  const tag=/^https:\/\/(?:www\.)?instagram\.com\/explore\/tags\/[a-zA-Z0-9_]+\/?$/.test(target?.url);
  if((!profile&&!tag) || (profile&&profile[1].toLowerCase()!==post.ownerUsername))return 'wrong-target';
  const indexed=kind==='instagram' && parseFirecrawlIndexRow(raw,kind,target.url,target).candidate;
  if(kind==='instagram'&&!indexed)return 'unverified-index';
  const owners=[raw.owner_username,raw.ownerUsername,indexed?.ownerUsername].filter(Boolean);
  if((!owners.length&&!profile) || owners.some(o=>String(o).toLowerCase().replace(/^@/,'')!==post.ownerUsername))
    return 'different-owner';
  const caption=post.caption;
  if(typeof caption!=='string' || caption.length>=1800 || !isConcreteFirecrawlSearchResult(caption))return 'missing-offer';
  const facts=[caption,post.ocrText].filter(Boolean).join(' ');
  const hint=[raw.title,raw.description,raw.item_or_service,raw.food_and_drinks,raw.offer_description,raw.offer_type,
    raw.valid_until,raw.validity_period,raw.location,indexed?.description].filter(Boolean).join(' ');
  if(isVorteilsclubDeal(raw)||isVorteilsclubDeal(post)||isVorteilsclubDeal(facts)||discoveryRejection({originSource:'Meta Instagram Graph',description:facts})
      || getNonGuaranteedPromotionReason(hint+' '+facts,{strict:true})
      || /\b(?:westfield|happy hour)\b/i.test(hint+' '+facts))return 'policy-held';
  // If the original hint already named a concrete offer, require its wording
  // in the actual caption. A conflicting price or branch needs its own review.
  const asserted=[indexed?.description,raw.title,raw.item_or_service,raw.food_and_drinks,raw.offer_description,
    raw.offer_type,raw.location,raw.valid_until,raw.validity_period].filter(Boolean);
  if(asserted.some(v=>(isConcreteFirecrawlSearchResult(String(v)) || /\d|€|%/.test(v) || v===raw.location)
      && !caption.toLowerCase().includes(String(v).trim().toLowerCase())))return 'different-terms';
  if(!evaluateInstagramOfferTiming({signal:facts,pubDate:new Date(published),maxAgeDays:7,now}).eligibleByAge)
    return 'outside-window';
  const item={url:post.url,title:caption,description:'',ownerUsername:post.ownerUsername,
    discoveryMethod:kind==='agent'?'firecrawl-agent':'firecrawl-search'};
  // Require the real source normalizer. For Key 3 apply the strict retail
  // owner and Vienna evidence checks even for off-rotation merchants.
  const retail=source==='firecrawl2'&&new Map(centreProfiles('retail',{},now).map(r=>[r.url,r.username]));
  const result=source==='firecrawl2'?normalizeConsumablesCandidate(item,target,'instagram',retail)
    :normalizeGastroCandidate(item,target,'instagram');
  if(!result.deal?.id || result.reason || (prior && result.deal.id!==prior.id) || !/\b(?:wien|vienna|1(?:0[1-9]|1\d|2[0-3])0)\b/i.test(caption)
      || /(?:nicht|ausser|außer|ausgenommen)\s+(?:in\s+)?wien\b|wien\s+(?:ausgenommen|ausgeschlossen)|nur\s+online/i.test(facts))
    return 'normalizer-held';
  return {...result.deal,discoveredAt:row.firstSeenAt};
}

export function firecrawlEvidencePlan({source,work,graph,now,prior}) {
  const stats={inspected:0,verified:0,changed:0,status:'checked',reasons:{}};
  const candidates=new Map();
  const hold=k=>stats.reasons[k]=(stats.reasons[k]||0)+1;
  if(!Object.hasOwn(sources,source))return {stats,candidates};
  const state=work.store;
  const all=work.pending(), counts=new Map();
  for(const row of [...all,...work.outgoing()]) {
    const k=code(row);
    if(k)counts.set(k,(counts.get(k)||0)+1);
  }
  for(const row of all) {
    if(protectedInput(row,state))continue;
    if(prior && (!prior.has(token(row))||hash(prior.get(token(row)))!==hash(row)))continue;
    stats.inspected++;
    if(!waiting.has(row.reason)){hold(row.reason==='outside-post-verification-window'?'outside-window':'ordinary-review');continue;}
    const k=code(row);
    if(!k || counts.get(k)!==1){hold('ambiguous-or-absent');continue;}
    const result=check(row,source,graph.get(k),now);
    if(typeof result==='string')hold(result);
    else candidates.set(row,result);
  }
  // The pending feed is written only by a normal producer. On restart
  // reconstruct its staged input from the exact same Graph post, never from
  // the independently discovered snippet or the approval of another offer.
  if(!prior)for(const row of work.outgoing()) {
    if(!row.recoveredGraphOriginal || state.receipts?.[token(row)]?.suspended)continue;
    const k=code(row);
    if(k && counts.get(k)===1) {
      const result=check(row,source,graph.get(k),now);
      if(typeof result!=='string')candidates.set(row,result);
    }
  }
  return {stats,candidates};
}

// Explicit offline reconciliation of a frozen cohort. No source request,
// provider or Slack transport. A normal producer must still select this exact
// outbox candidate before Central can acknowledge a delivery.
export async function recoverFirecrawlEvidence({source,state,frozen,now=new Date(),graph,graphEvidencePath}) {
  if(!Object.hasOwn(sources,source)||!frozen||!state||!Number.isFinite(+now))throw Error('Invalid Firecrawl replay');
  const previous=collectorState(source,structuredClone(frozen),{now});
  const prior=new Map(previous.pending().filter(r=>!protectedInput(r,frozen)).map(r=>[token(r),r]));
  const work=collectorState(source,structuredClone(state),{now});
  graph??=loadInstagramGraphEvidence(graphEvidencePath).byKey;
  const {stats,candidates}=firecrawlEvidencePlan({source,work,graph,now,prior});
  if(state.activeAgentJob || state.activeAgentInput || state.searchRetryAt>+now || state.inFlight) {
    stats.status='provider-or-job-hold';
    return {state,stats};
  }
  if(!candidates.size)return {state,stats};
  const verified=await verifyFirecrawlDeals([...candidates.values()],{sourceKey:sources[source],now,requireOriginal:true,
    graphEvidenceIndex:graph,maxNetworkVerifications:0,inspectDealUrlHealth(){throw Error('Network disabled');}});
  const staged=[];
  for(const deal of verified) {
    const key=canonicalInstagramPostKey(deal.url),post=graph.get(key);
    const match=[...candidates].find(([row])=>code(row)===key);
    if(!match||!post||match[1].id!==deal.id || deal.metaGraphMediaId!==post.mediaId
       || deal.metaGraphAccepted!==true || deal.postVerification?.status!=='verified-meta-graph'
       || !matchesRetailPost(deal,new Map([[deal.discoveryTarget,post.ownerUsername]]))
       || deal.ownerUsername!==post.ownerUsername || deal.metaGraphCaption!==post.caption
       || deal.sourcePublishedAt!==post.sourcePublishedAt || deal.metaGraphVerifiedAt!==post.verifiedAt)continue;
    work.stage(match[0],deal);
    staged.push(match[0]);
  }
  stats.verified=staged.length;
  if(!staged.length)return {state,stats};
  // Keep the scanner clock, all previous samples and unrelated state intact.
  const transferred=new Set(staged.map(token)), next=structuredClone(state);
  next.queue=next.queue.filter(r=>!transferred.has(token(r)));
  next.outbox=work.outgoing();
  for(const row of next.outbox)if(transferred.has(token(row)))row.recoveredGraphOriginal=true;
  if(next.queue.length+staged.length!==state.queue.length || state.outbox.length+staged.length!==next.outbox.length
     || next.counts?.pending!==state.queue.length || next.counts.awaitingDelivery!==state.outbox.length)
    throw Error('Inconsistent Firecrawl replay');
  next.counts.pending-=staged.length;
  next.counts.awaitingDelivery+=staged.length;
  stats.changed=staged.length;
  return {state:next,stats};
}
