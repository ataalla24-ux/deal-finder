import assert from 'node:assert/strict';
import test from 'node:test';
import { isRestoredIamstudentApprovalRetry, MISSING_PRODUCT_PHOTO, productPhotoRecovery } from '../scraper/approval-restored-source-retry.js';
import { planApprovalRetries } from '../scraper/slack-approve.js';
import { filterModeratedDeals } from '../scraper/deal-moderation-utils.js';

// Exact retained candidate and original failure; no output-directory dependency.
const candidate = {
  id: 'g2-15kbyb4',
  url: 'https://www.iamstudent.at/g/vapiano-gutschein-mit-50-prozent-studentenrabatt-gsh-wise26',
  slackTs: '1792798563.887069', slackThreadTs: '1792798563.697429',
  validUntil: '2027-02-28T12:00:00.000Z', expires: '2027-02-28',
  pipelineLifecycle: { manualDecision: 'approved' },
  approvalBlock: { reasons: ['URL ungültig (Inhalt nicht mehr verfügbar)'],
    checkedAt: '2026-10-25T11:24:57.678Z' },
};
const now = new Date('2026-11-14T09:47:56.586Z');
const held = {
  id: 'held-offer', title: '40 % auf ausgewählte Produkte', brand: 'Pizza & Burger',
  category: 'essen', url: 'https://example.invalid/offer', imageApprovalRequired: true,
  slackTs: '1794000005.101', slackThreadTs: '1794000000.101',
  imagePreparationState: 'product-image-missing', pipelineLifecycle: { manualDecision: 'approved' },
  approvalBlock: { reasons: [MISSING_PRODUCT_PHOTO], checkedAt: '2026-11-14T09:00:00Z',
    noticeTs: '1794000006.101', notifiedSignature: JSON.stringify([2, MISSING_PRODUCT_PHOTO]) },
};

test('missing product evidence frees a slot, later strict matches return to the same bounded scan', () => {
  const ready = { ...held, title: 'Gratis Döner mit Gutschein', slackTs: '1794000007.101', id: 'matched' };
  const ordinary = Array.from({ length: 5 }, (_, index) => ({ ...candidate, id: 'other-' + index,
    slackTs: '179400000' + index + '.1', approvalBlock: { reasons: ['Angebotsbeleg ausstehend'],
      checkedAt: '2026-11-0' + (index + 1) + 'T09:00:00Z' } }));
  const rows = [held, ...ordinary, ready];
  const before = structuredClone(rows);
  const { approvalRetries, photoHolds } = planApprovalRetries(rows, { now });
  assert.deepEqual([...photoHolds.values()], [
    { status: 'product-image-missing', retryNotBefore: '2026-11-14T15:00:00.000Z' },
    { status: 'preview-candidate', retryNotBefore: null },
  ]);
  assert.deepEqual(approvalRetries.map(d => d.id), ['matched', 'other-0', 'other-1', 'other-2']);
  assert.equal(planApprovalRetries(rows, { now, maxThreads: 1 }).approvalRetries.length, 1);
  assert.equal(planApprovalRetries(rows, { now, maxDeals: 2 }).approvalRetries.length, 2);
  assert.deepEqual(rows, before);
  assert.deepEqual(planApprovalRetries([held], { now }).approvalRetries, []);
  assert.deepEqual(planApprovalRetries([held], { now: new Date('2026-11-14T15:00Z') }).approvalRetries, [held]);
  assert.equal(productPhotoRecovery(ready, { now, root: '/nonexistent/fixture-path' }).status, 'catalog-photo-unavailable');
  assert.equal(productPhotoRecovery({ ...held, lastSlackEditTs: String(+now / 1000) }, { now }).retryNotBefore, null);
});

test('only notified public missing-photo holds use this local policy', () => {
  const block = held.approvalBlock;
  for (const patch of [
    { approvalBlock: { ...block, noticeTs: '' } }, { approvalBlock: { ...block, notifiedSignature: 'changed' } },
    { approvalBlock: { ...block, reasons: [...block.reasons, 'nicht eindeutig in Wien'] } },
    { approvalBlock: { ...block, checkedAt: 'invalid' } }, { approvalBlock: { ...block, checkedAt: '2026-12-01' } },
    { pipelineLifecycle: { manualDecision: 'rejected' } }, { publishedAt: now.toISOString() },
    { pendingDealImage: {} }, { approvedDealImage: { status: 'locked' } },
    { photoUrl: 'https://example.invalid/approved.jpg' }, { slackEditedFields: ['photoUrl'] },
    { originSource: 'community-submission' }, { id: 'community:fixture' }, { imageApprovalRequired: false },
  ]) assert.equal(productPhotoRecovery({ ...held, ...patch }, { now }), null);
  assert.equal(productPhotoRecovery(held, { now, generatedPhotos: '1' }), null);
});

test('an attempted reaction read rotates an unconfirmed retry without updating offer validation time', () => {
  const unread = { ...held, title: 'Gratis Döner mit Gutschein', approvalBlock: {
    ...held.approvalBlock, lastRetryAttemptAt: '2026-11-14T09:45:00Z' } };
  const { approvalRetries } = planApprovalRetries([unread, candidate], { now, maxDeals: 1 });
  assert.deepEqual(approvalRetries, [candidate]);
  assert.equal(unread.approvalBlock.checkedAt, held.approvalBlock.checkedAt);
});

test('the actual old VAPIANO hold is eligible without mutating its decision or block', () => {
  const before = structuredClone(candidate);
  assert.equal(isRestoredIamstudentApprovalRetry(candidate, now), true);
  assert.deepEqual(candidate, before);
});

test('only the exact supported voucher URL qualifies', () => {
  for (const url of [candidate.url + '/', candidate.url + '?source=review',
    candidate.url.replace('www.iamstudent.at', 'iamstudent.at'),
    candidate.url.replace('wise26', 'wise27'), 'https://www.iamstudent.at/',
    'https://www.instagram.com/p/Example/', 'https://www.preisjaeger.at/deals/example',
    'https://www.iamstudent.at.evil.example/g/vapiano']) {
    assert.equal(isRestoredIamstudentApprovalRetry({ ...candidate, url }, now), false, url);
  }
});

test('the stored approval is required; top-level flags or rejected decisions do not substitute', () => {
  for (const pipelineLifecycle of [undefined, {}, { manualDecision: 'rejected' }, { manualDecision: '' }]) {
    assert.equal(isRestoredIamstudentApprovalRetry({ ...candidate, pipelineLifecycle,
      manualDecision: 'approved', approvedAt: now.toISOString() }, now), false);
  }
});

test('unrelated, expired, removed and mixed block reasons do not become retryable', () => {
  for (const reasons of [undefined, [], ['URL ungültig (HTTP 404)'], ['Inhalt nicht mehr verfügbar'],
    ['abgelaufen (2026-11-13)'], ['aus Slack Live-Review entfernt'],
    ['kein konkretes Angebot erkennbar'], ['Angebotsbeleg ausstehend'],
    [...candidate.approvalBlock.reasons, 'abgelaufen (2026-11-13)'],
    [...candidate.approvalBlock.reasons, 'nicht eindeutig in Wien']]) {
    assert.equal(isRestoredIamstudentApprovalRetry({ ...candidate, approvalBlock: { reasons } }, now), false);
  }
});

test('known expired dates cannot consume a restored-source slot', () => {
  for (const patch of [{ validUntil: '2026-11-13' }, { expires: '2026-11-13T23:59:59.999Z' },
    { expiryKind: 'single', validOn: '2026-11-13' }]) {
    assert.equal(isRestoredIamstudentApprovalRetry({ ...candidate, ...patch }, now), false);
  }
  assert.equal(isRestoredIamstudentApprovalRetry({ ...candidate, validUntil: '2026-11-14' }, now), true);
  assert.equal(isRestoredIamstudentApprovalRetry(candidate, new Date('2027-03-01T00:00:00Z')), false);
});

test('existing moderation removes the exact candidate before retry selection', () => {
  for (const moderation of [
    { hiddenDeals: [{ id: candidate.id, reason: 'aus Slack Live-Review entfernt' }] },
    { hiddenDeals: [{ url: candidate.url, reason: 'removed' }] },
  ]) {
    const filtered = filterModeratedDeals([candidate], moderation);
    assert.equal(filtered.removed.length, 1);
    assert.deepEqual(filtered.deals.filter(deal => isRestoredIamstudentApprovalRetry(deal, now)), []);
  }
});

test('the production retry filter includes the old approved hold in existing slots', () => {
  // Exercise the complete selector setup used in production without starting
  // the credentialed runner. Keep ordinary/restored retries in the same slots.
  const scanTime = new Date('2026-12-08T20:24:00Z');
  const run = (rows, maxThreads = 24, maxDeals = 500) =>
    planApprovalRetries(rows, { now: scanTime, maxThreads, maxDeals }).approvalRetries;
  const ordinary = Array.from({ length: 5 }, (_, index) => ({ ...candidate, id: `normal-${index}`,
    url: 'https://example.invalid/', slackTs: `179400000${index}.1`, slackThreadTs: `179400000${index}.0`,
    approvalBlock: { reasons: ['Angebotsbeleg ausstehend'], checkedAt: `2026-11-0${index + 1}T00:00:00Z` } }));
  const rows = [candidate, ...ordinary];
  assert.deepEqual(run(rows).map(x => x.id), [candidate.id, 'normal-0', 'normal-1', 'normal-2']);
  assert.equal(run(rows).length, 4, 'restored source consumes one of the existing four slots');
  assert.equal(run(rows, 1).length, 1);
  assert.equal(run(rows, 24, 2).length, 2);
  const haveli = {
    id: 'g2-105k1g7', brand: 'Haveli Express', url: 'https://www.haveli-express.at/',
    slackTs: '1796505349.082189', slackThreadTs: '1796505346.048339', category: 'essen',
    title: '20 % auf Speisen bei Abholung', description: 'Keine Mittagsaktionen.',
    imageApprovalRequired: true, validUntil: '2026-12-31',
    approvalBlock: { reasons: ['Bildfreigabe ausstehend: Ein passendes Produktfoto fehlt.'],
      checkedAt: '2026-12-08T16:55:50.525Z' },
  };
  const freiherz = { ...haveli, id: 'meta-ig-17985483531004896', brand: 'Freiherz',
    url: 'https://www.instagram.com/p/DgfikGWMXMf/', slackTs: '1796319007.657359',
    slackThreadTs: '1796319007.495139', title: 'Kinder essen gratis',
    description: 'Sonntags für Kinder bis zwölf Jahre, wenn die Begleitung selbst Essen bestellt.',
    approvalBlock: { ...haveli.approvalBlock, checkedAt: '2026-12-08T17:25:20.701Z' },
  };
  assert.deepEqual(run([...rows, freiherz, haveli]).map(x => x.id),
    [haveli.id, freiherz.id, candidate.id, 'normal-0']);
  assert.deepEqual(run([...rows, freiherz, haveli], 1).map(x => x.id), [haveli.id]);
  assert.deepEqual(run([...rows, { ...freiherz, brand:'Unbekannt' }, haveli]).map(x => x.id),
    [haveli.id, candidate.id, 'normal-0', 'normal-1']);
});
