import { createHash } from 'node:crypto';
import { assessFixedFlightEnd } from './expiry-fixed-flight.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', dateStyle: 'short' });
const instant = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === value;
const validFare = value => Number.isFinite(value) && value > 0 && value <= 5000 && Number(value.toFixed(2)) === value;

// Only the unedited provider export can supply an observation. Neither a
// booking URL nor a price copied back out of the public app is a fare check.
function collectorQuotes(feed, now) {
  if (feed?.source !== 'Flights Vienna' || !instant(feed.generatedAt) || Date.parse(feed.generatedAt) > +now
    || !Array.isArray(feed.providers) || !feed.providers.includes('Ryanair')
    || !Array.isArray(feed.deals) || feed.totalDeals !== feed.deals.length
    || !Array.isArray(feed.errors) || feed.errors.some(e => e?.provider === 'Ryanair')) return [];
  return feed.deals.flatMap(item => {
    const f = item?.flight;
    if (item?.source !== 'Flights Vienna' || item.brand !== 'Ryanair' || item.approvedAt || item.pipelineLifecycle
      || f?.provider !== 'Ryanair' || f.price?.currencyCode !== 'EUR' || !validFare(f.price.value)
      || f.price.formatted !== '€' + f.price.value.toFixed(2) || !item.url || f.bookingUrl !== item.url
      || !instant(item.pubDate) || Math.abs(Date.parse(item.pubDate) - Date.parse(feed.generatedAt)) > 60000) return [];
    return [{ id: item.id, airport: f.destination?.airportCode, city: f.destination?.city, country: f.destination?.country,
      out: f.outbound?.departureDate, back: f.inbound?.departureDate, bookingHash: hash(item.url),
      fare: f.price.value, checkedAt: feed.generatedAt, sourceHash: hash(item) }];
  });
}

// Historical SHA-256 values cover the source collector row and, for the six
// subsequent price changes, the exact roundTripFares API fare object. Raw
// service responses stay outside the publishing repository.
export function flightOfferProof(deal, { now = new Date(), pendingFlights, archivedFlights } = {}) {
  if (!deal.flight && !String(deal.id).startsWith('flight-')) return null;
  const partial = reason => ({ kind: 'flight', level: 'partial', reason });
  const f = deal.flight, departure = assessFixedFlightEnd(deal);
  if (!departure || departure < day.format(now) || !instant(deal.approvedAt) || Date.parse(deal.approvedAt) > +now
    || deal.pipelineLifecycle?.manualDecision !== 'approved' || deal.pipelineLifecycle.stage !== 'published'
    || !validFare(f?.price?.value) || f.price.currencyCode !== 'EUR' || f.price.formatted !== '€' + f.price.value.toFixed(2)
    || deal.url !== f.bookingUrl) return partial('flight-identity-or-itinerary');
  const params = new URL(deal.url).searchParams;
  if (!Object.entries({ adults: '1', teens: '0', children: '0', infants: '0', discount: '0', promoCode: '' })
    .every(([k,v]) => params.get(k) === v)) return partial('flight-travellers');
  const archive = archivedFlights?.version === 1 && Array.isArray(archivedFlights.observations)
    ? archivedFlights.observations.filter(item => {
      const { checksum, ...record } = item || {};
      return checksum === hash(record) && /^[a-f0-9]{40}$/.test(record.collectorCommit);
    }) : [];
  const quotes = [...collectorQuotes(pendingFlights, now), ...archive].filter(q => q && q.bookingHash === hash(deal.url)
    && q.airport === f.destination.airportCode && q.out === departure && q.back === f.inbound.departureDate
    && q.city === f.destination.city && q.country === f.destination.country && instant(q.checkedAt)
    && Date.parse(q.checkedAt) <= +now && /^[0-9a-f]{64}$/.test(q.sourceHash)
    && (!q.responseHash || /^[0-9a-f]{64}$/.test(q.responseHash))).sort((a,b) => b.checkedAt.localeCompare(a.checkedAt));
  const q = quotes.find(row => row.id === deal.id);
  // Keep the observed fare difference distinct from an identity or copy failure.
  // Never apply it to a published claim or treat it as a guaranteed new price.
  const since = f.price.checkedAt || deal.pubDate;
  const newer = quotes.find(row => validFare(row.fare) && row.fare !== f.price.value
    && instant(since) && row.checkedAt >= since && (!q || row.checkedAt >= q.checkedAt));
  if (newer) return { ...partial('flight-quote-changed'), change:{
    approvedCents:Math.round(f.price.value * 100), observedCents:Math.round(newer.fare * 100),
    observedAt:newer.checkedAt, observationHash:newer.responseHash || newer.sourceHash } };
  if (!q) return partial(quotes.length ? 'flight-quote-changed' : 'flight-no-independent-quote');
  if (q.fare !== f.price.value || quotes.some(other => other.checkedAt >= q.checkedAt && other.fare !== q.fare)
    || (q.responseHash ? f.price.checkedAt !== q.checkedAt : f.price.checkedAt || Date.parse(q.checkedAt) > Date.parse(deal.approvedAt)))
    return partial('flight-quote-changed');
  const amount = q.fare.toFixed(2);
  if (q.responseHash) {
    if (hash([deal.title,deal.description]) !== q.reviewedCopyHash) return partial('flight-copy-mismatch');
  } else {
    const destination = q.city + (q.country ? ', ' + q.country : '');
    const summary = 'Roundtrip Wien -> ' + destination + ' · ' + f.tripDurationDays + ' Tage · ' + q.out + ' → ' + q.back;
    if (deal.title !== 'Hin & zurück nach ' + q.city + ' ab €' + amount
      || ![summary, 'Ryanair: ' + summary].includes(deal.description)) return partial('flight-copy-mismatch');
  }
  // Prices are volatile. A collector observation never guarantees bookability.
  return { kind: 'ryanair-roundtrip', level: 'original', reason: 'flight-historical-fare',
    verifiedAt: q.checkedAt, sourceHash: q.responseHash || q.sourceHash, sourceUrl: deal.url,
    fields: ['itinerary','price','travellers'], fareCents: Math.round(q.fare * 100) };
}
