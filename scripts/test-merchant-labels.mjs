import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inferPreferredBrand, normalizeDealRecord } from '../scraper/deal-normalization-utils.js';
import { inspectDealContentQuality } from '../scraper/deal-content-quality-utils.js';
import { applyReviewedContent } from './apply-reviewed-content.mjs';
import { readApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { enrichMap } from './deal-map-enrichment.mjs';

const instagram = 'https://www.instagram.com/p/TEST/';
for (const [label, expected] of [
  ['Cafe Beispiel on Instagram', 'Cafe Beispiel'],
  ['Cafe Beispiel auf Instagram:', 'Cafe Beispiel'],
  ['Zushi Market on Instagram', 'Zushi Market'],
  ['@zushimarket', 'Zushi Market'],
]) assert.equal(inferPreferredBrand({ brand: label, url: instagram }), expected);
assert.equal(inferPreferredBrand({ brand: 'Cafe Beispiel on TikTok', url: 'https://www.tiktok.com/@cafe/video/1' }), 'Cafe Beispiel');
assert.equal(inferPreferredBrand({ brand: 'Cafe Beispiel auf Facebook', url: 'https://www.facebook.com/cafe/posts/1' }), 'Cafe Beispiel');
for (const deal of [
  { brand: 'Cafe Beispiel on Instagram', url: 'https://example.com' },
  { brand: 'Cafe Beispiel on Instagram', url: 'https://instagram.com.example.com/p/1' },
  { brand: 'Cafe Beispiel on Instagram Live', url: instagram },
  { brand: 'Cafe Beispiel on TikTok', url: instagram },
]) assert.equal(inferPreferredBrand(deal), deal.brand, 'do not trim unrelated or non-suffix text');
assert.equal(inferPreferredBrand({ brand: 'Instagram', url: instagram, metaGraphCaption: 'Kebap + Pepsi oder Ayran um 5 EUR. #abraKEBAPra' }), 'Abra Kebapra');
assert.equal(inferPreferredBrand({ brand: 'Instagram', url: instagram, metaGraphCaption: '#unbekannteslokal #wien #kebap' }), 'Instagram', 'an arbitrary hashtag is not proof of merchant identity');
assert.equal(inferPreferredBrand({ brand: 'Instagram', url: instagram, metaGraphCaption: '#zushimarketfans #abrakebaprafans' }), 'Instagram', 'known aliases require word boundaries');
assert.equal(inferPreferredBrand({ brand: 'Other Restaurant', url: instagram, metaGraphCaption: 'Anzeige #zushimarket' }), 'Other Restaurant', 'do not overwrite a specific merchant using an incidental mention');
assert.equal(inferPreferredBrand({ brand: 'Instagram', url: instagram, title: '20 % Rabatt bei Thalia' }), 'Thalia');
assert.equal(inferPreferredBrand({ brand: 'Instagram', url: instagram, description: 'Kebap in der Thaliastraße 23' }), 'Instagram');
const suffix = normalizeDealRecord({ brand: 'Cafe Beispiel on Instagram', url: instagram,
  title: '1+1 Pizza bei Cafe Beispiel on Instagram', description: 'Nur mit Instagram-Follow.' });
assert.equal(suffix.brand, 'Cafe Beispiel');
assert.equal(suffix.title, '1+1 Pizza bei Cafe Beispiel');
assert.match(suffix.description, /Instagram-Follow/, 'real platform redemption conditions remain');
for (const brand of ['Instagram', 'TikTok', 'Instagram Deal']) {
  assert.ok(inspectDealContentQuality({brand, url: instagram}).some(issue => issue.code === 'unresolved-merchant'));
}
assert.ok(!inspectDealContentQuality({brand: 'Zushi Market', url: instagram}).some(issue => issue.code === 'unresolved-merchant'));

// Reproduce both real erroneous source records without using live network data.
const evidence = JSON.parse(fs.readFileSync(new URL('../reviews/merchant-labels-20261130/source-evidence.json', import.meta.url)));
const manifest = JSON.parse(fs.readFileSync(new URL('../reviews/merchant-labels-20261130/manifest.json', import.meta.url)));
const originals = evidence.sources.map(row => ({ ...row, ...(row.approvedExpiryEvidence?.period || {}) }));
const unrelated = { id: 'keep-this', brand: 'Other Cafe', title: 'Kaffee', votes: 5 };
const before = { deals: [...originals, unrelated] };
const result = applyReviewedContent(before, { edits: [] }, manifest);
assert.deepEqual(result.bundle.deals[2], unrelated);
for (const review of manifest.reviews) {
  const row = result.bundle.deals.find(item => item.id === review.dealId);
  for (const [key, value] of Object.entries(review.patch)) assert.equal(normalizeDealRecord(row)[key], value);
  const original = originals.find(item => item.id === row.id);
  assert.equal(row.approvedAt, original.approvedAt);
  assert.deepEqual(row.pipelineLifecycle, original.pipelineLifecycle);
  assert.deepEqual(row.approvedExpiryEvidence, original.approvedExpiryEvidence, 'ordinary edit leaves original evidence intact for explicit source review');
}
const proof = evidence.receiptRebind;
const zushi = result.bundle.deals.find(row => row.id === proof.id);
assert.equal(proof.after.sourceHash, proof.before.sourceHash);
assert.equal(proof.after.sourceText, proof.before.sourceText);
assert.equal(proof.after.verifiedAt, proof.before.verifiedAt);
assert.equal(proof.after.approvedAt, proof.before.approvedAt);
assert.deepEqual(proof.after.period, proof.before.period);
// Include canonical source date, which is independently part of the receipt binding.
Object.assign(zushi, { sourcePublishedAt: proof.after.sourcePublishedAt,
  sourcePublishedAtSource: proof.after.sourcePublishedAtSource, approvedExpiryEvidence: proof.after });
assert.ok(readApprovedExpiryEvidence(zushi));
assert.equal(readApprovedExpiryEvidence({...zushi,brand:'Other Cafe'}), null, 'merchant binding remains strict');
const correctedMapRow = evidence.mapNameCorrections.find(row => row.file === 'docs/deal-map-locations.json');
const correctedCatalogRow = evidence.mapNameCorrections.find(row => row.file === 'reviews/map-location-catalog.json');
for (const correction of evidence.mapNameCorrections) {
  assert.deepEqual(correction.after, {...correction.before,name:'Abra Kebapra'}, 'map repair changes only name');
}
const abra = result.bundle.deals.find(row => row.id === 'meta-ig-18135640468834453');
let mapResult = await enrichMap({deals:[abra],map:{locations:[correctedMapRow.after]},catalog:{locations:[correctedCatalogRow.after]},
  maxRequests:0,lookup:async()=>{throw new Error('No external geocode request permitted');}});
assert.equal(mapResult.requests,0);
assert.equal(mapResult.map.locations.length,1);
assert.equal(mapResult.map.locations[0].name,'Abra Kebapra');
assert.equal(mapResult.map.locations[0].latitude,correctedMapRow.before.latitude);
assert.equal(mapResult.map.locations[0].longitude,correctedMapRow.before.longitude);
mapResult = await enrichMap({deals:[abra],map:mapResult.map,catalog:mapResult.catalog,maxRequests:0,
  lookup:async()=>{throw new Error('No external geocode request permitted');}});
assert.equal(mapResult.map.locations[0].name,'Abra Kebapra','repeated offline map projection retains repaired name');
console.log('Merchant labels: platform suffixes, known aliases, unknown-merchant hints, real corrections and strict original expiry proof PASS');
