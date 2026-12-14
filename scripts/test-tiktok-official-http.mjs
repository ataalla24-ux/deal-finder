import test from 'node:test';
import assert from 'node:assert/strict';
import { groups, officialClient, TikTokApiError } from '../scraper/tiktok-official-http.js';

const now = new Date('2026-12-14T01:00:00Z');
const after = seconds => new Date(+now + seconds * 1000).toISOString();
const dummy = 'private-fixture-marker';
const open = 'https://open.tiktokapis.com';
const business = 'https://business-api.tiktok.com';
const cases = {
  display: [open, 'POST', '/v2/video/list/', 3],
  commercial: [open, 'POST', '/v2/research/adlib/commercial_content/query/', 4],
  ads: [open, 'POST', '/v2/research/adlib/ad/query/', 4],
  token: [open, 'POST', '/v2/oauth/token/', 1],
  discovery: [business, 'GET', '/open_api/v1.3/discovery/trending_list/', 4],
  mentions: [business, 'GET', '/open_api/v1.3/business/mention/video/list/', 3],
  embed: ['https://www.tiktok.com', 'GET', '/oembed', 8],
};
const config = kind => {
  const [, method, path] = cases[kind];
  if (kind === 'token') return { method, path, body: { client_secret: dummy + '&+', grant_type: 'client_credentials' } };
  if (kind === 'embed') return { method, path, query: { url: 'https://www.tiktok.com/@fixture/video/7700000000000000001' } };
  return { method, path, query: { fields: 'id,name' }, ...(method === 'POST' ? { body: { max_count: 10 } } : {}) };
};
const expectError = reason => error => {
  assert.ok(error instanceof TikTokApiError);
  assert.equal(error.reason, reason);
  assert.equal(error.message, reason);
  assert.ok(!JSON.stringify(error).includes(dummy));
  return true;
};
const throttled = retry => new Response(null, { status: 429, headers: retry === null ? {} : { 'Retry-After': retry } });

function fixture(reply, holds = {}, clock = () => now) {
  const calls = [], requests = {};
  const client = officialClient({ holds, requests, clock, fetchImpl: async (url, options) => {
    calls.push({ url: new URL(url), options });
    return reply(calls.length);
  } });
  const run = (kind = 'display', override = {}, token = dummy) => client.bind(kind, token)({ ...config(kind), ...override });
  return { ...client, calls, requests, holds, run };
}

test('all endpoints bind their host, verb, auth scheme and independent call budget', async () => {
  assert.deepEqual(Object.keys(groups).sort(), Object.keys(cases).sort());
  for (const [kind, [host, method, path, budget]] of Object.entries(cases)) {
    const data = { result: true };
    const payload = kind === 'token' ? { access_token: dummy } : kind === 'embed' ? data
      : host === open ? { error: { code: 'ok' }, data } : { code: 0, data };
    const f = fixture(() => Response.json(payload));
    for (let i = 0; i < budget; i++) {
      assert.deepEqual(await f.run(kind), kind === 'token' ? dummy : data);
    }
    await assert.rejects(f.run(kind), expectError('request-budget'));
    assert.equal(f.calls.length, budget);
    assert.deepEqual(f.requests, { [kind]: budget });
    for (const { url, options } of f.calls) {
      assert.equal(url.origin, host);
      assert.equal(url.pathname, path);
      assert.equal(url.href.includes(dummy), false);
      assert.equal(options.method, method);
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'manual');
      assert.ok(options.signal instanceof AbortSignal);
      const headers = new Headers(options.headers);
      assert.equal(headers.get('Authorization'), host === open && kind !== 'token' ? 'Bearer ' + dummy : null);
      assert.equal(headers.get('Access-Token'), host === business ? dummy : null);
      assert.equal(headers.get('Cookie'), null);
      if (kind === 'token') {
        assert.equal(headers.get('Content-Type'), 'application/x-www-form-urlencoded');
        assert.equal(new URLSearchParams(options.body).get('client_secret'), dummy + '&+');
      } else if (method === 'POST') {
        assert.equal(headers.get('Content-Type'), 'application/json');
        assert.deepEqual(JSON.parse(options.body), config(kind).body);
      } else assert.equal(options.body, undefined);
    }
  }
});

test('invalid routes, cross-service paths, credentials in query keys and malformed tokens never reach fetch', async () => {
  const f = fixture(assert.fail);
  for (const kind of ['business', 'unknown', '__proto__', 'constructor']) assert.throws(() => f.bind(kind), expectError('invalid-route'));
  for (const path of ['//example.invalid/v2/video/list/', '/v2/video/list/?fields=id', '/v2/oauth/token/',
    'https://example.invalid/', config('ads').path, config('commercial').path]) {
    await assert.rejects(f.run('display', { path }), expectError('invalid-route'));
  }
  await assert.rejects(f.run('ads', { method: 'GET' }), expectError('invalid-route'));
  await assert.rejects(f.run('mentions', { body: {} }), expectError('invalid-route'));
  for (const kind of ['mentions', 'discovery']) {
    await assert.rejects(f.run(kind, { path: '/open_api/v1.3/business/video/list/' }), expectError('invalid-route'));
  }
  for (const query of [{ access_token: dummy }, { client_secret: dummy }, { password: dummy }, { fields: 'x'.repeat(2001) },
    { Fields: 'a' }, { fields: ['id'] }]) await assert.rejects(f.run('display', { query }), expectError('invalid-query'));
  for (const token of ['', ' ', null, 'x y', 'x\nfixture']) await assert.rejects(f.run('display', {}, token), expectError('invalid-token'));
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.requests, {});
});

test('redirect responses, non-200 successes and transport errors stop their group without leaking details', async () => {
  for (const [reply, reason] of [
    [() => new Response(dummy, { status: 307, headers: { location: 'https://example.invalid/' + dummy } }), 'http-error'],
    [() => ({ status: 200, ok: true, redirected: true, headers: new Headers() }), 'http-error'],
    [() => new Response(null, { status: 204 }), 'http-error'],
    [() => new Response(dummy, { status: 503 }), 'http-error'],
    [() => { throw new Error(dummy); }, 'transport-error'],
    [() => Response.json({ error: { code: 'unexpected', message: dummy } }), 'api-error'],
  ]) {
    const f = fixture(reply);
    await assert.rejects(f.run('commercial'), expectError(reason));
    await assert.rejects(f.run('ads'), expectError('paused'));
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.requests, { commercial: 1 });
    assert.ok(!JSON.stringify(f.holds).includes(dummy));
  }
});

test('removed embeds return null but never suppress a provider stop', async () => {
  const f = fixture(n => new Response(null, { status: n === 1 ? 404 : 410, headers: n === 3 ? { 'Retry-After': '60' } : {} }));
  assert.equal(await f.run('embed'), null);
  assert.equal(await f.run('embed'), null);
  await assert.rejects(f.run('embed'), expectError('rate-limited'));
  assert.deepEqual(f.holds, { embed: after(86400) });
});

test('OAuth rejects missing, empty and contradictory tokens and never returns supplier diagnostics', async () => {
  for (const payload of [{}, { access_token: ' ' }, { error: 'invalid_client', error_description: dummy, access_token: dummy }]) {
    const f = fixture(() => Response.json(payload));
    await assert.rejects(f.run('token'), expectError('token-failed'));
    await assert.rejects(f.run('commercial'), expectError('paused'));
    assert.equal(f.calls.length, 1);
    assert.equal(f.paused('mentions'), false);
  }
});

test('a later job honors saved holds up to their inclusive restart instant', async () => {
  const first = fixture(() => throttled('0'));
  await assert.rejects(first.run('ads'), expectError('rate-limited'));
  assert.equal(first.holds.library, after(86400));
  const resumed = fixture(() => Response.json({ error: { code: 'ok' }, data: { ads: [] } }),
    { ...first.holds }, () => new Date(after(86400)));
  const early = fixture(assert.fail, { ...first.holds }, () => new Date(+now + 86400000 - 1));
  await assert.rejects(early.run('ads'), expectError('paused'));
  assert.equal(early.calls.length, 0);
  assert.deepEqual(await resumed.run('ads'), { ads: [] });
  assert.equal(resumed.calls.length, 1);
});

test('bare i64s keep every digit and normal numbers and quoted text preserve their types', async () => {
  const f = fixture(() => new Response('{"error":{"code":"ok"},"data":{"id":7700000000000000001,"small":27,"text":"7700000000000000002"}}'));
  assert.deepEqual(await f.run(), { id: '7700000000000000001', small: 27, text: '7700000000000000002' });
});

test('invalid JSON, malformed envelopes and oversized replies fail without echoing the payload', async () => {
  for (const [reply, reason] of [
    [() => new Response(dummy), 'invalid-reply'],
    [() => Response.json([]), 'invalid-reply'],
    [() => Response.json({ error: { code: 'ok' }, data: [] }), 'invalid-reply'],
    [() => new Response('{"error":{"code":"ok"},"data":{"id":77777777777777777777777777}}'), 'invalid-reply'],
    [() => new Response(dummy, { headers: { 'content-length': '2097153' } }), 'invalid-reply'],
    [() => new Response(new Uint8Array(2097153)), 'reply-too-large'],
  ]) await assert.rejects(fixture(reply).run(), expectError(reason));
});

test('401 and 403 suspend the credential group and preserve other hosts', async () => {
  for (const status of [401, 403]) {
    const f = fixture(() => new Response(dummy, { status }));
    await assert.rejects(f.run('mentions'), expectError('access-denied'));
    assert.deepEqual(f.holds, { organic: after(86400) });
    await assert.rejects(f.run('mentions'), expectError('paused'));
    assert.equal(f.paused('display'), false);
    assert.equal(f.calls.length, 1);
  }
});

test('a Retry-After starts at receipt even on HTTP 200 and never shortens a longer or unresolved peer hold', async () => {
  let time = now;
  for (const prior of ['review', after(864000)]) {
    time = now;
    const f = fixture(() => {
      time = new Date(after(300));
      return Response.json({ error: { code: 'ok' }, data: {} }, { headers: { 'Retry-After': '172800' } });
    }, { library: prior }, () => time);
    await assert.rejects(f.run(), expectError('rate-limited'));
    assert.deepEqual(f.holds, { display: after(173100), library: prior });
    assert.equal(f.paused('token'), true);
    assert.equal(f.paused('mentions'), false);
  }
});

test('HTTP 429 and API rate-limit codes hold all routes on their host', async () => {
  for (const [kind, reply, expected] of [
    ['display', () => throttled(null), { display: after(86400), library: after(86400) }],
    ['ads', () => throttled(new Date(after(172800)).toUTCString()), { display: after(172800), library: after(172800) }],
    ['commercial', () => Response.json({ error: { code: 'rate_limit_exceeded' } }), { display: after(86400), library: after(86400) }],
    ['mentions', () => Response.json({ code: 40100 }), { organic: after(86400), discovery: after(86400) }],
    ['token', () => Response.json({ error: 'rate_limit_exceeded' }), { display: after(86400), library: after(86400) }],
  ]) {
    const f = fixture(reply);
    await assert.rejects(f.run(kind), expectError('rate-limited'));
    assert.deepEqual(f.holds, expected);
    assert.equal(f.paused('embed'), false);
  }
});

test('unreadable Retry-After, impossible dates and numeric overflow require review even in a fresh client', async () => {
  for (const retry of ['', 'not a date', '-100', '9999999999999999999999', 'bad, 31 Feb 2027']) {
    const f = fixture(() => throttled(retry));
    await assert.rejects(f.run(), expectError('rate-limited'));
    assert.deepEqual(f.holds, { display: 'review', library: 'review' });
    const later = fixture(assert.fail, f.holds, () => new Date(after(864000)));
    await assert.rejects(later.run('token'), expectError('paused'));
    assert.equal(later.calls.length, 0);
  }
});

test('concurrent limits cannot replace a longer or unresolved hold with a shorter one', async () => {
  for (const [first, expected] of [['432000', after(432000)], ['invalid', 'review']]) {
    const f = fixture(n => throttled(n === 1 ? first : '1'));
    await Promise.all([assert.rejects(f.run(), expectError('rate-limited')), assert.rejects(f.run(), expectError('rate-limited'))]);
    assert.deepEqual(f.holds, { display: expected, library: expected });
  }
});
