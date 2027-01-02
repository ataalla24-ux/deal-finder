import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { buildAppFeed } from './build-app-feed.mjs';
import { projectEnrichmentDeal } from '../scraper/deal-enrichment-state.js';
import { offerStart, publicOfferEnd } from './public-offer-window.mjs';

const version = rows => 'ff1-' + createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 20);
const stamp = deals => ({ schemaVersion: 1, lastUpdated: '2026-12-27T23:00:00Z', deals, totalDeals: deals.length, feedVersion: version(deals) });
const deal = { id: 'power-729bbd101e30', url: 'https://www.mediamarkt.at/de/campaign/peaq',
  description: 'Details werden ergänzt. Details werden ergänzt.', validity: { status: 'ok' },
  approvalPublicationMode: 'two-stage-v1', enrichmentFields: ['description', 'map'], slackTs: 'internal',
  pipelineLifecycle: { stage: 'published', manualDecision: 'approved', publishedAt: '2026-12-27T16:00:00Z', history: ['internal'] },
  redemption: { method: 'coupon', publicCode: 'PUBLIC', evidence: 'internal' } };
for (const description of ['', 'Details werden ergänzt.', 'Details werden ergänzt. ', deal.description]) {
  const once = projectEnrichmentDeal({ ...deal, description });
  assert.equal(once.description, 'Details werden ergänzt.');
  assert.deepEqual(projectEnrichmentDeal(once), once);
}
const bundle = stamp([deal]), output = buildAppFeed(bundle);
assert.equal(output.deals[0].validUntil, '2026-12-31');
assert.match(output.deals[0].description, /PEAQ/);
assert.equal(output.deals[0].redemption.publicCode, 'PUBLIC');
assert.doesNotMatch(JSON.stringify(output), /internal/);
assert.equal(buildAppFeed(stamp([{ ...deal, slackTs: 'changed' }])).feedVersion, output.feedVersion);
assert.equal(buildAppFeed(stamp([{ ...deal, url: 'https://example.org' }])).deals[0].validUntil, undefined);
assert.equal(offerStart({ description: 'vom 31.02.2026 bis 05.03.2026', validUntil: '2026-03-05' }), undefined);
assert.throws(() => buildAppFeed(stamp([deal, deal])), /duplicate/);
assert.throws(() => buildAppFeed({ ...bundle, feedVersion: 'wrong' }), /Invalid/);
const bytes = readFileSync('docs/deals.json'), live = JSON.parse(bytes);
const app = buildAppFeed(live);
assert.equal(app.feedVersion, version(app.deals));
assert.deepEqual(app.deals.map(d => d.id), live.deals.map(d => d.id));
for (const [index, row] of app.deals.entries()) {
  for (const key of ['url', 'photoUrl', 'logoUrl', 'guideUrl', 'title', 'pinnedRank'])
    assert.equal(row[key], live.deals[index][key], key);
  const raw = live.deals[index], deadline = publicOfferEnd(raw);
  if (deadline?.overnight) {
    assert.equal(row.validFrom, raw.validOn);
    assert.equal(row.validUntil, deadline.until);
    assert.equal(row.validOn, undefined);
  } else assert.equal(row.validOn, raw.validOn);
  if (deadline) assert.equal(row.expires, deadline.expires);
}
const date = '2026-12-31';
const daytime = { id: 'billa-plus', expiresPrecision: 'day', expiryKind: 'range', validFrom: '2026-12-28',
  validUntil: date, expires: '2026-12-31T16:00:00.000Z', description: 'Am 31.12. bis 17 Uhr.' };
const evening = { id: 'overnight', validOn: date, validUntil: date, expires: date + 'T23:59:59.999Z',
  expiresPrecision: 'day', expiryKind: 'single',
  description: 'Das Programm beginnt am 31.12.2026 um 14 Uhr und endet am 1.1.2027 um 2 Uhr früh.' };
const [shop, event] = buildAppFeed(stamp([daytime, evening])).deals;
assert.equal(shop.expiresPrecision, 'minute');
assert.equal(shop.expires, daytime.expires);
assert.equal(event.expires, '2027-01-01T01:00:00.000Z');
assert.equal(event.expiresPrecision, 'minute');
assert.equal(event.validOn, undefined);
assert.equal(event.validFrom, date);
assert.equal(event.validUntil, '2027-01-01');
assert.match(event.expiryDisplayText, /1\. Jänner 2027.*02:00 Uhr/);
for (const description of ['Die Anmeldung endet am 1.1.2027 um 20 Uhr.', 'Bis 31.12.2026 um 17 Uhr geschlossen.',
  'Nicht gültig bis 31.12.2026 um 19 Uhr.', 'Am 31.12. bis 17 Uhr UTC.'])
  assert.equal(publicOfferEnd({ ...evening, description }), null);
assert.equal(publicOfferEnd({ ...daytime, expiryKind: 'recurring', expirySource: 'manual',
  expiresOriginal: 'Freitag und Samstag bis 17:00 Uhr, gültig bis 31.12.2026', description: '' }).expires, daytime.expires);
assert.equal(evening.validOn, date);
assert.equal(publicOfferEnd({ ...evening, description: 'Beginn am 31.12.2026 um 14 Uhr.' }), null);
assert.equal(publicOfferEnd({ ...evening, description: 'Endet am 2.1.2027 um 2 Uhr.' }), null);
assert.equal(publicOfferEnd({ ...evening, description: 'Endet am 1.1. um 2 Uhr.' }), null);
assert.equal(publicOfferEnd({ ...evening, description: 'Am 31.12. bis 17 Uhr. Am 31.12. bis 19 Uhr.' }), null);
assert.equal(publicOfferEnd({ ...evening, expiryEstimated: true }), null);
assert.equal(publicOfferEnd({ ...daytime, expires: date + 'T11:00:00Z' }), null);
for (const day of ['2027-03-28', '2027-10-31']) {
  const description = 'Endet am ' + day.split('-').reverse().join('.') + ' um 2:30 Uhr.';
  assert.equal(publicOfferEnd({ validOn: day, description }), null);
}
assert.equal(publicOfferEnd({ validOn: '2027-07-14', description: 'Am 14.7. bis 0:15 Uhr.' }).expires,
  '2027-07-13T22:15:00.000Z');
assert.doesNotMatch(JSON.stringify(app), /"(slackTs|slackThreadTs|liveEditedBy|evidence|caption|approvedExpiryEvidence|metaGraphCaption)":/);
console.log('Public v1 app feed passed. gzip bytes', gzipSync(bytes).length, '->', gzipSync(JSON.stringify(app) + '\n').length);
const examples = [
  ['tv', 'Soundbar gratis zum Aktions-TV', 'freebie'],
  ['conte', '2+1 Pizza bei Abholung', 'freebie'],
  ['abo', 'Mitgliedschaft, danach 12 € pro Monat', 'rabatt'],
  ['drink', 'Kaffee gratis, kein Mindestbestellwert', 'gratis'],
  ['pair', '1+1 Pizza bei Abholung', 'bogo'],
];
const sample = stamp(examples.map(([id,title]) => ({ id, title, type: 'gratis' })));
const before = JSON.stringify(sample);
assert.deepEqual(buildAppFeed(sample).deals.map(row => row.type),examples.map(row => row[2]));
assert.equal(JSON.stringify(sample),before);
const hints = buildAppFeed(stamp([
  {id:'club',type:'bogo',title:'1+1 Pizza',membershipRequired:'Drei Kund:innen'},
  {id:'bonus',type:'gratis',title:'Kaffee gratis mit der Bonusclub-App'},
  {id:'delivery',type:'rabatt',title:'Espresso für 2 €',description:'Ab einem Bestellwert von 20 € liefern wir.'},
  {id:'private',type:'info',membershipRequired:'internal',offerHints:{member:true,token:'internal'}},
  {id:'denied',type:'gratis',title:'Gratis ohne Mitgliedschaft',membershipRequired:true},
  {id:'set',type:'bogo',title:'2+1 Pizza am Wochenende'},
])).deals;
assert.deepEqual(hints.map(d=>d.offerHints),[
  {purchase:true,member:true,paidQuantity:1}, {app:true,member:true}, undefined, undefined, undefined,
  {purchase:true,paidQuantity:2},
]);
assert.doesNotMatch(JSON.stringify(hints),/internal|membershipRequired/);
