import { retryAfterAt } from './source-http-policy.js';

const DAY_MS = 86400000;
const LOCAL_RETRY_MS = 4 * 3600000;
const SINGLE_REQUEST = 'single-request';
const transportReasons = new Set(['response-unavailable', 'request-policy-blocked', 'response-http-error',
  'response-too-large', 'empty-response', 'non-json-response', 'response-read-failed', 'request-failed', 'response-timeout',
  'no-search-request', 'unrecognized-search-request', 'ancillary-search-only', 'document-http-error',
  'homepage-origin-mismatch', 'login-wall', 'access-challenge']);
const providerMessageSignals = new Map([
  ['login required', 'login-required'], ['please log in to continue', 'login-required'],
  ['please login your account first', 'login-required'],
  ['too many requests', 'throttled'], ['rate limit exceeded', 'throttled'],
  ['captcha required', 'access-challenge'], ['verify to continue', 'access-challenge'],
  ['access denied', 'access-denied'], ['invalid parameter', 'invalid-parameters'],
  ['invalid parameters', 'invalid-parameters'], ['invalid request', 'invalid-request'],
  ['something went wrong', 'generic-provider-error'], ['try again later', 'retry-later'],
]);
const providerSignals = new Set([...providerMessageSignals.values(), 'unclassified']);
const searchFailureCodes = new Set(['provider-error', 'transport-unavailable', 'invalid-response', 'schema-mismatch']);

export function tikTokRetryAt(retryAfter, now = new Date(), minimumMs = DAY_MS) {
  return new Date(Math.max(+now + minimumMs, Date.parse(retryAfterAt(retryAfter, now)) || 0)).toISOString();
}

export function hasTikTokSingleRequestRetry(previous = {}) {
  const guard = previous.boundedRetry;
  // Older reports expressed the same request cap as a local failure reason.
  return guard?.failures >= 1 && (guard.mode === SINGLE_REQUEST || guard.reason === 'local-request-policy');
}

export function tikTokDirectProbePrevious(previous, now = new Date(), scheduledRun) {
  const failure = previous?.errors?.[0];
  if (!(Date.parse(previous?.nextRetryAt) > +now)
      || !hasTikTokSingleRequestRetry(previous) || previous.attemptedRequests !== 1
      || previous.searchRequests !== 0 || previous.lastSearchResponse != null
      || previous.errors?.length !== 1 || failure?.status !== 0
      || failure.retryAfter != null || failure.retryAt != null) return previous;

  const oldBrowserFilter = previous.transport === 'public-browser-search'
    && previous.blockedExtraRequests > 0 && failure.transportReason === 'request-policy-blocked';
  // In this diagnostic revision, the local homepage URL check was the only
  // source of this error code in the direct transport.
  const oldHomepageCheck = previous.transport === 'direct-browser-search' && previous.navigations === 1
    && previous.checkedBy?.checkoutSha === '05060c270fa89da1247dd0e4fe206a6323f47bf9'
    && failure.transportReason === 'request-failed';
  // The old exact-URL gate rejected the URL enriched by the public page before
  // forwarding any search. Only release the matching scheduled report once.
  const oldDirectUrlCheck = scheduledRun?.runId === '45077824293'
    && scheduledRun.checkoutSha === '93b17460f15e1dc6894726f304fe52c6490f4d2f'
    && !previous.checkedBy && previous.transport === 'direct-browser-search' && previous.navigations === 1
    && previous.homepageNavigation === 'same-origin-redirect' && failure.code === 'transport-unavailable'
    && !failure.transportReason;
  // Retain the single-request limit and let the new attempt record any provider deadline.
  return oldBrowserFilter || oldHomepageCheck || oldDirectUrlCheck ? { ...previous, nextRetryAt: '' } : previous;
}

export function selectTikTokPostVisits(api, webLinks, maxPosts) {
  const knownUrls = new Set(api.rows.map(item => item.data.url));
  const visibleLinks = (api.publicVideoLinks || []).filter(url => !knownUrls.has(url));
  const webCandidates = webLinks.filter(url => !knownUrls.has(url));
  const publicRetryAt = tikTokPublicPostRetryAt(api);
  const allowedVisibleLinks = !publicRetryAt || canReuseRenderedTikTokLinks(api) ? visibleLinks : [];
  const urls = [...new Set([...allowedVisibleLinks, ...(publicRetryAt ? [] : webCandidates)])].slice(0, maxPosts);
  return {
    urls,
    deferredWebVisits: publicRetryAt ? webCandidates.slice(0, maxPosts).filter(url => !urls.includes(url)).length : 0,
  };
}

function canReuseRenderedTikTokLinks(api) {
  const failure = previousTikTokSearchFailure(api);
  if (api.transport !== 'public-browser-search' || !(api.attemptedRequests > 0) || !(api.navigations > 0)
      || api.stoppedReason !== 'transport-unavailable' || failure?.code !== 'transport-unavailable'
      || failure.providerCode != null || failure.retryAfterProvided === true
      || api.retryAfter != null || api.retryAt != null || !Array.isArray(api.errors) || api.errors.length !== 1
      || api.errors.some(item => item.status !== failure.status || item.code !== failure.code
        || item.transportReason !== failure.transportReason || item.providerCode != null
        || item.retryAfter != null || item.retryAt != null)) return false;
  const failedAt = Date.parse(failure.failedAt);
  const stopAt = Date.parse(api.postVisitStop?.retryAt);
  if (!Number.isFinite(failedAt) || (api.postVisitStop && (!Number.isFinite(stopAt) || stopAt > failedAt))) return false;
  const wait = Date.parse(api.nextRetryAt) - failedAt;
  if (wait !== DAY_MS && !(failure.transportReason === 'request-policy-blocked' && wait === LOCAL_RETRY_MS)) return false;
  // The transport exposes these links only after reading the same rendered
  // public page without an access refusal. A local search failure still holds
  // other web/index candidates and the next direct-search attempt.
  const noResultRequest = failure.status === 0 && api.searchRequests === 0 && api.lastSearchResponse == null
    && ['request-policy-blocked', 'no-search-request', 'unrecognized-search-request', 'ancillary-search-only']
      .includes(failure.transportReason);
  const response = api.lastSearchResponse;
  const observedEmpty = failure.status === 200 && failure.transportReason === 'empty-response'
    && failure.retryAfterProvided === false && api.searchRequests > 0
    && response?.status === 200 && response.retryAfterProvided === false
    && ((response.bodyState === 'declared-empty' && response.declaredBytes === 0)
      || (response.bodyState === 'decoded-empty' && response.decodedBytes === 0));
  return noResultRequest || observedEmpty;
}

export function isTikTokSearchLoginOnlyPause(api = {}) {
  const failure = previousTikTokSearchFailure(api);
  const localDeadline = Date.parse(failure?.failedAt) + DAY_MS;
  const expiredKnownPause = api.nextRetryAt === '' && api.searchLoginOnlyPause === true
    && Date.parse(api.publicAccessCheckedAt) >= localDeadline;
  const isLoginRequired = item => item?.status === 200 && item.code === 'provider-error'
    && String(item.providerCode) === '2483' && item.providerSignal === 'login-required'
    && item.authenticatedSearch === undefined
    && !item.transportReason && item.retryAfter == null && item.retryAt == null;
  // Only release this exact locally generated search delay. Missing header
  // evidence, a longer deadline, or another refusal remains a global hold.
  return api.searchLoginOnlyPause !== false && isLoginRequired(failure)
    && (!api.lastFailure || isLoginRequired(api.lastFailure))
    && failure.retryAfterProvided === false && Number.isFinite(Date.parse(failure.failedAt))
    && (Date.parse(api.nextRetryAt) === localDeadline || expiredKnownPause)
    && ['provider-error', 'api-cooldown', 'public-only'].includes(api.stoppedReason)
    && api.retryAfter == null && api.retryAt == null
    && (!api.lastSearchResponse || (api.lastSearchResponse.status === 200
      && api.lastSearchResponse.retryAfterProvided === false))
    && (!api.errors || (Array.isArray(api.errors) && api.errors.every(isLoginRequired)));
}

export function tikTokPublicPostRetryAt(api = {}) {
  const searchRetryAt = isTikTokSearchLoginOnlyPause(api) ? '' : (api.nextRetryAt || '');
  const checkedAt = Date.parse(api.publicAccessCheckedAt) || Date.parse(api.lastFailure?.failedAt) || 0;
  const postStopAt = Date.parse(api.postVisitStop?.retryAt) || 0;
  // Never infer that a refusal on an original video is confined to search.
  // Re-evaluate the stop so a refusal observed later in this run wins as well.
  return postStopAt > checkedAt && postStopAt > (Date.parse(searchRetryAt) || 0)
    ? new Date(postStopAt).toISOString() : searchRetryAt;
}

function priorSearchApi(report) {
  const api = report.apiDiscovery || {};
  // Older full scans did not record the session on the individual failure.
  // A standalone guest diagnostic has its own run ID and retains the full
  // scan's top-level cloudSession, so do not ascribe that session to it.
  const checkedBy = api.lastFailure?.runProvenance?.runId ?? api.checkedBy?.runId;
  const separateProbe = checkedBy && report.runProvenance?.runId
    && String(checkedBy) !== String(report.runProvenance.runId);
  return report.cloudSession?.authenticated === true && api.attemptedRequests > 0
    && !separateProbe && isTikTokSearchLoginOnlyPause(api)
    ? { ...api, searchLoginOnlyPause: false } : api;
}

export function tikTokPublicOnlyAccess(previousReport = {}, now = new Date()) {
  const api = priorSearchApi(previousReport);
  const previousSearchStop = previousReport.searchDiscovery?.postVisitStop;
  const apiStopAt = Date.parse(api.postVisitStop?.retryAt) || 0;
  const searchStopAt = Date.parse(previousSearchStop?.retryAt) || 0;
  const postVisitStop = searchStopAt > apiStopAt ? previousSearchStop : api.postVisitStop;
  const deadline = Math.max(0, Date.parse(api.nextRetryAt) || 0, apiStopAt, searchStopAt);
  const nextRetryAt = deadline > +now ? new Date(deadline).toISOString() : '';
  const lastFailure = previousTikTokSearchFailure(api, previousReport.runProvenance);
  const access = {
    rows: [], errors: [], attemptedRequests: 0, rawItems: 0, nextRetryAt,
    stoppedReason: nextRetryAt ? 'api-cooldown' : 'public-only',
    publicAccessCheckedAt: now.toISOString(),
    // Keep a disqualifying prior observation when resetting this run's errors.
    searchLoginOnlyPause: isTikTokSearchLoginOnlyPause(api),
    ...(postVisitStop ? { postVisitStop } : {}),
    ...(api.nextKeywordIndex !== undefined ? { nextKeywordIndex: api.nextKeywordIndex } : {}),
    ...(hasTikTokSingleRequestRetry(api) ? { boundedRetry: api.boundedRetry } : {}),
    ...(lastFailure ? { lastFailure } : {}),
  };
  access.publicNextRetryAt = tikTokPublicPostRetryAt(access);
  access.stoppedReason = access.publicNextRetryAt ? 'api-cooldown' : 'public-only';
  return access;
}

export function authenticatedTikTokSearchPrevious(previousReport = {}, { verifiedAuthentication = false, now = new Date() } = {}) {
  const api = priorSearchApi(previousReport);
  const stops = [api.postVisitStop, previousReport.searchDiscovery?.postVisitStop].filter(Boolean);
  const activeStop = stops.filter(stop => Date.parse(stop.retryAt) > +now)
    .sort((left, right) => Date.parse(right.retryAt) - Date.parse(left.retryAt))[0];
  const held = activeStop && Date.parse(activeStop.retryAt) > (Date.parse(api.nextRetryAt) || 0)
    ? { ...api, nextRetryAt: new Date(activeStop.retryAt).toISOString(), postVisitStop: activeStop } : api;
  if (verifiedAuthentication !== true || !isTikTokSearchLoginOnlyPause(api)
      || !Number.isFinite(+now) || stops.some(stop => !Number.isFinite(Date.parse(stop.retryAt))
        || Date.parse(stop.retryAt) > +now)) return held;
  const { boundedRetry, ...previous } = api;
  // The caller must establish fresh authentication. Keep the failed guest
  // response and its provenance as evidence; only the local search hold ends.
  return { ...previous, nextRetryAt: '', publicNextRetryAt: '', searchLoginOnlyPause: false,
    authenticatedSearchTransition: { at: now.toISOString(), reason: 'verified-authentication-after-search-login-required' } };
}

export function tikTokDiscoveryHealth(api, search, accepted = 0, { index, publicVisits = [] } = {}) {
  const missedOriginals = publicVisits.length > 0 && !publicVisits.some(visit => visit.originalUrl);
  const publicSearchUnavailable = api.stoppedReason === 'public-only'
    && ((!search.attemptedQueries && index?.status !== 'completed') || missedOriginals);
  const webSearchUnavailable = !search.skippedThisRun && (search.errors?.length || search.nextRetryAt);
  const unavailable = Boolean(api.errors?.length || api.stoppedReason === 'api-cooldown' || tikTokPublicPostRetryAt(api) || webSearchUnavailable
    || publicSearchUnavailable || search.linkStateUnavailable || search.deferredUnavailableOriginals > 0);
  return { status: unavailable ? 'discovery-degraded' : 'completed',
    outputPreserved: (unavailable || Boolean(search.skippedThisRun)) && accepted === 0 };
}

function numericProviderCode(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  const code = String(value);
  return /^-?\d{1,10}$/.test(code) ? code : undefined;
}

function providerMessageSignal(message) {
  if (typeof message !== 'string' || !message.trim()) return undefined;
  if (message.length > 120) return 'unclassified';
  const phrase = message.trim().toLowerCase().replace(/[.!]$/, '').replace(/\s+/g, ' ');
  return providerMessageSignals.get(phrase) || 'unclassified';
}

function searchFailureEvidence(failure, { failedAt, runProvenance, retryAfterProvided } = {}) {
  if (!searchFailureCodes.has(failure?.code)) return undefined;
  const status = Number(failure.status);
  const providerCode = numericProviderCode(failure.providerCode);
  return {
    status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0,
    code: failure.code,
    ...(providerCode !== undefined ? { providerCode } : {}),
    ...(providerSignals.has(failure.providerSignal) ? { providerSignal: failure.providerSignal } : {}),
    ...(transportReasons.has(failure.transportReason) ? { transportReason: failure.transportReason } : {}),
    ...(failure.authenticatedSearch === true ? { authenticatedSearch: true } : {}),
    failedAt: Number.isFinite(Date.parse(failedAt)) ? new Date(failedAt).toISOString() : null,
    ...(typeof retryAfterProvided === 'boolean' ? { retryAfterProvided } : {}),
    runProvenance: runProvenance || null,
  };
}

export function previousTikTokSearchFailure(previous = {}, previousRunProvenance) {
  if (previous.lastFailure) return searchFailureEvidence(previous.lastFailure, previous.lastFailure);
  if (!(previous.attemptedRequests > 0) || !Array.isArray(previous.errors)) return undefined;
  return searchFailureEvidence(previous.errors.at(-1), {
    failedAt: previous.boundedRetry?.failedAt,
    retryAfterProvided: previous.lastSearchResponse?.retryAfterProvided,
    runProvenance: previous.checkedBy === undefined ? previousRunProvenance : previous.checkedBy,
  });
}

export function parseTikTokSearchResponse(result = {}) {
  const status = Number(result.status || 0);
  if (!result.ok) return { error: status >= 400 ? `HTTP ${status}` : 'Empty or non-JSON TikTok response', code: 'transport-unavailable',
    transportReason: transportReasons.has(result.transportReason) ? result.transportReason : 'response-unavailable' };
  const body = result.body;
  if (!body || typeof body !== 'object') return { error: 'Missing TikTok response object', code: 'invalid-response' };
  const providerStatus = body.status_code ?? body.statusCode;
  const providerCode = numericProviderCode(providerStatus);
  if (providerStatus !== undefined && (providerCode === undefined || Number(providerCode) !== 0)) {
    return { error: 'TikTok returned a provider error', code: 'provider-error',
      providerCode, providerSignal: providerMessageSignal(body.status_msg ?? body.statusMsg) };
  }
  const batch = [body.data, body.item_list, body.itemList, body.data?.item_list, body.data?.itemList].find(Array.isArray);
  if (!batch) return { error: 'Unrecognized TikTok search payload', code: 'schema-mismatch' };
  return { batch, hasMore: body.has_more ?? body.hasMore, providerCode: providerStatus ?? null };
}

export async function runTikTokApiDiscovery({ keywords, request, normalize, wait = async () => {},
  previous = {}, now, clock = () => now ?? new Date(), pages = 3, count = 30, maxCandidates = 1200,
  fullKeywordScan = false, verifiedAuthentication = false, runProvenance, previousRunProvenance } = {}) {
  const boundedRetry = hasTikTokSingleRequestRetry(previous);
  const useFullScan = fullKeywordScan && !boundedRetry;
  const result = { rows: [], errors: [], attemptedRequests: 0, emptyResponses: 0,
    rawItems: 0, normalizedItems: 0, ignoredItems: 0, stoppedReason: '', nextRetryAt: '',
    nextKeywordIndex: Math.max(0, Math.floor(Number(previous.nextKeywordIndex) || 0)) };
  if (Date.parse(previous.nextRetryAt) > +clock()) {
    const lastFailure = previousTikTokSearchFailure(previous, previousRunProvenance);
    return { ...result, stoppedReason: 'api-cooldown', nextRetryAt: previous.nextRetryAt,
      searchLoginOnlyPause: isTikTokSearchLoginOnlyPause(previous),
      ...(lastFailure ? { lastFailure } : {}),
      ...(previous.postVisitStop ? { postVisitStop: previous.postVisitStop } : {}),
      ...(boundedRetry ? { boundedRetry: { mode: SINGLE_REQUEST, failures: previous.boundedRetry.failures } } : {}) };
  }
  const seen = new Set();
  const start = !useFullScan && keywords.length ? result.nextKeywordIndex % keywords.length : 0;
  const keywordLimit = boundedRetry ? Math.min(keywords.length, 1) : keywords.length;
  const pageLimit = boundedRetry ? Math.min(pages, 1) : pages;
  let consecutiveEmpty = 0;
  for (let index = 0; index < keywordLimit; index++) {
    const keywordIndex = (start + index) % keywords.length;
    const keyword = keywords[keywordIndex];
    result.nextKeywordIndex = (keywordIndex + 1) % keywords.length;
    for (let pageIndex = 0; pageIndex < pageLimit; pageIndex++) {
      const offset = pageIndex * count;
      if (result.attemptedRequests) await wait(useFullScan ? 350 : 1000);
      result.attemptedRequests++;
      if (runProvenance) result.checkedBy = runProvenance;
      let response, parsed;
      try {
        response = await request({ keyword, offset, count });
        parsed = parseTikTokSearchResponse(response);
      } catch {
        parsed = { error: 'TikTok search request failed or timed out', code: 'transport-unavailable' };
      }
      if (parsed.error) {
        const status = Number(response?.status || 0);
        const retryAfter = response?.retryAfter;
        const failedAt = clock();
        const localPolicyBlocked = status === 0 && parsed.transportReason === 'request-policy-blocked'
          && (retryAfter === '' || retryAfter == null);
        const failure = { status, code: parsed.code, providerCode: parsed.providerCode, providerSignal: parsed.providerSignal,
          ...(parsed.transportReason ? { transportReason: parsed.transportReason } : {}) };
        // Only a refusal of a guest request can be resolved by signing in.
        // Bind this evidence to the failed request, not the next session.
        if (verifiedAuthentication === true) {
          failure.authenticatedSearch = true;
          result.searchLoginOnlyPause = false;
        }
        result.errors.push({ keyword, offset, error: parsed.error, ...failure });
        // Null is an observed absent header. Some local transport failures use an empty placeholder.
        result.lastFailure = searchFailureEvidence(failure, { failedAt: failedAt.toISOString(), runProvenance,
          retryAfterProvided: retryAfter === null ? false : retryAfter ? true : undefined });
        result.stoppedReason = parsed.code;
        result.nextRetryAt = tikTokRetryAt(retryAfter, failedAt, localPolicyBlocked && !boundedRetry ? LOCAL_RETRY_MS : DAY_MS);
        if (localPolicyBlocked || boundedRetry) {
          result.boundedRetry = { mode: SINGLE_REQUEST, failures: boundedRetry ? 2 : 1 };
        }
        return result;
      }
      result.rawItems += parsed.batch.length;
      for (const raw of parsed.batch) {
        const item = normalize(raw);
        if (!item) { result.ignoredItems++; continue; }
        result.normalizedItems++;
        // Handles may change between index entries. Count the video only once
        // and keep its first normalized row. Preserve URL keys for other inputs.
        const id = /^https:\/\/www\.tiktok\.com\/@[\w.-]{1,40}\/video\/(\d+)\/?$/.exec(item.url)?.[1];
        const key = id ? 'video:' + id : 'url:' + item.url;
        if (seen.has(key)) continue;
        seen.add(key);
        result.rows.push({ keyword, offset, data: item });
        if (result.rows.length >= maxCandidates) return { ...result, stoppedReason: 'candidate-limit' };
      }
      if (parsed.batch.length === 0) {
        result.emptyResponses++;
        if (!useFullScan && ++consecutiveEmpty >= 5) return { ...result, stoppedReason: 'empty-search-sample' };
        break;
      }
      consecutiveEmpty = 0;
      if (parsed.hasMore === false || parsed.hasMore === 0) break;
    }
  }
  return result;
}
