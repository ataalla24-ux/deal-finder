import test from 'node:test';
import assert from 'node:assert/strict';
import { collectOfficial } from '../scraper/tiktok-official.js';
import { parseOfficialOriginal } from '../scraper/tiktok-official-original.js';
import { importTikTokBrowserPosts } from './import-tiktok-browser-posts.mjs';

const now = new Date('2026-12-14T19:00:00Z');
const createTime = +now/1000 - 86400;
const id = n => String(7710010123312200000n + BigInt(n));
const url = n => 'https://www.tiktok.com/@cafemilano/video/' + id(n);
const caption = 'Zweiter Kaffee gratis bei Cafe Milano. Kaiserstraße 105, 1070 Wien. Gültig bis 30.12.2026.';
const item = (n,patch={}) => ({id:id(n),author:{uniqueId:'cafemilano'},desc:caption,privateItem:false,createTime,...patch});
const html = (n,patch={},other='') => '<head><link rel="canonical" href="'+url(n)+'"></head><body>'+
  '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">'+
  JSON.stringify({__DEFAULT_SCOPE__:{'webapp.video-detail':{statusCode:0,itemInfo:{itemStruct:item(n,patch)}}}})+
  '</script>'+other+'</body>';
const document = body => new Response(body,{headers:{'content-type':'text/html;charset=utf-8'}});
const robots = (policy='User-agent: *\nAllow: /')=>new Response(policy,{headers:{'content-type':'text/plain'}});
const report = {apiDiscovery:{},searchDiscovery:{}};
const business = data => Response.json({code:0,data});
const open = data => Response.json({error:{code:'ok'},data});
const inputs = {discovery:'fixture-private',advertiserId:'456'};
async function run({size=1, config={},rules=robots, reply=(n)=>document(html(n))}={}) {
  const calls=[], waits=[];
  const result = await collectOfficial({now,inputs,browserReport:report,verifyOriginals:true,clock:()=>now,...config,
    wait:async ms=>waits.push(ms),fetchImpl:async (target,params)=>{
      calls.push({target,params});
      if(target.pathname.includes('/trending_list/')) return business({list:[{hashtag_name:'wien',hashtag_id:'451',top_country_list:['AT']}]});
      if(target.pathname.includes('/video_list/')) return business({list:[{hashtag_id:'451',top_video_list:
        Array.from({length:size},(_,i)=>({video_id:id(i+1),share_url:url(i+1)}))}]});
      if(target.pathname.includes('/commercial_content/'))return open({commercial_contents:[
        {id:'9001',create_timestamp:createTime,videos:[{url:url(1)}]},
        {id:'9002',create_timestamp:createTime,videos:[{url:'https://example.com/signed'}]}]});
      if(target.pathname.includes('/ad/query/')) return open({ads:[]});
      if(target.pathname==='/robots.txt')return rules();
      if(target.pathname==='/oembed')return new Response('',{status:404});
      return reply(Number(target.pathname.slice(-2)));
    }});
  return {...result, calls,waits};
}
test('exact public metadata only, no recommendations, mismatched creator or contradictory evidence',()=>{
  const read=(patch={},rest='')=>parseOfficialOriginal(html(1,patch,rest),url(1),now);
  assert.deepEqual(read().post,{caption,createTime,url:url(1)});
  for(const patch of [{id:id(2)},{author:'another'},{privateItem:true},{privateItem:undefined},{friendOnly:true},
    {author:{uniqueId:'cafemilano',privateAccount:true}},{privacyLevel:'SELF_ONLY'},{desc:''},{desc:'a'.repeat(1801)},
    {createTime:null},{createTime:+now/1000+1},{createTime: createTime-7*86400}]){
    assert.equal(read(patch).post,undefined);
  }
  assert.equal(read({},'<script id="SIGI_STATE">'+JSON.stringify({ItemModule:{[id(1)]:item(1,{desc:'different'})}})+'</script>').status,'mismatch');
  assert.equal(parseOfficialOriginal(html(1).replace(url(1),url(2)),url(1),now).status,'mismatch');
  assert.equal(parseOfficialOriginal('<h1>'+caption+'</h1>',url(1),now).post,undefined);
  assert.equal(parseOfficialOriginal(html(1),url(1)+'?token=x',now).post,undefined);
});
test('automatic discovery to original to pending review and deduplication, no cross-host credentials',async()=>{
  const {posts,report:state,calls,waits}=await run({size:4,reply:n=>document(html(n,
    [{},{},{desc:caption.replace('1070 Wien','Graz')},{desc:caption.replace('30.12','09.12')},{desc:'Ein Ausflug in Wien!'}][n]))});
  assert.equal(state.lanes.original.records,4);
  assert.deepEqual(state.lanes.original.outcomes,{eligible:1,'no-vienna':1,expired:1,'no-offer':1});
  assert.deepEqual(posts,[{url:url(1),caption,createTime}]);
  assert.deepEqual(waits,[1500,1500,1500,1500]);
  assert.doesNotMatch(JSON.stringify(state),/cafemilano|Kaiserstraße|fixture-private/i);
  for(const {target,params} of calls.slice(2)){
    assert.equal(target.origin,'https://www.tiktok.com');assert.equal(target.search,'');
    assert.equal(params.credentials,'omit');assert.equal(params.redirect,'manual');
    assert.equal(params.method,'GET');assert.deepEqual(Object.keys(params.headers).sort(),['Accept','User-Agent']);
  }
  const first=importTikTokBrowserPosts(posts,{now});
  assert.equal(first.added.length,1);
  assert.equal(importTikTokBrowserPosts(posts,{now,knownDeals:first.added}).counts.duplicate,1);
});
test('commercial timestamps must agree with the verified video and media links are never opened',async()=>{
  const config={inputs:{library:'fake-library'}};
  const pass=await run({config});
  assert.equal(pass.report.requests.original,1);assert.equal(pass.posts.length,1);
  const mismatch=await run({config,reply:n=>document(html(n,{createTime:createTime+2}))});
  assert.equal(mismatch.posts.length,0);assert.equal(mismatch.report.conflicts,1);
});
test('eight calls shared with robots and oEmbed, hashed deferrals allow the next originals',async()=>{
  const opts={size:12,reply:n=>document(html(n,{desc:'Nur Kaffee in Wien'})),config:{publicLinks:[url(20)]}};
  const a=await run(opts);
  assert.equal(a.calls.length,10);assert.equal(a.report.requests.original,7);assert.equal(a.report.requests.embed,undefined);
  const b=await run({...opts,config:{...opts.config,previous:a.report}});
  assert.equal(b.report.requests.original,5);assert.equal(b.report.lanes.original.deferred,7);
  assert.equal(b.report.requests.embed,1);assert.equal(b.calls[3].target.href,url(8));
  await assert.rejects(run({config:{previous:{...a.report,originalChecks:{invalid:1}}}}),/invalid-original-history/);
});
test('robots, pause, rate, login and redirect preserve public access limits',async()=>{
  const paused=await run({config:{browserReport:{...report,apiDiscovery:{nextRetryAt:new Date(+now+1000).toISOString()}}}});
  assert.equal(paused.calls.length,2);
  const deny=await run({rules:()=>robots('User-agent: *\nDisallow: /@')});
  assert.equal(deny.calls.length,3);assert.equal(deny.posts.length,0);
  for(const [reply,expected] of [
    [()=>new Response(null,{status:429,headers:{'Retry-After':'172800'}}),'rate-limited'],
    [()=>document('<title>Security Verification</title>'),'access-denied'],
    [()=>new Response(null,{status:302,headers:{location:'https://www.tiktok.com/login'}}),'access-denied'],
    [()=>new Response(null,{status:302,headers:{location:'https://example.com'}}),'http-error'],
    [()=>document('x'.repeat(2100000)),'reply-too-large']
  ]){
    const res=await run({size:3,config:{publicLinks:[url(20)]},reply});
    assert.equal(res.report.lanes.original.status,expected);
    assert.equal(res.calls.length,4);assert.equal(res.posts.length,0);
    if(expected==='rate-limited')assert.equal(res.report.holds.embed,new Date(+now+172800000).toISOString());
  }
});

test('after a 12-hour gap uninspected URLs outrank known ones even after the retry has elapsed',async()=>{
  const opts={size:12,reply:n=>document(html(n,{desc:'Nur Kaffee in Wien'}))};
  const first=await run(opts);
  assert.equal(first.report.lanes.original.deferred,5);
  const resumed=await run({...opts,config:{previous:first.report,now:new Date(+now+43200000)}});
  assert.equal(resumed.calls[3].target.href,url(8));
  assert.equal(resumed.calls[7].target.href,url(12));
  assert.equal(resumed.report.requests.original,7);
});
test('robots stops and delays also apply to public oEmbed after originals',async()=>{
  const config={publicLinks:[url(20)]};
  for(const policy of ['Disallow: /','Crawl-delay: 90','Disallow: /oembed']){
    const result=await run({config,rules:()=>robots('User-agent: *\n'+policy)});
    assert.equal(result.report.requests.embed,undefined);
    assert.equal(result.report.lanes.embed.status,'paused');
  }
  const paced=await run({config,rules:()=>robots('User-agent: *\nAllow: /\nCrawl-delay: 2')});
  assert.deepEqual(paced.waits,[2000,2000]);
});
test('two daily runs prioritize all 37 distinct API links within six turns, regardless of earlier negative results',async()=>{
  let previous;
  const seen=new Set();
  for(let turn=0;turn<6;turn++){
    const when=new Date(+now+turn*43200000);
    const result=await collectOfficial({now:when, inputs, previous, browserReport:report, verifyOriginals:true,
      clock:()=>when,wait:async()=>{},fetchImpl:async target=>{
        if(target.pathname.includes('/trending_list/')) return business({list:['451','452'].map(hashtag_id=>({hashtag_id,hashtag_name:'wien',top_country_list:['AT']}))});
        if(target.pathname.includes('/video_list/')) return business({list:['451','452'].map((hashtag_id,k)=>({hashtag_id,
          top_video_list:Array.from({length:20},(_,i)=>({video_id:id(1+i+k*17),share_url:url(1+i+k*17)}))}))});
        if(target.pathname==='/robots.txt') return robots();
        if(seen.size<37) assert.equal(seen.has(target.href),false);
        seen.add(target.href);
        return document(html(Number(target.pathname.slice(-2)),{desc:'Ein Ausflug in Wien!'}));
      }});
    previous=result.report;
    assert.equal(previous.distinctVideoLinks,37);
    assert.equal(previous.requests.robots+previous.requests.original,8);
    assert.equal(previous.lanes.original.status,'completed');
    assert.equal(seen.size,Math.min((turn+1)*7,37));
  }
  assert.equal(Object.keys(previous.originalChecks).length,37);
});

test('report a failed robots read separately, without disclosing or following any redirect',async()=>{
  for (const [status,location,redirect] of [
    [502,'',''],[302,'/robots.txt?ticket=redacted','same-path'],
    [301,'https://other.invalid/?name=redacted','other'],[307,'https://us.tiktok.com/robots.txt','tiktok-subdomain']
  ]) {
    const rules=()=>new Response('private-reply',{status,headers:{location}});
    const {report,calls}=await run({rules});
    assert.equal(calls.length,3);
    assert.deepEqual(report.lanes.original.document,{kind:'robots',status,...(redirect && {redirect})});
    assert.equal(report.requests.original,undefined);
    assert.doesNotMatch(JSON.stringify(report),/redacted|other.invalid|us.tiktok|private-reply/);
  }
});

test('older private queue precedes new Discovery references during normal collection',async()=>{
  const carry=[{url:url(11),observedAt:+now-1000},{url:url(12),observedAt:+now-2000}];
  const result=await run({size:10,config:{privateMode:true,carry}});
  assert.equal(result.calls[3].target.href,url(12));
  assert.equal(result.calls[4].target.href,url(11));
  assert.equal(result.report.originalBatch.remaining,5);
});

test('over 120 pending private originals survive a provider pause with original observation times',async()=>{
  const carry=Array.from({length:241},(_,i)=>({
    url:'https://www.tiktok.com/@demo/video/'+String(7711000000000000001n+BigInt(i)),
    observedAt:+now-(i+1)*3600000,
  }));
  const result=await collectOfficial({now,privateMode:true,verifyOriginals:true,carry,
    fetchImpl:()=>assert.fail('provider paused')});
  assert.deepEqual(result.pending,[...carry].reverse());
  assert.equal(result.report.originalBatch.remaining,241);
  assert.equal(result.report.originalBatch.overflow,0);
  assert.doesNotMatch(JSON.stringify(result.report),/demo|tiktok\.com|observedAt/);
});

test('one temporary policy outage costs a video slot and never overrides a provider instruction',async()=>{
  let count=0;
  const unavailable=(headers={})=>new Response(null,{status:503,headers});
  const result=await run({size:12,rules:()=>++count===1 ? unavailable() : robots()});
  assert.equal(result.report.requests.robots,2);
  assert.equal(result.report.requests.original,6);
  assert.deepEqual(result.waits,[30000,...Array(6).fill(1500)]);
  assert.equal(result.report.lanes.original.status,'completed');
  for (const [headers,expected] of [
    [{'Retry-After':'60'},'rate-limited'],[{'Retry-After':'n/a'},'rate-limited'],
    [{'CF-Mitigated':'challenge'},'http-error'],[{Location:'/login'},'http-error'],
  ]) {
    const stopped=await run({rules:()=>unavailable(headers)});
    assert.equal(stopped.report.lanes.original.status,expected);
    assert.deepEqual(stopped.waits,[]);
    assert.equal(stopped.report.requests.robots,1);
    assert.equal(stopped.report.requests.original,undefined);
    if(expected==='rate-limited')assert.ok(stopped.report.holds.embed);
  }
  for(const [rules,config,expected] of [
    [()=>unavailable(),{},2],[()=>unavailable(),{embedLimit:2},1],
    [()=>new Response(null,{status:403}),{},1],[()=>new Response(null,{status:429}),{},1],
  ]) {
    const r=await run({rules,config});
    assert.equal(r.report.requests.robots,expected);
    assert.equal(r.report.requests.original,undefined);
  }
  count=0;
  const denied=await run({rules:()=>++count===1 ? unavailable() : robots('User-agent: *\nDisallow: /')});
  assert.equal(denied.report.requests.original,undefined);
  assert.equal(denied.report.lanes.original.status,'robots-disallowed');
  const video=await run({size:3,reply:()=>unavailable()});
  assert.equal(video.report.requests.original,1);
  assert.equal(video.report.requests.robots,1);
});

test('repeated unreadable originals back off without dropping their encrypted queue position or blocking fresh IDs',async()=>{
  const hour=3600000;
  let previous,carry=[];
  async function turn(hours,size,reply) {
    const when=new Date(+now+hours*hour);
    const result=await run({size,reply,config:{privateMode:true,carry,previous,now:when,clock:()=>when}});
    carry=result.pending;
    previous=result.report;
    return result;
  }
  const unreadable=()=>document('<html></html>');
  const first=await turn(0,1,unreadable);
  assert.equal(first.report.requests.original,1);
  const retry=await turn(12,1,unreadable);
  assert.equal(retry.report.requests.original,1);
  assert.equal(Object.values(previous.originalChecks)[0].unresolvedAttempts,2);
  const next=await turn(24,2,n=>document(html(n,{desc:'Nur Kaffee in Wien'})));
  assert.equal(next.report.requests.original,1);
  assert.equal(next.calls.at(-1).target.href,url(2));
  assert.deepEqual(carry,[{url:url(1),observedAt:+now}]);
  await turn(36,1,unreadable);
  assert.equal(Object.values(previous.originalChecks)[0].unresolvedAttempts,3);
  const held=await turn(48,1,unreadable);
  assert.equal(held.report.requests.robots,undefined);
  assert.equal(held.report.requests.original,undefined);
  assert.deepEqual(carry,[{url:url(1),observedAt:+now}]);
  const checked=await turn(84,1,n=>document(html(n,{desc:'Nur Kaffee in Wien'})));
  assert.equal(checked.report.originalBatch.inspected,1);
  assert.deepEqual(carry,[]);
  assert.equal(Object.values(previous.originalChecks)[0].unresolvedAttempts,undefined);
});

test('failed new attempts on previously checked IDs and expired cache entries remain eligible for private continuation',async()=>{
  const first=await run({config:{privateMode:true},reply:n=>document(html(n,{desc:'Nur Kaffee in Wien'}))});
  assert.equal(first.pending.length,0);
  for (const reply of [()=>document('<html></html>'),()=>new Response(null,{status:503})]) {
    const result=await run({config:{privateMode:true,previous:first.report,now:new Date(+now+43200000)},reply});
    assert.equal(result.report.originalBatch.known,1);
    assert.equal(result.report.originalBatch.inspected,0);
    assert.deepEqual(result.pending,[{url:url(1),observedAt:+now+43200000}]);
  }
  const later=+now+7*86400000;
  const paused=await run({config:{privateMode:true,previous:first.report,now:new Date(later),browserReport:null}});
  assert.equal(paused.report.originalBatch.known,0);
  assert.deepEqual(paused.pending,[{url:url(1),observedAt:later}]);
});
