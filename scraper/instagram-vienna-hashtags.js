import { FOOD_GRAPH_HASHTAGS } from './instagram-food-source-policy.js';
import { hasOriginalViennaExclusion } from './vienna-hashtag-evidence.js';
import { isFoodDrinkSource } from './food-discovery-utils.js';

// One local search term per district. Avoid ambiguous standalone words such as
// "simmering" or "neubau". The other spellings are for caption matching only.
export const VIENNA_DISTRICTS = Object.freeze([
  ['1010wien', 'innerestadt'], ['1020wien', 'leopoldstadt'], ['1030wien', 'landstraße', 'landstrasse'],
  ['1040wien', 'wieden'], ['1050wien', 'margareten'], ['mariahilf'], ['1070wien', 'neubau'],
  ['josefstadt'], ['alsergrund'], ['1100wien', 'favoriten'], ['1110wien', 'simmering'],
  ['meidling'], ['hietzing'], ['1140wien', 'penzing'],
  ['1150wien', 'rudolfsheimfünfhaus', 'rudolfsheimfuenfhaus', 'rudolfsheim', 'fünfhaus', 'fuenfhaus'],
  ['ottakring'], ['hernals'], ['währing', 'waehring'], ['döbling', 'doebling'],
  ['1200wien', 'brigittenau'], ['floridsdorf'], ['donaustadt'], ['liesing'],
].map(row => Object.freeze(row)));

const captionTerms = {
  opening: ['neueröffnung', 'neueröffnungen', 'neueroeffnung', 'neueroeffnungen', 'newopening', 'grandopening',
    'eröffnung', 'eroeffnung', 'eröffnungsfeier', 'eroeffnungsfeier', 'eröffnungsangebot', 'openingparty',
    'openingvienna', 'neueröffnungwien', 'neueroeffnungwien', 'wienneueröffnung', 'wieneröffnung'],
  discount: ['rabatt', 'rabatte', 'rabattaktion', 'rabattwien', 'wienrabatte', 'discount', 'gutschein', 'wiengutschein',
    'gutscheine', 'gutscheinaktion', '1plus1', '2for1'],
  offer: ['aktion', 'aktionen', 'wienaktion', 'angebot', 'angebote', 'wienangebot', 'angebotewien', 'deal', 'deals',
    'mittagsangebot', 'lunchdeal', 'frühstücksdeal', 'fruehstuecksdealwien'],
  free: ['free', 'freefood', 'freewien', 'viennafree', 'freefoodvienna', 'freebiesalert'],
  kostenlos: ['kostenlos', 'wienkostenlos', 'kostenlosinwien', 'kostenfrei', 'kostenlosessen'],
  gratis: ['gratis', 'gratisessen', 'gratiswien', 'gratisinwien', 'wiengratis'],
};

// Both Graph collectors and optional probes share this UTC schedule.
const start = Date.parse('2026-12-14T20:00:00Z');
const hour = 3600000;
export const FIXED_VIENNA_TAGS = Object.freeze([
  'wien', 'viennafood', 'wiengastro', 'wienfood', 'wienessen', 'wienisst',
]);
const searches = [
  ['newopeningvienna', 'opening'], ['wienrabatt', 'discount'],
  ['freevienna', 'free'], ['kostenloswien', 'kostenlos'],
  ['wienangebote', 'offer'], ['gratisessenwien', 'gratis'],
  ['spareninwien', 'discount'], ['wiendeals', 'offer'],
  ['neueröffnungenwien', 'opening'], ['gutscheinwien', 'discount'],
  ['mittagsangebotwien', 'offer'], ['lunchdealvienna', 'offer'],
  ['viennadeals', 'offer'],
];
// The first eight groups include the twelve former non-fixed core tags and
// both terms already searched on launch day. Legacy jobs ended on day zero.
// A group is available for 21 h. At the ninth opening the previous group
// has been closed for 171 h, leaving over 168 h even after a 65 min job.
// Six fixed + eight groups of three = 30, including retries and cached IDs.
// Keep assignments stable across deployments. Revalidate any new handoff.
const rotation = [
  ['1010wien', 'newopeningvienna', '1020wien'],
  ['1030wien', 'viennaeats', 'gratisinwien'],
  ['1040wien', 'viennarestaurants', 'neueröffnungwien'],
  ['1050wien', 'wienkaffee', 'gratiswien'],
  ['mariahilf', 'wienfoodie', 'wiengratis'],
  ['1070wien', 'wienergastro', 'wienangebot'],
  ['josefstadt', 'essenwien', 'wienrabatt'],
  ['alsergrund', 'wienstreetfood', 'freevienna'],
  ['1100wien', '1110wien', 'kostenloswien'],
  ['meidling', 'hietzing', 'wienangebote'],
  ['1140wien', '1150wien', 'gratisessenwien'],
  ['ottakring', 'hernals', 'spareninwien'],
  ['währing', 'döbling', 'wiendeals'],
  ['1200wien', 'floridsdorf', 'neueröffnungenwien'],
  ['donaustadt', 'gutscheinwien', 'mittagsangebotwien'],
  ['liesing', 'lunchdealvienna', 'viennadeals'],
];
const rotating = new Set(rotation.flat());
const day = 24 * hour;
const positions = new Map(rotation.flat().map((tag, index) => [tag, index]));
const reserveFor = 170 * hour; // 7 days plus more than the maximum 65 min job
const retryEnd = 36 * hour;
export const ROTATING_VIENNA_TAGS = Object.freeze([...rotating]);

// Derive the latest occurrence from the calendar even after a missing run.
export function viennaWindow(tag, now) {
  const index = positions.get(tag);
  if (index === undefined || !Number.isFinite(+now)) return null;
  const first = start + Math.floor(index / 3) * day;
  if (+now < first) return null;
  const open = first + Math.floor((+now - first) / (rotation.length * day)) * rotation.length * day;
  return { open, end: open + 21 * hour, retryEnd: open + retryEnd, slot: index % 24 };
}

// Pair days 0/8, 1/9, ... by position. Only one of each pair may have
// requests within any rolling week. Six fixed plus 24 pairs is exactly 30.
// Charge at admission, including failed lookups, retries and cached IDs.
// A late call can delay its opposite by at most 14 h, leaving >=7 h of
// normal time. If the record is lost assume the latest possible prior call.
export function reserveViennaSlot(ledger, tag, now) {
  const window = viennaWindow(tag, now);
  if (!window || +now >= window.retryEnd) return false;
  if (ledger !== undefined && (ledger?.version !== 1 || !Array.isArray(ledger.slots)
      || ledger.slots.length !== 24)) return false;
  const slots = ledger?.slots || Array(24).fill(null);
  const previous = slots[window.slot];
  if (previous !== null && (!Number.isSafeInteger(previous?.until)
      || positions.get(previous.tag) % 24 !== window.slot)) return false;
  const oppositeOpen = window.open - 8 * day;
  const earliest = oppositeOpen + 21 * hour + reserveFor;
  const latest = oppositeOpen + retryEnd + reserveFor;
  const current = previous?.tag === tag && previous.until >= window.end + reserveFor
    && previous.until <= window.retryEnd + reserveFor;
  if (!current && oppositeOpen >= start) {
    const known = previous && previous.tag !== tag && previous.until >= earliest && previous.until <= latest;
    if (+now < (known ? previous.until : latest)) return false;
  }
  const until = Math.max(window.end, Math.ceil(+now / hour) * hour) + reserveFor;
  if (current && previous.until >= until) return ledger;
  const next = slots.slice();
  next[window.slot] = { tag, until };
  return { version: 1, slots: next };
}
export const VIENNA_TAG_COUNT = FIXED_VIENNA_TAGS.length + rotating.size;
export const isRotatingHashtag = tag => rotating.has(tag);
export const isViennaRotationActive = now => +now >= start;

export function activeViennaTags(tags, now) {
  if (!Number.isFinite(+now)) return [];
  if (!isViennaRotationActive(now)) return [...tags];
  const allowed = new Set([...FIXED_VIENNA_TAGS, ...rotatingHashtags(now)]);
  return tags.filter(tag => allowed.has(tag));
}

export function rotatingHashtags(now) {
  const age = +now - start;
  if (!Number.isFinite(age) || age < 0 || age % (24 * hour) >= 21 * hour) return [];
  return [...rotation[Math.floor(age / (24 * hour)) % rotation.length]];
}

function requestedTags(value) {
  const input = Array.isArray(value) ? value : String(value || '').split(/[\s,;]+/);
  return new Set(input.map(tag => String(tag).trim().replace(/^#/, '').toLowerCase()).filter(Boolean));
}

export function usesFullViennaPlan(value) {
  const requested = requestedTags(value);
  return !requested.size || (requested.size === FOOD_GRAPH_HASHTAGS.length
    && FOOD_GRAPH_HASHTAGS.every(tag => requested.has(tag)));
}

export function viennaGraphHashtags(value, now, { expand = true } = {}) {
  const requested = requestedTags(value);
  // The full old 18-tag deployment variable opts into the shared plan.
  // A custom subset must never gain tags, even when none are due.
  const full = expand && usesFullViennaPlan(value);
  const available = isViennaRotationActive(now)
    ? [...FIXED_VIENNA_TAGS, ...rotatingHashtags(now)] : FOOD_GRAPH_HASHTAGS;
  return available.filter(tag => full || requested.has(tag));
}

const areaByTag = new Map();
for (const [index, terms] of VIENNA_DISTRICTS.entries()) {
  const number = index + 1;
  const postal = 1000 + number * 10;
  for (const tag of [...terms, postal + 'wien', 'wien' + postal, 'wien' + number, number + 'bezirk']) {
    areaByTag.set(tag, number);
    if (!/\d/.test(tag)) {
      areaByTag.set('wien' + tag, number);
      areaByTag.set(tag + 'wien', number);
    }
  }
}
const topicByTag = new Map(searches);
for (const [topic, words] of Object.entries(captionTerms)) {
  for (const word of words) topicByTag.set(word, topic);
}
// Exact food compounds only. A prefix like "free" can also mean "freedom"
// or "freezer", and "glutenfree" has no price implication.
const compounds = new Map([
  ['gratis', ['kaffee', 'frühstück', 'fruehstueck', 'döner', 'doener', 'waffel', 'punsch', 'pizza', 'eis', 'burger']],
  ['free', ['meal', 'coffee', 'punsch', 'breakfast', 'pizza', 'icecream', 'burger']],
]);
for (const [prefix, products] of compounds) {
  for (const product of products) topicByTag.set(prefix + product, prefix);
}

export function captionHashtags(caption) {
  const text = String(caption || '').slice(0, 5000).normalize('NFC').toLowerCase()
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ');
  const districts = new Set(), topics = new Set();
  for (const [, tag] of text.matchAll(/(?<![\p{L}\p{M}\p{N}_.@#\/=-])#([\p{L}\p{M}\p{N}_]+)(?![\p{L}\p{M}\p{N}_]|[.-][\p{L}\p{M}\p{N}_])/gu)) {
    if (areaByTag.has(tag)) districts.add(areaByTag.get(tag));
    if (topicByTag.has(tag)) topics.add(topicByTag.get(tag));
  }
  return { districts: [...districts], topics: [...topics] };
}

// Count each returned post once. A match can reorder existing OCR slots for
// food offers, but never supplies city, merchant, price or approval evidence.
export function scanViennaHashtags(raw, observations) {
  const seen = new Set();
  const report = { posts: 0, matched: 0, districts: {}, topics: {} };
  for (const { item, context } of raw) {
    const id = String(item.id || item.permalink || '');
    if (!id || !observations.get(context.sourceName)?.has(id) || !item.caption) continue;
    const { districts, topics } = captionHashtags(item.caption);
    if (topics.length && (districts.length || context.account?.verifiedVienna || /\b(wien|vienna)\b/i.test(item.caption))
      && !hasOriginalViennaExclusion(item.caption) && isFoodDrinkSource(item.caption)) context.mediaPriorityBoost = 15;
    if (seen.has(id)) continue;
    seen.add(id);
    report.posts++;
    if (districts.length || topics.length) report.matched++;
    for (const district of districts) report.districts[district] = (report.districts[district] || 0) + 1;
    for (const topic of topics) report.topics[topic] = (report.topics[topic] || 0) + 1;
  }
  return report;
}
