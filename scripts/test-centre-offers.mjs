import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCentreUrl, offerKey, offerLinks, parseWestfieldDirectory, parseWestfieldOffer,
  parseRegionalOffers, parseRegionalDetail, collectCentreOffers } from '../scraper/centre-offers.js';
import { createCarrierFetcher, verifyCarrierBenefit, CARRIER_SOURCES, carrierBenefitPostKey } from '../scraper/carrier-benefits.js';
import { normalizeDeal as slack, buildSlackMessage } from '../scraper/slack-notify.js';
import { normalizeDeal as approved, validateApprovalCandidates } from '../scraper/slack-approve.js';
import { readFileSync } from 'node:fs';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';
import { gastroWebTarget, searchFreshWebDeals } from '../scraper/firecrawl-search-utils.js';

const now=new Date('2026-12-14T11:00:00Z');
const dz='https://www.westfield.com/de/austria/donauzentrum';
const nord=dz+'/restaurants/offers/westfield-club-10percent-rabatt-auf-das-gesamte-sortiment/192033';
const shop='/de/austria/donauzentrum/geschafte/nordsee/72333';
const listing='<main><a href="'+shop.replace('geschafte','restaurants')+'">NORDSEE</a></main>';
const offer='<main><div class="OfferDetail_info__a"><h1>WESTFIELD CLUB: -10% auf Fisch*</h1>'+
  '<p class="OfferDetail_date__b">18 Mär 2024<!-- --> — <!-- -->31 Dez 2027</p>'+
  '<div class="OfferDetail_branded-description__c"><p>Nur für Westfield Club Mitglieder.</p></div></div>'+
  '<div class="OfferDetail_terms_and_conditions__c"><p>*Ausgenommen Frischfisch und Wertgutscheine.</p></div>'+
  '<div class="OfferDetail_shop__c"><h1>ÜBER NORDSEE</h1><a class="OfferDetail_shopCta__t" href="'+shop+'">Entdecken</a></div></main>';
const deich='https://wienmitte-themall.at/angebot/sale/';
const wien='https://wienmitte-themall.at/angebote/';
const huma='https://www.huma-eleven.at/de/aktuelles/angebote/';
const body='<main><h1>-50% bei Muster</h1><div class="htheme-content">Bei Muster bis zu -50%. Gültig bis 31.12.2026. Nur solange der Vorrat reicht.</div></main>';
const deal=parseWestfieldOffer(offer,nord,now).deal;
const fake=(html=offer)=>async url=>({html,finalUrl:url});
const noSleep=async()=>{};
const ok=html=>new Response(html,{headers:{'content-type':'text/html'}});
const pause='https://www.westfield.com';

test('strict HTTPS routes and centre identity, language aliases collapse within one centre only',()=>{
  for (const url of [nord+'#x',nord+'?p=1',nord+'/',nord.replace('www.','www.x@'),nord.replace('https','http'),
    nord.replace('/de/','/../de/'),nord.replace('/de/','/api/'),dz+'/restaurants/abc/%2f',dz+'/angebote?page=1',
    'https://www.auhofcenter.at/wp-admin/',deich.replace('sale','..'),deich+'?redirect=x']) assert.equal(isCentreUrl(url),false,url);
  const en=nord.replace('/de/','/en/'), scs=nord.replace('donauzentrum','scs');
  assert.deepEqual(offerLinks([en,nord,scs,nord+'#fragment']),[nord,scs]);
  assert.notEqual(offerKey(scs),offerKey(nord));
  assert.equal(parseWestfieldOffer(offer,scs,now).reason,'unclear-store');
  assert.equal(parseWestfieldOffer(offer.replace('donauzentrum','scs'),scs,now).reason,'outside-vienna');
  assert.equal(parseWestfieldDirectory(listing+listing.replace('donauzentrum','scs'),dz+'/restaurants').length,1);
});

test('one current detail, labelled membership, complete conditions, explicit Austrian end of day',()=>{
  assert.equal(deal.validFrom,'2024-03-18');
  assert.equal(deal.validUntil,'2027-12-31');
  assert.equal(deal.membershipRequired,'Westfield Club');
  assert.equal(deal.pubDate,undefined);
  assert.match(deal.title,/10 %.*Westfield Club/);
  assert.match(deal.description,/Wertgutscheine/);
  assert.ok(parseWestfieldOffer(offer,nord,new Date('2027-12-31T22:59Z')).deal);
  assert.equal(parseWestfieldOffer(offer,nord,new Date('2027-12-31T23:00Z')).reason,'expired');
  assert.ok(parseWestfieldOffer(offer.replace('Mär','Mar').replace('Dez','Dec').replace('ÜBER','ABOUT'),nord,now).deal);
  for (const bad of [offer+offer,offer.replace('Mär 2024','Mär 2027'),offer.replace('31 Dez','31 Feb'),
    offer.replace('Mär','MaiX'),offer.replace('18 Mär 2024',''),offer.replace('Frischfisch','Bis zu 10 %'),
    offer.replace('Frischfisch','12 %'),offer.replace('Frischfisch','Nur gültig bis 11.12.2026')])
    assert.equal(parseWestfieldOffer(bad,nord,now).deal,undefined);
});

test('named catalogue matches and complete offline approval validation preserve club and restrictions',async()=>{
  const catalog=JSON.parse(readFileSync(new URL('../reviews/map-location-catalog.json',import.meta.url)));
  const sample=offer.replace('10% auf Fisch','10% Rabatt auf das gesamte Sortiment');
  const d=parseWestfieldOffer(sample,nord,now).deal;
  const aida=parseWestfieldOffer(sample.replaceAll('NORDSEE','Aida Café-Konditorei').replace('nordsee/72333','aida-cafe-konditorei/72305'),
    nord.replace('192033','205270'),now).deal;
  for(const row of [d,aida]) {
    const location=catalog.locations.find(item=>item.id===row.evidence.catalogLocationId);
    assert.ok(location && row.address && location.address===row.address);
  }
  const validation=await validateApprovalCandidates([approved({...slack(d,'member-benefits'),pipelineLifecycle:{manualDecision:'approved'}})],{
    now,preflight:true,existingDeals:[],requireMap:true,fetchCarrierBenefitPage:fake(sample),
    inspectDealUrlHealth:async url=>({ok:true,status:200,finalUrl:url})});
  assert.equal(validation.allowedDeals.length,1,JSON.stringify(validation.summary));
  assert.match(validation.allowedDeals[0].title,/10 % auf.*Westfield Club/);
  assert.match(validation.allowedDeals[0].description,/Frischfisch/);
  assert.ok(!validation.allowedDeals[0].enrichmentFields?.includes('map'));
});

test('independent source verification before Slack and approval, no foreign link or substituted facts',async()=>{
  for(const d of [slack(deal,'member-benefits'),approved(deal)]) {
    assert.equal(d.votes,0);
    const result=await validateDealsForSlack([d],{now,requireVienna:true,fetchCarrierBenefitPage:fake(),
      inspectDealUrlHealth:async()=>{throw Error('generic request');}});
    assert.equal(result.allowedDeals.length,1,JSON.stringify(result.report.summary));
    assert.match(JSON.stringify(buildSlackMessage(d,1)),/Wertgutscheine/);
  }
  for(const patch of [{type:'gratis'},{category:'technik'},{latitude:51,longitude:10},{description:'Alles gratis'},
    {brand:'Andere'},{membershipRequired:''},{validUntil:'2099-12-31'},{evidence:{}},{source:'test'}]){
    assert.equal((await verifyCarrierBenefit({...deal,...patch},{now,fetchPage:fake()})).ok,false);
  }
  for(const html of [offer.replace('Frischfisch','Kaviar'),offer.replace('10%','20%'),offer.replace('72333','72444'),'<main/>'])
    assert.equal((await verifyCarrierBenefit(deal,{now,fetchPage:fake(html)})).ok,false);
  assert.equal((await verifyCarrierBenefit(deal,{now,fetchPage:async()=>({html:offer,finalUrl:dz})})).ok,false);
});

test('regional detail uses the merchant, not the percentage, and carries bis zu and exclusions',async()=>{
  const row=parseRegionalDetail(body,deich,now).deal;
  assert.equal(row.brand,'Muster');
  assert.equal(row.title,'Muster: bis zu 50 %');
  assert.match(row.description,/Vorrat/);
  assert.ok((await verifyCarrierBenefit(row,{now,fetchPage:fake(body)})).ok);
  for (const html of [body.replace('31.12','31.11'),body.replace('2026','2025'),body.replace('bis zu -50','bis zu -30'),
    body.replace('Gültig bis','Veröffentlicht'),body.replace('Bei Muster','Bei jemandem')])
    assert.equal(parseRegionalDetail(html,deich,now).deal,undefined);
  const card='<article><a href="'+deich+'">10.12.2026 – 31.12.2026 <h3>-50% bei Muster</h3></a></article>';
  assert.deepEqual(parseRegionalOffers(card,wien,now).details,[deich]);
  assert.equal(parseRegionalOffers(card.replace('2026 – 31.12.2026','2025 – 31.12.2025'),wien,now).details.length,0);
  const au='https://www.auhofcenter.at/test-aktion-dez02-26/';
  const named='<main><h1>Mode: 30 % auf Schuhe</h1><div class="vcex-post-content-c">Von Mo. 14. bis Do. 31. Dezember 2026 bei Mode 30 % auf Schuhe.</div></main>';
  assert.equal(parseRegionalDetail(named,au,now).deal.validFrom,'2026-12-14');
  assert.equal(parseRegionalDetail(named.replace('14.','15.'),au,now).reason,'upcoming');
});

test('regional cards cannot borrow dates, same-page offers stay distinct',async()=>{
  const card='<div class="double-teaser-item"><h2>Fischhaus</h2><p class="double-teaser-item__subtitle">20 % Rabatt auf Fisch</p>'+
    '<p>01.12.2026 bis 20.12.2026</p></div>';
  const html=card+card.replace('Fischhaus','Kaffeehaus').replace('Fisch','Kaffee')+card.replace('01.12.2026 bis 20.12.2026','Montags ab 16 Uhr');
  const r=parseRegionalOffers(html,huma,now);
  assert.equal(r.deals.length,2);
  assert.equal(r.held[0].reason,'unclear-period');
  assert.equal(new Set(r.deals.map(carrierBenefitPostKey)).size,2);
  let calls=0;
  const cache=new Map();
  for(const d of r.deals) assert.ok((await verifyCarrierBenefit(d,{now,cache,fetchPage:async url=>{calls++;return {html,finalUrl:url};}})).ok);
  assert.equal(calls,1);
});

test('one hard request ceiling for carriers, robots, detail reads and rotation',async()=>{
  const urls=[];
  const client=createCarrierFetcher({now,sleep:noSleep,fetchImpl:async url=>{
    urls.push(url);return ok(url.endsWith('robots.txt')?'User-agent: *\nAllow: /':url.endsWith('restaurants')?listing:offer);
  }});
  for(let i=0;i<43;i++) await client.fetchPage(CARRIER_SOURCES[0].url);
  const r=await collectCentreOffers({client,now});
  assert.equal(urls.length,48);assert.equal(r.report.requests,4);assert.equal(r.report.totalRequests,48);
  assert.equal(r.report.remaining,0);assert.equal(r.report.directories.donauzentrum.entries.length,1);
  assert.equal(r.deals[0].id,deal.id);
  await assert.rejects(client.fetchPage(nord),/Untrusted/);
  await assert.rejects(client.fetchCentrePage(CARRIER_SOURCES[0].url),/Untrusted/);
  await assert.rejects(client.fetchCentrePage(nord),/limit/);
  assert.equal(urls.length,48);
});

test('robots, 404 with Retry-After, rate limit and host cooldown stop later requests',async()=>{
  for(const status of [404,403,429,503]){
    const state={};
    const c=createCarrierFetcher({now,state,sleep:noSleep,fetchImpl:async()=>new Response('',{status,headers:{'retry-after':'172800'}})});
    await assert.rejects(c.fetchCentrePage(nord));
    await assert.rejects(c.fetchCentrePage(dz+'/restaurants'),/cooldown/);
    assert.equal(c.requests,1);
    assert.ok(Date.parse(state[pause].retryAt)>=+now+172800000);
  }
  const c=createCarrierFetcher({now,sleep:noSleep,fetchImpl:async()=>ok('User-agent: *\nDisallow: /de/')});
  await assert.rejects(c.fetchCentrePage(nord),/robots/);
  assert.equal(c.requests,1);
});

test('existing live links, removals and changed store IDs are not staged, even across languages',async()=>{
  const client=()=>createCarrierFetcher({now,maxRequests:6,sleep:noSleep,fetchImpl:async url=>
    ok(url.endsWith('robots.txt')?'':url.endsWith('restaurants')?listing:url===nord?offer:'')});
  for(const opts of [{live:[{url:nord.replace('www.','')+'/?utm_source=test'}]},
    {moderation:{hiddenDeals:[{url:nord.replace('/de/','/en/')+'#x'}]}},{moderation:{blockedIds:[deal.id]}}]){
    const result=await collectCentreOffers({client:client(),now,...opts});
    assert.equal(result.deals.length,0);
  }
  const c=createCarrierFetcher({now,maxRequests:3,sleep:noSleep,fetchImpl:async url=>ok(url===nord?offer:listing.replace('72333','99999'))});
  const result=await collectCentreOffers({client:c,now});
  assert.equal(result.deals.length,0);assert.ok(result.report.held.some(r=>r.reason==='branch-unconfirmed'));
});
test('existing bounded search rotates a web target, search results supply links only',async()=>{
  const ikea='https://www.ikea.com/at/de/offers/';
  const days=[0,1,2].map(n=>gastroWebTarget(ikea,new Date(+now+n*86400000)));
  assert.equal(days.filter(url=>url===ikea).length,2);
  let requests=0;
  const rows=await searchFreshWebDeals({search:async(query,options)=>{
    requests++;assert.match(query,/inurl:donauzentrum/);assert.match(query,/after:/);
    assert.equal(options.limit,12);assert.equal(options.tbs,'qdr:w');
    return {web:[{url:nord,title:'Gratis!'},{url:dz+'/club'},{url:'https://example.org/a'}]};
  }},days.find(url=>url!==ikea),{now,limit:12});
  assert.deepEqual(offerLinks(rows.map(r=>r.url)),[nord]);assert.equal(requests,1);
});
