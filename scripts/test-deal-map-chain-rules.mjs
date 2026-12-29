import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {matchChainRule} from './deal-map-chain-rules.mjs';
import {inspectDealLocation,enrichMap} from './deal-map-enrichment.mjs';
import {requireApprovalMap} from './approval-map-readiness.mjs';
import {readFileSync} from 'node:fs';
const today='2026-11-05', now=new Date(today+'T12:00:00Z');
const locations=[{id:'a',name:'Fixture Nord',address:'Am Hof 1, 1010 Wien',latitude:48.21,longitude:16.37,source:'verified-fixture',confidence:1},
  {id:'b',name:'Fixture Sued',address:'Wollzeile 2, 1010 Wien',latitude:48.22,longitude:16.38,source:'verified-fixture',confidence:1}];
const rule={id:'fixture',reviewed:true,brands:['Fixture'],sourceUrls:['https://fixture.example/coupons'],titleTerms:['Gutschein'],
  locationIds:['a','b'],excludedLocationIds:[],evidenceUrl:'https://fixture.example/coupons',validFrom:'2026-11-01',validUntil:'2026-11-30',
  allowedExclusions:['an Autobahnraststaetten']};
const deal={id:'new-coupon',brand:'Fixture',title:'1+1 mit Gutschein',description:'In allen teilnehmenden Filialen.',url:'https://fixture.example/coupons',distance:'Wien'};
const catalog={locations,chainRules:[rule]}, map={locations:[]};
assert.equal(matchChainRule(deal,[rule],today).id,'fixture');
for(const changed of [{brand:'Impostor'},{url:'https://fixture.example/other'},{url:'https://fixture.example/coupons?unreviewed=1'},
  {title:'Ein anderes Produkt'},{description:'Nur im Restaurant Donauzentrum.'},{description:'Ausgenommen Hauptbahnhof.'}]) {
  assert.equal(matchChainRule({...deal,...changed},[rule],today),null);
}
assert.equal(matchChainRule(deal,[rule],'2026-12-01'),null);
assert.equal(matchChainRule(deal,[{...rule,validUntil:null}],'2026-12-01').id,'fixture');
assert.equal(matchChainRule(deal,[rule,{...rule,id:'ambiguous'}],today),null);
assert.equal(matchChainRule(deal,[{...rule,excludedLocationIds:['b']}],today),null);
assert.equal(inspectDealLocation(deal,{map,catalog,today}).locationIds.length,2);
assert.equal(inspectDealLocation(deal,{map,catalog:{...catalog,locations:locations.slice(0,1)},today}).status,'needs-review');
const addressRule={...rule,locationIds:[],addresses:[{street:'Am Hof',number:'1',postalCode:'1010'},{street:'Wollzeile',number:'2',postalCode:'1010'}]};
assert.deepEqual(inspectDealLocation(deal,{map,catalog:{locations,chainRules:[addressRule]},today}).locationIds,['a','b']);
assert.equal(inspectDealLocation(deal,{map,catalog:{locations:locations.slice(0,1),chainRules:[addressRule]},today}).status,'address-ready');
const narrow=inspectDealLocation({...deal,address:'Am Hof 1, 1010 Wien'},{map,catalog,today});
assert.deepEqual(narrow.locationIds,['a']);
const named=inspectDealLocation({...deal,distance:'Fixture Nord, Wien'},{map,catalog,today});
assert.deepEqual(named.locationIds,['a']);
const manual=inspectDealLocation(deal,{map,catalog,today,reviewed:{[deal.id]:{locations:[{street:'Am Hof',number:'1',postalCode:'1010'}]}}});
assert.deepEqual(manual.locationIds,['a']);
const online=inspectDealLocation({...deal,description:'Nur online einloesen.'},{map,catalog,today});
assert.equal(online.status,'online-only');
let calls=0;
const result=await enrichMap({deals:[deal],map,catalog,now,lookup:async()=>{calls++;throw Error('No network needed');},maxRequests:0});
assert.equal(calls,0); assert.equal(result.report.mappedDeals,1);
assert.ok(result.map.locations.every(location=>location.dealIds.includes(deal.id)));
const replay=await enrichMap({deals:[deal],map:result.map,catalog:{...result.catalog,chainRules:[rule]},now,maxRequests:0});
assert.deepEqual(replay.map,result.map);
const validation={allowedDeals:[deal],blockedDeals:[],results:[{deal,decision:{allowed:true,reasons:[],warnings:[]}}]};
const approval=await requireApprovalMap(validation,{map,catalog,now,maxRequests:0});
assert.equal(approval.validation.allowedDeals.length,1);
assert.equal(approval.requests,0);
const missing=await requireApprovalMap(validation,{map,catalog:{...catalog,locations:[]},now,maxRequests:0});
assert.equal(missing.validation.allowedDeals.length,0);
const partialCatalog={...catalog,chainRules:[{...rule,incomplete:true}]};
assert.equal(inspectDealLocation(deal,{map,catalog:partialCatalog,today}).status,'partially-mapped');
const partialResult=await enrichMap({deals:[deal],map,catalog:partialCatalog,now,maxRequests:0});
assert.equal(partialResult.map.locations.length,2);
assert.equal(partialResult.report.unresolvedDeals,1);
assert.equal(partialResult.report.deals[0].status,'partially-mapped');
const partialApproval=await requireApprovalMap(validation,{map,catalog:partialCatalog,now,maxRequests:0});
assert.equal(partialApproval.validation.allowedDeals.length,0);
const existingPartial=await requireApprovalMap(validation,{map,catalog:partialCatalog,now,maxRequests:0,existingDeals:[deal]});
assert.equal(existingPartial.validation.allowedDeals.length,1);
const productionRules=JSON.parse(readFileSync(new URL('../reviews/map-chain-rules.json',import.meta.url))).rules;
const xxxRule=productionRules.find(rule=>rule.id==='xxxlutz-november-2026-happy-hour-vienna-restaurants');
const xxx={id:'g2-13q9t1x',brand:'XXXLutz',url:xxxRule.sourceUrls[0],title:'XXXLutz: Zwei Schnitzel um 8 € oder zwei Grillteller um 12 €',
  description:'Mit Gutschein taeglich ab 16 Uhr.',distance:'Wien'};
assert.deepEqual(matchChainRule(xxx,productionRules,'2026-11-21').addresses.map(row=>row.postalCode),
  ['1030','1150','1210','1220']);
for(const change of [{id:'unrelated'}, {title:'Zwei Schnitzel um 8 €'}, {metaGraphCaption:'Ausgenommen Donauzentrum.'},
  {description:'Nur im Möbelhaus Wien 3.'}, {description:'Gültig in ausgewählten Restaurants.'}, {validUntil:'2026-11-20'}]) {
  assert.equal(matchChainRule({...xxx,...change},productionRules,'2026-11-21'),null);
}
assert.equal(matchChainRule(xxx,productionRules,'2026-12-09'),null);
const productionCatalog=JSON.parse(readFileSync(new URL('../reviews/map-location-catalog.json',import.meta.url)));
// Confirmed on 2026-12-29 against https://www.ikea.com/at/de/stores/ and each
// store page. The officialLocationId here is the store page slug. One Wien Nord
// store is used both by the exact breakfast address and by the Family rule.
const ikeaCatalog = { ...productionCatalog, chainRules: productionRules };
const ikeaLive = JSON.parse(readFileSync(new URL('../docs/deal-map-locations.json', import.meta.url))).locations;
for (const [id, slug, address] of [
  ['ikea-westbahnhof', 'wien-westbahnhof', 'Europaplatz 1, 1150 Wien'],
  ['ikea-wien-nord', 'wien-nord', 'Sverigestraße 1A, 1220 Wien'],
]) {
  const branch = productionCatalog.locations.find(row => row.id === id);
  assert.equal(branch.address, address);
  for (const list of [productionCatalog.locations, ikeaLive]) {
    const matches = list.filter(row => row.id === id || (row.chainId === 'ikea-vienna-area'
      && (row.name === branch.name || row.officialLocationId === slug)));
    // A branch can leave the public map when its last offer expires.
    assert.ok(matches.length <= 1, 'Duplicate IKEA branch ' + slug);
    for (const row of matches) {
      assert.equal(row.id, id);
      assert.equal(row.officialLocationId, slug);
      assert.equal(row.address, address);
      assert.equal(row.latitude, branch.latitude);
      assert.equal(row.longitude, branch.longitude);
    }
  }
}
const ikeaFixtures = [
  { id: 'test-ikea-family', brand: 'IKEA', title: 'IKEA Family: Kaffee oder Tee gratis',
    url: 'https://www.ikea.com/at/de/ikea-family/benefits/', distance: 'Wien, ausgenommen IKEA Wien Westbahnhof' },
  { id: 'test-ikea-breakfast', brand: 'IKEA', title: 'Frühstück', address: 'Sverigestraße 1A, 1220 Wien' },
  { id: 'test-ikea-west', brand: 'IKEA', title: 'Restaurant', distance: 'IKEA Wien Westbahnhof' },
  { id: 'test-ikea-named', brand: 'IKEA', title: 'Restaurant', distance: 'IKEA Wien Nord' },
];
const ikeaInput = { deals: ikeaFixtures, map: { locations: [] }, catalog: ikeaCatalog,
  now: new Date('2026-12-29T12:00:00Z'), maxRequests: 0 };
const ikeaResult = await enrichMap(ikeaInput);
assert.equal(ikeaResult.requests, 0);
const pinsFor = id => ikeaResult.map.locations.filter(pin => pin.dealIds.includes(id)).map(pin => pin.id).sort();
assert.deepEqual(pinsFor('test-ikea-family'), ['ikea-voesendorf', 'ikea-wien-nord']);
assert.deepEqual(pinsFor('test-ikea-breakfast'), ['ikea-wien-nord']);
assert.deepEqual(pinsFor('test-ikea-named'), ['ikea-wien-nord']);
assert.deepEqual(pinsFor('test-ikea-west'), ['ikea-westbahnhof']);
assert.deepEqual((await enrichMap({ ...ikeaInput, map: ikeaResult.map,
  catalog: { ...ikeaResult.catalog, chainRules: productionRules } })).map, ikeaResult.map);

// Scheduled venues must not be inherited by unrelated campaigns, including
// after the location and a dated binding have already been published.
const marketRule = productionRules.find(row => row.id === 'schoenbrunn-lebkuchen-2026-12-12');
assert.equal(marketRule.sourceCaptionSha256, '8970ce5802e02434680c3ba455f809f678c525524c88da6d7863abafab0ab0a1');
const market = {
  id: 'meta-ig-18117605237596438', brand: 'Schönbrunn', url: 'https://www.instagram.com/p/DgkGupijf43/',
  title: 'Gratis Lebkuchen verzieren & Live-Eisschnitzen', validUntil: '2026-12-12', distance: 'Wien',
  metaGraphVerified: true, metaGraphAccepted: true,
  metaGraphCaption: 'Lebkuchen verzieren und Live-Eisschnitzen am 8. & 12. Dezember im Ehrenhof von Schönbrunn.',
};
const testMarketRule = { ...marketRule, sourceCaptionSha256: createHash('sha256').update(market.metaGraphCaption).digest('hex') };
const evo = {
  id: 'fc4g-1f2mc3', brand: 'EVO Fitness', url: 'https://join.evofitness.at/eroffnungen/',
  title: 'EVO Fitness: bis zu 2 Monate gratis zur Eröffnung', distance: 'Wien Seestadt und Wien Ruckergasse',
  description: 'Für EVO Seestadt und Ruckergasse, Eröffnung angekündigt für Anfang 2027. Die Mitgliedschaft startet zur Eröffnung. Bei Eröffnung ab dem 14. des Monats sind der Eröffnungsmonat und zwei Folgemonate gratis. Danach 64,90 € pro Monat bei Fortsetzung. Bei Kündigung endet die Mitgliedschaft mit Ende des Folgemonats. Bedingungen für den gewählten Club prüfen.',
};
const campaignRules = productionRules.map(row => row === marketRule ? testMarketRule : row);
const campaignInput = { deals: [market, evo], map, catalog: { ...productionCatalog, chainRules: campaignRules },
  now: new Date('2026-12-12T22:59:59.999Z'), maxRequests: 0 };
const mappedCampaigns = await enrichMap(campaignInput);
const pins = mappedCampaigns.map.locations;
assert.equal(mappedCampaigns.requests, 0);
assert.equal(pins.length, 3);
const marketPin = pins.find(pin => pin.dealIds.includes(market.id));
assert.equal(marketPin.coordinatePrecision, 'market-area');
assert.equal(marketPin.address, 'Ehrenhof, Schloss Schönbrunn, 1130 Wien');
assert.ok(marketPin.source.endsWith('ADVENTMARKTOGD.79550'));
const gyms = pins.filter(pin => pin.dealIds.includes(evo.id));
assert.deepEqual(gyms.map(pin => pin.address).sort(), ['Ruckergasse 30, 1120 Wien', 'Sonnenallee 30, 1220 Wien']);
assert.ok(gyms.every(pin => pin.name.includes('Eröffnung Anfang 2027 geplant')));
const replayInput = { ...campaignInput, map: mappedCampaigns.map, catalog: { ...mappedCampaigns.catalog, chainRules: campaignRules } };
assert.deepEqual((await enrichMap(replayInput)).map, mappedCampaigns.map);
const pastMarket = await enrichMap({ ...replayInput, now: new Date('2026-12-12T23:00:00Z') });
assert.deepEqual(pastMarket.map.locations, gyms);
assert.equal(matchChainRule(market, campaignRules, '2026-12-11'), null);
for (const changes of [{metaGraphAccepted: false}, {metaGraphCaption: 'Andere Aktion'}, {validUntil: '2026-12-13'},
  {id: 'different-offer'}, {title: 'Gratis Lebkuchen'}]) {
  const updated = { ...market, address: marketPin.address, location: marketPin.name, ...changes };
  assert.deepEqual((await enrichMap({ ...replayInput, deals: [updated] })).map.locations, []);
}
for (const changes of [{id: 'other'}, {distance: 'Wien Ruckergasse'}, {distance: gyms[0].name},
  {description: 'Angebot nur in der Seestadt'}, {title: 'Gratis Probetraining'}, {url: 'https://evofitness.at/'}]) {
  assert.deepEqual((await enrichMap({ ...replayInput, deals: [{ ...evo, ...changes }] })).map.locations, []);
}
const alteredRules = campaignRules.map(row => row.id === 'evo-wien-eroeffnungen-2027' ? { ...row, id: 'other' } : row);
assert.deepEqual(inspectDealLocation(evo, { catalog: { ...productionCatalog, chainRules: alteredRules },
  today: '2026-12-12' }).locationIds, []);
const aidaRule = productionRules.find(rule => rule.id === 'aida-pink-weeks-2026-vienna');
assert.equal(aidaRule.sourceCaptionSha256, 'e81e5d2d77ce8700181b0dc3f9e1803f74943baed633121fcfadf0f790703a0d');
const caption = 'Gutscheine gelten in den AÏDA-Filialen in Wien und Niederösterreich, ausgenommen Flughafen Wien.';
const testAidaRule = { ...aidaRule, sourceCaptionSha256: createHash('sha256').update(caption).digest('hex') };
const aida = {
  id: 'meta-ig-18121024280323002', brand: 'AIDA', title: 'AÏDA Pink Weeks mit Gutschein',
  url: 'https://www.instagram.com/p/DgHWmA1MY02/', validUntil: '2026-11-30',
  description: 'In allen Filialen in Wien und Niederösterreich außer am Flughafen Wien einlösen.',
  metaGraphCaption: caption, metaGraphAccepted: true, metaGraphVerified: true,
};
const aidaCatalog = { ...productionCatalog, chainRules: [testAidaRule] };
const aidaDay = '2026-11-30', aidaNow = new Date(aidaDay + 'T12:00:00Z');
assert.equal(matchChainRule(aida, [testAidaRule], aidaDay)?.id, aidaRule.id);
for (const change of [
  { id: 'different-campaign' }, { url: 'https://www.instagram.com/p/DfmOdD-MGGT/' },
  { metaGraphCaption: 'Gutschein in allen Filialen.' }, { metaGraphAccepted: false },
  { metaGraphVerified: false }, { metaGraphBlockingReason: 'source unavailable' },
  { validUntil: '2026-12-01' }, { validUntil: '' }, { description: 'Ausgenommen Opernring.' },
]) {
  assert.equal(matchChainRule({ ...aida, ...change }, [testAidaRule], aidaDay), null, JSON.stringify(change));
}
assert.equal(matchChainRule(aida, [testAidaRule], '2026-11-23'), null);
const aidaMap = await enrichMap({ deals: [aida], map, catalog: aidaCatalog, now: aidaNow, maxRequests: 0 });
assert.deepEqual(aidaMap.map.locations.map(row => row.id).sort(), [...aidaRule.locationIds].sort());
assert.equal(aidaMap.map.locations.length, 22);
assert.equal(aidaMap.requests, 0);
assert.ok(aidaMap.map.locations.every(row =>
  /, 1(?:0[1-9]|1\d|2[0-3])0 Wien$/.test(row.address)
    && row.source === 'official_aida_store_locator'
    && !/flughafen|terminal/i.test(row.name + row.address)));
const nextDay = await enrichMap({ deals: [aida], map: aidaMap.map,
  catalog: { ...aidaMap.catalog, chainRules: [testAidaRule] },
  now: new Date('2026-12-01T12:00:00Z'), maxRequests: 0 });
assert.deepEqual(nextDay.map.locations, [], 'AIDA branch associations stop after the exact campaign window');
const fish={id:'current-fish-coupon',brand:'NORDSEE',url:'https://www.nordsee.com/at/coupons',
  title:'2 Classic Fish Burger + Megafrites + 1 Softdrink 0,5 l PET: Mehr als 20 % Rabatt',
  description:'Gültig bis 30.11.2026 in allen teilnehmenden Restaurants in Österreich. Nicht gültig an Autobahnraststätten.',
  validUntil:'2026-11-30',distance:'Teilnehmende Restaurants in Österreich'};
const fishRule=matchChainRule(fish,productionRules,'2026-11-13');
assert.equal(fishRule.id,'nordsee-november-coupons-2026');
const fishLocation=inspectDealLocation(fish,{map,catalog:{...productionCatalog,chainRules:productionRules},today:'2026-11-13'});
assert.deepEqual([...fishLocation.locationIds].sort(),[...fishRule.locationIds].sort());
assert.equal(fishLocation.locationIds.length,12);
assert.equal(matchChainRule({...fish,description:fish.description+' Nur im Restaurant Donauzentrum.'},productionRules,'2026-11-13'),null);
assert.equal(matchChainRule(fish,productionRules,'2026-12-01'),null);
const reviewedCoupons=JSON.parse(readFileSync(new URL('../reviews/nordsee-coupon-cards-20261113.json',import.meta.url)));
for(const card of reviewedCoupons.cards) {
  const coupon={...fish,title:card.footer.split('\n')[0],description:card.footer};
  assert.equal(matchChainRule(coupon,productionRules,'2026-11-13')?.id,fishRule.id,card.couponCode);
}
console.log('PASS: campaign identity/window, full branch set, exact/manual/named branch precedence, exclusions, incomplete catalog hold, cached replay and approval integration');
