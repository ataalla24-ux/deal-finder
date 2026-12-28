import { createHash } from 'node:crypto';
import { explicitBogoProduct } from './offer-title-utils.js';
import { locationConflictReason, normalizeDealFacts } from './deal-factual-guards.js';
import { isScsOfferIdentity } from './deal-enrichment-state.js';
import { parseExpiryShape } from './expiry-utils.js';
import { copyOfferPeriod, hasReviewedOfferPeriod } from './offer-period-fields.js';

const VIENNA_POSTCODE_PATTERN = /(?:^|\D)(1(?:0[1-9]|1\d|2[0-3])0)(?!\d)/;
const VIENNA_CITY_PATTERN = /\b(?:wien|vienna)\b/i;
const STREET_PATTERN = /\b(?:stra(?:ß|ss)e|gasse|platz|weg|ring|allee|kai|markt|zeile|promenade)\b/i;
const UNTRUSTED_PUBLICATION_SOURCE_PATTERN = /(?:firecrawl.*run|agent\s*run|crawl(?:ed|er)?(?:\s|[-_])?(?:at|run|time)|scrap(?:ed|er)(?:\s|[-_])?(?:at|run|time)|discover(?:ed|y)(?:\s|[-_])?(?:at|run|time)?|generated(?:\s|[-_])?at|fallback|current(?:\s|[-_])?time|community\s*submission)/i;
const TRUSTED_PUBLICATION_SOURCE_PATTERN = /(?:instagram|meta[-_. ]?(?:graph|business|ad)|apify|time[-_. ]?datetime|ld[-_. ]?json.*(?:upload|date)|article.*published|rendered.*time|taken[-_. ]?at|post[-_. ]?published|source[-_. ]?published|slack[-_. ]?digest[-_. ]?validated[-_. ]?source[-_. ]?date)/i;
const RESERVED_INSTAGRAM_USERNAMES = new Set([
  'about', 'accounts', 'api', 'challenge', 'create', 'developer', 'direct', 'directory',
  'download', 'explore', 'legal', 'login', 'p', 'press', 'privacy', 'reel', 'reels',
  'signup', 'stories', 'threads', 'topics', 'tv',
]);
const INSTAGRAM_SHORTCODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const GENERIC_SOCIAL_BRANDS = new Set([
  'instagram', 'meta instagram', 'tiktok', 'wien', 'vienna', 'wien events',
  'wien tipps', 'wien essen', 'vienna food', 'wien uncovered', 'vienna uncovered',
  'goodnight at', '1000things', 'freefinder',
]);
const OFFER_PRODUCT_PATTERNS = [
  ['pizza', /\bpizz(?:a|en)\b/],
  ['burger', /\bburger\b/],
  ['kebab', /\b(?:kebab|kebap|doener|doner|dueruem|durum)\b/],
  ['coffee', /\b(?:kaffee|coffee|espresso|cappuccino|latte|matcha)\b/],
  ['drink', /\b(?:drinks?|getraenke?|getranke?|cocktails?|mocktails?|bier|spritzer|limonade|cola)\b/],
  ['lunch', /\b(?:lunch|mittag(?:essen|smenue|smenu))\b/],
  ['brunch', /\bbrunch\b/],
  ['breakfast', /\b(?:fruehstueck|breakfast)\b/],
  ['buffet', /\b(?:buffet|all[ -]+you[ -]+can[ -]+eat)\b/],
  ['cryo', /\b(?:cryo|kaeltekammer|kaltekammer)\b/],
  ['bowl', /\bbowl\b/],
  ['sushi', /\b(?:sushi|maki)\b/],
  ['ramen', /\bramen\b/],
  ['wrap', /\b(?:wraps?|cigkofte|cigkoefte)\b/],
  ['dumpling', /\b(?:dumplings?|gyoza)\b/],
  ['dinner', /\b(?:early dinner|[3-9][ -]gange|[3-9][ -]gaenge)\b/],
  ['food', /\b(?:essen|eat|speise|gericht|menue|menu|food)\b/],
  ['ticket', /\b(?:ticket|eintritt|admission)\b/],
  ['hair-styling', /\b(?:haarstyling|hair\s+(?:styled|styling)|styling\s+tour|haare?\b[^.!?]{0,40}\bstylen)\b/],
  ['tour', /\b(?:fuehrung|tour|rundgang)\b/],
  ['fitness', /\b(?:fitness|training|probetraining|sportkurs|yoga)\b/],
  ['parking', /\b(?:parken|parkplatz|garage)\b/],
  ['workshop', /\b(?:workshop|kurs)\b/],
];

function cleanText(value) {
  return value === null || value === undefined
    ? ''
    : String(value).replace(/\s+/g, ' ').trim();
}

function normalizeFingerprintText(value) {
  return cleanText(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/(\d),(?=\d)/g, '$1.')
    .replace(/[^a-z0-9%€+:./-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactMerchantFingerprint(value) {
  return normalizeFingerprintText(value)
    .replace(/\b(?:wien|vienna|oesterreich|austria)\b/g, ' ')
    .replace(/\b(?:official|gmbh|kg|e\.u)\b/g, ' ')
    .replace(/[.\s]+at$/g, ' ')
    .replace(/[^a-z0-9]/g, '');
}

const GENERIC_MERCHANT_KEYS = new Set([...GENERIC_SOCIAL_BRANDS].map(compactMerchantFingerprint));

function semanticBrandKey(deal = {}) {
  deal = normalizeDealFacts(deal);
  const candidates = [
    deal.brand || deal.merchant || deal.provider,
    extractStructuredOwnerUsername(deal),
  ];
  for (const candidate of candidates) {
    const key = compactMerchantFingerprint(candidate);
    if (key.length >= 3 && !GENERIC_MERCHANT_KEYS.has(key)) return key;
  }
  return '';
}

function semanticOfferSignal(deal = {}) {
  return normalizeFingerprintText([
    deal.promotionEvidence,
    deal.evidence?.mediaEvidence?.ai?.offerText,
    deal.title,
    deal.offer,
  ].filter(Boolean).join(' '));
}

function semanticOfferContext(deal = {}) {
  return normalizeFingerprintText([
    semanticOfferSignal(deal),
    deal.description,
    deal.validFrom,
    deal.validUntil,
    deal.validOn,
    deal.expires,
  ].filter(Boolean).join(' '));
}

function uniqueMatches(text, pattern, mapper = (match) => match[0]) {
  return [...new Set([...text.matchAll(pattern)].map(mapper).filter(Boolean))];
}

function offerBranchKey(deal) {
  if (deal.originSource==='member-benefits-scraper' && deal.evidence?.type==='official-centre-offer'
    && deal.evidence.sourceUrl===deal.url && isScsOfferIdentity(deal)) {
    const branch=/^https:\/\/www\.westfield\.com\/(?:de|en)\/austria\/scs\/(?:restaurants|geschafte|shops|unterhaltung|entertainments?)\/[a-z0-9-]{1,100}\/([1-9]\d{2,9})$/.exec(deal.evidence.branchUrl);
    if (branch) return 'scs-'+branch[1];
  }
  const text = normalizeFingerprintText([deal.address, deal.location, deal.distance, deal.description].filter(v => typeof v === 'string').join(' '));
  const branches = uniqueMatches(text, /\b([a-z.-]*(?:strasse|str\.?|gasse|platz|weg|ring|allee))\s*(\d+[a-z]?(?:\/\d+)?)\b/g,
    m => `${m[1].replace(/str(?:asse|\.)?$/, 'str')}${m[2]}`);
  return branches.length === 1 ? branches[0] : branches.length > 1 ? branches.sort().join('+') : '';
}

function offerDay(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(+date)) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

// Distinct originals can share the literal redemption instructions. This is
// an advisory comparison. A different heading, footer, OCR or recorded term
// can still describe a variant, even when the instructions are identical.
export function merchantInstructionCampaign(deal = {}) {
  const owner = cleanText(deal.ownerUsername), caption = cleanText(deal.metaGraphCaption);
  const from = cleanText(deal.validFrom).slice(0, 10), until = cleanText(deal.validUntil).slice(0, 10);
  if (!owner || owner !== deal.merchantUsername || deal.sourceAccountType !== 'merchant'
    || deal.metaGraphAccepted !== true || deal.metaGraphVerified !== true || deal.metaGraphIsRepost !== false
    || deal.metaGraphBlockingReason || deal.metaGraphRejection || deal.evidence?.mediaId !== deal.metaGraphMediaId
    || !deal.metaGraphMediaId || !canonicalInstagramPostKey(deal.url) || deal.type !== 'bogo'
    || deal.expiryEstimated || !/^20\d\d-\d\d-\d\d$/.test(from) || !/^20\d\d-\d\d-\d\d$/.test(until) || from > until) return null;
  const product = explicitBogoProduct(caption);
  if (!product) return null;
  const sections = [...caption.matchAll(/\b(?:so funktioniert[’']?s|teilnahmebedingungen)\s*:\s*/giu)];
  if (sections.length !== 1) return null;
  const instructions = caption.slice(sections[0].index + sections[0][0].length);
  const locations = [...instructions.matchAll(/📍\s*([^📍✅.!?]{2,100}\s+\d+[a-z]?,\s*1(?:0[1-9]|1\d|2[0-3])0\s+Wien)\b/giu)];
  if (locations.length !== 1) return null;
  const terms = instructions.slice(0, locations[0].index + locations[0][0].length);
  if (explicitBogoProduct(/\b1\s*\+\s*1\b/u.test(terms) ? terms : '1+1 ' + terms) !== product
    || !/\b(?:von|vom|am)\b/i.test(terms) || !/\b\d{1,2}(?::\d{2})?\s*(?:bis|[–-])\s*\d{1,2}(?::\d{2})?\s*Uhr\b/iu.test(terms)) return null;
  const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
  const review = digest([owner, from, until, product, terms]);
  const extra = ['title','description','type','category','brand','couponCode','promoCode','price','originalPrice','discount','discountPercent','conditions',
    'eligibility','membershipRequired','quantity','minimumSpend','minSpend','minOrderValue','locations','onlineOnly','deliveryOnly',
    'redemptionInstructions','address','expires','validOn','promotionEvidence'].map(field => deal[field] ?? null);
  const exact = digest([review, caption, deal.metaGraphOcrText, deal.evidence?.mediaEvidence?.ocrText, extra]);
  return { review, exact };
}

/**
 * Conservative cross-post fingerprint for one social promotion. It deliberately
 * requires a merchant plus concrete offer evidence so unrelated posts from the
 * same account are never merged just because both contain words such as "deal".
 */
function semanticPromotionOfferKey(deal = {}, options = {}) {
  if (options.requireSocial === true && !canonicalSocialPostKey(deal.url || deal.post_url || deal.postUrl)) return '';
  const omvVariant = officialOmvVariantKey(deal);
  if (omvVariant) return omvVariant;
  const brand = semanticBrandKey(deal);
  const signal = semanticOfferSignal(deal);
  const context = semanticOfferContext(deal);
  if (!brand || !context) return '';
  // Grouped amounts are ambiguous here. Never match only a prefix/tail such as
  // €1 or 234.50eur inside “€1 234,50”; leave that offer for explicit review.
  // Require an adjacent monetary/percent unit, not an ISO timestamp's .000Z,
  // and do not treat numeric URL components as offer amounts.
  const amountContext = context.replace(/\bhttps?:\/\/\S+/g, ' ');
  const groupedAmount = '\\d{1,3}(?:[ .]\\d{3})+(?:[.,]\\d{1,2})?';
  if (new RegExp(`(?:€|\\beuros?\\b|\\beur\\b)\\s*${groupedAmount}(?![\\d.,])|(?<![\\d.,])${groupedAmount}\\s*(?:€|eur\\b|euros?\\b|%|prozent\\b)`).test(amountContext)) return '';

  const extractMarkers = (text) => {
    const markers = [];
    markers.push(...uniqueMatches(text, /(?<![\d.,])(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:%|prozent\b)/g, (match) => `${match[1]}pct`));
    markers.push(...uniqueMatches(text, /(?:€\s*(\d{1,6}(?:[.,]\d{1,2})?)(?![\d.,/-])|(?<![\d.,])(\d{1,6}(?:[.,]\d{1,2})?)\s*(?:€|eur\b|euro\b))/g,
      (match) => `${String(match[1] || match[2]).replace(',', '.')}eur`));
    if (/\b(?:1\s*\+\s*1|2\s*(?:fuer|for)\s*1|bogo|(?:zweite[rsn]?|2\.)\s+[a-z0-9-]+(?:\s+[a-z0-9-]+){0,3}\s+(?:gratis|kostenlos|free))\b/.test(text)) markers.push('bogo');
    if (/\ball[ -]+you[ -]+can\b/.test(text)) markers.push('all-you-can');
    markers.push(...uniqueMatches(text, /\b(?:code|promocode|rabattcode|gutscheincode)\s*([a-z0-9-]{4,24})\b/g,
      (match) => `code-${match[1]}`));
    return [...new Set(markers)].sort();
  };

  // Rich captions often contain unrelated prices or study percentages. Prefer
  // the normalized offer fields and only inspect the caption as a fallback.
  const markers = extractMarkers(signal);
  const explicitFreeSignal = /\b(?:gratis|kostenlos)\b|\bfree\s+(?:food|coffee|pizza|burger|kebab|dumpling|drink)\b/.test(signal);
  if (markers.length === 0 && !explicitFreeSignal) markers.push(...extractMarkers(context));

  const productKeys = (text) => OFFER_PRODUCT_PATTERNS
    .filter(([, pattern]) => pattern.test(text))
    .map(([key]) => key);
  let products = productKeys(signal);
  if (products.length === 0) products = productKeys(context);
  if (products.includes('hair-styling')) products = ['hair-styling'];
  if (products.length > 1) products = products.filter((product) => product !== 'food');
  if (/\b(?:vegan|veggie|vegetarisch)\b/.test(signal)) products.push('vegetarian');
  if (/\b(?:chicken|hahnchen|huhn)\b/.test(signal)) products.push('chicken');
  products = products.slice(0, 4);
  const concreteMarker = markers.length > 0;
  const freeMarker = /\b(?:gratis|kostenlos|free)\b/.test(context);
  const dateMarkers = uniqueMatches(context, /\b(20\d{2})[./-](\d{1,2})[./-](\d{1,2})(?=$|[^0-9])|\b(\d{1,2})[./](\d{1,2})(?:[./](20\d{2}))?\b/g,
    (match) => match[0].replace(/\s+/g, ''));

  if (!concreteMarker && !(freeMarker && products.length > 0 && dateMarkers.length > 0)) return '';
  if (products.length === 0) return '';
  const structuredDays = [...new Set([deal.validOn, deal.validFrom,
    deal.expiryEstimated === true || /ttl|fallback|unknown/i.test(deal.expirySource || '') ? '' : deal.validUntil].map(offerDay).filter(Boolean))].sort();
  const campaignDate = structuredDays.join('+') || dateMarkers.slice(0, 2).sort().join('+');
  const conditions = [
    /\b(?:neukunden?|erstbestellung|new customers?)\b/.test(context) ? 'new-customer' : '',
    /\b(?:nachsten einkauf|next purchase)\b/.test(context) ? 'next-purchase' : '',
    /\b(?:kostum|kostume|verkleidet|verkleidung|costume)\b/.test(context) ? 'costume' : '',
    /\b(?:reservier\w*|reservation|booking)\b/.test(context) ? 'reservation' : '',
    /\b(?:nur|only)\s+(?:mitglieder|members)\b/.test(context) ? 'membership' : '',
    /\b(?:bei kauf|beim kauf|with purchase)\b/.test(context) ? 'purchase' : '',
    ...uniqueMatches(context, /\b(?:ersten|first)\s+(\d+)\b/g, m => `first-${m[1]}`),
    ...uniqueMatches(context, /\b(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b/g),
    ...uniqueMatches(normalizeFingerprintText([deal.title, deal.description, deal.promotionEvidence].filter(Boolean).join(' ')), /\b(?:[01]?\d|2[0-3]):[0-5]\d\b/g),
    ...uniqueMatches(context, /\b(?:ab|uber|mindestbestellwert|minimum spend)\s*(?:€\s*)?(\d+(?:[.,]\d+)?)\s*(?:€|eur\b|euro\b)/g, m => `minimum-${m[1]}`),
  ].filter(Boolean).sort().join('+');
  return `offer:${brand}|${markers.join('+') || 'free'}|${products.sort().join('+')}|${campaignDate}|${conditions}|${offerBranchKey(deal)}`;
}

// Merchant aliases still need the same venue and dated promotion. An unresolved
// creator is not permission to merge two businesses inside the same food hall.
export function semanticVenueCampaignKey(deal = {}) {
  const branch = offerBranchKey(deal);
  if (['creator', 'discovery'].includes(deal.sourceAccountType) && !deal.merchantUsername) return '';
  const merchant = compactMerchantFingerprint(deal.merchantUsername || deal.brand)
    .replace(/official$/, '').replace(/(?:10[1-9]0|11\d0|12[0-3]0)$/, '');
  if (!branch || branch.includes('+') || deal.expiryEstimated === true
      || merchant.length < 3 || GENERIC_MERCHANT_KEYS.has(merchant)
      || /ttl|fallback|unknown/i.test(deal.expirySource || '')
      || !offerDay(deal.validOn || deal.validUntil)) return '';
  const key = semanticPromotionOfferKey({ ...deal, brand: `venue-${branch}-${merchant}` });
  return key ? `venue-campaign:${key}` : '';
}

export function semanticSocialOfferKey(deal = {}) {
  return semanticPromotionOfferKey(deal, { requireSocial: true });
}

// Only a less complete repost may be covered by an already delivered dated
// venue offer. Two explicitly different time slots must remain independent.
export function semanticVenueTimeGapKey(deal = {}, forReference = false) {
  const key = semanticVenueCampaignKey(deal);
  if (!key) return '';
  const parts = key.split('|');
  if (parts.length !== 6 || !/^20\d{2}-\d{2}-\d{2}$/.test(parts[3])) return '';
  const conditions = parts[4].split('+').filter(Boolean);
  const isClock = value => /^\d{1,2}:\d{2}$/.test(value);
  if (!forReference && conditions.some(isClock)) return '';
  parts[4] = conditions.filter(value => !isClock(value)).join('+');
  return `time-unspecified:${parts.join('|')}`;
}

export function semanticCrossPlatformOfferKey(deal = {}) {
  return semanticPromotionOfferKey(deal);
}

// These two official Austrian listing pages repeat the same family campaign.
// Require its complete identity; never merge on the merchant or "gratis" alone.
export function officialFamilyMealCampaignKey(deal = {}) {
  if (semanticBrandKey(deal) !== 'ikea') return '';
  let url;
  try { url = new URL(deal.url); } catch { return ''; }
  if (url.protocol !== 'https:' || !['ikea.com', 'www.ikea.com'].includes(url.hostname)
      || !['/at/de/food/', '/at/de/stores/neu-im-einrichtungshaus/'].includes(url.pathname)) return '';
  const raw = [deal.title, deal.description, deal.expiresOriginal, deal.expires].filter(Boolean).join(' ');
  const text = normalizeFingerprintText(raw);
  if (!/\bkindermenus?\b/.test(text) || !/\bgratis\b/.test(text) || !/\bikea family\b/.test(text)
      || !/\bwarmes?\w* hauptgericht\w*\b/.test(text)
      || /\b(?:nur|ausschliesslich|exklusiv)\s+(?:in|im|bei)\s+(?:(?:der|dem)\s+)?(?:filiale|einrichtungshaus|ikea|wien)\b/.test(text)) return '';
  const maxima = uniqueMatches(text, /\b(?:maximal|bis zu)\s+(\d+|zwei)\s+(?:gratis-)?(?:kindermenus?|kinder)\b/g,
    m => m[1] === 'zwei' ? '2' : m[1]);
  const ages = uniqueMatches(text, /\bbis\s+(\d+)\s+jahre\b/g, m => m[1]);
  const amounts = uniqueMatches(raw, /\bab\s+(\d+(?:[,.]\d+)?)\s*(?:€|eur\b|euro\b)/gi, m => Number(m[1].replace(',', '.')));
  if (maxima.length !== 1 || ages.length !== 1 || amounts.length !== 1) return '';
  const ranges = [...raw.matchAll(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})?\s*(?:bis|[–—-])\s*(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/gu)];
  const day = (y, m, d) => {
    const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
    return date.getUTCFullYear() === Number(y) && date.getUTCMonth() + 1 === Number(m)
      && date.getUTCDate() === Number(d) ? date.toISOString().slice(0, 10) : '';
  };
  const periods = [...new Set(ranges.map(m => {
    const start = day(m[3] || m[6], m[2], m[1]), end = day(m[6], m[5], m[4]);
    return start && end && start <= end ? `${start}/${end}` : '';
  }))];
  if (periods.length !== 1 || !periods[0]) return '';
  const [start, end] = periods[0].split('/');
  if ((deal.validFrom && String(deal.validFrom).slice(0, 10) !== start)
      || (deal.validUntil && String(deal.validUntil).slice(0, 10) !== end)) return '';
  return `official-family:ikea-at|${periods[0]}|max-${maxima[0]}|age-${ages[0]}|minimum-${amounts[0]}|family`;
}

function toIsoTimestamp(value) {
  if (value === null || value === undefined || value === '') return '';
  let candidate = value;
  if (typeof candidate === 'number' || /^\d{10,13}$/.test(cleanText(candidate))) {
    const number = Number(candidate);
    candidate = number < 1e12 ? number * 1000 : number;
  }
  const timestamp = Date.parse(candidate instanceof Date ? candidate.toISOString() : String(candidate));
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : '';
}

function normalizeUsername(value) {
  const username = cleanText(value).replace(/^@/, '').toLowerCase();
  return /^[a-z0-9._]{2,40}$/.test(username) && !RESERVED_INSTAGRAM_USERNAMES.has(username) ? username : '';
}

function instagramUrl(url) {
  const text = cleanText(url);
  if (!/^https?:\/\//i.test(text)) return null;
  try {
    const parsed = new URL(text);
    const host = parsed.hostname.toLowerCase().replace(/^(?:www\.|m\.)/, '');
    return host === 'instagram.com' ? parsed : null;
  } catch {
    return null;
  }
}

export function canonicalInstagramPostKey(url) {
  const parsed = instagramUrl(url);
  if (!parsed) return '';

  if (/^\/accounts\/login\/?$/i.test(parsed.pathname)) {
    const next = cleanText(parsed.searchParams.get('next'));
    if (next) {
      const nextUrl = /^https?:\/\//i.test(next) ? next : `https://instagram.com/${next.replace(/^\/+/, '')}`;
      return canonicalInstagramPostKey(nextUrl);
    }
  }

  const parts = parsed.pathname.split('/').filter(Boolean);
  const typeIndex = parts.findIndex((part) => ['p', 'reel', 'reels', 'tv'].includes(part.toLowerCase()));
  if (typeIndex < 0) return '';
  const shortcode = cleanText(parts[typeIndex + 1]).replace(/[^A-Za-z0-9_-].*$/, '');
  // Instagram shortcodes are case-sensitive; only URL shape/query noise is
  // canonicalized, never the shortcode itself.
  return shortcode ? `instagram:${shortcode}` : '';
}

export function decodeInstagramShortcodeDate(url) {
  const parsed = instagramUrl(url);
  if (!parsed) return null;

  const parts = parsed.pathname.split('/').filter(Boolean);
  const typeIndex = parts.findIndex((part) => ['p', 'reel', 'reels', 'tv'].includes(part.toLowerCase()));
  const shortcode = typeIndex >= 0 ? cleanText(parts[typeIndex + 1]) : '';
  if (!/^[A-Za-z0-9_-]{5,20}$/.test(shortcode)) return null;

  let mediaId = 0n;
  for (const char of shortcode) {
    const digit = INSTAGRAM_SHORTCODE_ALPHABET.indexOf(char);
    if (digit < 0) return null;
    mediaId = mediaId * 64n + BigInt(digit);
  }

  const timestamp = Number((mediaId >> 23n) + 1314220021300n);
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime()) || date < new Date('2011-01-01T00:00:00.000Z')) return null;
  return date;
}

export function canonicalSocialPostKey(url) {
  const instagramKey = canonicalInstagramPostKey(url);
  if (instagramKey) return instagramKey;

  const text = cleanText(url);
  if (!/^https?:\/\//i.test(text)) return '';
  try {
    const parsed = new URL(text);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (host.endsWith('tiktok.com')) {
      const videoIndex = parts.findIndex((part) => part.toLowerCase() === 'video');
      if (videoIndex >= 0 && parts[videoIndex + 1]) {
        return `tiktok:video:${parts[videoIndex + 1].toLowerCase()}`;
      }
    }
  } catch {
    // The caller can still use a non-social URL key.
  }
  return '';
}

export function canonicalDealUrl(url) {
  const text = cleanText(url);
  if (!/^https?:\/\//i.test(text)) return '';
  const postKey = canonicalInstagramPostKey(text);
  if (postKey) return postKey;
  try {
    const parsed = new URL(text);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const metaAdId = /(?:^|\.)facebook\.com$/i.test(host)
      && /^\/ads\/(?:library\/?|archive\/render_ad\/?)/i.test(parsed.pathname)
      ? cleanText(parsed.searchParams.get('id')).replace(/[^A-Za-z0-9._-]/g, '')
      : '';
    if (metaAdId) return `meta-ad:${metaAdId}`;
    parsed.hash = '';
    parsed.search = '';
    parsed.hostname = host;
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    return parsed.toString().toLowerCase();
  } catch {
    return text.replace(/[#?].*$/, '').replace(/\/+$/, '').toLowerCase();
  }
}

export function extractStructuredOwnerUsername(deal = {}) {
  const candidates = [
    deal.ownerUsername,
    deal.owner_username,
    deal.accountUsername,
    deal.instagramUsername,
    deal.instagramHandle,
    deal.username,
    deal.owner?.username,
    deal.user?.username,
    deal.account?.username,
    deal.media?.ownerUsername,
    deal.media?.owner?.username,
    deal.evidence?.username,
  ];
  return candidates.map(normalizeUsername).find(Boolean) || '';
}

export function extractInstagramProfileUsername(url) {
  const parsed = instagramUrl(url);
  if (!parsed) return '';
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length !== 1) return '';
  return normalizeUsername(parts[0]);
}

function publicationCandidates(deal = {}) {
  return [
    ['sourcePublishedAt', deal.sourcePublishedAt, 5, deal.sourcePublishedAtSource || deal.sourceDateSource],
    ['source_published_at', deal.source_published_at, 5, deal.sourcePublishedAtSource || deal.sourceDateSource],
    ['postPublishedAt', deal.postPublishedAt, 5, deal.postPublishedAtSource],
    ['postTimestamp', deal.postTimestamp, 5, deal.postTimestampSource],
    ['takenAt', deal.takenAt, 5, deal.takenAtSource],
    ['taken_at_timestamp', deal.taken_at_timestamp, 5, deal.takenAtSource],
    ['timestamp', deal.timestamp, 4, deal.timestampSource],
    ['publishedAt', deal.publishedAt, 3, deal.publishedAtSource],
    ['pubDate', deal.pubDate, 2, deal.pubDateSource || deal.sourceDateSource || deal.timestampSource],
  ];
}

function discoveryCandidates(deal = {}) {
  return [
    deal.discoveredAt,
    deal.collectedAt,
    deal.scrapedAt,
    deal.fetchedAt,
    deal.createdAt,
    deal.lastUpdated,
  ];
}

export function getPublicationEvidence(deal = {}) {
  const usable = [];
  const untrusted = [];

  for (const [field, value, defaultRank, rawDeclaredSource] of publicationCandidates(deal)) {
    const timestamp = toIsoTimestamp(value);
    if (!timestamp) continue;
    const declaredSource = cleanText(rawDeclaredSource);
    const sourceLabel = declaredSource || field;
    const trustedBusinessDiscoveryTimestamp = /meta[-_. ]?business[-_. ]?discovery[-_. ]?timestamp/i.test(sourceLabel);
    if (UNTRUSTED_PUBLICATION_SOURCE_PATTERN.test(sourceLabel) && !trustedBusinessDiscoveryTimestamp) {
      untrusted.push(timestamp);
      continue;
    }
    // A low-quality pubDate must never become high-confidence merely because a
    // downstream normalizer copied it into sourcePublishedAt.
    const rank = declaredSource
      ? (TRUSTED_PUBLICATION_SOURCE_PATTERN.test(declaredSource) ? Math.max(defaultRank, 4) : Math.min(defaultRank, 2))
      : defaultRank;
    usable.push({
      sourcePublishedAt: timestamp,
      sourcePublishedAtSource: sourceLabel,
      publicationEvidenceRank: rank,
      field,
    });
  }

  usable.sort((left, right) => right.publicationEvidenceRank - left.publicationEvidenceRank
    || Date.parse(right.sourcePublishedAt) - Date.parse(left.sourcePublishedAt));
  const strongest = usable[0];
  const discoveredAt = discoveryCandidates(deal).map(toIsoTimestamp).find(Boolean) || untrusted[0] || '';
  if (strongest) return { ...strongest, discoveredAt };

  return {
    sourcePublishedAt: '',
    sourcePublishedAtSource: '',
    publicationEvidenceRank: 0,
    discoveredAt,
  };
}

function coordinatesFromDeal(deal = {}) {
  const latitude = Number(deal.latitude ?? deal.lat ?? deal.location?.latitude ?? deal.location?.lat);
  const longitude = Number(deal.longitude ?? deal.lng ?? deal.lon ?? deal.location?.longitude ?? deal.location?.lng);
  return Number.isFinite(latitude) && Number.isFinite(longitude) ? { latitude, longitude } : null;
}

export function usesInstagramCaptionHashtag(deal = {}) {
  return [deal.viennaEvidence, deal.evidence?.viennaEvidence].some(evidence =>
    cleanText(evidence?.source || evidence?.type) === 'instagram-caption-hashtag');
}

export function getViennaEvidence(deal = {}, options = {}) {
  if (locationConflictReason(deal)) return { hasViennaEvidence: false, type: 'conflict', value: '' };
  // A caption hashtag can route a post for review, but its derived city
  // label does not verify a merchant or a redemption location.
  const captionTagOnly = usesInstagramCaptionHashtag(deal);
  const declaredViennaEvidence = deal.viennaEvidence || deal.evidence?.viennaEvidence;
  if (declaredViennaEvidence && typeof declaredViennaEvidence === 'object' && !Array.isArray(declaredViennaEvidence)
      && declaredViennaEvidence.verified === true
      && (
        /(?:meta-target-location|apify-location|verified-account|merchant-registry|address|postal|coordinates|business-discovery|structured-location)/i.test(cleanText(declaredViennaEvidence.source || declaredViennaEvidence.type))
        || (
          /(?:instagram|tiktok)-post/i.test(cleanText(declaredViennaEvidence.source || declaredViennaEvidence.type))
          && (VIENNA_CITY_PATTERN.test(cleanText(declaredViennaEvidence.detail || declaredViennaEvidence.value))
            || VIENNA_POSTCODE_PATTERN.test(cleanText(declaredViennaEvidence.detail || declaredViennaEvidence.value)))
        )
      )) {
    return {
      hasViennaEvidence: true,
      type: cleanText(declaredViennaEvidence.source || declaredViennaEvidence.type),
      value: cleanText(declaredViennaEvidence.detail || declaredViennaEvidence.value || 'verified Vienna evidence'),
    };
  }

  if (!captionTagOnly && (deal.viennaVerified === true || deal.locationVerified === true)
      && VIENNA_CITY_PATTERN.test(cleanText(deal.city || deal.location?.city))) {
    return { hasViennaEvidence: true, type: 'verified-flag', value: 'verified Vienna location' };
  }

  const postalCode = cleanText(deal.postalCode || deal.zip || deal.zipCode || deal.location?.postalCode);
  if (VIENNA_POSTCODE_PATTERN.test(postalCode)) {
    return { hasViennaEvidence: true, type: 'postal-code', value: postalCode.match(VIENNA_POSTCODE_PATTERN)?.[1] || postalCode };
  }

  const structuredAddress = [
    deal.address,
    deal.streetAddress,
    deal.venueAddress,
    deal.location?.address,
    deal.location?.streetAddress,
  ].map(cleanText).filter(Boolean).join(' | ');
  const postcodeMatch = structuredAddress.match(VIENNA_POSTCODE_PATTERN);
  if (postcodeMatch) {
    return { hasViennaEvidence: true, type: 'address-postal-code', value: postcodeMatch[1] };
  }
  if (VIENNA_CITY_PATTERN.test(structuredAddress) && STREET_PATTERN.test(structuredAddress)) {
    return { hasViennaEvidence: true, type: 'street-address', value: structuredAddress };
  }

  const structuredCity = cleanText(deal.city || deal.location?.city || deal.venue?.city);
  if (!captionTagOnly && VIENNA_CITY_PATTERN.test(structuredCity)) {
    return { hasViennaEvidence: true, type: 'structured-city', value: structuredCity };
  }

  const coordinates = coordinatesFromDeal(deal);
  if (coordinates && coordinates.latitude >= 48.11 && coordinates.latitude <= 48.34 && coordinates.longitude >= 16.18 && coordinates.longitude <= 16.58) {
    return { hasViennaEvidence: true, type: 'coordinates', value: `${coordinates.latitude},${coordinates.longitude}` };
  }

  const registryUsernames = options.registryUsernames instanceof Set ? options.registryUsernames : new Set();
  const ownerUsername = extractStructuredOwnerUsername(deal);
  if (ownerUsername && registryUsernames.has(ownerUsername)) {
    return { hasViennaEvidence: true, type: 'verified-registry', value: ownerUsername };
  }

  return { hasViennaEvidence: false, type: '', value: '' };
}

function parseExpiryTimestamp(deal = {}, nowMs = Date.now()) {
  return expiryEvidence(deal, nowMs).timestampMs;
}

export function getExpiryEvidenceRank(deal = {}, field = 'expires') {
  const source = cleanText(field === 'expires'
    ? (deal.expiresSource || deal.expirySource)
    : (deal.expirySource || deal.expiresSource)).toLowerCase();
  const confidence = cleanText(deal.dateConfidence).toLowerCase();
  const kind = cleanText(deal.expiryKind).toLowerCase();

  // Review TTLs are delivery safeguards, not evidence that an offer is still
  // running. They must never revive a stronger explicit/content-derived date.
  if (/short[-_. ]?review[-_. ]?ttl|review[-_. ]?ttl|fallback|weak[-_. ]?import/.test(`${source} ${kind}`)) {
    return 10;
  }

  let rank = ['validUntil', 'validOn'].includes(field) ? 55 : field === 'expires' ? 40 : 30;
  if (/^(?:url|url[._ -].*)$/.test(source) || deal.expiresDetectedFromUrl) rank = Math.max(rank, 85);
  else if (/(?:content[-_. ]?date|post[-_. ]?caption|explicit[-_. ]?validity|delivery[-_. ]?stop|business[-_. ]?discovery|merchant|instagram|meta|apify)/.test(source)) {
    rank = Math.max(rank, 75);
  }
  if (confidence === 'high') rank += 5;
  else if (confidence === 'medium') rank += 2;
  else if (confidence === 'low') rank -= 10;
  return Math.max(1, rank);
}

function expiryEvidence(deal = {}, nowMs = Date.now()) {
  const fields = [
    ['validUntil', deal.validUntil],
    ['validOn', deal.validOn],
    ['expires', deal.expires],
    ['end_date', deal.end_date],
    ['validity_date', deal.validity_date],
  ];
  const candidates = [];
  for (const [field, value] of fields) {
    const timestamp = toIsoTimestamp(value);
    if (!timestamp) continue;
    const timestampMs = Date.parse(timestamp);
    candidates.push({
      field,
      timestamp,
      timestampMs,
      rank: getExpiryEvidenceRank(deal, field),
      future: timestampMs >= nowMs,
    });
  }
  return candidates.sort((a, b) => b.rank - a.rank
    || Number(b.future) - Number(a.future)
    || b.timestampMs - a.timestampMs)[0]
    || { field: '', timestamp: '', timestampMs: null, rank: 0, future: false };
}

function evidenceScore(deal = {}, options = {}) {
  const publication = getPublicationEvidence(deal);
  const vienna = getViennaEvidence(deal, options);
  const nowMs = options.now instanceof Date ? options.now.getTime() : Number(options.now) || Date.now();
  const expiry = parseExpiryTimestamp(deal, nowMs);
  return publication.publicationEvidenceRank * 30
    + (vienna.hasViennaEvidence ? 35 : 0)
    + (Number.isFinite(expiry) && expiry >= nowMs ? 22 : Number.isFinite(expiry) ? 4 : 0)
    + (canonicalInstagramPostKey(deal.url || deal.post_url || deal.postUrl) ? 12 : 0)
    + Math.min(Math.max(Number(deal.qualityScore) || 0, 0), 100) / 10;
}

function uniqueStrings(values) {
  return [...new Set(values.flatMap((value) => Array.isArray(value) ? value : [value]).map(cleanText).filter(Boolean))];
}

function preferText(primary, secondary, field) {
  const first = cleanText(primary?.[field]);
  const second = cleanText(secondary?.[field]);
  if (!first) return second;
  if (!second) return first;
  return second.length > first.length ? second : first;
}

function isLegacyFirecrawlRecord(deal = {}) {
  return /\bfirecrawl\b/i.test([
    deal.source,
    deal.originSource,
    deal.id,
    deal.sourceKeys,
    deal.evidenceSources,
  ].flat().map(cleanText).join(' '));
}

export function mergeDealEvidence(left = {}, right = {}, options = {}) {
  const leftScore = evidenceScore(left, options);
  const rightScore = evidenceScore(right, options);
  const primary = rightScore > leftScore ? right : left;
  const secondary = primary === left ? right : left;
  const merged = { ...secondary, ...primary };

  for (const field of ['brand', 'title', 'description', 'address', 'ort', 'distance']) {
    merged[field] = preferText(primary, secondary, field);
  }
  if (primary.location && typeof primary.location === 'object') merged.location = primary.location;
  else if (secondary.location && typeof secondary.location === 'object') merged.location = secondary.location;
  else merged.location = preferText(primary, secondary, 'location');

  const publications = [getPublicationEvidence(left), getPublicationEvidence(right)]
    .filter((item) => item.sourcePublishedAt)
    .sort((a, b) => b.publicationEvidenceRank - a.publicationEvidenceRank || Date.parse(b.sourcePublishedAt) - Date.parse(a.sourcePublishedAt));
  const publication = publications[0] || getPublicationEvidence(merged);
  const discoveries = [getPublicationEvidence(left).discoveredAt, getPublicationEvidence(right).discoveredAt]
    .filter(Boolean)
    .sort((a, b) => Date.parse(a) - Date.parse(b));

  merged.sourcePublishedAt = publication.sourcePublishedAt || '';
  merged.sourcePublishedAtSource = publication.sourcePublishedAtSource || '';
  merged.pubDate = publication.sourcePublishedAt || '';
  merged.pubDateSource = publication.sourcePublishedAtSource || '';
  merged.discoveredAt = discoveries[0] || '';
  if (publication.publicationEvidenceRank < 4 && (isLegacyFirecrawlRecord(left) || isLegacyFirecrawlRecord(right))) {
    const legacyPublication = [left, right]
      .filter(isLegacyFirecrawlRecord)
      .map((deal) => ({
        timestamp: toIsoTimestamp(deal.pubDate),
        source: cleanText(deal.pubDateSource),
      }))
      .find((item) => item.timestamp);
    if (legacyPublication) {
      merged.pubDate = legacyPublication.timestamp;
      merged.pubDateSource = legacyPublication.source;
    }
  }

  const nowMs = options.now instanceof Date ? options.now.getTime() : Number(options.now) || Date.now();
  const expiryCandidates = [left, right]
    .map((deal) => ({ deal, evidence: expiryEvidence(deal, nowMs) }))
    .filter((item) => Number.isFinite(item.evidence.timestampMs))
    .sort((a, b) => b.evidence.rank - a.evidence.rank
      || Number(b.evidence.future) - Number(a.evidence.future)
      || b.evidence.timestampMs - a.evidence.timestampMs);
  const reviewedPeriod = [left, right].filter(hasReviewedOfferPeriod).sort((a, b) =>
    (Date.parse(b.liveEditedAt || b.slackEditedAt || b.communityDateReview?.at) || 0)
    - (Date.parse(a.liveEditedAt || a.slackEditedAt || a.communityDateReview?.at) || 0))[0];
  if (reviewedPeriod) {
    // An explicit removal of an inferred end date is meaningful too.
    copyOfferPeriod(merged, reviewedPeriod);
  } else if (expiryCandidates[0]) {
    const expiryDeal = expiryCandidates[0].deal;
    const selectedExpiry = expiryCandidates[0].evidence;
    const expiryFields = ['expires', 'expiresOriginal', 'expiresSource', 'expirySource', 'expiryKind', 'expiryDisplayText', 'validOn', 'validFrom', 'validUntil', 'end_date', 'validity_date', 'dateConfidence'];
    for (const field of expiryFields) delete merged[field];
    for (const field of ['expiryKind', 'expiryDisplayText', 'validFrom', 'dateConfidence']) {
      if (cleanText(expiryDeal[field])) merged[field] = expiryDeal[field];
    }
    merged.expires = selectedExpiry.timestamp;
    if (selectedExpiry.field === 'validOn') merged.validOn = selectedExpiry.timestamp;
    if (selectedExpiry.field === 'validUntil') merged.validUntil = selectedExpiry.timestamp;
    if (selectedExpiry.field === 'end_date') merged.end_date = selectedExpiry.timestamp;
    if (selectedExpiry.field === 'validity_date') merged.validity_date = selectedExpiry.timestamp;
    const selectedExpirySource = selectedExpiry.field === 'expires'
      ? cleanText(expiryDeal.expiresSource || expiryDeal.expirySource)
      : cleanText(expiryDeal.expirySource || expiryDeal.expiresSource);
    merged.expiresSource = selectedExpirySource || selectedExpiry.field;
    merged.expirySource = selectedExpirySource || selectedExpiry.field;
    if (toIsoTimestamp(expiryDeal.expiresOriginal) === selectedExpiry.timestamp) {
      merged.expiresOriginal = expiryDeal.expiresOriginal;
    }
    const literal = cleanText(expiryDeal.expiresOriginal || expiryDeal.expiryDisplayText);
    const shape = parseExpiryShape(literal, { now: new Date(nowMs) });
    const terminal = shape.validUntil || shape.validOn;
    if (terminal && terminal === selectedExpiry.timestamp.slice(0, 10)) {
      // Preserve the complete consistent window, not just its ranked terminal field.
      merged.expiresOriginal = literal;
      for (const field of ['validOn', 'validUntil', 'validFrom', 'expiryDisplayText', 'expiryKind']) {
        if (expiryDeal[field]) merged[field] = expiryDeal[field];
      }
      if (toIsoTimestamp(expiryDeal.expires)?.slice(0, 10) === terminal) merged.expires = expiryDeal.expires;
    }
  }

  const leftVienna = getViennaEvidence(left, options);
  const rightVienna = getViennaEvidence(right, options);
  const viennaDeal = rightVienna.hasViennaEvidence && !leftVienna.hasViennaEvidence ? right : leftVienna.hasViennaEvidence ? left : null;
  if (viennaDeal) {
    for (const field of ['address', 'streetAddress', 'venueAddress', 'postalCode', 'zip', 'zipCode', 'city', 'location', 'ort', 'distance', 'latitude', 'longitude']) {
      if (viennaDeal[field] !== undefined && cleanText(viennaDeal[field])) merged[field] = viennaDeal[field];
    }
    const evidence = getViennaEvidence(viennaDeal, options);
    merged.viennaVerified = true;
    merged.viennaEvidence = { verified: true, type: evidence.type, source: evidence.type, value: evidence.value, detail: evidence.value };
  }

  const ownerUsername = extractStructuredOwnerUsername(primary) || extractStructuredOwnerUsername(secondary);
  if (ownerUsername) merged.ownerUsername = ownerUsername;
  merged.qualityScore = Math.max(Number(left.qualityScore) || 0, Number(right.qualityScore) || 0);
  merged.votes = Math.max(Number(left.votes) || 0, Number(right.votes) || 0);
  merged.sourceKeys = uniqueStrings([left.sourceKeys, right.sourceKeys, left.source, right.source, left.originSource, right.originSource]);
  merged.evidenceSources = uniqueStrings([left.evidenceSources, right.evidenceSources, left.source, right.source]);

  return merged;
}

// Preserve separately redeemable OMV products even when their evidence URL is shared.
// The strict producer ID also survives Slack text round-trips without hidden metadata.
export function officialOmvVariantKey(deal = {}) {
  const match = cleanText(deal.id).match(/^joe-omv-current-([a-f0-9]{12})-([a-f0-9]{12})$/);
  if (!match || !/\bOMV\b/i.test(deal.brand || '')) return '';
  try {
    const url = new URL(cleanText(deal.url).replace(/&amp;/g, '&'));
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
    const merchant = ['www.omv.at', 'omv.at'].includes(url.hostname)
      && /^\/de\/(?:viva\/viva-kaffee(?:\/.*)?|markenpartner\/joe-partner)\/?$/.test(url.pathname);
    const press = url.hostname === 'presse.ikp.at' && /^\/news-[a-z0-9-]+$/i.test(url.pathname)
      && url.searchParams.get('menueid') === '33632' && /^\d+$/.test(url.searchParams.get('id') || '');
    const start = cleanText(deal.validFrom).slice(0, 10);
    const end = cleanText(deal.validUntil || deal.expires).slice(0, 10);
    if (!/^20\d{2}-\d{2}-\d{2}$/.test(end) || start && !/^20\d{2}-\d{2}-\d{2}$/.test(start)) return '';
    return merchant || press ? `omv-variant:${match[2]}:${start}:${end}` : '';
  } catch { return ''; }
}

// Shop links are shared by many distinct coupons. The gs- ID survives
// Slack previews even if the original voucherId field is no longer available.
export function voucherOfferKey(deal = {}) {
  const id = /^gs-([a-z0-9_-]+)$/i.exec(cleanText(deal?.id))?.[1];
  if (!id || (deal.voucherId != null && String(deal.voucherId) !== id)) return '';
  try {
    const url = new URL(deal.url);
    if (url.protocol !== 'https:' || !/^(?:www\.)?gutscheine\.at$/.test(url.hostname)
      || url.username || url.password || url.port || url.searchParams.getAll('code').some(code => code !== id)) return '';
    // The preview may correct spelling, format currency, or display a
    // localized brand name. Compare stable shop, amount and eligibility terms.
    const merchant = (url.pathname.replace(/\/+$/, '') || cleanText(deal.brand)).toLowerCase();
    const title = cleanText(deal.title).toLowerCase();
    const amounts = (title.match(/\d+(?:[,.]\d+)?\s*(?:%|€|eur\b)|€\s*\d+(?:[,.]\d+)?/g) || [])
      .map(value => value.replace(/\s+/g,'').replace(',','.').replace('eur','€'));
    const eligibility = title.match(/neukund\w*|bestandskund\w*|newsletter|erstbestell\w*|student\w*/g) || [];
    const terms = [merchant, amounts.length ? amounts : title, eligibility, deal.couponCode, deal.minimumSpend, deal.conditions];
    return 'gutscheine:' + id + ':' + createHash('sha256').update(JSON.stringify(terms)).digest('hex');
  } catch { return ''; }
}

export function duplicateDealKey(deal = {}) {
  const voucher = voucherOfferKey(deal);
  if (voucher) return voucher;
  const omvVariant = officialOmvVariantKey(deal);
  if (omvVariant) return omvVariant;
  const postKey = canonicalInstagramPostKey(deal.url || deal.post_url || deal.postUrl)
    || canonicalInstagramPostKey(deal.post_url || deal.postUrl);
  if (postKey) return postKey;
  const url = canonicalDealUrl(deal.url || deal.post_url || deal.postUrl);
  if (url.startsWith('meta-ad:')) return url;
  const title = cleanText(deal.title).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return url && title ? `${url}|${title}` : '';
}

export function mergeDuplicateDealRecords(deals = [], options = {}) {
  const merged = [];
  const keyToIndex = new Map();
  let duplicateCount = 0;

  for (const deal of deals) {
    const original = duplicateDealKey(deal);
    const key = original && original.includes('|') && options.termsSuffix
      ? original + options.termsSuffix(deal) : original;
    if (!key || !keyToIndex.has(key)) {
      if (key) keyToIndex.set(key, merged.length);
      merged.push(deal);
      continue;
    }
    const index = keyToIndex.get(key);
    merged[index] = mergeDealEvidence(merged[index], deal, options);
    duplicateCount += 1;
  }

  return { deals: merged, duplicateCount };
}
