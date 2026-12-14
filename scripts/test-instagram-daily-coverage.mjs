import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dailyCoverage } from '../scraper/instagram-daily-coverage.js';

const now = new Date('2026-12-14T19:04:54Z');
const accounts = ['jasmin','salon','trattoria','cafe4','cafe5'].map(username=>({username,accountType:'merchant'}));
const get = values => dailyCoverage({accounts,now,...values});
const saved = ({details,...state}) => JSON.parse(JSON.stringify(state));
const at = value => ({lastRunAt:value});

test('migrates only fresh successful lastRunAt receipts, never older, invalid, naive or future reads',()=>{
  const result=get({performance:{
    jasmin:at('2026-12-13T23:00:00.000Z'),
    salon:at('2026-12-13T22:59:59.999Z'),
    trattoria:at('2026-12-14T19:04:54.001Z'),
    cafe4:at('2026-12-14T16:30:00'),
    cafe5:at('2026-12-14T20:04:54+01:00'),
    elsewhere:at(now.toISOString()),
  }});
  assert.equal(result.day,'2026-12-14');
  assert.equal(result.previousDay,null);
  assert.deepEqual(result.details,{checked:['cafe5','jasmin'],paused:[],remaining:['cafe4','salon','trattoria']});
  assert.deepEqual(result.attemptedAt,{jasmin:'2026-12-13T23:00:00.000Z',cafe5:now.toISOString()});
  assert.equal(result.summary.checked,2);
  assert.equal(result.summary.skipped,3);
  assert.equal(result.summary.failedAttempts,0);
  assert.deepEqual(result.summary.run,{attempted:0,successful:0,failed:0});
  assert.deepEqual(get({now:new Date('2026-03-01T10:00:00Z'),performance:{salon:at('2026-02-29T23:20:00Z')}}).details.checked,[]);
});

test('duplicates, empty catalog, unknown handles and hashtags cannot inflate daily, role or run counters',()=>{
  const catalog=[...accounts,{username:'@JASMIN'},{username:'not valid'},{username:'#wien'},{username:'bad..name'},null];
  const result=get({accounts:catalog,attempts:['@jasmin','JASMIN','salon','removed','#wien'],successes:['JASMIN','jasmin','cafe4','unknown']});
  assert.equal(result.summary.total,5);
  assert.deepEqual(result.summary.run,{attempted:3,successful:2,failed:1});
  assert.deepEqual(result.details.checked,['cafe4','jasmin']);
  assert.equal(result.summary.remaining,3);
  assert.equal(result.summary.failedAttempts,1);
  assert.equal(result.summary.skipped,2);
  assert.equal(get({accounts:[],previous:saved(result)}).summary.total,0);
});

test('active source pauses, failures, untouched and retried accounts are distinct',()=>{
  const later='2026-12-15T00:00:00Z';
  const failures={
    jasmin:{code:'110',cooldownUntil:later},
    salon:{code:'media-collection-unavailable',cooldownUntil:later,lastAt:'2026-12-14T09:10:00Z'},
    trattoria:{code:'never output this raw error',cooldownUntil:later},
    cafe4:{code:100,cooldownUntil:now.toISOString()},
    cafe5:{code:24,cooldownUntil:later},
  };
  const performance={jasmin:at('2026-12-14T15:00:00Z')};
  const first=get({performance,failures,attempts:['jasmin','cafe4']});
  assert.deepEqual(first.details,{checked:['jasmin'],paused:['cafe5','salon','trattoria'],remaining:['cafe4']});
  assert.equal(first.summary.total,5);
  assert.equal(first.summary.eligible,2);
  assert.equal(first.summary.failedAttempts,2);
  assert.equal(first.summary.skipped,2);
  assert.deepEqual(first.summary.run,{attempted:2,successful:0,failed:2});
  assert.deepEqual(first.summary.pausedReasons,{'24':1,'100':0,'110':0,'media-collection-unavailable':1,other:1});
  assert.equal(first.attemptedAt.jasmin,now.toISOString());
  const previous=saved(first);
  const retry=get({performance,failures,previous,now:new Date('2026-12-14T20:00:00Z'),successes:['cafe4']});
  assert.equal(retry.summary.failedAttempts,1);
  assert.equal(retry.summary.attempted,3);
  assert.equal(retry.attemptedAt.jasmin,now.toISOString());
  assert.equal(retry.attemptedAt.cafe4,'2026-12-14T20:00:00.000Z');
  assert.equal(previous.attemptedAt.cafe4,now.toISOString());
  assert.equal(retry.summary.checked,2);
  assert.equal(retry.summary.remaining,0);
  assert.doesNotMatch(JSON.stringify(retry),/never output/);
});

test('scouts are the creator, discovery and platform subset of the deduplicated catalog',()=>{
  const accounts=[{username:'foodiewien'},{username:'guide_1',category:'discovery'},
    {username:'platform_2',accountType:'platform'},{username:'merchant_3',accountType:'merchant'},
    {username:'mystery_4'},{username:'@FoodieWien'}];
  const r=get({accounts,successes:['foodiewien','merchant_3'],failures:{
    platform_2:{code:110,cooldownUntil:'2026-12-15T10:00:00Z'}}});
  assert.deepEqual(r.summary.scouts,{total:3,checked:1,remaining:1,paused:1});
  assert.equal(r.summary.roles.creator.checked,1);
  assert.equal(r.summary.roles.platform.paused,1);
  assert.equal(r.summary.roles.discovery.remaining,1);
  assert.equal(r.summary.roles.unknown.total,1);
  assert.equal(r.summary.roles.merchant.checked,1);
  assert.equal(r.summary.pausedReasons['110'],1);
  for (const key of ['total','checked','remaining','paused']) {
    assert.equal(Object.values(r.summary.roles).reduce((n,g)=>n+g[key],0),r.summary[key]);
  }
});

test('23 and 25 hour days and New Year retain one adjacent Vienna summary and reset attempt maps',()=>{
  for (const [first,midnight,date,next] of [
    ['2026-03-28T23:00:00Z','2026-03-29T22:00:00Z','2026-03-29','2026-03-30'],
    ['2026-10-24T22:00:00Z','2026-10-25T23:00:00Z','2026-10-25','2026-10-26'],
    ['2026-12-30T23:00:00Z','2026-12-31T23:00:00Z','2026-12-31','2027-01-01'],
  ]) {
    const performance={jasmin:at(first)};
    const a=get({now:new Date(first),performance,attempts:['cafe5']});
    const b=get({now:new Date(Date.parse(midnight)-1),performance,previous:saved(a)});
    assert.equal(b.day,date);
    assert.deepEqual(b.details.checked,['jasmin']);
    assert.equal(b.summary.attempted,2);
    const c=get({now:new Date(midnight),performance,previous:saved(b)});
    assert.equal(c.day,next);
    assert.deepEqual(c.previousDay,{day:date,summary:b.summary});
    assert.deepEqual(c.details.checked,[]);
    assert.deepEqual(c.attemptedAt,{});
    const d=get({now:new Date(Date.parse(midnight)+1),previous:saved(c)});
    assert.deepEqual(d.previousDay,c.previousDay);
    assert.equal(get({now:new Date(Date.parse(midnight)+2*86400000),previous:saved(d)}).previousDay,null);
  }
});

test('private attempt details are pruned on catalog changes and never leak into public carry-over',()=>{
  const old=get({accounts:[{username:'private_handle',note:'SECRET_NOTE'}],attempts:['private_handle']});
  old.summary.extra='SECRET_CONTENT';
  old.summary.roles.unknown.samples=['private_handle'];
  const current=get({previous:old,now:new Date('2026-12-14T23:00:00Z')});
  assert.equal(current.previousDay.summary.total,1);
  assert.doesNotMatch(JSON.stringify(current.previousDay),/private_handle|SECRET|samples|attemptedAt|details|previousDay/);
  const same=get({previous:saved(old)});
  assert.equal(same.summary.attempted,0);
  assert.deepEqual(same.attemptedAt,{});
  const bad=saved(old);
  bad.summary.checked='private_handle';
  assert.equal(get({previous:bad,now:new Date('2026-12-14T23:00:00Z')}).previousDay,null);
});

test('legacy timestamps and new successes give an exact partition on a full synthetic catalog',()=>{
  const accounts=Array.from({length:910},(_,i)=>({username:'lokal_'+i}));
  const performance=Object.fromEntries(accounts.slice(0,760).map(a=>[a.username,at('2026-12-14T06:00:00Z')]));
  const failures=Object.fromEntries(accounts.slice(-108).map(a=>[a.username,{code:'110',cooldownUntil:'2026-12-16T09:00:00Z'}]));
  const r=get({accounts,performance,failures,attempts:['lokal_762'],successes:['lokal_760','lokal_761']});
  assert.equal(r.summary.checked,762);
  assert.equal(r.summary.paused,108);
  assert.equal(r.summary.remaining,40);
  assert.equal(r.summary.eligible,802);
  assert.equal(r.summary.failedAttempts,1);
  assert.equal(r.summary.skipped,147);
  assert.equal(new Set(Object.values(r.details).flat()).size,910);
  assert.equal(r.summary.total,r.summary.checked+r.summary.paused+r.summary.remaining);
});
