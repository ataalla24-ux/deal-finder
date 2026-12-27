import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {instagramIntakeSafety,applyInstagramIntakeSafety,preserveFailedInstagramIntake} from '../scraper/instagram-intake-publication.js';
import {buildConfig,runMetaInstagramCollector,publicSavedScanRecovery} from '../scraper/meta-instagram-deals.js';
import {scanAdLibraryCoverage} from '../scraper/meta-ad-library-coverage.js';
import {hashtagProgress} from '../scraper/instagram-hashtag-recovery.js';
import {createHash} from 'node:crypto';
const now=new Date('2026-12-20T13:00:00Z');
const until='2026-12-20T19:00:00.000Z',short='2026-12-20T14:00:00.000Z';

test('the validated saved-scan receipt exposes only bounded aggregate recovery counts',()=>{
  const receipt={added:51,existing:1,registeredAt:now.toISOString(),rowsHash:'PRIVATE',item:{caption:'PRIVATE'}};
  assert.deepEqual(publicSavedScanRecovery(receipt,now),{sourceRun:'50631024839',added:51,existing:1,registeredAt:now.toISOString()});
  for(const changed of [{added:53},{added:-1},{existing:2},{registeredAt:until}])
    assert.equal(publicSavedScanRecovery({...receipt,...changed},now),null);
});

test('failed intake restores authoritative values but retains all actual usage and longer holds',()=>{
  const usage={at:now.toISOString(),calls:2};
  const previous={seenIds:{old:'old'},acceptedSeenIds:{old:'old'},mediaEvidence:{old:{ocrText:'original'}},
    mediaBacklog:[{item:{id:'12'},context:{sourceName:'original'}}],accountPerformance:{old:{lastRunAt:'old'}},
    mediaLlmUsage:[usage,usage],sourceFailures:{accounts:{cafe:{cooldownUntil:until,count:2}}},
    adLibraryFailure:{retryAt:until},accountRetryAfter:{cafe:until}};
  const current={seenIds:{new:'new'},acceptedSeenIds:{new:'new'},mediaBacklog:[],mediaEvidence:{},
    accountPerformance:{new:{lastRunAt:now.toISOString()}},mediaLlmUsage:[usage,{at:short,calls:1}],
    sourceFailures:{accounts:{cafe:{cooldownUntil:short},other:{cooldownUntil:short}}},
    adLibraryFailure:{retryAt:short},accountRetryAfter:{cafe:short},
    intakePublicationSafety:instagramIntakeSafety({backlog:[{item:{id:'12'},mediaRetry:{until,attempts:2}}],now})};
  const r=preserveFailedInstagramIntake({previous,current,now});
  for(const key of ['seenIds','acceptedSeenIds','mediaEvidence','accountPerformance'])assert.deepEqual(r[key],previous[key]);
  assert.equal(r.mediaBacklog[0].context.sourceName,'original');assert.equal(r.mediaBacklog[0].mediaRetry.until,until);
  assert.equal(r.mediaLlmUsage.reduce((s,x)=>s+x.calls,0),5);
  assert.equal(r.sourceFailures.accounts.cafe.cooldownUntil,until);assert.equal(r.sourceFailures.accounts.other.cooldownUntil,short);
  assert.equal(r.adLibraryFailure.retryAt,until);assert.equal(r.accountRetryAfter.cafe,until);
  assert.equal(r.intakeProgressPreserved,true);
});

test('safety projection is raw-free, monotonic, expiring, and never grants evidence authority',()=>{
  const safety=instagramIntakeSafety({now,backlog:[{item:{id:'12',caption:'SECRET',media_url:'SECRET'},
    mediaRetry:{until,attempts:3,secret:'SECRET'}}],modelHold:{haltBatch:true,retryAt:short,
      code:'credit_balance_exhausted',message:'SECRET'},mediaHoldUntil:until});
  assert.doesNotMatch(JSON.stringify(safety),/SECRET/);
  const row={item:{id:'12'},mediaRetry:{until:short,attempts:1}};
  assert.equal(applyInstagramIntakeSafety([row],safety,now)[0].mediaRetry.until,until);
  assert.equal(applyInstagramIntakeSafety([row],safety,now)[0].mediaRetry.attempts,3);
  assert.equal(safety.modelHold.code,'credit_balance_exhausted');
  assert.deepEqual(JSON.parse(JSON.stringify(instagramIntakeSafety({previous:safety,now:new Date('2026-12-21')}))),{version:1,retries:{}});
});

test('failed hashtag progress remains partial and preserves the three-hour admission interval',()=>{
  const scope='v22.0:123',key=createHash('sha256').update(scope).digest('hex');
  const current={hashtagRecovery:{version:1,scope:key,reads:{wien:{at:+now,partial:false}}}};
  const result=preserveFailedInstagramIntake({previous:{},current,now});
  assert.equal(result.hashtagRecovery.reads.wien.partial,true);
  const p=hashtagProgress({now:new Date(+now+60000),scope,previous:result.hashtagRecovery,scanStore:{get:()=>({})}});
  assert.ok(p.cooling.has('wien'));assert.ok(!p.retry.has('wien'));
});

test('failed ad pagination resumes old tail, retains real head timing and Retry-After',async()=>{
  const previous={adLibraryScan:{version:1,scope:'same',queries:{food:{resumeAfter:'OLD',pagesSinceHead:2,lastCompletedAt:'old',
    lastNewOfferAt:'old',retryAt:until}}}};
  const current={adLibraryScan:{version:1,scope:'same',queries:{food:{resumeAfter:'NEW',pagesSinceHead:9,lastCompletedAt:now.toISOString(),
    lastHeadAt:now.toISOString(),lastPageAt:now.toISOString(),lastNewOfferAt:now.toISOString(),retryAt:short,pageSize:25,emptyHead:false}}}};
  const r=preserveFailedInstagramIntake({previous,current,now}),q=r.adLibraryScan.queries.food;
  assert.equal(q.resumeAfter,'OLD');assert.equal(q.pagesSinceHead,2);assert.equal(q.lastCompletedAt,'old');
  assert.equal(q.retryAt,until);assert.equal(q.lastHeadAt,now.toISOString());assert.equal(q.pageSize,25);
  const blocked=await scanAdLibraryCoverage({terms:['food'],scope:'same',previous:r.adLibraryScan,now,fetchPage:assert.fail});
  assert.equal(blocked.requests,0);
  let first;
  await scanAdLibraryCoverage({terms:['food'],scope:'same',previous:r.adLibraryScan,now:new Date(until),maxRequests:1,
    fetchPage:async(term,after)=>{first=after;return{payload:{data:[]}};}});
  assert.equal(first,'OLD');
});

test('midnight failure retains attempts without carrying uncommitted daily success',()=>{
  const old={day:'2026-12-19',summary:{checked:4},attemptedAt:{a:'old'},previousDay:{day:'2026-12-18'}};
  const current={day:'2026-12-20',summary:{checked:99},attemptedAt:{b:now.toISOString()},previousDay:{day:'2026-12-19',summary:{checked:99}}};
  const r=preserveFailedInstagramIntake({previous:{dailyCoverage:old},current:{dailyCoverage:current},now});
  assert.deepEqual(r.dailyCoverage.attemptedAt,current.attemptedAt);assert.equal(r.dailyCoverage.summary,undefined);
  assert.deepEqual(r.dailyCoverage.previousDay,{day:old.day,summary:old.summary});
});

test('real collector cannot write cursors, candidates or new public authority when encrypted publication fails',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ig-intake-publication-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const statePath=join(root,'state.json'),outputPath=join(root,'pending.json'),reportPath=join(root,'report.json'),
    graphEvidencePath=join(root,'evidence.json'),scanStatePath=join(root,'scan.json');
  const previous={version:4,updatedAt:'2026-12-19T13:00:00Z',seenIds:{old:'old'},acceptedSeenIds:{old:'old'},
    mediaBacklog:[],mediaEvidence:{},accountPerformance:{},mediaLlmUsage:[]};
  const pending={source:'meta-instagram',totalDeals:0,deals:[]};
  writeFileSync(statePath,JSON.stringify(previous));writeFileSync(outputPath,JSON.stringify(pending));
  writeFileSync(scanStatePath,JSON.stringify({version:1,scope:'v22.0:123',sources:{}}));
  const before=readFileSync(scanStatePath,'utf8');let privateState,wire=0;
  const env={INSTAGRAM_USER_ID:'123',INSTAGRAM_ACCESS_TOKEN:'TEST',META_INSTAGRAM_ACCOUNTS:'testcafe'};
  const config={...buildConfig(env,now),mediaProcessAll:true,hashtags:[],dailyCoverage:false,mediaLlmEnabled:false,
    mediaOcrEnabled:false,statePath,outputPath,reportPath,graphEvidencePath,adLibraryToken:''};
  const r=await runMetaInstagramCollector({env,config,now,scanStatePath,peerScanStatePath:join(root,'peer.json'),
    paths:{watchlistPath:join(root,'watch.json'),registryPath:join(root,'registry.json'),candidatePaths:[]},
    discoveryStore:{load:()=>privateState,save:value=>{privateState=structuredClone(value);}},
    onCheckpointSaved:()=>({published:false,reason:'changed-discovery-source'}),mediaTools:{tesseract:false},
    fetchImpl:async()=>{wire++;return Response.json({business_discovery:{username:'testcafe',media:{data:[{
      id:'123456789',username:'testcafe',caption:'Unser Team in Wien',timestamp:'2026-12-20T12:00:00Z',
      permalink:'https://www.instagram.com/p/TEST123/',media_type:'IMAGE',media_url:'https://cdninstagram.com/test.jpg'}]}}});}});
  assert.ok(wire>0);assert.equal(r.shouldFail,true);assert.equal(r.report.intakeProgressPreserved,true);
  const saved=JSON.parse(readFileSync(statePath));assert.deepEqual(saved.seenIds,previous.seenIds);
  assert.deepEqual(saved.mediaBacklog,[]);assert.deepEqual(saved.accountPerformance,{});
  assert.deepEqual(JSON.parse(readFileSync(outputPath)),pending);assert.equal(readFileSync(scanStatePath,'utf8'),before);
  assert.equal(existsSync(graphEvidencePath),false);assert.ok(privateState.queue.length>0);
});

test('a failed private publisher cannot erase an actual CDN hold on the next collector run',async t=>{
  const root=mkdtempSync(join(tmpdir(),'ig-intake-hold-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const statePath=join(root,'state.json');
  const entry={item:{id:'123456789',username:'testcafe',caption:'Unser Kaffee in Wien',
    timestamp:'2026-12-20T12:00:00Z',permalink:'https://www.instagram.com/p/TEST123/',
    media_type:'IMAGE',media_url:'https://cdninstagram.com/test.jpg'},context:{sourceType:'account',sourceName:'@testcafe',
      account:{username:'testcafe',verifiedVienna:true,foodFocused:true}},mediaQueuedAt:now.toISOString()};
  writeFileSync(statePath,JSON.stringify({mediaBacklog:[entry]}));
  const env={META_INSTAGRAM_REPLAY_STORED:'1'},config={...buildConfig({},now),mediaProcessAll:true,
    mediaOcrEnabled:true,mediaLlmEnabled:false,mediaVisionEnabled:false,instagramAccessToken:'TEST',instagramUserId:'123',
    statePath,outputPath:join(root,'pending.json'),graphEvidencePath:join(root,'evidence.json'),hashtags:[],dailyCoverage:false};
  let downloads=0;
  const options={env,config,now,write:false,discoveryStore:{load:()=>undefined,save:()=>{}},
    onCheckpointSaved:()=>({published:false,reason:'changed-discovery-source'}),fetchImpl:assert.fail,
    mediaTools:{tesseract:true},mediaFetchImpl:async()=>{downloads++;return new Response(null,{status:429,headers:{'retry-after':'36000'}});}};
  // Rejecting intake before the download must not touch the CDN at all.
  const stopped=await runMetaInstagramCollector(options);
  assert.equal(stopped.shouldFail,true);
  assert.equal(downloads,0);
  assert.equal(stopped.report.sources.instagramGraph.mediaEvidence.aiCalls,0);
  // In a separate run, allow intake and fail only after an actual 429.
  const first=await runMetaInstagramCollector({...options,onCheckpointSaved:()=>downloads
    ? {published:false,reason:'changed-discovery-source'} : {published:true}});
  assert.equal(first.shouldFail,true);assert.equal(downloads,1);
  const hold=first.state.intakePublicationSafety;
  assert.ok(Date.parse(hold.mediaHoldUntil)>=+now+36000000);
  assert.ok(Date.parse(hold.retries[entry.item.id].until)>=+now+36000000);
  writeFileSync(statePath,JSON.stringify(first.state));
  const next=await runMetaInstagramCollector({...options,now:new Date(+now+60000),onCheckpointSaved:()=>({published:true}),
    mediaFetchImpl:assert.fail});
  assert.equal(next.report.sources.instagramGraph.mediaEvidence.downloadAttempts,0);
  assert.equal(next.report.sources.instagramGraph.mediaEvidence.aiCalls,0);
});
