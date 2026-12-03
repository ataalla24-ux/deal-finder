import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reviewFingerprint, saveSourceReviewCache } from '../scraper/source-review-cache.js';
import { sanitizeEvidenceAliases } from '../scraper/live-review-evidence.js';

const OUTPUTS = ['source-review-cache.json', 'live-deal-llm-checkpoint.json', 'live-deal-llm-review.json'];
const BASELINES = { 'cache.json': 'docs/source-review-cache.json',
  'checkpoint.json': 'docs/live-deal-llm-checkpoint.json', 'feed.json': 'docs/deals.json' };
const SHA = /^[a-f0-9]{64}$/;
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const RETRY_WINDOW_MS = 72 * 3600000;
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const same = (a, b) => reviewFingerprint(a ?? null) === reviewFingerprint(b ?? null);
const plainObject = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));

function context({ repoRoot = process.cwd(), stageDir, env = process.env, now = new Date() } = {}) {
  assert(Number.isFinite(+now), 'Invalid stage clock');
  repoRoot = path.resolve(repoRoot);
  stageDir = path.resolve(stageDir || path.join(repoRoot, 'output/live-review-stage'));
  assert(stageDir.startsWith(repoRoot + path.sep), 'Stage must remain inside the workspace');
  assert(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(env.GITHUB_REPOSITORY || ''), 'Missing stage repository');
  assert(/^[1-9]\d{0,19}$/.test(env.GITHUB_RUN_ID || ''), 'Missing stage run ID');
  assert(/^[1-9]\d{0,3}$/.test(env.GITHUB_RUN_ATTEMPT || ''), 'Missing stage run attempt');
  assert.equal(env.GITHUB_REF, 'refs/heads/main', 'Only the main workflow may publish live reviews');
  const workflowRef = env.GITHUB_REPOSITORY + '/.github/workflows/validate-live-deals.yml@refs/heads/main';
  assert.equal(env.GITHUB_WORKFLOW_REF, workflowRef, 'Unexpected live review workflow');
  return { repoRoot, stageDir, env, now, repository: env.GITHUB_REPOSITORY,
    runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, workflowRef };
}

async function bytes(file) {
  const info = await fs.lstat(file);
  assert(info.isFile() && !info.isSymbolicLink() && info.size <= MAX_FILE_BYTES, 'Invalid stage file');
  return fs.readFile(file);
}
async function json(file) { return JSON.parse(await bytes(file)); }
async function write(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = file + '.tmp-' + process.pid;
  await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n');
  await fs.rename(temporary, file);
}
async function copy(from, to) {
  const value = await bytes(from);
  await fs.mkdir(path.dirname(to), { recursive: true });
  await fs.writeFile(to, value);
  return sha(value);
}

// Every local code import contributes to the producer policy identity. Generated
// feed/cache files are separately bound by the manifest rather than frozen here.
export async function sourceHashes(repoRoot) {
  const pending = ['scripts/review-live-deals-llm.mjs', 'scripts/live-review-staging.mjs',
    '.github/workflows/validate-live-deals.yml', 'reviews/ai-credit-policy.json',
    'package.json', 'package-lock.json'];
  const hashes = {};
  while (pending.length) {
    const relative = pending.pop();
    if (Object.hasOwn(hashes, relative)) continue;
    assert(Object.keys(hashes).length < 256, 'Unexpected source import closure');
    const absolute = path.resolve(repoRoot, relative);
    assert(absolute.startsWith(repoRoot + path.sep), 'Source import escaped the repository');
    const body = await bytes(absolute);
    hashes[relative] = sha(body);
    if (!/\.[cm]?js$/.test(relative)) continue;
    const source = body.toString('utf8');
    const imports = [...source.matchAll(/\b(?:import|export)\s+(?:[^;'\"]*?\s+from\s*)?['\"](\.{1,2}\/[^'\"]+)['\"]/g),
      ...source.matchAll(/\bimport\s*\(\s*['\"](\.{1,2}\/[^'\"]+)['\"]/g)];
    for (const match of imports) {
      const dependency = path.relative(repoRoot, path.resolve(path.dirname(absolute), match[1]));
      assert(!dependency.startsWith('..' + path.sep) && /\.(?:[cm]?js|json)$/.test(dependency), 'Unsupported source import');
      pending.push(dependency.split(path.sep).join('/'));
    }
  }
  return Object.fromEntries(Object.entries(hashes).sort(([a], [b]) => a.localeCompare(b)));
}

function validateCache(value) {
  assert.equal(value?.version, 1, 'Invalid review cache version');
  assert(plainObject(value.entries) && Object.keys(value.entries).length <= 256, 'Invalid review cache entries');
  for (const [key, row] of Object.entries(value.entries)) {
    assert(SHA.test(key) && plainObject(row) && Number.isFinite(Date.parse(row.reviewedAt))
      && typeof row.day === 'string' && SHA.test(row.resultHash || '')
      && row.resultHash === reviewFingerprint(row.result), 'Invalid source-bound cache record');
  }
  validateAliases(value.aliases, 'cache');
  return value;
}

function validateRetries(value, now) {
  assert.equal(value?.version, 1, 'Invalid review checkpoint version');
  assert(plainObject(value.retries) && Object.keys(value.retries).length <= 256, 'Invalid review retry entries');
  for (const [key, row] of Object.entries(value.retries)) {
    const first = Date.parse(row?.firstFailedAt), last = Date.parse(row?.lastFailedAt || row?.firstFailedAt);
    const next = Date.parse(row?.nextRetryAt);
    assert(SHA.test(key) && Number.isInteger(row?.attempts) && row.attempts >= 1 && row.attempts <= 3
      && [first, last, next].every(Number.isFinite) && first <= +now && last >= first && last <= +now
      && next >= first && next <= first + RETRY_WINDOW_MS, 'Invalid source-bound retry record');
    if (row.superseded !== undefined) {
      assert(Array.isArray(row.superseded) && row.superseded.length >= 1 && row.superseded.length <= 256
        && new Set(row.superseded.map(item => item?.key)).size === row.superseded.length
        && row.superseded.every(item => plainObject(item) && Object.keys(item).length === 2
          && SHA.test(item.key || '') && item.key !== key && SHA.test(item.recordHash || '')),
      'Invalid source-bound retry replacement proof');
    }
  }
  validateAliases(value.aliases, 'retry');
  if (value.inFlight !== undefined && value.inFlight !== null) {
    const pending = value.inFlight;
    assert(plainObject(pending) && Number.isInteger(pending.ordinal) && pending.ordinal >= 1 && pending.ordinal <= 6
      && Number.isFinite(Date.parse(pending.startedAt)) && Date.parse(pending.startedAt) <= +now
      && Array.isArray(pending.keys) && pending.keys.length >= 1 && pending.keys.length <= 24
      && new Set(pending.keys).size === pending.keys.length
      && pending.keys.every(key => SHA.test(key) && Object.hasOwn(value.retries, key)),
    'Invalid durable in-flight generation intent');
    assert(value.completed !== true, 'An unfinished generation cannot be complete');
  }
  return value;
}

function validateAliases(aliases, kind) {
  assert(aliases === undefined || Array.isArray(aliases) && aliases.length <= 256
    && same(aliases, sanitizeEvidenceAliases(aliases, kind)), 'Invalid review aliases');
}
function unionAliases(current = [], staged = []) {
  const byIdentity = new Map();
  for (const row of [...current, ...staged]) {
    const identity = reviewFingerprint({ legacyKey: row.legacyKey, recordHash: row.recordHash,
      policyKey: row.policyKey, at: row.at, version: row.version,
      evidenceVersion: row.evidenceVersion, kind: row.kind,
      // One exact historical record may have both a frozen presentation and a
      // separately verified normalized view. Preserve each source binding;
      // contradictory clocks for the same binding still fail closed below.
      semanticEvidenceHash: row.semanticEvidenceHash });
    const previous = byIdentity.get(identity);
    assert(!previous || same(previous, row), 'Conflicting review evidence alias');
    byIdentity.set(identity, row);
  }
  // Current aliases have priority if the pre-existing storage bound is full.
  return [...byIdentity.values()].slice(0, 256);
}

function validateReport(report, manifest, checkpoint) {
  assert(report?.source === 'github-live-deal-llm-review' && report.apply === false
    && report.removedCount === 0 && report.mode === 'slack-review-only', 'Stage must be review-only');
  assert(Number.isInteger(report.selectedDeals) && report.selectedDeals >= 0 && report.selectedDeals <= 160,
    'Invalid stage coverage');
  assert(Number.isInteger(report.reviewCache?.aiCalls) && report.reviewCache.aiCalls >= 0
    && report.reviewCache.aiCalls <= 6, 'Stage exceeds the six-generation workflow cap');
  assert(Array.isArray(report.targetEvidence) && report.targetEvidence.length <= 160, 'Missing source evidence');
  const generated = Date.parse(report.generatedAt);
  assert(Number.isFinite(generated) && generated >= Date.parse(manifest.preparedAt)
    && generated <= Date.parse(manifest.capturedAt), 'Stale or future stage report');
  if (checkpoint?.inFlight) {
    assert(report.inProgress === true && report.status !== 'complete'
      && same(report.inFlight, checkpoint.inFlight), 'Unfinished generation must remain visible in the report');
    assert(checkpoint.inFlight.ordinal >= report.reviewCache.aiCalls,
      'In-flight generation count contradicts the completed attempt count');
  }
}

export async function prepareStage(options) {
  const c = context(options);
  await fs.mkdir(c.stageDir, { recursive: true });
  await fs.access(path.join(c.stageDir, 'manifest.json')).then(() => { throw Error('Stage already prepared'); }, () => {});
  const manifest = { version: 1, repository: c.repository, runId: c.runId, runAttempt: c.runAttempt,
    workflowRef: c.workflowRef, sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: c.repoRoot, encoding: 'utf8' }).trim(),
    preparedAt: c.now.toISOString(), sourceHashes: await sourceHashes(c.repoRoot), baseline: {}, result: {} };
  assert(/^[a-f0-9]{40,64}$/.test(manifest.sourceCommit), 'Invalid source commit');
  for (const [name, relative] of Object.entries(BASELINES)) {
    manifest.baseline[name] = await copy(path.join(c.repoRoot, relative), path.join(c.stageDir, 'baseline', name));
  }
  validateCache(await json(path.join(c.stageDir, 'baseline/cache.json')));
  validateRetries(await json(path.join(c.stageDir, 'baseline/checkpoint.json')), c.now);
  await write(path.join(c.stageDir, 'manifest.json'), manifest);
  return manifest;
}

export async function captureStage(options) {
  const c = context(options);
  const manifest = await json(path.join(c.stageDir, 'manifest.json'));
  assert.equal(manifest.runId, c.runId); assert.equal(manifest.runAttempt, c.runAttempt);
  assert.equal(manifest.repository, c.repository); assert.equal(manifest.workflowRef, c.workflowRef);
  assert(same(manifest.sourceHashes, await sourceHashes(c.repoRoot)), 'Review source changed during computation');
  manifest.capturedAt = c.now.toISOString();
  for (const name of OUTPUTS) {
    manifest.result[name] = await copy(path.join(c.repoRoot, 'docs', name), path.join(c.stageDir, 'result', name));
  }
  validateCache(await json(path.join(c.stageDir, 'result/source-review-cache.json')));
  const checkpoint = validateRetries(await json(path.join(c.stageDir, 'result/live-deal-llm-checkpoint.json')), c.now);
  const report = await json(path.join(c.stageDir, 'result/live-deal-llm-review.json'));
  validateReport(report, manifest, checkpoint);
  manifest.producer = { inProgress: report.inProgress === true, inFlight: checkpoint.inFlight || null,
    accountedGenerationCalls: report.reviewCache.aiCalls,
    maximumGenerationCalls: checkpoint.inFlight?.ordinal || report.reviewCache.aiCalls };
  manifest.stageId = reviewFingerprint({ ...manifest, stageId: undefined });
  await write(path.join(c.stageDir, 'manifest.json'), manifest);
  return manifest;
}

async function verify(c) {
  const manifest = await json(path.join(c.stageDir, 'manifest.json'));
  assert.equal(manifest.version, 1); assert.equal(manifest.repository, c.repository);
  assert.equal(manifest.runId, c.runId); assert.equal(manifest.runAttempt, c.runAttempt);
  assert.equal(manifest.workflowRef, c.workflowRef);
  assert.equal(manifest.stageId, reviewFingerprint({ ...manifest, stageId: undefined }), 'Stage manifest mismatch');
  assert(same(manifest.sourceHashes, await sourceHashes(c.repoRoot)), 'Staged review policy source changed');
  assert(Date.parse(manifest.preparedAt) <= Date.parse(manifest.capturedAt)
    && Date.parse(manifest.capturedAt) <= +c.now && +c.now - Date.parse(manifest.capturedAt) < RETRY_WINDOW_MS,
  'Invalid stage age');
  assert(same(Object.keys(manifest.baseline).sort(), Object.keys(BASELINES).sort())
    && same(Object.keys(manifest.result).sort(), [...OUTPUTS].sort()), 'Unexpected staged file selection');
  for (const [kind, records] of [['baseline', manifest.baseline], ['result', manifest.result]]) {
    for (const [name, expected] of Object.entries(records)) {
      assert(SHA.test(expected) && sha(await bytes(path.join(c.stageDir, kind, name))) === expected, 'Stage data hash mismatch');
    }
  }
  const checkpoint = validateRetries(await json(path.join(c.stageDir, 'result/live-deal-llm-checkpoint.json')), c.now);
  validateReport(await json(path.join(c.stageDir, 'result/live-deal-llm-review.json')), manifest, checkpoint);
  return manifest;
}

function receipts(checkpoint) {
  const rows = checkpoint.mergedStages || [];
  assert(Array.isArray(rows) && rows.length <= 32 && rows.every(row => plainObject(row)
    && SHA.test(row.stageId || '') && /^[1-9]\d{0,19}$/.test(row.runId || '')
    && Number.isFinite(Date.parse(row.mergedAt))), 'Invalid stage publication receipts');
  return rows;
}

export async function mergeStage(options) {
  const c = context(options), manifest = await verify(c);
  const producerStartedAt = Date.parse((await json(path.join(c.stageDir, 'result/live-deal-llm-review.json'))).generatedAt);
  const baselineCache = validateCache(await json(path.join(c.stageDir, 'baseline/cache.json')));
  const stagedCache = validateCache(await json(path.join(c.stageDir, 'result/source-review-cache.json')));
  const currentCache = validateCache(await json(path.join(c.repoRoot, 'docs/source-review-cache.json')));
  const baselineRetry = validateRetries(await json(path.join(c.stageDir, 'baseline/checkpoint.json')), c.now);
  const stagedRetry = validateRetries(await json(path.join(c.stageDir, 'result/live-deal-llm-checkpoint.json')), c.now);
  const currentRetry = validateRetries(await json(path.join(c.repoRoot, 'docs/live-deal-llm-checkpoint.json')), c.now);
  const priorReceipts = receipts(currentRetry);
  const alreadyMerged = priorReceipts.some(row => row.stageId === manifest.stageId);
  const cacheConflicts = [];
  if (!alreadyMerged) {
    const replacements = new Map();
    // Validate all replacement proofs before modifying any file. Absence alone
    // never authorizes removal, and a concurrent changed hold fails closed.
    for (const [targetKey, row] of Object.entries(stagedRetry.retries)) {
      const baselineTarget = baselineRetry.retries[targetKey], currentTarget = currentRetry.retries[targetKey];
      if (same(row, baselineTarget)) continue; // Historical proof is not new removal authority.
      // Match the producer's retry window at its verified start, not the later
      // writer clock. A target already expired before computation was not used.
      let incorporatedAttempts = baselineTarget && producerStartedAt - Date.parse(baselineTarget.firstFailedAt) < RETRY_WINDOW_MS
        ? baselineTarget.attempts : 0;
      let migratedSources = 0;
      for (const proof of row.superseded || []) {
        assert(!Object.hasOwn(stagedRetry.retries, proof.key), 'Retry replacement retains its superseded source');
        const old = baselineRetry.retries[proof.key], current = currentRetry.retries[proof.key];
        if (!old) {
          assert(!current && baselineTarget?.superseded?.some(item => same(item, proof)),
            'Retry replacement lacks its exact baseline source');
          continue; // An already-published proof retained by an unchanged row.
        }
        assert(reviewFingerprint(old) === proof.recordHash, 'Retry replacement baseline hash mismatch');
        assert(!current || same(current, old), 'Concurrent superseded retry changed; preserving the existing hold');
        assert(!currentTarget || same(currentTarget, baselineTarget) || same(currentTarget, row),
          'Concurrent replacement retry changed; preserving the existing hold');
        assert(row.attempts >= old.attempts && Date.parse(row.firstFailedAt) <= Date.parse(old.firstFailedAt)
          && Date.parse(row.lastFailedAt || row.firstFailedAt) >= Date.parse(old.lastFailedAt || old.firstFailedAt)
          && Date.parse(row.nextRetryAt) >= Date.parse(old.nextRetryAt), 'Retry replacement weakens its source hold');
        assert(!replacements.has(proof.key) || replacements.get(proof.key) === targetKey,
          'Conflicting retry replacement targets');
        replacements.set(proof.key, targetKey);
        incorporatedAttempts += old.attempts;
        migratedSources++;
      }
      if (migratedSources) assert(row.attempts >= Math.min(3, incorporatedAttempts + 1),
        'Retry replacement loses incorporated attempt counts');
    }
    for (const [key, row] of Object.entries(stagedCache.entries)) {
      const old = baselineCache.entries[key], current = currentCache.entries[key];
      if (same(row, old)) continue;
      if (!current || same(current, old) || same(current, row)) currentCache.entries[key] = row;
      else if (Date.parse(current.reviewedAt) >= Date.parse(row.reviewedAt)) cacheConflicts.push(key);
      else throw Error('Conflicting newer staged review; refusing to overwrite concurrent evidence');
    }
    for (const [key, row] of Object.entries(stagedRetry.retries)) {
      const old = baselineRetry.retries[key], current = currentRetry.retries[key];
      if (same(row, old) || same(row, current)) continue;
      if (!current || same(current, old)) { currentRetry.retries[key] = row; continue; }
      const first = Math.min(Date.parse(current.firstFailedAt), Date.parse(row.firstFailedAt));
      assert(Math.max(Date.parse(current.nextRetryAt), Date.parse(row.nextRetryAt)) <= first + RETRY_WINDOW_MS,
        'Incompatible concurrent retry windows; preserving the existing hold');
      const sharedBase = old && old.firstFailedAt === current.firstFailedAt && old.firstFailedAt === row.firstFailedAt;
      const attempts = Math.min(3, current.attempts + row.attempts - (sharedBase ? old.attempts : 0));
      currentRetry.retries[key] = { attempts, firstFailedAt: new Date(first).toISOString(),
        lastFailedAt: new Date(Math.max(Date.parse(current.lastFailedAt || current.firstFailedAt), Date.parse(row.lastFailedAt || row.firstFailedAt))).toISOString(),
        nextRetryAt: new Date(Math.min(first + RETRY_WINDOW_MS, Math.max(Date.parse(current.nextRetryAt), Date.parse(row.nextRetryAt),
          attempts >= 3 ? first + RETRY_WINDOW_MS : 0))).toISOString() };
    }
    for (const [sourceKey, targetKey] of replacements) {
      assert(same(currentRetry.retries[targetKey], stagedRetry.retries[targetKey]),
        'Retry replacement target was not retained exactly');
      delete currentRetry.retries[sourceKey];
    }
    // Missing staged rows are never authority to remove concurrent cache or
    // retry entries. The current-feed reconciliation may clear successful holds.
    currentCache.aliases = unionAliases(currentCache.aliases, stagedCache.aliases);
    currentRetry.aliases = unionAliases(currentRetry.aliases, stagedRetry.aliases);
    currentRetry.retries = Object.fromEntries(Object.entries(currentRetry.retries)
      .filter(([, row]) => +c.now - Date.parse(row.firstFailedAt) < RETRY_WINDOW_MS)
      .sort((a, b) => Date.parse(b[1].lastFailedAt || b[1].firstFailedAt) - Date.parse(a[1].lastFailedAt || a[1].firstFailedAt)).slice(0, 256));
    saveSourceReviewCache(path.join(c.repoRoot, 'docs/source-review-cache.json'), currentCache, c.now);
    await write(path.join(c.repoRoot, 'docs/live-deal-llm-checkpoint.json'), currentRetry);
  }
  const mergePlan = { stageId: manifest.stageId, runId: c.runId, sourceCommit: manifest.sourceCommit,
    mergedAt: c.now.toISOString(), alreadyMerged, cacheConflicts, priorReceipts };
  await write(path.join(c.stageDir, 'merge-plan.json'), mergePlan);
  return mergePlan;
}

export async function finalizeStage(options) {
  const c = context(options), manifest = await verify(c);
  const plan = await json(path.join(c.stageDir, 'merge-plan.json'));
  assert.equal(plan.stageId, manifest.stageId); assert.equal(plan.runId, c.runId);
  const report = await json(path.join(c.repoRoot, 'docs/live-deal-llm-review.json'));
  assert.equal(report.reconciliation?.stageId, manifest.stageId, 'Current-feed reconciliation did not finish');
  assert.equal(report.reconciliation?.currentFeedHash, sha(await bytes(path.join(c.repoRoot, 'docs/deals.json'))),
    'Reconciled feed changed before publication');
  assert.equal(report.reconciliation?.modelRequests, 0, 'Reconciliation must not call a model');
  assert.equal(report.reconciliation?.sourceRequests, 0, 'Reconciliation must not fetch source pages');
  assert(report.apply === false && report.removedCount === 0, 'Reconciliation cannot apply changes');
  if (manifest.producer?.inProgress || manifest.producer?.inFlight) assert(report.status !== 'complete',
    'An interrupted producer cannot be reported as operationally complete');
  const checkedAt = Date.parse(report.reconciliation?.checkedAt);
  assert(Number.isFinite(checkedAt) && checkedAt >= Date.parse(plan.mergedAt) && checkedAt <= +c.now,
    'Stale current-feed reconciliation');
  const checkpointPath = path.join(c.repoRoot, 'docs/live-deal-llm-checkpoint.json');
  const checkpoint = validateRetries(await json(checkpointPath), c.now);
  const rows = [...receipts({ mergedStages: plan.priorReceipts }), ...receipts(checkpoint)]
    .filter(row => row.stageId !== manifest.stageId);
  checkpoint.mergedStages = [...new Map(rows.map(row => [row.stageId, row])).values(),
    { stageId: manifest.stageId, runId: c.runId, sourceCommit: manifest.sourceCommit, mergedAt: plan.mergedAt }].slice(-32);
  await write(checkpointPath, checkpoint);
  return { stageId: manifest.stageId, publishedReceiptCount: checkpoint.mergedStages.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const action = { prepare: prepareStage, capture: captureStage, merge: mergeStage, finalize: finalizeStage }[process.argv[2]];
  assert(action, 'Expected prepare, capture, merge or finalize');
  action({ stageDir: process.env.DEAL_REVIEW_STAGED_INPUT_DIR }).then(result => {
    console.log(JSON.stringify({ action: process.argv[2], stageId: result.stageId || null,
      sourceCommit: result.sourceCommit || null, alreadyMerged: result.alreadyMerged || false }));
  }).catch(error => { console.error('Live review stage refused:', error.message); process.exitCode = 1; });
}
