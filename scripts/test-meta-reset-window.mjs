import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {archiveCommit, archiveCut, archiveGuard, archiveToken, needsSettlement} from '../scraper/discovery-archive.js';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {createGraphCheckpoint} from '../scraper/instagram-media-checkpoint.js';
import {buildConfig, runMetaInstagramCollector} from '../scraper/meta-instagram-deals.js';
import {enrichInstagramGraphMedia} from '../scraper/instagram-media-evidence.js';

const now=new Date('2026-12-28T18:24:00Z');
const at=h=>new Date(+now+h*3600000).toISOString();
const account={username:'testcafe',category:'food',accountType:'merchant',verifiedVienna:true};
const post=(id='101')=>({
  item:{id,username:account.username,caption:'Unser Wiener Kaffee im Advent',
    timestamp:at(-2),permalink:'https://www.instagram.com/p/TestCafe'+id+'/',
    media_type:'IMAGE',media_url:'https://scontent.cdninstagram.com/cafe'+id+'.jpg?sig=old'},
  context:{sourceType:'account',sourceName:'@testcafe',account},
});
const change=(entry,update)=>({...entry,item:{...entry.item,...update}});
const ad={id:'567',ad_creative_bodies:['Unser täglicher Kaffee'],publisher_platforms:['instagram'],
  ad_snapshot_url:'https://example.invalid/creative?temporary=one'};
const emptyMedia={report:{audit:{}},cache:{},backlog:[]};
const offline='/__freefinder_offline_fixture__';
const config={...buildConfig({INSTAGRAM_ACCESS_TOKEN:'offline',INSTAGRAM_USER_ID:'9876',
  META_INSTAGRAM_ACCOUNTS:account.username,META_INSTAGRAM_VERIFIED_ACCOUNTS:account.username,
  META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1',
  META_INSTAGRAM_MEDIA_OCR_ENABLED:'1',META_INSTAGRAM_MEDIA_VISION_ENABLED:'1',
  META_INSTAGRAM_MEDIA_LLM_ENABLED:'1'},now),coverageMode:true,dailyCoverage:false,foodSourcesOnly:false,foodAccountShare:0,
  hashtags:[],taggedMediaEnabled:false,adLibraryToken:'',maxAccountsPerRun:1,maxAccountBackfill:0,
  maxRetries:0,maxGraphRequests:3,maxPagesPerSource:3,
  statePath:offline+'/state',outputPath:offline+'/output',graphEvidencePath:offline+'/evidence'};

// Use the same signed-index reader without setting a process secret, changing
// the production index or relying on a particular set of real posts.
function manifest(rows) {
  const secret='ef'.repeat(32);
  const tags=rows.map(({key,version})=>archiveToken('meta-instagram',key,version,secret)).sort();
  const index=Buffer.from(JSON.stringify({version:1,snapshot:archiveCommit,cut:archiveCut,tags}));
  const lookup=archiveGuard(index,createHash('sha256').update(index).digest('hex'));
  const archivedVersion=(source,key,version)=>lookup(source,key,version,secret);
  return {archivedVersion,isArchived:(source,row)=>!needsSettlement(row)&&archivedVersion(source,row.key,row.version)};
}
const active={archivedVersion:()=>false,isArchived:()=>false};
function fixture(posts=[post()],ads=[]) {
  let state;
  const save=p=>{state=structuredClone(p);};
  const seed=createGraphCheckpoint({owner:'origin',now:new Date(at(-1)),config,save,archive:active});
  seed.intake(posts);
  seed.ads(ads);
  const archive=manifest(state.queue);
  return {get state(){return state;},start:(previous=state,index=archive)=>createGraphCheckpoint({
    owner:'offline',now,config,save,previous:structuredClone(previous),archive:index})};
}

test('an unchanged archive keeps its original evidence and can be reopened without a new observation',()=>{
  const entry=post(), f=fixture([entry],[ad]);
  const prior=structuredClone(f.state);
  const checkpoint=f.start();
  const same=change(entry,{media_url:'https://other.cdninstagram.com/cafe101.jpg?sig=renewed'});
  same.context={sourceType:'hashtag',sourceName:'#wien'};
  const sameAd={...ad,ad_snapshot_url:'https://example.invalid/creative?temporary=two'};
  assert.ok(checkpoint.archivedPost(same));
  assert.ok(checkpoint.archivedAd(sameAd));
  assert.deepEqual(checkpoint.resume().backlog,[]);
  checkpoint.intake([same]);
  checkpoint.ads([sameAd]);
  assert.equal(checkpoint.beforeModel(same,{}),false);
  checkpoint.packet([change(same,{_mediaEvidence:{ocrText:'test'}})]);
  const report=checkpoint.resolve(emptyMedia,[{entry:same,outcome:{rejection:'alcohol-offer'}}],
    new Map(),new Map(),{ad:assert.fail,post:assert.fail});
  assert.equal(report.archived,2);
  assert.equal(report.open,2);
  assert.equal(report.reconciliation.recheckedAds,0);
  assert.deepEqual(f.state.queue,prior.queue);
  assert.deepEqual(f.state.outbox,prior.outbox);
  assert.deepEqual(f.state.receipts,prior.receipts);
  const missing=f.start({...prior,queue:[]});
  assert.ok(missing.archivedPost(same));
  assert.ok(missing.archivedAd(sameAd));
  assert.deepEqual(f.start(f.state,active).resume().backlog.map(r=>r.item),[entry.item]);
});

test('new captions, previously missing originals and unrelated posts published before the cut remain active',()=>{
  const preview=change(post(),{media_type:'VIDEO',media_url:'',thumbnail_url:'https://cdninstagram.com/preview.jpg'});
  const original=change(preview,{media_url:'https://cdninstagram.com/source.mp4'});
  const fresh=change(post('102'),{caption:'1+1 gratis Kaffee in Wien'});
  const f=fixture([preview,post('102')]);
  const prior=structuredClone(f.state.queue);
  const checkpoint=f.start();
  const rows=[original,fresh,post('103')];
  for(const entry of rows) assert.equal(checkpoint.archivedPost(entry),false);
  checkpoint.intake([...rows,preview,post('102')]);
  assert.deepEqual(f.state.queue.slice(0,2),prior);
  assert.deepEqual(f.start().resume().backlog.map(r=>r.item),rows.map(r=>r.item));
});

test('pending model confirmations and protected handoffs override the archive for their own revision',()=>{
  const entry=post(), f=fixture(), prior=f.state;
  const {key,version}=prior.queue[0], token=discoveryReceiptKey(key,version);
  const row=prior.queue[0];
  for (const data of [
    {receiptPending:[token]}, {inFlight:{key,version}},
    {receipts:{[token]:{key,version,stage:'candidate-retained'}}},
    {queue:[{...row,model:{status:'uncertain'}}]},
    {queue:[{...row,reason:'candidate-handoff-pending'}]},
    {queue:[{...row,reason:'model-receipt-pending'}]},
    {queue:[{...row,revisedCandidate:{deal:{id:'updated'}}}]},
  ]) {
    const cp=f.start({...prior,...data});
    assert.equal(cp.archivedPost(entry),false);
    assert.equal(cp.resume().backlog.length,1);
    if(data.inFlight || data.receiptPending) assert.ok(cp.unconfirmed(entry));
  }
});

for (const interrupted of [false,true]) test('prior request stays open for its receipt only, interrupted='+interrupted,async()=>{
  const entry=post(), f=fixture(), row=f.state.queue[0];
  const {key,version}=row, token=discoveryReceiptKey(key,version);
  row.reason=interrupted?'model-submitted':'model-receipt-pending';
  row.evidence={ocrText:'Wiener Kaffee',analyzedAt:at(-1),aiPending:true};
  if(interrupted) f.state.inFlight={key,version,at:at(-1)};
  else f.state.receiptPending=[token];
  const prior=structuredClone(row), checkpoint=f.start();
  assert.ok(checkpoint.unconfirmed(entry));
  assert.ok(checkpoint.receiptOnly(entry));
  assert.equal(checkpoint.archivedPost(entry),false);
  assert.equal(checkpoint.receiptOnlyCount,1);
  assert.deepEqual(checkpoint.receiptOnlyMediaIds(7),[entry.item.id]);
  assert.equal(checkpoint.resume().backlog.length,1);
  assert.equal(checkpoint.resume().cache[entry.item.id].ocrText,row.evidence.ocrText);
  assert.deepEqual(checkpoint.resume({forMedia:true}).backlog,[]);
  assert.ok(!checkpoint.resume({forMedia:true}).cache[entry.item.id]);
  assert.equal(checkpoint.beforeModel(entry,{}),false);
  checkpoint.intake([entry]);
  const result=await enrichInstagramGraphMedia([entry],config,now,{
    backlog:[entry],checkpoint,prioritizeOffers:true,tools:{tesseract:true},
    evidenceReason:assert.fail,analyzeItem:assert.fail,openAiFetchImpl:assert.fail,mediaFetchImpl:assert.fail});
  assert.equal(result.report.localReview.screened,0);
  assert.equal(result.report.totalModelCalls,0);
  assert.equal(result.report.analyzed,0);
  assert.equal(result.report.backlogPending,0);
  assert.equal(result.report.unconfirmedRequests,1);
  const report=checkpoint.resolve(result,[{entry,outcome:{rejection:'non-food-ad'}}],new Map());
  assert.equal(report.receiptOnly,1);
  assert.equal(report.receiptPending,1);
  assert.equal(report.open,1);
  assert.equal(report.archived??0,0);
  assert.deepEqual(f.state.receiptPending,[token]);
  assert.deepEqual(f.state.queue,[prior]);
  assert.deepEqual(f.state.decisions,{});
  assert.deepEqual(f.state.outbox,[]);
  const updated=change(entry,{caption:'Gratis Kaffee in Wien zur Eröffnung'});
  assert.equal(checkpoint.skipMedia(updated),false);
  checkpoint.intake([updated]);
  assert.deepEqual(f.state.queue[0],prior);
  assert.deepEqual(f.start().resume({forMedia:true}).backlog.map(r=>r.item),[updated.item]);
});

test('active candidates, additional evidence and unmatched model receipts are protected from the receipt-only view',()=>{
  const entry=post(), f=fixture(), prior=f.state, row=prior.queue[0];
  const {key,version}=row, token=discoveryReceiptKey(key,version);
  prior.receiptPending=[token];
  for (const data of [
    {receipts:{[token]:{key,version,stage:'candidate-retained'}}},
    {queue:[{...row,deal:{id:'saved'}}]},
    {queue:[{...row,revisedCandidate:{deal:{id:'changed'}}}]},
    {queue:[{...row,reason:'candidate-handoff-pending'}]},
    {queue:[{...row,evidence:{ai:{isDeal:true}}}]},
    {queue:[{...row,evidence:{ocrAnalyzedAt:now.toISOString()}}]},
    {inFlight:{key,version,at:now.toISOString()}},
  ]) {
    const cp=f.start({...prior,...data});
    assert.ok(cp.unconfirmed(entry));
    assert.equal(cp.receiptOnly(entry),false);
    assert.equal(cp.skipMedia(entry),false);
    assert.equal(cp.resume({forMedia:true}).backlog.length,1);
  }
  const unknown=f.start(prior,active);
  assert.ok(unknown.unconfirmed(entry));
  assert.equal(unknown.receiptOnlyCount,0);
  assert.equal(unknown.skipMedia(entry),false);
});

test('a current model submission can complete and its uncertain response remains in the current packet',()=>{
  const f=fixture(), checkpoint=f.start(), fresh=post('105');
  checkpoint.intake([fresh]);
  assert.ok(checkpoint.beforeModel(fresh,{ocrText:'test'}));
  assert.ok(f.state.inFlight);
  assert.equal(checkpoint.skipMedia(fresh),false);
  assert.ok(checkpoint.afterModel(fresh,{ocrText:'test',aiFailure:{needsReceipt:true}}));
  assert.equal(f.state.inFlight,null);
  assert.ok(checkpoint.unconfirmed(fresh));
  assert.equal(checkpoint.receiptOnly(fresh),false);
  const report=checkpoint.resolve(emptyMedia,[{entry:fresh,outcome:{rejection:'no-concrete-offer'}}],new Map());
  assert.equal(report.receiptPending,1);
  assert.equal(report.receiptOnly??0,0);
  assert.equal(f.state.queue[1].reason,'model-receipt-pending');
  assert.equal(f.state.queue[1].evidence.ocrText,'test');
});

test('a protected current submission on a listed token can finish its successful response and final packet',()=>{
  const entry=post(), f=fixture();
  f.state.queue[0].reason='candidate-handoff-pending';
  const cp=f.start();
  assert.ok(cp.beforeModel(entry,{ocrText:'current'}));
  assert.equal(cp.skipMedia(entry),false);
  const evidence={ocrText:'current',ai:{isDeal:true},analyzedAt:now.toISOString()};
  assert.ok(cp.afterModel(entry,evidence));
  assert.equal(cp.archivedPost(entry),false);
  assert.equal(cp.skipMedia(entry),false);
  const observed=change(entry,{_mediaEvidence:evidence});
  cp.packet([observed]);
  const deal={id:'meta-ig-101',title:'Kaffeeaktion'};
  const stats=cp.resolve(emptyMedia,[{entry:observed,outcome:{deal}}],new Map([[deal.id,deal]]));
  assert.equal(stats.candidates,1);
  assert.equal(stats.receiptPending,0);
  assert.equal(stats.open,0);
  assert.deepEqual(f.state.outbox[0].deal,deal);
});

test('a Graph run reports old pending receipts separately from active media and the archive',async()=>{
  const entry=post(), closed=post('106'), f=fixture([entry,closed]);
  const {key,version}=f.state.queue[0];
  const token=discoveryReceiptKey(key,version);
  f.state.receiptPending=[token];
  f.state.queue[0].reason='model-receipt-pending';
  const rows=structuredClone(f.state.queue);
  const result=await runMetaInstagramCollector({now,write:false,config,env:{META_INSTAGRAM_DEFER_REVIEW:'1'},
    graphCheckpoint:f.start(),paths:{watchlistPath:offline+'/watch',registryPath:offline+'/registry',candidatePaths:[]},
    fetchImpl:async()=>Response.json({business_discovery:{username:account.username,media:{data:[entry.item,closed.item]}}}),
    mediaTools:{tesseract:true},mediaFetchImpl:assert.fail,analyzeMediaItem:assert.fail,openAiFetchImpl:assert.fail});
  const work=result.report.discoveryWork, media=result.report.sources.instagramGraph.mediaEvidence;
  assert.deepEqual([work.open,work.archived,work.receiptPending,work.receiptOnly],[2,1,1,1]);
  assert.deepEqual([media.unconfirmedRequests,media.backlogPending,media.localReview.screened,
    media.analyzed,media.totalModelCalls],[1,0,0,0,0]);
  assert.deepEqual(result.report.candidateAudit,[]);
  assert.deepEqual(f.state.queue,rows);
  assert.deepEqual(f.state.receiptPending,[token]);
});

test('the standalone media pass excludes archived public and private copies before text, OCR or AI',async()=>{
  const entry=post(), f=fixture();
  const result=await enrichInstagramGraphMedia([entry],config,now,{
    backlog:[entry],checkpoint:f.start(),prioritizeOffers:true,tools:{tesseract:true},
    evidenceReason:assert.fail,analyzeItem:assert.fail,openAiFetchImpl:assert.fail,mediaFetchImpl:assert.fail});
  assert.equal(result.report.localReview.screened,0);
  assert.equal(result.report.analyzed,0);
  assert.equal(result.report.totalModelCalls,0);
  assert.deepEqual(result.entries,[]);
  assert.deepEqual(result.backlog,[]);
});

test('a fresh Graph page counts all reads but only passes new revisions into the ordinary review path',async()=>{
  const archived=post(), fresh=post('102'), f=fixture();
  const observed=[], calls=[];
  const result=await runMetaInstagramCollector({now,write:false,config,env:{META_INSTAGRAM_DEFER_REVIEW:'1'},
    graphCheckpoint:f.start(),paths:{watchlistPath:offline+'/watch',registryPath:offline+'/registry',candidatePaths:[]},
    onGraphIntake:({entries})=>observed.push(...entries.map(e=>e.item.id)),
    fetchImpl:async url=>{
      calls.push(new URL(url).hostname);
      return Response.json({business_discovery:{username:account.username,media:{data:[archived.item,fresh.item]}}});
    },
    mediaTools:{tesseract:true},mediaFetchImpl:assert.fail,analyzeMediaItem:assert.fail,openAiFetchImpl:assert.fail});
  assert.deepEqual(calls,['graph.facebook.com']);
  assert.deepEqual(observed,[fresh.item.id]);
  assert.equal(result.report.sources.instagramGraph.fetched,2);
  assert.equal(result.report.sources.instagramGraph.mediaEvidence.localReview.screened,1);
  assert.equal(result.report.discoveryWork.archived,1);
  assert.deepEqual(f.start().resume().backlog.map(r=>r.item.id),[fresh.item.id]);
});

test('a later page can enrich a previously archived post without another request or lost provider hold',async()=>{
  const archived=post(), f=fixture();
  const fresh=change(archived,{caption:'Frischer Wiener Kaffee am Nachmittag'});
  const retry={attempts:2,until:at(2)};
  Object.assign(f.state.queue[0],{reason:'version-changed',mediaRetry:retry});
  const prior=structuredClone(f.state.queue[0]), seen=[];
  let calls=0;
  const result=await runMetaInstagramCollector({now,write:false,config,env:{META_INSTAGRAM_DEFER_REVIEW:'1'},
    graphCheckpoint:f.start(),paths:{watchlistPath:offline+'/watch',registryPath:offline+'/registry',candidatePaths:[]},
    onGraphIntake:({entries})=>seen.push(...entries.map(e=>e.item.caption)),
    fetchImpl:async()=>{
      const media=++calls===1?{data:[archived.item],paging:{next:'not-followed',cursors:{after:'cursor2'}}}
        :{data:[fresh.item]};
      return Response.json({business_discovery:{username:account.username,media}});
    },
    mediaTools:{tesseract:true},mediaFetchImpl:assert.fail,analyzeMediaItem:assert.fail,openAiFetchImpl:assert.fail});
  assert.equal(calls,2);
  assert.deepEqual(seen,[fresh.item.caption]);
  assert.equal(result.report.sources.instagramGraph.requestBudget.requests,calls);
  assert.equal(result.report.sources.instagramGraph.mediaEvidence.audit.retryDeferred,1);
  assert.deepEqual(result.state.intakePublicationSafety.retries[fresh.item.id],retry);
  assert.deepEqual(f.state.queue[0],prior);
  assert.deepEqual(f.start().resume().backlog.map(r=>r.item.caption),[fresh.item.caption]);
});

test('worker removes only archived compatibility entries and retains their provider pauses',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ig-archive-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const entry=post(), f=fixture();
  f.state.queue[0].mediaRetry={attempts:2,until:at(6)};
  const cfg={...config,instagramAccessToken:'',instagramUserId:'',openAiApiKey:'offline',
    statePath:join(dir,'state'),outputPath:join(dir,'pending'),graphEvidencePath:join(dir,'evidence')};
  const previous={version:4,mediaBacklog:[entry],updatedAt:at(-1)};
  writeFileSync(cfg.statePath,JSON.stringify(previous));
  writeFileSync(cfg.outputPath,JSON.stringify({source:'meta-instagram',lastUpdated:at(-1),totalDeals:0,deals:[]}));
  writeFileSync(cfg.graphEvidencePath,JSON.stringify({source:'meta-instagram-graph-evidence',
    generatedAt:at(-1),totalPosts:0,blockedPosts:0,posts:[]}));
  const result=await runMetaInstagramCollector({now,config:cfg,write:false,graphCheckpoint:f.start(),
    env:{INSTAGRAM_MEDIA_WORKER:'1',META_INSTAGRAM_REPLAY_STORED:'1'},mediaTools:{tesseract:true},
    fetchImpl:assert.fail,mediaFetchImpl:assert.fail,analyzeMediaItem:assert.fail,openAiFetchImpl:assert.fail});
  assert.deepEqual(result.state.mediaBacklog,[]);
  assert.equal(result.report.discoveryWork.archived,1);
  assert.deepEqual(result.state.intakePublicationSafety.retries[entry.item.id],{attempts:2,until:at(6)});
  assert.equal(result.report.sources.instagramGraph.mediaEvidence.dailyCoverage.unverifiedExits,1);
  assert.equal(result.report.sources.instagramGraph.mediaEvidence.dailyCoverage.freshDecisions,0);
});

test('a provider refresh pointing to an archived media path does not start a second read',async()=>{
  const archived=post(), f=fixture();
  const fresh=change(archived,{media_url:'https://scontent.cdninstagram.com/new.jpg'});
  const retry={...fresh,mediaRetry:{attempts:1,until:at(-0.2)}};
  const checkpoint=f.start(), reads=[];
  checkpoint.intake([retry]);
  const result=await enrichInstagramGraphMedia([],config,now,{
    backlog:[retry],checkpoint,prioritizeOffers:true,deferReview:true,tools:{tesseract:true},
    evidenceReason:()=> 'no-concrete-offer',refreshMediaItem:async()=>archived.item,
    analyzeItem:async item=>{reads.push(item.media_url);return {errors:['media HTTP 403']};},
    openAiFetchImpl:assert.fail,mediaFetchImpl:assert.fail});
  assert.deepEqual(reads,[fresh.item.media_url]);
  assert.equal(result.report.mediaRefreshAttempts,1);
  assert.equal(result.report.mediaRefreshRecovered,0);
  assert.equal(result.backlog[0].item.media_url,fresh.item.media_url);
  assert.ok(Date.parse(result.backlog[0].mediaRetry.until)>+now);
});

for (const coverage of [true,false]) test('archived ads do not hide a changed creative on the same page, coverage='+coverage,async()=>{
  const original={...ad,ad_creative_bodies:Array(8).fill('Unser Kaffee '.repeat(60))};
  const fresh={...ad,ad_creative_bodies:['Heute in Wien ein Bier gratis!']};
  const f=fixture([],[original]), checkpoint=f.start(), prior=structuredClone(f.state.queue[0]);
  assert.ok(prior.item.creativeArchive);
  assert.ok(checkpoint.archivedAd(original));
  assert.equal(checkpoint.archivedAd(fresh),false);
  const visits=[];
  const result=await runMetaInstagramCollector({now,write:false,env:{META_INSTAGRAM_DEFER_REVIEW:'1'},
    config:{...config,adCoverageMode:coverage,adLibraryToken:'offline',adLibraryFoodOnly:true,
      adSearchTerms:['Testcafe'],maxAdTermsPerRun:1,maxAdRequests:1,maxAdPagesPerTerm:1},
    graphCheckpoint:checkpoint,paths:{watchlistPath:offline+'/watch',registryPath:offline+'/registry',candidatePaths:[]},
    fetchImpl:async url=>{
      const ads=new URL(url).pathname.endsWith('/ads_archive');
      visits.push(ads?'ads':'graph');
      return Response.json(ads?{data:[original,original,fresh]}:{business_discovery:{username:account.username,media:{data:[]}}});
    },
    mediaTools:{tesseract:true},mediaFetchImpl:assert.fail,analyzeMediaItem:assert.fail,openAiFetchImpl:assert.fail});
  assert.deepEqual(visits,['graph','ads']);
  assert.equal(result.report.sources.adLibrary.fetched,1);
  assert.equal(result.report.discoveryWork.archived,1);
  assert.equal(result.report.discoveryWork.reconciliation.recheckedAds,0);
  assert.deepEqual(f.state.queue[0],prior);
  const recorded=[...f.state.queue,...Object.values(f.state.decisions),...f.state.outbox];
  assert.equal(recorded.length,2);
  assert.equal(recorded[1].version,checkpoint.adVersion(fresh));
  assert.notEqual(recorded[1].reason,'ad-received');
});
