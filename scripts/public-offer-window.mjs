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
