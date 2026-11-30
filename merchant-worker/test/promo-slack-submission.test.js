import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { MerchantPromoLedger } from '../src/merchant-promos.js';

for (const transport of ['webhook', 'bot']) {
test(`SPOTLIGHTGRATIS reaches Slack via ${transport} once with complete fields in an isolated ledger`, async t => {
  const NodeRequest = globalThis.Request;
  t.mock.method(globalThis, 'Request', function (input, init) {
    // Node requires duplex for the streaming request forwarded by Workers.
    return new NodeRequest(input, init?.body?.getReader ? { ...init, duplex: 'half' } : init);
  });
  const records = new Map();
  const storage = {
    async get(key) { return records.get(key); },
    async put(key, value) { records.set(key, structuredClone(value)); },
    async delete(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) records.delete(key); },
    async list({ prefix = '' } = {}) { return new Map([...records].filter(([key]) => key.startsWith(prefix))); },
    async transaction(operation) { return operation(storage); },
  };
  const ledger = new MerchantPromoLedger({ storage });
  const sent = [];
  const env = {
    MERCHANT_PROMO_ADMIN_SECRET: 'fixture-only-secret',
    ...(transport === 'webhook' ? { SLACK_WEBHOOK_URL: 'https://slack.test/isolated' }
      : { SLACK_BOT_TOKEN: 'fixture-only-token', SLACK_CHANNEL_ID: 'fixture-channel' }),
    MERCHANT_PROMOS: { idFromName: name => name, get: () => ledger },
  };
  ledger.env = env;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), transport === 'webhook' ? env.SLACK_WEBHOOK_URL : 'https://slack.com/api/chat.postMessage',
      'no payment, provider or other network call is allowed');
    assert.equal([...records.keys()].filter(key => key.startsWith('slack:pending:')).length, 1,
      'the promo transaction saves its outbox entry before the first Slack request');
    if (transport === 'bot') {
      assert.equal(options.headers.authorization, 'Bearer fixture-only-token');
      assert.equal(JSON.parse(options.body).channel, env.SLACK_CHANNEL_ID);
    }
    sent.push(JSON.parse(options.body));
    return transport === 'webhook' ? new Response('ok') : Response.json({ ok: true, ts: '1796043600.000001' });
  });
  const call = (path, payload, admin = false) => worker.fetch(new Request(`https://fixture.test/api/merchant/promos/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json',
      ...(admin ? { authorization: 'Bearer fixture-only-secret' } : {}) }, body: JSON.stringify(payload),
  }), env);
  assert.equal((await call('admin/codes', { kind: 'shared', code: 'SPOTLIGHTGRATIS', packageId: 'spotlight' }, true)).status, 201);
  const checked = await call('check', { code: 'spotlightgratis' });
  assert.equal(checked.status, 200);
  assert.equal((await checked.json()).package.durationDays, 3);
  const draft = {
    code: 'SPOTLIGHTGRATIS', requestId: crypto.randomUUID(), platform: 'android',
    restaurantName: 'Fixture Cafe <!here>', dealTitle: '2 Pizzen zum Preis von 1',
    description: 'Nur Abholung. Zwei gleichwertige Pizzen; solange der Vorrat reicht.',
    address: 'Testgasse 1, 1010 Wien', offerValidityText: '30.10.2026, 12 bis 15 Uhr',
    oldPrice: '20 EUR', dealPrice: '10 EUR', acceptedTerms: true,
  };
  for (const patch of [{ acceptedTerms: false }, { address: '' }, { dealTitle: 'Gratis Bier' }]) {
    assert.ok([400, 422].includes((await call('redeem', { ...draft, ...patch })).status));
  }
  assert.equal(sent.length, 0);
  const first = await call('redeem', { ...draft, amount: 99999, packageId: 'city' });
  assert.equal(first.status, 201);
  const { campaign } = await first.json();
  assert.equal(campaign.amount, 0);
  assert.equal(campaign.packageId, 'spotlight');
  assert.equal(campaign.endsAt - campaign.startsAt, 3 * 86400000);
  assert.equal(sent.length, 1);
  assert.equal(campaign.paymentProvider, 'promo');
  assert.equal(sent[0].attachments.length, 1);
  assert.equal(sent[0].attachments[0].color, '#DC2626');
  assert.equal(sent[0].attachments[0].blocks[0].text.text, 'BUSINESS-EINREICHUNG: Promo-Code eingelöst');
  assert.equal(sent[0].text, 'BUSINESS-EINREICHUNG: Promo-Code eingelöst: Fixture Cafe &lt;!here&gt; - 2 Pizzen zum Preis von 1');
  assert.equal(sent[0].blocks, undefined, 'all visible blocks belong inside the colored attachment');
  assert.doesNotMatch(JSON.stringify(sent[0]), /wartet|awaiting|pending|zur Freigabe/i);
  const message = sent[0].attachments[0].blocks[1].text.text;
  for (const text of [draft.description, draft.address, draft.offerValidityText, 'Normalpreis: 20 EUR', 'Angebotspreis: 10 EUR']) {
    assert.ok(message.includes(text), `Slack must retain ${text}`);
  }
  assert.ok(message.includes('&lt;!here&gt;'));
  assert.ok(!JSON.stringify(sent[0]).includes('<!here>'));
  assert.equal((await call('redeem', draft)).status, 200);
  assert.equal(sent.length, 1, 'an idempotent retry must not send a second Slack notification');
  assert.equal(records.has(`slack:receipt:${campaign.id}`), true);
  assert.equal(records.has(`slack:pending:${campaign.id}`), false);
  assert.equal((await call('redeem', { ...draft, requestId: crypto.randomUUID() })).status, 409);
  assert.equal(sent.length, 1);
});
}
