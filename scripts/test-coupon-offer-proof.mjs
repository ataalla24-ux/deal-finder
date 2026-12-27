import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { couponOfferProof } from '../scraper/coupon-offer-proof.js';

const now = new Date('2026-12-28T00:00:00Z');
const url = 'https://www.nordsee.com/at/coupons';
const title = '2 Fish & Chips normal: Mehr als 22 % Rabatt';
const text = title + ' Gutschein. Gültig bis 05.01.2027 in allen teilnehmenden Restaurants in Österreich. Nicht gültig an Autobahnraststätten. Serviervorschlag';
const end = '2027-01-05';
const checkedAt = '2026-12-16T18:26:10.529Z';
const deal = {
  id: 'power-food-95f20390bfdc', brand: 'NORDSEE', source: 'NORDSEE', originSource: 'power-official-food',
  url, title, description: text, category: 'essen', type: 'rabatt', approvedAt: '2026-12-16T19:37:08.325Z',
  validUntil: end, expiryKind: 'end', expires: end + 'T23:59:59.999Z', expiresOriginal: end,
  expiryDisplayText: end, expirySource: 'deal.evidence.offerTiming',
  pipelineLifecycle: { discoveredAt: checkedAt, stage: 'published', manualDecision: 'approved', publishedAt: '2026-12-16T19:37:34.000Z' },
  validity: { status: 'warning', finalUrl: url, urlStatus: 'HTTP 200', expiryDate: end },
  evidence: {
    source: 'official-merchant-page', sourceUrl: url, merchantSourceKey: 'NORDSEE', locationScope: 'austria-wide',
    locationEvidenceUrl: url, checkedAt, extractionMethod: 'official-coupon-local-ocr',
    textSample: text, contentHash: createHash('sha256').update(text).digest('hex'),
    offerTiming: { kind: 'end', validUntil: end, recurring: false },
    media: { url: url + '/pdf', kind: 'pdf', index: 10,
      sha256: '3d741ea3dca5eda9cd2476a8dbe95485dc9888a5b536d28aacadcb04ad885ed0',
      cardSha256: '2e440737058e70237b98464eaadbea7ad1cec93b9451be51c8b815c6dad27791' },
  },
};

test('only the independently checked PDF claim corroborates this historical offer, never current availability', () => {
  const proof = couponOfferProof(deal, { now });
  assert.equal(proof.level, 'original');
  assert.equal(proof.verifiedAt, '2026-12-16T09:56:09.093Z');
  assert.equal(proof.sourceUrl, url + '/pdf');
  assert.equal(proof.text, text);
  assert.match(proof.sourceHash, /^[a-f0-9]{64}$/);
  assert.equal(couponOfferProof(deal, { now: new Date('2026-12-16T19:37:34Z') }), null);
  assert.equal(couponOfferProof(deal, { now: new Date('2027-01-05T23:00Z') }), null);
});

test('copied OCR, swapped asset, changed conditions, approval or offer cannot inherit the original', () => {
  for (const change of [
    d => d.id = 'power-food-copy', d => d.url += '/', d => d.approvedAt = now.toISOString(),
    d => d.title = '2 Fish & Chips normal: Mehr als 30 % Rabatt', d => d.price = 1,
    d => d.conditions = 'Nur mit App', d => d.description += ' Alle Filialen.',
    d => d.validUntil = '2028-01-05', d => d.evidence.offerTiming.recurring = true,
    d => d.pipelineLifecycle.manualDecision = 'removed', d => d.validity.status = 'blocked',
    d => d.evidence.media.index++, d => d.evidence.media.cardSha256 = 'f'.repeat(64),
    d => d.evidence.media.sha256 = 'f'.repeat(64), d => d.evidence.media.url += '?x',
    d => d.evidence.contentHash = 'f'.repeat(64), d => delete d.evidence.media, d => delete d.validity,
  ]) {
    const changed = structuredClone(deal);
    change(changed);
    assert.equal(couponOfferProof(changed, { now }), null, String(change));
  }
});
