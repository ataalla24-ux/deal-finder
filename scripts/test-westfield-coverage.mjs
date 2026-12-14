import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { filterRecentlySeenDeals,filterAlreadyQueuedDeals,loadQueuedDealDuplicateKeys,loadLiveDealDuplicateKeys } from '../scraper/slack-notify.js';
import { collectCentreOffers, offerKey, offerLinks, parseWestfieldOffer } from '../scraper/centre-offers.js';
import { createCarrierFetcher } from '../scraper/carrier-benefits.js';
import { compareWestfieldLists, measureWestfield, westfieldPlan } from '../scraper/westfield-coverage.js';
import { summarizeWestfieldCoverage } from './server-operations-report.mjs';
import { latestCoverage } from './westfield-coverage-report.mjs';

const now=new Date('2026-12-14T12:00:00Z');
const at=now.toISOString(), ago=ms=>new Date(+now-ms).toISOString();
const dz='https://www.westfield.com/de/austria/donauzentrum';
const nord=dz+'/restaurants/offers/westfield-club-10percent-rabatt-auf-das-gesamte-sortiment/192033';
const scs=nord.replace('donauzentrum','scs'), alias=nord.replace('/de/','/en/').replace('10percent','10-percent');
const branch='/de/austria/donauzentrum/geschafte/nordsee/72333';
const listing='<main><a href="'+branch.replace('geschafte','restaurants')+'">NORDSEE</a></main>';
const offer='<main><div class="OfferDetail_info__a"><h1>WESTFIELD CLUB: -10% auf Fisch*</h1>'+
  '<p class="OfferDetail_date__b">18 Mär 2024 — 31 Dez 2027</p></div>'+
  '<div class="OfferDetail_terms_and_conditions__c"><p>*Ausgenommen Wertgutscheine.</p></div>'+
  '<div class="OfferDetail_shop__c"><h1>ÜBER NORDSEE</h1><a class="OfferDetail_shopCta__t" href="'+branch+'">Entdecken</a></div></main>';
const original=parseWestfieldOffer(offer,nord,now).deal;
const capture=(links,patch={})=>({observedAt:at,total:links.length,links,complete:true,...patch});
const input=(web,app)=>({version:1,centres:{donauzentrum:{web,app}}});
const compare=(web,app)=>compareWestfieldLists(input(web,app),now);
function measure(comparison,extra={}) {
  const report={checkedAt:at,links:[nord,scs],pages:[],directories:{}};
  return measureWestfield({report,comparison,...extra}).centres.donauzentrum;
}

test('partner lists are hints only, with distinct identities per centre and no app IDs in public output',()=>{
  const comparison=compare(capture([nord]),capture([alias],{ids:['192033','987654'],total:2}));
  const row=measure(comparison);
  assert.deepEqual(comparison.donauzentrum.links,[nord]);
  assert.equal(row.appListed,2);
  assert.equal(row.appOnly,1);
  assert.equal(row.covered,true);
  assert.equal(row.listed,1);
  assert.equal(row.verified,0);
  assert.equal(row.known,1);
  assert.equal(JSON.stringify(row).includes('987654'),false);
  assert.equal(comparison.scs.appOnly,null);
  assert.equal(offerKey(scs),'scs-192033');
});

test('incomplete, stale, future or wrong-centre inputs cannot prove absence or create URLs',()=>{
  for (const patch of [{observedAt:ago(86400000)},{observedAt:ago(-1000)},{observedAt:'bad'},{observedAt:{toString:0}},{total:0},
    {ids:['192033']},
    {links:[scs]},{links:[nord+'#x']},{links:[nord+'?token=private']},{links:[nord.replace('www.','login@www.')]},
    {links:['http://127.0.0.1/']},{links:[{}]},{links:Array(241).fill(nord)}]){
    const comparison=compare(capture([nord],patch),capture([]));
    const row=measure(comparison,{previous:{deals:[original]}});
    assert.equal(row.covered,false);
    assert.equal(row.missing,null);
    assert.equal(row.appOnly,null);
    assert.deepEqual(comparison.donauzentrum.links,[]);
  }
  for(const snapshot of [capture([],{complete:false}),capture([nord,alias]),capture([nord],{total:2}),capture([],{total:null})]){
    const row=measure(compare(snapshot,capture([alias])));
    assert.equal(row.covered,false);
    assert.equal(row.appOnly,null);
    assert.equal(row.missing,null);
  }
  for (const patch of [{ids:['secret-url']},{complete:false},{observedAt:ago(86400000)},{total:5}]){
    const row=measure(compare(capture([nord]),capture([alias],patch)));
    assert.equal(row.appListed,null);
    assert.equal(row.appOnly,null);
  }
  assert.equal(measure(compare(capture([nord]),capture([alias],{observedAt:ago(3600001)}))).appOnly,null);
});

test('app-only paths and IDs remain outside the entire public discovery output',async()=>{
  const comparison=compare(capture([]),capture([nord.replace('192033','987654').replace('10percent','private-offer')]));
  const indexed=comparison.donauzentrum.links;
  const {report}=await collectCentreOffers({client:{remaining:0,requests:48},now,indexed});
  const totals=measureWestfield({report,comparison});
  assert.equal(totals.centres.donauzentrum.appOnly,1);
  assert.doesNotMatch(JSON.stringify(report),/987654|private-offer/);
});

test('full export can flag a disappeared link, never infer expiry or conflate the other centre',()=>{
  const previous={deals:[original],centreReport:{publicInventory:{donauzentrum:['donauzentrum-192033','donauzentrum-234567','scs-192033']}}};
  const row=measure(compare(capture([]),null),{previous,live:[{url:nord+'?utm_source=a'}]});
  assert.equal(row.missing,2);
  assert.equal(row.expired,0);
  assert.equal(row.unreachable,0);
  assert.equal(row.appListed,null);
  assert.equal(measure(compare(capture([alias]),null),{previous}).missing,1);
});

test('live change observations stay out of candidate intake and share the existing cap',async()=>{
  for (const [html,status,field] of [[offer.replace('10%','20%'),'live-verified','changed'],
    [offer.replace('2027','2025'),'expired','expired'],[null,'unavailable','unreachable'],['<html></html>','unclear-store','held']]){
    const seen=[], observations=new Map(), before=JSON.stringify(original);
    const client=createCarrierFetcher({now,maxRequests:3,sleep:async()=>{},fetchImpl:async url=>{
      seen.push(url);
      if (url===nord && html===null) return new Response('gone',{status:404});
      return new Response(url.endsWith('robots.txt')?'':url===nord?html:listing,{headers:{'content-type':'text/html'}});
    }});
    const result=await collectCentreOffers({client,now,live:[original],observations,monitorLive:[nord],indexed:[nord]});
    assert.equal(result.report.pages.find(d=>d.url===nord).status,status);
    assert.equal(result.deals.length,0);
    assert.equal(seen.length,3);
    const comparison=compare(capture([nord]),null);
    const totals=measureWestfield({comparison,live:[original],observations,report:result.report});
    assert.equal(totals.centres.donauzentrum[field],1);
    assert.equal(totals.centres.scs[field],0);
    assert.equal(summarizeWestfieldCoverage(totals,now).status,'current');
    assert.equal(JSON.stringify(original),before);
  }
});

test('a fresh public partner link still requires an independent current offer, including moderation',async()=>{
  const next=nord.replace('192033','333333');
  for(const blocked of [true,false]){
    const client=createCarrierFetcher({now,maxRequests:3,sleep:async()=>{},fetchImpl:async url=>
      new Response(url===next?offer:listing,{headers:{'content-type':'text/html'}})});
    const result=await collectCentreOffers({client,now,indexed:[next],
      moderation:blocked?{hiddenDeals:[{url:next.replace('/de/','/en/')}]}:{}});
    assert.equal(result.deals.some(d=>d.url===next),!blocked);
    if (!blocked) assert.equal(result.deals[0].needsReview,true);
  }
});

test('DE/EN history keys prevent resending a prior Community source, keep SCS separate',()=>{
  const seen=new Set([alias.replace('www.','')]);
  const south={...original,id:'benefit-centre-scs-192033',url:scs,evidence:{...original.evidence,sourceUrl:scs}};
  const community={...original,originSource:'community'};
  assert.deepEqual(filterRecentlySeenDeals([original,south,community],seen).deals,[south,community]);
  assert.equal(filterRecentlySeenDeals([original],new Set([alias.replace('www.','www.bad.')])).removed,0);
  assert.equal(filterRecentlySeenDeals([original],new Set()).removed,0);
  const previous={id:'community:123',url:alias,title:'Unterschiedlicher Titel',slackTs:'1.2'};
  for (const keys of [loadQueuedDealDuplicateKeys([previous]),loadLiveDealDuplicateKeys([previous])]) {
    assert.deepEqual(filterAlreadyQueuedDeals([original,south,community],keys).deals,[south,community]);
  }
  assert.equal(filterAlreadyQueuedDeals([original],loadQueuedDealDuplicateKeys([{...previous,slackTs:''}])).removed,0);
});

test('reference index only measures available leads, with no request or promotion on missing inputs',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'westfield-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.mkdirSync(path.join(dir,'reviews'));
  const save=(file,data)=>fs.writeFileSync(path.join(dir,'reviews',file),data);
  save('westfield-reference-links.json',JSON.stringify([nord,alias,scs]));
  assert.deepEqual(westfieldPlan(dir,now).links,[]);
  assert.deepEqual(westfieldPlan(dir,now).knownLinks,[nord,scs]);
  save('westfield-feed.json','{');
  assert.deepEqual(westfieldPlan(dir,now).links,[]);
  save('westfield-feed.json',JSON.stringify(input(capture([nord]),capture([alias]))));
  assert.deepEqual(westfieldPlan(dir,now).links,[nord]);
  assert.deepEqual(westfieldPlan(dir,new Date(+now+86400000)).links,[]);
  const urls=JSON.parse(fs.readFileSync(new URL('../reviews/westfield-reference-links.json',import.meta.url)));
  assert.equal(urls.length,offerLinks(urls).length);
  assert.ok(urls.some(link=>link.includes('/entertainments/offers/')));
});

test('daily report preserves the real check time even if a carrier refresh has rewritten the file',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'westfield-replay-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'docs'));
  const file=path.join(root,'docs/deals-pending-member-benefits.json');
  const report={checkedAt:at,links:[nord],pages:[{url:nord,status:'verified'}]};
  const save=()=>fs.writeFileSync(file,JSON.stringify({lastUpdated:at,centreReport:report}));
  save();
  const first=latestCoverage(root,now);
  assert.equal(first.replay,true);
  assert.equal(first.centres.donauzentrum.covered,false);
  assert.equal(first.centres.donauzentrum.verified,1);
  assert.equal(first.centres.scs.appListed,null);
  measureWestfield({report,comparison:compare(capture([nord]),capture([nord]))});
  save();
  assert.equal(latestCoverage(root,now).centres.donauzentrum.appOnly,0);
  assert.equal(latestCoverage(root,new Date(+now+25*3600000)).centres.donauzentrum.appListed,null);
  assert.equal(latestCoverage(root,new Date(+now+31*3600000)).status,'stale');
  report.checkedAt=ago(5000);
  save();
  assert.equal(latestCoverage(root,now).status,'invalid-report');
});
