import { createHash } from 'node:crypto';

// Display corrections for already published, individually checked offers.
// Checked on 2026-12-29. Never renew a review, change dates or invent a code.
// In particular an expired provider_coupon review stays expired.
const hotelText = 'ca61e10cf4b75a7acd0293cf6bea9845e4c9fc4c3239e68ebd7767cf4d40f77a';
const reviews = new Map([
  // On 31 December the location closes early. No restaurant hours or
  // eligibility for the reduced time window can be inferred from this.
  ['g2-1gkjf0g', {
    brand: 'IKEA', type: 'gutschein', title: '10 € Gutschein: Essen ab 10 €, Einkauf ab 50 € am selben Tag',
    url: 'https://www.ikea.com/at/de/stores/wien-westbahnhof/ikea-wien-westbahnhof-angebote-pub1aba7a60/',
    validUntil: '2026-12-31', source: 'https://www.ikea.com/at/de/stores/wien-westbahnhof/',
    original: 'c2d0d340840abeb57b0d59902dbb8d04cee35741cb9c801afbe1e0bca9a1a6af',
    holiday: true, expirySource: 'url.dateHints',
    instructions: 'ca858d5dabb8f9976fb5bc45bbf250d7f7bf81fa710a72b5d5e664f560371690',
    correct: text => 'Am 31.12.2026 schließt IKEA Wien Westbahnhof um 15 Uhr. Bitte prüfe die Restaurantzeiten vorab. ' + text,
  }],
  ['meta-ig-18101671448672416', {
    brand: 'Napoleon Wien', type: 'rabatt', title: '50 % auf Kindergerichte bis 12 Jahre, Mo–Fr 15:30–17:30',
    url: 'https://www.instagram.com/p/DfZ9qMYsGRG/',
    validUntil: undefined, source: 'https://www.napoleon.wien/2026/11/05/napoleon-kinder-happy-hour-50-auf-kindergerichte/',
    original: '38dd6987a6d91549b32cac6c9b8f86e885ff2378e95b06678d8a7b12d111e431',
    holiday: true, expirySource: 'recurring-schedule',
    instructions: '81136c6d2055e042689cf8f1a1614cd5c37ae9bc10a24498d127c197d3c09239',
    correct: text => 'Am 31.12.2026 schließt das Gasthaus schon um 16 Uhr. Ob die Kinderaktion an diesem Tag gilt, ist offen. ' + text,
  }],
  ['g2-sfff19', {
    brand: 'Alleewirt', type: 'bogo', title: '1+1 Schnitzel gratis mit Gutschein',
    url: 'https://www.gutschein.at/alleewirt/1-plus-1-schnitzel-gratis',
    validUntil: '2026-12-31', source: 'https://www.alleewirt.at/',
    original: '249c616ef45d73aef3159635e02fd4684fd953c59718c95834ebbc00b4ef4c8a',
    // The coupon quotes regular kitchen hours. The restaurant publishes
    // winter hours from 3 November through 31 December, plus a New Year's party.
    correct: text => text.replace('bis 31.12.2026; warme Küche bis 19:30 Uhr.',
      'bis 31.12.2026. Laut Alleewirt gibt es im Winter bis 18:30 Uhr warme Küche. Für die Silvesterparty vorab beim Lokal nachfragen, ob der Gutschein gilt.'),
  }],
  ['meta-ad-1211412704780665', {
    brand: 'Palais Rudolf', type: 'rabatt', title: '20 % auf Hotelaufenthalte 2027 in Wien',
    url: 'https://www.facebook.com/ads/library/?id=1211412704780665',
    validUntil: '2027-01-31', source: 'https://www.miirohotels.com/palaisrudolf', original: hotelText,
    details: 'Buche bis 31.01.2027 und spare 20 % auf deinen Aufenthalt 2027 im Palais Rudolf. Bei Direktbuchung erhältst du zusätzlich 30 € Guthaben für die Baroness Bar.',
    correct: text => text.replace('ein Guthaben für das Restaurant.', '30 € Guthaben für die Baroness Bar im Palais Rudolf.'),
  }],
  ['meta-ad-1179146878096387', {
    brand: 'Hotel Spittelberg', type: 'rabatt', title: '20 % auf Hotelaufenthalte 2027 in Wien',
    url: 'https://www.facebook.com/ads/library/?id=1179146878096387',
    validUntil: '2027-01-31', source: 'https://www.miirohotels.com/spittelberg', original: hotelText,
    details: 'Buche bis 31.01.2027 und spare 20 % auf deinen Aufenthalt 2027 im Hotel Spittelberg. Bei Direktbuchung erhältst du zusätzlich 30 € Guthaben für das Restaurant und die Bar.',
    correct: text => text.replace('ein Guthaben für das Restaurant.', '30 € Guthaben für die Bar und das Restaurant im Hotel Spittelberg.'),
  }],
]);

export function reviewedRedemption(deal, now) {
  const review = reviews.get(deal?.id);
  if (!review || deal.pipelineLifecycle?.stage !== 'published' || deal.pipelineLifecycle.manualDecision !== 'approved'
    || deal.validFrom || deal.validOn || deal.expires !== (review.validUntil ? review.validUntil + 'T23:59:59.999Z' : '')
    || ['brand', 'title', 'url', 'type', 'validUntil'].some(key => deal[key] !== review[key])
    || typeof deal.description !== 'string'
    || createHash('sha256').update(deal.description).digest('hex') !== review.original) return deal;
  if (review.holiday) {
    // Limit this advice to the checked dates in Vienna. Never move a coupon
    // deadline or create, modify or renew an instruction.
    const route = deal.redemption;
    if (!(now instanceof Date && +now >= Date.parse('2026-12-29T18:02:55Z') && +now < Date.parse('2026-12-31T23:00:00Z'))
      || deal.expirySource !== review.expirySource || deal.validity?.status === 'blocked'
      || (route && (route.method !== 'onsite' || route.title !== deal.title || route.sourceUrl !== deal.url
        || typeof route.instructions !== 'string'
        || createHash('sha256').update(route.instructions).digest('hex') !== review.instructions))) return deal;
    return { ...deal, description: review.correct(deal.description) };
  }
  // A changed booking destination or a replaced redemption instruction cancels
  // the hotel-specific correction. Do not copy data out of an unverified hint.
  if (deal.type === 'rabatt' && (deal.redemption?.method !== 'external'
    || deal.redemption.url !== review.source || deal.redemption.title !== deal.title
    || deal.redemption.sourceUrl !== deal.url || deal.redemption.details !== review.details)) return deal;
  return { ...deal, description: review.correct(deal.description) };
}

export { reviewedRedemption as reviewedOffer };
