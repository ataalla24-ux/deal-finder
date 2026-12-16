import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {refreshPendingDealPhoto} from './refresh-pending-deal-photo.mjs';
import {offerPhotoScope} from '../scraper/offer-photo-scope.js';
import {recoverySeal,needsTextRecovery} from '../scraper/recover-text-photo-approval.js';
import {prepareDealImagePreview} from '../scraper/deal-image-pilot.js';
import {planApprovalRetries} from '../scraper/slack-approve.js';
const now=new Date('2026-12-17T00:00:00Z');
const title='30 % auf die Bestellung, maximal 10 €, ab einem Bestellwert von 16 €';
const source={id:'g2-fixture',title,description:title.replace('% auf','% Rabatt auf')+' – Wien',
  brand:'Test Küche',url:'https://wolt.com/en/aut/vienna/restaurant/test-kueche',category:'essen',
  originSource:'Firecrawl Gastro #2',distance:'Wien',type:'rabatt',imageApprovalRequired:true};
const original='1797258534.145439',thread='1797258534.049039',current='1797450306.221929';
const held={...source,slackTs:original,slackThreadTs:thread,imagePreparationState:'product-image-missing',
  approvalBlock:{reasons:['Bildfreigabe ausstehend: Ein passendes Produktfoto fehlt.']},
  pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved',manualDecisionUser:'REVIEWER'}};

test('a background catalogue refresh cannot supersede a human-approved text card',async()=>{
  const result=await refreshPendingDealPhoto(held,{token:'offline',channel:'fixture',
    prepareImage:()=>assert.fail('never stage'),request:()=>assert.fail('never post')});
  assert.equal(result.status,'unchanged');
  assert.equal(result.deal,held);
  for (const change of [{editedInSlack:true},{slackFormEditTs:current},{pendingDealImage:{}},{imagePreparationState:''}]) {
    const changed=await refreshPendingDealPhoto({...held,...change},{token:'',channel:'fixture'});
    assert.equal(changed.status,'unavailable');
  }
});
test('a compact minimum still binds cap, order amount and scope',()=>{
  const d={...source,title:'30 % auf die Bestellung, maximal 10 €, ab 16 €'};
  assert.equal(offerPhotoScope(d)?.key,'delivery');
  for(const [a,b] of [['30','40'],['10','12'],['16','10'],['ab','bis'],['die Bestellung','ausgewählte Produkte']])
    assert.equal(offerPhotoScope({...d,title:d.title.replace(a,b)}),null);
});
test('a single original reaction is verified again with an exact immutable text/preview pair',async t=>{
  const temp=mkdtempSync(join(tmpdir(),'sealed-photo-'));
  const env={...process.env};
  t.after(()=>{
    for(const k of Object.keys(process.env))if(!(k in env))delete process.env[k];
    Object.assign(process.env,env);
    rmSync(temp,{recursive:true,force:true});
  });
  Object.assign(process.env,{FREEFINDER_AUTOMATIC_DEAL_PHOTOS:'1',FREEFINDER_GENERATED_DEAL_PHOTOS:'0',FREEFINDER_DEAL_IMAGE_PILOT:'1'});
  const staged=await prepareDealImagePreview(source,{now,enabled:true,checkPreview:async()=>true});
  assert.ok(staged.pendingDealImage?.sha256);
  const d={...staged,slackTs:current,slackFormEditTs:current,slackThreadTs:thread,pipelineLifecycle:{stage:'slack-sent'},
    pendingDealImage:{...staged.pendingDealImage,supersedesSlackMessageTs:original,slackMessageTs:current,sentAt:now.toISOString()}};
  const reaction={name:'white_check_mark',count:1,users:['REVIEWER']};
  const a={user:'BOT',ts:original,thread_ts:thread,reactions:[reaction],
    text:'Bildvorschau nach Bearbeitung erneuert. Bitte die neue Deal-Nachricht in diesem Thread prüfen und dort :white_check_mark: setzen.'};
  const b={user:'BOT',ts:current,thread_ts:thread,reactions:[],text:'Deal-ID: '+d.id+' '+title,
    blocks:[{type:'image',image_url:d.pendingDealImage.previewURL}]};
  const event={slackTs:original,slackThreadTs:thread,dealId:d.id,url:d.url,brand:d.brand,title,
    slackSentAt:new Date(Number(original)*1000).toISOString(),decision:'approved',publicationStatus:'validator-blocked',
    decisionSource:'reaction-scan',validationReasons:held.approvalBlock.reasons};
  const args={messages:[a,b],botUserId:'BOT',events:[event],now};
  // Isolate a synthetic receipt in a temporary module. The real registry
  // has no test identities and no configurable or caller-supplied authority.
  assert.equal(needsTextRecovery(d),false);
  const module=readFileSync(new URL('../scraper/recover-text-photo-approval.js',import.meta.url),'utf8');
  symlinkSync(resolve(import.meta.dirname,'../scripts'),join(temp,'scripts'));
  symlinkSync(resolve(import.meta.dirname,'../scraper'),join(temp,'scraper'));
  const mock=module.replace("const receipts = new Map([","const receipts = new Map(["+
    JSON.stringify([d.id,[recoverySeal(d,'REVIEWER',b.text),'',recoverySeal(d,'','')]])+',')
    .replaceAll("from './","from './scraper/").replaceAll("from '../scripts/","from './scripts/");
  const file=join(temp,'test.mjs');
  writeFileSync(file,mock);
  const {recoverableTextCard:match,confirmTextRecovery:confirm}=await import(pathToFileURL(file));
  const proof=match(d,args);
  assert.ok(proof);
  const approved=confirm(d,proof,[reaction],'BOT');
  assert.equal(approved.input.slackTs,original);
  assert.equal(approved.input.pendingDealImage,undefined);
  assert.equal(approved.grant.expectedImage.sha256,d.pendingDealImage.sha256);
  assert.equal(approved.grant.user,'REVIEWER');
  for (const changed of [{title:'Another'},{url:'x'},{distance:'Other'},{expires:'2027-01-01'},{slackEditedFields:['title']},
    {slackTs:original},{pipelineLifecycle:{stage:'published'}},{pendingDealImage:{...d.pendingDealImage,sha256:'f'.repeat(64)}}])
    assert.equal(match({...d,...changed},args),null);
  for(const change of [{incomplete:true},{events:[]},{events:[event,event]},{messages:[a,a,b]},
    {messages:[{...a,user:'OTHER'},b]},{messages:[{...a,reactions:[]},b]},{messages:[a,{...b,reactions:[reaction]}]},
    {messages:[a,{...b,edited:{}}]},{messages:[a,{...b,blocks:[]}]},{messages:[a,{...b,text:b.text+' changed'}]}])
    assert.equal(match(d,{...args,...change}),null);
  for(const rx of [[],null,[{...reaction,name:'x'}],[{...reaction,users:['BOT']}],[{...reaction,users:['OTHER']}],[reaction,reaction]])
    assert.equal(confirm(d,proof,rx,'BOT'),null);
  assert.equal(planApprovalRetries(Array(8).fill(d),{recoverable:new Set([current]),now}).approvalRetries.length,4);
  process.env.FREEFINDER_AUTOMATIC_DEAL_PHOTOS='0';
  assert.equal(match(d,args),null);
});
test('a restaurant listing or free shipping cannot verify an old Wolt order discount',async()=>{
  const {extractDeliveryOffer}=await import('../scraper/delivery-menu-evidence.js');
  const deal={...source,id:'g2-xcz4i0',brand:'Bella Compagnia Erdberg',title:'30 % auf die Bestellung, maximal 10 €, ab 16 €',
    url:'https://wolt.com/en/aut/vienna/restaurant/bella-compagnia-erdberg'};
  const verify=text=>extractDeliveryOffer(deal,'<link rel="canonical" href="'+deal.url+'"><main><h1>'+deal.brand+
    '</h1><div data-test-id="promotion">'+text+'</div></main>',deal.url,now);
  const proof='30% off your order, up to €10, on orders from €16';
  assert.equal(verify(proof),proof);
  for(const text of ['0 € Liefergebühr','30% Rabatt (bis zu 10 €)',proof.replace('30%','20%'),
    proof.replace('€16','€18'),proof.replace('€10','€14'),proof+' (new customers only)']) assert.equal(verify(text),null);
});
