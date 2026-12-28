import test from 'node:test';
import assert from 'node:assert/strict';
import {collectorState} from '../scraper/discovery-collector-state.js';
import {knownInstagramPosts,registerInstagramInputs,makeCandidate} from '../scraper/instagram-ai-agent.js';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {reconcileCopies} from './reconcile-instagram-repeats.mjs';

const now=new Date('2026-12-28T20:40:00Z');
const input=(d,live)=>makeCandidate({sourceDeal:d,url:d.url,title:d.title,snippet:d.description,source:live?'deals':'all'});
function setup(live=true,extra={},change={}) {
  const d={id:'fixture',title:'Gratis Kaffee',description:'In Wien',price:'0',address:'Wien',
    url:'https://www.instagram.com/p/MockCopy17/',slackTs:(+now/1000-2040)+'.123456',
    ...(live?{pipelineLifecycle:{manualDecision:'approved'}}:{}),...extra};
  const corpus=live?{live:[d],pending:[]}:{live:[],pending:[d]};
  const w=collectorState('instagram-ai',null,{now});
  registerInstagramInputs(w,[{...input(d,live),...change}],knownInstagramPosts(corpus,now));
  const [r]=w.pending();
  const state=w.store;
  return {state,now,frozen:structuredClone(state),current:structuredClone(corpus),intake:corpus,
    key:discoveryReceiptKey(r.key,r.version),d};
}
for(const live of [true,false])test('only merge exact internal copy, live='+live,()=>{
  const x=setup(live);
  const old=structuredClone(x.state);
  const {state,stats}=reconcileCopies(x);
  assert.equal(stats[live?'live':'pending'],1);
  assert.deepEqual(x.state,old);
  assert.deepEqual(state.outbox,[]);
  assert.deepEqual(state.receipts,{});
  assert.equal(state.decisions[x.key].status,'merged');
  assert.equal(state.updatedAt,old.updatedAt);
  assert.equal(state.queue.length,0);
  assert.deepEqual(reconcileCopies({...x,state}).state,state);
});
test('a later edit is not covered by the original decision',()=>{
  const x=setup();
  x.current.live[0].price='2';
  const w=collectorState('instagram-ai',reconcileCopies(x).state,{now});
  registerInstagramInputs(w,[input(x.current.live[0],true)],knownInstagramPosts(x.current,now));
  assert.equal(w.pending().length,1);
  assert.notEqual(w.pending()[0].version,x.state.queue[0].version);
});
for(const k of ['price','title','address','conditions','description','slackTs','url','id']){
  test('intake mismatch on '+k,()=>{
    const x=setup();x.intake.live[0][k]='changed';
    assert.deepEqual(reconcileCopies(x).state,x.state);
  });
}
test('hold on missing, ambiguous or different delivery, revision and historical state',()=>{
  for(const change of [x=>x.current.live.pop(),x=>x.intake.live.push(x.d),x=>x.current.live[0].slackTs='1798000000.123456',
    x=>x.current.live[0].pipelineLifecycle.manualDecision='removed',x=>x.frozen.queue=[],
    x=>x.state.queue[0].version='b'.repeat(64),x=>x.state.queue[0].item.snippet='new',
    x=>x.state.queue[0].model={status:'uncertain'},x=>x.state.receiptPending=[x.key],
    x=>x.state.inFlight={key:x.state.queue[0].key},x=>x.state.queue[0].parked=true]){
    const x=setup();change(x);assert.deepEqual(reconcileCopies(x).state,x.state);
  }
});
test('no manual submissions, changed approvals, mixed sources, previews or unverifiable delivery',()=>{
  for(const [extra,change] of [[{id:'community-fixture'}],[{originSource:'business-submission'}],[{originSource:'community-submission'}],[{originSource:'Meta Instagram Business Discovery',businessSubmissionId:'x'}],[{businessSubmissionId:'b'}],[{submissionId:'c'}],
    [{slackTs:'invalid'}],[{slackTs:(+now/1000+300)+'.123456'}],[{pipelineLifecycle:{manualDecision:'rejected'}}],
    [{},{source:'deals, all'}],[{},{preview:{title:'new'}}],[{},{query:'more'}]]) {
    const x=setup(true,extra,change);
    assert.deepEqual(reconcileCopies(x).state,x.state);
  }
});

test('official Meta profile discovery is a scraper, not a submission',()=>{
  for(const live of [true,false]){
    const x=setup(live,{originSource:'Meta Instagram Business Discovery'});
    assert.equal(reconcileCopies(x).state.queue.length,0);
  }
});
