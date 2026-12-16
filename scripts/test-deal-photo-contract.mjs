import assert from 'node:assert/strict';
import {approvedDealPhotoURL, inspectOriginalJPEG, photoDigest, photoSubjectHash} from './deal-photo-contract.mjs';
import {normalizeLiveDealEdit, applyLiveDealEditsToBundle, upsertLiveDealEdit} from './live-deal-edits-lib.mjs';
const url=`https://freefinder.at/assets/approved-deal-photos/${photoDigest('demo').slice(0,16)}-${'a'.repeat(64)}.jpg`;
assert.equal(approvedDealPhotoURL(url,'demo'),url);
for(const raw of [url+'?x=1',url+'#x',url.replace('https:','http:'),url.replace('freefinder.at/','freefinder.at.evil/'),'https://instagram.com/photo.jpg']) assert.equal(approvedDealPhotoURL(raw,'demo'),'');
assert.equal(approvedDealPhotoURL(url,'another'),'');
assert.equal(normalizeLiveDealEdit({dealId:'demo',photoUrl:url}).photoUrl,url);
assert.equal(normalizeLiveDealEdit({dealId:'demo',photoUrl:'https://untrusted.test/photo.jpg'}).photoUrl,'');
let store={edits:[{dealId:'demo',title:'Approved title',hidden:false},{dealId:'hidden',hidden:true}]};
store=upsertLiveDealEdit(store,{dealId:'demo',photoUrl:url});
assert.equal(store.edits.find(e=>e.dealId==='demo').title,'Approved title');
assert.equal(store.edits.find(e=>e.dealId==='hidden').hidden,true);
const feed={deals:[{id:'demo',title:'Raw title',brand:'Cafe',votes:42},{id:'untouched',title:'Other'}]};
const result=applyLiveDealEditsToBundle(feed,store);
assert.equal(result.bundle.deals[0].photoUrl,url);
assert.equal(result.bundle.deals[0].votes,42);
assert.equal(result.bundle.deals[1].title,'Other');
assert.equal(applyLiveDealEditsToBundle(result.bundle, {edits:[{dealId:'demo',photoUrl:''}]}).bundle.deals[0].photoUrl,'');
const jpegHeader = Buffer.from([0xff,0xd8,0xff,0xc0,0,8,8,0x03,0x20,0x04,0xb0,1,0xff,0xd9]);
assert.deepEqual(inspectOriginalJPEG(jpegHeader),{width:1200,height:800});
const exif = Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe1,0,2]),jpegHeader.subarray(2)]);
assert.throws(()=>inspectOriginalJPEG(exif),/EXIF/);
for(const input of [Buffer.alloc(0),Buffer.from('not an image'),Buffer.alloc(1_500_001)]) assert.throws(()=>inspectOriginalJPEG(input));
console.log('Approved photo URL, per-deal binding, persistent edits and byte limits PASS');

// Frozen public source and approval metadata, independent of the current feed.
const dealId='power-food-84e29363984e';
const sha256='4f0958b0b377f011084ac300bf477396c6fc35ebb9c9e199ce4001879202de9f';
const photoUrl=`https://freefinder.at/assets/approved-deal-photos/${photoDigest(dealId).slice(0,16)}-${sha256}.jpg`;
const approvedDealImage={version:1,status:'locked',catalogVersion:2,selectionVersion:8,
  photoUrl,sha256,assetKey:'fish-grilled-salmon',kind:'editorial-illustration',approvedAt:'2026-12-16T20:50:36.022Z'};
const originalTitle='Lachsfilet vom Grill & Beilage + 1 Softdrink 0,2 l: Mehr als 27 % Rabatt';
const textSample=originalTitle+' Gutschein. Gültig bis 05.01.2027 in allen teilnehmenden Restaurants in Österreich. Nicht gültig an Autobahnraststätten. Serviervorschlag';
const evidence={textSample,contentHash:photoDigest(textSample),sourceUrl:'https://www.nordsee.com/at/coupons',
  media:{review:{couponCode:'ATW187'},cardSha256:'f97add66bece976c86d9957c3189870976b9c5a62187589c2608f41e54bc5358'}};
const original={id:dealId,category:'essen',brand:'NORDSEE',source:'NORDSEE',originSource:'power-official-food',
  url:evidence.sourceUrl,title:originalTitle,description:'Details werden ergänzt. '+textSample,validUntil:'2027-01-05',
  pipelineLifecycle:{stage:'published',manualDecision:'approved'},evidence,photoUrl,approvedDealImage};
const binding=photoSubjectHash(original);
assert.equal(binding,'bed3ec030f8892f2f15c324d10bfda58885d726ab378b31f80324d91be6efef8');
const title='Lachsfilet, Beilage, 1 Softdrink 0,2l: mehr als 27% (Coupon)';
const originalStore={edits:[{dealId,photoUrl,approvedDealImage,photoSubjectHash:binding}]};
const updatedStore=upsertLiveDealEdit(originalStore,{dealId,title});
const replay=d=>applyLiveDealEditsToBundle([d],updatedStore).bundle[0];
const corrected=replay(original);
assert.equal(corrected.title,title);
assert.equal(photoSubjectHash(corrected),binding);
assert.equal(corrected.photoUrl,photoUrl);
assert.deepEqual(corrected.approvedDealImage,approvedDealImage);
assert.deepEqual(replay(corrected),corrected);
assert.equal(replay({...original,description:textSample}).photoUrl,photoUrl);
for(const change of [{title:title+' heute'},{title:title.replace('27','37')},{title:title.replace('0,2','0,5')},
  {description:textSample+' Nur online.'},{validUntil:'2027-01-06'},{brand:'Andere Marke'},{url:evidence.sourceUrl+'/'},
  {evidence:{...evidence,textSample:textSample+' geändert'}},{evidence:{...evidence,contentHash:'0'.repeat(64)}},
  {evidence:{...evidence,media:{...evidence.media,cardSha256:'0'.repeat(64)}}},
  {evidence:{...evidence,media:{...evidence.media,review:{couponCode:'ATW188'}}}},
  {pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved'}},
  {pipelineLifecycle:{stage:'published',manualDecision:'rejected'}},{approvedDealImage:null},
  {approvedDealImage:{...approvedDealImage,approvedAt:'2026-12-16T20:50:36.023Z'}}])
  assert.notEqual(photoSubjectHash({...corrected,...change}),binding);
assert.equal(replay({...original,description:'Falscher Artikel'}).photoUrl,'');
console.log('Exact reviewed coupon headline keeps the published receipt and rejects changed terms PASS');
