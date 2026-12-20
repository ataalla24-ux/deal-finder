import test from 'node:test';
import assert from 'node:assert/strict';
import { alertChoices, chooseAlert } from '../src/alert-selection.js';
import { eligiblePushDeals } from '../src/daily-push-policy.js';

const day = '2026-12-16';
const now = Date.parse(day + 'T08:18:00Z'); // 09:18 Vienna
const at = (hours = 0) => new Date(now + hours * 3600000).toISOString();
const published = { manualDecision: 'approved', stage: 'published', publishedAt: at(-3) };
const pizza = { id: 'pizza', category: 'essen', title: '1+1 Pizza', type: 'bogo', brand: 'Pizzeria',
  pipelineLifecycle: published, expiryKind: 'end', validUntil: '2026-12-31', dateConfidence: 'high' };
const coffee = { ...pizza, id: 'coffee', category: 'kaffee', title: 'Gratis Espresso', type: 'gratis', brand: 'Café' };
const concert = { ...pizza, id: 'community:d6d8634c-0021-4e05-a0e9-f98e96e6b8af', title: 'Kostenloses Weihnachtskonzert',
  description: 'Gültigkeit: am 16.12 um 17:00', category: 'events', brand: 'Konzert', type: 'event',
  validOn: day, validUntil: '', expires: day, expiryKind: 'single' };
const shop = { ...pizza, id: 'shop', title: '10 % auf alle Schuhe', category: 'shopping', type: 'rabatt' };
const travel = { ...pizza, id: 'travel', title: '5 % Rabatt auf Zugtickets', category: 'reisen', type: 'rabatt' };
const place = { lat: 48.208, lon: 16.372 };
const pin = { latitude: 48.208, longitude: 16.372, source: 'live_feed_exact_address', confidence: 1,
  address: 'Stephansplatz 1, 1010 Wien', dealIds: [coffee.id] };
const free = { plan: 'free' };
const pro = { plan: 'pro', dailyEnabled: true };
const personal = (settings = {}) => ({ ...pro, personalAlerts: {
  categories: ['food', 'events', 'shopping', 'travel'], freeOnly: false, extra: false,
  places: [], radiusMeters: 500, consentAt: now - 86400000, ...settings,
} });
function source(deals, pins = []) {
  return { feed: { lastUpdated: at(), deals }, state: { ok: true, overrides: [] },
    featured: { date: day, dealId: null }, locations: { schemaVersion: 1, lastUpdated: at(), locations: pins } };
}
const pick = (raw, device = free, history = [], time = now, since = null) =>
  chooseAlert(alertChoices(raw, time), device, history, time, since);

test('one public highlight prefers a verified district, otherwise falls back citywide', () => {
  const fresh = { ...pizza, pipelineLifecycle: { ...published, publishedAt: at(-1) } };
  const raw = source([fresh, coffee], [pin]);
  assert.equal(pick(raw).deal.id, fresh.id);
  assert.equal(pick(raw, { ...free, highlightDistrict: 1 }).deal.id, coffee.id);
  assert.equal(pick(raw, { ...free, highlightDistrict: 22 }).deal.id, fresh.id);
  assert.equal(pick(raw, { ...free, highlightDistrict: 1 }, [coffee.id]).deal.id, fresh.id);
  assert.equal(pick(raw, free, [coffee.id, pizza.id]), null);
  const recent = { ...pizza, id: 'yesterday' };
  assert.equal(pick(source([fresh, recent, coffee]), free, [recent.id]).deal.id, coffee.id);
  assert.equal(pick(source([shop, travel])), null);
});

test('both current and cached locks stay private, including after a plan change', () => {
  const raw = source([pizza, coffee], [pin]);
  raw.featured.dealId = pizza.id;
  raw.state.dailyDeal = { date: day, dealId: coffee.id };
  assert.equal(pick(raw), null);
  assert.equal(pick(raw, pro).deal.id, pizza.id);
  assert.equal(pick(raw, { ...pro, dailyEnabled: false }), null);
  assert.equal(pick(raw, { ...personal(), plan: 'free' }), null);
  assert.equal(pick(raw, personal({ freeOnly: true })), null);
  raw.state.dailyDeal.date = '2026-12-15';
  assert.equal(pick(raw), null);
  for (const featured of [null, {}, { date: day }, { date: '2026-12-15', dealId: null }, { date: day, dealId: [] }, { date: day, dealId: '  ' }])
    assert.equal(pick({ ...raw, featured }, pro), null);
  assert.equal(pick(source([pizza, coffee]), { plan: 'unknown' }), null);
});

test('current high-confidence concert is eligible today before its start, legacy remains food-only', () => {
  const raw = source([concert]);
  assert.deepEqual(eligiblePushDeals(raw.feed, raw.state, now), []);
  assert.equal(pick(raw)?.deal.id, concert.id);
  const profile = personal({ categories: ['events'], freeOnly: true });
  assert.equal(pick(raw, profile).deal.title, concert.title);
  assert.equal(pick(raw, { ...profile, plan: 'plus' }).category, 'events');
  assert.equal(pick(raw, personal({ categories: ['food'] })), null);
  for (const description of ['Konzert ab 17:00 Uhr', 'Gültigkeit: am 16.12 um 17:00', 'Beginn 17 Uhr', '17.00 Uhr', '17:00–18:00 Uhr', '17–21 Uhr', 'von 17 bis 21 Uhr', '17.00–21.00 Uhr']) {
    const event = source([{ ...concert, description }]);
    assert.ok(pick(event, profile, [], Date.parse(day + 'T15:59:59Z')), description);
    assert.equal(pick(event, profile, [], Date.parse(day + 'T16:00:00Z')), null, description);
  }
  for (const description of ['Beginn 09:45 Uhr', 'Freitag 20 Uhr', 'Abgesagt', 'Schon ausverkauft', 'In Salzburg', '25:01 Uhr'])
    assert.equal(pick(source([{ ...concert, description }]), profile), null, description);
  assert.equal(pick(source([{ ...concert, validOn: '2026-12-17' }])), null);
  assert.equal(pick(source([{ ...concert, validOn: '', validUntil: '2026-12-18' }])), null);
});

test('strict category filtering without fallback outside the selected interests', () => {
  const raw = source([shop, travel, pizza, concert]);
  for (const [category, expected] of [['events', concert], ['travel', travel], ['food', pizza], ['shopping', shop]]) {
    const device = personal({ categories: [category] });
    assert.equal(pick(raw, device).deal.id, expected.id);
    assert.equal(pick(raw, device, [expected.id]), null);
  }
  assert.equal(pick(raw, personal({ categories: ['food', 'shopping'] }), [pizza.id]).deal.id, shop.id);
  assert.equal(pick(source([{ ...pizza, title: 'Rabatt auf Schuhe' }]), personal()), null);
  assert.equal(pick(source([{ ...coffee, category: 'other' }]), personal()), null);
  assert.equal(pick(source([{ ...shop, type: 'info' }]), personal()), null);
});

test('gratis requires an explicit no-purchase offer, not just a gratis badge', () => {
  const device = personal({ freeOnly: true });
  assert.equal(pick(source([coffee]), device).deal.id, coffee.id);
  assert.equal(pick(source([concert]), device).deal.id, concert.id);
  assert.ok(pick(source([{ ...concert, title: 'Winterkonzert', description: 'Eintritt frei. Beginn 18 Uhr' }]), device));
  assert.equal(pick(source([{ ...concert, description: 'Eintritt frei nur in Begleitung eines Vollzahlers' }]), device), null);
  for (const title of ['1+1 Kaffee gratis', '2 für 1 Kaffee gratis', 'Gratis Latte ab 15 €', 'Kaffee nicht gratis',
    'Gratis Getränk zum Hauptgericht', 'Gratis Espresso beim Kauf eines Menüs', 'Gratis Kaffee für 25 Punkte',
    'Gratis Kaffee zu jeder Pizza', 'Gratis Kaffee zum Menü', 'Gluten-free Pizza', 'Gratis Getränk zum Döner', 'Jeder zweite Kaffee gratis', 'Gratis Kaffee bei Mindestkonsumation', 'Kaffee zum halben Preis',
    'Kaffee bei einer Bestellung gratis', 'Free coffee with purchase', 'Free coffee with a subscription']) {
    assert.equal(pick(source([{ ...coffee, title }]), device), null, title);
  }
  assert.equal(pick(source([{ ...coffee, description: 'Zum Preis einer zweiten Speise.' }]), device), null);
  assert.equal(pick(source([{ ...coffee, type: 'bogo' }]), device), null);
  assert.equal(pick(source([{ ...coffee, description: 'Nur ab 10 Euro Einkauf.' }]), device), null);
  assert.equal(pick(source([shop, travel, pizza]), device), null);
});

test('radius is measured from any chosen place, never guessed from city or merchant names', () => {
  const profile = personal({ places: [{ lat: 48.226, lon: 16.508 }, place] });
  const raw = source([coffee], [{ ...pin, latitude: 48.21249 }]); // about 499 m north of Stephansplatz
  const match = pick(raw, profile);
  assert.deepEqual([match.deal.id, match.category, match.nearby], [coffee.id, 'food', true]);
  const farther = source([coffee], [{ ...pin, latitude: 48.21251 }]);
  assert.equal(pick(farther, profile), null);
  assert.ok(pick(farther, personal({ places: [place], radiusMeters: 2000 })));
  const noPin = source([{ ...coffee, address: pin.address, latitude: pin.latitude, longitude: pin.longitude }]);
  assert.equal(pick(noPin, profile), null);
  assert.equal(pick(noPin, personal()).nearby, false);
  assert.equal(pick({ ...raw, locations: null }, profile), null);
  const staleMap = { ...raw.locations, lastUpdated: at(-37) };
  assert.equal(pick({ ...raw, locations: staleMap }, profile), null);
  for (const edits of [{ latitude: '48.208' }, { longitude: NaN }, { source: '' }, { confidence: 0.88 }, { confidence: 1.1 },
    { address: 'Wien' }, { address: '8010 Graz' }, { dealIds: [] }, { dealIds: ['other-id'] },
    { validFrom: '2026-12-17' }, { validUntil: '2026-12-15' }, { validUntil: '2026-02-30' }]) {
    assert.equal(pick(source([coffee], [{ ...pin, ...edits }]), profile), null, JSON.stringify(edits));
  }
  raw.state.overrides.push({ dealId: coffee.id, distance: 'Neues Lokal 1220 Wien' });
  assert.equal(pick(raw, profile), null);
});

test('new-match alerts require a strictly newer publication, active opt-in and unused deal ID', () => {
  const profile = personal({ extra: true });
  const since = Date.parse(published.publishedAt);
  const raw = source([coffee]);
  assert.equal(pick(raw, profile, [], now, since - 1).deal.id, coffee.id);
  assert.equal(pick(raw, profile, [], now, since), null);
  assert.equal(pick(raw, profile, [coffee.id], now, since - 1), null);
  assert.equal(pick(raw, personal(), [], now, since - 1), null);
  assert.equal(pick(raw, free, [], now, since - 1), null);
  assert.equal(pick(raw, personal({ extra: true, consentAt: now - 1 }), [], now, since - 1), null);
  for (const publishedAt of [undefined, 'not a date', at(-1).slice(0, -1), at(1)]) {
    const change = source([{ ...coffee, approvedAt: at(-1), pipelineLifecycle: { ...published, publishedAt } }]);
    assert.equal(pick(change, profile, [], now, since - 1), null);
  }
});

test('moderation, dated eligibility, publication, stale source and duplicate records fail closed', () => {
  const raw = source([coffee]);
  for (const changes of [{ hidden: true }, { status: 'removed' }, { validity: { status: 'expired' } },
    { dateConfidence: 'medium' }, { validFrom: '2026-12-20' }, { validUntil: '2026-12-15' },
    { expiryKind: 'unknown' }, { description: 'Alkohol: 1+1 Bier' }, { title: 'Kaffee manuell prüfen' },
    { description: 'Mo–Fr 08:00 bis 09:45 Uhr' }, { isProOnly: true }, { campaignId: 'sponsored' },
    { pipelineLifecycle: { ...published, stage: 'review' } }, { pipelineLifecycle: { manualDecision: 'rejected' } }])
    assert.equal(pick(source([{ ...coffee, ...changes }]), personal()), null, JSON.stringify(changes));
  for (const state of [null, { ok: false, overrides: [] }, { ok: true }, { ok: true, overrides: [null] },
    { ok: true, overrides: [{ dealId: coffee.id, hidden: true }] },
    { ok: true, overrides: [{ dealId: coffee.id, validUntil: '2026-12-15' }] }]) assert.equal(pick({ ...raw, state }), null);
  const changed = { ok: true, overrides: [{ dealId: coffee.id, title: 'Gratis Latte' }] };
  assert.equal(pick({ ...raw, state: changed }).deal.title, 'Gratis Latte');
  assert.equal(pick(source([coffee, { ...coffee, hidden: true }])), null);
  for (const lastUpdated of [at(-37), at(1), 'invalid'])
    assert.equal(pick({ ...raw, feed: { ...raw.feed, lastUpdated } }), null);
  assert.equal(chooseAlert(alertChoices(raw, now), free, [], now + 3600000), null);
});

const meal = (raw, device = pro, recent = [], since = null) =>
  chooseAlert(alertChoices(raw, now), device, recent, now, since, { firstMeal: true });

test('first-day food ranks a concrete benefit ahead of recency, with district and profile filters first', () => {
  const low = { ...pizza, id: 'weak', title: '10 % Rabatt auf Pizza', pipelineLifecycle: { ...published, publishedAt: at(-1) } };
  const top = { ...pizza, id: 'top', title: 'Gratis Pizza', type: 'gratis', brand: 'Andere Pizzeria' };
  const raw = source([low, top, coffee, concert, travel, shop], [pin]);
  raw.featured.dealId = low.id;
  assert.equal(pick(raw, pro).deal.id, low.id, 'ordinary Pro daily is unchanged');
  assert.equal(meal(raw).deal.id, top.id);
  assert.equal(meal(raw, { ...pro, highlightDistrict: 1 }).deal.id, coffee.id);
  assert.equal(meal(raw, personal({ places: [place] })).deal.id, coffee.id);
  assert.equal(meal(raw, personal({ places: [place] })).nearby, true);
  assert.equal(meal(raw, personal({ places: [place] }), [coffee.id]), null);
  assert.equal(meal(raw, personal({ categories: ['events'] })), null);
  assert.equal(meal(raw, free), null);
  assert.equal(meal(raw, personal({ extra: true }), [], now - 86400000), null);
  assert.equal(meal(raw, pro, [top.id]).deal.id, coffee.id);
  assert.equal(meal(source([pizza]), personal({ freeOnly: true })), null);
  assert.equal(meal(source([shop, concert, travel])), null);
  assert.equal(meal({ ...raw, locations: null }, personal({ places: [place] })), null);
  for (const requirement of ['Mit jö', 'Für Clubmitglieder', 'Nur für Neukunden', 'Ab 30 € Konsumation']) {
    const limited = { ...top, description: requirement };
    assert.equal(meal(source([low, limited])).deal.id, low.id, requirement);
    assert.equal(meal(source([limited])).deal.id, limited.id);
  }
});

test('first-day food rejects unsupported offers, locked or hidden deals and closed or future windows', () => {
  for (const edit of [{ hidden: true }, { status: 'removed' }, { campaignId: 'promotion' },
    { dateConfidence: 'low' }, { pipelineLifecycle: { manualDecision: 'rejected' } },
    { validUntil: '2026-12-15' }, { validFrom: '2026-12-17' }, { title: 'Pizza zum Mittagessen' },
    { expiryDisplayText: '09:19–14:00' }, { description: '12:00–15:00' }, { description: '08:00–09:45' },
    { redemptionConditions: 'Ab 12 Uhr' }, { description: 'Ab 09:30' }, { redemptionConditions: '08:00–09:45' }]) {
    assert.equal(meal(source([{ ...pizza, ...edit }])), null, JSON.stringify(edit));
  }
  assert.equal(meal(source([{ ...pizza, description: '09:18–14:00' }])).deal.id, pizza.id);
  const raw = source([pizza]);
  raw.featured.dealId = pizza.id;
  assert.equal(meal(raw, { ...pro, dailyEnabled: false }), null);
  raw.state.overrides.push({ dealId: pizza.id, hidden: true });
  assert.equal(meal(raw), null);
});
