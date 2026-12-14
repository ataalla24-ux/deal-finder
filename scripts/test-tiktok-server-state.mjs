import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { TIKTOK_AUTH_BOOTSTRAP_ID, TIKTOK_AUTH_STATE_PATH } from '../scraper/tiktok-cloud-auth-control.js';
import { admission, readControls, publicBatch, dispatchOnce, receiptStatus, fingerprint } from './tiktok-server-state.mjs';

const now = new Date('2026-12-14T06:15:00Z');
const at = offset => new Date(+now + offset).toISOString();
const day = 86400000;
const path = '.github/workflows/tiktok-deals.yml';
const prior = { outcome: 'rate-limited', completedAt: at(-day), authResponsesComplete: true, retryAfterProvided: false };
const controls = () => ({
  auth: { version: 1, bootstrapId: TIKTOK_AUTH_BOOTSTRAP_ID, attempt: null, notBefore: at(-day),
    previousAttempt: { ...prior }, expiresAt: at(0) },
  report: { finishedAt: at(-5000), cloudSession: { authenticated: false, status: 'no-saved-session' },
    apiDiscovery: { nextRetryAt: '', publicNextRetryAt: '' }, searchDiscovery: {} },
  busy: false,
});
const status = (state, local = {}) => admission(state, local, now).status;
const unused = () => assert.fail('Unexpected GitHub request or storage write');

function github(change = {}) {
  const { auth, report } = controls();
  const revision = 'a'.repeat(40);
  const blob = (path, row) => {
    const data = Buffer.from(JSON.stringify(row));
    const sha = createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex');
    return { type: 'file', path, sha, encoding: 'base64', size: data.length, content: data.toString('base64') };
  };
  const file = 'docs/tiktok-scanner-report.json';
  const routes = {
    'git/ref/heads/main': { object: { sha: revision, ...change.main } },
    ['contents/' + TIKTOK_AUTH_STATE_PATH + '?ref=' + revision]: { ...blob(TIKTOK_AUTH_STATE_PATH, auth), ...change.auth },
    ['contents/' + file + '?ref=' + revision]: { ...blob(file, report), ...change.report },
    'actions/workflows/tiktok-deals.yml': { state: 'active', path, ...change.workflow },
    'actions/workflows/tiktok-deals.yml/runs?per_page=100': { workflow_runs: [{ status: 'completed' }], ...change.history },
  };
  return route => routes[route] ?? unused();
}

test('both controls are verified against the same immutable main revision', () => {
  assert.deepEqual(readControls(github()), controls());
  for (const change of [{ main: { sha: 'main' } }, { auth: { sha: 'b'.repeat(40) } }, { report: { size: 2 } },
    { report: { path: 'elsewhere' } }, { auth: { encoding: 'none' } }, { history: { workflow_runs: [] } },
    { workflow: { state: 'disabled_manually' } }, { workflow: { path: 'other' } }]) {
    assert.throws(() => readControls(github(change)), /missing-main|invalid-state|missing-state|workflow-unavailable/);
  }
  for (const state of ['in_progress', 'queued', 'unknown', undefined]) {
    assert.equal(status(readControls(github({ history: { workflow_runs: [{ status: 'completed' }, { status: state }] } }))), 'workflow-active');
  }
});

test('a completed rate limit without Retry-After needs a full day and an expired cloud reservation', () => {
  const state = controls();
  assert.equal(status(state), 'ready');
  state.auth.previousAttempt.completedAt = at(-day + 1);
  assert.deepEqual(admission(state, {}, now), { status: 'paused', nextRetryAt: at(1) });
  for (const override of [{ retryAfterProvided: true }, { retryAfterProvided: null }, { outcome: 'challenge-required' },
    { authResponsesComplete: false }, { completedAt: at(1) }, { completedAt: 'bad' }]) {
    state.auth.previousAttempt = { ...prior, ...override };
    assert.equal(status(state), 'previous-login-hold');
  }
  state.auth.previousAttempt = prior;
  for (const expiresAt of [undefined, 'unknown', at(1)]) {
    state.auth.expiresAt = expiresAt;
    assert.equal(status(state), 'cloud-login-reserved');
  }
});

test('longest shared hold wins, including original pages and local provider refusals', () => {
  const { auth, report } = controls();
  const local = {};
  report.apiDiscovery.postVisitStop = { retryAt: at(-1) };
  report.searchDiscovery.postVisitStop = { retryAt: at(-1) };
  for (const [i, [section, field]] of [[auth, 'notBefore'], [auth, 'accessPauseUntil'], [report.cloudSession, 'accessPauseUntil'],
    [report.apiDiscovery, 'nextRetryAt'], [report.apiDiscovery, 'publicNextRetryAt'],
    [report.apiDiscovery.postVisitStop, 'retryAt'], [report.searchDiscovery.postVisitStop, 'retryAt'],
    [local, 'nextRetryAt']].entries()) {
    const state = { auth, report, busy: false };
    section[field] = 'invalid';
    assert.equal(status(state, local), 'invalid-state');
    section[field] = at(i + 1);
    assert.deepEqual(admission(state, local, now), { status: 'paused', nextRetryAt: at(i + 1) });
  }
});

test('invalid, blocked and unresolved session states cannot authorize a browser', () => {
  for (const patch of [{ auth: null }, { busy: 0 }, { report: {} }, { report: { ...controls().report, finishedAt: at(1) } }])
    assert.equal(status({ ...controls(), ...patch }), 'invalid-state');
  assert.equal(status(controls(), { review: true }), 'manual-review');
  const state = controls();
  state.report.cloudSession.authenticated = true;
  assert.equal(status(state), 'cloud-session-review');
  state.report.cloudSession.authenticated = false;
  state.auth.attempt = { outcome: 'claimed' };
  assert.equal(status(state), 'cloud-session-review');
  state.auth.sessionBlockedAt = at(-1);
  assert.equal(status(state), 'manual-review');
});

const post = (i = 1) => ({ url: 'https://www.tiktok.com/@fixture/video/' + (7700000000000000000n + BigInt(i)),
  caption: 'Angebot in Wien', createTime: at(-1200), internal: 'must stay local' });
const accept = ([row]) => ({ added: row.caption && Number.isFinite(row.createTime) ? [row] : [] });
const batch = publicBatch([post()], {}, now, accept);
test('only public fields pass, keyed by video across handle changes and prior sends', () => {
  assert.deepEqual(batch.posts, [{ url: post().url, caption: post().caption, createTime: Math.floor((+now - 1200) / 1000) }]);
  const alias = { ...post(), url: post().url.replace('@fixture', '@other') };
  const rejected = [{ ...post(2), caption: '' }, { ...post(3), createTime: 'unknown' }];
  assert.deepEqual(publicBatch([post(), alias, ...rejected], {}, now, accept), batch);
  assert.deepEqual(publicBatch([alias], { [fingerprint(post())]: at(-1) }, now, accept).posts, []);
  const rows = Array.from({ length: 20 }, (_, i) => post(i));
  assert.equal(publicBatch(rows, {}, now, accept).posts.length, 16);
  const large = publicBatch(rows.map(row => ({ ...row, caption: '€'.repeat(1800) })), {}, now, accept);
  assert(large.posts.length > 0 && large.posts.length < 16 && Buffer.byteLength(JSON.stringify(large)) <= 55000);
});

test('empty, failed and ambiguous dispatches never retry or store captions', () => {
  assert.equal(dispatchOnce(unused, { posts: [] }, unused).status, 'no-candidates');
  assert.throws(() => dispatchOnce(unused, batch, () => { throw Error('disk'); }), /disk/);
  for (const reply of [null, {}, { workflow_run_id: '42' }, { workflow_run_id: 0 }, Error('timeout')]) {
    let calls = 0;
    const writes = [];
    assert.throws(() => dispatchOnce(() => {
      assert.deepEqual(writes, [{ ids: [fingerprint(post())], runId: null }]);
      calls++;
      if (reply instanceof Error) throw reply;
      return reply;
    }, batch, row => writes.push(row)), /ambiguous-dispatch|timeout/);
    assert.equal(calls, 1);
    assert.equal(receiptStatus(unused, writes[0]), 'dispatch-review');
  }
});

test('only the exact main browser-import receipt confirms a queued dispatch', () => {
  let pending;
  const queued = dispatchOnce((route, body) => {
    assert.equal(route, 'actions/workflows/tiktok-deals.yml/dispatches');
    assert.deepEqual(body, { ref: 'main', inputs: { browsed_posts: JSON.stringify(batch) } });
    return { workflow_run_id: 42 };
  }, batch, value => { pending = value; });
  assert.deepEqual(queued, { status: 'import-queued', runId: 42 });
  assert.deepEqual(pending, { ids: [fingerprint(post())], runId: 42 });
  const run = { id: 42, event: 'workflow_dispatch', path, head_branch: 'main', run_attempt: 1,
    display_title: 'TikTok browser candidate import', status: 'completed', conclusion: 'success' };
  const check = patch => receiptStatus(route => { assert.equal(route, 'actions/runs/42'); return { ...run, ...patch }; }, pending);
  assert.equal(check({}), 'import-complete');
  assert.equal(check({ status: 'in_progress' }), 'import-pending');
  for (const patch of [{ id: 41 }, { run_attempt: 2 }, { event: 'schedule' }, { head_branch: 'dev' }, { path: 'other' },
    { display_title: 'TikTok manual deal scan' }, { conclusion: 'failure' }]) assert.equal(check(patch), 'dispatch-review');
  assert.equal(receiptStatus(unused, { runId: 42, ids: ['bad'] }), 'dispatch-review');
});
