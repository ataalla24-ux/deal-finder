import test from 'node:test';
import assert from 'node:assert/strict';
import { curatedMerchantTask, extractMerchantOfferCandidates } from '../scraper/merchant-offer-discovery.js';
import { normalizeDealRecord } from '../scraper/deal-normalization-utils.js';
import { normalizeDeal } from '../scraper/slack-notify.js';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';
import { validateApprovalCandidates } from '../scraper/slack-approve.js';
import { getLeadGenerationOnlyPromotionReason } from '../scraper/promotion-quality-utils.js';

const now = new Date('2026-11-21T12:00:00.000Z');
const url = 'https://viennasweets.com/de/offers';
const page = `<main><section class="test_intro"><b class="test_eyebrow">Aktuelle Angebote</b></section>
  <section class="test_offers"><article><h2>3+1 Gratis Aktion</h2>
  <p>Handgemachte Mozartkugeln und Trüffel: 3+1 gratis auf ausgewählte Produkte.</p>
  <p>Nur solange der Vorrat reicht!</p></article><ul>
  <li><h2>Kostenlose Verkostung täglich</h2>
  <p>Entdecken Sie österreichische Süßwaren und genießen Sie kostenlose Kostproben im Geschäft.</p></li>
  </ul></section><h2>Unser Geschäft am Neuer Markt</h2></main>
  <footer><address>Neuer Markt 8a, 1010 Wien</address></footer>`;
const cards = extractMerchantOfferCandidates(page, curatedMerchantTask(url), now).map(deal => normalizeDeal(deal));
const approved = cards.map(deal => ({ ...deal, pipelineLifecycle: { manualDecision: 'approved' } }));

function servePage(t, body, finalUrl = url) {
  return t.mock.method(globalThis, 'fetch', async requested => {
    assert.equal(String(requested), url);
    const response = new Response(body, { headers: { 'content-type': 'text/html' } });
    Object.defineProperty(response, 'url', { value: finalUrl });
    return response;
  });
}

test('two offers share one request and keep their unknown end after Slack approval', async t => {
  const source = servePage(t, page + '<aside>Andere Aktion gültig bis 24.12.2026</aside>');
  assert.equal(cards.length, 2);
  assert.ok(cards.every(card => card.category === 'essen'));
  assert.equal(normalizeDealRecord({ ...cards[0], category: 'Essen & Trinken' }).category, 'essen');
  assert.equal(normalizeDealRecord({ ...cards[0], category: 'shopping', slackEditedFields: ['category'] }).category, 'shopping');
  const dispatch = await validateDealsForSlack(cards, { now });
  assert.equal(dispatch.allowedDeals.length, 2, JSON.stringify(dispatch.report));
  assert.equal(source.mock.callCount(), 1);
  const result = await validateApprovalCandidates(approved, { now, existingDeals: [], requireMap: false });
  assert.equal(result.allowedDeals.length, 2, JSON.stringify(result.report));
  assert.equal(source.mock.callCount(), 2);
  for (const row of result.allowedDeals) {
    assert.equal(row.category, 'essen');
    assert.equal(row.address, 'Neuer Markt 8a, 1010 Wien');
    assert.ok(!row.validUntil && !row.validOn);
  }
});

test('changed conditions, hidden cards, changed venue and a different final URL hold the approval', async t => {
  for (const [name, html, finalUrl, expected] of [
    ['changed', page.replace('der Vorrat reicht', 'der Vorrat reicht, nur für Clubmitglieder'), url, 1],
    ['hidden', page.replace('<article>', '<article hidden>'), url, 1],
    ['sold out', page.replace('3+1 Gratis Aktion', '3+1 Gratis Aktion ausverkauft'), url, 1],
    ['moved', page.replace('Neuer Markt 8a, 1010 Wien', 'Graz'), url, 0],
    ['redirect', page, url + '?redirected=1', 0],
  ]) {
    await t.test(name, async t => {
      servePage(t, html, finalUrl);
      const result = await validateApprovalCandidates(approved, { now, existingDeals: [], requireMap: false });
      assert.equal(result.allowedDeals.length, expected);
      assert.match(result.results.find(row => !row.decision.allowed).decision.reasons.join(' '), /nicht bestätigt/);
    });
  }
});

test('queued terms, an end date or an address cannot replace fresh card terms', async t => {
  servePage(t, page);
  for (const edit of [{ description: 'Alle Produkte gratis' }, { address: 'Anderer Standort, 1010 Wien' },
    { validUntil: '2027-12-31' }, { evidence: { ...cards[0].evidence, contentHash: 'stale' } }]) {
    const result = await validateDealsForSlack([{ ...cards[0], ...edit }], { now });
    assert.equal(result.allowedDeals.length, 0);
  }
});

// Real Dec 25 source revision: changing the wording of the independently
// free sample does not create another campaign; changing other product
// eligibility does not grandfather the old separately approved purchase.
test('Vienna Sweets revised tasting has fresh source evidence and original identity', async t => {
  const full = page.replace(
    '<li><h2>Kostenlose Verkostung täglich</h2>\n  <p>Entdecken Sie österreichische Süßwaren und genießen Sie kostenlose Kostproben im Geschäft.</p></li>',
    '<li><h2>Tägliche Gratisverkostung</h2><p>Erst probieren, dann Lieblingssüßwaren entdecken</p><p>Welche Süßwaren und Schokoladen Sie heute kostenlos probieren können, erfahren Sie direkt bei uns am Neuen Markt 8a, 1010 Wien, gegenüber der Kaisergruft. Wir haben täglich von 10:30 bis 21:00 Uhr geöffnet.</p></li>',
  );
  const revised = extractMerchantOfferCandidates(full, curatedMerchantTask(url), now)
    .find(card => card.type === 'gratis');
  assert.ok(revised);
  assert.equal(revised.id, 'merchant-web-3d5815a2569095e6efa1');
  assert.equal(revised.title, 'Kostenlose Verkostung täglich');
  assert.match(revised.description, /Welche Süßwaren und Schokoladen Sie heute kostenlos probieren können/);
  assert.equal(revised.address, 'Neuer Markt 8a, 1010 Wien');
  assert.equal(revised.validUntil, undefined);
  assert.notEqual(revised.evidence.contentHash, cards[1].evidence.contentHash);
  const old = cards[1];
  servePage(t, full);
  const result = await validateDealsForSlack([normalizeDeal(revised), old], { now });
  assert.equal(result.allowedDeals.length, 1, JSON.stringify(result.report));
  assert.equal(result.allowedDeals[0].id, revised.id);
  assert.equal(result.allowedDeals[0].evidence.contentHash, revised.evidence.contentHash);
  assert.ok(result.results[1].decision.reasons.some(reason => /nicht bestätigt/.test(reason)));
  const oldApproval = await validateApprovalCandidates([{ ...old, pipelineLifecycle: { manualDecision: 'approved' } }], { now, existingDeals: [], requireMap: false });
  assert.equal(oldApproval.allowedDeals.length, 0, 'old reviewed copy cannot silently be replaced');
  for (const [before, after] of [
    ['<li><h2>Tägliche Gratisverkostung', '<li hidden><h2>Tägliche Gratisverkostung'],
    ['heute kostenlos probieren können', 'heute um 5 € probieren können'],
    ['täglich von 10:30 bis 21:00 Uhr geöffnet.', 'täglich von 10:30 bis 21:00 Uhr geöffnet. Nur bei Kauf von vier Packungen.'],
    ['Neuer Markt 8a, 1010 Wien</address>', 'Graz, 8010</address>'],
  ]) assert.ok(!extractMerchantOfferCandidates(full.replace(before, after), curatedMerchantTask(url), now)
    .some(card => card.id === revised.id), after);
});

const teaUrl = 'https://www.teapleaseshop.com/';
const teaTiming = 'Öffnungszeiten<br>Sonntag: geschlossen<br>Montag: geschlossen<br>Dienstag - Freitag: 11 Uhr – 18 Uhr<br>Samstag: 11 Uhr - 16 Uhr<br>Jeden 1. Samstag im Monat gratis Teeverkostung<br>Reservierung unter <a href="mailto:info@teapleaseshop.com">info@teapleaseshop.com</a><br>August:<br>geschlossen';
const teaPage = '<main><div id="zeiten"><p>' + teaTiming + '</p></div></main>' +
  '<footer><div id="footerbox01"><p><strong>Adresse &amp; Telefon</strong><br>teapleaseshop<br>Hernalser Hauptstraße 54<br>1170 Wien - Austria<br>Tel.: 0676 942 67 12<br>info@teapleaseshop.com</p></div>' +
  '<div id="footerbox02"><p>' + teaTiming + '</p></div></footer>';

function serveTea(t, html = teaPage, finalUrl = teaUrl) {
  return t.mock.method(globalThis, 'fetch', async requested => {
    assert.equal(String(requested), teaUrl);
    const response = new Response(html, { headers: { 'content-type': 'text/html' } });
    Object.defineProperty(response, 'url', { value: finalUrl });
    return response;
  });
}

test('Tea Please exact recurring tasting and venue pass discovery and manual approval verification', async t => {
  const actual = extractMerchantOfferCandidates(teaPage, curatedMerchantTask(teaUrl), now);
  assert.equal(actual.length, 1);
  const [tea] = actual;
  assert.equal(tea.id, 'merchant-web-52c969106a7bb100301a');
  assert.equal(tea.address, 'Hernalser Hauptstraße 54, 1170 Wien');
  assert.equal(tea.evidence.contentHash, '2af5cdef386da37476af18c3b1163cddc3ef111971d72c63975a0400785039be');
  assert.match(tea.description, /Jeden 1\. Samstag im Monat gratis Teeverkostung Reservierung unter info@teapleaseshop\.com August: geschlossen/);
  assert.ok(!tea.validUntil && !tea.validOn && tea.evidence.offerTiming.recurring);
  // Same normally scheduled directory-homepage slot; no extra curated crawl.
  const scheduled = extractMerchantOfferCandidates(teaPage, { url: teaUrl, pageKind: 'homepage',
    merchant: { name: 'tea please', website: teaUrl, sourceUrl: 'https://www.openstreetmap.org/node/2344882606', observedAt: now.toISOString() } }, now);
  assert.equal(scheduled[0].id, tea.id);
  assert.equal(scheduled[0].evidence.contentHash, tea.evidence.contentHash);
  const source = serveTea(t);
  const review = await validateDealsForSlack([normalizeDeal(scheduled[0])], { now });
  assert.equal(review.allowedDeals.length, 1, JSON.stringify(review.report));
  const result = await validateApprovalCandidates([{ ...normalizeDeal(scheduled[0]), pipelineLifecycle: { manualDecision: 'approved' } }], { now, existingDeals: [], requireMap: false });
  assert.equal(result.allowedDeals.length, 1, JSON.stringify(result.report));
  assert.ok(!result.allowedDeals[0].validUntil && !result.allowedDeals[0].validOn);
  assert.equal(source.mock.callCount(), 2);
});

test('Tea Please holds changed terms, closed month, hidden evidence or conflicting location', async t => {
  const [tea] = extractMerchantOfferCandidates(teaPage, curatedMerchantTask(teaUrl), now);
  for (const [name, html, finalUrl] of [
    ['paid tasting', teaPage.replaceAll('gratis Teeverkostung', 'Teeverkostung um 10 €'), teaUrl],
    ['mere free booking', teaPage.replaceAll('gratis Teeverkostung', 'gratis Reservierung zur Teeverkostung'), teaUrl],
    ['missed reservation', teaPage.replaceAll('Reservierung unter', 'Auskunft unter'), teaUrl],
    ['wrong date', teaPage.replaceAll('1. Samstag', '2. Samstag'), teaUrl],
    ['outside Vienna', teaPage.replace('1170 Wien', '2500 Baden'), teaUrl],
    ['hidden hours', teaPage.replace('id="zeiten"', 'id="zeiten" hidden'), teaUrl],
    ['hidden venue', teaPage.replace('id="footerbox01"', 'id="footerbox01" class="hidden"'), teaUrl],
    ['suspended', teaPage.replace('<main>', '<main><p>Teeverkostung findet nicht statt.</p>'), teaUrl],
    ['contest', teaPage.replaceAll('gratis Teeverkostung', 'gratis Teeverkostung zu gewinnen'), teaUrl],
    ['redirected', teaPage, teaUrl + 'index.html'],
  ]) {
    await t.test(name, async t => {
      serveTea(t, html, finalUrl);
      const result = await validateApprovalCandidates([{ ...normalizeDeal(tea), pipelineLifecycle: { manualDecision: 'approved' } }], { now, existingDeals: [], requireMap: false });
      assert.equal(result.allowedDeals.length, 0, JSON.stringify(result.report));
    });
  }
  assert.equal(extractMerchantOfferCandidates(teaPage, curatedMerchantTask(teaUrl), new Date('2027-07-31T22:01:00Z')).length, 0, 'August in Vienna');
  serveTea(t);
  const expired = await validateDealsForSlack([{ ...normalizeDeal(tea), validUntil: '2026-11-20' }], { now });
  assert.equal(expired.allowedDeals.length, 0);
});

test('guardrails distinguish direct free tasting from a free reservation and self-syndication', async () => {
  assert.equal(getLeadGenerationOnlyPromotionReason('Jeden 1. Samstag gratis Teeverkostung. Reservierung unter info@example.test'), '');
  assert.match(getLeadGenerationOnlyPromotionReason('Gratis Reservierung zur Teeverkostung.'), /Buchung/);
  const own = {
    id: 'fc4g-4njcxd', brand: 'Alleewirt', ownerUsername: 'freefinder.at', title: '1+1 Schnitzel gratis',
    description: '1+1 Schnitzel beim Alleewirt in Wien, bis 31.12.2026.', originSource: 'Firecrawl Gastro #4',
    source: 'Instagram', url: 'https://www.instagram.com/reel/DhFmOpuiNeN/', category: 'essen', type: 'bogo',
    distance: 'Wien', validUntil: '2026-12-31', sourcePublishedAt: now.toISOString(),
  };
  const result = await validateDealsForSlack([own], { now, inspectDealUrlHealth: async url =>
    ({status:200, finalUrl:url, dateHints:{}, contentHints:{}}) });
  assert.equal(result.allowedDeals.length, 0);
  assert.match(result.results[0].decision.reasons.join(' '), /selbst syndizierter FreeFinder-Post/);
});
