import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AiCreditDeferred } from '../scraper/ai-credit-budget.js';

process.env.DEAL_REVIEW_CHUNK_SIZE = '7';
const { reviewLiveDealBatches } = await import('./review-live-deals-llm.mjs');
const initialAt = new Date('2026-12-03T08:30:00Z');
const nextAt = new Date('2026-12-04T08:30:00Z');
const offers = n => Array.from({ length: n }, (_, i) => ({ id: `row-${i}`, title: `Fixture${i}`,
  brand: `Merchant${i}`, url: `https://example.invalid/${i}`, validUntil: '2027-01-31' }));
const success = rows => ({ parsed: { reviews: rows.map(row => ({ dealID: row.id, duplicateDealID: '',
  decision: 'keep', reason: 'ok', confidence: .9, message: 'Static source fixture.', suggestion: '', proposedPatch: {} })) } });
const review = (rows, options) => reviewLiveDealBatches(rows, { clock: () => 0, background: true,
  maxBatches: 6, maxRunMs: 2940000, chunkSize: 7, ...options });
const seeded = async () => review(offers(5), { now: initialAt, classify: async rows => success(rows) });

test('new rows fill one seven-row request together with oldest refresh rows and count each exactly once', async () => {
  const initial = await seeded(); const calls = [];
  const result = await review(offers(7), { now: nextAt, cache: initial.cache, refreshCached: true,
    classify: async rows => { calls.push(rows.map(row => row.id)); return success(rows); } });
  assert.deepEqual(calls, [['row-5', 'row-6', 'row-0', 'row-1', 'row-2', 'row-3', 'row-4']]);
  assert.equal(result.stats.aiCalls, 1); assert.equal(result.stats.aiReviewedDeals, 7);
  assert.equal(result.stats.cachedDeals, 0); assert.equal(result.stats.refreshedDeals, 5);
  assert.deepEqual(result.stats.reusedReviews, []); assert.equal(result.stats.deferredDeals, 0);
  assert.equal(result.stats.deferredRefreshDeals, 0); assert.equal(result.stats.freshnessMet, true);
  assert.equal(result.reviews.length, 7); assert.equal(Object.keys(result.cache.entries).length, 7);
  for (const entry of Object.values(result.cache.entries)) assert.equal(entry.reviewedAt, nextAt.toISOString());
});

test('invalid mixed response retains valid old cache and exposes only uncached partial new suggestions', async () => {
  const initial = await seeded(); const before = JSON.stringify(initial.cache); let inFlight;
  const result = await review(offers(7), { now: nextAt, cache: initial.cache, refreshCached: true,
    checkpoint: async ({ retryState }) => { if (retryState.inFlight) inFlight = structuredClone(retryState); },
    classify: async rows => {
      assert.equal(inFlight.inFlight.keys.length, 7, 'all mixed rows receive a durable hold before dispatch');
      assert.equal(Object.keys(inFlight.retries).length, 7);
      const partial = success([rows[0], rows[2]]);
      partial.parsed.reviews[1].decision = 'remove'; partial.parsed.reviews[1].reason = 'expired';
      return partial;
    } });
  assert.equal(result.stats.aiCalls, 1); assert.equal(result.stats.attemptedDeals, 7);
  assert.equal(result.stats.aiReviewedDeals, 1); assert.equal(result.stats.cachedDeals, 5);
  assert.equal(result.stats.refreshedDeals, 0); assert.equal(result.stats.failedDeals, 6);
  assert.equal(result.stats.uncachedIncompleteGroups, 1); assert.equal(result.stats.incompleteRefreshGroups, 1);
  assert.equal(result.stats.freshnessMet, false); assert.equal(result.stats.status, 'degraded');
  assert.equal(result.reviews.find(row => row.dealID === 'row-0').decision, 'keep', 'a partial refresh cannot replace old valid evidence');
  assert.equal(result.reviews.find(row => row.dealID === 'row-5').decision, 'keep');
  assert.equal(result.reviews.some(row => row.dealID === 'row-6'), false);
  assert.equal(JSON.stringify(result.cache), before, 'no partial result renews or creates a cache entry');
  assert.equal(result.stats.reusedReviews.length, 5);
  assert.equal(Object.keys(result.retryState.retries).length, 7, 'one ambiguous group holds every dispatched row');
  const held = await review(offers(7), { now: new Date(+nextAt + 600000), cache: result.cache,
    retryState: result.retryState, refreshCached: true, classify: () => assert.fail('mixed group retry hold must survive') });
  assert.equal(held.stats.cachedDeals, 5); assert.equal(held.stats.retryDeferredDeals, 2);
  assert.deepEqual(held.retryState.retries, result.retryState.retries);
});

test('complete refresh rows in an otherwise invalid mixed group do not renew old coverage', async () => {
  const initial = await seeded(); const before = JSON.stringify(initial.cache);
  const result = await review(offers(7), { now: nextAt, cache: initial.cache, refreshCached: true,
    classify: async rows => success(rows.filter(row => Number(row.id.slice(4)) < 5)) });
  assert.equal(result.stats.aiReviewedDeals, 0); assert.equal(result.stats.cachedDeals, 5);
  assert.equal(result.stats.failedDeals, 7); assert.equal(result.stats.refreshedDeals, 0);
  assert.equal(result.stats.uncachedIncompleteGroups, 1); assert.equal(result.stats.incompleteRefreshGroups, 1);
  assert.equal(JSON.stringify(result.cache), before);
});

test('mixed transport failure preserves cached coverage, durable holds and the no-next-POST rule', async () => {
  const initial = await seeded(); const before = JSON.stringify(initial.cache); let calls = 0;
  const result = await review(offers(7), { now: nextAt, cache: initial.cache, refreshCached: true,
    classify: async () => { calls++; throw Object.assign(new AiCreditDeferred('provider-transport-unavailable', 'provider-transport'), { transportCode: 'TimeoutError' }); } });
  assert.equal(calls, 1); assert.equal(result.stats.aiCalls, 1); assert.equal(result.stats.failedDeals, 7);
  assert.equal(result.stats.cachedDeals, 5); assert.equal(result.stats.aiReviewedDeals, 0);
  assert.equal(result.stats.refreshedDeals, 0); assert.equal(result.stats.freshnessMet, false);
  assert.equal(JSON.stringify(result.cache), before); assert.equal(Object.keys(result.retryState.retries).length, 7);
});

test('mixed admission deferral counts only missing rows as uncovered and never spends retry attempts', async () => {
  const initial = await seeded(); const before = JSON.stringify(initial.cache);
  const result = await review(offers(7), { now: nextAt, cache: initial.cache, refreshCached: true,
    classify: async () => { throw new AiCreditDeferred('shared-spend-limit'); } });
  assert.equal(result.stats.aiCalls, 0); assert.equal(result.stats.attemptedDeals, 0);
  assert.equal(result.stats.failedDeals, 0); assert.equal(result.stats.cachedDeals, 5);
  assert.equal(result.stats.deferredDeals, 2); assert.equal(result.stats.deferredRefreshDeals, 5);
  assert.deepEqual(result.retryState.retries, {}); assert.equal(JSON.stringify(result.cache), before);
});

test('six full mixed-capable batches never exceed the existing generation count or consume a seventh call', async () => {
  const initial = await review(offers(53), { now: initialAt, maxBatches: Infinity, classify: async rows => success(rows) });
  const groups = [];
  const result = await review(offers(75), { now: nextAt, cache: initial.cache, refreshCached: true,
    classify: async rows => { groups.push(rows.map(row => row.id)); return success(rows); } });
  assert.deepEqual(groups.map(rows => rows.length), [7, 7, 7, 7, 7, 7]);
  assert.equal(result.stats.aiCalls, 6); assert.equal(result.stats.aiReviewedDeals, 42);
  assert.equal(result.stats.refreshedDeals, 20); assert.equal(result.stats.cachedDeals, 33);
  assert.equal(result.stats.deferredDeals, 0); assert.equal(result.stats.deferredRefreshDeals, 33);
  assert.equal(result.stats.freshnessMet, true); assert.equal(result.stats.requestLimitReached, true);
  assert.deepEqual(groups.flat().slice(0, 22), offers(75).slice(53).map(row => row.id), 'all missing rows remain ahead of refresh work');
});

test('known daily clock changes at or before old TTL defer only optional renewal, including exact TTL equality', async () => {
  const row = { ...offers(1)[0], validUntil: '2026-12-06' };
  const initial = await review([row], { now: initialAt, classify: async rows => success(rows) });
  const before = JSON.stringify(initial.cache);
  const retained = await review([row], { now: nextAt, cache: initial.cache, refreshCached: true,
    classify: () => assert.fail('known source change at the48h assessment/oldTTL makes optional renewal redundant') });
  assert.equal(retained.stats.cachedDeals, 1); assert.equal(retained.stats.calendarRefreshDeferredDeals, 1);
  assert.equal(retained.stats.aiCalls, 0); assert.equal(JSON.stringify(retained.cache), before);
  const due = await review([row], { now: new Date('2026-12-06T08:30:00Z'), cache: retained.cache,
    refreshCached: true, classify: async rows => success(rows) });
  assert.equal(due.stats.aiCalls, 1); assert.equal(due.stats.cachedDeals, 0);
  assert.equal(due.stats.aiReviewedDeals, 1, 'mandatory current review is never skipped by future planning');
});

test('cache expiring before the next existing daily assessment is renewed even if a later source boundary is known', async () => {
  const row = { ...offers(1)[0], validUntil: '2026-12-05' };
  const old = new Date(+nextAt - 60 * 3600000);
  const initial = await review([row], { now: old, classify: async rows => success(rows) });
  const renewed = await review([row], { now: nextAt, cache: initial.cache, refreshCached: true,
    classify: async rows => success(rows) });
  assert.equal(renewed.stats.calendarRefreshDeferredDeals, 0);
  assert.equal(renewed.stats.refreshedDeals, 1);
  assert.equal(Object.values(renewed.cache.entries)[0].reviewedAt, nextAt.toISOString());
});

test('relative result wording retains day-sensitive validation without spending an optional renewal', async () => {
  const rows = offers(1);
  const initial = await review(rows, { now: nextAt, classify: async group => {
    const result = success(group); result.parsed.reviews[0].message = 'Nur heute gültig'; return result;
  } });
  const retained = await review(rows, { now: new Date(+nextAt + 3600000), cache: initial.cache,
    refreshCached: true, classify: () => assert.fail('current calendar result must be reconsidered tomorrow anyway') });
  assert.equal(retained.stats.calendarRefreshDeferredDeals, 1); assert.equal(retained.stats.cachedDeals, 1);
  const tomorrow = await review(rows, { now: new Date(+nextAt + 86400000), cache: retained.cache,
    refreshCached: true, classify: async group => success(group) });
  assert.equal(tomorrow.stats.aiReviewedDeals, 1); assert.equal(tomorrow.stats.cachedDeals, 0);
});

test('sanitized terminal diagnostics survive the review report without private provider error prose', async () => {
  const diagnostics = { status: 'incomplete', incompleteReason: 'max_output_tokens', errorCode: null };
  const result = await review(offers(1), { now: nextAt, classify: async () => {
    const error = new AiCreditDeferred('background-response-unavailable', 'provider-response');
    error.backgroundDiagnostics = diagnostics;
    error.message = 'PRIVATE provider text';
    throw error;
  } });
  assert.deepEqual(result.stats.failures[0].backgroundDiagnostics, diagnostics);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  assert.equal(result.stats.failedDeals, 1);
});
