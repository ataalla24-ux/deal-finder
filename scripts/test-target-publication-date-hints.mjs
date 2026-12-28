import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';
import { normalizeDealExpiry, fetchExpiryFromUrl, inspectDealUrlHealth, extractExpiryDateFromHtml, extractTargetPageDateHints, mediaMarktCampaignPeriod } from '../scraper/expiry-utils.js';
import { compactDeal, reviewLiveDealBatches } from './review-live-deals-llm.mjs';

const now = new Date('2026-12-03T22:45:00Z');
const sourceUrl = 'https://stroeck.at/neuigkeiten/newsletter-abonnentinnen/';
const savedArticle = fs.readFileSync(new URL('./fixtures/stroeck-newsletter-20261203.html', import.meta.url), 'utf8');
// The saved article fixture contains the actual byline/body. The independently
// saved run5 date hint supplies this publication metadata, without a new fetch.
const publication = '2026-11-09T12:18:35Z';
const article = savedArticle.replace('<head>', `<head><meta property="article:published_time" content="${publication}">`);
const hints = html => extractTargetPageDateHints(html, { now, sourceUrl, hostname: 'stroeck.at' });
const noValidity = result => {
  for (const key of ['targetDateSource', 'targetDateRaw', 'targetDateKind', 'targetDateEvidence', 'validOn', 'validFrom', 'validUntil']) {
    assert.ok(!result[key], `${key} must remain unknown without independent validity evidence`);
  }
};

// From the saved HTTP text of power-0aa5d59bb565. The surrounding page also
// contained a global "gültig bis 24.12.2026" which used to win over the terms.
const campaignUrl = 'https://www.mediamarkt.at/de/campaign/mymm-prozentaktion';
const offer = 'Kaufe 2 Produkte & erhalte 15% auf das günstigere!';
const terms = 'Aktion gültig für myMediaMarkt-Mitglieder vom 18.12.2026 bis 22.12.2026';
const campaignText = [
  'Verlängerter Umtausch bis 10.01.2027 Nur mit myMediaMarkt', offer,
  '\u2060\u2060 Bis 22. Dezember 2026 in deinem Markt, im Onlineshop & in der App',
  'Kaufe zwei teilnehmende Produkte mit myMediaMarkt im Markt, im Onlineshop oder in der App und du erhältst 15% Rabatt auf den günstigeren Artikel!*',
  "Du bist noch kein myMediaMarkt-Mitglied? 👉 Gleich hier registrieren und von vielen Vorteilen profitieren! Let's Go!",
  '*' + terms + ' in der MediaMarkt-App, im Ma',
].join(' ');
const campaignPage = body => '<meta property="article:published_time" content="' + publication + '">' +
  '<header>Aktion gültig bis 24.12.2026</header><main>' + body + '</main>' +
  '<footer>20% gültig bis 31.12.2026</footer>';
const campaignHints = body => extractTargetPageDateHints(campaignPage(body), { now, sourceUrl: campaignUrl });

test('MediaMarkt binds the membership period to its exact campaign ahead of site-wide dates', () => {
  const expected = { start: '2026-12-18', end: '2026-12-22', percent: 15 };
  assert.deepEqual(mediaMarktCampaignPeriod(campaignText, campaignUrl), expected);
  const result = campaignHints(campaignText.replace(offer, '<h1>' + offer.replace('&', '&amp;') + '</h1>'));
  assert.equal(result.publicationDate, '2026-11-09T12:18:35.000Z');
  assert.equal(result.targetDateEvidence, 'explicit-phrase');
  assert.equal(result.targetDateKind, 'range');
  assert.equal(result.targetDateRaw, terms);
  assert.equal(result.validFrom, expected.start);
  assert.equal(result.validUntil, expected.end);
  for (const percent of [5, 15, 20]) {
    const text = campaignText.replace('15% auf das günstigere!', '-15% auf das günstigere Produkt!').replaceAll('15%', percent + '%');
    assert.deepEqual(mediaMarktCampaignPeriod(text, campaignUrl), { ...expected, percent });
  }
});

test('MediaMarkt rejects invalid calendar days, other offers, extensions and conflicting discount or term evidence', () => {
  for (const url of [campaignUrl + '-alt', campaignUrl + '?offer=2', campaignUrl.replace('.at/', '.at.invalid/'),
    campaignUrl.replace('https:', 'http:'), campaignUrl.replace('mymm-prozentaktion', 'peaq')]) {
    assert.equal(mediaMarktCampaignPeriod(campaignText, url), null);
  }
  for (const text of [
    'Nur noch bis 27. Dezember 2026: ' + campaignText, campaignText + ' und ab 23.12.2026 fortlaufend',
    campaignText + ' im Markt, online 27.12.2026', campaignText + ' Fortgesetzt',
    campaignText.replace('Kaufe 2', 'Kaufe 3'), campaignText.replace(offer, ''), campaignText.replace(terms, ''),
    campaignText.replace('18.12.2026', '18.12.'), campaignText.replace('18.12.2026', '31.11.2026'),
    campaignText.replace('18.12.2026', '23.12.2026'), offer + ' ' + terms.replace('22.12.2026', '32.12.2026'),
    campaignText.replace('22. Dezember', '24. Dezember'), campaignText.replace('15% Rabatt', '25% Rabatt'),
    campaignText.replace('15% Rabatt', '12,5 Prozent Rabatt'), campaignText.replace('15%', '0%'),
    campaignText.replace('15%', '100%'), campaignText + ' Verlängert bis 31.12.2026',
    campaignText + ' Weitere Aktion gültig bis 27.12.2026', campaignText + ' ' + terms,
    campaignText + ' ' + offer, campaignText.replace(terms, 'x'.repeat(900) + ' ' + terms),
  ]) {
    assert.equal(mediaMarktCampaignPeriod(text, campaignUrl), null, text);
    noValidity(campaignHints(text));
  }
  noValidity(campaignHints('<div hidden>' + campaignText + '</div>'));
  noValidity(campaignHints('<h1>PEAQ zum Sonderpreis</h1><p>' + campaignText + '</p>'));
});

test('saved Ströck publication day cannot become an expiry in target evidence', () => {
  const generic = extractExpiryDateFromHtml(article, { now, hostname: 'stroeck.at' });
  assert.equal(generic.evidence, 'broad-token');
  assert.equal(generic.rawText, '9. November 2026');
  assert.equal(generic.date.toISOString().slice(0, 10), '2026-11-09', 'global extraction is unchanged');
  const result = hints(article);
  assert.equal(result.publicationDate, '2026-11-09T12:18:35.000Z');
  assert.equal(result.publicationDateSource, 'articlePublished');
  noValidity(result);
});

test('only explicit publication metadata with an exact calendar match vetoes a bare target token', () => {
  for (const tag of [
    `<meta property="og:published_time" content="${publication}">`,
    `<meta name="parsely-pub-date" content="${publication}">`,
    `<meta itemprop="datePublished" content="${publication}">`,
    `<script type="application/ld+json">{"@type":"Article","datePublished":"${publication}"}</script>`,
  ]) noValidity(hints(savedArticle.replace('<head>', '<head>' + tag)));
  for (const tag of ['', '<meta property="article:published_time" content="2026-11-08T12:00:00Z">',
    '<meta property="article:published_time" content="not-a-date">',
    '<meta property="article:modified_time" content="2026-11-09T12:18:35Z">']) {
    assert.equal(hints(savedArticle.replace('<head>', '<head>' + tag)).validUntil, '2026-11-09',
      'unrelated/absent/modified metadata is outside this narrow publication collision fix');
  }
});

test('publication timezone spelling and its UTC date do not invent an offer end', () => {
  const shifted = article.replace(publication, '2026-11-09T23:30:00-05:00');
  assert.equal(hints(shifted).publicationDate, '2026-11-10T04:30:00.000Z');
  noValidity(hints(shifted));
  noValidity(hints(shifted.replace('9. November 2026 13:18', '10. November 2026 13:18')));
});

test('real explicit end dates on publication day or another day are preserved', () => {
  for (const date of ['09.11.2026', '31.12.2026']) {
    const result = hints(article.replace('</article>', `<p>Gültig bis ${date}.</p></article>`));
    assert.equal(result.targetDateEvidence, 'explicit-phrase');
    assert.equal(result.validUntil, date === '09.11.2026' ? '2026-11-09' : '2026-12-31');
    assert.equal(result.publicationDate, '2026-11-09T12:18:35.000Z');
  }
});

test('a focused publication token cannot hide an explicit offer end in the body', () => {
  const focusedPublication = article.replace('</head>', '<meta property="og:title" content="Aktion vom 9. November 2026"></head>');
  for (const date of ['09.11.2026', '31.12.2026']) {
    const result = hints(focusedPublication.replace('</article>', `<p>Gültig bis ${date}.</p></article>`));
    assert.equal(result.targetDateEvidence, 'explicit-phrase');
    assert.equal(result.validUntil, date === '09.11.2026' ? '2026-11-09' : '2026-12-31');
    assert.match(result.targetDateRaw, /^gültig bis/);
  }
  noValidity(hints(focusedPublication.replace('</article>', '<p>Weitere Neuigkeiten: 12. November 2026.</p></article>')));
});

test('explicit body event, start and range retain their meaning after a focused publication token is rejected', () => {
  const focusedPublication = article.replace('</head>', '<meta property="og:title" content="Aktion vom 9. November 2026"></head>');
  for (const [body, expected] of [
    ['Event am 09.11.2026.', { targetDateKind: 'single', validOn: '2026-11-09', validFrom: '', validUntil: '' }],
    ['Gültig ab 09.11.2026.', { targetDateKind: 'start', validOn: '', validFrom: '2026-11-09', validUntil: '' }],
    ['Gültig bis 09.11.2026 - 12.11.2026.', { targetDateKind: 'range', validOn: '', validFrom: '2026-11-09', validUntil: '2026-11-12' }],
  ]) {
    const result = hints(focusedPublication.replace('</article>', `<p>${body}</p></article>`));
    assert.equal(result.targetDateEvidence, 'explicit-phrase');
    assert.equal(result.publicationDate, '2026-11-09T12:18:35.000Z');
    for (const [key, value] of Object.entries(expected)) assert.equal(result[key], value);
  }
});

test('genuine structured end, same-day event and date range remain available after rejecting the byline', () => {
  for (const [data, expected] of [
    [{ '@type': 'Offer', validThrough: '2026-11-09' }, { validUntil: '2026-11-09' }],
    [{ '@type': 'Offer', validThrough: '2026-12-31' }, { validUntil: '2026-12-31' }],
    [{ '@type': 'Event', startDate: '2026-11-09T18:00:00+01:00' }, { validOn: '2026-11-09' }],
    [{ '@type': 'Event', startDate: '2026-11-09', endDate: '2026-11-12' },
      { validFrom: '2026-11-09', validUntil: '2026-11-12' }],
  ]) {
    const result = hints(article.replace('</head>', `<script type="application/ld+json">${JSON.stringify(data)}</script></head>`));
    assert.equal(result.targetDateEvidence, 'structured-data');
    for (const [key, value] of Object.entries(expected)) assert.equal(result[key], value);
  }
});

test('focused event and range wording remain independent of publication metadata', () => {
  for (const [description, expected] of [
    ['Gratis Event am 9. November 2026', { validOn: '2026-11-09' }],
    ['Kaffee-Aktion von 9. bis 12. November 2026', { validFrom: '2026-11-09', validUntil: '2026-11-12' }],
  ]) {
    const result = hints(article.replace('</head>', `<meta property="og:description" content="${description}"></head>`));
    assert.equal(result.targetDateEvidence, 'focused-context');
    for (const [key, value] of Object.entries(expected)) assert.equal(result[key], value);
  }
});

test('rejecting the byline does not guess another bare date or trust malformed structured data', () => {
  for (const extra of ['<p>Weitere Neuigkeiten: 12. November 2026.</p>',
    '<script type="application/ld+json">{"@type":"Offer","validThrough":"unknown"}</script>']) {
    noValidity(hints(article.replace('</article>', extra + '</article>')));
  }
});

test('a cached expired judgment based on the old false hint is not current after date evidence changes', async () => {
  const original = { id: 'community:publication-fixture', title: 'Kaffee um1EUR bei Newsletter-Anmeldung',
    description: 'Kein öffentlich genanntes Ende.', url: sourceUrl, sourcePublishedAt: publication };
  const dates = hints(article);
  const evidence = { status: 'ok', httpStatus: 200, sourceUrl, finalUrl: sourceUrl,
    page: { title: 'Jetzt anmelden und Kaffee um1EUR genießen' }, dates: { ...dates,
      targetDateSource: 'url', targetDateRaw: '9. November2026', targetDateKind: 'end', validUntil: '2026-11-09' } };
  const old = await reviewLiveDealBatches([compactDeal(original, evidence)], { now, originals: [original],
    classify: async rows => ({ parsed: { reviews: [{ dealID: rows[0].id, duplicateDealID: '', decision: 'remove',
      reason: 'expired', confidence: .97, message: 'Fixture based on old false expiry.', suggestion: '', proposedPatch: {} }] } }) });
  assert.equal(old.stats.aiReviewedDeals, 1);
  const before = JSON.stringify(old.cache);
  const result = await reviewLiveDealBatches([compactDeal(original, { ...evidence, dates })], {
    now: new Date(+now + 60000), originals: [original], cache: old.cache, maxBatches: 0,
    classify: () => assert.fail('offline reconciliation cannot request a model') });
  assert.equal(result.stats.cachedDeals, 0);
  assert.equal(result.stats.aiReviewedDeals, 0);
  assert.equal(result.stats.deferredDeals, 1);
  assert.equal(result.stats.freshnessMet, false);
  assert.deepEqual(result.reviews, []);
  assert.equal(JSON.stringify(result.cache), before, 'historical cache is not fabricated, rekeyed or renewed');
});

test('both URL lookup paths reject redirected campaigns and unrelated deadlines without extra requests', async t => {
  const page = campaignPage(campaignText);
  let body = page, finalUrl = campaignUrl;
  const requests = t.mock.method(globalThis, 'fetch', async () => ({ status: 200, ok: true, url: finalUrl,
    redirected: finalUrl !== campaignUrl, headers: new Headers({'content-type':'text/html'}), text: async () => body }));
  assert.equal((await fetchExpiryFromUrl(campaignUrl, {now})).date.toISOString(), '2026-12-22T23:59:59.999Z');
  assert.equal((await inspectDealUrlHealth(campaignUrl, {now})).dateHints.validUntil, '2026-12-22');
  body = campaignPage('Keine konkrete Gültigkeit.');
  assert.equal(await fetchExpiryFromUrl(campaignUrl, {now}), null);
  noValidity((await inspectDealUrlHealth(campaignUrl, {now})).dateHints);
  body = page;
  finalUrl = 'https://www.mediamarkt.at/de/campaign/peaq';
  assert.equal(await fetchExpiryFromUrl(campaignUrl, {now}), null);
  noValidity((await inspectDealUrlHealth(campaignUrl, {now})).dateHints);
  assert.equal(requests.mock.callCount(), 6);
});

test('validation and the subsequent offline approval normalization retain the identical campaign range', async () => {
  const clock = new Date('2026-12-17T11:00:00Z');
  const dateHints = extractTargetPageDateHints(campaignPage(campaignText).replace(publication, '2026-12-17T06:10:00Z'),
    { now:clock, sourceUrl:campaignUrl });
  for (const expiresOriginal of ['', '2026-12-24']) {
    const input = { id:'power-test', url:campaignUrl, brand:'MediaMarkt', source:'MediaMarkt', category:'technik',
      title:'Kaufe 2 Produkte & erhalte -15% auf das günstigere Produkt', description:'Details werden ergänzt.',
      discoveredAt:'2026-12-17T06:10:00Z', expiresOriginal, expires:expiresOriginal, validUntil:expiresOriginal };
    const { deal, decision } = (await validateDealsForSlack([input], {now:clock, communityApproval:true,
      inspectDealUrlHealth:async () => ({ status:200, finalUrl:campaignUrl, dateHints, contentHints:{} })})).results[0];
    assert.equal(decision.expiryDate, '2026-12-22');
    assert.equal(deal.expiresOriginal, '18.12.2026 bis 22.12.2026');
    await normalizeDealExpiry(deal, { now:clock, allowUrlLookup:false });
    assert.equal(deal.validFrom, '2026-12-18');
    assert.equal(deal.validUntil, '2026-12-22');
    assert.equal(deal.expires, '2026-12-22T23:59:59.999Z');
    assert.equal(deal.validity.expiryDate, deal.validUntil);
  }
});

test('Hisense purchase dates take precedence over returns, financing and registration',()=>{
  const sourceUrl='https://www.mediamarkt.at/de/campaign/hisense-soundbar';
  const page='<title>Hisense Soundbar HS2100 gratis sichern | MediaMarkt</title><main>Verlängerter Umtausch bis 10.01.2027 <h1>Gratis Soundbar</h1><h2>So bekommst du deine gratis Hisense Soundbar HS2100</h2> 1. Kaufen <p>Kaufe im Aktionszeitraum vom 1.10.2026 bis 31.12.2026 einen teilnehmenden Hisense Fernseher bei einem MediaMarkt in Österreich.</p> 2. Registrieren <p>Registriere deinen Einkauf innerhalb eines Monats</p></main>';
  const hints=extractTargetPageDateHints(page,{sourceUrl,now});
  assert.equal(hints.validFrom,'2026-10-01');
  assert.equal(hints.validUntil,'2026-12-31');
  assert.equal(hints.targetDateKind,'range');
  assert.equal(hints.campaignPercent,undefined);
  assert.equal(extractExpiryDateFromHtml(page,{sourceUrl,now}).shapeText,'01.10.2026 bis 31.12.2026');
  for(const changed of [page.replace('HS2100','HS2200'),page.replace('31.12','31.11'),page.replace('1.10.2026','1.10.2027'),
    page.replace('Registriere deinen','Bestelle deinen'),page+' Aktion verlängert',page+page,page.replace('<main>','<main hidden>')]){
    assert.equal(extractExpiryDateFromHtml(changed,{sourceUrl,now}),null);
    assert.equal(extractTargetPageDateHints(changed,{sourceUrl,now}).validUntil,undefined);
  }
});
