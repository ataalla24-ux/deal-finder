import { sourcePublicationYield } from '../scripts/source-publication-yield.mjs';
import { dailyAvailabilityReason } from './daily-featured-policy.js';
import { getViennaEvidence } from './deal-evidence-utils.js';

const DAY = 86400000;
const FRESH_REPORT_MS = 36 * 3600000;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const date = (value, now) => {
  const ms = typeof value === 'string' && value.includes('T') ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && ms <= now ? new Date(ms).toISOString() : null;
};
const numericFields = record => Object.fromEntries(Object.entries(record || {}).filter(([, n]) => count(n) !== null));
const outcomes = {
  completed: 'success', ok: 'success', 'legitimate-zero': 'success', collected: 'success',
  'completed-with-errors': 'partial', partial: 'partial', degraded: 'partial', 'discovery-degraded': 'partial',
  failed: 'failed', deferred: 'deferred', skipped: 'deferred', 'no-pages-due': 'deferred', 'not-configured': 'deferred', disabled: 'disabled',
};

function normalizeRun(fields, now) {
  const startedAt = date(fields.startedAt, now);
  const end = date(fields.finishedAt, now);
  const finishedAt = end && (!startedAt || end >= startedAt) ? end : null;
  const observedAt = finishedAt || startedAt || date(fields.observedAt, now);
  const validTimes = (!fields.startedAt || startedAt) && (!fields.finishedAt || finishedAt);
  const status = validTimes && Object.hasOwn(outcomes, fields.status) ? fields.status : 'unknown';
  const outcome = outcomes[status] || 'unknown';
  return { status, outcome,
    startedAt, finishedAt, observedAt,
    evidenceFreshness: !observedAt ? 'unknown' : now - Date.parse(observedAt) > FRESH_REPORT_MS ? 'stale' : 'fresh',
    reportFile: fields.reportFile, counts: numericFields(fields.counts) };
}

const extraReports = {
  'meta-instagram': 'meta-instagram-report.json', tiktok: 'tiktok-scanner-report.json',
  'instagram-ai': 'instagram-ai-report.json', 'instagram-apify': 'apify-instagram-report.json',
  'instagram-discovery': 'instagram-discovery-report.json', 'instagram-web': 'instagram-web-report.json',
  'food-providers': 'food-provider-report.json', 'vienna-websites': 'vienna-merchant-discovery-report.json',
};

function dedicatedRun(key, r, now) {
  let fields;
  if (key === 'meta-instagram') {
    // generatedAt is sampled before collection. Legacy reports do not timestamp completion.
    const graph = r.sources?.instagramGraph;
    const held = (graph?.budgetDeferred || r.sources?.adLibrary?.budgetDeferred) && !graph?.fetched
      && !r.sources?.adLibrary?.fetched && !r.outbox?.freshlyVerified;
    fields = { status: held ? 'deferred' : r.status, startedAt: r.generatedAt, finishedAt: r.finishedAt,
      counts: { freshPostsFetched: r.freshPostsFetched, freshlyVerified: r.outbox?.freshlyVerified,
        retained: r.outbox?.retained, newCollectorIds: r.newDeals } };
  } else if (key === 'tiktok') {
    const end = date(r.finishedAt || r.lastUpdated, now);
    const duration = count(r.timings?.totalScannerMs);
    fields = { status: r.status, finishedAt: end,
      startedAt: r.startedAt || (end && duration !== null && duration <= DAY ? new Date(Date.parse(end) - duration).toISOString() : null),
      counts: { checkedVideos: r.coverage?.uniqueVideosChecked, acceptedDeals: r.accepted } };
  } else if (key === 'instagram-apify') {
    const status = r.status === 'SUCCEEDED' && r.usable === true ? 'completed'
      : r.status === 'SKIPPED' ? 'skipped' : r.usable === false || r.status === 'FAILED' ? 'failed' : 'unknown';
    fields = { status, startedAt: r.startedAt, finishedAt: r.finishedAt, observedAt: r.updatedAt,
      counts: { checkedPosts: r.inspectedPosts, freshlyVerified: r.outbox?.freshlyVerified, retained: r.outbox?.retained } };
  } else if (key === 'instagram-ai') {
    const partial = r.profileDiscovery?.stoppedEarly || r.search?.errors?.length || r.aiErrors?.length
      || r.previewErrors?.length || r.renderErrors?.length || r.profileDiscovery?.errors?.length;
    fields = { status: partial ? 'partial' : count(r.acceptedDeals) !== null ? 'completed' : 'unknown',
      finishedAt: r.lastUpdated, counts: { discoveredCandidates: r.discoveredCandidates, acceptedDeals: r.acceptedDeals } };
  } else if (key === 'food-providers') {
    fields = { status: r.status, startedAt: r.createdAt, finishedAt: r.finishedAt,
      counts: { verifiedCandidates: r.uniqueVerifiedCandidates, newPendingCandidates: r.newPendingCandidates } };
  } else if (key === 'vienna-websites') {
    // generatedAt is the start clock here as well. A finished report proves the run produced an outcome,
    // but site attempts alone do not prove any successful page reads.
    fields = { status: ['completed','completed-with-errors','no-pages-due'].includes(r.status) ? r.status : 'unknown',
      startedAt: r.startedAt || r.generatedAt, finishedAt: r.finishedAt,
      counts: { attemptedPages: r.totalPageSlotsUsed, successfulPages: r.successfulPages, homepageCandidates: r.homepageCandidatesThisRun,
        offerPageCandidates: r.offerPageCandidatesThisRun, retained: r.retainedCandidateCount } };
  } else {
    fields = { status: r.status || r.mode, finishedAt: r.updatedAt,
      counts: { visitedPosts: r.visitedPosts, acceptedDeals: r.savedDeals, retained: r.retainedDeals } };
  }
  return normalizeRun({ ...fields, reportFile: extraReports[key] }, now);
}

function novelty(key, report, run) {
  if (!run || run.evidenceFreshness !== 'fresh') return null;
  if (key === 'vienna-websites' && run.startedAt && report.totalPageSlotsUsed > 0
    && report.homepageCandidatesThisRun === 0 && report.offerPageCandidatesThisRun === 0) {
    return { scope: 'collector-output', count: 0, ids: [] };
  }
  if (!['partial', 'success'].includes(run.outcome)) return null;
  if (key === 'meta-instagram') {
    const graph = report.sources?.instagramGraph;
    if (!graph || !['ok', 'degraded', 'legitimate-zero'].includes(graph.status)) return null;
    const n = count(graph.newUniqueAccepted);
    if (n === null) return null;
    const ids = graph.newUniqueDealIds;
    const hasIds = Array.isArray(ids) && ids.length === n && new Set(ids).size === n
      && ids.every(id => typeof id === 'string' && /^meta-ig-[\w-]+$/.test(id));
    return { scope: 'instagram-graph-against-collector-history', count: n, ids: n === 0 ? [] : hasIds ? ids : null };
  }
  // An empty accepted set can prove zero for a completed scan. Positive outbox, retained,
  // raw and accepted counts cannot establish a previously unknown distinct campaign.
  const verifiedZero = (key === 'tiktok' && run.counts.checkedVideos > 0 && report.accepted === 0 && !report.outputPreserved)
    || (key === 'instagram-apify' && run.counts.checkedPosts > 0 && report.outbox?.freshlyVerified === 0)
    || (key === 'food-providers' && report.mode === 'scan' && report.uniqueVerifiedCandidates === 0 && report.eligiblePages > 0)
    || (key === 'instagram-ai' && report.discoveredCandidates > 0 && report.acceptedDeals === 0)
    || (report.counts?.rawCandidates > 0 && report.counts?.acceptedDeals === 0);
  return verifiedZero ? { scope: 'collector-output', count: 0, ids: [] } : null;
}

export function readSourceRunEvidence(files, readDocs, readReviews, now, priorSources = []) {
  const runs = new Map(), cohorts = new Map(), successes = new Map();
  const previous = Array.isArray(priorSources) ? priorSources : [];
  for (const file of files.filter(f => /^deal-pipeline-last-run-[\w-]+\.json$/.test(f)).sort()) {
    const report = readDocs(file);
    const key = file.slice('deal-pipeline-last-run-'.length, -'.json'.length);
    if (!report || report.sourceKey !== key) continue;
    const run = normalizeRun({ ...report, reportFile: file }, now);
    run.durationMs = count(report.durationMs);
    run.rejectedByReason = numericFields(report.rejectedByReason);
    run.errorCount = Array.isArray(report.errors) ? report.errors.length : null;
    if (count(report.diagnostics?.retainedPreviousDeals) !== null) run.counts.retained = report.diagnostics.retainedPreviousDeals;
    runs.set(key, run);
    cohorts.set(key, novelty(key, report, run));
    const history = readDocs(`deal-pipeline-runs-${key}.json`);
    for (const item of Array.isArray(history?.runs) ? history.runs : []) {
      if (item?.sourceKey !== key || item.status !== 'completed') continue;
      const at = normalizeRun(item, now).finishedAt;
      if (at && (!successes.has(key) || at > successes.get(key))) successes.set(key, at);
    }
  }
  for (const [key, file] of Object.entries(extraReports)) {
    const r = (key === 'vienna-websites' ? readReviews : readDocs)(file);
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
    const run = dedicatedRun(key, r, now);
    if (runs.has(key) && (!run.observedAt || runs.get(key).observedAt >= run.observedAt)) continue;
    runs.set(key, run);
    cohorts.set(key, novelty(key, r, run));
  }
  for (const [key, run] of runs) {
    const prior = previous.find(s => s?.sourceKey === key);
    const dates = [successes.get(key), date(prior?.lastRun?.lastSuccessfulAt, now),
      run.outcome === 'success' ? run.finishedAt : null].filter(Boolean).sort();
    run.lastSuccessfulAt = dates.at(-1) || null;
  }
  return { runs, cohorts };
}

// Only stable collector-origin labels establish source credit. Several review lanes share provider brands.
const origins = new Map(Object.entries({
  'meta-instagram': ['Meta Instagram Business Discovery', 'Meta Instagram Hashtag API', 'Meta Ad Library API'],
  'instagram-ai': ['instagram-ai-agent', 'Instagram AI Agent'],
  'instagram-apify': ['Apify Instagram Vienna Food Offers'],
  'instagram-apify2': ['Apify 2 Vienna Food Discovery'],
  'instagram-discovery': ['Instagram Daily Sync v2'],
  'wien-combined': ['Wien Deals Combined Graph'],
  gastro2: ['Firecrawl Gastro #2', 'Firecrawl Gastro #2 Search'],
  food3: ['Firecrawl Food #2','Firecrawl Food #2 Search'],
  firecrawl2: ['Firecrawl Key 3 - Consumables'],
  firecrawl4: ['Firecrawl Gastro #4','Firecrawl Gastro #4 Search'],
  firecrawl5: ['Firecrawl Instagram Gastro #5','Firecrawl Instagram Gastro #5 Search'],
  // Power and supplemental food discovery emit the same official-food origin.
  'vienna-websites': ['vienna-merchant-website'],
  'member-benefits': ['member-benefits-scraper','vienna-food-benefits'],
  joe: ['jö Bonus Club', 'OMV official public promotion'], flights: ['Flights Vienna'], gutscheine: ['Gutscheine.at'],
}).flatMap(([key, labels]) => labels.map(label => [label, key])));

export function receiptSource(e) {
  // The browser importer deliberately retains the scanner's origin label.
  if (e.originSource === 'tiktok-deals-scanner' && e.source === 'TikTok Scanner') return 'tiktok';
  // Generic TikTok and review labels can also come from a rewritten scanner card.
  return origins.get(e.originSource || e.source) || 'unattributed';
}

const mappedSources = new Set([...origins.values(), 'tiktok']);
export const hasReceiptMapping = key => mappedSources.has(key);
export function deliveryStages(sourceKey, evidence, cohort, startedAt) {
  const unknown = { confirmedSlack: null, confirmedApproved: null, observedPublic: null };
  const sevenDay = mappedSources.has(sourceKey)
    ? evidence.perSource.get(sourceKey) || evidence.empty : unknown;
  let latestRun = unknown;
  if (cohort?.count === 0) {
    latestRun = { confirmedSlack: 0, confirmedApproved: 0, observedPublic: 0 };
  } else if (mappedSources.has(sourceKey) && cohort?.ids && startedAt && evidence.feedbackAt >= startedAt) {
    latestRun = { ...(evidence.perRun.get(sourceKey) || evidence.empty) };
    if (!latestRun.observedPublic && !(evidence.lastPublicCheck >= startedAt)) latestRun.observedPublic = null;
  }
  return { sevenDay, latestRun };
}

export function measuredSourceYield({ feedback, operations, baseline, runs, cohorts, now }) {
  const feedbackAt = date(feedback?.updatedAt, now);
  const available = Array.isArray(feedback?.events) && feedbackAt && now - Date.parse(feedbackAt) <= FRESH_REPORT_MS;
  const empty = { confirmedSlack: null, confirmedApproved: null, observedPublic: null };
  const perSource = new Map(), perRun = new Map();
  if (!available) return { perSource, perRun, empty, feedbackAt, lastPublicCheck: null };
  const ids = new Map([...cohorts].filter(([, x]) => x?.ids).map(([k, x]) => [k, new Set(x.ids)]));
  const events = feedback.events.filter(e => e && typeof e === 'object').map(e => {
    const key = receiptSource(e);
    const start = Date.parse(runs.get(key)?.startedAt);
    const receiptTime = Number(e.slackTs) * 1000;
    const inRun = ids.get(key)?.has(e.dealId) && receiptTime >= start && receiptTime <= now;
    return { ...e, originSource: inRun ? `${key}/latest` : key };
  });
  const result = sourcePublicationYield({ events }, { status: 'not-probed' }, operations?.sourceYield,
    new Date(now), Array.isArray(baseline?.samples) ? baseline : null);
  const checkedAt = date(result.lastPublicCheck, now);
  const publicAvailable = checkedAt && now - Date.parse(checkedAt) <= FRESH_REPORT_MS;
  const zero = { confirmedSlack: 0, confirmedApproved: 0, observedPublic: publicAvailable ? 0 : null };
  for (const row of result.windows.find(w => w.days === 7)?.sources || []) {
    const [key, latest] = row.source.split('/');
    const counts = { confirmedSlack: row.all.delivered, confirmedApproved: row.all.approved,
      observedPublic: row.all.public || (publicAvailable ? 0 : null) };
    if (latest) perRun.set(key, counts);
    const total = perSource.get(key) || { ...zero };
    total.confirmedSlack += counts.confirmedSlack;
    total.confirmedApproved += counts.confirmedApproved;
    total.observedPublic = (total.observedPublic || 0) + (counts.observedPublic || 0) || zero.observedPublic;
    perSource.set(key, total);
  }
  return { perSource, perRun, empty: zero, feedbackAt, lastPublicCheck: checkedAt };
}

export function currentViennaCount(cohort, dealsById, registryUsernames, now) {
  if (!cohort?.ids) return null;
  let current = 0;
  for (const id of cohort.ids) {
    const deal = dealsById?.get(id);
    if (!deal) return null;
    const reason = dailyAvailabilityReason(deal, new Date(now), { verified: true });
    if (['not_started','expired','removed_or_expired','wrong_weekday','ended_today'].includes(reason)) continue;
    if (reason || !getViennaEvidence(deal, { registryUsernames }).hasViennaEvidence) return null;
    current++;
  }
  return current;
}
