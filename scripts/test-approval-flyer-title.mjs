import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { approvedFlyerTitle, retainFlyerSourceTime } from '../scraper/approved-flyer-title.js';
import { AUTOMATIC_PHOTO_NOTICE } from '../scraper/slack-digest-utils.js';
import { mayGenerate, textPhotoGrant } from '../scraper/automatic-photo-approval.js';
import { normalizePendingDeal, validateApprovalCandidates } from '../scraper/slack-approve.js';
import { generatedPhotoInputHash } from './deal-photo-contract.mjs';

Object.assign(process.env, {
  FREEFINDER_AUTOMATIC_DEAL_PHOTOS:'1',FREEFINDER_GENERATED_DEAL_PHOTOS:'0',
  FREEFINDER_DEAL_IMAGE_PILOT:'1',APPROVAL_SOURCE_COPY_REVIEW:'1',APPROVAL_COPY_CACHE_ONLY:'1',
});

const now = new Date('2026-12-17T19:11Z');
const original = 'Schauen Sie jetzt vorbei und sichern Sie sich unsere neuen Highlights: ⚡ Powerade (330 ml, + Pfand) – nur 0,55 € (statt 1,69 €) 🍫 Milka Ganze-Haselnüsse (95 g) – nur 1,98 € (statt 2,49 €)';
const caption = '🥤🔥 NEUE KNALLER-ANGEBOTE BEI SERINA FRISCH-MARKT! 📅 Gültig vom 14.12. bis 19.12.2026 '
  + original + ' ⚠️ Nur solange der Vorrat reicht! 📍 Serina Frisch-Markt Arndtstraße 42, 1120 Wien';
const uid='serinawien12', mediaId='17962618698086376', slug='Dg5IQHhx_Cp';
const title = original.slice(0,140);
const expected = 'Powerade (330 ml) 0,55 € statt 1,69 € + Pfand';
const sourcePublishedAt = '2026-12-13T14:48:16.000Z';
const sourcePublishedAtSource = 'instagram-graph-timestamp';
const draft={
  id:'meta-ig-'+mediaId,source:'Instagram',originSource:'Meta Instagram Business Discovery',
  ownerUsername:uid,merchantUsername:uid,url:'https://www.instagram.com/p/'+slug+'/',
  sourceAccountType:'merchant',sourcePublishedAt,sourcePublishedAtSource,
  category:'essen',type:'rabatt',brand:'SERINA FRISCHMARKT 1120 WIEN',city:'Wien',distance:'Wien',
  location:'Arndtstraße 42, 1120 Wien',postalCode:'1120',viennaVerified:true,
  title,caption,description:caption,metaGraphCaption:caption,metaGraphVerified:true,
  metaGraphVerifiedAt:'2026-12-17T15:49:28.349Z',metaGraphAccepted:true,metaGraphIsRepost:false,
  metaGraphMediaId:mediaId,promotionEvidence:'nur 0,55 €',
  evidence:{sourceType:'account',sourceName:'@'+uid,username:uid,mediaId,
    entityResolution:{ownerRole:'merchant',ownerUsername:uid,merchantUsername:uid}},
  pubDate:sourcePublishedAt,pubDateSource:sourcePublishedAtSource,validity:{status:'warning'},
  expiryKind:'range',validFrom:'2026-12-14',validUntil:'2026-12-19',expires:'2026-12-19',
  slackTs:'1797407032.100001',slackThreadTs:'1797407031.100000',imageApprovalRequired:true,
  imagePreparationState:'product-image-missing',pipelineLifecycle:{
    stage:'manually-approved',manualDecision:'approved',manualDecisionUser:'fixture',manualDecisionAt:now.toISOString()},
};
const post={mediaId,url:draft.url,postKey:'instagram:'+slug,ownerUsername:uid,sourceAccountType:'merchant',
  sourcePublishedAt,sourcePublishedAtSource,caption,isRepost:false,graphAccepted:true,
  sourceTypes:['account'],sourceNames:['@'+uid],verifiedAt:draft.metaGraphVerifiedAt};
const botUserId='bot';
const message={ts:draft.slackTs,thread_ts:draft.slackThreadTs,user:botUserId,
  text:'*2. '+title.replace('⚡',':zap:').replace('🍫',':chocolate_bar:')+'*\n<'+draft.url+'|Zum Angebot>\n🆔 Deal-ID: '+draft.id+'\n📷 Passendes Produktbild fehlt. '+AUTOMATIC_PHOTO_NOTICE,
  reactions:[{name:'white_check_mark',count:1,users:['fixture']}]};
const grant=textPhotoGrant(draft,{messages:[message],botUserId},{decision:'approved',source:'reaction-scan',user:'fixture'});
const context={now,posts:[post],botUserId,message,grant};

test('Only the complete first line is used, including unit, deposit, original and reduced price',()=>{
  const candidate=approvedFlyerTitle(draft,context);
  assert.equal(candidate.title,expected);
  assert.equal(candidate.prePublicationTitleEdit.originalTitle,title);
  const {prePublicationTitleEdit,...rest}=candidate;
  assert.deepEqual(rest,{...draft,title:expected});
  assert.equal(mayGenerate(candidate),true);
  assert.equal(candidate.description.includes('Nur solange der Vorrat reicht!'),true);
  assert.equal(candidate.photoUrl,undefined);
});

test('The rule is bound to the posted line, not a particular product name',()=>{
  const replace=text=>text.replace('Powerade','Limonade');
  const copy=replace(caption);
  const candidate=approvedFlyerTitle({...draft,title:replace(title),caption:copy,description:copy,metaGraphCaption:copy},
    {...context,posts:[{...post,caption:copy}],message:{...message,text:replace(message.text)}});
  assert.equal(candidate.title,replace(expected));
});

test('Do not replace an edited, bound or unrelated card or trust changed source evidence',()=>{
  for (const patch of [
    {editedInSlack:true},{slackFormEditTs:draft.slackTs},{slackEditedFields:['title']},{liveEditedFields:['description']},
    {liveEditedAt:now.toISOString()},{imageApprovalContextHash:'bound'},{photoUrl:'https://example.org/a.jpg'},
    {pendingDealImage:{}},{approvedDealImage:{}},{generatedDealImage:{}},{photoSubjectHash:'other'},
    {communitySingleApproval:{}},{sourceAccountType:'creator'},{ownerUsername:'other'},{metaGraphAccepted:false},
    {metaGraphMediaId:'42'},{metaGraphIsRepost:true},{validUntil:'2026-12-20'},{validFrom:'2026-12-13'},
    {metaGraphVerifiedAt:'2026-12-16T19:10:59Z'},{description:caption.split('⚠️')[0]},
    {title:title.replace('0,55','0,56')},{title:title.replace('330 ml','320 ml')},{promotionEvidence:'nur 1,98 €'},
  ]) assert.equal(approvedFlyerTitle({...draft,...patch},context),null,JSON.stringify(patch));
  for (const patch of [ {posts:[]},{posts:[post,post]},{posts:[{...post,caption:caption+' Neu'}]},
    {posts:[{...post,ownerUsername:'other'}]},{posts:[{...post,blockingReason:'hold'}]},
    {message:{...message,files:[{}]}},{message:{...message,edited:{}}},{message:{...message,reactions:[]}},{message:{...message,ts:draft.slackThreadTs}},
    {message:{...message,text:message.text.replace('Powerade','Limonade')}},
    {grant:null},{grant:{...grant,user:'other'}},{grant:{...grant,expectedImage:{}}},
  ]) assert.equal(approvedFlyerTitle(draft,{...context,...patch}),null);
});

test('A different first product, additional terms or an exception date blocks extraction',()=>{
  for (const add of ['🧃 Saft 1,00 € ', 'Nur am 15.12. ', 'Nur bei Abholung ', 'Nur mit Kundenkarte ', 'Mindestbestellwert 12 € ']) {
    const changed = caption.replace('Schauen Sie',add+'Schauen Sie');
    assert.equal(approvedFlyerTitle({...draft,caption:changed,metaGraphCaption:changed,description:changed},
      {...context,posts:[{...post,caption:changed}]}),null,add);
  }
});

test('Validation and photo retry recheck the original approval, source and public criteria',async t=>{
  const read=fs.readFileSync;
  t.mock.method(fs,'readFileSync',(path,...args)=>String(path).endsWith('/docs/instagram-graph-post-evidence.json')
    ? JSON.stringify({posts:[post]}) : read(path,...args));
  const options={now,existingDeals:[],requireMap:false,approvalCachedReviewOnly:true,
    photoGrants:new Map([[draft.slackTs,grant]]),instagramChecks:new Map([[draft.slackTs,{message,botUserId}]]),
    inspectDealUrlHealth:async url=>({status:200,checkedAt:now.toISOString(),finalUrl:url,
      contentHints:{title:caption},dateHints:{}})};
  const validate=async (d,extra={})=>(await validateApprovalCandidates([d],{...options,...extra})).results[0];
  const first=await validate(draft);
  assert.equal(first.decision.allowed,true,JSON.stringify(first.decision.reasons));
  assert.equal(first.deal.title,expected);
  assert.equal(first.deal.description,caption);
  assert.equal(first.deal.validUntil,draft.validUntil);
  assert.equal(first.deal.imageApprovalRequired,true);
  assert.equal(first.deal.approvedDealImage,undefined);
  const pending=normalizePendingDeal(retainFlyerSourceTime(first.deal,draft));
  assert.equal(pending.sourcePublishedAt,sourcePublishedAt);
  const retry=await validate(pending);
  assert.equal(retry.decision.allowed,true,JSON.stringify(retry.decision.reasons));
  assert.equal(generatedPhotoInputHash(retry.deal),generatedPhotoInputHash(first.deal));
  for (const d of [draft,pending]) {
    assert.equal((await validate(d,{photoGrants:new Map()})).decision.allowed,false);
    assert.equal((await validate(d,{inspectDealUrlHealth:async url=>({status:404,invalid:true,finalUrl:url})})).decision.allowed,false);
  }
});
