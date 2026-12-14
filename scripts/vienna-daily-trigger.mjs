import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// A trusted completion is a clock signal only. Never read a submission,
// download a workflow artifact, or run the upstream checkout.
export function allowedTrigger(env,event) {
  if(env.GITHUB_ACTIONS!=='true' || env.GITHUB_REF!=='refs/heads/main'
    || env.GITHUB_WORKFLOW!=='Vienna Daily Websites') return false;
  if(['workflow_dispatch','schedule'].includes(env.GITHUB_EVENT_NAME)) return true;
  const r=event?.workflow_run;
  return env.GITHUB_EVENT_NAME==='workflow_run' && event?.action==='completed'
    && env.GITHUB_REPOSITORY==='ataalla24-ux/deal-finder'
    && r?.workflow_id===259203612 && r.path==='.github/workflows/community-submissions.yml'
    && r.head_repository?.full_name===env.GITHUB_REPOSITORY && r.head_branch==='main'
    && ['workflow_dispatch','schedule'].includes(r.event)
    && r.status==='completed' && r.conclusion==='success';
}

export function runnerAllowed(env) {
  return allowedTrigger(env,env.GITHUB_EVENT_NAME==='workflow_run'
    ?JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH,'utf8')):null);
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(!runnerAllowed(process.env)) throw Error('Untrusted Vienna website trigger');
  const ledger=JSON.parse(fs.readFileSync('source-state/vienna-daily.json','utf8'));
  const due=ledger.lastSlot!==Math.floor(Date.now()/3600000);
  fs.appendFileSync(process.env.GITHUB_OUTPUT,'due='+due+'\n');
  if(!due) console.log('Hour already reserved. No additional site requests.');
}
