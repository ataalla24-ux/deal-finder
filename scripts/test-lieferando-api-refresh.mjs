import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { refreshMaintenanceEvidence as refreshRaw } from './refresh-maintenance-evidence.mjs';
import { lieferandoDiscoveryUrlFor, LIEFERANDO_DISCOVERY_ORIGIN } from '../scraper/lieferando-discovery-evidence.js';

const now = new Date('2026-12-10T10:00:00Z');
const hour = 3600000;
const refreshMaintenanceEvidence = options => refreshRaw({ clock: () => options.now, ...options });
const policy = { enabled: true, lieferandoFreshness: { enabled: true, maxAgeHours: 24 } };
const makeDeal = (i = 0, postalCode = `${101 + i}0`) => ({ id: `api-${i}`, brand: `Test Restaurant ${i}`,
  approvedAt: '2026-12-01T10:00:00Z', url: `https://www.lieferando.at/speisekarte/test-restaurant-${i}`,
  postalCode, address: `Testgasse ${i + 1}, ${postalCode} Wien`, distance: `Testgasse ${i + 1}, ${postalCode} Wien`,
  title: '40 % auf Lieferando-Super-Deals', description: '40 % Rabatt auf ausgewählte Lieferando Super Deals.',
  category: 'essen', type: 'rabatt', expires: '', photoUrl: 'https://example.test/approved.jpg' });
const urlFor = deal => lieferandoDiscoveryUrlFor(deal, deal.url);

// Transport fixtures only. Current production evidence is independently tested
// by the discovery parser; these responses are never claimed as live API reads.
function bodyFor(deals, postalCode = deals[0].postalCode) {
  const rows = deals.filter(d => d.postalCode === postalCode).map((deal, i) => ({
    id: `${100000 + i}`, uniqueName: deal.url.split('/').at(-1), name: deal.brand,
    address: { firstLine: deal.address.split(',')[0], postalCode, city: 'Wien' },
    isDelivery: true, isOpenNowForDelivery: true, isTemporarilyOffline: false, isTestRestaurant: false,
    availability: { delivery: { isOpen: true, isTemporarilyOffline: false } },
    deals: [{ description: '30 % Rabatt auf ausgewählte Produkte', offerType: 'ItemLevelDiscount' }],
  }));
  return JSON.stringify({ metaData: { resultCount: rows.length, canonicalName: postalCode, district: postalCode,
    postalCode, deliveryArea: postalCode, area: 'Wien' }, restaurants: rows });
}
const response = (body, options = {}) => new Response(body, { status: options.status || 200,
  headers: { 'content-type': 'application/json; charset=utf-8; v=2', date: now.toUTCString(), ...options.headers } });
function apiFetch(deals, calls, handler = (url, init) => response(bodyFor(deals, url.split('/').at(-1)))) {
  return async (url, init) => {
    calls.push(url);
    assert.match(url, new RegExp(`^${LIEFERANDO_DISCOVERY_ORIGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/discovery/at/restaurants/enriched/bypostcode/1\\d{3}$`));
    assert.equal(init.redirect, 'manual'); assert.equal(init.credentials, 'omit');
    assert.equal(init.headers.accept, 'application/json'); assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.headers.authorization, undefined); assert.equal(init.headers.cookie, undefined);
    return handler(url, init);
  };
}
async function fixture(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lieferando-api-refresh-'));
  const put = (file, value) => { const name = path.join(root, file); fs.mkdirSync(path.dirname(name), { recursive: true }); fs.writeFileSync(name, JSON.stringify(value)); };
  try { put('reviews/live-deal-integrity-policy.json', policy); put('docs/deals.json', { deals: [] }); await fn({ root, put }); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('one postcode consumes one API request/offer slot and creates independent bound observations for every due deal', () => fixture(async ({ root, put }) => {
  const deals = Array.from({ length: 7 }, (_, i) => makeDeal(i, '1220'));
  put('docs/deals.json', { deals }); const calls = [];
  const result = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true, fetchImpl: apiFetch(deals, calls) });
  assert.deepEqual(calls, [urlFor(deals[0])]); assert.equal(result.report.sourceRequests, 1); assert.equal(result.report.offerPageAttempts, 1);
  assert.equal(Object.keys(result.cache.lieferandoOffers).length, deals.length);
  for (const deal of deals) { const row = result.cache.lieferandoOffers[deal.id]; assert.equal(row.status, 'verified'); assert.equal(row.dealId, deal.id); assert.equal(row.sourceKind, 'lieferando-discovery-offer-v1'); }
  assert.equal(result.cache.entries[urlFor(deals[0])].httpStatus, 200);
  assert.equal(result.cache.entries[urlFor(deals[0])].body, undefined, 'full postcode data is never persisted');
}));

test('positive API evidence uses the completed response time after run start, including delayed response bodies', () => fixture(async ({ root, put }) => {
  const deal = makeDeal(); put('docs/deals.json', { deals: [deal] });
  let current = now;
  const completed = new Date(+now + 10000), headersAt = new Date(+now + 5000);
  const result = await refreshMaintenanceEvidence({ root, now, clock: () => current, renewRedemptions: true,
    fetchImpl: apiFetch([deal], [], () => {
      current = headersAt;
      return new Response(new ReadableStream({ pull(controller) {
        current = completed; controller.enqueue(new TextEncoder().encode(bodyFor([deal]))); controller.close();
      } }), { headers: { 'content-type': 'application/json', date: headersAt.toUTCString() } });
    }) });
  const observation = result.cache.lieferandoOffers[deal.id];
  assert.equal(observation.status, 'verified'); assert.equal(observation.checkedAt, completed.toISOString());
  assert.equal(observation.apiSource.readAt, completed.toISOString()); assert.equal(observation.apiSource.httpDate, headersAt.toISOString());
  assert.equal(result.cache.entries[urlFor(deal)].checkedAt, completed.toISOString());
  assert.equal(result.cache.entries[urlFor(deal)].nextAttemptAt, new Date(+completed + 24 * hour).toISOString());
  assert.equal(result.report.lieferando[0].status, 'changed', 'report assessment uses the completed-read clock too');
}));

test('four offer slots remain bounded and the oldest held original is queried first on the next run', () => fixture(async ({ root, put }) => {
  const deals = Array.from({ length: 5 }, (_, i) => makeDeal(i)); put('docs/deals.json', { deals }); const calls = [];
  const first = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true, fetchImpl: apiFetch(deals, calls) });
  assert.equal(first.report.sourceRequests, 4); assert.equal(first.report.offerPageAttempts, 4); assert.equal(calls.length, 4);
  assert.equal(Object.keys(first.cache.lieferandoOffers).length, 4);
  put('docs/deals.json', { deals: [] }); put('reviews/live-deal-integrity-state.json', { quarantined: deals.map(originalDeal => ({
    id: originalDeal.id, kind: 'lieferando-current-offer-unverified', originalDeal, quarantinedAt: now.toISOString(),
  })) }); calls.length = 0;
  const second = await refreshMaintenanceEvidence({ root, now: new Date(+now + hour), renewRedemptions: true, fetchImpl: apiFetch(deals, calls) });
  assert.deepEqual(calls, [urlFor(deals[4])]); assert.equal(second.report.offerPageAttempts, 1);
  for (const deal of deals.slice(0, 4)) assert.deepEqual(second.cache.lieferandoOffers[deal.id], first.cache.lieferandoOffers[deal.id]);
  const third = await refreshMaintenanceEvidence({ root, now: new Date(+now + 2 * hour), renewRedemptions: true, fetchImpl: () => assert.fail('cooldown remains active') });
  assert.equal(third.report.sourceRequests, 0); assert.equal(third.report.offerPageAttempts, 0);
}));

function putFoodRoutes(put) {
  const food = [
    ['fc4g-vqsqje', 'https://www.ikea.com/at/de/stores/wien-nord/'],
    ['g2-1gkjf0g', 'https://www.ikea.com/at/de/stores/wien-westbahnhof/ikea-wien-westbahnhof-angebote-pub1aba7a60/'],
    ['b1-s5vhj5', 'https://www.ikea.com/at/de/ikea-family/benefits/'],
  ].map(([id, url]) => ({ id, url, title: 'Reviewed food offer', description: 'Existing approved conditions.', category: 'essen' }));
  put('reviews/deal-redemptions.json', { reviews: food.map(deal => ({ dealId: deal.id, sourceUrl: deal.url,
    expectedTitle: deal.title, expectedDescription: deal.description, reviewUntil: now.toISOString(),
    recheck: { kind: 'official-food-page', url: deal.url, contentHash: 'old-approved-hash' },
  })) });
  return food;
}

test('other redemption robots and page requests count against the same five HTTP and four offer limits', () => fixture(async ({ root, put }) => {
  const food = putFoodRoutes(put);
  const deals = [makeDeal(0), makeDeal(1)]; put('docs/deals.json', { deals: [...food, ...deals] });
  const calls = [];
  const result = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true, fetchImpl: async (url, init) => {
    if (url.startsWith(LIEFERANDO_DISCOVERY_ORIGIN)) return apiFetch(deals, calls)(url, init);
    calls.push(url); assert.ok(url.startsWith('https://www.ikea.com/'));
    return new Response(url.endsWith('/robots.txt') ? 'User-agent: *\nAllow: /' : '<html><body>Current source content</body></html>',
      { headers: { 'content-type': url.endsWith('/robots.txt') ? 'text/plain' : 'text/html' } });
  } });
  assert.equal(result.report.sourceRequests, 5); assert.equal(result.report.offerPageAttempts, 4); assert.equal(calls.length, 5);
  assert.equal(calls.filter(url => url.startsWith(LIEFERANDO_DISCOVERY_ORIGIN)).length, 1);
  assert.equal(result.report.lieferando.find(row => row.id === deals[1].id).deferred.reason, 'run-request-budget');
}));

test('the existing website pause and HTML observation cooldown remain unchanged and do not block the independent API', () => fixture(async ({ root, put }) => {
  const deal = makeDeal(), deadline = new Date(+now + 48 * hour).toISOString();
  const websiteEntry = { url: deal.url, checkedAt: now.toISOString(), httpStatus: 403, nextAttemptAt: deadline };
  put('docs/deals.json', { deals: [deal] }); put('reviews/maintenance-source-evidence.json', { entries: { [deal.url]: websiteEntry },
    lieferandoOffers: { [deal.id]: { sourceKind: 'lieferando-current-promotion-v1', nextAttemptAt: deadline, checkedAt: now.toISOString() } },
    foodRedemptions: { pauses: { 'https://www.lieferando.at': deadline } } });
  const calls = [], result = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true, fetchImpl: apiFetch([deal], calls) });
  assert.deepEqual(calls, [urlFor(deal)]); assert.equal(result.cache.lieferandoOffers[deal.id].status, 'verified');
  assert.deepEqual(result.cache.entries[deal.url], websiteEntry); assert.equal(result.cache.foodRedemptions.pauses['https://www.lieferando.at'], deadline);
}));

for (const status of [401, 403, 429]) test(`API ${status} stops other postcodes and keeps provider Retry-After beyond 24 hours`, () => fixture(async ({ root, put }) => {
  const deals = [makeDeal(0), makeDeal(1)]; put('docs/deals.json', { deals }); const calls = [];
  const first = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true,
    fetchImpl: apiFetch(deals, calls, () => response('unavailable', { status, headers: { 'retry-after': '172800' } })) });
  assert.deepEqual(calls, [urlFor(deals[0])]); assert.equal(first.report.sourceRequests, 1);
  assert.equal(first.cache.entries[urlFor(deals[0])].nextAttemptAt, new Date(+now + 48 * hour).toISOString());
  assert.equal(first.cache.lieferandoOffers[deals[0].id].status, 'unverified');
  assert.equal(first.report.lieferando.find(row => row.id === deals[1].id).deferred.reason, 'host-pause');
  assert.ok(first.report.lieferando.every(row => row.status !== 'ended'));
  const later = await refreshMaintenanceEvidence({ root, now: new Date(+now + 25 * hour), renewRedemptions: true, fetchImpl: () => assert.fail('provider pause must remain active') });
  assert.equal(later.report.sourceRequests, 0);
}));

test('Retry-After on HTTP 200 is a shared host hold, never accepted positive data', () => fixture(async ({ root, put }) => {
  const deals = [makeDeal(0), makeDeal(1)]; put('docs/deals.json', { deals }); const calls = [];
  const result = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true,
    fetchImpl: apiFetch(deals, calls, url => response(bodyFor(deals, url.split('/').at(-1)), { headers: { 'retry-after': '172800' } })) });
  assert.equal(calls.length, 1); assert.equal(result.cache.entries[urlFor(deals[0])].providerPause, true);
  assert.equal(result.cache.entries[urlFor(deals[0])].httpStatus, 200);
  assert.equal(result.cache.lieferandoOffers[deals[0].id].status, 'unverified');
  assert.equal(result.report.lieferando.find(row => row.id === deals[1].id).deferred.reason, 'host-pause');
}));

test('a failed API attempt replaces an old HTML observation even with an identical recorded timestamp', () => fixture(async ({ root, put }) => {
  const deal = makeDeal(); put('docs/deals.json', { deals: [deal] });
  put('reviews/maintenance-source-evidence.json', { entries: {}, lieferandoOffers: { [deal.id]: {
    sourceKind: 'lieferando-current-promotion-v1', checkedAt: now.toISOString(), status: 'verified',
    nextAttemptAt: new Date(+now + 24 * hour).toISOString(),
  } } });
  const result = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true,
    fetchImpl: apiFetch([deal], [], () => response('', { status: 403 })) });
  assert.equal(result.cache.lieferandoOffers[deal.id].sourceKind, 'lieferando-discovery-offer-v1');
  assert.equal(result.cache.lieferandoOffers[deal.id].status, 'unverified');
}));

test('missing/malformed offers and transport failure never trigger HTML fallback or ended-offer proof', async () => {
  const deal = makeDeal(), emptyOffers = JSON.parse(bodyFor([deal])); emptyOffers.restaurants[0].deals = [];
  for (const [label, handler] of [
    ['empty offers', () => response(JSON.stringify(emptyOffers))],
    ['malformed JSON', () => response('{')],
    ['HTML media type', () => response('<html></html>', { headers: { 'content-type': 'text/html' } })],
    ['redirect', () => response('', { status: 302, headers: { location: deal.url } })],
    ['unexpected final URL', () => { const value = response(bodyFor([deal])); Object.defineProperty(value, 'url', { value: deal.url }); return value; }],
    ['oversized otherwise valid body', () => response(JSON.stringify({ ...JSON.parse(bodyFor([deal])), padding: ' '.repeat(4000001) }))],
    ['timeout', () => { throw new DOMException('Timed out', 'TimeoutError'); }],
    ['HTTP 404', () => response('{}', { status: 404 })],
  ]) await fixture(async ({ root, put }) => {
    put('docs/deals.json', { deals: [deal] }); const calls = [];
    const result = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true, fetchImpl: apiFetch([deal], calls, handler) });
    assert.deepEqual(calls, [urlFor(deal)], label); assert.equal(result.report.sourceRequests, 1, label);
    assert.equal(result.cache.lieferandoOffers[deal.id].status, 'unverified', label);
    assert.notEqual(result.report.lieferando[0].status, 'ended', label);
  });
});

test('API cooldown is not bypassed at a new Vienna blog day and shared-postcode cooldown covers newly added rows', () => fixture(async ({ root, put }) => {
  const deal = makeDeal(0), second = makeDeal(1, deal.postalCode); put('docs/deals.json', { deals: [deal] });
  await refreshMaintenanceEvidence({ root, now, renewRedemptions: true, fetchImpl: apiFetch([deal], []) });
  put('docs/deals.json', { deals: [deal, second] });
  const result = await refreshMaintenanceEvidence({ root, now: new Date('2026-12-11T00:01:00Z'), renewRedemptions: true, requireSameDay: true,
    fetchImpl: () => assert.fail('the original 24-hour API deadline remains active') });
  assert.equal(result.report.sourceRequests, 0); assert.ok(result.report.lieferando.every(row => row.deferred.reason === 'source-cooldown'));
}));

test('disabled freshness and offline execution never query the discovery API', () => fixture(async ({ root, put }) => {
  const deal = makeDeal(); put('docs/deals.json', { deals: [deal] });
  const offline = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true, offline: true,
    fetchImpl: () => assert.fail('offline has no requests') }); assert.equal(offline.report.sourceRequests, 0);
  put('reviews/live-deal-integrity-policy.json', { enabled: true, lieferandoFreshness: { enabled: false } });
  const disabled = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true,
    fetchImpl: () => assert.fail('disabled freshness has no new source adapter') }); assert.equal(disabled.report.sourceRequests, 0);
}));

test('overdue held restaurants share a bounded head start and alternate with ordinary food and copy work', () => fixture(async ({ root, put }) => {
  const food = putFoodRoutes(put);
  const other = { id: 'editorial', title: 'Preview', description: '', url: 'https://www.preisjaeger.at/deals/noodle-king-371850' };
  const deals = [makeDeal(0), makeDeal(1), makeDeal(2), makeDeal(3), makeDeal(4, '1020')];
  put('docs/deals.json', { deals: [...food, other] });
  put('reviews/live-deal-integrity-state.json', { quarantined: deals.map(originalDeal => ({
    id: originalDeal.id, kind: 'lieferando-current-offer-unverified', originalDeal,
  })) });
  const held = fs.readFileSync(path.join(root, 'reviews/live-deal-integrity-state.json'), 'utf8');
  const stale = Object.fromEntries(deals.map((deal, i) => [deal.id, {
    sourceKind: 'lieferando-discovery-offer-v1', checkedAt: new Date(+now - [42, 48, 47, 45, 37][i] * hour).toISOString(),
    nextAttemptAt: new Date(+now - hour).toISOString(),
  }]));
  put('reviews/maintenance-source-evidence.json', { entries: {}, lieferandoOffers: stale });
  const calls = [], run = async at => {
    calls.length = 0;
    const { report, cache } = await refreshMaintenanceEvidence({ root, now: at, renewRedemptions: true, fetchImpl: async (url, init) => {
      if (url.startsWith(LIEFERANDO_DISCOVERY_ORIGIN)) return apiFetch(deals, calls, requested =>
        response(bodyFor(deals, requested.split('/').at(-1)), { headers: { date: at.toUTCString() } }))(url, init);
      calls.push(url);
      const robots = url.endsWith('/robots.txt');
      return new Response(robots ? 'User-agent: *\nAllow: /' : '<html>Reviewed food offer</html>',
        { headers: { 'content-type': robots ? 'text/plain' : 'text/html' } });
    } });
    assert.equal(report.sourceRequests, calls.length); assert.ok(calls.length <= 5); assert.ok(report.offerPageAttempts <= 4);
    assert.equal(fs.readFileSync(path.join(root, 'reviews/live-deal-integrity-state.json'), 'utf8'), held);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'docs/deals.json'))).deals, [...food, other]);
    return { report, cache };
  };
  const first = await run(now);
  assert.deepEqual(calls, [...deals.slice(1, 4).map(urlFor), 'https://www.ikea.com/robots.txt', food[0].url]);
  assert.equal(first.report.lieferandoPriorityRequests, 3);
  assert.equal(first.report.offerPageAttempts, 4);
  assert.equal(first.report.lieferando.filter(item => item.status === 'changed').length, 4, 'the second 1020 deal shares a response even at the ceiling');
  assert.deepEqual(first.cache.lieferandoOffers[deals[0].id], stale[deals[0].id]);
  const normal = await run(new Date(+now + 25 * hour));
  assert.equal(normal.report.lieferandoPriorityRequests, 0);
  assert.deepEqual(calls, ['https://www.ikea.com/robots.txt', ...food.map(d => d.url), other.url]);
  assert.ok(normal.report.lieferando.every(row => row.deferred.reason === 'run-request-budget'));
  const next = await run(new Date(+now + 26 * hour));
  assert.equal(next.report.lieferandoPriorityRequests, 3);
  assert.equal(calls[0], urlFor(deals[0]), 'the oldest still waiting postcode leads the next priority turn');
  assert.equal(next.report.lieferando.filter(item => item.status === 'changed').length, 5);
}));

test('priority skips cooling postcodes, honors a new host pause and immediately releases unused slots', () => fixture(async ({ root, put }) => {
  const food = putFoodRoutes(put), deals = [makeDeal(0), makeDeal(1), makeDeal(2)];
  const until = new Date(+now + hour).toISOString();
  put('docs/deals.json', { deals: [...food, ...deals] });
  put('reviews/maintenance-source-evidence.json', { lieferandoPriorityNext: true, entries: {
    [urlFor(deals[0])]: { url: urlFor(deals[0]), nextAttemptAt: until },
  } });
  const calls = [];
  const { report, cache } = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true, fetchImpl: async url => {
    calls.push(url);
    if (url.startsWith(LIEFERANDO_DISCOVERY_ORIGIN)) return response('held', { status: 429, headers: { 'retry-after': '172800' } });
    const robots = url.endsWith('/robots.txt');
    return new Response(robots ? 'User-agent: *\nAllow: /' : '<html>Reviewed offer</html>',
      { headers: { 'content-type': robots ? 'text/plain' : 'text/html' } });
  } });
  assert.deepEqual(calls, [urlFor(deals[1]), 'https://www.ikea.com/robots.txt', ...food.map(d => d.url)]);
  assert.equal(report.lieferandoPriorityRequests, 1);
  assert.equal(report.sourceRequests, 5); assert.equal(report.offerPageAttempts, 4);
  assert.equal(report.lieferando[0].deferred.reason, 'source-cooldown');
  assert.equal(report.lieferando[2].deferred.reason, 'host-pause');
  assert.equal(cache.entries[urlFor(deals[1])].nextAttemptAt, new Date(+now + 48 * hour).toISOString());
  assert.equal(cache.entries[urlFor(deals[0])].nextAttemptAt, until);
}));

test('ordinary turns make room for a cold carrier and advance the oldest stale source without stealing the restaurant turn', () => fixture(async ({ root, put }) => {
  const food = putFoodRoutes(put), restaurant = makeDeal();
  const carriers = [0, 1, 2].map(i => ({ id: 'carrier-' + i, brand: 'Fixture', title: '10 % auf alle Getränke',
    description: 'Kundinnen und Kunden von Drei erhalten mit persönlichem Code zehn Prozent Rabatt.',
    liveEditedFields: ['title', 'description'], approvedAt: '2026-11-18T12:00:00Z',
    url: 'https://www.drei.at/de/dreiplus/ersparnisse/fixture-' + i + '/' }));
  const old = Object.fromEntries(carriers.map((d, i) => [d.url, { url: d.url, parserVersion: 3,
    checkedAt: new Date(+now - (30 + i) * hour).toISOString(), nextAttemptAt: new Date(+now - hour).toISOString() }]));
  const all = [...food, restaurant, ...carriers];
  put('docs/deals.json', { deals: all });
  put('reviews/maintenance-source-evidence.json', { entries: old, lieferandoPriorityNext: true });
  const calls = [];
  const run = async at => {
    calls.length = 0;
    const result = await refreshMaintenanceEvidence({ root, now: at, renewRedemptions: true, fetchImpl: async (url, init) => {
      if (url.startsWith(LIEFERANDO_DISCOVERY_ORIGIN)) return apiFetch([restaurant], calls)(url, init);
      calls.push(url);
      const robots = url.endsWith('/robots.txt');
      const detail = '<main><div class="text-element"><p>/ Fixture</p><h1>Dein Vorteil</h1><ul><li>10 % auf alle Getränke</li></ul></div>'
        + '<div class="text-element"><p>Einlösen mit dem persönlichen SMS Code.</p></div></main>';
      return new Response(robots ? 'User-agent: *\nAllow: /' : detail, { headers: { 'content-type': robots ? 'text/plain' : 'text/html' } });
    } });
    assert.equal(result.report.sourceRequests, calls.length);
    assert.ok(calls.length <= 5 && result.report.offerPageAttempts <= 4);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'docs/deals.json'))), { deals: all });
    return result;
  };
  const first = await run(now);
  assert.equal(first.report.lieferandoPriorityRequests, 1);
  assert.deepEqual(calls, [urlFor(restaurant), 'https://www.ikea.com/robots.txt', ...food.map(d => d.url)]);
  assert.ok(first.report.sourceRotation.waiting.every(row => row.reason === 'run-request-budget'));
  for (const d of carriers) assert.deepEqual(first.cache.entries[d.url], old[d.url]);
  // All three redemption pages are due again on an ordinary turn.
  const next = await run(new Date(+now + 25 * hour));
  assert.deepEqual(calls, ['https://www.drei.at/robots.txt', carriers[2].url, 'https://www.ikea.com/robots.txt', food[0].url, food[1].url]);
  assert.deepEqual(next.report.sourceRotation.refreshed, [carriers[2].id]);
  assert.equal(next.report.lieferandoPriorityRequests, 0);
  assert.equal(next.cache.lieferandoPriorityNext, true);
  const third = await run(new Date(+now + 26 * hour));
  assert.equal(third.report.lieferandoPriorityRequests, 1);
  assert.equal(calls[0], urlFor(restaurant));
  assert.deepEqual(calls.slice(-3), ['https://www.drei.at/robots.txt', carriers[1].url, carriers[0].url]);
  assert.ok(!calls.includes(carriers[2].url));
}));

test('a lone HTTP slot cannot trigger a cold carrier robots read, false failure, or new cooldown', () => fixture(async ({ root, put }) => {
  const food = putFoodRoutes(put);
  const carrier = { id: 'legacy', brand: 'Fixture', title: '10 % auf Getränke', url: 'https://www.drei.at/de/dreiplus/ersparnisse/fixture/' };
  put('docs/deals.json', { deals: [...food, carrier] });
  const calls = [];
  const { report, cache } = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true, fetchImpl: async url => {
    calls.push(url);
    const robots = url.endsWith('/robots.txt');
    return new Response(robots ? 'User-agent: *\nAllow: /' : '<html></html>', { headers: { 'content-type': robots ? 'text/plain' : 'text/html' } });
  } });
  assert.deepEqual(calls, ['https://www.ikea.com/robots.txt', ...food.map(d => d.url)]);
  assert.equal(report.sourceRequests, 4);
  assert.equal(report.offerPageAttempts, 3);
  assert.equal(report.unresolved.find(r => r.id === carrier.id).reason, 'run-request-budget');
  assert.equal(cache.entries[carrier.url], undefined);
}));
