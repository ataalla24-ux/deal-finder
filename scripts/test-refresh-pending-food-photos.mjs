import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareDealImagePreview} from '../scraper/deal-image-pilot.js';
import {readUnlabelledCatalogPhoto} from '../scraper/owned-catalog-photos.js';
import {dealImageSubjectHash,unlabelledDealImageAssetKey} from '../scraper/deal-image-subject.js';
import {foodPhotoTargets,refreshPendingFoodPhotos} from './refresh-pending-food-photos.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));
const now = new Date('2026-12-01T10:00:00Z');
const threadTs = '1796136040.688029';
const tombstone = 'Bildvorschau nach Bearbeitung erneuert. Bitte die neue Deal-Nachricht in diesem Thread prüfen und dort ✅ setzen.';
process.env.FREEFINDER_GENERATED_DEAL_PHOTOS = '0';

async function fixture(count = 1) {
  const deals = [];
  for (let i=0;i<count;i++) {
    const raw = {id:`food-photo-${i}`,title:'1+1 Pizza',brand:'Fixture Pizza',description:'Zwei Pizzen zum Preis von einer.',
      url:`https://merchant.example/pizza-${i}`,category:'essen',type:'1+1',distance:'Wien',address:'Originaladresse 5',order:i+1,
      validFrom:'2026-12-01',validUntil:'2026-12-12',sourceText:'Original source: 1+1 Pizza bis 12. Dezember.',
      expiryReview:{sourceHash:'unchanged-proof',verified:true}};
    // Historical selector v2 chose an empty restaurant table for this offer.
    const key=unlabelledDealImageAssetKey(raw),asset=readUnlabelledCatalogPhoto(root,key);
    assert.equal(key,'restaurant');
    const prepared={...raw,imageApprovalRequired:true,pendingDealImage:{version:2,catalogVersion:2,key,sha256:asset.sha256,
      previewURL:asset.previewURL,sourceKind:'owned-catalog',kind:'editorial-illustration',offerId:raw.id,sourceURL:raw.url,
      subjectHash:dealImageSubjectHash(raw,key),preparedAt:now.toISOString()}};
    const slackTs=`179613604${i}.789609`;
    deals.push({...prepared,slackTs,slackThreadTs:threadTs,approvedAt:'2026-12-01T09:00:00Z',manualDecision:'approved',
      pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved',manualDecisionUser:'old-reviewer'},
      pendingDealImage:{...prepared.pendingDealImage,slackMessageTs:slackTs,sentAt:now.toISOString()}});
  }
  return {deals};
}
const targets = document => document.deals.map(deal=>({dealId:deal.id,expectedSlackTs:deal.slackTs,expectedThreadTs:threadTs}));
function transport(document,options={}) {
  const messages = document.deals.map(deal=>({ts:deal.slackTs,user:'UBOT',bot_id:'BBOT',thread_ts:threadTs,
    text:`Deal-ID: ${deal.id}\n${deal.title}`,blocks:[{type:'image',image_url:deal.pendingDealImage.previewURL}],
    reactions:[{name:'white_check_mark',count:1,users:['OLDAPPROVER']}]}));
  const writes=[],reads=[];
  const request = async (url,init={}) => {
    const parsed=new URL(url), method=parsed.pathname.split('/').at(-1);
    if(parsed.hostname==='freefinder.at') {
      const bytes=options.badPhoto ? Buffer.from('not-the-photo') : fs.readFileSync(path.join(root,'docs',parsed.pathname));
      return new Response(bytes,{headers:{'content-type':'image/jpeg','content-length':String(bytes.length)}});
    }
    assert.equal(parsed.hostname,'slack.com','no model or other external requests');
    if(init.method==='GET') {
      reads.push(method);
      if(method==='auth.test') return Response.json({ok:true,user_id:'UBOT',bot_id:'BBOT'});
      assert.equal(method,'conversations.replies');
      assert.equal(parsed.searchParams.get('channel'),'CCHANNEL');
      assert.equal(parsed.searchParams.get('ts'),threadTs);
      return Response.json({ok:true,messages,has_more:!!options.incomplete,response_metadata:options.incomplete?{next_cursor:'again'}:{}});
    }
    const body=JSON.parse(init.body); writes.push({method,body});
    if(method==='chat.update') {
      const old=messages.find(message=>message.ts===body.ts);
      assert.ok(old);
      Object.assign(old,{text:body.text,blocks:body.blocks,attachments:body.attachments});
      if(options.slackRichText) Object.assign(old,{text:body.text.replace('✅',':white_check_mark:'),blocks:[{type:'rich_text',block_id:'random-slack-layout',
        elements:[{type:'rich_text_section',elements:[{type:'text',text:body.text.split('✅')[0]},
          {type:'emoji',name:'white_check_mark',unicode:'2705'},{type:'text',text:body.text.split('✅')[1]}]}]}]});
      if(options.updateLost) throw Error('lost update ACK');
      return Response.json({ok:true});
    }
    assert.equal(method,'chat.postMessage');
    if(options.dropPost) throw Error('ambiguous undelivered POST');
    const message={...body,ts:`179613610${writes.filter(row=>row.method==='chat.postMessage').length}.000001`,user:'UBOT',bot_id:'BBOT',reactions:[]};
    messages.push(message);
    if(options.afterPost) options.afterPost(message,messages);
    if(options.postLost) throw Error('lost POST ACK');
    return Response.json({ok:true,ts:message.ts});
  };
  return {request,messages,writes,reads};
}
const run=(document,f,options={})=>refreshPendingFoodPhotos({document,liveDeals:[],targets:targets(document),root,now,
  token:'offline-token',channel:'CCHANNEL',request:f.request,...options});

test('only one to three exact, unique target receipts are accepted',()=>{
  const row={dealId:'fixture',expectedSlackTs:'1796136040.789609',expectedThreadTs:threadTs};
  assert.deepEqual(foodPhotoTargets(JSON.stringify([row])),[row]);
  for(const input of [[],[row,row],[row,row,row,row],[{...row,unexpected:true}],[{...row,expectedSlackTs:'1.2'}]]) {
    assert.throws(()=>foodPhotoTargets(input));
  }
});

test('dry run verifies public photo and own-bot card without any writes',async()=>{
  const document=await fixture(), before=structuredClone(document), f=transport(document);
  const result=await run(document,f);
  assert.equal(result[0].status,'ready');
  assert.equal(result[0].assetKey,'pizza-alternative');
  assert.equal(f.writes.length,0);
  assert.deepEqual(document,before);
});

test('explicit source repair rebinds unchanged photo only for a changed subject and still respects current rejection',async()=>{
  async function currentPhoto() {
    const document=await fixture(), old=document.deals[0];
    const staged=await prepareDealImagePreview({...old,slackTs:undefined,pendingDealImage:undefined,
      approvedAt:undefined,pipelineLifecycle:{stage:'slack-sent',manualDecision:''}},
      {root,now,enabled:true,checkPreview:async()=>true});
    old.pendingDealImage={...staged.pendingDealImage,slackMessageTs:old.slackTs,sentAt:now.toISOString()};
    return document;
  }
  const document=await currentPhoto(), sha=document.deals[0].pendingDealImage.sha256;
  document.deals[0].brand='Corrected Fixture Pizza';
  const f=transport(document);
  await assert.rejects(run(document,f,{apply:true}),/No better photo/);
  assert.equal(f.writes.length,0);
  const result=await run(document,f,{apply:true,allowChangedSubjectSamePhoto:true});
  assert.equal(result[0].status,'refreshed');
  assert.equal(document.deals[0].pendingDealImage.sha256,sha);
  assert.equal(document.deals[0].pipelineLifecycle.manualDecision,'');
  const unchanged=await currentPhoto(), same=transport(unchanged);
  await assert.rejects(run(unchanged,same,{apply:true,allowChangedSubjectSamePhoto:true}),/No better photo/);
  assert.equal(same.writes.length,0);
  const rejected=await currentPhoto(); rejected.deals[0].brand='Corrected Fixture Pizza';
  const no=transport(rejected); no.messages[0].reactions.push({name:'x',count:1,users:['REJECTOR']});
  await assert.rejects(run(rejected,no,{apply:true,allowChangedSubjectSamePhoto:true}),/rejection/);
  assert.equal(no.writes.length,0);
});

test('three requested cards persist separately with exact food pictures, unchanged facts and no inherited approval',async()=>{
  const document=await fixture(3), before=structuredClone(document), selection=targets(document), f=transport(document), saves=[];
  const result=await run(document,f,{apply:true,persist:async value=>saves.push(structuredClone(value))});
  assert.equal(result.length,3); assert.equal(saves.length,3);
  assert.deepEqual(f.writes.map(row=>row.method),Array(3).fill(['chat.update','chat.postMessage']).flat());
  for(let i=0;i<3;i++) {
    const next=document.deals[i], old=before.deals[i];
    for(const key of ['title','brand','description','url','distance','address','validFrom','validUntil','sourceText','expiryReview']) assert.deepEqual(next[key],old[key]);
    assert.equal(next.pendingDealImage.key,'pizza-alternative');
    assert.equal(next.pendingDealImage.selectionVersion,4);
    assert.equal(next.pendingDealImage.supersedesSlackMessageTs,old.slackTs);
    assert.equal(next.approvedAt,undefined); assert.equal(next.manualDecision,undefined);
    assert.equal(next.pipelineLifecycle.manualDecision,'');
    const card=f.messages.find(message=>message.ts===next.slackTs);
    assert.deepEqual(card.reactions,[]);
    assert.equal(card.blocks.filter(block=>block.type==='image')[0].image_url,next.pendingDealImage.previewURL);
    assert.equal(f.messages.find(message=>message.ts===old.slackTs).text,tombstone);
  }
  assert.equal(saves[0].deals[1].slackTs,before.deals[1].slackTs,'receipt checkpoint after each row');
  const written=f.writes.length;
  assert.deepEqual((await run(document,f,{targets:selection,apply:true})).map(row=>row.status),Array(3).fill('already-refreshed'));
  assert.equal(f.writes.length,written,'verified retry performs no mutation');
});

test('an accepted send with a lost ACK is reconciled to its actual own-bot card',async()=>{
  const document=await fixture(), f=transport(document,{postLost:true});
  assert.equal((await run(document,f,{apply:true}))[0].status,'refreshed');
  assert.equal(f.writes.filter(row=>row.method==='chat.postMessage').length,1);
});

test('a receipt persistence failure is recoverable without a second Slack post',async()=>{
  const document=await fixture(), original=structuredClone(document), f=transport(document);
  await assert.rejects(run(document,f,{apply:true,persist:async()=>{throw Error('disk write failed');}}),/disk write failed/);
  assert.equal((await run(original,f,{apply:true}))[0].status,'refreshed');
  assert.equal(f.writes.filter(row=>row.method==='chat.postMessage').length,1);
  assert.equal(f.writes.filter(row=>row.method==='chat.update').length,1);
});

test('an ambiguous tombstone without an observed replacement never causes a blind retry',async()=>{
  const document=await fixture(), f=transport(document,{dropPost:true});
  await assert.rejects(run(document,f,{apply:true}),/unconfirmed/);
  const writes=f.writes.length;
  await assert.rejects(run(document,f,{apply:true}),/ambiguous/);
  assert.equal(f.writes.length,writes);
});

test('lost tombstone ACK also fails closed on retry',async()=>{
  const document=await fixture(), f=transport(document,{updateLost:true});
  await assert.rejects(run(document,f,{apply:true}),/lost update ACK/);
  await assert.rejects(run(document,f,{apply:true}),/ambiguous/);
  assert.equal(f.writes.length,1);
});

test('real Slack emoji and rich-text normalization preserves exact tombstone recognition',async()=>{
  const document=await fixture(), f=transport(document,{slackRichText:true});
  assert.equal((await run(document,f,{apply:true}))[0].status,'refreshed');
});

test('published, locked, rejected and changed-receipt targets are refused before network',async()=>{
  const original=await fixture(), selection=targets(original);
  for(const patch of [{publishedAt:'2026-12-01'},{rejectedAt:'2026-12-01'},{manualDecision:'rejected'},
    {approvedDealImage:{status:'locked'}},{pipelineLifecycle:{stage:'published'}},{pipelineLifecycle:{stage:'manually-rejected'}},
    {slackTs:'1796136666.000001'}]) {
    const document=structuredClone(original);Object.assign(document.deals[0],patch);
    await assert.rejects(run(document,{request:async()=>assert.fail('preflight should make no request')},{targets:selection,apply:true}));
  }
  await assert.rejects(run(original,{request:async()=>assert.fail('preflight should make no request')},{liveDeals:[{id:original.deals[0].id}],apply:true}));
  const duplicated={deals:[original.deals[0],structuredClone(original.deals[0])]};
  await assert.rejects(run(duplicated,{request:async()=>assert.fail('preflight should make no request')},{targets:selection,apply:true}),/not unique/);
});

test('foreign or changed original cards, rejection reactions and incomplete thread reads cannot be edited',async()=>{
  for(const variant of ['foreign','image','id','reject','no_entry','missing','pagination']) {
    const document=await fixture(), f=transport(document,{incomplete:variant==='pagination'});
    if(variant==='foreign') f.messages[0].user='OTHER';
    if(variant==='image') f.messages[0].blocks[0].image_url='https://wrong.example/picture.jpg';
    if(variant==='id') f.messages[0].text='Deal-ID: another';
    if(variant==='reject'||variant==='no_entry') f.messages[0].reactions=[{name:variant==='reject'?'x':'no_entry',count:1}];
    if(variant==='missing') f.messages.length=0;
    await assert.rejects(run(document,f,{apply:true}),undefined,variant);
    assert.equal(f.writes.length,0,variant);
  }
});

test('replacement readback rejects forged authors, substituted images, IDs and duplicate identities',async()=>{
  for(const variant of ['author','image','id','duplicate','rejected']) {
    const document=await fixture(), f=transport(document,{afterPost:(message,messages)=>{
      if(variant==='author') message.user='OTHER';
      if(variant==='image') message.blocks.find(block=>block.type==='image').image_url='https://wrong.example/photo.jpg';
      if(variant==='id') message.text='Deal-ID: another';
      if(variant==='duplicate') messages.push({...message,ts:'1796136999.000001'});
      if(variant==='rejected') message.reactions=[{name:'x',count:1}];
    }});
    let saves=0;
    await assert.rejects(run(document,f,{apply:true,persist:async()=>saves++}));
    assert.equal(saves,0); assert.equal(document.deals[0].slackTs,'1796136040.789609');
    const writes=f.writes.length;
    await assert.rejects(run(document,f,{apply:true}));
    assert.equal(f.writes.length,writes,'no retry writes after mismatched readback');
  }
});

test('a byte-substituted public photo never changes a Slack card',async()=>{
  const document=await fixture(), f=transport(document,{badPhoto:true});
  await assert.rejects(run(document,f,{apply:true}),/not verified/);
  assert.equal(f.writes.length,0);
});

test('missing photo hashes or substituted URLs fail before a Slack write',async()=>{
  for(const field of ['sha256','previewURL']) {
    const document=await fixture(),f=transport(document);
    await assert.rejects(run(document,f,{apply:true,prepareImage:async (deal,options)=>{
      const staged=await prepareDealImagePreview(deal,options);
      staged.pendingDealImage[field]=field==='sha256'?'':'https://wrong.example/unverified.jpg';
      return staged;
    }}),/not verified/);
    assert.equal(f.writes.length,0);
  }
});

test('the same photograph cannot be needlessly reposted',async()=>{
  const document=await fixture(),f=transport(document);
  await assert.rejects(run(document,f,{apply:true,prepareImage:async()=>structuredClone(document.deals[0])}),/No better photo/);
  assert.equal(f.writes.length,0);
});

test('an earlier successful receipt stays persisted when a later row fails validation',async()=>{
  const document=await fixture(2), f=transport(document), saves=[];
  f.messages[1].user='OTHER';
  await assert.rejects(run(document,f,{apply:true,persist:async value=>saves.push(structuredClone(value))}),/another author/);
  assert.equal(saves.length,1);
  assert.equal(saves[0].deals[0].pendingDealImage.key,'pizza-alternative');
  assert.equal(saves[0].deals[1].pendingDealImage.key,'restaurant');
  assert.equal(f.writes.filter(row=>row.method==='chat.postMessage').length,1);
});

test('after a failed second save, recover only the exact existing receipt for an edited subject with the same photo',async()=>{
  for (const mode of ['exact','edited','otherThread','earlier','changedTitle','wrongBot','rejected','disappeared','priorApproval']) {
    const doc=await fixture(), old=doc.deals[0];
    const staged=await prepareDealImagePreview({...old,slackTs:undefined,pendingDealImage:undefined,
      approvedAt:undefined,pipelineLifecycle:{stage:'slack-sent',manualDecision:''}},
      {root,now,enabled:true,checkPreview:async()=>true});
    Object.assign(old,{editedInSlack:true,slackFormEditTs:'1796136080.000001',title:'1+1 Pizza im Restaurant',
      brand:'Corrected Fixture Pizza',pendingDealImage:{...staged.pendingDealImage,slackMessageTs:old.slackTs,sentAt:now.toISOString()},
      pipelineLifecycle:{stage:'slack-sent',manualDecision:''}});
    delete old.approvedAt;delete old.manualDecision;
    const before=structuredClone(doc),f=transport(doc);
    await run(doc,f,{apply:true,allowChangedSubjectSamePhoto:true});
    const sent=f.messages.at(-1),writes=f.writes.length;
    if (mode==='edited') sent.edited={ts:sent.ts};
    if (mode==='otherThread') sent.thread_ts='1796136081.000009';
    if (mode==='earlier') sent.ts='1796136060.003001';
    if (mode==='changedTitle') sent.text=sent.text.replaceAll(old.title,'anderes Angebot');
    if (mode==='wrongBot') sent.user='OTHER';
    if (mode==='rejected') sent.reactions=[{name:'x',count:1}];
    if (mode==='priorApproval') before.deals[0].manualDecision='approved';
    if (mode==='disappeared') {
      const request=f.request;
      let n=0;
      f.request=(url,init)=>{
        if (String(url).includes('conversations.replies') && ++n===2) f.messages.pop();
        return request(url,init);
      };
    }
    if (mode==='exact') {
      assert.equal((await run(before,f))[0].status,'reconcilable');
      await run(before,f,{apply:true});
      assert.equal(before.deals[0].slackTs,sent.ts);
      assert.equal(before.deals[0].pendingDealImage.supersedesSlackMessageTs,old.slackTs);
      assert.equal(before.deals[0].pipelineLifecycle.manualDecision,'');
    } else {
      await assert.rejects(run(before,f,{apply:true}),/No better photo|Changed edited receipt|mismatched|rejection/,mode);
      assert.equal(before.deals[0].slackTs,old.slackTs);
    }
    assert.equal(f.writes.length,writes,mode);
  }
});
