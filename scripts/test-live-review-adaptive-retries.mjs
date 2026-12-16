import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AiCreditDeferred, OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS } from '../scraper/ai-credit-budget.js';

process.env.DEAL_REVIEW_CHUNK_SIZE = '8';
const { reviewLiveDealBatches, pendingReviewOrder } = await import('./review-live-deals-llm.mjs');
const now = new Date('2026-12-03T19:00:00Z');
const offers = count => Array.from({ length: count }, (_, n) => ({ id: `adaptive-${n}`,
  title: `Fixture${n}`, brand: `Merchant${n}`, url: `https://example.invalid/${n}`, validUntil: '2027-01-31' }));
const success = rows => ({ parsed: { reviews: rows.map(row => ({ dealID: row.id, duplicateDealID: '',
  decision: 'keep', reason: 'ok', confidence: .9, message: 'Static verified fixture.', suggestion: '', proposedPatch: {} })) } });
const run = (rows, options) => reviewLiveDealBatches(rows, { now, clock: () => 0, background: true,
  chunkSize: 8, maxBatches: 6, maxRunMs: 6 * OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS + 60000, ...options });
const incomplete = () => Object.assign(new AiCreditDeferred('background-output-budget-exhausted', 'provider-response'),
  { haltBatch: false, backgroundDiagnostics: { status: 'incomplete', incompleteReason: 'max_output_tokens', errorCode: null } });
const failedSeven = async () => run(offers(7), { classify: async () => { throw incomplete(); } });

test('carry the 18 missing reviews in a 57/75 checkpoint into the next bounded run', async () => {
  const rows = offers(75);
  const nine = await run(rows.slice(0, 9), { classify: async batch => success(batch) });
  const first = await run(rows, { cache: nine.cache, classify: async batch => success(batch) });
  assert.equal(first.stats.cachedDeals, 9);
  assert.equal(first.stats.aiCalls, 6);
  assert.equal(first.stats.freshnessMet, false);
  const pending = rows.slice(57).map(row => row.id);
  assert.deepEqual(first.stats.pendingDealIDs, pending);
  const previous = { source: 'github-live-deal-llm-review', mode: 'cache-reconcile',
    apply: false, inProgress: false, generatedAt: now.toISOString(), reviews: first.reviews,
    reconciliation: { excludedDealIds: [pending.at(-1)] },
    targetEvidence: rows.slice(0, -1).map(row => ({ dealID: row.id })) };
  assert.deepEqual(pendingReviewOrder(previous, now), pending);
  for (const patch of [{ inProgress: true }, { apply: true }, { reconciliation: null },
    { generatedAt: new Date(+now + 1).toISOString() }, { targetEvidence: null }]) {
    assert.deepEqual(pendingReviewOrder({ ...previous, ...patch }, now), []);
  }
  const sent = [];
  const continuation = await run([...rows].reverse(), { cache: structuredClone(first.cache),
    pendingDealIDs: pendingReviewOrder({ ...previous, reviewCache: first.stats }, now),
    classify: async batch => { sent.push(batch.map(row => row.id)); return success(batch); } });
  assert.deepEqual(sent.flat(), pending);
  assert.deepEqual(sent.map(row => row.length), [8, 8, 2]);
  assert.equal(continuation.stats.freshnessMet, true);
  assert.deepEqual(continuation.stats.pendingDealIDs, []);
  // Every source changed. Preserve all old queue positions, never accept
  // a review by ID, and still stop exactly at the six-call limit.
  const changed = await run(rows.map(row => ({ ...row, title: 'Updated ' + row.title })), {
    cache: first.cache, pendingDealIDs: pending, classify: async batch => success(batch) });
  assert.deepEqual(changed.stats.completedReviewExecutions.flatMap(x => x.dealIDs).slice(0, 18), pending);
  assert.equal(changed.stats.cachedDeals, 0);
  assert.equal(changed.stats.aiCalls, 6);
  assert.equal(changed.stats.pendingDealIDs.length, 27);
});

test('old positions cannot bypass failure holds, missing proof or disappeared deals', async () => {
  const failed = await failedSeven();
  const waiting = await run(offers(9), { now: new Date(+now + 60000), retryState: failed.retryState,
    pendingDealIDs: ['removed', 'adaptive-8', 'adaptive-0'], excludedDealIds: ['adaptive-8'],
    classify: async group => { assert.deepEqual(group.map(r => r.id), ['adaptive-7']); return success(group); } });
  assert.equal(waiting.stats.retryDeferredDeals, 7);
  assert.equal(waiting.stats.pendingDealIDs.length, 8);
  assert.deepEqual(waiting.stats.pendingDealIDs.slice(0, 2), ['adaptive-8', 'adaptive-0']);
  assert.equal(waiting.stats.freshnessMet, false);
});

test('a persistent full queue cannot permanently starve previously deferred eligible retries', async () => {
  const failed = await failedSeven();
  const calls = [];
  const result = await run(offers(75), { now: new Date(+now + 3600001), retryState: failed.retryState,
    pendingDealIDs: ['adaptive-4','adaptive-3','adaptive-2','adaptive-1'],
    classify: async group => { calls.push(group.map(row => row.id)); return success(group); } });
  assert.deepEqual(calls.map(call => call.length), [8,3,8,8,8,8]);
  assert.deepEqual(calls[1], ['adaptive-4','adaptive-3','adaptive-2']);
  assert.equal(result.stats.failedDeals, 0);
  assert.equal(result.stats.requestLimitReached, true);
  assert.equal(result.stats.pendingDealIDs[0], 'adaptive-1');
  assert.equal(Object.keys(result.retryState.retries).length, 4);
});

test('seven prior failures respect their hold, then recover in3+3+1 without inline retries', async () => {
  const first = await failedSeven();
  assert.equal(first.stats.aiCalls, 1); assert.equal(first.stats.failedDeals, 7);
  const held = await run(offers(7), { now: new Date(+now + 3599999), retryState: first.retryState,
    classify: () => assert.fail('small groups do not authorize an early request') });
  assert.equal(held.stats.aiCalls, 0); assert.equal(held.stats.retryDeferredDeals, 7);
  assert.deepEqual(held.retryState.retries, first.retryState.retries);
  const batches = [], durableSizes = [];
  const recovered = await run(offers(7), { now: new Date(+now + 3600001), retryState: first.retryState,
    checkpoint: async ({ retryState }) => { if (retryState.inFlight) durableSizes.push(retryState.inFlight.keys.length); },
    classify: async rows => { batches.push(rows.map(row => row.id)); return success(rows); } });
  assert.deepEqual(batches.map(rows => rows.length), [3, 3, 1]);
  assert.deepEqual(durableSizes, [3, 3, 1], 'each small request remains durably checkpointed before dispatch');
  assert.equal(new Set(batches.flat()).size, 7); assert.equal(recovered.stats.aiCalls, 3);
  assert.equal(recovered.stats.aiReviewedDeals, 7); assert.equal(recovered.stats.freshnessMet, true);
  assert.deepEqual(recovered.retryState.retries, {});
});

test('normal new work retains eight-row batches and never absorbs a known failed row', async () => {
  const initial = await failedSeven(), batches = [];
  const checked = await run(offers(9), { now: new Date(+now + 3600001), retryState: initial.retryState,
    classify: async rows => { batches.push(rows.map(row => row.id)); return success(rows); } });
  assert.deepEqual(batches.map(rows => rows.length), [2, 3, 3, 1]);
  assert.deepEqual(batches[0], ['adaptive-7', 'adaptive-8']);
  assert.ok(batches.slice(1).every(rows => rows.every(id => Number(id.slice(9)) < 7)));
  assert.equal(checked.stats.freshnessMet, true);
  const freshBatches = [];
  const fresh = await run(offers(17), { classify: async rows => { freshBatches.push(rows.length); return success(rows); } });
  assert.deepEqual(freshBatches, [8, 8, 1]); assert.equal(fresh.stats.freshnessMet, true);
});

test('six-call cap counts normal and recovery groups together and retains untouched due receipts', async () => {
  const initial = await failedSeven(), batches = [];
  const checked = await run(offers(47), { now: new Date(+now + 3600001), retryState: initial.retryState,
    classify: async rows => { batches.push(rows.map(row => row.id)); return success(rows); } });
  assert.deepEqual(batches.map(rows => rows.length), [8, 8, 8, 8, 8, 3]);
  assert.equal(checked.stats.aiCalls, 6); assert.equal(checked.stats.aiReviewedDeals, 43);
  assert.equal(checked.stats.deferredDeals, 4); assert.equal(checked.stats.failedDeals, 0);
  assert.equal(checked.stats.requestLimitReached, true); assert.equal(checked.stats.freshnessMet, false);
  assert.deepEqual(batches.flat().slice(0, 40), offers(47).slice(7).map(row => row.id));
  assert.equal(Object.keys(checked.retryState.retries).length, 4);
  for (const [key, record] of Object.entries(checked.retryState.retries)) assert.deepEqual(record, initial.retryState.retries[key]);
});

test('partial recovery responses are never cached and each failed row advances only one attempt per run', async () => {
  const initial = await failedSeven(), batches = [];
  const partial = await run(offers(7), { now: new Date(+now + 3600001), retryState: initial.retryState,
    classify: async rows => { batches.push(rows.map(row => row.id)); return success(rows.slice(0, rows.length - 1)); } });
  assert.deepEqual(batches.map(rows => rows.length), [3, 3, 1]);
  assert.equal(new Set(batches.flat()).size, 7); assert.equal(partial.stats.aiCalls, 3);
  assert.equal(partial.stats.aiReviewedDeals, 4); assert.equal(partial.stats.failedDeals, 3);
  assert.equal(partial.stats.uncachedIncompleteGroups, 3); assert.equal(partial.stats.freshnessMet, false);
  assert.deepEqual(partial.cache.entries, {});
  assert.equal(Object.keys(partial.retryState.retries).length, 7);
  for (const record of Object.values(partial.retryState.retries)) {
    assert.equal(record.attempts, 2); assert.equal(record.firstFailedAt, now.toISOString());
    assert.equal(record.nextRetryAt, new Date(+now + 7 * 3600000 + 1).toISOString());
  }
});

test('small recovery groups preserve the existing1h/6h/72h waits and three-attempt ceiling', async () => {
  let previous = await failedSeven();
  for (const offset of [3600001, 7 * 3600000 + 2]) {
    const batches = [];
    const next = await run(offers(7), { now: new Date(+now + offset), retryState: previous.retryState,
      classify: async rows => { batches.push(rows.map(row => row.id)); throw incomplete(); } });
    assert.deepEqual(batches.map(rows => rows.length), [3, 3, 1]);
    assert.equal(new Set(batches.flat()).size, 7); assert.equal(next.stats.aiCalls, 3);
    previous = next;
  }
  for (const record of Object.values(previous.retryState.retries)) {
    assert.equal(record.attempts, 3); assert.equal(record.firstFailedAt, now.toISOString());
    assert.equal(record.nextRetryAt, new Date(+now + 72 * 3600000).toISOString());
  }
  const blocked = await run(offers(7), { now: new Date(+now + 8 * 3600000), retryState: previous.retryState,
    classify: () => assert.fail('three failures cannot dispatch a fourth attempt') });
  assert.equal(blocked.stats.aiCalls, 0); assert.equal(blocked.stats.retryDeferredDeals, 7);
  assert.deepEqual(blocked.retryState.retries, previous.retryState.retries);
});

test('grouping never changes source-bound cache keys or completed review timestamps', async () => {
  const rows = offers(17);
  const initial = await run(rows, { chunkSize: 3, classify: async group => success(group) });
  assert.equal(initial.stats.aiReviewedDeals, 17);
  const before = JSON.stringify(initial.cache);
  const reused = await run(rows, { now: new Date(+now + 600000), cache: initial.cache, chunkSize: 8,
    classify: () => assert.fail('completed same-policy evidence remains reusable regardless of grouping') });
  assert.equal(reused.stats.cachedDeals, 17); assert.equal(reused.stats.aiCalls, 0);
  assert.equal(JSON.stringify(reused.cache), before);
});
