import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { SOURCE_RECOVERY_LANES as lanes, claimScheduledSourceRun } from '../src/scheduled-source-recovery.js';
import { claimSourceAdmission } from '../../scripts/claim-scheduled-source.mjs';
import worker from '../src/index.js';
const now = new Date('2026-12-03T05:10:00Z');
function fixture() {
  const data = new Map();
  const f = { data, history: [], enabled: 'true', state: 'active', breakWrite: false, breakReadback: false, fetchCalls: 0 };
  f.env = { GITHUB_WORKFLOW_TOKEN: 'fixture', COMMUNITY_SYNC_TOKEN: 'fixture-sync', REFERRAL_KV: {
    async get(key) { const result = data.get(key); return f.breakReadback && result?.runId ? null : result || null; },
    async put(key, raw) { if(f.breakWrite) throw Error('write failed'); data.set(key, JSON.parse(raw)); },
  } };
  f.fetchImpl = async url => {
    f.fetchCalls++;
    if (url.includes('/variables/')) return Response.json({ value:f.enabled });
    if (url.includes('/runs?')) return Response.json({ workflow_runs: [f.current, ...f.history] });
    return Response.json({ state:f.state });
  };
  f.claim = (runId='100', clock=now, workflow=lanes[0].workflow) => {
    f.current = { id:runId, status:'in_progress', event:'workflow_dispatch', created_at:clock.toISOString(), run_started_at:clock.toISOString(), run_attempt:1 };
    return claimScheduledSourceRun(f.env,{workflow,runId},{fetchImpl:f.fetchImpl,now:clock});
  };
  return f;
}

test('catch-up then ordinary cron and later reruns cannot perform duplicate provider work', async () => {
  const f=fixture();let providerCalls=0;
  if ((await f.claim()).allowed) providerCalls++;
  if ((await f.claim('101',new Date('2026-12-03T05:15:00Z'))).allowed) providerCalls++;
  if ((await f.claim('100',new Date('2026-12-04T05:15:00Z'))).allowed) providerCalls++;
  assert.equal(providerCalls,1);
  assert.equal((await f.claim('102',new Date('2026-12-03T17:10:00Z'))).allowed,true,'next minimum interval may admit a new run');
  assert.equal((await f.claim('101',new Date('2026-12-04T17:10:00Z'))).reason,'run-already-consumed');
});

test('old-branch starts seed admission and active runs, source pauses and disabled workflows block it',async()=>{
  const f=fixture();
  f.history=[{id:'99',status:'completed',event:'workflow_dispatch',head_branch:'old-diagnostic',created_at:'2026-12-01T00:00:00Z',run_attempt:2,run_started_at:'2026-12-03T05:00:00Z'}];
  assert.equal((await f.claim()).reason,'recent-source-attempt');assert(f.data.has('watchdog:scheduled-source:denied:tiktok-deals.yml'));
  f.history[0].status='in_progress';assert.equal((await f.claim('101')).reason,'another-source-run-active');
  f.history=[];f.enabled='false';assert.equal((await f.claim('102',now,'apify-discovery.yml')).reason,'source-paused');
  f.state='disabled_manually';assert.equal((await f.claim('103')).reason,'workflow-disabled');
});

test('ambiguous writes/readbacks and malformed clocks never grant source execution',async()=>{
  for(const field of ['breakWrite','breakReadback']) { const f=fixture();f[field]=true;await assert.rejects(f.claim()); }
  const f=fixture();f.data.set('watchdog:scheduled-source:admission:tiktok-deals.yml',{runId:'99',claimedAt:'bad'});
  await assert.rejects(f.claim(),/Invalid saved/);
  await assert.rejects(claimScheduledSourceRun(f.env,{workflow:'other.yml',runId:'100'}));
});

test('claim client never treats timeout, bad HTTP, malformed response or wrong receipt as permission',async()=>{
  const config={workflow:'tiktok-deals.yml',runId:'100',apiBase:'https://worker.example',token:'fixture'};
  for(const fetchImpl of [async()=>{throw Error('response lost');},async()=>new Response('',{status:503}),async()=>Response.json({ok:true}),async()=>Response.json({ok:true,allowed:true,workflow:'tiktok-deals.yml',runId:'101'})]) {
    await assert.rejects(claimSourceAdmission({...config,fetchImpl}));
  }
  assert.equal(await claimSourceAdmission({...config,fetchImpl:async(_url,init)=>{
    assert.equal(init.redirect,'error');assert.equal(JSON.parse(init.body).runId,'100');
    return Response.json({ok:true,allowed:false,reason:'source-cadence'});
  }}),false);
  assert.equal(await claimSourceAdmission({...config,fetchImpl:async()=>Response.json({ok:true,allowed:true,workflow:config.workflow,runId:config.runId})}),true);
});

test('authenticated route rejects unauthenticated claims and malformed bodies before admission',async()=>{
  const f=fixture();
  assert.equal((await worker.fetch(new Request('https://worker.example/api/discovery/source-run-claim',{method:'POST',body:'{}'}),f.env)).status,401);
  const headers={authorization:'Bearer fixture-sync'};
  assert.equal((await worker.fetch(new Request('https://worker.example/api/discovery/source-run-claim',{method:'POST',headers,body:'invalid'}),f.env)).status,400);
  assert.equal((await worker.fetch(new Request('https://worker.example/api/discovery/source-run-claim',{method:'POST',headers,body:'x'.repeat(1025)}),f.env)).status,413);
  assert.equal(f.data.size,0);
});

test('all recovered source workflows gate real scans, preserve cron/concurrency and exempt only explicit audits/imports',async()=>{
  assert.equal(lanes.length,13);assert(!lanes.some(row=>row.workflow==='validate-live-deals.yml'));
  for(const lane of lanes) {
    const yaml=await readFile(new URL(`../../.github/workflows/${lane.workflow}`,import.meta.url),'utf8');
    assert.match(yaml,/source-admission:\n/);assert.match(yaml,/needs: source-admission\n/);
    assert.match(yaml,/needs\.source-admission\.outputs\.allowed == 'true'/);
    assert.match(yaml,/run: node scripts\/claim-scheduled-source\.mjs/);
    assert.match(yaml,/COMMUNITY_SYNC_TOKEN: \$\{\{ secrets\.COMMUNITY_SYNC_TOKEN \}\}/);
    assert.match(yaml,/cancel-in-progress: false/);
    if(['apify-discovery.yml','food-provider-discovery.yml'].includes(lane.workflow)) assert.match(yaml,/inputs\.mode == 'audit'/);
    else assert.doesNotMatch(yaml,/steps\.audit\.outputs/);
    if(lane.workflow==='tiktok-deals.yml') assert.doesNotMatch(yaml.split('  import-browser-posts:')[1],/source-admission/);
  }
});

test('lost authenticated claim response remains consumed and cannot permit any provider request',async()=>{
  const f=fixture(),clock=new Date();
  f.current={id:'100',status:'in_progress',event:'workflow_dispatch',created_at:clock.toISOString(),run_started_at:clock.toISOString()};
  const savedFetch=globalThis.fetch;globalThis.fetch=f.fetchImpl;
  let providerCalls=0;
  const config={workflow:'tiktok-deals.yml',runId:'100',apiBase:'https://worker.example',token:'fixture-sync'};
  try {
    await assert.rejects(claimSourceAdmission({...config,fetchImpl:async(url,init)=>{
      const response=await worker.fetch(new Request(url,init),f.env);
      assert.equal((await response.json()).allowed,true);
      throw Error('acknowledgement lost after durable claim');
    }}));
    if(await claimSourceAdmission({...config,fetchImpl:(url,init)=>worker.fetch(new Request(url,init),f.env)}))providerCalls++;
    assert.equal(providerCalls,0);
    assert.equal(f.data.get('watchdog:scheduled-source:admission:tiktok-deals.yml').runId,'100');
  }finally{globalThis.fetch=savedFetch;}
});

test('current head run proceeds despite a newer queued run; denied runs never renew the cadence clock',async()=>{
  const f=fixture();
  f.history=[{id:'101',status:'queued',event:'schedule',created_at:'2026-12-03T05:10:00Z'}];
  assert.equal((await f.claim()).allowed,true);
  assert.equal((await f.claim('101',new Date('2026-12-03T05:15:00Z'))).allowed,false);
  f.history=[{id:'101',status:'completed',event:'schedule',created_at:'2026-12-03T05:15:00Z'}];
  assert.equal((await f.claim('102',new Date('2026-12-03T17:10:00Z'))).allowed,true,'a known denied run cannot renew the prior admission time');
  assert.equal((await f.claim('101',new Date('2026-12-04T17:10:00Z'))).allowed,false,'a withheld run cannot be rerun into permission');
});
