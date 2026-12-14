import { reviewedLoginCheck } from './tiktok-cloud-login-review.js';

// Public operational state only. Never store account IDs, credentials or cookies here.
export const TIKTOK_AUTH_REPO = 'ataalla24-ux/deal-finder';
export const TIKTOK_AUTH_STATE_PATH = 'source-state/tiktok-cloud-auth.json';
export const TIKTOK_AUTH_BOOTSTRAP_ID = 'owner-approved-20261202';
export const TIKTOK_SESSION_ARTIFACT = 'tiktok-cloud-session-v1';
const OUTCOMES = new Set(['authenticated', 'rate-limited', 'challenge-required', 'otp-required', 'bad-credentials',
  'account-restricted', 'not-authenticated', 'login-error', 'login-page-unavailable', 'login-preparation-failed',
  'unsafe-form', 'untrusted-origin', 'inspection-unavailable', 'authentication-no-longer-verified', 'session-save-failed']);

export function cloudLoginAdmission(state, { now = new Date(), env = process.env, credentialsAvailable = false,
  keyAvailable = false, artifactLookup = 'unavailable' } = {}) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REPOSITORY !== TIKTOK_AUTH_REPO
      || env.GITHUB_REF !== 'refs/heads/main' || !['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME)
      || !/^\d+$/.test(env.GITHUB_RUN_ID || '')) return 'trusted-main-run-required';
  if (state?.sessionBlockedAt) return 'session-needs-manual-review';
  if (state?.accessPauseUntil && !(Date.parse(state.accessPauseUntil) <= +now)) return 'local-login-pause';
  if (artifactLookup !== 'absent') return artifactLookup === 'found' ? 'session-available' : 'session-lookup-unavailable';
  if (!state || state.version !== 1 || state.bootstrapId !== TIKTOK_AUTH_BOOTSTRAP_ID
      || state.attempt !== null || !Number.isFinite(Date.parse(state.notBefore))) return 'bootstrap-not-armed';
  // notBefore and expiresAt bound the owner's one-use approval. Do not add a
  // second fixed waiting period. A provider restriction is independent of it.
  if (!Number.isFinite(+now) || +now < Date.parse(state.notBefore)) return 'local-login-pause';
  if ('expiresAt' in state && (!Number.isFinite(Date.parse(state.expiresAt)) || +now >= Date.parse(state.expiresAt))) return 'bootstrap-expired';
  if (state.manualReview) {
    if (!reviewedLoginCheck(state, env, now)) return 'previous-login-hold';
  } else if (state.previousAttempt && (state.previousAttempt.outcome !== 'rate-limited'
      || state.previousAttempt.retryAfterProvided !== false || state.previousAttempt.authResponsesComplete !== true
      || !Number.isFinite(Date.parse(state.previousAttempt.completedAt))
      || Date.parse(state.previousAttempt.completedAt) > +now)) return 'previous-login-hold';
  if (!keyAvailable) return 'session-key-unavailable';
  if (!credentialsAvailable) return 'missing-credentials';
  return 'eligible-once';
}

export function claimCloudLogin(state, options) {
  if (cloudLoginAdmission(state, options) !== 'eligible-once') throw new Error('cloud-login-not-admitted');
  return { version: 1, bootstrapId: state.bootstrapId, notBefore: state.notBefore,
    ...(state.previousAttempt ? { previousAttempt: state.previousAttempt } : {}),
    ...(state.manualReview ? { manualReview: state.manualReview } : {}),
    ...(state.previousPreflight ? { previousPreflight: state.previousPreflight } : {}),
    ...(state.expiresAt ? { expiresAt: state.expiresAt } : {}),
    attempt: { runId: options.env.GITHUB_RUN_ID, claimedAt: options.now.toISOString(), outcome: 'claimed', completedAt: null } };
}
export function completeCloudLogin(state, { runId, outcome, now = new Date(), authResponsesComplete, retryAfterProvided, retryAt }) {
  if (state?.version !== 1 || state.bootstrapId !== TIKTOK_AUTH_BOOTSTRAP_ID || state.attempt?.runId !== runId
      || state.attempt.outcome !== 'claimed' || !OUTCOMES.has(outcome)) throw new Error('cloud-login-completion-refused');
  // A missing header on a subset of replies cannot lift a provider pause.
  const complete = authResponsesComplete === true;
  const until = retryAfterProvided === true && typeof retryAt === 'string' ? Date.parse(retryAt) : NaN;
  const extend = until > +now && (!state.accessPauseUntil || until > Date.parse(state.accessPauseUntil));
  return { ...state, ...(extend ? { accessPauseUntil: new Date(until).toISOString() } : {}),
    attempt: { ...state.attempt, outcome, completedAt: now.toISOString(),
    authResponsesComplete: complete,
    retryAfterProvided: retryAfterProvided === true ? true : complete && retryAfterProvided === false ? false : null } };
}

export function trustedSessionArtifact(artifact, run, repositoryId, now = new Date()) {
  return artifact?.name === TIKTOK_SESSION_ARTIFACT && artifact.expired === false
    && Number.isSafeInteger(artifact.id) && artifact.id > 0 && artifact.size_in_bytes > 0 && artifact.size_in_bytes <= 1_000_000
    && artifact.workflow_run?.head_branch === 'main'
    && String(artifact.workflow_run?.repository_id) === String(repositoryId)
    && String(artifact.workflow_run?.head_repository_id) === String(repositoryId)
    && +now - Date.parse(artifact.created_at) >= 0 && +now - Date.parse(artifact.created_at) <= 7 * 86400000
    && run?.id === artifact.workflow_run?.id && run.path === '.github/workflows/tiktok-deals.yml'
    && run.head_branch === 'main' && run.status === 'completed'
    && ['schedule', 'workflow_dispatch'].includes(run.event)
    && String(run.repository?.id) === String(repositoryId) && String(run.head_repository?.id) === String(repositoryId);
}

export function githubCloudAuthApi({ token, fetchImpl = fetch } = {}) {
  const base = `https://api.github.com/repos/${TIKTOK_AUTH_REPO}`;
  async function api(path, method = 'GET', body) {
    if (!token || !path.startsWith('/') || path.startsWith('//')) throw new Error('cloud-auth-github-unavailable');
    const response = await fetchImpl(base + path, { method, redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw new Error('cloud-auth-github-unavailable');
    const text = await response.text();
    if (text.length > 500000) throw new Error('cloud-auth-github-response-too-large');
    return JSON.parse(text);
  }
  async function readState() {
    const row = await api(`/contents/${TIKTOK_AUTH_STATE_PATH}?ref=main`);
    if (row.type !== 'file' || row.encoding !== 'base64' || row.size > 4096 || !/^[a-f0-9]{40,64}$/.test(row.sha)) throw new Error('cloud-auth-state-unavailable');
    return { sha: row.sha, state: JSON.parse(Buffer.from(row.content, 'base64').toString('utf8')) };
  }
  async function writeState(previous, next) {
    // GitHub checks the exact file blob SHA. No force write and no retry on ambiguity.
    await api(`/contents/${TIKTOK_AUTH_STATE_PATH}`, 'PUT', {
      branch: 'main', sha: previous.sha, message: 'Record bounded TikTok cloud authentication [skip ci]',
      content: Buffer.from(JSON.stringify(next, null, 2) + '\n').toString('base64'),
    });
    const saved = await readState();
    if (JSON.stringify(saved.state) !== JSON.stringify(next)) throw new Error('cloud-auth-state-readback-mismatch');
    return saved;
  }
  return { api, readState, writeState };
}
