import test from 'node:test';
import assert from 'node:assert/strict';
import {runDiscovery} from './discover-vienna-merchants.mjs';
import {dailyIntake} from '../scraper/vienna-daily-intake.js';
import {merchantPageObservation} from '../scraper/merchant-offer-discovery.js';
import {validLinkPath} from '../scraper/vienna-yield-links.js';

const home='https://elfenhaus.example/',list=home+'aktionen',detail=home+'news/42';
const merchant={id:'node/3',name:'Elfenhaus',kind:'restaurant',address:'Praterstraße 12',postcode:'1020',
  website:home,sourceUrl:'https://www.openstreetmap.org/node/3',observedAt:'2026-12-15T10:00:00.000Z'};
const files={'reviews/vienna-merchant-directory.json':{merchants:[merchant]},
  'docs/deal-moderation.json':{blockedUrls:[]},'docs/instagram-merchant-registry.json':{accounts:[]}};
const time=n=>new Date(Date.parse('2026-12-17T06:00:00Z')+n*3600000);
const blank=()=>({version:1,websites:{},offers:{}});
const html={
  [home]:'<a href="/aktionen">Angebote</a>',
  [list]:'<a href="/news/42">20 % Rabatt auf Pizza</a><a href="/aktionen">zurück</a>',
  [detail]:'<article><h2>20 % Rabatt auf Pizza</h2><p>In Wien bis 24.12.2026. Nur bei Abholung.</p></article><a href="/news/43">1+1 Pizza</a>'};
async function scan(ledger,n,expected,patch={},opts={}) {
  const calls=[];
  const data={...files,...opts.files};
  const result=await runDiscovery({now:time(n),centreSources:[],curatedPages:[],
    read:(f,fb)=>structuredClone(data[f]??fb),save:()=>assert.fail(),wait:async()=>{},
    fetchImpl:()=>assert.fail(),fetchPage:async (url,hops,origin,permit)=>{
      calls.push(url);assert.equal(origin,new URL(home).origin);
      if(url===home+'robots.txt') return {url,headers:{},status:200,body:opts.robots||'User-agent: *\nAllow: /'};
      assert.ok(permit(url));assert.equal(permit(home+'unknown'),false);
      return {url,headers:{'content-type':'text/html'},status:200,body:patch[url]||html[url],...opts.response};
    },daily:{ledger:structuredClone(ledger),checkpoint:async()=>{calls.push('reserved');}}});
  assert.deepEqual(calls,expected?['reserved',home+'robots.txt',...(opts.robots?[]:[expected])]:[]);
  assert.notEqual(result.report.yield?.status,'measurement-unavailable');
  return result;
}
const intake=(daily,pending=[],patch={})=>dailyIntake({daily,now:time(4),pending,
  read:(f,fb)=>patch[f]??files[f]??fb});
async function crawl() {
  const first=await scan(blank(),0,home);
  const second=await scan(first,1,list);
  return scan(second,2,detail);
}
test('exact home → list → neutral detail in three separately reserved hours, Slack review only', async()=>{
  const result=await crawl();
  assert.equal(result.offers[detail].deals.length,1);
  assert.equal(result.offers[detail].linkReceipt.targets[0].url,home+'news/43');
  assert.equal(result.report.linkDiscovery.details,1);
  const [item]=intake(result);
  assert.equal(item?.url,detail);
  assert.ok(item.reviewRequired && !item.approvedAt && !item.slackTs);
  assert.equal(intake(result,[item]).length,1);
  const report=result.report.yield.day;
  assert.equal(report.domains,1);
  assert.equal(report.children,2);
  assert.equal(report.detailsHit,1);
  assert.equal(report.firstSeen,1);
  const third=home+'news/43';
  const after=await scan(result,3,third,{[third]:'<article><h2>1+1 Pizza gratis</h2><p>In Wien bis 24.12.2026.</p></article><a href="/news/44">1+1 Pizza</a>'});
  assert.equal(after.offers[third].linkReceipt,undefined);
  assert.equal(after.report.linkDiscovery.third,1);
  assert.equal(after.report.yield.day.byType.third.urlsHit,1);
  const items=intake(after);
  assert.equal(items.find(d=>d.url===third)?.evidence.linkPath.through,detail);
  await scan(after,4,null);
  for(const url of [list,detail]) {
    const gone=structuredClone(after);
    delete gone.offers[url].linkReceipt;
    assert.ok(!intake(gone,items).some(d=>d.url===third));
  }
  const other={...merchant,id:'node/44',sourceUrl:'https://www.openstreetmap.org/node/44',website:detail,name:'Other'};
  assert.ok(!intake(after,items,{'reviews/vienna-merchant-directory.json':{merchants:[merchant,other]}}).some(d=>d.url===third));
});
test('neutral first-level page needs a real hint, and a deal on the target itself', async()=>{
  const first=await scan(blank(),0,home,{[home]:html[list].replace(/<a href="\/aktionen".*/,'')});
  const noDeal=await scan(first,1,detail,{[detail]:'<article><h2>Pizza</h2><p>10,90 € in Wien</p></article>'});
  assert.equal(intake(noDeal).length,0);
  const yes=await scan(first,1,detail);
  assert.equal(intake(yes).length,1);
  assert.equal(yes.report.yield.day.attributed,1);
  const other=await scan(blank(),0,home,{[home]:'<a href="/news/42">Menü</a>'});
  await scan(other,1,null);
});
test('changed proof, ambiguous labels, blocked source or newer intervening refusal also drop old pending copy',async()=>{
  const result=await crawl(),items=intake(result);
  assert.equal(items.length,1);
  for(const change of [
    d=>{delete d.websites[home].linkReceipt;},
    d=>{d.offers[detail].deals[0].description='50 % Rabatt auf Pizza';},
    d=>{d.offers[detail].deals[0].evidence.textSample='50 % Rabatt auf Pizza';},
    d=>{d.offers[detail].deals[0].title='50 % Rabatt auf Pizza';},
    d=>{d.offers[list].linkReceipt.targets=[];},
    d=>{d.offers[list].status='deferred';},
    d=>{d.offers[list].linkReceipt.from='https://foreign.example/';},
    d=>{d.offers[list].linkReceipt.at=time(6).toISOString();},
    d=>{d.offers[detail].linkPath.via=home+'specials';},
    d=>{d.offers[list].linkReceipt.targets[0].kind='other';},
    d=>{d.websites[home].offerUrls=[];Object.assign(d.websites[home],merchantPageObservation(d.websites[home]));},
  ]) {
    const d=structuredClone(result);
    change(d);
    assert.deepEqual(intake(d,items),[]);
  }
  for(const website of [list,detail]) {
    const other={...merchant,id:'node/44',sourceUrl:'https://www.openstreetmap.org/node/44',website,name:'Other'};
    assert.deepEqual(intake(result,items,{'reviews/vienna-merchant-directory.json':{merchants:[merchant,other]}}),[]);
  }
  for(const patch of [{'reviews/vienna-merchant-directory.json':{merchants:[merchant,{...merchant,id:'node/44',sourceUrl:'https://www.openstreetmap.org/node/44',name:'Other'}]}},
    {'reviews/vienna-merchant-offer-state.json':{[list]:{status:'deferred',checkedAt:time(3).toISOString()}}},
    {'docs/power-scraper-report.json':{sources:[{url:list}]}}]) assert.deepEqual(intake(result,items,patch),[],Object.keys(patch)[0]);
});
test('a different merchant on a reused domain cannot inherit the prior link chain',async()=>{
  const first=await scan(blank(),0,home);
  const second=await scan(first,1,list);
  for(const delta of [{name:'Other'},{id:'node/4',sourceUrl:'https://www.openstreetmap.org/node/4'},{address:'New address'}]) {
    const directory={merchants:[{...merchant,...delta}]};
    await scan(second,2,null,{}, {files:{'reviews/vienna-merchant-directory.json':directory}});
  }
});
test('robots, refusal and changed routes block second-level detail and cannot create approval',async()=>{
  const first=await scan(blank(),0,home);
  const second=await scan(first,1,list);
  const parentDenied=await scan(second,2,detail,{},{robots:'User-agent: *\nDisallow: /aktionen'});
  assert.equal(parentDenied.offers[detail].status,'deferred');
  assert.deepEqual(intake(parentDenied),[]);
  const deny=await scan(second,2,detail,{},{robots:'User-agent: *\nDisallow: /news/'});
  assert.equal(deny.offers[detail].status,'deferred');
  await scan(deny,3,null);
  for(const response of [{status:429,headers:{'retry-after':'3600'}},{url:detail+'/'},{url:'https://foreign.example/news/42'}]) {
    const blocked=await scan(second,2,detail,{},{response});
    assert.equal(blocked.offers[detail].status,'deferred');
    assert.deepEqual(intake(blocked),[]);
  }
  for(const url of [home,list,'https://foreign.example/news/42',home+'news/42?token=abc',home+'news/checkout'])
    assert.equal(validLinkPath({version:1,website:home,via:list,url},url,home),false);
});

test('existing slots prioritize concrete benefits and rotate generic pages afterwards', async()=>{
  const first=await scan(blank(),0,home,{[home]:'<a href="/newsletter">Newsletter</a><a href="/aktionen">1+1 Pizza</a>'});
  const second=await scan(first,1,list,{[list]:'<h1>Aktionen</h1>'});
  await scan(second,2,home+'newsletter',{[home+'newsletter']:'<h1>Newsletter</h1>'});
});
test('clearly labelled promotion index at /aktuelles can point to detail, header nofollow suppresses discovery',async()=>{
  const index=home+'aktuelles';
  const root='<a href="/aktuelles">Aktuelle Aktionen</a>';
  const denied=await scan(blank(),0,home,{[home]:root},{response:{headers:{'content-type':'text/html','x-robots-tag':'noindex, nofollow'}}});
  assert.deepEqual(denied.websites[home].offerUrls,[]);
  await scan(denied,1,null);
  const first=await scan(blank(),0,home,{[home]:root});
  const second=await scan(first,1,index,{[index]:'<a href="/news/42">2 für 1 Pizza</a>'});
  const final=await scan(second,2,detail);
  const item=intake(final)[0];
  assert.equal(item?.evidence?.linkPath.via,index);
  assert.match(item.title,/20 %/);
});

test('verified menu links use spare slots only, then require current menu and page evidence to reach review',async()=>{
  const menu=home+'speisekarte';
  const a=await scan(blank(),0,home,{[home]:'<h1>Elfenhaus</h1><a href="/speisekarte">Karte</a>'});
  const body='<title>Elfenhaus</title><a href="/news/42">20 % Rabatt auf Pizza</a>';
  const b=await scan(a,1,menu,{[menu]:body});
  assert.equal(b.report.queue.additional,1);
  assert.equal(b.websites[menu].linkReceipt.website,home);
  assert.deepEqual(intake(b),[]);
  const c=await scan(b,2,detail);
  assert.equal(c.report.queue.additional,1);
  const items=intake(c);
  assert.equal(items.length,1);
  assert.equal(items[0].url,detail);
  assert.equal(items[0].evidence.linkPath.via,menu);
  assert.ok(items[0].reviewRequired && !items[0].approvedAt && !items[0].slackTs);
  await scan(c,3,null);
  for(const change of [
    d=>delete d.websites[menu].linkReceipt, d=>d.websites[menu].linkReceipt.owner='stale',
    d=>d.websites[menu].coverageLinkEvidence.offerUrls=[],d=>d.websites[home].coverageLinkEvidence.menuUrls=[],
    d=>d.websites[menu].recoveryProof.identity=false,d=>d.websites[menu].recoveryProof.key='wrong',
    d=>d.websites[menu].retryAt=time(12).toISOString(),
  ]) {
    const changed=structuredClone(c);change(changed);
    assert.deepEqual(intake(changed,items),[],String(change));
  }
  for(const text of [body.replace('Elfenhaus','Anderes Lokal'),body.replace('<a ','<a rel="nofollow" '),
    body.replace('/news/42','https://other.example/aktionen'),body.replace('Pizza','Bier')]){
    const none=await scan(a,1,menu,{[menu]:text});
    await scan(none,2,null);
  }
  const denied=await scan(b,2,detail,{}, {robots:'User-agent: *\nDisallow: /speisekarte'});
  assert.deepEqual(intake(denied,items),[]);
  const normal=await scan(b,2,detail,{[detail]:'<article><h2>Pizza</h2><p>In Wien 10 €</p></article>'});
  assert.deepEqual(intake(normal),[]);
});

test('a sole independently matched place may nominate its observed menu, both pages must match the merchant',async()=>{
  const {locationKey}=await import('../scraper/vienna-location-research.js');
  const menu=home+'speisekarte';
  const place={name:merchant.name,id:'61efc5fb-2684-4356-841e-65992f752cca',website:home,match:'address'};
  const row={...merchant,website:''};
  const directory='reviews/vienna-merchant-directory.json';
  const index='reviews/vienna-place-index.json';
  const data={[directory]:{merchants:[row]},[index]:{observedAt:time(0).toISOString(),
    locations:{[row.id]:{district:2,key:locationKey(row),place}}}};
  const opts={files:data}, heading='<title>Elfenhaus Wien</title>';
  const a=await scan(blank(),0,home,{[home]:heading+'<a href="/speisekarte">Karte</a>'},opts);
  assert.equal(a.websites[home].researchReference,place.id);
  assert.deepEqual(a.websites[home].offerUrls,[]);
  const b=await scan(a,1,menu,{[menu]:heading+html[detail].split('<a href=')[0]},opts);
  assert.equal(b.report.queue.additional,1);
  const items=intake(b,[],data);
  assert.equal(items.length,1);
  assert.equal(items[0].url,menu);
  assert.ok(items[0].reviewRequired && !items[0].approvedAt && !items[0].slackTs);
  await scan(b,2,null,{},opts);
  const refused=await scan(a,1,menu,{[menu]:html[detail]},opts);
  assert.equal(refused.offers[menu].failureDetail,'merchant-identity');
  assert.deepEqual(intake(refused,items,data),[]);
  for (const change of [
    d=>d.websites[home].coverageLinkEvidence.menuUrls=[],
    d=>d.websites[home].coverageLinkEvidence.observedAt=time(-216).toISOString(),
    d=>d.websites[home].researchReference='different-place',
    d=>d.websites[home].coverageLinkEvidence.menuUrls=[home+'shop/menu'],
    d=>d.websites[home].coverageLinkEvidence.menuUrls=[home+'checkout'],
  ]){
    const changed=structuredClone(b);change(changed);
    assert.deepEqual(intake(changed,items,data),[],String(change));
    const earlier=structuredClone(a);change(earlier);
    await scan(earlier,1,null,{},opts);
  }
  const shared={...data,[directory]:{merchants:[row,{...merchant,id:'node/44',sourceUrl:'https://www.openstreetmap.org/node/44'}]}};
  assert.deepEqual(intake(b,items,shared),[]);
  await scan(a,1,null,{},{files:shared});
  const withdrawn={...data,[index]:{}};
  assert.deepEqual(intake(b,items,withdrawn),[]);
});
