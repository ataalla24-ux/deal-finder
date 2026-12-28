import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {AUTOMATIC_PHOTO_NOTICE} from '../scraper/slack-digest-utils.js';
import {automaticPhotoCandidates, textPhotoGrant, acceptsTextPhotoGrant, mayGenerate, jobFingerprint,jobMatches} from '../scraper/automatic-photo-approval.js';
import {prepareDelegatedImage} from '../scraper/deal-image-pilot.js';
import {planPhotos} from './automatic-photo-jobs.mjs';
import {inspectBoundOriginalPhoto} from './original-deal-photo.mjs';
import {MISSING_PRODUCT_PHOTO} from '../scraper/approval-restored-source-retry.js';

Object.assign(process.env,{FREEFINDER_AUTOMATIC_DEAL_PHOTOS:'1',FREEFINDER_GENERATED_DEAL_PHOTOS:'0',FREEFINDER_DEAL_IMAGE_PILOT:'1'});
const now=new Date('2026-12-16T20:01:00Z');
const approved={stage:'manually-approved',manualDecision:'approved',manualDecisionUser:'U1',manualDecisionAt:'2026-12-16T19:58:00Z'};
const base={id:'matcha',title:'Gratis Matcha Latte',brand:'Café Beispiel',description:'Ein Matcha Latte gratis in Wien.',
  url:'https://example.org/offer',category:'essen',imageApprovalRequired:true,imagePreparationState:'product-image-missing',
  slackTs:'1797442501.090289',slackThreadTs:'1797442500.963129',validity:{status:'ok'},pipelineLifecycle:approved};
const message=d=>({ts:d.slackTs,thread_ts:d.slackThreadTs,user:'BOT',text:'Deal-ID: '+d.id+' :camera: Passendes Produktbild fehlt. '+AUTOMATIC_PHOTO_NOTICE});
const msg=message(base),decision={decision:'approved',user:'U1',source:'reaction-scan'};
const read=(d=base,props={},reaction=decision)=>textPhotoGrant(d,{botUserId:'BOT',messages:[message(d)],...props},reaction);
const job=d=>{
  const held={...d,approvalBlock:{checkedAt:'2026-12-16T20:00:00Z',reasons:[MISSING_PRODUCT_PHOTO]}};
  held.approvalBlock.automaticPhoto=jobFingerprint(held);
  return held;
};
test('only an authenticated original text-only approval delegates a photo',()=>{
  const grant=read();
  assert.ok(acceptsTextPhotoGrant(base,grant,now));
  assert.ok(read(base,{messages:[{...msg,text:'Deal-ID: matcha\n📷 Passendes Produktbild fehlt. Foto folgt vor der Veröffentlichung zur separaten Freigabe.'}]}));
  for (const change of [{source:'targeted-event'},{user:'BOT'},{decision:'rejected'},{user:''}])
    assert.equal(read(base,{}, {...decision,...change}),null);
  for (const change of [{botUserId:''},{incomplete:true},{messages:[]},{messages:[msg,msg]},
    {messages:[msg,{...msg,ts:'1797442504.210000',blocks:[{type:'image'}]}]}])
    assert.equal(read(base,change),null);
  for (const change of [{ts:'x'},{thread_ts:'x'},{user:'X'},{text:'Deal-ID: matcha Dies ist ein Angebot '+AUTOMATIC_PHOTO_NOTICE},
      {text:msg.text+' Deal-ID: other'},{files:[{}]},{attachments:[{blocks:[{type:'image'}]}]},{blocks:[{type:'image'}]}])
    assert.equal(read(base,{messages:[{...msg,...change}]}),null);
  for (const change of [{pendingDealImage:{}},{approvedDealImage:{}},{photoUrl:'x'},{communityPhotoRefresh:{}},
    {slackEditedFields:['photoUrl']},{imagePreparationState:'ready'},{publishedAt:now.toISOString()}]) assert.equal(read({...base,...change}),null);
  for (const change of [{id:'wrong'},{thread:'x'},{user:'U2'},{ts:'x'}]) assert.ok(!acceptsTextPhotoGrant(base,{...grant,...change},now));
  assert.ok(!acceptsTextPhotoGrant({...base,validity:{status:'blocked'}},grant,now));
});
test('existing catalogue photo needs one genuine Community check and no model',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'one-check-community-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'docs/assets'),{recursive:true});
  for(const name of ['deal-image-pilot','blog']) fs.symlinkSync(path.resolve('docs/assets',name),path.join(root,'docs/assets',name));
  const coffee={...base,id:'community:coffee',originSource:'community-submission',submissionId:'coffee',
    title:'Gratis Kaffee',category:'kaffee',description:'Eine Tasse Kaffee gratis in Wien.',imagePreparationState:undefined};
  const grant=read(coffee);
  assert.ok(grant);
  assert.ok(!mayGenerate(coffee));
  assert.equal((await prepareDelegatedImage(coffee,{root,now,grant,checkPreview:async()=>false})).photoUrl,undefined);
  const published=await prepareDelegatedImage(coffee,{root,now,grant,checkPreview:async()=>true});
  assert.equal(published.approvedDealImage?.status,'locked');
  assert.equal(published.pendingDealImage,undefined);
  assert.equal(published.slackTs,coffee.slackTs);
  assert.equal((await inspectBoundOriginalPhoto(published,{root})).review.sha256,published.approvedDealImage.sha256);
});
test('no guesses on menus, generic scope, expired or changed records, or contact details',()=>{
  for (const change of [{title:'20 % auf Speisen & Getränke à la carte'},{title:'40 % auf ausgewählte Produkte'},
    {url:'https://www.lieferando.at/restaurant'},{title:'Gratis Bier'},{description:'someone@example.org'},
    {submittedContent:{},description:'@person'},{title:{}}]) assert.equal(mayGenerate({...base,...change}),false);
  const d=job(base);
  assert.ok(jobMatches(d,now));
  for(const change of [{title:'Schoko'},{slackTs:'1797442501.090290'},{approvedAt:now.toISOString()},
    {approvalBlock:{...d.approvalBlock,lastRetryAttemptAt:now.toISOString()}},{pipelineLifecycle:{...approved,manualDecision:'rejected'}}])
    assert.ok(!jobMatches({...d,...change},now));
  assert.ok(!jobMatches(d,new Date(+now+3600000)));
  assert.deepEqual(planPhotos([d],{now,live:[d]}),[]);
  assert.deepEqual(planPhotos([job({...base,validUntil:'2026-12-15'})],{now}),[]);
});
test('the isolated batch is bounded to two approved jobs, rechecks identities and separates private input',()=>{
  const a=job(base), b=job({...base,id:'other'}), c=job({...base,id:'community:tea',submittedContent:'PRIVATE',communityExtraction:'PRIVATE'});
  const selected=planPhotos([a,a,b,c],{now});
  assert.equal(selected.length,2);
  assert.deepEqual(selected.map(s=>s.draft.id),['matcha','other']);
  const one=planPhotos([a,b,c],{now,allowed:new Set([c.approvalBlock.automaticPhoto])});
  assert.equal(one.length,1); assert.ok(one[0].private);
  assert.doesNotMatch(JSON.stringify(one),/PRIVATE|manualDecision|slackTs|U1/);
  for(const row of [{status:'held'},{status:'ready'},{status:'generated',nextAttemptAt:'2026-12-16T20:15:00Z'}])
    assert.deepEqual(planPhotos([a],{now,rows:{[selected[0].key]:row}}),[]);
});
test('generation is outside the Slack writer and cannot write approvals, feeds or Slack messages',()=>{
  const workflow=fs.readFileSync('.github/workflows/approve-deals.yml','utf8');
  const job=workflow.split('  prepare-illustrations:\n')[1].split('  catch-up-conflict:')[0];
  assert.match(job,/needs: \[preflight, approve-deals\]/);
  assert.match(job,/workflow-preflight-source.mjs verify/);
  assert.match(job,/cached_review_only != true/);
  assert.doesNotMatch(job,/deal-state-writer|SLACK_BOT_TOKEN|--files.*(?:docs\/deals|live-deal-edits)/);
  assert.match(job,/generated-deal-images.json/);
});


test('overflow and interrupted jobs recover automatically without crowding active jobs or retrying rejects',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'pending-auto-photo-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const held=job(base), [work]=planPhotos([held],{now});
  const candidate=async (minutes)=> (await automaticPhotoCandidates([held],root,new Date(+now+minutes*60000))).has(held.slackTs);
  assert.equal(await candidate(0),false);
  assert.equal(await candidate(22),true);
  fs.mkdirSync(path.join(root,'reviews'));
  const save=row=>fs.writeFileSync(path.join(root,'reviews/generated-deal-images.json'),JSON.stringify({version:1,entries:{[work.key]:row}}));
  save({status:'held'});
  assert.equal(await candidate(65),false);
  save({status:'generated',nextAttemptAt:new Date(+now+60*60000).toISOString()});
  assert.equal(await candidate(22),false);
  assert.equal(await candidate(60),true);
  save({status:'ready'});
  assert.equal(await candidate(1),true);
});

test('stay with direct-booking credit preserves the price, date and fresh Meta identity and cannot use a meal or gift',async t=>{
  const {reviewedStay,hotelStayAd}=await import('../scraper/meta-ad-review.js');
  const {normalizePendingDeal}=await import('../scraper/slack-approve.js');
  const {catalogKey}=await import('../scraper/automatic-photo-approval.js');
  const part='Ein Jahr, das sich lohnt. Buchen Sie bis zum 31. Januar und sparen Sie 20 % auf Ihre Auszeit in Wien im Jahr 2027. Bei Direktbuchung erhalten Sie zusätzlich ein Guthaben für unser Restaurant. Ihr zukünftiges Ich wird es Ihnen danken. Jetzt buchen. ';
  const date=new Date('2026-12-28T15:40:00Z');
  for(const [metaAdId,pageId,brand,name,postcode] of [
    ['1179146878096387','184022755643','Hotel Spittelberg','Spittelberg','1070'],
    ['1211412704780665','86675789039','Palais Rudolf','Palais Rudolf','1010']]) {
    const d={...base,id:'meta-ad-'+metaAdId,brand,source:'Meta Anzeige',type:'rabatt',
      originSource:'Meta Ad Library API',url:'https://www.facebook.com/ads/library/?id='+metaAdId,
      pubDate:'2026-12-28T00:00:00Z',pubDateSource:'meta-ad-delivery-start',city:'Wien',viennaVerified:true,
      evidence:{metaAdId,pageId,platforms:['instagram'],foodBenefitRequired:true,activeAdStatus:'ACTIVE',activeAdCheckedAt:'2026-12-28T14:00:00Z'},
      title:'20 % auf Ihre Auszeit in Wien im Jahr 2027',expirySource:'deal.caption.offer-window',
      expires:'2027-01-31',validUntil:'2027-01-31',description:part.repeat(3)+'20% Off Vienna Stays Your Year Well Spent Miiro '+name+' miirohotels.com'};
    assert.ok(hotelStayAd(d.description));
    const fixed=reviewedStay(d,date);
    assert.equal(fixed.postalCode,postcode);
    assert.equal(fixed.expires,d.expires);
    assert.equal(normalizePendingDeal(fixed).category,'reisen');
    if(brand==='Hotel Spittelberg') {
      // The new owned symbol qualifies for the ordinary catalogue retry.
      // No new model work or decision can happen merely by adding the asset.
      const {productPhotoRecovery}=await import('../scraper/approval-restored-source-retry.js');
      const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-campaign-'));
      t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
      fs.mkdirSync(path.join(root,'docs/assets'),{recursive:true});
      const blocked={...fixed,approvalBlock:{checkedAt:date.toISOString(),noticeTs:'1797442503.000000',
        notifiedSignature:JSON.stringify([3,MISSING_PRODUCT_PHOTO]),reasons:[MISSING_PRODUCT_PHOTO]}};
      assert.equal(catalogKey(blocked),'hotel-reception-bell');
      assert.ok(!mayGenerate(blocked));
      assert.equal(productPhotoRecovery(blocked,{root,now:date}).status,'catalog-photo-unavailable');
      for(const name of ['deal-image-pilot','blog']) fs.symlinkSync(path.resolve('docs/assets',name),path.join(root,'docs/assets',name));
      assert.equal(productPhotoRecovery(blocked,{root,now:date}).status,'preview-candidate');
      const grant=read(blocked),options={root,now:date,grant,checkPreview:async()=>true};
      assert.ok(grant);
      assert.equal((await prepareDelegatedImage(blocked,{...options,grant:null})).photoUrl,undefined);
      assert.equal((await prepareDelegatedImage(blocked,{...options,checkPreview:async()=>false})).photoUrl,undefined);
      const accepted=await prepareDelegatedImage(blocked,options);
      assert.equal(accepted.approvedDealImage?.status,'locked');
      assert.equal(accepted.approvedDealImage.assetKey,'hotel-reception-bell');
      assert.equal(accepted.approvedDealImage.selectionVersion,8);
      assert.equal((await inspectBoundOriginalPhoto(accepted,{root})).review.sha256,accepted.approvedDealImage.sha256);
    } else {
      assert.equal(catalogKey(fixed),'');
      assert.ok(mayGenerate(fixed));
    }
    assert.equal(reviewedStay(fixed,date),null);
    for(const delta of [{url:d.url+'1'},{brand:'Other'},{expires:'2027-02-01'},{slackEditedFields:['title']},
      {address:'Other'},{evidence:{...d.evidence,pageId:'0'}},{description:d.description+' später 30 %'},
      {description:d.description.replace('20 %','30 %')},{approvedDealImage:{}},{photoUrl:'file'}])
      assert.equal(reviewedStay({...d,...delta},date),null);
    assert.equal(reviewedStay(d,new Date(+date+86400000)),null);
  }
  assert.ok(!hotelStayAd('20 % auf das Frühstück im Hotel Wien'));
});

test('only proven official reservation mailboxes can be omitted from the image description',async t=>{
  const {photoDigest}=await import('./deal-photo-contract.mjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'reservation-photo-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const title='Jeden 1. Samstag im Monat gratis Teeverkostung';
  const visit=(addr,extra='')=>{
    const description=title+' Reservierung unter '+addr+' August: geschlossen'+extra;
    return {...base,id:'merchant-web-0123456789abcdef0123',title,description,
      originSource:'vienna-merchant-website',officialFoodReverifiedAt:now.toISOString(),
      evidence:{source:'official-merchant-page',textSample:description,sourceUrl:base.url,contentHash:photoDigest(description)}};
  };
  const draft=visit('info@example.org');
  assert.ok(mayGenerate(draft));
  assert.ok(jobMatches(job(draft),now));
  assert.equal(planPhotos([job(draft)],{now}).length,1);
  const old={...draft,approvalBlock:{checkedAt:new Date(+now-6*3600000).toISOString(),
    reasons:[MISSING_PRODUCT_PHOTO],notifiedSignature:JSON.stringify([3,MISSING_PRODUCT_PHOTO])}};
  assert.ok((await automaticPhotoCandidates([old],root,now)).has(draft.slackTs));
  for (const unsafe of [visit('person@example.org'),visit('info@other.org'),visit('info@example.org',' x@y.eu'),
    visit('office@example.org',' +43 123 5678'),{...draft,originSource:'community-submission'},
    {...draft,slackEditedAt:now.toISOString()},{...draft,evidence:{...draft.evidence,contentHash:'0'.repeat(64)}},
    {...draft,officialFoodReverifiedAt:''},{...draft,description:draft.description+' text'},{...draft,brand:'contact@elsewhere.org'}])
    assert.equal(mayGenerate(unsafe),false);
});
