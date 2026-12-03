import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { compactDeal } from './review-live-deals-llm.mjs';
import { reviewClockContext, reviewFingerprint } from '../scraper/source-review-cache.js';
import { canonicalReviewEvidence, reviewClockEvidence, legacyReviewEvidence, evidenceVersion,
  createEvidenceAlias, resolveEvidenceAliases, sanitizeEvidenceAliases } from '../scraper/live-review-evidence.js';

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/live-review-social-evidence.json', import.meta.url)));
const at = new Date('2026-12-03T19:57:50.834Z');
const policyKey = reviewFingerprint({ policy: 'unchanged-model-and-prompt' });
const raw = (row = fixture.rows[0], run = '47182888812') => ({
  input: compactDeal(row.original, row.evidence[run]), original: structuredClone(row.original), peers: [],
});
const identity = value => reviewFingerprint(canonicalReviewEvidence(value));
const clock = (evidence, time) => reviewClockContext(reviewClockEvidence(evidence), new Date(time), { liveFeedReview: true });
const legacyKey = (value, time = at) => reviewFingerprint({ policyKey,
  evidence: legacyReviewEvidence(value), clock: reviewClockContext(legacyReviewEvidence(value), time, { liveFeedReview: true }) });
const completed = () => ({ reviewedAt: at.toISOString(), day: '2026-12-03',
  result: { dealID: fixture.rows[0].id, decision: 'keep', reason: 'ok', confidence: .9, message: 'Konkretes Angebot.', suggestion: '', proposedPatch: {} },
  get resultHash() { return reviewFingerprint(this.result); },
});

for (const row of fixture.rows) test(`actual source-bound UI churn is stable: ${row.id}`, () => {
  const versions = Object.keys(row.evidence).map(run => raw(row, run));
  assert.ok(new Set(versions.map(value => reviewFingerprint(legacyReviewEvidence(value)))).size > 1, 'fixture contains actual legacy drift');
  assert.equal(new Set(versions.map(identity)).size, 1);
  for (const value of versions) {
    const before = JSON.stringify(value);
    const evidence = canonicalReviewEvidence(value);
    assert.equal(evidence.evidenceVersion, evidenceVersion);
    assert.ok(evidence.input.targetEvidence.page.textSnippet.includes(row.original.metaGraphCaption));
    assert.equal(JSON.stringify(value), before, 'canonicalization never mutates source input');
  }
});

test('all material source, app, photo, approval and duplicate facts stay bound', () => {
  const before = raw();
  const mutate = [
    value => { value.original.title += ' geändert'; },
    value => { value.original.description += ' Nicht am Samstag.'; },
    value => { value.original.metaGraphCaption += ' Nur gegen Gutschein.'; },
    value => { value.original.metaGraphOcrText += ' Mindestumsatz 50 EUR'; },
    value => { value.original.sourcePublishedAt = '2026-12-01T12:00:00Z'; },
    value => { value.original.validUntil = '2026-12-04'; },
    value => { value.original.validFrom = '2026-12-04'; },
    value => { value.original.location = 'Andere Straße 9'; },
    value => { value.original.photoUrl = 'https://example.com/new-product.jpg'; },
    value => { value.original.approvedAt = '2026-12-03T10:00:00Z'; },
    value => { value.original.approvedExpiryEvidence = { sourceText: 'Nur am 6.12.2026' }; },
    value => { value.original.pipelineLifecycle = { publishedAt: '2026-12-03T10:00:00Z' }; },
    value => { value.input.title += ' geändert'; },
    value => { value.input.url += '?changed=true'; },
    value => { value.input.targetEvidence.status = 'blocked'; },
    value => { value.input.targetEvidence.httpStatus = 404; },
    value => { value.input.targetEvidence.dates = { validUntil: '2026-12-04' }; },
    value => { value.input.targetEvidence.page.heading = 'Aktion beendet'; },
    value => { value.input.targetEvidence.page.description = value.input.targetEvidence.page.description.replace('December 2', 'December 1'); },
    value => { value.input.targetEvidence.page.textSnippet = value.input.targetEvidence.page.textSnippet.replace('and hitomi.vienna', 'and another.merchant'); },
    value => { value.peers.push({ id: 'another-offer', title: '1+1 Lachsmaki', validUntil: '2026-12-05' }); },
  ];
  for (const change of mutate) { const next = structuredClone(before); change(next); assert.notEqual(identity(next), identity(before), change.toString()); }
});

test('unrecognized social text never loses new prices, dates, terms or identity changes', () => {
  const before = raw();
  const mutate = [
    value => { value.input.targetEvidence.page.textSnippet = value.input.targetEvidence.page.textSnippet.replace(before.original.metaGraphCaption, `${before.original.metaGraphCaption} Achtung: Aktion beendet.`); },
    value => { value.input.targetEvidence.page.description = value.input.targetEvidence.page.description.replace('Naschmarkt', 'Hauptbahnhof'); },
    value => { value.input.targetEvidence.page.title = value.input.targetEvidence.page.title.replace('1+1', '2+1'); },
    value => { value.input.targetEvidence.page.textSnippet = value.input.targetEvidence.page.textSnippet.replace('Sign up Log in', 'Nur bis 4.12. Sign up Log in'); },
    value => { value.input.targetEvidence.finalUrl = 'https://www.instagram.com/reel/anotherpost/'; },
    value => { value.input.targetEvidence.finalUrl = 'https://instagram.com.evil.example/reel/Dgc9X7EIA5Q/'; },
    value => { value.original.metaGraphVerified = false; },
    value => { value.original.metaGraphMediaId = '123456789'; },
    value => { value.original.ownerUsername = 'different.merchant'; },
    value => { value.original.evidence = { mediaId: '123456789' }; },
  ];
  for (const change of mutate) {
    const next = structuredClone(before); change(next);
    assert.notEqual(identity(next), identity(before), change.toString());
    assert.deepEqual(canonicalReviewEvidence(next).input.targetEvidence.page,
      legacyReviewEvidence(next).input.targetEvidence.page, 'unproven social projection fails closed');
  }
  const web = { original: { id: 'web', url: 'https://merchant.example/' },
    input: { url: 'https://merchant.example/', targetEvidence: { status: 'ok', httpStatus: 200,
      finalUrl: 'https://merchant.example/', page: { description: '12 likes, 4 comments. Angebot 2 Euro.' } } } };
  const changed = structuredClone(web); changed.input.targetEvidence.page.description = '13 likes, 4 comments. Angebot 2 Euro.';
  assert.notEqual(identity(web), identity(changed), 'no generic stripping of numeric source content');
});

test('display/normalizer bookkeeping changes do not consume new reviews', () => {
  const value = raw(); const changed = structuredClone(value);
  for (const name of ['votes', 'hot', 'isNew', 'priority', 'order', 'qualityScore', 'reviewTier', 'enrichmentNextReviewAt']) {
    changed.original[name] = `${name}-changed`; changed.input[name] = `${name}-changed`;
  }
  changed.original.validity ||= {}; changed.original.validity.sourceAgeDays = 999;
  for (const name of ['checkedAt', 'lastCheckedAt', 'verifiedAt', 'metaGraphVerifiedAt', 'queueValidationCheckedAt', 'validatorPassedAt', 'fetchedAt', 'lastFetchedAt']) changed.original[name] = '2026-12-03T12:00:00Z';
  assert.equal(identity(value), identity(changed));
});

test('internal publication age is excluded only from the clock, while real offer boundaries remain', () => {
  const original = { id: 'a', title: 'Pizza für 5 EUR', validUntil: '2026-12-20',
    sourcePublishedAt: '2026-11-20T09:00:00Z', pipelineLifecycle: { publishedAt: '2026-12-02T20:00:00Z' },
    approvedAt: '2026-12-02T20:00:00Z', sourceQuality: { review: { createdAt: '2026-12-02T20:00:00Z' } } };
  const evidence = canonicalReviewEvidence({ original, input: compactDeal(original) });
  assert.deepEqual(clock(evidence, '2026-12-03T19:00:00Z'), clock(evidence, '2026-12-03T21:00:00Z'));
  for (const patch of [
    { validUntil: '2026-12-04' }, { validUntil: '2026-12-03T20:00:00Z' },
    { sourcePublishedAt: '2026-11-26T20:00:00Z' }, { title: 'Pizza nur heute' },
  ]) {
    const item = { ...original, ...patch }; const current = canonicalReviewEvidence({ original: item, input: compactDeal(item) });
    assert.notDeepEqual(clock(current, '2026-12-03T19:00:00Z'), clock(current, '2026-12-04T21:00:00Z'), JSON.stringify(patch));
  }
});

test('legacy aliases require exact old evidence, policy, actual record bytes and original review time', () => {
  const value = raw(); const record = completed(); const key = legacyKey(value);
  const alias = createEvidenceAlias({ legacyKey: key, legacyEvidence: value, policyKey, at, record, kind: 'cache' });
  const current = canonicalReviewEvidence(raw(fixture.rows[0], '47190098293'));
  const records = { [key]: record }; const before = JSON.stringify(records);
  assert.deepEqual(resolveEvidenceAliases([alias], { kind: 'cache', evidence: current, policyKey, now: at, records }), [key]);
  assert.equal(JSON.stringify(records), before, 'reuse does not rewrite, redate or fabricate review results');
  for (const change of [
    options => { options.legacyKey = 'a'.repeat(64); },
    options => { options.policyKey = 'b'.repeat(64); },
    options => { options.legacyEvidence.original.description += ' new'; },
    options => { options.at = new Date(+at + 1000); },
    options => { options.record.resultHash = 'c'.repeat(64); },
  ]) {
    const options = structuredClone({ legacyKey: key, legacyEvidence: value, policyKey, at, record, kind: 'cache' }); change(options);
    assert.throws(() => createEvidenceAlias(options));
  }
  for (const change of [
    options => { options.policyKey = 'b'.repeat(64); },
    options => { options.records[key].result.message += ' changed'; },
    options => { options.evidence.original.photoUrl = 'new'; },
    options => { options.now = new Date(+at - 1); },
    options => { options.now = new Date(+at + 72 * 3600000); },
  ]) {
    const options = structuredClone({ kind: 'cache', evidence: current, policyKey, now: at, records }); change(options);
    assert.deepEqual(resolveEvidenceAliases([alias], options), []);
  }
});

test('nested authoritative dates and explicit review horizons remain revalidation boundaries', () => {
  for (const patch of [
    { validity: { sourceDate: '2026-11-26T20:00:00Z' } },
    { validity: { expiryDate: '2026-12-03T20:00:00Z' } },
    { reportedPostDate: '2026-12-04' },
    { flight: { outbound: { departureDate: '2026-12-04' }, inbound: { departureDate: '2026-12-06' } } },
    { redemption: { reviewUntil: '2026-12-03T20:00:00Z' } },
  ]) {
    const original = { id: 'a', title: 'Source-bound offer', ...patch };
    const evidence = canonicalReviewEvidence({ original, input: compactDeal(original) });
    assert.notDeepEqual(clock(evidence, '2026-12-03T19:00:00Z'), clock(evidence, '2026-12-04T21:00:00Z'));
    assert.deepEqual(evidence.original, original, 'clock projection never manufactures expiry/removal facts');
  }
});

test('cache aliases obey semantic date boundaries, retry aliases preserve real failed attempts across clock changes', () => {
  const value = raw(); value.original.description = 'Nur heute gültig';
  const key = legacyKey(value); const record = completed();
  const alias = createEvidenceAlias({ legacyKey: key, legacyEvidence: value, policyKey, at, record, kind: 'cache' });
  const now = new Date(+at + 86400000); const evidence = canonicalReviewEvidence(value);
  assert.deepEqual(resolveEvidenceAliases([alias], { kind: 'cache', evidence, policyKey, now, records: { [key]: record } }), []);
  const retry = { attempts: 2, firstFailedAt: at.toISOString(), lastFailedAt: at.toISOString(), nextRetryAt: new Date(+at + 6 * 3600000).toISOString() };
  const retryAlias = createEvidenceAlias({ legacyKey: key, legacyEvidence: value, policyKey, at, record: retry, kind: 'retry' });
  assert.deepEqual(resolveEvidenceAliases([retryAlias], { kind: 'retry', evidence, policyKey, now, records: { [key]: retry } }), [key]);
  assert.deepEqual(sanitizeEvidenceAliases([null, {}, { ...retryAlias, extra: 'untrusted' }, alias], 'retry'), [retryAlias]);
  assert.equal(sanitizeEvidenceAliases(Array(300).fill(retryAlias), 'retry').length, 256);
  assert.deepEqual(resolveEvidenceAliases(Array(300).fill(retryAlias), { kind: 'retry', evidence, policyKey, now, records: { [key]: retry } }), []);
});
