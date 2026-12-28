import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildConfig, runMetaInstagramCollector } from '../scraper/meta-instagram-deals.js';

const now = new Date('2026-12-28T20:30:00Z');
const denied = (message, status = 400, code = 100, headers = {}) =>
  Response.json({ error: { code, message } }, { status, headers });

async function scan(t, respond, maxGraphRequests = 8, prior, minutes=90) {
  const dir = mkdtempSync(join(tmpdir(), 'ff-hashtag-fields-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = name => join(dir, name);
  writeFileSync(file('empty'), '{"accounts":[]}');
  writeFileSync(file('state'), '{"hashtagIds":{"wien":"1234"}}');
  const env = { INSTAGRAM_ACCESS_TOKEN: 'offline-secret', INSTAGRAM_USER_ID: '123', META_INSTAGRAM_HASHTAGS: 'wien' };
  const calls = [];
  const result = await runMetaInstagramCollector({
    now, env, write: false, scanState: {version:1,scope:buildConfig(env,now).graphVersion+':123',
      sources:prior ? {'hashtag:wien':{rows:prior,updatedAt:new Date(+now-minutes*60000).toISOString(),report:{pages:1}}} : {}},
    peerScanStatePath: file('peer'),
    config: { ...buildConfig(env, now), statePath: file('state'), graphEvidencePath: file('evidence'),
      outputPath: file('output'), reportPath: file('report'), mediaOcrEnabled: false, mediaLlmEnabled: false,
      maxGraphRequests, maxRetries: 0 },
    paths: { watchlistPath: file('empty'), registryPath: file('empty'), publishedPath: file('empty'), candidatePaths: [] },
    fetchImpl: async url => {
      const {pathname, searchParams} = new URL(url);
      calls.push({ pathname, fields: searchParams.get('fields'), after: searchParams.get('after') });
      return respond(calls.length);
    },
  });
  const graph = result.report.sources.instagramGraph;
  assert.ok(calls.every(call => call.pathname.endsWith('/1234/recent_media')));
  assert.equal(graph.requestBudget.requests, calls.length);
  return { calls, graph, pages: graph.hashtagFieldPages };
}

test('one existing fallback slot recovers supported media fields, strips rejected field and tracks usable links', async t => {
  const { calls, pages } = await scan(t, n => n === 1
    ? denied('(#100) Tried accessing nonexisting field (media_product_type) on node type (Media)')
    : Response.json({ data: [
      { id: '1', media_type: 'VIDEO', thumbnail_url: 'https://cdninstagram.com/test.jpg' },
      { id: '2', media_type: 'CAROUSEL_ALBUM', children: {data: [{media_type:'IMAGE', media_url:'https://fbcdn.net/item.jpg'}]} },
      { id: '3', media_type: 'IMAGE', media_url: 'https://cdninstagram.com/a?access_token=offline-secret' },
      { id: '4', media_type: 'VIDEO', media_url: 'https://cdninstagram.com/test.mp4' },
    ] }));
  assert.equal(calls.length, 2);
  assert.match(calls[0].fields, /media_product_type/);
  assert.equal(calls[1].fields, calls[0].fields.replace(',media_product_type', ''));
  assert.deepEqual(pages, { withoutProductType: {pages:1, rows:4, withMediaUrl:2, previewOnly:1, noAsset:1} });
});

test('one reduced retry per page preserves pagination and only drops incompatible fields', async t => {
  const {calls, pages} = await scan(t, n => [
    denied('Unknown field children'), Response.json({data:[], paging:{next:'ignored', cursors:{after:'cursor2'}}}),
    denied('Invalid field thumbnail_url'), Response.json({data:[]}),
  ][n-1]);
  assert.deepEqual(calls.map(c => c.after), [null, null, 'cursor2', 'cursor2']);
  assert.doesNotMatch(calls[1].fields, /children/);
  assert.match(calls[1].fields, /media_url,thumbnail_url/);
  assert.doesNotMatch(calls[3].fields, /thumbnail_url/);
  assert.match(calls[3].fields, /children\{media_type,media_url\}/);
  assert.equal(pages.withoutChildren.pages + pages.withoutThumbnail.pages, 2);
});

test('ambiguous code 100 retains the basic fallback, no subsequent retry and no spurious success', async t => {
  const {calls, pages} = await scan(t, () => denied('Unsupported get request. Missing permissions.'));
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1].fields, /media_url|children|thumbnail_url/);
  assert.deepEqual(pages, {});
});

test('a due text-only hashtag asks for originals in its first slot, preserving successful scans and cache hits',async t=>{
  const prior=[{id:'100',media_type:'IMAGE',caption:'Wien'}];
  const recovered={...prior[0],media_url:'https://cdninstagram.com/media/photo.jpg'};
  const read=()=>Response.json({data:[recovered]});
  const fresh=await scan(t,read,1,prior);
  assert.equal(fresh.calls.length,1);
  assert.match(fresh.calls[0].fields,/,media_url,children\{media_type,media_url\}/);
  assert.doesNotMatch(fresh.calls[0].fields,/thumbnail_url|media_product_type/);
  assert.equal(fresh.pages.originals.withMediaUrl,1);
  const unchanged=await scan(t,read,1,[recovered]);
  assert.match(unchanged.calls[0].fields,/media_product_type/);
  const cached=await scan(t,read,1,prior,2);
  assert.equal(cached.calls.length,0);
});

test('an original-only first slot has at most one fallback and never retries a provider hold',async t=>{
  const prior=[{id:'101',media_type:'VIDEO'}];
  for(const [message,root] of [['Unsupported field children',true],['Unsupported field media_url',false],
    ['Invalid parameter',false]]) {
    const r=await scan(t,n=>n===1?denied(message):Response.json({data:prior}),8,prior);
    assert.equal(r.calls.length,2);
    assert.equal(r.calls[1].fields.includes('media_url'),root);
    assert.doesNotMatch(r.calls[1].fields,/children|thumbnail_url|media_product_type/);
  }
  const paused=await scan(t,()=>denied('Unsupported field children',400,100,{'Retry-After':'60'}),8,prior);
  assert.equal(paused.calls.length,1);
});

test('no extra slot, request after provider hold, or retry on silently omitted assets', async t => {
  for (const [status, code, headers, max] of [
    [400,100,{},1], [400,100,{'Retry-After':'60'},8], [403,100,{},8], [429,100,{},8], [400,190,{},8],
    [400,100,{'x-app-usage':'{"call_count":99}'},8],
  ]) {
    const {calls, pages} = await scan(t, () => denied('Unsupported field children', status, code, headers), max);
    assert.equal(calls.length, 1);
    assert.deepEqual(pages, {});
  }
  const {calls, pages} = await scan(t, () => Response.json({data:[{id:'123', media_type:'IMAGE'}]}));
  assert.equal(calls.length, 1);
  assert.deepEqual(pages, { full: {pages:1, rows:1, withMediaUrl:0, previewOnly:0, noAsset:1} });
});
