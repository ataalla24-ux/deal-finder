import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeTikTokPublicCandidateLinks, cloudBrowserEnvironment } from '../scraper/tiktok-cloud-session-runtime.js';
import { selectTikTokPostVisits } from '../scraper/tiktok-search-discovery.js';
const url = id => `https://www.tiktok.com/@wien/video/${id}`;
const signed = url('1234567890123456789'), indexed = url('2234567890123456789');
test('new authenticated candidates reach anonymous verification even without an index hit', () => {
  const links = mergeTikTokPublicCandidateLinks([signed], [indexed], null);
  assert.deepEqual(links, [signed, indexed]);
  const pending = { rows: [], publicVideoLinks: [], nextRetryAt: '' };
  assert.deepEqual(selectTikTokPostVisits(pending, links, 120).urls, [signed, indexed]);
  // They cannot bypass a genuine original-page refusal as observed visible links.
  pending.nextRetryAt = '2026-12-05T00:00:00.000Z';
  assert.deepEqual(selectTikTokPostVisits(pending, links, 120).urls, []);
});
test('all candidate sources respect the inspection cache, identity dedupe and visit cap', () => {
  const alias = signed.replace('@wien', '@different');
  assert.deepEqual(mergeTikTokPublicCandidateLinks([signed], [alias, indexed], indexed), [signed, indexed]);
  assert.deepEqual(mergeTikTokPublicCandidateLinks([signed], [indexed], null, value => value !== signed), [indexed]);
  assert.deepEqual(selectTikTokPostVisits({ rows: [] }, [signed, indexed], 1).urls, [signed]);
  assert.deepEqual(mergeTikTokPublicCandidateLinks(['https://example.invalid/private'], [], null), []);
});
test('browser subprocesses receive operating-system settings but no provider credentials', () => {
  assert.deepEqual(cloudBrowserEnvironment({ PATH: '/bin', HOME: '/tmp/test', GH_TOKEN: 'secret', TAVILY_API_KEY: 'secret',
    TIKTOK_SESSION_ENCRYPTION_KEY: 'secret', TIKTOK_USERNAME: 'secret', TIKTOK_PASSWORD: 'secret' }), { PATH: '/bin', HOME: '/tmp/test' });
});
