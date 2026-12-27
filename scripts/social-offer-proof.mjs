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

// A later account match can corroborate an approved original. Never copy a
// handle into the live deal or infer current availability from this join.
function corroboratedOwner(deal, receipt, latest, owner) {
  const e = deal.evidence, original = e?.originalPost, verification = deal.postVerification;
  if (!receipt || !latest || latest.graphAccepted !== true || !latest.sourceTypes.includes('account')
    || instant(latest.verifiedAt) < instant(receipt.verifiedAt)
    || !latest.sourceTypes.every(type => ['hashtag','account'].includes(type))
    || !latest.sourceNames.every(name => name === '@' + owner || /^#[\p{L}\d_]+$/u.test(name))
    || /(?:\bregram\b|\bwerbung\b|\banzeige\b|\bkooperation\b|@)/iu.test(receipt.sourceText)) return false;
  if (deal.sourceAccountType === 'unknown' && deal.originSource === 'Meta Instagram Hashtag API'
    && deal.id === 'meta-ig-' + deal.metaGraphMediaId && e?.mediaId === deal.metaGraphMediaId
    && e.sourceType === 'hashtag' && /^#[\p{L}\d_]+$/u.test(e.sourceName)
    && latest.sourceTypes.includes('hashtag') && latest.sourceNames.includes(e.sourceName)
    && deal.caption === receipt.sourceText && e.entityResolution?.resolutionMethod === 'unresolved-owner') {
    // The post must independently name both the merchant and its account's
    // exact Austrian web domain. Substrings, third-party links and similar
    // spellings cannot join a hashtag to a restaurant.
    const name = deal.brand.toLowerCase();
    if (!/^[a-z][a-z0-9]{3,24}$/.test(name) || owner !== name + '.restaurant') return false;
    const tokens = receipt.sourceText.toLowerCase().split(/[\s,!?:;()]+/u).map(word => word.replace(/\.$/, ''));
    return tokens.includes(name) && tokens.includes(name + '-restaurant.at');
  }
  // Legacy crawls can lack the account role. Require two exact original-post
  // references and a subsequent direct read under the same merchant handle.
  return !deal.sourceAccountType && deal.ownerUsername === owner && deal.brand.toLowerCase() === owner
    && original?.status === 'verified-meta-graph' && verification?.status === 'verified-meta-graph'
    && original.ownerUsername === owner && verification.ownerUsername === owner
    && original.url === deal.url && verification.originalPostUrl === deal.url
    && original.captionSample === receipt.sourceText && !original.ocrSample
    && original.checkedAt === deal.metaGraphVerifiedAt && verification.checkedAt === deal.metaGraphVerifiedAt;
}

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
    || (e?.sourceName?.startsWith?.('@') && e.sourceName !== '@' + owner)) return '';
  if (latest && (latest.ownerUsername !== owner || latest.sourceAccountType !== 'merchant'
    || !Array.isArray(latest.sourceTypes) || !latest.sourceTypes.includes('account')
    || !Array.isArray(latest.sourceNames) || !latest.sourceNames.includes('@' + owner)
    || latest.sourceNames.some(name => typeof name !== 'string' || name.startsWith('@') && name !== '@' + owner))) return '';
  if (deal.sourceAccountType !== 'merchant')
    return corroboratedOwner(deal, receipt, latest, owner) ? 'corroborated-account' : '';

  // A missing alias can be bridged by an identical, receipt-bound read
  // directly from the merchant's account. A hashtag alone never bridges it.
  if (receipt && latest && (deal.ownerUsername === owner
    || (deal.brand.toLowerCase().replace(/\s+/g, '.') === owner && receipt.sourceText.includes(deal.brand)))) return 'merchant';
  if (deal.ownerUsername === owner && deal.merchantUsername === owner && e?.username === owner
    && e.mediaId === deal.metaGraphMediaId && (receipt || accountKey(deal.brand) === accountKey(owner))) return 'merchant';
  return '';
}

// A direct account read that aged out of the rolling Graph file. Verify
// the entire original Graph row and the separately approved offer, including
// the original receipt, before replaying the normal account/expiry checks.
// de80063270372fc88f440b41cb91147c04190b51:docs/instagram-graph-post-evidence.json
function reviewedAccountRead(d, clock) {
  if (d.id !== 'instagram-ai-d0f02774b0df' || !d.pipelineLifecycle || !d.approvedExpiryEvidence) return null;
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const keys = ['id','url','title','description','brand','address','type','category','approvedAt','sourceAccountType',
    'ownerUsername','merchantUsername','metaGraphMediaId','metaGraphCaption','metaGraphVerifiedAt','sourcePublishedAt',
    'sourcePublishedAtSource','validFrom','validOn','validUntil','expires','expiryKind','conditions','redemption','price',
    'originalPrice','discount','discountPercent','minimumSpend','couponCode','redemptionCode','redemptionUrl',
    'redemptionConditions','locations','approvedExpiryEvidence'];
  if (digest([keys.map(k => [k, d[k] ?? null]), d.pipelineLifecycle.manualDecisionAt, d.pipelineLifecycle.publishedAt])
    !== 'c63996992d75e552ce7949e88955f062c71d4f3af7189f548ec09b9542bbf821') return null;
  const row = { postKey:'instagram:DgaaIoeiAls', url:d.url, mediaId:d.metaGraphMediaId,
    ownerUsername:'dcip.bistro', sourceAccountType:'merchant', isRepost:false,
    sourcePublishedAt:'2026-12-01T16:27:56.000Z', sourcePublishedAtSource:'instagram-graph-timestamp',
    mediaType:'CAROUSEL_ALBUM', mediaProductType:'FEED', caption:d.metaGraphCaption, ocrText:'',
    graphAccepted:false, graphRejection:'post-too-old', blockingReason:'post-too-old', sourceTypes:['hashtag','account'],
    sourceNames:['#viennafood','@dcip.bistro'], verifiedAt:'2026-12-15T07:25:02.967Z' };
  return instant(row.verifiedAt) <= clock
    && digest(row) === '2149893ae9e12bf60728d5bb00022bcd7b09dca1a4f3078134791c7b5710d85e' ? row : null;
}

// Diagnostic only. Neither an archived original nor a recent observation grants
// permission to change a title, period, approval, moderation or availability.
export function socialOfferProof(deal, { now = new Date(), latest } = {}) {
  if (!/^https?:\/\/(?:www\.)?instagram\.com\//i.test(deal?.url)) return null;
  const clock = +new Date(now), key = postKey(deal.url), decoded = decodeInstagramShortcodeDate(deal.url);
  const archived = latest == null && reviewedAccountRead(deal, clock);
  if (archived) latest = archived;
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
  if (deal.metaGraphRejection === 'missing-vienna-evidence') return partial('instagram-vienna-unconfirmed');
  if (deal.metaGraphVerified !== true || deal.metaGraphAccepted !== true || deal.metaGraphRejection
    || deal.metaGraphBlockingReason || deal.metaGraphIsRepost === true
    || [deal, e, original, verification, latest].some(repost)) return partial('instagram-blocked-or-repost');
  if (deal.metaGraphIsRepost !== false) return partial('instagram-repost-status-unverified');
  if (deal.metaGraphOcrText || latest?.ocrText) return partial('instagram-media-needs-review');
  if (typeof text !== 'string' || !text.trim() || text.length >= 1800 || text.includes('\0')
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
      || latest.caption !== text || !known(latest.verifiedAt) || instant(latest.verifiedAt) < verified
      || latest.sourcePublishedAtSource !== 'instagram-graph-timestamp' || !published(latest.sourcePublishedAt)
      || instant(latest.verifiedAt) < instant(latest.sourcePublishedAt)) return partial('instagram-latest-unbound-or-changed');
  }
  if ([deal.sourceAccountType, e?.entityResolution?.ownerRole, latest?.sourceAccountType]
    .some(role => ['discovery','creator'].includes(role))) return partial('instagram-creator-not-merchant');
  const who = merchantIdentity(deal, receipt, latest);
  if (!who) return partial('instagram-merchant-unresolved');
  const today = viennaDay.format(clock);
  const ends = [deal.validUntil, deal.validOn, deal.validity?.expiryDate].filter(Boolean);
  if (deal.validity?.reasons?.length || deal.validity?.status && !['ok', 'warning'].includes(deal.validity.status)
    || new Set(ends).size > 1 || ends.some(end => !validDay(end) || end < today)
    || deal.validFrom && (!validDay(deal.validFrom) || ends.some(end => end < deal.validFrom))
    || deal.expires && !(instant(deal.expires) > clock)) return partial('instagram-period-blocked-or-expired');

  // Some older cards retained the end only. A caption explicitly announcing
  // a later start must not become "current" on its publication day.
  const start = text.match(/\bvom\s+(\d{1,2})\.(\d{1,2})\.(20\d\d)\s+bis\b/iu);
  const announced = start && [start[3], start[2].padStart(2,'0'), start[1].padStart(2,'0')].join('-');
  const current = !archived && who === 'merchant' && latest && !ageOnly && clock - instant(latest.verifiedAt) <= day
    && (!announced || (announced === deal.validFrom && announced <= today));
  return { kind: 'instagram-' + who + '-caption', level: current ? 'current' : 'original',
    reason: archived ? 'instagram-archived-merchant-original' : current ? 'instagram-merchant-read' : ageOnly ? 'instagram-discovery-age-only' : 'instagram-bound-original',
    verifiedAt: current ? latest.verifiedAt : deal.metaGraphVerifiedAt, sourceUrl: deal.url,
    sourceHash: createHash('sha256').update(text).digest('hex'), text };
}
