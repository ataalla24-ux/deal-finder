import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {cpSync, mkdirSync, mkdtempSync, rmSync, readdirSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openFirecrawlWork} from '../scraper/firecrawl-work.js';
import {loadDiscoveryState,saveDiscoveryState} from '../scraper/discovery-work-state.js';
import {acknowledgeDiscoveryOutbox,createDiscoveryLookup,discoveryCandidateHash,stageDiscoveryOutboxes} from '../scraper/discovery-work-handoff.js';
import {reverifyFirecrawlOutputs} from '../scraper/reverify-firecrawl-outputs.js';
import {mergeDiscoveryPublication} from './discovery-work-publish.mjs';
import {canonicalInstagramPostKey} from '../scraper/deal-evidence-utils.js';
import {mergeFirecrawlDealHistory, verifyFirecrawlDeals} from '../scraper/firecrawl-post-verifier.js';
import {searchFreshInstagramPosts, searchFreshWebDeals} from '../scraper/firecrawl-search-utils.js';

process.env.DISCOVERY_STATE_DURABLE='0';
const now=new Date('2026-07-23T12:00:00Z');
const ig='https://www.instagram.com/';
const target=ig+'ciosgrill/';
const web='https://merchant.example/';
function fixture(t,source) {
  const root=mkdtempSync(join(tmpdir(),'firecrawl-work-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const options={root,key:randomBytes(32).toString('hex'),now,graph:new Map()};
  return {
    options,
    open:(overrides={})=>openFirecrawlWork(source,{...options,...overrides}),
    read:()=>loadDiscoveryState(source,options),
    dir:join(root,'source-state','discovery-work',source),
  };
}
function normalize(row) {
  const url=row.url||row.post_url;
  const title=row.title||row.item_given_away;
  return {deal:{id:url+'-'+title,title,url,ownerUsername:row.ownerUsername,
    discoveryMethod:row.discoveryMethod||'firecrawl-agent',description:row.description||title}};
}
const verify=(work,rows,options={})=>verifyFirecrawlDeals(rows,{
  ...work.verification, now, registry:new Map(), graphEvidenceIndex:new Map(), maxNetworkVerifications:0,
  inspectDealUrlHealth:()=>{throw Error('offline');},...options,
});

async function centralFixture(t,withGraph=false) {
  const {open,read,options}=fixture(t,'gastro2');
  const url=ig+'p/DbDbw1Glw4Q/',postKey=canonicalInstagramPostKey(url);
  const caption='Gratis Premium Döner in Wien bis 31. Juli 2026';
  const post={postKey,url,caption,ownerUsername:'ciosgrill',sourceAccountType:'merchant',
    mediaId:'17890000000000001',sourcePublishedAt:'2026-07-21T11:42:41.000Z',
    sourcePublishedAtSource:'instagram-graph-timestamp',ocrText:'',graphAccepted:true,
    graphRejection:'',blockingReason:'',verifiedAt:now.toISOString()};
  const registry=new Map([['ciosgrill',{username:'ciosgrill',accountType:'merchant',viennaVerified:true,
    verificationSource:'historical-profile-address-evidence'}]]);
  const work=open();
  work.agent([{post_url:url,item_given_away:caption}],{id:'agent-fixture',kind:'agent'});
  const {deals}=work.drain(raw=>({deal:{id:'g2-fixture',title:caption,brand:'ciosgrill',description:caption,
    source:'Firecrawl Gastro #2',url:raw.post_url,price:0,expiresOriginal:'',conditions:{portions:1},
    pubDate:now.toISOString(),pubDateSource:'firecrawlAgentRun'}}));
  const result=await verify(work,deals,{registry,graphEvidenceIndex:withGraph?new Map([[postKey,post]]):new Map(),
    maxNetworkVerifications:1,inspectDealUrlHealth:async url=>({status:200,finalUrl:url,checkedAt:now.toISOString(),
      contentHints:{title:'Cio’s Grill auf Instagram: "'+caption+'"',
        description:'120 likes, 5 comments - ciosgrill on July 21, 2026: "'+caption+'"',textSnippet:caption+'.'},
      dateHints:{publicationDate:post.sourcePublishedAt,publicationDateSource:'timeDatetime'}})});
  assert.equal(result.length,1);
  assert.equal(work.finish(result).awaitingDelivery,1);
  const docsDir=join(options.root,'docs');
  mkdirSync(docsDir);
  const file=join(docsDir,'deals-pending-gastro2.json');
  const write=deals=>writeFileSync(file,JSON.stringify({deals}));
  write(result);
  const refresh=(patch={},settings={})=>reverifyFirecrawlOutputs({docsDir,key:options.key,now:new Date(+now+300000),
    graphEvidenceIndex:new Map([[postKey,{...post,...patch}]]),...settings});
  const pending=()=>JSON.parse(readFileSync(file,'utf8')).deals;
  const ack=(deal,lookup=createDiscoveryLookup(options),slackTs='1784808600.000123')=>
    acknowledgeDiscoveryOutbox(deal,{...options,lookup,stage:'slack-delivered',slackTs,now:new Date(+now+600000)});
  return {options,read,write,original:result[0],file,refresh,pending,ack};
}

for(const prior of ['verified-original-post','verified-meta-graph']) {
  test('Central proof refresh from '+prior+' survives a restart and closes only on an exact Slack receipt',async t=>{
    const {options,original,read,file,refresh,pending,ack}=await centralFixture(t,prior==='verified-meta-graph');
    assert.equal(original.postVerification.status,prior);
    const base=read();
    assert.equal(stageDiscoveryOutboxes(options).matched,1);
    await refresh();
    const verified=read();
    assert.equal(verified.outbox.length,1);
    assert.equal(Object.values(verified.receipts)[0].stage,'candidate-retained');
    assert.equal(mergeDiscoveryPublication(base,base,verified).outbox.length,1);
    // A restart after publishing the pending file but before chat.postMessage
    // must reverify the selected result without treating it as delivered.
    await refresh();
    const [deal]=pending();
    assert.notEqual(discoveryCandidateHash(original),discoveryCandidateHash(deal));
    assert.doesNotMatch(readFileSync(file,'utf8'),/originalHash|verifiedCandidateHash|candidate-retained|_discoveryWork/);
    assert.deepEqual(stageDiscoveryOutboxes(options),{matched:1,files:1,reused:0});
    assert.throws(()=>ack(deal,undefined,''),/invalid-discovery-delivery/);
    for(const delta of [{price:2},{conditions:{portions:2}},{branch:'other'},{validUntil:''},{title:'Other'}]) {
      assert.equal(ack({...deal,...delta}).acknowledged,0);
    }
    assert.equal(read().outbox.length,1);
    assert.equal(ack(deal).acknowledged,1);
    assert.equal(ack(deal).acknowledged,0);
    const confirmed=read(),receipt=Object.values(confirmed.receipts)[0];
    assert.equal(receipt.stage,'slack-delivered');
    assert.equal(receipt.candidateHash,discoveryCandidateHash(original));
    assert.equal(receipt.verifiedCandidateHash,discoveryCandidateHash(deal));
    assert.equal(mergeDiscoveryPublication(verified,verified,confirmed).outbox.length,0);
  });
}

test('a different source, duplicate ID and URL, changed original or changed Graph conditions cannot create a bridge',async t=>{
  const {options,original,read,write,refresh,pending,ack}=await centralFixture(t);
  const other='food3';
  saveDiscoveryState(other,{...read(),source:other},options);
  write([original,original]);
  await refresh();
  assert.equal(createDiscoveryLookup(options)(pending()[0]),undefined);
  write([{...original,price:5}]);
  await refresh();
  assert.equal(createDiscoveryLookup(options)(pending()[0]),undefined);
  write([original]);
  await refresh({ocrText:'Nur bei Mindestumsatz von 20 Euro'});
  assert.equal(createDiscoveryLookup(options)(pending()[0]),undefined);
  write([original]);
  await refresh({caption:'Gratis Döner erst ab 30 Euro in Wien bis 31. Juli 2026'});
  assert.equal(createDiscoveryLookup(options)(pending()[0]),undefined);
  assert.equal(Object.keys(read().receipts).length,0);
  write([original]);
  await refresh();
  const [selected]=pending();
  assert.deepEqual(createDiscoveryLookup(options)(selected).map(r=>r.source),['gastro2']);
  assert.equal(ack(selected).acknowledged,1);
  assert.equal(loadDiscoveryState(other,options).outbox.length,1);
});

test('a failed Graph recheck revokes a prior lookup and leaves the original open for an exact retry',async t=>{
  const {options,read,refresh,pending,ack,write}=await centralFixture(t);
  await refresh();
  const [selected]=pending(),lookup=createDiscoveryLookup(options);
  assert.equal(lookup(selected).length,1);
  await refresh({blockingReason:'non-original-repost',graphAccepted:false});
  assert.deepEqual(pending(),[]);
  assert.equal(ack(selected,lookup).acknowledged,0);
  assert.equal(read().outbox.length,1);
  write([selected]);
  assert.equal(createDiscoveryLookup(options)(selected),undefined);
  await refresh();
  assert.equal(ack(pending()[0]).acknowledged,1);
});
test('all returned results survive an interruption before local filtering, independent of the requested limit',async t=>{
  const {open,read,dir}=fixture(t,'food3');
  const rows=[
    {url:ig+'p/GraphFreshPost1/',title:'@ciosgrill Neues Foto'},
    {url:ig+'p/WrongAuthor/',title:'@other Gratis Pizza in Wien'},
    {url:ig+'p/NotADeal/',title:'@ciosgrill Gewinnspiel: Gratis Pizza zu gewinnen'},
    {url:ig+'p/WaitingPost/',title:'@ciosgrill Gratis Kaffee in Wien'},
    {url:ig+'p/WaitingPost/',title:'@ciosgrill Gratis Kaffee in Wien'},
    {url:target,title:'@ciosgrill Profil'},null,
  ];
  const work=open();
  await searchFreshInstagramPosts({search:async (_query,params)=>{
    assert.equal(params.limit,1); return {web:rows};
  }},target,{onIndexRows:work.index(),limit:1,now});
  const before=read();
  assert.equal(before.counts.observed,7);
  assert.equal(before.counts.repeated,1);
  assert.equal(before.queue.length,6);
  assert.ok(before.queue.every(row=>row.reason==='received'));
  for(const name of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir,name),'utf8'),/ciosgrill|GraphFreshPost1/);
  const next=open();
  const {deals}=next.drain(normalize);
  assert.equal(deals.length,1);
  const result=await verify(next,deals);
  assert.equal(result.length,0);
  const summary=next.finish(result);
  assert.equal(summary.closed,2);
  assert.equal(summary.pending,4);
  assert.equal(summary.awaitingDelivery,0);
  assert.ok(read().queue.some(row=>row.reason==='original-evidence-required'));
  // Later evidence for this exact post can resolve a textless snippet.
  const url=rows[0].url,postKey=canonicalInstagramPostKey(url);
  const graph=new Map([[postKey,{postKey,url,ownerUsername:'ciosgrill',
    sourcePublishedAt:'2026-07-22T08:30:00.000Z',sourcePublishedAtSource:'instagram-graph-timestamp',
    caption:'1+1 gratis in Wien bis 31. Juli 2026.',ocrText:'1+1 GRATIS',graphAccepted:true,
    graphRejection:'',blockingReason:'',verifiedAt:'2026-07-23T11:30:00.000Z'}]]);
  const later=open({graph,now:new Date(+now+60000)});
  const resumed=later.drain(normalize);
  const verified=await verify(later,resumed.deals,{graphEvidenceIndex:graph});
  assert.equal(verified.length,1);
  assert.equal(verified[0].discoveredAt,now.toISOString());
  assert.equal(verified[0].postVerification.status,'verified-meta-graph');
  assert.equal(read().outbox.length,0);
  assert.equal(later.finish(verified).awaitingDelivery,1);
  assert.doesNotMatch(JSON.stringify(verified),/_discoveryWork|keyHash|firstSeenAt/);
  assert.equal(read().outbox[0].item.raw.title,rows[0].title);
});

test('permalink siblings remain separate, agent claims alone never reach an outbox',async t=>{
  const {open,read}=fixture(t,'firecrawl4');
  const work=open(),target={id:'broad-agent:1',kind:'broad-agent'};
  const rows=['Pizza 1+1 am 22. Juli','Gratis Kaffee am 23. Juli'].map(item_given_away=>({item_given_away,post_url:web+'menu'}));
  work.agent(rows,target);
  work.agent([...rows].reverse(),target);
  const raw=read();
  assert.equal(raw.queue.length,3);
  assert.equal(raw.queue.find(row=>row.children).children.length,2);
  const next=open();
  const {deals}=next.drain(normalize);
  assert.equal(deals.length,2);
  const history=mergeFirecrawlDealHistory(deals,[{...deals[0],title:'Alter Preis'}],{now,independentOffers:true});
  assert.deepEqual(history.deals.map(d=>d.title).sort(),rows.map(row=>row.item_given_away).sort());
  const verified=await verify(next,history.deals);
  assert.deepEqual(verified,[]);
  next.finish(verified);
  assert.equal(read().queue.filter(row=>row.reason==='original-page-required').length,2);
  assert.equal(read().outbox.length,0);
});

test('web results rotate through the same provider allowance and deferred rows resume without another search',async t=>{
  const {open,read}=fixture(t,'gastro2');
  const rows=Array.from({length:20},(_,i)=>({url:web+'offer/'+i,title:'Gratis Kaffee in Wien'}));
  const work=open();
  await searchFreshWebDeals({search:async()=>({web:rows})},web,{onIndexRows:work.index(),limit:12,now});
  assert.equal(read().queue.length,20);
  const attempts=[];
  for(let i=0;i<2;i++) {
    const round=open({now:new Date(+now+i*60000)});
    const {deals}=round.drain(normalize);
    assert.equal(deals.length,20);
    const verified=await verify(round,deals,{maxNetworkVerifications:1,inspectDealUrlHealth:async url=>{
      attempts.push(url);
      if(!i) return {status:503,transientError:true};
      return {status:200,finalUrl:url,contentHints:{title:'Gratis Kaffee in Wien',description:'Gratis Kaffee in Wien für alle Gäste.'}};
    }});
    assert.equal(verified.length,i);
    const counts=round.finish(verified);
    assert.equal(counts.pending,20-i);
    assert.equal(counts.awaitingDelivery,i);
  }
  assert.deepEqual(attempts,[rows[0].url,rows[1].url]);
  assert.equal(read().queue.filter(row=>row.reason==='original-page-deferred').length,19);
});

test('all five command entry points checkpoint private inputs before filtering with verification capacity exhausted',t=>{
  const root=mkdtempSync(join(tmpdir(),'firecrawl-cli-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const code=fileURLToPath(new URL('../',import.meta.url));
  cpSync(join(code,'scraper'),join(root,'scraper'),{recursive:true});
  for(const name of ['scripts','sentry','node_modules','package.json']) symlinkSync(join(code,name),join(root,name));
  mkdirSync(join(root,'docs'));
  const key=randomBytes(32).toString('hex');
  const program=`
    import {mock} from 'node:test';
    import {Socket} from 'node:net';
    import Firecrawl from '@mendable/firecrawl-js';
    mock.timers.enable({apis:['Date'],now:Date.UTC(2026,11,12,10)});
    mock.method(Socket.prototype,'connect',()=>{throw Error('offline');});
    globalThis.fetch=async()=>{throw Error('offline');};
    mock.method(Firecrawl.prototype,'search',async query=>{
      mock.timers.tick(7100);
      const username=query.match(/"@([^"]+)"/)?.[1]||'cafe';
      const base=query.includes('site:instagram.com/')?'https://www.instagram.com/p/':'https://'+query.match(/site:([a-z0-9.-]+)/)?.[1]+'/';
      return {web:[{title:'@'+username,description:'Gratis Kaffee in Wien',url:base+'Fixture/'},
        {title:'@'+username,description:'Neues Foto',url:base+'Unclear/'}]};
    });
    mock.method(Firecrawl.prototype,'startAgent',async()=>({success:true,id:'fixture'}));
    mock.method(Firecrawl.prototype,'getAgentStatus',async()=>({status:'completed',data:{deals:[{
      item_given_away:'Gratis Kaffee in Wien',brand_or_store:'Kaffeehaus',post_url:'https://www.instagram.com/p/AgentOnly/'
    }]}}));
    await import('./scraper/firecrawl-'+process.argv[1]+'.js');
  `;
  for(const [index,[filename,source]] of [['gastro2','gastro2'],['food3','food3'],['consumables','firecrawl2'],
    ['instagram-direct4','firecrawl4'],['instagram-gastro5','firecrawl5']].entries()) {
    const env={PATH:process.env.PATH,SENTRY_DISABLED:'1',FIRECRAWL_POST_VERIFY_MAX:'0',FIRECRAWL_API_URL:'https://offline.invalid',
      FIRECRAWL2_TARGETS_PER_RUN:'1',FIRECRAWL3_TARGETS_PER_RUN:'1',FIRECRAWL5_TARGETS_PER_RUN:'1',
      DISCOVERY_STATE_REQUIRED:'1',DISCOVERY_STATE_KEY:key,DISCOVERY_STATE_DURABLE:'0',['FIRECRAWL_API_KEY'+(index+1)]:'fixture'};
    execFileSync(process.execPath,['--input-type=module','-e',program,filename],{cwd:root,env,timeout:20000,stdio:'pipe'});
    const report=JSON.parse(readFileSync(join(root,'docs','deal-pipeline-last-run-'+source+'.json'),'utf8'));
    assert.equal(report.status,'completed',source+' '+report.errors);
    assert.ok(report.diagnostics.work.observed>=2,source);
    assert.ok(report.counts.normalizedCandidates>=1,source);
    const state=loadDiscoveryState(source,{root,key});
    assert.ok(state.queue.some(row=>row.reason==='original-evidence-required'),source);
    assert.equal(state.outbox.length,0,source);
    assert.equal(report.counts.acceptedDeals,0,source);
    assert.equal(report.counts.rejectedDeals,report.diagnostics.work.closed,source);
    assert.equal(Object.values(report.diagnostics.work.pendingByReason).reduce((a,b)=>a+b,0),state.queue.length,source);
    assert.doesNotMatch(JSON.stringify(report),/Unclear|AgentOnly|Fixture|_discoveryWork/);
  }
});

test('rate-limit and uncertain job survive restart in the private checkpoint only',async t=>{
  const {runBoundedFirecrawlAgent}=await import('../scraper/firecrawl-agent-utils.js');
  const x=fixture(t,'gastro2');
  const work=x.open();
  const starts=[],polls=[],cancels=[];
  const client={
    async startAgent(){starts.push(1);return {id:'private-test-job'};},
    async getAgentStatus(id){polls.push(id);throw Error('network');},
    async cancelAgent(id){cancels.push(id);return false;},
  };
  await assert.rejects(runBoundedFirecrawlAgent(client,{},{onJob:work.onJob}),e=>e.cancelled===false);
  assert.equal(x.read().activeAgentJob,'private-test-job');
  await assert.rejects(x.open().resume(client),e=>e.code==='firecrawl-agent-unresolved');
  assert.equal(x.read().activeAgentJob,'private-test-job');
  client.getAgentStatus=async id=>{polls.push(id);return {status:'cancelled'};};
  await x.open().resume(client);
  assert.equal(x.read().activeAgentJob,undefined);
  assert.deepEqual(starts,[1]);
  assert.deepEqual(cancels,['private-test-job','private-test-job']);
  assert.deepEqual(polls,Array(3).fill('private-test-job'));
  const retryAt=+now+121000;
  x.open().pauseSearch(retryAt);
  await assert.rejects(x.open({now:new Date(retryAt-1)}).resume(client),e=>e.retryAt===retryAt);
  await x.open({now:new Date(retryAt)}).resume(client);
});
