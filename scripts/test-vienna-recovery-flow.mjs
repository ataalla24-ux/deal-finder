import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runDiscovery } from './discover-vienna-merchants.mjs';
import { dailyIntake } from '../scraper/vienna-daily-intake.js';

const home='https://beislblau.at/',www='https://www.beislblau.at/';
const now=new Date('2026-12-16T16:00:00Z');
const at=h=>new Date(+now+h*3600000).toISOString();
const venue={id:'node/1',name:'Beisl Blau',kind:'restaurant',address:'Praterstraße 12',postcode:'1020',
  sourceUrl:'https://www.openstreetmap.org/node/1',observedAt:at(-12),website:home};
const previous=(page=www)=>({status:'deferred',checkedAt:at(-721),lastSuccessfulAt:at(-726),
  policyVersion:2,recoveryVersion:1,httpStatus:0,failureKind:'policy-deferred',consecutiveFailures:1,
  retryAt:at(-1),coverageLinkEvidence:{basis:'same-merchant-host-response',observedAt:at(-726),pageUrl:page,offerUrls:[]}});
const foods='<article><h2>Zweiter Kaffee gratis</h2><p>Mit jeder Bestellung einer Mehlspeise.</p></article>';
const html='<h1>Beisl Blau</h1>'+foods;
const led=(receipt=previous())=>({version:1,websites:{[home]:receipt},offers:{}});
function fixture({ledger=led(),time=now,page={},robots={},owners=[venue],files={}}={}) {
  const sources={'reviews/vienna-merchant-directory.json':{merchants:owners},'docs/deal-moderation.json':{blockedUrls:[]},
    'docs/instagram-merchant-registry.json':{accounts:[]},...files};
  const calls=[],claims=[];
  const read=(f,d)=>structuredClone(sources[f]??d);
  const run=()=>runDiscovery({now:time,read,centreSources:[],save(){assert.fail('write')},wait:async()=>{},
    fetchImpl:()=>assert.fail('API'),log:()=>{},daily:{ledger:structuredClone(ledger),checkpoint:async t=>claims.push(t)},
    fetchPage:async (url,hops,origin,permit,validators)=>{
      assert.equal(claims.length,1);
      assert.equal(new URL(url).origin,origin);
      assert.ok(permit(url));
      assert.ok(!permit('https://unrelated.example/'));
      calls.push(url);
      if(url.endsWith('/robots.txt')) return {url,status:200,body:'User-agent: *\nAllow: /',headers:{},...robots};
      if(url===www) assert.deepEqual(validators,{});
      if(page instanceof Error) throw page;
      return {url,status:200,body:html,headers:{'content-type':'text/html'},...page};
    }});
  const intake=(daily,pending=[])=>dailyIntake({daily,pending,now:new Date(+time+1000),read});
  return {run,calls,intake,claims};
}

test('expired hold: verified canonical receives its own robots, exact fresh page and Slack-only evidence',async()=>{
  const f=fixture(),d=await f.run();
  assert.deepEqual(f.calls,[www+'robots.txt',www]);
  assert.deepEqual(d.websites[home],previous());
  const target=d.websites[www];
  assert.ok(target.recoveryProof.identity);
  assert.equal(target.coverageLinkEvidence.pageUrl,www);
  assert.equal(target.homepageDeals.length,1);
  assert.equal(target.homepageDeals[0].reviewRequired,true);
  assert.equal(target.homepageDeals[0].url,www);
  assert.equal(d.report.open,0);
  assert.equal(d.report.alternate.successful.canonical,1);
  assert.deepEqual(f.intake(d),target.homepageDeals);
  const duplicate=fixture({ledger:d,time:new Date(at(1))});
  const e=await duplicate.run();
  assert.deepEqual(duplicate.calls,[]);
  assert.equal(e.report.checked,1);
  assert.equal(e.report.readable,1);
  const next=fixture({ledger:d,time:new Date(at(24*20))});
  const later=await next.run();
  assert.deepEqual(next.calls,[www+'robots.txt',www]);
  assert.equal(later.report.checked,1);
  assert.ok(later.websites[www].recoveryProof.identity);
});

test('missing, altered or newly blocked source cannot confer a new Slack candidate',async()=>{
  const f=fixture(),d=await f.run();
  for(const mutate of [
    x=>delete x.websites[www].recoveryProof,
    x=>x.websites[www].recoveryProof.key='mismatched',
    x=>x.websites[www].recoveryProof.identity=false,
    x=>x.websites[www].recoveryProof.httpStatus=304,
    x=>x.websites[home].retryAt=at(10),
    x=>delete x.websites[home].coverageLinkEvidence,
    x=>x.websites[home].failureKind='access-paused',
    x=>x.websites[www].coverageLinkEvidence.observedAt=at(-3),
  ]) {
    const row=structuredClone(d);mutate(row);
    assert.deepEqual(f.intake(row),[],String(mutate));
  }
  for(const owners of [[],[{...venue,name:'Beisl Grün'}],[venue,{...venue,id:'node/2',sourceUrl:'https://www.openstreetmap.org/node/2',name:'Anderes Lokal'}]])
    assert.deepEqual(fixture({owners}).intake(d),[]);
});

test('active waits, uncertain host, refusals and legacy holds never cause alias or fallback requests',async()=>{
  for(const [ledger,files] of [
    [led({...previous(),retryAt:at(6)})],
    [led({...previous(),dailyHostUntil:at(3)})],
    [{...led(),unconfirmed:[createHash('sha256').update('beislblau.at').digest('hex')]}],
    [led(),{'reviews/vienna-merchant-website-state.json':{[www]:{...previous(),httpStatus:403,retryAt:at(30)}}}],
    [led(),{'docs/power-scraper-report.json':{sources:[{url:home+'special',cooldown:{reason:'rate-limited',nextRetryAt:at(4)}}]}}],
  ]){
    const f=fixture({ledger,files}),data=await f.run();
    assert.deepEqual(f.calls,[]);
    assert.equal(data.report.held,1);
    assert.equal(data.report.open,1);
  }
});

test('robots denial, unknown identity, redirect and 304 cannot transfer old proof to another URL',async()=>{
  for(const opts of [{robots:{body:'User-agent: *\nDisallow: /'}},{robots:{status:403}},
    {page:{body:'<title>Other brand</title>'+foods}},{page:{url:www+'new'}},{page:{status:304}},
    {page:{status:429,headers:{'retry-after':'5184000'}}}]){
    const f=fixture(opts),d=await f.run();
    assert.equal(d.report.open,1);
    assert.equal(d.websites[www].status,'deferred');
    assert.ok(!d.websites[www].recoveryProof);
    assert.deepEqual(f.intake(d),[]);
    assert.ok(f.calls.length<3);
    if(opts.page?.status===429) assert.equal(d.websites[www].dailyHostUntil,at(24*60));
  }
});

test('fresh same-origin public menu is an independent extra, with its own evidence and no increase to unique homes',async()=>{
  const menu=home+'speisekarte';
  const first=fixture({ledger:{version:1,websites:{},offers:{}},page:{body:'<h1>Beisl Blau</h1><a href="/speisekarte">Karte</a>'+
    '<a href="https://other.example/menu">Menü</a><a href="/speisen.pdf">PDF</a><a rel="nofollow" href="/karte">Karte</a>'}});
  const t=await first.run();
  assert.deepEqual(t.websites[home].coverageLinkEvidence.menuUrls,[menu]);
  const second=fixture({ledger:t,time:new Date(at(1))});
  const d=await second.run();
  assert.deepEqual(second.calls,[home+'robots.txt',menu]);
  assert.equal(d.report.checked,1);
  assert.equal(d.report.remaining,0);
  assert.equal(d.report.readable,1);
  assert.equal(d.report.alternate.successful.menu,1);
  assert.equal(d.websites[menu].recoveryProof.kind,'menu');
  assert.equal(second.intake(d).length,1);
  assert.equal(second.intake(d)[0].url,menu);
  assert.equal(second.intake(d)[0].reviewRequired,true);
});

test('temporary errors on an alternate never extend or overwrite its previous identity proof',async()=>{
  const first=await fixture().run();
  const next=fixture({ledger:first,time:new Date(at(24)),page:Object.assign(Error('socket hang up'),{code:'ECONNRESET'})});
  const result=await next.run();
  assert.deepEqual(result.websites[www].recoveryProof,first.websites[www].recoveryProof);
  assert.equal(result.websites[www].retryAt,at(30));
  assert.equal(result.report.open,1);
  assert.deepEqual(next.intake(result),[]);
  const later=fixture({ledger:result,time:new Date(at(30))});
  const checked=await later.run();
  assert.deepEqual(later.calls,[www+'robots.txt',www]);
  assert.equal(checked.report.recovery.successful,1);
  assert.equal(checked.report.checked,1);
  assert.equal(checked.report.readable,1);
});

test('a permanent www observation must wait for the deadline, then receive independent proof',async()=>{
  const receipt={...previous(),lastSuccessfulAt:null,permanentWww:true,failurePhase:'robots',failureDetail:'redirect-www'};
  delete receipt.coverageLinkEvidence;
  const pending=fixture({ledger:led({...receipt,retryAt:at(1)})});
  assert.equal((await pending.run()).report.held,1);
  assert.deepEqual(pending.calls,[]);
  const due=fixture({ledger:led(receipt)});
  const actual=await due.run();
  assert.deepEqual(due.calls,[www+'robots.txt',www]);
  assert.equal(due.intake(actual).length,1);
  const unknown=fixture({ledger:led({...receipt,permanentWww:false})});
  await unknown.run();
  assert.deepEqual(unknown.calls,[home+'robots.txt',home]);
});

test('current data can replace a missing landing page only through the verified venue source',async()=>{
  const target=home+'wien';
  const known={...previous(home),httpStatus:404,failureKind:'page-unavailable'};
  const f=fixture({ledger:led(known),files:{'reviews/vienna-brand-websites.json':[
    {name:venue.name,website:target,proof:home+'kontakt',kinds:['restaurant']},
  ]}});
  const d=await f.run();
  assert.deepEqual(f.calls,[home+'robots.txt',target]);
  assert.equal(d.report.alternate.successful.replacement,1);
  assert.equal(f.intake(d)[0]?.url,target);
  assert.equal(fixture({ledger:d}).intake(d).length,0);
});

test('the second daily menu cannot displace the homepage or repeat a completed path',async()=>{
  const first=fixture({ledger:{version:1,websites:{},offers:{}},page:{body:
    '<h1>Beisl Blau</h1><a href="/speisekarte">Karte</a><a href="/menu">Menu</a>'}});
  const t=await first.run();
  const n=fixture({ledger:t,time:new Date(at(1))});
  const d=await n.run();
  const more=fixture({ledger:d,time:new Date(at(2))});
  const e=await more.run();
  assert.deepEqual(n.calls,[home+'robots.txt',home+'speisekarte']);
  assert.deepEqual(more.calls,[home+'robots.txt',home+'menu']);
  assert.equal(e.report.checked,1);
  assert.equal(e.report.readable,1);
  const end=fixture({ledger:e,time:new Date(at(3))});
  await end.run();
  assert.deepEqual(end.calls,[]);
});

test('recovered offers retain the original date, visibility and benefit guards',async()=>{
  for(const [path,body] of [['aktionen','<article class="expired"><h2>Zweiter Kaffee gratis</h2></article>'],
    ['angebote',foods.replace('Mit jeder Bestellung einer Mehlspeise.','Die Aktion ist vorbei.')],['newsletter',foods]]) {
    const r=previous(home);
    r.coverageLinkEvidence.offerUrls=[home+path];
    const f=fixture({ledger:led(r),page:{body:'<h1>Beisl Blau</h1>'+body}});
    const d=await f.run();
    assert.deepEqual(f.calls,[home+'robots.txt',home+path]);
    assert.equal(d.report.alternate.successful.offer,1);
    assert.deepEqual(f.intake(d),[]);
  }
});

test('today’s released homes use the regular allocation once, without touching future waits',async()=>{
  const owners=Array.from({length:140},(_,i)=>({...venue,id:'node/'+(i+1),
    website:'https://wirt'+i+'.at/',sourceUrl:'https://www.openstreetmap.org/node/'+(i+1)}));
  const run=async (n,hold=0)=>{
    const ledger={version:1,websites:{},offers:{}};
    for(let i=0;i<n;i++) {
      const url=owners[i].website;
      ledger.websites[url]={...previous(url),retryAt:at(i<hold?3:-1)};
    }
    return fixture({ledger,owners}).run();
  };
  const baseline=await run(0);
  const d=await run(7);
  assert.equal(d.report.run.attempted,baseline.report.run.attempted);
  assert.equal(d.report.reopened.eligible,7);
  assert.equal(d.report.reopened.attempted,Math.floor(baseline.report.run.attempted/10));
  assert.equal(d.report.reopened.successful,d.report.reopened.attempted);
  const held=await run(7,6);
  assert.equal(held.report.held,6);
  assert.deepEqual(held.report.reopened,{eligible:1,selected:1,attempted:1,successful:1,
    sinceLastPlan:0,selectedSinceLastPlan:0});
  assert.equal(held.websites[owners[0].website].retryAt,at(3));
  const backlog=Object.fromEntries(owners.slice(0,40).map(({website},i)=>
    [website,{...previous(website),retryAt:at(i===39?-1:-5)}]));
  const result=await fixture({ledger:{version:1,websites:backlog,offers:{},reservedAt:at(-2)},owners}).run();
  assert.equal(result.report.reopened.sinceLastPlan,1);
  assert.equal(result.report.reopened.selectedSinceLastPlan,1);
  assert.equal(result.websites[owners[39].website].status,'ok');
  assert.equal(result.report.run.attempted,baseline.report.run.attempted);
});
