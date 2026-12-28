import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  isFirecrawlRateOrCreditError,
  runBoundedFirecrawlAgent,
  selectRotatingFirecrawlTargets,
} from '../scraper/firecrawl-agent-utils.js';

let clock = 0;
let polls = 0;
let capturedRequest = null;
const completed = await runBoundedFirecrawlAgent({
  async startAgent(request) {
    capturedRequest = request;
    return { success: true, id: 'agent-completed' };
  },
  async getAgentStatus() {
    polls += 1;
    return polls === 1
      ? { success: true, status: 'processing', creditsUsed: 3 }
      : { success: true, status: 'completed', data: { deals: [] }, creditsUsed: 7 };
  },
}, {
  prompt: 'Find deals',
}, {
  timeoutSeconds: 10,
  pollIntervalSeconds: 1,
  maxCredits: 123,
  now: () => clock,
  sleep: async (milliseconds) => {
    clock += milliseconds;
  },
});

assert.equal(completed.id, 'agent-completed');
assert.equal(completed.creditsUsed, 7);
assert.equal(capturedRequest.maxCredits, 123);

let cancelledJob = '';
clock = 0;
await assert.rejects(
  runBoundedFirecrawlAgent({
    async startAgent() {
      return { success: true, id: 'agent-timeout' };
    },
    async getAgentStatus() {
      return { success: true, status: 'processing', creditsUsed: 11 };
    },
    async cancelAgent(jobId) {
      cancelledJob = jobId;
      return true;
    },
  }, {
    prompt: 'Find deals',
  }, {
    timeoutSeconds: 2,
    pollIntervalSeconds: 1,
    now: () => clock,
    sleep: async (milliseconds) => {
      clock += milliseconds;
    },
  }),
  (error) => error.code === 'firecrawl-agent-timeout'
    && error.cancelled === true
    && error.creditsUsed === 11,
);
assert.equal(cancelledJob, 'agent-timeout');

await assert.rejects(
  runBoundedFirecrawlAgent({
    async startAgent() {
      return { success: false, error: 'Insufficient credits to perform this request' };
    },
    async getAgentStatus() {
      throw new Error('must not poll');
    },
  }, { prompt: 'Find deals' }),
  (error) => error.code === 'firecrawl-agent-start-failed'
    && isFirecrawlRateOrCreditError(error.message),
);

assert.equal(isFirecrawlRateOrCreditError('Rate limit exceeded'), true);
assert.equal(isFirecrawlRateOrCreditError('Network unavailable'), false);

const rotatingTargets = ['a', 'b', 'c', 'd', 'e', 'f'];
const rotationDayOne = selectRotatingFirecrawlTargets(rotatingTargets, 3, new Date('2026-08-22T12:00:00Z'));
const rotationDayTwo = selectRotatingFirecrawlTargets(rotatingTargets, 3, new Date('2026-08-23T12:00:00Z'));
assert.equal(rotationDayOne.length, 3);
assert.equal(rotationDayTwo.length, 3);
assert.notDeepEqual(rotationDayOne, rotationDayTwo);
assert.deepEqual(new Set([...rotationDayOne, ...rotationDayTwo]), new Set(rotatingTargets));

const scraperConfigs = [
  ['scraper/firecrawl-gastro2.js', '.github/workflows/firecrawl-gastro-key1.yml', 'FIRECRAWL1_AGENT_TIMEOUT_SECONDS', 'FIRECRAWL1_MAX_CREDITS_PER_TARGET'],
  ['scraper/firecrawl-food3.js', '.github/workflows/firecrawl-food-key2.yml', 'FIRECRAWL2_AGENT_TIMEOUT_SECONDS', 'FIRECRAWL2_MAX_CREDITS_PER_TARGET'],
  ['scraper/firecrawl-consumables.js', '.github/workflows/firecrawl-consumables-key3.yml', 'FIRECRAWL3_AGENT_TIMEOUT_SECONDS', 'FIRECRAWL3_MAX_CREDITS_PER_TARGET'],
  ['scraper/firecrawl-instagram-direct4.js', '.github/workflows/firecrawl-instagram-key4.yml', 'FIRECRAWL4_AGENT_TIMEOUT_SECONDS', 'FIRECRAWL4_MAX_CREDITS_PER_TARGET'],
  ['scraper/firecrawl-instagram-gastro5.js', '.github/workflows/firecrawl-instagram-key5.yml', 'FIRECRAWL5_AGENT_TIMEOUT_SECONDS', 'FIRECRAWL5_MAX_CREDITS_PER_TARGET'],
];

for (const [sourcePath, workflowPath, timeoutVariable, creditVariable] of scraperConfigs) {
  const source = fs.readFileSync(sourcePath, 'utf8');
  const workflow = fs.readFileSync(workflowPath, 'utf8');
  assert.match(source, /runBoundedFirecrawlAgent\(/, `${sourcePath} must use bounded agent jobs`);
  assert.match(source, /searchFreshInstagramPosts\(/, `${sourcePath} must use Firecrawl Search before agent fallback`);
  assert.match(source, /mergeFirecrawlDealHistory\(/, `${sourcePath} must retain only rolling fresh history`);
  assert.match(source, /verifyFirecrawlDeals\(history\.deals/, `${sourcePath} must verify the merged history`);
  assert.doesNotMatch(source, /firecrawl\.agent\(/, `${sourcePath} must not start an unbounded waiter`);
  assert.ok(source.includes(timeoutVariable));
  assert.ok(source.includes(creditVariable));
  assert.ok(workflow.includes(`${timeoutVariable}:`));
  assert.ok(workflow.includes(`${creditVariable}:`));
  assert.match(workflow, /timeout-minutes:\s*\d+/);
}

const key1Source = fs.readFileSync('scraper/firecrawl-gastro2.js', 'utf8');
const key1Workflow = fs.readFileSync('.github/workflows/firecrawl-gastro-key1.yml', 'utf8');
assert.match(key1Source, /FIRECRAWL1_BROAD_AGENT_PASSES/);
assert.match(key1Source, /SEARCH_ONLY \? \[\] : BROAD_DISCOVERY_FOCUSES/);
assert.match(key1Source, /searchOnly: SEARCH_ONLY/);
assert.match(key1Workflow, /search_only:[\s\S]*type: boolean[\s\S]*default: false/);
assert.match(key1Workflow, /FIRECRAWL1_SEARCH_ONLY:/);
assert.match(key1Source, /kind: 'broad-agent'/);
assert.doesNotMatch(key1Source, /urls: \[url\]/, 'Key 1 broad discovery must not be constrained to one seed URL');
assert.doesNotMatch(key1Source, /\n\s*url: url,/, 'the ignored legacy singular url field must not return');
assert.match(key1Source, /searchFreshWebDeals\(/);
assert.match(key1Workflow, /FIRECRAWL1_BROAD_AGENT_PASSES: 4/);
assert.match(key1Workflow, /FIRECRAWL1_AGENT_TIMEOUT_SECONDS: 420/);
assert.match(key1Workflow, /FIRECRAWL1_MAX_CREDITS_PER_TARGET: 500/);
assert.match(key1Workflow, /timeout-minutes: 40/);
assert.match(key1Workflow, /group: firecrawl-gastro-key1/);
assert.match(key1Workflow, /commit-generated\.mjs --replace-conflicts/);
assert.match(key1Source, /instagram\.com\/explore\/tags\/gutscheinwien/);
assert.match(key1Source, /ikea\.com\/at\/de\/offers/);
assert.match(key1Source, /marktguru\.at\/c\/essensgutscheine/);
assert.match(key1Source, /höchstens zwei Deals von Wolt und höchstens zwei von Lieferando/);
assert.match(key1Source, /excluded-downstream-history/);

const key4Source = fs.readFileSync('scraper/firecrawl-instagram-direct4.js', 'utf8');
assert.match(key4Source, /searchFreshWebDeals\(/);

console.log('Firecrawl bounded-agent tests passed.');

const { accountAgentUsage }=await import('../scraper/firecrawl-agent-utils.js');
for (const scenario of ['reset','hung','cancel-hung','failed','no-credits']) {
  const jobs=[], cancellations=[];
  let polls=0;
  const run=runBoundedFirecrawlAgent({
    async startAgent(){jobs.push('only-one');return {id:'in-flight'};},
    async getAgentStatus(id) {
      assert.equal(id,'in-flight');
      if(scenario==='failed')return {status:'failed',error:'provider error',credits_used:0};
      if(scenario==='hung')return new Promise(()=>{});
      if(scenario==='reset'&&++polls===1)return {status:'processing',credits_used:13};
      throw Object.assign(Error('ECONNRESET'),{code:'ECONNRESET'});
    },
    async cancelAgent(id) {
      cancellations.push(id);
      if(scenario==='cancel-hung')return new Promise(()=>{});
      return true;
    },
  },{},{timeoutSeconds:scenario==='hung'?0.025:1,cancelTimeoutMs:25,sleep:async()=>{}});
  await assert.rejects(run,e=>{
    assert.equal(e.jobId,'in-flight');
    const stat={};
    assert.equal(accountAgentUsage(stat,e),scenario==='reset'?13:0);
    assert.equal(stat.creditsFinal,scenario==='failed');
    if(scenario==='failed')assert.equal(e.creditsUsed,0);
    else {
      assert.equal(stat.agentCancellationConfirmed,scenario!=='cancel-hung');
      assert.equal(e.creditsUsed,scenario==='reset'?13:null);
      assert.equal(e.code,scenario==='hung'?'firecrawl-agent-timeout':'ECONNRESET');
    }
    return true;
  });
  assert.equal(jobs.length,1);
  assert.deepEqual(cancellations,scenario==='failed'?[]:['in-flight']);
}
