import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {prepareOriginalPhoto,writePreparedOriginalPhoto} from './original-deal-photo.mjs';
import {photoSubjectHash} from './deal-photo-contract.mjs';
import {validateOriginalDealPhotos} from './validate-original-deal-photos.mjs';
import {createOwnerPhotoReplacementDecision,ownerPhotoReplacementDecision} from './owner-photo-replacements.mjs';

const beforeTime = new Date('2026-11-25T18:00:00Z');
const afterTime = new Date('2026-11-26T18:00:00Z');
const deal = {id:'owner-photo-test',title:'Gratis Kaffee',brand:'Test Café',description:'Ein Kaffee gratis.',
  category:'kaffee',url:'https://merchant.example/coffee'};

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'owner-photo-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  async function photo(color,at) {
    const bytes = await sharp({create:{width:1200,height:800,channels:3,background:color}}).jpeg().toBuffer();
    const prepared = await prepareOriginalPhoto(deal,{dealId:deal.id,sourceURL:'https://merchant.example/coffee.jpg',
      rights:'merchant-permission',rightsEvidence:'offline test fixture',reviewedBy:'offline test',
      matchesOffer:true,showsActualProduct:true,cropChecked:true},bytes,at);
    const output = {...deal,photoUrl:prepared.photoUrl || prepared.review.photoUrl,
      approvedDealImage:{version:1,status:'locked',photoUrl:prepared.review.photoUrl,sha256:prepared.review.sha256,
        assetKey:'coffee',kind:'merchant-photo',approvedAt:at.toISOString()}};
    prepared.review.subjectHash = photoSubjectHash(output);
    writePreparedOriginalPhoto(root,prepared);
    return output;
  }
  const before = await photo('#a96e31',beforeTime), after = await photo('#32110a',afterTime);
  const decision = createOwnerPhotoReplacementDecision({before,after,root,reason:'Explicit owner photo correction',
    reviewedBy:'Offline test',reviewedAt:afterTime.toISOString()});
  const manifest = path.join(root,'reviews/owner-photo-replacements.json');
  const save = (decisions=[decision]) => fs.writeFileSync(manifest,JSON.stringify({version:1,decisions}));
  const validate = candidate => validateOriginalDealPhotos([candidate || after],{root,previousDeals:[before]});
  return {root,before,after,decision,manifest,save,validate};
}

test('only an exact owner decision allows a replacement, preserving the locked photo checks',async t=>{
  const f = await fixture(t);
  assert.equal((await f.validate()).results[0].reason,'locked-photo-changed-after-approval');
  f.save();
  const result = await f.validate();
  assert.equal(result.errors,0);
  assert.equal(result.results[0].ownerReplacementDecisionSha256,f.decision.decisionSha256);
  assert.deepEqual(ownerPhotoReplacementDecision(f.before,f.after,{root:f.root}),f.decision);
  assert.equal((await f.validate({...f.after,title:'Gratis Pizza',category:'essen'})).errors,1);
});

test('wrong previous state, next state, deal ID and removed locks cannot reuse a decision',async t=>{
  const f = await fixture(t); f.save();
  const changedBefore = {...f.before,approvedDealImage:{...f.before.approvedDealImage,approvedAt:'2026-11-25T17:00:00.000Z'}};
  assert.equal(ownerPhotoReplacementDecision(changedBefore,f.after,{root:f.root}),null);
  for (const candidate of [{...f.after,id:'different'},
    {...f.after,photoUrl:f.before.photoUrl},
    {...f.after,approvedDealImage:{...f.after.approvedDealImage,approvedAt:'2026-11-26T17:00:00.000Z'}},
    {...f.after,approvedDealImage:undefined},{...f.after,photoUrl:''}]) {
    assert.equal(ownerPhotoReplacementDecision(f.before,candidate,{root:f.root}),null);
  }
});

test('tampered manifest and malformed or future review times fail closed',async t=>{
  const f = await fixture(t);
  for (const patch of [{reason:'Changed after review'},{reviewedAt:'not-a-time'},
    {authorization:'automatic'},{reviewedBy:''},{afterReviewSha256:'a'.repeat(64)}]) {
    f.save([{...f.decision,...patch}]);
    assert.equal((await f.validate()).results[0].reason,'locked-photo-changed-after-approval');
  }
  assert.throws(()=>createOwnerPhotoReplacementDecision({...f,reason:'Test',reviewedBy:'Test',reviewedAt:'not-a-time'}));
  const future = createOwnerPhotoReplacementDecision({...f,reason:'Test',reviewedBy:'Test',reviewedAt:'2099-01-01T00:00:00.000Z'});
  f.save([future]);
  assert.equal((await f.validate()).errors,1);
  const earlier = createOwnerPhotoReplacementDecision({...f,reason:'Test',reviewedBy:'Test',reviewedAt:'2020-01-01T00:00:00.000Z'});
  f.save([earlier]);
  assert.equal((await f.validate()).errors,1);
});

test('both old and new exact review receipt bytes are pinned',async t=>{
  for (const which of ['before','after']) {
    const f = await fixture(t); f.save();
    const receipt = path.join(f.root,'reviews/deal-photos',path.basename(new URL(f[which].photoUrl).pathname)+'.json');
    fs.appendFileSync(receipt,'\n');
    assert.equal((await f.validate()).results[0].reason,'locked-photo-changed-after-approval');
  }
});

test('an authorized transition still rejects missing or corrupted replacement image bytes',async t=>{
  const f = await fixture(t); f.save();
  const file = path.join(f.root,'docs/assets/approved-deal-photos',path.basename(new URL(f.after.photoUrl).pathname));
  fs.appendFileSync(file,'changed');
  assert.equal((await f.validate()).results[0].reason,'original-photo-integrity-failed');
  fs.rmSync(file);
  assert.equal((await f.validate()).results[0].reason,'photo-review-or-file-missing');
});

test('duplicate decisions and symlinked decision files fail closed',async t=>{
  const f = await fixture(t); f.save([f.decision,f.decision]);
  assert.equal((await f.validate()).errors,1);
  f.save();
  const real = f.manifest+'.real'; fs.renameSync(f.manifest,real); fs.symlinkSync(real,f.manifest);
  assert.equal((await f.validate()).errors,1);
});

test('append-only decisions allow a later different exact transition without overwriting history',async t=>{
  const f = await fixture(t);
  const back = {...f.before,approvedDealImage:{...f.before.approvedDealImage,approvedAt:'2026-11-27T18:00:00.000Z'}};
  const second = createOwnerPhotoReplacementDecision({before:f.after,after:back,root:f.root,
    reason:'Second explicit correction',reviewedBy:'Offline test',reviewedAt:'2026-11-27T18:00:00.000Z'});
  f.save([f.decision,second]);
  assert.equal((await f.validate()).errors,0);
  assert.deepEqual(ownerPhotoReplacementDecision(f.after,back,{root:f.root}),second);
  assert.equal(ownerPhotoReplacementDecision(f.before,back,{root:f.root}),null);
});
