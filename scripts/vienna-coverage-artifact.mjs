import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { districtCodes, merchantUrl } from '../experiments/vienna-deal-coverage-v2/catalog.mjs';

const districts = new Set([...districtCodes, 'unknown', 'multi-district']);
const categories = new Set(['other', 'unknown', 'multi-category', 'restaurant', 'fast_food', 'deli', 'cafe',
  'food_court', 'bakery', 'confectionery', 'ice_cream', 'bar', 'pub', 'food', 'coffee', 'drinks', 'supermarket',
  'retail', 'shopping', 'museum', 'theatre', 'culture', 'family', 'sports_centre', 'sports', 'events', 'services', 'post_partner']);
const webCounts = ['configuredPageLimit', 'catalogDomains', 'ambiguousBusinessDomains', 'legacyRecentlyCheckedDomainsExcluded',
  'pilotRecentlyReadDomainsExcluded', 'domainsWithKnownPause', 'entryTargets', 'focusedOfferEntries', 'offerLinksDiscovered', 'pageRequests', 'robotsRequests',
  'pausedHosts', 'contentPagesFetched'];
const instagramCounts = ['accountsInRoster', 'accountsSelected', 'verifiedAccountsSelected', 'accountsWithUsableCachedPosts',
  'usableCachedPosts', 'newInstagramApiRequests', 'duplicates'];
const groupCounts = ['directoryRows', 'withoutEligibleWebsiteRows', 'catalogDomains', 'ambiguousBusinessDomains', 'domainsReadByPilot',
  'domainsWithoutSuccessfulPilotRead', 'plannedDomains', 'attemptedPages', 'notRequestedPages', 'readablePages',
  'unreadableAttemptedPages', 'readableWithoutOfferSignal', 'possibleOffers', 'heldSignals', 'reviewCandidates'];
const knownReasons = new Set(['account-not-yet-verified', 'vienna-branch-not-explicit', 'vienna-branch-not-confirmed',
  'offer-period-not-verified', 'seasonal-date-not-explicit', 'merchant-attribution-ambiguous',
  'same-source-url', 'same-social-post', 'likely-same-offer-review', 'ended']);
const networkReason = /^(?:(?:robots-)?http-\d{3}|known-cooldown|host-paused|robots-disallowed|non-public-dns|dns-timeout|page-limit|outside-allowed-url|outside-registry-host|challenge-page|non-html|body-limit|timeout|transport-or-availability)$/;
const sensitivePath = /(?:^|[\/._-])(?:reset|token|verify|oauth|callback|password|private|session)(?=$|[\/._-])/i;
const count = n => Number.isSafeInteger(n) && n >= 0;
const isHash = (value, size) => typeof value === 'string' && value.length === size && /^[a-f0-9]+$/i.test(value);

function calendar(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value ? value : null;
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return null;
  const parsed = Date.parse(value);
  const normalized = value.includes('.') ? value : value.replace('Z', '.000Z');
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === normalized ? normalized : null;
}

function publicReference(value) {
  if (typeof value !== 'string' || !/^https:\/\//.test(value)) return null;
  const post = /^https:\/\/(?:www\.)?instagram\.com\/(?:p|reels?|tv)\/([A-Za-z0-9_-]{5,32})\/?$/.exec(value);
  if (post) return `https://www.instagram.com/p/${post[1]}/`;
  if (/[?#]/.test(value)) return null;
  const url = merchantUrl(value);
  if (!url) return null;
  const parsed = new URL(url);
  const decodedPath = decodeURIComponent(parsed.pathname);
  return /\.(?:local|localhost|internal|onion)$/i.test(parsed.hostname) || /[?#%;]/.test(decodedPath) || sensitivePath.test(decodedPath)
    ? null : url;
}

function safeBenefit(benefit) {
  const { kind, value } = benefit || {};
  if (!Number.isFinite(value)) return null;
  if ((kind === '1+1' && value === 1) || (kind === 'free' && value === 0)
    || (kind === 'percent' && value > 0 && value <= 100)
    || (kind === 'price-eur' && value > 0 && value <= 10000 && Math.round(value * 100) / 100 === value)) return { kind, value };
  return null;
}

function metrics(record, fieldNames) {
  return Object.fromEntries(fieldNames.flatMap(key => count(record?.[key]) ? [[key, record[key]]] : []));
}

function reasonCounts(items) {
  if (!Array.isArray(items)) return null;
  const counters = {};
  for (const row of items) {
    const raw = row?.reason || row?.hold;
    const reason = knownReasons.has(raw) ? raw : 'other';
    counters[reason] = (counters[reason] || 0) + 1;
  }
  return counters;
}

function groupedMetrics(groups, accepts) {
  return Object.fromEntries(Object.entries(groups || {}).filter(([key]) => accepts(key))
    .map(([key, row]) => [key, metrics(row, groupCounts)]));
}

function provenance(env, sha256) {
  function decimal(value) { return typeof value === 'string' && /^\d{1,20}$/.test(value) ? value : null; }
  return { rawReportSha256: isHash(sha256, 64) ? sha256.toLowerCase() : null,
    repository: typeof env.GITHUB_REPOSITORY === 'string' && env.GITHUB_REPOSITORY.length <= 120
      && /^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY) ? env.GITHUB_REPOSITORY : null,
    headSha: isHash(env.GITHUB_SHA, 40) ? env.GITHUB_SHA.toLowerCase() : null,
    runId: decimal(env.GITHUB_RUN_ID), runAttempt: decimal(env.GITHUB_RUN_ATTEMPT),
    event: ['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) ? env.GITHUB_EVENT_NAME : null };
}

export function sanitizeViennaCoverageArtifact(report, { rawReportSha256 = null, env = {} } = {}) {
  const source = provenance(env, rawReportSha256);
  const isDailySkip = report?.mode === 'review-only' && report.status === 'daily-run-already-completed';
  const localDay = calendar(report?.localDay);
  if (isDailySkip) return { version: 1, status: 'daily-run-already-completed', source, localDay, candidates: [] };
  const generatedAt = timestamp(report?.generatedAt);
  if (report?.schemaVersion !== 2 || report.mode !== 'review-only' || !generatedAt || !localDay) {
    return { version: 1, status: 'unsupported-report', source, candidates: [] };
  }
  const candidateInput = Array.isArray(report.candidates) ? report.candidates : null;
  const candidates = [], droppedCandidates = {}, seen = new Set();
  const drop = key => { droppedCandidates[key] = (droppedCandidates[key] || 0) + 1; };
  for (const row of candidateInput || []) {
    const url = publicReference(row?.url);
    if (!url) { drop('unsafe-reference'); continue; }
    if (!isHash(row.evidenceHash, 64)) { drop('invalid-evidence-hash'); continue; }
    const benefit = safeBenefit(row.benefit);
    if (!benefit) { drop('invalid-benefit'); continue; }
    const validFrom = calendar(row.validFrom), validUntil = calendar(row.validUntil);
    const invalidDate = (original, parsed) => original != null && original !== '' && !parsed;
    if (invalidDate(row.validFrom, validFrom) || invalidDate(row.validUntil, validUntil) || (validFrom && validUntil && validFrom > validUntil)) {
      drop('invalid-validity'); continue;
    }
    const evidenceHash = row.evidenceHash.toLowerCase();
    const reference = `${url}:${evidenceHash}`;
    if (seen.has(reference)) { drop('repeat-reference'); continue; }
    seen.add(reference);
    candidates.push({ url, evidenceHash, benefit, validFrom, validUntil,
      district: districts.has(row.coverage?.district) ? row.coverage.district : null,
      category: categories.has(row.coverage?.category) ? row.coverage.category : null });
  }
  const web = report.web || {};
  const coverage = web.coverage;
  const errors = Object.entries(web.errors || {}).reduce((result, [key, value]) => {
    if (count(value)) {
      const reason = networkReason.test(key) ? key : 'other';
      result[reason] = (result[reason] || 0) + value;
    }
    return result;
  }, {});
  return { version: 1, status: candidateInput ? 'review-only' : 'candidate-inventory-unavailable', source, generatedAt, localDay,
    comparedKnownRows: count(report.comparedKnownRows) ? report.comparedKnownRows : null,
    web: { ...metrics(web, webCounts), errors,
      coverage: !coverage ? null : {
        ...metrics(coverage, ['unknownDistrictRows', 'rowsWithoutEligibleWebsite']),
        districts: groupedMetrics(coverage.districts, key => districts.has(key)),
        categories: groupedMetrics(coverage.categories, key => categories.has(key)),
        districtCategories: groupedMetrics(coverage.districtCategories, key => {
          const [district, category, extra] = key.split('/');
          return districts.has(district) && categories.has(category) && extra === undefined;
        }),
      },
    },
    instagram: { ...metrics(report.instagram, instagramCounts), sourceSnapshotAt: timestamp(report.instagram?.sourceSnapshotAt) },
    candidateCount: candidateInput?.length ?? null, candidates, droppedCandidates,
    held: reasonCounts(report.held), duplicates: reasonCounts(report.duplicates), skipped: reasonCounts(report.skipped),
  };
}

function main([input, output, ...extra]) {
  if (!input || !output || extra.length) throw Error('Usage: node scripts/vienna-coverage-artifact.mjs <raw-report> <new-artifact>');
  const raw = fs.readFileSync(input);
  let report;
  try { report = JSON.parse(raw.toString('utf8')); }
  catch { throw Error('Invalid Vienna coverage raw report JSON'); }
  const proof = sanitizeViennaCoverageArtifact(report, { rawReportSha256: createHash('sha256').update(raw).digest('hex'), env: process.env });
  const tempDir = fs.mkdtempSync(path.join(path.dirname(output), '.coverage-proof-'));
  try {
    const temp = path.join(tempDir, 'pilot.json');
    fs.writeFileSync(temp, JSON.stringify(proof, null, 2) + '\n', { mode: 0o600 });
    fs.linkSync(temp, output);
  } finally { fs.rmSync(tempDir, { recursive: true, force: true }); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main(process.argv.slice(2));
