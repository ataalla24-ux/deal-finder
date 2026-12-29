import { firecrawlOfferType, firecrawlQuantity } from './firecrawl-offer-type.js';
import { normalizeInstagramPostUrl } from './firecrawl-post-verifier.js';
import { createFirecrawlSearch } from './firecrawl-search-client.js';

const searchClients = new WeakMap();
const PAIR_SCOPE = '("1+1" OR "2 für 1" OR "zweite gratis" OR "zweiter gratis" OR BOGO)';
const FOOD_SEARCH_SCOPE = '(Essen OR Trinken OR Restaurant OR Kaffee OR Pizza OR Burger OR Kebab OR Kebap OR Döner OR Sushi OR Frühstück OR Matcha OR Getränke OR Eis)';

function search(client, query, params) {
  if (!searchClients.has(client)) searchClients.set(client, createFirecrawlSearch(client));
  return searchClients.get(client)(query, params);
}

// Reuses the same queue and one existing Key 1 slot. Results are index
// metadata only. No page extraction, AI pass or secondary search.
export async function searchViennaIndex(client,query) {
  if (!query || query.length>540 || /[\r\n]/.test(query)) throw Error('Invalid Vienna query');
  const result=await search(client,query,{sources:['web'],limit:12,
    location:'Vienna, Austria',timeout:30000,ignoreInvalidURLs:true});
  if (!Array.isArray(result?.web)) throw Error('No index response');
  return result.web.slice(0,12);
}

const OFFER_SIGNAL_PATTERN = /(?:\bgratis\b|\bkostenlos(?:e[nrsm]?)?\b|\bfree\b|\bumsonst\b|\b0\s*€|\b\d{1,2}\s*%|\brabatt\b|\baktion\b|\bangebot\b|\bdeal\b|\bcoupon\b|\bgutschein\b|\bhappy hour\b|\bstatt\s+(?:€\s*)?\d)/i;
const GIVEAWAY_PATTERN = /(?:\bgewinnspiel\b|\bgiveaway\b|\bverlos(?:ung|en)\b|\bgewinn(?:e|en|st|t)?\b|\bzu gewinnen\b|\blostopf\b|\btagge\b|\bmarkiere\b.*\bfreund|\bkommentiere\b.*\bgewinn)/i;
const SHIPPING_ONLY_PATTERN = /(?:\bgratis(?:er|e|es)? versand\b|\bkostenlos(?:er|e|es)? versand\b|\bfree shipping\b)/i;
const NON_OFFER_FREE_PATTERN = /(?:\bfeel free\b|\bfree[ -]?flow\b|\b(?:gluten|sugar|lactose|dairy|alcohol)[ -]?free\b)/gi;
const GENERIC_COLLECTION_TITLE_PATTERN = /(?:\balle termine\b|\bveranstaltungskalender\b|\bevents? (?:in|für) wien\b|\bangebote? im überblick\b|\bdeal[- ]?(?:liste|übersicht)\b|\bseite\s+\d+\b)/i;

function cleanText(value, maxLength = 1200) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function targetIdentity(targetUrl) {
  try {
    const parsed = new URL(targetUrl);
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts[0] === 'explore' && parts[1] === 'tags' && parts[2]) {
      return { kind: 'hashtag', value: decodeURIComponent(parts[2]).replace(/^#/, '') };
    }
    if (parts[0] && !['p', 'reel', 'reels', 'tv'].includes(parts[0].toLowerCase())) {
      return { kind: 'account', value: parts[0].replace(/^@/, '') };
    }
  } catch {
    // The caller still gets a useful generic search query.
  }
  return { kind: 'generic', value: 'Wien' };
}

export function isConcreteFirecrawlSearchResult(row = {}) {
  const title = cleanText(typeof row === 'string' ? '' : row?.title, 500);
  if (title && GENERIC_COLLECTION_TITLE_PATTERN.test(title)) return false;
  const signal = cleanText(
    typeof row === 'string' ? row : `${row?.title || ''} ${row?.description || ''}`,
    2600,
  ).replace(NON_OFFER_FREE_PATTERN, '');
  if (!OFFER_SIGNAL_PATTERN.test(signal) && !firecrawlQuantity(signal)) return false;
  if (GIVEAWAY_PATTERN.test(signal)) return false;
  if (SHIPPING_ONLY_PATTERN.test(signal)) {
    const withoutShipping = signal.replace(SHIPPING_ONLY_PATTERN, '');
    if (!OFFER_SIGNAL_PATTERN.test(withoutShipping) && !firecrawlQuantity(withoutShipping)) return false;
  }
  return true;
}

export function inferFirecrawlSearchDealType(row = {}) {
  return firecrawlOfferType(cleanText(
    typeof row === 'string' ? row : `${row?.title || ''} ${row?.description || ''}`,
    2600,
  ));
}

export function buildFreshInstagramDealSearchQuery(targetUrl, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const target = targetIdentity(targetUrl);
  const scope = target.kind === 'hashtag'
    ? `("#${target.value}" OR "${target.value}")`
    : `("@${target.value}" OR "${target.value}")`;
  const foodScope = options.consumablesFocus && target.kind === 'hashtag'
    ? ' (Wien OR Vienna) (Lebensmittel OR Kaffee OR Snacks OR Getränke OR Gratisprobe OR Drogerie OR Kosmetik OR Beauty OR Haushalt OR Waschmittel)'
    : options.foodFocus && target.kind !== 'account' ? ` (Wien OR Vienna) ${FOOD_SEARCH_SCOPE}` : '';
  const terms = options.gastroVariant === 'pair' ? PAIR_SCOPE
    : '(gratis OR kostenlos OR free OR "1+1" OR "2 für 1" OR rabatt OR aktion OR angebot OR coupon OR gutschein)';
  return `(site:instagram.com/p/ OR site:instagram.com/reel/) ${scope}${foodScope} ${terms} after:${since}`;
}

export function buildFreshWebDealSearchQuery(targetUrl, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (targetUrl === 'https://www.westfield.com/de/austria/donauzentrum/angebote') {
    return 'site:westfield.com inurl:offers (inurl:donauzentrum OR inurl:scs) ("Westfield Club" OR Rabatt OR Aktion OR gratis) after:'+since;
  }
  let hostname = '';
  try {
    hostname = new URL(targetUrl).hostname.replace(/^www\./, '');
  } catch {
    hostname = cleanText(targetUrl, 200);
  }
  // Generic discount pages often mention food in navigation only. Restrict
  // this one marketplace slot to food deal titles, retaining the date gate.
  if (options.focusFoodTitles && hostname === 'preisjaeger.at') {
    return `site:preisjaeger.at/deals/ (Wien OR Vienna) (intitle:Restaurant OR intitle:Pizza OR intitle:Kaffee OR intitle:Burger OR intitle:Döner OR intitle:Sushi OR intitle:Frühstück OR intitle:Menü OR intitle:Lebensmittel OR intitle:BILLA OR intitle:SPAR) (gratis OR Rabatt OR "1+1" OR Gutschein OR Aktion OR "2 für 1") after:${since}`;
  }
  const foodScope = options.foodFocus ? ` ${FOOD_SEARCH_SCOPE}` : '';
  const terms = options.gastroVariant === 'pair' ? PAIR_SCOPE
    : '(gratis OR kostenlos OR "1+1" OR "2 für 1" OR rabatt OR aktion OR angebot OR coupon OR gutschein)';
  return `site:${hostname} (Wien OR Vienna)${foodScope} ${terms} after:${since}`;
}

// Rotate a single existing web seat. IKEA also has a dedicated first-party reader.
export function gastroWebTarget(url, now) {
  return url==='https://www.ikea.com/at/de/offers/' && Math.floor(+now/86400000)%3===0
    ? 'https://www.westfield.com/de/austria/donauzentrum/angebote' : url;
}

function ownerUsernameFromTitle(title) {
  const value = cleanText(title, 500);
  const patterns = [
    /\(@([a-z0-9._]{2,40})\)/i,
    /^@([a-z0-9._]{2,40})(?:\s|$)/i,
    /^([a-z0-9._]{2,40})\s+(?:on|auf)\s+Instagram\b/i,
    /\b(?:post|reel)\s+(?:by|von)\s+@?([a-z0-9._]{2,40})\b/i,
  ];
  for (const pattern of patterns) {
    const username = cleanText(value.match(pattern)?.[1], 40).toLowerCase();
    if (username) return username;
  }
  return '';
}

// The exact same target/owner checks run when replaying a saved snippet.
// Persist the untouched response rows before any URL selection or truncation.
export function parseFirecrawlIndexRow(row, kind, targetUrl, options = {}) {
  let link, username;
  if (kind === 'instagram') {
    const target = targetIdentity(targetUrl);
    const url = normalizeInstagramPostUrl(row?.url || row?.metadata?.sourceURL || row?.metadata?.url);
    if (!url) return {reason:'missing-original-url'};
    const detectedOwner = ownerUsernameFromTitle(row?.title || row?.metadata?.title);
    if (options.requireOwner && (!detectedOwner || target.kind !== 'account')) return {reason:'missing-owner'};
    if (target.kind === 'account' && detectedOwner && detectedOwner !== target.value.toLowerCase()) return {reason:'wrong-owner'};
    link = url;
    username = detectedOwner || (target.kind === 'account' ? target.value.toLowerCase() : '');
  } else if (kind === 'web') {
    const targetHost = new URL(targetUrl).hostname.replace(/^www\./, '');
    const rawUrl = cleanText(row?.url || row?.metadata?.sourceURL || row?.metadata?.url, 1000);
    let url = '';
    try {
      const parsed = new URL(rawUrl);
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.port) return {reason:'invalid-original-source'};
      if (parsed.hostname.replace(/^www\./, '') !== targetHost) return {reason:'wrong-host'};
      for (const key of [...parsed.searchParams.keys()]) {
        if (/^(?:utm_|fbclid|gclid)/i.test(key)) parsed.searchParams.delete(key);
      }
      parsed.hash = '';
      url = parsed.toString();
    } catch {
      return {reason:'missing-original-url'};
    }
    link = url;
  } else throw Error('unknown-firecrawl-index-kind');
  return {candidate:{
    url:link, title:cleanText(row?.title || row?.metadata?.title,300),
    description:cleanText(row?.description || row?.metadata?.description || row?.markdown,1800),
    ...(kind === 'instagram' ? {ownerUsername:username} : {}),
    discoveryTarget:targetUrl, discoveryMethod:'firecrawl-search',
  }};
}

function indexResults(response, kind, query, targetUrl, options) {
  const rows = Array.isArray(response?.web) ? response.web : [];
  options.onIndexRows?.(rows,kind,targetUrl,Boolean(options.requireOwner));
  const byUrl = new Map();
  for (const row of rows) {
    const {candidate} = parseFirecrawlIndexRow(row,kind,targetUrl,options);
    if (!candidate) continue;
    const previous = byUrl.get(candidate.url);
    if (!previous || candidate.description.length > previous.description.length) {
      byUrl.set(candidate.url,{...candidate,searchQuery:query});
    }
  }
  return [...byUrl.values()];
}

export async function searchFreshInstagramPosts(client, targetUrl, options = {}) {
  if (!client?.search) throw new TypeError('Firecrawl client must support search()');
  const query = buildFreshInstagramDealSearchQuery(targetUrl, options);
  const response = await search(client, query, {
    sources: ['web'],
    limit: Math.max(1, Number(options.limit) || 10),
    tbs: 'qdr:w',
    location: options.location || 'Vienna, Austria',
    timeout: Math.max(1000, Number(options.timeoutMs) || 30000),
    ignoreInvalidURLs: true,
  });
  if (response?.success === false || response?.error) {
    throw new Error(cleanText(response.error) || 'Firecrawl Search fehlgeschlagen');
  }

  if (options.requireWebResults && !Array.isArray(response?.web)) {
    throw new Error('Firecrawl Search lieferte keine auswertbare Web-Ergebnisliste');
  }

  return indexResults(response,'instagram',query,targetUrl,options);
}

export async function searchFreshWebDeals(client, targetUrl, options = {}) {
  if (!client?.search) throw new TypeError('Firecrawl client must support search()');
  const query = buildFreshWebDealSearchQuery(targetUrl, options);
  const response = await search(client, query, {
    sources: ['web'],
    limit: Math.max(1, Number(options.limit) || 10),
    tbs: 'qdr:w',
    location: options.location || 'Vienna, Austria',
    timeout: Math.max(1000, Number(options.timeoutMs) || 30000),
    ignoreInvalidURLs: true,
  });
  if (response?.success === false || response?.error) {
    throw new Error(cleanText(response.error) || 'Firecrawl Search fehlgeschlagen');
  }

  if (options.requireWebResults && !Array.isArray(response?.web)) {
    throw new Error('Firecrawl Search returned no web result array');
  }
  return indexResults(response,'web',query,targetUrl,options);
}
