import { dailyAvailabilityReason, dailyFeaturedValue, featuredFreshness } from '../../scraper/daily-featured-policy.js';
import { locationConflictReason } from '../../scraper/deal-factual-guards.js';
import { eligiblePushDeals, viennaClock } from './daily-push-policy.js';

const HOUR = 3600000;
const categories = new Map([
  ['food', ['essen', 'kaffee', 'food', 'coffee']],
  ['events', ['events', 'event', 'kultur', 'freizeit']],
  ['shopping', ['shopping', 'supermarkt', 'technik', 'beauty']],
  ['travel', ['reisen', 'travel', 'fluege', 'fluge']],
].flatMap(([key, names]) => names.map(name => [name, key])));
const text = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss');
const terms = d => text([d.title, d.description, d.redemptionConditions, d.expiryDisplayText].join(' '));
const district = address => Number(String(address || '').match(/\b1(0[1-9]|1\d|2[0-3])0\s+(?:Wien|Vienna)\b/i)?.[1]);
const validDay = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
const nonempty = s => typeof s === 'string' && s.trim().length > 0;
const categoryOf = deal => categories.get(text(deal.category).trim());

// A zero-cost filter must not match the second item of a bundle, free shipping,
// paid trials, loyalty redemptions or an offer unlocked by a minimum spend.
function noPurchaseRequired(deal) {
  const title = text(deal.title).replace(/\b(?:gluten|sugar|alcohol|lactose|dairy|caffeine|fat|nut)[- ]free\b/g, '');
  const message = terms(deal);
  const admission = categoryOf(deal) === 'events' && /\b(?:eintritt (?:ist )?frei|freier eintritt|free (?:entry|admission))\b/.test(message);
  if (!['gratis', 'freebie', 'free', 'event'].includes(deal.type)
    || (!admission && !/\b(?:gratis|kostenlos\w*|kostenfrei\w*|free|gratiseintritt)\b/.test(title))) return false;
  const price = /(?:\d\s*[+&]\s*\d|\b\d\s*(?:fur|for)\s*\d|\d\s*%|€|\beur(?:o)?\b)/;
  const negated = /\b(?:nicht|kein\w*|not|never)\s+(?:gratis|kostenlos\w*|kostenfrei\w*|free)\b/;
  const purchase = /\b(?:\w*kauf\w*|konsumation\w*|mitbestell\w*|bestell\w*|mindest\w*|hauptspeise\w*|hauptgericht\w*|zugabe|zuzahlung|kostenpflichtig\w*|versand\w*|\w*gebuhr\w*|probeabo\w*|abo\w*|\w*vertrag\w*|bonuspunkt\w*|sammelpunkt\w*|vollzahler\w*)\b/;
  const english = /\b(?:purchase|order|buy|get one|shipping|spend|subscription|trial|bogo|second item|paying adult)\b/;
  const bundle = /\b(?:zu(?:m|r)? (?:jed\w*|ein\w*|menu|pizza|burger|doner|fruhstuck|mittagessen)|zum preis|mit zahl\w*|gegen abgabe|bezahl\w*|jede\w* zweite\w*|\d+\.?\s*(?:stuck|sammelmarken|punkte|os))\b/;
  return ![price, negated, purchase, english, bundle].some(pattern => pattern.test(message));
}

function publicationTime(deal) {
  // A new approval, a text edit and a local date are not evidence of a new publication.
  const at = deal.pipelineLifecycle.publishedAt;
  return typeof at === 'string' && validDay(at.slice(0, 10))
    && /^.{10}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[-+]\d{2}:\d{2})$/.test(at) ? Date.parse(at) : NaN;
}

function supportedCategory(deal, hour) {
  const category = categoryOf(deal);
  if (!category || deal.type === 'info' || locationConflictReason(deal)) return null;
  const message = terms(deal);
  if (/\b(?:ausverkauft|abgesagt|abgelaufen|sold out|cancelled|ausgebucht|nicht mehr verfugbar|gewinnspiel|verlosung)\b/.test(message)) return null;
  if (category === 'events') {
    // A ticket sales deadline alone does not date a concert.
    if ((deal.type === 'event' || ['event', 'events'].includes(text(deal.category).trim()))
      && !deal.validFrom && !deal.validOn) return null;
    // Don't infer that a concert will still admit visitors after its start.
    // The full push lifetime must precede every explicit clock time.
    const times = message.matchAll(/\b(\d{1,2})(?::(\d{2})\b|(?:\.(\d{2}))?\s*(?:uhr|h)\b)/g);
    for (const [, h, m, dot] of times) {
      if (+h <= hour || +h > 23 || +(m ?? dot ?? 0) > 59) return null;
    }
  }
  return category;
}

// Only explicit per-deal links in the published, current Vienna map count.
// Never infer a nearby branch from the brand, a caption or a district centroid.
function indexedPins(locations, now, day) {
  const byDeal = new Map();
  const updated = Date.parse(locations?.lastUpdated);
  if (!Number.isFinite(updated) || now - updated > 36 * HOUR || updated > now + 300000
    || !Array.isArray(locations.locations) || (locations.schemaVersion != null && locations.schemaVersion !== 1)) return byDeal;
  for (const pin of locations.locations) {
    if (!pin || pin.hidden || !Array.isArray(pin.dealIds) || !nonempty(pin.source) || !district(pin.address)
      || !Number.isFinite(pin.confidence) || pin.confidence < 0.9 || pin.confidence > 1
      || !Number.isFinite(pin.latitude) || pin.latitude < 48.10 || pin.latitude > 48.35
      || !Number.isFinite(pin.longitude) || pin.longitude < 16.15 || pin.longitude > 16.60
      || (pin.validFrom && (!validDay(pin.validFrom) || pin.validFrom > day))
      || (pin.validUntil && (!validDay(pin.validUntil) || pin.validUntil < day))) continue;
    const point = { lat: pin.latitude, lon: pin.longitude, district: district(pin.address) };
    for (const id of pin.dealIds) {
      if (!byDeal.has(id)) byDeal.set(id, []);
      byDeal.get(id).push(point);
    }
  }
  return byDeal;
}

function meters(a, b) {
  const radians = Math.PI / 180;
  const halfChord = Math.sin((b.lat - a.lat) * radians / 2) ** 2
    + Math.cos(a.lat * radians) * Math.cos(b.lat * radians) * Math.sin((b.lon - a.lon) * radians / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(halfChord));
}

export function alertChoices({ feed, state, featured, locations }, now) {
  const { day, hour } = viennaClock(now);
  // A dated null is an explicit no-pick. A stale/absent publication leaves
  // the current Pro lock unknown. Also reserve a different ID in live state.
  if (featured?.date !== day || !(featured.dealId === null || typeof featured.dealId === 'string')
    || (featured.dealId && featured.dealId.trim() !== featured.dealId)
    || (state?.dailyDeal != null && typeof state.dailyDeal.dealId !== 'string')
    || !Array.isArray(feed?.deals) || !Array.isArray(state?.overrides)
    || state.overrides.some(o => !nonempty(o?.dealId))) return null;
  const dailyId = (featured.dealId || '').trim();
  const cachedId = String(state.dailyDeal?.dealId || '').trim();
  const pins = indexedPins(locations, now, day);
  const originals = new Map(feed.deals.map(d => [d?.id, d]));
  if (originals.size !== feed.deals.length || new Set(state.overrides.map(o => o.dealId)).size !== state.overrides.length) return null;
  const eligible = eligiblePushDeals(feed, state, now, null, deal => supportedCategory(deal, hour));
  const rows = eligible.map(deal => {
    const original = originals.get(deal.id);
    // A changed branch/merchant can invalidate pins from the last publication.
    const moved = ['brand', 'distance', 'address', 'location', 'title', 'description'].some(key => original[key] !== deal[key]);
    const points = moved ? [] : pins.get(deal.id) || [];
    const { freshnessTier, firstSeenAt } = featuredFreshness(deal, now);
    return {
      deal, category: categoryOf(deal), points, free: noPurchaseRequired(deal),
      published: publicationTime(deal),
      firstSeen: Date.parse(firstSeenAt) || 0, freshnessTier,
      ending: (deal.validUntil || deal.validOn) === day,
      merchant: text(deal.brand).trim(),
    };
  });
  return { rows, dailyId, cachedId, hourBucket: Math.floor(now / HOUR) };
}

// The trial replaces the ordinary tip only if there is a concrete, usable
// benefit now. Don't promote a future lunch slot as an immediate offer.
function mealValue(deal, now) {
  const offer = deal.redemptionConditions ? { ...deal,
    description: [deal.description, deal.redemptionConditions].join(' ') } : deal;
  if (dailyAvailabilityReason(offer, now, { verified: true })) return 0;
  if (deal.redemptionConditions && dailyAvailabilityReason(offer,
    (Math.floor(now / HOUR) + 1) * HOUR - 1, { verified: true })) return 0;
  const message = terms(deal);
  const ranges = message.matchAll(/\b(\d{1,2}):(\d{2})\s*(?:[-–—]|bis)\s*\d{1,2}:\d{2}\b/g);
  const starts = message.matchAll(/\b(?:ab|von|from)\s+(\d{1,2})(?::(\d{2})\b|(?:\.(\d{2}))?\s*uhr\b)/g);
  for (const [, h, m, dot] of [...ranges, ...starts]) {
    const minute = Number(m ?? dot ?? 0);
    if (+h > 23 || minute > 59 || +h * 60 + minute > viennaClock(now).hour * 60 + new Date(now).getUTCMinutes()) return 0;
  }
  return dailyFeaturedValue(offer);
}

// Prefer benefits that don't depend on membership, first orders or a
// spending threshold. Keep the actual condition in the visible offer.
const conditional = /\b(?:\w*mitglied\w*|neukund\w*|erstbestell\w*|erste\w* bestellung|mit jo|jo app|bonuspunkt\w*|mindestbestellwert|ab\s*\d+(?:[,.]\d+)?\s*(?:€|eur\b))/;

export function chooseAlert(choices, device, recentIds, now, extraSince = null, { firstMeal = false } = {}) {
  if (!choices || choices.hourBucket !== Math.floor(now / HOUR)) return null;
  const { rows, dailyId, cachedId } = choices;
  const profile = device.personalAlerts;
  const pro = device.plan === 'pro' || device.plan === 'plus';
  if (!pro && (profile || device.plan !== 'free')) return null;
  if (firstMeal && (!pro || extraSince !== null)) return null;
  if (extraSince !== null && (!profile?.extra || !Number.isFinite(extraSince))) return null;
  const recent = new Set(recentIds);
  const merchants = new Set(rows.filter(r => recent.has(r.deal.id) && r.merchant).map(r => r.merchant));
  const nearby = Boolean(profile?.places.length);
  const matches = [];
  for (const row of rows) {
    const { deal, category, points, published } = row;
    if (recent.has(deal.id)) continue;
    const daily = deal.id === dailyId;
    if ((daily || deal.id === cachedId) && !(daily && pro && device.dailyEnabled)) continue;
    if (profile) {
      if (!profile.categories.includes(category) || (profile.freeOnly && !row.free)) continue;
      if (nearby && !points.some(pin => profile.places.some(place => meters(pin, place) <= profile.radiusMeters))) continue;
      if (extraSince !== null && !(published > Math.max(extraSince, profile.consentAt) && published <= now)) continue;
    } else {
      if (daily && !firstMeal) return { deal, category, nearby: false };
      if (!['food', 'events'].includes(category)) continue;
    }
    const value = firstMeal && category === 'food' ? mealValue(deal, now) : 0;
    if (firstMeal && !(value > 0)) continue;
    const local = !profile && points.some(p => p.district === device.highlightDistrict);
    matches.push({ row, local, value, restricted: firstMeal && conditional.test(terms(deal)), repeated: merchants.has(row.merchant) });
  }
  const [best] = matches.sort((a, b) => Number(b.local) - Number(a.local)
    || Number(a.repeated) - Number(b.repeated) || Number(a.restricted) - Number(b.restricted)
    || b.value - a.value || a.row.freshnessTier - b.row.freshnessTier
    || Number(b.row.ending) - Number(a.row.ending) || b.row.firstSeen - a.row.firstSeen
    || a.row.deal.id.localeCompare(b.row.deal.id));
  return best ? { deal: best.row.deal, category: best.row.category, nearby } : null;
}
