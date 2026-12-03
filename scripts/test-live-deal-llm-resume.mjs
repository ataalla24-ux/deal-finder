import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AiCreditDeferred } from '../scraper/ai-credit-budget.js';
import { loadSourceReviewCache, saveSourceReviewCache } from '../scraper/source-review-cache.js';
import { liveReviewRetryState, reviewLiveDealBatches } from './review-live-deals-llm.mjs';

const now = new Date('2026-12-03T19:00:00Z');
const deals = count => Array.from({ length: count }, (_, n) => ({ id: `deal-${n}`,
  title: `Angebot ${n}`, brand: `Lokal ${n}`, url: `https://example.test/${n}`, validUntil: '2026-12-31' }));
const success = rows => ({ parsed: { reviews: rows.map(row => ({ dealID: row.id,
  duplicateDealID: '', decision: 'keep', reason: 'ok', confidence: 0.9,
  message: 'Beleg vorhanden', suggestion: '', proposedPatch: {} })) } });
const timeout = () => Object.assign(new AiCreditDeferred('provider-transport-unavailable', 'provider-transport'),
  { transportCode: 'TimeoutError' });

test('completed batch survives actual cache reload, timeout stops POSTs, later runs respect cooldown and resume missing evidence', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-live-checkpoint-'));
  const file = path.join(dir, 'cache.json');
  let persisted, calls = [], checkpointAt = now;
  try {
    const checkpoint = async ({ cache, retryState }) => {
      saveSourceReviewCache(file, cache, checkpointAt);
      persisted = structuredClone(retryState);
    };
    const first = await reviewLiveDealBatches(deals(6), { now, chunkSize: 2, checkpoint,
      classify: async rows => { calls.push(rows.map(row => row.id)); if (calls.length === 2) throw timeout(); return success(rows); } });
    assert.deepEqual(calls, [['deal-0', 'deal-1'], ['deal-2', 'deal-3']]);
    assert.equal(first.stats.attemptedDeals, 4);
    assert.equal(first.stats.aiReviewedDeals, 2);
    assert.equal(first.stats.failedDeals, 2);
    assert.equal(first.stats.deferredDeals, 2);
    assert.equal(first.stats.freshnessMet, false);
    assert.equal(Object.keys(loadSourceReviewCache(file).entries).length, 2);
    assert.equal(Object.keys(persisted.retries).length, 2);
    checkpointAt = new Date(+now + 1800000);
    const second = await reviewLiveDealBatches(deals(6), { now: checkpointAt, chunkSize: 2,
      cache: loadSourceReviewCache(file), retryState: persisted, checkpoint,
      classify: async rows => { calls.push(rows.map(row => row.id)); return success(rows); } });
    assert.deepEqual(calls.at(-1), ['deal-4', 'deal-5']);
    assert.equal(second.stats.retryDeferredDeals, 2);
    assert.equal(second.stats.cachedDeals, 2);
    assert.equal(second.stats.status, 'degraded');
    const third = await reviewLiveDealBatches(deals(6), { now: new Date(+now + 3600001), chunkSize: 2,
      cache: second.cache, retryState: second.retryState,
      classify: async rows => { calls.push(rows.map(row => row.id)); return success(rows); } });
    assert.deepEqual(calls.at(-1), ['deal-2', 'deal-3']);
    assert.equal(third.stats.cachedDeals, 4);
    assert.equal(third.stats.aiReviewedDeals, 2);
    assert.equal(third.stats.status, 'complete');
    assert.deepEqual(third.retryState.retries, {});
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('checkpoint write failure prevents a later POST and earlier completed evidence can resume', async () => {
  let calls = 0, persisted;
  await assert.rejects(reviewLiveDealBatches(deals(4), { now, chunkSize: 2,
    classify: async rows => { calls++; return success(rows); },
    checkpoint: async ({ cache }) => { persisted = structuredClone(cache); throw Error('checkpoint storage failed'); },
  }), /checkpoint storage failed/);
  assert.equal(calls, 1);
  const resumed = await reviewLiveDealBatches(deals(4), { now, chunkSize: 2, cache: persisted,
    classify: async rows => { calls++; return success(rows); } });
  assert.equal(calls, 2);
  assert.equal(resumed.stats.cachedDeals, 2);
  assert.equal(resumed.stats.status, 'complete');
});

test('request and elapsed-time bounds defer untouched work without inventing failed requests', async () => {
  const result = await reviewLiveDealBatches(deals(10), { now, chunkSize: 2, maxBatches: 2, classify: async rows => success(rows) });
  assert.equal(result.stats.aiCalls, 2);
  assert.equal(result.stats.aiReviewedDeals, 4);
  assert.equal(result.stats.deferredDeals, 6);
  assert.equal(result.stats.failedDeals, 0);
  assert.equal(result.stats.requestLimitReached, true);
  let time = 0;
  const timed = await reviewLiveDealBatches(deals(4), { now, chunkSize: 2, maxRunMs: 100, clock: () => time,
    classify: async rows => { time = 101; return success(rows); } });
  assert.equal(timed.stats.aiCalls, 1);
  assert.equal(timed.stats.deferredDeals, 2);
  assert.equal(timed.stats.runtimeLimitReached, true);
});

test('same evidence gets at most three failed attempts per 72h and a changed offer is independently checked', async () => {
  let retryState, calls = 0;
  const classify = async () => { calls++; throw timeout(); };
  for (const offset of [0, 3600001, 7 * 3600000 + 2]) {
    const result = await reviewLiveDealBatches(deals(1), { now: new Date(+now + offset), retryState, classify });
    retryState = result.retryState;
  }
  assert.equal(calls, 3);
  const blocked = await reviewLiveDealBatches(deals(1), { now: new Date(+now + 8 * 3600000), retryState, classify });
  assert.equal(calls, 3);
  assert.equal(blocked.stats.retryDeferredDeals, 1);
  assert.equal(blocked.stats.attemptedDeals, 0);
  assert.equal(blocked.stats.freshnessMet, false);
  await reviewLiveDealBatches([{ ...deals(1)[0], title: 'Neues Angebot' }], { now, retryState, classify });
  assert.equal(calls, 4);
  assert.deepEqual(liveReviewRetryState(retryState, new Date(+now + 72 * 3600000)).retries, {});
});

test('admission-only deferral never spends retry attempts; malformed partial groups are never durable', async () => {
  const admitted = await reviewLiveDealBatches(deals(6), { now, chunkSize: 2,
    classify: async () => { throw new AiCreditDeferred('shared-spend-limit'); } });
  assert.equal(admitted.stats.aiCalls, 0);
  assert.equal(admitted.stats.attemptedDeals, 0);
  assert.equal(admitted.stats.deferredDeals, 6);
  assert.deepEqual(admitted.retryState.retries, {});
  const partial = await reviewLiveDealBatches(deals(2), { now,
    classify: async rows => success(rows.slice(0, 1)) });
  assert.equal(partial.stats.aiReviewedDeals, 1);
  assert.equal(partial.stats.failedDeals, 1);
  assert.equal(partial.stats.status, 'degraded');
  assert.deepEqual(partial.cache.entries, {});
  assert.equal(Object.keys(partial.retryState.retries).length, 2);
});

test('raw timeout has no second POST and no private error text in checkpoint state', async () => {
  let calls = 0;
  const result = await reviewLiveDealBatches(deals(8), { now, chunkSize: 2,
    classify: async () => { calls++; throw Object.assign(Error('PRIVATE endpoint or key'), { name: 'TimeoutError' }); } });
  assert.equal(calls, 1);
  assert.equal(result.stats.failedDeals, 2);
  assert.equal(result.stats.deferredDeals, 6);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});

test('a due failed first batch cannot starve untouched offers on the next ordinary run', async () => {
  const first = await reviewLiveDealBatches(deals(4), { now, chunkSize: 2,
    classify: async () => { throw timeout(); } });
  const requests = [];
  const next = await reviewLiveDealBatches(deals(4), { now: new Date(+now + 86400000), chunkSize: 2,
    retryState: first.retryState, maxBatches: 1,
    classify: async rows => { requests.push(rows.map(row => row.id)); return success(rows); } });
  assert.deepEqual(requests, [['deal-2', 'deal-3']]);
  assert.equal(next.stats.aiReviewedDeals, 2);
  assert.equal(next.stats.deferredDeals, 2);
  assert.equal(next.stats.freshnessMet, false);
});

test('fresh poll timestamps reuse source-bound reviews but changed source content and dates invalidate', async () => {
  const base = deals(1)[0];
  const original = { ...base, pubDate: '2026-12-01T10:00:00Z', validity: { checkedAt: '2026-12-03T10:00:00Z', status: 'ok' },
    metaGraphVerifiedAt: '2026-12-03T10:00:00Z', caption: 'Original untruncated source terms' };
  const first = await reviewLiveDealBatches([base], { now, originals: [original], classify: async rows => success(rows) });
  const refreshed = structuredClone(original);
  refreshed.validity.checkedAt = '2026-12-03T20:00:00Z';
  refreshed.metaGraphVerifiedAt = '2026-12-03T20:00:00Z';
  const reused = await reviewLiveDealBatches([base], { now, originals: [refreshed], cache: first.cache,
    classify: () => assert.fail('poll timestamps must not trigger another POST') });
  assert.equal(reused.stats.cachedDeals, 1);
  for (const change of [{ caption: 'Changed source terms' }, { validUntil: '2026-12-30' },
    { pubDate: '2026-11-20T10:00:00Z' }, { validity: { checkedAt: refreshed.validity.checkedAt, status: 'blocked' } }]) {
    const checked = await reviewLiveDealBatches([base], { now, originals: [{ ...refreshed, ...change }],
      cache: structuredClone(first.cache), classify: async rows => success(rows) });
    assert.equal(checked.stats.cachedDeals, 0);
    assert.equal(checked.stats.aiCalls, 1);
  }
});

test('workflow checkpoints only review files under the existing writer queue before independent later steps', () => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/validate-live-deals.yml', import.meta.url), 'utf8');
  const persistence = workflow.split('name: Persist completed LLM evidence before later maintenance')[1].split('\n      - name:')[0];
  assert.match(persistence, /scripts\/commit-generated\.mjs/);
  assert.match(persistence, /--live-review-checkpoint-only/);
  assert.match(persistence, /--files docs\/source-review-cache\.json docs\/live-deal-llm-checkpoint\.json docs\/live-deal-llm-review\.json/);
  assert.doesNotMatch(persistence, /--force|docs\/deals\.json|git push/);
  assert.match(workflow, /group: deal-state-writer/);
  assert.ok(workflow.indexOf('name: Preserve bounded LLM review checkpoint') < workflow.indexOf('name: Reapply persistent live edits'));
  assert.match(workflow, /DEAL_REVIEW_CHUNK_SIZE: '6'/);
  assert.match(workflow, /DEAL_REVIEW_MAX_BATCHES: '6'/);
});
