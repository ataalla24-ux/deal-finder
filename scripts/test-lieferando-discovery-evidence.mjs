import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { lieferandoDiscoveryUrlFor, parseLieferandoDiscoveryEvidence } from '../scraper/lieferando-discovery-evidence.js';
const { fixtures } = JSON.parse(fs.readFileSync(new URL('./fixtures/lieferando-discovery-at-20261210.json', import.meta.url), 'utf8'));
const hour = 3600000, now = new Date('2026-12-10T10:15:00Z');
const menuRoot = 'https://www.lieferando.at/speisekarte/';
const targets = {
  '21502809': { id: 'g2-mpwntm', brand: 'Marden', url: menuRoot + 'marden-1120-wien', postalCode: '1120', distance: '1120 Wien' },
  '10544633': { id: 'g2-1v4lzp8', brand: 'Pizza V.I.P', url: menuRoot + 'pizza-vip-1220-wien', postalCode: '', distance: '1220 Wien' },
  '21503360': { id: 'meta-ig-17957451630296459', brand: 'Cios Grill', url: 'https://www.instagram.com/reel/Df6-pVox_B_/', postalCode: '1010', address: 'Franz-Josefs-Kai 15, 1010 Wien' },
};
function context(index = 0) {
  const fixture = structuredClone(fixtures[index]);
  const deal = { ...targets[fixture.targetId], approvedAt: '2026-12-01T10:00:00Z' };
  const target = fixture.data.restaurants.find(r => r.id === fixture.targetId);
  return { fixture, deal, target, menuUrl: menuRoot + target.uniqueName,
    page: { ...fixture.originalResponse, finalUrl: fixture.originalResponse.url } };
}
function parse(c, options = {}) {
  c.page.body = JSON.stringify(c.fixture.data);
  return parseLieferandoDiscoveryEvidence(c.deal, c.page, { now, menuUrl: c.menuUrl, ...options });
}
function unknown(c, options) {
  const actual = parse(c, options);
  assert.equal(actual.status, 'unverified', actual.reason);
  assert.equal(actual.observation, undefined); assert.equal(actual.source, undefined);
  return actual;
}
for (let i = 0; i < fixtures.length; i++) test(`actual target ${fixtures[i].targetId}: 30% selected-product proof in count-preserving response projection`, () => {
  const c = context(i), result = parse(c);
  assert.equal(result.status, 'verified'); assert.equal(result.observation.restaurantId, fixtures[i].targetId);
  assert.equal(result.observation.percent, 30); assert.equal(result.observation.scope, 'selected-products');
  assert.equal(result.observation.offerType, 'ItemLevelDiscount'); assert.equal(result.observation.serviceType, 'delivery');
  assert.equal(result.observation.ended, false); assert.equal(result.observation.upTo, false);
  assert.equal(result.observation.text, '30 % Rabatt auf ausgewählte Produkte');
  assert.equal(result.source.apiUrl, c.page.url); assert.equal(result.source.readAt, c.page.checkedAt);
  assert.equal(result.source.resultCount, [985,448,1343][i]);
  assert.equal(result.source.bodyHash, createHash('sha256').update(c.page.body).digest('hex'));
  assert.notEqual(result.source.bodyHash, c.fixture.originalResponse.sha256, 'projection never impersonates original full body');
  assert.equal(lieferandoDiscoveryUrlFor(c.deal, c.menuUrl), c.page.url);
  assert.doesNotMatch(JSON.stringify(result), /Super Deals|originalPrice|expires|validUntil/);
});
test('exact AT route, current HTTP200 JSON, no retry hold and bounded complete body are required', () => {
  for (const patch of [{status:304},{status:403},{status:429},{status:500},{url:'https://example.test/discovery/1120'},
    {finalUrl:'https://example.test/discovery/1120'},{finalUrl:context().page.url+'?collection=true'},
    {contentType:'text/html'},{contentType:null},{retryAfter:'60'},{retryAfter:'0'}]) {
    const c=context(); Object.assign(c.page,patch); unknown(c);
  }
  const c=context();
  for (const body of ['{','null','[]','x'.repeat(8*1024*1024+1)])
    assert.equal(parseLieferandoDiscoveryEvidence(c.deal,{...c.page,body},{now,menuUrl:c.menuUrl}).status,'unverified');
  c.page.headers=new Headers({Date:c.page.date,'Content-Type':c.page.contentType}); assert.equal(parse(c).status,'verified');
});
test('read timestamp, HTTPDate and Age jointly cap freshness without renewing time on read', () => {
  const c=context(), readAt=Date.parse(c.page.checkedAt), httpAt=Date.parse(c.page.date);
  for(const patch of [{checkedAt:'invalid'},{checkedAt:new Date(+now+1).toISOString()},{date:null},{date:'invalid'},
    {date:new Date(readAt+1000).toUTCString()},{age:'-1'},{age:'NaN'},{age:'0.5'},{age:'86400'}]) {
    const changed=context(); Object.assign(changed.page,patch); unknown(changed);
  }
  assert.equal(parse(c,{now:new Date(httpAt+24*hour-1)}).status,'verified'); unknown(c,{now:new Date(httpAt+24*hour)});
  const cached=context(); cached.page.age='3600';
  assert.equal(parse(cached).source.sourceAt,new Date(readAt-hour).toISOString());
  unknown(cached,{now:new Date(readAt+23*hour)}); assert.equal(parse(cached).source.readAt,cached.page.checkedAt);
});
test('truncated payload, pagination/count conflict and wrong delivery area cannot become positive proof', () => {
  for(const mutate of [d=>d.restaurants.pop(),d=>d.metaData.resultCount++,d=>d.metaData.resultCount='985',
    d=>delete d.metaData,d=>d.restaurants=[],d=>d.restaurants.push({id:'invalid',uniqueName:'bad'}),
    ...['canonicalName','district','postalCode','deliveryArea'].map(k=>d=>d.metaData[k]='1010'),d=>d.metaData.area='Graz']) {
    const c=context(); mutate(c.fixture.data); unknown(c);
  }
});
test('ID, slug, brand, street and city all remain bound to the approved source', () => {
  for(const patch of [{id:'999999'},{uniqueName:'another-menu'},{name:'Another Marden'},
    {address:{firstLine:'Rosaliagasse 2',postalCode:'1120',city:'Wien'}},
    {address:{firstLine:'Rosaliagasse 1',postalCode:'1010',city:'Wien'}},
    {address:{firstLine:'Rosaliagasse 1',postalCode:'1120',city:'Graz'}}]) {
    const c=context(); Object.assign(c.target,patch); unknown(c);
  }
  for(const duplicate of ['same-id','same-slug']) {
    const c=context(),row=structuredClone(c.target);
    if(duplicate==='same-slug')row.id='999999';else row.uniqueName='another';
    c.fixture.data.restaurants.push(row); c.fixture.data.metaData.resultCount++; unknown(c);
  }
  for(const patch of [{brand:'Other'},{postalCode:'1010'},{address:'Rosaliagasse 2, 1120 Wien'},{approvedAt:null}]) {
    const c=context(); Object.assign(c.deal,patch); unknown(c);
  }
});
test('Cios only uses the reviewed original post and exact branch alias', () => {
  for(const patch of [{id:'another'},{url:'https://www.instagram.com/reel/another/'},{brand:'Cios'},
    {address:'Franz-Josefs-Kai 16, 1010 Wien'}]) {const c=context(2);Object.assign(c.deal,patch);unknown(c);}
  const c=context(2);c.menuUrl=menuRoot+'cios-other';unknown(c);
});
test('future direct menus use unique first-party slug/name/postcode and check street when supplied', () => {
  const c=context();Object.assign(c.deal,{id:'future',brand:'Future Restaurant',url:menuRoot+'future-restaurant'});
  Object.assign(c.target,{id:'999999',name:c.deal.brand,uniqueName:'future-restaurant'});c.menuUrl=c.deal.url;
  assert.equal(parse(c).status,'verified');c.deal.address='Rosaliagasse 1, 1120 Wien';assert.equal(parse(c).status,'verified');
  c.deal.address='Another Street 1, 1120 Wien';unknown(c);c.deal.address='';c.deal.url='https://other.example/menu';unknown(c);
});
test('ordinary closing does not end offers; collection-only, offline, test or untyped delivery is unknown', () => {
  const closed=context();closed.target.isOpenNowForDelivery=false;closed.target.availability.delivery.isOpen=false;
  assert.equal(parse(closed).status,'verified');assert.equal(parse(closed).observation.isOpenNowForDelivery,false);
  for(const mutate of [r=>r.isDelivery=false,r=>r.isOpenNowForDelivery=null,r=>r.isTemporarilyOffline=true,
    r=>r.isTestRestaurant=true,r=>delete r.isTestRestaurant,r=>r.availability.delivery.isOpen=null,
    r=>r.availability.delivery.isTemporarilyOffline=true,r=>delete r.availability.delivery]) {
    const c=context();mutate(c.target);unknown(c);
  }
});
test('absence and other offer types never manufacture an ended offer or a discount', () => {
  for(const offers of [[],null,[{offerType:'StampCard',description:'30 %'}],
    ...['Percent','Notification','Bogof'].map(offerType=>[{offerType,description:'30 % Rabatt auf ausgewählte Produkte'}])]) {
    const c=context();c.target.deals=offers;unknown(c);
  }
  const c=context();c.fixture.data.restaurants=c.fixture.data.restaurants.filter(r=>r.id!==c.target.id);
  c.fixture.data.metaData.resultCount--;unknown(c);
});
test('mixed campaigns, eligibility, future dates, codes, prices and negated rates cannot broaden an offer', () => {
  for(const text of ['40 % Rabatt auf ausgewählte Produkte nur für Mitglieder','30 % Rabatt auf ausgewählte Produkte bei Abholung',
    '30 % Rabatt auf ausgewählte Produkte ab 20 €','30 % Rabatt auf ausgewählte Produkte nur montags',
    '30 % Rabatt auf ausgewählte Produkte mit Code TEST','30 % Rabatt auf ausgewählte Produkte ab 11.12.2026',
    'Nicht mehr 30 % Rabatt auf ausgewählte Produkte','Bis zu 30 % Rabatt auf ausgewählte Produkte',
    '30 % und 40 % Rabatt auf ausgewählte Produkte','0 % Rabatt auf ausgewählte Produkte','100 % Rabatt auf ausgewählte Produkte']) {
    const c=context();c.target.deals[0].description=text;unknown(c);
  }
  for(const extra of [{offerType:'Percent',description:'40 %'},{offerType:'ItemLevelDiscount',description:'40 % Rabatt auf ausgewählte Produkte'}]) {
    const c=context();c.target.deals.push(extra);unknown(c);
  }
  const condition=context();condition.target.deals[0].minimumSpend=30;unknown(condition);
  const exclusive=context();exclusive.fixture.data.filters.exclusive_offers.restaurantIds.push(exclusive.target.id);unknown(exclusive);
});
test('changed rate contains no prior prices and missing generic restaurant filters are not negative proof', () => {
  const c=context();c.target.deals[0].description='40 % Rabatt auf ausgewählte Produkte';delete c.fixture.data.filters;
  const result=parse(c);assert.equal(result.status,'verified');assert.equal(result.observation.percent,40);
  assert.equal(result.observation.ended,false);assert.equal(result.observation.price,undefined);
});
