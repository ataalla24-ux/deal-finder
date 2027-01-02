import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { captureApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { createLieferandoOfferObservation, lieferandoClaimHash } from '../scraper/lieferando-offer-validity.js';
import { assessAutomaticExpiry, scheduleCampaignBinding } from './automatic-deal-maintenance.mjs';
import { runLiveDealIntegrity, publicationWindowBinding, reconcileLieferandoFreshness, finalizeIntegrityStatus, INTEGRITY_STATUS, INTEGRITY_REPORT, INTEGRITY_STATE } from './live-deal-integrity.mjs';

const now = new Date('2026-11-28T10:00:00Z');
const read = (root, file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const write = (root, file, value) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), JSON.stringify(value) + '\n'); };
function fixture(t, deals, edits = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deal-integrity-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'docs/deals.json', { deals, totalDeals: deals.length });
  write(root, 'docs/live-deal-edits.json', { edits });
  write(root, 'reviews/live-deal-integrity-policy.json', { version: 1, enabled: true,
    confirmedExpirySweep: true, confirmedDuplicateRemoval: true, confirmedSourceConflictQuarantine: true,
    sourceBackedCorrections: true, expectedCheckIntervalMinutes: 60 });
  write(root, 'reviews/automatic-maintenance-policy.json', { version: 1, enabled: true,
    automaticExpiry: true, automaticLocalCopy: false, maxNewHidesPerRun: 5, maxAiCandidatesPerRun: 0, protectedMerchants: ['Wolt'] });
  return root;
}
function offer(id, { expired = false, conflict = false, ...patch } = {}) {
  const end = expired ? '2026-11-27' : '2026-12-07';
  const deal = { id, brand: 'Testcafé', title: conflict ? 'Gratis Kaffee' : 'Kaffee für 3 €',
    description: 'Kaffee im Testcafé.', url: `https://merchant.example/${id}`,
    approvedAt: '2026-11-26T10:00:00Z', validUntil: end, expiryKind: 'end',
    expires: `${end}T23:59:59.999Z`, expiresOriginal: `Gültig bis ${expired ? '27.11.2026' : '07.12.2026'}`, ...patch };
  deal.approvedExpiryEvidence = captureApprovedExpiryEvidence(deal, { now, verifiedAt: deal.approvedAt,
    sourceText: `Kaffee ist nicht gratis und kostet 3 €. Gültig bis ${expired ? '27.11.2026' : '07.12.2026'}.` });
  assert.ok(deal.approvedExpiryEvidence); return deal;
}

test('a real full sweep removes more than five confirmed ends and accounts for every input without network', async t => {
  const deals = [...Array.from({ length: 8 }, (_, i) => offer(`expired-${i}`, { expired: true })),
    offer('future'), { id: 'unknown', title: 'Kaffeeaktion', url: 'https://merchant.example/unknown' }];
  const root = fixture(t, deals), before = fs.readFileSync(path.join(root, 'docs/deals.json'), 'utf8');
  let requests = 0; const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { requests++; throw Error('No network permitted'); };
  try {
    const preview = await runLiveDealIntegrity({ root, now, apply: false });
    assert.equal(preview.report.assessedCount, 10);
    assert.equal(preview.report.expired.length, 8);
    assert.deepEqual(preview.deals.map(deal => deal.id), ['future', 'unknown']);
    assert.equal(fs.readFileSync(path.join(root, 'docs/deals.json'), 'utf8'), before);
    assert.equal(fs.existsSync(path.join(root, INTEGRITY_REPORT)), false);
    const applied = await runLiveDealIntegrity({ root, now });
    assert.equal(applied.report.expired.length, 8);
    const status = read(root, INTEGRITY_STATUS);
    assert.equal(status.assessedCount, 10); assert.equal(status.liveCount, 2); assert.equal(status.expiredRemoved, 8);
    assert.equal(read(root, 'reviews/automatic-deal-maintenance-state.json').hidden.length, 8);
    assert.ok(status.reviewRequired > 0); assert.equal(requests, 0);
    const repeat = await runLiveDealIntegrity({ root, now });
    assert.equal(repeat.changed, false); assert.equal(repeat.report.expired.length, 0);
  } finally { globalThis.fetch = originalFetch; }
});

const calendarNow = new Date('2026-12-14T10:42:00Z');
function reviewedCalendar(id, single = false) {
  const at = '2026-12-09T08:00:00Z', end = '2026-12-12';
  const literal = single ? 'am 12.12 um 17:00' : '09.12.2026 bis 12.12.2026';
  const source = single ? 'slack.community-human-review' : 'deal.reviewed-period';
  return { id: 'community:' + id, submissionId: id, originSource: 'community-submission',
    brand: 'Testcafé ' + id, title: 'Kaffee zum Aktionspreis', description: 'Gültigkeit: ' + literal,
    submittedAt: '2026-12-05T10:00:00Z', url: 'https://merchant.example/' + id, approvedAt: at,
    pipelineLifecycle: { stage: 'published', manualDecision: 'approved', manualDecisionAt: at, publishedAt: '2026-12-09T08:00:01Z' },
    communityDateReview: { literal, at, yearAnchoredToSubmission: single },
    expiryKind: single ? 'single' : 'range', dateConfidence: 'high', expiresOriginal: literal, expiryDisplayText: literal,
    expirySource: source, expiresSource: source, validity: { status: 'warning', expiryDate: end, expirySource: source },
    ...(single ? { validOn: end, expires: end } : { validFrom: '2026-12-09', validUntil: end, expires: end + 'T23:59:59.999Z' }) };
}

test('elapsed reviewed periods are held without inventing independent evidence or disclosing private Community fields', async t => {
  const single = reviewedCalendar('clock', true), range = reviewedCalendar('range');
  single.communityDateReview.user = 'private-reviewer'; single.pipelineLifecycle.manualDecisionUser = 'private-reviewer';
  single.submittedContent = 'private-draft'; single.slackFormEditTs = '123.456';
  const merchant = { ...reviewedCalendar('merchant'), id: 'merchant', originSource: 'merchant', expirySource: 'url.contentHints.title',
    expiresSource: 'text', expiresOriginal: '09.12.2026–12.12.2026', expiryDisplayText: '09.12.2026–12.12.2026',
    liveEditedFields: ['expiresOriginal', 'expiryDisplayText'], liveEditedAt: '2026-12-09T10:00:00Z' };
  merchant.validity.expirySource = merchant.expirySource;
  delete merchant.communityDateReview; delete merchant.submissionId;
  const edit = { dealId: merchant.id, url: merchant.url, updatedAt: merchant.liveEditedAt,
    expiresOriginal: merchant.expiresOriginal, expiryDisplayText: merchant.expiryDisplayText };
  const deals = [single, range, merchant], root = fixture(t, deals, [edit]);
  const result = await runLiveDealIntegrity({ root, now: calendarNow });
  assert.equal(result.deals.length, 0);
  assert.equal(result.report.expired.length, 0);
  assert.equal(result.report.quarantined.length, 3);
  assert.ok(result.report.quarantined.every(row => row.kind === 'reviewed-public-period-elapsed'
    && row.decision.publicPeriodEnd === '2026-12-12' && row.decision.independentlyConfirmed === false));
  assert.equal(read(root, INTEGRITY_STATUS).reviewedPeriodsQuarantined, 3);
  assert.equal(read(root, INTEGRITY_STATUS).expiredRemoved, 0);
  assert.equal(read(root, INTEGRITY_STATE).quarantined.length, 3);
  assert.doesNotMatch(JSON.stringify(read(root, INTEGRITY_STATE)), /private-reviewer|private-draft/);
  write(root, 'docs/deals.json', { deals });
  const replay = await runLiveDealIntegrity({ root, now: calendarNow });
  assert.equal(replay.deals.length, 0);
  assert.equal(replay.state.quarantined.length, 3);
  // Review the actual incoming metadata again. A prior hold is not a ban.
  write(root, 'docs/deals.json', { deals: [single, range, merchant] });
  write(root, 'docs/live-deal-edits.json', { edits: [{ dealId: range.id, restoreDeal: range },
    { dealId: single.id, forceKeep: true }, { ...edit, expiryDisplayText: 'bis 21.12.2026' }] });
  assert.equal((await runLiveDealIntegrity({ root, now: calendarNow })).deals.length, 3);
});

test('calendar-only local days include the entire Vienna event day and retain legacy UTC end timestamps', async t => {
  const single = reviewedCalendar('single', true), range = reviewedCalendar('range');
  const root = fixture(t, [single, range]);
  for (const [instant, ids] of [['2026-12-12T16:00:00Z', [single.id, range.id]],
    ['2026-12-12T22:59:59.999Z', [single.id, range.id]], ['2026-12-12T23:00:00Z', [range.id]],
    ['2026-12-13T00:00:00Z', []]]) {
    const result = await runLiveDealIntegrity({ root, now: new Date(instant), apply: false });
    assert.deepEqual(result.deals.map(row => row.id), ids, instant);
  }
  assert.ok(!fs.existsSync(path.join(root, INTEGRITY_STATE)));
});

test('weak, mismatched, recurring, extended, manually protected and unreviewed dates cannot authorize a hold', async t => {
  const single = reviewedCalendar('single', true);
  const root = fixture(t, []);
  for (const patch of [
    { expiryEstimated: true }, { expirySource: 'review-ttl' }, { expiresSource: 'post-age-review-ttl' },
    { expiryKind: 'recurring' }, { dateConfidence: 'low' }, { expiryDisplayText: '13.12.' },
    { validity: { ...single.validity, expiryDate: '2026-12-19' } }, { expires: '2026-12-13' },
    { validOn: '2026-02-31' }, { validFrom: '2026-12-12' }, { approvedAt: undefined }, { pipelineLifecycle: {} },
    { submissionId: 'other' }, { submittedAt: '2025-12-01T10:00:00Z' }, { communityDateReview: undefined },
    { communityDateReview: { ...single.communityDateReview, at: '2026-12-08T10:00:00Z' } },
    { description: 'Jeden Samstag ab 17 Uhr' }, { title: 'Verlängert bis 23. Dezember 2026' },
    { description: 'Gültig bis 19.12.2026' }, { liveEditedFields: ['validOn'] },
    { forceKeep: true }, { liveForceKeep: true }, { isBusiness: true }, { brand: 'Wolt' },
    { metaGraphBlockingReason: 'unavailable' }, { approvedExpiryEvidence: { sourceHash: 'invalid' } },
  ]) {
    write(root, 'docs/deals.json', { deals: [{ ...single, ...patch }] });
    const result = await runLiveDealIntegrity({ root, now: calendarNow, apply: false });
    assert.equal(result.deals.length, 1, JSON.stringify(patch));
  }
});

test('new public-period holds respect the configured cap and both disabling switches', async t => {
  const deals = [reviewedCalendar('first'), reviewedCalendar('second')];
  const root = fixture(t, deals), maintenance = 'reviews/automatic-maintenance-policy.json';
  const policy = { ...read(root, maintenance), maxNewHidesPerRun: 1 };
  write(root, maintenance, policy);
  const first = await runLiveDealIntegrity({ root, now: calendarNow });
  assert.equal(first.deals.length, 1);
  assert.ok(first.report.reviewIds.includes(deals[1].id));
  write(root, 'docs/deals.json', { deals });
  write(root, maintenance, { ...policy, automaticExpiry: false });
  assert.equal((await runLiveDealIntegrity({ root, now: calendarNow })).deals.length, 2);
  write(root, maintenance, policy);
  write(root, INTEGRITY_POLICY_FOR_TEST, { ...read(root, INTEGRITY_POLICY_FOR_TEST), confirmedExpirySweep: false });
  assert.equal((await runLiveDealIntegrity({ root, now: calendarNow })).deals.length, 2);
});

// Three distinct period proofs. Keep these fixtures independent of the rotating production feed.
function datedOffers() {
  const approved = (url, at, day, literal, source = 'deal.structured') => ({
    url, approvedAt: at, pipelineLifecycle: { stage: 'published', manualDecision: 'approved',
      manualDecisionAt: at, publishedAt: new Date(Date.parse(at) + 15000).toISOString() },
    expires: day + 'T23:59:59.999Z', expiresSource: 'text', expiresOriginal: literal,
    expiryDisplayText: literal, expirySource: source, dateConfidence: 'high', expiresPrecision: 'day',
    validity: { status: 'ok', expiryDate: day, expirySource: source, reasons: [], urlStatus: 'HTTP 200', finalUrl: url },
  });
  const merchant = (owner, mediaId, published, verified, caption) => ({
    ownerUsername: owner, merchantUsername: owner, sourceAccountType: 'merchant',
    metaGraphMediaId: mediaId, metaGraphVerified: true, metaGraphIsRepost: false, metaGraphCaption: caption,
    metaGraphVerifiedAt: verified, sourcePublishedAt: published, sourcePublishedAtSource: 'url.instagramShortcode',
  });
  const caption = 'Fischwoche bei Serina! Aktion gültig von: 16.12.2026 – 19.12.2026. Nur solange der Vorrat reicht! 1 kg Meeräsche für 2,99 €.';
  const range = {
    ...approved('https://www.instagram.com/p/DhAo7Cwx_0r/', '2026-12-16T20:47:10Z', '2026-12-19',
      '2026-12-19T23:59:59.999Z', 'url.contentHints.title'),
    ...merchant('serinawien12', '18196229761414721', '2026-12-16T12:48:17.000Z', '2026-12-16T17:24:53Z', caption),
    id: 'meta-ig-18196229761414721', source: 'Instagram', brand: 'Serina', title: '1 kg Meeräsche für 2,99 €',
    description: 'Vom 16. bis 19. Dezember 2026 kostet 1 kg Meeräsche bei Serina 2,99 €.',
    evidence: { mediaId: '18196229761414721', username: 'serinawien12' }, metaGraphAccepted: true,
    expiryKind: 'range', validFrom: '2026-12-16', validUntil: '2026-12-19', liveEditedFields: ['photoUrl'],
  };
  range.approvedExpiryEvidence = captureApprovedExpiryEvidence(range, { sourceText: caption,
    verifiedAt: '2026-12-16T20:47:22Z', now: new Date('2026-12-16T20:47:25Z') });
  assert.ok(range.approvedExpiryEvidence);
  const graph = { url: range.url, mediaId: range.metaGraphMediaId, ownerUsername: range.ownerUsername,
    sourceAccountType: 'merchant', isRepost: false, graphAccepted: true, caption, ocrText: '',
    sourcePublishedAt: '2026-12-16T12:48:35.000Z', sourcePublishedAtSource: 'instagram-graph-timestamp',
    verifiedAt: '2026-12-17T15:49:28Z' };
  const event = 'Der Weihnachtstruck macht Halt bei DerMann. Am 18.12.2026 erleuchtet er ab 16:00 Uhr unsere Filiale. Mit dabei: Topfen- und Nougatbällchen mit 4+1 Aktion.';
  const single = {
    ...approved('https://www.instagram.com/reel/Dgkzm5FifCv/', '2026-12-08T19:40:08Z', '2026-12-18', '18.12.2026'),
    ...merchant('baeckereidermann', '18438857422149681', '2026-12-05T17:22:55.000Z', '2026-12-08T18:55:36Z', event),
    id: 'instagram-ai-611b93513908', source: 'Instagram AI Agent', brand: 'Bäckerei DerMann',
    title: '4+1 auf Topfen- und Nougatbällchen', description: 'Am 18. Dezember 2026 ab 16 Uhr hält der Weihnachtstruck bei DerMann.',
    metaGraphAccepted: false, metaGraphRejection: 'missing-vienna-evidence', evidence: { offerDateSignal: 'DerMann: ' + event },
    expiryKind: 'single', validOn: '2026-12-18', dateConfidence: 'medium', liveEditedFields: ['description', 'photoUrl'],
  };
  const url = 'https://www.drei.at/de/dreiplus/ersparnisse/flixbus/';
  const travel = {
    ...approved(url, '2026-11-02T19:25:41Z', '2026-12-18', '2026-12-18'),
    id: 'benefit-drei-plus-bc992fd55c290e1f', source: 'Drei Plus', originSource: 'member-benefits-scraper',
    carrierProvider: 'drei-plus', brand: 'FlixBus', title: 'Drei-Handyvertrag: 10 % Rabatt in der FlixBus-App',
    description: 'Mit Drei-Handyvertrag sparst du 10 % auf Fahrten vom 7.1. bis einschließlich 18.12.2026. Einmal pro Woche.',
    evidence: { type: 'official-carrier-benefit', provider: 'drei-plus', sourceUrl: url },
    expiryKind: 'end', validUntil: '2026-12-18', liveEditedFields: ['title', 'description', 'url'],
  };
  const text = 'Drei Plus/ FlixBus 10 % Rabatt über die FlixBus-App. Einmal wöchentlich einlösbar. Gültig für Fahrten bis inkl. 18.12.2026. Der Code ist gültig für den Reisezeitraum von 7.1.2026 bis inkl. 18.12.2026.';
  const cache = { url, text, brand: travel.brand, parserVersion: 3, sourceKind: 'official-page-paragraphs',
    status: 'verified', checkedAt: '2026-12-16T19:50:16.601Z', hash: createHash('sha256').update(text).digest('hex') };
  return { range, graph, single, travel, cache };
}

test('approved merchant periods stay through their last day and are recoverably held after it without a fresh read', async t => {
  const { range, graph, single, travel, cache } = datedOffers();
  const other = { id: 'other', title: 'Other offer', brand: 'Other merchant' };
  const deals = [range, single, travel, other], root = fixture(t, deals);
  write(root, 'docs/instagram-graph-post-evidence.json', { posts: [graph] });
  write(root, 'reviews/maintenance-source-evidence.json', { entries: { [travel.url]: cache } });
  for (const [at, expected] of [['2026-12-18T22:59:59.999Z', deals], ['2026-12-18T23:00:00Z', [range, other]],
    ['2026-12-19T22:59:59.999Z', [range, other]], ['2026-12-19T23:00:00Z', [other]]]) {
    const preview = await runLiveDealIntegrity({ root, now: new Date(at), apply: false });
    assert.deepEqual(preview.deals.map(d => d.id), expected.map(d => d.id), at);
  }
  const clock = new Date('2026-12-20T00:00:00Z');
  for (let run = 0; run < 2; run++) {
    if (run) write(root, 'docs/deals.json', { deals });
    const result = await runLiveDealIntegrity({ root, now: clock });
    assert.deepEqual(result.deals, [other]);
    assert.equal(result.report.expired.length, 0);
    assert.equal(result.report.providerRequests + result.report.modelRequests, 0);
    assert.equal(read(root, INTEGRITY_STATUS).reviewedPeriodsQuarantined, 3);
    assert.deepEqual(result.state.quarantined.map(row => row.originalDeal.id), [range.id, single.id, travel.id]);
  }
});

test('elapsed merchant periods need matching source, approval, calendar and owner evidence', async t => {
  const { range, graph, single, travel, cache } = datedOffers(), root = fixture(t, []);
  const clock = new Date('2026-12-20T12:00:00Z');
  const extended = cache.text + ' Für Reisen bis 31.12.2026.';
  for (const [deal, patch, latest, cached, edit] of [
    [range, { approvedExpiryEvidence: undefined }], [range, {}, { mediaId: '99999999999999999' }],
    [range, {}, { caption: graph.caption + ' Verlängert bis 23.12.2026.' }], [range, {}, { blockingReason: 'unavailable' }],
    [range, {}, { ownerUsername: 'other' }], [range, { expiryEstimated: true }],
    [range, { expiresSource: 'review-ttl' }], [range, { metaGraphIsRepost: true }],
    [single, { evidence: {} }], [single, { metaGraphBlockingReason: 'unavailable' }],
    [single, { title: 'Backwaren für alle' }], [single, { description: 'Aktion auch am 21. Dezember 2026.' }],
    [single, { expiryEstimated: true }], [single, { liveEditedFields: ['validOn'] }],
    [single, { expiresPrecision: 'minute' }], [single, { metaGraphRejection: 'invalid-source' }],
    [single, { description: single.description + ' Jetzt jeden Freitag.' }],
    [travel, {}, {}, { status: 'unavailable' }], [travel, {}, {}, { hash: 'changed' }],
    [travel, {}, {}, { url: travel.url + 'other' }], [travel, { description: '10 % Rabatt auf Fahrten.' }],
    [travel, {}, {}, { checkedAt: '2026-11-03T19:50:00Z' }], [travel, {}, {}, { blockingReason: 'provider-hold' }],
    [travel, {}, {}, { text: extended, hash: createHash('sha256').update(extended).digest('hex') }],
    [travel, {}, {}, {}, { validUntil: '2026-12-31' }], [travel, {}, {}, {}, { forceKeep: true }],
  ]) {
    write(root, 'docs/deals.json', { deals: [{ ...deal, ...patch }] });
    write(root, 'docs/live-deal-edits.json', { edits: edit ? [{ dealId: deal.id, ...edit }] : [] });
    write(root, 'docs/instagram-graph-post-evidence.json', { posts: [{ ...graph, ...latest }] });
    write(root, 'reviews/maintenance-source-evidence.json', { entries: { [travel.url]: { ...cache, ...cached } } });
    const result = await runLiveDealIntegrity({ root, now: clock, apply: false });
    assert.equal(result.deals.length, 1, JSON.stringify({ id: deal.id, patch, latest, cached, edit }));
  }
});

test('positive title contradiction is quarantined with recoverable evidence and explicit owner keep is preserved', async t => {
  const bad = offer('wrong-free', { conflict: true }), kept = offer('owner-kept', { conflict: true });
  const root = fixture(t, [bad, kept], [{ dealId: ' owner-kept ', forceKeep: true }]);
  const result = await runLiveDealIntegrity({ root, now });
  assert.deepEqual(result.deals.map(deal => deal.id), [kept.id]);
  assert.equal(result.report.quarantined.length, 1);
  assert.equal(read(root, INTEGRITY_STATE).quarantined[0].originalDeal.title, bad.title);
  assert.ok(result.report.reviewIds.includes(kept.id));
  write(root, 'docs/deals.json', { deals: [bad, kept] });
  const replay = await runLiveDealIntegrity({ root, now });
  assert.equal(replay.report.quarantined[0].replay, true);
  assert.equal(read(root, INTEGRITY_STATE).quarantined.length, 1);
  write(root, 'docs/deals.json', { deals: [{ ...bad, metaGraphBlockingReason: 'source-unavailable',
    lastVerifiedAt: '2026-11-28T09:59:00Z' }, kept] });
  const failedRead = await runLiveDealIntegrity({ root, now });
  assert.equal(failedRead.deals.length, 1, 'failed source reads cannot resurrect unchanged false public claims');
  assert.equal(failedRead.report.quarantined[0].replay, true);
  write(root, 'docs/deals.json', { deals: [bad, kept] });
  write(root, 'docs/live-deal-edits.json', { edits: [{ dealId: bad.id, title: bad.title }, { dealId: kept.id, forceKeep: true }] });
  const manualTitle = await runLiveDealIntegrity({ root, now });
  assert.equal(manualTitle.deals.length, 2, 'a new explicit owner field remains protected even before materialization');
  write(root, 'docs/deals.json', { deals: [bad, kept] });
  write(root, 'docs/live-deal-edits.json', { edits: [{ dealId: bad.id, restoreDeal: bad }, { dealId: kept.id, forceKeep: true }] });
  const restored = await runLiveDealIntegrity({ root, now });
  assert.equal(restored.deals.length, 2); assert.equal(restored.report.quarantined.length, 0);
});

test('a confirmed duplicate cannot return merely because the keeper is absent in the next incoming snapshot', async t => {
  const examples = JSON.parse(fs.readFileSync(new URL('./fixtures/live-duplicate-originals-20261128.json', import.meta.url)));
  const keeper = examples.deals.find(deal => deal.id === 'meta-ig-18107511371456022');
  const copy = { ...keeper, id: 'older-provider-copy', approvedAt: '2026-11-28T08:00:00.000Z' };
  const root = fixture(t, [keeper, copy]);
  const result = await runLiveDealIntegrity({ root, now });
  assert.equal(result.report.quarantined.filter(row => row.kind === 'confirmed-duplicate').length, 1);
  assert.deepEqual(result.deals.map(deal => deal.id), [keeper.id]);
  write(root, 'docs/deals.json', { deals: [copy] });
  const replay = await runLiveDealIntegrity({ root, now });
  assert.equal(replay.deals.length, 0); assert.equal(replay.report.quarantined[0].replay, true);
});

test('a source-corrected end that already elapsed is removed in the same pass', async t => {
  const deal = offer('wrong-future-end');
  delete deal.approvedExpiryEvidence;
  const text = 'Kaffee für 3 €. Gültig bis 27.11.2026.';
  deal.evidence = { source: 'official-merchant-page', sourceUrl: deal.url, merchantSourceKey: deal.brand,
    extractionMethod: 'merchant-card', checkedAt: '2026-11-28T09:00:00Z', textSample: text,
    contentHash: createHash('sha256').update(text).digest('hex') };
  const root = fixture(t, [deal]);
  const result = await runLiveDealIntegrity({ root, now });
  assert.equal(result.report.source[0].status, 'consistent');
  assert.equal(result.report.corrections[0].patch.validUntil, '2026-11-27');
  assert.equal(result.report.corrections.length, 1);
  assert.equal(result.deals.length, 0);
  assert.equal(result.report.expiry.afterCorrections.removedCount, 1);
  write(root, 'docs/deals.json', { deals: [{ ...deal, metaGraphBlockingReason: 'source-unavailable',
    lastVerifiedAt: '2026-11-28T09:59:00Z' }] });
  const unavailable = await runLiveDealIntegrity({ root, now });
  assert.equal(unavailable.deals.length, 0, 'previously corrected false input stays held after a failed recheck');
  write(root, 'docs/deals.json', { deals: [deal] });
  write(root, 'docs/live-deal-edits.json', { edits: [{ dealId: deal.id, validUntil: deal.validUntil, expires: deal.expires }] });
  const owner = await runLiveDealIntegrity({ root, now });
  assert.equal(owner.deals.length, 1, 'a later explicit owner period remains protected');
});

test('public status binds actual offer content, permits map projection, and rejects same-ID title drift', async t => {
  const root = fixture(t, [offer('future')]);
  await runLiveDealIntegrity({ root, now });
  const feed = read(root, 'docs/deals.json');
  feed.deals[0].address = 'Geprüfte Adresse 1, 1010 Wien';
  feed.deals[0].description = 'Details werden ergänzt. ' + feed.deals[0].description;
  write(root, 'docs/deals.json', feed);
  assert.equal(finalizeIntegrityStatus({ root, now }).liveCount, 1);
  feed.deals[0].title = 'Gratis Kaffee'; write(root, 'docs/deals.json', feed);
  assert.throws(() => finalizeIntegrityStatus({ root, now }), /no longer matches final offer content/);
});

test('malformed IDs and disabled prerequisite fail before publishing a misleading status', async t => {
  const deal = offer('same-id'), root = fixture(t, [deal, deal]);
  await assert.rejects(runLiveDealIntegrity({ root, now }), /duplicate live deal IDs/);
  assert.equal(fs.existsSync(path.join(root, INTEGRITY_STATUS)), false);
  write(root, 'docs/deals.json', { deals: [deal] });
  write(root, 'reviews/automatic-maintenance-policy.json', { version: 1, enabled: false });
  await assert.rejects(runLiveDealIntegrity({ root, now }), /requires enabled source-backed maintenance/);
  assert.equal(fs.existsSync(path.join(root, INTEGRITY_STATUS)), false);
});

const deliveryNow = new Date('2026-12-10T12:00:00.000Z');
const deliveryPolicy = { sourceBackedCorrections: true,
  lieferandoFreshness: { enabled: true, maxAgeHours: 24, ownerAuthorizedAt: '2026-12-10' } };
const deliveryDeal = { id: 'delivery-fixture', brand: 'Fixture Pizza', title: '40 % auf ausgewählte Super Deals',
  description: '40 % Rabatt auf ausgewählte Pizzen bei Online-Bestellung über Lieferando.',
  url: 'https://www.lieferando.at/speisekarte/fixture-pizza', approvedAt: '2026-12-01T10:00:00.000Z',
  photoUrl: 'https://example.test/approved-pizza.jpg', approvedDealImage: { status: 'locked', sha256: 'approved-image' },
  address: 'Beispielgasse 1, 1010 Wien', votes: 7 };
const deliveryState = () => ({ version: 1, quarantined: [], corrections: [] });
const deliveryProof = checkedAt => ({ sourceUrl: deliveryDeal.url, checkedAt,
  contentHash: 'a'.repeat(64), kind: 'current-lieferando-menu-offer' });
const runDelivery = (deals, state, assess, options = {}) => reconcileLieferandoFreshness(deals, {
  state, assess, now: deliveryNow, policy: deliveryPolicy, ...options });

test('unverified delivery offers are held separately from expiry and old manual text cannot reintroduce them', () => {
  const state = deliveryState(), original = { ...deliveryDeal, liveEditedFields: ['title', 'description'] };
  const edits = [{ dealId: original.id, title: original.title, description: original.description,
    editedBy: 'owner-copy-review', updatedAt: '2026-12-01T10:05:00Z' }];
  const unavailable = () => ({ status: 'unverified', reason: 'offer-response-incomplete' });
  const result = runDelivery([original], state, unavailable, { edits });
  assert.deepEqual(result.deals, []);
  assert.equal(result.quarantined[0].kind, 'lieferando-current-offer-unverified');
  assert.deepEqual(state.quarantined[0].originalDeal, original);
  assert.equal(state.quarantined[0].editFingerprint.length, 64);
  assert.deepEqual(state.corrections, []);
  const replay = runDelivery([{ ...original, lastVerifiedAt: deliveryNow.toISOString() }], state, unavailable, { edits });
  assert.equal(replay.deals.length, 0);
  assert.equal(replay.quarantined[0].replay, true);
  assert.equal(state.quarantined.length, 1);
  assert.equal(runDelivery([], state, unavailable, { edits }).deals.length, 0);
});

test('fresh affirmative proof recovers only the same approved original with intact edits and image', () => {
  const state = deliveryState(), edits = [{ dealId: deliveryDeal.id, photoUrl: deliveryDeal.photoUrl }];
  runDelivery([deliveryDeal], state, () => ({ status: 'unverified', reason: 'source-http-403' }), { edits });
  const later = new Date(+deliveryNow + 3600000);
  const assess = () => ({ status: 'confirmed', reason: 'current-offer-confirmed', provenance: deliveryProof(later.toISOString()) });
  const recovered = runDelivery([], state, assess, { now: later, edits });
  assert.deepEqual(recovered.deals, [deliveryDeal]);
  assert.equal(recovered.recovered.length, 1);
  assert.deepEqual(recovered.deals[0].approvedDealImage, deliveryDeal.approvedDealImage);
  assert.equal(state.quarantined[0].recoveredAt, undefined, 'full integrity must still run expiry and duplicate guards');
  const ownerChanged = [...edits, { dealId: deliveryDeal.id, title: 'Ein neuer manuell geprüfter Titel' }];
  assert.equal(runDelivery([], state, assess, { now: later, edits: ownerChanged }).deals.length, 0);
  state.quarantined[0].recoveredAt = later.toISOString();
  assert.equal(runDelivery([], state, assess, { now: later, edits }).deals.length, 0, 'closed holds cannot restore a later removed offer');
});

test('delivery recovery refuses moderation, another quarantine, unapproved records and tampered original claims', () => {
  const later = new Date(+deliveryNow + 3600000);
  const assess = () => ({ status: 'confirmed', reason: 'current-offer-confirmed', provenance: deliveryProof(later.toISOString()) });
  const held = () => { const state = deliveryState(); runDelivery([deliveryDeal], state, () => ({ status: 'unverified', reason: 'unavailable' })); return state; };
  for (const moderation of [{ hiddenDeals: [{ id: deliveryDeal.id }] }, { blockedUrls: [deliveryDeal.url] },
    { blockedProviders: ['Fixture Pizza'] }]) {
    assert.equal(runDelivery([], held(), assess, { now: later, moderation }).deals.length, 0);
  }
  const other = held(); other.quarantined.push({ id: deliveryDeal.id, kind: 'confirmed-duplicate' });
  assert.equal(runDelivery([], other, assess, { now: later }).deals.length, 0);
  const tampered = held(); tampered.quarantined[0].originalDeal.title = '90 % Rabatt';
  assert.equal(runDelivery([], tampered, assess, { now: later }).deals.length, 0);
  const unapproved = deliveryState(), raw = { ...deliveryDeal, approvedAt: undefined };
  runDelivery([raw], unapproved, () => ({ status: 'unverified', reason: 'unavailable' }));
  assert.equal(runDelivery([], unapproved, assess, { now: later }).deals.length, 0);
});

test('delivery success never accepts stale, future, or pre-quarantine observations', () => {
  for (const at of [new Date(+deliveryNow - 24 * 3600000).toISOString(), new Date(+deliveryNow + 1).toISOString(), 'invalid']) {
    const result = runDelivery([deliveryDeal], deliveryState(), () => ({ status: 'confirmed', provenance: deliveryProof(at) }));
    assert.equal(result.deals.length, 0);
    assert.equal(result.quarantined[0].kind, 'lieferando-current-offer-unverified');
  }
  const state = deliveryState(); runDelivery([deliveryDeal], state, () => ({ status: 'unverified', reason: 'unavailable' }));
  const sameObservation = () => ({ status: 'confirmed', provenance: deliveryProof(deliveryNow.toISOString()) });
  assert.equal(runDelivery([], state, sameObservation, { now: new Date(+deliveryNow + 3600000) }).deals.length, 0);
});

test('validated delivery changes stay confined to offer claims and preserve unrelated approved fields', () => {
  const state = deliveryState(), patch = { title: '30 % auf ausgewählte Super Deals',
    description: '30 % Rabatt auf ausgewählte Pizzen bei Online-Bestellung über Lieferando.' };
  const assess = () => ({ status: 'changed', reason: 'current-discount-changed', patch, provenance: deliveryProof(deliveryNow.toISOString()) });
  const result = runDelivery([deliveryDeal], state, assess);
  assert.deepEqual(result.deals, [{ ...deliveryDeal, ...patch }]);
  assert.equal(state.corrections[0].method, 'current-lieferando-offer');
  assert.equal(state.corrections.length, 1);
  runDelivery([deliveryDeal], state, assess);
  assert.equal(state.corrections.length, 1);
  for (const unsafe of [{ ...patch, id: 'replacement-id' }, { ...patch, photoUrl: 'https://example.test/new.jpg' },
    { ...patch, discountPercent: 30 }, { ...patch, validUntil: '2027-01-01' }, {}]) {
    const result = runDelivery([deliveryDeal], deliveryState(), () => ({ ...assess(), patch: unsafe }));
    assert.equal(result.deals.length, 0);
    assert.equal(result.quarantined[0].decision.reason, 'current-offer-change-needs-safe-patch');
  }
  const disabled = runDelivery([deliveryDeal], deliveryState(), assess, { policy: { ...deliveryPolicy, sourceBackedCorrections: false } });
  assert.equal(disabled.deals.length, 0);
});

test('explicit owner keeps remain authoritative and true provider end uses a distinct hold', () => {
  const assess = () => ({ status: 'ended', reason: 'complete-current-offer-response-confirms-end', provenance: deliveryProof(deliveryNow.toISOString()) });
  const result = runDelivery([deliveryDeal], deliveryState(), assess);
  assert.equal(result.quarantined[0].kind, 'lieferando-current-offer-ended');
  for (const edit of [{ dealId: deliveryDeal.id, forceKeep: true }, { dealId: deliveryDeal.id, restoreDeal: deliveryDeal }]) {
    assert.deepEqual(runDelivery([deliveryDeal], deliveryState(), assess, { edits: [edit] }).deals, [deliveryDeal]);
  }
  assert.deepEqual(runDelivery([deliveryDeal], deliveryState(), assess, { policy: {} }).deals, [deliveryDeal]);
});

// Synthetic complete provider response: actual December SSR observations did
// not set these completion flags and are not represented as positive evidence.
function completeDeliveryPage(deal, { percent = 30, completed = true, ended = false } = {}) {
  const state = { common: { shippingType: { isDetected: true, selectedShippingType: 'delivery' },
    menu: { restaurantInfo: { restaurant: { id: 'fixture-restaurant', uniqueSlug: deal.url.split('/').at(-1),
      brand: { name: deal.brand }, location: { postalCode: '1010', city: 'Wien' } } } } },
  menu: { restaurant: { cdn: { restaurant: { httpStatusCode: 200, restaurantId: 'fixture-restaurant' } },
    menu: { isOfferFetchFinished: completed }, restaurantPromotions: { isFetchFinished: completed } } } };
  return { finalUrl: deal.url, status: 200, html: `<html><head><link rel="canonical" href="${deal.url}"></head><body>`
    + `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { appProps: { preloadedState: state } } })}</script>`
    + `<main><h1>${deal.brand}</h1><article><h2>Super Deals</h2><p>${ended ? 'Keine Super Deals mehr verfügbar.' : `${percent} % Rabatt auf ausgewählte Super Deals.`}</p></article></main></body></html>` };
}
function enableDeliveryFixture(root) {
  write(root, INTEGRITY_POLICY_FOR_TEST, { ...read(root, INTEGRITY_POLICY_FOR_TEST), ...deliveryPolicy });
}
const INTEGRITY_POLICY_FOR_TEST = 'reviews/live-deal-integrity-policy.json';
function saveDeliveryObservation(root, deal, page, checkedAt) {
  const cachePath = 'reviews/maintenance-source-evidence.json';
  const cache = fs.existsSync(path.join(root, cachePath)) ? read(root, cachePath) : {};
  const row = createLieferandoOfferObservation(deal, page, checkedAt, read(root, 'docs/live-deal-edits.json').edits);
  cache.lieferandoOffers = { ...cache.lieferandoOffers, [deal.id]: row };
  write(root, cachePath, cache);
  return row;
}

test('real parser and integrity preserve an incomplete offer, then recover and persist a complete source-backed rate change', async t => {
  const currentDeal = { ...deliveryDeal }; delete currentDeal.approvedDealImage;
  const root = fixture(t, [currentDeal]); enableDeliveryFixture(root);
  const incomplete = saveDeliveryObservation(root, currentDeal, completeDeliveryPage(currentDeal, { completed: false }), deliveryNow);
  assert.equal(incomplete.status, 'unverified');
  const first = await runLiveDealIntegrity({ root, now: deliveryNow });
  assert.equal(first.deals.length, 0); assert.equal(first.report.expired.length, 0);
  assert.equal(first.report.quarantined[0].kind, 'lieferando-current-offer-unverified');
  const publicStatus = read(root, INTEGRITY_STATUS);
  assert.equal(publicStatus.expiredRemoved, 0); assert.equal(publicStatus.lieferandoUnverifiedQuarantined, 1);
  const later = new Date(+deliveryNow + 3600000);
  const complete = saveDeliveryObservation(root, currentDeal, completeDeliveryPage(currentDeal), later);
  assert.equal(complete.status, 'verified', complete.reason);
  const restored = await runLiveDealIntegrity({ root, now: later });
  assert.equal(restored.deals.length, 1); assert.equal(restored.report.lieferando.restored.length, 1);
  assert.match(restored.deals[0].title, /30 %/); assert.doesNotMatch(restored.deals[0].description, /40 %/);
  assert.deepEqual(restored.deals[0].approvedDealImage, currentDeal.approvedDealImage);
  assert.equal(restored.deals[0].approvedAt, currentDeal.approvedAt);
  assert.equal(read(root, INTEGRITY_STATE).quarantined[0].recoveredAt, later.toISOString());
  const correction = read(root, 'reviews/maintenance-source-evidence.json').lieferandoCorrections[currentDeal.id];
  assert.equal(correction.inputHash, lieferandoClaimHash(currentDeal));
  assert.equal(correction.resultHash, lieferandoClaimHash(restored.deals[0]));
  const repeated = await runLiveDealIntegrity({ root, now: new Date(+later + 1000) });
  assert.equal(repeated.deals.length, 1); assert.equal(repeated.changed, false);
  assert.equal(repeated.report.lieferando.assessments[0].status, 'confirmed');
  write(root, 'docs/deals.json', { deals: [] });
  const laterRemoval = await runLiveDealIntegrity({ root, now: new Date(+later + 2000) });
  assert.equal(laterRemoval.deals.length, 0, 'a successful old recovery cannot undo a later removal');
});

test('real integrity rechecks expiry on recovered delivery records before marking their hold resolved', async t => {
  const original = { ...deliveryDeal, validUntil: '2026-12-10', expiryKind: 'end', expires: '2026-12-10T23:00:00.000Z',
    description: `${deliveryDeal.description} Angebot gültig bis 10.12.2026.` };
  original.approvedExpiryEvidence = captureApprovedExpiryEvidence(original, { now: deliveryNow, verifiedAt: original.approvedAt,
    sourceText: original.description });
  assert.ok(original.approvedExpiryEvidence);
  const root = fixture(t, [original]); enableDeliveryFixture(root);
  await runLiveDealIntegrity({ root, now: deliveryNow });
  const later = new Date('2026-12-11T12:00:00.000Z');
  const proof = saveDeliveryObservation(root, original, completeDeliveryPage(original), later);
  assert.equal(proof.status, 'verified', proof.reason);
  const result = await runLiveDealIntegrity({ root, now: later });
  assert.equal(result.deals.length, 0);
  assert.equal(result.report.lieferando.restored.length, 0);
  assert.equal(read(root, INTEGRITY_STATE).quarantined[0].recoveredAt, undefined);
});

test('final integrity status detects post-assessment changes to structured delivery claims', async t => {
  const root = fixture(t, [deliveryDeal]);
  await runLiveDealIntegrity({ root, now: deliveryNow });
  const feed = read(root, 'docs/deals.json'); feed.deals[0].discountPercent = 99;
  write(root, 'docs/deals.json', feed);
  assert.throws(() => finalizeIntegrityStatus({ root, now: deliveryNow }), /no longer matches final offer content/);
});

function shortReelFixture(t, extra = '') {
  const url = 'https://www.instagram.com/reel/DhSyB5QBKHm/', owner = 'testbistro';
  const approvedAt = '2026-12-24T16:50:41Z', checkedAt = '2026-12-24T16:45:06Z';
  const verifiedAt = '2026-12-27T18:35:12Z', now = new Date('2026-12-27T23:10:00Z');
  const expires = '2026-12-27T23:59:59.999Z', media = '18099979662943133';
  const address = 'Testgasse 9, 1210 Wien', caption = '1 + 1 Döner GRATIS! ⏰ 25.12 - 27.12 📍 ' + address + extra;
  const record = { ownerUsername:owner, status:'verified-meta-graph', checkedAt, publicationSource:'instagram-graph-timestamp' };
  const deal = { id:'test-short-reel', title:'Testbistro: 1+1 Döner gratis', brand:owner, address,
    description:'Vom 25. bis 27. Dezember 2026 bei Testbistro, ' + address + ': Einen Döner kaufen, einen gratis erhalten.',
    url, approvedAt, expires, expiresOriginal:expires, expiryDisplayText:expires, expiresPrecision:'day',
    dateConfidence:'low', expiryKind:'range', validFrom:'2026-12-25', validUntil:'2026-12-27',
    expirySource:'url.contentHints.title', expiresSource:'text', originSource:'Firecrawl Instagram Gastro #5',
    ownerUsername:owner, instagramProfileUrl:'https://www.instagram.com/' + owner + '/', viennaVerified:true,
    sourcePublishedAt:'2026-12-23T13:54:11.000Z', sourcePublishedAtSource:'url.instagramShortcode',
    metaGraphMediaId:media, metaGraphVerified:true, metaGraphAccepted:true, metaGraphIsRepost:false,
    metaGraphCaption:caption, postCaption:caption, metaGraphVerifiedAt:checkedAt,
    evidence:{originalPost:{...record,url,captionSample:caption}}, postVerification:{...record,originalPostUrl:url},
    pipelineLifecycle:{stage:'published', manualDecision:'approved', manualDecisionAt:approvedAt, publishedAt:'2026-12-24T16:52:30Z'},
    validity:{status:'warning',urlStatus:'HTTP 200',finalUrl:url,expiryDate:'2026-12-27',expirySource:'url.contentHints.title'},
    liveEditedAt:'2026-12-24T22:10:40Z',liveEditedFields:['address','title','description'] };
  deal.approvedExpiryEvidence = captureApprovedExpiryEvidence(deal,{now,verifiedAt:approvedAt,sourceText:caption});
  const edit = { dealId:deal.id, title:deal.title, description:deal.description, address, updatedAt:deal.liveEditedAt };
  const latest = { url, postKey:'instagram:DhSyB5QBKHm', ownerUsername:owner, sourceAccountType:'merchant',
    mediaId:media, mediaProductType:'REELS', sourceTypes:['account'], sourceNames:['@'+owner],
    graphAccepted:true, isRepost:false, verifiedAt, caption, sourcePublishedAt:'2026-12-23T13:56:28Z',
    sourcePublishedAtSource:'instagram-graph-timestamp' };
  const root = fixture(t,[deal],[edit]);
  write(root, 'docs/instagram-graph-post-evidence.json',{ posts:[latest] });
  return {root,deal,edit,latest,now};
}

test('a short reel retains the last Vienna day and enters reversible review only with exact approved and current proof',async t=>{
  const {root,deal,now}=shortReelFixture(t);
  const before=await runLiveDealIntegrity({root,now:new Date('2026-12-27T22:59:59Z'),apply:false});
  assert.equal(before.deals.length,1);
  const after=await runLiveDealIntegrity({root,now});
  assert.equal(after.deals.length,0);
  assert.equal(after.report.expired.length,0);
  assert.equal(after.state.quarantined[0].kind,'reviewed-public-period-elapsed');
  assert.equal(after.state.quarantined[0].decision.reason,'reviewed-reel-calendar');
  assert.deepEqual(after.state.quarantined[0].originalDeal,deal);
  assert.equal((await runLiveDealIntegrity({root,now})).changed,false);
});

test('an unchanged re-imported reel stays held after read expiry and rotation without refreshing the receipt',async t=>{
  const {root,deal,edit,latest,now}=shortReelFixture(t);
  const later = new Date(Date.parse(latest.verifiedAt) + 86400000);
  const inspect = () => runLiveDealIntegrity({root,now:later,apply:false});
  assert.equal((await inspect()).deals.length,1, 'a stale read cannot start a hold');
  const first = await runLiveDealIntegrity({root,now});
  assert.equal(first.deals.length,0);
  write(root,'docs/deals.json',{deals:[deal]});
  for (const posts of [[latest],[]]) {
    write(root,'docs/instagram-graph-post-evidence.json',{posts});
    const result = await inspect();
    assert.equal(result.deals.length,0);
    assert.deepEqual(result.state.quarantined,first.state.quarantined);
    assert.deepEqual(result.report.quarantined,first.report.quarantined);
    assert.equal(result.report.expired.length,0);
  }
  for(const [card,post,change] of [
    [{forceKeep:true}], [{liveForceKeep:true}], [{customMetadata:'changed'}],
    [{},{},{restoreDeal:true}], [{},{},{forceKeep:true}], [{},{},{extraField:'edited'}],
    [{},{caption:latest.caption+' Verlängert'}], [{},{graphAccepted:false}], [{},{isRepost:true}],
    [{},{verifiedAt:'2026-12-27T18:35:11Z'}], [{},{ownerUsername:'other'}]
  ]){
    write(root,'docs/deals.json',{deals:[{...deal,...card}]});
    write(root,'docs/live-deal-edits.json',{edits:[{...edit,...change}]});
    write(root,'docs/instagram-graph-post-evidence.json',{posts:[{...latest,...post}]});
    assert.equal((await inspect()).deals.length,1,JSON.stringify([card,post,change]));
  }
  write(root,'docs/instagram-graph-post-evidence.json',{posts:[latest]});
  for (const patch of [{recoveredAt:later.toISOString()},{originalDeal:{...deal,brand:'other'}},
    {quarantinedAt:later.toISOString()},{decision:{...first.state.quarantined[0].decision,replayBinding:'invalid'}}]) {
    write(root,INTEGRITY_STATE,{...first.state,quarantined:[{...first.state.quarantined[0],...patch}]});
    assert.equal((await inspect()).deals.length,1);
  }
});

test('a yearless range cannot establish expiry with missing, changed, stale, later or protected evidence',async t=>{
  const {root,deal,edit,latest,now}=shortReelFixture(t);
  for (const [card,post,change] of [
    [{approvedExpiryEvidence:null}], [{forceKeep:true}], [{isBusiness:true}], [{metaGraphIsRepost:true}],
    [{metaGraphOcrText:'Auch nächste Woche'}], [{postCaption:'other'}], [{ownerUsername:'other'}],
    [{validFrom:'2026-12-26'}], [{sourcePublishedAt:'2025-12-23T13:54:11Z'}], [{expiresDetectedFromUrl:true}],
    [{},null], [{},{verifiedAt:'2026-12-26T17:00:00Z'}], [{},{verifiedAt:'2026-12-28T15:00:00Z'}],
    [{},{ownerUsername:'other'}], [{},{mediaId:'18099979662943200'}], [{},{isRepost:true}],
    [{},{caption:latest.caption+' Neuer Zeitraum'}], [{},{blockingReason:'post-too-old'}],
    [{},{sourceTypes:['hashtag']}], [{},{sourceAccountType:'creator'}], [{},{graphAccepted:false}],
    [{},{},{restoreDeal:true}], [{},{},{clearFields:['expires']}], [{},{},{description:'Neu'}],
    [{},{},{updatedAt:'2026-12-27T21:00:00Z'}],
  ]) {
    write(root,'docs/deals.json',{deals:[{...deal,...card}]});
    write(root,'docs/live-deal-edits.json',{edits:[{...edit,...change}]});
    write(root,'docs/instagram-graph-post-evidence.json',{posts:post===null?[]:[{...latest,...post}]});
    assert.equal((await runLiveDealIntegrity({root,now,apply:false})).deals.length,1,JSON.stringify([card,post,change]));
  }
  for (const description of [deal.description.replace('25.','26.'), deal.description.replace('2026','2027'),
    deal.description.replace('Dezember 2026','Dezember'),deal.description+' Verlängert.']) {
    write(root,'docs/deals.json',{deals:[{...deal,description}]});
    write(root,'docs/live-deal-edits.json',{edits:[{...edit,description}]});
    assert.equal((await runLiveDealIntegrity({root,now,apply:false})).deals.length,1);
  }
  for (const extra of [' Auch am 29. Dezember!', ' Verlängert.', ' Jeden Sonntag.']) {
    const another=shortReelFixture(t,extra);
    assert.equal((await runLiveDealIntegrity({root:another.root,now,apply:false})).deals.length,1);
  }
});

function campaignFixture(t) {
  const id = 'power-test-campaign', url = 'https://www.mediamarkt.at/de/campaign/mymm-prozentaktion';
  const approvedAt = '2026-12-17T10:35:39Z', end = '2026-12-24';
  const deal = { id, url, brand: 'MediaMarkt', title: 'Kaufe 2 Produkte & erhalte -15% auf das günstigere Produkt',
    description: 'Details werden ergänzt.', approvedAt, dateConfidence: 'medium', expiresPrecision: 'day',
    expires: end + 'T23:59:59.999Z', expiresOriginal: end, expiryDisplayText: end, validUntil: end,
    expiresSource: 'text', expirySource: 'url.dateHints', expiryKind: 'end', liveEditedFields: ['photoUrl'],
    pipelineLifecycle: { stage: 'published', manualDecision: 'approved', manualDecisionAt: approvedAt, publishedAt: '2026-12-17T10:37:33Z' },
    validity: { status: 'ok', expirySource: 'url.dateHints', expiryDate: end, urlStatus: 'HTTP 200', finalUrl: url } };
  const heading = 'Kaufe 2 Produkte & erhalte 15% auf das günstigere!';
  const row = { dealID: id, sourceUrl: url, finalUrl: url, finalHost: 'www.mediamarkt.at', httpStatus: 200, status: 'ok',
    invalid: false, blockedByProtection: false, transientError: false, checkedAt: '2026-12-27T15:36:10Z',
    page: { heading, textSnippet: 'Verlängerter Umtausch bis 10.01.2027 ' + heading + ' Bis 22. Dezember 2026 in deinem Markt. '
      + '*Aktion gültig für myMediaMarkt-Mitglieder vom 18.12.2026 bis 22.12.2026 in der MediaMarkt-App' },
    dates: { validUntil: end, targetDateRaw: 'gültig bis 24.12.2026' },
    signals: { mentionsDealTitle: true, mentionsDealTerms: true, mentionsBrand: true } };
  const report = { source: 'github-live-deal-llm-review', inProgress: false, generatedAt: '2026-12-27T15:40:00Z',
    targetEvidence: [row], reviews: [{ dealID: id, action: 'keep' }] };
  const root = fixture(t, [deal], [{ dealId: id, photoUrl: 'locked.jpg', clearFields: [] }]);
  write(root, 'docs/live-deal-llm-review.json', report);
  return { root, deal, report, row, now: new Date('2026-12-27T22:00:00Z') };
}

test('quarantine an elapsed merchant campaign using the HTTP terms, never an AI verdict or global date', async t => {
  const { root, deal, now } = campaignFixture(t);
  const result = await runLiveDealIntegrity({ root, now });
  assert.equal(result.deals.length, 0);
  assert.equal(result.report.providerRequests + result.report.modelRequests, 0);
  assert.equal(result.report.expired.length, 0);
  const hold = result.state.quarantined[0];
  assert.equal(hold.kind, 'confirmed-source-conflict');
  assert.equal(hold.decision.publicPeriodEnd, '2026-12-24');
  assert.deepEqual(hold.decision.merchantPeriod, { start: '2026-12-18', end: '2026-12-22', percent: 15 });
  assert.deepEqual(hold.originalDeal, deal);
  assert.equal(read(root, INTEGRITY_STATUS).sourceConflictsQuarantined, 1);
  assert.equal((await runLiveDealIntegrity({root, now})).changed, false);
  // A stale feed replay cannot resurrect this approval after the receipt rotates.
  write(root, 'docs/deals.json', { deals: [deal] });
  write(root, 'docs/live-deal-llm-review.json', {});
  const replay = await runLiveDealIntegrity({root, now, apply: false});
  assert.equal(replay.report.quarantined[0].replay, true);
  assert.equal(replay.state.quarantined.length, 1);
  write(root, 'docs/live-deal-edits.json', {edits: [{ dealId: deal.id, restoreDeal: true }]});
  assert.equal((await runLiveDealIntegrity({ root, now, apply: false })).deals.length, 1);
  write(root, 'docs/live-deal-edits.json', {edits: []});
  write(root, 'docs/deals.json', {deals: [{...deal, approvedAt: '2026-12-27T20:00:00Z'}]});
  assert.equal((await runLiveDealIntegrity({ root, now, apply: false })).deals.length, 1);
});

test('missing, conflicting or stale campaign evidence cannot authorize a hold, even with a remove recommendation', async t => {
  const { root, deal, row, report, now } = campaignFixture(t);
  const other = deal.url.replace('mymm-prozentaktion','peaq');
  for (const [card, receipt, edit, metadata] of [
    [{ url: other }], [{brand: 'Other'}], [{title: deal.title.replace('15%', '20%')}],
    [{forceKeep: true}], [{isBusiness: true}], [{expiryEstimated: true}], [{expiresSource: 'review-ttl'}],
    [{description: 'Verlängert bis 30.12.2026!'}], [{pipelineLifecycle: {...deal.pipelineLifecycle, manualDecision:'pending'}}],
    [{}, {dealID:'other'}], [{}, {sourceUrl:other}], [{}, {finalUrl:other}], [{}, {httpStatus: 429}],
    [{}, {blockedByProtection:true}], [{}, {signals:{}}], [{}, {checkedAt:'2026-12-26T14:00:00Z'}],
    [{}, {checkedAt:'2026-12-28T10:00:00Z'}], [{}, {dates:{validUntil:'2026-12-31'}}],
    [{discountPercent:25}], [{}, {page:{...row.page, description:'Jetzt verlängert bis 30.12.2026!'}}],
    [{}, {page:{...row.page, headings:['Bis 30. Dezember 2026 in deinem Markt']}}],
    [{}, {page:{...row.page, title:'-20% bei Kauf von zwei Produkten'}}],
    [{}, {page:{...row.page, textSnippet:'gültig bis 24.12.2026'}}],
    [{}, {page:{...row.page, textSnippet:row.page.textSnippet.replaceAll('22.', '30.')}}],
    [{}, {}, {clearFields:['validUntil']}], [{}, {}, {title:deal.title}], [{}, {}, {restoreDeal:true}],
    [{}, {}, {}, {targetEvidence:[]}], [{}, {}, {}, {targetEvidence:[row,row]}], [{}, {}, {}, {inProgress:true}],
  ]) {
    write(root, 'docs/deals.json', {deals:[{...deal,...card}]});
    write(root, 'docs/live-deal-edits.json', {edits:edit ? [{dealId:deal.id,...edit}] : []});
    write(root, 'docs/live-deal-llm-review.json', {...report, reviews:[{dealID:deal.id,action:'remove'}],
      targetEvidence:[{...row,...receipt}], ...metadata});
    const result = await runLiveDealIntegrity({root, now, apply:false});
    assert.equal(result.deals.length, 1, JSON.stringify({card,receipt,edit,metadata}));
  }
});

test('keep the entire later public day in Vienna and respect disabled conflict quarantine', async t => {
  const { root, report, row, now } = campaignFixture(t);
  write(root, 'docs/live-deal-llm-review.json', {...report, generatedAt:'2026-12-24T21:05:00Z',
    targetEvidence:[{...row,checkedAt:'2026-12-24T21:00:00Z'}]});
  const check = async at => (await runLiveDealIntegrity({root, now:new Date(at), apply:false})).deals.length;
  assert.equal(await check('2026-12-24T22:59:59Z'), 1);
  assert.equal(await check('2026-12-24T23:00:00Z'), 0);
  write(root, 'docs/live-deal-llm-review.json', report);
  const policyFile = 'reviews/live-deal-integrity-policy.json';
  write(root, policyFile, {...read(root,policyFile), confirmedSourceConflictQuarantine:false});
  assert.equal(await check(now), 1);
});

test('the newly extracted matching range is held after its final day without inventing a conflict', async t => {
  const {root, deal, row, report, now} = campaignFixture(t);
  const validFrom = '2026-12-18', validUntil = '2026-12-22';
  const literal = '18.12.2026 bis 22.12.2026';
  write(root, 'docs/deals.json', {deals:[{...deal, validFrom, validUntil, expiryKind:'range',
    expiresOriginal:literal, expiryDisplayText:literal, expires:validUntil + 'T23:59:59.999Z',
    expiresSource:'url.dateHints', expiresDetectedFromUrl:false, dateConfidence:'high',
    validity:{...deal.validity, startDate:validFrom, expiryDate:validUntil}}]});
  write(root, 'docs/live-deal-llm-review.json', {...report, targetEvidence:[{...row,dates:{validFrom,validUntil}}]});
  const result = await runLiveDealIntegrity({root,now});
  assert.equal(result.deals.length, 0);
  assert.equal(result.report.quarantined[0].kind, 'reviewed-public-period-elapsed');
});

test('malformed optional HTTP evidence cannot remove an offer or block other confirmed expiry checks', async t => {
  const { root, deal, now } = campaignFixture(t);
  fs.writeFileSync(path.join(root, 'docs/live-deal-llm-review.json'), '{');
  write(root, 'docs/deals.json', {deals:[deal, offer('other', {expired:true})]});
  const result = await runLiveDealIntegrity({root, now, apply:false});
  assert.deepEqual(result.deals.map(row => row.id), [deal.id]);
});

const checkedAt = '2026-12-28T15:00:00Z';
const january = new Date('2027-01-01T00:00:00+01:00');
function approvedDecember(id) {
  const approvedAt = '2026-12-05T12:30:00Z';
  return { id, brand: 'Testcafé '+id, title: 'Menü um 9 €', description: 'Mittagsmenü im Dezember.',
    url: 'https://merchant.example/'+id, approvedAt, validUntil: '2026-12-31',
    expires: '2026-12-31T23:59:59.999Z', expiresPrecision: 'day', expiryKind: 'month', dateConfidence: 'high',
    pipelineLifecycle: { stage:'published', manualDecision:'approved', manualDecisionAt:approvedAt, publishedAt:approvedAt } };
}

test('a verified official closing clock is held at the exact instant, never from copy alone', async t => {
  const expires = '2026-12-31T16:00:00.000Z';
  const deal = { ...approvedDecember('shop'), description:'Am 31.12. bis 17 Uhr.', expiryKind:'end',
    expires, expiresOriginal:expires, expiryDisplayText:expires, expiresSource:'url', expirySource:'official-website',
    validity:{status:'ok',expiryDate:'2026-12-31',expirySource:'official-website'},
    evidence:{sourceUrl:'https://merchant.example/shop',textSample:'Am 31.12. bis 17 Uhr.',
      checkedAt:'2026-12-05T12:15:00Z',contentHash:createHash('sha256').update('Am 31.12. bis 17 Uhr.').digest('hex')} };
  const check = (patch, delta = 0, edits = []) => runLiveDealIntegrity({root:fixture(t,[{...deal,...patch}], edits),
    now:new Date(Date.parse(expires)+delta),apply:false});
  assert.equal((await check({}, -1)).deals.length,1);
  const at = await check({});
  assert.equal(at.deals.length,0);
  assert.equal(at.state.quarantined[0].decision.reason,'elapsed-approved-official-clock');
  assert.deepEqual(at.state.quarantined[0].originalDeal,deal);
  for (const patch of [{evidence:undefined},{expiryEstimated:true},{forceKeep:true},
    {expirySource:'text'},{expiresOriginal:'31.12.2026'},{expiryDisplayText:'Bald wieder da'},
    {evidence:{...deal.evidence,sourceUrl:'https://example.org/no-match'}},{dateConfidence:'low'}])
    assert.equal((await check(patch)).deals.length,1);
  assert.equal((await check({},0,[{dealId:deal.id,validUntil:'2027-01-03'}])).deals.length,1);
});

test('the original calendar day cannot end an overnight programme early', () => {
  const night = { ...approvedDecember('night'), validOn:'2026-12-31', expiryKind:'single',
    description:'Das Programm endet am 1.1.2027 um 2 Uhr früh.' };
  const check = now => assessAutomaticExpiry(night,{now:new Date(now)});
  assert.equal(check('2027-01-01T00:59:59.999Z').reason, 'overnight-event-still-running');
  assert.notEqual(check('2027-01-01T01:00:00Z').reason, 'overnight-event-still-running');
  assert.equal(check('2027-01-01T01:00:00Z').eligible,false);
});

test('Vienna date-only campaign ends after its last millisecond, including summer time', () => {
  for (const [end,quote,midnight] of [['2026-12-31','31.12.2026','2026-12-31T23:00:00Z'],
    ['2027-06-30','30.06.2027','2027-06-30T22:00:00Z']]) {
    const d = { ...approvedDecember('calendar'), expiryKind:'end', description:'Kaffee zum Aktionspreis.',
      validUntil:end, expires:end+'T23:59:59.999Z', expiresOriginal:'Gültig bis '+quote };
    d.approvedExpiryEvidence = captureApprovedExpiryEvidence(d, {now:new Date(checkedAt),verifiedAt:d.approvedAt,
      sourceText:'Kaffee zum Aktionspreis. Gültig bis '+quote+'.'});
    const eligible = (delta,patch={},enabled=true) => assessAutomaticExpiry({...d,...patch},
      {now:new Date(Date.parse(midnight)+delta),policy:{viennaPublicationDays:enabled}}).eligible;
    assert.equal(eligible(-1),false);
    assert.equal(eligible(0),true);
    assert.equal(eligible(0,{},false),false);
    for(const patch of [{expiresPrecision:undefined},{expiresPrecision:'minute'},{liveForceKeep:true},
      {isBusiness:true},{forceKeep:true},{flight:true},{expires:end+'T12:00:00.000Z'}]) assert.equal(eligible(0,patch),false);
  }
});

test('a repeating weekday and a recurring coupon need their own bound campaign end', () => {
  const d = { ...approvedDecember('coupon'), expiryKind:'recurring', expirySource:'url.dateHints',
    evidence:{offerDateSignal:'Gültig bis 31.12.2026 nur bei Konsumation im Restaurant.',
      offerDateReference:{dealId:'coupon',validUntil:'2026-12-31',url:'https://merchant.example/coupon',checkedAt}} };
  const pizza = { ...approvedDecember('pizza'), expiryKind:'end', expirySource:'recurring-schedule',
    url:'https://www.instagram.com/reel/De9jT6GspGW/', metaGraphCaption:'Jeden Donnerstag gibt es bis Ende 2026 eine Pizza gratis.',
    merchantUsername:'testcafe',ownerUsername:'testcafe',metaGraphMediaId:'1234',metaGraphVerified:true,metaGraphAccepted:true };
  for (const row of [d,pizza]) {
    const check = (deal, bound=row, extra={})=>assessAutomaticExpiry(deal,{now:january,
      policy:{viennaPublicationDays:true, reviewedScheduleEnds:{[bound.id]:{binding:scheduleCampaignBinding(bound),checkedAt}}},...extra});
    assert.equal(check(row).reason,'confirmed-recurring-campaign-end');
    assert.equal(check(row,row,{now:new Date(+january-1)}).eligible,false);
    assert.equal(check(row,row,{edits:[{dealId:row.id,restoreDeal:true}]}).eligible,false);
    assert.equal(check(row,row,{latestEvidence:{blockingReason:'read-failed'}}).eligible,false);
    for (const patch of [{brand:'Other'}, {title:'Anderer Deal'}, {approvedAt:checkedAt}, {url:'https://other.example/'},
      {expiresSource:'review-ttl'}, {forceKeep:true}, {dateConfidence:'low'}, {expiryEstimated:true}])
      assert.equal(check({...row,...patch}).eligible,false,JSON.stringify(patch));
    const wrong = row===d ? {...row,evidence:{...row.evidence,offerDateReference:{...row.evidence.offerDateReference,url:'https://other.example/'}}}
      : {...row,metaGraphCaption:row.metaGraphCaption+' Verlängert bis Ende 2027.'};
    assert.equal(check(wrong,wrong).eligible,false);
  }
});

test('provider code and explicit provider validity must belong to this approval', () => {
  const d={...approvedDecember('public-code'),expiryKind:'end',description:'In der App Code WINTER eingeben.'};
  const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const campaignHash=hash([d.id,d.brand,d.url,d.title,d.description,d.approvedAt,d.validUntil]);
  const sourceQuote='Valid until 31/12/2026.',code='WINTER';
  const proof={kind:'provider-code',sourceQuote,code,sourceUrl:d.url,campaignHash,recheckedAt:checkedAt,validUntil:d.validUntil,
    termsHash:hash([d.url,code,sourceQuote,campaignHash])};
  const check=(patch={},receipt=proof)=>assessAutomaticExpiry({...d,...patch},{now:january,
    policy:{viennaPublicationDays:true,reviewedCouponEnds:{[d.id]:receipt}}});
  assert.equal(check().reason,'captured-coupon-offer-end');
  for(const patch of [{couponCode:'OTHER'},{description:'Code ALT'},{title:'Neue Aktion'},
    {expiresSource:'review-ttl'},{validUntil:'2027-01-01'},{approvedAt:checkedAt}])assert.equal(check(patch).eligible,false);
  assert.equal(check({},{...proof,sourceQuote:'Valid until 31/12/2027.'}).eligible,false);
  assert.equal(check({},{}).eligible,false);
});

test('a reviewed display month is reversible, capped and never reused for changed offers or manual overrides', async t=>{
  const batch=Array.from({length:6},(_,i)=>approvedDecember('calendar-'+i)),d=batch[0];
  const root=fixture(t,batch),file='reviews/live-deal-integrity-policy.json',policy=read(root,file);
  policy.reviewedDisplayPeriods=Object.fromEntries(batch.map(row=>[row.id,{[row.validUntil]:{
    checkedAt,approvedAt:row.approvedAt,sourceUrl:row.url,binding:publicationWindowBinding(row,[]),evidence:'December menu only.'}}]));
  write(root,file,policy);
  const run=(time=january,apply=false)=>runLiveDealIntegrity({root,now:time,apply});
  assert.equal((await run(new Date(+january-1))).deals.length,6);
  write(root,file,{...policy,confirmedExpirySweep:false});
  assert.equal((await run()).deals.length,6);
  write(root,file,policy);
  const first=await run(january,true);
  assert.equal(first.deals.length,1);
  assert.equal(first.report.expired.length,0);
  assert.equal(first.state.quarantined.length,5);
  assert.ok(first.state.quarantined.every(x=>x.kind==='reviewed-public-period-elapsed' && x.originalDeal));
  assert.equal((await run(january,true)).deals.length,0);
  write(root,'docs/deals.json',{deals:[d]});
  const replay=await run(january,true);
  assert.equal(replay.deals.length,0);
  assert.equal(replay.state.quarantined.length,6);
  for(const patch of [{forceKeep:true},{expiryEstimated:true},{expiresSource:'review-ttl'},{postCaption:'Verlängert'},
    {url:'https://another.example/'},{title:'Anderes Angebot'},{approvedAt:checkedAt},{validUntil:'2027-01-31'},
    {expiresPrecision:'minute'},{ownerUsername:'someone-else'},{metaGraphBlockingReason:'unconfirmed'}]){
    write(root,'docs/deals.json',{deals:[{...d,...patch}]});
    assert.equal((await run()).deals.length,1,JSON.stringify(patch));
  }
  write(root,'docs/deals.json',{deals:[d]});
  write(root,'docs/live-deal-edits.json',{edits:[{dealId:d.id,restoreDeal:true}]});
  assert.equal((await run()).deals.length,1);
});
