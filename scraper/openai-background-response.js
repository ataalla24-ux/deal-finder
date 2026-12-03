import { setTimeout as waitForDelay } from 'node:timers/promises';
import { retryAfterAt } from './source-http-policy.js';

export const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';
export const OPENAI_BACKGROUND_TIMEOUT_MS = 8 * 60_000;
export const OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS = 15 * 60_000;
const HTTP_TIMEOUT_MS = 30_000;
const CANCEL_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 8_000;
const MAX_POLLS = 60;
const PENDING = new Set(['queued', 'in_progress']);
const TERMINAL = new Set(['completed', 'incomplete', 'failed', 'cancelled']);
const RESPONSE_ID = /^resp_[A-Za-z0-9]{1,128}$/;
// Only documented enum values may leave the provider boundary. Never expose
// response IDs, free-form messages, partial output or unknown provider values.
const INCOMPLETE_REASONS = new Set(['max_output_tokens', 'max_messages', 'content_filter', 'steered']);
const TERMINAL_ERROR_CODES = new Set(['server_error', 'rate_limit_exceeded', 'invalid_prompt',
  'data_residency_mismatch', 'bio_policy', 'misalignment_policy_violation', 'vector_store_timeout',
  'invalid_image', 'invalid_image_format', 'invalid_base64_image', 'invalid_image_url', 'image_too_large',
  'image_too_small', 'image_parse_error', 'image_content_policy_violation', 'invalid_image_mode',
  'image_file_too_large', 'unsupported_image_media_type', 'empty_image_file', 'failed_to_download_image', 'image_file_not_found']);

function terminalDiagnostics(payload, { earlyWakeCount = 0, localCancellationReason } = {}) {
  return {
    status: payload.status,
    incompleteReason: payload.status === 'incomplete'
      ? INCOMPLETE_REASONS.has(payload.incomplete_details?.reason) ? payload.incomplete_details.reason : 'unclassified'
      : null,
    errorCode: payload.error
      ? TERMINAL_ERROR_CODES.has(payload.error.code) ? payload.error.code : 'unclassified'
      : null,
    ...(payload.status === 'cancelled' || localCancellationReason ? {
      cancellationOrigin: localCancellationReason ? 'local-cleanup' : 'provider-terminal',
      ...(localCancellationReason ? { localCancellationReason } : {}),
    } : {}),
    ...(earlyWakeCount > 0 ? { earlyWakeCount } : {}),
  };
}

export class OpenAiBackgroundFailure extends Error {}

// These are local waiting profiles, not changes to provider request or token
// limits. The slower live review polls less often under the same GET ceiling.
export function openAiBackgroundWaitSettings(profile = 'default') {
  if (profile === 'default') return { timeoutMs: OPENAI_BACKGROUND_TIMEOUT_MS, pollIntervalMs: POLL_INTERVAL_MS };
  if (profile === 'live-review') return { timeoutMs: OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS, pollIntervalMs: 15_000 };
  throw new OpenAiBackgroundFailure('background-wait-profile-invalid');
}

function validateResponse(payload, model, identity) {
  if (typeof payload?.id !== 'string' || !RESPONSE_ID.test(payload.id)
    || identity && (payload.id !== identity.id || payload.model !== identity.model)) {
    throw new OpenAiBackgroundFailure('background-response-invalid');
  }
  const returnedModel = payload.model;
  const matchesModel = returnedModel === model || typeof returnedModel === 'string'
    && returnedModel.startsWith(model + '-') && /^\d{4}-\d{2}-\d{2}$/.test(returnedModel.slice(model.length + 1));
  if (!matchesModel) throw new OpenAiBackgroundFailure('background-response-invalid');
  if (!PENDING.has(payload.status) && !TERMINAL.has(payload.status)) {
    throw new OpenAiBackgroundFailure('background-response-invalid');
  }
  return { id: payload.id, model: returnedModel };
}

function responseHeaders(headers) {
  const source = new Headers(headers);
  const control = new Headers();
  for (const name of ['authorization', 'openai-organization', 'openai-project']) {
    if (source.has(name)) control.set(name, source.get(name));
  }
  return control;
}

function completeTextOutput(output) {
  if (!Array.isArray(output) || output.some(item => !item || typeof item !== 'object'
    || Object.hasOwn(item, 'status') && item.status !== 'completed')) return false;
  const messages = output.filter(item => item.type === 'message');
  return messages.every(message => (message.role === undefined || message.role === 'assistant')
    && Array.isArray(message.content)
    && message.content.every(part => part?.type === 'output_text' && typeof part.text === 'string'))
    && messages.some(message => message.content.some(part => part.text.trim()));
}

export async function readOpenAiBackgroundResponse(init, {
  model, request, clock, deadline, grantEndsAt, recordProviderWait,
  backgroundWaitProfile = 'default',
  sleep = (ms, signal) => waitForDelay(ms, undefined, { signal }),
}) {
  const { pollIntervalMs } = openAiBackgroundWaitSettings(backgroundWaitProfile);
  const totalSignal = AbortSignal.timeout(Math.max(1, Math.ceil(deadline - clock())));
  const signal = init.signal ? AbortSignal.any([init.signal, totalSignal]) : totalSignal;
  const headers = responseHeaders(init.headers);
  let identity;
  let nextPollAt = 0;
  let providerWaitUntil = 0;
  let earlyWakeCount = 0;
  const outOfTime = () => clock() >= deadline || signal.aborted;
  const send = async (url, options) => {
    const timeout = AbortSignal.timeout(Math.max(1, Math.min(HTTP_TIMEOUT_MS, Math.ceil(deadline - clock()))));
    return request(url, { ...options, redirect: 'error', signal: AbortSignal.any([signal, timeout]) });
  };
  const read = async response => ({ response, payload: await response.json().catch(() => null) });
  const result = (response, payload) => {
    const diagnostics = terminalDiagnostics(payload, { earlyWakeCount });
    let reason = '';
    if (outOfTime()) reason = 'background-timeout';
    else if (diagnostics.status === 'incomplete' && diagnostics.incompleteReason === 'max_output_tokens') {
      reason = 'background-incomplete-max-output-tokens';
    }
    else if (payload.status !== 'completed') reason = 'background-response-unavailable';
    else if (!completeTextOutput(payload.output)) reason = 'background-response-invalid';
    return { response, payload, reason, diagnostics };
  };

  async function cancel(reason) {
    // A provider hold may outlive the run. Do not send even a control request
    // during such a hold or after the grant boundary.
    const cancelTime = Math.min(CANCEL_TIMEOUT_MS, grantEndsAt - clock());
    const localCancellationReason = reason === 'background-timeout'
      ? init.signal?.aborted && clock() < deadline ? 'caller-abort' : 'deadline'
      : 'poll-limit';
    if (identity && providerWaitUntil <= clock() && cancelTime > 0) {
      try {
        const response = await request(OPENAI_RESPONSES_URL + '/' + identity.id + '/cancel', {
          method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(Math.ceil(cancelTime)),
        });
        const { payload } = await read(response);
        if (response.ok && TERMINAL.has(payload?.status)) {
          validateResponse(payload, model, identity);
          return { response, payload, reason,
            diagnostics: terminalDiagnostics(payload, { earlyWakeCount, localCancellationReason }) };
        }
      } catch { /* cleanup is best effort and never enables another generation */ }
    }
    throw new OpenAiBackgroundFailure(reason);
  }

  if (outOfTime()) throw new OpenAiBackgroundFailure('background-timeout');
  try {
    // The sole request that can start a generation.
    const initial = await read(await send(OPENAI_RESPONSES_URL, init));
    if (!initial.response.ok) return { ...initial, payload: initial.payload || {}, reason: '' };
    if (!initial.payload && outOfTime()) throw new OpenAiBackgroundFailure('background-timeout');
    identity = validateResponse(initial.payload, model);
    if (TERMINAL.has(initial.payload.status)) return result(initial.response, initial.payload);
    nextPollAt = clock() + pollIntervalMs;

    const route = OPENAI_RESPONSES_URL + '/' + identity.id;
    for (let polls = 0; polls < MAX_POLLS;) {
      if (outOfTime()) break;
      // Timers can wake slightly early. Wait out the remaining interval instead
      // of cancelling a valid running response or polling before Retry-After.
      // Only actual status GETs consume the existing sixty-request allowance.
      while (!outOfTime() && clock() < nextPollAt) {
        await sleep(Math.max(1, Math.ceil(Math.min(nextPollAt, deadline) - clock())), signal);
        if (!outOfTime() && clock() < nextPollAt) earlyWakeCount = Math.min(1_000_000, earlyWakeCount + 1);
      }
      if (outOfTime()) break;
      polls += 1;
      const response = await send(route, { method: 'GET', headers });
      nextPollAt = clock() + pollIntervalMs;
      if (response.status === 429) {
        const retryAt = Date.parse(retryAfterAt(response.headers.get('retry-after'), new Date(clock())));
        providerWaitUntil = Number.isFinite(retryAt) ? retryAt : 0;
        nextPollAt = Math.max(nextPollAt, providerWaitUntil);
        await response.body?.cancel().catch(() => {});
        if (providerWaitUntil) await recordProviderWait(providerWaitUntil);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return { response, payload: {}, reason: 'background-response-unavailable' };
      }
      const { payload } = await read(response);
      if (!payload && outOfTime()) break;
      validateResponse(payload, model, identity);
      if (TERMINAL.has(payload.status)) return result(response, payload);
    }
  } catch (error) {
    if (!outOfTime()) {
      if (error instanceof OpenAiBackgroundFailure) throw error;
      throw new OpenAiBackgroundFailure('background-response-unavailable');
    }
  }
  return cancel(outOfTime() ? 'background-timeout' : 'background-response-unavailable');
}
