import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ownerGalleryGrant,prepareOwnerGalleryImage} from '../scraper/owner-gallery-approval.js';
import {readUnlabelledCatalogPhoto} from '../scraper/owned-catalog-photos.js';
import {inspectBoundOriginalPhoto} from './original-deal-photo.mjs';
import {applyLiveDealEditsToBundle,loadLiveDealEditStore} from './live-deal-edits-lib.mjs';
import {projectEnrichmentDeal} from '../scraper/deal-enrichment-state.js';
import {stampDealsFeedBundle} from './deals-feed-contract.mjs';
import {validateOriginalDealPhotos} from './validate-original-deal-photos.mjs';
import {needsOwnerGalleryRetry,reviewedBakeryCalendarDay,reviewedGenusszeitCalendar,reviewedFleischmarktOpening} from '../scraper/owner-gallery-offers.js';

import {prepareCommunityApproval} from '../scraper/community-review-utils.js';
import {enrichMap} from './deal-map-enrichment.mjs';
import {validateDealsForSlack} from '../scraper/deal-validity-agent.js';
const now = new Date('2026-12-08T19:00:00Z');
const prototype = {
  id:'g2-105k1g7', brand:'Haveli Express', url:'https://www.haveli-express.at/',
  title:'20 % auf Speisen bei Abholung', description:'Nur Speisen, keine Mittagsaktionen.',
  slackTs:'1796505349.082189',slackThreadTs:'1796505346.048339',category:'essen',
  imageApprovalRequired:true,validUntil:'2026-12-31',validity:{status:'warning'},
  pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved',manualDecisionAt:'2026-12-08T16:55:07Z',manualDecisionUser:'U0AF1SYRBQD'},
};

const genusszeitTime=new Date('2026-12-09T08:05:00Z');
const oldGenusszeit = {...prototype, id:'community:0bc825e3-86b3-462b-ac42-3fe02fd74ef3',
  submissionId:'0bc825e3-86b3-462b-ac42-3fe02fd74ef3', originSource:'community-submission',
  brand:'INTERSPAR-Restaurant huma eleven',url:'https://www.interspar.at/gastronomie/genusszeit',
  slackTs:'1796486889.717309',slackThreadTs:'1796486889.591779',
  title:'INTERSPAR Simmering: Genusszeit ab 16 Uhr',description:'INTERSPAR-Restaurant im huma eleven, Landwehrstraße 6, 1110 Wien.',
  distance:'Landwehrstraße 6, 1110 Wien', validUntil:'', expires:'k.A.',type:'rabatt',
  approvalBlock:{checkedAt:'2026-12-05T16:57:04Z',reasons:['Community-Aktionszeitraum unklar: kein Ablaufdatum angegeben.']}};
test('dated Genusszeit review preserves the original one-time approval, expires, and maps the restaurant rather than another tenant',async()=>{
  const ready = reviewedGenusszeitCalendar(oldGenusszeit,genusszeitTime);
  assert.equal(ready.validFrom,'2026-12-09');assert.equal(ready.validUntil,'2026-12-12');
  assert.match(ready.description,/Sa bis 17:30 Uhr.*Laut INTERSPAR-Wochenplan/);
  assert.equal(ownerGalleryGrant(ready,genusszeitTime).key,'restaurant-buffet');
  assert.equal(ownerGalleryGrant(oldGenusszeit,genusszeitTime),null);
  assert.equal(needsOwnerGalleryRetry(oldGenusszeit,genusszeitTime),true);
  assert.equal(needsOwnerGalleryRetry(oldGenusszeit,new Date('2026-12-12T16:30:00Z')),false);
  for (const patch of [
    {validUntil:'2026-12-13'}, {slackFormEditTs:'1796486890.010201'}, {slackThreadTs:'1.0'},
    {pipelineLifecycle:{...prototype.pipelineLifecycle,manualDecisionUser:'UOTHER'}},
  ]) {
    const different={...oldGenusszeit,...patch};
    assert.equal(reviewedGenusszeitCalendar(different,genusszeitTime),different);
  }
  const communityReady=prepareCommunityApproval(ready,genusszeitTime);
  assert.equal(communityReady.communityApprovalIssue,'');
  const v=await validateDealsForSlack([communityReady],{now:genusszeitTime,communityApproval:true,
    inspectDealUrlHealth:async url=>({ok:true,status:200,finalUrl:url,dateHints:{},contentHints:{}})});
  assert.equal(v.allowedDeals.length,1,JSON.stringify(v.results[0].decision));
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const r=await enrichMap({deals:v.allowedDeals,map:{locations:[]},catalog:read('reviews/map-location-catalog.json'),
    reviewed:read('reviews/map-addresses.json'),now:genusszeitTime,maxRequests:0});
  assert.deepEqual(r.map.locations.filter(loc=>loc.dealIds?.includes(ready.id)).map(loc=>loc.id),['interspar-restaurant-huma-eleven']);
});

const opening = new Date('2026-12-09T10:10:00Z');
const oldTopf = {...prototype, id:'community:c359a875-171a-4284-935b-232e4071fa9b',
  submissionId:'c359a875-171a-4284-935b-232e4071fa9b', originSource:'community-submission',
  brand:'Topf & Deckel', url:'https://topfdeckel.at/standorte/fleischmarkt',
  slackTs:'1796331439.490999', slackThreadTs:'1796331439.370779',
  title:'Suppe oder Getränk gratis zur Hauptspeise bei Topf & Deckel Fleischmarkt',
  description:'Eröffnungsaktion nur in der Filiale Fleischmarkt: Vom 7. bis 18. Dezember.',
  address:'Fleischmarkt 28, 1010 Wien', validFrom:'2026-12-07', validUntil:'2026-12-18'};
test('Fleischmarkt date correction applies to one approved card, with the exact branch map',async()=>{
  const ready=reviewedFleischmarktOpening(oldTopf,opening);
  assert.equal(ready.validFrom,'2026-12-09');
  assert.equal(ready.validUntil,'2026-12-18');
  assert.equal(ready.expiresOriginal,'09.12.2026 bis 18.12.2026');
  assert.match(ready.description,/11 bis 15 Uhr.*Kauf einer Hauptspeise/);
  assert.equal(ownerGalleryGrant(ready,opening).key,'bowl');
  assert.equal(ownerGalleryGrant(oldTopf,opening),null);
  assert.equal(reviewedFleischmarktOpening(oldTopf,new Date('2026-12-09T09:59:59Z')),oldTopf);
  for (const patch of [
    {address:'Schottengasse 3, 1010 Wien'}, {slackTs:'1796331439.491000'},
    {slackFormEditTs:'1796331440.001000'}, {validFrom:'2026-12-08'}, {validUntil:'2026-12-19'},
    {pipelineLifecycle:{...prototype.pipelineLifecycle,manualDecisionUser:'UOTHER'}},
  ]) {
    const different={...oldTopf,...patch};
    assert.equal(reviewedFleischmarktOpening(different,opening),different);
  }
  assert.equal(needsOwnerGalleryRetry({...oldTopf,approvalBlock:{checkedAt:'2026-12-09T09:59:00Z',
    reasons:['Bildfreigabe ausstehend: Foto fehlt.']}},opening),true);
  const communityReady=prepareCommunityApproval(ready,opening);
  assert.equal(communityReady.communityApprovalIssue,'');
  const v=await validateDealsForSlack([communityReady],{now:opening,communityApproval:true,
    inspectDealUrlHealth:async url=>({ok:true,status:200,finalUrl:url,dateHints:{},contentHints:{}})});
  assert.equal(v.allowedDeals.length,1,JSON.stringify(v.results[0].decision));
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const r=await enrichMap({deals:v.allowedDeals,map:{locations:[]},catalog:read('reviews/map-location-catalog.json'),
    reviewed:read('reviews/map-addresses.json'),now:opening,maxRequests:0});
  assert.deepEqual(r.map.locations.filter(loc=>loc.dealIds?.includes(ready.id)).map(loc=>loc.id),['topf-deckel-fleischmarkt-28']);
});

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

test('exact unmodified gallery card with a stale image hold gets a retry slot, not an approval',()=>{
  const ready={...prototype, pipelineLifecycle:undefined,
    approvalBlock:{checkedAt:'2026-12-08T16:55:50Z',reasons:['Bildfreigabe ausstehend: Ein passendes Produktfoto fehlt.']}};
  const scanTime=new Date('2026-12-08T19:40:00Z');
  assert.equal(needsOwnerGalleryRetry(ready,scanTime),true);
  for(const modification of [
    {id:'other'},{validUntil:'2026-12-30'},{slackTs:'1796505349.082190'},{slackFormEditTs:'1796505350.000000'},
    {title:'10 % auf Speisen bei Abholung'},{photoUrl:'https://example.test/other.jpg'},
    {approvalBlock:{...ready.approvalBlock,checkedAt:'2026-12-08T19:38:00Z'}},
    {approvalBlock:{...ready.approvalBlock,reasons:['Angebotsbeleg ausstehend: Bedingungen unklar']}},
  ]) assert.equal(needsOwnerGalleryRetry({...ready,...modification},scanTime),false);
  assert.equal(needsOwnerGalleryRetry(ready,new Date('2026-12-31T23:00:00Z')),false);
  assert.equal(ownerGalleryGrant(ready,scanTime),null,'prioritization never substitutes for the Slack reaction');
});

test('gallery photos survive enrichment projection, live edit replay and final push verification without overlays',async(t)=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'owner-gallery-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const dir of ['docs/assets/blog/photos','docs/assets/deal-image-pilot']){
    fs.mkdirSync(path.join(root,dir),{recursive:true});
  }
  for(const f of ['docs/assets/blog/photos/sources.json','docs/assets/deal-image-pilot/catalog-unlabelled.json'])fs.copyFileSync(f,path.join(root,f));
  const freiherz = {...prototype, id:'meta-ig-17985483531004896',brand:'Freiherz',url:'https://www.instagram.com/p/DgfikGWMXMf/',
    slackTs:'1796319007.657359',slackThreadTs:'1796319007.495139',
    title:'Kinder essen gratis',description:'Sonntags für Kinder bis zwölf Jahre, wenn die Begleitung selbst Essen bestellt.'};
  const nascheck={...prototype,id:'meta-ig-18102211919690934',brand:'Nascheck',url:'https://www.instagram.com/reel/DgqUWy8uXL2/',
    slackTs:'1796689175.564789',slackThreadTs:'1796689175.450799',title:'Waffel um 3 €',description:'Waffel mit einem Topping.',validUntil:'2026-12-11'};
  const bakery=reviewedBakeryCalendarDay({...prototype,id:'instagram-ai-611b93513908',brand:'Bäckerei DerMann',
    url:'https://www.instagram.com/reel/Dgkzm5FifCv/',slackTs:'1796515707.464979',slackThreadTs:'1796515707.387669',
    title:'4+1 Topfen- und Nougatbällchen',description:'Ab 16:00 Uhr in der Perfektastraße 100.',validFrom:'2026-12-18',validUntil:''});
  assert.equal(bakery.validOn,'2026-12-18');
  assert.equal(bakery.expires,'2026-12-18T22:59:59.999Z');
  for(const [key,row,instant] of [['indian-meal',prototype],['family-lunch',freiherz],['nascheck-bubble-waffle',nascheck],['topfen-nougat-baellchen',bakery],['restaurant-buffet',reviewedGenusszeitCalendar(oldGenusszeit,genusszeitTime),genusszeitTime],['bowl',reviewedFleischmarktOpening(oldTopf,opening),opening]]) {
    const at = instant || now;
    const deal={...row,approvalPublicationMode:'two-stage-v1',enrichmentFields:['description']};
    const asset=readUnlabelledCatalogPhoto(process.cwd(),key);
    for(const f of [`docs/assets/blog/photos/${key}.jpg`,`docs/assets/deal-image-pilot/${asset.file}`])fs.copyFileSync(f,path.join(root,f));
    const hold=await prepareOwnerGalleryImage(deal,{root,now:at,checkPreview:async()=>false});
    assert.equal(hold,deal);
    const newAsset=['nascheck-bubble-waffle','topfen-nougat-baellchen'].includes(key);
    const prepared=await prepareOwnerGalleryImage(deal,{root,now:at,checkPreview:async(a)=>a.sha256===asset.sha256
      && (!newAsset || new URL(a.previewURL).hostname==='raw.githubusercontent.com')});
    assert.equal(prepared.approvedDealImage.assetKey,key);
    assert.deepEqual(prepared.pipelineLifecycle,deal.pipelineLifecycle);
    assert.equal(prepared.description,deal.description);
    const inspected=await inspectBoundOriginalPhoto(prepared,{root});
    assert.ok(inspected.bytes.equals(asset.bytes));
    assert.equal(inspected.review.showsActualProduct,false);
    assert.equal(inspected.review.renderedDisclosure,undefined);
    const edit=loadLiveDealEditStore(path.join(root,'docs/live-deal-edits.json')).edits.find(x=>x.dealId===deal.id);
    assert.equal(edit.photoUrl,prepared.photoUrl);
    const projected=projectEnrichmentDeal(prepared);
    assert.ok(projected.description.startsWith('Details werden ergänzt.'));
    const replay=applyLiveDealEditsToBundle({deals:[projected]},{edits:[edit]},{checkedAt:at.toISOString()});
    const stamped=stampDealsFeedBundle(replay.bundle,{nowIso:at.toISOString(),redemptionManifest:null});
    assert.equal(stamped.deals[0].photoUrl,prepared.photoUrl);
    const verification=await validateOriginalDealPhotos(stamped.deals,{root});
    assert.equal(verification.errors,0,JSON.stringify(verification));
    const replacedProduct={...stamped.deals[0],title:'Neuer anderer Deal',description:'Drei Getränke gratis'};
    assert.equal((await validateOriginalDealPhotos([replacedProduct],{root})).errors,1);

  }
});
