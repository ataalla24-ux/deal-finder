import { createHash } from 'node:crypto';

// The retained 16 December Austrian PDF was
// rendered with the CPDF masks applied. These four product/benefit pairs and
// the complete common footer were checked visually on the visible cards.
// The two discovery images are distinct from their independent PDF evidence.
const url = 'https://www.nordsee.com/at/coupons';
const pdf = url + '/pdf';
const snapshot = 'fd9a2b312791af21b1dac29af29a5530d8e5d5fd256a8c0f752db81fa44f552b';
const verifiedAt = '2026-12-16T09:56:09.093Z';
const reviewedAt = '2026-12-27T23:07:04.000Z';
const validUntil = '2027-01-05';
const terms = 'Gültig bis 05.01.2027 in allen teilnehmenden Restaurants in Österreich. Nicht gültig an Autobahnraststätten. Serviervorschlag';
const discoveryPdf = '3d741ea3dca5eda9cd2476a8dbe95485dc9888a5b536d28aacadcb04ad885ed0';
const sha = text => createHash('sha256').update(text).digest('hex');
const cards = [
  { index: 7, code: 'ATW179', product: 'Garnelen-Box normal', percent: 19,
    pixels: 'd2dc266cf3dfc79c82fa735768e21de755b9d090aaacbb0a53b6042dbafb5a17',
    id: 'power-food-9b26ff9591c7', approvedAt: '2026-12-16T21:11:21.398Z', image: 1497,
    discoveryCard: 'd2269d6e62d9addfa42fdf6a4e1ade372bd93a00e59812e04d3c58ee6ceee6de' },
  { index: 8, code: 'ATW183', product: '2 Alaska-Seelachsfilets gebacken & Beilage',
    pixels: '30d72f6906ae181bb84fa9645271f82b292bf3b71d3fa22e4ca46a3b4f49a5d7',
    id: 'power-food-eca409ce31f3', approvedAt: '2026-12-16T20:57:35.979Z', image: 1496,
    discoveryCard: '878d82c152ec15430e9bfde4e44804ebd37a22fe28b6788d5b664f29e183a002' },
  { index: 10, code: 'ATW184', product: '2 Fish & Chips normal', percent: 22,
    pixels: 'f96a621c6d4959c7ff38cb2ff26338fabf8b6278dd2eea878169bfeea822259a',
    id: 'power-food-95f20390bfdc', approvedAt: '2026-12-16T19:37:08.325Z',
    discoveryCard: '2e440737058e70237b98464eaadbea7ad1cec93b9451be51c8b815c6dad27791' },
  { index: 14, code: 'ATW176', product: '2 Backfisch-Baguettes Kalt oder heiss',
    pixels: '0b9fbfd56f25cc7bcbf18ceb0a35ccea47a13a6db2cbc922be334b9a5fb63ea0',
    id: 'power-food-fea2efd7d1c2', approvedAt: '2026-12-16T19:32:42.805Z',
    discoveryCard: '4aee71f011ff3bb55029a4fcf630eea1ebb1cbb8aae3d6810457a82e9b7036f7' },
];

// For a new PDF read, only identify a transcription of the exact rendered
// card. The normal parser must still check agreement and enforce all gates.
export function reviewedNordseePdfCard(asset, card, now) {
  if (asset.kind !== 'pdf' || asset.url !== pdf || !(Date.parse(reviewedAt) <= +now)) return null;
  const c = cards.find(c => c.index === card.index && c.pixels === card.pixelSha256);
  if (!c) return null;
  return { reviewedAt, sourceUrl: url, couponCode: c.code, footer: c.product + '\n' + terms,
    benefit: c.percent ? '' : '1+1 GRATIS', discount: c.percent ? 'MEHR ALS ' + c.percent + '% RABATT' : '50% RABATT', side: '' };
}

// No reads from pending deals or arbitrary files under root. Neither OCR text
// nor an approval is proof. The reviewed PDF supplies the claims independently.
export function couponOfferProof(deal, { now } = {}) {
  const card = cards.find(c => c.id === deal?.id);
  if (!card || !(Date.parse(card.approvedAt) <= +now) || !(Date.parse(reviewedAt) <= +now)
    || +now >= Date.parse(validUntil + 'T23:00:00Z')) return null;
  const e = deal.evidence, media = e?.media, timing = e?.offerTiming, flow = deal.pipelineLifecycle;
  const title = card.product + ': ' + (card.percent ? 'Mehr als ' + card.percent + ' % Rabatt' : '1+1 gratis');
  const text = title + ' Gutschein. ' + terms;
  const assetUrl = card.image ? 'https://www.nordsee.com/assets/img/console/appUser/news/' + card.image + '_view_at.png' : pdf;
  if (deal.brand !== 'NORDSEE' || deal.source !== 'NORDSEE' || deal.originSource !== 'power-official-food'
    || deal.approvedAt !== card.approvedAt || deal.approvalBlock || flow?.stage !== 'published'
    || flow.manualDecision !== 'approved' || !(Date.parse(flow.publishedAt) <= +now)
    || deal.url !== url || deal.validity?.finalUrl !== url || deal.validity.urlStatus !== 'HTTP 200'
    || !['ok', 'warning'].includes(deal.validity.status) || deal.validity.expiryDate !== validUntil
    || deal.title !== title.replace('Kalt oder heiss', 'kalt oder heiß') || deal.description !== text
    || deal.type !== (card.percent ? 'rabatt' : 'bogo') || deal.category !== 'essen'
    || deal.validUntil !== validUntil || deal.validFrom || deal.validOn || deal.expiryKind !== 'end'
    || deal.expires !== validUntil + 'T23:59:59.999Z' || deal.expirySource !== 'deal.evidence.offerTiming'
    || deal.expiresOriginal !== (card.index === 14 ? 'Bis 05.01.2027' : validUntil)
    || deal.expiryDisplayText !== deal.expiresOriginal || deal.expiryEstimated
    || ['price','originalPrice','discount','discountPercent','minimumSpend','conditions','redemptionConditions',
      'redemption','redemptionCode','redemptionUrl','address','locations'].some(k => deal[k] != null)
    || e?.source !== 'official-merchant-page' || e.sourceUrl !== url || e.merchantSourceKey !== 'NORDSEE'
    || e.extractionMethod !== 'official-coupon-local-ocr' || e.locationScope !== 'austria-wide'
    || e.locationEvidenceUrl !== url || e.textSample !== text || e.contentHash !== sha(text)
    || !(Date.parse(e.checkedAt) <= Date.parse(deal.approvedAt)) || e.checkedAt !== flow.discoveredAt
    || timing?.kind !== 'end' || timing.validUntil !== validUntil || timing.recurring !== false || timing.validFrom
    || media?.url !== assetUrl || media.kind !== (card.image ? 'image' : 'pdf')
    || media.index !== (card.image ? 0 : card.index) || media.cardSha256 !== card.discoveryCard
    || media.sha256 !== (card.image ? card.discoveryCard : discoveryPdf)) return null;
  return { kind: 'reviewed-official-coupon-pdf', level: 'original', reason: 'original-offer-terms-only',
    sourceUrl: pdf, sourceHash: sha(JSON.stringify([snapshot, card.index, card.pixels, card.code, text])),
    verifiedAt, fields: ['title', 'terms', 'period'], text };
}
