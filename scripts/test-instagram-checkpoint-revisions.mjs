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
  assert.equal(discoveryProcessingSummary('meta-instagram',next,later).balanceStatus,'balanced');
  const stale=structuredClone(local);
  stale.outbox[0].previousHash='e'.repeat(64);
  assert.throws(()=>mergeDiscoveryPublication(base,remote,stale),/conflicting-discovery-candidate/);
  const different={...local,source:'unrelated'};
  assert.throws(()=>mergeDiscoveryPublication(base,remote,different),/conflicting-discovery-candidate/);
});
