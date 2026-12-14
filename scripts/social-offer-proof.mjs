import { createHash } from 'node:crypto';
import { canonicalInstagramPostKey, decodeInstagramShortcodeDate } from '../scraper/deal-evidence-utils.js';
import { readApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';

const day = 86400000;
const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
const partial = reason => ({ kind: 'instagram-graph', level: 'partial', reason });
const accountKey = value => String(value || '').toLowerCase().replace(/[._\s-]/g, '');
const postKey = url => typeof url === 'string' && /^https:\/\/(?:www\.)?instagram\.com\/(?:p|reels?|tv)\/[\w-]{5,20}\/?(?:\?[^#\s]*)?$/.test(url)
  ? canonicalInstagramPostKey(url) : '';
const validDay = value => typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const instant = value => typeof value === 'string'
  && /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  && validDay(value.slice(0, 10)) ? Date.parse(value) : NaN;
const repost = row => row && (row.isRepost || row.isReshare || row.isOriginal === false || row.repost
  || row.reshare || row.repostedFrom || /story|repost|reshare/i.test(row.mediaProductType));

// Same narrowly reviewed address AND reservation phone as reviewedGraphOfferMerchant
// in deal-normalization-utils.js. The digest pins that whole caption, including
// the menu, dates and price. This does not establish a reusable account alias.
function reviewedVenue(deal, receipt, latest) {
  return deal.id === 'meta-ig-18106761872167127' && deal.brand === 'Nuje'
    && deal.url === 'https://www.instagram.com/p/Dg5uXzcCKkG/'
    && deal.address === 'Märzstraße 138, 1140 Wien' && deal.evidence?.mediaId === deal.metaGraphMediaId
    && deal.evidence.sourceType === 'hashtag' && deal.evidence.sourceName === '#wienessen'
    && deal.validFrom === '2026-12-14' && deal.validUntil === '2026-12-18'
    && receipt?.sourceHash === 'c8c9c2ec199496756ce6af97759bd5d1e0b7196b55aa8034bde9b1160112e089'
    && !latest?.sourceAccountType && (!latest || Array.isArray(latest.sourceTypes) && Array.isArray(latest.sourceNames)
      && latest.sourceTypes.length === 1 && latest.sourceTypes[0] === 'hashtag'
      && latest.sourceNames.length === 1 && latest.sourceNames[0] === '#wienessen');
}

function merchantIdentity(deal, receipt, latest) {
  const e = deal.evidence, entity = e?.entityResolution;
  const rows = [deal, e, entity, e?.originalPost, deal.postVerification, latest].filter(Boolean);
  const aliases = [...rows.flatMap(row => [row.ownerUsername, row.merchantUsername]), e?.username].filter(Boolean);
  if (rows.some(row => row.scoutUsername) || [entity?.merchantRole, entity?.ownerRole, ...rows.map(row => row.sourceAccountType)]
    .some(role => role && !['unknown', 'merchant'].includes(role))) return '';
  if (!aliases.length && reviewedVenue(deal, receipt, latest)) return 'reviewed-venue';
  const owner = aliases[0];
  if (typeof owner !== 'string' || !/^[a-z0-9._]{2,30}$/.test(owner) || !accountKey(owner) || aliases.some(alias => alias !== owner)
    || deal.sourceAccountType !== 'merchant' || (e?.sourceName?.startsWith?.('@') && e.sourceName !== '@' + owner)) return '';
  if (latest && (latest.ownerUsername !== owner || latest.sourceAccountType !== 'merchant'
    || !Array.isArray(latest.sourceTypes) || !latest.sourceTypes.includes('account')
    || !Array.isArray(latest.sourceNames) || !latest.sourceNames.includes('@' + owner)
    || latest.sourceNames.some(name => typeof name !== 'string' || name.startsWith('@') && name !== '@' + owner))) return '';

  // A missing alias can be bridged by an identical, receipt-bound read
  // directly from the merchant's account. A hashtag alone never bridges it.
  if (receipt && latest && (deal.ownerUsername === owner
    || (deal.brand.toLowerCase().replace(/\s+/g, '.') === owner && receipt.sourceText.includes(deal.brand)))) return 'merchant';
  if (deal.ownerUsername === owner && deal.merchantUsername === owner && e?.username === owner
    && e.mediaId === deal.metaGraphMediaId && (receipt || accountKey(deal.brand) === accountKey(owner))) return 'merchant';
  return '';
}

// Diagnostic only. Neither an archived original nor a recent observation grants
// permission to change a title, period, approval, moderation or availability.
export function socialOfferProof(deal, { now = new Date(), latest } = {}) {
  if (!/^https?:\/\/(?:www\.)?instagram\.com\//i.test(deal?.url)) return null;
  const clock = +new Date(now), key = postKey(deal.url), decoded = decodeInstagramShortcodeDate(deal.url);
  const lifecycle = deal.pipelineLifecycle, e = deal.evidence, original = e?.originalPost, verification = deal.postVerification;
  const media = deal.metaGraphMediaId, text = deal.metaGraphCaption, verified = instant(deal.metaGraphVerifiedAt);
  const known = value => instant(value) >= +decoded && instant(value) <= clock;
  const published = value => instant(value) <= clock && Math.abs(instant(value) - decoded) <= 300000
    && viennaDay.format(instant(value)) === viennaDay.format(decoded);

  const finalUrl = deal.validity?.finalUrl;
  if (!key || !decoded || typeof deal.id !== 'string' || !deal.id.trim() || typeof deal.brand !== 'string' || !deal.brand.trim()
    || typeof media !== 'string' || !/^\d{10,25}$/.test(media)
    || (deal.id.startsWith('meta-ig-') && deal.id !== 'meta-ig-' + media)
    || (finalUrl && postKey(finalUrl) !== key && (!deal.ownerUsername || finalUrl !== 'https://www.' + deal.ownerUsername + '/'))
    || [e?.mediaId, original?.mediaId, verification?.mediaId].some(id => id && id !== media)
    || [deal.evidencePostUrl, deal.post_url, original?.url, original?.postUrl, original?.permalink,
      verification?.originalPostUrl, verification?.finalUrl].some(url => url && postKey(url) !== key)
    || !published(deal.sourcePublishedAt) || !['url.instagramShortcode', 'instagram-graph-timestamp'].includes(deal.sourcePublishedAtSource)
    || !known(deal.metaGraphVerifiedAt) || verified < instant(deal.sourcePublishedAt)) return partial('instagram-post-unbound');
  if (lifecycle?.stage !== 'published' || lifecycle.manualDecision !== 'approved'
    || ![deal.approvedAt, lifecycle.manualDecisionAt, lifecycle.publishedAt].every(known)
    || verified > instant(deal.approvedAt) || (deal.manualDecision && deal.manualDecision !== 'approved')
    || instant(deal.approvedAt) - instant(lifecycle.publishedAt) >= 1000
    || instant(lifecycle.publishedAt) < instant(lifecycle.manualDecisionAt)) return partial('instagram-approval-unbound');
  if (deal.metaGraphVerified !== true || deal.metaGraphAccepted !== true || deal.metaGraphRejection
    || deal.metaGraphBlockingReason || deal.metaGraphIsRepost !== false
    || [deal, e, original, verification, latest].some(repost)) return partial('instagram-blocked-or-repost');
  if (typeof text !== 'string' || !text.trim() || text.length >= 1800 || text.includes('\0') || deal.metaGraphOcrText
    || [deal.caption, original?.caption, verification?.caption].some(value => value && value !== text)
    || /\brepost|throwback|rückblick|abgelaufen|beendet|ausverkauft|sold out|nicht mehr gültig|no longer valid/i.test(text))
    return partial('instagram-caption-unsafe-or-changed');

  const receipt = readApprovedExpiryEvidence(deal, { now });
  if (deal.approvedExpiryEvidence != null && (!receipt || receipt.sourceText !== text || receipt.originalMedia
    || receipt.linkedDocument || !known(receipt.verifiedAt))) return partial('instagram-receipt-changed');
  const ageOnly = latest?.graphAccepted === false && latest.graphRejection === 'post-too-old'
    && latest.blockingReason === 'post-too-old' && instant(latest.verifiedAt) - instant(latest.sourcePublishedAt) > 7 * day;
  if (latest) {
    if (!ageOnly && (latest.graphAccepted !== true || latest.graphRejection || latest.blockingReason))
      return partial('instagram-latest-blocked');
    if (latest.isRepost !== false || latest.mediaId !== media || latest.postKey !== key || postKey(latest.url) !== key
      || latest.caption !== text || latest.ocrText || !known(latest.verifiedAt) || instant(latest.verifiedAt) < verified
      || latest.sourcePublishedAtSource !== 'instagram-graph-timestamp' || !published(latest.sourcePublishedAt)
      || instant(latest.verifiedAt) < instant(latest.sourcePublishedAt)) return partial('instagram-latest-unbound-or-changed');
  }
  const who = merchantIdentity(deal, receipt, latest);
  if (!who) return partial('instagram-merchant-unresolved');
  const today = viennaDay.format(clock);
  const ends = [deal.validUntil, deal.validOn, deal.validity?.expiryDate].filter(Boolean);
  if (deal.validity?.reasons?.length || deal.validity?.status && !['ok', 'warning'].includes(deal.validity.status)
    || new Set(ends).size > 1 || ends.some(end => !validDay(end) || end < today)
    || deal.validFrom && (!validDay(deal.validFrom) || ends.some(end => end < deal.validFrom))
    || deal.expires && !(instant(deal.expires) > clock)) return partial('instagram-period-blocked-or-expired');

  const current = who === 'merchant' && latest && !ageOnly && clock - instant(latest.verifiedAt) <= day;
  return { kind: 'instagram-' + who + '-caption', level: current ? 'current' : 'original',
    reason: current ? 'instagram-merchant-read' : ageOnly ? 'instagram-discovery-age-only' : 'instagram-bound-original',
    verifiedAt: current ? latest.verifiedAt : deal.metaGraphVerifiedAt, sourceUrl: deal.url,
    sourceHash: createHash('sha256').update(text).digest('hex'), text };
}
