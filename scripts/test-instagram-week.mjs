import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { instagramWeek, instant, day } from '../scraper/instagram-week-metrics.js';
import { reportInstagramWeek } from './report-instagram-week.mjs';

const start=instant('2026-12-17T17:00:00+01:00');
const at=offset=>new Date(start+offset).toISOString();
const id='18162029128518334', hash=createHash('sha256').update(id).digest('hex');
const name='secret_handle', code='ABCD1234567', url='https://www.instagram.com/reel/'+code+'/';
const proof={
  key:'instagram:'+code,postKey:'instagram:'+code,dealId:'meta-ig-'+id,url,source:'Instagram',
  originSource:'Meta Instagram Business Discovery',slackTs:String((start+20000)/1000)+'.201300',
  slackSentAt:at(20000),decidedAt:at(70000),decisionSource:'reaction-scan',decision:'approved',publicationStatus:'published',
};
function report(offset=0,run='100'){
  return {
    source:'meta-instagram',generatedAt:at(offset),finishedAt:at(offset+19000),status:'ok',
    runProvenance:{repository:'ataalla24-ux/deal-finder',runId:run,runAttempt:'1'},
    sources:{instagramGraph:{
      coverage:[{source:'@'+name,pages:1},{source:'@cache',pages:1,cacheHit:true}],
      newUniqueAccepted:1,newUniqueDealIds:[proof.dealId],
      mediaEvidence:{analyzed:1,aiCalls:1,ocrReused:0,backlogExpired:1,
        audit:{analyzedIds:[hash],aiCallIds:[hash],contentReusedIds:[],ocrReusedIds:[],expiredIds:['b'.repeat(64)],
          retryDeferred:2,expiredUnattempted:1}},
    }},
    candidateAudit:[{id,url,status:'collector-accepted',sourceType:'account',text:'private fixture'}],
  };
}
function run(reports=[report()],overrides={}){
  return instagramWeek({start,asOf:start+8*day,reports,feedback:{version:1,updatedAt:at(81000),events:[proof]},
    feed:{lastUpdated:at(90000),deals:[{id:proof.dealId,url,slackTs:proof.slackTs,originSource:proof.originSource,
      pipelineLifecycle:{stage:'published',slackSentAt:at(20000),manualDecision:'approved',manualDecisionAt:at(50000),publishedAt:at(70000)}}]},
    after:{updatedAt:at(0),mediaBacklog:[{item:{id},mediaLastAttemptAt:''}]},...overrides});
}
const event=e=>({feedback:{version:1,updatedAt:at(81000),events:[{...proof,...e}]}});
test('seven half-open days, repeated reports and post-level overlap without personal identifiers',()=>{
  const r=run([report(-1,'11'),report(),report(),report(day,'101'),report(7*day,'102')],
    {after:{updatedAt:at(day),mediaBacklog:[{item:{id},mediaLastAttemptAt:''}]}});
  assert.equal(r.window.start,'2026-12-17T16:00:00.000Z');
  assert.equal(r.window.elapsed,true);
  assert.equal(r.days.length,7);
  assert.equal(r.totals.runs,2);
  assert.equal(r.evidence.duplicate,1);
  assert.equal(r.totals.media.aiCalls,2);
  assert.equal(r.totals.media.uniqueAi,1);
  assert.equal(r.totals.media.uniqueAnalyzed,1);
  assert.equal(r.totals.media.uniqueExpired,1);
  assert.equal(r.totals.media.retryDeferred,4);
  assert.equal(r.totals.candidates.new,1);
  assert.equal(r.days[0].candidates.bySource.account.live,1);
  assert.equal(r.days[1].candidates.new,0);
  assert.equal(r.totals.candidates.byMedia.uniqueAi.published,1);
  assert.equal(r.totals.candidates.byMedia.uniqueAiReused.new,0);
  assert.equal(r.backlog.after.unattempted,1);
  for(const s of [name,code,id,hash,proof.slackTs,'private fixture'])assert(!JSON.stringify(r).includes(s));
});
test('older reports keep step counters and expose missing audit samples',()=>{
  const r=report();
  delete r.sources.instagramGraph.mediaEvidence.audit;
  const {totals,evidence}=run([r,null,{}]);
  assert.equal(totals.media.uniqueAnalyzed,null);
  assert.equal(totals.media.analyzed,1);
  assert.equal(totals.candidates.byMedia.uniqueAi,null);
  assert.equal(evidence.missingAuditRuns,1);
  assert.equal(evidence.invalid,1);
  assert.equal(evidence.unreadable,1);
});
test('wrong evidence, same post alias, malformed audit and wrong host are not credited',()=>{
  for (const patch of [{status:'rejected'},{id:12345},{sourceType:'ad'},{url:url.replace('instagram','example')}]){
    const r=report();
    Object.assign(r.candidateAudit[0],patch);
    assert.equal(run([r]).totals.candidates.new,0);
  }
  const a=report(), b=report(day,'3');
  b.candidateAudit[0].url=url.replace(code,'OtherGuide');
  assert.equal(run([a,b]).totals.candidates.new,0);
  b.candidateAudit[0].url=url;
  b.candidateAudit[0].id='18222222777771111';
  b.sources.instagramGraph.newUniqueDealIds=['meta-ig-'+b.candidateAudit[0].id];
  assert.equal(run([a,b]).totals.candidates.new,0);
  a.sources.instagramGraph.mediaEvidence.audit.aiCallIds=[id];
  assert.equal(run([a]).totals.media.uniqueAi,null);
});
test('only canonical Slack receipt and supported decision can earn a result',()=>{
  for (const patch of [{postKey:'instagram:other'},{url:'http://evil.example'},{dealId:'meta-ig-10000000000'},
    {slackTs:'broken'},{slackSentAt:at(-1)},{originSource:'Meta Ad Library API'},{key:'slack:'+proof.slackTs}]) {
    assert.equal(run(undefined,event(patch)).totals.candidates.delivered,0);
  }
  const duplicate={feedback:{version:1,updatedAt:at(81000),events:[proof,proof]}};
  assert.equal(run(undefined,duplicate).totals.candidates.delivered,0);
  for (const patch of [{decision:'rejected'},{decisionSource:'auto'},{decidedAt:at(81001)},{decidedAt:at(0)}]){
    const c=run(undefined,event(patch)).totals.candidates;
    assert.equal(c.approved,0); assert.equal(c.live,0);
  }
  const c=run(undefined,event({publicationStatus:'validator-blocked'})).totals.candidates;
  assert.equal(c.delivered,1);assert.equal(c.approved,1);assert.equal(c.published,0);assert.equal(c.live,0);
});
test('late decisions, unavailable stores, removed deals and pending decisions are separate',()=>{
  const pending=run(undefined,event({decision:'',decidedAt:'',publicationStatus:'pending'}));
  assert.equal(pending.totals.candidates.pending,1);
  assert.equal(pending.totals.candidates.approved,0);
  const c=run(undefined,{feed:{deals:[],lastUpdated:at(day)}}).totals.candidates;
  assert.equal(c.published,1); assert.equal(c.live,0);
  assert.equal(run(undefined,{feed:null}).totals.candidates.live,null);
  assert.equal(run(undefined,{feedback:null}).totals.candidates.delivered,null);
  const late=run(undefined,{feedback:{events:[{...proof,decidedAt:at(7*day)}],version:1,updatedAt:at(7*day+1)}});
  assert.equal(late.totals.candidates.approved,0);
  const early=run(undefined,{asOf:start+1000});
  assert.equal(early.totals.runs,0);assert.equal(early.window.elapsed,false);
});
test('strict timestamps and ref arguments reject local-time ambiguity and Git options',()=>{
  for (const s of ['invalid','2026-02-31T12:00:00Z','2026-12-17','2026-12-17T12:00:00'])
    assert.ok(Number.isNaN(instant(s)));
  for (const name of ['--all','foo..bar','HEAD:data','@{-1}'])
    assert.throws(()=>reportInstagramWeek(['--start',at(0),'--ref='+name],{now:start}),/Invalid/);
});
test('later treatments are not credited for a prior candidate and mismatched state does not establish backlog',()=>{
  const early=report(),later=report(day,'8');
  early.sources.instagramGraph.mediaEvidence.audit.aiCallIds=[];
  early.sources.instagramGraph.mediaEvidence.aiCalls=0;
  const r=run([early,later]);
  assert.equal(r.totals.media.uniqueAi,1);
  assert.equal(r.totals.candidates.byMedia.uniqueAi.new,0);
  assert.equal(r.evidence.backlogMismatch,true);
  assert.equal(r.backlog.after,null);
  const mismatch=report();
  mismatch.sources.instagramGraph.mediaEvidence.audit.analyzedIds=[];
  assert.equal(run([mismatch]).evidence.invalidAudit,1);
  assert.equal(run([mismatch]).totals.media.uniqueAnalyzed,null);
});
test('a later Slack timestamp cannot earn an earlier decision, and no data is explicitly flagged',()=>{
  const slackTs=String((start+75000)/1000)+'.201300';
  assert.equal(run(undefined,event({slackTs})).totals.candidates.approved,0);
  assert.equal(run([]).evidence.observed,false);
  assert.equal(run([]).totals.media.aiCalls,null);
});

test('weekly AI counts separate text batches from individual IDs and count tokens only once',()=>{
  const legacy=report(), newer=report(day,'801');
  newer.mediaClassificationBudget={mode:'all-eligible',callsThisRun:3};
  Object.assign(newer.sources.instagramGraph.mediaEvidence,{
    downloadAttempts:240,inputTokens:110,outputTokens:20,totalModelCalls:3,
    textScreen:{calls:2,reviewed:19,reused:4,unsure:8,potential:10,irrelevant:1,
      inputTokens:100,outputTokens:16,private:'private fixture'},
  });
  const result=run([legacy,newer,newer]);
  assert.equal(result.evidence.invalidAudit,0);
  assert.equal(result.totals.media.uniqueAi,1);
  assert.equal(result.totals.media.aiCalls,2);
  assert.equal(result.totals.media.totalModelCalls,4);
  assert.equal(result.days[0].media.textCalls,null);
  assert.equal(result.days[1].media.totalModelCalls,3);
  assert.equal(result.totals.media.textCalls,2);
  assert.equal(result.totals.media.textReviewed,19);
  assert.equal(result.totals.media.textReused,4);
  assert.equal(result.totals.media.inputTokens,110);
  assert.equal(result.totals.media.outputTokens,20);
  assert.doesNotMatch(JSON.stringify(result),/private fixture/);
});

test('step summary validates all-eligible batches, keeps old reports and excludes private values', async t=>{
  const {mkdtemp,mkdir,copyFile,symlink,writeFile,readFile,rm}=await import('node:fs/promises');
  const {spawnSync}=await import('node:child_process');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {fileURLToPath}=await import('node:url');
  const root=await mkdtemp(join(tmpdir(),'ig-summary-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'scripts'));await mkdir(join(root,'docs'));
  const cli=join(root,'scripts/verify-meta-instagram-report.mjs');
  await copyFile(new URL('./verify-meta-instagram-report.mjs',import.meta.url),cli);
  await symlink(fileURLToPath(new URL('../scraper/',import.meta.url)),join(root,'scraper'),'dir');
  const summary=join(root,'summary');
  const invoke=async data=>{
    await writeFile(summary,'');
    await writeFile(join(root,'docs/meta-instagram-report.json'),JSON.stringify(data));
    const proc=spawnSync(process.execPath,[cli],{encoding:'utf8',env:{...process.env,GITHUB_STEP_SUMMARY:summary}});
    return {status:proc.status,stderr:proc.stderr,summary:await readFile(summary,'utf8')};
  };
  const entry={status:'ok',configured:{instagramGraph:true},totalDeals:0,
    sources:{instagramGraph:{fetched:0,errors:[],mediaEvidence:{aiCalls:1}}}};
  const legacy=await invoke(entry);
  assert.equal(legacy.status,0,legacy.stderr);
  assert.match(legacy.summary,/AI pacing/);
  entry.mediaClassificationBudget={mode:'all-eligible',callsThisRun:2,limitReason:'instagram-provider-limit-invalid',
    secretAmount:'private fixture'};
  const media=entry.sources.instagramGraph.mediaEvidence;
  Object.assign(media,{downloadAttempts:420,totalModelCalls:2,
    textScreen:{calls:1,reviewed:2,reused:1,potential:2,irrelevant:0,unsure:0,inputTokens:40,outputTokens:10},
    audit:{aiCallIds:['a'.repeat(64)],textScreenIds:['b'.repeat(64),'c'.repeat(64)]}});
  const pass=await invoke(entry);
  assert.equal(pass.status,0,pass.stderr);
  assert.match(pass.summary,/provider guard invalid/);
  assert.match(pass.summary,/2 total/);
  assert.doesNotMatch(pass.summary,/private fixture|AI pacing|[a-f0-9]{64}/);
  media.totalModelCalls=1;
  assert.equal((await invoke(entry)).status,1);
  media.totalModelCalls=2;
  media.audit.textScreenIds.pop();
  assert.equal((await invoke(entry)).status,1);
});
