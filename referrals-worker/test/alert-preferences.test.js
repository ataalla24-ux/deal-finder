import test from 'node:test';
import assert from 'node:assert/strict';
import { PUSH_APP_ID, campaignMessage, normalizePushRegistration, pushAudience } from '../src/daily-push-policy.js';
import { acceptsPersonal } from '../src/alert-preferences.js';

const now = Date.parse('2026-12-16T08:13:00Z');
const profile = {
  version: 1, id: '95530e99-53dd-4a43-8b9b-99d9897c7698', categories: ['events', 'food'],
  places: [{ lat: 48.214, lon: 16.362 }], radiusMeters: 500,
  extra: false, freeOnly: true, startHour: 10, endHour: 18, consentAt: now - 1000,
};
const flags = { MARKETING_PUSH_ENABLED: '1', DAILY_PUSH_ENABLED: '1', DIGEST_PUSH_ENABLED: '1' };
const base = { packageName: PUSH_APP_ID, token: 'offline-fcm-token-'.repeat(3), appDeviceId: 'v5-test-installation',
  policyVersion: 5, subscriptionPlan: 'plus', notificationsEnabled: true, pushEnvironment: 'production',
  revision: now, marketingEnabled: true, marketingConsentAt: now, marketingConsentVersion: 3, personalAlerts: profile };
const register = edits => normalizePushRegistration({ ...base, ...edits }, 'fcm', now);

test('v5 only keeps location and interest data for explicit daily Pro consent, no duplicate daily campaign', () => {
  for (const subscriptionPlan of ['pro', 'plus']) {
    const d = register({ subscriptionPlan });
    assert.deepEqual(d.personalAlerts, profile);
    for (let hour=0;hour<24;hour++) assert.equal(acceptsPersonal(d, hour, now), hour >= 10 && hour < 18);
    assert.equal(pushAudience(d, flags, now), null);
    assert.equal(pushAudience(d, flags, now + 9 * 3600000), null);
    assert.equal(pushAudience(d, { ...flags, MARKETING_PUSH_ENABLED: '0' }, now), null);
  }
  for (const edit of [{ subscriptionPlan: 'free' }, { subscriptionPlan: 'unknown' }, { policyVersion: 4 },
    { marketingEnabled: false }, { marketingConsentVersion: 2 }, { marketingConsentAt: 0 }, { marketingConsentAt: now + 600000 }]) {
    const d = register(edit);
    assert.equal(d.personalAlerts, undefined);
    assert.equal(acceptsPersonal(d, 12, now), false);
  }
  const free = register({ subscriptionPlan: 'free', highlightDistrict: 22 });
  assert.equal(free.highlightDistrict, 22);
  assert.equal(pushAudience(free, flags, now), 'daily_tip');
  assert.equal(pushAudience(free, flags, now + 3600000), null);
  for (const x of [0, -1, 24, 1.5, '1']) assert.equal(register({ personalAlerts: null, highlightDistrict:x }).highlightDistrict, undefined);
  const old = register({ marketingConsentVersion: 2 });
  assert.equal(pushAudience(old, flags, now + 9 * 3600000), 'discovery_digest');
});

test('reject invalid profiles rather than broadening a filter or accepting precise locations', () => {
  for (const edit of [{version: 0}, {id:'x'}, {id: 5}, {consentAt:0}, {consentAt:now + 310000},
    {categories: []}, {categories:['food','food']}, {categories:['other']}, {radiusMeters:1000000},
    {extra:'true'}, {freeOnly:1}, {startHour:8}, {startHour:18}, {endHour:10}, {endHour:22},
    {places:null}, {places:[null]}, {places:[{lat:48.2141,lon:16.362}]}, {places:[{lat:48.211,lon:16.362}]},
    {places:[...profile.places,...profile.places]}, {places:[1,2,3,4]}]) {
    const d = register({personalAlerts:{...profile,...edit}});
    assert.equal(d.enabled, false, JSON.stringify(edit));
    assert.equal(d.personalAlerts, undefined);
  }
  const d = register({personalAlerts:{...profile, home:'private', places:[{...profile.places[0],label:'private'}]}});
  assert.deepEqual(d.personalAlerts, profile);
  assert.equal(JSON.stringify(d).includes('private'), false);
});

test('localized marketing copy preserves offer and omits personal settings, exact location and unsupported proximity', () => {
  const d = { title:'Eintritt frei um 19 Uhr', brand:'Musikverein' };
  const c = { profileId:profile.id, deal:d, category:'events', type:'personal_tip' };
  assert.deepEqual(campaignMessage(c), {title:'Dein Event-Tipp', body:'Heute: Eintritt frei um 19 Uhr · Musikverein'});
  assert.match(campaignMessage({...c, nearby:true},'en').title,/nearby/i);
  assert.doesNotMatch(JSON.stringify(campaignMessage(c,'en')),/Nearby|48\.214|95530e99|16\.362/);
  for (const language of ['de', 'en']) for (const nearby of [false,true]) for (const category of ['events','food']) {
    assert.ok(campaignMessage({...c, nearby, category},language).title.length <= 22);
  }
  assert.equal(campaignMessage({kind:'highlight', type:'daily_tip',deal:d}).title, 'Dein Wien-Highlight');
});

test('APNs simulator tokens can exceed 32 bytes without admitting them to production', () => {
  const now = Date.now();
  const body = { appDeviceId: 'test-ios-simulator-only', token: 'A0'.repeat(80),
    bundleId: 'com.stefanataalla.freefinderwien', policyVersion: 5, revision: now,
    pushEnvironment: 'sandbox', subscriptionPlan: 'pro', notificationsEnabled: true };
  const entry = normalizePushRegistration(body, 'apns', now);
  assert.equal(entry.token, body.token.toLowerCase());
  assert.equal(entry.environment, 'sandbox');
  assert.throws(() => normalizePushRegistration({ ...body, pushEnvironment: 'production' }, 'apns', now));
  for (const token of ['ab'.repeat(31), '9'.repeat(159), 'a0'.repeat(129), 'gg'.repeat(80)]) {
    assert.throws(() => normalizePushRegistration({ ...body, token }, 'apns', now));
  }
});

test('trial hint is scoped to the first 24 hours of policy 5 daily consent on Pro or Plus', () => {
  const hint = { trialStartedAt: now - 1000 };
  for (const subscriptionPlan of ['plus', 'pro']) {
    const d = register({ ...hint, subscriptionPlan });
    assert.equal(d.trialUntil, hint.trialStartedAt + 86400000);
    assert.deepEqual(d.personalAlerts, profile);
    assert.equal(d.trialStartedAt, undefined);
    const ordinary = register({ ...hint, subscriptionPlan, personalAlerts: undefined, highlightDistrict: 6 });
    assert.equal(ordinary.highlightDistrict, 6);
    assert.equal(ordinary.trialUntil, d.trialUntil);
    assert.equal(register({ ...hint, trialStartedAt: now - 86400000 + 1 }).trialUntil, now + 1);
  }
  for (const change of [{ subscriptionPlan: 'free' }, { subscriptionPlan: 'unknown' }, { policyVersion: 4 },
    { marketingEnabled: false }, { marketingConsentVersion: 2 }, { marketingConsentAt: 0 },
    { pushEnvironment: 'development' }, { personalAlerts: { ...profile, places: 'unsupported' } },
    { revision: now - 3000 }]) {
    assert.equal(register({ ...hint, ...change }).trialUntil, undefined);
  }
  for (const trialStartedAt of [undefined, null, now + 1, now - 86400000, -1, 0, NaN, 1.1, String(now), Infinity, true])
    assert.deepEqual(register({ trialStartedAt }), register({}));
});

test('first meal message gives the actual offer without trial, billing or location data', () => {
  const c = { kind: 'first_meal', type: 'personal_tip', profileId: profile.id,
    deal: { title: '1+1 Pizza', brand: 'Pizzeria' } };
  assert.deepEqual(campaignMessage(c), { title: 'Dein Essenstipp', body: 'Heute: 1+1 Pizza · Pizzeria' });
  assert.equal(campaignMessage({ ...c, nearby: true }, 'en').title, 'Food nearby');
  for (const locale of ['de', 'en']) assert.doesNotMatch(JSON.stringify(campaignMessage(c, locale)),
    /trial|abo|pro( |be)|nearby|48\.214|95530e99/i);
});
