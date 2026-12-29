import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {discoveryProcessingSummary,followUpAction,buildDiscoveryProcessingReport} from './discovery-work.mjs';
import {checkRelease,deploymentWindow} from './guard-discovery-deploy.mjs';
import {retryableDiscoveryRead} from './discovery-work-publish.mjs';
import {mediaDownloadsToday} from '../scraper/instagram-media-worker.js';
import {linkedMerchantPages} from '../scraper/vienna-daily-media.js';
import {collectorState} from '../scraper/discovery-collector-state.js';
import {discoveryReceiptKey,saveDiscoveryState} from '../scraper/discovery-work-state.js';
import {reconcileCurrentInstagramCards,makeCandidate,knownInstagramPosts,registerInstagramInputs} from '../scraper/instagram-ai-agent.js';

const now=new Date('2026-12-29T04:30:00Z');
const iso=now.toISOString(),past=new Date(+now-86400000).toISOString();
const post='https://www.instagram.com/p/Example18117/';
const receipt=''+(+now/1000-1400)+'.300001';
function imported(live=true,extra={},fields={}){
  const d={id:'mock',title:'Kaffeeaktion',description:'Gratis Keks',url:post,slackTs:receipt,
    ...(live?{pipelineLifecycle:{manualDecision:'approved'}}:{}),...extra};
  const item={...makeCandidate({url:post,source:live?'deals':'all',sourceDeal:d,title:d.title,snippet:d.description}),...fields};
  const corpus=live?{live:[d]}:{pending:[d]};
  const w=collectorState('instagram-ai',null,{now});
  registerInstagramInputs(w,[item],knownInstagramPosts(corpus,now));
  return {w,corpus};
}
for(const live of [true,false])test('repeated internal card only, no Slack credit or new approval '+live,()=>{
  const {w,corpus}=imported(live);
  assert.equal(reconcileCurrentInstagramCards(w,corpus,now).exact,1);
  assert.equal(w.pending().length,1);
  assert.equal(reconcileCurrentInstagramCards(w,corpus,now,true).merged,1);
  assert.equal(reconcileCurrentInstagramCards(w,corpus,now,true).merged,0);
  assert.deepEqual(w.store.receipts,{});
  assert.equal(w.checkpoint().merged,1);
});
test('mixed evidence, submissions and changed prices never close by URL',()=>{
  for(const [extra,field] of [[{submissionId:'3'}],[{isBusiness:true}],[{slackTs:'invalid'}],[{},{source:'deals, all'}],[{},{preview:{caption:'offer'}}]]) {
    const {w,corpus}=imported(true,extra,field);
    assert.equal(reconcileCurrentInstagramCards(w,corpus,now,true).merged,0);
  }
  for(const change of [({w})=>w.pending()[0].model={status:'submitted'},({corpus})=>corpus.live[0].price=2,
    ({corpus})=>corpus.live[0].conditions='members',({corpus})=>corpus.live[0].address='Wien',
    ({corpus})=>corpus.live.push({...corpus.live[0]})]){
    const f=imported();change(f);assert.equal(reconcileCurrentInstagramCards(f.w,f.corpus,now,true).merged,0);
  }
});
test('each active version has exactly one fixed action and age; holds take precedence',()=>{
  const w=collectorState('instagram-ai',null,{now});
  for(const k of ['web-access-paused','already-live','unknown-sensitive','model-receipt-pending','version-changed']){
    const r=w.receive(k,{caption:'private'});r.firstSeenAt=past;w.defer(r,k);
    if(k==='web-access-paused')r.webRetryAt='2026-12-31T12:00:00Z';
  }
  w.checkpoint();
  const r=discoveryProcessingSummary('instagram-ai',w.store,now);
  assert.equal(r.counts.openOperational,4);
  assert.equal(Object.values(r.actions).reduce((n,a)=>n+a.over24h,0),4);
  assert.equal(r.actions.resumeAfterAccessHold.waitingUntil,1);
  assert.equal(r.actions.resumeAfterAccessHold.earliestRetry,'2026-12-31T12:00:00.000Z');
  assert.equal(followUpAction('meta-instagram',{kind:'ad',reason:'missing-vienna-evidence'}),'confirmViennaRedemption');
  assert.equal(followUpAction('meta-instagram',{kind:'ad'},true),'confirmModelResponse');
  assert.ok(!JSON.stringify(r).includes('sensitive'));
});
test('daily report separates decisions, merged versions, deliveries and actual Slack timestamps',t=>{
  const root=mkdtempSync(join(tmpdir(),'daily-q-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const key=randomBytes(32).toString('hex'),opts={key,root,now,expected:['instagram-ai']};
  const w=collectorState('instagram-ai',null,{now});
  for(const k of ['a','b','c']){const r=w.receive(k,{title:'private'});if(k!=='c')w.close(r,'fixture',k==='a');}
  w.checkpoint();
  for(const k of ['d','e'])w.store.receipts[discoveryReceiptKey(k,'a')]={key:k,version:'a',at:iso,firstSeenAt:iso,stage:'slack-delivered',slackTs:receipt,candidateHash:'b'.repeat(64)};
  saveDiscoveryState('instagram-ai',w.store,opts);
  const a=buildDiscoveryProcessingReport(opts).qualityToday;
  assert.equal(a.distinctSlackCardsWithReceipt,1);assert.equal(a.intakeToday.newVersions,5);
  assert.equal(a.intakeToday.merged,1);assert.equal(a.intakeToday.finalDecisions,1);
  assert.equal(a.intakeToday.delivered,2);assert.equal(a.intakeToday.unresolved,1);
  assert.equal(a.media.originalDownloads,null);
  writeFileSync(join(root,'source-state/instagram-media-report.json'),JSON.stringify({version:1,finishedAt:iso,
    originalsToday:{day:'2026-12-29',workerRuns:2,originalDownloads:7,secret:'secret'}}));
  const b=buildDiscoveryProcessingReport(opts).qualityToday;
  assert.equal(b.media.originalDownloads,7);assert.ok(!JSON.stringify(b).includes('secret'));
});
test('media counters roll at Vienna midnight; no double counting or preview inference',()=>{
  const prior={version:1,finishedAt:'2026-12-28T23:10:00Z',runId:'12',
    originalsToday:{day:'2026-12-29',workerRuns:1,originalDownloads:7}};
  assert.equal(mediaDownloadsToday(prior,iso,'13',4).originalDownloads,11);
  assert.equal(mediaDownloadsToday(prior,iso,'12',4).originalDownloads,7);
  assert.equal(mediaDownloadsToday(prior,'2026-12-29T23:10:00Z','14',4).originalDownloads,4);
  assert.equal(mediaDownloadsToday(prior,iso,'13',null),undefined);
});
test('stored evidence supplies opaque hints only; no outside URLs, secrets or stale claims',()=>{
  const url='https://wiener-kaffee.example/aktionen';
  const w=collectorState('meta-instagram',null,{now});
  for (const [i,u] of [url,url+'?token=a','https://www.westfield.com/aktionen','https://instagram.com/p/abc/','https://user:pass@merchant.at/promo','https://example.com/old'].entries()){
    const r=w.receive('row'+i,{ad_creative_bodies:['Link '+u]});
    if(i===5)r.firstSeenAt='2020-01-01T00:00:00Z';
  }
  w.checkpoint();
  assert.deepEqual([...linkedMerchantPages([w.store],now)],[createHash('sha256').update(url).digest('hex')]);
});
const repo='ataalla24-ux/deal-finder',parent='a'.repeat(40),sha='b'.repeat(40);
const run={id:1,path:'.github/workflows/test.yml',created_at:past,head_branch:'main',repository:{full_name:repo},status:'completed'};
const recent={total_count:1,workflow_runs:[run]},empty={total_count:0,workflow_runs:[]};
test('fail closed when main moved, jobs active, unknown or incomplete',()=>{
  const a={recent,active:empty,parent,remote:parent};
  assert.ok(deploymentWindow(a).clear);
  for(const status of ['in_progress','queued','waiting'])assert.equal(deploymentWindow({...a,active:{total_count:1,workflow_runs:[{...run,status}]}}).clear,false);
  for(const delta of [{active:recent.workflow_runs},{active:{...empty,total_count:2}},{remote:sha},{recent:empty}])
    assert.throws(()=>deploymentWindow({...a,...delta}));
});
test('release uses exact reviewed SHA and never force-pushes',()=>{
  const calls=[];
  const shell=(cmd,args)=>{
    calls.push([cmd,...args]);
    if(cmd==='git')return args[0]==='show'?parent:'https://github.com/'+repo+'.git';
    return JSON.stringify(args[1].includes('git/ref/')?{object:{sha:parent}}:args[1].includes('status=')?empty:recent);
  };
  assert.ok(checkRelease(sha,true,shell).published);
  assert.deepEqual(calls.at(-1),['git','push','origin',sha+':refs/heads/main']);
});
test('only an exact transient main read qualifies, no credential/rate-limit or write replay',()=>{
  const args=['fetch','--no-tags','origin','refs/heads/main:refs/remotes/origin/main'];
  const r={status:128,stderr:'error: RPC failed; HTTP 502 curl 22'};
  assert.equal(retryableDiscoveryRead(args,r),true);
  assert.equal(retryableDiscoveryRead(['push',...args.slice(1)],r),false);
  for(const reason of ['Retry-After: 70','HTTP 401','HTTP 403','HTTP 429','rate limit'])
    assert.equal(retryableDiscoveryRead(args,{...r,stderr:r.stderr+'\n'+reason}),false);
});

import {validateTransition,compareRecovery} from './recover-discovery-evidence.mjs';
test('only media metadata on a selected current website version may change',()=>{
  const w=collectorState('vienna-websites',null,{now});
  const a=w.receive('x',{foo:1}),b=w.receive('y',{foo:2});
  w.checkpoint();
  const fresh=()=>structuredClone(w.store);
  const next=fresh();
  next.queue[0].mediaInspection={version:1,signals:0};
  assert.equal(validateTransition(w.store,next,[a],now),0);
  assert.throws(()=>validateTransition(w.store,next,[b],now));
  assert.throws(()=>validateTransition(w.store,next,[{...a,key:'other'}],now));
  assert.throws(()=>validateTransition(w.store,next,[a,a],now));
  for (const edit of [n=>n.receipts.x={},n=>n.queue[0].item.url='new',
    n=>n.queue[0].parked=true,n=>n.queue.pop(),n=>n.queue[1].reason='version-changed']){
    const n=fresh();edit(n);
    assert.throws(()=>validateTransition(w.store,n,[a],now));
  }
});
test('recovery distinguishes new versions and ignores parked entries',()=>{
  const w=collectorState('vienna-websites',null,{now});
  w.receive('x',{foo:1});w.checkpoint();
  const before=structuredClone(w.store);
  w.receive('y',{foo:2});w.checkpoint();
  const {stats,rows}=compareRecovery(w.store,before,now);
  assert.deepEqual(stats,{before:1,matched:1,newActive:1,priorMoved:0});
  assert.equal(rows[0].key,'x');
  const parked=structuredClone(w.store);parked.queue[0].parked=true;
  assert.throws(()=>validateTransition(parked,structuredClone(parked),[parked.queue[0]],now));
});

import {slackReviewActivity} from './discovery-work.mjs';
import {mkdirSync,symlinkSync} from 'node:fs';
test('observed review messages stay separate from authenticated source receipts',t=>{
  const root=mkdtempSync(join(tmpdir(),'slack-activity-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const docs=join(root,'docs'),file=join(docs,'deal-review-feedback.json');
  mkdirSync(docs);
  const ts=delta=>String(+now/1000+delta)+'.100100';
  const event=delta=>({key:'slack:'+ts(delta),slackTs:ts(delta),dealId:'private-id',
    slackSentAt:new Date(+now+1000*delta).toISOString()});
  const social={...event(-350),postKey:'instagram:private',key:'instagram:private'};
  const write=o=>writeFileSync(file,JSON.stringify({version:1,updatedAt:iso,...o}));
  assert.equal(slackReviewActivity(root,now).distinctCards,null);
  write({events:[social,social,event(-260),event(-86400),event(3),
    {...event(-5),key:'mismatch'},{...event(-70),slackSentAt:past},
    {...event(-4),slackTs:'secret'},null]});
  const set=new Set([social.slackTs,ts(-44)]);
  assert.deepEqual(slackReviewActivity(root,now,set),{status:'recorded',distinctCards:2,alsoReceipted:1});
  assert.equal(set.size,2);
  const report=buildDiscoveryProcessingReport({root,now,expected:[]});
  assert.equal(report.qualityToday.slackReviewLog.distinctCards,2);
  assert.equal(report.qualityToday.distinctSlackCardsWithReceipt,0);
  assert.equal(report.totals.delivered,0);
  assert.ok(!JSON.stringify(report).includes('private-id'));
  for(const change of [{events:null},{version:2,events:[]},{updatedAt:'bad',events:[]}]){
    write(change);assert.equal(slackReviewActivity(root,now).status,'unknown');
  }
  write({events:[]});
  assert.equal(slackReviewActivity(root,now).distinctCards,0);
  const link=join(root,'copy');mkdirSync(link);symlinkSync(docs,join(link,'docs'));
  assert.equal(slackReviewActivity(link,now).status,'unknown');
});
