import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { collectCloudGuest, readCloudGuest, writeCloudGuest, guestSummary, sessionAfterGuest } from '../scraper/tiktok-cloud-guest.js';
import { authenticatedTikTokSearchPrevious, runTikTokApiDiscovery, tikTokDiscoveryHealth, selectTikTokPostVisits } from '../scraper/tiktok-search-discovery.js';
import { fetchTikTokApiCandidates } from '../scraper/tiktok-deals-scanner.js';
import { TIKTOK_AUTH_REPO, TIKTOK_AUTH_BOOTSTRAP_ID, cloudLoginAdmission } from '../scraper/tiktok-cloud-auth-control.js';

const now = new Date('2026-12-14T12:26:29.764Z');
const next = new Date(+now + 1800000);
const run = { runId: '123', runAttempt: '1', checkoutSha: 'a'.repeat(40) };
const previous = { apiDiscovery: { nextRetryAt: '' } };
const login = { ok: true, status: 200, retryAfter: null, body: { status_code: 2483, status_msg: 'Please login your account first' } };
const never = () => assert.fail('Unexpected call');
const browser = { async newContext(options) {
  assert.equal(options.storageState, undefined);
  assert.equal(options.timezoneId, 'Europe/Vienna');
  return { newPage: async () => ({}) };
}, async close() {} };
async function guest(response, overrides = {}) {
  return collectCloudGuest({ previous, run, clock: () => now, allowLogin: true,
    launch: async opt => { assert.equal(opt.headless, true); return browser; },
    search: (_, options) => {
      assert.equal(options.fullKeywordScan, true);
      assert.equal(options.verifiedAuthentication, false);
      return runTikTokApiDiscovery({ ...options, now, keywords: ['food'], request: async () => response });
    }, ...overrides });
}

test('fresh guest uses the production normalizer and stops at 1200 unique search rows with no login', async () => {
  let n = 0;
  const result = await guest(null, { search: (page, options) => fetchTikTokApiCandidates(page, {
    ...options, now, wait: async () => {}, request: async () => ({
      ok: true, status: 200, body: { data: Array.from({ length: 30 }, () => ({
        id: String(8000000000000000000n + BigInt(++n)), author: { uniqueId: 'test' }, desc: 'fixture', createTime: +now / 1000,
      })) },
    }),
  }) });
  assert.equal(result.api.rows.length, 1200);
  assert.equal(result.api.attemptedRequests, 40);
  assert.equal(result.api.stoppedReason, 'candidate-limit');
  assert.equal(result.fallback, false);
  assert.doesNotMatch(JSON.stringify(guestSummary(result, 'not-requested')), /fixture|@test/);
  const env = { TIKTOK_SESSION_ENCRYPTION_KEY: 'test', TIKTOK_LOGIN_ADMISSION: 'saved-session' };
  assert.equal((await sessionAfterGuest(result, previous, never, env, now)).authenticated, false);
  assert.equal(env.TIKTOK_SESSION_ENCRYPTION_KEY, undefined);
});

test('only an explicit guest login request can start verification, and only verified auth releases its local hold', async () => {
  const result = await guest(login);
  assert.equal(result.fallback, true);
  assert.equal((await guest(login, { allowLogin: false })).fallback, false);
  for (const admission of ['previous-login-hold', 'local-login-pause', 'unavailable', undefined]) {
    const session = await sessionAfterGuest(result, previous, never, { TIKTOK_LOGIN_ADMISSION: admission }, next);
    assert.equal(session.authenticated, false);
  }
  for (const admission of ['eligible-once', 'saved-session']) {
    for (const verified of [false, true]) {
      let restores = 0;
      const session = await sessionAfterGuest(result, previous, async () => {
        restores++;
        return { authenticated: verified };
      }, { TIKTOK_LOGIN_ADMISSION: admission }, next);
      assert.equal(restores, 1);
      const prior = authenticatedTikTokSearchPrevious({ apiDiscovery: result.api },
        { verifiedAuthentication: session.authenticated, now: next });
      assert.equal(prior.nextRetryAt, verified ? '' : result.api.nextRetryAt);
    }
  }
});

test('no account transition on empty responses, access stops, incomplete header evidence or a challenge', async () => {
  for (const response of [
    { ...login, body: { data: [] } }, { ...login, body: null }, { ...login, retryAfter: undefined },
    { ...login, retryAfter: '60' }, { ...login, status: 429, ok: false }, { ...login, status: 403, ok: false },
    { ...login, body: { status_code: 2483, status_msg: 'Verify to continue' } },
    { ...login, body: { status_code: 1, status_msg: 'Login required' } },
  ]) assert.equal((await guest(response)).fallback, false);
});

test('saved guest-only pauses hold the request and do not duplicate the last run after verified login', async () => {
  const result = await guest(login);
  const options = { clock: () => next, launch: never, search: never };
  const partial = { ...result.api, rawItems: 2 };
  const afterPartial = await guest(null, { ...options, previous: { apiDiscovery: partial, apiCandidates: 2 } });
  assert.equal(afterPartial.fallback, false);
  const again = await guest(null, { ...options, previous: { apiDiscovery: afterPartial.api,
    guestSearch: guestSummary(afterPartial, 'not-requested') } });
  assert.equal(again.fallback, false);
  for (const state of [{ apiDiscovery: result.api }, { apiDiscovery: { nextRetryAt: '' },
    cloudSession: { authenticated: true }, guestSearch: guestSummary(result, 'saved-session') }]) {
    const held = await guest(null, { ...options, previous: state });
    assert.equal(held.fallback, true);
    assert.equal((await sessionAfterGuest(held, state, never, { TIKTOK_LOGIN_ADMISSION: 'eligible-once' }, next)).authenticated, false);
    assert.equal((await sessionAfterGuest(held, state, async () => ({ authenticated: true }),
      { TIKTOK_LOGIN_ADMISSION: 'saved-session' }, next)).authenticated, true);
    assert.equal(held.api.attemptedRequests, 0);
    assert.equal(held.api.nextRetryAt, result.api.nextRetryAt);
    assert.equal(tikTokDiscoveryHealth(held.api, { attemptedQueries: 3 }).status, 'discovery-degraded');
    assert.equal(tikTokDiscoveryHealth(held.api, { attemptedQueries: 3 }).outputPreserved, true);
    assert.equal(selectTikTokPostVisits(held.api, ['public'], 1).urls.length, 1);
  }
  const stop = { retryAt: new Date(+next + 3600000).toISOString() };
  const shared = await guest(null, { ...options, previous: { apiDiscovery: result.api, searchDiscovery: { postVisitStop: stop } } });
  assert.equal(shared.fallback, false);
  assert.deepEqual(selectTikTokPostVisits(shared.api, ['public'], 1).urls, []);
  await assert.rejects(guest(null, { ...options, previous: {} }), /Missing previous/);
});

test('first guest attempt after an existing bounded pause is one request even with more results available', async () => {
  const state = { apiDiscovery: { ...(await guest(login)).api, boundedRetry: { mode: 'single-request', failures: 2 } } };
  const later = new Date(+now + 86400001);
  const result = await guest(null, { previous: state, clock: () => later, search: (_, options) =>
    runTikTokApiDiscovery({ ...options, now: later, keywords: ['a', 'b'], normalize: item => item, wait: never,
      request: async () => ({ ok: true, status: 200, body: { data: [{ url: 'public' }], has_more: true } }) }) });
  assert.equal(result.api.attemptedRequests, 1);
  assert.equal(result.api.rows.length, 1);
  assert.equal(result.fallback, false);
});

test('one new manual approval permits only a single public check, independently of password admission', async () => {
  const first = await guest(login);
  const state = { apiDiscovery: first.api, apiCandidates: 0, cloudSession: { authenticated: false },
    guestSearch: guestSummary(first, 'previous-login-hold') };
  const manual = { ...run, event: 'workflow_dispatch' };
  const approval = { version: 1, bootstrapId: TIKTOK_AUTH_BOOTSTRAP_ID, attempt: null,
    notBefore: new Date(+now + 10).toISOString(), expiresAt: new Date(+next + 60000).toISOString(),
    previousAttempt: { outcome: 'rate-limited', completedAt: now.toISOString(), authResponsesComplete: false, retryAfterProvided: null } };
  let requests = 0;
  const options = { previous: state, approval, run: manual, clock: () => next,
    search: (_, opts) => runTikTokApiDiscovery({ ...opts, now: next, keywords: ['food', 'coffee'],
      wait: never, request: async () => { requests++; return login; } }) };
  const actual = await guest(null, options);
  assert.equal(actual.checkPublicAccess, true);
  assert.equal(actual.fallback, true);
  assert.equal(requests, 1);
  const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: manual.event, GITHUB_REPOSITORY: TIKTOK_AUTH_REPO,
    GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ID: manual.runId };
  assert.equal(cloudLoginAdmission(approval, { now: next, env, artifactLookup: 'absent',
    credentialsAvailable: true, keyAvailable: true }), 'previous-login-hold');
  for (const other of [
    { previous: { ...state, apiDiscovery: actual.api, guestSearch: guestSummary(actual, 'previous-login-hold') } },
    { run: { ...manual, runAttempt: '2' } }, { run: { ...manual, event: 'schedule' } },
    { approval: null }, { approval: { ...approval, notBefore: now.toISOString() } },
    { approval: { ...approval, expiresAt: next.toISOString() } }, { approval: { ...approval, attempt: {} } },
    { approval: { ...approval, accessPauseUntil: approval.expiresAt } },
    { previous: { ...state, apiCandidates: 1 } },
    { previous: { ...state, searchDiscovery: { postVisitStop: { retryAt: approval.expiresAt } } } },
    ...[true, null, undefined].map(value => ({ previous: { ...state, apiDiscovery: { ...first.api,
      lastFailure: { ...first.api.lastFailure, retryAfterProvided: value } } } })),
  ]) {
    const held = await guest(null, { ...options, ...other, launch: never, search: never });
    assert.equal(held.api.attemptedRequests, 0);
    assert.equal(held.checkPublicAccess, false);
  }
  const withData = await guest(null, { ...options, search: (_, opts) => runTikTokApiDiscovery({ ...opts,
    now: next, keywords: ['food','coffee'], wait: never, normalize: item => item,
    request: async () => ({ status: 200, ok: true, body: { data: [{ url: 'public' }], has_more: true } }) }) });
  assert.equal(withData.api.attemptedRequests, 1);
  assert.equal(withData.fallback, false);
});

test('guest receipt is private, bound to the exact run, attempt and prior report, checked and single-use', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-guest-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const env = { GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: TIKTOK_AUTH_REPO,
    GITHUB_EVENT_NAME: 'schedule', RUNNER_TEMP: folder };
  const result = await guest(login);
  const save = () => { env.TIKTOK_GUEST_DIGEST = writeCloudGuest(result, run, previous, env); };
  save();
  const file = path.join(folder, 'tiktok-guest-first.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readCloudGuest(run, previous, env), JSON.parse(JSON.stringify(result)));
  assert.equal(fs.existsSync(file), false);
  save();
  assert.throws(() => readCloudGuest({ ...run, runAttempt: '2' }, previous, env), /Stale/);
  save();
  assert.throws(() => readCloudGuest(run, { ...previous, changed: true }, env), /Stale/);
  save();
  fs.appendFileSync(file, ' ');
  assert.throws(() => readCloudGuest(run, previous, env), /mismatch/);
});

test('both daily GitHub-hosted slots and recovery go through an isolated guest step before credentials', () => {
  const workflow = fs.readFileSync('.github/workflows/tiktok-deals.yml', 'utf8');
  for (const job of ['source-admission', 'scan-deals']) {
    const body = workflow.split('  ' + job + ':\n')[1].split('    runs-on:')[0];
    assert.ok(body.includes("github.ref == 'refs/heads/main' &&"));
    assert.ok(body.includes("vars.TIKTOK_CLOUD_SCAN_ENABLED == 'true' || (vars.TIKTOK_CLOUD_SCAN_ENABLED == 'false' && vars.TIKTOK_TAVILY_INDEX_ENABLED == '1' && vars.TIKTOK_TAVILY_FREE_PLAN_CONFIRMED == '1'"));
    assert.ok(body.includes("inputs.browsed_posts == ''"));
    assert.ok(body.includes("github.event_name == 'schedule' || inputs.scheduled_recovery || inputs.tavily_index"));
  }
  const browser = workflow.split('  import-browser-posts:')[1];
  assert.match(browser, /inputs\.browsed_posts != ''/);
  assert.doesNotMatch(browser, /TIKTOK_CLOUD_SCAN_ENABLED|needs: source-admission|TIKTOK_PASSWORD/);
  assert.match(workflow, /cron: '15 5,17 \* \* \*'/);
  const scan = workflow.split('  scan-deals:')[1].split('  import-browser-posts:')[0];
  assert.match(scan, /runs-on: ubuntu-latest/);
  assert.match(scan, /TIKTOK_MAX_API_CANDIDATES: 1200/);
  const [before, after] = scan.split('run: node scripts/scan-tiktok-guest.mjs');
  assert.doesNotMatch(before, /secrets\.|GH_TOKEN|session-input/);
  assert.match(after, /steps\.guest\.outputs\.fallback == 'true' &&/);
  assert.match(after, /admission == 'eligible-once' && secrets\.TIKTOK_PASSWORD/);
  assert.match(after, /TIKTOK_GUEST_FIRST: '1'/);
  assert.match(after, /TIKTOK_GUEST_DIGEST: .*steps\.guest\.outputs\.digest/);
  assert.match(after, /rm -f -- "\$RUNNER_TEMP\/tiktok-guest-first.json"/);
});

test('cloud reactivation still requires a provider credit receipt for shared public searches', () => {
  const scanner = fs.readFileSync('scraper/tiktok-deals-scanner.js', 'utf8');
  const request = scanner.split('await discoverTikTokLinksViaTavily({')[1].split('});')[0];
  assert.match(request, /requireReceipt:\s*true\b/);
});
