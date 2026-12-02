import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { currentViennaCount, deliveryStages, measuredSourceYield, readSourceRunEvidence } from '../scraper/source-health-evidence.js';

const now = Date.parse('2026-12-02T18:55:00Z');
const at = offset => new Date(now + offset).toISOString();
const readEvidence = (docs, reviews = {}, prior) => readSourceRunEvidence(Object.keys(docs),
  file => docs[file], file => reviews[file], now, prior);
const empty = { confirmedSlack: null, confirmedApproved: null, observedPublic: null };
const graph = { generatedAt: at(-600000), status: 'degraded', sources: { instagramGraph: {
  status: 'degraded', newUniqueAccepted: 2, newUniqueDealIds: ['meta-ig-1', 'meta-ig-2'] } },
  outbox: { freshlyVerified: 5, retained: 71 }, newDeals: 3 };
const pipeline = (sourceKey, status, start, end) => ({ sourceKey, status, startedAt: at(start), finishedAt: at(end),
  counts: { rawCandidates: 44, acceptedDeals: 111, previousDeals: 100 }, diagnostics: { retainedPreviousDeals: 82 } });

test('dedicated reports keep start, completion and success evidence separate from rewritten outboxes and raw counts', () => {
  const { runs, cohorts } = readEvidence({
    'meta-instagram-report.json': graph,
    'deals-pending-tiktok-browser.json': { lastUpdated: at(-1000), deals: [{}], runProvenance: { runId: '123' } },
    'tiktok-scanner-report.json': { status: 'completed', lastUpdated: at(-60000), timings: { totalScannerMs: 2000 },
      coverage: { uniqueVideosChecked: 14 }, outputPreserved: false, accepted: 0 },
    'deal-pipeline-last-run-gastro2.json': pipeline('gastro2', 'completed-with-errors', -4000, -1000),
    'deal-pipeline-runs-gastro2.json': { runs: [pipeline('gastro2', 'completed', -86400000, -86399000)] },
    'deal-pipeline-last-run-other.json': pipeline('wrong-source', 'completed', -4000, -1000),
  });
  assert.equal(runs.get('meta-instagram').finishedAt, null);
  assert.equal(runs.get('meta-instagram').startedAt, graph.generatedAt);
  assert.equal(runs.get('meta-instagram').lastSuccessfulAt, null);
  assert.equal(runs.get('meta-instagram').outcome, 'partial');
  assert.equal(cohorts.get('meta-instagram').count, 2);
  assert.equal(runs.get('tiktok').startedAt, at(-62000));
  assert.equal(runs.get('tiktok').finishedAt, at(-60000));
  assert.equal(runs.get('tiktok').lastSuccessfulAt, at(-60000));
  assert.equal(cohorts.get('tiktok').count, 0);
  assert.equal(runs.has('tiktok-browser'), false);
  assert.equal(runs.has('wrong-source'), false);
  assert.equal(runs.get('gastro2').counts.retained, 82);
  assert.equal(cohorts.get('gastro2'), null);
  assert.equal(runs.get('gastro2').lastSuccessfulAt, at(-86399000));
});

test('stale, unavailable, deferred, reversed and future evidence never gets fresh success or known-new credit', () => {
  for (const bad of [
    { ...graph, generatedAt: at(-4 * 86400000) }, { ...graph, generatedAt: at(60000) },
    { ...graph, finishedAt: at(-610000) },
    { ...graph, outbox: { freshlyVerified: 0 }, sources: { instagramGraph: { status: 'degraded', newUniqueAccepted: 0, budgetDeferred: true } } },
  ]) assert.equal(readEvidence({ 'meta-instagram-report.json': bad }).cohorts.get('meta-instagram'), null);
  const old = { ...graph, sources: { instagramGraph: { status: 'degraded', newUniqueAccepted: 2 } } };
  const n = readEvidence({ 'meta-instagram-report.json': old }).cohorts.get('meta-instagram');
  assert.equal(n.count, 2);
  assert.equal(n.ids, null);
  assert.equal(currentViennaCount(n, new Map(), new Set(), now), null);
  assert.equal(readEvidence({ 'tiktok-scanner-report.json': { status: 'discovery-degraded',
    coverage: { uniqueVideosChecked: 0 }, outputPreserved: true, accepted: 0, lastUpdated: at(-1000) } }).cohorts.get('tiktok'), null);
  const merchant = { generatedAt: at(-1000), totalPageSlotsUsed: 10, homepageCandidatesThisRun: 0,
    offerPageCandidatesThisRun: 0, retainedCandidateCount: 7 };
  const m = readEvidence({}, { 'vienna-merchant-discovery-report.json': merchant });
  assert.equal(m.cohorts.get('vienna-websites').count, 0);
  assert.equal(m.runs.get('vienna-websites').outcome, 'unknown');
  const current = readEvidence({}, { 'vienna-merchant-discovery-report.json':
    { ...merchant, status: 'completed', startedAt: at(-2000), finishedAt: at(-1000), successfulPages: 8 } });
  assert.equal(current.runs.get('vienna-websites').lastSuccessfulAt, at(-1000));
  assert.equal(current.runs.get('vienna-websites').counts.successfulPages, 8);
  const tiktok = readEvidence({ 'tiktok-scanner-report.json': { status: 'completed', startedAt: at(-2000),
    finishedAt: at(-1000), lastUpdated: at(-900), timings: { totalScannerMs: 1250 } } });
  assert.equal(tiktok.runs.get('tiktok').startedAt, at(-2000));
  assert.equal(tiktok.runs.get('tiktok').finishedAt, at(-1000));
});

test('current Vienna requires place and an active verified offer period for every new candidate', () => {
  const live = { id: 'one', title: 'Gratis Kaffee', city: 'Wien', distance: '1020 Wien',
    expiryKind: 'range', dateConfidence: 'high', validFrom: '2026-12-01', validUntil: '2026-12-04' };
  const deals = new Map([['one', live], ['old', { ...live, id: 'old', validUntil: '2026-12-01' }]]);
  const c = { ids: ['one', 'old'] };
  assert.equal(currentViennaCount(c, deals, new Set(), now), 1);
  assert.equal(currentViennaCount({ ids: ['missing'] }, deals, new Set(), now), null);
  deals.set('one', { ...live, city: '', distance: '' });
  assert.equal(currentViennaCount(c, deals, new Set(), now), null);
  deals.set('one', { ...live, dateConfidence: 'unknown' });
  assert.equal(currentViennaCount(c, deals, new Set(), now), null);
});

test('source and run stages require independent exact delivery, decision and public receipts; replay and collisions yield no credit', () => {
  const key = 'meta-instagram';
  const { runs, cohorts } = readEvidence({ 'meta-instagram-report.json': graph });
  const event = (id, offset, extra = {}) => ({ dealId: id, originSource: 'Meta Instagram Hashtag API',
    slackTs: ((now + offset) / 1000).toFixed(6), slackSentAt: at(offset), decidedAt: at(-10000),
    decision: 'approved', decisionSource: 'reaction-scan', ...extra });
  const good = event('meta-ig-1', -200000);
  const old = event('meta-ig-2', -700000, { decision: '' });
  const retry = event('meta-ig-2', -100000);
  const otherSource = event('other', -150000, { originSource: 'unknown' });
  const collision = event('collision', -170000);
  const records = [good, old, retry, otherSource, collision, { ...collision, dealId: 'copy' },
    event('no-receipt', -90000, { slackSentAt: '' }), event('new-title', -50000, { decisionSource: 'unknown' })];
  const receipt = e => createHash('sha256').update(JSON.stringify([e.dealId, e.slackTs])).digest('hex');
  const data = { feedback: { updatedAt: at(-1000), events: records },
    baseline: { samples: [{ checkedAt: at(-5000), receipts: [receipt(good)] }] }, runs, cohorts, now };
  const measured = measuredSourceYield(data);
  const stages = deliveryStages(key, measured, cohorts.get(key), graph.generatedAt);
  assert.deepEqual(stages.latestRun, { confirmedSlack: 1, confirmedApproved: 1, observedPublic: 1 });
  assert.deepEqual(stages.sevenDay, { confirmedSlack: 3, confirmedApproved: 2, observedPublic: 1 });
  assert.deepEqual(deliveryStages(key, measuredSourceYield({ ...data, feedback: null }), cohorts.get(key), graph.generatedAt).latestRun, empty);
  assert.deepEqual(deliveryStages(key, measuredSourceYield({ ...data, feedback: { ...data.feedback, updatedAt: at(-650000) } }),
    cohorts.get(key), graph.generatedAt).latestRun, empty);
  assert.equal(deliveryStages(key, measuredSourceYield({ ...data, baseline: null }),
    cohorts.get(key), graph.generatedAt).latestRun.observedPublic, null);
  assert.deepEqual(deliveryStages('google', measured, null, null).sevenDay, empty);
  const ambiguous = { ...good, originSource: 'power-official-food', source: 'Der Mann' };
  const sharedCohort = { ids: [good.dealId], count: 1 };
  const ambiguousEvidence = measuredSourceYield({ ...data, feedback: { ...data.feedback, events: [ambiguous] },
    cohorts: new Map([['power', sharedCohort]]), runs: new Map([['power', { startedAt: graph.generatedAt }]]) });
  assert.deepEqual(deliveryStages('power', ambiguousEvidence, sharedCohort, graph.generatedAt),
    { sevenDay: empty, latestRun: empty }, 'a shared origin proves neither a Power receipt nor a Power zero');
  assert.equal(JSON.stringify(stages).includes(good.slackTs), false);
});
