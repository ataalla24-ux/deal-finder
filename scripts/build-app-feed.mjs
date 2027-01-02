import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { projectEnrichmentDeal } from '../scraper/deal-enrichment-state.js';
import { offerStart, publicOfferEnd, reviewedOffer } from './public-offer-window.mjs';
import { offerTerms } from './offer-terms.mjs';
import { reviewedRedemption } from './reviewed-redemption.mjs';

// Match the v1 readers on iOS, Android and App Clip. New collector fields
// must be explicitly opted in. Never copy a nested object wholesale.
const fields = ('id brand logo logoUrl photoUrl title description type category source url guideUrl guideReviewUntil ' +
  'supplementaryGuideUrl supplementaryGuideReviewUntil expires expiresOriginal expiresPrecision expiryDisplayText ' +
  'expiryEstimated validFrom validUntil validOn validityText distance location address city latitude longitude lat ' +
  'lng lon hot isNew new priority pinnedRank votes publishedAt createdAt hidden').split(' ');
const redemption = 'method publicCode details instructions url sourceUrl title verifiedAt reviewUntil'.split(' ');
const lifecycle = ['stage', 'manualDecision', 'publishedAt'];
function pick(row, keys) {
  return Object.fromEntries(keys.filter(k => Object.hasOwn(row, k)
    && (row[k] == null || ['string', 'number', 'boolean'].includes(typeof row[k]))).map(k => [k, row[k]]));
}
function version(deals) {
  return 'ff1-' + createHash('sha256').update(JSON.stringify(deals)).digest('hex').slice(0, 20);
}
export function buildAppFeed(feed) {
  if (feed.schemaVersion !== 1 || !Array.isArray(feed.deals) || feed.totalDeals !== feed.deals.length
    || feed.feedVersion !== version(feed.deals) || !Number.isFinite(Date.parse(feed.lastUpdated)))
    throw Error('Invalid v1 input feed');
  const seen = new Set(), now = new Date(feed.lastUpdated);
  const deals = feed.deals.map(row => {
    if (typeof row.id !== 'string' || !row.id.trim() || seen.has(row.id)) throw Error('Missing or duplicate live ID');
    seen.add(row.id);
    const review = reviewedOffer(row, now);
    const deal = projectEnrichmentDeal({ ...reviewedRedemption(row, now), ...review?.fields });
    const output = pick(deal, fields);
    const terms = offerTerms(deal);
    if (['gratis','bogo','freebie'].includes(output.type)) output.type = terms.appType;
    const hints = {};
    if (terms.needsApp) hints.app = true;
    if (terms.needsMember) hints.member = true;
    if (terms.withPurchase) hints.purchase = true;
    if (terms.paid && terms.withPurchase) hints.paidQuantity = terms.paid;
    if (Object.keys(hints).length) output.offerHints = hints;
    const start = offerStart(deal);
    if (typeof start === 'string' && start) output.validFrom = start;
    const deadline = publicOfferEnd(deal);
    if (deadline) {
      output.expires = deadline.expires;
      if (output.expiresPrecision !== 'second') output.expiresPrecision = 'minute';
      if (deadline.overnight) {
        output.validFrom = deal.validOn;
        output.validUntil = deadline.until;
        output.expiryDisplayText = new Intl.DateTimeFormat('de-AT', {
          timeZone: 'Europe/Vienna', dateStyle: 'long', timeStyle: 'short',
        }).format(new Date(deadline.expires)) + ' Uhr';
        delete output.validOn;
      }
    }
    if (review) {
      output.expires = review.fields.validUntil + 'T23:59:59.999Z';
      output.expiresPrecision = 'day';
      output.expiryDisplayText = review.fields.validUntil.split('-').reverse().join('.');
      output.expiryEstimated = false;
    }
    if (deal.redemption) output.redemption = pick(deal.redemption, redemption);
    if (deal.pipelineLifecycle) output.pipelineLifecycle = pick(deal.pipelineLifecycle, lifecycle);
    if (Array.isArray(deal.enrichmentFields))
      output.enrichmentFields = deal.enrichmentFields.filter(field => ['description', 'map'].includes(field));
    return output;
  });
  return { schemaVersion: 1, totalDeals: deals.length, lastUpdated: feed.lastUpdated, feedVersion: version(deals), deals };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] || '_site/deals-app.json';
  const feed = JSON.parse(readFileSync('docs/deals.json', 'utf8'));
  const bytes = JSON.stringify(buildAppFeed(feed)) + '\n';
  if (!process.argv.includes('--check')) writeFileSync(file, bytes, { flag: 'wx' });
  if (readFileSync(file, 'utf8') !== bytes) throw Error('App feed differs from verified projection');
  console.log(`App v1: ${feed.totalDeals} deals, ${Buffer.byteLength(bytes)} bytes`);
}
