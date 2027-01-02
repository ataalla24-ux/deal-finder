function cleanText(value) {
  if (!value) return '';
  return String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const CATEGORY_ALIASES = {
  gottesdienste: 'kirche',
  church: 'kirche',
  christlich: 'kirche',
  christlichevents: 'events',
  gemeinde: 'kirche',
  'essen & trinken': 'essen',
  restaurant: 'essen',
  gastro: 'essen',
  food: 'essen',
  cafe: 'kaffee',
  'café': 'kaffee',
  coffee: 'kaffee',
  supermarket: 'supermarkt',
  market: 'supermarkt',
  lebensmittel: 'supermarkt',
  drogerie: 'beauty',
  kosmetik: 'beauty',
  fashion: 'shopping',
  mode: 'shopping',
  tech: 'technik',
  elektronik: 'technik',
  stream: 'streaming',
  culture: 'kultur',
  museum: 'kultur',
  festival: 'kultur',
  travel: 'reisen',
  urlaub: 'reisen',
  transport: 'reisen',
};

const WEAK_CATEGORIES = new Set(['', 'wien', 'gratis', 'shopping']);

const CHRISTIAN_KEYWORDS = [
  'kirche', 'gemeinde', 'pfarre', 'pfarr', 'gottesdienst', 'messe', 'anbetung',
  'bibel', 'jesus', 'christ', 'christlich', 'evangelisch', 'katholisch', 'freikirche',
  'jugendgottesdienst', 'lobpreis', 'andacht', 'segnung', 'worship', 'himmelsstürmer',
  'himmelsstuermer', 'christlicher event', 'gebetsabend', 'glaubensabend',
  'hillsong', 'icf', 'jesuszentrum', 'cig'
];

const SERVICE_KEYWORDS = [
  'gottesdienst', 'messe', 'hl. messe', 'liturgie', 'beichte', 'vesper',
  'sonntag', 'samstag', 'werktag', 'uhr'
];

const CHRISTIAN_EVENT_KEYWORDS = [
  'event', 'abend', 'worship', 'konzert', 'festival', 'treffen', 'jugendabend',
  'lobpreisabend', 'gebetsabend', 'anbetungsabend', 'himmelsstürmer', 'himmelsstuermer'
];

const CATEGORY_HINTS = {
  kaffee: [
    'kaffee', 'coffee', 'cafe', 'café', 'espresso', 'latte', 'cappuccino',
    'matcha', 'tee', 'tea', 'chai', 'starbucks', 'tchibo', 'nespresso', 'mccafe'
  ],
  essen: [
    'restaurant', 'essen', 'food', 'speisen', 'speisenplatte', 'pizza', 'burger', 'kebab', 'kebap', 'döner',
    'doener', 'doner', 'falafel', 'wrap', 'brunch', 'buffet', 'snack', 'cocktail',
    'drink', 'drinks', 'getränk', 'getraenk', 'cola', 'saft', 'smoothie', 'tonic',
    'boba', 'bubble tea', 'sandwich', 'schnitzel', 'ramen', 'donburi', 'nudeln',
    'noodles', 'curry', 'steak', 'bbq', 'grill', 'fleisch', 'mittag', 'menü',
    'menue', 'mcdonald', 'burger king', 'subway', 'domino', 'kfc', 'vapiano',
    'lieferando', 'mjam', 'uber eats', 'croissant',
    'frühstück', 'fruehstueck', 'eis', 'eissalon', 'gelato', 'ice cream',
    'dessert', 'schoko', 'schokolade', 'erdbeer', 'erdbeere', 'erdbeeren',
    'chocoberry', 'waffel', 'pancake', 'kuchen', 'torte', 'bäckerei', 'backerei',
    'bakery', 'krapfen', 'dumpling', 'dumplings', 'gyoza', 'sushi', 'early dinner'
  ],
  supermarkt: [
    'supermarkt', 'lebensmittel', 'einkauf', 'gutscheinheft', 'jö', 'joe',
    'spar', 'billa', 'hofer', 'lidl', 'penny', 'libro', 'unimarkt', 'adeg'
  ],
  fitness: [
    'fitness', 'gym', 'workout', 'probetraining', 'studio', 'fitinn', 'mcfit',
    'clever fit', 'john harris', 'crossfit', 'yoga'
  ],
  reisen: [
    'flug', 'flight', 'hotel', 'reise', 'urlaub', 'wizz', 'ryanair', 'oebb',
    'öbb', 'bahn', 'rail', 'ticket', 'klimaticket', 'airbnb', 'booking'
  ],
  kultur: [
    'museum', 'ausstellung', 'kino', 'theater', 'konzert', 'festival',
    'vernissage', 'lesung', 'kunst', 'kabarett', 'oper'
  ],
  streaming: [
    'spotify', 'netflix', 'disney+', 'prime video', 'youtube premium', 'deezer',
    'streaming', 'hörbuch', 'hoerbuch', 'podcast'
  ],
  technik: [
    'iphone', 'ipad', 'macbook', 'airpods', 'apple', 'samsung', 'playstation',
    'xbox', 'smartphone', 'tablet', 'laptop', 'mediamarkt', 'saturn', 'a1',
    'magenta', 'drei'
  ],
  beauty: [
    'parfum', 'make-up', 'kosmetik', 'beauty', 'pflege', 'sephora', 'douglas',
    'dm', 'bipa', 'müller', 'mueller', 'friseur'
  ],
  freizeit: [
    'minigolf', 'mini-golf', 'indoor-minigolf', 'bowling', 'escape room',
    'trampolin', 'lasertag', 'kartbahn', 'spielefest', 'sportfest',
    'sport- und spielefest'
  ],
  shopping: [
    'gutschein', 'rabattcode', 'coupon', 'sale', 'shop', 'shopping', 'amazon',
    'zalando', 'about you', 'ikea', 'möbel', 'moebel', 'haushalt', 'reinigung',
    'küche', 'kueche', 'trinkgläser', 'trinkglaeser', 'auflaufform', 'geschirr'
  ]
};

function buildSignalText(parts = []) {
  return parts.map((part) => cleanText(part)).filter(Boolean).join(' ').toLowerCase();
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasTerm(text, token) {
  const term = cleanText(token).toLowerCase();
  if (!term) return false;
  if (/^[\p{L}\p{N}]+$/u.test(term)) {
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(term)}($|[^\\p{L}\\p{N}])`, 'iu').test(text);
  }
  return text.includes(term);
}

function hasAnyTerm(text, tokens = []) {
  return tokens.some((token) => hasTerm(text, token));
}

const ADMISSION_TITLE = /\b(?:(?:museums|kino|konzert|theater)[- ]?)?(?:eintritt|einlass)\b|\b(?:admission|(?:free|reduced)\s+entry|tickets?)\b/i;
const INCLUDED_FOOD = 'kaffee|coffee|espresso|latte|tee|tea|matcha|speisen?|essen|food|meals?|dinners?|menüs?|menues?|getränke?|getraenke?|drinks?|brunch|buffet|frühstück|fruehstueck|snacks?|pizza|burger|popcorn|kuchen|desserts?|cocktails?';
const EXPLICIT_FOOD_BENEFIT = 'gratis|kostenlos(?:e[rmns]?)?|kostenfrei(?:e[rmns]?)?|free|inklusive|inkl\\.?|inbegriffen|enthalten';
const foodWithBenefit = new RegExp(
  `\\b(?:${EXPLICIT_FOOD_BENEFIT})\\s+(?:(?:ein(?:e[nmr]?)?|a|an|one|zwei)\\s+)?(${INCLUDED_FOOD})\\b`
  + `|\\b(${INCLUDED_FOOD})\\s+(?:(?:ist|sind|gibt es|is|are)\\s+)?(?:im (?:ticketpreis|eintrittspreis|preis)\\s+(?:ist\\s+)?)?(?:${EXPLICIT_FOOD_BENEFIT})\\b`
  + `|\\b\\d{1,2}\\s*%\\s*(?:rabatt\\s*)?(?:auf|off)\\s+(?:(?:alle|all)\\s+)?(${INCLUDED_FOOD})\\b`, 'i',
);
const foodInTitlePackage = new RegExp(`(?:\\+\\s*|\\b(?:mit|with)\\s+)(?:(?:ein(?:e[nmr]?)?|a|an|zwei)\\s+)?(${INCLUDED_FOOD})\\b`, 'i');

export function admissionOfferCategory(deal = {}) {
  if ([deal.slackEditedFields, deal.liveEditedFields].flat()
    .some(field => /^(?:category|kategorie)$/i.test(field))) return '';
  const title = buildSignalText([deal.title]);
  if (!ADMISSION_TITLE.test(title)) return '';
  const supplied = cleanText(deal.category).toLowerCase();
  const declared = CATEGORY_ALIASES[supplied] || supplied;
  if (!['kultur', 'freizeit', 'events', 'essen', 'kaffee'].includes(declared) && !WEAK_CATEGORIES.has(declared)) return '';
  const venue = ['freizeit', 'kultur'].find(category => hasAnyTerm(title, CATEGORY_HINTS[category]))
    || (/\b(?:(?:museums|kino|konzert|theater)eintritt|freiluftmuseum)\b/.test(title) ? 'kultur' : '')
    || (['freizeit', 'kultur'].includes(declared) ? declared : '');
  if (!venue) return '';

  // The ticket is the offer unless the text binds a named food or drink to a
  // benefit. A menu, a food stall or a suggestion to pack a drink is incidental.
  const bundled = title.match(foodInTitlePackage)?.[1];
  const explicit = [title, deal.description, deal.promotionEvidence].flatMap(value =>
    cleanText(value).toLowerCase().split(/(?<!\d)[.!?](?=\s|$)|[;,]|\baber\b/))
    .filter(clause => !/\b(?:kein\w*|nicht|not|ohne|separat|mitbringen|einpacken)\b/i.test(clause))
    .map(clause => clause.match(foodWithBenefit)?.slice(1).find(Boolean)).find(Boolean);
  const product = explicit || (!/\b(?:ohne|nicht|mitbringen|einpacken|im gepäck)\b/.test(title) && bundled);
  if (!product) return venue;
  return hasAnyTerm(product, CATEGORY_HINTS.kaffee) ? 'kaffee' : 'essen';
}

function isChristianText(text) {
  return hasAnyTerm(text, CHRISTIAN_KEYWORDS);
}

function hasServiceContext(text) {
  return hasAnyTerm(text, SERVICE_KEYWORDS);
}

function isChristianEvent(text) {
  return hasAnyTerm(text, CHRISTIAN_EVENT_KEYWORDS);
}

// The jeweller and the religious keyword share a name. Require a retail
// signal so genuine church listings continue to use the usual classifier.
function isChristVoucher(text) {
  return /\bchrist[-\s]+(?:rabattcodes?|gutscheincodes?|gutscheine?|onlineshop)\b/i.test(text)
    || /\b(?:gutscheine\.at\/christ|christ\.at)\b/i.test(text) && /\b(?:gutscheine?|rabatt(?:codes?)?|accessoires)\b/i.test(text);
}

function inferCategoryFromText(parts = []) {
  const text = buildSignalText(parts);
  if (!text) return null;
  if (isChristVoucher(text)) return 'shopping';
  if (isKitchenApplianceOffer(text)) return 'shopping';
  if (/\bsupermarkt\b/i.test(text) && !hasAnyTerm(text, CATEGORY_HINTS.kaffee)) return 'supermarkt';
  if (/\bcentimeter\b/i.test(text) && /\b(?:lokale?|speisenplatte|\d+\s*meter\s+österreich)\b/i.test(text)) return 'essen';

  if (isChristianText(text)) {
    if (hasServiceContext(text)) return 'kirche';
    if (isChristianEvent(text)) return 'events';
    return 'kirche';
  }

  if (hasAnyTerm(text, CATEGORY_HINTS.freizeit)) return 'freizeit';
  if (hasAnyTerm(text, CATEGORY_HINTS.fitness)) return 'fitness';
  if (hasAnyTerm(text, CATEGORY_HINTS.kaffee)) return 'kaffee';
  if (hasAnyTerm(text, CATEGORY_HINTS.essen)) return 'essen';
  if (hasAnyTerm(text, CATEGORY_HINTS.supermarkt)) return 'supermarkt';
  if (hasAnyTerm(text, CATEGORY_HINTS.reisen)) return 'reisen';
  if (hasAnyTerm(text, CATEGORY_HINTS.kultur)) return 'kultur';
  if (hasAnyTerm(text, CATEGORY_HINTS.streaming)) return 'streaming';
  if (hasAnyTerm(text, CATEGORY_HINTS.technik)) return 'technik';
  if (hasAnyTerm(text, CATEGORY_HINTS.beauty)) return 'beauty';
  if (hasAnyTerm(text, CATEGORY_HINTS.shopping)) return 'shopping';

  return null;
}

// Product, purchase conditions and Austrian store participation were read
// together from this receipt campaign. Excluded online shops in its full
// legal text (e.g. dm/BIPA) do not describe the product or redemption channel.
export function isMarktguruFoodCampaign(deal = {}) {
  return deal.originSource === 'power-official-food' && /^power-food-[a-f0-9]{12}$/.test(deal.id || '')
    && /^https:\/\/www\.marktguru\.at\/mb\/[a-z0-9-]+-cashback-\d+$/.test(deal.url || '')
    && deal.evidence?.source === 'official-merchant-page' && deal.evidence.sourceUrl === deal.url
    && deal.evidence.merchantSourceKey === 'marktguru Cashback'
    && deal.evidence.extractionMethod === 'published-receipt-campaign'
    && /^[0-9a-f]{64}$/.test(deal.evidence.contentHash || '');
}

function normalizeCategoryForScraper(rawCategory, parts = [], deal = {}) {
  if (isMarktguruFoodCampaign(deal) && ![deal.slackEditedFields, deal.liveEditedFields].flat()
    .some(field => /^(?:category|kategorie)$/i.test(field))) return 'essen';
  const original = cleanText(rawCategory).toLowerCase();
  const category = CATEGORY_ALIASES[original] || original;
  const inferred = inferCategoryFromText(parts);
  const text = buildSignalText([category, ...parts]);
  if (isChristVoucher(text)) return 'shopping';
  if (isKitchenApplianceOffer(buildSignalText(parts))) return 'shopping';
  if (category === 'technik' && ['essen', 'kaffee'].includes(inferred)
      && !/\b(?:iphone|ipad|macbook|airpods|samsung|playstation|xbox|smartphone|tablet|laptop)\b/i.test(text)) return inferred;

  const admission = admissionOfferCategory({ ...deal, category, title: deal.title || parts[0], description: deal.description || parts[1] });
  if (category === 'events') return isChristianText(text) ? 'events' : (admission || inferred || 'kultur');
  if (isChristianText(text) && hasServiceContext(text)) return 'kirche';
  if (category === 'kirche') return 'kirche';
  if (admission) return admission;
  if (category === 'kaffee' && inferred === 'supermarkt') return inferred;

  if (['essen', 'kaffee'].includes(category) && ['fitness', 'freizeit', 'kultur', 'reisen', 'beauty'].includes(inferred)) {
    return inferred;
  }

  if (WEAK_CATEGORIES.has(category)) {
    if (inferred) return inferred;
    // Meal names can resolve a generic source label, but never override a
    // reviewed category or a stronger signal such as a cinema or hotel.
    const copy = deal.title || deal.description ? buildSignalText([deal.title, deal.description]) : text;
    if (hasAnyTerm(copy, ['vorspeise', 'vorspeisen', 'hauptgericht', 'hauptgerichte', 'hauptgerichten'])
      && ![deal.slackEditedFields, deal.liveEditedFields].flat().some(field => /^(?:category|kategorie)$/i.test(field))) {
      return 'essen';
    }
  }
  // The secondary benefit does not turn a discounted stay into a meal.
  if (category==='reisen' && /\b\d{1,2}\s*%\s*(?:off (?:vienna |hotel )?stays|auf (?:den |deinen |ihren )?(?:hotelaufenthalt\w*|übernachtung\w*))\b/iu.test(parts.join(' '))) return 'reisen';
  if (['shopping', 'beauty', 'kultur', 'reisen'].includes(category) && (inferred === 'essen' || inferred === 'kaffee')) return inferred;
  if (category === 'shopping' && inferred && inferred !== 'shopping') return inferred;

  return category || inferred || 'wien';
}

// Product specifications distinguish a kitchen device from meals made with it.
export function isKitchenApplianceOffer(value) {
  const text = cleanText(value);
  return /\b(?:multigrill|kontaktgrill|airfryer|heißluftfritteuse|heissluftfritteuse|sandwichmaker|kaffeemaschine)\b/i.test(text)
    && /\b(?:watt|gerät|geraet|maschine|leistung)\b|\b\d{3,4}\s*w\b/i.test(text)
    && /\d\s*(?:€|eur\b|euro\b|%)|€\s*\d/i.test(text);
}

export {
  cleanText,
  inferCategoryFromText,
  normalizeCategoryForScraper,
};
