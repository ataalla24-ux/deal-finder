import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inspectDealLocation, enrichMap } from './deal-map-enrichment.mjs';
import { matchChainRule } from './deal-map-chain-rules.mjs';
import { dealImageAssetKeyForSelection } from '../scraper/deal-image-subject.js';
import { readUnlabelledCatalogPhoto } from '../scraper/owned-catalog-photos.js';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => JSON.parse(fs.readFileSync(new URL('../' + file, import.meta.url)));
const rules = read('reviews/map-chain-rules.json').rules;
const catalog = {...read('reviews/map-location-catalog.json'), chainRules: rules};
const reviewed = read('reviews/map-addresses.json');
const today = '2026-12-03';
const stroeckRule = rules.find(row => row.id === 'stroeck-newsletter-vienna-owner-default-2026-12-03');
const lidlRule = rules.find(row => row.id === 'lidl-weihnachtsbim-2026-station-areas');
// Only public offer copy and reviewed map identities; no private intake rows.
const stroeck = {id: stroeckRule.dealIds[0], brand: 'Ströck', url: stroeckRule.sourceUrls[0],
  title: stroeckRule.titleTerms[0], description: stroeckRule.requiredDescription, distance: 'Wien'};
const lidl = {id: lidlRule.dealIds[0], brand: 'Lidl Österreich', url: lidlRule.sourceUrls[0],
  title: 'Weihnachtsbim: alkoholfreier Punsch & Ringfahrt um 1,99 €',
  description: 'Vom 5. bis 13. Dezember 2026: 0,25 l Punsch inklusive Ringfahrt.',
  validFrom: '2026-12-05', validUntil: '2026-12-13', distance: 'Karlsplatz/Resselpark · Schwedenplatz'};

test('owner default retains all 74 verified Vienna branches only with the visible uncertainty', () => {
  const check = inspectDealLocation(stroeck, {catalog, today});
  assert.equal(check.status, 'mapped');
  assert.equal(check.locationIds.length, 74);
  assert.ok(check.locationIds.every(id => !stroeckRule.excludedLocationIds.includes(id)));
  for (const patch of [{description: 'Garantiert in allen Filialen'}, {id: 'community:another'},
    {url: 'https://stroeck.at/'}, {brand: 'Andere Kette'}, {title: 'Gratis Kaffee'}]) {
    assert.equal(matchChainRule({...stroeck, ...patch}, rules, today), null);
  }
});

test('Lidl gets two evidenced station areas, never a random retail branch or invented platform', async () => {
  const result = await enrichMap({deals: [lidl], map: {locations: []}, catalog, reviewed,
    now: new Date(today + 'T19:00:00Z'), maxRequests: 0,
    lookup: () => { throw Error('No geocoding needed'); }});
  assert.equal(result.requests, 0);
  assert.deepEqual(result.map.locations.map(row => row.id).sort(), [...lidlRule.locationIds].sort());
  assert.ok(result.map.locations.every(row => row.coordinatePrecision === 'station-area'));
  assert.equal(matchChainRule(lidl, rules, '2026-12-14'), null);
  assert.equal(matchChainRule({...lidl, validUntil: '2027-12-13'}, rules, today), null);
});

test('Dag Doener exact original location is mapped only for its reviewed merchant and opening window', () => {
  const id = 'meta-ig-18135951745793846';
  const deal = {id, brand: 'Dag Döner', title: 'Eröffnung: Döner + Getränk ab 3,50 €',
    url: 'https://www.instagram.com/p/Dge4Zsel9Vl/', address: 'Meidlinger Hauptstraße 67, 1120 Wien'};
  const check = inspectDealLocation(deal, {catalog, reviewed, today});
  assert.equal(check.status, 'mapped');
  assert.deepEqual(check.locationIds, ['dag-doener-meidlinger-hauptstrasse-67']);
  assert.notEqual(inspectDealLocation(deal, {catalog, reviewed, today: '2026-12-05'}).status, 'mapped');
  assert.notEqual(inspectDealLocation({...deal, brand: 'Other'}, {catalog, reviewed, today}).status, 'mapped');
});

test('new punch preview is product-specific, owned and leaves old selection versions untouched', () => {
  const selection = {catalogVersion: 2, selectionVersion: 4};
  assert.equal(dealImageAssetKeyForSelection(lidl, selection), 'fruit-punch');
  assert.ok(readUnlabelledCatalogPhoto(root, 'fruit-punch'));
  for (const title of ['Rum-Punsch', 'Punsch-Krapfen', 'Punsch-Sirup', 'Alkoholfreier Punsch in der Flasche']) {
    assert.notEqual(dealImageAssetKeyForSelection({...lidl, title}, selection), 'fruit-punch');
  }
  for (const selectionVersion of [undefined, 3]) {
    assert.notEqual(dealImageAssetKeyForSelection(lidl, {catalogVersion: 2, selectionVersion}), 'fruit-punch');
  }
  assert.equal(dealImageAssetKeyForSelection({title: 'Eröffnung: Döner + Getränk ab 3,50 €', category: 'essen'}, selection), 'kebab');
});
