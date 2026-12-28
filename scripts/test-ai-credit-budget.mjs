import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createCreditBudget, creditPeriodExposure, dailyCreditExposureUsd, isAstraEnrichmentActive, loadAiCreditPolicy, meteredUsageUsd, modelForTask, prepareBudgetedRequest, prepareFreeCreditCall, validateCreditPolicy, DEAL_IMAGE_GENERATION_MODEL, DEAL_IMAGE_GENERATION_URL, meteredImageUsageUsd } from '../scraper/ai-credit-budget.js';
import { OPENAI_BACKGROUND_TIMEOUT_MS, OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS,
  executionProfileSettings, LIVE_DEAL_REVIEW_EXECUTION_PROFILE, INSTAGRAM_EVALUATION_EXECUTION_PROFILE } from '../scraper/ai-credit-budget.js';
import { reconcileKnownOverrun } from './reconcile-openai-budget-20261120.mjs';
import { requestOpenAi } from '../scraper/instagram-media-evidence.js';
import { githubQuotaStore } from '../scraper/instagram-shared-quota.js';
import { classifyWithOpenAi } from '../scraper/instagram-ai-agent.js';

const now = Date.parse('2026-11-06T12:00:00Z');
const configured = loadAiCreditPolicy();
const legacyConfigured = { ...configured, mode: 'free-credit-only', periodLimitUsd: 100, requestLimitUsd: 1 };
const historicPolicy = { ...legacyConfigured, rollingDayLimitUsd: 2,
  astraEnrichment: { ...configured.astraEnrichment, rollingDayLimitUsd: 38 } };
const policy = { ...historicPolicy, periodId: 'fixture-grant', rolloverFrom: undefined, periodLimitUsd: 38,
  notBefore: '2026-11-05T23:20:00Z', expiresAt: '2026-11-20T08:10:11Z',
  astraEnrichment: { ...historicPolicy.astraEnrichment, notBefore: '2026-11-17T07:30:00Z' },
  providerGuard: { ...configured.providerGuard, monthlyLimitUsd: 40, verifiedAt: '2026-11-05T23:20:00Z' } };
const url = 'https://api.openai.com/v1/chat/completions';
const init = (model = 'gpt-6.2-sol', changes = {}) => ({ method: 'POST', headers: {}, body: JSON.stringify({ model,
  max_tokens: 600, temperature: 0, messages: [{ role: 'user', content: 'synthetic test' }], ...changes }) });
function memory(initial) {
  let state = initial || { version: 1, reservations: [], pausedUntil: 0 }, revision = 0;
  return { async read() { return { state: structuredClone(state), revision }; },
    async compareAndSwap(expected, next) { if (expected !== revision) return false; state = structuredClone(next); revision++; return true; },
    get state() { return structuredClone(state); } };
}
const successful = () => Response.json({ status: 'completed',
  output: [{ type: 'message', content: [{ type: 'output_text', text: '{"ok":true}' }] }],
  usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 } });

const responsesUrl = 'https://api.openai.com/v1/responses';
const backgroundId = 'resp_fixture123';
const receipt = { input_tokens: 20, output_tokens: 5, total_tokens: 25 };
const backgroundState = (status, extra = {}) => Response.json({
  id: backgroundId, model: 'gpt-6.2-sol', status, ...extra,
});
const backgroundResult = { usage: receipt,
  output: [{ type: 'message', content: [{ type: 'output_text', text: '{"deals":[]}' }] }] };

function backgroundFixture(transport, grant = policy) {
  let time = now;
  const calls = [];
  const store = memory();
  const request = async (target, options) => {
    calls.push({ target, options, time });
    assert.equal(options.redirect, 'error');
    assert.equal(options.signal.aborted, false);
    assert.equal(store.state.reservations.length, 1);
    assert.equal(store.state.reservations[0].status, 'reserved');
    return transport(target, options, time, calls.length);
  };
  const fetch = createCreditBudget({ store, policy: grant, clock: () => time,
    sleep: async delay => { time += delay; }, request });
  return { fetch, store, calls };
}

const liveWait = { background: true, backgroundWaitProfile: 'live-review' };
const liveExecution = { ...liveWait, executionProfile: LIVE_DEAL_REVIEW_EXECUTION_PROFILE };

test('named live execution is closed, background-only and Sol-only before reservation or dispatch', async () => {
  assert.deepEqual(executionProfileSettings(), { executionProfile: 'default', reasoningEffort: 'max', reasoningMode: 'pro' });
  assert.deepEqual(executionProfileSettings(LIVE_DEAL_REVIEW_EXECUTION_PROFILE), {
    executionProfile: 'live-deal-review', reasoningEffort: 'medium', reasoningMode: 'standard',
  });
  assert.throws(() => prepareBudgetedRequest(responsesUrl, init(), {
    background: false, backgroundInput: true, executionProfile: LIVE_DEAL_REVIEW_EXECUTION_PROFILE,
  }), /execution-profile-outside-scope/, 'adapter preflight cannot produce synchronous Responses with the live profile');
  for (const bad of [null, '', 'medium', 'live-review', {}, ['live-deal-review']]) {
    assert.throws(() => executionProfileSettings(bad), /execution-profile-invalid/);
    const f = backgroundFixture(() => assert.fail('invalid profile cannot reach provider'));
    await assert.rejects(f.fetch(url, init(), { ...liveWait, executionProfile: bad }), /execution-profile-invalid/);
    assert.equal(f.store.state.reservations.length, 0);
  }
  for (const [target, request, options] of [
    [url, init(), { executionProfile: LIVE_DEAL_REVIEW_EXECUTION_PROFILE }],
    [url, init('gpt-6.2-astra'), liveExecution],
    [DEAL_IMAGE_GENERATION_URL, init(), { executionProfile: LIVE_DEAL_REVIEW_EXECUTION_PROFILE }],
    [url, { ...init(), method: 'GET' }, liveExecution],
  ]) {
    const f = backgroundFixture(() => assert.fail('out-of-scope profile cannot reach provider'));
    await assert.rejects(f.fetch(target, request, options), /execution-profile-outside-scope|unsupported-background-operation/);
    assert.equal(f.store.state.reservations.length, 0);
  }
});

test('live execution preflight and actual Responses dispatch use identical medium/standard input and truthful ledger', async () => {
  const direct = { method: 'POST', headers: {}, body: JSON.stringify({ model: 'gpt-6.2-sol',
    input: [{ role: 'user', content: 'synthetic direct input' }], reasoning: { effort: 'max', mode: 'pro' } }) };
  for (const [target, request] of [[url, init()], [responsesUrl, direct]]) {
    const prepared = prepareFreeCreditCall(target, request, liveExecution);
    const f = backgroundFixture(() => backgroundState('completed', backgroundResult));
    const response = await f.fetch(target, request, liveExecution);
    assert.equal(response.status, 200);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].target, responsesUrl);
    assert.equal(f.calls[0].options.body, prepared.init.body);
    const body = JSON.parse(prepared.init.body);
    assert.deepEqual(body.reasoning, { effort: 'medium', mode: 'standard' });
    assert.equal(body.model, 'gpt-6.2-sol');
    assert.equal(body.max_output_tokens, 8192);
    assert.equal(body.service_tier, 'default');
    assert.equal(body.background, true);
    assert.deepEqual(body.background_options, { completion_window: 'soonest' });
    assert.equal(body.executionProfile, undefined);
    assert.equal(prepared.executionProfile, LIVE_DEAL_REVIEW_EXECUTION_PROFILE);
    assert.equal(prepared.reasoningEffort, 'medium');
    assert.equal(prepared.reasoningMode, 'standard');
    const row = f.store.state.reservations[0];
    assert.equal(row.executionProfile, prepared.executionProfile);
    assert.equal(row.reasoningEffort, prepared.reasoningEffort);
    assert.equal(row.reasoningMode, prepared.reasoningMode);
    assert.equal(row.model, prepared.model);
    assert.equal(row.estimatedUsd, prepared.reservedUsd);
    assert.equal(row.status, 'settled');
    assert.equal(row.usd, meteredUsageUsd('gpt-6.2-sol', 20, 5));
  }
});

test('live execution retains conservative Pro reservation headroom and the existing input/output bounds', () => {
  const previous = prepareFreeCreditCall(url, init(), { background: true });
  const prepared = prepareFreeCreditCall(url, init(), liveExecution);
  const bytes = Buffer.byteLength(prepared.init.body, 'utf8');
  assert.equal(prepared.reservedUsd, meteredUsageUsd('gpt-6.2-sol', bytes + 1024 + Math.min(bytes, 8192), 8192 + 2048));
  assert(prepared.reservedUsd >= previous.reservedUsd, 'no standard-mode reservation discount');
  for (const changes of [{ max_tokens: 8193 }, { service_tier: 'priority' },
    { messages: [{ role: 'user', content: 'x'.repeat(80000) }] }, { tools: [{ type: 'web_search' }] }]) {
    assert.throws(() => prepareFreeCreditCall(url, init('gpt-6.2-sol', changes), liveExecution),
      /output-limit|input-limit|unbounded-or-unpriced-request/);
  }
});

test('omitted and explicit default execution preserve max/pro for Sol and Astra', () => {
  for (const model of ['gpt-6.2-sol', 'gpt-6.2-astra']) {
    for (const background of [false, true]) {
      const original = prepareFreeCreditCall(url, init(model), { background });
      const explicit = prepareFreeCreditCall(url, init(model), { background, executionProfile: 'default' });
      assert.deepEqual(explicit, original);
      assert.deepEqual(JSON.parse(original.init.body).reasoning, { effort: 'max', mode: 'pro' });
      assert.equal(original.executionProfile, 'default');
      assert.equal(original.reasoningEffort, 'max');
      assert.equal(original.reasoningMode, 'pro');
    }
  }
});

test('live execution records actual profile even when an incomplete generation is settled and held', async () => {
  const f = backgroundFixture(() => backgroundState('incomplete', {
    usage: receipt, incomplete_details: { reason: 'max_output_tokens' }, output: [],
  }));
  await assert.rejects(f.fetch(url, init(), liveExecution), /background-incomplete-max-output-tokens/);
  const row = f.store.state.reservations[0];
  assert.equal(row.executionProfile, 'live-deal-review');
  assert.equal(row.reasoningEffort, 'medium');
  assert.equal(row.reasoningMode, 'standard');
  assert.equal(row.status, 'settled');
  assert.equal(row.usd, meteredUsageUsd('gpt-6.2-sol', 20, 5));
  await assert.rejects(f.fetch(url, init(), liveExecution), /runner-paused/);
  assert.equal(f.calls.length, 1);
});

test('live execution cannot bypass shared provider holds or the unchanged request cost cap', async () => {
  const store = memory({ version: 1, reservations: [], pausedUntil: now + 60000 });
  const fetch = createCreditBudget({ store, policy, clock: () => now,
    request: () => assert.fail('provider pause must precede dispatch') });
  await assert.rejects(fetch(url, init(), liveExecution), /storage-or-provider-pause/);
  assert.equal(store.state.reservations.length, 0);
  const expensive = backgroundFixture(() => assert.fail('request cap must precede dispatch'), { ...policy, requestLimitUsd: 0.01 });
  await assert.rejects(expensive.fetch(url, init(), liveExecution), /request-cost-limit/);
  assert.equal(expensive.store.state.reservations.length, 0);
});

test('a successfully resumed early timer logs only a bounded count and trusted execution metadata', async () => {
  let time = now, sleeps = 0;
  const logged = [], calls = [], originalInfo = console.info;
  const store = memory();
  console.info = value => logged.push(JSON.parse(value));
  try {
    const fetch = createCreditBudget({ store, policy, clock: () => time,
      sleep: async delay => { time += delay - (sleeps++ === 0 ? 1 : 0); },
      request: async (target, options) => {
        calls.push({ target, method: options.method, time });
        return target === responsesUrl ? backgroundState('queued') : backgroundState('completed', backgroundResult);
      } });
    const response = await fetch(url, init(), liveExecution);
    assert.equal(response.status, 200);
    assert.equal(sleeps, 2);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].method, 'GET');
    assert.equal(calls[1].time, now + 15_000);
    assert.deepEqual(logged, [{ code: 'background-poll-wait-resumed', model: 'gpt-6.2-sol',
      executionProfile: 'live-deal-review', earlyWakeCount: 1 }]);
    assert.doesNotMatch(JSON.stringify(logged), /resp_|PRIVATE|synthetic|deals/);
    assert.equal(store.state.reservations[0].status, 'settled');
  } finally { console.info = originalInfo; }
});

test('only the fixed live wait profile completes beyond eight minutes with the same generation and charge', async () => {
  const slow = (target, _options, time) => target.endsWith('/cancel')
    ? backgroundState('cancelled', { usage: receipt })
    : target === responsesUrl ? backgroundState('queued')
      : time - now >= 600_000 ? backgroundState('completed', backgroundResult) : backgroundState('in_progress');
  for (const backgroundWaitProfile of [undefined, 'default']) {
    const ordinary = backgroundFixture(slow);
    await assert.rejects(ordinary.fetch(url, init(), { background: true, backgroundWaitProfile }), /background-timeout/);
    assert.equal(ordinary.calls.at(-1).time - now, OPENAI_BACKGROUND_TIMEOUT_MS);
    assert.equal(ordinary.calls.filter(call => call.target === responsesUrl).length, 1);
    assert.equal(ordinary.calls.filter(call => call.options.method === 'GET').length, 59);
  }
  const extended = backgroundFixture(slow);
  const response = await extended.fetch(url, init(), liveWait);
  const result = await response.json();
  assert.equal(extended.calls.at(-1).time - now, 600_000);
  assert.equal(result.choices[0].message.content, '{"deals":[]}');
  assert.equal(extended.calls.filter(call => call.target === responsesUrl).length, 1);
  const polls = extended.calls.filter(call => call.options.method === 'GET');
  assert.equal(polls.length, 40);
  assert(polls.every((call, index) => call.time - (polls[index - 1]?.time || now) === 15_000));
  assert.equal(extended.calls.some(call => call.target.endsWith('/cancel')), false);
  assert.equal(extended.store.state.reservations.length, 1);
  assert.equal(extended.store.state.reservations[0].status, 'settled');
  assert.equal(extended.store.state.reservations[0].usd, meteredUsageUsd('gpt-6.2-sol', 20, 5));
  const body = JSON.parse(extended.calls[0].options.body);
  assert.deepEqual(body.reasoning, { effort: 'max', mode: 'pro' });
  assert.equal(body.max_output_tokens, 8192);
  assert.equal(body.service_tier, 'default');
  assert.equal(body.backgroundWaitProfile, undefined, 'waiting profile never enters provider input');
});

test('live wait stops at fifteen minutes with at most sixty polls and one bounded cancellation', async () => {
  for (const terminalReceipt of [true, false]) {
    const f = backgroundFixture(target => target.endsWith('/cancel')
      ? backgroundState('completed', { ...backgroundResult, usage: terminalReceipt ? receipt : undefined })
      : backgroundState('in_progress'));
    await assert.rejects(f.fetch(url, init(), liveWait), error => {
      assert.equal(error.budgetReason, 'background-timeout');
      assert.equal(error.haltBatch, true);
      return true;
    });
    assert.equal(f.calls.at(-1).time - now, OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS);
    assert.equal(f.calls.filter(call => call.target === responsesUrl).length, 1);
    assert.equal(f.calls.filter(call => call.options.method === 'GET').length, 59);
    assert.equal(f.calls.filter(call => call.target.endsWith('/cancel')).length, 1);
    assert.equal(f.store.state.reservations[0].status, terminalReceipt ? 'settled' : 'reserved');
    assert.equal(f.store.state.reservations[0].usd, terminalReceipt
      ? meteredUsageUsd('gpt-6.2-sol', 20, 5) : policy.requestLimitUsd);
    await assert.rejects(f.fetch(url, init(), liveWait), /runner-paused/);
    assert.equal(f.calls.length, 61, 'timeout never launches another generation');
  }
});

test('live wait retains the thirty-second HTTP and five-second cancellation signal limits', async () => {
  const original = AbortSignal.timeout, deadlines = [];
  AbortSignal.timeout = milliseconds => { deadlines.push(milliseconds); return original(milliseconds); };
  try {
    const f = backgroundFixture(target => target.endsWith('/cancel')
      ? backgroundState('cancelled', { usage: receipt }) : backgroundState('in_progress'));
    await assert.rejects(f.fetch(url, init(), liveWait), /background-timeout/);
    assert.equal(deadlines[0], 900_000, 'only the total local wait window is extended');
    assert.equal(deadlines.at(-1), 5000);
    assert.equal(deadlines.length, f.calls.length + 1);
    assert(deadlines.slice(1, -1).every(milliseconds => milliseconds > 0 && milliseconds <= 30_000));
    assert.equal(deadlines[1], 30_000);
    assert.equal(deadlines.at(-2), 15_000, 'last status request is clipped by the remaining total deadline');
  } finally { AbortSignal.timeout = original; }
});

test('late settled output exhaustion keeps its body blocked while a distinct live batch can proceed', async () => {
  let time = now, generations = 0;
  const store = memory(), calls = [];
  const request = createCreditBudget({ store, policy, clock: () => time,
    sleep: async delay => { time += delay; }, request: async (target, options) => {
      calls.push({ target, options, time });
      if (target === responsesUrl) {
        generations++;
        return generations === 1 ? backgroundState('queued')
          : backgroundState('completed', { ...backgroundResult, id: 'resp_nextbatch' });
      }
      return time - now < 600_000 ? backgroundState('in_progress') : backgroundState('incomplete', {
        ...backgroundResult, incomplete_details: { reason: 'max_output_tokens' } });
    } });
  const options = { ...liveWait, allowIncompleteBatchContinuation: true };
  await assert.rejects(request(url, init(), options), error => {
    assert.equal(error.budgetReason, 'background-incomplete-max-output-tokens');
    assert.equal(error.haltBatch, false);
    assert.equal(error.retryAfterMs, 3600000);
    return true;
  });
  assert.equal(time - now, 600_000);
  assert.equal(store.state.reservations[0].status, 'settled');
  await assert.rejects(request(url, init(), options), /background-output-limit-repeat/);
  assert.equal(store.state.reservations.length, 1);
  assert.equal((await request(url, init('gpt-6.2-sol', { messages: [{ role: 'user', content: 'next independent batch' }] }), options)).status, 200);
  assert.equal(generations, 2);
  assert.equal(store.state.reservations.length, 2);
  assert(store.state.reservations.every(row => row.status === 'settled'
    && row.usd === meteredUsageUsd('gpt-6.2-sol', 20, 5)));
});

test('unknown, numeric and non-background live wait profiles fail before storage or provider work', async () => {
  const f = createCreditBudget({ policy, clock: () => now,
    store: { read: () => assert.fail('invalid profile cannot reserve') },
    request: () => assert.fail('invalid profile cannot dispatch') });
  for (const options of [{ background: true, backgroundWaitProfile: 'other' },
    { background: true, backgroundWaitProfile: 900000 }, { background: true, backgroundWaitProfile: null },
    { background: true, backgroundWaitProfile: { timeoutMs: 900000 } }, { backgroundWaitProfile: 'live-review' }]) {
    await assert.rejects(f(url, init(), options), error => {
      assert.equal(error.phase, 'admission');
      assert.equal(error.budgetReason, 'background-wait-profile-invalid');
      return true;
    });
  }
});

test('extended polling preserves provider holds beyond the old deadline and never cancels inside a hold', async () => {
  const resumed = backgroundFixture((_target, _options, _time, count) => count === 1 ? backgroundState('queued')
    : count === 2 ? new Response('{}', { status: 429, headers: { 'Retry-After': '600' } })
      : backgroundState('completed', backgroundResult));
  assert.equal((await resumed.fetch(url, init(), liveWait)).status, 200);
  assert.deepEqual(resumed.calls.map(call => call.time - now), [0, 15_000, 615_000]);
  assert.equal(resumed.store.state.pausedUntil, now + 615_000);
  assert.equal(resumed.store.state.reservations[0].status, 'settled');
  const held = backgroundFixture((_target, _options, _time, count) => count === 1 ? backgroundState('queued')
    : new Response('{}', { status: 429, headers: { 'Retry-After': '3600' } }));
  await assert.rejects(held.fetch(url, init(), liveWait), /background-timeout/);
  assert.equal(held.calls.length, 2);
  assert.equal(held.store.state.pausedUntil, now + 3_615_000);
  assert.equal(held.store.state.reservations[0].status, 'reserved');
  const restarted = createCreditBudget({ store: held.store, policy,
    clock: () => now + OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS + 1,
    request: () => assert.fail('persisted hold survives the longer local deadline') });
  await assert.rejects(restarted(url, init(), liveWait), /storage-or-provider-pause/);
});

test('the full selected live window must fit both before and after reservation at the grant boundary', async () => {
  const expiresAt = new Date(now + OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS).toISOString();
  const bounded = { ...policy, astraEnrichment: undefined, expiresAt };
  const rejected = backgroundFixture(() => assert.fail('no generation at grant boundary'), bounded);
  await assert.rejects(rejected.fetch(url, init(), liveWait), /background-period-ending/);
  assert.equal(rejected.store.state.reservations.length, 0);
  const ordinary = backgroundFixture(() => backgroundState('completed', backgroundResult), bounded);
  assert.equal((await ordinary.fetch(url, init(), { background: true })).status, 200);
  let time = now;
  const saved = memory();
  const slowStore = { read: () => saved.read(), async compareAndSwap(revision, state) {
    const accepted = await saved.compareAndSwap(revision, state);
    if (accepted) time += 2000;
    return accepted;
  } };
  const late = createCreditBudget({ store: slowStore, policy: { ...bounded,
    expiresAt: new Date(now + OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS + 1000).toISOString() },
  clock: () => time, request: () => assert.fail('slow reservation cannot cross the full-window grant guard') });
  await assert.rejects(late(url, init(), liveWait), /background-period-ending/);
  assert.equal(saved.state.reservations.length, 1);
  assert.equal(saved.state.reservations[0].status, 'reserved');
});

test('extended wait keeps missing usage charged and never continues an ambiguous transport failure', async () => {
  for (const transportFailure of [false, true]) {
    const f = backgroundFixture((target, _options, time) => {
      if (target === responsesUrl) return backgroundState('queued');
      if (time - now < 600_000) return backgroundState('in_progress');
      if (transportFailure) throw Error('PRIVATE late transport');
      return backgroundState('completed', { ...backgroundResult, usage: undefined });
    });
    await assert.rejects(f.fetch(url, init(), { ...liveWait, allowIncompleteBatchContinuation: true }), error => {
      assert.equal(error.haltBatch, true);
      assert.doesNotMatch(error.message, /PRIVATE/);
      return true;
    });
    assert.equal(f.store.state.reservations[0].status, 'reserved');
    assert.equal(f.store.state.reservations[0].usd, policy.requestLimitUsd);
    await assert.rejects(f.fetch(url, init(), liveWait), /runner-paused/);
    assert.equal(f.calls.filter(call => call.target === responsesUrl).length, 1);
  }
});

test('one internally enabled Background reservation can complete beyond 110 seconds with bounded polls', async () => {
  const fixture = backgroundFixture((target, options, time) => {
    if (target === responsesUrl) {
      assert.equal(options.method, 'POST');
      const body = JSON.parse(options.body);
      assert.deepEqual(body.reasoning, { effort: 'max', mode: 'pro' });
      assert.equal(body.service_tier, 'default');
      assert.equal(body.max_output_tokens, 8192);
      assert.equal(body.store, false);
      assert.equal(body.background, true);
      assert.deepEqual(body.background_options, { completion_window: 'soonest' });
      return backgroundState('queued');
    }
    assert.equal(target, responsesUrl + '/' + backgroundId);
    assert.equal(options.method, 'GET');
    assert.equal(options.body, undefined);
    assert.equal(options.headers.get('authorization'), 'Bearer fixture');
    assert.equal(options.headers.get('openai-project'), 'fixture-project');
    assert.equal(options.headers.get('x-untrusted'), null);
    return time - now >= 120_000 ? backgroundState('completed', backgroundResult) : backgroundState('in_progress');
  });
  const response = await fixture.fetch(url, { ...init(),
    headers: { Authorization: 'Bearer fixture', 'OpenAI-Project': 'fixture-project', 'X-Untrusted': 'ignored' },
  }, { background: true });
  const result = await response.json();
  assert.equal(result.choices[0].finish_reason, 'stop');
  assert.equal(result.choices[0].message.content, '{"deals":[]}');
  assert.equal(result.usage.total_tokens, 25);
  assert(!JSON.stringify(result).includes(backgroundId));
  assert.equal(fixture.calls.filter(({ options }) => options.method === 'POST').length, 1);
  assert(fixture.calls.length > 2 && fixture.calls.length <= 61);
  assert(fixture.calls.slice(1).every(({ time }, index) => time - fixture.calls[index].time >= 5_000));
  const [row] = fixture.store.state.reservations;
  assert.equal(row.status, 'settled');
  assert.equal(row.usd, meteredUsageUsd('gpt-6.2-sol', 20, 5));
  assert(!JSON.stringify(fixture.store.state).includes(backgroundId));
});

test('Background submission preserves admission rules and cannot be enabled in request JSON', async () => {
  const fixture = backgroundFixture(() => assert.fail('invalid or out-of-period input must not be sent'));
  for (const changes of [{ background: true }, { background: false }, { stream: true }, { tools: [] },
    { tools: [{ type: 'web_search' }] }, { background_options: { completion_window: '8h' } }]) {
    await assert.rejects(fixture.fetch(url, init('gpt-6.2-sol', changes), { background: true }), /unbounded-or-unpriced-request/);
  }
  await assert.rejects(fixture.fetch(url, init('gpt-6.2-astra'), { background: true }), /model-outside-active-profile/);
  assert.equal(fixture.store.state.reservations.length, 0);
  const early = backgroundFixture(() => assert.fail('no dispatch near grant expiry'),
    { ...policy, astraEnrichment: undefined, expiresAt: new Date(now + OPENAI_BACKGROUND_TIMEOUT_MS - 1).toISOString() });
  await assert.rejects(early.fetch(url, init(), { background: true }), /background-period-ending/);
  assert.equal(early.store.state.reservations.length, 0);
  const expired = backgroundFixture(() => assert.fail('no dispatch after grant expiry'),
    { ...policy, expiresAt: new Date(now - 1).toISOString() });
  await assert.rejects(expired.fetch(url, init(), { background: true }), /unverified-expired-or-unsafe-credit-policy/);
  assert.equal(expired.store.state.reservations.length, 0);
  const store = memory({ version: 1, creditPeriod: policy.periodId, pausedUntil: 0,
    reservations: [{ id: 'historical', at: now - 30_000, usd: policy.periodLimitUsd - 0.99,
      status: 'settled', creditPeriod: policy.periodId }] });
  const funded = createCreditBudget({ store, policy, clock: () => now, request: () => assert.fail('no uncovered POST') });
  await assert.rejects(funded(url, init(), { background: true }), /shared-spend-limit/);
  assert.equal(store.state.reservations.length, 1);
});

test('Background rejects unknown status, unsafe or mismatched response IDs, and model changes without settling', async () => {
  for (const [initial, polled, expectedCalls] of [
    [{ id: 'resp_fixture/../../wrong' }, {}, 1],
    [{ status: 'future-status' }, {}, 1],
    [{ model: 'gpt-6.2-astra' }, {}, 1],
    [{}, { id: 'resp_other' }, 2],
    [{}, { model: 'gpt-6.2-sol-2026-11-05' }, 2],
    [{}, { status: 'future-status' }, 2],
  ]) {
    const fixture = backgroundFixture((target, _options) => target === responsesUrl
      ? backgroundState('queued', initial) : backgroundState('completed', { ...backgroundResult, ...polled }));
    await assert.rejects(fixture.fetch(url, init(), { background: true }), error => {
      assert.equal(error.budgetReason, 'background-response-invalid');
      assert.doesNotMatch(error.message, /resp_|future-status/);
      return true;
    });
    assert.equal(fixture.calls.length, expectedCalls);
    assert.equal(fixture.store.state.reservations[0].status, 'reserved');
    assert.equal(fixture.store.state.reservations[0].usd, policy.requestLimitUsd);
  }
});

test('Background terminal failure settles only complete receipts and never returns partial content', async () => {
  for (const [status, usage, settled] of [
    ['incomplete', receipt, true], ['failed', receipt, true], ['cancelled', receipt, true],
    ['cancelled', { input_tokens: 20, output_tokens: 0, total_tokens: 20 }, true],
    ['failed', null, false], ['failed', { ...receipt, total_tokens: 12 }, false],
  ]) {
    const fixture = backgroundFixture(target => target === responsesUrl ? backgroundState('queued')
      : backgroundState(status, { ...backgroundResult, usage, error: { message: 'PRIVATE PROVIDER DATA' } }));
    await assert.rejects(fixture.fetch(url, init(), { background: true }), error => {
      assert.equal(error.budgetReason, 'background-response-unavailable');
      assert.doesNotMatch(error.message, /PRIVATE|deals|resp_/);
      return true;
    });
    assert.equal(fixture.store.state.reservations[0].status, settled ? 'settled' : 'reserved');
    await assert.rejects(fixture.fetch(url, init(), { background: true }), /runner-paused/);
    assert.equal(fixture.calls.length, 2);
  }
});

test('Background terminal diagnostics distinguish output exhaustion using only whitelisted metadata', async () => {
  const logged = [], originalWarn = console.warn;
  console.warn = value => logged.push(value);
  try {
    for (const [status, details, expected] of [
      ['incomplete', { incomplete_details: { reason: 'max_output_tokens' } },
        { status: 'incomplete', incompleteReason: 'max_output_tokens', errorCode: null }],
      ['incomplete', { incomplete_details: { reason: 'content_filter' } },
        { status: 'incomplete', incompleteReason: 'content_filter', errorCode: null }],
      ['incomplete', { incomplete_details: { reason: 'PRIVATE NEW REASON' }, error: { code: 'PRIVATE CODE' } },
        { status: 'incomplete', incompleteReason: 'unclassified', errorCode: 'unclassified' }],
      ['failed', { error: { code: 'server_error', message: 'PRIVATE ERROR', param: 'PRIVATE PARAMETER' } },
        { status: 'failed', incompleteReason: null, errorCode: 'server_error' }],
      ['cancelled', { incomplete_details: { reason: 'PRIVATE NON-INCOMPLETE REASON' } },
        { status: 'cancelled', incompleteReason: null, errorCode: null, cancellationOrigin: 'provider-terminal' }],
    ]) {
      const fixture = backgroundFixture(target => target === responsesUrl ? backgroundState('queued')
        : backgroundState(status, { ...backgroundResult,
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'PRIVATE PARTIAL OUTPUT' }] }], ...details }));
      await assert.rejects(fixture.fetch(url, init(), { background: true }), error => {
        assert.equal(error.budgetReason, expected.incompleteReason === 'max_output_tokens'
          ? 'background-incomplete-max-output-tokens' : 'background-response-unavailable');
        assert.equal(error.phase, 'provider-response');
        assert.equal(error.haltBatch, true);
        assert.equal(error.retryAfterMs, 3600000);
        assert.deepEqual(error.backgroundDiagnostics, expected);
        assert.doesNotMatch(JSON.stringify(error) + error.message, /PRIVATE|resp_|deals/);
        return true;
      });
      assert.equal(fixture.store.state.reservations[0].status, 'settled');
      assert.equal(fixture.store.state.reservations[0].usd, meteredUsageUsd('gpt-6.2-sol', receipt.input_tokens, receipt.output_tokens));
      await assert.rejects(fixture.fetch(url, init(), { background: true }), /runner-paused/);
      assert.equal(fixture.calls.length, 2);
      assert.equal(fixture.calls.filter(({ options }) => options.method === 'POST').length, 1);
      assert.deepEqual(JSON.parse(logged.at(-1)).background, expected);
    }
    assert.doesNotMatch(logged.join('\n'), /PRIVATE|resp_|deals|message|param/);
  } finally { console.warn = originalWarn; }
});

const independentBatch = name => init('gpt-6.2-sol', { messages: [{ role: 'user', content: `Independent batch ${name}` }] });
const continuationOptions = { background: true, allowIncompleteBatchContinuation: true };
function continuationFixture({ terminal = {}, headers, firstRequestThrows = false,
  beforeTerminal, settlementFailure = false, afterSettlement } = {}) {
  const saved = memory();
  let time = now, generations = 0;
  const calls = [];
  const store = { read: () => saved.read(), async compareAndSwap(revision, state) {
    const settles = state.reservations.some(row => row.status === 'settled');
    if (settles && settlementFailure) return false;
    const accepted = await saved.compareAndSwap(revision, state);
    if (accepted && settles && afterSettlement) await afterSettlement(saved);
    return accepted;
  } };
  const fetch = createCreditBudget({ store, policy, clock: () => time,
    sleep: async delay => { time += delay; }, request: async (target, options) => {
      calls.push({ target, method: options.method });
      if (target === responsesUrl) {
        generations++;
        if (firstRequestThrows) throw Error('PRIVATE TRANSPORT');
        assert.equal(JSON.parse(options.body).max_output_tokens, 8192);
        assert.deepEqual(JSON.parse(options.body).reasoning, { effort: 'max', mode: 'pro' });
        return generations === 1 ? backgroundState('queued')
          : backgroundState('completed', { ...backgroundResult, id: 'resp_independentbatch' });
      }
      if (beforeTerminal) await beforeTerminal(saved);
      return Response.json({ id: backgroundId, model: 'gpt-6.2-sol', status: 'incomplete',
        ...backgroundResult, output: [{ type: 'message', content: [{ type: 'output_text', text: 'PRIVATE PARTIAL' }] }],
        incomplete_details: { reason: 'max_output_tokens' }, ...terminal }, { headers });
    } });
  return { fetch, saved, calls, generations: () => generations };
}

test('explicit continuation permits a different settled batch but blocks the failed prepared body before reservation', async () => {
  const f = continuationFixture();
  await assert.rejects(f.fetch(url, independentBatch('a'), continuationOptions), error => {
    assert.equal(error.budgetReason, 'background-incomplete-max-output-tokens');
    assert.equal(error.haltBatch, false);
    assert.equal(error.retryAfterMs, 3600000);
    assert.doesNotMatch(JSON.stringify(error), /PRIVATE|resp_/);
    return true;
  });
  assert.equal(f.saved.state.reservations[0].status, 'settled');
  assert.equal(f.saved.state.reservations[0].usd, meteredUsageUsd('gpt-6.2-sol', receipt.input_tokens, receipt.output_tokens));
  for (const options of [continuationOptions, { background: true }]) {
    await assert.rejects(f.fetch(url, independentBatch('a'), options), /background-output-limit-repeat/);
  }
  assert.equal(f.saved.state.reservations.length, 1);
  assert.equal(f.generations(), 1);
  const response = await f.fetch(url, independentBatch('b'), continuationOptions);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).choices[0].message.content, '{"deals":[]}');
  assert.equal(f.generations(), 2);
  assert.equal(f.saved.state.reservations.length, 2);
  assert(f.saved.state.reservations.every(row => row.status === 'settled'));
});

test('continuation opt-in cannot bypass missing usage, unknown failures, provider errors or terminal Retry-After', async () => {
  for (const changes of [
    { terminal: { usage: undefined } },
    { terminal: { usage: { ...receipt, total_tokens: 900 } } },
    { terminal: { usage: { input_tokens: Number.MAX_SAFE_INTEGER + 2, output_tokens: 2, total_tokens: Number.MAX_SAFE_INTEGER + 4 } } },
    { terminal: { incomplete_details: { reason: 'PRIVATE UNKNOWN' } } },
    { terminal: { incomplete_details: { reason: 'content_filter' } } },
    { terminal: { status: 'failed', error: { code: 'server_error' } } },
    { terminal: { status: 'cancelled' } },
    { terminal: { status: 'in_progress' } },
    { terminal: { status: 'completed', output: [{ type: 'message', status: 'incomplete', content: [] }] } },
    { terminal: { error: { message: 'PRIVATE PROVIDER ERROR' } } },
    { terminal: { error: { code: 'insufficient_quota' } } },
    { terminal: { error: { code: 'invalid_api_key' } } },
    { terminal: { id: 'resp_wrongidentity' } },
    { terminal: { model: 'gpt-6.2-astra' } },
    { headers: { 'Retry-After': '60' } },
    { firstRequestThrows: true },
    { settlementFailure: true },
    { beforeTerminal: async saved => {
      const { state, revision } = await saved.read();
      await saved.compareAndSwap(revision, { ...state, reservations: [] });
    } },
  ]) {
    const f = continuationFixture(changes);
    await assert.rejects(f.fetch(url, independentBatch('a'), continuationOptions), error => {
      assert.equal(error.haltBatch, true);
      assert.doesNotMatch(JSON.stringify(error) + error.message, /PRIVATE|resp_/);
      return true;
    });
    await assert.rejects(f.fetch(url, independentBatch('b'), continuationOptions), /runner-paused/);
    assert.equal(f.generations(), 1);
  }
});

test('settled output-limit continuation retains active shared/model holds and local cost overrun', async () => {
  for (const change of [
    { pausedUntil: now + 3600000 },
    { modelPausedUntil: { 'gpt-6.2-sol': now + 3600000 } },
  ]) {
    const f = continuationFixture({ beforeTerminal: async saved => {
      const { state, revision } = await saved.read();
      await saved.compareAndSwap(revision, { ...state, ...change });
    } });
    await assert.rejects(f.fetch(url, independentBatch('a'), continuationOptions), error => error.haltBatch === true);
    await assert.rejects(f.fetch(url, independentBatch('b'), continuationOptions), /runner-paused/);
    for (const [key, value] of Object.entries(change)) assert.deepEqual(f.saved.state[key], value);
    assert.equal(f.saved.state.reservations[0].status, 'settled');
    assert.equal(f.generations(), 1);
  }
  const f = continuationFixture({ terminal: { usage: { input_tokens: 20, output_tokens: 200000, total_tokens: 200020 } } });
  await assert.rejects(f.fetch(url, independentBatch('a'), continuationOptions), error => error.haltBatch === true);
  assert.equal(f.saved.state.reservations[0].status, 'settled');
  assert(f.saved.state.costOverrun.actualUsd > policy.requestLimitUsd);
  assert.equal(f.saved.state.pausedUntil, Date.parse(policy.expiresAt));
  await assert.rejects(f.fetch(url, independentBatch('b'), continuationOptions), /runner-paused/);
  assert.equal(f.generations(), 1);
});

test('a concurrent pause after settlement still prevents admission of the next independent generation', async () => {
  const pause = now + 3600000;
  const f = continuationFixture({ afterSettlement: async saved => {
    const { state, revision } = await saved.read();
    await saved.compareAndSwap(revision, { ...state, pausedUntil: pause });
  } });
  await assert.rejects(f.fetch(url, independentBatch('a'), continuationOptions), error => error.haltBatch === false);
  await assert.rejects(f.fetch(url, independentBatch('b'), continuationOptions), /storage-or-provider-pause/);
  assert.equal(f.saved.state.pausedUntil, pause);
  assert.equal(f.saved.state.reservations.length, 1);
  assert.equal(f.generations(), 1);
});

test('Background completed output needs a positive, safe and consistent metering receipt', async () => {
  for (const usage of [undefined, { input_tokens: 10, output_tokens: 10, total_tokens: 200 },
    { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    { input_tokens: 20, output_tokens: 0, total_tokens: 20 },
    { input_tokens: Number.MAX_SAFE_INTEGER + 2, output_tokens: 2, total_tokens: Number.MAX_SAFE_INTEGER + 4 }]) {
    const fixture = backgroundFixture(target => target === responsesUrl
      ? backgroundState('queued') : backgroundState('completed', { ...backgroundResult, usage }));
    await assert.rejects(fixture.fetch(url, init(), { background: true }), error => {
      assert.equal(error.budgetReason, 'background-response-invalid');
      assert.doesNotMatch(error.message, /resp_|deals/);
      return true;
    });
    const [row] = fixture.store.state.reservations;
    // A positive input-only receipt can be charged on terminal failure, but a
    // completed text result with zero output tokens cannot substantiate usage.
    assert.equal(row.status, 'reserved');
    assert.equal(row.usd, policy.requestLimitUsd);
    await assert.rejects(fixture.fetch(url, init(), { background: true }), /runner-paused/);
    assert.equal(fixture.calls.length, 2);
  }
});

test('Background partial assistant items keep the completed job from publishing but settle real usage', async () => {
  for (const status of ['incomplete', 'in_progress', 'failed']) {
    const fixture = backgroundFixture(target => target === responsesUrl ? backgroundState('queued')
      : backgroundState('completed', { usage: receipt, output: [
        { type: 'message', role: 'assistant', status, content: [{ type: 'output_text', text: 'PRIVATE PARTIAL TEXT' }] },
        { type: 'message', role: 'assistant', status: 'completed', content: backgroundResult.output[0].content },
      ] }));
    await assert.rejects(fixture.fetch(url, init(), { background: true }), error => {
      assert.equal(error.budgetReason, 'background-response-invalid');
      assert.doesNotMatch(error.message, /resp_|PRIVATE PARTIAL TEXT/);
      return true;
    });
    const [row] = fixture.store.state.reservations;
    assert.equal(row.status, 'settled');
    assert.equal(row.usd, meteredUsageUsd('gpt-6.2-sol', 20, 5));
    await assert.rejects(fixture.fetch(url, init(), { background: true }), /runner-paused/);
    assert.equal(fixture.calls.length, 2);
  }
});

test('Background poll respects Retry-After and later completion uses the original response', async () => {
  const fixture = backgroundFixture((_target, _options, _time, count) => {
    if (count === 1) return backgroundState('queued');
    if (count === 2) return new Response('{}', { status: 429, headers: { 'Retry-After': '35' } });
    return backgroundState('completed', backgroundResult);
  });
  await fixture.fetch(url, init(), { background: true });
  assert.equal(fixture.calls[2].time - fixture.calls[1].time, 35_000);
  assert.equal(fixture.calls[1].target, fixture.calls[2].target);
  assert.equal(fixture.store.state.reservations.length, 1);
});

test('Background deadline cancels a known response once, retaining usage and never publishing a raced completion', async () => {
  const fixture = backgroundFixture((target, options) => {
    if (target.endsWith('/cancel')) {
      assert.equal(target, responsesUrl + '/' + backgroundId + '/cancel');
      assert.equal(options.method, 'POST');
      assert.equal(options.body, undefined);
      return backgroundState('completed', backgroundResult);
    }
    return backgroundState('queued');
  });
  await assert.rejects(fixture.fetch(url, init(), { background: true }), /background-timeout/);
  const cancellation = fixture.calls.at(-1);
  assert.equal(cancellation.time - now, OPENAI_BACKGROUND_TIMEOUT_MS);
  assert(cancellation.target.endsWith('/cancel'));
  const polls = fixture.calls.filter(({ options }) => options.method === 'GET');
  assert(polls.length <= 60);
  assert(fixture.calls.slice(1, -1).every(({ options }) => options.method === 'GET'));
  assert.equal(fixture.store.state.reservations[0].status, 'settled');
});

test('Background neither cancels via an explicit provider wait nor resubmits failed POSTs', async () => {
  const held = backgroundFixture((target, _options, _time, count) => {
    if (count === 1) return backgroundState('in_progress');
    assert.equal(target, responsesUrl + '/' + backgroundId);
    return new Response('{}', { status: 429, headers: { 'retry-after': '3600' } });
  });
  await assert.rejects(held.fetch(url, init(), { background: true }), /background-timeout/);
  assert.equal(held.calls.length, 2);
  assert.equal(held.store.state.reservations[0].status, 'reserved');
  assert.equal(held.store.state.pausedUntil, held.calls[1].time + 3_600_000);
  const restarted = createCreditBudget({ store: held.store, policy,
    clock: () => now + OPENAI_BACKGROUND_TIMEOUT_MS + 1,
    request: () => assert.fail('a new worker must not submit inside the persisted provider hold') });
  await assert.rejects(restarted(url, init(), { background: true }), /storage-or-provider-pause/);
  assert.equal(held.store.state.reservations.length, 1);

  const rejected = backgroundFixture(() => Response.json({ error: { message: 'PRIVATE PROVIDER DATA' } }, { status: 503 }));
  const response = await rejected.fetch(url, init(), { background: true });
  assert.equal(response.status, 503);
  assert(!JSON.stringify(await response.json()).includes('PRIVATE'));
  assert.equal(rejected.calls.length, 1);
  assert.equal(rejected.store.state.reservations.length, 1);
});

test('Background poll persists its provider deadline without shortening a concurrent hold', async () => {
  const existingHold = now + 7_200_000;
  const fixture = backgroundFixture(async (_target, _options, _time, count) => {
    if (count === 1) return backgroundState('queued');
    const { state, revision } = await fixture.store.read();
    await fixture.store.compareAndSwap(revision, { ...state, pausedUntil: existingHold });
    return new Response('{}', { status: 429, headers: { 'retry-after': '3600' } });
  });
  await assert.rejects(fixture.fetch(url, init(), { background: true }), /background-timeout/);
  assert.equal(fixture.store.state.pausedUntil, existingHold);
  assert.equal(fixture.calls.length, 2);
});

test('Instagram full-description classification uses small bounded batches and stops after a partial failure', async () => {
  const candidates = Array.from({ length: 14 }, (_, index) => ({ url: `https://www.instagram.com/p/Synthetic${index}/`,
    title: 'B2B software example', description: 'Stempelsoftware fuer Gastronomen, keine einloesbare Aktion.',
    pubDate: new Date().toISOString(), pubDateSource: 'instagram-graph-timestamp' }));
  const seen = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body), rows = JSON.parse(body.messages[1].content).candidates;
    assert.equal(body.max_tokens, 4096);
    assert.ok(rows.length <= 4);
    assert.deepEqual(rows.map(row => row.index), rows.map((_, i) => i));
    seen.push(rows.map(row => row.url));
    const deals=rows.map(({index})=>({index,accept:false,confidence:.98,type:'rabatt',brand:'',title:'',
      description:'',category:'',expires:'',reason:'B2B advertising'}));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({deals}) } }],
      usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } });
  };
  const options = { enabled: true, apiKey: 'fixture-not-a-secret', fetchImpl };
  const result = await classifyWithOpenAi(candidates, options);
  assert.equal(result.health.status, 'ok');
  assert.equal(result.usage.totalTokens, 100);
  assert.deepEqual(seen.flat(), candidates.map(row => row.url));
  let calls = 0;
  const partial = await classifyWithOpenAi(candidates, { ...options, fetchImpl: async (...args) => {
    if (++calls === 2) throw Object.assign(Error('fixture pause'), { code: 'free_credit_budget_deferred', budgetReason: 'shared-spend-limit' });
    return fetchImpl(...args);
  } });
  assert.equal(calls, 2);
  assert.equal(partial.usage.totalTokens, 25);
  assert.equal(partial.health.completedCandidates, 4);
  assert.equal(partial.health.deferredCandidates, 10);
  assert.equal(partial.health.budgetReason, 'shared-spend-limit');
});

test('role routing is explicit, supported and priced, never an unpriced automatic fallback', () => {
  for (const role of ['extract', 'vision', 'editor', 'review']) {
    assert.equal(modelForTask(role), 'gpt-6.2-sol');
    assert.throws(() => modelForTask(role, 'unpriced-or-future-model'));
  }
});

test('retired model cannot make a provider request or reserve credits through a stale override', async () => {
  let calls = 0;
  const store = memory();
  const request = createCreditBudget({ store, policy, clock: () => now,
    request: async () => { calls++; return successful(); } });
  for (const model of ['gpt-4.1-mini', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'constructor']) {
    assert.throws(() => modelForTask('review', model));
    assert.throws(() => prepareBudgetedRequest(url, init(model)));
    await assert.rejects(request(url, init(model)));
  }
  assert.equal(calls, 0);
  assert.equal(store.state.reservations.length, 0);
});

test('free-only policy rejects expiry, paid fallback, unsafe provider state and calendar reset', () => {
  assert.equal(validateCreditPolicy(policy, now), policy);
  for (const change of [
    { paidFallback: true }, { automaticRenewalAssumed: true }, { expiresAt: '2026-11-05T00:00:00Z' },
    { notBefore: '2026-11-07T00:00:00Z' }, { expiresAt: '2026-12-20T00:00:00Z' },
    { providerGuard: { ...policy.providerGuard, enforced: false } },
    { providerGuard: { ...policy.providerGuard, autoReload: true } },
    { providerGuard: { ...policy.providerGuard, paidBalanceAvailable: true } },
    { rollingDayLimitUsd: 0 }, { periodLimitUsd: 40.01 },
  ]) assert.throws(() => validateCreditPolicy({ ...policy, ...change }, now), JSON.stringify(change));
  assert.throws(() => validateCreditPolicy(policy, Date.parse(policy.expiresAt)));
});

test('a verified grant can cross a calendar month without assuming another renewal', () => {
  const inside = Date.parse(legacyConfigured.notBefore) + 60000;
  assert.equal(validateCreditPolicy(legacyConfigured, inside), legacyConfigured);
  const atProviderLimit = { ...legacyConfigured, periodLimitUsd: legacyConfigured.providerGuard.monthlyLimitUsd };
  assert.equal(validateCreditPolicy(atProviderLimit, inside), atProviderLimit);
  assert.throws(() => validateCreditPolicy({ ...atProviderLimit, periodLimitUsd: atProviderLimit.periodLimitUsd + 0.01 }, inside));
  const cycleEnd = Date.parse(legacyConfigured.expiresAt);
  assert.equal(validateCreditPolicy(legacyConfigured, cycleEnd - 120001), legacyConfigured);
  assert.throws(() => validateCreditPolicy(legacyConfigured, cycleEnd - 120000));
});

test('grant rollover preserves every prior reservation and still charges unknown usage', async () => {
  const start = Date.parse(configured.notBefore);
  const earlier = { at: start - 4 * 86400000, expiresAt: start - 3600000, model: 'gpt-6-luna', count: 1 };
  const previous = [{ ...earlier, id: 'known', status: 'settled', usd: 37 },
    { ...earlier, id: 'unclear', status: 'reserved', usd: 2 }];
  const oldLedger = { version: 1, creditPeriod: configured.rolloverFrom, pausedUntil: 0, reservations: previous };
  const store = memory(oldLedger);
  const clock = () => start + 60000;
  const request = createCreditBudget({ store, policy: configured, clock, request: async () => {
    assert.equal(store.state.creditPeriod, configured.periodId);
    assert.deepEqual(store.state.reservations.slice(0, 2),
      previous.map(row => ({ ...row, creditPeriod: configured.rolloverFrom })));
    assert.equal(store.state.reservations[2].status, 'reserved');
    assert.equal(store.state.reservations[2].creditPeriod, configured.periodId);
    return successful();
  } });
  assert.equal((await request(url, init())).status, 200);
  assert.equal(store.state.reservations[2].status, 'settled');
  assert.deepEqual(creditPeriodExposure(store.state.reservations, configured.periodId).map(row => row.status),
    ['reserved', 'settled']);
  for (const ledger of [
    { ...oldLedger, creditPeriod: 'unverified-predecessor' },
    { ...oldLedger, reservations: [{ ...previous[0], expiresAt: start + 1000 }] },
  ]) {
    const reject = createCreditBudget({ store: memory(ledger), policy: configured, clock,
      request: () => assert.fail('unverified rollover must not call OpenAI') });
    await assert.rejects(reject(url, init()), /new-grant-requires-explicit-reset/);
  }
});

test('only Standard processing and bounded GPT-6.2 requests are admitted', () => {
  for (const model of ['gpt-6.2-sol', 'gpt-6.2-astra']) {
    const body = JSON.parse(prepareBudgetedRequest(url, init(model)).init.body);
    assert.equal(body.max_completion_tokens, 8192);
    assert.equal(body.reasoning_effort, 'max');
    assert.equal(body.temperature, undefined);
    assert.equal(body.max_tokens, undefined);
    assert.equal(body.service_tier, 'default');
    assert.equal(body.store, false);
    for (const changes of [{ max_tokens: 100000 }, { tools: [{}] }, { service_tier: 'priority' },
      { messages: [{ content: 'x'.repeat(80001) }] }, { previous_response_id: 'unbounded-history' }, { stream: true }]) {
      assert.throws(() => prepareBudgetedRequest(url, init(model, changes)));
    }
  }
  assert.throws(() => prepareBudgetedRequest('https://example.com', init()));
});

test('GPT-6.2 image requests reserve reasoning and high detail at bounded cache rates', () => {
  const source = 'data:image/jpeg;base64,AA==';
  for (const model of ['gpt-6.2-sol', 'gpt-6.2-astra']) {
    const request = prepareBudgetedRequest('https://api.openai.com/v1/responses', init(model, {
      input: [{ role: 'user', content: [{ type: 'input_image', image_url: source, detail: 'original' }] }],
      reasoning: { effort: 'low' },
      prompt_cache_options: { ttl: '12h', prewarm: true },
    }));
    const body = JSON.parse(request.init.body);
    assert.deepEqual(body.reasoning, { effort: 'max', mode: 'pro' });
    assert.deepEqual(body.prompt_cache_options, { ttl: '30m' });
    assert.equal(body.input[0].content[0].detail, 'high');
    assert.equal(body.max_output_tokens, 8192);
    assert.ok(request.reservedUsd >= (model === 'gpt-6.2-astra' ? 0.57 : 0.14) && request.reservedUsd < policy.requestLimitUsd);
  }
});

test('Astra uplift is confined to the approved enrichment window and shares the overall cap', async () => {
  const campaign = Date.parse(policy.astraEnrichment.notBefore) + 60000;
  const deadline = Date.parse(policy.expiresAt) - 120000;
  const store = memory({ version: 1, creditPeriod: policy.periodId, pausedUntil: 0, reservations: [
    { at: campaign - 1, usd: 3, model: 'gpt-6-astra', profile: 'astra-deal-enrichment', status: 'settled' },
  ] });
  const finished = async () => successful();
  const ordinary = createCreditBudget({ store, policy, clock: () => campaign, request: finished });
  const active = createCreditBudget({ store, policy, clock: () => campaign, request: finished, allowAstraEnrichment: true });
  assert.equal(isAstraEnrichmentActive({ enabled: true, now: campaign, policy }), true);
  assert.equal(isAstraEnrichmentActive({ enabled: true, now: deadline, policy }), false);
  await assert.rejects(ordinary(url, init('gpt-6.2-astra')), /model-outside-active-profile/);
  await assert.rejects(active(url, init('gpt-6.2-sol')), /model-outside-active-profile/);
  assert.equal((await ordinary(url, init())).status, 200);
  assert.equal((await active(url, init('gpt-6.2-astra'))).status, 200);
  assert.equal(store.state.reservations.at(-1).profile, 'astra-deal-enrichment');
  const capped = createCreditBudget({ store, policy: { ...policy, periodLimitUsd: 3.1,
    astraEnrichment: { ...policy.astraEnrichment, rollingDayLimitUsd: 3.1 } },
    clock: () => campaign, request: () => assert.fail('period cap must be enforced'), allowAstraEnrichment: true });
  await assert.rejects(capped(url, init('gpt-6.2-astra')), /shared-spend-limit/);
});

test('Astra model denial is recorded without pausing ordinary jobs or retrying Astra', async () => {
  const campaign = Date.parse(policy.astraEnrichment.notBefore) + 60000;
  const store = memory();
  let calls = 0;
  const options = { store, policy, clock: () => campaign, allowAstraEnrichment: true,
    request: async () => { calls++; return Response.json({ error: { code: 'model_not_found' } }, { status: 404 }); } };
  assert.equal((await createCreditBudget(options)(url, init('gpt-6.2-astra'))).status, 404);
  await assert.rejects(createCreditBudget(options)(url, init('gpt-6.2-astra')), /astra-provider-pause/);
  assert.equal(calls, 1);
  assert.equal(store.state.pausedUntil, 0);
  assert.equal((await createCreditBudget({ ...options, allowAstraEnrichment: false, request: successful })(url, init())).status, 200);
});

test('Responses preserves strict schemas and the caller shape for both approved models', async () => {
  for (const model of ['gpt-6.2-sol', 'gpt-6.2-astra']) {
    const campaign = Date.parse(policy.astraEnrichment.notBefore) + 60000;
    const store = memory();
    const schema = { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } };
    const photo = 'data:image/jpeg;base64,AA==';
    const request = createCreditBudget({ store, policy, clock: () => campaign, allowAstraEnrichment: model === 'gpt-6.2-astra',
      request: async (endpoint, prepared) => {
        assert.equal(endpoint, 'https://api.openai.com/v1/responses');
        const body = JSON.parse(prepared.body);
        assert.equal(body.model, model);
        assert.deepEqual(body.reasoning, { effort: 'max', mode: 'pro' });
        assert.deepEqual(body.text.format, { type: 'json_schema', name: 'fixture', strict: true, schema });
        assert.deepEqual(body.input[0], { role: 'system', content: 'Check this sample' });
        assert.deepEqual(body.input[1].content, [
          { type: 'input_text', text: 'Is this the right image?' },
          { type: 'input_image', image_url: photo, detail: 'high' },
        ]);
        assert.equal(store.state.reservations[0].status, 'reserved');
        return Response.json({ model, status: 'completed',
          output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: '{"ok":true}' }] }],
          usage: { input_tokens: 512, output_tokens: 20, total_tokens: 532 } });
      } });
    const response = await request(url, init(model, {
      response_format: { type: 'json_schema', json_schema: { name: 'fixture', schema, strict: true } },
      messages: [{ role: 'system', content: 'Check this sample' }, { role: 'user', content: [
        { type: 'text', text: 'Is this the right image?' }, { type: 'image_url', image_url: { url: photo } },
      ] }],
    }));
    const result = await response.json();
    assert.equal(result.choices[0].finish_reason, 'stop');
    assert.deepEqual(JSON.parse(result.choices[0].message.content), { ok: true });
    assert.deepEqual(result.usage, { prompt_tokens: 512, completion_tokens: 20, total_tokens: 532 });
    assert.equal(store.state.reservations[0].status, 'settled');
    assert.equal(store.state.reservations[0].reasoningEffort, 'max');
    assert.equal(store.state.reservations[0].reasoningMode, 'pro');
  }
});

test('a reservation must be durably committed before a provider request; usage releases unused reservation', async () => {
  const store = memory();
  let calls = 0;
  const request = createCreditBudget({ store, policy, clock: () => now, request: async () => {
    calls++;
    assert.equal(store.state.reservations.length, 1);
    assert.equal(store.state.reservations[0].status, 'reserved');
    return successful();
  } });
  assert.equal((await request(url, init())).status, 200);
  assert.equal(calls, 1);
  assert.equal(store.state.reservations[0].status, 'settled');
  assert(store.state.reservations[0].usd > 0);
  assert(store.state.reservations[0].usd < prepareBudgetedRequest(url, init()).reservedUsd);
});

test('the measured November 20 input and reasoning overage fits the larger reserve without increasing the outgoing cap', async () => {
  const request = init('gpt-6.2-sol', { messages: [{ role: 'user', content: 'a'.repeat(10500) }] });
  const receipt = { input_tokens: 16259, output_tokens: 9891 };
  assert.equal(meteredUsageUsd('gpt-6.2-sol', receipt.input_tokens, receipt.output_tokens), 0.139558);
  assert.ok(prepareFreeCreditCall(url, request).reservedUsd > 0.139558);
  const store = memory();
  const call = createCreditBudget({ store, policy, clock: () => now, request: async (_url, request) => {
    assert.equal(JSON.parse(request.body).max_output_tokens, 8192);
    return Response.json({ usage: receipt });
  } });
  await call(url, request);
  assert.equal(store.state.reservations[0].usd, 0.139558);
  assert.equal(store.state.reservations[0].status, 'settled');
  assert.equal(store.state.pausedUntil, 0);
});

test('the real November 21 Pro receipt is covered before dispatch even with only 46 cents of Sol day capacity', async () => {
  const store = memory({ version:1, pausedUntil:0, creditPeriod:policy.periodId,
    reservations:[{id:'older', at:now-60000, status:'settled', usd:1.54}] });
  const requestFor = text => init('gpt-6.2-sol', { messages:[{role:'user', content:text}] });
  const empty = prepareFreeCreditCall(url,requestFor('')).reservedUsd;
  const request = requestFor('a'.repeat(Math.round((0.117935 - empty) / 0.000005)));
  assert.equal(prepareFreeCreditCall(url,request).reservedUsd, 0.117935);
  const transport = createCreditBudget({store,policy,clock:()=>now,request:async()=>{
    const reservation = store.state.reservations.at(-1);
    assert.equal(reservation.usd, 1);
    assert.ok(reservation.dailyAuthorizedUsd >= 0.141308 && reservation.dailyAuthorizedUsd <= 0.46);
    return Response.json({usage:{input_tokens:12035,output_tokens:11122}});
  }});
  await transport(url,request);
  assert.equal(store.state.reservations.at(-1).usd, 0.141308);
  assert.equal(store.state.pausedUntil, 0);
  assert.equal((await createCreditBudget({store,policy,clock:()=>now,request:successful})(url,init())).status,200);
});

test('full period coverage, shared Astra/Sol day coverage and daily-only exhaustion are independent', async () => {
  const at = Date.parse(policy.astraEnrichment.notBefore) + 60000;
  const base = rows => memory({version:1,creditPeriod:policy.periodId,pausedUntil:0,reservations:rows});
  const prior = (usd,hours,profile) => ({at:at-hours*3600000,usd,status:'settled',...(profile?{profile}: {})});
  const request = (store, transport, clock=at) => createCreditBudget({store,policy,clock:()=>clock,request:transport})(url,init());
  for (const rows of [[prior(37.000001,25)], [prior(37,1,'astra-deal-enrichment'),prior(0.97,1)]]) {
    await assert.rejects(request(base(rows),()=>assert.fail('zero paid calls')), /shared-spend-limit/);
  }
  await request(base([prior(37,25)]),successful);
  const store=base([prior(1.75,1)]);
  await request(store,()=>Response.json({usage:{input_tokens:10000,output_tokens:30000}}));
  assert.equal(store.state.reservations.at(-1).usd,0.325);
  assert.equal(store.state.pausedUntil,0);
  await assert.rejects(request(store,()=>assert.fail('no day capacity')),/shared-spend-limit/);
  await request(store,successful,at+86400000);
});

test('the legacy period-only policy admits Sol and Astra above the former daily limits', async () => {
  assert.equal(legacyConfigured.rollingDayLimitUsd, null);
  assert.equal(legacyConfigured.astraEnrichment.rollingDayLimitUsd, null);
  const at = Date.parse(legacyConfigured.astraEnrichment.notBefore) + 60000;
  const missingSolLimit = { ...legacyConfigured };
  delete missingSolLimit.rollingDayLimitUsd;
  const missingAstraLimit = structuredClone(legacyConfigured);
  delete missingAstraLimit.astraEnrichment.rollingDayLimitUsd;
  assert.throws(() => validateCreditPolicy(missingSolLimit, at), /unverified-expired-or-unsafe-credit-policy/);
  assert.throws(() => validateCreditPolicy(missingAstraLimit, at), /unverified-expired-or-unsafe-credit-policy/);
  const astraProfile = 'astra-deal-enrichment';
  const prior = (usd, profile, hoursAgo = 1) => ({
    at: at - hoursAgo * 3600000, creditPeriod: legacyConfigured.periodId, usd, status: 'settled', profile,
  });
  const sent = [];
  const request = (budget, rows, model = 'gpt-6.2-sol', requestInit = init(model)) => {
    const store = memory({ version: 1, creditPeriod: budget.periodId, pausedUntil: 0, reservations: rows });
    return createCreditBudget({ store, policy: budget, clock: () => at, allowAstraEnrichment: model === 'gpt-6.2-astra',
      request: async (_url, prepared) => {
        assert.equal(store.state.reservations.at(-1).usd, 1);
        sent.push(JSON.parse(prepared.body).model);
        return successful();
      } })(url, requestInit);
  };

  const aboveFormerDayLimits = [prior(2.55), prior(36, astraProfile)];
  for (const model of ['gpt-6.2-sol', 'gpt-6.2-astra']) {
    await assert.rejects(request(historicPolicy, aboveFormerDayLimits, model), /shared-spend-limit/);
    assert.equal((await request(legacyConfigured, aboveFormerDayLimits, model)).status, 200);
    await assert.rejects(request(legacyConfigured, [prior(99.5, undefined, 48)], model), /shared-spend-limit/);
  }
  const images = Array.from({ length: 3 }, () => ({ type: 'image_url', image_url: { url: 'https://example.invalid/mock.png' } }));
  const expensive = init('gpt-6.2-astra', { messages: [{ role: 'user', content: images }] });
  await assert.rejects(request(legacyConfigured, [], 'gpt-6.2-astra', expensive), /request-cost-limit/);
  assert.deepEqual(sent, ['gpt-6.2-sol', 'gpt-6.2-astra']);
});

test('provider-enforced policy requires explicit null local caps and keeps the existing provider guard', () => {
  const afterOldGrant = Date.parse(configured.expiresAt) + 60_000;
  assert.equal(configured.mode, 'provider-enforced');
  assert.equal(validateCreditPolicy(configured, afterOldGrant), configured);
  assert.equal(isAstraEnrichmentActive({ enabled: true, now: afterOldGrant, policy: configured }), true);
  for (const cap of ['periodLimitUsd', 'requestLimitUsd', 'rollingDayLimitUsd']) {
    const missing = { ...configured };
    delete missing[cap];
    assert.throws(() => validateCreditPolicy(missing, afterOldGrant), /unsafe-credit-policy/);
    assert.throws(() => validateCreditPolicy({ ...configured, [cap]: 1 }, afterOldGrant), /unsafe-credit-policy/);
  }
  assert.throws(() => validateCreditPolicy({ ...configured, astraEnrichment: { notBefore: configured.notBefore } }, afterOldGrant), /unsafe-credit-policy/);
  assert.throws(() => validateCreditPolicy({ ...configured, providerGuard: { ...configured.providerGuard, autoReload: true } }, afterOldGrant), /unsafe-credit-policy/);
  assert.throws(() => validateCreditPolicy({ ...configured, paidFallback: true }, afterOldGrant), /unsafe-credit-policy/);
});

test('near-cap old ledger remains intact; estimates reserve and overages settle without a monetary pause', async () => {
  const at = Date.parse('2026-11-30T10:29:00Z');
  const prior = { at: at - 2 * 86400000, creditPeriod: configured.periodId, expiresAt: Date.parse(configured.expiresAt), model: 'gpt-6.2-sol', count: 1 };
  const reservations = [{ ...prior, id: 'historical-settled', status: 'settled', usd: 47.662777 },
    ...Array.from({ length: 64 }, (_, i) => ({ ...prior, id: 'historical-' + i, status: 'reserved', usd: 0.79 })),
    { ...prior, id: 'historical-prior-grant', creditPeriod: configured.rolloverFrom, status: 'reserved', usd: 0.780947 }];
  const store = memory({ version: 1, creditPeriod: configured.periodId, pausedUntil: 0, reservations });
  let calls = 0;
  const transport = async (_url, prepared) => {
    calls++;
    const row = store.state.reservations.at(-1);
    assert.equal(row.status, 'reserved');
    assert.equal(row.usd, row.estimatedUsd);
    assert.equal(Object.hasOwn(row, 'dailyAuthorizedUsd'), false);
    const body = JSON.parse(prepared.body);
    assert.equal(body.max_output_tokens, 8192);
    if (body.model === 'gpt-6.2-astra') assert(row.usd > 1, 'actual prepared request exceeds the former dollar cap');
    return calls === 1 ? Response.json({ usage: { input_tokens: 10000, output_tokens: 120000 } }) : successful();
  };
  const ordinary = createCreditBudget({ store, policy: configured, clock: () => at, request: transport });
  assert.equal((await ordinary(url, init(), { preserveDealCorrectionCapacity: true })).status, 200);
  assert.equal(store.state.reservations.at(-1).usd, 1.225);
  assert.equal(store.state.reservations.at(-1).status, 'settled');
  assert.equal(store.state.pausedUntil, 0);
  assert.equal(store.state.costOverrun, undefined);
  const astra = createCreditBudget({ store, policy: configured, clock: () => at, request: transport, allowAstraEnrichment: true });
  const images = Array.from({ length: 3 }, () => ({ type: 'image_url', image_url: { url: 'https://example.invalid/mock.png' } }));
  assert.equal((await astra(url, init('gpt-6.2-astra', { messages: [{ role: 'user', content: images }] }))).status, 200);
  assert.deepEqual(store.state.reservations.slice(0, reservations.length), reservations);
  assert.equal(calls, 2);
});

test('provider-enforced Background still books the original result after the former grant date', async () => {
  const at = Date.parse(configured.expiresAt) + 60_000;
  const store = memory();
  const request = createCreditBudget({ store, policy: configured, clock: () => at, request: async (target, options) => {
    assert.equal(target, responsesUrl);
    assert.equal(options.method, 'POST');
    assert.equal(store.state.reservations[0].status, 'reserved');
    return backgroundState('completed', backgroundResult);
  } });
  assert.equal((await request(url, init(), { background: true })).status, 200);
  assert.equal(store.state.reservations[0].status, 'settled');
  assert.equal(store.state.reservations[0].expiresAt, Date.parse(configured.expiresAt));
});

test('explicit 429, token-access errors and billing failures still stop new calls across workers', async () => {
  const at = Date.parse('2026-11-30T10:29:00Z');
  const initial = { version: 1, creditPeriod: configured.periodId, pausedUntil: 0, reservations: [] };
  for (const [status, code, headers, waitMs] of [
    [429, 'rate_limit_exceeded', { 'retry-after': '7200' }, 7_200_000],
    [401, 'invalid_api_key', {}, 21_600_000],
    [429, 'insufficient_quota', { 'retry-after': '36000' }, 36_000_000],
  ]) {
    const store = memory(initial);
    let calls = 0;
    const request = async () => { calls++; return Response.json({ error: { code, message: 'PRIVATE' } }, { status, headers }); };
    const first = createCreditBudget({ store, policy: configured, clock: () => at, request });
    assert.equal((await first(url, init())).status, status);
    assert.equal(store.state.pausedUntil, at + waitMs);
    const second = createCreditBudget({ store, policy: configured, clock: () => at + waitMs - 1, request });
    await assert.rejects(second(url, init()), /storage-or-provider-pause/);
    assert.equal(calls, 1);
    assert.equal(store.state.reservations.length, 1);
    assert.doesNotMatch(JSON.stringify(store.state), /PRIVATE/);
  }
});

test('existing shared stops and concurrent single-image reservations remain binding without dollar caps', async () => {
  const at = Date.parse('2026-11-30T10:29:00Z');
  const initial = { version: 1, creditPeriod: configured.periodId, pausedUntil: at + 60_000, reservations: [] };
  const held = memory(initial);
  await assert.rejects(createCreditBudget({ store: held, policy: configured, clock: () => at,
    request: () => assert.fail('the previous shared stop must prevent dispatch') })(url, init()), /storage-or-provider-pause/);
  assert.deepEqual(held.state, initial);

  let dispatches = 0;
  const store = memory();
  const worker = () => createCreditBudget({ store, policy: configured, clock: () => at, request: async () => {
    dispatches++;
    assert.equal(store.state.reservations[0].status, 'reserved');
    return generatedImage();
  } });
  const options = { imageGenerationKey: 'a'.repeat(64) };
  const race = await Promise.allSettled([worker()(DEAL_IMAGE_GENERATION_URL, imageInit(), options),
    worker()(DEAL_IMAGE_GENERATION_URL, imageInit(), options)]);
  assert.equal(race.filter(result => result.status === 'fulfilled').length, 1);
  assert.match(race.find(result => result.status === 'rejected').reason.message, /image-generation-already-dispatched/);
  assert.equal(dispatches, 1);
  assert.equal(store.state.reservations.length, 1);
  assert.equal(store.state.reservations[0].status, 'settled');
});

test('concurrent Sol cannot reuse an Astra day reservation and ambiguous calls keep the whole period exposure', async () => {
  const at = Date.parse(policy.astraEnrichment.notBefore) + 60000;
  const sharedPolicy = {...policy,periodLimitUsd:100,providerGuard:{...policy.providerGuard,monthlyLimitUsd:100}};
  const store = memory({version:1,pausedUntil:0,creditPeriod:policy.periodId,
    reservations:[{at:at-60000,usd:37.24,status:'settled',profile:'astra-deal-enrichment'}]});
  let started, respond;
  const sent = new Promise(resolve => { started=resolve; });
  const delayed = () => new Promise(resolve => { respond=resolve; started(); });
  const astra = createCreditBudget({store,policy:sharedPolicy,clock:()=>at,allowAstraEnrichment:true,request:delayed});
  const sol = (request,clock=at) => createCreditBudget({store,policy:sharedPolicy,clock:()=>clock,request})(url,init());
  const pending = astra(url,init('gpt-6.2-astra'));
  await sent;
  const row=store.state.reservations.at(-1);
  assert.equal(row.usd,1);
  assert.equal(dailyCreditExposureUsd(row,at),0.76);
  await assert.rejects(sol(()=>assert.fail('no available combined capacity')),/shared-spend-limit/);
  respond(Response.json({}));
  await pending;
  assert.equal(store.state.reservations.at(-1).status,'reserved');
  assert.equal(dailyCreditExposureUsd(row,at+180000),1);
  await assert.rejects(sol(()=>assert.fail('unknown usage remains held'),at+180000),/shared-spend-limit/);
  await sol(successful,at+86400000);
});

test('even a larger unexpected overrun is posted at the full cost before the shared circuit blocks future calls', async () => {
  const store = memory();
  let calls = 0;
  const request = createCreditBudget({ store, policy, clock: () => now, request: async () => {
    calls++;
    return Response.json({ usage: { input_tokens: 50000, output_tokens: 100000 } });
  } });
  await request(url, init());
  assert.equal(store.state.reservations[0].usd, 1.125);
  assert.equal(store.state.reservations[0].status, 'settled');
  assert.equal(store.state.costOverrun.actualUsd, 1.125);
  assert.equal(store.state.pausedUntil, Date.parse(policy.expiresAt));
  await assert.rejects(request(url, init()), /runner-paused/);
  await assert.rejects(createCreditBudget({ store, policy, clock: () => now, request: () => assert.fail() })(url, init()), /storage-or-provider-pause/);
  assert.equal(calls, 1);
});

test('Astra can still verify the original and card crop together under the existing request cap', async () => {
  const campaign = Date.parse(policy.astraEnrichment.notBefore) + 60000;
  const store = memory();
  const budget = createCreditBudget({ store, policy, clock: () => campaign, request: successful, allowAstraEnrichment: true });
  const content = [
    { type: 'text', text: 'Wiener Mittagsangebot '.repeat(120) },
    ...['original', 'crop'].map(name => ({ type: 'image_url', image_url: { url: 'https://example.org/' + name + '.jpg' } })),
  ];
  const request = init('gpt-6.2-astra', { messages: [{ role: 'user', content }] });
  assert.ok(prepareFreeCreditCall(url, request).reservedUsd < policy.requestLimitUsd);
  assert.equal((await budget(url, request)).status, 200);
});

test('a pause stops admission but already-dispatched calls can still account for their full measured usage', async () => {
  const store = memory();
  const responses = [];
  let dispatched;
  const bothDispatched = new Promise(resolve => { dispatched = resolve; });
  const options = { store, policy, clock: () => now, request: () => new Promise(resolve => {
    responses.push(resolve);
    if (responses.length === 2) dispatched();
  }) };
  const first = createCreditBudget(options)(url, init());
  const second = createCreditBudget(options)(url, init());
  await bothDispatched;
  responses[0](Response.json({ usage: { input_tokens:50000, output_tokens:100000 } }));
  await first;
  await assert.rejects(createCreditBudget(options)(url, init()), /storage-or-provider-pause/);
  responses[1](Response.json({ usage: { input_tokens:60000, output_tokens:100000 } }));
  await second;
  assert.deepEqual(store.state.reservations.map(r => [r.usd,r.status]), [[1.125,'settled'],[1.15,'settled']]);
  assert.equal(store.state.pausedUntil, Date.parse(policy.expiresAt));
});

test('historical recovery settles only the verified receipt, preserves other reservations, and refuses changed evidence or caps', () => {
  const at = Date.parse('2026-11-20T21:04:35.190Z');
  const expiresAt = Date.parse(historicPolicy.expiresAt);
  const clock = Date.parse('2026-11-21T12:00:00Z');
  const r = { id:'4513a121-cb88-48ec-81d1-8dcaf179f3ac', at, expiresAt, model: 'gpt-6.2-sol', status: 'reserved', count: 1, creditPeriod: historicPolicy.periodId, usd: 0.111105 };
  const earlier = { ...r, id: 'unrelated-prior-reservation', at: at - 400000, usd: 0.24 };
  const state = { version: 1, creditPeriod: historicPolicy.periodId, pausedUntil: expiresAt, reservations: [earlier, r] };
  const report = {
    runProvenance: { repository: 'ataalla24-ux/deal-finder', runId: '44816571241', event: 'schedule', runAttempt: '1' },
    config: { model: r.model }, aiUsage: { inputTokens: 16259, outputTokens: 9891, totalTokens: 26150 },
    aiHealth: { budgetReason: 'runner-paused', completedCandidates: 4 },
  };
  const { next } = reconcileKnownOverrun(state, report, historicPolicy, clock);
  assert.equal(next.pausedUntil, 0);
  assert.deepEqual(next.reservations, [earlier, { ...r, usd: 0.139558, status: 'settled' }]);
  assert.equal(state.pausedUntil, expiresAt);
  for (const unproven of [{ ...state, pausedUntil: 1 }, { ...state, reservations: [r, { ...r, at: at + 1 }] },
    { ...state, costOverrun: {} }, { ...state, reservations: [{...r, id:'a-different-reservation'}] },
    { ...state, reservations: [{...earlier, id:r.id}, r] }, { ...state, reservations: [{ ...earlier, usd: 1.9 }, r] }]) {
    assert.throws(() => reconcileKnownOverrun(unproven, report, historicPolicy, clock));
  }
  assert.throws(() => reconcileKnownOverrun(state, { ...report, aiUsage: {} }, historicPolicy, clock));
  assert.throws(() => reconcileKnownOverrun(state, report, configured, clock));
});

test('parallel runners cannot spend the same capacity', async () => {
  const store = memory();
  const cost = 1;
  const { astraEnrichment, ...ordinaryPolicy } = policy;
  const constrained = { ...ordinaryPolicy, periodLimitUsd: cost * 2.1, rollingDayLimitUsd: cost * 2.1 };
  let calls = 0;
  const transport = async () => { calls++; await new Promise(resolve => setTimeout(resolve, 20)); return Response.json({}); };
  const requests = Array.from({ length: 12 }, () => createCreditBudget({ store, policy: constrained, clock: () => now, request: transport }));
  const outcomes = await Promise.allSettled(requests.map(request => request(url, init())));
  assert.equal(calls, 2);
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 2);
  assert.equal(store.state.reservations.length, 2);
});

test('storage failures, corrupt ledgers, stale credit periods and expired policies make zero provider calls', async () => {
  let calls = 0;
  const transport = async () => { calls++; return successful(); };
  for (const store of [
    { read: async () => { throw Error('offline'); } },
    { read: async () => ({ state: { version: 1, reservations: [], pausedUntil: 0 }, revision: 0 }), compareAndSwap: async () => false },
    memory({ version: 1, reservations: [{ usd: 'not-a-number', at: now }], pausedUntil: 0, creditPeriod: policy.periodId }),
    memory({ version: 1, reservations: [], pausedUntil: 0, creditPeriod: 'different-grant' }),
  ]) await assert.rejects(createCreditBudget({ store, policy, clock: () => now, request: transport })(url, init()));
  await assert.rejects(createCreditBudget({ store: memory(), policy, clock: () => Date.parse(policy.expiresAt), request: transport })(url, init()));
  assert.equal(calls, 0);
});

test('timeouts and missing usage remain charged, never silently free capacity', async () => {
  const store = memory();
  await assert.rejects(createCreditBudget({ store, policy, clock: () => now, request: async () => { throw Error('PRIVATE SECRET'); } })(url, init()), error => !error.message.includes('PRIVATE'));
  const reserved = store.state.reservations[0].usd;
  assert.ok(reserved >= 0.08192);
  const response = await createCreditBudget({ store, policy, clock: () => now, request: async () => Response.json({}) })(url, init());
  assert.equal(response.status, 200);
  assert(store.state.reservations.every(row => row.status === 'reserved' && row.usd === reserved));
});

test('provider billing failures are redacted, globally paused and not retried as rate limits', async () => {
  for (const code of ['credit_balance_exhausted', 'organization_spend_limit_exceeded', 'project_spend_limit_exceeded']) {
    let calls = 0;
    const store = memory();
    const transport = createCreditBudget({ store, policy, clock: () => now, request: async () => {
      calls++; return Response.json({ error: { code, message: 'PRIVATE PROVIDER DETAILS' } }, { status: 429 });
    } });
    await assert.rejects(requestOpenAi(url, init(), { fetchImpl: transport, sleepImpl: () => assert.fail('no billing retry') }), error => error.code === code);
    assert.equal(calls, 1);
    assert(store.state.pausedUntil > now);
    await assert.rejects(transport(url, init()));
    assert.equal(JSON.stringify(store.state).includes('PRIVATE'), false);
  }
});

test('all production OpenAI entry points use the common gate; no raw unbudgeted default fetch', () => {
  for (const file of ['scraper/instagram-media-evidence.js', 'scraper/instagram-ai-agent.js', 'scraper/community-extraction.js',
    'scraper/deal-card-editor.js', 'scraper/set-daily-deal.js', 'scripts/review-live-deals-llm.mjs', 'scripts/automatic-deal-maintenance.mjs', 'scripts/server-quality-audit.mjs']) {
    const source = fs.readFileSync(file, 'utf8');
    assert.match(source, /freeCreditOpenAiFetch|requestOpenAi/, file);
    assert.doesNotMatch(source, /await fetch\('https:\/\/api\.openai\.com/, file);
  }
  const workflows = ['instagram-ai-access-check', 'instagram-ai-agent', 'meta-instagram-deals', 'tiktok-deals', 'wien-deals-combined', 'community-submissions', 'daily-deal-pick', 'validate-live-deals', 'server-deal-quality'];
  for (const name of workflows) assert.match(fs.readFileSync(`.github/workflows/${name}.yml`, 'utf8'), /GH_TOKEN: \$\{\{ github.token \}\}/, name);
});

test('the production shared store uses a separate funding branch and can initialize and reserve safely', async () => {
  let saved = null, revision = null;
  const routes = [];
  const fetchImpl = async (url, init = {}) => {
    const route = String(url).replace('https://api.github.com/repos/fixture/repo', '');
    routes.push(route);
    if (route === '/git/ref/heads/automation/openai-free-credit-budget') return Response.json({}, { status: 404 });
    if (route === '/git/ref/heads/main') return Response.json({ object: { sha: 'base' } });
    if (route === '/git/refs') {
      assert.equal(JSON.parse(init.body).ref, 'refs/heads/automation/openai-free-credit-budget');
      return Response.json({}, { status: 201 });
    }
    if (init.method === 'PUT') {
      const body = JSON.parse(init.body);
      assert.equal(body.branch, 'automation/openai-free-credit-budget');
      if ((body.sha || null) !== revision) return Response.json({}, { status: 409 });
      saved = JSON.parse(Buffer.from(body.content, 'base64').toString('utf8'));
      const bytes = Buffer.from(JSON.stringify(saved));
      revision = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      return Response.json({}, { status: 201 });
    }
    if (!saved) return Response.json({}, { status: 404 });
    return Response.json({ sha: revision, content: Buffer.from(JSON.stringify(saved)).toString('base64') });
  };
  const store = githubQuotaStore({ GITHUB_REPOSITORY: 'fixture/repo', GH_TOKEN: 'offline-fixture' }, fetchImpl,
    { branch: 'automation/openai-free-credit-budget', file: 'openai-free-credit-budget.json', initialPauseMs: 0, clock: () => now });
  const budget = createCreditBudget({ store, policy, clock: () => now, request: async () => successful() });
  assert.equal((await budget(url, init())).status, 200);
  assert.equal(saved.creditPeriod, policy.periodId);
  assert.equal(saved.reservations[0].status, 'settled');
  assert(routes.some(route => route.includes('openai-free-credit-budget.json?ref=')));
  assert(routes.every(route => !route.includes('instagram-quota')));
});

test('failed settlement cannot leak provider text or admit another call', async () => {
  const base = memory();
  let writes = 0, calls = 0;
  const store = { read: base.read, compareAndSwap: async (...args) => { if (++writes > 1) throw Error('storage unavailable'); return base.compareAndSwap(...args); } };
  const request = createCreditBudget({ store, policy, clock: () => now, request: async () => {
    calls++; return Response.json({ error: { code: 'insufficient_quota', message: 'PRIVATE PROVIDER TEXT' } }, { status: 429 });
  } });
  const response = await request(url, init());
  assert.equal((await response.json()).error.message, 'AI request deferred');
  await assert.rejects(request(url, init()));
  assert.equal(calls, 1);
  assert.equal(base.state.reservations[0].status, 'reserved');
});

test('explicit model denial on Sol only pauses Sol, with durable reservations and independent Astra access', async () => {
  const start = Date.parse(policy.astraEnrichment.notBefore) + 60000;
  let at = start;
  let calls = 0;
  const store = memory();
  const options = { store, policy, clock: () => at, request: async () => {
    calls++;
    return Response.json({ error: { code: 'model_not_found' } }, { status: 403 });
  } };
  assert.equal((await createCreditBudget(options)(url, init())).status, 403);
  assert.equal(store.state.pausedUntil, 0);
  assert.equal(store.state.modelPausedUntil['gpt-6.2-sol'], start + 6 * 3600000);
  assert.equal(store.state.reservations[0].status, 'reserved');
  await assert.rejects(createCreditBudget(options)(url, init()), /model-provider-pause/);
  assert.equal((await createCreditBudget({ ...options, allowAstraEnrichment: true, request: successful })(url, init('gpt-6.2-astra'))).status, 200);
  assert.equal(calls, 1);
  at = start + 6 * 3600000;
  assert.equal((await createCreditBudget({ ...options, request: successful })(url, init())).status, 200);
});

test('billing, authentication and unexplained forbidden errors on Astra keep the global hold', async () => {
  const at = Date.parse(policy.astraEnrichment.notBefore) + 60000;
  for (const [status, error] of [[403, {}], [403, { code: 'insufficient_quota', type: 'model_not_found' }],
    [401, { code: 'model_not_found' }], [403, { code: 'invalid_api_key', type: 'model_not_found' }]]) {
    const store = memory();
    const options = { store, policy, clock: () => at, allowAstraEnrichment: true,
      request: async () => Response.json({ error }, { status }) };
    assert.equal((await createCreditBudget(options)(url, init('gpt-6.2-astra'))).status, status);
    assert.equal(store.state.pausedUntil, at + 6 * 3600000);
    await assert.rejects(createCreditBudget({ ...options, allowAstraEnrichment: false, request: successful })(url, init()), /storage-or-provider-pause/);
  }
});

test('legacy Astra holds still apply and invalid model pause data cannot admit requests', async () => {
  const at = Date.parse(policy.astraEnrichment.notBefore) + 60000;
  for (const [value,reason] of [[{ astraPausedUntil: at + 5000 }, /astra-provider-pause/],
    [{ modelPausedUntil: { 'gpt-6.2-astra': 'n/a' } }, /invalid-spend-ledger/]]) {
    const store = memory({ version: 1, reservations: [], pausedUntil: 0, ...value });
    await assert.rejects(createCreditBudget({ store, policy, clock: () => at, allowAstraEnrichment: true,
      request: () => assert.fail('no request allowed') })(url, init('gpt-6.2-astra')), reason);
  }
});

test('optional blog preserves one ordinary editor and review only with actionable work and scarce shared capacity', async () => {
  const transport = successful;
  const candidate = 'gpt-6.2-sol';
  const stateWithSpend = (daily, priorPeriodSpend = 0) => memory({
    version: 1, pausedUntil: 0, creditPeriod: policy.periodId,
    reservations: [
      { id: 'old', at: now - 2 * 86400000, usd: priorPeriodSpend, status: 'settled', creditPeriod: policy.periodId },
      { id: 'recent', at: now - 60000, usd: daily, status: 'settled', creditPeriod: policy.periodId },
    ],
  });
  for (const store of [stateWithSpend(1.45), stateWithSpend(0, policy.periodLimitUsd - 1.6)]) {
    const budget = createCreditBudget({ store, policy, clock: () => now, request: transport });
    const before = store.state;
    await assert.rejects(budget(url, init(candidate), { preserveDealCorrectionCapacity: true }),
      error => error.budgetReason === 'pending-deal-correction-priority');
    assert.deepEqual(store.state, before);
    assert.equal((await budget(url, init(candidate))).status, 200);
  }
  const ample = createCreditBudget({ store: stateWithSpend(0.50), policy, clock: () => now, request: transport });
  assert.equal((await ample(url, init(candidate), { preserveDealCorrectionCapacity: true })).status, 200);
});

test('concurrent optional blog requests cannot both consume capacity reserved for a grounded deal', async () => {
  const store = memory({ version: 1, pausedUntil: 0, creditPeriod: policy.periodId,
    reservations: [{ id: 'earlier', at: now, usd: 1.18, status: 'settled', creditPeriod: policy.periodId }] });
  let calls = 0;
  const budget = () => createCreditBudget({ store, policy, clock: () => now, request: async () => {
    calls++; return Response.json({});
  } });
  const result = await Promise.allSettled([1, 2].map(() =>
    budget()(url, init(), { preserveDealCorrectionCapacity: true })));
  assert.equal(calls, 1);
  assert.equal(result.filter(row => row.reason?.budgetReason === 'pending-deal-correction-priority').length, 1);
});


const imageInit = (changes = {}) => ({method:'POST',headers:{},body:JSON.stringify({
  model:DEAL_IMAGE_GENERATION_MODEL,prompt:'A photographic illustration of one glazed donut.',n:1,
  size:'1536x1024',quality:'high',complexity:'high',output_format:'jpeg',output_compression:95,moderation:'auto',...changes,
})});
const imageOptions = {imageGenerationKey:'a'.repeat(64)};
const imageUsage = {input_tokens:1100,output_tokens:2000,total_tokens:3100,
  input_tokens_details:{text_tokens:1000,image_tokens:100}};
const generatedImage = (usage = imageUsage) => Response.json({created:1795811302,data:[{b64_json:'offline-image'}],usage});

test('image generation accepts only the fixed priced single-image operation and leaves text routing strict', async () => {
  const prepared = prepareFreeCreditCall(DEAL_IMAGE_GENERATION_URL,imageInit());
  assert.equal(prepared.providerUrl,DEAL_IMAGE_GENERATION_URL);
  assert.equal(prepared.model,DEAL_IMAGE_GENERATION_MODEL);
  assert.equal(prepared.modality,'image');
  assert.equal(prepared.adaptChat,false);
  assert.equal(prepared.reservedUsd,1);
  assert.deepEqual(JSON.parse(prepared.init.body),JSON.parse(imageInit().body));
  const invalid = [
    {model:'gpt-image-1'},{model:'gpt-6.2-sol'},{n:2},{n:undefined},{size:'auto'},{quality:'low'},
    {complexity:'auto'},{output_format:'png'},{output_compression:94},{moderation:'low'},
    {stream:true},{image:'https://arbitrary.example/image.jpg'},{tools:[{type:'image_generation'}]},
    {prompt:''},{prompt:'ü'.repeat(4001)},
  ];
  let calls=0;
  const store=memory();
  const request=createCreditBudget({store,policy,clock:()=>now,request:async()=>{calls++;return generatedImage();}});
  for (const changes of invalid) await assert.rejects(request(DEAL_IMAGE_GENERATION_URL,imageInit(changes)));
  for (const endpoint of [DEAL_IMAGE_GENERATION_URL+'?extra=1','https://api.openai.com/v1/images/edits']) {
    await assert.rejects(request(endpoint,imageInit()));
  }
  await assert.rejects(request(DEAL_IMAGE_GENERATION_URL,{...imageInit(),method:'GET'}));
  for (const endpoint of [url,'https://api.openai.com/v1/responses']) {
    assert.throws(()=>prepareBudgetedRequest(endpoint,init(DEAL_IMAGE_GENERATION_MODEL)));
  }
  assert.throws(()=>modelForTask('image',DEAL_IMAGE_GENERATION_MODEL));
  assert.ok(prepareBudgetedRequest(DEAL_IMAGE_GENERATION_URL,imageInit({prompt:'ü'.repeat(4000)})));
  assert.equal(calls,0);
  assert.equal(store.state.reservations.length,0);
});

test('image usage uses separate text, image input and image output rates with complete consistent counts', () => {
  assert.equal(meteredImageUsageUsd(imageUsage),0.0658);
  for (const usage of [undefined,{}, {...imageUsage,total_tokens:3101},
    {...imageUsage,input_tokens:1101},{...imageUsage,output_tokens:'2000'},
    {...imageUsage,input_tokens_details:{text_tokens:1000}},
    {...imageUsage,input_tokens_details:{text_tokens:1000,image_tokens:-1}},
    {input_tokens:0,output_tokens:Number.MAX_SAFE_INTEGER,total_tokens:Number.MAX_SAFE_INTEGER,
      input_tokens_details:{text_tokens:0,image_tokens:0}},
  ]) assert.equal(meteredImageUsageUsd(usage),null);
});

test('image generation reserves one dollar durably and settles its usage in the existing shared ledger', async () => {
  const store=memory();
  const at=Date.parse(policy.astraEnrichment.notBefore)+60000;
  let calls=0;
  const request=createCreditBudget({store,policy,clock:()=>at,allowAstraEnrichment:true,request:async(endpoint,options)=>{
    calls++;
    assert.equal(endpoint,DEAL_IMAGE_GENERATION_URL);
    assert.equal(store.state.reservations.at(-1).usd,1);
    assert.equal(store.state.reservations.at(-1).status,'reserved');
    assert.equal(store.state.reservations.at(-1).profile,'deal-image-generation');
    assert.equal(JSON.parse(options.body).output_compression,95);
    return generatedImage();
  }});
  const response=await request(DEAL_IMAGE_GENERATION_URL,imageInit(),{...imageOptions,preserveDealCorrectionCapacity:true});
  assert.equal((await response.json()).data[0].b64_json,'offline-image');
  const row=store.state.reservations.at(-1);
  assert.equal(row.status,'settled');
  assert.equal(row.usd,0.0658);
  assert.equal(row.inputTextTokens,1000);
  assert.equal(row.inputImageTokens,100);
  assert.equal(row.inputTokens,1100);
  assert.equal(row.outputTokens,2000);
  assert.equal(row.reasoningEffort,undefined);
  assert.equal(row.imageGenerationKey,imageOptions.imageGenerationKey);
  assert.equal(calls,1);
});

test('image missing usage, timeouts and malformed receipts keep the whole reservation without retrying', async () => {
  for (const transport of [
    async()=>generatedImage(null),
    async()=>Response.json({data:[{b64_json:'offline-image'}]}),
    async()=>generatedImage({...imageUsage,total_tokens:0}),
    async()=>{throw Error('PRIVATE upstream timeout');},
  ]) {
    const store=memory();
    let calls=0;
    const request=createCreditBudget({store,policy,clock:()=>now,request:async()=>{calls++;return transport();}});
    await request(DEAL_IMAGE_GENERATION_URL,imageInit(),imageOptions).catch(error=>assert.doesNotMatch(error.message,/PRIVATE/));
    assert.equal(calls,1);
    assert.equal(store.state.reservations[0].status,'reserved');
    assert.equal(store.state.reservations[0].usd,1);
  }
});

test('images honor shared caps, preserve text correction capacity, storage failures and credit expiry', async () => {
  let calls=0;
  const transport=async()=>{calls++;return generatedImage();};
  const nearCap=usd=>memory({version:1,creditPeriod:policy.periodId,pausedUntil:0,
    reservations:[{id:'prior-text',at:now-25*3600000,usd,status:'settled',model:'gpt-6.2-sol'}]});
  await assert.rejects(createCreditBudget({store:nearCap(37.01),policy,clock:()=>now,request:transport})(DEAL_IMAGE_GENERATION_URL,imageInit(),imageOptions),/shared-spend-limit/);
  await assert.rejects(createCreditBudget({store:nearCap(36.8),policy,clock:()=>now,request:transport})(DEAL_IMAGE_GENERATION_URL,imageInit(),{...imageOptions,preserveDealCorrectionCapacity:true}),/pending-deal-correction-priority/);
  await assert.rejects(createCreditBudget({store:{read:async()=>{throw Error('offline');}},policy,clock:()=>now,request:transport})(DEAL_IMAGE_GENERATION_URL,imageInit(),imageOptions),/shared-storage-unavailable/);
  await assert.rejects(createCreditBudget({store:memory(),policy,clock:()=>Date.parse(policy.expiresAt),request:transport})(DEAL_IMAGE_GENERATION_URL,imageInit(),imageOptions),/unverified-expired-or-unsafe-credit-policy/);
  assert.equal(calls,0);
});

test('an image cost overrun is settled completely and pauses further shared spending', async () => {
  const store=memory();
  let calls=0;
  const request=createCreditBudget({store,policy,clock:()=>now,request:async()=>{
    calls++;
    return generatedImage({...imageUsage,output_tokens:40000,total_tokens:41100});
  }});
  await request(DEAL_IMAGE_GENERATION_URL,imageInit(),imageOptions);
  assert.equal(store.state.reservations[0].usd,1.2058);
  assert.equal(store.state.reservations[0].status,'settled');
  assert.equal(store.state.pausedUntil,Date.parse(policy.expiresAt));
  assert.equal(store.state.costOverrun.model,DEAL_IMAGE_GENERATION_MODEL);
  await assert.rejects(request(DEAL_IMAGE_GENERATION_URL,imageInit(),imageOptions),/runner-paused/);
  await assert.rejects(createCreditBudget({store,policy,clock:()=>now,request:successful})(url,init()),/storage-or-provider-pause/);
  assert.equal(calls,1);
});


test('images require a stable dispatch identity before reserving any shared capacity', async () => {
  const store=memory();
  let calls=0;
  const request=createCreditBudget({store,policy,clock:()=>now,request:async()=>{calls++;return generatedImage();}});
  for (const key of [undefined,'','short','A'.repeat(64),{id:'not-a-hash'}]) {
    await assert.rejects(request(DEAL_IMAGE_GENERATION_URL,imageInit(),{imageGenerationKey:key}),
      error=>error.budgetReason==='image-generation-key-required');
  }
  assert.equal(store.state.reservations.length,0);
  assert.equal(calls,0);
});

test('concurrent runners dispatch one paid generation for the same image identity', async () => {
  const store=memory();
  let calls=0;
  const create=()=>createCreditBudget({store,policy,clock:()=>now,request:async()=>{
    calls++;
    await new Promise(resolve=>setTimeout(resolve,20));
    return generatedImage();
  }});
  const results=await Promise.allSettled([create(),create()].map(request=>request(DEAL_IMAGE_GENERATION_URL,imageInit(),imageOptions)));
  assert.equal(calls,1);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(results.filter(result=>result.reason?.budgetReason==='image-generation-already-dispatched').length,1);
  assert.equal(store.state.reservations.length,1);
  assert.equal(store.state.reservations[0].imageGenerationKey,imageOptions.imageGenerationKey);
});

test('a missing result or settled generation holds its identity across later runners while a different image can be admitted', async () => {
  for (const fail of [true,false]) {
    const store=memory();
    let calls=0;
    const create=()=>createCreditBudget({store,policy,clock:()=>now,request:async()=>{
      calls++;
      if (fail && calls===1) throw Error('ambiguous generation timeout');
      return generatedImage();
    }});
    await create()(DEAL_IMAGE_GENERATION_URL,imageInit(),imageOptions).catch(()=>{});
    const original=store.state.reservations[0];
    assert.equal(original.status,fail?'reserved':'settled');
    await assert.rejects(create()(DEAL_IMAGE_GENERATION_URL,imageInit(),imageOptions),
      error=>error.budgetReason==='image-generation-already-dispatched');
    assert.equal(calls,1);
    assert.equal(store.state.reservations.length,1);
    await create()(DEAL_IMAGE_GENERATION_URL,imageInit(),{imageGenerationKey:'b'.repeat(64)});
    assert.equal(calls,2);
    assert.equal(store.state.reservations.length,2);
    assert.deepEqual(store.state.reservations[0],original,'unknown earlier spend is retained exactly');
  }
});

test('an image refused before reservation can retry its identity after shared storage recovers', async () => {
  const base=memory();
  let reads=0,calls=0;
  const store={...base,read:async()=>{
    if (++reads===1) throw Error('temporary storage outage');
    return base.read();
  }};
  const create=()=>createCreditBudget({store,policy,clock:()=>now,request:async()=>{calls++;return generatedImage();}});
  await assert.rejects(create()(DEAL_IMAGE_GENERATION_URL,imageInit(),imageOptions),/shared-storage-unavailable/);
  assert.equal(base.state.reservations.length,0);
  await create()(DEAL_IMAGE_GENERATION_URL,imageInit(),imageOptions);
  assert.equal(calls,1);
  assert.equal(base.state.reservations.length,1);
});

test('admission, dispatch and settlement expose distinct sanitized failure phases with no replay', async () => {
  for (const phase of ['admission','provider-transport','ledger-settlement']) {
    const store = memory();
    const failingStore = { ...store, read: async () => {
      if (phase === 'admission' || phase === 'ledger-settlement' && store.state.reservations.length) throw Error('private-ledger-content');
      return store.read();
    }};
    let calls = 0;
    const run = createCreditBudget({ store:failingStore, policy, clock:() => now, request:async () => {
      calls++;
      if (phase === 'provider-transport') throw Error('private-transport-content', {cause:{code:'ECONNRESET'}});
      return successful();
    }});
    await assert.rejects(run(url, init()), error => {
      assert.equal(error.phase, phase);
      assert.equal(error.transportCode,phase === 'provider-transport' ? 'ECONNRESET' : undefined);
      assert.equal(error.budgetReason, phase === 'provider-transport' ? 'provider-transport-unavailable' : 'shared-storage-unavailable');
      assert.doesNotMatch(JSON.stringify(error) + error.message, /private-/);
      return true;
    });
    assert.equal(calls, phase === 'admission' ? 0 : 1);
    if (calls) {
      assert.equal(store.state.reservations[0].status,'reserved');
      await assert.rejects(run(url, init()), /runner-paused/);
      assert.equal(calls,1);
    }
  }
});

const igProfile = { executionProfile: INSTAGRAM_EVALUATION_EXECUTION_PROFILE };
const igNow = Date.parse('2026-12-17T20:00:00Z');
const igRow = (id, usd, changes = {}) => ({ id, usd, at: igNow - 1, count: 1, status: 'settled', ...changes });
const igLedger = (...rows) => ({ version: 1, creditPeriod: configured.periodId, reservations: rows, pausedUntil: 0 });
const igInput = (media = false, changes = {}) => ({
  method: 'POST', headers: {},
  body: JSON.stringify({ model: 'gpt-6.2-sol', input: media ? [{ role: 'user', content: 'fixture' }] : '{"rows":[]}',
    instructions: media ? 'Classify public Instagram evidence for a Vienna deal-review queue. Test' : 'Triage public Instagram captions',
    text: { format: { type: 'json_schema', schema: { type: 'object' }, strict: true,
      name: media ? 'social_media_deal_evidence' : 'instagram_text_screen' } }, ...changes }),
});
const igCost = prepareFreeCreditCall(responsesUrl, igInput(), igProfile).reservedUsd;
test('Instagram text and media use the explicit Sol profile and preserve shared request ceilings', async () => {
  assert.deepEqual(executionProfileSettings(igProfile.executionProfile), {
    executionProfile: 'instagram-evaluation', reasoningEffort: 'medium', reasoningMode: 'standard',
  });
  for (const media of [false, true]) {
    const store = memory(igLedger());
    let calls = 0;
    const run = createCreditBudget({ store, policy: configured, clock: () => igNow,
      request: async (target, options) => {
        calls++;
        const body = JSON.parse(options.body);
        const row = store.state.reservations.at(-1);
        assert.equal(target, responsesUrl);
        assert.equal(body.model, 'gpt-6.2-sol');
        assert.equal(body.max_output_tokens, 8192);
        assert.deepEqual(body.reasoning, { effort: 'medium', mode: 'standard' });
        assert.equal(body.store, false);
        assert.equal(body.service_tier, 'default');
        assert.equal(row.status, 'reserved');
        assert.equal(row.executionProfile, 'instagram-evaluation');
        assert.equal(row.usd, prepareFreeCreditCall(target, igInput(media), igProfile).reservedUsd);
        return successful();
      } });
    assert.equal((await run(responsesUrl, igInput(media), igProfile)).status, 200);
    assert.equal(calls, 1);
    assert.equal(store.state.reservations[0].status, 'settled');
  }
  assert.throws(() => prepareFreeCreditCall(responsesUrl, igInput(false, { max_output_tokens: 8193 }), igProfile), /output-limit/);
});

test('Instagram profile excludes chat, background, other modalities, TikTok and unrelated schemas', () => {
  for (const [endpoint, body, options] of [
    [url, igInput()], [DEAL_IMAGE_GENERATION_URL, igInput()], [responsesUrl, { ...igInput(), method: 'GET' }],
    [responsesUrl, igInput(), { background: true }], [responsesUrl, igInput(false, { model: 'gpt-6.2-astra' })],
    [responsesUrl, igInput(false, { text: undefined })], [responsesUrl, igInput(false, { input: [] })],
    [responsesUrl, igInput(true, { instructions: 'Classify public TikTok evidence for a Vienna deal-review queue.' })],
    [responsesUrl, igInput(false, { text: { format: { type: 'json_schema', name: 'other', strict: true, schema: { type: 'object' } } } })],
  ]) assert.throws(() => prepareFreeCreditCall(endpoint, body, { ...igProfile, ...options }), /execution-profile-outside-scope/);
});

test('Instagram uses the 100 USD organization guard without treating advisory estimates as billed dollars', async () => {
  const prior = [igRow('other', 100.000001),igRow('pending', 1, {status:'reserved'})];
  const store = memory(igLedger(...prior));
  const run = createCreditBudget({store, policy:configured, clock:()=>igNow,request:successful});
  assert.equal(configured.mode,'provider-enforced');
  assert.equal(configured.providerGuard.monthlyLimitUsd,100);
  await run(responsesUrl,igInput(),igProfile);
  assert.deepEqual(store.state.reservations.slice(0,2),prior);
  assert.equal(store.state.reservations[2].status,'settled');
  for(const override of [{enforced:false},{autoReload:true},{monthlyLimitUsd:101},{paidBalanceAvailable:true}]) {
    const policy = {...configured,providerGuard:{...configured.providerGuard,...override}};
    const unsafe = createCreditBudget({store,policy,clock:()=>igNow,request:()=>assert.fail('provider guard')});
    await assert.rejects(unsafe(responsesUrl,igInput(),igProfile),{code:'free_credit_budget_deferred',phase:'admission'});
  }
  assert.equal(store.state.reservations.length,3);
});

test('Instagram never releases dollars on an empty, inconsistent or zero usage receipt', async () => {
  for (const usage of [undefined, {}, { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
    { input_tokens: 20, output_tokens: 1, total_tokens: 22 }]) {
    const store = memory(igLedger());
    let calls = 0;
    const run = createCreditBudget({ store, policy: configured, clock: () => igNow,
      request: async () => { calls++; return Response.json({ status: 'completed', usage }); } });
    await run(responsesUrl, igInput(), igProfile);
    assert.equal(store.state.reservations.at(-1).status, 'reserved');
    assert.equal(store.state.reservations.at(-1).usd, igCost);
    assert.equal(calls, 1);
  }
});

test('ambiguous reservation followed by an unrelated commit must never append the same UUID twice', async () => {
  const store=memory();
  let puts=0,provider=0;
  const budget=createCreditBudget({store:{read:store.read,compareAndSwap:async(revision,next)=>{
    puts++;
    // Another writer committed after our PUT, while the error response was in flight.
    await store.compareAndSwap(revision,{...next, concurrent:true});
    return false;
  }},policy,clock:()=>now,request:async()=>{ provider++;return successful(); }});
  await assert.rejects(budget(url,init()),/reservation-contention/);
  assert.equal(puts,1);
  assert.equal(provider,0);
  assert.equal(store.state.reservations.length,1);
  assert.equal(store.state.reservations[0].status,'reserved');
  assert.equal(store.state.concurrent,true);
});

import { reconcileUsageReceipts } from './reconcile-credit-receipts.mjs';

test('late usage is reconciled once against the original reservation without releasing ambiguous holds', () => {
  const ledger = { version: 1, creditPeriod: configured.periodId, pausedUntil: now,
    reservations: ['a','b'].map(id => ({ id, model:'gpt-6.2-sol', at: now - 86400000, count:1, usd:1,
      creditPeriod: configured.periodId, status:'reserved' })) };
  const entry = { reservationId:'a', model:'gpt-6.2-sol', reservedAt: now - 86400000, creditPeriod: configured.periodId,
    providerReceiptId:'test_receipt', usage: receipt };
  const provider = {...configured, mode:'provider-enforced'};
  const after = reconcileUsageReceipts(ledger, [entry], provider);
  assert.equal(ledger.reservations[0].status,'reserved');
  assert.equal(after.reservations[0].status,'settled');
  assert.equal(after.reservations[0].usd,meteredUsageUsd(entry.model,20,5));
  assert.equal(after.pausedUntil,now);
  assert.deepEqual(reconcileUsageReceipts(after, [entry], provider),after);
  for (const patch of [{reservationId:'b'}, {reservedAt:0}, {usage:{}}, {providerReceiptId:'new-id'}])
    assert.throws(()=>reconcileUsageReceipts(after,[{...entry,...patch}],provider),/receipt/);
});
