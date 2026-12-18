import {test} from 'node:test';
import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';
import {collectorState} from '../scraper/discovery-collector-state.js';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {discoveryCandidateHash} from '../scraper/discovery-work-handoff.js';
import {openPageIntake} from '../scraper/discovery-page-work.js';
import {collectPlan,mergeProviderPending} from '../scraper/food-provider-discovery.js';
import {POWER_FOOD_SOURCES} from '../scraper/power-food-sources.js';
import {receivePromoFeed,resumePromoFeed} from '../scraper/vienna-promo-radar.js';
import {extractLoggedInJoeBenefitsPage} from '../scraper/joe-scraper.js';
import {runDiscovery} from './discover-vienna-merchants.mjs';

const now=new Date('2026-10-22T21:00:00Z');
const at=now.toISOString();
function memory(source,snapshot=null) {
  const versions=[];
  const work=collectorState(source,snapshot,{now,save:data=>versions.push(structuredClone(data))});
  const intake=openPageIntake(source,{now,work});
  return {work,intake,versions};
}

test('a repeated page keeps its exact observation after ACK, closure and raw evidence expiry',()=>{
  const source='gutscheine',key='https://unit.invalid/list',html='<p>Kaffee</p>';
  const {work,intake}=memory(source);
  const deal={id:'one',title:'Gratis Kaffee',url:key,pubDate:at};
  const row=intake.capture(key,html);
  assert.equal(intake.capturedAt(key),at);
  intake.parsed(row,[deal],{retry:'verification-required'});
  intake.finish([deal]);
  const snapshot=structuredClone(work.store);
  const offer=snapshot.outbox.shift();
  assert.equal(work.firstSeen(offer.key,discoveryCandidateHash(deal)),at);
  assert.equal(work.firstSeen(offer.key,'different'),undefined);
  snapshot.receipts[discoveryReceiptKey(offer.key,offer.version)]={stage:'slack-delivered',key:offer.key,version:offer.version,
    slackTs:'1797577200.000001',at:new Date(+now+1000).toISOString(),firstSeenAt:at,candidateHash:discoveryCandidateHash(deal)};
  const second=collectorState(source,snapshot,{now:new Date(+now+2000)});
  assert.equal(second.firstSeen(offer.key,discoveryCandidateHash(deal)),at);
  assert.equal(second.checkpoint().pending,0);
  const later=new Date(+now+31*86400000);
  const third=collectorState(source,structuredClone(second.store),{now:later});
  assert.equal(Object.values(third.store.decisions)[0].item,undefined);
  const next=openPageIntake(source,{work:third});
  assert.equal(next.capturedAt(key),undefined);
  assert.equal(next.capture(key,html),undefined);
  assert.equal(next.capturedAt(key),at);
  assert.equal(next.finish([deal]).pending,0);
  assert.equal(third.outgoing().length,0);
  assert.ok(next.capture(key,html+'changed'));
  assert.equal(next.capturedAt(key),later.toISOString());
  assert.equal(next.capture(key,html),undefined);
  assert.equal(next.capturedAt(key),at);
  next.capture(key,html,{finalUrl:key+'/another'});
  assert.equal(next.capturedAt(key),later.toISOString());
});

test('an unresolved part of a mixed page survives all valid deliveries and a restart',()=>{
  const source='member-benefits',url='https://unit.invalid/benefits',html='offers',reason='media-or-evidence-missing';
  const {work,intake}=memory(source);
  const deal={id:'one',title:'Gratis Kaffee',url};
  const row=intake.capture(url,html);
  const bindings=intake.parsed(row,[deal,deal],{incomplete:reason});
  assert.equal(bindings.size,1);
  assert.equal(row.children.length,2);
  assert.equal(intake.finish([deal]).awaitingDelivery,1);
  const snapshot=structuredClone(work.store);
  const offer=snapshot.outbox.shift();
  snapshot.receipts[discoveryReceiptKey(offer.key,offer.version)]={stage:'slack-delivered',key:offer.key,version:offer.version,
    slackTs:'1797577200.000001',at,firstSeenAt:at,candidateHash:discoveryCandidateHash(deal)};
  const resumed=memory(source,snapshot);
  const same=resumed.intake.capture(url,html);
  assert.equal(resumed.intake.parsed(same,[deal],{incomplete:reason}).size,0);
  const result=resumed.intake.finish([deal]);
  assert.equal(result.pending,2);
  assert.equal(result.awaitingDelivery,0);
  assert.equal(result.added,0);
  const open=resumed.work.pending().find(r=>r.reason===reason);
  assert.equal(open.parent.version,same.version);
  assert.equal(open.item.deal,undefined);
  const next=resumed.intake.capture(url,html+'changed');
  resumed.intake.parsed(next,[deal],{incomplete:reason});
  assert.equal(resumed.intake.finish([deal]).pending,4);
  assert.equal(new Set(resumed.work.pending().filter(r=>r.reason===reason).map(r=>r.version)).size,2);
  resumed.work.close(open,'manually-resolved');
  assert.equal(resumed.intake.finish([deal]).pending,2);
});

test('a later RSS item is evaluated after restart, retaining missing dates and applying the original age gate',()=>{
  const feed='<rss>'+Array.from({length:80},(_,i)=>'<item><title>'+(i<78?'Tourismus in Wien':'Gratis Kaffee in Wien')+
    '</title><link>https://news.google.com/rss/articles/'+i+'</link>'+
    (i===78?'':'<pubDate>'+at+'</pubDate>')+
    '<source url="https://news.invalid/">Wien</source></item>').join('')+'</rss>';
  const source='vienna-promo-radar';
  const first=memory(source);
  assert.equal(receivePromoFeed(first.work,feed),80);
  assert.equal(first.versions[0].queue.length,80);
  const resumed=memory(source,first.versions[0]);
  const deals=resumePromoFeed(resumed.work,now);
  assert.equal(deals.length,1);assert.match(deals[0].url,/79$/);
  assert.equal(resumed.work.pending().length,1);
  assert.equal(resumed.work.outgoing().length,1);
  assert.equal(Object.keys(resumed.work.store.decisions).length,78);
  assert.deepEqual(resumePromoFeed(resumed.work,now),deals);
  assert.deepEqual(resumePromoFeed(resumed.work,new Date(+now+60*86400000)),[]);
  assert.equal(resumed.work.outgoing().length,0);
  assert.equal(resumed.work.pending().length,2);
});

test('direct response is recorded before verification, all verification holds remain pending, no provider calls',async()=>{
  const {intake,work,versions}=memory('food-providers');
  const source=POWER_FOOD_SOURCES.find(s=>s.name==='KFC');
  const power={finishedAt:at,sources:POWER_FOOD_SOURCES.map(s=>({source:s.name,url:s.url,status:'ok'}))};
  const tasks=[{provider:'scraperapi',source:source.name,cap:10}],plan={runId:'123',mode:'scan',tasks};
  const state={version:1,sources:{},providerPauses:{},reservations:[{...plan,at}]};
  const html='<html><body><main><section><img alt="Aktion: Burger um 1 Euro in Wien" /></section></main></body></html>';
  let checked=0,provider=0;
  const result=await collectPlan(plan,state,power,{now,intake,fetchPage:async()=>({html,finalUrl:source.url}),
    verify:async()=>{
      checked++;
      assert.equal(gunzipSync(Buffer.from(versions[0].queue[0].item.content,'base64')).toString(),html);
      assert.equal(work.pending().filter(r=>r.parent).length,1);
      return {ok:false,reason:'offer-not-on-current-page'};
    },clientFor:()=>{provider++;throw Error('unexpected');}});
  assert.equal(checked,1);assert.equal(provider,0);
  assert.equal(result.candidates.length,0);
  assert.equal(work.outgoing().length,0);
  assert.equal(work.pending().find(r=>r.parent).reason,'verification-required');
  const many=Array.from({length:75},(_,i)=>({id:String(i),providerDiscovery:{checkedAt:at}}));
  assert.equal(mergeProviderPending([],many,new Set(),now).length,75);
});

test('anonymous legacy website capture binds only actual candidates, no additional reads',async()=>{
  const {intake,versions,work}=memory('vienna-merchants');
  const website='https://homepage-cafe.example/';
  const merchant={name:'Homepage Cafe',website,observedAt:at,sourceUrl:'https://www.openstreetmap.org/node/9'};
  const files={'reviews/vienna-merchant-directory.json':{generatedAt:at,merchants:[merchant]}};
  const requests=[];
  const html='<article><h2>20 % Rabatt auf Pizza</h2><p>In Wien, bis 30.11.2026. Nur bei Abholung.</p></article>'+
    '<article><h2>Zweiter Kaffee gratis</h2><p>Mit jeder Bestellung einer Mehlspeise.</p></article>';
  await runDiscovery({intake,curatedPages:[],now,wait:async()=>{},log:()=>{},read:(f,d)=>files[f]||d,
    save:(f,data)=>{files[f]=data;},fetchImpl:async()=>assert.fail('directory refresh'),fetchPage:async url=>{
      requests.push(url);
      if(url.endsWith('/robots.txt'))return {status:200,body:'User-agent: *\nDisallow: /private',headers:{}};
      return {status:200,url,headers:{'content-type':'text/html'},body:html};
    }});
  assert.equal(requests.length,2);
  assert.equal(versions[0].queue.length,1);
  const selected=files['docs/deals-pending-vienna-websites.json'].deals;
  assert.equal(selected.length,2);
  assert.deepEqual(work.outgoing().map(r=>r.deal.id).sort(),selected.map(r=>r.id).sort());
  assert.doesNotMatch(JSON.stringify(files),/_discoveryWork/);
});

test('private jö processing records only opaque fingerprints before filtering, never credentials or rejected user text',async()=>{
  const {intake,versions,work}=memory('joe');
  const candidates=Array.from({length:70},(_,i)=>({text:'Persönlicher Hinweis '+i,href:'https://example.invalid/?access=SECRET'}));
  candidates.push({text:'OMV gratis Kaffee nur mit Mitgliedsnummer 1234567890123',href:'https://example.invalid/?access=SECRET'});
  const page={waitForLoadState:async()=>{},waitForFunction:async()=>{},evaluate:async()=>({
    url:'https://www.joe-club.at/vorteile?access=SECRET',authenticatedControls:true,candidates})};
  const result=await extractLoggedInJoeBenefitsPage(page,{intake});
  assert.equal(versions[0].queue.length,71);
  intake.finish(result.deals);
  assert.equal(result.deals.length,0);
  assert.equal(work.pending().length,1);
  assert.equal(Object.keys(work.store.decisions).length,70);
  assert.doesNotMatch(JSON.stringify(versions),/SECRET|Hinweis|1234567890123/);
});
