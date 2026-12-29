import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openFirecrawlWork} from '../scraper/firecrawl-work.js';
import {recoverFirecrawlEvidence} from '../scraper/firecrawl-evidence-recovery.js';
import {verifyFirecrawlDeals} from '../scraper/firecrawl-post-verifier.js';
import {loadDiscoveryState,saveDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {canonicalInstagramPostKey} from '../scraper/deal-evidence-utils.js';
import {stageDiscoveryOutboxes} from '../scraper/discovery-work-handoff.js';

process.env.DISCOVERY_STATE_DURABLE='0';
const when=new Date('2026-12-29T01:00:00Z');
const verifiedAt=new Date(+when-60000).toISOString();
const published=new Date(+when-86400000);
function shortcode(at) {
  let n=(BigInt(+at)-1314220021300n)<<23n,out='';
  for(;n>0;n>>=6n)out='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[Number(n%64n)]+out;
  return out;
}
const target='https://www.instagram.com/wiencafe/';
const url='https://www.instagram.com/p/'+shortcode(published)+'/';
const caption='Gratis Espresso für alle Gäste in Wien bis 31.12.2026';
const postKey=canonicalInstagramPostKey(url);
const post={postKey,url,caption,ownerUsername:'wiencafe',sourceAccountType:'merchant',isRepost:false,
  mediaId:'17890000000000001',sourcePublishedAt:published.toISOString(),sourcePublishedAtSource:'instagram-graph-timestamp',
  ocrText:'',graphAccepted:true,graphRejection:'',blockingReason:'',verifiedAt};
function fixture(t,source,kind='instagram',patch={}) {
  const root=mkdtempSync(join(tmpdir(),'fc-original-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const opt={root,key:randomBytes(32).toString('hex'),now:new Date(+when-3600000),graph:new Map()};
  const work=openFirecrawlWork(source,opt);
  if(kind==='instagram')work.index()([{url,title:'@wiencafe',description:'Speisekarte für Wien',...patch}],'instagram',target,false);
  else work.agent([{post_url:url,owner_username:'wiencafe',offer_description:'Besucht uns',...patch}],{url:target});
  work.drain(()=>({reason:'missing-concrete-offer'}));
  const read=()=>loadDiscoveryState(source,opt),state=read(),frozen=structuredClone(state);
  const graph=new Map([[postKey,post]]);
  const run=(opts={})=>recoverFirecrawlEvidence({state,frozen,source,now:when,graph,...opts});
  return {opt,run,read,state,frozen,source,graph};
}
for(const [source,kind] of [['firecrawl2','instagram'],['firecrawl5','agent']]){
  test(source+' exact new Graph original is staged privately, requiring a normal producer and receipt',async t=>{
    const f=fixture(t,source,kind);
    const {state,stats}=await f.run();
    assert.equal(stats.changed,1,JSON.stringify(stats));
    assert.deepEqual(f.frozen,f.state);
    assert.deepEqual(f.read(),f.state);
    assert.equal(state.updatedAt,f.state.updatedAt);
    assert.equal(state.queue.length,0);
    assert.equal(state.counts.pending,0);
    assert.equal(state.counts.awaitingDelivery,1);
    assert.equal(state.outbox[0].deal.postVerification.status,'verified-meta-graph');
    assert.equal(state.outbox[0].deal.metaGraphCaption,caption);
    assert.equal(state.outbox[0].deal.approvedAt,undefined);
    assert.equal(state.outbox[0].deal.slackTs,undefined);
    assert.deepEqual(state.receipts,{});
    assert.deepEqual(state.decisions,{});
    assert.equal((await f.run({state})).state,state);
    saveDiscoveryState(source,state,f.opt);
    assert.equal(stageDiscoveryOutboxes(f.opt).matched,0);
    const resume=openFirecrawlWork(source,{...f.opt,now:when,graph:f.graph});
    const {deals}=resume.drain(()=>assert.fail('stale snippet'));
    assert.equal(deals.length,1);
    const verified=await verifyFirecrawlDeals(deals,{...resume.verification,now:when,registry:new Map(),
      graphEvidenceIndex:f.graph,maxNetworkVerifications:0,inspectDealUrlHealth(){throw Error('offline');}});
    assert.equal(verified.length,1);
    resume.finish(verified);
    assert.equal(f.read().outbox.length,1);
    assert.equal(f.read().outbox[0].deal.id,state.outbox[0].deal.id);
    assert.deepEqual(f.read().receipts,{});
  });
}
test('missing, old, conflicting, rejected, expired, gated and foreign evidence is retained without decisions',async t=>{
  const f=fixture(t,'firecrawl2');
  for(const patch of [null,{graphAccepted:false},{graphRejection:'no-proof'},{blockingReason:'offer-expired'},
    {verifiedAt:f.state.updatedAt},{verifiedAt:'2027-01-02T00:00:00Z'},{sourcePublishedAt:'2026-12-21T00:00:00Z'},
    {ownerUsername:'other'},{postKey:postKey+'X'},{url:'https://example.org/p/abc/'},{isRepost:true},{sourceAccountType:'creator'},
    {caption:'Gratis Bier in Wien'},{caption:'Gewinnspiel: Gratis Kaffee in Wien'},{caption:'Gratis Kaffee in Salzburg'},
    {caption:'Gratis Kaffee außer in Wien'},{caption:'Gratis Kaffee in Wien gültig bis 27.12.2026'},
    {caption:'Gratis Kaffee mit Vorteilsclub Wien'},{caption:'Gratis Kaffee im Westfield Wien'},
    {mediaId:''},{caption:'Gratis Kaffee in Wien nur online'},{caption:'Gratis Kaffee',ocrText:'Wien'}]){
    const graph=patch?new Map([[postKey,{...post,...patch}]]):new Map();
    const res=await f.run({graph});
    assert.equal(res.state,f.state,JSON.stringify(patch));
    assert.equal(res.stats.changed,0);
    assert.doesNotMatch(JSON.stringify(res.stats),/wiencafe|Instagram\.com|Espresso/);
  }
});
test('blocked, altered, repeated or frozen-ineligible records never receive a fabricated receipt',async t=>{
  const f=fixture(t,'firecrawl5','agent');
  for(const alter of [s=>s.queue[0].reason='outside-post-verification-window',s=>s.queue[0].parked=true,
    s=>s.queue[0].model={status:'uncertain'},s=>s.activeAgentJob='other',s=>s.searchRetryAt=+when+60000,
    s=>s.receiptPending=[discoveryReceiptKey(s.queue[0].key,s.queue[0].version)],
    s=>s.queue.push({...s.queue[0],key:'other'})]){
    const state=structuredClone(f.state);alter(state);
    assert.equal((await f.run({state,frozen:structuredClone(state)})).state,state);
  }
  const state=structuredClone(f.state);
  state.queue[0].item.raw.title='different';
  assert.equal((await f.run({state})).state,state);
  const conflict=fixture(t,'firecrawl5','agent',{offer_type:'-40 %',location:'1110 Wien'});
  assert.equal((await conflict.run()).state,conflict.state);
});
test('saved-only Key 3 selects a newly evidenced exact original without reprocessing a stale one',t=>{
  const f=fixture(t,'firecrawl2');
  for(const [proof,expected] of [[{...post,verifiedAt:f.state.updatedAt},0],[post,1],[post,1]]){
    const original=openFirecrawlWork('firecrawl2',{...f.opt,now:when,graph:new Map([[postKey,proof]])});
    const {deals,inspected}=original.drain(()=>assert.fail('should not parse a stale hint'),[],{receivedOnly:true});
    assert.equal(inspected,expected);assert.equal(deals.length,expected);
    assert.deepEqual(f.read().queue,f.state.queue,'crash before verification must be retryable');
  }
});
