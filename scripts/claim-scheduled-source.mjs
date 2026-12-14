import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOURCE_RECOVERY_LANES } from '../referrals-worker/src/scheduled-source-recovery.js';

export async function claimSourceAdmission({ workflow, runId, apiBase, token, fetchImpl = fetch }) {
  if (!SOURCE_RECOVERY_LANES.some(row => row.workflow === workflow) || !/^[1-9]\d{0,19}$/.test(runId || '') || !token) throw new Error('Source admission configuration missing');
  const base = new URL(apiBase);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/') throw new Error('Invalid source admission endpoint');
  const response = await fetchImpl(new URL('/api/discovery/source-run-claim', base), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ workflow, runId }),
  });
  if (!response.ok) {
    // Even HTTP 503 may follow an accepted write. Never replay a claim.
    const phase = response.status === 503 && response.headers?.get('X-Source-Admission-Phase');
    const diagnostic = ['validation', 'storage-read', 'github-check', 'claim-write', 'claim-readback'].includes(phase)
      ? ` [${phase}]` : '';
    throw new Error(`Source admission unavailable (HTTP ${response.status})${diagnostic}`);
  }
  const raw = await response.text();
  if (raw.length > 8192) throw new Error('Invalid source admission response');
  const result = JSON.parse(raw);
  if (result?.ok !== true || typeof result.allowed !== 'boolean'
    || result.allowed && (result.workflow !== workflow || result.runId !== runId)) throw new Error('Unconfirmed source admission');
  if (!result.allowed && result.receiptStored === false) {
    console.warn('Source withheld. Deferral receipt unavailable. Completed jobs will be checked before the next start.');
  }
  return result.allowed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const config = JSON.parse(fs.readFileSync(new URL('../docs/push-config.json', import.meta.url), 'utf8'));
    const allowed = await claimSourceAdmission({ workflow: process.env.SOURCE_WORKFLOW, runId: process.env.GITHUB_RUN_ID,
      apiBase: config.referralEnabled && config.referralApiBase, token: process.env.COMMUNITY_SYNC_TOKEN });
    if (!process.env.GITHUB_OUTPUT) throw new Error('GitHub output unavailable');
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `allowed=${allowed}\n`);
    console.log(allowed ? 'Source run admitted before provider work.' : 'Source run withheld by existing cadence or source pause.');
  } catch (error) {
    const reason = /^Source admission unavailable \(HTTP \d{3}\)(?: \[(?:validation|storage-read|github-check|claim-write|claim-readback)\])?$/.test(error?.message) ? error.message
      : error?.name === 'TimeoutError' ? 'Source admission timed out' : 'Source admission could not be confirmed';
    console.error(`${reason}. Provider work is withheld.`);
    process.exitCode = 1;
  }
}
