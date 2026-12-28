import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {offerPhotoScope,previewScopeNote} from '../scraper/offer-photo-scope.js';
import {prepareDealImagePreview,dealImagePreviewBlock} from '../scraper/deal-image-pilot.js';
import {preparePublishedApprovedDeals} from '../scraper/slack-approve.js';
import {buildPendingDealMessage} from '../scraper/slack-notify.js';
import {refreshPendingDealPhoto} from './refresh-pending-deal-photo.mjs';
import {readUnlabelledCatalogPhoto} from '../scraper/owned-catalog-photos.js';

const offer = (title='40 % auf ausgewählte Produkte')=>({
  id:'fc4g-testscope',title,description:title.replace('% auf','% Rabatt auf')+' – 1100 Wien',
  brand:'Test Küche',url:'https://www.lieferando.at/speisekarte/test-kueche',category:'essen',
  originSource:'Firecrawl Gastro #4',distance:'1100 Wien',type:'rabatt',
});
const shoeURL='https://wienmitte-themall.at/angebot/50-bei-deichmann/';
const shoes={id:'benefit-centre-detail-a9c',category:'shopping',brand:'Deichmann',title:'Deichmann: bis zu 50 %',
  url:shoeURL,originSource:'member-benefits-scraper',source:'Wien Mitte The Mall',distance:'Wien Mitte The Mall, Wien',
  description:'Bei Deichmann in WIEN MITTE The Mall gibt es eine riesige Auswahl mit bis zu -50% reduziert! Das Center übernimmt keine Verantwortung.',
  evidence:{type:'official-centre-offer',sourceUrl:shoeURL,checkedAt:'2026-12-10T10:00:00Z',contentHash:'1'.repeat(64)}};
const order=offer('30 % auf die Bestellung, maximal 10 €, ab einem Bestellwert von 16 €');
test('only consistent order or assortment terms get a matching, product-neutral motif',async()=>{
  for (const [d,kind] of [[offer(),'assortment'],[order,'order'],[shoes,'assortment'],
    [offer('40 % auf ausgewählte Produkte; mehrere Super-Deal-Gerichte sind z. B. mit 9,90 € statt 16,50 € ausgewiesen'),'assortment'],
    [offer('30 % auf ausgewählte Produkte; Super Deals zeigen 30 % für alle bzw. 50 % mit Lieferando+; gratis Produkt ab 40 € Mindestbestellwert bei ausgewählten Bestellungen'),'assortment']]){
    const pick=offerPhotoScope(d);
    assert.equal(pick?.type,kind);
    const preview=await prepareDealImagePreview(d,{enabled:true,checkPreview:async a=>a.key===pick.key});
    const img=preview.pendingDealImage;
    assert.equal(img.selectionVersion,8);
    assert.ok(img.key==='delivery'||img.key.startsWith('delivery-')||img.key==='shoe-selection');
    assert.equal(readUnlabelledCatalogPhoto(process.cwd(),img.key).sha256,img.sha256);
    assert.ok(buildPendingDealMessage(preview,1).includes(previewScopeNote(img)));
    assert.ok(dealImagePreviewBlock(preview,{enabled:true}));
    for(const delta of [{title:'Anderer Deal'},{description:'Nicht mehr aktuell'},{url:d.url+'-2'},
      {pendingDealImage:{...img,key:'pizza'}},{pendingDealImage:{...img,selectionVersion:4}}])
      assert.equal(dealImagePreviewBlock({...preview,...delta},{enabled:true}),null);
  }
});
test('a restaurant name, individual product, unverified claim or incompatible channel never licenses an assortment',()=>{
  for(const d of [offer('Pizza Salami'),offer('40 % auf ausgewählte Produkte, z. B. Diavola'),offer('Bis zu 40 % auf ausgewählte Produkte'),
    offer('40 % auf ausgewählte Produkte; mehrere Super-Deal-Gerichte sind z. B. mit 8,90 € statt 16,50 € ausgewiesen'),
    offer('30 % auf ausgewählte Produkte; Super Deals zeigen 40 % für alle bzw. 50 % mit Lieferando+; gratis Produkt ab 40 € Mindestbestellwert bei ausgewählten Bestellungen'),
    {...order,description:'20 % auf die Bestellung'}, {...order,brand:'Anderes Lokal'}, {...order,submissionId:'private'},
    {...order,isBusiness:true}, {...order,category:'shopping'}, {...order,originSource:'community-submission'},
    {...order,url:order.url.replace('www.lieferando.at','www.lieferando.at.elsewhere')},
    {...order,distance:'Wiener Neustadt'}, {...shoes,evidence:{}},{...shoes,title:'Deichmann: bis zu 60 %'},
    {...shoes,description:shoes.description+' Nur auf Taschen.'}]) assert.equal(offerPhotoScope(d),null);
});
test('December coupon preview binds the original exact card, campaign and copy',async()=>{
  const d={id:'power-food-eca409ce31f3',category:'essen',brand:'NORDSEE',source:'NORDSEE',
    originSource:'power-official-food',url:'https://www.nordsee.com/at/coupons',
    title:'2 Alaska-Seelachsfilets gebacken & Beilage: 1+1 gratis',
    description:'Gutschein für zwei gebackene Alaska-Seelachsfilets mit Beilage.',
    validUntil:'2027-01-05',evidence:{
      contentHash:'8657a2606df7a542820495c4eac7fa9dff1c5c1a500badebc4ae63920557d843',
      media:{cardSha256:'878d82c152ec15430e9bfde4e44804ebd37a22fe28b6788d5b664f29e183a002'},
    }};
  const preview=await prepareDealImagePreview(d,{enabled:true,checkPreview:async a=>a.key==='fish-seelachs'});
  assert.equal(preview.pendingDealImage?.selectionVersion,8);
  assert.match(previewScopeNote(preview.pendingDealImage),/Produktbezogenes Symbolbild/);
  assert.ok(dealImagePreviewBlock(preview,{enabled:true}));
  for(const delta of [{id:'power-food-other'},{title:'Ein Seelachsfilet'},{url:d.url+'/anders'},
    {brand:'Fischmarkt'},{validUntil:'2027-01-06'},{evidence:{...d.evidence,media:{cardSha256:'0'.repeat(64)}}}]) {
    assert.equal(offerPhotoScope({...d,...delta}),null);
    assert.equal(dealImagePreviewBlock({...preview,...delta},{enabled:true}),null);
  }
  assert.equal(dealImagePreviewBlock({...preview,description:'Anderer Coupon'},{enabled:true}),null);
});
test('one replaced message waits for its own reaction, without posting twice',async()=>{
  const now=new Date(),calls=[];
  let posted;
  const request=async (url,options)=>{
    if(url.startsWith('https://freefinder.at/')){
      const bytes=readUnlabelledCatalogPhoto(process.cwd(),'delivery').bytes;
      assert.ok(url.includes(createHash('sha256').update(bytes).digest('hex')));
      return new Response(bytes,{headers:{'content-type':'image/jpeg'}});
    }
    const method=url.split('/').at(-1);calls.push(method);
    if(method==='chat.postMessage') { posted=JSON.parse(options.body); assert.match(posted.text,/Symbolbild für den Bestellrabatt/); }
    return Response.json({ok:true,ts:'23.01'});
  };
  const draft={...order,slackTs:'10.01',slackThreadTs:'9.9',imageApprovalRequired:true,imagePreparationState:'product-image-missing',
    pipelineLifecycle:{manualDecision:'approved'}};
  const options={request,channel:'fixture',token:'offline',now};
  const {status,deal}=await refreshPendingDealPhoto(draft,options);
  assert.equal(status,'refreshed');
  assert.equal(deal.pendingDealImage.supersedesSlackMessageTs,draft.slackTs);
  assert.equal((await refreshPendingDealPhoto(deal,options)).status,'unchanged');
  const current={...posted,user:'bot',ts:'23.01'};
  const readThread={messages:[{user:'bot',ts:draft.slackTs},current],botUserId:'bot'};
  const recovered=await refreshPendingDealPhoto(draft,{...options,readThread});
  assert.equal(recovered.deal.slackTs,'23.01');
  assert.equal(recovered.deal.pendingDealImage.supersedesSlackMessageTs,draft.slackTs);
  const partial={botUserId:'bot',messages:[{...readThread.messages[0],
    text:'Bildvorschau nach Bearbeitung erneuert. Bitte die neue Deal-Nachricht prüfen.'}]};
  assert.equal((await refreshPendingDealPhoto(draft,{...options,readThread:partial})).reason,'photo-thread-ambiguous');
  current.edited={ts:'24.0'};
  assert.equal((await refreshPendingDealPhoto(draft,{...options,readThread})).status,'unavailable');
  assert.deepEqual(calls,['chat.update','chat.postMessage']);
  for (const candidate of [deal,{...deal,slackTs:draft.slackTs,pipelineLifecycle:draft.pipelineLifecycle}]) {
    const held=[];
    assert.deepEqual(await preparePublishedApprovedDeals([candidate],{enabled:true,blockedDeals:held}),[]);
    assert.equal(held.length,1);
  }
});

const stay = {
  id:'meta-ad-1179146878096387',brand:'Hotel Spittelberg',category:'reisen',type:'rabatt',
  url:'https://www.facebook.com/ads/library/?id=1179146878096387',source:'Meta Anzeige',originSource:'Meta Ad Library API',
  evidence:{metaAdId:'1179146878096387',pageId:'184022755643',activeAdStatus:'ACTIVE',activeAdCheckedAt:'2026-12-28T15:00:00Z',platforms:['instagram']},
  address:'Kirchberggasse 6, 1070 Wien',location:'Kirchberggasse 6, 1070 Wien',postalCode:'1070',city:'Wien',viennaVerified:true,
  title:'20 % auf Hotelaufenthalte 2027 in Wien',
  description:'Bis 31. Januar 2027 buchen und 20 % auf Hotelaufenthalte in Wien im Jahr 2027 sparen. Bei Direktbuchung gibt es zusätzlich ein Guthaben für das Restaurant.',
  expires:'2027-01-31T23:59:59.999Z',expirySource:'deal.caption.offer-window',validUntil:'2027-01-31',
  pipelineLifecycle:{manualDecision:'approved'},
};
const bellKey='hotel-reception-bell';
const bellSha='24cebdefedbd05aa7e98a92214a03a5ea38a4d1b822c2d25f37d1764327f6001';

test('only the exact approved Vienna stay can select the neutral check-in illustration',async()=>{
  const {previewSelectionVersion,dealImageAssetKeyForSelection}=await import('../scraper/deal-image-subject.js');
  const asset=readUnlabelledCatalogPhoto(process.cwd(),bellKey);
  assert.equal(asset.sha256,bellSha);
  assert.equal(asset.sourceSha256,bellSha);
  assert.equal(asset.provenanceSha256,bellSha);
  assert.deepEqual([asset.width,asset.height,asset.overlays],[1080,400,false]);
  assert.equal(previewSelectionVersion(stay),8);
  assert.equal(offerPhotoScope({...stay,expires:stay.validUntil}).key,bellKey);
  const preview=await prepareDealImagePreview(stay,{enabled:true,checkPreview:async a=>a.sha256===bellSha});
  assert.equal(preview.pendingDealImage?.key,bellKey);
  assert.equal(preview.pendingDealImage.sourceKind,'owned-catalog');
  assert.match(previewScopeNote(preview.pendingDealImage),/Symbolbild für den Hotelaufenthalt/);
  assert.ok(dealImagePreviewBlock(preview,{enabled:true}));
  assert.equal(dealImageAssetKeyForSelection(stay,{catalogVersion:2,selectionVersion:11}),'');
  for(const delta of [{id:'meta-ad-1211412704780665'},{brand:'Palais Rudolf'},{source:'Andere Anzeige'},
    {originSource:'community-submission'},{isBusiness:true},{isBusinessAdvertisement:true},{submissionId:'private'},
    {url:stay.url+'1'},{category:'essen'},{type:'gratis'},{title:stay.title.replace('20','30')},
    {description:stay.description+' Nur am Wochenende.'},{address:'Anderes Hotel'},{postalCode:'1010'},
    {location:'Anderes Hotel'},{city:'Graz'},{viennaVerified:false},{validFrom:'2027-01-01'},
    {validUntil:'2027-02-01'},{expires:'2027-02-01'},{expirySource:'unknown'},{pipelineLifecycle:{}},
    {pipelineLifecycle:{manualDecision:'rejected'}},...[{pageId:'86675789039'},{metaAdId:'1211412704780665'},
      {activeAdStatus:'INACTIVE'},{activeAdCheckedAt:''},{platforms:[]}].map(change=>({evidence:{...stay.evidence,...change}}))]) {
    const changed={...stay,...delta};
    assert.equal(offerPhotoScope(changed),null);
    assert.equal(dealImageAssetKeyForSelection(changed,{catalogVersion:2,selectionVersion:8}),'');
    assert.equal(dealImagePreviewBlock({...preview,...delta},{enabled:true}),null);
    if(changed.category==='reisen')assert.equal(previewSelectionVersion(changed),11);
  }
});

test('the hotel illustration needs its own text grant, public byte match and per-offer receipt',async t=>{
  const {default:fs}=await import('node:fs');
  const {default:path}=await import('node:path');
  const {default:os}=await import('node:os');
  const {textPhotoGrant,mayGenerate}=await import('../scraper/automatic-photo-approval.js');
  const {AUTOMATIC_PHOTO_NOTICE}=await import('../scraper/slack-digest-utils.js');
  const {inspectBoundOriginalPhoto}=await import('./original-deal-photo.mjs');
  const {photoDigest}=await import('./deal-photo-contract.mjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'hotel-photo-scope-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'docs/assets'),{recursive:true});
  for(const name of ['deal-image-pilot','blog']) fs.symlinkSync(path.resolve('docs/assets',name),path.join(root,'docs/assets',name));
  const flags={FREEFINDER_AUTOMATIC_DEAL_PHOTOS:'1',FREEFINDER_GENERATED_DEAL_PHOTOS:'0',FREEFINDER_DEAL_IMAGE_PILOT:'1'};
  for(const [key,value] of Object.entries(flags)){
    const old=process.env[key];
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
    process.env[key]=value;
  }
  const now=new Date('2026-12-28T17:30:00Z');
  const d={...stay,imageApprovalRequired:true,imagePreparationState:'product-image-missing',validity:{status:'ok'},
    slackTs:'1798473001.123456',slackThreadTs:'1798473000.123456',pipelineLifecycle:{stage:'manually-approved',
      manualDecision:'approved',manualDecisionUser:'fixture',manualDecisionAt:'2026-12-28T17:29:00Z'}};
  const grant=textPhotoGrant(d,{botUserId:'bot',messages:[{user:'bot',thread_ts:d.slackThreadTs,ts:d.slackTs,
    text:'Deal-ID: '+d.id+' :camera: '+AUTOMATIC_PHOTO_NOTICE}]},{decision:'approved',source:'reaction-scan',user:'fixture'});
  assert.ok(grant);
  assert.ok(!mayGenerate(d));
  const asset=readUnlabelledCatalogPhoto(root,bellKey);
  let good=false;
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push([url,options.method]);
    return new Response(good?asset.bytes:Buffer.from('different'),{headers:{'content-type':'image/jpeg'}});
  });
  const publish=proof=>preparePublishedApprovedDeals([d],{root,now,enabled:true,photoGrants:new Map([[d.slackTs,proof]])});
  assert.deepEqual(await publish(null),[]);
  assert.deepEqual(await publish({...grant,id:'meta-ad-1211412704780665'}),[]);
  assert.deepEqual(calls,[]);
  assert.deepEqual(await publish(grant),[]);
  good=true;
  const [published]=await publish(grant);
  assert.deepEqual(calls,[[asset.previewURL,'GET'],[asset.previewURL,'GET']]);
  assert.equal(published.approvedDealImage.selectionVersion,8);
  assert.equal(published.approvedDealImage.assetKey,bellKey);
  assert.equal(published.photoUrl,'https://freefinder.at/assets/approved-deal-photos/'+photoDigest(d.id).slice(0,16)+'-'+bellSha+'.jpg');
  const {review}=await inspectBoundOriginalPhoto(published,{root});
  assert.equal(review.dealId,d.id);
  assert.equal(review.sourceURL,asset.previewURL);
  assert.equal(review.kind,'editorial-illustration');
  assert.equal(review.showsActualProduct,false);
  assert.equal(review.sha256,bellSha);
  assert.equal(review.ownedCatalog.assetKey,bellKey);
  assert.equal(review.generation,undefined);
  assert.equal(review.generatedVisualReview,undefined);
  await assert.rejects(inspectBoundOriginalPhoto({...published,address:'Andere Filiale'},{root}));
});
