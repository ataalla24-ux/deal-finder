import assert from 'node:assert/strict';
import test from 'node:test';
import { readOpenAiBackgroundResponse, OPENAI_RESPONSES_URL,
  OPENAI_BACKGROUND_TIMEOUT_MS, OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS } from '../scraper/openai-background-response.js';

const base = Date.parse('2026-12-04T00:00:00Z');
const model = 'gpt-6.2-sol';
const payload = (status = 'in_progress', extra = {}) => ({ id: 'resp_pollwaitfixture', model, status,
  ...(status === 'completed' ? { output: [{ type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: '{"reviews":[]}' }] }] } : {}), ...extra });

async function exercise({ profile = 'live-review', deadlineMs = 900000, grantMs = Infinity,
  initial = payload(), get = () => Response.json(payload('completed')), sleep, callerSignal,
  cancelPayload = payload('cancelled') } = {}) {
  let time = base, gets = 0;
  const requests = [], sleeps = [], holds = [];
  const clock = () => time;
  const advance = ms => { time += ms; };
  const request = async (url, init) => {
    const row = { path: new URL(url).pathname, method: init.method, at: time - base,
      signalAborted: init.signal?.aborted === true };
    requests.push(row);
    if (row.path.endsWith('/cancel')) return Response.json(cancelPayload);
    if (init.method === 'POST') return Response.json(initial);
    gets++;
    return get(gets, time - base, advance);
  };
  let result, error;
  try {
    result = await readOpenAiBackgroundResponse({ method: 'POST', headers: {}, body: '{}', signal: callerSignal }, {
      model, request, clock, deadline: base + deadlineMs, grantEndsAt: base + grantMs,
      backgroundWaitProfile: profile, recordProviderWait: async at => { holds.push(at - base); },
      sleep: async (ms, signal) => {
        sleeps.push({ ms, at: time - base });
        if (sleep) await sleep(ms, advance, signal);
        else advance(ms);
      },
    });
  } catch (caught) { error = caught; }
  return { result, error, requests, sleeps, holds, gets, elapsed: time - base };
}
const slightlyEarly = (ms, advance) => advance(Math.max(1, ms - 1));
const generations = run => run.requests.filter(x => x.method === 'POST' && !x.path.endsWith('/cancel'));
const cancellations = run => run.requests.filter(x => x.path.endsWith('/cancel'));

test('one-millisecond early wake waits the remainder and completes without cancellation', async () => {
  const run = await exercise({ sleep: slightlyEarly });
  assert.ifError(run.error);
  assert.equal(run.result.reason, '');
  assert.equal(run.result.payload.status, 'completed');
  assert.deepEqual(run.sleeps.map(x => x.ms), [15000, 1]);
  assert.equal(run.gets, 1);
  assert.equal(run.requests.find(x => x.method === 'GET').at, 15000);
  assert.equal(generations(run).length, 1);
  assert.equal(cancellations(run).length, 0);
  assert.equal(run.result.diagnostics.earlyWakeCount, 1);
});

test('repeated early wakes do not consume status GET slots or create extra generations', async () => {
  const run = await exercise({ sleep: slightlyEarly,
    get: number => Response.json(payload(number === 38 ? 'completed' : 'in_progress')) });
  assert.ifError(run.error);
  assert.equal(run.result.reason, '');
  assert.equal(run.elapsed, 570000, 'a successful response after the old eight-minute boundary remains valid');
  assert.equal(run.gets, 38);
  assert.equal(run.sleeps.length, 76);
  assert.equal(run.result.diagnostics.earlyWakeCount, 38);
  assert.equal(generations(run).length, 1);
  assert.equal(cancellations(run).length, 0);
});

test('provider Retry-After is fully respected even when the wait wakes early', async () => {
  const run = await exercise({ sleep: slightlyEarly,
    get: number => number === 1 ? new Response('', { status: 429, headers: { 'retry-after': '20' } })
      : Response.json(payload('completed')) });
  assert.ifError(run.error);
  assert.deepEqual(run.holds, [35000]);
  assert.deepEqual(run.requests.filter(x => x.method === 'GET').map(x => x.at), [15000, 35000]);
  assert.equal(run.result.diagnostics.earlyWakeCount, 2);
  assert.equal(cancellations(run).length, 0);
});

test('a provider hold beyond the deadline forbids another GET and cleanup cancellation', async () => {
  const run = await exercise({ sleep: slightlyEarly,
    get: () => new Response('', { status: 429, headers: { 'retry-after': '3600' } }) });
  assert.equal(run.error?.message, 'background-timeout');
  assert.equal(run.elapsed, 900000);
  assert.equal(run.gets, 1);
  assert.equal(cancellations(run).length, 0);
  assert.equal(generations(run).length, 1);
});

test('the default profile retains eight-second polling and its eight-minute deadline', async () => {
  const run = await exercise({ profile: 'default', deadlineMs: OPENAI_BACKGROUND_TIMEOUT_MS,
    sleep: slightlyEarly, get: () => Response.json(payload()) });
  assert.ifError(run.error);
  assert.equal(run.result.reason, 'background-timeout');
  assert.equal(run.elapsed, 480000);
  assert.equal(run.requests.find(x => x.method === 'GET').at, 8000);
  assert.equal(run.gets, 59);
  assert.equal(cancellations(run).length, 1);
  assert.equal(run.result.diagnostics.cancellationOrigin, 'local-cleanup');
  assert.equal(run.result.diagnostics.localCancellationReason, 'deadline');
});

test('live deadline remains fifteen minutes with bounded HTTP requests and five-second cleanup', async () => {
  const observedTimeouts = [], original = AbortSignal.timeout;
  AbortSignal.timeout = ms => { observedTimeouts.push(ms); return original(ms); };
  let run;
  try {
    run = await exercise({ deadlineMs: OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS,
      sleep: slightlyEarly, get: () => Response.json(payload()) });
  } finally { AbortSignal.timeout = original; }
  assert.ifError(run.error);
  assert.equal(run.elapsed, 900000);
  assert.equal(run.gets, 59);
  assert.equal(generations(run).length, 1);
  assert.equal(cancellations(run).length, 1);
  assert.equal(run.result.diagnostics.localCancellationReason, 'deadline');
  assert.equal(observedTimeouts[0], 900000);
  assert.ok(observedTimeouts.slice(1, -1).every(ms => ms > 0 && ms <= 30000));
  assert.equal(observedTimeouts.at(-1), 5000);
  assert.ok(run.requests.every(x => !x.signalAborted));
});

test('sixty actual GETs remain the ceiling even with many local timer wakes', async () => {
  const run = await exercise({ deadlineMs: 1000000, sleep: slightlyEarly,
    get: () => Response.json(payload()) });
  assert.ifError(run.error);
  assert.equal(run.gets, 60);
  assert.equal(run.sleeps.length, 120);
  assert.equal(run.result.reason, 'background-response-unavailable');
  assert.equal(run.result.diagnostics.localCancellationReason, 'poll-limit');
  assert.equal(generations(run).length, 1);
  assert.equal(cancellations(run).length, 1);
});

test('caller cancellation still stops before polling and cleanup uses its own live signal', async () => {
  const controller = new AbortController();
  const run = await exercise({ callerSignal: controller.signal,
    sleep: async (ms, advance) => { advance(100); controller.abort(); } });
  assert.ifError(run.error);
  assert.equal(run.result.reason, 'background-timeout');
  assert.equal(run.gets, 0);
  assert.equal(cancellations(run).length, 1);
  assert.equal(cancellations(run)[0].signalAborted, false);
  assert.equal(run.result.diagnostics.localCancellationReason, 'caller-abort');
});

test('provider-terminal cancellation is distinguished from local cleanup without inventing its initiator', async () => {
  const run = await exercise({ initial: payload('cancelled') });
  assert.ifError(run.error);
  assert.equal(run.result.reason, 'background-response-unavailable');
  assert.equal(run.result.diagnostics.cancellationOrigin, 'provider-terminal');
  assert.equal(run.result.diagnostics.localCancellationReason, undefined);
  assert.equal(run.result.diagnostics.earlyWakeCount, undefined);
  assert.equal(cancellations(run).length, 0);
  assert.equal(run.gets, 0);
});

test('terminal output-limit diagnostics survive an early wake with no sensitive payload fields', async () => {
  const run = await exercise({ sleep: slightlyEarly,
    get: () => Response.json(payload('incomplete', { incomplete_details: { reason: 'max_output_tokens' },
      error: { code: 'unknown-secret-code', message: 'private-provider-message' } })) });
  assert.ifError(run.error);
  assert.equal(run.result.reason, 'background-incomplete-max-output-tokens');
  assert.deepEqual(run.result.diagnostics, { status: 'incomplete', incompleteReason: 'max_output_tokens',
    errorCode: 'unclassified', earlyWakeCount: 1 });
  assert.equal(cancellations(run).length, 0);
  assert.ok(!JSON.stringify(run.result.diagnostics).includes('private-provider-message'));
  assert.ok(!JSON.stringify(run.result.diagnostics).includes('resp_'));
});

test('cleanup never crosses the funding boundary', async () => {
  const run = await exercise({ deadlineMs: 30000, grantMs: 30000, sleep: slightlyEarly,
    get: () => Response.json(payload()) });
  assert.equal(run.error?.message, 'background-timeout');
  assert.equal(run.elapsed, 30000);
  assert.equal(run.gets, 1);
  assert.equal(cancellations(run).length, 0);
});

test('invalid wait profiles remain rejected before any request', async () => {
  const run = await exercise({ profile: 'unbounded' });
  assert.equal(run.error?.message, 'background-wait-profile-invalid');
  assert.deepEqual(run.requests, []);
  assert.equal(OPENAI_RESPONSES_URL, 'https://api.openai.com/v1/responses');
});
