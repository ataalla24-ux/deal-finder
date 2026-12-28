import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildConfig, runMetaInstagramCollector } from '../scraper/meta-instagram-deals.js';
import { runWienDealsCombined } from '../scraper/wien-deals-combined.js';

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
  let intake = [];
  const result = await runMetaInstagramCollector({
    now, env, write: false, onGraphIntake: ({ entries }) => { intake = structuredClone(entries); }, scanState: {version:1,scope:buildConfig(env,now).graphVersion+':123',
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
  for (const call of calls) assert.doesNotMatch(call.fields, /thumbnail_url|media_product_type|username/);
  return { calls, graph, pages: graph.hashtagFieldPages, items: intake.map(entry => entry.item) };
}

test('new hashtags request only documented fields and recover originals on the first attempt', async t => {
  const { calls, pages } = await scan(t, () => Response.json({ data: [
      { id: '1', media_type: 'VIDEO', thumbnail_url: 'https://cdninstagram.com/test.jpg' },
      { id: '2', media_type: 'CAROUSEL_ALBUM', children: {data: [{media_type:'IMAGE', media_url:'https://fbcdn.net/item.jpg'}]} },
      { id: '3', media_type: 'IMAGE', media_url: 'https://cdninstagram.com/a?access_token=offline-secret' },
      { id: '4', media_type: 'VIDEO', media_url: 'https://cdninstagram.com/test.mp4' },
    ] }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fields, 'id,caption,media_type,permalink,timestamp,like_count,comments_count,media_url,children{media_type,media_url}');
  assert.deepEqual(pages, { originals: {pages:1, rows:4, withMediaUrl:2, previewOnly:1, noAsset:1} });
});

test('one reduced retry per page preserves pagination and only drops incompatible fields', async t => {
  const {calls, pages} = await scan(t, n => [
    denied('Unknown field children'), Response.json({data:[], paging:{next:'ignored', cursors:{after:'cursor2'}}}),
    denied('(#100) Please read documentation for supported fields.'), Response.json({data:[]}),
  ][n-1]);
  assert.deepEqual(calls.map(c => c.after), [null, null, 'cursor2', 'cursor2']);
  assert.doesNotMatch(calls[1].fields, /children/);
  assert.match(calls[1].fields, /,media_url$/);
  assert.equal(calls[1].fields, calls[3].fields);
  assert.equal(pages.rootOriginal.pages, 2);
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
  assert.equal(unchanged.calls[0].fields, fresh.calls[0].fields);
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
    [400,100,{},1], [400,100,{'Retry-After':''},8], [400,100,{'Retry-After':'60'},8], [403,100,{},8], [429,100,{},8], [400,190,{},8],
    [400,100,{'x-app-usage':'{"call_count":99}'},8],
  ]) {
    const {calls, pages} = await scan(t, () => denied('Unsupported field children', status, code, headers), max);
    assert.equal(calls.length, 1);
    assert.deepEqual(pages, {});
  }
  const {calls, pages} = await scan(t, () => Response.json({data:[{id:'123', media_type:'IMAGE'}]}));
  assert.equal(calls.length, 1);
  assert.deepEqual(pages, { originals: {pages:1, rows:1, withMediaUrl:0, previewOnly:0, noAsset:1} });
});

const next = {next:'ignored', cursors:{after:'constant'}};
const media = id => ({ id: String(id), media_type: 'IMAGE', timestamp: '2026-12-28T19:00:00Z',
  permalink: `https://www.instagram.com/p/Photo${id}/`, caption: 'Neues Gericht in Wien' });
const image = id => ({ ...media(id), media_url: `https://cdninstagram.com/media/photo${id}.jpg` });

test('recent_media accepts a stable cursor only while new IDs arrive, under the same request and page ceilings', async t => {
  const page = n => Response.json({ data: [image(n)], paging: next });
  const result = await scan(t, page);
  assert.deepEqual(result.calls.map(x=>x.after), [null,'constant','constant']);
  assert.deepEqual(result.items.map(x=>x.id), ['1','2','3']);
  assert.equal(result.graph.coverage[0].stopReason, 'page-limit');
  const stalled = await scan(t, () => page(1));
  assert.equal(stalled.calls.length, 2);
  assert.equal(stalled.graph.coverage[0].stopReason, 'cursor-loop');
  const bounded = await scan(t, page, 2);
  assert.equal(bounded.calls.length, 2);
  assert.equal(bounded.graph.requestBudget.stopped, true);
});

test('same-scan text fallback cannot erase an original image but does not restore changed, refused or older media', async t => {
  const earlier = image(1);
  const projected = media(1);
  const page = data => Response.json({data, paging:next});
  const reduced = (old, current) => scan(t, n => n === 1 ? page([old]) :
    n === 2 ? denied('Unsupported field media_url') : Response.json({data:[current]}));
  const recovered = await reduced(earlier, projected);
  assert.equal(recovered.items.length,1);
  assert.deepEqual(recovered.items[0],earlier);
  for(const delta of [{caption:'Preis geändert'}, {timestamp:'2026-12-28T19:05:00Z'},
    {permalink:'https://www.instagram.com/p/Other/'}, {username:'other'}, {is_repost:true}, {media_url:null}]) {
    const changed = {...projected,...delta};
    assert.deepEqual((await reduced(earlier,changed)).items,[changed]);
  }
  const video = {...earlier, media_type:'VIDEO', media_url:'https://cdninstagram.com/video.mp4'};
  const noVideo = {...projected, media_type:'VIDEO'};
  assert.deepEqual((await reduced(video,noVideo)).items,[noVideo]);
  const freshDenial = await scan(t, n => n === 1 ? page([earlier]) : Response.json({data:[projected]}));
  assert.deepEqual(freshDenial.items,[projected]);
  const deniedAccess = await scan(t, n => n === 1 ? page([earlier]) :
    n === 2 ? denied('Unsupported get request. Missing permissions') : Response.json({data:[projected]}));
  assert.deepEqual(deniedAccess.items,[projected]);
  const previous = await scan(t,n=>n===1 ? denied('Unknown field media_url') : Response.json({data:[projected]}),2,[earlier]);
  assert.deepEqual(previous.items,[projected]);
});

test('only a complete all-image album survives reduced projection on overlapping pages', async t => {
  const head = {...media(1),media_type:'CAROUSEL_ALBUM'};
  const panels = [{media_type:'IMAGE',media_url:image(1).media_url},{media_type:'IMAGE',media_url:image(2).media_url}];
  const reduced = children => scan(t, n => n === 1 ? Response.json({ data: [{...head,children}], paging:next }) :
    n === 2 ? denied('Unknown field children') : Response.json({data:[head]}));
  assert.deepEqual((await reduced({data:panels})).items,[{...head,children:{data:panels}}]);
  for (const children of [{data:panels, paging:{next:'more'}},{data:panels, incomplete:true},
    {data:[panels[0], {media_type:'IMAGE'}]}, {data:[panels[0],{media_type:'VIDEO',media_url:'https://cdninstagram.com/movie.mp4'}]}]) {
    assert.deepEqual((await reduced(children)).items,[head]);
  }
});

test('combined scanner uses the same supported first request and respects provider holds without another field probe', async () => {
  for (const response of [Response.json({data:[{...media(1),timestamp:'2026-08-22T11:00:00Z'}]}), denied('Unsupported field children',400,100,{'Retry-After':'60'}),
    denied('Unknown field', 403), denied('please reduce the amount of data',429,1)]) {
    const calls = [];
    const request = runWienDealsCombined({
      write: false, now: new Date('2026-08-22T12:00:00Z'),
      env:{ INSTAGRAM_ACCESS_TOKEN:'offline', INSTAGRAM_USER_ID:'123', WIEN_COMBINED_GRAPH_HASHTAGS:'wien' },
      fetchImpl:async url=>{
        const target = new URL(url);
        if (target.pathname.endsWith('/ig_hashtag_search')) return Response.json({data:[{id:'1234'}]});
        calls.push(target);
        return response.clone();
      },
    });
    if (response.status === 403) await assert.rejects(request, /last-good output was preserved/);
    else {
      const result = await request;
      assert.equal(result.report.requestBudget.requests, 2);
      assert.equal(result.report.status, response.ok ? 'healthy' : 'deferred');
    }
    assert.equal(calls.length, 1);
    assert.ok(calls[0].pathname.endsWith('/1234/recent_media'));
    assert.equal(calls[0].searchParams.get('fields'), 'id,caption,media_type,permalink,timestamp,like_count,comments_count,media_url,children{media_type,media_url}');
  }
});

test('fresh original from a due scan reaches the private worker, with the old version retained and no extra model, media or Slack work', async t => {
  const {createGraphCheckpoint} = await import('../scraper/instagram-media-checkpoint.js');
  const dir = mkdtempSync(join(tmpdir(), 'ff-hashtag-worker-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const file = name => join(dir,name);
  writeFileSync(file('empty'), '{"accounts":[]}');
  writeFileSync(file('state'), '{"hashtagIds":{"wien":"1234"}}');
  const env = { INSTAGRAM_ACCESS_TOKEN:'offline', INSTAGRAM_USER_ID:'123',
    META_INSTAGRAM_HASHTAGS:'wien', META_INSTAGRAM_DEFER_REVIEW:'1',
    META_INSTAGRAM_MEDIA_PROCESS_ALL:'1', META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1',
    META_INSTAGRAM_MEDIA_OCR_ENABLED:'1', META_INSTAGRAM_MEDIA_VISION_ENABLED:'1',
    META_INSTAGRAM_MEDIA_LLM_ENABLED:'1' };
  const config = { ...buildConfig(env,now), maxGraphRequests:1,maxRetries:0,
    statePath:file('state'), graphEvidencePath:file('evidence'), outputPath:file('output'), reportPath:file('report') };
  let saved;
  const save = row => { saved=structuredClone(row); };
  const entry = { item:media(1), context:{sourceType:'hashtag',sourceName:'#wien',account:null} };
  const init = createGraphCheckpoint({owner:'prior',now:new Date(+now-3600000),config,save});
  init.intake([entry]);
  init.resolve({backlog:[],cache:{},report:{audit:{}}}, [{entry,outcome:{rejection:'no-concrete-offer'}}], new Map());
  const version = saved.queue[0].version;
  assert.equal(saved.queue[0].reason,'media-or-evidence-missing');
  let calls = 0, forbidden = 0;
  const block = ()=>{forbidden++; throw Error('offline');};
  const result = await runMetaInstagramCollector({
    now,write:false,config,env,discoveryStore:{load:()=>saved,save},
    paths:{watchlistPath:file('empty'),registryPath:file('empty'),candidatePaths:[]},
    fetchImpl:async url=>{
      calls++;
      if (!new URL(url).pathname.endsWith('/1234/recent_media')) return block();
      return Response.json({data:[image(1)]});
    },
    mediaTools:{tesseract:true},mediaFetchImpl:block,analyzeMediaItem:block,openAiFetchImpl:block,
  });
  assert.equal(calls,1);
  assert.equal(forbidden,0);
  assert.equal(result.shouldFail,false);
  assert.equal(result.report.newDeals,0);
  assert.equal(result.report.sources.instagramGraph.mediaEvidence.totalModelCalls,0);
  assert.equal(saved.queue.find(row=>row.version===version).reason,'version-changed');
  assert.deepEqual(saved.outbox,[]);
  assert.deepEqual(saved.receipts,{});
  const resumed=createGraphCheckpoint({owner:'next',now,config,previous:saved,save}).resume({forMedia:true});
  assert.equal(resumed.backlog.length,1);
  assert.equal(resumed.backlog[0].item.media_url,image(1).media_url);
  assert.doesNotMatch(JSON.stringify(result.report),/photo1\.jpg|access_token/);
});
