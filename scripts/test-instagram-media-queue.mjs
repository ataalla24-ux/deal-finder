import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfig, loadAccountCatalog, normalizeGraphMediaItem, retainMetaOutbox } from '../scraper/meta-instagram-deals.js';
import { enrichInstagramGraphMedia, mediaContentKey } from '../scraper/instagram-media-evidence.js';
import { normalizeDeal } from '../scraper/slack-notify.js';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';
import { canExtendMediaRun } from '../scraper/instagram-media-order.js';

const now = new Date('2026-12-17T15:00:00.000Z');
const next = new Date(+now+3600000);
const tools = { tesseract:true, ffmpeg:false, ffprobe:false };
const base = buildConfig({OPENAI_API_KEY:'test-only', META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_RUN:'1',
  META_INSTAGRAM_MEDIA_MAX_POSTS_PER_RUN:'48',META_INSTAGRAM_MEDIA_FLEX_POSTS:'12',
  META_INSTAGRAM_MEDIA_MAX_ASSETS_PER_POST:'4'},now);
const input = (id,caption='Unser Kaffee in Wien') => ({item:{
  id:String(id), username:'testcafe', timestamp:'2026-12-17T12:00:00Z', caption,
  media_type:'IMAGE',media_url:'https://cdninstagram.com/media/'+id+'?sig=1',
  permalink:'https://www.instagram.com/p/TestCafe'+id+'/'},
  context:{sourceType:'account',sourceName:'@testcafe',account:{username:'testcafe',category:'food',accountType:'merchant'}}});
const ai = { isDeal:true, exclusion:'none',confidence:.98,offerText:'Zweiter Kaffee gratis',locationText:'Wien',validityText:'' };
const evidence = (ocrText, extra={})=>({ocrText, imageCount:1, downloadAttempts:1, errors:[], warnings:[],
  visionImages:['data:image/jpeg;base64,AQID'],...extra});
const opts = {tools,prioritizeOffers:true,allowExtra:()=>true,analyzeItem:async()=>evidence('Unsere Tasse Kaffee wartet auf dich'),
  classifyOcr:async()=>({isDeal:false})};
const run = (entries,config={},options={},when=now)=>enrichInstagramGraphMedia(entries,{...base,...config},when,{...opts,...options});
test('late concrete 1+1 evidence gets the one available model slot without losing earlier OCR',async()=>{
  let calls=[];
  const r=await run([input('a'),input('b')],{},{
    analyzeItem:async item=>evidence(item.id==='b'?'Kebap 1+1 gratis in Wien':'Unser Team freut sich auf euch'),
    classifyOcr:async ({ocrText})=>{calls.push(ocrText);return ai;}});
  assert.deepEqual(calls,['Kebap 1+1 gratis in Wien']);
  assert.equal(r.cache.a.aiPending,true);assert.equal(r.report.offerPromotions,1);
  assert.equal(r.report.audit.aiCallIds.length,1);assert.equal(r.report.audit.analyzedIds.length,2);
  assert.ok(r.report.audit.analyzedIds.every(s=>/^[a-f0-9]{64}$/.test(s)));
  assert.equal(r.backlog.length,1);
});
test('extra OCR uses remaining time only, no Graph refresh or extra AI even when twelve spots are free',async()=>{
  const make=()=>Array.from({length:90},(_,i)=>input(i));
  for (const [extra,deadline,allowExtra,expected] of [[12,60000,true,60],[12,40000,true,48],[12,60000,false,48],[0,60000,true,48]]) {
    let calls=0;
    const r=await run(make(),{mediaFlexPosts:extra},{
      deadline:Date.now()+deadline,allowExtra:()=>allowExtra,refreshMediaItem:()=>assert.fail(),
      classifyOcr:async()=>{calls++;return ai;}});
    assert.equal(r.report.analyzed,expected);assert.equal(r.report.selected,expected);
    assert.equal(r.report.extraOcr,expected-48);assert.equal(calls,1);
    assert.equal(new Set(r.report.audit.analyzedIds).size,expected);
  }
  const r=await run(make(),{}, { analyzeItem:async()=>evidence('Unser Team freut sich auf euch',{downloadAttempts:4}) });
  assert.equal(r.report.extraOcr,0);
  assert.equal(canExtendMediaRun({config:base,report:{...r.report,providerPaused:true},deadline:100000,now:0,maxAttempts:1,allowExtra:()=>true}),false);
});
test('a later run reads the same bytes before reusing a decision and never extends its clock',async()=>{
  let fetched=0, aiCalls=0, ocr=0,byte=1;
  const scan=(cache,sig,at=next,changes={},config={})=>{
    const row=input(77);Object.assign(row.item,changes,{media_url:'https://cdninstagram.com/media/77?sig='+sig});
    return run([row],config,{cache, analyzeItem:undefined,mediaFetchImpl:async()=>{
      fetched++;return new Response(Uint8Array.of(255,216,byte,255,217),{headers:{'content-type':'image/jpeg'}});},
      execFileImpl:async command=>{assert.equal(command,'tesseract');ocr++;return {stdout:'Zweiter Kaffee gratis in Wien'};},
      classifyOcr:async()=>{aiCalls++;return ai;}},at);
  };
  const first=await scan({},1,now);
  const held=await scan(first.cache,2,next,{}, {mediaMaxPostsPerRun:0});
  assert.equal(held.entries[0].item._mediaEvidence,undefined);
  assert.ok(held.cache[77].awaitingVerification);assert.equal(held.backlog.length,1);
  const second=await scan(held.cache,3);
  assert.deepEqual([fetched,ocr,aiCalls],[2,1,1]);
  assert.equal(second.report.contentReused,1);assert.equal(second.report.aiCalls,0);
  assert.equal(second.cache[77].analyzedAt,now.toISOString());
  assert.equal(second.cache[77].ocrAnalyzedAt,now.toISOString());
  assert.equal(second.cache[77].contentKey,mediaContentKey(second.entries[0].item));
  const other=await scan(first.cache,1,next,{permalink:'https://www.instagram.com/p/OtherPost123/'});
  assert.equal(other.report.aiCalls,1);
  const changed=await scan(first.cache,1,next,{}, {mediaLlmModel:'another-test-model'});
  assert.equal(changed.report.aiCalls,1);
  byte=2;const different=await scan(second.cache,4);
  assert.equal(different.report.aiCalls,1);assert.equal(different.report.contentReused,0);
  byte=1;const old=await scan(first.cache,5,new Date(+now+86400001));
  assert.equal(old.report.aiCalls,1);
});
test('signed URL changes respect prior model holds even across idle runs',async()=>{
  const row=input(71); const failure={retryAt:new Date(+now+7200000).toISOString(),haltBatch:true,message:'held'};
  const cached={analyzedAt:now.toISOString(),contentKey:mediaContentKey(row.item),aiError:'held',aiFailure:failure};
  row.item.media_url+='2';
  const idle=await run([row],{}, {cache:{71:cached},analyzeItem:()=>assert.fail()},next);
  assert.deepEqual(idle.cache[71].aiFailure,failure);assert.equal(idle.report.aiCalls,0);
  const again=await run([input(72)],{}, {cache:idle.cache,backlog:idle.backlog,classifyOcr:()=>assert.fail()},next);
  assert.equal(again.report.aiCalls,0);assert.equal(again.report.aiCircuit.retryAt,failure.retryAt);
});
test('retry hold survives a new URL and a repeated current scan without blocking unrelated work',async()=>{
  const hold=new Date(+now+12*3600000).toISOString();
  const first=await run([input(40)],{}, {analyzeItem:async()=>({errors:['media HTTP 429'],mediaRetryAt:hold})});
  const rotated=input(40);rotated.item.media_url+='2';
  let calls=[];
  const r=await run([rotated,input(41)],{}, {backlog:first.backlog,cache:first.cache,
    analyzeItem:async item=>{calls.push(item.id);return evidence('Kaffee für zwei heute in Wien');}},next);
  assert.deepEqual(calls,['41']);assert.equal(r.report.audit.retryDeferred,1);
  assert.equal(r.backlog.find(x=>x.item.id==='40').mediaRetry.until,hold);
});
test('concrete introductory offers pass normal gates while ordinary prices and exclusions do not',()=>{
  function check(text){
    const row=input(42,text);return normalizeGraphMediaItem(row.item,row.context,base,now);
  }
  for(const [text,type] of [
    ['Gratiskaffee zur Eröffnung in Wien','gratis'],['Gratis Kaffee in Wien','gratis'],
    ['Döner 1,- € in Wien','rabatt'],['Kebap für einen Euro in Wien','rabatt'],
    ['Kebap für 1 € in Wien','rabatt'],['2 für 1 auf Kaffee in Wien','bogo'],
    ['Zwei Döner zum Preis von einem in Wien','bogo'],['1+1 auf Pizza in Wien','bogo'],
    ['Get two coffees to go for the price of one in Vienna','bogo']]){
    assert.equal(check(text).deal?.type,type,text);
  }
  for (const text of ['Gewinne Gratiskaffee in Wien','Kein Gratiskaffee in Wien','Gratiskaffee nur in Graz',
    'Gratiskaffee und Bier in Wien','Gratiskaffee am 01.11.2026 in Wien','Döner 1,- € pro 100 g in Wien',
    'Kebap 1,- € Aufpreis in Wien','Kebap ab 1,- € in Wien','Kebap für einen Euro extra in Wien',
    'Döner 11,- € in Wien','Döner 1,90 € Aufpreis in Wien', 'Döner 1,- €',
    'No two coffees for the price of one in Vienna', 'Win two coffees for the price of one in Vienna',
    'Pizza in 26 cm zum Preis der 33er in Wien','Pizza in 33 cm zum Preis der 33er in Wien']) {
    assert.equal(check(text).deal,null,text);
  }
});
test('GOTA requires the merchant location and freshness, Da Luigi preserves restrictions and exact period',async()=>{
  const row=input(52,'Tell us the secret word at the counter and get two coffees to go for the price of one at GOTA!');
  row.item.username='gotacoffeevienna'; row.context.sourceName='@gotacoffeevienna';
  const merchant=loadAccountCatalog(base).find(a=>a.username===row.item.username);
  assert.equal(merchant.verifiedVienna,true);
  assert.equal(normalizeGraphMediaItem(row.item,row.context,base,now).deal,null);
  row.context.account=merchant;
  const gota=normalizeGraphMediaItem(row.item,row.context,base,now);
  assert.equal(gota.deal?.type,'bogo'); assert.match(gota.deal.title,/Lösungswort/);
  assert.equal(normalizeGraphMediaItem(row.item,row.context,base,new Date(+now+4*86400000)).deal,null);
  const p=input(53,'Jede Pizza in 33 cm zum Preis der 26er. Nur bei Abholung. Von 7.Dezember bis 29. Jänner, Montag bis Donnerstag. Liechtensteinstraße 8, 1090 Wien');
  const offer=normalizeGraphMediaItem(p.item,p.context,base,now).deal;
  assert.match(offer.title,/33 cm.*26 cm.*Abholung/);
  assert.match(offer.description,/Montag bis Donnerstag/);
  assert.ok(offer.validUntil.startsWith('2027-01-29'));
  const checkCard=async (card,at=now)=>{
    const result = await validateDealsForSlack([normalizeDeal(card,'meta-instagram')], {
      now:at,inspectDealUrlHealth:async url=>({ok:true,status:200,finalUrl:url,contentHints:{}})});
    return result;
  };
  // The actual shortcodes also encode the original publication timestamp.
  const gotaAt = new Date('2026-12-13T11:01:13Z');
  const g=normalizeGraphMediaItem({ ...row.item, id:'17980818243168252',
    permalink:'https://www.instagram.com/p/Dg4Zqq3Deld/',timestamp:'2026-12-13T08:01:13Z' },row.context,base,gotaAt);
  const pizza=normalizeGraphMediaItem({ ...p.item, id:'17971980297233407', username:'da_luigi_wienn',
    permalink:'https://www.instagram.com/p/Dg-je5Wg8zB/', timestamp:'2026-12-15T17:22:20Z' },
    {...p.context,sourceName:'@da_luigi_wienn',account:{...p.context.account,username:'da_luigi_wienn'}},base,now);
  for (const [candidate,at] of [[g.deal,gotaAt],[pizza.deal,now]]) {
    const out=await checkCard(candidate,at);
    assert.equal(out.allowedDeals.length,1,JSON.stringify(out.report.blocked?.[0]?.reasons));
  }
  assert.equal((await checkCard(g.deal,now)).allowedDeals.length,0);
  assert.match(pizza.deal.title,/Mo–Do/);
  const old = {...pizza.deal, title:pizza.deal.title.replace('Pizza-Aktion – ','Pizza mit ')};
  assert.deepEqual(retainMetaOutbox([], [old], now),[pizza.deal]);
  for (const untouched of [{...old,title:'Manuell bearbeitet'}, {...old,pipelineLifecycle:{...old.pipelineLifecycle,manualDecision:'approved'}},
    {...old,caption:'Geänderte Bedingungen'}, {...old,pipelineLifecycle:{...old.pipelineLifecycle,slackSentAt:now.toISOString()}}]) {
    assert.deepEqual(retainMetaOutbox([], [untouched], now),[untouched]);
  }
  const gift=normalizeGraphMediaItem(input('gift','Heute Gratiskaffee. In Wien.').item,p.context,base,now);
  assert.match(gift.deal.title,/Gratis Kaffee/);
});
