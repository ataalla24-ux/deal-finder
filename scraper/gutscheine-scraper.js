import '../sentry/instrument.mjs';
// ============================================
// FREEFINDER WIEN - GUTSCHEINE.AT SCRAPER
// Scraped aktuelle Gutscheine & Rabattcodes
// Braucht KEIN API-Key (direkt HTTP fetch)
// Output: docs/deals-pending-gutscheine.json
// ============================================

import https from 'https';
import { load } from 'cheerio';
import fs from 'fs';
import path from 'node:path';
import { pathToFileURL } from 'url';
import {openPageIntake} from './discovery-page-work.js';
import {discoveryCandidateHash,discoveryDeliveryReceipt} from './discovery-work-handoff.js';
import {discoveryReceiptKey} from './discovery-work-state.js';

// ============================================
// CONFIG
// ============================================

const PAGES_TO_SCRAPE = [
  { url: 'https://www.gutscheine.at/neue-gutscheine', name: 'Neueste' },
  { url: 'https://www.gutscheine.at/beste-gutscheine', name: 'Beste' },
  { url: 'https://www.gutscheine.at/exklusive-gutscheine', name: 'Exklusive' },
];

// Nur Shops die für Wien-User relevant sind (AT-fokussiert)
const RELEVANT_CATEGORIES = {
  // Essen & Trinken
  'hellofresh': { category: 'essen', logo: '🥗' },
  'foodora': { category: 'essen', logo: '🍔' },
  'mjam': { category: 'essen', logo: '🍕' },
  'wolt': { category: 'essen', logo: '🍔' },
  'lieferando': { category: 'essen', logo: '🍕' },
  'dominos': { category: 'essen', logo: '🍕' },
  'subway': { category: 'essen', logo: '🥪' },
  'mcdonalds': { category: 'essen', logo: '🍟' },
  'burger king': { category: 'essen', logo: '🍔' },

  // Supermärkte & Drogerie
  'billa': { category: 'supermarkt', logo: '🛒' },
  'spar': { category: 'supermarkt', logo: '🛒' },
  'hofer': { category: 'supermarkt', logo: '🛒' },
  'lidl': { category: 'supermarkt', logo: '🛒' },
  'penny': { category: 'supermarkt', logo: '🛒' },
  'bipa': { category: 'beauty', logo: '💇' },
  'dm': { category: 'beauty', logo: '💄' },
  'müller': { category: 'beauty', logo: '🧴' },
  'douglas': { category: 'beauty', logo: '💄' },
  'marionnaud': { category: 'beauty', logo: '💄' },
  'notino': { category: 'beauty', logo: '🧴' },

  // Mode & Schuhe (beliebt in AT)
  'zalando': { category: 'mode', logo: '👟' },
  'about you': { category: 'mode', logo: '👗' },
  'h&m': { category: 'mode', logo: '👕' },
  'hm': { category: 'mode', logo: '👕' },
  'c&a': { category: 'mode', logo: '👕' },
  'deichmann': { category: 'mode', logo: '👟' },
  'humanic': { category: 'mode', logo: '👟' },
  'snipes': { category: 'mode', logo: '👟' },
  'nike': { category: 'mode', logo: '👟' },
  'adidas': { category: 'mode', logo: '👟' },
  'puma': { category: 'mode', logo: '👟' },
  'kastner': { category: 'mode', logo: '👗' },
  'peek': { category: 'mode', logo: '👗' },
  'tom tailor': { category: 'mode', logo: '👕' },
  'levi': { category: 'mode', logo: '👖' },
  'emp': { category: 'mode', logo: '👕' },

  // Technik
  'mediamarkt': { category: 'technik', logo: '📺' },
  'saturn': { category: 'technik', logo: '📺' },
  'cyberport': { category: 'technik', logo: '💻' },
  'conrad': { category: 'technik', logo: '🔧' },
  'alternate': { category: 'technik', logo: '💻' },
  'samsung': { category: 'technik', logo: '📱' },
  'apple': { category: 'technik', logo: '📱' },
  'huawei': { category: 'technik', logo: '📱' },
  'medion': { category: 'technik', logo: '💻' },
  'lenovo': { category: 'technik', logo: '💻' },

  // Wohnen & Möbel
  'ikea': { category: 'shopping', logo: '🪑' },
  'xxxlutz': { category: 'shopping', logo: '🛋️' },
  'mömax': { category: 'shopping', logo: '🛋️' },
  'obi': { category: 'shopping', logo: '🔨' },

  // Reisen
  'tui': { category: 'reisen', logo: '✈️' },
  'expedia': { category: 'reisen', logo: '✈️' },
  'booking': { category: 'reisen', logo: '🏨' },
  'hofer reisen': { category: 'reisen', logo: '✈️' },
  'sixt': { category: 'reisen', logo: '🚗' },

  // Sport & Fitness
  'hervis': { category: 'fitness', logo: '🏃' },
  'intersport': { category: 'fitness', logo: '⚽' },
  'gigasport': { category: 'fitness', logo: '🏃' },

  // Bücher & Medien
  'thalia': { category: 'shopping', logo: '📚' },

  // Haustiere
  'fressnapf': { category: 'shopping', logo: '🐕' },
  'zooplus': { category: 'shopping', logo: '🐾' },

  // Amazon
  'amazon': { category: 'shopping', logo: '📦' },

  // Kaffee
  'tchibo': { category: 'kaffee', logo: '☕' },
  'nespresso': { category: 'kaffee', logo: '☕' },

  // Weitere bekannte Marken
  'asos': { category: 'mode', logo: '👗' },
  'mango': { category: 'mode', logo: '👗' },
  'zara': { category: 'mode', logo: '👗' },
  'new yorker': { category: 'mode', logo: '👕' },
  'jack & jones': { category: 'mode', logo: '👕' },
  'reebok': { category: 'mode', logo: '👟' },
  'under armour': { category: 'mode', logo: '👟' },
  'the north face': { category: 'mode', logo: '🧥' },
  'columbia': { category: 'mode', logo: '🧥' },
  'asics': { category: 'mode', logo: '👟' },
  'new balance': { category: 'mode', logo: '👟' },
  'vans': { category: 'mode', logo: '👟' },
  'converse': { category: 'mode', logo: '👟' },
  'timberland': { category: 'mode', logo: '👢' },
  'dr. martens': { category: 'mode', logo: '👢' },
  'dr martens': { category: 'mode', logo: '👢' },
  'lego': { category: 'shopping', logo: '🧱' },
  'dyson': { category: 'technik', logo: '🔌' },
  'philips': { category: 'technik', logo: '🔌' },
  'bosch': { category: 'technik', logo: '🔧' },
  'acer': { category: 'technik', logo: '💻' },
  'asus': { category: 'technik', logo: '💻' },
  'dell': { category: 'technik', logo: '💻' },
  'hp': { category: 'technik', logo: '💻' },
  'sony': { category: 'technik', logo: '🎮' },
  'xbox': { category: 'technik', logo: '🎮' },
  'playstation': { category: 'technik', logo: '🎮' },
  'nintendo': { category: 'technik', logo: '🎮' },
  'swarovski': { category: 'shopping', logo: '💎' },
  'pandora': { category: 'shopping', logo: '💍' },
  'yves rocher': { category: 'beauty', logo: '🌿' },
  'parfumdreams': { category: 'beauty', logo: '🧴' },
  'flaconi': { category: 'beauty', logo: '🧴' },
  'lookfantastic': { category: 'beauty', logo: '💄' },
  'otto': { category: 'shopping', logo: '📦' },
  'universal': { category: 'shopping', logo: '📦' },
  'quelle': { category: 'shopping', logo: '📦' },
  'bonprix': { category: 'mode', logo: '👗' },
  'about you': { category: 'mode', logo: '👗' },
  'shein': { category: 'mode', logo: '👗' },
  'temu': { category: 'shopping', logo: '📦' },
  'hellofresh': { category: 'essen', logo: '🥗' },
  'bergfreunde': { category: 'fitness', logo: '🏔️' },
  'decathlon': { category: 'fitness', logo: '🏃' },
  'costa': { category: 'reisen', logo: '🚢' },
  'ryanair': { category: 'reisen', logo: '✈️' },
  'wizz air': { category: 'reisen', logo: '✈️' },
  'flixbus': { category: 'reisen', logo: '🚌' },
  'öbb': { category: 'reisen', logo: '🚂' },
  'lampenwelt': { category: 'shopping', logo: '💡' },
  'home24': { category: 'shopping', logo: '🛋️' },
  'westwing': { category: 'shopping', logo: '🛋️' },
  'ravensburger': { category: 'shopping', logo: '🧩' },
};

// ============================================
// FETCH HTML
// ============================================

export function voucherRedirectTarget(current,location,hops) {
  const next=new URL(location,current);
  if(hops>=3||next.protocol!=='https:'||next.username||next.password||next.port
    ||next.hostname.replace(/^www\./,'')!=='gutscheine.at')throw Error('Untrusted voucher redirect');
  return next.href;
}
function fetchPage(url,hops=0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'de-AT,de;q=0.9,en;q=0.8',
      },
      timeout: 15000,
    }, res => {
      // Follow redirects
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        try {return fetchPage(voucherRedirectTarget(url,res.headers.location,hops),hops+1).then(resolve).catch(reject);}
        catch(error){return reject(error);}
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('error', reject);
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
  });
}

// ============================================
// PARSE DEALS FROM HTML
// ============================================

const HTML_ENTITIES = {
  amp: '&', apos: "'", gt: '>', lt: '<', nbsp: ' ', quot: '"',
  auml: 'ä', Auml: 'Ä', ouml: 'ö', Ouml: 'Ö', uuml: 'ü', Uuml: 'Ü', szlig: 'ß',
  euro: '€', ndash: '–', mdash: '—', hellip: '…', trade: '™', reg: '®', copy: '©',
};

function decodeCodePoint(value) {
  try {
    return Number.isInteger(value) && value >= 0 && value <= 0x10ffff
      ? String.fromCodePoint(value)
      : '';
  } catch {
    return '';
  }
}

function decodeHtml(value = '') {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex) => decodeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, decimal) => decodeCodePoint(parseInt(decimal, 10)))
    .replace(/&([a-z]+);/gi, (match, name) => HTML_ENTITIES[name] ?? match);
}

function htmlToText(fragment = '') {
  return decodeHtml(String(fragment)
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function getAttribute(tag, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`\\b${escapedName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = String(tag).match(pattern);
  return decodeHtml(match?.[1] ?? match?.[2] ?? match?.[3] ?? '');
}

function extractBalancedDiv(html, startIndex) {
  const divTag = /<\/?div\b[^>]*>/gi;
  divTag.lastIndex = startIndex;
  let depth = 0;
  let match;

  while ((match = divTag.exec(html)) !== null) {
    if (/^<div\b/i.test(match[0])) {
      if (!/\/\s*>$/.test(match[0])) depth += 1;
    } else {
      depth -= 1;
    }
    if (depth === 0) return html.slice(startIndex, divTag.lastIndex);
  }
  return '';
}

function extractVoucherCards(html) {
  const cards = [];
  const openingDiv = /<div\b[^>]*\bdata-voucher-id\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)[^>]*>/gi;
  let match;

  while ((match = openingDiv.exec(html)) !== null) {
    const className = getAttribute(match[0], 'class');
    if (!/(?:^|\s)flex-col(?:\s|$)/i.test(className) || /(?:^|\s)search-result-item(?:\s|$)/i.test(className)) continue;

    const voucherId = getAttribute(match[0], 'data-voucher-id').replace(/^voucher-id:/i, '').trim();
    if (!/^[a-z0-9_-]+$/i.test(voucherId)) continue;

    const cardHtml = extractBalancedDiv(html, match.index);
    if (!cardHtml) continue;
    cards.push({ voucherId, html: cardHtml });
    openingDiv.lastIndex = match.index + cardHtml.length;
  }
  return cards;
}

function cleanBrand(value) {
  let brand = htmlToText(value);
  for (let i = 0; i < 3; i++) {
    brand = brand
      .replace(/\s+(?:Gutscheine?|Gutscheincodes?|Logo)$/i, '')
      .replace(/\s+Österreich$/i, '')
      .trim();
  }
  return brand;
}

function extractBrand(cardHtml) {
  const images = cardHtml.match(/<img\b[^>]*>/gi) || [];
  for (const attribute of ['title', 'alt']) {
    for (const image of images) {
      const brand = cleanBrand(getAttribute(image, attribute));
      if (brand.length >= 2 && brand.length <= 80) return brand;
    }
  }
  return '';
}

function slugifyBrand(brand) {
  return brand.normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function safeGutscheineUrl(rawHref) {
  if (!rawHref) return '';
  try {
    const url = new URL(decodeHtml(rawHref), 'https://www.gutscheine.at/');
    const hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    if (!['http:', 'https:'].includes(url.protocol) || hostname !== 'gutscheine.at' || url.username || url.password || url.port) return '';
    if (url.searchParams.getAll('code').length > 1) return '';
    url.protocol = 'https:';
    return url.toString();
  } catch {
    return '';
  }
}

function buildVoucherHrefMap(html) {
  const hrefsByVoucherId = new Map();
  const quotedUrl = /(?:href\s*=\s*)?["']([^"']*\?[^"']*\bcode=([a-z0-9_-]+)[^"']*)["']/gi;
  let match;
  while ((match = quotedUrl.exec(html)) !== null) {
    const safeUrl = safeGutscheineUrl(match[1]);
    if (!safeUrl) continue;
    const code = new URL(safeUrl).searchParams.get('code');
    if (code === match[2] && !hrefsByVoucherId.has(code)) hrefsByVoucherId.set(code, safeUrl);
  }
  return hrefsByVoucherId;
}

function resolveVoucherUrl(cardHtml, voucherId, brand, hrefsByVoucherId) {
  const anchors = cardHtml.match(/<a\b[^>]*\bhref\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)[^>]*>/gi) || [];
  let generic;
  for (const anchor of anchors) {
    const safeUrl = safeGutscheineUrl(getAttribute(anchor, 'href'));
    if (!safeUrl) continue;
    const code = new URL(safeUrl).searchParams.get('code');
    if (code === voucherId) return safeUrl;
    if (!code && !generic) generic = safeUrl;
  }
  if (hrefsByVoucherId.has(voucherId)) return hrefsByVoucherId.get(voucherId);

  if (generic) return generic;
  const slug = slugifyBrand(brand);
  return slug ? `https://www.gutscheine.at/${slug}` : 'https://www.gutscheine.at/';
}

function getCategory(brand) {
  const brandLower = brand.toLocaleLowerCase('de-AT');
  if (Object.hasOwn(RELEVANT_CATEGORIES,brandLower)) return RELEVANT_CATEGORIES[brandLower];
  const match=Object.keys(RELEVANT_CATEGORIES)
    .filter(key=>key.length>=3 && brandLower.includes(key))
    .sort((a,b)=>b.length-a.length)[0];
  if (match) return RELEVANT_CATEGORIES[match];
  return { category: 'shopping', logo: '🏷️' };
}

function getOfferValue(title) {
  const percent = title.match(/(\d{1,3}(?:[,.]\d+)?)\s*%/);
  if (percent) return { amount: Number(percent[1].replace(',', '.')), unit: '%' };
  const euro = title.match(/(?:€\s*(\d{1,4}(?:[,.]\d+)?)|(\d{1,4}(?:[,.]\d+)?)\s*€)/);
  if (euro) return { amount: Number((euro[1] || euro[2]).replace(',', '.')), unit: '€' };
  return { amount: 0, unit: '' };
}

function hasConcreteVoucherSignal(title) {
  return /(?:€\s*\d{1,4}(?:[,.]\d+)?|\d{1,4}(?:[,.]\d+)?\s*(?:€|%))/.test(title)
    || /\b(?:1\s*[+&]\s*1|\d+\s+für\s+\d+|gratis|kostenlos|versandkostenfrei)\b/i.test(title);
}

function getQualityScore(title, brand, offer) {
  let score = 30;
  if (offer.unit === '%') {
    score += Math.min(offer.amount / 2, 30);
    if (offer.amount >= 50) score += 15;
  } else if (offer.unit === '€') {
    score += Math.min(offer.amount, 30);
    if (offer.amount >= 20) score += 15;
  } else if (/\b(?:gratis|kostenlos|versandkostenfrei|\d+\s+für\s+\d+)\b/i.test(title)) {
    score += 10;
  }
  if (RELEVANT_CATEGORIES[brand.toLocaleLowerCase('de-AT')]) score += 10;
  return Math.round(score);
}

function parseDeals(html, options = {}) {
  const deals = [];
  const seenVoucherIds = options.seenVoucherIds || new Set();
  const hrefsByVoucherId = buildVoucherHrefMap(html);
  const pubDate = (options.now instanceof Date ? options.now : new Date()).toISOString();

  for (const card of options.cards ?? extractVoucherCards(html)) {
    if (seenVoucherIds.has(card.voucherId)) continue;
    const brand = extractBrand(card.html);
    const titleMatch = card.html.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i);
    const title = htmlToText(titleMatch?.[1] || '');
    if (!brand || !title || !hasConcreteVoucherSignal(title)) continue;

    const expiryMatches = [...htmlToText(card.html).matchAll(/Gültig\s+bis:\s*(\d{1,2}\.\d{1,2}\.\d{4})\b/gi)];
    const expiryMatch = expiryMatches.length === 1 ? expiryMatches[0] : null;
    const expires = expiryMatch ? `Bis ${expiryMatch[1]}` : 'Siehe Website';
    const { category, logo } = getCategory(brand);
    const offer = getOfferValue(title);
    const url = resolveVoucherUrl(card.html, card.voucherId, brand, hrefsByVoucherId);

    seenVoucherIds.add(card.voucherId);
    deals.push({
      id: `gs-${card.voucherId}`,
      voucherId: card.voucherId,
      brand,
      logo,
      title: title.substring(0, 120),
      description: `${logo} ${brand}: ${title}`.substring(0, 180),
      type: 'rabatt',
      badge: 'limited',
      category,
      source: 'Gutscheine.at',
      url,
      expires,
      ...(expiryMatch && PAGES_TO_SCRAPE.some(page => page.url === options.sourceUrl) ? { evidence: { couponOfferPeriod: {
        voucherId: card.voucherId, brand, sourceUrl: options.sourceUrl, offerUrl: url,
        title: title.substring(0, 120), quote: expiryMatch[0], capturedAt: pubDate,
      } } } : {}),
      distance: 'Online / Österreich',
      hot: offer.amount >= 20 || (offer.unit === '€' && offer.amount >= 10),
      isNew: true,
      qualityScore: getQualityScore(title, brand, offer),
      pubDate,
    });
  }
  return deals;
}

// ============================================
// MAIN
// ============================================


const viennaDay = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'});
// Only the collector's own dated card is eligible. A different page, quote,
// price or other material field must keep its own delivery identity.
function datedVoucher(deal,now) {
  const c=deal?.evidence?.couponOfferPeriod;
  const match=/^Gültig\s+bis:\s*(\d{1,2})\.(\d{1,2})\.(20\d\d)$/i.exec(c?.quote||'');
  if (!match || deal.source!=='Gutscheine.at' || !/^\d+$/.test(c.voucherId) || deal.id!=='gs-'+c.voucherId
      || deal.voucherId!==c.voucherId || deal.brand!==c.brand || deal.url!==c.offerUrl || deal.title!==c.title
      || !PAGES_TO_SCRAPE.some(p=>p.url===c.sourceUrl) || deal.expires!=='Bis '+match.slice(1).join('.')
      || c.capturedAt!==deal.pubDate || !(Date.parse(c.capturedAt)<=+now)
      || deal.slackTs || deal.approvedAt || deal.pipelineLifecycle || deal.submissionId || deal.businessSubmissionId) return;
  const day=match[3]+'-'+match[2].padStart(2,'0')+'-'+match[1].padStart(2,'0');
  if (!Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10)!==day) return;
  const at=time=>({...deal,pubDate:time,evidence:{...deal.evidence,couponOfferPeriod:{...c,capturedAt:time}}});
  return {day,at,edition:discoveryCandidateHash(at(null)),page:c.sourceUrl};
}

// Changing a neighbouring voucher changes the list HTML, not this offer.
// Keep the exact, authenticated observation instead of opening a new Slack
// handoff on each scrape. Never restore an unverified retained snapshot.
function voucherHistory(work,now) {
  const latest=new Map(),rows=[];
  for (const row of work.outgoing()) {
    const proof=datedVoucher(row.deal,now),hash=discoveryCandidateHash(row.deal);
    if (!proof || row.key!==proof.page+'#offer-'+hash || hash!==discoveryCandidateHash(row.item?.deal)
        || work.store.receipts[discoveryReceiptKey(row.key,row.version)]) continue;
    rows.push({row,proof});
    const stamp=row.deal.pubDate;
    if (!latest.has(proof.edition) || Date.parse(latest.get(proof.edition))<Date.parse(stamp)) latest.set(proof.edition,stamp);
  }
  const delivered=Object.entries(work.store.receipts).filter(([token,r])=>discoveryDeliveryReceipt(token,r)
    && !r.reusedFrom && !r.verifiedCandidateHash && Date.parse(r.firstSeenAt)<=Date.parse(r.at) && Date.parse(r.at)<=+now);
  return {
    original(deal) {
      const proof=datedVoucher(deal,now);
      if (!proof) return deal;
      for (const [,r] of delivered) {
        if (r.key!==proof.page+'#offer-'+r.candidateHash || Date.parse(r.firstSeenAt)>Date.parse(deal.pubDate)) continue;
        const draft=proof.at(r.firstSeenAt);
        if (discoveryCandidateHash(draft)===r.candidateHash) return draft;
      }
      const prior=latest.get(proof.edition);
      return Date.parse(prior)<=Date.parse(deal.pubDate)?proof.at(prior):deal;
    },
    reconcile(fresh,today) {
      const selected=new Map(fresh.map(d=>[datedVoucher(d,now)?.edition,d.pubDate]));
      for (const {row,proof} of rows) {
        // Keep the original open, including its parent and exact candidate
        // hash. A concurrent Slack receipt can still settle that version.
        if (proof.day<today) work.park(row,'review-window-ended');
        else if (Date.parse(selected.get(proof.edition))>Date.parse(row.deal.pubDate))
          work.park(row,'superseded-version');
      }
    },
  };
}
function currentVoucher(deal,day) {
  const match=/^Bis (\d{1,2})\.(\d{1,2})\.(\d{4})$/i.exec(deal.expires||'');
  if(!match) return true;
  const end=match[3]+'-'+match[2].padStart(2,'0')+'-'+match[1].padStart(2,'0');
  return end>=day && Number.isFinite(Date.parse(end)) && new Date(end).toISOString().slice(0,10)===end;
}
function explicitlyEmpty(html) {
  if (/data-voucher-id|captcha|access denied|just a moment/i.test(html)) return false;
  const $ = load(html);
  $('script,style,noscript,template,[hidden],[aria-hidden=true],[style*="display:none"],[style*="display: none"]').remove();
  return $('h1,h2,h3,h4,p,div').toArray().some(element =>
    /^(?:aktuell |derzeit )?keine (?:neuen |aktuellen )?gutscheine (?:gefunden|verfügbar|vorhanden)[.!]?$/i
      .test($(element).text().trim().replace(/\s+/g,' ')));
}

async function main({root=process.cwd(),get=fetchPage,intake=openPageIntake('gutscheine',{root}),now=new Date()}={}) {
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('🏷️  GUTSCHEINE.AT SCRAPER');
  console.log(`📅 ${new Date().toLocaleString('de-AT')}`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  const outputPath = path.join(root,'docs/deals-pending-gutscheine.json');
  const today=viennaDay.format(now);
  const history=voucherHistory(intake.work,now);
  const allDeals=[], pages=[], observed=new Set();
  for (const page of PAGES_TO_SCRAPE) {
    try {
      const html = await get(page.url);
      const receipt=intake.capture(page.url,html,{url:page.url});
      const cards=extractVoucherCards(html);
      const observedAt=intake.capturedAt(page.url);
      const parsed=parseDeals(html,{cards,sourceUrl:page.url,now:observedAt?new Date(observedAt):now});
      const ids=new Set(parsed.map(d=>d.voucherId));
      const incomplete=cards.some(c=>!ids.has(c.voucherId));
      const empty=!cards.length && explicitlyEmpty(html);
      const eligible=parsed.filter(d=>currentVoucher(d,today));
      const distinct=eligible.filter(d=>!observed.has(d.voucherId)).map(history.original);
      intake.parsed(receipt,distinct,{
        ...(incomplete||(!cards.length&&!empty)?{incomplete:'media-or-evidence-missing'}:{}),
        empty:empty?'parsed-no-concrete-offer':eligible.length?'duplicate-voucher':'expired',
      });
      intake.checkpoint();
      if(!parsed.length && !empty) throw Error('Kein verlässliches Gutscheinformat erkannt');
      pages.push({url:page.url,status:incomplete?'partial':'ok',ids:[...ids]});
      for (const d of distinct) {
        observed.add(d.voucherId);
        allDeals.push(d);
      }
    } catch (error) {
      intake.check();
      pages.push({url:page.url,status:'failed',ids:[]});
      console.warn('Gutscheine.at – '+page.name+' fehlgeschlagen',error.message);
    }
  }

  const readable=pages.filter(page=>page.status!=='failed').length;
  if(!readable) {
    const warning='Gutscheine.at – 0 von '+pages.length+' Seiten lesbar, letzter Bestand unverändert und ungeprüft';
    if(process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,warning+'\n');
    throw Error(warning);
  }
  // Never restamp or stage retained candidates as new. Snapshot membership
  // is metadata on the envelope, outside the immutable offer evidence.
  const fresh=[...allDeals], retainedVoucherIds=[];
  const unavailable=pages.filter(page=>page.status!=='ok');
  if (unavailable.length && fs.existsSync(outputPath)) {
    const previous=JSON.parse(fs.readFileSync(outputPath,'utf8'));
    if(!Array.isArray(previous.deals)) throw Error('Ungültiger Gutscheinbestand');
    const seen=new Set(pages.flatMap(p=>p.ids));
    for(const old of previous.deals) {
      const id=old.voucherId;
      if(!id||seen.has(id)||old.id!=='gs-'+id||!currentVoucher(old,today)) continue;
      const owners=(previous.pages||[]).filter(p=>p.ids.includes(id)).map(p=>p.url);
      if(!owners.length && old.evidence?.couponOfferPeriod?.sourceUrl)owners.push(old.evidence.couponOfferPeriod.sourceUrl);
      const missed=unavailable.filter(p=>owners.includes(p.url));
      if(owners.length && !missed.length) continue;
      const age=+now-Date.parse(old.pubDate);
      // A dated voucher may remain as a reference through its stated end.
      // Limit undated evidence to three daily runs. Neither is deliverable.
      if (!(age >= 0) || (age > 72*3600000 && !/^Bis \d{1,2}\.\d{1,2}\.\d{4}$/i.test(old.expires || ''))) continue;
      retainedVoucherIds.push(id);
      allDeals.push(old);
      seen.add(id);
      for(const page of missed)page.ids.push(id);
    }
  }

  // Sort by quality score
  const finalDeals = allDeals
    .slice()
    .sort((a, b) => (b.qualityScore || 0) - (a.qualityScore || 0));

  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('📊 ERGEBNIS:');
  console.log(`   🔍 Seiten lesbar:   ${readable}/${PAGES_TO_SCRAPE.length}`);
  console.log(`   📦 Deals extrahiert:   ${fresh.length}`);
  console.log(`   ✅ Eindeutige Voucher: ${finalDeals.length}`);
  if (finalDeals.length > 0) {
    console.log(`   🏆 Bester Deal:        ${finalDeals[0].title}`);
  }
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');

  // Write to pending file for Slack approval
  const output = {
    lastUpdated: now.toISOString(),
    status: unavailable.length ? 'partial' : 'completed',
    pages,
    retainedUnverified: retainedVoucherIds.length,
    retainedVoucherIds,
    source: 'gutscheine.at',
    totalDeals: finalDeals.length,
    deals: finalDeals,
  };

  history.reconcile(fresh,today);
  intake.finish(fresh);
  const temporary=outputPath+'.'+process.pid+'.tmp';
  try {
    fs.writeFileSync(temporary,JSON.stringify(output,null,2),{flag:'wx'});
    fs.renameSync(temporary,outputPath);
  } finally { fs.rmSync(temporary,{force:true}); }
  console.log(`💾 ${finalDeals.length} Deals → ${outputPath}`);
  console.log('📱 Warten auf Slack-Approval...\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error('❌ Fatal:', err.message);
    process.exitCode = 1;
  });
}

export {
  buildVoucherHrefMap,
  extractVoucherCards,
  main,
  parseDeals,
  safeGutscheineUrl,
};
