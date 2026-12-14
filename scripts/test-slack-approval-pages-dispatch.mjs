import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const workflow = fs.readFileSync(new URL('../.github/workflows/approve-deals.yml', import.meta.url), 'utf8');
const job = workflow.split('  confirm-public-feed:\n')[1];
const dispatch = job.split('      - name: Start public deployment before checking the approved feed\n')[1]?.split('\n      - name: ')[0];
const verify = job.split('      - name: Confirm newly approved offers at the public API\n')[1];
const dispatchRun = dispatch?.match(/        run: (.+)/)?.[1];
const verifyRun = verify?.match(/        run: (.+)/)?.[1];
const retryJob = workflow.match(/^  catch-up-conflict:\n((?:    [^\n]*\n|\n)*)/m)?.[1];

test('only a committed changed feed starts deployment, outside the shared writer lock', () => {
  assert.ok(job && dispatchRun && verifyRun);
  assert.doesNotMatch(job, /group: deal-state-writer/);
  assert.match(job, /permissions:\s+contents: read\s+actions: write/);
  assert.match(workflow, /feed_changed: \$\{\{ steps\.approval\.outputs\.feed_changed \}\}/);
  const expression = job.match(/    if: (.+)/)?.[1].replace(/^\$\{\{\s*|\s*\}\}$/g, '')
    .replaceAll('needs.approve-deals.', 'needs["approve-deals"].');
  const evaluate = Function('needs', 'cancelled', `return (${expression});`);
  const ready = (commit, changed, {result = 'success', privateFailure = '', cancelled = false, parent = 'b'.repeat(40)} = {}) =>
    Boolean(evaluate({'approve-deals': {result, outputs: {published_commit: commit, published_parent: parent,
      feed_changed: changed, private_save_failed: privateFailure}}}, () => cancelled));
  for (const [commit, changed, expected] of [['', 'true', false], ['a'.repeat(40), 'false', false],
    ['a'.repeat(40), '', false], ['a'.repeat(40), 'true', true]]) {
    assert.equal(ready(commit, changed), expected);
    assert.equal(ready(commit, changed, {result: 'failure', privateFailure: 'true'}), expected);
    assert.equal(ready(commit, changed, {result: 'failure'}), false);
    assert.equal(ready(commit, changed, {parent: ''}), false);
    assert.equal(ready(commit, changed, {cancelled: true}), false);
  }
  assert.match(workflow, /private_save_failed: \$\{\{ steps\.push\.outcome == 'success' && steps\.save-private\.outcome == 'failure' \}\}/);
  assert.match(workflow, /id: save-private\s+env:[^]+?run: node scripts\/community-private-state\.mjs save-queue/);
  assert.match(workflow, /node scripts\/community-private-state\.mjs hydrate-approval\s+cp -p \.community-internal\/queue\.json/);
  assert.match(dispatch, /continue-on-error: true/);
  assert.match(dispatchRun, /^timeout --kill-after=5s 20s gh workflow run pages-publication\.yml /);
  assert.match(verify, /APPROVAL_PUBLISHED_COMMIT: \$\{\{ needs\.approve-deals\.outputs\.published_commit \}\}/);
  assert.match(verify, /APPROVAL_PUBLISHED_PARENT: \$\{\{ needs\.approve-deals\.outputs\.published_parent \}\}/);
  assert.equal(verifyRun, 'node scripts/verify-slack-approval-public.mjs');
});

test('actual workflow shell dispatches once before exact public readback and does not retry an ambiguous POST', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-pages-order-'));
  t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
  const trace = path.join(cwd, 'trace.jsonl');
  const recorder = `require('node:fs').appendFileSync(process.env.OFFLINE_TRACE,JSON.stringify(process.argv.slice(1))+'\\n')`;
  const quoted = `'${recorder.replaceAll("'", "'\\''")}'`;
  const wrapper = `gh() { '${process.execPath}' -e ${quoted} gh "$@"; return "\${OFFLINE_GH_EXIT:-0}"; }\n`
    + `node() { '${process.execPath}' -e ${quoted} node "$@"; }\n`
    + 'timeout() { shift 2; "$@"; }\n';
  for (const exit of ['0', '1']) {
    fs.writeFileSync(trace, '');
    const env = {...process.env, GITHUB_REPOSITORY: 'fixture/repo', OFFLINE_TRACE: trace, OFFLINE_GH_EXIT: exit};
    const started = spawnSync('bash', ['-e', '-c', wrapper + dispatchRun], {cwd, env, encoding: 'utf8', timeout: 5000});
    assert.equal(started.status, Number(exit), started.stderr);
    // GitHub continue-on-error proceeds to the unchanged verifier even when a
    // response is lost. No command in the dispatch step makes a second attempt.
    const checked = spawnSync('bash', ['-e', '-c', wrapper + verifyRun], {cwd, env, encoding: 'utf8', timeout: 5000});
    assert.equal(checked.status, 0, checked.stderr);
    assert.deepEqual(fs.readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse), [
      ['gh', 'workflow', 'run', 'pages-publication.yml', '--repo', 'fixture/repo', '--ref', 'main', '-f', 'verify_only=false'],
      ['node', 'scripts/verify-slack-approval-public.mjs'],
    ]);
  }
});

test('only the first main writer failure with a known prepublication conflict can start catch-up', () => {
  assert.ok(retryJob);
  assert.match(retryJob, /^    needs: approve-deals$/m);
  assert.doesNotMatch(retryJob, /group: deal-state-writer/);
  assert.match(retryJob, /permissions:\s+actions: write/);

  const rawExpression = retryJob.match(/^    if: (.+)$/m)?.[1];
  assert.ok(rawExpression);
  const expression = rawExpression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')
    .replaceAll('needs.approve-deals.', 'needs["approve-deals"].');
  const evaluate = Function('needs', 'github', 'inputs', 'always', 'cancelled', `return (${expression});`);
  const cases = [
    {label: 'source drift before any Slack reads', source: 'source-changed', expected: true},
    {label: 'map input drift', push: 'map-input-changed', expected: true},
    {label: 'no proof', expected: false},
    {label: 'different source failure', source: 'missing-hash', expected: false},
    {label: 'partial batch refused', push: 'map-input-not-retained', expected: false},
    {label: 'ambiguous push', push: 'push-unknown', expected: false},
    {label: 'already published', push: 'map-input-changed', commit: 'a'.repeat(40), expected: false},
    {label: 'writer succeeded', source: 'source-changed', result: 'success', expected: false},
    {label: 'writer skipped', source: 'source-changed', result: 'skipped', expected: false},
    {label: 'not main', source: 'source-changed', ref: 'refs/heads/preview', expected: false},
    {label: 'workflow rerun', source: 'source-changed', attempt: 2, expected: false},
    {label: 'catch-up itself', source: 'source-changed', retried: true, expected: false},
    {label: 'cancelled run', source: 'source-changed', cancelled: true, expected: false},
  ];
  for (const row of cases) {
    const needs = {'approve-deals': {result: row.result ?? 'failure', outputs: {
      source_conflict: row.source ?? '', push_conflict: row.push ?? '', published_commit: row.commit ?? '',
    }}};
    const github = {ref: row.ref ?? 'refs/heads/main', run_attempt: row.attempt ?? 1};
    assert.equal(Boolean(evaluate(needs, github, {conflict_retry: row.retried}, () => true,
      () => row.cancelled === true)), row.expected, row.label);
  }
});

test('catch-up dispatch shell makes one bounded attempt and forwards only the original target', t => {
  const script = retryJob?.match(/^        run: \|\n((?:^          [^\n]*\n|\n)+)/m)?.[1].replace(/^ {10}/gm, '');
  assert.ok(script);
  assert.match(script, /timeout --kill-after=5s 20s gh workflow run approve-deals\.yml/);
  assert.match(retryJob, /^          ORIGINAL_MESSAGE_TS: \$\{\{ (?:github\.event\.)?inputs\.message_ts \}\}$/m);
  assert.match(retryJob, /^          ORIGINAL_SLACK_CHANNEL: \$\{\{ (?:github\.event\.)?inputs\.slack_channel \}\}$/m);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-conflict-dispatch-'));
  t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
  const trace = path.join(cwd, 'trace.jsonl');
  fs.writeFileSync(path.join(cwd, 'gh'), `#!${process.execPath}\n`
    + `require('node:fs').appendFileSync(process.env.OFFLINE_TRACE,JSON.stringify(process.argv.slice(2))+'\\n');\n`
    + `process.exit(Number(process.env.OFFLINE_GH_EXIT));\n`, {mode: 0o755});
  const wrapper = 'timeout() { shift 2; "$@"; }\n';
  const target = {ORIGINAL_MESSAGE_TS: '1796936936.000012', ORIGINAL_SLACK_CHANNEL: 'C0123456789'};
  for (const mode of [null, target]) {
    for (const status of [0, 1]) {
      fs.writeFileSync(trace, '');
      const env = {PATH: `${cwd}${path.delimiter}${process.env.PATH}`, GITHUB_REPOSITORY: 'fixture/repo',
        OFFLINE_TRACE: trace, OFFLINE_GH_EXIT: String(status), ORIGINAL_MESSAGE_TS: '', ORIGINAL_SLACK_CHANNEL: '',
        ORIGINAL_REACTION: 'white_check_mark', ORIGINAL_REACTION_USER: 'U0123456789', ...mode};
      const run = spawnSync('bash', ['-e', '-c', wrapper + script], {cwd, env, encoding: 'utf8', timeout: 5000});
      assert.equal(run.status, status, run.stderr);
      assert.deepEqual(fs.readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse), [[
        'workflow', 'run', 'approve-deals.yml', '--repo', 'fixture/repo', '--ref', 'main',
        '-f', 'conflict_retry=true', '-f', 'cached_review_only=true',
        ...(mode ? ['-f', `message_ts=${target.ORIGINAL_MESSAGE_TS}`, '-f', `slack_channel=${target.ORIGINAL_SLACK_CHANNEL}`] : []),
      ]]);
    }
  }
});

function writerEnvExpression(field) {
  const expression = workflow.match(new RegExp(`^          ${field}: \\$\\{\\{ (.+) \\}\\}$`, 'm'))?.[1];
  assert.ok(expression, field);
  return Function('inputs', 'github', 'secrets', 'steps', `return (${expression});`);
}

test('a map conflict can request catch-up only when approval did not attempt a Slack write', () => {
  const evaluate = writerEnvExpression('APPROVAL_REPORT_MAP_CONFLICT');
  assert.match(workflow, /^          APPROVAL_REPORT_RECOVERY: '1'$/m);
  for (const [noSlackWrites, expected] of [['true', '1'], ['false', '0'], [undefined, '0']]) {
    const steps = {approval: {outputs: {no_slack_writes: noSlackWrites}}};
    assert.equal(evaluate({}, {}, {}, steps), expected);
  }
});

test('retry uses cached copy and cannot reuse the original reaction when Slack cannot verify it', () => {
  const original = {reaction: 'white_check_mark', reaction_user: 'U0123456789', cached_review_only: 'false'};
  const github = {event: {inputs: original}};
  const secrets = {OPENAI_API_KEY: 'test-key-not-sent'};
  const checks = [
    ['APPROVE_SLACK_REACTION', original.reaction, ''],
    ['APPROVE_SLACK_REACTION_USER', original.reaction_user, ''],
    ['OPENAI_API_KEY', secrets.OPENAI_API_KEY, ''],
    ['APPROVAL_COPY_CACHE_ONLY', '0', '1'],
  ];
  for (const [field, normal, retried] of checks) {
    const evaluate = writerEnvExpression(field);
    assert.equal(evaluate({conflict_retry: false}, github, secrets), normal, field);
    assert.equal(evaluate({conflict_retry: true}, github, secrets), retried, field);
  }
});
