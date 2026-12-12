import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { dailyAvailabilityReason, weeklyRedeemableDays } from '../scraper/daily-featured-policy.js';
import { matchingScheduledOffer, parseScheduledOfferDays, scheduledOfferPeriod } from '../scraper/explicit-offer-period.js';
import { captureApprovedExpiryEvidence, readApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { maintainDeals } from './automatic-deal-maintenance.mjs';

const now = new Date('2026-12-12T10:00:00Z');
const policy = { version: 1, enabled: true, automaticExpiry: true, maxNewHidesPerRun: 5 };
const weekly = 'Bis Ende Dezember gibt’s jeden Sonntag von 12:00 bis 17:00 Uhr eine kostenlose Kinderspeise pro Kind bis 12 Jahre.';
const separate = 'Gratis Lebkuchen am 8. & 12. Dezember in Wien.';
function example(text = weekly, anonymized = false) {
  const owner = anonymized ? '' : 'merchant', type = anonymized ? 'unknown' : 'merchant';
  const isWeekly = text === weekly;
  const published = isWeekly ? '2026-12-03T16:17:47.000Z' : '2026-12-05T10:50:45.000Z';
  const url = isWeekly ? 'https://www.instagram.com/p/DgfikGWMXMf/' : 'https://www.instagram.com/p/DgkGupijf43/';
  const id = isWeekly ? '17985483531004896' : '18117605237596438';
  const end = isWeekly ? '2026-12-31' : '2026-12-12';
  const stamp = end + 'T23:59:59.999Z';
  const deal = { id: 'meta-ig-' + id, url, title: isWeekly ? 'Kostenlose Kinderspeise' : 'Gratis Lebkuchen',
    description: text, brand: 'Fixture', caption: text, metaGraphCaption: text, metaGraphVerified: true,
    approvedAt: '2026-12-08T17:00:00Z', pipelineLifecycle: { manualDecision: 'approved' },
    metaGraphVerifiedAt: '2026-12-08T16:40:00Z', metaGraphMediaId: id, metaGraphAccepted: true,
    metaGraphIsRepost: false, ownerUsername: owner, merchantUsername: owner, sourceAccountType: type,
    evidence: { mediaId: id, username: owner }, sourcePublishedAt: published, sourcePublishedAtSource: 'url.instagramShortcode',
    validUntil: end, expirySource: 'deal.structured', expiresSource: 'text', expiryKind: 'end',
    expires: stamp, expiryDisplayText: stamp, expiresOriginal: stamp,
    validity: { status: 'ok', expirySource: 'deal.structured', expiryDate: end, finalUrl: url } };
  const proof = { sourceText: text, verifiedAt: '2026-12-08T17:00:01.000Z', now };
  deal.approvedExpiryEvidence = captureApprovedExpiryEvidence(deal, proof);
  const post = { url, caption: text, mediaId: id, ownerUsername: owner, sourceAccountType: type, isRepost: false,
    sourcePublishedAtSource: 'instagram-graph-timestamp', graphAccepted: true, verifiedAt: '2026-12-12T08:00:00Z',
    sourcePublishedAt: new Date(Date.parse(published) + 18000).toISOString() };
  const receipt = deal.approvedExpiryEvidence;
  const period = scheduledOfferPeriod(parseScheduledOfferDays(text, { referenceDate: published }));
  const reviewed = { ...policy, reviewedOfferSchedules: { [deal.id]: { url, owner, accountType: type,
    inputBinding: receipt.bindingHash, sourceHash: receipt.sourceHash,
    resultBinding: captureApprovedExpiryEvidence({ ...deal, ...period }, proof).bindingHash,
    copyHash: createHash('sha256').update(JSON.stringify([deal.title, deal.description])).digest('hex') } } };
  return { deal, post, reviewed };
}
const run = (deal, post, opts = {}) => maintainDeals([deal], { policy, now, scheduledExpiryOnly: true,
  sourceEvidence: new Map([[deal.id, post]]), ...opts });

test('calendar availability skips every gap, checks Vienna start and finish, and keeps future occurrences', () => {
  for (const text of [weekly, separate]) {
    const { deal, post } = example(text);
    const [fixed] = run(deal, post).deals;
    const receipt = readApprovedExpiryEvidence(fixed, { now });
    assert.equal(receipt.verifiedAt, deal.approvedExpiryEvidence.verifiedAt);
    assert.equal(receipt.sourceHash, deal.approvedExpiryEvidence.sourceHash);
    assert.equal(run(fixed, post).changed, false);
    assert.equal(run(fixed, post, { scheduledExpiryOnly: false }).changed, false);
    const schedule = matchingScheduledOffer(fixed);
    assert.ok(schedule);
    const reason = at => dailyAvailabilityReason(fixed, new Date(at), { verified: true });
    if (text === weekly) {
      assert.equal(reason('2026-12-12T12:00Z'), 'wrong_weekday');
      assert.equal(reason('2026-12-13T10:59:59Z'), 'later_today');
      assert.equal(reason('2026-12-13T11:00Z'), '');
      assert.equal(reason('2026-12-13T15:59:59Z'), '');
      assert.equal(reason('2026-12-13T16:00Z'), 'ended_today');
      assert.deepEqual(weeklyRedeemableDays(fixed, now, { verified: true }), ['2026-12-13']);
      assert.deepEqual(run(fixed, post, { now: new Date('2026-12-13T16:00Z') }).deals, [fixed]);
    } else {
      for (const day of ['08','09','10','11','12'])
        assert.equal(reason('2026-12-' + day + 'T12:00Z'), ['08','12'].includes(day) ? '' : 'wrong_weekday');
      assert.deepEqual(weeklyRedeemableDays(fixed, new Date('2026-12-07T10:00Z')), ['2026-12-08','2026-12-12']);
    }
    const deadline = Date.parse(schedule.expires) + (text === weekly ? 0 : 1);
    const after = { now: new Date(deadline) };
    assert.deepEqual(run(fixed, post, { now: new Date(deadline - 1) }).deals, [fixed]);
    for (const observation of [post, null, { ...post, graphAccepted: false, graphRejection: 'post-too-old', blockingReason: 'post-too-old' }]) {
      const expired = run(fixed, observation, after);
      assert.equal(expired.deals.length, 0);
      assert.deepEqual(expired.state.hidden[0].originalDeal, fixed);
    }
    assert.equal(run(fixed, post, { ...after, policy: { ...policy, maxNewHidesPerRun: 0 } }).report.expiry.deferredCount, 1);
    assert.equal(run(fixed, post, { ...after, edits: [{ dealId: fixed.id, forceKeep: true }] }).deals.length, 1);
  }
});

test('repair the old publication writer’s ISO-only date labels only with the original intact receipt', () => {
  for (const text of [weekly, separate]) {
    const { deal, post, reviewed } = example(text, true);
    const [fixed] = run(deal, post, { policy: reviewed }).deals;
    const flat = { ...fixed, expiresOriginal: fixed.expires, expiryDisplayText: fixed.expires,
      expiresPrecision: 'day', ...(text === separate ? { expiryKind: 'end', dateConfidence: 'low' } : {}) };
    assert.equal(readApprovedExpiryEvidence(flat, { now }), null);
    for (const scheduledExpiryOnly of [true, false]) {
      const opts = { policy: reviewed, scheduledExpiryOnly };
      assert.deepEqual(run(flat, post, opts).deals, [fixed]);
      assert.deepEqual(run(fixed, post, opts).report.corrected, []);
      for (const patch of [{ validUntil: '2026-12-29' }, { expires: '2026-12-30' }, { title: 'Neuer Titel' },
        { expiryDisplayText: 'Bis 31.12.' }, { approvedExpiryEvidence: undefined }, { liveEditedFields: ['expires'] }]) {
        const changed = { ...flat, ...patch };
        assert.deepEqual(run(changed, post, opts).deals, [changed]);
      }
      assert.deepEqual(run(flat, { ...post, caption: text + ' Verschoben' }, opts).deals, [flat]);
    }
  }
});

test('legacy attribution is usable only under a reviewed, exact source, copy and period binding', () => {
  const { deal, post, reviewed } = example(separate, true);
  assert.equal(run(deal, post).changed, false);
  const [fixed] = run(deal, post, { policy: reviewed }).deals;
  assert.ok(matchingScheduledOffer(fixed));
  const now = new Date('2026-12-13T01:00Z');
  for (const patch of [{ title: 'Neues Angebot' }, { ownerUsername: 'new' }, { description: 'Eine andere Aktion' },
    { expires: '2026-12-12T10:00Z' }, { approvedAt: '2026-12-10T00:00Z' }, { expiryEstimated: true }]) {
    assert.equal(run({ ...deal, ...patch }, post, { policy: reviewed }).changed, false);
    assert.equal(run({ ...fixed, ...patch }, post, { policy: reviewed, now }).deals.length, 1);
  }
  assert.equal(run(fixed, post, { policy, now }).deals.length, 1);
  assert.equal(run(fixed, post, { policy: reviewed, now }).deals.length, 0);
});

test('no change or removal with contradicting source, unsafe evidence or owner locks', () => {
  const { deal, post } = example();
  const [fixed] = run(deal, post).deals;
  const now = new Date('2026-12-30T18:00Z');
  for (const description of ['Nur am 29 Dezember', 'Jeden Tag gültig', 'Aktion verschoben']) {
    const edits = [{ dealId: deal.id, description }];
    for (const options of [{ edits }, {}]) {
      assert.equal(run({ ...deal, description }, post, options).changed, false);
      assert.equal(run({ ...fixed, description }, post, { ...options, now }).deals.length, 1);
    }
  }
  for (const field of ['title', 'description']) {
    const edits = [{ dealId: deal.id, [field]: deal[field] }];
    assert.equal(run(deal, post, { edits }).changed, false);
    assert.equal(run({ ...fixed, liveEditedFields: [field] }, post, { now }).deals.length, 1);
  }
  for (const patch of [{ mediaId: '0000000000' }, { caption: weekly + ' Verlängert!' }, { isRepost: true },
    { verifiedAt: '2027-01-01T10:00Z' }, { blockingReason: 'removed' }, { sourcePublishedAt: '2026-12-02T10:00Z' },
    { ocrText: 'Jeden Tag' }, { ownerUsername: 'other' }]) {
    assert.equal(run(deal, { ...post, ...patch }).changed, false);
    assert.equal(run(fixed, { ...post, ...patch }, { now }).deals.length, 1);
  }
  for (const edit of [{ hidden: true }, { restoreDeal: true }, { validUntil: deal.validUntil }, { clearFields: ['validFrom'] }]) {
    const edits = [{ dealId: deal.id, ...edit }];
    assert.equal(run(deal, post, { edits }).changed, false);
    assert.equal(run(fixed, post, { edits, now }).deals.length, 1);
  }
  for (const patch of [{ editedInSlack: true }, { expiryEstimated: true }, { validityText: 'Abends' },
    { description: 'Nur am 12.12.' }, { approvedExpiryEvidence: null }, { liveEditedFields: ['expires'] }])
    assert.equal(run({ ...deal, ...patch }, post).changed, false);
  assert.equal(run(deal, null).changed, false);
  assert.equal(run(deal, { ...post, verifiedAt: '2026-12-09T10:00Z' }).changed, false);
});
