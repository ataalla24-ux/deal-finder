export function retryAfterAt(value, now = new Date()) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const ms = /^\d+$/.test(text) ? +now + Number(text) * 1000
    : /^[a-z]{3}, /i.test(text) ? Date.parse(text) : NaN;
  return Number.isFinite(ms) && ms > +now && ms <= 8640000000000000
    ? new Date(ms).toISOString() : '';
}

export function sourceHttpError(status, retryAfter, now = new Date()) {
  return Object.assign(new Error(`HTTP ${status}`), {
    httpStatus: status,
    retryAt: retryAfterAt(retryAfter, now),
  });
}

export function sourceFailureFields(error) {
  return {
    httpStatus: Number(error?.httpStatus || String(error?.message || error).match(/HTTP (\d{3})/)?.[1] || 0),
    retryAt: error?.retryAt || '',
  };
}

export function merchantOfferHostPauseUntil(url, state, now, powerReport = {}) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  const sameHost = source => {
    try { return new URL(source).hostname.replace(/^www\./, '') === host; }
    catch { return false; }
  };
  let until = 0;
  for (const source of powerReport.sources || []) {
    if (sameHost(source.url) && ['access-denied', 'rate-limited'].includes(source.cooldown?.reason)) {
      const retry = Date.parse(source.cooldown.nextRetryAt);
      if (retry > +now) until = Math.max(until, retry);
    }
  }
  for (const [source, row] of Object.entries(state)) {
    if (!sameHost(source) || ![401, 403, 429].includes(row?.httpStatus)) continue;
    const retry = Math.max(Date.parse(row.checkedAt) + 14 * 86400000, Date.parse(row.retryAt) || 0);
    if (retry > +now) until = Math.max(until, retry);
  }
  return until ? new Date(until).toISOString() : null;
}

export function merchantOfferHostPaused(url, state, now, powerReport = {}) {
  return Boolean(merchantOfferHostPauseUntil(url, state, now, powerReport));
}
