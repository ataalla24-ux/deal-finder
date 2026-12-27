import { createHash, randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';

const HOUR = 3600000;
const LEASE = 5 * 60000;
const LIMIT = 150;
const WIEN_COMBINED = 'wien-combined';
const WIEN_COMBINED_RESERVED_SLOTS = 8;
const BRANCH = 'automation/instagram-quota';
const FILE = 'instagram-quota.json';
const MAX_QUOTA_BLOB_BYTES = 8 * 1024 * 1024;
const CREDIT_BRANCH = 'automation/openai-free-credit-budget';
const CREDIT_FILE = 'openai-free-credit-budget.json';
const DEFERRED_GRAPH_TIMEOUT = Symbol('deferredGraphRequestTimeout');
const HASHTAG_ADMISSION = Symbol('hashtagAdmission');
export const supportsHashtagAdmission = fetchImpl => fetchImpl?.[HASHTAG_ADMISSION] === true;

// Keep the admission callback inside the process. It follows all request
// decorators, including fallback fields and pagination, never an HTTP header.
export function withHashtagAdmission(fetchImpl, reserve) {
  return inheritGraphRequestTimeout((input, init, timeout) =>
    fetchImpl(input, { ...init, [HASHTAG_ADMISSION]: reserve }, timeout), fetchImpl);
}

const callerSignal = (input, init) => init && Object.hasOwn(init, 'signal')
  ? init.signal : input?.signal;

function timedRequestInit(input, init, timeoutMs) {
  if (timeoutMs === undefined) return init;
  const external = callerSignal(input, init);
  external?.throwIfAborted();
  const timeout = AbortSignal.timeout(timeoutMs);
  return { ...init, signal: external ? AbortSignal.any([external, timeout]) : timeout };
}

// Only known forwarding decorators inherit this capability. Plain fetch and
// injected transports retain their ordinary two-argument, timed interface.
export function inheritGraphRequestTimeout(wrapper, inner) {
  if (inner?.[DEFERRED_GRAPH_TIMEOUT]) wrapper[DEFERRED_GRAPH_TIMEOUT] = true;
  if (supportsHashtagAdmission(inner)) wrapper[HASHTAG_ADMISSION] = true;
  return wrapper;
}

export async function fetchWithGraphRequestTimeout(fetchImpl, input, init, timeoutMs) {
  callerSignal(input, init)?.throwIfAborted();
  return fetchImpl[DEFERRED_GRAPH_TIMEOUT]
    ? fetchImpl(input, init, timeoutMs)
    : fetchImpl(input, timedRequestInit(input, init, timeoutMs));
}

function abortable(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    // Always observe completion, including an in-flight CAS. Cancellation must
    // never turn a possibly committed reservation into an optimistic refund.
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

const pause = (reason, quotaReason = 'unavailable') => Object.assign(new Error(`Instagram shared quota paused: ${String(reason).replace(/^(?:Instagram shared quota paused: )+/, '')}`), { code: 'SCAN_BUDGET', quotaReason });

// Keep one atomic CAS object. A v1 reader must fail closed instead of seeing
// a partial ledger. The model, provider limits and reservation rows stay v1
// in memory. Never put this envelope on the shared Instagram quota branch.
const creditDigest = bytes => createHash('sha256').update(bytes).digest('hex');
export function encodeCreditLedger(state) {
  const raw = Buffer.from(JSON.stringify(state) + '\n');
  if (state.version !== 1 || !Array.isArray(state.reservations) || !Number.isFinite(state.pausedUntil)
      || raw.length > MAX_QUOTA_BLOB_BYTES) throw pause('invalid credit ledger');
  const serialized = JSON.stringify({ version: 2, codec: 'gzip', bytes: raw.length,
    sha256: creditDigest(raw), payload: gzipSync(raw).toString('base64') }) + '\n';
  if (Buffer.byteLength(serialized) > MAX_QUOTA_BLOB_BYTES) throw pause('credit ledger too large');
  return serialized;
}

function readLedgerRecord(serialized) {
  try {
    if (Buffer.byteLength(serialized) > MAX_QUOTA_BLOB_BYTES) throw Error();
    const stored = JSON.parse(serialized);
    if (stored?.version === 1 && !Object.hasOwn(stored, 'payload')) return {state:stored, compact:false};
    if (stored?.version !== 2 || stored.codec !== 'gzip' || Object.keys(stored).length !== 5
        || !Number.isSafeInteger(stored.bytes) || stored.bytes <= 0 || stored.bytes > MAX_QUOTA_BLOB_BYTES
        || typeof stored.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(stored.sha256)
        || typeof stored.payload !== 'string') throw Error();
    const packed = Buffer.from(stored.payload, 'base64');
    if (packed.toString('base64') !== stored.payload) throw Error();
    const raw = gunzipSync(packed, { maxOutputLength: stored.bytes });
    if (raw.length !== stored.bytes || creditDigest(raw) !== stored.sha256) throw Error();
    const text = raw.toString('utf8');
    const state = JSON.parse(text);
    if (!raw.equals(Buffer.from(text)) || state?.version !== 1 || !Array.isArray(state.reservations)
        || Object.hasOwn(state, 'payload') || !Number.isFinite(state.pausedUntil)) throw Error();
    return {state, compact:true};
  } catch { throw pause('invalid credit ledger encoding'); }
}
export function decodeCreditLedger(serialized) {
  return readLedgerRecord(serialized).state;
}

// Keep the hot ledger bounded as the volume of media reviews grows. A rollup
// is part of an ordinary successful CAS, never a separate archival request.
// The original rows are in that write's immutable parent blob (on the same
// branch). Their indices, digest and total allow independent reconstruction.
// Only exact, previously settled standard Instagram rows can leave the hot
// set. Never fold a new settlement, any open charge, photo key or extra field.
const reviewKeys = 'at,count,creditPeriod,estimatedUsd,executionProfile,expiresAt,id,inputTokens,model,outputTokens,reasoningEffort,reasoningMode,status,usd';
function archiveOldReviews(state, original, revision, now) {
  if (!original || original.revision !== revision || !/^[a-f0-9]{40}$/.test(revision)
      || !Number.isSafeInteger(now) || !state.creditPeriod || state.creditPeriod !== original.state.creditPeriod
      || Buffer.byteLength(JSON.stringify(state)) < 6 * 1024 * 1024) return state;
  const prior = original.state.reservations;
  const rows = [], indices = [], kept = [];
  let at = 0, expiresAt = 0, micros = 0;
  const cutoff = now - 72 * HOUR;
  for (const [index, row] of state.reservations.entries()) {
    const amount = Math.round(row.usd * 1e6);
    if (row.status !== 'settled' || row.executionProfile !== 'instagram-evaluation'
        || row.creditPeriod !== state.creditPeriod || row.model !== 'gpt-6.2-sol'
        || row.count !== 1 || !Number.isSafeInteger(row.at) || row.at <= 0 || row.at >= cutoff
        || !Number.isSafeInteger(row.expiresAt) || row.expiresAt <= 0
        || !Number.isSafeInteger(amount) || amount <= 0 || amount / 1e6 !== row.usd
        || !Number.isFinite(row.estimatedUsd) || row.usd > row.estimatedUsd
        || !Number.isSafeInteger(row.inputTokens) || !Number.isSafeInteger(row.outputTokens)
        || row.inputTokens < 0 || row.outputTokens < 0 || typeof row.id !== 'string'
        || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(row.id)
        || Object.keys(row).sort().join(',') !== reviewKeys
        || JSON.stringify(row) !== JSON.stringify(prior[index])) {
      kept.push(row);
      continue;
    }
    rows.push(row);
    indices.push(index);
    micros += amount;
    at = Math.max(at, row.at);
    expiresAt = Math.max(expiresAt, row.expiresAt);
  }
  if (rows.length < 1000 || !Number.isSafeInteger(micros) || Math.round(micros / 1e6 * 1e6) !== micros) return state;
  const sha256 = creditDigest(JSON.stringify(rows));
  // All rolling windows for these rows are closed. Carry exactly the same
  // period exposure in integer microdollars and both maxima for rollover.
  kept.push({ id: 'archived-' + sha256, at, expiresAt, count: rows.length, usd: micros / 1e6,
    creditPeriod: state.creditPeriod, status: 'settled', model: 'gpt-6.2-sol',
    executionProfile: 'instagram-evaluation', archive: {blob: revision, indices, sha256, micros} });
  return {...state, reservations: kept};
}

function storageFailure(result, operation) {
  const rateLimited = [403, 429].includes(result.status)
    && (result.remaining === '0' || result.status === 429 || result.retryAfter || /rate limit/i.test(result.data?.message || ''));
  const retrySeconds = Number(result.retryAfter);
  const resetSeconds = Number(result.reset);
  const retryMs = result.retryAfter && Number.isFinite(retrySeconds) ? Date.now() + retrySeconds * 1000 : 0;
  const resetMs = result.remaining === '0' && Number.isFinite(resetSeconds) ? resetSeconds * 1000 : 0;
  const retryAt = rateLimited ? new Date(Math.max(Date.now() + 60000, retryMs, resetMs)).toISOString() : '';
  return Object.assign(pause(`GitHub quota storage ${operation}: HTTP ${result.status}${rateLimited ? ' (rate limit)' : ''}`, rateLimited ? 'storage-rate-limit' : 'unavailable'), {
    storage: { provider: 'github', operation, httpStatus: result.status, rateLimited: Boolean(rateLimited), retryAt },
  });
}

// A dedicated branch keeps operational reservations out of main. Content SHA
// compare-and-swap makes reservations safe across independent GitHub runners.
export function githubQuotaStore(env, fetchImpl = globalThis.fetch, {
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  branch = BRANCH, file = FILE, initialPauseMs = HOUR + 45 * 60000, clock = Date.now,
  compactCreditLedger = false,
} = {}) {
  const credit = branch === CREDIT_BRANCH && file === CREDIT_FILE;
  if (compactCreditLedger && !credit) throw pause('invalid compact ledger destination');
  let compact = compactCreditLedger;
  const parseState = text => {
    if (!credit) return JSON.parse(text);
    const record = readLedgerRecord(text);
    if (record.compact) compact = true;
    return record.state;
  };
  const repo = env.GITHUB_REPOSITORY;
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '') || !token) throw pause('missing GitHub quota credentials');
  const base = `https://api.github.com/repos/${repo}`;
  const request = async (route, method = 'GET', body, etag = '', readOperation = '') => {
    const operation = credit && method === 'GET' && readOperation;
    const init = {
      method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        ...(etag ? { 'If-None-Match': etag } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000),
    };
    let response;
    let data = {};
    try {
      response = await fetchImpl(`${base}${route}`, init);
      try { data = await response.json(); } catch (error) {
        if (operation && response.status === 200) throw error;
      }
    } catch (error) {
      if (!operation) throw error;
      const timeout = error?.name === 'TimeoutError' || init.signal.reason?.name === 'TimeoutError';
      const transport = ['ECONNRESET','EPIPE','ETIMEDOUT','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT',
        'UND_ERR_BODY_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_SOCKET'].includes(error?.cause?.code || error?.code);
      const reason = timeout ? 'timeout' : transport ? 'transport' : 'invalid-response';
      throw Object.assign(pause('credit read ' + reason), {storage:{operation, reason,
        retryableCreditRead:(timeout || transport) && response?.headers.get('retry-after') == null
          && response?.headers.get('x-ratelimit-remaining') !== '0'}});
    }
    // Do not follow a successful metadata lookup with another request
    // (including the blob fallback) if the first response exhausted quota.
    const limited = response.headers.get('retry-after') != null || response.headers.get('x-ratelimit-remaining') === '0';
    if (operation && limited && [200,304,404].includes(response.status)) {
      throw Object.assign(pause('credit read rate limit','storage-rate-limit'),{storage:{operation,rateLimited:true}});
    }
    if (operation && [500,502,503,504].includes(response.status)
        && !limited && !/rate limit/i.test(data?.message || '')) {
      const failure = storageFailure({status:response.status},operation);
      failure.storage.retryableCreditRead = true;
      throw failure;
    }
    return { status: response.status, data, etag: response.headers.get('etag') || '',
      remaining: response.headers.get('x-ratelimit-remaining'), reset: response.headers.get('x-ratelimit-reset'),
      retryAfter: response.headers.get('retry-after') };
  };
  let initialized = false;
  let cached = null;
  const contentText = async (data, reading = false) => {
    if (data?.encoding === 'none') {
      // GitHub omits inline content above 1 MiB. Pin the fallback to that exact
      // immutable blob; a moving branch or a supplied download URL is unsafe
      // for the revision used by the existing compare-and-swap writer.
      if (data.type !== 'file' || data.content !== '' || !/^[a-f0-9]{40}$/.test(data.sha || '')
        || !Number.isSafeInteger(data.size) || data.size <= 1024 * 1024 || data.size > MAX_QUOTA_BLOB_BYTES) {
        throw pause('invalid quota blob metadata');
      }
      const blob = await request(`/git/blobs/${data.sha}`, 'GET', undefined, '', reading ? 'read-state-blob' : '');
      if (blob.status !== 200) throw storageFailure(blob, 'read-state-blob');
      if (blob.data?.sha !== data.sha || blob.data?.size !== data.size
        || blob.data?.encoding !== 'base64' || typeof blob.data?.content !== 'string'
        || blob.data.content.length > Math.ceil(MAX_QUOTA_BLOB_BYTES / 3) * 4 * 2
        || !/^[A-Za-z0-9+/=\r\n\t ]+$/.test(blob.data.content)) throw pause('invalid quota blob');
      const bytes = Buffer.from(blob.data.content, 'base64');
      const hash = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      if (bytes.length !== data.size || hash !== data.sha) throw pause('quota blob integrity mismatch');
      const text = bytes.toString('utf8');
      if (!Buffer.from(text, 'utf8').equals(bytes)) throw pause('invalid quota blob encoding');
      return text;
    }
    if ((data?.encoding !== undefined && data.encoding !== 'base64')
      || typeof data?.content !== 'string' || !data.content) throw pause('invalid quota content');
    const bytes = Buffer.from(data.content, 'base64');
    if (credit) {
      const digest = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      if (bytes.length > MAX_QUOTA_BLOB_BYTES || digest !== data.sha
          || (data.size !== undefined && bytes.length !== data.size)
          || !bytes.equals(Buffer.from(bytes.toString('utf8')))) throw pause('credit blob integrity mismatch');
    }
    return bytes.toString('utf8');
  };
  const initialize = async () => {
    if (initialized) return;
    const ref = await request(`/git/ref/heads/${branch}`);
    if (ref.status === 404) {
      const main = await request('/git/ref/heads/main');
      if (main.status !== 200) throw storageFailure(main, 'read-main');
      const created = await request('/git/refs', 'POST', { ref: `refs/heads/${branch}`, sha: main.data.object.sha });
      if (![201, 422].includes(created.status)) throw storageFailure(created, 'create-branch');
    } else if (ref.status !== 200) throw storageFailure(ref, 'read-branch');
    initialized = true;
  };
  return {
    async read({recoveringCreditRead = false} = {}) {
      await initialize();
      // Still check the shared pause before each request. Authenticated 304
      // responses reuse verified state without consuming GitHub's primary quota.
      const result = await request(`/contents/${file}?ref=${encodeURIComponent(branch)}`, 'GET', undefined,
        recoveringCreditRead ? '' : cached?.etag, 'read-state');
      if (result.status === 304 && cached && !recoveringCreditRead) return structuredClone(cached.entry);
      if (result.status === 404) {
        // A transient read followed by a missing file is never permission
        // to initialize a replacement for the shared ledger.
        if (credit && recoveringCreditRead) throw storageFailure(result,'read-state');
        // On rollout, old runners may still spend for up to 45 minutes. Drain
        // that overlap plus a full hour before admitting untracked new calls.
        await this.compareAndSwap(null, { version: 1, reservations: [], pausedUntil: clock() + initialPauseMs });
        const initialized = await request(`/contents/${file}?ref=${encodeURIComponent(branch)}`);
        if (initialized.status !== 200) throw storageFailure(initialized, 'read-initial-state');
        const state = parseState(await contentText(initialized.data));
        if (state.version !== 1 || !Array.isArray(state.reservations) || !Number.isFinite(state.pausedUntil)) throw pause('invalid initialized quota');
        return { state, revision: initialized.data.sha };
      }
      if (result.status !== 200) throw storageFailure(result, 'read-state');
      let state;
      try { state = parseState(await contentText(result.data,true)); }
      catch (error) {
        if (!credit || error?.storage) throw error;
        throw Object.assign(pause('credit data invalid'),{storage:{operation:'read-state',reason:'invalid-data'}});
      }
      if (state.version !== 1 || !Array.isArray(state.reservations) || !Number.isFinite(state.pausedUntil)
        || state.reservations.some((r) => !Number.isFinite(r.expiresAt) || !Number.isInteger(r.count) || r.count < 1)) throw pause('invalid quota state');
      cached = { etag: result.etag, entry: { state, revision: result.data.sha } };
      return structuredClone(cached.entry);
    },
    async compareAndSwap(revision, state) {
      const serialized = compact ? encodeCreditLedger(archiveOldReviews(state, cached?.entry, revision, clock()))
        : `${JSON.stringify(state)}\n`;
      const body = {
        branch, message: 'Update shared automation reservations [skip ci]',
        content: Buffer.from(serialized).toString('base64'), ...(revision ? { sha: revision } : {}),
      };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const result = await request(`/contents/${file}`, 'PUT', body);
        if ([200, 201].includes(result.status)) { cached = null; return true; }
        if ([409, 422].includes(result.status)) {
          // Another runner may have committed a pause or reservation. Drop
          // stale conditional state and spread the existing bounded retries.
          cached = null;
          await sleep(200 + Math.floor(Math.random() * 301));
          return false;
        }
        if (![500, 502, 503, 504].includes(result.status)) throw storageFailure(result, 'write-state');
        const seconds = Number(result.retryAfter);
        const retryMs = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(result.retryAfter) - Date.now();
        const delay = Math.max(compact ? 3000 + Math.floor(Math.random() * 2001) : 2000,
          Number.isFinite(retryMs) ? retryMs : 0);
        if (delay > 30000) throw storageFailure(result, 'write-state');
        await sleep(delay);
        // A 5xx does not prove the write failed. Resolve that ambiguity with a
        // fresh read; retry once only if the original SHA is still current.
        cached = null;
        const current = await request(`/contents/${file}?ref=${encodeURIComponent(branch)}`);
        if (current.status === 200) {
          if (typeof current.data.sha !== 'string' || typeof current.data.content !== 'string') throw pause('invalid quota reconciliation');
          if (await contentText(current.data) === serialized) return true;
          if (current.data.sha !== revision) return false;
        } else if (current.status === 404) {
          if (revision) return false;
        } else throw storageFailure(current, 'reconcile-write');
        if (attempt === 1) throw storageFailure(result, 'write-state');
      }
    },
  };
}

export function readMetaRateUsage(headers) {
  let highestPercent = 0, recoveryMs = 0, reported = false;
  const visit = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const [key, value] of Object.entries(obj)) {
      if (['call_count', 'total_time', 'total_cputime', 'object_count_pct', 'acc_id_util_pct'].includes(key)
        && (typeof value === 'number' || typeof value === 'string' && value.trim() !== '')
        && Number.isFinite(Number(value)) && Number(value) >= 0) {
        highestPercent = Math.max(highestPercent, Number(value)); reported = true;
      }
      else if (key === 'estimated_time_to_regain_access' && Number.isFinite(Number(value))) recoveryMs = Math.max(recoveryMs, Number(value) * 60000);
      else if (key === 'reset_time_duration' && Number.isFinite(Number(value))) recoveryMs = Math.max(recoveryMs, Number(value) * 1000);
      else if (typeof value === 'object') visit(value);
    }
  };
  for (const name of ['x-app-usage', 'x-business-use-case-usage', 'x-ad-account-usage']) {
    try { visit(JSON.parse(headers?.get?.(name) || '{}')); } catch { /* optional */ }
  }
  return { highestPercent, recoveryMs, reported };
}

export function createSharedQuotaFetch(fetchImpl, { store, clock = Date.now, blockSize = 5,
  maxRequestsPerHour = LIMIT, usageThreshold = 85, waitForBudgetMs = 0,
  minRequestIntervalMs = 0, adaptiveMaxRequestsPerHour = 0, lane = '',
  sleep = (ms, signal) => delay(ms, undefined, { signal }),
} = {}) {
  let remaining = 0;
  let leaseUntil = 0;
  const block = Math.max(1, Math.min(5, Math.floor(blockSize) || 5));
  const limit = Math.max(1, Math.min(10000, Math.floor(Number(maxRequestsPerHour)) || LIMIT));
  const threshold = Math.max(20, Math.min(95, Number(usageThreshold) || 85));
  const adaptiveMax = Math.max(limit, Math.min(10000, Math.floor(Number(adaptiveMaxRequestsPerHour)) || limit));
  const isWienCombined = lane === WIEN_COMBINED;
  const waitBudget = Math.max(0, Math.min((isWienCombined ? 8 : 6) * 60000, Number(waitForBudgetMs) || 0));
  const interval = Math.max(0, Math.min(60000, Number(minRequestIntervalMs) || 0));
  let lastRequestAt = null;
  let priorityWindowStarted = false;
  const stats = { limitPerHour: limit, usageThreshold: threshold, requests: 0, reserved: 0, stopped: false,
    reason: '', highestUsagePercent: 0, waitedMs: 0, pacingMs: 0, retryAt: '',
    adaptiveSafetyCeiling: adaptiveMax, adaptiveIncreases: 0, storageFailure: null, stopKind: '' };
  const wait = async (ms, signal, metric) => {
    const started = clock();
    try { await abortable(sleep(ms, signal), signal); }
    finally {
      stats[metric] += signal?.aborted ? Math.min(ms, Math.max(0, clock() - started)) : ms;
    }
  };
  const stopForStorage = (error) => {
    stats.stopped = true;
    stats.reason = error?.code === 'SCAN_BUDGET' ? error.message : 'quota storage unavailable';
    stats.stopKind = error?.quotaReason || 'unavailable';
    stats.storageFailure = error?.storage || { provider: 'github', operation: 'persist-telemetry', httpStatus: null, rateLimited: false, retryAt: '' };
    if (stats.storageFailure.retryAt) stats.retryAt = stats.storageFailure.retryAt;
  };
  const availableSlots = (capacity, reservations, priorityUntil, now) => {
    const used = reservations.reduce((sum, row) => sum + row.count, 0);
    const combinedUsed = reservations.reduce((sum, row) => sum + (row.lane === WIEN_COMBINED ? row.count : 0), 0);
    const held = !isWienCombined && priorityUntil > now
      ? Math.max(0, Math.min(capacity, WIEN_COMBINED_RESERVED_SLOTS) - combinedUsed) : 0;
    return capacity - used - held;
  };
  const acquire = async (signal, admitHashtag) => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      signal?.throwIfAborted();
      const { state, revision } = await store.read();
      signal?.throwIfAborted();
      const now = clock();
      if (state.pausedUntil > now) {
        stats.retryAt = new Date(state.pausedUntil).toISOString();
        throw pause('shared cooldown', 'cooldown');
      }
      // Recheck the weekly name slot even when using a previously leased
      // block. On a new block commit both reservations with a single CAS.
      const slots = admitHashtag ? admitHashtag(state.viennaSlots, now) : state.viennaSlots;
      if (admitHashtag && !slots) throw Object.assign(new Error('Hashtag slot unavailable'), { code: 'HASHTAG_SLOT' });
      const changed = slots !== state.viennaSlots;
      if (remaining > 0 && now < leaseUntil) {
        if (changed) {
          // On success or conflict recheck the committed value, clock and
          // cooldown. Storage failures never grant access.
          await store.compareAndSwap(revision, { ...state, viennaSlots: slots });
          continue;
        }
        remaining -= 1;
        stats.retryAt = '';
        return;
      }
      const reservations = state.reservations.filter((r) => r.expiresAt > now);
      const capacity = state.adaptiveQuota;
      const validCapacity = Number.isFinite(capacity?.limit) && capacity.limit >= limit && capacity.limit <= 10000
        && Number.isFinite(capacity?.updatedAt) && now - capacity.updatedAt < HOUR && capacity.updatedAt <= now;
      let effectiveLimit = validCapacity ? capacity.limit : limit;
      const used = reservations.reduce((sum, r) => sum + r.count, 0);
      // Increase only against fresh, explicit Meta telemetry, in small steps.
      // All jobs adopt the same committed capacity; missing headers never imply
      // unlimited quota. The upper bound is ours, not a published Meta limit.
      const sample = state.metaUsage;
      const growthFactor = sample?.highestPercent > 0 ? Math.min(1.25, (threshold - 2) / sample.highestPercent) : 1.25;
      const canGrow = adaptiveMax > effectiveLimit && used >= effectiveLimit
        && sample?.reported === true && Number.isFinite(sample.highestPercent) && sample.highestPercent < threshold - 2
        && Number.isFinite(sample.at) && sample.at <= now && now - sample.at < 2 * 60000;
      if (canGrow) {
        effectiveLimit = Math.min(adaptiveMax, Math.max(used + block, Math.floor(effectiveLimit * growthFactor)));
        if (!await store.compareAndSwap(revision, { ...state, reservations, adaptiveQuota: { limit: effectiveLimit, updatedAt: now } })) continue;
        stats.adaptiveIncreases += 1;
        continue;
      }
      stats.limitPerHour = effectiveLimit;
      const priorityUntil = Number.isFinite(state.wienCombinedPriorityUntil) ? state.wienCombinedPriorityUntil : 0;
      const available = availableSlots(effectiveLimit, reservations, priorityUntil, now);
      const announcePriority = isWienCombined && !priorityWindowStarted;
      const claim = announcePriority ? { wienCombinedPriorityUntil: Math.max(priorityUntil, now + waitBudget + LEASE) } : {};
      if (available <= 0) {
        const events = [...new Set([...reservations.map((r) => r.expiresAt), ...(!isWienCombined && priorityUntil > now ? [priorityUntil] : [])])].sort((a, b) => a - b);
        const retryAt = events.find((time) => availableSlots(effectiveLimit, reservations.filter((r) => r.expiresAt > time), priorityUntil, time) > 0);
        stats.retryAt = new Date(retryAt).toISOString();
        const waitMs = Math.max(1, retryAt - now + 1);
        if (stats.waitedMs + waitMs > waitBudget) throw pause('rolling-hour budget exhausted', 'budget');
        // Claim a small share of upcoming releases while waiting. With no
        // active Combined runner general callers keep the full shared cap.
        if (announcePriority) {
          if (!await store.compareAndSwap(revision, { ...state, ...claim, reservations })) continue;
          priorityWindowStarted = true;
        }
        await wait(waitMs, signal, 'waitedMs');
        attempt -= 1;
        continue;
      }
      const count = Math.min(block, available);
      const until = now + LEASE;
      // Every call must start before the lease deadline. Keep its reservation
      // for another full hour, so overlapping jobs cannot exceed the ceiling.
      reservations.push({ id: randomUUID(), count, expiresAt: until + HOUR, ...(isWienCombined ? { lane: WIEN_COMBINED } : {}) });
      if (await store.compareAndSwap(revision, { ...state, ...claim, reservations,
        ...(changed ? { viennaSlots: slots } : {}) })) {
        priorityWindowStarted ||= announcePriority;
        leaseUntil = until;
        remaining = count;
        stats.reserved += count;
        // Recheck time and shared pause after potentially slow storage I/O.
      }
    }
    throw pause('quota contention', 'contention');
  };
  const cooldown = async (duration) => {
    const pausedUntil = clock() + duration;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const { state, revision } = await store.read();
      if (state.pausedUntil >= pausedUntil) return;
      if (await store.compareAndSwap(revision, { ...state, pausedUntil, adaptiveQuota: null, metaUsage: null })) return;
    }
    throw pause('cannot persist shared cooldown');
  };
  const recordUsage = async (sample) => {
    if (!sample.reported) return;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const { state, revision } = await store.read();
      const now = clock();
      if (state.pausedUntil > now) return;
      const previousSamples = Array.isArray(state.metaUsage?.samples) ? state.metaUsage.samples
        : Number.isFinite(state.metaUsage?.at) ? [{ at: state.metaUsage.at, highestPercent: state.metaUsage.highestPercent }] : [];
      const samples = [...previousSamples.filter((row) => Number.isFinite(row.at) && row.at <= now
        && row.at > now - 2 * 60000 && Number.isFinite(row.highestPercent)),
      { at: now, highestPercent: sample.highestPercent }].slice(-64);
      const capacity = state.adaptiveQuota;
      const adaptiveQuota = Number.isFinite(capacity?.limit) && capacity.limit >= limit && capacity.limit <= 10000
        && Number.isFinite(capacity?.updatedAt) && capacity.updatedAt <= now && now - capacity.updatedAt < HOUR
        ? { ...capacity, updatedAt: now } : null;
      if (await store.compareAndSwap(revision, { ...state, adaptiveQuota, metaUsage: {
        reported: true, highestPercent: Math.max(...samples.map((row) => row.highestPercent)), at: now, samples,
      } })) return;
    }
    throw pause('cannot persist Meta usage');
  };
  // Serialize this wrapper's calls so concurrent callers cannot spend the same
  // locally reserved slot. Other processes coordinate through compare-and-swap.
  let tail = Promise.resolve();
  const wrapped = (input, init, timeoutMs) => {
    const signal = callerSignal(input, init);
    const task = tail.then(async () => {
      try {
        signal?.throwIfAborted();
        if (stats.stopped) throw pause(stats.reason, stats.stopKind);
        if (lastRequestAt !== null) {
          const delay = Math.max(0, lastRequestAt + interval - clock());
          if (delay) await wait(delay, signal, 'pacingMs');
        }
        await acquire(signal, init?.[HASHTAG_ADMISSION]);
        signal?.throwIfAborted();
        // The provider timeout starts at admission, after quota/storage/pacing
        // waits. Its signal remains live while the caller reads the body.
        const requestInit = timedRequestInit(input, init?.[HASHTAG_ADMISSION]
          ? Object.fromEntries(Object.entries(init)) : init, timeoutMs);
        lastRequestAt = clock();
        stats.requests += 1;
        const response = await fetchImpl(input, requestInit);
        const metaUsage = readMetaRateUsage(response.headers);
        stats.highestUsagePercent = Math.max(stats.highestUsagePercent, metaUsage.highestPercent);
        let code = 0;
        // HTTP 429 already proves throttling without reading a possibly stalled
        // body. Other error codes still distinguish a full throttle from headroom.
        if (!response.ok && response.status !== 429) {
          try { code = Number((await response.clone().json())?.error?.code); } catch { /* non-JSON response */ }
        }
        const throttled = response.status === 429 || [4, 17, 32, 613, 80002].includes(code);
        if (throttled || stats.highestUsagePercent >= threshold) {
          stats.stopped = true;
          stats.reason = throttled ? 'Meta rate limit' : 'Meta usage headroom';
          stats.stopKind = throttled ? 'rate-limit' : 'headroom';
          const retry = response.headers.get('retry-after');
          const seconds = Number(retry);
          const retryMs = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retry) - clock();
          // A real throttle needs a full rolling-hour cooldown. Near-capacity
          // usage only needs a short shared pause before the next probe.
          const duration = Math.max(throttled ? HOUR : 10 * 60000, Number.isFinite(retryMs) ? retryMs : 0, metaUsage.recoveryMs);
          stats.retryAt = new Date(clock() + duration).toISOString();
          try { await cooldown(duration); } catch (error) { stopForStorage(error); }
        } else if (remaining === 0 || stats.requests === 1 || stats.requests % 5 === 0) {
          // The Graph call already has a committed reservation. Keep its
          // response if telemetry storage fails, but admit no further calls.
          try { await recordUsage(metaUsage); } catch (error) { stopForStorage(error); }
        }
        return response;
      } catch (error) {
        if (error?.code === 'HASHTAG_SLOT') throw error;
        // Storage errors must never cause an unbudgeted Graph request.
        // A caller abort cannot erase a separate in-flight storage refusal.
        const callerCancelled = signal?.aborted && error === signal.reason;
        if (!callerCancelled && (error?.code === 'SCAN_BUDGET' || (!signal?.aborted && stats.requests === 0))) {
          stats.stopped = true;
          stats.reason = error?.code === 'SCAN_BUDGET' ? error.message : 'quota unavailable';
          stats.stopKind = error?.quotaReason || 'unavailable';
          if (error?.storage) {
            stats.storageFailure = error.storage;
            if (error.storage.retryAt) stats.retryAt = error.storage.retryAt;
          }
        }
        if (signal?.aborted) throw signal.reason;
        throw error?.code === 'SCAN_BUDGET' ? error : pause('request or quota unavailable');
      }
    });
    tail = task.catch(() => {});
    return abortable(task, signal);
  };
  wrapped.quotaStats = stats;
  wrapped[HASHTAG_ADMISSION] = true;
  wrapped[DEFERRED_GRAPH_TIMEOUT] = true;
  return wrapped;
}

export function sharedInstagramFetch(fetchImpl, env = process.env, { lane = '' } = {}) {
  if (env.INSTAGRAM_SHARED_QUOTA_ENABLED !== '1') return fetchImpl;
  const shared = createSharedQuotaFetch(fetchImpl, {
    store: githubQuotaStore(env),
    maxRequestsPerHour: Number(env.INSTAGRAM_SHARED_MAX_REQUESTS_PER_HOUR || 190),
    usageThreshold: Number(env.INSTAGRAM_SHARED_USAGE_THRESHOLD || 95),
    waitForBudgetMs: Number(env.INSTAGRAM_SHARED_BUDGET_WAIT_MS || 0),
    blockSize: Number(env.INSTAGRAM_SHARED_BLOCK_SIZE || 5),
    minRequestIntervalMs: Number(env.INSTAGRAM_SHARED_MIN_INTERVAL_MS || 0),
    adaptiveMaxRequestsPerHour: Number(env.INSTAGRAM_SHARED_ADAPTIVE_MAX_REQUESTS_PER_HOUR || 0),
    lane,
  });
  const wrapped = (url, init, timeoutMs) => {
    const hostname = new URL(url instanceof URL || typeof url === 'string' ? url : url.url).hostname;
    return ['graph.facebook.com', 'graph.instagram.com'].includes(hostname)
      ? shared(url, init, timeoutMs) : fetchImpl(url, timedRequestInit(url, init, timeoutMs));
  };
  wrapped.quotaStats = shared.quotaStats;
  return inheritGraphRequestTimeout(wrapped, shared);
}
