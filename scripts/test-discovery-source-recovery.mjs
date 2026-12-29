import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildConfig, fetchInstagramBusinessDiscoveryMedia, runMetaInstagramCollector } from '../scraper/meta-instagram-deals.js';
import { scanTargets, nonHtmlProviderTarget, DAY } from '../scraper/food-provider-policy.js';
import { planFoodProviderRun, collectPlan } from '../scraper/food-provider-discovery.js';
import { FoodProviderClient } from '../scraper/food-provider-client.js';
import { POWER_FOOD_SOURCES } from '../scraper/power-food-sources.js';
import { merchantFailureRecovery } from '../scraper/merchant-source-recovery.js';
import { merchantPageDueAt, selectMerchantOfferPages } from '../scraper/merchant-offer-discovery.js';
import { runDiscovery } from './discover-vienna-merchants.mjs';

const now = new Date('2026-12-03T18:24:52.163Z');
const HOUR = 3600_000;
const jsonResponse = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const noRequest = async () => { throw new Error('unexpected network or provider request'); };

function metaFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-source-recovery-'));
  const config = { ...buildConfig({ INSTAGRAM_ACCESS_TOKEN: 'offline-fixture', INSTAGRAM_USER_ID: 'fixture-user',
    META_INSTAGRAM_ACCOUNTS: 'tandoori_flavor19', META_INSTAGRAM_HASHTAGS: '',
    META_INSTAGRAM_MEDIA_OCR_ENABLED: '0', META_INSTAGRAM_MAX_RETRIES: '0' }, now),
    hashtags: [], outputPath: path.join(dir, 'output.json'), reportPath: path.join(dir, 'report.json'),
    statePath: path.join(dir, 'state.json') };
  const options = { config, write: false, scanState: {},
    paths: { watchlistPath: path.join(dir, 'missing-watchlist.json'), registryPath: path.join(dir, 'missing-registry.json'), candidatePaths: [] },
    graphEvidencePath: path.join(dir, 'missing-evidence.json'), mediaFetchImpl: noRequest, openAiFetchImpl: noRequest };
  return { dir, config, options };
}

test('Meta empty collections remain successful; omitted and malformed collections remain errors without an extra request', async () => {
  const f = metaFixture();
  try {
    let calls = 0;
    const empty = await fetchInstagramBusinessDiscoveryMedia(f.config, 'tandoori_flavor19', async () => {
      calls++; return jsonResponse({ business_discovery: { username: 'tandoori_flavor19', media: { data: [] } } });
    });
    assert.equal(calls, 1);
    assert.equal(empty.entries.length, 0);
    assert.equal(empty.scan.pages, 1);
    for (const payload of [{}, { business_discovery: {} }, { business_discovery: { media: {} } },
      { business_discovery: { media: { data: null } } }]) {
      calls = 0;
      await assert.rejects(fetchInstagramBusinessDiscoveryMedia(f.config, 'tandoori_flavor19', async () => {
        calls++; return jsonResponse(payload);
      }), error => error.code === 'media-collection-unavailable');
      assert.equal(calls, 1);
    }
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('Meta missing-collection failures persist, suppress premature re-reads, and recover only on a real successful collection', async () => {
  const f = metaFixture();
  try {
    let calls = 0;
    const first = await runMetaInstagramCollector({ ...f.options, now, fetchImpl: async () => {
      calls++; return jsonResponse({ business_discovery: { username: 'tandoori_flavor19' } });
    } });
    assert.equal(calls, 1);
    assert.equal(first.shouldFail, true);
    assert.equal(first.state.sourceFailures.accounts.tandoori_flavor19.cooldownUntil, new Date(+now + 6 * HOUR).toISOString());
    assert.equal(first.report.sources.instagramGraph.errors[0].retryAt, new Date(+now + 6 * HOUR).toISOString());
    fs.writeFileSync(f.config.statePath, JSON.stringify(first.state));
    const held = await runMetaInstagramCollector({ ...f.options, now: new Date(+now + HOUR), fetchImpl: noRequest });
    assert.equal(held.report.sources.instagramGraph.accountAttempts, 0);
    assert.equal(held.report.sources.instagramGraph.sourceRetrySchedule[0].code, 'media-collection-unavailable');
    const recovered = await runMetaInstagramCollector({ ...f.options, now: new Date(+now + 6 * HOUR), fetchImpl: async () => {
      calls++; return jsonResponse({ business_discovery: { username: 'tandoori_flavor19', media: { data: [] } } });
    } });
    assert.equal(calls, 2);
    assert.equal(recovered.state.sourceFailures.accounts.tandoori_flavor19, undefined);
    assert.equal(recovered.report.sources.instagramGraph.status, 'ok');
    assert.equal(recovered.payload.deals.length, 0);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('Meta partial pages retain their source error and retry instead of clearing it as a complete success', async () => {
  const f = metaFixture();
  try {
    let calls = 0;
    const result = await runMetaInstagramCollector({ ...f.options, now, fetchImpl: async () => {
      calls++;
      return jsonResponse({ business_discovery: calls === 1 ? { username: 'tandoori_flavor19', media: {
        data: [{ id: 'fixture-post', timestamp: now.toISOString(), caption: 'Restaurant Wien' }],
        paging: { next: 'untrusted-next-is-never-followed', cursors: { after: 'cursor-fixture' } },
      } } : { username: 'tandoori_flavor19' } });
    } });
    assert.equal(calls, 2);
    assert.equal(result.report.sources.instagramGraph.fetched, 1);
    assert.equal(result.report.sources.instagramGraph.status, 'degraded');
    assert.equal(result.state.sourceFailures.accounts.tandoori_flavor19.code, 'media-collection-unavailable');
    assert.equal(result.report.sources.instagramGraph.errors[0].retryAt, new Date(+now + 6 * HOUR).toISOString());
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

const nordsee = POWER_FOOD_SOURCES.find(s => s.name === 'NORDSEE');
const pdfs = ['alaska_seelachsfilet_11', 'mix_box', '2_fish__chips', 'premium_men___lachsfilet_auf_der_haut_gebraten']
  .map(slug => `${nordsee.url}/${slug}?pdf=true`);
const emptyLedger = () => ({ version: 1, reservations: [], sources: {}, providerPauses: {} });
const nordseePower = () => ({ finishedAt: now.toISOString(), sources: [{ source: nordsee.name, url: nordsee.url,
  status: 'ok', pages: [{ url: nordsee.url, status: 'ok' }], remainingOfferPages: [...pdfs] }] });

test('actual NORDSEE PDF URL shapes do not reserve HTML provider credits or query accounts; coupon identity and existing media route stay explicit', async () => {
  const state = emptyLedger();
  const plan = await planFoodProviderRun(state, nordseePower(), 'scan', now, '1', noRequest);
  assert.equal(plan.tasks.length, 0);
  assert.equal(plan.deferredTargets.length, 4);
  assert.deepEqual(plan.deferredTargets.map(row => row.url), pdfs);
  assert(plan.deferredTargets.every(row => row.couponMedia === 'nordsee-at-v1' && row.route === 'power-official-food-coupon-media'));
  assert.equal(nonHtmlProviderTarget(nordsee, nordsee.url), null);
  assert.equal(nonHtmlProviderTarget(nordsee, `${nordsee.url}/mix_box?pdf=false`), null);
  const report = nordseePower(); report.sources[0].remainingOfferPages.push(`${nordsee.url}/new-html-offer`);
  assert.deepEqual(scanTargets(state, report, now).map(row => row.url), [`${nordsee.url}/new-html-offer`]);
  const client = new FoodProviderClient('scraperapi', { env: { SCRAPINGAPI: 'fixture' }, fetchImpl: noRequest });
  await assert.rejects(client.scrape(nordsee, pdfs[0]), /non-html-pdf-target/);
});

test('historical PDF reservations become explicit unspent deferrals without direct fetch or paid fallback', async () => {
  const state = emptyLedger();
  const tasks = pdfs.map(url => ({ provider: 'scraperapi', source: nordsee.name, url, cap: 10 }));
  state.reservations.push({ runId: '2', mode: 'scan', at: now.toISOString(), tasks });
  const result = await collectPlan({ runId: '2', mode: 'scan', tasks }, state, nordseePower(),
    { now, clock: () => +now, fetchPage: noRequest, clientFor: noRequest, verify: noRequest });
  assert.equal(result.candidates.length, 0);
  assert.equal(result.results.length, 4);
  assert(result.results.every(row => row.status === 'unsupported-media-deferred'));
  assert.deepEqual(state.reservations[0].unspent, [0, 1, 2, 3]);
});

const merchant = { name: 'Ceylon Delights', website: 'https://ceylondelights.at/', observedAt: now.toISOString() };
const recordedTimeout = { checkedAt: '2026-12-03T02:02:03.677Z', policyVersion: 2, status: 'deferred', reason: 'Request timeout', httpStatus: 0, retryAt: '' };
const recorded404 = { ...recordedTimeout, reason: 'HTTP 404', httpStatus: 404 };

test('saved merchant timeout is due after six hours while genuine 404 and later provider waits stay deferred', () => {
  assert.equal(merchantPageDueAt(recordedTimeout, true, now), Date.parse(recordedTimeout.checkedAt) + 6 * HOUR);
  assert.equal(merchantPageDueAt(recorded404, false, now), Date.parse(recorded404.checkedAt) + 14 * DAY);
  const retryAt = new Date(+now + 60 * DAY).toISOString();
  assert.equal(merchantFailureRecovery(Object.assign(new Error('HTTP 429'), { httpStatus: 429, retryAt }), null, now, true).retryAt, retryAt);
  assert.equal(merchantPageDueAt({ ...recordedTimeout, retryAt }, true, now), Date.parse(retryAt));
  assert.equal(merchantPageDueAt({ status: 'deferred', retryAt }, true, now), Date.parse(retryAt));
  const offer = 'https://ceylondelights.at/special/';
  const site = { [merchant.website]: { status: 'ok', checkedAt: now.toISOString(), offerUrls: [offer] } };
  assert.equal(selectMerchantOfferPages({ merchants: [merchant] }, site, { [offer]: recorded404 }, now, 200).length, 0);
});

test('merchant retries consume one ordinary slot, expose next due and bounded backoff, then replace error only after successful read', async () => {
  const files = { 'reviews/vienna-merchant-directory.json': { generatedAt: now.toISOString(), merchants: [merchant] },
    'reviews/vienna-merchant-website-state.json': { [merchant.website]: recordedTimeout } };
  let requests = 0;
  const options = { curatedPages: [], read: (file, fallback) => files[file] || fallback,
    save: (file, value) => { files[file] = value; }, fetchImpl: noRequest, wait: async () => {}, log: () => {},
    fetchPage: async url => { requests++; if (url.endsWith('robots.txt')) return { status: 404, headers: {}, body: '' };
      throw new Error('Request timeout'); } };
  const failed = await runDiscovery({ ...options, now });
  assert.equal(requests, 2, 'one robots request and one page, no immediate retry');
  assert.equal(failed.totalPageSlotsUsed, 1);
  assert.equal(failed.status, 'completed-with-errors');
  assert.equal(failed.sourceFailures[0].failureKind, 'transient-source-error');
  assert.equal(failed.nextSourceRetryAt, new Date(+now + 6 * HOUR).toISOString());
  assert.equal(failed.sourceRetriesDue, 0);
  assert.equal(failed.sourceRetriesDueRestricted, 0);
  const held = await runDiscovery({ ...options, now: new Date(+now + HOUR), fetchPage: noRequest });
  assert.equal(held.status, 'no-pages-due');
  assert.equal(held.sourceRetrySchedule[0].url, merchant.website);
  assert.equal(held.nextSourceRetryAt, failed.nextSourceRetryAt);
  const next = new Date(+now + 6 * HOUR);
  const failedAgain = await runDiscovery({ ...options, now: next });
  assert.equal(failedAgain.nextSourceRetryAt, new Date(+next + 12 * HOUR).toISOString());
  const later = new Date(+next + 12 * HOUR);
  const recovered = await runDiscovery({ ...options, now: later, fetchPage: async url => ({ status: url.endsWith('robots.txt') ? 404 : 200,
    headers: { 'content-type': 'text/html' }, body: '<html><body>No current offer</body></html>', url }) });
  assert.equal(recovered.status, 'completed');
  assert.equal(recovered.failedPages, 0);
  assert.equal(recovered.sourceRetrySchedule.length, 0);
  assert.equal(recovered.nextSourceRetryAt, null);
  assert.equal(recovered.sourceRetriesDue, 0);
  assert.equal(files['reviews/vienna-merchant-website-state.json'][merchant.website].retryAt, undefined);
  assert.equal(files['docs/deals-pending-vienna-websites.json'].deals.length, 0);
  let row;
  for (let i = 0; i < 10; i++) row = { status: 'deferred', ...merchantFailureRecovery(new Error('Request timeout'), row, now, true) };
  assert.equal(row.retryAt, new Date(+now + 72 * HOUR).toISOString());
});

test('merchant reports include past and exact due dates without advertising them as a future retry or requesting old URLs', async () => {
  const future = new Date(+now + HOUR).toISOString();
  const receipt = retryAt => ({ ...recordedTimeout, recoveryVersion: 1, retryAt });
  const homes = {
    'https://older.at/': recordedTimeout,
    'https://reserved.at/': receipt(now.toISOString()),
  };
  const offers = { 'https://older.at/aktionen': receipt(future) };
  const files = {
    'reviews/vienna-merchant-directory.json': { generatedAt: now.toISOString(), merchants: [{ name: 'No website' }] },
    'reviews/vienna-merchant-website-state.json': homes,
    'reviews/vienna-merchant-offer-state.json': offers,
    'docs/power-scraper-report.json': { sources: [{ url: 'https://reserved.at/' }] },
  };
  const options = { curatedPages: [], read: (file, fallback) => files[file] || fallback,
    save: () => {}, fetchPage: noRequest, fetchImpl: noRequest, log: () => {} };
  const mixed = await runDiscovery({ ...options, now });
  assert.equal(mixed.totalPageSlotsUsed, 0);
  assert.equal(mixed.sourceRetrySchedule.length, 3);
  assert.equal(mixed.sourceRetrySchedule[0].url, 'https://older.at/');
  assert.equal(mixed.sourceRetriesDue, 2);
  assert.equal(mixed.sourceRetriesDueRestricted, 1);
  assert.equal(mixed.nextSourceRetryAt, future);
  const elapsed = await runDiscovery({ ...options, now: new Date(future) });
  assert.equal(elapsed.totalPageSlotsUsed, 0);
  assert.equal(elapsed.sourceRetriesDue, 3);
  assert.equal(elapsed.sourceRetriesDueRestricted, 1);
  assert.equal(elapsed.nextSourceRetryAt, null);
  assert.deepEqual(elapsed.sourceRetrySchedule, mixed.sourceRetrySchedule);
});

test('a fresh host refusal restricts an older due offer while leaving the page timer intact', async () => {
  const files = {
    'reviews/vienna-merchant-directory.json': { generatedAt: now.toISOString(), merchants: [merchant] },
    'reviews/vienna-merchant-offer-state.json': { [merchant.website + 'aktionen']: recordedTimeout },
  };
  const calls = [];
  const report = await runDiscovery({ now, curatedPages: [], read: (file, fallback) => files[file] || fallback,
    save: () => {}, fetchImpl: noRequest, wait: async () => {}, log: () => {},
    fetchPage: async url => { calls.push(url); return { status: 429, headers: {}, body: '' }; } });
  assert.deepEqual(calls, [merchant.website + 'robots.txt']);
  assert.equal(report.sourceRetriesDue, 1);
  assert.equal(report.sourceRetriesDueRestricted, 1);
  assert.equal(report.nextSourceRetryAt, new Date(+now + 30 * DAY).toISOString());
  assert.equal(report.sourceRetrySchedule[0].retryAt, new Date(Date.parse(recordedTimeout.checkedAt) + 6 * HOUR).toISOString());
});

test('an elapsed timer on an unconfirmed daily reservation stays restricted and unmodified', async () => {
  const held = createHash('sha256').update(new URL(merchant.website).hostname).digest('hex');
  const ledger = { version: 1, websites: {}, offers: {}, unconfirmed: [held] };
  const files = {
    'reviews/vienna-merchant-directory.json': { generatedAt: now.toISOString(), merchants: [merchant] },
    'reviews/vienna-merchant-website-state.json': { [merchant.website]: recordedTimeout },
    'source-state/vienna-daily.json': ledger,
  };
  const report = await runDiscovery({ now, curatedPages: [], read: (file, fallback) => files[file] || fallback,
    save: () => {}, fetchPage: noRequest, fetchImpl: noRequest, log: () => {} });
  assert.equal(report.totalPageSlotsUsed, 0);
  assert.equal(report.sourceRetriesDue, 1);
  assert.equal(report.sourceRetriesDueRestricted, 1);
  assert.equal(report.nextSourceRetryAt, null);
  assert.deepEqual(ledger.unconfirmed, [held]);
});
