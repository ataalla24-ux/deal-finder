import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { analyzeInstagramMediaItem, enrichInstagramGraphMedia } from '../scraper/instagram-media-evidence.js';
import { buildConfig } from '../scraper/meta-instagram-deals.js';

const now = new Date('2026-12-17T12:00:00Z');
const tools = { tesseract: true, ffmpeg: false, ffprobe: false };
const config = buildConfig({
  META_INSTAGRAM_MEDIA_OCR_WORKERS: '4',
  META_INSTAGRAM_MEDIA_OCR_CONCURRENCY: '2',
  META_INSTAGRAM_MEDIA_MAX_ASSETS_PER_POST: '4',
  META_INSTAGRAM_MEDIA_LLM_ENABLED: '0',
}, now);
const post = (id = '1') => ({
  item: {
    id, username: 'cafe', permalink: 'https://www.instagram.com/p/ABC' + id + '/',
    media_type: 'CAROUSEL_ALBUM', caption: 'Kaffee in Wien', timestamp: '2026-12-17T11:00:00Z',
    children: { data: [1, 2, 3, 4].map(n => ({
      id: id + n, media_type: 'IMAGE', media_url: 'https://cdninstagram.com/' + id + n,
    })) },
  },
  context: { sourceType: 'account', sourceName: '@cafe', account: { username: 'cafe', verifiedVienna: true } },
});
const image = value => new Response(String(value), { headers: { 'content-type': 'image/jpeg' } });

test('four local workers share a pool across posts, preserve slide order and leave network and model calls bounded', async () => {
  let net = 0, netPeak = 0, local = 0, localPeak = 0;
  const starts = [], paths = [];
  const result = await enrichInstagramGraphMedia(['1', '2', '3'].map(post), {
    ...config, mediaOcrConcurrency: 6, mediaOcrWorkers: 99,
  }, now, {
    tools,
    mediaFetchImpl: async url => {
      netPeak = Math.max(netPeak, ++net);
      starts.push(url);
      await sleep(5);
      net--;
      return image(url.slice(-2));
    },
    execFileImpl: async (name, [file], options) => {
      if (name !== 'tesseract' || options.env.OMP_THREAD_LIMIT !== '1') throw Error('unexpected command');
      localPeak = Math.max(localPeak, ++local);
      paths.push(file);
      await sleep(basename(file) === 'asset-0.jpg' ? 15 : 2);
      local--;
      return { stdout: await readFile(file, 'utf8') };
    },
  });
  assert.equal(config.mediaOcrWorkers, 4);
  assert.equal(buildConfig({ META_INSTAGRAM_MEDIA_OCR_WORKERS: '99' }, now).mediaOcrWorkers, 4);
  assert.deepEqual([net, netPeak, local, localPeak], [0, 2, 0, 4]);
  assert.deepEqual([starts.length, new Set(starts).size, paths.length], [12, 12, 12]);
  const r = result.report;
  assert.deepEqual([r.analysisConcurrency, r.ocrWorkers, r.ocrWorkerPeak], [2, 4, 4]);
  assert.deepEqual([r.analyzed, r.downloadAttempts, r.aiCalls], [3, 12, 0]);
  for (const id of ['1', '2', '3']) {
    assert.equal(result.cache[id].ocrText, [1, 2, 3, 4].map(n => id + n).join(' | '));
    assert.deepEqual(result.cache[id].warnings, []);
  }
  for (const file of paths) await assert.rejects(access(file), { code: 'ENOENT' });
});

test('a failed worker releases its slot and prevents certification of incomplete evidence', async () => {
  const paths = [];
  const result = await analyzeInstagramMediaItem(post().item, { ...config, mediaOcrWorkers: 2 }, {
    tools, now, fetchImpl: async () => image(1),
    execFileImpl: async (name, [file]) => {
      paths.push(file);
      if (basename(file) === 'asset-0.jpg') throw Error('ETIMEDOUT');
      return { stdout: basename(file) };
    },
  });
  assert.equal(paths.length, 4);
  assert.equal(result.mediaIdentity, undefined);
  assert.deepEqual(result.warnings, ['tesseract timeout after 10000ms']);
  assert.equal(result.ocrText, 'asset-1.jpg | asset-2.jpg | asset-3.jpg');
});

test('queued images respect the shared deadline without leaving a partial OCR result', async t => {
  let clock = +now;
  t.mock.method(Date, 'now', () => clock);
  const paths = [];
  const result = await analyzeInstagramMediaItem(post().item, { ...config, mediaOcrWorkers: 2 }, {
    tools, now, deadline: clock + 5000, fetchImpl: async () => image(1),
    execFileImpl: async (name, [file]) => {
      paths.push(file);
      await Promise.resolve();
      clock += 5001;
      return { stdout: 'partial' };
    },
  });
  assert.equal(paths.length, 2);
  assert.equal(result.runtimeDeferred, true);
  assert.equal(result.ocrText, undefined);
  for (const file of paths) await assert.rejects(access(file), { code: 'ENOENT' });
});

test('Retry-After stops a carousel before any local worker or second asset', async () => {
  let calls = 0, ocr = 0;
  const first = Date.now();
  const result = await analyzeInstagramMediaItem(post().item, config, {
    tools, now,
    fetchImpl: async () => {
      calls++;
      return new Response(null, { status: 429, headers: { 'retry-after': '3600' } });
    },
    execFileImpl: async () => { ocr++; return { stdout: '' }; },
  });
  assert.deepEqual([calls, ocr], [1, 0]);
  assert.ok(Date.parse(result.mediaRetryAt) >= first + 3600000);
});
