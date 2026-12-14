import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookupTikTokInputs } from './find-tiktok-cloud-session.mjs';
import {
  TIKTOK_AUTH_REPO, TIKTOK_AUTH_STATE_PATH, TIKTOK_AUTH_BOOTSTRAP_ID, TIKTOK_SESSION_ARTIFACT,
} from '../scraper/tiktok-cloud-auth-control.js';

const now = new Date('2026-12-15T23:15:00Z'); // Already Dec 16 in Vienna.
const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: TIKTOK_AUTH_REPO, GITHUB_REPOSITORY_ID: '8', TIKTOK_FRESH_LOGIN_REQUIRED: 'true',
  GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ID: '502', TIKTOK_LOGIN_FALLBACK: 'true' };
const state = { version: 1, bootstrapId: TIKTOK_AUTH_BOOTSTRAP_ID, notBefore: '2026-12-15T12:26:30.000Z',
  expiresAt: '2026-12-16T12:27:00.000Z', attempt: null };
const report = { dailyCoverage: { day: '2026-12-16' }, runProvenance: { runId: '501' } };
const artifact = { name: TIKTOK_SESSION_ARTIFACT, id: 17, size_in_bytes: 4096, expired: false,
  created_at: '2026-12-15T20:00:00Z', workflow_run: { id: 33, repository_id: 8, head_repository_id: 8, head_branch: 'main' } };
const run = { id: 33, path: '.github/workflows/tiktok-deals.yml', head_branch: 'main', status: 'completed',
  event: 'schedule', repository: { id: 8 }, head_repository: { id: 8 } };
async function lookup({ overrides, auth = state, previous = report, page = { artifacts: [] }, source = run } = {}) {
  const calls = [];
  const output = await lookupTikTokInputs({ env: { ...env, ...overrides }, now, read(file) {
    calls.push(file);
    if (file === TIKTOK_AUTH_STATE_PATH) return auth;
    if (file === 'docs/tiktok-scanner-report.json') return previous;
    throw Error('unexpected input');
  }, api: async endpoint => {
    calls.push(endpoint);
    if (endpoint.startsWith('/actions/artifacts?')) return page;
    if (endpoint === '/actions/runs/33') return source;
    throw Error('unexpected endpoint');
  } });
  return { calls, output };
}

test('guest default reads only the volume report even when an encrypted artifact exists', async () => {
  for (const value of [undefined, 'false', '1', 'TRUE', ' true']) {
    const { output, calls } = await lookup({ overrides: { TIKTOK_LOGIN_FALLBACK: value }, page: { artifacts: [artifact] } });
    assert.deepEqual(calls, ['docs/tiktok-scanner-report.json']);
    assert.deepEqual(output, { status: 'skipped', admission: 'not-requested', volume_run_id: '501' });
  }
});

test('same-day coverage excludes another Vienna day, self, invalid IDs and missing reports', async () => {
  for (const previous of [null, { ...report, dailyCoverage: { day: '2026-12-15' } },
    ...['502', '0', '501\nadmission=eligible-once', 'other'].map(runId => ({ ...report, runProvenance: { runId } }))]) {
    const { output } = await lookup({ overrides: { TIKTOK_LOGIN_FALLBACK: 'false' }, previous });
    assert.deepEqual(output, { status: 'skipped', admission: 'not-requested' });
  }
});

test('opt-in precheck preserves one-use, time and incomplete response holds without using credentials', async () => {
  const held = await lookup({ overrides: { TIKTOK_FRESH_LOGIN_REQUIRED: 'false' } });
  assert.equal(held.output.admission, 'fresh-guest-request-required');
  const previousAttempt = { outcome: 'rate-limited', completedAt: '2026-12-14T12:11:38Z',
    authResponsesComplete: false, retryAfterProvided: null };
  for (const [changes, admission] of [
    [{}, 'eligible-once'], [{ attempt: { outcome: 'claimed' } }, 'bootstrap-not-armed'],
    [{ notBefore: '2026-12-16T12:26:30Z' }, 'local-login-pause'], [{ expiresAt: now.toISOString() }, 'bootstrap-expired'],
    [{ previousAttempt }, 'previous-login-hold'],
    [{ previousAttempt: { ...previousAttempt, authResponsesComplete: true, retryAfterProvided: true } }, 'previous-login-hold'],
  ]) {
    const { output } = await lookup({ auth: { ...state, ...changes } });
    assert.deepEqual(output, { status: 'absent', admission, volume_run_id: '501' });
  }
});

test('foreign run, malformed state, manual block and access pause withhold artifact requests', async () => {
  for (const [options, admission] of [
    [{ overrides: { GITHUB_REPOSITORY: 'fork/repo' } }, 'trusted-main-run-required'],
    [{ overrides: { GITHUB_REF: 'refs/heads/fork' } }, 'trusted-main-run-required'],
    [{ overrides: { GITHUB_EVENT_NAME: 'pull_request' } }, 'trusted-main-run-required'],
    [{ auth: null }, 'unavailable'],
    [{ auth: { ...state, sessionBlockedAt: now.toISOString() } }, 'session-needs-manual-review'],
    [{ auth: { ...state, accessPauseUntil: '2026-12-16T01:00Z' } }, 'local-login-pause'],
  ]) {
    const { calls, output } = await lookup({ ...options, page: { artifacts: [artifact] } });
    assert.equal(output.admission, admission);
    assert.equal(output.volume_run_id, '501');
    assert(!calls.some(path => path.startsWith('/actions/')));
  }
});

test('only trusted artifacts emit IDs and ambiguous lookup never becomes an absent session', async () => {
  const page = { artifacts: [artifact] };
  const found = await lookup({ page });
  assert.deepEqual(found.output, { status: 'found', admission: 'saved-session', artifact_id: 17, run_id: 33, volume_run_id: '501' });
  for (const options of [{ page: null }, { page: { total_count: 2, artifacts: [] } },
    { page, source: { ...run, head_repository: { id: 9 } } },
    { page: { artifacts: [{ ...artifact, workflow_run: { id: '33\nstatus=found' } }] } }]) {
    assert.deepEqual((await lookup(options)).output, { status: 'unavailable', admission: 'unavailable', volume_run_id: '501' });
  }
});

test('CLI emits only fixed guest outputs and never contacts GitHub in the default mode', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-tiktok-lookup-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, 'outputs');
  const cli = fileURLToPath(new URL('./find-tiktok-cloud-session.mjs', import.meta.url));
  const guard = 'data:text/javascript,globalThis.fetch=()=>process.exit(87)';
  const result = spawnSync(process.execPath, ['--import', guard, cli], {
    cwd, env: { GITHUB_OUTPUT: file }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(file, 'utf8'), 'status=skipped\nadmission=not-requested\n');
});
