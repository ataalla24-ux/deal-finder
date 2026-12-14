import test from 'node:test';
import assert from 'node:assert/strict';
import { deliverTikTokSlack } from '../scraper/tiktok-official-slack.js';
import { openReview, sealReview } from '../scraper/tiktok-official-vault.js';

const now = new Date('2026-12-14T20:00:00Z');
const channel = 'C123456789';
const bot = {ok:true,user_id:'UBOT',bot_id:'BBOT'};
const ts = '1797277800.000123';
const link = 'https://www.tiktok.com/@cafemilano/video/7710010123312200001';
const library = 'https://library.tiktok.com/ads/detail/?ad_id=1923456789123456789';
const sample = {id:'tiktok-1',brand:'Cafe Milano',title:'Zweiter Kaffee gratis',distance:'1070 Wien',
  sourcePublishedAt:'2026-12-12T19:00:00.000Z',validUntil:'2026-12-14',expires:'2026-12-14',
  caption:'long transcript not for Slack',url:link,collectionMode:'official-api'};
const ad = {...sample,id:'tiktok-2',url:library,location:'Wien',title:'1+1 Pizza',brand:'Pizzeria Uno',
  mediaEvidence:{ocr:true,speech:true},description:'https://example.invalid/signed?secret=private'};
const scopes = 'channels:read,channels:history,chat:write';
const json = (body,headers) => Response.json(body,{headers});
const history = (messages=[],more={}) => json({ok:true,messages,has_more:false,...more});
const ack = () => json({ok:true,ts,channel});
function fixture(deals=[sample], options={}, override={}) {
  const calls = [], delays = [];
  const handlers = {
    'auth.test':()=>json(bot,{'x-oauth-scopes':scopes}),
    'conversations.info':()=>json({ok:true,channel:{id:channel,is_ext_shared:false}}),
    'conversations.history':()=>history(),
    'chat.postMessage':ack,
    ...override,
  };
  const fetchImpl = async (target,params)=>{
    calls.push({target,params});
    return handlers[target.pathname.split('/').pop()](target,params);
  };
  const run = () => deliverTikTokSlack({now,deals,channel,token:'private-fixture',
    fetchImpl,wait:ms=>delays.push(ms),...options});
  return {calls,delays,run};
}

test('probe reads actual bot identity, membership signals and history without posting any test content', async()=>{
  const idle=fixture([]);
  assert.equal((await idle.run()).counts.status,'idle');
  assert.equal(idle.calls.length,0);
  const probe=fixture([],{probe:true});
  const result=await probe.run();
  assert.equal(result.counts.status,'ready');
  assert.equal(result.counts.writeScope,'present');
  assert.equal(result.counts.reads,3);
  assert.equal(result.counts.sent,0);
  assert.ok(probe.calls.every(c=>c.params.method==='GET'));
  assert.equal(probe.calls.at(-1).target.searchParams.get('limit'),'1');
  for(const [header,expected] of [['channels:history','missing'],['','unknown']]) {
    const f=fixture([],{probe:true},{'auth.test':()=>json(bot,{'x-oauth-scopes':header})});
    const {counts}=await f.run();
    assert.equal(counts.writeScope,expected);
    assert.equal(counts.status,expected==='missing'?'missing-scope':'ready');
    assert.equal(counts.attempts,0);
  }
});

test('one internal card per distinct approved-for-review link, no Slack approval or signed URLs, encrypted receipt survives replay',async()=>{
  const f=fixture([sample,ad,{...sample,id:'tiktok-3'}]);
  const {counts,deals}=await f.run();
  assert.equal(counts.status,'completed');
  assert.equal(counts.sent,2);
  assert.equal(counts.suppressed,1);
  assert.deepEqual(f.delays,[1100]);
  for (const {target,params} of f.calls) {
    assert.equal(target.origin,'https://slack.com');
    assert.equal(params.headers.Authorization,'Bearer private-fixture');
    assert.equal(params.redirect,'manual');
    assert.equal(params.credentials,'omit');
    assert.doesNotMatch(target.href,/private-fixture|milano|tiktok\.com/i);
  }
  const posts=f.calls.filter(c=>c.params.method==='POST');
  assert.equal(posts.length,2);
  for(const [index,entry] of posts.entries()) {
    assert.equal(entry.target.pathname,'/api/chat.postMessage');
    const card=JSON.parse(entry.params.body);
    assert.equal(card.channel,channel);
    assert.match(card.client_msg_id,/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/);
    assert.ok(card.text.includes(index===0?link:library));
    assert.equal(card.unfurl_links,false);
    assert.equal(card.unfurl_media,false);
    assert.doesNotMatch(entry.params.body,/secret=|private-fixture|Deal-ID|FreeFinder Wien|example\.invalid|transcript|actions|✅/i);
    assert.match(entry.params.body,index===0?/Beitragstext/:/Videobild und Ton/);
  }
  assert.deepEqual(deals[0].slackReview,{state:'sent',ts});
  assert.equal(sample.slackReview,undefined);
  assert.doesNotMatch(JSON.stringify(counts),/Cafe|Wien|tiktok|private|CBOT|UBOT|TT2-/i);
  const key='aa'.repeat(32);
  const box=sealReview({deals,queue:[]},key,now.toISOString());
  const replay=fixture(openReview(box,key,now.toISOString()).deals);
  assert.equal((await replay.run()).counts.sent,0);
  assert.equal(replay.calls.length,0);
});

test('a lost final state write reconciles with an exact prior message, even on a later page',async()=>{
  const f=fixture();
  await f.run();
  const post=JSON.parse(f.calls.at(-1).params.body);
  const msg={...bot,ts,text:post.text.replace(link,'<'+link+'>')};
  const replay=fixture([sample],{},{
    'conversations.history':url=>url.searchParams.get('cursor')==='2' ? history([msg]):
      history([],{has_more:true,response_metadata:{next_cursor:'2'}}),
  });
  const result=await replay.run();
  assert.equal(result.counts.recovered,1);
  assert.equal(result.counts.attempts,0);
  assert.deepEqual(result.deals[0].slackReview,{state:'sent',ts});
  for(const changed of [{...msg,text:msg.text.replace(link,library)},{...msg,bot_id:'BOTHER'}]) {
    const mismatch=fixture([sample],{},{'conversations.history':()=>history([changed])});
    const {counts,deals}=await mismatch.run();
    assert.equal(counts.recovered,0);
    assert.equal(counts.attempts,0);
    assert.equal(deals[0].slackReview.state,'uncertain');
  }
  const duplicate=fixture([sample],{},{'conversations.history':()=>history([{ts,text:link.replace('cafemilano','alias')}])});
  assert.equal((await duplicate.run()).counts.suppressed,1);
});

test('invalid, stale, unauthorized, blocked or previously seen candidates are never posted',async()=>{
  const invalid = [
    {url:link+'?track=1'}, {url:'https://untrusted.invalid/video/123'}, {url:link+'\n'},
    {url:library}, {url:library+'&secret=private',mediaEvidence:{ocr:true}},
    {sourcePublishedAt:'2026-12-15T00:00:00Z'},{sourcePublishedAt:'2026-12-04T00:00:00Z'},
    {expires:'2026-12-14T19:59:59Z'},{validUntil:'2026-12-13'},{validFrom:'2026-12-15'},
    {expires:'2026-12-16'},{expires:''},{validUntil:'2026-15-40'},
    {location:'Graz'},{collectionMode:'browser'},{brand:'<@U1>'},
    {title:'<!channel>'},{title:'https://v1.example.com/secret'},{title:'DEAL-ID: fake'},
  ];
  for (const patch of invalid) {
    const f=fixture([{...sample,...patch}]);
    assert.equal((await f.run()).counts.suppressed,1,JSON.stringify(patch));
    assert.equal(f.calls.length,0);
  }
  for(const options of [
    {knownDeals:[{id:sample.id}]},{knownDeals:[{url:sample.url}]},
    {seenPostKeys:['tiktok:video:7710010123312200001']},
    {moderation:{blockedUrls:[link]}},{moderation:{blockedProviders:['Cafe Milano']}},
  ]) {
    const f=fixture([sample],options);
    assert.equal((await f.run()).counts.suppressed,1);
    assert.equal(f.calls.length,0);
  }
});

test('ambiguous delivery never triggers blind retry, incomplete history and external channels fail closed',async()=>{
  for (const outcome of [()=>{throw Error('private-fixture timeout');},()=>json({ok:true,ts,channel:'COTHER'}),()=>json({ok:true,channel})]) {
    const uncertain=fixture([sample,ad],{},{'chat.postMessage':outcome});
    const {deals,counts}=await uncertain.run();
    assert.equal(counts.attempts,1);
    assert.equal(counts.sent,0);
    assert.equal(deals[0].slackReview.state,'uncertain');
    const replay=fixture([deals[0]]);
    assert.equal((await replay.run()).counts.attempts,0);
  }
  for(const handler of [
    {'conversations.history':()=>history([],{has_more:true})},
    {'conversations.history':()=>history([],{has_more:true,response_metadata:{next_cursor:'again'}})},
    {'conversations.history':()=>json({ok:false,error:'missing_scope'})},
    {'conversations.history':()=>history([{ts:'no',text:''}])},
    {'conversations.info':()=>json({ok:true,channel:{id:channel,is_ext_shared:true}})},
    {'auth.test':()=>json({ok:true,user_id:'UUSER'})},
    {'auth.test':()=>new Response(null,{status:302,headers:{location:'https://example.invalid'}})},
  ]) {
    const f=fixture([sample],{},handler);
    const {counts}=await f.run();
    assert.equal(counts.attempts,0);
    assert.ok(counts.reads<=9);
  }
  for(const dest of ['D123456789','U123456789','bad','']) {
    const f=fixture([sample],{channel:dest});
    assert.equal((await f.run()).counts.status,'not-configured');
    assert.equal(f.calls.length,0);
  }
});

test('rate limit deadlines start on receipt and survive subsequent invocations, including malformed instructions',async()=>{
  let t=+now;
  for (const [retry,expected] of [['172800','2026-12-16T20:00:05.000Z'],['untrusted','review']]) {
    t=+now;
    const f=fixture([sample,ad],{clock:()=>new Date(t)},{
      'chat.postMessage':()=>{ t+=5000; return new Response(null,{status:429,headers:{'retry-after':retry}}); },
    });
    const result=await f.run();
    assert.equal(result.hold,expected);
    assert.equal(result.counts.status,'paused');
    assert.equal(result.deals[0].slackReview,undefined);
    assert.equal(result.counts.attempts,1);
    assert.equal(result.counts.sent,0);
    const blocked=fixture(result.deals,{hold:result.hold,probe:true});
    assert.equal((await blocked.run()).counts.status,'paused');
    assert.equal(blocked.calls.length,0);
  }
});

test('a library-only clip identifies its real commercial record without creating a fake TikTok link or sharing media',async()=>{
  const {clipSource,assessClip}=await import('../scraper/tiktok-official-clips.js');
  const id='vTestExample1';
  const hit={id,advertiser:'Testladen',createTime:+now/1000-300};
  const item={id,creator:{username:'testladen'},videos:[{url:'https://example.tiktokcdn.com/ad?sign=private'}]};
  const clip=clipSource({kind:'commercial',item,hit},now);
  const {deal}=assessClip(clip,{ocr:'In Wien. Gültig bis 20.12.2026.',speech:'Zweiter Kaffee gratis.'},now);
  assert.equal(deal.url,'');
  const sender=fixture([deal]);
  assert.equal((await sender.run()).counts.sent,1);
  const body=JSON.parse(sender.calls.at(-1).params.body);
  assert.match(body.text,/https:\/\/library\.tiktok\.com\//);
  assert.match(JSON.stringify(body.blocks),/vTestExample1/);
  assert.doesNotMatch(JSON.stringify(body),/tiktokcdn|sign=private|\/video\//);
  const control=fixture([{...deal,library:{creator:'other',contentId:'wrong'}}]);
  assert.equal((await control.run()).counts.suppressed,1);
  const replay=fixture([deal],{},{
    'conversations.history':()=>history([{text:body.text,ts,user:'UBOT',bot_id:'BBOT'}]),
  });
  assert.equal((await replay.run()).counts.recovered,1);
});
