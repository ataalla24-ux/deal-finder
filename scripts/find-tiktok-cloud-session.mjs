import fs from 'node:fs';
import { githubCloudAuthApi, trustedSessionArtifact, TIKTOK_AUTH_REPO, TIKTOK_SESSION_ARTIFACT } from '../scraper/tiktok-cloud-auth-control.js';
let status = 'unavailable';
try {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REPOSITORY !== TIKTOK_AUTH_REPO || process.env.GITHUB_REF !== 'refs/heads/main') throw new Error();
  const { api } = githubCloudAuthApi({ token: process.env.GH_TOKEN });
  const result = await api(`/actions/artifacts?name=${TIKTOK_SESSION_ARTIFACT}&per_page=10`);
  if (!Array.isArray(result.artifacts)) throw new Error();
  status = 'absent';
  for (const artifact of result.artifacts) {
    if (artifact.name !== TIKTOK_SESSION_ARTIFACT || artifact.expired || !artifact.workflow_run?.id) continue;
    const run = await api(`/actions/runs/${artifact.workflow_run.id}`);
    if (!trustedSessionArtifact(artifact, run, process.env.GITHUB_REPOSITORY_ID)) continue;
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `artifact_id=${artifact.id}\nrun_id=${run.id}\n`);
    status = 'found';
    break;
  }
} catch { status = 'unavailable'; }
fs.appendFileSync(process.env.GITHUB_OUTPUT, `status=${status}\n`);
try {
  const previous = JSON.parse(fs.readFileSync('docs/tiktok-scanner-report.json', 'utf8'));
  const id = String(previous.runProvenance?.runId || '');
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(new Date());
  if (previous.dailyCoverage?.day === today && /^\d+$/.test(id) && id !== process.env.GITHUB_RUN_ID) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'volume_run_id=' + id + '\n');
  }
} catch { /* An absent report cannot prove previous coverage. */ }
console.log(`TikTok encrypted-session lookup: ${status}`);
