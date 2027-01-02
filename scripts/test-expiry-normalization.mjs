import assert from 'node:assert/strict';

import {
  extractTargetPageDateHints,
  isVagueExpiry,
  normalizeDealExpiry,
  parseExpiryDetails,
  parseExpiryShape,
} from '../scraper/expiry-utils.js';
import { sanitizeExpiryText } from '../scraper/deal-normalization-utils.js';
import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';

const now = new Date('2026-06-27T12:00:00.000Z');

assert.equal(isVagueExpiry('2026-05-08T23:59:59.999Z'), false, 'ISO expiry must stay concrete');
assert.equal(isVagueExpiry('Kurzfristig / siehe TikTok'), true, 'vague TikTok expiry stays vague');
assert.equal(isVagueExpiry('Ganztägig'), true, 'all-day schedule text is not a concrete expiry');
assert.equal(
  isVagueExpiry('Freitag, 18. September 2026, ab 18:00 Uhr. Genießt den Abend.'),
  false,
  'part-of-day prose must not hide an explicit calendar date',
);
assert.equal(isVagueExpiry('Gutschein-abhängig'), true, 'voucher-dependent text is not a concrete expiry');
assert.equal(sanitizeExpiryText('Lieferzeiten'), '', 'delivery hours are not an expiry');
assert.equal(sanitizeExpiryText('Kurzfristig / siehe TikTok'), '', 'vague social hint is not an expiry');

const iso = parseExpiryDetails('2026-05-08T23:59:59.999Z', { now });
assert.equal(iso?.date.toISOString(), '2026-05-08T23:59:59.999Z', 'ISO datetime parses as day expiry');

const singleDay = parseExpiryDetails('Am 29.06', { now });
assert.equal(singleDay?.date.toISOString(), '2026-06-29T23:59:59.999Z', 'German single-day prefix parses');

for (const raw of ['4.9.2026', '04.09.2026', '4/9/2026']) {
  assert.equal(
    parseExpiryDetails(raw, { now })?.date.toISOString(),
    '2026-09-04T23:59:59.999Z',
    `${raw} must use de-AT day/month order`
  );
}
assert.equal(parseExpiryDetails('21.30-01h', { now }), null, 'a party time range must never become a calendar date');
assert.equal(parseExpiryDetails('31.02.2026', { now }), null, 'invalid calendar dates must not roll into another month');
assert.equal(
  parseExpiryDetails('Sunday, 30th August', { now })?.date.toISOString(),
  '2026-08-30T23:59:59.999Z',
  'English ordinal dates must be retained for future events',
);
assert.equal(
  parseExpiryDetails('19 сентября | 17:00', { now })?.date.toISOString(),
  '2026-09-19T23:59:59.999Z',
  'Russian Vienna event dates must not fall back to a short review TTL',
);
assert.equal(
  parseExpiryDetails('2026.09.19', { now })?.date.toISOString(),
  '2026-09-19T23:59:59.999Z',
  'year-first dotted dates must not be misread as a day/month substring'
);
assert.equal(
  parseExpiryShape('4.9.2026', { now, contextText: 'Am 4. September findet das 6. Straßenfest statt.' }).validOn,
  '2026-09-04'
);
assert.equal(
  parseExpiryShape('EVENT-INFOS: Freitag, 18. September 2026, Einlass ab 18:00 Uhr', { now }).validOn,
  '2026-09-18',
  'an event clock time must not turn its explicit date into a start-only window',
);
const yoriFullCaption = 'K-Chicken Challenge: Wer die meisten Teller stapelt, gewinnt den Hauptpreis. EVENT-INFOS: Freitag, 18. September 2026, Einlass ab 18:00 Uhr. Genießt den Abend in 1060 Wien.';
assert.equal(
  parseExpiryShape(yoriFullCaption, { now }).validOn,
  '2026-09-18',
  'an explicit event date must survive later evening prose in a full caption',
);
const bilingualFullCaption = '19 сентября | 17:00, 1220 Wien. Ich lade Sie herzlich ein. Freuen Sie sich auf einen ganz besonderen Abend. Die Teilnahme ist kostenlos.';
assert.equal(
  parseExpiryShape(bilingualFullCaption, { now }).validOn,
  '2026-09-19',
  'the same bilingual calendar date must collapse to one event day despite German part-of-day prose',
);

const nescafeStart = 'ab 06.11.2026 ab 09:00 Uhr';
const nescafeDescription = 'Kaufe zwei NESCAFÉ Espresso Concentrate und reiche den Kassenbon in der marktguru-App ein. '
  + 'Du bekommst den Preis des günstigeren Produkts nach Abzug aller Rabatte zurück. Bis zu drei Einlösungen pro Person, mit jeweils einer Rechnung. '
  + 'Der ganze Kassenbon muss vollständig und scharf lesbar sein. Gefaltete Bons und Rechnungsduplikate werden abgelehnt. '
  + 'Die Aktion gilt bei Käufen in Österreich. Erhältlich ist das Produkt bei Billa, Billa Plus, Interspar und Eurospar, je nach Filiale. '
  + 'Onlinekäufe sind mit österreichischer Lieferadresse möglich. Amazon, die Onlineshops von dm und Bipa, Zooplus und Zooroyal sind auch bei Click & Collect oder Expressabholung ausgeschlossen. '
  + 'Das Produkt muss auf dem Beleg richtig bezeichnet sein. Die Aktion gilt, solange Vorrat und Aktionsbudget reichen. '
  + 'Einlösungen zählen nicht für andere NESCAFÉ-Aktionen.';
const nescafeNow = new Date('2026-11-20T10:00:00Z');
const startShape = parseExpiryShape(nescafeStart, { now: nescafeNow, contextText: nescafeDescription });
assert.equal(startShape.kind, 'start', 'a quantity limit in the recovered conditions cannot turn an explicit start date into an end');
assert.equal(startShape.validFrom, '2026-11-06');
assert.equal(startShape.validUntil, undefined);
const nescafe = {
  id: 'fc4g-w3wqsu', title: '1+1 gratis beim Kauf von zwei NESCAFÉ Espresso Concentrate',
  description: nescafeDescription, expires: '', expiryKind: 'end', validUntil: '2026-11-06',
  expiresOriginal: nescafeStart, expiryDisplayText: nescafeStart,
};
await normalizeDealExpiry(nescafe, { now: nescafeNow, allowUrlLookup: false });
assert.equal(nescafe.expiryKind, 'start', 'the normal entry point repairs the already published false end');
assert.equal(nescafe.validFrom, '2026-11-06');
assert.ok(!nescafe.validUntil && !nescafe.validOn && !nescafe.expires);
assert.equal(nescafe.description, nescafeDescription);
const repairedNescafe = structuredClone(nescafe);
await normalizeDealExpiry(nescafe, { now: nescafeNow, allowUrlLookup: false });
assert.deepEqual(nescafe, repairedNescafe, 'repeated live normalization keeps the same open period');
for (const protection of [
  { validUntil: '2026-11-30', expires: '2026-11-30T23:59:59.999Z' },
  { validUntil: '2026-11-06', expiresSource: 'manual' },
  { validUntil: '2026-11-06', slackFormEditTs: '123', slackEditedFields: ['validUntil'] },
]) {
  const protectedPeriod = { ...repairedNescafe, ...protection };
  await normalizeDealExpiry(protectedPeriod, { now: nescafeNow, allowUrlLookup: false });
  assert.equal(protectedPeriod.validUntil, protection.validUntil, 'independent and reviewed periods survive the repair');
}
assert.equal(parseExpiryShape('ab 06.11.2026 bis 30.11.2026', {
  now: nescafeNow, contextText: nescafeDescription,
}).validUntil, '2026-11-30', 'a real end in the date literal remains an end');
assert.equal(parseExpiryShape('30.11.2026', {
  now: nescafeNow, contextText: 'Einlösbar bis 30.11.2026.',
}).kind, 'end', 'context still clarifies a date with no explicit start marker');

const broadPageDate = extractTargetPageDateHints(`
  <html><head><meta property="og:title" content="1+1 jeden Mittwoch"></head>
  <body><footer>Zuletzt aktualisiert am 3. Juli 2026</footer></body></html>
`, { now });
assert.equal(broadPageDate.targetDateEvidence, 'broad-token');

const explicitPageEnd = extractTargetPageDateHints(`
  <html><head>
    <meta property="og:title" content="20% Kaffee-Rabatt">
    <meta property="og:description" content="Gültig bis 30.9.2026">
  </head><body></body></html>
`, { now });
assert.equal(explicitPageEnd.targetDateEvidence, 'explicit-phrase');
assert.equal(explicitPageEnd.validUntil, '2026-09-30');

const joeUpdatedPage = extractTargetPageDateHints(`
  <meta property="og:title" content="jö Rabattsammler">
  <meta property="og:description" content="Das Angebot ist gültig bis für dich weiter. Aktualisiert am 07.07.2026 und online verfügbar.">
`, { now });
assert.notEqual(joeUpdatedPage.targetDateEvidence, 'explicit-phrase');

const joeTravelPage = extractTargetPageDateHints(`
  <meta property="og:title" content="jö Reisen">
  <meta property="og:description" content="Gültig bis auf Widerruf. Reisezeitraum: 12.4. bis 20.4.">
`, { now });
assert.notEqual(joeTravelPage.targetDateEvidence, 'explicit-phrase');

const dealWithConcreteExpiry = await normalizeDealExpiry({
  title: 'Gratis Pizza',
  expires: '2026-06-29T23:59:59.999Z',
  expiresOriginal: 'Kurzfristig / siehe TikTok',
}, { now, allowUrlLookup: false });
assert.equal(dealWithConcreteExpiry.expires, '2026-06-29T23:59:59.999Z');
assert.equal(dealWithConcreteExpiry.expiresPrecision, 'day');

const urlDerivedDeal = await normalizeDealExpiry({
  title: 'Probeangebot',
  expires: '2026-09-30T23:59:59.999Z',
  expiresOriginal: 'Ganztägig',
  expiresSource: 'url',
  expiresDetectedFromUrl: true,
}, { now, allowUrlLookup: false });
assert.equal(urlDerivedDeal.expiresSource, 'url');
assert.equal(urlDerivedDeal.expiresDetectedFromUrl, true);
assert.equal(urlDerivedDeal.validUntil, '2026-09-30');

const conflictingTextExpiry = await normalizeDealExpiry({
  title: 'Marsch für Jesus',
  expires: '2027-07-09T23:59:59.999Z',
  expiresOriginal: '2026.09.19',
  expiresSource: 'text',
  validUntil: '2027-07-09',
}, { now, allowUrlLookup: false });
assert.equal(conflictingTextExpiry.expires, '2026-09-19T23:59:59.999Z');
assert.equal(conflictingTextExpiry.validUntil, '2026-09-19');

const vagueSocialDeal = await normalizeDealExpiry({
  title: 'TikTok Deal',
  expiresOriginal: 'Kurzfristig / siehe TikTok',
}, { now, allowUrlLookup: false });
assert.equal(vagueSocialDeal.expires, '');
assert.equal(vagueSocialDeal.expiresPrecision, '');

const repairedSocialDate = await normalizeDealExpiry({
  title: 'Gratis Pizza bei Pizzeria Pozzuoli 3',
  expires: '29.6.2001',
  pubDate: '2026-06-24T10:42:26.000Z',
}, { now, allowUrlLookup: false });
assert.equal(repairedSocialDate.expires, '2026-06-29T23:59:59.999Z');
assert.equal(repairedSocialDate.expiresOriginal, '29.06.2026');
assert.equal(repairedSocialDate.validUntil, '2026-06-29');

async function validateExpiryRow(overrides, dateHints = {}, at = now) {
  const result = await validateDealsForSlack([{
    id: 'expiry-regression',
    brand: 'Wien Test Cafe',
    title: '50% Rabatt auf Kaffee',
    description: '50% Rabatt auf Kaffee in 1070 Wien.',
    url: 'https://example.com/expiry-regression',
    source: 'Official',
    distance: '1070 Wien',
    ...overrides,
  }], {
    now: at,
    concurrency: 1,
    inspectDealUrlHealth: async (url) => ({
      status: 200,
      finalUrl: url,
      dateHints,
      contentHints: {},
    }),
  });
  return result.results[0];
}

async function validateExpiryCandidate(overrides) {
  return (await validateExpiryRow(overrides)).decision;
}

for (const [literal, end, expires] of [
  ['31.12.2026, 17:00 Uhr', '2026-12-31', '2026-12-31T16:00:00.000Z'],
  ['31.12.2026, 14:00 bis 01.01.2027, 02:00 Uhr', '2027-01-01', '2027-01-01T01:00:00.000Z'],
  ['21.07.2026, 00:01 bis 21.07.2026, 00:30 Uhr', '2026-07-21', '2026-07-20T22:30:00.000Z'],
]) {
  assert.equal(parseExpiryDetails(literal, { now }).precision, 'minute');
  const { deal, decision } = await validateExpiryRow({
    expiresOriginal: literal, expiresPrecision: 'day',
    slackEditedAt: now.toISOString(), slackEditedFields: ['expiresOriginal'],
  });
  assert.equal(decision.allowed, true, literal);
  const checkClock = row => assert.deepEqual([row.validUntil, row.expires, row.expiresPrecision],
    [end, expires, 'minute'], literal);
  checkClock(deal);
  await normalizeDealExpiry(deal, { now, allowUrlLookup: false });
  checkClock(deal);
  for (const replay of [{ expiresOriginal: literal }, { expiryDisplayText: literal }]) {
    for (let pass = 0; pass < 2; pass++) checkClock(await normalizeDealExpiry(replay, { now }));
  }
  assert.equal((await validateExpiryRow(deal, {}, new Date(Date.parse(expires) - 1))).decision.allowed, true);
  assert.equal((await validateExpiryRow(deal, {}, new Date(expires))).decision.allowed, false);
}

for (const invalid of ['28.03.2027, 02:30 Uhr', '31.10.2027, 02:30 Uhr']) {
  assert.equal(parseExpiryDetails(invalid, { now }), null, 'nonexistent or ambiguous Vienna clock');
}

for (const literal of ['31.12.2026 bis 01.01.2027', '2027-01-03T12:00:00.000Z',
  '2026-12-31T16:00:00.000Z', '2026-12-31T23:59:59.999Z']) {
  assert.equal(parseExpiryDetails(literal, { now }).precision, 'day', literal);
  const row = await normalizeDealExpiry({ expiresOriginal: literal }, { now, allowUrlLookup: false });
  assert.equal(row.expiresPrecision, 'day', literal);
}

const superseded = await validateExpiryRow({
  expiresOriginal: '31.12.2026, 14:00 bis 31.12.2026, 17:00 Uhr',
  expires: '2026-12-31T16:00:00.000Z', expiresPrecision: 'minute', validUntil: '2026-12-31',
}, { targetDateEvidence: 'explicit-phrase', targetDateRaw: 'Gültig bis 01.01.2027', validUntil: '2027-01-01' });
assert.equal(superseded.deal.expires, '2027-01-01');
assert.equal(superseded.deal.expiresPrecision, 'day', 'a replacement date cannot inherit the old clock');

const expiredIsoTimestamp = await validateExpiryCandidate({
  validUntil: '2026-06-26T23:59:59.999Z',
  expiryKind: 'end',
  dateConfidence: 'high',
});
assert.equal(expiredIsoTimestamp.allowed, false, 'an expired ISO validUntil timestamp must be blocked');
assert.match(expiredIsoTimestamp.reasons.join(' | '), /abgelaufen \(2026-06-26T23:59:59\.999Z\)/);

const explicitExpiryBeforeReviewTtl = await validateExpiryCandidate({
  expires: '2026-06-26',
  expiresSource: 'content-date',
  validUntil: '2026-06-29',
  expirySource: 'short-review-ttl',
  expiryKind: 'review-ttl',
  dateConfidence: 'low',
});
assert.equal(explicitExpiryBeforeReviewTtl.allowed, false, 'an expired explicit deal.expires must beat a synthetic review TTL');
assert.equal(explicitExpiryBeforeReviewTtl.expirySource, 'deal.expires');
assert.match(explicitExpiryBeforeReviewTtl.reasons.join(' | '), /abgelaufen \(2026-06-26\)/);

console.log('Expiry normalization regression tests passed.');

{
  const clock = new Date('2026-12-27T13:00:00Z');
  const parse = literal => normalizeDealExpiry({title:'Kaffee gratis', expires:literal, expiresOriginal:literal},
    {now:clock, allowUrlLookup:false});
  for (const month of ['Jänner','Jaenner','Januar','January']) {
    const deal=await parse('ab 2. '+month+' 2027');
    assert.equal(deal.expiryKind,'start');
    assert.equal(deal.validFrom,'2027-01-02');
    assert.ok(!deal.validUntil && !deal.expires);
    assert.equal((await parse('am 2. '+month+' 2027')).validOn,'2027-01-02');
    const window=await parse(month+' 2027');
    assert.equal(window.validFrom,'2027-01-01');
    assert.equal(window.validUntil,'2027-01-31');
  }
  for(const text of ['27.12.–06.01.', '27.12. bis 06.01.', '27.12. bis 06.01.2027','ab 27.12. bis 06.01.',
    '27.12.2026 bis 06.01.2027', '27/12/26 - 06/01/27','27. bis 06.01.', '27.12 bis 06.01',
    '27. Dezember bis 6. Jänner 2027', '27.12.2026—06.01.2027','27. bis 6. Jänner 2027']) {
    const deal=await parse(text);
    assert.deepEqual([deal.validFrom,deal.validUntil,deal.expires],['2026-12-27','2027-01-06','2027-01-06T23:59:59.999Z'],text);
  }
  for(const text of ['31.02.2027 - 14.03.2027','02.01.2027 - 01.01.2027','01.02. bis 31.02.',
    '31. Februar 2027', '31. Februar 2027 bis 15. März 2027','29.–31. Februar 2027']) {
    const deal=await parse(text);
    assert.equal(parseExpiryDetails(text,{now:clock}),null);
    assert.equal(deal.expiryKind,'unknown',text);
    assert.ok(!deal.validFrom&&!deal.validUntil&&!deal.expires);
  }
}
