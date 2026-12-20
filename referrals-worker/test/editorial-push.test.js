import test from 'node:test';
import assert from 'node:assert/strict';
import { editorialAudience, editorialSource, selectEditorial, refreshEditorial } from '../src/editorial-push.js';
import { PUSH_APP_ID, campaignMessage, normalizePushRegistration, pushAudience } from '../src/daily-push-policy.js';

const now = Date.parse('2026-12-14T08:03:04.567Z');
const day = '2026-12-14';
const offer = { id: 'public', title: '1+1 Pizza gratis', brand: 'Pizzeria', category: 'essen',
  url: 'https://pizza.example/', validUntil: '2026-12-31', dateConfidence: 'high', expiryKind: 'end',
  pipelineLifecycle: { manualDecision: 'approved', publishedAt: '2026-12-13T10:00:00Z' } };
const pro = { ...offer, id: 'pro', title: '10 € Rabatt ab 50 € Konsumation', brand: 'Ganesha Restaurant',
  description: 'Die Bedingungen nennen das Restaurant, die Anleitung abweichend Lieferung: vor Bestellung im Lokal klären.',
  expiryDisplayText: 'Bis 31. Dezember 2026 Montag–Sonntag 12:00–22:00' };
const fixture = { feed: { lastUpdated: new Date(now).toISOString(), deals: [offer, pro] },
  state: { ok: true, overrides: [] }, featured: { date: day, dealId: pro.id } };
const pick = (raw, audience = 'daily_tip', prior = [], at = now) =>
  selectEditorial(editorialSource(raw, at), audience, prior, at);
const weekly = { ...offer, week: day, dealId: offer.id, eligibility: { eligible: true } };
const flags = { MARKETING_PUSH_ENABLED: '1', DAILY_PUSH_ENABLED: '1', DIGEST_PUSH_ENABLED: '1' };

test('only explicit daily opt-in on a capable client adds the new morning audience', () => {
  for (const plan of ['free', 'pro', 'plus']) {
    const body = { packageName: PUSH_APP_ID, token: 'test-token-'.repeat(4), appDeviceId: 'test-editorial-device',
      policyVersion: 4, pushEnvironment: 'production', revision: now, subscriptionPlan: plan, notificationsEnabled: true,
      marketingEnabled: true, marketingConsentVersion: 3, marketingConsentAt: now - 1 };
    const register = edits => normalizePushRegistration({ ...body, ...edits }, 'fcm', now);
    const device = register({});
    for (let offset = 0; offset < 7; offset++) {
      const morning = now + offset * 86400000;
      assert.equal(pushAudience(device, flags, morning), 'daily_tip');
      assert.equal(pushAudience(device, flags, morning + 9 * 3600000), null);
    }
    for (const edit of [{ marketingEnabled: false }, { policyVersion: 3 }, { marketingConsentVersion: 1 },
      { marketingConsentVersion: 2 }, { marketingConsentAt: 0 }, { marketingConsentAt: now + 310000 },
      { marketingConsentAt: '123' }, { marketingConsentAt: undefined }, { subscriptionPlan: 'unknown' }]) {
      assert.notEqual(pushAudience(register(edit), flags, now), 'daily_tip');
    }
    assert.equal(pushAudience(device, { ...flags, MARKETING_PUSH_ENABLED: '0' }, now), plan === 'free' ? null : 'daily_deal');
    assert.equal(editorialAudience('daily_tip', device, flags), plan === 'free' ? 'daily_tip' : 'daily_tip_pro');
    assert.equal(editorialAudience('daily_tip', device, { ...flags, DAILY_PUSH_ENABLED: '0' }), 'daily_tip');
    assert.equal(editorialAudience('daily_tip', register({ notificationsEnabled: false }), flags), 'daily_tip');
  }
});

test('verified hours allow an offer for later today and the actual closing time stops it', () => {
  const c = pick(fixture, 'daily_tip_pro');
  assert.equal(c.kind, 'daily');
  assert.equal(c.expires, Date.parse('2026-12-14T09:00:00Z'));
  assert.deepEqual(campaignMessage(c), { title: '🍽️ 10 € Rabatt ab 50 € Konsumation',
    body: 'Dein Deal des Tages · Ganesha Restaurant · 12:00–22:00' });
  const closed = Date.parse('2026-12-14T21:00:00Z');
  assert.equal(pick(fixture, 'daily_deal', [], closed), null);
  assert.equal(pick(fixture, 'daily_tip_pro', [], closed).kind, 'tip');
  const elapsed = { ...pro, expiryDisplayText: 'Montag–Freitag 06:00–09:00' };
  assert.equal(pick({ ...fixture, feed: { ...fixture.feed, deals: [elapsed] } }, 'daily_tip_pro'), null);
  for (const range of ['06:00–09:15', '22:00–11:00']) {
    const feed = { ...fixture.feed, deals: [{ ...pro, expiryDisplayText: 'Montag–Freitag ' + range }] };
    assert.equal(pick({ ...fixture, feed }, 'daily_tip_pro'), null);
  }
});

test('Free cannot receive either confirmed Pro ID, even in a recap or legacy promotion', () => {
  const locked = { ...fixture, weekly, state: { ...fixture.state, dailyDeal: { date: day, dealId: offer.id } } };
  for (const type of ['daily_tip', 'weekly_digest', 'marketing_deal', 'discovery_digest']) {
    assert.equal(pick(locked, type), null);
    assert.equal(pick({ ...fixture, featured: { date: day } }, type), null);
    for (const dealId of [null, '']) assert.ok(pick({ ...fixture, featured: { date: day, dealId } }, type));
  }
  assert.equal(refreshEditorial(pick(fixture), editorialSource(locked, now), now), null);
});

test('only the current exact visible publication can be called the weekly deal', () => {
  const selected = pick({ ...fixture, weekly });
  assert.equal(selected.kind, 'weekly');
  assert.match(campaignMessage(selected, 'en').title, /deal of the week/);
  for (const edit of [{ week: '2026-12-07' }, { eligibility: { eligible: false } }, { dealId: pro.id },
    { title: 'Gratis Pizza' }, { brand: 'Other' }, { url: 'https://unrelated.example/' }, { category: 'events' }]) {
    const changed = { ...fixture, weekly: { ...weekly, ...edit } };
    assert.notEqual(pick(changed)?.kind, 'weekly');
    assert.equal(refreshEditorial(selected, editorialSource(changed, now), now), null);
  }
  for (const edit of [{ hidden: true }, { status: 'removed' }, { campaignId: 'paid' }, { isProOnly: true },
    { validUntil: '2026-12-13' }, { dateConfidence: 'low' }, { title: 'Manuell prüfen' }]) {
    const raw = { ...fixture, weekly, state: { ok: true, overrides: [{ dealId: offer.id, ...edit }] } };
    assert.equal(pick(raw), null);
    assert.equal(refreshEditorial(selected, editorialSource(raw, now), now), null);
  }
});

test('a later weekday is named correctly instead of promising redemption today', () => {
  const pizza = { ...offer, title: '1+1 Pizza donnerstags', description: 'Donnerstags 11:00 bis 22:00 Uhr' };
  const raw = { ...fixture, feed: { ...fixture.feed, deals: [pizza] }, weekly: { ...weekly, title: pizza.title } };
  const c = pick(raw);
  assert.equal(c.redeemDay, '2026-12-17');
  assert.match(campaignMessage(c).body, /^Donnerstag · /);
  assert.match(campaignMessage(c, 'en').body, /^Thursday · /);
  assert.equal(pick({ ...raw, weekly: null }), null);
  assert.equal(pick({ ...raw, feed: { ...raw.feed, deals: [{ ...pizza, validUntil: '2026-12-16' }] } }), null);
});

test('recent deals, repeated restaurants and false last chances are avoided', () => {
  const tip = { ...offer, id: 'another-pizza', brand: 'Another', validUntil: day };
  const raw = { ...fixture, feed: { ...fixture.feed, deals: [tip, offer] } };
  const c = pick(raw);
  assert.equal(c.kind, 'ending');
  assert.match(campaignMessage(c).title, /letzter Tag/);
  const corrected = { ...raw, state: { ok: true, overrides: [{ dealId: tip.id, validUntil: '2026-12-18' }] } };
  assert.equal(refreshEditorial(c, editorialSource(corrected, now), now), null);
  const prior = [{ ...c, day: '2026-12-13', deal: { ...tip, id: 'yet-another' } }];
  assert.equal(pick(raw, 'daily_tip', prior).deal.id, offer.id);
  assert.equal(pick(raw, 'daily_tip', [{ ...c, deals: [offer, tip] }]), null);
});
