import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {offerPhotoScope,previewScopeNote} from '../scraper/offer-photo-scope.js';
import {dealImageAssetKeyForSelection,previewSelectionVersion} from '../scraper/deal-image-subject.js';
import {dealImagePreviewBlock,prepareApprovedDealImage} from '../scraper/deal-image-pilot.js';
import {readUnlabelledCatalogPhoto} from '../scraper/owned-catalog-photos.js';
import {refreshPendingDealPhoto} from './refresh-pending-deal-photo.mjs';
import {inspectBoundOriginalPhoto} from './original-deal-photo.mjs';
import {applyPendingEdit} from '../referrals-worker/src/pending-deal-editor.js';

const key='schoenbrunn-ice-skating', now=new Date('2026-12-30T00:00:00Z');
const imageSha='931fc3af6a2495523e75a1c3800443892dde25668f0014c0f647f6899f446fc0';
const campaign=JSON.parse(fs.readFileSync(new URL('./fixtures/schoenbrunn-skating-photo.json',import.meta.url)));
const {pendingDealImage:old,...draft}=campaign;
const policy={catalogVersion:2,selectionVersion:8};
function offline(t) {
  t.mock.method(Date,'now',()=>+now);
  t.mock.method(globalThis,'fetch',async()=>assert.fail('unexpected network request'));
  for(const [name,value] of Object.entries({FREEFINDER_GENERATED_DEAL_PHOTOS:'0',FREEFINDER_DEAL_IMAGE_PILOT:'1',FREEFINDER_AUTOMATIC_DEAL_PHOTOS:'1'})){
    const before=process.env[name];process.env[name]=value;
    t.after(()=>{if(before===undefined)delete process.env[name];else process.env[name]=before;});
  }
}

test('the exact Vienna skating campaign gets a new preview without changing historical selectors',t=>{
  offline(t);
  const own=readUnlabelledCatalogPhoto(process.cwd(),key);
  assert.equal(own.sha256,imageSha);
  assert.equal(own.provenanceSha256,'c9df2f006b74453a1aa7f06115f5c677ae6ff067ba613d92619351fa0fa7f91c');
  assert.equal(previewSelectionVersion(draft),8);
  assert.equal(offerPhotoScope(draft).key,key);
  assert.equal(offerPhotoScope({...draft,expires:draft.validUntil}).key,key);
  assert.equal(offerPhotoScope(campaign),null);
  assert.equal(dealImagePreviewBlock(campaign,{enabled:true,now}),null);
  assert.equal(dealImageAssetKeyForSelection(campaign,old),'gift');
  assert.equal(dealImagePreviewBlock({...campaign,category:'technik'},{enabled:true,now}).image_url,old.previewURL);
  for (const change of [{id:draft.id+'-other'},{url:draft.url+'other'},{source:'Slack Digest'},
    {brand:'Drei'},{originSource:'community-submission'},{isBusiness:true},{isBusinessAdvertisement:true},
    {submissionId:'private'},{communitySingleApproval:true},{category:'technik'},{type:'gratis'},
    {title:draft.title.replace('50','60')},{description:draft.description+' Geänderte Bedingungen.'},
    {distance:'Wien'},{viennaVerified:false},{merchantLocationEvidence:{}},{membershipRequired:''},
    {carrierProvider:'other'},{expires:'2027-01-05'},{validUntil:'2027-01-07'},{validFrom:'2026-12-30'},
    {validOn:'2026-12-30'},{expirySource:'manual'},{validity:{status:'expired'}},{hidden:true},
    {pipelineLifecycle:{manualDecision:'rejected'}},{pipelineLifecycle:{stage:'published'}},
    {approvedDealImage:{status:'locked',assetKey:'gift',selectionVersion:4}},
    ...[{textSample:draft.evidence.textSample+'!'},{sourceUrl:'https://example.invalid/'},
      {provider:'other'},{contentHash:'0'.repeat(64)},{checkedAt:''},{type:'manual'}].map(fields=>({evidence:{...draft.evidence,...fields}}))]){
    assert.equal(offerPhotoScope({...draft,...change}),null,JSON.stringify(change));
    assert.equal(dealImageAssetKeyForSelection({...draft,...change},policy),'');
  }
  Date.now.mock.mockImplementation(()=>Date.parse('2027-01-06T23:00:00Z'));
  assert.equal(offerPhotoScope(draft),null);
  Date.now.mock.mockImplementation(()=>Date.parse('2026-11-05T22:59:59Z'));
  assert.equal(offerPhotoScope(draft),null);
});

for (const mode of ['ordinary scan','pending edit']) test(mode+' replaces only a verified image, clears the previous reaction and needs a new one',async t=>{
  offline(t);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'skating-preview-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'docs/assets'),{recursive:true});
  for(const dir of ['deal-image-pilot','blog']) fs.symlinkSync(path.resolve('docs/assets',dir),path.join(root,'docs/assets',dir));
  const d=structuredClone(campaign);
  if(mode==='pending edit'){
    const {id:dealId,title,brand,description,distance,url,validityText}=d;
    applyPendingEdit({deals:[d]},{dealId,title,brand,description,distance,url,validityText});
  }
  const asset=readUnlabelledCatalogPhoto(root,key);
  const calls=[];let match=false,card;
  const request=async(url,options)=>{
    if(url===asset.previewURL){
      assert.equal(options.method,'GET');
      return new Response(match?asset.bytes:Buffer.from('wrong'),{headers:{'content-type':'image/jpeg'}});
    }
    const method=url.split('/').at(-1);calls.push(method);
    const payload=JSON.parse(options.body);
    if(method==='chat.update') assert.equal(payload.ts,d.slackTs);
    if(method==='chat.postMessage') card=payload;
    return Response.json({ok:true,ts:'1798588801.123456'});
  };
  const opts={root,now,request,token:'fixture',channel:'fixture'};
  const previous=structuredClone(d);
  assert.equal((await refreshPendingDealPhoto(d,opts)).status,'unavailable');
  assert.deepEqual(calls,[]);
  match=true;
  const result=await refreshPendingDealPhoto(d,opts), next=result.deal;
  assert.equal(result.status,'refreshed');
  assert.deepEqual(d,previous);
  assert.equal(next.pendingDealImage.supersedesSlackMessageTs,d.slackTs);
  assert.equal(next.pendingDealImage.slackMessageTs,next.slackTs);
  assert.notEqual(next.slackTs,d.slackTs);
  assert.equal(next.pendingDealImage.key,key);
  assert.equal(next.pendingDealImage.selectionVersion,8);
  assert.equal(next.pendingDealImage.sha256,imageSha);
  assert.match(previewScopeNote(next.pendingDealImage),/Symbolbild zum Eislaufen/);
  assert.equal(card.thread_ts,d.slackThreadTs);
  assert.match(card.text,/Symbolbild zum Eislaufen/);
  assert.ok(JSON.stringify(card).includes(asset.previewURL));
  assert.equal(next.pipelineLifecycle.stage,'slack-sent');
  assert.equal(next.pipelineLifecycle.manualDecision,'');
  assert.equal(next.pipelineLifecycle.manualDecisionUser,'');
  assert.equal(next.pipelineLifecycle.manualDecisionAt,'');
  assert.equal(next.approvalBlock,undefined);
  assert.equal(next.approvedAt,undefined);
  assert.equal((await refreshPendingDealPhoto(next,opts)).status,'unchanged');
  assert.deepEqual(calls,['chat.update','chat.postMessage']);
  const approve=deal=>prepareApprovedDealImage(deal,{root,now,enabled:true});
  assert.equal((await approve(next)).approvedDealImage,undefined);
  assert.equal((await approve({...next,slackTs:d.slackTs,pipelineLifecycle:d.pipelineLifecycle})).approvedDealImage,undefined);
  const signed={...next,pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved',manualDecisionUser:'fixture'}};
  assert.equal((await approve({...signed,description:signed.description+' changed'})).approvedDealImage,undefined);
  // Only test-local locks are written, never to the checkout or a remote API.
  const approved=await approve(signed);
  assert.equal(approved.approvedDealImage?.assetKey,key);
  assert.equal(approved.approvedDealImage.sha256,imageSha);
  Date.now.mock.mockImplementation(()=>Date.parse('2027-01-07T10:00:00Z'));
  const {review}=await inspectBoundOriginalPhoto(approved,{root});
  assert.equal(review.ownedCatalog.assetKey,key);
  assert.equal(review.sha256,imageSha);
});
