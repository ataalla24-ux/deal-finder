import assert from 'node:assert/strict';
import test from 'node:test';
import { createTikTokOriginalInspections } from '../scraper/tiktok-original-inspections.js';
import { selectTikTokPostVisits } from '../scraper/tiktok-search-discovery.js';

const now = new Date('2026-12-02T14:27:42.224Z');
const HOUR = 3600000;
const DAY = 24 * HOUR;
const url = n => `https://www.tiktok.com/@wien.food/video/${7700000000000000000n + BigInt(n)}`;
const original = (n, publishedAt = '2026-10-28T18:12:57.000Z', changes = {}) => ({
  url: url(n), originalUrl: url(n), publishedAt, reason: 'TikTok-Post älter als 7 Tage', ...changes,
});

test('only an actual original can establish an old publication date, never index text or failed reads', () => {
  const cache = createTikTokOriginalInspections(null, { now });
  assert.equal(cache.record({ url: url(1), publishedAt: '2020-01-01T00:00:00.000Z', reason: 'old snippet' }), false);
  assert.equal(cache.record(original(2, undefined, { originalUrl: url(3) })), false);
  cache.record(original(4, '2020-01-01T00:00:00.000Z', { originalUrl: undefined, readFailed: true }));
  const failure = cache.deferred(url(4));
  assert.equal(failure.outcome, 'transient-read');
  assert.equal(failure.publishedAt, undefined);
  assert.equal(failure.verifiedAt, undefined);
  assert.equal(Date.parse(failure.retryAt), +now + HOUR);
  assert.equal(cache.deferred(url(4), new Date(+now + HOUR)), null);
  assert.deepEqual(cache.snapshot(new Date(+now + HOUR)).entries, []);
});

test('old originals have bounded 31-day retry, fresh rejections six hours, missing/future dates one hour', () => {
  const cache = createTikTokOriginalInspections(null, { now });
  cache.record(original(1));
  cache.record(original(2, now.toISOString(), { reason: 'kein eindeutiges Wien-Signal' }));
  cache.record(original(3, 'bad', { reason: 'missing date' }));
  cache.record(original(4, new Date(+now + DAY), { reason: 'future timestamp is uncertain' }));
  assert.equal(cache.deferred(url(1)).outcome, 'old-original');
  assert.equal(Date.parse(cache.deferred(url(1)).retryAt), +now + 31 * DAY);
  assert.equal(cache.deferred(url(2)).outcome, 'mutable-rejection');
  assert.equal(Date.parse(cache.deferred(url(2)).retryAt), +now + 6 * HOUR);
  for (const n of [3, 4]) {
    assert.equal(cache.deferred(url(n)).outcome, 'undated-original');
    assert.equal(cache.deferred(url(n)).publishedAt, undefined);
    assert.equal(Date.parse(cache.deferred(url(n)).retryAt), +now + HOUR);
  }
  assert.equal(cache.deferred(url(1), new Date(+now + 31 * DAY)), null);
  assert.equal(cache.deferred(url(2), new Date(+now + 6 * HOUR)), null);
});

test('seven-day boundary and current/future timestamp never get a long rejection', () => {
  const cache = createTikTokOriginalInspections(null, { now });
  cache.record(original(1, new Date(+now - 7 * DAY)));
  cache.record(original(2, new Date(+now - 7 * DAY - 1)));
  assert.equal(cache.deferred(url(1)).outcome, 'mutable-rejection');
  assert.equal(cache.deferred(url(2)).outcome, 'old-original');
});

test('alias IDs reuse proof, a new merchant video remains eligible, and repeats never renew a retry', () => {
  const cache = createTikTokOriginalInspections(null, { now });
  cache.record(original(1));
  const saved = cache.snapshot();
  const tomorrow = new Date(+now + DAY);
  const loaded = createTikTokOriginalInspections(saved, { now: tomorrow });
  assert.deepEqual(loaded.deferred(url(1).replace('@wien.food', '@renamed')), cache.deferred(url(1)));
  assert.equal(loaded.deferred(url(2)), null);
  assert.deepEqual(loaded.snapshot(), saved);
  assert.equal(loaded.deferred(url(1), new Date(+now - 1)), null);
});

test('a newly verified current original or accepted/rescued deal clears stale rejection', () => {
  const cache = createTikTokOriginalInspections(null, { now });
  cache.record(original(1));
  cache.record(original(1, now.toISOString(), { reason: 'changed current caption' }));
  assert.equal(cache.deferred(url(1)).outcome, 'mutable-rejection');
  cache.record(original(1, now.toISOString(), { reason: '', accepted: true }));
  assert.equal(cache.deferred(url(1)), null);
  cache.record(original(2));
  cache.forget(url(2));
  assert.equal(cache.deferred(url(2)), null);
  cache.record(original(3));
  assert.equal(cache.record(original(3, now.toISOString(), { originalUrl: url(4), reason: '', accepted: true })), false);
  assert.ok(cache.deferred(url(3)));
});

test('malformed, future, unbounded and incompatible stored records never suppress a post', () => {
  const cache = createTikTokOriginalInspections(null, { now });
  cache.record(original(1));
  const snapshot = cache.snapshot();
  const row = snapshot.entries[0];
  for (const changes of [
    { url: row.url + '?tracking=1' }, { url: row.url + '\n' }, { reason: '' },
    { attemptedAt: new Date(+now + 1).toISOString() }, { retryAt: new Date(+now + 32 * DAY).toISOString() },
    { publishedAt: now.toISOString() }, { verifiedAt: undefined }, { outcome: 'invented' },
    { outcome: 'transient-read' }, { publishedAt: 'bad' },
  ]) {
    const invalid = createTikTokOriginalInspections({ ...snapshot, entries: [{ ...row, ...changes }] }, { now });
    assert.equal(invalid.deferred(url(1)), null, JSON.stringify(changes));
  }
  for (const changes of [{ version: 2 }, { maxAgeDays: 6 }, { entries: {} }]) {
    assert.equal(createTikTokOriginalInspections({ ...snapshot, ...changes }, { now }).deferred(url(1)), null);
  }
});

test('the ledger is bounded to 2000 originals both in memory and on disk', () => {
  const cache = createTikTokOriginalInspections(null, { now });
  for (let n = 0; n < 2010; n++) cache.record(original(n), new Date(+now + n));
  const saved = cache.snapshot(new Date(+now + 2010));
  assert.equal(saved.entries.length, 2000);
  assert.equal(cache.deferred(url(0), new Date(+now + 2010)), null);
  assert.ok(cache.deferred(url(2009), new Date(+now + 2010)));
  assert.equal(createTikTokOriginalInspections(saved, { now: new Date(+now + 2010) }).snapshot().entries.length, 2000);
});

test('repeating 14 checked originals avoids 11 old page loads and preserves three mutable candidates and new slots', () => {
  const cache = createTikTokOriginalInspections(null, { now });
  const urls = Array.from({ length: 14 }, (_, n) => url(n));
  for (let n = 0; n < 14; n++) cache.record(original(n, n < 11 ? '2026-10-28T18:12:57.000Z' : now.toISOString()));
  const nextRun = new Date(+now + 12 * HOUR);
  const reused = createTikTokOriginalInspections(cache.snapshot(), { now: nextRun });
  const requests = [...urls, url(14)];
  const due = requests.filter(link => !reused.deferred(link));
  assert.deepEqual(due, [url(11), url(12), url(13), url(14)]);
  const selected = selectTikTokPostVisits({ rows: [], publicVideoLinks: [] }, due, 3);
  assert.deepEqual(selected.urls, [url(11), url(12), url(13)]);
  assert.equal(selected.deferredWebVisits, 0);
  // The cache does not override a server/access pause.
  assert.deepEqual(selectTikTokPostVisits({ rows: [], nextRetryAt: new Date(+nextRun + DAY).toISOString() }, due, 3).urls, []);
});
