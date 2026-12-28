import test from 'node:test';
import assert from 'node:assert/strict';
import {createGraphCheckpoint} from '../scraper/instagram-media-checkpoint.js';
import {discoveryProcessingSummary} from './discovery-work.mjs';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {discoveryCandidateHash} from '../scraper/discovery-work-handoff.js';
import {prioritySources,prioritizePlanned} from '../scraper/instagram-work-routing.js';

const now=new Date('2026-12-28T21:40:00Z');
const at=h=>new Date(+now+h*3600000).toISOString();
const media={backlog:[],cache:{},report:{audit:{}}};
const review={post:()=>null};
const post=id=>({item:{id:String(id),media_type:'VIDEO',timestamp:at(-1),
  caption:'Heute 1+1 gratis Kaffee in Wien',permalink:'https://www.instagram.com/reel/abc'+id+'/'},
  context:{sourceType:'hashtag',sourceName:'#wien'}});
const ad=id=>({id:String(id),publisher_platforms:['instagram'],ad_creative_bodies:['Heute gratis Kaffee!'],
  ad_delivery_start_time:at(-1),ad_snapshot_url:'https://example.net/?access_token=secret-key'});
function fixture(){
  let saved=null;
  return {start:(current=now)=>createGraphCheckpoint({owner:'me',now:current,previous:structuredClone(saved),
      config:{maxOrganicAgeWithExpiryDays:7},save:data=>{saved=structuredClone(data);}}),
    get state(){return saved;}};
}
test('104 open revisions stay counted with separate holds and no duplicate model request',()=>{
  const f=fixture(),cp=f.start(),posts=Array.from({length:38},(_,i)=>post(i+1));
  const ads=Array.from({length:66},(_,i)=>ad(i+100));
  cp.ads(ads);
  cp.intake(posts);
  for(const entry of posts.slice(0,6)){
    assert.equal(cp.beforeModel(entry,{}),true);
    assert.equal(cp.afterModel(entry,{aiFailure:{needsReceipt:true}}),true);
  }
  cp.resolve(media,posts.map((entry,i)=>({entry,outcome:{rejection:i===37?'weak-food-offer':'no-concrete-offer'}})),
    new Map(),new Map(ads.map((a,i)=>[cp.adVersion(a),{rejection:i<59?'missing-vienna-evidence':'missing-vienna-redemption-evidence'}])),review);
  const resumed=f.start();
  for(const entry of posts.slice(0,6)) assert.equal(resumed.beforeModel(entry,{}),false);
  const summary=discoveryProcessingSummary('meta-instagram',f.state,now);
  assert.equal(summary.counts.openOperational,104);
  assert.equal(summary.counts.over24HoursOperational,0);
  assert.equal(summary.counts.pendingModelReceipts,6);
  assert.equal(summary.metaWork.total,104);
  assert.deepEqual(summary.metaWork.groups,{awaitingVienna:66,awaitingAdCreative:0,awaitingMedia:31,awaitingOriginal:0,
    awaitingModelResponse:6,retryLater:0,candidateFollowUp:0,review:1});
  assert.equal(summary.metaWork.withOfferSignal.awaitingModelResponse,6);
  assert.equal(summary.allCollectedResultsEvaluated,false);
  assert.equal(summary.balanceStatus,'balanced');
  assert.equal(summary.complete,false);
  assert.deepEqual(f.state.outbox,[]);
  assert.doesNotMatch(JSON.stringify(summary),/Kaffee|instagram\.com|secret-key|#wien/);
});

test('a missing ad creative stays open until a fresh poll, not excluded or listed for OCR',()=>{
  const f=fixture(),cp=f.start(),blank=ad(321);
  delete blank.ad_creative_bodies;
  cp.ads([blank]);
  cp.resolve(media,[],new Map(),new Map([[cp.adVersion(blank),{rejection:'non-food-ad'}]]),review);
  const summary=discoveryProcessingSummary('meta-instagram',f.state,now);
  assert.equal(summary.metaWork.groups.awaitingAdCreative,1);
  assert.equal(summary.metaWork.groups.review,0);
  assert.equal(summary.counts.openOperational,1);
  assert.deepEqual(f.state.decisions,{});
});

test('same saved ad waits without repeated normalization, new evidence re-enters normal handoff',()=>{
  const f=fixture(),cp=f.start(),original=ad(11);
  cp.ads([original]);
  let attempts=0;
  const policy={...review,ad:()=>{attempts++;return {rejection:'missing-vienna-redemption-evidence'};}};
  cp.resolve(media,[],new Map(),new Map(),policy);
  assert.equal(f.state.queue[0].reason,'missing-vienna-redemption-evidence');
  const before=structuredClone(f.state.queue);
  f.start().resolve(media,[],new Map(),new Map(),policy);
  assert.equal(attempts,1);
  assert.deepEqual(f.state.queue,before);
  assert.deepEqual(f.state.decisions,{});
  const next=f.start(),newAd={...original,ad_creative_bodies:['Heute gratis Kaffee in 1220 Wien!']};
  const deal={id:'meta-ad-11',price:0,brand:'Fixture'};
  next.ads([newAd]);
  next.resolve(media,[],new Map([[deal.id,deal]]),new Map([[next.adVersion(newAd),{deal}]]),policy);
  assert.equal(f.state.queue[0].reason,'version-changed');
  assert.equal(f.state.outbox.length,1);
  assert.equal(f.state.outbox[0].version,next.adVersion(newAd));
  assert.deepEqual(f.state.receipts,{});
  assert.doesNotMatch(JSON.stringify(f.state),/secret-key/);
});

test('only an exact stored assetless version may wait, never fresh proof, a paid hold or a candidate',()=>{
  const f=fixture(),cp=f.start(),entry=post(17);
  cp.intake([entry]);
  cp.resolve(media,[{entry,outcome:{rejection:'no-concrete-offer'}}],new Map(),new Map(),review);
  assert.equal(f.start().waitingForSource(entry),true);
  assert.equal(f.start(new Date(at(169))).waitingForSource(entry),false);
  const incoming=structuredClone(entry);
  incoming.item.media_url='https://cdninstagram.com/media/original.mp4';
  assert.equal(f.start().waitingForSource(incoming),false);
  const changed=structuredClone(entry);
  changed.item.caption+=' Nur heute';
  assert.equal(f.start().waitingForSource(changed),false);
  const row=f.state.queue[0];
  const deal={id:'draft'};
  row.retainedCandidate={key:row.key,version:row.version,deal,candidateHash:discoveryCandidateHash(deal)};
  assert.equal(f.start().waitingForSource(entry),false);
  delete row.retainedCandidate;
  f.state.receiptPending=[discoveryReceiptKey(row.key,row.version)];
  assert.equal(f.start().waitingForSource(entry),false);
  assert.equal(f.start().beforeModel(entry,{}),false);
});

test('priority reorders only admitted source slots and preserves retries, age and exact model waits',()=>{
  const eligible=post(1),older=post(2),blocked=post(3);
  older.item.timestamp=at(-80);older.context.sourceName='#old';
  blocked.context.sourceName='#hold';
  const p=prioritySources([eligible,older,blocked],{},now,{unconfirmed:r=>r===blocked});
  assert.deepEqual([...p.tags],['wien']);
  const due=['a','retry','b','wien'];
  assert.deepEqual(prioritizePlanned(due,p.tags,x=>x,new Set(['retry'])),['wien','retry','a','b']);
  assert.deepEqual(prioritizePlanned(['a','b'],p.tags,x=>x),['a','b']);
  assert.deepEqual(due,['a','retry','b','wien']);
});

test('historical, blocked, unresolved responses and missing originals are disjoint, open and traceable',()=>{
  const f=fixture(),cp=f.start();
  cp.intake(Array.from({length:7},(_,i)=>post(20+i)));
  const rows=f.state.queue;
  rows[0].reason='version-changed';
  rows[1].reason='metadata-missing';
  rows[2].reason='missing-original';
  rows[3].mediaRetry={attempts:1,until:at(2)};
  rows[4].reason='candidate-handoff-pending';
  rows[5].model={status:'uncertain'};
  f.state.inFlight={key:rows[6].key,version:rows[6].version,at:at(0)};
  const summary=discoveryProcessingSummary('meta-instagram',f.state,now);
  assert.equal(summary.counts.open,7);
  assert.equal(summary.counts.openOperational,5);
  assert.deepEqual(summary.metaWork.groups,{awaitingVienna:0,awaitingAdCreative:0,awaitingMedia:0,awaitingOriginal:1,
    awaitingModelResponse:2,retryLater:1,candidateFollowUp:1,review:0});
  assert.equal(discoveryProcessingSummary('meta-instagram',f.state,new Date(at(3))).metaWork.groups.review,1);
});
