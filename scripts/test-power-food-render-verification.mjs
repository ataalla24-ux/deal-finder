import {test} from 'node:test';
import assert from 'node:assert/strict';
import { POWER_FOOD_SOURCES } from '../scraper/power-food-sources.js';
import { extractFoodOffers } from '../scraper/power-food-extraction.js';
import { verifyOfficialFoodDeal } from '../scraper/power-food-verification.js';
import { permittedPowerResource, renderedPowerTarget } from '../scraper/power-food-render.js';
import { normalizeDealWithGraphEvidence, validateAndDedupeDealsForSlack } from '../scraper/slack-notify.js';

const source=POWER_FOOD_SOURCES.find(s=>s.name==='Burger King');
const url='https://www.burgerking.at/de/king-deal-king-des-monats';
const now=new Date('2026-12-29T22:43:00Z');
const terms='Die Verfügbarkeit kann je nach Restaurant und Aktionszeitraum variieren.';
const small='King Deal Small – 5€ Klein im Preis. Für nur 5€ bekommst du einen Chicken Burger mit Small Pommes und einem 0,25L Softdrink.';
const sample=small+' King Deal Regular – 6€ mit Pommes.';
function page(text=sample) {
  const html='<main><article><h1>Angebot!</h1><h2>King Deal</h2><p>'+text+'</p></article><aside>'+terms+'</aside></main>';
  return {html,status:200,finalUrl:url,browserFallback:true,truncated:false,visibleText:'Angebot! King Deal '+text+' '+terms};
}
const parse=(text,at=now)=>extractFoodOffers(page(text).html,source,{now:at,pageUrl:url}).deals[0];
const deal=parse(sample);
const verify=(row,response=page())=>verifyOfficialFoodDeal(row,{now,fetchPage:async()=>response});

test('one rendered read confirms only the current priced card and preserves review, time and location gates',async()=>{
  const cache=new Map();
  let calls=0;
  const fetchPage=async()=>{calls++;return page();};
  const rows=[deal,{...deal,id:'power-food-000000000001'}, {...deal,title:'Burger King: Angebot – Details ansehen'}];
  const results=await Promise.all(rows.map(row=>verifyOfficialFoodDeal(row,{now,cache,fetchPage})));
  assert.equal(calls,1);
  assert.deepEqual(results.map(r=>r.ok),[true,false,false]);
  assert.equal(results[0].current,false);
  assert.equal(results[0].currentOfferVerification,undefined);
  assert.equal(results[0].viennaBranchEvidence,'');
  assert.equal(results[0].deal.reviewRequired,true);
  assert.deepEqual(results[0].deal.missingFields,['Ort','Ablauf']);
  const later=await verifyOfficialFoodDeal(deal,{cache,fetchPage,now:new Date(+now+1000)});
  assert.equal(later.ok,false);
  assert.equal(calls,1);
  const forged=new Map([[source.name+'|'+url,page()]]);
  assert.equal((await verifyOfficialFoodDeal(deal,{now,cache:forged,fetchPage})).ok,false);
});

test('changed, expired, ambiguous, hidden or incomplete content cannot confirm the original offer',async()=>{
  for (const response of [page(sample.replaceAll('5€','7€')),page(sample.replace('Chicken','Beef')),
    {...page(),status:403},{...page(),status:429},{...page(),truncated:true},{...page(),browserFallback:false},
    {...page(),finalUrl:source.url},{...page(),visibleText:terms},{...page(),visibleText:deal.description},
    {...page(),html:'<noscript>Enable JavaScript</noscript>'}]) assert.equal((await verify(deal,response)).ok,false);
  const conflicting=sample.replace('Small – 5€','Small – 7€');
  assert.equal((await verify(parse(conflicting),page(conflicting))).ok,false);
  const expired=sample+' Gültig bis 27.12.2026.';
  const old=parse(expired,new Date('2026-12-26T12:00:00Z'));
  assert.equal(old.validUntil,'2026-12-27');
  assert.equal((await verify(old,page(expired))).ok,false);
  assert.equal((await verify({...deal,validUntil:'2026-12-31'})).ok,false);
  const cache=new Map();
  let calls=0;
  const fail=async()=>{calls++; throw Error('render deadline');};
  for(let i=0;i<2;i++)assert.equal((await verifyOfficialFoodDeal(deal,{now,cache,fetchPage:fail})).ok,false);
  assert.equal(calls,1);
});

test('only one review candidate for duplicate evidence and no implied Vienna participation',async()=>{
  for(const local of [false,true]) {
    const text=sample+(local?' In Wien erhältlich.':'');
    let reads=0;
    const candidate=normalizeDealWithGraphEvidence(parse(text),'power',new Map());
    const checks=await validateAndDedupeDealsForSlack([candidate,{...candidate}],{
      now,requireVienna:true,fetchOfficialFoodPage:async()=>{reads++;return page(text);},
      inspectDealUrlHealth:async()=>({ok:true,status:200,finalUrl:url,dateHints:{},contentHints:{}})});
    assert.equal(reads,1);
    assert.equal(checks.allowedDeals.length,local?1:0);
    if(local) assert.equal(checks.duplicateRemoved,1);
    else assert.equal(checks.validation.summary.reasonCounts['nicht eindeutig in Wien'],2);
  }
});

test('browser admission is exact and excludes foreign scripts, arbitrary CMS operations and navigations',()=>{
  assert.ok(renderedPowerTarget(url,source));
  assert.equal(renderedPowerTarget(url,{...source,render:false}),false);
  for(const candidate of [source.url,url+'?next=1',url+'/',url.replace('www.',''),url.replace('https:','http:')])
    assert.equal(renderedPowerTarget(candidate,source),false);
  const allowed=(url,method='GET',body={})=>permittedPowerResource({
    url:()=>url,method:()=>method,postDataJSON:()=>body,resourceType:()=>'fetch'});
  const cms='https://czqk28jt.apicdn.sanity.io/v2023-08-01/graphql/prod_bk_at/gen3';
  assert.equal(allowed('https://www.burgerking.at/static/js/main.123.js'),true);
  for (const target of [url,'https://www.burgerking.at/login','https://foreign.example/static/js/main.123.js',
    'https://user@www.burgerking.at/static/js/main.123.js',cms+'?operationName=query&query=mutation%20x'])
    assert.equal(allowed(target),false);
  assert.equal(allowed(cms+'?operationName=GetStaticPage','POST',
    {operationName:'GetStaticPage',variables:'{"id":"b2955812-bb90-4567-9fb1-013490f7ac43"}',query:'mutation'}),false);
});
