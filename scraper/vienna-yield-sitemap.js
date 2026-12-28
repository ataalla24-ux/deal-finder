import { canonicalOfferUrl, merchantBenefitKind, merchantCoverageWebsite, safeAttributedOfferUrl } from './vienna-merchant-discovery.js';

// These are admission rules for explicitly advertised locations, never a list
// of paths to probe. A sitemap may yield leads, not an offer or an approval.
const excludedHost = /^(?:www\.)?(?:login|account|admin|shop|auth|private|api|checkout|tracking|orders?|payments?|sso)\.|(?:^|\.)westfield\./i;
const filename = /^(?:(?:wp-)?sitemap(?:[-_](?:index|de|de-at|at|en|pages?|posts?|products?))?|(?:pages?|posts?|products?|de|de-at|at|en)[-_]sitemap|wp-sitemap-posts-(?:post|page|product))(?:[-_]?\d{1,4})?\.xml$/i;
const unsafeText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}\p{Cs}\ufffd\ufffe\uffff]/u;

export function safeSitemapUrl(url, home) {
  const site = merchantCoverageWebsite(home);
  if (!site || (site !== home && site !== home + '/') || !url || merchantCoverageWebsite(url) !== url) return '';
  const candidate = new URL(url);
  if (candidate.origin !== new URL(site).origin || excludedHost.test(candidate.hostname) || candidate.href === site) return '';
  const path = candidate.pathname.split('/').slice(1);
  const leaf = path.pop();
  if (path.length > 2 || path.some(part => !/^(?:de|de-at|at|en|sitemaps?)$/i.test(part)) || !filename.test(leaf)) return '';
  return url;
}

// The caller checks the exact robots response URL, status and policy for
// both the sitemap and any later page. No implicit sitemap or fallback host.
export function sitemapForRobots(text, home) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 512 * 1024) return '';
  const raw = text.replace(/^\uFEFF/, '');
  if (unsafeText.test(raw) || /[<>]/.test(raw)) return '';
  for (const line of raw.split(/\r\n?|\n/, 8192)) {
    const field = /^[ \t]*sitemap[ \t]*:[ \t]*([^# \t]+)(?:[ \t]+#.*)?[ \t]*$/i.exec(line);
    if (!field) continue;
    const url = safeSitemapUrl(field[1], home);
    if (url) return url;
  }
  return '';
}

// Sitemaps have no surrounding anchor text. Require a promotion path under
// a recognized public section, and only food, benefit or date slug words.
const promo = /^(?:(?:tages|wochen|monats|abhol|mittags|fr[uü]e?hst[uü]e?cks)?(?:aktion(?:en)?|angebote?)|aktions(?:wochen?|angebote?|tage?)|rabatte?|deals?|offers?|specials?|coupons?)$/i;
// Only exact public benefit sections covered by the normal merchant
// extractor. A lunch menu is a discovery source, never a discount itself.
function foodSection(url,path) {
  const kind=merchantBenefitKind(url);
  if (kind==='lunch' || kind==='opening') return true;
  return /\/(?:studentenangebote?|geburtstags(?:angebote?|geschenk|aktion|bonus)|birthday[-_]?(?:special|gift|bonus)|gutscheinaktion|rabattaktionen?)$/i.test(path)
    && /^(?:\/(?:de|de-at|at|en))?(?:\/(?:news|neuigkeiten|vorteile|aktionen|angebote|speisekarte|service|aktuelles|restaurant|essen|men[uü]e?|specials|wien|vienna))?\/[^/]+$/i.test(path);
}
const words = /^(?:de|at|en|news|neuigkeiten|aktuell(?:e|es)?|unsere?|neue|blog|vorteile|highlights|produkte?|products?|restaurant|essen|speisekarte|wien|vienna|gratis|kostenlos|free|plus|f[uü]e?r|for|statt|zum|preis|von|prozent|percent|um|mit|ab|nur|auf|alle|x|heute|woche|monat|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|kaffee|coffee|cappuccino|espresso|melange|matcha|tee|burger|pizza|pasta|pommes|kebab|kebap|döner|doener|schnitzel|frühstück|fruehstueck|breakfast|brunch|jause|brot|gebäck|semmel|croissant|kuchen|dessert|waffel|strudel|eis|krapfen|limonade|smoothie|salat|falafel|baguette|weckerl|donut|eiscreme|menü|menu|gericht|sandwich|sushi|ramen|snack|kostprobe|bowl|lunch|mittag|mittagsmenü|\d{1,4})$/i;
export function safeSitemapPromotion(url, home) {
  if (typeof url !== 'string' || !url || url.length > 512 || /[?#@]/.test(url)) return '';
  const site = merchantCoverageWebsite(home);
  if (!site || (site !== home && site !== home + '/')) return '';
  try {
    const candidate = new URL(url);
    if (candidate.href !== url || excludedHost.test(candidate.hostname) || candidate.origin !== new URL(site).origin) return '';
    const path = decodeURIComponent(candidate.pathname).replace(/\/$/, '').replace(/\.html?$/i, '');
    const parts = path.slice(1).split(/[\/_-]/);
    if (!foodSection(url,path) && (parts.length > 14 || !parts.some(p => promo.test(p))
      || !parts.every(p => promo.test(p) || words.test(p)))) return '';
    return safeAttributedOfferUrl(url, site) === url && canonicalOfferUrl(url, site) === url ? url : '';
  } catch { return ''; }
}

function invalid() { throw new Error('Unsupported merchant sitemap'); }
function readBody(page, home) {
  if (!page?.url || safeSitemapUrl(page.url, home) !== page.url || page.status !== 200 || typeof page.body !== 'string') invalid();
  const headers = new Map();
  for (const [k,v] of Object.entries(page.headers || {})) {
    const name = k.toLowerCase();
    if (headers.has(name)) invalid();
    headers.set(name, v);
  }
  const mime = headers.get('content-type');
  const bytes = Buffer.byteLength(page.body);
  if (!bytes || bytes > 1024 * 1024 || typeof mime !== 'string'
    || !/^(?:text|application)\/xml(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?\s*$/i.test(mime)
    || (headers.has('content-length') && String(bytes) !== headers.get('content-length'))
    || (headers.has('content-encoding') && headers.get('content-encoding') !== 'identity')
    || ['content-range','location','retry-after'].some(k => headers.has(k))
    || /\b(?:none|nofollow)\b/i.test(headers.get('x-robots-tag') || '')) invalid();
  const xml = page.body.replace(/^\uFEFF/, '');
  if (unsafeText.test(xml) || /&|<!(?!--)|\]\]>/.test(xml)) invalid();
  return xml;
}

// Recognize a small, bounded XML grammar without DOM recovery, entity
// expansion, DTDs or any namespace / stylesheet lookups. Parse through the
// final byte even when the candidate cap has already been reached.
function locations(xml, source) {
  let pos = 0;
  function take(literal) {
    if (!xml.startsWith(literal, pos)) return false;
    pos += literal.length;
    return true;
  }
  function expect(literal) { if (!take(literal)) invalid(); }
  function skip() {
    do {
      while (pos < xml.length && /[ \t\r\n]/.test(xml[pos])) pos++;
      if (!take('<!--')) return;
      const end = xml.indexOf('--', pos);
      if (end < 0 || xml[end + 2] !== '>' || /[<>]/.test(xml.slice(pos, end))) invalid();
      pos = end + 3;
    } while (pos < xml.length);
  }
  function attrs(end) {
    const fields = new Map();
    const attr = /[ \t\r\n]+([a-zA-Z:]+)[ \t\r\n]*=[ \t\r\n]*(?:"([^"<>]{1,512})"|'([^'<>]{1,512})')/y;
    while (true) {
      attr.lastIndex = pos;
      const match = attr.exec(xml);
      if (!match) break;
      if (fields.size >= 8 || fields.has(match[1])) invalid();
      fields.set(match[1], match[2] || match[3]);
      pos = attr.lastIndex;
    }
    while (pos < xml.length && /[ \t\r\n]/.test(xml[pos])) pos++;
    expect(end);
    return fields;
  }
  function field(name) {
    expect('<' + name + '>');
    const end = xml.indexOf('<', pos);
    if (end < 0 || end - pos > 2048) invalid();
    const text = xml.slice(pos, end).trim();
    if (!text) invalid();
    pos = end;
    expect('</' + name + '>');
    skip();
    return text;
  }
  if (/^<\?xml[ \t\r\n]/.test(xml)) {
    expect('<?xml');
    const decl = attrs('?>');
    if (!/^version(?:,encoding)?(?:,standalone)?$/.test([...decl.keys()].join(',')) || decl.get('version') !== '1.0'
      || (decl.has('encoding') && !/^utf-8$/i.test(decl.get('encoding')))
      || (decl.has('standalone') && !/^(?:yes|no)$/.test(decl.get('standalone')))) invalid();
  }
  skip();
  if (take('<?xml-stylesheet')) {
    const style = attrs('?>');
    const href = style.get('href');
    if (style.size !== 2 || style.get('type') !== 'text/xsl' || !href || !/^(?:(?:https:)?\/\/[a-z0-9.-]+)?\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.xsl$/i.test(href)
      || new URL(href,source).origin !== new URL(source).origin) invalid();
    skip();
  }
  const index = take('<sitemapindex');
  if (!index) expect('<urlset');
  const ns = attrs('>');
  for (const [name,value] of ns) {
    if (name === 'xmlns' && /^https?:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9$/.test(value)) continue;
    if (!index && name === 'xmlns:xhtml' && value === 'http://www.w3.org/1999/xhtml') continue;
    if (name === 'xmlns:image' && /^https?:\/\/www\.google\.com\/schemas\/sitemap-image\/1\.1$/.test(value)) continue;
    if (name === 'xmlns:xsi' && value === 'http://www.w3.org/2001/XMLSchema-instance') continue;
    if (name === 'xsi:schemaLocation' && ns.has('xmlns:xsi')
      && /^https?:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9\s+https?:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9\/sitemap(?:index)?\.xsd$/.test(value)) continue;
    invalid();
  }
  skip();
  const locs = [];
  while (!take(index ? '</sitemapindex>' : '</urlset>')) {
    if (locs.length >= 4096) invalid();
    expect(index ? '<sitemap>' : '<url>');
    skip();
    locs.push(field('loc'));
    if (xml.startsWith('<lastmod>',pos) && !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))?$/.test(field('lastmod'))) invalid();
    if (!index) {
      if (xml.startsWith('<changefreq>',pos) && !/^(?:always|hourly|daily|weekly|monthly|yearly|never)$/.test(field('changefreq'))) invalid();
      if (xml.startsWith('<priority>',pos) && !/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(field('priority'))) invalid();
      // Multilingual maps often carry language variants. Parse and discard
      // these attributes. Only the exact primary loc can nominate a task.
      let languages = 0;
      while (take('<xhtml:link')) {
        if (!ns.has('xmlns:xhtml') || ++languages > 16) invalid();
        const alternate = attrs('/>');
        const href = alternate.get('href');
        if (alternate.size !== 3 || alternate.get('rel') !== 'alternate'
          || !/^(?:x-default|[a-z]{2,3}(?:-[a-z]{2})?)$/i.test(alternate.get('hreflang') || '')
          || !href || merchantCoverageWebsite(href) !== href || new URL(href).origin !== new URL(source).origin) invalid();
        skip();
      }
      let images = 0;
      while (take('<image:image>')) {
        if (!ns.has('xmlns:image') || ++images > 8) invalid();
        skip();
        field('image:loc'); // Never consider a media URL as a merchant link.
        expect('</image:image>');
        skip();
      }
    }
    expect(index ? '</sitemap>' : '</url>');
    skip();
  }
  skip();
  if (pos !== xml.length || !locs.length) invalid();
  return { index, locs };
}

export function parseYieldSitemapDocument(page, home) {
  try {
    const {index, locs} = locations(readBody(page, home),page.url);
    const seen = new Set();
    if (index) {
      for (const url of locs) {
        if (url !== page.url && safeSitemapUrl(url,home) === url && !/(?:index|wp-sitemap)(?:[-_]?\d+)?\.xml$/i.test(url)) seen.add(url);
        if (seen.size === 3) break;
      }
      return { kind:'index', children:[...seen] };
    }
    const hints = [];
    for (const url of locs) {
      const key = url.replace(/\/$/, '');
      if (seen.has(key) || !safeSitemapPromotion(url, home)) continue;
      seen.add(key);
      hints.push({ url, score:75, kind:'promotion' });
      if (hints.length === 10) break;
    }
    return { kind:'urlset', hints };
  } catch { invalid(); }
}

export function parseYieldSitemap(page, home) {
  const data = parseYieldSitemapDocument(page, home);
  if (data.kind !== 'urlset') invalid();
  return data.hints;
}

export function parseYieldSitemapIndex(page, home) {
  const data = parseYieldSitemapDocument(page, home);
  if (data.kind !== 'index') invalid();
  return data.children;
}
