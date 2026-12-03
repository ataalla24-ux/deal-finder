import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createCreditBudget, loadAiCreditPolicy, meteredUsageUsd, OPENAI_BACKGROUND_TIMEOUT_MS,
  OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS } from '../scraper/ai-credit-budget.js';
import { requestLiveDealChunk, reviewLiveDealBatches } from './review-live-deals-llm.mjs';

const now = new Date('2026-12-03T19:00:00Z');
const endpoint = 'https://api.openai.com/v1/responses';
const model = 'gpt-6.2-sol';
const fullRequestMs = OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS + 5000;
const fullRunMs = 6 * OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS + 60000;
const receipt = { input_tokens: 200, output_tokens: 100, total_tokens: 300 };
const deals = n => Array.from({ length: n }, (_, i) => ({ id: `test-${i}`, title: `Offer ${i}`,
  brand: `Shop ${i}`, url: `https://example.test/${i}`, validUntil: '2026-12-31' }));
const reviews = rows => ({ reviews: rows.map(row => ({ dealID: row.id, duplicateDealID: '',
  decision: 'keep', reason: 'ok', confidence: 0.9, message: 'Source verified', suggestion: '', proposedPatch: {} })) });
const result = (id, status, rows) => Response.json({ id, model, status,
  ...(rows ? { usage: receipt, output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reviews(rows)) }] }] } : {}) });
function fixture(transport, pause) {
  let time = +now, state = { version: 1, reservations: [], pausedUntil: 0 }, revision = 0;
  const calls = [];
  const store = { async read() { return { state: structuredClone(state), revision }; },
    async compareAndSwap(expected, next) { if (expected !== revision) return false; state = structuredClone(next); revision++; return true; } };
  const f = { calls, advance: ms => { time += ms; }, clock: () => time, state: () => structuredClone(state) };
  f.fetchWithBudget = createCreditBudget({ store, policy: loadAiCreditPolicy(), clock: f.clock,
    sleep: pause ? (ms, signal) => pause(ms, signal, f) : async ms => { time += ms; },
    request: async (url, init) => { calls.push({ url, method: init.method, at: time }); return transport(url, init, f); } });
  f.classify = (rows, reference, peers, selectedModel, options) => requestLiveDealChunk(rows, reference, peers, selectedModel,
    { ...options, background: true, fetchWithBudget: f.fetchWithBudget });
  return f;
}

test('real live request and budget wrapper complete after 120s using one generation and metadata polls', async () => {
  const rows = deals(6);
  const f = fixture((url, init, f) => {
    if (url === endpoint) {
      assert.equal(init.method, 'POST');
      const body = JSON.parse(init.body);
      assert.equal(body.background, true);
      assert.deepEqual(body.background_options, { completion_window: 'soonest' });
      assert.deepEqual(body.reasoning, { effort: 'medium', mode: 'standard' });
      assert.equal(body.max_output_tokens, 8192);
      assert.equal(body.service_tier, 'default');
      assert.equal(body.store, false);
      assert.equal(body.text.format.strict, true);
      return result('resp_livefixture', 'queued');
    }
    assert.equal(url, endpoint + '/resp_livefixture');
    assert.equal(init.method, 'GET');
    assert.equal(init.body, undefined);
    return f.clock() - +now >= 120000 ? result('resp_livefixture', 'completed', rows) : result('resp_livefixture', 'in_progress');
  });
  const checked = await reviewLiveDealBatches(rows, { now, model, background: true, maxBatches: 6, maxRunMs: fullRunMs,
    clock: f.clock, classify: f.classify });
  assert.equal(checked.stats.status, 'complete');
  assert.equal(checked.stats.aiCalls, 1);
  assert.equal(checked.stats.aiReviewedDeals, 6);
  assert.deepEqual(checked.usage, { prompt_tokens: 200, completion_tokens: 100, total_tokens: 300 });
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
  assert.equal(f.calls.filter(call => call.method === 'GET').length, 8);
  assert.ok(f.calls.filter(call => call.method === 'GET').every((call, index) => call.at - +now === (index + 1) * 15000));
  assert.equal(f.state().reservations.length, 1);
  assert.equal(f.state().reservations[0].status, 'settled');
  assert.equal(f.state().reservations[0].usd, meteredUsageUsd(model, 200, 100));
});

test('live-only fifteen-minute wait cancels once, with the existing bounded poll and cancellation counts', async () => {
  let posts = 0;
  const f = fixture((url, init, f) => {
    if (url === endpoint) { posts++; return result('resp_timeout', 'queued'); }
    if (url.endsWith('/cancel')) {
      assert.equal(init.method, 'POST'); assert.equal(init.body, undefined);
      assert.equal(f.clock() - +now, OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS);
      f.advance(5000);
      return result('resp_timeout', 'cancelled');
    }
    assert.equal(url, endpoint + '/resp_timeout'); assert.equal(init.method, 'GET');
    return result('resp_timeout', 'in_progress');
  });
  await assert.rejects(requestLiveDealChunk(deals(6), now.toISOString(), [], model,
    { remainingRunMs: fullRunMs, background: true, fetchWithBudget: f.fetchWithBudget }), /background-timeout/);
  assert.equal(OPENAI_BACKGROUND_TIMEOUT_MS, 480000, 'other background consumers retain their existing wait');
  assert.equal(OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS, 900000);
  assert.equal(f.clock() - +now, fullRequestMs, 'only the existing cancellation allowance follows the fixed live wait');
  assert.equal(posts, 1);
  assert.equal(f.calls.filter(call => call.url.endsWith('/cancel')).length, 1);
  assert.equal(f.calls.filter(call => call.method === 'GET').length, 59);
  assert.equal(f.state().reservations.length, 1);
  assert.equal(f.state().reservations[0].status, 'reserved', 'unknown cancelled usage stays conservatively reserved');
});

test('510s then 840s generations finish with one POST each instead of cancelling at the old 480s wait', async () => {
  const rows = deals(12); let generation = -1, started = 0, activeRows;
  const f = fixture((url, init, f) => {
    if (url === endpoint) {
      generation++; started = f.clock(); activeRows = rows.slice(generation * 6, generation * 6 + 6);
      return result(`resp_slow${generation}`, 'queued');
    }
    assert.equal(init.method, 'GET', 'completed generations require no cancellation or retry POST');
    assert.equal(url, endpoint + `/resp_slow${generation}`);
    return f.clock() - started >= [510000, 840000][generation]
      ? result(`resp_slow${generation}`, 'completed', activeRows) : result(`resp_slow${generation}`, 'in_progress');
  });
  const checked = await reviewLiveDealBatches(rows, { now, model, background: true,
    maxBatches: 6, maxRunMs: fullRunMs, clock: f.clock, classify: f.classify });
  assert.equal(checked.stats.status, 'complete');
  assert.equal(checked.stats.aiCalls, 2); assert.equal(checked.stats.aiReviewedDeals, 12);
  assert.equal(checked.stats.failedDeals, 0); assert.equal(checked.stats.startBudgetDeferred, false);
  assert.equal(checked.stats.largestCompletedBatchMs, 840000);
  assert.equal(f.clock() - +now, 1350000, 'each independent generation receives the complete live wait');
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 2);
  for (const ordinal of [0, 1]) assert.ok(f.calls.filter(call => call.method === 'GET'
    && call.url.endsWith(`/resp_slow${ordinal}`)).length <= 60);
  assert.equal(f.state().reservations.filter(row => row.status === 'settled').length, 2);
  assert.deepEqual(checked.retryState.retries, {});
});

test('the full live wait plus cancellation allowance must fit before every new POST', async () => {
  for (const remainingRunMs of [0, fullRequestMs - 1]) await assert.rejects(
    requestLiveDealChunk(deals(1), now.toISOString(), [], model, { remainingRunMs, background: true,
      fetchWithBudget: () => assert.fail('short orchestration remainder must not dispatch') }), /runtime-exhausted/);
  const short = await reviewLiveDealBatches(deals(12), { now, background: true, maxRunMs: fullRequestMs - 1,
    classify: () => assert.fail('an insufficient initial budget must not dispatch') });
  assert.equal(short.stats.startBudgetDeferred, true); assert.equal(short.stats.attemptedDeals, 0);
  assert.equal(short.stats.deferredDeals, 12); assert.equal(short.stats.requiredBatchRunMs, fullRequestMs);
  assert.deepEqual(short.retryState.retries, {});
  let time = +now, calls = 0;
  const late = await reviewLiveDealBatches(deals(12), { now, background: true, maxRunMs: 1000000,
    clock: () => time, classify: async rows => { calls++; time += 195000; return { parsed: reviews(rows) }; } });
  assert.equal(calls, 1); assert.equal(late.stats.aiReviewedDeals, 6);
  assert.equal(late.stats.failedDeals, 0); assert.equal(late.stats.deferredDeals, 6);
  assert.equal(late.stats.startBudgetDeferred, true); assert.equal(late.stats.remainingRunMs, 805000);
  assert.equal(late.stats.requiredBatchRunMs, fullRequestMs);
  assert.deepEqual(late.retryState.retries, {}, 'admission-only deferral is not a failed model attempt');
});

test('six sequential generations and the orchestration wall bound remain enforced', async () => {
  let time = +now, calls = 0;
  const fast = await reviewLiveDealBatches(deals(42), { now, background: true, maxRunMs: fullRunMs,
    maxBatches: 6, clock: () => time, classify: async rows => { calls++; time += 885000; return { parsed: reviews(rows) }; } });
  assert.equal(calls, 6); assert.equal(fast.stats.aiReviewedDeals, 36);
  assert.equal(fast.stats.deferredDeals, 6); assert.equal(fast.stats.requestLimitReached, true);
  assert.equal(fast.stats.startBudgetDeferred, false); assert.ok(time - +now <= fullRunMs);
  time = +now;
  const wall = await reviewLiveDealBatches(deals(12), { now, background: true, maxRunMs: fullRequestMs,
    clock: () => time, classify: async rows => { time += fullRequestMs; return { parsed: reviews(rows) }; } });
  assert.equal(wall.stats.aiCalls, 1); assert.equal(wall.stats.runtimeLimitReached, true);
  assert.equal(wall.stats.deferredDeals, 6); assert.equal(wall.stats.failedDeals, 0);
});

test('ambiguous generation POST and exhausted remaining time never start a second request', async () => {
  const f = fixture(() => { throw Error('private ambiguous network error'); });
  const checked = await reviewLiveDealBatches(deals(18), { now, model, background: true, maxBatches: 6, maxRunMs: fullRunMs,
    clock: f.clock, classify: f.classify });
  assert.equal(f.calls.length, 1);
  assert.equal(checked.stats.failedDeals, 6);
  assert.equal(checked.stats.deferredDeals, 12);
  assert.equal(checked.stats.status, 'degraded');
  assert.doesNotMatch(JSON.stringify(checked), /private ambiguous/);
  await assert.rejects(requestLiveDealChunk(deals(1), now.toISOString(), [], model,
    { remainingRunMs: 0, background: true, fetchWithBudget: () => assert.fail('no exhausted generation') }), /runtime-exhausted/);
});

test('workflow gives six bounded live waits room outside the unchanged short writer job', () => {
  const source = fs.readFileSync(new URL('../.github/workflows/validate-live-deals.yml', import.meta.url), 'utf8');
  assert.match(source, /DEAL_REVIEW_BACKGROUND: '1'/);
  assert.match(source, /DEAL_REVIEW_MAX_BATCHES: '6'/);
  assert.match(source, /DEAL_REVIEW_CHUNK_SIZE: '8'/);
  assert.match(source, /DEAL_REVIEW_MAX_RUN_MS: '5460000'/);
  assert.match(source, /^  maintain-live-deals:/m);
  assert.match(source, /^  review-live-deals:/m);
  assert.match(source, /^  publish-live-review:/m);
  const compute = source.split('  review-live-deals:')[1].split('  publish-live-review:')[0];
  assert.match(compute, /timeout-minutes: 100/);
  assert.match(compute, /timeout-minutes: 95/);
  assert.doesNotMatch(compute, /group: deal-state-writer|commit-generated/);
  assert.match(source.split('  publish-live-review:')[1], /timeout-minutes: 10/);
  assert.equal(fullRunMs, 5460000);
  assert.equal(OPENAI_BACKGROUND_TIMEOUT_MS, 480000);
  assert.equal(OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS, 900000);
});
