import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {accountRecovery,dailyCoverage} from '../scraper/instagram-daily-coverage.js';
import {selectCoverageAccounts} from '../scraper/instagram-source-scheduler.js';
import { reviewedMerchants, reviewedAccountSchedule, recordReviewedAttempts } from '../scraper/instagram-reviewed-merchants.js';
import { instagramFoodSourceDecision } from '../scraper/instagram-food-source-policy.js';
import { buildConfig, graphAccountCatalog, pruneSourceFailures } from '../scraper/meta-instagram-deals.js';
import { preserveFailedInstagramIntake } from '../scraper/instagram-intake-publication.js';
const now=new Date('2026-12-16T17:00:00Z');
const accounts=Array.from({length:36},(_,i)=>({username:'cafe'+i,foodDiscoveryEligible:true,accountType:'merchant',origins:['vienna-directory']}));
const config={dailyCoverage:true,coverageMode:true,foodSourcesOnly:true,maxAccountsPerRun:20,accountRescanHours:6,foodAccountShare:1};
const time=h=>new Date(+now+h*3600000).toISOString();
test('deadlines retained and counted without publishing handles',()=>{
 const failures={cafe1:{cooldownUntil:time(20),count:2},cafe2:{cooldownUntil:time(42)},cafe3:{cooldownUntil:time(180)}};
 const {details}=dailyCoverage({accounts,failures,now});
 const {audit,retryAfter}=accountRecovery({accounts,details,failures,now});
 assert.equal(audit.within24h,1);assert.equal(audit.within7d,1);assert.equal(audit.later,1);assert.equal(audit.repeated,1);
 assert.ok(!JSON.stringify(audit).includes('cafe'));
 assert.equal(retryAfter.cafe1,time(20));assert.equal(Object.keys(retryAfter).length,3);
});
test('recently eligible merchants get a turn within the cap and remain subject to every hold',()=>{
 const base=selectCoverageAccounts(accounts,config,{},now);
 assert.equal(base.length,20);
 const missing=accounts.filter(a=>!base.some(b=>a.username===b.username));
 const [a,b,c,d]=missing.map(a=>a.username);
 const state={accountRetryAfter:{[a]:time(-2),[b]:time(-3),[c]:time(-3),[d]:time(-3)},
  sourceFailures:{accounts:{[b]:{cooldownUntil:time(5)}}},accountPerformance:{[c]:{lastRunAt:time(-0.2)}}};
 const after=selectCoverageAccounts(accounts.map(x=>x.username===d?{...x,blockedByModeration:true}:x),config,state,now);
 assert.equal(after[0].username,a);
 assert.equal(after.length,20);assert.equal(new Set(after.map(a=>a.username)).size,20);
 assert.ok(!after.some(x=>[b,c,d].includes(x.username)));
 const details=dailyCoverage({accounts,now,performance:state.accountPerformance,failures:state.sourceFailures.accounts}).details;
 const result=accountRecovery({accounts,now,failures:state.sourceFailures.accounts,details,previous:{retryAfter:state.accountRetryAfter}});
 assert.equal(result.audit.recovered,1);assert.equal(result.audit.releasedWaiting,2);
});
test('no happy hour seed remains in the external query lists',()=>{
 for(const file of ['instagram-vienna-hashtags','firecrawl-food3','firecrawl-instagram-direct4-config','tiktok-preview-keywords','tiktok-public-index-queries','tiktok-deals-scanner','instagram-ai-agent','meta-instagram-deals','google-deals-scraper']){
   const lines=fs.readFileSync(new URL('../scraper/'+file+'.js',import.meta.url),'utf8').split('\n');
   assert.deepEqual(lines.filter(line=>/^\s*(?:['"]|\{ query:)/.test(line)&&/happy[ -]?hour/i.test(line)),[],file);
 }
});

const afterReview = new Date('2026-12-31T14:00:00Z');
const moderation = {blockedProviders: [], blockedUrls: []};
const reviewed = reviewedMerchants(moderation, afterReview);
const source = username => ({username, origins: ['reviewed-vienna-gastro']});

test('Vienna merchant review affects discovery only and honors moderation and isolated catalogs', () => {
  const rows = new Map(reviewed.map(row => [row.username, row]));
  assert.equal(rows.size, reviewed.length);
  for (const [username,row] of rows) {
    assert.match(username, /^[a-z0-9._]{1,30}$/);
    assert.equal(new URL(row.source).protocol, 'https:');
    assert.equal(!!row.verifiedVienna, false);
    assert.equal(instagramFoodSourceDecision(source(username)).allowed, true);
    assert.equal(instagramFoodSourceDecision({...source(username),blockedByModeration:true}).allowed, false);
  }
  assert(rows.has('doeneratelier') && rows.has('matchaba_at'));
  for (const name of ['matchaba.at','the.hummus.workshop','holzhandwerk.wien','market.island_uae','juwel.wien','burgerdeal']) assert(!rows.has(name));
  assert.equal(instagramFoodSourceDecision(source('market.island_uae')).allowed, false);
  assert.deepEqual(reviewedMerchants(null, afterReview), []);
  const allowed = reviewedMerchants({blockedProviders:['@doeneratelier'],
    blockedUrls:['https://www.instagram.com/matchaba_at/']}, afterReview);
  assert(!allowed.some(a=>['doeneratelier','matchaba_at'].includes(a.username)));
  const isolated=graphAccountCatalog({...buildConfig({},afterReview),...config,scanNow:afterReview},
    {watchlistPath:'absent-review-watchlist',registryPath:'absent-review-registry',candidatePaths:[]},{});
  assert.equal(isolated.loadedAccounts.length,0);
});

test('only observed local timers are retried, within the normal rotation and without deleting failures', () => {
  for (const [code,hours] of [['110',720],['media-collection-unavailable',72]]) {
    const {username,retry}=reviewed.find(r=>r.retry?.code===code && Date.parse(r.retry.lastAt)+hours*3600000>+afterReview);
    const until=new Date(Date.parse(retry.lastAt)+hours*3600000).toISOString();
    const hold={...retry,cooldownHours:hours,cooldownUntil:until,count:1};
    const base={sourceFailures:{accounts:{[username]:hold,untouched:hold}}, accountRetryAfter:{[username]:until}};
    const before=structuredClone(base);
    const view=(state=base,at=afterReview,row=source(username))=>
      reviewedAccountSchedule([row],state,pruneSourceFailures(state.sourceFailures,at),at);
    assert.equal(view().sourceFailures.accounts[username],undefined);
    assert.equal(view().sourceFailures.accounts.untouched.cooldownUntil,until);
    assert.deepEqual(base,before);
    assert(view(base,afterReview,{username}).sourceFailures.accounts[username]);
    assert(view(base,afterReview,{...source(username),blockedByModeration:true}).sourceFailures.accounts[username]);
    const later=new Date(Date.parse(until)+3600000).toISOString();
    for (const change of [{cooldownUntil:later},{lastAt:afterReview.toISOString()},{code:'100'},{retryAt:later}]) {
      const state={...base,sourceFailures:{accounts:{[username]:{...hold,...change}}}};
      assert(view(state).sourceFailures.accounts[username]);
    }
    assert(view({...base,accountRetryAfter:{[username]:later}}).sourceFailures.accounts[username]);
    assert(view({...base,dailyCoverage:{attemptedAt:{[username]:afterReview.toISOString()}}}).sourceFailures.accounts[username]);
    const transportFailure=structuredClone(base);
    recordReviewedAttempts(transportFailure.sourceFailures,new Map([[username,afterReview]]));
    assert(view(transportFailure,new Date('2027-01-01T04:00:00Z')).sourceFailures.accounts[username]);
    assert.deepEqual(transportFailure.sourceFailures.accounts.untouched,hold);
    const restored=preserveFailedInstagramIntake({previous:base,current:{sourceFailures:{accounts:{}}},now:afterReview});
    recordReviewedAttempts(restored.sourceFailures,new Map([[username,afterReview]]));
    assert.equal(restored.sourceFailures.accounts[username].cooldownUntil,until);
    assert(view(restored,new Date('2027-01-01T04:00:00Z')).sourceFailures.accounts[username]);
    assert.deepEqual(base,before);
    const row={...source(username),foodDiscoveryEligible:true,accountType:'merchant'};
    assert.equal(selectCoverageAccounts([row],config,base,afterReview).length,0);
    assert.equal(selectCoverageAccounts([row],config,view(),afterReview).length,1);
  }
});
