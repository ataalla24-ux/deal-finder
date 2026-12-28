import { gastroOperations } from './gastro-operations.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalInstagramPostKey, canonicalSocialPostKey } from '../scraper/deal-evidence-utils.js';
import { sourcePublicationYield } from './source-publication-yield.mjs';

const DAY = 86400000;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const rows = value => Array.isArray(value) ? value : [];
const cleanLabel = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 100) : '';
const iso = value => new Date(value).toISOString();

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return null;
  const parsed = Date.parse(value);
  const normalized = value.includes('.') ? value : value.replace('Z', '.000Z');
  return Number.isFinite(parsed) && iso(parsed) === normalized ? parsed : null;
}

function observedAt(value, now) {
  const at = timestamp(value);
  return at !== null && at <= now ? iso(at) : null;
}

function boundedCount(value, denominator) {
  const n = count(value);
  return n !== null && (denominator === null || n <= denominator) ? n : null;
}

function latestRun(source, now) {
  const run = source.lastRun || {};
  const at = observedAt(run.observedAt, now);
  const cohort = source.latestRunYield || {};
  const unique = at ? count(cohort.newDistinct) : null;
  const slack = boundedCount(at ? cohort.confirmedSlack : null, unique);
  const approved = boundedCount(at ? cohort.confirmedApproved : null, slack);
  return {
    source: cleanLabel(source.sourceKey), label: cleanLabel(source.sourceLabel), observedAt: at,
    startedAt: observedAt(run.startedAt, now), finishedAt: observedAt(run.finishedAt, now),
    outcome: at ? cleanLabel(run.outcome) || 'unknown' : 'unknown',
    freshness: at ? cleanLabel(run.evidenceFreshness) || 'unknown' : 'unknown',
    collectorCounts: at ? Object.fromEntries(Object.entries(run.counts || {}).filter(([, value]) => count(value) !== null)) : {},
    matched: {
      scope: at ? cleanLabel(cohort.scope) || null : null, uniqueCollectorCandidates: unique,
      currentVienna: boundedCount(at ? cohort.currentVienna : null, unique),
      confirmedSlack: slack, confirmedApproved: approved,
      observedPublic: boundedCount(at ? cohort.observedPublic : null, approved),
    },
  };
}

function receiptWindows(feedback, operations, now) {
  const previous = operations?.sourceYield;
  const feedbackAt = observedAt(feedback?.updatedAt, now);
  const report = feedbackAt && Array.isArray(feedback.events)
    ? sourcePublicationYield(feedback, { status: 'not-probed' }, previous, new Date(feedbackAt)) : previous;
  const asOf = observedAt(report?.asOf, now);
  const lastPublicCheck = observedAt(report?.lastPublicCheck, asOf ? Date.parse(asOf) : now);
  const windows = [7, 30].map(days => {
    const window = asOf && report?.feedbackAvailable === true && rows(report.windows).find(row => row?.days === days);
    const from = asOf ? iso(Date.parse(asOf) - days * DAY) : null;
    function stages(row) {
      const slack = count(row?.delivered);
      const approved = boundedCount(row?.approved, slack);
      const verified = boundedCount(row?.public, approved);
      const publicInWindow = lastPublicCheck && from && lastPublicCheck >= from;
      return { confirmedSlack: slack, confirmedApproved: approved, observedPublic: verified === 0 && !publicInWindow ? null : verified };
    }
    return { days, from, to: asOf, ...stages(window?.totals?.all),
      sources: rows(window?.sources).map(row => ({ source: cleanLabel(row.source), ...stages(row.all) })) };
  });
  return { asOf, feedbackSnapshotAt: feedbackAt, lastPublicCheck, windows,
    basis: 'First confirmed Slack receipt per deal ID, through the saved feedback snapshot. Approval and public observation require the matching card. Unobserved transitions cannot be counted as lost deals.' };
}

const BLOCK_GROUPS = {
  'kein konkreter Deal': 'offer-not-proven', 'kein echtes Post-Datum': 'original-date-unproven',
  'älter als 7 Tage': 'outside-source-age', 'abgelaufen': 'expired', 'Post-Datum in Zukunft': 'future-source-date',
  'ungültige URL': 'source-url-invalid', 'nicht Wien': 'vienna-unproven', 'ausgeschlossene Quelle': 'excluded-source',
  'Gottesdienste außerhalb Wochenlauf': 'weekly-directory', 'Gewinnspiel': 'contest', 'Meta-Graph-Widerspruch': 'source-conflict',
};

function validationSnapshot(report, now) {
  const at = observedAt(report?.generatedAt, now);
  const summary = report?.summary;
  const checked = at ? count(summary?.total) : null;
  const causes = {};
  for (const [label, value] of Object.entries(at ? summary?.reasonCategoryCounts || {} : {})) {
    const n = boundedCount(value, checked);
    if (n !== null) {
      const key = BLOCK_GROUPS[label] || 'other';
      causes[key] = (causes[key] || 0) + n;
    }
  }
  const dispositionCounts = value => Object.fromEntries(Object.entries(value || {})
    .filter(([key, n]) => /^[a-z-]+$/.test(key) && count(n) !== null));
  const imageCounts = at && report.imagePreparationDeferred && typeof report.imagePreparationDeferred === 'object'
    && !Array.isArray(report.imagePreparationDeferred) ? dispositionCounts(report.imagePreparationDeferred) : null;
  return { observedAt: at, runId: at && /^\d+$/.test(report?.runProvenance?.runId) ? String(report.runProvenance.runId) : null,
    checked, sourceValid: boundedCount(at ? summary?.allowed : null, checked),
    blocked: boundedCount(at ? summary?.blocked : null, checked), reasonOccurrences: causes,
    imagePreparationDeferred: imageCounts ? Object.values(imageCounts).reduce((sum, n) => sum + n, 0) : null,
    imagePreparationReasons: imageCounts,
    instagramDispositions: dispositionCounts(at ? report.instagramDelivery?.counts : null),
    tiktokDispositions: dispositionCounts(at ? report.tiktokDelivery?.counts : null),
    basis: 'One Central validation run, including retained inventory and probes. A row can have multiple reasons. An allowed row is not a Slack receipt.' };
}

const postIdentity = key => /^(?:instagram:|tiktok:video:)/.test(key);

function evidenceKey(value) {
  if (typeof value !== 'string' || value.length > 2000) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const host = url.hostname.replace(/^www\./, '');
    if (host === 'instagram.com') {
      return /^\/(?:[A-Za-z0-9._]+\/)?(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)
        ? canonicalInstagramPostKey(url.href) || null : null;
    }
    if (host === 'tiktok.com' || host === 'm.tiktok.com') {
      return /^\/@[A-Za-z0-9._-]+\/video\/\d+\/?$/.test(url.pathname) ? canonicalSocialPostKey(url.href) || null : null;
    }
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_.+|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  } catch { return null; }
}

// Optional manually curated reviews/vienna-reference-offers.json v1. The window
// uses UTC timestamps. Each row has id, originalUrl, verifiedAt, district (Vienna
// postcode), category, source, and optional independently confirmed URL aliases.
export function evaluateViennaReferenceSample(sample, candidateIndex, validity, now = new Date()) {
  const empty = { status: 'awaiting-reference-sample', denominator: null, campaignDenominator: null,
    discovered: null, sourceValid: null, notObserved: null, websiteUrlsSeen: null, websiteUrlsInValidation: null, rows: [] };
  if (sample == null) return empty;
  const from = timestamp(sample?.window?.from), to = timestamp(sample?.window?.to);
  if (sample.version !== 1 || from === null || to === null || from >= to || !Array.isArray(sample.offers)) {
    return { ...empty, status: 'invalid-reference-sample' };
  }
  if (to > +now) return { ...empty, status: 'reference-window-open', from: iso(from), to: iso(to) };
  const valid = [];
  let malformed = 0;
  for (const row of sample.offers) {
    const verifiedAt = timestamp(row?.verifiedAt);
    const keys = [row?.originalUrl, ...rows(row?.aliases)].map(evidenceKey);
    if (verifiedAt === null || verifiedAt < from || verifiedAt > to || keys.some(key => !key)
      || (row.aliases !== undefined && !Array.isArray(row.aliases)) || typeof row.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(row.id)
      || typeof row.district !== 'string' || !/^1(?:0[1-9]|1\d|2[0-3])0$/.test(row.district) || !cleanLabel(row.category) || !cleanLabel(row.source)) {
      malformed++;
      continue;
    }
    valid.push({ id: row.id, keys: [...new Set(keys)], district: row.district, category: cleanLabel(row.category), source: cleanLabel(row.source) });
  }
  // Two independent offers may share a mutable web page. Only the reference
  // ID and an immutable social post can identify duplicate sample entries.
  const identityKeys = row => [row.id, ...row.keys.filter(postIdentity)];
  const useCount = new Map();
  for (const row of valid) for (const key of identityKeys(row)) useCount.set(key, (useCount.get(key) || 0) + 1);
  const references = valid.filter(row => identityKeys(row).every(key => useCount.get(key) === 1));
  const indexAt = observedAt(candidateIndex?.generatedAt, +now);
  const discoveryAvailable = Boolean(indexAt && Date.parse(indexAt) >= from && Array.isArray(candidateIndex?.candidates));
  const indexBeforeWindowEnd = discoveryAvailable && Date.parse(indexAt) < to;
  const discovered = new Set();
  if (discoveryAvailable) for (const row of candidateIndex.candidates) {
    const at = timestamp(row?.discoveredAt);
    if (at !== null && at >= from && at <= Math.min(to, Date.parse(indexAt))) {
      for (const value of [row.url, row.postUrl]) discovered.add(evidenceKey(value));
    }
  }
  const validityAt = observedAt(validity?.generatedAt, Math.min(+now, to));
  const validationAvailable = Boolean(validityAt && Date.parse(validityAt) >= from && Array.isArray(validity?.allowed));
  const sourceValid = new Set(validationAvailable ? validity.allowed.map(row => evidenceKey(row?.url)) : []);
  const evaluated = references.map(({ keys, ...row }) => {
    const posts = keys.filter(postIdentity), websites = keys.filter(key => !postIdentity(key));
    return { ...row, campaignComparable: posts.length > 0, websites,
      discovered: posts.some(key => discovered.has(key)) ? true : null,
      sourceValid: posts.some(key => sourceValid.has(key)) ? true : null,
      websiteUrlSeen: websites.some(key => discovered.has(key)) ? true : null,
      websiteUrlInValidation: websites.some(key => sourceValid.has(key)) ? true : null };
  });
  function summarize(items) {
    const campaigns = items.filter(row => row.campaignComparable);
    const websites = new Set(items.flatMap(row => row.websites));
    const observedCampaigns = campaigns.filter(row => row.discovered).length;
    const observedWebsites = [...websites].filter(key => discovered.has(key)).length;
    return { denominator: items.length || null,
      campaignDenominator: campaigns.length || null,
      discovered: discoveryAvailable && campaigns.length && (!indexBeforeWindowEnd || observedCampaigns) ? observedCampaigns : null,
      sourceValid: validationAvailable && campaigns.length ? campaigns.filter(row => row.sourceValid).length : null,
      notObserved: discoveryAvailable && !indexBeforeWindowEnd && campaigns.length ? campaigns.length - observedCampaigns : null,
      websiteUrlsSeen: discoveryAvailable && websites.size && (!indexBeforeWindowEnd || observedWebsites) ? observedWebsites : null,
      websiteUrlsInValidation: validationAvailable && websites.size ? [...websites].filter(key => sourceValid.has(key)).length : null };
  }
  const groups = Object.fromEntries(['district', 'category', 'source'].map(field => {
    const grouped = Map.groupBy(evaluated, row => row[field]);
    return [field, Object.fromEntries([...grouped].map(([key, group]) => [key, summarize(group)]))];
  }));
  return {
    status: !evaluated.length ? 'awaiting-valid-references' : discoveryAvailable || validationAvailable ? 'observed-reference-sample' : 'reference-evidence-unavailable',
    from: iso(from), to: iso(to), ...summarize(evaluated), malformed, duplicateOrAmbiguous: valid.length - evaluated.length,
    candidateIndexObservedAt: indexAt, indexBeforeWindowEnd: discoveryAvailable ? indexBeforeWindowEnd : null,
    validationObservedAt: validationAvailable ? validityAt : null,
    groups, rows: evaluated.map(({ websites, ...row }) => row),
    basis: 'Independently verified offers compared with retained snapshots. Campaign counts require an exact social post identity. Website URL observations are separate. Unobserved references cannot establish missed offers or citywide recall.',
  };
}

export function buildViennaCoverageFunnel({ sourceHealth, operations, validity, feedback, candidateIndex,
  seen, feed, registryReport, referenceSample, meta, state, web, processing, worker, now = new Date() } = {}) {
  const healthAt = observedAt(sourceHealth?.generatedAt, +now);
  const seenAt = observedAt(seen?.generatedAt, +now);
  const feedAt = observedAt(feed?.lastUpdated, +now);
  const registryAt = registryReport?.schemaVersion === 1 ? observedAt(registryReport.generatedAt, +now) : null;
  const registryCounts = values => Object.fromEntries(Object.entries(values || {}).filter(([, n]) => count(n) !== null));
  const activeAccessPauses = rows(sourceHealth?.discoveryAvailability?.lanes).flatMap(row => {
    const at = observedAt(row?.observedAt, +now);
    const retryAt = timestamp(row?.retryAt);
    return at && row.status === 'paused' && retryAt !== null && retryAt > +now
      ? [{ lane: cleanLabel(row.name), reason: cleanLabel(row.reason), observedAt: at, retryAt: iso(retryAt) }] : [];
  });
  return { version: 1, checkedAt: iso(+now),
    gastro: gastroOperations({processing,worker,feedback,feed,candidateIndex,validity,sourceHealth,meta,state,web,now}),
    collectorSnapshot: { observedAt: healthAt, inventoryCandidates: healthAt ? count(sourceHealth.summary?.totalCandidates) : null,
      inventoryDistinct: healthAt ? count(sourceHealth.summary?.distinctCandidates) : null,
      sources: healthAt ? rows(sourceHealth.sources).filter(row => row?.sourceKey).map(row => latestRun(row, +now)) : [],
      basis: 'Collector inventory includes retained history. Current Vienna is an independently evidenced overlap with the latest known cohort, not a required prefix of Slack delivery.' },
    validation: validationSnapshot(validity, +now), receiptCohorts: receiptWindows(feedback, operations, +now),
    activeAccessPauses: healthAt ? activeAccessPauses : null,
    savedState: {
      seenSuppression: { observedAt: seenAt, knownKeys: seenAt && Array.isArray(seen.seenPostKeys) ? new Set(seen.seenPostKeys).size : null },
      repositoryFeed: { observedAt: feedAt, listedOffers: feedAt && Array.isArray(feed.deals) ? new Set(feed.deals.filter(row => row?.id).map(row => row.id)).size : null },
      currentlyHeldApproved: null,
      basis: 'Seen keys prevent repeats; they are not delivery receipts. Repository feed is not a public HTTP readback. Private approval queue is excluded.',
    },
    registry: { observedAt: registryAt, totals: registryAt ? registryCounts(registryReport.totals) : null,
      gaps: registryAt ? registryCounts(registryReport.gaps) : null,
      basis: 'Registered coverage is a source inventory, not evidence that offers were seen.' },
    referenceSample: evaluateViennaReferenceSample(referenceSample, candidateIndex, validity, now),
  };
}

export function readViennaCoverageFunnel(root = process.cwd(), now = new Date()) {
  const inputs = {};
  function read(name, file) {
    try {
      const value = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) { inputs[name] = 'invalid'; return null; }
      inputs[name] = 'loaded';
      return value;
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) {
        inputs[name] = error.code === 'ENOENT' ? 'missing' : 'invalid';
        return null;
      }
      throw error;
    }
  }
  const report = buildViennaCoverageFunnel({ now, sourceHealth: read('sourceHealth', 'docs/deal-source-health.json'),
    processing: read('processing','docs/discovery-processing-report.json'),
    worker: read('mediaWorker','source-state/instagram-media-report.json'),
    state: read('metaState','docs/meta-instagram-state.json'), meta: read('metaReport','docs/meta-instagram-report.json'),
    web: read('dailyWeb','source-state/vienna-daily.json'),
    operations: read('operations', 'reviews/server-operations-report.json'), validity: read('validity', 'docs/deal-validity-report.json'),
    feedback: read('feedback', 'docs/deal-review-feedback.json'), candidateIndex: read('candidateIndex', 'docs/deal-candidates-index.json'),
    seen: read('seen', 'docs/slack-seen-posts.json'), feed: read('feed', 'docs/deals.json'),
    registryReport: read('registry', 'docs/vienna-coverage-report.json'), referenceSample: read('referenceSample', 'reviews/vienna-reference-offers.json'),
  });
  if (inputs.referenceSample === 'invalid') report.referenceSample.status = 'invalid-reference-sample';
  return { ...report, inputs };
}

export function writeViennaCoverageFunnel(file, report) {
  const directory = fs.mkdtempSync(path.join(path.dirname(file), '.coverage-funnel-'));
  try {
    const temporary = path.join(directory, 'funnel.json');
    fs.writeFileSync(temporary, report);
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--write') || args.length > 1) throw Error('Usage: node scripts/vienna-coverage-funnel.mjs [--write]');
  const report = JSON.stringify(readViennaCoverageFunnel(), null, 2) + '\n';
  if (args[0] === '--write') writeViennaCoverageFunnel('docs/vienna-coverage-funnel.json', report);
  else process.stdout.write(report);
}
