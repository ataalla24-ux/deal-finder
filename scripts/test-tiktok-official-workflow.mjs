import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { collectStep, reviewStep, mediaStep, slackStep } from './run-tiktok-official.mjs';

const now = new Date('2026-11-23T12:00:00Z');
const seconds = +now / 1000 - 3600;
const id = String((BigInt(seconds) << 32n) | 1n);
const url = 'https://www.tiktok.com/@cafemilano/video/' + id;
const text = 'Zweiter Kaffee gratis bei Cafe Milano. Kaiserstraße 105, 1070 Wien. Gültig bis 30.11.2026.';
const response = () => Response.json({ error: { code: 'ok' }, data: { has_more: false, videos: [
  { id, share_url: url, create_time: seconds, video_description: text },
] } });
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-api-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  for (const dir of ['source-state','docs','temp']) fs.mkdirSync(path.join(base,dir));
  const file = name => path.join(base, 'docs', name + '.json');
  const save = (name, value) => fs.writeFileSync(file(name), JSON.stringify(value));
  for (const name of ['deals','deals-pending-all','deals-pending-tiktok','deals-pending-tiktok-browser']) save(name, { deals: [] });
  save('deal-candidates-index', { candidates: [] });
  save('slack-seen-posts', { seenPostKeys: [] });
  save('deal-review-feedback', { events: [] });
  save('deal-moderation', {});
  save('sent-deal-ids', {});
  save('tiktok-scanner-report', { apiDiscovery: {}, searchDiscovery: {},
    pendingIndexedTikTokLinks: [{ url, firstSeenAt: now.toISOString(), sources: ['tavily'] }] });
  const params = { base, temp: path.join(base,'temp'), now, inputs: {}, provenance: { runId: '541' } };
  return { params, file, save, out: file('deals-pending-tiktok-api'), state: path.join(base,'source-state/tiktok-api.json') };
}

test('official API posts enter only the review queue, and both API and Mac duplicates are excluded', async t => {
  const { params, file, out, save, state } = fixture(t);
  const original = fs.readFileSync(file('deals'));
  const collect = () => collectStep({ ...params, inputs: { display: 'offline-only-placeholder' }, fetchImpl: response });
  await collect();
  assert.equal(fs.existsSync(out), false);
  const report = await reviewStep(params);
  assert.equal(report.status, 'degraded');
  assert.equal(report.newCandidates, 1);
  assert.deepEqual(fs.readdirSync(params.temp), []);
  const payload = JSON.parse(fs.readFileSync(out));
  assert.equal(payload.source,'TikTok API');
  assert.equal(payload.deals[0].collectionMode, 'official-api');
  assert.equal(payload.deals[0].approvedAt, undefined);
  assert.equal(payload.runProvenance.runId, '541');
  assert.doesNotMatch(fs.readFileSync(state, 'utf8'), /Kaiserstraße|offline-only-placeholder/);
  assert.doesNotMatch(fs.readFileSync(out, 'utf8'), /offline-only-placeholder/);
  await collect();
  assert.equal((await reviewStep(params)).newCandidates, 0);
  save('deals-pending-tiktok-browser', { deals: payload.deals });
  fs.unlinkSync(out);
  await collect();
  assert.equal((await reviewStep(params)).counts.duplicate, 1);
  assert.equal(fs.existsSync(out), false);
  assert.deepEqual(fs.readFileSync(file('deals')), original);
});

test('public evidence survives a cached run, expires, and never creates an offer by itself', async t => {
  const { params, out } = fixture(t);
  let requests = 0;
  const fetchImpl = async endpoint => {
    requests++;
    assert.equal(endpoint.pathname, '/oembed');
    return Response.json({ provider_name: 'TikTok', type: 'video', embed_product_id: id,
      title: text, author_url: 'https://www.tiktok.com/@cafemilano' });
  };
  for (const hours of [0,12,168]) {
    await collectStep({ ...params, fetchImpl, now: new Date(+now + hours*3600000) });
    const report = await reviewStep(params);
    assert.equal(requests, 1);
    assert.equal(report.needsReview, hours === 168 ? 0 : 1);
    assert.equal(report.newCandidates, 0);
    assert.equal(report.status, hours === 0 ? 'degraded' : 'idle');
    assert.equal(fs.existsSync(out), false);
  }
});

test('failed review still persists a provider pause, and corrupted state prevents further requests', async t => {
  const { params, state, file } = fixture(t);
  fs.unlinkSync(file('deal-candidates-index'));
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response(null, { status: 429, headers: { 'Retry-After':'43200' } }); };
  await collectStep({ ...params, fetchImpl });
  await assert.rejects(reviewStep(params));
  const saved = JSON.parse(fs.readFileSync(state));
  assert.ok(saved.holds.embed);
  assert.equal(saved.status,'failed');
  assert.equal((await collectStep({ ...params, fetchImpl })).lanes.embed.status, 'paused');
  fs.writeFileSync(state, 'null');
  await assert.rejects(collectStep({ ...params, fetchImpl }));
  assert.equal(calls, 1);
});

test('workflow isolates credentials, commits only encrypted review state and statistics, uses no browser login', () => {
  const code = fs.readFileSync(new URL('../.github/workflows/tiktok-api.yml', import.meta.url), 'utf8');
  assert.match(code, /cron: '45 5,17 \* \* \*'/);
  assert.doesNotMatch(code, /TIKTOK_(?:USERNAME|PASSWORD|SESSION)|playwright|OPENAI_API_KEY/);
  const [before, collect] = code.split('      - name: Read authorized public TikTok data');
  const [auth, following] = collect.split('      - name: Check public API media');
  const [decoding,rest] = following.split('      - name: Validate dated posts');
  const [review,notify]=rest.split('      - name: Send eligible TikTok reviews');
  assert.doesNotMatch(decoding,/secrets\.|env:/);
  assert.doesNotMatch(auth+review,/SLACK_/);
  assert.match(decoding,/run-tiktok-official.mjs media/);
  assert.match(notify,/run-tiktok-official.mjs slack/);
  assert.deepEqual(notify.match(/secrets\.\w+/g),['secrets.TIKTOK_API_REVIEW_KEY','secrets.SLACK_BOT_TOKEN','secrets.SLACK_CHANNEL_ID']);
  assert.doesNotMatch(before, /secrets\./);
  assert.match(before,/environment: tiktok-official/);
  assert.equal(auth.match(/secrets\.TIKTOK_/g).length,10);
  assert.deepEqual(review.match(/secrets\.\w+/g),['secrets.TIKTOK_API_REVIEW_KEY']);
  assert.doesNotMatch(rest,/deals-pending|upload-artifact/);
  assert.match(rest,/--files source-state\/tiktok-api\.json\s*$/);
});

test('real workflow verifies a Discovery original and preserves the exact Vienna offer deadline',async t=>{
  const {params,out}=fixture(t);
  const caption='Zweiter Kaffee gratis bei Cafe Milano. Kaiserstraße 105, 1070 Wien. Heute von 10 bis 16 Uhr.';
  const fetchImpl = async target=>{
    if(target.pathname.endsWith('/trending_list/')) return Response.json({code:0,data:{list:[
      {hashtag_id:'4321',hashtag_name:'wien',top_country_list:['AT']},
    ]}});
    if(target.pathname.endsWith('/video_list/')) return Response.json({code:0,data:{list:[
      {hashtag_id:'4321',top_video_list:[{video_id:id,share_url:url}]},
    ]}});
    if(target.pathname==='/robots.txt')return new Response('User-agent: *\nAllow: /');
    assert.equal(target.href,url);
    const data={__DEFAULT_SCOPE__:{'webapp.video-detail':{statusCode:0,itemInfo:{itemStruct:{
      id,author:'cafemilano',privateItem:false,desc:caption,createTime:seconds,
    }}}}};
    return new Response('<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">'+JSON.stringify(data)+'</script>',{headers:{'Content-Type':'text/html'}});
  };
  await collectStep({...params,inputs:{discovery:'test-only',advertiserId:'451'},fetchImpl,wait:async()=>{}});
  assert.equal(fs.existsSync(out),false);
  const result=await reviewStep(params);
  assert.equal(result.newCandidates,1);
  const deal=JSON.parse(fs.readFileSync(out)).deals[0];
  assert.equal(deal.validUntil,'2026-11-23');
  assert.equal(deal.expires,'2026-11-23T15:00:00.000Z');
  assert.equal(deal.collectionMode,'official-api');
  assert.equal(deal.approvedAt,undefined);
});
test('review does not promote an offer that expired between collection and handoff',async t=>{
  const {params,out}=fixture(t);
  const fresh = async () => {
    const value = await response().json();
    value.data.videos[0].video_description = text.replace('30.11.2026','23.11.2026');
    return Response.json(value);
  };
  await collectStep({...params,inputs:{display:'test-only'},fetchImpl:fresh});
  const result=await reviewStep({...params,now:new Date('2026-11-23T23:01:00Z')});
  assert.equal(result.newCandidates,0);
  assert.equal(result.counts.rejected,1);
  assert.equal(fs.existsSync(out),false);
});

test('private cloud stores only sealed candidates and resumes the 23 missing originals without re-querying APIs',async t=>{
  const {createHash}=await import('node:crypto');
  const {openReview}=await import('../scraper/tiktok-official-vault.js');
  const {params,state,out}=fixture(t);
  const video=n=>String(BigInt(id)+BigInt(n));
  const link=n=>url.replace(id,video(n));
  const seed={};
  for(let n=0;n<14;n++)seed[createHash('sha256').update(video(n)).digest('hex').slice(0,32)]={at:+now-1000,until:+now+3600000};
  const key='aa'.repeat(32);
  fs.writeFileSync(state,JSON.stringify({version:1,holds:{},checked:{},lastUpdated:now.toISOString()}));
  const inputs={discovery:'test-discovery',advertiserId:'451',key:'test-key',secret:'test-secret'};
  const seen=new Set();
  for(let turn=0;turn<4;turn++){
    const cloud={key,seed:JSON.stringify(seed),resume:turn>0};
    const fetchImpl=async (target,init)=>{
      if(turn>0)assert.equal(target.origin,'https://www.tiktok.com');
      if(target.pathname.endsWith('/trending_list/')) return Response.json({code:0,data:{list:
        ['41','42'].map(hashtag_id=>({hashtag_id,hashtag_name:'wien',top_country_list:['AT']}))}});
      if(target.pathname.endsWith('/video_list/'))return Response.json({code:0,data:{list:['41','42'].map((hashtag_id,k)=>({
        hashtag_id,top_video_list:Array.from({length:20},(_,i)=>({video_id:video(i+k*17),share_url:link(i+k*17)}))
      }))}});
      if(target.pathname.endsWith('/oauth/token/'))return Response.json({access_token:'mock-credential'});
      if(target.pathname.includes('adlib/'))return Response.json({error:{code:'ok'},data:{commercial_contents:[],
        ads:[{ad:{id:'sensitive-id',videos:[{url:'https://example.com/not-an-original'}]}}]}});
      if(target.pathname==='/robots.txt')return new Response('User-agent: *\nAllow: /');
      const currentId=target.pathname.split('/').pop();
      assert.ok(BigInt(currentId)>=BigInt(video(14)));
      assert.ok(!seen.has(currentId));seen.add(currentId);
      assert.equal(init.credentials,'omit');
      const data={__DEFAULT_SCOPE__:{'webapp.video-detail':{statusCode:0,itemInfo:{itemStruct:{
        id:currentId,author:'cafemilano',privateItem:false,desc:currentId===video(14)?text:'Nur Wien',createTime:seconds,
      }}}}};
      return new Response('<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">'+JSON.stringify(data)+'</script>',{headers:{'Content-Type':'text/html'}});
    };
    const plan={...params,now:new Date(+now+turn*60000),inputs,cloud,fetchImpl,wait:async()=>{}};
    const pending=await collectStep(plan);
    assert.ok(pending.vault);
    const report=await reviewStep(plan);
    assert.equal(report.originalBatch.remaining,[16,9,2,0][turn]);
    assert.equal(report.originalBatch.known,turn===0?14:0);
    assert.equal(report.requests.original,[7,7,7,2][turn]);
    assert.equal(report.newCandidates,turn===0?1:0);
    assert.equal(openReview(report.vault,key,report.lastUpdated).deals.length,1);
    assert.equal(fs.existsSync(out),false);
    assert.doesNotMatch(fs.readFileSync(state,'utf8'),/cafemilano|Kaiserstraße|mock-credential|test-secret|sensitive-id|tiktok\.com\/@/);
    assert.deepEqual(fs.readdirSync(params.temp),[]);
  }
  assert.equal(seen.size,23);
  await assert.rejects(collectStep({...params,inputs,cloud:{key:'ab'.repeat(32)},fetchImpl:()=>assert.fail()}),/invalid-tiktok-review/);
  await assert.rejects(collectStep({...params,inputs}),/private-key-required/);
});

test('a mismatched original stays pending alongside verified progress in a private continuation',async t=>{
  const {params,state}=fixture(t);
  const {sealReview,openReview}=await import('../scraper/tiktok-official-vault.js');
  const key='ab'.repeat(32);
  const other=url.replace(id,String(BigInt(id)+1n));
  const queue=[url,other].map(url=>({url,observedAt:+now-1}));
  fs.writeFileSync(state,JSON.stringify({version:1,holds:{},checked:{},privateMode:true,lastUpdated:now.toISOString(),
    vault:sealReview({deals:[],queue},key,now.toISOString())}));
  const plan={...params,cloud:{key,resume:true},wait:async()=>{},fetchImpl:async target=>{
    if(target.pathname==='/robots.txt')return new Response('User-agent: *\nAllow: /');
    const data={ItemModule:{[target.pathname.split('/').pop()]:{id,author:'cafemilano',privateItem:false,desc:'Ausflug in Wien',createTime:seconds}}};
    return new Response('<script id="SIGI_STATE">'+JSON.stringify(data)+'</script>',{headers:{'Content-Type':'text/html'}});
  }};
  await collectStep(plan);
  const report=await reviewStep(plan);
  assert.equal(report.status,'degraded');
  assert.equal(report.originalBatch.inspected,1);
  assert.equal(report.originalBatch.remaining,1);
  assert.equal(report.lanes.original.outcomes.mismatch,1);
  assert.deepEqual(openReview(report.vault,key,report.lastUpdated).queue,[queue[1]]);
});

test('private commercial video to combined evidence to Slack, no private text or signed media leaves state',async t=>{
  const {params,state,out}=fixture(t);
  const channel='C123456789',token='test-credential';
  const cloud={key:'bb'.repeat(32),media:true};
  const inputs={discovery:'test-discovery',advertiserId:'451',key:'test-key',secret:'test-secret'};
  fs.writeFileSync(state,JSON.stringify({version:1,holds:{},checked:{},lastUpdated:now.toISOString()}));
  const fetchImpl=async target=>{
    if(target.pathname.endsWith('/trending_list/'))return Response.json({code:0,data:{list:[]}});
    if(target.pathname.endsWith('/oauth/token/'))return Response.json({access_token:'private-fixture'});
    if(target.pathname.includes('commercial_content'))return Response.json({error:{code:'ok'},data:{commercial_contents:[]}});
    assert.ok(target.searchParams.get('fields').includes('ad.first_shown_date'));
    return Response.json({error:{code:'ok'},data:{ads:[{advertiser:{business_name:'Cafe Milano'},ad:{
      id:'1234567890123456789',first_shown_date:20261122,status:'active',videos:[{url:'https://example.tiktokcdn.com/clip?sign=private'}]}}]}});
  };
  const plan={...params,cloud,inputs,fetchImpl};
  const first=await collectStep(plan);
  assert.equal(first.media.selected,1);
  assert.equal(first.media.status,'pending');
  await mediaStep({...plan,fetchMedia:async()=>({status:'ok',bytes:Buffer.from('fixture')}),
    analyze:async()=>({status:'completed',frames:8,ocr:'Wien. Bis 30.11.2026.',speech:'Zweiter Kaffee gratis. Geheime Testpassage.'})});
  const result=await reviewStep(plan);
  assert.equal(result.newCandidates,1);
  assert.equal(result.media.qualified,1);
  assert.equal(fs.existsSync(out),false);
  assert.deepEqual(fs.readdirSync(params.temp),[]);
  let posts=0;
  const mock=async (target,init)=>{
    if(target.pathname.endsWith('/auth.test'))return Response.json({ok:true,user_id:'UBOT',bot_id:'BBOT'},{headers:{'x-oauth-scopes':'channels:history,chat:write'}});
    if(target.pathname.endsWith('/conversations.history'))return Response.json({ok:true,messages:[],has_more:false});
    assert.equal(target.pathname,'/api/chat.postMessage');
    assert.match(init.body,/Kaffee gratis/);
    assert.doesNotMatch(init.body,/Geheime|tiktokcdn|sign=private/);
    posts++;
    return Response.json({ok:true,ts:'1797277800.000123',channel});
  };
  const send=()=>slackStep({...plan,token,channel,fetchImpl:mock});
  assert.equal((await send()).sent,1);
  await send();
  assert.equal(posts,1);
  assert.doesNotMatch(fs.readFileSync(state,'utf8'),/Kaffee gratis|Geheime|tiktokcdn|sign=private|1797277800|Cafe Milano|test-credential/);
});

test('a malformed commercial response isolates the lane while shared provider holds stop all media',async t=>{
  for (const outcome of ['invalid','hold']) {
    const {params,state}=fixture(t);
    const cloud={key:'bb'.repeat(32),media:true};
    const inputs={discovery:'test-discovery',advertiserId:'451',key:'test-key',secret:'test-secret'};
    fs.writeFileSync(state,JSON.stringify({version:1,holds:{},checked:{},lastUpdated:now.toISOString()}));
    const fetchImpl=async target=>{
      if(target.pathname.endsWith('/trending_list/'))return Response.json({code:0,data:{list:[]}});
      if(target.pathname.endsWith('/oauth/token/'))return Response.json({access_token:'private-fixture'});
      if(target.pathname.includes('commercial_content')){
        if (outcome==='hold') return new Response(null,{status:429,headers:{'Retry-After':'3600'}});
        return Response.json({error:{code:'ok'},data:{commercial_contents:{}}});
      }
      assert.equal(outcome,'invalid');
      return Response.json({error:{code:'ok'},data:{ads:[{advertiser:{business_name:'Cafe Milano'},ad:{
        id:'1234567890123456789',first_shown_date:20261122,status:'active',videos:[{url:'https://example.tiktokcdn.com/clip?sign=private'}]}}]}});
    };
    const plan={...params,cloud,inputs,fetchImpl};
    const first=await collectStep(plan);
    if(outcome==='hold'){
      assert.ok(first.holds.library);
      assert.equal(first.media.selected,0);
      assert.equal(first.media.status,'api-unavailable');
      continue;
    }
    assert.equal(first.lanes.commercial.status,'invalid-data');
    assert.equal(first.media.selected,1);
    assert.equal(first.media.status,'pending');
    await mediaStep({...plan,fetchMedia:async()=>({status:'ok',bytes:Buffer.from('fixture')}),
      analyze:async()=>({status:'completed',frames:8,ocr:'Wien.'})});
    const result=await reviewStep(plan);
    assert.equal(result.status,'degraded');
    assert.equal(result.media.analyzed,1);
    assert.equal(result.newCandidates,0);
  }
});

test('plain Ads 500 preserves only the completed Commercial batch without retrying Ads or publishing private data',async t=>{
  for (const failureAt of [1,2,3,4]) {
    const {params,state,out}=fixture(t);
    const cloud={key:'bb'.repeat(32),media:true};
    const inputs={discovery:'test-discovery',advertiserId:'451',key:'test-key',secret:'test-secret'};
    fs.writeFileSync(state,JSON.stringify({version:1,holds:{},checked:{},lastUpdated:now.toISOString()}));
    let calls=0;
    const fetchImpl=async target=>{
      if(target.pathname.endsWith('/trending_list/'))return Response.json({code:0,data:{list:[]}});
      if(target.pathname.endsWith('/oauth/token/'))return Response.json({access_token:'private-fixture'});
      if(target.pathname.includes('commercial_content'))return Response.json({error:{code:'ok'},data:{commercial_contents:[{
        id:'private-content',create_timestamp:seconds-86400,creator:{username:'cafewien'},
        videos:[{url:'https://example.tiktokcdn.com/creator?sign=private'}],
      }]}});
      assert.ok(target.pathname.endsWith('/ad/query/'));
      if(++calls<failureAt)return Response.json({error:{code:'ok'},data:{
        ads:[{ad:{id:'1234567890123456789',first_shown_date:20261122,status:'active',videos:[{url:'https://example.tiktokcdn.com/ad?sign=private'}]}}],
        has_more:true,search_id:'private-cursor-'+calls}});
      return new Response('private-response',{status:500});
    };
    const plan={...params,cloud,inputs,fetchImpl};
    const first=await collectStep(plan);
    assert.equal(calls,failureAt);
    assert.deepEqual(first.lanes.ads,{status:'http-error',records:0,
      failure:{httpStatus:500,request:calls,stage:failureAt<=2?'query':'continuation',isolated:true}});
    assert.equal(first.lanes.commercial.status,'completed');
    assert.equal(first.media.selected,1);
    assert.equal(first.media.status,'pending');
    const clips=JSON.parse(fs.readFileSync(path.join(params.temp,'tiktok-private-clips.json'))).clips;
    assert.deepEqual(clips.map(c=>c.kind),['commercial']);
    await mediaStep({...plan,fetchMedia:async()=>({status:'ok',bytes:Buffer.from('fixture')}),
      analyze:async()=>({status:'completed',frames:8,ocr:'Wien.'})});
    const result=await reviewStep(plan);
    assert.equal(result.status,'degraded');
    assert.equal(result.media.analyzed,1);
    assert.equal(result.newCandidates,0);
    assert.equal(fs.existsSync(out),false);
    assert.deepEqual(fs.readdirSync(params.temp),[]);
    assert.doesNotMatch(fs.readFileSync(state,'utf8'),/private-(?:response|cursor|content|fixture)|cafewien|tiktokcdn|sign=private/);
  }
});

test('authorization, quota, redirect, challenge and transport failures still block already buffered Commercial media',async t=>{
  for (const [status,headers] of [[401],[403],[429],[500,{'Retry-After':'60'}],[500,{Location:'/login'}],
    [500,{'CF-Mitigated':'challenge'}],[500,{'WWW-Authenticate':'Bearer'}],[503],[0]]) {
    const {params,state}=fixture(t);
    const cloud={key:'bb'.repeat(32),media:true};
    const inputs={discovery:'test-discovery',advertiserId:'451',key:'test-key',secret:'test-secret'};
    fs.writeFileSync(state,JSON.stringify({version:1,holds:{},checked:{},lastUpdated:now.toISOString()}));
    let ads=0;
    const first=await collectStep({...params,cloud,inputs,fetchImpl:async target=>{
      if(target.pathname.endsWith('/trending_list/'))return Response.json({code:0,data:{list:[]}});
      if(target.pathname.endsWith('/oauth/token/'))return Response.json({access_token:'private-fixture'});
      if(target.pathname.includes('commercial_content'))return Response.json({error:{code:'ok'},data:{commercial_contents:[{
        id:'private-content',create_timestamp:seconds-86400,creator:{username:'cafewien'},
        videos:[{url:'https://example.tiktokcdn.com/creator?sign=private'}],
      }]}});
      ads++;
      if(!status)throw Error('private-error');
      return new Response(null,{status,headers});
    }});
    assert.equal(ads,1);
    assert.equal(first.media.available,1);
    assert.equal(first.media.selected,0);
    assert.equal(first.media.status,'api-unavailable');
    assert.equal(first.lanes.ads.failure?.isolated,undefined);
    assert.equal(fs.existsSync(path.join(params.temp,'tiktok-private-clips.json')),false);
  }
});
