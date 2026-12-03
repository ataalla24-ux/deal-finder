import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { createCreditBudget, loadAiCreditPolicy, meteredUsageUsd } from '../scraper/ai-credit-budget.js';
import { requestLiveDealChunk, reviewLiveDealBatches } from './review-live-deals-llm.mjs';

const now = new Date('2026-12-03T19:00:00Z');
const endpoint = 'https://api.openai.com/v1/responses';
const model = 'gpt-6.2-sol';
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

test('real live request and budget wrapper complete after 110s using one generation and metadata polls', async () => {
  const rows = deals(6);
  const f = fixture((url, init, f) => {
    if (url === endpoint) {
      assert.equal(init.method, 'POST');
      const body = JSON.parse(init.body);
      assert.equal(body.background, true);
      assert.deepEqual(body.background_options, { completion_window: 'soonest' });
      assert.deepEqual(body.reasoning, { effort: 'max', mode: 'pro' });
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
  const checked = await reviewLiveDealBatches(rows, { now, model, maxBatches: 6, maxRunMs: 480000,
    clock: f.clock, classify: f.classify });
  assert.equal(checked.stats.status, 'complete');
  assert.equal(checked.stats.aiCalls, 1);
  assert.equal(checked.stats.aiReviewedDeals, 6);
  assert.deepEqual(checked.usage, { prompt_tokens: 200, completion_tokens: 100, total_tokens: 300 });
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
  assert.equal(f.calls.filter(call => call.method === 'GET').length, 15);
  assert.equal(f.state().reservations.length, 1);
  assert.equal(f.state().reservations[0].status, 'settled');
  assert.equal(f.state().reservations[0].usd, meteredUsageUsd(model, 200, 100));
});

test('later batch receives only remaining run time and cancellation preserves earlier completed checkpoint', async () => {
  const rows = deals(18); let posts = 0, persisted, budgets = [];
  const f = fixture((url, init, f) => {
    if (url === endpoint) {
      posts++;
      if (posts === 1) { f.advance(25); return result('resp_first', 'completed', rows.slice(0, 6)); }
      return result('resp_second', 'queued');
    }
    assert.equal(url, endpoint + '/resp_second/cancel');
    assert.equal(init.method, 'POST');
    assert.equal(init.body, undefined);
    f.advance(5000);
    return result('resp_second', 'cancelled');
  }, async (_ms, signal, f) => {
    try { await sleep(1000, undefined, { signal }); }
    finally { f.advance(15); }
  });
  const checked = await reviewLiveDealBatches(rows, { now, model, maxBatches: 6, maxRunMs: 5040, clock: f.clock,
    classify: (...args) => { budgets.push(args[4].remainingRunMs); return f.classify(...args); },
    checkpoint: async ({ cache }) => { persisted = structuredClone(cache); } });
  assert.deepEqual(budgets, [5040, 5015]);
  assert.equal(f.clock() - +now, 5040, 'cancellation stays inside the same provider-work budget');
  assert.equal(posts, 2);
  assert.equal(f.calls.filter(call => call.url.endsWith('/cancel')).length, 1);
  assert.equal(checked.stats.aiCalls, 2, 'cancellation is not another generation');
  assert.equal(checked.stats.aiReviewedDeals, 6);
  assert.equal(checked.stats.failedDeals, 6);
  assert.equal(checked.stats.deferredDeals, 6);
  assert.equal(checked.stats.status, 'degraded');
  assert.equal(Object.keys(persisted.entries).length, 6);
  assert.equal(Object.keys(checked.retryState.retries).length, 6);
  assert.equal(f.state().reservations[1].status, 'reserved', 'unknown cancelled usage stays conservatively reserved');
});

test('ambiguous generation POST and exhausted remaining time never start a second request', async () => {
  const f = fixture(() => { throw Error('private ambiguous network error'); });
  const checked = await reviewLiveDealBatches(deals(18), { now, model, maxBatches: 6, maxRunMs: 480000,
    clock: f.clock, classify: f.classify });
  assert.equal(f.calls.length, 1);
  assert.equal(checked.stats.failedDeals, 6);
  assert.equal(checked.stats.deferredDeals, 12);
  assert.equal(checked.stats.status, 'degraded');
  assert.doesNotMatch(JSON.stringify(checked), /private ambiguous/);
  await assert.rejects(requestLiveDealChunk(deals(1), now.toISOString(), [], model,
    { remainingRunMs: 0, background: true, fetchWithBudget: () => assert.fail('no exhausted generation') }), /runtime-exhausted/);
});

test('workflow explicitly opts into existing background transport with unchanged generation and wall-time caps', () => {
  const source = fs.readFileSync(new URL('../.github/workflows/validate-live-deals.yml', import.meta.url), 'utf8');
  assert.match(source, /DEAL_REVIEW_BACKGROUND: '1'/);
  assert.match(source, /DEAL_REVIEW_MAX_BATCHES: '6'/);
  assert.match(source, /DEAL_REVIEW_CHUNK_SIZE: '6'/);
  assert.match(source, /DEAL_REVIEW_MAX_RUN_MS: '480000'/);
  assert.match(source, /timeout-minutes: 12/);
});
