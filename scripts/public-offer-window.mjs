import { matchingTimedOfferPeriod, viennaInstant } from '../scraper/explicit-offer-period.js';

// Fill missing dates only for these exact, already published offers.
const reviewedOffers = new Map([
  ['meta-ig-18092703281322808', {
    originalUrl: 'https://www.instagram.com/reel/DhLBjK8orqd/',
    sourceUrl: 'https://klanglichtimpark.at/faq',
    // The organizer's homepage lists the last day; the FAQ explains ticketing.
    validUntil: '2027-01-10',
    description: 'Beim Klanglicht im Park im Schwarzenberggarten beim Belvedere in Wien haben Kinder bis einschließlich 5 Jahren freien Eintritt. Andere Tickets kosten je nach Termin und Altersgruppe unterschiedlich viel. Preise und Zeitfenster im offiziellen Ticketshop prüfen; an Silvester gelten Sonderzeiten.',
  }],
  ['power-729bbd101e30', {
    originalUrl: 'https://www.mediamarkt.at/de/campaign/peaq',
    validUntil: '2026-12-31',
    description: 'Beim Kauf einer teilnehmenden PEAQ-Partybox gibt es bis 31. Dezember 2026 einen PEAQ Rolling-Kopfhörer dazu. Das ist eine Gratiszugabe, kein kostenloser Kopfhörer ohne Kauf. Teilnehmende Modelle und Verfügbarkeit auf der Aktionsseite prüfen.',
  }],
]);

export function isPublishedTwoStage(deal, now) {
  const lifecycle = deal.pipelineLifecycle;
  const published = new Date(lifecycle?.publishedAt || deal.publishedAt);
  return deal.approvalPublicationMode === 'two-stage-v1'
    && lifecycle?.manualDecision === 'approved' && lifecycle.stage === 'published'
    && ['ok', 'warning'].includes(deal.validity?.status)
    && published && published.getTime() <= now.getTime();
}

function isoDate(day, month, year) {
  const value = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const time = Date.parse(value + 'T12:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value) ? value : '';
}

const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', dateStyle: 'short' });
const clockStamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/;
const exactPrecision = new Set(['minute', 'time', 'second']);
const dayStamp = /T(?:(?:00|12):00:00|23:59:59)(?:\.0+|\.999)?Z$/;
const viennaClock = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', timeStyle: 'short' });

// Resolve a closing time for public display without changing the source record
// or using a description as permission to delete a deal. A date by itself,
// a review timer, an opening time and an estimated expiry are not deadlines.
export function publicOfferEnd(deal) {
  if (deal.expiryEstimated || deal.flight || deal.expiryKind === 'unknown'
      || deal.expirySource === 'approved-original-schedule'
      || /\b(?:review|estimate|ttl|observation)\b/i.test([deal.expirySource, deal.expiresSource].join(' '))) return null;
  const day = deal.validOn || deal.validUntil;
  if (!/^20\d\d-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day))
      || new Date(day).toISOString().slice(0, 10) !== day
      || (deal.validOn && deal.validUntil && deal.validOn !== deal.validUntil)
      || (deal.validFrom && deal.validFrom > day)) return null;
  const next = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
  const stored = clockStamp.test(deal.expires) && Number.isFinite(Date.parse(deal.expires))
    ? new Date(deal.expires) : null;
  const end = stamp => {
    const until = viennaDay.format(stamp);
    if (until !== day && !(until === next && deal.validOn)) return null;
    return { expires: stamp.toISOString(), until, overnight: until !== day };
  };
  if (exactPrecision.has(deal.expiresPrecision)) return stored && end(stored);
  const picker = matchingTimedOfferPeriod(deal.expiresOriginal || deal.expiryDisplayText,
    deal.validFrom || deal.validOn, day);
  if (picker && (!stored || +stored === Date.parse(picker.expires))) return end(new Date(picker.expires));

  // Legacy official imports tagged actual UTC cutoffs as "day". Exclude
  // synthetic noon and both UTC and Vienna end-of-day encodings.
  const realStamp = stored && !dayStamp.test(stored.toISOString())
    && viennaDay.format(+stored + 1000) === viennaDay.format(stored);
  if (realStamp && viennaDay.format(stored) !== day) return null;
  if (realStamp && deal.expirySource === 'official-website' && deal.expiresOriginal === deal.expires)
    return end(stored);
  if (realStamp && deal.expirySource === 'manual' && deal.expiryKind === 'recurring') {
    const times = [...String(deal.expiresOriginal).matchAll(/\bbis\s+(\d{1,2}):([0-5]\d)\s*Uhr\b/gi)];
    if (times.length === 1 && times[0][1].padStart(2, '0') + ':' + times[0][2] === viennaClock.format(stored))
      return end(stored);
  }

  // Bind the clock to the final day. Only an explicit, fully dated end can
  // carry a single event past midnight. Ignore ambiguous local DST times.
  const text = String(deal.description || '').replace(/\s+/g, ' ');
  const matches = [...text.matchAll(/\b(endet am|endet|gültig bis|bis zum|am|bis)\s+(\d{1,2})\.(\d{1,2})\.(20\d\d)?(?:\s+(?:um|bis))?[,\s]+([01]?\d|2[0-3])(?:[:.]([0-5]\d))?\s*Uhr\b/giu)]
    .filter(([phrase, marker]) => !/^am$/i.test(marker) || /\s+bis\s+/i.test(phrase));
  if (matches.length !== 1) return null;
  const match = matches[0], [, marker, d, m, year, h, min] = match;
  const before = text.slice(0, match.index).split(/[!?;]|\.\s+(?=[A-ZÄÖÜ])/u).at(-1);
  const after = text.slice(match.index + match[0].length);
  if (/\b(?:nicht|kein\w*|anmeldung|reservierung|buchung|vorverkauf|einlass|bestellung|abholung|geschlossen|verlängert)\b/iu.test(before)
      || /^\s*(?:geschlossen|gesperrt|nicht|oder|statt|UTC|GMT|MESZ?|MEZ|[-–—]\s*\d)/iu.test(after)) return null;
  const local = isoDate(d, m, year || day.slice(0, 4));
  if (local !== day && !(local === next && year && deal.validOn && /^(endet|gültig bis)/i.test(marker)
      && (/\b(?:programm|veranstaltung|aktion|angebot|event|konzert|fest|party)\b/i.test(before)
        || (!before.trim() && deal.category === 'events')))) return null;
  const iso = viennaInstant(local, h.padStart(2, '0') + ':' + (min || '00'));
  if (!iso || (realStamp && +stored !== Date.parse(iso))) return null;
  return end(new Date(iso));
}

// Accept only an unambiguous range corroborated by the existing end date.
export function offerStart(deal) {
  if (deal.validFrom || deal.validOn || !deal.validUntil) return deal.validFrom;
  const ranges = [...String(deal.description || '').matchAll(/\bvom\s+(\d{1,2})\.(\d{1,2})\.(20\d\d)\s+bis\s+(\d{1,2})\.(\d{1,2})\.(20\d\d)\b/gi)];
  if (ranges.length !== 1) return;
  const [, d1, m1, y1, d2, m2, y2] = ranges[0];
  const start = isoDate(d1, m1, y1), end = isoDate(d2, m2, y2);
  if (start && start <= end && end === deal.validUntil) return start;
}

export function reviewedOffer(deal, now) {
  const review = reviewedOffers.get(deal.id);
  if (!review || review.originalUrl !== deal.url || !isPublishedTwoStage(deal, now)
    || deal.validUntil || deal.validOn || deal.expires || deal.expirySource === 'approved-original-schedule'
    || [deal.expiresOriginal, deal.expiryDisplayText, deal.end_date, deal.validity_date]
      .some(value => /\b20\d{2}\b|\b\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?\b/.test(String(value || '')))) return null;
  const enrichmentFields = Array.isArray(deal.enrichmentFields)
    ? deal.enrichmentFields.filter(field => field !== 'description') : [];
  return { sourceUrl: review.sourceUrl, fields: {
    description: review.description, validUntil: review.validUntil,
    enrichmentFields, enrichmentPending: enrichmentFields.length > 0,
  } };
}
