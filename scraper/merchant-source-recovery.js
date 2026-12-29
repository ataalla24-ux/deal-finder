import { sourceFailureFields } from './source-http-policy.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

// Never persist provider text, target URLs or exception codes. Validate the
// vocabulary again when reading stored receipts into an aggregate report.
const phases = new Set(['robots', 'page', 'parse']);
const policyMessages = new Map([
  ['Robots policy deferred', 'robots-disallow'],
  ['Robots HTML deferred', 'robots-html'],
  ['Long crawl delay deferred', 'crawl-delay'],
  ['Robots redirect policy deferred', 'redirect-policy'],
  ['Merchant redirect policy deferred', 'redirect-policy'],
  ['Cross-origin offer redirect deferred', 'redirect-origin'],
  ['WWW redirect deferred', 'redirect-www'],
  ['Redirect path deferred', 'redirect-path'],
  ['Redirect policy deferred', 'redirect-missing-location'],
  ['Redirect limit deferred', 'redirect-limit'],
  ['Blocked URL', 'blocked-url'],
  ['Non-public destination', 'non-public'],
]);
const networkCodes = new Map([
  ['ETIMEOUT', 'dns-timeout'], ['ESERVFAIL', 'dns-temporary'], ['EAI_AGAIN', 'dns-temporary'],
  ['ECONNRESET', 'connection-reset'], ['EPIPE', 'connection-reset'], ['ECONNABORTED', 'connection-reset'],
  ['ETIMEDOUT', 'request-timeout'], ['ECONNREFUSED', 'connection-refused'],
  ['EHOSTUNREACH', 'network-unreachable'], ['ENETUNREACH', 'network-unreachable'],
]);
const temporaryDetails = new Set(networkCodes.values());
const details = new Set([...policyMessages.values(), ...temporaryDetails, 'retry-after', 'http-status',
  'cache-unusable', 'tls-certificate', 'tls-protocol', 'response-size', 'non-html',
  'merchant-identity', 'dns-missing', 'network-error']);

export function merchantFailureDiagnostics(row) {
  return {
    failurePhase: phases.has(row?.failurePhase) ? row.failurePhase : 'unknown',
    failureDetail: details.has(row?.failureDetail) ? row.failureDetail : 'unknown',
  };
}

function failureDetail(error, status, phase) {
  if (error?.hostWait || error?.retryAt) return 'retry-after';
  if (status === 304 && phase === 'page') return 'cache-unusable';
  if (status) return 'http-status';
  const message = error?.message || '';
  const code = error?.code;
  if (policyMessages.has(message)) return policyMessages.get(message);
  if (message === 'Merchant identity unconfirmed') return 'merchant-identity';
  if (message === 'Response too large') return 'response-size';
  if (message === 'HTML unavailable (200)') return 'non-html';
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/.test(code) || /certificate/i.test(message)) return 'tls-certificate';
  if (code === 'EPROTO' || /^ERR_(?:TLS|SSL)_/.test(code) || /SSL routines|TLS handshake/i.test(message)) return 'tls-protocol';
  if (code === 'ENODATA' || code === 'ENOTFOUND') return 'dns-missing';
  if (message === 'DNS timeout') return 'dns-timeout';
  if (message === 'Request timeout') return 'request-timeout';
  if (message === 'socket hang up' && !code) return 'connection-reset';
  return networkCodes.get(code) || 'unknown';
}

// Preserve the original interpretation of old rows, including rows that have
// no explicit retryAt. Only a *new* network observation can use the new codes.
function failureKind(error, httpStatus) {
  if ([401, 403, 429].includes(httpStatus)) return 'access-paused';
  if ([404, 410].includes(httpStatus)) return 'page-unavailable';
  if (httpStatus >= 500 || [408, 425].includes(httpStatus)
    || /(?:DNS|Request|connect|fetch).*timed?\s*out|(?:DNS|Request) timeout|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND/i.test(`${error?.message || ''} ${error?.code || ''}`)) return 'transient-source-error';
  if (/robots|crawl delay|redirect.*(?:policy|deferred)|non-public|blocked URL/i.test(error?.message || '')) return 'policy-deferred';
  return 'source-unavailable';
}

// Retries occupy ordinary page slots in a later run. There is no immediate
// transport retry and no relaxation of host refusals or Retry-After deadlines.
export function merchantFailureRecovery(error, previous, now, homepage, phase) {
  const fields = sourceFailureFields(error);
  let kind = failureKind(error, fields.httpStatus);
  let diagnostics;
  if (phases.has(phase)) {
    const detail = failureDetail(error, fields.httpStatus, phase);
    // Error messages can include a remote hostname. A network-like substring
    // in a certificate error must not turn it into a retryable transport error.
    if (fields.httpStatus) kind = failureKind(null, fields.httpStatus);
    else if (policyMessages.has(error?.message)) kind = 'policy-deferred';
    else if (phase === 'parse' || ['tls-certificate', 'tls-protocol', 'response-size', 'non-html',
      'merchant-identity'].includes(detail)) kind = 'source-unavailable';
    else if (fields.httpStatus === 0 && kind === 'source-unavailable' && temporaryDetails.has(detail)) {
      kind = 'transient-source-error';
    }
    diagnostics = merchantFailureDiagnostics({ failurePhase: phase,
      failureDetail: detail === 'unknown' && kind === 'transient-source-error' ? 'network-error' : detail });
  }
  const count = previous?.status === 'deferred' && previous.failureKind === kind
    ? Math.min(6, (Number(previous.consecutiveFailures) || 0) + 1) : 1;
  // Keep the ordinary retry ladder for isolated DNS errors. At its ceiling
  // only consecutive missing-name observations justify a weekly recheck.
  // Older directory scans recorded the DNS error without structured detail.
  const missingAgain = count === 6 && diagnostics?.failureDetail === 'dns-missing'
    && (previous?.failureDetail === 'dns-missing'
      || (!previous?.failureDetail && /^queryA ENOTFOUND(?:\s|$)/.test(previous?.reason || '')));
  const delay = kind === 'transient-source-error'
    ? (missingAgain ? 7 * DAY : Math.min(72, 6 * 2 ** (count - 1)) * HOUR) : (homepage ? 30 : 14) * DAY;
  return { ...fields, ...diagnostics, recoveryVersion: 1, failureKind: kind, consecutiveFailures: count,
    retryAt: new Date(Math.max(+now + delay, Date.parse(fields.retryAt) || 0,
      Date.parse(previous?.retryAt) || 0)).toISOString() };
}

export function merchantFailureDueAt(row, homepage) {
  const checkedAt = Date.parse(row?.checkedAt);
  if (!Number.isFinite(checkedAt)) return Date.parse(row?.retryAt) || 0;
  if (row.recoveryVersion === 1 && Number.isFinite(Date.parse(row.retryAt))) return Date.parse(row.retryAt);
  // Older timeout rows had no retryAt and accidentally waited the 30-day
  // homepage revisit interval. Derive their due time without fabricating a read.
  return Date.parse(merchantFailureRecovery({ message: row.reason, httpStatus: row.httpStatus,
    retryAt: row.retryAt }, undefined, new Date(checkedAt), homepage).retryAt);
}
