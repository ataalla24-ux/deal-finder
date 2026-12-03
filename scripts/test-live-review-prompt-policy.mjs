import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { AiCreditDeferred, OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS, OPENAI_MODEL_TIMEOUT_MS } from '../scraper/ai-credit-budget.js';
import { reviewClockContext, reviewFingerprint } from '../scraper/source-review-cache.js';
import { canonicalReviewEvidence, reviewClockEvidence, legacyReviewEvidence, createEvidenceAlias } from '../scraper/live-review-evidence.js';
import { liveReviewRequest, requestLiveDealChunk, reviewLiveDealBatches } from './review-live-deals-llm.mjs';

const prior = JSON.parse(fs.readFileSync(new URL('./fixtures/live-review-prior-policy.json', import.meta.url)));
const oldPolicy = prior.policyKey;
const now = new Date('2026-12-03T19:00:00Z');
const model = 'gpt-6.2-sol';
const reasons = ['expired', 'not_a_deal', 'not_vienna', 'bad_source', 'duplicate', 'missing_link'];
const currentPolicy = reviewFingerprint({ kind: 'live-review-per-deal-v2', model,
  prompt: liveReviewRequest.toString(), minConfidence: .86, reasons });
const offer = () => ({ id: 'legacy-a', brand: 'Cafe', title: 'Kaffee um2EUR',
  description: 'Belegte Konditionen', url: 'https://example.invalid/a', validUntil: '2027-01-31',
  targetEvidence: { status: 'ok', page: { title: 'Kaffee um2EUR' } } });
const evidence = row => ({ input: { ...row, duplicateCandidateIDs: [] }, original: row, peers: [] });
const canonicalKey = (row, policyKey, at) => {
  const value = canonicalReviewEvidence(evidence(row));
  return reviewFingerprint({ policyKey, evidence: value, clock: reviewClockContext(reviewClockEvidence(value), at, { liveFeedReview: true }) });
};
const resultRow = row => ({ dealID: row.id, duplicateDealID: '', decision: 'keep', reason: 'ok', confidence: .9,
  message: 'Beleg vorhanden.', suggestion: '', proposedPatch: {} });
const result = rows => ({ parsed: { reviews: rows.map(resultRow) } });
const cacheRecord = row => ({ reviewedAt: now.toISOString(), day: '2026-12-03', result: resultRow(row), resultHash: reviewFingerprint(resultRow(row)) });
const retryRecord = (at = now, attempts = 1) => ({ attempts, firstFailedAt: at.toISOString(), lastFailedAt: at.toISOString(),
  nextRetryAt: new Date(+at + (attempts === 3 ? 72 : attempts === 2 ? 6 : 1) * 3600000).toISOString() });
const run = (rows, options) => reviewLiveDealBatches(rows, { clock: () => 0, model, ...options });

test('concision changes policy identity while preserving every prior criterion, input and all nine patch fields', () => {
  assert.notEqual(currentPolicy, oldPolicy);
  assert.equal(currentPolicy, '4ae2642540a2c59ca8500ee904efde3f4dcea246f9fedb71eba77b94a7c8c00f',
    'wait and recovery-group changes must preserve completed review identity');
  const rows = [offer()], peers = [{ id: 'other', title: 'Unmodified comparison', description: 'All conditions kept' }];
  const request = JSON.parse(liveReviewRequest(rows, now.toISOString(), peers, model).body);
  for (const sentence of prior.systemPrompt.split(/(?<=[.!?])\s+(?=[A-Z])/u)) assert.ok(request.messages[0].content.includes(sentence), sentence);
  const schema = structuredClone(request.response_format), previousSchema = structuredClone(prior.schema);
  delete schema.json_schema.schema.properties.reviews.maxItems;
  delete previousSchema.json_schema.schema.properties.reviews.maxItems;
  assert.deepEqual(schema, previousSchema, 'all decision/patch fields and strict schema criteria remain intact');
  const patch = request.response_format.json_schema.schema.properties.reviews.items.properties.proposedPatch;
  assert.equal(patch.required.length, 9); assert.deepEqual(patch.required, Object.keys(patch.properties));
  assert.deepEqual(JSON.parse(request.messages[1].content).deals, rows);
  assert.deepEqual(JSON.parse(request.messages[1].content).duplicateCandidates, peers);
  assert.match(request.messages[0].content, /unmittelbar flag mit weak_evidence/);
  assert.match(request.messages[0].content, /maximal 160 Zeichen/);
  assert.match(request.messages[0].content, /description hat hoechstens 400 Zeichen/);
  assert.match(request.messages[0].content, /flag mit unclear und leeren Patch-Feldern/);
});

test('new policy never reuses or renews old completed canonical or alias judgments', async () => {
  const row = offer(), record = cacheRecord(row);
  const canonical = canonicalKey(row, oldPolicy, now);
  const legacy = legacyReviewEvidence(evidence(row));
  const legacyKey = reviewFingerprint({ policyKey: oldPolicy, evidence: legacy, clock: reviewClockContext(legacy, now, { liveFeedReview: true }) });
  const alias = createEvidenceAlias({ legacyKey, legacyEvidence: legacy, policyKey: oldPolicy, at: now, record, kind: 'cache' });
  const cache = { version: 1, entries: { [canonical]: record, [legacyKey]: record }, aliases: [alias] };
  const before = JSON.stringify(cache);
  const deferred = await run([row], { now, cache, maxBatches: 0, classify: () => assert.fail('offline check never generates') });
  assert.equal(deferred.stats.cachedDeals, 0); assert.equal(deferred.stats.deferredDeals, 1);
  assert.equal(JSON.stringify(cache), before);
  const checked = await run([row], { now, cache, classify: async rows => result(rows) });
  assert.equal(checked.stats.aiCalls, 1); assert.equal(checked.stats.cachedDeals, 0);
  assert.deepEqual(cache.entries[canonical], record); assert.deepEqual(cache.entries[legacyKey], record);
  assert.ok(cache.entries[canonicalKey(row, currentPolicy, now)]);
});

test('known old canonical retry holds survive a prompt change and do not reset attempts', async () => {
  const row = offer(), oldKey = canonicalKey(row, oldPolicy, now), record = retryRecord(now, 2);
  const saved = { version: 1, retries: { [oldKey]: record } };
  const held = await run([row], { now: new Date(+now + 600000), retryState: saved,
    classify: () => assert.fail('prompt change cannot clear the old failed-request hold') });
  assert.equal(held.stats.retryDeferredDeals, 1); assert.equal(held.stats.aiCalls, 0);
  assert.deepEqual(held.retryState.retries, saved.retries);
  const dueAt = new Date(+now + 6 * 3600000 + 1);
  const retried = await run([row], { now: dueAt, retryState: saved,
    classify: async () => { throw new AiCreditDeferred('provider-transport-unavailable', 'provider-transport'); } });
  assert.equal(retried.stats.aiCalls, 1); assert.equal(Object.keys(retried.retryState.retries).length, 1);
  const newReceipt = Object.values(retried.retryState.retries)[0];
  assert.equal(newReceipt.attempts, 3); assert.equal(newReceipt.firstFailedAt, now.toISOString());
  assert.equal(newReceipt.nextRetryAt, new Date(+now + 72 * 3600000).toISOString());
  assert.ok(retried.retryState.retries[canonicalKey(row, currentPolicy, dueAt)]);
});

test('historical retry lookup crosses only clock boundaries; changed source facts remain independent', async () => {
  const row = { ...offer(), title: 'Nur heute Kaffee' }, oldKey = canonicalKey(row, oldPolicy, now), saved = { version: 1, retries: { [oldKey]: retryRecord(now, 3) } };
  const tomorrow = new Date(+now + 86400000);
  const held = await run([row], { now: tomorrow, retryState: saved, classify: () => assert.fail('known clock-only shift cannot reset a72h hold') });
  assert.equal(held.stats.retryDeferredDeals, 1); assert.deepEqual(held.retryState.retries, saved.retries);
  for (const changed of [{ ...row, validUntil: '2027-02-01' }, { ...row, description: 'Changed merchant conditions' },
    { ...row, targetEvidence: { status: 'ok', page: { title: 'Different confirmed offer' } } }]) {
    const checked = await run([changed], { now: tomorrow, retryState: saved, classify: async rows => result(rows) });
    assert.equal(checked.stats.aiCalls, 1); assert.equal(checked.stats.retryDeferredDeals, 0);
    assert.deepEqual(checked.retryState.retries[oldKey], saved.retries[oldKey], 'unrelated old receipt is retained');
  }
});

test('verified raw legacy retry aliases survive the policy update; tampered aliases do not match', async () => {
  const row = offer(), legacy = legacyReviewEvidence(evidence(row));
  const legacyKey = reviewFingerprint({ policyKey: oldPolicy, evidence: legacy, clock: reviewClockContext(legacy, now, { liveFeedReview: true }) });
  const record = retryRecord();
  const alias = createEvidenceAlias({ legacyKey, legacyEvidence: legacy, policyKey: oldPolicy, at: now, record, kind: 'retry' });
  const saved = { version: 1, retries: { [legacyKey]: record }, aliases: [alias] };
  const held = await run([row], { now: new Date(+now + 1000), retryState: saved, classify: () => assert.fail('verified oldalias hold must survive newprompt') });
  assert.equal(held.stats.retryDeferredDeals, 1); assert.deepEqual(held.retryState, saved);
  const corrupt = structuredClone(saved); corrupt.aliases[0].recordHash = 'f'.repeat(64);
  const checked = await run([row], { now: new Date(+now + 1000), retryState: corrupt, classify: async rows => result(rows) });
  assert.equal(checked.stats.aiCalls, 1); assert.equal(checked.stats.retryDeferredDeals, 0);
});

test('unknown prior policy keys cannot bridge unverifiable retry state', async () => {
  const row = offer(), key = canonicalKey(row, 'a'.repeat(64), now), saved = { version: 1, retries: { [key]: retryRecord() } };
  const checked = await run([row], { now, retryState: saved, classify: async rows => result(rows) });
  assert.equal(checked.stats.aiCalls, 1); assert.equal(checked.stats.retryDeferredDeals, 0);
  assert.deepEqual(checked.retryState.retries[key], saved.retries[key]);
});

test('only the live request explicitly opts into bounded continuation after a known terminal incomplete response', async () => {
  let captured;
  const checked = await requestLiveDealChunk([offer()], now.toISOString(), [], model,
    { remainingRunMs: OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS + 5000, background: true, fetchWithBudget: async (_url, _init, options) => {
      captured = options;
      return Response.json({ choices: [{ message: { content: JSON.stringify(result([offer()]).parsed) } }] });
    } });
  assert.deepEqual(captured, { background: true, allowIncompleteBatchContinuation: true, executionProfile: 'live-deal-review', backgroundWaitProfile: 'live-review' });
  assert.equal(checked.parsed.reviews.length, 1);
});

test('synchronous live requests do not opt into an unrelated background wait profile', async () => {
  let captured;
  const checked = await requestLiveDealChunk([offer()], now.toISOString(), [], model,
    { remainingRunMs: OPENAI_MODEL_TIMEOUT_MS, background: false, fetchWithBudget: async (_url, _init, options) => {
      captured = options;
      return Response.json({ choices: [{ message: { content: JSON.stringify(result([offer()]).parsed) } }] });
    } });
  assert.deepEqual(captured, { background: false, allowIncompleteBatchContinuation: true });
  assert.equal(checked.parsed.reviews.length, 1);
});
