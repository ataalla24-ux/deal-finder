import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ApifyDiscoveryClient, DISCOVERY_ACTOR, HASHTAG_ACTOR, PROFILE_CAP_USD, HASHTAG_CAP_USD, RUN_CAP_USD,
  apifyErrorDetails, budgetCheck } from './apify-discovery-client.js';
import {
  DAY, LIMITS, MIN_SCAN_SPACING_MS, planDiscoverySources, discoveryPlanStillEligible, selectDiscoverySources, reservationReason,
  postIdentity, postFingerprint, earlyPostRejection, discoveryPostHold, classifyDiscoveryPost, mergeDiscoveryPending,
} from './apify-food-discovery-policy.js';
import { analyzeInstagramMediaItem, detectMediaTools, entryMediaPriority } from './instagram-media-evidence.js';
import { buildPipelineRunReport, writePipelineRunReport, githubRunProvenance } from './pipeline-run-report-utils.js';
import { realPostTimestamp } from './import-apify-instagram-deals.js';
import { isVorteilsclubDeal, VORTEILSCLUB_REJECTION } from './deal-discovery-policy.js';
import { foodOfferIntent } from './social-food-signals.js';

const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED']);
const FILES = {
  state: 'docs/apify-discovery-state.json', report: 'docs/apify-discovery-report.json',
  pending: 'docs/deals-pending-instagram-apify2.json', plan: 'output/apify-discovery-plan.json',
};
const AGGREGATE_PENDING = new Set(['deals-pending-all.json', 'deals-pending-merged.json',
  'deals-pending-firecrawl.json', 'deals-pending-instagram-verified.json']);

async function read(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw new Error(`invalid-state-file:${path.basename(file)}`); }
}
async function write(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  await fs.rename(`${file}.tmp`, file);
}

export function actorBounds(sources, purpose = 'scan') {
  if (!sources.length || !['profile', 'hashtag'].includes(sources[0].kind)
      || sources.some(s => s.kind !== sources[0].kind)) throw new Error('invalid-mixed-source-batch');
  const hashtag = sources[0].kind === 'hashtag';
  if (!hashtag && sources.some(source => isVorteilsclubDeal(source))) throw new Error(VORTEILSCLUB_REJECTION);
  if (purpose === 'hashtag-test') {
    if (!hashtag || sources.length !== 1 || sources[0].key !== 'hashtag:wienfood') throw new Error('invalid-validation-sources');
    return { cap: .01, maxItems: 2, perSource: 2 };
  }
  if (purpose === 'profile-test') {
    if (hashtag || sources.length > 2 || sources.some(s => s.verifiedMerchant !== true
        || !/^[a-z0-9_.]{1,30}$/.test(s.username) || s.key !== `profile:${s.username}`
        || s.url !== `https://www.instagram.com/${s.username}/`)) throw new Error('invalid-validation-sources');
    return { cap: .01, maxItems: sources.length, perSource: 1 };
  }
  if (purpose !== 'scan') throw new Error('invalid-purpose');
  if (sources.length > (hashtag ? LIMITS.hashtags : LIMITS.profiles)) throw new Error('invalid-source-count');
  return { cap: hashtag ? HASHTAG_CAP_USD : PROFILE_CAP_USD,
    maxItems: sources.length * LIMITS.perSource, perSource: LIMITS.perSource };
}

export function actorInput(sources, now = new Date(), purpose = 'scan') {
  const { perSource } = actorBounds(sources, purpose);
  if (sources.every(s => s.kind === 'hashtag')) return {
    hashtags: sources.map(s => s.key.split(':')[1]), resultsType: 'posts',
    resultsLimit: perSource, keywordSearch: false,
  };
  return {
    directUrls: sources.map(s => s.url), resultsType: 'posts', resultsLimit: perSource,
    onlyPostsNewerThan: new Date(+now - 7 * DAY).toISOString(), addParentData: false,
  };
}

export function pipelineHealthReport(report) {
  return buildPipelineRunReport({
    sourceKey: 'instagram-apify2', sourceLabel: 'Apify 2 Vienna Food Discovery',
    startedAt: report.generatedAt, finishedAt: new Date(), outputFile: FILES.pending,
    status: report.status === 'succeeded' ? 'completed' : report.status === 'partial' ? 'completed-with-errors' : 'failed',
    rawCandidates: report.fetchedRecords || 0, normalizedCandidates: report.candidateAudit?.length || 0,
    acceptedDeals: report.freshAcceptedDeals || 0,
    rejected: (report.candidateAudit || []).filter(row => row.status === 'rejected'),
    diagnostics: { pendingDeals: report.pendingDeals || 0, unchangedPosts: report.unchangedPosts || 0,
      providerErrors: report.providerErrors || 0, emptySourceRecords: report.emptySourceRecords || 0,
      batchErrors: report.batchErrors || [],
      ocrCalls: report.ocrCalls || 0, sources: report.sources || [] },
    constraints: LIMITS, errors: [report.error, ...(report.batchErrors || []).map(e => e.reason)].filter(Boolean),
  });
}

export async function runBoundedActor(client, sources, {
  now = () => new Date(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), onStarted = async () => {}, purpose = 'scan',
} = {}) {
  const { cap, maxItems } = actorBounds(sources, purpose);
  const hashtag = sources[0].kind === 'hashtag';
  const actorId = hashtag ? HASHTAG_ACTOR : DISCOVERY_ACTOR;
  const preflight = await client.preflight(actorId);
  const budget = budgetCheck(preflight, now(), cap);
  if (!budget.allowed) throw new Error(`apify-budget-${budget.reason}`);
  const { actor } = preflight;
  const build = actor?.taggedBuilds?.latest?.buildNumber;
  if (actor?.isPublic !== true || `${actor.username}~${actor.name}` !== actorId
      || typeof build !== 'string' || !/^\d+\.\d+\.\d+$/.test(build)) throw new Error('invalid-actor-build');
  const start = +now();
  // One POST only. Provider timeout also bounds abandoned/cancelled GitHub jobs.
  let run = await client.request(`/acts/${actorId}/runs?build=${build}&timeout=600&memory=512&maxItems=${maxItems}&maxTotalChargeUsd=${cap}`, {
    method: 'POST', body: actorInput(sources, now(), purpose),
  });
  if (!/^[A-Za-z0-9]+$/.test(run?.id || '')) throw Object.assign(new Error('missing-run-id'), { uncertainStart: true });
  await onStarted(run.id);
  while (!TERMINAL.has(run.status)) {
    if (+now() - start >= 660_000) {
      try { await client.request(`/actor-runs/${run.id}/abort`, { method: 'POST' }); } catch { /* Server timeout remains in force. */ }
      throw new Error('actor-poll-deadline');
    }
    await sleep(15_000);
    run = await client.request(`/actor-runs/${run.id}`);
  }
  if (run.status !== 'SUCCEEDED') throw new Error(`actor-${run.status.toLowerCase()}`);
  if (!/^[A-Za-z0-9]+$/.test(run.defaultDatasetId || '')) throw new Error('missing-dataset-id');
  const items = await client.request(`/datasets/${run.defaultDatasetId}/items?clean=true&format=json&limit=${maxItems}`);
  if (!Array.isArray(items)) throw new Error('invalid-dataset');
  return { runId: run.id, actorId, build, status: run.status, items: items.slice(0, maxItems),
    reportedChargeUsd: Number.isFinite(run.usageTotalUsd) ? run.usageTotalUsd : null };
}

function discoveryCooldown(error, now, previous) {
  const shortRateLimit = error.httpStatus === 429 && error.providerType === 'rate-limit-exceeded'
    && error.retryAfterStatus === 'absent' && !error.uncertainStart && previous?.httpStatus !== 429;
  const localWait = shortRateLimit ? MIN_SCAN_SPACING_MS : DAY;
  return {
    ...apifyErrorDetails(error),
    policy: shortRateLimit ? 'first-rate-limit-no-retry-after' : 'conservative',
    until: new Date(Math.max(+now + localWait, Date.parse(error.retryAt) || 0)).toISOString(),
  };
}

export async function collectDiscoveryBatches(client, sources, options = {}) {
  const items = [], runs = [], errors = [], failedSources = new Set(), attemptedSources = new Set();
  const cooldownSources = new Set();
  let cooldown = null;
  for (const kind of ['profile', 'hashtag']) {
    const selected = sources.filter(s => s.kind === kind);
    if (!selected.length) continue;
    selected.forEach(source => attemptedSources.add(source.key));
    try {
      const run = await runBoundedActor(client, selected, options);
      items.push(...run.items);
      runs.push({ id: run.runId, actorId: run.actorId, build: run.build, reportedChargeUsd: run.reportedChargeUsd });
    } catch (error) {
      if (error.httpStatus === 403 && error.operation === 'actor-start' && error.providerType === 'build-not-found') {
        // Apify rejected the build before it inspected any of these profiles.
        selected.forEach(s => attemptedSources.delete(s.key));
      } else selected.forEach(s => failedSources.add(s.key));
      errors.push({ kind, ...apifyErrorDetails(error) });
      if (error.uncertainStart || [401, 403, 429].includes(error.httpStatus)) {
        cooldown = discoveryCooldown(error, options.now?.() || new Date(), options.previousCooldown);
        selected.forEach(source => cooldownSources.add(source.key));
        break;
      }
    }
  }
  return { items, runs, errors, failedSources, attemptedSources, cooldown, cooldownSources, retryAt: cooldown?.until || '' };
}

export function safeMediaUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && /(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/.test(url.hostname) ? url.href : '';
  } catch { return ''; }
}

export function restrictedMediaFetch(fetchImpl = fetch) {
  return async (url, options) => {
    if (!safeMediaUrl(url)) throw new Error('untrusted-media-host');
    let response;
    try { response = await fetchImpl(url, { ...options, redirect: 'manual' }); }
    catch { throw new Error('media-unavailable'); }
    // No alternate headers, proxies, hosts or retries after access/rate-limit errors.
    if (!response.ok || !/^image\/(?:png|jpeg|webp|gif|avif)(?:;|$)/i.test(response.headers.get('content-type') || '')) {
      await response.body?.cancel();
      throw new Error(`media-refused-${response.status}`);
    }
    return response;
  };
}

export async function localOcr(raw, tools) {
  const urls = [raw.displayUrl, ...(raw.childPosts || []).map(child => child.displayUrl)].map(safeMediaUrl).filter(Boolean);
  if (!urls.length) return { ocrText: '', errors: ['no-safe-image'] };
  return analyzeInstagramMediaItem({
    permalink: raw.url, media_type: 'IMAGE', media_url: urls[0],
  }, {
    mediaOcrEnabled: true, mediaVisionEnabled: false, mediaMaxAssetsPerPost: 1,
    mediaDownloadTimeoutMs: 10_000, mediaMaxBytes: 5 * 1024 * 1024,
    ocrTimeoutMs: 15_000, mediaTesseractTimeoutMs: 15_000, mediaOcrMaxTextChars: 4000,
  }, { tools, fetchImpl: restrictedMediaFetch() });
}

export async function processDiscoveryItems(items, {
  now = new Date(), state = {}, registry = {}, moderation, meta, previous = [], knownPostKeys = new Set(), ocr = async () => ({ ocrText: '', errors: ['ocr-unavailable'] }),
} = {}) {
  const seen = Object.fromEntries(Object.entries(state.seen || {}).filter(([, v]) => Date.parse(v.at) >= +now - 14 * DAY));
  const fresh = [], rejected = [], audit = [];
  const batch = new Set();
  let ocrCalls = 0, unchanged = 0, duplicates = 0, providerErrors = 0, emptySourceRecords = 0;
  // Spend bounded OCR slots on likely offers first, not provider arrival order.
  const ordered = items.slice(0, LIMITS.posts).map((raw, index) => {
    const account = (registry.accounts || []).find(a => String(a.username).toLowerCase() === String(raw?.ownerUsername || '').toLowerCase());
    return { raw, index, priority: 80 * foodOfferIntent(raw?.caption) + entryMediaPriority({ item: raw,
      context: { account: { ...account, verifiedVienna: account?.viennaVerified === true } } }, now) };
  }).sort((a, b) => b.priority - a.priority || a.index - b.index);
  for (const { raw } of ordered) {
    if (raw?.error === 'no_items') { emptySourceRecords++; continue; }
    if (!raw || typeof raw !== 'object' || raw.error || raw.errorDescription) { providerErrors++; continue; }
    const key = postIdentity(raw);
    const hold = discoveryPostHold(raw, { moderation, meta, state, now });
    if (hold) {
      if (key && hold !== 'source-unavailable') rejected.push(key);
      audit.push({ status: 'rejected', reason: hold, ocrUsed: false, ocrDeferred: false, ocrErrors: 0 });
      continue;
    }
    const fingerprint = postFingerprint(raw);
    if (key && (batch.has(key) || knownPostKeys.has(key))) { duplicates++; continue; }
    if (key) batch.add(key);
    const early = earlyPostRejection(raw, now, registry);
    if (!early && seen[key]?.hash === fingerprint && !seen[key]?.ocrIncomplete) { unchanged++; continue; }
    let media = { ocrText: '', errors: [] }, deferredOcr = false;
    if (!early && safeMediaUrl(raw.displayUrl || raw.childPosts?.[0]?.displayUrl)) {
      if (ocrCalls < LIMITS.ocrPosts) {
        ocrCalls++;
        try { media = await ocr(raw); } catch { media = { ocrText: '', errors: ['ocr-failed'] }; }
      } else deferredOcr = true;
    }
    const result = early ? { deal: null, rejectReason: early } : classifyDiscoveryPost(raw, { now, registry, ocrText: media.ocrText });
    if (key) seen[key] = { hash: fingerprint, at: now.toISOString(), ocrIncomplete: deferredOcr || Boolean(media.errors?.length) };
    if (result.deal) fresh.push(result.deal);
    else if (key) rejected.push(key);
    audit.push({ key, url: key ? raw.url || raw.postUrl : '', ownerUsername: String(raw.ownerUsername || '').slice(0, 30),
      status: result.deal ? 'accepted' : 'rejected', reason: result.rejectReason,
      ocrUsed: Boolean(media.ocrText), ocrDeferred: deferredOcr, ocrErrors: media.errors?.length || 0 });
  }
  const deals = mergeDiscoveryPending(previous.filter(d => !knownPostKeys.has(postIdentity(d))), fresh, rejected, now);
  return { deals, seen: Object.fromEntries(Object.entries(seen).sort((a, b) => b[1].at.localeCompare(a[1].at)).slice(0, 1000)),
    report: { fetchedRecords: items.length, freshAcceptedDeals: fresh.length, pendingDeals: deals.length,
      unchangedPosts: unchanged, duplicatePosts: duplicates, providerErrors, emptySourceRecords, ocrCalls, candidateAudit: audit } };
}

function sourceUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && ['instagram.com', 'www.instagram.com'].includes(url.hostname)
      && !url.username && !url.password && !url.port
      ? url.pathname.replace(/\/+$/, '').toLowerCase() : '';
  } catch { return ''; }
}

export function discoverySourceOutcomes(sources, items, previous, failedSources, now, cooldown = null, cooldownSources = new Set()) {
  return Object.fromEntries(sources.map(source => {
    const expected = sourceUrl(source.url);
    const rows = items.filter(raw => expected && (sourceUrl(raw?.inputUrl) === expected
      || sourceUrl(raw?.url) === expected
      || (source.kind === 'profile' && raw?.ownerUsername?.toLowerCase() === source.username)));
    const posts = rows.filter(raw => postIdentity(raw) && !raw.error && !raw.errorDescription);
    const dates = posts.map(raw => Date.parse(realPostTimestamp(raw).iso));
    const prior = previous[source.key] || {};
    const entry = { ...prior, lastAttemptAt: now.toISOString(), postsReturned: posts.length };
    const notFound = rows.some(raw => raw.error === 'not_found');
    const failed = failedSources.has(source.key) || rows.some(raw =>
      (raw.error || raw.errorDescription) && raw.error !== 'no_items');
    const empty = !posts.length && rows.some(raw => raw.error === 'no_items');
    const stale = dates.length > 0 && dates.every(date => Number.isFinite(date) && date < +now - 7 * DAY);
    entry.status = notFound ? 'not-found' : failed ? 'failed' : empty ? 'no-items'
      : stale ? 'stale-results' : posts.length ? 'posts-returned' : 'no-attributed-results';
    if (notFound || failed || entry.status === 'no-attributed-results') {
      entry.consecutiveFailures = Math.min(10, Math.max(0, Math.floor(Number(prior.consecutiveFailures) || 0)) + 1);
      const batchCooldown = cooldownSources.has(source.key) ? cooldown : null;
      const shortFirstFailure = !notFound && entry.consecutiveFailures === 1
        && batchCooldown?.policy === 'first-rate-limit-no-retry-after';
      const days = notFound ? 30 : Math.min(7, 2 ** Math.min(3, entry.consecutiveFailures - 1));
      const localRetry = +now + (shortFirstFailure ? MIN_SCAN_SPACING_MS : days * DAY);
      entry.retryAt = new Date(Math.max(localRetry, Date.parse(prior.retryAt) || 0,
        Date.parse(batchCooldown?.until) || 0)).toISOString();
    } else if (empty || stale) {
      // Empty results can mean filters, privacy or a provider limitation. They
      // are unverified coverage, not proof of an inactive or healthy account.
      entry.consecutiveEmpty = Math.min(10, Math.max(0, Math.floor(Number(prior.consecutiveEmpty) || 0)) + 1);
      entry.retryAt = new Date(+now + Math.min(7, 2 ** Math.min(3, entry.consecutiveEmpty)) * DAY).toISOString();
    } else {
      entry.consecutiveFailures = 0;
      entry.consecutiveEmpty = 0;
      entry.retryAt = '';
    }
    return [source.key, entry];
  }));
}

export async function main(mode = '--plan') {
  const now = new Date();
  const state = await read(FILES.state, { version: 1, reservations: [], sources: {}, seen: {} });
  if (state.version !== 1 || !Array.isArray(state.reservations) || !state.sources || !state.seen) throw new Error('invalid-ledger');
  const registry = await read('docs/instagram-merchant-registry.json', {});
  const moderation = await read('docs/deal-moderation.json', null);
  const meta = await read('docs/meta-instagram-state.json', null);
  const { pool, coverage } = planDiscoverySources({ state, now, registry, moderation, meta,
    watchlist: await read('docs/instagram-watchlist.json', {}),
    graph: await read('docs/instagram-graph-post-evidence.json', {}) });
  if (mode === '--plan') {
    console.log(JSON.stringify({ sources: pool.length, selected: selectDiscoverySources(pool, state, now), coverage, limits: LIMITS }, null, 2));
    return;
  }
  if (!['--reserve', '--run'].includes(mode)) throw new Error('invalid-mode');
  if (!/^\d+$/.test(process.env.GITHUB_RUN_ID || '')) throw new Error('requires-audited-github-workflow');
  const purpose = process.env.APIFY_DISCOVERY_PURPOSE || 'scan';
  if (!['scan', 'hashtag-test', 'profile-test'].includes(purpose)) throw new Error('invalid-purpose');
  const validation = purpose === 'hashtag-test';
  const profileValidation = purpose === 'profile-test';
  if ((validation || profileValidation) && process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch') throw new Error('validation-requires-manual-dispatch');
  const runKey = process.env.GITHUB_RUN_ID;
  const client = new ApifyDiscoveryClient(process.env.APIFY_2);
  // Hashtag-only collections retain the full conservative scan reservation.
  // The actual actor still has its smaller independent cap and preflight.
  const tagOnly = validation || (!profileValidation && !pool.some(s => s.kind === 'profile'));
  const budget = budgetCheck(await client.preflight(tagOnly ? HASHTAG_ACTOR : DISCOVERY_ACTOR), now, validation ? .01 : RUN_CAP_USD);
  if (mode === '--reserve') {
    const sources = validation
      ? pool.filter(s => s.key === 'hashtag:wienfood' && !(Date.parse(state.sources[s.key]?.retryAt) > +now))
      : profileValidation ? selectDiscoverySources(pool.filter(s => s.verifiedMerchant), state, now).slice(0, 2)
      : selectDiscoverySources(pool, state, now);
    const reason = reservationReason(state, budget, runKey, now, purpose)
      || (coverage.status !== 'available' ? 'missing-or-stale-coverage' : !sources.length ? 'no-available-sources' : '');
    const plan = { allowed: !reason, reason, generatedAt: now.toISOString(), runKey, purpose, sources, coverage, budget, limits: LIMITS };
    if (!reason) {
      state.reservations = state.reservations.filter(r => Date.parse(r.at) >= +now - 40 * DAY);
      state.reservations.push({ key: runKey, at: now.toISOString(), capUsd: budget.runCapUsd, purpose, status: 'reserved' });
      // Permanent marker: pruning the monetary ledger must never reopen this one-shot test.
      if (validation) state.hashtagValidationReservedAt = now.toISOString();
      if (profileValidation) state.profileValidationReservedAt = now.toISOString();
      await write(FILES.state, state);
    }
    await write(FILES.plan, plan);
    if (reason) await write(FILES.report, { ...plan, runProvenance: githubRunProvenance(), status: 'deferred', freshAcceptedDeals: 0,
      ...(reason === 'channel-cooldown' && { retryAt: state.retryAt, cooldown: state.retryPolicy || null }) });
    if (process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, `allowed=${!reason}\n`);
    console.log(JSON.stringify({ allowed: !reason, reason, sourceCount: sources.length, coverage, budget }));
    return;
  }
  const plan = await read(FILES.plan, null);
  const reservation = state.reservations.find(r => r.key === runKey);
  if (!budget.allowed || !plan?.allowed || plan.runKey !== runKey || plan.purpose !== purpose
      || reservation?.status !== 'reserved' || reservation.purpose !== purpose || reservation.capUsd !== budget.runCapUsd
      || !discoveryPlanStillEligible(plan.sources, pool, state, now)
      || (validation && (plan.sources.length !== 1 || plan.sources[0].key !== 'hashtag:wienfood'))
      || (profileValidation && (!plan.sources.length || plan.sources.length > 2 || plan.sources.some(s =>
        !pool.some(eligible => eligible.verifiedMerchant && eligible.key === s.key && eligible.url === s.url))))
      || +now - Date.parse(reservation.at) > 30 * 60_000) throw new Error('missing-or-invalid-committed-reservation');
  const previous = (await read(FILES.pending, { deals: [] })).deals;
  const report = { generatedAt: now.toISOString(), runProvenance:githubRunProvenance(), purpose, limits: LIMITS, budget, coverage, selectedSources: plan.sources, status: 'starting' };
  reservation.status = 'attempted';
  await write(FILES.state, state);
  try {
    const result = await collectDiscoveryBatches(client, plan.sources, { purpose, previousCooldown: state.retryPolicy, onStarted: async id => {
      reservation.runId = id;
      reservation.startedRuns = [...(reservation.startedRuns || []), id];
      await write(FILES.state, state);
    } });
    const known = new Set();
    for (const file of await fs.readdir('docs')) {
      if ((file === 'deals.json' || /^deals-pending-.*\.json$/.test(file))
          && file !== path.basename(FILES.pending) && !AGGREGATE_PENDING.has(file)) {
        const payload = await read(`docs/${file}`, { deals: [] });
        for (const deal of Array.isArray(payload) ? payload : payload.deals || []) { const key = postIdentity(deal); if (key) known.add(key); }
      }
    }
    const tools = await detectMediaTools();
    const processed = await processDiscoveryItems(result.items, { now: new Date(), state, registry, moderation, meta, previous,
      knownPostKeys: known, ocr: raw => localOcr(raw, tools) });
    state.seen = processed.seen;
    state.retryAt = result.retryAt;
    if (result.cooldown) state.retryPolicy = result.cooldown;
    else if (!result.errors.length && result.runs.length) delete state.retryPolicy;
    reservation.status = result.errors.length && !result.runs.length ? 'failed'
      : processed.report.providerErrors || processed.report.emptySourceRecords || result.errors.length ? 'partial' : 'succeeded';
    const attempted = plan.sources.filter(source => result.attemptedSources.has(source.key));
    Object.assign(state.sources, discoverySourceOutcomes(attempted, result.items, state.sources, result.failedSources, now,
      result.cooldown, result.cooldownSources));
    const datasetProviderErrors = processed.report.providerErrors;
    const completeCharges = !result.errors.length && result.runs.length && result.runs.every(run => Number.isFinite(run.reportedChargeUsd));
    Object.assign(report, processed.report, { status: reservation.status, actorRuns: result.runs, batchErrors: result.errors,
      ...(result.cooldown && { retryAt: result.retryAt, cooldown: result.cooldown }),
      datasetProviderErrors, providerErrors: datasetProviderErrors + result.errors.length,
      reportedChargeUsd: completeCharges ? result.runs.reduce((sum, run) => sum + run.reportedChargeUsd, 0) : null,
      tools, sources: plan.sources.map(source => result.attemptedSources.has(source.key)
        ? { key: source.key, ...state.sources[source.key] }
        : { key: source.key, status: 'not-attempted' }) });
    if (reservation.status === 'failed') process.exitCode = 1;
    await write(FILES.pending, { source: 'Apify 2 Vienna Food Discovery', lastUpdated: new Date().toISOString(), deals: processed.deals });
  } catch (error) {
    reservation.status = error.uncertainStart ? 'uncertain-start' : 'failed';
    state.retryAt = new Date(Math.max(+now + DAY, Date.parse(error.retryAt) || 0)).toISOString();
    report.status = reservation.status;
    report.failure = apifyErrorDetails(error);
    report.error = report.failure.reason;
    report.retryAt = state.retryAt;
    report.freshAcceptedDeals = 0;
    process.exitCode = 1;
  } finally {
    await write(FILES.state, state);
    await write(FILES.report, report);
    writePipelineRunReport(pipelineHealthReport(report));
    console.log(JSON.stringify(report, null, 2));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main(process.argv[2]).catch(error => { console.error(JSON.stringify(apifyErrorDetails(error))); process.exitCode = 1; });
}
