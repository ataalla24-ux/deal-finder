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
  let unavailable = false, observed = 0;
  function settle(request, failed = false) {
    if (!pending.has(request)) return;
    if (failed) unavailable = true;
    pending.get(request).resolve();
    pending.delete(request);
  }
  return {
    start(request) {
      if (++observed > limit) { unavailable = true; return; }
      let resolve;
      const done = new Promise(finish => { resolve = finish; });
      pending.set(request, { resolve, done });
    },
    settle,
    isReady: () => !unavailable && !pending.size,
    async ready() {
      let timer;
      try {
        const deadline = new Promise(resolve => {
          timer = setTimeout(() => { unavailable = true; resolve(); }, timeout);
        });
        while (!unavailable && pending.size) {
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
export function sanitizeTikTokPassportResponse({ url, status, body } = {}) {
  const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
  const result = { httpStatus, errorCode: null, errorCategory: 'unreadable-response' };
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
  return result;
}
