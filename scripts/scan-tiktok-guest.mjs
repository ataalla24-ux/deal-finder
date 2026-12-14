import fs from 'node:fs';
import { chromium } from 'playwright';
import { githubRunProvenance } from '../scraper/pipeline-run-report-utils.js';
import { trustedCloudSessionRun } from '../scraper/tiktok-cloud-session-runtime.js';
import { TIKTOK_AUTH_STATE_PATH } from '../scraper/tiktok-cloud-auth-control.js';
import { collectCloudGuest, writeCloudGuest } from '../scraper/tiktok-cloud-guest.js';
import { fetchTikTokApiCandidates } from '../scraper/tiktok-deals-scanner.js';

const run = githubRunProvenance();
if (!trustedCloudSessionRun(process.env) || !run?.checkoutSha || !run.runAttempt
    || process.env.TIKTOK_USERNAME || process.env.TIKTOK_PASSWORD || process.env.TIKTOK_SESSION_ENCRYPTION_KEY)
  throw new Error('Expected an isolated TikTok guest job on main');
const previous = JSON.parse(fs.readFileSync('docs/tiktok-scanner-report.json', 'utf8'));
const approval = process.env.TIKTOK_CHECK_GUEST_ACCESS === 'true'
  ? JSON.parse(fs.readFileSync(TIKTOK_AUTH_STATE_PATH, 'utf8')) : null;
const guest = await collectCloudGuest({ previous, run, launch: options => chromium.launch(options),
  approval, search: fetchTikTokApiCandidates, allowLogin: process.env.TIKTOK_ALLOW_LOGIN_FALLBACK === 'true' });
const digest = writeCloudGuest(guest, run, previous);
const reviewed = approval?.manualReview?.runId;
if (guest.checkPublicAccess && guest.fallback && guest.api.attemptedRequests === 1
    && typeof reviewed === 'string' && /^[1-9]\d{0,19}$/.test(reviewed)
    && reviewed === approval.previousAttempt?.runId && reviewed === process.env.TIKTOK_REVIEWED_LOGIN_RUN) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, 'review_run=' + reviewed + '\n');
}
fs.appendFileSync(process.env.GITHUB_OUTPUT, 'digest=' + digest + '\nfallback=' + guest.fallback + '\n');
fs.appendFileSync(process.env.GITHUB_OUTPUT, 'fresh=' + (guest.fallback && guest.api.attemptedRequests > 0) + '\n');
console.log('TikTok guest search:', JSON.stringify({ requests: guest.api.attemptedRequests,
  candidates: guest.api.rows.length, stop: guest.api.stoppedReason, fallback: guest.fallback }));
