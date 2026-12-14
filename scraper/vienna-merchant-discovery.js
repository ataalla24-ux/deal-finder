import { load } from 'cheerio';
import { isVorteilsclubDeal } from './deal-discovery-policy.js';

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
  ['lunch', /^(?:mittags?(?:men[uü]e?s?|tisch|deals?|aktion|angebote?|karte)|business-?lunch|lunch(?:-?(?:menu|deals?|specials?))?)$/i],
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
  const leaf = /^\/(?:(?:de|de-at|at|en)\/)?(?:(?:news|neuigkeiten|vorteile|aktionen|angebote|speisekarte|service)\/)?([^/]+?)(?:\.html?)?\/?$/i.exec(path)?.[1];
  return leaf ? benefitPaths.find(([, pattern]) => pattern.test(leaf))?.[0] || '' : '';
}

export function instagramHandle(value) {
  let text = String(value || '').trim();
  if (/instagram\.com/i.test(text)) {
    try {
      const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
      if (!['instagram.com', 'www.instagram.com'].includes(url.hostname.toLowerCase())) return '';
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length !== 1) return '';
      text = parts[0];
    } catch { return ''; }
  }
  text = text.replace(/^@/, '').toLowerCase();
  if (isVorteilsclubDeal({ username: text })) return '';
  return /^[a-z0-9._]{1,30}$/.test(text) && !/^(thefork|neotaste)([._]|$)/.test(text) && !['p', 'reel', 'reels', 'stories', 'explore', 'accounts', 'instagram'].includes(text) ? text : '';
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
  const url = coveragePublicUrl(value, query);
  if (!url) return '';
  if (platform !== 'instagram') return merchantSocialProfile(url, platform);
  const handle = instagramHandle(url);
  return handle ? `https://www.instagram.com/${handle}/` : '';
}

export function buildMerchantDirectory(payload, now = new Date()) {
  if (payload.remark || !Array.isArray(payload.elements) || !payload.elements.length) throw new Error('Incomplete or empty Overpass response; preserve previous directory');
  const records = new Map();
  for (const element of payload.elements) {
    const t = element.tags || {};
    if (!t.name || t.disused === 'yes' || t.abandoned === 'yes' || t.closed === 'yes') continue;
    if (!/^(restaurant|cafe|fast_food|bar|pub|ice_cream|food_court)$/.test(t.amenity || '') && !/^(bakery|confectionery|deli)$/.test(t.shop || '')) continue;
    const id = `${element.type}/${element.id}`;
    records.set(id, {
      id, name: t.name, kind: t.amenity || t.shop, cuisine: t.cuisine || '',
      address: [t['addr:street'], t['addr:housenumber'], t['addr:postcode'], t['addr:city']].filter(Boolean).join(' '),
      postcode: t['addr:postcode'] || '',
      website: merchantWebsite(t['contact:website'] || t.website || ''),
      instagram: instagramHandle(t['contact:instagram'] || t.instagram),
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

export function extractMerchantLinks(html, pageUrl) {
  const $ = load(html);
  const handles = new Set();
  const offers = new Set();
  const social = { instagram: new Set(), facebook: new Set(), tiktok: new Set() };
  $('a[href]').each((i, element) => {
    try {
      const link = $(element);
      const url = new URL(link.attr('href'), pageUrl);
      const handle = ['www.instagram.com', 'instagram.com'].includes(url.hostname) ? instagramHandle(url.href) : '';
      if (handle) handles.add(handle);
      const isProfileLink = platform => /(?:^|\s)me(?:\s|$)/i.test(link.attr('rel') || '')
        || link.closest('header, footer, [role="banner"], [role="contentinfo"]').length
        || (link.attr('aria-label') || link.text()).trim().toLowerCase() === platform;
      if (handle && social.instagram.size < 10 && isProfileLink('instagram')) {
        const profile = merchantCoverageProfile(url.href, 'instagram', 'tracking');
        if (profile) social.instagram.add(profile);
      }
      for (const [platform, links] of Object.entries(social)) {
        if (platform === 'instagram') continue;
        if (!url.hostname.endsWith(`.${platform}.com`) && url.hostname !== `${platform}.com`) continue;
        const profile = merchantCoverageProfile(url.href, platform, 'tracking');
        if (profile && links.size < 10 && isProfileLink(platform)) links.add(profile);
      }
      if (url.origin !== new URL(pageUrl).origin) return;
      if (merchantBenefitKind(url.origin + url.pathname)) {
        const infoPage = merchantCoverageWebsite(url.href, 'tracking');
        if (infoPage) offers.add(infoPage);
      } else if (/aktion|angebot|happy.hour|coupon|special|(?:^|\/)offers?(?:\/|$)/i.test(url.pathname) && merchantWebsite(url.href)) offers.add(url.href);
    } catch {}
  });
  const socialLinks = Object.fromEntries(Object.entries(social).filter(([, urls]) => urls.size).map(([platform, urls]) => [platform, [...urls].sort()]));
  return { handles: [...handles], offerUrls: [...offers].slice(0, 10), ...(Object.keys(socialLinks).length ? { socialLinks } : {}) };
}

export function discoveryAccounts(directory, websiteState, now = new Date()) {
  const accounts = new Map();
  const cutoff = now.getTime() - 45 * 86400000;
  for (const merchant of directory.merchants || []) {
    if (!(Date.parse(merchant.observedAt) >= cutoff)) continue;
    const site = websiteState[merchant.website];
    const checked = site?.status === 'ok' && Date.parse(site.checkedAt) >= cutoff;
    for (const username of new Set([merchant.instagram, ...(checked ? site.handles || [] : [])].filter(Boolean))) {
      const prior = accounts.get(username);
      const evidence = { merchant: merchant.name, sourceUrl: merchant.sourceUrl, website: merchant.website, observedAt: merchant.observedAt,
        postcode: merchant.postcode, address: merchant.address, cuisine: merchant.cuisine, kind: merchant.kind };
      if (prior) { if (prior.merchants.length < 10) prior.merchants.push(evidence); continue; }
      accounts.set(username, { username, category: 'food', accountType: 'merchant', priority: 25,
        verifiedVienna: false, evidenceKind: checked && site.handles?.includes(username) ? 'directory-and-website-link' : 'directory-tag',
        merchants: [evidence], observedAt: merchant.observedAt });
    }
  }
  return [...accounts.values()].sort((a,b) => a.username.localeCompare(b.username));
}

// A bounded rotating pool supplements established accounts, never overwrites them.
export function selectDiscoveryAccounts(payload, now = new Date(), limit = 200) {
  if (!(Date.parse(payload.generatedAt) >= now.getTime() - 45 * 86400000)) return [];
  const all = (Array.isArray(payload.accounts) ? payload.accounts : []).filter(a => a && instagramHandle(a.username) === a.username);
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
