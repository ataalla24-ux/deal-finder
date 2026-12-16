import { createHash } from 'node:crypto';
import { load } from 'cheerio';

const menuUrl = /^https:\/\/www\.lieferando\.at\/(?:speisekarte|en\/menu)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const clean = value => typeof value === 'string' ? value.normalize('NFC').replace(/\s+/gu, ' ').trim() : '';
const label = value => {
  const name = clean(value);
  return name.length <= 160 && !/[<>\p{Cc}\p{Cf}]/u.test(name) ? name : '';
};
const maxAge = 24 * 3600 * 1000;

function timestamps(now, date, age) {
  const read = now instanceof Date ? +now : typeof now === 'number' ? now : Date.parse(now);
  const served = Date.parse(date);
  if (!Number.isFinite(read) || !Number.isFinite(served) || new Date(served).toUTCString() !== date
    || served > read || age != null && (!['number', 'string'].includes(typeof age) || !/^\d{1,5}$/.test(String(age)))) return null;
  const source = Math.min(served, read - Number(age ?? 0) * 1000);
  if (read - source >= maxAge) return null;
  return { observedAt: new Date(read).toISOString(), sourceAt: new Date(source).toISOString() };
}

function restaurantIdentity(state, slug, heading) {
  const restaurant = state?.common?.menu?.restaurantInfo?.restaurant;
  const branch = state?.menu?.restaurant?.cdn?.restaurant;
  const info = branch?.restaurantInfo;
  const brand = label(restaurant?.brand?.name);
  const postcode = restaurant?.location?.postalCode;
  const street = label(restaurant?.location?.streetAddress);
  if (!brand || !street || !/\d/.test(street) || !/^1(?:0[1-9]|1\d|2[0-3])0$/.test(postcode)
    || typeof postcode !== 'string' || typeof restaurant.id !== 'string' || !/^[1-9]\d{0,15}$/.test(restaurant.id)
    || restaurant.uniqueSlug !== slug || info?.seoName !== slug || branch.restaurantId !== restaurant.id
    || restaurant.location.city !== 'Wien' || restaurant.location.countryCode !== 'at'
    || branch.countryCode !== 'at' || info.location?.postCode !== postcode || info.location.city !== 'Wien'
    || label(info.location.address) !== street || label(info.name) !== brand || heading !== brand
    || branch.httpStatusCode !== 200 || info.isOffline !== false || !label(branch.menuVersion)
    || state.menu.restaurant.menuSSR?.menuSSRSuccess !== true
    || state.common.shippingType?.isDetected !== true || state.common.shippingType.selectedShippingType !== 'delivery') return null;
  return { restaurantId: restaurant.id, slug, brand, postcode, street, menuVersion: branch.menuVersion };
}

function superDeals($, cdn) {
  const menus = cdn.restaurant.menus;
  if (!Array.isArray(menus) || menus.some(m => !Array.isArray(m?.serviceTypes))) return null;
  const delivery = menus.filter(m => m.serviceTypes.includes('delivery'));
  if (delivery.length !== 1 || delivery[0].serviceTypes.length !== 1 || !Array.isArray(delivery[0].categories)) return null;
  const groups = delivery[0].categories.filter(g => clean(g?.name) === 'Super Deals');
  if (groups.length !== 1 || typeof groups[0].id !== 'string' || !uuid.test(groups[0].id)) return null;
  const { id: categoryId, itemIds } = groups[0];
  if (!Array.isArray(itemIds) || !itemIds.length || itemIds.length > 100 || new Set(itemIds).size !== itemIds.length
    || itemIds.some(id => typeof id !== 'string' || !uuid.test(id))) return null;

  const sections = $('main section[data-qa="menu-list"] section[data-qa="item-category"]')
    .filter((_, el) => clean($(el).find('h2').text()) === 'Super Deals');
  if (sections.length !== 1 || sections.find('h2').length !== 1 || sections.attr('data-category-hash') !== 'kategorie_' + categoryId) return null;
  const list = sections.find('ul[data-qa="item-category-list"]');
  if (list.length !== 1 || list.children().length !== itemIds.length || list.find('[data-qa="item-name"]').length !== itemIds.length) return null;
  const visible = new Map();
  for (const row of list.children().toArray()) {
    const id = $(row).attr('data-item-id');
    const card = $(row).find('[data-qa="item-card"]');
    const name = card.find('[data-qa="item-name"]');
    const button = card.find('button[data-qa="item"]');
    if (row.name !== 'li' || !id || visible.has(id) || card.length !== 1 || name.length !== 1
      || button.length !== 1 || button.attr('aria-disabled') !== 'false' || button.is('[disabled]')) return null;
    visible.set(id, label(name.text()));
  }
  const items = [];
  for (const id of itemIds) {
    const item = cdn.items?.[id];
    const name = label(item?.name);
    if (!name || item.id !== id || item.type !== 'menuitem' || item.restrictions !== null || visible.get(id) !== name) return null;
    items.push({ id, name });
  }
  return { categoryId, items };
}

// Read only the normal validator's successful HTML response, after its protection
// and withdrawal checks. This describes the delivery menu, never a price, rate,
// campaign entitlement, permission to copy a photo, or approval to publish.
export function readMenuPhotoEvidence(html, options = {}) {
  try {
    const { url, finalUrl, status, now, date, age } = options;
    const slug = typeof url === 'string' && menuUrl.exec(url)?.[1];
    if (!slug || finalUrl !== url || status !== 200 || typeof html !== 'string' || Buffer.byteLength(html) > 4000000) return null;
    const time = timestamps(now, date, age);
    if (!time) return null;
    const $ = load(html);
    const canonical = $('link[rel~="canonical" i]');
    const data = $('#__NEXT_DATA__');
    if (canonical.length !== 1 || canonical.attr('href') !== url || data.length !== 1
      || !data.is('script[type="application/json"]') || $('h1').length !== 1 || $('main').length !== 1) return null;
    const state = JSON.parse(data.text()).props.appProps.preloadedState;
    // SSR repeats headings for sighted and screen-reader users. A matching
    // accessible label alone cannot override a conflicting visible heading.
    $('main [data-qa="item-category"] h2 [aria-hidden="true" i]').each((_, el) => {
      if (clean($(el).text()) !== 'Super Deals') $(el).closest('h2').remove();
    });
    $('script,style,noscript,template,svg,nav,footer,[hidden],[inert],[aria-hidden="true" i]').remove();
    $('[style]').filter((_, el) => /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test($(el).attr('style'))).remove();
    const identity = restaurantIdentity(state, slug, label($('h1').text()));
    if (!identity) return null;
    const products = superDeals($, state.menu.restaurant.cdn);
    if (!products) return null;
    const detail = { url, ...identity, ...products };
    return { ...detail, ...time, hash: createHash('sha256').update(JSON.stringify(detail)).digest('hex') };
  } catch {
    return null;
  }
}

// Only return an editorial suggestion for an exact, freshly matched branch.
// There is deliberately no discount or price field. The caller must not
// convert this observation into a change to the approved campaign copy.
const knownSubjects = new Map([
  ['pizza marinara', 'pizza-marinara'],
  ['pizza salami', 'pizza-salami'],
  ['salami pizza', 'pizza-salami'],
  ['pizza margherita', 'pizza'],
  ['schnitzel bowl menü mit pommes', 'schnitzel-bowl-fries'],
  ['schnitzelbox mit pommes', 'schnitzel-box-fries'],
]);
const folded = value => clean(value).toLocaleLowerCase('de-AT').replace(/ß/g,'ss').replace(/[\s,.-]+/g,'');
export function menuPhotoSuggestion(deal, evidence, now) {
  if (!deal?.id || !deal.slackTs || !evidence || !menuUrl.test(deal.url) || deal.url !== evidence.url
    || deal.category !== 'essen' || deal.approvedDealImage || deal.photoUrl || deal.pendingDealImage
    || deal.submissionId || deal.isBusiness || deal.communitySingleApproval
    || !/^Firecrawl Gastro #\d+$/.test(deal.originSource || deal.source)
    || !/^[1-9]\d{0,15}$/.test(evidence.restaurantId) || !/^[a-f0-9]{64}$/.test(evidence.hash)
    || !Array.isArray(evidence.items) || !folded(deal.brand) || folded(deal.brand) !== folded(evidence.brand)
    || !Number.isFinite(+now) || !/^\d{4}$/.test(evidence.postcode)) return null;
  const source = Date.parse(evidence.sourceAt), read = Date.parse(evidence.observedAt);
  if (!(source<=read && read<=+now && +now-source<maxAge)) return null;
  const locations = [deal.address,deal.distance,deal.postalCode].map(clean).filter(Boolean);
  if (!locations.some(s=>s.includes(evidence.postcode))) return null;
  for (const loc of locations) {
    const place = loc.replace(/\s*\(Lieferando-Angebot\)$/i,'');
    if (place === 'Wien' || place === evidence.postcode || place === evidence.postcode+' Wien') continue;
    const street = place.replace(/,?\s+1\d{3} Wien$/,'');
    if (street !== place && !place.endsWith(evidence.postcode+' Wien')) return null;
    if (folded(street) !== folded(evidence.street)) return null;
  }
  // A mixed campaign or selected category is not a reason to nominate
  // a random food item. Only consider an explicitly generic menu discount.
  if (!/\bauf ausgewählte Produkte\b/i.test(deal.title)
    || /(?:Lieferando\+|gratis (?:produkt|artikel)|abholung|neukunden|nur für mitglieder)/i.test(deal.title+' '+deal.description)) return null;
  for (const {id,name} of evidence.items) {
    const key = knownSubjects.get(clean(name).toLocaleLowerCase('de-AT'));
    if (!key || !uuid.test(id)) continue;
    return {version:1, key, product:name, itemId:id, menuHash:evidence.hash, restaurantId:evidence.restaurantId,
      sourceAt:evidence.sourceAt, observedAt:evidence.observedAt, expiresAt:new Date(source+maxAge).toISOString(),
      binding:createHash('sha256').update(JSON.stringify([deal.id,deal.slackTs,deal.url,deal.brand,
        deal.title,deal.description,locations,evidence.hash,id,key])).digest('hex')};
  }
  return null;
}
