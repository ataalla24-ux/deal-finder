import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions, Log, LogLevel } from 'miniflare';
import { Webhook } from 'svix';
import { scheduledAccountEmail } from '../src/account-email-campaigns.js';
import { bundledEmail } from './bundled-email.js';
import { bundledAuth } from './bundled-auth.js';

const accountId = '4066b3a2-ea02-480e-b846-532b57f118aa';
const secret = 'whsec_' + Buffer.from('fixture-signing-key-not-a-real-secret').toString('base64');
const providerId = 'fb0221f9-c30e-47e1-8b77-2ebc55b0040d';
const account = { id: accountId, recoverable: true, email: 'fixture@example.test', rewards: [],
  preferences: { dealEmails: true, weeklyEmails: false, rewardEmails: false }, consentEvents: [] };
const env = { ACCOUNT_EMAIL_ENABLED: '1', ACCOUNT_EMAIL_TRANSPORT_ENABLED: '1', ACCOUNT_EMAIL_QA_ENABLED: '1',
  RESEND_API_KEY: 're_fixture_only_not_a_real_key', RESEND_WEBHOOK_SECRET: secret, MERCHANT_PROMO_ADMIN_SECRET: 'fixture-admin' };
const content = { subject: 'Neue Deals', text: 'Aktuelle Angebote findest du in der App.' };

async function runtime(t, bindings = {}) {
  const sent = []; let providerStatus = 200;
  const mf = new Miniflare(convertV4MiniflareOptions({ compatibilityDate: '2025-12-01',
    log: new Log(LogLevel.NONE), bindings: { ...env, ...bindings },
    modules: [{ type: 'ESModule', path: 'runtime.js', contents: `
      import { accountEmailLedger, handleAccountEmail } from './src/account-email.js';
      import { ReferralMonthsLedger } from './src/referral-months.js';
      export class Ledger extends accountEmailLedger(ReferralMonthsLedger) {
        emailNow() { if (this.clock) return this.clock; return this.env.TEST_NOW ? Number(this.env.TEST_NOW) : Date.now(); }
        emailTransport(delivery) { return super.emailTransport({...delivery, createdAt:Date.now()}); }
        async perform(action, body) {
          if (action === 'clock') { this.clock = body.at; return {ok:true}; }
          if (action === 'seed') { await this.storage.put(body); return {ok:true}; }
          if (action === 'rows') return Object.fromEntries(await this.storage.list());
          if (action === 'send') return this.sendAccountEmail(body.accountId, body.logicalId, body.preference, body.content);
          if (action === 'clear') { await this.storage.delete(body.keys); return {ok:true}; }
          if (action === 'prune') { await this.pruneAccountEmail(body.accountId,body.now); return {ok:true}; }
          return super.perform(action, body);
        }
      }
      export default { fetch(request, env) { return handleAccountEmail(request, env); } };
    ` }, await bundledEmail(), await bundledAuth(), { type: 'ESModule', path: 'src/referral-months.js',
      contents: await readFile(new URL('../src/referral-months.js', import.meta.url), 'utf8') }],
    durableObjects: { REFERRAL_MONTHS: { className: 'Ledger', useSQLite: true } },
    outboundService: async request => {
      assert.equal(request.url, 'https://api.resend.com/emails');
      assert.equal(request.headers.get('authorization'), 'Bearer ' + env.RESEND_API_KEY);
      sent.push({ body: await request.json(), id: request.headers.get('idempotency-key') });
      return Response.json({ id: providerId }, { status: providerStatus });
    },
  }));
  t.after(() => mf.dispose());
  const ns = await mf.getDurableObjectNamespace('REFERRAL_MONTHS');
  const ledger = ns.get(ns.idFromName('referral-months-v1'));
  const call = async (action, body = {}) => {
    const response = await ledger.fetch('https://internal/' + action, { method: 'POST', body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const send = (patch = {}) => call('send', { accountId, logicalId: 'deal:2026-10-13', preference: 'dealEmails', content, ...patch });
  await call('seed', { ['account:' + accountId]: account });
  return { mf, call, send, sent, failProvider: value => { providerStatus = value; } };
}

test('customer email requires all gates, current consent, live recoverable profile and exact category', async t => {
  for (const bindings of [{ ACCOUNT_EMAIL_ENABLED: '0' }, { ACCOUNT_EMAIL_TRANSPORT_ENABLED: '0' }, { RESEND_WEBHOOK_SECRET: '' }]) {
    const r = await runtime(t, bindings);
    assert.equal((await r.send()).body.state, 'disabled'); assert.equal(r.sent.length, 0);
  }
  const r = await runtime(t);
  for (const patch of [{ deletedAt: 1 }, { recoverable: false }, { email: '' }, { preferences: { dealEmails: false } }]) {
    await r.call('seed', { ['account:' + accountId]: { ...account, ...patch } });
    assert.equal((await r.send()).body.state, 'no_consent');
  }
  assert.equal((await r.send({ preference: 'bogus' })).body.state, 'invalid');
  assert.equal(r.sent.length, 0);
});

test('concurrent sends have exactly one immutable delivery and reserve provider quota first', async t => {
  const r = await runtime(t);
  const results = await Promise.all(Array.from({ length: 6 }, () => r.send()));
  assert.ok(results.every(x => x.body.state === 'accepted'));
  assert.equal(r.sent.length, 1);
  const rows = (await r.call('rows')).body;
  assert.equal(rows['mail:quota'].daily, 1); assert.equal(rows['mail:quota'].monthly, 1);
  const row = Object.entries(rows).find(([k]) => k.startsWith('mail:account:'))[1];
  assert.equal(row.state, 'accepted'); assert.equal(row.delivery, undefined);
  assert.ok(row.tokenHash); assert.equal(r.sent[0].body.subject, content.subject);
  assert.deepEqual(r.sent[0].body.to, [account.email]);
  assert.match(r.sent[0].body.text, /E-Mails abbestellen:/);
  assert.equal((await r.send({ content: { ...content, subject: 'Changed' } })).body.state, 'accepted');
  assert.equal(r.sent.length, 1);
});

test('owner-authorized launch tests are fixed-recipient, bounded to two, gated and never reenroll accounts', async t => {
  const r = await runtime(t, { TEST_NOW: String(Date.parse('2026-10-18T14:00:00Z')) });
  for (const slot of [1, 1, 2, 2]) assert.equal((await r.call('email-launch-test', { slot })).body.state, 'accepted');
  assert.equal((await r.call('email-launch-test', { slot: 3 })).body.state, 'invalid');
  assert.equal(r.sent.length, 2);
  assert.ok(r.sent.every(x => x.body.to[0] === 'freefinder.at@gmail.com' && /TEST/.test(x.body.subject)));
  assert.equal((await r.call('rows')).body['account:' + accountId].preferences.weeklyEmails, false);
  for (const patch of [{ ACCOUNT_EMAIL_QA_ENABLED: '0' }, { RESEND_WEBHOOK_SECRET: '' },
    { TEST_NOW: String(Date.parse('2026-10-20T00:00:00Z')) }]) {
    const disabled = await runtime(t, patch);
    assert.equal((await disabled.call('email-launch-test', { slot: 1 })).body.state, 'disabled');
    assert.equal(disabled.sent.length, 0);
  }
});

test('enabled delivery never enrolls users; real account choices govern each send and unsubscribe', async t => {
  const r = await runtime(t);
  await r.call('clear', { keys: ['account:' + accountId] });
  const auth = { accountId, principal: { id: accountId, email: account.email,
    providers: ['password'], authTime: Date.now() / 1000 }, trustedIP: 'consent-lifecycle' };
  const off = { rewardEmails: false, dealEmails: false, weeklyEmails: false };
  const profile = await r.call('account-profile', auth);
  assert.equal(profile.status, 200);
  assert.equal(profile.body.emailDelivery, true);
  assert.deepEqual(profile.body.preferences, off);
  for (const preference of Object.keys(off)) {
    assert.equal((await r.send({ preference, logicalId: 'before:' + preference })).body.state, 'no_consent');
  }
  for (const patch of [{ consentVersion: 0, preferences: { dealEmails: true } },
    { consentVersion: 1, preferences: { dealEmails: 'true' } }]) {
    assert.equal((await r.call('account-preferences', { ...auth, ...patch })).status, 400);
  }
  const consent = await r.call('account-preferences', { ...auth, consentVersion: 1, preferences: { dealEmails: true } });
  assert.equal(consent.status, 200);
  assert.deepEqual(consent.body.preferences, { ...off, dealEmails: true });
  for (const preference of ['rewardEmails', 'weeklyEmails']) {
    assert.equal((await r.send({ preference, logicalId: 'after:' + preference })).body.state, 'no_consent');
  }
  assert.equal((await r.send()).body.state, 'accepted');
  assert.equal(r.sent.length, 1);
  const saved = (await r.call('rows')).body['account:' + accountId];
  assert.equal(saved.consentEvents.at(-1).source, 'account');
  assert.equal(saved.consentEvents.at(-1).version, 1);
  assert.deepEqual(saved.consentEvents.at(-1).preferences, { ...off, dealEmails: true });
  const url = r.sent[0].body.headers['List-Unsubscribe'].slice(1, -1);
  assert.equal((await r.mf.dispatchFetch(url, { method: 'POST', body: 'List-Unsubscribe=One-Click' })).status, 200);
  assert.deepEqual((await r.call('account-profile', auth)).body.preferences, off);
  for (const preference of Object.keys(off)) {
    assert.equal((await r.send({ preference, logicalId: 'unsubscribed:' + preference })).body.state, 'no_consent');
  }
  assert.equal(r.sent.length, 1);
});

test('verified address replacement clears all mail consent before subsequent delivery', async t => {
  const r = await runtime(t);
  const auth = { accountId, principal: { id: accountId, email: 'replacement@example.test',
    providers: ['password'], authTime: Date.now() / 1000 }, trustedIP: 'consent-address-change' };
  const changed = await r.call('account-profile', auth);
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.body.preferences, { rewardEmails: false, dealEmails: false, weeklyEmails: false });
  assert.equal((await r.send()).body.state, 'no_consent');
  assert.equal(r.sent.length, 0);
  const consent = await r.call('account-preferences', { ...auth, consentVersion: 1, preferences: { weeklyEmails: true } });
  assert.equal(consent.status, 200);
  assert.equal((await r.send()).body.state, 'no_consent');
  assert.equal((await r.send({ preference: 'weeklyEmails', logicalId: 'new-address-weekly' })).body.state, 'accepted');
  assert.deepEqual(r.sent[0].body.to, ['replacement@example.test']);
  const saved = (await r.call('rows')).body['account:' + accountId];
  assert.equal(saved.consentEvents[0].reason, 'email_changed');
  assert.deepEqual(saved.consentEvents[0].preferences, { rewardEmails: false, dealEmails: false, weeklyEmails: false });
});

test('unknown responses and persisted pre-send attempts never replay, even with a changed body', async t => {
  const r = await runtime(t); r.failProvider(503);
  assert.equal((await r.send()).body.state, 'unknown');
  r.failProvider(200);
  assert.equal((await r.send()).body.state, 'unknown'); assert.equal(r.sent.length, 1);
  const rows = (await r.call('rows')).body;
  const [key, row] = Object.entries(rows).find(([k]) => k.startsWith('mail:account:'));
  await r.call('seed', { [key]: { ...row, state: 'attempting', result: undefined } });
  assert.equal((await r.send()).body.state, 'attempting'); assert.equal(r.sent.length, 1);
});

test('daily and monthly safety quotas fail closed without attempting delivery', async t => {
  const r = await runtime(t); const day = new Date().toISOString().slice(0, 10), month = day.slice(0, 7);
  for (const counts of [{ daily: 90, monthly: 90 }, { daily: 1, monthly: 2700 }]) {
    await r.call('seed', { 'mail:quota': { day, month, ...counts } });
    assert.equal((await r.send()).body.state, 'quota');
  }
  assert.equal(r.sent.length, 0);
});

test('unsubscribe GET is inert, POST disables all email choices, repeats are private and no login is needed', async t => {
  const r = await runtime(t); await r.send();
  const url = r.sent[0].body.headers['List-Unsubscribe'].slice(1, -1);
  assert.equal((await r.mf.dispatchFetch(url)).status, 200);
  assert.equal((await r.call('rows')).body['account:' + accountId].preferences.dealEmails, true);
  for (let i = 0; i < 2; i++) assert.equal((await r.mf.dispatchFetch(url, { method: 'POST', body: 'List-Unsubscribe=One-Click' })).status, 200);
  const updated = (await r.call('rows')).body['account:' + accountId];
  assert.deepEqual(updated.preferences, { dealEmails: false, weeklyEmails: false, rewardEmails: false });
  assert.equal((await r.send({ logicalId: 'next' })).body.state, 'no_consent'); assert.equal(r.sent.length, 1);
  assert.equal((await r.mf.dispatchFetch('https://fixture/api/email/unsubscribe?token=' + 'a'.repeat(64), { method: 'POST' })).status, 200);
  assert.equal((await r.mf.dispatchFetch(url + '&token=' + 'a'.repeat(64), { method: 'POST' })).status, 400);
});

test('old email unsubscribe cannot disable a newly verified address', async t => {
  const r = await runtime(t); await r.send();
  const url = r.sent[0].body.headers['List-Unsubscribe'].slice(1, -1);
  await r.call('seed', { ['account:' + accountId]: { ...account, email: 'new@example.test' } });
  await r.mf.dispatchFetch(url, { method: 'POST' });
  assert.equal((await r.call('rows')).body['account:' + accountId].preferences.dealEmails, true);
});

async function webhook(r, type, { age = 0, tamper = false, id = providerId, unsigned = false } = {}) {
  const payload = JSON.stringify({ type, data: { email_id: id, to: ['private@example.test'], subject: 'private' } });
  const timestamp = new Date(Date.now() - age), msgId = 'msg_fixture';
  const headers = unsigned ? {} : { 'svix-id': msgId, 'svix-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
    'svix-signature': new Webhook(secret).sign(msgId, timestamp, payload) };
  return r.mf.dispatchFetch('https://fixture/api/email/resend-webhook', { method: 'POST', headers, body: payload + (tamper ? ' ' : '') });
}

test('signed events work in Workers; invalid, altered and stale signatures cannot update delivery', async t => {
  const r = await runtime(t); await r.send();
  for (const options of [{ unsigned: true }, { age: 600000 }, { tamper: true }]) {
    assert.equal((await webhook(r, 'email.delivered', options)).status, 400);
  }
  assert.equal((await webhook(r, 'email.delivered')).status, 200);
  let rows = (await r.call('rows')).body;
  assert.equal(Object.entries(rows).find(([k]) => k.startsWith('mail:account:'))[1].delivered, true);
  assert.equal((await webhook(r, 'email.complained')).status, 200);
  assert.equal((await webhook(r, 'email.complained')).status, 200);
  assert.equal((await webhook(r, 'email.delivered')).status, 200);
  rows = (await r.call('rows')).body;
  assert.equal(Object.entries(rows).find(([k]) => k.startsWith('mail:account:'))[1].state, 'complained');
  assert.equal((await r.send({ logicalId: 'next' })).body.state, 'suppressed');
  assert.equal(JSON.stringify(rows).includes('private@example.test'), false);
  assert.equal(r.sent.length, 1);
});

test('account deletion removes message, recipient, provider and unsubscribe records and is retryable', async t => {
  const r = await runtime(t); await r.send();
  const deletion = { accountId, principal: { id: accountId, authTime: Date.now() / 1000 }, trustedIP: 'fixture' };
  for (let i = 0; i < 2; i++) assert.equal((await r.call('account-delete', deletion)).body.ok, true);
  const rows = (await r.call('rows')).body;
  assert.equal(JSON.stringify(rows).includes(account.email), false);
  assert.equal(Object.keys(rows).filter(x => /^mail:(account|provider|token):/.test(x)).length, 0);
  assert.equal((await r.send({ logicalId: 'after-delete' })).body.state, 'no_consent');
});

test('fixed owner-only test requires admin and independent gate; at most one message even concurrently', async t => {
  const r = await runtime(t, { ACCOUNT_EMAIL_ENABLED: '0' });
  const url = 'https://fixture/api/email/admin/owner-test', headers = { authorization: 'Bearer fixture-admin' };
  assert.equal((await r.mf.dispatchFetch(url, { method: 'POST' })).status, 401);
  assert.equal((await r.mf.dispatchFetch(url + '?to=evil@example.test', { method: 'POST', headers })).status, 400);
  assert.equal((await r.mf.dispatchFetch(url, { method: 'POST', headers, body: '{}' })).status, 400);
  const results = await Promise.all(Array.from({ length: 4 }, () => r.mf.dispatchFetch(url, { method: 'POST', headers })));
  assert.ok(results.every(x => x.status === 200)); assert.equal(r.sent.length, 1);
  assert.deepEqual(r.sent[0].body.to, ['freefinder.at@gmail.com']);
  assert.equal(r.sent[0].body.from, 'FreeFinder <hallo@freefinder.at>');
  assert.match(r.sent[0].body.subject, /einmaliger E-Mail-Zustelltest/);
  assert.equal((await (await r.mf.dispatchFetch(url, { headers })).json()).state, 'accepted');
  const off = await runtime(t, { ACCOUNT_EMAIL_QA_ENABLED: '0' });
  assert.equal((await off.mf.dispatchFetch(url, { method: 'POST', headers })).status, 503); assert.equal(off.sent.length, 0);
});

test('email export excludes tokens/content; aged receipts retain working opt-out and duplicate protection', async t => {
  const r = await runtime(t); await r.send();
  const url = r.sent[0].body.headers['List-Unsubscribe'].slice(1, -1);
  const auth = { accountId, principal: { id: accountId, authTime: Date.now() / 1000 }, trustedIP: 'fixture' };
  const exported = (await r.call('account-export', auth)).body;
  assert.equal(exported.emailHistory.length, 1);
  assert.equal(exported.emailHistory[0].preference, 'dealEmails');
  assert.equal(JSON.stringify(exported).includes(new URL(url).searchParams.get('token')), false);
  assert.equal(JSON.stringify(exported).includes('tokenHash'), false);
  await r.call('prune', { accountId, now: Date.now() + 91 * 86400000 });
  assert.equal((await r.send()).body.state, 'retained_dedupe'); assert.equal(r.sent.length, 1);
  await r.mf.dispatchFetch(url, { method: 'POST' });
  assert.equal((await r.call('rows')).body['account:' + accountId].preferences.dealEmails, false);
  await r.call('account-delete', auth);
  assert.equal(Object.keys((await r.call('rows')).body).filter(k => k.startsWith('mail:token:')).length, 0);
});

test('bounded schedule sends fresh opted-in digest once, while stale or wrong-category jobs never send', async t => {
  const now = Date.parse('2026-10-14T16:05:00Z');
  const r = await runtime(t, { TEST_NOW: String(now) });
  const digest = { createdAt: now, day: '2026-10-14', type: 'discovery_digest',
    preference: 'dealEmails', logicalId: 'digest:discovery_digest:2026-10-14', content };
  for (const patch of [{ createdAt: now - 300001 }, { day: '2026-10-11' }, { preference: 'weeklyEmails' }]) {
    await r.call('email-tick', { digest: { ...digest, ...patch } });
  }
  assert.equal(r.sent.length, 0);
  await r.call('email-tick', { digest });
  for (let i = 0; i < 3; i++) await r.call('email-tick', { digest });
  assert.equal(r.sent.length, 1);
  const deleted = await runtime(t, { TEST_NOW: String(now) });
  await deleted.call('seed', { ['account:' + accountId]: { ...account, deletedAt: now - 1 } });
  await deleted.call('email-tick', { digest }); assert.equal(deleted.sent.length, 0);
});

test('multiple earned reward notices progress past previously sent rewards without revealing a friend', async t => {
  const now = Date.parse('2026-10-14T10:05:00Z');
  const r = await runtime(t, { TEST_NOW: String(now), REFERRAL_MONTHS_ENABLED: '1' });
  const reward = { id: 'f6fdbd3a-ae10-45c2-b894-ef43da3a3f22', state: 'earned', months: 1,
    createdAt: now - 1000, sourceEvidence: { version: 1, accountId: 'private-friend' } };
  await r.call('seed', { ['account:' + accountId]: { ...account,
    preferences: { rewardEmails: true }, rewards: [reward, { ...reward, id: '5f4982f3-8860-4674-8a6e-b5646e247290' }] } });
  for (let i = 0; i < 6; i++) await r.call('email-tick', {});
  assert.equal(r.sent.length, 2);
  assert.equal(JSON.stringify(r.sent).includes('private-friend'), false);
});

test('four digest runs reach 25 and 90/91 distinct accounts with a persistent quota stop', async t => {
  const start = Date.parse('2026-10-14T16:05:00Z');
  const deal = { id: 'example-pizza', title: '1+1 Pizza gratis', brand: 'Pizzeria', dateConfidence: 'high',
    expiryKind: 'range', validFrom: '2026-10-01', validUntil: '2026-10-31',
    pipelineLifecycle: { manualDecision: 'approved', publishedAt: '2026-10-12T10:00:00Z' } };
  let at;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === 'https://freefinder.at/deals.json') return Response.json({lastUpdated:new Date(at).toISOString(),deals:[deal]});
    assert.ok(url.endsWith('/api/deals/state'));
    return Response.json({ok:true,overrides:[]});
  });
  for (const count of [25,91]) {
    const r = await runtime(t, {TEST_NOW:String(start)});
    const records = {'mail:cursor':'account:zzzzz'};
    for (let i = 1; i < count; i++) {
      const id = crypto.randomUUID();
      records['account:'+id] = {...account,id,email:'user'+i+'@example.test'};
    }
    await r.call('seed', records);
    const namespace = await r.mf.getDurableObjectNamespace('REFERRAL_MONTHS');
    for (let tick = 0; tick <= 4; tick++) {
      at = start + tick * 900000;
      await r.call('clock',{at});
      await scheduledAccountEmail({...env,REFERRAL_MONTHS:namespace},at);
      assert.equal(r.sent.length,Math.min(count,90,30*(tick+1)));
    }
    assert.equal(new Set(r.sent.map(s=>s.body.to[0])).size,Math.min(count,90));
    const rows = (await r.call('rows')).body;
    assert.equal(rows['mail:quota'].daily,Math.min(count,90));
    const progress = rows['mail:digest-progress'];
    assert.equal(progress.complete,count===25);
    if (count===91) assert.equal(progress.state,'quota');
  }
});
