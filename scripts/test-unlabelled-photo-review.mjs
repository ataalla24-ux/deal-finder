import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {requiresUnlabelledPhotoReview} from '../scraper/deal-image-review-policy.js';
import {prepareDealImagePreview,prepareApprovedDealImage,dealImagePreviewBlock} from '../scraper/deal-image-pilot.js';
import {refreshPendingDealPhoto} from './refresh-pending-deal-photo.mjs';
import {generatedPhotoInputHash,generatedPhotoIdentityHash,photoDigest} from './deal-photo-contract.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));
const now = new Date('2026-11-30T20:00:00Z');
const original = {id:'labelled-review-transition',title:'Gratis Döner',brand:'Fixture Lokal',description:'Ein Döner gratis.',
  url:'https://merchant.example/doner',category:'essen',type:'gratis',distance:'Wien',order:3};

async function oldDraft() {
  const staged = await prepareDealImagePreview(original,{root,now,enabled:true,catalogVersion:1,checkPreview:async()=>true});
  return {...staged,slackTs:'1796068800.000001',slackThreadTs:'1796068700.000001',approvedAt:now.toISOString(),
    pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved',manualDecisionUser:'old-human'},
    pendingDealImage:{...staged.pendingDealImage,slackMessageTs:'1796068800.000001',sentAt:now.toISOString()}};
}
function underPolicy(t) {
  const previous = process.env.FREEFINDER_GENERATED_DEAL_PHOTOS;
  process.env.FREEFINDER_GENERATED_DEAL_PHOTOS = '0';
  t.after(()=>previous === undefined ? delete process.env.FREEFINDER_GENERATED_DEAL_PHOTOS : process.env.FREEFINDER_GENERATED_DEAL_PHOTOS = previous);
}
function transport({badPhoto=false,failPost=false}={}) {
  const calls = [];
  const request = async (url,options={})=>{
    const target = new URL(url);
    if (target.hostname === 'freefinder.at') {
      calls.push({kind:'photo',url:String(url)});
      const bytes = badPhoto ? Buffer.from('not-the-preview') : fs.readFileSync(path.join(root,'docs',target.pathname));
      return new Response(bytes,{headers:{'content-type':'image/jpeg','content-length':String(bytes.length)}});
    }
    assert.equal(target.hostname,'slack.com','no model, image generation, or unrelated provider request');
    const method = target.pathname.split('/').at(-1), body = JSON.parse(options.body);
    calls.push({kind:'slack',method,body});
    if (method === 'chat.update') return Response.json({ok:true});
    if (method === 'chat.postMessage') return Response.json({ok:!failPost,ts:'1796068810.000001'});
    assert.fail('Unexpected Slack request '+method);
  };
  return {calls,request};
}

test('only explicit catalogue mode replaces already delivered labelled, unpublished reviews',async t=>{
  underPolicy(t); const old = await oldDraft();
  assert.ok(dealImagePreviewBlock(old,{enabled:true,now}),'the old image is technically still valid');
  assert.equal(requiresUnlabelledPhotoReview(old),true);
  for (const flag of ['','1','false']) assert.equal(requiresUnlabelledPhotoReview(old,{generatedPhotos:flag}),false);
  for (const patch of [{slackTs:undefined},{imageApprovalRequired:false},{approvedDealImage:{status:'locked'}},
    {pipelineLifecycle:{publishedAt:now.toISOString()}},{pipelineLifecycle:{stage:'published'}},
    {publishedAt:now.toISOString()},{pendingDealImage:{...old.pendingDealImage,catalogVersion:2}},
    {pendingDealImage:{...old.pendingDealImage,sourceKind:'bound-photo'}}]) {
    assert.equal(requiresUnlabelledPhotoReview({...old,...patch}),false);
  }
  assert.equal(requiresUnlabelledPhotoReview({...old,pendingDealImage:{sourceKind:'generated-owned'}}),true);
});

test('a valid old checked image is held and replaced by a verified unlabelled card with no inherited approval',async t=>{
  underPolicy(t); const old = await oldDraft();
  const blocked = await prepareApprovedDealImage(old,{root,now,enabled:true});
  assert.equal(blocked.approvedDealImage,undefined);
  assert.equal(blocked.photoUrl,undefined);
  const f = transport(), result = await refreshPendingDealPhoto(old,{root,now,request:f.request,token:'offline-token',channel:'offline-channel'});
  assert.equal(result.status,'refreshed');
  assert.equal(result.deal.pendingDealImage.catalogVersion,2);
  assert.notEqual(result.deal.pendingDealImage.sha256,old.pendingDealImage.sha256);
  assert.notEqual(result.deal.slackTs,old.slackTs);
  assert.equal(result.deal.pipelineLifecycle.manualDecision,'');
  assert.equal(result.deal.approvedAt,undefined);
  assert.equal(result.deal.pendingDealImage.supersedesSlackMessageTs,old.slackTs);
  assert.equal(result.deal.pendingDealImage.slackMessageTs,result.deal.slackTs);
  assert.equal(requiresUnlabelledPhotoReview(result.deal),false);
  const posts = f.calls.filter(call=>call.method === 'chat.postMessage');
  assert.equal(posts.length,1);
  assert.match(posts[0].body.text,/neue Nachricht mit ✅/);
  assert.equal(posts[0].body.blocks.find(block=>block.type === 'image').image_url,result.deal.pendingDealImage.previewURL);
  const premature = await prepareApprovedDealImage(result.deal,{root,now,enabled:true});
  assert.equal(premature.approvedDealImage,undefined,'the new card still requires its own human approval');
  const retry = await refreshPendingDealPhoto(result.deal,{root,now,request:async()=>assert.fail('confirmed replacement needs no repost')});
  assert.equal(retry.status,'unchanged');
});

test('generated pending images follow the same unlabelled review path without a generation call',async t=>{
  underPolicy(t); const old = await oldDraft();
  const sha256 = 'a'.repeat(64), generationKey = 'b'.repeat(64), visualSubject = 'One doner in flatbread';
  const draft = {version:1,sourceKind:'generated-owned',generationKey,inputHash:generatedPhotoInputHash(old),
    identityHash:generatedPhotoIdentityHash(old),sha256,promptHash:'c'.repeat(64),model:'offline-image-model',
    assetKey:'kebab',visualSubject,generatedAt:now.toISOString(),
    photoUrl:`https://freefinder.at/assets/approved-deal-photos/${photoDigest(old.id).slice(0,16)}-${sha256}.jpg`};
  const generated = {...old,pendingDealImage:{version:3,sourceKind:'generated-owned',kind:'editorial-illustration',
    generationKey,draftContextHash:draft.inputHash,visualSubject,key:'kebab',sha256,previewURL:draft.photoUrl,
    offerId:old.id,sourceURL:old.url,preparedAt:now.toISOString(),generatedDealImage:draft,slackMessageTs:old.slackTs}};
  assert.ok(dealImagePreviewBlock(generated,{enabled:true,now}));
  assert.equal((await prepareApprovedDealImage(generated,{root,now,enabled:true})).approvedDealImage,undefined);
  const f = transport(), result = await refreshPendingDealPhoto(generated,{root,now,request:f.request,token:'offline-token',channel:'offline-channel'});
  assert.equal(result.status,'refreshed');
  assert.equal(result.deal.pendingDealImage.catalogVersion,2);
  assert.equal(result.deal.pendingDealImage.sourceKind,'owned-catalog');
});

test('unpublished or substituted catalogue files retain the old held review without Slack mutation',async t=>{
  underPolicy(t); const old = await oldDraft(), f = transport({badPhoto:true});
  const result = await refreshPendingDealPhoto(old,{root,now,request:f.request,token:'offline-token',channel:'offline-channel'});
  assert.equal(result.status,'unavailable');
  assert.equal(result.reason,'preview-unavailable');
  assert.equal(result.deal,old);
  assert.equal(f.calls.some(call=>call.kind === 'slack'),false);
  assert.equal((await prepareApprovedDealImage(result.deal,{root,now,enabled:true})).approvedDealImage,undefined);
});

test('failed delivery retries use one deterministic new-card identity and never restore old approval',async t=>{
  underPolicy(t); const old = await oldDraft(), identities = [];
  for (let attempt=0;attempt<2;attempt++) {
    const f = transport({failPost:true});
    const result = await refreshPendingDealPhoto(old,{root,now,request:f.request,token:'offline-token',channel:'offline-channel'});
    assert.equal(result.status,'unavailable');
    assert.equal(result.reason,'slack-post-failed');
    identities.push(f.calls.find(call=>call.method === 'chat.postMessage').body.client_msg_id);
    assert.equal(result.deal.slackTs,old.slackTs);
    assert.equal((await prepareApprovedDealImage(result.deal,{root,now,enabled:true})).approvedDealImage,undefined);
  }
  assert.equal(identities[0],identities[1]);
});
