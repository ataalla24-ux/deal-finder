import assert from 'node:assert/strict';
import { FOOD_PRODUCT } from '../scraper/power-food-extraction.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildMerchantDirectory, discoveryAccounts, extractMerchantLinks, instagramHandle, merchantWebsite, selectDiscoveryAccounts } from '../scraper/vienna-merchant-discovery.js';
import { publicIPv4, robotsAllowsDiscovery, runDiscovery } from './discover-vienna-merchants.mjs';
import { curatedMerchantTask, canonicalHomepageUrl, canonicalOfferUrl, currentMerchantCandidates, extractMerchantOfferCandidates, isMerchantWebsiteReview, selectMerchantOfferPages } from '../scraper/merchant-offer-discovery.js';
import { buildConfig, loadAccountCatalog } from '../scraper/meta-instagram-deals.js';

const now = new Date();
for (const value of ['http://127.0.0.1/', 'https://user:pass@cafe.at', 'https://thefork.at/', 'https://localhost/', 'https://[::1]/', 'https://cafe.at:8443/']) assert.equal(merchantWebsite(value), '', value);
assert.equal(merchantWebsite('www.cafe.at/'), 'https://www.cafe.at/');
for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.0.1', '172.16.0.1', '100.64.0.1', '224.1.1.1', '0.0.0.0', '::1']) assert.equal(publicIPv4(ip), false);
assert.equal(publicIPv4('93.184.216.34'), true);
assert.equal(robotsAllowsDiscovery('User-agent: *\nDisallow: /'), false);
assert.equal(robotsAllowsDiscovery('User-agent: *\nDisallow:'), true);
assert.equal(robotsAllowsDiscovery('User-agent: *\nDisallow: /wp-admin/'), true);
assert.equal(robotsAllowsDiscovery('User-agent: *\nDisallow: /private/', 'https://example.com/private/menu'), false);
assert.equal(instagramHandle('https://instagram.com/p/test/'), '');
assert.equal(instagramHandle('https://instagram.com.evil.test/cafe'), '');
assert.equal(instagramHandle('@Cafe.Wien'), 'cafe.wien');
assert.throws(() => buildMerchantDirectory({ elements: [], remark: 'timeout' }), /Incomplete/);
const directory = buildMerchantDirectory({ elements: [
  { type: 'node', id: 1, tags: { name: 'Cafe', amenity: 'cafe', website: 'https://cafe.at/', 'contact:instagram': '@cafe.wien' } },
  { type: 'node', id: 2, tags: { name: 'Closed', amenity: 'cafe', disused: 'yes' } },
  { type: 'node', id: 3, tags: { name: 'Other', amenity: 'bank' } },
] }, now);
assert.equal(directory.merchants.length, 1);
assert.equal(directory.merchants[0].address, '', 'no invented address');
const links = extractMerchantLinks('<a href="https://instagram.com/cafe.wien/">IG</a><a href="https://instagram.com/cafe.wien/">again</a><a href="/angebote">Offers</a><a href="https://evil.test/angebote">bad</a>', 'https://cafe.at/');
assert.deepEqual(links, { handles: ['cafe.wien'], offerUrls: ['https://cafe.at/angebote'] });
const accounts = discoveryAccounts(directory, {}, now);
assert.equal(accounts.length, 1);
assert.equal(accounts[0].verifiedVienna, false);
const bulk = { generatedAt: now.toISOString(), accounts: Array.from({ length: 1000 }, (_, i) => ({ username: `cafe${i}`, verifiedVienna: true, priority: 999 })) };
const first = selectDiscoveryAccounts(bulk, now);
assert.equal(first.length, 200);
assert.ok(first.every(a => !a.verifiedVienna && a.priority === 25));
assert.notDeepEqual(first, selectDiscoveryAccounts(bulk, new Date(+now + 86400000)));
assert.equal(selectDiscoveryAccounts({ ...bulk, generatedAt: '2000-01-01' }, now).length, 0);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-discovery-test-'));
try {
  const write = (name, data) => { const p = path.join(dir, name); fs.writeFileSync(p, JSON.stringify(data)); return p; };
  const config = buildConfig({}, now);
  const catalog = loadAccountCatalog(config, {
    watchlistPath: write('watch.json', { accounts: [{ username: 'cafe.wien', category: 'discovery', priority: 100 }] }),
    registryPath: write('registry.json', { accounts: [{ username: 'blocked.cafe', blockedByModeration: true }] }),
    discoveryPath: write('discovery.json', { generatedAt: now.toISOString(), accounts: [...accounts, { username: 'blocked.cafe' }, { username: 'new.cafe' }] }),
    candidatePaths: [],
  });
  assert.equal(catalog.find(a => a.username === 'cafe.wien').priority, 100);
  assert.notEqual(catalog.find(a => a.username === 'cafe.wien').accountType, 'merchant');
  assert.ok(!catalog.some(a => a.username === 'blocked.cafe'));
  assert.equal(catalog.find(a => a.username === 'new.cafe').verifiedVienna, false);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }

// Homepage offer discovery must reuse the existing page response, not spend an
// extra source/media/model request or turn directory addresses into evidence.
const homeNow = new Date('2026-11-13T12:00:00Z');
const homeUrl = 'https://homepage-cafe.example/';
const homeMerchant = { name: 'Homepage Cafe', website: homeUrl, observedAt: homeNow.toISOString(),
  address: 'Verzeichnisgasse 1, 1070 Wien', sourceUrl: 'https://www.openstreetmap.org/node/9' };
const homeFiles = {
  'reviews/vienna-merchant-directory.json': { generatedAt: homeNow.toISOString(), merchants: [homeMerchant] },
};
const homeRequests = [];
const homeReport = await runDiscovery({ curatedPages: [], now: homeNow, read: (file, fallback) => homeFiles[file] || fallback,
  save: (file, data) => { homeFiles[file] = data; }, wait: async () => {}, log: () => {},
  fetchImpl: async () => { throw new Error('No directory refresh in homepage fixture'); },
  fetchPage: async url => {
    homeRequests.push(url);
    if (url.endsWith('/robots.txt')) return { status: 200, body: 'User-agent: *\nDisallow: /private', headers: {} };
    return { status: 200, url, headers: { 'content-type': 'text/html' }, body:
      '<article><h2>20 % Rabatt auf Pizza</h2><p>In Wien, bis 30.11.2026. Nur bei Abholung.</p></article>' +
      '<article><h2>Zweiter Kaffee gratis</h2><p>Mit jeder Bestellung einer Mehlspeise.</p></article>' +
      '<article><h2>Mittagsmenü</h2><p>Pizza und Salat 12 Euro.</p></article>' +
      // Source text from the captured MABELS homepage: "Special" and meat
      // percentage describe a regular burger, not a monetary benefit.
      '<article><h4>MABEL’S Special Burger</h4><p>100 % Rindfleisch, Speck und Käse – mit Pommes und Saucen.</p><div>17,90 €</div></article>' +
      '<article><h2>1+1 Bier gratis</h2><p>In Wien bis 30.11.2026.</p></article>' +
      '<article><h2>20 % Rabatt auf Pizza</h2><p>Nur in Graz bis 30.11.2026.</p></article>' +
      '<article><h2>Pizza gratis</h2><p>In Wien bis 01.11.2026.</p></article>' };
  },
});
const homeDeals = homeFiles['docs/deals-pending-vienna-websites.json'].deals;
assert.equal(homeDeals.length, 2, 'reuse homepage HTML for concrete current food offers only');
assert.deepEqual(homeRequests, [new URL('/robots.txt', homeUrl).href, homeUrl], 'no additional request for homepage offers');
assert.equal(homeReport.totalPageSlotsUsed, 1);
assert.equal(homeReport.offerPagesAttemptedThisRun, 0, 'homepage extraction does not allocate an offer-page slot');
assert.ok(homeDeals.every(deal => deal.reviewRequired && isMerchantWebsiteReview(deal, homeNow)));
const unresolvedHome = homeDeals.find(deal => /Kaffee/.test(deal.title));
assert.equal(unresolvedHome.distance, 'Ort prüfen');
assert.equal(unresolvedHome.address, undefined);
assert.ok(unresolvedHome.missingFields.includes('Ort') && unresolvedHome.missingFields.includes('Ablauf'));
assert.ok(!homeFiles['docs/deals.json'], 'homepage discovery never publishes live');
assert.equal(homeReport.homepageCandidatesThisRun, 2);
assert.deepEqual(homeReport.homepageCandidateIdsThisRun, homeDeals.map(deal => deal.id));
assert.equal(homeReport.offerPageCandidatesThisRun, 0);
assert.equal(homeReport.retainedCandidateCount, 0);
for (const url of ['https://other.example/', `${homeUrl}andere-seite`, `${homeUrl}?account=1`, 'https://user:pass@homepage-cafe.example/'])
  assert.equal(canonicalHomepageUrl(url, homeUrl), '', url);
assert.equal(canonicalHomepageUrl(`${homeUrl}?utm_source=ig#top`, homeUrl), homeUrl);
for (const path of ['login', 'checkout', 'angebote.pdf', 'catering', 'b2b'])
  assert.equal(canonicalHomepageUrl(homeUrl + path, homeUrl + path), '', path);
assert.equal(isMerchantWebsiteReview({ ...homeDeals[0], url: `${homeUrl}other`,
  evidence: { ...homeDeals[0].evidence, sourceUrl: `${homeUrl}other` } }, homeNow), false);
assert.equal(isMerchantWebsiteReview({ ...homeDeals[0], evidence: { ...homeDeals[0].evidence, discoveryPageKind: undefined } }, homeNow), false,
  'a homepage requires explicit homepage provenance');

async function revisitHomepage({ at, body = '', responseStatus = 200, finalUrl = homeUrl, robotsBody = 'User-agent: *\nDisallow:', powerReport, directoryMerchants } = {}) {
  const files = structuredClone(homeFiles), requests = [];
  const visitTime = at || new Date(+homeNow + 31 * 86400000);
  files['reviews/vienna-merchant-directory.json'] = { generatedAt: visitTime.toISOString(),
    merchants: directoryMerchants || [{ ...homeMerchant, observedAt: visitTime.toISOString() }] };
  if (powerReport) files['docs/power-scraper-report.json'] = powerReport;
  const report = await runDiscovery({ curatedPages: [], now: visitTime, read: (file, fallback) => files[file] || fallback,
    save: (file, data) => { files[file] = data; }, wait: async () => {}, log: () => {},
    fetchImpl: async () => { throw new Error('No external request'); },
    fetchPage: async url => {
      requests.push(url);
      if (url.endsWith('/robots.txt')) return { status: 200, body: robotsBody, headers: {} };
      return { status: responseStatus, url: finalUrl, body, headers: { 'content-type': 'text/html',
        ...(responseStatus === 429 ? { 'retry-after': '172800' } : {}) } };
    },
  });
  return { files, requests, report, deals: files['docs/deals-pending-vienna-websites.json'].deals };
}
const retainedHome = await revisitHomepage({ at: new Date(+homeNow + 86400000) });
assert.equal(retainedHome.requests.length, 0, 'a successful active homepage is retained until due');
assert.equal(retainedHome.report.homepageCandidatesThisRun, 0);
assert.equal(retainedHome.report.retainedCandidateCount, 2);
assert.equal(retainedHome.deals[0].evidence.checkedAt, homeNow.toISOString(), 'retaining output never refreshes source evidence');
const congestedHome = await revisitHomepage({ directoryMerchants: [homeMerchant, ...Array.from({ length: 205 }, (_, i) =>
  ({ ...homeMerchant, observedAt: homeNow.toISOString(), website: `https://a${i}.example/` }))] });
assert.ok(congestedHome.requests.includes(homeUrl), 'new domains cannot starve a productive due homepage');
assert.ok(congestedHome.requests.some(url => url === 'https://a0.example/'), 'new homepages retain discovery slots');
assert.equal(congestedHome.requests.filter(url => !url.endsWith('robots.txt')).length, 200);
const staleHome = await revisitHomepage({ at: new Date(+homeNow + 9 * 86400000) });
assert.equal(staleHome.requests.length, 2, 'active homepage is rechecked before its old thirty-day interval');
assert.equal(staleHome.deals.length, 0, 'a newly checked empty page cannot retain the old deal');
for (const fixture of [
  { body: '<h2>Unsere Pizza und Pasta</h2><p>Mittagsmenü 12 Euro.</p>' },
  { body: '<h2>20 % Rabatt auf Pizza</h2><p>In Wien bis 30.12.2026.</p>', finalUrl: 'https://other.example/' },
  { responseStatus: 429 },
  { robotsBody: 'User-agent: *\nDisallow: /' },
]) {
  const cleared = await revisitHomepage(fixture);
  assert.equal(cleared.deals.length, 0, JSON.stringify(fixture));
  assert.equal(cleared.report.homepageCandidatesThisRun, 0);
  assert.ok(!cleared.files['reviews/vienna-merchant-website-state.json'][homeUrl].homepageDeals?.length,
    'empty, refused or foreign pages cannot refresh the old homepage offer');
}
const powerPausedHome = await revisitHomepage({ powerReport: { sources: [{ url: homeUrl,
  cooldown: { reason: 'access-denied', nextRetryAt: '2027-01-01T00:00:00Z' } }] } });
assert.equal(powerPausedHome.requests.length, 0, 'the homepage must respect the active Power host pause');
const ambiguousHome = await revisitHomepage({ body: '<h2>20 % Rabatt auf Pizza</h2><p>In Wien bis 30.12.2026.</p>',
  directoryMerchants: [homeMerchant, { ...homeMerchant, name: 'Different Mall Restaurant' }] });
assert.equal(ambiguousHome.deals.length, 0, 'a shared domain does not establish which restaurant offers the benefit');

// Real examples from the merchant outbox, checked at intake and on cache replay.
const offerTask = { url: homeUrl + 'angebote', merchant: homeMerchant };
const merchantRows = text => extractMerchantOfferCandidates('<article><p>' + text + '</p></article>', offerTask, homeNow);
for (const text of [
  'Zu eurem Kaffee oder Kuchen gibt es bei uns immer ein fröhliches Lächeln und ein paar nette Worte gratis dazu!',
  'Von Hand gemacht. Von Herzen geschenkt. Honiglebkuchen und Schokolade aus unserem Familienbetrieb.',
  'Bis zu 15 % Rabatt, Early Check-in und Late Check-out. Im Café & Restaurant gibt es Kaffee.',
  'Burger für 12 Euro. Kostenloser Newsletter und aktuelle Angebote per E-Mail.',
  'Gratis WLAN beim Kauf von Kaffee und Croissants.',
  'Der zweite Kaffee ist nicht gratis, auch beim Kauf von Mehlspeisen.',
]) {
  assert.equal(merchantRows(text).length, 0, text);
  const cached = { ...homeDeals[0], title: text, description: text,
    evidence: { ...homeDeals[0].evidence, textSample: text } };
  assert.equal(isMerchantWebsiteReview(cached, homeNow), false, text);
  assert.equal(currentMerchantCandidates({ old: { status: 'ok', checkedAt: homeNow.toISOString(),
    deals: [cached] } }, homeNow).length, 0, text);
}
const omnom = 'Genieße eine besondere Aktion im Restaurant: Bei jeder Bestellung eines Burgers oder einer Bowl zusammen mit einer Beilage gibt es ein 0,3l Omnom Lager oder eine 0,3l Kräuterlimonade gratis dazu.';
const omnomRows = merchantRows(omnom);
assert.equal(omnomRows.length, 1);
assert.doesNotMatch(omnomRows[0].title, /Details ansehen/);
assert.match(omnomRows[0].title, /Beilage.*Kräuterlimonade gratis/);
assert.equal(omnomRows[0].evidence.textSample, omnom);
assert.equal(merchantRows('Jeden Sonntag gibt es unser Kindermenü für nur 5,90 statt 10,90.').length, 1);
assert.equal(FOOD_PRODUCT.test('Winter Specials Coladas'), false);
assert.equal(FOOD_PRODUCT.test('0,33 l Cola'), true);
assert.equal(merchantRows('Jede Pizza/Pasta NUR € 9,50 + 0,33L Dose Cola GRATIS').length, 1);

const sweetsUrl = 'https://viennasweets.com/de/offers';
const sweetsTask = curatedMerchantTask(sweetsUrl);
assert.equal(curatedMerchantTask(sweetsUrl + '?other'), null);
assert.equal(curatedMerchantTask(sweetsUrl.replace('viennasweets.com', 'other.example')), null);
const sweetsPage = '<main><section class="v_intro"><span class="v_eyebrow">Aktuelle Angebote</span></section>' +
  '<section class="v_offers"><article><span>3+1</span><h2>3+1 Gratis Aktion</h2><p>Gönnen Sie sich eine Auszeit im Herzen von Wien!</p>' +
  '<p>Genießen Sie handgemachte Mozartkugeln, Trüffel, karamellisierte Mandeln, fruchtige Gelees und Salzkaramell — und erhalten Sie 3+1 GRATIS auf ausgewählte Produkte.</p>' +
  '<p>* Nur solange der Vorrat reicht!</p></article><ul><li><h2>Kostenlose Verkostung täglich</h2><p>Kostenlose Verkostungen täglich</p>' +
  '<p>Entdecken Sie österreichische Süßwaren, Schokoladen und Geschenke – und genießen Sie kostenlose Kostproben bei Ihrem Besuch in unserem Geschäft.</p></li></ul></section>' +
  '<section><h2>Unser Geschäft am Neuer Markt</h2></section></main><footer><address>Neuer Markt 8a, 1010 Wien</address></footer>';
const sweetsOffers = extractMerchantOfferCandidates(sweetsPage, sweetsTask, homeNow);
assert.equal(sweetsOffers.length, 2, 'independent tasting and conditional purchase');
assert.equal(sweetsOffers[0].title, '3+1 gratis auf ausgewählte Süßwaren');
assert.match(sweetsOffers[0].description, /ausgewählte Produkte.*solange der Vorrat reicht/);
assert.deepEqual(sweetsOffers.map(o => [o.type, o.evidence.contentHash]), [
  ['bogo', '5b474e48aca956cecff534fdc0c03c6d96d67195ab2a970e3d3bee8eb5946de0'],
  ['gratis', '3ad9e85f81c65081761bc2530481cace39936d737e7687d1361a5e3a9b0445eb'],
]);
assert.ok(sweetsOffers.every(o => o.address === 'Neuer Markt 8a, 1010 Wien' && o.evidence.locationEvidenceUrl === sweetsUrl
  && o.evidence.sourceUrl === sweetsUrl && !o.validUntil && o.reviewRequired && isMerchantWebsiteReview(o, homeNow)));
for (const [before, after, count] of [
  ['<article>', '<article hidden>', 1], ['<article>', '<article style="display: none">', 1],
  ['<li>', '<li aria-hidden="true">', 1], ['<li>', '<li class="expired">', 1],
  ['3+1 Gratis Aktion', '3+1 Gratis Aktion – vergriffen', 1],
  ['3+1 Gratis Aktion', '3+1 Gratis Aktion bis 01.11.2026', 1],
  ['class="v_offers"', 'class="v_offers" hidden', 0], ['Aktuelle Angebote', 'Archiv', 0],
  ['<article>', '<p>Derzeit keine aktuellen Angebote</p><article>', 0],
  ['<main>', '<main><p>Die Aktion wurde abgesagt.</p>', 0],
  ['Neuer Markt 8a, 1010 Wien', 'Anderer Standort in Wien', 0],
]) assert.equal(extractMerchantOfferCandidates(sweetsPage.replace(before, after), sweetsTask, homeNow).length, count, after);
assert.equal(extractMerchantOfferCandidates(sweetsPage, { ...sweetsTask, url: 'https://viennasweets.com/de/andere-angebote' }, homeNow).length, 0);
const perleUrl = 'https://pizzeriadieperle.com/';
const perle = curatedMerchantTask(perleUrl);
const perleFixture = '<title>Pizzeria Die Perle · 1220 Wien</title><h1>Pizzeria Die Perle</h1>'
  + '<p>Rennbahnweg 40, 1. OG links<br>1220 Wien</p><h2>Unsere Angebote</h2>'
  + '<div><h3>Zustellung</h3><p>Pizza gratis ab 100 Euro</p></div>'
  + '<div><h3>Selbstabholung</h3><p>Bei Abholung 30 % Rabatt auf Pizza bis 24.12.2026.</p></div>';
const [pickup] = extractMerchantOfferCandidates(perleFixture,perle,homeNow);
assert.ok(pickup?.reviewRequired && isMerchantWebsiteReview(pickup,homeNow));
assert.equal(pickup.address,'Rennbahnweg 40, 1220 Wien');
assert.equal(pickup.validUntil,'2026-12-24');
assert.doesNotMatch(pickup.description,/Zustellung|100 Euro/);
for (const edit of [{brand:'Anders'},{address:'Anders'},{reviewRequired:false},{description:'Alles gratis'}])
  assert.equal(isMerchantWebsiteReview({...pickup,...edit},homeNow),false);
assert.equal(curatedMerchantTask(perleUrl+'?offer=1'),null);
assert.equal(canonicalOfferUrl(perleUrl,perleUrl),'');
for (const [part,replacement] of [
  ['Rennbahnweg 40','Rennbahnweg 41'],['1220 Wien</p>', '1220 Wien und 1050 Wien</p>'],
  ['<h1>Pizzeria Die Perle', '<h1>Andere Pizzeria'],['<div><h3>Selbst','<div hidden><h3>Selbst'],
  ['<h2>', '<p>Aktion beendet</p><h2>'],['30 %','0 %'],['24.12.2026','01.01.2020'],
  ['Bei Abholung 30 % Rabatt auf Pizza','Pizza und Pepsi um 9 Euro plus 0,25 Euro Pfand'],
]) assert.deepEqual(extractMerchantOfferCandidates(perleFixture.replace(part,replacement),perle,homeNow),[],part);
assert.deepEqual(extractMerchantOfferCandidates(perleFixture,{...perle,merchant:sweetsTask.merchant},homeNow),[]);
const curatedFiles = { 'reviews/vienna-merchant-directory.json': { generatedAt: homeNow.toISOString(), merchants: [{...homeMerchant, website: ''}] } };
async function runCurated() {
  const requests = [];
  const report = await runDiscovery({ now: homeNow, read: (f, fallback) => curatedFiles[f] || fallback, save: (f,v) => { curatedFiles[f] = v; },
    wait: async () => {}, log: () => {}, fetchImpl: async () => { throw new Error('Unexpected Overpass request'); },
    fetchPage: async (url, _hops, origin) => {
      requests.push(url);
      if (url.endsWith('/robots.txt')) return { status: 200, body: 'User-agent: *\nAllow: /', headers: {} };
      if(url===perleUrl){
        assert.equal(origin,'https://pizzeriadieperle.com');
        return {url,status:200,body:perleFixture,headers:{'content-type':'text/html'}};
      }
      assert.equal(origin, 'https://viennasweets.com');
      return { url, status: 200, body: sweetsPage, headers: { 'content-type': 'text/html' } };
    } });
  return {requests, report};
}
const firstCurated = await runCurated();
assert.deepEqual([...firstCurated.requests].sort(), ['https://viennasweets.com/robots.txt', sweetsUrl,perleUrl+'robots.txt',perleUrl].sort());
assert.equal(firstCurated.report.totalPageSlotsUsed, 2);
assert.equal(firstCurated.report.offerPageCandidatesThisRun, 3);
assert.equal((await runCurated()).requests.length, 0, 'honour existing seven-day cooldown and reuse unchanged cards');
delete curatedFiles['reviews/vienna-merchant-offer-state.json'][sweetsUrl];
curatedFiles['reviews/vienna-merchant-website-state.json'] = { [sweetsTask.merchant.website]: {
  status: 'deferred', httpStatus: 429, checkedAt: homeNow.toISOString() } };
assert.equal((await runCurated()).requests.length, 0, 'curated pages honour host restrictions');
console.log('Vienna merchant discovery: directory safety, product evidence, legacy replay and curated offer checks passed');

const { merchantPageObservation, merchantRevisitDays } = await import('../scraper/merchant-offer-discovery.js');
const active = { status: 'ok', deals: [{ id:'known', validUntil:'2026-12-31', evidence:{contentHash:'a'} }] };
const same = { ...active, ...merchantPageObservation(active, active) };
assert.equal(merchantRevisitDays(active, false, homeNow), 2);
assert.equal(merchantRevisitDays(same, false, homeNow), 3);
assert.equal(merchantPageObservation({ ...active, deals: [] }, same).unchangedChecks, 0);
assert.equal(merchantRevisitDays({ status:'ok', unchangedChecks:3 }, true, homeNow), 30);
const conditionalFiles = structuredClone(homeFiles);
const checkedEmpty = { status: 'ok', policyVersion: 2, checkedAt: new Date(+homeNow - 32 * 86400000).toISOString(),
  homepageDeals: [], handles: [], offerUrls: [], etag: '"observed"', validatorUrl: homeUrl };
Object.assign(checkedEmpty, merchantPageObservation(checkedEmpty));
conditionalFiles['reviews/vienna-merchant-website-state.json'] = { [homeUrl]: checkedEmpty };
const responses = [];
await runDiscovery({ now:homeNow, curatedPages:[], read:(f,fb)=>conditionalFiles[f] || fb,
  save:(f,v)=>{ conditionalFiles[f]=v; }, wait:async()=>{}, log:()=>{},
  fetchPage:async (url, _hops, _origin, _allowed, validators) => {
    if(url.endsWith('/robots.txt')) return {url,status:404,headers:{}};
    responses.push(validators);
    return {url,status:304,headers:{}};
  } });
assert.deepEqual(responses, [{'if-none-match':'"observed"'}]);
assert.equal(conditionalFiles['reviews/vienna-merchant-website-state.json'][homeUrl].unchangedChecks,1);
assert.deepEqual(conditionalFiles['docs/deals-pending-vienna-websites.json'].deals,[]);

// Same-site information pages enter the existing offer budget. Never turn
// newsletter signup, account actions or ordinary menu prices into deals.
const chainNow = new Date('2026-12-14T12:15:00Z');
const cafe = { ...homeMerchant, observedAt: chainNow.toISOString() };
const benefitCards = [
  ['mittagsmenü', 'lunch', 'Mittagsmenü mit Pizza um 5 € statt 10 €'],
  ['app', 'app', '1+1 Pizza mit der App'],
  ['newsletter', 'newsletter', 'Kaffee gratis für neue Newsletter-Abonnenten'],
  ['de/geburtstagsgeschenk', 'birthday', 'Zum Geburtstag Kaffee gratis'],
  ['rewards', 'loyalty', 'Kaffee gratis für 100 Punkte'],
  ['coupons', 'coupons', '20 % Rabatt auf Pizza mit Coupon'],
  ['neueröffnung', 'opening', 'Pizza gratis zur Neueröffnung in Wien'],
];
for (const [slug, benefitKind, title] of benefitCards) {
  const url = new URL(slug, cafe.website).href;
  assert.deepEqual(extractMerchantLinks('<a href="/' + slug + '?utm_source=social">Aktion</a>', cafe.website).offerUrls, [url]);
  assert.equal(canonicalOfferUrl(url, cafe.website), url);
  const task = { url, merchant: cafe, benefitKind };
  const card = '<article><h2>' + title + '</h2><p>In Wien bis 24.12.2026.</p></article>';
  const [offer] = extractMerchantOfferCandidates(card, task, chainNow);
  assert.equal(offer?.evidence.benefitKind, benefitKind, url);
  assert.equal(offer.validUntil, '2026-12-24');
  assert.ok(offer.reviewRequired && isMerchantWebsiteReview(offer, chainNow));
  assert.deepEqual(extractMerchantOfferCandidates(card.replace('24.12.', '10.12.'), task, chainNow), []);
  assert.deepEqual(extractMerchantOfferCandidates(card.replace('<article>', '<article hidden>'), task, chainNow), []);
  assert.deepEqual(extractMerchantOfferCandidates(card.replace('In Wien', 'Aktion beendet in Wien'), task, chainNow), []);
}
for (const slug of ['account/app', 'newsletter?token=private', 'newsletter/subscribe', 'newsletter/abbestellen',
  'app?redirect=https://other.example', 'auth/rewards', 'login/treuepass', 'geburtstag.pdf', 'register/bonusclub',
  'coupons?token=private', 'aktion-app?client=abc']) {
  assert.deepEqual(extractMerchantLinks('<a href="/' + slug + '">Vorteil</a>', cafe.website).offerUrls, []);
  assert.equal(canonicalOfferUrl(new URL(slug, cafe.website).href, cafe.website), '', slug);
}
for (const [slug, title] of [['mittagsmenue', 'Mittagsmenü Pizza 12 Euro'], ['newsletter', 'Gratis Newsletter mit Kaffeetipps'],
  ['rewards', 'Kaffee gratis'], ['app', 'Mit der App Pizza gewinnen']]) {
  assert.deepEqual(extractMerchantOfferCandidates('<article><h2>' + title + '</h2><p>In Wien bis 24.12.2026.</p></article>',
    { merchant: cafe, url: new URL(slug, cafe.website).href }, chainNow), []);
}

const ak = { ...cafe, name: 'Akakiko', website: 'https://akakiko.at/' };
const zushi = { ...cafe, name: 'Zushimarket Running Zushi', website: 'https://zushi-market.at/' };
const merchants = [ak, zushi, { ...ak, address: 'Andere Filiale' }];
const chainState = Object.fromEntries(merchants.map(m => [m.website, { status: 'ok', policyVersion: 2, checkedAt: chainNow.toISOString() }]));
const chainRows = selectMerchantOfferPages({ merchants }, chainState, {}, chainNow, 200);
assert.deepEqual(chainRows.map(row => row.url), ['https://akakiko.at/angebot', 'https://zushi-market.at/aktion-app/']);
assert.equal(selectMerchantOfferPages({ merchants }, chainState, {}, chainNow, 5).length, 1);
assert.equal(selectMerchantOfferPages({ merchants }, chainState, {}, chainNow, 4).length, 0);
assert.deepEqual(selectMerchantOfferPages({ merchants }, {}, {}, chainNow, 200), []);
assert.deepEqual(selectMerchantOfferPages({ merchants: [{ ...ak, name: 'Andere Marke' }] }, chainState, {}, chainNow, 200), []);
assert.deepEqual(selectMerchantOfferPages({ merchants }, chainState, {}, new Date('2027-02-01'), 200), []);
assert.deepEqual(selectMerchantOfferPages({ merchants }, chainState,
  { 'https://www.akakiko.at/': { httpStatus: 429, checkedAt: chainNow.toISOString() } },
  chainNow, 200, { sources: [{ url: chainRows[1].url }] }), [], 'skip paused hosts and Power pages');

// Reduced public HTML from 14 December. Preserve the active day, weekend
// online restriction, both prices, the footnote and app redemption condition.
function dailyTable(active) {
  const card = day => '<div class="dow-col" onclick="' + (day === active ? 'toMenu();' : '') + '"><div class="dow-foodbox">'
    + '<div class="dow-foodbox-dow">' + day + '</div><div class="dow-foodbox-name">Cashew Chicken</div>'
    + '<div class="dow-foodbox-name"><span class="dow-foodbox-oldprice">23,00</span>* 17,80</div></div></div>';
  return '<div class="dow-container">' + ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag'].map(card).join('')
    + '<div class="dow-row-weekend"><div class="dow-weekend-header">Nur Online</div>' + card('Samstag') + card('Sonntag')
    + '<div class="dow-asterisk">*Preis inklusive <!--Misosuppe-->Spargel Kimchi und Hauptspeise berechnet.</div></div></div>';
}
const table = dailyTable('Montag');
const [monday] = extractMerchantOfferCandidates(table, chainRows[0], chainNow);
assert.match(monday.title, /Montag.*Cashew Chicken.*17,80 statt 23,00/);
assert.match(monday.evidence.weekdaySourceText, /23,00\* 17,80.*Spargel Kimchi/);
assert.ok(monday.reviewRequired && !monday.address && !monday.validUntil && isMerchantWebsiteReview(monday, chainNow));
const nextViennaDay = new Date('2026-12-14T23:00:00Z');
assert.equal(isMerchantWebsiteReview(monday, nextViennaDay), false);
assert.deepEqual(currentMerchantCandidates({ day: { status: 'ok', checkedAt: chainNow.toISOString(), deals: [monday] } }, nextViennaDay), []);
assert.match(extractMerchantOfferCandidates(dailyTable('Samstag'), chainRows[0], new Date('2026-12-19T13:00:00Z'))[0].title, /nur online/);
for (const bad of [dailyTable('Dienstag'), table.replace('toMenu();', ''), table.replace('17,80', '24,00'),
  table.replace('Nur Online', ''), table.replace('Preis inklusive', 'Nur gültig bis 01.12.2026')])
  assert.deepEqual(extractMerchantOfferCandidates(bad, chainRows[0], chainNow), []);
const zushiHtml = '<main><div class="elementor-widget-heading"><h1>Holen Sie sich jetzt Ihr gratis 0,3l Softgetränk!</h1></div>'
  + '<div class="elementor-widget-text-editor"><p>Laden Sie sich die Zushi App herunter und wir schenken Ihnen '
  + '<strong>10 Zushi Coins</strong> (= 1 x 0,3l Softgetränk).</p></div></main>';
const [drink] = extractMerchantOfferCandidates(zushiHtml, chainRows[1], chainNow);
assert.match(drink.title, /10 Zushi Coins.*App-Download.*Softdrink/);
assert.equal(drink.brand, 'Zushi Market');
assert.ok(drink.reviewRequired && isMerchantWebsiteReview(drink, chainNow) && !drink.address);
for (const bad of [zushiHtml.replace('10 Zushi', '5 Zushi'), zushiHtml.replace('<strong>', '<strong hidden>'),
  zushiHtml.replace('<main>', '<main>Angebot beendet')])
  assert.deepEqual(extractMerchantOfferCandidates(bad, chainRows[1], chainNow), []);
const files = { 'reviews/vienna-merchant-directory.json': { merchants, generatedAt: chainNow.toISOString() },
  'reviews/vienna-merchant-website-state.json': chainState };
const reads = [];
const runChains = () => runDiscovery({ now: chainNow, curatedPages: [], wait: async () => {}, log: () => {},
  read: (key, fallback) => files[key] || fallback, save: (key, data) => { files[key] = data; },
  fetchPage: async (url, hops, origin, allowed) => {
    reads.push(url);
    if (url.endsWith('/robots.txt')) return { url, status: 200, headers: {}, body: 'User-agent: *\nDisallow: /login' };
    assert.equal(new URL(url).origin, origin);
    assert.ok(allowed(url) && !allowed(origin + '/login') && !allowed(origin + '/app') && !allowed(url + '?token=private'));
    return { url, status: 200, headers: { 'content-type': 'text/html' }, body: url === chainRows[0].url ? table : zushiHtml };
  } });
const chainReport = await runChains();
assert.equal(chainReport.chainPagesAttemptedThisRun, 2);
assert.equal(chainReport.benefitPagesAttemptedThisRun.app, 1);
assert.equal(chainReport.offerPageCandidatesThisRun, 2);
assert.equal((await runChains()).chainPagesAttemptedThisRun, 0);
assert.equal(reads.length, 4, 'one robots and content read per merchant, no reads while cooling');
assert.equal(files['docs/deals.json'], undefined);
console.log('Public chain offers, expiry, site restrictions and conditional benefits passed');
