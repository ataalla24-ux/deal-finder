import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { compactDeal, liveReviewRequest, reviewLiveDealBatches } from './review-live-deals-llm.mjs';
import { reviewFingerprint, reviewClockContext, cachedSourceReview } from '../scraper/source-review-cache.js';
import { canonicalReviewEvidence, canonicalReviewEvidenceBeforeInstagramFooter, reviewClockEvidence,
  createInstagramFooterEvidenceAlias, resolveEvidenceAliases } from '../scraper/live-review-evidence.js';

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/live-review-instagram-footer.json', import.meta.url)));
const at = new Date('2026-12-03T22:27:02.589Z');
const policyKey = reviewFingerprint({ kind: 'live-review-per-deal-v2', model: 'gpt-6.2-sol',
  prompt: liveReviewRequest.toString(), minConfidence: .86,
  reasons: ['expired', 'not_a_deal', 'not_vienna', 'bad_source', 'duplicate', 'missing_link'] });
const raw = (row = fixture.rows[0], run = '4') => ({ original: structuredClone(row.original),
  input: { ...compactDeal(row.original, row.evidence[run]), duplicateCandidateIDs: [] }, peers: [] });
const key = (evidence, time = at) => reviewFingerprint({ policyKey, evidence,
  clock: reviewClockContext(reviewClockEvidence(evidence), time, { liveFeedReview: true }) });
const oldKey = value => key(canonicalReviewEvidenceBeforeInstagramFooter(value));
const record = id => { const result = { dealID: id, duplicateDealID: '', decision: 'keep', reason: 'ok',
  confidence: .9, message: 'Konkretes Angebot belegt.', suggestion: '', proposedPatch: {} };
  return { reviewedAt: at.toISOString(), day: '2026-12-03', result, resultHash: reviewFingerprint(result) }; };
const retry = () => ({ attempts: 2, firstFailedAt: at.toISOString(), lastFailedAt: at.toISOString(),
  nextRetryAt: new Date(+at + 6 * 3600000).toISOString() });
const aliasFor = (value, item, kind) => createInstagramFooterEvidenceAlias({ legacyKey: oldKey(value),
  legacyEvidence: value, policyKey, at, record: item, kind });

for (const row of fixture.rows) test(`actual footer-only window shift is stable and all primary bytes survive: ${row.id}`, () => {
  const a = raw(row, '4'), b = raw(row, '5');
  const oldA = canonicalReviewEvidenceBeforeInstagramFooter(a), oldB = canonicalReviewEvidenceBeforeInstagramFooter(b);
  assert.notEqual(reviewFingerprint(oldA), reviewFingerprint(oldB));
  const first = canonicalReviewEvidence(a), second = canonicalReviewEvidence(b);
  assert.deepEqual(first, second);
  for (const [source, previous, current] of [[a, oldA, first], [b, oldB, second]]) {
    const snippet = previous.input.targetEvidence.page.textSnippet;
    const prefix = snippet.slice(0, snippet.indexOf('Meta About Blog Jobs Help API Privacy '));
    assert.equal(current.input.targetEvidence.page.textSnippet, prefix);
    previous.input.targetEvidence.page.textSnippet = prefix;
    assert.deepEqual(current, previous, 'only the exact footer suffix may change');
    assert.ok(source.input.targetEvidence.page.textSnippet.includes('Meta About Blog Jobs Help API Privacy '));
  }
});

test('price, date, caption, merchant, location, approval, source and peer changes remain material', () => {
  const mutations = [
    x => { x.input.targetEvidence.page.textSnippet = x.input.targetEvidence.page.textSnippet.replace('GRATIS', '7 Euro'); },
    x => { x.input.targetEvidence.page.textSnippet = x.input.targetEvidence.page.textSnippet.replace('Log in to like', 'Nur bis 4.12.2026! Log in to like'); },
    x => { x.original.postCaption += ' Nur gegen Gutschein.'; },
    x => { x.original.title += ' geändert'; },
    x => { x.original.location = 'Andere Straße 9'; },
    x => { x.original.approvedAt = '2026-12-02T10:00:00Z'; },
    x => { x.original.validUntil = '2026-12-04'; },
    x => { x.input.targetEvidence.dates.validUntil = '2026-12-04'; },
    x => { x.input.targetEvidence.signals.mentionsVienna = false; },
    x => { x.input.targetEvidence.page.title += ' geändert'; },
    x => { x.input.targetEvidence.page.description += ' anderer Preis'; },
    x => { x.peers.push({ id: 'peer', title: 'Anderes Angebot', validUntil: '2026-12-05' }); },
  ];
  const before = raw();
  for (const mutate of mutations) {
    const changed = structuredClone(before); mutate(changed);
    assert.notEqual(reviewFingerprint(canonicalReviewEvidence(before)), reviewFingerprint(canonicalReviewEvidence(changed)), mutate.toString());
  }
});

test('ambiguous footer-shaped content, unrecognized suffixes and unverified identities are retained', () => {
  const mutations = [
    x => { x.input.targetEvidence.page.textSnippet += ' Ab morgen nur 1 Euro'; },
    x => { x.input.targetEvidence.page.textSnippet = x.input.targetEvidence.page.textSnippet.replace('Threads', 'Aktion endet morgen'); },
    x => { x.input.targetEvidence.page.textSnippet = x.input.targetEvidence.page.textSnippet.replace('More posts from kofteci_wien', 'More posts from another.merchant'); },
    x => { x.input.targetEvidence.page.textSnippet = x.input.targetEvidence.page.textSnippet.replace('See more posts Meta', 'See more posts Nur heute! Meta'); },
    x => { x.input.targetEvidence.page.description += ' Meta About Blog Jobs Help API Privacy'; },
    x => { x.original.postCaption += ' Log in to like or comment.'; },
    x => { x.original.ownerUsername = 'another.merchant'; },
    x => { x.original.metaGraphMediaId = '123456789'; },
    x => { x.input.targetEvidence.status = 'blocked'; },
    x => { x.input.targetEvidence.httpStatus = 403; },
    x => { x.input.targetEvidence.finalUrl = 'https://www.instagram.com/p/anotherPost/'; },
    x => { x.input.url = 'https://instagram.com.evil.example/p/DgNO4wARLUX/'; },
    x => { x.input.url = 'http://www.instagram.com/p/DgNO4wARLUX/'; },
    x => { x.input.targetEvidence.page.textSnippet = x.input.targetEvidence.page.textSnippet.replace('Meta About Blog Jobs Help API Privacy ', 'Meta About Blog Jobs Help API Privacy Meta About Blog Jobs Help API Privacy '); },
  ];
  for (const mutate of mutations) {
    const changed = raw(); mutate(changed);
    assert.deepEqual(canonicalReviewEvidence(changed), canonicalReviewEvidenceBeforeInstagramFooter(changed), mutate.toString());
  }
});

test('verified footer aliases bind exact old key, same policy, record bytes and original timestamp', () => {
  const value = raw(), item = record(value.input.id), legacyKey = oldKey(value);
  const alias = aliasFor(value, item, 'cache'), records = { [legacyKey]: item };
  const current = canonicalReviewEvidence(raw(fixture.rows[0], '5'));
  assert.deepEqual(resolveEvidenceAliases([alias], { kind: 'cache', evidence: current, policyKey, now: at, records }), [legacyKey]);
  for (const mutate of [
    x => { x.legacyKey = 'a'.repeat(64); }, x => { x.policyKey = 'b'.repeat(64); },
    x => { x.legacyEvidence.original.title += ' changed'; },
    x => { x.record.resultHash = 'c'.repeat(64); }, x => { x.at = new Date(+at + 1); },
    x => { x.legacyEvidence.input.targetEvidence.page.textSnippet = 'No footer'; },
  ]) {
    const options = structuredClone({ legacyKey, legacyEvidence: value, policyKey, at, record: item, kind: 'cache' });
    mutate(options); assert.throws(() => createInstagramFooterEvidenceAlias(options));
  }
  for (const mutate of [
    x => { x.evidence.input.targetEvidence.page.description += 'new terms'; },
    x => { x.policyKey = 'b'.repeat(64); },
    x => { x.records[legacyKey].result.message += 'changed'; },
    x => { x.now = new Date(+at - 1); }, x => { x.now = new Date(+at + 72 * 3600000); },
  ]) {
    const options = structuredClone({ kind: 'cache', evidence: current, policyKey, now: at, records });
    mutate(options); assert.deepEqual(resolveEvidenceAliases([alias], options), []);
  }
  assert.equal(cachedSourceReview({ entries: records }, legacyKey, { now: new Date(+at + 72 * 3600000), validate: () => true, liveFeedReview: true }), null);
});

test('unchanged old-format cached judgment survives without an alias and with no fresh classifier call', async () => {
  const value = raw(), item = record(value.input.id); let calls = 0;
  const cache = { version: 1, entries: { [oldKey(value)]: item } }, before = structuredClone(cache);
  const result = await reviewLiveDealBatches([value.input], { originals: [value.original], cache,
    now: at, classify: async () => { calls++; throw new Error('unexpected classifier'); } });
  assert.equal(result.stats.cachedDeals, 1); assert.equal(calls, 0); assert.deepEqual(cache, before);
});

test('old-format six-hour failure hold survives without an alias and cannot start a generation', async () => {
  const value = raw(), item = retry(), retries = { [oldKey(value)]: item }; let calls = 0;
  const result = await reviewLiveDealBatches([value.input], { originals: [value.original], cache: { version: 1, entries: {} },
    retryState: { version: 1, retries }, now: new Date(+at + 60000),
    classify: async () => { calls++; throw new Error('unexpected classifier'); } });
  assert.equal(result.stats.retryDeferredDeals, 1); assert.equal(calls, 0);
  assert.deepEqual(result.retryState.retries, retries);
});

test('changed observed footer reuses the verified completed alias without renewing it', async () => {
  const old = raw(), current = raw(fixture.rows[0], '5'), item = record(old.input.id); let calls = 0;
  const cache = { version: 1, entries: { [oldKey(old)]: item }, aliases: [aliasFor(old, item, 'cache')] }, before = structuredClone(cache);
  const result = await reviewLiveDealBatches([current.input], { originals: [current.original], cache, now: at,
    classify: async () => { calls++; throw new Error('unexpected classifier'); } });
  assert.equal(result.stats.cachedDeals, 1); assert.equal(calls, 0); assert.deepEqual(cache, before);
});

test('changed observed footer preserves verified retry alias across midnight, with original attempts and six-hour hold', async () => {
  const old = raw(), current = raw(fixture.rows[0], '5'), item = retry(); let calls = 0;
  const retries = { [oldKey(old)]: item }, aliases = [aliasFor(old, item, 'retry')];
  const result = await reviewLiveDealBatches([current.input], { originals: [current.original], cache: { version: 1, entries: {} },
    retryState: { version: 1, retries, aliases }, now: new Date('2026-12-03T23:10:00Z'),
    classify: async () => { calls++; throw new Error('unexpected classifier'); } });
  assert.equal(result.stats.retryDeferredDeals, 1); assert.equal(calls, 0); assert.deepEqual(result.retryState.retries, retries);
});

test('footer alias does not suppress required offer-date, result-day or policy revalidation', async () => {
  const value = raw(); value.original.description = 'Nur heute gratis.'; value.input.description = value.original.description;
  const item = record(value.input.id); item.result.message = 'Nur heute gültig.'; item.resultHash = reviewFingerprint(item.result);
  const alias = aliasFor(value, item, 'cache'); const now = new Date('2026-12-03T23:10:00Z');
  const result = await reviewLiveDealBatches([value.input], { originals: [value.original],
    cache: { version: 1, entries: { [oldKey(value)]: item }, aliases: [alias] }, now, maxBatches: 0 });
  assert.equal(result.stats.cachedDeals, 0); assert.equal(result.stats.deferredDeals, 1);
  assert.equal(policyKey, '4ae2642540a2c59ca8500ee904efde3f4dcea246f9fedb71eba77b94a7c8c00f');
});
