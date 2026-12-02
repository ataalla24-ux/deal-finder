import assert from 'node:assert/strict';
import { canonicalOfferUrl, selectMerchantOfferPages, extractMerchantOfferCandidates, currentMerchantCandidates, isMerchantWebsiteReview } from '../scraper/merchant-offer-discovery.js';
import { currentOriginalOffer, graphOriginalRecord } from '../scraper/current-original-offer.js';
import { discoveryAvailability } from '../scraper/discovery-availability.js';
import { discoveryRejection } from '../scraper/deal-discovery-policy.js';
import { buildConfig, normalizeGraphMediaItem, retainMetaOutbox } from '../scraper/meta-instagram-deals.js';
import { graphPostEvidenceFromEntry, buildInstagramGraphEvidencePayload, enrichDealWithInstagramGraphEvidence } from '../scraper/instagram-graph-evidence.js';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';
import { selectFirecrawlReviewDeals, combineFirecrawlReviewSelections, filterDuplicateDealsInRun, buildFirecrawlReviewMessage } from '../scraper/slack-notify.js';
import { mediaContentKey, reusableOcrEvidence, enrichInstagramGraphMedia } from '../scraper/instagram-media-evidence.js';
import { runDiscovery, fetchMerchantPage } from './discover-vienna-merchants.mjs';

const now = new Date('2026-11-11T12:00:00Z');
const website = 'https://cafe.example/';
const merchant = { name: 'Test Cafe', website, address: 'Testgasse 1, 1070 Wien',
  sourceUrl: 'https://www.openstreetmap.org/node/1', observedAt: now.toISOString() };
const task = { url: `${website}angebote`, merchant };
assert.equal(canonicalOfferUrl(`${task.url}?utm_source=ig#coffee`, website), task.url);
for (const name of ['espresso-special/', 'angebote/bestellen', 'tagesangebote.html', 'tagesangebot/', 'wochenangebot/', 'mittagsangebot/']) assert.equal(canonicalOfferUrl(website + name, website), website + name);
for (const value of ['/jobangebote', '/catering-angebote', '/angebote/login', '/speisekarte', '/B2B-Angebote',
  '/redaktionelle-grundsatze', '/attraktionen/', '/ch/aktionen/', '/Specials.pdf', '/angebot.jpg', '/veranstaltungen/special-guest']) {
  assert.equal(canonicalOfferUrl(new URL(value, website).href, website), '');
}
for (const url of ['https://evil.example/angebote', 'https://127.0.0.1/angebote', 'https://user:pass@cafe.example/angebote']) assert.equal(canonicalOfferUrl(url, website), '');
await assert.rejects(fetchMerchantPage('https://evil.example/angebote', 0, new URL(website).origin), /Cross-origin/);
await assert.rejects(fetchMerchantPage(task.url, 0, new URL(website).origin, () => false), /Robots redirect/);
const sites = { [website]: { status: 'ok', checkedAt: now.toISOString(), offerUrls: [task.url, `${task.url}#top`, `${website}special`] } };
assert.equal(selectMerchantOfferPages({ merchants: [merchant, merchant] }, sites, {}, now, 200).length, 1);
assert.equal(selectMerchantOfferPages({ merchants: [merchant] }, sites, {}, now, 0).length, 0);
assert.equal(selectMerchantOfferPages({ merchants: [merchant] }, sites, { [task.url]: { checkedAt: now.toISOString(), status: 'deferred' }, [`${website}special`]: { checkedAt: now.toISOString(), status: 'ok' } }, now, 200).length, 0);
const manyMerchants = Array.from({ length: 300 }, (_, i) => ({ ...merchant, website: `https://cafe${i}.example/` }));
const manySites = Object.fromEntries(manyMerchants.map(m => [m.website, { status: 'ok', checkedAt: now.toISOString(), offerUrls: [`${m.website}angebote`] }]));
assert.equal(selectMerchantOfferPages({ merchants: manyMerchants }, manySites, {}, now, 200).length, 40);
const productiveRows = Object.fromEntries(manyMerchants.slice(-20).map(m => [m.website + 'angebote', {
  status: 'ok', checkedAt: new Date(+now - 30 * 86400000).toISOString(), deals: [{ id: 'existing' }],
}]));
const congested = selectMerchantOfferPages({ merchants: manyMerchants }, manySites, productiveRows, now, 200);
assert.equal(congested.length, 40);
assert.equal(congested.filter(row => productiveRows[row.url]).length, 8);
assert.equal(new Set(congested.map(row => new URL(row.url).hostname)).size, 40);

assert.equal(selectMerchantOfferPages({ merchants: [merchant] }, sites, {}, now, 200, { sources: [{ url: website,
  cooldown: { reason: 'access-denied', nextRetryAt: '2026-11-15' } }] }).length, 0, 'respect Power host restriction');
assert.equal(selectMerchantOfferPages({ merchants: [merchant] }, sites, { [task.url]: { status: 'deferred', checkedAt: '2026-10-01', retryAt: '2026-12-01' } }, now, 200)[0].url, `${website}special`, 'respect longer Retry-After');

const html = '<article><h2>20 % Rabatt auf Pizza</h2><p>In 1070 Wien, gültig bis 30.11.2026. Nur Abholung.</p></article><article><h2>Zweiter Kaffee gratis</h2><p>In 1070 Wien, gültig bis 30.11.2026.</p></article>';
const deals = extractMerchantOfferCandidates(html, task, now);
assert.equal(deals.length, 2, JSON.stringify(deals));
assert.equal(filterDuplicateDealsInRun(deals).deals.length, 2, 'two offers on one merchant page must survive');
assert.equal(combineFirecrawlReviewSelections({}, { deals }, []).deals.length, 2);
assert.deepEqual(combineFirecrawlReviewSelections({}, { deals }, [deals[0]]).deals.map(d => d.id), [deals[1].id]);
assert.ok(deals.every(d => isMerchantWebsiteReview(d, now)));
assert.ok(deals[0].description.includes('Abholung'));
assert.equal(currentMerchantCandidates({ [task.url]: { status: 'ok', checkedAt: now.toISOString(), deals } }, now).length, 2);
assert.equal(currentMerchantCandidates({ x: { status: 'deferred', checkedAt: now.toISOString(), deals } }, now).length, 0);
const endDayState = { x: { status: 'ok', checkedAt: '2026-11-30T10:00:00Z', deals } };
assert.equal(currentMerchantCandidates(endDayState, new Date('2026-11-30T22:59:00Z')).length, 2, 'date-only offer lasts through its Vienna end day');
assert.equal(currentMerchantCandidates(endDayState, new Date('2026-11-30T23:00:00Z')).length, 0);
assert.equal(currentMerchantCandidates({ x: { status: 'ok', checkedAt: '2026-12-01', deals } }, now).length, 0);
for (const body of ['<h2>Pizza 12 Euro</h2>', '<h2>1+1 Bier gratis</h2>', '<h2>20 % Rabatt auf Pizza</h2><p>Nur in Graz bis 30.11.2026</p>', '<h2>Pizza gratis bis 01.11.2026 in Wien</h2>']) {
  assert.equal(extractMerchantOfferCandidates(body, task, now).length, 0, body);
}
// Actual first scheduled website run: a restaurant's directory homepage may
// belong to a mall or hotel group. Food category and Vienna lead are not proof.
for (const [title, description] of [
  ['Lieblingsshampoo XXL um 37,90 statt 63,10 Euro', 'Aktionen fuer Ihr Haar: Beratung, Schnitt, Pflege.'],
  ['Winter Prague: 20% off', 'Your stay includes a daily buffet breakfast, free Wi-Fi and gym.'],
  ['25% off connecting rooms', 'Explore Prague with family, daily breakfast for all.'],
  ['Fruehstueck und Ticket ab 160 Euro', '1 Nacht inkl. Fruehstueck und Ticket in Wien.'],
  ['Kaffee Pass 5+1 Gratis', 'Vom 01.11.2026 bis 28.02.2027 in den Sportsbars in NÖ, BGLD, STMK, KTN, OÖ und SBG.'],
]) {
  const rejected = { ...deals[0], title, description };
  assert.ok(discoveryRejection(rejected), title);
  assert.equal(isMerchantWebsiteReview(rejected, now), false, title);
  assert.equal(currentMerchantCandidates({ x: { status: 'ok', checkedAt: now.toISOString(), deals: [rejected] } }, now).length, 0);
  const validation = await validateDealsForSlack([rejected], { now, inspectDealUrlHealth: async url => ({ status: 200, finalUrl: url, dateHints: {} }) });
  assert.equal(validation.allowedDeals.length, 0, title);
  assert.equal(selectFirecrawlReviewDeals(validation.results, { now }).deals.length, 0, title);
}
assert.equal(canonicalOfferUrl('https://hotel.example/praguex/special-offers/', 'https://hotel.example/vienna/cafe'), '');
assert.equal(extractMerchantOfferCandidates('<article><h2>Shampoo zum Preis von 37,90 statt 63,10 Euro</h2><p>Gültig in Wien bis 30.11.2026.</p></article>', task, now).length, 0);
assert.equal(discoveryRejection({ ...deals[0], title: 'Fruehstueck im Hotelrestaurant: 1+1 gratis', description: 'Auch fuer externe Gaeste in Wien.' }), '');
for (const title of ['Kindermenü am Sonntag 5,90 statt 10,90 Euro', '2 Baguettes zum Preis von einem', 'Chicken Nuggets: 1+1 gratis']) {
  assert.equal(discoveryRejection({ ...deals[0], title, description: title }), '', title);
}
const genericOffers = extractMerchantOfferCandidates('<article><p>Bei jedem Burger mit Beilage erhalten Sie einen Stempel. Bei voller Karte 18,80 Euro Rabatt.</p></article><article><p>Mit jeder Bowl und Beilage eine Limonade gratis.</p></article>', task, now);
assert.equal(genericOffers.length, 2);
assert.equal(new Set(genericOffers.map(d => d.id)).size, 2, 'generic titles must not collapse different benefits');
const unresolved = extractMerchantOfferCandidates('<article><h2>20 % Rabatt auf Pizza</h2><p>Nur Abholung.</p></article>', task, now)[0];
assert.ok(unresolved);
assert.notEqual(unresolved.distance, merchant.address, 'directory address is not campaign evidence');
const singleVenueTask = { url: 'https://schmankerlbraeu.at/pages/himmlisch-guat_aktionen.html', merchant: { ...merchant, name: 'Schmankerl-Bräu', website: 'https://schmankerlbraeu.at/' } };
const singleVenueHtml = '<div id="content"><h1>Aktionen:</h1><div class="customPage"><h3>Montag- Samstag</h3><h3>ab 16 Uhr</h3><h3>1/2 Backhuhn mit Salat</h3><h3>nur € 9,90</h3></div><div class="blogPosts"><h3>Menüpass</h3><p>Jedes 11. Menü gratis!</p></div></div><div id="footer">Schmankerl-Bräu Landwehrstraße 6 (huma eleven) 1110 Wien</div>';
const singleVenue = extractMerchantOfferCandidates(singleVenueHtml, singleVenueTask, now);
assert.equal(singleVenue.length, 1);
assert.match(singleVenue[0].description, /Montag- Samstag.*ab 16 Uhr.*1\/2 Backhuhn mit Salat.*9,90/);
assert.doesNotMatch(singleVenue[0].description, /Menüpass|gratis/);
assert.equal(singleVenue[0].type, 'rabatt', 'a menu-pass teaser must not turn the paid chicken into a free meal');
assert.equal(singleVenue[0].address, 'Landwehrstraße 6, 1110 Wien');
assert.equal(singleVenue[0].evidence.offerTiming.recurring, true);
assert.equal(singleVenue[0].reviewRequired, true);
assert.equal(extractMerchantOfferCandidates(singleVenueHtml.replace('Landwehrstraße 6', 'Andere Straße 2'), singleVenueTask, now)[0].address, undefined, 'changed venue is not guessed');
assert.equal(extractMerchantOfferCandidates(singleVenueHtml.replace('Aktionen:', 'Speisekarte:'), singleVenueTask, now).length, 0, 'ordinary menu is not the reviewed promotional layout');
assert.equal(extractMerchantOfferCandidates(singleVenueHtml.replace('customPage', 'newLayout'), singleVenueTask, now).length, 0, 'unknown layout cannot borrow sidebar benefits');
const singleVenueValidation = await validateDealsForSlack(singleVenue, { now, inspectDealUrlHealth: async url => ({ status: 200, finalUrl: url, dateHints: {} }) });
assert.equal(singleVenueValidation.allowedDeals.length, 1, JSON.stringify(singleVenueValidation.results));
const websiteResult = await validateDealsForSlack([unresolved], { now, inspectDealUrlHealth: async url => ({ status: 200, finalUrl: url, dateHints: {} }) });
assert.equal(websiteResult.allowedDeals.length, 0);
const review = selectFirecrawlReviewDeals(websiteResult.results, { now });
assert.equal(review.deals.length, 1, JSON.stringify(websiteResult.results));
assert.match(buildFirecrawlReviewMessage(review.deals[0], 1), /Prüfkandidat/);
assert.equal(selectFirecrawlReviewDeals([{ deal: unresolved, decision: { allowed: false, reasons: ['abgelaufen'] } }], { now }).deals.length, 0);
assert.equal(selectFirecrawlReviewDeals(websiteResult.results, { now: new Date('2026-11-21') }).deals.length, 0);

const unresolvedHomepage = extractMerchantOfferCandidates('<article><h2>20 % Rabatt auf Pizza</h2><p>Nur Abholung.</p></article>',
  { url: website, merchant, pageKind: 'homepage' }, now)[0];
assert.ok(unresolvedHomepage && isMerchantWebsiteReview(unresolvedHomepage, now));
const homepageValidation = await validateDealsForSlack([unresolvedHomepage], { now,
  inspectDealUrlHealth: async url => ({ status: 200, finalUrl: url, dateHints: {} }) });
assert.equal(homepageValidation.allowedDeals.length, 0, 'a homepage cannot bypass missing period or Vienna evidence');
const homepageReview = selectFirecrawlReviewDeals(homepageValidation.results, { now });
assert.equal(homepageReview.deals.length, 1, 'the existing clearly labelled review lane accepts homepage evidence');
assert.match(buildFirecrawlReviewMessage(homepageReview.deals[0], 1), /Prüfkandidat/);
assert.equal(selectFirecrawlReviewDeals([{ deal: unresolvedHomepage,
  decision: { allowed: false, reasons: ['abgelaufen'] } }], { now }).deals.length, 0);

let mediaBits = (BigInt(Date.parse('2026-10-15T09:00:00Z')) - 1314220021300n) << 23n;
let shortcode = '';
while (mediaBits) { shortcode = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[Number(mediaBits % 64n)] + shortcode; mediaBits /= 64n; }
const item = { id: '123456', permalink: `https://www.instagram.com/p/${shortcode}/`, timestamp: '2026-10-15T09:00:00Z',
  caption: '20 % Rabatt auf Pizza in 1070 Wien. Gültig bis 30.11.2026. Nur Abholung.', username: 'testcafe' };
const context = { sourceType: 'account', sourceName: 'testcafe', account: { username: 'testcafe', accountType: 'merchant', verifiedVienna: true, category: 'food' } };
const original = graphOriginalRecord(item, context, now);
assert.ok(currentOriginalOffer(original, now));
for (const patch of [
  { metaGraphVerified: false }, { sourceAccountType: 'creator' }, { metaGraphCaption: 'Pizza gratis bis 30.11.' },
  { metaGraphCaption: 'Pizza gratis jeden Mittwoch' }, { metaGraphCaption: 'Repost: ' + item.caption },
  { metaGraphCaption: 'Pizza gratis bis 01.11.2026' }, { metaGraphCaption: 'Pizza gratis ab 20.11.2026 bis 30.11.2026' },
  { metaGraphVerifiedAt: '2026-11-08T12:00:00Z' }, { sourcePublishedAt: '2025-10-15' },
  { validUntil: '2026-12-31' }, { metaGraphBlockingReason: 'non-vienna-location' },
]) assert.equal(currentOriginalOffer({ ...original, ...patch }, now), null, JSON.stringify(patch));
assert.ok(currentOriginalOffer({ ...original, sourcePublishedAt: '2026-12-20', metaGraphVerifiedAt: '2027-01-02T10:00:00Z', metaGraphCaption: 'Pizza gratis bis 05.01.2027' }, new Date('2027-01-02T12:00:00Z')));
assert.equal(currentOriginalOffer({ ...original, metaGraphVerifiedAt: '2026-11-30T22:30:00Z' }, new Date('2026-11-30T23:05:00Z')), null, 'Vienna midnight ends the offer');
const config = buildConfig({}, now);
const outcome = normalizeGraphMediaItem(item, context, config, now);
assert.ok(outcome.deal, JSON.stringify(outcome));
const record = graphPostEvidenceFromEntry({ item, context }, outcome, now);
const evidence = buildInstagramGraphEvidencePayload([record], { now });
assert.equal(evidence.posts.length, 1, 'old yet current original is retained with fresh proof');
const cleared = { ...record, caption: '', verifiedAt: new Date(+now + 1000).toISOString() };
const withdrawalTime = new Date(+now + 1000);
const withdrawn = buildInstagramGraphEvidencePayload([cleared], { now: withdrawalTime, previous: evidence });
assert.equal(withdrawn.posts[0].caption, '');
assert.equal(withdrawn.posts[0].blockingReason, 'current-original-offer-unconfirmed');
assert.equal(buildInstagramGraphEvidencePayload([], { now: new Date(+now + 2000), previous: withdrawn }).posts.length, 1);
assert.equal(buildInstagramGraphEvidencePayload([], { now: new Date(+now + 37 * 3600000), previous: withdrawn }).posts.length, 0);
const withdrawnDeal = enrichDealWithInstagramGraphEvidence(outcome.deal, new Map([[record.postKey, withdrawn.posts[0]]]), { now: withdrawalTime }).deal;
assert.equal(currentOriginalOffer(withdrawnDeal, withdrawalTime), null);
const revoked = await validateDealsForSlack([withdrawnDeal], { now: withdrawalTime, inspectDealUrlHealth: async url => ({ status: 200, finalUrl: url, dateHints: {} }) });
assert.equal(revoked.allowedDeals.length, 0);
const enriched = enrichDealWithInstagramGraphEvidence(outcome.deal, new Map([[record.postKey, record]]), { now }).deal;
const validated = await validateDealsForSlack([enriched], { now, inspectDealUrlHealth: async url => ({ status: 200, finalUrl: url, dateHints: {} }) });
assert.equal(validated.allowedDeals.length, 1, JSON.stringify(validated.results));
assert.equal(retainMetaOutbox([], [enriched], now).length, 1);
assert.equal(retainMetaOutbox([], [enriched], new Date('2026-11-14T12:00:00Z')).length, 0, 'proof is not refreshed by retaining an outbox');

const mediaItem = { id: 'ocr-retry', caption: 'Unser Pizza-Wochenplan in Wien', timestamp: '2026-11-11T08:00:00Z', media_type: 'IMAGE', media_url: 'https://cdn.example/one.jpg' };
const saved = { analyzedAt: '2026-11-11T10:00:00Z', contentKey: mediaContentKey(mediaItem), ocrText: 'Zweite Pizza gratis in 1070 Wien bis 30.11.2026', visionImageCount: 0, errors: [], warnings: [], aiPending: true };
assert.ok(reusableOcrEvidence(saved, mediaItem, now));
assert.equal(reusableOcrEvidence(saved, { ...mediaItem, caption: 'Updated' }, now), false);
assert.ok(reusableOcrEvidence({ ...saved, visionImageCount: 1 }, mediaItem, now));
assert.equal(reusableOcrEvidence(saved, { ...mediaItem, media_url: mediaItem.media_url + '?variant=2' }, now), false);
assert.equal(reusableOcrEvidence({ ...saved, ocrAnalyzedAt: '2026-11-09T10:00:00Z' }, mediaItem, now), false);
let analyses = 0, calls = 0;
const media = await enrichInstagramGraphMedia([{ item: mediaItem, context }], buildConfig({
  OPENAI_API_KEY: 'offline-fixture', META_INSTAGRAM_MEDIA_OCR_ENABLED: '1', META_INSTAGRAM_MEDIA_LLM_ENABLED: '1', META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_RUN: '1',
  META_INSTAGRAM_MEDIA_VISION_ENABLED: '0',
}, now), now, { tools: { tesseract: true, ffmpeg: true }, cache: { [mediaItem.id]: saved },
  analyzeItem: async () => { analyses++; throw new Error('must reuse OCR'); },
  classifyOcr: async () => { calls++; return { isDeal: true, confidence: 0.99, offerText: saved.ocrText, exclusion: 'none' }; } });
assert.equal(analyses, 0);
assert.equal(calls, 1);
assert.equal(media.report.ocrReused, 1);
assert.equal(media.cache[mediaItem.id].ocrAnalyzedAt, saved.analyzedAt, 'reuse cannot renew OCR freshness');
const vision = await enrichInstagramGraphMedia([{ item: { ...mediaItem }, context }], buildConfig({
  OPENAI_API_KEY: 'offline-fixture', META_INSTAGRAM_MEDIA_OCR_ENABLED: '1', META_INSTAGRAM_MEDIA_LLM_ENABLED: '1', META_INSTAGRAM_MEDIA_VISION_ENABLED: '1',
}, now), now, { tools: { tesseract: true }, cache: { [mediaItem.id]: saved },
  analyzeItem: async (_item, config) => { analyses++; assert.equal(config.mediaOcrEnabled, false); return { ocrText: '', visionImages: [], errors: [], warnings: [] }; },
  classifyOcr: async () => { throw new Error('no evidence'); } });
assert.equal(analyses, 1, 'an admitted vision retry fetches fresh image input');
assert.equal(vision.report.ocrReused, 1);
assert.equal(vision.report.aiCalls, 0, 'a missing thumbnail does not silently downgrade vision to text');
assert.equal(vision.cache[mediaItem.id].aiPending, true);
const deferred = await enrichInstagramGraphMedia([{ item: { ...mediaItem }, context }], {
  ...buildConfig({ OPENAI_API_KEY: 'offline-fixture', META_INSTAGRAM_MEDIA_VISION_ENABLED: '1' }, now),
  mediaLlmMaxCallsPerRun: 0,
}, now, { tools: { tesseract: true }, cache: { [mediaItem.id]: { ...saved, visionImageCount: 1 } },
  analyzeItem: async () => { throw new Error('no repeated OCR while AI budget is exhausted'); },
  classifyOcr: async () => { throw new Error('no paid call'); } });
assert.equal(deferred.report.aiRetryBudgetDeferred, 1);
assert.equal(deferred.report.analyzed, 0);
assert.equal(deferred.report.aiCalls, 0);
assert.equal(deferred.cache[mediaItem.id].analyzedAt, saved.analyzedAt);
const availability = discoveryAvailability({ lastUpdated: now.toISOString(), search: { stoppedReason: 'search-unavailable', nextRetryAt: '2026-11-12' } }, {}, now);
assert.equal(availability.lanes[0].status, 'paused');
assert.equal(availability.lanes[3].status, 'unknown-stale-report');
assert.equal(availability.lanes[1].status, 'unknown-missing-lane');
assert.ok(availability.lanes.every(l => l.deliveredToSlack === null));

const files = {
  'reviews/vienna-merchant-directory.json': { generatedAt: now.toISOString(), merchants: [merchant] },
  'reviews/vienna-merchant-website-state.json': sites,
};
const requests = [];
const report = await runDiscovery({ curatedPages: [], now, read: (name, fallback) => files[name] || fallback,
  save: (name, value) => { files[name] = value; }, wait: async () => {}, log: () => {},
  fetchImpl: async () => { throw new Error('cached directory must not trigger Overpass'); },
  fetchPage: async (url, hops, origin, allowedPath) => {
    requests.push(url);
    if (url.endsWith('/robots.txt')) return { status: 200, body: 'User-agent: *\nDisallow: /private', headers: {} };
    assert.equal(origin, new URL(website).origin);
    assert.equal(allowedPath(`${website}private`), false);
    return { status: 200, body: html, headers: { 'content-type': 'text/html' }, url };
  },
});
assert.equal(report.totalPageSlotsUsed, 1);
assert.equal(report.offerPagesAttemptedThisRun, 1);
assert.equal(report.sitesAttemptedThisRun, 0, 'an offer slot replaces its domain homepage slot');
assert.equal(requests.length, 2, 'one robots check and one offer page; no paid or media requests');
assert.equal(files['docs/deals-pending-vienna-websites.json'].deals.length, 2);
assert.ok(!files['docs/deals.json'], 'collector never publishes to the live app');
const pausedReport = await runDiscovery({ curatedPages: [], now: new Date(+now + 8 * 86400000),
  read: (name, fallback) => name.endsWith('directory.json') ? { ...files[name], generatedAt: new Date(+now + 8 * 86400000).toISOString() } : files[name] || fallback,
  save: (name, value) => { files[name] = value; }, wait: async () => {}, log: () => {},
  fetchPage: async url => ({ status: 429, body: '', headers: { 'retry-after': '172800' }, url }),
});
assert.equal(pausedReport.offerPagesDeferredThisRun, 1);
const pausedRow = Object.values(files['reviews/vienna-merchant-offer-state.json']).find(row => row.status === 'deferred');
assert.equal(pausedRow.httpStatus, 429);
assert.ok(pausedRow.retryAt);
assert.equal(selectMerchantOfferPages({ merchants: [merchant] }, sites, files['reviews/vienna-merchant-offer-state.json'], new Date(+now + 9 * 86400000), 200).length, 0, 'host restriction also blocks other offer paths');

const cappedFiles = {
  'reviews/vienna-merchant-directory.json': { generatedAt: now.toISOString(), merchants: manyMerchants },
  'reviews/vienna-merchant-website-state.json': manySites,
};
let cappedRequests = 0;
const cappedReport = await runDiscovery({ curatedPages: [], now, read: (name, fallback) => cappedFiles[name] || fallback,
  save: (name, value) => { cappedFiles[name] = value; }, wait: async () => {}, log: () => {},
  fetchImpl: async () => { throw new Error('no external requests'); },
  fetchPage: async url => {
    cappedRequests++;
    return url.endsWith('/robots.txt') ? { status: 404, headers: {}, body: '' }
      : { status: 200, headers: { 'content-type': 'text/html' }, body: html, url };
  },
});
assert.equal(cappedReport.totalPageSlotsUsed, 200);
assert.equal(cappedReport.offerPagesAttemptedThisRun, 40);
assert.equal(cappedReport.sitesAttemptedThisRun, 160);
assert.equal(cappedRequests, 400, 'the 200 slots still use only robots plus each existing HTML response');
assert.equal(cappedReport.homepageCandidatesThisRun, 320);
assert.equal(cappedReport.offerPageCandidatesThisRun, 80);
assert.equal(cappedReport.retainedCandidateCount, 0);
console.log('Discovery recall: website budget, source isolation, review lane, expiry, Graph-to-validator, OCR reuse and transport evidence PASS (offline).');
