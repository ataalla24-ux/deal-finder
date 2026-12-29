import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyReviewReasons, groundedDatePatch, groundedMaintenanceDescription, maintainFeedFile, maintainDeals, maintenanceFingerprint, protectedFields } from './automatic-deal-maintenance.mjs';
import {photoDigest} from './deal-photo-contract.mjs';
import { verifyOfficialFoodDeal } from '../scraper/power-food-verification.js';
import { extractCouponMediaOffers } from '../scraper/official-coupon-media.js';
import { qualitySlotReceipt, viennaQualitySlot } from './vienna-quality-slot.mjs';
import { inspectSourceBackedQuality } from '../scraper/source-backed-quality.js';
import { reviewPhoto } from './server-quality-audit.mjs';
import { sourceTexts } from './automatic-deal-maintenance.mjs';
import { verifyPublicQuality } from './verify-server-quality-public.mjs';
import { computeDealsFeedVersion } from './deals-feed-contract.mjs';
import { artworkInputHash,nativeContractStatus } from './native-contract-observation.mjs';

const now = new Date('2026-11-06T12:00:00Z');
const policy = {version:1, enabled:true, automaticExpiry:true, automaticLocalCopy:true, maxNewHidesPerRun:5, maxAiCandidatesPerRun:4};

test('benefit-only titles, address identities and earlier validation warnings remain review cases',()=>{
  for(const title of ['25 % sparen','35 % Rabatt','20% Rabatt mit dem Vorteilsclub Wien','1+1 gratis','Gratis']) {
    const deal={title,description:'Vollstaendige Bedingungen',expires:'2026-11-30'};
    assert(copyReviewReasons(deal).includes('title'));
    assert(!copyReviewReasons(deal,new Set(['title'])).includes('title'));
    assert(inspectSourceBackedQuality(deal).issues.some(i=>i.code==='product-unspecified'));
  }
  for(const title of ['6 Krapfen für 9 €','1+1 Pizza gratis mit Gutschein','20 % auf alle Speisen','Gratis Kaffee','30 % Rabatt bei SHEIN']) {
    assert(!copyReviewReasons({title,description:'Bedingungen',expires:'2026-11-30'}).includes('title'));
  }
  const check=inspectSourceBackedQuality({title:'6 Krapfen für 9 €',brand:'Landstraßer Hauptstraße 2',validity:{warnings:['Originaltext pruefen']}});
  assert(check.issues.some(i=>i.code==='merchant-looks-like-address'));
  assert(check.issues.some(i=>i.code==='upstream-validity-review'));
  assert.equal(check.automaticPublicationAllowed,false);
});

test('native observation expires on artwork-relevant feed changes and never certifies semantic match or recipient UI',()=>{
  const deals=[{id:'one',title:'Pizza',brand:'Example',category:'essen'}];
  const snapshot={artworkInputHash:artworkInputHash(deals),tests:['test-artwork-native-parity','test-artwork-library-assets','test-deal-photo-sharing'].map(name=>({name,status:'passed'}))};
  assert.equal(nativeContractStatus(deals,snapshot).status,'observed-contracts-pass');
  assert.equal(nativeContractStatus([{...deals[0],description:'terms'}],snapshot).status,'feed-changed-recheck-required');
  assert.equal(nativeContractStatus([{...deals[0],title:'Burger'}],snapshot).status,'feed-changed-recheck-required');
  assert.equal(nativeContractStatus([...deals,{id:'two',title:'Pizza'}],snapshot).status,'feed-changed-recheck-required');
  assert.equal(nativeContractStatus(deals,{...snapshot,tests:[]}).status,'native-tests-incomplete');
  assert.equal(nativeContractStatus(deals,snapshot).semanticImageReview,false);
  assert.equal(nativeContractStatus(deals,snapshot).recipientUiTest,false);
});

test('publication requires actual bytes for all four public documents; green local tests are insufficient',()=>fixture(async({cwd,put})=>{
  const files=['deals.json','deal-map-locations.json','deal-of-the-day.json','deal-of-the-week.json'];
  for(const file of files)put(`docs/${file}`,{test:file});
  const request=async url=>new Response(fs.readFileSync(path.join(cwd,'docs',new URL(url).pathname)));
  assert.equal((await verifyPublicQuality({root:cwd,request,attempts:1})).status,'publicly-verified');
  const stale=await verifyPublicQuality({root:cwd,request:async()=>new Response('{}'),attempts:1});
  assert.equal(stale.status,'publication-not-confirmed');
  assert.equal(stale.checks.filter(row=>row.exact).length,0);
}));

test('public verification returns failure evidence before the workflow timeout',()=>fixture(async({cwd,put})=>{
  for(const file of ['deals.json','deal-map-locations.json','deal-of-the-day.json','deal-of-the-week.json'])put(`docs/${file}`,{});
  let clock=0,calls=0;
  const result=await verifyPublicQuality({root:cwd,clock:()=>clock,maxDurationMs:25000,
    request:async()=>{calls++;clock+=10000;throw Error('offline');},wait:async ms=>{clock+=ms;}});
  assert.equal(result.status,'publication-not-confirmed');
  assert.equal(calls,3);
  assert(result.checks.some(row=>row.error==='verification-deadline'));
}));

test('public API audit status must be fresh and bound to the actual published deal content',()=>fixture(async({cwd,put})=>{
  const deals=[{id:'one',title:'Kaffee für 3 €'}], instant=Date.now();
  put('docs/deals.json',{deals}); put('docs/deal-map-locations.json',{locations:[]});
  put('docs/deal-of-the-day.json',{});put('docs/deal-of-the-week.json',{});
  put('reviews/live-deal-integrity-policy.json',{version:1,enabled:true});
  const request=async url=>new Response(fs.readFileSync(path.join(cwd,'docs',new URL(url).pathname)));
  await assert.rejects(verifyPublicQuality({root:cwd,request,attempts:1}),/no published API status/);
  const status={version:1,checkedAt:new Date(instant).toISOString(),staleAfter:new Date(instant+7200000).toISOString(),
    publishedFeedVersion:computeDealsFeedVersion(deals),liveCount:1,assessedCount:1,reviewRequired:1};
  put('docs/deal-integrity-status.json',status);
  const good=await verifyPublicQuality({root:cwd,request,attempts:1,clock:()=>instant});
  assert.equal(good.status,'publicly-verified');assert.equal(good.checks.length,5);
  put('docs/deal-integrity-status.json',{...status,publishedFeedVersion:'wrong'});
  const changed=await verifyPublicQuality({root:cwd,request,attempts:1,clock:()=>instant});
  assert.deepEqual(changed.integrity.errors,['integrity-status-does-not-match-live-feed']);
  put('docs/deal-integrity-status.json',status);
  const stale=await verifyPublicQuality({root:cwd,request,attempts:1,clock:()=>instant+7200001});
  assert.equal(stale.status,'publication-not-confirmed');
  assert.deepEqual(stale.integrity.errors,['integrity-audit-stale-or-invalid']);
}));

test('50-character target never truncates protected or condition-bearing titles', () => {
  const deal = {title:'10 Euro Gutschein: Essen ab 10 Euro und Einkauf ab 50 Euro', description:'Alle Bedingungen vorhanden', expires:'2026-12-31'};
  assert.deepEqual(copyReviewReasons(deal), ['title']);
  assert.deepEqual(copyReviewReasons(deal, new Set(['title'])), []);
  assert.deepEqual(copyReviewReasons({...deal,description:''},new Set(['title','description'])), []);
});

test('dates require an exact offer clause with a year and cannot override existing or cleared fields', () => {
  const quote = 'Nur am 07.11.2026';
  const patch = groundedDatePatch(quote,[quote],{});
  assert.equal(patch.validOn,'2026-11-07');
  for (const bad of ['Nur am 07.11.', 'Veroeffentlicht am 07.11.2026', '2026-11-07', 'Voraussichtlich bis 07.11.2026']) {
    assert.deepEqual(groundedDatePatch(bad,[bad],{}),{});
  }
  assert.deepEqual(groundedDatePatch(quote,['other'],{}),{});
  assert.deepEqual(groundedDatePatch(quote,[quote],{expires:'2026-11-30'}),{});
  assert.deepEqual(groundedDatePatch(quote,[quote],{},new Set(['validUntil'])),{});
  assert.deepEqual(groundedDatePatch(quote,[quote],{},new Set(['expiryDisplayText'])),{});
  assert.deepEqual(sourceTexts({metaGraphCaption:quote,metaGraphBlockingReason:'not-current'}),[]);
  assert.deepEqual(sourceTexts({metaGraphCaption:quote},{caption:quote,graphAccepted:false}),[]);
});

test('a grounded clock range keeps its Vienna end time and incomplete clocks stay unverified', () => {
  const exact = '21.11.2026, 11:00 bis 21.11.2026, 13:00 Uhr';
  const patch = groundedDatePatch(exact, [exact], {});
  assert.equal(patch.expires, '2026-11-21T12:00:00.000Z');
  assert.equal(patch.validOn, '2026-11-21');
  assert.equal(patch.expiresOriginal, exact);
  const local = 'Gültig am 27.11.2026 von 15 Uhr bis 19 Uhr.';
  const localPatch = groundedDatePatch(local, [local], {});
  assert.equal(localPatch.expires, '2026-11-27T18:00:00.000Z');
  assert.equal(localPatch.expiryDisplayText, local);
  for (const value of ['21.11.2026, 11:00 bis 21.11.2026', 'Nur am 21.11.2026, 13:00 Uhr',
    'Gültig am 27.11.2026 ab 15 Uhr', 'Am 25.10.2026 von 02:30 bis 04:00 Uhr']) {
    assert.deepEqual(groundedDatePatch(value, [value], {}), {});
  }
});

async function fixture(callback) {
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'server-quality-'));
  const old=process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY='offline-test';
  const put=(file,value)=>{fs.mkdirSync(path.dirname(path.join(cwd,file)),{recursive:true});fs.writeFileSync(path.join(cwd,file),JSON.stringify(value));};
  try { put('reviews/automatic-maintenance-policy.json',policy); await callback({cwd,put}); }
  finally { if(old===undefined) delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=old;fs.rmSync(cwd,{recursive:true,force:true}); }
}
const mock=(draft, approve=true)=>async(_url,init)=>{
  const body=JSON.parse(init.body);
  const verification=body.response_format.json_schema.schema.required.includes('supported');
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(verification?{supported:approve}:draft)}}]});
};

test('missing conditions and date can be completed without rewriting a protected title; replay is exact',()=>fixture(async({cwd,put})=>{
  const quote='Gratis Kaffee mit Gutschein. Nur am 07.11.2026. Solange der Vorrat reicht.';
  const deal={id:'test',title:'Gratis Kaffee mit Gutschein',description:'',metaGraphCaption:quote,liveEditedFields:['title'],votes:12};
  put('docs/deals.json',{deals:[deal]});
  const description='Mit Gutschein bekommst du am 07.11.2026 einen kostenlosen Kaffee, solange Vorrat vorhanden ist.';
  const request=mock({title:'HALLO',quote,description,conditionsQuote:quote,dateQuote:'Nur am 07.11.2026'});
  const result=await maintainFeedFile({cwd,now,apply:true,allowAi:true,request});
  assert.equal(result.deals[0].title,deal.title);
  assert.equal(result.deals[0].description,description);
  assert.equal(result.state.corrections[0].conditionsQuote,quote,'source passage remains audit evidence');
  assert.equal(result.deals[0].validOn,'2026-11-07');
  assert.equal(result.deals[0].votes,12);
  const historical=structuredClone(result.state);
  historical.corrections[0].method='source-grounded-terra-draft-sol-verification';
  historical.corrections[0].models={editor:'gpt-6.1-terra',review:'gpt-6.1-sol'};
  assert.deepEqual(maintainDeals([deal],{policy,now,state:historical}).deals,result.deals);
  const changedEvidence=new Map([['test',{caption:'Nur am 20.11.2026'}]]);
  assert.deepEqual(maintainDeals([deal],{policy,now,state:result.state,sourceEvidence:changedEvidence}).deals,[deal]);
}));

test('manual clears stay empty, second review can veto, unchanged failed review is cached',()=>fixture(async({cwd,put})=>{
  const quote='Gratis Kaffee mit Gutschein.';
  const deal={id:'test',title:'Die allerbeste neue fantastische Kaffeeaktion mit besonders vielen Worten und mehr',description:'',metaGraphCaption:quote};
  put('docs/deals.json',{deals:[deal]});
  put('docs/live-deal-edits.json',{edits:[{dealId:'test',clearFields:['description','validUntil']}]});
  let calls=0; const response=mock({title:'Gratis Kaffee mit Gutschein',quote,description:'Mit Gutschein ist ein Kaffee kostenlos.',conditionsQuote:quote,dateQuote:'Nur am 07.11.2026'},false);
  const request=(...args)=>{calls++;return response(...args);};
  const result=await maintainFeedFile({cwd,now,apply:true,allowAi:true,request});
  assert.deepEqual(result.deals,[deal]);
  assert.equal(calls,2);
  await maintainFeedFile({cwd,now,apply:true,allowAi:true,request});
  assert.equal(calls,2,'same evidence must not spend again every dispatch');
}));

test('a legacy failed copy check cannot suppress the GPT-6.2 review of unchanged source evidence',()=>fixture(async({cwd,put})=>{
  const quote='Gratis Kaffee mit Gutschein.';
  const deal={id:'legacy',title:'Die allerbeste neue fantastische Kaffeeaktion mit besonders vielen Worten und mehr',description:'',metaGraphCaption:quote};
  const edits=[{dealId:deal.id,clearFields:['description','validUntil']}];
  const fields=protectedFields(deal,edits);
  const oldHash=photoDigest(JSON.stringify([maintenanceFingerprint(deal),sourceTexts(deal),[...fields].sort(),3]));
  const historicalCheck={id:deal.id,hash:oldHash,at:now.toISOString(),outcome:'no-safe-patch'};
  put('docs/deals.json',{deals:[deal]});
  put('docs/live-deal-edits.json',{edits});
  put('reviews/automatic-deal-maintenance-state.json',{corrections:[],hidden:[],checks:[historicalCheck]});
  let calls=0;
  const draft=mock({title:'Gratis Kaffee mit Gutschein',quote},false);
  const result=await maintainFeedFile({cwd,now,apply:true,allowAi:true,request:(...args)=>{calls++;return draft(...args);}});
  assert.equal(calls,2);
  assert.deepEqual(result.state.checks[0],historicalCheck);
  assert.equal(result.state.checks.length,2);
  assert.deepEqual(result.state.checks[1].models,{editor:'gpt-6.2-sol',review:'gpt-6.2-sol'});
}));

test('description proposals reject copied source blocks and unsupported numbers before independent review',()=>{
  const source='Zum Einkauf erhalten Mitglieder beim Kauf von zwei gleichwertigen Pizzen eine weitere Pizza kostenlos dazu und zeigen dazu ihren eigenen Gutschein vor der Bestellung an der Kassa vor. Gültig bis 30.11.2026.';
  assert.equal(groundedMaintenanceDescription(source,source,[source]),false);
  assert.equal(groundedMaintenanceDescription('Mit Gutschein kaufen Mitglieder zwei Pizzen und erhalten eine dritte gleichwertige Pizza gratis. Vor dem Bestellen an der Kassa vorzeigen; gültig bis 30.11.2026.',source,[source]),true);
  for(const text of ['Mit Gutschein gibt es 50 % Rabatt für Mitglieder.','<b>Mit Gutschein gibt es eine weitere Pizza gratis.</b>','Mehr unter https://example.com gibt es für alle.'])assert.equal(groundedMaintenanceDescription(text,source,[source]),false);
  assert.equal(groundedMaintenanceDescription('Mit Gutschein ist eine dritte Pizza kostenlos.', 'Nicht belegte Quelle', [source]),false);
});

test('missing OCR tools defer only coupon media with zero source requests and never approve it',async()=>{
  const old=process.env.COUPON_TOOLS_AVAILABLE;
  process.env.COUPON_TOOLS_AVAILABLE='0';
  try {
    const result=await verifyOfficialFoodDeal({originSource:'power-official-food',source:'NORDSEE',url:'https://www.nordsee.com/at/coupons',evidence:{media:{url:'https://www.nordsee.com/at/coupons/pdf'}}},{fetchPage:()=>assert.fail('no source request')});
    assert.equal(result.ok,false);
    // A fabricated source identity cannot bypass either the allowlist or media gate.
    assert(['untrusted-merchant','coupon-tools-unavailable'].includes(result.reason));
    const media=await extractCouponMediaOffers('<a href="https://www.nordsee.com/at/coupons/pdf">PDF</a>',{url:'https://www.nordsee.com/at/coupons',couponMedia:'nordsee-at-v1'}, {fetchAsset:()=>assert.fail('no media download')});
    assert.equal(media.deals.length,0);
    assert.equal(media.assets[0].status,'deferred');
  } finally {if(old===undefined)delete process.env.COUPON_TOOLS_AVAILABLE;else process.env.COUPON_TOOLS_AVAILABLE=old;}
});

test('Vienna schedule recovers a late or missing trigger only once per due slot, including across midnight and DST',()=>{
  const scheduled = (iso, lastCompleted) => viennaQualitySlot({event:'schedule', now:new Date(iso), lastCompleted});
  for (const [date, noonUtc] of [['2026-11-06','11'], ['2027-07-06','10']]) {
    const noon = `${date}T12:13`;
    const first = scheduled(`${date}T${noonUtc}:14:00Z`);
    assert.deepEqual(first,{run:true,slot:noon,reason:'due'});
    const backup = new Date(Date.parse(`${date}T${noonUtc}:14:00Z`) + 3 * 3600000).toISOString();
    assert.equal(scheduled(backup).slot,noon);
    assert.deepEqual(scheduled(backup,noon),{run:false,slot:noon,reason:'already-completed'});
  }
  const afterMidnight = '2026-11-10T23:55:26Z';
  const evening = '2026-11-10T20:13';
  assert.deepEqual(scheduled(afterMidnight,'2026-11-10T12:13'),{run:true,slot:evening,reason:'due'});
  assert.equal(scheduled(afterMidnight,evening).run,false);
  assert.equal(scheduled('2026-11-11T11:14:00Z','2026-11-10T12:13').slot,'2026-11-11T12:13');
  assert.equal(qualitySlotReceipt(evening,'',new Date(afterMidnight)),evening);
  assert.equal(qualitySlotReceipt(evening,'2026-11-10T12:13',new Date(afterMidnight)),evening);
  assert.equal(qualitySlotReceipt('', '2099-11-10T12:13',new Date(afterMidnight)),'');
  assert.deepEqual(viennaQualitySlot({event:'push',now}),{run:true,slot:'',reason:'on-change-or-manual'});
});

test('the extra quality schedule skips absent or expired free-credit windows',()=>{
  const schedule='37 5,8,11,14,17,20,23 17-20 11 *';
  const creditPolicy={astraEnrichment:{notBefore:'2026-11-17T07:30:00Z',rollingDayLimitUsd:38},
    expiresAt:'2026-11-20T08:10:11Z'};
  const run=iso=>viennaQualitySlot({event:'schedule',schedule,creditPolicy,now:new Date(iso)});
  assert.deepEqual(run('2026-11-17T05:37:00Z'),{run:false,slot:'',reason:'grant-window-ended'});
  assert.deepEqual(run('2026-11-17T08:37:00Z'),{run:true,slot:'',reason:'astra-enrichment'});
  assert.deepEqual(run('2026-11-20T08:37:00Z'),{run:false,slot:'',reason:'grant-window-ended'});
  assert.equal(run('2027-11-17T08:37:00Z').run,false);
});

test('quality checks are advisory and never grant approval based on model or map success',()=>{
  const deal={id:'test',title:'Gratis Kaffee mit Gutschein',brand:'Cafe',description:'Nur mit Gutschein',validOn:'2026-11-07',caption:'Gratis Kaffee mit Gutschein am 07.11.2026'};
  const before=JSON.stringify(deal);
  const good=inspectSourceBackedQuality(deal,{mapReview:{status:'mapped',locationIds:['known']},today:'2026-11-06'});
  assert.equal(good.issues.length,0);
  assert.equal(good.automaticPublicationAllowed,false);
  const bad=inspectSourceBackedQuality({...deal,validOn:'2026-02-31',description:''},{mapReview:{status:'needs-review'}});
  assert(bad.issues.some(r=>r.code==='invalid-date'));
  assert(bad.issues.some(r=>r.code==='map-incomplete'));
  assert.equal(JSON.stringify(deal),before);
});

test('image reviews are content-addressed, bounded and cannot claim photo rights or change photos',()=>fixture(async({cwd})=>{
  fs.mkdirSync(path.join(cwd,'docs/assets'),{recursive:true});
  fs.writeFileSync(path.join(cwd,'docs/assets/fixture.webp'),Buffer.from('offline-image-fixture'));
  const deal={title:'Burger',brand:'Test'},photo={src:'/assets/fixture.webp',alt:'Symbolfoto: Burger'};
  const legacyKey=photoDigest(JSON.stringify([3,photoDigest(Buffer.from('offline-image-fixture')),
    {...deal,category:'',description:'',alt:photo.alt}]));
  const historical={status:'symbolic-match',model:'gpt-6.1-terra',checkedAt:now.toISOString()};
  const cache={[legacyKey]:historical};
  let calls=0;
  const request=async(_url,init)=>{calls++;const body=JSON.parse(init.body);assert.equal(body.model,'gpt-6.2-sol');assert.equal(body.reasoning_effort,'max');assert.equal(body.max_completion_tokens,8192);const context=JSON.parse(body.messages[1].content[0].text);assert('description' in context);assert('category' in context);return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({matchesProduct:true,emptyTableOrPackaging:false,uncertain:false})}}]});};
  const result=await reviewPhoto(deal,photo,{root:cwd,cache,now,request});
  assert.equal(result.model,'gpt-6.2-sol');assert.equal(result.reasoningEffort,'max');
  assert.deepEqual(cache[legacyKey],historical);assert.equal(Object.keys(cache).length,2);
  assert.equal(result.provesMerchantPhoto,false);assert.equal(result.automaticReplacement,false);
  await reviewPhoto(deal,photo,{root:cwd,cache,now,request});assert.equal(calls,1);
  await reviewPhoto({...deal,title:'Pizza'},photo,{root:cwd,cache,now,request});assert.equal(calls,2);
  await reviewPhoto({...deal,description:'Nur veganer Burger'},photo,{root:cwd,cache,now,request});assert.equal(calls,3,'product details invalidate a former image match');
  await reviewPhoto({...deal,description:'Nur veganer Burger'},photo,{root:cwd,cache,now,request,allowNew:false});assert.equal(calls,3,'cached reviews remain usable with model requests disabled');
  assert.equal((await reviewPhoto(deal,{src:'/assets/../../private.webp'},{root:cwd,cache,now,request})).status,'invalid-image-path');
}));

test('public byte matches still fail if a removed campaign survives in the feed or at a shared map location', () => fixture(async ({ cwd, put }) => {
  const old = { id:'coupon-old', title:'Angebot', approvedAt:'2026-11-01', validUntil:'2026-11-04' };
  put('reviews/automatic-deal-maintenance-state.json',{hidden:[{id:old.id,originalDeal:old,validUntil:old.validUntil}]});
  put('docs/deal-of-the-day.json',{}); put('docs/deal-of-the-week.json',{});
  const verify = async (deals, ids) => {
    put('docs/deals.json',{deals});
    put('docs/deal-map-locations.json',{locations:[{dealIds:['kept'],automaticDealIds:ids}]});
    return verifyPublicQuality({root:cwd, attempts:1,
      request:async url => new Response(fs.readFileSync(path.join(cwd,'docs',new URL(url).pathname)))});
  };
  assert.equal((await verify([], [old.id])).removals.errors[0].reason, 'removed-deal-on-public-map');
  assert.equal((await verify([old], [])).status, 'publication-not-confirmed');
  assert.equal((await verify([{...old,title:'Nachträglich redigierter Titel'}], [])).status, 'publication-not-confirmed');
  assert.equal((await verify([{...old,validUntil:'',description:'Alte Kampagne ohne Periodenfeld'}], [])).status, 'publication-not-confirmed');
  assert.equal((await verify([], [])).status, 'publicly-verified');
  assert.equal((await verify([{...old,validUntil:'2026-12-02'}], [old.id])).status, 'publicly-verified');
}));

const headlineSource='Gratis Kaffee mit Gutschein im Café Wien.';
const originalHeadline='Unser guter Wiener Kaffee wird euch bei dieser besonderen Aktion schmecken';
const firstTitle='Gratis Kaffee im Café Wien mit Gutschein', secondTitle='Gratis Kaffee mit Gutschein';
const titleExample={id:'title-case',title:originalHeadline,metaGraphCaption:headlineSource,
  description:'Bei Vorlage des Gutscheins ist der Kaffee im Café Wien gratis.',validUntil:'2026-11-07'};
const bothTitles={title:firstTitle,quote:headlineSource,shorterTitle:secondTitle};
const titleReply=data=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(data)}}]});
function titleTrial(draft,verdict,run){
  return fixture(async({cwd,put})=>{
    put('docs/deals.json',{deals:[titleExample]});
    const calls=[];
    const request=async(_url,init)=>{
      const body=JSON.parse(init.body);
      const payload=JSON.parse(body.messages[1].content);
      calls.push({payload,schema:body.response_format.json_schema.schema,cap:body.max_completion_tokens});
      return titleReply(payload.patch?verdict:draft);
    };
    const check=()=>maintainFeedFile({cwd,now,allowAi:true,apply:true,request});
    const result=await check();
    assert.ok(calls.length<=2);
    assert.ok(calls.every(c=>c.cap===8192));
    assert.equal(result.report.ai.attempted,1);
    const diagnostic=result.report.enrichment[0].titleDecision;
    assert.deepEqual(result.state.checks[0].titleDecision,diagnostic);
    await run({result,diagnostic,calls,check,put});
  });
}

test('overlong primary uses a shorter title in the same editor call with independent verification',()=>
  titleTrial({...bothTitles,title:'Nur heute bekommt ihr mit dem besonderen Gutschein gratis Kaffee in Wien im Café'},
    {supported:true,rejection:'none'},async({result,diagnostic,calls,check,put})=>{
      assert.equal(calls.length,2);
      assert.ok(calls[0].schema.required.includes('shorterTitle'));
      assert.deepEqual(calls[1].payload.patch,{title:secondTitle});
      assert.equal(calls[1].payload.shorterPatch,undefined);
      assert.equal(calls[1].payload.quote,headlineSource);
      assert.deepEqual(result.deals,[{...titleExample,title:secondTitle}]);
      assert.equal(diagnostic.primary,'title-too-long');
      assert.equal(diagnostic.selected,'shorter');
      assert.equal(result.report.titleAudit.flagged,0);
      put('docs/deals.json',{deals:[titleExample]});
      assert.deepEqual((await check()).deals,result.deals);
      assert.equal(calls.length,2,'no transport on replay');
    }));

test('a shorter title can replace a vetoed primary only with a separate affirmative decision',()=>
  titleTrial(bothTitles,{supported:false,rejection:'unsupported-benefit',shorterSupported:true,shorterRejection:'none'},
    ({result,diagnostic,calls})=>{
      assert.equal(calls.length,2);
      assert.deepEqual(calls[1].payload.patch,{title:firstTitle});
      assert.deepEqual(calls[1].payload.shorterPatch,{title:secondTitle});
      assert.ok(calls[1].schema.required.includes('shorterSupported'));
      assert.equal(diagnostic.primary,'verifier-unsupported-benefit');
      assert.equal(diagnostic.shorter,'verified');
      assert.equal(result.deals[0].title,secondTitle);
    }));

test('a refusal, unsafe evidence or a missing independent vote never clears the alternate wording',async()=>{
  for(const verdict of [
    {supported:false,rejection:'missing-restriction'},
    {supported:true,rejection:'none',shorterSupported:false,shorterRejection:'unsafe-input'},
    {supported:true,rejection:'none',shorterSupported:false,shorterRejection:'contradictory-source'},
    {supported:false,rejection:'unsafe-input',shorterSupported:true,shorterRejection:'none'},
    {supported:false,rejection:'contradictory-source',shorterSupported:true,shorterRejection:'none'},
    {supported:false,rejection:'wrong-product',shorterSupported:false,shorterRejection:'incorrect-price-or-quantity'},
    {supported:false,rejection:'incomplete-offer',shorterSupported:'yes',shorterRejection:'none'},
    {supported:false,rejection:'private model output',shorterSupported:true,shorterRejection:'none'}
  ])await titleTrial(bothTitles,verdict,async({result,calls,check,put})=>{
    assert.deepEqual(result.deals,[titleExample]);
    assert.equal(result.state.checks[0].outcome,'no-safe-patch');
    assert.doesNotMatch(JSON.stringify([result.report,result.state.checks]),/private model output|Gratis Kaffee/);
    result.state.checks[0].titleDecision.untrusted='private model output';
    put('reviews/automatic-deal-maintenance-state.json',result.state);
    const retry=await check();
    assert.equal(retry.report.enrichment[0].reason,'model-cooldown');
    assert.equal(retry.report.enrichment[0].lastTitleDecision.primary,result.state.checks[0].titleDecision.primary);
    assert.doesNotMatch(JSON.stringify(retry.report),/private model output/);
    assert.equal(calls.length,2);
  });
});

test('missing coupon, invented amount, clipped text and different promotion cannot reach the verifier',async()=>{
  for(const [shorterTitle,reason] of [['Gratis Kaffee im Café','missing-restriction'],['Kaffee 3 € mit Gutschein','unsupported-claim'],
    ['Gratis Kaffee mit','invalid-title-ending-or-markup'],['Kaffee mit Gutschein und …','incomplete-title']]){
    await titleTrial({...bothTitles,title:originalHeadline+'!',shorterTitle},{supported:true},({result,calls,diagnostic})=>{
      assert.deepEqual(result.deals,[titleExample]);
      assert.equal(calls.length,1);
      assert.equal(diagnostic.shorter,reason);
    });
  }
});

test('the full-feed title audit includes protected content and needs neither model slots nor a token',()=>fixture(async({cwd,put})=>{
  const protectedItem={...titleExample,id:'owner',liveEditedFields:['title']};
  const deals=[titleExample,protectedItem,{...titleExample,id:'ready',title:secondTitle}];
  put('docs/deals.json',{deals});
  delete process.env.OPENAI_API_KEY;
  const result=await maintainFeedFile({cwd,now,allowAi:true,apply:true,request:()=>assert.fail('offline only')});
  assert.deepEqual(result.deals,deals);
  const audit=result.report.titleAudit;
  assert.equal(audit.checked,3);
  assert.equal(audit.flagged,2);
  assert.equal(audit.clear,1);
  assert.equal(audit.protected,1);
  assert.equal(audit.issues.find(r=>r.id==='owner').status,'protected-fields');
  assert.equal(audit.issues.find(r=>r.id===titleExample.id).status,'model-disabled-for-this-run');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd,'docs/automatic-deal-maintenance-report.json'))).titleAudit,audit);
  assert.equal(result.report.ai.attempted,0);
}));

test('provider failures keep their stage and category, never provider text',()=>fixture(async({cwd,put})=>{
  put('docs/deals.json',{deals:[titleExample]});
  let calls=0;
  const result=await maintainFeedFile({cwd,now,allowAi:true,apply:true,request:async()=>++calls===1
    ?titleReply(bothTitles):new Response('private API text',{status:429})});
  assert.equal(calls,2);
  assert.equal(result.report.ai.deferred,1);
  assert.deepEqual(result.deals,[titleExample]);
  assert.equal(result.state.checks[0].titleDecision.failure,'rate-limited');
  assert.equal(result.state.checks[0].titleDecision.stage,'verification');
  assert.doesNotMatch(JSON.stringify([result.report,result.state.checks]),/private API text/);
}));

test('a shorter title is never replayed after an approval, source, image or status change',()=>
  titleTrial({...bothTitles,title:originalHeadline+'!'},{supported:true,rejection:'none'},({result,calls})=>{
    assert.equal(result.deals[0].title,secondTitle);
    for(const changed of [{pipelineLifecycle:{manualDecision:'rejected'}},{validity:{status:'invalid'}},
      {metaGraphIsRepost:true},{isBusiness:true},{liveForceKeep:true},{photoUrl:'https://example.org/new.jpg'},
      {ownerUsername:'another'},{evidence:{isReshare:true}},{approvedAt:now.toISOString()}]){
      const current={...titleExample,...changed};
      const next=maintainDeals([current],{now,state:result.state,policy});
      assert.deepEqual(next.deals,[current]);
    }
    const expired=maintainDeals([titleExample],{now:new Date('2026-11-08T11:00:00Z'),
      state:result.state,policy:{...policy,automaticExpiry:false}});
    assert.ok(!expired.deals.some(row=>row.title===secondTitle));
    assert.equal(calls.length,2);
  }));

test('a shortened replacement cannot pass a partial verdict',()=>
  titleTrial({...bothTitles,title:originalHeadline+'!'},{supported:true},({result})=>{
    assert.deepEqual(result.deals,[titleExample]);
    assert.equal(result.report.enrichment[0].titleDecision.shorter,'verifier-rejected');
  }));

test('a stale derived v1 feed fails readback even if the original is intact',()=>fixture(async({cwd,put})=>{
  const { buildAppFeed } = await import('./build-app-feed.mjs');
  const source = JSON.parse(fs.readFileSync(new URL('../docs/deals.json', import.meta.url), 'utf8'));
  put('docs/deals.json',source);
  put('docs/deal-map-locations.json',{locations:[]});
  for (const file of ['deal-of-the-day.json','deal-of-the-week.json']) put('docs/'+file,{});
  let bytes=JSON.stringify(buildAppFeed(source))+'\n';
  const request = async url => new Response(new URL(url).pathname === '/deals-app.json' ? bytes
    : fs.readFileSync(path.join(cwd,'docs',new URL(url).pathname)));
  assert.equal((await verifyPublicQuality({root:cwd, request, attempts:1})).status,'publicly-verified');
  bytes='{}';
  const stale=await verifyPublicQuality({root:cwd, request, attempts:1});
  assert.equal(stale.status,'publication-not-confirmed');
  assert.deepEqual(stale.checks.filter(row=>!row.exact).map(row=>row.file),['deals-app.json']);
}));

test('quality separates Austrian calendar dates, absolute instants and internal review deadlines',()=>{
  const codes=deal=>inspectSourceBackedQuality(deal,{today:'2026-11-06'}).issues.map(i=>i.code);
  for (const validUntil of ['2026-11-05T23:59:59.999Z','2026-11-05T00:00:00.000Z','2026-11-05']) {
    assert(!codes({validUntil}).includes('invalid-date'));
    assert(codes({validUntil}).includes('stored-end-past'));
    for (const extra of [{expiryKind:'review-ttl'},{expiresSource:'short-review-ttl'},{expiryEstimated:true}]) {
      assert(codes({validUntil,...extra}).includes('period-unconfirmed'));
      assert(!codes({validUntil,...extra}).includes('stored-end-past'));
    }
  }
  assert(!codes({validUntil:'2026-11-05T23:30:00Z'}).includes('stored-end-past'));
  for(const validUntil of ['2026-02-29T12:00:00Z','2026-11-06T24:00:00Z','2026-11-05T23:30:00','bad',1])
    assert(codes({validUntil}).includes('invalid-date'));
  assert(codes({validFrom:'2026-11-06T15:00:00Z',validUntil:'2026-11-06T15:00:00+01:00'}).includes('conflicting-period'));
  assert(!codes({validFrom:'2026-11-06T15:00:00Z',validUntil:'2026-11-06'}).includes('conflicting-period'));
  assert(codes({validOn:'2026-11-07',validUntil:'2026-11-06'}).includes('conflicting-period'));
});
