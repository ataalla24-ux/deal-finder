import assert from 'node:assert/strict';
import test from 'node:test';
import { consecutiveOfferPeriod, parseConsecutiveOfferDays } from '../scraper/explicit-offer-period.js';

const pair = (text, referenceDate = '2026-12-08T13:33:05.000Z') => parseConsecutiveOfferDays(text, { referenceDate });
const days = { validFrom: '2026-12-12', validUntil: '2026-12-13' };

test('both Dahab captions name the same two days, keeping the exact evidence', () => {
  const first = 'Achtung❗️ 1+1 Aktion: Zu jedem Döner 1 Döner GRATIS🔥 📍Rußbergstraße 9, 1210 Wien ⏰ 12.12 und 13.12 #fy #viral #wien #angebot #döner';
  const second = '1 + 1 Döner GRATIS🔥 nicht verpassen: beim kauf von 1 Döner ist der 2. GRATIS✅ 📍Rußbergstraße 9, 1210 Wien ⏰ 12. & 13.12 #fy #viral #angebot #döner #wien';
  assert.deepEqual(pair(first), { ...days, quote: '12.12 und 13.12' });
  assert.deepEqual(pair(second, new Date('2026-12-11T16:03:02Z')), { ...days, quote: '12. & 13.12' });
  assert.equal(pair(second.replace('kauf von 1 Döner', 'kauf von 1 Pizza')), null);
});

test('German dates allow a shared month, explicit years and Austrian month names', () => {
  for (const quote of ['12.12 und 13.12', '12.12. und am 13.12.', '12. & 13.12.', '12. und 13. Dezember',
    '12.12.2026 & 13.12.2026', '12. Dezember und 13. Dezember 2026', '12. UND 13. Dez. 2026']) {
    assert.deepEqual(pair('Gratis Kaffee am ' + quote), { ...days, quote });
  }
  assert.deepEqual(pair('⏰ 12.12 und 13.12'), { ...days, quote: '12.12 und 13.12' });
  assert.deepEqual(pair('Gratis Kaffee!\n📅 12. & 13.12.'), { ...days, quote: '12. & 13.12.' });
  assert.deepEqual(pair('Der Deal gilt am 12. und 13. Dezember'), { ...days, quote: '12. und 13. Dezember' });
  assert.deepEqual(pair('Gültig am 12. und 13. Dezember'), { ...days, quote: '12. und 13. Dezember' });
  assert.equal(pair('1. & 2. Jänner', '2026-12-31').validUntil, '2027-01-02');
  assert.equal(pair('28.2 und 29.2', '2028-02-20').validUntil, '2028-02-29');
  assert.equal(pair('30.11 und 01.12', '2026-11-27').validUntil, '2026-12-01');
});

test('year inference is confined to the Vienna publication date through day +14', () => {
  const quote = '31.12. und 1.1.';
  const yearEnd = { validFrom: '2026-12-31', validUntil: '2027-01-01', quote };
  assert.deepEqual(pair(quote, '2026-12-17T23:00:00Z'), yearEnd);
  assert.equal(pair(quote, '2026-12-17T22:59:59Z'), null);
  assert.deepEqual(pair(quote, '2026-12-31T23:59:00+01:00'), yearEnd);
  assert.equal(pair(quote, '2026-12-31T23:00:00Z'), null);
  assert.equal(pair('12.12 und 13.12', '2025-12-08').validUntil, '2025-12-13');
  assert.equal(pair('12.12 und 13.12', '2026-01-08'), null);
  assert.equal(pair('12.12.2025 und 13.12.2025'), null);
  assert.equal(pair('31.12.2026 und 1.1.2026', '2026-12-30'), null);
});

test('missing or malformed source timestamps and partial or impossible dates fail closed', () => {
  assert.equal(parseConsecutiveOfferDays('12.12 und 13.12'), null);
  assert.equal(parseConsecutiveOfferDays('12.12 und 13.12', null), null);
  for (const reference of ['', 0, null, NaN, new Date(NaN), '2026-12', '2026-12-8', '2026-11-31',
    '2026-12-08T12:00', '2026-12-08T24:00:00Z', '2026-12-08T13:00:00+27:22']) {
    assert.equal(pair('12.12 und 13.12', reference), null, String(reference));
  }
  for (const value of [null, {}, 123, '', '12.12', '12. und 13.', '12.12 und 13.12.26', '12.12 mit 13.12',
    '12.12 oder 13.12', '12.12 bis 13.12', '12.12 und 14.12', '12.12 und 12.12', '13.12 und 12.12',
    '12.13 und 13.13', '0.12 und 1.12', '112.12 und 13.12', '12.12 und 13.123', '12.12 und 13.12.2025']) {
    assert.equal(pair(value), null, String(value));
  }
  assert.equal(pair('28.02. & 29.02.', '2026-02-27'), null);
  assert.equal(pair('31.04 und 01.05', '2026-04-29'), null);
});

test('calendar lists, multiple offers, competing times and unrelated activities remain unresolved', () => {
  for (const value of [
    'Gratis am 11., 12. und 13. Dezember', 'Gratis am 11. und 12. und 13. Dezember',
    'Gratis am 11.12, 12.12 und 13.12', 'Gratis am 12.12 und 13.12 sowie 14.',
    'Gratis am 12.12 und 13.12, am 14. auch', 'Gratis am 12.12 und 13.12 und 14. Dezember',
    'Gratis am 12.12 und 13.12. Auch am 14.', 'Gratis am 12.12 und 13.12. Nur am ersten Tag!',
    'Gratis am 12.12 und 13.12 oder 14.12 und 15.12', 'Gratis am 12.12 und 13.12. Zusatz am 14.12.',
    'Gratis am 12.12 und 13.12. Zusatz am 14.Dezember', 'Gratis am 12.12 und 13.12, sonst am 2026-12-15',
    'Aktion um 12.12 und 13.12 Uhr', 'Gratis ab 12.12 und 13.12', 'Gratis bis 12.12 und 13.12',
    'Gratis am 12.12 und 13.12 11–21', 'Gratis am 12.12 und 13.12 um 11:30', 'Preisaktion 12.12 und 13.12 €',
    'Gratis am 12.12 und 13.12. Jeden Samstag!', 'Gratis am 12.12 und 13.12. Danach geht es weiter.',
    'Gratis am 12.12 und 13.12 abends', 'Gratis am 12.12 und 13.12 nur für 12 Stunden',
    'Gratis am 12.12 und 13.12?', 'Gratis am 12.12 und 13.12. Letztes Jahr.',
    'Nicht gratis am 12.12 und 13.12', 'Gratis am 12.12 und 13.12 abgesagt', 'Gratis am 12.12 und 13.12 eventuell',
    'Gratis Kaffee. Öffnungszeiten: 12.12 und 13.12', 'Gratis Kaffee! Infos am 12.12 und 13.12',
    'Gratis Kaffee. Infos am 12.12 und 13.12 #angebot', 'Gratis Kaffee, Konzert am 12.12 und 13.12',
    'Gratis Kaffee. Verlosung am 12.12 und 13.12', 'Gratis Kaffee. Reservierung am 12.12 und 13.12',
    'Geschlossen am 12.12 und 13.12', 'Besprechung am 12.12 und 13.12', 'Throwback: Gratis am 12.12 und 13.12',
    'Gratis Kaffee und gratis Tee am 12.12 und 13.12', 'Gratis Kaffee und 30% auf Tee am 12.12 und 13.12',
    'Gratis Kaffee und 1+1 Tee am 12.12 und 13.12', '1+1 Kaffee und gratis Tee am 12.12 und 13.12',
    '20% auf Kaffee, 30% auf Tee am 12.12 und 13.12', '1+1 Kaffee und 1+1 Tee am 12.12 und 13.12',
  ]) assert.equal(pair(value), null, value);
});

test('inclusive end uses the actual Vienna offset in winter, summer and across DST', () => {
  assert.deepEqual(consecutiveOfferPeriod(pair('12.12 und 13.12')), {
    ...days, expiryKind: 'range', expiresOriginal: '12.12.2026 bis 13.12.2026',
    expiryDisplayText: '12.12.2026 bis 13.12.2026', expires: '2026-12-13T22:59:59.999Z',
    expiresPrecision: 'day', dateConfidence: 'high',
  });
  for (const [quote, reference, expires] of [
    ['12. & 13.7.', '2026-07-12', '2026-07-13T21:59:59.999Z'],
    ['28. und 29. März', '2026-03-26', '2026-03-29T21:59:59.999Z'],
    ['24. und 25. Oktober', '2026-10-24', '2026-10-25T22:59:59.999Z'],
  ]) assert.equal(consecutiveOfferPeriod(pair(quote, reference)).expires, expires);
  for (const invalid of [null, undefined, {}, { ...days, validFrom: '2026-12-11' }, { ...days, validUntil: '2026-12-11' },
    { ...days, validFrom: '2026-12-12T00:00:00Z' }, { validFrom: '2026-11-31', validUntil: '2026-12-02' }]) {
    assert.equal(consecutiveOfferPeriod(invalid), null);
  }
});
