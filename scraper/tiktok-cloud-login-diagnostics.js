import { retryAfterAt } from './source-http-policy.js';

// Observed in the public, credential-free GitHub login page on 2026-12-02,
// run 46972012929. This list sanitizes telemetry; it does not authorize requests.
export const TIKTOK_OBSERVED_AUTH_ORIGINS = Object.freeze([
  'https://web-sg.tiktok.com',
  'https://login-us.www.tiktok.com',
  'https://login-eu.www.tiktok.com',
]);
const MAIN_ORIGIN = 'https://www.tiktok.com';
const MAX_BODY_BYTES = 32768;

// The provider also reports throttling on other Passport calls. A block
// applies to the whole sign-in, even when the form endpoint was not recognized.
export function recordTikTokAuthStop(block, { errorCategory, httpStatus, retryAfterProvided }) {
  if (retryAfterProvided) block.retryAfter = true;
  if (httpStatus === 429 || errorCategory === 'rate-limited') block.rateLimited = true;
  if (errorCategory === 'challenge-required') block.challenge = true;
  if (errorCategory === 'otp-required') block.otp = true;
}

// Absence of a response is not evidence that the provider allowed a login.
// Track only the in-flight requests, with no request data in the diagnostic.
export function passportBarrier({ limit = 12, timeout = 2000 } = {}) {
  const pending = new Map();
  let unavailable = false, observed = 0, timedOut = false, unfinished = 0;
  function settle(request, failed = false) {
    if (!pending.has(request)) return;
    if (failed) unavailable = true;
    pending.get(request).resolve();
    pending.delete(request);
  }
  return {
    start(request) {
      if (++observed > limit || pending.has(request)) { unavailable = true; return false; }
      let resolve;
      const done = new Promise(finish => { resolve = finish; });
      pending.set(request, { resolve, done });
      return true;
    },
    settle,
    invalidate() { unavailable = true; },
    timedOut: () => unfinished,
    isReady: () => !unavailable && !pending.size,
    async ready() {
      let timer;
      try {
        const deadline = new Promise(resolve => {
          timer = setTimeout(() => { unfinished = pending.size; timedOut = unavailable = true; resolve(); }, timeout);
        });
        // A failed request forbids admission, but a different reply may still
        // carry a provider stop or Retry-After. Drain it within the same bound.
        while (!timedOut && pending.size) {
          await Promise.race([deadline, Promise.all([...pending.values()].map(item => item.done))]);
        }
        return !unavailable;
      } finally { clearTimeout(timer); }
    },
  };
}

export function recognizedTikTokAuthOrigin(value) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    return url.origin === MAIN_ORIGIN || TIKTOK_OBSERVED_AUTH_ORIGINS.includes(url.origin) ? url.origin : null;
  } catch { return null; }
}

// Never return the supplied text, even when it contains credentials or unknown
// server diagnostics. A category is evidence of an error, never proof of login.
export function classifyTikTokLoginErrorText(value) {
  if (typeof value !== 'string' || value.length > 2048) return 'other-error';
  const text = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!text || /^(?:ok|success|successful)\.?$/.test(text)) return 'none';
  if (/too many (?:attempts|requests)|maximum number of attempts|attempt limit reached|too frequently|zu viele (?:versuche|anfragen)/.test(text)) return 'rate-limited';
  if (/captcha|security check|verify (?:you are human|to continue)|complete (?:the )?puzzle|sicherheitsüberprüfung/.test(text)) return 'challenge-required';
  if (/enter (?:the |your )?(?:\d[- ]digit )?(?:verification |security )?code|two[- ]step verification|two[- ]factor authentication|bestätigungscode eingeben|verifizierungscode eingeben/.test(text)) return 'otp-required';
  if (/incorrect (?:account|username|email|password)|invalid (?:login|credentials|username|password)|(?:username|password).{0,80}(?:doesn.?t|do not) match|wrong password|account (?:does not|doesn.?t) exist|passwort (?:ist )?(?:falsch|ungültig)/.test(text)) return 'bad-credentials';
  if (/account.{0,50}(?:suspended|banned|disabled)|konto.{0,50}(?:gesperrt|deaktiviert)/.test(text)) return 'account-restricted';
  return 'other-error';
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function numericErrorCode(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  const code = String(value);
  return /^-?\d{1,10}$/.test(code) ? code : null;
}

// The caller must additionally select the exact public-observed Passport path
// and enforce response-size limits before reading. This never changes policy.
function inspectPassportResponse({ url, status, body } = {}) {
  const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
  const result = { httpStatus, errorCode: null, errorCategory: 'unreadable-response', readable: false };
  let endpoint;
  try { endpoint = new URL(url); } catch { return result; }
  if (!recognizedTikTokAuthOrigin(endpoint.href) || !/^\/passport\/(?:web|account)\/[a-z0-9_/-]{1,160}$/i.test(endpoint.pathname)) {
    return { ...result, errorCategory: 'untrusted-response' };
  }
  if (httpStatus === 429) result.errorCategory = 'rate-limited';
  if (typeof body !== 'string' || Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) return result;
  let payload;
  try { payload = JSON.parse(body); } catch { return result; }
  if (!record(payload)) return result;
  result.readable = httpStatus !== 0;
  const data = record(payload.data) ? payload.data : {};
  const candidates = [data.error_code, payload.error_code, payload.status_code, data.status_code];
  result.errorCode = candidates.map(numericErrorCode).find(value => value !== null) ?? null;
  if (httpStatus === 429) return result;
  const messages = [data.description, data.error_description, data.message,
    payload.description, payload.error_description, payload.message, payload.status_msg];
  const categories = messages.filter(value => typeof value === 'string').map(classifyTikTokLoginErrorText);
  const priority = ['rate-limited', 'challenge-required', 'otp-required', 'bad-credentials', 'account-restricted'];
  result.errorCategory = priority.find(category => categories.includes(category))
    || (result.errorCode === '0' && httpStatus >= 200 && httpStatus < 300 ? 'none' : 'other-error');
  // An absent status code and an unrecognized error can both sanitize to
  // null / other-error. Distinguish them while the input is still available.
  result.clearInitialization = candidates.every(value => value === undefined || numericErrorCode(value) === '0')
    && [...messages, data.status_msg, data.error, payload.error, data.error_message, payload.error_message]
      .every(value => value === undefined || classifyTikTokLoginErrorText(value) === 'none')
    && [data.success, payload.success].every(value => value === undefined || value === true);
  result.explicitSuccess = result.errorCode === '0' || payload.success === true || data.success === true
    || messages.some(value => typeof value === 'string' && /^(?:ok|success|successful)\.?$/i.test(value.trim()));
  return result;
}

export function sanitizeTikTokPassportResponse(input) {
  const { readable, clearInitialization, explicitSuccess, ...safe } = inspectPassportResponse(input);
  return safe;
}

// Only retain a normalized absolute deadline. An invalid or empty header
// remains a stop even though it cannot establish a time to resume.
export function recordTikTokLoginRetry(block, header, receivedAt = new Date()) {
  if (typeof header !== 'string') return;
  block.retryAfter = true;
  const until = retryAfterAt(header, receivedAt);
  if (until && (!block.retryAt || Date.parse(until) > Date.parse(block.retryAt))) block.retryAt = until;
}

// Keep positive header evidence even if body inspection later fails.
export async function inspectTikTokPassportReply(response, block) {
  const status = response.status();
  if (status === 429) block.rateLimited = true;
  let retryAfterProvided = null;
  try {
    const header = await response.headerValue('retry-after');
    if (header !== null && typeof header !== 'string') throw new Error('header-unavailable');
    retryAfterProvided = header !== null;
    recordTikTokLoginRetry(block, header);
    const length = Number(await response.headerValue('content-length'));
    const body = length > MAX_BODY_BYTES ? '' : await response.text();
    const result = inspectPassportResponse({ url: response.url(), status, body });
    recordTikTokAuthStop(block, result);
    return { retryAfterProvided, ...result };
  } catch {
    return { retryAfterProvided, httpStatus: status, errorCode: null, errorCategory: 'unreadable-response', readable: false };
  }
}

// Browser request failure can arrive *after* response headers but before the
// async header/body inspection completes. Fail admission immediately, while
// keeping the existing bounded wait for the inspection that owns this reply.
export function observeTikTokLoginEvents(context, report, providerBlock, { timeout = 2000, limit = 12 } = {}) {
  const pending = passportBarrier({ timeout, limit });
  const tracked = new WeakMap();
  // Chromium follows a 307 itself. No response body or replay is needed.
  // Only a matching, inspected POST on the same path can close this pair.
  const redirects = new Set();
  const redirectRows = new WeakSet();
  const complete = () => pending.isReady() && [...redirects].every(pair =>
    pair.destination && pair.destination === pair.observed && pair.confirmed === true);
  const counts = { failedBeforeReply: 0, failedAfterReply: 0, pathMismatch: 0, unreadable: 0,
    overflow: 0, unmatched: 0 };
  let submitted = false, initializationError = false;
  const bootstrap = row => row.endpoint === 'region-bootstrap' || row.endpoint === 'webauthn';
  function initialized() {
    const { passportRequests: counts, passportResponses: replies } = report;
    return !submitted && !initializationError && complete()
      && !providerBlock.retryAfter && !providerBlock.retryAt && !providerBlock.rateLimited
      && !providerBlock.challenge && !providerBlock.otp
      && counts.credentialLogin === 0 && counts.locallyBlocked === 0 && counts.afterSubmit === 0
      && counts.beforeSubmit === replies.length && replies.some(bootstrap)
      && replies.every(row => row.afterSubmit === false && row.retryAfterProvided === false
        && (redirectRows.has(row) || (Number.isInteger(row.httpStatus) && row.httpStatus >= 200 && row.httpStatus < 300
          && ((row.errorCode === '0' && row.errorCategory === 'none')
            || (bootstrap(row) && row.errorCode === null && row.errorCategory === 'other-error')))));
  }
  const passport = url => recognizedTikTokAuthOrigin(url.href) && /^\/passport\/(?:web|account)\//.test(url.pathname);
  context.on('request', request => {
    try {
      if (request.method() !== 'POST') return;
      const url = new URL(request.url());
      if (!passport(url)) return;
      report.passportRequests[submitted ? 'afterSubmit' : 'beforeSubmit']++;
      const endpoint = /\/store_region\/?$/.test(url.pathname) ? 'region-bootstrap'
        : /\/fido2\//.test(url.pathname) ? 'webauthn'
        : /\/login\/?$/.test(url.pathname) ? 'credential-login' : 'other-passport';
      if (endpoint === 'credential-login') report.passportRequests.credentialLogin++;
      if (!pending.start(request)) { counts.overflow++; return; }
      const meta = { endpoint, afterSubmit: submitted, received: false, failed: false };
      tracked.set(request, meta);
      const source = request.redirectedFrom?.();
      if (source && !submitted) {
        const pair = tracked.get(source)?.redirect;
        if (!pair || pair.observed || endpoint !== pair.endpoint) pending.invalidate();
        else {
          pair.observed = url.href;
          meta.from = pair;
        }
      }
    } catch { pending.invalidate(); }
  });
  context.on('requestfailed', request => {
    const meta = tracked.get(request);
    if (!meta || meta.failed) return;
    meta.failed = true;
    pending.invalidate();
    if (meta.received) counts.failedAfterReply++;
    else {
      counts.failedBeforeReply++;
      pending.settle(request, true);
    }
  });
  context.on('response', response => {
    let request, meta;
    try {
      request = response.request();
      if (request.method() !== 'POST') return;
      const url = new URL(response.url());
      meta = tracked.get(request);
      if (!meta && !passport(url)) return;
      if (response.status() === 429) providerBlock.rateLimited = true;
      if (!meta || meta.received || meta.failed) {
        counts.unmatched++;
        pending.invalidate();
        return;
      }
      meta.received = true;
      if (!passport(url) || !/^\/passport\/(?:web|account)\/[a-z0-9_/-]{1,160}$/i.test(url.pathname)
          || url.href !== new URL(request.url()).href) {
        counts.pathMismatch++;
        pending.invalidate();
        // Do not read an unrecognized body. Keep any first-party stop header.
        if (passport(url)) {
          void Promise.resolve().then(() => response.headerValue('retry-after'))
            .then(header => recordTikTokLoginRetry(providerBlock, header))
            .catch(() => { counts.unreadable++; }).finally(() => pending.settle(request, true));
        } else pending.settle(request, true);
        return;
      }
      if (response.status() === 307 && !meta.afterSubmit && !meta.from && meta.endpoint !== 'credential-login') {
        const pair = { endpoint: meta.endpoint };
        meta.redirect = pair;
        redirects.add(pair);
        void (async () => {
          const retry = await response.headerValue('retry-after');
          recordTikTokLoginRetry(providerBlock, retry);
          const location = await response.headerValue('location');
          if (retry !== null || typeof location !== 'string' || !location.trim()) throw Error();
          const target = new URL(location, url);
          if (!passport(target) || target.hash || target.pathname.replace(/\/$/, '') !== url.pathname.replace(/\/$/, '')
              || [...target.searchParams.keys()].some(k => /^(?:password|username|email)$/i.test(k))) throw Error();
          pair.destination = target.href;
          const row = { endpoint: meta.endpoint, afterSubmit: false, httpStatus: 307, retryAfterProvided: false,
            errorCategory: 'redirect', errorCode: null };
          redirectRows.add(row);
          report.passportResponses.push(row);
          pending.settle(request, meta.failed);
        })().catch(() => { counts.unreadable++; pending.settle(request, true); });
        return;
      }
      void inspectTikTokPassportReply(response, providerBlock).then(({ readable, clearInitialization, explicitSuccess, ...safe }) => {
        if (!meta.afterSubmit && clearInitialization !== true) initializationError = true;
        if (!readable) counts.unreadable++;
        const row = { endpoint: meta.endpoint, afterSubmit: meta.afterSubmit, ...safe };
        if (meta.from && readable && clearInitialization && explicitSuccess && safe.httpStatus === 200 && safe.retryAfterProvided === false
            && (safe.errorCategory === 'none' || (safe.errorCategory === 'other-error' && safe.errorCode === null))) {
          meta.from.confirmed = true;
          redirectRows.add(row);
        }
        report.passportResponses.push(row);
        pending.settle(request, !readable || meta.failed);
      }).catch(() => { counts.unreadable++; pending.settle(request, true); });
    } catch {
      counts.unreadable++;
      pending.invalidate();
      if (meta) pending.settle(request, true);
    }
  });
  return {
    submitted() { submitted = true; },
    initialized,
    isReady: complete,
    ready: async () => await pending.ready() && complete(),
    summary: () => ({ ...counts, timedOut: pending.timedOut() }),
  };
}

// A response can prove a stop. Only the normal trusted browser flow can prove
// authentication. Do not infer credentials from unrelated initialization calls.
export function tikTokLoginVerdict(report, { documentObserved, responsesReady }) {
  const { passportRequests: counts, passportResponses: replies, providerBlock: block = {} } = report;
  const authResponsesComplete = documentObserved === true && responsesReady === true
    && counts.locallyBlocked === 0 && replies.length > 0 && replies.length === counts.beforeSubmit + counts.afterSubmit
    && replies.every(row => typeof row.retryAfterProvided === 'boolean'
      && !['unreadable-response', 'untrusted-response'].includes(row.errorCategory))
    && (!report.loginSubmitted || replies.some(row => row.afterSubmit));
  const retryAfterProvided = block.retryAfter || replies.some(row => row.retryAfterProvided === true)
    ? true : authResponsesComplete ? false : null;
  const ui = report.finalUi?.trustedOrigin ? report.finalUi : {};
  const stopped = outcome => ({ outcome, authenticated: false, authResponsesComplete, retryAfterProvided });
  if (block.rateLimited || retryAfterProvided || ui.rateLimited || report.outcome === 'rate-limited') return stopped('rate-limited');
  if (block.challenge || ui.challenge || report.outcome === 'challenge-required') return stopped('challenge-required');
  if (block.otp || ui.otp || report.outcome === 'otp-required') return stopped('otp-required');
  if (report.loginSubmitted) {
    for (const reason of ['account-restricted', 'bad-credentials']) {
      if ((ui.safeForm && report.visibleErrorCategory === reason)
          || replies.some(row => row.afterSubmit && row.endpoint === 'credential-login' && row.errorCategory === reason)) return stopped(reason);
    }
  }
  if (!authResponsesComplete && (report.loginSubmitted || report.authenticated)) return stopped('inspection-unavailable');
  if (report.authenticated && (!ui.authenticated || replies.some(row => row.afterSubmit
      && (row.httpStatus >= 400 || ['bad-credentials', 'account-restricted'].includes(row.errorCategory)
        || (row.endpoint === 'credential-login' && row.errorCategory !== 'none'))))) {
    return stopped('authentication-no-longer-verified');
  }
  return { outcome: report.outcome, authenticated: report.authenticated, authResponsesComplete, retryAfterProvided };
}
