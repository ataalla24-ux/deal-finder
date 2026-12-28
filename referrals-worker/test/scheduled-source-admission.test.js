import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { SOURCE_RECOVERY_LANES as lanes, claimScheduledSourceRun, recoverScheduledSources } from '../src/scheduled-source-recovery.js';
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
    if (url.endsWith('/attempts/1/jobs?per_page=10')) {
      if (f.jobError) return new Response('', { status: 503 });
      return Response.json(f.jobs);
    }
    if (url.includes('/variables/')) return Response.json({ value:f.enabled });
    if (url.includes('/runs?')) return Response.json({ workflow_runs: [f.current, ...f.history] });
    return Response.json({ state:f.state });
  };
  f.claim = (runId='100', clock=now, workflow=lanes[0].workflow) => {
    f.current = { id:runId, status:'in_progress', event:'workflow_dispatch', created_at:clock.toISOString(), run_started_at:clock.toISOString(), run_attempt:f.attempt || 1, ...f.currentFields };
    return claimScheduledSourceRun(f.env,{workflow,runId},{fetchImpl:f.fetchImpl,now:clock});
  };
  return f;
}

const manualTikTok = {
  event: 'workflow_dispatch', head_branch: 'main', path: '.github/workflows/tiktok-deals.yml',
  run_attempt: 1, display_title: 'TikTok manual deal scan',
};

test('a verified manual TikTok scan can follow a completed scan in the same slot without waiting', async () => {
  const f = fixture();
  assert.equal((await f.claim()).allowed, true);
  f.history = [{ ...f.current, status: 'completed', conclusion: 'success' }];
  f.currentFields = manualTikTok;
  assert.equal((await f.claim('101', new Date(+now + 1))).allowed, true);
  assert.equal((await f.claim('101', new Date(+now + 2))).reason, 'run-already-consumed');
  f.currentFields = { event: 'schedule' };
  assert.equal((await f.claim('102', new Date(+now + 3))).reason, 'source-cadence');
});

test('the TikTok manual exception requires exact GitHub metadata and never admits a rerun', async () => {
  for (const fields of [
    { event: 'schedule' }, { head_branch: 'diagnostic' }, { path: '.github/workflows/other.yml' },
    { display_title: 'TikTok Deal Scanner' }, { display_title: 'TikTok manual deal scan ' },
    { run_attempt: undefined }, { run_attempt: 2 },
  ]) {
    const f = fixture();
    assert.equal((await f.claim()).allowed, true);
    f.currentFields = { ...manualTikTok, ...fields };
    assert.equal((await f.claim('101', new Date(+now + 1))).allowed, false, JSON.stringify(fields));
    assert.equal(f.data.get('watchdog:scheduled-source:admission:tiktok-deals.yml').runId, '100');
  }
});

test('a manual TikTok scan still honors previous denials, active jobs and invalid evidence', async () => {
  const f = fixture();
  f.currentFields = manualTikTok;
  f.history = [{ id: '98', event: 'schedule', status: 'in_progress', created_at: now.toISOString() }];
  assert.equal((await f.claim()).reason, 'another-source-run-active');
  f.history = [];
  assert.equal((await f.claim()).reason, 'run-already-withheld');
  f.history = [{ id: '98', event: 'schedule', status: 'completed', created_at: 'malformed' }];
  await assert.rejects(f.claim('101'), /timestamp/);
  assert.equal(f.data.has('watchdog:scheduled-source:admission:tiktok-deals.yml'), false);
});

test('TikTok admission switches at the UTC slot boundary, with no watchdog delay or rolling hold', async () => {
  for (const time of ['05:15', '17:15']) {
    const slot = new Date('2026-12-03T' + time + ':00Z');
    const f = fixture();
    f.currentFields = { event: 'schedule' };
    assert.equal((await f.claim('100', new Date(+slot - 1))).allowed, true);
    assert.equal((await f.claim('101', slot)).allowed, true);
    assert.equal((await f.claim('102', new Date(+slot + 1))).reason, 'source-cadence');
    for (const delta of [-1, 0]) {
      const history = fixture();
      history.history = [{ event: 'schedule', id: '99', status: 'completed', created_at: new Date(+slot + delta).toISOString() }];
      const result = await history.claim('100', slot);
      if (delta < 0) assert.equal(result.allowed, true);
      else assert.equal(result.reason, 'recent-source-attempt');
    }
  }
});

test('all other sources retain their rolling minimum even with TikTok manual metadata', async () => {
  assert.equal(lanes.find(lane => lane.workflow === 'apify-discovery.yml').interval, 720);
  for (const { workflow, interval } of lanes.filter(lane => lane.workflow !== 'tiktok-deals.yml')) {
    const f = fixture();
    f.currentFields = manualTikTok;
    const next = +now + interval * 60_000;
    assert.equal((await f.claim('100', now, workflow)).allowed, true, workflow);
    assert.equal((await f.claim('101', new Date(next - 1), workflow)).reason, 'source-cadence', workflow);
    assert.equal((await f.claim('102', new Date(next), workflow)).allowed, true, workflow);
  }
});

test('catch-up then ordinary cron and later reruns cannot perform duplicate provider work', async () => {
  const f=fixture();let providerCalls=0;
  if ((await f.claim('100',new Date('2026-12-03T05:30:00Z'))).allowed) providerCalls++;
  f.currentFields = { event: 'schedule' };
  if ((await f.claim('101',new Date('2026-12-03T05:35:00Z'))).allowed) providerCalls++;
  if ((await f.claim('100',new Date('2026-12-04T05:15:00Z'))).allowed) providerCalls++;
  assert.equal(providerCalls,1);
  assert.equal((await f.claim('102',new Date('2026-12-03T17:15:00Z'))).allowed,true,'next slot may admit a new run');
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
  assert.equal((await f.claim('101',new Date('2026-12-03T05:14:59Z'))).allowed,false);
  f.history=[{id:'101',status:'completed',event:'schedule',created_at:'2026-12-03T05:14:59Z'}];
  assert.equal((await f.claim('102',new Date('2026-12-03T05:15:00Z'))).allowed,true,'a known denied run cannot renew the prior admission time');
  assert.equal((await f.claim('101',new Date('2026-12-04T17:10:00Z'))).allowed,false,'a withheld run cannot be rerun into permission');
});

async function admissionOnly(workflow, conclusion = 'failure') {
  const f = fixture();
  const yaml = await readFile(new URL(`../../.github/workflows/${workflow}`, import.meta.url), 'utf8');
  const names = [...yaml.split('\njobs:\n')[1].matchAll(/^  ([a-z0-9-]+):\s*$/gm)].map(match => match[1]);
  // Only the reviewed Key 3 shape may have a job before admission.
  const key3 = workflow === 'firecrawl-consumables-key3.yml';
  if (key3) {
    assert.deepEqual(names, ['review-saved', 'source-admission', 'consumables']);
    names.shift();
  }
  assert.equal(names.shift(), 'source-admission');
  if (key3) names.unshift('review-saved');
  assert.ok(names.length);
  const admission = yaml.split('\n  source-admission:')[1].split(/\n  \S/)[0];
  const actions = [...admission.matchAll(/^ +(?:- )?(?:uses|run): (.+)$/gm)].map(match => match[1]);
  const audit = ['apify-discovery.yml', 'food-provider-discovery.yml'].includes(workflow);
  assert.deepEqual(actions, [...(audit ? [`echo 'allowed=true' >> "$GITHUB_OUTPUT"`] : []),
    'actions/checkout@v4', 'actions/setup-node@v4', 'node scripts/claim-scheduled-source.mjs']);
  const at = new Date(+now - 60_000).toISOString();
  const run = { id: 99, status: 'completed', event: 'schedule', conclusion, run_attempt: 1, head_branch: 'main',
    head_sha: 'a'.repeat(40), path: `.github/workflows/${workflow}`, created_at: at, run_started_at: at, updated_at: at };
  const common = { run_id: 99, run_attempt: 1, head_sha: run.head_sha, head_branch: 'main', status: 'completed' };
  const steps = ['Set up job', ...actions.map(action => 'Run ' + action), 'Post Run actions/setup-node@v4',
    'Post Run actions/checkout@v4', 'Complete job'].map(name => ({ name, status: 'completed',
    conclusion: name.startsWith('Run echo') ? 'skipped' : name.startsWith('Run node') ? conclusion : 'success' }));
  f.history = [run];
  f.jobs = { total_count: 1 + names.length, jobs: [
    { ...common, id: 1, name: 'source-admission', conclusion, steps },
    ...names.map((name, i) => ({ ...common, id: i + 2, name, conclusion: 'skipped', steps: [] })),
  ] };
  return f;
}

test('all 13 actual workflow shapes require complete skipped jobs for a missing denial receipt', async () => {
  for (const { workflow } of lanes) {
    for (const conclusion of ['failure', 'success']) {
      const f = await admissionOnly(workflow, conclusion);
      assert.equal((await f.claim('100', now, workflow)).allowed, true, workflow + ' ' + conclusion);
      assert.equal((await f.claim('101', now, workflow)).allowed, false);
    }
  }
});

test('partial, changed or ambiguous evidence continues to consume the interval', async () => {
  const mutate = [
    (run) => { run.run_attempt = 2; }, (run) => { run.head_branch = 'other'; },
    (run) => { run.conclusion = 'cancelled'; }, (run) => { run.path = '.github/workflows/other.yml'; },
    (run) => { run.updated_at = 'bad'; }, (_, proof) => { proof.total_count++; },
    (_, proof) => { proof.jobs.pop(); proof.total_count--; },
    (_, proof) => { proof.jobs[1].head_sha = 'b'.repeat(40); },
    (_, proof) => { proof.jobs[1].run_id++; }, (_, proof) => { proof.jobs[1].run_attempt++; },
    (_, proof) => { proof.jobs[1].name = 'unexpected'; }, (_, proof) => { proof.jobs[1].conclusion = 'failure'; },
    (_, proof) => { proof.jobs[1].steps.push({ name: 'provider', conclusion: 'success' }); },
    (_, proof) => { proof.jobs[0].steps.push({ name: 'provider', status: 'completed', conclusion: 'success' }); },
    (_, proof) => { proof.jobs[0].steps[3].conclusion = 'success'; },
  ];
  for (const change of mutate) {
    const f = await admissionOnly(lanes[0].workflow);
    change(f.history[0], f.jobs);
    assert.equal((await f.claim()).reason, 'recent-source-attempt', String(change));
    assert.equal(f.data.has('watchdog:scheduled-source:admission:tiktok-deals.yml'), false);
  }
  const f = await admissionOnly(lanes[0].workflow);
  f.jobError = true;
  await assert.rejects(f.claim(), /503/);
  assert.equal(f.data.size, 0);
});

test('failed negative receipt never grants access or shifts the previous real admission', async () => {
  const workflow = 'apify-discovery.yml';
  const f = await admissionOnly(workflow, 'success');
  const original = { runId: '90', claimedAt: new Date(+now - 720 * 60_000).toISOString() };
  const key = 'watchdog:scheduled-source:admission:' + workflow;
  f.data.set(key, original);
  f.breakWrite = true;
  assert.deepEqual(await f.claim('99', new Date(+now - 1), workflow), { allowed: false, reason: 'source-cadence', receiptStored: false });
  assert.equal(f.fetchCalls, 0);
  assert.deepEqual(f.data.get(key), original);
  f.attempt = 2;
  assert.equal((await f.claim('99', now, workflow)).reason, 'run-already-attempted');
  f.attempt = 1;
  await assert.rejects(f.claim('100', now, workflow), /write failed/);
  f.breakWrite = false;
  assert.equal((await f.claim('100', now, workflow)).allowed, true);
});

test('a later admission cannot hide a real source attempt behind a skipped one', async () => {
  const f = await admissionOnly(lanes[0].workflow);
  f.history.push({ ...f.history[0], id: 98, run_attempt: 2 });
  assert.equal((await f.claim()).reason, 'recent-source-attempt');
  assert.equal(f.fetchCalls, 2, 'no additional reads for unprovable history');
});

test('admission POST reports only HTTP status on failure and never retries', async () => {
  let posts = 0;
  await assert.rejects(claimSourceAdmission({ workflow: lanes[0].workflow, runId: '101',
    apiBase: 'https://worker.example', token: 'test', fetchImpl: async () => {
      posts++; return new Response('private failure details', { status: 503 });
    } }), { message: 'Source admission unavailable (HTTP 503)' });
  assert.equal(posts, 1);
});

test('Apify 2 failures identify only a fixed phase and never replay or authorize a scan', async () => {
  const savedFetch = globalThis.fetch;
  try {
    for (const phase of ['storage-read', 'github-check', 'claim-write', 'claim-readback']) {
      const f = fixture();
      const runId = '49178463133';
      f.current = { id: runId, status: 'in_progress', run_attempt: 1 };
      globalThis.fetch = f.fetchImpl;
      if (phase === 'storage-read') f.env.REFERRAL_KV.get = async () => { throw Error('private storage message'); };
      if (phase === 'github-check') globalThis.fetch = async () => new Response('private response', { status: 503 });
      if (phase === 'claim-write') f.breakWrite = true;
      if (phase === 'claim-readback') f.breakReadback = true;
      let claims = 0;
      const config = { workflow: 'apify-discovery.yml', runId, apiBase: 'https://worker.example', token: 'fixture-sync' };
      await assert.rejects(claimSourceAdmission({ ...config, fetchImpl: async (url, init) => {
        claims++;
        const response = await worker.fetch(new Request(url, init), f.env);
        assert.equal(response.status, 503);
        assert.equal(response.headers.get('X-Source-Admission-Phase'), phase);
        assert.deepEqual(await response.clone().json(), { ok: false, error: 'Source admission unavailable' });
        return response;
      }}), { message: `Source admission unavailable (HTTP 503) [${phase}]` });
      assert.equal(claims, 1);
      const saved = f.data.get('watchdog:scheduled-source:admission:apify-discovery.yml');
      assert.equal(saved?.runId, phase === 'claim-readback' ? runId : undefined);
      if (saved) {
        f.breakReadback = false;
        assert.equal((await f.claim(runId, new Date(), config.workflow)).reason, 'run-already-consumed');
      }
    }
  } finally { globalThis.fetch = savedFetch; }
});

test('unrecognized diagnostics are neither logged nor used as authorization', async () => {
  await assert.rejects(claimSourceAdmission({ workflow: lanes[1].workflow, runId: '101',
    apiBase: 'https://worker.example', token: 'test', fetchImpl: async () => new Response('private failure details',
      { status: 503, headers: { 'X-Source-Admission-Phase': 'claim-write private message' } }),
  }), { message: 'Source admission unavailable (HTTP 503)' });
});

test('Key 3 requires complete proof that both other jobs were skipped', async () => {
  const workflow = 'firecrawl-consumables-key3.yml';
  for (const change of [
    job => { job.conclusion = 'success'; },
    job => { job.conclusion = 'failure'; },
    job => { job.steps.push({ name:'Unverified step', status:'completed' }); },
    job => { job.name = 'unexpected'; },
    job => { job.head_sha = 'b'.repeat(40); },
    (_, proof) => { proof.jobs.splice(1,1); proof.total_count--; },
    (_, proof) => { proof.jobs.splice(2,1); proof.total_count--; },
    (_, proof) => { proof.jobs[2].conclusion = 'success'; },
    (_, proof) => { proof.jobs[2].name = 'review-saved'; },
  ]) {
    const f = await admissionOnly(workflow);
    const review = f.jobs.jobs.find(job=>job.name === 'review-saved');
    change(review, f.jobs);
    assert.equal((await f.claim('100', now, workflow)).reason, 'recent-source-attempt', String(change));
    assert.equal(f.data.has('watchdog:scheduled-source:admission:' + workflow), false);
  }
});

const key3 = 'firecrawl-consumables-key3.yml';
const key3Claim = 'watchdog:scheduled-source:admission:' + key3;

async function savedReview() {
  const f = await admissionOnly(key3, 'success');
  Object.assign(f.history[0], { workflow_id:236403355, event:'workflow_dispatch',
    display_title:'Firecrawl Key 3 - Consumables' });
  const [gate, review] = f.jobs.jobs;
  Object.assign(gate, { conclusion:'skipped', steps:[] });
  const names = ['Set up job','Run actions/checkout@v4','Run actions/setup-node@v4','Run npm ci',
    'Test offline recovery and encrypted storage','Recheck only previously saved raw results',
    'Post Run actions/setup-node@v4','Post Run actions/checkout@v4','Complete job'];
  Object.assign(review, { conclusion:'success', steps:names.map((name,i)=>({
    number:i<6 ? i+1 : i+5, name, status:'completed', conclusion:'success',
  })) });
  return f;
}

test('the audited saved-only job still uses no Firecrawl client or network verification',async()=>{
  const yaml = await readFile(new URL('../../.github/workflows/'+key3, import.meta.url),'utf8');
  // Named steps cannot reveal a changed command. Require review of any change
  // to the job that issues this receipt, including its inputs and permissions.
  const body = yaml.replaceAll('\r\n','\n').split('  review-saved:\n')[1].split('  source-admission:\n')[0];
  assert.equal(createHash('sha256').update(body).digest('hex'),
    '266ef794b117f967e9def83f34fd40a00b7062ef8cb718c0c9f7af94ec33a84d');
  const code = await readFile(new URL('../../scraper/firecrawl-consumables.js', import.meta.url),'utf8');
  assert.ok(code.includes("const savedOnly = process.argv.includes('--review-saved')"));
  assert.ok(code.includes('const firecrawl = savedOnly ? null : new Firecrawl'));
  assert.ok(code.includes('savedOnly ? reviewStored() : main()'));
  const saved = code.split('async function reviewStored()')[1].split('async function main()')[0];
  assert.match(saved,/maxNetworkVerifications:\s*0\b/);
  assert.doesNotMatch(saved,/\bfetch\s*\(|\bfirecrawl\.|\.resume\(/);
});

test('a complete saved-only review can be followed by one regular admission within the existing GET budget',async()=>{
  const f=await savedReview();
  f.jobs.jobs.reverse();
  assert.equal((await f.claim('100',now,key3)).allowed,true);
  assert.equal(f.fetchCalls,3);
  assert.equal(f.data.get(key3Claim).runId,'100');
  assert.equal((await f.claim('101',now,key3)).reason,'source-cadence');
  assert.equal(f.fetchCalls,3);
});

test('a saved-only review never masks partial, altered, failed, or actual provider work',async()=>{
  for(const change of [
    r=>r.workflow_id++, r=>r.event='schedule', r=>r.event='push', r=>r.event='unknown',
    r=>r.display_title='TikTok browser candidate import', r=>r.display_title='other',
    r=>r.head_branch='other', r=>r.head_sha='b'.repeat(40), r=>r.run_attempt=2,
    r=>r.conclusion='failure', r=>r.path='.github/workflows/other.yml', r=>r.updated_at='bad',
    (_,g)=>g.steps.push({name:'claim'}), (_,g)=>g.conclusion='success',
    (_,g,r)=>r.steps.pop(), (_,g,r)=>r.steps[5].name='Run search', (_,g,r)=>r.steps[4].number++,
    (_,g,r)=>r.steps[4].conclusion='failure', (_,g,r)=>r.steps[6].status='in_progress',
    (_,g,r)=>r.steps.push(r.steps[0]), (_,g,r)=>r.id=g.id, (_,g,r)=>r.run_id++,
    (_,g,r)=>r.conclusion='failure', (_,g,r)=>r.run_attempt++, (_,g,r)=>r.status='queued',
    (_,g,r)=>r.head_branch='other', (_,g,r)=>r.head_sha='c'.repeat(40),
    (_,g,r,c)=>c.conclusion='success', (_,g,r,c)=>c.steps.push({name:'provider'}),
    (_,g,r,c)=>c.name='review-saved', (_,g,r,c,p)=>p.total_count++,
    (_,g,r,c,p)=>{p.total_count--;p.jobs.pop();},
    (_,g,r,c,p)=>{p.total_count++;p.jobs.push({...g,id:4,name:'other'});},
  ]){
    const f=await savedReview();
    change(f.history[0],...f.jobs.jobs,f.jobs);
    assert.equal((await f.claim('100',now,key3)).reason,'recent-source-attempt',String(change));
    assert.equal(f.data.has(key3Claim),false);
    assert.ok(f.fetchCalls<=3);
  }
  const f=await savedReview();
  f.jobError=true;
  await assert.rejects(f.claim('100',now,key3),/503/);
  assert.equal(f.data.size,0);
});

test('a previous Key 3 search or claim, or three recent attempts, always retain the original protection',async()=>{
  const recent = new Date(+now-86400000+1).toISOString();
  for (const n of [1,2]) {
    const f=await savedReview();
    for(let i=0;i<n;i++) f.history.push({...f.history[0],id:98-i,event:'schedule',
      created_at:recent,run_started_at:recent,updated_at:recent});
    assert.equal((await f.claim('100',now,key3)).reason,'recent-source-attempt');
    assert.equal(f.fetchCalls,n===1?4:2);
    assert.equal(f.data.has(key3Claim),false);
  }
  const f=await savedReview();
  f.data.set(key3Claim,{runId:'98',claimedAt:recent});
  assert.equal((await f.claim('100',now,key3)).reason,'source-cadence');
  assert.equal(f.fetchCalls,0);
  assert.equal((await f.claim('101',new Date(+now+1),key3)).allowed,true);
});

test('the watchdog recovers only proven skipped provider work and writes one intent',async()=>{
  for(const ran of [false,true]) {
    const f=await savedReview();
    if(ran) f.jobs.jobs[2].conclusion='success';
    const prefix='watchdog:scheduled-source:';
    const request = async()=>{
      f.data.set(prefix+'cursor',{next:lanes.findIndex(l=>l.workflow===key3)});
      const result = await recoverScheduledSources(f.env,{now,maxChecks:1,fetchImpl:async(url,init)=>{
        if(url.endsWith('/dispatches')) {
          assert.equal(init.method,'POST');
          assert.deepEqual(JSON.parse(init.body),{ref:'main'});
          posts++; return new Response(null,{status:204});
        }
        if(url.includes('/runs?')){ f.fetchCalls++; return Response.json({workflow_runs:f.history}); }
        return f.fetchImpl(url);
      }});
      return result[0].action;
    };
    let posts=0;
    assert.equal(await request(),ran?'recent':'requested');
    assert.equal(f.fetchCalls,3);
    if(!ran)assert.equal(await request(),'cooldown');
    assert.equal(posts,ran?0:1);
    assert.equal(f.data.has(prefix+key3),!ran);
  }
});
