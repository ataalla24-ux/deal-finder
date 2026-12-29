// Keep provider construction and command-line side effects out of stored-evidence replay.
function normalizeText(value) {
  return (value || '').toString().replace(/\s+/g, ' ').trim();
}

function stableHash(str) {
  let hash = 5381;
  for (let i = 0; i < str.length; i += 1) {
    hash = ((hash << 5) + hash) ^ str.charCodeAt(i);
    hash = hash >>> 0;
  }
  return hash.toString(36);
}

function dealId(brand, title, url) {
  return `fc3-${stableHash(`${brand}|${title}|${url}`)}`;
}

function isInstagramPostUrl(url) {
  return /^https?:\/\/(www\.)?instagram\.com\/(p|reel)\//i.test(normalizeText(url));
}

function looksLikeGiveaway(text) {
  return /(gewinnspiel|giveaway|verlosen|zu gewinnen|markiere.*freund|tagge.*freund|kommentiere.*gewinnen|like.*comment)/i.test(text);
}

function hasRequiredOfferSignal(text) {
  return /(gratis|kostenlos|1\s*\+\s*1|2\s*für\s*1|2\s*for\s*1|bogo|\d{1,2}\s*%|rabatt|aktion|coupon|gutschein|statt\s+(?:€\s*)?\d)/i.test(text);
}

function looksLikePureRestaurantIntro(text) {
  return /(neueröffnung|neueroeffnung|eröffnung|eroeffnung|opening)/i.test(text)
    && !hasRequiredOfferSignal(text);
}

function inferType(offerType) {
  if (/(1\s*\+\s*1|2\s*für\s*1|2\s*for\s*1|bogo)/i.test(offerType)) return 'bogo';
  if (/(gratis|kostenlos|free|umsonst|0 ?€)/i.test(offerType)) return 'gratis';
  return 'rabatt';
}

function inferCategory(foodAndDrinks, offerType) {
  const haystack = `${foodAndDrinks} ${offerType}`.toLowerCase();
  if (/(kaffee|coffee|espresso|latte|cappuccino|tee|matcha|drink|cocktail|smoothie|bubble tea|bier|beer|wein|wine)/i.test(haystack)) {
    return 'kaffee';
  }
  return 'essen';
}

export function normalizeConsumablesCandidate(raw,target,kind,retail) {
  const post = kind === 'agent' ? {...raw,discovery_target:target.url} : {
    validity_period: '',
    location: '',
    item_or_service: raw.title,
    original_post_url: raw.url,
    post_timestamp: '',
    offer_type: raw.description,
    owner_username: raw.ownerUsername,
    discovery_target: target.url,
    discovery_method: raw.discoveryMethod,
  };
  const validityPeriod = normalizeText(post.validity_period);
  const location = normalizeText(post.location);
  const itemOrService = normalizeText(post.item_or_service || post.food_and_drinks);
  const originalPostUrl = normalizeText(post.original_post_url);
  const postTimestampRaw = normalizeText(post.post_timestamp);
  const offerType = normalizeText(post.offer_type);
  const ownerUsername = normalizeText(post.owner_username).replace(/^@/, '').toLowerCase();
  const retailOwner = retail.get(post.discovery_target);
  if (retailOwner && ownerUsername !== retailOwner) {
    return { reason: 'unconfirmed-retail-owner', deal: { url: originalPostUrl } };
  }
  const offerSignal = `${itemOrService} ${offerType} ${validityPeriod}`;

  if (looksLikeGiveaway(offerSignal)) {
    return {
      reason: 'excluded-giveaway',
      deal: { title: offerType || itemOrService, brand: ownerUsername || location, url: originalPostUrl },
    };
  }
  if (looksLikePureRestaurantIntro(offerSignal) || !hasRequiredOfferSignal(offerSignal)) {
    return {
      reason: 'missing-concrete-offer',
      deal: { title: offerType || itemOrService, brand: ownerUsername || location, url: originalPostUrl },
    };
  }

  if (!originalPostUrl || !isInstagramPostUrl(originalPostUrl)) {
    return {
      reason: 'invalid-original-post-url',
      deal: {
        title: offerType || itemOrService,
        brand: ownerUsername || location,
        url: originalPostUrl,
      },
    };
  }

  const brand = ownerUsername || location.split(',')[0] || 'Instagram';
  const titleCore = offerType || itemOrService || 'Instagram Freebie';
  const title = `${brand}: ${titleCore}`.slice(0, 140);
  const type = inferType(offerSignal);
  const category = /(kosmetik|beauty|make.?up|parfum|pflege|shampoo|drogerie)/i.test(`${itemOrService} ${offerType}`)
    ? 'beauty'
    : (retailOwner || /(haushalt|reiniger|waschmittel|produkt|artikel)/i.test(`${itemOrService} ${offerType}`)
        ? 'shopping'
        : inferCategory(itemOrService, offerType));
  return {deal:{
    id: dealId(brand, title, originalPostUrl),
    brand,
    title,
    description: [itemOrService, offerType, location].filter(Boolean).join(' | '),
    type,
    category,
    source: 'Firecrawl Key 3 - Consumables',
    url: originalPostUrl,
    expires: '',
    expiresOriginal: validityPeriod,
    expiryDisplayText: validityPeriod,
    distance: location,
    hot: type === 'gratis' || type === 'bogo',
    isNew: true,
    priority: type === 'gratis' ? 1 : type === 'bogo' ? 2 : 4,
    votes: 1,
    qualityScore: type === 'gratis' ? 84 : type === 'bogo' ? 78 : 62,
    ownerUsername,
    reportedPostDate: postTimestampRaw,
    discoveryTarget: normalizeText(post.discovery_target),
    discoveryMethod: normalizeText(post.discovery_method) || 'firecrawl-agent',
  }};
}
