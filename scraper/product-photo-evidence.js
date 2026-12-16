import { createHash } from 'node:crypto';

// Static verification is used by existing public-photo locks. Supplying a
// clock also checks freshness. Neither substitutes for rereading the offer
// at approval time via menuPhotoProduct(deal, freshMenu, now, priorReceipt).
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hash = /^[a-f0-9]{64}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const maxAge = 86400000;
const clean = v => typeof v === 'string' ? v.normalize('NFC').replace(/\s+/gu,' ').trim() : '';
const folded = v => clean(v).toLocaleLowerCase('de-AT').replace(/ß/g,'ss').replace(/[\s,.-]+/g,'');
const menuUrl = /^https:\/\/www\.lieferando\.at\/(?:speisekarte|en\/menu)\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const keys = new Map([
  ['pizza marinara', 'pizza-marinara'],
  ['pizza salami', 'pizza-salami'],
  ['salami pizza', 'pizza-salami'],
  ['pizza margherita', 'pizza'],
  ['schnitzel bowl menü mit pommes', 'schnitzel-bowl-fries'],
  ['schnitzelbox mit pommes', 'schnitzel-box-fries'],
]);
export const menuSubjectKey = value => keys.get(clean(value).toLocaleLowerCase('de-AT'));

export function matchesMenuPlace(deal, place) {
  if (!deal?.id || !place || typeof deal.url !== 'string' || !menuUrl.test(deal.url)
    || deal.category !== 'essen' || deal.submissionId || deal.isBusiness || deal.communitySingleApproval
    || !/^Firecrawl Gastro #\d+$/.test(deal.originSource || deal.source)
    || !folded(deal.brand) || folded(deal.brand) !== folded(place.brand)
    || !/^1(?:0[1-9]|1\d|2[0-3])0$/.test(place.postcode) || !/\d/.test(place.street)) return false;
  const locations = [deal.address, deal.distance, deal.postalCode].map(clean).filter(Boolean);
  if (!locations.some(s => s.includes(place.postcode))) return false;
  for (const loc of locations) {
    const value = loc.replace(/\s*\(Lieferando-Angebot\)$/i, '');
    if (['Wien', place.postcode, place.postcode+' Wien'].includes(value)) continue;
    const hint = value.match(/^(1\d{3}) Wien \(([\p{L} .-]+)\)$/u);
    if (hint && hint[1] === place.postcode && folded(hint[2]) === folded(place.street.replace(/\s+\d.*$/, ''))) continue;
    const street = value.replace(/,?\s+1\d{3} Wien$/, '');
    if (street !== value && !value.endsWith(place.postcode+' Wien')) return false;
    if (folded(street) !== folded(place.street)) return false;
  }
  return true;
}

export function evidenceClock(now) {
  if (typeof now === 'number' || now instanceof Date) return +now;
  return typeof now === 'string' ? Date.parse(now) : NaN;
}

// The existing delivery UI adds exactly this unpriced notice on replay.
// Other edits, including changes to terms or to the body, remain bound.
const approvedDescription = value => typeof value === 'string'
  ? value.replace(/^Details werden ergänzt\. /, '') : value;

// Match only a single, unconditional campaign. A headline price example
// must match the specific card. Never derive the headline price from it.
function matchesCopy(deal, proof) {
  // A conflicting, separately stored term is never overridden by a valid
  // headline. Do not copy rate assertions from a single article to a bundle.
  if (deal.memberOnly || deal.minimumOrder || deal.minOrder || deal.maxDiscount
    || deal.coupon || deal.couponCode || deal.code || deal.promoCode
    || deal.conditions && deal.conditions !== 'Lieferung'
    || deal.terms || deal.redemption || deal.restrictions
    || deal.currency && !['€','EUR'].includes(deal.currency)
    || deal.discount && ![proof.percent, proof.percent+'%', proof.percent+' %'].includes(deal.discount)
    || deal.price != null && deal.price !== '' && deal.price !== proof.priceCents/100
    || deal.originalPrice != null && deal.originalPrice !== '' && deal.originalPrice !== proof.regularPriceCents/100)
    return false;
  const title = clean(deal.title);
  const description = clean(approvedDescription(deal.description));
  const copy = description.split(' – ')[0];
  const claim = /^([1-9]\d?)\s*% (?:Rabatt )?auf ausgewählte Produkte(?:[.;] (.+))?[.]?$/i;
  const euro = n => Math.floor(n/100) + ',' + String(n%100).padStart(2,'0') + ' €';
  const claims = [title, copy.replace(/^Lieferando Super Deals mit /i,'').replace(/ in Wien\.$/i,'')];
  if (deal.promotionEvidence) claims.push(clean(deal.promotionEvidence));
  for (const text of claims) {
    const match = text.match(claim);
    if (!match || Number(match[1]) !== proof.percent) return false;
    if (!match[2]) continue;
    if (match[2] === 'im Super-Deals-Bereich sind rabattierte Artikel ab '+euro(proof.priceCents)+' ausgewiesen'
      && proof.lowestPriceConfirmed) continue;
    if (match[2] === 'mehrere Super-Deal-Gerichte sind z. B. mit '+euro(proof.priceCents)+' statt '
        +euro(proof.regularPriceCents)+' ausgewiesen' && proof.samePriceCount > 1) continue;
    return false;
  }
  const suffix = description.slice(copy.length);
  return !suffix || [deal.distance, deal.address].some(value => suffix === ' – '+clean(value));
}

const binding = (deal, p) => digest([
  'delivery-product-v1', deal.id, deal.url, deal.brand, deal.title, approvedDescription(deal.description), deal.category,
  deal.address || '', deal.distance || '', deal.postalCode || '', deal.originSource || deal.source,
  deal.location || '', deal.validOn || '', deal.validFrom || '', deal.validUntil || '',
  deal.promotionEvidence || '', deal.price ?? null, deal.originalPrice ?? null,
  deal.type || '', deal.expires || '', deal.discount ?? null, deal.currency || '',
  deal.coupon || '', deal.couponCode || '', deal.code || '', deal.minimumOrder ?? null,
  deal.conditions || '', deal.terms || '', deal.redemption || '', deal.promoCode || '',
  deal.restrictions || '', deal.memberOnly || false, deal.minOrder ?? null, deal.maxDiscount ?? null,
  p.restaurantId, p.brand, p.postcode, p.street, p.product, p.key, p.percent, p.priceCents, p.regularPriceCents,
  p.descriptionHash,
]);
const receipt = p => digest([p.binding,p.itemId,p.menuHash,p.observedAt,p.sourceAt,p.expiresAt,p.lowestPriceConfirmed,p.samePriceCount]);

export function bindMenuProduct(deal, product) {
  const proof = { ...product, binding: binding(deal,product) };
  return { ...proof, receipt: receipt(proof) };
}

export function menuPhotoProductMatches(deal, proof, now) {
  if (!proof || proof.version !== 1 || typeof proof.product !== 'string'
    || ['sourceAt','observedAt','expiresAt','itemId','menuHash','descriptionHash','restaurantId','street','postcode','brand']
      .some(k => typeof proof[k] !== 'string')
    || proof.product !== clean(proof.product) || !proof.key || proof.key !== menuSubjectKey(proof.product)
    || !matchesMenuPlace(deal,proof) || !matchesCopy(deal,proof)
    || !uuid.test(proof.itemId) || !/^[1-9]\d{0,15}$/.test(proof.restaurantId)
    || !hash.test(proof.menuHash) || !hash.test(proof.descriptionHash)
    || !Number.isInteger(proof.percent) || proof.percent < 1 || proof.percent >= 100
    || !Number.isSafeInteger(proof.regularPriceCents) || proof.regularPriceCents > 99999
    || !Number.isSafeInteger(proof.priceCents) || proof.priceCents < 1
    || proof.priceCents*100 !== proof.regularPriceCents*(100-proof.percent)
    || typeof proof.lowestPriceConfirmed !== 'boolean'
    || !Number.isInteger(proof.samePriceCount) || proof.samePriceCount < 1 || proof.samePriceCount > 100
    || proof.binding !== binding(deal,proof) || proof.receipt !== receipt(proof)) return false;
  const source = Date.parse(proof.sourceAt), read = Date.parse(proof.observedAt), expires = Date.parse(proof.expiresAt);
  if (!(source<=read && read<expires && expires===source+maxAge)) return false;
  if (now === undefined) return true;
  const t = evidenceClock(now);
  return read <= t && t < expires;
}
