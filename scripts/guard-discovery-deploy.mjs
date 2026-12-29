// Release a reviewed local commit only between production jobs. Invoke with
// node scripts/guard-discovery-deploy.mjs <full-commit> [--push].
// Missing/partial GitHub data and any concurrent push stop this release.
// This check complements the mandatory per-writer source and receipt checks.
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const repo='ataalla24-ux/deal-finder';
const sha=/^[a-f0-9]{40}$/;
export function deploymentWindow({active,recent,parent,remote,now=Date.now()}) {
  if(!sha.test(parent)||parent!==remote)throw Error('Release parent changed');
  if(!Number.isSafeInteger(active?.total_count)||active.total_count!==active.workflow_runs?.length
    ||!Array.isArray(active.workflow_runs)||!Array.isArray(recent?.workflow_runs)||!recent.workflow_runs.length
    || !Number.isSafeInteger(recent.total_count)||recent.workflow_runs.length!==Math.min(100,recent.total_count))
    throw Error('Incomplete production activity');
  const conflicts=new Set();
  for(const r of [...active.workflow_runs,...recent.workflow_runs]) {
    if(r?.repository?.full_name!==repo||r.head_branch!=='main'||!Number.isSafeInteger(r.id)
      || typeof r.path!=='string'||!Number.isFinite(Date.parse(r.created_at))||Date.parse(r.created_at)>now+60000)
      throw Error('Unexpected workflow identity');
    if(r.status==='completed')continue;
    if(!['queued','requested','pending','in_progress','waiting'].includes(r.status))throw Error('Unknown workflow status');
    conflicts.add(r.id);
  }
  return {clear:!conflicts.size,active:[...conflicts]};
}
export function checkRelease(commit,push,run) {
  if(!sha.test(commit))throw Error('Expected immutable commit');
  const parent=run('git',['show','-s','--format=%P',commit]);
  const origin=run('git',['remote','get-url','--push','--all','origin']);
  if(!['https://github.com/'+repo,'https://github.com/'+repo+'.git','git@github.com:'+repo+'.git'].includes(origin))
    throw Error('Unexpected remote');
  const query=path=>JSON.parse(run('gh',['api','repos/'+repo+'/'+path]));
  const recent=query('actions/runs?branch=main&per_page=100');
  const active=query('actions/runs?branch=main&status=in_progress&per_page=100');
  const remote=query('git/ref/heads/main')?.object?.sha;
  const check=deploymentWindow({parent,remote,active,recent});
  if(check.clear&&push)run('git',['push','origin',commit+':refs/heads/main']);
  return {...check,commit,published:push&&check.clear};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) {
  if(process.argv.length>4 || (process.argv.length===4&&process.argv[3]!=='--push'))throw Error('Unknown option');
  const run=(cmd,args)=>execFileSync(cmd,args,{encoding:'utf8',timeout:45000,maxBuffer:16000000,
    stdio:['ignore','pipe','pipe']}).trim();
  try {
    const result=checkRelease(process.argv[2],process.argv[3]==='--push',run);
    console.log(JSON.stringify(result));
    if(!result.clear)process.exitCode=2;
  }catch{console.error('Release stopped. Verify immutable main and active workflows before retry.');process.exitCode=1;}
}
