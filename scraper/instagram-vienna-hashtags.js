import { DAILY_FOOD_TAGS, DAILY_VIENNA_START, DAILY_VIENNA_TAGS } from './instagram-daily-priorities.js';
import { FOOD_GRAPH_HASHTAGS, VIENNA_GASTRO_TAGS } from './instagram-food-source-policy.js';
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
const day = 24 * hour;
const reserveFor = 170 * hour; // 7 days plus more than the maximum 65 min job
const retryEnd = 36 * hour;
const legacyTags = rotation.flat();
const legacy = Object.freeze([...FIXED_VIENNA_TAGS, ...legacyTags]);
export const VIENNA_TAG_COUNT = DAILY_VIENNA_TAGS.length;
export const viennaCatalog = now => +now < DAILY_VIENNA_START ? legacy : DAILY_VIENNA_TAGS;
export const viennaCycleDays = now => +now < DAILY_VIENNA_START ? rotation.length : 1;

if (VIENNA_TAG_COUNT !== 30 || new Set(DAILY_VIENNA_TAGS).size !== 30
    || !FIXED_VIENNA_TAGS.every(tag => DAILY_VIENNA_TAGS.includes(tag))
    || !DAILY_VIENNA_TAGS.every(tag => /^[a-z0-9._äöüß]{2,80}$/.test(tag))
    || !Number.isInteger((DAILY_VIENNA_START - start) / day)) {
  throw new Error('Invalid Vienna daily hashtag plan');
}

// Old openings are still needed for reports and for checking the shared
// ledger. Even a failed lookup or a request by cached ID can occupy a slot.
function legacyWindow(tag, now) {
  const index = legacyTags.indexOf(tag);
  const first = start + Math.floor(index / 3) * day;
  if (index < 0 || !Number.isFinite(+now) || +now < first) return null;
  const cycle = rotation.length * day;
  const open = first + Math.floor((+now - first) / cycle) * cycle;
  return { open, end: open + 21 * hour, retryEnd: open + retryEnd, slot: index % 24 };
}

export function viennaWindow(tag, now) {
  return +now < DAILY_VIENNA_START ? legacyWindow(tag, now) : null;
}

// Keep each retained name in its last slot. Cover the opening at cutover
// itself in case a 65-minute job still uses the previous plan. A retained
// name must wait for its predecessor. A replacement must wait for the last
// occupant. Assume a retry at hour 36 followed by 170 hours of protection,
// even with no ledger. This covers seven days plus the maximum job duration.
function assignDailySlots() {
  const assignments = new Map();
  const free = [];
  for (let daysAgo = 7; daysAgo >= 0; daysAgo--) {
    const open = DAILY_VIENNA_START - daysAgo * day;
    const group = rotation[(open - start) / day % rotation.length];
    for (const tag of group) {
      const { slot } = legacyWindow(tag, open);
      const until = open + retryEnd + reserveFor;
      if (DAILY_VIENNA_TAGS.includes(tag)) {
        assignments.set(tag, { slot, availableAt: Math.max(DAILY_VIENNA_START, until - 8 * day) });
      } else {
        free.push({ slot, availableAt: until });
      }
    }
  }
  for (const tag of DAILY_VIENNA_TAGS) {
    if (!FIXED_VIENNA_TAGS.includes(tag) && !assignments.has(tag)) assignments.set(tag, free.shift());
  }
  return assignments;
}
const dailySlots = assignDailySlots();
export function fixedViennaTags(now) {
  if (!(+now >= DAILY_VIENNA_START)) return [...FIXED_VIENNA_TAGS];
  return DAILY_VIENNA_TAGS.filter(tag => FIXED_VIENNA_TAGS.includes(tag) || dailySlots.get(tag).availableAt <= +now);
}

// Reconstruct the stored opening from the expiry. The interval from the
// regular end to the retry end is only 15h, so it identifies a single day.
function storedSlot(record) {
  if (!Number.isSafeInteger(record?.until)) return null;
  const open = start + Math.floor((record.until - reserveFor - 21 * hour - start) / day) * day;
  const prior = legacyWindow(record.tag, open);
  return open <= DAILY_VIENNA_START && prior?.open === open && record.until <= prior.retryEnd + reserveFor ? prior.slot : null;
}

// The static calendar never shortens a reservation based on a missing or
// stale record. Check the actual slot again at admission and preserve the
// existing ledger verbatim. Permanent names need no rolling reservations.
export function admitDailyViennaTag(ledger, tag, now) {
  const entry = dailySlots.get(tag);
  if (!entry || !Number.isFinite(+now) || +now < entry.availableAt) return false;
  if (ledger === undefined) return { version: 1, slots: Array(24).fill(null) };
  if (ledger?.version !== 1 || !Array.isArray(ledger.slots) || ledger.slots.length !== 24) return false;
  const prior = ledger.slots[entry.slot];
  if (prior !== null && (storedSlot(prior) !== entry.slot || (prior.tag !== tag && +now < prior.until))) return false;
  return ledger;
}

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
  if (previous !== null && storedSlot(previous) !== window.slot) return false;
  const oppositeOpen = window.open - 8 * day;
  const earliest = oppositeOpen + 21 * hour + reserveFor;
  const latest = oppositeOpen + retryEnd + reserveFor;
  const current = previous?.tag === tag && previous.until >= window.end + reserveFor
    && previous.until <= window.retryEnd + reserveFor;
  if (!current && previous && previous.until > latest) return false;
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
export const isRotatingHashtag = (tag, now) => +now < DAILY_VIENNA_START && legacyTags.includes(tag);
export const isViennaRotationActive = now => +now >= start;

export function activeViennaTags(tags, now) {
  if (!Number.isFinite(+now)) return [];
  if (!isViennaRotationActive(now)) return tags.filter(tag => !VIENNA_GASTRO_TAGS.includes(tag) && !DAILY_FOOD_TAGS.includes(tag));
  const allowed = new Set([...fixedViennaTags(now), ...rotatingHashtags(now)]);
  return tags.filter(tag => allowed.has(tag));
}

export function rotatingHashtags(now) {
  const age = +now - start;
  if (!Number.isFinite(age) || age < 0 || age % (24 * hour) >= 21 * hour) return [];
  return +now < DAILY_VIENNA_START ? [...rotation[Math.floor(age / day) % rotation.length]] : [];
}

function requestedTags(value) {
  const input = Array.isArray(value) ? value : String(value || '').split(/[\s,;]+/);
  return new Set(input.map(tag => String(tag).trim().replace(/^#/, '').toLowerCase()).filter(Boolean));
}

export function usesFullViennaPlan(value) {
  const requested = requestedTags(value);
  return !requested.size || [FOOD_GRAPH_HASHTAGS, DAILY_VIENNA_TAGS].some(list =>
    requested.size === list.length && list.every(tag => requested.has(tag)));
}

export function viennaGraphHashtags(value, now, { expand = true } = {}) {
  const requested = requestedTags(value);
  // The full old 18-tag deployment variable opts into the shared plan.
  // A custom subset must never gain tags, even when none are due.
  const full = expand && usesFullViennaPlan(value)
    && (+now >= DAILY_VIENNA_START || requested.size !== DAILY_VIENNA_TAGS.length);
  const available = isViennaRotationActive(now)
    ? [...fixedViennaTags(now), ...rotatingHashtags(now)] : FOOD_GRAPH_HASHTAGS;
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
