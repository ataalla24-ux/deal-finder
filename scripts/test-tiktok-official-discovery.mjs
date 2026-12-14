import assert from 'node:assert/strict';
import test from 'node:test';
import { collectDiscovery } from '../scraper/tiktok-official-discovery.js';

const now = new Date('2026-12-14T12:00:00Z');
const options = { now, keywords: ['Wien gratis Kaffee', 'Vienna food'], advertiserId: '1234567890123456789' };
const base = { advertiser_id: options.advertiserId, discovery_type: 'HASHTAG', country_code: 'AT', date_range: '7DAY' };
const tag = (id, name, countries = ['AT']) => ({ hashtag_id: id, hashtag_name: name, top_country_list: countries });
const posts = (id, ...videos) => ({ hashtag_id: id, top_video_list: videos });
const id = '7711000000000000001';
const url = 'https://www.tiktok.com/@fixture/video/' + id;

test('only Vienna hashtags with AT among their top countries trigger a video lookup', async () => {
  const calls = [];
  const rows = await collectDiscovery({ ...options, call: async request => {
    calls.push(request);
    if (calls.length === 1) return { filter_info: { country_code: 'AT' }, list: [
      tag('1', '#Wien', ['DE', 'AT']), tag('2', 'wien_gratis_kaffee'), tag('3', 'ViennaFood'),
      tag('4', 'gratis'), tag('5', 'Wiener_Neustadt'), tag('6', 'ViennaVA'), tag('7', 'Wien', ['DE']),
      tag('8', 'WienVorteilsclub'), tag('9', 'Wien', 'AT'), tag('2', '#WienGratisKaffee'),
      tag(123, 'Wien'), { hashtag_id: '10', hashtag_name: 'Wien' },
    ] };
    return { list: [posts('2', { video_id: id, share_url: url + '?tracking=private-marker',
      description: 'private-marker', create_time: 123, advertiser: 'private-marker' })] };
  } });
  assert.deepEqual(calls, [
    { path: '/open_api/v1.3/discovery/trending_list/', method: 'GET', query: { ...base, category_name: 'ALL' } },
    { path: '/open_api/v1.3/discovery/video_list/', method: 'GET', query: { ...base, hashtag_ids: '["2","3","1"]' } },
  ]);
  assert.deepEqual(rows, [{ id, url }]);
});

test('no country fallback and no requests for videos without Austrian tag evidence', async () => {
  let calls = 0;
  assert.deepEqual(await collectDiscovery({ ...options, call: async ({ query }) => {
    assert.equal(++calls, 1);
    assert.equal(query.country_code, 'AT');
    return { list: [tag('1', 'wienfood', ['US']), tag('2', 'salzburg')] };
  } }), []);
  assert.equal(calls, 1);
  await assert.rejects(collectDiscovery({ ...options, call: async () => ({
    filter_info: { country_code: 'US' }, list: [tag('1', 'wienfood')],
  }) }), /unexpected-discovery-filters/);
});

test('IDs stay exact across hashtags, share links add no unverified fields or dates', async () => {
  const other = '7711000000000000002';
  const linkOnly = '7711000000000000003';
  const rows = await collectDiscovery({ ...options, call: async ({ query }) => query.hashtag_ids
    ? { list: [
      posts('1', { video_id: id }, { video_id: other, share_url: 'https://www.tiktok.com.invalid/@bad/video/' + other }),
      posts('2', { video_id: id, share_url: url }, { share_url: url.replace(id, linkOnly) },
        { video_id: '7711000000000000004', share_url: url }, { video_id: Number(id) }, { video_id: 'x' }),
      posts('4', { video_id: '7711000000000000005' }),
      { ...posts('3', { video_id: '7711000000000000006' }), hashtag_name: 'different' },
    ] }
    : { list: [tag('1', 'wien'), tag('2', 'vienna'), tag('3', 'wienliebe')] } });
  assert.deepEqual(rows, [{ id, url }, { id: other }, { id: linkOnly, url: url.replace(id, linkOnly) }]);
});

test('four calls at most, ten IDs per batch and twenty results per requested hashtag', async () => {
  const ids = [];
  let calls = 0;
  const rows = await collectDiscovery({ ...options, call: async ({ query }) => {
    calls++;
    if (calls === 1) return { list: Array.from({ length: 41 }, (_, i) => tag(String(i + 1), 'wienfood' + i)) };
    const batch = JSON.parse(query.hashtag_ids);
    assert.equal(batch.length, 10);
    ids.push(...batch);
    const videos = batch.map(key => posts(key, ...Array.from({ length: 21 }, (_, i) => ({
      video_id: String(7711000000000000000n + BigInt(key) * 100n + BigInt(i)),
    }))));
    return { list: [...videos, posts(batch[0], { video_id: id })] };
  } });
  assert.equal(calls, 4);
  assert.equal(new Set(ids).size, 30);
  assert.equal(rows.length, 600);
});

test('validation precedes requests and transport errors stop all further work', async () => {
  for (const patch of [{ advertiserId: '' }, { advertiserId: 123 }, { now: new Date(NaN) }, { keywords: null }]) {
    await assert.rejects(collectDiscovery({ ...options, ...patch, call: assert.fail }), /invalid-discovery-input/);
  }
  await assert.rejects(collectDiscovery({ ...options, call: async () => ({}) }), /invalid-discovery-list/);
  const error = Object.assign(new Error('provider-stop'), { retryAt: '2026-12-16T00:00:00Z' });
  for (const failing of [1, 2]) {
    let calls = 0;
    await assert.rejects(collectDiscovery({ ...options, call: async () => {
      if (++calls === failing) throw error;
      return { list: Array.from({ length: 20 }, (_, i) => tag(String(i + 1), 'wien' + i)) };
    } }), caught => caught === error);
    assert.equal(calls, failing);
  }
});

test('daily Vienna discovery uses only the spare pair and deduplicates IDs across both windows', async () => {
  const calls = [];
  const other = '7711000000000000002';
  const rows = await collectDiscovery({ ...options, includeDaily: true, call: async request => {
    calls.push(request);
    const { date_range, hashtag_ids } = request.query;
    const daily = date_range === '1DAY';
    const filter_info = { date_range, discovery_type: 'HASHTAG', country_code: 'AT' };
    if (!hashtag_ids) return { filter_info, list: daily ? [
      tag('2', 'ViennaFood'), tag('3', 'WienVorteilsclub'), tag('4', 'Vienna', ['US']), tag('5', 'Wienerwald'),
    ] : [tag('1', 'wien')] };
    return { filter_info, list: daily ? [
      posts('2', { video_id: id, share_url: url + '?tracking=ignored' }, { video_id: other, share_url: url.replace(id,other) }),
      posts('1', { video_id: '7711000000000000003' }),
    ] : [posts('1', { video_id: id })] };
  } });
  assert.deepEqual(rows, [{ id, url }, { id: other, url: url.replace(id,other) }]);
  assert.deepEqual(calls.map(c=>c.query), [
    { ...base, category_name: 'ALL' }, { ...base, hashtag_ids: '["1"]' },
    { ...base, date_range: '1DAY', category_name: 'ALL' },
    { ...base, date_range: '1DAY', hashtag_ids: '["2"]' },
  ]);
  assert.ok(calls.every(c=>c.method === 'GET'));
});

test('the weekly path keeps all needed batches and never starts a daily lookup with just one request left', async () => {
  for (const count of [0,1,10,11,20,21,31]) {
    const windows = [];
    await collectDiscovery({ ...options, includeDaily: true, call: async ({query})=>{
      windows.push(query.date_range);
      if (query.hashtag_ids) return {list:[]};
      const n = query.date_range === '7DAY' ? count : 31;
      return { list: Array.from({length:n}, (_,i)=>tag(String(i+1),'wien'+i)) };
    } });
    const weekly = Math.min(4,1+Math.ceil(count/10));
    assert.deepEqual(windows, [...Array(weekly).fill('7DAY'), ...Array(weekly<=2 ? 2 : 0).fill('1DAY')]);
  }
});

test('daily response filter mismatches and transport holds fail immediately', async () => {
  const stop = Object.assign(new Error('provider-stop'), {retryAt:'2026-12-16T00:00:00Z'});
  for (const failAt of [3,4]) {
    for (const filter of [null,{date_range:'7DAY'},{country_code:'US'},{discovery_type:'VIDEO'}]) {
      let count=0;
      await assert.rejects(collectDiscovery({...options,includeDaily:true,call:async ({query})=>{
        if (++count===failAt) {
          if (!filter) throw stop;
          return {filter_info:filter,list:[]};
        }
        return {list:query.hashtag_ids?[posts('1',{video_id:id})]:[tag('1','Wien')]};
      }}), filter ? /unexpected-discovery-filters/ : error=>error===stop);
      assert.equal(count,failAt);
    }
  }
});
