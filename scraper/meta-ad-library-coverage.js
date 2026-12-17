import { graphCursor } from './instagram-graph-scan.js';

const HOUR = 3600000;

export function isAdPayloadTooLarge(error) {
  return /reduce the amount of data/i.test(String(error?.message || ''));
}

export function smallerAdPageSize(size) {
  return [1000, 250, 100, 25].find((limit) => limit < size) || 0;
}

// Keep the oldest eligible term first. At most one place per group of
// four can move forward, without mixing head and continuation budgets.
function prioritizeProductiveTerms(terms, queries) {
  for (let slot = 1; slot < terms.length; slot += 4) {
    const index = terms.findIndex((term, i) => i >= slot && queries[term].lastNewOfferAt);
    if (index < 0) break;
    if (index > slot) terms.splice(slot, 0, terms.splice(index, 1)[0]);
  }
}

// A refreshed head must not overwrite an unfinished backfill. Meta does not
// promise chronological order, so every result page is eventually visited.
export async function scanAdLibraryCoverage({ terms, previous = {}, scope, now = new Date(),
  maxRequests = 190, maxPagesPerTerm = 190, headsOnly = false, fetchPage, pageSize = 1000,
  headRescanHours = 1, emptyHeadRescanHours = 3,
  onItem, seen = new Set(), deadline = Infinity, clock = Date.now, safeError = (error) => String(error.message),
}) {
  const state = { version: 1, scope, queries: {} };
  for (const term of terms) {
    const old = previous?.version === 1 && previous.scope === scope ? previous.queries?.[term] : null;
    const won = Date.parse(old?.lastNewOfferAt || '');
    const lastPage = Date.parse(old?.lastPageAt || '');
    const recent = won >= +now - 7 * 24 * HOUR && won <= lastPage && lastPage <= +now
      && old.lastNewOfferAt === new Date(won).toISOString();
    state.queries[term] = {
      lastHeadAt: old?.lastHeadAt || '', lastCompletedAt: old?.lastCompletedAt || '',
      lastPageAt: old?.lastPageAt || '',
      ...(recent ? { lastNewOfferAt: old.lastNewOfferAt } : {}),
      resumeAfter: graphCursor(old?.resumeAfter), pagesSinceHead: Number(old?.pagesSinceHead || 0),
      emptyHead: old?.emptyHead === true,
      pageSize: Math.min(pageSize, Math.max(25, Number(old?.pageSize) || pageSize)),
      retryAt: old?.retryAt || '',
    };
  }
  const raw = [], errors = [], usage = [], selectedTerms = new Set();
  const result = { raw, errors, usage, selectedTerms: [], state, requests: 0, fetched: 0,
    headRequests: 0, backfillRequests: 0, failure: null, budgetDeferred: false, stopReason: '', completedQueries: 0 };
  const visits = new Map();
  const retryAt = (error, fallbackHours) => {
    const hint = String(error?.retryAfter || '').trim();
    const hintedTime = /^\d+(?:\.\d+)?$/.test(hint)
      ? clock() + Number(hint) * 1000 : Date.parse(hint);
    return new Date(Math.max(now.getTime() + fallbackHours * HOUR,
      Number.isFinite(hintedTime) ? hintedTime : 0)).toISOString();
  };
  const canRetry = (query) => !(Date.parse(query.retryAt || '') > now.getTime());
  const regularHours = Number.isFinite(headRescanHours) && headRescanHours >= 1 ? headRescanHours : 1;
  const emptyHours = Number.isFinite(emptyHeadRescanHours) && emptyHeadRescanHours >= 3 ? emptyHeadRescanHours : 3;
  const heads = terms.filter((term) => {
    const query = state.queries[term];
    return canRetry(query)
      && now.getTime() - (Date.parse(query.lastHeadAt) || 0) >= (query.emptyHead ? emptyHours : regularHours) * HOUR;
  }).sort((a, b) => (Date.parse(state.queries[a].lastHeadAt) || 0) - (Date.parse(state.queries[b].lastHeadAt) || 0));
  const tails = terms.filter((term) => state.queries[term].resumeAfter && canRetry(state.queries[term]))
    .sort((a, b) => (Date.parse(state.queries[a].lastPageAt) || 0) - (Date.parse(state.queries[b].lastPageAt) || 0));
  prioritizeProductiveTerms(heads, state.queries);
  prioritizeProductiveTerms(tails, state.queries);
  const queue = heads.map((term) => ({ term, head: true }));
  const backfill = tails.map((term) => ({ term, head: false }));
  // Reserve part of a bounded run for its oldest unfinished cursors even
  // when more query heads are due than the run can visit.
  const backfillShare = Math.max(1, Math.floor(maxRequests / 4));
  const headShare = Math.max(1, Math.floor(maxRequests * 0.75));
  const reservedBackfill = backfill.slice(0, backfillShare);
  if (!headsOnly && reservedBackfill.length) queue.unshift(reservedBackfill.shift());
  queue.splice(Math.min(queue.length, headShare), 0, ...reservedBackfill);
  if (!headsOnly) queue.push(...backfill.slice(backfillShare));
  const queuedBackfills = new Set(queue.filter((entry) => !entry.head).map((entry) => entry.term));
  const attempted = new Set();
  let stoppedByTermLimit = false;
  while (queue.length && result.requests < maxRequests) {
    if (clock() >= deadline) { result.stopReason = 'runtime-deadline'; break; }
    const { term, head } = queue.shift();
    if (!head) queuedBackfills.delete(term);
    const query = state.queries[term];
    const after = head ? '' : query.resumeAfter;
    if ((!head && !after) || !canRetry(query)) continue;
    if ((visits.get(term) || 0) >= maxPagesPerTerm) { stoppedByTermLimit = true; continue; }
    const key = `${term}:${after}:${query.pageSize}`;
    if (attempted.has(key)) continue;
    attempted.add(key);
    selectedTerms.add(term);
    try {
      result.requests += 1;
      if (head) result.headRequests += 1;
      else result.backfillRequests += 1;
      const response = await fetchPage(term, after, query.pageSize);
      query.retryAt = '';
      usage.push(response.usage);
      const rows = Array.isArray(response.payload?.data) ? response.payload.data : [];
      // Empty data is terminal, even when Meta still includes paging hints.
      const nextUrl = rows.length ? response.payload?.paging?.next : '';
      let cursor = '';
      if (nextUrl) {
        const parsed = new URL(nextUrl);
        if (parsed.origin !== 'https://graph.facebook.com' || !/^\/v\d+\.\d+\/ads_archive\/?$/.test(parsed.pathname)) {
          throw new Error('Untrusted Ad Library pagination URL');
        }
        cursor = graphCursor(parsed.searchParams.get('after') || response.payload?.paging?.cursors?.after);
        if (!cursor || cursor === after) throw new Error('Invalid or repeated Ad Library cursor');
      }
      visits.set(term, (visits.get(term) || 0) + 1);
      query.lastPageAt = now.toISOString();
      for (const item of rows) {
        const id = String(item?.id || '');
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        const entry = { ...item, _searchTerm: term, _adLibraryActiveCheckedAt: now.toISOString() };
        result.fetched += 1;
        if (onItem) onItem(entry); else raw.push(entry);
      }
      if (head) {
        query.lastHeadAt = now.toISOString();
        query.emptyHead = rows.length === 0;
        if (!query.resumeAfter) { query.resumeAfter = cursor; query.pagesSinceHead = 1; }
      } else {
        query.resumeAfter = cursor;
        query.pagesSinceHead += 1;
      }
      if (!cursor && !query.resumeAfter) { query.lastCompletedAt = now.toISOString(); result.completedQueries += 1; }
      if (!headsOnly && query.resumeAfter && !queuedBackfills.has(term)) {
        queue.push({ term, head: false });
        queuedBackfills.add(term);
      }
    } catch (error) {
      const failure = { term, status: Number(error.status || 0), code: error.code || '', message: safeError(error) };
      if (isAdPayloadTooLarge(error)) {
        const smaller = smallerAdPageSize(query.pageSize);
        if (smaller) {
          query.pageSize = smaller;
          queue.unshift({ term, head });
          if (!head) queuedBackfills.add(term);
          continue;
        }
        // A heavy query must not stop the other independent searches.
        query.retryAt = retryAt(error, 1);
        errors.push({ ...failure, retryAt: query.retryAt });
        continue;
      }
      errors.push(failure);
      if (error.code === 'SCAN_BUDGET' || [4, 17, 32, 613, 80002].includes(Number(error.code)) || error.status === 429) {
        result.budgetDeferred = true; result.stopReason = 'shared-quota'; break;
      }
      // An expired cursor affects one query, not the credentials of all queries.
      if (after && Number(error.code) === 100) {
        query.resumeAfter = ''; query.lastHeadAt = ''; query.pagesSinceHead = 0;
        continue;
      }
      result.failure = { ...failure, retryAt: retryAt(error, 6) };
      result.stopReason = 'api-error'; break;
    }
  }
  result.selectedTerms = [...selectedTerms];
  result.pendingPages = Object.values(state.queries).filter((query) => query.resumeAfter).length;
  result.dueQueries = heads.filter((term) => state.queries[term].lastHeadAt !== now.toISOString()).length;
  result.stopReason ||= queue.length ? 'request-budget'
    : stoppedByTermLimit ? 'term-page-budget' : headsOnly ? 'seed-complete' : 'relevant-queries-complete';
  return result;
}

export function hasFreshActiveAdEvidence(deal, now = new Date()) {
  const evidence = deal?.evidence;
  const checkedAt = Date.parse(evidence?.activeAdCheckedAt || '');
  const deliveryStart = Date.parse(deal?.pubDate || '');
  if (deal?.originSource !== 'Meta Ad Library API' || evidence?.activeAdStatus !== 'ACTIVE'
    || !/^\d+$/.test(String(evidence.metaAdId || '')) || deal.id !== `meta-ad-${evidence.metaAdId}`
    || !/^(?:deal\.)?meta-ad-delivery-start$/.test(deal.pubDateSource || '') || !Number.isFinite(deliveryStart)
    || deliveryStart > now.getTime() + 600000 || now.getTime() - deliveryStart > 365 * 24 * HOUR
    || !Number.isFinite(checkedAt) || checkedAt > now.getTime() + 60000 || now.getTime() - checkedAt > 24 * HOUR) return false;
  try {
    const url = new URL(deal.url);
    return url.origin === 'https://www.facebook.com' && url.pathname === '/ads/library/'
      && url.searchParams.get('id') === String(evidence.metaAdId)
      && evidence.platforms?.some((platform) => ['instagram', 'facebook'].includes(String(platform).toLowerCase()));
  } catch { return false; }
}
