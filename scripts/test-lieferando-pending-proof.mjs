import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { refreshMaintenanceEvidence } from './refresh-maintenance-evidence.mjs';
import { pendingLieferandoClaim, pendingLieferandoProofs } from '../scraper/lieferando-pending-proof.js';
import { createLieferandoDiscoveryObservation } from '../scraper/lieferando-offer-validity.js';
import { lieferandoDiscoveryUrlFor } from '../scraper/lieferando-discovery-evidence.js';

const day = 86400000;
const initial = new Date('2026-12-16T22:40:25Z');
const due = new Date(+initial + day);
const dueISO = due.toISOString();

// Minimal card data from f6d1474d38. No Slack user, reaction or live source
// payload. The mock source below exercises transport, never publication.
function card(id, brand, slug, title, distance, thread, original, current, sentAt, key, sha256, subjectHash) {
  const landmann = id === 'g2-cfa7vh';
  const source = landmann ? 'Firecrawl Gastro #2' : 'Firecrawl Gastro #4';
  const url = 'https://www.lieferando.at/speisekarte/' + slug;
  return { id, brand, url, title, distance, description: title.replace('% auf', '% Rabatt auf') + ' – ' + distance,
    source, originSource: source, category: 'essen', type: id === 'fc4g-smgjv2' ? 'gratis' : 'rabatt',
    expires: '', expiresOriginal: landmann ? 'aktuell bei Abruf am 15. Dezember 2026; kein Enddatum angegeben geöffnet ab 07:30 Uhr'
      : 'Aktuell auf der abgerufenen Lieferando-Speisekarte angezeigt; Enddatum nicht angegeben Nicht angegeben',
    expiryKind: landmann ? 'recurring' : 'unknown', address: '', location: '', postalCode: '',
    imageApprovalRequired: true, slackThreadTs: thread, slackTs: current, slackFormEditTs: current,
    pipelineLifecycle: { stage: 'slack-sent' }, validity: { status: 'warning', reasons: [] },
    pendingDealImage: { version: 2, key, sha256, sourceKind: 'owned-catalog', kind: 'editorial-illustration',
      offerId: id, sourceURL: url, catalogVersion: 2, selectionVersion: 8, subjectHash, preparedAt: sentAt, sentAt,
      previewURL: 'https://freefinder.at/assets/deal-image-pilot/' + key + '-' + sha256 + '.jpg',
      slackMessageTs: current, supersedesSlackMessageTs: original } };
}
const drafts = [
  card('fc4g-is85ar', 'Elysium Holzkohlengrill', 'elysium-holzkohlengrill-rotenhofgasse',
    '40 % auf ausgewählte Produkte; mehrere Super-Deal-Gerichte sind z. B. mit 9,90 € statt 16,50 € ausgewiesen',
    'Rotenhofgasse 11, 1100 Wien', '1797258534.049039', '1797258534.145439', '1797450306.221929',
    '2026-12-16T19:45:05.489Z', 'delivery-selection', '1a1dd7c26649aae5d9ad52a6e0beb37eba3fbe89aebe2e69ab5a43b84a283a5e',
    'bb9d5268395ee5bfd39128a92ba79ae19d5dafa16cd3b3aa22890b32f8526793'),
  card('fc4g-smgjv2', 'La Mare 10 - Halal', 'la-mare-10-halal',
    '30 % auf ausgewählte Produkte; Super Deals zeigen 30 % für alle bzw. 50 % mit Lieferando+; gratis Produkt ab 40 € Mindestbestellwert bei ausgewählten Bestellungen',
    'Angeligasse 65/3, 1100 Wien', '1797258534.049039', '1797258534.924649', '1797450427.878669',
    '2026-12-16T19:53:23.440Z', 'delivery-parcels', 'c9d07b7b1f70876b80d45445ee8b7f7a532e5941f4eec684921b503361ea9af4',
    '2ef1a968b6911c42939fc9838922f142a20715bb827bb8279b70777fc9b70882'),
  card('g2-cfa7vh', 'SCHNITZEL LANDMANN', 'schnitzel-landmann-thaliastrasse', '40 % auf ausgewählte Produkte',
    '1160 Wien (Thaliastraße)', '1797314784.268679', '1797314787.417639', '1797450471.244229',
    '2026-12-16T19:47:50.507Z', 'delivery-cartons', 'f6be915b00930c67228edb7cf81ac90fbed10ce7de3c95d90d2ca9ab8e3faaf6',
    '00ed14944027ac99b3c91c34b9841e49ac8aba085150240b0dd065e08f6ced1d'),
];

function inputs() {
  const cache = { version: 1, entries: {}, lieferandoOffers: {} };
  const events = drafts.map(d => {
    const claim = pendingLieferandoClaim(d);
    assert.ok(claim, d.id);
    const url = lieferandoDiscoveryUrlFor(claim);
    cache.entries[url] = { url, checkedAt: initial.toISOString(), nextAttemptAt: dueISO };
    cache.lieferandoOffers[d.id] = createLieferandoDiscoveryObservation(claim, null, initial);
    return { dealId: d.id, slackTs: d.pendingDealImage.supersedesSlackMessageTs, slackThreadTs: d.slackThreadTs,
      title: d.title, brand: d.brand, url: d.url, decision: 'approved', decisionSource: 'reaction-scan',
      decidedAt: claim.approvedAt, publicationStatus: 'validator-blocked',
      validationReasons: ['Bildfreigabe ausstehend: Ein passendes Produktfoto fehlt.'] };
  });
  const moderation = { hiddenDeals: [], blockedIds: [], blockedUrls: [], blockedText: [], blockedProviders: [] };
  return { drafts: structuredClone(drafts), events, moderation, active: [], recovery: [], edits: [], cache, now: due };
}

test('the original, still-unpublished approval and precise branch uniquely bind all three claims', () => {
  const { cache } = inputs();
  assert.deepEqual(Object.values(cache.lieferandoOffers).map(x => x.claimHash), [
    'bbd122da5bc54ba9c156bfaf93b9b379df70f966a899dfb0d70b77eb8268534e',
    '80ebb329a019a5c1a12cfc18b405316533fa38ca884f032e5904f044cea1afca',
    '40f0ad7b297a549528fc74cc56d8f527f5cfe682cbfe84ead588168d0b9c25e4',
  ]);
  const claims = pendingLieferandoProofs(inputs());
  assert.deepEqual(claims.map(x => x.approvedAt), ['2026-12-14T15:18:27.000Z','2026-12-14T15:19:12.000Z','2026-12-15T08:09:04.000Z']);
  assert.equal(claims[2].address, 'Thaliastraße 116 1160 Wien');
  assert.equal(claims[2].distance, '1160 Wien (Thaliastraße)');
  assert.ok(claims.every(x => !x.pipelineLifecycle && !x.slackTs && !x.publishedAt));
});

test('reject mutations of terms, proof, identities, moderation, user decisions and prior request clocks', () => {
  for (const change of [
    (s,d) => { d.title += '!'; }, (s,d) => { d.description += ' Friday'; }, (s,d) => { d.url += '/'; },
    (s,d) => { d.pendingDealImage.sha256 = '0'.repeat(64); }, (s,d) => { d.pendingDealImage.supersedesSlackMessageTs = d.slackTs; },
    (s,d) => { d.slackFormEditTs = 'changed'; }, (s,d) => { d.pipelineLifecycle.manualDecision = 'rejected'; },
    (s,d) => { d.validity.status = 'blocked'; }, (s,d) => { d.liveEditedAt = dueISO; },
    (s,d) => s.moderation.blockedIds.push(d.id), (s,d) => s.moderation.hiddenDeals.push({ url: d.url }),
    (s,d) => s.active.push({ id:d.id }), (s,d) => s.recovery.push({ originalDeal: d }), (s,d) => s.edits.push({ dealId:d.id }),
    (s,d) => s.drafts.push(d), s => s.events.push(s.events[0]), s => { s.events[0].decision = 'rejected'; },
    s => { s.events[0].validationReasons.push('other'); }, (s,d) => { delete s.cache.lieferandoOffers[d.id]; },
    (s,d) => { s.cache.lieferandoOffers[d.id].nextAttemptAt = 'invalid'; },
  ]) {
    const state = inputs();
    change(state,state.drafts[0]);
    assert.deepEqual(pendingLieferandoProofs(state).map(x=>x.id), drafts.slice(1).map(d=>d.id), String(change));
  }
});

async function fixture(fn) {
  const { events, moderation, cache } = inputs();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-pending-proof-'));
  const put = (p,v) => { fs.mkdirSync(path.join(root,path.dirname(p)), {recursive:true}); fs.writeFileSync(path.join(root,p), JSON.stringify(v)); };
  try {
    put('docs/deals-pending-all.json',{ deals:drafts });
    put('docs/deal-review-feedback.json',{ events });
    put('docs/deal-moderation.json', moderation);
    put('docs/deals.json', { deals:[] });
    put('reviews/maintenance-source-evidence.json',cache);
    put('reviews/live-deal-integrity-policy.json',{ enabled:true, lieferandoFreshness:{ enabled:true } });
    const calls = [];
    const run = (now, settings = {}) => refreshMaintenanceEvidence({ root, now, clock:()=>now, renewRedemptions:true,
      fetchImpl:async url=>{
        calls.push(url);
        return new Response('{"restaurants":[]}',{headers:{'content-type':'application/json',date:now.toUTCString()}});
      }, ...settings });
    await fn({run,calls,put});
    for (const [file,expected] of [['deals',{deals:[]}], ['deals-pending-all',{deals:drafts}], ['deal-review-feedback',{events}]])
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'docs',file+'.json'))),expected);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
}

test('one slot per eligible postcode, a strict 24-hour cooldown, and no fabricated publication', () => fixture(async ({run,calls}) => {
  for (const options of [{offline:true},{renewRedemptions:false},{requireSameDay:true}]) await run(due,options);
  const early = await run(new Date(+due-1));
  assert.equal(early.report.pendingLieferando.length,3);
  assert.ok(early.report.pendingLieferando.every(row=>row.deferred.reason==='source-cooldown'));
  assert.equal(calls.length,0);
  const {report,cache} = await run(due);
  assert.equal(report.sourceRequests,2);
  assert.equal(report.offerPageAttempts,2);
  assert.deepEqual(calls.map(url=>url.split('/').at(-1)),['1100','1160']);
  assert.deepEqual(report.lieferando,[]);
  assert.equal(report.noAutomaticApproval,true);
  assert.ok(report.pendingLieferando.every(row=>row.observation==='unverified'));
  assert.ok(Object.values(cache.lieferandoOffers).every(row=>row.checkedAt===dueISO && row.reason==='discovery-data-incomplete'));
  assert.equal((await run(new Date(+due+day-1))).report.sourceRequests,0);
}));

test('a provider hold on the first postcode blocks the other postcode and survives the next day', () => fixture(async ({run}) => {
  const held = await run(due,{ fetchImpl:async()=>new Response('',{status:429,headers:{'retry-after':'172800'}}) });
  assert.equal(held.report.sourceRequests,1);
  assert.equal((await run(new Date(+due+day))).report.sourceRequests,0);
}));

test('live offers and pending approvals share the existing four offer slots', () => fixture(async ({run,calls,put}) => {
  const live = Array.from({length:5},(_,i)=>({id:'live-'+i,brand:'Example',approvedAt:initial.toISOString(),
    url:'https://www.lieferando.at/speisekarte/example-'+i,postalCode:String(1010+i*10),title:'30 % auf ausgewählte Produkte'}));
  put('reviews/live-deal-integrity-state.json',{quarantined:live.map(originalDeal=>({originalDeal,kind:'lieferando-current-offer-unverified'}))});
  const {report} = await run(due);
  assert.equal(report.sourceRequests,4);
  assert.equal(report.offerPageAttempts,4);
  assert.equal(calls.length,4);
  assert.equal(report.pendingLieferando.filter(r=>r.deferred?.reason==='run-request-budget').length,3);
}));
