import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalOfferUrl, excludedYieldTarget, extractMerchantLinks, safeAttributedOfferUrl, safePromotionIndex,
} from '../scraper/vienna-merchant-discovery.js';

const home = 'https://bistro.example.at/';
const page = path => new URL(path, home).href;
const link = (path, title, attrs='') => '<a href="' + path + '" ' + attrs + '>' + title + '</a>';
const read = (html, callback) => extractMerchantLinks(html, home, callback, { enhanced: true });

test('safe labelled overview topics join the daily opt-in only', () => {
  for (const [path, title] of [
    ['news', 'News'], ['neuigkeiten', 'Unsere Neuigkeiten'], ['blog', 'Blog'], ['blog', 'Aktuelle Aktionen'],
    ['de-at/events/', 'Unsere Events'], ['en/current', 'Current'], ['aktuelles', 'Aktuelles'],
    ['news-events', 'News & Events'], ['highlights', 'Unsere Highlights'], ['termine', 'Eventkalender'],
    ['wien/vorteile', 'Lokale Angebote'], ['de/wien/wochenkarte', 'Wochenkarte'],
    ['en/restaurant/weekly-menu.html', 'Weekly Menu'], ['de/wochenmenü/', 'Unser Wochenmenü'],
    ['saisonales', 'Saisonales'], ['saisonkarte', 'Saisonkarte'], ['saisonangebote', 'Saisonangebote'],
    ['lokalangebote', 'Lokale Angebote'], ['saisonales/saisonkarte', 'Saisonale Angebote'],
    ['eröffnungsaktionen', 'Eröffnungsaktionen'], ['magazin', 'Gutscheinaktionen'],
    ['promotions', 'Promotions'], ['vorteile', 'Studentenrabatt'], ['restaurant/news', 'News'],
    ['lokales', 'Lokale Angebote'], ['wien', 'Wiener Aktionen'],
  ]) {
    const url = page(path);
    assert.equal(canonicalOfferUrl(url,home), '', path);
    const html = link(path + '?utm_source=social#menu', title);
    assert.ok(safePromotionIndex(url, home), path);
    assert.deepEqual(read(html).offerHints, [{ url, kind:'overview', score:60 }], path);
    assert.deepEqual(extractMerchantLinks(html,home).offerUrls, [], path);
  }
  assert.deepEqual(read(link('events', 'Mehr', 'aria-label="Unsere Events"')).offerUrls, [page('events')]);
  assert.deepEqual(read(link('blog', 'Mehr', 'title="Aktuelle Angebote"')).offerUrls, [page('blog')]);
});

test('plain menu discovery retains the existing recovery path, promotional labels are distinct', () => {
  const menu = [];
  const plain = read(link('/speisekarte','Speisekarte') + link('/menu','Menu'), url => menu.push(url));
  assert.deepEqual(menu,[page('speisekarte'),page('menu')]);
  assert.deepEqual(plain.offerHints,[]);
  for (const text of ['Angebote','Wochenmenü','Saisonale Angebote']) {
    assert.deepEqual(read(link('/menu',text)).offerHints,[{url:page('menu'),kind:'overview',score:60}]);
  }
});

test('topic shape and matching label are required; details need their own commercial evidence', () => {
  for (const [path,label] of [
    ['events','Blog'], ['blog','Mehr erfahren'], ['blog','Events'], ['blog',''], ['news','Abo'],
    ['news/42','News'], ['blog/torte','Aktion'], ['weekly-menu/42','Weekly Menu'],
    ['saisonkarte/dessert','Angebote'], ['restaurant/news/42','News'], ['ueber-uns','News'],
    ['blog','Archiv'], ['termine','Tickets buchen'], ['aktuelles','Keine Angebote'], ['wien','Wien'],
    ['news/42','Alcohol-free cocktails'],
  ]) assert.deepEqual(read(link(path,label)).offerUrls, [], path);
  assert.deepEqual(read(link('saisonkarte/dessert','Kuchen gratis')).offerHints,
    [{ url:page('saisonkarte/dessert'), kind:'benefit', score:100 }]);
});

test('neutral topics never bypass destination, consent, action or visibility restrictions', () => {
  for (const path of ['https://other.example.at/news','https://user@bistro.example.at/news','http://bistro.example.at/news',
    'events/signup','news/tickets','menu/bestellen','admin/blog','saisonales/book','wien/login','business/news',
    'api/events','blog/checkout','blog/veranstaltungen','events?id=2','events?token=redacted','wien/news.pdf',
    'wochenkarte.json','blog/aktuell%2flogin','news/%252e%252e','menu/wp-admin','menu/download','konto/news']) {
    const url = page(path);
    assert.equal(safePromotionIndex(url,home), false, path);
    assert.equal(safeAttributedOfferUrl(url,home), '', path);
    assert.deepEqual(read(link(path,'20 % Rabatt auf Pizza')).offerUrls, [],path);
  }
  for (const attr of ['hidden','rel="nofollow"','download','onclick="run()"','style="display:none"']) {
    assert.deepEqual(read(link('news','News',attr)).offerUrls,[]);
  }
  assert.deepEqual(read('<form>'+link('events','Events')+'</form>').offerUrls, []);
});

test('exclude happy hour and alcoholic topics before ranking and menu admission', () => {
  for (const path of ['happy-hour','wien/happy_hour','specials/happyhour','events/happy-hours',
    'aktionen/wein','weinverkostung','cocktail-angebote','gin-tonic','aktionen/bier','news/aperol-spritz',
    'blog/glühwein','weinfest','champagner','wochenkarte/whisky','sekt','bieraktionen','alcohol','alkohol',
    'weinspritzer','weizenbier','fassbier']) {
    assert.ok(excludedYieldTarget(page(path)),path);
    assert.equal(safeAttributedOfferUrl(page(path),home),'',path);
    assert.deepEqual(read(link(path, '2 für 1 Pizza')).offerHints, [], path);
  }
  for (const text of ['Happy Hour', '2 für 1 Aperol', 'Cocktails gratis', '1+1 Bier',
    'Happy Hour für Kaffee', '20 % Rabatt auf Wein und alkoholfreie Cocktails']) {
    const menu = [];
    assert.deepEqual(read(link('menu',text) + link('aktionen',text), url => menu.push(url)).offerHints, [], text);
    assert.deepEqual(menu, [], text);
  }
  assert.deepEqual(read('<article><h2>Happy Hour</h2>' + link('news','News') + '</article>').offerUrls, []);
  assert.deepEqual(extractMerchantLinks(link('happy-hour','Happy Hour'),home).offerUrls, [page('happy-hour')]);
});

test('alcohol-free, nonalcoholic and unrelated products remain eligible', () => {
  for (const path of ['alkoholfrei','alkoholfreies-bier','alkoholfreie-cocktails','non-alcoholic-beer','alcohol-free-wine',
    'kaffee-shot','ginger-shot','mocktails','schweinsbraten','weihnachten']) {
    assert.equal(excludedYieldTarget(page(path)),false,path);
  }
  for (const text of ['Alkoholfreie Cocktails gratis', 'Gratis alkoholfreies Bier',
    '2 für 1 Mocktails','20 % Rabatt auf Pizza, ausgenommen Wein', 'Gratis Kaffee ohne Alkohol']) {
    assert.deepEqual(read(link('news/42', text)).offerHints, [{ url:page('news/42'),kind:'benefit',score:100 }],text);
  }
});

test('ten best links only, no raw labels or fragments, no displacement by low-quality leads', () => {
  const html = ['newsletter','gutscheine','lunch'].map(path=>link(path,'Info')).join('')
    + ['news','blog','events','aktuelles','vorteile','magazin','termine','wochenkarte','saisonales','saisonkarte']
      .map(path=>link(path,'Unsere Aktionen')).join('')
    + link('events/42','Gratis Espresso') + link('aktionen','Info') + link('events/42/#zweite','Gratis Espresso');
  const {offerUrls,offerHints} = read(html);
  assert.deepEqual(offerHints.map(h=>h.score),[100,75,...Array(8).fill(60)]);
  assert.deepEqual(offerUrls,offerHints.map(h=>h.url));
  assert.equal(new Set(offerUrls).size,10);
  assert.doesNotMatch(JSON.stringify(offerHints), /zweite|Espresso|Unsere/);
});

test('linked daily banners and duplicate thumbnail buttons only nominate the exact visible destination', () => {
  const img = '<img src="/card.jpg" alt="Nur heute 50 % auf Pizza">';
  const teaser = '<article><h2>Pizza zum halben Preis</h2>'
    + link('news/17','Foto') + link('news/17','Details') + '</article>';
  assert.deepEqual(read(link('news/17',img)).offerHints,[{url:page('news/17'),kind:'benefit',score:100}]);
  assert.deepEqual(read(teaser).offerHints,[{url:page('news/17'),kind:'benefit',score:90}]);
  assert.deepEqual(read(link('events/7','2 zum Preis von 1 Burger')).offerUrls,[page('events/7')]);
  for (const html of [
    teaser.replace('news/17','news/18'),teaser.replace('href=', 'rel="nofollow" href='),
    teaser.replace('href=', 'onclick="run()" href='),teaser.replace('halben Preis','halben Preis abgelaufen'),
    link('news/17',img+img),link('news/17',img.replace('src=','hidden src=')),
    link('news/17','<span style="display:none">'+img+'</span>'),
    link('news/17',img.replace('Pizza','Bier')),link('news/17',img.replace('Pizza','Parken')),
    link('news/17',img,'rel="nofollow"'),link('news/17',img+' ausverkauft'),
    link('news/checkout',img),link('https://other.example/news/17',img),
  ]) assert.deepEqual(read(html).offerHints,[],html);
  assert.deepEqual(extractMerchantLinks(teaser,home).offerUrls,[]);
});

test('labelled combined sections and local food hints use the enhanced collector only',()=>{
  for (const [path,text] of [['aktionen-und-angebote','Aktionen & Angebote'],['angebote-und-aktionen','Angebote und Aktionen'],
    ['tageshits','Tageshits'],['menue-der-woche','Menü der Woche'],['sparmenues','Sparmenüs'],
    ['mittags-hits','Mittags-Hits'],['take-away-specials','Take Away Specials']]){
    assert.deepEqual(read(link(path,text)).offerUrls,[page(path)],path);
    assert.deepEqual(read(link(path,'Jobs')).offerUrls,canonicalOfferUrl(page(path),home)?[page(path)]:[]);
  }
  for(const food of ['Krapfen','Bubble Tea','Palatschinke','Falafel','Limonade','Doener']){
    assert.deepEqual(read(link('news/17','Gratis '+food)).offerUrls,[page('news/17')]);
    assert.deepEqual(read(link('news/17','Gratis '+food+' abgelaufen')).offerUrls,[]);
    assert.deepEqual(read(link('news/17','Gratis '+food,'rel="nofollow"')).offerUrls,[]);
    assert.deepEqual(extractMerchantLinks(link('news/17','Gratis '+food),home).offerUrls,[]);
  }
});
