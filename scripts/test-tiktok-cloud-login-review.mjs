import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { claimCloudLogin, cloudLoginAdmission, TIKTOK_AUTH_REPO, TIKTOK_AUTH_BOOTSTRAP_ID } from '../scraper/tiktok-cloud-auth-control.js';
import { validTikTokSessionKey } from '../scraper/tiktok-cloud-session.js';
import { lookupTikTokInputs } from './find-tiktok-cloud-session.mjs';

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-review-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, 'tiktok-prior-status');
  fs.mkdirSync(dir);
  const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: TIKTOK_AUTH_REPO, GITHUB_REPOSITORY_ID: '99',
    GITHUB_WORKFLOW_REF: TIKTOK_AUTH_REPO + '/.github/workflows/tiktok-deals.yml@refs/heads/main',
    GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ATTEMPT: '1', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_RUN_ID: '99', TIKTOK_FRESH_LOGIN_REQUIRED: 'true', TIKTOK_LOGIN_FALLBACK: 'true',
    TIKTOK_REVIEWED_LOGIN_RUN: '98', RUNNER_TEMP: tmp };
  const report = { checkedAt: '2026-12-01T10:00:02Z', runId: '98', outcome: 'rate-limited',
    loginSubmitted: true, authenticated: false, sessionSaved: false,
    providerBlock: { rateLimited: true, retryAfter: false, challenge: false, otp: false },
    passportRequests: { beforeSubmit: 1, afterSubmit: 2, locallyBlocked: 0 },
    passportResponses: [
      { afterSubmit: false, httpStatus: 200, endpoint: 'region-bootstrap', errorCategory: 'none', retryAfterProvided: false },
      { afterSubmit: true, httpStatus: 200, errorCategory: 'rate-limited', retryAfterProvided: false },
    ] };
  const file = path.join(dir, 'report.json');
  function save(data) {
    const raw = JSON.stringify(data);
    fs.writeFileSync(file, raw);
    return createHash('sha256').update(raw).digest('hex');
  }
  const state = { version: 1, bootstrapId: TIKTOK_AUTH_BOOTSTRAP_ID, attempt: null,
    notBefore: '2026-12-01T14:10:00Z', expiresAt: '2026-12-02T10:00:00Z',
    previousAttempt: { runId: '98', claimedAt: '2026-12-01T10:00:01Z', completedAt: '2026-12-01T10:00:03Z',
      outcome: 'rate-limited', authResponsesComplete: false, retryAfterProvided: null },
    manualReview: { runId: '98', reviewedAt: '2026-12-01T14:10:00Z', statusSha256: save(report) } };
  const opts = { now: new Date('2026-12-01T14:12:00Z'), env, credentialsAvailable: true,
    keyAvailable: true, artifactLookup: 'absent' };
  return { state, opts, report, save, file };
}

test('a reviewed historical report allows one live inspection only for a fresh manual request', async t => {
  const { state, opts } = fixture(t);
  const { env, now } = opts;
  const lookup = await lookupTikTokInputs({ env, now, read: () => state, api: async () => ({ artifacts: [] }) });
  assert.equal(lookup.admission, 'eligible-once');
  const claim = claimCloudLogin(state, opts);
  assert.deepEqual(claim.previousAttempt, state.previousAttempt);
  assert.deepEqual(claim.manualReview, state.manualReview);
  assert.throws(() => claimCloudLogin(claim, opts));
  for (const change of [{ GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_EVENT_NAME: 'schedule' }, { GITHUB_WORKFLOW_REF: '' },
    { TIKTOK_FRESH_LOGIN_REQUIRED: 'false' }, { TIKTOK_REVIEWED_LOGIN_RUN: '97' }, { GITHUB_RUN_ID: '98' }]) {
    assert.throws(() => claimCloudLogin(state, { ...opts, env: { ...env, ...change } }));
  }
  for (const change of [{ sessionBlockedAt: state.notBefore }, { accessPauseUntil: state.expiresAt },
    { manualReview: null }, { notBefore: '2026-12-01T13:12:00Z' },
    ...[{ outcome: 'challenge-required' }, { retryAfterProvided: true }, { retryAt: state.expiresAt },
      { completedAt: state.notBefore }].map(p => ({ previousAttempt: { ...state.previousAttempt, ...p } }))]) {
    assert.throws(() => claimCloudLogin({ ...state, ...change }, opts));
  }
  assert.throws(() => claimCloudLogin(state, { ...opts, now: new Date('2026-12-01T14:40:00Z') }));
});

test('audit rejects absent, altered or conflicting evidence even with a reviewed run ID', t => {
  const { state, opts, report, save, file } = fixture(t);
  const changes = [{ runId: '999' }, { authenticated: true }, { retryAfterProvided: true }, { finalUi: { otp: true } },
    ...[{ retryAfter: true }, { challenge: true }, { otp: true }, { retryAt: state.expiresAt }]
      .map(b => ({ providerBlock: { ...report.providerBlock, ...b } })),
    ...[{ retryAfterProvided: true }, { retryAfterProvided: null }, { httpStatus: 429 }, { errorCategory: 'challenge-required' }]
      .map(row => ({ passportResponses: [report.passportResponses[0], { ...report.passportResponses[1], ...row }] }))];
  for (const change of changes) {
    const statusSha256 = save({ ...report, ...change });
    assert.equal(cloudLoginAdmission({ ...state, manualReview: { ...state.manualReview, statusSha256 } }, opts), 'previous-login-hold');
  }
  fs.writeFileSync(file, JSON.stringify(report) + '\n');
  assert.throws(() => claimCloudLogin(state, opts));
  fs.unlinkSync(file);
  assert.throws(() => claimCloudLogin(state, opts));
});

test('a one-use login requires canonical base64 for a 32-byte session key', () => {
  const key = Buffer.alloc(32).toString('base64');
  assert.equal(validTikTokSessionKey(key), true);
  for (const wrong of [undefined, '', key.slice(0, -2) + 'B=', key + '\n', Buffer.alloc(31).toString('base64')]) {
    assert.equal(validTikTokSessionKey(wrong), false);
  }
});
