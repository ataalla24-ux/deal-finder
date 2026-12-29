import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {mergePendingQueue,filterRecentlySeenDeals} from '../scraper/slack-notify.js';
import {canonicalInstagramPostKey} from '../scraper/deal-evidence-utils.js';
import {postedCommunitySubmissionIds} from '../scraper/community-card-enrichment.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const at=new Date().toISOString();
const submission=(key,extra={})=>({id:`community:${key}`,submissionId:key,originSource:'community-submission',
  title:'Gratis Kaffee',brand:'Fixture Lokal',description:'Eingereichte Information zur manuellen Prüfung.',
  url:'',distance:'Wien',category:'kaffee',type:'gratis',submittedAt:at,pubDate:at,...extra});

function fixture(t,{intake,queue=[],live=[],moderation={},seen=[]}) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'community-initial-delivery-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  for(const dir of ['scraper','scripts','sentry']) fs.cpSync(path.join(root,dir),path.join(directory,dir),{recursive:true});
  fs.copyFileSync(path.join(root,'package.json'),path.join(directory,'package.json'));
  fs.symlinkSync(path.join(root,'node_modules'),path.join(directory,'node_modules'),'dir');
  for(const dir of ['docs','reviews','.community-internal']) fs.mkdirSync(path.join(directory,dir));
  for(const name of ['restaurant-coupon-documents.json','nordsee-coupon-cards-20261113.json','ai-credit-policy.json'])
    fs.copyFileSync(path.join(root,'reviews',name),path.join(directory,'reviews',name));
  const write=(name,value)=>fs.writeFileSync(path.join(directory,name),JSON.stringify(value));
  write('docs/deals.json',{deals:live});
  write('docs/deals-pending-all.json',{deals:[]});
  write('docs/deal-moderation.json',moderation);
  write('docs/slack-seen-posts.json',{generatedAt:at,suppressionDays:30,seenPostKeys:seen});
  write('.community-internal/intake.json',{deals:intake});
  write('.community-internal/queue.json',{deals:queue});
  fs.chmodSync(path.join(directory,'.community-internal/queue.json'),0o600);
  const trace=path.join(directory,'trace.jsonl');
  const preload=path.join(directory,'offline-network.mjs');
  fs.writeFileSync(preload,`import fs from 'node:fs';
const serialPath=process.env.OFFLINE_TRACE+'.sequence';
let serial=fs.existsSync(serialPath)?Number(fs.readFileSync(serialPath,'utf8')):0;
if(process.env.FAIL_RECEIPT_WRITE){const rename=fs.renameSync;fs.renameSync=(from,to)=>{if(String(to).endsWith('/queue.json')||String(to)==='.community-internal/queue.json')throw Error('offline receipt persist failed');return rename(from,to);};}
globalThis.fetch=async(url,options={})=>{
 const target=new URL(url),body=options.body?JSON.parse(options.body):null;
 fs.appendFileSync(process.env.OFFLINE_TRACE,JSON.stringify({url:target.href,body})+'\\n');
 if(target.hostname!=='slack.com') throw Error('Non-Slack request forbidden in initial intake');
 if(target.pathname.endsWith('/chat.postMessage')) {
  if(process.env.THROW_SUBMISSION && body.text?.includes('Deal-ID: community:'+process.env.THROW_SUBMISSION)) throw Error('offline transport failed');
  if(process.env.FAIL_SUBMISSION && body.text?.includes('Deal-ID: community:'+process.env.FAIL_SUBMISSION)) return Response.json({ok:false,error:'internal_error'});
  fs.writeFileSync(serialPath,String(++serial));
  return Response.json({ok:true,ts:'1796040000.'+String(serial).padStart(6,'0')});
 }
 if(target.pathname.endsWith('/chat.update')) return Response.json({ok:true});
 throw Error('Unexpected Slack read/write');
};`);
  return {directory,write,readQueue:()=>JSON.parse(fs.readFileSync(path.join(directory,'.community-internal/queue.json'))).deals,
    run(fail='',extra={}) {
      fs.writeFileSync(trace,'');
      const result=spawnSync(process.execPath,['scraper/slack-notify.js'],{cwd:directory,encoding:'utf8',timeout:30000,
        env:{...process.env,SENTRY_DISABLED:'1',SLACK_BOT_TOKEN:'offline',SLACK_CHANNEL_ID:'offline',
          COMMUNITY_QUEUE_PATH:'.community-internal/queue.json',PENDING_FILE_NAMES:'deals-pending-community.json',
          OPENAI_API_KEY:'',FIRECRAWL_API_KEY:'',DEAL_CARD_EDITOR_ENABLED:'0',FREEFINDER_DEAL_IMAGE_PILOT:'1',
          FREEFINDER_GENERATED_DEAL_PHOTOS:'1',APPROVAL_COPY_CACHE_ONLY:'1',FIRECRAWL_REVIEW_ENABLED:'0',SOCIAL_FOOD_REVIEW_ENABLED:'0',
          NODE_OPTIONS:`--import ${pathToFileURL(preload).href}`,OFFLINE_TRACE:trace,FAIL_SUBMISSION:fail,...extra}});
      const calls=fs.readFileSync(trace,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
      const cards=calls.filter(c=>c.url.endsWith('/chat.postMessage')&&/Deal-ID:/.test(c.body.text));
      return {result,calls,cards};
    }};
}

test('each saved submission reaches its own initial Slack card despite offer moderation, old expiry, seen/live URL or missing details',t=>{
  const url='https://www.instagram.com/p/DgQ3gXfgCuP/';
  const items=[
    submission('expired',{expires:'2000-01-01',validUntil:'2000-01-01'}),
    submission('moderated',{brand:'Blocked Fixture',title:'Gratis Bier',metaGraphAccepted:false,metaGraphBlockingReason:'offer-expired'}),
    submission('already-live',{url:'https://merchant.example/live'}),
    submission('seen-url',{url}),
    submission('same-url-a',{url:'https://merchant.example/shared'}),
    submission('same-url-b',{url:'https://merchant.example/shared'}),
    submission('missing-details',{brand:'',title:'',description:'',distance:'',expires:'',url:'https://merchant.example/unknown'}),
  ];
  const delivered=submission('already-sent',{url,slackTs:'1700000000.000001',slackThreadTs:'1700000000.000000',
    pipelineLifecycle:{stage:'manually-rejected',manualDecision:'rejected'}});
  const f=fixture(t,{intake:[...items,items[0],submission('already-sent',{url})],queue:[delivered],
    live:[{...items[2],id:'regular-live',submissionId:'',originSource:'merchant'}],
    moderation:{blockedProviders:['Blocked Fixture'],blockedIds:[delivered.id]},seen:['instagram:p:DgQ3gXfgCuP']});
  assert.equal(filterRecentlySeenDeals([items[3]],new Set(['instagram:p:DgQ3gXfgCuP'])).removed,1,'the seen-post fixture really matches the regular filter');
  const first=f.run();assert.equal(first.result.status,0,first.result.stderr+first.result.stdout);
  const ids=first.cards.map(c=>c.body.text.match(/Deal-ID:\s*(\S+)/)[1]);
  assert.deepEqual(new Set(ids),new Set(items.map(d=>d.id)));
  assert.equal(ids.length,items.length,'same submission retry collapses; two submissions sharing an offer do not');
  const queue=f.readQueue();assert.equal(queue.find(d=>d.id===delivered.id)?.slackTs,delivered.slackTs,'moderation/age cannot erase a confirmed submission receipt');
  assert.equal(queue.find(d=>d.id===delivered.id)?.pipelineLifecycle.manualDecision,'rejected');
  assert.deepEqual(new Set(postedCommunitySubmissionIds(queue)),new Set([...items.map(d=>d.submissionId),'already-sent']));
  for(const d of queue.filter(d=>d.id!==delivered.id)) {assert.equal(d.imageApprovalRequired,true);assert.equal(d.approvedAt,undefined);assert.equal(d.pipelineLifecycle.manualDecision,'');}
  assert.equal(new Set(first.cards.map(c=>c.body.client_msg_id)).size,items.length,'distinct submissions have distinct transport identities');
  for(const c of first.cards) assert.equal(c.body.attachments[0].blocks.some(b=>b.type==='image'),false);
  const second=f.run();assert.equal(second.result.status,0,second.result.stderr+second.result.stdout);assert.equal(second.cards.length,0,'receipt retry cannot repost');
});

test('failed Slack post stays unacknowledged and its original submission is delivered by a later retry',t=>{
  const f=fixture(t,{intake:[submission('failure')]});
  const failed=f.run('failure');assert.notEqual(failed.result.status,0);assert.equal(failed.cards.length,1);
  assert.deepEqual(postedCommunitySubmissionIds(f.readQueue()),[]);
  const retried=f.run();assert.equal(retried.result.status,0,retried.result.stderr+retried.result.stdout);assert.equal(retried.cards.length,1);
  assert.deepEqual(postedCommunitySubmissionIds(f.readQueue()),['failure']);
  assert.equal(failed.cards[0].body.client_msg_id,retried.cards[0].body.client_msg_id,'same submission has a stable transport identity across retries');
});

test('opt-in preflight delivers incomplete private intake as a text review without granting approval',t=>{
  const incomplete=submission('preflight-incomplete',{brand:'',title:'',description:'',distance:'',expires:'',url:''});
  const f=fixture(t,{intake:[incomplete]});
  const original=fs.readFileSync(path.join(f.directory,'.community-internal/intake.json'),'utf8');
  const held=f.run('',{FREEFINDER_COMMUNITY_SINGLE_APPROVAL:'1',FREEFINDER_GENERATED_DEAL_PHOTOS:'0'});
  assert.equal(held.result.status,0,held.result.stderr+held.result.stdout);
  assert.equal(held.cards.length,1);
  assert.match(held.cards[0].body.text,/manuell prüfen/);
  assert.doesNotMatch(held.cards[0].body.text,/Freigabebereit/);
  assert.deepEqual(postedCommunitySubmissionIds(f.readQueue()),[incomplete.submissionId]);
  assert.equal(f.readQueue()[0].communitySingleApproval,undefined);
  assert.equal(f.readQueue()[0].imageApprovalRequired,true);
  assert.equal(fs.readFileSync(path.join(f.directory,'.community-internal/intake.json'),'utf8'),original,
    'preflight must not consume or rewrite an incomplete submission');
  const recovered=f.run('',{FREEFINDER_COMMUNITY_SINGLE_APPROVAL:'0'});
  assert.equal(recovered.result.status,0,recovered.result.stderr+recovered.result.stdout);
  assert.equal(recovered.cards.length,0);
  assert.deepEqual(postedCommunitySubmissionIds(f.readQueue()),[incomplete.submissionId]);
});

test('municipal club stays a blocked private review, including the opt-in image preflight',t=>{
  const excluded=submission('club',{title:'Nudelbox 20 % günstiger',url:'https://vorteilsclub.wien.at/meine-vorteile/',
    description:'Angebot nur im Vorteilsclub der Stadt Wien.'});
  const f=fixture(t,{intake:[excluded]});
  const sent=f.run('',{FREEFINDER_COMMUNITY_SINGLE_APPROVAL:'1',FREEFINDER_AUTOMATIC_DEAL_PHOTOS:'0',DEAL_REMOVE_LINK_SECRET:'offline'});
  assert.equal(sent.result.status,0,sent.result.stderr+sent.result.stdout);
  assert.equal(sent.cards.length,1);
  const card=sent.cards[0].body;
  assert.match(card.text,/Gesperrt für die Veröffentlichung/);
  assert.doesNotMatch(card.text,/✅|Freigabebereit|https:|Bearbeiten/);
  assert.ok(card.attachments[0].blocks.every(b=>b.text?.type==='plain_text'));
  assert.equal(card.unfurl_links,false);
  assert.deepEqual(postedCommunitySubmissionIds(f.readQueue()),['club']);
  assert.equal(f.readQueue()[0].pipelineLifecycle.manualDecision,'');
  assert.equal(f.run().cards.length,0);
});

test('unposted Community queue rows deduplicate by submission identity while regular offers keep URL deduplication',()=>{
  const a=submission('first',{url:'https://www.instagram.com/p/DgQ3gXfgCuP/'});
  const b=submission('second',{url:a.url});
  assert.deepEqual(new Set(mergePendingQueue([a,b,a],[]).map(d=>d.id)),new Set([a.id,b.id]));
  const regular=d=>({...d,id:d.id.replace('community:','regular-'),submissionId:'',originSource:'merchant'});
  assert.equal(mergePendingQueue([regular(a),regular(b)],[]).length,1);
});


test('unrelated queued-source and Slack-history failures happen only after Community delivery has a durable receipt',t=>{
  const nowTs=String(Math.floor(Date.now()/1000))+'.000001';
  const other={id:'regular-source',title:'Gratis Kaffee',brand:'Fixture Cafe',description:'Eine Tasse Kaffee gratis in Wien',
    url:'https://merchant.example/unavailable',category:'kaffee',type:'gratis',distance:'Wien',pubDate:at,
    slackTs:nowTs,slackThreadTs:nowTs};
  const d=submission('independent-intake');
  const f=fixture(t,{intake:[d],queue:[other]});
  f.write('docs/deals-pending-food3.json',{deals:[{...other,id:'regular-new',slackTs:'',slackThreadTs:'',url:'https://merchant.example/new'}]});
  f.write('docs/slack-seen-posts.json',{generatedAt:'2000-01-01T00:00:00Z',suppressionDays:30,seenPostKeys:[]});
  const failed=f.run('',{PENDING_FILE_NAMES:'deals-pending-food3.json'});
  assert.notEqual(failed.result.status,0,'the unrelated history failure remains visible');
  assert.equal(failed.cards.length,1);
  assert.ok(failed.cards[0].body.text.includes(d.id));
  const firstSource=failed.calls.findIndex(c=>new URL(c.url).hostname!=='slack.com');
  const firstHistory=failed.calls.findIndex(c=>c.url.includes('/conversations.history?'));
  const posted=failed.calls.findIndex(c=>c===failed.cards[0]);
  assert.ok(firstSource>posted,'source validation starts after confirmed intake');
  assert.ok(firstHistory>posted,'regular seen-post sync starts after confirmed intake');
  assert.deepEqual(postedCommunitySubmissionIds(f.readQueue()),[d.submissionId]);
  const retried=f.run();assert.equal(retried.result.status,0,retried.result.stderr+retried.result.stdout);
  assert.equal(retried.cards.length,0,'a later dispatcher retry cannot repeat the already confirmed initial card');
});


test('unreadable private intake or receipt state fails before delivery rather than pretending the queue is empty',t=>{
  for(const name of ['.community-internal/intake.json','.community-internal/queue.json']) {
    const f=fixture(t,{intake:[submission('private-state-failure')]});
    fs.writeFileSync(path.join(f.directory,name),'{broken');
    const result=f.run();assert.notEqual(result.result.status,0);assert.equal(result.cards.length,0);
    assert.match(result.result.stderr,/Private Community/);
  }
});


test('a card transport error cannot block later submissions and a retry only sends the missing receipt',t=>{
  const f=fixture(t,{intake:[submission('transport-error'),submission('healthy-after-error')]});
  const first=f.run('',{THROW_SUBMISSION:'transport-error'});
  assert.notEqual(first.result.status,0,'partial delivery remains a retryable job failure');
  assert.equal(first.cards.length,2,'later healthy submissions are attempted');
  assert.deepEqual(postedCommunitySubmissionIds(f.readQueue()),['healthy-after-error']);
  const retry=f.run();assert.equal(retry.result.status,0,retry.result.stderr+retry.result.stdout);
  assert.equal(retry.cards.length,1);assert.ok(retry.cards[0].body.text.includes('community:transport-error'));
  assert.deepEqual(new Set(postedCommunitySubmissionIds(f.readQueue())),new Set(['transport-error','healthy-after-error']));
});

test('every private queue checkpoint retains owner-only file permissions',t=>{
  const f=fixture(t,{intake:[submission('private-mode')]});
  const result=f.run();assert.equal(result.result.status,0,result.result.stderr+result.result.stdout);
  assert.equal(fs.statSync(path.join(f.directory,'.community-internal/queue.json')).mode&0o777,0o600);
});

test('broken optional Graph or normalized metadata falls back per submission to the saved raw review card',t=>{
  const url='https://www.instagram.com/p/DgQ3gXfgCuP/';
  const bad=submission('broken-optional',{url,title:'Originale Einreichung',submittedContent:{title:'Originale Einreichung'}});
  const brokenNormalization=submission('broken-normalization',{location:{address:{toString:null}}});
  const f=fixture(t,{intake:[bad,brokenNormalization,submission('healthy-after-graph')]});
  f.write('docs/instagram-graph-post-evidence.json',{posts:[{postKey:canonicalInstagramPostKey(url),url,caption:{toString:null},graphAccepted:true}]});
  const result=f.run();assert.equal(result.result.status,0,result.result.stderr+result.result.stdout);
  assert.equal(result.cards.length,3);assert.ok(result.cards[0].body.text.includes('Originale Einreichung'));
  assert.match(result.result.stdout,/Community optional enrichment unavailable: community:broken-optional;/,'the exact Graph fixture reaches the row fallback');
  assert.match(result.result.stdout,/Community optional enrichment unavailable: community:broken-normalization;/);
  assert.deepEqual(new Set(postedCommunitySubmissionIds(f.readQueue())),new Set(['broken-optional','broken-normalization','healthy-after-graph']));
  for(const row of f.readQueue()) {assert.equal(row.imageApprovalRequired,true);assert.equal(row.approvedAt,undefined);}
  f.write('.community-internal/intake.json',{deals:[bad,brokenNormalization,submission('healthy-after-graph'),submission('new-after-broken-receipt')]});
  const retry=f.run();assert.equal(retry.result.status,0,retry.result.stderr+retry.result.stdout);
  assert.equal(retry.cards.length,1,'optional Graph metadata on existing receipts cannot block a later intake');
  assert.ok(retry.cards[0].body.text.includes('community:new-after-broken-receipt'));
  assert.equal(postedCommunitySubmissionIds(f.readQueue()).length,4,'confirmed old receipts survive the optional metadata failure');
});


test('a failed durable receipt checkpoint still stops delivery immediately',t=>{
  const f=fixture(t,{intake:[submission('checkpoint-failure'),submission('not-attempted-without-checkpoint')]});
  const result=f.run('',{FAIL_RECEIPT_WRITE:'1'});
  assert.notEqual(result.result.status,0);assert.match(result.result.stderr,/offline receipt persist failed/);
  assert.equal(result.cards.length,1,'a confirmed card must be checkpointed before any further send');
  assert.deepEqual(postedCommunitySubmissionIds(f.readQueue()),[]);
});

test('invalid private identity or file schema is never silently accepted or replaced with a generated ID',t=>{
  for(const payload of [{deals:{}},{deals:[submission('wrong-id',{id:'regular-forged'})]},{deals:[submission('missing-id',{submissionId:''})]}]) {
    const f=fixture(t,{intake:[]});f.write('.community-internal/intake.json',payload);
    const result=f.run();assert.notEqual(result.result.status,0);assert.equal(result.cards.length,0);
    assert.match(result.result.stderr,/Private Community/);
  }
});


test('raw fallback preserves historical submission aliases, human decisions and prepared photo intents on a damaged receipt row',t=>{
  const existing=submission('old-receipt',{slackTs:'1796000000.000001',slackThreadTs:'1796000000.000000',
    communityLinkedSubmissionIds:['old-alias'],location:{address:{toString:null}},
    communityPhotoRefresh:{version:1,status:'prepared',previousSlackTs:'1796000000.000001',
      clientMessageId:'12345678-1234-5234-a234-123456789012',preparedAt:at,
      stagedDeal:{id:'community:old-receipt',submissionId:'old-receipt',originSource:'community-submission',
        submittedContent:{title:'Retained private copy'},pendingDealImage:{sha256:'a'.repeat(64),previewURL:'https://freefinder.at/fixture.jpg'}}},
    pipelineLifecycle:{stage:'manually-rejected',manualDecision:'rejected'}});
  const f=fixture(t,{queue:[existing],intake:[submission('old-alias'),submission('fresh-after-old-alias')]});
  const result=f.run();assert.equal(result.result.status,0,result.result.stderr+result.result.stdout);
  assert.equal(result.cards.length,1,'a historical ACK alias cannot become a new initial notification');
  assert.ok(result.cards[0].body.text.includes('community:fresh-after-old-alias'));
  const retained=f.readQueue().find(row=>row.id===existing.id);
  assert.equal(retained.slackTs,existing.slackTs);
  assert.deepEqual(retained.communityLinkedSubmissionIds,['old-alias']);
  assert.deepEqual(retained.pipelineLifecycle,existing.pipelineLifecycle);
  assert.deepEqual(retained.communityPhotoRefresh,existing.communityPhotoRefresh,'the prepared replacement identity and private image snapshot remain recoverable');
  const retry=f.run();assert.equal(retry.result.status,0,retry.result.stderr+retry.result.stdout);assert.equal(retry.cards.length,0);
  assert.deepEqual(f.readQueue().find(row=>row.id===existing.id).communityPhotoRefresh,existing.communityPhotoRefresh);
});

test('the private delivery prioritises imminent dates and then the oldest tips, without dropping any ID', t => {
  const submittedAt=new Date(Date.now()-86400000).toISOString();
  const expires=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'}).format(new Date());
  const f=fixture(t,{intake:[submission('newest'),submission('oldest',{submittedAt}),submission('urgent',{expires})]});
  const first=f.run();
  assert.equal(first.result.status,0,first.result.stderr);
  assert.deepEqual(first.cards.map(c=>c.body.text.match(/Deal-ID:\s*community:(\S+)/)[1]),['urgent','oldest','newest']);
  assert.equal(f.run().cards.length,0);
});
