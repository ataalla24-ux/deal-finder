import assert from 'node:assert/strict';
import test from 'node:test';
import { recordTikTokOriginalResult } from '../scraper/tiktok-deals-scanner.js';
import { createTikTokOriginalInspections } from '../scraper/tiktok-original-inspections.js';
const now = new Date('2026-12-02T22:00:00Z');
const url = 'https://www.tiktok.com/@privateonly/video/1234567890123456789';
test('private, missing, mismatched and failed authenticated-only originals never enter public report sinks', () => {
  for (const data of [{}, { title: 'private caption' }, { url: 'https://www.tiktok.com/@other/video/2234567890123456789', title: 'other original' }]) {
    for (const readFailed of [false, true]) {
      const inspections = createTikTokOriginalInspections(null, { now });
      const result = recordTikTokOriginalResult({ url, data, fromAuthenticatedSearch: true, readFailed,
        reason: `private error containing ${url}`, inspections, now });
      const publicReport = { result, originalInspections: inspections.snapshot(now) };
      assert.deepEqual(result, { retained: false });
      assert.deepEqual(publicReport.originalInspections.entries, []);
      assert.doesNotMatch(JSON.stringify(publicReport), /privateonly|private caption|private error|1234567890123456789/);
    }
  }
});
test('a separately verified exact public original can enter the normal cache and rejection report', () => {
  const inspections = createTikTokOriginalInspections(null, { now });
  const data = { url, title: 'Public old offer', createTimes: ['2026-10-01T12:00:00Z'] };
  const result = recordTikTokOriginalResult({ url, data, reason: 'post-too-old', fromAuthenticatedSearch: true, inspections, now });
  assert.equal(result.retained, true);
  assert.equal(result.rejection.url, url);
  assert.equal(inspections.snapshot(now).entries[0].outcome, 'old-original');
});
test('public-index read failures retain only a short retry entry and no invented original date', () => {
  const inspections = createTikTokOriginalInspections(null, { now });
  const result = recordTikTokOriginalResult({ url, reason: 'network-failed', readFailed: true, inspections, now });
  assert.equal(result.retained, true);
  const entry = inspections.snapshot(now).entries[0];
  assert.equal(entry.outcome, 'transient-read');
  assert.equal(entry.publishedAt, undefined);
  assert.equal(Date.parse(entry.retryAt) - +now, 3600000);
});
