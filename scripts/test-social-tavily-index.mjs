import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {collectIndex} from './run-social-tavily-index.mjs';
import {sharedIndex,socialFile} from '../scraper/social-tavily-state.js';
import {readMacPriority} from '../scraper/tiktok-mac-priority.js';

const start='2026-12-17T15:00:00.000Z', before='2026-12-14T16:10:00.000Z';
const igFile='source-state/instagram-tavily-index.json';
const url='https://www.tiktok.com/@wienfood/video/7711008298236988694';
const post='https://www.instagram.com/p/ViennaABC10/';
function setup(t,usage={},overrides={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'social-index-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for (const dir of ['docs','source-state']) fs.mkdirSync(path.join(root,dir));
  const save=(file,data)=>fs.writeFileSync(path.join(root,file),JSON.stringify(data));
  const read=file=>JSON.parse(fs.readFileSync(path.join(root,file)));
  const report={lastUpdated:before,pendingIndexedTikTokLinks:[],tavilyDiscovery:{nextQueryIndex:3,nextRetryAt:'',attemptedQueries:1}};
  save('docs/tiktok-scanner-report.json',report);
  const ig={version:1,updatedAt:before,links:[],nextRetryAt:''};
  save(igFile,ig);
  const moderation={hiddenDeals:[],blockedIds:[],blockedUrls:[],blockedText:[],blockedProviders:['djmosaken']};
  save('docs/deal-moderation.json',moderation);
  for (const file of ['deals','deals-pending-all','deals-pending-tiktok','deals-pending-tiktok-browser']) save('docs/'+file+'.json',{deals:[]});
  save('docs/slack-seen-posts.json',{seenPostKeys:[]});
  save('docs/deal-review-feedback.json',{events:[]});
  save('docs/sent-deal-ids.json',{});
  const requests=[];
  const params={root,runId:'1234',event:'schedule',confirmed:true,apiKey:'fixture',clock:()=>new Date(start),sleep:async()=>{},
    fetcher:async (target,options)=>{
      const body=JSON.parse(options.body||'{}');
      requests.push({target,body});
      if(target==='https://api.tavily.com/usage')return Response.json({account:{current_plan:'free',
        plan_limit:1000,plan_usage:901,paygo_limit:0,paygo_usage:0,...usage},key:{usage:901,limit:null}});
      if(target!=='https://api.tavily.com/search')throw Error('unexpected network');
      return Response.json({results:[{url:body.include_domains[0]==='instagram.com'?post:url,title:'FAKE PRICE',content:'FAKE PRICE'}],
        usage:{credits:1}});
    },...overrides};
  return {root,params,read,save,requests,report,ig,moderation};
}
test('real two-slot cursor and free credit split, both caches, no copy or review metadata, genuine Mac reader',async t=>{
  const f=setup(t),result=await collectIndex(f.params);
  assert.equal(result.status,'completed');
  assert.equal(f.requests.length,5);
  for(const {target,body} of f.requests.slice(1)) {
    assert.equal(target,'https://api.tavily.com/search');
    assert.equal(body.max_age_hours,-1);
    assert.equal(body.search_depth,'basic');
  }
  assert.equal(result.credits,4);
  const saved=f.read(socialFile), ig=f.read(igFile);
  assert.equal(ig.links[0].url,post);
  assert.equal(saved.pendingIndexedTikTokLinks[0].url,url);
  assert.equal(saved.tavilyDiscovery.nextQueryIndex,6);
  assert.deepEqual(f.read('docs/tiktok-scanner-report.json'),f.report);
  assert.ok(!JSON.stringify([ig,saved]).includes('FAKE PRICE'));
  assert.ok(!saved.focusHandles.includes('djmosaken'));
  assert.ok(saved.creatorHandles.includes('derputtler'));
  const api=()=>{
    const raw=fs.readFileSync(path.join(f.root,socialFile));
    return {path:socialFile,type:'file',size:raw.length,encoding:'base64',content:raw.toString('base64'),
      sha:createHash('sha1').update('blob '+raw.length+'\0').update(raw).digest('hex')};
  };
  const hints=readMacPriority(api,'example/test',new Date(start));
  assert.ok(hints.urls.has(url) && hints.authors.has('derputtler'));
  assert.equal(sharedIndex(f.root,f.report,new Date(start)).consumed,true);
  assert.equal((await collectIndex({...f.params,runId:'1235'})).status,'slot-used');
  assert.equal(f.requests.length,5);
  const later=()=>new Date('2026-12-17T17:20:00.000Z');
  assert.equal((await collectIndex({...f.params,clock:later,runId:'1235'})).status,'completed');
  assert.equal(f.read(socialFile).pendingIndexedTikTokLinks[0].firstSeenAt,start);
  assert.equal(f.read(igFile).links[0].indexedAt,start);
});
test('free budget exhausted or pay-as-you-go possible stops before search',async t=>{
  for (const u of [{plan_usage:1000},{paygo_usage:1},{paygo_limit:5},{current_plan:'research'}]){
    const f=setup(t,u),r=await collectIndex(f.params);
    assert.match(r.status,/^free-(plan-unverified|credits-exhausted)$/);
    assert.equal(f.requests.length,1);
    assert.deepEqual(f.read(igFile),f.ig);
  }
});
test('hold or malformed state stops before requests, throttling is persisted in both places',async t=>{
  const f=setup(t);
  const pause='2026-12-19T13:00:00.000Z';
  f.save(igFile,{...f.ig,nextRetryAt:'bad'});
  await assert.rejects(collectIndex(f.params));
  f.save(igFile,{...f.ig,nextRetryAt:pause});
  assert.equal((await collectIndex(f.params)).status,'cooldown');
  assert.equal(f.requests.length,0);
  assert.equal(f.read(socialFile).tavilyDiscovery.nextRetryAt,pause);
  const g=setup(t);
  await collectIndex({...g.params,fetcher:async()=>new Response('',{status:429,headers:{'retry-after':'54000'}})});
  const deadline=g.read(socialFile).tavilyDiscovery.nextRetryAt;
  assert.ok(Date.parse(deadline)>=Date.parse(start)+54000000);
  assert.equal(g.read(igFile).nextRetryAt,deadline);
  const h=setup(t);
  h.save('docs/tiktok-scanner-report.json',{...h.report,tavilyDiscovery:{nextQueryIndex:-1,nextRetryAt:''}});
  await assert.rejects(collectIndex(h.params));
  assert.equal(h.requests.length,0);
});
test('a later browser scan replaces the cursor only on real attempts, while either cooldown is binding',async t=>{
  const f=setup(t);
  await collectIndex(f.params);
  const now=new Date('2026-12-18T04:30:00Z');
  const browser={...f.report,lastUpdated:'2026-12-17T17:30:00.000Z',
    tavilyDiscovery:{attemptedQueries:0,nextQueryIndex:100,nextRetryAt:'2026-12-19T00:00:00.000Z'}};
  const prior=sharedIndex(f.root,browser,now);
  assert.equal(prior.previous.nextQueryIndex,6);
  assert.equal(prior.previous.nextRetryAt,browser.tavilyDiscovery.nextRetryAt);
  browser.tavilyDiscovery.attemptedQueries=1;
  assert.equal(sharedIndex(f.root,browser,now).previous.nextQueryIndex,100);
  assert.equal(sharedIndex(f.root,browser,now).consumed,true);
  browser.tavilyDiscovery.lastAttemptedAt=browser.lastUpdated;
  browser.tavilyDiscovery.attemptedQueries=0;
  browser.lastUpdated='2026-12-17T17:42:00.000Z';
  assert.equal(sharedIndex(f.root,browser,now).consumed,true);
  assert.equal(sharedIndex(f.root,browser,now).previous.nextQueryIndex,100);
});
test('isolated job retains admission, no cloud browser, login, Slack or model credentials on the index path',()=>{
  const text=fs.readFileSync(new URL('../.github/workflows/tiktok-deals.yml',import.meta.url),'utf8');
  const scan=text.split('  scan-deals:')[1].split('  import-browser-posts:')[0];
  assert.match(scan,/needs\.source-admission\.outputs\.allowed == 'true'/);
  const blocks=scan.split('      - name: ');
  const browserSteps=blocks.slice(blocks.findIndex(s=>s.startsWith('Install Playwright')),blocks.findIndex(s=>s.startsWith('Search the free')));
  assert.ok(browserSteps.length>=14);
  for(const s of browserSteps)assert.match(s,/if: \$\{\{ vars\.TIKTOK_CLOUD_SCAN_ENABLED == 'true'/);
  const idx=scan.split('Search the free public index')[1];
  assert.match(idx,/TIKTOK_CLOUD_SCAN_ENABLED == 'false'/);
  assert.match(idx,/run-social-tavily-index.mjs/);
  assert.doesNotMatch(idx,/secrets\.(?!(?:TAVILY_API_KEY|TAVIILY_API_KEY|DISCOVERY_STATE_KEY)\b)|docs\/|--skip-conflicts/);
  assert.match(idx,/node scripts\/discovery-work\.mjs preflight\s+node scripts\/run-social-tavily-index\.mjs/);
  assert.match(idx,/if:.*always\(\).*TIKTOK_CLOUD_SCAN_ENABLED == 'false'[\s\S]*?node scripts\/discovery-work-publish\.mjs --force social-tavily-index/);
});

test('absent usage receipt is never recorded as free and stops follow-up queries',async t=>{
  const f=setup(t);
  let queries=0;
  const r=await collectIndex({...f.params,fetcher:(u,o)=>{
    if (u.endsWith('/usage'))return f.params.fetcher(u,o);
    queries++;
    return Response.json({results:[{url}]});
  }});
  assert.equal(queries,1);
  assert.equal(r.status,'missing-credit-receipt');
  assert.equal(r.credits,null);
  assert.equal(f.read(socialFile).pendingIndexedTikTokLinks.length,0);
  assert.equal(f.read(igFile).nextRetryAt,'2026-12-18T15:00:00.000Z');
});
