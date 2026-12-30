import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runDiscovery } from './discover-vienna-merchants.mjs';
import {
  districtRotation, locationKey, markDirectoryChanges, matchesMerchantPage, researchLocations,
} from '../scraper/vienna-location-research.js';

const now = new Date('2026-12-14T12:00:00.000Z');
const iso = now.toISOString();
const at = days => new Date(+now + days * 86400000).toISOString();
const website = 'https://kleewien.example/';
const alias = 'https://www.kleewien.example/';
const brand = { name:'Café Klee', website, proof:website+'filialen/', kinds:['cafe'] };
const place = { name:brand.name, id:'61efc5fb-2684-4356-841e-65992f752cca', website, match:'address' };
const menu = '<article><h2>20 % Rabatt auf Pizza</h2><p>In Wien, bis 19.12.2026. Nur bei Abholung.</p></article>';
const own = '<title>Café Klee – Wien</title><footer><a href="https://instagram.com/kleewien/">Instagram</a></footer>';
const merchant = (id=1,extra={}) => ({
  id:'node/'+id, sourceUrl:'https://www.openstreetmap.org/node/'+id, name:brand.name, kind:'cafe', observedAt:iso,
  address:'', postcode:'', website:'', instagram:'', ...extra,
});
const directory = (...merchants) => ({generatedAt:iso, merchants});
const indexFor = (row, update={}, observedAt=iso) => ({observedAt,locations:{
  [row.id]:{district:4,key:locationKey(row),place,...update},
}});
const D='reviews/vienna-merchant-directory.json', W='reviews/vienna-merchant-website-state.json';
const O='reviews/vienna-merchant-offer-state.json', P='docs/power-scraper-report.json';
const IG='docs/vienna-discovery-accounts.json', Q='docs/deals-pending-vienna-websites.json';
const html = (url,body,headers={}) => ({url,status:200,body,headers:{'content-type':'text/html',...headers}});

async function simulate({rows=[merchant()], research={brands:[brand]}, files={}, response, robots, refresh}={}) {
  const calls=[],writes=[];
  if (!files[D]) files[D]=directory(...rows);
  const report=await runDiscovery({
    now,research,centreSources:[],curatedPages:[],log:()=>{},wait:async()=>{},
    read:(file, fallback)=>files[file]??fallback,
    save:(file,data)=>{files[file]=data;writes.push(file);},
    fetchImpl:async url=>{
      assert.ok(refresh,'unexpected Overpass call');
      calls.push(url);
      return {ok:true,json:async()=>({elements:refresh})};
    },
    fetchPage:async(url,hops,origin,allowed,validators)=>{
      calls.push(url);
      if (url.endsWith('robots.txt')) return robots?.(url) || {url,status:404,headers:{}};
      return response?.(url,origin,allowed,validators) || html(url,own);
    },
  });
  assert.ok(writes.every(file=>[D,W,O,IG,Q,'reviews/vienna-merchant-discovery-report.json'].includes(file)));
  return {calls,report,files,deals:files[Q].deals,accounts:files[IG].accounts};
}

test('location match is tied to exact source, identity and district, without rewriting the OSM record',()=>{
  const row=merchant(), raw=directory(row), before=structuredClone(raw);
  const get=(index,brands=[])=>researchLocations(raw,{index,brands},now).directory.merchants[0];
  const overlay=get(indexFor(row));
  assert.equal(overlay.website,website);
  assert.equal(overlay.researchSource,'place-match');
  assert.equal(overlay.rotationDistrict,4);
  assert.equal(overlay.postcode,'');
  assert.equal(overlay.address,'');
  assert.deepEqual(raw,before);
  for(const index of [indexFor(row,{key:'changed'}),indexFor(row,{district:0}),indexFor(row,{},at(1)),
    indexFor(row,{},at(-121)),indexFor(row,{place:{...place,id:'wrong'}}),
    indexFor(row,{place:{...place,name:'Café Kleeblatt'}}),
    indexFor(row,{place:{...place,website:'https://www.westfield.com/'}})]) assert.equal(get(index).website,'');
  assert.equal(get(indexFor(row),[{...brand,website:'https://different.example/',proof:'https://different.example/about/'}]).website,'');
  assert.equal(get({},[{...brand,proof:'https://different.example/'}]).website,'');
  const clash=merchant(1,{postcode:'1050'});
  const held=researchLocations(directory(clash),{index:indexFor(clash)},now).directory.merchants[0];
  assert.equal(held.rotationDistrict,0);
  assert.equal(held.website,'');
});

test('balanced rotation includes 23 districts and unassigned addresses inside one unchanged budget',async()=>{
  const rows=Array.from({length:240},(_,i)=>merchant(i+1,{
    postcode:i%24 ? String(1000+i%24*10) : '', website:'https://cafe'+i+'.example/',
  }));
  const {report,calls}=await simulate({rows,research:{},response:url=>html(url,'<title>Café</title>')});
  const n=report.pageSlotBudget;
  assert.equal(n,200);
  assert.equal(report.totalPageSlotsUsed,n);
  assert.equal(calls.length,2*n);
  assert.equal(new Set(calls).size,calls.length);
  assert.equal(report.districtRotation.districtsSelected,23);
  const totals=Object.values(report.districtRotation.selectedByDistrict);
  assert.ok(report.districtRotation.selectedByDistrict.sharedOrUnknown>0);
  assert.equal(totals.reduce((a,b)=>a+b,0),n);
  assert.ok(Math.max(...totals)-Math.min(...totals)<=1);
  const cached=Object.fromEntries(rows.slice(0,72).map(row=>[row.website,{
    status:'ok',policyVersion:2,checkedAt:iso,offerUrls:[row.website+'angebote/'],
  }]));
  const mixed=await simulate({rows,research:{},files:{[W]:cached},response:url=>html(url,'<title>Café</title>')});
  assert.equal(mixed.report.offerPagesAttemptedThisRun,40);
  assert.equal(mixed.report.sitesAttemptedThisRun,160);
  assert.equal(mixed.report.totalPageSlotsUsed,n);
  assert.equal(mixed.report.districtRotation.districtsSelected,23);
  assert.equal(mixed.calls.length,2*n);
  assert.equal(new Set(mixed.calls).size,mixed.calls.length);
});

test('priority rotates between districts, grouping shared sites without inventing a branch',()=>{
  const input=directory(merchant(1,{website,postcode:'1040'}),merchant(2,{website,postcode:'1050'}),
    merchant(3,{website:alias,postcode:'1040'}),merchant(4,{website:'https://other.example/',postcode:'1050'}),
    merchant(5,{website:'https://new.example/',postcode:'1040',openingDate:'2026-12-15'}));
  const adjusted=researchLocations(input,{},now).directory;
  const tasks=[...new Set(input.merchants.map(row=>row.website))].map(url=>({url}));
  const rotation=districtRotation(adjusted,now);
  const ranked=rotation.rank(tasks), summary=rotation.report(ranked);
  assert.equal(summary.selectedByDistrict.sharedOrUnknown,1);
  assert.equal(summary.selectedByDistrict[4],2);
  assert.equal(summary.newOrOpeningSelected,1);
  assert.equal(ranked.at(-1).url,alias);
  const first=new Set(Array.from({length:24},(_,i)=>districtRotation(adjusted,new Date(at(i))).rank(tasks)[0].url));
  assert.equal(first.size,3);
});

test('a sparse district gets more homepage checks with the same 200 slots and no new provider',async()=>{
  const rows=Array.from({length:690},(_,i)=>merchant(i+1,{
    postcode:String(1010+i%23*10),website:'https://cafe'+i+'.example/',
  }));
  const deals=Array.from({length:22*8},(_,i)=>({id:'deal-'+i,postalCode:1010+i%22*10,title:'Pizza 1+1',validUntil:'2026-12-19'}));
  const files={'docs/deals.json':{deals},'docs/deal-map-locations.json':{locations:[]}};
  const {report,calls}=await simulate({rows,research:{},files,response:url=>html(url,'<title>Café</title>')});
  const {districtsSelected,selectedByDistrict}=report.districtRotation;
  assert.equal(districtsSelected,23);
  assert.equal(report.totalPageSlotsUsed,200);
  assert.equal(calls.length,400);
  assert.equal(new Set(calls).size,400);
  assert.ok(selectedByDistrict[23]>=2*selectedByDistrict[22]);
});

test('one existing refresh detects new and renamed venues and does not restart their priority on a later refresh',async()=>{
  const old=merchant(1,{name:'Old Café',observedAt:at(-9)});
  const files={[D]:{generatedAt:at(-9),merchants:[old]}};
  const refresh=[1,2].map(id=>({type:'node',id,tags:{name:'New Café '+id,amenity:'cafe'}}));
  const result=await simulate({files,research:{},refresh});
  assert.equal(result.calls.length,1);
  assert.equal(new URL(result.calls[0]).hostname,'overpass-api.de');
  assert.deepEqual(result.deals,[]);
  assert.deepEqual(files[D].merchants.map(row=>row.directoryChange),['name-changed','new-entry']);
  const next=markDirectoryChanges(files[D],{generatedAt:at(15),merchants:files[D].merchants.map(row=>({
    id:row.id,sourceUrl:row.sourceUrl,name:row.name,observedAt:at(15),
  }))});
  assert.equal(next.merchants[0].firstObservedAt,iso);
  assert.deepEqual([...researchLocations(next,{},new Date(at(15))).info.values()].map(item=>item.priority),['','']);
});

test('supplemental HTML must match the merchant and reject redirects, hidden headings and substring brands',async()=>{
  assert.equal(matchesMerchantPage('<title>Café Kleeblatt</title>',brand),false);
  assert.equal(matchesMerchantPage('<title>Café Klee – Wien</title>',brand),true);
  for (const fragment of ['<h1 style="display:none">Café Klee</h1>', '<div class="hidden"><h1>Café Klee</h1></div>',
    '<h1 content="Café Klee">Unrelated</h1>', '<header><div class="partners"><img alt="Café Klee"></div></header>'])
    assert.equal(matchesMerchantPage(fragment,brand),false,fragment);
  for(const body of ['<title>Café Kleeblatt</title>','<div hidden><h1>Café Klee</h1></div>',own]) {
    let guard;
    const result=await simulate({response:(url,origin,allowed)=>{
      guard=[origin,allowed(url),allowed(url+'login/'),allowed(alias)];
      return html(body===own?alias:url,body+menu);
    }});
    assert.deepEqual(guard,[new URL(website).origin,true,false,false]);
    assert.deepEqual(result.deals,[]);
    assert.deepEqual(result.accounts,[]);
    assert.equal(result.report.failedPages,1);
  }
});

test('a successful supplemental source yields unverified leads and only evidenced pending offers',async()=>{
  const {files,accounts,deals}=await simulate({response:url=>html(url,own+menu)});
  assert.equal(files[W][website].researchLabel,brand.name);
  assert.equal(accounts[0].username,'kleewien');
  assert.equal(accounts[0].verifiedVienna,false);
  assert.equal(deals.length,1);
  assert.equal(deals[0].approvedAt,undefined);
  assert.ok(!deals[0].address);
  assert.equal(files[D].merchants[0].website,'');
  const blocked=await simulate({research:{brands:[brand],registry:{accounts:[{username:'kleewien',blockedByModeration:true}]}}});
  assert.deepEqual(blocked.accounts,[]);
});

test('host refusals, power reservations, alias cooldowns and robots prevent additional reads',async()=>{
  const held={status:'deferred',recoveryVersion:1,checkedAt:iso,retryAt:at(2)};
  for(const files of [
    {[O]:{[alias+'aktionen']:{...held,httpStatus:403}}},
    {[W]:{[alias+'other']:{...held,httpStatus:429}}},
    {[O]:{[alias]:{...held,httpStatus:503}}},
    {[P]:{sources:[{url:alias}]}},
    {[P]:{sources:[{url:alias+'news',cooldown:{reason:'rate-limited',nextRetryAt:at(2)}}]}},
  ]) assert.deepEqual((await simulate({files})).calls,[]);
  const deny=await simulate({robots:url=>({url,status:200,headers:{},body:'User-agent: *\nDisallow: /'})});
  assert.deepEqual(deny.calls,[website+'robots.txt']);
  const paused=await simulate({response:url=>({url,status:429,headers:{'retry-after':String(40*86400)}})});
  assert.equal(paused.files[W][website].retryAt,at(40));
  assert.deepEqual((await simulate({files:paused.files})).calls,[]);
});

test('304 renews access but never refreshes expired profile evidence or reuses another merchant validator',async()=>{
  for(const [sameLabel,sameReference] of [[true,true],[false,true],[true,false]]){
    const old=at(-46), prior={checkedAt:old,lastSuccessfulAt:old,policyVersion:2,status:'ok',
      validatorUrl:website,offerHash:'empty',etag:'"old"',researchLabel:sameLabel?brand.name:'Other Cafe',
      researchWebsite:website,researchReference:sameReference?brand.proof:website+'old-location/',
      coverageLinkEvidence:{pageUrl:website,observedAt:old,basis:'same-merchant-host-response',
        socialLinks:{instagram:['https://www.instagram.com/kleewien/']}}};
    let sent;
    const result=await simulate({files:{[W]:{[website]:prior}},response:(url,origin,allowed,validators)=>{
      sent=validators;
      return {url,status:304,headers:{}};
    }});
    assert.deepEqual(sent,sameLabel&&sameReference?{'if-none-match':'"old"'}:{});
    assert.equal(result.report.successfulPages,Number(sameLabel&&sameReference));
    assert.deepEqual(result.accounts,[]);
    assert.deepEqual(result.deals,[]);
    if(sameLabel&&sameReference)assert.equal(result.files[W][website].coverageLinkEvidence.observedAt,old);
  }
});

test('same www alias may not consume homepage and offer slots in the same run',async()=>{
  const offer=website+'angebote/';
  const files={[W]:{[website]:{status:'ok',policyVersion:2,checkedAt:iso,researchLabel:brand.name,offerUrls:[offer],
    researchWebsite:website,researchReference:brand.proof}}};
  const result=await simulate({rows:[merchant(1),merchant(2,{website:alias})],files});
  assert.deepEqual(result.calls,[website+'robots.txt',offer]);
  assert.equal(result.report.offerPagesAttemptedThisRun,1);
  assert.equal(result.report.sitesAttemptedThisRun,0);
});

test('withdrawing, moderating or reassigning a supplement invalidates cached homepage and offer evidence',async()=>{
  const homepage=await simulate({response:url=>html(url,own+menu+'<a href="/angebote/">Angebote</a>')});
  assert.equal(homepage.deals.length,1);
  const second=await simulate({files:homepage.files,response:url=>html(url,own+menu)});
  assert.equal(second.report.offerPagesAttemptedThisRun,1);
  assert.equal(second.report.offerPageCandidatesThisRun,1);
  assert.ok(second.deals.some(d=>d.url===website));
  assert.ok(second.deals.some(d=>d.url===website+'angebote/'));
  const before=structuredClone(second.files);
  for(const research of [{brands:[]},{brands:[brand],moderation:{blockedUrls:[website]}},
    {brands:[{...brand,proof:website+'other-location/'}]}]){
    const changed=await simulate({research,files:structuredClone(before)});
    assert.deepEqual(changed.calls,[]);
    assert.deepEqual(changed.deals,[]);
    assert.deepEqual(changed.accounts,[]);
  }
});
