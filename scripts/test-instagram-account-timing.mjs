import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {planAccountTiming} from '../scraper/instagram-account-timing.js';
import {buildConfig,runMetaInstagramCollector} from '../scraper/meta-instagram-deals.js';

const hour = 3600000, day = 24*hour, minute = 60000;
const now = new Date('2026-12-29T10:17:00+01:00');
const iso = ms=>new Date(ms).toISOString();
const timed = 'delta.cafe', control = 'alpha.cafe', scout = 'foodreview1';
const account = username=>({username, selectionLane:username===scout?'food-scout':'proven-food',
  accountType:username===scout?'creator':'merchant', manualApprovedDeals:1, rescanHours:6});
const previous = iso(+now-6*hour);
function post(name,when,id) {
  return {id:String(id),username:name,timestamp:iso(when),caption:'Wien',media_type:'IMAGE'};
}
function storeRow(name) {
  return {updatedAt:previous,report:{pages:1},rows:[7,14,21].map(i=>post(name,+now-i*day+45*minute,i))};
}
function fixture(names=[timed]) {
  const sources = Object.fromEntries(names.map(name=>['account:'+name,storeRow(name)]));
  const performance = Object.fromEntries(names.map(name=>[name,{lastRunAt:previous}]));
  const config = {dailyCoverage:true,coverageMode:true,foodSourcesOnly:true,
    scanStore:{get:key=>sources[key]}};
  const state = {accountPerformance:performance};
  const initial = names.map(account);
  return {config,state,initial,sources,snapshot:sources['account:'+timed]};
}
const plan = ({initial,config,state},at=now,reserve=[])=>planAccountTiming(initial,reserve,config,state,at);
const summary = result=>result.report([],[],new Map(),[]);
const names = result=>result.accounts.map(a=>a.username);

test('merchant and creator repeats shift only to the next existing window, control stays, no synthetic receipt',()=>{
  const f = fixture([timed,control,scout]);
  const before = JSON.stringify(f);
  const first = plan(f);
  assert.deepEqual(names(first),[control]);
  const r = summary(first);
  assert.deepEqual([r.timed.profiles,r.timed.scouts,r.timed.shifted,r.timed.reads],[2,1,2,0]);
  assert.deepEqual([r.control.profiles,r.control.approaching,r.control.shifted],[1,1,0]);
  const second = plan(f,new Date(+now+hour));
  assert.deepEqual(names(second),[timed,control,scout]);
  assert.equal(summary(second).timed.shifted,0);
  assert.equal(JSON.stringify(f),before);
  assert.ok(!JSON.stringify(r).includes(timed));
});

test('sparse, repeated, stale, future, ambiguous and unrelated input leaves the ordinary schedule intact',()=>{
  for (const edit of [
    f=>f.snapshot.rows.pop(), f=>f.snapshot.rows[1].id='7',
    f=>f.snapshot.rows[0].timestamp=f.snapshot.rows[1].timestamp,
    f=>f.snapshot.rows[0].timestamp='2026-12-22T11:02:00',
    f=>f.snapshot.rows[0].timestamp='2026-11-31T11:02:00+01:00',
    f=>f.snapshot.rows[0].timestamp=iso(+now+hour),
    f=>f.snapshot.rows[0].timestamp=iso(+now-98*day),
    f=>f.snapshot.rows[1].username='elsewhere',
    f=>f.snapshot.rows[1].caption='repost @someone',
    f=>f.snapshot.rows[1].id={toString:null},
    f=>f.snapshot.rows[1].caption={toString:null},
    f=>f.snapshot.rows[1].timestamp=iso(+now-14*day+5*hour),
    f=>f.snapshot.updatedAt=iso(+now-day), f=>f.snapshot.updatedAt=iso(+now+hour),
    f=>f.snapshot.report.cacheHit=true, f=>f.snapshot.report.pages=0,
    f=>f.snapshot.report.incomplete=true, f=>f.snapshot.checkpoint={resumeAfter:'cursor'},
    f=>delete f.sources['account:'+timed], f=>delete f.config.scanStore,
  ]) {
    const f=fixture(); edit(f);
    assert.deepEqual(names(plan(f)),[timed],String(edit));
  }
});

test('Vienna time follows DST, separates weekend posts, and handles two regular peaks without double counting a date',()=>{
  const f=fixture();
  // Tuesdays 11:02 local time. Two snapshots cross from CEST into CET.
  f.snapshot.rows=['2026-10-13T09:02:00Z','2026-10-20T09:03:00Z','2026-11-03T10:05:00Z']
    .map((at,i)=>post(timed,Date.parse(at),i));
  assert.equal(summary(plan(f)).timed.exactWeekday,1);
  assert.deepEqual(names(plan(f,new Date(+now+hour))),[timed]);
  f.snapshot.rows=[1,4,5,6,8,11].flatMap(n=>[45,440].map(delta=>post(timed,+now-day*n+delta*minute,n*1000+delta)));
  const r=summary(plan(f));
  assert.equal(r.timed.exactWeekday,0);
  assert.equal(r.timed.shifted,1);
  f.snapshot.rows=[2,3,9,10,16,17].map(n=>post(timed,+now-day*n+45*minute,n));
  assert.deepEqual(names(plan(f)),[timed]);
});

test('first checks, retries, reserved slots, opening sources and active recoveries always keep their place',()=>{
  for(const edit of [
    f=>f.state.accountPerformance[timed].lastRunAt=iso(+now-day),
    f=>delete f.state.accountPerformance[timed],
    f=>f.state.accountRetryAfter={[timed]:previous},
    f=>f.state.sourceFailures={accounts:{[timed]:{code:100}}},
    f=>f.state.dailyCoverage={attemptedAt:{[timed]:iso(+now-hour)}},
    f=>f.config.originalPriority={accounts:new Set([timed])},
    f=>f.initial[0].selectionLane='first-check',
    f=>f.initial[0].selectionLane='food-opening',
    f=>f.initial[0].selectionLane='vienna-food-guide',
    f=>f.initial[0].nextOpeningAt=iso(+now+day),
    f=>f.initial[0].rescanHours=1,
    f=>f.initial[0].graphRotationReplacement=true,
    f=>f.config.coverageMode=false, f=>f.config.dailyCoverage=false, f=>f.config.foodSourcesOnly=false,
  ]) {
    const f=fixture(); edit(f);
    assert.deepEqual(names(plan(f)),[timed],String(edit));
  }
  assert.deepEqual(names(plan(fixture(),now,[account('reserve')])),[timed]);
});

test('a late runner cannot keep rolling the desired time forward or push an evening repeat out of today',()=>{
  const f=fixture();
  f.state.accountPerformance[timed].lastRunAt=iso(+now-8*hour);
  assert.deepEqual(names(plan(f)),[timed]);
  const later=fixture();
  later.state.accountPerformance[timed].lastRunAt=iso(+now+4*hour);
  later.snapshot.rows=later.snapshot.rows.map(item=>({...item,timestamp:iso(Date.parse(item.timestamp)+10*hour)}));
  assert.deepEqual(names(plan(later,new Date(+now+10*hour))),[timed]);
});

test('only successful, uncached owned posts newer than the previous receipt enter the latency comparison',()=>{
  const f=fixture([control]),p=plan(f), context={account:account(control),sourceType:'account',sourceName:'@'+control};
  const fresh={item:post(control,+now-35*minute,90),context};
  const rows=[fresh,fresh,{item:post(control,+now-2*hour,99),context},{item:post(control,+now-8*hour,91),context},
    {item:post(control,+now+minute,92),context},{item:post(timed,+now-minute,93),context},
    {item:post(control,+now-minute,94),context:{...context,sourceType:'hashtag'}}];
  const receipt=new Map([[control,now]]);
  const read=[{source:'@'+control,pages:1}];
  const a=p.report(p.accounts,read,receipt,rows).control;
  assert.deepEqual([a.reads,a.newerPosts,a.withinHour,a.lagMinutes],[1,2,1,155]);
  assert.equal(p.report(p.accounts,read,new Map(),rows).control.reads,0);
  assert.equal(p.report(p.accounts,[{...read[0],cacheHit:true}],receipt,rows).control.reads,0);
  assert.equal(p.report(p.accounts,[],receipt,rows).control.reads,0);
  // A post just after a control's scheduled read still counts next time.
  f.state.accountPerformance[control].lastRunAt=iso(+now+hour);
  const late=plan(f,new Date(+now+7*hour));
  assert.equal(summary(late).control.profiles,1);
  assert.equal(summary(late).control.approaching,0);
});

test('actual Graph collector moves one due repeat, keeps a control and the daily first check, and measures a post after release',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ff-ig-timing-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=key=>path.join(dir,key+'.json');
  const save=(name,data)=>fs.writeFileSync(file(name),JSON.stringify(data));
  const f=fixture([timed,control]);
  const env = {META_INSTAGRAM_DAILY_COVERAGE:'1',META_INSTAGRAM_MAX_COVERAGE:'1',META_INSTAGRAM_FOOD_SOURCES_ONLY:'1'};
  const initial=buildConfig(env,now);
  const scope=initial.graphVersion+':123';
  save('scan',{version:1,scope,sources:f.sources});
  save('state',{...f.state,version:4});
  save('watch',{accounts:[...f.initial,{username:'first.cafe',accountType:'merchant'}].map(a=>({...a,category:'food'}))});
  save('registry',{accounts:[]});
  const paths={watchlistPath:file('watch'),registryPath:file('registry'),candidatePaths:[]};
  const calls=[];
  async function run(at) {
    return runMetaInstagramCollector({env,paths,now:at,
      scanStatePath:file('scan'),peerScanStatePath:file('peer'),
      config:{...initial,instagramAccessToken:'FAKE',instagramUserId:'123',hashtags:[],
        maxGraphRequests:2,maxAccountsPerRun:3,maxRetries:0,taggedMediaEnabled:false,
        mediaOcrEnabled:false,mediaLlmEnabled:false,mediaVisionEnabled:false,
        statePath:file('state'),reportPath:file('report'),outputPath:file('out'),graphEvidencePath:file('evidence')},
      fetchImpl:async url=>{
        const username = new URL(url).searchParams.get('fields')?.match(/^business_discovery\.username\(([^)]+)\)/)?.[1];
        calls.push(username);
        const data = username === timed ? [post(timed,+now+45*minute,90)] : [];
        return Response.json({business_discovery:{username,media:{data}}});
      }});
  }
  const first=await run(now);
  assert.equal(first.shouldFail,false);
  assert.deepEqual(calls,['first.cafe',control]);
  assert.equal(first.report.sources.instagramGraph.accountTiming.timed.shifted,1);
  assert.equal(first.state.accountPerformance[timed].lastRunAt,previous);
  assert.equal(first.report.accountCoverage.daily.summary.checked,3);
  assert.equal(first.report.accountCoverage.daily.summary.run.successful,2);
  const second=await run(new Date(+now+hour));
  assert.equal(second.shouldFail,false);
  assert.deepEqual(calls,['first.cafe',control,timed]);
  assert.equal(second.state.accountPerformance[timed].lastRunAt,iso(+now+hour));
  const {timed:group}=second.report.sources.instagramGraph.accountTiming;
  assert.deepEqual([group.nearTarget,group.newerPosts,group.withinHour,group.lagMinutes],[1,1,1,15]);
  assert.equal(second.report.accountCoverage.daily.summary.checked,3);
  assert.equal(second.report.accountCoverage.daily.summary.run.successful,1);
});
