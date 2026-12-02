import test from 'node:test';
import assert from 'node:assert/strict';
import { readPublicSearchResponse } from '../scraper/public-search-response.js';
import { planInstagramQueries } from '../scraper/instagram-query-plan.js';
import { parseInstagramSearchResults, runInstagramSearchQueries } from '../scraper/instagram-search-discovery.js';
import { parseTikTokSearchResponse, runTikTokApiDiscovery, selectTikTokPostVisits, tikTokDirectProbePrevious, tikTokDiscoveryHealth, tikTokPublicOnlyAccess } from '../scraper/tiktok-search-discovery.js';
import { discoverTikTokLinksViaDuckDuckGo, fetchTikTokApiCandidates, normalizeTikTokApiItem } from '../scraper/tiktok-deals-scanner.js';
import { discoverTikTokLinksViaTavily } from '../scraper/tiktok-public-index.js';
import { loadWatchlist } from '../scraper/instagram-ai-agent.js';

const now = new Date('2026-11-10T20:00:00Z');
const never = async () => assert.fail('must not request or wait');
const item = { id: '7551234567891234567', author: { uniqueId: 'vienna.cafe' }, desc: 'Wien: Gratis Kaffee', createTime: 1794340800 };
const valid = batch => ({ ok: true, status: 200, body: { status_code: 0, data: batch, has_more: false } });

test('failed or deferred discovery cannot replace the previous outbox with an empty result', () => {
  assert.deepEqual(tikTokDiscoveryHealth({errors:[{code:'provider-error'}]},{}),{status:'discovery-degraded',outputPreserved:true});
  assert.equal(tikTokDiscoveryHealth({nextRetryAt:'2026-11-11T20:00:00Z'},{}).outputPreserved,true);
  assert.equal(tikTokDiscoveryHealth({},{nextRetryAt:'2026-11-11T20:00:00Z'}).outputPreserved,true);
  assert.equal(tikTokDiscoveryHealth({errors:[{}]},{},1).outputPreserved,false);
  assert.deepEqual(tikTokDiscoveryHealth({errors:[]},{errors:[]}),{status:'completed',outputPreserved:false});
  const publicOnly = { stoppedReason: 'public-only' };
  const index = { status: 'completed' };
  const skippedWeb = { skippedThisRun: true, errors: [{}] };
  assert.deepEqual(tikTokDiscoveryHealth(publicOnly, skippedWeb, 0, { index }), { status: 'completed', outputPreserved: true });
  assert.deepEqual(tikTokDiscoveryHealth(publicOnly, { attemptedQueries: 1, linkStateUnavailable: true }, 0, { index }),
    { status: 'discovery-degraded', outputPreserved: true });
  assert.deepEqual(tikTokDiscoveryHealth(publicOnly, skippedWeb, 0, { index, publicVisits: [{}] }),
    { status: 'discovery-degraded', outputPreserved: true });
  assert.deepEqual(tikTokDiscoveryHealth(publicOnly, skippedWeb, 0, { index: { status: 'rate-limited' } }),
    { status: 'discovery-degraded', outputPreserved: true });
  assert.equal(tikTokDiscoveryHealth(publicOnly, { attemptedQueries: 1 }, 0, { index: { status: 'unavailable' } }).outputPreserved, false);
});

test('search distinguishes actual no-results from HTTP-200/202 challenges and changed layouts', async () => {
  assert.match(await readPublicSearchResponse(new Response('<div class="no-results">No results found</div>')), /no-results/);
  for (const [body,status] of [['<form id="challenge-form">',200],['<div class="anomaly-modal">',202],['',200],['<h1>Login required</h1>',200]]) {
    await assert.rejects(readPublicSearchResponse(new Response(body,{status}),now), /challenge|Unrecognized/);
  }
  await assert.rejects(readPublicSearchResponse(new Response('',{status:429,headers:{'Retry-After':'172800'}}),now), error => error.retryAt === '2026-11-12T20:00:00.000Z');
});

test('TikTok response codes and unknown shapes are not successful zero results', () => {
  assert.equal(parseTikTokSearchResponse(valid([])).batch.length,0);
  assert.equal(parseTikTokSearchResponse({ok:true,status:200,body:{status_code:10201}}).code,'provider-error');
  assert.equal(parseTikTokSearchResponse({ok:true,status:200,body:{statusCode:'10000',data:[]}}).code,'provider-error');
  assert.equal(parseTikTokSearchResponse({ok:true,status:200,body:{}}).code,'schema-mismatch');
  assert.equal(parseTikTokSearchResponse({ok:false,status:200}).code,'transport-unavailable');
  assert.deepEqual(parseTikTokSearchResponse({ok:true,status:200,body:{item_list:[item]}}).batch,[item]);
  assert.equal(parseTikTokSearchResponse({ok:false,status:0,transportReason:'request-policy-blocked'}).transportReason,'request-policy-blocked');
  assert.equal(parseTikTokSearchResponse({ok:false,status:0,transportReason:'secret-url?token=private'}).transportReason,'response-unavailable');
});

test('TikTok only reports allowlisted provider message signals and numeric codes', () => {
  const parse = body => parseTikTokSearchResponse({ok:true,status:200,body});
  for (const [body, providerSignal] of [
    [{status_code:2483,status_msg:'Login required.'},'login-required'],
    [{status_code:2483,status_msg:'Please login your account first'},'login-required'],
    [{statusCode:'2483',statusMsg:' TOO MANY REQUESTS '},'throttled'],
    [{status_code:2483,status_msg:'CAPTCHA required'},'access-challenge'],
    [{status_code:2483,status_msg:'Invalid parameter'},'invalid-parameters'],
    [{status_code:2483,status_msg:'Invalid parameters'},'invalid-parameters'],
    [{status_code:2483,status_msg:'Invalid request'},'invalid-request'],
    [{status_code:2483,status_msg:'Something went wrong'},'generic-provider-error'],
    [{status_code:2483,status_msg:'Try again later'},'retry-later'],
    [{status_code:2483,status_msg:'Login required for https://example.invalid/?token=private'},'unclassified'],
  ]) {
    const result = parse(body);
    assert.equal(result.providerSignal,providerSignal);
    assert.equal(result.providerCode,'2483');
    assert(!JSON.stringify(result).includes('private'));
  }
  for (const status_code of ['token=private','true',true,false,' ',{},[],[0]]) {
    const malformed = parse({status_code,status_msg:{message:'Login required'},data:[]});
    assert.equal(malformed.code,'provider-error');
    assert.equal(malformed.providerCode,undefined);
    assert.equal(malformed.providerSignal,undefined);
    assert(!JSON.stringify(malformed).includes('private'));
  }
  assert.deepEqual(parse({status_code:'0',data:[]}).batch,[]);
});

test('known TikTok envelopes normalize only actual post identities and real timestamps', () => {
  for (const raw of [item,{item},{itemStruct:item},{item_info:{item_struct:item}},
    {aweme_info:{...item,id:undefined,aweme_id:item.id,author:{unique_id:'vienna.cafe'}}}]) {
    const actual=normalizeTikTokApiItem(raw);
    assert.equal(actual.url,`https://www.tiktok.com/@vienna.cafe/video/${item.id}`);
    assert.equal(actual.timeDateTime,new Date(item.createTime*1000).toISOString());
  }
  assert.equal(normalizeTikTokApiItem({id:'bad',author:{uniqueId:'vienna.cafe'}}),null);
  assert.equal(normalizeTikTokApiItem({user_info:{uniqueId:'vienna.cafe'}}),null);
  assert.equal(normalizeTikTokApiItem({...item,createTime:undefined}).timeDateTime,'');
  assert.equal(normalizeTikTokApiItem({...item,createTime:1e99,textExtra:{}}).timeDateTime,'');
  assert.equal(normalizeTikTokApiItem({...item,textExtra:[null]}).url,`https://www.tiktok.com/@vienna.cafe/video/${item.id}`);
});

test('TikTok stops on refusal, keeps previous discoveries, and honors Retry-After across runs', async () => {
  let calls=0; const waits=[];
  const first=await runTikTokApiDiscovery({keywords:['food','coffee','pizza'],now,normalize:normalizeTikTokApiItem,
    wait:async ms=>waits.push(ms),request:async()=> ++calls===1 ? valid([item]) : {ok:false,status:429,retryAfter:'172800'}});
  assert.equal(calls,2);assert.equal(first.rows.length,1);assert.equal(first.rawItems,1);
  assert.equal(first.nextRetryAt,'2026-11-12T20:00:00.000Z');
  assert.deepEqual(waits,[1000]);
  const held=await runTikTokApiDiscovery({keywords:['food'],now,previous:first,request:never,wait:never});
  assert.equal(held.attemptedRequests,0);assert.equal(held.nextRetryAt,first.nextRetryAt);
  const heldAgain=await runTikTokApiDiscovery({keywords:['food'],now:new Date(+now+3600000),previous:held,request:never,wait:never});
  assert.equal(heldAgain.nextRetryAt,first.nextRetryAt);
});

test('a local TikTok request-policy rejection gets one probe, then the full pause on repeat', async () => {
  const denied = {ok:false,status:0,transportReason:'request-policy-blocked'};
  const args = {keywords:['a','b','c'],normalize:normalizeTikTokApiItem,wait:never};
  const first = await runTikTokApiDiscovery({...args,now,request:async()=>denied});
  assert.equal(first.nextRetryAt,'2026-11-11T00:00:00.000Z');
  assert.deepEqual(first.boundedRetry,{mode:'single-request',failures:1});
  assert.equal(first.lastFailure.transportReason,'request-policy-blocked');
  const held = await runTikTokApiDiscovery({...args,now:new Date('2026-11-10T23:59:59.999Z'),previous:first,request:never});
  assert.equal(held.attemptedRequests,0);
  assert.deepEqual(held.boundedRetry,first.boundedRetry);
  const probeAt = new Date(held.nextRetryAt);
  const repeat = await runTikTokApiDiscovery({...args,now:probeAt,previous:held,request:async()=>denied});
  assert.equal(repeat.attemptedRequests,1);
  assert.equal(repeat.boundedRetry.failures,2);
  assert.equal(repeat.nextRetryAt,'2026-11-12T00:00:00.000Z');
  const recovered = await runTikTokApiDiscovery({...args,now:probeAt,previous:held,
    request:async()=>({ok:true,status:200,body:{data:[item],has_more:true}})});
  assert.equal(recovered.attemptedRequests,1);
  assert.equal(recovered.rows.length,1);
  assert.equal(recovered.nextRetryAt,'');
  assert.equal(recovered.boundedRetry,undefined);
});

test('one-request mode preserves a real provider failure and its run during successive cooldowns', async () => {
  const runProvenance = {repository:'owner/project',runId:'123',event:'workflow_dispatch'};
  const nextRun = {repository:'owner/project',runId:'124',event:'schedule'};
  const args = {keywords:['coffee','dinner'],now,wait:never,fullKeywordScan:true};
  const error = {status:200,code:'provider-error',providerCode:'2483',providerSignal:'unclassified'};
  const failed = await runTikTokApiDiscovery({...args,runProvenance,
    previous:{boundedRetry:{reason:'local-request-policy',failures:1}},
    request:async()=>({ok:true,status:200,retryAfter:null,body:{status_code:2483,status_msg:'Unknown message'}})});
  assert.equal(failed.attemptedRequests,1);
  assert.equal(failed.nextRetryAt,'2026-11-11T20:00:00.000Z');
  assert.deepEqual(failed.boundedRetry,{mode:'single-request',failures:2});
  assert.deepEqual(failed.lastFailure,{...error,failedAt:now.toISOString(),retryAfterProvided:false,runProvenance});
  assert.deepEqual(failed.checkedBy,runProvenance);
  assert.equal(tikTokDirectProbePrevious(failed,now),failed);

  const legacy = { attemptedRequests:1, errors:[error], checkedBy:runProvenance, nextRetryAt:failed.nextRetryAt,
    boundedRetry:{reason:'local-request-policy',failures:2,failedAt:now.toISOString()}, lastSearchResponse:{retryAfterProvided:false} };
  for (const previous of [failed,legacy,{...legacy,checkedBy:undefined}]) {
    const blocked = await runTikTokApiDiscovery({...args,previous,previousRunProvenance:runProvenance,
      runProvenance:nextRun,now:new Date(+now+60000),request:never});
    assert.equal(blocked.stoppedReason,'api-cooldown');
    assert.equal(blocked.nextRetryAt,failed.nextRetryAt);
    assert.equal(blocked.attemptedRequests,0);
    assert.equal(blocked.checkedBy,undefined);
    assert.deepEqual(blocked.errors,[]);
    assert.deepEqual(blocked.lastFailure,failed.lastFailure);
    assert.deepEqual(blocked.boundedRetry,failed.boundedRetry);
    const blockedAgain = await runTikTokApiDiscovery({...args,previous:blocked,runProvenance:nextRun,
      now:new Date(+now+120000),request:never});
    assert.deepEqual(blockedAgain,blocked);
  }

  const recovered = await runTikTokApiDiscovery({...args,previous:failed,runProvenance:nextRun,
    now:new Date(failed.nextRetryAt),request:async()=>valid([])});
  assert.equal(recovered.attemptedRequests,1);
  assert.deepEqual(recovered.checkedBy,nextRun);
  assert.equal(recovered.lastFailure,undefined);
  assert.equal(recovered.boundedRetry,undefined);
});

test('a direct diagnostic can replace one obsolete browser-filter hold and preserves new provider deadlines', async () => {
  const failure = { status: 0, transportReason: 'request-policy-blocked' };
  const previous = { transport: 'public-browser-search', attemptedRequests: 1, searchRequests: 0, blockedExtraRequests: 2,
    nextRetryAt: '2026-11-11T20:00:00Z', boundedRetry: { reason: 'local-request-policy', failures: 2 }, errors: [failure] };
  const eligible = tikTokDirectProbePrevious(previous, now);
  assert.equal(eligible.nextRetryAt, '');
  assert.equal(previous.nextRetryAt, '2026-11-11T20:00:00Z');
  assert.deepEqual(eligible.boundedRetry, previous.boundedRetry);

  for (const variant of [
    { transport: 'direct-browser-search' },
    { searchRequests: 1 },
    { blockedExtraRequests: 0 },
    { lastSearchResponse: { status: 200 } },
    { errors: [{ ...failure, retryAfter: '3600' }] },
    { errors: [{ status: 429, transportReason: 'response-http-error' }] },
    { errors: [{ status: 0, transportReason: 'response-timeout' }] },
    { boundedRetry: undefined },
  ]) {
    const held = { ...previous, ...variant };
    assert.equal(tikTokDirectProbePrevious(held, now), held);
  }

  const result = await runTikTokApiDiscovery({ keywords: ['a', 'b'], now, previous: eligible, wait: never,
    request: async () => ({ ok: false, status: 429, retryAfter: '172800' }) });
  assert.equal(result.attemptedRequests, 1);
  assert.equal(result.nextRetryAt, '2026-11-12T20:00:00.000Z');
  const direct = { ...result, transport: 'direct-browser-search' };
  assert.equal(tikTokDirectProbePrevious(direct, now), direct);
  const oldHomepageCheck = { ...previous, transport: 'direct-browser-search', navigations: 1,
    checkedBy: { checkoutSha: '05060c270fa89da1247dd0e4fe206a6323f47bf9' },
    errors: [{ ...failure, transportReason: 'request-failed' }] };
  assert.equal(tikTokDirectProbePrevious(oldHomepageCheck, now).nextRetryAt, '');
  const otherRevision = { ...oldHomepageCheck, checkedBy: { checkoutSha: 'a-different-revision' } };
  assert.equal(tikTokDirectProbePrevious(otherRevision, now), otherRevision);

  const oldDirectUrlCheck = { ...previous, transport: 'direct-browser-search', navigations: 1,
    homepageNavigation: 'same-origin-redirect', errors: [{ status: 0, code: 'transport-unavailable' }] };
  const scheduledRun = { runId: '45077824293', checkoutSha: '93b17460f15e1dc6894726f304fe52c6490f4d2f' };
  assert.equal(tikTokDirectProbePrevious(oldDirectUrlCheck, now, scheduledRun).nextRetryAt, '');
  assert.equal(tikTokDirectProbePrevious(oldDirectUrlCheck, now, { ...scheduledRun, runId: 'different' }), oldDirectUrlCheck);
  const checkedBy = { ...oldDirectUrlCheck, checkedBy: { runId: 'new-probe' } };
  assert.equal(tikTokDirectProbePrevious(checkedBy, now, scheduledRun), checkedBy);
});

test('unclassified TikTok failures and legacy holds retain the conservative pause', async () => {
  const args = {keywords:['a','b'],normalize:normalizeTikTokApiItem,now,wait:never};
  const previous = {nextRetryAt:'2026-11-11T20:00:00.000Z',stoppedReason:'api-cooldown',errors:[]};
  const held = await runTikTokApiDiscovery({...args,previous,request:never});
  assert.equal(held.nextRetryAt,previous.nextRetryAt);
  assert.equal(held.boundedRetry,undefined);
  for (const failure of [
    {ok:false,status:0,transportReason:'no-search-request'},
    {ok:false,status:403,transportReason:'access-challenge'},
    {ok:false,status:0,transportReason:'request-policy-blocked',retryAfter:'invalid supplied value'},
  ]) {
    const result = await runTikTokApiDiscovery({...args,request:async()=>failure});
    assert.equal(result.nextRetryAt,'2026-11-11T20:00:00.000Z');
    assert.equal(result.boundedRetry,undefined);
  }
});

test('empty TikTok sample is bounded and later runs rotate rather than repeat the same keywords', async () => {
  const keywords=Array.from({length:9},(_,i)=>`food${i}`), attempted=[];
  const first=await runTikTokApiDiscovery({keywords,now,normalize:normalizeTikTokApiItem,request:async({keyword})=>{attempted.push(keyword);return valid([]);}});
  assert.equal(first.attemptedRequests,5);assert.equal(first.errors.length,0);
  assert.equal(first.stoppedReason,'empty-search-sample');assert.equal(first.nextRetryAt,'');
  assert.deepEqual(attempted,keywords.slice(0,5));
  attempted.length=0;
  await runTikTokApiDiscovery({keywords,now,previous:first,normalize:normalizeTikTokApiItem,request:async({keyword})=>{attempted.push(keyword);return valid([]);}});
  assert.equal(attempted[0],'food5');
});

test('full TikTok cloud scan starts in the configured order and can reach 1,200 posts after empty queries', async () => {
  const keywords = Array.from({ length: 25 }, (_, index) => `term-${index}`);
  const requests = [];
  const waits = [];
  let id = 7551234567891234567n;
  const report = await fetchTikTokApiCandidates({}, {
    keywords, now, fullKeywordScan: true, previous: { nextKeywordIndex: 12 },
    wait: async ms => waits.push(ms),
    request: async query => {
      requests.push(query);
      const data = Number(query.keyword.split('-')[1]) < 5 ? []
        : Array.from({ length: query.count }, () => ({ ...item, id: String(id++) }));
      return { ok: true, status: 200, body: { data, has_more: data.length > 0 } };
    },
  });

  assert.deepEqual(requests.slice(0, 5).map(query => query.keyword), keywords.slice(0, 5));
  assert.deepEqual(requests.slice(5, 8).map(query => [query.offset, query.count]), [[0, 30], [30, 30], [60, 30]]);
  assert.equal(report.rows.length, 1200);
  assert.equal(report.attemptedRequests, 45);
  assert.equal(report.stoppedReason, 'candidate-limit');
  assert.deepEqual(waits, Array(44).fill(350));
});

test('a full TikTok cloud scan stops at the first provider refusal and respects its wait', async () => {
  let calls = 0;
  const args = {
    keywords: ['one', 'two'], now, fullKeywordScan: true, wait: never,
    request: async () => { calls++; return { ok: false, status: 429, retryAfter: '172800' }; },
  };
  const failed = await fetchTikTokApiCandidates({}, args);
  assert.equal(calls, 1);
  assert.equal(failed.nextRetryAt, '2026-11-12T20:00:00.000Z');
  const held = await fetchTikTokApiCandidates({}, { ...args, previous: failed, request: never });
  assert.equal(held.attemptedRequests, 0);
  assert.equal(held.nextRetryAt, failed.nextRetryAt);
});

test('TikTok separates unrecognized items, duplicates and accepted API candidates', async () => {
  const report=await fetchTikTokApiCandidates({waitForTimeout:async()=>{}},{keywords:['food'],now,
    request:async()=>valid([item,{item}, {user_info:{id:'123'}}])});
  assert.equal(report.rows.length,1);assert.equal(report.rawItems,3);
  assert.equal(report.normalizedItems,2);assert.equal(report.ignoredItems,1);
});

test('TikTok HTTP-200 search challenge stops fallback immediately and persists cooldown', async () => {
  let calls=0;
  const result=await discoverTikTokLinksViaDuckDuckGo({queries:['a','b'],now,sleep:never,
    fetcher:async()=>{calls++;return new Response('<form id="challenge-form">');}});
  assert.equal(calls,1);assert.equal(result.links.length,0);assert.equal(result.errors.length,1);
  const held=await discoverTikTokLinksViaDuckDuckGo({queries:['a','b'],now,previousReport:{search:result},fetcher:never,sleep:never});
  assert.equal(held.attemptedQueries,0);assert.equal(held.nextRetryAt,result.nextRetryAt);
});

test('DuckDuckGo challenge with verified absent Retry-After gets one probe after four hours', async () => {
  const challenge = async () => {
    throw Object.assign(new Error('Search challenge; no bypass attempted'), {httpStatus:403,retryAt:'',retryAfterProvided:false});
  };
  const options = {search:challenge,sleep:never};
  const queries = ['a','b','c'];
  const first = await runInstagramSearchQueries(queries,{...options,now});
  assert.equal(first.nextRetryAt,'2026-11-11T00:00:00.000Z');
  assert.equal(first.errors[0].retryAfterProvided,false);
  assert.deepEqual(first.boundedRetry,{reason:'challenge-without-retry-after',failures:1,failedAt:now.toISOString()});
  const held = await runInstagramSearchQueries(queries,{...options,now:new Date('2026-11-10T23:59:59.999Z'),
    previousReport:{search:first},search:never});
  assert.equal(held.attemptedQueries,0);
  assert.deepEqual(held.boundedRetry,first.boundedRetry);
  const probeAt = new Date(held.nextRetryAt);
  const repeat = await runInstagramSearchQueries(queries,{...options,now:probeAt,previousReport:{search:held}});
  assert.equal(repeat.attemptedQueries,1);
  assert.equal(repeat.boundedRetry.failures,2);
  assert.equal(repeat.nextRetryAt,'2026-11-11T12:00:00.000Z');
  const failedProbe = await runInstagramSearchQueries(queries,{...options,now:probeAt,previousReport:{search:held},
    search:async()=>{throw new Error('network unavailable');}});
  assert.equal(failedProbe.attemptedQueries,1);
  assert.equal(failedProbe.nextRetryAt,'2026-11-12T00:00:00.000Z');
  const recovered = await runInstagramSearchQueries(queries,{...options,now:probeAt,previousReport:{search:held},search:async query=>[query]});
  assert.deepEqual(recovered.candidates,['b']);
  assert.equal(recovered.nextRetryAt,'');
  assert.equal(recovered.boundedRetry,undefined);
});

test('DuckDuckGo preserves explicit Retry-After and holds when historical evidence is missing', async () => {
  const challenge = 'Search challenge; no bypass attempted';
  const cases = [
    [{message:challenge,retryAt:'2026-11-12T20:00:00.000Z',retryAfterProvided:true},'2026-11-12T20:00:00.000Z'],
    [{message:challenge,retryAt:'',retryAfterProvided:true},'2026-11-11T20:00:00.000Z'],
    [{message:challenge,retryAt:''},'2026-11-11T20:00:00.000Z'],
    [{message:'HTTP 403',retryAt:'',retryAfterProvided:false},'2026-11-11T20:00:00.000Z'],
  ];
  for (const [failure,nextRetryAt] of cases) {
    const result = await runInstagramSearchQueries(['a','b'],{now,sleep:never,search:async()=>{
      throw Object.assign(new Error(failure.message),{httpStatus:403,...failure});
    }});
    assert.equal(result.nextRetryAt,nextRetryAt);
    assert.equal(result.boundedRetry,undefined);
    assert.equal(result.attemptedQueries,1);
  }
  const previous = {nextRetryAt:'2026-11-11T20:00:00.000Z',errors:[],stoppedReason:'search-cooldown'};
  const held = await runInstagramSearchQueries(['a','b'],{now,sleep:never,previousReport:{search:previous},search:never});
  assert.equal(held.nextRetryAt,previous.nextRetryAt);
  assert.equal(held.boundedRetry,undefined);
});

test('TikTok web search prioritizes current Vienna food offers under the existing host-only query cap', async () => {
  const queries=[];
  const url=`https://www.tiktok.com/@vienna.cafe/video/${item.id}`;
  const novemberInVienna = new Date('2026-10-31T23:05:00Z');
  const result=await discoverTikTokLinksViaDuckDuckGo({now:novemberInVienna,sleep:async()=>{},fetcher:async input=>{
    queries.push(new URL(input).searchParams.get('q'));
    return new Response(`<a class="result__a" href="${url}">food</a><a href="${url}">food</a>`);
  }});
  assert.equal(queries.length,25);
  assert.deepEqual(queries.slice(0, 3), [
    'site:tiktok.com Wien gratis Döner Neueröffnung November 2026',
    'site:tiktok.com Wien gratis Essen Eröffnung November 2026',
    'site:tiktok.com Wien Döner 1+1 November 2026',
  ]);
  assert.ok(queries.every(q => q.startsWith('site:tiktok.com ')));
  assert.equal(new Set(queries).size,25);
  assert.ok(queries.some(query => query.includes('"dahabdoener"')));
  assert.ok(queries.some(query => query.includes('"tadimakebap1"')));
  assert.deepEqual(result.links,[url]);
});

test('TikTok web search resolves relative result redirects and excludes navigation and lookalikes', async () => {
  const original = 'https://www.tiktok.com/@dahabdoener/video/7698001121721208086';
  const second = 'https://www.tiktok.com/@tadimakebap1/video/7697993250354826518';
  const nav = 'https://www.tiktok.com/@irrelevant/video/7697993250354826519';
  const wrapper = encodeURIComponent(original);
  const html = [
    '<a class="result__a" href="//duckduckgo.com/l/?uddg=' + wrapper + '&amp;rut=123">Dahab</a>',
    '<a class="result-link" href="/l/?uddg=' + encodeURIComponent(second) + '">Tadim</a>',
    '<a href="' + nav + '">Footer</a>',
    '<a class="result__a" href="https://news.invalid/?url=' + nav + '">Third party redirect</a>',
    '<a class="result__a" href="https://www.tiktok.com.evil.invalid/@irrelevant/video/7697993250354826519">Wrong domain</a>',
    '<a class="result__a" href="' + nav + '/comments">Wrong path</a>',
  ].join('');
  const result = await discoverTikTokLinksViaDuckDuckGo({ queries: ['wien'], fetcher: async () => new Response(html), now, sleep: never });
  assert.deepEqual(result.links, [original, second]);
});

test('Tavily keyless search makes one cache-only request and yields canonical leads without provider copy or dates', async () => {
  const original = `https://www.tiktok.com/@vienna.cafe/video/${item.id}`;
  let calls = 0;
  const result = await discoverTikTokLinksViaTavily({
    enabled: true, clock: () => now, fetcher: async (url, options) => {
      calls++;
      assert.equal(url, 'https://api.tavily.com/search');
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      assert.deepEqual(options.headers, {
        'Content-Type': 'application/json', 'X-Tavily-Access-Mode': 'keyless',
      });
      assert.deepEqual(JSON.parse(options.body), {
        query: 'Wien gratis Essen Döner Pizza Neueröffnung 1+1 Wien November 2026',
        search_depth: 'basic', country: 'austria', time_range: 'week', include_published_date: true,
        max_age_hours: -1, max_results: 20, include_domains: ['tiktok.com'],
        include_answer: false, include_raw_content: false, auto_parameters: false,
      });
      return Response.json({ results: [
        { url: original + '?from=search', content: 'unverified offer', published_date: '2026-11-09' },
        { url: original.replace('www.', 'm.').replace('vienna.cafe', 'renamed') },
        { url: original.replace('https:', 'http:') },
        { url: original.replace('www.tiktok.com', 'www.tiktok.com.invalid') },
        { url: original.replace('www.tiktok.com', 'user:pass@www.tiktok.com') },
        { url: original + '/subpage' },
      ] });
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, {
    status: 'completed', httpStatus: 200, nextRetryAt: '', queryIndex: 0, nextQueryIndex: 1,
    accessMode: 'keyless', attemptedQueries: 1, indexRows: 6, links: [original],
    completedQueriesByFamily: { opening: 1 }, familiesByVideoId: { [original.split('/').at(-1)]: ['opening'] },
  });
});

test('Tavily keyed mode requires both a secret and explicit free-plan confirmation', async () => {
  const request = { enabled: true, previous: { nextQueryIndex: 2 }, clock: () => now, fetcher: never };
  const apiKey = 'tvly-offline-fixture';
  const unconfirmed = await discoverTikTokLinksViaTavily({ ...request, apiKey });
  const missing = await discoverTikTokLinksViaTavily({ ...request, freePlanConfirmed: true });
  const disabled = await discoverTikTokLinksViaTavily({ ...request, apiKey, freePlanConfirmed: true, enabled: false });
  assert.equal(unconfirmed.status, 'free-plan-unconfirmed');
  assert.equal(missing.status, 'key-missing');
  assert.equal(disabled.status, 'disabled');
  for (const result of [unconfirmed, missing, disabled]) {
    assert.equal(result.attemptedQueries, 0);
    assert.equal(result.nextQueryIndex, 2);
    assert.ok(!JSON.stringify(result).includes(apiKey));
  }
});

test('a confirmed Tavily key uses only Bearer on the same cache-only endpoint and never falls back after denial', async () => {
  const apiKey = 'tvly-offline-fixture';
  let calls = 0;
  const request = {
    enabled: true, clock: () => now, apiKey, freePlanConfirmed: true, fetcher: async (url, options) => {
      calls++;
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      if (options.method === 'GET') {
        assert.equal(url, 'https://api.tavily.com/usage');
        assert.deepEqual(options.headers, { Authorization: `Bearer ${apiKey}` });
        return Response.json({ account: { current_plan: 'Researcher', plan_limit: 1000, plan_usage: 0,
          paygo_limit: null, paygo_usage: 0 }, key: { limit: 1, usage: 0 } });
      }
      assert.equal(url, 'https://api.tavily.com/search');
      assert.deepEqual(options.headers, { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` });
      const query = JSON.parse(options.body);
      assert.equal(query.search_depth, 'basic');
      assert.equal(query.max_age_hours, -1);
      assert.equal(query.auto_parameters, false);
      assert.ok(!options.body.includes(apiKey));
      return calls === 2 ? Response.json({ results: [], secret: apiKey })
        : Response.json({ error: apiKey }, { status: 401, headers: { 'Retry-After': '3600' } });
    },
  };
  const completed = await discoverTikTokLinksViaTavily(request);
  const denied = await discoverTikTokLinksViaTavily({ ...request, previous: completed });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.accessMode, 'keyed');
  assert.equal(denied.status, 'unavailable');
  assert.equal(denied.accessMode, 'keyed');
  assert.equal(denied.nextQueryIndex, completed.nextQueryIndex);
  assert.equal(denied.nextRetryAt, '2026-11-10T21:00:00.000Z');
  assert.ok(!JSON.stringify([completed, denied]).includes(apiKey));
  assert.equal(calls, 4);
});

test('the cache-only index rotates four Vienna food searches with one request per completed run', async () => {
  const queries = [];
  const expected = [
    'Wien gratis Essen Döner Pizza Neueröffnung 1+1 Wien',
    'Wien Neueröffnung gratis Döner Burger Pizza Verkostung Eröffnungsangebot',
    'Wien 1+1 Essen 2 für 1 Döner Pizza Burger Restaurant Angebot',
    'Wien gratis Kaffee Frühstück Croissant günstiges Mittagessen Aktion',
  ];
  let previous = {};
  for (let run = 0; run <= expected.length; run++) {
    previous = await discoverTikTokLinksViaTavily({
      enabled: true, previous, clock: () => now, fetcher: async (_url, options) => {
        queries.push(JSON.parse(options.body).query);
        return Response.json({ results: [] });
      },
    });
    assert.equal(previous.queryIndex, run % expected.length);
    assert.equal(previous.attemptedQueries, 1);
    assert.equal(queries.length, run + 1);
  }
  assert.deepEqual(queries, [...expected, expected[0]].map(terms => `${terms} November 2026`));
});

test('the cache-only index persists its own Retry-After or longer default even while switched off', async () => {
  const request = { enabled: true, clock: () => now, previous: { nextQueryIndex: 2 } };
  const limited = await discoverTikTokLinksViaTavily({ ...request,
    fetcher: async () => new Response('Do not retry yet', { status: 429, headers: { 'Retry-After': '7200' } }),
  });
  assert.equal(limited.status, 'rate-limited');
  assert.equal(limited.nextRetryAt, '2026-11-10T22:00:00.000Z');
  assert.equal(limited.nextQueryIndex, 2);
  assert.deepEqual(limited.links, []);
  const disabled = await discoverTikTokLinksViaTavily({ ...request, previous: limited, enabled: false, fetcher: never });
  assert.equal(disabled.status, 'disabled');
  assert.equal(disabled.nextRetryAt, limited.nextRetryAt);
  assert.equal(disabled.nextQueryIndex, limited.nextQueryIndex);
  const held = await discoverTikTokLinksViaTavily({ ...request, previous: disabled, fetcher: never });
  assert.equal(held.status, 'cooldown');
  assert.equal(held.attemptedQueries, 0);
  assert.equal(held.nextQueryIndex, limited.nextQueryIndex);
  const resumed = await discoverTikTokLinksViaTavily({
    ...request, previous: held, clock: () => new Date(held.nextRetryAt),
    fetcher: async () => Response.json({ results: [] }),
  });
  assert.equal(resumed.queryIndex, 2);
  assert.equal(resumed.nextQueryIndex, 3);
  const unavailable = await discoverTikTokLinksViaTavily({ ...request,
    fetcher: async () => new Response('Unavailable', { status: 403 }),
  });
  assert.equal(unavailable.nextRetryAt, '2026-11-11T20:00:00.000Z');
  assert.equal(unavailable.nextQueryIndex, 2);
  const malformed = await discoverTikTokLinksViaTavily({ ...request, fetcher: async () => Response.json({ error: 'Not results' }) });
  assert.equal(malformed.status, 'unavailable');
  assert.equal(malformed.nextRetryAt, unavailable.nextRetryAt);
  assert.equal(malformed.nextQueryIndex, 2);
});

test('public-only scanning blocks all visits until the latest known TikTok refusal expires', () => {
  const failure = { code: 'provider-error', status: 200, providerCode: '2483' };
  const previous = {
    apiDiscovery: {
      nextRetryAt: '2026-11-10T22:00:00Z', postVisitStop: { retryAt: '2026-11-10T21:00:00Z' },
      attemptedRequests: 1, lastFailure: failure, boundedRetry: { mode: 'single-request', failures: 1 },
    },
    searchDiscovery: { postVisitStop: { retryAt: '2026-11-11T02:00:00Z' } },
  };
  const leads = [`https://www.tiktok.com/@vienna.cafe/video/${item.id}`];
  const held = tikTokPublicOnlyAccess(previous, now);
  assert.equal(held.attemptedRequests, 0);
  assert.equal(held.lastFailure.providerCode, '2483');
  assert.equal(held.nextRetryAt, '2026-11-11T02:00:00.000Z');
  assert.deepEqual(held.postVisitStop, previous.searchDiscovery.postVisitStop);
  assert.deepEqual(selectTikTokPostVisits(held, leads, 120), { urls: [], deferredWebVisits: 1 });
  const ready = tikTokPublicOnlyAccess({ apiDiscovery: held }, new Date(held.nextRetryAt));
  assert.equal(ready.attemptedRequests, 0);
  assert.equal(ready.stoppedReason, 'public-only');
  assert.deepEqual(ready.boundedRetry, previous.apiDiscovery.boundedRetry);
  assert.deepEqual(selectTikTokPostVisits(ready, leads, 120), { urls: leads, deferredWebVisits: 0 });
  assert.deepEqual(selectTikTokPostVisits(ready, leads, 0).urls, []);
});

test('Instagram search reads nested result bodies and ignores unrelated links', () => {
  const page = '<div class="result"><div class="result__body"><a href="https://example.org">Fremd</a>'
    + '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.instagram.com%2Fvienna.cafe%2Freel%2FFreshStory01%2F">Wiener Kaffee</a>'
    + '<div class="result__snippet">Gratis <b>Kaffee</b> am Freitag</div></div></div>'
    + '<a href="https://www.instagram.com/p/FooterPost01/">Footer</a>'
    + '<div class="result"><a class="result__a" href="https://instagram.com.example/p/FakePost01/">Falscher Host</a></div>'
    + '<div class="result"><a class="result__a" href="https://example.org/?url=https://www.instagram.com/p/WrappedPost01/">Fremder Redirect</a></div>';
  assert.deepEqual(parseInstagramSearchResults(page), [{
    url: 'https://www.instagram.com/reel/FreshStory01/', title: 'Wiener Kaffee', snippet: 'Gratis Kaffee am Freitag',
  }]);
});

test('Instagram search reserves account slots, rotates topics, and never exceeds its existing cap', () => {
  const args={general:Array.from({length:60},(_,i)=>`site:instagram.com/reel wien food${i}`),
    accounts:[{username:'vienna.cafe'},{username:'kebab.wien'}],configured:['site:instagram.com wien pizza'],limit:6};
  const first=planInstagramQueries(args),second=planInstagramQueries({...args,bucket:1});
  assert.equal(first.length,6);assert.equal(new Set(first).size,6);
  assert.ok(first.some(q=>q.includes('"vienna.cafe"')));
  assert.ok(first.includes('site:instagram.com wien pizza'));
  assert.ok(first.every(q=>!q.includes('site:instagram.com/vienna.cafe')));
  assert.notDeepEqual(first,second);
  assert.deepEqual(planInstagramQueries({...args,limit:0}),[]);
});

test('Instagram search keeps reviewed food provenance and cannot resurrect moderated or non-food sources', () => {
  const accounts=loadWatchlist({watchlist:{accounts:[
    {username:'fixture_local',category:'food',priority:50},
    {username:'fixture_blocked_cafe',category:'food',priority:50,blockedByModeration:true},
    {username:'flugninja.at',category:'food',priority:100},
    {username:'fixture_software',category:'software',priority:100},
  ]},registry:{accounts:[
    {username:'fixture_local',priorityScore:100},
    {username:'fixture_blocked_cafe',priorityScore:100},
  ]}});
  const local=accounts.find(a=>a.username==='fixture_local');
  assert.equal(local.priority,100);assert.equal(local.foodSourceReason,'reviewed-food-watchlist');
  for (const name of ['fixture_blocked_cafe','flugninja.at','fixture_software']) assert.ok(!accounts.some(a=>a.username===name));
});

test('Instagram resumes after a blocked query without erasing or extending the pause', async () => {
  const queries=['a','b','c']; const attempts=[];
  const blocked=await runInstagramSearchQueries(queries,{now,sleep:never,search:async q=>{
    attempts.push(q);return readPublicSearchResponse(new Response('<div class="anomaly-modal">',{headers:{'Retry-After':'86400'}}),now);
  }});
  assert.equal(blocked.nextQueryIndex,1);
  const held=await runInstagramSearchQueries(queries,{now,previousReport:{search:blocked},search:never,sleep:never});
  assert.equal(held.nextQueryIndex,1);assert.equal(held.nextRetryAt,blocked.nextRetryAt);
  attempts.length=0;
  await runInstagramSearchQueries(queries,{now:new Date(blocked.nextRetryAt),previousReport:{search:held},sleep:async()=>{},search:async q=>{attempts.push(q);return [];}});
  assert.deepEqual(attempts,['b','c','a']);
});
