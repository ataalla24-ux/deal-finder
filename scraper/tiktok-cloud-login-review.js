import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Incomplete historical telemetry is never sufficient for an automatic retry.
// For an owner-reviewed incident, verify the original status file in both the
// lookup and claim steps. This only admits a new, live form inspection under
// the normal one-use claim. It does not certify that the provider lifted a limit.
export function reviewedLoginCheck(state, env, now) {
  const prior = state.previousAttempt, review = state.manualReview;
  const completed = Date.parse(prior?.completedAt);
  const reviewed = Date.parse(state.notBefore);
  if (!review || !prior || typeof prior.runId !== 'string' || !/^[1-9]\d{0,19}$/.test(prior.runId)
      || prior.runId !== review.runId || prior.runId === env.GITHUB_RUN_ID
      || prior.outcome !== 'rate-limited' || prior.authResponsesComplete !== false
      || prior.retryAfterProvided !== null || prior.retryAt != null || prior.retryAfter != null
      || state.accessPauseUntil != null || state.sessionBlockedAt != null
      || review.reviewedAt !== state.notBefore || !(Date.parse(state.expiresAt) > +now)
      || env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_RUN_ATTEMPT !== '1'
      || env.TIKTOK_REVIEWED_LOGIN_RUN !== prior.runId || env.TIKTOK_FRESH_LOGIN_REQUIRED !== 'true'
      || env.GITHUB_WORKFLOW_REF !== env.GITHUB_REPOSITORY + '/.github/workflows/tiktok-deals.yml@refs/heads/main'
      || !env.RUNNER_TEMP || !path.isAbsolute(env.RUNNER_TEMP)) return false;
  // Local minimum interval for a human review, never a provider deadline.
  if (!(reviewed >= completed + 4 * 3600000 && reviewed <= +now && +now - reviewed < 30 * 60000)) return false;
  try {
    const file = path.join(env.RUNNER_TEMP, 'tiktok-prior-status', 'report.json');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 32768) return false;
    const bytes = fs.readFileSync(file);
    if (createHash('sha256').update(bytes).digest('hex') !== review.statusSha256) return false;
    const r = JSON.parse(bytes.toString('utf8'));
    const block = r.providerBlock, counts = r.passportRequests, rows = r.passportResponses;
    const checked = Date.parse(r.checkedAt);
    if (r.runId !== prior.runId || !(checked >= Date.parse(prior.claimedAt) && checked <= completed)
        || r.outcome !== 'rate-limited' || r.loginSubmitted !== true || r.authenticated !== false
        || r.sessionSaved !== false || r.retryAfterProvided != null || r.retryAt != null
        || block?.rateLimited !== true || block.retryAfter !== false || block.retryAt != null
        || block.challenge !== false || block.otp !== false || r.finalUi?.challenge || r.finalUi?.otp
        || r.visibleErrorCategory != null || counts?.locallyBlocked !== 0 || !Array.isArray(rows)
        || !(counts.beforeSubmit > 0 && counts.afterSubmit > 0 && rows.length < counts.beforeSubmit + counts.afterSubmit))
      return false;
    // The throttle reply itself must be present. Reject every observed timing
    // instruction or additional verification requirement, even on another call.
    const init = rows.filter(row => row.afterSubmit === false);
    const post = rows.filter(row => row.afterSubmit === true);
    return init.length === counts.beforeSubmit && post.length === 1 && rows.length === init.length + 1
      && post[0].errorCategory === 'rate-limited'
      && rows.every(row => row.httpStatus === 200 && row.retryAfterProvided === false && row.retryAt == null)
      && init.every(row => ['region-bootstrap', 'webauthn'].includes(row.endpoint)
        && (row.errorCategory === 'none' || (row.errorCategory === 'other-error' && row.errorCode === null)));
  } catch { return false; }
}
