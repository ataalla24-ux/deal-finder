import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions, Log, LogLevel } from 'miniflare';

const now = Date.parse('2026-10-08T07:05:00Z');
const deal = { id: 'verified-pizza', title: '1+1 Pizza gratis', brand: 'Testrestaurant', category: 'essen',
  dateConfidence: 'high', expiryKind: 'range', validFrom: '2026-10-08', validUntil: '2026-10-31',
  pipelineLifecycle: { manualDecision: 'approved' } };
const source = { feed: { lastUpdated: new Date(now).toISOString(), deals: [deal] }, state: { ok: true, overrides: [] },
  featured: { date: '2026-10-08', dealId: deal.id } };
const device = n => ({ provider: 'apns', body: { bundleId: 'com.stefanataalla.freefinderwien',
  token: n.toString(16).padStart(64, '0'), appDeviceId: `runtime-device-${String(n).padStart(10, '0')}`,
  subscriptionPlan: 'pro', policyVersion: 1, notificationsEnabled: true, pushEnvironment: 'production', revision: now } });

async function runtime(t, flags = { DAILY_PUSH_ENABLED: '1', MARKETING_PUSH_ENABLED: '1' }) {
  const modules = [{ type: 'ESModule', path: 'test-entry.js', contents: `
    import { DailyPushService } from './referrals-worker/src/daily-push.js';
    import router from './referrals-worker/src/index.js';
    export class TestDailyPush extends DailyPushService {
      constructor(ctx, env) {
        super(ctx, env);
        if (env.TEST_CLOCK === '1') {
          // Use the fixture clock for alarms too. Keep real SQLite transactions
          // but never let Miniflare interpret fixture dates as wall-clock time.
          this.ctx = { storage: {
            sql: ctx.storage.sql, transactionSync: fn => ctx.storage.transactionSync(fn),
            setAlarm: async at => { this.scheduledAt = at; },
          } };
        }
      }
      async alarm() {} // Batches are explicitly driven by tests, never by wall-clock alarms.
      now() { return this.fixture?.now || ${now}; }
      ready() { return this.fixture?.transportReady !== false; }
      async loadSource() { if (this.fixture?.sourceFails) throw Error('test failure'); return this.fixture.source; }
      async send(device, campaign) {
        this.sql.exec('CREATE TABLE IF NOT EXISTS sent (id TEXT, day TEXT)');
        this.sql.exec('INSERT INTO sent VALUES (?, ?)', device.installation, campaign.day);
        this.sql.exec('CREATE TABLE IF NOT EXISTS sent_campaigns (installation TEXT, record TEXT)');
        this.sql.exec('INSERT INTO sent_campaigns VALUES (?, ?)', device.installation, JSON.stringify(campaign));
        await new Promise(r => setTimeout(r, 10));
        if (this.fixture?.unknown) throw Error('simulated lost response');
        return this.fixture?.result || {ok: true, status: 200};
      }
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === '/fixture') { this.fixture = await request.json(); return Response.json({ok:true}); }
        if (path === '/scheduledAt') return Response.json(this.scheduledAt ?? null);
        if (path === '/fireAlarm') {
          if (!this.scheduledAt || this.scheduledAt > this.now()) throw Error('No alarm due');
          this.scheduledAt = null;
          await super.alarm();
          return Response.json({ok:true});
        }
        if (path === '/batch') { await this.deliverBatch(); return Response.json({ok:true}); }
        if (path === '/sent') return Response.json(this.rows('SELECT * FROM sent'));
        if (path === '/sentCampaigns') return Response.json(this.rows('SELECT * FROM sent_campaigns').map(x => JSON.parse(x.record)));
        if (path === '/campaignLog') return Response.json(this.rows('SELECT * FROM sent_campaigns ORDER BY rowid')
          .map(({ installation, record }) => ({ installation, ...JSON.parse(record) })));
        if (path === '/priorMarketing') {
          const { installation, day } = await request.json();
          const [{ id }] = this.rows("SELECT id FROM devices WHERE json_extract(record, '$.installation') = ?", installation);
          this.sql.exec("INSERT INTO deliveries VALUES (?, ?, 'accepted', 200)", day, id);
          return Response.json({ok:true});
        }
        if (path === '/resetMemory') { this.fixture = undefined; return Response.json({ok:true}); }
        if (path === '/legacyHistory') {
          // Simulate receipts from before the offer-name lookup existed.
          this.sql.exec('DELETE FROM alert_offers');
          return Response.json({ok:true});
        }
        return super.fetch(request);
      }
    }
    export default { fetch(request, env) {
      if (new URL(request.url).pathname.startsWith('/api/')) {
        return router.fetch(request, { ...env, DAILY_DEAL_PUSH: {
          idFromName: () => env.PUSH.idFromName('test'), get: id => env.PUSH.get(id),
        } });
      }
      return env.PUSH.get(env.PUSH.idFromName('test')).fetch(request);
    } };
  ` }];
  for (const path of ['referrals-worker/src/index.js', 'referrals-worker/src/referral-claims.js', 'referrals-worker/src/public-deal-state-cache.js',
    'referrals-worker/src/deal-removal-recovery.js',
    'referrals-worker/src/scheduled-source-recovery.js',
    'referrals-worker/src/pending-deal-editor.js', 'referrals-worker/src/community-review-state.js',
    'referrals-worker/src/community-offer-identity.js',
    'referrals-worker/src/silvester-2026.js', 'referrals-worker/src/deal-push-copy.js', 'referrals-worker/src/deal-tip-time.js',
    'referrals-worker/src/daily-push.js', 'referrals-worker/src/daily-push-policy.js', 'referrals-worker/src/fcm-push.js',
    'referrals-worker/src/editorial-push.js', 'referrals-worker/src/alert-selection.js', 'referrals-worker/src/alert-preferences.js',
    'scraper/deal-discovery-policy.js', 'scraper/deal-factual-guards.js', 'scraper/social-food-signals.js', 'scraper/category-utils.js',
    'scraper/instagram-food-price-offers.js', 'scraper/instagram-ai-validity-utils.js',
    'scraper/promotion-quality-utils.js', 'scraper/native-weekly-utils.js', 'scraper/manual-weekly-event.js',
    'scraper/explicit-offer-period.js', 'scraper/daily-featured-policy.js', 'scraper/offer-title-utils.js',
    'scraper/featured-selection-history.js', 'scraper/featured-rotation-policy.js']) {
    modules.push({ type: 'ESModule', path, contents: await readFile(new URL(`../../${path}`, import.meta.url), 'utf8') });
  }
  const mf = new Miniflare(convertV4MiniflareOptions({ compatibilityDate: '2026-03-09', modules, cf: false,
    kvNamespaces: { REFERRAL_KV: 'local-referral-test' },
    durableObjects: { PUSH: { className: 'TestDailyPush', useSQLite: true } }, bindings: flags, log: new Log(LogLevel.NONE) }));
  t.after(() => mf.dispose());
  const call = async (path, body, expectedStatus = 200) => {
    const response = await mf.dispatchFetch(`https://test${path}`, body ? { method: 'POST', body: JSON.stringify(body) } : {});
    assert.equal(response.status, expectedStatus, await response.clone().text());
    return response.json();
  };
  await call('/fixture', { now, source });
  return call;
}

test('public v3 registrations reach durable storage; Pro daily delivery survives disabled digests', async t => {
  const call = await runtime(t, { DAILY_PUSH_ENABLED: '1', MARKETING_PUSH_ENABLED: '1', DIGEST_PUSH_ENABLED: '0' });
  for (const [n, provider, subscriptionPlan] of [[1, 'apns', 'free'], [2, 'apns', 'pro'], [3, 'fcm', 'free'], [4, 'fcm', 'pro']]) {
    const body = { ...device(n).body, packageName: 'com.stefanataalla.freefinderwien',
      ...(provider === 'fcm' ? { token: `fcm-runtime-token-${n}-`.repeat(3) } : {}),
      policyVersion: 3, subscriptionPlan, marketingEnabled: true, marketingConsentVersion: 2, marketingConsentAt: now - 1000 };
    assert.equal((await call(`/api/push/${provider}/register`, body)).registered, true);
  }
  const status = await call('/status');
  assert.equal(status.digestEnabled, false);
  assert.deepEqual(status.devices.map(row => [row.provider, row.enabled, row.count]), [['apns', 1, 2], ['fcm', 1, 2]]);
  await call('/batch');
  assert.deepEqual((await call('/sent')).map(row => row.id).sort(), [device(2).body.appDeviceId, device(4).body.appDeviceId]);
});

test('atomic daily claims survive concurrent batches and repeated invocations', async t => {
  const call = await runtime(t);
  await call('/register', device(1));
  await Promise.all([call('/batch'), call('/batch'), call('/batch')]);
  assert.equal((await call('/sent')).length, 1);
  await call('/resetMemory');
  await call('/fixture', { now, source });
  await call('/batch');
  assert.equal((await call('/sent')).length, 1, 'persistent claim, not in-memory dedupe');
});

test('audience diagnostics expose only fixed enums and aggregate counts, never arbitrary registration values', async t => {
  const call = await runtime(t);
  await call('/register', { ...device(1), body: { ...device(1).body,
    subscriptionPlan: 'private-value@example.test', pushEnvironment: 'private-environment', policyVersion: 0 } });
  const status = await call('/status');
  assert.deepEqual(status.audiences, [{ provider: 'apns', enabled: 0, plan: 'unknown', environment: 'unknown', policyVersion: 0, count: 1 }]);
  assert.ok(!JSON.stringify(status).includes('private-value'));
  assert.ok(!JSON.stringify(status).includes(device(1).body.token));
});
test('token rotation, out-of-order requests and opt-out do not re-enable delivery', async t => {
  const call = await runtime(t);
  await call('/register', device(1));
  await call('/unregister', { ...device(1), body: { ...device(1).body, revision: now + 1 } });
  await call('/register', device(1), 409);
  await call('/batch');
  assert.equal((await call('/status')).devices[0].enabled, 0);
  const rotated = { ...device(1), body: { ...device(1).body, token: device(2).body.token, revision: now + 2 } };
  await call('/register', rotated);
  await call('/batch');
  await call('/register', { ...rotated, body: { ...rotated.body, token: device(3).body.token, revision: now + 3 } });
  await call('/batch');
  assert.equal((await call('/sent')).length, 1);
});
test('pagination delivers all recipients once, and excludes Free, opt-out and sandbox', async t => {
  const call = await runtime(t);
  for (let n = 1; n <= 25; n++) await call('/register', device(n));
  for (const [n, change] of [[26, { subscriptionPlan: 'free' }], [27, { notificationsEnabled: false }], [28, { pushEnvironment: 'sandbox' }]]) {
    await call('/register', { ...device(n), body: { ...device(n).body, ...change } });
  }
  await call('/batch'); await call('/batch'); await call('/batch');
  assert.equal((await call('/sent')).length, 25);
});

test('Android development installations are never included in the production daily batch', async t => {
  const call = await runtime(t);
  for (const [n, pushEnvironment] of [[1, 'development'], [2, 'production'], [3, undefined]]) {
    await call('/register', { provider: 'fcm', body: { ...device(n).body,
      packageName: 'com.stefanataalla.freefinderwien', token: `fcm-runtime-token-${n}-`.repeat(3), pushEnvironment } });
  }
  await call('/batch');
  assert.deepEqual(await call('/sent'), [{ id: device(2).body.appDeviceId, day: '2026-10-08' }]);
});
test('ambiguous provider outcome is not retried; rejected invalid tokens are disabled', async t => {
  const call = await runtime(t);
  await call('/register', device(1));
  await call('/fixture', { now, source, unknown: true });
  await call('/batch'); await call('/batch');
  assert.equal((await call('/sent')).length, 1);
  assert.equal((await call('/status')).deliveries[0].state, 'unknown');
  await call('/register', device(2));
  await call('/fixture', { now, source, result: { ok: false, status: 410 } });
  await call('/batch');
  assert.ok((await call('/status')).devices.some(x => x.enabled === 0));
});
test('fresh moderation removal stops an already selected campaign and preview sends nothing', async t => {
  const call = await runtime(t);
  await call('/register', device(1)); await call('/batch');
  await call('/register', device(2));
  const hidden = { ...source, state: { ok: true, overrides: [{ dealId: deal.id, hidden: true }] } };
  await call('/fixture', { now, source: hidden });
  await call('/batch');
  assert.equal((await call('/sent')).length, 1);
  assert.equal((await call('/preview')).sends, 0);
  assert.equal((await call('/sent')).length, 1);
});
test('same deal is not selected again the next day', async t => {
  const call = await runtime(t);
  await call('/register', device(1)); await call('/batch');
  const tomorrow = now + 86400000;
  await call('/fixture', { now: tomorrow, source: { ...source, featured: { ...source.featured, date: '2026-10-09' }, feed: { ...source.feed, lastUpdated: new Date(tomorrow).toISOString() } } });
  await call('/batch');
  assert.equal((await call('/sent')).length, 1);
  assert.equal((await call('/status')).deliveries.find(d => d.day === '2026-10-09').state, 'repeat_suppressed');
  assert.equal((await call('/preview')).dailyDecision.reason, 'repeat_suppressed');
});

test('test devices and unavailable transports cannot consume a real campaign repeat window', async t => {
  for (const mode of ['sandbox', 'transport']) {
    const call = await runtime(t);
    await call('/register', { ...device(1), body: { ...device(1).body,
      pushEnvironment: mode === 'sandbox' ? 'sandbox' : 'production' } });
    await call('/fixture', { now, source, transportReady: mode !== 'transport' });
    await call('/batch');
    const status = await call('/status');
    assert.equal(status.deliveries[0].state, mode === 'sandbox' ? 'test_environment' : 'transport_not_ready');
    assert.equal(status.audiences[0].environment, mode === 'sandbox' ? 'sandbox' : 'production');
    assert.equal((await call('/preview')).dailyDecision.reason, 'ready');
    const tomorrow = now + 86400000;
    await call('/fixture', { now: tomorrow, source: { ...source, featured: { ...source.featured, date: '2026-10-09' },
      feed: { ...source.feed, lastUpdated: new Date(tomorrow).toISOString() } } });
    await call('/register', { ...device(2), body: { ...device(2).body, revision: tomorrow } });
    await call('/batch');
    assert.ok((await call('/sent')).some(d => d.id === device(2).body.appDeviceId));
  }
});

test('Free marketing requires consent and a delivery day; upgrading cannot double-send', async t => {
  const call = await runtime(t);
  const free = { ...device(1), body: { ...device(1).body, subscriptionPlan: 'free', policyVersion: 2,
    notificationsEnabled: false, marketingEnabled: true, marketingConsentVersion: 1, marketingConsentAt: now } };
  await call('/register', free);
  await call('/batch');
  assert.equal((await call('/status')).deliveries[0].state, 'not_scheduled');
  const friday = now + 86400000;
  const freeOffer = { ...deal, id: 'friday-burger', title: '1+1 Burger gratis', brand: 'Burger Wien',
    url: 'https://burger.example/aktion', pipelineLifecycle: { manualDecision: 'approved', stage: 'published',
      publishedAt: '2026-10-08T16:00:00Z' } };
  await call('/fixture', { now: friday, source: { ...source, featured: { ...source.featured, date: '2026-10-09' },
    feed: { ...source.feed, lastUpdated: new Date(friday).toISOString(), deals: [deal, freeOffer] } } });
  await Promise.all([call('/batch'), call('/batch')]);
  assert.equal((await call('/sent')).length, 1);
  assert.equal((await call('/sentCampaigns'))[0].deal.id, freeOffer.id, 'Free only receives the unlocked offer');
  await call('/register', { ...free, body: { ...free.body, subscriptionPlan: 'pro', notificationsEnabled: true, revision: friday } });
  await call('/batch');
  assert.equal((await call('/sent')).length, 1, 'same installation shares the daily claim across audience changes');
});

test('marketing opt-out and disabled rollout flags stop delivery', async t => {
  const call = await runtime(t, { DAILY_PUSH_ENABLED: '0', MARKETING_PUSH_ENABLED: '0' });
  await call('/register', device(1));
  await call('/batch');
  assert.equal((await call('/status')).deliveries[0].state, 'not_scheduled');
  const free = { ...device(2), body: { ...device(2).body, subscriptionPlan: 'free', policyVersion: 2,
    notificationsEnabled: false, marketingEnabled: true, marketingConsentVersion: 1, marketingConsentAt: now } };
  await call('/register', free);
  await call('/register', { ...free, body: { ...free.body, marketingEnabled: false, revision: now + 1 } });
  assert.ok((await call('/status')).devices.some(x => x.enabled === 0));
});

test('stale registrations, legacy opt-out and source failure fail closed', async t => {
  const call = await runtime(t);
  await call('/register', device(1)); await call('/batch');
  await call('/register', device(2));
  await call('/revoke-token', { provider: 'apns', token: device(2).body.token });
  await call('/batch');
  assert.equal((await call('/sent')).length, 1);
  await call('/register', device(3));
  await call('/fixture', { now, source, sourceFails: true });
  await assert.rejects(call('/batch'));
  assert.equal((await call('/sent')).length, 1);
  const future = now + 31 * 86400000;
  await call('/fixture', { now: future, source: { ...source, feed: { lastUpdated: new Date(future).toISOString(),
    deals: [{ ...deal, id: 'new-pizza', validUntil: '2026-12-31' }] } } });
  await call('/batch');
  assert.equal((await call('/sent')).length, 1);
});

const digestFlags = { DAILY_PUSH_ENABLED: '1', MARKETING_PUSH_ENABLED: '1', DIGEST_PUSH_ENABLED: '1' };
const sunday = Date.parse('2026-10-11T16:05:00Z');
const digestSource = at => ({ ...source, featured: { date: '2026-10-11', dealId: deal.id },
  feed: { lastUpdated: new Date(at).toISOString(), deals: [deal, ...[1, 2, 3].map(n => ({ ...deal,
    id: `recap-${n}`, title: ['1+1 Pasta gratis', '1+1 Sushi gratis', '1+1 Burger gratis'][n - 1],
    votes: n, pipelineLifecycle: { manualDecision: 'approved', publishedAt: '2026-10-09T10:00:00Z' } }))] } });
const digestDevice = (n, edits = {}) => ({ ...device(n), body: { ...device(n).body,
  policyVersion: 3, marketingEnabled: true, marketingConsentVersion: 2, marketingConsentAt: sunday - 1000,
  revision: sunday, ...edits } });

test('Free and Pro receive one evening digest, legacy Pro and old binaries never do', async t => {
  const call = await runtime(t, digestFlags);
  await call('/fixture', { now: sunday, source: digestSource(sunday) });
  for (const [n, changes] of [[1, { subscriptionPlan: 'free' }], [2, {}], [3, { subscriptionPlan: 'plus' }],
    [4, { marketingConsentVersion: 1 }], [5, { policyVersion: 2 }], [6, { marketingEnabled: false }],
    [7, { pushEnvironment: 'sandbox' }]]) await call('/register', digestDevice(n, changes));
  await Promise.all([call('/batch'), call('/batch')]);
  assert.equal((await call('/sent')).length, 3);
  const campaigns = await call('/sentCampaigns');
  assert.ok(campaigns.every(c => c.type === 'weekly_digest' && c.deal.id === 'recap-3' && c.deals.length === 3));
  await call('/resetMemory'); await call('/fixture', { now: sunday, source: digestSource(sunday) });
  await call('/batch');
  assert.equal((await call('/sent')).length, 3);
});

test('v3 sends at most one push per day, preserving the evening recap for a device without a morning push', async t => {
  const call = await runtime(t, digestFlags);
  const morning = sunday - 9 * 3600000;
  await call('/fixture', { now: morning, source: digestSource(morning) });
  await call('/register', digestDevice(1, { revision: morning, marketingConsentAt: morning - 1000 }));
  await call('/register', digestDevice(2, { revision: morning, marketingConsentAt: morning - 1000, notificationsEnabled: false }));
  await call('/batch');
  assert.deepEqual(await call('/sent'), [{ id: device(1).body.appDeviceId, day: '2026-10-11' }]);
  await call('/fixture', { now: sunday, source: digestSource(sunday) });
  await call('/batch'); await call('/batch');
  const campaigns = await call('/campaignLog');
  assert.deepEqual(campaigns.map(c => c.installation), [device(1).body.appDeviceId, device(2).body.appDeviceId]);
  assert.deepEqual(campaigns.map(c => c.type), ['daily_deal', 'weekly_digest']);
  assert.ok(campaigns[1].deals.every(d => d.id !== campaigns[0].deal.id));
});

test('evening revalidates every offer, honours opt-out, and skips empty or disabled campaigns', async t => {
  const call = await runtime(t, digestFlags);
  await call('/fixture', { now: sunday, source: digestSource(sunday) });
  await call('/register', digestDevice(1)); await call('/batch');
  await call('/register', digestDevice(2));
  await call('/register', digestDevice(3));
  await call('/unregister', digestDevice(3, { revision: sunday + 1 }));
  await call('/fixture', { now: sunday, source: { ...digestSource(sunday),
    state: { ok: true, overrides: [{ dealId: 'recap-1', hidden: true }] } } });
  await call('/batch');
  assert.equal((await call('/sent')).length, 1, 'even a removed secondary offer blocks the saved recap');
  const disabled = await runtime(t, { ...digestFlags, DIGEST_PUSH_ENABLED: '0' });
  await disabled('/fixture', { now: sunday, source: digestSource(sunday) });
  await disabled('/register', digestDevice(1)); await disabled('/batch');
  assert.equal((await disabled('/status')).deliveries[0].state, 'not_scheduled');
  const empty = await runtime(t, digestFlags);
  await empty('/fixture', { now: sunday, source: { ...digestSource(sunday), feed: {
    lastUpdated: new Date(sunday).toISOString(), deals: [deal] } } });
  await empty('/register', digestDevice(1)); await empty('/batch');
  assert.equal((await empty('/status')).deliveries[0].state, 'no_current_deal');
});

const monday = Date.parse('2026-12-14T08:05:17.432Z'); // 09:05 in Vienna
const weeklyId = 'community:ba728cd3-51da-4a01-9a14-e5ab79190536';

function editorialSource(at, weeklyPick = weeklyId) {
  const date = new Date(at).toISOString().slice(0, 10);
  const week = '2026-12-14';
  const offer = (id, title, brand, validUntil = '2026-12-31') => ({
    ...deal, id, brand, title, url: `https://angebote.example/${id}`, validFrom: week, validUntil,
    expires: validUntil, pipelineLifecycle: { stage: 'published', manualDecision: 'approved',
      publishedAt: id === weeklyId ? '2026-12-14T05:30:00Z' : `${date}T06:00:00Z` },
  });
  const featured = offer('pro-' + date, '1+1 Pizza gratis', 'Pizzeria Wien ' + date);
  const weekly = offer(weeklyId, '1+1 Pasta gratis', 'Pasta Wien');
  const alternative = offer('alternative', '1+1 Falafel gratis', 'Falafel Wien');
  const highlight = weeklyPick === weeklyId ? weekly : alternative;
  const tip = offer('tip-' + date, '1+1 Burger gratis', 'Burger Wien ' + date,
    date === '2026-12-19' ? date : undefined);
  const deals = [featured, weekly, alternative, tip];
  if (date === '2026-12-20') {
    deals.push(offer('recap-sushi', '1+1 Sushi gratis', 'Sushi Wien'), offer('recap-wrap', '1+1 Wrap gratis', 'Wrap Wien'));
  }
  return {
    feed: { lastUpdated: new Date(at).toISOString(), deals },
    state: { ok: true, overrides: [] }, featured: { date, dealId: featured.id },
    weekly: { week, dealId: highlight.id, title: highlight.title, brand: highlight.brand,
      url: highlight.url, category: highlight.category, eligibility: { eligible: true }, manualPick: true },
  };
}

async function registerEditorial(call, n, provider, subscriptionPlan, notificationsEnabled, overrides = {}) {
  const body = {
    ...device(n).body, subscriptionPlan, notificationsEnabled, policyVersion: 4, marketingEnabled: true,
    marketingConsentVersion: 3, marketingConsentAt: monday - 1000, revision: monday,
    ...(provider === 'fcm' ? { packageName: 'com.stefanataalla.freefinderwien', token: `fcm-editorial-token-${n}-`.repeat(3) } : {}),
    ...overrides,
  };
  assert.equal((await call(`/api/push/${provider}/register`, body)).registered, true);
  return body.appDeviceId;
}

test('v4 delivers the published weekly offer, rotating tips or Pro daily and one Sunday recap across both providers', async t => {
  const call = await runtime(t, digestFlags);
  const audience = [];
  await call('/fixture', { now: monday, source: editorialSource(monday) });
  for (const provider of ['apns', 'fcm']) {
    for (const [plan, daily] of [['free', false], ['pro', true], ['plus', false]]) {
      const installation = await registerEditorial(call, audience.length + 1, provider, plan, daily);
      audience.push({ installation, daily });
    }
  }
  for (let offset = 0; offset < 7; offset++) {
    const morning = monday + offset * 86400000;
    const fixture = editorialSource(morning);
    await call('/fixture', { now: morning, source: fixture });
    const preview = await call('/preview');
    assert.equal(preview.sends, 0);
    await Promise.all([call('/batch'), call('/batch')]);
    await call('/resetMemory');
    await call('/fixture', { now: morning, source: fixture });
    await call('/batch');
    const events = (await call('/campaignLog')).filter(row => row.day === fixture.featured.date);
    assert.equal(events.length, audience.length, 'all installations reached once in the morning');
    for (const { installation, daily } of audience) {
      const received = events.filter(row => row.installation === installation);
      assert.equal(received.length, 1, 'one send per device even with competing batches and another invocation');
      const [campaign] = received;
      const expected = preview.dailyTips[daily ? 'pro' : 'free'];
      assert.equal(expected.kind, campaign.kind);
      assert.deepEqual(expected.dealIds, (campaign.deals || [campaign.deal]).map(d => d.id),
        'preview honours the same recent selections as delivery');
      assert.equal(campaign.expires, Date.parse(`${campaign.day}T09:00:00Z`), 'expires exactly at 10:00 Vienna');
      if (daily && offset > 0 && offset < 6) {
        assert.equal(campaign.type, 'daily_deal');
        assert.equal(campaign.kind, 'daily');
        assert.equal(campaign.deal.id, fixture.featured.dealId);
      } else {
        assert.equal(campaign.type, 'daily_tip');
        assert.ok((campaign.deals || [campaign.deal]).every(d => d.id !== fixture.featured.dealId));
        if (offset === 0) {
          assert.equal(campaign.kind, 'weekly');
          assert.equal(campaign.deal.id, weeklyId, 'exact public community ID, including colon');
        } else if (offset === 6) {
          assert.equal(campaign.kind, 'recap');
          assert.ok(campaign.deals.length > 1, 'recap contains multiple current offers');
        } else {
          assert.equal(campaign.kind, offset === 5 ? 'ending' : 'tip');
        }
      }
    }
    await call('/fixture', { now: morning + 9 * 3600000, source: fixture });
    await call('/batch');
    assert.equal((await call('/sent')).length, (offset + 1) * audience.length, 'no second push at 18:00');
  }
  const log = await call('/campaignLog');
  for (const { installation } of audience) {
    const offers = log.filter(row => row.installation === installation).map(row => row.deal.id);
    assert.equal(new Set(offers).size, 7, 'different primary offer each day');
  }
});

test('a stale daily selection cannot expose a client-side Pro deal in a weekly or fallback notification', async t => {
  const call = await runtime(t, digestFlags);
  const fixture = editorialSource(monday);
  const { date } = fixture.featured;
  for (const dealId of [null, '']) {
    await call('/fixture', { now: monday, source: { ...fixture, featured: { date, dealId } } });
    assert.deepEqual((await call('/preview')).dailyTips.free.dealIds, [weeklyId],
      'a confirmed empty daily selection explicitly clears the Pro lock');
  }
  await call('/fixture', { now: monday, source: { ...fixture, featured: { date } } });
  assert.deepEqual((await call('/preview')).dailyTips.free.dealIds, [], 'an omitted ID does not clear the lock');
  fixture.featured = { date: '2026-12-13', dealId: 'old-pick' };
  await call('/fixture', { now: monday, source: fixture });
  await registerEditorial(call, 1, 'apns', 'free', false);
  await registerEditorial(call, 2, 'fcm', 'pro', true);
  const preview = await call('/preview');
  assert.deepEqual(preview.dailyTips.free.dealIds, []);
  assert.deepEqual(preview.dailyTips.pro.dealIds, []);
  await call('/batch');
  assert.deepEqual((await call('/status')).deliveries, [
    { day: '2026-12-14', state: 'no_current_deal', status: 0, count: 2 },
  ]);
});

test('v4 weekly selection changes stop later batches even when the original deal is still in the feed', async t => {
  const call = await runtime(t, digestFlags);
  await call('/fixture', { now: monday, source: editorialSource(monday) });
  for (let n = 1; n <= 21; n++) await registerEditorial(call, n, 'apns', 'free', false);
  await call('/batch');
  const sent = await call('/sentCampaigns');
  assert.equal(sent.length, 20);
  assert.ok(sent.every(c => c.kind === 'weekly' && c.deal.id === weeklyId));
  await call('/fixture', { now: monday + 1000, source: editorialSource(monday, 'alternative') });
  await call('/batch');
  assert.equal((await call('/sent')).length, 20);
  assert.ok((await call('/status')).deliveries.some(row => row.state === 'stale_selection' && row.count === 1));
});

test('v3 counts the special concert and Wednesday digest towards the two marketing pushes per Vienna week', async t => {
  const call = await runtime(t, digestFlags);
  const evening = Date.parse('2026-12-13T17:05:00Z');
  const date = '2026-12-13';
  const fixture = digestSource(evening);
  fixture.featured.date = date;
  fixture.feed.deals = fixture.feed.deals.map(d => ({ ...d, validUntil: '2026-12-31',
    pipelineLifecycle: { ...d.pipelineLifecycle, publishedAt: '2026-12-09T08:00:00Z' } }));
  await call('/fixture', { now: evening, source: fixture });
  for (const n of [1, 2]) {
    await call('/register', digestDevice(n, { revision: evening, marketingConsentAt: evening - 7 * 86400000, subscriptionPlan: 'free' }));
    await call('/priorMarketing', { installation: device(n).body.appDeviceId, day: '2026-12-09:digest' });
  }
  await call('/priorMarketing', { installation: device(1).body.appDeviceId, day: '2026-12-12:one-time-concert' });
  await call('/priorMarketing', { installation: device(2).body.appDeviceId, day: '2026-12-06:digest' });
  await call('/batch');
  await call('/batch');
  assert.deepEqual(await call('/sent'), [{ id: device(2).body.appDeviceId, day: date }],
    'previous Sunday belongs to the preceding Vienna week');
  assert.ok((await call('/status')).deliveries.some(row => row.day === date + ':digest' &&
    row.state === 'weekly_limit' && row.count === 1));
});

test('existing v3 and v4 digest consents receive the weekly offer on Wednesday evening and never become daily tips', async t => {
  const call = await runtime(t, digestFlags);
  const wednesday = monday + 2 * 86400000;
  await call('/fixture', { now: wednesday, source: editorialSource(wednesday) });
  const recipients = [];
  let n = 0;
  for (const provider of ['apns', 'fcm']) {
    for (const policyVersion of [3, 4]) {
      for (const [plan, marketingConsentVersion] of [['free', 1], ['pro', 2]]) {
        recipients.push(await registerEditorial(call, ++n, provider, plan, false, {
          policyVersion, marketingConsentVersion, revision: wednesday,
        }));
      }
    }
    // Neither an opt-out nor a missing consent timestamp is permission to send.
    await registerEditorial(call, ++n, provider, 'free', false, { revision: wednesday, marketingEnabled: false });
    await registerEditorial(call, ++n, provider, 'free', false, { revision: wednesday, marketingConsentAt: null });
  }
  for (const morning of [wednesday, monday + 6 * 86400000]) {
    await call('/fixture', { now: morning, source: editorialSource(morning) });
    await call('/batch');
    const evening = morning + 9 * 3600000;
    const fixture = editorialSource(evening);
    await call('/fixture', { now: evening, source: fixture });
    await call('/batch');
    await call('/batch');
    const events = (await call('/campaignLog')).filter(c => c.day === fixture.featured.date);
    assert.deepEqual(events.map(c => c.installation).sort(), [...recipients].sort());
    for (const event of events) {
      assert.equal(event.expires, Date.parse(`${event.day}T18:00:00Z`), 'expires exactly at 19:00 Vienna');
      if (morning === wednesday) {
        assert.equal(event.type, 'discovery_digest');
        assert.equal(event.kind, 'weekly');
        assert.equal(event.deal.id, weeklyId);
      } else {
        assert.equal(event.type, 'weekly_digest');
        assert.equal(event.kind, 'recap');
        assert.ok(event.deals.length > 1);
        assert.ok(event.deals.every(d => d.id !== weeklyId && d.id !== fixture.featured.dealId));
      }
    }
  }
});

const preferences = {
  version: 1, id: '95530e99-53dd-4a43-8b9b-99d9897c7698', categories: ['events'],
  places: [{ lat: 48.214, lon: 16.362 }], radiusMeters: 500,
  extra: false, freeOnly: true, startHour: 9, endHour: 20, consentAt: now - 1000,
};
const alertAt = (minute) => now + minute * 60000;
const alertSettings = (at = now, edits = {}) => ({ policyVersion: 5, revision: at,
  marketingConsentAt: now - 1000, personalAlerts: preferences, ...edits });
const alertOffer = (id, when = now - 300000) => ({
  ...deal, id, type: 'gratis', title: 'Gratis Konzert im Hof', brand: 'Musikverein ' + id,
  category: 'events', url: 'https://concert.example/free', description: 'Heute um 19:00 Uhr. Eintritt frei.',
  validOn: '2026-10-08', validFrom: '2026-10-08', validUntil: '2026-10-08', expiryKind: 'single',
  pipelineLifecycle: { manualDecision: 'approved', stage: 'published', publishedAt: new Date(when).toISOString() },
});
const publicOffer = { ...deal, id: 'public-pizza', title: '1+1 Pizza Margherita gratis', url: 'https://test.example/pizza',
  pipelineLifecycle: { ...deal.pipelineLifecycle, publishedAt: new Date(now - 30000).toISOString() } };
function alertSource(events = [alertOffer('concert')], at = now) {
  return { ...source, feed: { ...source.feed, lastUpdated: new Date(at).toISOString(), deals: [deal, publicOffer, ...events] },
    locations: { schemaVersion: 1, lastUpdated: new Date(at).toISOString(), locations: [{
      latitude: 48.214, longitude: 16.362, address: 'Schottentor 1, 1010 Wien',
      source: 'live_feed_exact_address', confidence: 1, dealIds: events.map(d => d.id),
    }] } };
}
test('v5 Free district highlights and Pro filters choose exactly one eligible target across concurrent APNs/FCM batches', async t => {
  const call = await runtime(t, digestFlags);
  await call('/fixture', { now, source: alertSource() });
  for (const [i, provider] of ['apns', 'fcm'].entries()) {
    await registerEditorial(call, i + 1, provider, 'pro', true, alertSettings());
    await registerEditorial(call, i + 3, provider, 'free', false, alertSettings(now, { personalAlerts: undefined, highlightDistrict: 1 }));
    await registerEditorial(call, i + 5, provider, 'plus', true, alertSettings(now, { personalAlerts: undefined }));
  }
  await Promise.all([call('/batch'), call('/batch'), call('/batch')]);
  const all = await call('/sentCampaigns');
  assert.equal(all.length, 6);
  for (const [type,id] of [['personal_tip', 'concert'], ['daily_tip', 'concert'], ['daily_deal', deal.id]]) {
    const group = all.filter(c => c.type === type);
    assert.equal(group.length, 2, JSON.stringify(all.map(c => [c.type, c.deal.id])));
    for (const c of group) {
      assert.equal(c.deal.id, id);
      assert.equal(c.profileId, type === 'personal_tip' ? preferences.id : undefined);
      assert.equal(c.expires, Date.parse('2026-10-08T08:00:00Z'));
      assert.equal(c.places, undefined);
    }
  }
  const status = JSON.stringify(await call('/status'));
  for (const privateField of [preferences.id, 'places', '48.214', 'personalAlerts', 'appDeviceId']) assert.ok(!status.includes(privateField));
});
test('v5 quiet hours, missing location and disabled marketing never fall back to the Pro daily deal', async t => {
  const call = await runtime(t, digestFlags);
  await call('/fixture', { now, source: alertSource() });
  await registerEditorial(call, 1, 'fcm', 'pro', true, alertSettings(now, {
    personalAlerts: { ...preferences, startHour: 11, endHour: 12 },
  }));
  await call('/batch');
  await call('/fixture', { now: alertAt(120), source: { ...alertSource(), locations: null } });
  await call('/batch');
  await call('/fixture', { now: alertAt(135), source: { ...alertSource(),
    state: { ok: true, overrides: [{ dealId: 'concert', hidden: true }] } } });
  await call('/batch');
  await call('/fixture', { now: alertAt(180), source: alertSource() });
  await call('/batch');
  assert.equal((await call('/status')).deliveries.length, 0);
  const disabled = await runtime(t, { ...digestFlags, MARKETING_PUSH_ENABLED: '0' });
  await disabled('/fixture', { now, source: alertSource() });
  await registerEditorial(disabled, 1, 'apns', 'pro', true, alertSettings());
  await disabled('/batch');
  assert.equal((await disabled('/status')).deliveries.length, 0);
});
test('v5 opt-in adds one distinct newly published match only, never on a lost response or after opt-out', async t => {
  for (const [i, behavior] of ['success','unknown','unregister','downgrade','extraOff','twoWeekly'].entries()) {
    const call = await runtime(t, digestFlags);
    const provider = i % 2 ? 'apns' : 'fcm';
    const opts = alertSettings(now, { personalAlerts: { ...preferences, extra: behavior !== 'extraOff' } });
    await call('/fixture', { now, source: alertSource(), unknown: behavior === 'unknown' });
    await registerEditorial(call, 1, provider, 'plus', false, opts);
    await call('/batch');
    const before = await call('/sentCampaigns');
    assert.equal(before.length, 1);
    assert.equal(before[0].type, 'personal_tip');
    const beforeEdit = alertAt(15);
    await call('/fixture', { now: beforeEdit, source: alertSource([alertOffer('old'), alertOffer('concert')]) });
    await call('/batch');
    assert.equal((await call('/sent')).length, 1);
    if (behavior === 'unregister') {
      const row = { ...device(1).body, ...opts, subscriptionPlan: 'plus', revision: beforeEdit,
        packageName: 'com.stefanataalla.freefinderwien', token: 'fcm-editorial-token-1-'.repeat(3) };
      await call('/api/push/fcm/unregister', row);
    }
    if (behavior === 'downgrade') await registerEditorial(call, 1, provider, 'free', false, { ...opts, revision: beforeEdit });
    if (behavior === 'twoWeekly') await registerEditorial(call, 1, provider, 'pro', false,
      { ...opts, revision: beforeEdit, marketingConsentVersion: 2 });
    for (const m of [30, 60, 90]) {
      const at = alertAt(m);
      await call('/fixture', { now: at, source: alertSource([alertOffer('new-' + m, at - 30000)], at) });
      await Promise.all([call('/batch'), call('/batch')]);
    }
    const sends = await call('/sentCampaigns');
    assert.equal(sends.length, behavior === 'success' ? 2 : 1, behavior);
    if (behavior === 'success') {
      assert.equal(sends[1].type, 'personal_alert');
      assert.equal(sends[1].deal.id, 'new-30');
    }
  }
});
test('v5 pages past unmatched profiles and checks them again on a later tick; no in-memory-only claims', async t => {
  const call = await runtime(t, digestFlags);
  await call('/fixture', { now, source: alertSource([]) });
  for (let n = 1; n <= 24; n++) await registerEditorial(call, n, 'apns', 'pro', true, alertSettings());
  await call('/batch'); await call('/batch');
  assert.equal((await call('/status')).deliveries.length, 0);
  await call('/resetMemory');
  await call('/fixture', { now: alertAt(20), source: alertSource() });
  await call('/batch'); await call('/batch'); await call('/batch');
  assert.equal(new Set((await call('/sent')).map(x => x.id)).size, 24);
  await call('/resetMemory');
  await call('/fixture', { now: alertAt(90), source: alertSource() });
  await call('/batch');
  assert.equal((await call('/sent')).length, 24);
});

test('v5 enabling after a skipped morning can deliver, switching back after a send cannot double send', async t => {
  const call = await runtime(t, digestFlags);
  const none = { ...alertSource([]), feed: { ...source.feed, deals: [] } };
  await call('/fixture', { now, source: none });
  await registerEditorial(call, 1, 'fcm', 'free', false, alertSettings(now, { personalAlerts: undefined }));
  await call('/batch');
  assert.equal((await call('/status')).deliveries[0].state, 'no_current_deal');
  await call('/fixture', { now: alertAt(10), source: alertSource() });
  await registerEditorial(call, 1, 'fcm', 'pro', false, alertSettings(alertAt(10)));
  await Promise.all([call('/batch'),call('/batch')]);
  assert.equal((await call('/sentCampaigns'))[0].type, 'personal_tip');
  await registerEditorial(call, 1, 'fcm', 'free', false, alertSettings(alertAt(10) + 1, { personalAlerts: undefined }));
  await call('/batch');
  assert.equal((await call('/sent')).length, 1);
});

test('v5 a full week of eligible daily tips stays unique for Free and filtered Pro on both platforms', async t => {
  const call = await runtime(t, digestFlags);
  const installs = [];
  for (const [i, provider] of ['apns', 'fcm'].entries()) {
    installs.push(await registerEditorial(call, i + 1, provider, 'free', false, alertSettings(now, { personalAlerts: undefined })));
    installs.push(await registerEditorial(call, i + 3, provider, 'pro', true, alertSettings(now, {
      personalAlerts: { ...preferences, categories: ['food'], places: [], freeOnly: false },
    })));
  }
  for (let d=0;d<7;d++) {
    const clock = now + d * 86400000;
    const offers = Array.from({ length: 7 }, (_, index) => ({ ...publicOffer, id: 'public-' + index,
      brand: 'Pizzeria ' + index }));
    const current = { ...source, featured: { date: new Date(clock).toISOString().slice(0,10), dealId: null },
      feed: { lastUpdated: new Date(clock).toISOString(), deals: offers } };
    for (const offset of [0, 900000, 3600000, 9 * 3600000]) {
      await call('/fixture', { now: clock + offset, source: current });
      await call('/batch');
    }
    await call('/resetMemory');
  }
  const log = await call('/campaignLog');
  assert.equal(log.length, 28);
  for (const [index, installation] of installs.entries()) {
    const deliveries = log.filter(entry => entry.installation === installation);
    assert.equal(new Set(deliveries.map(entry => entry.day)).size, 7);
    assert.equal(new Set(deliveries.map(entry => entry.deal.id)).size, 7);
    assert.ok(deliveries.every(c => c.type === (index % 2 ? 'personal_tip' : 'daily_tip')));
  }
});


test('registration conflicts are explicit after clock corrections and token rotation, revocation wins ties', async t => {
  const call = await runtime(t);
  const a = { ...device(1).body, revision: now + 240000 };
  await call('/api/push/apns/register', a);
  assert.equal((await call('/api/push/apns/unregister', { ...a, revision: now + 60000 }, 409)).ok, false);
  await call('/api/push/apns/unregister', a);
  await call('/api/push/apns/register', a, 409);
  await call('/batch');
  assert.equal((await call('/status')).devices[0].enabled, 0);
  const b = { ...a, appDeviceId: device(2).body.appDeviceId, revision: now + 240010 };
  await call('/api/push/apns/register', b);
  await call('/api/push/apns/register', { ...a, revision: b.revision - 1 }, 409);
  await call('/batch');
  assert.deepEqual((await call('/sent')).map(x => x.id), [b.appDeviceId]);
});

test('returning to Pro daily does not repeat a prior personal alert for the same installation', async t => {
  const call = await runtime(t);
  await call('/fixture', { now, source: alertSource([]) });
  await registerEditorial(call, 1, 'apns', 'pro', true, alertSettings(now, {
    personalAlerts: { ...preferences, categories: ['food'], places: [], freeOnly: false },
  }));
  await call('/batch');
  const first = (await call('/sentCampaigns'))[0];
  assert.equal(first.type, 'personal_tip');
  const tomorrow = now + 86400000;
  await call('/fixture', { now: tomorrow, source: {
    ...source, featured: { date: '2026-10-09', dealId: first.deal.id },
    feed: { lastUpdated: new Date(tomorrow).toISOString(), deals: [first.deal] },
  } });
  for (const n of [1,2]) await call('/register', { ...device(n), body: { ...device(n).body, revision: tomorrow } });
  await call('/batch');
  const log = await call('/campaignLog');
  assert.deepEqual(log.map(c => c.installation), [device(1).body.appDeviceId, device(2).body.appDeviceId]);
  assert.ok((await call('/status')).deliveries.some(d => d.day === '2026-10-09' && d.state === 'repeat_suppressed'));
});

const trialMeal = { ...publicOffer, title: 'Gratis Pizza', type: 'gratis', id: 'trial-food', brand: 'Pizzeria' };
const foodPrefs = { ...preferences, categories: ['food'] };
const trialSettings = (at, edits = {}) => alertSettings(at, {
  personalAlerts: undefined, trialStartedAt: now - 120000, ...edits,
});

test('v5 first meal takes the daily slot once on both transports, with the original 24h deadline', async t => {
  const call = await runtime(t, digestFlags);
  const fixture = { now, source: alertSource([trialMeal]) };
  const hints = { trialStartedAt: now - 86400000 + 300000 };
  await call('/fixture', fixture);
  for (const [i, provider] of ['apns', 'fcm'].entries()) {
    await registerEditorial(call, i + 1, provider, 'pro', true, trialSettings(now, hints));
    await registerEditorial(call, i + 3, provider, 'plus', false, trialSettings(now, { ...hints, personalAlerts: foodPrefs }));
  }
  await Promise.all([call('/batch'), call('/batch'), call('/batch')]);
  await call('/resetMemory');
  await call('/fixture', fixture);
  await registerEditorial(call, 1, 'apns', 'pro', true, trialSettings(now, hints));
  await registerEditorial(call, 4, 'fcm', 'plus', false, trialSettings(now + 1, {
    ...hints, token: 'new-fcm-token-'.repeat(5), personalAlerts: foodPrefs,
  }));
  await call('/batch');
  const sends = await call('/campaignLog');
  assert.equal(sends.length, 4);
  assert.equal(new Set(sends.map(c => c.installation)).size, 4);
  assert.equal(sends.filter(c => c.type === 'daily_tip').length, 2);
  assert.equal(sends.filter(c => c.type === 'personal_tip').length, 2);
  for (const c of sends) {
    assert.equal(c.kind, 'first_meal');
    assert.equal(c.deal.id, trialMeal.id);
    assert.equal(c.expires, now + 300000);
    assert.equal(c.profileId, c.type === 'personal_tip' ? preferences.id : undefined);
    assert.equal(c.nearby, Boolean(c.profileId));
    assert.equal(c.trialStartedAt, undefined);
    assert.equal(c.trialUntil, undefined);
  }
  assert.doesNotMatch(JSON.stringify(await call('/status')), /trial|first_meal/);
});

test('v5 existing, Free, expired, unconsented, opted-out, test and events-only profiles keep their original choices', async t => {
  const call = await runtime(t, digestFlags);
  await call('/fixture', { now, source: alertSource([trialMeal, alertOffer('concert')]) });
  const register = (n, plan, opts = {}, daily = true) => registerEditorial(call, n, 'apns', plan, daily, trialSettings(now, opts));
  const existing = await register(1, 'pro', { trialStartedAt: undefined });
  const free = await register(2, 'free', {}, false);
  const expired = await register(3, 'pro', { trialStartedAt: now - 86400000 });
  const future = await register(4, 'plus', { trialStartedAt: now + 1000 });
  const events = await register(5, 'plus', { personalAlerts: preferences });
  await register(6, 'pro', { marketingConsentVersion: 2 }, false);
  await register(7, 'pro', { marketingEnabled: false }, false);
  await register(8, 'pro', { pushEnvironment: 'sandbox' });
  await register(9, 'pro', { personalAlerts: foodPrefs });
  await register(9, 'pro', { revision: now + 1, marketingEnabled: false }, false);
  await call('/batch');
  const rows = await call('/campaignLog');
  assert.equal(rows.length, 5);
  assert.ok(rows.every(c => c.kind !== 'first_meal'));
  for (const id of [existing, expired, future]) assert.equal(rows.find(c => c.installation === id).deal.id, deal.id);
  assert.equal(rows.find(c => c.installation === free).type, 'daily_tip');
  assert.equal(rows.find(c => c.installation === events).deal.id, 'concert');
});

test('v5 first meal respects quiet hours, waits for map evidence and never repeats after midnight', async t => {
  const call = await runtime(t, digestFlags);
  const prefs = { ...foodPrefs, startHour: 11, endHour: 12 };
  const start = alertAt(60);
  const opts = { personalAlerts: prefs, trialStartedAt: start };
  const fixture = async (at, mapped = true) => {
    const next = at >= now + 86400000;
    const source = alertSource([next ? { ...trialMeal, id: 'next-meal', title: 'Gratis Pasta' } : trialMeal], at);
    if (!mapped) source.locations = null;
    if (next) source.featured = { date: '2026-10-09', dealId: deal.id };
    await call('/fixture', { now: at, source });
  };
  await fixture(start);
  await registerEditorial(call, 1, 'fcm', 'pro', false, trialSettings(start, opts));
  await call('/batch'); // 10:05, outside the profile
  await fixture(alertAt(120), false);
  await call('/batch'); // 11:05, no linked restaurant
  assert.deepEqual((await call('/status')).deliveries, []);
  await fixture(alertAt(135));
  await call('/batch');
  const [first] = await call('/campaignLog');
  assert.equal(first.kind, 'first_meal');
  assert.equal(first.deal.id, trialMeal.id);
  assert.equal(first.expires, Date.parse('2026-10-08T10:00:00Z'));
  await fixture(alertAt(180));
  await registerEditorial(call, 2, 'apns', 'pro', false, trialSettings(alertAt(180), opts));
  await call('/batch'); // 12:05, after the window
  assert.equal((await call('/campaignLog')).length, 1);
  const tomorrow = now + 86400000;
  await call('/resetMemory');
  await fixture(tomorrow);
  await registerEditorial(call, 1, 'fcm', 'pro', false, trialSettings(tomorrow, { ...opts, personalAlerts: foodPrefs }));
  await call('/batch'); // Eligible for a normal tip, still within 24h of the original trial start.
  const sends = await call('/campaignLog');
  assert.equal(sends.length, 2);
  assert.equal(sends[1].kind, 'personal');
  assert.equal(sends[1].deal.id, 'next-meal');
});

test('v5 a new trial cannot bypass an accepted or ambiguous daily attempt', async t => {
  for (const unknown of [false, true]) {
    const call = await runtime(t, digestFlags);
    await call('/fixture', { now, source: alertSource(), unknown });
    await registerEditorial(call, 1, 'apns', 'free', false, alertSettings(now, { personalAlerts: undefined }));
    await call('/batch');
    const later = alertAt(20);
    await call('/fixture', { now: later, source: alertSource([trialMeal], later) });
    await registerEditorial(call, 1, 'apns', 'pro', true, trialSettings(later, {
      personalAlerts: foodPrefs, trialStartedAt: later - 1000,
    }));
    await Promise.all([call('/batch'), call('/batch')]);
    assert.deepEqual((await call('/campaignLog')).map(c => c.kind), ['highlight']);
  }
});

test('v5 morning opt-in reopens only a skipped slot and a later trial waits for the next regular morning', async t => {
  const call = await runtime(t, digestFlags);
  const loaded = alertSource([trialMeal]);
  await call('/fixture', { now, source: loaded });
  await registerEditorial(call, 1, 'fcm', 'free', false, alertSettings(now, {
    marketingConsentVersion: 2, personalAlerts: undefined,
  }));
  await call('/batch');
  assert.equal((await call('/status')).deliveries[0].state, 'not_scheduled');
  const later = alertAt(25);
  await call('/fixture', { now: later, source: loaded, unknown: true });
  const first = await registerEditorial(call, 1, 'fcm', 'pro', true, trialSettings(later));
  await call('/batch');
  await registerEditorial(call, 1, 'fcm', 'pro', true, trialSettings(later));
  await call('/batch');
  assert.deepEqual((await call('/campaignLog')).map(c => [c.installation, c.kind]), [[first, 'first_meal']]);
  const start = alertAt(90);
  await call('/fixture', { now: start, source: loaded });
  const second = await registerEditorial(call, 2, 'apns', 'pro', true, trialSettings(start, { trialStartedAt: start }));
  await call('/batch');
  assert.equal((await call('/campaignLog')).length, 1);
  const tomorrow = now + 86400000;
  const next = alertSource([trialMeal], tomorrow);
  next.featured = { date: '2026-10-09', dealId: deal.id };
  await call('/fixture', { now: tomorrow, source: next });
  await call('/batch');
  const fresh = (await call('/campaignLog')).filter(c => c.kind === 'first_meal');
  assert.deepEqual(fresh.map(c => c.installation), [first, second]);
  assert.equal(fresh[1].day, '2026-10-09');
});

// Vienna winter time. Use the private SQL-backed object with both transports
// stubbed, including in the race where two alarms run concurrently.
const winter = (date, time) => Date.parse(date + 'T' + time + ':00+01:00');
function adaptiveSource(at, titles, locked = null) {
  const date = new Date(at).toISOString().slice(0, 10);
  return {
    feed: { lastUpdated: new Date(at).toISOString(), deals: titles.map((title, i) => ({
      ...publicOffer, title, id: 'adaptive-' + i, brand: 'Wien-' + i,
      validFrom: '2026-12-01', validUntil: '2026-12-30',
      pipelineLifecycle: { manualDecision: 'approved', stage: 'published', publishedAt: new Date(at - (1 + i) * 60000).toISOString() },
    })) },
    state: { ok: true, overrides: [] }, featured: { date, dealId: locked },
  };
}

async function timedPair(call, at, opts = {}) {
  for (const [n, provider] of ['apns', 'fcm'].entries()) {
    await registerEditorial(call, 600 + n, provider, 'free', false, {
      policyVersion: 5, revision: at, marketingConsentAt: at - 1000, adaptiveTiming: true, ...opts,
    });
  }
}

test('timed-only APNs and FCM registrations wake the dispatcher through tick and alarm', async t => {
  const call = await runtime(t, { ...digestFlags, TEST_CLOCK: '1' });
  const at = hhmm => winter('2026-12-18', hhmm); // Friday lunch, no legacy slot or personal profiles.
  const setTime = time => call('/fixture', { now: time, source: adaptiveSource(time, ['Mittagsmenü 1+1 Pizza']) });
  const tick = async (time, expectedAlarm) => {
    await setTime(time);
    await call('/tick', {});
    assert.equal(await call('/scheduledAt'), expectedAlarm);
  };
  await setTime(at('10:29'));
  await timedPair(call, at('10:29'));
  await tick(at('10:30') - 1, null);
  await tick(at('10:30'), at('10:30') + 1);
  assert.deepEqual((await call('/status')).deliveries, []);
  await setTime(at('10:30') + 1);
  await call('/fireAlarm');
  await tick(at('10:45'), null);
  await tick(at('11:00'), null);
  const sends = await call('/campaignLog');
  assert.deepEqual(sends.map(c => c.installation).sort(), [600, 601].map(n => device(n).body.appDeviceId));
  assert.ok(sends.every(c => c.type === 'daily_tip' && c.deal.id === 'adaptive-0' && c.expires === at('11:00')));

  // A fresh pair is eligible at the last millisecond, but a delayed alarm
  // must recheck the window rather than send after the cutoff.
  const end = at('11:30');
  await setTime(end - 1);
  for (const [i, provider] of ['apns', 'fcm'].entries()) {
    await registerEditorial(call, 602 + i, provider, 'free', false, {
      policyVersion: 5, revision: end - 1, marketingConsentAt: end - 1000, adaptiveTiming: true,
    });
  }
  await tick(end - 1, end);
  await setTime(end);
  await call('/fireAlarm');
  await tick(end, null);
  assert.equal((await call('/campaignLog')).length, 2);
});

test('a stale breakfast selection can recover on the next tick in the same Vienna hour', async t => {
  const call = await runtime(t, { ...digestFlags, TEST_CLOCK: '1' });
  const at = hhmm => winter('2026-12-18', hhmm);
  const wake = async (hhmm, stale) => {
    const time = at(hhmm);
    const raw = adaptiveSource(time, ['Gratis Cappuccino']);
    if (stale) raw.featured = { date: '2026-12-17', dealId: null };
    await call('/fixture', { now: time, source: raw });
    await call('/tick', {});
    assert.equal(await call('/scheduledAt'), time + 1, hhmm);
    await call('/fixture', { now: time + 1, source: raw });
    await call('/fireAlarm');
  };
  await call('/fixture', { now: at('08:38') });
  await timedPair(call, at('08:38'));
  await wake('08:38', true);
  assert.deepEqual((await call('/status')).deliveries, [], 'cannot infer an unlocked offer from yesterday');
  assert.equal(await call('/scheduledAt'), null, 'no rapid retries on a stale source');
  await wake('08:53', false);
  for (const hhmm of ['08:54', '10:38']) {
    const time = at(hhmm);
    await call('/fixture', { now: time, source: adaptiveSource(time, ['Gratis Cappuccino']) });
    await call('/tick', {});
    assert.equal(await call('/scheduledAt'), null, 'accepted breakfast uses the daily slot');
  }
  const log = await call('/campaignLog');
  assert.deepEqual(log.map(c => c.installation).sort(), [600, 601].map(n => device(n).body.appDeviceId));
  assert.ok(log.every(c => c.type === 'daily_tip' && c.deal.title === 'Gratis Cappuccino' &&
    c.expires === at('09:00')));
});

test('timed-only dinner alarms continue beyond the first 20 recipients and stop at the final page', async t => {
  const call = await runtime(t, { ...digestFlags, TEST_CLOCK: '1' });
  const start = winter('2026-12-18', '16:38');
  const raw = adaptiveSource(start, ['Dinner 1+1 Pizza']);
  await call('/fixture', { now: start, source: raw });
  const installations = [];
  for (let i = 0; i < 23; i++) {
    installations.push(await registerEditorial(call, 900 + i, i % 2 ? 'fcm' : 'apns', 'free', false, {
      policyVersion: 5, revision: start, marketingConsentAt: start - 1000, adaptiveTiming: true,
    }));
  }
  await call('/tick', {});
  assert.equal(await call('/scheduledAt'), start + 1);
  await call('/fixture', { now: start + 1, source: raw });
  await call('/fireAlarm');
  assert.equal((await call('/campaignLog')).length, 20);
  const next = await call('/scheduledAt');
  assert.ok(next > start + 1 && next < start + 900000, 'page two runs without another cron tick');
  await call('/fixture', { now: next, source: raw });
  await call('/fireAlarm');
  assert.equal(await call('/scheduledAt'), null);
  await call('/tick', {});
  assert.equal(await call('/scheduledAt'), null);
  const log = await call('/campaignLog');
  assert.deepEqual(log.map(c => c.installation).sort(), installations.sort());
  assert.ok(log.every(c => c.deal.title === 'Dinner 1+1 Pizza' && c.expires === winter('2026-12-18', '17:00')));
});

test('adaptive APNs/FCM use one timely daily claim and wait for the full valid food window', async t => {
  for (const [title, time, expiry] of [
    ['Gratis Cappuccino', '08:38', '09:00'],
    ['Mittagsmenü 1+1 Pizza', '10:38', '11:00'],
    ['Steak- oder Hühnerdöner + Ayran für 4,90 €!', '10:38', '11:00'],
    ['Dinner 1+1 Pizza', '16:38', '17:00'],
  ]) {
    const call = await runtime(t, digestFlags);
    const at = time => winter('2026-12-18', time);
    for (const hhmm of ['08:23','08:38','09:01','10:23','10:38','11:08','11:38','16:23','16:38','17:08','18:08']) {
      const current = at(hhmm);
      await call('/fixture', { now: current, source: adaptiveSource(current, [title]) });
      if (hhmm === '08:23') await timedPair(call, current);
      await Promise.all([call('/batch'), call('/batch')]);
      const rows = (await call('/status')).deliveries.filter(d => d.state === 'accepted');
      assert.equal(rows.reduce((n, d) => n + d.count, 0), hhmm < time ? 0 : 2, title + ' at ' + hhmm);
    }
    const log = await call('/campaignLog');
    assert.equal(log.length, 2);
    for (const c of log) {
      assert.equal(c.type, 'daily_tip');
      assert.equal(c.deal.title, title);
      assert.equal(c.expires, at(expiry));
    }
  }
});

test('adaptive lunch refuses a withdrawn offer, late registration expires at 11:30, and opt-out wins', async t => {
  const call = await runtime(t, digestFlags);
  const at = h => winter('2026-12-18', h);
  const fixture = async (hh, source) => call('/fixture', { now: at(hh), source });
  const raw = adaptiveSource(at('08:38'), ['Mittagsmenü 1+1 Pizza']);
  await fixture('08:38', raw);
  await timedPair(call, at('08:38'));
  await call('/batch');
  await fixture('10:38', { ...raw, state: { ok: true, overrides: [{ dealId: 'adaptive-0', hidden: true }] } });
  await call('/batch');
  assert.equal((await call('/status')).deliveries.length, 0);
  await fixture('11:08', raw);
  await registerEditorial(call, 601, 'fcm', 'free', false, {
    policyVersion: 5, revision: at('11:08'), marketingEnabled: false, adaptiveTiming: true,
  });
  await call('/batch');
  const log = await call('/campaignLog');
  assert.equal(log.length, 1);
  assert.equal(log[0].expires, at('11:30'));
  assert.equal(log[0].installation, device(600).body.appDeviceId);
});

test('adaptive timing keeps separate Pro switch at nine and never shares the private offer with Free', async t => {
  const call = await runtime(t, digestFlags);
  for (const time of ['08:38', '09:01', '10:38', '17:08']) {
    const at = winter('2026-12-18', time);
    const raw = adaptiveSource(at, ['Gratis Cappuccino', 'Mittagsmenü 1+1 Pizza'], 'adaptive-0');
    await call('/fixture', { now: at, source: raw });
    if (time === '08:38') {
      await timedPair(call, at);
      await registerEditorial(call, 602, 'apns', 'pro', true, {
        policyVersion: 5, revision: at, marketingConsentAt: at - 1000, adaptiveTiming: true,
      });
    }
    await call('/batch');
    if (time === '08:38') assert.equal((await call('/status')).deliveries.length, 0);
  }
  const log = await call('/campaignLog');
  assert.equal(log.length, 3);
  assert.equal(log[0].type, 'daily_deal');
  assert.equal(log[0].deal.id, 'adaptive-0');
  assert.equal(log[0].installation, device(602).body.appDeviceId);
  assert.equal(log[0].expires, winter('2026-12-18', '10:00'));
  assert.ok(log.slice(1).every(c => c.type === 'daily_tip' && c.deal.id === 'adaptive-1'));
});

test('a blocked Pro repeat at nine leaves the breakfast slot open for a fresh public offer', async t => {
  const call = await runtime(t, digestFlags);
  for (const [date, time] of [['2026-12-17','09:08'], ['2026-12-18','08:38'], ['2026-12-18','09:08']]) {
    const at = winter(date, time);
    await call('/fixture', { now: at, source: adaptiveSource(at, ['1+1 Pizza', 'Gratis Cappuccino'], 'adaptive-0') });
    if (date === '2026-12-17') {
      for (const [i, provider] of ['apns', 'fcm'].entries()) {
        await registerEditorial(call, 600 + i, provider, 'pro', true, {
          policyVersion: 5, revision: at, marketingConsentAt: at - 1000, adaptiveTiming: true,
        });
      }
    }
    await call('/batch');
  }
  const sent = await call('/campaignLog');
  for (const n of [600,601]) {
    assert.deepEqual(sent.filter(c => c.installation === device(n).body.appDeviceId).map(c => [c.day,c.type,c.deal.id]), [
      ['2026-12-17','daily_deal','adaptive-0'], ['2026-12-18','daily_tip','adaptive-1'],
    ]);
  }
});

test('Sunday adaptive recap uses current public offers at 18, never a protected or duplicate deal', async t => {
  const call = await runtime(t, digestFlags);
  for (const time of ['08:38', '09:01', '10:38', '16:38', '18:08', '18:23']) {
    const at = winter('2026-12-20', time);
    const raw = adaptiveSource(at, ['1+1 Burger','Gratis Cappuccino', '1+1 Pizza', '1+1 Sushi', 'Mittagsmenü 1+1 Pizza'], 'adaptive-0');
    await call('/fixture', { now: at, source: raw });
    if (time === '08:38') await timedPair(call, at);
    await call('/batch');
    if (time < '18:00') assert.equal((await call('/status')).deliveries.length, 0);
  }
  const log = await call('/campaignLog');
  assert.equal(log.length, 2);
  for (const c of log) {
    assert.equal(c.type, 'daily_tip');
    assert.equal(c.kind, 'recap');
    assert.deepEqual(c.deals.map(d => d.id), ['adaptive-2','adaptive-3']);
    assert.equal(c.expires, winter('2026-12-20', '19:00'));
  }
});

test('mixed profile and timed pages advance in bounded batches even when profiles have no match', async t => {
  const call = await runtime(t, digestFlags);
  const at = winter('2026-12-18','10:38');
  await call('/fixture', { now: at, source: adaptiveSource(at, ['Mittagsmenü 1+1 Pizza']) });
  for (let n = 0; n < 40; n++) {
    await registerEditorial(call, 800+n, n % 2 ? 'fcm' : 'apns', n < 19 ? 'pro' : 'free', false, {
      policyVersion: 5, revision: at, marketingConsentAt: at - 1000, adaptiveTiming: true,
      ...(n < 19 ? { personalAlerts: { ...preferences, consentAt: at - 1000, places: [] } } : {}),
    });
  }
  await call('/batch');
  assert.equal((await call('/campaignLog')).length, 1);
  await call('/batch');
  const sent = await call('/campaignLog');
  assert.equal(new Set(sent.map(c => c.installation)).size, 21);
  assert.ok(sent.every(c => c.type === 'daily_tip'));
  await call('/fixture', { now: at, sourceFails: true });
  await call('/batch'); // All candidates processed, no third source read.
});

test('enabling adaptive tips after a skipped morning works without reopening an ambiguous send', async t => {
  const call = await runtime(t, digestFlags);
  const morning = winter('2026-12-18','09:01');
  const first = adaptiveSource(morning,['Mittagsmenü 1+1 Pizza']);
  await call('/fixture', { now: morning, source:first });
  await timedPair(call, morning, {marketingConsentVersion:2});
  await call('/batch');
  assert.equal((await call('/status')).deliveries[0].state,'not_scheduled');
  const midday = winter('2026-12-18','10:38');
  await call('/fixture', { now: midday, source:first, unknown:true });
  await timedPair(call, midday);
  await call('/batch');
  assert.equal((await call('/status')).deliveries[0].state,'unknown');
  const evening = winter('2026-12-18','16:38');
  await call('/fixture', { now: evening, source:adaptiveSource(evening,['Dinner 1+1 Burger']) });
  await timedPair(call, evening);
  await call('/batch');
  assert.equal((await call('/campaignLog')).length,2);
});

test('adaptive Pro respects personal hours and permits just one fresh opt-in extra', async t => {
  const call = await runtime(t, digestFlags);
  const start = winter('2026-12-18','09:01');
  const first = adaptiveSource(start,['Mittagsmenü 1+1 Pizza']);
  await call('/fixture', { now:start, source:first });
  for (const [i, provider] of ['apns', 'fcm'].entries()) {
    await registerEditorial(call,700+i,provider,'pro',true,{
      policyVersion:5, revision:start, marketingConsentAt:start-1000, adaptiveTiming:true,
      personalAlerts:{ ...preferences, consentAt:start-1000, categories:['food'], places:[], freeOnly:false,
        startHour:9, endHour:19, extra:i===0 },
    });
  }
  await call('/batch');
  assert.equal((await call('/status')).deliveries.length,0);
  for (const [time, titles] of [
    ['10:38',['Mittagsmenü 1+1 Pizza']],
    ['11:08',['Mittagsmenü 1+1 Pizza', '1+1 Burger']],
    ['17:08',['Mittagsmenü 1+1 Pizza', '1+1 Burger','1+1 Sushi']],
  ]) {
    const at = winter('2026-12-18', time);
    await call('/fixture', { now:at, source:adaptiveSource(at,titles) });
    await call('/batch');
  }
  const log = await call('/campaignLog');
  assert.deepEqual(log.map(c => c.type), ['personal_tip','personal_tip','personal_alert']);
  assert.equal(log.at(-1).deal.id,'adaptive-1');
  assert.equal(log.at(-1).installation,device(700).body.appDeviceId);
});

// A coupon page may list several different offers from one merchant. Keep
// the same URL on all rows, even when only a repost is left in the feed.
function couponSource(at, offers) {
  const raw = adaptiveSource(at, offers.map(o => o.title));
  raw.feed.deals = raw.feed.deals.map((d, i) => ({ ...d, brand: 'Pizzeria Wien', ...offers[i] }));
  return raw;
}
const pizza = { id: 'pizza-original', title: '1+1 Pizza gratis' };
const repost = { id: 'a-pizza-repost', title: '1+1   PIZZA gratis', brand: 'PIZZERIA  Wien' };
const pasta = { id: 'pasta-coupon', title: '1+1 Pasta gratis' };
const sushi = { id: 'sushi-coupon', title: '1+1 Sushi gratis' };
const dailyChoice = at => ({ policyVersion: 5, revision: at, marketingConsentAt: at - 1000 });

test('a shared weekly offer is replaced only for the installation that saw it earlier', async t => {
  const call = await runtime(t, digestFlags);
  const first = editorialSource(monday);
  const weekly = first.feed.deals.find(d => d.id === weeklyId);
  const previous = { ...weekly, id: 'monday-pasta' };
  await call('/fixture', { now: monday, source: couponSource(monday, [previous]) });
  await registerEditorial(call, 1, 'fcm', 'free', false, dailyChoice(monday));
  await call('/batch');
  await call('/legacyHistory');
  const next = monday + 86400000;
  const raw = editorialSource(next);
  raw.feed.deals.push(previous);
  await call('/fixture', { now: next, source: raw });
  for (const n of [1, 2]) await registerEditorial(call, n, 'fcm', 'free', false, { revision: next });
  await call('/batch');
  const log = await call('/campaignLog');
  assert.equal(log.length, 3);
  assert.equal(log[0].deal.id, previous.id);
  const tips = log.filter(c => c.day === '2026-12-15');
  assert.equal(tips.find(c => c.installation === device(2).body.appDeviceId).deal.id, weeklyId);
  const alternate = tips.find(c => c.installation === device(1).body.appDeviceId);
  assert.ok(![previous.id, weeklyId, raw.featured.dealId].includes(alternate.deal.id));
});

test('an optional extra cannot resend an alias, but a distinct fresh offer may still use the slot', async t => {
  const call = await runtime(t, digestFlags);
  await call('/fixture', { now: monday, source: couponSource(monday, [pizza]) });
  await registerEditorial(call, 1, 'apns', 'pro', false, { ...dailyChoice(monday),
    personalAlerts: { ...foodPrefs, freeOnly: false, places: [], consentAt: monday - 1000, extra: true } });
  await call('/batch');
  for (const [minutes, offer] of [[30, { ...repost, title: '🍕 1 + 1 Pizza gratis!' }], [45, sushi]]) {
    const at = monday + minutes * 60000;
    await call('/fixture', { now: at, source: couponSource(at, [offer]) });
    await Promise.all([call('/batch'), call('/batch')]);
  }
  assert.deepEqual((await call('/campaignLog')).map(c => [c.type, c.deal.id]),
    [['personal_tip', pizza.id], ['personal_alert', sushi.id]]);
});

test('a repost after a different day and a profile change yields a fresh coupon from the same page', async t => {
  const call = await runtime(t, digestFlags);
  const pair = ['apns', 'fcm'];
  for (const [offset, offers] of [[0, [pizza]], [1, [pasta]], [2, [repost, sushi]], [3, [repost]], [8, [repost]]]) {
    const at = monday + offset * 86400000;
    await call('/fixture', { now: at, source: couponSource(at, offers) });
    for (const [i, provider] of pair.entries()) {
      if (offset === 0) await registerEditorial(call, i + 1, provider, 'free', false, dailyChoice(at));
      if (offset === 2) await registerEditorial(call, i + 1, provider, 'pro', false, {
        ...dailyChoice(at), personalAlerts: { ...foodPrefs, freeOnly: false, places: [], consentAt: at - 1000 },
      });
    }
    await Promise.all([call('/batch'), call('/batch')]);
    await call('/resetMemory');
  }
  const log = await call('/campaignLog');
  for (const i of [1, 2]) {
    const sends = log.filter(c => c.installation === device(i).body.appDeviceId);
    assert.deepEqual(sends.map(c => [c.day, c.deal.id]), [
      ['2026-12-14', pizza.id], ['2026-12-15', pasta.id],
      ['2026-12-16', sushi.id], ['2026-12-22', repost.id],
    ]);
  }
});

test('same-day re-registrations close ordinary slots so the first page cannot stall later timed tips', async t => {
  const call = await runtime(t, { ...digestFlags, TEST_CLOCK: '1' });
  const raw = couponSource(monday, [pizza, pasta]);
  const install = async (n, initial) => {
    const provider = n % 2 ? 'fcm' : 'apns';
    const token = provider === 'apns' ? device(n).body.token : ('fcm-same-day-' + n + '-').repeat(4);
    await registerEditorial(call, initial ? n : n + 100, provider, 'free', false, {
      ...dailyChoice(monday + (initial ? 0 : 1000)), token,
    });
  };
  await call('/fixture', { now: monday, source: raw });
  for (let n = 1; n <= 20; n++) await install(n, true);
  await call('/batch');
  assert.equal((await call('/campaignLog')).length, 20);
  await call('/fixture', { now: monday + 1000, source: raw });
  for (let n = 1; n <= 20; n++) await install(n, false);
  await call('/fireAlarm');
  await call('/fixture', { now: monday + 2000, source: raw });
  await call('/fireAlarm');
  assert.equal(await call('/scheduledAt'), null);
  assert.equal((await call('/status')).deliveries.find(d => d.state === 'repeat_suppressed')?.count, 20);
  assert.equal((await call('/campaignLog')).length, 20);
});

test('same token changing installation then rotating holds an uncertain send without blocking other devices', async t => {
  const call = await runtime(t, digestFlags);
  const pair = ['apns', 'fcm'];
  const forToken = (provider, n) => provider === 'apns' ? device(n).body.token : ('fcm-weekly-' + n + '-').repeat(4);
  for (const day of [0, 1, 2]) {
    const at = monday + day * 86400000;
    const offer = day === 2 ? { ...pizza, title: 'Pizza Margherita 1+1 gratis' } : pizza;
    await call('/fixture', { now: at, source: couponSource(at, [offer]), unknown: day === 0 });
    for (const [i, provider] of pair.entries()) {
      const n = day === 0 ? i + 1 : i + 3;
      await registerEditorial(call, n, provider, 'free', false, {
        ...dailyChoice(at), token: forToken(provider, day === 2 ? 11 : 10),
      });
      if (day === 1) await registerEditorial(call, i + 5, provider, 'free', false, dailyChoice(at));
    }
    await call('/batch');
    await call('/resetMemory');
  }
  const log = await call('/campaignLog');
  assert.deepEqual(log.map(c => c.installation).sort(), [1, 2, 5, 6].map(n => device(n).body.appDeviceId));
  assert.deepEqual(log.map(c => c.day), ['2026-12-14', '2026-12-14', '2026-12-15', '2026-12-15']);
});

test('a digest lists each offer once and its secondary item cannot reappear in a later daily tip', async t => {
  const call = await runtime(t, digestFlags);
  const evening = monday + 2 * 86400000 + 9 * 3600000;
  await call('/fixture', { now: evening, source: couponSource(evening, [pasta, pizza, repost, sushi]) });
  for (const [i, provider] of ['apns', 'fcm'].entries()) {
    await registerEditorial(call, i + 1, provider, 'free', false, {
      revision: evening, policyVersion: 3, marketingConsentVersion: 2,
    });
  }
  await call('/batch');
  const digests = await call('/campaignLog');
  assert.equal(digests.length, 2);
  for (const c of digests) {
    assert.equal(c.type, 'discovery_digest');
    assert.equal(c.deal.id, pasta.id);
    assert.equal(c.deals[1].id, pizza.id);
    assert.ok(c.deals.every(d => d.id !== repost.id));
  }
  await call('/resetMemory');
  const morning = monday + 3 * 86400000;
  await call('/fixture', { now: morning, source: couponSource(morning, [repost]) });
  for (const [i, provider] of ['apns', 'fcm'].entries()) {
    await registerEditorial(call, i + 1, provider, 'free', false, dailyChoice(morning));
  }
  await call('/batch');
  assert.equal((await call('/campaignLog')).length, 2);
});

// A frozen subset of the published card keeps the test independent of feed rotation.
const nyeAt = hhmm => winter('2026-12-31', hhmm);
const nyeCard = {
  id: 'instagram-ai-b0aed63a60c8', brand: 'Silvesterpfad', title: 'Gratis zum Wiener Silvesterpfad am 31. Dezember',
  description: 'Freier Eintritt an acht Orten in der Wiener Innenstadt und im Prater. Das Programm beginnt am 31.12.2026 um 14 Uhr und endet am 1.1.2027 um 2 Uhr früh. Ab 14 Uhr kannst du am Graben gratis Walzer lernen. Am Riesenradplatz beginnt das Bühnenprogramm um 18 Uhr, am Rathausplatz um 22 Uhr. Speisen und Getränke kosten extra.',
  url: 'https://www.instagram.com/reel/DhfSwWURhEq/', category: 'events', type: 'gratis',
  validOn: '2026-12-31', validUntil: '2026-12-31', expires: '2026-12-31T23:59:59.999Z',
  expiryDisplayText: '2026-12-31T00:00:00.000Z', expiryKind: 'single', dateConfidence: 'high',
  pipelineLifecycle: { manualDecision: 'approved', stage: 'published', publishedAt: '2026-12-29T23:20:23.000Z' },
};
const nyeSource = (deals = [nyeCard], dealId = null) => ({
  feed: { lastUpdated: new Date(nyeAt('08:00')).toISOString(), deals },
  state: { ok: true, overrides: [] }, featured: { date: '2026-12-31', dealId },
});

test('Silvester 2026: adaptive APNs and FCM share the normal day claim across alarms, races and uncertain results', async t => {
  const call = await runtime(t, { ...digestFlags, TEST_CLOCK: '1' });
  const raw = nyeSource();
  const clock = (at, result = {}) => call('/fixture', { now: at, source: raw, ...result });
  await clock(nyeAt('08:38'));
  await timedPair(call, nyeAt('08:38'));
  for (const hhmm of ['08:38', '09:00', '10:29']) {
    await clock(nyeAt(hhmm));
    await call('/batch');
    assert.deepEqual((await call('/status')).silvester2026.deliveries, []);
  }
  for (const [i, hhmm] of ['10:38', '10:53', '11:08', '11:23'].entries()) {
    const at = nyeAt(hhmm);
    const outcome = i === 1 ? { unknown: true } : i === 2 ? { result: { ok: false, status: 503 } } : {};
    await clock(at, outcome);
    if (i) await registerEditorial(call, 601 + i, i % 2 ? 'fcm' : 'apns', 'free', false,
      { ...dailyChoice(at), adaptiveTiming: true });
    await call('/tick', {});
    assert.equal(await call('/scheduledAt'), at + 1);
    await clock(at + 1, outcome);
    await call('/fireAlarm');
    await Promise.all([call('/batch'), call('/batch')]);
    const log = await call('/campaignLog');
    assert.equal(log.length, 2 + i);
    assert.ok(log.every(c => c.kind === 'silvester_2026' && c.type === 'daily_tip' && c.deal.id === nyeCard.id));
    assert.equal(log.at(-1).expires, nyeAt(i < 2 ? '11:00' : '11:30'));
    await call('/resetMemory');
  }
  await clock(nyeAt('11:30'));
  await registerEditorial(call, 605, 'apns', 'free', false, { ...dailyChoice(nyeAt('11:30')), adaptiveTiming: true });
  await call('/batch');
  await clock(nyeAt('16:38'));
  await call('/batch');
  const log = await call('/campaignLog');
  assert.deepEqual(log.map(c => c.installation).sort(), [600,601,602,603,604].map(n => device(n).body.appDeviceId));
  const status = (await call('/status')).silvester2026;
  assert.deepEqual(status.deliveries.sort((a,b) => a.state.localeCompare(b.state)), [
    { state: 'accepted', count: 3, status: 200 }, { state: 'rejected', count: 1, status: 503 },
    { state: 'unknown', count: 1, status: 0 },
  ]);
  assert.doesNotMatch(JSON.stringify(status), /runtime-device|tokenHash|fcm-editorial-token|appDeviceId/i);
});

test('Silvester 2026: v5 fixed mornings, Pro choice, trial meal, personal filters and v4 stay distinct', async t => {
  const call = await runtime(t, digestFlags);
  const at = nyeAt('09:00');
  const raw = editorialSource(at);
  raw.feed.deals.push(nyeCard, { ...trialMeal, validFrom: '2026-12-30', validUntil: '2026-12-31',
    pipelineLifecycle: { ...nyeCard.pipelineLifecycle, publishedAt: new Date(at - 60000).toISOString() } });
  await call('/fixture', { now: at, source: raw });
  const fixed = dailyChoice(at);
  const adaptive = { ...fixed, adaptiveTiming: true };
  const opted = await registerEditorial(call, 1, 'fcm', 'free', false, fixed);
  const pro = await registerEditorial(call, 2, 'apns', 'pro', true, adaptive);
  const trial = await registerEditorial(call, 3, 'fcm', 'plus', true, { ...adaptive, trialStartedAt: at - 60000 });
  const profile = await registerEditorial(call, 4, 'apns', 'pro', false, { ...adaptive,
    personalAlerts: { ...preferences, consentAt: at - 1000, places: [], categories: ['travel'], extra: true } });
  const legacy = await registerEditorial(call, 5, 'fcm', 'free', false, { ...fixed, policyVersion: 4 });
  await registerEditorial(call, 6, 'apns', 'free', false, { ...adaptive, marketingEnabled: false });
  await registerEditorial(call, 7, 'apns', 'free', false, { ...adaptive, pushEnvironment: 'sandbox' });
  const normal = (await call('/preview')).dailyTips.free;
  await call('/batch');
  const fixedTip = (await call('/campaignLog')).find(c => c.installation === opted);
  assert.equal(fixedTip.kind, 'silvester_2026');
  assert.equal(fixedTip.type, 'daily_tip');
  assert.equal(fixedTip.deal.id, nyeCard.id);
  assert.equal(fixedTip.expires, nyeAt('10:00'));
  for (const hhmm of ['10:38', '11:23']) {
    await call('/fixture', { now: nyeAt(hhmm), source: raw });
    await call('/batch');
  }
  const log = await call('/campaignLog');
  assert.deepEqual(log.map(c => c.installation).sort(), [opted, pro, trial, legacy].sort());
  assert.equal(log.find(c => c.installation === pro).deal.id, raw.featured.dealId);
  assert.equal(log.find(c => c.installation === trial).kind, 'first_meal');
  assert.ok(!log.some(c => c.installation === profile));
  assert.equal(log.find(c => c.installation === legacy).deal.id, normal.dealIds[0]);
  assert.deepEqual((await call('/status')).silvester2026.deliveries, [{ state: 'accepted', count: 1, status: 200 }]);
});

test('Silvester 2026: recheck locks, source freshness and moderation on each tick, then respect revocation', async t => {
  const call = await runtime(t, digestFlags);
  await call('/fixture', { now: nyeAt('10:38'), source: nyeSource() });
  await timedPair(call, nyeAt('10:38'));
  for (const [hhmm, raw] of [
    ['10:38', nyeSource([nyeCard], nyeCard.id)],
    ['10:53', { ...nyeSource(), feed: { deals: [nyeCard], lastUpdated: '2026-12-28T07:00:00Z' } }],
    ['11:08', { ...nyeSource(), state: { ok: true, overrides: [{ dealId: nyeCard.id, hidden: true }] } }],
  ]) {
    await call('/fixture', { now: nyeAt(hhmm), source: raw });
    await call('/batch');
    assert.deepEqual((await call('/status')).silvester2026.deliveries, []);
  }
  const at = nyeAt('11:23');
  await call('/fixture', { now: at, source: nyeSource() });
  await registerEditorial(call, 601, 'fcm', 'free', false, { ...dailyChoice(at), adaptiveTiming: true, marketingEnabled: false });
  await call('/batch');
  assert.deepEqual(await call('/sent'), [{ id: device(600).body.appDeviceId, day: '2026-12-31' }]);
});
