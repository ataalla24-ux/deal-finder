import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { maintenanceEvidenceFor, refreshMaintenanceEvidence } from './refresh-maintenance-evidence.mjs';
import { buildRecoveryQueue, updatePublicationPilot, creditSnapshot, formatCreditSummary, writeOperationsReport, summarizeWestfieldCoverage,
  buildPublicationReviewPack, redemptionSummary, summarizeSourceReport, nativeImageSummary, buildEnrichmentQueue } from './server-operations-report.mjs';
import { auditServerQuality } from './server-quality-audit.mjs';
import { processDeals } from '../scraper/smart-summary.js';
import { normalizeDealRecord } from '../scraper/deal-normalization-utils.js';
import { MISSING_PRODUCT_PHOTO } from '../scraper/approval-restored-source-retry.js';

const now=new Date('2026-11-06T12:00:00Z'), url='https://www.drei.at/de/dreiplus/ersparnisse/cleverfit/';
const text='10 % Rabatt auf das Fitnessabo fuer neue Mitglieder. Alle Bedingungen.';
const row={url,brand:'clever fit',status:'verified',text,hash:createHash('sha256').update(text).digest('hex'),checkedAt:now.toISOString()};
const deal={id:'one',brand:'clever fit',url,title:'10 % Rabatt',description:''};
const mapContext={map:{locations:[]},reviewed:{},coverage:{deals:[]},today:'2026-11-06'};
const ready={id:'ready',brand:'Fixture Cafe',title:'Gratis Kaffee mit Gutschein',description:'Nur online einloesen.',
  distance:'Online',validOn:'2026-11-06',caption:'Gratis Kaffee mit Gutschein, nur am 06.11.2026.',url:'https://example.org/coffee'};
test('summaries never overwrite full conditions or protected descriptions; missing terms remain visibly missing',()=>{
  const full={...deal,description:'Zwei Doener kaufen und den dritten gratis bekommen. Nur vom 3. bis 30. November. Alle Sorten. Gueltig an zwei genannten Standorten, Ruessbergstrasse 9 und Wagramer Strasse 126 in Wien.'};
  assert.deepEqual(processDeals([full]).deals,[full]);
  const empty={...deal,slackEditedFields:['description']};
  assert.deepEqual(processDeals([empty]).deals,[empty]);
  const fragment={...full,description:'Owner note with a deliberate ending...',liveEditedFields:['description']};
  assert.equal(normalizeDealRecord(fragment).description,fragment.description);
  const slack={id:'fixture',brand:'Example',title:'Zu jedem Döner gibts ein leckeres Tiramisu gratis',description:'Manuell gepruefte Bedingungen.',slackEditedFields:['description']};
  assert.equal(normalizeDealRecord(slack).description,slack.description);
  const derived=processDeals([deal]).deals[0];
  assert.equal(derived.description,'');
  assert.deepEqual(processDeals([derived]).deals,[derived]);
});
test('official evidence is scoped to exact URL, merchant, hash, freshness and successful source read',()=>{
  assert.equal(maintenanceEvidenceFor([deal],{entries:{[url]:row}},now).size,1);
  for(const changed of [{url:'https://evil.test'}, {brand:'another'}, {hash:'other'}, {status:'deferred'},
    {checkedAt:'2026-11-04T12:00:00Z'}, {checkedAt:'2026-11-07T12:00:00Z'}, {checkedAt:'invalid'}]) {
    assert.equal(maintenanceEvidenceFor([deal],{entries:{[url]:{...row,...changed}}},now).size,0);
  }
});
test('failed source refresh replaces stale evidence and waits 24h, never making a paid or arbitrary URL request',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'maintenance-sources-'));
  try {
    for(const dir of ['docs','reviews'])fs.mkdirSync(path.join(root,dir));
    fs.writeFileSync(path.join(root,'docs/deals.json'),JSON.stringify({deals:[deal,{...deal,id:'other',url:'http://127.0.0.1/private'}]}));
    fs.writeFileSync(path.join(root,'reviews/maintenance-source-evidence.json'),JSON.stringify({entries:{[url]:row}}));
    let calls=0;
    const fetchPage=async value=>{calls++;assert.equal(value,url);throw Error('fixture secret');};
    const result=await refreshMaintenanceEvidence({root,now,fetchPage});
    assert.equal(calls,1);assert.equal(result.cache.entries[url].status,'deferred');
    assert.equal(result.report.unresolved.length,2);
    assert(!JSON.stringify(result).includes('secret'));
    await refreshMaintenanceEvidence({root,now,fetchPage});assert.equal(calls,1);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
test('recovery counts separate live and pending duplicates from reviewable candidates without approving anything',()=>{
  const live=[{id:'live',title:'Gratis Kaffee',url:'https://www.instagram.com/p/Abc123/'}];
  const pending=[live[0],{...live[0],id:'same-post'},deal,{...deal,id:'duplicate'}, {...deal,id:'other',url:'https://example.org/'}];
  const before=JSON.stringify([live,pending]);
  const queue=buildRecoveryQueue(live,pending,{mapContext});
  assert.equal(queue.length,4);
  assert.equal(queue.filter(r=>r.duplicateOf).length,2);
  assert(queue.every(r=>r.automaticPublicationAllowed===false));
  assert.equal(JSON.stringify([live,pending]),before);
});
test('recovery inspects current copy, blocks and evidence, never a previous clean row with the same ID',()=>{
  const first=buildRecoveryQueue([],[ready],{mapContext})[0];
  assert.equal(first.priority,'human-review-ready');
  assert.equal(first.automaticPublicationAllowed,false);
  for(const [patch,issue] of [[{description:''},'missing-conditions'],[{caption:''},'evidence-missing'],
    [{approvalBlock:'source revoked'},'source-blocked'],[{validity:{warnings:['confirm']}},'upstream-validity-review']]) {
    const row=buildRecoveryQueue([],[{...ready,...patch}],{mapContext})[0];
    assert(row.issues.includes(issue));
    assert.notEqual(row.priority,'human-review-ready');
    assert.notEqual(row.fingerprint,first.fingerprint);
  }
  const changedSource=buildRecoveryQueue([],[{...ready,url:'https://example.org/different-campaign'}],{mapContext})[0];
  assert.notEqual(changedSource.fingerprint,first.fingerprint,'old human labels do not transfer to another source');
});
test('recovery checks the current Vienna day and current venue bindings with no missing-context success',()=>{
  assert(buildRecoveryQueue([],[ready],{mapContext:{...mapContext,today:'2026-11-07'}})[0].issues.includes('stored-end-past'));
  assert.equal(buildRecoveryQueue([],[ready])[0].priority,'audit-needed');
  const onsite={...ready,description:'Kaffee vor Ort.',distance:'Wien'};
  const location={id:'cafe',name:'Fixture Cafe',address:'Braunhubergasse 19, 1110 Wien',latitude:48.17024,
    longitude:16.41565,confidence:1,source:'fixture',dealIds:[ready.id]};
  assert.equal(buildRecoveryQueue([],[onsite],{mapContext:{...mapContext,map:{locations:[location]}}})[0].priority,'human-review-ready');
  assert(buildRecoveryQueue([],[onsite],{mapContext})[0].issues.includes('map-incomplete'));
});
test('formal readiness cannot accept trade recruiting or alcoholic gifts despite complete copy, dates and online mapping',()=>{
  for(const description of ['Fuer Betriebe in Wien: kostenlos registrieren, erster Auftrag 0 % Servicegebuehr.',
    'Gansl fuer vier Personen, eine Flasche Cuvee G gratis dazu.']){
    const row=buildRecoveryQueue([],[{...ready,title:'Aktuelles Angebot in Wien',description,caption:description}],{mapContext})[0];
    assert.equal(row.priority,'blocked-source');assert(row.issues.includes('excluded-offer'));
  }
});
test('duplicate pending IDs are all held, never joined to the last audit or treated as separate ready deals',()=>{
  const input=[ready,{...ready,url:'https://example.org/different-campaign',title:'Gratis Pizza mit Gutschein'}];
  const before=JSON.stringify(input),queue=buildRecoveryQueue([],input,{mapContext});
  assert.equal(queue.length,2);
  assert(queue.every(row=>row.priority==='duplicate-review' && row.issues.includes('duplicate-pending-id')));
  assert.notEqual(queue[0].fingerprint,queue[1].fingerprint);
  assert.equal(JSON.stringify(input),before);
});
test('operations rechecks current drafts, withholds stale live/image audits and is read-only when requested',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'operations-freshness-'));
  const put=(file,value)=>{fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),JSON.stringify(value));};
  try {
    put('docs/deals.json',{deals:[{...ready,id:'live'}]});
    put('docs/deals-pending-all.json',{deals:[ready]});
    const quality=await auditServerQuality({root,now,apply:false,allowAi:false,request:()=>assert.fail('no model calls')});
    quality.live[0].websitePhoto={status:'needs-review'};
    quality.nativeContracts={status:'fixture-current'};
    put('reviews/server-quality-audit.json',quality);
    const report=async(options={})=>writeOperationsReport({root,now,apply:false,request:async()=>new Response('',{status:503}),...options});
    const current=await report();
    assert.deepEqual(current.routing,{extract:'gpt-6.2-sol',vision:'gpt-6.2-sol',editor:'gpt-6.2-sol',review:'gpt-6.2-sol'});
    assert.equal(current.routingReasoningEffort,'max');assert.equal(current.routingReasoningMode,'pro');assert.equal(current.routingScope,'default-new-requests');
    assert.deepEqual(current.routingExecutionProfiles,{
      default:{executionProfile:'default',reasoningEffort:'max',reasoningMode:'pro'},
      'live-deal-review':{executionProfile:'live-deal-review',reasoningEffort:'medium',reasoningMode:'standard',
        model:'gpt-6.2-sol',transport:'background-responses'},
    });
    assert.equal(current.qualitySnapshot.status,'current');
    assert.equal(current.editorialRevisit.total,1);
    assert.equal(current.editorialRevisit.rows[0].id,ready.id);
    assert.equal(current.editorialRevisit.automaticPublicationAllowed,false);
    assert.deepEqual(current.images.review,['live']);
    assert.equal(current.images.native.status,'fixture-current');
    const sourceDeal={...deal,id:'live'};
    put('docs/deals.json',{deals:[sourceDeal]});
    put('reviews/maintenance-source-evidence.json',{entries:{[url]:row}});
    const sourced=await auditServerQuality({root,now,apply:false,allowAi:false,request:()=>assert.fail('no model calls')});
    put('reviews/server-quality-audit.json',sourced);
    assert.equal((await report()).qualitySnapshot.sourceEvidenceMatches,true);
    put('reviews/maintenance-source-evidence.json',{entries:{[url]:{...row,status:'deferred'}}});
    assert.equal((await report()).qualitySnapshot.status,'stale-or-missing','revoked source evidence cannot preserve a clean live audit');
    put('docs/deals.json',{deals:[{...ready,id:'live'}]});
    put('reviews/maintenance-source-evidence.json',{entries:{}});
    put('reviews/server-quality-audit.json',quality);
    put('docs/deals-pending-all.json',{deals:[{...ready,approvalBlock:'source withdrawn'}]});
    const changedPending=await report();
    assert.equal(changedPending.qualitySnapshot.status,'current','only pending changes do not discard the unchanged live audit');
    assert(changedPending.sourceRecovery.rows[0].issues.includes('source-blocked'));
    const staleByDate=await report({now:new Date('2026-11-07T12:00:00Z')});
    assert.equal(staleByDate.qualitySnapshot.status,'stale-or-missing');
    assert.equal(staleByDate.images.review.length,0);
    assert.equal((await report({now:new Date('2026-11-06T11:59:00Z')})).qualitySnapshot.status,'stale-or-missing');
    put('docs/deal-map-locations.json',{locations:[]});
    assert.equal((await report()).qualitySnapshot.status,'stale-or-missing','map evidence change invalidates its old status');
    fs.rmSync(path.join(root,'docs/deal-map-locations.json'));
    put('docs/deals.json',{deals:[{...ready,id:'live',title:'Pizza'}]});
    const stale=await report();
    assert.equal(stale.qualitySnapshot.status,'stale-or-missing');
    assert.equal(stale.images.status,'stale-or-missing');
    assert.equal(stale.images.nativeSelection.status,'missing-current-quality-audit');
    assert.deepEqual(stale.images.review,[]);
    assert.deepEqual(stale.missingInformation,[]);
    assert.equal(fs.existsSync(path.join(root,'reviews/server-operations-report.json')),false);
    assert.equal(fs.existsSync(path.join(root,'reviews/automatic-publication-pilot.json')),false);
    assert.equal(fs.readFileSync(path.join(root,'reviews/server-quality-audit.json'),'utf8'),JSON.stringify(quality));
    const scheduledSlot = '2026-11-06T12:13';
    assert.equal((await report({event:'push',scheduledSlot})).lastScheduledQualitySlot,'');
    assert.equal((await report({event:'workflow_dispatch',scheduledSlot,sourceEnv:{}})).lastScheduledQualitySlot,'');
    assert.equal((await report({event:'workflow_dispatch',scheduledSlot,sourceEnv:{QUALITY_RECOVER_DUE_ONLY:'true'}})).lastScheduledQualitySlot,scheduledSlot);
    assert.equal((await report({event:'workflow_run',scheduledSlot})).lastScheduledQualitySlot,scheduledSlot);
    const complete = await report({event:'schedule',scheduledSlot});
    assert.equal(complete.lastScheduledQualitySlot,scheduledSlot);
    put('reviews/server-operations-report.json',complete);
    assert.equal((await report({event:'push'})).lastScheduledQualitySlot,scheduledSlot);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});
test('pilot needs independent labels and real scheduled runs; replays and manual green audits never count',()=>{
  const queue=Array.from({length:70},(_,i)=>({id:String(i),fingerprint:String(i),priority:'human-review-ready',issues:[]}));
  let state=updatePublicationPilot(null,queue,{now,event:'workflow_dispatch',runId:'1',sha:'a'.repeat(40)});
  assert.equal(state.samples.length,50);assert.equal(state.evaluatedCases,0);assert.equal(state.regularRuns.length,0);
  state=updatePublicationPilot(state,queue,{now,event:'schedule',runId:'2',sha:'b'.repeat(40)});
  state=updatePublicationPilot(state,queue,{now,event:'schedule',runId:'2',sha:'b'.repeat(40)});
  assert.equal(state.regularRuns.length,1);assert.equal(state.automaticPublicationEnabled,false);
  state.samples[0]={...state.samples[0],expected:'hold',reviewStatus:'human-reviewed',reviewedBy:'fixture',reviewedAt:now.toISOString()};
  state=updatePublicationPilot(state,queue,{now});assert.equal(state.evaluatedCases,1);
  state=updatePublicationPilot(state,queue.map(row=>row.id===state.samples[0].id?{...row,fingerprint:'changed'}:row),{now});
  assert.equal(state.evaluatedCases,0);assert.equal(new Set(state.samples.map(row=>row.id)).size,state.samples.length);
});
test('credit summary includes unsettled charges, reports missing data honestly and never claims provider balance',()=>{
  const policy={periodId:'fixture',periodLimitUsd:38,rollingDayLimitUsd:2,expiresAt:'2026-11-20T08:10:11Z'};
  assert.equal(creditSnapshot(null,policy,now).status,'unavailable-or-invalid');
  const ledger={creditPeriod:'fixture',reservations:[{at:+now-1000,usd:0.02,status:'reserved',model:'gpt-6.1-terra'},
    {at:+now-90000000,usd:0.03,status:'settled',model:'gpt-6.1-sol'}]};
  const report=creditSnapshot(ledger,policy,now);
  assert.equal(report.periodReservedOrSettledUsd,0.05);assert.equal(report.rollingDayReservedOrSettledUsd,0.02);
  assert.equal(report.unsettledReservations,1);assert.equal(report.providerBalanceKnown,false);
  assert.deepEqual(report.modelsLast24Hours,{'gpt-6.1-terra':1},'historical ledger retains the model actually requested');
  assert.equal(creditSnapshot({...ledger,creditPeriod:'old'},policy,now).status,'unavailable-or-invalid');
});

test('credit reporting shows the shared stop even inside the scheduled enrichment period', () => {
  const start = new Date(+now - 3600000).toISOString();
  const end = new Date(+now + 86400000).toISOString();
  const policy = { periodId:'fixture', periodLimitUsd:100, expiresAt:end,
    astraEnrichment:{notBefore:start, rollingDayLimitUsd:38} };
  const ledger = { creditPeriod:'fixture', reservations:[], pausedUntil:Date.parse(end) };
  const paused = creditSnapshot(ledger, policy, now);
  assert.equal(paused.sharedPauseUntil, end);
  assert.equal(paused.astraEnrichment.active, false);
  const resumed = creditSnapshot({...ledger, pausedUntil:0}, policy, now);
  assert.equal(resumed.sharedPauseUntil, null);
  assert.equal(resumed.astraEnrichment.active, true);
  assert.equal(creditSnapshot({...ledger, pausedUntil:0, modelPausedUntil:{'gpt-6.2-astra':Date.parse(end)}}, policy, now).astraEnrichment.active, false);
});

test('daily reporting uses the authorized daily share of a pending request and the full metered usage after settlement', () => {
  const start = new Date(+now - 3600000).toISOString();
  const end = new Date(+now + 86400000).toISOString();
  const policy = { periodId:'fixture', periodLimitUsd:100, rollingDayLimitUsd:2, expiresAt:end,
    astraEnrichment:{notBefore:start, rollingDayLimitUsd:38} };
  const rows = [
    {at:+now-50, model:'gpt-6.2-sol', status:'reserved', usd:1, dailyAuthorizedUsd:0.4},
    {at:+now-5000, model:'gpt-6.2-sol', status:'settled', usd:0.15, dailyAuthorizedUsd:0.6},
    {at:+now-6000, model:'gpt-6.2-astra', status:'reserved', profile:'astra-deal-enrichment', usd:0.5},
  ];
  const report = creditSnapshot({creditPeriod:'fixture', pausedUntil:0, reservations:rows}, policy, now);
  assert.equal(report.periodReservedOrSettledUsd, 1.65);
  assert.equal(report.rollingDayReservedOrSettledUsd, 1.05);
  assert.equal(report.astraEnrichment.regularRollingDayReservedOrSettledUsd, 0.55);
});

test('provider-enforced reporting separates old unresolved amounts from measured usage without a local ceiling or expiry', () => {
  const past = '2026-11-05T00:00:00Z';
  const policy = { mode: 'provider-enforced', periodId: 'fixture', periodLimitUsd: null, rollingDayLimitUsd: null,
    requestLimitUsd: null, expiresAt: past,
    astraEnrichment: { notBefore: '2026-11-01T00:00:00Z', rollingDayLimitUsd: null } };
  const ledger = { creditPeriod: 'fixture', pausedUntil: 0, reservations: [
    { at: +now - 5000, usd: 122.25, status: 'settled', creditPeriod: 'fixture' },
    { at: +now - 50, usd: 1, dailyAuthorizedUsd: 0.4, status: 'reserved', creditPeriod: 'fixture' },
    { at: +now - 2 * 86400000, usd: 2.75, status: 'reserved', creditPeriod: 'old' },
    { at: +now - 2 * 86400000, usd: 3.5, status: 'settled', creditPeriod: 'old' },
  ] };
  const report = creditSnapshot(ledger, policy, now);
  assert.equal(report.status, 'internal-ledger');
  assert.equal(report.mode, 'provider-enforced');
  assert.equal(report.localMonetaryLimitsEnforced, false);
  for (const field of ['periodLimitUsd', 'rollingDayLimitUsd', 'requestLimitUsd', 'expiresAt', 'expired']) {
    assert.equal(report[field], null);
  }
  assert.equal(report.historicalLocalExpiryAt, '2026-11-05T00:00:00.000Z');
  assert.equal(report.periodSettledUsd, 122.25);
  assert.equal(report.periodUnsettledLedgerUsd, 3.75);
  assert.equal(report.rollingDaySettledUsd, 122.25);
  assert.equal(report.rollingDayUnsettledLedgerUsd, 1);
  assert.equal(report.unsettledReservations, 2);
  assert.equal(report.astraEnrichment.active, true);
  assert.equal(report.astraEnrichment.rollingDayLimitUsd, null);
  assert.equal(report.providerBalanceKnown, false);
  assert.match(formatCreditSummary(report), /Anbieterlimits ohne lokale Geldgrenzen/);
  assert.match(formatCreditSummary(report), /122\.25 USD mit Nutzungsbeleg/);
  assert.match(formatCreditSummary(report), /Offene Ledger-Beträge in diesem Zeitraum summieren sich auf 1 USD/);
});

test('provider-enforced reporting keeps genuine shared and model waits visible and usage unknown without its ledger', () => {
  const policy = { mode: 'provider-enforced', periodId: 'fixture', periodLimitUsd: null, rollingDayLimitUsd: null,
    requestLimitUsd: null, astraEnrichment: { notBefore: '2026-11-01T00:00:00Z', rollingDayLimitUsd: null } };
  const sharedPause = +now + 3600000, astraPause = +now + 7200000;
  const ledger = { creditPeriod: 'fixture', pausedUntil: sharedPause, astraPausedUntil: astraPause, reservations: [],
    modelPausedUntil: { 'gpt-6.2-astra': sharedPause, 'gpt-6.2-sol': +now - 50, 'unknown-model': astraPause },
    costOverrun: { historical: true } };
  const report = creditSnapshot(ledger, policy, now);
  assert.equal(report.sharedPauseUntil, new Date(sharedPause).toISOString());
  assert.deepEqual(report.modelPausedUntil, { 'gpt-6.2-astra': new Date(astraPause).toISOString() });
  assert.equal(report.astraEnrichment.active, false);
  assert.match(formatCreditSummary(report), /Gemeinsame Modellsperre bis/);
  assert.match(formatCreditSummary(report), /gpt-6.2-astra pausiert bis/);
  for (const missing of [null, { ...ledger, creditPeriod: 'unknown' }, { ...ledger, reservations: [null] }]) {
    const unknown = creditSnapshot(missing, policy, now);
    assert.equal(unknown.status, 'unavailable-or-invalid');
    assert.equal(unknown.mode, 'provider-enforced');
    assert.equal(unknown.localMonetaryLimitsEnforced, false);
    assert.equal(unknown.rollingDaySettledUsd, undefined);
    assert.match(formatCreditSummary(unknown), /Interne Nutzungsdaten sind derzeit nicht verfügbar/);
  }
  const invalid = creditSnapshot(ledger, { ...policy, requestLimitUsd: 1 }, now);
  assert.equal(invalid.localMonetaryLimitsEnforced, null);
  assert.match(formatCreditSummary(invalid), /API-Richtlinie ungültig/);
});

test('pilot does not count malformed, future, pre-sample or duplicate-ID labels and exposes missing evidence',()=>{
  const queue=[{id:'one',fingerprint:'first',priority:'human-review-ready',issues:[],source:'fixture'}];
  const state=updatePublicationPilot(null,queue,{now});
  assert.equal(state.evaluation.agreement,null);
  assert.equal(state.evaluation.currentSamples,1);
  const label={...state.samples[0],expected:'hold',reviewStatus:'human-reviewed',reviewedBy:'owner',reviewedAt:now.toISOString()};
  for(const patch of [{reviewedAt:'bad'},{reviewedAt:'2026-11-07T12:00:00Z'},
    {reviewedAt:'2026-11-06T11:59:00Z'},{reviewedBy:' '},{expected:'model-approved'}]){
    assert.equal(updatePublicationPilot({...state,samples:[{...label,...patch}]},queue,{now}).evaluatedCases,0);
  }
  const reviewed=updatePublicationPilot({...state,samples:[label]},queue,{now});
  assert.equal(reviewed.evaluation.unsafeFormalReady,1);
  assert.equal(reviewed.evaluation.agreement,0);
  assert.equal(reviewed.automaticPublicationEnabled,false);
  const duplicate=updatePublicationPilot({...state,samples:[label]},[...queue,...queue],{now});
  assert.equal(duplicate.evaluatedCases,0);
  assert.equal(duplicate.evaluation.archivedSamples,1);
  assert.equal(duplicate.samples.length,0);
});

test('a full obsolete pilot does not freeze forever; its original labels are archived and replacements stay unlabelled',()=>{
  const rows=Array.from({length:60},(_,i)=>({id:String(i),fingerprint:'old-'+i,priority:'human-review-ready',issues:[]}));
  const original=updatePublicationPilot(null,rows,{now});
  original.samples[0]={...original.samples[0],expected:'approve',reviewedBy:'owner',reviewedAt:now.toISOString(),reviewStatus:'human-reviewed'};
  const changed=rows.map(r=>({...r,fingerprint:'new-'+r.id}));
  const result=updatePublicationPilot(original,changed,{now});
  assert.equal(result.samples.length,50);assert.equal(result.archivedSamples.length,50);
  assert.equal(result.evaluatedCases,0);assert(result.samples.every(s=>s.expected===null));
  assert.equal(result.archivedSamples[0].expected,'approve');
  const replay=updatePublicationPilot(result,changed,{now});
  assert.equal(replay.archivedSamples.length,50);assert.deepEqual(replay.samples,result.samples);
});

test('fresh review pack preserves current terms, separates duplicate IDs and never manufactures independent labels',()=>{
  const pending=[ready,{...ready,id:'two',description:'Only with membership.'}];
  const queue=buildRecoveryQueue([],pending,{mapContext});
  const before=JSON.stringify(pending),pack=buildPublicationReviewPack([],pending,queue,{now});
  assert.equal(pack.cases.length,2);
  assert(pack.cases.every(r=>r.expected===null && r.reviewedBy===null));
  assert.equal(pack.cases.find(r=>r.id==='two').description,'Only with membership.');
  assert.equal(JSON.stringify(pending),before);
  const changed=buildPublicationReviewPack([],[{...ready,description:'Changed terms.'}],queue,{now});
  assert.notEqual(changed.pendingHash,pack.pendingHash);
  const duplicate=buildPublicationReviewPack([], [ready,ready],buildRecoveryQueue([],[ready,ready],{mapContext}),{now});
  assert(duplicate.cases.every(r=>r.ambiguousId && r.description===null && r.reviewStatus==='resolve-duplicate-id-before-labeling'));
  const many=Array.from({length:70},(_,i)=>({...ready,id:String(i)}));
  assert.equal(buildPublicationReviewPack([],many,buildRecoveryQueue([],many,{mapContext}),{now}).cases.length,50);
});

test('redemption audit reuses exact time-bound codec and never mistakes descriptions or private codes for verified public codes',()=>{
  const input=[{...ready,approvedAt:'2026-11-01',description:'Your personal code PRIVATE123.'}];
  const review={dealId:ready.id,expectedTitle:ready.title,expectedDescription:input[0].description,
    sourceUrl:ready.url,method:'onsite',instructions:'Show the original voucher.',
    verifiedAt:now.toISOString(),reviewUntil:'2026-11-07T12:00:00Z',evidence:['Fixture source proof.']};
  assert.equal(redemptionSummary(input,null,now).completeCoverage,false);
  const valid=redemptionSummary(input,{reviews:[review]},now);
  assert.equal(valid.byMethod.onsite,1);assert.equal(valid.rows[0].hasPublicCode,false);
  assert.equal(valid.sourceReviewedRoutes,1);assert.equal(valid.unconfirmedReviews,0);
  assert.equal(valid.rows[0].externalStepRequired,false);
  for(const patch of [{expectedDescription:'Different terms.'},{expectedTitle:'Different offer'},
    {reviewUntil:'2026-11-05T12:00:00Z'}]){
    assert.equal(redemptionSummary(input,{reviews:[{...review,...patch}]},now).byMethod['not-verified'],1);
  }
  assert.equal(redemptionSummary(input,{reviews:[{...review,method:'provider_coupon',url:ready.url}]},now).rows[0].externalStepRequired,true);
  const unknown=redemptionSummary(input,{reviews:[{...review,method:'unknown'}]},now);
  assert.equal(unknown.sourceReviewedRoutes,0);assert.equal(unknown.unconfirmedReviews,1);
  assert.equal(unknown.completeCoverage,false);assert.equal(unknown.missingReviews,0);
  assert.equal(redemptionSummary(input,null,now).missingReviews,1);
});

test('native image summary separates repaired primary photos from small bundled fallbacks and absent counts',()=>{
  const summary=nativeImageSummary({status:'current',observedDeals:68,reviewedPlatformImages:20,
    lowResolutionDeals:['a','b'],reviewedPrimaryPhotoDeals:['a','b'],effectiveLowResolutionDeals:[],sharedAssignments:[]});
  assert.match(summary,/2 Angebote mit zu kleinen gebuendelten Fallback/);
  assert.match(summary,/2 Angebote mit aktuell gebundenem/);
  assert.match(summary,/0 verbleibende primaere Aufloesungsluecken/);
  assert.match(nativeImageSummary({status:'older-observation'}),/unbekannt verbleibende primaere/);
});

test('source audit distinguishes Meta branches, retained outbox and actual candidate audit from Slack delivery',()=>{
  const report={generatedAt:now.toISOString(),status:'degraded',freshPostsFetched:406,newDeals:1,repeatedDeals:73,
    outbox:{retained:63},sources:{adLibrary:{status:'ok',fetched:9753,accepted:12,newAccepted:7,errors:[]},
      instagramGraph:{status:'degraded',fetched:406,accepted:6,newAccepted:1,errors:[{message:'fixture'}]}},
    candidateAudit:[{status:'rejected',rejectionReason:'expired'},{status:'accepted'},{status:'rejected',reason:'no-benefit'}]};
  const summary=summarizeSourceReport(report,{now});
  assert.equal(summary.counts.newDeals,1);assert.equal(summary.counts.freshPostsFetched,406);
  assert.equal(summary.retainedOutbox,63);assert.equal(summary.branches[1].errors,1);
  assert.equal(summary.newlyDeliveredToSlack,null);assert.equal(summary.runProvenance,null);
  assert.deepEqual(summary.rejectionReasons,{expired:1,'no-benefit':1});
  assert.equal(summarizeSourceReport({...report,generatedAt:'bad'},{now}).stale,true);
  const power=summarizeSourceReport({finishedAt:now.toISOString(),summary:{acceptedDeals:37},sources:[]},{now});
  assert.equal(power.counts.acceptedDeals,37);assert.equal(power.newlyDeliveredToSlack,null);
  assert.equal(summarizeSourceReport(null,{now}).status,'missing-report');
});

const centre = { known: 6, listed: 4, expected: 4, covered: true, checked: 3, verified: 2, held: 1,
  webObservedAt: now.toISOString(),appObservedAt: null,
  changed: 1, missing: 1, unreachable: 0, expired: 0, roster: 65, appListed: null, appOnly: null };
const westfield = { version: 1, checkedAt: now.toISOString(), centres: { scs: centre,
  donauzentrum: { ...centre, covered: false, roster: 61, listed: 2, missing: null } } };

test('Westfield public coverage never implies an app observation or an expired offer', () => {
  const project = patch => summarizeWestfieldCoverage({ ...westfield,
    centres: { ...westfield.centres, scs: { ...centre, ...patch } } }, now).centres.scs;
  assert.deepEqual(project({}), centre);
  const appObservedAt=now.toISOString();
  assert.equal(project({appObservedAt,appListed: 5, appOnly: 1}).appOnly, 1);
  assert.equal(project({appObservedAt,appListed: 0, appOnly: 0}).appOnly, 0);
  assert.equal(project({appObservedAt,appListed: 0, appOnly: 1}).appOnly, null);
  assert.equal(project({appListed: 3,appOnly:1}).appListed,null);
  assert.equal(project({appObservedAt:new Date(+now-86400000).toISOString(),appListed:3,appOnly:1}).appListed,null);
  assert.equal(project({appObservedAt:new Date(+now-3600001).toISOString(),appListed:3,appOnly:1}).appOnly,null);
  assert.equal(project({webObservedAt:new Date(+now-86400000).toISOString()}).covered,false);
  for (const patch of [{ covered:false }, { listed:3 }, { expected:null }, { listed:null, expected:null }]) {
    const row = project({ ...patch, appListed: 4, appOnly: 1 });
    assert.equal(row.covered, false);
    assert.equal(row.missing, null);
    assert.equal(row.expired, 0);
    assert.equal(row.appOnly, null);
  }
  for (const patch of [{known:-1}, {roster:1.9}, {checked:'3'}, {verified:4}, {unreachable:2**53}, {covered:'true'}]) {
    assert.equal(project(patch), undefined);
  }
  assert.equal(summarizeWestfieldCoverage(null, now).status, 'missing-report');
  for (const checkedAt of ['bad', '2026-02-30T00:00:00Z', '2026-11-06T12:00:01Z', '2026-11-05T05:59:59Z']) {
    const report = summarizeWestfieldCoverage({ ...westfield, checkedAt }, now);
    assert.deepEqual(report.centres, {});
    assert.equal(report.status, checkedAt === '2026-11-05T05:59:59Z' ? 'stale' : 'invalid-report');
  }
});

test('operations projects only current Westfield counters from the ordinary member file, with no extra requests', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'operations-westfield-'));
  const member = path.join(root, 'docs/deals-pending-member-benefits.json');
  const priorSummary = process.env.GITHUB_STEP_SUMMARY;
  try {
    for (const dir of ['docs','reviews']) fs.mkdirSync(path.join(root, dir));
    process.env.GITHUB_STEP_SUMMARY = path.join(root, 'summary.md');
    let calls = 0;
    const report = (apply=false) => writeOperationsReport({ root, now, apply, sourceEnv:{},
      request: async () => { calls++; return new Response('', {status:503}); } });
    assert.equal((await report()).westfield.status, 'missing-report');
    const baseline = calls;
    const input = { ...westfield, centres: { ...westfield.centres, private:centre,
      scs:{...centre, private:'private-token', urls:['https://example.org/private']} } };
    const put = data => fs.writeFileSync(member, JSON.stringify({ lastUpdated: now.toISOString(),
      centreReport: { checkedAt: now.toISOString(), westfield:data } }));
    put(input);
    const current = (await report(true)).westfield;
    assert.equal(calls, 2 * baseline);
    assert.equal(current.status, 'current');
    assert.deepEqual(current.centres, westfield.centres);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'reviews/server-operations-report.json'))).westfield, current);
    const md = fs.readFileSync(path.join(root, 'reviews/server-operations-report.md'), 'utf8');
    assert.match(md, /SCS.*65 Gastronomieeinträge.*Liste vollständig \(4 von 4\).*Kein aktueller App-Abgleich/);
    assert.match(md, /Donau Zentrum.*61 Gastronomieeinträge.*Liste unvollständig.*\(2 von 4\).*fehlend unbekannt/);
    assert.doesNotMatch(md, /private-token|example\.org\/private/);
    assert.equal(fs.readFileSync(process.env.GITHUB_STEP_SUMMARY, 'utf8'), md);
    put({ ...input, checkedAt: '2026-11-01T00:00:00Z' });
    assert.equal((await report()).westfield.status, 'stale');
    fs.writeFileSync(member, '{');
    assert.deepEqual((await report()).westfield.centres, {});
  } finally {
    if (priorSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY;
    else process.env.GITHUB_STEP_SUMMARY = priorSummary;
    fs.rmSync(root, {recursive:true, force:true});
  }
});

test('queue ages and retries come from current public deal and maintenance receipts', () => {
  const at = '2026-11-06T10:00:00.000Z';
  const retry = '2026-11-06T14:00:00.000Z';
  const live = [{ ...ready, id: 'copy', approvedAt: at, enrichmentPending: true, enrichmentFields: ['description'] },
    { ...ready, id: 'map', enrichmentPending: true, enrichmentFields: ['map'], enrichmentNextReviewAt: retry },
    { ...ready, id: 'older', approvedAt: '2026-11-06T11:00:00Z', enrichmentPending: true, enrichmentFields: ['description'] }];
  const maintained = { checkedAt: at, enrichment: [
    { id: 'copy', reason: 'waiting-for-model-slot', nextAttemptAt: retry, lastAttemptAt: at },
    { id: 'map', reason: 'model-disabled' }, { id: 'older', reason: 'model-disabled' },
  ] };
  const sources = { checkedAt: at, unresolved: [{ id: 'copy', reason: 'host-pause', nextAttemptAt: retry }] };
  const report = buildEnrichmentQueue(live, maintained, sources, now);
  const rows = Object.fromEntries(report.rows.map(row => [row.id, row]));
  assert.equal(rows.copy.ageHours, 2);
  assert.equal(rows.copy.status, 'waiting');
  assert.equal(rows.copy.sourceReason, 'host-pause');
  assert.equal(rows.copy.nextAttemptAt, retry);
  assert.equal(rows.map.reason, 'venue-verification-needed');
  assert.equal(rows.older.reason, 'description-review-needed');
  const [awaiting] = buildRecoveryQueue([], [{ ...ready,
    pipelineLifecycle: { slackSentAt: at, manualDecision: 'approved', manualDecisionAt: at, manualDecisionUser: 'private reviewer' },
    approvalBlock: { checkedAt: at, retryAt: retry, reasons: ['Bildfreigabe ausstehend', 'fixture private text'] } }], { mapContext, now });
  assert.deepEqual(awaiting.blockedReasons, ['photo-review-needed', 'approval-review-required']);
  assert.equal(awaiting.approvalRecordedAt, at);
  assert.equal(awaiting.ageHours, 2);
  assert.equal(awaiting.retryAt, retry);
  assert(!JSON.stringify(awaiting).includes('private'));
});

test('a matched local photo is still a blocked approval until the new Slack preview is approved', () => {
  const held = { ...ready, category: 'kaffee', imageApprovalRequired: true, imagePreparationState: 'product-image-missing',
    slackTs: '1794000000.1', slackThreadTs: '1793999999.1', pipelineLifecycle: { manualDecision: 'approved' },
    approvalBlock: { checkedAt: '2026-11-06T11:00:00Z', reasons: [MISSING_PRODUCT_PHOTO],
      noticeTs: 'private-notice', notifiedSignature: JSON.stringify([2, MISSING_PRODUCT_PHOTO]) } };
  const [candidate] = buildRecoveryQueue([], [held], { now, mapContext });
  assert.equal(candidate.photoRecovery.status, 'preview-candidate');
  assert.notEqual(candidate.priority, 'human-review-ready');
  assert.equal(candidate.automaticPublicationAllowed, false);
  assert.equal(candidate.retryAt, null);
  assert.ok(!JSON.stringify(candidate).includes('private-notice'));
  const [missing] = buildRecoveryQueue([], [held], { now, mapContext, root: '/nonexistent/fixture-path' });
  assert.deepEqual(missing.photoRecovery, { status: 'catalog-photo-unavailable', retryNotBefore: '2026-11-06T17:00:00.000Z' });
});

test('aged protected fields, missing adapters and inaccessible sources carry distinct recovery actions', () => {
  const past = '2026-11-02T09:00:00.000Z', at = '2026-11-06T10:00:00.000Z';
  const live = ['locked','unsupported','paused'].map(id => ({ ...ready, id, approvedAt:past,
    enrichmentFields:['description'], enrichmentPending:true, enrichmentNextReviewAt:past }));
  const maintenance = { checkedAt:at, enrichment:live.map(d => ({ id:d.id, reason:d.id === 'locked' ? 'protected-fields' : 'source-unavailable' })) };
  const sources = { checkedAt:at, unresolved:[
    { id:'locked', reason:'manual-copy-protected' }, { id:'unsupported', reason:'no-reviewed-source-adapter' },
    { id:'paused', reason:'source-access-pause', lastAttemptAt:at }
  ] };
  const rows = Object.fromEntries(buildEnrichmentQueue(live, maintenance, sources, now).rows.map(r => [r.id, r]));
  assert.equal(rows.locked.status, 'manual-hold');
  assert.equal(rows.unsupported.status, 'needs-source-adapter');
  assert.equal(rows.paused.status, 'source-blocked');
  assert.equal(rows.paused.lastAttemptAt, at);
  for (const row of Object.values(rows)) {
    assert.equal(row.nextAttemptAt, null);
    assert.ok(row.nextAction);
  }
  assert.equal(rows.locked.lastAttemptAt, null);
});

test('operations reads legacy and compressed credit snapshots with one bounded read and no writer',async()=>{
  const {readCreditLedger}=await import('./server-operations-report.mjs');
  const {encodeCreditLedger}=await import('../scraper/instagram-shared-quota.js');
  const ledger={version:1,creditPeriod:'test',pausedUntil:1,reservations:[{status:'reserved',usd:.3,at:1}]};
  const env={GITHUB_REPOSITORY:'owner/repo',GH_TOKEN:'fixture-token'};
  for(const [input,expected] of [[JSON.stringify(ledger),ledger],[encodeCreditLedger(ledger),ledger],['x'.repeat(3000001),null],['{"version":2}',null]]){
    let reads=0;
    assert.deepEqual(await readCreditLedger(async (url,init)=>{
      reads++;assert.equal(new URL(url).hostname,'api.github.com');
      assert.equal(init.headers.accept,'application/vnd.github.raw+json');
      assert.equal(init.method,undefined);
      return new Response(input);
    },env),expected);
    assert.equal(reads,1);
  }
});

test('open amounts remain visible across day boundaries and the optional alert never enforces a limit',()=>{
  const policy={mode:'provider-enforced',periodId:'fixture',periodLimitUsd:null,requestLimitUsd:null,rollingDayLimitUsd:null};
  const reservations=[0,1,7,9].map(age=>({at:+now-age*86400000,usd:2,status:age===9?'settled':'reserved'}));
  const ledger={creditPeriod:'fixture',reservations};
  const report=creditSnapshot(ledger,policy,now,'2');
  const audit=report.reconciliation;
  assert.equal(report.unsettledReservations,3);
  assert.equal(audit.oldestAt,new Date(+now-7*86400000).toISOString());
  for(const key of ['last24h','oneToSevenDays','sevenDaysOrMore'])assert.deepEqual(audit[key],{count:1,usd:2});
  assert.equal(audit.dailyWarningReached,true);
  assert.equal(creditSnapshot(ledger,policy,now,'').reconciliation.dailyWarningReached,null);
  assert.match(formatCreditSummary(report),/Warnwert/);
  assert.equal(report.localMonetaryLimitsEnforced,false);
});

test('editorial follow-up partitions the complete public queue without resending or exposing private data', async () => {
  const { buildEditorialRevisit, formatEditorialRevisit } = await import('./editorial-revisit.mjs');
  const pending = [
    {id:'today',title:'1+1 Pizza',validUntil:'2026-11-06'},
    {id:'museum',title:'Winterexpress im Technischen Museum',description:'Winterexpress 2 €. Museumseintritt unter 19 Jahren frei.',validOn:'2026-11-07'},
    {id:'coupon',brand:'NORDSEE',title:'Mehr als 27 % Rabatt',validUntil:'2026-11-20'},
    {id:'scs',brand:'Nordsee Restaurant',title:'10 % Rabatt',approvalBlock:{reasons:['Westfield-Beleg fehlt']}},
    {id:'blocked',title:'Gratis Kaffee',approvalBlock:{reasons:['Bildfreigabe ausstehend']},queueValidationBlocked:true,
      pipelineLifecycle:{manualDecision:'approved',manualDecisionUser:'private-reviewer'}},
    {id:'expired',title:'1+1 Pizza',validUntil:'2026-11-05',approvalBlock:{reasons:['abgelaufen']}},
    {id:'live',title:'Gratis Pizza'},
    {id:'rejected',title:'Gratis Eis',pipelineLifecycle:{manualDecision:'rejected'}},
    {id:'old',title:'Tee',queueValidationBlocked:true,queueValidationReasons:['älter als 7 Tage']},
    {id:'capped',title:'Bis zu 70 % Rabatt',validUntil:'2026-11-07'},
    {id:'plain',title:'Test | \n<script> https://example.org/private-url @private'},
    {id:'community:private',title:'private-content'},
    {id:'submission',submissionId:'private',title:'private-content'},
  ];
  const before=JSON.stringify(pending);
  const report=buildEditorialRevisit([{id:'live'}],pending,{now});
  const byId=id=>report.rows.find(row=>row.id===id);
  assert.equal(report.total,11);
  assert.equal(report.rows.length,report.total);
  assert.equal(report.blocked,4);
  assert.equal(report.approvedBlocked,1);
  assert.equal(report.nordsee,2);
  assert.equal(report.museums,1);
  assert.deepEqual(report.rows.slice(0,2).map(row=>row.id),['today','museum']);
  assert.match(byId('museum').action,/Altersgrenzen/);
  assert.equal(byId('coupon').stage,'focus');
  assert.match(byId('scs').action,/Center/);
  assert.equal(byId('blocked').stage,'repair');
  assert.match(byId('blocked').action,/Bildfreigabe/);
  assert.equal(byId('old').stage,'blocked');
  assert.equal(byId('capped').stage,'dated');
  assert.equal(byId('plain').stage,'rest');
  for(const id of ['expired','live','rejected'])assert.equal(byId(id).stage,'closed');
  assert.ok(report.rows.every(r=>r.automaticPublicationAllowed===false));
  const md=formatEditorialRevisit(report);
  assert.doesNotMatch(JSON.stringify(report)+md,/private|<script>/);
  assert.equal(md.split('\n').filter(line=>line.startsWith('| `')).length,report.total);
  assert.equal(JSON.stringify(pending),before);
});

test('same ID cannot merge separate review cards, and no title can supply a private submission', async()=>{
  const { buildEditorialRevisit } = await import('./editorial-revisit.mjs');
  const q=buildEditorialRevisit([],[
    {id:'same',title:'Gratis Kaffee'},
    {id:'same',title:'1+1 Pizza'},
    {id:'other',originSource:'community-submission'},
  ],{now});
  assert.equal(q.rows.length,2);
  assert.ok(q.rows.every(d=>d.blocked && d.hints.includes('ID mehrfach oder ungültig')));
  assert.equal(new Set(q.rows.map(d=>d.position)).size,2);
});

test('five priority cards plus a daily control pair keep every other queue entry reachable',async()=>{
  const { buildEditorialRevisit, formatEditorialRevisit }=await import('./editorial-revisit.mjs');
  const at=new Date('2026-12-29T11:00:00Z');
  const base={brand:'Kitchen A',url:'https://example.test/secret-coupon',title:'1+1 Pizza',validUntil:'2026-12-29'};
  const rows=Array.from({length:7},(_,i)=>({...base,id:'a'+i}));
  rows.push({...base,brand:'Kitchen B',id:'b'});
  for(let i=0;i<30;i++) rows.push({id:'r'+i,title:'Test'});
  for(const [id,patch] of Object.entries({expired:{validUntil:'2026-12-28'},blocked:{approvalBlock:{}},
    rejected:{rejectedAt:'2026-12-20'},manual:{manualDecision:'rejected'},private:{submissionId:'priv'},
    invalid:{validUntil:'2026-02-31'},conflict:{title:'Gewinnspiel 1+1 Pizza'},duplicate:{},paid:{pipelineLifecycle:{manualDecision:'approved'}}})) {
    rows.push({...base,id,...patch});
  }
  rows.push({...base,id:'duplicate'});
  const read=(now,pending=rows)=>buildEditorialRevisit([],pending,{now});
  const first=read(at), block=first.reviewBlock;
  assert.equal(first.total,rows.length-1);
  assert.equal(first.byStage.urgent,9);
  assert.equal(block.focus.length,5);
  assert(block.focus.includes('b'));
  assert.equal(block.sample.length,2);
  assert(block.sample.every(id=>/^r\d+$/.test(id)));
  assert.equal(new Set([...block.sample,...block.focus]).size,7);
  assert.equal(first.rows.filter(d=>d.id==='duplicate').length,2);
  assert(block.samePage.some(group=>['a0','a1','a2','a3','a4','a5','a6'].every(id=>group.includes(id))));
  assert.deepEqual(block.sample,read(new Date('2026-12-29T20:00Z'),rows.slice().reverse()).reviewBlock.sample);
  assert.notDeepEqual(block.sample,read(new Date('2026-12-30T12:00Z')).reviewBlock.sample);
  assert.doesNotMatch(JSON.stringify(first)+formatEditorialRevisit(first),/secret-coupon|private/);
});

test('photo diagnostics bind the exact current job and never grant, requeue or expose reviewer text',async()=>{
  const {buildEditorialRevisit,formatEditorialRevisit}=await import('./editorial-revisit.mjs');
  const {generatedPhotoInputHash,unlabelledPhotoKey,photoDigest}=await import('./deal-photo-contract.mjs');
  const {jobFingerprint}=await import('../scraper/automatic-photo-approval.js');
  const {DEAL_IMAGE_GENERATION_MODEL:model}=await import('../scraper/ai-credit-budget.js');
  const d={id:'a',title:'Gratis Wrap',pipelineLifecycle:{manualDecision:'approved'},approvalBlock:{reasons:['Bildfreigabe ausstehend']}};
  d.approvalBlock.automaticPhoto=jobFingerprint(d);
  const inputHash=generatedPhotoInputHash(d),key=unlabelledPhotoKey(model,inputHash);
  const cache={version:1,entries:{[key]:{model,status:'held',inputHash,generationKey:key,generationVersion:2,dealHash:photoDigest(d.id)}}};
  const get=(patch,edit={},photoLedger)=>{
    const photoCache=structuredClone(cache);
    Object.assign(photoCache.entries[key],patch);
    const before=JSON.stringify(photoCache);
    const report=buildEditorialRevisit([],[{...d,...edit}],{now,photoCache,photoLedger});
    assert.equal(before,JSON.stringify(photoCache));
    assert.equal(report.rows[0].automaticPublicationAllowed,false);
    assert.deepEqual(report.reviewBlock.focus,[]);
    assert.doesNotMatch(JSON.stringify(report)+formatEditorialRevisit(report),/secret-text|private-token/);
    return report.rows[0].imageReview;
  };
  assert.equal(get({reason:'visual-review-failed'}),'visual');
  assert.equal(get({reason:'subject-unproven'}),'subject');
  assert.equal(get({reason:'secret-text',visualReviewIssues:['private-token']}),'held');
  assert.equal(get({reason:'photo-stage-exhausted'}),'attempt-limit');
  const {encodeCreditLedger}=await import('../scraper/instagram-shared-quota.js');
  const paused={status:'generated',reason:'budget-paused'};
  assert.equal(get(paused),'budget');
  const entry={id:'private-token',status:'reserved',usd:0.01,at:+now-7000000,dealPhotoJob:{key,stage:'review'}};
  const second={...entry,id:'secret-text',at:+now-5000};
  const encode=(...reservations)=>encodeCreditLedger({version:1,pausedUntil:0,reservations});
  const two=encode(entry,second);
  assert.equal(get(paused,{},two),'review-limit');
  assert.equal(get(paused,{},encode(entry,{...second,status:'settled'})),'review-limit');
  assert.equal(get(paused,{},encode(entry)),'budget');
  assert.equal(get(paused,{},encode(entry,{...second,dealPhotoJob:{key,stage:'brief'}})),'budget');
  assert.equal(get(paused,{},encode(entry,{...second,dealPhotoJob:{key:'a'.repeat(64),stage:'review'}})),'budget');
  assert.equal(get(paused,{title:'Else'},two),'verify-binding');
  assert.equal(get({status:'ready'},{},two),'prepared');
  assert.equal(get({reason:'visual-review-failed'},{},two),'visual');
  for(const invalid of ['private-token',encode(entry,entry),encode({...entry,at:+now+1}),
      JSON.stringify({...JSON.parse(two),sha256:'f'.repeat(64)}),encode({...entry,status:'forged'})]){
    assert.throws(()=>get(paused,{},invalid),error=>error.message==='Bildprüfungen im Budgetstand nicht eindeutig verifizierbar.');
  }
  assert.equal(get({status:'generated'}),'retry');
  assert.equal(get({status:'ready'}),'prepared');
  assert.equal(get({status:'ready',dealHash:'wrong'}),'verify-binding');
  assert.equal(get({status:'ready'},{title:'Anderer Wrap'}),'verify-binding');
});

test('pilot survives only queue poll time changes, strict evidence fingerprint still rotates',()=>{
  const queue=patch=>buildRecoveryQueue([], [{...ready,queueValidationCheckedAt:'2026-11-06T10:00:00Z',...patch}],{mapContext,now});
  const first=queue({}), next=queue({queueValidationCheckedAt:now.toISOString()});
  const state=updatePublicationPilot(null,first,{now});
  assert.notEqual(first[0].fingerprint,next[0].fingerprint);
  assert.equal(first[0].sampleFingerprint,next[0].sampleFingerprint);
  const old=structuredClone(state);
  old.samples[0].fingerprint=first[0].fingerprint;
  assert.deepEqual(updatePublicationPilot(old,first,{now}).samples,state.samples);
  assert.equal(updatePublicationPilot(state,next,{now}).archivedSamples.length,0);
  assert.equal(updatePublicationPilot(state,next,{now}).automaticPublicationEnabled,false);
  for(const patch of [{caption:'new evidence'},{validOn:'2026-11-07'},{brand:'Other shop'},
    {url:'https://example.org/other'}, {evidence:{checkedAt:now.toISOString()}},
    {approvalBlock:{reasons:['photo']}},{description:'Spend at least €10'}]) {
    const changed=updatePublicationPilot(state,queue(patch),{now});
    assert.equal(changed.archivedSamples.length,1);
    assert.equal(changed.evaluatedCases,0);
  }
  assert.equal(old.samples[0].fingerprint,first[0].fingerprint);
});

test('editorial photo hints detect normalization drift without changing the saved verdict or exposing inputs',async()=>{
  const {buildEditorialRevisit,formatEditorialRevisit}=await import('./editorial-revisit.mjs');
  const {jobFingerprint}=await import('../scraper/automatic-photo-approval.js');
  const {generatedPhotoInputHash,unlabelledPhotoKey,photoDigest}=await import('./deal-photo-contract.mjs');
  const {DEAL_IMAGE_GENERATION_MODEL:model}=await import('../scraper/ai-credit-budget.js');
  const d={id:'whey',title:'21€ Rabatt auf Impact Whey Protein',brand:'Myprotein',category:'shopping',
    description:'🏷️ Myprotein: 21€ Rabatt auf Impact Whey Protein',url:'https://example.test/secret-coupon',
    pipelineLifecycle:{manualDecision:'approved'},approvalBlock:{reasons:['Bildfreigabe ausstehend']}};
  d.approvalBlock.automaticPhoto=jobFingerprint(d);
  const inputHash=generatedPhotoInputHash(d),key=unlabelledPhotoKey(model,inputHash);
  const photoCache={version:1,entries:{[key]:{model,status:'held',reason:'visual-review-failed',
    generationKey:key,inputHash,generationVersion:2,dealHash:photoDigest(d.id)}}};
  const get=(patch={},cache=photoCache)=>{
    const pending=[{...d,...patch},{...d,id:'hidden-case',submissionId:'private-token'}];
    const before=JSON.stringify([pending,cache]);
    const report=buildEditorialRevisit([],pending,{now,photoCache:cache});
    assert.deepEqual(report,buildEditorialRevisit([],pending,{now,photoCache:cache}));
    assert.equal(before,JSON.stringify([pending,cache]));
    assert.equal(report.rows.length,1);
    assert.equal(report.rows[0].automaticPublicationAllowed,false);
    assert.deepEqual(report.reviewBlock.focus,[]);
    const text=JSON.stringify(report)+formatEditorialRevisit(report);
    assert.doesNotMatch(text,/secret-coupon|hidden-case|private-token|example\.test|[a-f0-9]{64}/);
    return report.rows[0];
  };
  const warning=/Textaufbereitung ändert die Bildzuordnung/;
  assert.match(get().hints.join(),warning);
  assert.equal(get().imageReview,'visual');
  assert.match(get({},null).hints.join(),warning);
  // A rollback changes the job timestamp. Keep its stricter binding warning.
  const rollback=get({approvalBlock:{...d.approvalBlock,checkedAt:now.toISOString()}});
  assert.equal(rollback.imageReview,'verify-binding');
  assert.match(rollback.hints.join(),warning);
  assert.match(get({description:'private-token@example.test'}).hints.join(),warning);
  assert.match(get({slackEditedFields:{}}).hints.join(),/nicht prüfbar/);
  for(const patch of [{title:'21 € Rabatt auf Impact Whey Protein',description:'Solange der Vorrat reicht.'},
    {approvalBlock:{reasons:['Bildfreigabe ausstehend']}},{pipelineLifecycle:{}},{rejectedAt:now.toISOString()},
    {validUntil:'2026-11-05'}]) assert.doesNotMatch(get(patch).hints.join(),/Textaufbereitung/);
});

test('review pack follows frozen pilot IDs and evidence, not a second selection from the queue',()=>{
  const pending=Array.from({length:70},(_,i)=>({...ready,id:String(i),title:'Gratis Kaffee im Cafe '+i,url:ready.url+'/'+i}));
  const queue=buildRecoveryQueue([],pending,{mapContext,now});
  const pilot=updatePublicationPilot(null,queue,{now});
  const ordered=[...queue].reverse();
  const pack=buildPublicationReviewPack([],pending,ordered,{now,pilot});
  assert.equal(pack.cases.length,50);
  assert.deepEqual(pack.cases.map(d=>d.id),pilot.samples.map(d=>d.id));
  assert(pack.cases.every((d,i)=>d.sampleFingerprint===pilot.samples[i].fingerprint && d.expected===null));
  const next=structuredClone(pilot);
  next.samples[0].fingerprint='changed';
  next.samples[1].expected='hold';
  next.samples[2].currentFingerprintMatches=false;
  next.samples.push(next.samples[3]);
  const privateRows=pending.map(d=>d.id===next.samples[4].id?{...d,submittedContent:'confidential'}:d);
  const reduced=buildPublicationReviewPack([],privateRows,ordered,{now,pilot:next});
  assert.equal(reduced.cases.length,46);
  assert(!reduced.cases.some(d=>d.id===next.samples[4].id));
  assert.equal(reduced.automaticPublicationEnabled,false);
  assert.equal(buildPublicationReviewPack([],pending,ordered,{now,pilot:{samples:[]}}).cases.length,0);
});

test('parked flights require identical terms, card and photo receipt and retain every blocker',async t=>{
  const {buildEditorialRevisit,formatEditorialRevisit}=await import('./editorial-revisit.mjs');
  const {flightIdentity}=await import('../scraper/flight-finder.js');
  const {prepareDealImagePreview,prepareApprovedDealImage}=await import('../scraper/deal-image-pilot.js');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'editorial-flight-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'docs/assets'),{recursive:true});
  for(const name of ['blog','deal-image-pilot']) fs.symlinkSync(path.resolve('docs/assets',name),path.join(root,'docs/assets',name));
  const checkedAt='2026-11-06T11:00:00.000Z',approvedAt='2026-11-05T17:00:00.000Z';
  const date=new Date(approvedAt),slackTs='1793880001.123456',slackThreadTs='1793880000.123456';
  const flight={provider:'Ryanair',destination:{city:'Madrid',country:'Spain',airportCode:'MAD'},
    price:{currencyCode:'EUR',value:44,formatted:'€44.00'},bookingUrl:'https://example.test/secret-booking',
    tripDurationDays:6,outbound:{departureDate:'2026-12-10'},inbound:{departureDate:'2026-12-16'}};
  const id='flight-'+createHash('sha256').update(flightIdentity(flight)).digest('hex').slice(0,20);
  const base={id,title:'Hin & zurück nach Madrid ab €44.00',brand:'Ryanair',url:flight.bookingUrl,
    validUntil:flight.outbound.departureDate,category:'reisen',type:'rabatt',originSource:'Flights Vienna',
    description:'Roundtrip Wien -> Madrid, Spain · 6 Tage · 2026-12-10 → 2026-12-16',validity:{status:'ok'}};
  const preview=await prepareDealImagePreview({...base,source:'Flights Vienna',flight},{root,now:date,enabled:true,checkPreview:async()=>true});
  const signed=await prepareApprovedDealImage({...preview,slackTs,slackThreadTs,approvedAt,
    pendingDealImage:{...preview.pendingDealImage,slackMessageTs:slackTs},
    pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved'}},{root,now:date,enabled:true});
  assert.equal(signed.approvedDealImage?.status,'locked');
  const archive={...signed,pipelineLifecycle:{stage:'published',manualDecision:'approved',publishedAt:approvedAt}};
  const pending={...base,source:'Slack Digest',slackTs,slackThreadTs,expires:base.validUntil,imageApprovalRequired:true,
    description:base.description.replace('->','-&gt;'),pipelineLifecycle:{stage:'manually-approved',manualDecision:'approved'},
    approvalBlock:{checkedAt,reasons:['Bildfreigabe ausstehend: Das in Slack bestätigte Foto ist noch nicht vollständig vorbereitet oder passt nicht mehr zum Angebot.']}};
  const file=path.join(root,'reviews/city-flight-alternatives.json');
  const read=(rows=[pending],live=[])=>buildEditorialRevisit(live,rows,{now,root});
  const baseline=read(), before=JSON.stringify(pending);
  const save=(...deals)=>fs.writeFileSync(file,JSON.stringify({version:1,deals}));
  save(archive);
  const report=read(),item=report.rows[0];
  assert.equal(item.archivedFlight,true);
  const endOfDay=read([{...pending,expires:base.validUntil+'T23:59:59.999Z'}]).rows[0];
  assert.equal(endOfDay.archivedFlight,true);
  assert.equal(endOfDay.blocked,true);
  assert.equal(endOfDay.automaticPublicationAllowed,false);
  assert.equal(read([{...pending,expires:base.validUntil+'T17:00:00.000Z'}]).rows[0].archivedFlight,undefined);
  assert.equal(item.blocked,true);
  assert.equal(item.automaticPublicationAllowed,false);
  assert.match(item.action,/Preis und Verfügbarkeit/);
  assert.match(formatEditorialRevisit(report),/mit Bildbeleg archiviert/);
  assert.doesNotMatch(JSON.stringify(report)+formatEditorialRevisit(report),/secret-booking|179388000|approved-deal-photos/);
  assert.equal(JSON.stringify(pending),before);
  delete item.archivedFlight;
  item.action=baseline.rows[0].action;
  item.hints.pop();
  assert.deepEqual(report,baseline);
  for (const patch of [{slackTs:'1793880002.123456'}, {slackThreadTs:'1793880002.123456'}, {url:base.url+'2'},
    {title:base.title+'!'}, {description:'Other text'}, {validUntil:'2026-12-11'}, {slackEditedFields:['title']},
    {flight},{approvalBlock:{...pending.approvalBlock,reasons:['Bildfreigabe ausstehend']}},
    {pipelineLifecycle:{manualDecision:'rejected'}},{pendingDealImage:{}},{queueValidationBlocked:true}]) {
    assert.equal(read([{...pending,...patch}]).rows[0].archivedFlight,undefined);
  }
  assert.equal(read([pending],[base]).rows[0].archivedFlight,undefined);
  assert.ok(read([pending,{...pending,id:'another'}]).rows.every(r=>!r.archivedFlight));
  for (const patch of [{validity:{status:'expired'}},{submissionId:'private'},{hidden:true},{approvalBlock:{}},
    {approvedAt:'2026-11-07T18:00Z'},{pipelineLifecycle:{stage:'published',manualDecision:'rejected'}},
    {flight:{...flight,price:{...flight.price,value:55}}},{flight:{...flight,tripDurationDays:2}},
    {flight:{...flight,inbound:{departureDate:'2026-12-17'}}},{approvedDealImage:{...archive.approvedDealImage,sha256:'f'.repeat(64)}}]) {
    save({...archive,...patch});
    assert.deepEqual(read(),baseline);
  }
  save(archive,archive);
  assert.deepEqual(read(),baseline);
  fs.writeFileSync(file,'incomplete');
  assert.deepEqual(read(),baseline);
  save(archive);
  fs.unlinkSync(path.join(root,'docs/assets/approved-deal-photos',path.basename(archive.photoUrl)));
  assert.deepEqual(read(),baseline);
});
