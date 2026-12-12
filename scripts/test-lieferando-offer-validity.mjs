import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  isLieferandoOfferDeal, lieferandoMenuUrlFor, createLieferandoOfferObservation, createLieferandoDiscoveryObservation,
  assessLieferandoOfferValidity, lieferandoClaimHash, lieferandoEditHash,
} from '../scraper/lieferando-offer-validity.js';
import { refreshMaintenanceEvidence as rawRefreshMaintenanceEvidence } from './refresh-maintenance-evidence.mjs';
import { lieferandoDiscoveryUrlFor } from '../scraper/lieferando-discovery-evidence.js';
import { photoDigest, photoSubjectHash, normalizeApprovedDealImage } from './deal-photo-contract.mjs';
import { applyLiveDealEditsToBundle } from './live-deal-edits-lib.mjs';
import { reconcileLieferandoFreshness } from './live-deal-integrity.mjs';
const refreshMaintenanceEvidence = options => rawRefreshMaintenanceEvidence({ ...options, clock: options.clock || (() => options.now || new Date()) });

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
const discoveryFixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/lieferando-discovery-at-20261210.json', import.meta.url), 'utf8')).fixtures;
const originalClaims = JSON.parse(fs.readFileSync(new URL('./fixtures/lieferando-original-claims-20261210.json', import.meta.url), 'utf8')).entries;
const apiNow = new Date('2026-12-10T10:15:00Z');
const apiUrl = deal => lieferandoDiscoveryUrlFor(deal, lieferandoMenuUrlFor(deal));
function actualApi(index = 0) {
  const fixture = structuredClone(discoveryFixtures[index]);
  const target = fixture.data.restaurants.find(r => r.id === fixture.targetId);
  const menu = 'https://www.lieferando.at/speisekarte/' + target.uniqueName;
  const deal = { ...base, id: ['g2-mpwntm','g2-1v4lzp8','meta-ig-17957451630296459'][index],
    brand: index === 2 ? 'Cios Grill' : target.name, postalCode: target.address.postalCode,
    distance: `${target.address.postalCode} Wien`, url: index === 2 ? 'https://www.instagram.com/reel/Df6-pVox_B_/' : menu,
    ...(index === 2 ? { address: 'Franz-Josefs-Kai 15, 1010 Wien', distance: 'Franz-Josefs-Kai 15, 1010 Wien' } : {}) };
  return { deal, page: { ...fixture.originalResponse, finalUrl: fixture.originalResponse.url, body: JSON.stringify(fixture.data) } };
}
function apiObserved(deal, page, at = apiNow, edits = []) {
  return createLieferandoDiscoveryObservation(deal, page, at, edits);
}
const apiAssess = (deal, row, options = {}) => assessLieferandoOfferValidity(deal, { now: apiNow, policy, cache: proofCache(row), ...options });

test('a restaurant mislabelled as the platform still requires a bound merchant receipt', () => {
  const { deal, page } = actualApi();
  const mislabelled = { ...deal, brand: 'Lieferando' };
  assert.equal(isLieferandoOfferDeal(mislabelled), true);
  assert.equal(lieferandoMenuUrlFor(mislabelled), deal.url);
  assert.equal(assessLieferandoOfferValidity(mislabelled, { now: apiNow, policy }).reason, 'current-offer-proof-missing');
  assert.equal(apiObserved(mislabelled, page).status, 'unverified', 'a matching URL alone cannot establish the merchant');
  assert.equal(apiObserved(deal, page).status, 'verified');
});

// Synthetic transport envelopes exercise budgets/rotation. They reuse the
// observed schema but never stand in for proof of current production offers.
function discoveryBody(deals, url) {
  const postalCode = url.split('/').at(-1);
  return JSON.stringify({ metaData: { canonicalName: postalCode, district: postalCode, postalCode,
    deliveryArea: postalCode, area: 'Wien', resultCount: deals.length },
    restaurants: deals.map((deal, index) => ({ ...structuredClone(discoveryFixtures[0].data.restaurants.find(r => r.id === '21502809')),
      id: String(80000000 + index), name: deal.brand, uniqueName: deal.url.split('/').at(-1),
      address: { firstLine: 'Testgasse 1', postalCode, city: 'Wien' } })),
    filters: { exclusive_offers: { restaurantIds: [] } } });
}
const apiResponse = (body, at = now) => new Response(body, { headers: { 'content-type': 'application/json', date: at.toUTCString() } });
const mockFetch = (deals, calls, at = now, handler) => async (url, init) => {
  calls.push(url); assert.equal(init.redirect, 'manual'); assert.equal(init.credentials, 'omit');
  assert.equal(init.headers.accept, 'application/json');
  const matching = deals.filter(d => apiUrl(d) === url); assert(matching.length, 'only a known approved postcode API route is read');
  return handler ? handler(url, matching) : apiResponse(discoveryBody(matching, url), at);
};

test('normal API maintenance retains four offer/five HTTP limits and rotates open held originals', () => fixture(async ({ root, put }) => {
  const deals = Array.from({ length: 5 }, (_, i) => ({ ...base, id: `menu-${i}`, postalCode: `10${i+1}0`,
    distance: `10${i+1}0 Wien`, url: `https://www.lieferando.at/speisekarte/test-${i}` }));
  put('docs/deals.json', { deals }); const calls = [];
  const first = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true, fetchImpl: mockFetch(deals, calls) });
  assert.equal(first.report.sourceRequests, 4); assert.equal(first.report.offerPageAttempts, 4); assert.equal(calls.length, 4);
  assert(first.report.sourceRequests <= 5); assert.equal(Object.keys(first.cache.lieferandoOffers).length, 4);
  assert(first.report.lieferando.slice(0,4).every(r => r.status === 'changed'));
  const bytes = JSON.stringify(first.cache.lieferandoOffers);
  put('docs/deals.json', { deals: [] });
  put('reviews/live-deal-integrity-state.json', { version: 1, corrections: [], quarantined: deals.map(originalDeal => ({
    id: originalDeal.id, kind: 'lieferando-current-offer-unverified', originalDeal, quarantinedAt: now.toISOString(),
  })) });
  calls.length = 0;
  const later = new Date(+now + hour);
  const second = await refreshMaintenanceEvidence({ root, now: later, renewRedemptions: true, fetchImpl: mockFetch(deals, calls, later) });
  assert.deepEqual(calls, [apiUrl(deals[4])]); assert.equal(second.report.sourceRequests, 1);
  assert.equal(JSON.stringify(Object.fromEntries(Object.entries(second.cache.lieferandoOffers).filter(([id]) => id !== deals[4].id))), bytes);
  const third = await refreshMaintenanceEvidence({ root, now: new Date(+now + 2 * hour), renewRedemptions: true, fetchImpl: () => assert.fail('cooldown must prevent another request') });
  assert.equal(third.report.sourceRequests, 0); assert.equal(third.report.offerPageAttempts, 0);
  calls.length = 0; const tomorrow = new Date(+now + 24 * hour);
  const fourth = await refreshMaintenanceEvidence({ root, now: tomorrow, renewRedemptions: true, fetchImpl: mockFetch(deals, calls, tomorrow) });
  assert.equal(fourth.report.sourceRequests, 4); assert.equal(fourth.report.offerPageAttempts, 4);
  assert(!calls.includes(apiUrl(deals[4])), 'most recently checked menu keeps its later original deadline');
}));

test('one postcode response checks every due approved restaurant without consuming extra HTTP or offer slots', () => fixture(async ({root,put}) => {
  const deals = Array.from({length:6},(_,i)=>({...base,id:`same-area-${i}`,url:`https://www.lieferando.at/speisekarte/same-area-${i}`}));
  put('docs/deals.json',{deals});const calls=[];
  const result=await refreshMaintenanceEvidence({root,now,renewRedemptions:true,fetchImpl:mockFetch(deals,calls)});
  assert.deepEqual(calls,[apiUrl(deals[0])]);assert.equal(result.report.sourceRequests,1);assert.equal(result.report.offerPageAttempts,1);
  assert.equal(Object.keys(result.cache.lieferandoOffers).length,6);assert(result.report.lieferando.every(r=>r.status==='changed'));
}));

test('real API refusal stops its origin and retained Retry-After wins over 24-hour freshness', () => fixture(async ({ root, put }) => {
  const deals = [base, { ...base, id: 'other', postalCode: '1120', distance:'1120 Wien', url: 'https://www.lieferando.at/speisekarte/other' }];
  put('docs/deals.json', { deals }); const calls = [];
  const first = await refreshMaintenanceEvidence({ root, now, renewRedemptions: true,
    fetchImpl: mockFetch(deals, calls, now, () => new Response('Forbidden', { status: 403, headers: { 'retry-after': '172800' } })) });
  assert.deepEqual(calls, [apiUrl(base)]);
  assert.equal(first.cache.entries[apiUrl(base)].nextAttemptAt, new Date(+now + 48 * hour).toISOString());
  assert.equal(first.report.lieferando[0].status, 'unverified');assert.equal(first.report.lieferando[1].deferred.reason,'host-pause');
  const later = await refreshMaintenanceEvidence({ root, now: new Date(+now + 25 * hour), renewRedemptions: true, fetchImpl: () => assert.fail('real API origin pause is still active') });
  assert.equal(later.report.sourceRequests, 0);
}));

test('website challenge pause stays byte-identical while the independent public API uses its own admission', () => fixture(async ({root,put}) => {
  const websitePause = {url:base.url,httpStatus:403,checkedAt:now.toISOString(),nextAttemptAt:new Date(+now+24*hour).toISOString(),reason:'source-http-403'};
  const pauseFile = {'https://www.lieferando.at':{retryAt:new Date(+now+24*hour).toISOString(),reason:'website-challenge'}};
  put('reviews/maintenance-source-evidence.json',{version:1,entries:{[base.url]:websitePause}});
  put('docs/reviewed-social-source-pause.json',pauseFile);put('docs/deals.json',{deals:[base]});const calls=[];
  const result=await refreshMaintenanceEvidence({root,now,renewRedemptions:true,fetchImpl:mockFetch([base],calls)});
  assert.deepEqual(calls,[apiUrl(base)]);assert.deepEqual(result.cache.entries[base.url],websitePause);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'docs/reviewed-social-source-pause.json'))),pauseFile);
  assert.equal(result.report.lieferando[0].status,'changed');
}));

test('reviewed Cios source uses its exact API branch and retains its original Instagram URL', () => fixture(async ({ root, put }) => {
  const {deal,page:apiPage}=actualApi(2), url='https://www.lieferando.at/speisekarte/cios-grill-am-schwedenplatz-franz-josefs-kai';
  assert.equal(lieferandoMenuUrlFor(deal),url);assert.equal(lieferandoMenuUrlFor({...deal,id:'other'}),null);
  assert.equal(lieferandoMenuUrlFor({...deal,address:'Franz-Josefs-Kai 16, 1010 Wien'}),null);
  // Retain the former HTML parser's exact alias boundary as a compatibility check.
  const menuDeal={...deal,url,brand:"Cio's Grill am Schwedenplatz"};
  const html=page(menuDeal,undefined,state=>{state.common.menu.restaurantInfo.restaurant.location.streetAddress='Franz-Josefs-Kai 15';});
  assert.equal(createLieferandoOfferObservation(deal,{html,finalUrl:url,status:200},now).status,'verified');
  const wrongStreet=html.replace('"streetAddress":"Franz-Josefs-Kai 15"','"streetAddress":"Franz-Josefs-Kai 16"');
  assert.equal(createLieferandoOfferObservation(deal,{html:wrongStreet,finalUrl:url,status:200},now).status,'unverified');
  put('docs/deals.json',{deals:[deal]});const calls=[];
  const result=await refreshMaintenanceEvidence({root,now:apiNow,renewRedemptions:true,
    fetchImpl:mockFetch([deal],calls,apiNow,()=>apiResponse(apiPage.body,apiNow))});
  assert.deepEqual(calls,[apiUrl(deal)]);assert.equal(result.report.sourceRequests,1);
  assert.equal(result.cache.lieferandoOffers[deal.id].sourceUrl,url);assert.equal(result.report.lieferando[0].status,'changed');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'docs/deals.json'))).deals[0].url,deal.url);
  await refreshMaintenanceEvidence({root,now:new Date(+apiNow+hour),renewRedemptions:true,fetchImpl:()=>assert.fail('alias shares cooldown')});
}));

test('API completion clock accepts a real Date later than run start and keeps that exact observation time', () => fixture(async ({root,put}) => {
  const completed=new Date(+now+5000);put('docs/deals.json',{deals:[base]});const calls=[];
  const result=await refreshMaintenanceEvidence({root,now,clock:()=>completed,renewRedemptions:true,fetchImpl:mockFetch([base],calls,completed)});
  assert.equal(result.cache.lieferandoOffers[base.id].checkedAt,completed.toISOString());
  assert.equal(result.cache.lieferandoOffers[base.id].apiSource.readAt,completed.toISOString());
  assert.equal(result.report.lieferando[0].status,'changed');
}));

test('actual API wrapper corrects 40 to 30 while discarding stale prices and keeping the original source/photo', () => {
  const {deal,page}=actualApi(),before=structuredClone(deal),row=apiObserved(deal,page),result=apiAssess(deal,row);
  assert.equal(row.status,'verified');assert.equal(row.sourceKind,'lieferando-discovery-offer-v1');
  assert.equal(result.status,'changed');assert.match(result.patch.title,/30 % auf ausgewählte Produkte bei Lieferando/);
  assert.equal(result.patch.title, '30 % auf ausgewählte Produkte bei Lieferando – ' + deal.brand);
  assert.doesNotMatch(JSON.stringify(result.patch),/40|Super.Deals|6 €|10 €/);
  assert.deepEqual(Object.keys(result.patch).sort(),['description','title']);assert.deepEqual(deal,before);
  assert.equal(result.provenance.sourceUrl,deal.url);assert.equal(deal.photoUrl,base.photoUrl);
  const corrected={...deal,...result.patch},cache=proofCache(row);
  assert.equal(apiAssess(corrected,row).status,'unverified','changed copy requires its exact correction receipt');
  cache.lieferandoCorrections={[deal.id]:{inputHash:result.inputHash,resultHash:result.resultHash,sourceHash:result.provenance.sourceHash}};
  assert.equal(apiAssess(corrected,row,{cache}).status,'confirmed');
});

test('corrected Cios selected-product copy remains tracked and can be verified again without Super Deals wording', () => {
  const {deal,page}=actualApi(2),row=apiObserved(deal,page),result=apiAssess(deal,row);
  assert.equal(result.status,'changed');const corrected={...deal,...result.patch};
  assert.doesNotMatch(corrected.title+' '+corrected.description,/Super.Deals/i);
  assert.equal(isLieferandoOfferDeal(corrected),true);assert.equal(lieferandoMenuUrlFor(corrected),row.sourceUrl);
  const fresh=apiObserved(corrected,page);assert.equal(fresh.status,'verified');
  assert.equal(apiAssess(corrected,fresh).status,'confirmed');assert.equal(corrected.url,deal.url);
});

test('actual API receipt keeps read time and expires on HTTP Date/Age even when replay and receipt time are newer', () => {
  const {deal,page}=actualApi(),row=apiObserved(deal,page,new Date(+apiNow+6*hour));
  assert.equal(row.checkedAt,page.checkedAt);assert.equal(row.nextAttemptAt,new Date(Date.parse(page.checkedAt)+24*hour).toISOString());
  for(const stalePart of [{date:new Date(+apiNow-23*hour).toUTCString()},{age:'82800'}]) {
    const source={...page,checkedAt:apiNow.toISOString(),date:apiNow.toUTCString(),...stalePart};
    const proof=apiObserved(deal,source);assert.equal(proof.status,'verified');assert.equal(apiAssess(deal,proof).status,'changed');
    assert.equal(apiAssess(deal,proof,{now:new Date(+apiNow+hour-1)}).status,'changed');
    assert.equal(apiAssess(deal,proof,{now:new Date(+apiNow+hour)}).status,'unverified');
    assert.equal(apiAssess(deal,proof,{now:new Date(+apiNow+hour)}).reason,'current-api-proof-stale-or-unbound');
  }
  for(const changed of [{date:new Date(+apiNow+1000).toUTCString()},{age:'86400'},
    {checkedAt:new Date(+apiNow+1).toISOString()}])assert.equal(apiObserved(deal,{...page,...changed}).status,'unverified');
});

test('fresh API proof cannot overwrite new manual edits or inherit a stale manual-copy authorization', () => {
  const {deal:original,page}=actualApi(),deal={...original,liveEditedFields:['title','description']};
  const edits=[{dealId:deal.id,title:deal.title,description:deal.description,updatedAt:'2026-12-01T11:00:00Z'}];
  const row=apiObserved(deal,page,apiNow,edits);
  assert.equal(apiAssess(deal,row,{edits}).reason,'new-owner-copy-awaits-current-authorization');
  const allowed={...policy,lieferandoFreshness:{...policy.lieferandoFreshness,manualOverrides:[{
    id:deal.id,url:deal.url,brand:deal.brand,approvedAt:deal.approvedAt,editHash:lieferandoEditHash(deal,edits)}]}};
  assert.equal(apiAssess(deal,row,{edits,policy:allowed}).status,'changed');
  const ownerChanged={...deal,title:'50 % auf Lieferando Super Deals',description:'50 % auf Lieferando Super Deals'};
  const newerEdits=[{...edits[0],title:ownerChanged.title,description:ownerChanged.description,updatedAt:'2026-12-10T10:14:00Z'}];
  assert.equal(apiAssess(ownerChanged,row,{edits:newerEdits,policy:allowed}).status,'unverified');
  const fresh=apiObserved(ownerChanged,page,apiNow,newerEdits);
  assert.equal(apiAssess(ownerChanged,fresh,{edits:newerEdits,policy:allowed}).reason,'new-owner-copy-awaits-current-authorization');
});



test('a content-bound locked photo never silently inherits approval for a changed campaign copy', () => {
  const deal = { ...base, approvedDealImage: { status: 'locked', sha256: 'existing-approved-photo', photoUrl: base.photoUrl } };
  const before = structuredClone(deal);
  const result = assess(deal, observed(deal));
  assert.equal(result.status, 'unverified');
  assert.equal(result.reason, 'changed-offer-needs-bound-photo-review');
  assert.deepEqual(deal, before);
  assert.equal(result.patch, undefined);
});


test('valid same-subject locked photo permits a rate correction while changed subject or malformed lock remains held', () => {
  const {deal:original,page}=actualApi();
  const sha='a'.repeat(64),photoUrl=`https://freefinder.at/assets/approved-deal-photos/${photoDigest(original.id).slice(0,16)}-${sha}.jpg`;
  const deal={...original,title:'Marden: 40 % auf Lieferando Super Deals',description:'40 % auf ausgewählte Lieferando Super Deals.',
    photoUrl,approvedDealImage:{version:1,status:'locked',photoUrl,sha256:sha,assetKey:'restaurant',kind:'merchant-photo',approvedAt:'2026-12-01T10:00:00Z'}};
  assert(normalizeApprovedDealImage(deal.approvedDealImage,deal.id,deal.photoUrl));
  const before=structuredClone(deal),result=apiAssess(deal,apiObserved(deal,page));
  assert.equal(result.status,'changed');assert.equal(photoSubjectHash(deal),photoSubjectHash({...deal,...result.patch}));
  assert.deepEqual(deal,before);assert.equal(result.patch.photoUrl,undefined);assert.equal(result.patch.approvedDealImage,undefined);
  const burger={...deal,title:'Marden: 40 % auf Burger bei Lieferando Super Deals',approvedDealImage:{...deal.approvedDealImage,assetKey:'burger'}};
  const blocked=apiAssess(burger,apiObserved(burger,page));
  assert.equal(blocked.status,'unverified');assert.equal(blocked.reason,'changed-offer-needs-bound-photo-review');
  for(const image of [{...deal.approvedDealImage,sha256:'b'.repeat(64)},{...deal.approvedDealImage,approvedAt:'invalid'},
    {...deal.approvedDealImage,photoUrl:'https://example.test/other.jpg'}]) {
    const invalid={...deal,approvedDealImage:image};
    assert.equal(apiAssess(invalid,apiObserved(invalid,page)).reason,'changed-offer-needs-bound-photo-review');
  }
});


// Synthetic later rates/clocks exercise the lifecycle using the actual saved
// API schema. They are not claims of later real provider reads or prices.
function laterApiPage(page, deal, at, percent, open = true) {
  const data = JSON.parse(page.body), slug = lieferandoMenuUrlFor(deal).split('/').at(-1);
  const restaurant = data.restaurants.find(row => row.uniqueName === slug);
  restaurant.deals.find(offer => offer.offerType === 'ItemLevelDiscount').description = `${percent} % Rabatt auf ausgewählte Produkte`;
  restaurant.isOpenNowForDelivery = open; restaurant.availability.delivery.isOpen = open;
  return { ...page, checkedAt: at.toISOString(), date: at.toUTCString(), age: null, body: JSON.stringify(data) };
}

for (const index of [0,2]) for (const updateBeforeReplay of [false,true]) test(
  `persistent ${index === 0 ? 'Marden' : 'Cios'} edits survive 30→20→25 and repeated replay; update-before-replay=${updateBeforeReplay}`, () => {
  const { page } = actualApi(index);
  const { deal: original, edits } = structuredClone(originalClaims[index === 0 ? 0 : 1]);
  const state = { version: 1, quarantined: [], corrections: [] }, cache = {};
  const replay = (deal, at, rows = edits) => applyLiveDealEditsToBundle({ deals: [deal] }, { edits: rows },
    { checkedAt: at.toISOString() }).bundle.deals[0];
  const editorial = replay(original, apiNow), inputHash = lieferandoClaimHash(editorial);
  const allowed = { ...policy, sourceBackedCorrections: true, lieferandoFreshness: {
    ...policy.lieferandoFreshness, manualOverrides: [{ id: editorial.id, url: editorial.url, brand: editorial.brand,
      approvedAt: editorial.approvedAt, editHash: lieferandoEditHash(editorial, edits) }] } };
  const reconcile = (deal, at) => reconcileLieferandoFreshness([deal], { state, cache, edits, policy: allowed, now: at });
  const firstObservation = apiObserved(editorial, page, apiNow, edits);
  cache.lieferandoOffers = { [editorial.id]: firstObservation };
  let result = reconcile(editorial, apiNow), current = result.deals[0];
  assert.equal(result.quarantined.length, 0); assert.match(current.title, /30 %/);
  const firstLineage = cache.lieferandoCorrections[editorial.id];
  // Model the currently deployed old three-field receipt. It cannot grant
  // reverse lineage to a new observation, but the original forward proof can
  // upgrade it even when the current published copy needs no change.
  cache.lieferandoCorrections[editorial.id] = { inputHash: firstLineage.inputHash,
    resultHash: firstLineage.resultHash, sourceHash: firstLineage.sourceHash };
  const nextAt = new Date(+apiNow + hour);
  cache.lieferandoOffers[editorial.id] = apiObserved(current, laterApiPage(page, current, nextAt, 30), nextAt, edits);
  assert.equal(apiAssess(replay(current, nextAt), cache.lieferandoOffers[editorial.id],
    { now: nextAt, cache, edits, policy: allowed }).reason, 'published-claim-changed-since-read');
  cache.lieferandoOffers[editorial.id] = firstObservation;
  result = reconcile(current, apiNow);
  assert.equal(result.assessments[0].status, 'confirmed'); assert.equal(result.corrections.length, 0);
  assert.equal(cache.lieferandoCorrections[editorial.id].version, 1);
  assert.equal(cache.lieferandoCorrections[editorial.id].inputHash, inputHash);
  let previousSourceHash = firstObservation.contentHash;
  for (const [step, percent] of [30,20,25].entries()) {
    const at = new Date(+apiNow + (step + 1) * hour), observedCopy = current;
    const row = apiObserved(observedCopy, laterApiPage(page, observedCopy, at, percent, step % 2 === 1), at, edits);
    assert.equal(row.status, 'verified'); assert.notEqual(row.contentHash, previousSourceHash, 'fresh rate/opening state changes source hash');
    previousSourceHash = row.contentHash; cache.lieferandoOffers[editorial.id] = row;
    if (step === 0) for (const mismatch of [{ editHash: '0'.repeat(64) }, { sourceUrl: original.url + '/other' },
      { sourceKind: 'another-provider' }, { approvedAt: '2026-12-02T10:00:00Z' },
      { inputHash: '0'.repeat(64), replayClaimHash: '0'.repeat(64) }, { checkedAt: new Date(+at + 1).toISOString() }]) {
      const mismatchedCache = { ...cache, lieferandoCorrections: { [editorial.id]: { ...cache.lieferandoCorrections[editorial.id], ...mismatch } } };
      assert.equal(apiAssess(replay(current, at), row, { now: at, cache: mismatchedCache, edits, policy: allowed }).reason,
        'published-claim-changed-since-read', 'lineage cannot borrow a different edit/source/approval/input/future proof');
    }
    if (step === 0) assert.equal(apiAssess({ ...replay(current, at), promotionEvidence: '-99%' }, row,
      { now: at, cache, edits, policy: allowed }).reason, 'published-claim-changed-since-read',
      'an arbitrary residual field is not accepted as deterministic edit replay');
    if (updateBeforeReplay) {
      result = reconcile(current, at); assert.equal(result.quarantined.length, 0); current = result.deals[0];
      assert.equal(cache.lieferandoCorrections[editorial.id].inputHash, inputHash, 'ordinary update keeps authorised old-edit root');
    }
    for (let repeat = 0; repeat < 2; repeat++) {
      const replayed = replay(current, at);
      assert.equal(lieferandoClaimHash(replayed), cache.lieferandoCorrections[editorial.id].replayClaimHash, 'actual full edit replay is bound even when promotionEvidence remains newly corrected');
      if (index === 2) assert.notEqual(lieferandoClaimHash(replayed), inputHash, 'Cios title/description replay retains the newer promotionEvidence');
      const approvalInput = index === 0 && repeat === 0 ? { ...replayed, brand: 'Lieferando', logo: '🛵',
        logoUrl: 'https://freefinder.at/assets/brand-logos/lieferando-lieferando-at.png' } : replayed;
      result = reconcile(approvalInput, at); assert.equal(result.quarantined.length, 0); assert.equal(result.deals.length, 1);
      current = result.deals[0]; assert.match(current.title, new RegExp(`${percent} %`));
      assert.equal(current.brand, editorial.brand);
      if (approvalInput !== replayed) {
        assert.equal(current.logoUrl, '');
        assert.equal(current.logo, '🍴');
      }
      const bridge = cache.lieferandoCorrections[editorial.id];
      assert.equal(bridge.inputHash, inputHash); assert.equal(bridge.resultHash, lieferandoClaimHash(current));
      assert.equal(bridge.observationClaimHash, lieferandoClaimHash(observedCopy));
      assert.equal(bridge.editHash, lieferandoEditHash(editorial, edits));
      assert.equal(apiAssess(current, row, { now: at, cache, edits, policy: allowed }).status, 'confirmed');
    }
  }
  const ownerAt = new Date(+apiNow + 4 * hour);
  const newEdits = [{ ...edits[0], title: '50 % auf Lieferando Super Deals', description: '50 % auf Lieferando Super Deals.', updatedAt: ownerAt.toISOString() }];
  const ownerDeal = replay(current, ownerAt, newEdits);
  const ownerRead = apiObserved(ownerDeal, laterApiPage(page, ownerDeal, ownerAt, 25), ownerAt, newEdits);
  assert.equal(apiAssess(ownerDeal, ownerRead, { now: ownerAt, cache: { ...cache, lieferandoOffers: { [ownerDeal.id]: ownerRead } },
    edits: newEdits, policy: allowed }).reason, 'new-owner-copy-awaits-current-authorization');
});

test('only an exact unedited restaurant claim and a current discovery receipt can restore merchant identity', () => {
  const { page } = actualApi();
  const { deal, edits } = structuredClone(originalClaims[0]);
  const original = applyLiveDealEditsToBundle({ deals: [deal] }, { edits }, { checkedAt: apiNow.toISOString() }).bundle.deals[0];
  const row = apiObserved(original, page, apiNow, edits);
  const legacy = { ...original, brand: 'Lieferando' };
  const allowed = { ...policy, lieferandoFreshness: { ...policy.lieferandoFreshness, manualOverrides: [{ id: original.id,
    url: original.url, brand: original.brand, approvedAt: original.approvedAt, editHash: lieferandoEditHash(original, edits) }] } };
  const run = (input, proof = row, extra = {}) => apiAssess(input, proof, { policy: allowed, edits, ...extra });
  assert.equal(row.status, 'verified');
  assert.deepEqual(run(legacy).merchantIdentity, { from: 'Lieferando', to: 'Marden' });
  for (const [input, proof, extra] of [
    [{ ...legacy, distance: 'Other branch, 1120 Wien' }, row],
    [{ ...legacy, liveEditedFields: ['brand'] }, row],
    [{ ...legacy, photoUrl: 'https://example.test/retained.jpg' }, row],
    [legacy, { ...row, brand: 'Other Restaurant' }],
    [legacy, row, { now: new Date(Date.parse(row.checkedAt) + 24 * hour) }],
    [legacy, row, { edits: [{ ...edits[0], updatedAt: apiNow.toISOString() }] }],
  ]) {
    const result = run(input, proof, extra);
    assert.equal(result.status, 'unverified');
    assert.equal(result.patch, undefined);
  }
  const state = { version: 1, quarantined: [], corrections: [] };
  const publishingPolicy = { ...allowed, sourceBackedCorrections: true };
  const held = reconcileLieferandoFreshness([legacy], { state, edits, policy: publishingPolicy, now });
  assert.equal(held.deals.length, 0);
  const stillHeld = reconcileLieferandoFreshness([], { state, edits, policy: publishingPolicy,
    cache: proofCache(row), now: apiNow, maintenancePolicy: { protectedMerchants: ['Marden'] } });
  assert.equal(stillHeld.deals.length, 0, 'merchant repair cannot reopen a hold for a protected seller');
  assert.equal(stillHeld.recovered.length, 0);
});
