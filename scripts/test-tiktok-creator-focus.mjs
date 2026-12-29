import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildTavilyTikTokQueries, buildVerifiedTikTokFocusQueries, readVerifiedTikTokFocusOriginals } from '../scraper/tiktok-public-index-queries.js';
import { discoverTikTokLinksViaTavily } from '../scraper/tiktok-public-index.js';

const now = new Date('2026-11-30T17:15:00.000Z');
const original = (handle = 'food.wien', changes = {}) => ({
  id: `tiktok-${handle}`, url: `https://www.tiktok.com/@${handle}/video/7711008298236988694`,
  originSource: 'tiktok-deals-scanner', category: 'essen', ownerUsername: handle,
  pubDate: '2026-11-29T12:00:00.000Z', pubDateSource: 'time.datetime',
  sourcePublishedAt: '2026-11-29T12:00:00.000Z', sourcePublishedAtSource: 'time.datetime',
  viennaEvidence: {verified:true,source:'tiktok-post',detail:'Original explicitly locates this food offer in Wien'},
  pipelineLifecycle: {stage:'extracted',extractedAt:'2026-11-29T13:00:00.000Z'},
  ...changes,
});

async function replay(verifiedOriginals, { remaining = 14, previous = {}, history, searchFailure = false, failAt,
  viennaHandles = [], results = [], credits = 1, keywordResults = () => [] } = {}) {
  const requests = [];
  const result = await discoverTikTokLinksViaTavily({ enabled:true,apiKey:'offline-test-key',freePlanConfirmed:true,
    verifiedOriginals, viennaHandles, previous, history, instagramIndex:{enabled:true,previous:{}}, clock:()=>now, sleep:async()=>{},
    fetcher:async(url,options)=>{
      assert.equal(options.credentials,'omit');
      if(url.endsWith('/usage')) return Response.json({account:{current_plan:'Free',plan_limit:1000,plan_usage:1000-remaining,paygo_usage:0,paygo_limit:0},key:{usage:0,limit:null}});
      const request=JSON.parse(options.body);requests.push(request);
      assert.equal(request.search_depth,'basic');assert.equal(request.max_age_hours,-1);
      if(requests.length===failAt || (searchFailure && request.query.includes('site:tiktok.com/@'))) {
        return new Response('',{status:429,headers:{'retry-after':'3600'}});
      }
      return Response.json(request.query.includes('site:tiktok.com/@')
        ? { results, usage: { credits } } : {results:keywordResults(request),usage:{credits:1}});
    },
  });
  return {result,requests};
}

test('local hashtags replace only ordinary month terms, with separate URL counts and no additional requests', async () => {
  const plan = buildTavilyTikTokQueries(now);
  assert.equal(new Set(plan).size, plan.length);
  assert.ok(plan.slice(0,4).every(query => query.endsWith('November 2026')));
  const tagged = plan.slice(4).filter(query => query.startsWith('Wien #'));
  assert.equal(tagged.length, Math.ceil((plan.length - 4) / 5));
  assert.ok(tagged.every(query => /^Wien #(?:wienfood|wienessen|viennafood) [^#]+$/.test(query)));
  const first = original('first.wien').url;
  const second = original('other').url.replace('8694', '8695');
  const {result,requests} = await replay([], {
    viennaHandles: ['first.wien'],
    keywordResults: ({query}) => query.startsWith('Wien #')
      ? [{url:first, content:'unverified-price'}, {url:first + '?q=tracking'}, {url:second}]
      : [{url:second}, {url:'https://www.tiktok.com/discover/wien'}],
  });
  assert.equal(requests.length, 14);
  assert.equal(result.reportedSearchCredits, 14);
  assert.ok(requests.every(request => request.time_range === 'week' && request.max_age_hours === -1));
  assert.equal(result.nextQueryIndex, 12);
  assert.deepEqual(result.keywordYield, {
    overlapVideos: 1,
    month: {completedQueries:10, indexRows:20, distinctVideos:1, matchingFocusVideos:0},
    localTag: {completedQueries:2, indexRows:6, distinctVideos:2, matchingFocusVideos:1},
  });
  assert.deepEqual(result.links, [second, first]);
  assert.doesNotMatch(JSON.stringify(result), /unverified-price|tracking/);
});

test('Vienna focus takes just the vacant creator slot, preserves the Instagram slot and never uses snippet evidence', async () => {
  const viennaHandles = ['first.wien', 'next.wien', 'first.wien', 'not a handle', 'evil.dev/query'];
  const url = original('first.wien').url;
  const results = [{ url, content: 'fake-offer' }, { url: url + '?tracking=1' }, { url: 'https://www.tiktok.com/discover/wien' }];
  const first = await replay([], { viennaHandles, results, previous: { nextFocusIndex: 5 } });
  assert.equal(first.requests.length, 14);
  assert.equal(first.requests[3].query, 'site:tiktok.com/@first.wien/ Wien Aktion gratis Essen Angebot');
  assert.equal(first.requests.filter(row => row.query.includes('site:tiktok.com/@')).length, 1);
  assert.equal(first.requests.at(-1).include_domains[0], 'instagram.com');
  assert.deepEqual(first.result.links, [url]);
  assert.deepEqual(first.result.videoRows, { distinctVideo: 1, repeatedVideo: 1, invalidOrOtherUrl: 1, beyondLimit: 0 });
  assert.equal(first.result.viennaFocus.eligibleHandles, 2);
  assert.equal(first.result.viennaFocus.matchingVideoLinks, 1);
  assert.equal(first.result.completedQueriesByFamily['vienna-profile'], 1);
  assert.equal(first.result.creatorFocus, undefined);
  assert.equal(first.result.nextFocusIndex, 5);
  assert.equal(first.result.nextViennaFocusIndex, 1);
  assert.ok(!JSON.stringify(first.result).includes('fake-offer'));
  const second = await replay([], { viennaHandles, previous: first.result });
  assert.match(second.requests[3].query, /@next\.wien\//);
  assert.equal(second.result.nextViennaFocusIndex, 0);
  const fresh = await replay([original()], { viennaHandles, previous: first.result });
  assert.equal(fresh.result.creatorFocus.handle, 'food.wien');
  assert.equal(fresh.result.viennaFocus, undefined);
  assert.equal(fresh.result.nextViennaFocusIndex, 1);
});

test('Vienna slot preserves its cursor through small budgets, missing receipts and rate limits', async () => {
  const base = { viennaHandles: ['first.wien', 'next.wien'], previous: { nextViennaFocusIndex: 1 } };
  const short = await replay([], { ...base, remaining: 4 });
  assert.equal(short.result.viennaFocus, undefined);
  assert.equal(short.result.nextViennaFocusIndex, 1);
  const failed = await replay([], { ...base, searchFailure: true });
  assert.equal(failed.requests.length, 4);
  assert.equal(failed.result.status, 'rate-limited');
  assert.equal(failed.result.nextViennaFocusIndex, 1);
  const held = await replay([], { ...base, previous: failed.result });
  assert.equal(held.result.status, 'cooldown');
  assert.equal(held.requests.length, 0);
  assert.equal(held.result.nextViennaFocusIndex, 1);
  const missing = await replay([], { ...base, credits: null });
  assert.equal(missing.result.nextViennaFocusIndex, 1);
});

test('focus derives only literal original handles from successful current Vienna food records',()=>{
  const valid=original();
  const selected=buildVerifiedTikTokFocusQueries([valid,valid,original('second.wien')],now);
  assert.equal(selected.length,2);
  assert.match(selected[0].query,/^site:tiktok\.com\/@food\.wien\/ Wien gratis Essen Aktion Angebot November 2026$/i);
  for(const changes of [
    {ownerUsername:'invented'}, {originSource:'tavily'}, {pubDateSource:'url.tiktokVideoId'},
    {pubDateSource:'index-snippet'}, {viennaEvidence:{verified:true,source:'tiktok-media-ai'}},
    {category:'kultur'}, {sourcePublishedAt:'2026-11-28T12:00:00.000Z'}, {pipelineLifecycle:{}},
    {validUntil:'2026-11-29'}, {validUntil:'2026-11-30T16:00:00.000Z'}, {manualDecision:'rejected'},
    {url:valid.url+'?tracking=1'}, {url:valid.url+'\n'},
    {pubDate:'2026-10-29T12:00:00.000Z',sourcePublishedAt:'2026-10-29T12:00:00.000Z'},
    {pubDate:'2026-12-01T12:00:00.000Z',sourcePublishedAt:'2026-12-01T12:00:00.000Z'},
  ]) assert.deepEqual(buildVerifiedTikTokFocusQueries([original('food.wien',changes)],now),[],JSON.stringify(changes));
  assert.equal(buildVerifiedTikTokFocusQueries([original('food.wien',{validUntil:'2026-11-30'})],now).length,1);
});

test('one creator query replaces an existing slot inside fourteen credits and preserves exploration and Instagram',async()=>{
  const base=await replay([]);
  const focused=await replay([original(),original('second.wien')]);
  assert.equal(focused.result.budget.plannedQueries,14);
  assert.equal(focused.requests.length,14);
  assert.equal(focused.result.reportedSearchCredits,14);
  assert.equal(focused.requests.filter(r=>r.query.includes('site:tiktok.com/@')).length,1);
  assert.equal(focused.requests.filter(r=>r.include_domains[0]==='instagram.com').length,1);
  assert.equal(focused.result.nextQueryIndex,base.result.nextQueryIndex-1);
  assert.deepEqual(focused.requests.filter(r=>!r.query.includes('site:tiktok.com/@')&&r.include_domains[0]!=='instagram.com'),base.requests.slice(0,12));
  assert.equal(focused.result.creatorFocus.completedQueries,1);
  assert.equal(focused.result.nextFocusIndex,1);
  const next=await replay([original(),original('second.wien')],{previous:focused.result});
  assert.equal(next.result.creatorFocus.handle,'second.wien');
});

test('no verified current original or fewer than four TikTok slots leaves baseline requests exactly unchanged',async()=>{
  assert.deepEqual(await replay([original('bad',{pubDateSource:'url.tiktokVideoId'})]),await replay([]));
  assert.deepEqual(await replay([original()],{remaining:4}),await replay([],{remaining:4}));
});

const openingHistory = [{at:'2026-11-29T12:00:00.000Z',families:{opening:{completedQueries:2,confirmedNewCampaigns:1}}}];

test('creator slot shares the existing preferred-family allowance without replacing remaining family slots',async()=>{
  const focused=await replay([original()],{history:openingHistory});
  assert.equal(focused.requests.length,14);
  assert.match(focused.requests[3].query,/site:tiktok\.com\/@/);
  for(const index of [7,11]) assert.match(focused.requests[index].query,/eröffnung|opening/i);
});

test('a late preferred query is charged once as the next run passes its slot',async()=>{
  const plan=buildTavilyTikTokQueries(now);
  const options={remaining:21,history:openingHistory};
  const first=await replay([],{...options,previous:{nextQueryIndex:53}});
  assert.equal(first.result.nextQueryIndex,72);
  assert.deepEqual(first.result.completedAhead.indices,[73]);
  const next=await replay([],{...options,previous:first.result});
  assert.deepEqual(next.requests.slice(0,2).map(row=>row.query),[plan[72],plan[74]]);
  const all=[...first.requests,...next.requests];
  assert.equal(new Set(all.filter(r=>r.include_domains[0]==='tiktok.com').map(r=>r.query)).size,40);
  assert.equal(all.filter(r=>r.include_domains[0]==='instagram.com').length,2);
  assert.equal(first.result.reportedSearchCredits+next.result.reportedSearchCredits,42);
  assert.match(plan[73],/Döner 1 Euro Eröffnung #wien/);
});

test('a failed priority search is never marked completed and its provider pause still holds',async()=>{
  const denied=await replay([],{remaining:5,history:openingHistory,previous:{nextQueryIndex:60},failAt:4});
  assert.equal(denied.result.status,'rate-limited');
  assert.equal(denied.result.nextQueryIndex,63);
  assert.equal(denied.result.completedAhead,undefined);
  const held=await replay([],{previous:denied.result});
  assert.equal(held.result.status,'cooldown');
  assert.equal(held.result.nextRetryAt,denied.result.nextRetryAt);
  assert.equal(held.requests.length,0);
});

test('a later shared-index pause retains an already completed TikTok position',async()=>{
  const limited=await replay([],{remaining:5,history:openingHistory,previous:{nextQueryIndex:60},failAt:5});
  assert.equal(limited.result.status,'rate-limited');
  assert.deepEqual(limited.result.completedAhead.indices,[64]);
  const held=await replay([],{previous:limited.result});
  assert.equal(held.result.status,'cooldown');
  assert.deepEqual(held.result.completedAhead,limited.result.completedAhead);
  assert.equal(held.requests.length,0);
});

test('the skip list is bound to the query plan and cannot crowd out a full rotation',async()=>{
  const plan=buildTavilyTikTokQueries(now);
  const {result}=await replay([],{remaining:5,history:openingHistory,previous:{nextQueryIndex:60}});
  const stale={...result,completedAhead:{...result.completedAhead,planId:'obsolete'}};
  const next=await replay([],{previous:stale,remaining:3});
  assert.deepEqual(next.requests.slice(0,2).map(r=>r.query),plan.slice(63,65));
  const invalid={...result,completedAhead:{...result.completedAhead,indices:['63',-1,null,1.5,999,64,...plan.keys()]}};
  const full=await replay([],{previous:invalid,remaining:1000,history:openingHistory});
  assert.equal(full.requests.length,plan.length);
  assert.equal(new Set(full.requests.slice(0,-1).map(r=>r.query)).size,plan.length-1);
  assert.equal(full.requests.some(r=>r.query===plan[64]),false);
  assert.deepEqual(full.requests.at(-1).include_domains,['instagram.com']);
});

test('failed creator search preserves its cursor and respects the existing stop/retry policy',async()=>{
  const {result,requests}=await replay([original(),original('second.wien')],{searchFailure:true});
  assert.equal(requests.length,4);
  assert.equal(result.status,'rate-limited');
  assert.equal(result.creatorFocus.completedQueries,0);
  assert.equal(result.nextFocusIndex,0);
  assert.ok(Date.parse(result.nextRetryAt)>+now);
});

test('a short-budget run preserves the independent creator cursor for the next eligible run',async()=>{
  const {result}=await replay([original(),original('second.wien')],{remaining:4,previous:{nextFocusIndex:1}});
  assert.equal(result.nextFocusIndex,1);
  assert.equal(result.creatorFocus,undefined);
});

test('source reader fails closed for moderation and excludes removed records',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tiktok-focus-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const write=(file,value)=>fs.writeFileSync(path.join(dir,file),JSON.stringify(value));
  const first=original();
  write('deals-pending-tiktok.json',{deals:[first]});
  assert.deepEqual(readVerifiedTikTokFocusOriginals(dir,{now}),[]);
  write('deal-moderation.json',{});
  assert.deepEqual(readVerifiedTikTokFocusOriginals(dir,{now}),[first]);
  write('deal-moderation.json',{hiddenDeals:[{url:first.url}]});
  assert.deepEqual(readVerifiedTikTokFocusOriginals(dir,{now}),[]);
  write('deal-moderation.json',{hiddenDeals:'invalid'});
  assert.deepEqual(readVerifiedTikTokFocusOriginals(dir,{now}),[]);
});
