import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalOfferUrl, extractMerchantLinks, safeAttributedOfferUrl,
} from '../scraper/vienna-merchant-discovery.js';

const website = 'https://bistro.example.at/';
const page = path => new URL(path, website).href;
const link = (path, title = '1+1 Pizza', attrs = '') => '<a href="' + path + '" ' + attrs + '>' + title + '</a>';
const read = (html, from = website) => extractMerchantLinks(html, from, undefined, { enhanced: true });

test('only opt-in discovery can nominate neutral information pages, with compact evidence', () => {
  const html = link('news/42?utm_source=ig#titel', '2 für <b>1</b> am Mittwoch')
    + link('/blog/sommer', 'Details', 'aria-label="20 % Rabatt auf Kaffee"')
    + link('/events', '', 'title="Kostenloses Frühstück"')
    + '<article><h2>Gratis Kaffee zur Eröffnung</h2>' + link('/aktuelles', 'Weiter') + '</article>'
    + '<div><h3>−40 % auf Pizza</h3>' + link('/de-at/produkte/pizza', 'Mehr') + '</div>'
    + '<div class="offer-card"><p>Pizza um 4,90 € statt 8 €</p>' + link('/details/pizza', 'Ansehen') + '</div>';
  assert.deepEqual(extractMerchantLinks(html, website), { handles: [], offerUrls: [] });
  const result = read(html);
  assert.deepEqual(result.offerUrls, ['news/42','blog/sommer','events','aktuelles','de-at/produkte/pizza','details/pizza'].map(page));
  assert.deepEqual(result.offerHints, result.offerUrls.map((url, i) => ({ url, kind: 'benefit', score: i < 3 ? 100 : 90 })));
  for (const url of result.offerUrls) {
    assert.equal(canonicalOfferUrl(url, website), '');
    assert.equal(safeAttributedOfferUrl(url, website), url);
  }
  assert.doesNotMatch(JSON.stringify(result), /Mittwoch|utm_|Frühstück|Gratis|Rabatt/);
});

test('a neutral target requires a concrete benefit from its own visible link or unambiguous card', () => {
  const more = link('/news/42', 'Mehr');
  for (const html of [
    ...['Aktion', 'Gratis', 'Kein Rabatt', '50 % Kakao', '0 % Rabatt', 'Gratis WLAN zum Kaffee',
      'Gratis Versand für Pizza', 'Gratis Anmeldung', '1+1 Pizza abgelaufen', '2 für 1 beim Vorteilsclub Wien']
      .map(title => link('/news/42', title)),
    '<article><h2>Gratis Kaffee</h2></article><article>' + more + '</article>',
    '<article><h2>20 % Rabatt</h2>' + more + link('/events', 'Mehr') + '</article>',
    '<article><h2 hidden>20 % Rabatt</h2>' + more + '</article>',
    '<a href="/news/42"><span style="display:none">1+1 Pizza</span>Mehr</a>',
    '<li><del>1+1 Pizza</del>' + more + '</li>',
    '<li><script>1+1 Pizza</script>' + more + '</li>',
    '<article><p>1+1 Pizza</p><p>' + 'x'.repeat(500) + '</p>' + more + '</article>',
  ]) assert.deepEqual(read(html).offerHints, [], html);
});

test('no active, cross-origin, private or non-HTML targets even with a concrete hint', () => {
  const bad = ['https://other.example.at/news/42', 'http://bistro.example.at/news/42',
    'https://user:pass@bistro.example.at/news/42', 'https://bistro.example.at:8888/news',
    'https://@bistro.example.at/news/42', 'https://bistro.example.at./news/42', 'https://127.0.0.1/news',
    ...['news?next=/login', 'news?token=a', 'news/activate', 'news/subscribe', 'news/anmelden', 'news/checkout',
      'news/payment', 'news/reservieren', 'news/buchen', 'news/order-now', 'news/redirect', 'news/register',
      'news/warenkorb', 'news/jobs', 'news/catering', 'news/mitglied-werden', 'news/sign-up', 'news/abmelden',
      'news/id.pdf', 'news/file.jpg', 'news/42.php.zip', 'news/img.svg/view', 'news//aktion', 'news/wp-json',
      'news/../news', 'news/%2e%2e/news', 'news/%6Cogin', 'news/%252fadmin', 'news%2f77',
      'news\\login', 'aktionen/bestellen', 'angebote/download', 'offers/account', 'unrelated/42'].map(path => website + path)];
  for (const path of bad) assert.equal(safeAttributedOfferUrl(path, website), '', path);
  assert.deepEqual(read(bad.map(path => link(path)).join('')).offerHints, []);
  assert.equal(safeAttributedOfferUrl('https://shop.example.at/news', 'https://shop.example.at/'), '');
  assert.equal(safeAttributedOfferUrl(page('news/42'), page('news/42/')), '');
  assert.deepEqual(read(link('#info') + link('/aktionen/'), page('aktionen')).offerHints, []);
});

test('hidden, disabled, sponsored, embedded and interactive elements cannot nominate new targets', () => {
  for (const path of ['/news/42', '/aktionen']) {
    for (const attr of ['download', 'rel="other noFOLLOW"', 'rel="ugc"', 'rel="sponsored"', 'onclick="run()"',
      'ping="/ping"', 'hidden', 'inert', 'aria-hidden="true"', 'style="opacity:0"']) {
      assert.deepEqual(read(link(path, '1+1 Pizza', attr)).offerUrls, [], attr);
    }
    for (const el of ['template','form','blockquote','div aria-hidden="true"','div hidden','div inert','div class="comment"',
      'div class="sold-out"','div data-status="expired"','div style="visibility:hidden"','div style="display:none"']) {
      assert.deepEqual(read('<' + el + '>' + link(path) + '</' + el.split(' ')[0] + '>').offerUrls, [], el);
    }
  }
});

test('respect document nofollow and resolve relative links against the actual document base', () => {
  for (const content of ['noindex,NOFOLLOW', 'none']) {
    assert.deepEqual(read('<meta name="ROBOTS" content="' + content + '">' + link('/news/42')).offerUrls, []);
  }
  assert.deepEqual(read('<base href="https://other.example.at/">' + link('/news/42')).offerUrls, []);
  assert.deepEqual(read('<base href="/news/">' + link('42')).offerUrls, [page('/news/42')]);
});

test('strongest ten win, aliases collapse and a later stronger label upgrades the first hint', () => {
  const list = Array.from({ length: 11 }, (_, i) => link('aktionen/' + i, 'Info')).join('');
  const html = link('newsletter', 'Newsletter') + link('gutscheine', 'Gutscheine')
    + list + link('/news/42', '1+1 Pizza') + link('/aktionen/10/#redeem', 'Gratis Kaffee')
    + link('/news/42/?utm_source=ig', 'Gratis Kaffee');
  assert.deepEqual(extractMerchantLinks(html, website).offerUrls,
    ['newsletter','gutscheine',...Array.from({ length: 8 }, (_, i) => 'aktionen/' + i)].map(page));
  const { offerHints, offerUrls } = read(html);
  assert.deepEqual(offerUrls, ['aktionen/10/','news/42', ...Array.from({ length: 8 }, (_, i) => 'aktionen/' + i)].map(page));
  assert.deepEqual(offerHints.map(h => h.url), offerUrls);
  assert.deepEqual(offerHints.map(h => h.score), [100, 100, ...Array(8).fill(75)]);
});

test('retain generic links and social evidence while lowering ordinary newsletters and vouchers', () => {
  const html = ['newsletter','gutscheine','lunch','aktionen','angebot','happy-hour','neueröffnung'].map(path => link(path, 'Info')).join('')
    + '<footer><a href="https://instagram.com/cafe.wien/">Instagram</a></footer>';
  const { offerHints, handles, socialLinks } = read(html);
  assert.deepEqual(offerHints.map(h => h.kind), ['promotion','promotion','promotion','promotion','other','low','low']);
  assert.deepEqual(handles, ['cafe.wien']);
  assert.deepEqual(socialLinks, { instagram: ['https://www.instagram.com/cafe.wien/'] });
});
