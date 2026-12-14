import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { load } from 'cheerio';
import { instagramHandle, merchantCoverageProfile, merchantCoverageWebsite } from './vienna-merchant-discovery.js';
import { researchUrl } from './vienna-location-research.js';

const empty = (conflict = false) => ({ identity:false, addressMatch:false, phoneMatch:false, instagram:'', links:[], conflict });
const maxBytes = 2 * 1024 * 1024;
const normal = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/ß/g,'ss')
  .replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue').replace(/[–—−]/g,'-');
const words = value => normal(value).replace(/[’']/g,'').replace(/[^\p{L}\d]+/gu,' ').trim();
const generic = new Set(('das der die dem den zu zur zum the im in am und and restaurant restaurants lokal wien wiener vienna austria oesterreich '
  + 'cafe café bar pub bistro gasthaus gastwirtschaft gasthof wirtshaus pizzeria pizza eissalon eiscafe eis grill kebap kebab doener imbiss sushi '
  + 'baeckerei konditorei kaffeehaus coffee shop haus fast food truck chinese china asia asiatisch italienisch ristorante trattoria kueche '
  + 'stand wuerstelstand wurststand burger kiosk markt buffet lounge hotel bakery schnitzelimbiss snack gmbh gesmbh kg og').split(' '));
const boilerplate = /^(?:willkommen|herzlich|bei|unser|unsere|home|kontakt|contact|impressum|speisekarte|menue?|startseite|about|us|hello|welcome|to|opening|hours)$/;
function nameMatcher(name) {
  const key = words(name);
  if (!key || key.length > 150 || key.split(' ').filter(x => !generic.has(x) && !boilerplate.test(x)).join('').replace(/\d/g,'').length < 4) return null;
  return text => {
    if (typeof text !== 'string' || text.length > 350) return false;
    return [text, ...text.split(/\s+[-–—]\s+|[|•·»]/)].some(part => {
      const phrase = ' ' + words(part) + ' ';
      const i = phrase.indexOf(' ' + key + ' ');
      if (i < 0) return false;
      const extra = phrase.slice(0,i) + ' ' + phrase.slice(i+key.length+1);
      return extra.trim().split(/\s+/).every(word => !word || generic.has(word) || boilerplate.test(word));
    });
  };
}

const postcode = /^1(?:0[1-9]|1\d|2[0-3])0$/;
const streetText = text => normal(text).replace(/str\.(?=[\s\d]|$)/g,'strasse')
  .replace(/[,.·|;:\s]+/g,' ').replace(/\s*([/-])\s*/g,'$1').trim();
function addressTarget(address, zip) {
  if (address && typeof address === 'object') {
    zip = address.postcode || address.postalCode || zip;
    address = [address.streetAddress || [address.street, address.houseNumber || address.housenumber || address.house].join(' '),
      zip, address.city || address.addressLocality].filter(Boolean).join(' ');
  }
  if (typeof address !== 'string' || address.length > 250) return null;
  const text = streetText(address).replace(/ (?:austria|oesterreich)$/,'').replace(/ (?:wien|vienna)$/,'');
  // Four digits immediately preceding Wien could be only a district code.
  const match = /^([\p{L}][\p{L}\d.'’() /-]{1,100}?) ([1-9]\d{0,2}[a-z]?(?:[-/]\d{1,3}[a-z]?)*)(?: (?:a-)?(\d{4}))?$/u.exec(text);
  if (!match || (match[3] && zip && match[3] !== String(zip))) return null;
  const district = String(zip || match[3] || '');
  if (district && !postcode.test(district)) return null;
  return { street:match[1], number:match[2], district };
}

// Require adjacent street, complete house number (including suffix/range) and
// city or district. Neither a telephone number nor "Wien" in the title counts.
function inspectAddress(blocks, target, matches) {
  let match = false, conflict = false;
  if (!target) return { match, conflict };
  const key = ' ' + target.street + ' ';
  for (const block of blocks) {
    const text = ' ' + streetText(block) + ' ';
    // A named contact page can belong to a different branch. Each explicit
    // street + number + district/city in the same block must be accounted for
    // before an Instagram link can inherit an earlier homepage's identity.
    const addresses = new Set();
    for (const candidate of text.matchAll(/[\p{L})] ([1-9]\d{0,2}[a-z]?(?:[-/]\d{1,3}[a-z]?)*)(?= (?:(?:a-)?\d{4}|wien|vienna) )/gu)) {
      addresses.add(candidate.index + candidate[0].length - candidate[1].length);
    }
    const reversed = /^(?: (?:a-)?\d{4})? (?:wien|vienna) [\p{L}][\p{L} .’'()-]{1,99} ([1-9]\d{0,2}[a-z]?(?:[-/]\d{1,3}[a-z]?)*) $/u.exec(text);
    if (reversed) addresses.add(text.length-1-reversed[1].length);
    let start = 0;
    while ((start = text.indexOf(key,start)) >= 0) {
      const offset = start;
      start += key.length;
      const house = /^(\d{1,4}[a-z]?(?:[-/]\d{1,4}[a-z]?)*)(?= )/.exec(text.slice(start,start+40));
      if (!house) continue;
      const rest = text.slice(start + house[0].length, start + house[0].length + 60);
      const after = /^ (?:(?:a-)?(\d{4})(?= )|(?:wien|vienna)(?: (\d{4}))?(?= ))/.exec(rest);
      const before = / (?:(?:a-)?(\d{4}) )?(?:wien|vienna)$/.exec(text.slice(Math.max(0,offset-20),offset));
      if (!after && !before) continue;
      if (before && !after && /^ (?:[a-z]|\d+)(?: |$)/.test(rest)) continue;
      const prefix = text.slice(0,offset).trim();
      if (prefix && !before && !matches(prefix) && !/(?:^| )(?:adresse|anschrift|standort|kontakt|anfahrt|address|location)$/.test(prefix)) continue;
      // A trailing place name must agree too. A matching numeric postcode
      // cannot redeem an explicitly different named municipality.
      if (after?.[1] && !/^ (?:(?:wien|vienna|austria|oesterreich|telefon|tel|e-mail|kontakt|mobil|phone|instagram)(?: |$)|$)/.test(rest.slice(after[0].length))) {
        conflict = true;
        continue;
      }
      const zips = [after?.[1],after?.[2],before?.[1]].filter(Boolean);
      if (house[1] !== target.number || zips.some(zip => !postcode.test(zip) || (target.district && zip !== target.district))) conflict = true;
      else {
        addresses.delete(start);
        match = true;
      }
    }
    if (addresses.size) conflict = true;
  }
  return { match, conflict };
}

function telephone(value) {
  if (typeof value !== 'string' || !/^[+\d\s()/.-]{7,35}$/.test(value)) return '';
  const tel = value.replace(/[\s()/.-]/g,'').replace(/^(?:\+|00)430?/,'0');
  return /^0[1-9]\d{5,12}$/.test(tel) ? tel : '';
}
export function venuePhoneHash(raw) {
  const tel = telephone(raw);
  return tel ? 'sha256:' + createHash('sha256').update(tel).digest('hex') : '';
}

function addPublicPage(pages, raw, page) {
  if (!raw || raw.length > 1000 || /[\\#\p{Cc}]|%(?:2f|5c|2e)|(?:^|\/)\.{1,2}(?:\/|$)/iu.test(raw)) return;
  try {
    const link = merchantCoverageWebsite(new URL(raw,page).href,'tracking');
    if (!link || new URL(link).origin !== page.origin || link.replace(/\/$/,'') === page.href.replace(/\/$/,'')) return;
    const path = normal(decodeURIComponent(new URL(link).pathname)).replace(/^\/(?:(?:de|de-at|at|en)\/)?/,'').replace(/\/$/,'');
    const info = /^(?:kontakt(?:-und-anfahrt)?|contact(?:-us)?|anfahrt|standort|impressum|imprint|ueber-uns|about(?:-us)?)(?:\.html?|\.php)?$/;
    const menu = /^(?:(?:wp-content\/uploads\/(?:\d{4}\/\d{2}\/)?|downloads?\/|files\/|assets\/))?(?:speise[-_ ]?karte|(?:mittags?[-_ ]?|tages[-_ ]?|lunch[-_ ]?)?menue?s?|mittagstisch|lunch|wochenkarte|getraenkekarte)(?:[-_ ](?:de|en|\d{1,4})){0,4}(?:\.html?|\.php|\.pdf)?$/;
    if (!info.test(path) && !menu.test(path)) return;
    const key = link.replace(/\/$/,'');
    if (!pages.has(key)) pages.set(key,{url:link, priority: info.test(path) ? 0 : path.endsWith('.pdf') ? 2 : 1});
  } catch { /* Invalid links are not discovery evidence. */ }
}

// No shell, inherited credentials, host home, network or filesystem writes.
// Only the executable, public libraries and font data enter the namespace.
function sandboxPdf(args, input) {
  const binary = '/usr/bin/pdftotext';
  const mounts = [binary, '/usr/lib', '/usr/lib64', '/lib', '/lib64', '/etc/ld.so.cache',
    '/etc/fonts', '/usr/share/fonts', '/usr/share/poppler'].filter(p=>existsSync(p)).flatMap(p=>['--ro-bind',p,p]);
  return spawnSync('/usr/bin/prlimit', ['--as=268435456','--cpu=2','--fsize=0','--core=0','--nofile=64','--',
    '/usr/bin/bwrap','--unshare-all','--die-with-parent','--new-session','--clearenv','--setenv','HOME','/nonexistent',
    '--cap-drop','ALL','--dev','/dev',...mounts,'--',binary,...args],
  { input, env:{}, cwd:'/', encoding:'utf8', timeout:2000, killSignal:'SIGKILL', maxBuffer:131072 });
}
let pdfAvailable;
export function canInspectVenuePdf() {
  if (pdfAvailable !== undefined) return pdfAvailable;
  pdfAvailable = false;
  if (process.platform !== 'linux' || !['bwrap','prlimit','pdftotext'].every(bin=>existsSync('/usr/bin/'+bin))) return false;
  try {
    const probe = sandboxPdf(['-v'],'');
    pdfAvailable = probe.status === 0 && /pdftotext version/i.test(probe.stderr);
  } catch { /* No fallback to an unsandboxed viewer. */ }
  return pdfAvailable;
}

function menuText(body, type) {
  if (type === 'text') return typeof body === 'string' && body.length <= 131072 && !body.includes('\0') ? body : '';
  if (type !== 'pdf' || !(body instanceof Uint8Array) || body.byteLength > maxBytes || body.byteLength < 64) return '';
  const data = Buffer.from(body);
  if (!data.subarray(0,5).equals(Buffer.from('%PDF-')) || !/%%EOF\s*$/.test(data.subarray(-128).toString('latin1'))
    || /\/(?:Encrypt|JavaScript|JS|Launch|EmbeddedFile|OpenAction|RichMedia|AcroForm)\b/.test(data.toString('latin1'))
    || !canInspectVenuePdf()) return '';
  const parsed = sandboxPdf(['-f','1','-l','12','-layout','-enc','UTF-8','-','-'],data);
  return parsed.status === 0 && !parsed.error && !parsed.stderr ? parsed.stdout : '';
}

const business = /^(?:LocalBusiness|Organization|FoodEstablishment|Restaurant|CafeOrCoffeeShop|Bakery|IceCreamShop|BarOrPub|FastFoodRestaurant)$/;
const excluded = 'template,noscript,style,svg,article,aside,blockquote,cite,iframe,form,dialog,textarea,[hidden],[inert],'
  + '[aria-hidden=true i],.hidden,.d-none,.instagram-media,.instagram-feed,.instafeed,.sbi_item,.sbi_photo,[data-instgrm-permalink]';
const ignored = /(?:^|[\s_-])(?:partners?|sponsors?|testimonials?|comments?|reviews?|author|embed|post|agency|credits?|designer|webdesign|sbi|instagram-feed|hidden)(?:$|[\s_-])/i;
const ownerArea = 'header,footer,address,[role=banner],[role=contentinfo],[itemprop=telephone],'
  + '[class*="kontakt" i],[id*="kontakt" i],[class*="contact" i],[id*="contact" i]';
const credit = /site by|webdesign|design by|agentur|fotograf|powered by|partner|credits?|sponsor/i;

function htmlEvidence(body, page, matches) {
  const $ = load(body);
  const blocks = [], profiles = new Set(), pages = new Map(), phones = new Set();
  const addPhone = value => { const hash = venuePhoneHash(value); if (hash) phones.add(hash); };
  const addProfile = raw => {
    const url = merchantCoverageProfile(raw,'instagram','tracking');
    if (url) profiles.add(instagramHandle(url));
  };
  const all = $('*').toArray();
  if (all.length > 16000) return null;
  for (const el of all) {
    let depth = 0;
    for (let p = el.parent; p; p = p.parent) if (++depth > 64) return null;
  }
  $(excluded).remove();
  $('[style],[class],[id]').filter((_,el)=> ignored.test((el.attribs.class || '')+' '+(el.attribs.id || ''))
    || /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\D|$)/i.test(el.attribs.style || '')).remove();
  const base = $('base[href]').attr('href');
  if (base && new URL(base,page).href !== page.href) return null;
  const title = $('title').first().text();
  const site = $('meta[property="og:site_name"]').attr('content');
  if (/\b(?:bewertung(?:en)?|reviews?|branchenbuch|verzeichnis|directory|restaurantguide|restaurantguru|tripadvisor|lieferdienst)\b/i.test(title)
    || (site && !matches(site))) return null;
  let named = [title,site].some(matches) || $('h1,header img[alt],meta[property="og:title"]').toArray()
    .some(el=>matches(el.name==='meta' ? el.attribs.content : el.name==='img' ? el.attribs.alt : $(el).text()));
  const structured = $('script[type="application/ld+json"]');
  if (structured.length > 12) return null;
  for (const script of structured.toArray()) {
    const raw = $(script).text();
    if (raw.length > 65536) return null;
    let doc;
    try { doc = JSON.parse(raw); } catch { continue; }
    const entities = Array.isArray(doc) ? doc : Array.isArray(doc?.['@graph']) ? doc['@graph'] : [doc];
    if (entities.length > 30) return null;
    for (const entity of entities) {
      const type = entity?.['@type'];
      if (['ItemList','SearchResultsPage','CollectionPage','Review'].includes(type)) return null;
      if (typeof type !== 'string' || !business.test(type)) continue;
      const own = merchantCoverageWebsite(entity.url);
      if (!own || new URL(own).origin !== page.origin || !matches(entity.name)) continue;
      named = true;
      const addr = entity.address;
      if (addr?.['@type'] === 'PostalAddress' && typeof addr.streetAddress === 'string'
        && (!addr.addressCountry || /^(?:AT|Austria|Österreich)$/i.test(addr.addressCountry))) {
        blocks.push([addr.streetAddress,addr.postalCode,addr.addressLocality].join(' '));
      }
      addPhone(entity.telephone);
      const urls = Array.isArray(entity.sameAs) ? entity.sameAs : [entity.sameAs];
      if (urls.length > 20) return null;
      urls.forEach(addProfile);
    }
  }
  if (!named) return null;
  $('script').remove();
  const anchors = $('a[href],head link[rel~="me"][href]');
  if (anchors.length > 800) return null;
  for (const el of anchors.toArray()) {
    const a = $(el), href = a.attr('href').trim();
    if (a.is('[onclick],[rel~="sponsored" i],[rel~="ugc" i]') || credit.test(a.text()+' '+(a.attr('aria-label') || ''))) continue;
    if (a.is('[rel~="me" i]') || a.closest(ownerArea).length || /^instagram$/i.test((a.attr('aria-label') || a.text()).trim())) {
      if (/^https:\/\/(?:www\.)?instagram\.com\//i.test(href)) {
        const context = a.parent().text();
        if (context.length > 120 || !credit.test(context)) addProfile(href);
      }
    }
    if (/^tel:/i.test(href) && (a.closest(ownerArea).length || /(?:kontakt|contact|impressum|imprint)/i.test(page.pathname))) addPhone(href.slice(4));
    if (el.name === 'a' && !a.is('[rel~="nofollow" i]')) addPublicPage(pages,href,page);
  }
  $('br').replaceWith(' ');
  $('span,strong,b,a').append(' ');
  // Preserve address-local context. Never stitch a street in one block to
  // a district or phone found elsewhere on the page.
  for (const el of $('address,footer,main,section,div,p,li,td,body').toArray()) {
    const text = $(el).text().trim();
    if (!text || text.length > 500) continue;
    if (!$(el).children('address,footer,main,section,div,p,li,td').length) blocks.push(text);
    if ($(el).is(ownerArea) || $(el).closest(ownerArea).length || /(?:kontakt|contact|impressum|imprint)/i.test(page.pathname)) {
      for (const hit of text.matchAll(/\b(?:tel(?:efon)?|phone|mobil)\.?\s*:?\s*([+\d(][\d ()/.-]{6,34})(?!\d)/gi)) addPhone(hit[1].trim());
    }
  }
  return { blocks, phones, profiles, links:[...pages.values()].sort((a,b)=>a.priority-b.priority).slice(0,8).map(x=>x.url) };
}

// Synchronous, offline and stateless. The caller must enforce robots, DNS,
// moderation, budgets and source freshness. A profile on a named but addressless
// page is a hint only; require verified HTML on the same origin before use.
export function inspectVenuePage({body, url, type, merchant, address, phone} = {}) {
  try {
    const safe = merchantCoverageWebsite(url,'tracking');
    if (!safe || !researchUrl(new URL(safe).origin) || /(^|\.)(?:herold\.at|restaurantguru\.[a-z.]+|opentable\.[a-z.]+|openstreetmap\.org|foodora\.com|firmenabc\.at|wko\.at|gastroportal\.at|gastronomieportal\.at|preisjaeger\.at|gutschein\.at|marktguru\.at|wikidata\.org|gv\.at|nip\.io|sslip\.io|localtest\.me)$/i.test(new URL(safe).hostname)) return empty();
    const page = new URL(safe);
    const matches = nameMatcher(typeof merchant === 'string' ? merchant : merchant?.name);
    if (!matches) return empty();
    const target = addressTarget(address ?? merchant?.address,merchant?.postcode);
    const raw = phone ?? merchant?.phone;
    const digest = /^sha256:[0-9a-f]{64}$/.test(raw) ? raw : venuePhoneHash(raw);
    if (type !== 'html') {
      const text = menuText(body,type);
      if (!text) return empty();
      const lines = text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
      if (!lines.slice(0,10).some(matches)) return empty();
      const {match,conflict} = inspectAddress(lines,target,matches);
      const profiles = new Set();
      for (const line of lines) {
        const label = /^instagram\s*:\s*@?([a-z0-9._]{1,30})$/i.exec(line);
        const handle = label && instagramHandle(label[1]);
        if (handle) profiles.add(handle);
      }
      if (conflict || profiles.size > 1) return empty(true);
      return { ...empty(), addressMatch:match, instagram:[...profiles][0] || '' };
    }
    if (typeof body !== 'string' || Buffer.byteLength(body) > maxBytes || body.includes('\0') || /\.pdf$/i.test(page.pathname)) return empty();
    const evidence = htmlEvidence(body,page,matches);
    if (!evidence) return empty();
    const { blocks, phones, profiles, links } = evidence;
    const { match, conflict } = inspectAddress(blocks,target,matches);
    const phoneMatch = Boolean(digest && phones.has(digest));
    if (conflict || profiles.size > 1 || (digest && phones.size && !phoneMatch)) return empty(true);
    return { identity:match, addressMatch:match, phoneMatch, instagram:[...profiles][0] || '', links, conflict:false };
  } catch { return empty(); }
}
