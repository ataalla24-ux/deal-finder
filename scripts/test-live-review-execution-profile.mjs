import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { createCreditBudget, loadAiCreditPolicy, prepareFreeCreditCall, LIVE_DEAL_REVIEW_EXECUTION_PROFILE,
  executionProfileSettings, OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS } from '../scraper/ai-credit-budget.js';
import { liveReviewRequest, requestLiveDealChunk, reviewLiveDealBatches } from './review-live-deals-llm.mjs';
import { canonicalReviewEvidence, reviewClockEvidence } from '../scraper/live-review-evidence.js';
import { reviewFingerprint, reviewClockContext } from '../scraper/source-review-cache.js';

const now = new Date('2026-12-04T00:00:00Z'), model = 'gpt-6.2-sol';
const chat = 'https://api.openai.com/v1/chat/completions', responses = 'https://api.openai.com/v1/responses';
const profile = { model, executionProfile: 'live-deal-review', reasoningEffort: 'medium', reasoningMode: 'standard' };
const legacyProfile = { model, executionProfile: 'default', reasoningEffort: 'max', reasoningMode: 'pro' };
const offer = id => ({ id, brand: `Merchant${id}`, title: `Belegtes Angebot${id}`, description: 'Exakte Konditionen',
  url: `https://example.test/${id}`, validUntil: '2027-01-31', targetEvidence: { status: 'ok', httpStatus: 200,
    dates: { validUntil: '2027-01-31' }, page: { title: `Belegtes Angebot${id}`, textSnippet: 'Exakte Konditionen' } } });
const rows = n => Array.from({ length: n }, (_, i) => offer(`offer${i}`));
const judgment = row => ({ dealID: row.id, duplicateDealID: '', decision: 'keep', reason: 'ok', confidence: .9,
  message: 'Quelle bestätigt die Konditionen.', suggestion: '', proposedPatch: {} });
const result = input => ({ reviews: input.map(judgment) });
const policyKey = reviewFingerprint({ kind: 'live-review-per-deal-v2', model, prompt: liveReviewRequest.toString(),
  minConfidence: .86, reasons: ['expired', 'not_a_deal', 'not_vienna', 'bad_source', 'duplicate', 'missing_link'] });
const key = (row, at = now) => { const evidence = canonicalReviewEvidence({ input: { ...row, duplicateCandidateIDs: [] }, original: row, peers: [] });
  return reviewFingerprint({ policyKey, evidence, clock: reviewClockContext(reviewClockEvidence(evidence), at, { liveFeedReview: true }) }); };
const cached = (row, execution) => { const entry = { reviewedAt: now.toISOString(), day: '2026-12-04', result: judgment(row), resultHash: reviewFingerprint(judgment(row)) };
  if (execution) entry.execution = execution; return entry; };
const run = (input, options) => reviewLiveDealBatches(input, { now, model, background: true, clock: () => 0, ...options });

function actualBudgetFixture() {
  let state = { version: 1, reservations: [], pausedUntil: 0 }, revision = 0;
  const calls = [];
  const store = { async read() { return { state: structuredClone(state), revision }; },
    async compareAndSwap(expected, next) { if (expected !== revision) return false; state = structuredClone(next); revision++; return true; } };
  const fetchWithBudget = createCreditBudget({ store, policy: loadAiCreditPolicy(), clock: () => +now,
    request: async (url, init) => {
      calls.push({ url, init }); assert.equal(url, responses); assert.equal(init.method, 'POST');
      const body = JSON.parse(init.body), input = JSON.parse(body.input[1].content).deals;
      return Response.json({ id: 'resp_liveprofile', model, status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(result(input)) }] }],
        usage: { input_tokens: 200, output_tokens: 100, total_tokens: 300 } });
    } });
  return { calls, state: () => structuredClone(state), fetchWithBudget,
    classify: (input, reference, peers, selectedModel, options) => requestLiveDealChunk(input, reference, peers, selectedModel, { ...options, fetchWithBudget }) };
}

test('live execution changes only reasoning parameters, leaving model, all instructions/schema/facts and caps exact', () => {
  const input = rows(2), peers = [{ id: 'peer', title: 'Distinct offer', description: 'Every peer condition retained' }];
  const init = { method: 'POST', ...liveReviewRequest(input, now.toISOString(), peers, model) };
  const old = prepareFreeCreditCall(chat, init, { background: true });
  const selected = prepareFreeCreditCall(chat, init, { background: true, executionProfile: LIVE_DEAL_REVIEW_EXECUTION_PROFILE });
  const oldBody = JSON.parse(old.init.body), body = JSON.parse(selected.init.body);
  assert.deepEqual(oldBody.reasoning, { effort: 'max', mode: 'pro' });
  assert.deepEqual(body.reasoning, { effort: 'medium', mode: 'standard' });
  oldBody.reasoning = body.reasoning; assert.deepEqual(body, oldBody);
  assert.deepEqual(JSON.parse(body.input[1].content).deals, input);
  assert.deepEqual(JSON.parse(body.input[1].content).duplicateCandidates, peers);
  assert.equal(body.max_output_tokens, 8192); assert.equal(body.service_tier, 'default');
  assert.equal(body.text.format.strict, true); assert.equal(body.store, false); assert.equal(body.background, true);
  assert.equal(policyKey, '4ae2642540a2c59ca8500ee904efde3f4dcea246f9fedb71eba77b94a7c8c00f');
});

test('actual live request, budget ledger, newly completed cache records and report provenance agree', async () => {
  const fixture = actualBudgetFixture(), input = rows(3), cache = { version: 1, entries: {} };
  const checked = await run(input, { cache, maxBatches: 6, classify: fixture.classify });
  assert.equal(checked.stats.status, 'complete'); assert.equal(checked.stats.aiCalls, 1); assert.equal(fixture.calls.length, 1);
  assert.deepEqual(JSON.parse(fixture.calls[0].init.body).reasoning, { effort: 'medium', mode: 'standard' });
  const reservation = fixture.state().reservations[0]; assert.equal(reservation.reasoningEffort, 'medium'); assert.equal(reservation.reasoningMode, 'standard'); assert.equal(reservation.executionProfile, 'live-deal-review');
  assert.equal(reservation.status, 'settled');
  assert.equal(Object.keys(cache.entries).length, input.length);
  for (const entry of Object.values(cache.entries)) { assert.deepEqual(entry.execution, profile); assert.equal(entry.resultHash, reviewFingerprint(entry.result)); }
  assert.equal(checked.stats.completedReviewExecutions.length, input.length);
  assert.ok(checked.stats.completedReviewExecutions.every(row => row.stored && JSON.stringify(row.execution) === JSON.stringify(profile)));
  const before = structuredClone(cache);
  const reused = await run(input, { cache, maxBatches: 6, classify: () => assert.fail('completed same-source judgments need no extra generation') });
  assert.equal(reused.stats.cachedDeals, input.length); assert.equal(reused.stats.aiCalls, 0);
  assert.ok(reused.stats.reusedReviews.every(row => JSON.stringify(row.execution) === JSON.stringify(profile)));
  assert.deepEqual(cache, before, 'reuse never rewrites completed cache/provenance');
});

test('existing same-policy judgments remain valid without guessing or rewriting their execution provenance', async () => {
  for (const execution of [undefined, legacyProfile]) {
    const row = offer('old'), entry = cached(row, execution), cache = { version: 1, entries: { [key(row)]: entry } }, before = structuredClone(cache);
    const checked = await run([row], { cache, classify: () => assert.fail('profile change must not force a paid rereview of valid evidence') });
    assert.equal(checked.stats.cachedDeals, 1); assert.equal(checked.stats.aiCalls, 0);
    assert.deepEqual(checked.stats.reusedReviews[0].execution, execution || { executionProfile: 'legacy-profile-not-recorded' });
    assert.deepEqual(cache, before);
  }
});

test('profile switch preserves exact 1h,6h,72h failure identities and cannot start early requests', async () => {
  for (const attempts of [1, 2, 3]) {
    const row = offer(`held${attempts}`), hold = { attempts, firstFailedAt: now.toISOString(), lastFailedAt: now.toISOString(),
      nextRetryAt: new Date(+now + [0, 1, 6, 72][attempts] * 3600000).toISOString() };
    const retryState = { version: 1, retries: { [key(row)]: hold } }, before = structuredClone(retryState);
    const checked = await run([row], { now: new Date(+now + 60000), retryState, maxBatches: 6,
      classify: () => assert.fail('execution profile is not new source evidence') });
    assert.equal(checked.stats.retryDeferredDeals, 1); assert.equal(checked.stats.aiCalls, 0); assert.deepEqual(checked.retryState.retries, before.retries);
  }
});

test('the same live profile is used for preflight input admission before a paid dispatch', async () => {
  const row = offer('bounded');
  const canPrepare = (length, executionProfile) => {
    const input = { ...row, description: 'x'.repeat(length), duplicateCandidateIDs: [] };
    try { prepareFreeCreditCall(chat, { method: 'POST', ...liveReviewRequest([input], now.toISOString(), [], model) }, { background: true, executionProfile }); return true; }
    catch (error) { assert.equal(error.budgetReason, 'input-limit'); return false; }
  };
  let low = 0, high = 80000;
  while (low < high) { const mid = Math.ceil((low + high) / 2); if (canPrepare(mid, 'default')) low = mid; else high = mid - 1; }
  assert.ok(canPrepare(low, 'default')); assert.equal(canPrepare(low, 'live-deal-review'), false, 'longer profile spelling must still fit the unchanged byte cap');
  let calls = 0;
  const checked = await run([{ ...row, description: 'x'.repeat(low) }], { maxBatches: 6, classify: () => { calls++; assert.fail('oversize live input must be deferred before dispatch'); } });
  assert.equal(checked.stats.aiCalls, 0); assert.equal(checked.stats.deferredDeals, 1); assert.equal(calls, 0);
});

test('new provenance cannot make partial or invalid model groups durable completed judgments', async () => {
  const input = rows(2), cache = { version: 1, entries: {} };
  const checked = await run(input, { cache, classify: async group => ({ parsed: result(group.slice(0, 1)), execution: profile }) });
  assert.equal(checked.stats.freshnessMet, false); assert.deepEqual(cache.entries, {});
  assert.deepEqual(checked.stats.completedReviewExecutions, []); assert.equal(Object.keys(checked.retryState.retries).length, 2);
});

test('new result metadata with no verified execution fields remains explicitly unrecorded', async () => {
  const input = rows(1), checked = await run(input, { classify: async group => ({ parsed: result(group) }) });
  assert.deepEqual(Object.values(checked.cache.entries)[0].execution, { executionProfile: 'profile-not-recorded' });
  assert.deepEqual(checked.stats.completedReviewExecutions[0].execution, { executionProfile: 'profile-not-recorded' });
});

test('workflow retains its six-call limit and fixed live timeout while exercising the execution regression', () => {
  const workflow = fs.readFileSync(new URL('../.github/workflows/validate-live-deals.yml', import.meta.url), 'utf8');
  assert.match(workflow, /DEAL_REVIEW_MAX_BATCHES: '6'/); assert.match(workflow, /DEAL_REVIEW_MAX_RUN_MS: '5460000'/);
  assert.match(workflow, /test-live-review-execution-profile\.mjs/);
  assert.equal(OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS, 900000);
  assert.deepEqual(executionProfileSettings('live-deal-review'), { executionProfile: 'live-deal-review', reasoningEffort: 'medium', reasoningMode: 'standard' });
});
