import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { extractMerchantOfferCandidates, isMerchantWebsiteReview } from '../scraper/merchant-offer-discovery.js';
import { dailyIntake } from '../scraper/vienna-daily-intake.js';
import { runDiscovery } from './discover-vienna-merchants.mjs';

const now = new Date('2026-12-16T11:00:00Z');
const at = h => new Date(+now + h * 3600000).toISOString();
const website = 'https://test-cafe.example/';
const merchant = { id: 'node/3', name: 'Test Cafe', kind: 'cafe', website,
  sourceUrl: 'https://www.openstreetmap.org/node/3', observedAt: at(-72) };
const card = (terms = 'Mit einer Mehlspeise. Bis 24.12.2026.', title = 'Zweiter Kaffee gratis') =>
  '<article><h2>' + title + '</h2><p>' + terms + '</p></article>';
const read = (path, html) => extractMerchantOfferCandidates(html, { url: website + path, pageKind: 'homepage',
  recoveredHomepage: true, merchant: { ...merchant, website: website + path } }, now);

test('all recovered pages require a visible current benefit within a single card', () => {
  for (const path of ['', 'de/', 'speisekarte', 'aktionen', 'angebote', 'aktion']) {
    const [item] = read(path, card());
    assert.ok(item?.reviewRequired && item.evidence.recoveredHomepage && isMerchantWebsiteReview(item, now), path);
    for (const attr of ['hidden', 'inert', 'class="expired"', 'class="sold-out"', 'data-status="inactive"',
      'aria-hidden="true"', 'style="display:none"', 'style="visibility:hidden"', 'style="opacity:0"'])
      assert.deepEqual(read(path, '<section ' + attr + '>' + card() + '</section>'), [], attr);
    for (const body of [card('Ausverkauft!'), card('Diese Aktion ist bereits vorbei.'), card('Bis 01.12.2026.'),
      card('Gültig bis 31.02.2027.'), card('In Wien.', 'Pizza 14 € statt 10 €'), card('In Wien.', '110 % Rabatt auf Pizza'),
      card('Nur in Graz.'), card('In Wien.', 'Schnitzel mit Pommes um 12 €'), card('In Wien.', '1+1 Bier gratis'),
      '<p>Keine aktuellen Angebote.</p>' + card(), card('<span class="expired">Alt</span>'),
      '<article><h2>Gratis</h2></article><article><p>Kaffee mit Mehlspeise</p></article>'])
      assert.deepEqual(read(path, body), [], path + body);
    assert.equal(read(path, card('Ausverkauft!') + card()).length, 1, 'a neighboring stale card cannot supply evidence');
  }
});

test('a recovered benefit URL still requires the corresponding condition inside the selected card', () => {
  for (const [path, kind, condition] of [['app', 'app', 'Nur mit der App'], ['newsletter', 'newsletter', 'Nur für Newsletter-Abonnenten'],
    ['happy-hour', 'happy-hour', 'Nur zur Happy Hour'], ['geburtstag', 'birthday', 'Nur am Geburtstag'],
    ['lunch', 'lunch', 'Nur zum Lunch'], ['treue', 'loyalty', 'Mit der Treuekarte'],
    ['treuekarte', 'loyalty', 'Mit der Treuekarte'], ['wien/lokale/newsletter/', 'newsletter', 'Nur mit Newsletter']]) {
    assert.deepEqual(read(path, '<h1>' + condition + '</h1>' + card()), [], path);
    const [item] = read(path, card(condition + '. Bis 24.12.2026.'));
    assert.equal(item?.evidence.benefitKind, kind, path);
    assert.equal(item.validUntil, '2026-12-24');
    assert.ok(isMerchantWebsiteReview(item, now));
    assert.equal(isMerchantWebsiteReview(item, new Date('2026-12-24T23:10:00Z')), false);
  }
});

test('altered recovered evidence is ineligible for merchant review', () => {
  const [item] = read('newsletter', card('Nur mit Newsletter-Anmeldung. Bis 20.12.2026.'));
  assert.ok(isMerchantWebsiteReview(item, now));
  assert.equal(isMerchantWebsiteReview(item, new Date('2026-12-20T23:10:00Z')), false);
  for (const change of [d => d.evidence.benefitKind = '', d => d.reviewRequired = false,
    d => d.evidence.recoveredHomepage = false, d => d.evidence.discoveryPageKind = 'offer',
    d => d.evidence.contentHash = 'a'.repeat(64), d => d.description += ' Test',
    d => d.evidence.directoryLead.website = website, d => d.validUntil = '2027-02-29', d => d.validUntil = '2027-01-08']) {
    const altered = structuredClone(item);
    change(altered);
    assert.equal(isMerchantWebsiteReview(altered, now), false);
  }
  for (const text of ['Zweiter Kaffee gratis in Wien.', 'Zweiter Kaffee gratis mit Newsletter, Aktion beendet.']) {
    const altered = structuredClone(item);
    altered.evidence.textSample = altered.description = text;
    altered.evidence.contentHash = createHash('sha256').update(text).digest('hex');
    assert.equal(isMerchantWebsiteReview(altered, now), false);
  }
});

test('real daily worker checks a former offer link before ordinary Slack intake, with no extra fetch', async () => {
  const url = website + 'aktionen';
  const input = { 'reviews/vienna-merchant-directory.json': { merchants: [merchant] },
    'docs/deal-moderation.json': { blockedUrls: [] }, 'docs/instagram-merchant-registry.json': { accounts: [] } };
  const readFile = (file, fallback) => input[file] ?? fallback;
  for (const [body, expected] of [[card(), 1], [card().replace('<article>', '<article class="expired">'), 0],
    [card('Die Aktion ist vorbei.'), 0]]) {
    const urls = [];
    const ledger = { version: 1, offers: {}, websites: { [website]: { status: 'deferred', policyVersion: 2,
      checkedAt: at(-48), lastSuccessfulAt: at(-55), coverageLinkEvidence: { pageUrl: website,
        observedAt: at(-55), basis: 'same-merchant-host-response', offerUrls: [url] },
      httpStatus: 503, failureKind: 'transient-source-error', retryAt: at(-42), recoveryVersion: 1 } } };
    const daily = await runDiscovery({ now, read: readFile, save: () => assert.fail('Unexpected write'),
      wait: async () => {}, centreSources: [], daily: { ledger, checkpoint: async () => {} }, fetchPage: async target => {
        urls.push(target);
        return target.endsWith('/robots.txt') ? { url: target, status: 404, headers: {}, body: '' }
          : { url: target, status: 200, headers: { 'content-type': 'text/html' }, body: '<title>Test Cafe</title>' + body };
      } });
    assert.deepEqual(urls, [website + 'robots.txt', url]);
    assert.equal(daily.websites[url]?.recoveryProof?.kind, 'offer');
    const hits = dailyIntake({ daily, pending: [], read: readFile, now });
    assert.equal(hits.length, expected);
    if (expected) {
      assert.equal(hits[0].reviewRequired, true);
      assert.equal(hits[0].evidence.recoveredHomepage, true);
      delete daily.websites[url].homepageDeals[0].evidence.recoveredHomepage;
      assert.deepEqual(dailyIntake({ daily, pending: [], read: readFile, now }), []);
    }
  }
});
