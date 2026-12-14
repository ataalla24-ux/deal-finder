import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {webRotation} from '../scraper/vienna-search-web.js';
import {paths,readVenueData,reserveVenues} from '../scraper/vienna-search-plan.js';

const now=new Date('2026-12-16T11:30:00Z'),owner='mock-claim-123';
function fixture(){
  const files={
    'reviews/vienna-merchant-directory.json':{merchants:Array.from({length:50},(_,i)=>({
      id:'node/'+(i+1),sourceUrl:'https://www.openstreetmap.org/node/'+(i+1),
      name:'Café Mandel'+i,kind:'cafe',postcode:'1080',address:'Lerchengasse '+(i+1)+' 1080 Wien',
      observedAt:now.toISOString(),website:'',instagram:'',
    }))},
    'docs/deal-moderation.json':{blockedUrls:[],hiddenDeals:[]},'docs/instagram-merchant-registry.json':{accounts:[]},
    [paths.plan]:{version:1,day:'1970-01-01',history:{}},[paths.web]:{version:1,entries:{}},[paths.checks]:{version:1,entries:{}}
  };
  const writes=[];
  const read=(f,def)=>files[f]??def??{};
  const save=(f,v)=>{writes.push(f);files[f]=v;};
  files[paths.plan]=reserveVenues(readVenueData(read),now,'web',owner);
  const slots=webRotation({now,owner,read,save});
  return {files,read,save,writes,slots};
}
test('exactly four existing slots, isolated leads and no extra retrieval after failure',async()=>{
  const {slots,files,writes}=fixture();
  assert.deepEqual([...slots.keys()],[6,7,8,9]);
  const queries=[];
  for(const [index,fn] of [...slots]){
    const client={async search(q,params){
      queries.push(q);
      assert.deepEqual(params,{sources:['web'],limit:12,location:'Vienna, Austria',timeout:30000,ignoreInvalidURLs:true});
      const names=[...q.matchAll(/"Café (Mandel\d+)"/g)].map(m=>m[1]);
      assert.equal(names.length,3);
      if(index===7)throw Object.assign(Error('no access'),{status:403});
      const venue=names[0].toLowerCase();
      return {web:[{title:venue+' Wien',url:'https://'+venue+'.at/',description:'Gutschein 50% SECRET'},
        {title:venue+' Wien',url:'https://firmen.wko.at/something'}, {title:venue+' Wien',url:'https://www.instagram.com/'+venue+'/'},
        {title:'Other Company',url:'https://example.org/'}]};
    }};
    if(index===7)await assert.rejects(fn(client,now),/unavailable/);
    else assert.deepEqual(await fn(client,now),{locations:3,leads:1});
    await assert.rejects(fn(client,now),/unavailable/);
  }
  assert.equal(queries.length,4);
  assert.match(queries.join(' '),/firmen\.wko\.at/);
  assert.match(queries.join(' '),/herold\.at/);
  assert.match(queries.join(' '),/Instagram/);
  const rows=Object.values(files[paths.web].entries);
  assert.equal(rows.length,12);
  assert.equal(rows.filter(r=>r.status==='failed').length,3);
  assert.equal(rows.filter(r=>r.profiles.length).length,3);
  assert.equal(rows.filter(r=>r.directories.includes('wko.at')).length,3);
  assert.deepEqual(new Set(writes),new Set([paths.web]));
  assert.doesNotMatch(JSON.stringify(rows),/Gutschein|SECRET|example\.org|approvedAt|deals/);
});
test('no fallback calls past midnight, wrong token, expired or missing reservation',async()=>{
  const {read,save,slots,writes}=fixture();
  const tomorrow=new Date(+now+86400000);
  assert.equal(webRotation({now:tomorrow,owner,read,save}).size,0);
  assert.equal(webRotation({now,owner:'different',read,save}).size,0);
  assert.equal(webRotation({now,read,save}).size,0);
  await assert.rejects(slots.get(6)({search:()=>assert.fail()},tomorrow),/unavailable/);
  assert.deepEqual(writes,[]);
});
test('each workflow uses the same durable plan, preserves caps and separates non-replacing writes',()=>{
  const workflow=name=>fs.readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
  const g=workflow('firecrawl-gastro-key1'),m=workflow('vienna-merchant-discovery');
  for(const [w,role,consumer] of [[g,'web','node scraper/firecrawl-gastro2.js'], [m,'checks','node scripts/discover-vienna-merchants.mjs']]){
    const i=w.indexOf('node scripts/reserve-vienna-search.mjs '+role);
    assert.ok(i>0 && i<w.indexOf(consumer));
    assert.match(w,/steps\.vienna\.outputs\.owner/);
    assert.match(w,/needs\.source-admission\.outputs\.allowed == 'true'/);
  }
  assert.match(workflow('member-benefits'),/node scripts\/reserve-vienna-search.mjs local/);
  assert.match(m,/VIENNA_WEBSITE_BUDGET: '200'/);
  assert.match(g,/FIRECRAWL1_MAX_CREDITS_PER_TARGET: 500/);
  assert.match(g,/FIRECRAWL1_BROAD_AGENT_PASSES: 4/);
  assert.match(g,/FIRECRAWL_POST_VERIFY_MAX: 60/);
  assert.doesNotMatch(g,/--replace-conflicts.*vienna-search/);
  const task=fs.readFileSync(new URL('../scripts/reserve-vienna-search.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(task,/--replace-conflicts|--skip-conflicts/);
  assert.ok(task.indexOf('published_commit')<task.indexOf(",'owner="));
});
