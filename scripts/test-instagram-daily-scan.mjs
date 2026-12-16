import assert from 'node:assert/strict';
import test from 'node:test';
import { dailyAccountTarget, selectCoverageAccounts } from '../scraper/instagram-source-scheduler.js';
import { dailyCoverage } from '../scraper/instagram-daily-coverage.js';
import { foodBloggerSeeds } from '../scraper/instagram-food-bloggers.js';
import { selectInstagramFoodAccounts } from '../scraper/instagram-food-source-policy.js';
import { discoveryAccounts } from '../scraper/vienna-merchant-discovery.js';
import { instagramRecovery } from '../scraper/vienna-recovery-instagram.js';
import { loadWebsiteAlternatives } from '../scraper/meta-instagram-deals.js';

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

const home = 'https://cafe-wien.at/';
const recoveryFixture = () => {
  const directory = {merchants:[{id:'node/13',sourceUrl:'https://www.openstreetmap.org/node/13',
    observedAt:ago(48),website:home,name:'Cafe Wien',kind:'cafe',instagram:'cafe_wien'}]};
  const state = {[home]:{checkedAt:ago(3),status:'deferred',httpStatus:403,retryAt:ago(-24)}};
  const discovery = {generatedAt:ago(12),accounts:discoveryAccounts(directory, {}, now)};
  return {directory, state, discovery, now, blocked:new Set(), allowed:()=>true};
};

test('a deferred exact homepage can only hint an independent, current and unique catalog link', () => {
  const fixture = recoveryFixture();
  const result = instagramRecovery(fixture);
  assert.deepEqual(result.websites, new Set([home]));
  assert.deepEqual(result.usernames, new Set(['cafe_wien']));
  assert.deepEqual(result.summary, {websites:1,profiles:1});
  assert.equal(fixture.discovery.accounts[0].verifiedVienna,false);
  for (const change of [
    f=>f.blocked.add('cafe_wien'),
    f=>f.allowed=url=>url!==home,
    f=>f.allowed=url=>!url.includes('instagram.com'),
    f=>f.state[home].status='ok',
    f=>f.state[home].checkedAt=ago(-1),
    f=>f.state[home].checkedAt=ago(24*46),
    f=>f.state[home].coverageLinkEvidence={socialLinks:{instagram:['https://www.instagram.com/wrong/']}},
    f=>f.directory.merchants[0].instagram='newcafe',
    f=>f.directory.merchants[0].instagramConflict=true,
    f=>f.directory.merchants[0].id='node/14',
    f=>f.directory.merchants[0].name='Different merchant',
    f=>f.directory.merchants[0].website=home+'redirect',
    f=>f.directory.merchants[0].observedAt=ago(24*46),
    f=>f.directory.merchants.push({...f.directory.merchants[0],name:'Other',
      id:'node/17',sourceUrl:'https://www.openstreetmap.org/node/17',website:home+'other'}),
    f=>f.discovery.generatedAt=ago(24*46),
    f=>f.discovery.accounts[0].merchants[0].profileObservedAt=ago(70),
    f=>f.discovery.accounts.push({...f.discovery.accounts[0],username:'second'}),
    f=>f.discovery.accounts=[],
  ]) {
    const input = recoveryFixture();
    change(input);
    assert.deepEqual(instagramRecovery(input).summary,{websites:0,profiles:0},String(change));
  }
});

test('the Graph worker uses the newest local receipt and cannot train a new source from an unavailable file', () => {
  const {directory,state,discovery}=recoveryFixture();
  const ordinary = {[home]:{status:'ok',checkedAt:ago(10)}};
  const ledger = {version:1,websites:state,offers:{}};
  const files = {'reviews/vienna-merchant-directory.json':directory,'docs/vienna-discovery-accounts.json':discovery,
    'reviews/vienna-merchant-website-state.json':ordinary,'source-state/vienna-daily.json':ledger,
    'docs/deal-moderation.json':{blockedUrls:[]},'docs/instagram-merchant-registry.json':{accounts:[]}};
  const load = () => loadWebsiteAlternatives((name,fallback)=>files[name] ?? fallback,now);
  assert.deepEqual(load().summary,{websites:1,profiles:1});
  assert.equal(ordinary[home].status,'ok');
  ordinary[home].checkedAt=ago(1);
  assert.equal(load().usernames.size,0);
  ordinary[home].checkedAt=ago(10);
  files['docs/instagram-merchant-registry.json'].accounts.push({username:'cafe_wien',blockedByModeration:true});
  assert.equal(load().usernames.size,0);
  files['docs/instagram-merchant-registry.json'].accounts=[];
  ledger.version=0;
  assert.equal(load(),null);
  ledger.version=1;
  delete files['docs/deal-moderation.json'];
  assert.equal(load(),null);
});

test('only unattempted ordinary merchant positions move, inside the existing batch and original lane', () => {
  const accounts = Array.from({length:44},(_,index)=>merchant('local'+String(index).padStart(2,'0'),
    {origins:['vienna-directory'],verifiedVienna:false}));
  accounts.push(merchant('foodscout',{accountType:'creator'}),merchant('unrelated',{blockedByModeration:true}));
  const state={accountPerformance:Object.fromEntries(accounts.map(row=>[row.username,stats(40)])),
    sourceFailures:{accounts:{local38:{cooldownUntil:ago(-1)}}},
    dailyCoverage:{day:'2026-12-14',attemptedAt:{local39:ago(2)}}};
  const before=selectCoverageAccounts(accounts, config, state, now);
  const websiteAlternatives = new Set(['local35','local36','local37','local38','local39','unrelated','foodscout']);
  const after=selectCoverageAccounts(accounts,{...config,websiteAlternatives},state,now);
  const byName=(a,b)=>a.username.localeCompare(b.username);
  assert.deepEqual([...before].sort(byName),[...after].sort(byName));
  assert.deepEqual(before.slice(0,3),after.slice(0,3));
  assert.deepEqual(before.map(row=>row.selectionLane),after.map(row=>row.selectionLane));
  const picks=after.map(row=>row.username);
  assert.equal(picks.includes('local38'),false);
  assert.equal(picks.includes('unrelated'),false);
  assert.equal(picks.indexOf('local39'),before.findIndex(row=>row.username==='local39'));
  assert.equal(picks.indexOf('foodscout'),before.findIndex(row=>row.username==='foodscout'));
  assert.deepEqual(['local35','local36','local37'].map(name=>picks.indexOf(name)),[4,14,24]);
  assert.deepEqual(before.filter(a=>!websiteAlternatives.has(a.username)),after.filter(a=>!websiteAlternatives.has(a.username)));
  for (const options of [{dailyCoverage:false},{maxAccountsPerRun:12}]) {
    assert.deepEqual(select(accounts,state,{...options,websiteAlternatives}),select(accounts,state,options));
  }
});
