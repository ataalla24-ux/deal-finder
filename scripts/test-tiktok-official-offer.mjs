import test from 'node:test';
import assert from 'node:assert/strict';
import { assessOriginalOffer, originalOfferPeriod } from '../scraper/tiktok-official-offer.js';

const url = 'https://www.tiktok.com/@democafe/video/7711000000000000001';
const now = new Date('2026-12-14T11:00:00Z');
const createTime = +now / 1000 - 7200;
const review = (caption, at = now, created = createTime) => assessOriginalOffer({ url, caption, createTime: created }, at);
const prefix = 'Kaffee gratis bei Cafe Milano in Wien. ';

test('only an explicit local offer receives all three independent confirmations', () => {
  assert.deepEqual(review('Zweiter Kaffee gratis bei Cafe Milano. Kaiserstraße 105, 1070 Wien. Gültig bis 30.12.2026.'),
    { status: 'eligible', location: 'address', offer: true, validity: 'current' });
  assert.equal(review('1+1 Bubble Tea bei Dim Sum Babe! Bis 18.12.2026 #Wien').location, 'city');
  assert.equal(review('1+1 Bubble Tea bei Dim Sum Babe! Bis 18.12.2026 #Wien').status, 'eligible');
  assert.equal(review('20 % Rabatt auf Bücher. Nur heute #Vienna').status, 'eligible');
  assert.equal(review('Gratis Eintritt in 1020 Wien am 14.12.2026').location, 'district');
  assert.equal(review('Gratis Kaffee in Meidling. Gültig bis 18. Dezember 2026').status, 'eligible');
});
test('a hashtag, location or promotion clue alone never proves an offer', () => {
  for (const text of ['Aktion! #gratis', 'Gratis Versand', 'Kaffee nicht gratis', 'Kein Rabatt, keine 1+1 Aktion',
    'Neueröffnung', 'Gratis Kaffee zu gewinnen!', 'Kaffee gratis Lieferung', 'Sugar-free coffee', 'Gluten-free Pizza', 'Gratis Kaffee? Nein', 'Gratis Kaffee gibt es nicht']) {
    assert.equal(review(text+' in Wien. Gültig bis 31.12.2026').status, 'no-offer', text);
  }
  assert.deepEqual(review('Gratis Kaffee. Nur heute!'), {status:'no-vienna',location:'none',offer:true,validity:'current'});
});
test('reject unrelated, conflicting and expressly excluded cities', () => {
  for (const location of ['in Graz #Wien','Nur in 3100 #Wien','in Wiener Neustadt #Vienna', 'nicht in Wien! #Wien', 'in Vienna, VA',
    'ausgenommen Wien', 'außer Wien', 'in Berlin #wien', 'https://example.org/#wien','@wien','#wienfood']) {
    assert.equal(review('Gratis Kaffee bei Cafe Milano ' + location + '. Gültig bis 30.12.2026.').location,'none',location);
  }
});
test('no inferred validity from post freshness, a review date or an ambiguous event', () => {
  for (const when of ['', 'Gepostet am 14.12.2026','Gültig bis 31.02.2027','Bis 15.12.', 'Ab 14.12.2026',
    'Täglich', 'Ab heute', 'Stand 14.12.2026', 'Heute geöffnet!', 'Am 15.12.2026 oder am 20.12.2026',
    'Gültig vom 16.12.2026 bis 14.12.2026', 'Heute 25:00 bis 26:00 Uhr', 'Heute um 15 Uhr']) {
    assert.equal(review(prefix+when).status, 'unconfirmed', when);
  }
});
test('explicit intervals, relative civil days and closing times use Vienna time', () => {
  for (const [when,expected] of [
    ['Gültig vom 14.12.2026 bis 15.12.2026', 'eligible'],['14.12.2026 – 31.12.2026','eligible'],
    ['Bis 13.12.2026','expired'], ['Gültig bis 14.12.2026, 12:00 Uhr','expired'],['Am 15.12.2026','future'],
    ['Am 14.12.2026 von 11:00 bis 13:00 Uhr','eligible'], ['Heute von 13:00 bis 14:00 Uhr','future'],
    ['Nur heute bis 12 Uhr','expired'],['Morgen von 9:00 bis 13:00 Uhr','future'],
    ['Heute und morgen','eligible'], ['Heute von 15 bis 18 Uhr','future'], ['Heute 14–16 Uhr','future'],
    ['Heute von 9 bis 13 Uhr','eligible'], ['Vom 18. bis 19.12.2026','future'], ['14.–16.12.2026','eligible'],
    ['18.12.–19.12.2026','future'], ['14.12.2026 – 16.12.2026','eligible']
  ]) assert.equal(review(prefix + when).status, expected, when);
  const old = Date.parse('2026-12-13T21:59:00Z') / 1000;
  const midnight = new Date('2026-12-13T23:01:00Z');
  assert.equal(review(prefix+'Nur heute',midnight,old).status,'expired');
  assert.equal(review(prefix+'Morgen',midnight,old).status,'eligible');
  assert.equal(review(prefix+'Nur heute',midnight,old+3660).status,'eligible');
  for(const date of ['2026-03-29','2026-10-25']) {
    const before = new Date(date+'T00:01:00Z');
    assert.equal(review(prefix+'Heute bis 02:30 Uhr',before,+before/1000).status,'unconfirmed');
  }
});
test('invalid inputs never disclose evidence or claim a verified action', () => {
  const post = { url, caption: prefix + 'Nur heute', createTime };
  for (const invalid of [null, {}, {...post,url:url+'?token=demo'}, {...post,caption:' '},
    {...post,createTime:+now/1000+1}, {...post,createTime:createTime*1000}, {...post,createTime:createTime-7*86400}]) {
    assert.deepEqual(assessOriginalOffer(invalid, now), {status:'invalid',location:'none',offer:false,validity:'unknown'});
  }
});

test('a foreign postal address overrides a city hashtag, even outside the known place list', () => {
  for (const where of ['Hauptstraße 105, 2500 Baden', 'Hauptstraße 105, 2500', 'Hauptgasse 10a, A-4600 Wels', 'Baden bei Wien']) {
    const verdict = review('Zweiter Kaffee gratis bei Cafe Milano. ' + where + ' #wien. Gültig bis 30.12.2026.');
    assert.equal(verdict.status, 'no-vienna', where);
    assert.equal(verdict.location, 'none', where);
  }
  assert.equal(review('Gratis Kaffee. Hauptstraße 105, 1050 Wien. Vom 14. bis 31. Dezember 2026.').location, 'address');
});

test('named month intervals preserve the start day and retrospective copy cannot re-open an offer', () => {
  const future = prefix + 'Vom 26. bis 31. Dezember 2026';
  assert.equal(review(future).status, 'future');
  assert.equal(originalOfferPeriod(future, createTime, now), null);
  for (const ending of ['Gestern gab es das, heute nur Bilder.', 'Heute nur Fotos.', 'Vom 26. November bis 31. Dezember 2026']) {
    assert.equal(review(prefix + ending).status, 'unconfirmed');
    assert.equal(originalOfferPeriod(prefix + ending, createTime, now), null);
  }
});

test('candidate periods contain only the dates and clocks proved by the accepted caption', () => {
  const period = phrase => originalOfferPeriod(prefix + phrase, createTime, now);
  assert.deepEqual(period('Gültig bis 31.12.2026.'), {validUntil:'2026-12-31'});
  assert.deepEqual(period('Nur heute.'), {validFrom:'2026-12-14',validUntil:'2026-12-14'});
  assert.deepEqual(period('Heute und morgen'), {validFrom:'2026-12-14',validUntil:'2026-12-15'});
  assert.deepEqual(period('Vom 13. bis 31. Dezember 2026'), {validFrom:'2026-12-13',validUntil:'2026-12-31'});
  assert.deepEqual(period('Am 14.12.2026 von 11:00 bis 13:15 Uhr'), {
    validFrom:'2026-12-14',validUntil:'2026-12-14',expires:'2026-12-14T12:15:00.000Z'
  });
  assert.deepEqual(period('Bis 14.12.2026, 16:00 Uhr'), {validUntil:'2026-12-14',expires:'2026-12-14T15:00:00.000Z'});
  const summer = new Date('2026-07-14T10:00:00Z');
  assert.deepEqual(originalOfferPeriod(prefix + 'Heute bis 16 Uhr', String(+summer / 1000), summer),
    {validFrom:'2026-07-14',validUntil:'2026-07-14',expires:'2026-07-14T14:00:00.000Z'});
  for (const phrase of ['Nur heute bis 12:00 Uhr', 'Bis 13.12.2026', 'Gültig bis 31.02.2027', 'Ab 13.12.2026', '', 'Morgen']) {
    assert.equal(period(phrase), null, phrase);
  }
  assert.equal(originalOfferPeriod(prefix + 'Nur heute', null, now), null);
});
