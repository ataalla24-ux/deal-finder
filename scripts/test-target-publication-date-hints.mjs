import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { extractExpiryDateFromHtml, extractTargetPageDateHints } from '../scraper/expiry-utils.js';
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
