import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dailyPath, dailyCompletion, recordDailyCompletion, recoverDailyCompletion } from '../scraper/vienna-daily-plan.js';
import { openCollectorState, discoveryVersion } from '../scraper/discovery-collector-state.js';
import { discoveryCandidateHash } from '../scraper/discovery-work-handoff.js';
import { dailyIntake } from '../scraper/vienna-daily-intake.js';
import { centreSources } from '../scraper/centre-merchant-catalog.js';
import { runDiscovery } from './discover-vienna-merchants.mjs';
import { runnerAllowed } from './vienna-daily-trigger.mjs';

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

export function stageIntake(read,now,work) {
  const pending=read(pendingPath);
  const expected=new Set((work?.outgoing()||[]).map(row=>discoveryCandidateHash(row.deal)));
  const deals=dailyIntake({pending:pending.deals,daily:read(dailyPath),now,read,
    awaitingDelivery:deal=>expected.has(discoveryCandidateHash(deal))});
  return {...pending,totalDeals:deals.length,deals};
}

export function registerDailyPage(work,task,row) {
  const deals=[...(row.deals||[]),...(row.homepageDeals||[]),...(row.cityCards||[]),...(row.retailDeals||[])];
  const offers=new Map(deals.map(deal=>[discoveryCandidateHash(deal),deal]));
  const version=[row.status,row.offerHash,row.dailyCache?.bodyHash,row.failureKind,row.httpStatus,
    [...offers.keys()].sort(),row.rejected,row.offerUrls,row.handles];
  const key='page:'+task.url;
  const item={url:task.url,status:row.status,checkedAt:row.checkedAt,offerHash:row.offerHash,
    evidence:row.rejected,offers:[...offers.keys()]};
  const parent=work.receive(key,item,version);
  if(!parent) return;
  if(row.status!=='ok') {
    work.defer(parent,row.failureKind||'page-unavailable');
    return;
  }
  for(const old of work.pending()) {
    if(old!==parent && old.key===key && old.item.status==='deferred') work.close(old,'later-page-received',true);
  }
  if(!offers.size) {
    work.close(parent,task.sitemap?'sitemap-processed':'no-verified-offer');
    return;
  }
  const children=[...offers].sort(([a],[b])=>a.localeCompare(b)).map(([hash,deal])=>({
    key:key+'#'+hash,item:{deal},material:[hash,deal.evidence?.contentHash],
  }));
  const parts=work.split(parent,children);
  for(const child of parts) if(child && !child.parked) work.stage(child,child.item.deal);
}

async function main(mode) {
  if(process.argv.length!==3 || !['--stage','--run','--plan'].includes(mode)) throw Error('Choose a Vienna website operation');
  const now=new Date();
  const env=process.env;
  const work=mode==='--plan'?null:openCollectorState('vienna-websites',{now});
  const live=env.GITHUB_ACTIONS==='true' && env.GITHUB_REF==='refs/heads/main';
  if(mode==='--stage') {
    if(!live || env.GITHUB_WORKFLOW!=='Central Deal Dispatch' || env.COMMUNITY_ONLY_DISPATCH==='true')
      throw Error('Only the regular Central queue may stage Vienna candidates');
    const pending=stageIntake(read,now,work);
    // Runner-local overlay for the ordinary pending-file reader, never pushed.
    write(pendingPath,pending);
    console.log('Vienna pending for normal checks:',pending.deals.length);
    return;
  }
  if(mode==='--run' && !runnerAllowed(env)) throw Error('Daily runner required');
  preflight(read,now);
  const original=read(dailyPath);
  const ledger=work ? recoverDailyCompletion(original,work.store.completion,now) : original;
  let claimed=false;
  const result=await runDiscovery({read,centreSources:centreSources(),
    daily:{ledger,city:true,preview:mode==='--plan',checkpoint:data=>{
      publish(data,true);
      claimed=true;
      work.store.completion=dailyCompletion(data);
    },record:(task,row,policies,count)=>{
      recordDailyCompletion(work.store.completion,task,row,policies);
      registerDailyPage(work,task,row);
      if(count%32===0) work.checkpoint();
    }}});
  if(mode==='--run' && result!==original) {
    if(claimed) {
      result.report.completion={slot:result.lastSlot,recorded:Object.keys(work.store.completion.completed).length,
        digest:discoveryVersion(work.store.completion)};
      result.report.processing=work.checkpoint();
    }
    publish(result);
  }
  console.log('Vienna daily summary',JSON.stringify(result.report));
  if(mode==='--run' && env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY,'## Vienna daily websites\n\n    '+JSON.stringify(result.report)+'\n');
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  main(process.argv[2]).catch(error=>{console.error(error.message);process.exitCode=1;});
}
