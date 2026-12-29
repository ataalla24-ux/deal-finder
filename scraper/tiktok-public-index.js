import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { retryAfterAt } from './source-http-policy.js';
import { cadenceForecast, preferredQueryFamily, queryFamily } from './tiktok-index-yield.js';
import { buildTavilyTikTokQueries, buildVerifiedTikTokFocusQueries } from './tiktok-public-index-queries.js';
import {
  buildInstagramTavilyQuery, normalizeInstagramTavilyUrl, selectInstagramTavilyProductionQuery,
} from './instagram-tavily-index.js';

const DAY_MS = 86_400_000;
const MAX_RESULTS = 20;
const FREE_PLAN_CREDITS = 1_000;
const REQUEST_INTERVAL_MS = 1_000;
const allowedHosts = new Set(['www.tiktok.com', 'tiktok.com', 'm.tiktok.com']);

export function publicVideoTarget(value) {
  if (typeof value !== 'string' || value.length > 600) return null;
  try {
    const url = new URL(value);
    const match = /^\/@[a-z0-9._-]{2,40}\/video\/([1-9]\d{15,21})\/?$/i.exec(url.pathname);
    if (url.protocol !== 'https:' || url.username || url.password || url.port
        || !allowedHosts.has(url.hostname) || !match) return null;
    return { id: match[1], url: `https://www.tiktok.com${url.pathname.replace(/\/$/, '')}` };
  } catch { return null; }
}

async function readTavilyJson(response) {
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 256_000) {
      await reader.cancel();
      throw new Error('Unexpected public index response size');
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function requestTavilyJson(url, options, { fetcher, clock, isValid }) {
  let response;
  try {
    response = await fetcher(url, {
      ...options, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(15_000),
    });
    const retryAfter = response.headers.get('retry-after');
    if (!response.ok || retryAfter !== null) {
      await response.body?.cancel().catch(() => {});
      const failedAt = clock();
      return { status: response.status === 429 ? 'rate-limited' : 'unavailable', httpStatus: response.status,
        nextRetryAt: retryAfterAt(retryAfter, failedAt) || new Date(+failedAt + DAY_MS).toISOString() };
    }
    const payload = await readTavilyJson(response);
    if (!isValid(payload)) throw new Error('Unexpected Tavily response');
    return { status: 'completed', httpStatus: response.status, payload };
  } catch {
    return { status: 'unavailable', httpStatus: response?.status || 0,
      nextRetryAt: new Date(+clock() + DAY_MS).toISOString() };
  }
}

export function getFreeSearchBudget({ account, key }, now, queryCount, { starts, history } = {}) {
  const nonnegativeInteger = value => Number.isSafeInteger(value) && value >= 0;
  const plan = typeof account?.current_plan === 'string' ? account.current_plan.trim().toLowerCase() : '';
  if (!['researcher', 'free'].includes(plan)) return { refusal: 'account-plan-unrecognized' };
  if (account.plan_limit !== FREE_PLAN_CREDITS) return { refusal: 'account-limit-unconfirmed' };
  if (!nonnegativeInteger(account.plan_usage)) return { refusal: 'account-usage-invalid' };
  if (account.paygo_usage !== 0 || ![0, null].includes(account.paygo_limit)) return { refusal: 'paygo-not-confirmed-off' };
  if (!nonnegativeInteger(key?.usage) || (key.limit !== null && !nonnegativeInteger(key.limit))) {
    return { refusal: 'key-usage-invalid' };
  }

  const keyCredits = key.limit === null ? FREE_PLAN_CREDITS : key.limit - key.usage;
  const remainingCredits = Math.max(0, Math.min(FREE_PLAN_CREDITS - account.plan_usage, keyCredits));
  const finalDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  // Count the current invocation once, plus scheduled 05:15 and 17:15 UTC
  // slots strictly after it through the end of the current UTC month.
  const laterToday = [5 * 60 + 15, 17 * 60 + 15].filter(slot => slot > minutes).length;
  const remainingRunSlots = 1 + laterToday + 2 * (finalDay - now.getUTCDate());
  const planned = Math.ceil(remainingCredits / remainingRunSlots);
  const cadence = cadenceForecast(starts, now, history);
  if (!cadence) return { remainingCredits, remainingRunSlots, plannedQueries: Math.min(queryCount, planned) };
  const expectedSlots = 1 + laterToday + Math.ceil(cadence.startsPerDay * (finalDay - now.getUTCDate()));
  // Missing starts alone do not justify more queries. Require confirmed new
  // campaigns, then catch up by at most 25% of the normal fair share.
  const catchUp = Boolean(preferredQueryFamily(history, now));
  const plannedQueries = Math.min(queryCount, remainingCredits, Math.ceil(remainingCredits / expectedSlots),
    catchUp ? Math.floor(planned * 1.25) : planned);
  return { remainingCredits, remainingRunSlots, expectedRunSlots: expectedSlots, cadence, catchUp, plannedQueries };
}

export async function discoverTikTokLinksViaTavily({
  enabled = false, previous = {}, apiKey = '', freePlanConfirmed = false,
  instagramIndex = undefined, starts, history, verifiedOriginals = [], viennaHandles = [], requireReceipt = false, onIndexRows,
  fetcher = fetch, clock = () => new Date(), sleep = wait,
} = {}) {
  const now = clock();
  const deadline = Math.max(Date.parse(previous?.nextRetryAt) || 0, Date.parse(instagramIndex?.previous?.nextRetryAt) || 0);
  const nextRetryAt = deadline > +now ? new Date(deadline).toISOString() : '';
  const cursor = previous?.nextQueryIndex;
  const nextQueryIndex = Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0;
  const savedFocusIndex = Number.isSafeInteger(previous?.nextFocusIndex) && previous.nextFocusIndex >= 0
    ? previous.nextFocusIndex : undefined;
  const result = { status: 'disabled', nextRetryAt, nextQueryIndex, attemptedQueries: 0, indexRows: 0, links: [],
    ...(savedFocusIndex === undefined ? {} : { nextFocusIndex: savedFocusIndex }) };
  const viennaCursor = previous?.nextViennaFocusIndex;
  if (Number.isSafeInteger(viennaCursor) && viennaCursor >= 0) result.nextViennaFocusIndex = viennaCursor;
  // A preferred query may jump past the exploration cursor at the end of
  // a run. Keep successful positions through a pause, only for this plan.
  const queryPlan = buildTavilyTikTokQueries(now);
  const planId = createHash('sha256').update(JSON.stringify(queryPlan)).digest('hex');
  const saved = previous?.completedAhead;
  const indices = saved?.planId === planId && Array.isArray(saved.indices)
    ? saved.indices.slice(0, queryPlan.length).filter(i => Number.isSafeInteger(i) && i >= 0 && i < queryPlan.length) : [];
  if (indices.length) result.completedAhead = { planId, indices };
  if (!enabled) return result;
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  const accessMode = freePlanConfirmed || apiKey ? 'keyed' : 'keyless';
  const indexRun = { ...result, accessMode };
  const instagramProbe = instagramIndex?.probe === true;
  if (instagramIndex?.previous === null) return { ...indexRun, status: 'shared-index-state-invalid' };
  if (instagramProbe && instagramIndex.previous?.lastProbeAt) return { ...indexRun, status: 'probe-already-attempted' };
  if (instagramProbe && accessMode !== 'keyed') return { ...indexRun, status: 'key-missing' };
  if (accessMode === 'keyed' && !freePlanConfirmed) return { ...indexRun, status: 'free-plan-unconfirmed' };
  if (freePlanConfirmed && !key) return { ...indexRun, status: 'key-missing' };
  if (nextRetryAt) return { ...indexRun, status: 'cooldown' };

  const queries = [...new Set(key ? queryPlan : queryPlan.slice(0, 4))];
  if (!queries.length) return { ...indexRun, status: 'no-search-queries' };
  const attempt = { ...indexRun, queryIndex: nextQueryIndex % queries.length, nextQueryIndex: nextQueryIndex % queries.length };
  const authorization = key ? { Authorization: `Bearer ${key}` } : { 'X-Tavily-Access-Mode': 'keyless' };
  let queryBudget = 1;
  if (key) {
    const usage = await requestTavilyJson('https://api.tavily.com/usage', {
      method: 'GET', headers: authorization,
    }, { fetcher, clock, isValid: value => value && typeof value === 'object' && !Array.isArray(value) });
    attempt.usageChecks = 1;
    attempt.usageHttpStatus = usage.httpStatus;
    attempt.completedQueries = 0;
    attempt.queriesWithCreditUsage = 0;
    attempt.reportedSearchCredits = 0;
    if (usage.status !== 'completed') return { ...attempt, status: usage.status, nextRetryAt: usage.nextRetryAt };
    const budget = getFreeSearchBudget(usage.payload, now, queries.length, { starts, history });
    if (budget.refusal) return { ...attempt, status: 'free-plan-unverified', budgetRefusalReason: budget.refusal };
    attempt.budget = budget;
    queryBudget = budget.plannedQueries;
    if (queryBudget === 0) return { ...attempt, status: 'free-credits-exhausted' };
  }
  if (instagramProbe) queryBudget = 1;
  const instagramSlot = instagramProbe || (key && instagramIndex?.enabled && queryBudget >= 2) ? queryBudget - 1 : -1;
  const canFocus = key && !instagramProbe && queryBudget - Number(instagramSlot >= 0) >= 4;
  const focusQueries = canFocus ? buildVerifiedTikTokFocusQueries(verifiedOriginals, now) : [];
  const focusCursor = Number.isSafeInteger(previous?.nextFocusIndex) && previous.nextFocusIndex >= 0 ? previous.nextFocusIndex : 0;
  const focused = focusQueries.length ? focusQueries[focusCursor % focusQueries.length] : null;
  if (focused) {
    attempt.nextFocusIndex = focusCursor % focusQueries.length;
    attempt.creatorFocus = { eligibleHandles: focusQueries.length, attemptedQueries: 0, completedQueries: 0 };
  }
  // An existing Vienna business is only a query hint. It cannot confer current
  // creator status or prove anything about a video returned by the index.
  const pool = canFocus && !focused && Array.isArray(viennaHandles)
    ? [...new Set(viennaHandles.slice(0, 100).filter(handle => typeof handle === 'string'
      && /^[a-z0-9._]{2,24}$/.test(handle) && /[a-z0-9]/.test(handle) && !handle.endsWith('.') && !handle.includes('..')))] : [];
  const position = pool.length ? (attempt.nextViennaFocusIndex ?? 0) % pool.length : 0;
  if (pool.length) {
    attempt.viennaFocus = { eligibleHandles: pool.length, attemptedQueries: 0, completedQueries: 0, matchingVideoLinks: 0 };
  }
  if (key && !instagramProbe) attempt.videoRows = { invalidOrOtherUrl: 0, repeatedVideo: 0, distinctVideo: 0, beyondLimit: 0 };
  const searchOptions = {
    search_depth: 'basic',
    country: 'austria',
    time_range: 'week',
    include_published_date: true,
    max_age_hours: -1, // Search cached index entries only, without live source fetches.
    max_results: MAX_RESULTS,
    include_domains: ['tiktok.com'],
    include_answer: false,
    include_raw_content: false,
    auto_parameters: false,
    ...(key ? { include_usage: true } : {}),
  };
  const distinct = new Map();
  // Compare ordinary searches using canonical URLs alone. A handle match
  // is a search lead, never evidence of location, freshness or a deal.
  const focusNames = new Set([...pool, ...focusQueries.map(row => row.handle)]);
  const keywordVideos = { month: new Set(), localTag: new Set() };
  attempt.completedQueriesByFamily = {};
  attempt.familiesByVideoId = {};
  const preferred = key && preferredQueryFamily(history, now);
  // Leave room for every budgeted slot even at the end of the month.
  const ordinarySlots = queryBudget - Number(instagramSlot >= 0) - Number(Boolean(focused || pool.length));
  const ahead = new Set(key ? indices.slice(0, queries.length - ordinarySlots) : []);
  const used = new Set(ahead);
  for (let index = 0; index < queryBudget; index++) {
    if (index > 0) await sleep(REQUEST_INTERVAL_MS);
    const forInstagram = index === instagramSlot;
    // Replace one of the existing one-in-four preferred slots; never add a
    // query or consume the Instagram reservation/exploration cursor.
    const forVienna = Boolean(pool.length && !forInstagram && index === 3);
    const forCreator = forVienna || Boolean(focused && !forInstagram && index === 3);
    const productionQuery = forInstagram && !instagramProbe ? selectInstagramTavilyProductionQuery(instagramIndex.previous) : null;
    let selectedIndex = attempt.nextQueryIndex;
    // Spend at most one in four TikTok slots on the best observed family.
    // The ordinary cursor still walks the full query list for exploration.
    const bonus = !forCreator && !forInstagram && preferred && index % 4 === 3;
    if (bonus) {
      for (let offset = 0; offset < queries.length; offset++) {
        const candidate = (attempt.nextQueryIndex + offset) % queries.length;
        if (!used.has(candidate) && queryFamily(queries[candidate]) === preferred) { selectedIndex = candidate; break; }
      }
    }
    while (!forInstagram && used.has(selectedIndex) && used.size < queries.length) selectedIndex = (selectedIndex + 1) % queries.length;
    const query = forInstagram ? productionQuery?.query || buildInstagramTavilyQuery(now)
      : forVienna ? `site:tiktok.com/@${pool[position]}/ Wien Aktion gratis Essen Angebot`
      : forCreator ? focused.query : queries[selectedIndex];
    const family = forInstagram ? null : forVienna ? 'vienna-profile' : queryFamily(query);
    const instagram = forInstagram ? { attemptedQueries: 1, indexRows: 0, links: [] } : null;
    if (instagram) {
      attempt.instagramIndex = instagram;
      if (productionQuery) {
        attempt.tikTokStatus = 'completed';
        instagram.productionQueryId = productionQuery.id;
        instagram.productionQueryPlanVersion = productionQuery.version;
      }
    }
    attempt.attemptedQueries++;
    if (forVienna) attempt.viennaFocus.attemptedQueries = 1;
    else if (forCreator) Object.assign(attempt.creatorFocus, { attemptedQueries: 1, handle: focused.handle, originalUrl: focused.originalUrl });
    const search = await requestTavilyJson('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authorization },
      body: JSON.stringify({ query, ...searchOptions, ...(forInstagram ? { include_domains: ['instagram.com'] } : {}) }),
    }, { fetcher, clock, isValid: value => Array.isArray(value?.results) });
    attempt.httpStatus = search.httpStatus;
    if (instagram) Object.assign(instagram, { status: search.status, httpStatus: search.httpStatus });
    if (search.status !== 'completed') {
      return {
        ...attempt, status: search.status, nextRetryAt: search.nextRetryAt, links: [...distinct.values()],
      };
    }
    const rows = search.payload.results;
    if (instagram) instagram.indexRows = rows.length;
    else attempt.indexRows += rows.length;
    const reportedCredits = search.payload.usage?.credits;
    onIndexRows?.(rows,{platform:instagram?'instagram':'tiktok',
      receipt:Number.isSafeInteger(reportedCredits) && reportedCredits>=0 && reportedCredits<=1});
    if (requireReceipt && (!Number.isSafeInteger(reportedCredits) || reportedCredits < 0)) {
      if (instagram) Object.assign(instagram,{status:'missing-credit-receipt',links:[]});
      return {...attempt, status:'missing-credit-receipt', nextRetryAt:new Date(+clock()+DAY_MS).toISOString(),
        reportedSearchCredits:null, links:[...distinct.values()]};
    }
    if (productionQuery && reportedCredits === 1) instagram.nextProductionQueryCursor = productionQuery.nextCursor;
    if (key) {
      attempt.completedQueries++;
      if (Number.isSafeInteger(reportedCredits) && reportedCredits >= 0) {
        attempt.queriesWithCreditUsage++;
        attempt.reportedSearchCredits += reportedCredits;
        if (instagram) instagram.reportedSearchCredits = reportedCredits;
      }
    }
    if (!instagram) {
      if (forVienna) {
        attempt.viennaFocus.completedQueries = 1;
        if (reportedCredits === 1) attempt.nextViennaFocusIndex = (position + 1) % pool.length;
      } else if (forCreator) {
        attempt.creatorFocus.completedQueries = 1;
        attempt.nextFocusIndex = (focusCursor + 1) % focusQueries.length;
      } else {
        used.add(selectedIndex);
        if (bonus && selectedIndex !== attempt.nextQueryIndex) {
          ahead.add(selectedIndex);
        } else {
          attempt.nextQueryIndex = (selectedIndex + 1) % queries.length;
          while (ahead.delete(attempt.nextQueryIndex)) attempt.nextQueryIndex = (attempt.nextQueryIndex + 1) % queries.length;
        }
        if (ahead.size) attempt.completedAhead = { planId, indices: [...ahead] };
        else delete attempt.completedAhead;
      }
      attempt.completedQueriesByFamily[family] = (attempt.completedQueriesByFamily[family] || 0) + 1;
    }
    // Index result content cannot become deal evidence. Keep exact URLs only.
    const variant = key && !forInstagram && !forCreator && reportedCredits === 1
      ? (/^Wien #/.test(query) ? 'localTag' : 'month') : '';
    if (variant) {
      attempt.keywordYield ||= { overlapVideos: 0 };
      const stats = attempt.keywordYield[variant] ||= {
        completedQueries: 0, indexRows: 0, distinctVideos: 0, matchingFocusVideos: 0,
      };
      stats.completedQueries++;
      stats.indexRows += rows.length;
    }
    if (!instagram && attempt.videoRows) attempt.videoRows.beyondLimit += Math.max(0, rows.length - MAX_RESULTS);
    const matching = new Set();
    for (const row of rows) {
      if (instagram) {
        const url = normalizeInstagramTavilyUrl(row?.url);
        if (url && !instagram.links.includes(url)) instagram.links.push(url);
        continue;
      }
      const target = publicVideoTarget(row?.url);
      if (attempt.videoRows) {
        const bucket = !target ? 'invalidOrOtherUrl' : distinct.has(target.id) ? 'repeatedVideo' : 'distinctVideo';
        attempt.videoRows[bucket]++;
      }
      if (target) {
        if (variant && !keywordVideos[variant].has(target.id)) {
          keywordVideos[variant].add(target.id);
          const stats = attempt.keywordYield[variant];
          stats.distinctVideos++;
          if (focusNames.has(target.url.split('/')[3].slice(1).toLowerCase())) stats.matchingFocusVideos++;
          if (keywordVideos[variant === 'month' ? 'localTag' : 'month'].has(target.id)) attempt.keywordYield.overlapVideos++;
        }
        if (forVienna && target.url.toLowerCase().startsWith(`https://www.tiktok.com/@${pool[position]}/video/`)) {
          matching.add(target.id);
          attempt.viennaFocus.matchingVideoLinks = matching.size;
        }
        if (!distinct.has(target.id)) distinct.set(target.id, target.url);
        const families = attempt.familiesByVideoId[target.id] ||= [];
        if (!families.includes(family)) families.push(family);
      }
    }
    if (key && Number.isSafeInteger(reportedCredits) && reportedCredits > 1) {
      if (instagram) Object.assign(instagram, { status: 'unexpected-search-credit-cost', links: [] });
      return { ...attempt, status: 'unexpected-search-credit-cost',
        nextRetryAt: new Date(+clock() + DAY_MS).toISOString(), links: [...distinct.values()] };
    }
  }
  return { ...attempt, status: 'completed', links: [...distinct.values()] };
}
