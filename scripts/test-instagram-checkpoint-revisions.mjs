import test from 'node:test';
import assert from 'node:assert/strict';
import {createGraphCheckpoint, graphDiscoveryRecords} from '../scraper/instagram-media-checkpoint.js';
import {buildConfig, normalizeGraphMediaItem} from '../scraper/meta-instagram-deals.js';
import {discoveryCandidateHash} from '../scraper/discovery-work-handoff.js';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {mergeDiscoveryPublication} from './discovery-work-publish.mjs';
import {discoveryProcessingSummary} from './discovery-work.mjs';

const first=new Date('2026-12-20T17:41:13Z'), later=new Date('2026-12-21T04:21:50Z');
const post={
  item:{id:'7812843364',timestamp:'2026-12-20T10:21:00Z',permalink:'https://www.instagram.com/p/SyntheticOffer/',
    caption:'Von Montag bis Freitag servieren wir Ihnen im Restaurant ROTH unseren abwechslungsreichen Mittagsteller für nur €10,80 – frisch und köstlich. Täglich von 11:30 bis 15:00 Uhr. Restaurant ROTH 📍Währinger Straße 1, 1090 Wien. #RestaurantROTH #ViennaEats #FoodMoments'},
  context:{sourceType:'hashtag',sourceName:'#viennaeats'},
};
const normalized=now=>normalizeGraphMediaItem(post.item,post.context,buildConfig({},now),now).deal;
const media={report:{audit:{}},cache:{},backlog:[]};
function graph(previous, entries, now=later) {
  let state;
  const cp=createGraphCheckpoint({owner:'synthetic-run',now,previous,save:s=>state=structuredClone(s)});
  cp.intake(entries.map(([entry])=>entry));
  cp.resolve(media,entries.map(([entry,deal])=>({entry,outcome:{deal}})),new Map(entries.map(([,deal])=>[deal.id,deal])));
  return state;
}
function delivered(state, stage='slack-delivered') {
  const [{key,version,firstSeenAt,deal}]=state.outbox;
  const token=discoveryReceiptKey(key,version);
  const receipt={key,version,firstSeenAt,stage,at:first.toISOString(),slackTs:'1797793100.123456',
    candidateHash:discoveryCandidateHash(deal)};
  return {...state,outbox:[],receipts:{[token]:receipt}};
}
const original=normalized(first);
const previous=delivered(graph(null,[[post,original]],first));

test('a later extraction of an unchanged recurring post cannot block the next delivery',()=>{
  const revision=normalized(later);
  assert.equal(original.expirySource,'recurring-schedule');
  assert.notEqual(discoveryCandidateHash(original),discoveryCandidateHash(revision));
  assert.equal(discoveryCandidateHash(original),discoveryCandidateHash({...revision,
    pipelineLifecycle:{...revision.pipelineLifecycle,extractedAt:original.pipelineLifecycle.extractedAt}}));
  const other={...post,item:{...post.item,id:'7812843365',permalink:'https://www.instagram.com/p/OtherOffer/'}};
  const fresh={...revision,id:'meta-ig-'+other.item.id,url:other.item.permalink};
  const next=graph(previous,[[post,revision],[other,fresh]]);
  const merged=mergeDiscoveryPublication(previous,previous,next);
  assert.deepEqual(merged.receipts,previous.receipts);
  assert.deepEqual(merged.outbox.map(r=>r.deal.id),[fresh.id]);
  assert.equal(merged.queue.length,1);
  const [row]=merged.queue;
  assert.equal(row.reason,'candidate-handoff-pending');
  assert.equal(row.status,'open');
  assert.equal(row.deal,undefined);
  assert.deepEqual(row.revisedCandidate.deal,revision);
  assert.equal(row.revisedCandidate.candidateHash,discoveryCandidateHash(revision));
  const summary=discoveryProcessingSummary('meta-instagram',merged,later);
  assert.equal(summary.counts.invalidRecords,0);
  assert.equal(summary.balanceStatus,'balanced');
  assert.equal(summary.openReasons['candidate-handoff-pending'],1);
  assert.deepEqual(graphDiscoveryRecords(merged).map(r=>r.status).sort(),['candidate','open']);
  assert.ok(!JSON.stringify(summary).includes(post.item.caption));
});

test('a different price or branch stays open through replay and a later source version',()=>{
  const revised={...original,price:8,branch:'1020 Wien'};
  const next=graph(previous,[[post,revised]]);
  const replay=mergeDiscoveryPublication(next,next,graph(next,[[post,revised]]));
  assert.deepEqual(replay.receipts,previous.receipts);
  assert.equal(replay.queue.length,1);
  assert.equal(replay.outbox.length,0);
  const changed={...post,item:{...post.item,caption:post.item.caption+' Neue Filiale.'}};
  const merged=mergeDiscoveryPublication(replay,replay,graph(replay,[[changed,revised]]));
  assert.deepEqual(merged.receipts,previous.receipts);
  assert.equal(merged.queue[0].reason,'version-changed');
  assert.deepEqual(merged.queue[0].revisedCandidate.deal,revised);
  assert.notEqual(merged.queue[0].version,merged.outbox[0].version);
  assert.equal(merged.outbox[0].deal.price,8);
});

test('only an exact candidate reuses a terminal receipt and invalid receipts still fail closed',()=>{
  const exact=mergeDiscoveryPublication(previous,previous,graph(previous,[[post,original]]));
  assert.deepEqual(exact.receipts,previous.receipts);
  assert.deepEqual(graphDiscoveryRecords(exact).map(r=>r.status),['handed-off']);
  assert.deepEqual(exact.outbox,[]);
  assert.deepEqual(exact.queue,[]);
  const invalid=structuredClone(previous);
  Object.values(invalid.receipts)[0].slackTs=null;
  const next=graph(invalid,[[post,{...original,price:8}]]);
  assert.throws(()=>mergeDiscoveryPublication(invalid,invalid,next),/invalid-discovery-delivery-receipt/);
  const conflict=graph(null,[[post,{...original,price:8}]]);
  assert.throws(()=>mergeDiscoveryPublication(previous,previous,conflict),/conflicting-discovery-candidate/);
});

test('a revised ad with a review receipt stays open without duplicating an outbox entry',()=>{
  function run(previous,price,now) {
    let state;
    const cp=createGraphCheckpoint({owner:'fixture',now,previous,save:s=>state=structuredClone(s)});
    const ad={id:'4488',ad_creative_bodies:['Kaffee-Aktion in Wien']};
    const deal={id:'meta-ad-4488',price};
    cp.ads([ad]);
    cp.resolve(media,[],new Map([[deal.id,deal]]),new Map([[cp.adVersion(ad),{deal}]]));
    return state;
  }
  const base=delivered(run(null,5,first),'review-delivered');
  const merged=mergeDiscoveryPublication(base,base,run(base,3,later));
  assert.deepEqual(merged.receipts,base.receipts);
  assert.equal(merged.queue[0].kind,'ad');
  assert.equal(merged.queue[0].revisedCandidate.deal.price,3);
  assert.equal(merged.outbox.length,0);
});

test('only an exact earlier unedited draft and matching receipt can bind a repeated extraction',()=>{
  const cp=createGraphCheckpoint({owner:'synthetic-run',now:later,previous,save:()=>{}});
  const fresh=normalized(later);
  const bound=cp.bindDeliveredDraft(post,fresh,original);
  assert.deepEqual(bound,original);
  assert.notEqual(fresh.pipelineLifecycle.extractedAt,original.pipelineLifecycle.extractedAt);
  const changed=graph(previous,[[post,bound]]);
  assert.equal(changed.queue.length,0);
  assert.equal(changed.outbox.length,0);
  assert.deepEqual(changed.receipts,previous.receipts);
  for(const delta of [{price:2},{branch:'1040 Wien'},{terms:'mit Gutschein'},{validUntil:'2026-12-25'},
      {title:'anderes Produkt'},{evidence:{...fresh.evidence,activeAdCheckedAt:later.toISOString()}}]) {
    const next={...fresh,...delta};
    assert.equal(cp.bindDeliveredDraft(post,next,original),next);
  }
  assert.equal(cp.bindDeliveredDraft(post,fresh,{...original,title:'other draft'}),fresh);
  assert.equal(cp.bindDeliveredDraft({...post,item:{...post.item,caption:post.item.caption+'!'}},fresh,original),fresh);
  assert.equal(cp.bindDeliveredDraft(post,fresh),fresh);
  const future=structuredClone(previous);
  Object.values(future.receipts)[0].at=new Date(+later+1000).toISOString();
  const waiting=createGraphCheckpoint({owner:'fixture',now:later,previous:future,save:()=>{}});
  assert.equal(waiting.bindDeliveredDraft(post,fresh,original),fresh);
});

test('a concurrent exact delivery predating the media run closes exactly one outbox entry in either order',()=>{
  const base=graph(null,[[post,original]],first);
  const central=delivered(base);
  const worker=graph(base,[],later);
  assert.equal(worker.outbox.length,1);
  for(const [remote,local] of [[central,worker],[worker,central]]){
    const saved=mergeDiscoveryPublication(base,remote,local);
    assert.deepEqual(saved.receipts,central.receipts);
    assert.equal(saved.counts.closed,worker.counts.closed+1);
    assert.equal(saved.counts.awaitingDelivery,0);
    assert.deepEqual(saved.outbox,[]);
    assert.deepEqual(saved.queue,worker.queue);
    const summary=discoveryProcessingSummary('meta-instagram',saved,later);
    assert.equal(summary.counts.invalidRecords,0);
    assert.equal(summary.balanceStatus,'balanced');
    assert.deepEqual(mergeDiscoveryPublication(saved,saved,saved),saved);
  }
  const broken=structuredClone(worker);
  broken.counts.awaitingDelivery++;
  const invalid=mergeDiscoveryPublication(base,central,broken);
  assert.deepEqual(invalid.counts,broken.counts);
  assert.equal(discoveryProcessingSummary('meta-instagram',invalid,later).status,'inconsistent');
  const wrong=structuredClone(central);
  Object.values(wrong.receipts)[0].candidateHash='a'.repeat(64);
  assert.throws(()=>mergeDiscoveryPublication(base,wrong,worker),/conflicting-discovery-candidate/);
  const duplicate=structuredClone(worker);
  duplicate.outbox.push(structuredClone(worker.outbox[0]));
  duplicate.counts.opening++;
  duplicate.counts.awaitingDelivery++;
  assert.throws(()=>mergeDiscoveryPublication(base,central,duplicate),/conflicting-discovery-candidate/);
});

test('only an exact replay of the balanced receipt may be rebased over new media work',()=>{
  const start=graph(null,[[post,original]],first);
  const worker=graph(start,[],later);
  const staged=mergeDiscoveryPublication(start,worker,delivered(start));
  const newer={...worker,owner:'next-run',mediaCache:{newer:true}};
  const result=mergeDiscoveryPublication(worker,newer,staged);
  assert.deepEqual(result,{...staged,owner:newer.owner,mediaCache:newer.mediaCache});
  assert.deepEqual(mergeDiscoveryPublication(worker,staged,newer),result);
  for(const delta of [{counts:{...staged.counts,closed:staged.counts.closed+1}},
    {owner:'other'}, {receipts:{}}, {mediaCache:{unrelated:true}}, {queue:[{key:'competing-item'}]}]) {
    assert.throws(()=>mergeDiscoveryPublication(worker,newer,{...staged,...delta}),/concurrent-discovery-producer-change/);
  }
});

test('a late exact delivery can survive a second push after the worker parked the draft',()=>{
  const start=graph(null,[[post,original]],first);
  const worker=graph(start,[],later);
  const {deal,...record}=worker.outbox.pop();
  worker.queue.push({...record,parked:true,reason:'version-changed',parkedCandidateHash:discoveryCandidateHash(deal)});
  worker.counts.pending++;
  worker.counts.awaitingDelivery--;
  const staged=mergeDiscoveryPublication(start,worker,delivered(start));
  assert.equal(staged.queue.length,0);
  assert.equal(staged.counts.closed,worker.counts.closed+1);
  const next={...worker,owner:'next-run'};
  assert.deepEqual(mergeDiscoveryPublication(worker,next,staged),{...staged,owner:next.owner});
  const unbound=structuredClone(worker);
  delete unbound.queue[0].parkedCandidateHash;
  assert.throws(()=>mergeDiscoveryPublication(unbound,{...unbound,owner:next.owner},staged),/concurrent-discovery-producer-change/);
});

test('Central may finish the preceding draft while the collector is already preparing its replacement',()=>{
  const base=graph(null,[[post,original]],first);
  const remote=delivered(base);
  const update={...original,price:7,terms:'coupon'};
  const local=graph(base,[[post,update]]);
  const next=mergeDiscoveryPublication(base,remote,local);
  assert.deepEqual(next.receipts,remote.receipts);
  assert.equal(next.outbox.length,0);
  assert.equal(next.queue.length,1);
  assert.equal(next.queue[0].reason,'candidate-handoff-pending');
  assert.equal(next.queue[0].item.id,post.item.id);
  assert.equal(next.queue[0].deal,undefined);
  assert.deepEqual(next.queue[0].revisedCandidate.deal,update);
  assert.equal(next.counts.awaitingDelivery,0);
  assert.equal(next.counts.pending,1);
  assert.equal(next.counts.closed,local.counts.closed);
  assert.equal(discoveryProcessingSummary('meta-instagram',next,later).balanceStatus,'balanced');
  const stale=structuredClone(local);
  stale.outbox[0].previousHash='e'.repeat(64);
  assert.throws(()=>mergeDiscoveryPublication(base,remote,stale),/conflicting-discovery-candidate/);
  const different={...local,source:'unrelated'};
  assert.throws(()=>mergeDiscoveryPublication(base,remote,different),/conflicting-discovery-candidate/);
});

test('capturing a stored outbox draft cannot put the same version in both queue and outbox',()=>{
  const base=graph(null,[[post,original]],first);
  let state;
  const cp=createGraphCheckpoint({owner:'synthetic-run',now:later,previous:base,save:p=>state=structuredClone(p)});
  cp.packet([{...post,item:{...post.item,_mediaEvidence:{aiPending:true}}}]);
  assert.equal(state.queue.length,1);
  assert.equal(state.outbox.length,0);
  assert.deepEqual(state.queue[0].retainedCandidate.deal,original);
  assert.equal(state.queue[0].retainedCandidate.candidateHash,discoveryCandidateHash(original));
  assert.equal(discoveryProcessingSummary('meta-instagram',state,later).counts.duplicateOpen,0);
  const reopened=createGraphCheckpoint({owner:'restart',now:later,previous:state,save:()=>{}});
  assert.equal(reopened.resume().backlog.length,1);
});

function overlapping(base) {
  const prior=base.outbox[0];
  return {...base,queue:[{
    key:prior.key,version:prior.version,firstSeenAt:later.toISOString(),lastSeenAt:later.toISOString(),
    status:'open',reason:'pending',item:post.item,context:post.context,evidence:{aiPending:true},
  }]};
}

test('repair the durable overlap before more work, preserve the original draft and reconcile a concurrent exact receipt',()=>{
  const base=graph(null,[[post,original]],first);
  const broken=overlapping(base);
  assert.equal(discoveryProcessingSummary('meta-instagram',broken,later).counts.duplicateOpen,1);
  let repaired, saves=0;
  const cp=createGraphCheckpoint({owner:'synthetic-run',now:later,previous:broken,
    save:p=>{repaired=structuredClone(p);saves++;}});
  assert.equal(saves,1);
  assert.equal(cp.publicationFailed,false);
  assert.equal(repaired.queue.length,1);
  assert.deepEqual(repaired.outbox,[]);
  assert.equal(repaired.queue[0].firstSeenAt,base.outbox[0].firstSeenAt);
  assert.deepEqual(repaired.queue[0].evidence,broken.queue[0].evidence);
  assert.deepEqual(repaired.queue[0].retainedCandidate.deal,original);
  assert.equal(repaired.queue[0].retainedCandidate.candidateHash,discoveryCandidateHash(original));
  assert.equal(discoveryProcessingSummary('meta-instagram',repaired,later).balanceStatus,'balanced');
  const remote={...broken,outbox:[],receipts:delivered(base).receipts};
  const merged=mergeDiscoveryPublication(broken,remote,repaired);
  assert.deepEqual(merged.receipts,remote.receipts);
  assert.equal(merged.queue.length,1);
  assert.deepEqual(merged.outbox,[]);
  const exact=graph(merged,[[post,original]]);
  assert.deepEqual(exact.receipts,remote.receipts);
  assert.deepEqual(exact.outbox,[]);
  assert.deepEqual(exact.queue,[]);
  assert.deepEqual(graphDiscoveryRecords(exact).map(r=>r.status),['handed-off']);
  const revised={...original,price:8,branch:'1020 Wien'};
  const changed=graph(merged,[[post,revised]]);
  assert.equal(changed.queue.length,1);
  assert.deepEqual(changed.queue[0].revisedCandidate.deal,revised);
  assert.deepEqual(changed.outbox,[]);
  // Re-evaluate the repaired checkpoint in a new runner before Central's
  // acknowledgment arrives. The earlier exact draft hash survives restart.
  const local=graph(repaired,[[post,revised]]);
  assert.equal(local.outbox[0].previousHash,discoveryCandidateHash(original));
  const settled=mergeDiscoveryPublication(broken,remote,local);
  assert.deepEqual(settled.receipts,remote.receipts);
  assert.deepEqual(settled.outbox,[]);
  assert.equal(settled.queue.length,1);
  assert.deepEqual(settled.queue[0].revisedCandidate.deal,revised);
});

test('overlap repair must not drop an interrupted model reservation or reopen an already delivered draft',()=>{
  const base=graph(null,[[post,original]],first);
  const broken=overlapping(base);
  const {key,version}=broken.queue[0];
  const token=discoveryReceiptKey(key,version);
  broken.inFlight={key,version,owner:'terminated',at:first.toISOString()};
  let saved;
  const cp=createGraphCheckpoint({owner:'recovery',now:later,previous:broken,save:p=>saved=structuredClone(p)});
  assert.equal(cp.unconfirmed(post),true);
  assert.equal(saved.inFlight,null);
  assert.deepEqual(saved.receiptPending,[token]);
  assert.deepEqual(saved.outbox,[]);
  assert.equal(saved.queue.length,1);
  cp.resolve(media,[{entry:post,outcome:{deal:original}}],new Map([[original.id,original]]));
  assert.deepEqual(saved.outbox,[]);
  assert.equal(saved.queue.length,1);
  assert.equal(saved.queue[0].reason,'model-receipt-pending');
  assert.equal(discoveryProcessingSummary('meta-instagram',saved,later).counts.orphanModelReceipts,0);
  assert.throws(()=>createGraphCheckpoint({owner:'recovery',now:later,
    previous:{...base,inFlight:broken.inFlight},save:assert.fail}),/Inconsistent Instagram checkpoint/);
  const wrong=overlapping(base);
  wrong.queue[0].deal={...original,price:2};
  assert.throws(()=>createGraphCheckpoint({owner:'recovery',now:later,previous:wrong,save:assert.fail}),/Inconsistent Instagram checkpoint/);
});

test('a later non-selected context cannot reopen the exact selected draft of the same post version',()=>{
  let state;
  const cp=createGraphCheckpoint({owner:'synthetic-run',now:later,save:p=>state=structuredClone(p)});
  const otherContext={...post,context:{sourceType:'account',sourceName:'@other'}};
  const competing={...original,price:8,branch:'1020 Wien'};
  cp.intake([post,otherContext]);
  cp.resolve(media,[{entry:post,outcome:{deal:original}},{entry:otherContext,outcome:{deal:competing}}],
    new Map([[original.id,original]]));
  assert.deepEqual(state.queue,[]);
  assert.equal(state.outbox.length,1);
  assert.deepEqual(state.outbox[0].deal,original);
  assert.equal(discoveryProcessingSummary('meta-instagram',state,later).counts.duplicateOpen,0);
});

const pastWindow=new Date(Date.parse(post.item.timestamp)+7*86400000+1);
const aged=() => {
  let state;
  const cp=createGraphCheckpoint({owner:'initial',now:first,save:s=>state=structuredClone(s)});
  cp.intake([post]);
  state.queue[0].reason='age-window-unreviewed';
  return state;
};
function rescan({state=aged(),entry=post,now=pastWindow,rejection='weak-food-offer',deal=null,
  work=media,published=new Map(),privateHistory=false,duplicate=false}={}) {
  let saved;
  const config={maxOrganicAgeWithExpiryDays:7};
  const cp=createGraphCheckpoint({owner:'rescan',config,now,previous:state,save:s=>saved=structuredClone(s)});
  const observations=[{entry,outcome:{deal,rejection},privateHistory}];
  if(duplicate) observations.push(structuredClone(observations[0]));
  cp.intake(observations.map(x=>x.entry));
  const result=cp.resolve(work,observations,published,new Map(),{post:()=>({deal,rejection})});
  const resumed=createGraphCheckpoint({owner:'next',config,now,previous:saved,save:()=>{}}).resume();
  return {saved,result,resumed};
}
test('out-of-window replays preserve history without an exclusion, media request or handoff',()=>{
  for(const rejection of ['no-concrete-offer','weak-food-offer','conditional-game-prize','offer-expired']) {
    for(const graphRotationReplacement of [true,false]){
      const entry={...post,context:{...post.context,account:{graphRotationReplacement}}};
      const {saved,result,resumed}=rescan({entry,rejection});
      assert.equal(saved.queue[0].status,'open');
      assert.equal(saved.queue[0].reason,'age-window-unreviewed');
      assert.equal(result.reconciliation.outsideMediaWindow,1);
      assert.equal(result.reconciliation.captionExclusions,0);
      assert.deepEqual(resumed.backlog,[]);
      assert.deepEqual(saved.receipts,{});
      assert.deepEqual(saved.decisions,{});
      assert.deepEqual(saved.outbox,[]);
      const report=discoveryProcessingSummary('meta-instagram',saved,pastWindow);
      assert.equal(report.counts.openHistorical,1);
      assert.equal(report.counts.openOperational,0);
      assert.equal(report.balanceStatus,'balanced');
      assert.equal(rescan({state:saved,entry,rejection}).saved.queue[0].reason,'age-window-unreviewed');
    }
  }
});
test('replay guard never hides a fresh revision or an eligible offer on a historical post',()=>{
  const changed={...post,item:{...post.item,caption:post.item.caption+' Neue Aktion.'}};
  const revision=rescan({entry:changed}).saved;
  assert.equal(revision.queue.length,2);
  assert.equal(revision.queue[0].reason,'version-changed');
  assert.equal(revision.queue[1].reason,'weak-food-offer');
  assert.notEqual(revision.queue[0].version,revision.queue[1].version);
  const {saved}=rescan({deal:original,rejection:'',published:new Map([[original.id,original]])});
  assert.equal(saved.queue.length,0);
  assert.deepEqual(saved.outbox.map(r=>r.deal),[original]);
  assert.equal(rescan({deal:original,rejection:''}).saved.queue[0].reason,'candidate-handoff-pending');
  assert.equal(rescan({state:null}).saved.queue[0].reason,'weak-food-offer');
});
test('historical replay honors the exact media boundary, obligations, ambiguity and pending work',()=>{
  for(const options of [
    {now:new Date(+pastWindow-1)}, {now:later}, {duplicate:true}, {privateHistory:true}, {rejection:'other'},
    {entry:{...post,mediaRetry:{attempts:1,until:new Date(+pastWindow+3600000).toISOString()}}},
    {work:{...media,cache:{[post.item.id]:{ai:{isDeal:true}}}}},
    {work:{...media,backlog:[post]}}, {published:new Map([[original.id,original]])},
    ...[{historicalMedia:true},{evidence:{reviewGap:'pending'}},{parked:true},{model:{status:'uncertain'}},
      {revisedCandidate:{deal:original,candidateHash:discoveryCandidateHash(original)}}].map(fields=>{
      const state=aged();Object.assign(state.queue[0],fields);return {state};
    }),
  ]){
    const {saved,result}=rescan(options);
    assert.equal(result.reconciliation.outsideMediaWindow,0);
    assert.notEqual(saved.queue[0].reason,'age-window-unreviewed');
    assert.deepEqual(saved.decisions,{});
  }
  const state=aged(),[{key,version}]=state.queue;
  state.receiptPending=[discoveryReceiptKey(key,version)];
  const {saved}=rescan({state});
  assert.equal(saved.queue[0].reason,'model-receipt-pending');
  assert.deepEqual(saved.receiptPending,state.receiptPending);
});
