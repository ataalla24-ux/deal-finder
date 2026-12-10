import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  isLieferandoOfferDeal, lieferandoMenuUrlFor, createLieferandoOfferObservation,
  assessLieferandoOfferValidity, lieferandoClaimHash, lieferandoEditHash,
} from '../scraper/lieferando-offer-validity.js';
import { refreshMaintenanceEvidence } from './refresh-maintenance-evidence.mjs';

const now = new Date('2026-12-10T09:15:00Z');
const hour = 3600000;
const policy = { enabled: true, lieferandoFreshness: { enabled: true, maxAgeHours: 24 } };
const base = { id: 'lieferando-test', brand: 'Test Restaurant', approvedAt: '2026-12-01T10:00:00Z',
  url: 'https://www.lieferando.at/speisekarte/test-restaurant', postalCode: '1220', distance: '1220 Wien',
  title: '40 % auf Lieferando-Super-Deals', description: '40 % auf Super Deals: Pizza für 6 € statt 10 €.',
  type: 'rabatt', category: 'essen', expires: '', photoUrl: 'https://example.test/approved.jpg' };
const proofCache = row => ({ lieferandoOffers: { [row.dealId]: row } });
function observed(deal = base, html = page(deal), at = now, edits = []) {
  return createLieferandoOfferObservation(deal, { html, finalUrl: deal.url, status: 200 }, at, edits);
}
const assess = (deal, row, options = {}) => assessLieferandoOfferValidity(deal, { now, policy, cache: proofCache(row), ...options });

// Synthetic positive contract fixture. Its completed flags and campaign text
// are NOT claimed to have been observed in a current production response.
function page(deal = base, statement = '30 % Rabatt auf ausgewählte Super Deals', change = () => {}) {
  const state = { common: { menu: { restaurantInfo: { restaurant: {
    id: '123456', uniqueSlug: deal.url.split('/').at(-1), brand: { name: deal.brand },
    location: { postalCode: deal.postalCode || '1220', city: 'Wien' },
  } } }, shippingType: { isDetected: true, selectedShippingType: 'delivery' } },
  menu: { restaurant: { cdn: { restaurant: { httpStatusCode: 200, restaurantId: '123456' } },
    menu: { isOfferFetchFinished: true, menu: { discounts: [] } },
    restaurantPromotions: { isFetchFinished: true } } } };
  change(state);
  return `<html><head><link rel="canonical" href="${deal.url}"></head><body><main><h1>${deal.brand}</h1>`
    + `<article><h2>Super Deals</h2><p>${statement}</p></article></main>`
    + `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { appProps: { preloadedState: state } } })}</script></body></html>`;
}

for (const [file, brand, slug, postalCode] of [
  ['pizza-vip', 'Pizza V.I.P', 'pizza-vip-1220-wien', '1220'],
  ['marden', 'Marden', 'marden-1120-wien', '1120'],
]) test(`actual ${file} HTTP 200 fixture remains unknown, never ended`, () => {
  const html = fs.readFileSync(fileURLToPath(new URL(`./fixtures/lieferando-${file}-incomplete-20261210.html`, import.meta.url)), 'utf8');
  const deal = { ...base, brand, postalCode, url: 'https://www.lieferando.at/speisekarte/' + slug };
  const result = observed(deal, html);
  assert.equal(result.status, 'unverified');
  assert.equal(result.reason, 'promotion-data-incomplete');
  assert.equal(assess(deal, result).status, 'unverified');
  assert.equal(result.observation, undefined);
});

test('current complete 30% campaign replaces old 40% and its stale example prices without changing provenance', () => {
  const deal = { ...base, promotionEvidence: '-40%' };
  const before = structuredClone(deal), result = assess(deal, observed(deal));
  assert.equal(result.status, 'changed');
  assert.match(result.patch.title, /30 %/);
  assert.match(result.patch.description, /30 %/);
  assert.doesNotMatch(JSON.stringify(result.patch), /40|6 €|10 €/);
  assert.deepEqual(Object.keys(result.patch).sort(), ['description', 'promotionEvidence', 'title']);
  assert.deepEqual(deal, before);
  assert.equal(deal.photoUrl, base.photoUrl);
  assert.equal(result.provenance.sourceUrl, base.url);
  const corrected = { ...deal, ...result.patch }, cache = proofCache(observed(deal));
  assert.equal(assess(deal, observed(deal)).resultHash, lieferandoClaimHash(corrected));
  assert.equal(assessLieferandoOfferValidity(corrected, { now, policy, cache }).status, 'unverified');
  cache.lieferandoCorrections = { [deal.id]: { inputHash: result.inputHash, resultHash: result.resultHash, sourceHash: result.provenance.sourceHash } };
  assert.equal(assessLieferandoOfferValidity(corrected, { now, policy, cache }).status, 'confirmed');
  assert.equal(assessLieferandoOfferValidity(deal, { now, policy, cache }).status, 'changed', 'persistent old copy is re-reconciled, not silently trusted');
});

test('up-to scope survives and a current rate cannot be invented from an empty completed array', () => {
  const upTo = assess(base, observed(base, page(base, 'bis zu 30 % Rabatt auf Super Deals')));
  assert.equal(upTo.status, 'changed'); assert.match(upTo.patch.title, /bis zu 30 %/);
  for (const statement of ['', 'Super Deals', 'Speisekarte', 'Keine Informationen verfügbar']) {
    assert.equal(observed(base, page(base, statement)).status, 'unverified', statement);
  }
  const ended = observed(base, page(base, 'Die Super Deals sind beendet.'));
  assert.equal(ended.status, 'verified'); assert.equal(assess(base, ended).status, 'ended');
});

test('HTTP, identity, hydration, visibility and ordering-channel boundaries reject uncertain source data', () => {
  for (const [name, html] of [
    ['offer not fetched', page(base, undefined, s => s.menu.restaurant.menu.isOfferFetchFinished = false)],
    ['promotions not fetched', page(base, undefined, s => s.menu.restaurant.restaurantPromotions.isFetchFinished = false)],
    ['unknown completion', page(base, undefined, s => delete s.menu.restaurant.menu.isOfferFetchFinished)],
    ['different slug', page(base, undefined, s => s.common.menu.restaurantInfo.restaurant.uniqueSlug = 'other')],
    ['different restaurant', page(base, undefined, s => s.common.menu.restaurantInfo.restaurant.brand.name = 'Other Restaurant')],
    ['different ID', page(base, undefined, s => s.menu.restaurant.cdn.restaurant.restaurantId = '654321')],
    ['different postcode', page(base, undefined, s => s.common.menu.restaurantInfo.restaurant.location.postalCode = '1120')],
    ['different city', page(base, undefined, s => s.common.menu.restaurantInfo.restaurant.location.city = 'Graz')],
    ['collection', page(base, undefined, s => s.common.shippingType.selectedShippingType = 'collection')],
    ['unknown channel', page(base, undefined, s => s.common.shippingType.isDetected = false)],
    ['missing canonical', page().replace('rel="canonical"', 'rel="other"')],
    ['missing state', page().replace('id="__NEXT_DATA__"', 'id="other"')],
    ['hidden card', page().replace('<article>', '<article hidden>')],
    ['invisible card', page().replace('<article>', '<article style="display: none">')],
    ['wrong heading', page().replace('<h1>Test Restaurant', '<h1>Another Restaurant')],
    ['two campaigns', page().replace('</main>', '<article><h2>Super Deals</h2><p>20 % auf Super Deals</p></article></main>')],
  ]) assert.equal(observed(base, html).status, 'unverified', name);
  for (const status of [0, 204, 301, 304, 403, 429, 500]) {
    assert.equal(createLieferandoOfferObservation(base, { html: page(), finalUrl: base.url, status }, now).status, 'unverified', String(status));
  }
  assert.equal(createLieferandoOfferObservation(base, { html: page(), finalUrl: 'https://www.lieferando.at/speisekarte/other', status: 200 }, now).status, 'unverified');
  assert.equal(observed(base, 'x'.repeat(4000001)).status, 'unverified');
});

test('personal, conditional, mixed, negated or alternative campaign text cannot become an unrestricted discount', () => {
  for (const text of ['30 % auf Super Deals für Neukunden', '30 % auf Super Deals nur in der App',
    '30 % auf Super Deals ab 20 EUR Bestellwert', '30 % auf Super Deals bei Abholung',
    '30 % auf Super Deals nur montags', 'Nicht mehr 30 % auf Super Deals',
    'Früher 30 % auf Super Deals', '30 % oder 40 % auf Super Deals',
    '100 % auf Super Deals', '0 % auf Super Deals', 'Super Deals derzeit geschlossen',
    'Super Deals sind nicht beendet', 'Super Deals abgelaufen, aber jetzt wieder 30 % auf Super Deals']) {
    assert.equal(observed(base, page(base, text)).status, 'unverified', text);
  }
  for (const description of ['40 % auf Lieferando Super Deals nur bei Abholung.',
    '40 % auf Lieferando Super Deals für Neukunden.', '40 % auf Lieferando Super Deals ab 20 EUR Bestellwert.',
    '1+1 gratis bei den Lieferando Super Deals.', '40 % auf Lieferando Super Deals und 20 % auf Getränke.',
    '40 % auf Lieferando Super Deals nur freitags.', '40 % auf Lieferando Super Deals für Stammkunden.']) {
    const deal = { ...base, title: description, description };
    assert.equal(assess(deal, observed(deal)).status, 'unverified', description);
  }
});

test('proof is exact-bound, rejects future timestamps and expires at 24 hours without renewing on read', () => {
  const row = observed();
  assert.equal(assess(base, row, { now: new Date(+now + 24 * hour - 1) }).status, 'changed');
  for (const at of [new Date(+now - 1), new Date(+now + 24 * hour), new Date(+now + 25 * hour)]) {
    assert.equal(assess(base, row, { now: at }).status, 'unverified');
  }
  for (const mutation of [{ id: 'another' }, { approvedAt: '2026-12-02T10:00:00Z' }, { brand: 'Other' },
    { postalCode: '1120' }, { distance: 'Othergasse 1, 1220 Wien' }, { address: 'Othergasse 2, 1220 Wien' },
    { title: '50 % auf Super Deals' }, { description: 'Changed approved description' }]) {
    assert.equal(assess({ ...base, ...mutation }, row).status, 'unverified', JSON.stringify(mutation));
  }
  assert.equal(assess(base, { ...row, checkedAt: new Date(+now - hour).toISOString() }).status, 'unverified', 'tampered receipt');
  assert.equal(row.checkedAt, now.toISOString());
});

test('narrow owner authorization binds unchanged manual edits; unrelated photos and source provenance remain untouched', () => {
  const deal = { ...base, liveEditedFields: ['title', 'description'] };
  const edits = [{ dealId: deal.id, title: deal.title, description: deal.description, updatedAt: '2026-12-01T11:00:00Z', editedBy: 'Owner' }];
  const row = observed(deal, page(deal), now, edits);
  assert.equal(assess(deal, row, { edits }).status, 'unverified');
  const allowed = { ...policy, lieferandoFreshness: { ...policy.lieferandoFreshness, manualOverrides: [{
    id: deal.id, url: deal.url, brand: deal.brand, approvedAt: deal.approvedAt, editHash: lieferandoEditHash(deal, edits),
  }] } };
  assert.equal(assess(deal, row, { edits, policy: allowed }).status, 'changed');
  assert.equal(assess(deal, row, { edits: [{ ...edits[0], title: 'Owner changed it' }], policy: allowed }).status, 'unverified');
  assert.equal(edits[0].editedBy, 'Owner'); assert.equal(edits[0].title, base.title);
  for (const legacy of [{ liveEditedAt: '2026-12-01T11:00:00Z' },
    { liveEditedAt: '2026-12-01T11:00:00Z', liveEditedFields: [] },
    { slackEditedAt: '2026-12-01T11:00:00Z' }, { editedInSlack: true }, { slackFormEditTs: '1796122800.000001' }]) {
    const d = { ...base, ...legacy };
    assert.equal(assess(d, observed(d)).status, 'unverified', 'unspecified legacy manual fields stay protected');
  }
  const photoOnly = { ...base, liveEditedFields: ['photoUrl'] };
  assert.equal(assess(photoOnly, observed(photoOnly)).status, 'changed');
  for (const field of ['price', 'originalPrice', 'discount', 'discountPercent', 'minimumSpend', 'conditions', 'couponCode']) {
    const d = { ...base, [field]: 'unverified-value' };
    assert.equal(assess(d, observed(d)).status, 'unverified', field);
  }
});

test('platform voucher and unrelated restaurant are excluded; social-only Super Deals need a bound menu', () => {
  assert.equal(isLieferandoOfferDeal({ ...base, brand: 'Lieferando', url: 'https://www.lieferando.at/en/deals/voucher/' }), false);
  assert.equal(isLieferandoOfferDeal({ ...base, url: 'https://other.example/menu', title: 'Lunch special', description: 'Lunch' }), false);
  const social = { ...base, url: 'https://www.instagram.com/p/Approved/', title: '40 % auf Lieferando Super Deals' };
  assert.equal(isLieferandoOfferDeal(social), true); assert.equal(lieferandoMenuUrlFor(social), null);
  assert.equal(assessLieferandoOfferValidity(social, { now, cache: {}, policy }).reason, 'verified-menu-url-missing');
});

async function fixture(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lieferando-validity-'));
  const put = (file, value) => { const p = path.join(root, file); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(value)); };
  try { put('reviews/live-deal-integrity-policy.json', policy); put('docs/deals.json', { deals: [] }); await fn({ root, put }); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}
const response = html => new Response(html, { headers: { 'content-type': 'text/html' } });
const mockFetch = (deals, calls, handler = d => response(page(d))) => async (url, init) => {
  calls.push(url); assert.equal(init.redirect, 'manual');
  if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
  const deal = deals.find(d => d.url === url); assert.ok(deal, 'only a known menu is read'); return handler(deal);
};

test('normal maintenance refreshes complete descriptions within four offer/five HTTP slots and rotates held originals', () => fixture(async ({ root, put }) => {
  const deals = Array.from({ length: 5 }, (_, i) => ({ ...base, id: `menu-${i}`, url: `https://www.lieferando.at/speisekarte/test-${i}` }));
  put('docs/deals.json', { deals }); const calls = [];
  const first = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true, fetchImpl: mockFetch(deals, calls) });
  assert.equal(first.report.sourceRequests, 5); assert.equal(first.report.offerPageAttempts, 4); assert.equal(calls.length, 5);
  assert.equal(Object.keys(first.cache.lieferandoOffers).length, 4);
  const bytes = JSON.stringify(first.cache.lieferandoOffers);
  put('docs/deals.json', { deals: [] });
  put('reviews/live-deal-integrity-state.json', { version: 1, corrections: [], quarantined: deals.map(originalDeal => ({
    id: originalDeal.id, kind: 'lieferando-current-offer-unverified', originalDeal, quarantinedAt: now.toISOString(),
  })) });
  calls.length = 0;
  const second = await refreshMaintenanceEvidence({ root, now: new Date(+now + hour), renewRedemptions: true, fetchImpl: mockFetch(deals, calls) });
  assert.deepEqual(calls, [deals[4].url]); assert.equal(second.report.sourceRequests, 1);
  assert.equal(JSON.stringify(Object.fromEntries(Object.entries(second.cache.lieferandoOffers).filter(([id]) => id !== deals[4].id))), bytes);
  const third = await refreshMaintenanceEvidence({ root, now: new Date(+now + 2 * hour), renewRedemptions: true, fetchImpl: () => assert.fail('cooldown must prevent another request') });
  assert.equal(third.report.sourceRequests, 0); assert.equal(third.report.offerPageAttempts, 0);
  calls.length = 0;
  const fourth = await refreshMaintenanceEvidence({ root, now: new Date(+now + 24 * hour), renewRedemptions: true, fetchImpl: mockFetch(deals, calls) });
  assert.equal(fourth.report.sourceRequests, 5); assert.equal(fourth.report.offerPageAttempts, 4);
  assert(!calls.includes(deals[4].url), 'the most recently checked menu keeps its original later deadline');
}));

test('real provider refusal blocks the origin and retained Retry-After wins over 24-hour freshness', () => fixture(async ({ root, put }) => {
  const deals = [base, { ...base, id: 'other', url: 'https://www.lieferando.at/speisekarte/other' }];
  put('docs/deals.json', { deals }); const calls = [];
  const first = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true,
    fetchImpl: mockFetch(deals, calls, () => new Response('Forbidden', { status: 403, headers: { 'retry-after': '172800' } })) });
  assert.deepEqual(calls, ['https://www.lieferando.at/robots.txt', base.url]);
  assert.equal(first.cache.entries[base.url].nextAttemptAt, new Date(+now + 48 * hour).toISOString());
  assert.equal(first.report.lieferando[0].status, 'unverified');
  const later = await refreshMaintenanceEvidence({ root, now: new Date(+now + 25 * hour), renewRedemptions: true, fetchImpl: () => assert.fail('real origin pause is still active') });
  assert.equal(later.report.sourceRequests, 0);
}));

test('reviewed Cios social source is read through the exact Lieferando menu alias without changing its original URL', () => fixture(async ({ root, put }) => {
  const deal = { ...base, id: 'meta-ig-17957451630296459', brand: 'Cios Grill',
    url: 'https://www.instagram.com/reel/Df6-pVox_B_/', postalCode: '1010',
    address: 'Franz-Josefs-Kai 15, 1010 Wien', distance: 'Franz-Josefs-Kai 15, 1010 Wien' };
  const url = 'https://www.lieferando.at/speisekarte/cios-grill-am-schwedenplatz-franz-josefs-kai';
  assert.equal(lieferandoMenuUrlFor(deal), url);
  assert.equal(lieferandoMenuUrlFor({ ...deal, id: 'other' }), null);
  assert.equal(lieferandoMenuUrlFor({ ...deal, address: 'Franz-Josefs-Kai 16, 1010 Wien' }), null);
  const menuDeal = { ...deal, url, brand: "Cio's Grill am Schwedenplatz" };
  const html = page(menuDeal, undefined, state => { state.common.menu.restaurantInfo.restaurant.location.streetAddress = 'Franz-Josefs-Kai 15'; });
  const row = createLieferandoOfferObservation(deal, { html, finalUrl: url, status: 200 }, now);
  assert.equal(row.status, 'verified'); assert.equal(assess(deal, row).status, 'changed');
  const wrongStreet = html.replace('"streetAddress":"Franz-Josefs-Kai 15"', '"streetAddress":"Franz-Josefs-Kai 16"');
  assert.equal(createLieferandoOfferObservation(deal, { html: wrongStreet, finalUrl: url, status: 200 }, now).status, 'unverified');
  put('docs/deals.json', { deals: [deal] });
  const calls = [];
  const result = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true, fetchImpl: async (target, init) => {
    calls.push(target); assert.equal(init.redirect, 'manual');
    if (target === 'https://www.lieferando.at/robots.txt') return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } });
    assert.equal(target, url, 'never request the Instagram post as a current menu'); return response(html);
  } });
  assert.deepEqual(calls, ['https://www.lieferando.at/robots.txt', url]);
  assert.equal(result.report.sourceRequests, 2);
  assert.equal(result.cache.lieferandoOffers[deal.id].sourceUrl, url);
  assert.equal(result.report.lieferando[0].status, 'changed');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'docs/deals.json'))).deals[0].url, deal.url);
  await refreshMaintenanceEvidence({ root, now: new Date(+now + hour), renewRedemptions: true, fetchImpl: () => assert.fail('alias must share cooldown') });
}));


test('a content-bound locked photo never silently inherits approval for a changed campaign copy', () => {
  const deal = { ...base, approvedDealImage: { status: 'locked', sha256: 'existing-approved-photo', photoUrl: base.photoUrl } };
  const before = structuredClone(deal);
  const result = assess(deal, observed(deal));
  assert.equal(result.status, 'unverified');
  assert.equal(result.reason, 'changed-offer-needs-bound-photo-review');
  assert.deepEqual(deal, before);
  assert.equal(result.patch, undefined);
});
