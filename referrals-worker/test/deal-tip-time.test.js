import test from 'node:test';
import assert from 'node:assert/strict';
import { earliestEventHour, timedWindow, timedChoices, personalChoices, suitableForRecap, tipDue } from '../src/deal-tip-time.js';
import { campaignMessage, normalizePushRegistration, PUSH_APP_ID } from '../src/daily-push-policy.js';

const day = '2026-12-18';
const at = hhmm => Date.parse(day + 'T' + hhmm + ':00+01:00');
const row = (title, category = 'food') => ({ deal: { id: title, title }, category });
const breakfast = row('Gratis Latte');
const lunch = row('1+1 Mittagsmenü');
const dinner = row('1+1 Dinner');
const plate = row('Sushi-Platte 1+1');
const event = row('Gratis Konzert 16:00–21:00', 'events');

test('strict Vienna cutoffs, including short 11:00 slot, Sunday, winter and DST switches', () => {
  for (const [date, offset, sunday] of [
    [day, '+01:00', false], ['2026-07-14', '+02:00', false],
    ['2026-03-29', '+02:00', true], ['2026-10-25', '+01:00', true],
  ]) {
    const time = t => Date.parse(date + 'T' + t + offset);
    for (const [hhmm, end] of [
      ['08:29:59',null], ['08:30:00','09:00'], ['08:59:59','09:00'], ['09:00:00','10:00'],
      ['10:00:00',null], ['10:29:59',null], ['10:30:00','11:00'], ['11:00:00','11:30'],
      ['11:29:59','11:30'], ['11:30:00',null], ['16:29:59', null], ['16:30:00','17:00'],
      ['17:59:59','18:00'], ['18:00:00',sunday ? '19:00' : null], ['19:00:00',null],
    ]) {
      const current = timedWindow(time(hhmm));
      assert.equal(current?.expires ?? null, end && time(end), date + ' ' + hhmm);
    }
  }
});

test('pagination advances each quarter hour without shortening offer validity', () => {
  const first = timedWindow(at('08:38'));
  const next = timedWindow(at('08:53'));
  assert.equal(first.bucket, timedWindow(at('08:44')).bucket);
  assert.equal(next.bucket, first.bucket + 1);
  assert.equal(first.expires, at('09:00'));
  assert.equal(next.expires, first.expires);
  assert.equal(timedWindow(at('11:23')).expires, at('11:30'));
});

test('daily timing requires an explicit compatible client and current daily consent', () => {
  const now = at('08:23');
  const raw = { bundleId: PUSH_APP_ID, appDeviceId: 'offline-1234567890', token: 'f'.repeat(64),
    revision: now, pushEnvironment: 'production', subscriptionPlan: 'free', policyVersion: 5,
    marketingEnabled: true, marketingConsentVersion: 3, marketingConsentAt: now, adaptiveTiming: true };
  const reg = edits => normalizePushRegistration({ ...raw, ...edits }, 'apns', now);
  assert.equal(reg({}).adaptiveTiming, true);
  for (const edits of [{policyVersion:4}, {marketingConsentVersion:2}, {marketingConsentAt:0}, {marketingEnabled:false},
    {adaptiveTiming:1}, {adaptiveTiming:undefined}, {adaptiveTiming:'true'}, {marketingConsentAt: now + 301000}]) {
    assert.equal(reg(edits).adaptiveTiming, undefined);
  }
});

test('breakfast, lunch, dinner, concerts and all-day food keep their actual meaning', () => {
  const due = (r, when) => tipDue(r, timedWindow(at(when)), false);
  assert.ok(due(breakfast, '08:38'));
  assert.ok(due(lunch, '10:38'));
  assert.ok(due(dinner, '17:08'));
  assert.ok(due(plate, '10:38'));
  assert.ok(!due(plate, '08:38'));
  assert.match(campaignMessage(plate).title, /^🍣 /);
  assert.ok(due(event, '10:38'));
  assert.ok(due(row('Konzert 16–21 Uhr', 'events'), '10:38'));
  assert.ok(due(row('Konzert von 16 bis 21 Uhr', 'events'), '10:38'));
  assert.ok(due(row('1+1 Pizza von 17 bis 21 Uhr'), '16:38'));
  assert.ok(due(row('1+1 Pizza 7.30–10.30 Uhr'), '08:38'));
  assert.ok(due(row('Konzert 10:00–13:00', 'events'), '08:38'));
  assert.ok(due(row('Konzert ab 19 Uhr', 'events'), '17:08'));
  assert.equal(suitableForRecap(breakfast, day), false);
  assert.equal(suitableForRecap(lunch, day), false);
  assert.equal(suitableForRecap(plate, day), true);
  assert.equal(suitableForRecap(event, day), false);
  const choices = { rows:[breakfast,lunch,dinner,plate,event], dailyId: 'other' };
  const pro = { plan:'pro', dailyEnabled:false };
  const early = timedChoices(choices, timedWindow(at('09:08')), pro, true);
  assert.deepEqual(early.rows, [breakfast,plate]);
  assert.deepEqual(personalChoices(choices, {endHour:18}, at('17:08')).rows, [dinner,plate,event]);
  assert.deepEqual(personalChoices(choices, {endHour:10}, at('09:08')).rows, [breakfast,plate,event]);
  assert.deepEqual(personalChoices(choices, {endHour:18}, at('09:08')).rows, [breakfast]);
  assert.ok(!personalChoices(choices, {endHour:18}, at('17:08'), true).rows.includes(breakfast));
});

test('single-day listing with a dated next-day end retains every possible same-day start', () => {
  const date = '2026-12-31';
  const event = { category: 'veranstaltung', validOn: date, validUntil: date, expiryKind: 'single',
    dateConfidence: 'high', expiryDisplayText: date + 'T00:00:00.000Z',
    description: 'Das Programm beginnt am 31.12.2026 um 14 Uhr und endet am 1.1.2027 um 2 Uhr früh.' };
  const hour = patch => earliestEventHour({ ...event, ...patch });
  assert.equal(hour({}), 14);
  assert.equal(hour({ title: 'Einlass um 10 Uhr' }), 10);
  assert.equal(hour({ redemptionConditions: 'Kassa schließt um 9 Uhr' }), 9);
  assert.equal(hour({ expiryDisplayText: 'Bis 8 Uhr' }), 8);
  assert.equal(hour({ description: event.description + ' Einlass ab 11 Uhr.' }), 11);
  for (const patch of [
    { dateConfidence: '' }, { validOn: '2026-12-30' }, { validUntil: '2027-01-01' },
    { expiryKind: 'range' }, { description: event.description.replace('1.1.2027', '2.1.2027') },
    { description: event.description.replace('1.1.2027', '31.12.2026') },
    { description: event.description.replace('am 1.1.2027 ', '') },
    { description: event.description.replace('14 Uhr', '24 Uhr') },
  ]) assert.ok(hour(patch) <= 2);
});
