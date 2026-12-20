import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildConfig, runMetaInstagramCollector, mediaRefreshAccess } from '../scraper/meta-instagram-deals.js';
import { createSharedQuotaFetch } from '../scraper/instagram-shared-quota.js';
import { createGraphRequestBudget } from '../scraper/instagram-graph-scan.js';

const now = new Date('2026-12-17T17:00:00Z');
const env = { INSTAGRAM_USER_ID: '123', INSTAGRAM_ACCESS_TOKEN: 'PRIVATE_TOKEN', META_INSTAGRAM_ACCOUNTS: 'testcafe' };
const image = id => ({ id, media_type: 'IMAGE', media_url: 'https://cdninstagram.com/' + id + '?fresh' });
const discovery = { business_discovery: { username: 'testcafe', name: 'Test Cafe', media: {
  data: ['101', '102'].map(id => ({
    ...image(id), media_url: 'https://cdninstagram.com/' + id + '?expired',
    caption: 'Wien Pizza', username: 'testcafe', timestamp: '2026-12-17T16:30:00Z',
    permalink: 'https://www.instagram.com/p/TESTABC' + id + '/',
  })),
} } };
const failure = (status, error, headers = {}) => Response.json({
  error: { message: 'PRIVATE_MESSAGE', ...error },
}, { status, headers });

async function collect(t, { limit = 8, sharedLimit = 12, fresh, discoveryHeaders, ads = false, onIntake } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ff-media-graph-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = {
    ...buildConfig(env, now), hashtags: [], adLibraryToken: ads ? 'AD_TEST' : '', maxGraphRequests: limit, graphUsageThreshold: 80,
    mediaOcrEnabled: true, mediaOcrConcurrency: 2, mediaVisionEnabled: false, mediaLlmEnabled: false,
    onMediaIntake:onIntake,
    statePath: join(root, 'state.json'), outputPath: join(root, 'deals.json'), graphEvidencePath: join(root, 'evidence.json'),
  };
  const endpoints = [];
  let state = { version: 1, pausedUntil: 0, reservations: [] }, revision = 0;
  const store = {
    read: async () => ({ state: structuredClone(state), revision }),
    compareAndSwap: async (old, value) => {
      if (revision !== old) return false;
      revision += 1;
      state = structuredClone(value);
      return true;
    },
  };
  // Exercise the real collector, Graph budget, shared admission, timeout
  // forwarding, OCR and refresh path. Only the wire and tools are simulated.
  const fetchImpl = createSharedQuotaFetch(async (url, init) => {
    const parsed = new URL(url);
    const id = parsed.pathname.split('/').pop();
    endpoints.push(id);
    assert.equal(parsed.hostname, 'graph.facebook.com');
    assert.equal(parsed.searchParams.get('access_token'), env.INSTAGRAM_ACCESS_TOKEN);
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(id,env.INSTAGRAM_USER_ID,'third-party IDs must not use a managed-media node');
    if (endpoints.length === 1) return Response.json(discovery, { headers: discoveryHeaders });
    const response = fresh ? await fresh('101',endpoints.length-1) : Response.json(image('101'));
    if (!response.ok) return response;
    const body = await response.clone().json().catch(()=>null);
    if (!body?.id) return response;
    const data = body.id === '101' ? discovery.business_discovery.media.data.map(row=>({...row,...image(row.id)}))
      : [{...discovery.business_discovery.media.data[0],...body}];
    return Response.json({business_discovery:{username:'testcafe',media:{data}}},{headers:response.headers});
  }, { store, blockSize: 1, maxRequestsPerHour: sharedLimit, usageThreshold: 95 });
  const result = await runMetaInstagramCollector({
    env, config, now, write: false, fetchImpl,
    paths: { watchlistPath: join(root, 'watchlist.json'), registryPath: join(root, 'registry.json'), candidatePaths: [] },
    mediaTools: { tesseract: true, ffmpeg: false, ffprobe: false },
    mediaFetchImpl: async url => url.endsWith('?expired')
      ? new Response(null, { status: 403 })
      : new Response('JPEG fixture', { headers: { 'content-type': 'image/jpeg' } }),
    execFileImpl: async () => ({ stdout: 'Pizza in Wien' }),
  });
  const graph = result.report.sources.instagramGraph;
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_TOKEN|PRIVATE_MESSAGE/);
  assert.equal(graph.sharedQuota.requests, endpoints.length);
  assert.equal(graph.sharedQuota.reserved, endpoints.length);
  assert.equal(graph.requestBudget.requests <= limit, true);
  assert.equal(endpoints[0], '123');
  assert.equal(graph.mediaEvidence.aiCalls, 0);
  assert.equal(graph.mediaEvidence.analyzed, 2);
  return { graph, ads: result.report.sources.adLibrary, media: graph.mediaEvidence, endpoints, state, backlog: result.state.mediaBacklog };
}

test('discovery and memoized account refresh are charged once to each ledger', async t => {
  const { graph, media, endpoints } = await collect(t);
  assert.deepEqual(endpoints, ['123', '123']);
  assert.equal(graph.requestBudget.requests, 2);
  assert.equal(graph.requestBudget.stopped, false);
  assert.equal(media.mediaRefreshRecovered, 2);
});

test('exhaustion during discovery or between concurrent refreshes never reaches shared admission twice', async t => {
  for (const limit of [1, 2]) {
    const { graph, media, endpoints } = await collect(t, { limit });
    assert.equal(endpoints.length, limit);
    assert.equal(graph.requestBudget.requests, limit);
    assert.equal(graph.requestBudget.reason,limit === 1 ? 'request-budget' : '');
    assert.equal(graph.budgetDeferred,limit === 1);
    assert.equal(media.mediaRefreshRecovered,limit === 1 ? 0 : 2);
  }
});

test('a usage threshold during discovery or refresh prevents the next Graph call', async t => {
  const headers = { 'x-app-usage': JSON.stringify({ call_count: 80 }) };
  for (const first of [true, false]) {
    const { graph, endpoints } = await collect(t, {
      discoveryHeaders: first ? headers : {}, fresh: id => Response.json(image(id), { headers }),
    });
    assert.equal(endpoints.length, first ? 1 : 2);
    assert.equal(graph.requestBudget.reason, 'api-usage');
    assert.equal(graph.sharedQuota.stopped, false);
    assert.equal(graph.budgetDeferred, true);
  }
});

test('a full shared window still prevents refresh with available local Graph budget', async t => {
  const { graph, endpoints } = await collect(t, { sharedLimit: 1 });
  assert.equal(endpoints.length, 1);
  assert.equal(graph.sharedQuota.stopped, true);
  assert.equal(graph.sharedQuota.stopKind, 'budget');
  assert.equal(graph.budgetDeferred, true);
});

test('HTTP 429 persists the real shared cooldown, blocks queued refreshes and respects the longer hold', async t => {
  const start = Date.now();
  const { graph, endpoints, state } = await collect(t, {
    fresh: () => failure(429, { code: 4 }, { 'retry-after': '32400' }),
  });
  assert.equal(endpoints.length, 2);
  assert.equal(graph.requestBudget.reason, 'rate-limit');
  assert.equal(graph.sharedQuota.stopKind, 'rate-limit');
  assert.ok(state.pausedUntil >= start + 32400000);
  assert.equal(graph.budgetDeferred, true);
});

test('a Business Discovery query error stops without repeating failed third-party reads', async t => {
  for (const error of [{ code: 100, error_subcode: 33 }, { code: 803 }]) {
    const { endpoints, media } = await collect(t, {
      fresh: (id, index) => index === 1 ? failure(400, error) : Response.json(image(id)),
    });
    assert.equal(endpoints.length, 2);
    assert.equal(media.mediaRefreshRecovered, 0);
  }
});

test('authentication, general query failure, Retry-After, malformed reply and wrong ID stop the queue', async t => {
  for (const fresh of [
    () => failure(400, { code: 190 }),
    () => failure(403, { code: 100, error_subcode: 33 }),
    () => failure(400, { code: 100 }),
    () => failure(400, { code: 100, error_subcode: 33, is_transient: true }),
    () => failure(400, { code: 100, error_subcode: 33 }, { 'retry-after': '3600' }),
    () => failure(400, { code: 803 }, { 'retry-after': 'malformed' }),
    () => failure(500, { code: 803 }),
    () => new Response('bad JSON'),
    () => Response.json(image('999')),
    () => { throw new Error('PRIVATE_MESSAGE'); },
  ]) {
    const { endpoints, media } = await collect(t, { fresh });
    assert.equal(endpoints.length, 2);
    assert.equal(media.mediaRefreshRecovered, 0);
  }
});

test('an explicit Retry-After on HTTP 400 is honored before ads on the same host', async t => {
  const started = Date.now();
  const { graph, ads, endpoints, backlog } = await collect(t, {
    ads: true, fresh: () => failure(400, { code: 803 }, { 'retry-after': '32400' }),
  });
  assert.equal(endpoints.length, 2);
  assert.equal(graph.sharedQuota.stopped, false);
  assert.equal(ads.coverage.stopReason, 'graph-retry-after-before-ads');
  assert.equal(ads.coverage.requests, 0);
  assert.ok(Date.parse(ads.retryAt) >= started + 32400000);
  assert.ok(backlog.some(entry => Date.parse(entry.mediaRetry?.until) >= started + 32400000));
});

function refreshFixture({pages,limit=8,coverage=[],maxPages=3,onIntake,sourceFailures}={}) {
  const calls=[];
  const budget=createGraphRequestBudget(async(url,init)=>{
    const parsed=new URL(url);calls.push(parsed);
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(parsed.hostname,'graph.facebook.com');
    assert.equal(parsed.pathname.split('/').pop(),'123','never request third-party nodes');
    return pages(parsed,calls.length);
  },{maxRequests:limit});
  const config={...buildConfig(env,now),scanNow:now,maxPagesPerSource:maxPages,onMediaIntake:onIntake};
  const access=mediaRefreshAccess(config,{graphFetch:budget.fetch,requestBudget:budget.stats,coverage,sourceFailures},{});
  const entry=id=>({item:{...discovery.business_discovery.media.data[0],id,permalink:'https://www.instagram.com/p/TESTABC'+id+'/'},
    context:{sourceType:'account',sourceName:'@testcafe',account:{username:'testcafe'}}});
  return {access,calls,budget,entry};
}
const collection=(data,paging)=>Response.json({business_discovery:{username:'testcafe',media:{data,paging}}});

test('account refresh captures every received row, preserves caption binding, and memoizes exact originals',async()=>{
  const captured=[];
  const f=refreshFixture({onIntake:rows=>captured.push(...rows),pages:()=>collection(discovery.business_discovery.media.data.map(row=>({...row,...image(row.id)})))});
  const first=await f.access.refreshMediaItem(f.entry('101'));
  const second=await f.access.refreshMediaItem(f.entry('102'));
  assert.equal(first.media_url,image('101').media_url);assert.equal(second.media_url,image('102').media_url);
  assert.equal(f.calls.length,1);assert.equal(f.budget.stats.requests,1);assert.equal(captured.length,2);
});

test('same account pagination uses opaque cursors, counts prior discovery pages and never follows next URLs',async()=>{
  const f=refreshFixture({coverage:[{source:'@testcafe',pages:1}],pages:(url,n)=>collection(
    [discovery.business_discovery.media.data[n-1]],n===1?{next:'https://evil.invalid/?access_token=BAD',cursors:{after:'CURSOR_2'}}:undefined)});
  await f.access.refreshMediaItem(f.entry('102'));
  assert.equal(f.calls.length,2);assert.match(f.calls[1].searchParams.get('fields'),/media.limit\(25\).after\(CURSOR_2\)/);
  const capped=refreshFixture({coverage:[{source:'@testcafe',pages:2}],pages:()=>collection([discovery.business_discovery.media.data[0]],{next:'unused',cursors:{after:'NEXT'}})});
  await assert.rejects(capped.access.refreshMediaItem(capped.entry('102')),e=>e.code==='MEDIA_NOT_IN_ACCOUNT_WINDOW');
  await assert.rejects(capped.access.refreshMediaItem(capped.entry('102')),e=>e.code==='MEDIA_NOT_IN_ACCOUNT_WINDOW');
  assert.equal(capped.calls.length,1);
});

test('missing or changed ID, caption, timestamp, permalink, owner, type and carousel stay unresolved',async()=>{
  for(const delta of [{id:'999'},{caption:'Changed 50% deal'},{timestamp:'2026-12-17T15:00:00Z'},
    {permalink:'https://www.instagram.com/p/DIFFERENT/'},{username:'othermerchant'},{media_type:'VIDEO'},
    {children:{data:[{media_type:'IMAGE',media_url:'https://cdninstagram.com/x'}]}}]) {
    const f=refreshFixture({pages:()=>collection([{...discovery.business_discovery.media.data[0],...image('101'),...delta}])});
    await assert.rejects(f.access.refreshMediaItem(f.entry('101')),e=>e.mediaRefreshScope==='item');
    assert.equal(f.calls.length,1);
  }
  const f=refreshFixture({pages:()=>assert.fail('wrong source must not fetch')});
  const wrong=f.entry('101');wrong.context.sourceName='@othermerchant';
  await assert.rejects(f.access.refreshMediaItem(wrong),e=>e.code==='MEDIA_OWNER_MISMATCH');
  assert.equal(f.calls.length,0);
});

test('account cooldown, local Graph quota and Retry-After prevent refresh without fallback',async()=>{
  const held=refreshFixture({sourceFailures:{accounts:{testcafe:{cooldownUntil:'2026-12-18T17:00:00Z'}}},pages:()=>assert.fail('held')});
  await assert.rejects(held.access.refreshMediaItem(held.entry('101')),e=>e.code==='ACCOUNT_COOLDOWN');assert.equal(held.calls.length,0);
  const quota=refreshFixture({limit:1,pages:()=>collection([discovery.business_discovery.media.data[0]],{next:'unused',cursors:{after:'NEXT'}})});
  await assert.rejects(quota.access.refreshMediaItem(quota.entry('102')),e=>e.code==='SCAN_BUDGET');assert.equal(quota.calls.length,1);
  for(const retry of ['3600','malformed']) {
    const f=refreshFixture({pages:()=>failure(400,{code:100,error_subcode:33},{'retry-after':retry})});
    await assert.rejects(f.access.refreshMediaItem(f.entry('101')),e=>e.mediaRefreshScope==='provider'&&Date.parse(e.mediaRetryAt)>Date.now());
    await assert.rejects(f.access.refreshMediaItem(f.entry('102')));assert.equal(f.calls.length,1);
  }
});

test('an intake storage failure aborts before refreshing or applying any row',async()=>{
  const f=refreshFixture({onIntake:()=>{throw Error('store unavailable');},pages:()=>collection(discovery.business_discovery.media.data)});
  await assert.rejects(f.access.refreshMediaItem(f.entry('101')),e=>e.checkpointFailure===true);
  await assert.rejects(f.access.refreshMediaItem(f.entry('102')),e=>e.checkpointFailure===true);
  assert.equal(f.calls.length,1);
});

test('same-length changed carousel children are rejected and incomplete paging cannot disappear',async()=>{
  const child=id=>({id,media_type:'IMAGE',media_url:'https://cdninstagram.com/'+id});
  for(const children of [[child('202'),child('201')],[child('201'),child('203')]]) {
    const f=refreshFixture({pages:()=>collection([{...discovery.business_discovery.media.data[0],media_type:'CAROUSEL_ALBUM',children:{data:children}}])});
    const entry=f.entry('101');entry.item.media_type='CAROUSEL_ALBUM';entry.item.children={data:[child('201'),child('202')]};
    await assert.rejects(f.access.refreshMediaItem(entry),e=>e.code==='MEDIA_VERSION_CHANGED');
  }
  const children={data:[child('201')],paging:{next:'https://graph.facebook.com/more?access_token=PRIVATE_CHILD_TOKEN'}};
  const f=refreshFixture({pages:()=>collection([{...discovery.business_discovery.media.data[0],media_type:'CAROUSEL_ALBUM',children}])});
  const entry=f.entry('101');entry.item.media_type='CAROUSEL_ALBUM';entry.item.children={data:[child('201')]};
  assert.deepEqual((await f.access.refreshMediaItem(entry)).children,children);
});

test('the actual collector aborts when private intake fails during media refresh',async t=>{
  let intake=0;
  await assert.rejects(collect(t,{onIntake:()=>{if(++intake===2)throw Error('private storage failed');}}),e=>e.checkpointFailure===true);
  assert.equal(intake,2);
});
