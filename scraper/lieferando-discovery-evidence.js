import { createHash } from 'node:crypto';

const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const fold = value => clean(value).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/g, 'ss').replace(/[^a-z0-9]/g, '');
const menuPattern = /^https:\/\/www\.lieferando\.at\/(?:speisekarte|en\/menu)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const viennaPostal = /^1(?:0[1-9]|1\d|2[0-3])0$/;
const maxAge = 24 * 3600000;
const maxBytes = 8 * 1024 * 1024;
export const LIEFERANDO_DISCOVERY_ORIGIN = 'https://rest.api.eu-central-1.production.jet-external.com';

// First-party restaurant identities observed on 2026-12-10. Pizza/Marden IDs
// and streets also match independently saved menu NEXT_DATA. Cio's exact menu
// alias was already reviewed; its discovery ID is bound to that same branch.
const knownRestaurants = {
  'pizza-vip-1220-wien': { id: '10544633', name: 'Pizza V.I.P', street: 'Erzherzog-Karl-Straße 60', postalCode: '1220' },
  'marden-1120-wien': { id: '21502809', name: 'Marden', street: 'Rosaliagasse 1', postalCode: '1120' },
  'cios-grill-am-schwedenplatz-franz-josefs-kai': { id: '21503360', name: "Cio's Grill am Schwedenplatz", street: 'Franz-Josefs-Kai 15', postalCode: '1010' },
};

function identityFor(deal, menuUrl) {
  if (!deal?.id || !Number.isFinite(Date.parse(deal.approvedAt)) || typeof menuUrl !== 'string') return null;
  const slug = menuUrl.match(menuPattern)?.[1];
  if (!slug) return null;
  const alias = deal.id === 'meta-ig-17957451630296459'
    && deal.url === 'https://www.instagram.com/reel/Df6-pVox_B_/'
    && deal.brand === 'Cios Grill'
    && slug === 'cios-grill-am-schwedenplatz-franz-josefs-kai'
    && fold(deal.address || deal.distance) === 'franzjosefskai151010wien';
  if (menuUrl !== deal.url && !alias) return null;
  const postalCode = clean(deal.postalCode) || clean(`${deal.address || ''} ${deal.distance || ''}`).match(/\b(1(?:0[1-9]|1\d|2[0-3])0)\b/)?.[1];
  if (!viennaPostal.test(postalCode || '')) return null;
  const known = knownRestaurants[slug];
  const name = alias ? known.name : clean(deal.brand);
  if (!name || known && (fold(name) !== fold(known.name) || postalCode !== known.postalCode)) return null;
  const suppliedAddress = clean(deal.address || deal.distance || deal.location);
  const suppliedStreet = suppliedAddress.replace(new RegExp(`[,\\s]*${postalCode}\\s*(?:Wien|Vienna)?$`, 'i'), '').trim();
  if (known && suppliedStreet && fold(suppliedStreet) !== fold(known.street)) return null;
  if (!known && suppliedStreet && !/\d/.test(suppliedStreet)) return null;
  return { slug, postalCode, name, street: known?.street || suppliedStreet || null, expectedId: known?.id || null };
}

export function lieferandoDiscoveryUrlFor(deal, menuUrl = deal?.url) {
  const identity = identityFor(deal, menuUrl);
  return identity ? `${LIEFERANDO_DISCOVERY_ORIGIN}/discovery/at/restaurants/enriched/bypostcode/${identity.postalCode}` : null;
}

function header(page, name, alias) {
  if (typeof page?.headers?.get === 'function') return page.headers.get(name);
  const key = Object.keys(page?.headers || {}).find(k => k.toLowerCase() === name);
  return key ? page.headers[key] : page?.[alias];
}
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const unknown = reason => ({ status: 'unverified', reason });

// This anonymous first-party discovery response is positive offer evidence.
// Its absence is never expiry evidence: delivery-area and availability filters
// can omit valid restaurants. No menu items, end dates, or personalised terms
// are inferred. Callers must preserve their request/host/budget admission rules.
export function parseLieferandoDiscoveryEvidence(deal, page, { now = new Date(), menuUrl = deal?.url } = {}) {
  const identity = identityFor(deal, menuUrl);
  const apiUrl = lieferandoDiscoveryUrlFor(deal, menuUrl);
  if (!identity || !apiUrl) return unknown('discovery-menu-identity-unconfirmed');
  if (page?.url !== apiUrl || page.finalUrl !== apiUrl || page.status !== 200
    || typeof page.body !== 'string' || Buffer.byteLength(page.body) > maxBytes
    || !/^application\/json(?:\s*;|$)/i.test(clean(header(page, 'content-type', 'contentType')))
    || header(page, 'retry-after', 'retryAfter') != null)
    return unknown('current-discovery-unavailable');
  const nowMs = +now, readAt = Date.parse(page.checkedAt), httpAt = Date.parse(header(page, 'date', 'date'));
  const rawAge = header(page, 'age', 'age');
  const age = rawAge == null ? 0 : /^\d+$/.test(String(rawAge)) ? Number(rawAge) * 1000 : NaN;
  const sourceAt = Math.min(httpAt, readAt - age);
  if (![nowMs, readAt, httpAt, age, sourceAt].every(Number.isFinite)
    || readAt > nowMs || httpAt > readAt || age < 0 || age >= maxAge
    || nowMs - readAt >= maxAge || nowMs - sourceAt >= maxAge)
    return unknown('discovery-source-stale-or-future');
  let data;
  try { data = JSON.parse(page.body); } catch { return unknown('discovery-data-incomplete'); }
  const meta = data?.metaData, rows = data?.restaurants;
  if (!object(meta) || !Array.isArray(rows) || !Number.isInteger(meta.resultCount)
    || meta.resultCount !== rows.length || rows.length < 1
    || ['canonicalName', 'district', 'postalCode', 'deliveryArea'].some(k => meta[k] !== identity.postalCode)
    || fold(meta.area) !== 'wien' || rows.some(r => !object(r) || !/^\d+$/.test(String(r.id)) || typeof r.uniqueName !== 'string'))
    return unknown('discovery-data-incomplete');
  // Match by both known ID and exact slug; a reused slug or duplicated identity
  // cannot lend another restaurant's offer to this approved source.
  const candidates = rows.filter(r => r.uniqueName === identity.slug || identity.expectedId && String(r.id) === identity.expectedId);
  if (candidates.length !== 1) return unknown('discovery-restaurant-unconfirmed');
  const restaurant = candidates[0], id = String(restaurant.id), address = restaurant.address;
  if (restaurant.uniqueName !== identity.slug || identity.expectedId && id !== identity.expectedId
    || fold(restaurant.name) !== fold(identity.name) || !object(address)
    || address.postalCode !== identity.postalCode || fold(address.city) !== 'wien'
    || !clean(address.firstLine) || identity.street && fold(address.firstLine) !== fold(identity.street)
    || rows.filter(r => String(r.id) === id).length !== 1)
    return unknown('discovery-restaurant-unconfirmed');
  const delivery = restaurant.availability?.delivery;
  if (restaurant.isTestRestaurant !== false || restaurant.isDelivery !== true
    || typeof restaurant.isOpenNowForDelivery !== 'boolean' || restaurant.isTemporarilyOffline !== false
    || typeof delivery?.isOpen !== 'boolean' || delivery.isTemporarilyOffline !== false)
    return unknown('discovery-delivery-availability-unconfirmed');
  const filters = data.filters;
  // Filter counts are restaurant classifications, not offer-level evidence.
  // A positive membership-only classification is a conflict; missing generic
  // filter membership is not proof that the explicit offer is absent.
  if (Array.isArray(filters?.exclusive_offers?.restaurantIds)
    && filters.exclusive_offers.restaurantIds.includes(id))
    return unknown('discovery-offer-eligibility-unconfirmed');
  if (!Array.isArray(restaurant.deals) || restaurant.deals.some(o => !object(o))) return unknown('discovery-offer-data-incomplete');
  // Stamp cards are loyalty rewards, not the current selected-product rate.
  // Every other simultaneous offer needs separate scope review.
  const offers = restaurant.deals.filter(o => o.offerType !== 'StampCard');
  if (offers.length !== 1 || offers[0].offerType !== 'ItemLevelDiscount'
    || Object.keys(offers[0]).some(k => !['description', 'offerType'].includes(k)))
    return unknown('discovery-current-discount-unconfirmed');
  const text = clean(offers[0].description);
  const rate = text.match(/^([1-9]\d?)\s*% Rabatt auf ausgewählte Produkte$/);
  if (!rate) return unknown('discovery-current-discount-unconfirmed');
  const source = { apiUrl, bodyHash: createHash('sha256').update(page.body).digest('hex'),
    readAt: new Date(readAt).toISOString(), httpDate: new Date(httpAt).toISOString(),
    sourceAt: new Date(sourceAt).toISOString(), ageSeconds: age / 1000,
    deliveryArea: identity.postalCode, resultCount: meta.resultCount };
  return { status: 'verified', observation: { text, percent: Number(rate[1]), upTo: false, ended: false,
    serviceType: 'delivery', scope: 'selected-products', offerType: 'ItemLevelDiscount',
    restaurantId: id, slug: identity.slug, postalCode: identity.postalCode,
    streetAddress: address.firstLine, deliveryArea: identity.postalCode,
    isOpenNowForDelivery: restaurant.isOpenNowForDelivery && delivery.isOpen }, source };
}
