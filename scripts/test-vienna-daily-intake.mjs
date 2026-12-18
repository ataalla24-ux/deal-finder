import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyIntake } from '../scraper/vienna-daily-intake.js';
import { extractMerchantOfferCandidates,merchantPageObservation } from '../scraper/merchant-offer-discovery.js';

const at='2026-12-14T12:00:00.000Z', now=new Date(at), earlier='2026-12-14T10:00:00.000Z';
const url='https://cafe.example/', offer=url+'aktionen';
const merchant={id:'node/3',name:'Test Cafe',kind:'cafe',website:url,postcode:'1010',address:'Testgasse 3 1010 Wien',
  sourceUrl:'https://www.openstreetmap.org/node/3',observedAt:'2026-12-13T10:00:00.000Z'};
const html='<article><h2>Zweiter Kaffee gratis</h2><p>Mit jeder Bestellung einer Mehlspeise.</p></article>';
function receipt(page=url,when=at,body=html,m=merchant) {
  const homepage=page===m.website;
  const list=extractMerchantOfferCandidates(body,{url:page,merchant:m,pageKind:homepage?'homepage':'offer'},new Date(when));
  const row={status:'ok',checkedAt:when,lastSuccessfulAt:when,...(homepage?{policyVersion:2,offerUrls:[offer],homepageDeals:list,
    coverageLinkEvidence:{pageUrl:page,basis:'same-merchant-host-response',observedAt:when,offerUrls:[offer]}}:{deals:list})};
  return {...row,...merchantPageObservation(row)};
}
const daily = home => ({version:1,websites:{[url]:home},offers:{}});
function run(change,{pending=[],homes={},offers={},merchants=[merchant],moderation={blockedUrls:[]},power={},time=now,awaitingDelivery}={}) {
  const files={'reviews/vienna-merchant-directory.json':{merchants},'reviews/vienna-merchant-website-state.json':homes,
    'reviews/vienna-merchant-offer-state.json':offers,'docs/deal-moderation.json':moderation,'docs/power-scraper-report.json':power};
  return dailyIntake({daily:change,pending,now:time,read:(file,fallback)=>files[file]??fallback,awaitingDelivery});
}

test('Current first-party homepage adds a review-only item, untouched on retry',()=>{
  const home=receipt(), data=daily(home), snapshot=structuredClone(data);
  assert.equal(home.homepageDeals.length,1);
  const hits=run(data);
  assert.equal(hits.length,1);
  assert.equal(hits[0].reviewRequired,true);
  assert.equal(hits[0].approvedAt,undefined);
  assert.deepEqual(run(data,{pending:hits}),hits);
  assert.deepEqual(data,snapshot);
});

test('Newer evidence replaces changed terms but never refreshes identical observations',()=>{
  const old=receipt(url,earlier), before=old.homepageDeals, homes={[url]:old};
  assert.deepEqual(run(daily(receipt()),{pending:before,homes}),before);
  assert.deepEqual(run(daily(receipt()),{homes}),[]);
  const changed=receipt(url,at,html.replace('Mehlspeise','Torte'));
  assert.equal(changed.homepageDeals.length,1);
  assert.deepEqual(run(daily(changed),{homes,pending:before}),changed.homepageDeals);
  assert.deepEqual(run(daily(old),{homes:{[url]:changed},pending:changed.homepageDeals}),changed.homepageDeals);
});

test('an exact unacknowledged review may be re-staged only through current merchant and moderation guards',()=>{
  const current=receipt(),homes={[url]:receipt(url,earlier)};
  const awaitingDelivery=deal=>deal.id===current.homepageDeals[0].id;
  assert.deepEqual(run(daily(current),{homes,awaitingDelivery}),current.homepageDeals);
  assert.deepEqual(run(daily(current),{homes,awaitingDelivery,moderation:{blockedUrls:[url]}}),[]);
  assert.deepEqual(run(daily(current),{homes,awaitingDelivery,merchants:[]}),[]);
  assert.deepEqual(run(daily({...current,status:'deferred'}),{homes,awaitingDelivery}),[]);
});

test('New empty, deferred and stale pages retire only corresponding merchant reviews',()=>{
  const other=[{id:'retail',originSource:'centre-retail-website',url},{id:'other',originSource:'other',url}];
  const pending=[...receipt(url,earlier).homepageDeals,...other];
  for (const home of [receipt(url,at,''),{status:'deferred',checkedAt:at},receipt()]) {
    const time=home.homepageDeals?.length ? new Date('2026-12-23') : now;
    assert.deepEqual(run(daily(home),{pending,time}),other);
  }
  assert.deepEqual(run(daily(receipt(url,at,'')),{pending,homes:{[url]:receipt()}}),pending);
});

test('Reject moderation, reassignment, alias collisions, host shutdowns and future evidence',()=>{
  const home=receipt(), data=daily(home);
  const another={...merchant,id:'node/4',sourceUrl:'https://www.openstreetmap.org/node/4',name:'Another',website:'https://www.cafe.example/'};
  for (const options of [{merchants:[]},{merchants:[another,merchant]},{merchants:[{...merchant,address:'Moved'}]},
    {moderation:{blockedUrls:[url]}},{moderation:{blockedUrls:[],blockedIds:[home.homepageDeals[0].id]}},
    {offers:{[offer]:{httpStatus:403,checkedAt:earlier}}},{time:new Date(earlier)},
    {power:{sources:[{url,cooldown:{reason:'rate-limited',nextRetryAt:'2026-12-15T00:00:00Z'}}]}}]) {
    assert.deepEqual(run(data,options),[]);
  }
});

test('Reject stale origin, altered page identity or injected approval',()=>{
  for (const change of [h=>h.coverageLinkEvidence.pageUrl=offer,h=>h.offerHash='bad',h=>h.homepageDeals[0].approvedAt=at,
    h=>h.homepageDeals[0].reviewRequired=false,h=>h.homepageDeals[0].url=offer,
    h=>h.homepageDeals[0].evidence.checkedAt='2026-12-15T00:00:00Z',h=>h.researchLabel='old']) {
    const home=receipt();
    change(home);
    assert.deepEqual(run(daily(home)),[]);
  }
});

test('Offers require active exact homepage and a current approved path',()=>{
  const page=receipt(offer),home=receipt(url,earlier,'');
  assert.equal(page.deals.length,1);
  const data={version:1,websites:{},offers:{[offer]:page}};
  assert.deepEqual(run(data,{homes:{[url]:home}}),page.deals);
  assert.deepEqual(run(data),[]);
  assert.deepEqual(run(data,{homes:{[url]:{...home,offerUrls:[]}}}),[]);
  assert.deepEqual(run(data,{homes:{[url]:{...home,status:'deferred'}}}),[]);
});

test('Vienna midnight invalidates yesterday’s Akakiko evidence despite newer row timestamps',()=>{
  const brand={...merchant,name:'Akakiko',website:'https://akakiko.at/'};
  const page=brand.website+'angebot';
  const base=receipt(brand.website,earlier,'',brand), selected=receipt(page,at,'',brand);
  const [sample]=receipt(offer).deals;
  const deal={...sample,url:page,brand:brand.name,evidence:{...sample.evidence,sourceUrl:page,
    directoryLead:brand,weekdaySourceText:'Montag Cashew Chicken'}};
  selected.deals=[deal];
  Object.assign(selected,merchantPageObservation(selected));
  const data={version:1,websites:{},offers:{[page]:selected}};
  const opts={homes:{[brand.website]:base},merchants:[brand]};
  assert.equal(run(data,opts).length,1);
  const time=new Date('2026-12-14T23:00:00Z');
  selected.checkedAt=selected.lastSuccessfulAt=time.toISOString();
  assert.deepEqual(run(data,{...opts,pending:[deal],time}),[]);
});

test('An updated homepage cannot keep a withdrawn link alive',()=>{
  const page=receipt(offer,earlier), home=receipt(url,at,'');
  const opts={pending:page.deals,offers:{[offer]:page}};
  assert.deepEqual(run(daily(home),opts),page.deals);
  home.offerUrls=[];
  assert.deepEqual(run(daily(home),opts),[]);
});
test('An interrupted reservation blocks the host until resolved',async()=>{
  const {createHash}=await import('node:crypto');
  const unconfirmed=[createHash('sha256').update('cafe.example').digest('hex')];
  const pending=receipt(url,earlier).homepageDeals;
  assert.deepEqual(run({...daily(receipt()),unconfirmed},{pending}),[]);
  assert.deepEqual(run({version:1,websites:{},offers:{},unconfirmed},{pending}),[]);
});

test('Equal page hash cannot hide changed dates, title, brand or weekday terms',()=>{
  const existing=receipt(url,earlier), latest=receipt();
  latest.homepageDeals[0].validOn='2026-12-14';
  latest.homepageDeals[0].evidence.weekdaySourceText='Montag bis 18 Uhr';
  assert.equal(existing.offerHash,latest.offerHash);
  for(const change of [d=>d.validOn='2026-12-15',d=>d.evidence.weekdaySourceText='Montag bis 16 Uhr',
    d=>d.title='Kaffee gratis',d=>d.brand='Previous name',d=>d.evidence.checkedAt='2026-12-07T12:00:00Z']) {
    const prior=structuredClone(latest);
    prior.checkedAt=earlier;
    const deal=prior.homepageDeals[0];
    deal.evidence.checkedAt=earlier;
    change(deal);
    assert.deepEqual(run(daily(latest),{homes:{[url]:prior},pending:[deal]}),latest.homepageDeals);
  }
});
test('Stale weekday samples, contradictory or invalid single days cannot enter a fresh queue',()=>{
  for(const change of [d=>d.validOn='2026-12-13',d=>d.validOn='2026-12-15',d=>d.validOn='2027-02-29',
    d=>d.evidence.weekdaySourceText='Dienstag 09:00',d=>d.evidence.checkedAt='2026-12-07T12:00:00Z']) {
    const latest=receipt(), deal=latest.homepageDeals[0];
    deal.evidence.weekdaySourceText='Montag 10:00';
    change(deal);
    assert.deepEqual(run(daily(latest)),[]);
  }
});
test('Simultaneous conflicting receipts on www aliases cannot authorize either result',()=>{
  const data=daily(receipt());
  data.websites['https://www.cafe.example/']=receipt(url,at,'');
  assert.deepEqual(run(data,{pending:receipt(url,earlier).homepageDeals}),[]);
});

test('official Zushi offer keeps the established chain label only with its full terms and a proven home',()=>{
  const website='https://zushi-market.at/unsere_standorte/millennium-city-running-zushi/';
  const source='https://zushi-market.at/aktion-app/';
  const m={...merchant,name:'Zushimarket Running Zushi',website};
  const home=receipt(website,earlier,'',m);
  const card='<main><div class="elementor-widget-heading"><h1>Holen Sie sich jetzt Ihr gratis 0,3l Softgetränk!</h1></div>'
    + '<div class="elementor-widget-text-editor"><p>Laden Sie sich die Zushi App herunter und wir schenken Ihnen '
    + '<strong>10 Zushi Coins</strong> (= 1 x 0,3l Softgetränk).</p></div></main>';
  const page=receipt(source,at,card,m);
  const check=(row,offer=page)=>run({version:1,websites:{[website]:row},offers:{[source]:offer}},{merchants:[m]});
  assert.equal(page.deals.length,1);
  assert.equal(check(home).length,1);
  assert.equal(check({...home,coverageLinkEvidence:undefined}).length,0);
  assert.equal(check({...home,coverageLinkEvidence:{...home.coverageLinkEvidence,pageUrl:'https://other.example/'}}).length,0);
  const wrong=structuredClone(page);
  wrong.deals[0].brand='Andere Marke';
  assert.equal(check(home,wrong).length,0);
  const truncated=structuredClone(page);
  truncated.deals[0].evidence.textSample='Holen Sie sich jetzt Ihr gratis 0,3l Softgetränk!';
  assert.equal(check(home,truncated).length,0);
});
