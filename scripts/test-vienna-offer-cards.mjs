import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { extractMerchantOfferCandidates, isMerchantWebsiteReview } from '../scraper/merchant-offer-discovery.js';

const now = new Date('2026-12-16T13:00:00Z');
const website = 'https://test-cafe.example/';
const url = website + 'aktionen';
const merchant = { name:'Cafe Wien', website, observedAt:now.toISOString() };
const card = (inside, name = 'Pizza Margherita', cls = 'offer-card') =>
  '<section class="' + cls + '"><h2>' + name + '</h2>' + inside + '</section>';
const prices = '<del>14,90 €</del> <ins>9,50 €</ins><p>Mittwochs nur bei Abholung in Wien bis 24.12.2026.</p>';
const read = (html, path = 'aktionen', diagnostics = {}, time = now) =>
  extractMerchantOfferCandidates(html, { url:website + path, merchant, ...(path ? {} : { pageKind:'homepage' }) }, time, diagnostics);
const schema = (overrides = {}, product = false) => {
  const offer = { '@type':'Offer', url, name:'Pizza Margherita', priceCurrency:'EUR', price:'9.50',
    validFrom:'2026-12-15', validThrough:'2026-12-24', ...overrides };
  const entry = product ? { '@type':'Product', name:offer.name, url, offers:offer } : offer;
  return '<script type="application/ld+json">' + JSON.stringify({ '@graph':[entry] }) + '</script>';
};

test('separate and adjacent struck-through prices stay bound to the named product and its terms', () => {
  for (const path of ['aktionen', '', 'angebote', 'deals']) {
    const rows = read(card(prices), path);
    assert.equal(rows.length, 1, path);
    const [row] = rows;
    assert.ok(isMerchantWebsiteReview(row, now) && row.reviewRequired);
    assert.equal(row.approvedAt, undefined);
    assert.match(row.title, /Pizza Margherita 9,50 € statt 14,90 €/);
    assert.deepEqual(row.evidence.merchantCard.comparison, { old:'14,90', sale:'9,50' });
    assert.match(row.evidence.merchantCard.original, /14,90 € 9,50 €/);
    assert.match(row.description, /Mittwochs nur bei Abholung/);
    assert.equal(row.validUntil, '2026-12-24');
    assert.equal(row.evidence.offerTiming.recurring, true);
    assert.equal(row.evidence.contentHash, createHash('sha256').update(row.description).digest('hex'));
    assert.equal(row.evidence.textSample, row.description);
  }
  assert.equal(read(card(prices.replaceAll('del>', 's>').replace('<ins>', '<span class="sale-price">').replace('</ins>', '</span>'))).length, 1);
});

test('reject mixed, reversed, stale, hidden and non-food offers with no fallback from a heading', () => {
  for (const html of [
    card(prices.replace('9,50', '14,90')), card(prices.replace('9,50', '15,50')),
    card(prices.replace('9,50', '0,00')), card(prices.replace('9,50 €', '9,50 CHF')),
    card(prices.replace(' <ins>', ' für Kinder <ins>')), card(prices.replace('9,50 €', '9,50')),
    card(prices.replace('<del>', '<del hidden>')), card(prices.replace('24.12.', '14.12.')),
    card(prices.replace('24.12.', '31.02.')), card(prices.replace('Wien', 'Wien, Aktion beendet')),
    card(prices.replace('in Wien', 'nur in Graz')), card(prices, 'Bier'), card(prices, 'Shampoo'),
    card(prices.replace('<ins>', '<ins class="expired">')), card(prices + '<h3>Pizza andere</h3>'),
    card(prices + '<p>Oder Pasta um 10 €</p>'), card(prices + '<p>Gratis Pizza gewinnen!</p>'),
    '<section style="opacity:0">' + card(prices) + '</section>', '<p>Gültig nur in Graz</p>' + card(prices),
    card('<del>14,90 €</del>') + card('<ins>9,50 €</ins>'), card('<span>15 €</span>'),
  ]) assert.deepEqual(read(html), [], html);
  assert.deepEqual(read(card(prices),'newsletter'), []);
  assert.equal(read(card(prices.replace('nur bei Abholung', 'nur mit Newsletter')),'newsletter').length,1);
});

test('structured offer periods require exact card, URL, visible dates and compatible prices', () => {
  const dated = card(prices.replace('bis 24.12.2026.', '15.12.2026 – 24.12.2026.'));
  for (const product of [false,true]) {
    const [deal] = read(schema({}, product) + dated);
    assert.equal(deal?.validFrom, '2026-12-15');
    assert.equal(deal?.validUntil, '2026-12-24');
    assert.equal(deal?.evidence.offerTiming.matchedText, '15.12.2026 – 24.12.2026');
    assert.deepEqual(deal.missingFields, []);
  }
  for (const data of [{ price:'8' }, { priceCurrency:'USD' }, { validThrough:'2026-12-31' },
    { priceValidUntil:'2026-12-25' }, { validFrom:'2026-12-01' }, { name:'Andere Pizza' },
    { validThrough:'2026-02-31' }, { availability:'https://schema.org/OutOfStock' }, { url:website }]) {
    assert.deepEqual(read(schema(data) + dated), [], JSON.stringify(data));
  }
  assert.deepEqual(read(schema() + card(prices.replace('bis 24.12.2026.', ''))), []);
  assert.deepEqual(read(schema() + dated, 'aktionen', {}, new Date('2026-12-24T23:00:00Z')), []);
  assert.deepEqual(read(schema() + schema() + dated), []);
  assert.deepEqual(read(schema({ name:'20 % Rabatt auf Pizza in Wien' })), []);
});

test('visible named promotion supports a matching percentage in the image caption', () => {
  const ad = card('<img src="/offer.jpg" alt="20 % Rabatt auf Pizza Margherita"><span>Aktion −20 % in Wien. Nur im Lokal bis 20.12.2026.</span>', 'Pizza Margherita', 'promo-banner');
  const [deal] = read(ad);
  assert.equal(deal?.evidence.merchantCard.bannerAlt, '20 % Rabatt auf Pizza Margherita');
  assert.match(deal.description, /Nur im Lokal/);
  assert.equal(deal.validUntil, '2026-12-20');
  for (const html of [ad.replace('−20 %', '−30 %'), ad.replace('−20 %', ''), ad.replace('<img', '<img hidden'),
    ad.replace('auf Pizza Margherita', 'auf Espresso'), ad.replace('20.12.2026', '10.12.2026'),
    ad.replace('Aktion', 'Aktionsende'), ad.replace('Nur im Lokal','Aktion beendet'),
    '<img src="pizza.jpg" alt="20 % Rabatt auf Pizza Margherita in Wien bis 20.12.2026.">']) {
    assert.deepEqual(read(html), [], html);
  }
});

test('a single card keeps weekly terms, does not confer dates or locations and records duplicates', () => {
  const cardHtml = card('<span>20 % Rabatt</span><span>dienstags von 14–16 Uhr.</span>', 'Kaffee', 'promo-card');
  const diagnostics = {};
  const [row] = read(cardHtml + cardHtml, '', diagnostics);
  assert.equal(row?.evidence.offerTiming.kind, 'recurring');
  assert.deepEqual(row?.missingFields, ['Ort','Ablauf']);
  assert.deepEqual(diagnostics, { duplicate:1 });
});

test('per-page diagnostics are optional, bounded and contain only aggregate categories', () => {
  const diagnostics = {};
  const html = [card(prices, 'Bier'), card(prices.replace('Wien','Graz').replace('in Graz','nur in Graz')),
    card(prices.replace('24.12.', '14.12.'), 'Döner'), card(prices.replace('9,50', '15,00'), 'Kuchen'),
    card(prices.replace('24.12.', '31.02.'), 'Burger'), card(prices.replace('Abholung','Abholung (ausverkauft)'), 'Sushi'),
    '<article><h2>Gratis Shampoo im Advent</h2><p>In Wien bis 25.12.2026.</p></article>'].join('');
  assert.deepEqual(read(html, 'aktionen', diagnostics), []);
  assert.deepEqual(diagnostics, { policy:1, location:1, expired:1, benefit:1, date:1, inactive:1, product:1 });
  read(card(prices), 'newsletter', diagnostics);
  assert.equal(diagnostics.conditions, 1);
  diagnostics.source = 999;
  extractMerchantOfferCandidates('secret', { url:'https://other.example/aktion', merchant }, now, diagnostics);
  assert.equal(diagnostics.source,999);
  assert.deepEqual(read(card(prices), 'aktionen', {}), extractMerchantOfferCandidates(card(prices), {url,merchant}, now));
});

test('fresh evidence is checked again for review even on linked or cached cards', () => {
  const dated = card(prices.replace('bis 24.12.2026.', '15.12.2026 – 24.12.2026.'));
  const [deal] = read(schema() + dated);
  assert.ok(isMerchantWebsiteReview(deal, now));
  assert.equal(isMerchantWebsiteReview(deal, new Date('2026-12-24T23:00:00Z')), false);
  for (const change of [d => d.description += ' Test', d => d.title = 'Pizza gratis',
    d => d.evidence.merchantCard.comparison.sale = '6,90',
    d => d.evidence.merchantCard.period.validUntil = '2027-01-01',
    d => d.evidence.contentHash = 'a'.repeat(64), d => d.validUntil = '2027-01-01', d => d.reviewRequired = false]) {
    const other = structuredClone(deal);
    change(other);
    assert.equal(isMerchantWebsiteReview(other, now), false);
  }
  for (const expiry of ['am 01.12.2026.', '01.12.–05.12.', 'bis 01.12.2026 oder bis 31.12.2026.', 'am 1. November']) {
    assert.deepEqual(read(card(prices.replace('bis 24.12.2026.', expiry))), [], expiry);
  }
});

test('explicit one-day discount keeps the printed day on regular and comparison cards, expiring at Vienna midnight', () => {
  const html='<article><h2>Nur am 16.12.2026: 50 % Rabatt auf Pizza</h2><p>In Wien</p></article>';
  for (const text of [html,card(prices.replace('Mittwochs nur bei Abholung in Wien bis 24.','Nur am 16.'))]) {
    const [deal]=read(text);
    assert.ok(deal);
    assert.equal(deal.validFrom,'2026-12-16');
    assert.equal(deal.validUntil,deal.validFrom);
    assert.equal(deal.evidence.offerTiming.matchedText,'Nur am 16.12.2026');
    assert.equal(deal.reviewRequired,true);
    assert.ok(isMerchantWebsiteReview(deal,now));
    assert.equal(isMerchantWebsiteReview({...deal,validUntil:'2026-12-19'},now),false);
    const midnight=new Date('2026-12-16T23:00:00Z');
    assert.equal(isMerchantWebsiteReview(deal,midnight),false);
    assert.deepEqual(read(text,'aktionen',{},midnight),[]);
  }
  for(const period of ['Nur heute','Nur am 16.12.', 'Nur am 31.02.2027','Nur am 15.12.2026',
    'Nicht nur am 16.12.2026','Nur am 16.12.2026 und 17.12.2026','Saisonschluß 2026 1.11.2026']) {
    assert.deepEqual(read(html.replace('Nur am 16.12.2026',period)),[],period);
  }
});

// An archived restaurant used decorated cards, each with a separate heading,
// qualifying order, and badge. A text-only ancestor joined both at the badge.
const featured = (title, terms, badge, icon='🎁') =>
  '<div class="offer-card"><div class="glass-filter"></div><div class="offer-card-content">'
  + '<div class="offer-icon">' + icon + '</div><h3>' + title + '</h3><p>' + terms
  + '</p><div class="offer-tag">' + badge + '</div></div></div>';
const first = featured('Gratis Pizza ab 20 €', 'Ab einem Bestellwert von <strong>20 €</strong> gibt es eine Pizza gratis!', 'Ab 20 € Bestellwert');
const second = featured('Gratis Getränk', 'Bei Bestellung von <strong>Burger oder Kebab</strong> gibt es eine Cola gratis!', 'Nur bei Abholung', '🥤');
const grid = (...parts) => '<section><h2>Unsere Angebote</h2><div class="offers-grid">' + parts.join('') + '</div></section>';

test('sibling promotions preserve each original product, threshold and redemption condition', () => {
  for (const path of ['', 'aktionen']) for (const pair of [[first,second],[second,first]]) {
    const rows = read(grid(...pair), path);
    assert.equal(rows.length, 2, path);
    const pizza = rows.find(row=>row.title.includes('Pizza'));
    const drink = rows.find(row=>row.title.includes('Getränk'));
    assert.match(pizza.description,/20 € Bestellwert/);
    assert.doesNotMatch(pizza.description,/Getränk|Burger|Abholung/);
    assert.match(drink.description,/Burger oder Kebab/);
    assert.match(drink.description,/Nur bei Abholung/);
    assert.doesNotMatch(drink.description,/Pizza|20|Bestellwert/);
    assert.notEqual(pizza.id,drink.id);
    for (const row of rows) {
      assert.equal(row.evidence.extractionMethod,'merchant-card');
      assert.equal(row.evidence.textSample,row.description);
      assert.equal(row.reviewRequired,true);
      assert.ok(isMerchantWebsiteReview(row,now));
      assert.deepEqual(row.missingFields,['Ort','Ablauf']);
      assert.equal(row.type,'rabatt');
    }
  }
});

test('unsupported sibling cards do not lend benefits or revive withdrawn or ambiguous offers', () => {
  const ordinary = card('<p>Im Lokal in Wien um 11,90 €.</p>', 'Pizza Margherita');
  for (const bad of [first.replace('🎁','Nur bei Lieferung'),first.replace('🎁','🎁 ab 25 €'),
    first.replace('<strong>', '<strong hidden>'),first.replace('🎁','<span>🎁</span>'),
    first.replace('Bestellwert</div>', 'Bestellwert, Aktion beendet</div>'),
    first.replace('Bestellwert</div>', 'Bestellwert bis 15.12.2026</div>'),
    first.replace('Bestellwert</div>', 'Bestellwert nur in Graz</div>'),
    first.replace('<h3>', '<h3>Andere Aktion</h3><h3>'),first.replace('Pizza','Bier'),
    first.replace('20 €', '20 € Gewinnspiel'),card('<p>Für alle Kunden im Dezember in Wien.</p>', 'Gratis WLAN')]) {
    assert.deepEqual(read(grid(ordinary,bad),''),[]);
    const rows=read(grid(second,bad),'');
    assert.equal(rows.length,1);
    assert.doesNotMatch(rows[0].description,/Pizza|WLAN|20 €/);
  }
  for(const notice of ['Nur bei Abholung','Ab 50 €','Ab 50 € Bestellwert','Montags von 14–15 Uhr','Gültig bis 05.12.2026','Aktion beendet','Nur in Graz'])
    assert.deepEqual(read(grid(first,second).replace('Unsere Angebote',notice),''),[],notice);
  assert.equal(read(grid(first,first),'').length,1);
  assert.equal(read('<section>Öffnungszeiten Montag ab 12:00 Uhr</section>'+grid(first,second),'').length,2);
});

test('a visible percentage on a named food item is scoped to its explicit merchant offer card', () => {
  const valid = card('<p>Bei Abholung in Wien bis 24.12.2026.</p>','50 % auf Pizza');
  for(const path of ['','aktionen']) {
    const [row]=read(valid,path);
    assert.ok(row && isMerchantWebsiteReview(row,now));
    assert.equal(row.type,'rabatt');
    assert.equal(row.validUntil,'2026-12-24');
    assert.match(row.description,/^50 % auf Pizza Bei Abholung/);
    assert.doesNotMatch(row.description,/Rabatt/);
    assert.equal(row.reviewRequired,true);
  }
  for (const title of ['0 % auf Pizza','130 % auf Pizza','50 % auf Shampoo','50 % auf Bier','20 % auf den Preis',
    '20 % auf Pizza als Steuer','20 % auf Pizza oder 40 % auf Kaffee','20 % auf Liefergebühren für Pizza'])
    assert.deepEqual(read(valid.replace('50 % auf Pizza',title),''),[],title);
  for (const html of [valid.replace('offer-card','menu'),valid.replace('24.12.', '14.12.'),
    valid.replace('Wien','Wien. Abgelaufen'),valid.replace('Bei Abholung in Wien','Nur in Graz'),
    valid.replace('<p>', '<p hidden>')]) assert.deepEqual(read(html,''),[]);
});

test('merchant homepage and campaign cards retain 24 food benefits and reject 12 lookalikes in both layouts', () => {
  const cases = {
    gratis:['Gratis Kaffee für alle','Kostenloser Kaffee für alle','Ein Kaffee geht aufs Haus',
      'Kaffee für 0 Euro','Ein Kaffee geschenkt','Free coffee for everyone'],
    bogo:['1+1 gratis auf Pizza','1 + 1 auf Pizza','2 für 1 auf Pizza','Zwei Pizzen zum Preis von einer',
      'Pizza kaufen, zweite Pizza gratis','Buy one pizza, get one free','2 Pizza zum Preis von 1','2for1 Pizza','BOGO auf Pizza'],
    rabatt:['50 % Rabatt auf Pizza','Pizza zum halben Preis','Pizza um 50 % günstiger','−50 % auf Pizza',
      '-50 % auf Pizza','Pizza 5 € statt 10 €','Pizza 50 % billiger','Pizza um die Hälfte reduziert','50 % off pizza'],
    reject:['Gratis WLAN beim Kaffee','Gratis Lieferung bei Pizza','Gratis Pizza gewinnen','Nur in Graz: Gratis Kaffee',
      'Kein Rabatt auf Pizza','Gluten-free Pizza','50 % mehr Käse auf Pizza','Pizza für 10 € statt 5 €','30 % Aufpreis auf Pizza',
      'Gratis Newsletter der Pizzeria','Gratis Kaffee – Aktion beendet','Gratis Kaffee bis 01.01.2026'],
  };
  for (const [type,phrases] of Object.entries(cases)) for (const phrase of phrases) {
    const terms = phrase.includes('Graz') ? 'Nur in Graz bis 31.12.2026.'
      : phrase.includes('01.01.2026') ? 'In Wien.' : 'In Wien bis 31.12.2026.';
    for (const path of ['aktionen', '']) for (const html of [
      '<article><h2>'+phrase+'</h2><p>'+terms+'</p></article>', '<p>'+phrase+'. '+terms+'</p>',
    ]) {
      const rows = read(html,path);
      const entry = path+' '+html;
      assert.equal(rows.length,type === 'reject' ? 0 : 1,entry);
      if (type === 'reject') continue;
      const [row] = rows;
      assert.equal(row.type,type,entry);
      assert.ok(row.reviewRequired && !row.approvedAt && isMerchantWebsiteReview(row,now),entry);
      assert.ok(row.description.includes(phrase) && row.evidence.textSample === row.description,entry);
      assert.equal(row.validUntil,'2026-12-31',entry);
    }
  }
});

test('fees, missing products, cancelled claims and unit prices never become free meals or 2-for-1 offers', () => {
  for (const path of ['', 'aktionen']) {
    const offer = phrase => read('<article><h2>'+phrase+'</h2><p>In Wien bis 31.12.2026.</p></article>',path);
    for (const phrase of [
      'Kaffee für 0 Euro Liefergebühr','Kaffee für 0 Euro Pfand','Kaffee für 0 Euro Versandkosten',
      'Kaffee für 0,99 €','No free coffee','Sugar free coffee','Free coffee cancelled','Free coffee not available',
      'Kein kostenloser Kaffee','Kein BOGO auf Pizza','Kaffee nicht zum halben Preis','Pizza 150 % billiger',
      'Kaffee. BOGO auf Schuhe.','Schuhe zum halben Preis','Free coffee. Aktionsende: 01.01.2026.',
      '2 für 1,99 € auf Pizza','Pizza 2 für 1 Euro','2 Pizza zum Preis von 1,99 €',
    ]) assert.deepEqual(offer(phrase),[],phrase);
    for (const phrase of [
      '2. Pizza zum halben Preis','Pizza bis zu 50 % billiger','Kaffee für 0 Euro bei Bestellung',
      'Free coffee with purchase','Kostenloser Kaffee bei Kauf von Kuchen','Gratis Kaffee ab 3 Pizzen',
    ]) {
      const [row] = offer(phrase);
      assert.equal(row?.type,'rabatt',phrase);
      assert.ok(row.description.includes(phrase),phrase);
    }
    const [current] = offer('Kaffee geht aufs Haus');
    for (const changed of ['Kaffee geht aufs Haus. Aktion beendet.', 'Kaffee 5 € statt 4 €']) {
      assert.equal(isMerchantWebsiteReview({...current,description:changed},now),false);
      assert.equal(isMerchantWebsiteReview({...current,evidence:{...current.evidence,textSample:changed}},now),false);
    }
  }
});
