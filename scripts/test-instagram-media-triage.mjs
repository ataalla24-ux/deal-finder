import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfig, normalizeGraphMediaItem } from '../scraper/meta-instagram-deals.js';
import { enrichInstagramGraphMedia, mediaContentKey } from '../scraper/instagram-media-evidence.js';
import { assessMediaText } from '../scraper/instagram-media-triage.js';
import { offerRank } from '../scraper/instagram-media-order.js';

const now = new Date('2026-12-17T19:00:00Z');
const config = buildConfig({OPENAI_API_KEY:'fake-for-offline-tests',
  META_INSTAGRAM_MEDIA_OCR_ENABLED:'1',META_INSTAGRAM_MEDIA_LLM_ENABLED:'1',
  META_INSTAGRAM_MEDIA_VISION_ENABLED:'1',META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1',
  META_INSTAGRAM_MEDIA_ADAPTIVE_OCR:'1',META_INSTAGRAM_MEDIA_MAX_POSTS_PER_RUN:'48',
  META_INSTAGRAM_MEDIA_FLEX_POSTS:'12',META_INSTAGRAM_MEDIA_MAX_ASSETS_PER_POST:'4',
  META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_RUN:'1',META_INSTAGRAM_MAX_POST_AGE_WITH_EXPIRY_DAYS:'7'},now);
const caption = 'Blick hinter die Kulissen unserer Küche in Wien. Unser Team zeigt euch die Zubereitung von Pizza und Pasta.';
const holiday = 'Wir gehen in die Winterpause und haben ab Montag geschlossen.';
const entry = (id,text=caption)=>({item:{id:String(id),username:'beispiel',caption:text,
  timestamp:'2026-12-17T11:00:00Z',media_type:'IMAGE',media_url:'https://cdninstagram.com/media/'+id,
  permalink:'https://www.instagram.com/p/Pizza'+id+'/'},
  context:{sourceType:'account',sourceName:'@beispiel',account:{username:'beispiel',category:'food',accountType:'merchant'}}});
const read = (ocrText='Blick hinter die Kulissen unserer Küche und Zubereitung der Pizza in Wien') =>
  ({ocrText,imageCount:1,assetCount:1,availableAssetCount:1,downloadAttempts:1,errors:[],warnings:[]});
const options={prioritizeOffers:true, allowExtra:()=>true,tools:{tesseract:true},analyzeItem:async()=>read(),
  classifyOcr:async()=>({isDeal:false}),evidenceReason:(e,c)=>normalizeGraphMediaItem({...e.item,_mediaEvidence:c},e.context,config,now).rejection};
const run=(entries,overrides={},cfg={})=>enrichInstagramGraphMedia(entries,{...config,...cfg},now,{...options,...overrides});
test('all 1366 saved posts receive a first review even with zero model calls and no media slots',async()=>{
  const backlog=Array.from({length:1366},(_,i)=>entry(i,i===0?holiday:caption));
  backlog[1].item.timestamp='2026-12-01T10:00:00Z';
  backlog[2].mediaRetry={attempts:1,until:'2027-01-01T00:00:00Z'};
  const r=await run([entry('fresh')],{backlog},{mediaMaxPostsPerRun:0,mediaLlmMaxCallsPerRun:0});
  assert.equal(r.report.localReview.screened,1367);
  assert.equal(r.report.localReview.prior,1366);
  assert.equal(r.report.localReview.priorScreened,1366);
  assert.equal(r.report.localReview.closed,1);
  assert.equal(r.report.backlogExpired,1);
  assert.equal(r.report.localReview.remaining.mediaRetry,1);
  assert.equal(r.backlog.length,1365);
  assert.equal(r.report.aiCalls+r.report.downloadAttempts,0);
  assert.equal(r.report.audit.localReviewIds.length,1);
  assert.match(r.report.audit.localReviewIds[0],/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(r.report.localReview),/beispiel|Winterpause|instagram\.com/);
});
test('high value, uncertain and multilingual promotions remain eligible, including OCR-only and negatives with another offer',()=>{
  for (const text of ['1+1','🎁','€ 1','20%','50 Prozent Rabatt','gratis Kaffee','BOGO','kostenlose Pizza',
    'Opening Special','zwei für einen','Açılış indirimi','bedava','besplatno','in omaggio','zum Preis von einem',
    'Free coffee','Döner-Aktion','فعاليات مجانية','Heute nur 1,99','2 für 1,99 €','nur heute','Gutschein','Eröffnung']) {
    for(const result of [assessMediaText(entry(1,holiday+' '+text),null,now),assessMediaText(entry(1),read(text),now)]) {
      assert.ok(!['notice','other-topic','editorial'].includes(result),text);
    }
  }
  assert.ok(offerRank(entry(2,'Pizza Wien holiday opening hours'),null,now)<6);
  assert.ok(offerRank(entry(3,'Pizza Wien grand opening'),null,now)>=8);
});
test('no OCR no negative inference from empty, short or normal merchant content',async()=>{
  const rows=['','Pizza in Wien',caption,'Bitte unsere Öffnungszeiten beachten. Details auf dem zweiten Bild.'].map((x,i)=>entry(i,x));
  const r=await run(rows,{}, {mediaMaxPostsPerRun:0});
  assert.equal(r.report.localReview.closed,0);assert.equal(r.backlog.length,4);
});
test('no early closure from unbound or old evidence, from incomplete galleries, failed analysis or thumbnails',async()=>{
  const stale={...read(),aiPending:true,analyzedAt:'2026-12-15T10:00:00Z'};
  const rows=[entry(1),entry(2),entry(3),entry(4),entry(5)];
  rows[2].item.media_type='VIDEO';
  rows[2].item.thumbnail_url=rows[2].item.media_url;delete rows[2].item.media_url;
  rows[3].item.media_type='CAROUSEL_ALBUM';rows[3].item.children={data:[entry('a').item,entry('b').item]};
  const r=await run(rows,{cache:{1:{...stale,contentKey:mediaContentKey(rows[0].item)},2:{...stale,contentKey:'changed'}},
    analyzeItem:async e=> e.id==='5'?{...read(),errors:['media HTTP 403']}:e.id==='1'||e.id==='2'?read(''):read()},
    {mediaLlmMaxCallsPerRun:0});
  assert.equal(r.report.localReview.closed,0);
  assert.equal(r.backlog.length,5);
});
test('OCR from a complete editorial item frees the only model slot for a real food cue, never supplies positive evidence',async()=>{
  const calls=[];
  const r=await run([entry(1),entry(2)],{analyzeItem:async i=>i.id==='1'?read():read('Heute in Wien 1+1 gratis Pizza bei Abholung'),
    classifyOcr:async x=>{calls.push(x.ocrText);return {isDeal:false};}});
  assert.equal(r.report.localReview.closedAfterOcr,1);
  assert.deepEqual(calls,['Heute in Wien 1+1 gratis Pizza bei Abholung']);
  assert.ok(!r.cache['1'].ai&&!r.cache['1'].aiPending);
  assert.equal(r.report.aiCalls,1);
});
test('first read does not mark a changed original or duplicate source as a completed negative',async()=>{
  const r=await run([entry(1,holiday),entry(1,caption),entry(2,holiday),entry(3,holiday)],
    {cache:{2:{...read(),analyzedAt:now.toISOString(),aiPending:true,contentKey:'different'},
      3:{...read(),analyzedAt:now.toISOString(),aiPending:true,aiFailure:{retryAt:'2026-12-17T22:00:00Z'}}}},
    {mediaMaxPostsPerRun:0});
  assert.equal(r.report.localReview.closed,0);assert.equal(r.backlog.length,3);
  assert.equal(r.cache['3'].aiFailure.retryAt,'2026-12-17T22:00:00Z');
});
test('adaptive local OCR expands past 60 only under the existing 192 attempt envelope and no extra model or graph calls',async()=>{
  let model=0,refresh=0;
  const r=await run(Array.from({length:240},(_,i)=>entry(i)),{analyzeItem:async()=>read('Kaffee 1+1 gratis in Wien'),
    classifyOcr:async()=>{model++;return {isDeal:false};},refreshMediaItem:()=>{refresh++;}});
  assert.equal(model,1);assert.equal(refresh,0);
  assert.ok(r.report.analyzed>100&&r.report.analyzed<=192);
  assert.equal(r.report.downloadAttempts,r.report.analyzed);
  assert.equal(new Set(r.report.audit.analyzedIds).size,r.report.analyzed);
  assert.equal(r.report.localReview.screened,240);
  assert.equal(r.report.localReview.remaining.awaitingModel,r.report.analyzed-1);
});
test('adaptive work stays off for validation, exhausted limits, provider waits and short deadlines',async()=>{
  for(const [opt,cfg] of [[{allowExtra:()=>false},{}],[{deadline:Date.now()+20000},{}],[{},{mediaFlexPosts:0}],
    [{analyzeItem:async()=>({...read(),downloadAttempts:4})},{}],[{analyzeItem:async()=>({...read(),mediaRetryAt:'2026-12-18T21:40:00Z'})},{}]]) {
    const r=await run(Array.from({length:90},(_,i)=>entry(i)),opt,cfg);
    assert.ok(r.report.analyzed<=48);assert.equal(r.report.extraOcr,0);
    assert.ok(r.report.downloadAttempts<=192);assert.ok(r.report.aiCalls<=1);
  }
});

test('private events and noisy image text cannot be mistaken for closures or an editorial',()=>{
  const noisy=read('I re se SA so SS LU YOPP DER Isp Am Da Op bla');
  assert.equal(assessMediaText(entry(1,'Geschlossene Veranstaltungen sind bei uns in der Weihnachtszeit üblich.'),null,now),'media-needed');
  assert.equal(assessMediaText(entry(2,'Kerzenschein, knuspriger Döner, frischer Dürüm. Wir nutzen nur die besten Zutaten aus Wien.'),noisy,now),'uncertain');
});

test('clock times are not discounts while a 2:1 redemption cue is preserved',()=>{
  assert.equal(assessMediaText(entry(1,'Heute sehen wir uns im Café ab 18:30 Uhr!'),null,now),'media-needed');
  assert.match(assessMediaText(entry(2,'2:1 auf Pizza'),null,now),/offer/);
});
