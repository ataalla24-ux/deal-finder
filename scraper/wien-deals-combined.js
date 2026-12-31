import { sharedInstagramFetch, fetchWithGraphRequestTimeout, supportsHashtagAdmission } from './instagram-shared-quota.js';
import { hashtagFetch, hashtagProgress, retryOrder } from './instagram-hashtag-recovery.js';
import '../sentry/instrument.mjs';

import { createGraphRequestBudget, createGraphScanStore, scanGraphSource, boundedInteger } from './instagram-graph-scan.js';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalInstagramPostKey } from './deal-evidence-utils.js';
import {combinedWork} from './wien-combined-work.js';
import {collectorState} from './discovery-collector-state.js';
import { isFoodDrinkSource } from './food-discovery-utils.js';
import { DAILY_VIENNA_START, DAILY_VIENNA_TAGS } from './instagram-daily-priorities.js';
import { COMBINED_FOOD_HASHTAGS, foodGraphHashtags, isDedicatedFoodHashtag } from './instagram-food-source-policy.js';
import { activeViennaTags, isViennaRotationActive } from './instagram-vienna-hashtags.js';
import {
  buildConfig,
  HASHTAG_FIELDS,
  hashtagFallbackMode,
  normalizeGraphMediaItem,
  pruneSourceFailures,
} from './meta-instagram-deals.js';
import {
  enrichInstagramGraphMedia,
  extractInstagramMediaAssets,
} from './instagram-media-evidence.js';
import {
  buildPipelineRunReport,
  writeFailedPipelineRunReport,
  writePipelineRunReport,
} from './pipeline-run-report-utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const OUTPUT_PATH = path.join(DOCS_DIR, 'deals-pending-wien-combined.json');
const REPORT_PATH = path.join(DOCS_DIR, 'wien-deals-combined-report.json');
const MEDIA_CACHE_PATH = path.join(DOCS_DIR, 'wien-deals-combined-media-cache.json');
const META_STATE_PATH = path.join(DOCS_DIR, 'meta-instagram-state.json');
const SOURCE_KEY = 'wien-combined';
const SOURCE_LABEL = 'Wien Deals Combined';
const GRAPH_ORIGIN = 'Wien Deals Combined Graph';
const HOUR_MS = 3_600_000;
const RUN_STARTED_AT = new Date();
const HASHTAG_MEDIA_FIELD_VARIANTS = [
  { mode: 'originals', fields: HASHTAG_FIELDS.originals },
  { mode: 'media-url', fields: HASHTAG_FIELDS.rootOriginal },
  { mode: 'basic', fields: HASHTAG_FIELDS.basic },
];
const RESCUABLE_REJECTIONS = new Set([
  'missing-text',
  'no-concrete-offer',
  'missing-vienna-evidence',
]);
const DEFAULT_HASHTAGS = COMBINED_FOOD_HASHTAGS;

function cleanText(value, maxLength = 1200) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function parseHashtags(value) {
  const hashtags = String(value || '')
    .split(/[\s,;]+/)
    .map((entry) => entry.replace(/^#/, '').trim().toLowerCase())
    .filter((entry) => /^[a-z0-9_.äöüß-]{2,80}$/i.test(entry));
  return [...new Set(String(value || '').trim() ? hashtags : DEFAULT_HASHTAGS)].slice(0, 30);
}

export function orderCombinedHashtags(hashtags, scanStore) {
  const lastAttempt = tag => Date.parse(scanStore.get(`hashtag:${tag}`).checkpoint?.lastAttemptAt || '') || 0;
  const oldestFirst = [...hashtags].sort((a, b) => lastAttempt(a) - lastAttempt(b));
  const isFood = tag => isFoodDrinkSource(tag) || tag === 'essenwien';
  const food = oldestFirst.filter(isFood);
  const other = oldestFirst.filter(tag => !isFood(tag));
  const ordered = [];
  // Two food searches before one broader discovery search, rotating within
  // both lanes so a short quota does not always revisit the same hashtags.
  while (food.length || other.length) {
    ordered.push(...food.splice(0, 2), ...other.splice(0, 1));
  }
  return ordered;
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tempPath, filePath);
}

function readJson(filePath, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function canRetainCombinedDeal(deal, now, config) {
  if (deal.originSource !== GRAPH_ORIGIN || deal.viennaVerified !== true
      || !canonicalInstagramPostKey(deal.url) || !deal.title || !deal.description) return false;
  const age = +now - Date.parse(deal.sourcePublishedAt || deal.pubDate);
  if (!Number.isFinite(age) || age < 0) return false;
  const expiry = Date.parse(deal.expires || deal.validUntil);
  if (deal.expirySource === 'short-review-ttl') {
    return expiry > +now && age <= Math.min(config.maxOrganicAgeHours, config.unknownExpiryTtlHours) * HOUR_MS;
  }
  if (deal.expiryKind === 'recurring' && !Number.isFinite(expiry)) {
    return age <= config.maxOrganicAgeWithExpiryDays * 24 * HOUR_MS;
  }
  return expiry > +now && age <= config.maxOrganicAgeWithExpiryDays * 24 * HOUR_MS;
}

function cachedOfferAgrees(prior, current) {
  const evidenceFields = ['title', 'description', 'caption', 'type', 'validFrom', 'expirySource', 'expiryKind', 'sourcePublishedAt'];
  if (current.expirySource !== 'short-review-ttl') evidenceFields.push('expires', 'validUntil');
  return evidenceFields.every(field => cleanText(prior[field], 4000) === cleanText(current[field], 4000));
}

function mediaEvidenceCache(options, mediaCachePath) {
  if (options.mediaCache && typeof options.mediaCache === 'object') return options.mediaCache;
  if (options.write === false) return {};
  const shared = readJson(META_STATE_PATH)?.mediaEvidence;
  const ownPayload = readJson(mediaCachePath);
  const own = ownPayload?.mediaEvidence || ownPayload;
  return {
    ...(shared && typeof shared === 'object' ? shared : {}),
    ...(own && typeof own === 'object' ? own : {}),
  };
}

function isFreshMediaRescueCandidate(item, now, maxAgeHours) {
  const timestamp = Date.parse(cleanText(item?.timestamp, 80));
  if (!Number.isFinite(timestamp) || timestamp > now.getTime() + 10 * 60 * 1000) return false;
  return now.getTime() - timestamp <= maxAgeHours * 60 * 60 * 1000;
}

function emptyMediaReport(status = 'disabled', error = '') {
  return {
    status,
    eligible: 0,
    selected: 0,
    cached: 0,
    analyzed: 0,
    withOcrText: 0,
    withVisionImages: 0,
    aiCalls: 0,
    visionCalls: 0,
    aiAccepted: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    errors: error ? [cleanText(error, 180)] : [],
    warnings: [],
  };
}

async function graphRequest(pathname, params, options) {
  const url = new URL(`https://graph.facebook.com/${options.graphVersion}/${pathname.replace(/^\//, '')}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  url.searchParams.set('access_token', options.accessToken);
  const response = await fetchWithGraphRequestTimeout(options.fetchImpl, url, {
    headers: { accept: 'application/json' },
  }, options.timeoutMs);
  let payload = {};
  try {
    payload = await response.json();
  } catch (error) {
    if (['TimeoutError', 'AbortError'].includes(error?.name)) throw error;
  }
  if (!response.ok || payload?.error) {
    const message = cleanText(payload?.error?.message || `HTTP ${response.status}`, 500);
    const code = Number(payload?.error?.code || response.status || 0);
    const error = new Error(`Meta Graph ${code}: ${message}`);
    error.code = code;
    error.status = response.status;
    error.retryAfter = response.headers.has('retry-after');
    throw error;
  }
  return payload;
}

async function graphHashtagMediaRequest(pathname, params, options) {
  let lastUnsupportedFieldError = null;
  let fieldReduction = true;
  for (const variant of HASHTAG_MEDIA_FIELD_VARIANTS) {
    try {
      const payload = await graphRequest(pathname, { ...params, fields: variant.fields }, options);
      return { payload, fieldMode: variant.mode, fieldReduction: !!lastUnsupportedFieldError && fieldReduction };
    } catch (error) {
      if (Number(error?.code || 0) !== 100 || error.retryAfter || error.status !== 400) throw error;
      fieldReduction &&= !!hashtagFallbackMode(error.message);
      lastUnsupportedFieldError = error;
    }
  }
  throw lastUnsupportedFieldError || new Error('Meta Graph rejected all hashtag media field variants');
}

function isReducibleGraphLoadError(error) {
  const message = cleanText(error?.message || error, 600);
  return (Number(error?.code || 0) === 1 && /reduce the amount of data/i.test(message))
    || /(?:aborted due to timeout|timed? out|timeout)/i.test(message)
    || ['AbortError', 'TimeoutError'].includes(cleanText(error?.name, 40));
}

async function graphHashtagMediaRequestWithAdaptiveLimit(pathname, params, options) {
  const requestedLimit = Math.max(1, Number(params.limit || 30));
  const limits = [...new Set([
    requestedLimit,
    Math.min(requestedLimit, 15),
    Math.min(requestedLimit, 10),
  ])];
  for (const limit of limits) {
    try {
      const result = await graphHashtagMediaRequest(pathname, { ...params, limit }, options);
      return { ...result, requestedLimit, appliedLimit: limit };
    } catch (error) {
      if (error?.retryAfter || [401,403,429].includes(error?.status) || !isReducibleGraphLoadError(error)) throw error;
    }
  }
  const basicLimit = limits.at(-1) || requestedLimit;
  const payload = await graphRequest(pathname, {
    ...params,
    limit: basicLimit,
    fields: HASHTAG_FIELDS.basic,
  }, options);
  return {
    payload,
    fieldMode: 'basic',
    requestedLimit,
    appliedLimit: basicLimit,
  };
}

function rejectionCounts(rejected) {
  const counts = {};
  for (const item of rejected) {
    const reason = cleanText(item.reason, 120) || 'rejected';
    counts[reason] = (counts[reason] || 0) + 1;
  }
  return counts;
}

function isQuotaDeferral(error) {
  return (error?.code === 'SCAN_BUDGET' && error.quotaReason !== 'unavailable')
    || error?.retryAfter || error?.status === 429 || [4, 17, 32, 613, 80002].includes(error?.code);
}

export async function runWienDealsCombined(options = {}) {
  const env = options.env || process.env;
  const now = options.now instanceof Date ? options.now : new Date();
  const clock = options.clock || (() => options.now ? now : new Date());
  const accessToken = cleanText(env.INSTAGRAM_ACCESS_TOKEN || env.INSTAGRAM_GRAPH_ACCESS_TOKEN, 1000);
  const userId = cleanText(env.INSTAGRAM_USER_ID || env.INSTAGRAM_GRAPH_USER_ID, 120);
  const graphVersion = cleanText(env.META_GRAPH_VERSION || 'v26.0', 20);
  // Use a food-only subset of the main collector's reviewed hashtag pool.
  let hashtags = parseHashtags(env.WIEN_COMBINED_GRAPH_HASHTAGS);
  const full = hashtags.length === DEFAULT_HASHTAGS.length && DEFAULT_HASHTAGS.every(tag => hashtags.includes(tag));
  // The full deployed list opts into all reviewed daily food sources.
  // Never expand a custom subset, even if none of its names is available.
  if (+now >= DAILY_VIENNA_START) {
    hashtags = DAILY_VIENNA_TAGS.filter(tag => isDedicatedFoodHashtag(tag) && (full || hashtags.includes(tag)));
  } else if (env.META_INSTAGRAM_FOOD_SOURCES_ONLY === '1') {
    hashtags = foodGraphHashtags(hashtags, []).filter(isDedicatedFoodHashtag);
  }
  const configuredTags = hashtags;
  const metaState = isViennaRotationActive(now) ? options.metaState || readJson(META_STATE_PATH) : {};
  const failures = pruneSourceFailures(metaState?.sourceFailures, now).hashtags;
  hashtags = activeViennaTags(configuredTags, now).filter(tag => !(Date.parse(failures[tag]?.cooldownUntil) > +now));
  const pausedTags = new Set(configuredTags.filter(tag => !hashtags.includes(tag)));
  const maxMediaPerHashtag = Math.max(5, Math.min(50, Number(env.WIEN_COMBINED_MEDIA_PER_HASHTAG || 30)));
  const maxDeals = Math.max(1, Math.min(80, Number(env.WIEN_COMBINED_MAX_DEALS || 40)));
  const timeoutMs = Math.max(3000, Number(env.WIEN_COMBINED_GRAPH_TIMEOUT_MS || 12000));
  const fetchImpl = sharedInstagramFetch(options.fetchImpl || globalThis.fetch, env, { lane: SOURCE_KEY });
  const outputPath = options.outputPath || OUTPUT_PATH;
  const reportPath = options.reportPath || REPORT_PATH;
  const mediaCachePath = options.mediaCachePath || MEDIA_CACHE_PATH;
  const previousPayload = options.previousPayload || (options.write === false ? {} : readJson(outputPath));
  const previousDeals = Array.isArray(previousPayload.deals) ? previousPayload.deals : [];

  if (!accessToken || !userId) throw new Error('Instagram Graph access token or user id is missing');
  if (typeof fetchImpl !== 'function') throw new Error('Fetch implementation is missing');

  const collectorConfig = buildConfig({
    ...env,
    INSTAGRAM_ACCESS_TOKEN: accessToken,
    INSTAGRAM_USER_ID: userId,
    META_GRAPH_VERSION: graphVersion,
    META_INSTAGRAM_MAX_POST_AGE_HOURS: '72',
    META_INSTAGRAM_MAX_POST_AGE_WITH_EXPIRY_DAYS: '7',
    META_INSTAGRAM_UNKNOWN_EXPIRY_TTL_HOURS: env.META_INSTAGRAM_UNKNOWN_EXPIRY_TTL_HOURS || '72',
    META_INSTAGRAM_ALLOW_WATCHLIST_VIENNA: '0',
    META_INSTAGRAM_MEDIA_MAX_POSTS_PER_RUN: env.WIEN_COMBINED_MEDIA_MAX_POSTS_PER_RUN || '18',
    META_INSTAGRAM_MEDIA_MAX_ASSETS_PER_POST: env.WIEN_COMBINED_MEDIA_MAX_ASSETS_PER_POST || '3',
    META_INSTAGRAM_MEDIA_MAX_VIDEO_FRAMES: env.WIEN_COMBINED_MEDIA_MAX_VIDEO_FRAMES || '3',
    META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_RUN: env.WIEN_COMBINED_MEDIA_LLM_MAX_CALLS_PER_RUN || '8',
    META_INSTAGRAM_MEDIA_LLM_MIN_CONFIDENCE: env.WIEN_COMBINED_MEDIA_LLM_MIN_CONFIDENCE || '0.84',
  }, now);
  const budget = createGraphRequestBudget(fetchImpl, { maxRequests: boundedInteger(env.WIEN_COMBINED_MAX_GRAPH_REQUESTS, 80, 1, 300), usageThreshold: collectorConfig.graphUsageThreshold });
  const scanStore = createGraphScanStore({
    ownPath: options.scanStatePath || path.join(DOCS_DIR, 'wien-combined-scan-state.json'),
    peerPath: options.peerScanStatePath || path.join(DOCS_DIR, 'meta-instagram-scan-state.json'),
    scope: `${graphVersion}:${userId}`, now, write: options.write !== false, state: options.scanState,
  });
  const progress = isViennaRotationActive(now) && hashtagProgress({ now, scope: `${graphVersion}:${userId}`,
    scanStore, previous: metaState?.hashtagRecovery, failures });
  const catchUp = progress && supportsHashtagAdmission(fetchImpl)
    ? progress.catchUp.filter(tag => configuredTags.includes(tag)) : [];
  for (const tag of catchUp) pausedTags.delete(tag);
  hashtags = orderCombinedHashtags([...hashtags, ...catchUp], scanStore)
    .sort((a, b) => retryOrder(progress?.retry, a, b));
  const sourceResults = [];
  const maxTags = Math.min(8, collectorConfig.maxHashtagsPerRun);
  let admittedTags = 0;
  const graphEntries = new Map();
  // Read-only validation uses neither production keys nor production state.
  const work=combinedWork(options.work || (options.write===false ? collectorState(SOURCE_KEY,null,{now}) : undefined),now);
  let fetchedPosts = 0;
  let cachedGraphPosts = 0;
  let budgetDeferred = false;
  let quotaPause = null;

  for (const hashtag of hashtags) {
    // Stay inside the same eight-name ceiling even as the fixed food set grows.
    if (admittedTags >= maxTags) {
      pausedTags.add(hashtag);
      continue;
    }
    const tagFetch = hashtagFetch(budget.fetch, hashtag, clock, catchUp.includes(hashtag));
    const cached = scanStore.get('hashtag:' + hashtag);
    const canReplay = Array.isArray(cached.rows) && !cached.report?.incomplete
      && +now - Date.parse(cached.updatedAt) < collectorConfig.scanCacheMinutes * 60000;
    if (!tagFetch || (progress?.cooling?.has(hashtag) && !canReplay)) {
      pausedTags.add(hashtag);
      continue;
    }
    // The slot may close after ID lookup but before the media request. That
    // search still counts even though it produces no sourceResults row.
    admittedTags++;
    const requestOptions = { accessToken, graphVersion, fetchImpl: tagFetch, timeoutMs };
    try {
      let hashtagId = '';
      const scan = await scanGraphSource({
        key: `hashtag:${hashtag}`, store: scanStore, now, observationClock: clock,
        cacheMinutes: collectorConfig.scanCacheMinutes, maxPages: collectorConfig.maxPagesPerSource,
        refreshHours: collectorConfig.scanRefreshHours,
        fetchPage: async (after) => {
          // A quota stop inhibits fresh requests, but still allows complete,
          // fresh peer snapshots for other hashtags to be processed.
          if (quotaPause) throw quotaPause;
          // Resolve only when paging is needed. A fresh peer snapshot costs no
          // search request and leaves the shared quota for unvisited sources.
          if (!hashtagId) {
            const search = await graphRequest('ig_hashtag_search', { user_id: userId, q: hashtag }, requestOptions);
            hashtagId = cleanText(search?.data?.[0]?.id, 120);
            if (!hashtagId) throw Object.assign(new Error('Hashtag not found'), { code: 24 });
          }
          const response = await graphHashtagMediaRequestWithAdaptiveLimit(`${hashtagId}/recent_media`, {
            user_id: userId, limit: maxMediaPerHashtag, ...(after ? { after } : {}),
          }, requestOptions);
          if (!Array.isArray(response.payload?.data)) throw new Error('Meta hashtag returned no media collection');
          work.record(response.payload.data,hashtag);
          return { ...response.payload, fieldMode: response.fieldMode, fieldReduction: response.fieldReduction, appliedLimit: response.appliedLimit };
        },
      });
      const mediaResponse = scan.lastResponse;
      const rows = scan.rows;
      if(scan.pageError?.intakeFailed) throw scan.pageError;
      if(scan.report.cacheHit) work.record(rows,hashtag);
      if (isQuotaDeferral(scan.pageError)) {
        quotaPause = scan.pageError;
        budgetDeferred = true;
      }
      const reusedAfterPause = quotaPause !== null && scan.report.cacheHit === true;
      if (scan.report.cacheHit) cachedGraphPosts += rows.length;
      fetchedPosts += rows.length;
      for (const raw of rows) {
        const key = canonicalInstagramPostKey(raw?.permalink) || cleanText(raw?.id, 160);
        if (!key) continue;
        const existing = graphEntries.get(key);
        if (existing) {
          existing.hashtags.add(hashtag);
          existing.reusedAfterPause &&= reusedAfterPause;
          if (existing.cached && !scan.report.cacheHit) {
            existing.item = raw;
            existing.cached = false;
          }
          continue;
        }
        graphEntries.set(key, {
          key,
          item: raw,
          context: { sourceType: 'hashtag', sourceName: `#${hashtag}`, account: null },
          hashtags: new Set([hashtag]),
          reusedAfterPause,
          cached: scan.report.cacheHit === true,
        });
      }
      sourceResults.push({
        hashtag,
        status: scan.pageError ? 'partial' : 'ok',
        coverage: scan.report,
        ...(scan.pageError ? { error: cleanText(scan.pageError.message, 500) } : {}),
        fetched: rows.length,
        accepted: 0,
        mediaFieldMode: mediaResponse.fieldMode,
        mediaLimit: mediaResponse.appliedLimit,
      });
    } catch (error) {
      if(error.intakeFailed) throw error;
      if (error?.code === 'HASHTAG_SLOT') {
        pausedTags.add(hashtag);
        continue;
      }
      const deferred = isQuotaDeferral(error);
      if (deferred) {
        quotaPause = error;
        budgetDeferred = true;
      }
      const notFound = Number(error?.code || 0) === 24;
      sourceResults.push({
        hashtag,
        status: deferred ? 'deferred' : notFound ? 'not-found' : 'error',
        fetched: 0,
        accepted: 0,
        ...(notFound
          ? { detail: cleanText(error?.message || error, 500) }
          : { error: cleanText(error?.message || error, 500) }),
      });
    }
  }

  const incompleteHashtags = new Set(sourceResults
    .filter(source => ['partial', 'deferred'].includes(source.status) || source.coverage?.incomplete)
    .map(source => `#${source.hashtag}`));
  // Absence from today's window supplies no evidence that an earlier offer
  // has ended. The normal expiry, age, origin and dedup guards still apply.
  for (const tag of pausedTags) incompleteHashtags.add('#' + tag);
  if (full && +now >= DAILY_VIENNA_START) {
    // A retired default is no evidence that an unexpired prior deal ended.
    for (const tag of DEFAULT_HASHTAGS) if (!configuredTags.includes(tag)) incompleteHashtags.add('#' + tag);
  }
  const pausedHashtags = [...pausedTags];
  const windowDeferred = sourceResults.length === 0;
  hashtags = hashtags.filter(tag => !pausedTags.has(tag));
  const previousByPost = new Map(previousDeals.map(deal => [canonicalInstagramPostKey(deal.url), deal]));
  const previousByMedia = new Map(previousDeals.filter(deal => deal.evidence?.mediaId)
    .map(deal => [deal.evidence.mediaId, deal]));
  const observedMedia = new Set([...graphEntries.values()].map(entry => cleanText(entry.item?.id, 160)).filter(Boolean));
  const retained = new Map();
  const retainedMedia = new Set();
  function retain(deal) {
    if (!canRetainCombinedDeal(deal, now, collectorConfig)) return;
    const key = canonicalInstagramPostKey(deal.url);
    const mediaId = deal.evidence?.mediaId;
    if (retained.has(key) || mediaId && retainedMedia.has(mediaId)) return;
    retained.set(key, deal);
    if (mediaId) retainedMedia.add(mediaId);
  }
  for (const deal of previousDeals) {
    if ((budgetDeferred || incompleteHashtags.has(deal.evidence?.sourceName))
        && !graphEntries.has(canonicalInstagramPostKey(deal.url)) && !observedMedia.has(deal.evidence?.mediaId)) retain(deal);
  }
  const successfulSources = sourceResults.filter((source) => ['ok', 'partial'].includes(source.status)).length;
  const failedSources = sourceResults.filter((source) => ['error', 'partial'].includes(source.status));
  work.resume(graphEntries,successfulSources===0 || budgetDeferred);
  if (successfulSources === 0) {
    const deferred = windowDeferred || (budgetDeferred && failedSources.length === 0);
    // Local checks may still account for stored originals. Neither a provider
    // failure nor a quota pause permits a new search, media/model call, or
    // promotion of an unverified candidate through the last-good fallback.
    for(const entry of graphEntries.values()) {
      work.outcome(entry,normalizeGraphMediaItem(entry.item,entry.context,collectorConfig,now));
    }
    const heldDeals = deferred ? [...retained.values()] : [];
    const report = {
      processing:work.finish([]),
      generatedAt: now.toISOString(),
      status: deferred ? 'deferred' : 'failed',
      message: windowDeferred
        ? `No configured hashtag is currently eligible. ${heldDeals.length} still-valid prior deal(s) retained.`
        : deferred
        ? `Graph hashtag collection deferred by quota. ${heldDeals.length} still-valid prior deal(s) retained.`
        : 'No Graph hashtag source completed successfully; last-good output was preserved.',
      hashtags,
      pausedHashtags,
      windowDeferred,
      fetchedPosts,
      cachedGraphPosts,
      totalDeals: 0,
      retainedPreviousDeals: heldDeals.length,
      sources: sourceResults,
      rejectionReasons: {},
      budgetDeferred,
      requestBudget: budget.stats,
      sharedQuota: fetchImpl.quotaStats || null,
    };
    if (options.write !== false) {
      if (deferred && heldDeals.length !== previousDeals.length) {
        writeJsonAtomic(outputPath, { ...previousPayload, deals: heldDeals, totalDeals: heldDeals.length });
      }
      writeJsonAtomic(reportPath, report);
    }
    if (deferred) return { payload: null, report, rejected: [] };
    const details = sourceResults.map((source) => `#${source.hashtag}: ${source.error || source.detail || source.status}`).join('; ');
    throw new Error(`${report.message} ${details}`);
  }

  const uniqueEntries = [...graphEntries.values()];
  const initialOutcomes = new Map(uniqueEntries.map((entry) => [
    entry.key,
    normalizeGraphMediaItem(entry.item, entry.context, collectorConfig, now),
  ]));
  const rescueCandidates = uniqueEntries.filter((entry) => {
    const initial = initialOutcomes.get(entry.key);
    return !entry.reusedAfterPause && !initial?.deal
      && RESCUABLE_REJECTIONS.has(initial?.rejection)
      && isFreshMediaRescueCandidate(entry.item, now, collectorConfig.maxOrganicAgeHours)
      && extractInstagramMediaAssets(entry.item).length > 0;
  });

  let media = {
    entries: rescueCandidates,
    cache: mediaEvidenceCache(options, mediaCachePath),
    report: emptyMediaReport(rescueCandidates.length ? 'disabled' : 'not-needed'),
  };
  if (rescueCandidates.length > 0) {
    try {
      media = await (options.enrichGraphMedia || enrichInstagramGraphMedia)(rescueCandidates, collectorConfig, now, {
        // Use the same benefit/OCR ranking as Meta within the existing
        // per-run limits. The oldest-first share still gets a turn.
        prioritizeOffers: true,
        cache: media.cache,
        mediaFetchImpl: options.mediaFetchImpl,
        openAiFetchImpl: options.openAiFetchImpl,
        execFileImpl: options.execFileImpl,
        tools: options.mediaTools,
        analyzeItem: options.analyzeMediaItem,
        classifyOcr: options.classifyOcr,
      });
    } catch (error) {
      media.report = emptyMediaReport('degraded', error?.message || error);
    }
  }

  const normalized = [];
  const rejected = [];
  const candidateAudit = [];
  let rescuedDeals = 0;
  for (const entry of uniqueEntries) {
    const id = cleanText(entry.item?.id, 160);
    const initial = initialOutcomes.get(entry.key);
    const result = normalizeGraphMediaItem(entry.item, entry.context, collectorConfig, now);
    const prior = previousByPost.get(entry.key) || previousByMedia.get(id);
    const checkCachedPrior = prior && entry.cached && (budgetDeferred || incompleteHashtags.has(prior.evidence?.sourceName));
    if (result.deal && checkCachedPrior && !cachedOfferAgrees(prior, result.deal)) {
      result.deal = null;
      result.rejection = 'cached-source-changed';
    }
    const mediaEvidence = entry.item?._mediaEvidence && typeof entry.item._mediaEvidence === 'object'
      ? entry.item._mediaEvidence
      : {};
    work.outcome(entry,result);
    if(!entry.restored) candidateAudit.push({
      id,
      status: result.deal ? 'collector-accepted' : 'rejected',
      url: cleanText(entry.item?.permalink, 1000),
      title: cleanText(result.deal?.title || entry.item?.caption, 180),
      text: cleanText(entry.item?.caption, 1800),
      ownerUsername: cleanText(result.deal?.ownerUsername || entry.item?.username, 80),
      ownerRole: cleanText(result.deal?.sourceAccountType, 40),
      scoutUsername: cleanText(result.deal?.scoutUsername, 80),
      merchantUsername: cleanText(result.deal?.merchantUsername, 80),
      pubDate: cleanText(entry.item?.timestamp, 80),
      rejectionReason: result.rejection || '',
      qualityScore: Number(result.deal?.qualityScore || 0),
      viennaVerified: result.deal?.viennaVerified === true,
      mediaEvidence: {
        analyzedAt: cleanText(mediaEvidence.analyzedAt, 80),
        ocrText: cleanText(mediaEvidence.ocrText, 1800),
        assetCount: Number(mediaEvidence.assetCount || 0),
        imageCount: Number(mediaEvidence.imageCount || 0),
        videoFrameCount: Number(mediaEvidence.videoFrameCount || 0),
        downloadRetries: Number(mediaEvidence.downloadRetries || 0),
        errors: Array.isArray(mediaEvidence.errors) ? mediaEvidence.errors.slice(0, 5) : [],
        ai: mediaEvidence.ai || null,
      },
      sourceType: entry.context.sourceType,
      sourceName: entry.context.sourceName,
      hashtags: [...entry.hashtags],
    });
    if (result.deal && checkCachedPrior) {
      retain(prior);
      continue;
    }
    if (result.deal) {
      normalized.push(result.deal);
      if (!initial?.deal) rescuedDeals += 1;
      for (const hashtag of entry.hashtags) {
        const source = sourceResults.find((item) => item.hashtag === hashtag);
        if (source) source.accepted += 1;
      }
      continue;
    }
    rejected.push({
      reason: result.rejection || 'rejected',
      initialReason: initial?.rejection || '',
      deal: {
        id,
        title: cleanText(entry.item?.caption, 180),
        url: cleanText(entry.item?.permalink, 400),
        source: entry.context.sourceName,
        pubDate: cleanText(entry.item?.timestamp, 80),
      },
    });
  }

  const byPost = new Map();
  const currentMedia = new Set();
  for (const deal of normalized) {
    const key = canonicalInstagramPostKey(deal.url) || cleanText(deal.id, 160);
    const mediaId = deal.evidence?.mediaId;
    if (!key || byPost.has(key) || mediaId && currentMedia.has(mediaId)) continue;
    byPost.set(key, {
      ...deal,
      source: 'Instagram',
      originSource: GRAPH_ORIGIN,
    });
    if (mediaId) currentMedia.add(mediaId);
  }
  const currentDeals = [...byPost.values()]
    .sort((left, right) => Number(right.qualityScore || 0) - Number(left.qualityScore || 0)
      || Date.parse(right.pubDate || 0) - Date.parse(left.pubDate || 0))
    .slice(0,options.write===false && !options.work ? maxDeals : undefined);
  const retainedDeals = [...retained.entries()].filter(([key, deal]) => !byPost.has(key) && !currentMedia.has(deal.evidence?.mediaId))
    .slice(0,options.write===false && !options.work ? maxDeals-currentDeals.length : undefined).map(([, deal]) => deal);
  const deals = [...currentDeals, ...retainedDeals];
  const mediaDegraded = rescueCandidates.length > 0 && ['degraded', 'unavailable'].includes(media.report?.status);
  budgetDeferred ||= budget.stats.stopped;
  const status = failedSources.length > 0 || budgetDeferred || fetchedPosts === 0 || mediaDegraded ? 'degraded' : 'healthy';
  const payload = {
    lastUpdated: now.toISOString(),
    source: SOURCE_KEY,
    totalDeals: deals.length,
    meta: {
      status,
      fetchedPosts,
      uniquePosts: uniqueEntries.length,
      successfulSources,
      failedSources: failedSources.length,
      budgetDeferred,
      retainedPreviousDeals: retainedDeals.length,
      rescueEligible: rescueCandidates.length,
      rescuedDeals,
    },
    deals,
  };
  const report = {
    generatedAt: now.toISOString(),
    processing:work.finish(deals),
    status,
    message: `${currentDeals.length} evidence-checked Graph deal(s) from this scan, ${retainedDeals.length} retained from earlier runs, ${rescuedDeals} recovered from media.`,
    hashtags,
    pausedHashtags,
    windowDeferred,
    fetchedPosts,
    cachedGraphPosts,
    uniquePosts: uniqueEntries.length,
    totalDeals: deals.length,
    retainedPreviousDeals: retainedDeals.length,
    rescueEligible: rescueCandidates.length,
    rescuedDeals,
    mediaEvidence: media.report,
    requestBudget: budget.stats,
    budgetDeferred,
    sharedQuota: fetchImpl.quotaStats || null,
    sources: sourceResults,
    rejectionReasons: rejectionCounts(rejected),
    candidateAudit: candidateAudit
      .sort((left, right) => Date.parse(right.pubDate || '') - Date.parse(left.pubDate || ''))
      .slice(0, 500),
  };
  if (options.write !== false) {
    writeJsonAtomic(outputPath, payload);
    scanStore.save();
    writeJsonAtomic(reportPath, report);
    writeJsonAtomic(mediaCachePath, {
      version: 1,
      updatedAt: now.toISOString(),
      mediaEvidence: media.cache,
    });
  }
  return { payload, report, rejected };
}

export function buildWienCombinedPipelineReport(result, { startedAt = RUN_STARTED_AT, finishedAt = new Date() } = {}) {
  const sourceErrors = result.report.sources
    .filter((source) => ['error', 'partial', 'deferred'].includes(source.status))
    .map((source) => `#${source.hashtag}: ${source.error}`);
  if (result.report.budgetDeferred && !sourceErrors.length) {
    sourceErrors.push('Graph collection deferred by request or shared quota budget.');
  }
  if (result.report.fetchedPosts === 0 && result.report.status !== 'deferred') {
    sourceErrors.push('Meta Graph returned zero posts across all resolved hashtags.');
  }
  if (['degraded', 'unavailable'].includes(result.report.mediaEvidence?.status)) {
    sourceErrors.push(...(result.report.mediaEvidence.errors || []).map((error) => `media evidence: ${error}`));
  }
  return buildPipelineRunReport({
    sourceKey: SOURCE_KEY,
    sourceLabel: SOURCE_LABEL,
    status: result.report.status === 'deferred' ? 'deferred' : sourceErrors.length > 0 ? 'completed-with-errors' : 'completed',
    startedAt,
    finishedAt,
    outputFile: path.relative(ROOT, OUTPUT_PATH),
    rawCandidates: result.report.fetchedPosts,
    normalizedCandidates: result.report.totalDeals - (result.payload?.meta.retainedPreviousDeals || 0),
    verifiedCandidates: result.report.totalDeals - (result.payload?.meta.retainedPreviousDeals || 0),
    acceptedDeals: result.report.totalDeals - (result.payload?.meta.retainedPreviousDeals || 0),
    rejected: result.rejected,
    errors: sourceErrors,
    diagnostics: {
      hashtags: result.report.hashtags.length,
      successfulSources: result.payload?.meta.successfulSources || 0,
      failedSources: result.payload?.meta.failedSources || 0,
      uniquePosts: result.payload?.meta.uniquePosts || 0,
      budgetDeferred: result.report.budgetDeferred,
      quotaRetryAt: result.report.sharedQuota?.retryAt || '',
      cachedGraphPosts: result.report.cachedGraphPosts,
      retainedPreviousDeals: result.report.retainedPreviousDeals || 0,
      skipImmediateDispatch: result.report.windowDeferred || (result.report.budgetDeferred && result.report.fetchedPosts === result.report.cachedGraphPosts),
      rescueEligible: result.report.rescueEligible || 0,
      rescuedDeals: result.report.rescuedDeals || 0,
      mediaAnalyzed: result.report.mediaEvidence?.analyzed || 0,
      mediaAiCalls: result.report.mediaEvidence?.aiCalls || 0,
      mediaVisionCalls: result.report.mediaEvidence?.visionCalls || 0,
      mediaTokens: result.report.mediaEvidence?.totalTokens || 0,
      graphVersion: cleanText(process.env.META_GRAPH_VERSION || 'v26.0', 20),
    },
    constraints: { maxSocialPostAgeDays: 7 },
  });
}

async function main() {
  const result = await runWienDealsCombined();
  writePipelineRunReport(buildWienCombinedPipelineReport(result));
  console.log(`Wien Deals Combined: ${result.report.status}`);
  if (!result.payload) {
    console.log(result.report.message);
    return;
  }
  console.log(`  Graph posts: ${result.report.fetchedPosts}`);
  console.log(`  media rescue: ${result.report.rescuedDeals}/${result.report.rescueEligible}`);
  console.log(`  deals: ${result.payload.totalDeals}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main()
    .then(() => process.exit(0))
    .catch((error) => {
      writeFailedPipelineRunReport({
        sourceKey: SOURCE_KEY,
        sourceLabel: SOURCE_LABEL,
        startedAt: RUN_STARTED_AT,
        outputFile: path.relative(ROOT, OUTPUT_PATH),
        error,
      });
      console.error(`Wien Deals Combined failed: ${cleanText(error?.message || error, 500)}`);
      process.exit(1);
    });
}
