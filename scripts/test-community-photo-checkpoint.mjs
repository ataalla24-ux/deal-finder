import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {refreshPendingDealPhoto} from './refresh-pending-deal-photo.mjs';
import {communityPhotoQueueFingerprint,readCommunityPhotoQueueDeal,persistCommunityPhotoReceipt,saveApprovalQueue} from './community-private-state.mjs';
import {redactPublishedCommunityDraft as sharedRedact} from './community-public-boundary.mjs';
import {generatedPhotoInputHash,generatedPhotoIdentityHash,photoDigest} from './deal-photo-contract.mjs';
import {preparePublishedApprovedDeals,preservePrivateHold,planApprovalRetries} from '../scraper/slack-approve.js';
import {dealImageSubjectHash} from '../scraper/deal-image-subject.js';
const now=new Date();
const previous={id:'community:fixture',submissionId:'fixture',originSource:'community-submission',submittedAt:now.toISOString(),
 title:'Gratis Kaffee',brand:'Fixture Cafe',description:'Ein Kaffee gratis.',category:'kaffee',type:'gratis',url:'',
 slackTs:'1796039404.134759',slackThreadTs:'1796039404.022439',imageApprovalRequired:true,
 approvalBlock:{reasons:['Bildfreigabe ausstehend']},pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved',manualDecisionUser:'old-human'}};
const next=()=>({...previous,slackTs:'1796052766.367959',slackFormEditTs:'1796052766.367959',approvedAt:undefined,approvalBlock:undefined,
 pipelineLifecycle:{stage:'slack-sent',manualDecision:'',manualDecisionAt:'',manualDecisionUser:'',publishedAt:''},
 pendingDealImage:{version:2,offerId:previous.id,sourceURL:'',key:'coffee',sha256:'a'.repeat(64),
 previewURL:'https://freefinder.at/assets/deal-image-pilot/coffee-'+ 'a'.repeat(64)+'.jpg',
 subjectHash:dealImageSubjectHash(previous,'coffee'),sourceKind:'owned-catalog',kind:'editorial-illustration',
 preparedAt:now.toISOString(),sentAt:now.toISOString(),slackMessageTs:'1796052766.367959',supersedesSlackMessageTs:previous.slackTs}});
function fixture(row=previous){let current=structuredClone(row);const calls=[];return{calls,get current(){return current},set current(v){current=v},request:async(url,init={})=>{
 assert.equal(new URL(url).pathname,'/api/deals/submissions/admin/review-state');calls.push(init.method);
 if(init.method==='POST'){const body=JSON.parse(init.body);assert.deepEqual(body.removes,[]);assert.equal(body.upserts.length,1);current=structuredClone(body.upserts[0]);return Response.json({ok:true,updated:1});}
 return Response.json({ok:true,deals:[current]});}};}
const opts=f=>({request:f.request,apiBase:'https://private.example',token:'fixture',persistLocal:false});
const rejectedUpdate = headers => Response.json({ok:false,error:'Community review update failed'},{status:422,headers});
const approvalSave = (before,after,request) => saveApprovalQueue(before,after,{...opts({request}),
  wait:async ms=>assert.equal(ms,2500)});
test('one private queue repair completes a partially written batch including its cleanup receipts', async () => {
  const second = {...previous,id:'community:second',submissionId:'second'};
  const initial = [previous,second];
  const target = initial.map(row=>({...row,approvalBlock:{...row.approvalBlock,noticeTs:'1796053000.000002'}}));
  const calls = [];
  await approvalSave(initial,target,async(url,init)=>{
    assert.equal(new URL(url).hostname,'private.example');
    assert.equal(new URL(url).searchParams.get('scope'),'queue');
    calls.push(init.method);
    if(init.method==='GET') return Response.json({ok:true,deals:[target[0],second]});
    assert.deepEqual(JSON.parse(init.body),{upserts:target,removes:[]});
    return calls.length===1 ? rejectedUpdate() : Response.json({ok:true,updated:2});
  });
  assert.deepEqual(calls,['POST','GET','POST']);
  await approvalSave([previous],[Object.fromEntries(Object.entries(previous).reverse())],
    async()=>assert.fail('no KV churn for reordered object keys'));
  await approvalSave([{...previous,isNew:true}],[{...previous,isNew:false}],
    async()=>assert.fail('no KV churn for the new-badge flag alone'));
  const updated = {...previous,isNew:false,slackFormEditTs:'1796053000.000099'};
  let written = 0;
  await approvalSave([{...previous,isNew:true}],[updated],async(url,init)=>{
    assert.deepEqual(JSON.parse(init.body).upserts,[updated]);
    written++;
    return Response.json({ok:true,updated:1});
  });
  assert.equal(written,1);
});
test('private queue reconciliation refuses changed, missing, duplicate and edited rows', async () => {
  for(const rows of [[],[previous,previous],[{...previous,slackTs:'1796053000.000012'}],
    [{...previous,slackFormEditTs:'1796053000.000015'}],[{...previous,title:'CONCURRENT_EDIT'}]]) {
    let writes = 0;
    await assert.rejects(approvalSave([previous],[{...previous,title:'UPDATED'}],async(url,init)=>{
      if(init.method==='GET') return Response.json({ok:true,deals:rows});
      writes++;
      return rejectedUpdate();
    }),/recovery stopped/);
    assert.equal(writes,1);
  }
});
test('private queue cleanup repeats only still present exact removals and never deletes edited rows', async () => {
  for(const rows of [[],[previous],[{...previous,title:'New revision'}]]) {
    let writes = 0;
    const operation = approvalSave([previous],[],async(url,init)=>{
      if(init.method==='GET') return Response.json({ok:true,deals:rows});
      assert.deepEqual(JSON.parse(init.body),{upserts:[],removes:[previous.id]});
      return ++writes===1 ? rejectedUpdate() : Response.json({ok:true,updated:0});
    });
    if(rows.length && rows[0]!==previous) await assert.rejects(operation,/recovery stopped/);
    else await operation;
    assert.equal(writes,rows[0]===previous ? 2 : 1);
  }
});
test('one bounded recovery across all private batches, no retry of holds, unknown responses or incomplete reads', async () => {
  const initial = Array.from({length:7},(_,i)=>({...previous,id:'community:row-'+i,submissionId:'row-'+i}));
  const target = initial.map(row=>({...row,title:'LOCAL_DRAFT'}));
  let writes = 0, reads = 0;
  await assert.rejects(approvalSave(initial,target,async(url,init)=>{
    if(init.method==='GET') {reads++;return Response.json({ok:true,deals:initial});}
    const {upserts} = JSON.parse(init.body);
    assert.ok(upserts.length<=6);
    return ++writes===2 ? Response.json({ok:true,updated:6}) : rejectedUpdate();
  }),/HTTP 422/);
  assert.deepEqual([writes,reads],[3,1]);
  for (const fail of [()=>rejectedUpdate({'Retry-After':'60'}),()=>Response.json({error:'PRIVATE_DRAFT'},{status:422}),
    ()=>Response.json({ok:false},{status:429}),()=>Response.json({ok:true,updated:0}),()=>{throw Error('offline');}]) {
    let calls = 0;
    await assert.rejects(approvalSave(initial,target,async()=>{calls++;return fail();}),
      error=>!/PRIVATE_DRAFT|LOCAL_DRAFT/.test(error.message));
    assert.equal(calls,1);
  }
});
test('confirmed Community photo receipt survives a later unrelated publication failure without publishing or borrowing old approval',async()=>{
 const f=fixture();const before=await readCommunityPhotoQueueDeal(previous.id,opts(f));
 const stored=await persistCommunityPhotoReceipt(before,next(),opts(f));
 assert.throws(()=>{throw Error('foreign locked-photo-binding-invalid');});
 assert.equal(f.current.slackTs,next().slackTs);assert.deepEqual(f.current.pendingDealImage,next().pendingDealImage);
 assert.equal(f.current.pipelineLifecycle.manualDecision,'');assert.equal(f.current.approvedAt,undefined);assert.equal(f.current.approvalBlock,undefined);
 assert.equal(f.current.title,previous.title);assert.equal(stored.slackTs,f.current.slackTs);
 assert.deepEqual(f.calls,['GET','GET','POST','GET']);
});
test('stale copy, new receipt, human decision, or edited form cannot be overwritten by a photo checkpoint',async()=>{
 for(const patch of [{title:'Changed offer'},{slackTs:'1796053000.000001'},{slackFormEditTs:'1796053001.000001'},{pipelineLifecycle:{manualDecision:'rejected'}}]){
  const f=fixture({...previous,...patch});await assert.rejects(persistCommunityPhotoReceipt(previous,next(),opts(f)),/changed|conflict|stale/i);
  assert.equal(f.calls.includes('POST'),false);assert.deepEqual(f.current,{...previous,...patch});
 }
});
test('receipt checkpoint rejects old approval, publication, wrong image message or mismatched offer copy',async()=>{
 for(const patch of [{approvedAt:now.toISOString()},{pipelineLifecycle:{manualDecision:'approved'}},{pipelineLifecycle:{publishedAt:now.toISOString()}},
  {slackTs:previous.slackTs},{title:'A different offer'},{pendingDealImage:{...next().pendingDealImage,slackMessageTs:previous.slackTs}}]){
  const f=fixture();await assert.rejects(persistCommunityPhotoReceipt(previous,{...next(),...patch},opts(f)));
  assert.equal(f.calls.includes('POST'),false);
 }
});
test('fingerprint is stable across object-key order and changes when a receipt or edit changes',()=>{
 assert.equal(communityPhotoQueueFingerprint(previous),communityPhotoQueueFingerprint(Object.fromEntries(Object.entries(previous).reverse())));
 assert.notEqual(communityPhotoQueueFingerprint(previous),communityPhotoQueueFingerprint({...previous,title:'changed'}));
 assert.match(communityPhotoQueueFingerprint(previous),/^[a-f0-9]{64}$/);
});

test('receipt readback tolerates exact two-write KV lag but requires the final receipt',async()=>{
 const prepared={...previous,communityPhotoRefresh:{version:1,status:'prepared',previousSlackTs:previous.slackTs}};
 for(const outcome of ['confirmed','stale','foreign']){
  const f=fixture(prepared),request=f.request;let wrote=false,reads=0,posts=0;
  f.request=async(url,init)=>{
   if(init.method==='POST'){wrote=true;posts++;return request(url,init);}
   if(wrote){reads++;if(outcome==='foreign')return Response.json({ok:true,deals:[{...previous,title:'Concurrent edit'}]});
    if(outcome==='stale'||reads<3)return Response.json({ok:true,deals:[reads%2?previous:prepared]});}
   return request(url,init);
  };
  const operation=persistCommunityPhotoReceipt(prepared,next(),{...opts(f),waitForPhotoReadback:async()=>{}});
  if(outcome==='confirmed'){const result=await operation;assert.equal(result.slackTs,next().slackTs);assert.equal(reads,3);}
  else{await assert.rejects(operation,/readback/);assert.equal(reads,outcome==='foreign'?1:4);}
  assert.equal(posts,1,'no rewrite or duplicate Slack side effect during readback');
 }
});


test('new receipt clears legacy top-level approval/date aliases and cannot reset a published or locked row',async()=>{
 const old={...previous,manualDecision:'approved',manualDecisionAt:now.toISOString(),manualDecisionUser:'old-human',
  communityApprovalIssue:'old issue',communityDateReview:{at:now.toISOString()}};
 const f=fixture(old);const stored=await persistCommunityPhotoReceipt(old,next(),opts(f));
 for(const field of ['manualDecision','manualDecisionAt','manualDecisionUser','communityApprovalIssue','communityDateReview']) assert.equal(stored[field],undefined);
 for(const patch of [{pipelineLifecycle:{publishedAt:now.toISOString()}},{approvedDealImage:{status:'locked'}}]) {
  const row={...previous,...patch},g=fixture(row);await assert.rejects(persistCommunityPhotoReceipt(row,next(),opts(g)));assert.equal(g.calls.includes('POST'),false);
 }
});
function refreshFixture({crashBeforePost=false,crashAfterPost=false}={}) {
 const f=fixture();let failed=false,posts=0,prepared=0;const messages=[],slackCalls=[];
 const privateRequest=f.request;
 f.request=async(url,init={})=>{
  if(crashAfterPost&&!failed&&init.method==='POST'&&JSON.parse(init.body).upserts[0].slackTs===next().slackTs){failed=true;throw Error('offline private receipt write failed');}
  return privateRequest(url,init);
 };
 const request=async(url,init={})=>{
  const method=new URL(url).pathname.split('/').at(-1);slackCalls.push(method);
  if(method==='auth.test')return Response.json({ok:true,user_id:'U_BOT',bot_id:'B_BOT'});
  if(method==='conversations.replies')return Response.json({ok:true,messages,has_more:false});
  const body=JSON.parse(init.body);
  if(method==='chat.postMessage'){
   posts++;assert.equal(f.current.slackTs,previous.slackTs);assert.equal(f.current.pendingDealImage,undefined);
   assert.equal(f.current.communityPhotoRefresh.status,'prepared','durable isolated preparation precedes Slack side effect');
   if(crashBeforePost&&!failed){failed=true;throw Error('offline interrupted before acceptance');}
   messages.push({...body,ts:next().slackTs,user:'U_BOT',bot_id:'B_BOT'});
   return Response.json({ok:true,ts:next().slackTs});
  }
  if(method==='chat.update'){assert.equal(f.current.slackTs,next().slackTs,'supersede only after confirmed receipt');return Response.json({ok:true});}
  throw Error('unexpected network request '+method);
 };
 const prepareImage=async deal=>{prepared++;return{...deal,imageApprovalRequired:true,pendingDealImage:{...next().pendingDealImage,slackMessageTs:undefined,supersedesSlackMessageTs:undefined}};};
 return{f,messages,slackCalls,get posts(){return posts},get prepared(){return prepared},run:()=>refreshPendingDealPhoto(f.current,
  {now,request,prepareImage,token:'fixture-slack',channel:'C_FIXTURE',privateState:opts(f)})};
}
test('crash before Slack acceptance retains isolated preparation and resumes the same photo without generating again',async()=>{
 const f=refreshFixture({crashBeforePost:true});await assert.rejects(f.run(),/unconfirmed/);
 assert.equal(f.f.current.pendingDealImage,undefined);assert.equal(f.f.current.slackTs,previous.slackTs);
 const uuid=f.f.current.communityPhotoRefresh.clientMessageId;
 assert.equal((await f.run()).status,'refreshed');assert.equal(f.prepared,1);assert.equal(f.messages.length,1);
 assert.equal(f.messages[0].client_msg_id,uuid);assert.equal(f.f.current.pipelineLifecycle.manualDecision,'');
});
test('accepted photo followed by checkpoint failure is reconciled on the next run without reposting or reusing its old approval',async()=>{
 const f=refreshFixture({crashAfterPost:true});await assert.rejects(f.run(),/receipt write failed/);
 assert.equal(f.posts,1);assert.equal(f.f.current.slackTs,previous.slackTs);assert.equal(f.f.current.pendingDealImage,undefined);
 assert.equal((await f.run()).status,'refreshed');assert.equal(f.posts,1);assert.equal(f.prepared,1);
 assert.equal(f.f.current.slackTs,next().slackTs);assert.equal(f.f.current.pipelineLifecycle.manualDecision,'');assert.equal(f.f.current.approvedAt,undefined);
 // The later global feed writer can still fail. The private next-run input is
 // already the actual photo card, which needs its own fresh human checkmark.
 assert.throws(()=>{throw Error('unrelated feed commit failed');});
 const count=f.slackCalls.length;assert.equal((await f.run()).status,'unchanged');assert.equal(f.slackCalls.length,count);
});


test('private receipt checkpoint updates only its hydrated local row and baseline, preserving other candidates',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'community-photo-checkpoint-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dir=path.join(root,'.community-internal');fs.mkdirSync(dir,{mode:0o700});
 const other={id:'regular-other',title:'Unchanged',slackTs:'1796000000.000001'};
 fs.writeFileSync(path.join(dir,'queue.json'),JSON.stringify({deals:[other,previous]}),{mode:0o600});
 fs.writeFileSync(path.join(dir,'before.json'),JSON.stringify([previous]),{mode:0o600});
 const f=fixture();await persistCommunityPhotoReceipt(previous,next(),{...opts(f),root,persistLocal:true});
 const local=JSON.parse(fs.readFileSync(path.join(dir,'queue.json'))).deals;
 const before=JSON.parse(fs.readFileSync(path.join(dir,'before.json')));
 assert.deepEqual(local[0],other);assert.deepEqual(local[1],f.current);assert.deepEqual(before,[f.current]);
 for(const name of ['queue.json','before.json'])assert.equal(fs.statSync(path.join(dir,name)).mode&0o777,0o600);
});
test('a caller cannot replace the expected previous fingerprint with a different latest row fingerprint',async()=>{
 const f=fixture({...previous,title:'Concurrent change'});
 await assert.rejects(persistCommunityPhotoReceipt(previous,next(),{...opts(f),expectedFingerprint:communityPhotoQueueFingerprint(f.current)}),/fingerprint/);
 assert.equal(f.calls.includes('POST'),false);
});


test('private prepared photo intents never escape through the published Community projection',async()=>{
 const deal={...previous,imageApprovalRequired:false,communityPhotoRefresh:{stagedDeal:{description:'PRIVATE PREPARED COPY',submittedContent:{secret:'private'}}}};
 const result=await preparePublishedApprovedDeals([deal],{enabled:false,now});
 assert.equal(result.length,1);assert.equal(result[0].communityPhotoRefresh,undefined);
 assert.equal(JSON.stringify(result).includes('PRIVATE PREPARED COPY'),false);
});


test('shared public boundary strips prepared draft content and nested reviewer identity',()=>{
 for(const row of [{...previous},{id:'regular-carryover'}]) {
  const published=sharedRedact({...row,communityPhotoRefresh:{stagedDeal:{submittedContent:{description:'PRIVATE SOURCE'},pipelineLifecycle:{manualDecisionUser:'PRIVATE REVIEWER'}}}});
  assert.equal(published.communityPhotoRefresh,undefined);assert.equal(JSON.stringify(published).includes('PRIVATE SOURCE'),false);
  assert.equal(JSON.stringify(published).includes('PRIVATE REVIEWER'),false);
 }
});
test('generated v3 replacement UUID changes with the reviewed input even when its former message and image category are the same',async()=>{
 const ids=[];
 for(const description of ['Ein Kaffee gratis.','Eine Tasse Espresso gratis.']){
  const row={...previous,description},f=fixture(row);const sha='a'.repeat(64);
  const draft={version:1,sourceKind:'generated-owned',generationKey:'b'.repeat(64),inputHash:generatedPhotoInputHash(row),
   identityHash:generatedPhotoIdentityHash(row),sha256:sha,promptHash:'c'.repeat(64),model:'offline-test',
   visualSubject:'Eine Tasse Kaffee',assetKey:'coffee',photoUrl:`https://freefinder.at/assets/approved-deal-photos/${photoDigest(row.id).slice(0,16)}-${sha}.jpg`,generatedAt:now.toISOString()};
  const prepareImage=async deal=>({...deal,imageApprovalRequired:true,pendingDealImage:{version:3,sourceKind:'generated-owned',kind:'editorial-illustration',
   generationKey:draft.generationKey,draftContextHash:draft.inputHash,visualSubject:draft.visualSubject,key:'coffee',sha256:sha,
   previewURL:draft.photoUrl,offerId:row.id,sourceURL:row.url,preparedAt:now.toISOString(),generatedDealImage:draft}});
  const request=async(url,init)=>{
   const body=JSON.parse(init.body);
   if(new URL(url).pathname.endsWith('/chat.postMessage')){ids.push(body.client_msg_id);return Response.json({ok:true,ts:next().slackTs});}
   assert.ok(new URL(url).pathname.endsWith('/chat.update'));return Response.json({ok:true});
  };
  assert.equal((await refreshPendingDealPhoto(row,{now,request,prepareImage,token:'fixture',channel:'C_FIXTURE',privateState:opts(f)})).status,'refreshed');
 }
 assert.equal(ids.length,2);assert.notEqual(ids[0],ids[1]);
});

test('published calendar-review evidence keeps its literal and time but never its reviewer identity',async()=>{
 const calendar={at:'2026-11-30T15:00:00.000Z',user:'PRIVATE_DATE_REVIEWER',literal:'12.12.2026, 17:00 Uhr',yearAnchoredToSubmission:false};
 for(const row of [{...previous,imageApprovalRequired:false},{id:'ordinary-date-proof',title:'Fixture',communityDateReview:calendar}]) {
  const input={...row,communityDateReview:calendar};
  const expected={at:calendar.at,literal:calendar.literal,yearAnchoredToSubmission:false};
  const shared=sharedRedact(input);
  assert.deepEqual(shared.communityDateReview,expected);
  assert.equal(JSON.stringify(shared).includes(calendar.user),false);
  const [approved]=await preparePublishedApprovedDeals([input],{enabled:false,now});
  assert.deepEqual(approved.communityDateReview,expected);
  assert.equal(JSON.stringify(approved).includes(calendar.user),false);
  assert.equal(input.communityDateReview.user,calendar.user,'the private review input is not mutated');
 }
});

test('private review ignores only absent versus empty Vienna evidence in both writer directions',async()=>{
  const stored=Array.from({length:10},(_,i)=>({...previous,id:'community:example-'+i,isNew:true}));
  const normalized=stored.map(row=>({...row,isNew:false,viennaEvidence:{}}));
  const noCall=async()=>assert.fail('an empty Vienna placeholder must not trigger a write');
  await approvalSave(stored,normalized,noCall);
  await approvalSave(normalized,stored,noCall);
  assert.notEqual(communityPhotoQueueFingerprint(stored[0]),
    communityPhotoQueueFingerprint({...stored[0],viennaEvidence:{}}));
  for (const value of [null,false,[],{verified:false},{verified:true,detail:'Wien'},{type:'address'}]) {
    const changed={...stored[0],viennaEvidence:value};
    for(const [a,b] of [[stored[0],changed],[changed,normalized[0]]]){
      const posted=[];
      await approvalSave([a],[b],async (url,init)=>{
        posted.push(JSON.parse(init.body));
        return Response.json({ok:true,updated:1});
      });
      assert.deepEqual(posted,[{upserts:[b],removes:[]}]);
    }
  }
  for(const change of [{viennaVerified:true},{manualDecision:'reject'},
    {slackFormEditTs:'1796053000.000099'},{approvalBlock:{...previous.approvalBlock,noticeTs:'1796053000.000006'}},
    {approvalBlock:{...previous.approvalBlock,checkedAt:now.toISOString()}}]){
    const target=normalized.map((row,i)=>i===8?{...row,...change}:row);
    const posted=[];
    await approvalSave(stored,target,async(url,init)=>{
      posted.push(JSON.parse(init.body));
      return Response.json({ok:true,updated:1});
    });
    assert.deepEqual(posted,[{upserts:[target[8]],removes:[]}]);
  }
});

test('approval queue reports only counters and never marks a failed recovery complete',async()=>{
  const reports=[];
  const request=async(url,init)=>init.method==='GET'?Response.json({ok:true,deals:[previous]}):rejectedUpdate();
  const options={...opts({request}),report:event=>reports.push(event),wait:async()=>{}};
  await assert.rejects(saveApprovalQueue([previous],[{...previous,title:'changed'}],options),/HTTP 422/);
  assert.deepEqual(reports,[{event:'planned',upserts:1,removes:0},{event:'reconcile',operation:'upserts',count:1}]);
  reports.length=0;
  await saveApprovalQueue([previous],[{...previous,viennaEvidence:{}}],options);
  assert.deepEqual(reports,[{event:'planned',upserts:0,removes:0},{event:'completed',upserts:0,removes:0}]);
});

test('explicit storage limits and invalid batches never trigger a queue retry or disclose text',async()=>{
  for (const [status,reason] of [[503,'daily-limit'],[429,'rate-limit'],[422,'expiration'],[422,'invalid-batch'],[503,'PRIVATE EXAMPLE']]) {
    let calls=0;
    await assert.rejects(approvalSave([previous],[{...previous,title:'new'}],async()=>{
      calls++;
      return Response.json({ok:false,error:'Community review update failed',reason},{status});
    }),e=>e.message.includes('HTTP '+status) && !e.message.includes('PRIVATE EXAMPLE'));
    assert.equal(calls,1);
  }
});

test('fixed counters distinguish repeat observations without suppressing actual writes',async()=>{
  const initial=[previous,{...previous,id:'community:two'},{...previous,id:'community:three'}];
  const target=initial.map((row,i)=>({...row,approvalBlock:{...row.approvalBlock,
    ...(i===0?{checkedAt:now.toISOString()}:i===1?{lastRetryAttemptAt:now.toISOString()}:{noticeTs:'1796053000.000099'})}}));
  const counts=[],saved=[];
  const request=async(_,init)=>{saved.push(...JSON.parse(init.body).upserts);return Response.json({ok:true,updated:3});};
  await saveApprovalQueue(initial,target,{...opts({request}),reportChecks:c=>counts.push(c)});
  assert.deepEqual(counts,[{rechecked:1,rotated:1,other:1}]);
  assert.deepEqual(saved,target);
});

test('an unchanged held card retains the original reviewer time only after identical full-scan checks',async()=>{
  const past=new Date(+now-3600000).toISOString();
  const original={...previous,pipelineLifecycle:{...previous.pipelineLifecycle,manualDecisionAt:past},
    approvalBlock:{...previous.approvalBlock,noticeTs:'1796053000.000099',notifiedSignature:'seen',checkedAt:past}};
  const observed={...original,approvalBlock:{...original.approvalBlock,checkedAt:now.toISOString()},
    pipelineLifecycle:{...original.pipelineLifecycle,manualDecisionAt:now.toISOString()}};
  const copy=structuredClone(observed);
  const kept=preservePrivateHold(original,observed,now);
  assert.equal(kept,original);
  assert.deepEqual(observed,copy);
  await approvalSave([original],[kept],async()=>assert.fail('read-only observation rewrote the private row'));
  for(const change of [{title:'changed'},{validUntil:'2026-12-19'},{slackTs:'1796053000.000088'},
    {slackFormEditTs:'1796053000.000088'},{pendingDealImage:{version:3}},{submittedAt:now.toISOString()+'Z'},
    {pipelineLifecycle:{...observed.pipelineLifecycle,manualDecisionUser:'another-person'}},
    {pipelineLifecycle:{...observed.pipelineLifecycle,manualDecision:'rejected'}},
    {communityDateReview:{at:now.toISOString()}},{approvedAt:now.toISOString()},
    {approvalBlock:{...observed.approvalBlock,noticeTs:'1796053000.000088'}},
    {approvalBlock:{...observed.approvalBlock,reasons:['other']}},
    {approvalBlock:{...observed.approvalBlock,lastRetryAttemptAt:now.toISOString()}},
    {approvalBlock:undefined},{pipelineLifecycle:undefined}]){
    const row={...observed,...change};
    assert.equal(preservePrivateHold(original,row,now),row);
  }
  for(const patch of [{slackTs:''},{id:'other'},{originSource:'web'},{submissionId:'wrong'},
    {approvalBlock:{...original.approvalBlock,noticeTs:''}},{approvalBlock:{...original.approvalBlock,notifiedSignature:''}}]){
    const prior={...original,...patch}, row={...observed,...patch};
    assert.equal(preservePrivateHold(prior,row,now),row);
  }
});

test('full scan rotates held community cards while preserving room for public reviews and original bounds',()=>{
  const rows=Array.from({length:10},(_,i)=>({...previous,id:'community:row-'+i,submissionId:'row-'+i,
    slackTs:'1796053000.00000'+i,approvalBlock:{reasons:['Angebotsbeleg ausstehend'],checkedAt:now.toISOString()}}));
  const other=rows.slice(0,5).map((r,i)=>({...r,id:'public-'+i,originSource:'web',slackTs:'1796053001.00000'+i}));
  const checked=new Set(),single=new Set();
  for(let n=1;n<=20;n++){
    const run=maxThreads=>planApprovalRetries([...rows,...other],{maxThreads,maxDeals:500,now,runNumber:n}).approvalRetries;
    const full=run(24);
    assert.equal(full.length,4);
    assert.ok(full.includes(other[0]));
    assert.equal(full.filter(r=>rows.includes(r)).length,1);
    checked.add(full[0].id);
    const limited=run(1);
    assert.equal(limited.length,1);
    single.add(limited[0].id);
  }
  assert.equal(checked.size,10);
  assert.equal(single.size,11);
  for(const maxThreads of [1,24]){
    for (const start of [1,2]) {
      const covered=new Set();
      for(let runNumber=start;runNumber<=40;runNumber+=2){
        const {approvalRetries}=planApprovalRetries([...rows,...other],{maxThreads,maxDeals:500,now,runNumber});
        for(const row of approvalRetries) if(rows.includes(row)) covered.add(row.id);
      }
      assert.equal(covered.size,10);
    }
  }
});
