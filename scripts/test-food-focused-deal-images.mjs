import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {dealImageAssetKey,unlabelledDealImageAssetKey,foodFocusedDealImageAssetKey,
  productFocusedDealImageAssetKey,dealImageSubjectHash,dealImageAssetKeyForSelection} from '../scraper/deal-image-subject.js';
import {readUnlabelledCatalogPhoto} from '../scraper/owned-catalog-photos.js';
import {prepareDealImagePreview,prepareApprovedDealImage,dealImagePreviewBlock} from '../scraper/deal-image-pilot.js';
import {requiresUnlabelledPhotoReview} from '../scraper/deal-image-review-policy.js';
import {photoSubjectHash,normalizeApprovedDealImage} from './deal-photo-contract.mjs';
import {readBoundPhotoSnapshot} from './original-deal-photo.mjs';
import {validateOriginalDealPhotos} from './validate-original-deal-photos.mjs';
import {refreshPendingDealPhoto} from './refresh-pending-deal-photo.mjs';

const repository=fileURLToPath(new URL('../',import.meta.url));
const now=new Date('2026-12-01T14:45:00Z');
const pizza={id:'food-focused-pizza',title:'Pizza um 13 € im Bistro',description:'Zu jeder Pizza gibt es Milchreis und ein Getränk gratis.',
  brand:'Fixture Bistro',category:'essen',type:'rabatt',url:'https://merchant.example/pizza',order:1};
const wings={...pizza,id:'food-focused-wings',title:'Gratis 6er Hot Wings bei Hendl',description:'Startbonus: sechs Hot Wings. Später gibt es auch ein Burger-Menü.'};

async function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'food-focused-photo-'));
  const prior=process.env.FREEFINDER_GENERATED_DEAL_PHOTOS;
  process.env.FREEFINDER_GENERATED_DEAL_PHOTOS='0';
  t.after(()=>{
    if(prior===undefined)delete process.env.FREEFINDER_GENERATED_DEAL_PHOTOS;else process.env.FREEFINDER_GENERATED_DEAL_PHOTOS=prior;
    fs.rmSync(root,{recursive:true,force:true});
  });
  for(const name of ['docs/assets/deal-image-pilot/catalog.json','docs/assets/deal-image-pilot/catalog-unlabelled.json','docs/assets/blog/photos/sources.json']) {
    fs.mkdirSync(path.dirname(path.join(root,name)),{recursive:true});fs.copyFileSync(path.join(repository,name),path.join(root,name));
  }
  const legacy=JSON.parse(fs.readFileSync(path.join(repository,'docs/assets/deal-image-pilot/catalog.json')));
  for(const key of ['pizza','pizza-alternative','restaurant','hot-wings','coffee','salmon-maki','children-winter-boots','mcflurry-tree-ornament']) {
    const asset=readUnlabelledCatalogPhoto(repository,key);assert(asset,key);
    for(const name of [`docs/assets/blog/photos/${key}.jpg`,`docs/assets/deal-image-pilot/${asset.file}`,
      ...(legacy.assets[key]?[`docs/assets/deal-image-pilot/${legacy.assets[key].file}`]:[])]) {
      fs.copyFileSync(path.join(repository,name),path.join(root,name));
    }
  }
  return root;
}
const staged=(root,deal=pizza,options={})=>prepareDealImagePreview(deal,{root,now,enabled:true,selectionVersion:3,checkPreview:async()=>true,...options});
function checked(deal,ts='1796136300.000001') {return {...deal,slackTs:ts,slackThreadTs:'1796136200.000001',
  pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved'},pendingDealImage:{...deal.pendingDealImage,slackMessageTs:ts,sentAt:now.toISOString()}};}
function legacyPreview(root,deal=pizza) {
  const key=unlabelledDealImageAssetKey(deal),asset=readUnlabelledCatalogPhoto(root,key);
  return {...deal,imageApprovalRequired:true,pendingDealImage:{version:2,catalogVersion:2,key,sha256:asset.sha256,
    previewURL:asset.previewURL,sourceKind:'owned-catalog',kind:'editorial-illustration',offerId:deal.id,sourceURL:deal.url,
    subjectHash:dealImageSubjectHash(deal,key),preparedAt:now.toISOString()}};
}

test('new product selection fixes all three reported subjects without changing historical selectors',()=>{
  const generalPizza={...pizza,title:'Pizza geht immer <3',description:'Gutscheine gibt es direkt im Lokal.'};
  for(const row of [pizza,generalPizza,wings]) {
    assert.equal(dealImageAssetKey(row),'restaurant');assert.equal(unlabelledDealImageAssetKey(row),'restaurant');
    const expected=createHash('sha256').update(JSON.stringify(['approved-photo-product-v2',row.id,row.url,row.brand,row.category,'restaurant'])).digest('hex');
    assert.equal(dealImageSubjectHash(row,'restaurant'),expected,'historic hashes remain byte-identical');
  }
  assert.equal(foodFocusedDealImageAssetKey(pizza),'pizza-alternative');
  assert.equal(foodFocusedDealImageAssetKey(generalPizza),'pizza-alternative');
  assert.equal(foodFocusedDealImageAssetKey(wings),'hot-wings','the free wings win over later burger menu copy');
  assert.equal(foodFocusedDealImageAssetKey({...pizza,title:'Gratis Pizza Margherita'}),'pizza');
  for(const title of ['Vegane Hot Wings gratis','Vegane Pizza gratis','Gratis Fischburger','Gratis Matcha',
    'Pizza Salami','Pizza Thunfisch','Pizza Diavola','Chicken Wings ohne Panade (6 Stück)',
    '7 Chicken Wings','Chicken Wings 7 Stück','Gratis Donut','Gratis-Popcorn für Hotelgäste',
    'Gratis Pepsi','Goodie-Bag bei McDonald’s','McFlurry-Baumschmuck gratis','40 % auf ausgewählte Produkte']) {
    const row={...pizza,title};
    assert.equal(foodFocusedDealImageAssetKey(row),unlabelledDealImageAssetKey(row),'unsupported specifics keep the historical policy: '+title);
  }
  for(const description of ['Die Pizza ist vegan.','Hot Wings, ohne Panade.','Grilled chicken wings.']) {
    const row={...(description.includes('Pizza')?pizza:wings),description};
    assert.equal(foodFocusedDealImageAssetKey(row),unlabelledDealImageAssetKey(row),'description restrictions prevent a new wrong-food image');
  }
  assert.equal(foodFocusedDealImageAssetKey({...pizza,title:'Krapfengenuss beim Bäcker'}),'krapfen');
  assert.equal(foodFocusedDealImageAssetKey({...pizza,title:'1+1 Döneraktion'}),'kebab');
  assert.equal(foodFocusedDealImageAssetKey({...pizza,title:'Vegane Döneraktion'}),'vegetable-kebab');
  assert.equal(foodFocusedDealImageAssetKey({...pizza,title:'Unbegrenztes Mittagsbuffet um 7 €'}),'restaurant-buffet');
  assert.equal(foodFocusedDealImageAssetKey({...pizza,title:'Frisch gekochtes Essen auf Spendenbasis'}),'restaurant');
  assert.equal(foodFocusedDealImageAssetKey({...pizza,title:'only.pizza.vienna: Jetzt anrufen oder vorbei kommen!'}),'restaurant','an account name is not the offered food');
  assert.equal(dealImageAssetKeyForSelection(pizza,{catalogVersion:2}),'restaurant');
  assert.equal(dealImageAssetKeyForSelection(pizza,{catalogVersion:2,selectionVersion:3}),'pizza-alternative');
  assert.equal(dealImageAssetKeyForSelection(pizza,{catalogVersion:1,selectionVersion:3}),'');
  assert.equal(dealImageAssetKeyForSelection(pizza,{catalogVersion:2,selectionVersion:99}),'');
});

test('new approved photos keep the exact reviewed bytes and versioned subject after copy enrichment',async t=>{
  const root=await fixture(t);let requests=0;const oldFetch=globalThis.fetch;
  globalThis.fetch=async()=>{requests++;throw Error('Network forbidden');};t.after(()=>globalThis.fetch=oldFetch);
  for(const [deal,key] of [[pizza,'pizza-alternative'],[wings,'hot-wings']]) {
    const queue=await staged(root,deal);assert.equal(queue.pendingDealImage.key,key);
    assert.equal(queue.pendingDealImage.selectionVersion,3);assert.equal(queue.pendingDealImage.catalogVersion,2);
    assert(dealImagePreviewBlock(queue,{enabled:true,now}));
    const live=await prepareApprovedDealImage(checked(queue),{root,now,enabled:true});assert(live.photoUrl);
    assert.equal(normalizeApprovedDealImage(live.approvedDealImage,live.id,live.photoUrl).selectionVersion,3);
    const bound=readBoundPhotoSnapshot(live,{root});assert.equal(bound.review.ownedCatalog.selectionVersion,3);
    assert.equal(bound.review.sha256,queue.pendingDealImage.sha256);
    assert.deepEqual(bound.bytes,readUnlabelledCatalogPhoto(root,key).bytes);
    assert.equal(photoSubjectHash({...live,description:'Zusätzliche Bedingungen und Adresse.'}),photoSubjectHash(live));
    assert.notEqual(photoSubjectHash({...live,title:'Gratis Kaffee'}),photoSubjectHash(live));
    assert.equal((await validateOriginalDealPhotos([live],{root,previousDeals:[live]})).errors,0);
    assert.equal((await validateOriginalDealPhotos([{...live,approvedDealImage:{...live.approvedDealImage,selectionVersion:undefined}}],
      {root,previousDeals:[live]})).errors,1,'policy metadata is immutable with the approved lock');
    assert.equal(normalizeApprovedDealImage({...live.approvedDealImage,selectionVersion:99},live.id,live.photoUrl),null);
  }
  assert.equal(requests,0);
});

test('legacy approved catalogue photographs remain valid and are never silently migrated',async t=>{
  const root=await fixture(t);const old=checked(legacyPreview(root));
  delete process.env.FREEFINDER_GENERATED_DEAL_PHOTOS;
  const live=await prepareApprovedDealImage(old,{root,now,enabled:true});assert(live.photoUrl);
  process.env.FREEFINDER_GENERATED_DEAL_PHOTOS='0';
  assert.equal(live.approvedDealImage.selectionVersion,undefined);
  assert.equal(readBoundPhotoSnapshot(live,{root}).review.ownedCatalog.selectionVersion,undefined);
  const preserved=await staged(root,live,{checkPreview:()=>assert.fail('never re-stage a locked photo')});
  assert.deepEqual(preserved,live);
  assert.equal(requiresUnlabelledPhotoReview(live),false);
  assert.equal((await validateOriginalDealPhotos([live],{root,previousDeals:[live]})).errors,0);
});

test('selection-policy receipt substitution is rejected',async t=>{
  const root=await fixture(t),live=await prepareApprovedDealImage(checked(await staged(root)),{root,now,enabled:true});
  const file=path.join(root,'reviews/deal-photos',path.basename(live.photoUrl)+'.json');const receipt=JSON.parse(fs.readFileSync(file));
  delete receipt.ownedCatalog.selectionVersion;fs.writeFileSync(file,JSON.stringify(receipt));
  assert.throws(()=>readBoundPhotoSnapshot(live,{root}),/selection-policy-mismatch/);
});

test('an old checked table preview requires a fresh food card and never transfers its approval',async t=>{
  const root=await fixture(t),old=checked(legacyPreview(root));let posts=0,modelCalls=0;
  assert(requiresUnlabelledPhotoReview(old));assert(dealImagePreviewBlock(old,{enabled:true,now}));
  assert.equal((await prepareApprovedDealImage(old,{root,now,enabled:true})).photoUrl,undefined);
  const request=async(url,options={})=>{
    const target=new URL(url);
    if(target.hostname==='freefinder.at') {
      const bytes=fs.readFileSync(path.join(root,'docs',target.pathname));
      return new Response(bytes,{headers:{'content-type':'image/jpeg','content-length':String(bytes.length)}});
    }
    if(target.hostname!=='slack.com'){modelCalls++;assert.fail('Only verified asset GET and Slack transport allowed');}
    if(target.pathname.endsWith('/chat.update'))return Response.json({ok:true});
    if(target.pathname.endsWith('/chat.postMessage')){posts++;return Response.json({ok:true,ts:'1796136400.000001'});}
    assert.fail('Unexpected transport request');
  };
  const result=await refreshPendingDealPhoto(old,{root,now,request,token:'offline-token',channel:'offline-channel'});
  assert.equal(result.status,'refreshed');assert.equal(result.deal.pendingDealImage.selectionVersion,4);
  assert.equal(result.deal.pendingDealImage.key,'pizza-alternative');assert.notEqual(result.deal.slackTs,old.slackTs);
  assert.equal(result.deal.pipelineLifecycle.manualDecision,'');assert.equal(result.deal.approvedAt,undefined);
  assert.equal(result.deal.pendingDealImage.supersedesSlackMessageTs,old.slackTs);
  assert.equal((await prepareApprovedDealImage(result.deal,{root,now,enabled:true})).photoUrl,undefined);
  assert.equal((await refreshPendingDealPhoto(result.deal,{root,now,request:()=>assert.fail('No repost on retry')})).status,'unchanged');
  assert.equal(posts,1);assert.equal(modelCalls,0);
});

test('v4 selects the offered product from truncated captions and refuses unrelated replacement scenes',()=>{
  const dcip={...pizza,title:'Fresh out of the oven and officially in Vienna: our 1+1 take-away special. Order any Neapolitan',
    description:'Order any Neapolitan pizza for pick-up and get a second pizza of equal or lesser value free.'};
  assert.equal(productFocusedDealImageAssetKey(dcip),'pizza-alternative');
  assert.equal(productFocusedDealImageAssetKey({...dcip,title:'1+1 bei DCIP Bistro'}),'pizza-alternative');
  assert.equal(productFocusedDealImageAssetKey({...pizza,title:'1+1 Lachsmaki (6 Stück oder 12 Stück)',description:'Auch Crispy Salmon Rolle -20% und Chili Chicken.'}),'salmon-maki');
  assert.equal(productFocusedDealImageAssetKey({...pizza,title:'KINDERSTIEFEL FÜR NUR 10 EUR!',category:'shopping'}),'children-winter-boots');
  for(const row of [
    {...dcip,title:'1+1 Getränke'},
    {...dcip,title:'only.pizza.vienna: Heute sparen!',description:'Pizza auch auf der Speisekarte.'},
    {...dcip,description:'1+1 Pizza Salami'},
    {...pizza,title:'Gratis 12 Stück Lachsmaki',description:''},
    {...pizza,title:'Vegane Lachsmaki',description:''},
    {...pizza,title:'Lachsmaki mit Avocado',description:''},
    {...pizza,title:'Gratis Matcha'},
    {...pizza,title:'40% auf alles',category:'shopping'},
    {...pizza,title:'Gratis Schuhe',category:'shopping'},
    {...pizza,title:'Kinder-Reitstiefel',category:'shopping'},
  ]) assert.equal(productFocusedDealImageAssetKey(row),'',row.title);
  assert.equal(productFocusedDealImageAssetKey({...pizza,title:'Gratis Kaffee'}),'coffee');
  assert.equal(dealImageAssetKeyForSelection(dcip,{catalogVersion:2,selectionVersion:3}),'restaurant');
  assert.equal(dealImageAssetKeyForSelection(dcip,{catalogVersion:2,selectionVersion:4}),'pizza-alternative');
});

test('v4 missing product holds only the photograph and old deliveries remain untouched',async t=>{
  const root=await fixture(t),deal={...pizza,title:'Gratis Matcha'};
  const next=await prepareDealImagePreview(deal,{root,now,enabled:true,checkPreview:()=>assert.fail('no generic asset request')});
  assert.equal(next.imageApprovalRequired,true);
  assert.equal(next.imagePreparationState,'product-image-missing');assert.equal(next.pendingDealImage,undefined);
  assert.equal(dealImagePreviewBlock(next,{enabled:true,now}),null);
  const delivered=checked(legacyPreview(root,deal));
  assert.deepEqual(await prepareDealImagePreview(delivered,{root,now,enabled:true}),delivered);
  assert.equal(requiresUnlabelledPhotoReview(delivered),true,'old generic scene cannot gain a new app approval');
  assert.equal((await prepareApprovedDealImage(delivered,{root,now,enabled:true})).photoUrl,undefined);
  const held=await refreshPendingDealPhoto(delivered,{root,now,token:'offline-token',channel:'offline-channel',
    request:()=>assert.fail('no replacement image exists; no requests or reposts')});
  assert.equal(held.status,'deferred');assert.equal(held.reason,'product-image-missing');
  assert.equal(held.deal.slackTs,delivered.slackTs);
});

test('only an explicitly titled McFlurry ornament replaces an otherwise missing product image',()=>{
  const raw={...pizza,brand:"McDonald's",description:'Mit dem Coupon zum großen Klassiker McMenü.'};
  for(const title of ['McFlurry-Baumschmuck gratis zum großen Klassiker McMenü','Gratis McFlurry Baumschmuck','McFlurry‑Baumschmuck mit App-Coupon']) {
    const deal={...raw,title};
    assert.equal(productFocusedDealImageAssetKey(deal),'mcflurry-tree-ornament');
    assert.equal(foodFocusedDealImageAssetKey(deal),'restaurant');
    assert.equal(unlabelledDealImageAssetKey(deal),'restaurant');
  }
  for(const title of ['McFlurry gratis','Baumschmuck gratis','Gratis Eis zum McMenü']) {
    assert.equal(productFocusedDealImageAssetKey({...raw,title,description:'Auch McFlurry-Baumschmuck im Angebot.'}),'');
  }
  assert.equal(productFocusedDealImageAssetKey({...raw,title:'Burger zum McFlurry-Baumschmuck'}),'burger');
});

test('v4 new product photos require their own approval and preserve exact bytes through publication',async t=>{
  const root=await fixture(t);
  for(const [title,category,key] of [['1+1 Lachsmaki (6 Stück oder 12 Stück)','essen','salmon-maki'],
    ['Kinderstiefel für 10 EUR','shopping','children-winter-boots'],
    ['McFlurry-Baumschmuck gratis zum großen Klassiker McMenü','essen','mcflurry-tree-ornament']]) {
    const raw={...pizza,id:key,title,category,description:''};
    const preview=await staged(root,raw,{selectionVersion:4});
    assert.equal(preview.pendingDealImage.key,key);assert.equal(preview.pendingDealImage.selectionVersion,4);
    assert.equal((await prepareApprovedDealImage(preview,{root,now,enabled:true})).photoUrl,undefined);
    const live=await prepareApprovedDealImage(checked(preview),{root,now,enabled:true});assert(live.photoUrl);
    const bound=readBoundPhotoSnapshot(live,{root});assert.equal(bound.review.ownedCatalog.selectionVersion,4);
    assert.deepEqual(bound.bytes,readUnlabelledCatalogPhoto(root,key).bytes);
    assert.equal((await validateOriginalDealPhotos([live],{root,previousDeals:[live]})).errors,0);
    assert.equal(requiresUnlabelledPhotoReview(live),false);
    assert.deepEqual(await prepareDealImagePreview(live,{root,now,enabled:true}),live);
  }
});
