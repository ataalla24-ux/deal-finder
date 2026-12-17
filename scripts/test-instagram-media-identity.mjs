import assert from 'node:assert/strict';
import test from 'node:test';
import { access } from 'node:fs/promises';
import { dirname } from 'node:path';
import { analyzeInstagramMediaItem } from '../scraper/instagram-media-evidence.js';
import { sameMediaIdentity, sealMediaDecision } from '../scraper/instagram-media-identity.js';

const now = new Date('2026-12-17T12:00:00Z');
const next = new Date(+now + 3600000);
const tools = { tesseract: true, ffmpeg: false, ffprobe: false };
const config = {
  mediaOcrEnabled: true, mediaMaxAssetsPerPost: 3, mediaMaxVideoFrames: 4,
  mediaLlmEnabled: true, mediaLlmModel: 'test', mediaLlmMinOcrChars: 20, mediaLlmMinConfidence: .82,
  mediaVisionEnabled: true, mediaVisionDetail: 'high', mediaVisionMaxImagesPerPost: 3,
  mediaVisionMaxImageBytes: 1500000, mediaMaxBytes: 1000000, mediaDownloadTimeoutMs: 2000,
  mediaOcrMaxTextChars: 4000,
};
const context = { sourceType: 'account', sourceName: '@cafe', account: { username: 'cafe', verifiedVienna: true } };
const original = {
  id: '123', username: 'cafe', caption: 'Kaffee in Wien', timestamp: '2026-12-17T11:00:00Z',
  permalink: 'https://www.instagram.com/p/ABC/', media_type: 'IMAGE',
  media_url: 'https://cdninstagram.com/a?sig=old',
};
const refreshed = { ...original, media_url: 'https://cdninstagram.com/a?sig=new' };
const ai = { isDeal: true, offerText: 'Zweiter Kaffee gratis', confidence: .98, exclusion: 'none',
  locationText: 'Wien', validityText: '' };
const image = (byte = 1, status = 200) => new Response(Uint8Array.of(255, 216, byte, 255, 217), {
  status, headers: { 'content-type': 'image/jpeg' },
});
async function analyze({ item = refreshed, previousEvidence, at = next, settings = {}, source = context,
  reply = () => image(), text = 'Zweiter Kaffee gratis in Wien', deferVision = false } = {}) {
  let ocrCalls = 0, downloads = 0;
  const result = await analyzeInstagramMediaItem(item, { ...config, ...settings }, {
    now: at, tools, identityContext: source, previousEvidence, deferVision,
    fetchImpl: async url => reply(url, downloads++),
    execFileImpl: async command => {
      assert.equal(command, 'tesseract');
      ocrCalls += 1;
      return { stdout: text };
    },
  });
  return { ...result, downloads, ocrCalls };
}
function asCache(result, verdict = ai, at = now) {
  const { ocrText, ocrAnalyzedAt, mediaIdentity, errors, warnings, visionImages } = result;
  const cached = { ocrText, ocrAnalyzedAt, mediaIdentity, errors, warnings,
    visionImageCount: visionImages.length, analyzedAt: at.toISOString(), ai: verdict };
  sealMediaDecision(cached);
  return JSON.parse(JSON.stringify(cached));
}
const cached = asCache(await analyze({ item: original, at: now }));

test('new signature still requires a normal download, then saves OCR and decision without refreshing their clocks', async () => {
  const result = await analyze({ previousEvidence: cached, deferVision: true });
  try {
    assert.equal(result.downloads, 1);
    assert.equal(result.ocrCalls, 0);
    assert.equal(result.ocrReused, true);
    assert.equal(sameMediaIdentity(cached, result), true);
    assert.deepEqual(result.reusedAi, { ai, analyzedAt: now.toISOString(), visionImageCount: 1 });
    assert.equal(result.ocrAnalyzedAt, now.toISOString());
    assert.doesNotMatch(JSON.stringify(result.mediaIdentity), /sig=|https:|base64|Kaffee/);
  } finally { await result.dispose?.(); }
});

test('one byte differs under either the same URL or a refreshed URL', async () => {
  for (const item of [original, refreshed]) {
    const result = await analyze({ item, previousEvidence: cached, reply: () => image(2) });
    assert.equal(result.ocrCalls, 1);
    assert.equal(result.reusedAi, undefined);
    assert.equal(sameMediaIdentity(cached, result), false);
  }
});

test('same bytes with a different source, caption, timestamp, model or policy must be analyzed again', async () => {
  for (const changed of [
    { item: { ...refreshed, id: '234' } }, { item: { ...refreshed, caption: 'Kaffee in Wien!' } },
    { item: { ...refreshed, timestamp: now.toISOString() } }, { item: { ...refreshed, username: 'other' } },
    { item: { ...refreshed, permalink: 'https://www.instagram.com/p/DEF/' } },
    { source: { ...context, sourceType: 'hashtag' } }, { settings: { mediaLlmModel: 'changed' } },
    { settings: { mediaVisionDetail: 'low' } }, { settings: { mediaLlmMinConfidence: .9 } },
  ]) {
    const result = await analyze({ previousEvidence: cached, ...changed });
    assert.equal(result.ocrCalls, 1);
    assert.equal(result.reusedAi, undefined);
  }
});

test('legacy, incomplete, unclean, stale, future and edited evidence cannot skip OCR', async () => {
  for (const changes of [{ mediaIdentity: null }, { ocrText: 'Edited' }, { warnings: ['timeout'] },
    { errors: ['media HTTP 403'] }, { aiError: 'error' }, { retryableFailure: true },
    { analyzedAt: new Date(+next + 1).toISOString() }]) {
    const result = await analyze({ previousEvidence: { ...cached, ...changes } });
    assert.equal(result.ocrCalls, 1);
    assert.equal(result.reusedAi, undefined);
  }
  for (const offset of [86400000, 86400001]) {
    const result = await analyze({ previousEvidence: cached, at: new Date(+now + offset) });
    assert.equal(result.ocrCalls, offset > 86400000 ? 1 : 0);
    assert.equal(Boolean(result.reusedAi), offset === 86400000);
  }
});

test('pending, unsealed, edited or low-confidence decisions are never reused as verdicts', async () => {
  const fresh = await analyze({ item: original, at: now });
  for (const previousEvidence of [{ ...cached, aiPending: true }, { ...cached, visionImageCount: 4 },
    { ...cached, ai: { ...ai, offerText: 'Other' } }, { ...cached, ai: null },
    asCache(fresh, { ...ai, confidence: .3 }), asCache(fresh, { ...ai, exclusion: 'unreadable' })]) {
    const result = await analyze({ previousEvidence });
    assert.equal(result.ocrReused, true);
    assert.equal(result.reusedAi, undefined);
  }
});

test('complete negative vision decision with empty OCR is reusable, not an empty pending result', async () => {
  const fresh = await analyze({ item: original, at: now, text: '' });
  const negative = { ...ai, isDeal: false, exclusion: 'generic-content', offerText: '' };
  const result = await analyze({ previousEvidence: asCache(fresh, negative), text: '' });
  assert.deepEqual(result.reusedAi.ai, negative);
  assert.equal(result.ocrCalls, 0);
  assert.equal((await analyze({ previousEvidence: asCache(fresh, null) })).ocrCalls, 1);
});

test('carousel order is binding and sampled subsets cannot establish identity', async () => {
  const item = { ...original, media_type: 'CAROUSEL_ALBUM', children: { data: [1, 2].map(n => ({
    media_type: 'IMAGE', media_url: 'https://cdninstagram.com/' + n,
  })) } };
  const prior = asCache(await analyze({ item, at: now, reply: (_, i) => image(i) }));
  const same = await analyze({ item, previousEvidence: prior, reply: (_, i) => image(i) });
  assert.equal(same.ocrCalls, 0);
  assert.equal(same.downloads, 2);
  const reversed = await analyze({ item, previousEvidence: prior, reply: (_, i) => image(1 - i) });
  assert.equal(reversed.ocrCalls, 2);
  assert.equal(reversed.reusedAi, undefined);
  const sampled = await analyze({ item, previousEvidence: prior, settings: { mediaMaxAssetsPerPost: 1 } });
  assert.equal(sampled.downloads, 1);
  assert.equal(sampled.mediaIdentity, undefined);
  assert.equal(sampled.reusedAi, undefined);
  const missing = await analyze({ item: { ...item, children: { data: [original, { media_type: 'IMAGE' }] } } });
  assert.equal(missing.downloads, 1);
  assert.equal(missing.mediaIdentity, undefined);
});

test('partial response or failed download cannot establish identity', async () => {
  for (const reply of [() => image(1, 206), () => new Response(null, { status: 404 })]) {
    const result = await analyze({ previousEvidence: cached, reply });
    assert.equal(result.mediaIdentity, undefined);
    assert.equal(result.reusedAi, undefined);
  }
});

test('HTTP Retry-After starts at receipt and suppresses retries and further carousel downloads', async () => {
  const item = { ...original, media_type: 'CAROUSEL_ALBUM', children: { data: [original, refreshed] } };
  const until = new Date(Date.now() + 7200000).toUTCString();
  for (const [status, header, minimumMs] of [[403, '1800', 1800000], [503, until, 7100000],
    [429, null, 1800000], [401, 'malformed', 86400000]]) {
    const before = Date.now();
    const result = await analyze({ item, previousEvidence: cached,
      reply: () => new Response(null, { status, headers: header ? { 'retry-after': header } : {} }) });
    assert.equal(result.downloads, 1);
    assert.equal(result.downloadAttempts, 1);
    assert.equal(result.reusedAi, undefined);
    assert.ok(Date.parse(result.mediaRetryAt) >= before + minimumMs);
    if (header === until) assert.equal(Date.parse(result.mediaRetryAt), Date.parse(until));
  }
});

test('elapsed or zero waits keep the original bounded retry path', async () => {
  for (const header of ['0', 'Sun, 06 Nov 1994 08:49:37 GMT']) {
    const result = await analyze({
      reply: (_, n) => n ? image() : new Response(null, { status: 503, headers: { 'retry-after': header } }),
    });
    assert.equal(result.downloads, 2);
    assert.equal(result.mediaRetryAt, undefined);
  }
});

const ocrConfig = { ...config, mediaVisionEnabled: false };
const aborted = signal => new Promise(resolve => {
  if (signal.aborted) resolve();
  else signal.addEventListener('abort', () => resolve(), { once: true });
});

test('expired flex work cannot start a download or restore an old decision', async () => {
  const result = await analyzeInstagramMediaItem(refreshed, ocrConfig, {
    now: next, previousEvidence: cached, identityContext: context, identityConfig: config,
    deadline: Date.now() - 1, tools, fetchImpl: assert.fail, execFileImpl: assert.fail,
  });
  assert.deepEqual(result, { runtimeDeferred: true, downloadAttempts: 0, downloadRetries: 0, errors: [], warnings: [] });
});

test('one absolute deadline stops a pending request, with no retry or hold', async () => {
  let calls = 0;
  const result = await analyzeInstagramMediaItem(refreshed, ocrConfig, {
    deadline: Date.now() + 120, tools, execFileImpl: assert.fail,
    fetchImpl: async (url, { signal }) => {
      calls++;
      await aborted(signal);
      signal.throwIfAborted();
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { runtimeDeferred: true, downloadAttempts: 1, downloadRetries: 0, errors: [], warnings: [] });
});

test('a stalled response body is cancelled and never produces partial OCR or a verdict', async () => {
  let cancelled = false;
  const result = await analyzeInstagramMediaItem(refreshed, ocrConfig, {
    deadline: Date.now() + 120, tools, execFileImpl: assert.fail, previousEvidence: cached,
    fetchImpl: async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(Uint8Array.of(255, 216)); },
      cancel() { cancelled = true; },
    }), { headers: { 'content-type': 'image/jpeg' } }),
  });
  assert.equal(cancelled, true);
  assert.deepEqual(result, { runtimeDeferred: true, downloadAttempts: 1, downloadRetries: 0, errors: [], warnings: [] });
});

test('all flex tools are capped, no fallback after abort, temporary originals removed', async () => {
  for (const command of ['tesseract', 'ffmpeg', 'ffprobe']) {
    const commands = [];
    let file;
    const video = command === 'ffprobe';
    const result = await analyzeInstagramMediaItem(video ? { ...original, media_type: 'VIDEO' } : original, ocrConfig, {
      deadline: Date.now() + 120,
      tools: { tesseract: true, ffmpeg: command !== 'tesseract', ffprobe: video },
      fetchImpl: async () => video ? new Response('video', { headers: { 'content-type': 'video/mp4' } }) : image(),
      execFileImpl: async (name, args, settings) => {
        commands.push([name, settings.timeout]);
        file = args.find(arg => arg.includes('asset-0.'));
        await aborted(settings.signal);
        settings.signal.throwIfAborted();
      },
    });
    assert.equal(commands.length, 1);
    assert.equal(commands[0][0], command);
    assert.ok(commands[0][1] > 0 && commands[0][1] <= 120);
    assert.deepEqual(result, { runtimeDeferred: true, downloadAttempts: 1, downloadRetries: 0, errors: [], warnings: [] });
    await assert.rejects(access(dirname(file)), { code: 'ENOENT' });
  }
});

test('a provider hold received at the deadline survives local deferral', async () => {
  const start = Date.now();
  const result = await analyzeInstagramMediaItem(original, ocrConfig, {
    deadline: start + 120, tools, execFileImpl: assert.fail,
    fetchImpl: async (url, { signal }) => {
      await aborted(signal);
      return new Response(null, { status: 429, headers: { 'retry-after': '3600' } });
    },
  });
  assert.equal(result.downloadAttempts, 1);
  assert.equal(result.runtimeDeferred, undefined);
  assert.equal(result.mediaIdentity, undefined);
  assert.match(result.errors[0], /HTTP 429/);
  assert.ok(Date.parse(result.mediaRetryAt) >= start + 3600000);
});

test('timely extra work still produces reusable proof while leaving no timer behind', async () => {
  const result = await analyzeInstagramMediaItem(original, ocrConfig, {
    deadline: Date.now() + 60000, tools, now: next, fetchImpl: async () => image(),
    execFileImpl: async () => ({ stdout: 'Pizza gratis in Wien' }),
  });
  assert.equal(result.ocrText, 'Pizza gratis in Wien');
  assert.equal(result.runtimeDeferred, undefined);
  assert.ok(result.mediaIdentity?.digest);
});
