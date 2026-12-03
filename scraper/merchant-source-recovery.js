import { sourceFailureFields } from './source-http-policy.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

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
export function merchantFailureRecovery(error, previous, now, homepage) {
  const fields = sourceFailureFields(error);
  const kind = failureKind(error, fields.httpStatus);
  const count = previous?.status === 'deferred' && previous.failureKind === kind
    ? Math.min(6, (Number(previous.consecutiveFailures) || 0) + 1) : 1;
  const delay = kind === 'transient-source-error'
    ? Math.min(72, 6 * 2 ** (count - 1)) * HOUR : (homepage ? 30 : 14) * DAY;
  return { ...fields, recoveryVersion: 1, failureKind: kind, consecutiveFailures: count,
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
