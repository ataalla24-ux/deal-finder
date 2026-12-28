import { load } from 'cheerio';
import { discoveryRejection, isVorteilsclubDeal } from './deal-discovery-policy.js';

// OSM relation 109166 is Vienna, verified through ISO3166-2=AT-9.
export const VIENNA_FOOD_QUERY = '[out:json][timeout:90];(nwr[amenity~"^(restaurant|cafe|fast_food|bar|pub|ice_cream|food_court)$"](area:3600109166);nwr[shop~"^(bakery|confectionery|deli)$"](area:3600109166););out tags;';
const excludedHosts = /(^|\.)(vorteilsclub\.wien\.at|instagram\.com|facebook\.com|thefork\.[a-z.]+|neotaste\.[a-z.]+|lieferando\.at|wolt\.com|google\.[a-z.]+|tripadvisor\.[a-z.]+)$/i;

export function merchantWebsite(value) {
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port || excludedHosts.test(url.hostname.replace(/\.$/, ''))) return '';
    if (!url.hostname.includes('.') || /[\[\]:]/.test(url.hostname) || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)) return '';
    url.protocol = 'https:';
    url.hash = '';
    return url.href;
  } catch { return ''; }
}

const coveragePrivatePath = /(?:^|[\/._\s-])(?:account|admin|auth|booking|callback|cart|checkout|login|logout|oauth2?|password|payment|private|register|reset|session|subscription|token|verify|warenkorb)(?=$|[\/._\s-])/i;
const coverageTrackingKey = /^(?:utm_[a-z_]+|fbclid|gclid|ref)$/i;

function coveragePublicUrl(value, query = '') {
  if (typeof value !== 'string' || value.length > 2000 || !/^https:\/\//i.test(value) || /[#\\\s\p{Cc}]/u.test(value)) return '';
  try {
    const url = new URL(value);
    const hostname = url.hostname;
    if (url.protocol !== 'https:' || url.username || url.password || url.port || hostname.endsWith('.')
      || !/^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/i.test(hostname) || /\.(?:home|internal|lan|local|localhost|onion)$/i.test(hostname)) return '';
    if (value.includes('?') && !(query === 'vienna-address-register' && url.origin === 'https://data.wien.gv.at' && url.pathname === '/daten/geo')
      && !(query === 'tracking' && url.search && [...url.searchParams.keys()].every(name => coverageTrackingKey.test(name)))) return '';
    const decoded = decodeURIComponent(url.pathname);
    if (decoded.length > 250 || /[%?#;=\\\p{Cc}\p{Cf}]/u.test(decoded) || coveragePrivatePath.test(decoded)) return '';
    url.search = '';
    return url.href;
  } catch { return ''; }
}

export function merchantCoverageWebsite(value, query = '') {
  const safe = coveragePublicUrl(value, query);
  if (!safe || /(^|\.)(?:tiktok\.com|linktr\.ee|foodora\.at|maps\.app\.goo\.gl)$/i.test(new URL(safe).hostname)) return '';
  return merchantWebsite(safe);
}

// Public information pages only. Do not follow activation, subscription or
// redemption links. A category is a crawl hint, never evidence of a benefit.
const benefitPaths = [
  ['lunch', /^(?:mittags?[-_ ]?(?:men[uü]e?s?|tisch|deals?|aktion(?:en)?|angebote?|karte|specials?)|mittagessen[-_ ]angebote?|(?:business[-_ ]?)?lunch(?:[-_ ]?(?:men[uü]e?s?|deals?|specials?|angebote?))?)$/i],
  ['happy-hour', /^happy[-_ ]?hours?(?:[-_ ](?:angebote?|deals?|specials?))?$/i],
  ['promotion', /^(?:aktion|(?:tages|wochen|monats|abhol|fr[uü]e?hst[uü]e?cks)[-_ ]?aktion(?:en)?|aktions(?:wochen?|angebote?|tage?)|rabatte)$/i],
  ['coupons', /^(?:coupons?|gutschein(?:aktion|e)|rabatt(?:codes?|aktionen?))$/i],
  ['newsletter', /^newsletter(?:-(?:bonus|vorteile|gutschein|abonnentinnen))?$/i],
  ['app', /^(?:app(?:-(?:deals|vorteile|coupons|angebote))?|aktion-app|unsere-app|bkapp|mymcdonalds)$/i],
  ['birthday', /^(?:geburtstag(?:s-?(?:angebote?|geschenk|aktion|bonus|gutschein))?|birthday(?:-?(?:special|gift|bonus))?)$/i],
  ['loyalty', /^(?:treue(?:punkte|pass|karte|programm|bonus)|kunden(?:karte|club)|stempel(?:pass|karte)|bonus(?:programm|club|punkte|karte)|(?:faq-)?rewards|loyalty|verw[oö]e?hnpass)$/i],
  ['opening', /^(?:neuer[oö]e?ffnung|er[oö]e?ffnungs(?:angebote?|aktion)|grand-?opening|opening-special)$/i],
];

export function merchantBenefitKind(value) {
  const safe = merchantCoverageWebsite(value, 'tracking');
  if (!safe) return '';
  const path = decodeURIComponent(new URL(safe).pathname);
  const leaf = /^\/(?:(?:de|de-at|at|en)\/)?(?:(?:news|neuigkeiten|vorteile|aktionen|angebote|speisekarte|service|aktuelles|restaurant|essen|men[uü]e?|specials|wien|vienna)\/)?([^/]+?)(?:\.html?|\.php)?\/?$/i.exec(path)?.[1];
  return leaf ? benefitPaths.find(([, pattern]) => pattern.test(leaf))?.[0] || '' : '';
}

const offerPath = /(?:^|[\/\s_.-])(?:aktion(?:en)?|aktionsbon|(?:tages|wochen|mittags)?angebote?|specials?|offers?|rabatt|deals?)(?=$|[\/\s_.-])|happy[-_\s]?hour|coupon|mittagsaktion|studentenangebot|geburtstagsangebot/i;
export const excludedMerchantPath = /(?:^|[\/_.-])(?:jobs?|jobangebote|karriere|careers?|stellen(?:angebote)?|bewerbung|catering|business|b2b|corporate|franchise|presse?|login|account|warenkorb|checkout|veranstaltungen?|reservierung|accessoires|running[-_]club|tee-gastronomie|ch|barcelona|praguex?|teams|kultur|bier)(?=$|[\/_.-])/i;

// Use the same admission before filling the ten link slots and when reading
// persisted links. Reject arbitrary query strings and credentials before the
// scheduler can contact a host. Fragments identify sections of one page.
export function canonicalOfferUrl(value, website) {
  try {
    const safe = merchantCoverageWebsite(new URL(value).href.split('#')[0], 'tracking');
    if (!safe || new URL(safe).origin !== new URL(website).origin) return '';
    const path = decodeURIComponent(new URL(safe).pathname);
    if (/\.(?!html?$|php$|aspx?$)[a-z0-9]{2,6}\/?$/i.test(path)
      || /(?:^|[\/_. -])(?:subscribe|unsubscribe|anmelden|abmelden|abbestellen|konto|aktivieren|einl[oö]e?sen|redeem|download|wp-admin|wp-json)(?=$|[\/_. -])/i.test(path)) return '';
    const kind = merchantBenefitKind(safe);
    // "Business Lunch" is a meal, but a parent B2B segment stays excluded.
    const check = kind === 'lunch' ? path.replace(/\/business[-_ ]lunch/i, '/lunch') : path;
    if (excludedMerchantPath.test(check)) return '';
    return kind || offerPath.test(path) ? safe : '';
  } catch { return ''; }
}

export function instagramHandle(value) {
  let text = String(value || '').trim();
  if (/instagram\.com/i.test(text)) {
    try {
      if (!/^(?:https?:\/\/)?(?:www\.)?instagram\.com\/[a-z0-9._]{1,30}\/?(?:[?#].*)?$/i.test(text)) return '';
      const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
      if (!['instagram.com', 'www.instagram.com'].includes(url.hostname) || url.username || url.password || url.port
        || !/^\/[a-z0-9._]{1,30}\/?$/i.test(url.pathname) || /[\\\s\p{Cc}]/u.test(text)) return '';
      text = url.pathname.split('/')[1];
    } catch { return ''; }
  }
  text = text.replace(/^@/, '').toLowerCase();
  if (isVorteilsclubDeal({ username: text })) return '';
  return /^(?!\.)(?!.*\.\.)(?!.*\.$)[a-z0-9._]{1,30}$/.test(text) && !/^(thefork|neotaste)([._]|$)/.test(text)
    && !['p', 'reel', 'reels', 'stories', 'explore', 'accounts', 'instagram', 'direct', 'tv', 'about',
      'developer', 'developers', 'legal', 'help', 'privacy', 'share', 'challenge', 'oauth', 'ads'].includes(text) ? text : '';
}

const facebookNonPages = new Set(['about', 'ads', 'business', 'events', 'gaming', 'groups', 'help', 'hashtag',
  'home', 'l', 'login', 'marketplace', 'messages', 'pages', 'people', 'photo', 'privacy', 'profile.php', 'reel',
  'reels', 'search', 'settings', 'share', 'share.php', 'sharer', 'sharer.php', 'stories', 'videos', 'watch']);

export function merchantSocialProfile(value, platform) {
  const raw = String(value || '').trim();
  if (!raw || !['facebook', 'tiktok'].includes(platform)) return '';
  const socialHost = `${platform}.com`;
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password) return '';
    if (![socialHost, `www.${socialHost}`, ...(platform === 'facebook' ? ['m.facebook.com'] : [])].includes(url.hostname)
      || isVorteilsclubDeal({ url: url.href })) return '';
    const segments = url.pathname.split('/').filter(Boolean);
    if (platform === 'facebook') {
      const handle = segments[0]?.toLowerCase();
      if (segments.length === 1 && /^[a-z0-9][a-z0-9.]{2,79}$/.test(handle) && !facebookNonPages.has(handle)) {
        return `https://www.facebook.com/${handle}/`;
      }
    } else if (segments.length === 1 && /^@[a-z0-9._]{2,24}$/i.test(segments[0])) {
      return `https://www.tiktok.com/${segments[0].toLowerCase()}`;
    }
  } catch {}
  return '';
}

export function merchantCoverageProfile(value, platform, query = '') {
  if (platform === 'instagram' && !instagramHandle(value)) return '';
  const url = coveragePublicUrl(value, query);
  if (!url) return '';
  if (platform !== 'instagram') return merchantSocialProfile(url, platform);
  const handle = instagramHandle(url);
  return handle ? `https://www.instagram.com/${handle}/` : '';
}

// Directory tags are search hints. Never use a contact address, credentials,
// a reservation form or an ordering service as the operator's public site.
function directoryWebsite(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw || /[;#@\\\s\p{Cc}]|%40/iu.test(raw)) return '';
  const site = merchantCoverageWebsite(merchantWebsite(raw), 'tracking');
  if (!site || /(^|\.)(?:westfield\.com|ubereats\.com|foodora\.com|opentable\.[a-z.]+|bit\.ly)$/i.test(new URL(site).hostname)) return '';
  return site;
}

function directoryInstagram(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw || /[;#\\\s\p{Cc}]/u.test(raw)) return '';
  if (/^@?[a-z0-9._]{1,30}$/i.test(raw)) return instagramHandle(raw);
  const url = raw.replace(/^http:\/\//i, 'https://').replace(/^((?:www\.)?instagram\.com\/)/i, 'https://$1');
  return instagramHandle(merchantCoverageProfile(url, 'instagram', 'tracking'));
}

const nameKey = value => String(value || '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
function directoryContact(t) {
  const result = { website: '', instagram: '' };
  for (const role of ['brand', 'operator']) {
    const name = typeof t[role] === 'string' && t[role].length <= 120 ? t[role].trim() : '';
    if (name && !/[@<>\p{Cc}]/u.test(name)) result[role] = name;
    const site = directoryWebsite(t[role + ':website']);
    const profile = directoryInstagram(t[role + ':instagram']);
    if (site) result[role + 'Website'] = site;
    if (profile) result[role + 'Instagram'] = profile;
  }
  if (typeof t['brand:wikidata'] === 'string' && /^Q[1-9]\d{0,14}$/.test(t['brand:wikidata'])) result.brandWikidata = t['brand:wikidata'];
  const day = t.opening_date;
  if (typeof day === 'string' && /^20\d\d-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day))
    && new Date(day).toISOString().slice(0, 10) === day) result.openingDate = day;
  const sameName = ['brand', 'operator'].filter(role => result[role] && nameKey(result[role]) === nameKey(t.name));
  const sites = ['contact:website', 'website', 'contact:url', 'url', ...sameName.map(role => role + ':website')];
  for (const field of sites) {
    const url = directoryWebsite(t[field]);
    if (url) { result.website = url; result.websiteTag = field; break; }
  }
  // Keep the branch's own tag before any same-name brand fallback.
  for (const fields of [['contact:instagram', 'instagram', 'contact:website', 'website', 'contact:url', 'url'],
    sameName.map(role => role + ':instagram')]) {
    const profiles = new Map();
    for (const field of fields) {
      if (!field.endsWith('instagram') && !/^(?:https?:\/\/)?(?:www\.)?instagram\.com\//i.test(t[field])) continue;
      const handle = directoryInstagram(t[field]);
      if (handle && !profiles.has(handle)) profiles.set(handle, field);
    }
    if (profiles.size > 1) { result.instagramConflict = true; break; }
    if (profiles.size) { [result.instagram, result.instagramTag] = profiles.entries().next().value; break; }
  }
  return result;
}

export function buildMerchantDirectory(payload, now = new Date()) {
  if (payload.remark || !Array.isArray(payload.elements) || !payload.elements.length) throw new Error('Incomplete or empty Overpass response; preserve previous directory');
  const records = new Map();
  for (const element of payload.elements) {
    const t = element.tags || {};
    if (typeof t.name !== 'string' || !t.name.trim() || t.disused === 'yes' || t.abandoned === 'yes' || t.closed === 'yes') continue;
    if (!['node','way','relation'].includes(element.type) || !/^[1-9]\d{0,15}$/.test(element.id)) continue;
    if (!/^(restaurant|cafe|fast_food|bar|pub|ice_cream|food_court)$/.test(t.amenity || '') && !/^(bakery|confectionery|deli)$/.test(t.shop || '')) continue;
    const id = `${element.type}/${element.id}`;
    records.set(id, {
      id, name: t.name, kind: t.amenity || t.shop, cuisine: t.cuisine || '',
      address: [t['addr:street'], t['addr:housenumber'], t['addr:postcode'], t['addr:city']].filter(Boolean).join(' '),
      postcode: t['addr:postcode'] || '',
      ...directoryContact(t),
      ...Object.fromEntries(['facebook', 'tiktok'].flatMap(platform => {
        const profile = merchantCoverageProfile(t[`contact:${platform}`] || t[platform], platform, 'tracking');
        return profile ? [[platform, profile]] : [];
      })),
      sourceUrl: `https://www.openstreetmap.org/${id}`,
      observedAt: now.toISOString(),
    });
  }
  if (!records.size) throw new Error('No usable merchants; preserve previous directory');
  return { generatedAt: now.toISOString(), attribution: '© OpenStreetMap contributors, ODbL 1.0', licenseUrl: 'https://www.openstreetmap.org/copyright', merchants: [...records.values()].sort((a,b) => a.id.localeCompare(b.id)) };
}

const siteHost = url => new URL(url).hostname.replace(/^www\./, '');
const siteKey = url => siteHost(url) + new URL(url).pathname.replace(/\/$/, '');
const ignoredSocialContext = 'template,noscript,article,blockquote,iframe,[hidden],[inert],[aria-hidden=true i],'
  + '.instagram-media,.instagram-feed,.instafeed,.sbi_item,.sbi_photo,.embedded-post,[data-instgrm-permalink],'
  + '[class*="testimonial" i],[class*="comment" i],[class*="sponsor" i],[class*="partner" i],'
  + '[class*="embed" i],[class*="agency" i],[class*="credit" i],.hidden,.d-none';

function linkedInstagramProfiles($, pageUrl, profiles) {
  const page = merchantCoverageWebsite(pageUrl);
  if (!page) return;
  const add = value => {
    const url = merchantCoverageProfile(value, 'instagram', 'tracking');
    if (url && profiles.size < 10) profiles.add(url);
  };
  $('head link[rel~="me"][href]').slice(0, 10).each((_, el) => add($(el).attr('href')));
  // Only an explicitly typed entity with its own URL matching this page may
  // supply sameAs. No reviews, nested third parties or external JSON-LD calls.
  $('script[type="application/ld+json"]').slice(0, 8).each((_, el) => {
    if ($(el).closest(ignoredSocialContext).length) return;
    const body = $(el).text();
    if (body.length > 65536) return;
    try {
      const doc = JSON.parse(body);
      const nodes = Array.isArray(doc) ? doc : Array.isArray(doc?.['@graph']) ? doc['@graph'] : [doc];
      for (const entity of nodes.slice(0, 25)) {
        if (!/^(?:LocalBusiness|Organization|FoodEstablishment|Restaurant|CafeOrCoffeeShop|Bakery|IceCreamShop|BarOrPub|FastFoodRestaurant)$/.test(entity?.['@type'])) continue;
        const own = merchantCoverageWebsite(entity?.url);
        if (!own || siteKey(own) !== siteKey(page)) continue;
        const links = Array.isArray(entity.sameAs) ? entity.sameAs : [entity.sameAs];
        for (const value of links.slice(0, 20)) add(value);
      }
    } catch { /* Invalid metadata cannot supply an account. */ }
  });
}

// A safe URL alone never proves that an offer exists. Neutral paths also
// require a direct benefit or a clearly labelled promotion index on the observed parent.
const infoPath = /^\/(?:(?:de|de-at|at|en)\/)?(?:news|neuigkeiten|neues|aktuell(?:es)?|blog|events?|beitr[aä]ge?|posts?|artikel|articles?|stories|seiten?|pages?|details?|produkte?|products?|highlights?|entdecken|vorteile|tipps|termine|er(?:oe|ö)ffnung)(?:\/|\.|$)/i;
const activePath = /(?:^|[\/._-])(?:wp-admin|wp-json|wp-login|reserv\w*|order\w*|bestell\w*|buch\w*|book\w*|shop|tickets?|buy|kauf\w*|anmeld\w*|abmeld\w*|abbestellen|konto|einl[oö]e?s\w*|redeem|download\w*|subscribe|unsubscribe|aktivier\w*|activate|redirect|track(?:ing)?|sign[-_]?(?:in|out|up)|sso|register|registrier\w*|api|pay|basket|add|delete|remove|cancel|confirm|accept|claim|join|submit|send|apply|mitglied-werden|feed|preview|embed)(?=$|[\/._-])/i;
const unsafeHref = /(?:^|\/)(?:\.|%2e){1,2}(?=\/|[?#]|$)|[\\\s\p{Cc}\p{Cf}]|^(?:https?:)?\/\/[^/]*@/iu;

// Keep index recognition narrower than ordinary offer discovery. A neutral
// slug needs a matching label, never a guessed URL or an arbitrary detail.
function topicLabel(value) {
  return value.toLowerCase().replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue').replace(/ß/g,'ss')
    .replace(/&/g, ' und ').replace(/[^a-z0-9]+/g,' ').trim();
}
const topics = [
  ['updates', /^(?:news(?: und events| events)?|neues|neuigkeiten|aktuell(?:es)?|current|latest(?: news)?|updates?|was gibt es neues|highlights?)$/],
  ['blog', /^(?:blogs?|magazin|journal|stories|beitraege|food ?blog)$/],
  ['events', /^(?:events?|event ?kalender|termine|kalender|events(?: und news| news)?|whats on|what s on)$/],
  ['menu', /^(?:speise ?karten?|karte|menue?s?|food ?menu|speisen)$/],
  // Verified navigation labels are crawl hints only. These aliases still
  // require a matching public section or an explicit promotion label.
  ['weekly', /^(?:(?:menue?|karte|angebote?) (?:der woche|des tages)|(?:mittags?|wochen|tages) ?(?:hits?|tipps?|specials?)|woechentlich wechselndes menue?|lunch (?:of the day|weekly))$/],
  ['promo', /^(?:(?:angebote|aktionen|news|neuigkeiten|specials|rabatte|vorteile|coupons) (?:und )?(?:aktionen|angebote|rabatte|specials|coupons|deals)|(?:abhol|selbstabholer|eroeffnungs|mittags?|spar|saison|studenten|schueler) ?(?:rabatte?|specials?|vorteile|deals?|aktionen|angebote)|(?:spar|vorteils|aktions) ?menue?s?|(?:food|lunch|meal|take away|takeaway) (?:offers?|deals?|specials?|promotions?))$/],
  ['weekly', /^(?:(?:tages|wochen|saison|monats|mittags?|abend|fruehstuecks) ?(?:plan|karte|menue?s?|teller|gericht[e]?)|(?:weekly|daily|seasonal) menu|wochenvorschau|mittagstisch)$/],
  ['season', /^(?:saison(?:al(?:es)?)?|seasonal|saison ?highlights?|saisonale ?spezialitaeten)$/],
  ['local', /^(?:lokal|lokales|regional|regionales|wien|vienna)$/],
  ['promo', /^(?:(?:lokale|regionale|wiener|saisonale|aktuelle|neue|exklusive|woechentliche|taegliche|local|seasonal|daily|weekly|current) )?(?:(?:eroeffnungs|neueroeffnungs|rabatt|fruehstuecks|tages|wochen|monats|saison|mittags?|sommer|winter|weihnachts|bonus|gutschein|abhol|spar|lokal|treue|studenten|geburtstags) ?)?(?:aktion(?:en)?|angebote?|deals?|rabatte?|specials?|offers?|promos?|promotions?|vorteile|verguenstigungen|coupons?|boni|gutscheine|discounts?|neueroeffnung(?:en)?)$/],
];
function topic(text) {
  return topics.find(([, pattern]) => pattern.test(text))?.[0];
}
function indexTopic(path) {
  const parts = path.replace(/^\/(?:(?:de|de-at|at|en)\/)?/i, '').replace(/(?:\.html?|\.php|\.aspx?)?\/?$/i, '').split('/');
  if (parts.length > 3 || !parts.slice(0, -1).every(p => /^(?:wien|vienna|lokal|restaurant|essen|food|service|entdecken)$/.test(p)
    || topic(topicLabel(p)))) return;
  return topic(topicLabel(parts.at(-1)));
}
function excludedTopic(text) {
  // Use the ordinary product policy so alcohol-free products and ginger
  // shots keep their existing exceptions. Separators include URL slug syntax.
  const normalized = text.replace(/[\/_\-–—]+/g, ' ').replace(/\s+/g,' ').trim()
    .replace(/\b(?:weizen|helles|weiss|weiß|fass|flaschen|craft|lager|maerzen|märzen|stark)bier(?:e|en)?\b/gi, 'bier')
    .replace(/\b(?:weinspritzer|gespritzte[rns]?)\b/gi, 'spritzer');
  return /happy[\s.]*hours?/i.test(normalized)
    || /\b(?:alkohol(?:isch\w*)?|alcohol(?:ic)?|(?:bier|wein|cocktail|sekt|prosecco|spritzer)(?:feste?|karten?|abende?|proben?|aktion(?:en)?|angebote?|verkostung(?:en)?))\b/i.test(
      normalized.replace(/\b(?:ohne alkohol|alkohol frei\w*|non ?alcoholic|alcohol free)\b/gi,''))
    || discoveryRejection(normalized) === 'alcohol-offer';
}
export function excludedYieldTarget(url) {
  try { return excludedTopic(decodeURIComponent(new URL(url, 'https://example.invalid/').pathname)); }
  catch { return true; }
}

export function safeAttributedOfferUrl(value, website) {
  if (typeof value !== 'string' || value.length > 2000 || unsafeHref.test(value)) return '';
  const source = merchantCoverageWebsite(website, 'tracking');
  const safe = merchantCoverageWebsite(value.split('#')[0], 'tracking');
  if (!source || !safe || safe.replace(/\/$/, '') === source.replace(/\/$/, '')) return '';
  const { origin, hostname, pathname } = new URL(safe);
  if (origin !== new URL(source).origin || /^(?:www\.)?(?:login|account|admin|shop|auth|private|api|checkout|tracking|orders?|payments?|sso)\./i.test(hostname)
    || pathname.replace(/%c3%[89ab][0-9a-f]/ig, '').includes('%')) return '';
  const path = decodeURIComponent(pathname);
  if (!/^\/(?:[\p{L}\d_-]+\/)*[\p{L}\d_-]+(?:\.html?|\.php|\.aspx?)?\/?$/iu.test(path)
    || activePath.test(path) || excludedTopic(path)) return '';
  const ordinary = canonicalOfferUrl(safe, source);
  if (ordinary || excludedMerchantPath.test(path)) return ordinary;
  return infoPath.test(path) || indexTopic(path) || indexTopic(path.replace(/\/[^/]+\/?$/, '')) ? safe : '';
}

const hiddenHint = 'script,style,noscript,template,iframe,form,blockquote,del,s,[hidden],[inert],[aria-hidden=true i],'
  + '.hidden,.d-none,.expired,.inactive,.sold-out,[data-status="expired" i],[data-status="inactive" i],[data-status="sold-out" i],'
  + '[class*="comment" i],[class*="testimonial" i],[class*="sponsor" i],[class*="embed" i]';
const invisibleHint = el => /(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:\.0+)?\s*(?:!important\s*)?(?:;|$))/i.test(el.attribs?.style || '');
const hintCard = 'article,li,.card,.teaser,.promotion,.promo,.offer,.banner,[class*="-card"],[class*="-teaser"]';
const hintHeading = 'h1,h2,h3,h4,h5,h6,[role="heading"]';

// Only a single, closely associated link may inherit a card's heading or
// terms. Do not copy content from a neighbouring item, nav or long article.
function hintText(node, ignored, href) {
  // A thumbnail and a "details" button often share one exact destination.
  // Never borrow a label from a different URL, or from an interactive link.
  const limit = href ? 2 : 1;
  let count = 0, links = 0, text = '';
  function visit(el) {
    if (++count > 64 || links > limit || text.length > 440) return;
    if (el.type === 'text') { text += ' ' + el.data; return; }
    if (el.type !== 'tag' || ignored.has(el)) return;
    if (el.name === 'a' && el.attribs.href) {
      const a = el.attribs;
      if (href && (a.href !== href || /(?:^|\s)(?:nofollow|ugc|sponsored)(?:$|\s)/i.test(a.rel || '')
        || ['onclick','download','ping'].some(k => Object.hasOwn(a,k)))) { links = limit + 1; return; }
      links++;
    }
    for (const child of el.children) {
      visit(child);
      if (count > 64 || links > limit || text.length > 440) break;
    }
  }
  visit(node);
  return count <= 64 && links >= 1 && links <= limit && text.length <= 440 ? text.replace(/\s+/g, ' ').trim() : '';
}

const withdrawnHint = /\b(?:abgelaufen|ausverkauft|beendet|vorbei|nicht mehr|archiv|gewinnspiel|gewinnen|expired|sold out|kein\w*\s+(?:rabatt|angebot|aktion|gratis|geschenk))\b/i;
const concreteHint = /\b(?:1\s*\+\s*1|2\s*(?:f[uü]e?r|for|x)\s*1|bogo)\b|(?:[-–−]\s*(?:[1-9]\d?|100)\s*%|\b(?:[1-9]\d?|100)\s*(?:%|€|euro)\s*(?:rabatt|g[uü]nstiger|sparen|preisnachlass|discount|off)\b)|\b\d{1,3}(?:[.,]\d{1,2})?\s*€\s*statt\s*\d/i;
const foodDiscountHint = /\b(?:zum halben (?:preis|tarif)|halber preis|half price|(?:zwei|2) (?:zum|f[uü]e?r den) preis von (?:ein(?:em|er|es)?|1)|(?:nur heute|heute nur|nur am \d{1,2}\.\s*\d{1,2}\.(?:\s*20\d\d)?)[: ,]+(?:[1-9]\d?|100)\s*%\s+auf)\b/i;
const freeHint = /\b(?:gratis|geschenkt|kostenlos(?:e[snrm]?)?|free)\b/i;
const freeExclusion = /\b(?:wlan|wifi|wi-fi|lieferung|versand|delivery|download|park(?:platz|en))\b/i;
const freeProduct = /krapfen|palatschinke|waffel|strudel|semmel|weckerl|falafel|bagel|donut|hotdog|hot dog|bubble tea|milk tea|smoothie|limonade|doener|kaffee|coffee|cappuccino|espresso|melange|matcha|\btee\b|drink|getränk|mocktail|cocktail|\bbier\b|burger|pizza|pasta|pommes|kebab|kebap|döner|schnitzel|frühstück|breakfast|brunch|jause|brot|gebäck|semmel|croissant|kuchen|dessert|\beis\b|menü|menu|gericht|sandwich|sushi|ramen|snack|kostprobe|verkostung|bowl|lunch/i;
const promoPath = /(?:^|[\/._-])(?:aktion(?:en)?|angebote?|deals?|specials?|offers?|rabatte?)(?:$|[\/._-])/i;
export function safePromotionIndex(value, website) {
  const safe = safeAttributedOfferUrl(value, website);
  return Boolean(safe && indexTopic(decodeURIComponent(new URL(safe).pathname)));
}
function indexMatches(url, direct) {
  const destination = indexTopic(decodeURIComponent(new URL(url).pathname));
  if (!destination) return false;
  return direct.some(text => {
    const label = topicLabel(text).replace(/^(?:alle |unsere? |die |der |zum |zu den |our |all ){1,2}/, '')
      .replace(/^(?:aktuelle |aktuelle[srn] |neue |latest )(?=\w)/, '');
    const subject = topic(label);
    // Plain menu links retain the dedicated recovery route and identity check.
    return subject === 'promo' || (subject === 'weekly' && destination === 'menu')
      || (subject === destination && destination !== 'menu' && destination !== 'local');
  });
}
function linkLabels(link, ignored) {
  const direct = [hintText(link[0], ignored), link.attr('aria-label'), link.attr('title')].filter(s => s && s.length <= 440);
  // A single visible linked banner may nominate a public information page.
  // Its alt text is never persisted as a price, date or merchant proof.
  const images = link.find('img');
  if (images.length === 1 && images.attr('src')?.trim() && images.attr('alt')?.trim()
    && images.attr('alt').length <= 180 && !images.parents().addBack().toArray().some(el => ignored.has(el))) {
    direct.push(images.attr('alt'));
  }
  const card = link.closest(hintCard);
  const parent = link.parent();
  const context = card.length ? card : parent.is('div,section') && parent[0].children.length <= 64 && parent.children(hintHeading).length === 1 ? parent : null;
  const nearby = context ? hintText(context[0], ignored, link.attr('href')) : '';
  return { direct, hints: [...direct, nearby] };
}
function rankedOffer(url, pageUrl, { direct, hints }) {
  if (hints.some(text => withdrawnHint.test(text) || isVorteilsclubDeal(text))) return;
  const benefit = hints.findIndex(text => concreteHint.test(text)
    || (foodDiscountHint.test(text) && freeProduct.test(text) && !freeExclusion.test(text))
    || (freeHint.test(text.replace(/\b(?:alcohol|alkohol|gluten|sugar|zucker|lactose|dairy|caffeine)[- ]?free\b/gi,''))
      && !freeExclusion.test(text) && freeProduct.test(text)));
  if (benefit >= 0) return { url, score: benefit < direct.length ? 100 : 90, kind: 'benefit' };
  if (!canonicalOfferUrl(url, pageUrl)) {
    if (indexMatches(url, direct)) return { url, score: 60, kind: 'overview' };
    return;
  }
  const kind = merchantBenefitKind(url);
  if (kind === 'newsletter' || /\/gutscheine\/?$/i.test(new URL(url).pathname)) return { url, score: 15, kind: 'low' };
  if (['promotion', 'opening'].includes(kind) || promoPath.test(new URL(url).pathname)
    || direct.some(text => /\b(?:aktion(?:en)?|angebote?|rabatte?|deals?)\b/i.test(text))) return { url, score: 75, kind: 'promotion' };
  return { url, score: 45, kind: 'other' };
}

export function extractMerchantLinks(html, pageUrl, menuLink, options = {}) {
  const $ = load(html);
  // parse5 places template children in a detached fragment, outside closest().
  $('template').remove();
  const handles = new Set();
  const offers = new Set();
  const ranked = options.enhanced === true ? new Map() : null;
  const ignored = ranked && new WeakSet($(hiddenHint).toArray());
  if (ignored) $('[style]').each((_, el) => { if (invisibleHint(el)) ignored.add(el); });
  const nofollow = ranked && (options.noFollow===true || $('meta[name="robots" i][content]').toArray()
    .some(el => /(?:^|[,\s])(?:none|nofollow)(?=$|[,\s])/i.test(el.attribs.content)));
  const base = ranked && $('base[href]').first().attr('href');
  const social = { instagram: new Set(), facebook: new Set(), tiktok: new Set() };
  linkedInstagramProfiles($, pageUrl, social.instagram);
  $('a[href]').each((i, element) => {
    try {
      const link = $(element);
      const url = new URL(link.attr('href'), pageUrl);
      const handle = ['www.instagram.com', 'instagram.com'].includes(url.hostname) ? instagramHandle(url.href) : '';
      if (handle) handles.add(handle);
      const isProfileLink = platform => /(?:^|\s)me(?:\s|$)/i.test(link.attr('rel') || '')
        || link.closest('header, footer, [role="banner"], [role="contentinfo"]').length
        || (link.attr('aria-label') || link.text()).trim().toLowerCase() === platform;
      if (handle && social.instagram.size < 10 && isProfileLink('instagram')
        && !link.closest(ignoredSocialContext).length
        && !/site by|webdesign|design by|agentur|fotograf|powered by/i.test(link.text())
        && !/(?:^|\/)(?:\.|%2e){1,2}\//i.test(link.attr('href'))
        && !link.parents().addBack().filter('[style]').toArray().some(el =>
          /display\s*:\s*none|visibility\s*:\s*hidden/i.test($(el).attr('style')))) {
        const profile = merchantCoverageProfile(url.href, 'instagram', 'tracking');
        if (profile) social.instagram.add(profile);
      }
      for (const [platform, links] of Object.entries(social)) {
        if (platform === 'instagram') continue;
        if (!url.hostname.endsWith(`.${platform}.com`) && url.hostname !== `${platform}.com`) continue;
        const profile = merchantCoverageProfile(url.href, platform, 'tracking');
        if (profile && links.size < 10 && isProfileLink(platform)) links.add(profile);
      }
      if (nofollow) return;
      const target = base ? new URL(link.attr('href'), new URL(base, pageUrl)) : url;
      if (target.origin !== new URL(pageUrl).origin) return;
      if (link.is('[download],[rel~="nofollow" i]') || link.closest('[hidden],[inert],template').length) return;
      if (ignored && (unsafeHref.test(link.attr('href')) || link.is('[onclick],[ping],[rel~="sponsored" i],[rel~="ugc" i]')
        || link.parents().addBack().toArray().some(el => ignored.has(el)))) return;
      const attributed = ranked && safeAttributedOfferUrl(target.href, pageUrl);
      const labels = ranked && (attributed || menuLink) && linkLabels(link, ignored);
      if (labels && ((!attributed && excludedYieldTarget(target.href)) || labels.hints.some(text => text && excludedTopic(text)))) return;
      if (menuLink && !link.closest('article,blockquote,[aria-hidden="true"]').length
        && !link.parents().addBack().filter('[style]').toArray().some(el =>
          /display\s*:\s*none|visibility\s*:\s*hidden/i.test($(el).attr('style')))
        && !/(?:^|\/)(?:\.|%2e){1,2}\//i.test(link.attr('href'))) menuLink(target.href);
      if (ranked) {
        const hint = attributed && rankedOffer(attributed, pageUrl, labels);
        if (hint) {
          const key = hint.url.replace(/\/$/, '');
          if (!ranked.has(key) || ranked.get(key).score < hint.score) ranked.set(key, hint);
        }
        return;
      }
      if (offers.size >= 10) return;
      const offer = canonicalOfferUrl(url.href, pageUrl);
      if (offer && offer.replace(/\/$/, '') !== pageUrl.replace(/\/$/, '')
        && !offers.has(offer.endsWith('/') ? offer.slice(0, -1) : offer + '/')) offers.add(offer);
    } catch {}
  });
  const socialLinks = Object.fromEntries(Object.entries(social).filter(([, urls]) => urls.size).map(([platform, urls]) => [platform, [...urls].sort()]));
  const offerHints = ranked && [...ranked.values()].sort((a, b) => b.score - a.score).slice(0, 10);
  return { handles: [...handles], offerUrls: offerHints ? offerHints.map(hint => hint.url) : [...offers].slice(0, 10),
    ...(offerHints ? { offerHints } : {}), ...(Object.keys(socialLinks).length ? { socialLinks } : {}) };
}

const PROFILE_MAX_AGE = 45 * 86400000;
const PROFILE_LINK = 'directory-and-website-link';
function freshObservation(value, now) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return false;
  const time = Date.parse(value);
  return time >= +now - PROFILE_MAX_AGE && time <= +now
    && new Date(time).toISOString() === value.replace(/(\d\d:\d\d:\d\d)Z$/, '$1.000Z');
}

function ownProfile(site, website, now) {
  const proof = site?.coverageLinkEvidence;
  const profiles = proof?.socialLinks?.instagram;
  if (site?.status !== 'ok' || proof?.basis !== 'same-merchant-host-response'
    || !Array.isArray(profiles) || profiles.length !== 1
    || ![proof.observedAt, site.lastSuccessfulAt, site.checkedAt].every(value => freshObservation(value, now))
    || Date.parse(proof.observedAt) > Date.parse(site.lastSuccessfulAt)
    || Date.parse(site.lastSuccessfulAt) > Date.parse(site.checkedAt)) return;
  const page = merchantCoverageWebsite(proof.pageUrl);
  if (!page || siteKey(page) !== siteKey(website)) return;
  const username = instagramHandle(merchantCoverageProfile(profiles[0], 'instagram'));
  if (username) return { username, observedAt: proof.observedAt, pageUrl: page };
}

export function sameResearchProof(merchant, receipt) {
  return Boolean(merchant?.researchSource && merchant.researchReference && merchant.researchLabel
    && receipt?.researchWebsite === merchant.website && receipt.researchLabel === merchant.researchLabel
    && receipt.researchReference === merchant.researchReference);
}

// Keep mentions in the coverage registry. Only explicit directory tags and
// fresh, unambiguous first-party links can nominate a merchant for Graph.
export function merchantProfileEvidence(directory, websiteState = {}, now = new Date(), allowed = () => true) {
  const result = new Map(), owners = new Map(), rows = [];
  for (const merchant of directory.merchants || []) {
    if (!freshObservation(merchant.observedAt, now) || !nameKey(merchant.name)
      || !/^https:\/\/www\.openstreetmap\.org\/(?:node|way|relation)\/[1-9]\d*$/.test(merchant.sourceUrl)) continue;
    const website = merchantCoverageWebsite(merchant.website, 'tracking');
    if (website) {
      const host = siteHost(website);
      if (!owners.has(host)) owners.set(host, new Set());
      owners.get(host).add(nameKey(merchant.name));
    }
    rows.push({ merchant, website });
  }
  for (const { merchant, website } of rows) {
    if (merchant.instagramConflict) continue;
    const tagged = directoryInstagram(merchant.instagram);
    const receipt=websiteState[merchant.website] || websiteState[website];
    const linked = website && owners.get(siteHost(website)).size === 1
      && (!merchant.researchSource && !receipt?.researchLabel || sameResearchProof(merchant, receipt))
      && ownProfile(receipt, website, now);
    const reviewed = merchant.reviewedProfile;
    const fromBrand = reviewed && website && merchantCoverageWebsite(reviewed.website)
      && siteHost(website) === siteHost(reviewed.website) && freshObservation(reviewed.observedAt, now)
      && directoryInstagram(reviewed.username) === reviewed.username ? reviewed : null;
    const handles = new Set([tagged,linked?.username,fromBrand?.username].filter(Boolean));
    if (handles.size !== 1 || !allowed('https://www.instagram.com/'+[...handles][0]+'/',merchant)) continue;
    const direct = linked || fromBrand;
    result.set(merchant.sourceUrl, { username: [...handles][0], website,
      evidenceKind: direct ? PROFILE_LINK : 'directory-tag',
      observedAt: direct ? direct.observedAt : merchant.observedAt,
      ...(direct ? { pageUrl: direct.pageUrl || direct.website } : {}) });
  }
  return result;
}

export function discoveryAccounts(directory, websiteState, now = new Date(), allowed) {
  const accounts = new Map();
  const proofs = merchantProfileEvidence(directory, websiteState, now, allowed);
  for (const merchant of directory.merchants || []) {
    const proof = proofs.get(merchant.sourceUrl);
    if (!proof) continue;
    const { username, website, evidenceKind, observedAt } = proof;
    const evidence = { merchant: merchant.name, sourceUrl: merchant.sourceUrl,
      website:merchant.researchSource === 'place-match' ? '' : website, observedAt: merchant.observedAt,
      profileObservedAt: observedAt, profileEvidenceKind: evidenceKind,
      ...(merchant.rotationDistrict ? { rotationDistrict: merchant.rotationDistrict } : {}),
      ...(merchant.discoveryPriority ? { discoveryPriority: merchant.discoveryPriority } : {}),
      postcode: merchant.postcode, address: merchant.address, cuisine: merchant.cuisine, kind: merchant.kind };
    if (!accounts.has(username)) accounts.set(username, { username, category: 'food', accountType: 'merchant',
      priority: 25, verifiedVienna: false, evidenceKind, merchants: [], observedAt });
    const account = accounts.get(username);
    if (account.merchants.length >= 10) continue;
    account.merchants.push(evidence);
    if (evidenceKind === PROFILE_LINK) account.evidenceKind = PROFILE_LINK;
    if (Date.parse(observedAt) > Date.parse(account.observedAt)) account.observedAt = observedAt;
  }
  return [...accounts.values()].sort((a,b) => a.username.localeCompare(b.username));
}

// A bounded rotating pool supplements established accounts, never overwrites them.
export function selectDiscoveryAccounts(payload, now = new Date(), limit = 200) {
  if (!freshObservation(payload.generatedAt, now)) return [];
  const all = (Array.isArray(payload.accounts) ? payload.accounts : []).flatMap(account => {
    if (!account?.username || instagramHandle(account.username) !== account.username) return [];
    const merchants = Array.isArray(account.merchants) ? account.merchants : [];
    if (!merchants.some(row => row?.profileEvidenceKind)) return [account];
    const current = merchants.filter(row => row?.profileEvidenceKind
      && freshObservation(row.profileObservedAt, now) && freshObservation(row.observedAt, now));
    if (!current.length) return [];
    const evidenceKind = current.some(row => row.profileEvidenceKind === PROFILE_LINK) ? PROFILE_LINK : 'directory-tag';
    return [{ ...account, evidenceKind, merchants: current }];
  });
  if (!all.length) return [];
  const count = Math.max(0, Math.min(5000, limit, all.length));
  const offset = (Math.floor(now.getTime() / 86400000) * 200) % all.length;
  return Array.from({ length: count }, (_, i) => ({
    username: all[(offset + i) % all.length].username,
    category: 'food', accountType: 'merchant', priority: 25,
    evidenceKind: all[(offset + i) % all.length].evidenceKind,
    merchants: all[(offset + i) % all.length].merchants || [],
  }));
}
