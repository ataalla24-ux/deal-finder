import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { bindMenuProduct, evidenceClock, matchesMenuPlace, menuPhotoProductMatches, menuSubjectKey } from './product-photo-evidence.js';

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
  return { categoryId, items, list, group:groups[0] };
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
    const { categoryId, items } = products;
    const detail = { url, ...identity, categoryId, items };
    const evidence = { ...detail, ...time, hash:digest(detail) };
    const discounts = readDiscounts($,state.menu.restaurant,products);
    if (discounts.length) freshMenus.set(evidence, { discounts, digest:digest(evidence), menuHash:digest([detail,discounts]) });
    return evidence;
  } catch {
    return null;
  }
}

// Only return an editorial suggestion for an exact, freshly matched branch.
// There is deliberately no discount or price field. The caller must not
// convert this observation into a change to the approved campaign copy.
export function menuPhotoSuggestion(deal, evidence, now) {
  if (!deal?.slackTs || !evidence || deal.url !== evidence.url || !matchesMenuPlace(deal,evidence)
    || deal.approvedDealImage || deal.photoUrl || deal.pendingDealImage
    || !/^[1-9]\d{0,15}$/.test(evidence.restaurantId) || !/^[a-f0-9]{64}$/.test(evidence.hash)
    || !Array.isArray(evidence.items) || !Number.isFinite(+now)) return null;
  const source = Date.parse(evidence.sourceAt), read = Date.parse(evidence.observedAt);
  if (!(source<=read && read<=+now && +now-source<maxAge)) return null;
  const locations = [deal.address,deal.distance,deal.postalCode].map(clean).filter(Boolean);
  // A mixed campaign or selected category is not a reason to nominate
  // a random food item. Only consider an explicitly generic menu discount.
  if (!/\bauf ausgewählte Produkte\b/i.test(deal.title)
    || /(?:Lieferando\+|gratis (?:produkt|artikel)|abholung|neukunden|nur für mitglieder)/i.test(deal.title+' '+deal.description)) return null;
  for (const {id,name} of evidence.items) {
    const key = menuSubjectKey(name);
    if (!key || !uuid.test(id)) continue;
    return {version:1, key, product:name, itemId:id, menuHash:evidence.hash, restaurantId:evidence.restaurantId,
      sourceAt:evidence.sourceAt, observedAt:evidence.observedAt, expiresAt:new Date(source+maxAge).toISOString(),
      binding:createHash('sha256').update(JSON.stringify([deal.id,deal.slackTs,deal.url,deal.brand,
        deal.title,deal.description,locations,evidence.hash,id,key])).digest('hex')};
  }
  return null;
}

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Keep complete discount observations private to this read, so a saved hint,
// external object or stale cache cannot be mistaken for a newly fetched price.
const freshMenus = new WeakMap();

// Plain money must appear twice inside this item's price field. Require
// agreement with the single, unrestricted regular variation in structured
// data. A crossed out price is not the price paid. Reject comparison prices,
// ranges, loyalty badges, conditional discounts and competing campaigns.
function conditionalFields(record) {
  return Object.entries(record).some(([field,value]) =>
    /(?:discount|member|eligibility|promotion|limited|coupon|voucher|offer|personal|condition|restriction|validUntil|validFrom|minimum|maximum|price|reward)/i.test(field)
    && !['basePrice','hasVariablePrice'].includes(field)
    && value != null && value !== false && (!Array.isArray(value) || value.length > 0));
}

function discountedItem(card, item) {
  const name = label(item.name);
  const variants = item.variations;
  if (!Array.isArray(variants) || variants.length !== 1 || item.hasVariablePrice !== false) return null;
  const variant = variants[0];
  if (!variant || conditionalFields(item) || conditionalFields(variant) || variant.id !== item.id || variant.type !== 'NoVariation' || variant.dealOnly !== false
    || variant.restrictions !== null || !Number.isFinite(variant.basePrice)
    || variant.basePrice <= 0 || variant.basePrice > 999.99) return null;
  const price = card.find('[data-qa="item-price"]');
  const struck = price.find('del,s,[data-qa="original-price"]');
  if (price.length !== 1 || struck.length !== 1 || price.find('[hidden],template').length) return null;
  const monetized = value => {
    const m = clean(value).match(/^(\d{1,3}),(\d{2})\s*€$/);
    return m ? Number(m[1])*100 + Number(m[2]) : 0;
  };
  const regularPriceCents = monetized(struck.text());
  const current = price.clone();
  current.find('del,s,[data-qa="original-price"]').remove();
  const priceCents = monetized(current.text());
  if (!priceCents || priceCents >= regularPriceCents || regularPriceCents/100 !== variant.basePrice) return null;

  const badge = card.find('[data-qa="item-discount"],[data-qa="item-promotion"],[data-qa="item-offer"]');
  const m = clean(badge.text()).match(/^[−-]?([1-9]\d?)\s*%(?: Rabatt)?$/i);
  if (!m || badge.length !== 1) return null;
  const percent = Number(m[1]);
  if (priceCents * 100 !== regularPriceCents * (100-percent)) return null;
  const description = clean(item.description);
  if ((item.description != null && typeof item.description !== 'string') || description.length > 420) return null;
  // Accept only the attested product and ingredients. Extra visible copy
  // (e.g. "nur für Mitglieder") is never silently discarded.
  const rest = card.clone();
  rest.find('[data-qa="item-name"],[data-qa="item-price"],[data-qa="item-discount"],[data-qa="item-promotion"],[data-qa="item-offer"]').remove();
  const remaining = clean(rest.text());
  if (remaining && remaining !== description && remaining !== description+description) return null;
  return { product:name, itemId:item.id, percent, regularPriceCents, priceCents, description };
}

function matchesIngredients(key, desc) {
  const normalized = desc.toLowerCase().replace(/\b(?:und|mit)\b/g, ' ').replace(/[,./-]/g, ' ');
  const ingredients = normalized.trim().split(/\s+/).filter(Boolean);
  if (!ingredients.length) return ['pizza-salami','pizza','schnitzel-box-fries'].includes(key);
  const pizza = ['tomatensauce','tomatensoße','tomaten','knoblauch','oregano','olivenöl','basilikum'];
  const ingredientsFor = {
    pizza: [...pizza,'käse','mozzarella'],
    'pizza-salami': [...pizza,'käse','mozzarella','salami','putensalami','rindersalami'],
    'pizza-marinara': pizza,
    'schnitzel-box-fries': ['schnitzel','pommes','frites','paniertes','hühnerschnitzel','wiener'],
    'schnitzel-bowl-fries': ['schnitzel','pommes','frites','käse','sauce','gurken','zwiebeln','paniertes','hühnerschnitzel','wiener'],
  };
  if (!ingredients.every(i => ingredientsFor[key]?.includes(i))) return false;
  if (key === 'schnitzel-bowl-fries') return ['schnitzel','pommes','käse','sauce','gurken','zwiebeln'].every(i => ingredients.includes(i));
  if (key === 'pizza-marinara') return ingredients.some(i => i.startsWith('tomaten'));
  return true;
}

function readDiscounts($, rest, {list,items,group}) {
  if (clean(group.description) || conditionalFields(group)) return [];
  if (rest.menu?.isOfferFetchFinished !== true || rest.restaurantPromotions?.isFetchFinished !== true) return [];
  const menu = rest.menu.menu;
  const offerIds = menu?.offerProductIds;
  // Do not infer the meaning of an additional opaque campaign or eligibility
  // rule in a different menu payload. A coherent, exact visible deal is needed.
  if (menu?.discounts != null && (!Array.isArray(menu.discounts) || menu.discounts.length)) return [];
  if (Object.keys(rest.restaurantPromotions).some(k => k !== 'isFetchFinished')) return [];
  if (!Array.isArray(offerIds) || !offerIds.length || offerIds.length > 100
    || new Set(offerIds).size !== offerIds.length || offerIds.some(id => typeof id !== 'string' || !uuid.test(id))) return [];
  const container = list.closest('section[data-qa="item-category"]');
  const heading = container.clone();
  heading.find('ul[data-qa="item-category-list"],h2').remove();
  if (clean(heading.text())) return [];
  const copy = $('main').clone();
  copy.find('span,p,li,div,br').append(' ');
  const visible = clean(copy.text());
  if (/lieferando\s*\+|\bnur\b|neukunden|mitglied|personalisiert|abholung|gutschein|zusätzlich|exklusiv|bestellwert|\bgratis\b|endet|gilt|gültig|gueltig|eingeloggt|anmelden|ausgenommen|bis zu|aktion beendet|bereits vorbei|nicht verfügbar|\d\s*\+\s*\d/i.test(visible)) return [];
  const rows = new Map(list.children().toArray().map(row => [$(row).attr('data-item-id'), $(row)]));
  const discounts = [];
  for (const { id } of items) {
    if (!offerIds.includes(id)) continue;
    const row = rows.get(id);
    const card = row.find('[data-qa="item-card"]');
    if (clean(row.text()) !== clean(card.text())) continue;
    const d = discountedItem(card,rest.cdn.items[id]);
    if (d) discounts.push(d);
  }
  if (!discounts.length || discounts.some(d => d.percent !== discounts[0].percent)) return [];
  const rates = [...visible.matchAll(/([0-9]+)\s*%/g)].map(m => Number(m[1]));
  if (rates.some(rate => rate !== discounts[0].percent)) return [];
  return discounts;
}

// Price and product must be observed together in this read. Reusing an old
// approval on a new picture is never implied by this return value.
export function menuPhotoProduct(deal, evidence, now, previous) {
  const observed = freshMenus.get(evidence);
  if (!observed || observed.digest !== digest(evidence) || evidence.url !== deal?.url
    || !matchesMenuPlace(deal,evidence) || !Number.isFinite(evidenceClock(now))) return null;
  // The old card identifies the item. Today's independent proof must meet
  // the age limit even if the reviewer opened the card days later.
  if (previous != null && (!menuPhotoProductMatches(deal,previous)
    || Date.parse(evidence.observedAt) <= Date.parse(previous.observedAt)
    || Date.parse(evidence.sourceAt) < Date.parse(previous.sourceAt))) return null;
  const { restaurantId, brand, street, postcode, sourceAt, observedAt } = evidence;
  const { discounts } = observed;
  for (const item of discounts) {
    const { product, itemId, percent, priceCents, regularPriceCents, description } = item;
    const key = menuSubjectKey(product);
    if (!key || !matchesIngredients(key,description)) continue;
    const proof = bindMenuProduct(deal,{
      version:1, key, product, itemId, percent, priceCents, regularPriceCents,
      restaurantId, brand, street, postcode, sourceAt, observedAt,
      descriptionHash:digest(description), menuHash:observed.menuHash,
      expiresAt:new Date(Date.parse(sourceAt)+86400000).toISOString(),
      lowestPriceConfirmed:discounts.length === evidence.items.length && discounts.every(d => d.priceCents>=priceCents),
      samePriceCount:discounts.filter(d => d.priceCents===priceCents && d.regularPriceCents===regularPriceCents).length,
    });
    if (menuPhotoProductMatches(deal,proof,now) && (previous == null || previous.binding === proof.binding)) return proof;
  }
  return null;
}

// A process-local proof for a headline only, never an image authorization.
// Both prices for both examples must have been observed on the current,
// unrestricted delivery menu of the exact approved branch in this attempt.
export function currentMenuPrices(deal,evidence,prices,start,now) {
  const snapshot=freshMenus.get(evidence);
  if(!snapshot || snapshot.digest!==digest(evidence) || evidence.url!==deal?.url || !matchesMenuPlace(deal,evidence)
    || !Array.isArray(prices) || prices.length!==2 || !prices.every(row=>row?.product)
    || prices[0].product===prices[1].product || snapshot.discounts.length!==evidence.items.length
    || !(Date.parse(evidence.observedAt)>=+start && Date.parse(evidence.observedAt)<=+now
      && Date.parse(evidence.sourceAt)>+now-maxAge)) return false;
  return prices.every(({product,percent,priceCents,regularPriceCents})=>{
    const rows=snapshot.discounts.filter(row=>row.product===product);
    return rows.length===1 && rows[0].percent===percent && rows[0].priceCents===priceCents
      && rows[0].regularPriceCents===regularPriceCents && !rows[0].description;
  });
}
