import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildVerifiedTikTokFocusQueries, readVerifiedTikTokFocusOriginals } from '../scraper/tiktok-public-index-queries.js';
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

async function replay(verifiedOriginals, { remaining = 14, previous = {}, history, searchFailure = false } = {}) {
  const requests = [];
  const result = await discoverTikTokLinksViaTavily({ enabled:true,apiKey:'offline-test-key',freePlanConfirmed:true,
    verifiedOriginals, previous, history, instagramIndex:{enabled:true,previous:{}}, clock:()=>now, sleep:async()=>{},
    fetcher:async(url,options)=>{
      assert.equal(options.credentials,'omit');
      if(url.endsWith('/usage')) return Response.json({account:{current_plan:'Free',plan_limit:1000,plan_usage:1000-remaining,paygo_usage:0,paygo_limit:0},key:{usage:0,limit:null}});
      const request=JSON.parse(options.body);requests.push(request);
      assert.equal(request.search_depth,'basic');assert.equal(request.max_age_hours,-1);
      if(searchFailure && request.query.includes('site:tiktok.com/@')) return new Response('',{status:429,headers:{'retry-after':'3600'}});
      return Response.json({results:[],usage:{credits:1}});
    },
  });
  return {result,requests};
}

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

test('creator slot shares the existing preferred-family allowance without replacing remaining family slots',async()=>{
  const history=[{at:'2026-11-29T12:00:00.000Z',families:{opening:{completedQueries:2,confirmedNewCampaigns:1}}}];
  const focused=await replay([original()],{history});
  assert.equal(focused.requests.length,14);
  assert.match(focused.requests[3].query,/site:tiktok\.com\/@/);
  for(const index of [7,11]) assert.match(focused.requests[index].query,/eröffnung|opening/i);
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
