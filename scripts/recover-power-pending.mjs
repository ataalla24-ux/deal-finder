// A failed *publication* may leave eligible candidates in Power's authenticated
// outbox. Recover only the failed collection interval, never private page text,
// spent receipts, new provider work or a replacement for a newer scan.
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {discoveryCandidateHash} from '../scraper/discovery-work-handoff.js';
import {loadDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {powerDiscoveryWork,powerRecoveryBlocks} from '../scraper/power-discovery-work.js';

const pendingFile='docs/deals-pending-power.json';
const maxAge=24*3600*1000;
export function publicationWindow(run,jobs,now=new Date()) {
  const job=jobs.find(j=>j.name==='scrape-power' && j.conclusion==='failure' && j.run_attempt===run.run_attempt);
  const step=name=>job?.steps?.find(s=>s.name===name);
  const scan=step('Run Power Scraper');
  const start=Date.parse(scan?.started_at),end=Date.parse(scan?.completed_at)+1000;
  if (run.path!=='.github/workflows/power-scraper.yml'||run.head_branch!=='main'||
      !['workflow_dispatch','schedule'].includes(run.event)||run.conclusion!=='failure'||
      scan?.conclusion!=='success'||step('Persist encrypted discovery checkpoints')?.conclusion!=='success'||
      step('Commit pending power deals')?.conclusion!=='failure'||
      !(start<end && end<=+now && +now-start<maxAge)) throw Error('Not a recent failed Power publication');
  return {start,end};
}

export function recoverPending({state,run,jobs,pending,report,sources,now=new Date()}) {
  const {start,end}=publicationWindow(run,jobs,now);
  if(state?.source!=='power'||!Array.isArray(state.outbox)||pending?.source!=='power-scraper-v5'||
     !Array.isArray(pending.deals)||pending.totalDeals!==pending.deals.length||
     !(Date.parse(pending.lastUpdated)<start && Date.parse(report.finishedAt)<start)||
     !Array.isArray(report.sources)) throw Error('Missing, inconsistent or superseded Power state');
  const rows=state.outbox.filter(row=>{
    const snapshot=row.item?.snapshot,stamp=Date.parse(snapshot?.readAt);
    const token=discoveryReceiptKey(row.key,row.version);
    if(!(stamp>=start&&stamp<end)||state.receipts?.[token]||state.decisions?.[token])return false;
    const deal=row.deal;
    return row.parent?.key===snapshot.url && row.key===snapshot.url+'#offer-'+discoveryCandidateHash(deal)
      && row.item.deal && discoveryCandidateHash(row.item.deal)===discoveryCandidateHash(deal)
      && deal.id && deal.url && deal.title && !deal.slackTs && !deal.submissionId;
  });
  const work=powerDiscoveryWork({state:{outgoing:()=>rows}});
  const allowed=work.recover(sources,now,{blockedSources:powerRecoveryBlocks(report.sources,now)});
  const ids=new Set(pending.deals.map(d=>d.id));
  const hashes=new Set(pending.deals.map(discoveryCandidateHash));
  const added=[];
  for(const deal of allowed) {
    const hash=discoveryCandidateHash(deal);
    if(ids.has(deal.id)||hashes.has(hash))continue;
    ids.add(deal.id);hashes.add(hash);added.push(deal);
  }
  // This is a union of approved collector *candidates*. No new freshness,
  // receipt or editorial approval is inferred from replay.
  const deals=[...pending.deals,...added];
  return {pending:{...pending,totalDeals:deals.length,deals},
    counts:{inWindow:rows.length,eligible:allowed.length,added:added.length,previous:pending.deals.length,total:deals.length}};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const id=process.env.FAILED_RUN_ID,repo=process.env.GITHUB_REPOSITORY;
  if(!/^[1-9]\d{0,15}$/.test(id)||repo!=='ataalla24-ux/deal-finder'||process.env.GITHUB_REF!=='refs/heads/main'
    ||process.env.GITHUB_EVENT_NAME!=='workflow_dispatch') throw Error('Invalid Power recovery request');
  const api=suffix=>JSON.parse(execFileSync('gh',['api','repos/'+repo+'/actions/runs/'+id+suffix],
    {encoding:'utf8',timeout:30000,env:{PATH:process.env.PATH,HOME:process.env.HOME,GH_TOKEN:process.env.GH_TOKEN}}));
  const run=api(''),jobs=api('/jobs').jobs;
  const {ACTIVE_SOURCES}=await import('../scraper/power-scraper.js');
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const result=recoverPending({run,jobs,state:loadDiscoveryState('power'),sources:ACTIVE_SOURCES,
    pending:read(pendingFile),report:read('docs/power-scraper-report.json')});
  if(result.counts.added) fs.writeFileSync(pendingFile,JSON.stringify(result.pending,null,2));
  console.log('Power recovery (no provider requests)',id,JSON.stringify(result.counts));
  fs.appendFileSync(process.env.GITHUB_OUTPUT,'added='+result.counts.added+'\n');
}
