import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { AiCreditDeferred, OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS } from '../scraper/ai-credit-budget.js';
import { loadSourceReviewCache, saveSourceReviewCache } from '../scraper/source-review-cache.js';
import { liveReviewRetryState, reviewLiveDealBatches as runLiveDealBatches } from './review-live-deals-llm.mjs';

// Failure receipts now use the actual attempted/finished time. Keep this suite's
// clock explicit so one millisecond of test-machine scheduling cannot move holds.
const reviewLiveDealBatches = (rows, options) => runLiveDealBatches(rows, { clock: () => 0, ...options });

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
    checkpoint: async ({ cache }) => {
      if (!Object.keys(cache.entries).length) return;
      persisted = structuredClone(cache); throw Error('checkpoint storage failed');
    },
  }), /checkpoint storage failed/);
  assert.equal(calls, 1);
  const resumed = await reviewLiveDealBatches(deals(4), { now, chunkSize: 2, cache: persisted,
    classify: async rows => { calls++; return success(rows); } });
  assert.equal(calls, 2);
  assert.equal(resumed.stats.cachedDeals, 2);
  assert.equal(resumed.stats.status, 'complete');
});

test('initial and pre-POST checkpoint failures dispatch no generation', async () => {
  for (const phase of ['initial', 'in-flight']) {
    let calls = 0, snapshots = 0;
    await assert.rejects(reviewLiveDealBatches(deals(4), { now, chunkSize: 2,
      classify: async rows => { calls++; return success(rows); },
      checkpoint: async ({ retryState }) => {
        snapshots++;
        if (phase === 'initial' || retryState.inFlight) throw Error(`storage failure at ${phase}`);
      },
    }), /storage failure/);
    assert.equal(calls, 0);
    assert.equal(snapshots, phase === 'initial' ? 1 : 2);
  }
});

test('an uncertain request has a durable source-bound in-flight hold before dispatch and survives restart', async () => {
  let durable, calls = 0;
  await reviewLiveDealBatches(deals(4), { now, chunkSize: 2,
    checkpoint: async ({ retryState }) => { if (retryState.inFlight) durable = structuredClone(retryState); },
    classify: async () => {
      calls++;
      assert.equal(durable.inFlight.ordinal, 1);
      assert.equal(durable.inFlight.startedAt, now.toISOString());
      assert.equal(durable.inFlight.keys.length, 2);
      assert.equal(Object.keys(durable.retries).length, 2);
      throw timeout();
    },
  });
  assert.equal(calls, 1);
  const resumedRows = [];
  const resumed = await reviewLiveDealBatches(deals(4), { now: new Date(+now + 1000), chunkSize: 2,
    retryState: durable, classify: async rows => { resumedRows.push(...rows.map(row => row.id)); return success(rows); } });
  assert.equal(resumed.stats.retryDeferredDeals, 2);
  assert.deepEqual(resumedRows, ['deal-2', 'deal-3'], 'restart can progress untouched rows without replaying an uncertain POST');
  assert.deepEqual(resumed.retryState.retries, durable.retries);
});

test('request and elapsed-time bounds defer untouched work without inventing failed requests', async () => {
  const result = await reviewLiveDealBatches(deals(10), { now, chunkSize: 2, maxBatches: 2, classify: async rows => success(rows) });
  assert.equal(result.stats.aiCalls, 2);
  assert.equal(result.stats.aiReviewedDeals, 4);
  assert.equal(result.stats.deferredDeals, 6);
  assert.equal(result.stats.failedDeals, 0);
  assert.equal(result.stats.requestLimitReached, true);
  let time = 0;
  const timed = await reviewLiveDealBatches(deals(4), { now, chunkSize: 2, background: true, maxRunMs: OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS + 5000, clock: () => time,
    classify: async rows => { time = OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS + 5001; return success(rows); } });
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

test('workflow publishes only review files in a short writer job after independent bounded computation', () => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/validate-live-deals.yml', import.meta.url), 'utf8');
  const compute = workflow.split('  review-live-deals:')[1].split('  publish-live-review:')[0];
  const publisher = workflow.split('  publish-live-review:')[1];
  const persistence = publisher.split('name: Persist completed LLM evidence in the short writer job')[1].split('\n      - name:')[0];
  assert.match(persistence, /scripts\/commit-generated\.mjs/);
  assert.match(persistence, /--live-review-checkpoint-only/);
  assert.match(persistence, /--files docs\/source-review-cache\.json docs\/live-deal-llm-checkpoint\.json docs\/live-deal-llm-review\.json/);
  assert.doesNotMatch(persistence, /--force|docs\/deals\.json|git push/);
  assert.match(publisher, /group: deal-state-writer/);
  assert.doesNotMatch(compute, /group: deal-state-writer|commit-generated/);
  assert.match(compute, /name: Preserve bounded LLM review checkpoint/);
  assert.match(workflow, /DEAL_REVIEW_CHUNK_SIZE: '8'/);
  assert.match(workflow, /DEAL_REVIEW_MAX_BATCHES: '6'/);
  assert.match(workflow, /DEAL_REVIEW_MAX_RUN_MS: '5460000'/);
});

test('semantic clock ignores internal lifecycle age while preserving actual retry holds and success cleanup', async () => {
  const firstAt = new Date('2026-12-03T19:17:25.217Z');
  const row = { ...deals(1)[0], pipelineLifecycle: { publishedAt: '2026-12-02T19:26:48.000Z' } };
  const first = await reviewLiveDealBatches([row], { now: firstAt, classify: async () => { throw timeout(); } });
  const held = await reviewLiveDealBatches([row], { now: new Date('2026-12-03T19:30:00Z'), retryState: first.retryState,
    classify: () => assert.fail('same evidence cannot retry when an internal lifecycle age crosses 24h') });
  assert.equal(held.stats.retryDeferredDeals, 1);
  assert.equal(held.stats.freshnessMet, false);
  assert.deepEqual(held.cache.entries, {});
  assert.deepEqual(held.retryState, first.retryState);
  const dueAt = new Date(+firstAt + 3600001);
  const second = await reviewLiveDealBatches([row], { now: dueAt, retryState: first.retryState,
    classify: async () => { throw timeout(); } });
  assert.equal(Object.keys(second.retryState.retries).length, 1);
  assert.equal(Object.values(second.retryState.retries)[0].attempts, 2);
  assert.equal(Object.values(second.retryState.retries)[0].firstFailedAt, firstAt.toISOString());
  const third = await reviewLiveDealBatches([row], { now: new Date(+dueAt + 6 * 3600000 + 1), retryState: second.retryState,
    classify: async () => { throw timeout(); } });
  assert.equal(Object.values(third.retryState.retries)[0].attempts, 3);
  assert.equal(Object.values(third.retryState.retries)[0].nextRetryAt, new Date(+firstAt + 72 * 3600000).toISOString());
  const thirdHeld = await reviewLiveDealBatches([row], { now: new Date(+firstAt + 24 * 3600000), retryState: third.retryState,
    classify: () => assert.fail('midnight cannot reset the three-attempt hold') });
  assert.equal(thirdHeld.stats.retryDeferredDeals, 1);
  const completed = await reviewLiveDealBatches([row], { now: dueAt, retryState: first.retryState, classify: async rows => success(rows) });
  assert.deepEqual(completed.retryState.retries, {});
  assert.equal(completed.stats.status, 'complete');
  const changed = await reviewLiveDealBatches([{ ...row, validUntil: '2026-12-30' }], {
    now: new Date('2026-12-03T19:30:00Z'), retryState: first.retryState, classify: async rows => success(rows) });
  assert.equal(changed.stats.retryDeferredDeals, 0, 'material date changes still invalidate evidence');
  assert.equal(changed.stats.aiCalls, 1);
});

test('retry lookup is bounded to 256 receipts and never weakens decision-cache expiry invalidation', async () => {
  const row = { ...deals(1)[0], validUntil: '2026-12-03' };
  const first = await reviewLiveDealBatches([row], { now, classify: async () => { throw timeout(); } });
  const unrelated = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [i.toString(16).padStart(64, '0'),
    { attempts: 1, firstFailedAt: new Date(+now - i * 1000).toISOString(), nextRetryAt: new Date(+now + 3600000).toISOString() }]));
  const retryState = { version: 1, retries: { ...unrelated, ...first.retryState.retries } };
  const held = await reviewLiveDealBatches([row], { now: new Date(+now + 1000), retryState,
    classify: () => assert.fail('bounded lookup must retain the matching current receipt') });
  assert.equal(Object.keys(held.retryState.retries).length, 256);
  assert.equal(held.stats.retryDeferredDeals, 1);
  const reviewed = await reviewLiveDealBatches([row], { now, classify: async rows => success(rows) });
  const expired = await reviewLiveDealBatches([row], { now: new Date(+now + 86400000), cache: reviewed.cache,
    classify: async rows => success(rows) });
  assert.equal(expired.stats.cachedDeals, 0);
  assert.equal(expired.stats.aiCalls, 1, 'a date boundary still requires a fresh decision');
});

test('multiple legacy clocks preserve the strongest retry receipt and clean all matching keys only after a real result', async () => {
  const row = { ...deals(1)[0], title: 'Heute Aktion', validUntil: '2026-12-10' };
  const firstAt = new Date('2026-12-03T19:17:25.217Z'), secondAt = new Date('2026-12-04T09:30:00Z');
  const fail = async () => { throw timeout(); };
  const first = await reviewLiveDealBatches([row], { now: firstAt, classify: fail });
  const second = await reviewLiveDealBatches([row], { now: secondAt, classify: fail });
  const combined = { version: 1, retries: { ...first.retryState.retries, ...second.retryState.retries } };
  assert.equal(Object.keys(combined.retries).length, 2);
  const laterKey = Object.keys(second.retryState.retries)[0];
  combined.retries[laterKey].attempts = 3;
  combined.retries[laterKey].nextRetryAt = new Date(+secondAt + 72 * 3600000).toISOString();
  const checkedAt = new Date('2026-12-05T09:30:00Z');
  const held = await reviewLiveDealBatches([row], { now: checkedAt, retryState: combined,
    classify: () => assert.fail('an older weaker receipt must not override the newer three-attempt hold') });
  assert.equal(held.stats.retryDeferredDeals, 1);
  assert.equal(held.stats.nextRetryAt, combined.retries[laterKey].nextRetryAt);
  assert.deepEqual(held.retryState, combined);
  const current = await reviewLiveDealBatches([row], { now: checkedAt, classify: fail });
  const withCurrent = { version: 1, retries: { ...combined.retries, ...current.retryState.retries } };
  const currentHeld = await reviewLiveDealBatches([row], { now: checkedAt, retryState: withCurrent,
    classify: () => assert.fail('a current weaker key must not hide a stronger historical hold') });
  assert.equal(currentHeld.stats.nextRetryAt, combined.retries[laterKey].nextRetryAt);
  assert.deepEqual(currentHeld.retryState, withCurrent);
  const legacyThree = structuredClone(withCurrent);
  for (const saved of Object.values(legacyThree.retries)) {
    saved.attempts = 1;
    saved.nextRetryAt = new Date(Date.parse(saved.firstFailedAt) + 3600000).toISOString();
  }
  const aggregateHeld = await reviewLiveDealBatches([row], { now: checkedAt, retryState: legacyThree,
    classify: () => assert.fail('three distinct legacy failed calls must not permit a fourth generation') });
  assert.equal(aggregateHeld.stats.retryDeferredDeals, 1);
  assert.equal(aggregateHeld.stats.nextRetryAt, new Date(+firstAt + 72 * 3600000).toISOString());
  assert.deepEqual(aggregateHeld.retryState, legacyThree);
  const due = structuredClone(combined);
  due.retries[laterKey].attempts = 1;
  due.retries[laterKey].nextRetryAt = new Date(+secondAt + 6 * 3600000).toISOString();
  const failed = await reviewLiveDealBatches([row], { now: checkedAt, retryState: due, classify: fail });
  assert.equal(Object.keys(failed.retryState.retries).length, 1);
  const saved = Object.values(failed.retryState.retries)[0];
  assert.equal(saved.attempts, 3);
  assert.equal(saved.firstFailedAt, firstAt.toISOString());
  assert.equal(saved.nextRetryAt, new Date(+firstAt + 72 * 3600000).toISOString());
  const completed = await reviewLiveDealBatches([row], { now: checkedAt, retryState: due, classify: async rows => success(rows) });
  assert.deepEqual(completed.retryState.retries, {});
  assert.equal(completed.stats.status, 'complete');
});
