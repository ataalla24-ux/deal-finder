// Routing is deliberately separate from decisions and delivery receipts.
// A wait is an open observation, never an exclusion or publication approval.
import { assessMediaText } from './instagram-media-triage.js';
import { mediaRetryDeferred } from './instagram-media-backlog.js';

export function awaitingVienna(row) {
  return row?.kind==='ad' && (row.reason==='missing-vienna-evidence'
    || row.reason==='missing-vienna-redemption-evidence');
}

export function absentMedia(row) {
  const item=row?.item;
  return row?.kind!=='ad' && row?.reason==='media-or-evidence-missing' && !!item?.id
    && !item.media_url && !item.thumbnail_url
    && !item.children?.data?.some(child=>child?.media_url || child?.thumbnail_url);
}

function missingOriginal(row) {
  return row?.kind!=='ad' && ['VIDEO','REELS'].includes(row?.item?.media_type) && !row.item.media_url
    && (row.reason==='missing-original' || row.evidence?.reviewGap==='missing-original');
}

function signal(row,now) {
  if(!row?.item?.id || row.kind==='ad') return false;
  return ['offer-hint','possible-offer'].includes(assessMediaText(row,row.evidence,now));
}

export function metaWorkSummary(rows,now,waitingReceipt) {
  const groups={awaitingVienna:0,awaitingAdCreative:0,awaitingMedia:0,awaitingOriginal:0,awaitingModelResponse:0,
    retryLater:0,candidateFollowUp:0,review:0};
  const withOfferSignal={...groups};
  for(const row of rows) {
    // Look up the exact version, not just the post ID. A later revision
    // cannot settle or inherit another version's payment or delivery.
    let key;
    if(waitingReceipt(row) || row?.evidence?.aiFailure?.needsReceipt
        || ['submitted','uncertain'].includes(row?.model?.status)
        || ['model-receipt-pending','model-submitted'].includes(row?.reason)) key='awaitingModelResponse';
    else if(row?.reason==='candidate-handoff-pending' || row?.deal || row?.retainedCandidate
        || row?.revisedCandidate || row?.parkedCandidateHash) key='candidateFollowUp';
    else if(awaitingVienna(row)) key='awaitingVienna';
    // The collector cannot exclude an ad based on missing copy. Keep
    // intact creatives, compressed bodies and interrupted intake separate.
    else if(row?.kind==='ad' && row.reason==='non-food-ad' && !row.item?.creativeArchive
        && !row.item?.ad_creative_bodies?.length && !row.item?.ad_creative_link_titles?.length)
      key='awaitingAdCreative';
    else if(mediaRetryDeferred(row,now) || Date.parse(row?.evidence?.mediaRetryAt)>+now
        || Date.parse(row?.evidence?.aiFailure?.retryAt)>+now) key='retryLater';
    else if(missingOriginal(row)) key='awaitingOriginal';
    else if(absentMedia(row)) key='awaitingMedia';
    else key='review';
    groups[key]++;
    if(signal(row,now)) withOfferSignal[key]++;
  }
  return {version:1,total:rows.length,groups,withOfferSignal};
}

// Hints for the scheduler, never permission to add a source, clear a
// provider hold, repeat a paid call or bypass the tag rotation.
export function prioritySources(entries,cache,now,checkpoint) {
  const tags=new Set(), accounts=new Set();
  for(const entry of entries) {
    const {item,context}=entry;
    if(!item?.id || item.media_url || entry.mediaRetry || context?.account?.graphRotationReplacement
        || checkpoint.unconfirmed?.(entry) || checkpoint.historical?.(entry)
        || checkpoint.protectsCandidate?.(entry)) continue;
    const age=+now-Date.parse(item.timestamp);
    if(!(age>=0 && age<72*3600000)) continue;
    const evidence=cache?.[item.id];
    // A negative preview is not a verdict on a missing original.
    const previewOnly=evidence?.reviewGap==='missing-original' && evidence.ai?.isDeal===false;
    if(evidence?.aiFailure || (evidence?.ai && !previewOnly) || evidence?.localDecision || evidence?.retryableFailure
        || evidence?.mediaRetryAt || evidence?.aiPending || evidence?.aiError
        || !signal({item,context,evidence},now)) continue;
    const name=String(context?.sourceName||'').toLowerCase();
    if(context?.sourceType==='hashtag' && name.startsWith('#')) tags.add(name.slice(1));
    if(context?.sourceType==='account' && name==='@'+String(context.account?.username||'').toLowerCase()
        && ['VIDEO','REELS'].includes(item.media_type)) accounts.add(name.slice(1));
  }
  return {tags,accounts};
}

export function prioritizePlanned(planned,priority,name,protectedSlots) {
  if(!priority?.size) return planned;
  const fixed=row=>protectedSlots?.has(name(row));
  const free=planned.filter(row=>!fixed(row));
  free.sort((a,b)=>Number(priority.has(name(b)))-Number(priority.has(name(a))));
  let i=0;
  return planned.map(row=>fixed(row)?row:free[i++]);
}
