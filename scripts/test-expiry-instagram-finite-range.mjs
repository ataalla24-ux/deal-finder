import assert from 'node:assert/strict';
import test from 'node:test';
import { assessInstagramFiniteRangeEnd } from './expiry-instagram-finite-range.mjs';
import { captureApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { assessAutomaticExpiry } from './automatic-deal-maintenance.mjs';

const now = new Date('2026-11-16T15:30:00Z');
const caption = '-26% auf euren Snack nach Wahl! 🥪 Von 02.11. bis 15.11. bekommt ihr jeden Montag bis Samstag eine ganze Reihe unserer Snacks günstiger.';
const deal = {
  url: 'https://www.instagram.com/p/DfRuATHiGLU/',
  title: '26 % auf ausgewählte Snacks (Mo–Sa)',
  description: 'Bei DerMann gibt es laut Originalbeitrag vom 2. bis 15. November montags bis samstags 26 % Rabatt auf ausgewählte Snacks.',
  expiryKind: 'end',
  validUntil: '2026-11-15',
  expires: '2026-11-15T23:59:59.999Z',
  dateConfidence: 'high',
  sourcePublishedAt: '2026-11-03T10:56:59.000Z',
  sourcePublishedAtSource: 'url.instagramShortcode',
  metaGraphCaption: caption,
  metaGraphVerifiedAt: '2026-11-03T13:01:24.993Z',
  metaGraphVerified: true,
  metaGraphAccepted: false,
  metaGraphRejection: 'missing-vienna-evidence',
  metaGraphMediaId: '17995471719110038',
  ownerUsername: 'baeckereidermann',
  approvedAt: '2026-11-03T13:32:13.598Z',
};
const latest = {
  caption,
  url: deal.url,
  mediaId: deal.metaGraphMediaId,
  verifiedAt: '2026-11-15T13:00:00Z',
  sourcePublishedAt: deal.sourcePublishedAt,
  sourcePublishedAtSource: 'instagram-graph-timestamp',
  graphAccepted: true,
};
const assess = (record = deal, evidence, at = now) => assessInstagramFiniteRangeEnd(record, evidence, at);

const afterMenu = new Date('2026-12-19T00:00:00Z');
function approvedMenu(metaGraphCaption = 'Unser neues Wochenmenü vom 14.12. bis 18.12. ist da. Jede Menge italienische Küche. Mo–Fr, 11:30–14:00 Uhr') {
  const original = {
    id: 'meta-ig-18106761872167127', brand: 'NUJE', url: 'https://www.instagram.com/p/Dg5uXzcCKkG/',
    title: 'Espresso um 1 € zum Mittagsmenü bei NUJE',
    description: 'Vom 14. bis 18. Dezember 2026 gibt es ein Mittagsmenü. Espresso dazu kostet 1 € extra.',
    sourcePublishedAt: '2026-12-13T20:21:13.000Z', sourcePublishedAtSource: 'url.instagramShortcode',
    approvedAt: '2026-12-14T10:08:09.997Z', pipelineLifecycle: { stage: 'published', manualDecision: 'approved',
      manualDecisionAt: '2026-12-14T10:08:09.000Z', publishedAt: '2026-12-14T10:10:03.000Z' },
    metaGraphCaption, metaGraphVerified: true, metaGraphVerifiedAt: '2026-12-14T07:25:03.449Z',
    metaGraphAccepted: true, metaGraphIsRepost: false, metaGraphMediaId: '18106761872167127',
    evidence: { mediaId: '18106761872167127' }, validFrom: '2026-12-14', validUntil: '2026-12-18',
    expires: '2026-12-18T23:59:59.999Z', expirySource: 'url.contentHints.title', expiresSource: 'text',
    validity: { expiryDate: '2026-12-18', expirySource: 'url.contentHints.title' }, expiryKind: 'range', dateConfidence: 'high',
  };
  original.approvedExpiryEvidence = captureApprovedExpiryEvidence(original,
    { sourceText: metaGraphCaption, verifiedAt: '2026-12-14T10:08:10.047Z', now: afterMenu });
  assert.ok(original.approvedExpiryEvidence);
  return original;
}

test('one approved Monday–Friday menu range with separate hours expires only after its full final day', () => {
  const menu = approvedMenu();
  const current = { ...latest, mediaId: menu.metaGraphMediaId, url: menu.url, isRepost: false,
    sourcePublishedAt: menu.sourcePublishedAt, verifiedAt: menu.metaGraphVerifiedAt, caption: menu.metaGraphCaption };
  for (const latestEvidence of [current, undefined]) {
    assert.equal(assessAutomaticExpiry(menu, { latestEvidence, now: new Date('2026-12-18T15:00:00Z') }).eligible, false);
    const result = assessAutomaticExpiry(menu, { latestEvidence, now: afterMenu });
    assert.equal(result.eligible, true);
    assert.equal(result.reason, 'confirmed-original-instagram-campaign-range');
    assert.equal(result.validUntil, '2026-12-18');
    assert.equal(assessAutomaticExpiry(menu, { latestEvidence, now: afterMenu, edits: [{ dealId: menu.id, forceKeep: true }] }).eligible, false);
  }
  for (const patch of [{ isRepost: true }, { graphAccepted: false }, { caption: menu.metaGraphCaption + ' Verlängert!' },
    { ocrText: 'Bis 31.12.2026' }, { mediaId: '18106761872167128' }]) {
    assert.equal(assess(menu, { ...current, ...patch }, afterMenu), null, JSON.stringify(patch));
  }
});

test('menu hints alone never override changed, missing, ambiguous or recurring evidence', () => {
  const menu = approvedMenu();
  for (const patch of [{ approvedExpiryEvidence: undefined }, { brand: 'Wochenmenü' }, { expiryEstimated: true },
    { metaGraphCaption: menu.metaGraphCaption + ' Update' }, { liveEditedFields: ['validUntil'] },
    { description: 'Vom 14. bis 23. Dezember 2026' }, { metaGraphIsRepost: true }, { metaGraphAccepted: false }]) {
    assert.equal(assess({ ...menu, ...patch }, undefined, afterMenu), null, JSON.stringify(patch));
  }
  for (const alternative of ['Jede Woche, Mo–Fr, 11:30–14:00 Uhr', 'Mo–Sa, 11:30–14:00 Uhr',
    'Mo–Fr, 16:00–14:00 Uhr', 'Mo–Fr, 11:30–14:00 Uhr und 18:00–22:00 Uhr', 'Mo–Fr, 11:30–14:00 Uhr, danach weiterhin erhältlich']) {
    assert.equal(assess(approvedMenu('Wochenmenü vom 14.12. bis 18.12. ' + alternative), undefined, afterMenu), null, alternative);
  }
});

test('a verified original caption and shortcode confirm the stored end of a weekday campaign', () => {
  const result = assess();
  assert.deepEqual(result, { end: '2026-11-15', evidence: [caption], originalPostPublishedAt: '2026-11-03T10:56:59.843Z' });
  assert.deepEqual(assess(deal, latest), result);
  assert.deepEqual(assess(deal, { ...latest, graphAccepted: false, blockingReason: 'offer-expired' }), result);
  assert.deepEqual(assess({ ...deal, metaGraphBlockingReason: 'offer-expired' }), result);
  assert.equal(assess({ ...deal, validFrom: '2026-11-02', expiryKind: 'range' }).end, '2026-11-15');
});

test('unverified capture, wrong post or timestamps and unknown structured bounds never prove expiry', () => {
  for (const patch of [
    { metaGraphVerified: false },
    { metaGraphVerifiedAt: '' },
    { metaGraphMediaId: '' },
    { metaGraphRejection: 'offer-expired' },
    { metaGraphBlockingReason: 'source-blocked' },
    { ownerUsername: '' },
    { approvedAt: null },
    { sourcePublishedAt: '2025-11-03T10:56:59.000Z' },
    { sourcePublishedAtSource: 'discoveredAt' },
    { evidencePostUrl: 'https://www.instagram.com/p/DfVARy_I2AK/' },
    { isReshare: true },
    { validUntil: undefined },
    { validUntil: '2027-11-15' },
    { validUntil: '2026-11-17' },
    { validFrom: '2026-11-04' },
    { validity: { expiryDate: '2026-11-17' } },
    { dateConfidence: 'low' },
  ]) {
    assert.equal(assess({ ...deal, ...patch }), null, JSON.stringify(patch));
  }
});

test('latest source refusals, new dates and contradiction in edited copy veto old evidence', () => {
  for (const update of [
    { graphAccepted: false },
    { graphAccepted: false, blockingReason: 'access-restricted' },
    { blockingReason: 'offer-expired' },
    { mediaId: '01234567890123456' },
    { verifiedAt: '2026-11-03T12:00:00Z' },
    { verifiedAt: '2026-11-21T12:00:00Z' },
    { sourcePublishedAt: '2026-11-04T12:00:00Z' },
    { url: 'https://www.instagram.com/p/DfVARy_I2AK/' },
    { caption: 'Jeden Montag bis Samstag 26% Rabatt.', ocrText: caption },
    { caption: 'Von 02.11. bis 22.11. bekommt ihr jeden Montag bis Samstag Rabatt.' },
    { ocrText: 'Gültig bis 20.11.2026' },
  ]) {
    assert.equal(assess(deal, { ...latest, ...update }), null, JSON.stringify(update));
  }
  for (const description of [
    'Ab dem 16. November gilt der Rabatt weiter.',
    'Vom 2. bis 22. November auf ausgewählte Snacks.',
    'Vom 3. bis 15. November auf ausgewählte Snacks.',
    'Die Aktion wurde verlängert.',
  ]) {
    assert.equal(assess({ ...deal, description }), null, description);
  }
});

test('a weekday pattern alone, unrelated timing and ambiguous or continued campaigns stay visible', () => {
  for (const metaGraphCaption of [
    'Jeden Montag bis Samstag bekommt ihr Rabatt.',
    'Von 02.11. bis 15.11. läuft unser Gewinnspiel. Rabatt gibt es jeden Montag bis Samstag.',
    'Von 02.11. bis 15.11. sind Renovierungsarbeiten. Jeden Montag bis Samstag gibt es Rabatt.',
    'Von 02.11. bis 15.11. bekommt ihr jeden Montag bis Samstag Rabatt. Danach weiterhin zum Angebot.',
    'Nicht nur von 02.11. bis 15.11. bekommt ihr jeden Montag bis Samstag Rabatt.',
    'Von 02.11. bis 15.11. bekommt ihr jeden Montag bis Samstag Rabatt. Ab 15.11. gilt die Aktion weiter.',
    'Von 02.11. bis 15.11. bekommt ihr jeden Montag bis Samstag Rabatt. Neue Frist bis 21.11',
    'Von 02.11. bis 15.11. und von 02.12. bis 15.12. bekommt ihr jeden Montag bis Samstag Rabatt.',
    'Repost: Von 02.11. bis 15.11. bekommt ihr jeden Montag bis Samstag Rabatt.',
    'Von 02.11.2025 bis 15.11. bekommt ihr jeden Montag bis Samstag Rabatt.',
    'Von 31.10. bis 15.11. bekommt ihr jeden Montag bis Samstag Rabatt. Siehe https://www.instagram.com/p/DfVARy_I2AK/',
  ]) {
    assert.equal(assess({ ...deal, metaGraphCaption }), null, metaGraphCaption);
  }
});
