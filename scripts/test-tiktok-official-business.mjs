import test from 'node:test';
import assert from 'node:assert/strict';
import { collectBusiness } from '../scraper/tiktok-official-business.js';

const now = new Date('2026-12-14T10:00:00Z');
const end = +now / 1000;
const input = { kind: 'mentions', businessId: 'open-id_01', now, keywords: ['gratis Wien'] };
const id = '7595316737801538821';
const caption = '@demo 1+1 Kaffee #wien';
const url = 'https://www.tiktok.com/@cafe.wien/video/' + id;
const video = { item_id: id, caption, create_time: String(end - 30),
  video_link: 'https://www.tiktok.com/@/video/' + id, creator_handle_name: 'cafe.wien' };
const collect = videos => collectBusiness({ ...input, call: async () => ({ videos, has_more: false }) });

test('only GET authorized public mentions, pass documented string parameters and retain only post data', async () => {
  const calls = [];
  const hits = await collectBusiness({ ...input, call: async request => {
    calls.push(request);
    return { videos: [{ ...video, likes: 1, extra: 'discard' }], has_more: false, cursor: 100 };
  } });
  assert.deepEqual(calls, [{ path: '/open_api/v1.3/business/mention/video/list/', method: 'GET', query: {
    business_id: input.businessId, sort_field: 'CREATE_TIME', sort_type: 'DESC',
    fields: '["item_id","video_link","creator_handle_name","caption","create_time"]',
    number_of_days: '7', max_count: '100',
  } }]);
  assert.deepEqual(hits, [{ id, url, caption, createTime: end - 30 }]);
});

test('never invent an author or substitute the mentioned business for the creator', async () => {
  const generic = { ...video, creator_handle_name: undefined };
  assert.deepEqual(await collect([generic]), [{ id, caption, createTime: end - 30 }]);
  assert.deepEqual(await collect([generic, { ...generic, video_link: url + '?tracking=discard' }]),
    [{ id, url, caption, createTime: end - 30 }]);
  assert.deepEqual(await collect([{ ...video, creator_handle_name: '@cafe.wien' }]),
    [{ id, url, caption, createTime: end - 30 }]);
});

test('reject inconsistent identities, malformed links, unsafe IDs, nonpublic, undated or stale rows', async () => {
  const patches = [{ item_id: Number(id) }, { item_id: '7595316737801538822' },
    { video_link: url.replace('tiktok.com', 'tiktok.com.invalid') }, { video_link: url.replace('cafe.wien', 'other') },
    { creator_handle_name: 'bad/handle' }, { is_private: true }, { visibility: 'FRIENDS' },
    { media_type: 'PHOTO' }, { caption: ' ' }, { create_time: null }, { create_time: [end] },
    { create_time: end * 1000 }, { create_time: end + 1 }, { create_time: end - 7 * 86400 - 1 }];
  assert.deepEqual(await collect([null, ...patches.map(patch => ({ ...video, ...patch }))]), []);
  for (const create_time of [end, end - 7 * 86400]) {
    assert.equal((await collect([{ ...video, create_time }]))[0].createTime, create_time);
  }
});

test('honor short or empty pages, forward exact cursors, deduplicate and cap at three requests', async () => {
  const cursors = [];
  const hits = await collectBusiness({ ...input, call: async ({ query }) => {
    cursors.push(query.cursor);
    return { videos: cursors.length === 2 ? [] : [video], has_more: true, cursor: cursors.length * 20 };
  } });
  assert.deepEqual(cursors, [undefined, '20', '40']);
  assert.deepEqual(hits, [{ id, url, caption, createTime: end - 30 }]);
});

test('invalid inputs and unsupported account reads make no requests', async () => {
  let calls = 0;
  for (const patch of [{ kind: 'business' }, { kind: 'other' }, { now: new Date(NaN) },
    { businessId: ' ' }, { businessId: 123 }, { businessId: 'a&other=x' }]) {
    await assert.rejects(collectBusiness({ ...input, ...patch, call: async () => { calls++; } }),
      /invalid-business-input|unsupported-business-kind/);
  }
  assert.equal(calls, 0);
});

test('fail on malformed pages or a stalled cursor, propagate provider errors without retry', async () => {
  await assert.rejects(collectBusiness({ ...input, call: async () => ({ videos: [] }) }), /invalid-mentions-page/);
  let calls = 0;
  await assert.rejects(collectBusiness({ ...input, call: async () => {
    calls++;
    return { videos: [video], has_more: true, cursor: 3 };
  } }), /invalid-mentions-cursor/);
  assert.equal(calls, 2);
  const failure = new Error('provider-stop');
  await assert.rejects(collectBusiness({ ...input, call: async () => { calls++; throw failure; } }),
    error => error === failure);
  assert.equal(calls, 3);
});
