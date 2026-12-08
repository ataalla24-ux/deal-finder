import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ownerGalleryGrant,prepareOwnerGalleryImage} from '../scraper/owner-gallery-approval.js';
import {readUnlabelledCatalogPhoto} from '../scraper/owned-catalog-photos.js';
import {inspectBoundOriginalPhoto} from './original-deal-photo.mjs';
import {loadLiveDealEditStore} from './live-deal-edits-lib.mjs';

const now = new Date('2026-12-08T19:00:00Z');
const prototype = {
  id:'g2-105k1g7', brand:'Haveli Express', url:'https://www.haveli-express.at/',
  title:'20 % auf Speisen bei Abholung', description:'Nur Speisen, keine Mittagsaktionen.',
  slackTs:'1796505349.082189',slackThreadTs:'1796505346.048339',category:'essen',
  imageApprovalRequired:true,validUntil:'2026-12-31',validity:{status:'warning'},
  pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved',manualDecisionAt:'2026-12-08T16:55:07Z',manualDecisionUser:'U0AF1SYRBQD'},
};

test('exact unchanged owner-approved text card only, no replacement of staged/locked images',()=>{
  assert.equal(ownerGalleryGrant(prototype,now).key,'indian-meal');
  for(const modification of [
    {id:'other'},{url:'https://other.example/'},{slackTs:'1796505349.082190'},{slackFormEditTs:'1796505350.000000'},
    {slackThreadTs:'1796505346.048340'},{validUntil:'2026-12-30'},{validity:{status:'blocked'}},
    {pipelineLifecycle:{...prototype.pipelineLifecycle,manualDecision:'rejected'}},
    {pipelineLifecycle:{...prototype.pipelineLifecycle,manualDecisionUser:'UOTHER'}},
    {pendingDealImage:{}},{approvedDealImage:{}},{photoUrl:'https://other.example/photo.jpg'},
    {title:'10 % auf Speisen bei Abholung'},
  ]) assert.equal(ownerGalleryGrant({...prototype,...modification},now),null);
  assert.equal(ownerGalleryGrant(prototype,new Date('2026-12-31T23:00:00Z')),null);
});

test('both gallery files remain byte-identical with no overlay and their receipts validate',async(t)=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'owner-gallery-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const dir of ['docs/assets/blog/photos','docs/assets/deal-image-pilot']){
    fs.mkdirSync(path.join(root,dir),{recursive:true});
  }
  for(const f of ['docs/assets/blog/photos/sources.json','docs/assets/deal-image-pilot/catalog-unlabelled.json'])fs.copyFileSync(f,path.join(root,f));
  const freiherz = {...prototype, id:'meta-ig-17985483531004896',brand:'Freiherz',url:'https://www.instagram.com/p/DgfikGWMXMf/',
    slackTs:'1796319007.657359',slackThreadTs:'1796319007.495139',
    title:'Kinder essen gratis',description:'Sonntags für Kinder bis zwölf Jahre, wenn die Begleitung selbst Essen bestellt.'};
  for(const [key,deal] of [['indian-meal',prototype],['family-lunch',freiherz]]) {
    const asset=readUnlabelledCatalogPhoto(process.cwd(),key);
    for(const f of [`docs/assets/blog/photos/${key}.jpg`,`docs/assets/deal-image-pilot/${asset.file}`])fs.copyFileSync(f,path.join(root,f));
    const hold=await prepareOwnerGalleryImage(deal,{root,now,checkPreview:async()=>false});
    assert.equal(hold,deal);
    const prepared=await prepareOwnerGalleryImage(deal,{root,now,checkPreview:async(a)=>a.sha256===asset.sha256});
    assert.equal(prepared.approvedDealImage.assetKey,key);
    assert.deepEqual(prepared.pipelineLifecycle,deal.pipelineLifecycle);
    assert.equal(prepared.description,deal.description);
    const inspected=await inspectBoundOriginalPhoto(prepared,{root});
    assert.ok(inspected.bytes.equals(asset.bytes));
    assert.equal(inspected.review.showsActualProduct,false);
    assert.equal(inspected.review.renderedDisclosure,undefined);
    const edit=loadLiveDealEditStore(path.join(root,'docs/live-deal-edits.json')).edits.find(x=>x.dealId===deal.id);
    assert.equal(edit.photoUrl,prepared.photoUrl);
  }
});
