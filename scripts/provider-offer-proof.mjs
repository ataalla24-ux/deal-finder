// Read-only corroboration for the evidence inventory. No queue, issuer or
// network operations. This is not a source for automated edits or removals.
import { cinemaRole, cinemaBinding } from '../scraper/approved-cinema-offer.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const DAY = 86400000;
const sha = value => createHash('sha256').update(value).digest('hex');
const digest = value => sha(JSON.stringify(value));
const fingerprint = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const nonempty = value => typeof value === 'string' && Boolean(value.trim());
const date = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19)
  ? Date.parse(value) : NaN;
const observed = (value, now) => date(value) <= now;
const one = (rows, key, value) => {
  const matches = Array.isArray(rows) ? rows.filter(row => row?.[key] === value) : [];
  return matches.length === 1 ? matches[0] : null;
};
const partial = (kind, reason) => ({ kind, reason, level: 'partial' });
const period = ['validOn', 'validFrom', 'validUntil', 'expires'];
const dealHash = d => digest([d.id, d.url, d.brand, d.title, d.description, ...period.map(key => d[key] ?? '')]);
const https = value => {
  if (!nonempty(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash ? url : null;
  } catch { return null; }
};

// Each read is optional for unrelated deals. A missing receipt never authorizes
// a fallback to approval metadata or the app's own copy.
export function loadProviderProofContext(root = process.cwd()) {
  const read = path => {
    try { return JSON.parse(readFileSync(join(root, path), 'utf8')); } catch { return null; }
  };
  return {
    facts: read('reviews/historical-offer-facts.json'),
    pages: read('docs/live-deal-llm-review.json'),
    locations: read('docs/deal-map-locations.json'),
    maintenance: read('reviews/maintenance-source-evidence.json'),
    manifest: read('reviews/deal-redemptions.json'),
    members: read('docs/deals-pending-member-benefits.json'),
    merchants: read('reviews/vienna-merchant-offer-state.json'),
    coupons: read('reviews/public-shopping-coupons-2026-11-06.json'),
    publicReviews: {
      '2026-12-13': read('reviews/2026-12-13-daily-blog.json'),
      '2026-12-14': read('reviews/2026-12-14-daily-blog.json'),
    },
  };
}

function inPeriod(d, now) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(now);
  return (!d.validFrom || d.validFrom <= today) && (!d.validUntil || d.validUntil >= today)
    && (!d.validOn || d.validOn === today) && (!d.expires || date(d.expires) > now);
}

function result(d, kind, sourceUrl, sourceHash, verifiedAt, fields, now, canRefresh = false) {
  const recent = now - date(verifiedAt) < DAY;
  const current = canRefresh && recent && inPeriod(d, now);
  return { kind, level: current ? 'current' : 'original',
    reason: current ? 'reviewed-source-block-unchanged' : !recent ? 'source-older-than-24h' : 'original-offer-terms-only',
    sourceUrl, sourceHash, verifiedAt, fields };
}

// Only complete, previously reviewed blocks from food-redemption-sources.mjs
// qualify. A redemption route or code, even an unexpired one, does not.
const blocks = new Map([
  ['fc4g-vqsqje', ['IKEA', 'https://www.ikea.com/at/de/stores/wien-nord/']],
  ['g2-1gkjf0g', ['IKEA', 'https://www.ikea.com/at/de/stores/wien-westbahnhof/ikea-wien-westbahnhof-angebote-pub1aba7a60/']],
  ['b1-s5vhj5', ['IKEA', 'https://www.ikea.com/at/de/ikea-family/benefits/']],
  ['g2-31pd49', ['Wiener Laziz Food', 'https://wienerlazizfood.com/']],
]);
function food(d, ctx, now) {
  const [brand, url] = blocks.get(d.id);
  const review = one(ctx.manifest?.reviews, 'dealId', d.id);
  const proof = ctx.maintenance?.foodRedemptions?.pages?.[d.id];
  const rule = review?.recheck;
  const kind = 'official-food-offer-block';
  if (d.brand !== brand || d.url !== url || review?.sourceUrl !== url || rule?.kind !== 'official-food-page'
    || rule.url !== url || !fingerprint(rule.contentHash) || review.expectedTitle !== d.title
    || review.expectedDescription !== d.description || !period.every(key => review.expectedPeriod?.[key] === (d[key] ?? ''))
    || !Array.isArray(review.evidence) || !review.evidence.some(e => e?.url === url && fingerprint(e.sha256) && observed(e.verifiedAt, now))
    || proof?.status !== 'matched' || proof.url !== url || proof.contentHash !== rule.contentHash
    || !observed(proof.checkedAt, now) || proof.checkedAt !== review.verifiedAt
    || (rule.lastMismatchAt && !(date(rule.lastMismatchAt) < date(proof.checkedAt))))
    return partial(kind, 'missing-or-changed-offer-block');
  const end = Math.min(date(proof.checkedAt) + DAY, rule.endExclusive ? date(rule.endExclusive) : Infinity);
  if (!(date(review.reviewUntil) === end && end > date(proof.checkedAt)))
    return partial(kind, 'invalid-offer-block-period');
  return result(d, kind, url, proof.contentHash, proof.checkedAt, ['title', 'terms', ...(d.validUntil ? ['period'] : [])], now, end > now);
}

// Carrier detail captures contain the provider paragraphs BEFORE the generic
// membership disclaimer was appended. Compare those precise paragraphs, not
// site-wide tokens or a similar-sounding title. The newer lane takes priority.
function carrier(d, r, ctx, now, latest) {
  const bad = () => partial(r.kind, 'carrier-terms-changed-or-unavailable');
  const url = r.sourceUrl;
  const provider = r.terms.membership;
  const drei = provider === 'drei-plus' && /^https:\/\/www\.drei\.at\/de\/dreiplus\/ersparnisse\/[a-z0-9-]+\/$/.test(url);
  const magenta = provider === 'magenta-moments' && url === 'https://www.megaplex.at/inhalt/magenta-moments'
    && d.url === 'https://www.magenta.at/magenta-moments';
  if (!(drei && d.url === url || magenta) || r.receipt !== 'carrier-text') return bad();
  const candidates = Array.isArray(ctx.members?.deals)
    ? ctx.members.deals.filter(row => row?.id === d.id || row?.url === url) : [];
  if (candidates.length > 1) return bad();
  const row = candidates[0], e = row?.evidence;
  const cache = ctx.maintenance?.entries?.[url];
  if ((!cache && !row) || (row && !observed(e?.checkedAt, now)) || (cache && !observed(cache.checkedAt, now))) return bad();
  const fromCache = cache && (!row || date(cache.checkedAt) >= date(e.checkedAt));
  const fromMember = row && (!cache || date(e.checkedAt) >= date(cache.checkedAt));
  if (fromCache && (!drei || cache.url !== d.url || cache.brand !== d.brand || cache.status !== 'verified'
    || cinemaRole(d) && cache.cinemaBinding !== cinemaBinding(d)
    || cache.parserVersion !== 3 || cache.sourceKind !== 'official-page-paragraphs'
    || !nonempty(cache.text) || cache.hash !== sha(cache.text) || cache.hash !== r.sourceHash)) return bad();
  if (fromMember && (ctx.members.source !== 'member-benefits-scraper' || row.originSource !== ctx.members.source
    || row.id !== d.id || row.url !== url || row.brand !== r.sourceBrand || row.carrierProvider !== provider
    || magenta && row.carrierOfferKey !== 'magenta-megaplex-cinema'
    || e.type !== 'official-carrier-benefit' || e.sourceUrl !== url || e.provider !== provider
    || row.lastCheckedAt !== e.checkedAt || (row.validUntil || '') !== (d.validUntil || '')
    || !nonempty(e.textSample) || !nonempty(row.description) || !row.description.startsWith(e.textSample + '\n\nBerechtigung: ')
    || e.contentHash !== sha(row.description) || sha(e.textSample.replace(/\s+/g, ' ').trim()) !== r.sourceHash)) return bad();
  const verifiedAt = fromCache ? cache.checkedAt : e.checkedAt;
  if (date(verifiedAt) < date(r.verifiedAt) || latest && (!cache || latest.sourceUrl !== url
    || latest.verifiedAt !== cache.checkedAt || latest.officialText !== cache.text || latest.contentHash !== cache.hash)) return bad();
  return result(d, r.kind, url, r.sourceHash, verifiedAt, ['title', 'terms', 'membership', ...(d.validUntil ? ['period'] : [])], now, true);
}

// Regional centre announcements are not member benefits. Compare the
// unedited merchant terms, branch and validity against the collector record.
// A page status without the underlying terms cannot prove a current offer.
function regionalCentre(d, ctx, now, latest) {
  const unknown = () => partial('centre','centre-conditions-unconfirmed');
  const feed = ctx.members, e = d.evidence;
  if (latest || d.originSource !== 'member-benefits-scraper' || feed?.source !== d.originSource
    || d.source !== 'Wien Mitte The Mall' || d.city !== 'Wien' || d.address !== 'Landstraßer Hauptstraße 1B, 1030 Wien'
    || !/^https:\/\/wienmitte-themall\.at\/angebot\/[a-z0-9-]+\/$/.test(d.url)
    || d.pipelineLifecycle?.stage !== 'published' || d.pipelineLifecycle.manualDecision !== 'approved'
    || d.approvalBlock || !observed(d.approvedAt,now) || d.expiryEstimated || d.validFrom || d.validOn
    || d.expiryKind !== 'end' || !d.validUntil || d.expires !== d.validUntil+'T23:59:59.999Z' || !inPeriod(d,now)
    || d.validity?.finalUrl !== d.url || d.validity.expiryDate !== d.validUntil || d.validity.reasons?.length
    || !['ok','warning'].includes(d.validity.status) || e.sourceUrl !== d.url || e.branchUrl || !fingerprint(e.contentHash)
    || !(date(e.checkedAt) <= date(d.approvedAt)) || !Array.isArray(feed.deals)
    || ['price','originalPrice','discount','discountPercent','minimumSpend','conditions','redemptionConditions',
      'redemption','redemptionCode','redemptionUrl','locations','couponCode','membershipRequired'].some(k => d[k] != null)) return unknown();
  const report = feed.centreReport;
  if (!observed(report?.checkedAt,now) || one(report.pages,'url',d.url)?.status !== 'verified'
    || !Array.isArray(report.held) || report.held.some(r => r?.url === d.url)) return unknown();
  const terms = item => digest([item.id,item.source,item.url,item.brand,item.title,item.description,item.validFrom,
    item.validUntil,item.validOn,item.type,item.category,item.membershipRequired,item.evidence?.contentHash]);
  const rows = feed.deals.filter(row => row?.url === d.url || row?.id === d.id);
  if (rows.length) {
    const row = rows[0], receipt = row.evidence;
    if (rows.length !== 1 || row.approvedAt || row.originSource !== d.originSource || terms(row) !== terms(d)
      || receipt?.type !== e.type || receipt.sourceUrl !== d.url || receipt.branchUrl
      || !(date(e.checkedAt) < date(receipt.checkedAt) && date(receipt.checkedAt) <= now)) return unknown();
    return result(d,'regional-centre-offer',d.url,e.contentHash,receipt.checkedAt,['title','terms','venue','period'],now);
  }
  // The pending list drops published cards. Two original collector captures
  // with identical facts, including the stock and combination restrictions:
  // 71c6687f772827e3442ed8ada15c38ac330cdf9a and 5b38740f2f18f99b4e5a8d0c124b9f747aa33af7
  // docs/deals-pending-member-benefits.json. Do not refresh their timestamps.
  const second = '2026-12-16T15:59:55.314Z';
  if (d.id !== 'benefit-centre-detail-0bfb226965abddc0' || d.approvedAt !== '2026-12-16T23:00:08.526Z'
    || e.checkedAt !== '2026-12-14T12:29:11.608Z' || date(report.checkedAt) < date(second)
    || terms(d) !== '3fc9edfdf2575b4a765c43eaa9654db8b72b9f249c87acdde5b24ed89586b78b') return unknown();
  return result(d,'regional-centre-offer',d.url,e.contentHash,second,['title','terms','venue','period'],now);
}

function merchant(d, r, ctx, now) {
  const key = https(d.url)?.hostname;
  const valid = e => e?.source === 'official-merchant-page' && e.sourceUrl === d.url
    && e.merchantSourceKey === 'merchant-website:' + key && e.extractionMethod === 'merchant-card'
    && e.candidateLane === 'merchant-website-review' && e.directoryLead?.name === d.brand
    && https(e.directoryLead.website)?.hostname === key && nonempty(e.textSample)
    && sha(e.textSample) === r.sourceHash && e.contentHash === r.sourceHash && observed(e.checkedAt, now);
  const state = ctx.merchants?.[d.url];
  const other = one(state?.deals, 'id', d.id);
  if (r.sourceUrl !== d.url || d.originSource !== 'vienna-merchant-website' || !valid(d.evidence)
    || !other || state.status !== 'ok' || other.url !== d.url || other.brand !== d.brand || !valid(other.evidence)
    || !observed(state.checkedAt, now) || date(other.evidence.checkedAt) > date(state.checkedAt)
    || date(other.evidence.checkedAt) < date(d.evidence.checkedAt))
    return partial(r.kind, 'merchant-card-unbound-or-changed');
  // A 304 or lastSuccessfulAt never moves the actual card capture forward.
  return result(d, r.kind, d.url, r.sourceHash, other.evidence.checkedAt, ['title', 'terms'], now, true);
}

function voucher(d, r, ctx, now) {
  const row = one(ctx.coupons?.records, 'id', d.id);
  const review = one(ctx.manifest?.reviews, 'dealId', d.id);
  if (!row || r.sourceUrl !== d.url + '?code=' + d.id.slice(3) || row.source !== r.sourceUrl
    || digest(row) !== r.sourceHash || review?.method !== 'public_code' || review.sourceUrl !== d.url
    || row.observedCode !== review.publicCode || row.merchantDestinationObserved !== review.url
    || row.discountPercent !== r.terms.discountPercent || row.minimumOrderEur !== r.terms.minimumEur
    || row.newCustomersOnly !== r.terms.newCustomersOnly || review.verifiedAt !== r.verifiedAt
    || review.expectedTitle !== d.title || review.expectedDescription !== d.description
    || !one(review.evidence, 'url', row.source)) return partial(r.kind, 'coupon-observation-not-bound');
  return result(d, r.kind, row.source, r.sourceHash, r.verifiedAt, ['title', 'terms', 'discount'], now);
}

// Community drafts, upload metadata and reviewers are never evidence. These
// two offers also have independently observed public terms and exact source
// fingerprints. Store only a one-way binding of the published claim.
function independentReview(d, r, ctx, now) {
  const report = ctx.publicReviews?.[r.reviewDay];
  const failed = () => partial(r.kind, 'independent-merchant-review-unbound');
  if (r.receipt !== 'independent-provider-review' || r.dealId !== undefined || !d.id.startsWith('community:')
    || d.originSource !== 'community-submission' || d.pipelineLifecycle?.manualDecision !== 'approved'
    || !report || report.date !== r.reviewDay || !report.verifiedFacts || digest(report.verifiedFacts) !== r.termsHash
    || (report.validUntil || '') !== (d.validUntil || '') || !Array.isArray(report.sources)
    || !Number.isInteger(r.sourceCount) || r.sourceCount < 2) return failed();
  const sources = report.sources.slice(0, r.sourceCount);
  if (sources.length !== r.sourceCount || digest(sources) !== r.sourceSetHash
    || sources.some(s => s?.status !== 200 || s.url !== s.finalUrl || !https(s.url) || !fingerprint(s.sha256)
      || !Number.isFinite(Date.parse(s.fetchedAt)) || Date.parse(s.fetchedAt) > now
      || !(Math.abs(Date.parse(s.fetchedAt) - Date.parse(s.httpDate)) < 60000))
    || sources[0].url !== d.url || r.sourceUrl !== d.url || sources[0].sha256 !== r.sourceHash
    || Date.parse(sources[0].fetchedAt) !== date(r.verifiedAt)) return failed();
  return result(d, r.kind, r.sourceUrl, r.sourceHash, r.verifiedAt,
    ['title', 'terms', 'price', ...(r.terms.membership ? ['membership'] : []), ...(d.validUntil ? ['period'] : [])], now, true);
}

function archive(d, r, ctx, now) {
  const bad = () => partial(r.kind, 'archived-offer-identity-changed');
  if (r.kind === 'official-venue') {
    return { ...partial(r.kind, 'venue-evidence-only'), sourceUrl: r.sourceUrl, verifiedAt: r.verifiedAt,
      sourceHash: r.sourceHash, fields: r.terms.addressOnly ? ['venue', 'address'] : ['venue'] };
  }
  if (r.kind === 'official-member-campaign') {
    if (r.terms.product === 'TopWash Top/Sensation') {
      // The public app URL only lists stations. Require the exact separate
      // provider page with all eligibility and payment conditions.
      const review = one(ctx.manifest?.reviews, 'dealId', d.id);
      if (r.sourceUrl !== 'https://www.omv.at/de/markenpartner/joe-partner'
        || review?.sourceUrl !== d.url || !one(review.evidence, 'url', r.sourceUrl)) return bad();
    } else {
      const e = d.evidence;
      if (e?.source !== 'official-merchant-press-release' || e.sourceUrl !== d.url || d.url !== r.sourceUrl
        || !observed(e.checkedAt, now) || date(e.checkedAt) > date(r.verifiedAt)
        || !nonempty(e.offerText) || sha(e.offerText) !== r.offerTextHash || e.contentHash !== r.offerPageHash
        || e.offerTiming?.validUntil !== r.terms.validUntil || d.promotionProducts?.length !== 1
        || r.terms.product !== d.promotionProducts[0] || !Array.isArray(d.promotionCampaignProducts)
        || !d.promotionCampaignProducts.includes(r.terms.product)) return bad();
    }
  } else {
    if (r.sourceUrl !== d.url) return bad();
    if (r.kind === 'official-opening-offer') {
      if (!Array.isArray(r.sources) || r.sources.length !== 3 || digest(r.sources) !== r.sourceHash
        || r.sources[0].url !== d.url || r.sources.some(s => !observed(s.checkedAt, now)
          || !fingerprint(s.responseHash) || !fingerprint(s.textHash) || https(s.url)?.hostname !== 'join.evofitness.at')) return bad();
    } else if (r.kind === 'historical-delivery-promotion') {
      // The exact venue's archived offer dialog, never a menu, a delivery
      // platform listing or an expiry inferred from the promotion quota.
      if (https(r.sourceUrl)?.hostname !== 'wolt.com' || !fingerprint(r.dialogHash)) return bad();
    } else if (!['official-voucher', 'official-merchant-offer'].includes(r.kind)) return bad();
  }
  return result(d, r.kind, r.sourceUrl, r.sourceHash, r.verifiedAt,
    ['title', 'terms', ...(r.terms.membership ? ['membership'] : []), ...(r.terms.validUntil ? ['period'] : [])], now);
}

export function providerOfferProof(deal, { now = new Date(), latest, root, context } = {}) {
  const d = deal, time = +now;
  if (!nonempty(d?.id)) return null;
  if (d.flight || d.id.startsWith('flight-')) return partial('flight', 'booking-link-without-provider-fare');
  const ctx = context ?? loadProviderProofContext(root);
  const community = d.id.startsWith('community:') || d.originSource === 'community-submission';
  const r = community ? one(ctx.facts?.records, 'sourceUrl', d.url) : one(ctx.facts?.records, 'dealId', d.id);
  if (community && r?.kind !== 'independent-public-merchant-offer') return null;
  const foodOffer = blocks.has(d.id);
  if (!r && !foodOffer) {
    if (d.evidence?.type === 'official-centre-offer') return regionalCentre(d,ctx,time,latest);
    if (d.id.startsWith('benefit-') || d.id.startsWith('joe-omv-')) return partial('membership', 'membership-terms-unconfirmed');
    if (/^(?:www\.)?(?:heurigen\.)?gutscheine?\.at$/.test(https(d.url)?.hostname)) return partial('voucher', 'coupon-terms-unconfirmed');
    if (['wolt.com', 'foodsharing.at'].includes(https(d.url)?.hostname)
      && (d.redemption || one(ctx.manifest?.reviews, 'dealId', d.id))) return partial('redemption', 'redemption-without-offer-proof');
    return null;
  }
  const kind = foodOffer ? 'official-food-offer-block' : r.kind;
  if (!Number.isFinite(time) || (!observed(d.approvedAt, time) && kind !== 'official-venue')
    || !https(d.url) || !nonempty(d.brand) || !nonempty(d.title) || d.approvalBlock
    || ['invalid', 'expired', 'blocked'].includes(d.validity?.status)
    || d.metaGraphBlockingReason || d.metaGraphIsRepost || latest?.blockingReason || latest?.isRepost
    || latest?.isReshare || latest?.graphAccepted === false || (latest && kind !== 'official-carrier-benefit'))
    return partial(kind, 'source-blocked-or-unbound');
  if (foodOffer) return food(d, ctx, time);
  const { receiptHash, ...receipt } = r;
  if (ctx.facts.version !== 1 || digest(receipt) !== receiptHash || dealHash(d) !== r.dealHash
    || !https(r.sourceUrl) || !fingerprint(r.sourceHash) || !observed(r.verifiedAt, time)
    || !r.terms || (r.terms.validUntil && r.terms.validUntil !== d.validUntil))
    return partial(kind, 'reviewed-offer-or-terms-changed');
  if (kind === 'independent-public-merchant-offer') return independentReview(d, r, ctx, time);
  if (kind === 'official-carrier-benefit') return carrier(d, r, ctx, time, latest);
  if (kind === 'official-merchant-card') return merchant(d, r, ctx, time);
  if (kind === 'documented-voucher') return voucher(d, r, ctx, time);
  return archive(d, r, ctx, time);
}
