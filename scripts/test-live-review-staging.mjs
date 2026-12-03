import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { reviewFingerprint, reviewClockContext } from '../scraper/source-review-cache.js';
import { canonicalReviewEvidence, reviewClockEvidence } from '../scraper/live-review-evidence.js';
import { AiCreditDeferred } from '../scraper/ai-credit-budget.js';
import { reviewLiveDealBatches } from './review-live-deals-llm.mjs';
import { prepareStage, captureStage, mergeStage, finalizeStage } from './live-review-staging.mjs';

const now = new Date('2026-12-03T21:00:00Z');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const key = value => digest(value);
const env = { GITHUB_REPOSITORY: 'test/reviews', GITHUB_RUN_ID: '12345', GITHUB_RUN_ATTEMPT: '1',
  GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: 'test/reviews/.github/workflows/validate-live-deals.yml@refs/heads/main' };
async function write(root, file, value) {
  await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await fs.writeFile(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value) + '\n');
}
const read = async (root, file) => JSON.parse(await fs.readFile(path.join(root, file), 'utf8'));
function entry(id, reviewedAt = now.toISOString()) {
  const result = { dealID: id, decision: 'keep', reason: 'ok', confidence: 0.9 };
  return { reviewedAt, day: '2026-12-03', result, resultHash: reviewFingerprint(result) };
}
async function fixture(t, { retries = {}, feed = [{ id: 'existing', title: 'Unchanged approved offer' }] } = {}) {
  const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-live-review-stage-'));
  t.after(() => fs.rm(repoRoot, { recursive: true, force: true }));
  for (const file of ['scripts/review-live-deals-llm.mjs', 'scripts/live-review-staging.mjs']) await write(repoRoot, file, '// fixture policy\n');
  await write(repoRoot, '.github/workflows/validate-live-deals.yml', 'name: fixture\n');
  await write(repoRoot, 'reviews/ai-credit-policy.json', { version: 1, preserved: true });
  await write(repoRoot, 'package.json', { type: 'module' });
  await write(repoRoot, 'package-lock.json', { lockfileVersion: 3 });
  await write(repoRoot, 'docs/deals.json', { deals: feed });
  await write(repoRoot, 'docs/source-review-cache.json', { version: 1, entries: { [key('existing')]: entry('existing') } });
  await write(repoRoot, 'docs/live-deal-llm-checkpoint.json', { version: 1, retries });
  execFileSync('git', ['init', '--initial-branch=main'], { cwd: repoRoot, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: repoRoot });
  execFileSync('git', ['-c', 'user.name=Offline test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'fixture'], { cwd: repoRoot, stdio: 'ignore' });
  const f = { repoRoot, env, now, stageDir: path.join(repoRoot, 'output/live-review-stage') };
  await prepareStage(f);
  const cache = await read(repoRoot, 'docs/source-review-cache.json');
  cache.entries[key('new')] = entry('new', new Date(+now + 1000).toISOString());
  await write(repoRoot, 'docs/source-review-cache.json', cache);
  await write(repoRoot, 'docs/live-deal-llm-review.json', { generatedAt: new Date(+now + 1000).toISOString(),
    source: 'github-live-deal-llm-review', mode: 'slack-review-only', apply: false, removedCount: 0,
    selectedDeals: 1, reviewCache: { aiCalls: 1 }, targetEvidence: [] });
  const manifest = await captureStage({ ...f, now: new Date(+now + 5000) });
  return { ...f, now: new Date(+now + 10000), manifest };
}

test('completed stage merges into a newer feed without changing it and publishes a replay receipt', async t => {
  const f = await fixture(t);
  await write(f.repoRoot, 'docs/deals.json', { deals: [{ id: 'existing', title: 'Owner changed current title' }] });
  const feed = await fs.readFile(path.join(f.repoRoot, 'docs/deals.json'));
  const plan = await mergeStage(f);
  const report = { source: 'github-live-deal-llm-review', apply: false, removedCount: 0,
    reconciliation: { stageId: f.manifest.stageId, currentFeedHash: digest(feed),
      checkedAt: f.now.toISOString(), modelRequests: 0, sourceRequests: 0 } };
  await write(f.repoRoot, 'docs/live-deal-llm-review.json', report);
  const sealed = await finalizeStage(f);
  assert.equal(sealed.stageId, f.manifest.stageId);
  assert.equal(plan.alreadyMerged, false);
  assert.equal((await mergeStage(f)).alreadyMerged, true);
  assert.equal((await read(f.repoRoot, 'docs/live-deal-llm-checkpoint.json')).mergedStages.length, 1);
  assert.deepEqual(await fs.readFile(path.join(f.repoRoot, 'docs/deals.json')), feed);
  assert.equal(Object.keys((await read(f.repoRoot, 'docs/source-review-cache.json')).entries).length, 2);
});

test('finalization refuses missing, changed-feed, paid or stale reconciliation proof', async t => {
  const f = await fixture(t); await mergeStage(f);
  await assert.rejects(finalizeStage(f), /reconciliation did not finish/);
  const original = { apply: false, removedCount: 0, reconciliation: { stageId: f.manifest.stageId,
    currentFeedHash: digest(await fs.readFile(path.join(f.repoRoot, 'docs/deals.json'))),
    checkedAt: f.now.toISOString(), modelRequests: 0, sourceRequests: 0 } };
  for (const change of [{ currentFeedHash: key('changed') }, { modelRequests: 1 }, { sourceRequests: 1 }, { checkedAt: now.toISOString() }]) {
    await write(f.repoRoot, 'docs/live-deal-llm-review.json', { ...original, reconciliation: { ...original.reconciliation, ...change } });
    await assert.rejects(finalizeStage(f));
  }
  assert.equal((await read(f.repoRoot, 'docs/live-deal-llm-checkpoint.json')).mergedStages, undefined);
});

test('artifact tampering, foreign run, non-main workflow and changed policy fail before merge', async t => {
  const f = await fixture(t);
  await assert.rejects(mergeStage({ ...f, env: { ...env, GITHUB_RUN_ID: '99999' } }));
  await assert.rejects(mergeStage({ ...f, env: { ...env, GITHUB_REF: 'refs/heads/foreign' } }));
  await write(f.repoRoot, 'reviews/ai-credit-policy.json', { changed: true });
  await assert.rejects(mergeStage(f), /policy source changed/);
  await write(f.repoRoot, 'reviews/ai-credit-policy.json', { version: 1, preserved: true });
  const staged = path.join(f.stageDir, 'result/live-deal-llm-review.json');
  await fs.appendFile(staged, ' ');
  await assert.rejects(mergeStage(f), /data hash mismatch/);
  assert.equal((await read(f.repoRoot, 'docs/live-deal-llm-checkpoint.json')).mergedStages, undefined);
});

test('an interrupted sixth generation preserves its durable hold and cannot publish complete status', async t => {
  const f = await fixture(t);
  const retryKey = key('interrupted-generation');
  const retry = { attempts: 1, firstFailedAt: f.now.toISOString(), lastFailedAt: f.now.toISOString(),
    nextRetryAt: new Date(+f.now + 3600000).toISOString() };
  const inFlight = { ordinal: 6, startedAt: f.now.toISOString(), keys: [retryKey] };
  await write(f.repoRoot, 'docs/live-deal-llm-checkpoint.json', { version: 1, retries: { [retryKey]: retry }, inFlight });
  const report = { generatedAt: f.now.toISOString(), source: 'github-live-deal-llm-review',
    mode: 'slack-review-only', apply: false, removedCount: 0, selectedDeals: 1,
    status: 'degraded', inProgress: true, inFlight, reviewCache: { aiCalls: 5 }, targetEvidence: [] };
  await write(f.repoRoot, 'docs/live-deal-llm-review.json', report);
  const manifest = await captureStage(f);
  assert.equal(manifest.producer.accountedGenerationCalls, 5);
  assert.equal(manifest.producer.maximumGenerationCalls, 6);
  assert.deepEqual(manifest.producer.inFlight, inFlight);
  await mergeStage(f);
  // The cache-only writer finishes the attempt bookkeeping, retaining the hold.
  await write(f.repoRoot, 'docs/live-deal-llm-checkpoint.json', { version: 1, retries: { [retryKey]: retry } });
  const reconciled = { apply: false, removedCount: 0, status: 'complete',
    reconciliation: { stageId: manifest.stageId,
      currentFeedHash: digest(await fs.readFile(path.join(f.repoRoot, 'docs/deals.json'))),
      checkedAt: f.now.toISOString(), modelRequests: 0, sourceRequests: 0 } };
  await write(f.repoRoot, 'docs/live-deal-llm-review.json', reconciled);
  await assert.rejects(finalizeStage(f), /interrupted producer/);
  await write(f.repoRoot, 'docs/live-deal-llm-review.json', { ...reconciled, status: 'degraded' });
  await finalizeStage(f);
  assert.deepEqual((await read(f.repoRoot, 'docs/live-deal-llm-checkpoint.json')).retries[retryKey], retry);
});

test('snapshot rejects stale reports, unvalidated results and generation cap violations', async t => {
  const f = await fixture(t);
  const report = await read(f.repoRoot, 'docs/live-deal-llm-review.json');
  for (const change of [{ generatedAt: new Date(+now - 1000).toISOString() }, { apply: true },
    { reviewCache: { aiCalls: 7 } }, { removedCount: 1 }]) {
    await write(f.repoRoot, 'docs/live-deal-llm-review.json', { ...report, ...change });
    await assert.rejects(captureStage(f));
  }
  await write(f.repoRoot, 'docs/live-deal-llm-review.json', report);
  const cache = await read(f.repoRoot, 'docs/source-review-cache.json');
  cache.entries[key('new')].resultHash = key('invented result');
  await write(f.repoRoot, 'docs/source-review-cache.json', cache);
  await assert.rejects(captureStage(f), /Invalid source-bound cache record/);
});

async function retryMigrationFixture(t, { interrupted = false, admission = false, extraOld = false,
  historicalProof = false, expiredTarget = false } = {}) {
  const row = { id: 'legacy-a', brand: 'Cafe', title: 'Kaffee um2EUR', description: 'Belegte Konditionen',
    url: 'https://example.invalid/a', validUntil: '2027-01-31', targetEvidence: { status: 'ok', page: { title: 'Kaffee um2EUR' } } };
  const prior = JSON.parse(await fs.readFile(new URL('./fixtures/live-review-prior-policy.json', import.meta.url), 'utf8'));
  const firstAt = new Date(+now - 61 * 60000);
  let classified = 0;
  const fail = async () => { classified++; throw new AiCreditDeferred('background-incomplete-max-output-tokens', 'provider-response'); };
  const first = await reviewLiveDealBatches([row], { now: firstAt, clock: () => 0, model: 'gpt-6.2-sol', classify: fail });
  const oldRecord = Object.values(first.retryState.retries)[0];
  if (historicalProof) oldRecord.superseded = [{ key: key('already removed older source'), recordHash: key('older source record') }];
  // Place the first real classifier failure under the verified prior policy's
  // historical key to exercise the exact live prompt-migration boundary.
  const evidence = canonicalReviewEvidence({ input: { ...row, duplicateCandidateIDs: [] }, original: row, peers: [] });
  const oldKey = reviewFingerprint({ policyKey: prior.policyKey, evidence,
    clock: reviewClockContext(reviewClockEvidence(evidence), firstAt, { liveFeedReview: true }) });
  const extraKey = key('second incorporated source');
  const expiredAt = new Date(+now - 73 * 3600000);
  const oldRetries = { [oldKey]: oldRecord, ...(extraOld ? { [extraKey]: structuredClone(oldRecord) } : {}),
    ...(expiredTarget ? { [Object.keys(first.retryState.retries)[0]]: { attempts: 3,
      firstFailedAt: expiredAt.toISOString(), lastFailedAt: expiredAt.toISOString(),
      nextRetryAt: new Date(+expiredAt + 72 * 3600000).toISOString() } } : {}) };
  const f = await fixture(t, { retries: oldRetries, feed: [row] });
  let pending;
  const producer = await reviewLiveDealBatches([row], { now: f.now, clock: () => 0, model: 'gpt-6.2-sol',
    cache: await read(f.repoRoot, 'docs/source-review-cache.json'), retryState: { version: 1, retries: oldRetries },
    checkpoint: async snapshot => { if (snapshot.retryState.inFlight) pending = structuredClone(snapshot); },
    classify: admission ? async () => { throw new AiCreditDeferred('shared-spend-limit'); } : fail });
  const snapshot = interrupted ? pending : producer;
  await write(f.repoRoot, 'docs/live-deal-llm-checkpoint.json', snapshot.retryState);
  await write(f.repoRoot, 'docs/live-deal-llm-review.json', { generatedAt: f.now.toISOString(),
    source: 'github-live-deal-llm-review', mode: 'slack-review-only', apply: false, removedCount: 0,
    selectedDeals: 1, reviewCache: snapshot.stats, targetEvidence: [], status: 'degraded',
    inProgress: interrupted, ...(interrupted ? { inFlight: snapshot.retryState.inFlight } : {}) });
  const manifest = await captureStage({ ...f, now: new Date(+f.now + 1000) });
  // Simulate the short writer's latest checkout, containing the original hold.
  await write(f.repoRoot, 'docs/live-deal-llm-checkpoint.json', { version: 1, retries: oldRetries });
  await write(f.repoRoot, 'docs/source-review-cache.json', await read(f.repoRoot, 'output/live-review-stage/baseline/cache.json'));
  return { ...f, now: new Date(+f.now + 2000), producedAt: f.now, manifest, row,
    producer, pending, oldKey, oldRecord, oldRetries, extraKey, classified };
}

test('two actual classifier failures remain two after historical-policy prepare/capture/merge/reconcile', async t => {
  const f = await retryMigrationFixture(t);
  assert.equal(f.classified, 2);
  const [targetKey, replacement] = Object.entries(f.producer.retryState.retries)[0];
  assert.deepEqual(replacement.superseded, [{ key: f.oldKey, recordHash: reviewFingerprint(f.oldRecord) }]);
  assert.equal(replacement.attempts, 2);
  await mergeStage(f);
  const merged = await read(f.repoRoot, 'docs/live-deal-llm-checkpoint.json');
  assert.deepEqual(Object.keys(merged.retries), [targetKey]);
  const result = await reviewLiveDealBatches([f.row], { now: f.now, clock: () => 0, model: 'gpt-6.2-sol',
    retryState: merged, maxBatches: 0, classify: () => assert.fail('cache-only reconciliation cannot classify') });
  assert.equal(result.stats.retryDeferredDeals, 1);
  assert.equal(result.stats.nextRetryAt, new Date(+f.producedAt + 6 * 3600000).toISOString());
  assert.equal(result.retryState.retries[targetKey].attempts, 2);
  const before = await fs.readFile(path.join(f.repoRoot, 'docs/live-deal-llm-checkpoint.json'));
  await mergeStage(f);
  assert.deepEqual(await fs.readFile(path.join(f.repoRoot, 'docs/live-deal-llm-checkpoint.json')), before,
    'replaying the same replacement before receipt sealing must not count it twice');
});

test('interrupted pre-POST replacement proof survives staging with the conservative source-bound hold', async t => {
  const f = await retryMigrationFixture(t, { interrupted: true });
  const targetKey = f.pending.retryState.inFlight.keys[0];
  assert.deepEqual(f.pending.retryState.retries[targetKey].superseded,
    [{ key: f.oldKey, recordHash: reviewFingerprint(f.oldRecord) }]);
  assert.equal(f.manifest.producer.inProgress, true);
  await mergeStage(f);
  const merged = await read(f.repoRoot, 'docs/live-deal-llm-checkpoint.json');
  assert.deepEqual(Object.keys(merged.retries), [targetKey]);
  assert.equal(merged.retries[targetKey].attempts, 2);
  assert.equal(merged.retries[targetKey].nextRetryAt, new Date(+f.producedAt + 6 * 3600000).toISOString());
});

test('a target already expired before producer start cannot inflate the migrated active source count', async t => {
  const f = await retryMigrationFixture(t, { expiredTarget: true });
  const [targetKey, replacement] = Object.entries(f.producer.retryState.retries)[0];
  assert.equal(f.oldRetries[targetKey].attempts, 3);
  assert.equal(replacement.attempts, 2);
  await mergeStage(f);
  const merged = await read(f.repoRoot, 'docs/live-deal-llm-checkpoint.json');
  assert.deepEqual(Object.keys(merged.retries), [targetKey]);
  assert.equal(merged.retries[targetKey].attempts, 2);
  assert.equal(merged.retries[targetKey].nextRetryAt, new Date(+f.producedAt + 6 * 3600000).toISOString());
});

test('admission rejection rolls back the full replacement proof and retains its exact old row', async t => {
  const f = await retryMigrationFixture(t, { admission: true, historicalProof: true });
  assert.equal(f.classified, 1, 'only the prior classifier failure was dispatched');
  assert.deepEqual(f.producer.retryState.retries, f.oldRetries);
  assert(Object.values(f.pending.retryState.retries).some(row => row.superseded?.length === 1));
  await mergeStage(f);
  assert.deepEqual((await read(f.repoRoot, 'docs/live-deal-llm-checkpoint.json')).retries, f.oldRetries);
});

test('concurrent source or target retry changes refuse migration before any output writes', async t => {
  for (const changeTarget of [false, true]) {
    const f = await retryMigrationFixture(t);
    const [targetKey, replacement] = Object.entries(f.producer.retryState.retries)[0];
    const latest = { version: 1, retries: structuredClone(f.oldRetries) };
    latest.retries[changeTarget ? targetKey : f.oldKey] = { ...(changeTarget ? replacement : f.oldRecord),
      attempts: 3, lastFailedAt: f.now.toISOString(),
      nextRetryAt: new Date(Date.parse(f.oldRecord.firstFailedAt) + 72 * 3600000).toISOString() };
    await write(f.repoRoot, 'docs/live-deal-llm-checkpoint.json', latest);
    const files = ['source-review-cache.json', 'live-deal-llm-checkpoint.json', 'live-deal-llm-review.json'];
    const before = await Promise.all(files.map(file => fs.readFile(path.join(f.repoRoot, 'docs', file))));
    await assert.rejects(mergeStage(f), /Concurrent (superseded|replacement) retry changed/);
    const after = await Promise.all(files.map(file => fs.readFile(path.join(f.repoRoot, 'docs', file))));
    assert.deepEqual(after, before);
  }
});

test('replacement proof cannot lose aggregate attempts or use a mismatched baseline hash', async t => {
  for (const invalidHash of [false, true]) {
    const f = await retryMigrationFixture(t, { extraOld: !invalidHash });
    const staged = structuredClone(f.producer.retryState);
    const replacement = Object.values(staged.retries).find(row => row.superseded);
    if (invalidHash) replacement.superseded[0].recordHash = key('wrong baseline');
    else {
      replacement.superseded.push({ key: f.extraKey, recordHash: reviewFingerprint(f.oldRecord) });
      delete staged.retries[f.extraKey];
    }
    await write(f.repoRoot, 'docs/live-deal-llm-checkpoint.json', staged);
    await captureStage(f);
    await write(f.repoRoot, 'docs/live-deal-llm-checkpoint.json', { version: 1, retries: f.oldRetries });
    await assert.rejects(mergeStage(f), invalidHash ? /baseline hash mismatch/ : /loses incorporated attempt counts/);
    assert.deepEqual((await read(f.repoRoot, 'docs/live-deal-llm-checkpoint.json')).retries, f.oldRetries);
  }
});

test('unchanged historical replacement proof cannot remove an independently reintroduced old row', async t => {
  const oldKey = key('historical source'), targetKey = key('historical target');
  const old = { attempts: 1, firstFailedAt: now.toISOString(), lastFailedAt: now.toISOString(),
    nextRetryAt: new Date(+now + 3600000).toISOString() };
  const target = { ...old, attempts: 2, nextRetryAt: new Date(+now + 6 * 3600000).toISOString(),
    superseded: [{ key: oldKey, recordHash: reviewFingerprint(old) }] };
  const f = await fixture(t, { retries: { [targetKey]: target } });
  await write(f.repoRoot, 'docs/live-deal-llm-checkpoint.json', { version: 1, retries: { [targetKey]: target, [oldKey]: old } });
  await mergeStage(f);
  assert.deepEqual((await read(f.repoRoot, 'docs/live-deal-llm-checkpoint.json')).retries[oldKey], old);
});

test('retry replacement proofs reject extra fields, self-reference and duplicate source keys', async t => {
  const f = await retryMigrationFixture(t);
  const [targetKey, original] = Object.entries(f.producer.retryState.retries)[0];
  for (const proof of [[], [{ ...original.superseded[0], unexpected: true }],
    [{ key: targetKey, recordHash: key('self') }], [original.superseded[0], original.superseded[0]]]) {
    await write(f.repoRoot, 'docs/live-deal-llm-checkpoint.json', { version: 1,
      retries: { [targetKey]: { ...original, superseded: proof } } });
    await assert.rejects(captureStage(f), /replacement proof/);
  }
});
