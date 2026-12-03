import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { reviewFingerprint } from '../scraper/source-review-cache.js';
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
async function fixture(t) {
  const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-live-review-stage-'));
  t.after(() => fs.rm(repoRoot, { recursive: true, force: true }));
  for (const file of ['scripts/review-live-deals-llm.mjs', 'scripts/live-review-staging.mjs']) await write(repoRoot, file, '// fixture policy\n');
  await write(repoRoot, '.github/workflows/validate-live-deals.yml', 'name: fixture\n');
  await write(repoRoot, 'reviews/ai-credit-policy.json', { version: 1, preserved: true });
  await write(repoRoot, 'package.json', { type: 'module' });
  await write(repoRoot, 'package-lock.json', { lockfileVersion: 3 });
  await write(repoRoot, 'docs/deals.json', { deals: [{ id: 'existing', title: 'Unchanged approved offer' }] });
  await write(repoRoot, 'docs/source-review-cache.json', { version: 1, entries: { [key('existing')]: entry('existing') } });
  await write(repoRoot, 'docs/live-deal-llm-checkpoint.json', { version: 1, retries: {} });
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
