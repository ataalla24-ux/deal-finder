import test from 'node:test';
import assert from 'node:assert/strict';
import { matchingScheduledOffer, parseConsecutiveOfferDays, parseScheduledOfferDays,
  scheduledOfferPeriod } from '../scraper/explicit-offer-period.js';

const dates = 'Am 8. & 12. Dezember';
const hours = 'Bis Ende Dezember gibt’s jeden Sonntag von 12:00 bis 17:00 Uhr';
const event = 'Anzeige | Kostenloses Lebkuchen-Verzieren & LIVE-Eisschnitzen am Schönbrunner Weihnachtsmarkt in Wien! ❄️🍪 '
  + dates + ' bringt dreioesterreich extra Weihnachtszauber vor das Schloss Schönbrunn: LIVE-Eisschnitzen der Schneefamilie'
  + ' aus dem TV-Spot & kostenloses Lebkuchen-Schneemann-Verzieren für Groß und Klein, kostenlos zum Mitnehmen! 🎄✨';
const family = 'Sonntag ist Familientag! Und weil die Weihnachtszeit schon turbulent genug ist, übernehmen wir das Kochen. '
  + 'Ihr bringt den Hunger mit, wir kümmern uns um den Rest. Im Advent sind eure Kids bei uns Ehrengäste – und Ehrengäste essen gratis! '
  + hours + ' eine kostenlose Kinderspeise pro Kind bis 12 Jahre, wenn die Begleitpersonen ebenfalls Speisen bestellen. '
  + 'Also: Kochschürze aus, Winterjacke an und ab ins FREIHERZ! 📍 Freiherz | Campus der Uni Wien Hof 1, Alser Str. 4, 1090 Wien';
const parse = (text, referenceDate = '2026-12-03T16:17:47.000Z') => parseScheduledOfferDays(text, { referenceDate });

test('Schönbrunn has two named all-day occurrences and no intermediate valid days', () => {
  const parsed = parse(event, '2026-12-05T10:50:45.000Z');
  assert.deepEqual(parsed, { kind: 'separate', days: ['2026-12-08', '2026-12-12'], startTime: '', endTime: '',
    quote: dates, literal: 'Dienstag, 08.12.2026 und Samstag, 12.12.2026', expires: '2026-12-12T22:59:59.999Z' });
  assert.deepEqual(scheduledOfferPeriod(parsed), { expirySource: 'approved-original-schedule', expiresSource: 'text',
    expiryKind: 'date-list', dateConfidence: 'high', validUntil: '2026-12-12', expires: parsed.expires,
    expiresOriginal: parsed.literal, expiryDisplayText: parsed.literal, expiresPrecision: 'day' });
  assert.equal(parseConsecutiveOfferDays(event, { referenceDate: '2026-12-05' }), null);
});

test('Freiherz ends after the final Sunday service in Vienna, not on the last day of the month', () => {
  const parsed = parse(family);
  assert.deepEqual(parsed, { kind: 'weekly', days: ['2026-12-06', '2026-12-13', '2026-12-20', '2026-12-27'],
    startTime: '12:00', endTime: '17:00', quote: hours, literal: 'Sonntags von 12:00 bis 17:00 Uhr, 06.12.2026 bis 27.12.2026',
    expires: '2026-12-27T16:00:00.000Z' });
  assert.deepEqual(scheduledOfferPeriod(parsed), { expirySource: 'approved-original-schedule', expiresSource: 'text',
    expiryKind: 'recurring', dateConfidence: 'high', validFrom: '2026-12-06', validUntil: '2026-12-27',
    expires: parsed.expires, expiresOriginal: parsed.literal, expiryDisplayText: parsed.literal, expiresPrecision: 'minute' });
  assert.deepEqual(parse(hours, '2026-12-06T23:00:00Z').days, parsed.days.slice(1));
  assert.equal(parse(hours, '2026-12-27T16:01:00Z'), null);
  assert.equal(parse(hours, '2026-12-27T23:00:00Z'), null);
});

test('date variants, year changes, leap years and the Vienna publication horizon', () => {
  for (const quote of ['8. und 12. Dezember', '8.12. und am 12.12.', '08.12.2026 & 12.12.2026', '08. Dez. & 12. Dez. 2026']) {
    const text = 'Gratis Getränke am ' + quote;
    assert.deepEqual(parse(text).days, ['2026-12-08', '2026-12-12']);
  }
  const year = 'Am 29.12. und 2. Jänner 2027';
  assert.deepEqual(parse(year, '2026-12-18T23:00:00Z').days, ['2026-12-29', '2027-01-02']);
  assert.equal(parse(year, '2026-12-18T22:59:59Z'), null);
  assert.equal(parse(year, '2026-12-30'), null);
  assert.equal(parse('26. und 29. Februar', '2028-02-22').expires, '2028-02-29T22:59:59.999Z');
  assert.equal(parse('26. und 29. Februar', '2027-02-22'), null);
  assert.equal(parse('1. und 6. Juli', '2026-06-30').expires, '2026-07-06T21:59:59.999Z');
  assert.equal(parse('Am 12.12 und 13.12'), null);
  assert.equal(parseConsecutiveOfferDays('Am 12.12 und 13.12', { referenceDate: '2026-12-08' }).validUntil, '2026-12-13');
});

test('explicit month, weekday, year and clock control the weekly schedule, including DST ambiguity', () => {
  const quote = 'Jeden Mittwoch von 9 bis 13 Uhr bis Ende Juli 2026';
  const result = parse(quote, '2026-07-07');
  assert.deepEqual(result.days, ['2026-07-08', '2026-07-15', '2026-07-22', '2026-07-29']);
  assert.equal(result.startTime, '09:00');
  assert.equal(result.expires, '2026-07-29T11:00:00.000Z');
  assert.equal(parse(quote, '2025-07-07'), null);
  assert.equal(parse(quote, '2026-06-30'), null);
  assert.equal(parse('Bis Ende März jeden Sonntag von 02:30 bis 03:30 Uhr', '2026-03-01'), null);
  assert.equal(parse('Bis Ende Oktober jeden Sonntag von 01:30 bis 02:30 Uhr', '2026-10-01'), null);
  assert.deepEqual(parse('Bis Ende Jänner gibt es jeden Montag von 9 Uhr bis 11 Uhr', '2027-01-21').days, ['2027-01-25']);
});

test('invalid input, stray clocks, gaps with a third date, repetitions and other events cannot establish a period', () => {
  assert.equal(parseScheduledOfferDays(dates), null);
  for (const ref of [null, 0, '2026-12-01T10:00', '2026-12-01T24:00:00Z', '2026-11-31', new Date(NaN), '']) {
    assert.equal(parse(hours, ref), null);
    assert.equal(parse(dates, ref), null);
  }
  for (const value of [
    null, {}, 123, '8. & 12.', '12. & 8. Dezember', '8. & 8. Dezember', '8. & 12. Dezember 26',
    'Am 8. oder 12. Dezember', 'Am 8. bis 12. Dezember', 'Gratis am 8. & 12. Dezember sowie 13. Dezember',
    'Gratis am 6., 8. & 12. Dezember', 'Gratis am 08.12. und 12.12.2025', 'Gratis am 8. & 12. Dezember täglich',
    'Gratis am 8. & 12. Dezember. Nur am 8. Dezember!', 'Gratis am 8. & 12. Dezember 18–21 Uhr',
    'Gutschein im Wert von 8.12 und 12.12 €', 'Öffnungszeiten am 8. & 12. Dezember. Gratis Kaffee',
    'Gratis Kaffee. Infos am 8. & 12. Dezember', 'Gratis am 8. & 12. Dezember #gewinnspiel',
    'Gratis Kaffee. Am 8. & 12. Dezember ist der Saal reserviert.', 'Gratis Kaffee am 8. & 12. Dezember um elf',
    'Gratis am 8. & 12. Dezember. Der Termin wurde verlegt.', '20% auf Tee und gratis Kaffee am 8. & 12. Dezember',
    '1+1 Kaffee und gratis Kuchen am 8. & 12. Dezember',
    hours + ' ein Gratis-Eis, auch im Jänner!', hours + ' kostenlose Desserts für alle. Die Aktion läuft weiter!',
    'Gratis bis Ende Dezember jeden Sonntag', 'Jeden Sonntag von 12:00 bis 17:00 Uhr',
    hours + ' gratis, ausgenommen an Feiertagen.', hours + ' gratis und jeden Mittwoch auch.',
    hours + ' gratis, ab 17.12. verlängert', hours + ' gratis. ' + dates + ' Gratis-Kaffee.',
    'Keine Aktion! ' + hours + ' Gratis Kaffee.', 'Verlosung: ' + hours + ' gratis.',
    'Gratis am 8. & 12. Dezember, abgesagt', 'Unterricht am 8. & 12. Dezember #gratis',
    ...['24:00', '13:61', '11:00', '12:00', '5:00'].map(clock => hours.replace('17:00', clock)),
  ]) assert.equal(parse(value), null, String(value));
});

test('only an exact projection of an original schedule can be used by consumers', () => {
  for (const text of [event, family]) {
    const schedule = parse(text), projection = scheduledOfferPeriod(schedule);
    const deal = { metaGraphCaption: text, sourcePublishedAt: '2026-12-03T16:17:47.000Z', ...projection };
    assert.deepEqual(matchingScheduledOffer(deal), schedule);
    for (const patch of [{ validOn: schedule.days[0] }, { validFrom: '2026-12-02' }, { validUntil: '2026-12-31' },
      { expires: '2026-12-31T23:59:59.999Z' }, { expirySource: 'manual' }, { expiryKind: 'end' }, { expiresOriginal: 'morgen' },
      { expiryDisplayText: 'Unklar' }, { sourcePublishedAt: '2026-12-14' }, { metaGraphCaption: '' }, { expiresPrecision: '' }])
      assert.equal(matchingScheduledOffer({ ...deal, ...patch }), null);
    for (const patch of [{ days: [] }, { days: schedule.days.slice(1) }, { endTime: '17:01' }, { expires: '' }, { literal: 'anderer Tag' }])
      assert.equal(scheduledOfferPeriod({ ...schedule, ...patch }), null);
  }
  assert.equal(scheduledOfferPeriod(null), null);
  assert.equal(matchingScheduledOffer(null), null);
});
