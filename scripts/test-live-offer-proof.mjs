import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runLiveDealIntegrity, finalizeIntegrityStatus, INTEGRITY_STATE, INTEGRITY_REPORT, INTEGRITY_STATUS } from './live-deal-integrity.mjs';
import { createMaintenanceSourceEntry } from './refresh-maintenance-evidence.mjs';
import { proofCounts } from './live-offer-proof.mjs';
import { flightOfferProof } from './flight-offer-proof.mjs';
const now = new Date('2026-12-14T11:00:00Z');
const url = 'https://www.preisjaeger.at/deals/coffee-fixture-123456';
const cafe = { id:'testcoffee', brand:'Café Beispiel', title:'Kaffee für 2,50 €', description:'Kaffee für 2,50 €',
  url, approvedAt:'2026-12-13T10:00:00.000Z', expiryKind:'unknown' };
const text = 'Kaffee für €2,50 im Café Beispiel.';
const entry = createMaintenanceSourceEntry(cafe, { sourceUrl:url, caption:text }, now);
const sha = value => createHash('sha256').update(value).digest('hex');
function setup(t, deals) {
  const root = mkdtempSync(join(tmpdir(),'source-proof-test-'));
  t.after(() => rmSync(root,{ recursive:true, force:true }));
  for (const dir of ['docs','reviews']) mkdirSync(join(root,dir));
  const read = path => JSON.parse(readFileSync(join(root,path),'utf8'));
  const put = (path,value) => writeFileSync(join(root,path),JSON.stringify(value));
  const cache = value => put('reviews/maintenance-source-evidence.json',{ version:1, entries:{ [url]:value } });
  put('reviews/live-deal-integrity-policy.json',{ version:1,enabled:true,expectedCheckIntervalMinutes:60 });
  put('reviews/automatic-maintenance-policy.json',{ version:1,enabled:true,automaticExpiry:true,automaticLocalCopy:false,maxAiCandidatesPerRun:0 });
  put('docs/deals.json',{ deals });
  const run = (offset = 0,apply = true) => runLiveDealIntegrity({ root, now:new Date(+now+offset), apply });
  return { root,read,put,run,cache };
}

test('every published offer gets a private receipt, source time stays immutable, status is aggregate only',async t => {
  const other = { id:'community:123',brand:'Venue',url:'https://example.org/path?key=private-value',title:'Kuchen für 4 €',
    description:'Sonderaktion',submittedContent:{ text:'sensitive draft' },pipelineLifecycle:{manualDecisionUser:'secret reviewer'} };
  const { read,run,cache,put } = setup(t,[cafe,other]);
  cache(entry);
  const a = await run(), state = read(INTEGRITY_STATE), status = read(INTEGRITY_STATUS);
  assert.equal(a.changed,false);
  assert.deepEqual(status.sourceAssessment,{ current:1, original:0, partial:1, conflict:0, open:1, missingEvidence:1 });
  assert.equal(state.offerReceipts.length,2);
  assert.equal(state.offerArchives.length,2);
  assert.equal(state.offerArchives[1].reference,null);
  assert.doesNotMatch(JSON.stringify(state.offerArchives), /private-value|sensitive draft|secret reviewer|Café Beispiel/);
  assert.deepEqual(state.offerReceipts[0].claim.titleFacts,['eur=2.50']);
  assert.equal(state.offerReceipts[0].evidence.sourceHash,sha(text));
  assert.equal(state.offerReceipts[1].evidence,null);
  assert.doesNotMatch(JSON.stringify(state.offerReceipts), /private-value|sensitive draft|secret reviewer|Café Beispiel/);
  assert.doesNotMatch(JSON.stringify(status),/receipt|community:|example.org|coffee-fixture|testcoffee/i);
  await run(5000);
  assert.deepEqual(read(INTEGRITY_STATE),state);
  await run(86400001);
  assert.equal(read(INTEGRITY_STATUS).sourceAssessment.original,1);
  assert.deepEqual(read(INTEGRITY_STATE),state);
  for (const patch of [{status:'blocked'}, {text:'Andere Bedingungen'}, {url:'https://example.org/other'},
    {brand:'Andere Marke'}, {approvalSourceEvidence:{...entry.approvalSourceEvidence,blockingReason:'restricted'}}]) {
    cache({...entry,...patch});
    assert.equal((await run(86400002,false)).report.sourceAssessment.partial,2);
  }
  cache(entry);
  for (const patch of [{approvedAt:'2026-12-13T09:00:00.000Z'}, {title:'Kaffee für 4 €'}, {validUntil:'2026-12-18'}]) {
    put('docs/deals.json',{deals:[{...cafe,...patch}]});
    assert.equal((await run(86400002,false)).report.sourceAssessment.partial,1);
  }
  state.offerReceipts[0].evidence.verifiedAt = '2026-12-14T11:00:01.000Z';
  put(INTEGRITY_STATE,state);
  await assert.rejects(run(1000),/Damaged offer receipt/);
});

test('verified conflicts and uncertain periods remain distinct and never authorize evidence-only changes',async t => {
  const {run,put,cache} = setup(t,[{...cafe,title:'Kaffee für 1 €',forceKeep:true}]);
  cache(entry);
  const conflict = await run();
  assert.equal(conflict.report.sourceAssessment.conflict,1);
  assert.equal(conflict.deals[0].title,'Kaffee für 1 €');
  for (const patch of [{validOn:'2026-12-15'},{validFrom:'2026-12-15'}, {expires:'2026-12-13T23:59:59Z'},
    {validity:{expiryDate:'2026-12-12'}}, {validUntil:'2026-02-31'}, {validFrom:'2026-12-17',validUntil:'2026-12-16'}]) {
    put('docs/deals.json',{deals:[{...cafe,...patch}]});
    assert.equal((await run(0,false)).report.sourceAssessment.current,0);
  }
  assert.throws(() => proofCounts([{level:'maybe'}]),/Invalid source assessment/);
});

test('final status rejects missing IDs, altered counts and changed source identity after the audit',async t => {
  const {root,put,run,cache,read} = setup(t,[cafe]);
  cache(entry);
  await run();
  const report = read(INTEGRITY_REPORT), final = () => finalizeIntegrityStatus({root,now});
  put(INTEGRITY_REPORT,{...report,sourceAssessment:{...report.sourceAssessment,rows:[]}});
  assert.throws(final,/every deal exactly once/);
  put(INTEGRITY_REPORT,{...report,sourceAssessment:{...report.sourceAssessment,current:100}});
  assert.throws(final,/counts/);
  put(INTEGRITY_REPORT,report);
  put('docs/deals.json',{deals:[{...cafe,metaGraphMediaId:'123'}]});
  assert.throws(final,/no longer matches/);
});

function trip() {
  const bookingUrl = 'https://www.ryanair.com/gb/en/trip/flights/select?adults=1&teens=0&children=0&infants=0&originIata=VIE&destinationIata=EDI&dateOut=2027-01-25&dateIn=2027-01-30&isReturn=true&discount=0&promoCode=';
  const record = { id:'flight-abc', brand:'Ryanair',category:'reisen',type:'rabatt',source:'Flights Vienna',
    title:'Hin & zurück nach Edinburgh ab €73.23',description:'Ryanair: Roundtrip Wien -> Edinburgh, United Kingdom · 5 Tage · 2027-01-25 → 2027-01-30',
    pubDate:'2026-12-07T20:25:05.723Z', url:bookingUrl,
    flight:{provider:'Ryanair',destination:{airportCode:'EDI',city:'Edinburgh',country:'United Kingdom'},
      tripDurationDays:5,price:{value:73.23,formatted:'€73.23',currencyCode:'EUR'},
      outbound:{departureDate:'2027-01-25'},inbound:{departureDate:'2027-01-30'},bookingUrl} };
  const deal = { ...structuredClone(record), approvedAt:'2026-12-07T20:51:21.065Z',validUntil:'2027-01-25',
    expires:'2027-01-25T23:59:59.999Z',expiryKind:'end',pipelineLifecycle:{manualDecision:'approved',stage:'published'} };
  const pendingFlights = {source:'Flights Vienna',generatedAt:record.pubDate,totalDeals:1,errors:[],providers:['Ryanair'],deals:[record]};
  return { deal, pendingFlights };
}

test('flight prices need an independent quote, correct trip, travellers, fare, dates and copy',() => {
  const {deal,pendingFlights} = trip();
  const check = (d,feed) => flightOfferProof(d,{now,pendingFlights:feed}).level;
  assert.equal(check(deal),'partial');
  assert.equal(check(deal,pendingFlights),'original');
  assert.equal(check(deal,{...pendingFlights,deals:[deal]}),'partial');
  for (const change of [d => d.flight.price.value++,d => d.flight.price.currencyCode = 'USD',
    d => d.flight.outbound.departureDate = '2027-01-28',d => d.title += ' gratis',
    d => d.approvedAt = '2026-11-30T00:00:00.000Z',d => d.validUntil = '2027-01-26',
    d => d.url = d.flight.bookingUrl = d.url.replace('adults=1','adults=2')]) {
    const copy = structuredClone(deal); change(copy);
    assert.equal(check(copy,pendingFlights),'partial');
  }
});

test('rotated flight export keeps only matched original and never overwrites a newer different price',async t => {
  const {deal,pendingFlights} = trip(), {run,put} = setup(t,[deal]);
  const feed = 'docs/deals-pending-flights.json';
  put(feed,pendingFlights);
  assert.equal((await run()).report.sourceAssessment.original,1);
  put(feed,{});
  assert.equal((await run(1000)).report.sourceAssessment.original,1);
  pendingFlights.deals[0].id = 'flight-xyz';
  pendingFlights.deals[0].flight.price = {value:85,formatted:'€85.00',currencyCode:'EUR'};
  put(feed,pendingFlights);
  const old = structuredClone(pendingFlights);
  old.deals[0].pubDate = old.generatedAt = '2026-11-01T10:00:00.000Z';
  assert.equal(flightOfferProof(deal,{now,pendingFlights:old}).change,undefined);
  const first = (await run(2000)).report.sourceAssessment;
  assert.equal(first.partial,1);
  assert.equal(first.rows[0].change.observedCents,8500);
  assert.equal(first.rows[0].change.approvedCents,7323);
  put(feed,{});
  const rotated = (await run(3000)).report.sourceAssessment;
  assert.equal(rotated.partial,1);
  assert.deepEqual(rotated.rows,first.rows);
});
