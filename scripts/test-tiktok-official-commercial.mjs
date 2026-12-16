import assert from 'node:assert/strict';
import test from 'node:test';
import { collectCommercial } from '../scraper/tiktok-official-commercial.js';

const now = new Date('2027-01-03T00:10:00+01:00');
const range = { min: '20261226', max: '20270101' };
const video = 'https://www.tiktok.com/@fixture/video/7700000000000000001';
const adLink = 'https://library.tiktok.com/ads/detail/?ad_id=1923845247192304';
const signedMedia = 'https://cdn.invalid/video.mp4?signature=private-marker';
const collect = (kind, call, keywords = ['Wien']) => collectCommercial({ kind, now, call, keywords });

test('Ads searches distinct Vienna terms before pagination and uses complete UTC days at the year boundary', async () => {
  const calls = [];
  const hits = await collect('ads', async request => {
    calls.push(request);
    return { ads: [{ ad: { id: 1923845247192304, first_shown_date: 20261230, videos: [{ url: signedMedia }] },
      advertiser: { business_name: 'Beispiel GmbH', paid_by: 'Third party' } }],
      has_more: 'true', search_id: 'cursor-' + request.body.search_term };
  }, [' Wien ', 'WIEN', 'Wien Aktion', 'x'.repeat(51), '']);
  assert.deepEqual(hits, [{ id: '1923845247192304', advertiser: 'Beispiel GmbH' }]);
  assert.equal(calls.length, 4);
  for (const [i, request] of calls.entries()) {
    const term = i % 2 ? 'Wien Aktion' : 'Wien';
    assert.deepEqual(request, { path: '/v2/research/adlib/ad/query/', method: 'POST',
      query: { fields: 'ad.id,ad.videos,advertiser.business_name' },
      body: { max_count: 10, filters: { country_code_list: ['AT'], ad_published_date_range: range },
        search_term: term, search_type: 'exact_phrase', ...(i >= 2 ? { search_id: 'cursor-' + term } : {}) } });
  }
});

test('commercial posts use the creator country without unsupported keyword filters or invented captions', async () => {
  const timestamp = Date.parse('2026-12-29T12:15:00Z') / 1000;
  const hits = await collect('commercial', async request => {
    assert.deepEqual(request, { path: '/v2/research/adlib/commercial_content/query/', method: 'POST',
      query: { fields: 'id,create_timestamp,brand_names,videos' },
      body: { filters: { creator_country_code: 'AT', content_published_date_range: range }, max_count: 50 } });
    return { commercial_contents: [
      { id: 'v0ABC123', brand_names: ['Beispiel'], label: 'Paid partnership', create_timestamp: String(timestamp),
        videos: [{ url: signedMedia }, { url: video }] },
      { id: '7700000000000001234', video: { url: video }, create_date: '20261229' },
      { id: 49, creator: { username: 'fixture' }, videos: [{ id: '7700000000000000001', cover_image_url: video }] },
      { id: 7700000000000001234 }, { id: null }, {}, null,
    ], has_more: 'false' };
  });
  assert.deepEqual(hits, [
    { id: 'v0ABC123', advertiser: 'Beispiel', createTime: timestamp, url: video },
    { id: '7700000000000001234', url: video }, { id: '49' },
  ]);
});

test('only actual Unix seconds from the seven complete days are eligible as publication times', async () => {
  const first = Date.parse('2026-12-26T00:00:00Z') / 1000;
  const end = Date.parse('2027-01-02T00:00:00Z') / 1000;
  const values = [first - 1, first, end - 1, end, first * 1000, null, [first]];
  const hits = await collect('commercial', async () => ({
    commercial_contents: values.map((create_timestamp, n) => ({ id: n + 1, create_timestamp })),
  }));
  assert.deepEqual(hits, [{ id: '2', createTime: first }, { id: '3', createTime: end - 1 },
    { id: '5' }, { id: '6' }, { id: '7' }]);
});

test('a later duplicate can supply an explicit public link but never a synthesized link', async () => {
  const hits = await collect('commercial', async () => ({ commercial_contents: [
    { id: '7700000000000001234', videos: [{ url: signedMedia }] },
    { id: 7700000000000001234n, videos: [{ url: video }] },
  ] }));
  assert.deepEqual(hits, [{ id: '7700000000000001234', url: video }]);
});

test('drops CDN, mismatched library, tracking, credentialed and foreign URLs but keeps source IDs', async () => {
  const links = [adLink, signedMedia, video.replace('https:', 'http:'), video.replace('www.', 'www.tiktok.com.evil.'),
    video + '?signature=private-marker', video.replace('www.', 'user:password@www.'), adLink, adLink + '&evil=1',
    'https://www.tiktok.com/login', video];
  const ads = links.map((url, n) => ({ ad: { id: String(1923845247192304 + n), videos: [{ url }] } }));
  const hits = await collect('ads', async () => ({ ads }));
  assert.equal(hits.length, 10);
  assert.deepEqual(hits.filter(row => row.url).map(row => row.url), [adLink, video]);
  assert.doesNotMatch(JSON.stringify(hits), /private-marker|password|evil/);
});

test('page size, total requests and repeated cursors remain bounded per endpoint', async () => {
  for (const kind of ['ads', 'commercial']) {
    let calls = 0;
    const hits = await collect(kind, async () => {
      calls++;
      const rows = Array.from({ length: 60 }, (_, i) => ({ id: calls * 100 + i }));
      return { ads: rows.map(ad => ({ ad })), commercial_contents: rows, has_more: true, search_id: 'page-' + calls };
    }, ['Wien', 'Vienna', 'Wien gratis', 'Rabatt Wien', 'Wien Aktion']);
    assert.equal(calls, 4);
    assert.equal(hits.length, kind === 'ads' ? 40 : 200);
    calls = 0;
    await collect(kind, async () => {
      calls++;
      return { ads: [], commercial_contents: [], has_more: true, search_id: 'same' };
    });
    assert.equal(calls, 2);
  }
});

test('unknown modes, malformed results and provider failures cannot become successful empty runs', async () => {
  await assert.rejects(collect('other', assert.fail), /Invalid TikTok commercial query/);
  await assert.rejects(collect('ads', async () => ({ ads: {} })), /Invalid TikTok commercial response/);
  const failure = new Error('test hold');
  let calls = 0;
  await assert.rejects(collect('commercial', async () => {
    if (++calls === 1) return { commercial_contents: [{ id: 1 }], has_more: true, search_id: 'more' };
    throw failure;
  }), error => error === failure);
  assert.equal(calls, 2);
});

test('private Vienna ad search pages both city terms and commits no search hints to API records',async()=>{
  const hints=[], calls=[];
  const data=await collectCommercial({kind:'ads',now,onMedia:input=>hints.push(input.searchTerm),call:async({body})=>{
    calls.push(body);
    return {ads:[{ad:{id:calls.length}}],has_more:true,search_id:'page-'+body.search_term};
  }});
  assert.deepEqual(hints,['Wien','Vienna','Wien','Vienna']);
  assert.deepEqual(calls.map(c=>c.search_id),[undefined,undefined,'page-Wien','page-Vienna']);
  assert.ok(calls.every(c=>c.filters.ad_status==='ACTIVE' && c.filters.ad_type==='VIDEO'));
  assert.doesNotMatch(JSON.stringify(data),/Wien|Vienna/);
});

test('all Vienna creator priorities are matched locally across up to four AT pages',async()=>{
  const handles=Array.from({length:64},(_,i)=>'lokal'+i);
  const focusStats={}, calls=[], seen=[];
  const data=await collectCommercial({kind:'commercial',now,focusHandles:handles,focusStats,
    onMedia:input=>seen.push(input.hit.id),call:async({body,query})=>{
      calls.push(body);
      assert(query.fields.includes('creator'));
      assert.deepEqual(body.filters,{creator_country_code:'AT',content_published_date_range:range});
      assert.equal(body.max_count,50);
      const commercial_contents=Array.from({length:50},(_,i)=>({
        id:calls.length*100+i,creator:{username:handles[(calls.length-1)*50+i]?.toUpperCase() || 'unknown'},
      }));
      return {commercial_contents,has_more:true,search_id:'cursor'+calls.length};
    }});
  assert.deepEqual(calls.map(c=>c.search_id),[undefined,'cursor1','cursor2','cursor3']);
  assert.deepEqual(focusStats,{mode:'local',handles:64,matchedRecords:64});
  assert.equal(data.length,200);
  assert.deepEqual(seen,data.map(row=>row.id));
  assert.doesNotMatch(JSON.stringify({data,calls,focusStats}),/lokal|username|unknown/i);
});

test('a complete first page needs no creator calls and an invalid continuation releases no media',async()=>{
  const focusStats={},seen=[];
  const options={kind:'commercial',now,focusStats,onMedia:input=>seen.push(input.hit.id),
    focusHandles:Array.from({length:20},(_,i)=>'cafe'+i)};
  let calls=0;
  const data=await collectCommercial({...options,call:async()=>{
    calls++;
    return {commercial_contents:[{id:7}]};
  }});
  assert.equal(calls,1);
  assert.deepEqual(data,[{id:'7'}]);
  assert.deepEqual(seen,['7']);
  await assert.rejects(collectCommercial({...options,call:async({body})=>
    body.search_id ? {commercial_contents:{}} : {commercial_contents:[{id:8}],has_more:true,search_id:'next'}
  }), /Invalid TikTok commercial response/);
  assert.deepEqual(seen,['7']);
});
