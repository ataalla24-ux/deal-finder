import { captureApprovedExpiryEvidence, readApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { canonicalInstagramPostKey } from '../scraper/deal-evidence-utils.js';
import { extractActiveOfferWindow } from '../scraper/instagram-ai-validity-utils.js';
import { hasReviewedOfferPeriod, offerPeriodFields } from '../scraper/offer-period-fields.js';

const id = 'meta-ig-18102211919690934';
const originalUrl = 'https://www.instagram.com/reel/DgqUWy8uXL2/';
const originalKey = canonicalInstagramPostKey(originalUrl);
const originalSourceHash = '18c5516088a58aab6610824cec5c224c12d8a128df371a241cb81017a1246148';
const start = '2026-12-11';
const mistakenEnd = `${start}T23:59:59.999Z`;
const period = 'Ab 11.12.2026 (solange der Vorrat reicht)';
const periodSource = 'approved-original-start';
const manualPeriodFields = new Set([...offerPeriodFields, 'validity']);

function hasLockedPeriod(deal, edits) {
  if (deal.forceKeep || deal.liveForceKeep || hasReviewedOfferPeriod(deal)) return true;
  const liveFields = deal.liveEditedFields || [];
  const slackFields = deal.slackEditedFields || [];
  if ((deal.liveEditedAt && !liveFields.length)
    || ((deal.slackEditedAt || deal.slackFormEditTs || deal.editedInSlack) && !slackFields.length)) return true;
  if ([...liveFields, ...slackFields].some(field => manualPeriodFields.has(field))) return true;
  return edits.some(edit => (edit.dealId ? edit.dealId === deal.id : edit.url === deal.url)
    && (edit.hidden || edit.restoreDeal || edit.forceKeep
      || [...Object.keys(edit), ...(edit.clearFields || [])].some(field => manualPeriodFields.has(field))));
}

/** Forward-only correction of the named legacy false single-day record. */
export function repairApprovedSocialStart(deal, { now = new Date(), edits = [], latestEvidence } = {}) {
  if (deal?.id !== id || deal.brand !== 'Nascheck' || canonicalInstagramPostKey(deal.url) !== originalKey
    || deal.metaGraphMediaId !== '18102211919690934' || deal.metaGraphAccepted !== true
    || deal.metaGraphVerified !== true || deal.metaGraphIsRepost !== false || deal.metaGraphBlockingReason
    || deal.metaGraphOcrText || deal.expiresDetectedFromUrl || hasLockedPeriod(deal, edits)
    || deal.validFrom !== start || deal.validOn !== start || deal.validUntil !== start || deal.expiryKind !== 'single'
    || [deal.expires, deal.expiresOriginal, deal.expiryDisplayText].some(value => value !== mistakenEnd)
    || deal.expirySource !== 'url.contentHints.title' || deal.expiresSource !== 'text'
    || deal.end_date || deal.validity_date || deal.validityText) return deal;

  const receipt = readApprovedExpiryEvidence(deal, { now });
  if (!receipt || receipt.sourceHash !== originalSourceHash || receipt.sourceText !== deal.metaGraphCaption
    || receipt.manualDecision !== 'approved' || receipt.originalMedia || receipt.linkedDocument) return deal;
  if (latestEvidence && (canonicalInstagramPostKey(latestEvidence.url) !== originalKey
    || latestEvidence.mediaId !== deal.metaGraphMediaId || latestEvidence.graphAccepted !== true
    || latestEvidence.blockingReason || latestEvidence.isRepost || latestEvidence.ocrText
    || latestEvidence.caption !== receipt.sourceText)) return deal;

  const window = extractActiveOfferWindow(receipt.sourceText, { pubDate: receipt.sourcePublishedAt, now });
  if (window?.kind !== 'start' || window.startDate?.toISOString().slice(0, 10) !== start || window.endDate
    || !/\bsolange der Vorrat reicht\b/i.test(receipt.sourceText)) return deal;

  const next = { ...deal, expires: '', expiresOriginal: period, expiryDisplayText: period,
    expiresPrecision: '', expiryKind: 'start', expirySource: periodSource, expiresSource: periodSource };
  delete next.validUntil;
  delete next.validOn;
  if (next.validity) next.validity = { ...next.validity, expiryDate: '', expirySource: periodSource };
  const rebound = captureApprovedExpiryEvidence(next, { sourceText: receipt.sourceText,
    sourceUrl: receipt.sourceUrl, verifiedAt: receipt.verifiedAt, now });
  if (!rebound) return deal;
  next.approvedExpiryEvidence = rebound;
  return next;
}
