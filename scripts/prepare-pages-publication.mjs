import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { publicationSecretFindings } from './repository-secret-guard.mjs';

export const PAGES_WORKFLOW = 'pages-publication.yml';
export const PAGES_WORKFLOW_NAME = 'pages-build-deployment';
// Completed writers cover GITHUB_TOKEN commits and [skip ci] reports, which do
// not create ordinary push workflows. Never subscribe to this workflow or its
// publication/Slack consumers: their receipts must not create another cycle.
export const PAGES_WRITERS = [
  'Apify 2 Vienna Food Discovery', 'Apify Instagram Fresh Scan', '✅ Approve Deals from Slack',
  '⛪ Churches Wien Scraper', 'Featured Deal Picks', 'Central Deal Dispatch', 'Reviewed Deal Guides',
  'Deal Map Reconciliation', 'Deal Moderation', 'Firecrawl Key 3 - Consumables', 'Firecrawl Daily Sync',
  'Firecrawl Key 2 - Food', 'Firecrawl Key 1 - Gastro', 'Firecrawl Key 4 - Gastro Discovery',
  'Firecrawl Key 5 - Instagram Gastro', 'Flights Vienna Scraper', 'Free Food Provider Discovery',
  'Freikirchen Wien', 'Generated Deal Image Audit', 'Gutscheine.at Scraper', 'Instagram AI Access Check',
  'Instagram AI Agent', 'Instagram Filter Audit Evidence', 'Instagram Filter Original Video',
  'Instagram Query Improvement', 'Instagram Tavily Search Investigation', 'Live Deal Edit',
  'Live Review Featured Selection', 'Member Benefits Scraper', 'Meta Instagram Deal Discovery',
  'Pending Deal Edit', 'Power Scraper', 'Refresh Pending Food Photos', 'Repair Queued Slack Deal',
  'Server Blog', 'Server Deal Quality', 'Smart Summary', 'Social Discovery Read-only Diagnostics',
  'TikTok Deal Scanner', 'Validate Live Deals', 'Vienna Merchant Discovery', 'Wien Deals Combined',
];
export const REQUIRED_PRIVATE_FILES = ['deal-admin.html', 'deals-pending-all.json', 'deal-candidates-index.json',
  'deal-review-feedback.json', 'sent-deal-ids.json', 'meta-instagram-state.json', 'meta-instagram-scan-state.json',
  'reviewed-social-source-pause.json'];
export const REQUIRED_PUBLIC_FILES = ['CNAME', 'index.html', 'app/index.html', 'pro-test.html', 'deals.json',
  'deal-map-locations.json', 'deal-of-the-day.json', 'deal-of-the-week.json',
  '.well-known/apple-app-site-association', '.well-known/assetlinks.json'];
const publisherInputs = new Set([`.github/workflows/${PAGES_WORKFLOW}`, 'scripts/prepare-pages-publication.mjs',
  'scripts/repository-secret-guard.mjs', 'scripts/test-pages-public-boundary.rb']);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const validSha = value => /^[a-f0-9]{40,64}$/.test(value || '');
const safeRelative = value => typeof value === 'string' && value.length > 0 && !value.startsWith('/')
  && !value.includes('\\') && !value.includes('\0') && value.split('/').every(part => part && part !== '.' && part !== '..');

// The existing Pages policy contains only these two literal lists. Reject new
// YAML features until this publication boundary is reviewed alongside them.
export function parsePagesPolicy(text) {
  const policy = { include: [], exclude: [] }; let section;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || /^\s*#/.test(raw)) continue;
    const key = raw.match(/^(include|exclude):\s*$/);
    if (key) { section = key[1]; continue; }
    const item = raw.match(/^  - ([A-Za-z0-9._/-]+)\s*$/);
    if (!section || !item || !safeRelative(item[1])) throw Error('Unsupported Pages publication policy');
    policy[section].push(item[1]);
  }
  if (!policy.include.includes('.well-known') || REQUIRED_PRIVATE_FILES.some(file => !policy.exclude.includes(file)))
    throw Error('Pages policy lost required public/private boundaries');
  if (new Set(policy.include).size !== policy.include.length || new Set(policy.exclude).size !== policy.exclude.length)
    throw Error('Duplicate Pages policy path');
  if (policy.include.some(file => file !== '.well-known')) throw Error('Unreviewed hidden Pages include');
  if (REQUIRED_PUBLIC_FILES.some(file => excluded(file, policy))) throw Error('Required app resource excluded');
  return policy;
}
const excluded = (file, policy) => policy.exclude.some(entry => file === entry || file.startsWith(entry + '/'));
export function isPublicChange(file, policy) {
  if (publisherInputs.has(file)) return true;
  return file.startsWith('docs/') && !excluded(file.slice(5), policy);
}
const git = (root, args) => spawnSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args],
  { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

export function publicationPlan({ root = process.cwd(), eventName, event = {}, sha, repository, baseline } = {}) {
  const policy = parsePagesPolicy(fs.readFileSync(path.join(root, 'docs/_config.yml'), 'utf8'));
  if (eventName === 'workflow_dispatch') return { publish: true, reason: 'manual-publication-validation', changedCount: null };
  if (eventName === 'workflow_run') {
    const run = event.workflow_run;
    if (event.action !== 'completed' || !PAGES_WRITERS.includes(run?.name) || run.head_branch !== 'main'
      || !repository || run.head_repository?.full_name !== repository)
      return { publish: false, reason: 'untrusted-or-unrelated-writer', changedCount: 0 };
    // A failed/cancelled writer may already have safely committed public data.
    // Its outcome is not evidence that the checked-in public snapshot is absent.
  } else if (eventName !== 'push' || event.ref !== 'refs/heads/main')
    return { publish: false, reason: 'not-main-push', changedCount: 0 };
  // An explicitly unavailable deployment baseline must build conservatively:
  // push.before alone could hide public data from an earlier failed deployment.
  const before = baseline === undefined ? (eventName === 'push' ? event.before : null) : baseline?.sha;
  if (!validSha(before) || /^0+$/.test(before) || !validSha(sha))
    return { publish: true, reason: 'unknown-push-range', changedCount: null };
  // A shallow checkout normally contains the previous single push. If a batch
  // spans older history, publish conservatively rather than miss a public edit.
  const result = git(root, ['diff', '--name-only', '--no-renames', '-z', before, sha, '--']);
  if (result.status !== 0) return { publish: true, reason: 'push-range-unavailable', changedCount: null };
  const files = result.stdout.split('\0').filter(Boolean);
  if (files.some(file => !safeRelative(file))) throw Error('Unsafe changed file path');
  const publicChanges = files.filter(file => isPublicChange(file, policy));
  return { publish: publicChanges.length > 0, reason: publicChanges.length ? 'public-source-changed' : 'internal-state-only',
    changedCount: files.length, publicChanges };
}

export async function successfulPagesBaseline({ repository, readAPI } = {}) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository || '')) throw Error('Invalid Pages repository');
  const prefix = `/repos/${repository}`;
  const rows = await readAPI(`${prefix}/deployments?environment=github-pages&per_page=20`);
  if (!Array.isArray(rows) || rows.length > 20) throw Error('Invalid Pages deployment list');
  const candidates = rows.filter(row => row.environment === 'github-pages' && row.ref === 'main'
    && validSha(row.sha) && Number.isSafeInteger(row.id) && row.id > 0);
  // Bounded metadata only: at most one list and three status reads. Historical
  // success under a newer inactive/failed state is not a current deployment.
  for (const row of candidates.slice(0, 3)) {
    const statuses = await readAPI(`${prefix}/deployments/${row.id}/statuses?per_page=5`);
    if (!Array.isArray(statuses) || statuses.length > 5) throw Error('Invalid Pages deployment status');
    const current = statuses[0];
    if (current?.state === 'success' && current.environment === 'github-pages'
      && current.environment_url === 'https://freefinder.at/') return { sha: row.sha, deploymentId: row.id };
  }
  return null;
}

export function currentMainGuard({ root = process.cwd(), sourceSha, currentSha } = {}) {
  if (!validSha(sourceSha) || !validSha(currentSha)) return { current: false, reason: 'unknown-main-snapshot' };
  const policy = parsePagesPolicy(fs.readFileSync(path.join(root, 'docs/_config.yml'), 'utf8'));
  const result = git(root, ['diff', '--name-only', '--no-renames', '-z', sourceSha, currentSha, '--']);
  if (result.status !== 0) return { current: false, reason: 'main-comparison-unavailable' };
  const files = result.stdout.split('\0').filter(Boolean);
  const current = files.every(file => safeRelative(file) && !isPublicChange(file, policy));
  return { current, reason: current ? 'current-public-snapshot' : 'newer-public-snapshot-awaits-publication', sourceSha, currentSha };
}

async function githubRead(endpoint) {
  const response = await fetch(`https://api.github.com${endpoint}`, { redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${process.env.GH_TOKEN || ''}` } });
  if (response.status !== 200 || response.headers.has('retry-after')) throw Error(`Pages metadata unavailable (${response.status})`);
  let length = 0; const chunks = [];
  for await (const chunk of response.body) { length += chunk.length; if (length > 1024 * 1024) throw Error('Pages metadata limit'); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function ensureCommit(root, sha) {
  if (!validSha(sha)) return false;
  if (git(root, ['cat-file', '-e', `${sha}^{commit}`]).status === 0) return true;
  return git(root, ['fetch', '--depth=1', '--no-tags', 'origin', sha]).status === 0;
}

export function pagesConfiguration(config) {
  // Reading metadata must never enable Pages or change the custom domain/HTTPS.
  if (!config || config.cname !== 'freefinder.at' || config.https_enforced !== true)
    throw Error('Existing Pages domain or HTTPS setting changed');
  if (config.build_type === 'legacy' && config.source?.branch === 'main' && config.source?.path === '/docs')
    return { deploy: false, reason: 'legacy-pages-awaiting-owner-config-switch' };
  if (config.build_type !== 'workflow') throw Error('Unsupported Pages configuration');
  return { deploy: true, reason: 'existing-site-actions-configured' };
}

function filesIn(directory, relative = '') {
  const files = [];
  for (const entry of fs.readdirSync(path.join(directory, relative), { withFileTypes: true })) {
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    if (!safeRelative(name) || entry.isSymbolicLink()) throw Error('Unsafe Pages file or symlink');
    if (entry.isDirectory()) files.push(...filesIn(directory, name));
    else if (entry.isFile()) files.push(name);
    else throw Error('Unsupported Pages filesystem entry');
  }
  return files.sort();
}
function ordinaryStaticFile(file, policy) {
  if (excluded(file, policy)) return false;
  const parts = file.split('/');
  if (parts.some((part, index) => part.startsWith('_') || part.startsWith('.') && !(index === 0 && part === '.well-known'))) return false;
  return !/\.(?:md|markdown|scss|sass)$/i.test(file);
}

export function publicSourceManifest(root = process.cwd()) {
  const docs = path.join(root, 'docs');
  if (fs.existsSync(path.join(docs, '.nojekyll'))) throw Error('Jekyll public exclusions must not be bypassed');
  const policy = parsePagesPolicy(fs.readFileSync(path.join(docs, '_config.yml'), 'utf8'));
  if (fs.readFileSync(path.join(docs, 'CNAME'), 'utf8').trim() !== 'freefinder.at') throw Error('Custom domain source changed');
  const files = filesIn(docs).filter(file => ordinaryStaticFile(file, policy)).map(file => {
    const bytes = fs.readFileSync(path.join(docs, file));
    if (bytes.subarray(0, 4).toString() === '---\n') throw Error(`Static public file has front matter: ${file}`);
    return { path: file, bytes: bytes.length, sha256: sha256(bytes) };
  });
  if (REQUIRED_PUBLIC_FILES.some(file => !files.some(row => row.path === file))) throw Error('Required app source file missing');
  return { policy, files, manifestHash: sha256(JSON.stringify(files)) };
}

export function verifyPagesBuild({ root = process.cwd(), site } = {}) {
  const source = publicSourceManifest(root), destination = path.resolve(root, site || '_site');
  if (destination === path.resolve(root, 'docs')) throw Error('Build verification requires a separate destination');
  const built = filesIn(destination);
  for (const file of built) {
    const hidden = file.split('/').some((part, index) => part.startsWith('.') && !(index === 0 && part === '.well-known'));
    const excludedOutput = excluded(file, source.policy) || source.policy.exclude.some(entry =>
      /\.(?:md|markdown)$/i.test(entry) && file === entry.replace(/\.(?:md|markdown)$/i, '.html'));
    if (hidden || excludedOutput || file === '_config.yml') throw Error(`Internal file present in Pages artifact: ${file}`);
    const findings = publicationSecretFindings(file, /\.(?:json|txt|md|html|js|css|xml|yml|yaml|toml|pem|key)$/i.test(file)
      || file.startsWith('.well-known/') ? fs.readFileSync(path.join(destination, file)) : '');
    if (findings.length) throw Error(`Private data in Pages artifact: ${file} (${findings.join(', ')})`);
  }
  for (const row of source.files) {
    if (!built.includes(row.path)) throw Error(`Public file missing from Pages artifact: ${row.path}`);
    if (sha256(fs.readFileSync(path.join(destination, row.path))) !== row.sha256)
      throw Error(`Public file changed by Pages build: ${row.path}`);
  }
  return { version: 1, sourceCommit: git(root, ['rev-parse', 'HEAD']).stdout.trim(),
    staticFilesVerified: source.files.length, staticBytesVerified: source.files.reduce((sum, row) => sum + row.bytes, 0),
    builtFiles: built.length, manifestHash: source.manifestHash, exclusions: source.policy.exclude,
    associationFilesPreserved: true, publicFiles: source.files };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), value = flag => args[args.indexOf(flag) + 1];
  let result;
  if (args.includes('--plan')) {
    result = publicationPlan({ eventName: process.env.GITHUB_EVENT_NAME, sha: process.env.GITHUB_SHA,
      repository: process.env.GITHUB_REPOSITORY, event: JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')),
      baseline: args.includes('--baseline') ? JSON.parse(fs.readFileSync(value('--baseline'), 'utf8')) : null });
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `publish=${result.publish}\n`);
  } else if (args.includes('--deployed-baseline')) {
    result = await successfulPagesBaseline({ repository: process.env.GITHUB_REPOSITORY, readAPI: githubRead });
    if (result && !ensureCommit(process.cwd(), result.sha)) result = null;
  } else if (args.includes('--current-main-guard')) {
    const remote = git(process.cwd(), ['ls-remote', 'origin', 'refs/heads/main']);
    const currentSha = remote.status === 0 ? remote.stdout.trim().match(/^([a-f0-9]{40,64})\s+refs\/heads\/main$/)?.[1] : null;
    result = currentSha && ensureCommit(process.cwd(), currentSha)
      ? currentMainGuard({ sourceSha: process.env.GITHUB_SHA, currentSha }) : { current: false, reason: 'main-comparison-unavailable' };
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `current=${result.current}\n`);
  } else if (args.includes('--site-config')) {
    result = pagesConfiguration(JSON.parse(fs.readFileSync(value('--site-config'), 'utf8')));
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `deploy=${result.deploy}\n`);
  } else if (args.includes('--verify')) result = verifyPagesBuild({ site: value('--verify') });
  else if (args.includes('--manifest')) result = publicSourceManifest();
  else throw Error('Expected --plan, --site-config, --verify or --manifest');
  if (args.includes('--proof')) {
    const file = value('--proof'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(result, null, 2) + '\n');
  }
  console.log(JSON.stringify(result?.files || result?.publicFiles ? { ...result, files: undefined, publicFiles: undefined } : result, null, 2));
  // The environment job must not create a successful deployment receipt when
  // no Pages deployment occurred. Keep the prior real success authoritative.
  if (args.includes('--current-main-guard') && !result.current) process.exitCode = 1;
}
