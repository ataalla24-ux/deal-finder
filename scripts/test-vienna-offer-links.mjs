import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractMerchantLinks, merchantBenefitKind } from '../scraper/vienna-merchant-discovery.js';
import {
  canonicalOfferUrl, extractMerchantOfferCandidates, selectMerchantOfferPages, isMerchantWebsiteReview,
} from '../scraper/merchant-offer-discovery.js';

const now = new Date('2026-12-14T12:00:00Z');
const website = 'https://bistro.example.at/';
const merchant = { name:'Bistro', website, observedAt:now.toISOString() };
const links = html => extractMerchantLinks(html, website).offerUrls;
const page = path => new URL(path, website).href;
const link = path => '<a href="' + path + '">Angebote</a>';
const read = (html, path='happy-hour') => extractMerchantOfferCandidates(html, {url:page(path), merchant}, now);
const card = (title, terms='In Wien von 14–16 Uhr. Nur bei Abholung. Bis 24.12.2026.') =>
  '<article><h2>'+title+'</h2><p>'+terms+'</p></article>';

test('public same-site action, lunch and happy hour links survive selection and deduplicate', () => {
  const paths = [
    ['neuigkeiten/aktion/', 'promotion'], ['de-at/tagesaktion', 'promotion'],
    ['fruehstuecksaktion/', 'promotion'], ['wochen-aktion.html', 'promotion'],
    ['speisekarte/mittags-menü/', 'lunch'], ['de/menu/mittags_angebote', 'lunch'],
    ['business-lunch', 'lunch'], ['en/restaurant/business_lunch_menu', 'lunch'],
    ['wien/lunch-specials.php', 'lunch'], ['happyhour', 'happy-hour'],
    ['de/specials/happy-hour/', 'happy-hour'], ['happy_hour', 'happy-hour'],
  ];
  for (const [path,kind] of paths) {
    const url = page(path);
    assert.equal(merchantBenefitKind(url),kind,path);
    assert.equal(canonicalOfferUrl(url,website),url,path);
    assert.deepEqual(links(link(path+'?utm_source=ig')+link(path+'#dienstag')+link(path)),[url],path);
  }
  assert.deepEqual(links(link('aktion')+link('aktion/')+link('angebote')+link('deals')),
    ['aktion','angebote','deals'].map(page));
});

test('unsafe links cannot occupy slots or return from previous state', () => {
  const bad = ['https://other.example.at/lunch', 'http://bistro.example.at/aktion', 'https://a:b@bistro.example.at/aktion',
    'https://bistro.example.at:8888/aktion', 'aktion?token=redacted', 'happy-hour?next=/login', 'business/aktion',
    'jobs/aktion', 'B2B/angebote', 'ch/angebote', 'newsletter/subscribe', 'aktion/einloesen',
    'aktionen/konto/login', 'account/aktion', 'angebote/admin', 'angebot%3ftoken=abc', 'mittag.pdf',
    'mittagstisch.png', 'angebote.zip', 'aktion/%252fadmin', 'angebote/buchung.pdf', 'aktionen/aktivieren',
    'speisekarte', 'attraktionen', 'redaktionelle-grundsaetze'];
  for (const path of bad) assert.equal(canonicalOfferUrl(page(path),website),'',path);
  const html = bad.map(link).join('') + '<a href="/aktion" download>PDF</a><a href="/happy-hour" rel="nofollow">Info</a>';
  assert.deepEqual(links(html+link('lunch')),[page('lunch')]);
  assert.equal(links(Array.from({length:15},(_,i)=>link('angebote/'+i)).join('')).length,10);
});

test('new pages follow existing moderation, cooldown and scheduler limits', () => {
  const directory = {merchants:[merchant]};
  const url = page('business-lunch');
  const sites = {[website]:{status:'ok',checkedAt:now.toISOString(),offerUrls:[url]}};
  const select = (state, budget, gate) => selectMerchantOfferPages(directory, sites, state, now, budget, {}, [], gate);
  assert.equal(select({},5)[0]?.benefitKind,'lunch');
  assert.deepEqual(select({},4),[]);
  assert.deepEqual(select({},200,{allowPage:(u,m)=>u!==url||m!==merchant}),[]);
  assert.deepEqual(select({[url]:{status:'ok',checkedAt:now.toISOString()}},200),[]);
  assert.deepEqual(select({[page('other')]:{httpStatus:429,checkedAt:now.toISOString()}},200),[]);
});

test('condition, date and price are preserved from the same offer block for ordinary review', () => {
  for (const [path, title, kind] of [
    ['happy-hour', 'Happy Hour — 1+1 Pizza', 'happy-hour'],
    ['business-lunch', 'Business Lunch mit Pizza um 5 € statt 10 €', 'lunch'],
    ['mittags-menue', 'Mittagsmenü mit Pizza um 5 € statt 10 €', 'lunch'],
    ['aktion', '20 % Rabatt auf Pizza', 'promotion'],
  ]) {
    const [row] = read(card(title),path);
    assert.equal(row?.evidence.benefitKind,kind,path);
    assert.match(row.description,/14–16 Uhr\. Nur bei Abholung/);
    assert.equal(row.validUntil,'2026-12-24');
    assert.ok(row.reviewRequired && isMerchantWebsiteReview(row,now));
    assert.equal(row.approvedAt,undefined);
    assert.equal(row.evidence.sourceUrl,page(path));
    assert.deepEqual(read(card(title).replace('24.12.2026','13.12.2026'),path),[]);
    assert.deepEqual(read(card(title).replace('In Wien','Aktion beendet in Wien'),path),[]);
  }
  const split = '<div class="lunch-card"><h3>Business Lunch</h3><p>20 % Rabatt auf Pizza</p><p>Bis 24.12.2026 in Wien.</p></div>';
  assert.equal(read(split,'business-lunch')[0]?.validUntil,'2026-12-24');
  assert.deepEqual(read(split.replace('24.12.2026','13.12.2026'),'business-lunch'),[]);
});

test('no ordinary prices, crossed cards, hidden terms, misleading comparison or ineligible promotions', () => {
  for (const title of ['Happy Hour Pizza 9,90 €', 'Pizza gratis', 'Happy Hour Pizza 12 € statt 9 €',
    'Happy Hour Pizza 12 € statt 12 €', 'Happy Hour 110 % Rabatt auf Pizza', 'Happy Hour 0 % Rabatt auf Pizza',
    'Happy Hour 1+1 Bier gratis', 'Happy Hour Pizza gewinnen', 'Happy Hour Pizza mit gratis WLAN']) {
    assert.deepEqual(read(card(title)),[],title);
  }
  assert.deepEqual(read(card('Business Lunch Mittagsmenü 9,90 €'),'business-lunch'),[]);
  assert.deepEqual(read(card('Happy Hour — 1+1 Pizza','Nur in Graz bis 24.12.2026.')),[]);
  const good = card('Happy Hour 1+1 Pizza');
  for (const attr of ['hidden', 'data-status="inactive"', 'data-status="sold-out"', 'aria-hidden="true"', 'style="display:none"']) {
    assert.deepEqual(read('<div '+attr+'>'+good+'</div>'),[],attr);
  }
  assert.deepEqual(read('<article><h2>Happy Hour</h2>'+card('1+1 Pizza')+'</article>'),[]);
  assert.deepEqual(read('<div class="offer-card"><h2>Happy Hour</h2></div>'+card('1+1 Pizza')),[]);
});

test('never lose a stale sibling date, malformed expiry or withdrawal from a public action page', () => {
  const title = 'Happy Hour mittags 1+1 Pizza in Wien.';
  for (const path of ['aktion', 'aktionen', 'angebot', 'angebote', 'happy-hour', 'mittagstisch']) {
    assert.deepEqual(read('<p>'+title+'</p><p>Nur bis 10.12.2026.</p>',path),[],path);
    assert.deepEqual(read(card(title,'Nur bis 31.02.2027.'),path),[],path);
    assert.deepEqual(read(card(title,'Diese Aktion ist bereits vorbei.'),path),[],path);
    assert.deepEqual(read('<div hidden>'+card(title)+'</div>',path),[],path);
    assert.equal(read('<p>'+title+'</p><p>Nur bis 16.12.2026.</p>',path)[0]?.validUntil,'2026-12-16',path);
  }
});
