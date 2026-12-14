import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cloudLoginAdmission, githubCloudAuthApi, trustedSessionArtifact,
  TIKTOK_AUTH_STATE_PATH, TIKTOK_SESSION_ARTIFACT,
} from '../scraper/tiktok-cloud-auth-control.js';
import { trustedCloudSessionRun } from '../scraper/tiktok-cloud-session-runtime.js';

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const validId = id => /^[1-9]\d{0,19}$/.test(String(id || ''));

async function lookupSession(env, now, read, api) {
  // Guest jobs never read login state, look up a session or request credentials.
  if (env.TIKTOK_LOGIN_FALLBACK !== 'true') return { status: 'skipped', admission: 'not-requested' };
  if (!trustedCloudSessionRun(env) || !validId(env.GITHUB_RUN_ID) || !validId(env.GITHUB_REPOSITORY_ID)) {
    return { status: 'unavailable', admission: 'trusted-main-run-required' };
  }
  const unavailable = { status: 'unavailable', admission: 'unavailable' };
  try {
    const state = read(TIKTOK_AUTH_STATE_PATH);
    if (state?.version !== 1 || !Number.isFinite(+now)) return unavailable;
    if (state.sessionBlockedAt) return { status: 'skipped', admission: 'session-needs-manual-review' };
    if (state.accessPauseUntil && !(Date.parse(state.accessPauseUntil) <= +now)) {
      return { status: 'skipped', admission: 'local-login-pause' };
    }

    const request = api ?? githubCloudAuthApi({ token: env.GH_TOKEN }).api;
    const result = await request(`/actions/artifacts?name=${TIKTOK_SESSION_ARTIFACT}&per_page=10`);
    if (!Array.isArray(result?.artifacts)) return unavailable;
    let uncertain = (result.total_count ?? result.artifacts.length) !== result.artifacts.length;
    for (const artifact of result.artifacts) {
      if (artifact?.expired === true) continue;
      // A partial page or unusable non-expired record cannot prove absence.
      uncertain = true;
      const runId = artifact?.workflow_run?.id;
      if (artifact?.name !== TIKTOK_SESSION_ARTIFACT || !Number.isSafeInteger(runId) || runId <= 0) continue;
      const run = await request(`/actions/runs/${runId}`);
      if (trustedSessionArtifact(artifact, run, env.GITHUB_REPOSITORY_ID, now)) {
        return { status: 'found', admission: 'saved-session', artifact_id: artifact.id, run_id: runId };
      }
    }
    if (uncertain) return unavailable;
    // A precheck can only withhold work. Preparation must recheck the remote
    // state, the actual secrets and the one-use claim before any login.
    const admission = cloudLoginAdmission(state, {
      now, env, artifactLookup: 'absent', credentialsAvailable: true, keyAvailable: true,
    });
    // A prior guest refusal can justify reusing an existing session. A new
    // password submission requires a fresh refusal in this very job.
    return { status: 'absent', admission: admission === 'eligible-once' && env.TIKTOK_FRESH_LOGIN_REQUIRED !== 'true'
      ? 'fresh-guest-request-required' : admission };
  } catch { return unavailable; }
}

export async function lookupTikTokInputs({ env = process.env, now = new Date(), read = readJson, api } = {}) {
  const output = await lookupSession(env, now, read, api);
  // Same-day coverage is independent of whether the scanner uses an account.
  try {
    const previous = read('docs/tiktok-scanner-report.json');
    const id = String(previous.runProvenance?.runId || '');
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(now);
    if (previous.dailyCoverage?.day === today && validId(id) && id !== env.GITHUB_RUN_ID) {
      output.volume_run_id = id;
    }
  } catch { /* An absent report cannot prove previous coverage. */ }
  return output;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = await lookupTikTokInputs();
  fs.appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(output).map(([k, v]) => k + '=' + v + '\n').join(''));
  console.log(`TikTok encrypted-session lookup: ${output.status}, admission: ${output.admission}`);
}
