import test from 'node:test';
import assert from 'node:assert/strict';
import {runDiscovery} from './discover-vienna-merchants.mjs';
import {dailyIntake} from '../scraper/vienna-daily-intake.js';
import {discoveryRejection} from '../scraper/deal-discovery-policy.js';
import {fillSpare} from '../scraper/vienna-subpage-queue.js';

const home='https://test-venue.example/',root=home+'sitemap.xml',child=home+'page-sitemap.xml';
const promo=home+'aktionen/1-plus-1-pizza',linked=home+'news/123';
const venue={id:'node/3',name:'Test Cafe',kind:'cafe',address:'Praterstraße 12',postcode:'1020',
  website:home,sourceUrl:'https://www.openstreetmap.org/node/3',observedAt:'2026-12-15T10:00:00.000Z'};
const date=n=>new Date(Date.parse('2026-12-17T05:10:00Z')+n*3600000);
const input={'reviews/vienna-merchant-directory.json':{merchants:[venue]},
  'docs/deal-moderation.json':{blockedUrls:[]},'docs/instagram-merchant-registry.json':{accounts:[]}};
const empty=()=>({version:1,websites:{},offers:{}});
const robots='User-agent: *\nAllow: /\nSitemap: '+root;
const xml='<urlset><url><loc>'+promo+'</loc></url><url><loc>'+home+'happy-hour</loc></url></urlset>';
const html='<title>Test Cafe</title><article><h2>1+1 Pizza gratis</h2><p>In Wien bis 24.12.2026. Nur bei Abholung.</p></article>';
const index='<sitemapindex><sitemap><loc>'+child+'</loc></sitemap></sitemapindex>';
async function step(ledger,n,url,opts={}) {
  const calls=[],files={...input,...opts.files};
  const result=await runDiscovery({now:date(n),centreSources:[],curatedPages:[],
    read:(f,fb)=>structuredClone(files[f]??fb),save:()=>assert.fail(),wait:async()=>{},
    fetchImpl:()=>assert.fail(),fetchPage:async (u,hops,origin,permit,headers,pdf,map)=>{
      calls.push(u);
      assert.equal(origin,new URL(home).origin);
      assert.ok(permit(u));
      if(u===home+'robots.txt') return {url:u,status:200,headers:{},body:opts.robots??robots};
      if(map) {
        assert.equal(u,url);
        assert.equal(permit(url+'/'),false);
        assert.ok(!pdf);
        assert.deepEqual(headers,{});
        return {url:u,status:200,headers:{'content-type':'application/xml'},body:opts.xml||xml,...opts.response};
      }
      return {url:u,status:200,headers:{'content-type':'text/html'},body:opts.html||(u===home?'<h1>Test Cafe</h1>':html)};
    },daily:{ledger:structuredClone(ledger),checkpoint:async()=>calls.push('reserved')}});
  assert.deepEqual(calls,url?['reserved',home+'robots.txt',...(opts.denied?[]:[url])]:[]);
  assert.notEqual(result.report.yield?.status,'measurement-unavailable');
  return result;
}
const intake=(d,pending=[],patch={})=>dailyIntake({daily:d,now:date(6),pending,read:(f,fb)=>patch[f]??input[f]??fb});

test('sitemap index, one child, then offer on different hours with verified proof and source withdrawal',async()=>{
  const a=await step(empty(),0,home);
  const b=await step(a,1,root,{xml:index});
  assert.equal(b.report.xml.successful,1);
  assert.equal(b.report.selectedOffers,0);
  assert.equal(b.report.yield.day.urls,1);
  const c=await step(b,2,child);
  assert.deepEqual(c.sitemaps[child].proof.urls,[promo]);
  assert.deepEqual(intake(c),[]);
  const d=await step(c,3,promo);
  assert.equal(d.report.yield.day.urls,2);
  assert.equal(d.report.yield.day.byType.sitemap.urlsHit,1);
  assert.equal(d.yieldStudy.summary.bySource.sitemap.firstSeen,1);
  const items=intake(d);
  assert.equal(items.length,1);
  assert.equal(items[0].url,promo);
  assert.ok(items[0].reviewRequired && !items[0].approvedAt && !items[0].slackTs);
  await step(d,4,null);
  for(const path of ['/sitemap.xml','/page-sitemap.xml','/aktionen/']) {
    const changed=await step(d,24,home,{robots:'User-agent: *\nDisallow: '+path+'\nSitemap: '+root});
    assert.deepEqual(dailyIntake({daily:changed,now:date(25),pending:items,read:(f,fb)=>input[f]??fb}),[]);
  }
  for(const change of [s=>delete s.websites[home].mapSource,s=>delete s.sitemaps[root],
    s=>s.sitemaps[child].proof.urls.splice(0),s=>s.sitemaps[root].proof.children.splice(0),
    s=>s.sitemaps[child].status='deferred',s=>s.sitemaps[child].proof.at=date(8).toISOString()]) {
    const bad=structuredClone(d);
    change(bad);
    assert.deepEqual(intake(bad,items),[]);
  }
  const m={...venue,id:'node/5',sourceUrl:'https://www.openstreetmap.org/node/5'};
  for(const website of [home,home+'other']) {
    const files={'reviews/vienna-merchant-directory.json':{merchants:[venue,{...m,website}]}};
    assert.deepEqual(intake(d,items,files),[]);
  }
  await step(a,1,null,{files:{'reviews/vienna-merchant-directory.json':{merchants:[venue,m]}}});
});
test('no guessing, old routes, host refusals or other sitemap types',async()=>{
  const none=await step(empty(),0,home,{robots:'User-agent: *\nAllow: /'});
  await step(none,1,null);
  const a=await step(empty(),0,home);
  for(const opts of [{robots:'User-agent: *\nAllow: /',denied:true},
    {robots:'User-agent: *\nDisallow: /sitemap.xml\nSitemap: '+root,denied:true},
    {response:{url:child}},{response:{status:429,headers:{'retry-after':'10800'}}},
    {response:{headers:{'content-type':'text/html'}}}]) {
    const b=await step(a,1,root,opts);
    assert.equal(b.sitemaps[root].status,'deferred');
    assert.equal(b.report.xml.successful,0);
    await step(b,2,null);
  }
  const b=await step(a,1,root);
  const wrong=await step(b,2,promo,{html:html.replace('Test Cafe','Other restaurant')});
  assert.equal(wrong.offers[promo].status,'deferred');
  assert.deepEqual(intake(wrong),[]);
  const c=await step(b,2,promo,{robots:'User-agent: *\nDisallow: /sitemap.xml\nSitemap: '+root,denied:true});
  assert.equal(c.offers[promo].status,'deferred');
  assert.deepEqual(intake(c),[]);
});
test('queue rediscovers only from admitted evidence; competing same-host tasks rotate without a second request',async()=>{
  const a=await step(empty(),0,home,{html:'<a href="/news/123">1+1 Pizza</a><a href="/happy-hour">1+1 Pizza</a>'});
  const b=await step(a,1,linked);
  assert.equal(b.report.queue.waiting,1);
  assert.deepEqual(Object.values(b.subpageQueue).map(q=>q.kind),['xml']);
  const c=await step(b,2,root);
  assert.equal(c.report.queue.waiting,0);
  const stale=structuredClone(b);
  delete stale.websites[home].mapSource;
  const gone=await step(stale,2,null);
  assert.deepEqual(gone.subpageQueue,{});
});
test('fill spare capacity past 18 without starving ordinary work, exceeding cap or using blocked hosts',()=>{
  const task=i=>({url:'https://bistro-'+i+'.example/news/123',linkPath:{},merchant:{website:'https://bistro-'+i+'.example/'}});
  const candidates=Array.from({length:390},(_,i)=>task(i));
  for(const cap of [180,360]) {
    const tasks=candidates.slice(0,89);
    const used=new Set(candidates.slice(0,90).map(t=>new URL(t.url).hostname));
    const report={};
    const queue=fillSpare({tasks,candidates,cap,used,slot:1000,ledger:{},rank:()=>({priority:60,at:0}),state:{},report});
    assert.equal(tasks.length,cap);
    assert.equal(report.queue.additional,cap-89);
    assert.deepEqual(tasks.slice(0,89),candidates.slice(0,89));
    assert.ok(!tasks.some(t=>t.url===task(89).url));
    assert.equal(new Set(tasks.map(t=>new URL(t.url).hostname)).size,cap);
    assert.equal(Object.keys(queue).length,390);
    assert.doesNotMatch(JSON.stringify(queue),/bistro/);
  }
});
test('compound beer terms and Frizzante are held, alcohol-free products and ordinary food remain eligible',()=>{
  for (const title of ['Freibier zur Neueröffnung in Wien','Gratis Frizzante','1+1 gratis Weizenbier','Pizza mit Gratis Fassbier'])
    assert.equal(discoveryRejection({title}),'alcohol-offer');
  for(const title of ['Alkoholfreies Weizenbier gratis','Pizza gratis','Alkoholfreier Frizzante gratis','1+1 Espresso'])
    assert.notEqual(discoveryRejection({title}),'alcohol-offer');
});

test('a sitemap lunch section needs a current merchant and an explicit offer on the HTML page',async()=>{
  const lunch=home+'mittagsmenue';
  const a=await step(empty(),0,home);
  const b=await step(a,1,root,{xml:xml.replace(promo,lunch)});
  assert.deepEqual(b.sitemaps[root].proof.urls,[lunch]);
  for(const body of ['<title>Test Cafe</title><article><h2>Mittagsmenü</h2><p>Pizza um 10 €</p></article>',
    html.replace('Test Cafe','Other Cafe')]){
    const none=await step(b,2,lunch,{html:body});
    assert.deepEqual(intake(none),[]);
  }
  const offer=await step(b,2,lunch,{html:'<h1>Test Cafe</h1><article><h2>Mittagsmenü mit Pizza um 5 € statt 10 €</h2><p>In Wien bis 24.12.2026.</p></article>'});
  const [item]=intake(offer);
  assert.equal(item?.url,lunch);
  assert.ok(item.reviewRequired && !item.approvedAt && !item.slackTs);
});
