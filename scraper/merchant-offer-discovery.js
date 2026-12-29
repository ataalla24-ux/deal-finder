import { foodBenefitPhrase, misleadingFoodPrice, unavailableFoodPromotion } from './merchant-benefit-signals.js';
import { validLinkPath } from './vienna-yield-links.js';
import { createHash } from 'node:crypto';
import { merchantCards, merchantOneDay } from './merchant-offer-cards.js';
import { load } from 'cheerio';
import { canonicalOfferUrl, excludedMerchantPath, merchantBenefitKind, merchantCoverageWebsite, merchantWebsite } from './vienna-merchant-discovery.js';
import { FOOD_PRODUCT, extractFoodOffers, foodText } from './power-food-extraction.js';
import { discoveryRejection } from './deal-discovery-policy.js';
import { merchantOfferHostPaused } from './source-http-policy.js';
import { merchantFailureDueAt } from './merchant-source-recovery.js';
export { canonicalOfferUrl, merchantOfferHostPaused };

const DAY = 86400000;
// Additional public pages found on the chains' Austrian sites. Only schedule
// these while a fresh Vienna directory entry and a successful website read
// agree on the brand and exact origin. Never assign all branches to a deal.
const chainPages = new Map([
  ['https://akakiko.at', [/^Akakiko$/i, '/angebot']],
  ['https://www.mcdonalds.at', [/^McDonald['’]s$/i, '/mymcdonalds']],
  ['https://www.starbucks.at', [/^Starbucks$/i, '/de/rewards', '/de/faq-rewards']],
  ['https://stroeck.at', [/^Ströck$/i, '/neuigkeiten/newsletter-abonnentinnen/']],
  ['https://zushi-market.at', [/^Zushimarket\b/i, '/aktion-app/']],
]);
function directChainPages(merchant) {
  const website = merchantCoverageWebsite(merchant.website);
  if (!website) return [];
  const origin = new URL(website).origin;
  const [name, ...paths] = chainPages.get(origin) || [];
  return name?.test(merchant.name) ? paths.map(path => origin + path) : [];
}

// Official single-venue offer pages missing from the Vienna directory. These
// compete for the same rotating slots and never create OSM records or map pins.
const perleHome = 'https://pizzeriadieperle.com/';
const perleAddress = 'Rennbahnweg 40, 1220 Wien';
const perleName = 'Pizzeria Die Perle';
const teaHome = 'https://www.teapleaseshop.com/';
const teaName = 'tea please';
const teaAddress = 'Hernalser Hauptstraße 54, 1170 Wien';
const teaTitle = 'Jeden 1. Samstag im Monat gratis Teeverkostung';
const teaTerms = 'Reservierung unter info@teapleaseshop.com August: geschlossen';
const sweetsUrl = 'https://viennasweets.com/de/offers';
export const CURATED_MERCHANT_PAGES = [{
  url: 'https://viennasweets.com/de/offers',
  name: 'Vienna Sweets & Gifts',
}, { url: perleHome, name: perleName }];

export function curatedMerchantTask(url) {
  // Tea Please already has a normal directory-homepage slot, so this is a
  // re-verification binding only; do not add another scheduled crawl task.
  if (url === teaHome || url === teaHome.slice(0, -1)) return {
    url: teaHome, curated: true, pageKind: 'homepage',
    merchant: { name: teaName, website: teaHome, sourceUrl: teaHome },
  };
  const page = CURATED_MERCHANT_PAGES.find(entry => entry.url === url);
  return page ? { url, curated: true,
    merchant: { name: page.name, website: new URL(url).origin + '/', sourceUrl: url } } : null;
}

// Bind the approved bonus-club benefit to the current original card AND
// the single operator contact. Never use an OSM lead as a premises receipt.
const coffeeHome = 'https://www.napoleon.wien/';
const coffeeId = 'merchant-web-fdedf59144b1a8e65648';
const coffeeProof = 'd7410cd18673e208bf74894ef9a44c33f7690d5fe6186c47682adf44f46dc53d';

export function isReviewedMerchantHome(deal) {
  return deal.id === coffeeId && deal.originSource === 'vienna-merchant-website'
    && deal.url === coffeeHome && deal.brand === 'Napoleon'
    && deal.pipelineLifecycle?.manualDecision === 'approved';
}

export function readMerchantHomeOffer(html, url, now) {
  if (url !== coffeeHome || typeof html !== 'string' || Buffer.byteLength(html) > 2500000) return;
  const $ = load(html);
  $('script,style,noscript,svg,template,[hidden],[inert],[aria-hidden="true"],.hidden,.d-none,.inactive,.expired').remove();
  $('[style]').filter((_, el) => /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test($(el).attr('style'))).remove();
  const address = 'Kagraner Platz 33, 1220 Wien';
  const contact = $('footer a[href="mailto:info@napoleon.wien"]');
  if (contact.length !== 1 || !spacedText(contact.parent('p')).startsWith(address)
    || (spacedText($('footer')).match(/\b\d{4}\s+Wien\b/g) || []).length !== 1) return [];
  const task = {url, pageKind:'homepage', merchant:{name:'Napoleon', website:url, sourceUrl:url, observedAt:now.toISOString()}};
  const rows = extractMerchantOfferCandidates($.html(), task, now).filter(d =>
    d.id === coffeeId && d.evidence.contentHash === coffeeProof);
  if (rows.length !== 1) return [];
  const [offer] = rows;
  const cards = $('p').filter((_, el) => spacedText($(el)) === offer.description);
  if (cards.length !== 1 || /\b(?:abgelaufen|ausgelaufen|beendet|ausgesetzt|nicht mehr|vorbei|pausiert|ausgenommen|derzeit nicht)\b/i.test(spacedText(cards.parent()))) return [];
  return [{...offer,address}];
}

const genericTitle = /Angebot\s*[–—-]\s*Details ansehen/i;
const nonProductBenefit = /(?:nicht|kein(?:e[rmns]?)?)\s+(?:mehr\s+)?(?:gratis|kostenlos|geschenkt|rabatt)|lächeln|nette[nr]? worte|von herzen geschenkt|early[ -]check[ -]in|late[ -]check[ -]out|(?:gratis|kostenlos\w*)\s*(?:wlan|wi-fi|newsletter|versand|parkplatz)|(?:newsletter|wlan|versand)\s+(?:gratis|kostenlos\w*)/i;
const benefitPattern = /\b(?:gratis|kostenlos(?:e[rmns]?)?|geschenkt)\b|\b\d+\s*\+\s*\d+|\b\d+(?:[.,]\d+)?\s*%\s*(?:rabatt|sparen|ersparnis|günstiger|billiger|discount|off|auf)\b|\b(?:rabatt|ersparnis)\s+(?:von\s+)?\d+\s*%|\d+[.,]?\d*\s*(?:euro|eur|€)?\s*statt\s*(?:€\s*)?\d+|(?:€\s*\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?\s*(?:euro|€))\s*(?:rabatt|günstiger)|\b(?:aktionspreis|vorteilspreis|sonderpreis)\b.{0,20}(?:\d|€)/i;

const tangibleBenefit = { test: text => benefitPattern.test(text) || foodBenefitPhrase(text || '', FOOD_PRODUCT) };

function merchantOfferTitle(deal) {
  const text = deal.evidence?.textSample || '';
  // Same daily rotating samples, new merchant heading. Keep the actual
  // current copy as evidence, not the previously observed description.
  if (deal.url === sweetsUrl && deal.title === 'Tägliche Gratisverkostung'
    && sweetsDailyTasting(text) && deal.address === 'Neuer Markt 8a, 1010 Wien') {
    return 'Kostenlose Verkostung täglich';
  }
  if (deal.url === sweetsUrl && deal.title === 'Kostenlose Verkostung täglich'
    && sweetsDailyTasting(text) && deal.address === 'Neuer Markt 8a, 1010 Wien') {
    return deal.title;
  }
  if (deal.url === 'https://zushi-market.at/aktion-app/' && text === zushiHeading + ' ' + zushiTerms) {
    return '10 Zushi Coins beim App-Download für einen Gratis-Softdrink (0,3 l)';
  }
  if (deal.url === 'https://viennasweets.com/de/offers' && deal.title === '3+1 Gratis Aktion'
    && /Mozartkugeln, Trüffel, karamellisierte Mandeln, fruchtige Gelees und Salzkaramell — und erhalten Sie 3\+1 GRATIS auf ausgewählte Produkte\./.test(text)) {
    return '3+1 gratis auf ausgewählte Süßwaren';
  }
  const usable = clause => typeof clause === 'string' && clause.length <= 180 && !nonProductBenefit.test(clause)
    && FOOD_PRODUCT.test(clause) && tangibleBenefit.test(clause);
  // A title without a product or benefit can be a hotel perk or navigation
  // next to unrelated menu text. Only use a self-contained original clause.
  if (usable(deal.title) && !genericTitle.test(deal.title)) return deal.title;
  const clauses = text.split(/(?<=[.!?])\s+|:\s+/);
  const match = clauses.find(usable);
  if (match && (!genericTitle.test(deal.title) || text.length <= 400)) return match;
  // A compact original loyalty card states the purchase and reward in two
  // sentences. Keep the qualifying condition in the title when present.
  if (text.length <= 280 && /stempelkarte|bei voller karte/i.test(text) && FOOD_PRODUCT.test(text)) {
    return clauses.find(clause => clause.length <= 180 && /(?:volle?r?\s+karte|stempelkarte\s+voll)/i.test(clause)
      && tangibleBenefit.test(clause) && !nonProductBenefit.test(clause)) || '';
  }
  if (deal.evidence?.extractionMethod === 'merchant-card' && !genericTitle.test(deal.title)
    && FOOD_PRODUCT.test(text) && !nonProductBenefit.test(text)
    && /\bnur\s+€\s*\d/i.test(text) && /Aktionen:/i.test(text)) return deal.title;
  return '';
}

// The daily samples must be advertised as an actual current food benefit,
// not merely as a teaser for the separate 3+1 purchase offer.
function sweetsDailyTasting(text) {
  return /^Tägliche Gratisverkostung Erst probieren, dann Lieblingssüßwaren entdecken Welche Süßwaren und Schokoladen Sie heute kostenlos probieren können, erfahren Sie direkt bei uns am Neuen Markt 8a, 1010 Wien, gegenüber der Kaisergruft\. Wir haben täglich von 10:30 bis 21:00 Uhr geöffnet\.$/u.test(text);
}

const zushiHeading = 'Holen Sie sich jetzt Ihr gratis 0,3l Softgetränk!';
const zushiTerms = 'Laden Sie sich die Zushi App herunter und wir schenken Ihnen 10 Zushi Coins (= 1 x 0,3l Softgetränk).';

// Match the exact chain normalization used by the extractor. It does not
// establish a branch, replace directory evidence or authorize any other URL.
export function merchantOfferBrandMatches(merchant,deal) {
  return merchant.name===deal.brand || (deal.brand==='Zushi Market'
    && deal.url==='https://zushi-market.at/aktion-app/' && directChainPages(merchant).includes(deal.url)
    && deal.evidence?.textSample===zushiHeading+' '+zushiTerms && deal.title===merchantOfferTitle(deal));
}
const weekday = now => new Intl.DateTimeFormat('de-AT', { weekday: 'long', timeZone: 'Europe/Vienna' }).format(now);
const unavailableOffer = /\b(?:ausverkauft|vergriffen|abgelaufen|beendet|zurückgezogen|abgesagt|pausiert|(?:aktion|angebot|happy hour) (?:ist )?(?:schon |bereits )?vorbei|gilt nicht mehr|nicht (?:mehr )?(?:erhältlich|verfügbar|gültig)|keine (?:aktuellen )?(?:angebote|aktionen))\b/i;
const conditionText = {
  app: /\bapp\b|mymcdonalds|bkapp/i,
  birthday: /geburtstag|birthday/i,
  newsletter: /newsletter/i,
  loyalty: /treue|stempel|kund(?:en|innen)(?:karte|club)|rewards?|punkte|sterne|bonus|loyalty|verwöhnpass/i,
  opening: /er(?:ö|oe)ffnung|opening/i,
  lunch: /mittag|lunch/i,
  'happy-hour': /\bhappy[-\s]?hours?\b/i,
};

// A previously observed final URL can be deeper than the normal offer links.
// Check the leaf for qualifications without treating it as a new crawl target.
function recoveredBenefitKind(value) {
  const url = new URL(value);
  const leaf = url.pathname.split('/').filter(Boolean).at(-1) || '';
  return merchantBenefitKind(value) || merchantBenefitKind(url.origin + '/' + leaf)
    || (/^treue$/i.test(leaf) ? 'loyalty' : '');
}

// For time-limited promotions keep the title, prices, hours and expiry in one
// visible card. Don't climb to a parent that might contain another promotion.
const promotionCards = 'article,.offer,.offer-card,.promotion-card,.deal-card,.lunch-card,.happy-hour-card,.aktion';
function promotionCardSelector($) {
  const marker = 'data-ff-offer-block';
  $('[' + marker + ']').removeAttr(marker);
  $('nav,footer,header').remove();
  const cards = promotionCards;
  const headings = 'h1,h2,h3,h4,h5,h6';
  const explicit = $(cards);
  // Keep the surrounding block even for a standalone paragraph. A sibling
  // can carry the expiry or a qualification that changes the benefit.
  const blocks = explicit.length ? explicit : $(headings + ',p').parent('section,div,li,main,body');
  for (const element of blocks.toArray()) {
    const block = $(element);
    if (block.parents(cards).length || block.find(cards).length || block.find(headings).length > 1
      || block.find('p').filter((_, el) => tangibleBenefit.test($(el).text())).length > 1) continue;
    block.attr(marker, '1');
  }
  return '[' + marker + ']';
}

function misleadingPeriod(deal) {
  return (!deal.validUntil && /\bbis\s+(?:(?:zum|inklusive|inkl\.)\s+)?\d{1,2}\.\s*\d{1,2}\./i.test(deal.description))
    || (deal.validFrom && deal.validUntil && deal.validFrom > deal.validUntil);
}

function misleadingPromotion(deal) {
  return misleadingPeriod(deal) || misleadingFoodPrice(deal.description || '');
}

function spacedText(node) {
  const copy = node.clone();
  copy.find('div,span,h1,h2,h3,h4,p,li,br').prepend(' ').append(' ');
  return foodText(copy.text());
}

// The price comparison and weekday are separate cells, with one active row.
// The weekend channel and the calculation footnote belong to the same table.
// Leave unsupported dates, currency and merchant locations unresolved.
function akakikoDayOffer($, now) {
  const table = $('.dow-container');
  const cards = table.find('.dow-foodbox');
  const selected = table.find('.dow-col[onclick="toMenu();"] > .dow-foodbox');
  const day = weekday(now);
  const note = table.find('.dow-asterisk');
  if (table.length !== 1 || cards.length !== 7 || selected.length !== 1
    || selected.find('.dow-foodbox-dow').text().trim() !== day || note.length !== 1
    || unavailableOffer.test(spacedText(table))) return null;
  const weekend = day === 'Samstag' || day === 'Sonntag';
  if (weekend !== Boolean(selected.closest('.dow-row-weekend').length)
      || foodText(table.find('.dow-row-weekend .dow-weekend-header').text()) !== 'Nur Online') return null;
  const cells = selected.children('.dow-foodbox-name');
  const name = foodText(cells.first().text());
  const old = cells.last().children('.dow-foodbox-oldprice');
  const previous = foodText(old.text());
  const current = foodText(cells.last().clone().children().remove().end().text()).match(/^\*\s*(\d{1,2},\d{2})$/)?.[1];
  const terms = foodText(note.text());
  if (cells.length !== 2 || old.length !== 1 || cells.last().children().length !== 1
    || !/^[\p{L} -]{3,48}$/u.test(name) || !/^\d{1,2},\d{2}$/.test(previous) || !current
    || !(Number(current.replace(',', '.')) > 0 && Number(current.replace(',', '.')) < Number(previous.replace(',', '.')))
    || !/^\*Preis inklusive [\p{L} -]{3,48} und Hauptspeise berechnet\.$/u.test(terms)) return null;
  return {
    title: day + (weekend ? ' (nur online)' : '') + ' – Gericht „' + name + '“ um ' + current + ' statt ' + previous,
    terms, original: foodText([day, name, cells.last().text(), weekend ? 'Nur Online' : '', terms].join(' ')),
  };
}

function explicitHomepageBenefit(deal) {
  const text = deal.evidence?.textSample || '';
  const price = /(?:€\s*\d{1,3}(?:[.,]\d{1,2})?|\d{1,3}(?:[.,]\d{1,2})?\s*(?:€|EUR\b|Euro\b))/i;
  // Homepages mix promotions with the ordinary menu. "Special Burger" and
  // "100 % Rindfleisch" must not turn a normal menu price into a discount.
  return foodBenefitPhrase(text, FOOD_PRODUCT) || /\b(?:gratis|kostenlos(?:e[rmns]?)?|geschenkt)\b|\b\d+\s*\+\s*\d+\b/i.test(text)
    || /(?:[-−]\s*|\b)[1-9]\d?(?:[.,]\d+)?\s*%\s*(?:rabatt|sparen|ersparnis|günstiger|billiger|discount|off|auf)\b/i.test(text)
    || (price.test(text) && /\b(?:rabatt|ersparnis|billiger|günstiger|statt|aktionspreis|sonderpreis|vorteilspreis|kombiaktion|kaffeejause|bäckerjause|mittagsaktion)\b|\bhappy\s*hour\b/i.test(text));
}

// A homepage is only eligible when it is the exact directory website already
// fetched. Do not turn a redirect, another path, or a PDF into a new offer URL.
export function canonicalHomepageUrl(value, website) {
  try {
    const page = new URL(merchantWebsite(value));
    const home = new URL(merchantWebsite(website));
    for (const url of [page, home]) {
      for (const key of [...url.searchParams.keys()]) {
        if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
      }
      url.searchParams.sort();
    }
    if (page.origin !== home.origin || page.pathname.replace(/\/$/, '') !== home.pathname.replace(/\/$/, '')
      || page.search !== home.search || excludedMerchantPath.test(decodeURIComponent(page.pathname))
      || /\.(?:pdf|jpe?g|png|webp|gif|mp4)$/i.test(page.pathname)) return '';
    return page.href;
  } catch { return ''; }
}

// Compare extracted offer evidence, not changing page decorations or crawl timestamps.
export function merchantPageObservation(row, previous) {
  const signature = value => createHash('sha256').update(JSON.stringify([
    [...(value.offerUrls || [])].sort(),
    (value.retailDeals || value.deals || value.homepageDeals || []).map(deal =>
      [deal.id, deal.evidence?.contentHash, deal.validFrom, deal.validUntil]).sort(),
  ])).digest('hex');
  const offerHash = signature(row);
  const same = previous?.status === 'ok' && offerHash === (previous.offerHash || signature(previous));
  return { offerHash, unchangedChecks: same ? Math.min(10, (Number(previous.unchangedChecks) || 0) + 1) : 0 };
}

export function merchantRevisitDays(row, homepage, now) {
  if (row?.status !== 'ok') return homepage ? 30 : 14;
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(now);
  const productive = (row.retailDeals || row.deals || row.homepageDeals || []).some(deal =>
    !deal.validUntil || String(deal.validUntil).slice(0, 10) >= today);
  const stable = Math.min(3, Math.max(0, Number(row.unchangedChecks) || 0));
  if (productive) return [2, 3, 5, 7][stable];
  if (!homepage || row.offerUrls?.length) return [3, 5, 7, 7][stable];
  return [7, 14, 21, 30][stable];
}

export function merchantPageDueAt(row, homepage, now) {
  if (row?.status !== 'ok') return merchantFailureDueAt(row, homepage);
  return Math.max((Date.parse(row.checkedAt) || 0) + merchantRevisitDays(row, homepage, now) * DAY,
    Date.parse(row.retryAt) || 0);
}

// Reserve a fifth of due slots for pages that previously produced an offer.
// Unused slots return to the ordinary oldest-due queue, including unread pages.
export function selectDueMerchantPages(ranked, state, limit, onePerHost = false, groupedHosts = new Set()) {
  const selected = [], used = new Set();
  function take(row) {
    const host = new URL(row.url).hostname.replace(/^www\./, '');
    const key = onePerHost || groupedHosts.has(host) ? host : row.url;
    if (used.has(key)) return;
    used.add(key);
    selected.push(row);
  }
  const reserved = Math.floor(limit / 5);
  for (const row of ranked) {
    if (selected.length >= reserved) break;
    const previous = state[row.url];
    if (previous?.status === 'ok' && (previous.deals?.length || previous.homepageDeals?.length || previous.retailDeals?.length)) take(row);
  }
  // Keep the productive reservation and most of the oldest-due rotation.
  // No extra slots or repeat requests for the same merchant.
  const focusLimit = Math.min(limit, selected.length + Math.floor(limit / 5));
  for (const row of ranked) {
    if (selected.length >= focusLimit) break;
    if (row.chainPage || row.benefitKind) take(row);
  }
  // Use only ordinary rotation slots after productive and benefit reservations.
  const centreLimit = Math.min(limit, selected.length + Math.floor(limit / 5));
  for (const row of ranked) {
    if (selected.length >= centreLimit) break;
    if (row.centre) take(row);
  }
  for (const row of ranked) {
    if (selected.length >= limit) break;
    take(row);
  }
  return selected;
}

// Offer pages replace homepage slots; they do not add a second request budget.
export function selectMerchantOfferPages(directory, websiteState, offerState, now, budget, powerReport = {}, curatedPages = [], centrePlan = {}) {
  const coveredUrls = new Set();
  const coveredPaths = new Set();
  function covered(value) {
    coveredUrls.add(merchantWebsite(value));
    const path = merchantCoverageWebsite(value, 'tracking');
    if (path) coveredPaths.add(path.replace(/\/$/, ''));
  }
  const blockedHosts = new Set();
  for (const source of powerReport.sources || []) {
    try {
      covered(source.url);
      for (const page of source.pages || []) covered(page.url);
      for (const [url, pause] of Object.entries(source.pageCooldowns || {})) {
        if (Date.parse(pause.nextRetryAt) > +now) covered(url);
      }
      if (Date.parse(source.cooldown?.nextRetryAt) > +now
        && ['access-denied', 'rate-limited'].includes(source.cooldown.reason)) blockedHosts.add(new URL(source.url).hostname.replace(/^www\./, ''));
    } catch { /* Invalid historic report rows cannot authorize a fetch. */ }
  }
  const byUrl = new Map();
  for (const merchant of directory.merchants || []) {
    const site = websiteState[merchant.website];
    if (!(Date.parse(merchant.observedAt) >= +now - 45 * DAY)
      || Date.parse(merchant.observedAt) > +now || site?.status !== 'ok'
      || !(Date.parse(site.checkedAt) >= +now - 45 * DAY) || Date.parse(site.checkedAt) > +now) continue;
    const direct = directChainPages(merchant);
    const extra = centrePlan.daily && centrePlan.extensions ? centrePlan.extensions(merchant,site) : new Map();
    for (const raw of new Set([...direct, ...(site.offerUrls || []), ...extra.keys()])) {
      const extension = !direct.includes(raw) && extra.get(raw);
      const url = extension && validLinkPath(extension.linkPath,raw,merchant.website)
        ? raw : canonicalOfferUrl(raw, merchant.website);
      if (!url || byUrl.has(url) || coveredUrls.has(url) || url === merchant.website
        || coveredPaths.has(url.replace(/\/$/, ''))
        || merchantOfferHostPaused(url, offerState, now) || merchantOfferHostPaused(url, websiteState, now)
        || blockedHosts.has(new URL(url).hostname.replace(/^www\./, ''))) continue;
      const previous = offerState[url];
      if (!(centrePlan.daily && previous?.status === 'ok') && merchantPageDueAt(previous, false, now) > +now) continue;
      const benefitKind = merchantBenefitKind(url);
      byUrl.set(url, { url, merchant, checkedAt: previous?.checkedAt || '',
        ...(extension ? extension : {}),
        ...(direct.includes(url) ? { chainPage: true } : {}),
        ...(benefitKind ? { benefitKind } : {}) });
    }
  }
  for (const page of curatedPages) {
    const task = curatedMerchantTask(page.url);
    if (!task) continue;
    const url = task.url;
    // Leave a newly registered directory home and its cooldown to its own collector.
    if (url === perleHome && (websiteState[url] || (directory.merchants || []).some(m =>
      merchantCoverageWebsite(m.website) === url))) continue;
    if (coveredUrls.has(url) || merchantOfferHostPaused(url, offerState, now, powerReport)
      || merchantOfferHostPaused(url, websiteState, now)) continue;
    const previous = offerState[url];
    if (merchantPageDueAt(previous, false, now) > +now) continue;
    byUrl.set(url, { ...task, checkedAt: previous?.checkedAt || '' });
  }
  for (const url of byUrl.keys()) {
    if (centrePlan.managedPath?.(url)) byUrl.delete(url);
  }
  for (const task of centrePlan.pages || []) {
    const { url } = task;
    if (byUrl.has(url) || coveredUrls.has(url) || coveredPaths.has(url.replace(/\/$/, ''))
      || merchantOfferHostPaused(url, offerState, now, powerReport)
      || merchantOfferHostPaused(url, websiteState, now)
      || merchantPageDueAt(offerState[url], false, now) > +now) continue;
    const chainPage = directChainPages(task.merchant).includes(url);
    byUrl.set(url, chainPage ? { ...task, chainPage } : task);
  }
  if (centrePlan.allowPage) {
    for (const [url, task] of byUrl) {
      if (!centrePlan.allowPage(url, task.merchant)) byUrl.delete(url);
    }
  }
  const dueAt = row => merchantPageDueAt(offerState[row.url], false, now);
  const ranked = [...byUrl.values()].sort((a, b) => dueAt(a) - dueAt(b)
    || Number(Boolean(b.curated)) - Number(Boolean(a.curated)) || a.url.localeCompare(b.url));
  if (centrePlan.daily) return ranked; // The hourly planner enforces its own shared host and path allocation.
  const limit = Math.max(0, Math.min(40, Math.floor(budget / 5)));
  return selectDueMerchantPages(centrePlan.rank ? centrePlan.rank(ranked) : ranked, offerState, limit, true);
}

// Stable aggregate categories only. Never copy a page, title or arbitrary
// rejection value into the daily counters.
function rejectionClass(reason) {
  switch (reason) {
    case 'foreign-redirect': return 'source';
    case 'missing-offer-context': return 'context';
    case 'non-vienna-location': case 'outside-vienna': case 'non-vienna-merchant-offer': return 'location';
    case 'offer-expired': return 'expired';
    case 'inactive-promotion': return 'inactive';
    case 'invalid-campaign-start': return 'date';
    case 'not-food-drink': case 'non-food-merchant-offer': case 'non-food-free-service': return 'product';
    case 'no-concrete-benefit': return 'benefit';
    default: return 'policy';
  }
}

// The opening page contains a delivery promotion, a pickup card and a
// separate business menu. Only the complete pickup card can supply terms.
function perlePickup(html) {
  const $ = load(html);
  const hidden = 'script,style,noscript,template,iframe,form,blockquote,del,s,[hidden],[inert],[aria-hidden=true i],.hidden,.d-none';
  const original = $('h3').filter((_,el)=>spacedText($(el))==='Selbstabholung');
  if (original.length !== 1 || original.parent().find(hidden).length) return;
  $(hidden).remove();
  $('[style]').filter((_,el)=>/(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\D|$))/i.test($(el).attr('style'))).remove();
  const body = spacedText($('body'));
  if (!/^Pizzeria Die Perle\s+·\s+1220 Wien\b/.test(foodText($('title').text()))
    || $('h1').length !== 1 || !/^(?:Pizzeria )?Die Perle$/i.test(spacedText($('h1')))
    || !/Rennbahnweg 40, 1\. OG links\s+1220 Wien\b/.test(body)
    || /\b(?!1220)\d{4} Wien\b/i.test(body) || unavailableOffer.test(body)
    || $('.expired,.inactive,.sold-out,[data-status="expired" i],[data-status="inactive" i],[data-status="sold-out" i]').length) return;
  const heading = $('h3').filter((_,el)=>spacedText($(el))==='Selbstabholung');
  const card = heading.parent('div,article,section');
  if (heading.length !== 1 || card.length !== 1 || card.find('h1,h2,h3,h4,h5,h6').length !== 1
    || card.find('button,input,select').length || card.closest('nav,footer,aside').length) return;
  const text = spacedText(card);
  if (text.length > 650 || !/\bPizza\b/i.test(text) || /Firmenangebot|Zustellung|Lieferung/i.test(text)) return;
  return $('<article>').append($('<p>').text(text)).prop('outerHTML');
}

// This single-location homepage has its complete offer in the opening-hours
// block and its venue in a separate footer contact. Reconstruct only the
// visible exact terms and leave the general homepage parser unchanged.
function teaTasting(html, now) {
  // The original explicitly closes for August. Do not invent a next date,
  // nor offer a currently closed recurring venue as a redeemable deal.
  if (new Intl.DateTimeFormat('en-GB', { month: 'numeric', timeZone: 'Europe/Vienna' }).format(now) === '8') return null;
  if (typeof html !== 'string' || Buffer.byteLength(html) > 2500000) return null;
  const $ = load(html);
  const hidden = 'template,noscript,[hidden],[inert],[aria-hidden=true i],.hidden,.d-none,.inactive,.expired,.sold-out,[data-status="expired" i],[data-status="inactive" i],[data-status="sold-out" i]';
  const timing = $('main #zeiten > p');
  const contact = $('footer #footerbox01 > p');
  const involved = timing.add(timing.parents()).add(timing.find('*'))
    .add(contact).add(contact.parents()).add(contact.find('*'));
  if (timing.length !== 1 || contact.length !== 1 || involved.is(hidden)
    || involved.filter('[style]').toArray().some(el => /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\D|$))/i.test($(el).attr('style')))) return null;
  const sourceText = spacedText(timing);
  const exactTiming = 'Öffnungszeiten Sonntag: geschlossen Montag: geschlossen Dienstag - Freitag: 11 Uhr – 18 Uhr Samstag: 11 Uhr - 16 Uhr ' + teaTitle + ' ' + teaTerms;
  if (sourceText !== exactTiming || timing.find('a[href="mailto:info@teapleaseshop.com"]').length !== 1) return null;
  const addressText = spacedText(contact);
  if (!/^Adresse & Telefon teapleaseshop Hernalser Hauptstraße 54 1170 Wien - Austria Tel\.: 0676 942 67 12 info@teapleaseshop\.com$/u.test(addressText)) return null;
  const page = $('body').clone();
  page.find('script,style,template,noscript,nav').remove();
  const publicCopy = spacedText(page);
  if (unavailableOffer.test(publicCopy) || /\b(?!1170)\d{4} (?:Wien|Vienna)\b/i.test(publicCopy)
    || /\b(?:derzeit|vorübergehend|aktuell) geschlossen|\bkeine Teeverkostung|\bfindet nicht statt|\bausgebucht|\bkostenpflichtig|\bnur (?:bei|nach) (?:einem )?Kauf/i.test(publicCopy)) return null;
  const footerTiming = $('footer #footerbox02 > p');
  if (footerTiming.length !== 1 || spacedText(footerTiming) !== exactTiming) return null;
  // No numerical start/end date is inferred from this recurring schedule.
  return $('<article>').append($('<h2>').text(teaTitle), $('<p>').text(teaTerms)).prop('outerHTML');
}

export function extractMerchantOfferCandidates(html, task, now, diagnostics) {
  const reject = key => {
    if (diagnostics) diagnostics[key] = Math.min(999, (Number.isSafeInteger(diagnostics[key]) ? Math.max(0, diagnostics[key]) : 0) + 1);
    return [];
  };
  const pickup = task.curated === true && task.url === perleHome;
  const tea = task.url === teaHome;
  if (tea && (task.merchant?.name !== teaName || task.merchant.website !== teaHome
    || task.linkPath || task.recoveredHomepage
    || (task.curated && task.merchant.sourceUrl !== teaHome))) return reject('source');
  if (pickup && (task.merchant?.name !== perleName || task.merchant.website !== perleHome
    || task.merchant.sourceUrl !== perleHome || task.recoveredHomepage || task.linkPath)) return reject('source');
  const homepage = task.pageKind === 'homepage' || pickup || tea;
  const recovered = task.recoveredHomepage === true;
  if (recovered && (!homepage || task.url !== task.merchant?.website || merchantCoverageWebsite(task.url) !== task.url)) return reject('source');
  if (homepage && !canonicalHomepageUrl(task.url, task.merchant?.website)) return reject('source');
  if (homepage && !pickup && !(tea && task.curated) && (!(Date.parse(task.merchant?.observedAt) >= +now - 45 * DAY)
    || Date.parse(task.merchant.observedAt) > +now)) return reject('source');
  const linked = Boolean(task.linkPath);
  if (linked && (homepage || !validLinkPath(task.linkPath,task.url,task.merchant?.website))) return reject('source');
  if (!homepage && !linked && !canonicalOfferUrl(task.url, task.merchant?.website)) return reject('source');
  const source = { name: `merchant-website:${new URL(task.url).hostname}`, brand: task.merchant.name,
    url: task.url, allowedHosts: [new URL(task.url).hostname], category: 'essen' };
  const url = new URL(task.url);
  if (task.curated && (!curatedMerchantTask(task.url) || task.merchant.sourceUrl !== task.url)) return reject('source');
  // An alternate address is read in a homepage slot, but may point directly
  // at an offer. Apply both the homepage and promotion checks in that case.
  const benefitKind = recovered ? recoveredBenefitKind(task.url) : !homepage && merchantBenefitKind(task.url);
  const promotion = recovered || linked || ['lunch', 'happy-hour', 'promotion'].includes(benefitKind)
    || (!homepage && !benefitKind && /\/(?:aktionen|(?:tages|wochen)?angebote?)(?:\.html?)?\/?$/i.test(url.pathname));
  if ((task.benefitKind && task.benefitKind !== benefitKind)
    || (task.chainPage && !directChainPages(task.merchant).includes(task.url))) return reject('source');
  // Source-specific parsers below require the exact verified original layout.
  const bespoke = task.curated || tea || ['https://akakiko.at/angebot', 'https://zushi-market.at/aktion-app/',
    'https://viennasweets.com/de/offers'].includes(task.url) || /^(?:www\.)?schmankerlbraeu\.at$/.test(url.hostname);
  const cards = bespoke ? null : merchantCards(html, source, now, reject, tangibleBenefit, unavailableOffer);
  if (cards) html = cards.html;
  let weekdayOffer;
  if (benefitKind || promotion) {
    const $ = load(html);
    if (recovered || linked) {
      // Discard the whole card when a child marks it as withdrawn. Removing
      // only an expired badge could leave a seemingly current headline.
      const inactive = $('.expired,.inactive,.sold-out,[data-status="expired" i],[data-status="inactive" i],[data-status="sold-out" i]');
      inactive.parents(promotionCards).remove();
      $('[style]').filter((_, el) => /(?:^|;)\s*opacity\s*:\s*0(?:\.0+)?\s*(?:!important\s*)?(?:;|$)/i.test($(el).attr('style'))).remove();
    }
    $('script,style,template,noscript,[hidden],[inert],[aria-hidden="true" i],.hidden,.d-none,.expired,.inactive,.sold-out,[data-status="expired" i],[data-status="inactive" i],[data-status="sold-out" i]').remove();
    $('[style]').filter((_, el) => /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test($(el).attr('style'))).remove();
    if (recovered || linked) {
      const notices = $('body').clone();
      notices.find(promotionCards).remove();
      if (unavailableOffer.test(foodText(notices.text()))) return reject('inactive');
    }
    if (task.url === 'https://akakiko.at/angebot') {
      weekdayOffer = akakikoDayOffer($, now);
      if (!weekdayOffer) return reject('context');
      source.selector = 'article';
      html = $('<article>').append($('<h2>').text(weekdayOffer.title), $('<p>').text(weekdayOffer.terms)).prop('outerHTML');
    } else if (task.url === 'https://zushi-market.at/aktion-app/') {
      // The short headline does not contain the mandatory app/coin condition.
      const heading = $('.elementor-widget-heading h1');
      const widget = heading.closest('.elementor-widget-heading');
      const terms = widget.next('.elementor-widget-text-editor');
      if (heading.length !== 1 || foodText(heading.text()) !== zushiHeading || foodText(terms.text()) !== zushiTerms
        || unavailableOffer.test(spacedText(widget.parent()))) return reject('context');
      source.brand = 'Zushi Market';
      source.selector = 'article';
      html = $('<article>').append(heading, terms).prop('outerHTML');
    } else {
      // Include the complete card when the heading names the reward while the
      // following paragraph limits it to subscribers or a particular period.
      if (promotion) source.selector = promotionCardSelector($);
      else if ($('article:has(h2),article:has(h3)').length) source.selector = 'article:has(h2),article:has(h3)';
      html = $.html();
    }
  }
  if (pickup) {
    html = perlePickup(html);
    if (!html) return reject('context');
    source.selector = 'article';
    source.address = perleAddress;
    source.locationEvidenceUrl = perleHome;
  }
  if (tea) {
    html = teaTasting(html, now);
    if (!html) return reject('context');
    source.selector = 'article';
    source.address = teaAddress;
    source.locationEvidenceUrl = teaHome;
  }
  if (task.url === sweetsUrl) {
    const $ = load(html);
    $('template,noscript,[hidden],[inert],[aria-hidden="true"],.hidden,.d-none,.expired,.inactive,.sold-out,[data-status="expired"]').remove();
    $('[style]').filter((_, el) => /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test($(el).attr('style'))).remove();
    const intro = spacedText($('main section[class*="_intro"]').first());
    if (!$('main section[class*="_intro"] > [class*="_eyebrow"]').toArray().some(el => $(el).text().trim() === 'Aktuelle Angebote')
      || unavailableOffer.test(intro)) return reject('context');
    const offerSection = $('main section[class$="_offers"]');
    if (offerSection.length !== 1) return reject('context');
    const cards = offerSection.find('article:has(h2),li:has(h2)');
    cards.each((_, el) => {
      const card = $(el);
      if (unavailableOffer.test(spacedText(card))) card.remove();
    });
    const pageNotices = $('main').clone();
    pageNotices.find('section[class$="_offers"] article, section[class$="_offers"] li, script, style').remove();
    if (unavailableOffer.test(spacedText(pageNotices))) return reject('context');
    html = $.html();
    // Bind the single venue to the current offer page, never to a directory entry.
    if ($('main h2').filter((_, el) => $(el).text().trim() === 'Unser Geschäft am Neuer Markt').length !== 1
      || $('footer address').text().trim() !== 'Neuer Markt 8a, 1010 Wien') return reject('context');
    source.selector = 'main section[class$="_offers"] article:has(h2),main section[class$="_offers"] li:has(h2)';
    source.address = 'Neuer Markt 8a, 1010 Wien';
    source.locationEvidenceUrl = task.url;
  }
  if (/^(?:www\.)?schmankerlbraeu\.at$/.test(url.hostname)
    && url.pathname === '/pages/himmlisch-guat_aktionen.html') {
    // This verified single-venue page places unrelated menu-pass teasers beside
    // the actual offer. Keep that sidebar out of the benefit and price evidence.
    const $ = load(html);
    source.selector = '#content > .customPage';
    source.offerContextSelector = '#content > h1';
    source.offerContextPattern = /^Aktionen:\s*$/i;
    source.currentOffers = true;
    const location = $('#footer').text().replace(/\s+/g, ' ');
    if (/Schmankerl-Br[aä]u/i.test(location)
      && /Landwehrstra(?:ß|ss)e 6\s*(?:\(huma eleven\))?\s*1110 Wien/.test(location)) {
      source.address = 'Landwehrstraße 6, 1110 Wien';
      source.locationEvidenceUrl = task.url;
    }
  }
  const parsed = extractFoodOffers(html, source, { now, pageUrl: task.url });
  for (const { reason } of [...parsed.rejected, ...(cards?.extra?.rejected || [])]) reject(rejectionClass(reason));
  const seen = new Set();
  return [...parsed.deals, ...(cards?.extra?.deals || [])].flatMap(deal => {
    const proof = cards?.extra?.deals.includes(deal) && cards.proofs.get(deal.description);
    if (proof) deal.evidence.merchantCard = proof;
    const period = proof?.period || merchantOneDay(deal.description);
    if (proof || period) {
      const timing = deal.evidence.offerTiming;
      if (period?.validUntil) {
        const { validFrom, validUntil, raw } = period;
        if ((deal.validFrom && deal.validFrom !== validFrom) || (deal.validUntil && deal.validUntil !== validUntil)
          || (timing.recurring && validFrom === validUntil)) return reject('date');
        if (validUntil < merchantCalendar.format(now)) return reject('expired');
        if (validFrom) deal.validFrom = validFrom;
        deal.validUntil = deal.expires = validUntil;
        deal.missingFields = deal.missingFields.filter(field => field !== 'Ablauf');
        Object.assign(timing, { kind:'end', validFrom, validUntil, matchedText:raw });
      }
      if (proof?.weekly) {
        timing.recurring = true;
        if (!deal.validUntil) timing.kind = 'recurring';
      }
    }
    if (!validMerchantWindow(deal,now)) return reject('date');
    const title = merchantOfferTitle(deal);
    if (!title || ((homepage || linked) && !explicitHomepageBenefit(deal))) return reject('benefit');
    if ((homepage || promotion || proof || pickup) && misleadingPromotion(deal)) {
      return reject(misleadingPeriod(deal) ? 'date' : 'benefit');
    }
    if ((benefitKind || promotion || proof) && unavailableOffer.test(deal.description)) return reject('inactive');
    if (conditionText[benefitKind] && !conditionText[benefitKind].test(deal.description)) return reject('conditions');
    const reason = discoveryRejection({ ...deal, title, originSource:'vienna-merchant-website' });
    if (reason) return reject(rejectionClass(reason));
    // Preserve prior IDs even when a vague heading gains a source-backed title.
    const identityTitle = task.url === sweetsUrl && sweetsDailyTasting(deal.evidence.textSample)
      ? 'Kostenlose Verkostung täglich' : deal.title;
    const identity = task.url + '|' + identityTitle + (genericTitle.test(deal.title) ? '|' + deal.evidence.contentHash : '');
    if (seen.has(identity)) return reject('duplicate');
    seen.add(identity);
    return [{ ...deal, title,
      // Same recurring benefit as the previously captured homepage row.
      // Scope was verified above and the original terms stay unchanged.
      id: tea ? 'merchant-web-52c969106a7bb100301a' : 'merchant-web-' + createHash('sha256').update(identity).digest('hex').slice(0, 20),
      source: 'Offizielle Lokal-Website', originSource: 'vienna-merchant-website',
      evidence: { ...deal.evidence, directoryLead: { name: task.merchant.name,
        website: task.merchant.website, address: task.merchant.address, sourceUrl: task.merchant.sourceUrl,
        observedAt: task.merchant.observedAt }, candidateLane: 'merchant-website-review',
        ...(task.curated ? { merchantLeadSource: 'official-offer-page' } : {}),
        ...(recovered ? { recoveredHomepage: true } : {}),
        ...(linked ? { linkPath: task.linkPath } : {}),
        ...(benefitKind ? { benefitKind } : {}),
        ...(weekdayOffer ? { weekdaySourceText: weekdayOffer.original } : {}),
        ...(homepage ? { discoveryPageKind: 'homepage' } : {}) },
    }];
  });
}

const merchantCalendar = new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Vienna' });
function validMerchantWindow(deal, now) {
  const text = deal.evidence?.textSample || '';
  const single = merchantOneDay(text);
  if (single) return deal.validFrom === single.validFrom && deal.validUntil === single.validUntil
    && single.validUntil >= merchantCalendar.format(now)
    && deal.evidence.offerTiming?.matchedText === single.raw && !deal.evidence.offerTiming?.recurring;
  // Do not turn a single-day, seasonal closing or relative notice into
  // an evergreen deal, including when a legacy page is re-staged.
  return !/\b(?:nur|ausschlie(?:ß|ss)lich|g[uü]ltig) am \d{1,2}\./i.test(text)
    && (Boolean(deal.validUntil) || !/\b(?:nur heute|heute nur|nur morgen|nur mehr heute|saisonschlu(?:ss|ß)|saisonende|am \d{1,2}\.\s*\d{1,2}\.)/i.test(text));
}

function currentDayOffer(deal, now) {
  if (!validMerchantWindow(deal,now)) return false;
  if (deal.url !== 'https://akakiko.at/angebot') return true;
  const checkedAt = Date.parse(deal.evidence?.checkedAt);
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
  return checkedAt <= +now && date.format(checkedAt) === date.format(now)
    && deal.evidence?.weekdaySourceText?.startsWith(weekday(now) + ' ');
}

function staleBenefit(deal) {
  return [deal?.title, deal?.description, deal?.evidence?.textSample].some(text =>
    typeof text === 'string' && (unavailableFoodPromotion(text) || misleadingFoodPrice(text)));
}

export function currentMerchantCandidates(state, now, websiteState = {}) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(now);
  const fresh = row => row.status === 'ok'
    && Date.parse(row.checkedAt) >= +now - 8 * DAY && Date.parse(row.checkedAt) <= +now;
  return [...Object.values(state).filter(fresh).flatMap(row => row.deals || []),
    ...Object.values(websiteState).filter(fresh).flatMap(row => row.homepageDeals || [])
      .filter(deal => deal.evidence?.discoveryPageKind === 'homepage' && isMerchantWebsiteReview(deal, now))]
    .flatMap(deal => {
      const title = merchantOfferTitle(deal);
      return title && !staleBenefit(deal) && currentDayOffer(deal, now) && !discoveryRejection(deal)
        && (!(deal.evidence?.merchantCard || deal.evidence?.linkPath || deal.url === perleHome) || isMerchantWebsiteReview(deal, now)) ? [{ ...deal, title }] : [];
    })
    .filter(deal => /^\d{4}-\d{2}-\d{2}$/.test(deal.validUntil || '')
      ? deal.validUntil >= today
      : !Number.isFinite(Date.parse(deal.validUntil)) || Date.parse(deal.validUntil) >= +now);
}

function currentCardEvidence(deal, now) {
  const e = deal.evidence;
  const text = e.textSample;
  if (deal.reviewRequired !== true || !deal.url || typeof text !== 'string'
    || text !== deal.description || e.contentHash !== createHash('sha256').update(text).digest('hex')
    || (e.offerTiming?.validUntil || '') !== (deal.validUntil || '') || (e.offerTiming?.validFrom || '') !== (deal.validFrom || '')
    || unavailableOffer.test(text) || misleadingPromotion(deal)) return false;
  if (Object.hasOwn(e, 'recoveredHomepage') && (e.recoveredHomepage !== true || e.discoveryPageKind !== 'homepage'
    || deal.url !== e.directoryLead?.website || merchantCoverageWebsite(deal.url) !== deal.url)) return false;
  if (Object.hasOwn(e, 'linkPath') && (!validLinkPath(e.linkPath,deal.url,e.directoryLead?.website)
    || e.discoveryPageKind || !text.includes(deal.title) || merchantOfferTitle(deal)!==deal.title)) return false;
  if (Object.hasOwn(e, 'merchantCard')) {
    const card = e.merchantCard;
    if (!card || typeof card !== 'object' || !text.includes(deal.title)
      || (card.bannerAlt && !text.startsWith(card.bannerAlt + '. '))
      || (card.comparison && !text.includes(card.comparison.sale + ' € statt ' + card.comparison.old + ' €'))
      || (card.period && ((card.period.validUntil || '') !== (deal.validUntil || '')
        || (card.period.validFrom || '') !== (deal.validFrom || '')))) return false;
  }
  const kind = e.recoveredHomepage ? recoveredBenefitKind(deal.url)
    : e.discoveryPageKind === 'homepage' ? '' : merchantBenefitKind(deal.url);
  if ((e.benefitKind || '') !== kind || (conditionText[kind] && !conditionText[kind].test(text))) return false;
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(now);
  return [deal.validUntil, deal.validOn].every(value => !value || (/^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value) && value >= today));
}

export function isMerchantWebsiteReview(deal, now = new Date()) {
  const evidence = deal?.evidence;
  const checked = Date.parse(evidence?.checkedAt);
  if (deal?.url === teaHome && (deal.brand !== teaName || deal.address !== teaAddress
    || deal.id !== 'merchant-web-52c969106a7bb100301a' || deal.title !== teaTitle
    || deal.description !== teaTitle + ' ' + teaTerms || !currentCardEvidence(deal, now)
    || evidence?.locationEvidenceUrl !== teaHome || evidence.discoveryPageKind !== 'homepage'
    || new Intl.DateTimeFormat('en-GB', { month: 'numeric', timeZone: 'Europe/Vienna' }).format(now) === '8')) return false;
  if (deal?.url === perleHome && (deal.brand !== perleName || deal.address !== perleAddress
    || evidence?.locationEvidenceUrl !== perleHome || evidence.discoveryPageKind !== 'homepage'
    || evidence.directoryLead?.name !== perleName || evidence.directoryLead.sourceUrl !== perleHome
    || evidence.merchantLeadSource !== 'official-offer-page' || !currentCardEvidence(deal, now))) return false;
  return deal?.originSource === 'vienna-merchant-website'
    && evidence?.source === 'official-merchant-page'
    && !staleBenefit(deal)
    && ((!Object.hasOwn(evidence, 'recoveredHomepage') && !Object.hasOwn(evidence, 'merchantCard') && !Object.hasOwn(evidence, 'linkPath')) || currentCardEvidence(deal, now))
    && evidence?.candidateLane === 'merchant-website-review' && Boolean(merchantOfferTitle(deal)) && currentDayOffer(deal, now)
    && Number.isFinite(checked) && checked <= +now && checked >= +now - 8 * DAY
    && Boolean(evidence?.discoveryPageKind === 'homepage'
      ? explicitHomepageBenefit(deal) && canonicalHomepageUrl(deal.url, evidence?.directoryLead?.website)
        && !misleadingPeriod(deal)
      : evidence?.linkPath ? (validLinkPath(evidence.linkPath,deal.url,evidence?.directoryLead?.website)
        && explicitHomepageBenefit(deal) && !misleadingPromotion(deal) && !unavailableOffer.test(deal.description))
        : canonicalOfferUrl(deal.url, evidence?.directoryLead?.website))
    && evidence?.sourceUrl === deal.url && Boolean(evidence?.textSample)
    && !discoveryRejection(deal);
}
