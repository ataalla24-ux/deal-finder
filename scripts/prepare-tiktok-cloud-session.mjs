import fs from 'node:fs';
import path from 'node:path';
import { cloudLoginAdmission, claimCloudLogin, completeCloudLogin, githubCloudAuthApi, TIKTOK_AUTH_NOT_BEFORE } from '../scraper/tiktok-cloud-auth-control.js';
import { trustedCloudSessionRun, cloudSessionPaths } from '../scraper/tiktok-cloud-session-runtime.js';
import { decryptTikTokSession } from '../scraper/tiktok-cloud-session.js';
import { attemptTikTokCloudLogin } from '../scraper/tiktok-cloud-auth-browser.js';

// Credentials are confined to this step and removed before any subprocess could run.
const username = process.env.TIKTOK_USERNAME, password = process.env.TIKTOK_PASSWORD;
const key = process.env.TIKTOK_SESSION_ENCRYPTION_KEY;
delete process.env.TIKTOK_USERNAME; delete process.env.TIKTOK_PASSWORD;
delete process.env.TIKTOK_SESSION_ENCRYPTION_KEY;
const dir = path.join(process.env.RUNNER_TEMP || '/nonexistent', 'freefinder-tiktok-session');
const encryptedPath = path.join(dir, 'session.enc.json');
const report = { checkedAt: new Date().toISOString(), outcome: 'not-started', loginSubmitted: false,
  authenticated: false, sessionSaved: false, localLoginNotBefore: TIKTOK_AUTH_NOT_BEFORE };
let remote, claimed;
try {
  if (!trustedCloudSessionRun(process.env)) throw new Error();
  const client = githubCloudAuthApi({ token: process.env.GH_TOKEN });
  remote = await client.readState();
  const earliest = Math.max(Date.parse(TIKTOK_AUTH_NOT_BEFORE), Date.parse(remote.state.notBefore) || 0,
    (Date.parse(remote.state.previousAttempt?.completedAt) || 0) + 86400000);
  report.localLoginNotBefore = new Date(earliest).toISOString();
  if (remote.state.sessionBlockedAt) {
    report.outcome = 'session-needs-manual-review';
  } else if (remote.state.accessPauseUntil && !(Date.parse(remote.state.accessPauseUntil) <= Date.now())) {
    report.outcome = 'local-login-pause';
  } else if (process.env.TIKTOK_ARTIFACT_LOOKUP === 'found') {
    const input = path.join(process.env.RUNNER_TEMP, 'tiktok-session-input', 'session.enc.json');
    if (fs.statSync(input).size > 1_000_000) throw new Error();
    decryptTikTokSession({ envelope: fs.readFileSync(input, 'utf8'), key });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.copyFileSync(input, encryptedPath); fs.chmodSync(encryptedPath, 0o600);
    report.outcome = 'encrypted-session-ready-for-verification';
  } else {
    const options = { now: new Date(), env: process.env, credentialsAvailable: Boolean(username?.trim() && password?.trim()),
      keyAvailable: typeof key === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(key), artifactLookup: process.env.TIKTOK_ARTIFACT_LOOKUP };
    report.outcome = cloudLoginAdmission(remote.state, options);
    if (report.outcome === 'eligible-once') {
      claimed = await client.writeState(remote, claimCloudLogin(remote.state, options));
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const attempt = await attemptTikTokCloudLogin({ username, password, key, encryptedPath });
      Object.assign(report, attempt);
      if (attempt.sessionSaved) {
        const verified = cloudSessionPaths(process.env.RUNNER_TEMP).output;
        fs.mkdirSync(path.dirname(verified), { recursive: true, mode: 0o700 });
        fs.copyFileSync(encryptedPath, verified); fs.chmodSync(verified, 0o600);
      }
      await client.writeState(claimed, completeCloudLogin(claimed.state, {
        runId: process.env.GITHUB_RUN_ID, outcome: attempt.outcome,
        authResponsesComplete: attempt.authResponsesComplete, retryAfterProvided: attempt.retryAfterProvided,
        retryAt: attempt.providerBlock?.retryAt,
      }));
    }
  }
} catch {
  // An ambiguous claim remains consumed. Never retry a password submission.
  report.outcome = claimed ? 'claim-consumed-review-required' : 'session-preparation-unavailable';
  try { fs.rmSync(encryptedPath, { force: true }); fs.rmSync(cloudSessionPaths(process.env.RUNNER_TEMP).output, { force: true }); } catch {}
}
fs.mkdirSync('output/tiktok-cloud-auth', { recursive: true });
fs.writeFileSync('output/tiktok-cloud-auth/report.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
