import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const publisher = fileURLToPath(new URL('./commit-generated.mjs', import.meta.url));
const outputs = ['docs/source-review-cache.json', 'docs/live-deal-llm-checkpoint.json', 'docs/live-deal-llm-review.json'];
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  // The isolated file:// fixture has only main, even in a branch CI run.
  GIT_GENERATED_BRANCH: 'main',
  GIT_AUTHOR_NAME: 'Offline checkpoint test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Offline checkpoint test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull };
const execute = (command, args, cwd) => spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: 30000 });
function run(command, args, cwd) {
  const result = execute(command, args, cwd);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
}
function write(root, file, value) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value) + '\n');
}
function fixture(t, dirty = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-live-checkpoint-publisher-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const seed = path.join(root, 'seed'), local = path.join(root, 'local'), remote = path.join(root, 'remote.git');
  fs.mkdirSync(seed);
  write(seed, 'docs/deals.json', { deals: [{ id: 'existing', title: 'Existing public offer' }] });
  write(seed, 'reviews/live-deal-integrity-policy.json', { version: 1, enabled: true, expectedCheckIntervalMinutes: 60 });
  write(seed, 'scripts/review-live-deals-llm.mjs', "import '../scraper/live-review-evidence.js';\nimport '../scraper/ai-credit-budget.js';\nimport './live-deal-llm-patch-utils.mjs';\n");
  write(seed, 'scraper/live-review-evidence.js', "import './source-review-cache.js';\nimport './nested-review-policy.js';\n");
  for (const file of ['scripts/live-review-staging.mjs', 'scripts/live-deal-llm-patch-utils.mjs',
    'scraper/ai-credit-budget.js', 'scraper/source-review-cache.js', 'scraper/nested-review-policy.js']) write(seed, file, '// source version one\n');
  write(seed, '.github/workflows/validate-live-deals.yml', 'name: fixture\n');
  write(seed, 'reviews/ai-credit-policy.json', { version: 1, monthlyLimitUsd: 100 });
  write(seed, 'package.json', { type: 'module' });
  write(seed, 'package-lock.json', { lockfileVersion: 3 });
  for (const file of outputs) write(seed, file, {});
  run('git', ['init', '--initial-branch=main'], seed);
  run('git', ['add', '.'], seed); run('git', ['commit', '-m', 'baseline'], seed);
  run('git', ['init', '--bare', remote], root);
  run('git', ['remote', 'add', 'origin', remote], seed);
  run('git', ['push', '-u', 'origin', 'main'], seed);
  run('git', ['clone', '--branch', 'main', remote, local], root);
  const feed = fs.readFileSync(path.join(local, 'docs/deals.json'), 'utf8');
  if (dirty) write(local, 'docs/deals.json', { deals: [{ id: 'unfinished-maintenance', title: 'Not ready to publish' }] });
  write(local, outputs[0], { version: 1, entries: {} });
  write(local, outputs[1], { version: 1, retries: {}, completed: false });
  write(local, outputs[2], { source: 'github-live-deal-llm-review', status: 'degraded', freshnessMet: false, reviewedDeals: 0 });
  return { root, seed, local, remote, feed };
}
const args = (files = outputs, extra = []) => [publisher, '--live-review-checkpoint-only',
  '--message', 'offline checkpoint', ...extra, '--files', ...files];
const remoteText = (f, file) => run('git', ['--git-dir', f.remote, 'show', `main:${file}`], f.root);

for (const dirty of [false, true]) test(`actual publisher checkpoints with ${dirty ? 'dirty' : 'clean'} overdue feed without publishing or auditing it`, t => {
  const f = fixture(t, dirty);
  const localFeed = fs.readFileSync(path.join(f.local, 'docs/deals.json'), 'utf8');
  const result = execute(process.execPath, args(), f.local);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.doesNotMatch(result.stdout, /Due integrity fallback:|Live integrity:|Map:/);
  assert.equal(remoteText(f, 'docs/deals.json'), f.feed);
  assert.equal(fs.readFileSync(path.join(f.local, 'docs/deals.json'), 'utf8'), localFeed);
  for (const file of outputs) assert.equal(remoteText(f, file), fs.readFileSync(path.join(f.local, file), 'utf8'));
  assert.deepEqual(run('git', ['--git-dir', f.remote, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'main'], f.root)
    .trim().split('\n').sort(), [...outputs].sort());
});

test('checkpoint flag refuses feed selection, wildcards, omissions and conflict override flags before publishing', t => {
  const f = fixture(t, true);
  const before = run('git', ['--git-dir', f.remote, 'rev-parse', 'main'], f.root);
  for (const request of [args([...outputs, 'docs/deals.json']), args([outputs[0], outputs[1], 'docs/*.json']),
    args(outputs.slice(0, 2)), args(outputs, ['--skip-conflicts']), args(outputs, ['--replace-conflicts'])]) {
    const result = execute(process.execPath, request, f.local);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /requires only the three exact review outputs/);
  }
  assert.equal(run('git', ['--git-dir', f.remote, 'rev-parse', 'main'], f.root), before);
});

for (const file of ['docs/deals.json', 'scripts/review-live-deals-llm.mjs', 'scraper/live-review-evidence.js',
  'scraper/nested-review-policy.js', 'scripts/live-review-staging.mjs', '.github/workflows/validate-live-deals.yml',
  'package.json', 'package-lock.json']) test(`checkpoint refuses concurrent ${file} source changes`, t => {
  const f = fixture(t, true);
  write(f.seed, file, file.endsWith('.json') ? { changed: true } : '// concurrent source version two\n');
  run('git', ['add', file], f.seed); run('git', ['commit', '-m', 'concurrent source'], f.seed);
  run('git', ['push', 'origin', 'main'], f.seed);
  const before = run('git', ['--git-dir', f.remote, 'rev-parse', 'main'], f.root);
  const result = execute(process.execPath, args(), f.local);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Live review checkpoint source changed on remote/);
  assert.equal(run('git', ['--git-dir', f.remote, 'rev-parse', 'main'], f.root), before);
});

test('checkpoint rejects an uncommitted local semantic policy without writing remote state', t => {
  const f = fixture(t);
  write(f.local, 'scraper/nested-review-policy.js', '// uncommitted policy change\n');
  const before = run('git', ['--git-dir', f.remote, 'rev-parse', 'main'], f.root);
  const result = execute(process.execPath, args(), f.local);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Live review checkpoint source changed locally/);
  assert.equal(run('git', ['--git-dir', f.remote, 'rev-parse', 'main'], f.root), before);
});

test('checkpoint rebases over unrelated concurrent source changes while preserving them', t => {
  const f = fixture(t);
  write(f.seed, 'unrelated-worker.js', '// unrelated concurrent source\n');
  run('git', ['add', 'unrelated-worker.js'], f.seed); run('git', ['commit', '-m', 'unrelated source'], f.seed);
  run('git', ['push', 'origin', 'main'], f.seed);
  const result = execute(process.execPath, args(), f.local);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(remoteText(f, 'unrelated-worker.js'), '// unrelated concurrent source\n');
  assert.equal(remoteText(f, 'docs/deals.json'), f.feed);
});

test('ordinary publisher still rejects dirty unselected overdue feed', t => {
  const f = fixture(t, true);
  const result = execute(process.execPath, [publisher, '--message', 'ordinary metadata', '--files', ...outputs], f.local);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Due integrity fallback cannot include a dirty unselected feed/);
  assert.equal(remoteText(f, 'docs/deals.json'), f.feed);
});
