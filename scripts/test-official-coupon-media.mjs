import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  allowedCouponAsset,discoverCouponMedia,fetchCouponAsset,parsePdfImageList,
  couponCardOffer,extractCouponMediaOffers,readCouponAsset,
} from '../scraper/official-coupon-media.js';
import {POWER_FOOD_SOURCES,isAllowedFoodUrl} from '../scraper/power-food-sources.js';
import {verifyOfficialFoodDeal} from '../scraper/power-food-verification.js';
import {crawlFoodSource} from '../scraper/power-food-crawler.js';
import {runScheduledPowerSource} from '../scraper/power-source-scheduling.js';
import {inspectCouponTools,inspectCouponRuntime} from './coupon-tools-preflight.mjs';
import {applyCardEditorial} from '../scraper/deal-card-editor.js';
import {publicationTitleIssue} from '../scraper/offer-title-utils.js';
import {advanceDealLifecycle} from '../scraper/deal-lifecycle.js';
import {reviewedRestaurantCards, allowedRestaurantCouponAsset} from '../scraper/reviewed-restaurant-coupons.js';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
const source = POWER_FOOD_SOURCES.find(s=>s.name==='NORDSEE');
const now = new Date('2026-10-23T12:00:00Z');
const url = source.url+'/pdf';
const image = 'https://www.nordsee.com/assets/img/console/appUser/news/1496_view_at.jpg';
const html = `<a href="${url}">Gutscheine</a>`;
const card = {index:0,footer:'2 Alaska-Seelachsfilets\ngebacken & Beilage\nGültig bis 30.11.2026 in allen teilnehmenden\nRestaurants in Österreich. Nicht gültig an\nAutobahnraststätten. Serviervorschlag',benefit:'1+1\nGRATIS',discount:'50%',side:''};
const data = Buffer.from('%PDF-fixture');
card.sha256 = crypto.createHash('sha256').update('unchanged coupon pixels').digest('hex');
const asset = {kind:'pdf',url,sha256:crypto.createHash('sha256').update(data).digest('hex')};
const mocks = {fetchAsset:async()=>data,readAsset:async()=>[card]};
const restaurantDocument = JSON.parse(fs.readFileSync(new URL('../reviews/restaurant-coupon-documents.json', import.meta.url))).documents[0];
const restaurantSource = POWER_FOOD_SOURCES.find(s=>s.name==='Mömax Restaurant');
const restaurantAsset = {kind:'pdf',format:'reviewed-restaurant-v1',url:restaurantDocument.url,sha256:restaurantDocument.sha256};
const restaurantHtml = `<a href="${restaurantAsset.url}">Exklusive Angebote des Monats</a>`;
const nordseeCapture = JSON.parse(fs.readFileSync(new URL('./fixtures/nordsee-coupon-ocr-20261113.json', import.meta.url)));
const nordseeReview = JSON.parse(fs.readFileSync(new URL('../reviews/nordsee-coupon-cards-20261113.json', import.meta.url)));

test('coupon preflight retries only transient local probes and never accepts a failed language listing',()=>{
  const runs=[];
  const result=inspectCouponTools((cmd,args)=>{
    runs.push(cmd);
    if(cmd==='pdfimages' && runs.filter(c=>c===cmd).length===1) return {status:null,error:{code:'ETIMEDOUT'}};
    if(cmd==='tesseract' && args.includes('--list-langs')) return {status:1,stdout:'deu\neng\n'};
    return {status:0};
  },{retryProbe:true});
  assert.equal(result.available,false);
  assert.equal(runs.filter(c=>c==='pdfimages').length,2);
  assert.equal(runs.filter(c=>c==='ffmpeg').length,1);
  assert.deepEqual(result.packages,['tesseract-ocr-deu','tesseract-ocr-eng']);
});

test('coupon preflight exercises PDF conversion and both OCR data files, and fails closed on bad output', t=>{
  const outputs = {pdfinfo:'Pages: 1',pdfimages:'page num',pdftotext:'Gratis Kaffee',pdftoppm:'PNG',
    ffprobe:'720x280', ffmpeg:'gray',tesseract:'Kaffee Coffee'};
  const probe = failure=>inspectCouponRuntime((cmd,args,options)=>{
    if(args.includes('--list-langs')) return {status:0,stderr:'deu\neng\n'};
    if(!options.input) return {status:0};
    assert.ok(options.timeout<=8000);
    if(cmd.startsWith('pdf')) assert.ok(String(options.input).startsWith('%PDF-'));
    return {status:0,stdout:(failure===cmd || args.includes(failure))?'wrong-data':outputs[cmd]};
  });
  assert.equal(probe('eng').stage,'tesseract');
  assert.equal(probe('deu').available,false);
  assert.equal(probe('pdftotext').stage,'pdftotext');
  assert.equal(probe('none').available,true);
  assert.equal(inspectCouponRuntime(()=>({status:1})).stage,'packages');
  if(!inspectCouponTools().available && process.env.REQUIRE_COUPON_PIXEL_TEST!=='1') return t.diagnostic('Native OCR unavailable, simulated stages tested');
  const result=inspectCouponRuntime();
  assert.ok(result.available,result.stage);
});

test('local runner outage costs no merchant requests or extra backoff and never shortens a merchant pause',async()=>{
  const at=new Date('2026-12-29T10:00:00Z');
  const unavailable={available:false,stage:'tesseract',missing:'untrusted tesseract-ocr-deu'};
  const never=()=>assert.fail('no merchant request');
  let state={sources:[]};
  for(let i=0;i<3;i++) {
    const row=await runScheduledPowerSource(source,state,never,new Date(+at+i*3600000),unavailable);
    assert.equal(row.status,'deferred');
    assert.equal(row.cooldown,null);
    assert.equal(row.operationalStatus,'coupon-tools-unavailable');
    assert.deepEqual(row.localTools,{stage:'tesseract',retryOnNextEligibleRun:true,missingPackages:['tesseract-ocr-deu']});
    state={sources:[row]};
  }
  const recovered=new Date(+at+3*3600000);
  const fail=async()=>({source:source.name,url:source.url,status:'error',error:'timeout'});
  const result=await runScheduledPowerSource(source,state,fail,recovered,{available:true});
  assert.equal(result.cooldown.consecutiveFailures,1);
  const legacy={...result,cooldown:{...result.cooldown,lastError:'coupon-tools-unavailable',consecutiveFailures:3}};
  const afterLegacy=await runScheduledPowerSource(source,{sources:[legacy]},fail,new Date(result.cooldown.nextRetryAt));
  assert.equal(afterLegacy.cooldown.consecutiveFailures,1);
  const blocked=await runScheduledPowerSource(source,{},async()=>({...await fail(),error:'HTTP 429',retryAt:'2027-01-02T00:00:00Z'}),at);
  const held=await runScheduledPowerSource(source,{sources:[blocked]},never,recovered,unavailable);
  assert.deepEqual(held.cooldown,blocked.cooldown);
  assert.equal(held.cooldown.nextRetryAt,'2027-01-02T00:00:00.000Z');
  const stale=await runScheduledPowerSource(source,{sources:[held]},never,new Date(held.cooldown.nextRetryAt),unavailable);
  assert.deepEqual(stale.cooldown,blocked.cooldown);
});

test('missing coupon tools defer before download, then retry the PDF once at the next permitted Power slot', async()=>{
  const before=process.env.COUPON_TOOLS_AVAILABLE, missing=process.env.COUPON_TOOLS_MISSING;
  const at=new Date('2026-10-24T10:00:00Z');
  let downloads=0;
  const fetchAsset=async asset=>{assert.equal(asset.url,url);downloads++;return data;};
  const collect=(configured,tools)=>crawlFoodSource(configured,{now:at,
    fetchPage:async()=>({html,finalUrl:source.url}),couponMedia:{fetchAsset,...(tools?{readAsset:mocks.readAsset}:{})}});
  try {
    process.env.COUPON_TOOLS_AVAILABLE='0';
    process.env.COUPON_TOOLS_MISSING='poppler-utils unknown-value';
    const previous=await runScheduledPowerSource(source,{},cfg=>collect(cfg,false),at);
    assert.equal(downloads,0);
    const deferred=previous.pages[0].media[0];
    assert.equal(deferred.status,'deferred');
    assert.equal(deferred.retryOnNextEligibleRun,true);
    assert.deepEqual(deferred.missingPackages,['poppler-utils']);
    assert.equal(previous.cooldown.lastError,'coupon-tools-unavailable');
    const next=new Date(previous.cooldown.nextRetryAt);
    assert.equal(+next-+at,6*3600000);
    process.env.COUPON_TOOLS_AVAILABLE='1';
    const paused=await runScheduledPowerSource(source,{sources:[previous]},()=>assert.fail('paused'),new Date(+next-1));
    assert.equal(paused.cooldown.nextRetryAt,next.toISOString());
    const retry=await runScheduledPowerSource(source,{sources:[paused]},cfg=>collect(cfg,true),next);
    assert.equal(downloads,1);
    assert.equal(retry.rows.length,1);
    assert.equal(retry.rows[0].reviewRequired,true);
    assert.equal(retry.cooldown,null);
  } finally {
    if(before===undefined) delete process.env.COUPON_TOOLS_AVAILABLE; else process.env.COUPON_TOOLS_AVAILABLE=before;
    if(missing===undefined) delete process.env.COUPON_TOOLS_MISSING; else process.env.COUPON_TOOLS_MISSING=missing;
  }
});

test('successful OCR on reviewed Fish & Chips keeps exact claims and Slack review, and rejects disagreements',()=>{
  const when=new Date('2026-12-16T18:26:10.529Z');
  const review=JSON.parse(fs.readFileSync(new URL('../reviews/nordsee-coupon-cards-20261216.json',import.meta.url)));
  const c={...review.cards.find(c=>c.index===10),sha256:'2e440737058e70237b98464eaadbea7ad1cec93b9451be51c8b815c6dad27791',
    discount:'MEHR ALS\n\n22%\n\nRABATT',benefit:'nur\n49\n10,”',side:'a 7'};
  const raw=couponCardOffer({...c,pixelSha256:undefined},asset,source,when).deal;
  const checked=couponCardOffer(c,asset,source,when).deal;
  assert.equal(raw.evidence.extractionMethod,'official-coupon-local-ocr');
  assert.equal(checked.evidence.extractionMethod,'official-reviewed-coupon-card');
  assert.equal(checked.id,raw.id);
  assert.equal(checked.evidence.contentHash,raw.evidence.contentHash);
  assert.equal(checked.evidence.media.ocr.discount,c.discount);
  assert.equal(checked.reviewRequired,true);
  assert.equal(couponCardOffer({...c,index:9},asset,source,when).deal.evidence.extractionMethod,'official-coupon-local-ocr');
  assert.equal(couponCardOffer({...c,discount:'MEHR ALS 32% RABATT'},asset,source,when).reason,'coupon-review-content-mismatch');
  assert.equal(couponCardOffer({...c,footer:c.footer.replace('05.01.','06.01.')},asset,source,when).reason,'coupon-review-content-mismatch');
});

const fakeCouponCommand = (command,args) => ({stdout:command==='ffprobe'
  ? JSON.stringify({streams:[{width:800,height:740}]})
  : command==='ffmpeg' && args.includes('rawvideo') ? Buffer.alloc(800*740*3)
    : command==='tesseract' ? 'readable text' : ''});
async function readWithFakeCommands(asset, bytes, options) {
  assert.equal(typeof options.execute, 'function');
  const previous = process.env.COUPON_TOOLS_AVAILABLE;
  process.env.COUPON_TOOLS_AVAILABLE = '1';
  try {
    return await readCouponAsset(asset, bytes, options);
  } finally {
    if (previous === undefined) delete process.env.COUPON_TOOLS_AVAILABLE;
    else process.env.COUPON_TOOLS_AVAILABLE = previous;
  }
}
test('coupon deadline expires before the first subprocess without starting any tool',async()=>{
  let ticks=0,calls=0;
  await assert.rejects(readWithFakeCommands({kind:'image'},data,{now:()=>ticks++?180000:0,
    execute:async()=>{calls++;return {stdout:''};}}),/coupon-ocr-total-time-limit/);
  assert.equal(calls,0);
});
test('a late probe cannot start a new full-image hash phase',async()=>{
  let clock=0;const calls=[];
  await assert.rejects(readWithFakeCommands({kind:'image'},data,{now:()=>clock,
    execute:async(command,args,options)=>{calls.push({command,timeout:options.timeout});clock=180001;return fakeCouponCommand(command,args);}}),/coupon-ocr-total-time-limit/);
  assert.deepEqual(calls,[{command:'ffprobe',timeout:20000}]);
});
test('full-image hash timeout is capped by the remaining budget and late pixels are discarded',async()=>{
  let clock=0;const calls=[];
  await assert.rejects(readWithFakeCommands({kind:'image'},data,{now:()=>clock,
    execute:async(command,args,options)=>{
      calls.push({command,timeout:options.timeout});clock=calls.length===1?179999:180000;
      return fakeCouponCommand(command,args);
    }}),/coupon-ocr-total-time-limit/);
  assert.deepEqual(calls,[{command:'ffprobe',timeout:20000},{command:'ffmpeg',timeout:1}]);
});
test('last OCR phase receives only remaining time and cannot return a late coupon',async()=>{
  let clock=0;const calls=[];
  await assert.rejects(readWithFakeCommands({kind:'image'},data,{now:()=>clock,
    execute:async(command,args,options)=>{
      calls.push({command,timeout:options.timeout});
      if(calls.length===9)clock=179990;
      if(calls.length===10)clock=180000;
      return fakeCouponCommand(command,args);
    }}),/coupon-ocr-total-time-limit/);
  assert.equal(calls.length,10);assert.deepEqual(calls.at(-1),{command:'tesseract',timeout:10});
});
test('final file hashing cannot return a card after the total deadline',async()=>{
  let calls=0,finished=false,checks=0;
  await assert.rejects(readWithFakeCommands({kind:'image'},data,{now:()=>finished?(++checks>=3?180000:179999):0,
    execute:async(command,args)=>{if(++calls===10)finished=true;return fakeCouponCommand(command,args);}}),/coupon-ocr-total-time-limit/);
  assert.equal(calls,10);assert.equal(checks,3);
});
test('PDF inspection and extraction share the same deadline as image OCR',async()=>{
  let clock=0;const calls=[];
  await assert.rejects(readWithFakeCommands({kind:'pdf'},data,{now:()=>clock,
    execute:async(command,args,options)=>{
      calls.push({command,timeout:options.timeout});clock=calls.length===1?179999:180000;
      return {stdout:command==='pdfinfo'?'Pages: 1\n':'1 0 image 800 740 rgb 3 8 jpeg no 1 0 300 300 342K 20%'};
    }}),/coupon-ocr-total-time-limit/);
  assert.deepEqual(calls,[{command:'pdfinfo',timeout:20000},{command:'pdfimages',timeout:1}]);
});

test('seven exact reviewed November cards recover without changing the four readable coupon IDs',()=>{
  const at = new Date('2026-11-13T20:00:00Z');
  const recovered = nordseeCapture.cards.map(c => couponCardOffer(c,asset,source,at));
  assert.equal(recovered.filter(r=>r.deal).length,11);
  for (const index of [3,4,6,10]) {
    const c = nordseeCapture.cards[index];
    const original = couponCardOffer({...c,pixelSha256:undefined},asset,source,at).deal;
    assert.deepEqual(recovered[index].deal,original);
  }
  assert.equal(new Set(recovered.map(r=>r.deal.id)).size,11);
  for (const index of [0,1,2,5,7,8,9]) {
    const d=recovered[index].deal;
    assert.equal(d.evidence.extractionMethod,'official-reviewed-coupon-card');
    assert.equal(d.validUntil,'2026-11-30');
    assert.ok(d.reviewRequired);
    assert.equal(d.price,undefined);
    assert.match(d.description,/Nicht gültig an Autobahnraststätten/);
    assert.match(d.description,/teilnehmenden Restaurants in Österreich/);
    assert.equal(couponCardOffer(nordseeCapture.cards[index],asset,source,new Date('2026-12-01T12:00:00Z')).deal,undefined);
  }
  assert.match(recovered[1].deal.description,/0,25 EUR Pfand/);
  assert.match(recovered[1].deal.title,/Softdrink 0,5 l PET/);
  assert.match(recovered[2].deal.title,/2 Bremer, 2 Backfisch-Baguettes, 1 Fish & Chips/);
  assert.match(recovered[9].deal.title,/2 Menüs.*Schollenfilet.*oder Alaska-Seelachsfilet.*1 Softdrink 0,2 l/);
});
test('reviewed card fallback requires exact full-image identity and its original official source',()=>{
  const c=nordseeCapture.cards[1],at=new Date('2026-11-13T20:00:00Z');
  for(const changed of [{...c,pixelSha256:undefined},{...c,pixelSha256:'a'.repeat(64)}])
    assert.equal(couponCardOffer(changed,asset,source,at).deal,undefined);
  for(const changedAsset of [{...asset,url:'https://evil.test/at/coupons/pdf'},{...asset,url:'https://www.nordsee.com/de/coupons/pdf'}, {...asset,metadataExpiry:'2026-11-12'}])
    assert.equal(couponCardOffer(c,changedAsset,source,at).deal,undefined);
  for(const changedSource of [{...source,couponMedia:undefined},{...source,url:'https://www.nordsee.com/de/coupons'}])
    assert.equal(couponCardOffer(c,asset,changedSource,at).deal,undefined);
});
test('real PNG and JPEG cards produce the reviewed full-pixel fingerprints locally', async t=>{
  if (['ffmpeg','ffprobe','tesseract'].some(command=>spawnSync(command,['-version']).error)) {
    assert.notEqual(process.env.REQUIRE_COUPON_PIXEL_TEST,'1','Real coupon tools are required for the Linux fingerprint contract');
    t.skip('Optional local coupon tools absent; semantic and hash-bound policy tests still run');return;
  }
  for(const [name,index] of [['card-000.png',0],['card-005.jpg',5]]) {
    const data=fs.readFileSync(new URL('./fixtures/nordsee-coupons-20261113/'+name,import.meta.url));
    const [actual]=await readCouponAsset({kind:'image',url:image},data);
    assert.equal(actual.pixelSha256,nordseeCapture.cards[index].pixelSha256,name);
    assert.ok(nordseeReview.cards.some(c=>c.pixelSha256===actual.pixelSha256));
  }
  const original=fs.readFileSync(new URL('./fixtures/nordsee-coupons-20261113/card-000.png',import.meta.url));
  const encode=filter=>{
    const encoded=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-threads','1','-i','pipe:0',
      ...(filter?['-vf',filter]:[]),'-frames:v','1','-pix_fmt','rgb24','-f','image2pipe','-c:v','png','pipe:1'],
    {input:original,maxBuffer:8000000});
    assert.equal(encoded.status,0,String(encoded.stderr));return encoded.stdout;
  };
  const [reencoded]=await readCouponAsset({kind:'image',url:image},encode());
  assert.equal(reencoded.pixelSha256,nordseeCapture.cards[0].pixelSha256,'PNG encoding does not change coupon facts');
  const [changed]=await readCouponAsset({kind:'image',url:image},encode('drawbox=x=0:y=0:w=1:h=1:color=white:t=fill'));
  assert.notEqual(changed.pixelSha256,nordseeCapture.cards[0].pixelSha256,'Even one changed pixel prevents the reviewed fallback');
  assert.equal(couponCardOffer({...changed,footer:'unreadable'},asset,source,new Date('2026-11-13T20:00:00Z')).deal,undefined);
});

test('restaurant PDF transport only accepts its dedicated Austrian CDN paths',()=>{
  assert.ok(allowedRestaurantCouponAsset(restaurantAsset.url,'pdf'));
  for(const url of [restaurantAsset.url+'?redirect=evil',restaurantAsset.url+'#x',restaurantAsset.url.replace('https:','http:'),restaurantAsset.url.replace('moemax.a.bigcontent.io','other.a.bigcontent.io'),restaurantAsset.url.replace('at_dvat','de_dvat')]) assert.equal(allowedRestaurantCouponAsset(url,'pdf'),false,url);
  assert.equal(allowedRestaurantCouponAsset(restaurantAsset.url,'image'),false);
});
test('reviewed restaurant facts require exact current document identity; changed documents held',()=>{
  const cards=reviewedRestaurantCards(restaurantAsset);
  assert.equal(cards.length,5);
  assert.equal(new Set(cards.map(c=>c.title)).size,5);
  assert.match(cards[1].title,/5,50/);
  assert.match(cards[1].footer,/Abholpreise.*Pro Person ein Gutschein.*vorzeigen und abgeben.*Vorrat/);
  assert.ok(cards.every(c=>!/Stiegl|Bier|After Work/i.test(c.footer)));
  assert.throws(()=>reviewedRestaurantCards({...restaurantAsset,sha256:'a'.repeat(64)}),/needs-review/);
  assert.throws(()=>reviewedRestaurantCards({...restaurantAsset,url:restaurantAsset.url.replace('44-6','45-6')}),/needs-review/);
});
test('Mömax offers require linked reviewed PDF, not normal menu prices or an arbitrary merchant',async()=>{
  assert.equal(discoverCouponMedia(restaurantHtml,restaurantSource).length,1);
  assert.deepEqual(discoverCouponMedia(restaurantHtml,{...restaurantSource,couponMedia:undefined}),[]);
  assert.deepEqual(discoverCouponMedia(restaurantHtml,restaurantSource,'https://evil.test'),[]);
  const {extractFoodOffers}=await import('../scraper/power-food-extraction.js');
  assert.equal(extractFoodOffers('<h2>Burger für 5 €</h2><p>Aktionspreis für Möbelkunden!</p>',restaurantSource).deals.length,0);
});
test('all five restaurant coupons preserve dates and conditions, expiry rejects them',()=>{
  for(const c of reviewedRestaurantCards(restaurantAsset)) {
    const {deal}=couponCardOffer(c,restaurantAsset,restaurantSource,new Date('2026-11-11T12:00Z'));
    assert.ok(deal,c.title);
    assert.equal(deal.validFrom,'2026-11-02');
    assert.equal(deal.validUntil,'2026-11-30');
    assert.equal(deal.category,'essen');
    assert.ok(deal.reviewRequired);
    assert.equal(deal.evidence.restaurantLocations.addresses.length,4);
    assert.equal(couponCardOffer(c,restaurantAsset,restaurantSource,new Date('2026-12-01T12:00Z')).deal,undefined);
  }
});
test('unknown restaurant PDF is deferred without OCR, AI, retries or pretending no offers',async()=>{
  let reads=0;
  const r=await crawlFoodSource(restaurantSource,{now:new Date('2026-11-11T12:00Z'),
    fetchPage:async()=>({html:restaurantHtml,finalUrl:restaurantSource.url}),
    couponMedia:{fetchAsset:async()=>{reads++;return Buffer.from('%PDF-unknown');}}});
  assert.equal(reads,1);assert.equal(r.rows.length,0);
  assert.equal(r.pages[0].status,'needs-review');
  assert.equal(r.pages[0].media[0].error,'coupon-document-needs-review');
  assert.notEqual(r.operationalStatus,'no-offers');
});
test('blocked restaurant root cannot be bypassed by directly fetching the PDF',async()=>{
  let pdfCalls=0;
  const r=await crawlFoodSource(restaurantSource,{fetchPage:async()=>{throw Object.assign(new Error('HTTP 403'),{status:403});},
    couponMedia:{fetchAsset:async()=>{pdfCalls++;return data;}}});
  assert.equal(pdfCalls,0);assert.equal(r.rows.length,0);assert.equal(r.pages.length,1);
});

test('asset allowlist is separate from HTML URL policy',()=>{
  assert.ok(allowedCouponAsset(url,'pdf'));
  assert.ok(allowedCouponAsset(image,'image'));
  assert.equal(isAllowedFoodUrl(url,source),false);
  for (const value of ['http://www.nordsee.com/at/coupons/pdf','https://evil.test/at/coupons/pdf',url+'?next=evil',url+'#x','https://user@www.nordsee.com/at/coupons/pdf','https://127.0.0.1/at/coupons/pdf']) assert.equal(allowedCouponAsset(value,'pdf'),false,value);
  assert.equal(allowedCouponAsset(image.replace('.jpg','.svg'),'image'),false);
});
test('only opt-in current merchant page links become assets; scripts are never executed',()=>{
  assert.equal(discoverCouponMedia(html,source).length,1);
  assert.deepEqual(discoverCouponMedia(html,{...source,couponMedia:undefined}),[]);
  assert.deepEqual(discoverCouponMedia(html,source,'https://evil.test'),[]);
  const payload = {promo:{a:{title:'Alaska-Seelachsfilet 1+1',img:{detail:image}}}};
  const literal = JSON.stringify(JSON.stringify(payload)).slice(1,-1);
  const script = `var dati_pagina = JSON.parse('${literal}');`;
  assert.equal(discoverCouponMedia(script,source)[0].url,image);
  assert.deepEqual(discoverCouponMedia("var dati_pagina = JSON.parse(''); globalThis.COMPROMISED=true;",source),[]);
  assert.equal(globalThis.COMPROMISED,undefined);
});
test('PDF images are bounded and rejected rather than merging unsupported layouts',()=>{
  const line = '1 0 image 800 740 rgb 3 8 jpeg no 1 0 300 300 342K 20%';
  assert.equal(parsePdfImageList(line).length,1);
  for (const text of ['',line.replace('800 740','9000 8000'),line.replace('image','smask'),Array(13).fill(line).join('\n')]) assert.throws(()=>parsePdfImageList(text));
});
test('individual cards keep PDF indices and never inherit pixels from logos or masked images',()=>{
  const rows=['1 0 image 90 40','1 1 image 800 740','1 2 smask 800 740','1 3 image 800 740',
    '2 4 image 450 1400','2 5 image 1304 1206'];
  let report;
  const cards=parsePdfImageList(rows.join('\n'),2,layout=>{report=layout;});
  assert.deepEqual(cards.map(c=>c.index),[3,5]);
  assert.deepEqual(report.skipped.map(c=>c.index),[0,1,2,4]);
  assert.equal(report.objects,6);
  for (const bad of ['1 1 image 9000 9000','1 1 image 6000000 1\n1 2 image 800 740',
    '1 1 image NaN 740','1 1 image 800 740\n1 2 smask 800 740',
    '1 1 mask 800 740\n1 2 smask 800 740','1 1 stencil 800 740','1 2 image 800 740','3 1 image 800 740',
    '1 0 image 800 740','1 1 image -800 740','1 1 image 0 740','1 1 image 800 740\nunparsed']) {
    assert.throws(()=>parsePdfImageList(rows[0]+'\n'+bad),/unsupported-coupon-pdf-layout/,bad);
  }
  const limit=[...Array.from({length:4},(_,i)=>'1 '+i+' image 2500 2400'),'1 4 image 1 1'];
  assert.throws(()=>parsePdfImageList(limit.join('\n')),/coupon-pdf-pixel-limit/);
  const over=Array.from({length:13},(_,i)=>'1 '+i+' image 800 740').join('\n');
  assert.throws(()=>parsePdfImageList(over,1,layout=>{report=layout;}),/unsupported-coupon-pdf-layout/);
  assert.deepEqual(report,{pages:1,objects:13,skipped:[],reason:'object-limit'});
});
test('extracted PDF numbers and dimensions must match the listing before OCR',async()=>{
  for (const [index,width,reason] of [['002',800,/extraction-mismatch/],['001',801,/image-layout/]]) {
    await assert.rejects(readWithFakeCommands(asset,data,{execute:async(command,args)=>{
      if (command==='pdfinfo') return {stdout:'Pages: 1'};
      if (command==='pdfimages' && args.includes('-list')) return {stdout:'1 0 image 2 2\n1 1 image '+width+' 740'};
      if (command==='pdfimages') {
        fs.writeFileSync(args.at(-1)+'-000.png','logo');
        fs.writeFileSync(args.at(-1)+'-'+index+'.jpg','card');
        return {stdout:''};
      }
      assert.equal(command,'ffprobe');
      return fakeCouponCommand(command,args);
    }}),reason);
  }
});

// Embed the existing reviewed JPEG byte-for-byte, immediately after a logo.
function mixedCouponPdf(jpeg) {
  const stream=(properties,bytes)=>Buffer.concat([Buffer.from('<< '+properties+' /Length '+bytes.length+' >>\nstream\n'),bytes,Buffer.from('\nendstream')]);
  const image='/Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /BitsPerComponent 8';
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 900 800] /Resources << /XObject << /Logo 5 0 R /Card 6 0 R >> >> /Contents 4 0 R >>',
    stream('',Buffer.from('q 1 0 0 1 0 0 cm /Logo Do Q q 800 0 0 740 30 30 cm /Card Do Q')),
    stream(image+' /Width 1 /Height 1',Buffer.alloc(3)),
    stream(image+' /Width 800 /Height 740 /Filter /DCTDecode',jpeg),
  ];
  let pdf=Buffer.from('%PDF-1.4\n'),xref='xref\n0 7\n0000000000 65535 f \n';
  for (const [i,object] of objects.entries()) {
    xref+=String(pdf.length).padStart(10,'0')+' 00000 n \n';
    pdf=Buffer.concat([pdf,Buffer.from((i+1)+' 0 obj\n'),Buffer.from(object),Buffer.from('\nendobj\n')]);
  }
  return Buffer.concat([pdf,Buffer.from(xref+'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n'+pdf.length+'\n%%EOF\n')]);
}
test('real Poppler and OCR preserve a reviewed JPEG, its index and expiry in a mixed PDF',async t=>{
  if (['pdfimages','pdfinfo','ffmpeg','ffprobe','tesseract'].some(command=>spawnSync(command,['-version']).error)) {
    assert.notEqual(process.env.REQUIRE_COUPON_PIXEL_TEST,'1');
    t.skip('Local PDF and OCR tools absent'); return;
  }
  const jpeg=fs.readFileSync(new URL('./fixtures/nordsee-coupons-20261113/card-005.jpg',import.meta.url));
  const pdf=mixedCouponPdf(jpeg);
  const result=await extractCouponMediaOffers(html,source,{fetchAsset:async()=>pdf,now:new Date('2026-11-13T20:00Z')});
  assert.equal(result.assets[0].status,'ok',result.assets[0].error);
  assert.equal(result.assets[0].cards,1);
  assert.deepEqual(result.assets[0].pdfLayout.skipped,[{page:1,index:0,type:'image',width:1,height:1}]);
  assert.equal(result.deals.length,1);
  assert.equal(result.deals[0].evidence.media.index,1);
  assert.equal(result.deals[0].evidence.media.cardSha256,nordseeCapture.cards[5].sha256);
  assert.equal(result.deals[0].validUntil,'2026-11-30');
  assert.equal(result.deals[0].reviewRequired,true);
});
test('transport rejects redirects, MIME tricks, oversized streams and false magic',async()=>{
  let calls=0;
  await assert.rejects(fetchCouponAsset(asset,{fetch:async()=>{calls++;return new Response('',{status:302,headers:{location:'http://127.0.0.1'}})}}));
  assert.equal(calls,1);
  for (const response of [new Response('html',{headers:{'content-type':'text/html'}}),new Response('fake',{headers:{'content-type':'application/pdf'}}),new Response(data,{headers:{'content-type':'application/pdf','content-length':'9000000'}}),new Response(Buffer.alloc(8388609),{headers:{'content-type':'application/pdf'}})]) await assert.rejects(fetchCouponAsset(asset,{fetch:async()=>response}));
  assert.deepEqual(await fetchCouponAsset(asset,{fetch:async()=>new Response(data,{headers:{'content-type':'application/pdf'}})}),data);
});
test('one card preserves product, coupon, expiry, territory and exclusions',()=>{
  const {deal}=couponCardOffer(card,asset,source,now);
  assert.equal(deal.type,'bogo');
  assert.equal(deal.category,'essen');
  assert.equal(deal.validUntil,'2026-11-30');
  assert.match(deal.title,/2 Alaska-Seelachsfilets gebacken & Beilage: 1\+1 gratis/);
  assert.match(deal.description,/Nicht gültig an Autobahnraststätten/);
  assert.ok(deal.reviewRequired);
  assert.equal(deal.evidence.media.sha256,asset.sha256);
  assert.equal(deal.price,undefined);
});
test('expired, yearless, foreign, unreadable, alcohol and conflicting coupons fail closed',()=>{
  for (const c of [
    {...card,footer:card.footer.replace('30.11.2026','18.10.2026')},
    {...card,footer:card.footer.replace('.2026','')},
    {...card,footer:card.footer.replace('Österreich','Deutschland')},
    {...card,footer:card.footer.replace('Autobahnraststätten','???')},
    {...card,benefit:'unreadable'},
    {...card,footer:card.footer.replace('Beilage','Beilage und Bier')},
    {...card,footer:card.footer.replace('Beilage','Beilage + Softdrink 0,21')},
  ]) assert.equal(couponCardOffer(c,asset,source,now).deal,undefined);
  assert.equal(couponCardOffer(card,{...asset,metadataExpiry:'2026-10-18'},source,now).deal,undefined);
});
test('percent discounts and deposit conditions stay exact; no superscript price guessing',()=>{
  const c={...card,benefit:'nur 13 49',discount:'MEHR ALS 20% RABATT',side:'zzgl. 0,25 EUR Pfand'};
  const {deal}=couponCardOffer(c,asset,source,now);
  assert.match(deal.title,/Mehr als 20 % Rabatt/);
  assert.match(deal.description,/0,25 EUR Pfand/);
  assert.doesNotMatch(deal.title,/13/);
  assert.equal(couponCardOffer({...c,discount:'EHR ALS 20% RABATT'},asset,source,now).deal,undefined);
});
test('PDF is one request, missing tools are reported and cannot use a paid fallback',async()=>{
  let requests=0;
  const r=await extractCouponMediaOffers(html,source,{now,...mocks,fetchAsset:async()=>{requests++;return data}});
  assert.equal(requests,1);assert.equal(r.deals.length,1);assert.equal(r.assets[0].cards,1);
  const fail=await extractCouponMediaOffers(html,source,{now,...mocks,readAsset:async()=>{throw new Error('ENOENT tesseract')}});
  assert.equal(fail.deals.length,0);assert.equal(fail.assets[0].status,'error');
});
const imageEntry={title:'Alaska-Seelachsfilet 1+1',img:{detail:image},date_expire:null};
const mediaPage=promo=>html+"<script>var dati_pagina = JSON.parse('"+
  JSON.stringify(JSON.stringify({promo})).slice(1,-1)+"');</script>";
test('only an admitted later run can replace a failed PDF layout with one fresh official image',async()=>{
  const firstHtml=mediaPage([null,{...imageEntry,img:{detail:'https://['}},
    {...imageEntry,img:{detail:image.replace('1496','1497')},date_expire:'2026-10-10 10:00:00'},imageEntry]);
  const reads=[];
  const fetchPage=async()=>({html:firstHtml,finalUrl:source.url});
  const couponMedia={fetchAsset:async asset=>{reads.push(asset.url);return data;},
    readAsset:async(asset,bytes,options)=>{
      if (asset.kind==='pdf' && reads.length===1)
        parsePdfImageList('1 0 image 600 1200',1,options.onPdfLayout);
      return [card];
    }};
  const run=(previous,at)=>runScheduledPowerSource(source,{sources:previous?[previous]:[]},
    configured=>crawlFoodSource(configured,{now:at,fetchPage,couponMedia}),at);
  const failed=await run(null,now);
  assert.equal(failed.cooldown.lastError,'unsupported-coupon-pdf-layout');
  assert.equal(failed.pages[0].media[0].pdfLayout.reason,'no-individual-cards');
  assert.deepEqual(reads,[url]);
  const retryAt=Date.parse(failed.cooldown.nextRetryAt);
  const deferred=await run(failed,new Date(retryAt-1));
  assert.deepEqual(deferred.cooldown,failed.cooldown);
  assert.equal(deferred.status,'deferred');
  assert.deepEqual(reads,[url]);
  const recovered=await run(deferred,new Date(retryAt));
  assert.deepEqual(reads,[url,image]);
  assert.equal(recovered.rows[0].reviewRequired,true);
  assert.equal(recovered.rows[0].evidence.media.url,image);
  assert.deepEqual(recovered.pages[0].media[0].fallback,{reason:'previous-pdf-layout',eligibleImages:1});
  const regular=await run(recovered,new Date(retryAt+86400000));
  assert.equal(regular.rows[0].evidence.media.url,url);
  assert.deepEqual(reads,[url,image,url]);
  assert.equal((await verifyOfficialFoodDeal(recovered.rows[0],{now,fetchPage,couponMedia})).ok,true);
  assert.deepEqual(reads,[url,image,url,image]);
  const removed=await verifyOfficialFoodDeal(recovered.rows[0],{now,couponMedia,fetchPage:async()=>({html,finalUrl:source.url})});
  assert.equal(removed.ok,false);
  assert.equal(reads.length,4,'a removed image cannot borrow evidence from the PDF');
});
test('provider failures and other local errors cannot switch to another asset',async()=>{
  const page=mediaPage([imageEntry]);
  for (const reason of ['HTTP 401','HTTP 403','HTTP 429','HTTP 500','coupon-ocr-total-time-limit','coupon-pdf-pixel-limit']) {
    const reads=[];
    const collect=configured=>crawlFoodSource(configured,{now,fetchPage:async()=>({html:page,finalUrl:source.url}),
      couponMedia:{...mocks,fetchAsset:async asset=>{reads.push(asset.url);throw new Error(reason);}}});
    const failed=await runScheduledPowerSource(source,{},collect,now);
    const retry=Date.parse(failed.cooldown.nextRetryAt);
    const held=await runScheduledPowerSource(source,{sources:[failed]},collect,new Date(retry-1));
    assert.deepEqual(reads,[url]);
    await runScheduledPowerSource(source,{sources:[held]},collect,new Date(retry));
    assert.deepEqual(reads,[url,url],reason);
  }
});
test('a linked image never replaces missing or contradictory terms with metadata',async()=>{
  const retrySource={...source,retryCouponImage:true};
  const page=mediaPage([imageEntry]);
  for (const footer of [card.footer.replace('.2026',''),card.footer+'\nGültig bis 01.12.2026',card.footer+'\n01.12.2026',
    card.footer.replace('30.11.2026','21.10.2026')]) {
    const r=await extractCouponMediaOffers(page,retrySource,{...mocks,now,readAsset:async()=>[{...card,footer}]});
    assert.equal(r.deals.length,0);
  }
  const conflict=mediaPage([{...imageEntry,date_expire:'2026-12-01 11:00:00'}]);
  const r=await extractCouponMediaOffers(conflict,retrySource,{...mocks,now});
  assert.equal(r.deals.length,0);
  assert.equal(r.rejected[0].reason,'coupon-metadata-date-conflict');
  const duplicate=mediaPage([imageEntry,{...imageEntry,title:'Anderer Coupon'}]);
  assert.deepEqual(discoverCouponMedia(duplicate,source).map(a=>a.url),[url]);
  const recheck=await extractCouponMediaOffers(page,retrySource,{...mocks,now,assetUrl:url});
  assert.equal(recheck.deals[0].evidence.media.url,url);
});
test('collector records media failures, exact evidence survives repeat verification',async()=>{
  const fetchPage=async()=>({html,finalUrl:source.url});
  const r=await crawlFoodSource(source,{now,fetchPage,couponMedia:mocks});
  assert.equal(r.rows.length,1);
  assert.equal((await verifyOfficialFoodDeal(r.rows[0],{now,fetchPage,couponMedia:mocks})).ok,true);
  const failure=await crawlFoodSource(source,{now,fetchPage,couponMedia:{...mocks,readAsset:async()=>{throw new Error('missing tools')}}});
  assert.equal(failure.operationalStatus,'degraded');
});
test('unlinked documents, changed bytes, forged text, hash and dates do not gain trust',async()=>{
  const r=await extractCouponMediaOffers(html,source,{now,...mocks});
  const d=r.deals[0]; const fetchPage=async()=>({html,finalUrl:source.url});
  for (const modified of [{...d,title:'Free everything'}, {...d,evidence:{...d.evidence,media:{...d.evidence.media,cardSha256:'forged'}}}]) assert.equal((await verifyOfficialFoodDeal(modified,{now,fetchPage,couponMedia:mocks})).ok,false);
  assert.equal((await verifyOfficialFoodDeal(d,{now,fetchPage:async()=>({html:'removed',finalUrl:source.url}),couponMedia:mocks})).ok,false);
  assert.equal((await verifyOfficialFoodDeal(d,{now,fetchPage,couponMedia:{...mocks,fetchAsset:async()=>Buffer.from('%PDF-new-creation-date')}})).ok,true);
  assert.equal((await verifyOfficialFoodDeal(d,{now,fetchPage,couponMedia:{...mocks,readAsset:async()=>[{...card,sha256:'b'.repeat(64)}]}})).ok,false);
  const verified=await verifyOfficialFoodDeal({...d,validUntil:'2030-01-01'},{now,fetchPage,couponMedia:mocks});
  assert.equal(verified.deal.validUntil,'2026-11-30');
});
test('editorial coupon titles survive approval only with the same complete offer facts',async()=>{
  const c={...card,benefit:'nur 7 49',discount:'MEHR ALS 19% RABATT'};
  const {deal}=couponCardOffer(c,asset,source,now);
  const title='Mehr als 19 % Rabatt auf 2 Alaska-Seelachsfilets gebacken & Beilage';
  const edited=applyCardEditorial(deal,{title,titleEvidence:deal.description},{titleVerified:true,now});
  assert.equal(edited.title,title);
  const options={now,fetchPage:async()=>({html,finalUrl:source.url}),couponMedia:{...mocks,readAsset:async()=>[c]}};
  assert.equal((await verifyOfficialFoodDeal(edited,options)).ok,true);
  for(const altered of [
    {...edited,title:title.replace('19','29')},
    {...edited,title:title.replace('Mehr als ','')},
    {...edited,title:title.replace('2 Alaska','3 Alaska')},
    {...edited,title:title.replace(' & Beilage','')},
    {...edited,title:title+' ohne Gutschein'},
    {...edited,description:edited.description.replace('Nicht gültig an Autobahnraststätten.','')},
  ]) assert.equal((await verifyOfficialFoodDeal(altered,options)).ok,false);
  const baguette={...card,footer:card.footer.replace('2 Alaska-Seelachsfilets\ngebacken & Beilage','2 Backfisch-Baguettes\nKalt oder heiss')};
  const {deal:b}=couponCardOffer(baguette,asset,source,now);
  assert.equal((await verifyOfficialFoodDeal({...b,title:b.title.replace('Kalt oder heiss','kalt oder heiß')},{...options,couponMedia:{...mocks,readAsset:async()=>[baguette]}})).ok,true);
});
test('only the two reviewed NORDSEE form edits get separate display titles after a live card match', async () => {
  const sheet = JSON.parse(fs.readFileSync(new URL('../reviews/nordsee-coupon-cards-20261216.json', import.meta.url)));
  const checked = new Date('2026-12-29T17:45:00Z');
  const rows = [
    [0, 'dc522e9d37166d20545ad2ec8aa9f3f3ee29fda46b099979b1e1e6197c109880',
      'Alaska-Seelachs-Menü mit Dessert für 12,49 €', '2026-12-29T17:36:26.843Z'],
    [13, 'f096c8e48c50dc703baf0651b10151d4c182d3ff8d4cfaf970128b25007209e8',
      'Superfang für zwei mit einem Softdrink für 17,99 €', '2026-12-29T17:37:00.932Z'],
  ];
  const cards = rows.map(([index,sha256]) => ({...sheet.cards.find(c=>c.index===index),sha256}));
  const opts = { now: checked, cache: new Map(),
    fetchPage: async () => ({html,finalUrl:source.url,status:200}),
    couponMedia: {...mocks,readAsset:async()=>cards} };
  for (const [i,[,sha256,title,slackEditedAt]] of rows.entries()) {
    const {deal:original} = couponCardOffer(cards[i],asset,source,checked);
    const draft = {...original,title,slackEditedAt,editedInSlack:true,slackEditedFields:['title'],
      slackFormEditTs:String(Date.parse(slackEditedAt)/1000),
      pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved'},
      expiresOriginal:'2027-01-05',expiryKind:'end',expiryDisplayText:'bis 05.01.2027',validityText:'bis 05.01.2027'};
    const snapshot = structuredClone(draft);
    const verified = await verifyOfficialFoodDeal(draft,opts);
    assert.equal(verified.ok,true);
    assert.equal(verified.deal.title,original.title);
    assert.equal(verified.deal.reviewRequired,true);
    assert.deepEqual(verified.couponDisplay,{title,sourceTitle:original.title,cardSha256:sha256});
    assert.deepEqual(draft,snapshot);
    assert.equal(publicationTitleIssue(original),'title-too-long');
    assert.ok(!publicationTitleIssue(draft));
    const accepted = advanceDealLifecycle(draft,'manually-approved',{at:'2026-12-29T17:43:00Z'});
    const published = advanceDealLifecycle(accepted,'published',{at:'2026-12-29T17:44:00Z'});
    assert.deepEqual((await verifyOfficialFoodDeal(published,opts)).couponDisplay,verified.couponDisplay);
    for (const changed of [
      advanceDealLifecycle(published,'manually-rejected',{at:checked}),
      advanceDealLifecycle(accepted,'published',{at:'2026-12-29T17:46:00Z'}),
      {...published,liveEditedFields:['title']},
      {...published,pipelineLifecycle:{stage:'published',manualDecision:'approved'}},
    ]) assert.equal((await verifyOfficialFoodDeal(changed,opts)).ok,false);
    const {evidence} = draft;
    for (const change of [
      {title:rows[1-i][2]}, {title:title.replace(/\d+,\d+/,'1,99')}, {title:title+'!'},
      {id:'another'}, {source:'elsewhere'}, {type:'gratis'}, {description:original.description.split('Nicht')[0]},
      {editedInSlack:false}, {slackEditedFields:['description']}, {slackFormEditTs:'1'},
      {slackEditedAt:checked.toISOString(),slackFormEditTs:String(checked.getTime()/1000)},
      {lastSlackEditTs:String(checked.getTime()/1000)}, {liveEditedAt:checked.toISOString()},
      {pipelineLifecycle:{}}, {pipelineLifecycle:{stage:'manually-approved',manualDecision:'rejected'}},
      {validUntil:'2027-01-06'}, {expiresOriginal:'2027-01-06'}, {validFrom:'2027-01-01'},
      {validityText:'jederzeit'}, {expiryDisplayText:'täglich'}, {expiryKind:'ongoing'},
      {evidence:{...evidence,contentHash:'0'.repeat(64)}}, {evidence:{...evidence,textSample:'other'}},
      {evidence:{...evidence,media:{...evidence.media,index:5}}},
      {evidence:{...evidence,media:{...evidence.media,review:{...evidence.media.review,side:'other'}}}},
    ]) assert.equal((await verifyOfficialFoodDeal({...draft,...change},opts)).ok,false,Object.keys(change).join(','));
    for (const overrides of [
      {now:new Date('2026-12-29T17:00:00Z')}, {now:new Date('2027-01-05T23:00:01Z')},
      {fetchPage:async()=>({html:'removed',status:200,finalUrl:source.url})},
      {fetchPage:async()=>({html,status:503,finalUrl:source.url})},
      {couponMedia:{...mocks,readAsset:async()=>[{...cards[i],sha256:'b'.repeat(64)}]}},
      {couponMedia:{...mocks,readAsset:async()=>[{...cards[i],pixelSha256:'c'.repeat(64)}]}},
      {cache:new Map(opts.cache)}, {cache:opts.cache,now:new Date(checked.getTime()+1)},
    ]) assert.equal((await verifyOfficialFoodDeal(draft,{...opts,cache:new Map(),...overrides})).ok,false);
  }
});
test('the verified single-page NORDSEE sheet renders exactly twelve visible cards and never extracts mask files',async()=>{
  const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/nordsee-layout-20261216.json',import.meta.url)));
  const chunks=[Buffer.from(fixture.prefix,'base64')];
  const offsets=[9,74,120,436,473,622,725];
  for (const header of fixture.headers) {
    offsets.push(Buffer.concat(chunks).length);
    chunks.push(Buffer.from(header+'/Length 1>>\nstream\nX\nendstream\nendobj\n'));
  }
  const bytes=Buffer.concat(chunks);
  const xref='xref\n0 23\n0000000000 65535 f \n'+offsets.map(i=>String(i).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<<\n/Size 23\n/Root 1 0 R\n/Info 5 0 R\n/ID[<'+ '0'.repeat(32)+'><'+'0'.repeat(32)+'>]\n>>\nstartxref\n'+bytes.length+'\n%%EOF\n';
  const pdf=Buffer.concat([bytes,Buffer.from(xref)]);
  let rendered=0, layout;
  const shapes=new Map();
  const execute=async(command,args)=>{
    if (command==='pdfinfo') return {stdout:'Pages: 1'};
    if (command==='pdfimages') {assert(args.includes('-list'));return {stdout:fixture.listing};}
    if (command==='pdftoppm') {
      rendered++;
      const name=args.at(-1)+'.png';
      shapes.set(name,{width:+args[args.indexOf('-W')+1],height:+args[args.indexOf('-H')+1]});
      fs.writeFileSync(name,'test');
      return {stdout:''};
    }
    if (command==='ffprobe') return {stdout:JSON.stringify({streams:[shapes.get(args.at(-1))]})};
    if (command==='ffmpeg' && args.includes('rawvideo')) {
      const shape=shapes.get(args[args.indexOf('-i')+1]);
      return {stdout:Buffer.alloc(shape.width*shape.height*3)};
    }
    return fakeCouponCommand(command,args);
  };
  const read=bytes=>readWithFakeCommands(asset,bytes,{execute,onPdfLayout:r=>{layout=r;}});
  const result=await read(pdf);
  assert.deepEqual(result.map(c=>c.index),[0,2,4,5,7,8,9,10,11,12,13,14]);
  assert.equal(layout.compositedMasks,3);
  assert.equal(layout.renderedCards,12);
  for (const pos of [0,800,1020,pdf.indexOf('startxref')]) {
    const changed=Buffer.from(pdf);
    changed[pos]^=1;
    await assert.rejects(read(changed),/unsupported-coupon-pdf-layout/);
  }
  fixture.listing=fixture.listing.replace('smask','image');
  await assert.rejects(read(pdf),/unsupported-coupon-pdf-layout/);
  assert.equal(rendered,12);
});

test('December exact-card OCR recovery requires the source, index, fingerprint and date, plus Slack review',()=>{
  const review = JSON.parse(fs.readFileSync(new URL('../reviews/nordsee-coupon-cards-20261216.json',import.meta.url)));
  const when = new Date('2026-12-16T10:00:00Z');
  assert.deepEqual(review.cards.map(c=>[c.index,c.couponCode,c.discount]),[
    [0,'ATW246','MEHR ALS 30% RABATT'],
    [5,'ATW192','MEHR ALS 30% RABATT'],
    [9,'ATW185','MEHR ALS 11% RABATT'],
    [10,'ATW184','MEHR ALS 22% RABATT'],
    [11,'ATW187','MEHR ALS 27% RABATT'],
    [12,'ATW180','MEHR ALS 27% RABATT'],
    [13,'ATW178','MEHR ALS 39% RABATT'],
  ]);
  // ATW247 only shows a superscript price badge. No discount is stated.
  const priceOnly={index:2,pixelSha256:'bd51046a964d1f9c42e1b177c02adeb10ec61366292841bfe4df44b705c6380e',
    footer:'Pazifisches Schollen-filet vom Grill & Beilage + Softdrink 0,2 l + Garnelenspieß\nGültig bis 05.01.2027 in allen teilnehmenden Restaurants in Österreich. Nicht gültig an Autobahnraststätten.',
    benefit:'nur 12,99',discount:'',side:''};
  assert.equal(couponCardOffer(priceOnly,asset,source,when).reason,'coupon-benefit-unreadable');
  for(const entry of review.cards) {
    const unreadable={index:entry.index,pixelSha256:entry.pixelSha256,sha256:'f'.repeat(64),footer:'?',benefit:'',discount:'',side:''};
    const out=couponCardOffer(unreadable,asset,source,when);
    assert.equal(out.deal?.validUntil,'2027-01-05');
    assert.equal(out.deal.reviewRequired,true);
    assert.match(out.deal.title,/Mehr als \d+ % Rabatt/);
    assert(!couponCardOffer({...unreadable,index:entry.index+1},asset,source,when).deal);
    assert(!couponCardOffer({...unreadable,pixelSha256:'0'.repeat(64)},asset,source,when).deal);
    assert(!couponCardOffer(unreadable,{...asset,kind:'image',url:image},source,when).deal);
    assert(!couponCardOffer(unreadable,asset,source,new Date('2027-01-06T12:00Z')).deal);
  }
});

test('first admitted retry after the previous 15-object layout checks the new template, future unknown layouts retain the image fallback',async()=>{
  for (const checkedComposite of [false,true]) {
    const previous={source:source.name,url:source.url,pages:[{media:[{kind:'pdf',pdfLayout:{
      pages:1,objects:15,reason:'object-limit',checkedComposite}}]}],
      cooldown:{reason:'source-error',lastError:'unsupported-coupon-pdf-layout',nextRetryAt:now.toISOString()}};
    await runScheduledPowerSource(source,{sources:[previous]},async configured=>{
      assert.equal(!!configured.retryCouponImage,checkedComposite);
      return {status:'ok',pages:[]};
    },now);
  }
});

test('a later matching PDF can confirm two 1+1 offers while blocked raw OCR stays blocked',()=>{
  const when=new Date('2026-12-28T11:00:00Z');
  const terms='\nGültig bis 05.01.2027 in allen teilnehmenden Restaurants in Österreich. Nicht gültig an Autobahnraststätten. Serviervorschlag';
  for (const [index,pixelSha256,product,code] of [
    [8,'30d72f6906ae181bb84fa9645271f82b292bf3b71d3fa22e4ca46a3b4f49a5d7','2 Alaska-Seelachsfilets gebacken & Beilage','ATW183'],
    [14,'0b9fbfd56f25cc7bcbf18ceb0a35ccea47a13a6db2cbc922be334b9a5fb63ea0','2 Backfisch-Baguettes Kalt oder heiss','ATW176'],
  ]) {
    const c={...card,index,pixelSha256,footer:product+terms};
    const checked=couponCardOffer(c,asset,source,when).deal;
    assert.equal(checked.evidence.extractionMethod,'official-reviewed-coupon-card');
    assert.equal(checked.evidence.media.review.couponCode,code);
    assert.equal(checked.reviewRequired,true);
    assert.equal(couponCardOffer({...c,benefit:'?'},asset,source,when).reason,'coupon-benefit-unreadable');
    assert.equal(couponCardOffer(c,{...asset,kind:'image',url:image},source,when).deal.evidence.extractionMethod,'official-coupon-local-ocr');
  }
  const blocked={...card,index:7,pixelSha256:'d2dc266cf3dfc79c82fa735768e21de755b9d090aaacbb0a53b6042dbafb5a17',
    footer:'Garnelen-Box normal'+terms,benefit:'',discount:'gin\nMEHR ALS 19% RABATT'};
  assert.equal(couponCardOffer(blocked,asset,source,when).reason,'alcohol-offer');
});
