import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker from '../src/index.js';

const target = { dealId: 'offline-removal-route-test', dealUrl: 'https://www.instagram.com/p/TEST-removal/',
  title: '1+1 Pizza', brand: 'Test Restaurant', reason: 'aus Slack Live-Review entfernt' };
const intentPrefix = 'deal:removal:intent:';

function fixture(t, { dispatchStatus = 204, lostResponse = false, failWrite = false } = {}) {
  const values = new Map(), calls = [], writes = [];
  const env = { ADMIN_API_TOKEN: 'offline-admin', COMMUNITY_SYNC_TOKEN: 'offline-sync',
    DEAL_REMOVE_LINK_SECRET: 'offline-link', SLACK_SIGNING_SECRET: 'offline-slack', SLACK_CHANNEL_ID: 'C_TEST',
    GITHUB_WORKFLOW_TOKEN: 'offline-github', LIVE_DEAL_REMOVALS_ENABLED: '1',
    REFERRAL_KV: {
      get: async (key, type) => values.has(key) ? type === 'json' ? JSON.parse(values.get(key)) : values.get(key) : null,
      put: async (key, value) => {
        if (failWrite) throw Error('simulated unavailable persistence');
        values.set(key, value); writes.push(key);
      },
      delete: async key => values.delete(key),
      list: async ({ prefix = '' } = {}) => ({ keys: [...values.keys()].filter(name => name.startsWith(prefix)).map(name => ({ name })), list_complete: true }),
    } };
  const intents = () => [...values.entries()].filter(([key]) => key.startsWith(intentPrefix)).map(([, value]) => JSON.parse(value));
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith('https://api.github.com/')) {
      assert.equal(init?.method, 'POST', 'route acceptance only dispatches the existing workflow');
      const body = JSON.parse(init.body);
      calls.push({ url: String(url), body, persistedBeforeRequest: intents().map(value => ({ ...value })) });
      if (lostResponse) throw Error('simulated lost GitHub response');
      return new Response(dispatchStatus === 204 ? null : 'temporarily unavailable', { status: dispatchStatus });
    }
    assert.match(String(url), /^https:\/\/freefinder\.at\/deals\.json\?edit=/,
      'test must never make an unmocked external request');
    return Response.json({ deals: [{ ...target, id: target.dealId, url: target.dealUrl, category: 'essen', type: 'bogo' }] });
  });
  const signed = body => {
    const payload = Buffer.from(JSON.stringify(body)).toString('base64url');
    return { payload, sig: createHmac('sha256', env.DEAL_REMOVE_LINK_SECRET).update(payload).digest('hex') };
  };
  const signedRequest = (route, body, method = 'POST', signature = true, fields = {}) => {
    const params = { ...signed(body), ...fields };
    if (!signature) params.sig = 'invalid';
    const encoded = new URLSearchParams(params);
    return new Request(`https://test/api/deals/admin/${route}${method === 'GET' ? `?${encoded}` : ''}`,
      { method, ...(method === 'POST' ? { body: encoded } : {}) });
  };
  const remove = (method = 'POST', signature = true) => worker.fetch(signedRequest('remove-link', target, method, signature), env);
  const check = (requestId, token = env.COMMUNITY_SYNC_TOKEN) => worker.fetch(new Request(
    `https://test/api/deals/admin/removal-intent?request_id=${encodeURIComponent(requestId)}`,
    { headers: token ? { authorization: `Bearer ${token}` } : {} }), env);
  return { values, writes, calls, env, intents, remove, check, signedRequest };
}

test('signed removal is durably recorded with the exact target before workflow dispatch', async t => {
  const f = fixture(t);
  const response = await f.remove();
  assert.equal(response.status, 200);
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].url, /\/deal-moderation\.yml\/dispatches$/);
  assert.equal(f.calls[0].persistedBeforeRequest.length, 1);
  const intent = f.calls[0].persistedBeforeRequest[0];
  for (const key of ['dealId', 'dealUrl', 'reason']) assert.equal(intent[key], target[key]);
  assert.match(intent.requestId, /^[0-9a-f]{8}-[0-9a-f-]{27}$/i);
  assert.equal(f.calls[0].body.ref, 'main');
  assert.equal(f.calls[0].body.inputs.deal_id, target.dealId);
  assert.equal(f.calls[0].body.inputs.deal_url, target.dealUrl);
  assert.equal(f.calls[0].body.inputs.provider, '');
  assert.equal(f.calls[0].body.inputs.text, '');
  assert.equal(f.calls[0].body.inputs.removal_request_id, intent.requestId);
});

test('previews, invalid signatures and unauthenticated admin removal never save or dispatch', async t => {
  const f = fixture(t);
  assert.equal((await f.remove('GET')).status, 200);
  assert.equal((await f.remove('POST', false)).status, 401);
  assert.equal((await worker.fetch(new Request('https://test/api/deals/admin/remove', {
    method: 'POST', body: JSON.stringify(target), headers: { 'content-type': 'application/json' },
  }), f.env)).status, 401);
  assert.equal(f.values.size, 0);
  assert.equal(f.calls.length, 0);
});

for (const options of [{ dispatchStatus: 503 }, { lostResponse: true }]) {
  test(`dispatch ${options.lostResponse ? 'lost response' : '503'} keeps a durable accepted removal and honest response`, async t => {
    const f = fixture(t, options);
    const response = await f.remove();
    assert.equal(response.status, 200);
    assert.equal(f.intents().length, 1);
    assert.equal(f.intents()[0].dealId, target.dealId);
    const text = await response.text();
    assert.match(text, /gespeichert|vorgemerkt|nachgeholt|erneut/i);
    assert.doesNotMatch(text, /Workflow l[aä]euft jetzt|Entfernung abgeschlossen/i);
  });
}

test('persistence failure is never accepted and never reaches GitHub', async t => {
  const f = fixture(t, { failWrite: true });
  assert.equal((await f.remove()).status, 502);
  assert.equal(f.calls.length, 0);
  assert.equal(f.values.size, 0);
});

test('authenticated admin removal shares the same durable queue and retains its explicit pause', async t => {
  const f = fixture(t, { dispatchStatus: 503 });
  const request = () => new Request('https://test/api/deals/admin/remove', {
    method: 'POST', body: JSON.stringify(target),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${f.env.ADMIN_API_TOKEN}` },
  });
  const accepted = await worker.fetch(request(), f.env);
  assert.equal(accepted.status, 200);
  const body = await accepted.json();
  assert.equal(body.workflow.queued, true);
  assert.equal(body.workflow.dispatched, false);
  assert.equal(f.intents().length, 1);
  f.env.LIVE_DEAL_REMOVALS_ENABLED = '0';
  const before = f.writes.length;
  const paused = await worker.fetch(request(), f.env);
  assert.equal((await paused.json()).paused, true);
  assert.equal(f.writes.length, before);
  assert.equal(f.calls.length, 1);
});

test('signed Slack interaction persists removal before acknowledging a failed dispatch', async t => {
  const f = fixture(t, { dispatchStatus: 503 });
  const body = new URLSearchParams({ payload: JSON.stringify({ actions: [{
    action_id: 'freefinder_remove_deal', value: JSON.stringify(target),
  }] }) }).toString();
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = `v0=${createHmac('sha256', f.env.SLACK_SIGNING_SECRET).update(`v0:${timestamp}:${body}`).digest('hex')}`;
  const response = await worker.fetch(new Request('https://test/api/slack/interactions', { method: 'POST', body,
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-slack-request-timestamp': timestamp, 'x-slack-signature': signature },
  }), f.env);
  assert.equal(response.status, 200);
  assert.equal(f.intents().length, 1);
  assert.equal(f.calls[0].persistedBeforeRequest[0].dealId, target.dealId);
  const result = await response.json();
  assert.equal(result.response_type, 'ephemeral');
  assert.match(result.text, /gespeichert|vorgemerkt|nachgeholt|erneut/i);
  assert.doesNotMatch(result.text, /Workflow l[aä]euft jetzt|Entfernung abgeschlossen/i);
});

test('intent proof requires internal authentication and binds the exact persisted request', async t => {
  const f = fixture(t);
  await f.remove();
  const [intent] = f.intents();
  for (const token of ['', 'wrong-token']) assert.equal((await f.check(intent.requestId, token)).status, 401);
  const response = await f.check(intent.requestId);
  assert.equal(response.status, 200);
  const proof = await response.json();
  assert.equal(proof.active, true);
  assert.equal(proof.requestId, intent.requestId);
  assert.equal(proof.dealId, target.dealId);
  assert.equal(proof.dealUrl, target.dealUrl);
  assert.doesNotMatch(JSON.stringify(proof), /offline-github|offline-sync|offline-link/);
});

test('explicit signed restoration supersedes an older removal before dispatching the restore', async t => {
  const f = fixture(t);
  await f.remove();
  const requestId = f.intents()[0].requestId;
  // Distinguish user decision order even when both requests execute in one millisecond.
  await new Promise(resolve => setTimeout(resolve, 2));
  const response = await worker.fetch(f.signedRequest('restore-link', {
    dealId: target.dealId, url: target.dealUrl, title: target.title, brand: target.brand,
  }), f.env);
  assert.equal(response.status, 200);
  assert.match(f.calls.at(-1).url, /\/live-deal-edit\.yml\/dispatches$/);
  const proof = await (await f.check(requestId)).json();
  assert.equal(proof.active, false, 'a successful later restore must prevent the old removal from being retried');
});

test('ordinary live text editing does not supersede a prior explicit removal', async t => {
  const f = fixture(t);
  await f.remove();
  const requestId = f.intents()[0].requestId;
  const response = await worker.fetch(f.signedRequest('edit-link', { dealId: target.dealId }, 'POST', true, {
    title: 'Updated display text', brand: target.brand, url: target.dealUrl,
    category: 'essen', type: 'bogo', description: 'Updated description',
    validOn: '', validFrom: '', validUntil: '', expiryDisplayText: '',
  }), f.env);
  assert.equal(response.status, 200);
  assert.equal((await (await f.check(requestId)).json()).active, true);
});
