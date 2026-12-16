import assert from 'node:assert/strict';
import test from 'node:test';
import { readMenuPhotoEvidence } from '../scraper/menu-photo-evidence.js';

const url = 'https://www.lieferando.at/speisekarte/test-kueche-wien';
const now = new Date('2026-12-16T10:00:00Z');
const meta = { url, finalUrl: url, status: 200, now, date: now.toUTCString(), age: null };
const category = '11111111-2222-3333-4444-000000000001';
const item = '11111111-2222-3333-4444-000000000002';
const brand = 'Test Küche';
const slug = 'test-kueche-wien';
const street = 'Teststraße 2';

// Synthetic SSR shape. The discovery endpoint and later promotion requests
// are intentionally absent. Neither can supply a name for a menu item here.
function page(mutate = () => {}) {
  const branch = { id: '3456', brand: { name: brand }, uniqueSlug: slug,
    location: { postalCode: '1120', streetAddress: street, city: 'Wien', countryCode: 'at' } };
  const group = { id: category, name: 'Super Deals', itemIds: [item] };
  const delivery = { serviceTypes: ['delivery'], categories: [group] };
  const restaurantInfo = { name: brand, seoName: slug, isOffline: false,
    location: { address: street, postCode: '1120', city: 'Wien' } };
  const restaurant = { restaurantId: branch.id, countryCode: 'at', httpStatusCode: 200, restaurantInfo,
    menuVersion: 'v1', menus: [delivery, { serviceTypes: ['collection'], categories: [group] }] };
  const product = { id: item, name: 'Pizza Salami', type: 'menuitem', restrictions: null, imageSources: ['private'], price: 99 };
  const state = {
    common: { shippingType: { isDetected: true, selectedShippingType: 'delivery' }, menu: { restaurantInfo: { restaurant: branch } } },
    menu: { restaurant: { menuSSR: { menuSSRSuccess: true }, cdn: { restaurant, items: { [item]: product } },
      menu: { isOfferFetchFinished: false }, restaurantPromotions: { isFetchFinished: false } } }
  };
  mutate({ state, branch, restaurant, restaurantInfo, delivery, product, group });
  const data = JSON.stringify({ props: { appProps: { preloadedState: state } } });
  return `<head><link rel="canonical" href="${url}"><script id="__NEXT_DATA__" type="application/json">${data}</script></head>
    <body><h1>${brand}</h1><main><section data-qa="menu-list"><section data-qa="item-category" data-category-hash="kategorie_${category}">
    <h2><span aria-hidden="true">Super Deals</span><span>Super Deals</span></h2>
    <ul data-qa="item-category-list"><li data-item-id="${item}"><div data-qa="item-card">
    <button data-qa="item" aria-disabled="false"></button><span data-qa="item-name">Pizza Salami</span>
    </div></li></ul></section></section></main></body>`;
}

test('exact delivery menu includes only the named product and identity receipt, without rate, price or photo', () => {
  const result = readMenuPhotoEvidence(page(), meta);
  const { hash, ...fields } = result;
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.deepEqual(fields, { url, restaurantId: '3456', brand, slug, street, postcode: '1120', menuVersion: 'v1',
    categoryId: category, items: [{ id: item, name: 'Pizza Salami' }], sourceAt: now.toISOString(), observedAt: now.toISOString() });
  const cached = readMenuPhotoEvidence(page(), { ...meta, age: '3600' });
  assert.equal(cached.sourceAt, '2026-12-16T09:00:00.000Z');
  assert.equal(cached.hash, hash);
  assert.notEqual(readMenuPhotoEvidence(page(({ restaurant }) => restaurant.menuVersion = 'v2'), meta).hash, hash);
});

test('rejects ambiguous transport, redirects, stale, malformed, missing or future dates and stale cache', () => {
  for (const change of [{ url: url + '?ref' }, { finalUrl: url + '/other' }, { url: 'https://other.invalid/', finalUrl: 'https://other.invalid/' },
    { status: 403 }, { status: 304 }, { status: 206 }, { date: null }, { date: 'yesterday' }, { now: NaN },
    { date: new Date(+now - 86400000).toUTCString() }, { date: new Date(+now + 1000).toUTCString() },
    ...[86400, '86400', '-1', 1.5, '0, 0', '', false].map(age => ({ age }))]) {
    assert.equal(readMenuPhotoEvidence(page(), { ...meta, ...change }), null, JSON.stringify(change));
  }
  assert.equal(readMenuPhotoEvidence(page(), { ...meta, age: '86399' }).sourceAt, '2026-12-15T10:00:01.000Z');
  assert.equal(readMenuPhotoEvidence(page() + 'ü'.repeat(2000000), meta), null);
});

test('requires a single matching Vienna delivery identity and an unrestricted named item in the exact category', () => {
  for (const mutate of [
    ({ restaurant }) => restaurant.restaurantId = '123',
    ({ restaurant }) => restaurant.httpStatusCode = 404,
    ({ restaurantInfo }) => restaurantInfo.seoName = 'another',
    ({ restaurantInfo }) => restaurantInfo.isOffline = true,
    ({ restaurantInfo }) => restaurantInfo.location.address += '3',
    ({ branch }) => branch.location.postalCode = '1110',
    ({ branch }) => branch.brand.name += ' Mitte',
    ({ state }) => state.common.shippingType.isDetected = false,
    ({ state }) => state.common.shippingType.selectedShippingType = 'collection',
    ({ state }) => state.menu.restaurant.menuSSR.menuSSRSuccess = false,
    ({ restaurant, delivery }) => restaurant.menus.push(delivery),
    ({ delivery }) => delivery.serviceTypes = ['collection'],
    ({ delivery, group }) => delivery.categories.push(group),
    ({ group }) => group.itemIds.push(item),
    ({ group }) => group.name = 'Beliebt',
    ({ product }) => product.restrictions = ['age'],
    ({ product }) => product.id = category,
    ({ product }) => product.name = 'Pizza Margherita'
  ]) assert.equal(readMenuPhotoEvidence(page(mutate), meta), null, String(mutate));
});

test('visible DOM, item ID and accessible name must corroborate the structured delivery menu', () => {
  for (const [from, to] of [
    [url, url + '-other'], ['<head>', '<head><link rel="canonical" href="other">'],
    ['<h1>', '<h1>Another</h1><h1>'], ['<h1>', '<h1 hidden>'], ['<h1>', '<h1>Other'],
    ['<body>', '<body><script id="__NEXT_DATA__"></script>'], ['"props":', 'broken:'],
    ['kategorie_', 'unrelated_'], ['<span>Super Deals', '<span>Regular'],
    ['aria-hidden="true">Super Deals', 'aria-hidden="true">Normal menu'],
    ['<li ', '<li style="display:none" '], ['data-item-id="', 'data-item-id="x'],
    ['aria-disabled="false"', 'aria-disabled="true"'], ['>Pizza Salami<', '>Pizza Margherita<'],
    ['</li>', '</li><li>Cheeseburger</li>']
  ]) assert.equal(readMenuPhotoEvidence(page().replace(from, to), meta), null, to);
});

import {menuPhotoSuggestion} from '../scraper/menu-photo-evidence.js';
import {inspectDealUrlHealth} from '../scraper/expiry-utils.js';
import {validateApprovalCandidates,preparePublishedApprovedDeals} from '../scraper/slack-approve.js';
import {dealImageAssetKeyForSelection,previewSelectionVersion} from '../scraper/deal-image-subject.js';

const blocked = {id:'g2-bounded',url,brand,category:'essen',source:'Firecrawl Gastro #2',type:'rabatt',
  title:'40 % auf ausgewählte Produkte',description:'Lieferando Super Deals mit 40 % Rabatt auf ausgewählte Produkte in Wien.',
  distance:'Teststraße 2, 1120 Wien',slackTs:'1234.99',imagePreparationState:'product-image-missing',imageApprovalRequired:true,
  pipelineLifecycle:{manualDecision:'approved'}};
test('reactivation hint is exact, temporary, and independent from price, eligibility and approval',()=>{
  const info=readMenuPhotoEvidence(page(),meta);
  const hint=menuPhotoSuggestion(blocked,info,now);
  assert.equal(hint.key,'pizza-salami');
  assert.equal(hint.product,'Pizza Salami');
  assert.ok(!('percent' in hint || 'price' in hint || 'photoUrl' in hint));
  assert.equal(menuPhotoSuggestion(blocked,info,new Date(+now+86400000)),null);
  for(const delta of [{brand:'Other'}, {distance:'Teststraße 3, 1120 Wien'}, {postalCode:'1010'}, {url:url+'-2'},
    {pendingDealImage:{}}, {source:'Community'}, {submissionId:'community:123'},{isBusiness:true}])
    assert.equal(menuPhotoSuggestion({...blocked,...delta},info,now),null);
  assert.notEqual(menuPhotoSuggestion({...blocked,slackTs:'1234.100'},info,now).binding,hint.binding);
  const draft={...blocked,approvalBlock:{menuPhotoSuggestion:hint}};
  assert.equal(dealImageAssetKeyForSelection(draft,{catalogVersion:2,selectionVersion:previewSelectionVersion(draft)}),'');
});

test('one ordinary GET can yield an advisory menu item, no offer or image approval',async t=>{
  const last=globalThis.fetch;
  t.after(()=>{globalThis.fetch=last;});
  let calls=0;
  globalThis.fetch=async (input,params)=>{
    calls++;assert.equal(input,url);assert.equal(params.method,'GET');
    return Object.defineProperty(new Response(page(),{status:200,headers:{'content-type':'text/html','date':new Date().toUTCString()}}),'url',{value:url});
  };
  const hints=new Map();
  const valid=await validateApprovalCandidates([{...blocked,sourcePublishedAt:new Date().toISOString()}],
    {photoSuggestions:hints,requireMap:false,existingDeals:[]});
  assert.equal(calls,1);
  assert.equal(valid.allowedDeals.length,1,JSON.stringify(valid.results[0]?.decision.reasons));
  assert.equal(hints.get('slack:1234.99')?.key,'pizza-salami');
  assert.equal(valid.allowedDeals[0].title,blocked.title);
  assert.ok(!JSON.stringify(valid.allowedDeals[0]).includes('Pizza Salami'));
  const held=[];
  assert.deepEqual(await preparePublishedApprovedDeals(valid.allowedDeals,{enabled:true,blockedDeals:held}),[]);
  assert.equal(held.length,1);assert.equal(calls,1);
});

test('no product observation from a redirect, non-HTML or provider hold',async t=>{
  const last=globalThis.fetch;
  t.after(()=>{globalThis.fetch=last;});
  let reads=0;
  for(const [status,mime,redirected] of [[200,'text/html',true],[403,'text/html',false],[429,'text/html',false],[200,'application/json',false]]) {
    globalThis.fetch=async()=>Object.defineProperties(new Response(page(),{status,headers:{'content-type':mime}}),
      {url:{value:url},redirected:{value:redirected}});
    await inspectDealUrlHealth(url,{observePhotoMenu:()=>{reads++;}});
  }
  assert.equal(reads,0);
});
