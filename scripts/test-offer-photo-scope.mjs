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
