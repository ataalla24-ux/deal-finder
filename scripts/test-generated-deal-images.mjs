import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {prepareGeneratedDealImagePreview,generatedDealImageKey,validatePreparedGeneratedImages,GENERATED_IMAGE_CACHE,generatedImageModelAvailable} from '../scraper/generated-deal-images.js';
import {DEAL_IMAGE_GENERATION_URL,DEAL_IMAGE_GENERATION_MODEL} from '../scraper/ai-credit-budget.js';
import {generatedPhotoApproval,photoDigest} from './deal-photo-contract.mjs';
import {inspectBoundOriginalPhoto} from './original-deal-photo.mjs';

const now=new Date('2026-11-27T20:00:00Z');
const deal={id:'specific-donut',title:'Gratis Donut',brand:'Fixture Bakery',category:'essen',url:'https://example.test/donut',description:'Ein Donut gratis, einmal pro Person.'};
const checks=['matchesSubject','specificEnough','noContradictions','cropComplete','labelReadable','notMisleading'];
const image=await sharp({create:{width:1536,height:1024,channels:3,background:'#b79472'}}).jpeg().toBuffer();
const read=root=>JSON.parse(fs.readFileSync(path.join(root,GENERATED_IMAGE_CACHE)));
const options=root=>({root,now,apiKey:'offline-fixture',batch:{used:0,paused:false},checkPreview:async()=>false,checkModelAccess:async()=>true});
const fixture=fn=>async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'specific-image-'));try{await fn(root);}finally{fs.rmSync(root,{recursive:true,force:true});}};

function provider({target=deal,rejectVision=false,pauseVision=false,unlabelled=false,override={},eligible=true}={}) {
  const calls=[];
  const request=async(url,init,opts)=>{
    const body=JSON.parse(init.body);calls.push({url,body,opts});
    if(url===DEAL_IMAGE_GENERATION_URL) {
      assert.equal(opts.imageGenerationKey,generatedDealImageKey(target,{unlabelled}));
      assert.match(body.prompt,/ring donut/);
      return Response.json({data:[{b64_json:image.toString('base64')} ]});
    }
    const name=body.response_format.json_schema.name;
    if(name==='deal_photo_visual_review'&&pauseVision) throw Object.assign(Error('budget'),{code:'free_credit_budget_deferred',budgetReason:'shared-spend-limit'});
    const result=name==='deal_photo_brief'
      ? {eligible,visualSubject:'A single ring donut with a visible central hole',requiredFeatures:['ring donut'],avoidFeatures:['cake','restaurant interior']}
      : {...Object.fromEntries((unlabelled?body.response_format.json_schema.schema.required:checks).map(key=>[key,true])),
        ...(rejectVision?{matchesSubject:false}:{}),...override};
    return Response.json({model:body.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]});
  };
  return {calls,request};
}

test('specific image is generated, visually checked, published first and reused without another model call',fixture(async root=>{
  const f=provider(),opts={...options(root),request:f.request};
  const staged=await prepareGeneratedDealImagePreview(deal,opts);
  assert.equal(staged.imagePreparationState,'waiting-publication');
  assert.equal(staged.pendingDealImage,undefined);
  assert.equal(f.calls.length,3);
  const row=read(root).entries[generatedDealImageKey(deal)];
  assert.equal(row.status,'ready');
  assert.equal(Object.hasOwn(row,'visualReviewIssues'),false);
  assert.ok(row.generatedDealImage.visualSubject.includes('donut'));
  const validated=await validatePreparedGeneratedImages({root});
  assert.equal(validated.inputs.length,3);
  const ready=await prepareGeneratedDealImagePreview({...deal,validUntil:'2027-02-01',address:'Wien'},
    {...opts,request:async()=>assert.fail('ready image must not be regenerated'),checkPreview:async asset=>{
      assert.equal(asset.sha256,row.sha256);return true;
    }});
  assert.equal(ready.pendingDealImage.version,3);
  assert.equal(ready.pendingDealImage.previewURL,row.photoUrl);
  assert.equal(ready.pendingDealImage.draftContextHash,row.inputHash);
  assert.notEqual(generatedDealImageKey({...deal,title:'Gratis Schoko-Donut'}),row.generationKey);
}));

test('a rejected product/crop never reaches Slack and is not regenerated on each dispatch',fixture(async root=>{
  const f=provider({rejectVision:true});
  const result=await prepareGeneratedDealImagePreview(deal,{...options(root),request:f.request});
  assert.equal(result.imagePreparationState,'review-held');
  assert.equal(result.pendingDealImage,undefined);
  assert.equal(read(root).entries[generatedDealImageKey(deal)].status,'held');
  assert.deepEqual(read(root).entries[generatedDealImageKey(deal)].visualReviewIssues,['false:matchesSubject']);
  await validatePreparedGeneratedImages({root});
  await prepareGeneratedDealImagePreview(deal,{...options(root),request:async()=>assert.fail('held generation must not spend again')});
}));

test('a successful generation survives a later review-budget pause without buying another image',fixture(async root=>{
  const first=provider({pauseVision:true});
  assert.equal((await prepareGeneratedDealImagePreview(deal,{...options(root),request:first.request})).imagePreparationState,'budget-paused');
  const row=read(root).entries[generatedDealImageKey(deal)];
  assert.equal(row.status,'generated');
  assert.equal(Object.hasOwn(row,'visualReviewIssues'),false);
  assert.ok(fs.existsSync(path.join(root,row.stagingFile)));
  await validatePreparedGeneratedImages({root});
  const second=provider();
  const result=await prepareGeneratedDealImagePreview(deal,{...options(root),now:new Date(+now+2*3600000),request:second.request});
  assert.equal(result.imagePreparationState,'waiting-publication');
  assert.equal(second.calls.length,1);
  assert.equal(second.calls[0].body.response_format.json_schema.name,'deal_photo_visual_review');
  assert.equal(read(root).entries[generatedDealImageKey(deal)].status,'ready');
}));

test('asset tampering and missing credentials cannot trigger a generic substitute',fixture(async root=>{
  const noKey=await prepareGeneratedDealImagePreview(deal,{...options(root),apiKey:'',request:async()=>assert.fail('no key')});
  assert.equal(noKey.imagePreparationState,'budget-paused');
  const f=provider();await prepareGeneratedDealImagePreview(deal,{...options(root),request:f.request});
  const row=read(root).entries[generatedDealImageKey(deal)];
  fs.writeFileSync(path.join(root,'docs',new URL(row.photoUrl).pathname),'bad');
  await assert.rejects(validatePreparedGeneratedImages({root}));
  const invalid=await prepareGeneratedDealImagePreview(deal,{...options(root),request:async()=>assert.fail('do not regenerate damaged immutable assets')});
  assert.equal(invalid.imagePreparationState,'review-held');
  assert.equal(invalid.pendingDealImage,undefined);
}));

test('an unresolved provider generation is held without a second paid request',fixture(async root=>{
  const f=provider();
  const first=async(url,init,options)=>url===DEAL_IMAGE_GENERATION_URL
    ? Promise.reject(Object.assign(Error('timeout'),{code:'free_credit_budget_deferred',budgetReason:'request-or-ledger-unavailable'}))
    : f.request(url,init,options);
  await prepareGeneratedDealImagePreview(deal,{...options(root),request:first});
  const second=async()=>{throw Object.assign(Error('claimed'),{code:'free_credit_budget_deferred',budgetReason:'image-generation-already-dispatched'});};
  const result=await prepareGeneratedDealImagePreview(deal,{...options(root),now:new Date(+now+2*3600000),request:second});
  assert.equal(result.imagePreparationState,'review-held');
  assert.equal(read(root).entries[generatedDealImageKey(deal)].reason,'generation-recovery-required');
}));

test('cached-only approval never starts image preparation',fixture(async root=>{
  const previous=process.env.APPROVAL_COPY_CACHE_ONLY;
  process.env.APPROVAL_COPY_CACHE_ONLY='1';
  try {
    const result=await prepareGeneratedDealImagePreview(deal,{...options(root),request:async()=>assert.fail('cached approval must not spend')});
    assert.equal(result.imagePreparationState,'budget-paused');
    assert.equal(fs.existsSync(path.join(root,GENERATED_IMAGE_CACHE)),false);
  } finally {
    if(previous===undefined) delete process.env.APPROVAL_COPY_CACHE_ONLY;
    else process.env.APPROVAL_COPY_CACHE_ONLY=previous;
  }
}));

test('a model-access repair reuses only a brief bound to the identical offer',fixture(async root=>{
  const first=provider();
  await prepareGeneratedDealImagePreview(deal,{...options(root),request:async(url,init,opts)=>
    url===DEAL_IMAGE_GENERATION_URL ? new Response('{}',{status:403}) : first.request(url,init,opts)});
  const cache=read(root),key=generatedDealImageKey(deal),oldKey='e'.repeat(64);
  cache.entries[oldKey]={...cache.entries[key],generationKey:oldKey};
  delete cache.entries[key];
  fs.writeFileSync(path.join(root,GENERATED_IMAGE_CACHE),JSON.stringify(cache));
  const repaired=provider();
  const result=await prepareGeneratedDealImagePreview(deal,{...options(root),request:repaired.request});
  assert.equal(result.imagePreparationState,'waiting-publication');
  assert.equal(repaired.calls.length,2);
  assert.equal(repaired.calls[0].url,DEAL_IMAGE_GENERATION_URL);
  assert.equal(read(root).entries[key].briefReusedFromGeneration,oldKey);
  let firstRequest;
  await prepareGeneratedDealImagePreview({...deal,description:'Ein Schoko-Donut gratis.'},{
    ...options(root),request:async(_url,init)=>{firstRequest=JSON.parse(init.body);throw Error('offline-stop');},
  });
  assert.equal(firstRequest.response_format.json_schema.name,'deal_photo_brief','a changed offer needs a new brief');
}));

test('missing image-model access stops before any paid briefing or image call',fixture(async root=>{
  const result=await prepareGeneratedDealImagePreview(deal,{...options(root),checkModelAccess:async()=>false,
    request:async()=>assert.fail('no paid call without image access')});
  assert.equal(result.imagePreparationState,'model-access-unavailable');
  assert.equal(fs.existsSync(path.join(root,GENERATED_IMAGE_CACHE)),false);
  const calls=[];
  const access=await generatedImageModelAvailable('fixture-key',async(url,init)=>{
    calls.push({url,method:init.method});
    return Response.json({data:[{id:'gpt-6.2-astra'}]});
  });
  assert.equal(access,false);
  assert.deepEqual(calls,[{url:'https://api.openai.com/v1/models',method:'GET'}]);
  assert.equal(await generatedImageModelAvailable('fixture-key',async()=>Response.json({data:[{id:DEAL_IMAGE_GENERATION_MODEL}]})),true);
}));

const unlabelled={unlabelled:true};
const freshKey=generatedDealImageKey(deal,unlabelled);
const readyPreview=(root,patch={})=>prepareGeneratedDealImagePreview(deal,{
  ...options(root),...unlabelled,apiKey:'',cacheOnly:true,checkPreview:async()=>true,...patch,
});

test('unlabelled generation has an independent, metered key and checks exactly the final 2.7:1 bytes',fixture(async root=>{
  const legacy=provider();
  await prepareGeneratedDealImagePreview(deal,{...options(root),request:legacy.request});
  const old=read(root).entries[generatedDealImageKey(deal)];
  assert.notEqual(freshKey,old.generationKey);
  assert.equal((await readyPreview(root)).imagePreparationState,'waiting-generation');
  const f=provider(unlabelled);
  const result=await prepareGeneratedDealImagePreview(deal,{...options(root),...unlabelled,request:f.request});
  assert.equal(result.imagePreparationState,'waiting-publication');
  assert.equal(result.pendingDealImage,undefined);
  assert.deepEqual(f.calls.map(x=>x.opts.dealPhotoJob),['brief','image','review'].map(stage=>({stage,key:freshKey})));
  assert.ok(f.calls.every(x=>x.opts.preserveDealCorrectionCapacity));
  assert.doesNotMatch(f.calls[1].body.prompt,/disclosure added/);
  assert.match(f.calls[2].body.messages[0].content,/without text/);
  const dataURL=f.calls[2].body.messages[1].content[1].image_url.url;
  const jpeg=Buffer.from(dataURL.split(',')[1],'base64');
  const row=read(root).entries[freshKey];
  assert.notEqual(row.sha256,old.sha256);
  assert.deepEqual(read(root).entries[old.generationKey],old);
  assert.equal(row.sha256,photoDigest(jpeg));
  assert.equal(row.visualReview.noText,true);
  assert.equal(row.visualReview.noLogos,true);
  assert.equal(row.visualReview.labelReadable,undefined);
  assert.equal(row.generatedDealImage.version,2);
  assert.equal(row.generatedDealImage.assetKey,'auto-'+freshKey);
  const stats=await sharp(jpeg).stats();
  assert.ok(stats.channels.every(x=>x.max-x.min<3),'no label was composited on the test fixture');
  assert.equal((await validatePreparedGeneratedImages({root})).inputs.length,5);
  assert.equal((await readyPreview(root,{checkPreview:async()=>false})).pendingDealImage,undefined);
  const ready=await readyPreview(root,{checkPreview:async asset=>asset.bytes.equals(jpeg)});
  assert.equal(ready.pendingDealImage.previewURL,row.photoUrl);
  const approvedDealImage=generatedPhotoApproval(deal,ready.pendingDealImage.generatedDealImage,now);
  const locked={...deal,approvedDealImage,photoUrl:row.photoUrl};
  const bound=await inspectBoundOriginalPhoto(locked,{root});
  assert.equal(bound.review.renderedDisclosure,undefined);
  assert.deepEqual(bound.bytes,jpeg);
  const changed={...locked,description:'Ein veganer Donut gratis.'};
  assert.throws(()=>generatedPhotoApproval(changed,row.generatedDealImage,now,{allowCopyEnrichment:true}));
  await assert.rejects(inspectBoundOriginalPhoto(changed,{root}));
}));

test('missing, negative or contradictory evidence never becomes an unlabelled approval',fixture(async base=>{
  const failures=[{noLogos:false},{noText:false},{noText:'true'},{noText:undefined},{labelReadable:true},
    {cropComplete:false},{notMisleading:false},{specificEnough:false},{matchesSubject:false},{noContradictions:false}];
  const reasons=['false:noLogos','false:noText','not-boolean:noText','missing:noText','unexpected-field',
    'false:cropComplete','false:notMisleading','false:specificEnough','false:matchesSubject','false:noContradictions'];
  for(const [index,override] of failures.entries()) {
    const root=path.join(base,String(index));
    const f=provider({...unlabelled,override});
    const opts={...options(root),...unlabelled,request:f.request};
    assert.equal((await prepareGeneratedDealImagePreview(deal,opts)).imagePreparationState,'review-held');
    assert.equal(read(root).entries[freshKey].reason,'visual-review-failed');
    assert.deepEqual(read(root).entries[freshKey].visualReviewIssues,[reasons[index]]);
    assert.equal((await validatePreparedGeneratedImages({root})).inputs.length,2);
    assert.equal((await prepareGeneratedDealImagePreview(deal,opts)).pendingDealImage,undefined);
    assert.equal(f.calls.length,3,'no unbounded generation after a failed review');
    assert.equal(fs.existsSync(path.join(root,'docs')),false);
  }
}));

test('only fixed internal review codes survive malformed fields; an older hold stays byte-identical',fixture(async root=>{
  const override={matchesSubject:false,cropComplete:undefined,noText:{note:'provider-note'},
    noLogos:null,'unexpected-provider-key':'private-provider-value'};
  const f=provider({...unlabelled,override});
  const opts={...options(root),...unlabelled,request:f.request};
  const result=await prepareGeneratedDealImagePreview(deal,opts);
  assert.equal(result.imagePreparationState,'review-held');
  assert.equal(Object.hasOwn(result,'visualReviewIssues'),false);
  const cache=read(root),row=cache.entries[freshKey];
  assert.deepEqual(row.visualReviewIssues,['false:matchesSubject','missing:cropComplete',
    'not-boolean:noText','not-boolean:noLogos','unexpected-field']);
  assert.doesNotMatch(JSON.stringify(cache),/provider-note|unexpected-provider-key|private-provider-value/);
  assert.equal(row.visualReview,undefined);
  assert.equal(row.preparedReview.generatedVisualReview,undefined);
  assert.equal(row.stagingSha256,photoDigest(fs.readFileSync(path.join(root,row.stagingFile))));
  await validatePreparedGeneratedImages({root});
  // Simulate a pre-diagnostics held fixture, without changing its decision.
  delete row.visualReviewIssues;
  const file=path.join(root,GENERATED_IMAGE_CACHE),old=JSON.stringify(cache);
  fs.writeFileSync(file,old);
  await validatePreparedGeneratedImages({root});
  assert.equal((await prepareGeneratedDealImagePreview(deal,{...opts,now:new Date(+now+2*3600000)})).imagePreparationState,'review-held');
  assert.equal(fs.readFileSync(file,'utf8'),old);
  assert.equal(f.calls.length,3);
}));

test('invalid verdict shape is distinct from interrupted review and contains no response text',fixture(async root=>{
  const f=provider(unlabelled);
  const opts={...options(root),...unlabelled,request:async(url,init,call)=>{
    const response=await f.request(url,init,call);
    if(call.dealPhotoJob.stage!=='review') return response;
    const body=await response.json();
    body.choices[0].message.content=JSON.stringify(['unexpected-provider-payload']);
    return Response.json(body);
  }};
  assert.equal((await prepareGeneratedDealImagePreview(deal,opts)).imagePreparationState,'review-held');
  assert.deepEqual(read(root).entries[freshKey].visualReviewIssues,['invalid-verdict']);
  assert.doesNotMatch(JSON.stringify(read(root)),/unexpected-provider-payload/);
  assert.equal(f.calls.length,3);
  await validatePreparedGeneratedImages({root});
}));

test('cache-only, capped, and ambiguous offers cannot spend on an image',fixture(async root=>{
  let accesses=0;
  const f=provider({...unlabelled,eligible:false});
  const opts={...options(root),...unlabelled,request:f.request,checkModelAccess:async()=>{accesses++;return true;}};
  for(const patch of [{cacheOnly:true},{batch:{used:2,paused:false}},{batch:{used:1,paused:true}}]) {
    const result=await prepareGeneratedDealImagePreview(deal,{...opts,...patch});
    assert.equal(result.pendingDealImage,undefined);
    assert.equal(fs.existsSync(path.join(root,GENERATED_IMAGE_CACHE)),false);
  }
  assert.equal(accesses,0);
  await prepareGeneratedDealImagePreview(deal,opts);
  assert.equal(read(root).entries[freshKey].reason,'subject-unproven');
  assert.equal(f.calls.length,1);
  await validatePreparedGeneratedImages({root});
}));

test('resume the original image only after verifying the private staging checkpoint',fixture(async root=>{
  const f=provider({...unlabelled,pauseVision:true});
  const opts={...options(root),...unlabelled};
  await prepareGeneratedDealImagePreview(deal,{...opts,request:f.request});
  const original=read(root);
  assert.equal(original.entries[freshKey].status,'generated');
  await validatePreparedGeneratedImages({root});
  const corrupted=structuredClone(original);
  corrupted.entries[freshKey].preparedReview.generation.visualSubject='Another product';
  fs.writeFileSync(path.join(root,GENERATED_IMAGE_CACHE),JSON.stringify(corrupted));
  await assert.rejects(validatePreparedGeneratedImages({root}));
  const next=provider(unlabelled);
  const later={...options(root),...unlabelled,now:new Date(+now+2*3600000),request:next.request};
  assert.equal((await prepareGeneratedDealImagePreview(deal,later)).pendingDealImage,undefined);
  assert.equal(next.calls.length,0);
  fs.writeFileSync(path.join(root,GENERATED_IMAGE_CACHE),JSON.stringify(original));
  assert.equal((await prepareGeneratedDealImagePreview(deal,later)).imagePreparationState,'waiting-publication');
  assert.deepEqual(next.calls.map(x=>x.opts.dealPhotoJob.stage),['review']);
  const row=read(root).entries[freshKey];
  assert.equal(row.sha256,original.entries[freshKey].sha256);
  const file=path.join(root,'reviews/deal-photos',path.basename(row.photoUrl)+'.json');
  const review=JSON.parse(fs.readFileSync(file));
  const v=review.generatedVisualReview;
  const locked={...deal,photoUrl:row.photoUrl,approvedDealImage:generatedPhotoApproval(deal,row.generatedDealImage,now)};
  for(const patch of [{renderedDisclosure:{label:'Symbolbild'}},{generation:undefined},{revoked:true},
    ...[{noText:false},{noLogos:false},{generationKey:'0'.repeat(64)},{version:1},{promptHash:'1'.repeat(64)}]
      .map(changes=>({generatedVisualReview:{...v,...changes}}))]) {
    fs.writeFileSync(file,JSON.stringify({...review,...patch}));
    await assert.rejects(inspectBoundOriginalPhoto(locked,{root}));
    await assert.rejects(validatePreparedGeneratedImages({root}));
    assert.equal((await readyPreview(root)).pendingDealImage,undefined);
  }
}));

test('exhausted or ambiguous jobs stay held without starving the whole batch',fixture(async base=>{
  for(const [stage,budgetReason] of [['image','image-generation-already-dispatched'],
    ['brief','photo-stage-exhausted'],['review','photo-stage-exhausted']]) {
    const root=path.join(base,stage), f=provider(unlabelled);
    let attempts=0;
    const opts={...options(root),...unlabelled,request:async(url,init,call)=>{
      attempts++;
      if(call.dealPhotoJob.stage===stage) throw Object.assign(Error('hold'),{code:'free_credit_budget_deferred',budgetReason});
      return f.request(url,init,call);
    }};
    assert.equal((await prepareGeneratedDealImagePreview(deal,opts)).imagePreparationState,'review-held');
    assert.equal(opts.batch.paused,false);
    assert.equal(read(root).entries[freshKey].status,'held');
    await validatePreparedGeneratedImages({root});
    const before=attempts;
    assert.equal((await prepareGeneratedDealImagePreview(deal,{...opts,now:new Date(+now+2*3600000)})).imagePreparationState,'review-held');
    assert.equal(attempts,before);
  }
}));

test('merchant booking mailbox is not sent to either model, while the receipt binds the entire offer',fixture(async root=>{
  const draft={...deal,id:'merchant-web-0123456789abcdef0123',description:deal.title+' Reservierung unter info@example.test August: geschlossen'};
  const {calls,request}=provider({target:draft,unlabelled:true});
  const result=await prepareGeneratedDealImagePreview(draft,{...options(root),unlabelled:true,request});
  assert.equal(result.imagePreparationState,'waiting-publication');
  assert.equal(calls.length,3);
  assert.doesNotMatch(JSON.stringify(calls),/info@|example\.test/);
  for(const entry of [calls[0],calls[2]]) assert.match(JSON.stringify(entry.body),/Reservierung per E-Mail August: geschlossen/);
  const key=generatedDealImageKey(draft,{unlabelled:true});
  assert.equal(read(root).entries[key].status,'ready');
  assert.notEqual(key,generatedDealImageKey({...draft,description:draft.description.replace('info@','office@')},{unlabelled:true}));
  for(const description of ['Reservierung unter person@example.test',draft.description+' x@y.at']) {
    const held=await prepareGeneratedDealImagePreview({...draft,description},{...options(root),unlabelled:true,request});
    assert.equal(held.imagePreparationState,'review-held');
  }
  assert.equal(calls.length,3);
}));
test('a tasting brief requiring a person stops before generation, without retry or a new ID',fixture(async root=>{
  const draft={...deal,title:'Gratis Teeverkostung',description:'Verkostung von Tee am Samstag'};
  const calls=[];
  const request=async(url,init)=>{
    const body=JSON.parse(init.body);
    calls.push({url,body});
    assert.equal(body.response_format.json_schema.name,'deal_photo_brief');
    return Response.json({model:body.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify({
      eligible:true,visualSubject:'A participant sampling brewed tea from a plain tasting cup',
      requiredFeatures:['Cup raised for a sip'],avoidFeatures:['Brand names']})}}]});
  };
  const opts={...options(root),unlabelled:true,request};
  for(let i=0;i<2;i++)
    assert.equal((await prepareGeneratedDealImagePreview(draft,opts)).imagePreparationState,'review-held');
  assert.equal(calls.length,1);
  assert.match(calls[0].body.messages[0].content,/product-only still life/);
  assert.match(calls[0].body.messages[0].content,/brewed tea in plain unbranded tasting ware/);
  assert.equal(read(root).entries[generatedDealImageKey(draft,{unlabelled:true})].reason,'subject-unproven');
  await validatePreparedGeneratedImages({root});
}));

test('photo job reports only allowed deferral counts and preserves exact staged bytes, wait and limits',fixture(async dir=>{
  const {makePhotos}=await import('./automatic-photo-jobs.mjs');
  for(const [stage,budgetReason,transportCode,kind] of [
    ['review','provider-transport-unavailable','TimeoutError','timeout'],
    ['brief','provider-transport-unavailable','ECONNRESET','transport'],
    ['brief','shared-spend-limit',null,'spend-limit'],
    ['brief','photo-stage-retry-held',null,'cooldown'],
    ['brief','shared-storage-unavailable','private','storage'],
    ['brief','model-provider-pause',null,'provider-pause'],
    ['brief','private@example.test','private','other'],
    ['image','image-generation-already-dispatched',null,'attempt-limit'],
  ]) {
    const root=path.join(dir,kind), f=provider({unlabelled:true}), diagnostic={};
    const stages=[], request=async(url,init,call)=>{
      stages.push(call.dealPhotoJob.stage);
      if(call.dealPhotoJob.stage===stage) throw Object.assign(Error('sensitive fixture'),{
        code:'free_credit_budget_deferred',budgetReason,transportCode});
      return f.request(url,init,call);
    };
    const plan=[{draft:deal}], opts={...options(root),request};
    const counts=await makePhotos(plan,opts,diagnostic);
    assert.deepEqual(diagnostic,{[stage+'-'+kind]:1});
    assert.deepEqual(counts,{[kind==='attempt-limit'?'review-held':'budget-paused']:1});
    assert.deepEqual(stages,['brief','image','review'].slice(0,stage==='brief'?1:stage==='image'?2:3));
    const row=read(root).entries[freshKey];
    assert.equal(row.nextAttemptAt,new Date(+now+3600000).toISOString());
    assert.doesNotMatch(JSON.stringify({row,counts,diagnostic}),/private@example|sensitive fixture/);
    const unchanged={};
    await makePhotos(plan,{...opts,now:new Date(+now+3599999)},unchanged);
    assert.deepEqual(unchanged,{});
    assert.deepEqual(read(root).entries[freshKey],row);
    if(stage==='review') {
      const after=await makePhotos(plan,{...opts,now:new Date(+now+3600001),request:f.request},unchanged);
      assert.deepEqual(after,{'waiting-publication':1});
      assert.deepEqual(unchanged,{});
      assert.equal(read(root).entries[freshKey].sha256,row.stagingSha256);
      assert.deepEqual(f.calls.map(c=>c.opts.dealPhotoJob.stage),['brief','image','review']);
    }
  }
}));
