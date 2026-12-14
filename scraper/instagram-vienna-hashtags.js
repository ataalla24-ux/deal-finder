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
    'mittagsangebot', 'lunchdeal', 'happyhour', 'happyhourwien'],
  free: ['free', 'freefood', 'freewien', 'viennafree', 'freefoodvienna', 'freebiesalert'],
  kostenlos: ['kostenlos', 'wienkostenlos', 'kostenlosinwien', 'kostenfrei', 'kostenlosessen'],
  gratis: ['gratis', 'gratisessen', 'gratiswien', 'gratisinwien', 'wiengratis'],
};

// The 18 original tags include all of Combined's permitted searches. The other
// 12 slots alternate 2/1 starts per UTC day. Each closes after 21 h, leaving
// 171 h before reuse (168 h plus 3 h, longer than the 65 min job). This bounds
// searches AND cached-ID media requests even after a lost write or rerun.
// Keep this sequence stable across deployments. Changes need a 7-day handoff.
const start = Date.parse('2026-12-14T20:00:00Z');
const hour = 3600000;
const searches = [
  ['newopeningvienna', 'opening'], ['wienrabatt', 'discount'],
  ['freevienna', 'free'], ['kostenloswien', 'kostenlos'],
  ['wienangebote', 'offer'], ['gratisessenwien', 'gratis'],
  ['spareninwien', 'discount'], ['wiendeals', 'offer'],
  ['neueröffnungenwien', 'opening'], ['gutscheinwien', 'discount'],
  ['mittagsangebotwien', 'offer'], ['lunchdealvienna', 'offer'],
  ['viennadeals', 'offer'],
];
const rotation = Array.from({ length: 24 }, (_, day) => {
  const primary = day === 23 ? searches[12][0] : VIENNA_DISTRICTS[day][0];
  return day % 2 ? [primary] : [primary, searches[day / 2][0]];
});
const extra = new Set(rotation.flat());
export const VIENNA_TAG_COUNT = FOOD_GRAPH_HASHTAGS.length + extra.size;
export const isRotatingHashtag = tag => extra.has(tag);

export function rotatingHashtags(now) {
  const age = +now - start;
  if (!Number.isFinite(age) || age < 0 || age % (24 * hour) >= 21 * hour) return [];
  return [...rotation[Math.floor(age / (24 * hour)) % rotation.length]];
}

export function viennaGraphHashtags(value, now, { expand = true } = {}) {
  const active = rotatingHashtags(now);
  const input = Array.isArray(value) ? value : String(value || '').split(/[\s,;]+/);
  const requested = new Set(input.map(tag => String(tag).trim().replace(/^#/, '').toLowerCase()).filter(Boolean));
  const core = FOOD_GRAPH_HASHTAGS.filter(tag => requested.has(tag));
  const explicit = [...requested].some(isRotatingHashtag);
  // Only an empty variable or the entire legacy production list opts into
  // automatic expansion. Never add anything to a restricted runtime config.
  if (expand && (!requested.size || (core.length === FOOD_GRAPH_HASHTAGS.length && !explicit))) {
    return [...FOOD_GRAPH_HASHTAGS, ...active];
  }
  return [...core, ...active.filter(tag => requested.has(tag))];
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
