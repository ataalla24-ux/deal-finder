import { load } from 'cheerio';
import { FOOD_PRODUCT, extractFoodExpiry, extractFoodOffers, foodText } from './power-food-extraction.js';

const cardSelector = 'article,.offer,.offer-card,.promotion-card,.deal-card,.lunch-card,.happy-hour-card,.aktion,.promo-card,.promo-banner,.offer-banner,.product-card';
const headings = 'h1,h2,h3,h4,h5,h6';
const inactive = 'template,noscript,nav,header,footer,[hidden],[inert],[aria-hidden="true" i],.hidden,.d-none,.inactive,.sold-out,.expired,[data-status="expired" i],[data-status="inactive" i],[data-status="sold-out" i]';
const invisible = /display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|(?:^|;)\s*opacity\s*:\s*0(?:\.0+)?\s*(?:!important\s*)?(?:;|$)/i;
const weekly = /\b(?:montags|dienstags|mittwochs|donnerstags|freitags|samstags|sonntags|werktags)\b/i;
const euros = /^(?:€\s*(\d{1,3}(?:[.,]\d{2})?)|(\d{1,3}(?:[.,]\d{2})?)\s*(?:€|EUR))$/i;
const price = text => {
  const match = euros.exec(text);
  return match && (match[1] || match[2]).replace('.', ',');
};
const value = str => typeof str === 'number' ? str : typeof str === 'string' ? Number(str.replace(',', '.')) : NaN;

function textOf(card) {
  const copy = card.clone();
  copy.find('script,style,noscript,template').remove();
  copy.find('*').prepend(' ').append(' ');
  return foodText(copy.text());
}

// Structured data can check a visible offer, never supply a missing product,
// price or period. Do not fetch a context, a product URL or an image.
function structuredOffers($, url) {
  const offers = [];
  for (const script of $('script[type="application/ld+json"]').slice(0, 8).toArray()) {
    const raw = $(script).text();
    if (raw.length > 65536) continue;
    try {
      const graph = JSON.parse(raw);
      const nodes = Array.isArray(graph) ? graph : Array.isArray(graph?.['@graph']) ? graph['@graph'] : [graph];
      for (const node of nodes.slice(0, 64)) {
        const product = node?.['@type'] === 'Product';
        const offer = product ? node.offers : node;
        if (offer?.['@type'] !== 'Offer' || (offer.url || node.url) !== url
          || (node.url && node.url !== url) || typeof node.name !== 'string'
          || (product && offer.name && offer.name !== node.name)) continue;
        offers.push({ ...offer, name: foodText(node.name) });
      }
    } catch { /* Invalid metadata cannot supply evidence. */ }
  }
  return offers;
}

// An explicit single-day validity statement on the product card. Never
// derive a year from the crawl time, a publication timestamp or "today".
export function merchantOneDay(text) {
  const match = /\b(?:nur|ausschlie(?:ß|ss)lich|g[uü]ltig) am (\d{1,2})\.\s*(\d{1,2})\.\s*(20\d{2})\b/i.exec(text);
  if (!match || text.match(/\b\d{1,2}\.\s*\d{1,2}\./g)?.length !== 1
    || /\b(?:nicht|au(?:ß|ss)er|ausgenommen|ab|bis|vom|jeden|täglich|heute|morgen|reservier\w*|bestell\w*|vorverkauf|veröffentlicht)\b/i.test(text)
    || weekly.test(text)) return null;
  const iso = match[3] + '-' + match[2].padStart(2,'0') + '-' + match[1].padStart(2,'0');
  if (!Number.isFinite(Date.parse(iso)) || !new Date(iso).toISOString().startsWith(iso)) return null;
  return { validFrom:iso, validUntil:iso, raw:match[0] };
}

function checkPeriod(offer, text, now) {
  const parsed = merchantOneDay(text) || extractFoodExpiry(text, now);
  const end = offer.validThrough || offer.priceValidUntil;
  if (offer.validThrough && offer.priceValidUntil && offer.validThrough !== offer.priceValidUntil) return null;
  const iso = date => typeof date === 'string' && /^20\d\d-\d\d-\d\d$/.test(date)
    && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date);
  if ((end != null && !iso(end)) || (offer.validFrom != null && !iso(offer.validFrom))) return null;
  // A full, printed range may be separated by a dash instead of "bis".
  const range = text.match(/\b(\d{2}\.\d{2}\.20\d\d)\s*[-–—]\s*(\d{2}\.\d{2}\.20\d\d)\b/);
  const printed = date => date.split('.').reverse().join('-');
  if (range && offer.validFrom === printed(range[1]) && end === printed(range[2])
    && (!parsed.validFrom || parsed.validFrom === offer.validFrom) && (!parsed.validUntil || parsed.validUntil === end)
    && text.match(/\d{1,2}\.\s*\d{1,2}\.\s*20\d\d/g)?.length === 2) {
    return { validFrom: offer.validFrom, validUntil: end, raw: range[0] };
  }
  if ((end && end !== parsed.validUntil) || (offer.validFrom && offer.validFrom !== parsed.validFrom)) return null;
  return { validFrom: parsed.validFrom, validUntil: parsed.validUntil, raw: parsed.raw };
}

// Normalize only a single adjacent struck-through and replacement price.
// Never combine separate products, quantities, flavours or currencies.
function comparison($, card) {
  const before = card.find('del,s');
  const current = card.find('ins,.sale-price,.new-price,.price-now');
  if (before.length !== 1 || current.length !== 1 || !before.next().is(current)
    || before.parent()[0] !== current.parent()[0]) return null;
  const between = before[0].next;
  if (between !== current[0] && (between?.type !== 'text' || between.data.trim() || between.next !== current[0])) return null;
  const old = price(textOf(before));
  const sale = price(textOf(current));
  if (!old || !sale || !(value(old) > value(sale) && value(sale) > 0)) return null;
  before.replaceWith($('<span>').text(sale + ' € statt ' + old + ' €'));
  current.remove();
  return { old, sale };
}

// Only isolate a complete, explicitly marked card. Keep the standard food,
// source, location, period and moderation checks for every extracted result.
export function merchantCards(html, source, now, reject, benefit, withdrawn) {
  const proofs = new Map();
  if (!/<(?:del|s)\b|(?:offer|promo|promotion|product|deal|lunch|happy-hour)-(?:card|banner)|\b(?:montags|dienstags|mittwochs|donnerstags|freitags|samstags|sonntags|werktags)\b|"@type"\s*:\s*"Offer"/i.test(html)) return { html, proofs };
  const $ = load(html);
  $('template').remove();
  const targets = $(cardSelector);
  if (!targets.length || targets.length > 80) return { html, proofs };
  const structured = structuredOffers($, source.url);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Vienna' }).format(now);
  const notices = $('body').clone();
  notices.find(cardSelector + ',script,style,template,noscript,nav,header,footer').remove();
  const context = foodText(notices.text());
  const blocked = withdrawn.test(context) || /\b(?:gültig|nur)\s+(?:bis|in|am|für|mit)\b|\bbis\s+\d{1,2}\./i.test(context);
  let changed = false;
  const fragments = [];
  for (const el of targets.toArray()) {
    const node = $(el);
    if (node.parents(cardSelector).length || node.find(cardSelector).length || node.find('*').length > 120) continue;
    const heading = node.find(headings);
    const name = foodText(heading.text());
    if (heading.length !== 1 || !name || name.length > 120 || !FOOD_PRODUCT.test(name)) continue;
    const card = node.clone();
    const original = textOf(card);
    if (original.length > 800 || !original.startsWith(name)) continue;
    const offers = structured.filter(o => o.name === name);
    const crossed = card.find('del,s').length;
    const image = card.find('img[alt]');
    const alt = foodText(image.attr('alt'));
    const banner = !benefit.test(original) && benefit.test(alt);
    if (!crossed && !banner && !benefit.test(original)) continue;
    if (!crossed && !banner && !offers.length && !weekly.test(original)
      && !node.is('.promo-card,.promo-banner,.offer-banner,.product-card') && !node.find('span').length) continue;
    // Leave an empty card boundary so generic fallback cannot take stale
    // fragments as another offer or stitch neighboring cards together.
    const all = node.parents().add(node).add(node.find('*'));
    const hidden = all.is(inactive) || all.filter('[style]').toArray().some(x => invisible.test($(x).attr('style')));
    node.empty();
    changed = true;
    if (hidden || withdrawn.test(original) || withdrawn.test(alt)) { reject('inactive'); continue; }
    if (blocked || /\b(?:nicht|keine?\w*|ohne gewähr|geschlossen|abgesagt)\b/i.test(original)
      || card.find('p').filter((_, x) => benefit.test($(x).text())).length > 1
      || card.find('script,style,iframe,form').length) { reject('context'); continue; }
    let text = original;
    const proof = {};
    if (crossed) {
      const pair = comparison($, card);
      if (!pair || benefit.test(alt) || original.match(/€|\bEUR\b/gi)?.length !== 2 || benefit.test(original)) { reject('benefit'); continue; }
      text = textOf(card);
      proof.comparison = pair;
      proof.original = original;
    } else if (banner) {
      // Only a named product and visible promotion label can support a
      // matching banner. Its alt cannot silently replace a visible price.
      const discount = original.match(/[−-]\s*([1-9]\d?)\s*%/);
      if (image.length !== 1 || !image.attr('src') || !discount || original.match(/%/g)?.length !== 1
        || alt !== discount[1] + ' % Rabatt auf ' + name
        || !/\b(?:aktion|angebot|happy hour|special)\b/i.test(original) || /€|\bEUR\b/i.test(original)
        || /[<>]|(?:jobs|karriere|gewinnspiel)/i.test(alt + ' ' + (image.closest('a').attr('href') || ''))) {
        reject('context'); continue;
      }
      text = alt + '. ' + original;
      proof.bannerAlt = alt;
    }
    if (offers.length) {
      const offer = offers[0];
      if (offers.length !== 1 || (offer.availability && offer.availability !== 'https://schema.org/InStock')) {
        reject('context'); continue;
      }
      if ((offer.priceCurrency && offer.priceCurrency !== 'EUR')
        || (proof.comparison && offer.price != null && value(offer.price) !== value(proof.comparison.sale))) {
        reject('benefit'); continue;
      }
      const period = checkPeriod(offer, text, now);
      if (!period || (period.validFrom && period.validUntil && period.validFrom > period.validUntil)) { reject('date'); continue; }
      if (period.validUntil && period.validUntil < today) { reject('expired'); continue; }
      proof.period = period;
    }
    // No implicit revival of a one-day offer as a recurring or undated
    // benefit. Every explicit numeric date must belong to this card's period.
    const single = merchantOneDay(text);
    if (!proof.period && single) proof.period = single;
    const dates = proof.period || extractFoodExpiry(text, now);
    const printedDates = [...text.matchAll(/\b(\d{1,2})\.\s*(\d{1,2})\.\s*(20\d\d)?/g)];
    const known = [dates.validFrom,dates.validUntil].filter(Boolean);
    if (printedDates.some(([,d,m,y]) => !known.some(iso =>
      iso.endsWith('-' + m.padStart(2,'0') + '-' + d.padStart(2,'0')) && (!y || iso.startsWith(y))))
      || (!dates.validUntil && /\b(?:bis|am|nur)\s+(?:zum\s+)?\d{1,2}\.?\s+(?:jänner|januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)\b/i.test(text))) {
      reject('date'); continue;
    }
    if (weekly.test(text)) proof.weekly = true;
    if (proofs.has(text)) { reject('duplicate'); continue; }
    proofs.set(text, proof);
    fragments.push($('<article>').text(text).prop('outerHTML'));
  }
  const extra = fragments.length ? extractFoodOffers(fragments.join(''), { ...source, selector:'article' }, { now, pageUrl:source.url }) : null;
  return { html: changed ? $.html() : html, proofs, extra };
}
