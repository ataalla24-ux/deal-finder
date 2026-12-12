import { createHash } from 'node:crypto';
import { canonicalInstagramPostKey, decodeInstagramShortcodeDate } from '../scraper/deal-evidence-utils.js';
import { offerPeriodFields } from '../scraper/offer-period-fields.js';
import { matchingScheduledOffer, parseScheduledOfferDays, scheduledOfferPeriod } from '../scraper/explicit-offer-period.js';
import { captureApprovedExpiryEvidence, readApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';

const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', dateStyle: 'short' });
const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const repost = row => row && (row.isRepost || row.isReshare || row.isOriginal === false || row.repost || row.reshare
  || row.repostedFrom || row.resharedFrom || row.metaGraphIsRepost || /repost|reshare|story/i.test(row.mediaProductType || ''));

// A newer read can invalidate a published schedule. A post-age rejection on
// the same media and text is not an earlier deadline for the actual offer.
function sameObservation(deal, post, decoded, schedule, now) {
  const verified = Date.parse(post.verifiedAt), published = Date.parse(post.sourcePublishedAt);
  const ageOnly = post.graphAccepted === false && (post.graphRejection === 'post-too-old'
    || post.graphRejection === 'offer-expired' && +now >= Date.parse(schedule.expires))
    && (!post.blockingReason || post.blockingReason === post.graphRejection);
  return (ageOnly || post.graphAccepted === true && !post.blockingReason && !post.graphRejection)
    && post.isRepost === false && !repost(post) && !post.ocrText && !post.officialText
    && canonicalInstagramPostKey(post.url) === canonicalInstagramPostKey(deal.url)
    && post.mediaId === deal.metaGraphMediaId && post.ownerUsername === deal.ownerUsername
    && (post.sourceAccountType || 'unknown') === deal.sourceAccountType
    && post.sourcePublishedAtSource === 'instagram-graph-timestamp'
    && Math.abs(published - +decoded) <= 300000 && day.format(published) === day.format(decoded)
    && verified >= published && verified >= Date.parse(deal.metaGraphVerifiedAt) && verified <= +now
    && post.caption === deal.metaGraphCaption;
}

function matchesReviewedSchedule(deal, receipt, entry, alreadyApplied) {
  // Named, reviewed legacy hashtag imports lack normal merchant attribution.
  // Neither missing attribution nor an age-only rejection grants general trust.
  return entry.url === deal.url && entry.owner === deal.ownerUsername && entry.accountType === deal.sourceAccountType
    && entry.sourceHash === receipt.sourceHash && entry.copyHash === digest([deal.title, deal.description])
    && (alreadyApplied ? entry.resultBinding : entry.inputBinding) === receipt.bindingHash;
}

function automaticMerchant(deal, receipt, schedule, latest, now, alreadyApplied) {
  const owner = deal.ownerUsername;
  if (!owner || !/^[A-Za-z0-9._]+$/.test(owner) || deal.sourceAccountType !== 'merchant'
    || deal.merchantUsername !== owner || deal.evidence?.username !== owner) return false;
  // Correcting a legacy period automatically requires an independent fresh
  // positive reading. Keep a bound schedule usable when the post ages out.
  if (!alreadyApplied && (!latest?.graphAccepted || +now - Date.parse(latest.verifiedAt) > 86400000
    || Date.parse(latest.verifiedAt) < Date.parse(deal.approvedAt))) return false;
  const caption = clean(receipt.sourceText).toLowerCase();
  for (const raw of [deal.title, deal.description]) {
    const text = clean(raw).toLowerCase();
    if (caption.includes(text)) continue;
    const extra = text.replace(caption, '').replace(schedule.literal.toLowerCase(), '');
    if (/\b(?:jänner|jaenner|januar|februar|märz|maerz|april|mai|juni|juli|august|september|oktober|november|dezember|jeden|jede|immer|tagtäglich|verlegt|verlängert|verlaengert|verschoben|abgelaufen|unbefristet|dauerhaft|ausverkauft|beendet|am\s+\d+|vorerst|solange|weiterhin|daily|every|extended)\b/i.test(extra)) return false;
    if (/\d\s*[./:-]\s*\d|\b\d{1,2}\.|\b(?:ab|bis|uhr|heute|morgen|später|statt|nicht|ausser|außer|abgesagt|geschlossen|täglich|wöchentlich|montags?|dienstags?|mittwochs?|donnerstags?|freitags?|samstags?|sonntags?)\b/i.test(extra)) return false;
  }
  return true;
}

export function approvedSchedule(deal, { now, latest, policy, fields, matchedEdits }) {
  if (!deal.approvedExpiryEvidence || deal.metaGraphVerified !== true || deal.metaGraphAccepted !== true
    || deal.metaGraphRejection || deal.metaGraphBlockingReason || deal.metaGraphIsRepost !== false
    || deal.metaGraphOcrText || deal.evidence?.mediaEvidence?.ocrText || deal.postCaption
    || [deal, deal.evidence, deal.evidence?.originalPost].some(repost)
    || !/^\d{10,}$/.test(deal.metaGraphMediaId) || deal.id !== 'meta-ig-' + deal.metaGraphMediaId
    || deal.evidence?.mediaId !== deal.metaGraphMediaId || deal.metaGraphCaption !== deal.caption
    || deal.isBusiness || deal.liveForceKeep || deal.communityDateReview || deal.reviewedSourceCopy?.offerPeriodEvidence
    || deal.expiryEstimated || deal.expiresDetectedFromUrl || deal.end_date || deal.validity_date || deal.validityText
    || deal.validOn || deal.validity?.status === 'invalid' || !deal.validity
    || [deal.expiresSource, deal.expirySource, deal.validity.expirySource].some(v => /manual|slack|review.ttl/i.test(v))
    || fields.has('validity') || fields.has('expiryEstimated') || offerPeriodFields.some(field => fields.has(field))
    || matchedEdits.some(edit => edit.restoreDeal || ['title','description'].some(field => edit[field] && clean(edit[field]) !== clean(deal[field])))) return null;
  const schedule = parseScheduledOfferDays(deal.metaGraphCaption, { referenceDate: deal.sourcePublishedAt });
  if (!schedule) return null;
  const period = scheduledOfferPeriod(schedule);
  if (!period) return null;
  const applied = deal.expirySource === 'approved-original-schedule';
  // An older publisher flattened the label to the unchanged final instant.
  // Check only that specific projection. The original, unchanged receipt must
  // authenticate the reconstructed period before any field can be returned.
  if (applied && !matchingScheduledOffer(deal)) {
    const weekly = schedule.kind === 'weekly';
    if (deal.expires !== period.expires || deal.expiresSource !== period.expiresSource
      || deal.expiresOriginal !== period.expires || deal.expiryDisplayText !== period.expires
      || deal.expiresPrecision !== 'day' || deal.validUntil !== period.validUntil || deal.validFrom !== period.validFrom
      || deal.expiryKind !== (weekly ? 'recurring' : 'end') || deal.dateConfidence !== (weekly ? 'high' : 'low')) return null;
    deal = { ...deal, ...period };
  }
  const receipt = readApprovedExpiryEvidence(deal, { now });
  const published = Date.parse(deal.sourcePublishedAt), verified = Date.parse(deal.metaGraphVerifiedAt);
  const decoded = decodeInstagramShortcodeDate(deal.url), key = canonicalInstagramPostKey(deal.url);
  if (!receipt || receipt.manualDecision !== 'approved' || receipt.sourceText !== deal.metaGraphCaption
    || receipt.originalMedia || receipt.linkedDocument || !key || !decoded
    || !['url.instagramShortcode','instagram-graph-timestamp'].includes(deal.sourcePublishedAtSource)
    || ![deal.url, deal.evidencePostUrl, deal.validity.finalUrl, deal.evidence?.originalPost?.url, deal.postVerification?.finalUrl]
      .filter(Boolean).every(url => canonicalInstagramPostKey(url) === key)
    || !(Math.abs(+decoded - published) <= 60000 && day.format(decoded) === day.format(published))
    || !(verified >= Math.max(+decoded, published) && verified <= Date.parse(deal.approvedAt)
      && Date.parse(deal.approvedAt) <= Date.parse(receipt.verifiedAt) && Date.parse(receipt.verifiedAt) <= +now)
    || latest && !sameObservation(deal, latest, decoded, schedule, now)) return null;
  const entry = policy.reviewedOfferSchedules?.[deal.id];
  // Only an exact reviewed copy binding can resolve a human edit. Even
  // identical staged and live text may contain a newer offer period.
  if (!entry && (fields.has('title') || fields.has('description'))) return null;
  if (!(entry ? matchesReviewedSchedule(deal, receipt, entry, applied)
    : automaticMerchant(deal, receipt, schedule, latest, now, applied))) return null;
  if (applied) {
    if (!matchingScheduledOffer(deal) || deal.validity.expiryDate !== period.validUntil
      || deal.validity.expirySource !== period.expirySource) return null;
    return { schedule, receipt, deal };
  }
  // Never replace a chosen hour or a different offer's deadline. Limit this
  // migration to the parser's original bare first/last day or month boundary.
  const originalDay = deal.validUntil;
  if (deal.expiryKind !== 'end' || deal.validFrom || deal.expiresSource !== 'text'
    || !['deal.structured','url.contentHints.title'].includes(deal.expirySource)
    || deal.validity.expirySource !== deal.expirySource
    || ![originalDay, deal.expires].includes(deal.validity.expiryDate)
    || [deal.expires, deal.expiresOriginal, deal.expiryDisplayText].some(v => v !== originalDay + 'T23:59:59.999Z')) return null;
  const monthEnd = new Date(Date.parse(period.validUntil.slice(0, 7) + '-01') + 31 * 86400000);
  monthEnd.setUTCDate(0);
  if (![schedule.days[0], period.validUntil].includes(originalDay)
    && !(schedule.kind === 'weekly' && originalDay === monthEnd.toISOString().slice(0,10))) return null;
  const next = { ...deal, ...period, validity: { ...deal.validity, expirySource: period.expirySource, expiryDate: period.validUntil } };
  const { sourceText, sourceUrl, verifiedAt } = receipt;
  const rebound = captureApprovedExpiryEvidence(next, { sourceText, sourceUrl, verifiedAt, now });
  if (!rebound || entry && rebound.bindingHash !== entry.resultBinding) return null;
  next.approvedExpiryEvidence = rebound;
  return { schedule, receipt: rebound, deal: next };
}
