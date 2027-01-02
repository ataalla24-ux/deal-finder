#!/usr/bin/env node
import fs from 'fs';
import { isPublishedTwoStage, offerStart, publicOfferEnd, reviewedOffer } from './public-offer-window.mjs';
import { offerTerms } from './offer-terms.mjs';
import { reviewedRedemption } from './reviewed-redemption.mjs';
import { polishHtml } from './polish-website.mjs';
import { dealPhoto } from './deal-photos.mjs';
import { websiteDealArticle, reviewedViennaListing, needsViennaListing } from './website-deal-articles.mjs';
import { districtGuideLinks } from './blog-district-guides.mjs';
import { matchingScheduledOffer, viennaInstant } from '../scraper/explicit-offer-period.js';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INPUT_PATH = path.join(ROOT, 'docs', 'deals.json');
const MAP_PATH = path.join(ROOT, 'docs', 'deal-map-locations.json');
const OUTPUT_PATH = path.join(ROOT, 'docs', 'angebote-wien-heute.html');
const SITEMAP_PATH = path.join(ROOT, 'docs', 'sitemap.xml');
const BLOG_DIR = path.join(ROOT, 'docs', 'blog');
const EXCLUDED_CATEGORIES = new Set(['events', 'flights', 'gottesdienste', 'kirche']);
const DISTRICT_NAMES = [
  'Innere Stadt', 'Leopoldstadt', 'Landstraße', 'Wieden', 'Margareten', 'Mariahilf',
  'Neubau', 'Josefstadt', 'Alsergrund', 'Favoriten', 'Simmering', 'Meidling',
  'Hietzing', 'Penzing', 'Rudolfsheim-Fünfhaus', 'Ottakring', 'Hernals', 'Währing',
  'Döbling', 'Brigittenau', 'Floridsdorf', 'Donaustadt', 'Liesing',
];

// Exact offer bindings for confirmed locations not yet complete in the map.
const VERIFIED_LOCATIONS = new Map([
  ['meta-ig-18144035935652051', {
    url: 'https://www.instagram.com/p/DgcjRUoiKxl/',
    // https://millennium-city.at/shop/mokka-patisserie/ and /anreise/
    label: 'Millennium City, Handelskai 94–96, 1200 Wien',
  }],
  ['fc4g-1f2mc3', {
    url: 'https://join.evofitness.at/eroffnungen/',
    label: 'Ruckergasse 30, 1120 Wien · Sonnenallee 30, 1220 Wien',
  }],
  ['g2-1gbztrr', {
    url: 'https://www.gutschein.at/burger-king/1-plus-1-crispy-chicken-gratis',
    // Postcodes: https://www.tqsr.at/gastronomy/?lang=en
    label: 'Hauptbahnhof (1100 Wien) · Elterleinplatz (1170 Wien) · Prater (1020 Wien)',
  }],
  ['instagram-ai-63a9e99b112b', {
    url: 'https://www.instagram.com/p/Dg44d9KCaLn/',
    label: 'Reinprechtsdorfer Straße 74, 1050 Wien',
  }],
  ['meta-ig-18248203090316503', {
    url: 'https://www.instagram.com/p/DhdbwD5oUcY/',
    label: 'Baudißgasse 1–3, 1110 Wien (Motorcity)',
  }],
]);

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Render only balanced, standalone emphasis. Escape the whole caption
// first. Never rewrite the source or the copy bound to a photo receipt.
function conditionHtml(value) {
  const escaped = escapeHtml(value);
  const pieces = escaped.split('**');
  if (pieces.length === 1 || pieces.length % 2 === 0) return escaped;
  for (let i = 1; i < pieces.length; i += 2) {
    if (!pieces[i] || (i > 1 && !pieces[i - 1]) || pieces[i].length > 260 || /[*\r\n]|^\s|\s$/u.test(pieces[i])
      || /\S$/u.test(pieces[i - 1]) || /^(?![.,!?;:](?:\s|$))\S/u.test(pieces[i + 1])) return escaped;
    pieces[i] = '<strong>' + pieces[i] + '</strong>';
  }
  return pieces.join('');
}

function safeUrl(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.username || url.password) return '';
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch (_) {
    return '';
  }
}

function safeId(value) {
  return String(value || 'deal')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72) || 'deal';
}

function parseDate(value) {
  const timestamp = Date.parse(String(value || ''));
  return Number.isFinite(timestamp) ? new Date(timestamp) : null;
}

function formatDate(value) {
  const date = value instanceof Date ? value : parseDate(value);
  if (!date) return '';
  return new Intl.DateTimeFormat('de-AT', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/Vienna',
  }).format(date);
}

function formatExpiryDate(value) {
  const datePart = String(value || '').match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  if (!datePart) return formatDate(value);
  return new Intl.DateTimeFormat('de-AT', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${datePart}T12:00:00Z`));
}

function dateOnly(value) {
  const date = value instanceof Date ? value : parseDate(value);
  return (date || new Date()).toLocaleDateString('en-CA', { timeZone: 'Europe/Vienna' });
}

function calendarDate(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/);
  if (!match || (raw.length > 10 && !parseDate(raw))) return '';
  const date = parseDate(`${match[1]}T12:00:00Z`);
  return date && date.toISOString().slice(0, 10) === match[1] ? match[1] : '';
}

// Use the following local midnight for sorting. Noon UTC would place an
// all-day coupon ahead of an offer that actually closes that evening.
function afterDay(day) {
  const tomorrow = new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  return parseDate(viennaInstant(tomorrow, '00:00'));
}

// The committed app feed is the source of truth. A URL or a future
// expiry alone is not a publication decision. Older records without a
// lifecycle need an exact, previously reviewed listing or article match.
function websiteCandidates(feed, now, mappedAddresses) {
  const today = dateOnly(now);
  return feed.deals.flatMap(deal => {
    if (!deal?.id || deal.hidden || isFlightDeal(deal) || deal.approvalBlock
      || deal.metaGraphBlockingReason || deal.metaGraphIsRepost
      || (deal.validity?.status && !['ok', 'warning'].includes(deal.validity.status))) return [];
    const publishedTwoStage = Boolean(isPublishedTwoStage(deal, now));
    const listing = reviewedViennaListing(deal, today);
    if ((!listing && needsViennaListing(deal.id)) || (listing?.calendar && !publishedTwoStage)) return [];
    if (!publishedTwoStage) {
      if (deal.approvalPublicationMode) return [];
      const lifecycle = deal.pipelineLifecycle;
      if (lifecycle) {
        if (lifecycle.stage !== 'published' || lifecycle.manualDecision !== 'approved'
          || !(Date.parse(lifecycle.publishedAt || deal.publishedAt) <= +now)) return [];
      } else if (!listing && !websiteDealArticle(deal, BLOG_DIR, +now)) return [];
    }
    const sourceUrl = safeUrl(deal.url);
    const displayTitle = cleanTitle(deal.title, deal.brand);
    if (!sourceUrl || displayTitle.length < 8 || (Number(deal.qualityScore || 0) <= 0
      && /:[a-z0-9_+-]+:|#[^\s#]+|\.{3,}/i.test(String(deal.title || '')))) return [];
    // Only verified map points bound to this ID may supply a missing city.
    const local = deal.viennaVerified === true || mappedAddresses.has(deal.id);
    if (deal.city && !/\b(?:Wien|Vienna)\b/i.test(deal.city) && !listing && !local) return [];
    if (!isViennaDeal(deal) && !/\bWien\b/.test(listing?.location || '') && !local) return [];
    const calendar = listing?.calendar;
    const schedule = deal.expirySource === 'approved-original-schedule' ? matchingScheduledOffer(deal) : null;
    const datedBenefit = publishedTwoStage && local
      && ['gratis', 'freebie', 'bogo', 'gutschein', 'rabatt'].includes(deal.type)
      && (schedule || calendarDate(deal.validOn) || (calendarDate(deal.validFrom) && calendarDate(deal.validUntil)));
    const category = String(deal.category || '').toLowerCase();
    if (EXCLUDED_CATEGORIES.has(category) && !(category === 'events' && (calendar || datedBenefit))) return [];
    if (['info', 'event'].includes(deal.type)) return [];
    return [{ ...deal, listing, publishedTwoStage, sourceUrl, displayTitle, schedule,
      preview: Boolean(calendar || datedBenefit) }];
  });
}

function currentValidity(deal, now, listing = null) {
  const { publishedTwoStage } = deal;
  const today = dateOnly(now);
  const exactClock = ['minute', 'time', 'second'].includes(deal.expiresPrecision);
  if (exactClock && (!calendarDate(deal.expires) || !(Date.parse(deal.expires) > +now))) return null;
  const deadline = publicOfferEnd(deal);
  const continuation = deadline?.overnight && deadline.until === today;
  const calendarDays = listing?.calendar?.days;
  if (calendarDays && !calendarDays.includes(today)
      && !(continuation && calendarDays.includes(deal.validOn))) return null;
  if (deal.expirySource === 'approved-original-schedule') {
    const schedule = deal.schedule;
    if (!schedule?.days.includes(today)) return null;
    const end = schedule.endTime ? viennaInstant(today, schedule.endTime) : '';
    if (schedule.startTime && (+now < Date.parse(viennaInstant(today, schedule.startTime))
      || !end || +now >= Date.parse(end))) return null;
    return { expiryDate: end ? parseDate(end) : afterDay(today), expiryRaw: end || today,
      expiryDay: end ? '' : today, expiryLabel: schedule.literal, schedule: true };
  }
  const validOn = calendarDate(deal.validOn);
  const validFrom = calendarDate(offerStart(deal));
  const validUntil = calendarDate(deal.validUntil);
  // Invalid explicit dates cannot establish a current offer or its end date.
  if ([['validOn', validOn], ['validFrom', validFrom], ['validUntil', validUntil]]
    .some(([field, parsed]) => String(deal[field] || '').trim() && !parsed)) return null;
  if (validFrom && validFrom > today) return null;
  if (validOn && validUntil && validOn > validUntil) return null;
  // Some approved feeds retain the source-validated start in the validity
  // result without copying it to validFrom. Respect that exact machine hint.
  if (!validFrom && Array.isArray(deal.validity?.warnings)) {
    const starts = deal.validity.warnings.map(warning => {
      const match = String(warning).match(/^startet am (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/);
      return match ? calendarDate(match[1]) : '';
    });
    if (starts.some(start => start > today)) return null;
  }
  // A separately verified closing time can be earlier than the app's
  // day-level expiry. Never treat a synthetic noon stamp as a closing time.
  const closingTime = listing?.calendar?.endTimes?.[today];
  if (closingTime) {
    const closing = viennaInstant(today, closingTime);
    if (!closing || +now >= Date.parse(closing)) return null;
    const exact = deadline ? parseDate(deadline.expires) : exactClock && parseDate(deal.expires);
    const cutoff = exact && +exact < Date.parse(closing) ? exact : parseDate(closing);
    if (+cutoff <= +now || (validOn && validOn !== today) || (validUntil && validUntil < today)) return null;
    return { expiryDate: cutoff, expiryRaw: cutoff.toISOString(), expiryDay: '', expiryLabel: 'Gültig bis', exactEnd: true };
  }
  if (deadline) {
    const expiryDate = parseDate(deadline.expires);
    if (+now >= +expiryDate || (validOn && validOn !== today && !continuation)) return null;
    return { expiryDate, expiryRaw: deadline.expires, expiryDay: '', expiryLabel: 'Gültig bis',
      exactEnd: true, overnightUntil: deadline.overnight ? deadline.until : '' };
  }
  // Day-only sentinels must keep the Vienna calendar day. An explicit
  // earlier time on that same day wins, even for legacy recurring records.
  const day = validOn || validUntil;
  const end = parseDate(deal.expires);
  const earlierClock = day && end && (exactClock ? +end < +afterDay(day)
    : dateOnly(end) === day && /T\d\d:\d\d/.test(deal.expires)
      && !/T23:59:59(?:\.999)?Z$/.test(deal.expires)
      && (deal.expiryKind === 'recurring' || (!deal.expiresPrecision && !/:59:59(?:\.999)?Z$/.test(deal.expires))));
  if (earlierClock) {
    if (+now >= +end || (validOn && validOn !== today)) return null;
    return { expiryDate: end, expiryRaw: deal.expires, expiryDay: '', expiryLabel: 'Gültig bis', exactEnd: true };
  }
  if (validOn) {
    if (validOn !== today) return null;
    return { expiryDate: afterDay(validOn), expiryRaw: validOn, expiryDay: validOn, expiryLabel: 'Gültig am' };
  }
  if (validUntil) {
    if (validUntil < today || (validFrom && validFrom > validUntil)) return null;
    return { expiryDate: afterDay(validUntil), expiryRaw: validUntil, expiryDay: validUntil, expiryLabel: 'Gültig bis' };
  }
  // A legacy timestamp can survive a review that explicitly found no deadline.
  const unknownEnd = deal.expiryKind === 'unknown' || (Array.isArray(deal.validity?.warnings)
      && deal.validity.warnings.includes('kein Ablaufdatum gefunden'));
  const expiryDate = parseDate(deal.expires);
  if (/^\d{4}-\d{2}-\d{2}/.test(String(deal.expires || '')) && !calendarDate(deal.expires)) return null;
  if (!unknownEnd && /^\d{4}-\d{2}-\d{2}$/.test(deal.expires)) {
    if (deal.expires < today) return null;
    return { expiryDate: afterDay(deal.expires), expiryRaw: deal.expires, expiryDay: deal.expires, expiryLabel: 'Gültig bis' };
  }
  if (expiryDate && !unknownEnd && deal.expiresPrecision === 'day') {
    const expiryDay = calendarDate(deal.expires);
    if (!expiryDay || expiryDay < today) return null;
    return { expiryDate: afterDay(expiryDay), expiryRaw: expiryDay, expiryDay, expiryLabel: 'Gültig bis' };
  }
  if (expiryDate && expiryDate.getTime() <= now.getTime()) return null;
  if (expiryDate && !unknownEnd) {
    const sentinel = calendarDate(deal.expires) && /T23:59:59(?:\.999)?Z$/.test(deal.expires)
      && !['time', 'minute', 'second'].includes(deal.expiresPrecision);
    if (sentinel && calendarDate(deal.expires) < today) return null;
    return { expiryDate: sentinel ? afterDay(calendarDate(deal.expires)) : expiryDate,
      expiryRaw: String(deal.expires), expiryDay: '', expiryLabel: 'Gültig bis', exactEnd: !sentinel };
  }
  // Explicit publication and a passed basic check admit an unknown end. A
  // conflicting date must be resolved upstream, never disguised as open-ended.
  const hasUnresolvedDate = [deal.expires, deal.expiresOriginal, deal.expiryDisplayText, deal.end_date, deal.validity_date]
    .some(value => /\b20\d{2}\b|\b\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?\b/.test(String(value || '')));
  // Older published rows can lack the two-stage marker. Only a source-checked
  // exact match may borrow the open-ended path, never a new or conflicting date.
  const reviewedWithoutEnd = listing?.reviewThrough && !deal.expires && !validFrom
    && ['recurring', 'unknown'].includes(deal.expiryKind)
    && (!deal.pipelineLifecycle?.stage || deal.pipelineLifecycle.stage === 'published');
  if ((publishedTwoStage || reviewedWithoutEnd) && !expiryDate && !hasUnresolvedDate)
    return { expiryDate: null, expiryRaw: '', expiryDay: '', expiryLabel: 'Enddatum unbekannt', expiryUnknown: true };
  return null;
}

function isFlightDeal(deal) {
  return /^flight-/i.test(String(deal.id || '')) || Boolean(deal.flight && typeof deal.flight === 'object');
}

function isViennaDeal(deal) {
  const signal = [deal.brand, deal.title, deal.description, deal.distance, deal.location, deal.address, deal.city]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return /\bwien\b|\bvienna\b/.test(signal);
}

function typeLabel(value) {
  const labels = { gratis: 'Gratis', bogo: '1+1', rabatt: 'Rabatt', gutschein: 'Gutschein', zugabe: 'Mit Kauf' };
  return labels[String(value || '').toLowerCase()] || 'Angebot';
}

function cleanTitle(value, brand) {
  let title = String(value || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/:[a-z0-9_+-]+:/gi, ' ')
    .replace(/@[a-z0-9._]+/gi, ' ')
    .replace(/#[^\s#]+/g, ' ')
    .replace(/\.{3,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  title = title
    .replace(/\bFree$/i, 'gratis')
    .replace(/(\d)€/g, '$1 €');
  const brandText = String(brand || '').trim();
  if (brandText && title.toLocaleLowerCase('de-AT').startsWith(brandText.toLocaleLowerCase('de-AT'))) {
    title = title.slice(brandText.length).replace(/^\s*(?:in Wien)?\s*[-:–]\s*/i, '').trim();
  }
  if (title.length > 108) {
    title = `${title.slice(0, 105).replace(/\s+\S*$/, '').trim()}…`;
  }
  return title;
}

function cleanLocation(value) {
  return String(value || 'Wien')
    .replace(/Multiple locations in Vienna/gi, 'Mehrere Standorte in Wien')
    .replace(/Vienna, Austria/gi, 'Wien')
    .trim();
}

function scoreDeal(deal) {
  const type = String(deal.type || '').toLowerCase();
  return (type === 'gratis' ? 40 : type === 'bogo' ? 30 : 20)
    + (deal.hot ? 15 : 0)
    + Math.min(Number(deal.qualityScore || 0), 100) / 5
    + Math.min(Number(deal.priority || 0), 5);
}

// Replace creator names and truncated captions only for exact, reviewed matches.
const cardCopy = new Map([
  ['/blog/schueler-doener-waehringer-strasse-1090-wien.html', {
    displayTitle: 'Schüler-Döner ab 4,95 € für Follower ab 14 Uhr',
    displayLocation: 'Währinger Straße 9, 1090 Wien', districts: ['1090'],
    caveat: 'Weihnachtsaktion vom Dezember 2026. Frag vor dem Weg dorthin, ob der Schülerpreis noch gilt.',
  }],
  ['/blog/griessinger-wien-griessbrei-mini-bowls.html', {
    brand: 'Grießinger', displayTitle: 'Drei Mini-Bowls Grießbrei um 9,90 €',
    caveat: '3,30 € je Mini-Bowl im Set. Der Preis stammt aus einer Gastro-Empfehlung und ist vom Lokal unbestätigt.',
  }],
  ['/blog/vamos-doener-wien-20-prozent-schwedenplatz.html', {
    brand: 'Vamos Döner', displayTitle: '20 % Rabatt am Franz-Josefs-Kai',
  }],
  ['/blog/pizzeria-conte-pizza-2plus1-wien.html', {
    displayTitle: '2+1 Pizza bei Abholung am Wochenende bis 18 Uhr',
    displayLocation: 'Linzer Straße 95, 1140 Wien', districts: ['1140'],
  }],
  ['/blog/dcip-bistro-pizza-1plus1-wien-favoriten.html', {
    displayLocation: 'Hintschiggasse 1, 1100 Wien', districts: ['1100'],
  }],
  ['/blog/evo-fitness-wien-seestadt-ruckergasse-eroeffnung.html', {
    displayTitle: 'Bis zu zwei Gratismonate mit Mitgliedschaft',
    caveat: 'Zugang ab Eröffnung. Danach läuft der Vertrag für 64,90 € pro Monat weiter.',
  }],
  ['/blog/napoleon-gratis-kaffee-querfeld-bonusclub-wien.html', {
    type: 'gutschein', badge: 'Prämie', displayTitle: 'Kaffeeprämien im Querfeld Bonusclub',
    description: 'Für einen Standardkaffee nennt der Club 180 Punkte, für einen Spezialkaffee 270 Punkte. Schau vor dem Bestellen unter deinen persönlichen Vorteilen nach, ob du eine Prämie einlösen kannst.',
    caveat: 'Ein App-Download allein garantiert keinen Gratiskaffee.',
  }],
  ['/blog/hitomi-naschmarkt-1plus1-lachsmaki-wien.html', {
    description: 'Für die 1+1-Aktion nennt der Beitrag Lachsmaki mit sechs oder zwölf Stück. Frag vor der Bestellung, ob du die Größen mischen darfst. Auf die Peking-Enten-Rolle, die Crispy Salmon Rolle und Chili Chicken gibt es stattdessen 20 % Rabatt.',
  }],
  ['/blog/vapiano-pastalover-1plus1-wien.html', {
    caveat: 'Den Code PASTALOVER bei der Registrierung eintragen und die Prämie binnen 30 Tagen einlösen.',
  }],
]);

// The five coupons share one source URL. Only use the guide's comparison
// prices if both the specific offer and the article passed the exact match.
const nordseeTitles = new Map([
  ['power-food-fea2efd7d1c2', '1+1 Backfisch-Baguette, kalt oder heiß'],
  ['power-food-eca409ce31f3', '1+1 gebackener Alaska-Seelachs mit Beilage'],
  ['power-food-95f20390bfdc', 'Zwei Portionen Fish & Chips um 10,49 €'],
  ['power-food-9b26ff9591c7', 'Garnelenbox in Normalgröße um 7,49 €'],
  ['power-food-84e29363984e', 'Lachs vom Grill mit Beilage und 0,2 l Softdrink um 12,99 €'],
]);

function cardDetails(deal, article) {
  if (article === '/blog/nordsee-coupons-wien.html' && nordseeTitles.has(deal.id)) {
    return {
      displayTitle: nordseeTitles.get(deal.id),
      displayLocation: 'Österreich · Teilnahme der Wiener Filiale prüfen · keine Autobahnraststätten',
      description: 'Den passenden Österreich-Coupon vor der Bestellung öffnen und in der Filiale vorzeigen. Frag nach, ob genau dieser Coupon dort angenommen wird.',
    };
  }
  if (deal.id === 'meta-ig-17888338026528890' && deal.sourceUrl === 'https://www.instagram.com/reel/DhXTt53BAzu/'
      && deal.brand === '@blejmarkt' && deal.title === '10% Rabatt bei @blejmarkt' && deal.expiryDay === '2027-01-03'
      && ['-10 % auf alles', '-15 % auf Süßwaren', 'Buchengasse 74, 1100 Wien', 'www.blej.at'].every(part => deal.description?.includes(part))) {
    return { displayTitle: '10 % auf das Sortiment, 15 % auf Süßwaren',
      displayLocation: 'Buchengasse 74, 1100 Wien', districts: ['1100'] };
  }
  if (deal.id === 'power-729bbd101e30' && deal.sourceUrl === 'https://www.mediamarkt.at/de/campaign/peaq'
      && deal.expiryDay === '2026-12-31' && deal.description?.includes('teilnehmenden PEAQ-Partybox')) {
    return { displayTitle: 'Rolling-Kopfhörer beim Kauf einer PEAQ-Partybox', displayLocation: 'Verfügbarkeit für Wien bei MediaMarkt prüfen' };
  }
  if (deal.id === 'meta-ig-18092703281322808' && deal.sourceUrl === 'https://klanglichtimpark.at/faq'
      && deal.expiryDay === '2027-01-10') {
    return { brand: 'Klanglicht im Park', displayTitle: 'Freier Eintritt für Kinder bis einschließlich 5 Jahre',
      displayLocation: 'Schwarzenberggarten beim Belvedere, Wien' };
  }
  if (deal.id === 'meta-ig-18162029128518334' && deal.sourceUrl === 'https://www.instagram.com/p/DhA6m1WFJUc/'
      && deal.expiryDay === '2027-01-09' && deal.description?.includes('helloworld-restaurant.at')) {
    return { displayTitle: '20 % auf Speisen und Getränke à la carte bei Online-Reservierung' };
  }
  if (deal.id === 'meta-ig-17971980297233407' && deal.sourceUrl === 'https://www.instagram.com/p/Dg-je5Wg8zB/'
      && deal.expiryDay === '2027-01-29' && (deal.description?.includes('33 cm zum Preis der 26er') || deal.description?.includes('die große Pizza zum Preis der kleinen'))
      && deal.description.includes('Montag bis Donnerstag') && deal.description.includes('01 310 19 30')) {
    // The advertised end is a Friday. Pickup is available Mon–Thu only.
    const lastPickup = '2027-01-28';
    return { expiryDay: lastPickup, expiryRaw: lastPickup, expiryDate: afterDay(lastPickup), expiryLabel: 'Letzte Abholung am',
      description: 'Bei Abholung von Montag bis Donnerstag kostet die große Pizza so viel wie die kleine. Du kannst unter 01 310 19 30 vorbestellen. Die Aktion läuft laut Beitrag bis 29. Jänner. Da das ein Freitag ist, bleibt als letzter regulärer Abholtag der Donnerstag davor.' };
  }
  if (deal.id === 'g2-ofa4nm' && deal.sourceUrl === 'https://www.sparhamster.at/burger-king-king-des-monats/'
      && deal.expiryDay === '2026-12-31' && deal.description?.includes('die Seite nennt keine einzelne Filiale')) {
    return { displayLocation: 'Wien · teilnehmende Filialen unbestätigt' };
  }
  if (deal.id === 'benefit-centre-detail-0bfb226965abddc0' && deal.sourceUrl === 'https://wienmitte-themall.at/angebot/50-bei-deichmann/'
      && deal.expiryDay === '2026-12-31' && deal.title === 'Deichmann: bis zu 50 %') {
    return { displayTitle: 'Bis zu 50 % Rabatt in Wien Mitte The Mall',
      description: 'Der Rabatt gilt in der Deichmann-Filiale in Wien Mitte The Mall, solange der Vorrat reicht. Er lässt sich nicht mit anderen Aktionen oder Rabatten kombinieren.' };
  }
  if (article === '/blog/noodle-king-magenta-moments-fruehlingsrollen-wien.html') {
    return { caveat: 'Prüfe vor der Bestellung in Magenta Moments, ob deine Wiener Filiale teilnimmt. Der Mindestwert beträgt 10 €.' };
  }
  return cardCopy.get(article);
}

function combineVariants(deals) {
  // Keep old fragment links working when all three reviewed coffee variants
  // can be shown as one promotion. A partial or changed feed stays separate.
  const variants = deals.filter(deal => deal.article === '/blog/gratis-omv-kaffee.html');
  if (variants.length !== 3 || new Set(variants.map(deal => deal.id)).size !== 3) return deals;
  const [first, ...others] = variants;
  first.aliases = others.map(deal => deal.id);
  first.displayTitle = 'Drei VIVA Wintersorten mit jö je einmal gratis';
  first.description = 'Für jö-Mitglieder gibt es Cherry Cream Latte, Ube Coconut Latte und Double Caramel Latte jeweils einmal gratis. Öffne in der jö App den Vorteil für die gewünschte Sorte und frag vor der Bestellung, ob die Station teilnimmt.';
  return deals.filter(deal => !others.includes(deal));
}

function selectDeals(candidates, now, mappedAddresses) {
  const deals = candidates.flatMap(deal => {
    let validity = currentValidity(deal, now, deal.listing);
    if (!validity) return [];
    const appliedReview = validity.expiryUnknown ? reviewedOffer(deal, now) : null;
    if (appliedReview) validity = currentValidity({ ...deal, ...appliedReview.fields }, now);
    if (!validity) return [];
    return [{ ...deal, ...validity, ...appliedReview?.fields,
      sourceUrl: appliedReview?.sourceUrl || deal.sourceUrl }];
  })
    .map(deal => {
      const article = websiteDealArticle(deal, BLOG_DIR, now.getTime());
      deal = reviewedRedemption(deal, now);
      const review = deal.listing;
      const copy = cardDetails(deal, article);
      const terms = offerTerms(deal);
      if (review?.title) {
        const location = locationDetails(deal, mappedAddresses.get(deal.id) || []);
        const stated = viennaDistricts(review.location);
        return { ...deal, article, aliases: [], sourceUrl: safeUrl(review.sourceUrl || deal.sourceUrl),
          brand: review.brand || deal.brand, displayTitle: review.title, description: review.description,
          displayLocation: review.location, districts: stated.length ? [...new Set(stated)].sort() : location.districts,
          hasEditedDescription: true, type: review.type || terms.type,
          needsMember: review.member ?? terms.needsMember, needsApp: review.app ?? terms.needsApp,
          paid: review.paid ?? terms.paid, withPurchase: review.purchase ?? terms.withPurchase };
      }
      return { ...deal, ...locationDetails(deal, mappedAddresses.get(deal.id) || []),
        type: terms.type, paid: terms.paid, needsApp: terms.needsApp, needsMember: terms.needsMember, withPurchase: terms.withPurchase, article, aliases: [], caveat: '', badge: '', ...copy,
        hasEditedDescription: Boolean(copy?.description) };
    })
    .filter(deal => !deal.expiryDate || deal.expiryDate > now);
  return combineVariants(deals).sort((left, right) => scoreDeal(right) - scoreDeal(left)
    || (left.expiryDate?.getTime() ?? Infinity) - (right.expiryDate?.getTime() ?? Infinity));
}

function icon(name) {
  return `<img class="deal-icon" src="/assets/deal-icons/${name}.svg" alt="" width="18" height="18" aria-hidden="true">`;
}

function viennaDistricts(location) {
  // Vienna can use a delivery-specific last digit, e.g. 1232 in Liesing.
  return [...String(location || '').matchAll(/\b(1(?:0[1-9]|1\d|2[0-3]))\d\s+(?:Wien|Vienna)\b/gi)]
    .map(match => `${match[1]}0`);
}

function mapAddressesByDeal(locations) {
  const byDeal = new Map();
  for (const point of locations) {
    if (!point?.source || !(point.confidence >= 0.95) || !viennaDistricts(point.address).length) continue;
    for (const id of Array.isArray(point.dealIds) ? point.dealIds : []) {
      if (!byDeal.has(id)) byDeal.set(id, new Set());
      byDeal.get(id).add(point.address);
    }
  }
  return byDeal;
}

function locationDetails(deal, mapped) {
  const verified = VERIFIED_LOCATIONS.get(deal.id);
  if (verified?.url === deal.sourceUrl) {
    return { displayLocation: verified.label, districts: [...new Set(viennaDistricts(verified.label))].sort() };
  }

  const direct = [deal.address, deal.distance, deal.location].filter(Boolean);
  const districtCodes = [...new Set(direct.flatMap(viennaDistricts))];
  const fallback = cleanLocation(deal.distance || deal.location || deal.address || 'Wien');
  const conditional = /teilnehmend|in der App prüfen/i.test(fallback);
  const multiple = /mehrere|verschiedene|alle (?:Filialen|Standorte)|österreichweit/i.test(fallback);
  // Do not infer extra branches when an offer already identifies a district.
  const addresses = [...mapped].filter(address => !districtCodes.length || multiple
    || viennaDistricts(address).every(code => districtCodes.includes(code)));
  const explicit = [deal.address, deal.distance].find(value => viennaDistricts(value).length);
  const displayLocation = conditional || (multiple && !explicit) ? fallback
    : cleanLocation(explicit || (addresses.length === 1 ? addresses[0] : direct.find(value => viennaDistricts(value).length) || fallback));
  return {
    displayLocation,
    districts: [...new Set([...districtCodes, ...addresses.flatMap(viennaDistricts)])].sort(),
  };
}

function localLogo(deal) {
  try {
    const url = new URL(deal.logoUrl || '', 'https://freefinder.at');
    if (url.origin !== 'https://freefinder.at' || !/^\/assets\/brand-logos\/[a-z0-9-]+\.(png|webp|jpg|svg)$/i.test(url.pathname)) return '';
    return fs.existsSync(path.join(ROOT, 'docs', url.pathname)) ? url.pathname : '';
  } catch (_) {
    return '';
  }
}

function displayDescription(deal) {
  const description = String(deal.description || '').trim();
  // The restaurant's winter schedule overrides the coupon site's regular hours.
  if (deal.id === 'g2-sfff19' && deal.expiryDay === '2026-12-31'
      && deal.sourceUrl === 'https://www.gutschein.at/alleewirt/1-plus-1-schnitzel-gratis') {
    return description.replace('warme Küche bis 19:30 Uhr.', 'laut Lokal im Winter warme Küche bis 18:30 Uhr. Gutscheineinlösung bei der Silvesterparty vorab klären.');
  }
  const caption = String(deal.metaGraphCaption || '').trim();
  const mojibake = /Ã[\u0080-\u00bf]|â[\u0080-\u00bf]|ð[\u0080-\u00bf]/;
  const verification = deal.postVerification;
  return mojibake.test(description) && caption && !mojibake.test(caption)
    && deal.metaGraphVerified === true && deal.metaGraphAccepted === true
    && verification?.status === 'verified-meta-graph'
    && safeUrl(verification.originalPostUrl) === deal.sourceUrl
    ? caption : description;
}

// Calendar-day filter. Unknown end dates are never inferred from an
// internal review. Fail closed on weekday wording we have not classified.
function eligibleDays(deal) {
  if (deal.expiryUnknown || !deal.expiryDate) return '';
  const text = [deal.displayTitle,deal.description].join(' ');
  if (/montag bis donnerstag/i.test(text)) return '1234';
  if (/montag bis samstag/i.test(text)) return '123456';
  if (/freitag und samstag/i.test(text)) return '56';
  if (/samstags und sonntags/i.test(text)) return '60';
  if (/donnerstags/i.test(text)) return '4';
  if (/(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|wochenende|(?<![\p{L}\p{M}\p{N}])(?:mo|di|mi|do|fr|sa|so)[-–])/iu.test(text)) return '';
  return '0123456';
}

function renderDealCard(deal, index, now) {
  const id = `deal-${safeId(deal.id || `${deal.brand}-${deal.title}`)}`;
  const type = ['gratis', 'bogo', 'rabatt', 'gutschein', 'zugabe'].includes(deal.type) ? deal.type : 'angebot';
  const logo = localLogo(deal);
  const photo = dealPhoto(deal);
  const initials = String(deal.brand || 'FF').split(/\s+/).filter(Boolean).slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase('de-AT');
  const description = displayDescription(deal)
    .replace(/(?:\s+#[\p{L}\p{M}\d_]+){2,}\s*$/u, '')
    .replace(/\s+Serviervorschlag\.?$/i, '').trim();
  const { article } = deal;
  const domain = new URL(deal.sourceUrl).hostname.replace(/^www\./, '');
  const sourceLabel = `Zur Quelle · ${domain}`;
  const published = parseDate(deal.pipelineLifecycle?.publishedAt || deal.publishedAt);
  const added = deal.expiryUnknown && published && published <= now ? ` · Bei FreeFinder seit ${formatDate(published)}` : '';
  const location = /^(?:k\.?\s?a\.?|n\/a|unknown)$/i.test(deal.displayLocation) ? 'Standort beim Anbieter prüfen' : deal.displayLocation;
  const pendingFields = deal.publishedTwoStage && deal.enrichmentPending === true && Array.isArray(deal.enrichmentFields)
    ? deal.enrichmentFields : [];
  const notices = [pendingFields.includes('description') && !deal.hasEditedDescription ? 'Details werden ergänzt' : '',
    pendingFields.includes('map') && /^Wien$/i.test(location.trim())
      ? 'Standort folgt' : ''].filter(Boolean);
  const conditions = pendingFields.includes('description') ? description.replace(/^Details werden ergänzt\.\s*/i, '') : description;
  const review = deal.listing?.reviewThrough;
  const expiryAttribute = deal.expiryUnknown ? ' data-expiry-unknown="true"' + (review ? ` data-review-through="${review}"` : '')
    : ` data-expiry="${deal.expiryDate.getTime()}"${deal.expiryDay ? ` data-expiry-day="${deal.expiryDay}"` : ''}`;
  const days = deal.listing?.calendar?.days;
  const validDays = days && deal.overnightUntil ? [...new Set([...days, deal.overnightUntil])] : days;
  const datesAttribute = validDays ? ` data-valid-days="${validDays.join(' ')}"` : '';
  const validityText = deal.expiryUnknown || deal.schedule ? escapeHtml(deal.expiryLabel + added)
    : deal.exactEnd
      ? `Gültig bis <time datetime="${deal.expiryDate.toISOString()}">${formatDate(deal.expiryDate)}, ${deal.expiryDate.toLocaleTimeString('de-AT', { timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit' })} Uhr</time>`
    : `${escapeHtml(deal.expiryLabel)} <time datetime="${escapeHtml(calendarDate(deal.expiryRaw) || deal.expiryDate.toISOString())}">${escapeHtml(formatExpiryDate(deal.expiryRaw))}</time>`;
  return `
        <article class="live-deal-card" id="${escapeHtml(id)}" data-type="${type}" data-districts="${deal.districts.join(' ')}" data-order="${index}"${expiryAttribute}${datesAttribute} data-days="${eligibleDays(deal)}" data-paid="${deal.paid}" data-app="${deal.needsApp}" data-member="${deal.needsMember}" data-purchase="${deal.withPurchase}">
          ${deal.aliases.map(alias => `<span id="deal-${safeId(alias)}" aria-hidden="true"></span>`).join('')}<div class="deal-card-top${photo ? ' has-photo' : ''}">
            ${photo ? `<picture class="deal-photo"><img src="${photo.src}" srcset="${photo.srcset}" sizes="(max-width: 680px) calc(100vw - 40px), (max-width: 950px) calc((100vw - 66px) / 2), 360px" alt="${escapeHtml(photo.alt)}" width="${photo.width}" height="${photo.height}" loading="lazy" decoding="async"></picture>` : `<span class="deal-brand-image" aria-hidden="true">${logo ? `<img src="${escapeHtml(logo)}" alt="" width="52" height="52" loading="lazy">` : `<span>${escapeHtml(initials)}</span>`}</span>`}
            <div class="deal-card-heading">
              <div class="deal-card-badges"><span class="deal-type">${escapeHtml(deal.badge || typeLabel(deal.type))}</span>${notices.map(notice => `<span class="deal-type deal-enrichment-status">${escapeHtml(notice)}</span>`).join('')}${photo && logo ? `<img class="deal-merchant-logo" src="${escapeHtml(logo)}" alt="" width="28" height="28" loading="lazy">` : ''}</div>
              <p class="live-deal-brand">${escapeHtml(deal.brand || 'Anbieter')}</p>
              <h3>${escapeHtml(deal.displayTitle || 'Aktuelles Angebot')}</h3>
            </div>
          </div>
          <div class="deal-facts">
            <p class="live-deal-location">${icon('map-pin')}<span>${escapeHtml(location)}</span></p>
            <p>${icon('calendar-days')}<span>${validityText}</span></p>
            ${deal.caveat ? `<p><strong>${escapeHtml(deal.caveat)}</strong></p>` : ''}
          </div>
          ${conditions ? `<details class="deal-conditions"><summary>Details &amp; Bedingungen</summary><p>${conditionHtml(conditions)}</p></details>` : ''}
          <div class="live-deal-actions">
            <a class="live-deal-source" href="${escapeHtml(deal.sourceUrl)}" rel="noopener" data-track="deal_outbound" data-deal-brand="${escapeHtml(deal.brand || '')}" aria-label="${escapeHtml(sourceLabel)} · ${escapeHtml(deal.displayTitle)}"><span>${escapeHtml(sourceLabel)}</span>${icon('arrow-up-right')}</a>
            ${article ? `<a class="live-deal-article" href="${article}" aria-label="Einlöseguide lesen: ${escapeHtml(deal.displayTitle || deal.brand || 'Angebot')}">Einlöseguide lesen</a>` : ''}
          </div>
        </article>`;
}

// Dated previews are separate from current results, filters and the ItemList.
function renderUpcoming(candidates, now) {
  const today = dateOnly(now);
  const items = candidates.flatMap(deal => {
    if (!deal.preview || !deal.publishedTwoStage || currentValidity(deal, now, deal.listing)) return [];
    const calendar = deal.listing?.calendar;
    // Keep multi-day campaigns separate from single dates. Do not infer a
    // preview from an end date, a review date or an ambiguous range.
    const single = calendarDate(deal.validOn);
    const first = calendarDate(deal.validFrom);
    if (!calendar && single && first && single !== first) return [];
    const days = calendar?.days || deal.schedule?.days || [single || first];
    const clock = deal.schedule?.startTime || '00:00';
    const day = days.find(date => date >= today && Date.parse(viennaInstant(date, clock)) > +now);
    if (!day) return [];
    const start = new Date(viennaInstant(day, clock));
    const validity = currentValidity(deal, start, deal.listing);
    if (!validity?.expiryDate) return [];
    const label = calendar?.label || ((single || deal.schedule ? '' : 'Ab ') + formatDate(start)
      + (deal.schedule?.startTime ? ' · ' + clock + ' Uhr' : ''));
    const title = calendar?.title || deal.displayTitle;
    const note = calendar?.note || [deal.brand, deal.address || deal.location || deal.distance].filter(Boolean).join(' · ');
    const url = safeUrl(deal.listing?.sourceUrl || deal.url);
    if (!url) return [];
    const end = validity.overnightUntil ? +validity.expiryDate : Math.min(+afterDay(day), +validity.expiryDate);
    return [{ day, html: `<a data-calendar-end="${end}" id="termin-${safeId(deal.id)}" href="${escapeHtml(url)}" rel="noopener" data-track="deal_outbound" data-deal-brand="${escapeHtml(deal.brand)}"><span>${escapeHtml(label)}<strong>${escapeHtml(title)}</strong>${escapeHtml(note)}</span>${icon('chevron-right')}</a>` }];
  }).sort((a,b) => a.day.localeCompare(b.day));
  if (!items.length) return '';
  return `<section class="deals-guides" id="termine" aria-labelledby="terminTitle">
      <div class="deals-width">
        <div class="deals-guides-heading"><p class="eyebrow">Demnächst in Wien</p><h2 id="terminTitle">Wiener Termine zum Vormerken</h2></div>
        <nav aria-labelledby="terminTitle">${items.map(row => row.html).join('\n          ')}</nav>
      </div>
    </section>`;
}

function renderPage(feed, deals, now, upcoming, modified) {
  const yearEnd = +now >= Date.parse('2026-12-31T00:00:00+01:00')
    && +now < Date.parse('2027-01-01T20:30:00+01:00');
  const weekendFile = path.join(BLOG_DIR, 'gratis-wien-wochenende.html');
  const weekendHtml = fs.existsSync(weekendFile) ? fs.readFileSync(weekendFile, 'utf8') : '';
  const weekendEnd = weekendHtml.match(/<main\b[^>]*data-deal-expires="([^"]+)"/)?.[1];
  const weekend = Date.parse(weekendEnd) >= now.getTime() && !/\bnoindex\b|<body[^>]*deal-is-expired/.test(weekendHtml)
    ? `href="/blog/gratis-wien-wochenende.html" data-weekend-end="${escapeHtml(weekendEnd)}">Gratis in Wien am Wochenende`
    : 'href="/blog/kostenlose-freizeitangebote-wien.html">Kostenlose Ausflüge in Wien';
  const updated = parseDate(feed.lastUpdated) || now;
  const itemList = deals.map((deal, index) => ({
    '@type': 'ListItem',
    position: index + 1,
    name: `${deal.brand || 'Anbieter'}: ${deal.displayTitle || 'Angebot'}`,
    url: `https://freefinder.at/angebote-wien-heute.html#deal-${safeId(deal.id || `${deal.brand}-${deal.title}`)}`,
  }));
  const structuredData = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        name: 'Aktuelle Angebote in Wien: Gratis, 1+1 & Gutscheine',
        url: 'https://freefinder.at/angebote-wien-heute.html',
        description: 'Wiener Angebote nach Bezirk und Frist vergleichen. Sieh, wann du einen Gutschein brauchst, was du kaufen musst und wo du die Quelle findest.',
        inLanguage: 'de-AT',
        dateModified: modified,
        mainEntity: { '@type': 'ItemList', numberOfItems: deals.length, itemListElement: itemList },
        isPartOf: { '@type': 'WebSite', name: 'FreeFinder', url: 'https://freefinder.at/' },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'FreeFinder', item: 'https://freefinder.at/' },
          { '@type': 'ListItem', position: 2, name: 'Aktuelle Wien-Deals', item: 'https://freefinder.at/angebote-wien-heute.html' },
        ],
      },
    ],
  };
  const cards = deals.length ? deals.map((deal, index) => renderDealCard(deal, index, now)).join('') : '<p class="empty-deals">Aktuell gibt es hier keine passenden freigegebenen Angebote. Weitere Wien-Tipps findest du im <a href="/blog/">Blog</a>.</p>';
  const districts = [...new Set(deals.flatMap(deal => deal.districts))].sort();
  const types = [['all', 'Alle'], ['gratis', 'Gratis'], ['bogo', '1+1'], ['rabatt', 'Rabatte'],
    ['gutschein', 'Gutscheine &amp; Prämien'], ['zugabe', 'Zugaben']];
  const filters = types.map(([type, label]) => {
    const count = type === 'all' ? deals.length : deals.filter(deal => deal.type === type).length;
    return `<button type="button" data-deal-type="${type}" aria-pressed="${type === 'all'}" aria-controls="dealGrid"${!count && type !== 'all' ? ' disabled' : ''}>${label}<span>${count}</span></button>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="de-AT">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Aktuelle Angebote in Wien: Gratis, 1+1 &amp; Gutscheine | FreeFinder</title>
  <meta name="description" content="Wiener Angebote nach Bezirk und Frist vergleichen. Sieh, wann du einen Gutschein brauchst, was du kaufen musst und wo du die Quelle findest.">
  <meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1">
  <link rel="canonical" href="https://freefinder.at/angebote-wien-heute.html">
  <meta property="og:title" content="Aktuelle Angebote in Wien: Gratis, 1+1 &amp; Gutscheine">
  <meta property="og:description" content="Wiener Angebote nach Bezirk und Frist vergleichen. Sieh, wann du einen Gutschein brauchst, was du kaufen musst und wo du die Quelle findest.">
  <meta property="og:image" content="https://freefinder.at/og-preview-stores.png">
  <meta property="og:url" content="https://freefinder.at/angebote-wien-heute.html">
  <meta property="og:type" content="website">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" href="/icon-192.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="preload" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@600;700;800&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" as="style">
  <link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@600;700;800&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" media="print" onload="this.media='all'">
  <noscript><link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:wght@600;700;800&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet"></noscript>
  <link rel="stylesheet" href="/consent.css?v=5">
  <link rel="stylesheet" href="/blog/blog.css">
  <link rel="stylesheet" href="/deals.css?v=9">
  <script defer src="/deals.js?v=12"></script>${yearEnd ? '<script defer src="/jahreswechsel.js"></script>' : ''}
  <script defer src="/analytics-config.js"></script>
  <script defer src="/consent.js?v=7"></script>
  <script type="application/ld+json">${JSON.stringify(structuredData).replace(/</g, '\\u003c')}</script>
</head>
<body class="deals-page">
  <!-- Generated from docs/deals.json and docs/deal-map-locations.json by scripts/generate-seo-deals-page.mjs. -->
  <header class="site-header"><nav class="nav" aria-label="Hauptnavigation"><a class="brand" href="/"><img class="brand-mark" src="/icon-192.svg" alt="" width="38" height="38">FreeFinder</a><div class="nav-links"><a href="/angebote-wien-heute.html" aria-current="page">Deals</a><a href="/blog/">Blog</a><a class="nav-download" href="/#download">App laden</a></div></nav></header>
  <main>
    <header class="deals-intro"><div class="deals-width"><p class="eyebrow">FreeFinder · Wien</p><h1>Angebote in Wien</h1><p>Unsere Web-Auswahl für Wien. Alle Deals findest du in der App.</p><div class="deals-intro-links">${yearEnd ? '<a class="deals-weekend" data-jahreswechsel href="/blog/silvester-wien-gratis.html">Silvester 2026 &amp; Neujahr 2027 in Wien</a>' : ''}<a class="deals-weekend" href="#angebote">Zu den Angeboten ${icon('chevron-right')}</a><a class="deals-weekend" ${weekend} ${icon('chevron-right')}</a>${upcoming ? `<a class="deals-weekend" id="terminLink" href="#termine">Termine vormerken ${icon('chevron-right')}</a>` : ''}<a class="deals-weekend" href="#graetzl">Grätzl &amp; Anlässe ${icon('chevron-right')}</a></div><div class="deals-updated">Stand der App-Daten: <time datetime="${escapeHtml(dateOnly(updated))}">${escapeHtml(formatDate(updated))}</time></div></div></header>
    <section class="deal-hub" id="angebote" aria-labelledby="dealHubTitle">
      <form class="deal-filters" role="search" aria-label="Angebote filtern" hidden>
        <div class="deal-filter-fields">
          <label class="deal-search-label" for="dealSearch"><span class="sr-only">Angebote suchen</span><span class="deal-search-field">${icon('search')}<input id="dealSearch" type="search" placeholder="1+1 Pizza, Gratis, Anbieter oder Bezirk" autocomplete="off" aria-controls="dealGrid"></span></label>
          <label for="dealDistrict"><span>Bezirk</span><select id="dealDistrict" aria-controls="dealGrid"><option value="all">Ganz Wien</option>${districts.map(code => `<option value="${code}">${code} ${escapeHtml(DISTRICT_NAMES[Number(code.slice(1, 3)) - 1])}</option>`).join('')}</select></label>
          <label for="dealSort"><span>Sortierung</span><select id="dealSort" aria-controls="dealGrid"><option value="recommended">Empfohlen</option><option value="ending">Endet zuerst</option><option value="brand">Anbieter A–Z</option></select></label>
        </div>
        <div class="deal-filter-bottom"><div class="deal-type-filters" role="group" aria-label="Angebotsart">${filters}</div><button class="deal-reset" type="reset" title="Filter zurücksetzen" hidden>${icon('rotate-ccw')}<span>Zurücksetzen</span></button></div>
        <div class="deal-extra"><label><input id="dealApp" type="checkbox" aria-controls="dealGrid"> Mit App</label><label><input id="dealMember" type="checkbox" aria-controls="dealGrid"> Kundenclub oder Tarif</label><label><input id="dealPurchase" type="checkbox" aria-controls="dealGrid"> Mit Kaufbedingung</label><label><input id="dealToday" type="checkbox" aria-controls="dealGrid"> Heute laut Zeitraum</label></div>
      </form>
      <p class="deal-link-status" id="dealLinkStatus" role="status" hidden>Dieser Deal ist gerade nicht in der Web-Auswahl. Prüfe den Link in der App oder sieh dir die aktuellen Angebote an.</p>
      <div class="deal-hub-head"><h2 id="dealHubTitle">Unsere Web-Auswahl <span id="dealCount" role="status" aria-live="polite" aria-atomic="true">${deals.length} ${deals.length === 1 ? 'Deal' : 'Deals'}</span></h2><p>„Gratis“ gilt ohne zusätzlichen Einkauf. Bei „Heute“ bitte Uhrzeiten und Teilnahme in den Details prüfen.</p></div>
      <div class="live-deal-grid" id="dealGrid">${cards}
      </div>
      <div class="deals-app-note"><div><strong>Hier eine Auswahl. Alle Deals in der App.</strong><p>Hier kannst du die Bedingungen und Quellen ohne FreeFinder-App öffnen. Manche Anbieter verlangen für die Einlösung eine eigene App oder Kundenkarte.</p></div><nav aria-label="Vollständige Deal-Übersicht in der App"><a href="https://apps.apple.com/app/id6758958213">App Store ${icon('arrow-up-right')}</a><a href="https://play.google.com/store/apps/details?id=com.stefanataalla.freefinderwien">Google Play ${icon('arrow-up-right')}</a></nav></div>
      <div class="deal-empty" id="dealEmpty" hidden><h3>Kein passender Deal dabei.</h3><p>In unserer Web-Auswahl gibt es dafür gerade keine Treffer. Weitere Deals findest du <a href="/#download">in der App</a>.</p><button type="button" data-reset-filters>Web-Auswahl anzeigen</button></div>
      <details class="deal-selection-note"><summary>Wie aktuell ist die Auswahl?</summary><p>FreeFinder zeigt eine Auswahl freigegebener Angebote mit Wien-Bezug. Der Datenstand oben gilt für die Liste. „Bei FreeFinder seit“ nennt den Tag der Aufnahme eines Angebots. Bei „Enddatum unbekannt“ ist offen, ob die Aktion noch läuft. Frag vor der Anfahrt nach, besonders bei älteren Beiträgen.</p><p>Ein Enddatum kann auch für Angebote gelten, die nur an bestimmten Wochentagen oder zu bestimmten Uhrzeiten einlösbar sind. Öffne „Details &amp; Bedingungen“ und vergleiche die Aktion mit der verlinkten Quelle. Das kann auch ein Gutscheinportal oder ein Beitrag in sozialen Medien sein. Die Bilder sind Symbolfotos. <a href="/support.html">Geänderte Bedingungen melden</a></p></details>
    </section>
    ${upcoming}
    <section class="deals-guides" id="graetzl" aria-labelledby="dealsGuidesTitle">
      <div class="deals-width">
        <div class="deals-guides-heading"><p class="eyebrow">Wien entdecken</p><h2 id="dealsGuidesTitle">Angebote nach Grätzl und Anlass</h2></div>
        <h3 id="dealsDistrictGuides">Nach Bezirk</h3>
        <nav class="district-guide-grid" aria-labelledby="dealsDistrictGuides">
          ${districtGuideLinks.map(([code, slug, label]) => `<a href="/blog/${slug}.html"><span><strong>${code} ${escapeHtml(DISTRICT_NAMES[(code - 1000) / 10 - 1])}</strong>${escapeHtml(label)}</span>${icon('chevron-right')}</a>`).join('\n          ')}
        </nav>
        <h3 id="dealsOccasionGuides">Nach Thema und Anlass</h3>
        <nav aria-labelledby="dealsOccasionGuides">
          <a href="/blog/guenstig-essen-wien.html"><span>Wiener Bezirke<strong>Mittagessen unter 10 €</strong></span>${icon('chevron-right')}</a>
          <a href="/blog/guenstig-doener-wien.html"><span>Essen in Wien<strong>Günstige Dönerpreise vergleichen</strong></span>${icon('chevron-right')}</a>
          <a href="/blog/gutscheine-wien.html"><span>Gutscheine in Wien<strong>Gutscheinarten und Einlösung</strong></span>${icon('chevron-right')}</a>
          <a href="/blog/geburtstag-gratis-wien.html#adressen"><span>Geburtstag<strong>Gratis-Geburtstagsgeschenke in Wien</strong></span>${icon('chevron-right')}</a>
          <a href="/blog/eins-plus-eins-wien.html"><span>Essen zu zweit<strong>1+1-Angebote in Wien</strong></span>${icon('chevron-right')}</a>
          <a href="/blog/kinodonnerstag-wien-drei.html"><span>Drei KinoDonnerstag<strong>2 für 1 plus Zuschlag</strong></span>${icon('chevron-right')}</a>
        </nav>
      </div>
    </section>
  </main>
  <section class="download-band" aria-labelledby="downloadTitle"><div class="download-inner"><div><h2 id="downloadTitle">Mehr Wien-Deals in der App öffnen.</h2><p>FreeFinder kostenlos für iPhone und Android laden.</p></div><div class="store-links"><a href="https://apps.apple.com/app/id6758958213">App Store</a><a href="https://play.google.com/store/apps/details?id=com.stefanataalla.freefinderwien">Google Play</a></div></div></section>
  <footer class="site-footer"><div class="footer-inner"><strong>FreeFinder Wien</strong><div class="footer-links"><a href="/about.html">Über uns</a><a href="/blog/">Blog</a><a href="/presse.html">Presse</a><a href="/privacy.html">Datenschutz</a><a href="/support.html">Support</a></div></div></footer>
</body>
</html>
`;
}

const feed = JSON.parse(fs.readFileSync(INPUT_PATH, 'utf8'));
const map = fs.existsSync(MAP_PATH) ? JSON.parse(fs.readFileSync(MAP_PATH, 'utf8')) : {};
const now = parseDate(process.env.SEO_NOW) || new Date();
if (!Array.isArray(feed.deals)) throw new Error('Cannot refresh website without the app deals array');
const addresses = mapAddressesByDeal(Array.isArray(map.locations) ? map.locations : []);
const candidates = websiteCandidates(feed, now, addresses);
const deals = selectDeals(candidates, now, addresses);
const upcoming = renderUpcoming(candidates, now);
// Preserve the true page modification date on a no-op hourly run. The app
// data date displayed in the header remains the original feed timestamp.
const previous = fs.existsSync(OUTPUT_PATH) ? fs.readFileSync(OUTPUT_PATH, 'utf8') : '';
const previousDay = previous.match(/"dateModified":"(\d{4}-\d{2}-\d{2})"/)?.[1];
const today = dateOnly(now);
let modified = previousDay && previousDay <= today ? previousDay : today;
const render = () => polishHtml(renderPage(feed, deals, now, upcoming, modified), 'angebote-wien-heute.html', now.getTime());
let html = render();
if (html !== previous) {
  if (modified !== today) {
    modified = today;
    html = render();
  }
  fs.writeFileSync(OUTPUT_PATH, html);
}
const sitemap = fs.readFileSync(SITEMAP_PATH, 'utf8');
const currentDealsUrl = 'https://freefinder.at/angebote-wien-heute.html';
const updatedSitemap = sitemap.replace(
  new RegExp(`(<loc>${currentDealsUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}<\\/loc>\\s*<lastmod>)[^<]+`),
  `$1${modified}`,
);
if (updatedSitemap !== sitemap) fs.writeFileSync(SITEMAP_PATH, updatedSitemap);
console.log(`Generated ${path.relative(ROOT, OUTPUT_PATH)} with ${deals.length} current Vienna deals and refreshed its sitemap date`);
