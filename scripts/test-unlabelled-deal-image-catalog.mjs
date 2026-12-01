import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readUnlabelledCatalogPhoto,UNLABELLED_CATALOG_PATH} from '../scraper/owned-catalog-photos.js';
import {ALL_DEAL_IMAGE_ASSETS,dealImageAssetKey,unlabelledDealImageAssetKey} from '../scraper/deal-image-subject.js';
import {prepareDealImagePreview,prepareApprovedDealImage,dealImagePreviewBlock} from '../scraper/deal-image-pilot.js';
import {inspectBoundOriginalPhoto,prepareOriginalPhoto,writePreparedOriginalPhoto} from './original-deal-photo.mjs';
import {photoDigest,photoSubjectHash,normalizeApprovedDealImage} from './deal-photo-contract.mjs';

const repository=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const now=new Date('2026-11-30T22:00:00Z');
const base={id:'unlabelled-owned-fixture',title:'Gratis Kaffee',description:'Eine Tasse Kaffee gratis.',
  brand:'Café Fixture',category:'kaffee',url:'https://merchant.example/kaffee'};
async function fixture(fn) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'unlabelled-photos-'));
  const oldFlag=process.env.FREEFINDER_GENERATED_DEAL_PHOTOS;
  process.env.FREEFINDER_GENERATED_DEAL_PHOTOS='0';
  try {
    for (const dir of ['docs/assets/deal-image-pilot','docs/assets/blog/photos']) {
      fs.mkdirSync(path.dirname(path.join(root,dir)),{recursive:true});
      fs.cpSync(path.join(repository,dir),path.join(root,dir),{recursive:true});
    }
    return await fn(root);
  } finally {
    if(oldFlag===undefined)delete process.env.FREEFINDER_GENERATED_DEAL_PHOTOS;else process.env.FREEFINDER_GENERATED_DEAL_PHOTOS=oldFlag;
    fs.rmSync(root,{recursive:true,force:true});
  }
}
const stage=(root,deal=base,options={})=>prepareDealImagePreview(structuredClone(deal),{root,now,enabled:true,checkPreview:async()=>true,...options});
function approve(row) {return {...row,slackTs:'1796076000.123456',pipelineLifecycle:{manualDecision:'approved'},
  pendingDealImage:{...row.pendingDealImage,slackMessageTs:'1796076000.123456',sentAt:now.toISOString()}};}

test('all new catalogue files are the original unlabelled library JPEGs, not re-rendered or regenerated',()=>{
  const catalog=JSON.parse(fs.readFileSync(path.join(repository,UNLABELLED_CATALOG_PATH)));
  assert.equal(catalog.version,2);
  assert.equal(Object.keys(catalog.assets).length,ALL_DEAL_IMAGE_ASSETS.length);
  for(const entry of ALL_DEAL_IMAGE_ASSETS) {
    const asset=readUnlabelledCatalogPhoto(repository,entry.key);
    assert.ok(asset,entry.key);
    assert.equal(asset.overlays,false);
    assert.equal(asset.label,undefined);
    assert.equal(asset.labelBounds,undefined);
    assert.deepEqual(asset.bytes,fs.readFileSync(path.join(repository,'docs/assets/blog/photos',entry.key+'.jpg')));
    assert.equal(photoDigest(asset.bytes),asset.sourceSha256);
  }
});

test('new Slack approval publishes the exact unlabelled preview without any image API request',()=>fixture(async root=>{
  const originalFetch=globalThis.fetch,oldKey=process.env.OPENAI_API_KEY;
  let requests=0;
  globalThis.fetch=async()=>{requests++;throw Error('No external API request permitted');};
  process.env.OPENAI_API_KEY='offline-not-a-real-key';
  try {
    const queued=await stage(root);
    assert.equal(queued.pendingDealImage.catalogVersion,2);
    const published=await prepareApprovedDealImage(approve(queued),{root,now,enabled:true});
    assert.ok(published.photoUrl);
    assert.equal(published.approvedDealImage.catalogVersion,2);
    assert.equal(normalizeApprovedDealImage(published.approvedDealImage,published.id,published.photoUrl).catalogVersion,2);
    const bound=await inspectBoundOriginalPhoto(published,{root});
    assert.equal(bound.review.renderedDisclosure,undefined);
    assert.equal(bound.review.ownedCatalog.version,2);
    assert.equal(bound.review.showsActualProduct,false);
    assert.equal(bound.review.sha256,queued.pendingDealImage.sha256);
    assert.deepEqual(bound.bytes,fs.readFileSync(path.join(root,'docs/assets/deal-image-pilot',path.basename(queued.pendingDealImage.previewURL))));
    assert.equal(requests,0);
    const edited={...published,title:'Kaffee gratis mit Gutschein',description:'Eine Tasse Kaffee. Details wurden ergänzt.'};
    assert.equal(photoSubjectHash(edited),photoSubjectHash(published),'copy enrichment keeps the approved motif');
    assert.notEqual(photoSubjectHash({...published,title:'Gratis Döner'}),photoSubjectHash(published),'a different product does not inherit approval');
  } finally {
    globalThis.fetch=originalFetch;
    if(oldKey===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=oldKey;
  }
}));

test('a previously sent labelled preview remains unchanged and still publishes with its original receipt',()=>fixture(async root=>{
  // Historical receipts remain valid outside the explicit normal-workflow
  // unlabelled policy; that policy separately requests a fresh photo approval.
  delete process.env.FREEFINDER_GENERATED_DEAL_PHOTOS;
  const legacy=await stage(root,base,{catalogVersion:1}),sent=approve(legacy);
  const originalBlock=dealImagePreviewBlock(sent,{enabled:true,now});
  const result=await stage(root,sent,{checkPreview:async()=>assert.fail('never replace a sent preview')});
  assert.deepEqual(result,sent);
  assert.deepEqual(dealImagePreviewBlock(result,{enabled:true,now}),originalBlock);
  const current=await stage(root);
  assert.notEqual(current.pendingDealImage.sha256,legacy.pendingDealImage.sha256);
  const published=await prepareApprovedDealImage(sent,{root,now,enabled:true});
  const bound=await inspectBoundOriginalPhoto(published,{root});
  assert.equal(bound.review.renderedDisclosure.label,'Symbolbild');
  assert.equal(bound.review.sha256,legacy.pendingDealImage.sha256);
  assert.equal(bound.review.ownedCatalog,undefined);
}));

test('existing reviewed merchant photos retain their legacy key even when the new catalogue would select another motif',()=>fixture(async root=>{
  const cases=[
    {...base,id:'existing-flight-photo',title:'Hin & zurück nach Bari ab €37.18',brand:'Ryanair',category:'reisen',
      description:'Roundtrip Wien nach Bari.',flight:{destination:{airportCode:'BRI'},outbound:{departureDate:'2027-01-15'}}},
    {...base,id:'existing-buffet-photo',title:'1+1 Getränk bei Zushi Market',brand:'Zushi Market',category:'essen',
      description:'Eine Person zahlt, die zweite isst und trinkt gratis. Gilt für unser All You Can Eat & Drink Buffet.'},
  ];
  for(const deal of cases) {
    const bytes=readUnlabelledCatalogPhoto(root,unlabelledDealImageAssetKey(deal)).bytes;
    const prepared=await prepareOriginalPhoto(deal,{dealId:deal.id,sourceURL:'https://merchant.example/photo.jpg',
      rights:'merchant-permission',rightsEvidence:'Offline fixture permission only.',reviewedBy:'Offline fixture',
      kind:'merchant-photo',matchesOffer:true,showsActualProduct:true,cropChecked:true},bytes,now,{reuseNormalizedBytes:true});
    writePreparedOriginalPhoto(root,prepared);
    const candidate={...deal,photoUrl:prepared.review.photoUrl};
    const staged=await stage(root,candidate);
    assert.equal(staged.pendingDealImage.sourceKind,'bound-photo');
    assert.equal(staged.pendingDealImage.catalogVersion,undefined);
    assert.equal(staged.pendingDealImage.key,dealImageAssetKey(deal));
    assert.notEqual(staged.pendingDealImage.key,unlabelledDealImageAssetKey(deal));
    assert.ok(dealImagePreviewBlock(staged,{enabled:true,now}));
    const published=await prepareApprovedDealImage(approve(staged),{root,now,enabled:true});
    assert.equal(published.photoUrl,candidate.photoUrl);
    assert.equal(published.approvedDealImage.kind,'merchant-photo');
    assert.equal(published.approvedDealImage.catalogVersion,undefined);
    const bound=await inspectBoundOriginalPhoto(published,{root});
    assert.deepEqual(bound.bytes,bytes);
  }
}));

test('catalogue source or receipt substitution is rejected rather than silently selecting another image',()=>fixture(async root=>{
  const staged=await stage(root),published=await prepareApprovedDealImage(approve(staged),{root,now,enabled:true});
  const file=path.join(root,'reviews/deal-photos',path.basename(published.photoUrl)+'.json');
  const review=JSON.parse(fs.readFileSync(file));
  fs.writeFileSync(file,JSON.stringify({...review,ownedCatalog:{...review.ownedCatalog,sourceSha256:'a'.repeat(64)}}));
  await assert.rejects(inspectBoundOriginalPhoto(published,{root}),/catalog-proof-invalid/);
  fs.writeFileSync(file,JSON.stringify(review));
  const source=path.join(root,'docs/assets/blog/photos/coffee.jpg');
  fs.appendFileSync(source,'corrupt');
  assert.equal((await stage(root)).pendingDealImage,undefined);
  await assert.rejects(inspectBoundOriginalPhoto(published,{root}),/catalog-proof-invalid/);
}));

test('flight and actual buffet benefits select relevant photos without changing historical selection identities',()=>fixture(async root=>{
  const flight={...base,id:'flight-fixture',title:'Hin & zurück nach Bari ab €37.18',brand:'Ryanair',category:'reisen',
    description:'Roundtrip Wien nach Bari.',flight:{destination:{airportCode:'BRI'},outbound:{departureDate:'2027-01-15'}}};
  const buffet={...base,id:'buffet-fixture',title:'1+1 Getränk bei Zushi Market',brand:'Zushi Market',category:'essen',
    description:'Kommt zu zweit: Eine Person zahlt, die zweite isst und trinkt gratis. Gilt für unser All You Can Eat & Drink Buffet.'};
  assert.equal(dealImageAssetKey(flight),'gift');
  assert.equal(dealImageAssetKey(buffet),'restaurant');
  for(const [deal,key] of [[flight,'ibiza'],[buffet,'restaurant-buffet']]) {
    assert.equal(unlabelledDealImageAssetKey(deal),key);
    const queued=await stage(root,deal);
    assert.equal(queued.pendingDealImage.key,key);
    assert.ok(dealImagePreviewBlock(queued,{enabled:true,now}));
    const published=await prepareApprovedDealImage(approve(queued),{root,now,enabled:true});
    assert.ok(published.photoUrl);
    await inspectBoundOriginalPhoto(published,{root});
    assert.equal(photoSubjectHash({...published,title:published.title+' – Aktion',description:published.description+' Details ergänzt.'}),photoSubjectHash(published));
  }
  assert.notEqual(unlabelledDealImageAssetKey({...base,category:'essen',title:'Gratis Getränk',description:'Ein Getränk gratis zum Buffet.'}),'restaurant-buffet');
}));

test('normal image workflows keep generation disabled while explicit manual generation remains available',()=>{
  for(const name of ['daily-digest','approve-deals','pending-deal-edit','recover-community-photo-receipt']) {
    const workflow=fs.readFileSync(path.join(repository,'.github/workflows',name+'.yml'),'utf8');
    assert.match(workflow,/FREEFINDER_GENERATED_DEAL_PHOTOS: '0'/);
    assert.doesNotMatch(workflow,/FREEFINDER_GENERATED_DEAL_PHOTOS: '1'/);
  }
  const manual=fs.readFileSync(path.join(repository,'.github/workflows/generated-deal-image-audit.yml'),'utf8');
  assert.match(manual,/workflow_dispatch:/);
});
