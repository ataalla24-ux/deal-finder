import test from 'node:test';
import assert from 'node:assert/strict';
import {strongOfferGate} from '../scraper/instagram-strong-offer.js';
import {rescueTikTokMediaCandidates} from '../scraper/tiktok-deals-scanner.js';
import {buildConfig} from '../scraper/meta-instagram-deals.js';
import {enrichInstagramGraphMedia} from '../scraper/instagram-media-evidence.js';
import {instagramMediaCoverage} from '../scraper/instagram-media-worker.js';
import {createGraphCheckpoint} from '../scraper/instagram-media-checkpoint.js';

const now = new Date('2026-12-30T18:00:00Z');
const caption = 'Wir wünschen euch ein frohes neues Jahr und einen guten Rutsch mit unserem Team in Wien.';
const ocrText = 'Frohes neues Jahr und einen guten Rutsch';
function photo(i=0) {
  const id = String(1800000000000+i);
  return {
    item:{id,username:'offline',caption,timestamp:'2026-12-30T17:00:00Z',media_type:'IMAGE',
      media_url:'https://cdninstagram.com/media/'+id+'.jpg',permalink:'https://www.instagram.com/p/Wien'+id+'/'},
    context:{sourceType:'account',sourceName:'@offline',account:{username:'offline',accountType:'merchant',category:'food'}},
  };
}
const proof = {ocrText,imageCount:1,videoFrameCount:0,assetCount:1,availableAssetCount:1,
  downloadAttempts:1,errors:[],warnings:[]};

const editorial='Die Wiener Gassen zeigen märchenhafte Farben zwischen bunten Fenstern';
const source=(index=0,text=editorial)=>{
  const row=photo(index);
  row.item.caption=text;
  return row;
};
const negative={isDeal:false,confidence:.99,exclusion:'generic-content',offerText:'',validityText:'',locationText:''};

async function execute(mode,{input=[source()],ocr=editorial,answer=negative,overrides={},runAt=now,byte=1,settings={}}={}) {
  const submitted=[];
  const cfg={...buildConfig({OPENAI_API_KEY:'fake-offline',META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',
    META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1',META_INSTAGRAM_REEL_PREFILTER:'1',
    META_INSTAGRAM_MEDIA_VISION_ENABLED:'1',META_INSTAGRAM_STRONG_OFFER:mode},runAt),
    priorityReelAccounts:new Set(),...settings};
  const media=await enrichInstagramGraphMedia(input,cfg,runAt,{
    tools:{tesseract:true},prioritizeOffers:true,evidenceReason:()=>'no-concrete-offer',
    mediaFetchImpl:async()=>new Response(Uint8Array.of(255,216,byte,255,217),{headers:{'content-type':'image/jpeg'}}),
    execFileImpl:async bin=>{assert.equal(bin,'tesseract');return {stdout:ocr};},
    classifyOcr:async request=>{submitted.push(request);return {...answer};},
    openAiFetchImpl:assert.fail, ...overrides,
  });
  assert.equal(submitted.length,media.report.totalModelCalls ?? media.report.aiCalls);
  return {...media,submitted,config:cfg};
}

const gate=(text,extra={},runAt=now)=>strongOfferGate(source(0,text),{...proof,ocrText:'',...extra},{now:runAt});
const offer='Heute zur Neueröffnung in Wien 1+1 Pizza von 18 bis 20 Uhr';

test('admit original benefits with local evidence including short opening windows and each Vienna district',()=>{
  for (let district=1;district<=23;district++) {
    assert.equal(gate('Heute 1+1 Pizza in '+(1000+10*district)).route,'review');
  }
  for(const [text,reason] of [
    [offer,'bogo'],['Heute 2 für 1 Kaffee in Wien','bogo'],['Heute Gratis Kaffee in Wien','free'],
    ['Wir spendieren dir heute einen Kaffee in Wien','free'],['Heute Kaffee aufs Haus in 1010 Wien','free'],
    ['Heute 30 % Rabatt auf Burger in Wien','discount'],['Heute Pizza zum halben Preis in Wien','discount'],
    ['Heute Krapfen 13 € statt 20 € in Wien','discount'],['Heute 1+1 Pizza bis 20:00 Uhr in Wien','bogo'],
    ['Pizza 1+1 in Wien 📅 30.12 und 31.12','bogo'],['Heute free coffee in Vienna','free'],
    ['1+1 Döner Wien am 30.12','bogo'],['1+1 Döner Wien ⏰ 30.12','bogo'],
  ]) assert.deepEqual(gate(text),{route:'review',reason},text);
  const evening='Heute 1+1 Pizza in Wien. Opening hours 11:00-22:00, kitchen until 21:30';
  assert.equal(gate(evening).route,'review');
  assert.equal(gate(evening,{},new Date('2026-12-30T20:45:00Z')).reason,'expired');
  assert.equal(gate('Heute in 1020 Wien',{ocrText:'Gratis Kaffee'}).route,'review');
  assert.equal(gate('Heute in Wien 1+1 Pizza von 18 bis 20 Uhr',{},new Date('2026-12-30T19:00:00Z')).reason,'expired');
  assert.equal(gate(offer,{},new Date('2026-12-30T23:01:00Z')).reason,'expired');
});

test('missing evidence, conflicting locations and misleading benefits never authorize a model call',()=>{
  for(const text of ['Heute Pizza in Wien','Wien Neueröffnung','Gratis Kaffee in Wien','Heute 1+1 Pizza #Wien',
    'Heute 1+1 Pizza 1240','Heute Gratis Kaffee in Graz #Wien','Gratis Kaffee in Graz und Wien nur heute',
    'Heute gratis Lieferung von Pizza in Wien','Heute 29% Rabatt auf Pizza in Wien',
    'Heute 100% vegan Pizza in Wien','Heute gluten free Pizza in Wien','Heute bis zu 60 % Rabatt auf Pizza Wien',
    'Heute in Wien Kaffee 2 für 1,99 €','Heute Krapfen 19 € statt 20 € in Wien','Heute 1+1 in Wien',
    'Heute Gratis Kaffee in Wien ausverkauft','Heute Gewinnspiel um Gratis Kaffee Wien','Heute keine Gratis Pizza in Wien',
    'Heute Gratis Kaffee in Wien Vorteilsclub','Wien Tagesmenü 9,90 €','Heute in Wien gratis WLAN und Kaffee',
    'Gratis Kaffee am 31.12. in Wien','Heute 1+1 Pizza in Wien ab 21 Uhr','Gestern Gratis Kaffee in Wien',
    'Heute in Wien 1+1 Pizza bis 17 Uhr','Wien Gratis Kaffee nur am 29.12.2026',
    'Heute in Wien Pizza. Gratis!','Heute in Wien 1+1 Pizza nur in Salzburg',
    'Heute 1+1 Pizza in Wien nur für Mitglieder des Vorteilsclubs',
    'Heute in Wien Gratis App für Pizza','Heute in Wien free delivery on Pizza orders',
    'Heute in Wien nur in Frankfurt Gratis Kaffee','Heute in Wien 1+1 € für Pizza',
    'Heute 1+1 Pizza in Wien für das Gewinnspiel','Heute Pizza -5% in Wien']) {
    assert.notEqual(gate(text).route,'review',text);
  }
  for(const time of ['von 9 bis 11 Uhr und von 18 bis 21 Uhr','ab 09:00 und nur bis 11:00 Uhr']) {
    assert.equal(gate('Heute in Wien Gratis Kaffee '+time).route,'defer');
  }
  assert.equal(gate('Nur heute in Wien Pizza',{ocrText:'Gratis'}).route,'defer');
  for(const data of [{truncatedText:true},{errors:['timeout']},{partialOriginal:true},{warnings:['ocr']},
    {awaitingVerification:true},{aiFailure:{needsReceipt:true}}]) assert.equal(gate(offer,data).route,'defer');
  for(const text of ['Heute in Wien','Neueröffnung Wien','Heute 1+1 Pizza','Heute gratis in Wien']) {
    assert.equal(gate(text,{ai:{isDeal:true,offerText:offer}}).route,'defer');
  }
});

test('off, enforced and locally rejected workers have distinct payment and checkpoint outcomes',async()=>{
  const text='Gewinnspiel in Wien. Wir verlosen ein Geschenk für unsere treuen Fans.';
  const base=await execute('off',{input:[source(0,text)]});
  assert.equal(base.submitted.length,1);
  assert.equal(base.report.strongOffer,undefined);
  let state;
  const checkpoint=createGraphCheckpoint({now,save:value=>{state=structuredClone(value);},owner:'offline'});
  checkpoint.intake([source(0,text)]);
  checkpoint.beforeModel=assert.fail;
  const result=await execute('enforce',{input:[source(0,text)],overrides:{checkpoint}});
  const id=source().item.id;
  assert.equal(result.submitted.length,0);
  assert.equal(result.report.strongOffer.reject,1);
  assert.equal(result.cache[id].localDecision,'strong-offer-v1');
  assert.equal(result.cache[id].aiPending,undefined);
  assert.equal(result.cache[id].ai,undefined);
  assert.equal(result.backlog.length,0);
  const coverage=instagramMediaCoverage({previous:{mediaBacklog:[source(0,text)]},activeBacklog:[source(0,text)],
    media:result,report:{generatedAt:now.toISOString()},config:result.config});
  assert.equal(coverage.freshDecisions,1);
  checkpoint.resolve(result,result.entries.map(entry=>({entry,outcome:{deal:null,rejection:'no-concrete-offer'}})),new Map());
  assert.equal(state.queue.length+state.outbox.length,0);
  assert.equal(Object.values(state.decisions)[0].reason,'local-evidence');
  assert.equal(state.inFlight,null);
  assert.equal((await execute('off',{input:[source(0,text)],overrides:{cache:result.cache}})).submitted.length,1);
});

test('uncertain posts stay in the local queue without a model reservation, then recheck on time or change',async()=>{
  let state;
  const checkpoint=createGraphCheckpoint({now,save:value=>{state=structuredClone(value);},owner:'offline'});
  checkpoint.intake([source()]);
  checkpoint.beforeModel=assert.fail;
  const result=await execute('enforce',{overrides:{checkpoint}});
  const id=source().item.id;
  assert.equal(result.submitted.length,0);
  assert.equal(result.report.strongOffer.defer,1);
  assert.equal(result.cache[id].reviewGap,'local-recheck');
  assert.equal(result.cache[id].aiPending,undefined);
  assert.equal(result.backlog.length,1);
  checkpoint.resolve(result,result.entries.map(entry=>({entry,outcome:{deal:null,rejection:'no-concrete-offer'}})),new Map());
  assert.equal(state.queue.length,1);
  assert.equal(state.queue[0].reason,'local-recheck');
  assert.equal(state.inFlight,null);
  const held=await execute('enforce',{overrides:{cache:result.cache,mediaFetchImpl:assert.fail}});
  assert.equal(held.report.analyzed,0);
  assert.equal(held.backlog.length,1);
  const changed=await execute('enforce',{input:[source(0,offer)],overrides:{cache:result.cache}});
  assert.equal(changed.submitted.length,1);
  const next=await execute('enforce',{runAt:new Date(+now+6*3600000),ocr:'Heute 1+1 Pizza in Wien',
    overrides:{cache:result.cache}});
  assert.equal(next.report.analyzed,1);
  assert.equal(next.submitted.length,0,'the original was posted yesterday');
});

test('one API request per post, paid receipts and candidate protection remain intact',async()=>{
  const other=source(1,offer);
  other.item.permalink=source().item.permalink+'?utm_source=duplicate';
  const checked=await execute('enforce',{input:[source(0,offer),source(0,offer),other]});
  assert.equal(checked.submitted.length,1);
  assert.equal(checked.report.strongOffer.byReason.duplicate,1);
  const replay=await execute('enforce',{input:[source(0,offer)],overrides:{cache:checked.cache}});
  assert.equal(replay.submitted.length,0);
  const checkpoint=createGraphCheckpoint({now,save:()=>{},owner:'offline'});
  const row=source(2,'Gewinnspiel in Wien');
  checkpoint.intake([row]);
  checkpoint.protectsCandidate=()=>true;
  const held=await execute('enforce',{input:[row],overrides:{checkpoint}});
  assert.equal(held.backlog.length,1);
  assert.equal(held.report.strongOffer.byReason.protected,1);
  assert.equal(held.submitted.length,0);
  const resolved=await execute('enforce',{input:[source(3,offer)],overrides:{shouldAnalyzeEntry:()=>false,mediaFetchImpl:assert.fail}});
  assert.equal(resolved.submitted.length,0);
});

test('TikTok media uses the same admission policy on the optional rescue path',async()=>{
  const url='https://www.tiktok.com/@visual.cafe.wien/video/7678002441849425190';
  const data={title:'Unser neuer Wochenplan',description:'Unser neuer Wochenplan',accountHandle:'visual.cafe.wien',
    bodyText:'Unser neuer Wochenplan',timeDateTime:photo().item.timestamp,mediaType:'VIDEO',
    mediaUrl:'https://cdn.example/cafe.mp4',thumbnailUrl:'https://cdn.example/cafe.jpg'};
  for (const [text,mode,expected] of [
    ['10% Rabatt auf Pizza in Wien heute','off',1],
    ['10% Rabatt auf Pizza in Wien heute','enforce',0],
    ['Gratis Kaffee in Wien heute','enforce',1],
    ['Gratis Kaffee in Wien','enforce',0],
  ]) {
    let calls=0;
    const candidate={url,data,initial:{reason:'kein starkes Gratis-/Deal-Signal'}};
    const result=await rescueTikTokMediaCandidates([candidate,candidate],{
      now,env:{OPENAI_API_KEY:'fake-offline',TIKTOK_STRONG_OFFER:mode},
      mediaTools:{tesseract:true,ffmpeg:true,ffprobe:true},openAiFetchImpl:assert.fail,
      analyzeMediaItem:async()=>({...proof,ocrText:text,videoFrameCount:1,visionImages:['data:image/jpeg;base64,AQID']}),
      classifyMedia:async()=>{calls++;return negative;},
    });
    assert.equal(result.report.analyzed,1,text);
    assert.equal(calls,expected,text);
    assert.equal(result.report.aiCalls,expected);
    assert.equal(result.deals.length,0);
  }
});

test('rollback also invalidates a local exclusion and a held result in bounded lanes',async()=>{
  for (const caption of ['Gewinnspiel Wien. Wir verlosen ein Geschenk für unsere treuen Fans.',editorial]) {
    const run=(mode,cache)=>execute(mode,{input:[source(0,caption)],ocr:'Kaffee Restaurant Wien',
      settings:{mediaProcessAll:false,mediaLlmMaxCallsPerRun:2},overrides:{cache}});
    const enabled=await run('enforce',{});
    assert.equal(enabled.report.strongOffer.reject+enabled.report.strongOffer.defer,1);
    assert.equal(enabled.submitted.length,0);
    const disabled=await run('off',enabled.cache);
    assert.equal(disabled.submitted.length,1);
  }
});

test('a short opening becomes eligible during the OCR cooldown, only after fresh verification',async()=>{
  const text='Heute zur Neueröffnung in Wien gratis Pizza von 19:05 bis 19:10 Uhr';
  const base=await execute('enforce',{input:[source(0,text)]});
  assert.equal(base.submitted.length,0);
  assert.equal(base.report.strongOffer.byReason.upcoming,1);
  const due=await execute('enforce',{input:[source(0,text)],runAt:new Date(+now+6*60000),
    overrides:{cache:base.cache}});
  assert.equal(due.report.analyzed,1);
  assert.equal(due.submitted.length,1);
  const gone=await execute('enforce',{input:[source(0,text)],runAt:new Date(+now+17*60000),
    overrides:{cache:base.cache}});
  assert.equal(gone.submitted.length,0);
  assert.equal(gone.report.strongOffer.byReason.expired,1);
});
