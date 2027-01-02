import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { maintainFeedFile, maintainDeals, protectedFields, assessAutomaticExpiry, sourceTexts } from './automatic-deal-maintenance.mjs';
import { hasReviewedOfferPeriod, hasReviewExpiry } from '../scraper/offer-period-fields.js';
import { campaignMetadataAgrees, mediaMarktCampaignPeriod, parseExpiryShape } from '../scraper/expiry-utils.js';
import { decodeInstagramShortcodeDate } from '../scraper/deal-evidence-utils.js';
import { readApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { hasContinuingOfferTiming } from './expiry-embedded-clock-range.mjs';
import { resolveCommunityYearlessDate } from '../scraper/community-review-utils.js';
import { assessLiveDealDuplicates } from './live-deal-duplicates.mjs';
import { auditLiveDealSourceConsistency } from './live-deal-source-consistency.mjs';
import { assessPublishedSources, proofCounts } from './live-offer-proof.mjs';
import { computeDealsFeedVersion } from './deals-feed-contract.mjs';
import { publicOfferEnd } from './public-offer-window.mjs';
import { redactPublishedCommunityDraft } from './community-public-boundary.mjs';
import { stripEnrichmentNotice } from '../scraper/deal-enrichment-state.js';
import { sanitizePublicDealText } from '../scraper/public-deal-text.js';
import { assessLieferandoOfferValidity, lieferandoMenuUrlFor, lieferandoClaimHash, lieferandoEditHash } from '../scraper/lieferando-offer-validity.js';
import { moderationReasonForDeal } from '../scraper/deal-moderation-utils.js';
import { applyLiveDealEditsToBundle } from './live-deal-edits-lib.mjs';

export const INTEGRITY_POLICY = 'reviews/live-deal-integrity-policy.json';
export const INTEGRITY_STATE = 'reviews/live-deal-integrity-state.json';
export const INTEGRITY_REPORT = 'reviews/live-deal-integrity-report.json';
export const INTEGRITY_STATUS = 'docs/deal-integrity-status.json';
export const INTEGRITY_OUTPUTS = [INTEGRITY_STATE, INTEGRITY_REPORT, INTEGRITY_STATUS];
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const read = (root, file, fallback) => {
  try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
};
const write = (root, file, value) => {
  const target = path.join(root, file), bytes = JSON.stringify(value, null, 2) + '\n';
  if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === bytes) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, bytes); fs.renameSync(temporary, target);
};
const periodField = field => /^(?:valid|expir|dateConfidence)/.test(field);
// Failed reads and refreshed observation timestamps do not create a new offer.
// Recovery follows the actual published claims and approval, not mutable API
// health/provenance metadata. A newer positive proof is considered separately.
const recoveryFields = ['id','url','brand','title','description','approvedAt','validOn','validFrom','validUntil',
  'expires','expiryKind','expiresOriginal','expiryDisplayText','flight','couponCode','promotionEvidence',
  'price','originalPrice','discount','discountPercent','minimumSpend','conditions'];
const recoveryFingerprint = original => {
  const deal = sanitizePublicDealText(redactPublishedCommunityDraft({ ...original }));
  deal.description = stripEnrichmentNotice(deal.description);
  return hash(recoveryFields.map(key => [key, deal[key] ?? null]));
};
const clean = value => String(value || '').trim();
const matchingEdits = (deal, edits) => edits.filter(edit => clean(edit.dealId)
  ? clean(edit.dealId) === clean(deal.id) : deal.url && edit.url === deal.url);
function protectedOffer(deal, edits, policy) {
  return deal.forceKeep || deal.liveForceKeep || deal.campaignId || deal.isBusinessAdvertisement || deal.isBusiness
    || matchingEdits(deal, edits).some(edit => edit.forceKeep || edit.restoreDeal || edit.hidden)
    || policy.protectedMerchants?.some(brand => String(brand).toLowerCase() === String(deal.brand).toLowerCase());
}
const assessedCoreFields = ['id','url','sourceUrl','evidencePostUrl','brand','title','description',
  'validOn','validFrom','validUntil','expires','expiryKind','expiresSource','expirySource',
  'expiresOriginal','expiryDisplayText','flight','metaGraphCaption','metaGraphOcrText','postCaption',
  'sourcePublishedAt','sourcePublishedAtSource','approvedAt','approvedExpiryEvidence',
  'forceKeep','liveForceKeep','campaignId','liveEditedFields','slackEditedFields',
  'discount','discountPercent','price','originalPrice','minimumSpend','conditions','promotionEvidence',
  'couponCode','metaGraphMediaId','metaGraphIsRepost','metaGraphBlockingReason','metaGraphVerifiedAt',
  'metaGraphVerified','metaGraphAccepted','ownerUsername','merchantUsername','sourceAccountType','evidence'];
function assessedCoreHash(deals) {
  return hash(deals.map(original => {
    const deal = sanitizePublicDealText({ ...original });
    deal.description = stripEnrichmentNotice(deal.description);
    return assessedCoreFields.map(key => [key, deal[key] ?? null]);
  }));
}
function rowsOf(result) { return Array.isArray(result) ? result : result?.entries || result?.records || result?.results || result?.assessments; }
function assertCoverage(rows, deals, label) {
  if (!Array.isArray(rows) || rows.length !== deals.length || new Set(rows.map(row => row.id)).size !== deals.length
    || rows.some(row => !deals.some(deal => deal.id === row.id))) throw Error(`${label} must assess every deal exactly once`);
}

const lieferandoQuarantine = kind => ['lieferando-current-offer-unverified', 'lieferando-current-offer-ended'].includes(kind);
const editFingerprint = (deal, edits) => hash(matchingEdits(deal, edits));
const deliveryPatchFields = new Set(['title', 'description', 'promotionEvidence']);
const deliveryIdentityFields = new Set(['brand', 'logo', 'logoUrl']);
const offerReadAt = assessment => Date.parse(assessment?.provenance?.checkedAt || assessment?.provenance?.verifiedAt);

// A reviewed public calendar can run out before we can independently verify
// the merchant's end. Keep the approved original for review, separately from
// confirmed expiry. Never promote an inferred deadline or a review TTL.
const elapsedReview = 'reviewed-public-period-elapsed';
// An explicit editorial display limit is not proof that the merchant has
// stopped the offer. Keep the approved original for a potential extension.
// Ignore refresh counters and sorting changes, but never transfer a review
// to different copy, dates, source material, approval or owner instructions.
export function publicationWindowBinding(deal, edits) {
  return hash([recoveryFingerprint(deal), editFingerprint(deal, edits),
    deal.pipelineLifecycle?.manualDecisionAt, deal.pipelineLifecycle?.publishedAt,
    deal.sourcePublishedAt, deal.metaGraphMediaId, deal.metaGraphCaption, deal.metaGraphOcrText,
    deal.postCaption, deal.evidencePostUrl, deal.sourceAccountType, deal.ownerUsername, deal.merchantUsername,
    deal.metaGraphAccepted, deal.metaGraphVerified, deal.approvedExpiryEvidence,
    deal.caption, deal.sourceUrl, deal.evidence?.offerDateSignal, deal.evidence?.offerDateReference,
    deal.evidence?.textSample, deal.evidence?.contentHash, deal.slackFormEditTs, deal.slackEditedAt,
    deal.validityText, deal.expirySource, deal.validity?.expiryDate]);
}

// A verified website import can have a precise final instant despite its
// legacy day label. Hold the unchanged, approved record reversibly, without
// treating a clock extracted from the description as merchant evidence.
function officialClockHold(deal, { now, edits, maintenancePolicy, assessment, source }) {
  const end = deal.validOn || deal.validUntil;
  const proof = deal.evidence, life = deal.pipelineLifecycle;
  if (deal.expirySource !== 'official-website' || deal.expiresSource !== 'url'
    || !['single', 'range', 'end'].includes(deal.expiryKind) || deal.dateConfidence !== 'high'
    || !end || deal.validity?.expiryDate !== end || deal.validity?.status !== 'ok' || deal.validity.reasons?.length
    || !proof?.textSample || proof.sourceUrl !== deal.url || !/^https:\/\//.test(deal.url)
    || !/^[0-9a-f]{64}$/.test(proof.contentHash) || life?.stage !== 'published' || life.manualDecision !== 'approved'
    || !(Date.parse(proof.checkedAt) <= Date.parse(deal.approvedAt)
      && Date.parse(deal.approvedAt) <= Date.parse(life.publishedAt) && Date.parse(life.publishedAt) < Date.parse(deal.expires))
    || deal.expires !== deal.expiresOriginal || deal.expiryDisplayText !== deal.expires
    || assessment?.action !== 'retained' || assessment.eligible || assessment.reason !== 'source-year-or-end-not-confirmed'
    || !source || source.patch
    || source.status === 'confirmedConflict' || source.issues?.some(issue => issue.code !== 'source-claim-review')
    || protectedOffer(deal, edits, maintenancePolicy) || hasReviewExpiry(deal)
    || deal.communityApprovalIssue || deal.metaGraphIsRepost || deal.metaGraphBlockingReason
    || matchingEdits(deal, edits).some(edit => Object.keys(edit).some(periodField) || edit.clearFields?.some(periodField))
    || [...(deal.liveEditedFields || []), ...(deal.slackEditedFields || [])].some(periodField)) return null;
  const deadline = publicOfferEnd(deal);
  if (!deadline || deadline.overnight || deadline.expires !== deal.expires || +now < Date.parse(deadline.expires)) return null;
  return { reason: 'elapsed-approved-official-clock', publicPeriodEnd: end, expires: deadline.expires,
    independentlyConfirmed: false, sourceUrl: proof.sourceUrl, sourceHash: proof.contentHash,
    binding: publicationWindowBinding(deal, edits) };
}

function reviewedWindowHold(deal, { windows, now, edits, maintenancePolicy, assessment, source, latest }) {
  const end = deal.validUntil;
  const window = windows?.[deal.id]?.[end];
  const marker = Date.parse(deal.expires);
  if (!window || !/^\d{4}-\d{2}-\d{2}$/.test(end) || viennaDay.format(now) <= end
    || !['source-year-or-end-not-confirmed','missing-or-conflicting-explicit-end'].includes(assessment?.reason)
    || assessment.action !== 'retained' || assessment.eligible || !source || source.patch || source.issues?.length
    || source.status === 'confirmedConflict' || source.reason === 'public-period-needs-review'
    || protectedOffer(deal, edits, maintenancePolicy) || hasReviewExpiry(deal)
    || deal.flight || deal.expiryEstimated || deal.validOn || deal.metaGraphIsRepost || deal.metaGraphBlockingReason
    || deal.communityApprovalIssue || deal.expiresPrecision !== 'day'
    || !['end','range','month'].includes(deal.expiryKind)
    || deal.validity?.expiryDate && deal.validity.expiryDate !== end
    || deal.validity?.reasons?.length || deal.validFrom && deal.validFrom > end
    || !Number.isFinite(marker) || typeof deal.expires !== 'string' || deal.expires.slice(0,10) !== end
    || (deal.expires !== end+'T23:59:59.999Z' && !(viennaDay.format(marker) === end && viennaDay.format(marker+1) > end))
    || !window.evidence || !/^https:\/\//.test(window.sourceUrl) || window.approvedAt !== deal.approvedAt
    || window.binding !== publicationWindowBinding(deal, edits)) return null;
  const life = deal.pipelineLifecycle;
  const checked = Date.parse(window.checkedAt), published = Date.parse(life?.publishedAt);
  if (life?.stage !== 'published' || life.manualDecision !== 'approved'
    || !(Date.parse(life.manualDecisionAt) <= Date.parse(deal.approvedAt) && Date.parse(deal.approvedAt) <= published
      && published <= checked && checked <= +now) || viennaDay.format(checked) > end) return null;
  // An unchanged post can repeatedly age out of discovery. Only an age
  // rejection may coexist with independent evidence from the organizer.
  const ref = deal.evidence?.offerDateReference;
  if (window.sourceUrl !== deal.url && !(ref?.dealId === deal.id && ref.validUntil === end
    && ref.url === window.sourceUrl && Date.parse(ref.checkedAt) <= checked)) return null;
  if (latest) {
    const ageOnly = latest.blockingReason === 'post-too-old' && latest.graphRejection === 'post-too-old'
      && window.sourceUrl !== deal.url && latest.graphAccepted === false
      && latest.ownerUsername && latest.ownerUsername === deal.ownerUsername && Date.parse(latest.verifiedAt) <= +now;
    if (!deal.metaGraphMediaId || latest.mediaId !== deal.metaGraphMediaId || latest.url !== deal.url
      || (deal.ownerUsername && latest.ownerUsername !== deal.ownerUsername)
      || latest.caption !== deal.metaGraphCaption || clean(latest.ocrText) !== clean(deal.metaGraphOcrText)
      || latest.isRepost !== false || latest.officialText
      || !ageOnly && (latest.blockingReason || latest.graphAccepted !== true || latest.graphRejection)) return null;
  }
  return { reason:'reviewed-display-window', publicPeriodEnd:end, independentlyConfirmed:false,
    approvedAt:deal.approvedAt, checkedAt:window.checkedAt, binding:window.binding };
}
const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', dateStyle: 'short' });
// An archived receipt can confirm the period that was *published*. It is
// never a current page read or permission to change the offer's terms.
const localDate = (d, m, y) => [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-');
const foldCalendar = value => clean(value).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/g, 'ss');
function merchantCalendar(deal, latest, now, start, end) {
  const caption = clean(deal.metaGraphCaption);
  const post = decodeInstagramShortcodeDate(deal.url);
  const verified = Date.parse(deal.metaGraphVerifiedAt);
  const owner = deal.ownerUsername;
  const locationOnly = deal.metaGraphAccepted === false && deal.metaGraphRejection === 'missing-vienna-evidence';
  if (!caption || !post || !/^https:\/\/(?:www\.)?instagram\.com\/(?:p|reels?)\/[\w-]+\/?$/.test(deal.url)
    || [deal.evidencePostUrl, deal.evidence?.originalPost?.url, deal.postVerification?.originalPostUrl]
      .some(url => url && url !== deal.url)
    || deal.evidence?.username && deal.evidence.username !== owner
    || deal.evidence?.mediaId && deal.evidence.mediaId !== deal.metaGraphMediaId
    || deal.postCaption && clean(deal.postCaption) !== caption
    || deal.sourceAccountType !== 'merchant' || !owner || owner !== deal.merchantUsername
    || deal.metaGraphVerified !== true || deal.metaGraphIsRepost !== false
    || !/^\d{10,}$/.test(deal.metaGraphMediaId || '')
    || !locationOnly && (deal.metaGraphAccepted !== true || deal.metaGraphRejection)
    || !['url.instagramShortcode', 'instagram-graph-timestamp'].includes(deal.sourcePublishedAtSource)
    || !(Math.abs(Date.parse(deal.sourcePublishedAt) - +post) <= 60000 && +post <= verified && verified <= +now
      && +post <= Date.parse(deal.approvedAt))
    || viennaDay.format(post) > end || Date.parse(end) - Date.parse(viennaDay.format(post)) > 14 * 86400000
    || [deal, deal.evidence, deal.evidence?.originalPost, latest].some(row => row &&
      (row.isRepost || row.isReshare || row.repost || row.reshare || row.isOriginal === false || row.resharedFrom || row.repostedFrom))
    || latest && (latest.url !== deal.url || latest.mediaId !== deal.metaGraphMediaId
      || latest.ownerUsername !== owner || latest.sourceAccountType !== 'merchant' || latest.isRepost !== false
      || latest.graphAccepted !== true || latest.blockingReason || latest.graphRejection
      || latest.sourcePublishedAtSource !== 'instagram-graph-timestamp'
      || !(verified <= Date.parse(latest.verifiedAt) && Date.parse(latest.verifiedAt) <= +now)
      || !(Math.abs(Date.parse(latest.sourcePublishedAt) - +post) <= 60000)
      || clean(latest.caption) !== caption || clean(latest.ocrText) !== clean(deal.metaGraphOcrText))) return null;

  const receipt = readApprovedExpiryEvidence(deal, { now });
  if (deal.approvedExpiryEvidence && (!receipt || receipt.sourceText !== caption || receipt.sourceUrl !== deal.url)) return null;
  const text = foldCalendar(caption);
  const shape = parseExpiryShape(caption, { now: post, referenceDate: post });
  if (start) {
    if (!receipt || locationOnly || deal.id !== 'meta-ig-' + deal.metaGraphMediaId
      || shape.kind !== 'range' || shape.validFrom !== start || shape.validUntil !== end
      || !/\b(?:gultig|gueltig|aktion|angebot)\s+(?:von|vom)\s*:?\s*\d{1,2}\.\d{1,2}\.20\d{2}\s*[-–—]\s*\d{1,2}\.\d{1,2}\.20\d{2}\b/.test(text)) return null;
    return { kind: 'merchant-explicit-range', text: caption };
  }
  // An incidental "am" or a launch date is insufficient. Require an event
  // day in the original post, the approved card and a second captured copy.
  const day = text.match(/\bam\s+(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/);
  const benefit = /\b\d+\s*\+\s*\d+\b|\b(?:gratis|kostenlos|rabatt|gutschein)\b/i;
  if (!deal.validOn || !day || localDate(...day.slice(1)) !== end || shape.kind !== 'single' || shape.validOn !== end
    || !receipt && !clean(deal.evidence?.offerDateSignal).includes(caption)
    || !benefit.test(caption) || !benefit.test(deal.title)
    || !/\b(?:ab|um)\s+\d{1,2}(?::\d\d)?\s*uhr\b/.test(text)
    || /\b(?:start\w*|beginn\w*|eroffnung|eroeffnung|launch|gepostet|veroffentlicht)\b|\bab\s+(?:dem\s+)?\d+\./.test(text)) return null;
  return { kind: 'merchant-dated-event', text: caption };
}

function carrierCalendar(deal, row, latest, now, end) {
  // A weekly redemption allowance does not extend a fixed travel window.
  // Use only the original provider's intact verified record for this URL.
  const evidence = deal.evidence;
  const checked = Date.parse(row?.checkedAt);
  if (deal.expiryKind !== 'end' || deal.expirySource !== 'deal.structured' || deal.expiresOriginal !== end
    || deal.carrierProvider !== 'drei-plus' || evidence?.type !== 'official-carrier-benefit' || evidence.provider !== 'drei-plus'
    || evidence.sourceUrl !== deal.url || !/^https:\/\/www\.drei\.at\/de\/dreiplus\/ersparnisse\/[a-z0-9-]+\/$/.test(deal.url)
    || row?.url !== deal.url || row.brand !== deal.brand || row.status !== 'verified' || row.blockingReason || row.parserVersion !== 3
    || row.sourceKind !== 'official-page-paragraphs' || typeof row.text !== 'string' || row.text.length > 16000
    || createHash('sha256').update(row.text).digest('hex') !== row.hash
    || !(Date.parse(deal.approvedAt) <= checked && checked <= +now)
    || Date.parse(end) - Date.parse(viennaDay.format(checked)) > 7 * 86400000
    || latest && (latest.blockingReason || latest.officialText !== row.text || latest.sourceUrl !== deal.url)) return null;
  const travel = foldCalendar(row.text).match(/\bgultig fur (?:fahrten|reisen) bis (?:inkl\.?|inklusive|einschliesslich)\s+(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/);
  if (!travel || localDate(...travel.slice(1)) !== end) return null;
  return { kind: 'carrier-fixed-travel-period', text: row.text, checkedAt: row.checkedAt };
}

function publishedCalendarHold(deal, { source, latest, cache, edits, now, start, end, literal, options }) {
  if (!source || !['consistent', 'review'].includes(source.status) || source.issues?.length
    || source.status === 'review' && !['independent-bound-source-unavailable', 'current-source-not-bound-or-not-fresh'].includes(source.reason)
    || deal.expiresSource !== 'text' || deal.expiresPrecision !== 'day'
    || deal.validity.finalUrl !== deal.url || deal.validity.urlStatus !== 'HTTP 200'
    || [...protectedFields(deal, edits)].some(periodField)
    || ![end, deal.expires, end.split('-').reverse().join('.')].includes(literal)) return null;
  const proof = deal.expiryKind === 'end' ? carrierCalendar(deal, cache?.entries?.[deal.url], latest, now, end)
    : merchantCalendar(deal, latest, now, start, end);
  if (!proof) return null;
  const copy = parseExpiryShape(deal.description || '', options);
  if ((copy.validUntil || copy.validOn) !== end || copy.validFrom && copy.validFrom !== start) return null;
  for (const value of [proof.text, deal.metaGraphOcrText, deal.title, deal.description, deal.redemptionConditions].filter(Boolean)) {
    const text = foldCalendar(value);
    if (hasContinuingOfferTiming(text)
      || /\b(?:verlangert|verlaengert|verlangerung|extended|weiterhin|fortgesetzt|bis auf weiteres|am nachsten tag|uber mitternacht|voraussichtlich|unbefristet|dauerhaft|nicht (?:nur |mehr )?(?:am|bis|gultig)|gewinnspiel|teilnahmeschluss|ruckblick)\b/.test(text)
      || deal.expiryKind !== 'end' && /\b(?:jed(?:e|en|es|er)|wochentlich|taglich|monatlich|jahrlich|weekly|every)\b/.test(text)) return null;
    for (const [iso] of text.matchAll(/\b20\d{2}-\d{2}-\d{2}\b/g)) if (iso !== end && iso !== start) return null;
    for (const [, d, m, y] of text.matchAll(/\b(\d{1,2})[./](\d{1,2})[./](20\d{2})\b/g)) {
      const date = localDate(d, m, y);
      if (date !== end && date !== start && !(proof.kind === 'carrier-fixed-travel-period' && date < end
        && text.includes('von ' + d + '.' + m + '.' + y + ' bis'))) return null;
    }
    const shape = parseExpiryShape(value, options);
    if ((shape.validOn || shape.validUntil) && (shape.validOn || shape.validUntil) !== end) return null;
  }
  return { reason: proof.kind, publicPeriodEnd: end, independentlyConfirmed: false, approvedAt: deal.approvedAt,
    literalHash: hash(literal), sourceHash: hash(proof.text), ...(proof.checkedAt ? { checkedAt: proof.checkedAt } : {}) };
}

const isCampaignCard = deal => deal.brand === 'MediaMarkt' && deal.expirySource === 'url.dateHints'
  && ['end','range'].includes(deal.expiryKind);

// Use only the captured first-party HTTP response. The reviewer's verdict,
// suggested dates and removal recommendations never authorize a removal.
function campaignCalendarHold(deal, { report, source, latest, cache, edits, now, start, end, literal, published, options }) {
  if (latest || cache?.entries?.[deal.url] || source?.status !== 'review'
    || source.reason !== 'independent-bound-source-unavailable' || source.issues?.length
    || deal.validity.finalUrl !== deal.url || deal.validity.urlStatus !== 'HTTP 200'
    || deal.expiresPrecision !== 'day' || !['text', 'url', 'url.dateHints'].includes(deal.expiresSource)
    || deal.approvedExpiryEvidence || sourceTexts(deal, latest, now).length
    || [...protectedFields(deal, edits)].some(field => periodField(field)
      || ['brand','title','description','discount','discountPercent','conditions','minimumSpend','price'].includes(field))
    || report?.source !== 'github-live-deal-llm-review' || report.inProgress !== false
    || !Array.isArray(report.targetEvidence)) return null;
  const rows = report.targetEvidence.filter(row => row?.dealID === deal.id);
  if (rows.length !== 1) return null;
  const row = rows[0], checked = Date.parse(row.checkedAt), generated = Date.parse(report.generatedAt);
  if (row.sourceUrl !== deal.url || row.finalUrl !== deal.url || row.finalHost !== 'www.mediamarkt.at'
    || row.status !== 'ok' || row.httpStatus !== 200 || row.invalid !== false || row.transientError !== false
    || row.blockedByProtection !== false || row.reason || row.signals?.mentionsBrand !== true
    || row.signals.mentionsDealTitle !== true || row.signals.mentionsDealTerms !== true
    || !(published <= checked && checked <= generated && generated <= +now && +now - checked <= 86400000)) return null;

  const offer = /^Kaufe 2 Produkte & erhalte [-−]?(\d{1,2}) ?% auf das günstigere(?: Produkt)?[!.]?$/iu;
  const period = mediaMarktCampaignPeriod(row.page?.textSnippet, deal.url);
  // A reused campaign URL must not bind a later promotion to an older card.
  // Wait for BOTH the displayed day and the actual campaign period to elapse.
  if (!period || !campaignMetadataAgrees(row.page, period, now)
    || deal.discountPercent != null && Number(deal.discountPercent) !== period.percent
    || deal.discount || deal.promotionEvidence || deal.couponCode
    || ![deal.title, row.page.heading].every(text => Number(clean(text).match(offer)?.[1]) === period.percent)
    || viennaDay.format(published) > period.end || period.start > end || period.end >= viennaDay.format(now)
    || start && start !== period.start || row.dates?.validFrom && row.dates.validFrom !== period.start
    || ![end, period.end].includes(row.dates?.validUntil) || row.dates.validOn) return null;
  if (literal !== end && literal !== deal.expires) {
    const shape = parseExpiryShape(literal, options);
    if (shape.validUntil !== end || (shape.validFrom || '') !== start) return null;
  }
  for (const value of [deal.description, deal.conditions, deal.redemptionConditions].filter(Boolean)) {
    const shape = parseExpiryShape(value, options);
    if (shape.validOn || shape.validFrom && shape.validFrom !== period.start
      || shape.validUntil && ![end, period.end].includes(shape.validUntil)
      || hasContinuingOfferTiming(value) || /verlängert|weiterhin|unbefristet|dauerhaft|wöchentlich|jeden|erneut/i.test(value)) return null;
  }
  return { reason: 'elapsed-merchant-campaign', publicPeriodEnd: end, merchantPeriod: period,
    sourceUrl: row.sourceUrl, checkedAt: row.checkedAt, approvedAt: deal.approvedAt,
    literalHash: hash(literal), sourceHash: hash(row.page.textSnippet) };
}

// A numeric, yearless range alone cannot establish expiry. For a short reel
// promotion require the complete approved original, a signed-off public copy
// explicitly stating the year, and a matching merchant read on/after its last
// day. Keep the approved deal in reversible calendar review, not expiry history.
function reviewedReelCalendar(deal, { now, source, latest, cache, edits, start, end, literal, published }) {
  const owner = deal.ownerUsername, media = deal.metaGraphMediaId, caption = deal.metaGraphCaption;
  const code = /^https:\/\/www\.instagram\.com\/reel\/([\w-]{5,20})\/$/.exec(deal.url)?.[1];
  const original = deal.evidence?.originalPost, check = deal.postVerification;
  if (!code || !latest || cache?.entries?.[deal.url] || source?.status !== 'review'
    || source.reason !== 'current-source-not-bound-or-not-fresh' || source.issues?.length
    || deal.expiresSource !== 'text' || deal.expiresPrecision !== 'day' || literal !== deal.expires
    || deal.validity.finalUrl !== deal.url || deal.validity.urlStatus !== 'HTTP 200'
    || [...protectedFields(deal, edits)].some(periodField)
    || deal.communityDateReview || deal.approvalBlock || deal.redemptionConditions || deal.conditions
    || deal.manualDecision && deal.manualDecision !== 'approved' || deal.evidence?.entityResolution
    || deal.caption && deal.caption !== caption || deal.liveForceKeep || deal.promotionEvidence
    || deal.metaGraphVerified !== true || deal.metaGraphAccepted !== true || deal.metaGraphRejection
    || deal.metaGraphIsRepost !== false || deal.metaGraphOcrText || original?.ocrSample
    || typeof owner !== 'string' || !/^[a-z0-9._]{2,30}$/.test(owner) || deal.brand !== owner
    || deal.instagramProfileUrl !== 'https://www.instagram.com/' + owner + '/'
    || typeof media !== 'string' || !/^\d{10,25}$/.test(media) || deal.viennaVerified !== true
    || !caption || typeof caption !== 'string' || caption.length >= 1800 || deal.postCaption !== caption
    || original?.captionSample !== caption || original.url !== deal.url || check?.originalPostUrl !== deal.url
    || [deal.evidencePostUrl,deal.post_url].some(url => url && url !== deal.url)
    || [original,check].some(row => row.status !== 'verified-meta-graph' || row.ownerUsername !== owner
      || row.checkedAt !== deal.metaGraphVerifiedAt || row.publicationSource !== 'instagram-graph-timestamp')
    || [deal,deal.evidence,original,check,latest].some(row => row.scoutUsername || row.isRepost || row.isReshare
      || row.repost || row.reshare || row.isOriginal === false || row.repostedFrom || row.resharedFrom
      || row.sourceAccountType && row.sourceAccountType !== 'merchant' || row.mediaId && row.mediaId !== media
      || [row.username,row.ownerUsername,row.merchantUsername].some(name => name && name !== owner))) return null;
  const receipt = readApprovedExpiryEvidence(deal, { now });
  if (!receipt || receipt.sourceText !== caption || receipt.originalMedia || receipt.linkedDocument
    || receipt.sourceUrl !== 'https://www.instagram.com/p/' + code + '/'
    || latest.url !== deal.url || latest.postKey !== 'instagram:' + code || latest.mediaId !== media
    || latest.caption !== caption || latest.ocrText || latest.graphAccepted !== true || latest.graphRejection
    || latest.blockingReason || latest.isRepost !== false || latest.mediaProductType !== 'REELS'
    || latest.ownerUsername !== owner || latest.sourceAccountType !== 'merchant'
    || latest.sourceTypes?.length !== 1 || latest.sourceTypes[0] !== 'account'
    || latest.sourceNames?.length !== 1 || latest.sourceNames[0] !== '@' + owner
    || latest.sourcePublishedAtSource !== 'instagram-graph-timestamp'
    || deal.sourcePublishedAtSource !== 'url.instagramShortcode') return null;

  const matches = matchingEdits(deal, edits), edit = matches[0];
  const post = decodeInstagramShortcodeDate(deal.url), readAt = Date.parse(latest.verifiedAt);
  if (matches.length !== 1 || edit.dealId !== deal.id || edit.url && edit.url !== deal.url
    || edit.updatedAt !== deal.liveEditedAt || edit.clearFields?.length
    || ['title','description','address'].some(key => !deal[key] || edit[key] !== deal[key])
    || !/^.+ \d+[a-z]?, 1\d{3} Wien$/iu.test(deal.address)
    || !caption.includes(deal.address) || !deal.description.includes(deal.address)
    || !post || Math.floor(+post / 1000) * 1000 !== Date.parse(deal.sourcePublishedAt)
    || !(Math.abs(Date.parse(latest.sourcePublishedAt) - +post) <= 300000
      && Date.parse(latest.sourcePublishedAt) <= Date.parse(deal.metaGraphVerifiedAt)
      && Date.parse(deal.metaGraphVerifiedAt) <= Date.parse(deal.approvedAt)
      && Date.parse(deal.approvedAt) <= Date.parse(receipt.verifiedAt) && Date.parse(receipt.verifiedAt) <= published
      && published <= Date.parse(edit.updatedAt) && Date.parse(edit.updatedAt) <= readAt
      && readAt <= +now && +now - readAt < 86400000)
    || viennaDay.format(readAt) < end || viennaDay.format(post) > start || viennaDay.format(published) > start
    || viennaDay.format(Date.parse(edit.updatedAt)) > start || Date.parse(end) - +post > 7 * 86400000) return null;

  const printed = deal.description.match(/^Vom (\d{1,2})\. bis (\d{1,2})\. (\p{L}+) (20\d\d) bei /iu);
  const range = caption.match(/(?:⏰|📅|gültig)\s*(\d{1,2})\.(\d{1,2})\.?\s*[-–—]\s*(\d{1,2})\.(\d{1,2})\.?(?=\s+📍)/iu);
  if (!printed || !range || start >= end || start.slice(0,7) !== end.slice(0,7)
    || ![start,end].every(date => /^20\d\d-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
      && new Date(date).toISOString().startsWith(date))
    || localDate(range[1], range[2], printed[4]) !== start || localDate(range[3], range[4], printed[4]) !== end
    || +printed[1] !== +range[1] || +printed[2] !== +range[3]
    || new Intl.DateTimeFormat('de-AT', { month:'long', timeZone:'Europe/Vienna' }).format(Date.parse(end)) !== printed[3]
    || ![deal.title, caption].every(text => /\b1\s*\+\s*1\b/.test(text) && /\bgratis\b/i.test(text))) return null;
  const other = foldCalendar([caption.replace(range[0],''), deal.description.replace(printed[0],''),deal.title]
    .map(value => value.replace(deal.address,'').replace(/\b1\s*\+\s*1\b/, '')).join(' '));
  if (hasContinuingOfferTiming(other) || /\d|\b(?:vom|bis|ab|um|uhr|immer|taglich|woche\w*|monat\w*|jahr\w*|jed\w*|verlanger\w*|verlaenger\w*|weiter\w*|fortgesetzt|danach|morgen|heute|voraussichtlich|unbefristet|dauerhaft|wieder|erneut|nicht|ruckblick|gewinnspiel|repost|throwback|extended|until|every)\b/iu.test(other)) return null;
  return { reason: 'reviewed-reel-calendar', publicPeriodEnd:end, independentlyConfirmed:false,
    approvedAt:deal.approvedAt, checkedAt:latest.verifiedAt, literalHash:hash(literal), sourceHash:receipt.sourceHash };
}

// An old feed writer can re-import a card after the merchant read ages out
// or leaves the rolling Graph window. Reuse only the original reversible hold,
// never the stale read as evidence for a new decision or a different offer.
function replayReelHold(deal, { now, edits, source, latest, cache, quarantined }) {
  const prior = quarantined.find(row => row.id === deal.id && row.kind === elapsedReview
    && row.fingerprint === recoveryFingerprint(deal) && row.decision?.reason === 'reviewed-reel-calendar');
  if (!prior || prior.recoveredAt || !prior.originalDeal || cache?.entries?.[deal.url]
    || !source || source.issues?.length || source.currentAvailabilityVerified || source.patch) return null;
  const { replayBinding, ...decision } = prior.decision;
  const heldAt = Date.parse(prior.quarantinedAt), observedAt = Date.parse(decision.checkedAt);
  if (decision.decidedAt !== prior.quarantinedAt || decision.publicPeriodEnd !== deal.validUntil
    || !(observedAt <= heldAt && heldAt - observedAt < 86400000 && heldAt <= +now)
    || viennaDay.format(heldAt) <= deal.validUntil || hash(prior.originalDeal) !== hash(deal)
    || replayBinding !== hash([deal, editFingerprint(deal, edits), decision])) return null;
  const receipt = readApprovedExpiryEvidence(deal, { now });
  if (!receipt || receipt.sourceHash !== decision.sourceHash) return null;
  if (latest) {
    if (hash(latest) !== decision.readHash || source.status !== 'review'
      || source.reason !== 'current-source-not-bound-or-not-fresh') return null;
  } else if (source.status !== 'consistent' || source.provenance?.kind !== 'approved-original-receipt'
    || source.provenance.currentRead !== false || source.provenance.sourceHash !== receipt.sourceHash) return null;
  return prior.decision;
}

function reviewedPeriodHold(deal, { now, assessment, source, latest, edits, maintenancePolicy, cache, report, quarantined }) {
  const reviewed = hasReviewedOfferPeriod(deal);
  const campaign = !reviewed && isCampaignCard(deal);
  const reelCalendar = !reviewed && deal.dateConfidence === 'low' && deal.expiryKind === 'range'
    && deal.expirySource === 'url.contentHints.title' && deal.originSource === 'Firecrawl Instagram Gastro #5';
  const confidenceOk = deal.dateConfidence === 'high'
    || deal.dateConfidence === 'medium' && !reviewed && (campaign || deal.expiryKind === 'single');
  if (assessment?.reason !== 'source-year-or-end-not-confirmed' || assessment.action !== 'retained'
    || protectedOffer(deal, edits, maintenancePolicy) || hasReviewExpiry(deal)
    || !confidenceOk && !reelCalendar
    || deal.expiryEstimated || !campaign && deal.expiresDetectedFromUrl
    || deal.validityText || deal.end_date || deal.validity_date || deal.evidence?.offerTiming?.recurring
    || deal.flight || deal.metaGraphIsRepost || deal.metaGraphBlockingReason
    || !['single', 'range', 'end'].includes(deal.expiryKind)
    || [deal.expiresSource, deal.expirySource, deal.validity?.expirySource].some(value =>
      !value || /manual|recurring|schedule|estimate|ttl|observation|unknown/i.test(value))) return null;
  const end = deal.validUntil || deal.validOn, literal = clean(deal.expiresOriginal);
  const start = deal.validFrom || '';
  if (!end || !literal || clean(deal.expiryDisplayText) !== literal || deal.validity.expiryDate !== end
    || deal.validity.startDate && deal.validity.startDate !== start
    || deal.validity.expirySource !== deal.expirySource || deal.validity.reasons?.length
    || !['ok', 'warning'].includes(deal.validity.status)
    || !(deal.expiryKind === 'single' ? deal.validOn && !deal.validUntil && !start
      : !deal.validOn && (deal.expiryKind === 'range' ? start && start <= end : !start))
    || ![end, end + 'T23:59:59.999Z'].includes(deal.expires)
    // Day-precision provider dates end at the Vienna calendar boundary.
    // Preserve the timestamp guard on explicitly reviewed owner periods.
    || viennaDay.format(now) <= end || reviewed && +now <= Date.parse(deal.expires)) return null;
  const lifecycle = deal.pipelineLifecycle, approved = Date.parse(deal.approvedAt);
  const published = Date.parse(lifecycle?.publishedAt), decision = Date.parse(lifecycle?.manualDecisionAt);
  if (lifecycle?.stage !== 'published' || lifecycle.manualDecision !== 'approved'
    || !(decision <= approved && approved <= published && published <= +now)
    || viennaDay.format(published) > end || deal.communityApprovalIssue) return null;
  // An owner may have changed the period since the public card was built.
  // Only edits that reproduce its exact displayed literal are safe to replay.
  const matched = matchingEdits(deal, edits);
  if (matched.some(edit => (edit.clearFields || []).some(periodField)
    || Object.keys(edit).some(key => periodField(key) && edit[key] !== deal[key]))
    || [...(deal.liveEditedFields || []), ...(deal.slackEditedFields || [])].some(key =>
      periodField(key) && !['expiresOriginal', 'expiryDisplayText'].includes(key))) return null;
  const review = deal.communityDateReview;
  const options = { now: new Date(approved), referenceDate: new Date(approved) };
  if (reelCalendar) {
    const held = replayReelHold(deal, { now, edits, source, latest, cache, quarantined });
    if (held) return held;
    const verified = reviewedReelCalendar(deal, { now, source, latest, cache, edits, start, end, literal, published });
    if (!verified) return null;
    const decision = { ...verified, readHash:hash(latest), decidedAt:now.toISOString() };
    return { ...decision, replayBinding:hash([deal, editFingerprint(deal, edits), decision]) };
  }
  if (campaign) return campaignCalendarHold(deal, { report, source, latest, cache, edits, now, start, end, literal, published, options });
  if (!reviewed) return publishedCalendarHold(deal, { source, latest, cache, edits, now, start, end, literal, options });
  if (review || deal.originSource === 'community-submission' || deal.id.startsWith('community:')) {
    if (!deal.submissionId || deal.id !== 'community:' + deal.submissionId || deal.originSource !== 'community-submission'
      || !review || typeof review.yearAnchoredToSubmission !== 'boolean' || review.literal !== literal
      || Date.parse(review.at) !== decision || !(Date.parse(deal.submittedAt) <= decision)
      || !['slack.community-human-review', 'deal.reviewed-period'].includes(deal.expirySource)
      || deal.expiresSource !== deal.expirySource) return null;
  } else if (!matched.some(edit => edit.dealId === deal.id && edit.url === deal.url
    && edit.expiresOriginal === literal && edit.expiryDisplayText === literal
    && Date.parse(edit.updatedAt) === Date.parse(deal.liveEditedAt) && Date.parse(edit.updatedAt) <= +now
    && viennaDay.format(Date.parse(edit.updatedAt)) <= end)) return null;
  if (review?.yearAnchoredToSubmission) {
    // Recheck the existing human-reviewed year. A concert's start clock is
    // never an end clock and the entire local calendar day remains available.
    const match = /^am\s+(\d{1,2})\.(\d{1,2})\.?(?:\s+um\s+(?:[01]?\d|2[0-3]):[0-5]\d(?:\s+Uhr)?)?$/i.exec(literal);
    if (!match || deal.expiryKind !== 'single' || deal.expirySource !== 'slack.community-human-review'
      || decision - Date.parse(deal.submittedAt) > 14 * 86400000
      || resolveCommunityYearlessDate(+match[1], +match[2], new Date(deal.submittedAt)) !== end) return null;
  } else {
    const parsed = parseExpiryShape(literal, options);
    if (!/\b20\d{2}\b/.test(literal) || parsed.confidence !== 'high' || parsed.kind !== deal.expiryKind
      || (parsed.validUntil || parsed.validOn) !== end || (parsed.validFrom || '') !== start) return null;
  }
  // Stale or blocked evidence and disagreements never authorize a hold. A
  // newer source without the reviewed end must go back to a human as well.
  if (!source || source.status === 'confirmedConflict' || source.reason === 'public-period-needs-review'
    || !source.provenance && (latest || source.reason !== 'independent-bound-source-unavailable')) return null;
  const texts = sourceTexts(deal, latest, now);
  if (latest && !texts.some(value => {
    const shape = parseExpiryShape(value, options);
    return (shape.validOn || shape.validUntil) === end;
  })) return null;
  for (const text of [deal.title, deal.description, literal, ...texts].filter(Boolean)) {
    if (/\b(?:jed(?:e|en|es|er)|wöchentlich|monatlich|jährlich|weekly|every|weiterhin|fortgesetzt|über mitternacht|am nächsten tag|verlängert|voraussichtlich|unbefristet|dauerhaft)\b/i.test(text)) return null;
    const shape = parseExpiryShape(text, options);
    if ((shape.validOn || shape.validUntil) && (shape.validOn || shape.validUntil) !== end
      || shape.validFrom && shape.validFrom !== start) return null;
  }
  return { reason: assessment.reason, publicPeriodEnd: end, independentlyConfirmed: false,
    approvedAt: deal.approvedAt, literalHash: hash(literal) };
}

// Current delivery discounts require a positive, recent provider observation.
// A hold is deliberately distinct from an offer expiry. Keep the approved card
// intact so a later exact source confirmation can restore it safely.
export function reconcileLieferandoFreshness(deals, { state, cache = {}, edits = [], policy = {}, maintenancePolicy = {},
  moderation = {}, now = new Date(), assess = assessLieferandoOfferValidity } = {}) {
  const result = { deals: [...deals], quarantined: [], corrections: [], recovered: [], assessments: [] };
  if (policy.lieferandoFreshness?.enabled !== true) return result;
  const maxAge = policy.lieferandoFreshness.maxAgeHours;
  if (!Number.isFinite(maxAge) || maxAge <= 0 || maxAge > 24) throw Error('Invalid Lieferando freshness limit');
  const fresh = assessment => Number.isFinite(offerReadAt(assessment)) && offerReadAt(assessment) <= +now
    && +now - offerReadAt(assessment) < maxAge * 3600000;
  const positive = assessment => ['confirmed', 'changed'].includes(assessment?.status) && fresh(assessment);
  const blocked = deal => protectedOffer(deal, edits, maintenancePolicy)
    || moderationReasonForDeal(deal, moderation)
    || (lieferandoMenuUrlFor(deal) && moderationReasonForDeal({ ...deal, url: lieferandoMenuUrlFor(deal) }, moderation));
  const holds = state.quarantined.filter(row => lieferandoQuarantine(row.kind) && !row.recoveredAt);
  const candidates = [...deals], recoveryRows = new Map(), existing = new Set(deals.map(row => row.id));
  for (const previous of holds) {
    const deal = previous.originalDeal;
    if (!deal || existing.has(previous.id) || previous.id !== deal.id || blocked(deal)
      || !Number.isFinite(Date.parse(deal.approvedAt)) || Date.parse(deal.approvedAt) > +now
      || previous.fingerprint !== recoveryFingerprint(deal) || previous.editFingerprint !== editFingerprint(deal, edits)
      || state.quarantined.some(row => row.id === deal.id && !lieferandoQuarantine(row.kind))
      || assessAutomaticExpiry(deal, { now, edits, policy: maintenancePolicy }).eligible) continue;
    const assessment = assess(deal, { now, cache, edits, policy });
    if (!positive(assessment) || !(offerReadAt(assessment) > Date.parse(previous.quarantinedAt))) continue;
    candidates.push(deal); existing.add(deal.id); recoveryRows.set(deal.id, previous);
  }
  result.deals = [];
  for (const original of candidates) {
    const assessment = assess(original, { now, cache, edits, policy });
    if (!assessment || blocked(original)) { result.deals.push(original); continue; }
    let decision = assessment;
    // The parser owns source/claim/manual-override validation. This integration
    // separately bounds the mutation and refuses malformed success receipts.
    if (['confirmed', 'changed'].includes(decision.status) && !fresh(decision)) {
      decision = { status: 'unverified', reason: 'current-offer-proof-not-fresh', provenance: decision.provenance };
    }
    if (['confirmed', 'changed'].includes(decision.status) && holds.some(row => row.id === original.id
      && row.fingerprint === recoveryFingerprint(original) && !(offerReadAt(decision) > Date.parse(row.quarantinedAt)))) {
      decision = { status: 'unverified', reason: 'current-offer-proof-predates-hold', provenance: decision.provenance };
    }
    const keys = Object.keys(decision.patch || {});
    const identity = decision.merchantIdentity;
    const boundIdentity = identity?.from === original.brand && typeof identity?.to === 'string'
      && identity.to === decision.patch?.brand && decision.provenance?.kind === 'lieferando-discovery-offer-v1'
      && decision.provenance.sourceUrl === original.url;
    if (boundIdentity && blocked({ ...original, brand: identity.to })) {
      if (!recoveryRows.has(original.id)) result.deals.push(original);
      continue;
    }
    if (decision.status === 'changed' && (!keys.length
      || keys.some(key => !deliveryPatchFields.has(key) && !(boundIdentity && deliveryIdentityFields.has(key)))
      || !decision.provenance || policy.sourceBackedCorrections !== true)) {
      decision = { status: 'unverified', reason: 'current-offer-change-needs-safe-patch', provenance: decision.provenance };
    }
    result.assessments.push({ id: original.id, ...decision });
    if (!['confirmed', 'changed'].includes(decision.status)) {
      const kind = decision.status === 'ended' ? 'lieferando-current-offer-ended' : 'lieferando-current-offer-unverified';
      const fingerprint = recoveryFingerprint(original);
      let previous = state.quarantined.find(row => row.id === original.id && row.kind === kind
        && row.fingerprint === fingerprint && !row.recoveredAt);
      const replay = Boolean(previous);
      if (!previous) {
        previous = { id: original.id, fingerprint, kind, quarantinedAt: now.toISOString(), decision,
          editFingerprint: editFingerprint(original, edits), originalDeal: redactPublishedCommunityDraft(structuredClone(original)) };
        state.quarantined.push(previous);
      }
      result.quarantined.push({ id: original.id, kind, decision, ...(replay ? { replay: true } : {}) });
      continue;
    }
    const deal = decision.status === 'changed' ? { ...original, ...decision.patch } : original;
    if (decision.status === 'changed') {
      const correction = { id: original.id, inputHash: recoveryFingerprint(original), resultHash: recoveryFingerprint(deal),
        patch: decision.patch, provenance: decision.provenance, at: now.toISOString(), method: 'current-lieferando-offer' };
      if (!state.corrections.some(row => row.inputHash === correction.inputHash && row.resultHash === correction.resultHash
        && row.method === correction.method)) state.corrections.push(correction);
      result.corrections.push(correction);
    }
    // Confirmed copies also advance the exact observation binding and safely
    // upgrade a forward-proven legacy receipt before the next API read.
    if (decision.correctionLineage || decision.status === 'changed') {
      cache.lieferandoCorrections ||= {};
      const lineage = decision.correctionLineage || { version: 1, dealId: original.id,
        inputHash: decision.inputHash || lieferandoClaimHash(original), resultHash: lieferandoClaimHash(deal),
        observationClaimHash: decision.observationClaimHash || decision.inputHash || lieferandoClaimHash(original),
        sourceHash: decision.provenance.sourceHash || decision.provenance.contentHash,
        sourceKind: decision.provenance.kind, sourceUrl: decision.provenance.sourceUrl,
        approvedAt: original.approvedAt, editHash: lieferandoEditHash(original, edits),
        checkedAt: decision.provenance.checkedAt || decision.provenance.verifiedAt };
      // Persistent edits may overwrite only title/description while retaining
      // the newly corrected promotionEvidence. Bind that exact full replay,
      // not a subset of claim fields or an assumed historical input copy.
      const replayed = applyLiveDealEditsToBundle({ deals: [deal] }, { edits: matchingEdits(deal, edits) },
        { checkedAt: now.toISOString() }).bundle.deals.find(row => row.id === deal.id);
      cache.lieferandoCorrections[original.id] = { ...lineage,
        replayClaimHash: replayed ? lieferandoClaimHash(replayed) : null };
    }
    const prior = recoveryRows.get(original.id);
    if (prior) result.recovered.push({ id: original.id, previous: prior, provenance: decision.provenance });
    // An approved old snapshot may re-enter through an existing collector. A
    // fresh positive proof closes its old hold too, without creating new approval.
    for (const row of holds) if (row.id === original.id && row.fingerprint === recoveryFingerprint(original)
      && row.editFingerprint === editFingerprint(original, edits) && offerReadAt(decision) > Date.parse(row.quarantinedAt)) {
      if (!result.recovered.some(recovery => recovery.previous === row)) result.recovered.push({ id: original.id, previous: row, provenance: decision.provenance });
    }
    result.deals.push(deal);
  }
  return result;
}

// This is a local check over evidence captured by the existing source APIs.
// It cannot fetch a source, invoke a model, approve a deal, or rotate a secret.
export async function runLiveDealIntegrity({ root = process.cwd(), now = new Date(), apply = true } = {}) {
  const policy = read(root, INTEGRITY_POLICY, null);
  if (!policy) return { enabled: false, changed: false };
  if (policy.version !== 1 || typeof policy.enabled !== 'boolean') throw Error('Invalid live deal integrity policy');
  if (!policy.enabled) return { enabled: false, changed: false };
  if (!Number.isFinite(+now)) throw Error('Invalid integrity clock');
  if (!Number.isInteger(policy.expectedCheckIntervalMinutes) || policy.expectedCheckIntervalMinutes < 1
    || policy.expectedCheckIntervalMinutes > 1440) throw Error('Invalid integrity check interval');
  const feed = read(root, 'docs/deals.json', null), input = Array.isArray(feed) ? feed : feed?.deals;
  if (!Array.isArray(input) || input.some(deal => !deal || typeof deal.id !== 'string' || !deal.id.trim())
    || new Set(input.map(deal => deal.id)).size !== input.length) throw Error('Invalid or duplicate live deal IDs');
  const maintenancePolicy = read(root, 'reviews/automatic-maintenance-policy.json', {});
  if (maintenancePolicy.enabled !== true || maintenancePolicy.version !== 1) throw Error('Integrity requires enabled source-backed maintenance');
  const edits = read(root, 'docs/live-deal-edits.json', {}).edits || [];
  const maintenance = await maintainFeedFile({ cwd: root, now, allowAi: false, apply: false,
    confirmedExpirySweep: policy.confirmedExpirySweep === true, includeSourceEvidence: true });
  const sourceEvidence = maintenance.sourceEvidence;
  if (!(sourceEvidence instanceof Map)) throw Error('Missing complete maintenance source context');
  const state = read(root, INTEGRITY_STATE, { version: 1, quarantined: [], corrections: [] });
  if (state.version !== 1 || !Array.isArray(state.quarantined) || !Array.isArray(state.corrections)) throw Error('Invalid integrity recovery state');
  const maintenanceCache = read(root, 'reviews/maintenance-source-evidence.json', {}), beforeCache = JSON.stringify(maintenanceCache);
  const delivery = reconcileLieferandoFreshness(maintenance.deals, { state, edits, policy, maintenancePolicy, now,
    cache: maintenanceCache, moderation: read(root, 'docs/deal-moderation.json', {}) });
  const sourceRows = rowsOf(auditLiveDealSourceConsistency(delivery.deals, { now, sourceEvidence, edits, policy: maintenancePolicy }));
  assertCoverage(sourceRows, delivery.deals, 'Source consistency');
  const quarantined = [...delivery.quarantined], corrections = [...delivery.corrections], review = new Set();
  const remember = (deal, decision, kind) => {
    const fingerprint = recoveryFingerprint(deal);
    if (!state.quarantined.some(row => row.id === deal.id && row.fingerprint === fingerprint && row.kind === kind)) {
      state.quarantined.push({ id: deal.id, fingerprint, kind, quarantinedAt: now.toISOString(),
        decision, originalDeal: redactPublishedCommunityDraft(deal) });
    }
    quarantined.push({ id: deal.id, kind, decision });
  };
  let deals = [];
  for (const original of delivery.deals) {
    let deal = original;
    let row = sourceRows.find(entry => entry.id === deal.id);
    const fields = protectedFields(deal, edits);
    const protectedByOwner = protectedOffer(deal, edits, maintenancePolicy);
    const copyOrPeriodProtected = [...fields].some(field => ['title','description','brand'].includes(field) || periodField(field));
    const previous = state.quarantined.find(entry => entry.id === deal.id
      && !lieferandoQuarantine(entry.kind) && entry.kind !== elapsedReview
      && entry.fingerprint === recoveryFingerprint(deal)
      && entry.originalDeal && recoveryFingerprint(entry.originalDeal) === entry.fingerprint);
    // Losing access to the source must not silently resurrect the exact offer
    // that a previous positive proof quarantined. A changed approved record or
    // an explicit owner restore is assessed normally. The same record needs a
    // newer, affirmative current source read to clear a source contradiction.
    const newlyConfirmed = previous?.kind === 'confirmed-source-conflict' && row.status === 'consistent'
      && row.provenance?.currentRead === true
      && Date.parse(row.provenance.verifiedAt) > Date.parse(previous.quarantinedAt);
    if (previous && !protectedByOwner && !copyOrPeriodProtected && !newlyConfirmed) {
      quarantined.push({ id: deal.id, kind: previous.kind, decision: previous.decision, replay: true });
      continue;
    }
    const priorCorrection = state.corrections.find(entry => entry.id === deal.id
      && entry.method !== 'current-lieferando-offer'
      && entry.inputHash === recoveryFingerprint(deal));
    if (priorCorrection && row.status === 'review' && !protectedByOwner && !copyOrPeriodProtected) {
      remember(deal, { ...row, priorVerifiedCorrection: priorCorrection,
        reason: 'previously-corrected-input-awaiting-current-source' }, 'confirmed-source-conflict');
      continue;
    }
    // A source disagreement is not permission to overwrite an owner's field.
    if (row.status === 'confirmedConflict' && row.quarantineEligible === true
      && policy.confirmedSourceConflictQuarantine === true && !protectedByOwner && !copyOrPeriodProtected) {
      remember(deal, row, 'confirmed-source-conflict'); continue;
    }
    if (row.patch && Object.keys(row.patch).length && policy.sourceBackedCorrections === true && !protectedByOwner) {
      const keys = Object.keys(row.patch);
      const allowed = keys.every(key => ['title','description','validFrom','validOn','validUntil','expires','expiryKind',
        'expiresOriginal','expiryDisplayText','dateConfidence','expirySource','expiresSource'].includes(key));
      if (allowed && row.provenance && !keys.some(key => fields.has(key))
        && !(keys.some(periodField) && [...fields].some(periodField))) {
        deal = { ...deal, ...row.patch };
        const record = { id: deal.id, inputHash: recoveryFingerprint(original), resultHash: recoveryFingerprint(deal),
          patch: row.patch, provenance: row.provenance, at: now.toISOString() };
        if (!state.corrections.some(entry => entry.inputHash === record.inputHash && entry.resultHash === record.resultHash)) state.corrections.push(record);
        corrections.push(record);
        const rechecked = rowsOf(auditLiveDealSourceConsistency([deal], { now, sourceEvidence, edits, policy: maintenancePolicy }))[0];
        assertCoverage([rechecked], [deal], 'Corrected source consistency');
        row = { ...rechecked, correctedIssues: row.issues };
        sourceRows[sourceRows.findIndex(entry => entry.id === deal.id)] = row;
      } else review.add(deal.id);
    }
    if (row.status !== 'consistent') review.add(deal.id);
    deals.push(deal);
  }
  // A corrected date may already have elapsed. Do not publish it for another
  // hour just because the first expiry pass examined the previous date.
  const afterCorrections = maintainDeals(deals, { policy: maintenancePolicy, state: maintenance.state,
    edits, now, sourceEvidence, scheduledExpiryOnly: true,
    confirmedExpirySweep: policy.confirmedExpirySweep === true });
  deals = afterCorrections.deals;
  maintenance.state = afterCorrections.state;
  maintenance.report.hidden.push(...afterCorrections.report.hidden);
  if (maintenancePolicy.automaticExpiry === true && policy.confirmedExpirySweep === true) {
    let report;
    if (deals.some(isCampaignCard)) {
      try { report = read(root, 'docs/live-deal-llm-review.json', null); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; } // no usable optional HTTP receipt
    }
    const assessments = new Map(afterCorrections.report.expiry.assessments.map(row => [row.id, row]));
    const sources = new Map(sourceRows.map(row => [row.id, row]));
    let remaining = Math.min(5, Math.max(0, Math.floor(Number(maintenancePolicy.maxNewHidesPerRun) || 0)));
    deals = deals.filter(deal => {
      const context = { now, edits, maintenancePolicy, report, quarantined:state.quarantined, assessment: assessments.get(deal.id),
        source: sources.get(deal.id), latest: sourceEvidence.get(deal.id), cache: maintenanceCache };
      if (context.assessment?.reason === 'overnight-event-still-running') return true;
      const decision = officialClockHold(deal, context) || reviewedPeriodHold(deal, context)
        || reviewedWindowHold(deal, { ...context, windows:policy.reviewedDisplayPeriods });
      if (!decision) return true;
      const conflict = decision.merchantPeriod && decision.publicPeriodEnd !== decision.merchantPeriod.end;
      if (conflict && policy.confirmedSourceConflictQuarantine !== true) { review.add(deal.id); return true; }
      const kind = conflict ? 'confirmed-source-conflict' : elapsedReview;
      const replay = state.quarantined.some(row => row.id === deal.id && row.kind === kind
        && row.fingerprint === recoveryFingerprint(deal));
      if (!replay && !remaining) { review.add(deal.id); return true; }
      if (!replay) remaining--;
      remember(deal, decision, kind);
      return false;
    });
  }
  const duplicates = assessLiveDealDuplicates(deals, { now, edits, sourceEvidence, policy: maintenancePolicy });
  assertCoverage(duplicates.decisions, deals, 'Duplicate check');
  for (const row of duplicates.decisions) if (row.action === 'review') review.add(row.id);
  for (const pair of duplicates.reviewPairs || []) { review.add(pair.leftId); review.add(pair.rightId); }
  if (policy.confirmedDuplicateRemoval === true) {
    const removals = new Map(duplicates.removals.map(row => [row.id, row]));
    deals = deals.filter(deal => {
      const removal = removals.get(deal.id);
      if (!removal) return true;
      if (!removal.proof || !deals.some(row => row.id === removal.keeperId) || removals.has(removal.keeperId)
        || protectedOffer(deal, edits, maintenancePolicy)) { review.add(deal.id); return true; }
      remember(deal, removal, 'confirmed-duplicate'); return false;
    });
  }
  for (const row of maintenance.report.review || []) review.add(row.id);
  const liveIds = new Set(deals.map(deal => deal.id));
  const restored = [];
  for (const recovery of delivery.recovered) if (liveIds.has(recovery.id)) {
    recovery.previous.recoveredAt = now.toISOString();
    recovery.previous.recoveryProvenance = recovery.provenance;
    restored.push({ id: recovery.id, kind: recovery.previous.kind, provenance: recovery.provenance });
  }
  // Advisory only. Run after all approval, recovery, expiry, copy and duplicate
  // decisions so no new evidence classification can relax a publication gate.
  const sourceAssessment = assessPublishedSources(deals, { now, root, sourceRows, sourceEvidence, state, delivery,
    expiry:afterCorrections.report.expiry,
    pendingFlights:read(root, 'docs/deals-pending-flights.json', {}),
    archivedFlights:read(root, 'reviews/flight-offer-observations.json', {}),
    binding:deal => hash([recoveryFingerprint(deal), editFingerprint(deal,edits),
      deal.pipelineLifecycle?.manualDecisionAt, deal.pipelineLifecycle?.publishedAt, deal.sourcePublishedAt]) });
  assertCoverage(sourceAssessment.rows, deals, 'Source assessment');
  const report = { version: 1, checkedAt: now.toISOString(), sourceAssessment, inputFeedVersion: computeDealsFeedVersion(input),
    assessedCount: input.length, finalCount: deals.length, assessedIds: input.map(deal => deal.id),
    finalIds: deals.map(deal => deal.id), finalAssessedCoreHash: assessedCoreHash(deals), source: sourceRows, duplicates,
    expiry: { initial: maintenance.report.expiry, afterCorrections: afterCorrections.report.expiry }, expired: maintenance.report.hidden,
    corrections: [...maintenance.report.corrected, ...corrections], quarantined,
    lieferando: { assessments: delivery.assessments, restored, maxAgeHours: policy.lieferandoFreshness?.maxAgeHours || null },
    reviewIds: [...review].filter(id => liveIds.has(id)),
    providerRequests: 0, modelRequests: 0, humanApprovalRequiredForNewDeals: true };
  const changed = JSON.stringify(deals) !== JSON.stringify(input);
  if (apply) {
    if (JSON.stringify(maintenanceCache) !== beforeCache) write(root, 'reviews/maintenance-source-evidence.json', maintenanceCache);
    write(root, 'reviews/automatic-deal-maintenance-state.json', maintenance.state);
    write(root, INTEGRITY_STATE, state);
    write(root, INTEGRITY_REPORT, report);
    if (changed) write(root, 'docs/deals.json', Array.isArray(feed) ? deals : { ...feed, deals, totalDeals: deals.length });
    finalizeIntegrityStatus({ root, now });
  }
  return { enabled: true, changed, deals, report, state, maintenance };
}

// Map completion and public-text projection can update metadata after the
// assessment. Bind the status to the actual final feed without claiming those
// later fields were independently source-verified.
export function finalizeIntegrityStatus({ root = process.cwd(), now = new Date() } = {}) {
  const report = read(root, INTEGRITY_REPORT, null);
  if (!report) return null;
  const feed = read(root, 'docs/deals.json', {}), deals = Array.isArray(feed) ? feed : feed.deals;
  if (!Array.isArray(deals) || hash(deals.map(deal => deal.id).sort()) !== hash([...report.finalIds].sort()))
    throw Error('Integrity assessment does not cover the final feed');
  if (assessedCoreHash(deals) !== report.finalAssessedCoreHash) throw Error('Integrity assessment no longer matches final offer content');
  assertCoverage(report.sourceAssessment?.rows, deals, 'Source assessment');
  const sourceAssessment = proofCounts(report.sourceAssessment.rows);
  if (Object.entries(sourceAssessment).some(([key,value]) => report.sourceAssessment[key] !== value))
    throw Error('Source assessment counts no longer match the final feed');
  const policy = read(root, INTEGRITY_POLICY, {});
  const status = { version: 1, checkedAt: report.checkedAt, publishedFeedVersion: computeDealsFeedVersion(deals),
    assessmentInputFeedVersion: report.inputFeedVersion, assessedCount: report.assessedCount, liveCount: deals.length,
    expiredRemoved: report.expired.length,
    reviewedPeriodsQuarantined: report.quarantined.filter(row => row.kind === elapsedReview).length,
    duplicatesRemoved: report.quarantined.filter(row => row.kind === 'confirmed-duplicate').length,
    sourceConflictsQuarantined: report.quarantined.filter(row => row.kind === 'confirmed-source-conflict').length,
    lieferandoUnverifiedQuarantined: report.quarantined.filter(row => row.kind === 'lieferando-current-offer-unverified').length,
    lieferandoEndedQuarantined: report.quarantined.filter(row => row.kind === 'lieferando-current-offer-ended').length,
    lieferandoRestored: report.lieferando?.restored?.length || 0,
    corrected: new Set(report.corrections.map(row => row.id)).size,
    // Keep the existing safety queue separate. This may also include protected
    // edits or duplicate reviews and is not a count of missing evidence.
    reviewRequired: report.reviewIds.length, sourceAssessment,
    expectedCheckIntervalMinutes: policy.expectedCheckIntervalMinutes,
    staleAfter: new Date(Date.parse(report.checkedAt) + 2 * policy.expectedCheckIntervalMinutes * 60000).toISOString(),
    sourceVerification: policy.lieferandoFreshness?.enabled === true
      ? 'available source-bound evidence; unverified dynamic Lieferando offers are held, other unknown evidence remains review'
      : 'available source-bound evidence; unknown evidence remains review',
    providerRequests: 0, modelRequests: 0 };
  write(root, INTEGRITY_STATUS, status);
  return status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runLiveDealIntegrity({ apply: !process.argv.includes('--read-only') });
  console.log(JSON.stringify(result.enabled ? { enabled: true, assessed: result.report.assessedCount,
    live: result.deals.length, expired: result.report.expired.length, quarantined: result.report.quarantined.length,
    corrected: result.report.corrections.length, reviewRequired: result.report.reviewIds.length,
    providerRequests: 0, modelRequests: 0 } : { enabled: false }));
}
