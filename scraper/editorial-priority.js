// Scheduling hints only. These functions never establish source proof or alter
// a valid period. Both IDs and evidence remain subject to normal approval.
import { hasReviewExpiry, hasReviewedOfferPeriod } from './offer-period-fields.js';
const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Vienna' });
export const viennaDay = date => calendar.format(date);
export function internalReviewDeadline(deal) {
  return hasReviewExpiry(deal) && !hasReviewedOfferPeriod(deal);
}

export const MIN_EDITORIAL_DISCOUNT = 30;
const DAY = 86400000;
export function readDate(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.test(value)) return '';
  const day = value.slice(0,10);
  if (!Number.isFinite(Date.parse(value)) || new Date(day).toISOString().slice(0,10) !== day) return '';
  // End-of-day and midnight are historical calendar-day encodings.
  if (value.length === 10 || /T(?:23:59:59\.999|00:00:00(?:\.000)?)Z$/.test(value)) return day;
  return viennaDay(new Date(value));
}
export function editorialPeriod(deal, now) {
  const unknown = { start:'', end:'', daysLeft:null, expired:false };
  if (internalReviewDeadline(deal) || deal.expiryEstimated === true) return { ...unknown, status:'estimated' };
  const rawStart = deal.validFrom || deal.validOn;
  const rawEnd = deal.validOn || deal.validUntil || deal.validity?.expiryDate;
  const start = readDate(rawStart), end = readDate(rawEnd || deal.expires);
  if (rawStart && !start || rawEnd && !end || start && end && start > end
    || deal.validOn && (deal.validUntil && readDate(deal.validUntil) !== end || deal.validFrom && start !== end)) return { ...unknown, status:'conflict' };
  const today = viennaDay(now);
  const daysLeft = end ? (Date.parse(end) - Date.parse(today)) / DAY : null;
  const exactTime = ['time','minute','second'].includes(deal.expiresPrecision) && readDate(deal.expires) && deal.expires.includes('T');
  return { start, end, daysLeft, expired:daysLeft < 0 || Boolean(exactTime && Date.parse(deal.expires) <= +now),
    status:end || start ? 'dated' : deal.expiryKind === 'recurring' ? 'recurring' : 'unknown' };
}

// A match only asks a reviewer to check the original. Do not rank shipping,
// capped sales or the discount on a second item as unconditional savings.
const free = /\b(?:gratis|kostenlos\w*|kostenfrei\w*|eintritt frei|freier eintritt|free|aufs haus|geschenkt|(?<![\d.,])0(?:[.,]00)?\s*(?:euro?\b|€))/iu;
const product = /\b(?:kaffee|coffee|espresso|pizza|burger|döner|kebab|kebap|essen|speise\w*|bowl|croissant|tee|verkostung|teeverkostung|eintritt|museum\w*|prunksaal|schnupperstunde|ticket\w*|eis|getränk\w*|kuchen|eiscreme|führung|workshop|silvesterpfad|freiluftmuseum)\b/iu;
const conditional = /\b(?:mitglieder\w*|neukund\w*|clubkarte|abo\b|kund(?:en|innen|:innen)?\b|abonnent\w*|student\w*|studierend\w*|mitgliedschaft|tarif\w*|app|kinder\b|jugendliche\w*|sotto i|unter \d+|bei(?:m)? (?:kauf|bestellung)|zu jedem|gratis dazu|\d+ .{0,15}kaufen|punkte\w*|stempel\w*|treuekarte|folgen|follow\w*|reservierung|inklusive|bei (?:direkter |telefonischer )*bestellung|mindest\w*|bestellwert|ab \d+\s*(?:€|eur)|gutschein|coupon|code\b|jede[rs]? \d+\.|jede[rs]? zweite)/iu;
const pair = /\b(?:1\s*\+\s*1|2\s*(?:für|fuer|for)\s*1(?![.,]\d|\s*(?:€|eur|\$))|bogo|buy one (?:\w+ )?get one free|(?:2|zwei) \w+ zum preis von (?:1(?![.,]\d|\s*(?:€|eur|\$))|ein(?:em|er|es))|zweite \w+ gratis)\b/iu;
const percent = /(?:^|[^\d.,])([1-9]\d?)\s*%\s*(?:rabatt|auf\b|sparen|off\b|günstiger|cashback|ermäßigung|nachlass)/iu;
export function editorialSignal(deal) {
  const parts = [deal.title, deal.description, deal.metaGraphCaption, deal.caption, deal.evidence?.textSample]
    .filter(v => typeof v === 'string').map(v => v.slice(0,5000).normalize('NFC').replace(/https?:\/\/\S+|[#@][\p{L}\d_.]+/giu,' ').replace(/\s+/gu,' ').trim());
  const title = parts[0] || '';
  const any = pattern => parts.some(part => pattern.test(part));
  const museum = [deal.brand,...parts].some(part => /museum(?!s(?:stra(?:ß|ss)e|platz))|museen|prunksaal|kunsthalle|albertina|ausstellung\b/iu.test(part));
  const nordsee = /\bnordsee\b/i.test([deal.brand,title].join(' '));
  const restricted = Boolean(deal.membershipRequired) || any(conditional);
  const info = (kind, strength, discount = null) => ({ kind, strength, restricted, discount, museum, nordsee });
  if (any(/\b(?:gewinnspiel|gewinne? dein\w*|verlosung|ausverkauft|aktion beendet|abgelaufen|kein\w* (?:rabatt|gratis|1\s*\+\s*1)|nicht mehr gültig)\b/iu)) return info('conflict',0);
  if (any(pair)) return info('pair',4);
  if (any(/\bkauf\w* [3-9][, ]+zahl\w* [2-8]\b|\b[2-9]\s*\+\s*1\b|\b[2-9] \w+ kaufen.{0,30}gratis\b/iu)) return info('quantity',1);
  const clean = parts.map(p => p.replace(/\b(?:gratis|kostenlos\w*|free)[ -]?(?:versand|lieferung|zustellung|delivery|shipping|wifi|wlan|download|abonnieren|newsletter|anmeldung|registrierung|beratung|erstberatung|sms|link|karte|tipps|sky voyager)\b|\b(?:versand|lieferung|zustellung|delivery|shipping|wifi|wlan)\s+(?:gratis|kostenlos|free)\b|\b(?:gluten|zucker|sugar|alcohol|nut|dairy|fat)[- ]free\b/giu,''));
  if (clean.some(p => p.split(/[!?;•]|\.(?=\s|$)/u).some(clause => free.test(clause) && product.test(clause)
      && !/\b(?:free.flow|kostenlos\w* wiederholen|nicht angekündigt)\b/iu.test(clause)))) {
    return restricted ? info('conditional',2) : info('free',4);
  }
  const rate = parts.map(p => p.match(percent)).find(Boolean);
  if (rate) {
    if (any(/\b(?:bis zu|up to|günstigsten|billigsten)\b|\b(?:auf|ab|für|nur für)\s+(?:(?:den|die|das|dem|der|jeden|jede|jedes)\s+)?(?:zweite\w*\b|2\.(?!\d))|(?:zweite\w*|2\.)\s+\w+.{0,15}\d+\s*%/iu)) return info('limited',1,+rate[1]);
    return info('discount',+rate[1] >= MIN_EDITORIAL_DISCOUNT ? 3 : 1,+rate[1]);
  }
  const prices = title.match(/(?:^|[^\d.,])(\d{1,4}(?:[.,]\d\d?)?)\s*€\s+statt\s+(\d{1,4}(?:[.,]\d\d?)?)\s*€/iu);
  if (prices && (title.match(/€/g) || []).length === 2) {
    const [sale,original] = prices.slice(1).map(s => Math.round(Number(s.replace(',','.'))*100));
    if (sale >= original) return info('conflict',0);
    if (sale > 0) return info('discount',sale*100 <= original*(100-MIN_EDITORIAL_DISCOUNT) ? 3 : 1,Math.floor(100*(original-sale)/original));
  }
  return info('other',0);
}

// Boost only imminent, high-value cards. Keep the existing order otherwise.
export function urgentEditorialRank(deal, now) {
  if (deal.approvalBlock || deal.queueValidationBlocked || deal.businessSubmissionId || deal.submissionId || deal.submittedContent
    || deal.originSource === 'community-submission' || deal.isBusiness || deal.campaignId) return 0;
  const period = editorialPeriod(deal,now);
  if (!period.end || period.expired || period.daysLeft > 1 || deal.dateConfidence === 'low') return 0;
  return editorialSignal(deal).strength >= 3 ? 2-period.daysLeft : 0;
}
