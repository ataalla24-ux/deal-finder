import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { serverCommand, browserOptions, watchManualLogin } from './run-tiktok-server.mjs';
import { TIKTOK_AUTH_BOOTSTRAP_ID } from '../scraper/tiktok-cloud-auth-control.js';

process.env.SENTRY_DISABLED = '1';
const now = new Date('2026-12-20T12:00:00Z');
const post = { url: 'https://www.tiktok.com/@cafemilano/video/' + ((BigInt(+now / 1000 - 3600) << 32n) | 1n),
  createTime: '2026-12-20T11:00:00.000Z', caption: 'Zweiter Kaffee gratis bei Cafe Milano. Kaiserstraße 105, 1070 Wien. Gültig bis 27.12.2026.',
  privateMarker: 'should-not-leave' };
const success = { queryCount: 1, videoCount: 1, posts: [post] };

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-server-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const auth = { version: 1, bootstrapId: TIKTOK_AUTH_BOOTSTRAP_ID, notBefore: '2026-12-15T00:00:00Z',
    expiresAt: '2026-12-16T00:00:00Z', attempt: null };
  const report = { finishedAt: '2026-12-20T10:00:00Z', cloudSession: { authenticated: false }, apiDiscovery: {}, searchDiscovery: {} };
  const submitted = [], opened = [];
  const workflow = { state: 'active', path: '.github/workflows/tiktok-deals.yml' };
  const f = { auth, report, submitted, opened, dir, result: success, outcome: 'success' };
  function api(endpoint, body) {
    if (body) {
      assert.equal(endpoint, 'actions/workflows/tiktok-deals.yml/dispatches');
      submitted.push(body);
      if (f.lost) throw Error('lost-response');
      return { workflow_run_id: 55 };
    }
    if (endpoint.startsWith('git/ref/')) return { object: { sha: 'a'.repeat(40) } };
    if (endpoint.startsWith('contents/')) {
      const file = endpoint.split('?')[0].slice(9);
      const data = Buffer.from(JSON.stringify(file.startsWith('docs/') ? report : auth));
      return { path: file, encoding: 'base64', size: data.length, content: data.toString('base64'),
        sha: createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex') };
    }
    if (endpoint.endsWith('tiktok-deals.yml')) return workflow;
    if (endpoint.includes('runs?')) return { workflow_runs: [{ status: 'completed' }] };
    assert.equal(endpoint, 'actions/runs/55');
    return { ...workflow, status: 'completed', conclusion: f.outcome, event: 'workflow_dispatch', id: 55, run_attempt: 1,
      head_branch: 'main', display_title: 'TikTok browser candidate import' };
  }
  f.api = api;
  f.cmd = mode => serverCommand(mode, { api, dir, clock: () => now, visit: options => {
    opened.push(options);
    if (f.crash) throw Error('crash');
    return f.result;
  } });
  return f;
}

test('browser environment excludes secrets, disables downloads and retains sandbox', () => {
  const opts = browserOptions({ DISPLAY: ':1', GH_TOKEN: 'secret', TIKTOK_PASSWORD: 'secret', XAUTHORITY: 'path', GH_CONFIG_DIR: 'private' });
  assert.deepEqual(opts.env, { DISPLAY: ':1', XAUTHORITY: 'path' });
  assert.equal(opts.chromiumSandbox, true);
  assert.equal(opts.acceptDownloads, false);
  assert.equal(opts.headless, false);
});

test('manual browser records a provider hold without retaining login data', async () => {
  const browser = new EventEmitter();
  const holds = [];
  const finish = watchManualLogin(browser, row => holds.push(row), () => now);
  const request = { url: () => 'https://www.tiktok.com/login', isNavigationRequest: () => true };
  browser.emit('request', request);
  browser.emit('response', { request: () => request, status: () => 429, headerValue: async () => '172800' });
  await finish();
  assert.deepEqual(holds, [{ nextRetryAt: '2026-12-22T12:00:00.000Z' }]);
});

test('incomplete login and failed network requests require review before a probe', async t => {
  const f = fixture(t);
  const browser = new EventEmitter();
  const req = { url: () => 'https://www.tiktok.com/login', isNavigationRequest: () => true };
  const result = await serverCommand('login', {
    dir: f.dir, api: f.api, clock: () => now, visit: async ({ onHold }) => {
      const finish = watchManualLogin(browser, onHold, () => now);
      browser.emit('request', req);
      browser.emit('requestfailed', req);
      await finish();
    },
  });
  assert.equal(result.status, 'manual-review');
  assert.equal((await f.cmd('probe')).status, 'manual-review');
  assert.equal(f.opened.length, 0);
});

test('manual login never arms the timer, a probe needs public originals', async t => {
  const f = fixture(t);
  assert.equal((await f.cmd('run')).status, 'probe-required');
  assert.equal((await f.cmd('login')).status, 'browser-closed-probe-required');
  assert.equal((await f.cmd('status')).verified, false);
  f.result = { ...success, posts: [] };
  assert.equal((await f.cmd('probe')).status, 'no-public-evidence');
  assert.equal((await f.cmd('run')).status, 'probe-required');
  assert.equal(f.submitted.length, 0);
});

test('verified probe never sends, run sends filtered originals once and reconciles the receipt', async t => {
  const f = fixture(t);
  assert.equal((await f.cmd('probe')).status, 'verified');
  assert.equal(f.opened[0].maxPosts, 3);
  assert.equal(f.submitted.length, 0);
  assert.equal((await f.cmd('run')).status, 'import-queued');
  assert.equal(f.opened[1].maxPosts, 16);
  assert.equal(f.opened[1].keywords.length, 5);
  assert.deepEqual(Object.keys(JSON.parse(f.submitted[0].inputs.browsed_posts).posts[0]), ['url', 'caption', 'createTime']);
  assert.doesNotMatch(fs.readFileSync(path.join(f.dir, 'state.json'), 'utf8'), /should-not-leave|Milano|tiktok\.com/);
  assert.equal((await f.cmd('run')).status, 'no-candidates');
  assert.equal(f.submitted.length, 1);
});

test('lost dispatch result blocks a second POST and any new scan', async t => {
  const f = fixture(t);
  await f.cmd('probe');
  f.lost = true;
  await assert.rejects(f.cmd('run'), /lost-response/);
  assert.equal((await f.cmd('run')).status, 'dispatch-review');
  assert.equal(f.submitted.length, 1);
  assert.equal(f.opened.length, 2);
});

test('incomplete auth replies block all browser entry including manual login', async t => {
  const f = fixture(t);
  f.auth.previousAttempt = { outcome: 'rate-limited', retryAfterProvided: null, authResponsesComplete: false };
  for (const mode of ['login', 'probe', 'run']) assert.equal((await f.cmd(mode)).status, 'previous-login-hold');
  assert.equal(f.opened.length, 0);
});

test('a personal connection verifies once and never submits a deal or repeats a verified login', async t => {
  const f = fixture(t);
  assert.equal((await f.cmd('connect')).status, 'verified');
  assert.equal((await f.cmd('connect')).status, 'verified');
  assert.deepEqual(f.opened.map(step => step.mode), ['login', 'probe', 'probe']);
  assert.equal(new Set(f.opened.map(step => step.profile)).size, 1);
  assert.equal(f.submitted.length, 0);
});

test('connect rechecks shared provider evidence after the private window closes', async t => {
  const f = fixture(t);
  const seen = [];
  const result = await serverCommand('connect', { dir: f.dir, api: f.api, clock: () => now,
    visit: async step => {
      seen.push(step.mode);
      f.report.apiDiscovery.nextRetryAt = '2026-12-22T10:00:00Z';
    },
  });
  assert.equal(result.status, 'paused');
  assert.deepEqual(seen, ['login']);
  assert.equal((await f.cmd('status')).verified, false);
  assert.equal(f.submitted.length, 0);
});

test('connect never opens a browser when the prior login evidence is incomplete', async t => {
  const f = fixture(t);
  f.auth.previousAttempt = { outcome: 'rate-limited', retryAfterProvided: null, authResponsesComplete: false };
  assert.equal((await f.cmd('connect')).status, 'previous-login-hold');
  assert.equal(f.opened.length, 0);
  assert.equal(f.submitted.length, 0);
});

test('connect cannot turn a closed window into a verified profile without a real result', async t => {
  const f = fixture(t);
  f.result = { queryCount: 0, videoCount: 0, posts: [], stop: { reason: 'login-wall' } };
  assert.equal((await f.cmd('connect')).status, 'login-wall');
  assert.equal((await f.cmd('run')).status, 'probe-required');
  assert.equal(f.submitted.length, 0);
});

test('a provider response invalidates the probe before dispatch and persists its hold', async t => {
  const f = fixture(t);
  await f.cmd('probe');
  f.result = { ...success, stop: { reason: 'search-response-refused', nextRetryAt: '2026-12-24T11:00:00Z' } };
  assert.equal((await f.cmd('run')).status, 'search-response-refused');
  assert.equal((await f.cmd('status')).verified, false);
  assert.equal((await f.cmd('probe')).status, 'paused');
  assert.equal(f.submitted.length, 0);
});

test('interrupted or replaced profiles cannot leave the timer authorized', async t => {
  const f = fixture(t);
  await f.cmd('probe');
  fs.renameSync(path.join(f.dir, 'profile'), path.join(f.dir, 'old-profile'));
  assert.equal((await f.cmd('run')).status, 'probe-required');
  await f.cmd('probe');
  f.crash = true;
  await assert.rejects(f.cmd('run'), /crash/);
  assert.equal((await f.cmd('run')).status, 'probe-required');
});
