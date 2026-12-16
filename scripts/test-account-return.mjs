import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {accountRecovery,dailyCoverage} from '../scraper/instagram-daily-coverage.js';
import {selectCoverageAccounts} from '../scraper/instagram-source-scheduler.js';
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
