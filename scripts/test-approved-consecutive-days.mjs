import test from 'node:test';
import assert from 'node:assert/strict';
import { assessAutomaticExpiry, maintainDeals } from './automatic-deal-maintenance.mjs';
import { captureApprovedExpiryEvidence, readApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { normalizeDealExpiry } from '../scraper/expiry-utils.js';
import { assessLiveDealSourceConsistency } from './live-deal-source-consistency.mjs';

const now = new Date('2026-12-12T08:30:00Z');
const after = new Date('2026-12-13T23:00:00Z');
const policy = { version: 1, enabled: true, automaticExpiry: true, maxNewHidesPerRun: 5 };
const id = 'meta-ig-18151900213560543', mediaId = '18151900213560543', owner = 'dahabdoener';
const url = 'https://www.instagram.com/reel/DgsHjRaI8oL/';
const caption = 'Achtung❗️ 1+1 Aktion: Zu jedem Döner 1 Döner GRATIS🔥 📍Rußbergstraße 9, 1210 Wien ⏰ 12.12 und 13.12 #fy #viral #wien #angebot #döner';
const latest = { mediaId, url, ownerUsername: owner, caption, isRepost: false, sourceAccountType: 'merchant',
  graphAccepted: true, verifiedAt: '2026-12-12T06:40:01.683Z', sourcePublishedAt: '2026-12-08T13:33:05.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp' };
const title = 'Zu jedem Döner ein zweiter gratis';
const edits = [{ dealId: id, title, photoUrl: 'https://freefinder.at/example.jpg', clearFields: [] }];
const first = '2026-12-12T23:59:59.999Z', last = '2026-12-13T22:59:59.999Z';
function legacy(text = caption) {
  const deal = { id, url, title, brand: 'Dahab Döner', description: 'Details werden ergänzt. ' + text,
    approvedAt: '2026-12-08T17:39:26.943Z', pipelineLifecycle: { manualDecision: 'approved', manualDecisionAt: '2026-12-08T17:39:26.000Z' },
    caption: text, metaGraphCaption: text, metaGraphVerified: true, metaGraphVerifiedAt: '2026-12-08T16:25:19.331Z',
    sourcePublishedAt: '2026-12-08T13:31:52.000Z', sourcePublishedAtSource: 'url.instagramShortcode',
    metaGraphIsRepost: false, metaGraphAccepted: true, metaGraphMediaId: mediaId, evidence: { mediaId, username: owner },
    sourceAccountType: 'merchant', ownerUsername: owner, merchantUsername: owner, expires: first, expiresOriginal: first,
    expiresSource: 'text', expirySource: 'deal.structured', expiryKind: 'end', validUntil: '2026-12-12',
    expiryDisplayText: first, expiresPrecision: 'day', dateConfidence: 'low',
    validity: { expiryDate: first, expirySource: 'deal.structured', status: 'warning' },
    liveEditedFields: ['photoUrl', 'title'], liveEditedAt: '2026-12-12T08:00:00Z' };
  deal.approvedExpiryEvidence = captureApprovedExpiryEvidence(deal, { now, sourceText: text, verifiedAt: '2026-12-08T17:39:26.981Z' });
  return deal;
}
const run = (deal, opts = {}, post = latest) => maintainDeals([deal], { policy, now, edits,
  sourceEvidence: new Map([[id, post]]), ...opts });

test('repair the collapsed approved period atomically in full and scheduled passes, preserving approval and copy', async () => {
  for (const scheduledExpiryOnly of [false, true]) {
    const old = legacy(), result = run(old, { scheduledExpiryOnly });
    const [deal] = result.deals;
    assert.deepEqual(result.report.corrected.map(row => row.method), ['approved-original-consecutive-days']);
    assert.equal(old.expires, first);
    assert.equal(deal.title, title);
    assert.equal(deal.description, old.description);
    assert.equal(deal.expiryKind, 'range');
    assert.equal(deal.validFrom, '2026-12-12');
    assert.equal(deal.validUntil, '2026-12-13');
    assert.equal(deal.validOn, undefined);
    assert.equal(deal.expires, last);
    assert.equal(deal.expiryDisplayText, '12.12.2026 bis 13.12.2026');
    assert.equal(deal.validity.expiryDate, deal.validUntil);
    assert.equal(deal.validity.status, 'warning');
    const receipt = readApprovedExpiryEvidence(deal, { now });
    for (const field of ['sourceHash', 'sourceUrl', 'verifiedAt', 'approvedAt', 'manualDecisionAt'])
      assert.equal(receipt[field], old.approvedExpiryEvidence[field]);
    assert.notEqual(receipt.bindingHash, old.approvedExpiryEvidence.bindingHash);
    assert.equal(receipt.period.validUntil, deal.validUntil);
    assert.deepEqual(await normalizeDealExpiry(structuredClone(deal), { now, allowUrlLookup: false }), deal);
    assert.equal(run(deal, { scheduledExpiryOnly }).changed, false);
  }
});

test('Vienna midnight after day two is the first eligible cleanup; respect hide caps and explicit keeps', () => {
  const [fixed] = run(legacy()).deals;
  for (const at of ['2026-12-12T09:00:00Z', '2026-12-12T23:00:00Z', '2026-12-13T13:00:00Z', last]) {
    const check = run(fixed, { now: new Date(at), scheduledExpiryOnly: true });
    assert.equal(check.report.expiry.assessments[0].eligible, false, at);
    assert.deepEqual(check.deals, [fixed]);
  }
  for (const post of [latest, null, { ...latest, graphAccepted: false, graphRejection: 'offer-expired', blockingReason: 'offer-expired' }]) {
    const expired = run(fixed, { now: after, scheduledExpiryOnly: true }, post);
    assert.equal(expired.report.hidden[0]?.reason, 'confirmed-original-consecutive-days');
    assert.deepEqual(expired.deals, []);
    assert.deepEqual(expired.state.hidden[0].originalDeal, fixed);
  }
  assert.equal(run(fixed, { now: after, policy: { ...policy, maxNewHidesPerRun: 0 } }).report.expiry.deferredCount, 1);
  assert.deepEqual(run(fixed, { now: after, edits: [{ dealId: id, forceKeep: true }] }).deals, [fixed]);
});

test('no extension from an old, missing, different or blocked source, and no removal on a conflicting observation', () => {
  const old = legacy(), [fixed] = run(old).deals;
  for (const patch of [{ ownerUsername: 'other' }, { mediaId: '000000000000' }, { url: 'https://www.instagram.com/p/other/' },
    { sourcePublishedAt: '2026-12-08T13:40:00Z' }, { graphAccepted: false, blockingReason: 'offer-withdrawn' },
    { isRepost: true }, { ocrText: 'Gültig bis 14.12.' }, { caption: caption.replace('13.12', '14.12') }]) {
    const post = { ...latest, ...patch };
    assert.deepEqual(run(old, {}, post).deals, [old]);
    assert.equal(assessAutomaticExpiry(fixed, { now: after, latestEvidence: post }).eligible, false);
  }
  for (const post of [null, { ...latest, verifiedAt: '2026-12-10T12:00:00Z' },
    { ...latest, graphAccepted: false, graphRejection: 'post-too-old' }])
    assert.deepEqual(run(old, {}, post).deals, [old]);
  assert.deepEqual(run(old, { now: after }).deals, [old]);
});

test('unrepaired first-day output is marked for review without a second writer or quarantine', () => {
  const old = legacy(), [fixed] = run(old).deals;
  for (const latestEvidence of [undefined, latest]) {
    const audit = deal => assessLiveDealSourceConsistency(deal, { now, latestEvidence, edits });
    const row = audit(old);
    assert.equal(row.status, 'review');
    assert.equal(row.issues[0].code, 'consecutive-offer-days-mismatch');
    assert.equal(row.quarantineEligible, false);
    assert.equal(row.patch, null);
    assert.equal(audit(fixed).status, 'consistent');
  }
});

test('manual edits, changed proof, conflicting terms, clocks or nonconsecutive dates block automatic repair', () => {
  const old = legacy();
  for (const patch of [{ liveEditedFields: ['validity'] }, { slackEditedFields: ['validFrom'] },
    { editedInSlack: true }, { communityDateReview: true }, { forceKeep: true }, { liveForceKeep: true }, { expiryEstimated: true },
    { campaignId: 'paid' }, { metaGraphIsRepost: true }, { merchantUsername: 'another' },
    { description: 'Gültig nur am 12.12.' }, { title: 'Gratis Döner bis 15 Uhr' }, { validityText: 'Nur am Samstag' },
    { approvedExpiryEvidence: null }, { approvedExpiryEvidence: { ...old.approvedExpiryEvidence, sourceText: caption + '!' } }]) {
    const row = { ...old, ...patch };
    assert.deepEqual(run(row).deals, [row], JSON.stringify(patch));
  }
  for (const edit of [{ validUntil: '2026-12-12' }, { clearFields: ['validOn'] }, { expiryEstimated: true }, { restoreDeal: true }, { hidden: true }])
    assert.deepEqual(run(old, { edits: [{ dealId: id, ...edit }] }).deals, [old]);
  for (const text of ['12.12 und 14.12', '12.12 oder 14.12', '12.12 und 13.12 bis 18 Uhr', '12.12 und 13.12 und 14.12']) {
    const changed = legacy(caption.replace('12.12 und 13.12', text));
    assert.deepEqual(run(changed, {}, { ...latest, caption: changed.caption }).deals, [changed]);
  }
});

test('a gap between two stated dates is never treated as a continuous range', () => {
  const old = legacy('Gratis Kaffee am 12.12 und 14.12 in Wien');
  old.title = 'Gratis Kaffee';
  old.liveEditedFields = ['photoUrl'];
  const [fixed] = run(old, { edits: [] }, { ...latest, caption: old.caption }).deals;
  assert.equal(fixed.expiryKind, 'date-list');
  assert.equal(fixed.validFrom, undefined);
  assert.equal(fixed.validUntil, '2026-12-14');
  assert.equal(fixed.expiryDisplayText, 'Samstag, 12.12.2026 und Montag, 14.12.2026');
});
