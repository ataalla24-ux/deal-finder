import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { githubQuotaStore } from './instagram-shared-quota.js';
import { retryAfterAt } from './source-http-policy.js';
import {
  OPENAI_BACKGROUND_TIMEOUT_MS,
  OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS,
  OPENAI_RESPONSES_URL,
  OpenAiBackgroundFailure,
  openAiBackgroundWaitSettings,
  readOpenAiBackgroundResponse,
} from './openai-background-response.js';

export { OPENAI_BACKGROUND_TIMEOUT_MS, OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS };

const DAY = 86400000;
// Additional ceiling for the automatic photo fallback only. All three stages
// share the same rolling allowance, including in-flight and ambiguous calls.
const PHOTO_WINDOW_MS = 30 * DAY;
const PHOTO_WINDOW_USD = 25;
const ASTRA = 'gpt-6.2-astra';
const SOL = 'gpt-6.2-sol';
const ASTRA_PROFILE = 'astra-deal-enrichment';
const CHAT = 'https://api.openai.com/v1/chat/completions';
const RESPONSES = OPENAI_RESPONSES_URL;
export const LIVE_DEAL_REVIEW_EXECUTION_PROFILE = 'live-deal-review';
export const INSTAGRAM_EVALUATION_EXECUTION_PROFILE = 'instagram-evaluation';
export const DEAL_IMAGE_GENERATION_URL = 'https://api.openai.com/v1/images/generations';
export const DEAL_IMAGE_GENERATION_MODEL = 'gpt-image-2.6-sunburst';
export const OPENAI_MODEL_TIMEOUT_MS = 110000;
export const OPENAI_IMAGE_TIMEOUT_MS = 300000;
const RATES = {
  // Price all input at the maximum 30-minute cache-write rate for Standard requests.
  [SOL]: [2.5, 10],
  [ASTRA]: [10, 40],
};
const MAX_TEXT_BYTES = 80000;
const TEXT_TOKEN_OVERHEAD = 1024;
const MAX_OUTPUT_TOKENS = 8192;
// Pro reports aggregated work. One 8192-output request metered 9891 output
// tokens and 4585 more input tokens than its previous reservation. These
// buffers cover that receipt; a larger future overrun is still settled and held.
const PRO_INPUT_HEADROOM = 8192;
const RESERVED_OUTPUT_TOKENS = MAX_OUTPUT_TOKENS + 2048;
const SAFE_ERRORS = ['insufficient_quota', 'credit_balance_exhausted', 'billing_hard_limit_reached', 'billing_not_active',
  'organization_spend_limit_exceeded', 'project_spend_limit_exceeded', 'organization_usage_limit_exceeded',
  'usage_limit_reached', 'rate_limit_exceeded', 'rate_limit_error', 'slow_down', 'invalid_api_key', 'model_not_found',
  'invalid_request_error', 'invalid_value', 'unsupported_parameter', 'unsupported_value', 'invalid_image', 'invalid_json_schema'];
const SAFE_PARAMETERS = ['model', 'reasoning_effort', 'reasoning.effort', 'reasoning.mode', 'service_tier', 'response_format',
  'text.format', 'max_completion_tokens', 'max_output_tokens', 'messages', 'input', 'prompt_cache_options'];
// These fields are generated locally. Provider bodies, URLs and exception messages
// never enter the review report.
export class AiCreditDeferred extends Error {
  constructor(reason, phase = 'admission') {
    super(`AI free-credit budget deferred: ${reason}`);
    this.code = 'free_credit_budget_deferred';
    this.budgetReason = reason;
    this.phase = phase;
    this.haltBatch = true;
    this.retryAfterMs = 3600000;
  }
}
const paused = (reason, phase) => new AiCreditDeferred(reason, phase);
// Preserve the failure boundary without forwarding exception text, URLs,
// request/response bodies or authentication data to the collector.
function storageDeferred(error, action) {
  const deferred = paused('shared-storage-unavailable');
  const detail = error?.storage;
  const operation = ['read-branch', 'read-state', 'read-state-blob', 'read-main',
    'read-initial-state', 'create-branch', 'write-state', 'reconcile-write'].includes(detail?.operation)
    ? detail.operation : action;
  const status = detail?.httpStatus;
  const readReason = ['read-state','read-state-blob'].includes(operation)
    && ['timeout','transport','invalid-response','invalid-data'].includes(detail?.reason) ? '-' + detail.reason : '';
  deferred.storageCode = operation + (detail?.rateLimited === true ? '-rate-limit'
    : Number.isInteger(status) && status >= 400 && status < 600 ? `-http-${status}` : readReason);
  return deferred;
}
// The lighter setting is scoped to the live background review and the two
// Instagram evaluation schemas. Admission and token limits stay shared.
export function executionProfileSettings(executionProfile = 'default') {
  if (executionProfile === 'default') return { executionProfile, reasoningEffort: 'max', reasoningMode: 'pro' };
  if (executionProfile === LIVE_DEAL_REVIEW_EXECUTION_PROFILE || executionProfile === INSTAGRAM_EVALUATION_EXECUTION_PROFILE) {
    return { executionProfile, reasoningEffort: 'medium', reasoningMode: 'standard' };
  }
  throw paused('execution-profile-invalid');
}
const transportCodes = new Set(['ECONNRESET','ECONNREFUSED','ENOTFOUND','EAI_AGAIN','ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET','AbortError','TimeoutError']);
const money = value => Math.ceil(value * 1000000) / 1000000;
export function safeProviderErrorCode(payload) {
  return [payload?.error?.code, payload?.error?.type].find(value => SAFE_ERRORS.includes(value)) || 'unclassified';
}
function safeResponse(response, payload) {
  if (response.ok) return response;
  const code = safeProviderErrorCode(payload);
  return new Response(JSON.stringify({ error: { code, type: code, message: 'AI request deferred' } }), {
    status: response.status, headers: { 'content-type': 'application/json',
      ...(response.headers.get('retry-after') ? { 'retry-after': response.headers.get('retry-after') } : {}) },
  });
}

export function loadAiCreditPolicy() {
  try { return JSON.parse(readFileSync(new URL('../reviews/ai-credit-policy.json', import.meta.url), 'utf8')); }
  catch { throw paused('missing-or-invalid-policy'); }
}

export function isAstraEnrichmentActive({ enabled = process.env.FREEFINDER_ASTRA_ENRICHMENT === '1',
  now = Date.now(), policy } = {}) {
  if (!enabled) return false;
  policy ??= loadAiCreditPolicy();
  const profile = policy.astraEnrichment;
  return (profile?.rollingDayLimitUsd === null || profile?.rollingDayLimitUsd > 0)
    && now >= Date.parse(profile.notBefore)
    && (policy.mode === 'provider-enforced' || now + 120000 < Date.parse(policy.expiresAt));
}

export function modelForTask(_task, override) {
  const model = String(override || SOL).trim();
  if (!Object.hasOwn(RATES, model)) throw paused('unpriced-model');
  if (isAstraEnrichmentActive()) return ASTRA;
  return model;
}

export function dealEnrichmentModelTimeoutMs() {
  return OPENAI_MODEL_TIMEOUT_MS;
}

// A confirmed new grant can release completed prior-period spend for its own
// limit. Keep unknown charges and all still-recent usage in the admission checks.
export function creditPeriodExposure(reservations, periodId) {
  return reservations.filter(row => !row.creditPeriod || row.creditPeriod === periodId || row.status !== 'settled');
}

// New reservations hold the full single-call limit for the funding period.
// Within the day they can use the remaining allowance. An unanswered request
// whose provider deadline has passed is conservatively counted in full.
export function dailyCreditExposureUsd(row, now = Date.now()) {
  if (row.status !== 'reserved' || row.dailyAuthorizedUsd === undefined
    || now - row.at >= OPENAI_MODEL_TIMEOUT_MS + 60000) return row.usd;
  return row.dailyAuthorizedUsd;
}

function validDailyLimit(limit, periodLimit) {
  // Only an explicit null disables the daily cap. Keep the shared period cap.
  return limit === null || (Number.isFinite(limit) && limit > 0 && limit <= periodLimit);
}

export function validateCreditPolicy(policy, now = Date.now()) {
  const start = Date.parse(policy?.notBefore), end = Date.parse(policy?.expiresAt);
  const guard = policy?.providerGuard;
  const astra = policy?.astraEnrichment;
  const localLimits = policy?.mode === 'free-credit-only';
  if (policy?.version !== 1 || !['free-credit-only', 'provider-enforced'].includes(policy.mode) || !policy.periodId
    || policy.paidFallback !== false || policy.automaticRenewalAssumed !== false
    || !Number.isFinite(start) || !Number.isFinite(end) || start >= end
    || (localLimits && (now < start || now + 120000 >= end))
    || end - start > 32 * DAY
    || (policy.rolloverFrom !== undefined
      && (typeof policy.rolloverFrom !== 'string' || !policy.rolloverFrom || policy.rolloverFrom === policy.periodId))
    || guard?.enforced !== true || guard.scope !== 'organization'
    || guard.autoReload !== false || guard.paidBalanceAvailable !== false
    || !Number.isFinite(Date.parse(guard.verifiedAt)) || Date.parse(guard.verifiedAt) > now
    || !Number.isFinite(guard.monthlyLimitUsd) || guard.monthlyLimitUsd <= 0
    || (astra !== undefined && (!Number.isFinite(Date.parse(astra?.notBefore))
      || Date.parse(astra.notBefore) < start || Date.parse(astra.notBefore) >= end))) {
    throw paused('unverified-expired-or-unsafe-credit-policy');
  }
  const dollarCaps = [policy.periodLimitUsd, policy.requestLimitUsd];
  const dailyCaps = [policy.rollingDayLimitUsd, ...(astra ? [astra.rollingDayLimitUsd] : [])];
  const validCaps = localLimits
    ? dollarCaps.every(value => Number.isFinite(value) && value > 0)
      && policy.periodLimitUsd <= guard.monthlyLimitUsd
      && dailyCaps.every(value => validDailyLimit(value, policy.periodLimitUsd))
    : [...dollarCaps, ...dailyCaps].every(value => value === null);
  if (!validCaps) throw paused('unverified-expired-or-unsafe-credit-policy');
  return policy;
}

function prepareImageGenerationRequest(init) {
  let body;
  try { body = JSON.parse(init.body); } catch { throw paused('invalid-request'); }
  const fixed = { model: DEAL_IMAGE_GENERATION_MODEL, n: 1, size: '1536x1024', quality: 'high',
    complexity: 'high', output_format: 'jpeg', output_compression: 95, moderation: 'auto' };
  if (init.method !== 'POST' || !body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(key => key !== 'prompt' && !Object.hasOwn(fixed,key))
    || Object.entries(fixed).some(([key,value]) => body[key] !== value)) {
    throw paused('unbounded-or-unpriced-image-request');
  }
  if (typeof body.prompt !== 'string' || !body.prompt.trim()
    || Buffer.byteLength(body.prompt,'utf8') > 8000) throw paused('image-prompt-limit');
  // Retain the conservative estimate for this fixed one-image request until
  // its actual text/image token receipt settles the shared ledger.
  return { init: {...init,body:JSON.stringify(body)}, model:DEAL_IMAGE_GENERATION_MODEL,
    modality:'image', reservedUsd:1 };
}

export function prepareBudgetedRequest(url, init, { background = false, backgroundInput = background,
  executionProfile = 'default' } = {}) {
  const execution = executionProfileSettings(executionProfile);
  if (String(url) === DEAL_IMAGE_GENERATION_URL) {
    if (executionProfile !== 'default') throw paused('execution-profile-outside-scope');
    return prepareImageGenerationRequest(init);
  }
  if (![CHAT, RESPONSES].includes(String(url))) throw paused('unsupported-endpoint');
  let body;
  try { body = JSON.parse(init.body); } catch { throw paused('invalid-request'); }
  if (executionProfile === LIVE_DEAL_REVIEW_EXECUTION_PROFILE
    && (body?.model !== SOL || backgroundInput !== true || init.method !== 'POST'
      || String(url) === RESPONSES && background !== true)) {
    throw paused('execution-profile-outside-scope');
  }
  if (executionProfile === INSTAGRAM_EVALUATION_EXECUTION_PROFILE) {
    const format = body?.text?.format;
    const textScreen = format?.name === 'instagram_text_screen' && typeof body.input === 'string';
    // The image classifier shares its response schema with TikTok.
    const media = format?.name === 'social_media_deal_evidence' && Array.isArray(body.input)
      && typeof body.instructions === 'string'
      && body.instructions.startsWith('Classify public Instagram evidence for a Vienna deal-review queue.');
    if (String(url) !== RESPONSES || init.method !== 'POST' || body?.model !== SOL || background || backgroundInput
      || format?.type !== 'json_schema' || format.strict !== true || format.schema?.type !== 'object'
      || !(textScreen || media)) throw paused('execution-profile-outside-scope');
  }
  if (!body || !Object.hasOwn(RATES, body.model) || body.tools?.length || body.functions?.length
    || body.function_call || body.previous_response_id || body.conversation || body.background || body.stream
    || Object.hasOwn(body, 'background_options')
    || backgroundInput && ['background', 'stream', 'tools', 'functions', 'tool_choice'].some(key => Object.hasOwn(body, key))
    || body.n && body.n !== 1 || body.service_tier && body.service_tier !== 'default') throw paused('unbounded-or-unpriced-request');
  const responses = String(url) === RESPONSES;
  const requestedOutput = Number(body.max_output_tokens ?? body.max_completion_tokens ?? body.max_tokens ?? 4096);
  if (!Number.isInteger(requestedOutput) || requestedOutput < 1 || requestedOutput > 8192) throw paused('output-limit');
  // Both models share the upper bound for visible output plus reasoning tokens.
  const outputTokens = MAX_OUTPUT_TOKENS;
  for (const key of ['temperature', 'top_p', 'logprobs', 'top_logprobs', 'prompt_cache_retention', 'prompt_cache_options']) {
    delete body[key];
  }
  if (responses) {
    body.reasoning = { effort: execution.reasoningEffort, mode: execution.reasoningMode };
    body.prompt_cache_options = { ttl: '30m' };
    body.max_output_tokens = outputTokens;
    if (background) {
      body.background = true;
      body.background_options = { completion_window: 'soonest' };
    }
  } else {
    body.reasoning_effort = execution.reasoningEffort;
    delete body.max_tokens;
    body.max_completion_tokens = outputTokens;
  }
  body.store = false;
  body.service_tier = 'default';
  let images = 0;
  const serializedText = JSON.stringify(body, (key, value) => {
    if (value && typeof value === 'object' && ['input_image', 'image_url'].includes(value.type)) {
      images++;
      if (value.type === 'input_image') {
        if (typeof value.image_url !== 'string' || value.file_id) throw paused('unsupported-image-input');
        value.detail = 'high';
      } else {
        if (typeof value.image_url?.url !== 'string') throw paused('unsupported-image-input');
        value.image_url.detail = 'high';
      }
      return '[bounded image]';
    }
    if (value && typeof value === 'object' && /audio|video|file/.test(String(value.type || ''))) throw paused('unsupported-modality');
    return value;
  });
  const bytes = Buffer.byteLength(serializedText, 'utf8');
  if (bytes > MAX_TEXT_BYTES || images > 3 || Buffer.byteLength(init.body, 'utf8') > 20 * 1024 * 1024) throw paused('input-limit');
  // Reserve well above the previous generation's documented high-detail image size.
  // The text and image ceilings keep the request below long-context pricing.
  return { init: { ...init, body: JSON.stringify(body) }, model: body.model, ...execution,
    reservedUsd: reservedRequestUsd(body.model, bytes, images) };
}

function reservedRequestUsd(model, textBytes, images = 0) {
  const input = textBytes + TEXT_TOKEN_OVERHEAD + Math.min(textBytes, PRO_INPUT_HEADROOM) + images * 25000;
  return meteredUsageUsd(model, input, RESERVED_OUTPUT_TOKENS);
}

export function meteredUsageUsd(model, input, output) {
  if (!Object.hasOwn(RATES, model) || !Number.isSafeInteger(input) || input < 0
    || !Number.isSafeInteger(output) || output < 0) return null;
  const [inputRate, outputRate] = RATES[model];
  return money((input * inputRate + output * outputRate) / 1000000);
}


export function meteredImageUsageUsd(usage) {
  const input = usage?.input_tokens, output = usage?.output_tokens, total = usage?.total_tokens;
  const text = usage?.input_tokens_details?.text_tokens, image = usage?.input_tokens_details?.image_tokens;
  if (![input,output,total,text,image].every(value => Number.isSafeInteger(value) && value >= 0)
    || input !== text + image || total !== input + output) return null;
  // Cached input, when present, is conservatively covered by full input rates.
  const microdollars = text * 5 + image * 8 + output * 30;
  return Number.isSafeInteger(microdollars) ? money(microdollars / 1000000) : null;
}

// FreeFinder's existing editors consume Chat Completions output. Responses
// preserves their schemas and enables the same reasoning mode for both models.
function responsesRequest(init) {
  const body = JSON.parse(init.body);
  const input = body.messages.map(({ role, content }) => {
    if (!['system', 'developer', 'user', 'assistant'].includes(role)) throw paused('unsupported-model-input');
    if (typeof content === 'string') return { role, content };
    if (role !== 'user' || !Array.isArray(content)) throw paused('unsupported-model-input');
    return { role, content: content.map(part => {
      if (part.type === 'text') return { type: 'input_text', text: part.text };
      if (part.type === 'image_url') return { type: 'input_image', image_url: part.image_url.url, detail: part.image_url.detail };
      throw paused('unsupported-model-input');
    }) };
  });
  const format = body.response_format;
  let text;
  if (format?.type === 'json_schema') text = { format: { ...format.json_schema, type: 'json_schema' } };
  else if (format?.type === 'json_object') text = { format: { type: 'json_object' } };
  else if (format && format.type !== 'text') throw paused('unsupported-model-output');
  return { ...init, body: JSON.stringify({ model: body.model, input, text, max_output_tokens: body.max_completion_tokens }) };
}

// Admission and offline batch sizing must price the identical Responses body,
// including the serialized prompt/schema and both input-encoding passes.
export function prepareFreeCreditCall(url, init, { background = false, executionProfile = 'default' } = {}) {
  const adaptChat = String(url) === CHAT;
  const providerUrl = adaptChat ? RESPONSES : url;
  if (background && (![CHAT, RESPONSES].includes(String(url)) || init.method !== 'POST')) {
    throw paused('unsupported-background-operation');
  }
  const original = prepareBudgetedRequest(url, init, {
    background: background && !adaptChat, backgroundInput: background, executionProfile,
  });
  const prepared = adaptChat ? prepareBudgetedRequest(providerUrl, responsesRequest(original.init), { background, executionProfile }) : original;
  return { ...prepared, adaptChat, providerUrl };
}

function asChatResponse(response, result) {
  const content = (result.output || []).flatMap(item => item.type === 'message' ? item.content || [] : []);
  const refusal = content.some(part => part.type === 'refusal');
  const output = content.filter(part => part.type === 'output_text').map(part => part.text).join('');
  const finish = refusal ? 'content_filter' : result.status === 'completed' && output ? 'stop' : 'length';
  const usage = result.usage;
  return Response.json({ model: result.model, choices: [{ index: 0, finish_reason: finish, message: { content: output } }],
    ...(usage ? { usage: { prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens,
      total_tokens: usage.total_tokens } } : {}) }, { status: response.status });
}

function validPhotoJob(job) {
  return job && typeof job === 'object' && !Array.isArray(job)
    && Object.keys(job).length === 2 && Object.hasOwn(job, 'key') && Object.hasOwn(job, 'stage')
    && typeof job.key === 'string' && /^[a-f0-9]{64}$/.test(job.key)
    && ['brief', 'image', 'review'].includes(job.stage);
}

function bindPhotoJob(job, prepared, imageGenerationKey, background) {
  if (job === undefined) return;
  if (!validPhotoJob(job) || background || prepared.init.method !== 'POST') throw paused('invalid-photo-job');
  const { key, stage } = job;
  if (stage === 'image') {
    if (prepared.modality !== 'image' || key !== imageGenerationKey) throw paused('invalid-photo-job');
  } else {
    const schema = stage === 'brief' ? 'deal_photo_brief' : 'deal_photo_visual_review';
    const format = JSON.parse(prepared.init.body).text?.format;
    if (!prepared.adaptChat || imageGenerationKey !== undefined || format?.type !== 'json_schema'
      || format.name !== schema || format.strict !== true) throw paused('invalid-photo-job');
  }
  // Never store the caller object, the prompt, the deal or provider payload.
  return { key, stage };
}

function admitPhotoJob(reservations, job, at, reservedUsd) {
  const micros = usd => Math.round(usd * 1e6);
  let exposure = micros(reservedUsd), attempts = 0;
  for (const row of reservations) {
    if (row.dealPhotoJob === undefined) continue;
    const prior = row.dealPhotoJob;
    if (!validPhotoJob(prior) || !['reserved', 'settled'].includes(row.status)
      || !(row.usd > 0) || !Number.isSafeInteger(micros(row.usd)) || micros(row.usd) < 1
      || (prior.stage === 'image' && prior.key !== row.imageGenerationKey)) throw paused('invalid-photo-ledger');
    if (row.at > at - PHOTO_WINDOW_MS) exposure += micros(row.usd);
    if (prior.key !== job.key) continue;
    // A lost local cache must not trigger a new brief for an image already sent.
    if (job.stage === 'brief' && prior.stage === 'image') throw paused('image-generation-already-dispatched');
    if (prior.stage !== job.stage) continue;
    // Generation already has the stronger one-dispatch guard. The two
    // structured stages may each recover once after the generator cooldown.
    if (++attempts >= 2) throw paused('photo-stage-exhausted');
    if (row.at + 3600000 > at) throw paused('photo-stage-retry-held');
  }
  if (exposure > micros(PHOTO_WINDOW_USD)) throw paused('photo-rolling-spend-limit');
}

export function createCreditBudget({ store, policy, clock = Date.now, request = fetch, sleep,
  allowAstraEnrichment = false } = {}) {
  let stopped = false;
  const failedOutputLimitRequests = new Set();
  const update = async (transform, { dispatched = false } = {}) => {
    let recoveringCreditRead = false;
    for (let attempt = 0; attempt < 8; attempt++) {
      let snapshot;
      try { snapshot = await store.read({recoveringCreditRead}); } catch (error) {
        // Spend one of the existing eight attempts on a fresh GET. Never
        // replay a provider call or a PUT, or fall back to a cached balance.
        const detail = error?.storage;
        if (attempt < 7 && !recoveringCreditRead && detail?.retryableCreditRead === true
            && !detail.rateLimited && !detail.retryAt && ['read-state','read-state-blob'].includes(detail.operation)) {
          recoveringCreditRead = true;
          const delay = 2000 + Math.floor(Math.random() * 1001);
          await (sleep ? sleep(delay) : new Promise(resolve=>setTimeout(resolve,delay)));
          continue;
        }
        throw storageDeferred(error, 'read');
      }
      const { state, revision } = snapshot;
      if (state.version !== 1 || !Array.isArray(state.reservations) || !Number.isFinite(state.pausedUntil)
        || (!dispatched && state.pausedUntil > clock())) throw paused('storage-or-provider-pause');
      if (!state.creditPeriod && state.reservations.length) throw paused('unattributed-spend');
      if (state.reservations.some(row => !Number.isFinite(row.usd) || row.usd < 0 || !Number.isFinite(row.at)
        || (row.status === 'reserved' && row.dailyAuthorizedUsd !== undefined
          && (!Number.isFinite(row.dailyAuthorizedUsd) || row.dailyAuthorizedUsd <= 0 || row.dailyAuthorizedUsd > row.usd)))) throw paused('invalid-spend-ledger');
      if (state.modelPausedUntil !== undefined && (!state.modelPausedUntil || typeof state.modelPausedUntil !== 'object'
        || Array.isArray(state.modelPausedUntil) || Object.values(state.modelPausedUntil).some(deadline => !Number.isFinite(deadline) || deadline < 0))) {
        throw paused('invalid-spend-ledger');
      }
      let { reservations } = state;
      if (state.creditPeriod && state.creditPeriod !== policy.periodId) {
        const start = Date.parse(policy.notBefore);
        if (state.creditPeriod !== policy.rolloverFrom
          || reservations.some(row => !Number.isFinite(row.expiresAt) || row.expiresAt > start || row.at >= start)) {
          throw paused('new-grant-requires-explicit-reset');
        }
        reservations = reservations.map(row => row.creditPeriod ? row : { ...row, creditPeriod: state.creditPeriod });
      }
      const next = transform({ ...state, reservations, creditPeriod: policy.periodId });
      try { if (await store.compareAndSwap(revision, next)) return; }
      catch (error) { throw storageDeferred(error, 'write'); }
    }
    throw paused('reservation-contention');
  };
  return async (url, init, { preserveDealCorrectionCapacity = false, imageGenerationKey, dealPhotoJob, background = false,
    allowIncompleteBatchContinuation = false, backgroundWaitProfile = 'default', executionProfile = 'default' } = {}) => {
    if (stopped) throw paused('runner-paused');
    validateCreditPolicy(policy, clock());
    background = background === true;
    let backgroundWait;
    try { backgroundWait = openAiBackgroundWaitSettings(backgroundWaitProfile); }
    catch { throw paused('background-wait-profile-invalid'); }
    if (!background && backgroundWaitProfile !== 'default') throw paused('background-wait-profile-invalid');
    const localLimits = policy.mode === 'free-credit-only';
    // In provider-enforced mode the prior grant dates identify ledger entries.
    // They are not assumptions about the active balance or a dispatch deadline.
    const fundingPeriodEnd = Date.parse(policy.expiresAt);
    const grantEndsAt = localLimits ? fundingPeriodEnd : Infinity;
    const deadline = background ? clock() + backgroundWait.timeoutMs : 0;
    if (background && deadline >= grantEndsAt) throw paused('background-period-ending');
    // Retain the owner's organization guard. The ledger contains gross
    // estimates, not provider charges net of subscriptions and credits.
    if (executionProfile === INSTAGRAM_EVALUATION_EXECUTION_PROFILE
      && policy.providerGuard.monthlyLimitUsd > 100) throw paused('instagram-provider-limit-invalid');
    const prepared = prepareFreeCreditCall(url, init, { background, executionProfile });
    const requestFingerprint = background
      ? createHash('sha256').update(prepared.init.body).digest('hex') : null;
    if (requestFingerprint && failedOutputLimitRequests.has(requestFingerprint)) {
      throw paused('background-output-limit-repeat');
    }
    if (prepared.modality === 'image' && clock() + OPENAI_IMAGE_TIMEOUT_MS >= grantEndsAt) {
      throw paused('image-generation-period-ending');
    }
    if (prepared.modality === 'image' && (typeof imageGenerationKey !== 'string' || !/^[a-f0-9]{64}$/.test(imageGenerationKey))) {
      throw paused('image-generation-key-required');
    }
    const photoJob = bindPhotoJob(dealPhotoJob, prepared, imageGenerationKey, background);
    const astra = prepared.model === ASTRA;
    const profileActive = isAstraEnrichmentActive({ enabled: allowAstraEnrichment, now: clock(), policy });
    if (prepared.modality !== 'image' && astra !== profileActive) throw paused('model-outside-active-profile');
    const { adaptChat, providerUrl } = prepared;
    if (localLimits && prepared.reservedUsd > policy.requestLimitUsd) throw paused('request-cost-limit');
    const id = randomUUID(), at = clock();
    await update(state => {
      // The PUT may have succeeded before a 5xx and a second writer may
      // already have moved the revision. Never reserve this request twice
      // or dispatch on the strength of an ambiguous previous write.
      if (state.reservations.some(row => row.id === id)) throw paused('reservation-contention');
      if (prepared.modality === 'image' && state.reservations.some(row => row.imageGenerationKey === imageGenerationKey)) {
        throw paused('image-generation-already-dispatched');
      }
      if (astra && Number(state.astraPausedUntil) > at) throw paused('astra-provider-pause');
      if (state.modelPausedUntil?.[prepared.model] > at) throw paused('model-provider-pause');
      let reservedUsd = prepared.reservedUsd;
      let dailyAuthorizedUsd;
      if (localLimits) {
        // The legacy grant mode holds the full per-call allowance before dispatch.
        const micros = usd => Math.round(usd * 1e6);
        const periodRows = creditPeriodExposure(state.reservations, policy.periodId);
        const remainingPeriod = micros(policy.periodLimitUsd) - periodRows.reduce((sum,row) => sum + micros(row.usd), 0);
        const dailyRows = state.reservations.filter(row => row.at > at - DAY);
        const remainingDay = (limit, rows) => limit === null ? Infinity
          : micros(limit) - rows.reduce((sum,row) => sum + micros(dailyCreditExposureUsd(row, at)), 0);
        const combinedLimit = policy.astraEnrichment ? policy.astraEnrichment.rollingDayLimitUsd : policy.rollingDayLimitUsd;
        const combined = remainingDay(combinedLimit, dailyRows);
        const dayCapacity = astra ? combined : Math.min(combined,
          remainingDay(policy.rollingDayLimitUsd, dailyRows.filter(row => row.profile !== ASTRA_PROFILE)));
        const ceiling = micros(policy.requestLimitUsd), estimate = micros(prepared.reservedUsd);
        if (remainingPeriod < ceiling || dayCapacity < estimate) throw paused('shared-spend-limit');
        const correction = preserveDealCorrectionCapacity
          ? 2 * Math.min(ceiling, micros(reservedRequestUsd(SOL, MAX_TEXT_BYTES))) : 0;
        if (remainingPeriod - ceiling < correction || dayCapacity - estimate < correction) throw paused('pending-deal-correction-priority');
        dailyAuthorizedUsd = Math.min(ceiling, dayCapacity - correction) / 1e6;
        reservedUsd = policy.requestLimitUsd;
      }
      // Re-evaluate the photo cap on every CAS attempt. The existing provider,
      // credit and correction-priority guards above remain independent.
      if (photoJob) admitPhotoJob(state.reservations, photoJob, at, reservedUsd);
      return { ...state, reservations: [...state.reservations, { id, at, usd: reservedUsd,
        ...(photoJob ? { dealPhotoJob: photoJob } : {}),
        estimatedUsd: prepared.reservedUsd, ...(localLimits ? { dailyAuthorizedUsd } : {}), creditPeriod: policy.periodId,
        model: prepared.model,
        ...(prepared.modality === 'image'
          ? {modality:'image',profile:'deal-image-generation',imageGenerationKey,imageSize:'1536x1024',imageQuality:'high',imageComplexity:'high'}
          : {executionProfile:prepared.executionProfile,reasoningEffort:prepared.reasoningEffort,
            reasoningMode:prepared.reasoningMode,...(astra ? {profile:ASTRA_PROFILE} : {})}),
        count: 1, expiresAt: fundingPeriodEnd, status: 'reserved' }] };
    });
    // Never send an unreserved call, including after slow storage crosses expiry.
    validateCreditPolicy(policy, clock());
    if (prepared.modality === 'image' && clock() + OPENAI_IMAGE_TIMEOUT_MS >= grantEndsAt) {
      throw paused('image-generation-period-ending');
    }
    if (background && clock() + backgroundWait.timeoutMs >= grantEndsAt) throw paused('background-period-ending');
    let response, payload;
    let backgroundReason = '';
    let backgroundDiagnostics;
    let settledWithoutPauseOrOverrun = false;
    let phase = 'provider-transport';
    try {
      if (background) {
        ({ response, payload, reason: backgroundReason, diagnostics: backgroundDiagnostics } = await readOpenAiBackgroundResponse(prepared.init, {
          model: prepared.model, request, clock, deadline, grantEndsAt, sleep, backgroundWaitProfile,
          recordProviderWait: retryAt => update(state => ({
            ...state,
            pausedUntil: Math.max(state.pausedUntil, retryAt),
          }), { dispatched: true }),
        }));
      } else {
        response = await request(providerUrl, { ...prepared.init,
          signal: AbortSignal.any([...(prepared.init.signal ? [prepared.init.signal] : []),
            AbortSignal.timeout(prepared.modality === 'image' ? OPENAI_IMAGE_TIMEOUT_MS : OPENAI_MODEL_TIMEOUT_MS)]) });
        payload = await response.clone().json().catch(() => ({}));
      }
      phase = 'provider-response';
      const codes = [payload.error?.code, payload.error?.type];
      if (!response.ok) console.warn(JSON.stringify({ model: prepared.model, status: response.status,
        code: safeProviderErrorCode(payload),
        parameter: SAFE_PARAMETERS.includes(payload.error?.param) ? payload.error.param : null }));
      const billingFailure = codes.some(code => /quota|billing|credit_balance|spend_limit|usage_limit/.test(String(code || '')));
      const authenticationFailure = response.status === 401 || codes.includes('invalid_api_key');
      const providerRetryAt = response.status === 429
        ? Date.parse(retryAfterAt(response.headers.get('retry-after'), new Date(clock()))) || 0 : 0;
      const providerUnavailable = billingFailure || authenticationFailure || response.status === 403;
      const modelAccessFailure = !response.ok && !billingFailure && !authenticationFailure
        && [400, 403, 404].includes(response.status) && codes.includes('model_not_found');
      if (modelAccessFailure) {
        const until = clock() + 6 * 3600000;
        await update(state => ({ ...state, modelPausedUntil: { ...state.modelPausedUntil,
          [prepared.model]: Math.max(state.modelPausedUntil?.[prepared.model] || 0, until) },
          // Older deployed Astra workers still read this field.
          ...(astra ? { astraPausedUntil: Math.max(state.astraPausedUntil || 0, until) } : {}) }), { dispatched: true });
      } else if (providerUnavailable || providerRetryAt) {
        stopped ||= providerUnavailable;
        const until = Math.max(providerRetryAt, providerUnavailable ? clock() + 6 * 3600000 : 0);
        await update(state => ({ ...state, pausedUntil: Math.max(state.pausedUntil, until) }), { dispatched: true });
      }
      if (response.ok && (background || !billingFailure && !authenticationFailure)) {
        const usage = payload.usage;
        const input = background ? usage?.input_tokens : usage?.input_tokens ?? usage?.prompt_tokens;
        const output = background ? usage?.output_tokens : usage?.output_tokens ?? usage?.completion_tokens;
        const total = usage?.total_tokens;
        // Missing or malformed Instagram receipts must retain the full
        // reservation. In particular, a zero receipt must not free money.
        const instagram = prepared.executionProfile === INSTAGRAM_EVALUATION_EXECUTION_PROFILE;
        const hasUsage = !background && !photoJob && !instagram || [input, output, total].every(Number.isSafeInteger)
          && input >= 0 && output >= 0 && total > 0 && total === input + output
          && (!photoJob && !instagram && payload.status !== 'completed' || input > 0 && output > 0);
        if (background && !hasUsage && !backgroundReason) backgroundReason = 'background-response-invalid';
        const actual = !hasUsage ? null : prepared.modality === 'image'
          ? meteredImageUsageUsd(usage) : meteredUsageUsd(prepared.model, input, output);
        if (actual !== null) {
          const overrun = localLimits && actual > policy.requestLimitUsd;
          if (overrun) stopped = true;
          phase = 'ledger-settlement';
          let settlementHadPause = false;
          await update(state => {
            // Other workers may have paused new spending after this call was sent.
            // Always reconcile its own reservation and preserve any existing hold.
            if (!state.reservations.some(row => row.id === id && row.status === 'reserved')) throw paused('missing-reservation');
            settlementHadPause = state.pausedUntil > clock()
              || state.modelPausedUntil?.[prepared.model] > clock()
              || astra && state.astraPausedUntil > clock();
            return {
              ...state,
              ...(overrun ? { pausedUntil: Math.max(state.pausedUntil, fundingPeriodEnd),
                costOverrun: state.costOverrun || { reservationId: id, model: prepared.model, reservedUsd: policy.requestLimitUsd, actualUsd: actual } } : {}),
              reservations: state.reservations.map(row => row.id === id
                ? { ...row, usd: actual, status: 'settled', inputTokens: input, outputTokens: output,
                  ...(prepared.modality === 'image' ? {inputTextTokens:usage.input_tokens_details.text_tokens,
                    inputImageTokens:usage.input_tokens_details.image_tokens} : {}),
                  ...(overrun ? { reservedUsd: policy.requestLimitUsd } : {}) } : row),
            };
          }, { dispatched: true });
          settledWithoutPauseOrOverrun = !overrun && !settlementHadPause;
        }
      }
      phase = 'provider-response';
      if (!backgroundReason) {
        if (Number.isSafeInteger(backgroundDiagnostics?.earlyWakeCount)
          && backgroundDiagnostics.earlyWakeCount > 0 && backgroundDiagnostics.earlyWakeCount <= 1_000_000) {
          console.info(JSON.stringify({ code: 'background-poll-wait-resumed', model: prepared.model,
            executionProfile: prepared.executionProfile, earlyWakeCount: backgroundDiagnostics.earlyWakeCount }));
        }
        if (background && !adaptChat && response.ok) {
          const { model, status, output, usage } = payload;
          return Response.json({ model, status, output, usage }, { status: response.status });
        }
        return adaptChat && response.ok ? asChatResponse(response, payload) : safeResponse(response, payload);
      }
    } catch (error) {
      stopped = true;
      // Ambiguous failure remains fully charged; never persist credentials or payloads.
      if (error instanceof OpenAiBackgroundFailure) throw paused(error.message, 'provider-response');
      if (phase === 'ledger-settlement' && response?.ok && (adaptChat || background)) throw paused(error instanceof AiCreditDeferred ? error.budgetReason : 'ledger-unavailable', phase);
      if (response?.ok && (adaptChat || background)) throw paused('model-response-unavailable', phase);
      if (response) return safeResponse(response, payload);
      const failure = paused('provider-transport-unavailable', phase);
      const transportCode = [error?.cause?.code, error?.code, error?.name].find(code => transportCodes.has(code));
      if (transportCode) failure.transportCode = transportCode;
      throw failure;
    }
    // This is a known terminal failure, never an inline retry. Only the opted-in
    // live-review caller may advance to different rows after it saves their
    // failed-evidence hold and counts this generation toward its existing cap.
    const continueIndependentBatch = allowIncompleteBatchContinuation === true && background
      && !stopped && response?.ok && !response.headers.has('retry-after')
      && backgroundReason === 'background-incomplete-max-output-tokens'
      && backgroundDiagnostics?.status === 'incomplete'
      && backgroundDiagnostics.incompleteReason === 'max_output_tokens'
      && payload.error == null && settledWithoutPauseOrOverrun;
    if (continueIndependentBatch) failedOutputLimitRequests.add(requestFingerprint);
    else stopped = true;
    const failure = paused(backgroundReason, 'provider-response');
    if (continueIndependentBatch) failure.haltBatch = false;
    if (backgroundDiagnostics) {
      failure.backgroundDiagnostics = backgroundDiagnostics;
      console.warn(JSON.stringify({ model: prepared.model, code: backgroundReason,
        background: backgroundDiagnostics }));
    }
    throw failure;
  };
}

export function createProductionCreditFetch({ allowAstraEnrichment = false } = {}) {
  let store;
  try { store = githubQuotaStore(process.env, globalThis.fetch, {
    branch: 'automation/openai-free-credit-budget', file: 'openai-free-credit-budget.json', initialPauseMs: 0,
  }); } catch { throw paused('shared-github-storage-unavailable'); }
  return createCreditBudget({ store, policy: loadAiCreditPolicy(), allowAstraEnrichment });
}

let productionRequest;
export async function freeCreditOpenAiFetch(url, init, options) {
  productionRequest ??= createProductionCreditFetch({ allowAstraEnrichment: process.env.FREEFINDER_ASTRA_ENRICHMENT === '1' });
  return productionRequest(url, init, options);
}
