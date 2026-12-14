import { createHash } from 'node:crypto';
import { TIKTOK_AUTH_STATE_PATH, TIKTOK_AUTH_BOOTSTRAP_ID } from '../scraper/tiktok-cloud-auth-control.js';

export const workflow = 'tiktok-deals.yml';
const day = 86_400_000;
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const time = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN;

// Pin both operational files to the same current main revision, even on a
// machine without a checkout. A partial GitHub response is never permission.
export function readControls(api) {
  const sha = api('git/ref/heads/main')?.object?.sha;
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('missing-main');
  function read(file) {
    const blob = api('contents/' + file + '?ref=' + sha);
    if (blob?.encoding !== 'base64' || !blob.content || blob.path !== file) throw Error('missing-state');
    const data = Buffer.from(blob.content, 'base64');
    const proof = createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex');
    if (data.length !== blob.size || proof !== blob.sha) throw Error('invalid-state');
    return JSON.parse(data.toString('utf8'));
  }
  const auth = read(TIKTOK_AUTH_STATE_PATH);
  const report = read('docs/tiktok-scanner-report.json');
  const meta = api('actions/workflows/' + workflow);
  const history = api('actions/workflows/' + workflow + '/runs?per_page=100');
  if (meta?.path !== '.github/workflows/' + workflow || meta.state !== 'active'
    || !Array.isArray(history?.workflow_runs) || !history.workflow_runs.length) throw Error('workflow-unavailable');
  return { auth, report, busy: history.workflow_runs.some(run => run?.status !== 'completed') };
}

export function admission({ auth, report, busy }, local, now = new Date()) {
  const invalid = { status: 'invalid-state' };
  if (!Number.isFinite(+now) || typeof busy !== 'boolean' || !object(local) || !object(auth)
    || auth.version !== 1 || auth.bootstrapId !== TIKTOK_AUTH_BOOTSTRAP_ID
    || !Number.isFinite(time(auth.notBefore)) || !Object.hasOwn(auth, 'attempt')
    || !object(report?.apiDiscovery) || !object(report?.searchDiscovery) || !object(report?.cloudSession)
    || !Number.isFinite(time(report.finishedAt)) || time(report.finishedAt) > +now) return invalid;
  if (auth.sessionBlockedAt || local.review) return { status: 'manual-review' };
  if (busy) return { status: 'workflow-active' };
  if (auth.attempt !== null || report.cloudSession.authenticated !== false) return { status: 'cloud-session-review' };
  const deadlines = [time(auth.notBefore)];
  if (Object.hasOwn(auth, 'previousAttempt')) {
    const prev = auth.previousAttempt;
    if (!object(prev) || prev.outcome !== 'rate-limited' || prev.authResponsesComplete !== true
        || prev.retryAfterProvided !== false || !Number.isFinite(time(prev.completedAt))
        || time(prev.completedAt) > +now) return { status: 'previous-login-hold' };
    deadlines.push(time(prev.completedAt) + day);
  }
  for (const section of [report.apiDiscovery, report.searchDiscovery]) {
    if (section.postVisitStop != null) deadlines.push(time(section.postVisitStop.retryAt));
  }
  for (const stamp of [local.nextRetryAt, auth.accessPauseUntil, report.cloudSession.accessPauseUntil,
    report.apiDiscovery.nextRetryAt, report.apiDiscovery.publicNextRetryAt]) {
    if (stamp !== undefined && stamp !== '') deadlines.push(time(stamp));
  }
  const until = Math.max(...deadlines);
  if (!Number.isFinite(until)) return invalid;
  if (until > +now) return { status: 'paused', nextRetryAt: new Date(until).toISOString() };
  // Do not race an armed automatic attempt or a saved session.
  if (!Number.isFinite(time(auth.expiresAt)) || time(auth.expiresAt) > +now) return { status: 'cloud-login-reserved' };
  return { status: 'ready' };
}

export const fingerprint = post => createHash('sha256').update(post.url.split('/').at(-1)).digest('hex');

export function publicBatch(posts, sent, now, accept) {
  const batch = { version: 1, posts: [] };
  const seen = new Set(Object.keys(sent));
  for (const { url, caption, createTime } of posts) {
    if (typeof url !== 'string' || typeof caption !== 'string') continue;
    const post = { url, caption, createTime: Math.floor(time(createTime) / 1000) };
    const id = fingerprint(post);
    if (seen.has(id) || !accept([post], { now }).added.length) continue;
    if (Buffer.byteLength(JSON.stringify({ version: 1, posts: [...batch.posts, post] })) > 55000) continue;
    batch.posts.push(post);
    seen.add(id);
    if (batch.posts.length >= 16) break;
  }
  return batch;
}

// Never queue a second POST when GitHub's reply was lost. Persist the
// fingerprint receipt before the network call. No session or caption here.
export function dispatchOnce(api, batch, save) {
  if (batch.posts.length === 0) return { status: 'no-candidates' };
  const ids = batch.posts.map(fingerprint);
  save({ ids, runId: null });
  const reply = api('actions/workflows/' + workflow + '/dispatches',
    { ref: 'main', inputs: { browsed_posts: JSON.stringify(batch) } });
  const runId = reply?.workflow_run_id;
  if (!Number.isSafeInteger(runId) || runId <= 0) throw Error('ambiguous-dispatch');
  save({ ids, runId });
  return { status: 'import-queued', runId };
}

export function receiptStatus(api, pending) {
  const runId = pending?.runId;
  if (!Number.isSafeInteger(runId) || runId <= 0 || !Array.isArray(pending.ids)
      || !pending.ids.length || pending.ids.some(id => !/^[0-9a-f]{64}$/.test(id))) return 'dispatch-review';
  const run = api('actions/runs/' + runId);
  if (run?.id !== runId || run.run_attempt !== 1 || run.head_branch !== 'main' || run.event !== 'workflow_dispatch'
      || run.path !== '.github/workflows/' + workflow || run.display_title !== 'TikTok browser candidate import') return 'dispatch-review';
  if (run.status !== 'completed') return 'import-pending';
  return run.conclusion === 'success' ? 'import-complete' : 'dispatch-review';
}
