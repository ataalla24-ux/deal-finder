import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { requireApprovalMap } from './approval-map-readiness.mjs';
import { enrichMap } from './deal-map-enrichment.mjs';
const now = new Date('2026-11-05T10:00:00Z');
const deal = { id: 'new-cafe', brand: 'Cafe Fixture', title: 'Kaffee gratis', category: 'Essen',
  description: 'Kaffee vor Ort', address: 'Am Hof 4, 1010 Wien', location: 'Wien' };
const validation = deals => ({ allowedDeals: deals, blockedDeals: [],
  results: deals.map(deal => ({ deal, decision: { allowed: true, reasons: [], warnings: [] } })) });
let calls = 0;
const lookup = async () => { calls++; return { latitude: 48.211, longitude: 16.369,
  address: 'Am Hof 4, 1010 Wien', source: 'official-fixture', featureId: 'fixture' }; };
const ready = await requireApprovalMap(validation([deal]), { now, lookup });
assert.equal(calls, 1);
assert.equal(ready.validation.allowedDeals.length, 1);
assert.ok(ready.map.locations.some(row => row.dealIds.includes(deal.id)));
const replay = await requireApprovalMap(validation([deal]), { now, map: ready.map, cache: ready.cache,
  catalog: ready.catalog, lookup: () => { throw Error('cached location must not refetch'); } });
assert.equal(replay.requests, 0);
assert.equal(replay.validation.allowedDeals.length, 1);
const missing = { ...deal, id: 'no-address', address: '', location: 'Wien' };
const held = await requireApprovalMap(validation([missing]), { now, lookup });
assert.equal(held.validation.allowedDeals.length, 0);
assert.equal(held.validation.blockedDeals[0].id, missing.id);
assert.equal(held.validation.summary.allowed, 0);
assert.equal(held.validation.summary.blocked, 1);
assert.equal(held.validation.report.blocked.length, 1);
assert.match(held.validation.results[0].decision.reasons[0], /Kartenstandort fehlt/);
const failed = await requireApprovalMap(validation([deal]), { now, lookup: async () => { throw Error('503'); } });
assert.equal(failed.validation.allowedDeals.length, 0);
const online = { id: 'online', brand: 'Online', title: 'Rabatt im Onlineshop', description: 'Nur online einloesen', location: 'Online' };
const exempt = await requireApprovalMap(validation([online]), { now, lookup });
assert.equal(exempt.validation.allowedDeals.length, 1);
assert.equal(exempt.requests, 0);
const existing = await requireApprovalMap(validation([missing]), { now, existingDeals: [missing], lookup });
assert.equal(existing.changed, false);
assert.equal(existing.validation.allowedDeals.length, 1);
const blocked = validation([deal]);
blocked.results[0].decision = { allowed: false, reasons: ['expired'] };
blocked.allowedDeals = []; blocked.blockedDeals = [deal];
assert.deepEqual((await requireApprovalMap(blocked, { now, lookup })).validation, blocked);

const original = { ...missing, id: 'official-source-fixture', url: 'https://cafemorgen.at/angebote/kaffee',
  title: 'Gratis Kaffee zum Fruehstueck', description: 'Gratis Kaffee zum Fruehstueck bei Cafe Fixture.',
  validUntil: '2026-11-30' };
const postal = { '@type': 'PostalAddress', streetAddress: 'Am Hof 4', postalCode: '1010', addressLocality: 'Wien' };
const business = { '@type': 'Restaurant', name: original.brand, address: postal, url: original.url, mainEntityOfPage: original.url };
const fixturePage = (url, message) => ({ url, status: 200, headers: { 'content-type': 'text/html' }, body: `<main>
  <script type="application/ld+json">${JSON.stringify(business)}</script><h1>${original.title}</h1><p>${message}</p></main>` });
const fetchPage = async url => url.endsWith('/robots.txt') ? { url, status: 404 }
  : fixturePage(url, 'Dieses Angebot gilt bei Cafe Fixture, Am Hof 4, 1010 Wien.');
const oldMap = { locations: [{ id: 'old-pin', address: 'Wollzeile 29, 1010 Wien', latitude: 48.21, longitude: 16.371,
  source: 'existing-proof', confidence: 1, managedBy: 'exact-vienna-address-v1', dealIds: ['existing'] }] };
const recovered = await requireApprovalMap(validation([original]), { now, lookup, map: oldMap, fetchPage, maxSourceRequests: 2 });
assert.equal(recovered.sourceRequests, 2);
assert.equal(recovered.validation.allowedDeals[0].id, original.id);
assert.deepEqual(recovered.map.locations[0], oldMap.locations[0]);
assert.ok(recovered.map.locations.some(row => row.dealIds.includes(original.id)));
const unproven = await requireApprovalMap(validation([original]), { now, lookup, map: oldMap, maxSourceRequests: 2,
  fetchPage: async url => url.endsWith('/robots.txt') ? { url, status: 404 } : fixturePage(url, 'Cafe Fixture, Am Hof 4, 1010 Wien.') });
assert.equal(unproven.validation.allowedDeals.length, 0);
assert.deepEqual(unproven.map, oldMap);
assert.equal(unproven.projectionChanged, false);
console.log('PASS: new on-site map gate, cached exact reuse, missing address, outage, online exemption, prior live preservation and validity guard');

// Keep SCS offers separate even if an old address override points to a
// different participating branch of precisely the same chain promotion.
const scsUrl = 'https://www.westfield.com/en/austria/scs/restaurants/offers/westfield-club-10percent-rabatt-auf-das-gesamte-sortiment/192033';
const scs = {
  id: 'benefit-centre-scs-192033', brand: 'Nordsee Restaurant', originSource: 'member-benefits-scraper',
  url: scsUrl, title: 'Nordsee Restaurant: 10 % mit Westfield Club', address: 'Shopping City Süd, 2334 Vösendorf',
  distance: 'Westfield Shopping City Süd (SCS), Vösendorf', city: 'Vösendorf', validFrom: '2024-03-18', validUntil: '2027-12-31',
  evidence: { type: 'official-centre-offer', sourceUrl: scsUrl, catalogLocationId: 'nordsee-at-1438',
    branchUrl: 'https://www.westfield.com/en/austria/scs/shops/nordsee-restaurant/72069' },
};
const scsCatalog = JSON.parse(readFileSync(new URL('../reviews/map-location-catalog.json', import.meta.url)));
const scsPin = scsCatalog.locations.find(row => row.id === 'nordsee-at-1438');
const dzPin = scsCatalog.locations.find(row => row.id === 'nordsee-at-1427');
const scsInput = { now, catalog: scsCatalog, maxSourceRequests: 4, map: { locations: [{ ...dzPin, dealIds: ['existing'] }] },
  lookup: async () => assert.fail('No Vienna geocoding for SCS'), fetchPage: async () => assert.fail('No secondary SCS source request') };
const scsReady = await requireApprovalMap(validation([scs]), scsInput);
assert.equal(scsReady.validation.allowedDeals.length, 1);
assert.equal(scsReady.requests + scsReady.sourceRequests, 0);
assert.deepEqual(scsReady.map.locations.filter(row => row.dealIds.includes(scs.id)).map(row => row.id), [scsPin.id]);
assert.deepEqual(scsReady.map.locations[0], scsInput.map.locations[0]);
const germanUrl = scsUrl.replace('/en/', '/de/');
const germanBranch = 'https://www.westfield.com/de/austria/scs/geschafte/nordsee-restaurant/72069';
const germanScs = { ...scs, url: germanUrl, evidence: { ...scs.evidence, sourceUrl: germanUrl, branchUrl: germanBranch } };
const germanReady = await requireApprovalMap(validation([germanScs]), scsInput);
assert.equal(germanReady.requests + germanReady.sourceRequests, 0);
assert.deepEqual(germanReady.map.locations, scsReady.map.locations);
// The approved projection omits past start dates. The end date stays mandatory.
const approvedScs = await requireApprovalMap(validation([{ ...scs, validFrom: undefined }]), scsInput);
assert.deepEqual(approvedScs.map.locations, scsReady.map.locations);
const wrongInputs = [
  { id: 'benefit-centre-scs-192034' }, { url: scs.url.replace('scs', 'donauzentrum') }, { brand: 'Sektbar' },
  { city: 'Wien', address: dzPin.address }, { distance: 'Wien' }, { postalCode: '1220' }, { latitude: dzPin.latitude },
  { validFrom: '2026-11-06' }, { validUntil: '2026-11-04' }, { validUntil: undefined },
  { evidence: {} }, { evidence: { ...scs.evidence, sourceUrl: 'https://example.at' } },
  { evidence: { ...scs.evidence, catalogLocationId: dzPin.id } },
  { evidence: { ...scs.evidence, branchUrl: germanBranch } },
  { url: germanUrl, evidence: { ...scs.evidence, sourceUrl: germanUrl } },
  { url: germanUrl, evidence: { ...germanScs.evidence, branchUrl: germanBranch.replace('geschafte', 'shops') } },
  { evidence: { ...scs.evidence, branchUrl: scs.evidence.branchUrl.replace('72069', '72333') } },
];
for (const edit of wrongInputs) {
  const r = await requireApprovalMap(validation([{...scs, ...edit}]), scsInput);
  assert.equal(r.requests + r.sourceRequests, 0);
  assert.equal(r.validation.allowedDeals.length, 0, JSON.stringify(edit));
  assert.equal(r.projectionChanged, false);
}
for (const options of [
  { reviewed: { [scs.id]: { locations: [{street:'Wagramer Straße', number:'94', postalCode:'1220'}] } } },
  { catalog: { locations: [dzPin] } },
  ...[{ source: 'other' }, { confidence: 0.1 }, { address: dzPin.address }, { validUntil: '2026-10-31' }]
    .map(edit => ({ catalog: {locations: [{...scsPin, ...edit}] } })),
]) {
  const r = await requireApprovalMap(validation([scs]), {...scsInput,...options});
  assert.equal(r.requests + r.sourceRequests, 0);
  assert.equal(r.validation.allowedDeals.length, 0);
}
const invalidPin = { ...dzPin, dealIds: [scs.id] };
const rebuilt = await enrichMap({ ...scsInput, deals: [scs], map: { locations: [invalidPin] } });
assert.deepEqual(rebuilt.map.locations.map(row => row.id), [scsPin.id]);
assert.equal(rebuilt.requests, 0);
const expired = await enrichMap({ ...scsInput, deals: [scs], map: rebuilt.map, now: new Date('2027-12-31T23:00:00Z') });
assert.equal(expired.map.locations.length, 0);
console.log('PASS: exact official SCS branch only, no Vienna fallback, no extra requests, stale links removed');

{
  const retry = {...deal, approvalPublicationMode:'two-stage-v1', city:'Wien', postalCode:'1010',
    pipelineLifecycle:{manualDecision:'approved'}, enrichmentPending:true, enrichmentFields:['description','map']};
  const verified = {now,twoStage:true,map:ready.map,cache:ready.cache,catalog:ready.catalog,maxRequests:0};
  const fixed = await requireApprovalMap(validation([retry]),verified);
  assert.deepEqual(fixed.validation.allowedDeals[0].enrichmentFields,['description']);
  assert.ok(fixed.map.locations.some(l=>l.address===retry.address && l.dealIds.includes(retry.id)));
  for (const patch of [{pipelineLifecycle:{}},{postalCode:'1080'},{location:'Salzburg'},
    {brand:'Different'},{address:'Neuer Markt 2, 1010 Wien'}]) {
    const res=await requireApprovalMap(validation([{...retry,...patch}]),verified);
    assert.ok(!res.validation.allowedDeals.length || res.validation.allowedDeals[0].enrichmentFields.includes('map'));
  }
}
