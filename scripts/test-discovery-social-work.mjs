import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {collectorState,openCollectorState} from '../scraper/discovery-collector-state.js';
import {loadDiscoveryState} from '../scraper/discovery-work-state.js';
import {dailyPostWork} from '../scraper/instagram-daily-sync.js';
import {combinedWork} from '../scraper/wien-combined-work.js';
import {runWienDealsCombined} from '../scraper/wien-deals-combined.js';
import {socialIndexWork,savedIndexLeads} from '../scraper/social-index-work.js';

process.env.DISCOVERY_STATE_DURABLE='0';
const now=new Date('2026-08-22T13:00:00Z');
const instagram='https://www.instagram.com/p/';
function fixture(t) {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'discovery-index-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return {root,key:randomBytes(32).toString('hex'),now};
}

test('Tavily preserves eligible leads past the legacy cache size and requires durable downstream confirmation',t=>{
  const options=fixture(t);
  const index=socialIndexWork(options);
  const rows=Array.from({length:35},(_,i)=>({url:instagram+'Valid'+i+'/?tracking=private',content:'Made up price'}));
  index.onIndexRows(rows,{platform:'instagram',receipt:true});
  index.onIndexRows([{url:instagram+'NoReceipt/'}],{platform:'instagram',receipt:false});
  index.onIndexRows([{url:'https://www.tiktok.com/@wienfood/video/7711008298236988694'}],{platform:'tiktok',receipt:true});
  const leads=savedIndexLeads('instagram',options);
  assert.equal(leads.length,35);
  assert.equal(savedIndexLeads('tiktok',options).length,1);
  assert.doesNotMatch(JSON.stringify(loadDiscoveryState('social-tavily-index',options)),/private|Made up price/);
  const downstream=openCollectorState('instagram-ai',options);
  downstream.receive('proof',leads[0]);
  assert.equal(index.reconcile().merged,0);
  downstream.checkpoint();
  assert.equal(index.reconcile().merged,1);
  assert.equal(savedIndexLeads('instagram',options).length,34);
  assert.equal(savedIndexLeads('tiktok',{...options,now:new Date(+now+48*3600000)}).length,0);
  assert.equal(loadDiscoveryState('social-tavily-index',options).queue.length,36);
});

test('Instagram Daily registers the whole timeline before taking any visit and resumes using original dates',t=>{
  t.mock.timers.enable({apis:['Date'],now});
  const source={username:'testcafe',sourceType:'seed-account',key:'acct:testcafe'};
  const options=fixture(t);
  const work=dailyPostWork(openCollectorState('instagram-daily',options),now);
  const urls=Array.from({length:8},(_,i)=>instagram+'Daily'+i+'/');
  assert.equal(work.timeline(source,urls).length,4);
  assert.equal(loadDiscoveryState('instagram-daily',options).queue.length,8);
  const data={ldCaption:'Gratis Kaffee in Wien, 1+1 gratis Espresso. Aktion nur heute in 1070 Wien!',ldDate:now.toISOString(),ldAuthor:'Test Cafe'};
  work.post(source,urls[0],data);
  work.post(source,urls[1],{...data,ldCaption:'Neues Foto in Wien'});
  work.post(source,urls[2],{...data,ldDate:'2026-08-21T15:00:00Z'});
  const replay=dailyPostWork(openCollectorState('instagram-daily',options),now);
  const result=replay.drain([source]);
  assert.equal(result.accepted.length,1);
  assert.equal(result.accepted[0].deal.url,urls[0]);
  assert.equal(result.accepted[0].deal.expires,'2026-08-22');
  assert.equal(result.processing.awaitingDelivery,1);
  assert.equal(result.processing.pending,7);
  assert.ok(loadDiscoveryState('instagram-daily',options).queue.some(row=>row.reason==='media-or-original-needed'));
});

test('Graph registers variations before pagination dedupe and never copies child paging credentials',t=>{
  const options=fixture(t);
  const source='wien-combined',work=combinedWork(openCollectorState(source,options),now);
  const item={id:'graph',permalink:instagram+'GraphItem/',caption:'Gratis Kaffee',children:{data:[{media_type:'IMAGE'}],
    paging:{next:'https://graph.invalid/?access_token=secret'}}};
  work.record([item,{...item,caption:'1+1 Kaffee'},null],'gratiswien');
  const saved=loadDiscoveryState(source,options);
  assert.equal(saved.queue.length,3);
  assert.doesNotMatch(JSON.stringify(saved),/access_token|secret/);
  const next=combinedWork(openCollectorState(source,options),now);
  const entries=new Map();
  next.resume(entries,true);
  assert.equal(entries.size,1);
  assert.equal(next.finish([]).pending,3);
});

test('Daily pause replay uses no browser and does not reset browser health',t=>{
  const {root,key}=fixture(t);
  const repo=fileURLToPath(new URL('../',import.meta.url));
  fs.cpSync(path.join(repo,'scraper'),path.join(root,'scraper'),{recursive:true});
  for(const name of ['scripts','sentry','node_modules','package.json']) fs.symlinkSync(path.join(repo,name),path.join(root,name));
  fs.mkdirSync(path.join(root,'docs'));
  const status=path.join(root,'docs','instagram-discovery-report.json');
  const original=JSON.stringify({updatedAt:'2026-01-01T10:00:00Z',status:'access-blocked'});
  fs.writeFileSync(status,original);
  const work=dailyPostWork(openCollectorState('instagram-daily',{root,key}));
  const posted=new Date().toISOString();
  const source={username:'ciosgrill',sourceType:'seed-account',key:'acct:ciosgrill'};
  work.post(source,instagram+'SavedOriginal/',{ldDate:posted,ldAuthor:'Test Cafe',
    ldCaption:'Gratis Kaffee in Wien, 1+1 gratis Espresso. Aktion nur heute in 1070 Wien!'});
  const program=`
    import {Socket} from 'node:net';
    import {chromium} from 'playwright';
    Socket.prototype.connect=chromium.launch=globalThis.fetch=()=>{throw Error('offline');};
    await import(process.argv[1]);
  `;
  execFileSync(process.execPath,['--input-type=module','-e',program,path.join(root,'scraper','instagram-daily-sync.js'),'--replay-local'],
    {cwd:root,env:{PATH:process.env.PATH,SENTRY_DISABLED:'1',DISCOVERY_STATE_KEY:key,DISCOVERY_STATE_REQUIRED:'1',DISCOVERY_STATE_DURABLE:'0'}});
  assert.equal(fs.readFileSync(status,'utf8'),original);
  const report=JSON.parse(fs.readFileSync(path.join(root,'docs','deals-pending-instagram-discovery.json')));
  assert.equal(report.meta.pageVisits,0);
  assert.equal(report.meta.scrapedDealsRaw,0);
  assert.equal(report.deals[0].pubDate,posted);
  assert.equal(report.meta.processing.awaitingDelivery,1);
});

test('Wien Combined evaluates every concrete observation with a single bounded hashtag request and no additional model work',async()=>{
  const work=collectorState('wien-combined',null,{now});
  const rows=Array.from({length:44},(_,i)=>({id:'graph-'+i,caption:'Nur in 1070 Wien: zweiter Kaffee gratis, gültig 21.–25. August 2026.',
    permalink:instagram+'FreshCombined'+i+'/',timestamp:'2026-08-22T11:00:00.000Z',username:'testcafe'}));
  let requests=0;
  const result=await runWienDealsCombined({work,now,write:false,
    env:{INSTAGRAM_ACCESS_TOKEN:'fixture',INSTAGRAM_USER_ID:'17840000000000000',WIEN_COMBINED_GRAPH_HASHTAGS:'gratiswien',
      WIEN_COMBINED_MAX_GRAPH_REQUESTS:'2',WIEN_COMBINED_MAX_DEALS:'1'},
    fetchImpl:async input=>{
      requests++;
      return Response.json({data:new URL(input).pathname.includes('ig_hashtag_search')?[{id:'one'}]:rows});
    },
    enrichGraphMedia:async()=>assert.fail('unexpected media request')});
  assert.equal(requests,2);
  assert.equal(result.payload.totalDeals,44);
  assert.equal(result.report.processing.observed,44);
  assert.equal(work.outgoing().length,44);
  assert.doesNotMatch(JSON.stringify(result.payload),/discoveryWork|firstSeenAt|keyHash/);
});
