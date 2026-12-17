import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runSignedIn } from './run-tiktok-signed-in.mjs';

function fixture(t) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-preview-test-'));
  fs.mkdirSync(path.join(workDir, 'Browser'), { mode: 0o700 });
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const time = Math.floor(Date.now() / 1000) - 3600;
  const post = {
    url: 'https://www.tiktok.com/@cafemilano/video/' + ((BigInt(time) << 32n) | 1n),
    caption: 'Zweiter Kaffee gratis bei Cafe Milano. Kaiserstraße 105, 1070 Wien.',
    createTime: new Date(time * 1000).toISOString(),
  };
  const result = { posts: [post], errors: [], stop: null, previewCount: 1200, queryCount: 32, videoCount: 1 };
  const log = [];
  const calls = [];
  const configs = [];
  const options = {
    workDir, log: value => log.push(value),
    open: async () => ({ pages: () => [{}], close: async () => {} }),
    collect: async (_page, config) => { configs.push(config); return result; },
    api: (url, body) => { calls.push({ url, body }); return { workflow_run_id: 123 }; },
  };
  const file = name => path.join(workDir, name);
  return { options, file, result, post, log, calls, configs };
}

test('scheduled mode catches up only the current Vienna slot once with no run during installation', async t => {
  const { options, file, result, calls, configs, log } = fixture(t);
  result.posts = [];
  options.scheduleFrom = '2026-12-16T09:00:00.000Z';
  const run = date => runSignedIn('scheduled', { ...options, clock: () => new Date(date) });
  await run('2026-12-16T09:01Z');
  await run('2026-12-16T17:14Z');
  assert.equal(configs.length, 0);
  assert(!fs.existsSync(file('scheduled-slot.json')));
  await run('2026-12-16T17:15Z');
  await run('2026-12-16T17:16Z');
  assert.equal(log.at(-1).status, 'schedule-already-attempted');
  await run('2026-12-17T03:00Z');
  assert.equal(configs.length, 1);
  await run('2026-12-17T09:13Z');
  await run('2026-12-17T09:14Z');
  assert.equal(configs.length, 2);
  assert.equal(fs.statSync(file('scheduled-slot.json')).mode & 0o077, 0);
  await run('2026-12-18T11:15Z');
  assert.equal(configs.length, 2);
  await run('2027-07-01T04:14Z');
  assert.equal(configs.length, 2);
  await run('2027-07-01T04:15Z');
  await run('2027-07-01T16:15Z');
  assert.equal(configs.length, 4);
  assert.equal(calls.length, 0);
});

test('scheduled mode respects holds and failed attempts across restarts without a second browser or delivery', async t => {
  const {options, file, log, calls} = fixture(t);
  let visits = 0;
  options.open = async () => { visits++; throw Error('interrupted'); };
  options.clock = () => new Date('2026-12-16T09:13:00.000Z');
  options.scheduleFrom = '2026-12-15T17:00:00.000Z';
  const run = () => runSignedIn('scheduled', options);
  const write = data => fs.writeFileSync(file('run-state.json'), JSON.stringify(data), {mode:0o600});
  write({status:'access-challenge', nextRetryAt:'2026-12-16T09:14:00.000Z'});
  await run();
  assert.equal(log.at(-1).status, 'browser-cooldown');
  assert.equal(fs.existsSync(file('scheduled-slot.json')), false);
  write({status:'access-challenge', nextRetryAt:'bad'});
  await assert.rejects(run(), /invalid-browser-schedule-time/);
  write({checkedAt:'2026-12-16T05:15:00.000Z'});
  await run();
  assert.equal(log.at(-1).status, 'schedule-already-attempted');
  assert.equal(visits, 0);
  write({checkedAt:'2026-12-15T17:15:00.000Z'});
  await assert.rejects(run(), /interrupted/);
  await run();
  assert.equal(log.at(-1).status, 'schedule-already-attempted');
  assert.equal(calls.length, 0);
  assert.equal(visits, 1);
});

test('probe stays small and audit exercises the full scan without dispatch, cursor change or preview persistence', async t => {
  const { options, calls, file, configs, log } = fixture(t);
  await runSignedIn('probe', options);
  await runSignedIn('audit', options);
  assert.deepEqual(configs.map(v => [v.previewFirst, v.keywords.length, v.maxPosts]), [[false, 1, 3], [true, 48, 16]]);
  assert.equal(calls.length, 0);
  assert.equal(log.at(-1).offerPosts, 1);
  const state = JSON.parse(fs.readFileSync(file('run-state.json')));
  assert.equal(state.previewCursor, 0);
  assert.deepEqual(state.checked, {});
  assert.doesNotMatch(JSON.stringify({ state, log }), /Milano|tiktok\.com/i);
});

test('one bounded original batch, matching receipt, hash-based skip across handles and no duplicate POST', async t => {
  const { options, calls, file, configs, result, post } = fixture(t);
  result.posts.push({ ...post, url: post.url + '?extra' }, { ...post, caption: '' });
  await runSignedIn('run', options);
  assert.equal(calls.length, 1);
  const sent = JSON.parse(calls[0].body.inputs.browsed_posts);
  assert.deepEqual(sent, { version: 1, posts: [{ ...post, createTime: Date.parse(post.createTime) / 1000 }] });
  assert.deepEqual(JSON.parse(fs.readFileSync(file('pending-posts.json'))), { runId: 123 });
  result.posts = [];
  options.api = (url, body) => {
    assert.ok(url.endsWith('/runs/123'));
    assert.equal(body, undefined);
    return { id: 123, run_attempt: 1, head_branch: 'main', event: 'workflow_dispatch',
      path: '.github/workflows/tiktok-deals.yml', display_title: 'TikTok browser candidate import',
      status: 'completed', conclusion: 'success' };
  };
  await runSignedIn('run', options);
  assert.ok(configs[1].skipVideo(post.url.replace('cafemilano', 'different')));
  assert.equal(fs.existsSync(file('pending-posts.json')), false);
  assert.notDeepEqual(configs[0].keywords, configs[1].keywords);
});

test('interrupted dispatch is held for review before any further POST or browser visit', async t => {
  const { options, configs, log } = fixture(t);
  options.api = () => { throw Error('unconfirmed-post'); };
  await assert.rejects(runSignedIn('run', options), /unconfirmed-post/);
  await runSignedIn('run', options);
  assert.equal(configs.length, 1);
  assert.equal(log.at(-1).status, 'github-receipt-review');
});

test('a late refusal prevents sending partial originals or another query before the deadline', async t => {
  const { options, configs, calls, result, log } = fixture(t);
  const nextRetryAt = new Date(Date.now() + 7200000).toISOString();
  result.stop = { reason: 'search-response-refused', nextRetryAt };
  await runSignedIn('run', options);
  await runSignedIn('run', options);
  assert.equal(configs.length, 1);
  assert.deepEqual(log.at(-1), { status: 'browser-cooldown', nextRetryAt });
  assert.equal(calls.length, 0);
});

test('reports the skipped search separately from the verified pending batch', async t => {
  const { options, file, result, calls } = fixture(t);
  Object.assign(result, { previewCount: 1148, queryCount: 31, errors: [{ reason: 'normal-search-controls-unavailable' }] });
  await runSignedIn('run', options);
  const saved = JSON.parse(fs.readFileSync(file('run-state.json')));
  assert.equal(saved.status, 'completed-with-skipped-search');
  assert.equal(saved.skippedSearches, 1);
  assert.equal(saved.previewCursor, 31);
  assert.equal(calls.length, 1);
});

test('an interrupted grid preserves only public URLs locally and keeps logs and GitHub clean', async t => {
  const { options, file, result, post, log, calls, configs } = fixture(t);
  const entry = { at: Date.now() - 1000, url: post.url };
  result.stop = { reason: 'normal-search-controls-unavailable', detail: 'visible-dialog', control: 'fill-search' };
  result.pendingOriginals = [{ ...entry, caption: 'sensitive-preview' }];
  await runSignedIn('run', options);
  const saved = JSON.parse(fs.readFileSync(file('run-state.json')));
  assert.equal(saved.searchInterruption, 'visible-dialog');
  assert.equal(saved.searchControl, 'fill-search');
  assert.deepEqual(saved.pendingOriginals, [entry]);
  assert.equal(fs.statSync(file('run-state.json')).mode & 0o077, 0);
  assert.doesNotMatch(JSON.stringify(log), /sensitive-preview|cafemilano|tiktok\.com/);
  assert.equal(calls.length, 0);
  result.stop = null;
  result.posts = [];
  await runSignedIn('run', options);
  assert.deepEqual(configs[1].pendingOriginals, [entry]);
  assert.equal(JSON.parse(fs.readFileSync(file('run-state.json'))).pendingOriginals, undefined);
  assert.equal(calls.length, 0);
});

test('non-public fields in a persisted batch cannot reach the workflow', async t => {
  const { options, file, calls, post } = fixture(t);
  const batch = { version: 1, posts: [{ ...post, createTime: Date.parse(post.createTime) / 1000, extra: true }] };
  fs.writeFileSync(file('pending-posts.json'), JSON.stringify({ batch }), { mode: 0o600 });
  await runSignedIn('run', options);
  assert.equal(calls.length, 0);
});

test('a verification pause outlives the normal link cache without losing unprocessed links or changing age',async t=>{
  const {options,configs,file,post,result,log,calls}=fixture(t);
  const entry={url:post.url,at:Date.now()-33*3600000};
  const nextRetryAt=new Date(Date.now()-8*3600000).toISOString();
  fs.writeFileSync(file('run-state.json'),JSON.stringify({
    status:'access-challenge',nextRetryAt,pendingOriginals:[{...entry,caption:'must not survive'}],
  }),{mode:0o600});
  result.posts=[];
  result.remainingOriginals=[entry];
  await runSignedIn('run',options);
  assert.deepEqual(configs[0].pendingOriginals,[entry]);
  assert.equal(configs[0].resumeAfter,nextRetryAt);
  const state=JSON.parse(fs.readFileSync(file('run-state.json')));
  assert.deepEqual(state.pendingOriginals,[entry]);
  assert.equal(state.pendingResumeAfter,nextRetryAt);
  assert.doesNotMatch(JSON.stringify(log),/survive|tiktok\.com/);
  assert.equal(calls.length,0);
});

function scheduledFixture(t, retry='2026-12-17T17:19:40.595Z') {
  const ctx=fixture(t);
  const { options, result, file, calls, configs }=ctx;
  let time=Date.parse('2026-12-17T17:15:00Z');
  const waits=[],protectedAt=[];
  const setTime=value=>{ time=Date.parse(value); };
  const state={status:'access-challenge',checkedAt:'2026-12-16T17:15:06.606Z',nextRetryAt:retry};
  const write=(name, data)=>fs.writeFileSync(file(name),JSON.stringify(data),{mode:0o600});
  write('run-state.json',state);
  result.posts=[];
  Object.assign(options, {
    scheduleFrom:'2026-12-16T09:56:00.000Z',
    clock:()=>new Date(time),
    protect:()=>protectedAt.push(time),
    usePriority:true,
    wait:async ms=>{
      assert.equal(calls.length+configs.length+protectedAt.length,0);
      assert.equal(fs.existsSync(file('scheduled-slot.json')),false);
      assert(ms>0 && ms<=60000);
      waits.push(ms);
      time+=ms;
    },
  });
  const run=()=>runSignedIn('scheduled',options);
  return {...ctx,waits,protectedAt,run,setTime,write,state};
}

test('Vienna evening slot waits for exact real hold timestamp, claims once and keeps caps after restart',async t=>{
  const {waits,protectedAt,run,state,calls,configs,log}=scheduledFixture(t);
  await run();
  assert.deepEqual(waits,[60000,60000,60000,60000,40595]);
  assert.deepEqual(protectedAt,[Date.parse(state.nextRetryAt)]);
  assert.equal(configs.length,1);
  assert.equal(configs[0].maxPosts,16);
  assert.equal(configs[0].maxQueries,48);
  await run();
  assert.equal(log.at(-1).status,'schedule-already-attempted');
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'repos/ataalla24-ux/deal-finder/contents/source-state/social-tavily-index.json?ref=main');
  assert.equal(calls[0].body,undefined);
  assert.equal(configs.length,1);
});

test('restart during a long hold recovers only current window and never claims it before expiry',async t=>{
  const {options,waits,protectedAt,run,configs,log,state,setTime,calls}=scheduledFixture(t,'2026-12-17T22:52:01.000Z');
  const normalWait=options.wait;
  options.wait=async ms=>{await normalWait(ms);throw Error('restart');};
  await assert.rejects(run(),/restart/);
  setTime('2026-12-17T18:54:01Z');
  options.wait=normalWait;
  await run();
  await run();
  assert.equal(log.at(-1).status,'schedule-already-attempted');
  assert.equal(waits.length,239);
  assert.deepEqual(protectedAt,[Date.parse(state.nextRetryAt)]);
  assert.equal(configs.length,1);
  assert.equal(calls.length,1);
});

test('never waits across midnight or morning cutoff and never resumes in another window',async t=>{
  const {run,waits,setTime,write,state,configs,calls,protectedAt}=scheduledFixture(t,'2026-12-17T23:00:00.000Z');
  await run();
  setTime('2026-12-18T05:15:00Z');
  write('run-state.json',{...state,nextRetryAt:'2026-12-18T11:15:00.000Z'});
  await run();
  assert.equal(configs.length+calls.length+protectedAt.length+waits.length,0);
});

for (const kind of ['lost state','extended','claimed','slept through slot','clock backwards','malformed']) {
  test('scheduled resume stops before browser, hold override, power or API on '+kind,async t=>{
    const {options,run,setTime,write,state,configs,calls,protectedAt,file}=scheduledFixture(t);
    options.wait=async()=>{
      setTime('2026-12-17T17:20Z');
      if (kind==='lost state') fs.unlinkSync(file('run-state.json'));
      if (kind==='extended') write('run-state.json',{...state,nextRetryAt:'2026-12-20T05:30:00.000Z'});
      if (kind==='claimed') write('scheduled-slot.json',{at:'2026-12-17T17:16:00.000Z'});
      if (kind==='slept through slot') setTime('2026-12-18T05:15Z');
      if (kind==='clock backwards') setTime('2026-12-17T17:14Z');
      if (kind==='malformed') write('run-state.json',{...state,nextRetryAt:'not-a-deadline'});
    };
    await run();
    assert.equal(configs.length+calls.length+protectedAt.length,0);
    if (kind!=='claimed') assert.equal(fs.existsSync(file('scheduled-slot.json')),false);
  });
}
