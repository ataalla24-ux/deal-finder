import test from 'node:test';
import assert from 'node:assert/strict';
import { campaignMessage } from '../src/daily-push-policy.js';

const day = '2026-12-18';
const offer = { title: 'STEAK- ODER HÜHNERDÖNER + AYRAN für 4,90 €!', brand: 'Tadim Kebap',
  validUntil: '2026-12-20', dateConfidence: 'high' };
const tip = (deal, extra = {}, language = 'de') => campaignMessage({ day, type: 'daily_tip', kind: 'tip', deal, ...extra }, language);

test('complete choice and price in a compact headline, no invented address or deadline', () => {
  const deal = { ...offer, description: 'Private note, 48.222, 16.445', expires: '2026-12-18' };
  assert.deepEqual(tip(deal), {
    title: '🥙 Döner + Ayran um 4,90 €',
    body: 'Steak oder Huhn? Bei Tadim Kebap · Bis 20. Dezember',
  });
  assert.deepEqual(tip(deal, {}, 'en'), {
    title: '🥙 Kebab + ayran for €4.90',
    body: 'Steak or chicken? At Tadim Kebap · Until 20 December',
  });
  assert.equal(tip({ ...deal, title: offer.title.replace('4,90', '5,10') }).title, '🥙 Döner + Ayran um 5,10 €');
  for (const edit of [{ validUntil: '2026-02-31' }, { validUntil: null }, { dateConfidence: 'low' }]) {
    assert.doesNotMatch(tip({ ...deal, ...edit }).body, /Bis |letzter|2026/);
  }
});

test('qualifications never disappear and long offers are never split into unqualified promises', () => {
  for (const title of [offer.title + ' Nur mit Coupon', offer.title.replace('für', 'ab'), 'Gratis Pizza Margherita ab 20 € Bestellwert',
    'Kleiner Kaffee um 1 € bei Newsletter-Anmeldung', '10 € Rabatt ab 50 € Konsumation nur für Mitglieder',
    '2 Fischgerichte zum Abholen: Mehr als 22 % Rabatt mit App']) {
    for (const locale of ['de', 'en']) {
      const message = tip({ title, brand: 'Test' }, {}, locale);
      assert.ok(message.body.includes(title));
      assert.doesNotMatch(message.title, /€|gratis|\d+ %/i);
    }
  }
  assert.deepEqual(tip({ title: 'Garnelen-Box normal: Mehr als 19 % Rabatt', brand: 'NORDSEE' }),
    { title: '🍤 Mehr als 19 % Rabatt', body: 'Garnelen-Box normal · NORDSEE' });
  assert.deepEqual(tip({ title: 'Gratis Ube Coconut Latte mit jö', brand: 'OMV VIVA' }),
    { title: '☕ Gratis Ube Coconut Latte mit jö', body: 'Heute bei OMV VIVA' });
});

test('only the exact verified campaign day can use last-day wording', () => {
  const ending = { kind: 'ending' };
  assert.equal(tip({ ...offer, validUntil: day }, ending).title, '🥙 Heute letzter Tag');
  for (const edit of [{ validUntil: day, dateConfidence: 'low' }, { validUntil: '2026-12-19' }, { validUntil: undefined }]) {
    assert.doesNotMatch(tip({ ...offer, ...edit }, ending).title, /letzter Tag/i);
    assert.doesNotMatch(tip({ ...offer, ...edit }, ending, 'en').title, /ends today/i);
  }
});

test('personal copy is short, topical and only refers to proximity when verified', () => {
  const profile = { profileId: 'private-test', category: 'events', kind: 'personal', type: 'personal_tip' };
  for (const [title, icon] of [['1+1 Pizza', '🍕'], ['Konzert um 19 Uhr', '🎶'], ['Kino am Abend', '🎬'],
    ['Gratis Kaffee', '☕'], ['1+1 Burger', '🍔'], ['Sushi für 5 €', '🍣']]) {
    for (const language of ['de', 'en']) for (const nearby of [true, false]) {
      const message = tip({ title }, { ...profile, nearby }, language);
      assert.ok(message.title.startsWith(icon));
      assert.ok(message.title.length <= 22);
      assert.doesNotMatch(JSON.stringify(message), /private-test/);
      assert.equal(/nähe|nearby/i.test(message.title + message.body), nearby);
    }
  }
  assert.doesNotMatch(JSON.stringify(tip({ title: '1+1 Pizza' }, { nearby: true })), /nähe|nearby/i);
});

test('all push strings preserve full price terms, honor banner bounds and ignore private fields', () => {
  const title = '1+1 Pizza bei Abholung ab 25 € '.padEnd(108, 'x');
  const brand = 'Pizzeria '.padEnd(60, 'z');
  const deal = { title, brand, description: 'private', expiryDisplayText: '12:00' + ' '.repeat(500) + 'bis 21:00' };
  const tipVariants = [{ type: 'daily_deal' }, { kind: 'first_meal' }, { kind: 'highlight' },
    { type: 'personal_tip', profileId: 'private' }, { type: 'personal_alert', profileId: 'private', nearby: true },
    { kind: 'weekly', redeemDay: '2026-12-20' }, { type: 'weekly_digest', deals: [deal, deal] }];
  for (const extra of tipVariants) for (const language of ['de', 'en']) {
    const message = tip(deal, extra, language);
    assert.ok(message.title.length <= (extra.profileId ? 22 : 36));
    assert.ok(Array.from(message.body).length <= 220);
    assert.ok(message.body.includes(title) && message.body.includes(brand));
    assert.doesNotMatch(JSON.stringify(message), /private/);
  }
});
