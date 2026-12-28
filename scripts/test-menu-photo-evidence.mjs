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

import { menuPhotoProduct } from '../scraper/menu-photo-evidence.js';
import { menuPhotoProductMatches } from '../scraper/product-photo-evidence.js';

// Synthetic completed promotion response, intentionally separate from the
// incomplete SSR page above. Only an attributed visible card plus offer list,
// base-price variation and matching rate can identify a discounted product.
function discountedPage(change = () => {}) {
  const html = page(ctx => {
    const { state, product } = ctx;
    const rest = state.menu.restaurant;
    rest.menu = { isOfferFetchFinished:true, menu:{offerProductIds:[item]} };
    rest.restaurantPromotions.isFetchFinished = true;
    Object.assign(product,{ hasVariablePrice:false, description:'mit Putensalami',
      variations:[{id:item,type:'NoVariation',basePrice:16.5,restrictions:null,dealOnly:false}] });
    delete product.price;
    change({...ctx,rest});
  });
  return html.replace('>Pizza Salami</span>', '>Pizza Salami</span>'
    +'<span data-qa="item-price"><span>9,90 €</span><del>16,50 €</del></span>'
    +'<span data-qa="item-discount">−40 %</span><span>mit Putensalami</span>');
}

const current = (html=discountedPage(), changes={}, info=meta) =>
  menuPhotoProduct({...blocked,...changes},readMenuPhotoEvidence(html,info),info.now);

test('current price pair stays bound to the exact restaurant, delivery, product, deal and single rate',()=>{
  const html = discountedPage();
  const evidence = readMenuPhotoEvidence(html,meta);
  const proof = menuPhotoProduct(blocked,evidence,now);
  assert.ok(proof);
  assert.equal(proof.itemId,item);
  assert.equal(proof.key,'pizza-salami');
  assert.equal(proof.product,'Pizza Salami');
  assert.equal(proof.percent,40);
  assert.equal(proof.priceCents,990);
  assert.equal(proof.regularPriceCents,1650);
  assert.equal(proof.expiresAt,'2026-12-17T10:00:00.000Z');
  assert.ok(!JSON.stringify(proof).includes('private'));
  assert.ok(!JSON.stringify(evidence).includes('priceCents'));
  assert.equal(menuPhotoProduct(blocked,structuredClone(evidence),now),null);
  assert.equal(menuPhotoProduct(blocked,evidence,undefined),null);
  assert.equal(menuPhotoProduct(blocked,evidence,new Date(+now+86400000)),null);
  assert.equal(menuPhotoProduct(blocked,evidence,new Date(+now-1)),null);
  assert.equal(menuPhotoProduct(blocked,readMenuPhotoEvidence(page(),meta),now),null);
  assert.ok(menuPhotoProductMatches(blocked,JSON.parse(JSON.stringify(proof)),now));
  const tomorrow=new Date(+now+90000000);
  assert.equal(menuPhotoProductMatches(blocked,proof,tomorrow),false);
  assert.equal(menuPhotoProduct(blocked,readMenuPhotoEvidence(html,{...meta,now:tomorrow,date:tomorrow.toUTCString()}),tomorrow,proof).binding,proof.binding);
  const later = new Date(+now+120000);
  const rechecked = readMenuPhotoEvidence(html,{...meta,now:later,date:later.toUTCString()});
  const newCard = {...blocked,slackTs:'test.120',pendingDealImage:{key:proof.key}};
  const result = menuPhotoProduct(newCard,rechecked,later,proof);
  assert.equal(result.binding,proof.binding);
  assert.notEqual(result.receipt,proof.receipt);
  assert.equal(menuPhotoProduct(newCard,evidence,later,result),null);
  const cheaper = discountedPage(({product})=>product.variations[0].basePrice=10)
    .replace('16,50 €','10,00 €').replace('9,90 €','6,00 €');
  assert.ok(current(cheaper));
  assert.equal(menuPhotoProduct(newCard,readMenuPhotoEvidence(cheaper,meta),now,proof),null);
  evidence.items[0].name='Salami Pizza';
  assert.equal(menuPhotoProduct(newCard,evidence,now),null);
});

test('rejects stale, tampered, mixed, conditional or incorrectly attributed proofs',()=>{
  const proof = current();
  assert.ok(proof);
  for (const delta of [{conditions:'nur auf Bestellung ab 50 €'}, {memberOnly:true}, {price:9.5},
    {originalPrice:17}, {discount:'30 %'}, {currency:'USD'}, {terms:'nur am Montag'}, {couponCode:'NEU'},
    {promotionEvidence:'nur mit Plus'}])
    assert.equal(current(undefined,delta),null,JSON.stringify(delta));
  for (const delta of [{id:'another'},{category:'shopping'},{title:blocked.title+' mit Gutschein'},
    {brand:'Another'}, {address:'Teststraße 3, 1120 Wien'}, {url:url+'-2'}, {distance:'1120 Wien'},
    {description:'40 % Rabatt auf ausgewählte Produkte – nur für Mitglieder'},
    {title:'30 % auf ausgewählte Produkte'},{title:'40 % auf ausgewählte Produkte mit Lieferando+'},
    {source:'Community'}, {submissionId:'community:123'},{isBusiness:true},{validUntil:'2026-12-25'},
    {price:16.5}, {promotionEvidence:'nur mit Plus'}])
    assert.equal(menuPhotoProductMatches({...blocked,...delta},proof,now),false,JSON.stringify(delta));
  for (const field of Object.keys(proof)) {
    assert.equal(menuPhotoProductMatches(blocked,{...proof,[field]:null},now),false,field);
  }
  assert.equal(menuPhotoProductMatches(blocked,proof,new Date(+now+86400000)),false);
  assert.equal(menuPhotoProductMatches(blocked,proof,new Date(+now-1)),false);
  assert.equal(menuPhotoProductMatches(blocked,proof,'not-a-clock'),false);
  assert.ok(menuPhotoProductMatches(blocked,proof));
  assert.equal(current(undefined,{title:blocked.title+'; mehrere Super-Deal-Gerichte sind z. B. mit 9,90 € statt 16,50 € ausgewiesen'}),null);
  assert.equal(current(undefined,{title:blocked.title+'; im Super-Deals-Bereich sind rabattierte Artikel ab 7,30 € ausgewiesen'}),null);
  assert.ok(current(undefined,{title:blocked.title+'; im Super-Deals-Bereich sind rabattierte Artikel ab 9,90 € ausgewiesen'}));
});

test('unverified, ineligible and ambiguous item promotions cannot produce a product assignment',()=>{
  for (const mutate of [
    ({rest})=>rest.menu.isOfferFetchFinished=false,
    ({rest})=>rest.restaurantPromotions.isFetchFinished=false,
    ({rest})=>rest.menu.menu.offerProductIds=[],
    ({rest})=>rest.menu.menu.offerProductIds=[category],
    ({rest})=>rest.menu.menu.offerProductIds.push(item),
    ({product})=>product.hasVariablePrice=true,
    ({product})=>product.variations[0].restrictions=['premium'],
    ({product})=>product.variations[0].type='Small',
    ({product})=>product.variations[0].id=category,
    ({product})=>product.variations[0].dealOnly=true,
    ({product})=>product.variations[0].basePrice=12,
    ({product})=>product.variations.push(product.variations[0])
  ]) assert.equal(current(discountedPage(mutate)),null,String(mutate));
  for (const [from,to] of [
    ['>−40 %<','>−30 %<'], ['>−40 %<','>bis zu 40 %<'], ['>−40 %<','>−40 % nur für Mitglieder<'],
    ['<del>','<del hidden>'],['<del>','<del>11,00 €</del><del>'],['>9,90 €<','>8,90 €<'],
    ['>9,90 €<','>ab 9,90 €<'], ['>9,90 €<','>9,90 $<'], ['>9,90 €<','>9,90 € pro Person<'],
    ['data-qa="item-discount"','data-qa="item-discount" aria-hidden="true"'],
    ['</h2>','</h2>Nur nach 17 Uhr'], ['</main>','<span>50 % mit Lieferando+</span></main>'],
    ['</main>','<span>30 % Rabatt</span></main>'], ['item-discount','another-item'],
    ['>mit Putensalami<','>außer an Feiertagen<']
  ]) assert.equal(current(discountedPage().replace(from,to)),null,to);
  for(const copy of ['mit veganer Salami','mit Salami und Mais','mit Meeresfrüchten','nur für Mitglieder'])
    assert.equal(current(discountedPage().replaceAll('mit Putensalami',copy)),null,copy);
  assert.equal(current(discountedPage().replaceAll('Pizza Salami','Pizza Marinara')),null);
  assert.equal(current(discountedPage().replaceAll('Pizza Salami','Schnitzel Bowl Menü mit Pommes')),null);
});

test('same GET yields the original advisory menu data and a transient exact price pair, no new requests',async t=>{
  const last=globalThis.fetch;
  t.after(()=>{globalThis.fetch=last;});
  let calls=0, proof;
  globalThis.fetch=async (input,params)=>{
    calls++;assert.equal(input,url);assert.equal(params.method,'GET');
    return Object.defineProperty(new Response(discountedPage(),{status:200,headers:{'content-type':'text/html','date':new Date().toUTCString()}}),'url',{value:url});
  };
  await inspectDealUrlHealth(url,{observePhotoMenu(html,info) {
    const evidence = readMenuPhotoEvidence(html,info);
    assert.equal(menuPhotoSuggestion(blocked,evidence,info.now)?.key,'pizza-salami');
    proof=menuPhotoProduct(blocked,evidence,info.now);
  }});
  assert.equal(calls,1);
  assert.equal(proof?.regularPriceCents,1650);
  assert.equal(proof?.priceCents,990);
});

test('publication replay preserves the photo lock but requires the original terms and a newer identical observation',()=>{
  const deal = { ...blocked, validUntil:'2026-12-24', type:'rabatt', conditions:'Lieferung', price:9.9, originalPrice:16.5 };
  const initial = readMenuPhotoEvidence(discountedPage(),meta);
  const proof = menuPhotoProduct(deal,initial,now);
  assert.ok(proof);
  const published = { ...deal, approvalBlock:undefined, approvedAt:now.toISOString(), slackTs:'1042.94',
    imagePreparationState:undefined, photoUrl:'https://freefinder.at/assets/example.jpg',
    approvedDealImage:{status:'locked',assetKey:proof.key}, pipelineLifecycle:{manualDecision:'approved',stage:'published'} };
  assert.equal(menuPhotoProductMatches(published,proof),true);
  const prefixed = { ...published,description:'Details werden ergänzt. '+published.description };
  assert.equal(menuPhotoProductMatches(prefixed,proof),true);
  for(const description of ['Details wurden ergänzt. '+published.description,
    'Details werden ergänzt.  '+published.description,
    'Details werden ergänzt. Details werden ergänzt. '+published.description,
    'Details werden ergänzt. '+published.description.replace('40 %','30 %'),
    'Details werden ergänzt. '+published.description+' Nur mit Plus.'])
    assert.equal(menuPhotoProductMatches({...published,description},proof),false,description);
  assert.equal(menuPhotoProduct(published,initial,now,proof),null,'same cached read is not a new verification');
  const later = new Date(+now+1000);
  const observe = html => readMenuPhotoEvidence(html,{...meta,now:later,date:later.toUTCString()});
  const fresh = observe(discountedPage());
  assert.equal(menuPhotoProduct(prefixed,fresh,later,proof)?.binding,proof.binding);
  const rotatedId = '21111111-2222-3333-4444-000000000003';
  const rotated = observe(discountedPage().replaceAll(item,rotatedId));
  assert.equal(menuPhotoProduct(published,rotated,later,proof)?.binding,proof.binding);
  assert.notEqual(menuPhotoProduct(published,rotated,later,proof)?.receipt,proof.receipt);
  assert.equal(menuPhotoProduct(published,fresh,later,proof)?.binding,proof.binding);
  const stale = observe(discountedPage(({product})=>product.variations[0].basePrice=11)
    .replace('16,50 €','11,00 €').replace('9,90 €','6,60 €'));
  assert.equal(menuPhotoProduct(published,stale,later,proof),null);
  const changed = [
    discountedPage().replaceAll('mit Putensalami','mit Rindersalami'),
    discountedPage().replace('9,90 €','11,55 €').replace('−40 %','−30 %'),
    discountedPage(({group})=>group.description='nur am Montag'),
    discountedPage(({product})=>product.eligibility='member'),
    discountedPage(({product})=>product.variations[0].discountedPrice=7.30),
    discountedPage(({rest})=>rest.menu.menu.discounts=[{memberOnly:true}]),
    discountedPage(({rest})=>rest.restaurantPromotions.eligibility={personalized:true}),
    discountedPage().replace('</main>','<p>Gültig bis gestern</p></main>'),
    discountedPage().replaceAll('3456','7890'),
  ];
  for (const html of changed) assert.equal(menuPhotoProduct(published,observe(html),later,proof),null);
  for(const delta of [{conditions:'nur mit App'},{type:'gratis'},{price:9.4},{originalPrice:15},
    {discount:'30%'},{expires:'2026-12-27'}, {validFrom:'2026-12-01'}, {validUntil:'2026-12-28'},
    {couponCode:'NEU'},{minimumOrder:12}, {memberOnly:true},{terms:'nur am Montag'}]){
    assert.equal(menuPhotoProductMatches({...published,...delta},proof),false,JSON.stringify(delta));
    assert.equal(menuPhotoProduct({...published,...delta},fresh,later,proof),null,JSON.stringify(delta));
  }
});

test('from-price and multiple-price claims require confirmation by the full matching category',()=>{
  const second='11111111-2222-3333-4444-000000000003';
  const html=discountedPage(({rest,product,group})=>{
    group.itemIds.push(second);
    rest.menu.menu.offerProductIds.push(second);
    rest.cdn.items[second]={...product,id:second,name:'Pizza Margherita',description:'mit Käse',
      variations:[{...product.variations[0],id:second}]};
  }).replace(/<li data-item-id[\s\S]*?<\/li>/,row=>row+row.replace(item,second)
    .replace('Pizza Salami','Pizza Margherita').replace('mit Putensalami','mit Käse'));
  for(const tail of ['; im Super-Deals-Bereich sind rabattierte Artikel ab 9,90 € ausgewiesen',
    '; mehrere Super-Deal-Gerichte sind z. B. mit 9,90 € statt 16,50 € ausgewiesen']){
    const deal={...blocked,title:blocked.title+tail,description:'40 % Rabatt auf ausgewählte Produkte'+tail+' – '+blocked.distance};
    assert.equal(current(html,deal)?.product,'Pizza Salami');
    assert.equal(current(html.replace('−40 %','−20 %'),deal),null);
    assert.equal(current(html.replace('9,90 €','9,40 €'),deal),null);
  }
});

import { prepareSlackImageDeals,buildPendingDealMessage } from '../scraper/slack-notify.js';
import { dealImagePreviewBlock } from '../scraper/deal-image-pilot.js';

test('approved card must revalidate the exact observed menu item at the same price without extra GETs',async t=>{
  const old=process.env.FREEFINDER_DEAL_IMAGE_PILOT;
  process.env.FREEFINDER_DEAL_IMAGE_PILOT='1';
  const last=globalThis.fetch;
  t.after(()=>{globalThis.fetch=last;if(old===undefined)delete process.env.FREEFINDER_DEAL_IMAGE_PILOT;else process.env.FREEFINDER_DEAL_IMAGE_PILOT=old;});
  let calls=0;
  let html=discountedPage();
  const clock=new Date(Date.now()-10000);
  const observed=readMenuPhotoEvidence(html,{...meta,now:clock,date:clock.toUTCString()});
  const candidate={...blocked,slackTs:'',pipelineLifecycle:{},sourcePublishedAt:clock.toISOString()};
  const prepared=await prepareSlackImageDeals([candidate],{photoMenus:new Map([[url,observed]]),checkPreview:async()=>true});
  assert.equal(prepared.ready.length,1);
  const draft=prepared.ready[0];
  assert.equal(draft.pendingDealImage.selectionVersion,10);
  assert.equal(draft.pendingDealImage.key,'pizza-salami');
  assert.match(buildPendingDealMessage(draft,1),/Pizza Salami/);
  const delivered={...draft,slackTs:blocked.slackTs,pipelineLifecycle:blocked.pipelineLifecycle,
    pendingDealImage:{...draft.pendingDealImage,slackMessageTs:blocked.slackTs}};
  assert.ok(dealImagePreviewBlock(delivered));
  assert.equal(dealImagePreviewBlock({...delivered,description:'20 % auf ausgewählte Produkte'}),null);
  globalThis.fetch=async (input,params)=>{
    calls++;assert.equal(input,url);assert.equal(params.method,'GET');
    return Object.defineProperty(new Response(html,{status:200,headers:{'content-type':'text/html','date':new Date().toUTCString()}}),'url',{value:url});
  };
  const verify=()=>validateApprovalCandidates([structuredClone(delivered)],{requireMap:false,existingDeals:[]});
  const accepted=await verify();
  assert.equal(accepted.allowedDeals.length,1,JSON.stringify(accepted.results[0].decision.reasons));
  assert.notEqual(accepted.allowedDeals[0].pendingDealImage.productProof.receipt,draft.pendingDealImage.productProof.receipt);
  assert.equal(calls,1);
  html=page();
  const held=await verify();
  assert.equal(held.allowedDeals.length,0);
  assert.ok(held.results[0].decision.reasons.some(r=>r.includes('Gericht und Aktionspreis')));
  assert.equal(calls,2);
});

import { currentMenuPrices } from '../scraper/menu-photo-evidence.js';
import { reviewedPhotoHash } from '../scraper/deal-image-subject.js';

test('approved selection summary requires both exact discounts on this branch and the same reviewed preview',async t=>{
  const second='11111111-2222-3333-4444-000000000003';
  let html=discountedPage(({group,rest,product})=>{
    group.itemIds.push(second);
    rest.menu.menu.offerProductIds.push(second);
    product.name='Cappuccino';
    product.description='';
    const extra=structuredClone(product);
    extra.name='Melange';extra.id=second;extra.variations[0].id=second;
    rest.cdn.items[second]=extra;
  }).replace('>Pizza Salami</span>','>Cappuccino</span>').replace('<span>mit Putensalami</span>','');
  html=html.replace(/<li data-item-id=.*?<\/li>/s,itemHtml=>itemHtml+itemHtml.replace(item,second).replace('Cappuccino','Melange'));
  const current= new Date(), at=n=>new Date(+current-n).toISOString();
  const prices=['Cappuccino','Melange'].map(product=>({product,priceCents:990,regularPriceCents:1650,percent:40}));
  const title='40 % auf ausgewählte Produkte, z. B. Cappuccino 9,90 € statt 16,50 € sowie Melange 9,90 € statt 16,50 €';
  const d={...blocked,title,description:title+' – '+blocked.distance,originSource:'Firecrawl Gastro #2',
    sourcePublishedAt:at(30000),imagePreparationState:undefined,slackThreadTs:'1234.97',
    pipelineLifecycle:{manualDecision:'approved',stage:'manually-approved',manualDecisionUser:'test',manualDecisionAt:at(5000)}};
  const sha='1'.repeat(64);
  d.pendingDealImage={version:2,sourceKind:'owned-catalog',kind:'editorial-illustration',catalogVersion:2,selectionVersion:4,
    key:'coffee',offerId:d.id,sourceURL:url,slackMessageTs:d.slackTs,sha256:sha,preparedAt:at(20000),sentAt:at(10000),
    previewURL:'https://freefinder.at/assets/deal-image-pilot/coffee-'+sha+'.jpg',subjectHash:reviewedPhotoHash(d,'coffee',{selectionVersion:4})};
  const e=readMenuPhotoEvidence(html,meta);
  const check=(input,expected=prices,record=e)=>currentMenuPrices(input,record,expected,now,now);
  assert.ok(check(d));
  assert.equal(check(d,prices,structuredClone(e)),false);
  assert.equal(check({...d,distance:'Teststraße 3, 1120 Wien'}),false);
  for(const key of ['regularPriceCents','priceCents','percent','product'])
    assert.equal(check(d,[prices[0],{...prices[1],[key]:'changed'}]),false);
  let count=0;
  t.mock.method(globalThis,'fetch',async input=>{
    count++;
    assert.equal(input,url);
    return Object.defineProperty(new Response(html,{status:200,headers:{'content-type':'text/html','date':new Date().toUTCString()}}),'url',{value:url});
  });
  const approve=async draft=>validateApprovalCandidates([draft],{requireMap:false,existingDeals:[]});
  const result=await approve(d);
  assert.equal(result.allowedDeals.length,1,JSON.stringify(result.results[0].decision.reasons));
  const [accepted]=result.allowedDeals;
  assert.equal(accepted.title,'40 % auf ausgewählte Produkte wie Cappuccino');
  assert.equal(accepted.description,d.description);
  assert.equal(accepted.slackTs,d.slackTs);
  assert.deepEqual(accepted.pendingDealImage,d.pendingDealImage);
  assert.equal((await approve({...d,pendingDealImage:{...d.pendingDealImage,subjectHash:'0'.repeat(64)}})).allowedDeals.length,0);
  assert.equal((await approve({...d,minimumOrder:30})).allowedDeals.length,0);
  html=html.replace('9,90 €','8,90 €');
  assert.equal((await approve(accepted)).allowedDeals.length,0,'old title is not reusable proof');
  assert.equal(count,4);
});
