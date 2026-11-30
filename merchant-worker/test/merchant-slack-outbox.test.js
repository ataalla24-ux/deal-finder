import test, {beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {
  createMerchantSlackEntry, ensureMerchantSlackEntry, deliverMerchantSlackEntry,
  handleMerchantSlackOutbox, queueMerchantSlackNotification, retryMerchantSlackNotifications,
} from '../src/merchant-slack-outbox.js';

beforeEach(t => t.mock.method(globalThis, 'fetch', async () => assert.fail('No real network is permitted')));

const now = Date.now();
const id = '70000000-0000-4000-8000-000000000001';
const campaign = (patch = {}) => ({
  id, status: 'paid', platform: 'ios', paymentProvider: 'ios', packageId: 'starter', packageName: 'Starter Boost',
  restaurantName: 'Fixture Cafe <!here>', dealTitle: 'Zwei Pizzen zum Preis von einer',
  description: 'Nur Abholung. Zwei gleichwertige Pizzen; solange der Vorrat reicht.',
  address: 'Testgasse 1, 1010 Wien', oldPrice: '20 EUR', dealPrice: '10 EUR',
  offerValidityText: '30.11.2026, 12 bis 15 Uhr', ctaURL: 'https://example.test/offer',
  startsAt: now, endsAt: now + 86400000,
  ...patch,
});
const pendingKey = value => `slack:pending:${value}`;
const receiptKey = value => `slack:receipt:${value}`;
const bot = {SLACK_BOT_TOKEN: 'offline-token', SLACK_CHANNEL_ID: 'offline-channel'};
const webhook = {SLACK_WEBHOOK_URL: 'https://slack.test/offline-webhook'};
const slackOK = () => Response.json({ok: true, ts: '1796043600.000001'});

function fixtureStorage() {
  const records = new Map();
  let transactionTail = Promise.resolve();
  const faults = {put: null, delete: null};
  const storage = {
    async get(key) { return structuredClone(records.get(key)); },
    async put(key, value) {
      if (faults.put?.(key, value)) throw new Error('offline-storage-put-failed');
      records.set(key, structuredClone(value));
    },
    async delete(keys) {
      if (faults.delete?.(keys)) throw new Error('offline-storage-delete-failed');
      for (const key of Array.isArray(keys) ? keys : [keys]) records.delete(key);
    },
    async list({prefix = '', limit, startAfter = ''} = {}) {
      const rows = [...records].filter(([key]) => key.startsWith(prefix) && (!startAfter || key > startAfter))
        .sort(([a], [b]) => a.localeCompare(b));
      return new Map(structuredClone(limit ? rows.slice(0, limit) : rows));
    },
    transaction(operation) {
      const result = transactionTail.then(async () => {
        const snapshot = structuredClone([...records]);
        try { return await operation(storage); }
        catch (error) { records.clear(); for (const [key, value] of snapshot) records.set(key, value); throw error; }
      });
      transactionTail = result.catch(() => {});
      return result;
    },
  };
  return {storage, records, faults};
}

async function seeded(patch = {}) {
  const fixture = fixtureStorage();
  const input = campaign(patch);
  await ensureMerchantSlackEntry(fixture.storage, input);
  assert.ok(fixture.records.has(pendingKey(input.id)));
  return {...fixture, input};
}

async function captureResult(action) {
  try { return await action(); }
  catch (error) { return {status: 'thrown', error: error.message}; }
}

test('outbox entry contains complete public offer fields and excludes payment secrets and contact PII', async () => {
  const input = campaign({contactEmail: 'private@example.invalid', purchaseToken: 'PRIVATE-PURCHASE',
    transactionId: 'PRIVATE-TRANSACTION', originalTransactionId: 'PRIVATE-ORIGINAL',
    signedTransactionJWS: 'PRIVATE-JWS', stripeSessionId: 'PRIVATE-STRIPE', deviceId: 'PRIVATE-DEVICE',
    customerEmail: 'private-customer@example.invalid', arbitraryNested: {token: 'PRIVATE-NESTED'}});
  const before = structuredClone(input);
  const entry = await createMerchantSlackEntry(input, now);
  assert.ok(entry);
  const text = JSON.stringify(entry);
  for (const field of ['restaurantName', 'dealTitle', 'description', 'address', 'oldPrice', 'dealPrice', 'offerValidityText', 'ctaURL']) {
    assert.ok(text.includes(JSON.stringify(input[field])), `retain ${field}`);
  }
  assert.doesNotMatch(text, /PRIVATE-|private@example|private-customer|purchaseToken|signedTransactionJWS|contactEmail|deviceId/);
  assert.deepEqual(input, before, 'queueing must not alter the paid campaign or its proof');
  assert.ok(await createMerchantSlackEntry(campaign({status: 'sponsored', paymentProvider: 'promo', amount: 0}), now));
});

test('only saved paid or sponsored campaigns with a valid UUID can enter this outbox', async () => {
  for (const patch of [{id: ''}, {id: 'not-a-uuid'}, {status: 'draft'}, {status: 'awaiting_payment'},
    {status: 'pending'}, {status: 'merchant_submit_failed'}, {status: 'active'}]) {
    let result;
    try { result = await createMerchantSlackEntry(campaign(patch), now); } catch {}
    assert.ok(!result, `invalid saved campaign: ${JSON.stringify(patch)}`);
  }
});

test('ensure is idempotent and a durable receipt prevents recreation of a pending notification', async () => {
  const {storage, records, input} = await seeded();
  const first = structuredClone(records.get(pendingKey(id)));
  await ensureMerchantSlackEntry(storage, input);
  assert.deepEqual(records.get(pendingKey(id)), first);
  const delivered = await deliverMerchantSlackEntry(storage, bot, id, {now, request: async () => slackOK()});
  assert.equal(delivered.status, 'delivered');
  assert.ok(records.has(receiptKey(id)));
  assert.equal(records.has(pendingKey(id)), false);
  await ensureMerchantSlackEntry(storage, input);
  assert.equal(records.has(pendingKey(id)), false);
  let requests = 0;
  await deliverMerchantSlackEntry(storage, bot, id, {now: now + 7200000, request: async () => {requests++; return slackOK(); }});
  assert.equal(requests, 0);
});

test('bot delivery acknowledges only an HTTP success with ok true and a valid Slack timestamp', async () => {
  const responses = [
    () => Response.json({ok: false, error: 'channel_not_found'}),
    () => Response.json({ok: true}), () => Response.json({ok: true, ts: ''}),
    () => Response.json({ok: true, ts: 'invalid'}), () => Response.json({ok: true, ts: 1796043600}),
    () => Response.json({ok: true, ts: 1796043600.123}),
    () => new Response('not json'), () => Response.json({ok: true, ts: '1796043600.000001'}, {status: 500}),
  ];
  for (const response of responses) {
    const {storage, records} = await seeded();
    const result = await deliverMerchantSlackEntry(storage, bot, id, {now, request: async () => response()});
    assert.notEqual(result.status, 'delivered');
    assert.equal(records.has(receiptKey(id)), false);
    assert.ok(records.has(pendingKey(id)));
  }
});

test('missing configuration and rate limiting retain the pending entry without a false receipt', async () => {
  const {storage, records} = await seeded();
  let requests = 0;
  const request = async () => { requests++; return new Response('rate limited', {status: 429, headers: {'retry-after': '120'}}); };
  assert.notEqual((await deliverMerchantSlackEntry(storage, {}, id, {now, request})).status, 'delivered');
  assert.equal(requests, 0);
  assert.ok(records.has(pendingKey(id)));
  const rateLimited = await seeded();
  assert.notEqual((await deliverMerchantSlackEntry(rateLimited.storage, bot, id, {now, request})).status, 'delivered');
  assert.equal(requests, 1);
  assert.equal(rateLimited.records.has(receiptKey(id)), false);
  await deliverMerchantSlackEntry(rateLimited.storage, bot, id, {now: now + 1, request});
  assert.equal(requests, 1, 'do not hammer a rate-limited notification');
});

test('bot transport errors and 5xx retries use the same UUID client_msg_id', async () => {
  for (const failure of ['network', 'server']) {
    const {storage, records} = await seeded();
    const sent = [];
    const request = async (url, options) => {
      if (new URL(url).pathname.endsWith('/auth.test')) return Response.json({ok: true, user_id: 'B_FIXTURE'});
      if (new URL(url).pathname.endsWith('/conversations.history')) return Response.json({ok: true, messages: [], has_more: false});
      assert.equal(url, 'https://slack.com/api/chat.postMessage');
      const body = JSON.parse(options.body);
      sent.push(body);
      assert.equal(body.channel, bot.SLACK_CHANNEL_ID);
      assert.match(body.client_msg_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      assert.doesNotMatch(JSON.stringify(body), /<!here>/);
      if (sent.length === 1) {
        if (failure === 'network') throw new Error('offline-socket-interrupted');
        return new Response('unavailable', {status: 503});
      }
      return slackOK();
    };
    const before = await deliverMerchantSlackEntry(storage, bot, id, {now, request});
    assert.notEqual(before.status, 'delivered');
    assert.equal(records.has(receiptKey(id)), false);
    const retry = await deliverMerchantSlackEntry(storage, bot, id, {now: now + 7200000, request});
    assert.equal(retry.status, 'delivered');
    assert.equal(sent.length, 2);
    assert.equal(sent[0].client_msg_id, sent[1].client_msg_id);
    for (const text of [campaign().description, campaign().address, campaign().offerValidityText]) assert.ok(JSON.stringify(sent[1]).includes(text));
  }
});

test('webhook success requires the literal Slack ok response', async () => {
  for (const response of [() => new Response('ok'), () => new Response('ok\n')]) {
    const {storage, records} = await seeded({status: 'sponsored', paymentProvider: 'promo'});
    const result = await deliverMerchantSlackEntry(storage, webhook, id, {now, request: async (url) => {
      assert.equal(url, webhook.SLACK_WEBHOOK_URL); return response();
    }});
    assert.equal(result.status, 'delivered');
    assert.ok(records.has(receiptKey(id)));
    assert.equal(records.has(pendingKey(id)), false);
  }
  const {storage, records} = await seeded();
  const result = await deliverMerchantSlackEntry(storage, webhook, id, {now, request: async () => Response.json({ok: true})});
  assert.notEqual(result.status, 'delivered');
  assert.equal(records.has(receiptKey(id)), false);
  assert.ok(records.has(pendingKey(id)));
});

test('ambiguous webhook transport and 5xx outcomes are held rather than blindly posted again', async () => {
  for (const failure of ['network', 'server']) {
    const {storage, records} = await seeded();
    let requests = 0;
    const request = async () => { requests++; if (failure === 'network') throw new Error('offline-timeout'); return new Response('unavailable', {status: 503}); };
    assert.equal((await deliverMerchantSlackEntry(storage, webhook, id, {now, request})).status, 'uncertain');
    assert.equal(records.has(receiptKey(id)), false);
    assert.ok(records.has(pendingKey(id)));
    assert.equal((await deliverMerchantSlackEntry(storage, webhook, id, {now: now + 7200000, request})).status, 'uncertain');
    assert.equal(requests, 1);
  }
});

test('a failed durable claim cannot send a network request', async () => {
  const {storage, records, faults} = await seeded();
  faults.put = key => key === pendingKey(id);
  let requests = 0;
  const result = await captureResult(() => deliverMerchantSlackEntry(storage, bot, id, {now, request: async () => {requests++; return slackOK(); }}));
  assert.notEqual(result.status, 'delivered');
  assert.equal(requests, 0);
  assert.ok(records.has(pendingKey(id)));
  assert.equal(records.has(receiptKey(id)), false);
});

test('a receipt-write failure preserves the in-flight claim and never reports a fake success', async () => {
  const {storage, records, faults} = await seeded();
  faults.put = key => key === receiptKey(id);
  let requests = 0;
  const request = async () => { requests++; return slackOK(); };
  const result = await captureResult(() => deliverMerchantSlackEntry(storage, bot, id, {now, request}));
  assert.notEqual(result.status, 'delivered');
  assert.equal(records.has(receiptKey(id)), false);
  assert.ok(records.has(pendingKey(id)));
  await captureResult(() => deliverMerchantSlackEntry(storage, bot, id, {now: now + 1, request}));
  assert.equal(requests, 1, 'failed ACK does not release the active send lease');
});

test('a failed atomic pending deletion cannot leave a partial receipt or release the send lease', async () => {
  const {storage, records, faults} = await seeded();
  faults.delete = key => key === pendingKey(id);
  let requests = 0;
  const request = async () => { requests++; return slackOK(); };
  const result = await captureResult(() => deliverMerchantSlackEntry(storage, bot, id, {now, request}));
  assert.notEqual(result.status, 'delivered');
  assert.equal(records.has(receiptKey(id)), false, 'receipt and pending deletion commit together');
  assert.ok(records.has(pendingKey(id)));
  await captureResult(() => deliverMerchantSlackEntry(storage, bot, id, {now: now + 1, request}));
  assert.equal(requests, 1);
});

test('existing-only recovery never announces an untracked legacy campaign', async () => {
  const {storage, records} = fixtureStorage();
  assert.equal((await ensureMerchantSlackEntry(storage, campaign(), {existingOnly: true})).status, 'legacy-untracked');
  assert.equal(records.size, 0);
  await ensureMerchantSlackEntry(storage, campaign());
  assert.equal((await ensureMerchantSlackEntry(storage, campaign({dealTitle: 'A different offer'}))).status, 'conflict');
  assert.equal(records.get(pendingKey(id)).campaign.dealTitle, campaign().dealTitle);
});

test('concurrent delivery of one entry has only one network request', {timeout: 2000}, async () => {
  const {storage, records} = await seeded();
  let signalStarted, release;
  const started = new Promise(resolve => { signalStarted = resolve; });
  const released = new Promise(resolve => { release = resolve; });
  let requests = 0;
  const request = async () => { requests++; signalStarted(); await released; return slackOK(); };
  const first = deliverMerchantSlackEntry(storage, bot, id, {now, request});
  await started;
  const concurrent = await deliverMerchantSlackEntry(storage, bot, id, {now: now + 1, request});
  assert.notEqual(concurrent.status, 'delivered');
  assert.equal(requests, 1);
  release();
  assert.equal((await first).status, 'delivered');
  assert.ok(records.has(receiptKey(id)));
  assert.equal(records.has(pendingKey(id)), false);
});

test('internal retry processes saved pending entries through the same durable delivery gate', async t => {
  const {storage, records} = await seeded();
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {requests++; assert.equal(url, 'https://slack.com/api/chat.postMessage'); return slackOK(); });
  const response = await handleMerchantSlackOutbox(new Request('https://internal.test/slack/retry', {method: 'POST'}), storage, bot);
  assert.ok(response instanceof Response);
  assert.equal(response.status, 200);
  assert.equal(requests, 1);
  assert.ok(records.has(receiptKey(id)));
  assert.equal(records.has(pendingKey(id)), false);
});

test('binding helpers use only internal ledger routes and preserve existing-only legacy protection', async t => {
  const {storage, records} = fixtureStorage();
  const paths = [];
  let requests = 0;
  const env = {...bot, MERCHANT_PROMOS: {
    idFromName(name) { assert.equal(name, 'merchant-promos-v1'); return name; },
    get() { return {fetch: async request => {
      paths.push(new URL(request.url).pathname);
      return handleMerchantSlackOutbox(request, storage, env);
    }}; },
  }};
  t.mock.method(globalThis, 'fetch', async url => {
    requests++;
    assert.equal(url, 'https://slack.com/api/chat.postMessage');
    return slackOK();
  });
  assert.equal((await queueMerchantSlackNotification(env, campaign(), {existingOnly: true})).status, 'legacy-untracked');
  assert.equal(requests, 0);
  assert.equal(records.size, 0);
  assert.equal((await queueMerchantSlackNotification(env, campaign())).status, 'delivered');
  await retryMerchantSlackNotifications(env);
  assert.equal(requests, 1);
  assert.deepEqual(paths, ['/slack/notify', '/slack/notify', '/slack/retry']);
  assert.ok(records.has(receiptKey(id)));
});

test('a missing outbox binding reports pending and unknown or non-POST internal routes cannot send', async () => {
  assert.notEqual((await queueMerchantSlackNotification({}, campaign())).status, 'delivered');
  await retryMerchantSlackNotifications({});
  const {storage, records} = await seeded();
  for (const [path, method, status] of [['/slack/retry', 'GET', 405], ['/not-slack', 'POST', 404]]) {
    const response = await handleMerchantSlackOutbox(new Request(`https://internal.test${path}`, {method}), storage, bot);
    assert.equal(response.status, status);
  }
  assert.ok(records.has(pendingKey(id)));
  assert.equal(records.has(receiptKey(id)), false);
});

test('a lost bot POST response reconciles the exact own message before any repost', async () => {
  const {storage, records} = await seeded();
  const posts = [];
  let authReads = 0, historyReads = 0;
  const acceptedTs = '1796043600.000099';
  const request = async (url, options) => {
    const target = new URL(url);
    if (target.pathname === '/api/chat.postMessage') {
      posts.push(JSON.parse(options.body));
      assert.equal(posts.length, 1, 'a recovered existing message must not be posted again');
      throw new Error('offline-response-lost-after-Slack-accepted');
    }
    assert.equal(options.method, 'GET');
    if (target.pathname === '/api/auth.test') {
      authReads++;
      return Response.json({ok: true, user_id: 'U_FIXTURE', bot_id: 'B_FIXTURE'});
    }
    assert.equal(target.pathname, '/api/conversations.history');
    assert.equal(target.searchParams.get('channel'), bot.SLACK_CHANNEL_ID);
    assert.equal(target.searchParams.get('include_all_metadata'), 'true');
    historyReads++;
    if (historyReads === 1) return Response.json({ok: true, messages: [], response_metadata: {next_cursor: 'offline-next-page'}});
    assert.equal(target.searchParams.get('cursor'), 'offline-next-page');
    return Response.json({ok: true, messages: [{ts: acceptedTs, user: 'U_FIXTURE', bot_id: 'B_FIXTURE',
      client_msg_id: posts[0].client_msg_id, metadata: posts[0].metadata}], has_more: false});
  };
  assert.equal((await deliverMerchantSlackEntry(storage, bot, id, {now, request})).status, 'pending');
  assert.equal(records.has(receiptKey(id)), false);
  const result = await deliverMerchantSlackEntry(storage, bot, id, {now: now + 900001, request});
  assert.equal(result.status, 'delivered');
  assert.equal(result.receipt.slackTs, acceptedTs);
  assert.equal(posts.length, 1);
  assert.equal(authReads, 1);
  assert.equal(historyReads, 2);
  assert.equal(posts[0].metadata.event_type, 'freefinder_business_submission');
  assert.equal(posts[0].metadata.event_payload.campaignId, id);
  assert.equal(posts[0].metadata.event_payload.inputHash, records.get(receiptKey(id)).inputHash);
  assert.equal(records.has(pendingKey(id)), false);
});

test('foreign bot, different client ID or altered campaign metadata cannot become a reconciliation receipt', async () => {
  for (const mismatch of ['bot', 'client', 'hash', 'campaign', 'metadata', 'numeric-ts']) {
    const {storage, records} = await seeded();
    const posts = [];
    const request = async (url, options) => {
      const target = new URL(url);
      if (target.pathname === '/api/chat.postMessage') {
        posts.push(JSON.parse(options.body));
        if (posts.length === 1) return Response.json({ok: false, error: 'internal_error'});
        return slackOK();
      }
      if (target.pathname === '/api/auth.test') return Response.json({ok: true, user_id: 'U_FIXTURE', bot_id: 'B_FIXTURE'});
      assert.equal(target.pathname, '/api/conversations.history');
      const message = {ts: '1796043600.000099', user: 'U_FIXTURE', bot_id: 'B_FIXTURE',
        client_msg_id: posts[0].client_msg_id, metadata: structuredClone(posts[0].metadata)};
      if (mismatch === 'bot') message.bot_id = 'B_FOREIGN';
      if (mismatch === 'client') message.client_msg_id = '70000000-0000-4000-8000-000000000002';
      if (mismatch === 'hash') message.metadata.event_payload.inputHash = 'not-the-original-input-hash';
      if (mismatch === 'campaign') message.metadata.event_payload.campaignId = '70000000-0000-4000-8000-000000000002';
      if (mismatch === 'metadata') delete message.metadata;
      if (mismatch === 'numeric-ts') message.ts = 1796043600.123;
      return Response.json({ok: true, messages: [message], has_more: false});
    };
    assert.equal((await deliverMerchantSlackEntry(storage, bot, id, {now, request})).status, 'pending');
    assert.equal(records.has(receiptKey(id)), false);
    const retried = await deliverMerchantSlackEntry(storage, bot, id, {now: now + 900001, request});
    assert.equal(retried.status, 'delivered');
    assert.equal(posts.length, 2, `${mismatch} must not falsely ACK the first failed delivery`);
    assert.equal(posts[0].client_msg_id, posts[1].client_msg_id);
    assert.deepEqual(posts[0].metadata, posts[1].metadata);
    assert.equal(retried.receipt.slackTs, '1796043600.000001', 'receipt belongs to the confirmed retry, not the mismatching history row');
  }
});

test('missing history scope backs off twice and the third reconciliation retries the same message ID', async () => {
  const {storage, records} = await seeded();
  const posts = [];
  let historyReads = 0;
  const request = async (url, options) => {
    const target = new URL(url);
    if (target.pathname === '/api/chat.postMessage') {
      posts.push(JSON.parse(options.body));
      if (posts.length === 1) throw new Error('offline-response-lost');
      return slackOK();
    }
    if (target.pathname === '/api/auth.test') return Response.json({ok: true, user_id: 'U_FIXTURE', bot_id: 'B_FIXTURE'});
    assert.equal(target.pathname, '/api/conversations.history');
    historyReads++;
    return Response.json({ok: false, error: 'missing_scope'});
  };
  assert.equal((await deliverMerchantSlackEntry(storage, bot, id, {now, request})).status, 'pending');
  for (let attempt = 1; attempt <= 2; attempt++) {
    const at = now + attempt * 900001;
    assert.equal((await deliverMerchantSlackEntry(storage, bot, id, {now: at, request})).status, 'pending');
    assert.equal(posts.length, 1, 'history read failures do not immediately repost an ambiguous send');
    assert.equal(records.has(receiptKey(id)), false);
    await deliverMerchantSlackEntry(storage, bot, id, {now: at + 1, request});
    assert.equal(historyReads, attempt, 'respect each read-only backoff');
  }
  const result = await deliverMerchantSlackEntry(storage, bot, id, {now: now + 3 * 900001, request});
  assert.equal(result.status, 'delivered');
  assert.equal(historyReads, 3);
  assert.equal(posts.length, 2);
  assert.equal(posts[0].client_msg_id, posts[1].client_msg_id);
  assert.deepEqual(posts[0].metadata, posts[1].metadata);
  assert.ok(records.has(receiptKey(id)));
  assert.equal(records.has(pendingKey(id)), false);
});

test('incomplete history is not a confirmed absence and cannot cause an immediate repost', async () => {
  for (const variant of ['more-pages', 'has-more-without-cursor']) {
    const {storage, records} = await seeded();
    let posts = 0, historyReads = 0;
    const request = async (url) => {
      const target = new URL(url);
      if (target.pathname === '/api/chat.postMessage') { posts++; throw new Error('offline-response-lost'); }
      if (target.pathname === '/api/auth.test') return Response.json({ok: true, bot_id: 'B_FIXTURE'});
      assert.equal(target.pathname, '/api/conversations.history');
      historyReads++;
      return Response.json({ok: true, messages: [], has_more: true,
        ...(variant === 'more-pages' ? {response_metadata: {next_cursor: `offline-page-${historyReads + 1}`}} : {})});
    };
    assert.equal((await deliverMerchantSlackEntry(storage, bot, id, {now, request})).status, 'pending');
    const result = await deliverMerchantSlackEntry(storage, bot, id, {now: now + 900001, request});
    assert.equal(result.status, 'pending');
    assert.equal(result.reason, variant === 'more-pages' ? 'slack-reconciliation-incomplete' : 'slack-reconciliation-unavailable');
    assert.equal(posts, 1, variant);
    assert.ok(historyReads >= 1 && historyReads <= 2);
    assert.equal(records.has(receiptKey(id)), false);
    assert.ok(records.has(pendingKey(id)));
  }
});

test('one malformed pending row cannot prevent a later valid notification from being delivered', async t => {
  const {storage, records} = await seeded();
  records.set(pendingKey('00000000-0000-4000-8000-000000000000'), {id: 'invalid-id', status: 'pending', nextAttemptAt: 0});
  let posts = 0;
  t.mock.method(globalThis, 'fetch', async url => { posts++; assert.equal(url, 'https://slack.com/api/chat.postMessage'); return slackOK(); });
  const response = await handleMerchantSlackOutbox(new Request('https://internal.test/slack/retry', {method: 'POST'}), storage, bot);
  assert.equal(response.status, 200);
  assert.equal(posts, 1);
  assert.ok(records.has(receiptKey(id)));
  assert.equal(records.has(pendingKey(id)), false);
});

test('an ambiguous send is reconciled in its original channel after the configured channel changes', async () => {
  const {storage, records} = await seeded();
  const posts = [];
  const originalChannel = 'offline-original-channel';
  const request = async (url, options) => {
    const target = new URL(url);
    if (target.pathname === '/api/chat.postMessage') {
      posts.push(JSON.parse(options.body));
      assert.equal(posts.length, 1, 'original-channel recovery must not repost into the changed channel');
      throw new Error('offline-response-lost');
    }
    if (target.pathname === '/api/auth.test') return Response.json({ok: true, user_id: 'U_FIXTURE', bot_id: 'B_FIXTURE'});
    assert.equal(target.pathname, '/api/conversations.history');
    assert.equal(target.searchParams.get('channel'), originalChannel);
    return Response.json({ok: true, messages: [{ts: '1796043600.000099', user: 'U_FIXTURE', bot_id: 'B_FIXTURE',
      client_msg_id: posts[0].client_msg_id, metadata: posts[0].metadata}], has_more: false});
  };
  await deliverMerchantSlackEntry(storage, {...bot, SLACK_CHANNEL_ID: originalChannel}, id, {now, request});
  assert.equal(posts[0].channel, originalChannel);
  const recovered = await deliverMerchantSlackEntry(storage, {...bot, SLACK_CHANNEL_ID: 'offline-new-channel'}, id, {now: now + 900001, request});
  assert.equal(recovered.status, 'delivered');
  assert.equal(recovered.receipt.slackTs, '1796043600.000099');
  assert.equal(posts.length, 1);
  assert.equal(records.has(pendingKey(id)), false);
});

test('a later retry resumes incomplete history with the same fixed latest and recovers without reposting', async () => {
  const {storage, records} = await seeded();
  const posts = [], historyQueries = [];
  const request = async (url, options) => {
    const target = new URL(url);
    if (target.pathname === '/api/chat.postMessage') {
      posts.push(JSON.parse(options.body));
      assert.equal(posts.length, 1, 'resuming history must not create a duplicate notification');
      throw new Error('offline-response-lost');
    }
    if (target.pathname === '/api/auth.test') return Response.json({ok: true, user_id: 'U_FIXTURE', bot_id: 'B_FIXTURE'});
    assert.equal(target.pathname, '/api/conversations.history');
    historyQueries.push(Object.fromEntries(target.searchParams));
    if (historyQueries.length < 3) return Response.json({ok: true, messages: [], has_more: true,
      response_metadata: {next_cursor: `offline-resume-page-${historyQueries.length + 1}`}});
    return Response.json({ok: true, messages: [{ts: '1796043600.000099', user: 'U_FIXTURE', bot_id: 'B_FIXTURE',
      client_msg_id: posts[0].client_msg_id, metadata: posts[0].metadata}], has_more: false});
  };
  await deliverMerchantSlackEntry(storage, bot, id, {now, request});
  const firstTick = await deliverMerchantSlackEntry(storage, bot, id, {now: now + 900001, request});
  assert.equal(firstTick.status, 'pending');
  assert.equal(firstTick.reason, 'slack-reconciliation-incomplete');
  assert.equal(historyQueries.length, 2);
  assert.equal(historyQueries[1].cursor, 'offline-resume-page-2');
  assert.ok(historyQueries[0].latest);
  assert.equal(historyQueries[1].latest, historyQueries[0].latest);
  assert.equal(records.get(pendingKey(id)).reconciliationCursor, 'offline-resume-page-3');
  assert.equal(records.get(pendingKey(id)).reconciliationFailures || 0, 0, 'bounded pagination does not consume missing-scope fallbacks');
  const secondTick = await deliverMerchantSlackEntry(storage, bot, id, {now: now + 1800002, request});
  assert.equal(secondTick.status, 'delivered');
  assert.equal(historyQueries.length, 3);
  assert.equal(historyQueries[2].cursor, 'offline-resume-page-3');
  assert.equal(historyQueries[2].latest, historyQueries[0].latest);
  assert.equal(posts.length, 1);
  assert.equal(records.get(receiptKey(id)).slackTs, '1796043600.000099');
  assert.equal(records.has(pendingKey(id)), false);
});
