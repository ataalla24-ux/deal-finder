import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { collectStep, reviewStep } from './run-tiktok-official.mjs';

const now = new Date('2026-11-23T12:00:00Z');
const seconds = +now / 1000 - 3600;
const id = String((BigInt(seconds) << 32n) | 1n);
const url = 'https://www.tiktok.com/@cafemilano/video/' + id;
const text = 'Zweiter Kaffee gratis bei Cafe Milano. Kaiserstraße 105, 1070 Wien. Gültig bis 30.11.2026.';
const response = () => Response.json({ error: { code: 'ok' }, data: { has_more: false, videos: [
  { id, share_url: url, create_time: seconds, video_description: text },
] } });
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-api-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  for (const dir of ['source-state','docs','temp']) fs.mkdirSync(path.join(base,dir));
  const file = name => path.join(base, 'docs', name + '.json');
  const save = (name, value) => fs.writeFileSync(file(name), JSON.stringify(value));
  for (const name of ['deals','deals-pending-all','deals-pending-tiktok','deals-pending-tiktok-browser']) save(name, { deals: [] });
  save('deal-candidates-index', { candidates: [] });
  save('slack-seen-posts', { seenPostKeys: [] });
  save('deal-review-feedback', { events: [] });
  save('deal-moderation', {});
  save('sent-deal-ids', {});
  save('tiktok-scanner-report', { apiDiscovery: {}, searchDiscovery: {},
    pendingIndexedTikTokLinks: [{ url, firstSeenAt: now.toISOString(), sources: ['tavily'] }] });
  const params = { base, temp: path.join(base,'temp'), now, inputs: {}, provenance: { runId: '541' } };
  return { params, file, save, out: file('deals-pending-tiktok-api'), state: path.join(base,'source-state/tiktok-api.json') };
}

test('official API posts enter only the review queue, and both API and Mac duplicates are excluded', async t => {
  const { params, file, out, save, state } = fixture(t);
  const original = fs.readFileSync(file('deals'));
  const collect = () => collectStep({ ...params, inputs: { display: 'offline-only-placeholder' }, fetchImpl: response });
  await collect();
  assert.equal(fs.existsSync(out), false);
  const report = await reviewStep(params);
  assert.equal(report.status, 'degraded');
  assert.equal(report.newCandidates, 1);
  assert.deepEqual(fs.readdirSync(params.temp), []);
  const payload = JSON.parse(fs.readFileSync(out));
  assert.equal(payload.source,'TikTok API');
  assert.equal(payload.deals[0].collectionMode, 'official-api');
  assert.equal(payload.deals[0].approvedAt, undefined);
  assert.equal(payload.runProvenance.runId, '541');
  assert.doesNotMatch(fs.readFileSync(state, 'utf8'), /Kaiserstraße|offline-only-placeholder/);
  assert.doesNotMatch(fs.readFileSync(out, 'utf8'), /offline-only-placeholder/);
  await collect();
  assert.equal((await reviewStep(params)).newCandidates, 0);
  save('deals-pending-tiktok-browser', { deals: payload.deals });
  fs.unlinkSync(out);
  await collect();
  assert.equal((await reviewStep(params)).counts.duplicate, 1);
  assert.equal(fs.existsSync(out), false);
  assert.deepEqual(fs.readFileSync(file('deals')), original);
});

test('public evidence survives a cached run, expires, and never creates an offer by itself', async t => {
  const { params, out } = fixture(t);
  let requests = 0;
  const fetchImpl = async endpoint => {
    requests++;
    assert.equal(endpoint.pathname, '/oembed');
    return Response.json({ provider_name: 'TikTok', type: 'video', embed_product_id: id,
      title: text, author_url: 'https://www.tiktok.com/@cafemilano' });
  };
  for (const hours of [0,12,168]) {
    await collectStep({ ...params, fetchImpl, now: new Date(+now + hours*3600000) });
    const report = await reviewStep(params);
    assert.equal(requests, 1);
    assert.equal(report.needsReview, hours === 168 ? 0 : 1);
    assert.equal(report.newCandidates, 0);
    assert.equal(report.status, hours === 0 ? 'degraded' : 'idle');
    assert.equal(fs.existsSync(out), false);
  }
});

test('failed review still persists a provider pause, and corrupted state prevents further requests', async t => {
  const { params, state, file } = fixture(t);
  fs.unlinkSync(file('deal-candidates-index'));
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response(null, { status: 429, headers: { 'Retry-After':'43200' } }); };
  await collectStep({ ...params, fetchImpl });
  await assert.rejects(reviewStep(params));
  const saved = JSON.parse(fs.readFileSync(state));
  assert.ok(saved.holds.embed);
  assert.equal(saved.status,'failed');
  assert.equal((await collectStep({ ...params, fetchImpl })).lanes.embed.status, 'paused');
  fs.writeFileSync(state, 'null');
  await assert.rejects(collectStep({ ...params, fetchImpl }));
  assert.equal(calls, 1);
});

test('workflow isolates credentials, commits only pending data and state, uses no browser login', () => {
  const code = fs.readFileSync(new URL('../.github/workflows/tiktok-api.yml', import.meta.url), 'utf8');
  assert.match(code, /cron: '45 5,17 \* \* \*'/);
  assert.doesNotMatch(code, /TIKTOK_(?:USERNAME|PASSWORD|SESSION)|playwright|OPENAI_API_KEY|SLACK_/);
  const [before, collect] = code.split('      - name: Read authorized public TikTok data');
  const [auth, rest] = collect.split('      - name: Validate dated posts');
  assert.doesNotMatch(before + rest, /secrets\./);
  assert.equal(auth.match(/secrets\.TIKTOK_/g).length,8);
  assert.match(rest,/--files source-state\/tiktok-api\.json docs\/deals-pending-tiktok-api\.json\s*$/);
});

test('real workflow verifies a Discovery original and preserves the exact Vienna offer deadline',async t=>{
  const {params,out}=fixture(t);
  const caption='Zweiter Kaffee gratis bei Cafe Milano. Kaiserstraße 105, 1070 Wien. Heute von 10 bis 16 Uhr.';
  const fetchImpl = async target=>{
    if(target.pathname.endsWith('/trending_list/')) return Response.json({code:0,data:{list:[
      {hashtag_id:'4321',hashtag_name:'wien',top_country_list:['AT']},
    ]}});
    if(target.pathname.endsWith('/video_list/')) return Response.json({code:0,data:{list:[
      {hashtag_id:'4321',top_video_list:[{video_id:id,share_url:url}]},
    ]}});
    if(target.pathname==='/robots.txt')return new Response('User-agent: *\nAllow: /');
    assert.equal(target.href,url);
    const data={__DEFAULT_SCOPE__:{'webapp.video-detail':{statusCode:0,itemInfo:{itemStruct:{
      id,author:'cafemilano',privateItem:false,desc:caption,createTime:seconds,
    }}}}};
    return new Response('<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">'+JSON.stringify(data)+'</script>',{headers:{'Content-Type':'text/html'}});
  };
  await collectStep({...params,inputs:{discovery:'test-only',advertiserId:'451'},fetchImpl,wait:async()=>{}});
  assert.equal(fs.existsSync(out),false);
  const result=await reviewStep(params);
  assert.equal(result.newCandidates,1);
  const deal=JSON.parse(fs.readFileSync(out)).deals[0];
  assert.equal(deal.validUntil,'2026-11-23');
  assert.equal(deal.expires,'2026-11-23T15:00:00.000Z');
  assert.equal(deal.collectionMode,'official-api');
  assert.equal(deal.approvedAt,undefined);
});
test('review does not promote an offer that expired between collection and handoff',async t=>{
  const {params,out}=fixture(t);
  const fresh = async () => {
    const value = await response().json();
    value.data.videos[0].video_description = text.replace('30.11.2026','23.11.2026');
    return Response.json(value);
  };
  await collectStep({...params,inputs:{display:'test-only'},fetchImpl:fresh});
  const result=await reviewStep({...params,now:new Date('2026-11-23T23:01:00Z')});
  assert.equal(result.newCandidates,0);
  assert.equal(result.counts.rejected,1);
  assert.equal(fs.existsSync(out),false);
});
