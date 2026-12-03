import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { prepareStage, captureStage, mergeStage, finalizeStage, sourceHashes } from './live-review-staging.mjs';
import { reviewFingerprint, reviewClockContext } from '../scraper/source-review-cache.js';
import { reviewLiveDealBatches, compactDeal } from './review-live-deals-llm.mjs';
import { AiCreditDeferred } from '../scraper/ai-credit-budget.js';
import { createEvidenceAlias, legacyReviewEvidence, canonicalReviewEvidence,
  resolveEvidenceAliases } from '../scraper/live-review-evidence.js';

const start = new Date('2026-12-03T20:00:00.000Z');
const finish = new Date(+start + 30 * 60_000);
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
const keyA = hash('offer-a'), keyB = hash('offer-b'), keyC = hash('offer-c');
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
async function write(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value, null, 2) + '\n');
}
function cached(id, at = start, decision = 'keep') {
  const result = { dealID: id, duplicateDealID: '', decision, reason: 'ok', confidence: .9,
    message: 'Offline orchestration fixture', suggestion: '', proposedPatch: {} };
  return { reviewedAt: at.toISOString(), day: at.toISOString().slice(0, 10),
    resultHash: reviewFingerprint(result), result };
}
function failed({ attempts = 1, first = start, last = first, next = new Date(+first + 3600000) } = {}) {
  return { attempts, firstFailedAt: first.toISOString(), lastFailedAt: last.toISOString(), nextRetryAt: next.toISOString() };
}
async function fixture(t, { cache = {}, retries = {}, cacheAliases } = {}) {
  const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-live-review-orchestration-'));
  t.after(() => fs.rm(repoRoot, { recursive: true, force: true }));
  await fs.mkdir(path.join(repoRoot, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(repoRoot, 'scraper'), { recursive: true });
  await fs.writeFile(path.join(repoRoot, 'scripts/review-live-deals-llm.mjs'), "import '../scraper/evidence.mjs';\n");
  await fs.writeFile(path.join(repoRoot, 'scraper/evidence.mjs'), 'export const policy = 1;\n');
  await fs.writeFile(path.join(repoRoot, 'scripts/live-review-staging.mjs'), '// Local fixture policy identity\n');
  await write(path.join(repoRoot, '.github/workflows/validate-live-deals.yml'), { name: 'fixture' });
  await write(path.join(repoRoot, 'reviews/ai-credit-policy.json'), { providerGuard: { monthlyLimitUsd: 100 } });
  await write(path.join(repoRoot, 'package.json'), { type: 'module' });
  await write(path.join(repoRoot, 'package-lock.json'), { lockfileVersion: 3 });
  await write(path.join(repoRoot, 'docs/source-review-cache.json'), { version: 1, entries: cache,
    ...(cacheAliases ? { aliases: cacheAliases } : {}) });
  await write(path.join(repoRoot, 'docs/live-deal-llm-checkpoint.json'), { version: 1, retries });
  await write(path.join(repoRoot, 'docs/deals.json'), { deals: [{ id: 'a', title: 'Source-bound offer' }] });
  execFileSync('git', ['init', '-q'], { cwd: repoRoot });
  execFileSync('git', ['add', '.'], { cwd: repoRoot });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture'], { cwd: repoRoot });
  const env = { GITHUB_REPOSITORY: 'owner/repo', GITHUB_RUN_ID: '12345', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/validate-live-deals.yml@refs/heads/main' };
  const options = { repoRoot, stageDir: path.join(repoRoot, 'output/stage'), env, now: start };
  await prepareStage(options);
  return { ...options, docs: path.join(repoRoot, 'docs'), options };
}
async function capture(f, { cache, retries, calls = 1, now = finish } = {}) {
  if (cache) await write(path.join(f.docs, 'source-review-cache.json'), { version: 1, entries: cache });
  if (retries) await write(path.join(f.docs, 'live-deal-llm-checkpoint.json'), { version: 1, retries });
  await write(path.join(f.docs, 'live-deal-llm-review.json'), { generatedAt: start.toISOString(), source: 'github-live-deal-llm-review',
    apply: false, removedCount: 0, mode: 'slack-review-only', selectedDeals: 1, reviewCache: { aiCalls: calls }, targetEvidence: [] });
  return captureStage({ ...f.options, now });
}

test('real three-stage merge preserves concurrent cache/feed and is idempotent after publication receipt', async t => {
  const first = cached('a');
  const f = await fixture(t, { cache: { [keyA]: first } });
  await capture(f, { cache: { [keyA]: first, [keyB]: cached('b', finish) } });
  const concurrentFeed = { deals: [{ id: 'a', title: 'Merchant changed these terms during model work' }] };
  await write(path.join(f.docs, 'deals.json'), concurrentFeed);
  await write(path.join(f.docs, 'source-review-cache.json'), { version: 1, entries: { [keyA]: first, [keyC]: cached('concurrent', finish) } });
  const merged = await mergeStage({ ...f.options, now: finish });
  assert.equal(merged.alreadyMerged, false);
  assert.deepEqual(Object.keys((await read(path.join(f.docs, 'source-review-cache.json'))).entries).sort(), [keyA, keyB, keyC].sort());
  assert.deepEqual(await read(path.join(f.docs, 'deals.json')), concurrentFeed, 'staging never overwrites the active feed');
  assert.equal((await read(path.join(f.stageDir, 'baseline/feed.json'))).deals[0].title, 'Source-bound offer');
  await assert.rejects(finalizeStage({ ...f.options, now: finish }), /reconciliation did not finish/);
  await write(path.join(f.docs, 'live-deal-llm-review.json'), { apply: false, removedCount: 0,
    reconciliation: { stageId: merged.stageId, checkedAt: finish.toISOString(),
      currentFeedHash: hash(await fs.readFile(path.join(f.docs, 'deals.json'))), modelRequests: 0, sourceRequests: 0 } });
  await finalizeStage({ ...f.options, now: finish });
  const before = await fs.readFile(path.join(f.docs, 'live-deal-llm-checkpoint.json'), 'utf8');
  assert.equal((await mergeStage({ ...f.options, now: finish })).alreadyMerged, true);
  await finalizeStage({ ...f.options, now: finish });
  assert.equal(await fs.readFile(path.join(f.docs, 'live-deal-llm-checkpoint.json'), 'utf8'), before);
});

test('same-baseline concurrent failures aggregate to three attempts without discarding other receipts', async t => {
  const base = failed();
  const f = await fixture(t, { retries: { [keyA]: base } });
  const newer = failed({ attempts: 2, last: new Date(+start + 600000), next: new Date(+start + 7 * 3600000) });
  await capture(f, { retries: { [keyA]: newer } });
  const concurrent = failed({ attempts: 2, last: new Date(+start + 900000), next: new Date(+start + 8 * 3600000) });
  await write(path.join(f.docs, 'live-deal-llm-checkpoint.json'), { version: 1, retries: { [keyA]: concurrent, [keyC]: base } });
  await mergeStage({ ...f.options, now: finish });
  const merged = (await read(path.join(f.docs, 'live-deal-llm-checkpoint.json'))).retries;
  assert.equal(merged[keyA].attempts, 3);
  assert.equal(merged[keyA].nextRetryAt, new Date(+start + 72 * 3600000).toISOString());
  assert.deepEqual(merged[keyC], base);
});

test('different retry windows cannot shorten the stronger concurrent 72-hour hold', async t => {
  const first = cached('a');
  const f = await fixture(t, { cache: { [keyA]: first } });
  const earlier = new Date(+start - 24 * 3600000);
  await capture(f, { cache: { [keyA]: first, [keyB]: cached('b', finish) }, retries: { [keyA]: failed({ first: earlier }) } });
  const strongest = failed({ attempts: 3, first: start, next: new Date(+start + 72 * 3600000) });
  await write(path.join(f.docs, 'source-review-cache.json'), { version: 1, entries: { [keyA]: first } });
  await write(path.join(f.docs, 'live-deal-llm-checkpoint.json'), { version: 1, retries: { [keyA]: strongest } });
  const before = await Promise.all(['source-review-cache.json', 'live-deal-llm-checkpoint.json'].map(name => fs.readFile(path.join(f.docs, name), 'utf8')));
  await assert.rejects(mergeStage({ ...f.options, now: finish }), /retry|hold/i);
  assert.deepEqual(await Promise.all(['source-review-cache.json', 'live-deal-llm-checkpoint.json'].map(name => fs.readFile(path.join(f.docs, name), 'utf8'))), before);
  const merged = (await read(path.join(f.docs, 'live-deal-llm-checkpoint.json'))).retries[keyA];
  assert.ok(Date.parse(merged.nextRetryAt) >= Date.parse(strongest.nextRetryAt));
  assert.equal(merged.attempts, 3);
});

test('wrong run identity, tampered staged data and changed transitive policy are refused before writes', async t => {
  const f = await fixture(t, { cache: { [keyA]: cached('a') } });
  await capture(f, { cache: { [keyA]: cached('a'), [keyB]: cached('b', finish) } });
  const before = await fs.readFile(path.join(f.docs, 'source-review-cache.json'), 'utf8');
  await assert.rejects(mergeStage({ ...f.options, now: finish, env: { ...f.env, GITHUB_RUN_ID: '54321' } }));
  await fs.appendFile(path.join(f.stageDir, 'result/source-review-cache.json'), '\n');
  await assert.rejects(mergeStage({ ...f.options, now: finish }), /hash mismatch/);
  assert.equal(await fs.readFile(path.join(f.docs, 'source-review-cache.json'), 'utf8'), before);
  await fs.writeFile(path.join(f.stageDir, 'result/source-review-cache.json'), before);
  await fs.writeFile(path.join(f.repoRoot, 'scraper/evidence.mjs'), 'export const policy = 2;\n');
  await assert.rejects(mergeStage({ ...f.options, now: finish }), /policy source changed/);
});

test('stage capture rejects a seventh paid generation even when all other evidence is valid', async t => {
  const f = await fixture(t);
  await assert.rejects(capture(f, { calls: 7 }), /six-generation/);
  assert.equal((await read(path.join(f.stageDir, 'manifest.json'))).stageId, undefined);
});

test('expired or future staged results cannot be merged as current completion', async t => {
  const f = await fixture(t);
  await capture(f);
  await assert.rejects(mergeStage({ ...f.options, now: new Date(+finish - 1) }), /stage age/);
  await assert.rejects(mergeStage({ ...f.options, now: new Date(+finish + 72 * 3600000) }), /stage age/);
});

test('verified legacy cache aliases survive actual staged publication in the evidence helper format', async t => {
  const f = await fixture(t);
  const input = { id: 'legacy', title: 'Source-bound legacy offer', validUntil: '2027-01-31' };
  const evidence = legacyReviewEvidence({ input, original: input, peers: [] });
  const policyKey = hash('legacy-policy');
  const legacyKey = reviewFingerprint({ policyKey, evidence,
    clock: reviewClockContext(evidence, start, { liveFeedReview: true }) });
  const record = cached(input.id);
  const alias = createEvidenceAlias({ legacyKey, legacyEvidence: evidence, policyKey,
    at: start, record, kind: 'cache' });
  await write(path.join(f.docs, 'source-review-cache.json'), { version: 1,
    entries: { [legacyKey]: record }, aliases: [alias] });
  await capture(f);
  await write(path.join(f.docs, 'source-review-cache.json'), { version: 1, entries: {} });
  await mergeStage({ ...f.options, now: finish });
  const merged = await read(path.join(f.docs, 'source-review-cache.json'));
  assert.deepEqual(merged.aliases, [alias]);
  assert.deepEqual(resolveEvidenceAliases(merged.aliases, { kind: 'cache', evidence: canonicalReviewEvidence(evidence),
    policyKey, now: finish, records: merged.entries }), [legacyKey]);
  assert.deepEqual(merged.entries[legacyKey], record, 'migration must not reset reviewedAt or alter the saved result');
});

test('distinct verified source views of one record survive actual stage merge without losing fresh results', async t => {
  const record = cached('a');
  const alias = { version: 1, evidenceVersion: 'live-review-semantic-v1', kind: 'cache',
    legacyKey: keyA, policyKey: hash('policy'), recordHash: reviewFingerprint(record), at: start.toISOString(),
    semanticEvidenceHash: hash('frozen-footer'), semanticClockHash: hash('same-clock') };
  const normalized = { ...alias, semanticEvidenceHash: hash('verified-normalized-footer') };
  const f = await fixture(t, { cache: { [keyA]: record }, cacheAliases: [alias, normalized] });
  const fresh = cached('b', finish);
  // Capture uses the staged cache including both authenticated alias views.
  await write(path.join(f.docs, 'source-review-cache.json'), { version: 1,
    entries: { [keyA]: record, [keyB]: fresh }, aliases: [alias, normalized] });
  await capture(f);
  await write(path.join(f.docs, 'source-review-cache.json'), { version: 1,
    entries: { [keyA]: record }, aliases: [alias, normalized] });
  await mergeStage({ ...f.options, now: finish });
  const merged = await read(path.join(f.docs, 'source-review-cache.json'));
  assert.deepEqual(merged.aliases, [alias, normalized]);
  assert.deepEqual(merged.entries, { [keyA]: record, [keyB]: fresh });
});

test('contradictory clocks for one exact source binding still reject the stage before writes', async t => {
  const record = cached('a');
  const alias = { version: 1, evidenceVersion: 'live-review-semantic-v1', kind: 'cache',
    legacyKey: keyA, policyKey: hash('policy'), recordHash: reviewFingerprint(record), at: start.toISOString(),
    semanticEvidenceHash: hash('one-view'), semanticClockHash: hash('clock-one') };
  const f = await fixture(t, { cache: { [keyA]: record } });
  await capture(f);
  await write(path.join(f.docs, 'source-review-cache.json'), { version: 1,
    entries: { [keyA]: record }, aliases: [alias, { ...alias, semanticClockHash: hash('clock-two') }] });
  const before = await fs.readFile(path.join(f.docs, 'source-review-cache.json'), 'utf8');
  await assert.rejects(mergeStage({ ...f.options, now: finish }), /Conflicting review evidence alias/);
  assert.equal(await fs.readFile(path.join(f.docs, 'source-review-cache.json'), 'utf8'), before);
});

const offers = count => Array.from({ length: count }, (_, n) => ({ id: `offer-${n}`,
  title: `Fixture${n}`, brand: `Merchant${n}`, url: `https://example.invalid/${n}`, validUntil: '2027-01-31' }));
const success = rows => ({ parsed: { reviews: rows.map(row => ({ dealID: row.id,
  duplicateDealID: '', decision: 'keep', reason: 'ok', confidence: .9,
  message: 'Source evidence supports this offer', suggestion: '', proposedPatch: {} })) } });

test('scheduled refresh spends remaining calls on oldest cache after new work; manual reuse spends none', async () => {
  const rows = offers(8);
  const initial = await reviewLiveDealBatches(rows, { now: start, classify: async group => success(group) });
  const old = new Date(+start - 24 * 3600000).toISOString();
  for (const entry of Object.values(initial.cache.entries)) if (['offer-5', 'offer-6'].includes(entry.result.dealID)) {
    entry.reviewedAt = old;
    entry.day = old.slice(0, 10);
  }
  const cacheBefore = JSON.stringify(initial.cache);
  const manual = await reviewLiveDealBatches(rows, { now: finish, cache: initial.cache,
    classify: async () => { assert.fail('Manual cache reuse must not generate a refresh'); } });
  assert.equal(manual.stats.cachedDeals, 8);
  assert.equal(manual.stats.aiCalls, 0);
  assert.equal(JSON.stringify(manual.cache), cacheBefore, 'reuse does not extend review timestamps');
  const calls = [];
  const scheduled = await reviewLiveDealBatches(offers(9), { now: finish, cache: manual.cache,
    maxBatches: 2, chunkSize: 2, refreshCached: true,
    classify: async group => { calls.push(group.map(row => row.id)); return success(group); } });
  assert.deepEqual(calls, [['offer-8', 'offer-5'], ['offer-6', 'offer-0']]);
  assert.equal(scheduled.stats.aiCalls, 2);
  assert.equal(scheduled.stats.aiReviewedDeals, 4);
  assert.equal(scheduled.stats.cachedDeals, 5);
  assert.equal(scheduled.stats.refreshedDeals, 3);
  assert.equal(scheduled.stats.deferredDeals, 0);
  assert.equal(scheduled.stats.deferredRefreshDeals, 5);
  assert.equal(scheduled.stats.freshnessMet, true);
  assert.equal(scheduled.reviews.length, 9);
});

test('failed proactive refresh retains valid coverage and its retry hold blocks another generation', async () => {
  const rows = offers(2);
  const initial = await reviewLiveDealBatches(rows, { now: start, classify: async group => success(group) });
  const cacheBefore = JSON.stringify(initial.cache);
  let requests = 0;
  const interrupted = await reviewLiveDealBatches(rows, { now: finish, cache: initial.cache,
    refreshCached: true, classify: async () => {
      requests++;
      throw Object.assign(new AiCreditDeferred('provider-transport-unavailable', 'provider-transport'), { transportCode: 'TimeoutError' });
    } });
  assert.equal(interrupted.stats.freshnessMet, true);
  assert.equal(interrupted.stats.status, 'degraded');
  assert.equal(interrupted.stats.cachedDeals, 2);
  assert.equal(interrupted.stats.failedDeals, 2);
  assert.equal(interrupted.reviews.length, 2);
  assert.equal(JSON.stringify(interrupted.cache), cacheBefore);
  const held = await reviewLiveDealBatches(rows, { now: new Date(+finish + 600000), cache: interrupted.cache,
    retryState: interrupted.retryState, refreshCached: true,
    classify: async () => { requests++; assert.fail('A valid older cache must not erase a later failed-refresh hold'); } });
  assert.equal(requests, 1);
  assert.deepEqual(held.retryState.retries, interrupted.retryState.retries);
  assert.equal(held.stats.cachedDeals, 2);
  assert.equal(held.stats.freshnessMet, true);
});

test('invalid refresh response leaves the prior valid coverage intact but reports degraded refresh', async () => {
  const rows = offers(2);
  const initial = await reviewLiveDealBatches(rows, { now: start, classify: async group => success(group) });
  const before = JSON.stringify(initial.cache);
  const refreshed = await reviewLiveDealBatches(rows, { now: finish, cache: initial.cache,
    refreshCached: true, classify: async group => success(group.slice(0, 1)) });
  assert.equal(refreshed.stats.freshnessMet, true);
  assert.equal(refreshed.stats.status, 'degraded');
  assert.equal(refreshed.stats.cachedDeals, 2);
  assert.equal(refreshed.stats.failedDeals, 2);
  assert.equal(refreshed.stats.aiReviewedDeals, 0);
  assert.equal(refreshed.reviews.length, 2);
  assert.equal(JSON.stringify(refreshed.cache), before);
});

test('actual reconciliation CLI excludes changed/new offers and removed rows without network or feed writes', async t => {
  const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-live-review-cli-'));
  t.after(() => fs.rm(repoRoot, { recursive: true, force: true }));
  for (const relative of Object.keys(await sourceHashes(project))) {
    await fs.mkdir(path.dirname(path.join(repoRoot, relative)), { recursive: true });
    await fs.copyFile(path.join(project, relative), path.join(repoRoot, relative));
  }
  await write(path.join(repoRoot, 'package.json'), { type: 'module' });
  await fs.symlink(path.join(project, 'node_modules'), path.join(repoRoot, 'node_modules'), 'dir');
  const preparedAt = new Date(), rows = offers(3);
  const targets = rows.map(row => ({ dealID: row.id, sourceUrl: row.url, status: 'ok',
    checkedAt: preparedAt.toISOString(), page: { title: row.title, textSnippet: 'Offer details in Vienna' }, dates: {} }));
  const seeded = await reviewLiveDealBatches(rows.map((row, i) => compactDeal(row, targets[i])), {
    now: preparedAt, originals: rows, classify: async group => success(group) });
  await write(path.join(repoRoot, 'docs/source-review-cache.json'), seeded.cache);
  await write(path.join(repoRoot, 'docs/live-deal-llm-checkpoint.json'), seeded.retryState);
  await write(path.join(repoRoot, 'docs/deals.json'), { deals: rows });
  execFileSync('git', ['init', '-q'], { cwd: repoRoot });
  execFileSync('git', ['add', '.'], { cwd: repoRoot });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture'], { cwd: repoRoot });
  const env = { GITHUB_REPOSITORY: 'owner/repo', GITHUB_RUN_ID: '12345', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/validate-live-deals.yml@refs/heads/main' };
  const options = { repoRoot, stageDir: path.join(repoRoot, 'output/stage'), env, now: preparedAt };
  await prepareStage(options);
  await write(path.join(repoRoot, 'docs/live-deal-llm-review.json'), {
    generatedAt: preparedAt.toISOString(), source: 'github-live-deal-llm-review', mode: 'slack-review-only',
    apply: false, removedCount: 0, selectedDeals: 3, reviewCache: { aiCalls: 0 }, targetEvidence: targets });
  await captureStage({ ...options, now: new Date() });
  const current = [rows[0], { ...rows[1], title: 'Materially changed merchant offer' }, offers(4)[3]];
  await write(path.join(repoRoot, 'docs/deals.json'), { deals: current });
  const before = await fs.readFile(path.join(repoRoot, 'docs/deals.json'), 'utf8');
  await mergeStage({ ...options, now: new Date() });
  const networkAttempt = path.join(repoRoot, 'network-attempt.txt');
  const guard = path.join(repoRoot, 'network-guard.mjs');
  await fs.writeFile(guard, `import fs from 'node:fs'; globalThis.fetch = async () => {
    fs.appendFileSync(${JSON.stringify(networkAttempt)}, 'unexpected network request\\n');
    throw Error('Reconciliation attempted network access'); };\n`);
  const execution = spawnSync(process.execPath, ['--import', guard, 'scripts/review-live-deals-llm.mjs'], {
    cwd: repoRoot, encoding: 'utf8', env: { ...process.env, ...env, OPENAI_API_KEY: '', GH_TOKEN: '',
      DEAL_REVIEW_RECONCILE_ONLY: '1', DEAL_REVIEW_STAGED_INPUT_DIR: 'output/stage',
      DEAL_REVIEW_APPLY: '0', LIVE_DEAL_REMOVALS_ENABLED: '0', DEAL_REVIEW_REFRESH_CACHED: '0' } });
  assert.equal(execution.status, 1, execution.stderr || execution.stdout);
  const report = await read(path.join(repoRoot, 'docs/live-deal-llm-review.json'));
  assert.equal(report.status, 'degraded');
  assert.equal(report.cachedDeals, 1);
  assert.equal(report.deferredDeals, 2);
  assert.equal(report.reviewedDeals, 1);
  assert.deepEqual(report.reviews.map(row => row.dealID), ['offer-0']);
  assert.deepEqual(report.reconciliation.excludedDealIds, ['offer-1', 'offer-3']);
  assert.equal(report.reconciliation.modelRequests, 0);
  assert.equal(report.reconciliation.sourceRequests, 0);
  assert.equal(report.reviewCache.aiCalls, 0);
  await assert.rejects(fs.access(networkAttempt), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(repoRoot, 'docs/deals.json'), 'utf8'), before);
  await finalizeStage({ ...options, now: new Date() });
});
