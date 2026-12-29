import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {collectorState} from '../scraper/discovery-collector-state.js';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {powerDiscoveryWork} from '../scraper/power-discovery-work.js';
import {recoverPending} from './recover-power-pending.mjs';

function example() {
  const run={path:'.github/workflows/power-scraper.yml',event:'workflow_dispatch',head_branch:'main',run_attempt:1,conclusion:'failure'};
  const jobs=[{name:'scrape-power',conclusion:'failure',run_attempt:1,steps:[
    {name:'Run Power Scraper',started_at:'2026-12-29T22:41:43Z',completed_at:'2026-12-29T22:43:26Z',conclusion:'success'},
    {name:'Persist encrypted discovery checkpoints',conclusion:'success'},
    {name:'Commit pending power deals',conclusion:'failure'}]}];
  const source={name:'Bakery',url:'https://example.test/offers'};
  const pending={source:'power-scraper-v5',lastUpdated:'2026-12-29T14:43:18Z',totalDeals:1,deals:[{id:'p0',title:'Older offer',url:source.url}]};
  const report={finishedAt:pending.lastUpdated,sources:[{source:source.name,status:'ok'}]};
  const stamp=new Date('2026-12-29T22:41:52.350Z');
  let state;
  const work=powerDiscoveryWork({state:collectorState('power',null,{now:stamp,save:x=>{state=structuredClone(x);}}),now:stamp});
  const observation=work.received({url:source.url,source,response:{status:200,html:'not for delivery'}});
  work.processed({observation,status:'parsed',deals:[{id:'p1',title:'Free coffee',url:source.url,discoveredAt:stamp.toISOString()}]});
  return {state,run,jobs,sources:[source],pending,report,now:new Date('2026-12-29T23:15:00Z')};
}
test('Power publication replay is additive, idempotent and preserves source clocks and evidence',()=>{
  const input=example(),before=structuredClone(input);
  const {pending,counts}=recoverPending(input);
  assert.deepEqual(counts,{inWindow:1,eligible:1,added:1,previous:1,total:2});
  assert.deepEqual(input,before);
  assert.deepEqual(pending.deals[0],input.pending.deals[0]);
  assert.deepEqual(pending.deals[1],input.state.outbox[0].item.deal);
  assert.equal(pending.lastUpdated,input.pending.lastUpdated);
  assert.doesNotMatch(JSON.stringify(pending),/not for delivery|_discoveryWork|snapshot/);
  assert.deepEqual(recoverPending({...input,pending}).pending,pending);
});
test('Recovery needs a completed scan and successful checkpoint followed by a failed commit on main',()=>{
  for(const mutate of [
    x=>x.run.path='other.yml',x=>x.run.head_branch='test',x=>x.run.run_attempt++,
    x=>x.run.conclusion='success',x=>x.run.event='pull_request',
    x=>x.jobs[0].steps[0].conclusion='failure',x=>x.jobs[0].steps[1].conclusion='failure',
    x=>x.jobs[0].steps[2].conclusion='success',x=>x.jobs=[],
    x=>x.now=new Date('2026-12-30T22:41:43Z'),x=>x.report.finishedAt=x.now.toISOString(),
    x=>x.pending.lastUpdated=x.now.toISOString(),x=>x.state=null,x=>x.pending.totalDeals=0
  ]) {const x=example();mutate(x);assert.throws(()=>recoverPending(x));}
});
test('Recovery cannot requeue another scan, held, delivered, altered or unverifiable candidates',()=>{
  for(const mutate of [
    (x,r)=>r.item.snapshot.readAt=x.now.toISOString(),(x,r)=>r.item.snapshot.readAt='2026-12-29T22:40:00Z',
    (x,r)=>r.item.snapshot.truncated=true,(x,r)=>r.item.snapshot.httpStatus=429,
    (x,r)=>r.item.snapshot.url='https://other.test/',(x,r)=>r.parent.key='other',
    (x,r)=>r.deal.title='unconfirmed',(x,r)=>r.deal.slackTs='100.000000',
    (x,r)=>x.state.receipts[discoveryReceiptKey(r.key,r.version)]={stage:'slack-delivered'},
    x=>x.report.sources[0].status='deferred',x=>x.sources[0].cashbackCampaigns=true,
    x=>x.report.sources[0].operationalStatus='paused',x=>x.pending.deals[0].id='p1'
  ]) {const x=example();mutate(x,x.state.outbox[0]);assert.equal(recoverPending(x).counts.added,0);}
});
test('Recovery job cannot request provider pages or send Slack messages',()=>{
  const workflow=name=>fs.readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
  const scan=workflow('power-scraper'),recovery=workflow('power-pending-recovery');
  assert.doesNotMatch(scan,/recover-pending|recover_failed_run_id/);
  assert.match(scan,/needs.source-admission.outputs.allowed == 'true'/);
  for(const file of [scan,recovery]) assert.match(file,/^  group: power-scraper$/m);
  assert.match(recovery,/github.event_name == 'workflow_dispatch'.+refs\/heads\/main/);
  assert.match(recovery,/node scripts\/recover-power-pending.mjs/);
  assert.doesNotMatch(recovery,/schedule:|claim-scheduled-source|node scraper\/power-scraper|slack-notify|SLACK_|COMMUNITY_SYNC_TOKEN/);
  assert.match(workflow('daily-digest'),/      - "Power Pending Recovery"/);
});
