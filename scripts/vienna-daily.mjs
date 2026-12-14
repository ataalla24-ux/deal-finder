import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dailyPath } from '../scraper/vienna-daily-plan.js';
import { dailyIntake } from '../scraper/vienna-daily-intake.js';
import { centreSources } from '../scraper/centre-merchant-catalog.js';
import { runDiscovery } from './discover-vienna-merchants.mjs';

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const write=(file,data)=>{
  fs.writeFileSync(file+'.tmp',JSON.stringify(data)+'\n',{flag:'wx'});
  fs.renameSync(file+'.tmp',file);
};
const pendingPath='docs/deals-pending-vienna-websites.json';

export function preflight(read,now) {
  const directory=read('reviews/vienna-merchant-directory.json');
  if (!directory.merchants?.length || !(Date.parse(directory.generatedAt)<=+now)
    || !(Date.parse(directory.generatedAt)>=+now-45*86400000)
    || !Array.isArray(read('docs/deal-moderation.json').blockedUrls)
    || !Array.isArray(read('docs/instagram-merchant-registry.json').accounts)
    || !read('docs/power-scraper-report.json').sources?.length
    || !read('source-state/vienna-search-checks.json').entries)
    throw Error('Vienna directory or source restrictions unavailable');
  for(const name of ['website','offer']) {
    const cache=read('reviews/vienna-merchant-'+name+'-state.json');
    if(!cache || typeof cache!=='object' || Array.isArray(cache) || !Object.keys(cache).length)
      throw Error('Vienna website policy state unavailable');
  }
}

function publish(data,claim=false) {
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'vienna-web-'));
  const output=path.join(tmp,'receipt');
  const message=(claim?'Reserve':'Record')+' Vienna daily website slot '+data.lastSlot+' [skip ci]';
  try {
    write(dailyPath,data);
    execFileSync(process.execPath,['scripts/commit-generated.mjs','--vienna-daily-only',
      '--message',message,'--files',dailyPath],{env:{...process.env,GITHUB_OUTPUT:output},stdio:'inherit'});
    const receipt=/^published_commit=([a-f0-9]{40})$/m.exec(fs.readFileSync(output,'utf8'))?.[1];
    if(!receipt) throw Error('Missing publication receipt');
    if(claim) {
      // The publisher builds a separate tree. Carry only the exact, confirmed
      // reservation forward as the local base for the final conditional write.
      const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
      if(git('rev-parse',receipt+':'+dailyPath)!==git('hash-object',dailyPath))
        throw Error('Unexpected published reservation');
      git('-c','user.name=github-actions[bot]','-c','user.email=41898282+github-actions[bot]@users.noreply.github.com',
        'commit','--only','-m',message,'--',dailyPath);
    }
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
}

export function stageIntake(read,now) {
  const pending=read(pendingPath);
  const deals=dailyIntake({pending:pending.deals,daily:read(dailyPath),now,read});
  return {...pending,deals};
}

async function main(mode) {
  if(process.argv.length!==3 || !['--stage','--run','--plan'].includes(mode)) throw Error('Choose a Vienna website operation');
  const now=new Date();
  const env=process.env;
  const live=env.GITHUB_ACTIONS==='true' && env.GITHUB_REF==='refs/heads/main';
  if(mode==='--stage') {
    if(!live || env.GITHUB_WORKFLOW!=='Central Deal Dispatch' || env.COMMUNITY_ONLY_DISPATCH==='true')
      throw Error('Only the regular Central queue may stage Vienna candidates');
    const pending=stageIntake(read,now);
    // Runner-local overlay for the ordinary pending-file reader, never pushed.
    write(pendingPath,pending);
    console.log('Vienna pending for normal checks:',pending.deals.length);
    return;
  }
  if(mode==='--run' && (!live || env.GITHUB_WORKFLOW!=='Vienna Daily Websites'
    || !['schedule','workflow_dispatch'].includes(env.GITHUB_EVENT_NAME))) throw Error('Daily runner required');
  preflight(read,now);
  const ledger=read(dailyPath);
  const result=await runDiscovery({read,centreSources:centreSources(),
    daily:{ledger,preview:mode==='--plan',checkpoint:data=>publish(data,true)}});
  if(mode==='--run' && result!==ledger) publish(result);
  console.log('Vienna daily summary',JSON.stringify(result.report));
  if(mode==='--run' && env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY,'## Vienna daily websites\n\n    '+JSON.stringify(result.report)+'\n');
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main(process.argv[2]).catch(error=>{console.error(error.message);process.exitCode=1;});
}
