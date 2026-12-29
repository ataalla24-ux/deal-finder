import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {collectorState} from '../scraper/discovery-collector-state.js';
import {openPageIntake} from '../scraper/discovery-page-work.js';
import {main as vouchers,voucherRedirectTarget} from '../scraper/gutscheine-scraper.js';
import {runMemberBenefitsScraper,dedupeDeals} from '../scraper/member-benefits-scraper.js';
import {discoveryCandidateHash,selectedVoucherDeals} from '../scraper/discovery-work-handoff.js';
import {discoveryReceiptKey} from '../scraper/discovery-work-state.js';
function setup(t,source,payload,now=new Date('2026-12-18T07:00:00Z')){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'benefit-work-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'docs'));const versions=[];
 const work=collectorState(source,payload,{now,save:value=>versions.push(structuredClone(value))});
 return {root,work,versions,intake:openPageIntake(source,{work,now})};
}
const card=(id,valid=true)=>'<div class="block flex-col" data-voucher-id="voucher-id:'+id+'"><img title="Wolt Gutscheine" />'+
 (valid?'<h3>20 % Wolt Gutschein '+id+'</h3>':'<h3>Unlesbare Aktionsgrafik</h3>')+'<span>Gültig bis: 31.12.2099</span></div>';
test('all voucher cards precede filtering, mixed unreadable cards stay separate, requests unchanged',async t=>{
 const x=setup(t,'gutscheine');let calls=0;
 const html=Array.from({length:85},(_,i)=>card(1000+i)).join('')+card(9000,false);
 await vouchers({...x,get:async()=>{calls++;return html;}});
 const result=JSON.parse(fs.readFileSync(path.join(x.root,'docs/deals-pending-gutscheine.json')));
 assert.equal(calls,3);assert.equal(result.deals.length,85);
 assert.equal(x.versions[0].queue.length,1);assert.equal(x.versions[0].outbox.length,0);
 assert.equal(x.work.outgoing().length,85);
 assert.ok(x.work.pending().some(r=>r.reason==='media-or-evidence-missing'));
 assert.doesNotMatch(JSON.stringify(result),/_discoveryWork/);
});
test('completed unchanged voucher pages keep their original observation date on a later run',async t=>{
 const x=setup(t,'gutscheine');const html=card(1234);
 await vouchers({...x,get:async()=>html});
 const original=JSON.parse(fs.readFileSync(path.join(x.root,'docs/deals-pending-gutscheine.json'))).deals[0];
 const payload=structuredClone(x.work.store);
 for(const row of payload.outbox)payload.receipts[discoveryReceiptKey(row.key,row.version)]={key:row.key,version:row.version,
  firstSeenAt:row.firstSeenAt,stage:'slack-delivered',at:'2026-12-18T07:01:00Z',slackTs:'1797577260.000001',
  candidateHash:discoveryCandidateHash(row.deal)};
 payload.outbox=[];
 const y=setup(t,'gutscheine',payload,new Date('2026-12-19T07:00:00Z'));y.work.checkpoint();
 const z=setup(t,'gutscheine',structuredClone(y.work.store),new Date('2026-12-20T07:00:00Z'));
 await vouchers({...z,get:async()=>html});
 const repeated=JSON.parse(fs.readFileSync(path.join(z.root,'docs/deals-pending-gutscheine.json'))).deals[0];
 assert.equal(repeated.pubDate,original.pubDate);
 assert.equal(repeated.evidence.couponOfferPeriod.capturedAt,original.evidence.couponOfferPeriod.capturedAt);
 assert.equal(discoveryCandidateHash(repeated),discoveryCandidateHash(original));
});
test('membership parser keeps more than 80 received offers per source, with existing carrier request paths',async t=>{
 const x=setup(t,'member-benefits');let reads=0;
 const html=Array.from({length:85},(_,i)=>'<h2>Kinowelt '+i+'</h2><p>20 % Rabatt auf alle Kinotickets für Mitglieder.</p>').join('');
 const result=await runMemberBenefitsScraper({...x,scope:'all',carrierPausePath:path.join(x.root,'pauses.json'),
  fetchPage:async()=>{reads++;return html;},fetchCarrierPage:async url=>({html:'<html></html>',finalUrl:url})});
 assert.equal(reads,2);assert.equal(result.deals.length,170);
 assert.equal(x.work.outgoing().length,170);assert.ok(x.work.pending().length>0);
 assert.doesNotMatch(JSON.stringify(result),/_discoveryWork/);
});
test('a failed private checkpoint stops additional voucher and membership fetches',async t=>{
 for(const source of ['gutscheine','member-benefits']){
  const x=setup(t,source);let calls=0;const work=collectorState(source,null,{save:()=>{throw Error('storage unavailable');}});
  const intake=openPageIntake(source,{work});
  if(source==='gutscheine')await assert.rejects(vouchers({...x,intake,get:async()=>{calls++;return card(1234);}}));
  else await assert.rejects(runMemberBenefitsScraper({...x,intake,scope:'carriers',carrierPausePath:path.join(x.root,'pauses.json'),
   fetchCarrierPage:async url=>{calls++;return {html:'<html></html>',finalUrl:url};}}));
  assert.equal(calls,1);
 }
});
test('voucher redirects cannot turn foreign content into trusted source evidence or loop indefinitely',()=>{
 assert.equal(voucherRedirectTarget('https://www.gutscheine.at/start','/offers',0),'https://www.gutscheine.at/offers');
 for(const url of ['https://evil.example/offer','http://www.gutscheine.at/offer','https://user:pass@gutscheine.at/offer','https://www.gutscheine.at:8443/offer'])
  assert.throws(()=>voucherRedirectTarget('https://www.gutscheine.at/start',url,0));
 assert.throws(()=>voucherRedirectTarget('https://www.gutscheine.at/start','/again',3));
});
test('identical membership titles cannot merge branch or period differences',()=>{
 const a={id:'a',source:'Membership',brand:'Cafe',title:'1+1 Kaffee',url:'https://example.invalid/offer',address:'Wien 1010',validUntil:'2026-12-20'};
 assert.equal(dedupeDeals([a,{...a,address:'Wien 1220'},{...a,validUntil:'2026-12-21'}]).length,3);
 assert.equal(dedupeDeals([a,{...a,qualityScore:99}]).length,1);
});

test('voucher source outages and unknown layouts preserve the last snapshot byte for byte',async t=>{
  for (const get of [async()=>{throw Error('HTTP 503');}, async()=>'<html>Maintenance</html>',
    async()=>'<template><p>Keine Gutscheine vorhanden</p></template>',
    async()=>'<p hidden>Keine Gutscheine vorhanden</p>',
    async()=>'<div>Keine Gutscheine verfügbar</div><script src="captcha"></script>']) {
    const x=setup(t,'gutscheine');
    const file=path.join(x.root,'docs/deals-pending-gutscheine.json');
    const original=JSON.stringify({lastUpdated:'2026-12-17',deals:[{id:'gs-123'}]});
    fs.writeFileSync(file,original);
    await assert.rejects(vouchers({...x,get}),/0 von 3 Seiten/);
    assert.equal(fs.readFileSync(file,'utf8'),original);
    assert.equal(x.work.outgoing().length,0);
  }
});
test('partial voucher update keeps only current offers from unread pages without refreshing or delivering them',async t=>{
  const now=new Date('2026-12-18T07:00:00Z');
  const x=setup(t,'gutscheine',null,now);
  const empty='<p>Derzeit keine Gutscheine verfügbar</p>';
  const file=path.join(x.root,'docs/deals-pending-gutscheine.json');
  const pages=[card(1001)+card(1002).replace('31.12.2099','18.12.2026'),card(1003),card(1004)];
  await vouchers({...x,now,get:async()=>pages.shift()});
  const first=JSON.parse(fs.readFileSync(file));
  const later=new Date('2026-12-18T23:10:00Z');
  const y=setup(t,'gutscheine',null,later);
  const updates=[null,card(1005),empty];
  await vouchers({...y,root:x.root,now:later,get:async()=>{
    const html=updates.shift();if(!html)throw Error('HTTP 503');return html;
  }});
  const next=JSON.parse(fs.readFileSync(file));
  assert.equal(next.status,'partial');
  assert.equal(next.retainedUnverified,1);
  assert.deepEqual(next.retainedVoucherIds,['1001']);
  assert.deepEqual(selectedVoucherDeals(next).map(d=>d.id),['gs-1005']);
  assert.deepEqual(selectedVoucherDeals({...next,retainedVoucherIds:[]}),[]);
  assert.deepEqual(next.deals.map(d=>d.id).sort(),['gs-1001','gs-1005']);
  assert.deepEqual(next.deals.find(d=>d.id==='gs-1001'),first.deals.find(d=>d.id==='gs-1001'));
  assert.deepEqual(y.work.outgoing().map(r=>r.deal.id),['gs-1005']);
  const z=setup(t,'gutscheine');
  await vouchers({...z,root:x.root,now:later,get:async()=>empty});
  const result=JSON.parse(fs.readFileSync(file));
  assert.equal(result.status,'completed');
  assert.deepEqual(result.deals,[]);
});

test('ÖAMTC keeps partner, URL and benefit on one card, excludes expired and out-of-area offers', async t => {
  const x = setup(t, 'member-benefits');
  const html = `
    <article><h3>Partner ohne Angebot</h3></article>
    <article><span>5 Gratis-Abfragen</span><h3>Automesse Salzburg</h3><p>10 % Rabatt auf Tickets.</p></article>
    <article><h3>Felsentherme Bad Gastein</h3><p>10 % Rabatt auf den Eintritt.</p></article>
    <article><h3>FlixBus</h3><p>10% Rabatt auf alle Tickets. Codes gültig für Reisen von 7. Jänner bis 18. Dezember 2026.</p></article>
    <article><a href="/vorteilspartner/museum"><h3>Museum Wien</h3><p>20 % Rabatt auf Tickets bis 29.12.2026.</p></a></article>
    <article><span>15 %</span><h3>Tournee Innsbruck</h3><p>15 % Rabatt auf Tickets auch in Wien bis 3. Jänner 2027.</p></article>
    <article hidden><h3>Versteckt</h3><p>10 % Rabatt auf Tickets.</p></article>`;
  const result = await runMemberBenefitsScraper({ ...x, scope: 'all', now: new Date('2026-12-29T17:00:00Z'),
    carrierPausePath: path.join(x.root, 'pauses.json'),
    fetchPage: async url => url.includes('oeamtc.at') ? html : '<main></main>',
    fetchCarrierPage: async url => ({ html: '<html></html>', finalUrl: url }) });
  assert.deepEqual(result.deals.map(d => d.brand).sort(), ['Museum Wien', 'Tournee Innsbruck']);
  const museum = result.deals.find(d => d.brand === 'Museum Wien');
  assert.equal(museum.url, 'https://www.oeamtc.at/vorteilspartner/museum');
  assert.doesNotMatch(museum.description, /15\s*%/);
});
