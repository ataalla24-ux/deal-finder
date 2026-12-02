import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inferPreferredBrand, normalizeDealRecord } from '../scraper/deal-normalization-utils.js';
import { inspectDealContentQuality } from '../scraper/deal-content-quality-utils.js';
import { applyReviewedContent } from './apply-reviewed-content.mjs';
import { readApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { enrichMap } from './deal-map-enrichment.mjs';
import { buildConfig, normalizeGraphMediaItem } from '../scraper/meta-instagram-deals.js';
import { basicCopyHold } from '../scraper/approval-two-stage.js';
import { dealImageSubjectHash } from '../scraper/deal-image-subject.js';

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

// Captured Graph original and pending photo receipt for the December Hitomi offer.
{
  const id = '18116992763200443', url = 'https://www.instagram.com/reel/Dgc9X7EIA5Q/';
  const caption = 'Am Naschmarkt gibt’s auch Schnäppchen Essen🙈 Das Hitomi Naschmarkt hat im Dezember diese Aktionen✨: 🍣 1+1 Lachsmaki (6 Stück oder 12 Stück) Chilli 🦆 Peking Ente Rolle -20% 🐟 Crispy Salmon Rolle -20% 🐔 Chili Chicken -20% 📍Rechte Wienzeile 1B, 1040 Wien #wien #österreich #asianfood #cheapeats #viennafood';
  const checkedAt = new Date('2026-12-02T18:41:09.053Z');
  const raw = { id, permalink: url, caption, timestamp: '2026-12-02T16:16:23.000Z' };
  const extracted = normalizeGraphMediaItem(raw, { sourceType: 'hashtag', sourceName: '#viennafood' }, buildConfig({}, checkedAt), checkedAt);
  assert.equal(extracted.deal?.brand, 'Hitomi Naschmarkt', 'Graph collection reads the named offer venue');
  assert.equal(extracted.deal.caption, caption);
  const queued = { ...extracted.deal, brand: 'Instagram', metaGraphVerified: true, metaGraphAccepted: true,
    metaGraphMediaId: id, metaGraphCaption: caption, slackTs: '1796240791.123759', category: 'essen',
    pendingDealImage: { key: 'salmon-maki', subjectHash: 'f61e063b64328d0d243308dbc0f22ec0c09864436008e675874e71da3ea66f21' } };
  assert.match(basicCopyHold(queued), /Anbieter ist noch nicht ausreichend belegt/);
  const corrected = normalizeDealRecord(queued);
  assert.equal(corrected.brand, 'Hitomi Naschmarkt');
  assert.equal(basicCopyHold(corrected), '', 'the merchant hold clears against the same original');
  for (const field of ['url', 'type', 'category', 'caption', 'metaGraphCaption', 'validFrom', 'validUntil', 'expires',
    'pipelineLifecycle', 'slackTs', 'pendingDealImage']) assert.deepEqual(corrected[field], queued[field], field);
  assert.equal(dealImageSubjectHash(queued, 'salmon-maki'), queued.pendingDealImage.subjectHash);
  assert.notEqual(dealImageSubjectHash(corrected, 'salmon-maki'), queued.pendingDealImage.subjectHash,
    'an existing card cannot approve the changed merchant');
  const noMerchant = { ...queued, title: '1+1 Lachsmaki', description: '1+1 Lachsmaki in Wien', location: 'Wien' };
  for (const changes of [
    { metaGraphVerified: false }, { metaGraphAccepted: false }, { metaGraphBlockingReason: 'blocked' },
    { metaGraphRejection: 'withdrawn' }, { metaGraphIsRepost: true }, { metaGraphMediaId: '12345' },
    { url: 'https://instagram.com.example.com/reel/Dgc9X7EIA5Q/' },
    { metaGraphCaption: '1+1 Lachsmaki am Naschmarkt. 📍Rechte Wienzeile 1B, 1040 Wien' },
    { metaGraphCaption: 'Foodblog Hitomi Naschmarkt empfiehlt 1+1 Lachsmaki im Dezember.' },
    { metaGraphCaption: 'Das Hitomi Naschmarkt hat im Dezember keine Aktionen. 1+1 Lachsmaki beim Nachbarn.' },
    { metaGraphCaption: '1+1 Lachsmaki in Wien. Danke an Hitomi Naschmarkt für das Foto.' },
    { metaGraphCaption: '', description: caption, metaGraphOcrText: caption },
    { slackEditedFields: ['brand'] }, { liveEditedFields: ['brand'] },
    { approvedDealImage: { status: 'locked' } }, { approvedExpiryEvidence: { version: 1 } },
    { evidence: { mediaId: '12345' } }, { ownerUsername: 'anderefiliale', sourceAccountType: 'merchant' },
  ]) assert.equal(inferPreferredBrand({ ...noMerchant, ...changes }), 'Instagram', JSON.stringify(changes));
  assert.equal(inferPreferredBrand({ ...noMerchant, brand: 'Anderes Restaurant' }), 'Anderes Restaurant');
  assert.equal(inferPreferredBrand({ ...noMerchant, merchantUsername: 'anderefiliale' }), 'Instagram');
  const later = { ...noMerchant, id: 'meta-ig-19000000000000001', metaGraphMediaId: '19000000000000001',
    evidence: { mediaId: '19000000000000001' }, url: 'https://www.instagram.com/p/NEWPOST/',
    metaGraphCaption: 'Das Hitomi Naschmarkt hat im Jänner folgende Angebote: 1+1 Lachsmaki.' };
  assert.equal(inferPreferredBrand(later), 'Hitomi Naschmarkt', 'another directly announced offer also resolves');
}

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
console.log('Merchant labels: platform suffixes, known aliases, verified Hitomi attribution, unknown-merchant hints, real corrections and strict original expiry proof PASS');
