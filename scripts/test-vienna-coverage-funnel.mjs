import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildViennaCoverageFunnel, evaluateViennaReferenceSample, writeViennaCoverageFunnel } from './vienna-coverage-funnel.mjs';

const now = new Date('2026-12-03T20:30:00Z');
const from = '2026-12-01T00:00:00Z';
const to = '2026-12-03T00:00:00Z';
const at = '2026-12-02T09:00:00.000Z';
const original = 'https://www.instagram.com/reel/DgaaIoeiAls/';
const instagramAlias = 'https://instagram.com/p/DgaaIoeiAls/?igsh=abc';
const reference = (id, originalUrl, extra = {}) => ({ id, originalUrl, verifiedAt: at,
  district: '1100', category: 'food', source: 'fixture', ...extra });
const sample = offers => ({ version: 1, window: { from, to }, offers });

test('known snapshot counts never fill unknown stages or become actual deliveries', () => {
  const report = buildViennaCoverageFunnel({ now,
    sourceHealth: { generatedAt: at, summary: { totalCandidates: 736, distinctCandidates: 724 }, sources: [
      { sourceKey: 'fixture', lastRun: { observedAt: at, outcome: 'partial', counts: { freshPostsFetched: 325, retained: 78 } },
        latestRunYield: { scope: 'collector-history', newDistinct: 1, currentVienna: null, confirmedSlack: 1, confirmedApproved: 0, observedPublic: null } },
      { sourceKey: 'future', lastRun: { observedAt: '2026-12-04T12:00:00Z', counts: { freshPostsFetched: 50 } },
        latestRunYield: { newDistinct: 50, currentVienna: 50, confirmedSlack: 50 } },
    ] },
    validity: { generatedAt: at, summary: { total: 325, allowed: 0, blocked: 325,
      reasonCategoryCounts: { 'kein konkreter Deal': 256, 'kein echtes Post-Datum': 145, 'nicht Wien': 17, 'ungültige URL': 326 } },
      instagramDelivery: { counts: { 'validator-blocked': 4, 'already-queued': 1 } }, imagePreparationDeferred: {} },
    seen: { generatedAt: at, seenPostKeys: ['one', 'one', 'two'] },
    feed: { lastUpdated: at, deals: [{ id: 'public-a', title: 'private projection fixture' }, { id: 'public-a' }, { id: 'public-b' }] },
    registryReport: { schemaVersion: 1, generatedAt: at, totals: { branches: 10 }, gaps: { withoutInstagram: 7 }, branches: [{ name: 'private projection fixture' }] },
  });
  assert.equal(report.collectorSnapshot.inventoryDistinct, 724);
  assert.deepEqual(report.collectorSnapshot.sources[0].matched, { scope: 'collector-history', uniqueCollectorCandidates: 1,
    currentVienna: null, confirmedSlack: 1, confirmedApproved: 0, observedPublic: null });
  assert.equal(report.collectorSnapshot.sources[1].matched.uniqueCollectorCandidates, null);
  assert.deepEqual(report.collectorSnapshot.sources[1].collectorCounts, {});
  assert.deepEqual(report.validation.reasonOccurrences, { 'offer-not-proven': 256, 'original-date-unproven': 145, 'vienna-unproven': 17 });
  assert.equal(report.validation.sourceValid, 0);
  assert.equal(report.validation.imagePreparationDeferred, 0);
  assert.equal(report.savedState.seenSuppression.knownKeys, 2);
  assert.equal(report.savedState.repositoryFeed.listedOffers, 2);
  assert.equal(report.savedState.currentlyHeldApproved, null);
  assert.equal(report.receiptCohorts.windows[0].confirmedSlack, null);
  assert.deepEqual(report.registry.gaps, { withoutInstagram: 7 });
  assert(!JSON.stringify(report).includes('private projection fixture'));
});

test('rolling receipt windows use existing receipt identity, reject ambiguous cards and need a real public observation', () => {
  const publishedAt = Date.parse(at) + 3600000;
  const confirmed = (dealId, offset, extra = {}) => ({ dealId, source: 'fixture', slackTs: (Date.parse(at) / 1000 + offset).toFixed(6),
    slackSentAt: new Date(Date.parse(at) + offset * 1000).toISOString(), ...extra });
  const first = confirmed('one', 0);
  const row = confirmed('one', 60, { decision: 'approved', decisionSource: 'targeted-event', decidedAt: '2026-12-02T09:05:00Z' });
  const key = createHash('sha256').update(JSON.stringify(['one', row.slackTs])).digest('hex');
  const feedback = { updatedAt: '2026-12-03T19:58:00Z', events: [first, row, confirmed('two', 100), confirmed('wrong', 100),
    confirmed('three', 140, { decision: 'approved', decisionSource: 'unproven', decidedAt: '2026-12-02T09:06:00Z' })] };
  const waiting = buildViennaCoverageFunnel({ now, feedback });
  assert.deepEqual(waiting.receiptCohorts.windows.map(w => [w.confirmedSlack,w.confirmedApproved,w.observedPublic]), [[2,1,null],[2,1,null]]);
  const complete = buildViennaCoverageFunnel({ now, feedback, operations: { sourceYield: {
    lastPublicCheck: new Date(publishedAt).toISOString(), publicObservations: { [key]: publishedAt },
  } } });
  assert.deepEqual(complete.receiptCohorts.windows.map(w => [w.confirmedSlack,w.confirmedApproved,w.observedPublic]), [[2,1,1],[2,1,1]]);
  assert.equal(complete.receiptCohorts.windows[0].sources[0].source, 'fixture');
});

test('old feedback evidence cannot produce a current rolling zero', () => {
  const report = buildViennaCoverageFunnel({ now, feedback: { updatedAt: '2026-11-01T09:00:00Z', events: [] } });
  assert.equal(report.receiptCohorts.asOf, '2026-11-01T09:00:00.000Z');
  assert(report.receiptCohorts.windows.every(row => row.to === '2026-11-01T09:00:00.000Z'));
});

test('reference sample is pending without independent references and validates calendar dates and window bounds', () => {
  assert.deepEqual(evaluateViennaReferenceSample(null, {}, {}, now).denominator, null);
  assert.equal(evaluateViennaReferenceSample(sample([]), {}, {}, now).status, 'awaiting-valid-references');
  assert.equal(evaluateViennaReferenceSample({ ...sample([]), window: { from: '2026-02-31T12:00:00Z', to } }, {}, {}, now).status,
    'invalid-reference-sample');
  assert.equal(evaluateViennaReferenceSample({ ...sample([]), window: { from, to: '2026-12-10T00:00:00Z' } }, {}, {}, now).status,
    'reference-window-open');
  const result = evaluateViennaReferenceSample(sample([reference('genuine', original),
    reference('out-of-window', 'https://other.invalid/out', { verifiedAt: '2026-11-09T15:00:00Z' }),
    reference('profile-only', 'https://instagram.com/example'),
    reference('credential', 'https://user:pass@example.invalid/offer'),
  ]), {}, {}, now);
  assert.equal(result.status, 'reference-evidence-unavailable');
  assert.equal(result.malformed, 3);
  assert.equal(result.denominator, 1);
  assert.equal(result.notObserved, null);
});

test('reference comparison preserves social aliases and meaningful web parameters without double counting or backfilling dates', () => {
  const web = 'https://shop.invalid/offers?id=one&utm_source=sample';
  const result = evaluateViennaReferenceSample(sample([
    reference('instagram', original, { aliases: [instagramAlias], district: '1120', source: 'Instagram' }),
    reference('older', 'https://instagram.com/reel/OlderCaption/'), reference('web', web, { category: 'shopping', source: 'merchant-web' }),
    reference('shared-one', 'https://instagram.com/reel/SharedCaption/'), reference('shared-two', 'https://instagram.com/p/SharedCaption/#detail'),
  ]), { generatedAt: to, candidates: [
    { postUrl: instagramAlias, discoveredAt: at }, { url: original, discoveredAt: at },
    { url: 'https://instagram.com/p/OlderCaption/', discoveredAt: '2026-11-30T00:00:00Z', sourcePublishedAt: at },
    { url: 'https://shop.invalid/offers?id=two', discoveredAt: at },
    { url: 'https://shop.invalid/offers?id=one', discoveredAt: '2026-12-05T00:00:00Z' },
  ] }, { generatedAt: at, allowed: [{ id: 'different-id', url: instagramAlias }] }, now);
  assert.equal(result.denominator, 3);
  assert.equal(result.campaignDenominator, 2);
  assert.equal(result.duplicateOrAmbiguous, 2);
  assert.equal(result.discovered, 1);
  assert.equal(result.sourceValid, 1);
  assert.equal(result.notObserved, 1);
  assert.equal(result.groups.district['1120'].sourceValid, 1);
  assert.equal(result.groups.category.shopping.discovered, null);
  assert.equal(result.groups.category.shopping.websiteUrlsSeen, 0);
  assert.equal(result.rows.find(row => row.id === 'older').discovered, null);
  assert(!JSON.stringify(result).includes('https://'));
});

test('two different offers at one mutable website do not earn campaign recall through a reused URL', () => {
  const url = 'https://shop.invalid/aktionen';
  const result = evaluateViennaReferenceSample(sample([reference('first-promo', url), reference('second-promo', url)]),
    { generatedAt: to, candidates: [{ url, discoveredAt: at, title: 'Replaced unrelated offer' }] },
    { generatedAt: at, allowed: [{ id: 'another-promo', url }] }, now);
  assert.equal(result.denominator, 2);
  assert.equal(result.duplicateOrAmbiguous, 0);
  assert.equal(result.campaignDenominator, null);
  assert.equal(result.discovered, null);
  assert.equal(result.sourceValid, null);
  assert.equal(result.notObserved, null);
  assert.equal(result.websiteUrlsSeen, 1);
  assert.equal(result.websiteUrlsInValidation, 1);
  assert(result.rows.every(row => row.discovered === null && row.websiteUrlSeen === true));
});

test('source-valid reference matches never extrapolate from validation after the sample', () => {
  const result = evaluateViennaReferenceSample(sample([reference('instagram', original)]),
    { generatedAt: '2026-12-04T15:00:00Z', candidates: [{ url: original, discoveredAt: at }] },
    { generatedAt: '2026-12-03T13:00:00Z', allowed: [{ url: original }] }, now);
  assert.equal(result.denominator, 1);
  assert.equal(result.discovered, null);
  assert.equal(result.sourceValid, null);
  assert.equal(result.notObserved, null);
});

test('an index inside the reference window can prove a match without calculating full-window negatives', () => {
  const result = evaluateViennaReferenceSample(sample([
    reference('found', original), reference('possibly-later', 'https://instagram.com/p/LaterOffer/'),
  ]), { generatedAt: at, candidates: [{ url: original, discoveredAt: at }] }, null, now);
  assert.equal(result.candidateIndexObservedAt, at);
  assert.equal(result.indexBeforeWindowEnd, true);
  assert.equal(result.discovered, 1);
  assert.equal(result.notObserved, null);
  const empty = evaluateViennaReferenceSample(sample([reference('possibly-later', original)]),
    { generatedAt: at, candidates: [] }, null, now);
  assert.equal(empty.discovered, null);
  assert.equal(empty.notObserved, null);
});

test('CLI defaults to read-only and writes only the named report on explicit request', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'vienna-coverage-funnel-'));
  try {
    fs.mkdirSync(path.join(cwd, 'docs'));
    const script = fileURLToPath(new URL('./vienna-coverage-funnel.mjs', import.meta.url));
    const run = (...args) => execFileSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
    const empty = JSON.parse(run());
    assert.equal(empty.referenceSample.status, 'awaiting-reference-sample');
    assert.equal(empty.inputs.referenceSample, 'missing');
    assert.deepEqual(fs.readdirSync(path.join(cwd, 'docs')), []);
    fs.writeFileSync(path.join(cwd, 'docs/deal-validity-report.json'), '{malformed');
    run('--write');
    assert.deepEqual(fs.readdirSync(path.join(cwd, 'docs')), ['deal-validity-report.json', 'vienna-coverage-funnel.json']);
    const saved = JSON.parse(fs.readFileSync(path.join(cwd, 'docs/vienna-coverage-funnel.json')));
    assert.equal(saved.savedState.currentlyHeldApproved, null);
    assert.equal(saved.inputs.validity, 'invalid');
    assert.equal(saved.validation.sourceValid, null);
  } finally { fs.rmSync(cwd, { force: true, recursive: true }); }
});

test('failed atomic write preserves the prior report and removes its own temporary directory', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'vienna-coverage-writer-'));
  const file = path.join(cwd, 'report.json');
  fs.writeFileSync(file, '{"previous":true}\n');
  const rename = fs.renameSync;
  try {
    fs.renameSync = () => { throw Error('mock rename failure'); };
    assert.throws(() => writeViennaCoverageFunnel(file, '{"new":true}\n'), /mock rename failure/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"previous":true}\n');
    assert.deepEqual(fs.readdirSync(cwd), ['report.json']);
  } finally {
    fs.renameSync = rename;
    fs.rmSync(cwd, { force: true, recursive: true });
  }
});
