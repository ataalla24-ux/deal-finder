// Keep provider construction and command-line side effects out of stored-evidence replay.
function stableHash(str) {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash) ^ str.charCodeAt(i);
    hash = hash >>> 0;
  }
  return hash.toString(36);
}

function dealId(brand, title, url) {
  return `fc5-${stableHash(`${brand}|${title}|${url}`)}`;
}

function normalizeText(value) {
  return (value || '').toString().replace(/\s+/g, ' ').trim();
}

function isInstagramPostUrl(url) {
  return /^https?:\/\/(www\.)?instagram\.com\/(p|reel)\//i.test(normalizeText(url));
}

function looksLikeGiveaway(text) {
  return /(gewinnspiel|giveaway|verlosen|zu gewinnen|tagge|markiere.*freund|kommentiere.*gewinnen|like.*comment)/i.test(text);
}

function hasConcreteOfferSignal(text) {
  return /(gratis|kostenlos|free|umsonst|0 ?€|1\s*\+\s*1|2\s*(?:für|for)\s*1|bogo|\d{1,2}\s*%|rabatt|aktion|angebot|coupon|gutschein|happy hour|statt\s+(?:€\s*)?\d)/i.test(text);
}

function normalizeValidUntil(value) {
  if (!value) return '';
  if (typeof value === 'string') return normalizeText(value);
  if (typeof value === 'object') {
    try {
      return normalizeText(JSON.stringify(value));
    } catch {
      return '';
    }
  }
  return normalizeText(String(value));
}

function inferType(offerType, description) {
  const haystack = `${offerType} ${description}`.toLowerCase();
  if (/(1\s*\+\s*1|buy one get one|bogo|2\s*für\s*1|2\s*for\s*1)/i.test(haystack)) return 'bogo';
  if (/(gratis|kostenlos|free|umsonst|0 ?€)/i.test(haystack)) return 'gratis';
  return 'rabatt';
}

function inferCategory(description) {
  const haystack = description.toLowerCase();
  if (/(kaffee|coffee|espresso|latte|cappuccino|tee|matcha)/i.test(haystack)) return 'kaffee';
  return 'essen';
}

export function normalizeGastroCandidate(raw,target,kind) {
  const offer = kind === 'agent' ? {...raw,discovery_target:target.url} : {
    restaurant_name: raw.ownerUsername || 'Instagram Gastro',
    post_url: raw.url,
    post_date: '',
    offer_description: raw.title,
    offer_type: raw.description,
    valid_until: '',
    location: '',
    owner_username: raw.ownerUsername,
    discovery_target: target.url,
    discovery_method: raw.discoveryMethod,
  };
  const restaurant = normalizeText(offer.restaurant_name) || 'Instagram Gastro';
  const postUrl = normalizeText(offer.post_url);
  const description = normalizeText(offer.offer_description);
  const offerType = normalizeText(offer.offer_type);
  const location = normalizeText(offer.location);
  const validUntil = normalizeValidUntil(offer.valid_until);
  const postDateRaw = normalizeText(offer.post_date);
  const ownerUsername = normalizeText(offer.owner_username).replace(/^@/, '').toLowerCase();

  if (looksLikeGiveaway(`${description} ${offerType}`)) {
    return {
      reason: 'excluded-giveaway',
      deal: { title: description || offerType, brand: restaurant, url: postUrl },
    };
  }
  if (!hasConcreteOfferSignal(`${description} ${offerType}`)) {
    return {
      reason: 'missing-concrete-offer',
      deal: { title: description || offerType, brand: restaurant, url: postUrl },
    };
  }

  if (!postUrl || !isInstagramPostUrl(postUrl)) {
    return {
      reason: 'invalid-original-post-url',
      deal: {
        title: description || offerType,
        brand: restaurant,
        url: postUrl,
      },
    };
  }

  const type = inferType(offerType, description);
  const category = inferCategory(`${offerType} ${description}`);
  const title = `${restaurant}: ${description || offerType || 'Instagram-Angebot'}`.slice(0, 140);
  const expires = validUntil;

  return {deal:{
    id: dealId(restaurant, title, postUrl),
    brand: restaurant,
    title,
    description: [description, offerType, location].filter(Boolean).join(' | '),
    type,
    category,
    source: 'Firecrawl Instagram Gastro #5',
    url: postUrl,
    expires,
    expiresOriginal: validUntil,
    distance: location,
    hot: true,
    isNew: true,
    priority: type === 'gratis' ? 1 : type === 'bogo' ? 2 : 4,
    votes: 1,
    qualityScore: 80,
    ownerUsername,
    reportedPostDate: postDateRaw,
    discoveryTarget: normalizeText(offer.discovery_target),
    discoveryMethod: normalizeText(offer.discovery_method) || 'firecrawl-agent',
  }};
}
