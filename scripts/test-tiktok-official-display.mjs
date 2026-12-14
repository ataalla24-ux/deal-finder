import assert from 'node:assert/strict';
import test from 'node:test';
import { collectDisplay } from '../scraper/tiktok-official-display.js';

const now = new Date('2026-12-14T12:00:00Z');
const seconds = +now / 1000;
const week = 7 * 86400;
const url = id => 'https://www.tiktok.com/@cafe.fixture/video/' + id;
function video(index, changes = {}) {
  const id = String(7711000000000000000n + BigInt(index));
  return { id, share_url: url(id), video_description: 'Gratis Kaffee in Wien',
    create_time: seconds - index, ...changes };
}

test('only the authorized list fields are requested and only original public video data returned', async () => {
  const item = video(1);
  const rows = await collectDisplay({ now, call: async options => {
    assert.deepEqual(options, { path: '/v2/video/list/', method: 'POST',
      query: { fields: 'id,share_url,video_description,create_time' }, body: { max_count: 20 } });
    return { videos: [{ ...item, share_url: item.share_url + '/?tracking=private-marker',
      title: 'private-marker', cover_image_url: 'private-marker' }], has_more: false };
  } });
  assert.deepEqual(rows, [{ id: item.id, url: item.share_url, caption: item.video_description, createTime: seconds - 1 }]);
});

test('the rolling seven-day interval uses source seconds including both boundaries', async () => {
  const videos = [video(0), video(1, { create_time: seconds - week }), video(2, { create_time: seconds - week - 1 }),
    video(3, { create_time: seconds + 1 }), video(4, { create_time: +now }), video(5, { create_time: seconds - 0.1 }),
    video(6, { create_time: undefined }), video(7, { create_time: String(seconds) })];
  const hits = await collectDisplay({ now, call: async () => ({ videos, has_more: false }) });
  assert.deepEqual(hits.map(hit => hit.id), [videos[0].id, videos[1].id]);
});

test('no title fallback, ID reconstruction, ambiguous URLs or foreign domains', async () => {
  const v = video(1);
  const videos = [
    { ...v, id: Number(v.id) }, { ...v, id: undefined }, { ...v, video_description: '', title: 'Gratis #wien' },
    { ...v, video_description: '  ' }, { ...v, video_description: undefined, title: 'Gratis #wien' },
    ...[undefined, url(video(2).id), v.share_url.replace('tiktok.com', 'tiktok.com.invalid'),
      v.share_url.replace('www.', 'marker@www.'), v.share_url.replace('https:', 'http:'),
      v.share_url.replace('/video/', '/photo/'), v.share_url + '/extra', 'https://www.tiktok.com/embed/' + v.id,
      'https://vm.tiktok.com/example'].map(share_url => ({ ...v, share_url })),
  ];
  assert.deepEqual(await collectDisplay({ now, call: async () => ({ videos, has_more: false }) }), []);
});

test('pagination sends the server cursor in milliseconds, caps pages and items, and deduplicates by ID', async () => {
  const bodies = [];
  const rows = await collectDisplay({ now, call: async ({ body }) => {
    const page = bodies.length;
    bodies.push(body);
    return { videos: Array.from({ length: 21 }, (_, i) => video(page * 19 + i)),
      cursor: +now - (page + 1) * 19000, has_more: true };
  } });
  assert.deepEqual(bodies, [{ max_count: 20 }, { max_count: 20, cursor: +now - 19000 },
    { max_count: 20, cursor: +now - 38000 }]);
  assert.deepEqual(rows.map(row => row.id), Array.from({ length: 58 }, (_, i) => video(i).id));
});

test('an old, repeated or forward cursor cannot cause another request', async () => {
  for (const [cursor, expected] of [[+now - week * 1000, 1], [+now - 2000, 2], [+now - 1000, 2]]) {
    let calls = 0;
    await collectDisplay({ now, call: async () => ({ videos: [], has_more: true,
      cursor: ++calls === 1 && expected === 2 ? +now - 2000 : cursor }) });
    assert.equal(calls, expected);
  }
});

test('malformed data and API errors do not produce a misleading partial result', async () => {
  await assert.rejects(collectDisplay({ now: new Date(NaN), call: assert.fail }), /invalid-display-input/);
  await assert.rejects(collectDisplay({ now, call: async () => ({}) }), /invalid-display-videos/);
  await assert.rejects(collectDisplay({ now, call: async () => ({ videos: [], has_more: true }) }), /invalid-display-cursor/);
  let calls = 0;
  const denied = new Error('access-denied');
  await assert.rejects(collectDisplay({ now, call: async () => {
    if (++calls === 1) return { videos: [video(1)], has_more: true, cursor: +now - 1000 };
    throw denied;
  } }), error => error === denied);
  assert.equal(calls, 2);
});
