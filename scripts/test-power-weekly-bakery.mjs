import assert from 'node:assert/strict';
import test from 'node:test';
import { POWER_FOOD_SOURCES } from '../scraper/power-food-sources.js';
import { extractFoodOffers } from '../scraper/power-food-extraction.js';
import { verifyOfficialFoodDeal } from '../scraper/power-food-verification.js';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';

const source = POWER_FOOD_SOURCES.find(s => s.name === 'Der Mann');
const pageUrl = 'https://www.dermann.at/aktion/apfel-dinkelstreusel-2/';
const now = new Date('2026-11-23T12:00:00Z');
const name = 'Apfel-Dinkelstreusel';
const page = { '@type': 'WebPage', '@id': pageUrl, url: pageUrl, name: name + ' - Bäckerei Der Mann',
  datePublished: '2026-11-15T23:05:39+00:00' };
const text = 'Unser Apfel-Dinkelstreusel. Vom 16. bis zum 29. November erhalten Sie dieses Gebäck in allen Filialen von Montag bis Samstag, ausgenommen an Feiertage, um 26 % vergünstigt für nur 2,81 €.';
function fixture(record = page, copy = text) {
  return `<script type="application/ld+json">${JSON.stringify({ '@graph': [record] })}</script>
    <main><div class="produktbeschreibung"><h1>${name}</h1><p>${copy}</p></div></main>`;
}
const parse = (html, at = now) => extractFoodOffers(html, source, { now: at, pageUrl }).deals;

test('already-fetched product detail produces one dated, re-verifiable food offer', async () => {
  const html = fixture();
  const [row] = parse(html);
  assert.equal(row.title, 'Apfel-Dinkelstreusel für 2,81 € (−26 %)');
  assert.equal(row.description, text);
  assert.equal(row.validFrom, '2026-11-16');
  assert.equal(row.validUntil, '2026-11-29');
  assert.equal(row.evidence.locationScope, 'merchant-branches');
  assert.equal(row.evidence.locationEvidenceUrl, 'https://www.dermann.at/filiale/naschmarkt-11-14/');
  assert.equal(row.address, undefined);
  assert.equal(row.reviewRequired, true);
  const requests = [];
  const fetchPage = async url => {
    requests.push(url);
    return { status: 200, finalUrl: url, html };
  };
  const validation = await validateDealsForSlack([row], {
    now, requireVienna: true, fetchOfficialFoodPage: fetchPage,
    inspectDealUrlHealth: async () => ({ valid: true, status: 200 }),
  });
  assert.deepEqual(validation.allowedDeals.map(d => d.id), [row.id]);
  assert.deepEqual(requests, [pageUrl]);
  const changed = await verifyOfficialFoodDeal(row, { now,
    fetchPage: async () => ({ status: 200, finalUrl: pageUrl, html: html.replace('2,81', '3,50') }) });
  assert.equal(changed.ok, false);
});

test('archived promotions never revive with the current clock or another page’s year', () => {
  assert.deepEqual(parse(fixture(), new Date('2026-11-30T11:00:00Z')), []);
  assert.deepEqual(parse(fixture(), new Date('2027-11-23T11:00:00Z')), []);
  for (const metadata of [{ ...page, datePublished: null }, { ...page, url: source.url },
    { ...page, datePublished: '2026-11-03T12:00:00Z' }, { ...page, name: 'Andere Seite' }]) {
    assert.deepEqual(parse(fixture(metadata)), []);
  }
});

test('withdrawals, missing eligibility, additional conditions and conflicting ranges are held', () => {
  for (const change of [
    text.replace('Unser', 'Aktion beendet. Unser'), text.replace('in allen Filialen', 'nur in Graz'),
    text.replace('in allen Filialen', 'nicht in allen Filialen'), text.replace('16. bis', '30. bis'),
    text.replace('29. November', '31. November'), text.replace('26 % vergünstigt für nur', 'regulär für'),
  ]) assert.deepEqual(parse(fixture(page, change)), []);
  assert.deepEqual(parse(fixture().replace('</main>', '<small>Nur mit App.</small></main>')), []);
  assert.deepEqual(parse(fixture().replace('class="produktbeschreibung"', 'hidden class="produktbeschreibung"')), []);
});

test('other bakery offer formats keep their existing discovery path', () => {
  const html = '<main><div class="produktbeschreibung"><h1>Gratis Dinkelweckerl</h1><p>Gratis Dinkelweckerl in Wien. Aktion bis 29.11.2026.</p></div></main>';
  const result = extractFoodOffers(html, source, { now, pageUrl: 'https://www.dermann.at/aktion/anderes-weckerl/' });
  assert.equal(result.deals.length, 1);
  assert.equal(result.deals[0].evidence.extractionMethod, 'semantic-block');
});

test('monthly pass keeps coffee stamps together and never imports the other card’s benefit or scope', () => {
  const pageUrl = 'https://www.dermann.at/verwoehnpass/dezember-2026/';
  const now = new Date('2026-12-02T18:41:00Z');
  const html = '<main><h1>Dezember 2026</h1><p>Mit 30 Verwöhnpunkten im Dezember € 6,- Sofortrabatt.</p>'
    + '<div><h2>DerMann verwöhnt aber auch Kaffeeliebhaber</h2></div><div>'
    + '<p>Wenn Sie bei uns immer wieder gerne eine Tasse ILLY-Caffè trinken, kommen Sie mit dem Kaffee-Pass in den Genuss einer Gratis-Tasse Wiener Melange!</p>'
    + '<p>Verlangen Sie bitte bei Ihrem nächsten Besuch einen Kaffee-Pass und bei jeder Tasse Kaffee einen „Kaffeepunkt“, den Sie auf den Pass kleben. Sind 15 Kaffeepunkte aufgeklebt, verwöhnen wir Sie mit einer Gratis-Tasse Wiener Melange.</p></div></main>';
  const parse = html => extractFoodOffers(html, source, {now, pageUrl}).deals;
  const [row] = parse(html);
  assert.equal(row.title, 'Wiener Melange gratis mit 15 Kaffeepunkten');
  assert.equal(row.type, 'rabatt');
  assert.deepEqual(row.missingFields, ['Ort', 'Ablauf']);
  assert.doesNotMatch(row.description, /30|Sofortrabatt/);
  assert.equal(parse(html.replace('Dezember 2026', 'November 2026')).length, 0);
  for (const heading of ['<h1 hidden>Dezember 2026</h1>', '<div aria-hidden="true"><h1>Dezember 2026</h1></div>',
    '<h1><span style="display: none">Dezember 2026</span></h1>']) {
    assert.equal(parse(html.replace('<h1>Dezember 2026</h1>', heading)).length, 0);
  }
  assert.equal(parse(html.replace('Sind 15 Kaffeepunkte', 'Sind unbekannte Kaffeepunkte')).length, 0);
  assert.equal(parse(html.replace('</p></div></main>', ' Nur online.</p></div></main>')).length, 0);
});
