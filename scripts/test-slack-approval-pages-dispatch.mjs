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

test('only a committed changed feed starts deployment, outside the shared writer lock', () => {
  assert.ok(job && dispatchRun && verifyRun);
  assert.doesNotMatch(job, /group: deal-state-writer/);
  assert.match(job, /permissions:\s+contents: read\s+actions: write/);
  assert.match(workflow, /feed_changed: \$\{\{ steps\.approval\.outputs\.feed_changed \}\}/);
  const expression = job.match(/    if: (.+)/)?.[1];
  for (const [commit, changed, expected] of [['', 'true', false], ['a'.repeat(40), 'false', false],
    ['a'.repeat(40), '', false], ['a'.repeat(40), 'true', true]]) {
    const needs = {'approve-deals': {outputs: {published_commit: commit, feed_changed: changed}}};
    const js = expression.replaceAll('needs.approve-deals.', 'needs["approve-deals"].');
    assert.equal(Boolean(Function('needs', `return (${js});`)(needs)), expected);
  }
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
