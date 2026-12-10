import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

// Only known generated review inputs are exempt. New review files are source
// inputs by default, including coupon documents and nested merchant fixtures.
const mutableReviews = new Set([
  'approval-map-readiness.json', 'automatic-deal-maintenance-state.json',
  'automatic-publication-pilot.json', 'automatic-publication-review-pack.json',
  'city-flight-alternatives.json', 'deal-guide-candidates.json', 'deal-redemptions.json',
  'enrichment-inputs.json', 'generated-deal-images.json', 'live-deal-integrity-report.json',
  'live-deal-integrity-state.json', 'maintenance-source-evidence.json', 'maintenance-source-report.json',
  'map-addresses.json', 'map-business-campaigns.json', 'map-coverage.json', 'map-geocode-cache.json',
  'map-location-catalog.json', 'map-source-address-cache.json', 'server-blog-public-receipt.json',
  'server-blog-publication-batch.json', 'server-blog-publications.json', 'server-blog-report.json',
  'server-blog-state.json', 'server-operations-report.json', 'server-operations-report.md',
  'server-photo-audit-cache.json', 'server-quality-audit.json', 'slack-live-deal-list-state.json',
  'verified-expiry-archive.json', 'verified-expiry-report.json', 'verified-expiry-state.json',
  'vienna-merchant-directory.json', 'vienna-merchant-discovery-report.json',
  'vienna-merchant-offer-state.json', 'vienna-merchant-website-state.json',
]);

// Test code, dependencies, fixtures and publication policies must remain exact
// between an offline job and the fresh checkout made under the writer lock.
// Mutable feeds, queues and evidence are deliberately read again by the writer;
// its normal approval, image, map and commit-input guards remain authoritative.
export function isWorkflowPreflightSource(file) {
  if (file.startsWith('reviews/')) {
    const relative = file.slice('reviews/'.length);
    return !mutableReviews.has(relative)
      && !/^(?:deal-photos|generated-deal-image-staging)\//.test(relative);
  }
  return !/^(?:docs|reviews|source-state|output)\//.test(file)
    || /(?:^|\/)(?:test|tests|fixtures)\//.test(file)
    || /^docs\/assets\/.+\.json$/.test(file)
    || /(?:^|\/)(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|[^/]*\.(?:[cm]?js|jsx|tsx?|rb|py|sh|ya?ml))$/.test(file)
    || /(?:^|\/)[^/]*(?:policy|rules|config|schema)[^/]*\.json$/.test(file);
}

export function workflowPreflightSourceHash(cwd = process.cwd()) {
  const files = execFileSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
    'ls-files', '-z'], {cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024})
    .split('\0').filter(file => file && isWorkflowPreflightSource(file)).sort();
  if (!files.length) throw Error('No tracked workflow preflight sources');
  const hash = createHash('sha256').update('workflow-preflight-source-v1\0');
  for (const file of files) {
    const location = path.join(cwd, file);
    if (!fs.lstatSync(location).isFile()) throw Error(`Preflight source is not a regular file: ${file}`);
    const bytes = fs.readFileSync(location);
    hash.update(`${file}\0${bytes.length}\0`).update(bytes).update('\0');
  }
  return hash.digest('hex');
}

export function verifyWorkflowPreflightSource(expected, cwd = process.cwd()) {
  if (!/^[a-f0-9]{64}$/.test(expected || '')) throw Error('Missing or invalid successful preflight source hash');
  const actual = workflowPreflightSourceHash(cwd);
  if (actual !== expected) {
    const error = Error('Source changed after preflight; leave pending actions for a fresh tested run');
    error.code = 'PREFLIGHT_SOURCE_CHANGED';
    throw error;
  }
  return actual;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  if (mode === 'capture') {
    const hash = workflowPreflightSourceHash();
    if (!process.env.GITHUB_OUTPUT) throw Error('Missing preflight output destination');
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `source_hash=${hash}\n`);
    console.log('Captured exact workflow source, dependencies, fixtures and policy digest');
  } else if (mode === 'verify') {
    try {
      verifyWorkflowPreflightSource(process.env.PREFLIGHT_SOURCE_HASH);
    } catch (error) {
      if (error.code === 'PREFLIGHT_SOURCE_CHANGED' && process.env.GITHUB_OUTPUT) {
        fs.appendFileSync(process.env.GITHUB_OUTPUT, 'retryable_conflict=source-changed\n');
      }
      throw error;
    }
    console.log('Successful offline checks match the current writer sources');
  } else throw Error('Expected capture or verify');
}
