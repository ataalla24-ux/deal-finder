import test from 'node:test';
import assert from 'node:assert/strict';
import { HotDataLedger, sanitizeAnalyticsEvent } from '../src/index.js';

function event(platform, name, id, fields = {}) {
  const apple = platform === 'ios';
  return {
    name, eventId: 'paywall-test-' + id, anonymousId: 'fixture-install-' + platform,
    platform, plan: 'free', appVersion: apple ? '1.48' : '1.51', build: apple ? '106' : '87',
    properties: {
      surface: 'first_launch', variant: 'new_first_launch', method: 'yearly',
      productId: apple ? 'com.stefanataalla.freefinderwien.premium.yearly' : 'freefinder.pro.yearly',
      purchaseProvider: apple ? 'app_store' : 'google_play', trialEligibility: 'offered',
      trialDuration: 'P7D', ...fields,
    },
  };
}

for (const platform of ['ios', 'android']) {
  test(platform + ' permits new_first_launch only on the first screen with valid store terms', () => {
    const make = (name, fields) => sanitizeAnalyticsEvent(event(platform, name, 1, fields));
    const valid = event(platform, 'paywall_viewed', 1).properties;
    for (const name of ['paywall_viewed', 'plan_selected', 'checkout_started', 'checkout_cancelled',
      'checkout_failed', 'checkout_pending', 'client_purchase_completed']) {
      assert.deepEqual(make(name, { token: 'ignored', email: 'ignored' })?.properties, valid);
    }
    assert.equal(!!make('client_trial_started'), platform === 'ios');
    assert.ok(make('paywall_viewed', { trialEligibility: 'unknown', trialDuration: 'unknown' }));
    assert.ok(make('checkout_started', { trialEligibility: 'not_offered', trialDuration: 'none' }));
    const monthly = { method: 'monthly', productId: valid.productId.replace('.yearly', '.monthly') };
    assert.ok(make('plan_selected', monthly));
    for (const surface of ['qr_trial', 'map', 'premium_sheet', 'premium_activity', 'other']) {
      assert.equal(make('paywall_viewed', { surface }), null);
    }
    for (const fields of [{ variant: 'new_first_launch_extra' }, { variant: null }, { method: 'monthly' },
      { productId: 'invalid' }, { trialDuration: 'P3D' }, { trialEligibility: 'unknown' },
      { purchaseProvider: platform === 'ios' ? 'google_play' : 'app_store' }]) {
      assert.equal(make('checkout_started', fields), null);
    }
    assert.equal(make('first_payment'), null);
  });
}

function fixture() {
  const values = new Map();
  const env = {
    MERCHANT_API_SECRET: 'merchant-fixture', MERCHANT_PROMO_ADMIN_SECRET: 'admin-fixture',
    MERCHANT_CAMPAIGNS: {
      async get(k, type) { const data = values.get(k); return data && type === 'json' ? JSON.parse(data) : data ?? null; },
      async put(k, v) { values.set(k, v); },
      async list({ prefix }) { return { keys: [...values.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }; },
    },
  };
  const dispatch = (path, init) => HotDataLedger.prototype.handle(new Request('https://fixture.invalid/api/analytics/' + path, init), env);
  return { env, values, dispatch };
}

const admin = { authorization: 'Bearer admin-fixture' };
const merchant = { 'x-freefinder-merchant-secret': 'merchant-fixture' };

test('only the scoped, read-only paywall view accepts the existing owner credential', async () => {
  const { dispatch, env, values } = fixture();
  for (const path of ['summary', 'summary?days=1', 'summary?view=full', 'summary?view=paywall&view=full']) {
    assert.equal((await dispatch(path, { headers: admin })).status, 401);
  }
  for (const headers of [{}, { authorization: 'Bearer wrong' }, { 'x-freefinder-merchant-secret': 'admin-fixture' }]) {
    assert.equal((await dispatch('summary?view=paywall', { headers })).status, 401);
  }
  assert.equal((await dispatch('summary', { headers: merchant })).status, 200);
  delete env.MERCHANT_API_SECRET;
  assert.equal((await dispatch('summary?view=paywall', { headers: admin })).status, 200);
  assert.equal((await dispatch('summary', { headers: admin })).status, 401);
  delete env.MERCHANT_PROMO_ADMIN_SECRET;
  assert.equal((await dispatch('summary?view=paywall', { headers: admin })).status, 401);
  assert.equal(values.size, 0);
});

test('mixed batch, retry and summary keep iOS, Android, old and new paywalls separate', async () => {
  const { dispatch, values } = fixture();
  const events = [
    event('ios', 'paywall_viewed', 1), event('android', 'paywall_viewed', 2),
    event('ios', 'checkout_started', 3), event('ios', 'client_trial_started', 4),
    event('android', 'client_purchase_completed', 5), event('ios', 'paywall_viewed', 6, { variant: 'legacy_food' }),
    event('android', 'paywall_viewed', 7, { variant: 'standard', surface: 'premium_activity' }),
    event('ios', 'paywall_viewed', 8, { variant: 'bad' }), event('android', 'client_trial_started', 9),
    event('ios', 'app_open', 10), event('ios', 'paywall_viewed', 11, { email: 'ignored' }),
  ];
  const send = async () => {
    const res = await dispatch('events', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events }) });
    assert.equal(res.status, 202);
    const { accepted, duplicate, rejected } = await res.json();
    return { accepted, duplicate, rejected };
  };
  assert.deepEqual(await send(), { accepted: 9, duplicate: 0, rejected: 2 });
  assert.deepEqual(await send(), { accepted: 0, duplicate: 9, rejected: 2 });
  const before = [...values];
  const report = await (await dispatch('summary?days=2&view=paywall', { headers: admin })).json();
  assert.deepEqual([...values], before);
  assert.equal(report.periodDays, 2);
  assert.equal(report.truncated, false);
  assert.equal(report.clientSubscriptionFunnel.source, 'client_reported');
  const groups = report.clientSubscriptionFunnel.groups;
  assert.equal(groups.length, 4);
  const recent = groups.filter(g => g.variant === 'new_first_launch');
  assert.equal(recent.length, 2);
  assert.ok(recent.every(g => g.date === new Date().toISOString().slice(0, 10)));
  assert.deepEqual(recent.find(g => g.platform === 'ios').byEvent,
    { paywall_viewed: 2, checkout_started: 1, client_trial_started: 1 });
  assert.deepEqual(recent.find(g => g.platform === 'android').byEvent,
    { paywall_viewed: 1, client_purchase_completed: 1 });
  const counts = report.clientSubscriptionFunnel.installationsByStage;
  assert.deepEqual(counts.find(g => g.platform === 'ios' && g.variant === 'new_first_launch').byEvent,
    { paywall_viewed: 1, checkout_started: 1, client_trial_started: 1 });
  assert.doesNotMatch(JSON.stringify(report), /fixture-install|paywall-test|anonymousId|email|ignored|app_open|byPlan|build|verified|first_payment/);
  const full = await (await dispatch('summary?days=2', { headers: merchant })).json();
  assert.equal(full.totals.byEvent.app_open, 1);
  assert.equal(full.totals.byEvent.paywall_viewed, 5);
  assert.ok(full.clientSubscriptionFunnel.groups.every(g => !Object.hasOwn(g, 'date')));
});

test('a later plan change stays in its own UTC group without counting the installation twice', async () => {
  const { dispatch } = fixture();
  const yesterday = new Date(Date.now() - 86400000).toISOString();
  const events = [
    { ...event('android', 'paywall_viewed', 21), occurredAt: yesterday },
    event('android', 'paywall_viewed', 22, { productId: 'freefinder.pro.monthly', method: 'monthly' }),
    { ...event('android', 'paywall_viewed', 23), anonymousId: 'second-install' },
  ];
  assert.equal((await (await dispatch('events', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ events }) })).json()).accepted, 3);
  const response = await dispatch('summary?view=paywall&days=2', { headers: admin });
  assert.match(response.headers.get('cache-control'), /no-store/);
  const { groups, installationsByStage } = (await response.json()).clientSubscriptionFunnel;
  assert.equal(groups.length, 3);
  assert.equal(groups.filter(g => g.date === yesterday.slice(0, 10)).length, 1);
  assert.deepEqual(installationsByStage, [{
    platform: 'android', surface: 'first_launch', variant: 'new_first_launch', byEvent: { paywall_viewed: 2 },
  }]);
});
