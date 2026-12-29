import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomBytes} from 'node:crypto';
import {normalizeDealWithGraphEvidence,validateAndDedupeDealsForSlack,acknowledgeSlackDiscovery} from '../scraper/slack-notify.js';
import {openCollectorState} from '../scraper/discovery-collector-state.js';
import {loadDiscoveryState} from '../scraper/discovery-work-state.js';
import {discoveryCandidateHash,createDiscoveryLookup} from '../scraper/discovery-work-handoff.js';
import {main as vouchers,parseDeals} from '../scraper/gutscheine-scraper.js';
import {openPageIntake} from '../scraper/discovery-page-work.js';
import {discoveryProcessingSummary,buildDiscoveryProcessingReport} from './discovery-work.mjs';

const now=new Date('2026-12-29T11:00:00.000Z');
const at=now.toISOString(),sentAt=new Date(+now+1000),slackTs=String(+sentAt/1000)+'.000123';
const sourceUrl='https://www.gutscheine.at/neue-gutscheine';
const html=(code=1001,end='31.12.2026',percent=25)=>'<div class="block flex-col" data-voucher-id="voucher-id:'+code+'">'+
  '<img title="Wolt Gutscheine" /><h3>'+percent+' % Wolt Gutschein '+code+'</h3><span>Gültig bis: '+end+'</span></div>';
const voucher=parseDeals(html(),{now,sourceUrl})[0];
function fixture(t) {
  const root=fs.mkdtempSync(join(tmpdir(),'slack-handoff-')),key=randomBytes(32).toString('hex');
  fs.mkdirSync(join(root,'docs'));
  const previous=process.env.DISCOVERY_STATE_KEY,durable=process.env.DISCOVERY_STATE_DURABLE;
  process.env.DISCOVERY_STATE_KEY=key;
  process.env.DISCOVERY_STATE_DURABLE='0';
  t.mock.method(globalThis,'fetch',async()=>assert.fail('offline only'));
  t.after(()=>{
    fs.rmSync(root,{recursive:true,force:true});
    if(previous===undefined)delete process.env.DISCOVERY_STATE_KEY;else process.env.DISCOVERY_STATE_KEY=previous;
    if(durable===undefined)delete process.env.DISCOVERY_STATE_DURABLE;else process.env.DISCOVERY_STATE_DURABLE=durable;
  });
  return {root,key,now};
}
const file=(root,source)=>join(root,'docs','deals-pending-'+source+'.json');
const read=(root,source='gutscheine')=>JSON.parse(fs.readFileSync(file(root,source),'utf8')).deals;
async function processed(raw,source) {
  const before=normalizeDealWithGraphEvidence(raw,source,new Map());
  const run=await validateAndDedupeDealsForSlack([before],{now,
    inspectDealUrlHealth:async url=>({ok:true,status:200,finalUrl:url,dateHints:{},contentHints:{}})});
  assert.equal(run.allowedDeals.length,1,JSON.stringify(run.validation.summary.reasonCounts));
  return {before,after:run.allowedDeals[0]};
}
for (const [source,card] of [
  ['gutscheine',voucher],
  ['meta-instagram',{id:'meta-ig-10012',brand:'Wiener Café',title:'25 % Rabatt auf Kaffee in Wien',
    description:'25 % Rabatt auf deinen Kaffee am Stephansplatz 1, 1010 Wien.',category:'kaffee',
    source:'Instagram',originSource:'Meta Instagram Business Discovery',url:'https://www.instagram.com/p/Dhhz_1mAAAA/',
    distance:'1010 Wien',type:'rabatt',pubDate:at,pubDateSource:'instagram.timestamp',viennaVerified:true,
    validUntil:'2026-12-31T23:59:59.999Z',expires:'2026-12-31T23:59:59.999Z',expiryKind:'end',expirySource:'content-date'}],
])test(source+' keeps the exact input through validation and confirms it only on a successful send',async t=>{
  const opts=fixture(t),work=openCollectorState(source,opts);
  work.stage(work.receive('version-1',{deal:card}),card);
  work.checkpoint();
  fs.writeFileSync(file(opts.root,source),JSON.stringify({deals:[card]}));
  const {before,after}=await processed(card,source);
  assert.notDeepEqual([before.expires,before.validUntil,before.validOn],[after.expires,after.validUntil,after.validOn]);
  const send=deal=>acknowledgeSlackDiscovery(deal,'slack-delivered',sentAt,opts.root);
  await send(after);
  const sent={...after,slackTs};
  for (const change of [{price:9},{branch:'Other'},{couponCode:'Other'},{minimumSpend:49},{conditions:'Others'},
    {validUntil:'2027-01-02'},{expires:'2026-12-31T23:59:00.000Z'},{validOn:'2026-12-30'},{validFrom:'2026-12-29'},
    {url:'https://example.invalid'},{id:'other'}]) await send({...sent,...change});
  assert.equal(loadDiscoveryState(source,opts).outbox.length,1);
  assert.equal((await send(sent)).acknowledged,1);
  assert.equal((await send(sent)).acknowledged,0);
  const state=loadDiscoveryState(source,opts);
  assert.equal(state.outbox.length,0);
  assert.equal(Object.values(state.receipts)[0].candidateHash,discoveryCandidateHash(card));
  assert.equal(Object.values(state.receipts)[0].slackTs,slackTs);
  assert.doesNotMatch(JSON.stringify(sent),/candidateHash|_discoveryWork|keyHash/);
});

async function collect(opts,body) {
  const intake=openPageIntake('gutscheine',opts);
  await vouchers({...opts,intake,get:async url=>url===sourceUrl?body:'<p>Derzeit keine Gutscheine verfügbar</p>'});
  return {deals:read(opts.root),state:loadDiscoveryState('gutscheine',opts)};
}

test('a changing list never reschedules an unchanged dated voucher, including after a confirmed delivery',async t=>{
  const opts=fixture(t),a=await collect(opts,html());
  const later={...opts,now:new Date(+now+3600000)};
  const b=await collect(later,html()+html(1002));
  assert.deepEqual(b.deals.find(d=>d.id===voucher.id),a.deals[0]);
  assert.equal(b.state.outbox.length,2);
  assert.equal(b.state.receipts && Object.keys(b.state.receipts).length,0);
  const {after}=await processed(a.deals[0],'gutscheine');
  const sent=new Date(+later.now+1000);
  await acknowledgeSlackDiscovery({...after,slackTs:String(+sent/1000)+'.000100'},'slack-delivered',sent,opts.root);
  const c=await collect({...opts,now:new Date(+now+7200000)},html()+'<!--other markup-->');
  assert.equal(c.state.outbox.length,1);
  assert.deepEqual(c.deals,a.deals);
  assert.equal(Object.keys(c.state.receipts).length,1);
  const d=await collect({...opts,now:new Date(+now+10800000)},html(1001,'31.12.2026',35));
  assert.equal(d.state.outbox.length,2);
  assert.notEqual(d.deals[0].pubDate,a.deals[0].pubDate);
  assert.equal(Object.keys(d.state.receipts).length,1);
});

test('older equivalent and explicitly expired captures retain evidence without inventing deliveries',async t=>{
  const opts=fixture(t);
  const first=await collect(opts,html()+html(1002,'29.12.2026')+html(1003,'unknown')+html(1004));
  const later={...opts,now:new Date(+now+3600000)};
  // Simulate the former collector creating a second handoff on a list change.
  const legacy=openPageIntake('gutscheine',later);
  const body=html()+'<!--changed-->',card=parseDeals(body,{sourceUrl,now:later.now})[0];
  const row=legacy.capture(sourceUrl,body,{url:sourceUrl});
  legacy.parsed(row,[card]);legacy.finish([card]);
  const next={...opts,now:new Date(+now+86400000)};
  const {state,deals}=await collect(next,html()+html(1004,'31.12.2026',35));
  assert.equal(deals.find(d=>d.id===voucher.id).pubDate,card.pubDate);
  assert.deepEqual(state.receipts,{});
  const held=state.queue.filter(r=>r.parked);
  assert.deepEqual(held.map(r=>r.reason).sort(),['review-window-ended','superseded-version']);
  for (const r of held) {
    const prior=first.state.outbox.find(s=>s.key===r.key && s.version===r.version);
    assert.deepEqual(r.item,prior.item);
    assert.equal(r.parkedCandidateHash,discoveryCandidateHash(prior.deal));
  }
  assert.equal(state.outbox.filter(r=>r.deal.id==='gs-1004').length,2);
  assert.ok(state.outbox.some(r=>r.deal.id==='gs-1003'));
  const summary=discoveryProcessingSummary('gutscheine',state,next.now);
  assert.equal(summary.counts.invalidRecords,0);
  assert.equal(summary.balanceStatus,'balanced');
  assert.equal(summary.counts.delivered,0);
});

test('a confirmed source receipt prevents duplicate sends even if the public queue write was lost',async t=>{
  const opts=fixture(t);
  await collect(opts,html());
  const {after}=await processed(voucher,'gutscheine');
  assert.equal((await acknowledgeSlackDiscovery({...after,slackTs},'slack-delivered',sentAt,opts.root)).acknowledged,1);
  const known=createDiscoveryLookup(opts).alreadyDelivered;
  assert.equal(known(voucher,'gutscheine',sentAt,30),true);
  assert.equal(known(voucher,'other',sentAt,30),false);
  assert.equal(known(voucher,'gutscheine',now,30),false);
  assert.equal(known(voucher,'gutscheine',new Date(+sentAt+31*86400000),30),false);
  assert.equal(known({...voucher,price:8},'gutscheine',sentAt,30),false);
  assert.equal(known({...voucher,submissionId:'private'},'gutscheine',sentAt,30),false);
  fs.rmSync(file(opts.root,'gutscheine'));
  assert.equal(createDiscoveryLookup(opts).alreadyDelivered(voucher,'gutscheine',sentAt,30),false);
  assert.equal(Object.keys(loadDiscoveryState('gutscheine',opts).receipts).length,1);
});

test('the public report distinguishes currently selected versions from retained references without exposing either',async t=>{
  const opts=fixture(t);
  await collect(opts,html()+html(1002));
  const pending=file(opts.root,'gutscheine');
  const before=JSON.parse(fs.readFileSync(pending));
  fs.writeFileSync(pending,JSON.stringify({...before,status:'partial',retainedVoucherIds:['1002'],retainedUnverified:1}));
  const report=buildDiscoveryProcessingReport({...opts,now:new Date(+now+86400000),expected:['gutscheine']});
  assert.deepEqual(report.sources[0].deliverySelection,{selected:1,notSelected:1,over24HoursSelected:1,over24HoursNotSelected:1});
  assert.equal(report.totals.awaitingDelivery,2);
  assert.equal(report.totals.delivered,0);
  assert.doesNotMatch(JSON.stringify(report),/Wolt|gs-100|https:/);
});

for (const [start, end, accept] of [
  ['00:00:00.000','23:59:59.999',true],
  ['14:00:00.000','23:59:59.999',false],
  ['00:00:00.000','18:00:00.000',false],
]) test('caption date projection preserves whole-day boundaries only '+start+' to '+end,async t=>{
  const opts=fixture(t),source='meta-instagram',work=openCollectorState(source,opts);
  const card={id:'meta-ig-10012',brand:'Wiener Café',title:'25 % Rabatt auf Kaffee in Wien',
    description:'Vom 28.12.2026 bis 31.12.2026 gibt es 25 % Rabatt auf Kaffee am Stephansplatz 1, 1010 Wien.',
    category:'kaffee',source:'Instagram',originSource:'Meta Instagram Business Discovery',
    url:'https://www.instagram.com/p/Dhhz_1mAAAA/',distance:'1010 Wien',type:'rabatt',pubDate:at,
    pubDateSource:'instagram.timestamp',viennaVerified:true,validFrom:'2026-12-28T'+start+'Z',
    validUntil:'2026-12-31T'+end+'Z',expires:'2026-12-31T'+end+'Z',expiryKind:'range',expirySource:'content-date'};
  work.stage(work.receive('version-1',{deal:card}),card);
  work.checkpoint();
  fs.writeFileSync(file(opts.root,source),JSON.stringify({deals:[card]}));
  const {after}=await processed(card,source);
  assert.equal(after.expirySource,'deal.caption.offer-window');
  assert.equal(after.validFrom,'2026-12-28');
  assert.equal(after.validUntil,'2026-12-31');
  const ack=deal=>acknowledgeSlackDiscovery({...deal,slackTs},'slack-delivered',sentAt,opts.root);
  await ack({...after,validUntil:'2027-01-01'});
  await ack({...after,expiresOriginal:'2026-12-30'});
  assert.equal(loadDiscoveryState(source,opts).outbox.length,1);
  assert.equal((await ack(after))?.acknowledged??0,accept?1:0);
});

test('a recurring weekday must survive as the exact display text, including after validation', async t=>{
  const opts=fixture(t),source='joe',work=openCollectorState(source,opts);
  const card={id:'joe-123',brand:'jö',source:'jö Bonus Club',type:'rabatt',category:'supermarkt',
    title:'jö äpp Day',description:'Jeden Dienstag 15 % Rabatt auf den Einkauf im Supermarkt in Wien.',
    url:'https://www.joe-club.at/',distance:'Wien',expires:'Jeden Dienstag',pubDate:at};
  work.stage(work.receive('version-1',{deal:card}),card);
  work.checkpoint();
  fs.writeFileSync(file(opts.root,source),JSON.stringify({deals:[card]}));
  const {after}=await processed(card,source);
  assert.equal(after.expiryKind,'recurring');
  const ack=deal=>acknowledgeSlackDiscovery({...deal,slackTs},'slack-delivered',sentAt,opts.root);
  await ack({...after,expiryDisplayText:'Jeden Samstag'});
  assert.equal(loadDiscoveryState(source,opts).outbox.length,1);
  assert.equal((await ack(after))?.acknowledged,1);
});
