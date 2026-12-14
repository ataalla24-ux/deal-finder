import assert from 'node:assert/strict';
import test from 'node:test';
import { dailyAccountTarget, selectCoverageAccounts } from '../scraper/instagram-source-scheduler.js';
import { dailyCoverage } from '../scraper/instagram-daily-coverage.js';
import { foodBloggerSeeds } from '../scraper/instagram-food-bloggers.js';
import { selectInstagramFoodAccounts } from '../scraper/instagram-food-source-policy.js';

const config = {maxAccountsPerRun:300, dailyCoverage:true, coverageMode:true, foodAccountShare:1,
  foodSourcesOnly:true, accountRescanHours:6};
const hour = 3600000;
const now = new Date('2026-12-14T16:00:00Z');
const ago = hours => new Date(+now - hours * hour).toISOString();
const merchant = (username, props = {}) => ({username,accountType:'merchant',foodDiscoveryEligible:true,...props});
const stats = hours => ({lastRunAt:ago(hours), runs:12,accepted:0});
const select = (accounts,state,options={}) =>
  selectCoverageAccounts(accounts,{...config,...options},state,now).map(row=>row.username);

test('daily first reads shorten the old rotation, respect rejection and source holds, and only then allow proven repeats', () => {
  const accounts = [merchant('slow'),merchant('blocked',{blockedByModeration:true}),merchant('retry'),
    merchant('rejected',{manualRejectedDeals:3}),merchant('regular'),merchant('paused'),
    merchant('scout',{accountType:'discovery',scoutManualApprovedDeals:3}),merchant('yield'),
    merchant('suspended',{accountType:'creator',scoutManualRejectedDeals:3})];
  const state = {accountPerformance:{slow:stats(22),regular:stats(16),rejected:stats(48),
    suspended:stats(49),scout:stats(8),yield:{...stats(8),recentNewAccepted:1}},
    dailyCoverage:{day:'2026-12-14',attemptedAt:{retry:ago(2)}},
    sourceFailures:{accounts:{paused:{cooldownUntil:ago(-2)}}}};
  const picks = select(accounts,state);
  assert.deepEqual(picks.slice(0,2),['slow','retry']);
  assert.deepEqual(picks.slice(2).sort(),['scout','yield']);
  assert.deepEqual(select(accounts,state,{maxAccountsPerRun:1}),['slow']);
  assert.deepEqual(select([accounts[0]],state,{dailyCoverage:false}),[]);
  state.dailyCoverage.attemptedAt.retry = ago(0.5);
  assert.equal(select(accounts,state).includes('retry'),false);
});

test('the first open scout is admitted even in a single remaining slot and prior Vienna evening scans keep their minimum interval',()=>{
  const seed = merchant('foodnews',{accountType:'creator'});
  assert.deepEqual(select([merchant('early'),seed],{},{maxAccountsPerRun:1}),['foodnews']);
  const early = new Date('2026-12-14T00:01:00Z');
  const state = {accountPerformance:{foodnews:{lastRunAt:'2026-12-13T22:48:00Z'}}};
  assert.equal(selectCoverageAccounts([seed],config,state,early).length,0);
  assert.equal(selectCoverageAccounts([seed],config,state,new Date(+early+6*hour)).length,1);
});

test('food references require a matching source, correct role and moderation before admission',()=>{
  const sources = foodBloggerSeeds().map(seed=>({...seed, origins:['vienna-food-bloggers']}));
  const {accounts,excluded} = selectInstagramFoodAccounts([...sources,
    {...sources[0],blockedByModeration:true},{...sources[0],username:'unrelated',name:'test'}]);
  assert.equal(accounts.length,sources.length);
  assert.equal(excluded.length,2);
  assert.ok(accounts.every(row=>!row.verifiedVienna && !row.approvedFoodSource));
});

test('after missed runs the next target grows within the original cap',()=>{
  const accounts = Array.from({length:910},(_,i)=>merchant('local'+i));
  const size = (h,options={}) => dailyAccountTarget(accounts,{...config,...options},{},new Date('2026-12-14T'+h+':00:00Z'));
  assert.ok(size('03')<size('17'));
  assert.equal(size('22'),300);
  assert.equal(size('22',{maxAccountsPerRun:64}),64);
  assert.equal(size('03',{dailyCoverage:false}),300);
  assert.equal(dailyAccountTarget([],config,{},now),0);
});

test('daily rotation covers a full catalog through missed and truncated slots on two consecutive days',()=>{
  const accounts = Array.from({length:924},(_,i)=>merchant('local'+i,i<29?{accountType:'creator'}:{}));
  const state = {accountPerformance:{}};
  for (const [i,account] of accounts.entries()) {
    state.accountPerformance[account.username]={...stats(24),lastRunAt:'2026-12-13T11:00:00Z',recentNewAccepted:i<50?1:0};
  }
  for(const date of [14,15]){
    const seen = new Set();
    for(const h of [0,1,3,4,6,7,9,10,12,13,14,16,17,19,20,21,22]){
      const clock = new Date(Date.UTC(2026,11,date,h));
      const target = dailyAccountTarget(accounts,config,state,clock);
      const picks = selectCoverageAccounts(accounts,{...config,maxAccountsPerRun:target},state,clock);
      assert.ok(picks.length<=target && target<=300);
      for(const row of picks.slice(0,h===3?4:85)){
        if(seen.size<accounts.length) assert.ok(!seen.has(row.username));
        seen.add(row.username);
        state.accountPerformance[row.username].lastRunAt = clock.toISOString();
      }
    }
    const {summary} = dailyCoverage({accounts,performance:state.accountPerformance,now:new Date(Date.UTC(2026,11,date,22,55))});
    assert.equal(summary.checked,924);
    assert.equal(summary.scouts.checked,29);
    assert.equal(summary.remaining,0);
  }
});
