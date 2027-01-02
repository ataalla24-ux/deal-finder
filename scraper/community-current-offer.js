import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { isHumanReviewedCommunity } from './community-identity-utils.js';
import { readReviewedCommunityPage, reviewedCommunityPageChecks } from './reviewed-community-pages.js';

const sourceUrl = 'https://stroeck.at/neuigkeiten/newsletter-abonnentinnen/';
const contentHash = 'e4c3f28f0c36f0eb91f1dfc6519c2eacd110f8feaa6d540b61c44107d649c497';
const title = 'Kleiner Kaffee um 1 € bei Newsletter-Anmeldung';
const description = 'Bei der ersten Anmeldung zum Ströck-Newsletter gibt es einen persönlichen Gutschein für ein kleines Kaffeegetränk um 1 €, zum Beispiel eine Melange, einen Verlängerten oder einen Espresso Macchiato. Anmeldung per E-Mail bestätigen und den Gutschein aus der Willkommensmail an der Kassa vorzeigen. Ströck nennt öffentlich keine Einlösefrist oder Liste teilnehmender Filialen.';
const clean = value => String(value || '').replace(/\s+/gu, ' ').trim();

// Reviewed, source-bound signup benefit, not a generic HTTP-200 age bypass.
// Any changed offer text or redemption link requires a new source review.
export function readCommunityCurrentOffer(html, requestedUrl, finalUrl) {
  if (requestedUrl !== sourceUrl) return readReviewedCommunityPage(html, requestedUrl, finalUrl);
  if (finalUrl !== sourceUrl) return null;
  const $ = load(html);
  $('script,style,noscript,template,[hidden],[aria-hidden="true"],.hidden,.visually-hidden,.d-none').remove();
  $('[style]').filter((_, node) => /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test($(node).attr('style'))).remove();
  const article = $('main article.single-article');
  if (article.length !== 1 || $('link[rel="canonical"]').length !== 1
    || $('link[rel="canonical"]').attr('href') !== sourceUrl
    || article.find('.entry-content a[href="https://stroeck.at/newsletter/"]').length !== 1) return null;
  article.find('.entry-meta,.entry-media,script,style,noscript').remove();
  if (createHash('sha256').update(clean(article.text())).digest('hex') !== contentHash) return null;
  return { method: 'reviewed-community-current-offer-v1', sourceUrl, contentHash };
}

export function communityCurrentOfferChecks(deal, health, now) {
  if (deal.url !== sourceUrl) return reviewedCommunityPageChecks(deal, health, now);
  const proof = health?.communityCurrentOffer;
  const noDate = value => /^(?:|k\.?\s*a\.?|unbekannt|siehe originalangebot)$/i.test(clean(value));
  return {
    humanReview: isHumanReviewedCommunity(deal), identity: deal.id === `community:${deal.submissionId}`,
    brand: deal.brand === 'Ströck', title: deal.title === title, description: deal.description === description,
    ...Object.fromEntries(['expires', 'expiresOriginal', 'expiryDisplayText', 'validFrom', 'validUntil', 'validOn', 'end_date']
      .map(field => [field, noDate(deal[field])])),
    http: health?.status === 200 && !health.invalid && !health.transientError && !health.blockedByProtection,
    destination: health?.finalUrl === sourceUrl, fresh: health?.checkedAt === now.toISOString(),
    source: proof?.method === 'reviewed-community-current-offer-v1' && proof.sourceUrl === sourceUrl
      && proof.contentHash === contentHash,
  };
}

export function currentCommunityOffer(deal, health, now) {
  const checks = communityCurrentOfferChecks(deal, health, now);
  if (!checks || Object.values(checks).some(value => !value)) return null;
  const proof = health.communityCurrentOffer;
  return { ...proof, checkedAt: health.checkedAt };
}
