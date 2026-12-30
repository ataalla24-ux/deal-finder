import { editorialPeriod, editorialSignal, internalReviewDeadline, MIN_EDITORIAL_DISCOUNT,
  readDate, viennaDay } from './editorial-priority.js';
import { isVorteilsclubDeal } from './deal-discovery-policy.js';
import { firecrawlQuantity } from './firecrawl-offer-type.js';
import { onlineOnly, verifiedLocation } from '../scripts/deal-map-enrichment.mjs';

const rows = value => Array.isArray(value) ? value : [];
const text = value => typeof value === 'string' ? value.trim() : '';

// Use only the location fields. A postcode in the fine print can refer to an
// excluded branch or the merchant's office. 1232 Wien also belongs to Liesing.
function district(row) {
  if (row.city && !/^(?:Wien|Vienna)$/i.test(text(row.city))) return 0;
  const codes = new Set();
  for (const raw of [row.postalCode, row.postcode]) {
    if (raw == null || raw === '') continue;
    const code = typeof raw === 'number' ? String(raw) : text(raw);
    if (!/^(?:1(?:0[1-9]|1\d|2[0-3])0|1232)$/.test(code)) return 0;
    codes.add(Number(code.slice(1,3)));
  }
  for (const field of [row.address, row.location]) {
    for (const match of text(field).matchAll(/\b1(0[1-9]|1\d|2[0-3])\d\s+(?:Wien|Vienna)\b/gi))
      codes.add(Number(match[1]));
  }
  return codes.size === 1 ? [...codes][0] : 0;
}

function current(row, today, now) {
  if (row.active === false || row.expired || row.validity?.status === 'invalid'
      || ['expired','inactive','removed','rejected'].includes(row.status)) return false;
  if (row.validOn && readDate(row.validOn) !== today) return false;
  for (const raw of [row.validFrom, row.validUntil]) if (raw && !readDate(raw)) return false;
  if (row.validFrom && (row.validFrom.includes('T') ? Date.parse(row.validFrom) > +now : row.validFrom > today)) return false;
  if (row.validUntil && (row.validUntil.includes('T') ? Date.parse(row.validUntil) <= +now : row.validUntil < today)) return false;
  if (internalReviewDeadline(row)) return true;
  const expiry = row.expires || row.expiresAt || row.expiry || row.validity?.expiryDate;
  if (!expiry) return true;
  const end = readDate(expiry);
  if (!end || end < today) return false;
  // Day precision includes synthetic noon or end-of-day UTC timestamps.
  return row.expiresPrecision === 'day' || !expiry.includes('T') || Date.parse(expiry) > +now;
}

const weekdays = ['sonntag','montag','dienstag','mittwoch','donnerstag','freitag','samstag'];
const named = weekdays.join('|');
const weekday = weekdays.map(word => word.slice(0,2)).join('|') + '|(?:' + named + ')s?';
const range = new RegExp('\\b(' + weekday + ')\\.?\\s*(?:[-–—]|bis)\\s*(' + weekday + ')\\b');
const onDay = new RegExp('\\b(?:kino)?(' + named + ')(?:s|abend)?\\b','g');
const recurring = new RegExp('\\b(?:(?:jeden |nur am )(?:' + named + ')|(?:' + named + ')s)\\b','g');
const index = word => weekdays.findIndex(day => day.startsWith(word.slice(0,2)));

// Count opportunities on the Vienna calendar day. Do not infer opening hours
// or assume an individual shopper has a membership or the required voucher.
function scheduled(deal, date) {
  const day = date.getUTCDay();
  const title = [deal.title, deal.validityText, deal.expiryDisplayText].map(text).join(' ').toLowerCase();
  // In descriptions, only consider clear recurring phrasing. Other mentions
  // can be instructions, exceptions or opening hours for a different service.
  const description = text(deal.description).toLowerCase();
  const inTitle = title.match(onDay) || range.test(title) || /wochenende|werktag/.test(title);
  if (!inTitle && /\btäglich\b/.test(description)) return true;
  const rule = inTitle ? title : description;
  const span = range.exec(rule);
  if (/wochenende/.test(rule) && (day === 0 || day === 6)) return true;
  if (span) {
    const [start,end] = span.slice(1).map(index);
    return start <= end ? day >= start && day <= end : day >= start || day <= end;
  }
  if (/wochenende/.test(rule)) return false;
  if (/werktag/.test(rule)) return day !== 0;
  const days = inTitle ? title : description.match(recurring)?.join(' ') || '';
  if (/\bersten \w+ im monat/.test(rule) && date.getUTCDate() > 7) return false;
  if (/\bletzten \w+ im monat/.test(rule) && new Date(+date + 7*86400000).getUTCMonth() === date.getUTCMonth()) return false;
  const matches = [...days.matchAll(onDay)];
  return !matches.length || matches.some(m => index(m[1]) === day);
}

function localOffer(deal) {
  if (deal.flight || deal.onlineOnly || deal.deliveryOnly || /^flights?[ -]vienna$/i.test(deal.source)
      || /^(?:info|flights?|flug|online)$/i.test(deal.type)
      || /^(?:flights?|flug|online|kirche)$/i.test(deal.category) || onlineOnly(deal)) return false;
  const copy = [deal.title,deal.description].map(text).join(' ');
  return !/\b(?:nur (?:für die |bei )?lieferung|nur im (?:online-?shop|webshop)|im liefershop)\b/i.test(copy);
}

// Only the published offer can justify the stronger scheduling signal. Ignore
// unrelated promos in source captions, inferred savings and raw category tags.
function strongOffer(deal, now) {
  const title = text(deal.title), description = text(deal.description);
  if (!title || deal.approvalBlock || deal.queueValidationBlocked || isVorteilsclubDeal(deal)
      || deal.membershipRequired || deal.carrierProvider || deal.redemption?.method === 'public_code') return false;
  const period = editorialPeriod(deal, now);
  if (period.expired || ['estimated','conflict'].includes(period.status)) return false;
  const copy = title + ' ' + description;
  const member = /\b(?:vorteils[- ]?club|bonus[- ]?club|ikea family|drei[- ]kund|magenta[- ]kund|app-neuanmeldung|treuekarte|kundenkarte|mitglied|gegen punkte)|\bjö(?!\p{L})/iu;
  if (member.test(copy.replace(/\b(?:keine|ohne) mitgliedschaft\b/gi,''))
      || /\b(?:cashback|gewinnspiel|gibt es nicht|nicht gültig|zum kauf|gegen vorlage einer clubkarte)\b/i.test(copy)
      || /\b(?:gutscheincode|rabattcode|aktionscode|mit (?:dem )?code|(?:gratis[- ]?)?(?:lieferung|versand|zustellung))\b/i.test(title)
      || /^(?:1\s*\+\s*1|bogo)(?: gratis)?$/i.test(copy.trim())) return false;
  const signal = editorialSignal({title,description});
  if (signal.kind === 'pair') return firecrawlQuantity(copy) === 'pair';
  if (signal.kind === 'discount') return signal.discount >= MIN_EDITORIAL_DISCOUNT;
  if (signal.kind === 'free') return !/\b(?:geburtstag|jedes zehnte|vollzahlend|mit gratis[- ])/i.test(title);
  // The editorial product list focuses on food. Also recognise explicitly
  // named local activities, e.g. "Gratis eislaufen", without a paid bundle.
  return signal.kind === 'other' && !signal.restricted && deal.type === 'gratis'
    && /\b(?:gratis|kostenlos) (?:eislaufen|schwimmen|boxen|trainieren|krapfen|sushi|semmel|cappuccino)\b/i.test(title);
}

// Advisory search signal only. Never amend the public map or the feed.
// Explicit branch links take precedence over a chain's contact postcode,
// including when the linked branch is outside Vienna or no longer active.
export function districtDealCounts(feed, map, now) {
  const active = Array(24).fill(0), strong = Array(24).fill(0);
  if (!(now instanceof Date) || !Number.isFinite(+now)) return {active,strong};
  const today = viennaDay(now), date = new Date(today);
  const branches = new Map();
  for (const pin of rows(map?.locations)) {
    if (!Array.isArray(pin?.dealIds)) continue;
    const d = district(pin);
    // Use the same coordinate, confidence and validity checks as the public
    // map. Compact inputs may instead supply only a linked postal address.
    const verified = pin.latitude != null || pin.longitude != null ? verifiedLocation(pin,today)
      : pin.confidence == null || pin.confidence >= 0.9 && pin.confidence <= 1;
    const usable = d && verified && current(pin,today,now);
    for (const id of pin.dealIds) {
      if (!branches.has(id)) branches.set(id, new Set());
      if (usable) branches.get(id).add(d);
    }
  }
  const seen = new Set();
  for (const deal of rows(feed?.deals)) {
    const id = text(deal?.id);
    if (!id || !current(deal,today,now) || !localOffer(deal) || !scheduled(deal,date)) continue;
    const good = strongOffer(deal,now);
    for (const d of branches.get(id) ?? [district(deal)]) {
      if (!d || seen.has(d+':'+id)) continue;
      seen.add(d+':'+id);
      active[d]++;
      if (good) strong[d]++;
    }
  }
  return {active,strong};
}

export function activeDealCounts(feed,map,now) {
  return districtDealCounts(feed,map,now).active;
}

export function strongDealCounts(feed,map,now) {
  return districtDealCounts(feed,map,now).strong;
}
