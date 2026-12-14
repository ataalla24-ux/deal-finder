// Diagnostic only. No claims, provider traffic, artifact downloads or login.
import { cloudLoginAdmission, githubCloudAuthApi, TIKTOK_AUTH_STATE_PATH } from '../scraper/tiktok-cloud-auth-control.js';
import { lookupTikTokInputs } from './find-tiktok-cloud-session.mjs';

const env = process.env;
const client = githubCloudAuthApi({ token: env.GH_TOKEN });
const { state } = await client.readState();
const lookup = await lookupTikTokInputs({
  env: { ...env, TIKTOK_LOGIN_FALLBACK: 'true' },
  read: file => file === TIKTOK_AUTH_STATE_PATH ? state : null,
  api: client.api,
});
const now = new Date();
const options = { env, now, credentialsAvailable: env.CREDENTIALS_PRESENT === 'true',
  keyAvailable: env.KEY_VALID === 'true', artifactLookup: lookup.status };
const policy = cloudLoginAdmission(state, options);
const admission = policy === 'eligible-once' ? lookup.admission : policy;
const earliest = Math.max(Date.parse(state.notBefore) || 0, Date.parse(state.accessPauseUntil) || 0);
const decisionAtDeadline = earliest > +now
  ? cloudLoginAdmission(state, { ...options, now: new Date(earliest) }) : undefined;
const latest = state.attempt?.completedAt ? state.attempt : state.previousAttempt;
console.log('TikTok login readiness:', JSON.stringify({
  checkedAt: now.toISOString(), artifact: lookup.status, admission, decisionAtDeadline,
  attemptClaimed: Boolean(state.attempt), attemptCompleted: Boolean(state.attempt?.completedAt),
  localTimerActive: Date.parse(state.notBefore) > +now,
  unresolvedProviderStop: latest?.outcome === 'rate-limited'
    && (latest.authResponsesComplete !== true || latest.retryAfterProvided !== false),
  deadline: earliest > +now ? new Date(earliest).toISOString() : undefined,
  priorIncomplete: state.previousAttempt?.authResponsesComplete === false,
  passwordSubmitted: false, providerRequests: 0,
}));
if (!options.credentialsAvailable || !options.keyAvailable || lookup.status === 'unavailable') process.exitCode = 1;
