import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { copyOfferPeriod, hasReviewedOfferPeriod } from './offer-period-fields.js';

const ID = 'g2-qbviee';
const DISCOVERY_URL = 'https://www.preisjaeger.at/deals/mcdondals-eis-mission-2026-keine-tauschborse-373434';
export const mcflurryPost = 'https://www.instagram.com/p/DgR4gGWlXoD/';
const CAPTION_HASH = '5082d2c74c2f937e889b31c7efda0cb710232959d08a8c7c1652fd6212d244ee';
const PUBLISHED = '2026-11-28T09:00:06.881Z'; // Timestamp encoded in the canonical post shortcode.
const TERMS = 'https://www.mcdonalds.at/mymcdonalds-v1/agb';
const TERMS_HASH = 'f91e5ee1f8ceeb4ec148848c7342fba3b2adb30cd8e3cf7d7c743850a72101dc';
const TITLE = 'McFlurry-Baumschmuck gratis zum großen Klassiker McMenü';
const DESCRIPTION = 'Zum großen Klassiker McMenü erhältst du den McFlurry-Baumschmuck gratis, wenn dir der Gutschein in der McDonald’s-App angezeigt wird. Löse ihn einmalig im teilnehmenden Restaurant in Österreich ein oder füge ihn deiner App-Bestellung hinzu. Prüfe Verfügbarkeit, Servierzeiten und Ablaufdatum in der App. Der Gutschein ist persönlich. Keine Lieferung, Barauszahlung oder Kombination mit weiteren Aktionen.';
const OLD_CARD = '1796080284.804709';
// The dated franchise voucher bounds this review. The Austrian post gives
// no nationwide end date and does not guarantee availability at every branch.
const reviewOpen = now => +now >= Date.parse(PUBLISHED) && +now < Date.parse('2026-12-04T23:00:00Z');
const hash = data => createHash('sha256').update(data).digest('hex');
const artwork = [
  { post: 'https://citiesapps.com/posts/6b09970f1fc7d0b8b26dad90',
    urlHash: '38ed30c3e74d4653a9ea5b8ec51e5145f2e021f5c4f0a4bf8aa6e701138a9551',
    sha256: 'a158e14c3d06ad04e3fca9c1d070bf6538317c79b155345675e828d5dd2c0434', bytes: 59560 },
  { post: 'https://citiesapps.com/posts/6b09221310792a21b7508f84',
    urlHash: '9499bbcf41b6c0c15d4ce46194abd138c3d4cd1e5952b3a74f6d430b8db499a6',
    sha256: '2c989d0a5617da7ce2c3c17e904d1054fa421a42130691e631bd8de4246c3406', bytes: 53324 },
];

const unique = ($, selector, attr) => $(selector).length === 1 && $(selector).attr(attr);

export function readMcflurryPost(html, url, finalUrl) {
  if (url !== mcflurryPost) return null;
  const hold = { sourceUrl: url, blockingReason: 'Originalbeitrag zum McFlurry-Baumschmuck nicht bestätigt.' };
  if (finalUrl !== url || typeof html !== 'string' || html.length > 4_000_000) return hold;
  const $ = load(html);
  const og = unique($, 'meta[property="og:description"]', 'content') || '';
  const caption = og.match(/(?:^| - )mcdonalds_austria (?:on November 28, 2026|am November 28, 2026): "([\s\S]+)"\.?\s*$/u)?.[1];
  if (!caption || hash(caption) !== CAPTION_HASH || unique($, 'link[rel="canonical"]', 'href') !== url
    || unique($, 'meta[property="og:url"]', 'content') !== 'https://www.instagram.com/mcdonalds_austria/p/DgR4gGWlXoD/'
    || unique($, 'meta[property="al:ios:url"]', 'content') !== 'instagram://media?id=4040258837177268739') return hold;
  return { sourceUrl: url, contentHash: CAPTION_HASH, caption, campaignId: ID, sourceKind: 'reviewed-original-post' };
}

async function publicBytes(request, url, type, limit) {
  const response = await request(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (response.status !== 200 || response.url && response.url !== url || !response.body
    || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== type) {
    await response.body?.cancel();
    throw Error('Öffentlicher McFlurry-Beleg nicht verfügbar: ' + new URL(url).hostname);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw Error('McFlurry-Beleg überschreitet die erwartete Größe');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function checkProgramTerms(request) {
  const $ = load(await publicBytes(request, TERMS, 'text/html', 1_500_000));
  $('script,style,noscript,template').remove();
  const terms = $('body').text().replace(/\s+/gu, ' ').match(/Der Gutschein wird automatisch auf Ihrem Konto[\s\S]+?direkt abrufbar sind\./gu);
  if (terms?.length !== 1 || hash(terms[0]) !== TERMS_HASH) throw Error('Einlösebedingungen für österreichische App-Gutscheine geändert');
  return { url: TERMS, contentHash: TERMS_HASH };
}

async function checkArtwork(rule, request) {
  const html = await publicBytes(request, rule.post, 'text/html', 1_500_000);
  const $ = load(html);
  const article = $('article[aria-label="McDonald´s Josef Pfundner GmbH"]');
  const ownerLink = article.find('a[href="/pages/mcdonalds-josef-pfundner-gmbh"]');
  const images = article.find('img[src]').toArray().map(node => $(node).attr('src'))
    .filter(url => hash(url) === rule.urlHash);
  if (unique($, 'link[rel="canonical"]', 'href') !== rule.post || unique($, 'meta[property="og:url"]', 'content') !== rule.post
    || article.length !== 1 || !ownerLink.length || images.length !== 1
    || !article.find('p').toArray().some(node => $(node).text().trim() === 'Verbilligte Gutscheine nur mit der McDonald’s App erhältlich.'))
    throw Error('Händlerbeitrag oder Gutscheinabbildung geändert');
  const bytes = await publicBytes(request, images[0], 'image/webp', rule.bytes);
  if (bytes.length !== rule.bytes || hash(bytes) !== rule.sha256) throw Error('Gutscheinabbildung geändert');
  return { post: rule.post, sha256: rule.sha256 };
}

// This is an explicit queue repair before photo review. All Slack, approval
// and image fields stay attached to their original card until normal refresh.
export async function prepareReviewedMcflurryQueue(deal, { now = new Date(), request = fetch } = {}) {
  if (deal?.id !== ID || deal.url !== DISCOVERY_URL || deal.title !== TITLE || deal.brand !== "McDonald's"
    || deal.slackTs !== OLD_CARD || deal.slackThreadTs !== '1796080257.781099' || !deal.imageApprovalRequired
    || deal.pendingDealImage?.slackMessageTs !== OLD_CARD || deal.pendingDealImage?.sourceURL !== DISCOVERY_URL
    || deal.description !== TITLE + " – McDonald's-Filialen in Wien (Einlösung über die McDonald's-App)"
    || deal.approvedDealImage || deal.photoUrl || deal.approvedAt || deal.publishedAt || deal.rejectedAt
    || deal.pipelineLifecycle?.publishedAt || deal.pipelineLifecycle?.manualDecision !== 'approved'
    || deal.editedInSlack || deal.slackEditedAt || deal.slackFormEditTs || deal.liveEditedAt || deal.forceKeep || deal.isBusiness
    || deal.slackEditedFields?.length || deal.liveEditedFields?.length || deal.campaignId || hasReviewedOfferPeriod(deal)
    || deal.validUntil || deal.validOn || deal.expires || deal.expiryKind !== 'start' || deal.validFrom !== '2026-11-30'
    || !reviewOpen(now)) throw Error('McFlurry-Entwurf oder Belegzeitraum nicht identisch');
  const postHtml = await publicBytes(request, mcflurryPost, 'text/html', 4_000_000);
  const official = readMcflurryPost(postHtml.toString('utf8'), mcflurryPost, mcflurryPost);
  if (official.blockingReason) throw Error(official.blockingReason);
  const [programTerms, vouchers] = await Promise.all([checkProgramTerms(request), Promise.all(artwork.map(rule => checkArtwork(rule, request)))]);
  const prepared = { ...deal, description: DESCRIPTION, url: mcflurryPost,
    distance: 'Teilnahme des gewünschten Restaurants in der McDonald’s-App prüfen',
    ownerUsername: 'mcdonalds_austria', merchantUsername: 'mcdonalds_austria',
    sourcePublishedAt: PUBLISHED, pubDate: PUBLISHED, sourcePublishedAtSource: 'url.instagramShortcode', pubDateSource: 'url.instagramShortcode',
    reviewedSourceCopy: { rule: ID, method: 'reviewed-app-coupon-v1', fields: ['url', 'description', 'distance', 'ownerUsername', 'merchantUsername', 'sourcePublishedAt', 'pubDate', 'expiryKind'],
      sourceUrl: mcflurryPost, contentHash: CAPTION_HASH, discoveryUrl: DISCOVERY_URL, checkedAt: now.toISOString(), programTerms, vouchers } };
  delete prepared.approvalCopyReview;
  // Old URL validation and the game's date hints belong to the separate Eis Mission.
  delete prepared.validity;
  delete prepared.queueValidationCheckedAt;
  copyOfferPeriod(prepared, { expiryKind: 'unknown', expires: '' });
  return prepared;
}

export function mcflurryApprovalHold(deal, evidence, now) {
  if (deal.id !== ID) return '';
  if (deal.url !== mcflurryPost) return 'Die hinterlegte Quelle belegt die Eis Mission, nicht den McFlurry-Baumschmuck.';
  if (!reviewOpen(now)) return 'Aktualisierter Beleg für die Verfügbarkeit des McFlurry-Gutscheins erforderlich.';
  const proof = deal.reviewedSourceCopy;
  if (evidence?.checkedAt !== now.toISOString() || evidence.contentHash !== CAPTION_HASH || evidence.sourceUrl !== mcflurryPost
    || proof?.rule !== ID || proof.sourceUrl !== mcflurryPost || proof.discoveryUrl !== DISCOVERY_URL || proof.contentHash !== CAPTION_HASH
    || proof.programTerms?.url !== TERMS || proof.programTerms.contentHash !== TERMS_HASH
    || !artwork.every((rule, index) => proof.vouchers?.[index]?.post === rule.post && proof.vouchers[index].sha256 === rule.sha256)
    || deal.title !== TITLE || deal.description !== DESCRIPTION) return 'Produkt, Gutschein oder Kaufbedingung im aktuellen McFlurry-Beleg unbestätigt.';
  if (!deal.slackTs || deal.slackTs === OLD_CARD || deal.pendingDealImage?.slackMessageTs !== deal.slackTs
    || deal.pendingDealImage?.sourceURL !== mcflurryPost) return 'Neue Bild- und Angebotsfreigabe für den korrigierten McFlurry-Gutschein ausstehend.';
  return '';
}
