import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { buildAppFeed } from './build-app-feed.mjs';
import { projectEnrichmentDeal } from '../scraper/deal-enrichment-state.js';
import { offerStart } from './public-offer-window.mjs';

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
  for (const key of ['url', 'photoUrl', 'logoUrl', 'guideUrl', 'title', 'pinnedRank', 'validOn'])
    assert.equal(row[key], live.deals[index][key], key);
}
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
