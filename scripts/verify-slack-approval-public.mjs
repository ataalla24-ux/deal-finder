import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// Eight reads, with the early probes retained and room for a queued Pages
// deployment. Use unspent timeout time for the last probe after a superseding
// map deployment. No ninth request, no change to the six-second timeout.
const readDelays = [6000, 8000, 12000, 16000, 20000, 24000, 30000];
const fields = ['id','title','description','brand','url','expires','validFrom','validUntil','photoUrl'];
const fingerprint = deal => JSON.stringify(fields.map(field => deal[field] ?? ''));
const isDealList = deals => Array.isArray(deals) && deals.every(deal => deal && typeof deal.id === 'string');

export function newlyApprovedFeedRows(before, committed) {
  if (!isDealList(before) || !isDealList(committed)) throw Error('Invalid committed approval feed');
  const previous = new Set(before.map(deal => deal.id));
  return committed.filter(deal => !previous.has(deal.id) && deal.pipelineLifecycle?.manualDecision === 'approved'
    && Number.isFinite(Date.parse(deal.approvedAt)));
}

export async function verifySlackApprovalPublic(expected, {request=fetch, wait=pause, attempts=8, commit='readback', clock=()=>performance.now()}={}) {
  if (!isDealList(expected)) throw Error('Invalid expected approval rows');
  if (!expected.length) return {status:'no-new-approval',expected:0,confirmed:0};
  let confirmed = 0;
  const started = clock();
  const limit = Math.min(attempts, readDelays.length + 1);
  for (let attempt=0;attempt<limit;attempt++) {
    try {
      // Fresh cache key per attempt: GitHub Pages can briefly serve the old
      // bundle to a new reader even after the Git push succeeds.
      const url = new URL('https://freefinder.at/deals.json');
      url.searchParams.set('approval', `${commit}-${Date.now()}-${attempt}`);
      const response = await request(url, {redirect:'error',signal:AbortSignal.timeout(6000),
        headers:{'cache-control':'no-cache','accept':'application/json'}});
      if (!response.ok) throw Error('Feed unavailable');
      const body = await response.json();
      if (!isDealList(body?.deals)) throw Error('Invalid public deal list');
      const live = new Map(body.deals.map(deal => [deal.id,fingerprint(deal)]));
      confirmed = expected.filter(deal => live.get(deal.id) === fingerprint(deal)).length;
      if (confirmed === expected.length) return {status:'publicly-confirmed',expected:expected.length,confirmed};
    } catch { confirmed = 0; }
    if (attempt + 1 < limit) {
      const elapsed = clock() - started;
      const last = attempt === readDelays.length - 1;
      const delay = last ? Math.max(0, 172000 - elapsed) : readDelays[attempt];
      await wait(delay);
    }
  }
  return {status:'not-yet-publicly-confirmed',expected:expected.length,confirmed};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {APPROVAL_PUBLISHED_COMMIT:commit, APPROVAL_PUBLISHED_PARENT:parent, GITHUB_STEP_SUMMARY:summary} = process.env;
  if (![commit,parent].every(ref => /^[a-f0-9]{40}$/.test(ref || ''))) throw Error('Missing publication commit');
  const read = ref => JSON.parse(execFileSync('git',['show',`${ref}:docs/deals.json`],{maxBuffer:10*1024*1024})).deals;
  const result = await verifySlackApprovalPublic(newlyApprovedFeedRows(read(parent),read(commit)),{commit});
  console.log(JSON.stringify(result));
  if (summary) fs.appendFileSync(summary,`Approval feed verification: **${result.status}** (${result.confirmed}/${result.expected}).\n`);
  if (result.status === 'not-yet-publicly-confirmed') process.exitCode = 1;
}
