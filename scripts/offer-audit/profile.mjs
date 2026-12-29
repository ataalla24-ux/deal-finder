import {createHash} from 'node:crypto';
import {offerTerms} from '../offer-terms.mjs';
import {editorialPeriod,editorialSignal,MIN_EDITORIAL_DISCOUNT,viennaDay} from '../../scraper/editorial-priority.js';

export const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const clean = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/gu,' ');
const fold = value => clean(value).toLocaleLowerCase('de-AT').replace(/\s*([%€+])\s*/gu,'$1');
const money = x => Math.round(Number(x.replace(',','.'))*100);
const namedWinterDrinks = new Map([
  ['joe-omv-current-5044fa7c7e98-299871f8c80c','Cherry Cream'],
  ['joe-omv-current-5044fa7c7e98-60064851e04f','Double Caramel'],
  ['joe-omv-current-5044fa7c7e98-e11d8dffaa96','Ube Coconut'],
]);

export function midnightVienna(day) {
  // Around midnight in Vienna the offset is always either +01 or +02.
  // Determine it from the civil date rather than the runner's time zone.
  if (!/^20\d\d-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day))
      || new Date(day).toISOString().slice(0,10)!==day) return NaN;
  const early=Date.parse(day+'T00:00:00+02:00');
  return viennaDay(new Date(early))===day ? early : early+3600000;
}
function instant(value) {
  return typeof value==='string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
}
export function timeliness(row, observedAt) {
  const period=editorialPeriod(row,new Date(observedAt));
  if (['estimated','conflict'].includes(period.status) || !period.end || period.expired) return period.expired?'expired':'unknown';
  const start = instant(row.validFrom) || midnightVienna(period.start);
  const endDate = new Date(Date.parse(period.end)+86400000).toISOString().slice(0,10);
  let end = midnightVienna(endDate);
  if (row.expiresPrecision && ['time','minute','second'].includes(row.expiresPrecision)) {
    if (!Number.isFinite(instant(row.expires))) return 'unknown';
    end=Math.min(end,instant(row.expires));
  }
  if (row.bookingDeadline) {
    if (!Number.isFinite(instant(row.bookingDeadline))) return 'unknown';
    end=Math.min(end,instant(row.bookingDeadline));
  } else if (row.bookingRequired || /\b(?:reservierung|buchung|anmeldung)\s+(?:ist\s+)?(?:erforderlich|notwendig|pflicht)\b/iu.test(row.description||'') || /\b(?:anmelde|buchungs|reservierungs)(?:frist|schluss)\b/iu.test(row.description||'')) return 'unknown';
  if (!Number.isFinite(end)) return 'unknown';
  if (!row.expiresPrecision && /\b(?:bis|ende|schluss)\s+(?:um\s+)?\d{1,2}(?::\d\d|\s*Uhr)\b/iu.test(row.validityText||'')) return 'unknown';
  if (end<=observedAt) return 'expired';
  const required = Number.isFinite(start) && start<end ? Math.min(7200000,(end-start)/2) : 7200000;
  if (end-observedAt >= required) return 'in-window';
  return Number.isFinite(start) ? 'late-observation' : 'unknown';
}

// Shadow only. A matching key must never transfer approval, imagery or dates.
// Input is a single offer block, never the surrounding page or a URL alone.
export function profile(row, now) {
  const terms=offerTerms(row), period=editorialPeriod(row,now);
  const title=clean(row.title), description=clean(row.description), brand=fold(row.brand);
  const text=title+' '+description;
  const signal=editorialSignal({title,description,brand});
  const price=title.match(/(?:^|[^\d.,])(\d{1,4}(?:[.,]\d\d?)?)\s*€\s+statt\s+(\d{1,4}(?:[.,]\d\d?)?)\s*€/iu);
  const before=price?money(price[2]):null, after=price?money(price[1]):null;
  const spend=text.match(/\bmindest(?:einkauf(?:swert)?|bestellwert|umsatz|konsumation)\s*(?:(?:von|ab|:)\s*)?(?:€\s*(\d+(?:[,.]\d\d?)?)(?![\d.,]\d)|(\d+(?:[,.]\d\d?)?)\s*€)/iu)
    || text.match(/\bab\s+(?:€\s*(\d+(?:[,.]\d\d?)?)|(\d+(?:[,.]\d\d?)?)\s*€)\s*(?:einkaufswert|bestellwert|mindestumsatz|konsumation)\b/iu);
  const minimum=spend ? money(spend[1]||spend[2]) : null;
  const purchase = ['bogo','zugabe'].includes(terms.type)||minimum!==null ? true
    : terms.type==='gratis' && /\b(?:gratis|kostenlos|frei(?:er|en)? eintritt|ohne (?:ein)?kauf)\b/iu.test(text) ? false : null;
  const access = ['Drei','Magenta','jö','IKEA Family','Westfield','Neukunden','Studierende'].filter(k=>fold(text).includes(fold(k)) &&
    (k!=='Drei'||/drei[- ](?:plus|kund)/iu.test(text)));
  const channel=clean(row.channel)||(/nur (?:bei|zur) abholung/iu.test(text)?'pickup':/nur vor ort|ausschließlich vor ort/iu.test(text)?'in-store':null);
  const family=namedWinterDrinks.get(row.id);
  const winter=family && brand==='omv viva' && title==='Gratis '+family+' Latte mit jö' && terms.type==='gratis';
  const product=fold(row.productId || row.product || title
    .replace(/\b\d+(?:[,.]\d+)?\s*€/gu,'<eur>').replace(/\b\d+(?:[.,]\d+)?\s*%/gu,'%')
    .replace(/\b(?:bis|ab|am)\s+(?:\d{1,2}\.\d{1,2}\.20\d\d|20\d\d-\d\d-\d\d)\b/giu,''));
  const identity = winter ? ['reviewed-family','viva-winter-latte'] : ['ordinary',product||row.id];
  const campaign=digest(['c1',brand?['brand',brand]:['id',row.id],identity,terms.type]);
  const scope=fold(row.branch || row.address || row.location || row.distance);
  const eligibility=fold(row.eligibility || [row.membershipRequired===true?'membership':'',/nur für neukunden/iu.test(text)?'new':''].join(' '));
  const variant=digest(['v1',campaign,product,terms.paid,channel,access,terms.needsApp,scope,
    row.membershipRequired??null,clean(row.variant),clean(row.quantity),eligibility]);
  const version=digest(['t1',variant,fold(title),fold(description),period.start,period.end,
    ['time','minute','second'].includes(row.expiresPrecision)?row.expires:null,row.bookingDeadline||null,row.price??null,row.originalPrice??null,
    row.minimumSpend??null,clean(row.conditions),clean(row.redemption?.method),clean(row.redemption?.publicCode),
    clean(row.redemption?.instructions),clean(row.redemption?.details)]);
  const media=row.evidence?.media;
  const proof=digest(['p1',row.url,media?.cardSha256||row.evidence?.contentHash||null,media?.index??null,version]);
  const limited=/\b(?:bis zu|up to|ab dem zweiten|auf (?:den |die |das )?(?:zweite\w*|günstig\w*))\b|\bauf (?:den |die |das )?2\.(?!\d)/iu.test(text);
  const conflicts=signal.kind==='conflict'||period.status==='conflict'||(price && before<=after);
  const kind=conflicts?'review':terms.type==='bogo'?'pair':purchase===false?'free'
    :!limited && signal.kind==='discount' && signal.discount>=MIN_EDITORIAL_DISCOUNT?'discount':'other';
  const postal=scope.match(/\b1(?:0[1-9]|1\d|2[0-3])0\b/u)?.[0]||null;
  return {campaign,variant,version,proof,kind,period,terms,scope:postal,access,channel,purchase,
    minimum,price:price?{before,after,currency:'EUR',basis:'title'}:null,
    discount:signal.kind==='discount'?signal.discount:null,
    evidence:{title:Boolean(title),description:Boolean(description),original:Boolean(row.evidence?.contentHash||media?.cardSha256),
      block:Number.isInteger(media?.index)?media.index:null,branch:row.branchConfirmed===true?true:row.branchConfirmed===false?false:null,
      redemption:!!row.redemption?.method && Date.parse(row.redemption.reviewUntil)>+now}};
}
