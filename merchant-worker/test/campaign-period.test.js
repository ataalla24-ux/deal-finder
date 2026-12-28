import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import {MerchantPromoLedger} from '../src/merchant-promos.js';

for (const transport of ['webhook', 'bot']) {
test(`paid campaign via ${transport} preserves offer period through storage, Slack, public feed and retry`, async t => {
  const records = new Map();
  const slack = [];
  const env = {
    STRIPE_SECRET_KEY: 'test-only-not-a-real-key',
    ...(transport === 'webhook' ? { SLACK_WEBHOOK_URL: 'https://slack.test/webhook' }
      : { SLACK_BOT_TOKEN: 'fixture-only-token', SLACK_CHANNEL_ID: 'fixture-channel' }),
    MERCHANT_CAMPAIGNS: {
      async get(key, type) {
        const value = records.get(key) ?? null;
        return value && type === 'json' ? JSON.parse(value) : value;
      },
      async put(key, value) { records.set(key, value); },
    },
  };
  const outbox = new Map();
  const storage = {
    async get(key) { return structuredClone(outbox.get(key)); },
    async put(key, value) { outbox.set(key, structuredClone(value)); },
    async delete(key) { outbox.delete(key); },
    async list({prefix = ''} = {}) { return new Map([...outbox].filter(([key]) => key.startsWith(prefix))); },
    async transaction(callback) { return callback(storage); },
  };
  const ledger = new MerchantPromoLedger({storage}, env);
  env.MERCHANT_PROMOS = {idFromName: name => name, get: () => ledger};
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://api.stripe.com/v1/checkout/sessions/')) {
      const isLong = new URL(url).pathname.endsWith('/cs_long_fields');
      return Response.json({ id: isLong ? 'cs_long_fields' : 'cs_test_period', payment_intent: isLong ? 'pi_long_fields' : 'pi_test_period',
        metadata: { merchant_package_id: 'starter', source: 'freefinder-web' },
        payment_status: 'paid', status: 'complete', currency: 'eur', amount_total: 2599 });
    }
    assert.equal(String(url), transport === 'webhook' ? env.SLACK_WEBHOOK_URL : 'https://slack.com/api/chat.postMessage');
    assert.equal([...outbox.keys()].filter(key => key.startsWith('slack:pending:')).length, 1,
      'the paid campaign is durably queued before the first Slack request');
    if (transport === 'bot') {
      assert.equal(options.headers.authorization, 'Bearer fixture-only-token');
      assert.equal(JSON.parse(options.body).channel, env.SLACK_CHANNEL_ID);
    }
    slack.push(JSON.parse(options.body));
    return transport === 'webhook' ? new Response('ok') : Response.json({ ok: true, ts: '1796043600.000001' });
  });
  const payload = {
    platform: 'web', paymentProvider: 'stripe', packageId: 'starter', transactionId: 'pi_test_period',
    stripeSessionId: 'cs_test_period', restaurantName: 'Testlokal', dealTitle: 'Lunch um 5 Euro',
    description: 'Nur vor Ort. Ab 2 Personen; solange der Vorrat reicht. <!channel>',
    address: 'Testgasse 1, 1010 Wien', ctaURL: 'https://example.com',
    oldPrice: '9 EUR', dealPrice: '5 EUR',
    offerValidityText: '14.–18.10.2026, 12–15 Uhr',
  };
  const call = body => worker.fetch(new Request('https://worker.test/api/merchant/campaigns', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), env);
  for (const bad of ['x'.repeat(161), 42, '\u0001']) {
    assert.equal((await call({ ...payload, offerValidityText: bad })).status, 400);
  }
  for (const dealTitle of ['Gratis Bier', 'Porno Angebot']) {
    assert.equal((await call({ ...payload, dealTitle })).status, 422);
    assert.equal(records.size, 0);
    assert.equal(slack.length, 0);
  }
  const first = await call(payload);
  assert.equal(first.status, 201);
  const campaign = (await first.json()).campaign;
  assert.equal(campaign.offerValidityText, payload.offerValidityText);
  assert.equal(campaign.endsAt - campaign.startsAt, 86400000);
  assert.equal(slack.length, 1);
  assert.equal(outbox.has(`slack:receipt:${campaign.id}`), true);
  assert.equal(outbox.has(`slack:pending:${campaign.id}`), false);
  assert.equal([...outbox.keys()].filter(k => k.startsWith('paid:receipt:')).length, 1);
  assert.equal(records.size, 0, 'paid writes belong to the transaction, not legacy KV');
  assert.equal(Object.hasOwn(campaign, 'slackNotificationRequired'), false, 'outbox marker stays internal');
  assert.ok(JSON.stringify(slack[0]).includes(payload.offerValidityText));
  assert.equal(campaign.status, 'paid');
  assert.equal(slack[0].attachments.length, 1);
  assert.equal(slack[0].attachments[0].color, '#DC2626');
  assert.equal(slack[0].attachments[0].blocks[0].text.text, 'BUSINESS-EINREICHUNG: Bezahlt');
  assert.equal(slack[0].text, 'BUSINESS-EINREICHUNG: Bezahlt: Testlokal - Lunch um 5 Euro');
  assert.equal(slack[0].blocks, undefined, 'all visible blocks belong inside the colored attachment');
  assert.doesNotMatch(JSON.stringify(slack[0]), /wartet|awaiting|pending|zur Freigabe/i);
  const slackText = slack[0].attachments[0].blocks[1].text.text;
  assert.ok(slackText.includes('Details und Bedingungen: Nur vor Ort. Ab 2 Personen; solange der Vorrat reicht. &lt;!channel&gt;'));
  assert.ok(slackText.includes('Normalpreis: 9 EUR'));
  assert.ok(slackText.includes('Angebotspreis: 5 EUR'));
  assert.ok(!slackText.includes('<!channel>'));
  assert.equal(slack[0].unfurl_links, false);
  assert.equal(slack[0].unfurl_media, false);
  const listing = await worker.fetch(new Request('https://worker.test/api/merchant/campaigns'), env);
  assert.deepEqual((await listing.json()).campaigns, [campaign]);
  const retry = await call(payload);
  assert.equal(retry.status, 200);
  assert.deepEqual((await retry.json()).campaign, campaign);
  assert.equal(slack.length, 1);

  const expandedPayload = { ...payload, transactionId: 'pi_long_fields', stripeSessionId: 'cs_long_fields',
    restaurantName: 'Test & '.repeat(12), dealTitle: 'Pizza um 5 EUR ' + '&'.repeat(90),
    description: 'Pizza vor Ort. ' + '&'.repeat(340), address: 'Testgasse 1, Wien ' + '&'.repeat(110),
    ctaURL: 'https://example.com/menu?a=' + '&'.repeat(965),
  };
  const expanded = await call(expandedPayload);
  assert.equal(expanded.status, 201);
  const expandedCampaign = (await expanded.json()).campaign;
  assert.equal(slack.length, 2);
  const sections = slack[1].attachments[0].blocks.filter(block => block.type === 'section');
  assert.ok(sections.every(block => block.text.text.length <= 2800), 'escaped Slack sections must stay below the service limit');
  const combined = sections.map(block => block.text.text).join('\n');
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  assert.ok(combined.includes(escape(expandedCampaign.description)));
  assert.ok(combined.replaceAll('\n','').includes(escape(expandedCampaign.ctaURL)));
});
}
