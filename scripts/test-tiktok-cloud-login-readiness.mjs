import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { TIKTOK_AUTH_REPO, TIKTOK_AUTH_BOOTSTRAP_ID } from '../scraper/tiktok-cloud-auth-control.js';

test('manual readiness does not claim, scan, write state, copy sessions or inject passwords', () => {
  const workflow = fs.readFileSync('.github/workflows/tiktok-login-readiness.yml', 'utf8');
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /persist-credentials: false/);
  assert.doesNotMatch(workflow, /schedule:|: write|push:|pull_request:|upload-artifact|download-artifact|prepare-tiktok|tiktok-deals-scanner/);
  for (const name of ['TIKTOK_USERNAME', 'TIKTOK_PASSWORD']) {
    assert.ok(workflow.includes('secrets.' + name + " != ''"));
    assert.equal(workflow.split(name).length, 2);
  }
  assert.doesNotMatch(workflow.split('uses: actions/checkout')[1], /secrets\.|SESSION_KEY/);
});

test('read-only diagnostic distinguishes a known local delay from the unresolved prior sign-in without a POST', () => {
  const gate = { version: 1, bootstrapId: TIKTOK_AUTH_BOOTSTRAP_ID, attempt: null,
    notBefore: new Date(Date.now() + 7200000).toISOString(),
    previousAttempt: { outcome: 'rate-limited', completedAt: new Date(Date.now() - 172800000).toISOString(),
      authResponsesComplete: false, retryAfterProvided: null } };
  const encoded = Buffer.from(JSON.stringify(gate)).toString('base64');
  const hook = 'globalThis.fetch = async (url, opts) => {' +
    'if (opts.method !== "GET") throw Error("not-read");' +
    'const u = new URL(url);' +
    'if(u.origin!=="https://api.github.com") throw Error("unexpected-host");' +
    'if(u.pathname.endsWith("/contents/source-state/tiktok-cloud-auth.json")) return Response.json({type:"file",size:500,sha:"a".repeat(40),encoding:"base64",content:"' + encoded + '"});' +
    'if(u.pathname.endsWith("/actions/artifacts")) return Response.json({total_count:0,artifacts:[]});' +
    'throw Error("unexpected request")};';
  const p = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(hook),
    'scripts/check-tiktok-login-readiness.mjs'], { encoding: 'utf8', env: {
      GH_TOKEN: 'offline-standin', GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: TIKTOK_AUTH_REPO,
      GITHUB_REPOSITORY_ID: '88', GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch',
      GITHUB_RUN_ID: '111', CREDENTIALS_PRESENT: 'true', KEY_VALID: 'true',
    } });
  assert.equal(p.status, 0, p.stderr);
  assert.doesNotMatch(p.stdout, /offline-standin/);
  const fields = JSON.parse(p.stdout.split('readiness: ')[1]);
  assert.equal(fields.admission, 'local-login-pause');
  assert.equal(fields.localTimerActive, true);
  assert.equal(fields.unresolvedProviderStop, true);
  assert.equal(fields.decisionAtDeadline, 'previous-login-hold');
  assert.equal(fields.providerRequests, 0);
  assert.equal(fields.passwordSubmitted, false);
});
