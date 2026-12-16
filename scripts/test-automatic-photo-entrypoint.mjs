import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import sharp from 'sharp';
import {jobFingerprint, jobMatches, photoDraft} from '../scraper/automatic-photo-approval.js';
import {GENERATED_IMAGE_CACHE, generatedDealImageKey, prepareGeneratedDealImagePreview} from '../scraper/generated-deal-images.js';
import {DEAL_IMAGE_GENERATION_URL} from '../scraper/ai-credit-budget.js';
import {photoDigest} from './deal-photo-contract.mjs';
import {inspectBoundOriginalPhoto} from './original-deal-photo.mjs';

const repository = path.resolve(import.meta.dirname,'..');
function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'automatic-photo-approval-'));
  const env = {...process.env};
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env,env);
    fs.rmSync(root,{recursive:true,force:true});
  });
  // This imports the actual workflow commands with all writable state outside
  // the checkout. The approval path never receives a model key.
  for (const dir of ['scraper','sentry','scripts']) {
    fs.cpSync(path.join(repository,dir),path.join(root,dir),{recursive:true,
      filter:file => !path.basename(file).startsWith('test-')});
  }
  fs.symlinkSync(path.join(repository,'node_modules'),path.join(root,'node_modules'));
  fs.mkdirSync(path.join(root,'reviews'));
  for (const file of ['package.json','reviews/restaurant-coupon-documents.json','reviews/nordsee-coupon-cards-20261113.json'])
    fs.copyFileSync(path.join(repository,file),path.join(root,file));
  fs.mkdirSync(path.join(root,'docs'));
  Object.assign(process.env,{SENTRY_DISABLED:'1',SLACK_BOT_TOKEN:'offline',SLACK_CHANNEL_ID:'C_FIXTURE',
    FREEFINDER_AUTOMATIC_DEAL_PHOTOS:'1',FREEFINDER_GENERATED_DEAL_PHOTOS:'0',FREEFINDER_DEAL_IMAGE_PILOT:'1',
    APPROVAL_REQUIRE_MAP:'0',APPROVAL_SOURCE_COPY_REVIEW:'0',APPROVAL_COPY_CACHE_ONLY:'1',
    APPROVAL_MAP_SOURCE_REQUESTS:'0',APPROVAL_MAP_GEOCODE_REQUESTS:'0'});
  for (const key of ['OPENAI_API_KEY','APPROVE_SLACK_CHANNEL_ID','APPROVE_SLACK_MESSAGE_TS','APPROVE_SLACK_REACTION',
    'APPROVE_SLACK_REACTION_USER','COMMUNITY_QUEUE_PATH','DEAL_REMOVE_LINK_SECRET']) delete process.env[key];
  return {root, read:file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8')),
    write:(file,content)=>fs.writeFileSync(path.join(root,file),JSON.stringify(content))};
}

async function generateOffline({root,read},held) {
  const deal=photoDraft(held), key=generatedDealImageKey(deal,{unlabelled:true});
  const jpeg=await sharp({create:{width:1536,height:1024,channels:3,background:'#78ae50'}}).jpeg().toBuffer();
  const stages=[];
  let reviewedBytes;
  async function request(url,init,options) {
    assert.equal(options.dealPhotoJob.key,key);
    stages.push(options.dealPhotoJob.stage);
    if(url===DEAL_IMAGE_GENERATION_URL) return Response.json({data:[{b64_json:jpeg.toString('base64')}]});
    const body=JSON.parse(init.body), schema=body.response_format.json_schema;
    let result;
    if(schema.name==='deal_photo_brief') {
      result={eligible:true,visualSubject:'One green matcha latte in a glass',requiredFeatures:['matcha'],avoidFeatures:['coffee']};
    } else {
      assert.equal(schema.name,'deal_photo_visual_review');
      reviewedBytes=Buffer.from(body.messages[1].content[1].image_url.url.split(',')[1],'base64');
      result=Object.fromEntries(schema.schema.required.map(field=>[field,true]));
    }
    return Response.json({model:body.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]});
  }
  delete process.env.APPROVAL_COPY_CACHE_ONLY;
  try {
    const staged=await prepareGeneratedDealImagePreview(deal,{root,unlabelled:true,
      apiKey:'mock-generation',request,checkModelAccess:async()=>true,batch:{used:0,paused:false}});
    assert.equal(staged.imagePreparationState,'waiting-publication');
    assert.deepEqual(stages,['brief','image','review']);
    const row=read(GENERATED_IMAGE_CACHE).entries[key];
    assert.equal(row.status,'ready');
    assert.equal(row.sha256,photoDigest(reviewedBytes));
    return {row,reviewedBytes};
  } finally {process.env.APPROVAL_COPY_CACHE_ONLY='1';}
}

const scenarios={
  publish:'publishes exactly the reviewed JPEG on the original check',
  revoke:'respects a removed check',
  mismatch:'holds mismatched public bytes until the exact JPEG is available',
};
for (const mode of ['targeted','regular']) for (const [scenario,expectation] of Object.entries(scenarios)) {
  test(mode+' text-only approval '+expectation,async t=>{
    const f=workspace(t), {root,read,write}=f;
    const now=new Date(), epoch=Math.floor(+now/1000)-10;
    const ts=epoch+'.123456', thread=(epoch-3)+'.123456', notice=(epoch+1)+'.123456';
    const until=new Date(+now+30*86400000).toISOString().slice(0,10), literal=until.split('-').reverse().join('.');
    const original={id:'matcha-'+mode,title:'Gratis Matcha Latte',brand:'Café Fixture',category:'essen',type:'gratis',
      description:'Ein Matcha Latte gratis gegen Vorlage des Gutscheins. Nur einmal pro Person in Wien.',
      url:'https://cafe-fixture.example/angebote/matcha',source:'Merchant fixture',address:'Wollzeile 29, 1010 Wien',
      distance:'Wien',validUntil:until,expires:until,expiresOriginal:'Gültig bis '+literal,
      sourcePublishedAt:new Date(+now-3600000).toISOString(),
      validity:{status:'ok',urlStatus:'HTTP 200',checkedAt:now.toISOString(),finalUrl:'https://cafe-fixture.example/angebote/matcha'}};
    if (mode==='targeted') Object.assign(process.env,{APPROVE_SLACK_CHANNEL_ID:'C_FIXTURE',APPROVE_SLACK_MESSAGE_TS:ts});
    const {main}=await import(pathToFileURL(path.join(root,'scraper/slack-approve.js')));
    const {prepareSlackImageDeals,buildPendingDealMessage,pendingSlackPayload}=await import(pathToFileURL(path.join(root,'scraper/slack-notify.js')));
    const {ready:[card]}=await prepareSlackImageDeals([original],{root,now});
    assert.equal(card.imagePreparationState,'product-image-missing');
    const message={...pendingSlackPayload(buildPendingDealMessage(card,1),thread,card),ts,user:'BOT'};
    assert.match(message.text,/Ein Häkchen genügt/);
    const queue='docs/deals-pending-all.json', feed='docs/deals.json';
    write(feed,{deals:[],totalDeals:0});
    write(queue,{deals:[{...card,slackTs:ts,slackThreadTs:thread}]});
    const writes=[],reactionReads=[],unknown=[];
    let active=true, asset, publicChecks=0, mismatch=scenario==='mismatch';
    t.mock.method(globalThis,'fetch',async (url,init={})=>{
      const target=new URL(url);
      if (target.href===original.url)
        return new Response(`<main><h1>${original.title}</h1><p>${original.description} Gültig bis ${literal}.</p><p>Wollzeile 29, 1010 Wien</p></main>`,
          {headers:{'content-type':'text/html'}});
      if(target.href===asset?.row.photoUrl) {
        publicChecks++;
        const bytes=Buffer.from(asset.reviewedBytes);
        if (mismatch) bytes[bytes.length-3]^=1;
        return new Response(bytes,{headers:{'content-type':'image/jpeg'}});
      }
      if(target.hostname==='slack.com') {
        if(target.pathname==='/api/auth.test') return Response.json({ok:true,user_id:'BOT'});
        if(target.pathname==='/api/conversations.history') return Response.json({ok:true,messages:[]});
        if(target.pathname==='/api/conversations.replies') return Response.json({ok:true,messages:[message]});
        if(target.pathname==='/api/reactions.get') {
          reactionReads.push(target.searchParams.get('timestamp'));
          return Response.json({ok:true,message:{...message,reactions:active?[{name:'white_check_mark',users:['U_HUMAN']}]:[]}});
        }
        if(/^\/api\/chat\.(?:postMessage|update)$/.test(target.pathname)) {
          writes.push({method:target.pathname,body:JSON.parse(init.body)});
          return Response.json({ok:true,ts:notice});
        }
      }
      unknown.push(target.hostname+target.pathname);
      throw Error('Unexpected offline request');
    });
    await main();
    const [held]=read(queue).deals;
    assert.equal(read(feed).deals.length,0);
    assert.equal(held.slackTs,ts);
    assert.equal(held.pipelineLifecycle.manualDecision,'approved');
    assert.equal(held.approvalBlock.automaticPhoto,jobFingerprint(held));
    assert.ok(jobMatches(held,new Date()));
    assert.equal(writes.length,1);
    assert.equal(writes[0].method,'/api/chat.postMessage');
    assert.equal(writes[0].body.thread_ts,thread);
    assert.match(writes[0].body.text,/Dein Häkchen reicht/);
    assert.doesNotMatch(writes[0].body.text,/separat|Deal-ID:/);
    asset=await generateOffline(f,held);
    active=scenario!=='revoke';
    await main();
    if (mismatch) {
      assert.equal(read(feed).deals.length,0);
      assert.equal(publicChecks,1);
      assert.equal(read(queue).deals[0].slackTs,ts);
      assert.equal(fs.existsSync(path.join(root,'docs/live-deal-edits.json')),false);
      mismatch=false;
      await main();
    }
    assert.deepEqual(unknown,[]);
    assert.deepEqual(reactionReads,scenario==='mismatch'?[ts,ts,ts]:[ts,ts]);
    assert.equal(writes.filter(w=>w.method==='/api/chat.postMessage').length,1);
    assert.ok(writes.slice(1).every(w=>w.method==='/api/chat.update' && w.body.ts===notice));
    assert.ok(writes.every(w=>!JSON.stringify(w.body).includes('image_url')));
    if(scenario==='revoke') {
      assert.equal(read(feed).deals.length,0);
      assert.equal(publicChecks,0);
      assert.equal(fs.existsSync(path.join(root,'docs/live-deal-edits.json')),false);
      return;
    }
    assert.equal(publicChecks,scenario==='mismatch'?2:1);
    assert.equal(read(queue).deals.length,0);
    const [published]=read(feed).deals;
    assert.equal(published.id,original.id);
    assert.equal(published.slackTs,ts);
    assert.equal(published.approvedDealImage.sha256,asset.row.sha256);
    assert.equal(published.photoUrl,asset.row.photoUrl);
    assert.equal(published.approvalBlock,undefined);
    assert.equal(published.pendingDealImage,undefined);
    assert.deepEqual((await inspectBoundOriginalPhoto(published,{root})).bytes,asset.reviewedBytes);
  });
}
