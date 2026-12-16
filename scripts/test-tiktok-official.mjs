import test from 'node:test';
import assert from 'node:assert/strict';
import { collectOfficial, takeApiInputs } from '../scraper/tiktok-official.js';
import { importTikTokBrowserPosts } from './import-tiktok-browser-posts.mjs';

// Each run supplies its own transport, clock, credentials and wait function.
const now = new Date('2026-11-23T12:00:00Z');
const day = 86_400_000;
const seconds = +now / 1000 - 3600;
const caption = 'Zweiter Kaffee gratis bei Cafe Milano. Kaiserstraße 105, 1070 Wien. Gültig bis 30.11.2026.';
const id = n => String((BigInt(seconds) << 32n) | BigInt(n));
const url = n => 'https://www.tiktok.com/@cafemilano/video/' + id(n);
const post = { url: url(1), caption, createTime: seconds };
const display = 'fixture-private-display';
const organic = 'fixture-private-organic';
const discovery = 'fixture-private-discovery';
const open = data => Response.json({ data, error: { code: 'ok' } });
const business = data => Response.json({ data, code: 0 });
const video = { id: id(1), share_url: url(1) + '?tracking=fixture-private-url',
  video_description: caption, create_time: seconds };
const displayPage = () => open({ videos: [video], has_more: false });
const embed = (n, changes = {}) => Response.json({ provider_name: 'TikTok', type: 'video',
  author_url: 'https://www.tiktok.com/@cafemilano', embed_product_id: id(n), title: caption, ...changes });
const browserReport = { apiDiscovery: {}, searchDiscovery: {} };

async function run(options = {}, reply = () => { throw Error('unexpected-mock-request'); }) {
  const calls = [], waits = [];
  const result = await collectOfficial({ now, browserReport, ...options, clock: () => options.now || now,
    wait: async delay => { waits.push(delay); },
    fetchImpl: async (target, init) => {
      const request = { url: new URL(target), ...init, headers: new Headers(init.headers) };
      calls.push(request);
      return reply(request, calls.length);
    },
  });
  assert.doesNotMatch(JSON.stringify(result), /fixture-private|access_token|client_secret|Bearer /);
  for (const request of calls) {
    assert.equal(request.credentials, 'omit');
    assert.equal(request.redirect, 'manual');
    assert.equal(request.headers.has('cookie'), false);
    assert.doesNotMatch(request.url.href, /fixture-private/);
  }
  return { ...result, calls, waits };
}

test('Display evidence reaches the existing Vienna review importer once, without an approval', async () => {
  const env = { TIKTOK_DISPLAY_ACCESS_TOKEN: ' ' + display + ' ', KEEP: 'untouched' };
  const inputs = takeApiInputs(env);
  assert.deepEqual(env, { KEEP: 'untouched' });
  const { calls, report, posts } = await run({ inputs, publicLinks: [url(1)] }, displayPage);
  assert.deepEqual(calls.map(c => c.url.pathname), ['/v2/video/list/']);
  assert.equal(calls[0].headers.get('authorization'), 'Bearer ' + display);
  assert.deepEqual(posts, [post]);
  assert.equal(report.completePosts, 1);
  assert.equal(report.distinctVideoLinks, 1);
  assert.equal(report.lanes.display.status, 'completed');
  assert.equal(JSON.stringify(report).includes(caption), false);
  const imported = importTikTokBrowserPosts(posts, { now });
  assert.equal(imported.counts.accepted, 1);
  assert.equal(imported.added[0].brand, 'Cafe Milano');
  assert.equal(imported.added[0].sourcePublishedAt, new Date(seconds * 1000).toISOString());
  assert.equal(imported.added[0].approvedAt, undefined);
  assert.equal(importTikTokBrowserPosts(posts, { now, previous: imported.added }).counts.duplicate, 1);
});

test('without credentials oEmbed verifies permitted links but cannot prove a publication date', async () => {
  const publicLinks = [url(1), url(1), url(2), url(3), url(4), url(5), url(6),
    url(7).replace('cafemilano', 'freefinder.at'), url(8).replace('cafemilano', 'vorteilsclub.wien'),
    url(9) + '?token=fixture-private-link', url(10).replace('tiktok.com', 'tiktok.com.invalid')];
  const { calls, posts, report, waits } = await run({ publicLinks, permit: link => link !== url(6) }, (_, n) => {
    if (n === 1) return embed(1);
    if (n === 2) return embed(1); // Different video.
    if (n === 3) return embed(3, { html: '<blockquote cite="' + url(4) + '"></blockquote>' });
    if (n === 4) return embed(4, { provider_name: 'Other' });
    return new Response(null, { status: 410 });
  });
  assert.deepEqual(calls.map(c => c.url.searchParams.get('url')), [1, 2, 3, 4, 5].map(url));
  for (const c of calls) {
    assert.equal(c.url.origin + c.url.pathname, 'https://www.tiktok.com/oembed');
    assert.equal(c.method, 'GET');
    assert.equal(c.headers.has('authorization') || c.headers.has('access-token'), false);
  }
  assert.deepEqual(waits, [1200, 1200, 1200, 1200]);
  assert.deepEqual(posts, []);
  assert.equal(report.lanes.embed.unmatched, 4);
  assert.deepEqual(report.leads.map(row => [row.url, row.needs, row.embedVerified]), [[url(1), 'publication-date', true]]);
});

test('a saved embed check is keyed by ID for seven days and the eight-request cap survives oversized input', async () => {
  const publicLinks = Array.from({ length: 10 }, (_, n) => url(n + 1));
  const first = await run({ publicLinks, embedLimit: 99 }, (_, n) => embed(n));
  assert.equal(first.calls.length, 8);
  assert.equal(first.waits.length, 7);
  assert.equal(Object.keys(first.report.checked).length, 8);
  const input = { previous: first.report, publicLinks: [url(1).replace('cafemilano', 'renamed')] };
  assert.equal((await run({ ...input, now: new Date(+now + 7 * day - 1) })).calls.length, 0);
  assert.equal((await run({ ...input, now: new Date(+now + 7 * day) }, () => embed(1))).calls.length, 1);
});

test('Display and Mentions never join conflicting creators or dates and do not call the own-business route', async () => {
  for (const mismatch of [{}, { create_time: seconds - 1 }, { video_link: url(1).replace('cafemilano', 'other') }]) {
    const { calls, report, posts } = await run({ inputs: { display, organic, businessId: '01234' } }, (_, n) =>
      n === 1 ? displayPage() : business({ videos: [
        { item_id: id(1), video_link: url(1), create_time: seconds, caption, ...mismatch },
      ], has_more: false }));
    assert.deepEqual(calls.map(c => c.url.pathname), ['/v2/video/list/', '/open_api/v1.3/business/mention/video/list/']);
    assert.equal(calls[1].headers.get('access-token'), organic);
    assert.equal(calls[1].headers.has('authorization'), false);
    assert.equal(report.lanes.mentions.status, 'completed');
    const conflicts = Object.keys(mismatch).length ? 1 : 0;
    assert.equal(report.conflicts, conflicts);
    assert.deepEqual(posts, conflicts ? [] : [post]);
  }
});

test('Discovery uses only Austrian tag IDs and never forwards its token to public oEmbed', async () => {
  const { calls, report, posts } = await run({ inputs: { discovery, advertiserId: '12345' } }, (_, n) => {
    if (n === 1) return business({ list: [
      { hashtag_id: '412', hashtag_name: 'wienfood', top_country_list: ['AT'] },
      { hashtag_id: '413', hashtag_name: 'wien', top_country_list: ['DE'] },
    ] });
    if (n === 2) return business({ list: [{ hashtag_id: '412', top_video_list: [
      { video_id: id(1), share_url: url(1) }, { video_id: id(2) },
    ] }] });
    return embed(1);
  });
  assert.deepEqual(calls.map(c => c.url.pathname), ['/open_api/v1.3/discovery/trending_list/',
    '/open_api/v1.3/discovery/video_list/', '/oembed']);
  assert.deepEqual(calls.map(c => c.headers.get('access-token')), [discovery, discovery, null]);
  assert.equal(calls[1].url.searchParams.get('hashtag_ids'), '["412"]');
  assert.equal(report.lanes.discovery.records, 2);
  assert.deepEqual(posts, []);
  assert.equal(report.leads[0].needs, 'publication-date');
});

test('one library token covers both commercial queries and only exact author evidence completes a dated post', async () => {
  const inputs = { key: 'fixture-private-key', secret: 'fixture-private-secret' };
  const { calls, report, posts } = await run({ inputs }, ({ url: request }) => {
    if (request.pathname === '/v2/oauth/token/') return Response.json({ access_token: 'fixture-private-library' });
    if (request.pathname.endsWith('/commercial_content/query/')) return open({
      commercial_contents: [1, 2].map(n => ({ id: id(n), create_timestamp: seconds - day / 1000,
        video: { url: url(n) } })), has_more: false,
    });
    if (request.pathname.endsWith('/ad/query/')) return open({ ads: [], has_more: false });
    return request.searchParams.get('url') === url(1) ? embed(1) : embed(2, { author_url: 'https://www.tiktok.com/@other' });
  });
  assert.deepEqual(report.requests, { token: 1, commercial: 1, ads: 4, embed: 2 });
  assert.equal(new URLSearchParams(calls[0].body).get('client_secret'), inputs.secret);
  for (const c of calls.slice(1)) {
    assert.equal(c.headers.get('authorization'), c.url.pathname === '/oembed' ? null : 'Bearer fixture-private-library');
    assert.equal(c.body?.includes(inputs.secret) || false, false);
  }
  assert.deepEqual(posts, [{ ...post, createTime: seconds - day / 1000 }]);
  assert.equal(report.leads[0].url, url(2));
  assert.equal(report.leads[0].needs, 'caption');
});

test('browser holds block public lookups independently of an authorized Display read', async () => {
  const until = new Date(+now + day).toISOString();
  for (const prior of [null, {}, { ...browserReport, apiDiscovery: { nextRetryAt: until } },
    { ...browserReport, searchDiscovery: { postVisitStop: { retryAt: until } } },
    { ...browserReport, cloudSession: { accessPauseUntil: 'invalid' } }]) {
    const { calls, report, posts } = await run({ browserReport: prior, inputs: { display },
      publicLinks: [url(2)] }, displayPage);
    assert.deepEqual(calls.map(c => c.url.pathname), ['/v2/video/list/']);
    assert.equal(report.lanes.embed.status, 'paused');
    assert.deepEqual(posts, [post]);
  }
});

test('scheduled runs prefer renewable credentials over a stale one-off token and retain provider holds', async () => {
  const inputs = { key: 'fixture-private-key', secret: 'fixture-private-secret', library: 'fixture-private-old' };
  let previous;
  for (const slot of [0, 1]) {
    const fresh = 'fixture-private-new-' + slot;
    const { calls, report } = await run({ inputs, previous, now: new Date(+now + slot * day / 2) }, request => {
      if (request.url.pathname === '/v2/oauth/token/') return Response.json({ access_token: fresh, expires_in: 7200 });
      return open(request.url.pathname.endsWith('/ad/query/') ? { ads: [] } : { commercial_contents: [] });
    });
    assert.deepEqual(report.requests, { token: 1, commercial: 1, ads: 4 });
    assert.equal(calls[0].url.pathname, '/v2/oauth/token/');
    assert.equal(calls[0].headers.has('Authorization'), false);
    assert.ok(calls.slice(1).every(req => req.headers.get('Authorization') === 'Bearer ' + fresh));
    previous = report;
  }
  const denied = await run({ inputs }, () => new Response(null, { status: 403 }));
  assert.equal(denied.calls.length, 1);
  assert.equal(denied.calls[0].url.pathname, '/v2/oauth/token/');
  assert.equal(denied.report.lanes.commercial.status, 'access-denied');
  assert.equal(denied.report.lanes.ads.status, 'paused');
  assert.equal((await run({ inputs, previous: denied.report })).calls.length, 0);
});

test('country cursor replaces the failed optional username call without losing Vienna priority or ads', async () => {
  const media = [];
  const result = await run({ inputs: { library: 'fixture-private-test' }, privateMode: true,
    onMedia: item => media.push(item.hit.id), focusHandles: ['lokalwien'] }, request => {
    const body = JSON.parse(request.body);
    if (body.filters.creator_usernames) return new Response('fixture-private-refusal', {status: 400});
    if (request.url.pathname.endsWith('/ad/query/')) return open({ ads: [] });
    if (body.search_id) return open({ commercial_contents: [{id:2,creator:{username:'lokalwien'}}] });
    return open({ commercial_contents: [{id:1}],has_more:true,search_id:'fixture-private-page' });
  });
  assert.deepEqual(result.report.requests, { commercial: 2, ads: 2 });
  assert.equal(result.report.lanes.commercial.status, 'completed');
  assert.equal(result.report.lanes.commercial.focus.matchedRecords, 1);
  assert.equal(result.report.lanes.ads.status, 'completed');
  assert.deepEqual(media,['1','2']);
  assert.doesNotMatch(JSON.stringify(result.report),/lokalwien/);
});

test('failed continuation reports only numeric status and stage, stops the shared library and discards buffered media', async () => {
  for (const [status, reason] of [[400,'http-error'], [503,'http-error'], [403,'access-denied'], [429,'rate-limited']]) {
    const result = await run({ inputs: {library:'fixture-private-test'}, privateMode: true,
      onMedia: assert.fail, focusHandles:['lokalwien'] }, (_,n) => n===1 ?
      open({commercial_contents:[{id:1}],has_more:true,search_id:'fixture-private-page'}) :
      new Response('fixture-private-body',{status}));
    assert.equal(result.calls.length,2);
    assert.equal(result.report.lanes.commercial.status,reason);
    assert.equal(result.report.lanes.ads.status,'paused');
    assert.equal(result.report.lanes.commercial.records,0);
    if (reason === 'http-error') assert.deepEqual(result.report.lanes.commercial.failure,
      {httpStatus:status,request:2,stage:'continuation'});
    else assert.equal(result.report.holds.library,new Date(+now + day).toISOString());
  }
});

test('a standalone library token still works without a configured key pair', async () => {
  const inputs = { library: 'fixture-private-test' };
  const { calls, report } = await run({ inputs }, request =>
    open(request.url.pathname.endsWith('/ad/query/') ? { ads: [] } : { commercial_contents: [] }));
  assert.deepEqual(report.requests, { commercial: 1, ads: 4 });
  assert.ok(calls.every(req => req.headers.get('Authorization') === 'Bearer ' + inputs.library));
});

test('a provider hold also prevents token exchange on the same host until the exact deadline', async () => {
  const inputs = { display, key: 'fixture-private-key', secret: 'fixture-private-secret' };
  const first = await run({ inputs }, () => new Response(null, { status: 429, headers: { 'Retry-After': '172800' } }));
  assert.equal(first.calls.length, 1);
  assert.equal(first.report.lanes.display.status, 'rate-limited');
  assert.equal(first.report.lanes.commercial.status, 'paused');
  assert.equal(first.report.lanes.ads.status, 'paused');
  const until = +now + 2 * day;
  assert.equal(first.report.holds.display, new Date(until).toISOString());
  const previous = first.report;
  const early = await run({ inputs, previous, now: new Date(until - 1) });
  assert.equal(early.calls.length, 0);
  const resumed = await run({ inputs: { display }, previous, now: new Date(until) }, displayPage);
  assert.deepEqual(resumed.posts, [post]);
  assert.equal(resumed.calls.length, 1);
});

test('invalid saved evidence stops before requests, and transport errors expose no provider text', async () => {
  for (const previous of [{}, { version: 1, holds: { display: 'bad-date' }, checked: {} },
    { version: 1, holds: {}, checked: { invalid: +now } }]) {
    await assert.rejects(run({ inputs: { display }, previous }), /invalid-/);
  }
  const { report, posts } = await run({ inputs: { display } }, () => { throw Error('fixture-private-detail'); });
  assert.equal(report.lanes.display.status, 'transport-error');
  assert.deepEqual(posts, []);
});
