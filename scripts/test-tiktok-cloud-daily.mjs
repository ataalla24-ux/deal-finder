import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyTikTokCounter } from '../scraper/tiktok-daily-coverage.js';
import { cloudLoginAdmission, claimCloudLogin, TIKTOK_AUTH_BOOTSTRAP_ID } from '../scraper/tiktok-cloud-auth-control.js';
import { recordTikTokAuthStop, passportBarrier } from '../scraper/tiktok-cloud-login-diagnostics.js';

const secret = Buffer.alloc(32, 53).toString('base64');
const started = new Date('2026-12-14T10:00:00Z');
const url = i => 'https://www.tiktok.com/@test/video/' + (7710000000000000000n + BigInt(i));
const initial = () => dailyTikTokCounter({ secret, started, runId: '51' });
function one() {
  const c = initial();
  for (let i=0; i<700; i++) c.observe(url(i));
  const { summary, receipt } = c.finish(started);
  return { secret, started: new Date(+started + 3600000), runId: '52', proof: receipt,
    previous: { runProvenance: { runId: '51' }, finishedAt: started.toISOString(), dailyCoverage: summary } };
}
test('Vienna day counts real IDs once across sources, aliases and runs and never publishes IDs', () => {
  const args = one();
  const c = dailyTikTokCounter(args);
  for (let i=600; i<1200; i++) c.observe(url(i));
  c.observe(url(615).replace('test','other'));
  c.observe('https://example.org/@test/video/7770000000000000000');
  const result = c.finish(args.started);
  assert.deepEqual(c.runCoverage(), { target: 1200, uniqueChecked: 600, targetReached: false });
  assert.deepEqual(result.summary, {day:'2026-12-14', target:1200, continuity:'continued',
    checkedThisRun:600, addedThisRun:500, uniqueChecked:1200, targetReached:true});
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.doesNotMatch(JSON.stringify(result), /7710000000000000|tiktok\.com|@test/);
});
test('a missing, tampered, different-key or wrong-run receipt cannot inflate the count', () => {
  const a = one();
  for (const changes of [{proof:null}, {proof:{...a.proof,values:[...a.proof.values,'x'.repeat(43)]}},
      {secret:Buffer.alloc(32,23).toString('base64')},{previous:{...a.previous,runProvenance:{runId:'99'}}}]) {
    const c = dailyTikTokCounter({...a,...changes});
    c.observe(url(1));
    const {summary}=c.finish(a.started);
    assert.equal(summary.uniqueChecked,1);
    assert.equal(summary.continuity,'partial');
    assert.equal(summary.targetReached,false);
  }
});
test('lower bound at Vienna midnight and no cross-day reuse', () => {
  const a = one();
  const midnight = new Date('2026-12-14T23:00:00Z');
  assert.equal(dailyTikTokCounter(a).finish(midnight).summary.uniqueChecked,null);
  const next = dailyTikTokCounter({...a,started:midnight});
  assert.equal(next.finish(midnight).summary.uniqueChecked,0);
});
test('migration accepts only a complete public set of dated originals', () => {
  const a=one();
  const previous = {...a.previous, dailyCoverage:undefined, startedAt:started.toISOString(), accepted:0,
    cloudSession:{authenticated:false}, coverage:{directRowsChecked:0,publicPagesWithDatedOriginal:1,
      publicPageAttempts:1,uniquePublicVideosChecked:1}, rejected:[{url:url(1)}]};
  const count = changes => dailyTikTokCounter({...a,proof:null,previous:{...previous,...changes}}).finish(a.started).summary.uniqueChecked;
  assert.equal(count({}),1);
  assert.equal(count({accepted:1}),0);
  assert.equal(count({cloudSession:{authenticated:true}}),0);
  assert.equal(count({coverage:{...previous.coverage,publicPagesWithDatedOriginal:0}}),0);
});
test('explicit one-run approval is bounded in time, respects preceding holds and preserves its history', () => {
  const env = {GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'ataalla24-ux/deal-finder',GITHUB_REF:'refs/heads/main',
    GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_RUN_ID:'71'};
  const opts={env, now:started,credentialsAvailable:true,keyAvailable:true,artifactLookup:'absent'};
  const previousAttempt={completedAt:'2026-12-12T21:40:09Z',outcome:'rate-limited',retryAfterProvided:false,authResponsesComplete:true};
  const state={version:1,bootstrapId:TIKTOK_AUTH_BOOTSTRAP_ID,attempt:null,previousAttempt,
    notBefore:'2026-12-12T21:40:10Z',expiresAt:'2026-12-15T00:00:00Z'};
  assert.equal(cloudLoginAdmission(state,opts),'eligible-once');
  assert.equal(cloudLoginAdmission(state,{...opts,now:new Date(state.expiresAt)}),'bootstrap-expired');
  assert.equal(cloudLoginAdmission(state,{...opts,now:new Date(state.notBefore)}),'eligible-once');
  assert.equal(cloudLoginAdmission({...state, previousAttempt:{...previousAttempt,authResponsesComplete:false}},
    {...opts,now:new Date('2026-12-13T21:00:00Z')}),'previous-login-hold');
  for (const retryAfterProvided of [true,undefined]) assert.equal(cloudLoginAdmission({...state,
    previousAttempt:{...previousAttempt,retryAfterProvided}},opts),'previous-login-hold');
  const claim=claimCloudLogin(state,opts);
  assert.deepEqual(claim.previousAttempt,previousAttempt);
  assert.equal(cloudLoginAdmission(claim,opts),'bootstrap-not-armed');
});
test('unexpected Passport endpoints still stop on rate limit, security or verification signals', () => {
  const block = {};
  for(const errorCategory of ['rate-limited','otp-required','challenge-required','none']) recordTikTokAuthStop(block,{errorCategory});
  assert.deepEqual(block,{rateLimited:true,otp:true,challenge:true});
  recordTikTokAuthStop(block,{httpStatus:429,retryAfterProvided:true});
  assert.equal(block.retryAfter,true);
});
test('new responses arriving while a check drains also need to complete', async () => {
  const b = passportBarrier();
  b.start(1);
  const result=b.ready();
  b.start(2); b.settle(1);
  assert.equal(b.isReady(),false);
  setImmediate(()=>b.settle(2));
  assert.equal(await result,true);
});
test('unreadable, missing and excess replies cannot permit a password submission or session export', async () => {
  for(const signal of ['failed','timeout','overflow']){
    const b = passportBarrier({timeout:10,limit:1});
    b.start(1);
    if(signal==='failed') b.settle(1,true);
    if(signal==='overflow') { b.start(2); b.settle(1); }
    assert.equal(await b.ready(),false);
    b.settle(1);
    assert.equal(b.isReady(),false);
  }
});
