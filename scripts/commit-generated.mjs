#!/usr/bin/env node
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn, spawnSync } from 'child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { computeDealsFeedVersion, stampDealsFeedFile, stampDealsFeedBundle } from './deals-feed-contract.mjs';
import { isViennaFlight, FLIGHT_ALTERNATIVES_PATH } from '../scraper/vienna-flight-offer.js';
import { mergeSourceOutbox } from './generated-source-merge.mjs';
import { privateCommunityRow } from './community-public-boundary.mjs';
import { assertPublicationSafe } from './repository-secret-guard.mjs';
import { minimizeCapturedPublicStates } from './minimize-public-state.mjs';

const DEFAULT_REMOTE = process.env.GIT_GENERATED_REMOTE || 'origin';
const DEFAULT_BRANCH = process.env.GIT_GENERATED_BRANCH || process.env.GITHUB_REF_NAME || 'main';
const DEFAULT_RETRIES = Number(process.env.GIT_GENERATED_PUSH_RETRIES || 4);
const DEFAULT_AUTHOR_NAME = process.env.GIT_AUTHOR_NAME || process.env.GIT_COMMITTER_NAME || 'Deal Bot';
const DEFAULT_AUTHOR_EMAIL = process.env.GIT_AUTHOR_EMAIL || process.env.GIT_COMMITTER_EMAIL || 'bot@freefinder.wien';
const DEALS_PAGE_OUTPUTS = ['docs/angebote-wien-heute.html', 'docs/sitemap.xml'];
const DEALS_PAGE_INPUTS = [
  'docs/deals.json', 'docs/deal-map-locations.json', 'docs/deals.js',
  'scripts/generate-seo-deals-page.mjs', 'scripts/website-deal-articles.mjs',
  'scripts/public-offer-window.mjs', 'scripts/reviewed-redemption.mjs', 'scripts/offer-terms.mjs',
  'scraper/explicit-offer-period.js', 'scraper/firecrawl-offer-type.js',
  'scripts/polish-website.mjs', 'scripts/blog-district-guides.mjs', 'scripts/deal-photos.mjs',
  'docs/assets/deal-photos/sources.json', 'docs/assets/blog/photos/sources.json',
  'docs/blog/gratis-wien-wochenende.html',
];
const MAP_GENERATED_FILES = [
  'docs/deal-map-locations.json',
  'reviews/map-geocode-cache.json',
  'reviews/map-coverage.json',
  'reviews/map-location-catalog.json',
  'reviews/map-source-address-cache.json',
  'reviews/map-business-campaigns.json',
];
const MAP_INPUT_FILES = [
  'docs/deals.json',
  // Expiry decisions must not publish over newer manual edits or recovery state.
  'docs/live-deal-edits.json',
  'reviews/verified-expiry-state.json',
  'reviews/verified-expiry-archive.json',
  'scripts/verified-expiry-apply.mjs',
  'reviews/automatic-maintenance-policy.json',
  'docs/deals-pending-gutscheine.json',
  'scraper/expiry-utils.js',
  'scraper/community-review-utils.js',
  'scraper/deal-validity-agent.js',
  'scraper/instagram-ai-validity-utils.js',
  'scraper/deal-normalization-utils.js',
  'reviews/automatic-deal-maintenance-state.json',
  'scripts/automatic-deal-maintenance.mjs',
  'scripts/public-offer-window.mjs',
  'reviews/live-deal-integrity-policy.json',
  'reviews/live-deal-integrity-state.json',
  'scripts/live-deal-integrity.mjs',
  'scripts/live-deal-duplicates.mjs',
  'scripts/live-deal-source-consistency.mjs',
  'scripts/approved-expiry-evidence.mjs',
  'scripts/repair-approved-social-start.mjs',
  'scripts/approved-offer-schedule.mjs',
  'scripts/expiry-embedded-clock-range.mjs',
  'scripts/expiry-original-today.mjs',
  'scraper/explicit-offer-period.js',
  'scraper/deal-evidence-utils.js',
  'scraper/offer-title-utils.js',
  'scripts/original-social-copy.mjs',
  'scripts/expiry-fixed-flight.mjs',
  'scripts/cheapest-city-flights.mjs',
  'scraper/vienna-flight-offer.js',
  'docs/deal-moderation.json',
  FLIGHT_ALTERNATIVES_PATH,
  'scripts/expiry-instagram-finite-range.mjs',
  'scripts/expiry-sparhamster-coupon.mjs',
  'scripts/refresh-maintenance-evidence.mjs',
  'reviews/maintenance-source-evidence.json',
  'docs/instagram-graph-post-evidence.json',
  'reviews/map-addresses.json',
  'reviews/enrichment-inputs.json',
  'scraper/deal-enrichment-state.js',
  'scraper/delivery-menu-evidence.js',
  'scraper/lieferando-offer-validity.js',
  'scraper/lieferando-discovery-evidence.js',
  'scraper/lieferando-pending-proof.js', 'scraper/recover-text-photo-approval.js',
  'scripts/live-deal-edits-lib.mjs',
  'scripts/deal-photo-contract.mjs',
  'scraper/deal-image-subject.js',
  'scraper/owner-gallery-offers.js','scraper/product-photo-evidence.js','scraper/reviewed-product-assets.js','scraper/offer-photo-scope.js',
  'scraper/deal-moderation-utils.js',
  'scraper/source-http-policy.js',
  'scraper/offer-period-fields.js',
  'scripts/deals-feed-contract.mjs',
  'reviews/map-chain-rules.json',
  // These are read/modify/write inputs as well as generated outputs.
  ...MAP_GENERATED_FILES.filter(file => file !== 'reviews/map-coverage.json'),
  'scripts/enrich-deal-map.mjs',
  'scripts/deal-map-enrichment.mjs',
  'scripts/deal-map-chain-rules.mjs',
  'scripts/deal-map-source-addresses.mjs',
  'scripts/deal-map-business.mjs',
  'scripts/sync-deal-map-references.mjs',
  'reviews/vienna-merchant-directory.json',
  'reviews/vienna-merchant-website-state.json',
  'reviews/vienna-merchant-offer-state.json',
  'docs/power-scraper-report.json',
  'scripts/discover-vienna-merchants.mjs',
  'scraper/vienna-merchant-discovery.js',
];

function cleanText(value) {
  return String(value || '').trim();
}

// The shared writer must not hold its lock until the entire job times out.
// Use the same Git deadline as discovery checkpoints. On Linux and macOS,
// stop Git's own process group as a hung HTTPS helper can outlive Git.
const GIT_TIMEOUT_MS = 45_000;
// This error is private to the local deadline. Git output, exit codes and
// remote error text (including "timed out") can never opt into a retry.
class SilentFetchTimeout extends Error {}
function runRemoteGit(args) {
  return new Promise((resolve, reject) => {
    const group = process.platform !== 'win32';
    const child = spawn('git', args, {
      detached: group, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT:'0', LC_ALL:'C' },
    });
    let settled = false, size = 0;
    const stdout = [], stderr = [];
    const timeout = setTimeout(() => abort('timed out', true), GIT_TIMEOUT_MS);
    function abort(reason, deadline = false) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      const silentFetch = deadline && args[0] === 'fetch' && size === 0
        && child.exitCode === null && child.signalCode === null;
      let stoppedGroup = false;
      if (child.pid) {
        try {
          if (group) stoppedGroup = process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch { child.kill('SIGKILL'); }
      }
      child.stdout.destroy();
      child.stderr.destroy();
      const Failure = silentFetch && stoppedGroup ? SilentFetchTimeout : Error;
      reject(new Failure('git ' + args[0] + ' ' + reason));
    }
    child.once('error', () => abort('failed to run'));
    for (const [stream, chunks] of [[child.stdout,stdout],[child.stderr,stderr]]) {
      stream.once('error', () => abort('output failed'));
      stream.on('data', chunk => {
        size += chunk.length;
        if (size > 1024 * 1024) abort('output too large');
        else chunks.push(chunk);
      });
    }
    child.once('close', (status,signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve({status,signal,stdout:Buffer.concat(stdout).toString(),stderr:Buffer.concat(stderr).toString()});
    });
  });
}

function runGit(args, options = {}) {
  const result = spawnSync('git', args, {
    timeout: GIT_TIMEOUT_MS, killSignal:'SIGKILL',
    cwd: process.cwd(),
    env: {
      ...process.env,
      ...(options.env || {}),
    },
    encoding: options.binary ? null : 'utf8',
    ...(options.maxBuffer ? { maxBuffer: options.maxBuffer } : {}),
  });
  // A killed status/listing must never be treated as an unchanged file.
  if (result.error || result.signal) {
    throw new Error('git ' + args[0] + (result.error?.code==='ETIMEDOUT' ? ' timed out' : ' failed to run'));
  }
  return result;
}

function gitOutput(args, options = {}) {
  const result = runGit(args, options);
  if (result.status !== 0) {
    const stderr = options.binary ? result.stderr?.toString('utf8') : result.stderr;
    throw new Error(`git ${args.join(' ')} failed: ${cleanText(stderr)}`);
  }
  return result.stdout;
}

const VIENNA_DAILY_FILE = 'source-state/vienna-daily.json';
const VIENNA_DAILY_INPUTS = [
  'scraper/discovery-collector-state.js', 'scraper/discovery-work-state.js',
  'scraper/discovery-archive.js', 'scraper/discovery-archive-20261228.json',
  'scraper/discovery-page-work.js',
  'scripts/discovery-work-publish.mjs', 'scraper/discovery-work-handoff.js',
  'scripts/commit-generated.mjs', 'scripts/discover-vienna-merchants.mjs',
  'scraper/vienna-daily-media.js', 'scripts/vienna-daily-media-setup.sh',
  'scripts/vienna-daily.mjs', 'scraper/vienna-daily-plan.js', 'scraper/vienna-reservation-status.js', 'scraper/vienna-daily-cache.js',
  'scraper/vienna-recovery.js', 'scraper/vienna-recovery-targets.js', 'scraper/vienna-recovery-instagram.js',
  'scraper/editorial-priority.js', 'scraper/offer-period-fields.js', 'scraper/firecrawl-offer-type.js',
  'scripts/deal-map-enrichment.mjs', 'scripts/deal-map-chain-rules.mjs',
  'scraper/vienna-district-deals.js', 'scraper/vienna-district-rotation.js', 'scraper/vienna-district-evidence.js',
  'scraper/vienna-search-plan.js', 'scraper/vienna-search-catalog.js', 'scraper/vienna-search-addresses.js',
  'reviews/vienna-search-hints.json', 'docs/vienna-discovery-accounts.json', 'docs/instagram-merchant-registry.json',
  '.github/workflows/vienna-daily-websites.yml', 'scripts/vienna-daily-trigger.mjs',
  'scraper/vienna-location-research.js', 'scraper/vienna-merchant-discovery.js',
  'scraper/merchant-offer-discovery.js', 'scraper/merchant-source-recovery.js',
  'scraper/merchant-offer-cards.js', 'scraper/vienna-yield-links.js',
  'scraper/vienna-yield-outcomes.js', 'scraper/vienna-yield-study.js',
  'scraper/vienna-official-categories.js', 'scraper/vienna-subpage-queue.js', 'scraper/vienna-yield-sitemap.js', 'scraper/vienna-yield-map-state.js',
  'scraper/source-http-policy.js', 'scraper/deal-moderation-utils.js',
  'scraper/vienna-daily-intake.js', 'scraper/centre-merchant-pages.js', 'scraper/centre-merchant-catalog.js',
  'scraper/power-food-extraction.js', 'scraper/deal-discovery-policy.js',
  'reviews/vienna-place-index.json', 'reviews/vienna-brand-websites.json',
  'reviews/vienna-search-phones.json', 'source-state/vienna-search-checks.json',
  'reviews/vienna-merchant-directory.json', 'reviews/vienna-merchant-website-state.json',
  'reviews/vienna-merchant-offer-state.json', 'docs/deal-moderation.json',
  'docs/power-scraper-report.json', 'package.json', 'package-lock.json',
];

const PHOTO_PATTERNS = ['docs/assets/approved-deal-photos/*.jpg', 'reviews/deal-photos/*.json',
  'reviews/generated-deal-image-staging/*.jpg', 'reviews/generated-deal-images.json'];

function parseArgs(argv) {
  const parsed = {
    message: '',
    remote: DEFAULT_REMOTE,
    branch: DEFAULT_BRANCH,
    retries: Number.isFinite(DEFAULT_RETRIES) && DEFAULT_RETRIES >= 0 ? DEFAULT_RETRIES : 4,
    skipConflicts: false,
    replaceConflicts: false,
    liveReviewCheckpointOnly: false,
    viennaDailyOnly: false,
    patterns: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--message' || arg === '-m') {
      parsed.message = cleanText(argv[i + 1]);
      i += 1;
    } else if (arg === '--remote') {
      parsed.remote = cleanText(argv[i + 1]) || parsed.remote;
      i += 1;
    } else if (arg === '--branch') {
      parsed.branch = cleanText(argv[i + 1]) || parsed.branch;
      i += 1;
    } else if (arg === '--retries') {
      const retries = Number(argv[i + 1]);
      parsed.retries = Number.isFinite(retries) && retries >= 0 ? retries : parsed.retries;
      i += 1;
    } else if (arg === '--skip-conflicts') {
      parsed.skipConflicts = true;
    } else if (arg === '--replace-conflicts') {
      parsed.replaceConflicts = true;
    } else if (arg === '--refresh-deals-page') {
      parsed.refreshDealsPage = true;
    } else if (arg === '--live-review-checkpoint-only') {
      parsed.liveReviewCheckpointOnly = true;
    } else if (arg === '--retry-photo-fetch') {
      parsed.retryPhotoFetch = true;
    } else if (arg === '--vienna-daily-only') {
      parsed.viennaDailyOnly = true;
    } else if (arg === '--files') {
      continue;
    } else {
      parsed.patterns.push(arg);
    }
  }

  if (parsed.retryPhotoFetch && (argv.length !== PHOTO_PATTERNS.length + 4
      || argv[0] !== '--retry-photo-fetch' || argv[1] !== '--message' || argv[3] !== '--files'
      || PHOTO_PATTERNS.some((pattern, i) => argv[i+4] !== pattern)
      || parsed.remote !== 'origin' || parsed.branch !== 'main' || parsed.retries > 4)) {
    throw new Error('Photo fetch retry requires exactly the approved image paths on origin/main without overrides');
  }
  // The only permitted invocation is one literal file and a message. Reject
  // path aliases, repeated flags, retry/branch overrides and mixed modes.
  if (argv.includes('--vienna-daily-only') && (!parsed.viennaDailyOnly || argv.length !== 5
      || argv[0] !== '--vienna-daily-only' || argv[1] !== '--message' || argv[3] !== '--files'
      || argv[4] !== VIENNA_DAILY_FILE || parsed.remote !== 'origin' || parsed.branch !== 'main')) {
    throw new Error('Vienna daily mode requires only the exact daily state file on origin/main without overrides');
  }
  if (!parsed.message) {
    throw new Error('Missing --message "Commit message"');
  }
  if (parsed.patterns.length === 0) {
    throw new Error('Missing --files <path> [path...]');
  }
  if (parsed.refreshDealsPage && (!parsed.patterns.includes('docs/deals.json')
      || !parsed.patterns.includes('docs/deal-map-locations.json') || parsed.skipConflicts || parsed.replaceConflicts)) {
    throw new Error('Website refresh requires the feed and map without conflict overrides');
  }
  if (parsed.liveReviewCheckpointOnly && (parsed.skipConflicts || parsed.replaceConflicts
      || parsed.patterns.length !== LIVE_REVIEW_CHECKPOINT_FILES.length
      || new Set(parsed.patterns).size !== LIVE_REVIEW_CHECKPOINT_FILES.length
      || parsed.patterns.some(file => !LIVE_REVIEW_CHECKPOINT_FILES.includes(file)))) {
    throw new Error('Live review checkpoint requires only the three exact review outputs and forbids conflict overrides');
  }
  return parsed;
}

const LIVE_REVIEW_CHECKPOINT_FILES = ['docs/source-review-cache.json',
  'docs/live-deal-llm-checkpoint.json', 'docs/live-deal-llm-review.json'];

async function captureLiveReviewCheckpointInputs(baseRef) {
  // Use exactly the producer's transitive policy/dependency closure. A source
  // push can race the short writer job, after its stage was already verified.
  const { sourceHashes } = await import('./live-review-staging.mjs');
  const sourceFiles = Object.keys(await sourceHashes(process.cwd()));
  const inputs = mapInputHashes(baseRef, ['docs/deals.json', ...sourceFiles]);
  for (const file of sourceFiles) {
    if (localFileHash(file) !== inputs.get(file)) {
      throw new Error(`Live review checkpoint source changed locally: ${file}; use committed source`);
    }
  }
  return inputs;
}

function assertLiveReviewCheckpointInputs(inputs, headRef) {
  const remoteInputs = mapInputHashes(headRef, [...inputs.keys()]);
  for (const [file, expected] of inputs) {
    if (remoteInputs.get(file) !== expected) {
      throw new Error(`Live review checkpoint source changed on remote: ${file}; rerun on latest source`);
    }
  }
}

function captureViennaDailyInputs(states, baseRef) {
  const [state] = states;
  if (states.length !== 1 || state.path !== VIENNA_DAILY_FILE || !state.exists || state.mode !== '100644'
      || !fs.lstatSync('source-state').isDirectory() || !fs.lstatSync(state.path).isFile()
      || JSON.parse(state.content.toString('utf8'))?.version !== 1) {
    throw new Error('Vienna daily mode requires one regular version 1 state file');
  }
  const inputs = mapInputHashes(baseRef, [...VIENNA_DAILY_INPUTS, VIENNA_DAILY_FILE]);
  if (!inputs.get(VIENNA_DAILY_FILE)) throw new Error('Vienna daily state missing from checkout');
  for (const file of VIENNA_DAILY_INPUTS) {
    if (localFileHash(file) !== inputs.get(file)) throw new Error(`Vienna daily input changed locally: ${file}`);
  }
  return inputs;
}

// The hourly site scanner consumes only the registry moderation list and
// the Power-owned URLs and access holds. Its other inputs, including the
// complete daily ledger, still have to match at each conditional push.
// Recheck the two projections against the original blobs on every retry.
function sameDailyReadSet(file, original, current, headRef) {
  const registry = file === 'docs/instagram-merchant-registry.json';
  if (!original || !current || (!registry && file !== 'docs/power-scraper-report.json')) return false;
  const entry = gitOutput(['ls-tree', headRef, '--', file]);
  if (!entry.startsWith('100644 blob ' + current + '\t')) return false;
  const projection = hash => {
    const bytes = gitOutput(['cat-file', 'blob', hash], { binary:true, maxBuffer:16*1024*1024 });
    if (contentHash(bytes) !== hash) throw Error('Unverified input');
    const data = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if (registry) {
      if (!Array.isArray(data.accounts) || !data.accounts.length || data.accounts.some(row =>
        typeof row?.username !== 'string' || !row.username.trim() || typeof row.blockedByModeration !== 'boolean')) {
        throw Error('Invalid registry');
      }
      const blocked = data.accounts.filter(row => row.blockedByModeration).map(row => row.username).sort();
      if (data.totalBlockedAccounts !== blocked.length || data.totalAccounts !== data.accounts.length) throw Error('Registry mismatch');
      return JSON.stringify(blocked);
    }
    if (!Array.isArray(data.sources) || !data.sources.length) throw Error('Invalid source report');
    return JSON.stringify(data.sources.map(row => {
      if (!row?.url || typeof row.url !== 'string' || !Array.isArray(row.pages ?? [])
        || (row.pages || []).some(page => !page?.url || typeof page.url !== 'string')) throw Error('Missing source URL');
      // Keep every host, path, redirect, ownership and cooldown field.
      return [row.source, row.url, row.finalUrl, row.cityGroup, row.status, row.operationalStatus,
        row.cooldown, row.pageCooldowns, (row.pages || []).map(page =>
          [page.url, page.finalUrl, page.status, page.cooldown, page.retryAt])];
    }));
  };
  try { return projection(original) === projection(current); }
  catch { return false; }
}

function assertViennaDailyInputs(inputs, headRef) {
  const hashes = mapInputHashes(headRef, [...inputs.keys()]);
  for (const [file, hash] of inputs) {
    if (hashes.get(file) !== hash && !sameDailyReadSet(file, hash, hashes.get(file), headRef)) {
      throw new Error(`Vienna daily input changed on remote: ${file}`);
    }
  }
}

function normalizeRepoPath(value) {
  return cleanText(value)
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
}

function isGlobPattern(value) {
  return /[*?[\]]/.test(value);
}

function statusChanged(filePath) {
  return cleanText(gitOutput(['status', '--porcelain', '--', filePath])).length > 0;
}

function listChangedPathspec(pattern) {
  const normalized = normalizeRepoPath(pattern);
  if (!normalized) return [];
  if (!isGlobPattern(normalized)) {
    return statusChanged(normalized) ? [normalized] : [];
  }

  return gitOutput(['ls-files', '-m', '-o', '-d', '--exclude-standard', '--', normalized])
    .split(/\r?\n/)
    .map(normalizeRepoPath)
    .filter(Boolean);
}

function uniqueChangedFiles(patterns) {
  const files = new Set();
  for (const pattern of patterns) {
    for (const file of listChangedPathspec(pattern)) files.add(file);
  }
  return [...files].sort((left, right) => left.localeCompare(right));
}

function captureFile(filePath) {
  const absolutePath = path.join(process.cwd(), filePath);
  if (!fs.existsSync(absolutePath)) {
    return {
      path: filePath,
      exists: false,
      mode: '100644',
      content: Buffer.alloc(0),
    };
  }

  const stat = fs.statSync(absolutePath);
  if (!stat.isFile()) return null;
  const modeMatch = cleanText(gitOutput(['ls-files', '-s', '--', filePath])).match(/^(\d{6})\s/);
  return {
    path: filePath,
    exists: true,
    mode: modeMatch?.[1] || (stat.mode & 0o111 ? '100755' : '100644'),
    content: fs.readFileSync(absolutePath),
  };
}

function assertNoPrivateCommunityOutput(states) {
  for (const state of states) {
    if (!state.exists) continue;
    if (state.path.startsWith('.community-internal/') || state.path === 'docs/deals-pending-community.json') {
      throw new Error('Refusing to publish a private community state file');
    }
    if (!['docs/deals-pending-all.json', 'docs/deal-review-feedback.json'].includes(state.path)) continue;
    const value = JSON.parse(state.content.toString('utf8'));
    if ([...(value.deals || []), ...(value.events || [])].some(privateCommunityRow)) {
      throw new Error('Refusing to publish a private community record');
    }
  }
}

function captureFiles(files) {
  return files.map(captureFile).filter(Boolean);
}

function remoteRef(remote, branch) {
  return `refs/remotes/${remote}/${branch}`;
}

async function fetchRemote(remote, branch) {
  const result = await runRemoteGit(['fetch', '--no-tags', remote, `+refs/heads/${branch}:${remoteRef(remote, branch)}`]);
  if (result.status !== 0) {
    throw new Error('git fetch failed');
  }
}

function pathChangedBetween(baseRef, headRef, filePath) {
  const result = runGit(['diff', '--quiet', baseRef, headRef, '--', filePath]);
  if (result.status === 0) return false;
  if (result.status === 1) return true;
  throw new Error(`git diff failed for ${filePath}: ${cleanText(result.stderr)}`);
}

function remoteFileContent(ref, filePath) {
  const result = runGit(['show', `${ref}:${filePath}`], { binary: true, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) return null;
  return Buffer.from(result.stdout);
}

function capturedMatchesRemote(state, ref) {
  const remoteContent = remoteFileContent(ref, state.path);
  if (!state.exists) return remoteContent === null;
  return remoteContent !== null && Buffer.compare(state.content, remoteContent) === 0;
}

let repositoryObjectFormat;
export function contentHash(content) {
  if (content === null) return null;
  if (!repositoryObjectFormat) {
    const format = cleanText(gitOutput(['rev-parse', '--show-object-format=storage']));
    if (!['sha1', 'sha256'].includes(format)) throw new Error(`Unsupported Git object format: ${format}`);
    repositoryObjectFormat = format;
  }
  // Git hashes the raw blob bytes after this length-prefixed header. Keep the
  // buffer in-process: a synchronous pipe can stall on large generated files.
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return createHash(repositoryObjectFormat).update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function mapInputHashes(ref, files = MAP_INPUT_FILES) {
  const hashes = new Map(files.map(file => [file, null]));
  const entries = gitOutput(['ls-tree', '-z', ref, '--', ...files]);
  for (const entry of entries.split('\0').filter(Boolean)) {
    const match = entry.match(/^\d{6} blob ([0-9a-f]+)\t(.+)$/);
    if (!match || !hashes.has(match[2])) throw new Error(`Invalid map input tree entry at ${ref}: ${entry}`);
    hashes.set(match[2], match[1]);
  }
  return hashes;
}

function localFileHash(filePath) {
  try {
    return contentHash(fs.readFileSync(path.join(process.cwd(), filePath)));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function captureMapReadInputs() {
  return new Map(MAP_INPUT_FILES
    .filter(file => !MAP_GENERATED_FILES.includes(file))
    .map(file => [file, localFileHash(file)]));
}

function captureMapConsistency(states, baseRef, readInputs, pageInputs) {
  const outputs = states.filter(state => MAP_GENERATED_FILES.includes(state.path)
    || (pageInputs && DEALS_PAGE_OUTPUTS.includes(state.path)));
  if (outputs.length === 0) return null;
  // A time-only refresh can change just HTML. Still check its source snapshot
  // on every push attempt, without making unrelated map writers guard the site.
  const files = new Set(outputs.some(state => MAP_GENERATED_FILES.includes(state.path)) ? MAP_INPUT_FILES : []);
  if (pageInputs) for (const file of pageInputs.keys()) files.add(file);
  const baseHashes = mapInputHashes(baseRef, [...files]);
  return {
    outputs,
    inputs: [...files].map(file => ({
      path: file,
      baseHash: baseHashes.get(file),
      hash: readInputs?.has(file) ? readInputs.get(file)
        : pageInputs?.has(file) ? pageInputs.get(file) : localFileHash(file),
    })),
  };
}

function assertMapRemoteInputs(guard, headRef, reportApprovalConflict = false) {
  if (!guard) return;
  const hashes = mapInputHashes(headRef, guard.inputs.map(input => input.path));
  const changed = guard.inputs.filter(input => hashes.get(input.path) !== input.baseHash);
  if (changed.length > 0) {
    if (reportApprovalConflict && process.env.GITHUB_OUTPUT) {
      fs.appendFileSync(process.env.GITHUB_OUTPUT, 'retryable_conflict=map-input-changed\n');
    }
    throw new Error('Map input consistency check failed: remote changed ' +
      `${changed.map(input => input.path).join(', ')}. ` +
      'Rerun this workflow so it regenerates the feed, map and coverage on the latest main. ' +
      '--skip-conflicts and --replace-conflicts cannot bypass this check.');
  }
  return hashes;
}

function assertMapInputsRetained(guard, states, remoteHashes) {
  if (!guard) return;
  const retained = new Map(states.map(state => [state.path, state]));
  const dropped = guard.outputs.filter(state => !retained.has(state.path));
  const mismatched = guard.inputs.filter(input => {
    const state = retained.get(input.path);
    const hash = state ? contentHash(state.exists ? state.content : null) : remoteHashes.get(input.path);
    return hash !== input.hash;
  });
  if (dropped.length > 0 || mismatched.length > 0) {
    const paths = [...new Set([...dropped, ...mismatched].map(input => input.path))];
    throw new Error('Map input consistency check failed: the generated batch would not retain ' +
      `${paths.join(', ')}. Rerun this workflow and include the read inputs with the map and coverage; ` +
      'refusing a partial generated commit.');
  }
}

function captureBlogConsistency(states, baseRef) {
  if (!states.some(state => state.path === 'reviews/server-blog-publications.json')) return null;
  const batchPath = 'reviews/server-blog-publication-batch.json';
  const batch = JSON.parse(fs.readFileSync(batchPath, 'utf8'));
  if (batch.version !== 1 || !/^[a-z0-9-]+$/.test(batch.slug) || !/^20\d{2}-\d{2}-\d{2}$/.test(batch.day)
    || !Array.isArray(batch.inputs) || !Array.isArray(batch.outputs)) throw Error('Invalid blog publication batch');
  const required = [batchPath, 'reviews/server-blog-publications.json', 'reviews/server-blog-state.json',
    'reviews/server-blog-report.json', `reviews/${batch.day}-daily-blog.json`, `docs/blog/${batch.slug}.html`, 'docs/sitemap.xml',
    ...(batch.kind === 'revision' ? ['docs/blog/index.html'] : [])];
  if (required.some(file => !batch.outputs.includes(file) || !batch.inputs.includes(file))
    || !batch.inputs.includes('docs/deals.json') || !batch.inputs.includes('reviews/maintenance-source-evidence.json')) throw Error('Incomplete blog publication batch');
  const paths = [...new Set([...batch.inputs, ...batch.outputs])];
  if (paths.some(file => typeof file !== 'string' || !/^(docs|reviews|scripts|scraper)\/[a-zA-Z0-9_./-]+$/.test(file) || file.split('/').includes('..'))) throw Error('Invalid blog input path');
  return {
    outputs: required,
    inputs: paths.map(file => ({ path: file, baseHash: contentHash(remoteFileContent(baseRef, file)), hash: localFileHash(file) })),
  };
}

function assertBlogConsistency(guard, states, headRef) {
  if (!guard) return;
  const retained = new Map(states.map(state => [state.path, state]));
  for (const input of guard.inputs) {
    const remoteHash = contentHash(remoteFileContent(headRef, input.path));
    if (remoteHash !== input.baseHash) throw Error(`Blog input consistency check failed: remote changed ${input.path}`);
    const state = retained.get(input.path);
    const retainedHash = state ? contentHash(state.exists ? state.content : null) : remoteHash;
    if (retainedHash !== input.hash) throw Error(`Blog input consistency check failed: partial batch omits ${input.path}`);
  }
  if (guard.outputs.some(file => !fs.existsSync(file))) throw Error('Blog publication output missing');
}

function latestIso(left, right) {
  const leftTimestamp = Date.parse(cleanText(left));
  const rightTimestamp = Date.parse(cleanText(right));
  if (!Number.isFinite(leftTimestamp)) return cleanText(right);
  if (!Number.isFinite(rightTimestamp)) return cleanText(left);
  return leftTimestamp >= rightTimestamp ? cleanText(left) : cleanText(right);
}

function mergeJsonRecords(remoteRows, localRows, keyFor, mergeRecord = (remote, local) => ({ ...remote, ...local })) {
  const merged = new Map();
  let anonymous = 0;
  for (const row of [...remoteRows, ...localRows]) {
    const key = cleanText(keyFor(row)) || `anonymous:${anonymous++}`;
    merged.set(key, merged.has(key) ? mergeRecord(merged.get(key), row) : row);
  }
  return [...merged.values()];
}

function jsonSignature(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

function queueDealKey(deal) {
  const slackTs = cleanText(deal?.slackTs);
  if (slackTs) return `slack:${slackTs}`;
  const id = cleanText(deal?.id);
  const url = cleanText(deal?.url);
  if (id || url) return `deal:${id}|${url}`;
  return `anonymous:${jsonSignature(deal)}`;
}

function recordsByKey(rows, keyFor) {
  const records = new Map();
  for (const row of rows) records.set(keyFor(row), row);
  return records;
}

function mergeQueueThreeWay(baseRows, remoteRows, localRows) {
  const base = recordsByKey(baseRows, queueDealKey);
  const remote = recordsByKey(remoteRows, queueDealKey);
  const local = recordsByKey(localRows, queueDealKey);
  const merged = new Map(remote);

  // Local removals are intentional validity/pruning decisions. In particular,
  // a remote approval deletion must not be resurrected by an unchanged checkout.
  for (const key of base.keys()) {
    if (!local.has(key) && jsonSignature(remote.get(key)) === jsonSignature(base.get(key))) merged.delete(key);
  }

  for (const [key, localDeal] of local.entries()) {
    const baseDeal = base.get(key);
    const remoteDeal = remote.get(key);
    if (!baseDeal) {
      merged.set(key, remoteDeal || localDeal);
      continue;
    }
    if (jsonSignature(baseDeal) !== jsonSignature(localDeal) && remoteDeal) {
      const next = { ...remoteDeal };
      for (const field of new Set([...Object.keys(baseDeal), ...Object.keys(localDeal)])) {
        if (jsonSignature(localDeal[field]) === jsonSignature(baseDeal[field])) continue;
        // Preserve a concurrent correction; carry only this run's independent changes.
        if (jsonSignature(remoteDeal[field]) !== jsonSignature(baseDeal[field])) continue;
        if (Object.hasOwn(localDeal, field)) next[field] = localDeal[field];
        else delete next[field];
      }
      merged.set(key, next);
    }
    // If remote removed a base deal, respect that deletion even when this run
    // enriched its stale local copy.
  }
  return [...merged.values()];
}

// The lightweight publisher is also copied without the scraper runtime.
// Match the records emitted by graphHashtagReceipt in deal-review-feedback.js.
function newGraphDispatch(event) {
  const receipt = event.graphHashtagReceipt;
  if (!receipt || Object.keys(receipt).length !== 4
      || !['meta', 'combined'].includes(receipt.collector)
      || !['standard', 'review'].includes(receipt.lane)
      || typeof receipt.tag !== 'string' || !/^[a-z0-9_äöüß]{1,80}$/.test(receipt.tag)
      || !/^instagram:[A-Za-z0-9_-]+$/.test(event.key) || event.key !== event.postKey
      || !/^\d{10}\.\d{6}$/.test(event.slackTs) || event.slackTs === event.slackThreadTs
      || typeof receipt.at !== 'string' || receipt.at !== event.slackSentAt || !Number.isFinite(Date.parse(receipt.at))
      || new Date(receipt.at).toISOString() !== receipt.at
      || Math.abs(Date.parse(receipt.at) - Number(event.slackTs) * 1000) > 300000
      || event.decision || event.decidedAt || event.decisionSource || event.publicationStatus !== 'pending') return false;
  const post = typeof event.url === 'string'
    && event.url.match(/^https:\/\/(?:(?:www|m)\.)?instagram\.com\/(?:p|reels?|tv)\/([A-Za-z0-9_-]+)(?:[/?#]|$)/i);
  if (!post || 'instagram:' + post[1] !== event.postKey) return false;
  const meta = receipt.collector === 'meta';
  if (receipt.lane === 'review') {
    return event.socialFoodReview === true && !event.discoverySourceType && !event.discoverySourceName
      && event.originSource === (meta ? 'Meta Instagram Graph' : 'Wien Deals Combined');
  }
  return !event.socialFoodReview && event.discoverySourceType === 'hashtag'
    && typeof event.discoverySourceName === 'string'
    && event.discoverySourceName.normalize('NFC').toLowerCase() === '#' + receipt.tag
    && event.originSource === (meta ? 'Meta Instagram Hashtag API' : 'Wien Deals Combined Graph');
}

function appendNewGraphDispatches(base, remote, local) {
  if (![base, remote, local].every(store => store?.version === 1 && Array.isArray(store.events)
      && store.events.every(row => typeof row?.key === 'string' && row.key.trim()
        && (row.postKey == null || typeof row.postKey === 'string')
        && (row.slackTs == null || typeof row.slackTs === 'string')))) return null;

  // Base identities also reserve rows deleted remotely. Never patch a review,
  // even when a concurrent correction changed its delivery timestamp or key.
  const taken = new Set();
  const identities = row => [row.key, row.postKey, row.slackTs && 'slack:' + row.slackTs].filter(Boolean);
  for (const row of [...base.events, ...remote.events]) {
    for (const id of identities(row)) taken.add(id);
  }
  const events = [...remote.events];
  for (const row of local.events) {
    if (taken.has(row.key) || !newGraphDispatch(row)) continue;
    const ids = identities(row);
    if (ids.some(id => taken.has(id))) continue;
    events.push(row);
    for (const id of ids) taken.add(id);
  }
  if (events.length === remote.events.length) return null;
  return { ...remote, events, updatedAt: latestIso(remote.updatedAt, local.updatedAt) };
}

function mergeKnownGeneratedJson(state, ref, baseRef) {
  const remoteContent = remoteFileContent(ref, state.path);
  if (!state.exists || !remoteContent) return null;
  let localPayload;
  let remotePayload;
  let basePayload;
  try {
    localPayload = JSON.parse(state.content.toString('utf8'));
    remotePayload = JSON.parse(remoteContent.toString('utf8'));
    const baseContent = remoteFileContent(baseRef, state.path);
    basePayload = baseContent ? JSON.parse(baseContent.toString('utf8')) : {};
  } catch {
    return null;
  }

  if (state.path === 'docs/deal-review-feedback.json') {
    const payload = appendNewGraphDispatches(basePayload, remotePayload, localPayload);
    return payload && { ...state, content: Buffer.from(`${JSON.stringify(payload, null, 2)}\n`) };
  }

  if (state.path === 'docs/vienna-food-benefit-pause.json') {
    const localAt = localPayload.retryAt ? Date.parse(localPayload.retryAt) : 0;
    const remoteAt = remotePayload.retryAt ? Date.parse(remotePayload.retryAt) : 0;
    if (!Number.isFinite(localAt) || !Number.isFinite(remoteAt)) return null;
    const payload = localAt >= remoteAt ? localPayload : remotePayload;
    return { ...state, content: Buffer.from(`${JSON.stringify(payload, null, 2)}\n`) };
  }

  if (['docs/carrier-benefit-pause.json', 'docs/reviewed-social-source-pause.json'].includes(state.path)) {
    if ([localPayload, remotePayload].some(payload => !payload || typeof payload !== 'object' || Array.isArray(payload))) return null;
    const payload = { ...remotePayload };
    for (const [origin, row] of Object.entries(localPayload)) {
      const localAt = Date.parse(row?.retryAt);
      const remoteAt = payload[origin] ? Date.parse(payload[origin]?.retryAt) : 0;
      if (!Number.isFinite(localAt) || !Number.isFinite(remoteAt)) return null;
      if (localAt >= remoteAt) payload[origin] = row;
    }
    if (Object.values(payload).some(row => !Number.isFinite(Date.parse(row?.retryAt)))) return null;
    return { ...state, content: Buffer.from(`${JSON.stringify(payload, null, 2)}\n`) };
  }

  if (state.path === 'docs/deals-pending-all.json'
      || /^docs\/deals-pending-(?:gastro2|food3|firecrawl[245])\.json$/.test(state.path)) {
    if (![basePayload, localPayload, remotePayload].every(payload => Array.isArray(payload?.deals))) return null;
    const baseDeals = Array.isArray(basePayload?.deals) ? basePayload.deals : [];
    const remoteDeals = Array.isArray(remotePayload?.deals) ? remotePayload.deals : [];
    const localDeals = Array.isArray(localPayload?.deals) ? localPayload.deals : [];
    const deals = mergeQueueThreeWay(baseDeals, remoteDeals, localDeals);
    const payload = {
      ...remotePayload,
      ...localPayload,
      deals,
      totalDeals: deals.length,
      updatedAt: latestIso(remotePayload?.updatedAt, localPayload?.updatedAt) || new Date().toISOString(),
    };
    return { ...state, content: Buffer.from(`${JSON.stringify(payload, null, 2)}\n`) };
  }

  if (state.path === 'docs/instagram-graph-post-evidence.json') {
    const remotePosts = Array.isArray(remotePayload?.posts) ? remotePayload.posts : [];
    const localPosts = Array.isArray(localPayload?.posts) ? localPayload.posts : [];
    const posts = mergeJsonRecords(remotePosts, localPosts, (post) => post?.postKey, (left, right) => {
      const newest = Date.parse(right?.verifiedAt || '') >= Date.parse(left?.verifiedAt || '') ? right : left;
      const older = newest === right ? left : right;
      return {
        ...older,
        ...newest,
        sourceTypes: [...new Set([...(older?.sourceTypes || []), ...(newest?.sourceTypes || [])])],
        sourceNames: [...new Set([...(older?.sourceNames || []), ...(newest?.sourceNames || [])])],
      };
    }).sort((left, right) => Date.parse(right?.sourcePublishedAt || '') - Date.parse(left?.sourcePublishedAt || ''));
    const payload = {
      ...remotePayload,
      ...localPayload,
      generatedAt: latestIso(remotePayload?.generatedAt, localPayload?.generatedAt) || new Date().toISOString(),
      totalPosts: posts.length,
      blockedPosts: posts.filter((post) => cleanText(post?.blockingReason)).length,
      posts,
    };
    return { ...state, content: Buffer.from(`${JSON.stringify(payload, null, 2)}\n`) };
  }

  if (/^docs\/deals-pending-(?!all\.json$)[a-z0-9-]+\.json$/.test(state.path)) {
    try {
      const payload = mergeSourceOutbox(basePayload, remotePayload, localPayload);
      return { ...state, content: Buffer.from(`${JSON.stringify(payload, null, 2)}\n`) };
    } catch { return null; }
  }
  return null;
}

function resolveSameFileRemoteChanges(states, baseRef, headRef, options = {}) {
  const conflicts = [];
  const safeStates = [];
  const mergedFiles = [];
  const replacedFiles = [];

  for (const state of states) {
    const changedRemotely = pathChangedBetween(baseRef, headRef, state.path);
    if (changedRemotely && !capturedMatchesRemote(state, headRef)) {
      // This registry is rebuilt from authoritative feed/feedback/watchlist data.
      // A stale derived snapshot must not abort an otherwise valid approval.
      if (state.path === 'docs/instagram-merchant-registry.json') {
        console.log('Keeping concurrent Instagram merchant registry; regular registry rebuild will include committed source changes');
        continue;
      }
      if (/^docs\/deals-pending-(?:gastro2|food3|firecrawl[245])\.json$/.test(state.path)) {
        const mergedState = mergeKnownGeneratedJson(state, headRef, baseRef);
        if (mergedState && !options.replaceConflicts) {
          safeStates.push(mergedState);
          mergedFiles.push(state.path);
          continue;
        }
      }
      if (['docs/vienna-food-benefit-pause.json', 'docs/carrier-benefit-pause.json', 'docs/reviewed-social-source-pause.json'].includes(state.path)) {
        const mergedState = mergeKnownGeneratedJson(state, headRef, baseRef);
        if (mergedState) {
          safeStates.push(mergedState);
          mergedFiles.push(state.path);
        } else conflicts.push(state.path);
        continue;
      }
      if (options.replaceConflicts) {
        safeStates.push(state);
        replacedFiles.push(state.path);
        continue;
      }
      if (options.skipConflicts) {
        const mergedState = mergeKnownGeneratedJson(state, headRef, baseRef);
        if (mergedState) {
          safeStates.push(mergedState);
          mergedFiles.push(state.path);
          continue;
        }
      }
      conflicts.push(state.path);
      continue;
    }
    safeStates.push(state);
  }

  if (conflicts.length > 0 && !options.skipConflicts) {
    throw new Error(
      'Remote changed the same generated file(s) while this job was running: ' +
      `${conflicts.join(', ')}. Rerun this workflow so it regenerates on the latest main.`
    );
  }
  if (conflicts.length > 0) {
    console.log(`Skipping remotely changed generated file(s): ${conflicts.join(', ')}`);
  }
  if (mergedFiles.length > 0) {
    console.log(`Merged concurrent generated state for: ${mergedFiles.join(', ')}`);
  }
  if (replacedFiles.length > 0) {
    console.log(`Replacing concurrent generated state for source-owned file(s): ${replacedFiles.join(', ')}`);
  }
  return safeStates;
}

function writeTempFile(state, tempDir) {
  const tempPath = path.join(tempDir, state.path);
  fs.mkdirSync(path.dirname(tempPath), { recursive: true });
  fs.writeFileSync(tempPath, state.content);
  return tempPath;
}

function commitFromCapturedFiles(states, message, headRef, tempDir) {
  const indexFile = path.join(tempDir, `index-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const env = {
    GIT_INDEX_FILE: indexFile,
    GIT_AUTHOR_NAME: DEFAULT_AUTHOR_NAME,
    GIT_AUTHOR_EMAIL: DEFAULT_AUTHOR_EMAIL,
    GIT_COMMITTER_NAME: DEFAULT_AUTHOR_NAME,
    GIT_COMMITTER_EMAIL: DEFAULT_AUTHOR_EMAIL,
  };
  gitOutput(['read-tree', headRef], { env });
  for (const state of states) {
    if (!state.exists) {
      gitOutput(['update-index', '--force-remove', '--', state.path], { env });
      continue;
    }
    const tempPath = writeTempFile(state, tempDir);
    const hash = cleanText(gitOutput(['hash-object', '-w', tempPath]));
    gitOutput(['update-index', '--add', '--cacheinfo', `${state.mode},${hash},${state.path}`], { env });
  }

  const tree = cleanText(gitOutput(['write-tree'], { env }));
  const remoteTree = cleanText(gitOutput(['rev-parse', `${headRef}^{tree}`]));
  if (tree === remoteTree) return '';
  return cleanText(gitOutput(['commit-tree', tree, '-p', headRef, '-m', message], { env }));
}

// Retry only a single explicit ref refusal for the exact attempted update.
// In particular an HTTP failure can arrive after the write was accepted.
function rejectedBranchUpdate(result, commit, branch, head) {
  if (result.signal || result.status !== 1 ||
      /retry-after|rate.limit|HTTP [45]\d\d|error: [45]\d\d|RPC failed|fatal:|permission denied|authentication failed/i.test(result.stderr))
    return false;
  const lines=result.stdout.split(/\r?\n/).filter(line=>/^.\t/.test(line));
  const prefix='!\t'+commit+':refs/heads/'+branch+'\t';
  if (lines.length !== 1 || !lines[0].startsWith(prefix)) return false;
  const reason=lines[0].slice(prefix.length);
  if (reason==='[rejected] (fetch first)' || reason==='[rejected] (non-fast-forward)' ||
      reason==='[remote rejected] (incorrect old value provided)' || reason==='[remote rejected] (failed to update ref)')
    return true;
  const lock="[remote rejected] (cannot lock ref 'refs/heads/"+branch+"': is at ";
  if (!reason.startsWith(lock)) return false;
  const current=reason.slice(lock.length,lock.length+head.length);
  return current!==head && /^[a-f0-9]+$/.test(current) && reason===lock+current+' but expected '+head+')';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Reuse an existing metadata writer when the scheduled audit has not started.
// This only chooses the normal atomic feed path; it cannot fetch or approve.
export function integrityFallbackDue({ policy, status, deals, now = new Date() } = {}) {
  if (policy?.enabled !== true) return false;
  const interval = policy.expectedCheckIntervalMinutes;
  if (policy.version !== 1 || !Number.isInteger(interval) || interval < 1 || interval > 1440) {
    throw Error('Invalid integrity fallback policy');
  }
  if (!Number.isFinite(+now)) throw Error('Invalid integrity fallback clock');
  if (!Array.isArray(deals)) throw Error('Invalid integrity fallback feed');
  const checkedAt = typeof status?.checkedAt === 'string' ? Date.parse(status.checkedAt) : NaN;
  if (status?.version !== 1 || !Number.isFinite(checkedAt)
    || new Date(checkedAt).toISOString() !== status.checkedAt || checkedAt > +now
    || +now - checkedAt >= interval * 60000) return true;
  return status.publishedFeedVersion !== computeDealsFeedVersion(deals) || status.liveCount !== deals.length;
}

// Only these standalone collectors own these complete output sets. If another
// writer completed our optional audit, retain its entire feed and audit. Never
// drop a file from a requested feed, map, review or mixed publication.
const collectorOutputs = [
  ['docs/deals-pending-member-benefits.json','docs/vienna-food-benefit-pause.json',
    'docs/carrier-benefit-pause.json','docs/carrier-benefit-coverage.json'],
  ...['power','food3','firecrawl2','firecrawl4','firecrawl5','gastro2'].map(id => [
    'docs/deals-pending-'+id+'.json','docs/deal-pipeline-last-run-'+id+'.json',
    'docs/deal-pipeline-runs-'+id+'.json',...(id==='power'?['docs/power-scraper-report.json']:[]),
  ]),
];
function completedRemoteAudit(baseRef,headRef) {
  const policyFile='reviews/live-deal-integrity-policy.json';
  const statusFile='docs/deal-integrity-status.json', reportFile='reviews/live-deal-integrity-report.json';
  if (baseRef===headRef || pathChangedBetween(baseRef,headRef,policyFile)
    || !pathChangedBetween(baseRef,headRef,statusFile) || !pathChangedBetween(baseRef,headRef,reportFile)) return false;
  const read=file=>JSON.parse(remoteFileContent(headRef,file)?.toString() || 'null');
  const policy=read(policyFile), status=read(statusFile), report=read(reportFile), feed=read('docs/deals.json');
  const deals=Array.isArray(feed)?feed:feed?.deals;
  return policy?.enabled===true && !integrityFallbackDue({policy,status,deals})
    && report?.version===1 && report.checkedAt===status.checkedAt
    && report.finalCount===status.liveCount && Number.isSafeInteger(status.assessedCount)
    && report.assessedCount===status.assessedCount && report.assessedIds?.length===report.assessedCount
    && typeof report.inputFeedVersion==='string' && report.inputFeedVersion===status.assessmentInputFeedVersion;
}

// Central refreshes Instagram evidence independently of Power. Its newer
// observation invalidates the optional audit, never the Power observations.
// Only discard the entire optional batch, leaving the audit due on main.
function powerGraphRefresh(collector, standalone, inputs, baseRef, headRef) {
  if (!standalone?.length || !collector.includes('docs/power-scraper-report.json') || !inputs
      || headRef===baseRef || standalone.some(state=>!state.exists)) return false;
  const graph='docs/instagram-graph-post-evidence.json';
  const remote=mapInputHashes(headRef,inputs.map(input=>input.path));
  const changed=inputs.filter(input=>remote.get(input.path)!==input.baseHash);
  if (changed.length!==1 || changed[0].path!==graph || !remote.get(graph)
      || changed[0].hash!==changed[0].baseHash) return false;
  // Changed files still go through normal same-file conflict checks. An
  // unchanged member of this four-file set cannot be replaced behind our back.
  return collector.every(file=>standalone.some(state=>state.path===file)
    || !pathChangedBetween(baseRef,headRef,file));
}

async function includeOverdueIntegrityFeed(options, dealsPath) {
  if (options.patterns.map(normalizeRepoPath).includes(dealsPath)) return;
  const policyPath = 'reviews/live-deal-integrity-policy.json';
  if (!fs.existsSync(policyPath)) return;
  const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  if (policy.enabled !== true) return;
  let status = null;
  try { status = JSON.parse(fs.readFileSync('docs/deal-integrity-status.json', 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  const feed = JSON.parse(fs.readFileSync(dealsPath, 'utf8'));
  const deals = Array.isArray(feed) ? feed : feed?.deals;
  if (integrityFallbackDue({ policy, status, deals })) {
    // Lightweight identity writers intentionally have no installed packages.
    // They may publish their metadata, but must not claim a completed audit.
    try { await import('./live-deal-integrity.mjs'); }
    catch (error) {
      if (!['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'].includes(error.code)) throw error;
      console.log('Due integrity fallback deferred: offline audit dependencies are not installed; status remains unchanged');
      return;
    }
    if (statusChanged(dealsPath)) {
      throw Error(`Due integrity fallback cannot include a dirty unselected feed; explicitly request ${dealsPath} or use a clean checkout`);
    }
    options.patterns.push(dealsPath);
    console.log('Due integrity fallback: using the existing atomic feed publication path');
  }
}

// An independent card or photo review may change after the Meta checkout.
// Only the isolated local staging repo can defer optional feed
// maintenance. The outer publisher checks the exact parent and output delta.
function metaCollectorStage(options,baseRef) {
  const env=process.env;
  if (!env.META_INSTAGRAM_COLLECTOR_STAGE_PARENT) return false;
  const worker=env.INSTAGRAM_MEDIA_WORKER==='1';
  const saved=env.INTAKE_PERSISTED==='true', verified=env.CANDIDATES_VERIFIED==='true';
  const state='docs/meta-instagram-state.json';
  const files=worker ? [state] : ['docs/meta-instagram-report.json','docs/meta-instagram-auth-health.json',
    'docs/meta-instagram-alert-state.json',state,'docs/instagram-merchant-registry.json'];
  if (saved && !worker) files.push('docs/meta-instagram-scan-state.json');
  if (verified) files.push('docs/deals-pending-meta-instagram.json','docs/instagram-graph-post-evidence.json');
  if (verified && worker) files.push('source-state/instagram-media-report.json');
  const args=['--message',options.message,'--files',...files];
  if (env.META_INSTAGRAM_COLLECTOR_STAGE_PARENT!==baseRef || env.GIT_ALLOW_PROTOCOL!=='file'
      || env.GITHUB_ACTIONS!=='true' || env.GITHUB_REPOSITORY!=='ataalla24-ux/deal-finder'
      || env.GITHUB_REF!=='refs/heads/main' || env.GITHUB_WORKFLOW!==(worker?'Instagram Media Review':'Meta Instagram Deal Discovery')
      || ![env.INTAKE_PERSISTED,env.CANDIDATES_VERIFIED].every(v=>['true','false'].includes(v)) || (verified&&!saved)
      || !/^Meta Instagram deals \d{4}-\d\d-\d\dT\d\d:\d\dZ$/.test(options.message)
      || options.remote!=='origin' || options.branch!=='main' || process.argv.length!==args.length+2
      || args.some((arg,i)=>process.argv[i+2]!==arg)
      || gitOutput(['remote','get-url','origin']).trim()!=='.' || gitOutput(['remote','get-url','--push','origin']).trim()!=='.'
      || gitOutput(['rev-parse','--abbrev-ref','HEAD']).trim()!=='HEAD'
      || gitOutput(['rev-parse','refs/heads/main']).trim()!==baseRef)
    throw Error('Invalid Meta Instagram isolated staging scope');
  return true;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const baseRef = cleanText(gitOutput(['rev-parse', 'HEAD']));
  const collector = options.remote==='origin' && options.branch==='main' && !options.replaceConflicts && !options.skipConflicts
    && collectorOutputs.find(paths=>paths.length===options.patterns.length && paths.every(p=>options.patterns.includes(p)));
  let mapReadInputs;
  let photoConsistency;
  let preparedImageConsistency;
  let redemptionConsistency;
  let flightConsistency;
  let integrityConsistency;
  let integrity;
  const dealsPath = 'docs/deals.json';
  // This narrowly allowlisted durability write must never publish a feed that
  // earlier maintenance steps have not finished. Ordinary publications retain
  // the existing opportunistic integrity audit and every feed safety guard.
  if (!metaCollectorStage(options,baseRef) && !options.liveReviewCheckpointOnly && !options.viennaDailyOnly)
    await includeOverdueIntegrityFeed(options, dealsPath);
  const includesDealsFeed = options.patterns
    .map(normalizeRepoPath)
    .includes(dealsPath);
  // Snapshot before optional maintenance can touch any output. Resolve conflicts
  // on these files normally even if a different audit won the race.
  const standalone = collector && includesDealsFeed
    ? minimizeCapturedPublicStates(captureFiles(uniqueChangedFiles(collector))) : null;
  const needsFlightSelection = includesDealsFeed && (fs.existsSync(FLIGHT_ALTERNATIVES_PATH)
    || (fs.existsSync(dealsPath) && JSON.parse(fs.readFileSync(dealsPath, 'utf8')).deals?.some(isViennaFlight)));
  const reconcileFlightsForCommit = async () => {
    if (!needsFlightSelection) return;
    const { reconcileCityFlightFeed } = await import('./cheapest-city-flights.mjs');
    const previous = JSON.parse(remoteFileContent(baseRef, dealsPath) || '{}');
    const visibleIds = new Set((previous.deals || []).map(deal => deal.id));
    const flights = reconcileCityFlightFeed({ visibleIds });
    flightConsistency = undefined;
    if (flights && (statusChanged(dealsPath) || statusChanged(FLIGHT_ALTERNATIVES_PATH))) {
      const paths = [FLIGHT_ALTERNATIVES_PATH, 'docs/deal-moderation.json',
        'docs/live-deal-edits.json', 'scripts/cheapest-city-flights.mjs', 'scraper/vienna-flight-offer.js'];
      flightConsistency = paths.map(file => ({
        path:file, baseHash:contentHash(remoteFileContent(baseRef, file)), hash:localFileHash(file),
      }));
      options.patterns.push(FLIGHT_ALTERNATIVES_PATH);
      if (statusChanged('docs/deal-review-feedback.json')) options.patterns.push('docs/deal-review-feedback.json');
    }
  };
  await reconcileFlightsForCommit();
  if (includesDealsFeed && fs.existsSync('reviews/live-deal-integrity-policy.json')) {
    const { runLiveDealIntegrity, INTEGRITY_OUTPUTS } = await import('./live-deal-integrity.mjs');
    integrity = await runLiveDealIntegrity();
    if (integrity.enabled) {
      options.patterns.push(...INTEGRITY_OUTPUTS, 'reviews/automatic-deal-maintenance-state.json');
      if (statusChanged('reviews/maintenance-source-evidence.json')) options.patterns.push('reviews/maintenance-source-evidence.json');
      console.log(`Live integrity: ${integrity.report.assessedCount} checked, ${integrity.report.expired.length} expired, ${integrity.report.quarantined.length} quarantined, ${integrity.report.reviewIds.length} safety reviews, ${integrity.report.sourceAssessment.partial} incomplete source receipts`);
    }
  }
  if (includesDealsFeed && !integrity?.enabled && !statusChanged(dealsPath)) {
    // Feed writers also sweep expiry when no collector or copy update changed
    // the feed. This path is local-only and cannot call a model or source API.
    const { maintainFeedFile } = await import('./automatic-deal-maintenance.mjs');
    await maintainFeedFile({ allowAi: false, apply: true, scheduledExpiryOnly: true });
  }
  let rotateFeed, rotationTime;
  const rotationInputs = [];
  if (integrity?.enabled && fs.existsSync('reviews/feed-rotation.json')) {
    const { updateRecommendations, rotationPath } = await import('./feed-rotation.mjs');
    rotateFeed = () => {
      rotationTime = new Date();
      return updateRecommendations({ now: rotationTime });
    };
    options.patterns.push(rotationPath);
    rotationInputs.push(rotationPath, 'scripts/feed-rotation.mjs', 'scraper/daily-featured-policy.js',
      'scripts/offer-terms.mjs', 'scripts/public-offer-window.mjs', 'scraper/firecrawl-offer-type.js',
      'scraper/editorial-priority.js', 'scraper/explicit-offer-period.js', 'scraper/offer-period-fields.js',
      'scraper/deal-discovery-policy.js', 'scraper/native-weekly-utils.js',
      'scraper/featured-selection-history.js', 'scraper/featured-rotation-policy.js',
      'docs/deal-of-the-day.json', 'docs/deal-of-the-week.json');
  }
  // A day change can be the only update. For a dirty feed, wait until any
  // new approval that failed its photo checks has been isolated.
  const rotationOnly = rotateFeed && !statusChanged(dealsPath) && rotateFeed();
  const feedChanged = includesDealsFeed && statusChanged(dealsPath);
  if (feedChanged) {
    const manifest = 'reviews/deal-redemptions.json';
    const routeInputs = [manifest, 'scripts/deal-redemptions.mjs'];
    if (statusChanged(manifest)) routeInputs.push('docs/deals-pending-power.json',
      'reviews/maintenance-source-evidence.json', 'scripts/refresh-food-redemptions.mjs', 'scripts/food-redemption-sources.mjs');
    redemptionConsistency = routeInputs.map(file => ({
      path:file, baseHash:contentHash(remoteFileContent(baseRef, file)), hash:localFileHash(file),
    }));
    if (!integrity?.enabled) {
      const { maintainFeedFile } = await import('./automatic-deal-maintenance.mjs');
      const maintenance = await maintainFeedFile({ allowAi: false, apply: true });
      if (maintenance.changed) console.log(`Source-backed maintenance: ${maintenance.report.hidden.length} expired, ${maintenance.report.corrected.length} corrected`);
    }
    if (process.env.APPROVAL_ISOLATE_NEW_INVALID_PHOTOS === '1') {
      const {isolateApprovalPhotoFailures} = await import('./isolate-new-approval-photo-failures.mjs');
      const previousFeed = JSON.parse(remoteFileContent(baseRef, dealsPath)?.toString('utf8') || '{"deals":[]}');
      const isolate = () => isolateApprovalPhotoFailures({
        previousFeed, prepareFeed: deals => stampDealsFeedBundle({deals}).deals,
        queuePath: '.community-internal/queue.json', snapshotPath: '.community-internal/approval-before.json',
        readPreviousFile: file => remoteFileContent(baseRef, file),
        previousEdits: JSON.parse(remoteFileContent(baseRef, 'docs/live-deal-edits.json')?.toString('utf8') || '{"edits":[]}'),
      });
      for (let pass = 0; ; pass++) {
        const blocked = await isolate();
        if (!blocked.length) break;
        console.log(`Held ${blocked.length} new approval candidate(s); existing live locks remain protected`);
        // Isolation rolls back the held candidate's photo edit. Recompute
        // flight selection on the final edit store, not on that discarded edit.
        await reconcileFlightsForCommit();
        if (!integrity?.enabled) break;
        if (pass >= 2) throw Error('Approval feed did not stabilize after photo isolation');
        const {runLiveDealIntegrity} = await import('./live-deal-integrity.mjs');
        await runLiveDealIntegrity();
      }
    }
    if (rotateFeed && !rotationOnly) rotateFeed();
    options.patterns.push('reviews/automatic-deal-maintenance-state.json');
    const guideSync = spawnSync(process.execPath, ['scripts/sync-deal-guides.mjs'], {
      cwd: process.cwd(), env: process.env, encoding: 'utf8',
    });
    if (guideSync.status !== 0) throw new Error(`Guide sync failed: ${cleanText(guideSync.stderr || guideSync.stdout)}`);
    options.patterns.push('reviews/deal-guide-candidates.json');
    // Stamping also sanitizes deal text; the map must read the final feed.
    // Replay uses the actual publication clock. A threshold crossed while
    // syncing the guides must not change the order on a later verification.
    const stamped = stampDealsFeedFile(path.join(process.cwd(), dealsPath), { nowIso: rotationTime?.toISOString() });
    console.log(`Stamped deals feed ${stamped.feedVersion} (${stamped.totalDeals} deals)`);
    const photoFeed=JSON.parse(fs.readFileSync(dealsPath,'utf8'));
    const photoDeals=Array.isArray(photoFeed)?photoFeed:photoFeed.deals;
    const previousPhotoFeed=JSON.parse(remoteFileContent(baseRef,dealsPath)?.toString('utf8') || '{"deals":[]}');
    const previousPhotoDeals=Array.isArray(previousPhotoFeed)?previousPhotoFeed:previousPhotoFeed.deals;
    if(photoDeals.some(deal=>deal.photoUrl || Object.hasOwn(deal,'approvedDealImage'))
      || previousPhotoDeals.some(deal=>deal.approvedDealImage?.status === 'locked')) {
      const {validateOriginalDealPhotos}=await import('./validate-original-deal-photos.mjs');
      const validation=await validateOriginalDealPhotos(photoDeals,{previousDeals:previousPhotoDeals});
      if(validation.errors)throw Error(`Original photo verification failed: ${validation.results.filter(r=>r.status==='invalid').map(r=>`${r.id}:${r.reason}`).join(', ')}`);
      const inputs=new Set(['docs/deals.json','docs/live-deal-edits.json','scripts/original-deal-photo.mjs','scripts/deal-photo-contract.mjs','scripts/validate-original-deal-photos.mjs',
        'scraper/deal-image-subject.js','scraper/deal-image-pilot.js','scraper/owned-catalog-photos.js',
        'scraper/automatic-photo-approval.js','scraper/recover-text-photo-approval.js','scraper/offer-photo-scope.js',
        'scripts/owner-photo-replacements.mjs','reviews/owner-photo-replacements.json',
        'scripts/isolate-new-approval-photo-failures.mjs','scraper/community-single-approval.js']);
      const ownerReplacements=validation.results.filter(result=>result.ownerReplacementDecisionSha256);
      if (ownerReplacements.length) {
        const manifest=JSON.parse(fs.readFileSync('reviews/owner-photo-replacements.json','utf8'));
        for (const result of ownerReplacements) {
          const decision=manifest.decisions.find(row=>row.dealId===result.id && row.decisionSha256===result.ownerReplacementDecisionSha256);
          if (!decision) throw Error('Owner photo replacement decision changed during verification');
          for (const state of [decision.before,decision.after]) {
            inputs.add(`reviews/deal-photos/${path.basename(new URL(state.photoUrl).pathname)}.json`);
          }
        }
      }
      for(const deal of photoDeals.filter(d=>d.photoUrl)) {
        const filename=path.basename(new URL(deal.photoUrl).pathname);
        inputs.add(`docs/assets/approved-deal-photos/${filename}`);
        inputs.add(`reviews/deal-photos/${filename}.json`);
        const review=JSON.parse(fs.readFileSync(`reviews/deal-photos/${filename}.json`,'utf8'));
        if (review.generation) {
          inputs.add('reviews/generated-deal-images.json');
          inputs.add('scraper/generated-deal-images.js');
          inputs.add('scripts/generated-deal-photo-contract.mjs');
        }
        if (review.renderedDisclosure && review.renderedDisclosure.sourceKind !== 'generated-owned') {
          // Pixel disclosure is valid only for the same immutable catalogue
          // asset verified with this receipt. A concurrent source edit must
          // not invalidate that verification between assembly and push.
          const catalogPath='docs/assets/deal-image-pilot/catalog.json';
          const catalog=JSON.parse(fs.readFileSync(catalogPath,'utf8'));
          const asset=catalog.assets[review.renderedDisclosure.assetKey];
          inputs.add(catalogPath);
          inputs.add(`docs/assets/deal-image-pilot/${asset.file}`);
        }
        if (review.ownedCatalog) {
          const catalogPath='docs/assets/deal-image-pilot/catalog-unlabelled.json';
          const catalog=JSON.parse(fs.readFileSync(catalogPath,'utf8'));
          const asset=catalog.assets[review.ownedCatalog.assetKey];
          inputs.add(catalogPath);
          inputs.add('docs/assets/blog/photos/sources.json');
          inputs.add(`docs/assets/blog/photos/${asset.key}.jpg`);
          inputs.add(`docs/assets/deal-image-pilot/${asset.file}`);
        }
      }
      photoConsistency=[...inputs].map(file=>({path:file,baseHash:contentHash(remoteFileContent(baseRef,file)),hash:localFileHash(file)}));
    }
    mapReadInputs = captureMapReadInputs();
    const mapSync = spawnSync(process.execPath, ['scripts/enrich-deal-map.mjs'], {
      cwd: process.cwd(), encoding: 'utf8',
      env: rotationOnly ? { ...process.env, MAP_GEOCODE_REQUESTS: '0',
        MAP_SOURCE_REQUESTS: '0', MAP_REFRESH_BUSINESS: '0' } : process.env,
    });
    if (mapSync.status !== 0) {
      throw new Error(`Map enrichment failed: ${cleanText(mapSync.stderr || mapSync.stdout)}`);
    }
    if (cleanText(mapSync.stdout)) console.log(cleanText(mapSync.stdout));
    // Map completion also updates the same live record's verified location and
    // pending status. Guard/publish that final feed atomically with its map.
    const finalFeedHash = localFileHash(dealsPath);
    mapReadInputs.set(dealsPath, finalFeedHash);
    if (photoConsistency) photoConsistency.find(input => input.path === dealsPath).hash = finalFeedHash;
    options.patterns.push(...MAP_GENERATED_FILES);
    const featuredSync = spawnSync(process.execPath, ['scripts/sync-featured-deal-references.mjs'], {
      cwd: process.cwd(),
      env: process.env,
      encoding: 'utf8',
    });
    if (featuredSync.status !== 0) {
      throw new Error(`Featured deal reference sync failed: ${cleanText(featuredSync.stderr || featuredSync.stdout)}`);
    }
    if (cleanText(featuredSync.stdout)) console.log(cleanText(featuredSync.stdout));
    options.patterns.push('docs/deal-of-the-day.json');
    options.patterns.push('docs/deal-of-the-week.json');
  }

  // The hourly writer also advances Vienna date windows on a clean feed.
  // Rendering alone must never re-stamp the app feed or rebuild its map.
  let pageInputs;
  if (feedChanged || options.refreshDealsPage) {
    pageInputs = new Map(DEALS_PAGE_INPUTS.map(file => [file, localFileHash(file)]));
    const generated = spawnSync(process.execPath, ['scripts/generate-seo-deals-page.mjs'], {
      cwd: process.cwd(),
      env: process.env,
      encoding: 'utf8',
    });
    if (generated.status !== 0) {
      throw new Error(`SEO deals page generation failed: ${cleanText(generated.stderr || generated.stdout)}`);
    }
    if (cleanText(generated.stdout)) console.log(cleanText(generated.stdout));
    for (const file of [dealsPath, 'docs/deal-map-locations.json']) {
      if (localFileHash(file) !== pageInputs.get(file)) throw Error(`Website refresh mutated ${file}`);
    }
    for (const file of DEALS_PAGE_OUTPUTS) pageInputs.set(file, localFileHash(file));
    options.patterns.push(...DEALS_PAGE_OUTPUTS);
  }
  if (integrity?.enabled) {
    const { finalizeIntegrityStatus, INTEGRITY_OUTPUTS } = await import('./live-deal-integrity.mjs');
    finalizeIntegrityStatus();
    // Even a report-only sweep must not publish a clean status over a newer
    // feed, source observation, policy, owner edit, or recovery decision.
    const integrityPaths = [...new Set([...MAP_INPUT_FILES, ...INTEGRITY_OUTPUTS, ...rotationInputs,
      'scraper/approved-cinema-offer.js', 'scripts/offer-proof-archive.mjs', 'scripts/public-page-offer-proof.mjs', 'scraper/coupon-offer-proof.js',
      'reviews/vienna-merchant-offer-state.json', 'docs/deal-map-locations.json',
      'scripts/live-offer-proof.mjs', 'scripts/offer-proof-normalization.mjs', 'scripts/flight-offer-proof.mjs',
      'scripts/provider-offer-proof.mjs', 'scripts/social-offer-proof.mjs', 'scripts/community-public-boundary.mjs',
      'docs/deals-pending-flights.json', 'docs/deals-pending-member-benefits.json', 'docs/live-deal-llm-review.json',
      'reviews/flight-offer-observations.json', 'reviews/historical-offer-facts.json',
      'reviews/2026-12-13-daily-blog.json', 'reviews/2026-12-14-daily-blog.json',
      'reviews/public-shopping-coupons-2026-11-06.json', 'reviews/deal-redemptions.json',
      'scripts/live-deal-edits-lib.mjs', 'scraper/source-backed-quality.js',
      'scraper/approval-two-stage.js', 'scraper/approval-reviewed-source-copy.js',
      'scraper/pre-publication-title.js', 'scraper/deal-card-editor.js'])];
    // Source evidence is larger than spawnSync's output buffer. Read Git blob
    // identities directly; a buffered `git show` failure is never absence.
    const baseHashes = mapInputHashes(baseRef, integrityPaths);
    integrityConsistency = integrityPaths.map(file => ({
      path:file, baseHash:baseHashes.get(file), hash:localFileHash(file),
    }));
  }
  const generatedImageCache = 'reviews/generated-deal-images.json';
  const imageBatchChanged = uniqueChangedFiles(options.patterns).some(file =>
    file === generatedImageCache || file.startsWith('docs/assets/approved-deal-photos/')
      || file.startsWith('reviews/deal-photos/') || file.startsWith('reviews/generated-deal-image-staging/'));
  if (imageBatchChanged && fs.existsSync(generatedImageCache)) {
    const {validatePreparedGeneratedImages} = await import('../scraper/generated-deal-images.js');
    const validation = await validatePreparedGeneratedImages({root:process.cwd()});
    const inputs = new Set([generatedImageCache, ...validation.inputs,
      'scraper/generated-deal-images.js', 'scripts/generated-deal-photo-contract.mjs',
      'scripts/original-deal-photo.mjs', 'scripts/deal-photo-contract.mjs', 'scraper/deal-image-subject.js']);
    preparedImageConsistency = [...inputs].map(file => ({
      path:file, baseHash:contentHash(remoteFileContent(baseRef,file)), hash:localFileHash(file),
    }));
  }
  const changedFiles = uniqueChangedFiles(options.patterns);
  if (changedFiles.length === 0) {
    console.log('No generated file changes to commit');
    return;
  }

  const states = minimizeCapturedPublicStates(captureFiles(changedFiles));
  if (options.liveReviewCheckpointOnly && states.some(state => !LIVE_REVIEW_CHECKPOINT_FILES.includes(state.path))) {
    throw new Error('Live review checkpoint cannot publish non-review files');
  }
  assertPublicationSafe(states);
  assertNoPrivateCommunityOutput(states);
  // Opportunistic feed maintenance and unrelated files retain the ordinary
  // fail-closed behavior, even when requested alongside the photo writer.
  const retryPhotoFetch = options.retryPhotoFetch && !includesDealsFeed && preparedImageConsistency
    && states.every(state => state.exists && preparedImageConsistency.some(input => input.path === state.path));
  const liveReviewInputs = options.liveReviewCheckpointOnly
    ? await captureLiveReviewCheckpointInputs(baseRef) : null;
  const viennaInputs = options.viennaDailyOnly ? captureViennaDailyInputs(states, baseRef) : null;
  const mapConsistency = captureMapConsistency(states, baseRef, mapReadInputs, pageInputs);
  const blogConsistency = captureBlogConsistency(states, baseRef);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-generated-'));
  console.log(`Preparing generated commit for ${states.length} file(s): ${states.map((state) => state.path).join(', ')}`);

  try {
    let rejectedHead;
    for (let attempt = 1; attempt <= options.retries + 1; attempt += 1) {
      try {
        await fetchRemote(options.remote, options.branch);
      } catch (error) {
        // Only the very first read, before any push. Consume one existing
        // attempt, keep the same verified bytes and rerun every remote guard.
        if ((!retryPhotoFetch && !collector) || attempt !== 1 || options.retries < 1 || !(error instanceof SilentFetchTimeout)) throw error;
        console.log('Initial git fetch timed out before publication. Retrying the read once.');
        await sleep(1000);
        continue;
      }
      const headRef = cleanText(gitOutput(['rev-parse', remoteRef(options.remote, options.branch)]));
      if (rejectedHead === headRef) throw new Error('git push refused without a branch change');
      if (liveReviewInputs) assertLiveReviewCheckpointInputs(liveReviewInputs, headRef);
      if (viennaInputs) assertViennaDailyInputs(viennaInputs, headRef);
      const currentAudit = standalone && integrity?.enabled && completedRemoteAudit(baseRef,headRef);
      const collectorOnly = currentAudit || powerGraphRefresh(collector, standalone, integrityConsistency, baseRef, headRef);
      if (currentAudit) console.log('Concurrent integrity audit already current. Publishing only the requested collector files.');
      else if (collectorOnly) console.log('Power: Instagram evidence changed. Optional integrity audit deferred. Publishing only the requested collector files.');
      // Always compare with the original checkout, including on push retries.
      const mapRemoteHashes = collectorOnly ? null : assertMapRemoteInputs(mapConsistency, headRef,
        attempt === 1 && process.env.APPROVAL_REPORT_MAP_CONFLICT === '1');
      if (!collectorOnly) assertBlogConsistency(blogConsistency, states, headRef);
      const safeStates = minimizeCapturedPublicStates(resolveSameFileRemoteChanges(collectorOnly ? standalone : states, baseRef, headRef, {
        skipConflicts: options.skipConflicts,
        replaceConflicts: options.replaceConflicts,
      }));
      assertPublicationSafe(safeStates);
      assertNoPrivateCommunityOutput(safeStates);
      if (!collectorOnly) for (const [kind, inputs] of [['Original photo', photoConsistency], ['Prepared generated image', preparedImageConsistency], ['Redemption', redemptionConsistency], ['Flight selection', flightConsistency], ['Live integrity', integrityConsistency]]) {
        if (!inputs) continue;
        const retained=new Map(safeStates.map(state=>[state.path,state]));
        const integrityHashes=kind==='Live integrity'?mapInputHashes(headRef,inputs.map(input=>input.path)):null;
        for(const input of inputs) {
          const remoteHash=integrityHashes?integrityHashes.get(input.path):contentHash(remoteFileContent(headRef,input.path));
          if(remoteHash!==input.baseHash)throw Error(`${kind} consistency failed: remote changed ${input.path}`);
          const state=retained.get(input.path);
          const actual=state?contentHash(state.exists?state.content:null):remoteHash;
          if(actual!==input.hash)throw Error(`${kind} consistency failed: partial batch omits ${input.path}`);
        }
      }
      if (!collectorOnly) {
        assertMapInputsRetained(mapConsistency, safeStates, mapRemoteHashes);
        assertBlogConsistency(blogConsistency, safeStates, headRef);
      }
      if (safeStates.length === 0) {
        console.log('All generated changes were already superseded on remote main');
        return;
      }
      const commit = commitFromCapturedFiles(safeStates, options.message, headRef, tempDir);
      if (!commit) {
        console.log('No changes versus latest remote main');
        return;
      }

      const pushed = await runRemoteGit(['push', '--porcelain', options.remote, `${commit}:refs/heads/${options.branch}`]);
      if (pushed.status === 0) {
        console.log(`Pushed generated commit ${commit.slice(0, 12)} to ${options.remote}/${options.branch}`);
        if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT,
          `published_commit=${commit}\npublished_parent=${headRef}\n`);
        return;
      }

      if (attempt > options.retries || !rejectedBranchUpdate(pushed, commit, options.branch, headRef)) {
        throw new Error(`git push failed after ${attempt} attempt(s), publication unconfirmed`);
      }
      rejectedHead = headRef;
      console.log(`Push attempt ${attempt} failed because main moved. Retrying on latest main...`);
      await sleep(Math.min(1000 * attempt, 5000));
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Generated commit failed: ${error.message}`);
    process.exit(1);
  });
}
