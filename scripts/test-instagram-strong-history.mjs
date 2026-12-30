// node scripts/test-instagram-strong-history.mjs [local-snapshot-directory]
// With no archive only the checked-out docs are used. The dated historical
// cases are replay scenarios, not measurements of actual paid requests.
import {strict as assert} from 'node:assert';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {historicalOffers, scoreHistory} from './instagram-strong-history.mjs';
import {strongOfferGate} from '../scraper/instagram-strong-offer.js';

globalThis.fetch = () => { throw Error('Offline comparison only'); };

function syntheticControls() {
  const now = new Date('2026-12-30T12:00:00Z');
  const positive = [
    'Nur heute in Wien: 1+1 Pizza zum Opening!',
    'Wien, Neueröffnung! Heute gratis Döner.',
    'Nur heute in Wien: 30 % Rabatt auf Kaffee.',
    'Heute in Wien: Pizza um 7 € statt 10 €.',
  ];
  const negative = [
    'Heute in Wien: 29 % Rabatt auf Kaffee.',
    'Heute in Wien: Pizza um 8 € statt 10 €.',
    'Heute in Wien: Pizza um 10 € statt 7 €.',
    'Heute in Wien: Neueröffnung unseres Lokals.',
    'Heute in Graz: Gratis Döner.',
    'Heute in Wien: Gratis Lieferung bei jeder Pizza.',
    'Gestern gab es in Wien gratis Pizza.',
    'Morgen in Wien: 1+1 Pizza.',
    'Gewinnspiel in Wien. Heute gratis Pizza gewinnen!',
  ];
  const review = caption => strongOfferGate({item:{caption,timestamp:'2026-12-30T07:00:00Z'}},
    {}, {now,config:{maxOrganicAgeWithExpiryDays:7}}).route === 'review';
  return {strong:positive.length, strongReviewed:positive.filter(review).length,
    other:negative.length, otherReviewed:negative.filter(review).length};
}

const docs = fileURLToPath(new URL('../docs/', import.meta.url));
const snapshots = process.argv[2] ? resolve(process.argv[2]) : undefined;
const cases = historicalOffers(docs, snapshots);
const historical = scoreHistory(cases);
const synthetic = syntheticControls();
console.log(JSON.stringify({withArchives:!!snapshots, historical, synthetic}, null, 2));
assert.equal(synthetic.strongReviewed, synthetic.strong);
assert.equal(synthetic.otherReviewed, 0);
assert.equal(historical.all.total, historical.all.review+historical.all.defer+historical.all.reject);
assert.equal(new Set(cases.map(row => row.entry.item.permalink)).size, cases.length);
assert.ok(cases.every(row => +row.now >= Date.parse(row.entry.item.timestamp)));
if (snapshots) {
  assert.equal(historical.all.review, historical.all.total, 'Confirmed historical offer missed');
  assert.ok(cases.length > 0, 'No approved offers could be joined to original captions');
  assert.ok(historical.opening.total > 0, 'No confirmed opening promotion in supplied snapshots');
}
