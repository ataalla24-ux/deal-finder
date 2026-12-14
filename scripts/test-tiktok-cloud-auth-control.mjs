import assert from 'node:assert/strict';
import test from 'node:test';
import { cloudLoginAdmission, claimCloudLogin, completeCloudLogin, trustedSessionArtifact,
  githubCloudAuthApi, TIKTOK_AUTH_BOOTSTRAP_ID } from '../scraper/tiktok-cloud-auth-control.js';
const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'ataalla24-ux/deal-finder', GITHUB_REF: 'refs/heads/main',
  GITHUB_EVENT_NAME: 'schedule', GITHUB_RUN_ID: '123' };
const state = { version: 1, bootstrapId: TIKTOK_AUTH_BOOTSTRAP_ID, notBefore: '2026-12-03T21:25:00.603Z', attempt: null };
const options = { now: new Date('2026-12-04T05:15:00Z'), env, credentialsAvailable: true, keyAvailable: true, artifactLookup: 'absent' };
test('only the approval window controls local timing, never a hard-coded calendar date', () => {
  const now = new Date('2026-12-03T20:00Z');
  assert.equal(cloudLoginAdmission(state, { ...options, now }), 'local-login-pause');
  assert.equal(cloudLoginAdmission({ ...state, notBefore: now.toISOString() }, { ...options, now }), 'eligible-once');
  assert.equal(cloudLoginAdmission({ ...state, notBefore: '' }, options), 'bootstrap-not-armed');
  assert.equal(cloudLoginAdmission(state, options), 'eligible-once');
});

test('an immediate one-use approval cannot clear a provider deadline or an uncertain throttle', () => {
  const previousAttempt = { outcome: 'rate-limited', completedAt: new Date(+options.now - 2000).toISOString(),
    authResponsesComplete: true, retryAfterProvided: false };
  const current = { ...state, previousAttempt, notBefore: options.now.toISOString() };
  assert.equal(cloudLoginAdmission(current, options), 'eligible-once');
  for (const changes of [{ retryAfterProvided: true }, { retryAfterProvided: null },
    { authResponsesComplete: undefined }, { authResponsesComplete: false }, { outcome: 'challenge-required' },
    { completedAt: 'invalid' }, { completedAt: new Date(+options.now + 1).toISOString() }]) {
    const held = { ...current, previousAttempt: { ...previousAttempt, ...changes } };
    assert.equal(cloudLoginAdmission(held, options), 'previous-login-hold');
    assert.throws(() => claimCloudLogin(held, options), /not-admitted/);
  }
  assert.equal(cloudLoginAdmission(claimCloudLogin(current, options), options), 'bootstrap-not-armed');
});

test('a late Retry-After persists even on incomplete replies and never shortens a longer restriction', () => {
  const claimed = claimCloudLogin(state, options);
  const retryAt = '2026-12-08T19:58:00.000Z';
  const earlier = '2026-12-05T05:30:01.000Z';
  const result = { runId: env.GITHUB_RUN_ID, outcome: 'rate-limited', now: options.now,
    authResponsesComplete: false, retryAfterProvided: true, retryAt };
  const saved = completeCloudLogin(claimed, result);
  assert.equal(saved.accessPauseUntil, retryAt);
  assert.equal(saved.attempt.authResponsesComplete, false);
  assert.equal(cloudLoginAdmission({ ...state, accessPauseUntil: retryAt }, options), 'local-login-pause');
  assert.equal(cloudLoginAdmission({ ...state, accessPauseUntil: 'unknown' }, options), 'local-login-pause');
  assert.equal(completeCloudLogin({ ...claimed, accessPauseUntil: retryAt }, { ...result, retryAt: earlier }).accessPauseUntil, retryAt);
  assert.equal(completeCloudLogin(claimed, { ...result, retryAt: 'garbage' }).accessPauseUntil, undefined);
  assert.equal(completeCloudLogin(claimed, { ...result, retryAfterProvided: null }).accessPauseUntil, undefined);
});
test('a claimed or ambiguous attempt can never automatically submit again', () => {
  const claimed = claimCloudLogin(state, options);
  assert.equal(claimed.attempt.outcome, 'claimed');
  assert.equal(cloudLoginAdmission(claimed, options), 'bootstrap-not-armed');
  for (const outcome of ['rate-limited', 'challenge-required', 'otp-required', 'not-authenticated', 'authenticated']) {
    const completed = completeCloudLogin(claimed, { runId: env.GITHUB_RUN_ID, outcome, now: options.now });
    assert.equal(cloudLoginAdmission(completed, options), 'bootstrap-not-armed');
  }
  assert.throws(() => completeCloudLogin(claimed, { runId: 'other', outcome: 'authenticated' }));
});

test('store only verified pause evidence, never turn an incomplete observation into a retry grant', () => {
  const claimed = claimCloudLogin(state, options);
  for (const [complete, observed, stored] of [[true, false, false], [true, true, true], [false, true, true],
    [false, false, null], [undefined, undefined, null], [true, undefined, null]]) {
    const saved = completeCloudLogin(claimed, { runId: env.GITHUB_RUN_ID, outcome: 'rate-limited',
      now: options.now, authResponsesComplete: complete, retryAfterProvided: observed });
    assert.equal(saved.attempt.retryAfterProvided, stored);
    assert.equal(saved.attempt.authResponsesComplete, complete === true);
    const later = { ...options, now: new Date(+options.now + 90000000) };
    assert.equal(cloudLoginAdmission(saved, later), 'bootstrap-not-armed');
    assert.equal(cloudLoginAdmission({ ...state, previousAttempt: saved.attempt }, later),
      stored === false ? 'eligible-once' : 'previous-login-hold');
  }
});
test('untrusted runs, unknown artifact lookup, missing keys and prior stops never authorize login', () => {
  for (const changes of [{ GITHUB_ACTIONS: '' }, { GITHUB_REF: 'refs/heads/fork' }, { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_REPOSITORY: 'other/repo' }]) {
    assert.equal(cloudLoginAdmission(state, { ...options, env: { ...env, ...changes } }), 'trusted-main-run-required');
  }
  assert.equal(cloudLoginAdmission(state, { ...options, artifactLookup: 'unavailable' }), 'session-lookup-unavailable');
  assert.equal(cloudLoginAdmission(state, { ...options, artifactLookup: 'found' }), 'session-available');
  assert.equal(cloudLoginAdmission(state, { ...options, keyAvailable: false }), 'session-key-unavailable');
  assert.equal(cloudLoginAdmission(state, { ...options, credentialsAvailable: false }), 'missing-credentials');
  assert.equal(cloudLoginAdmission({ ...state, sessionBlockedAt: options.now.toISOString() }, options), 'session-needs-manual-review');
});
test('GitHub claim requires file SHA compare-and-set and exact subsequent readback', async () => {
  let requests = [], saved = state;
  const sha = 'a'.repeat(40);
  const api = githubCloudAuthApi({ token: 'test-token', fetchImpl: async (url, init) => {
    requests.push({ url, init });
    if (init.method === 'PUT') {
      const body = JSON.parse(init.body);
      assert.equal(body.sha, sha); assert.equal(body.branch, 'main');
      saved = JSON.parse(Buffer.from(body.content, 'base64'));
      return Response.json({ content: { sha: 'b'.repeat(40) } });
    }
    return Response.json({ type: 'file', encoding: 'base64', size: 512, sha, content: Buffer.from(JSON.stringify(saved)).toString('base64') });
  } });
  const original = await api.readState(), next = claimCloudLogin(original.state, options);
  const result = await api.writeState(original, next);
  assert.deepEqual(result.state, next);
  assert.deepEqual(requests.map(r => r.init.method), ['GET', 'PUT', 'GET']);
  assert.ok(requests.every(r => r.init.redirect === 'error'));
  const conflict = githubCloudAuthApi({ token: 'test-token', fetchImpl: async () => new Response('private response', { status: 409 }) });
  await assert.rejects(conflict.writeState(original, next), /^Error: cloud-auth-github-unavailable$/);
});
test('session artifact provenance excludes forks, other workflows, expired or oversized archives', () => {
  const artifact = { name: 'tiktok-cloud-session-v1', expired: false, id: 8, size_in_bytes: 4096,
    created_at: '2026-12-04T04:00:00Z', workflow_run: { id: 4, head_branch: 'main', repository_id: 3, head_repository_id: 3 } };
  const run = { id: 4, path: '.github/workflows/tiktok-deals.yml', head_branch: 'main', status: 'completed', event: 'schedule', repository: { id: 3 }, head_repository: { id: 3 } };
  assert.equal(trustedSessionArtifact(artifact, run, 3, options.now), true);
  for (const change of [{ expired: true }, { size_in_bytes: 1_000_001 }, { created_at: '2020-01-01' }, { name: 'other' }]) {
    assert.equal(trustedSessionArtifact({ ...artifact, ...change }, run, 3, options.now), false);
  }
  for (const change of [{ event: 'pull_request' }, { path: '.github/workflows/evil.yml' }, { head_repository: { id: 9 } }]) {
    assert.equal(trustedSessionArtifact(artifact, { ...run, ...change }, 3, options.now), false);
  }
});
