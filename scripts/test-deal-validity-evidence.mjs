import assert from 'node:assert/strict';

import { validateDealsForSlack } from '../scraper/deal-validity-agent.js';
import { extractTargetPageDateHints } from '../scraper/expiry-utils.js';
import { enrichDealWithInstagramGraphEvidence } from '../scraper/instagram-graph-evidence.js';

const couponNow = new Date('2026-11-07T12:00:00Z');
for (const [slug, brand, endLabel, validUntil, updatedAt] of [
  ['mcdonalds', "McDonald's", '15. November 2026', '2026-11-15', '2026-10-27T10:00:18Z'],
  ['burger-king', 'Burger King', '6. Dezember 2026', '2026-12-06', '2026-11-03T10:00:40Z'],
]) {
  const url = `https://www.sparhamster.at/${slug}-gutscheine-oesterreich/`;
  const old = '2016-09-12T20:15:48Z';
  const html = `<meta property="article:published_time" content="${old}">
    <main><h1>${brand} Gutscheine Österreich – bis ${endLabel}</h1>
    <div class="sh-deal-detail-post-meta__modified">
    <time class="sh-deal-detail-post-meta__time" datetime="${updatedAt}">Aktualisiert</time>
    </div><time datetime="2026-11-07T11:59:59Z">Kommentar</time></main>`;
  const hints = extractTargetPageDateHints(html, { sourceUrl: url, now: couponNow });
  assert.equal(hints.publicationDate, new Date(old).toISOString());
  assert.deepEqual(hints.couponRound, { updatedAt: new Date(updatedAt).toISOString(), validUntil });
  assert.equal(extractTargetPageDateHints(html, { sourceUrl: 'https://example.com', now: couponNow }).couponRound, undefined);
  assert.equal(extractTargetPageDateHints(html.replace(updatedAt, '2026-11-08T08:00:00Z'),
    { sourceUrl: url, now: couponNow }).couponRound, undefined);
  assert.equal(extractTargetPageDateHints(html.replace('__modified', '__published'),
    { sourceUrl: url, now: couponNow }).couponRound, undefined);

  const deal = { id: slug, brand, url, title: 'App-Coupons: Cheeseburger 1+1 gratis',
    description: 'Zweiter Cheeseburger gratis mit Coupon in der App bei teilnehmenden Filialen in Wien.',
    category: 'essen', type: 'bogo', source: 'Slack Digest', originSource: 'Firecrawl Gastro #2',
    distance: 'Teilnehmende Filialen in Wien', pubDate: old, sourcePublishedAt: old,
    sourcePublishedAtSource: 'url.publicationDate', validUntil, expiryKind: 'end' };
  const validateRound = async (candidate, dateHints = hints, finalUrl = url, now = couponNow) =>
    (await validateDealsForSlack([candidate], {
      now, inspectDealUrlHealth: async () => ({status: 200, finalUrl, dateHints, contentHints: {}}),
    })).results[0];

  const accepted = await validateRound(deal);
  assert.equal(accepted.decision.allowed, true, accepted.decision.reasons.join('; '));
  assert.equal(accepted.decision.sourceDateSource, 'url.couponRoundUpdatedAt');
  assert.equal(accepted.deal.sourcePublishedAt, old);
  const mismatch = await validateRound({...deal, validUntil: '2026-11-12'});
  assert.equal(mismatch.decision.allowed, false);
  assert.match(mismatch.decision.reasons.join(' '), /passt nicht zur aktuellen Couponrunde/);
  assert.equal((await validateRound(deal, hints, 'https://example.com')).decision.allowed, false);
  assert.equal((await validateRound(deal, hints, url, new Date('2026-12-07T12:00:00Z'))).decision.allowed, false);
}

const now = new Date('2026-07-17T12:00:00.000Z');

const baseSocialDeal = {
  id: 'instagram-validity-evidence',
  brand: 'Test Cafe',
  title: 'Zweiter Kaffee gratis',
  description: 'Zweiter Kaffee kostenlos während der laufenden Aktion.',
  category: 'kaffee',
  type: 'gratis',
  source: 'Instagram',
  originSource: 'instagram-test',
  url: 'https://www.instagram.com/p/VALIDITY_EVIDENCE/',
  distance: 'Wien',
  expires: '2026-07-31',
};

const inspectDealUrlHealth = async (url) => ({
  status: 200,
  finalUrl: url,
  dateHints: {},
  contentHints: {},
});

async function validate(deal, extraOptions = {}) {
  const result = await validateDealsForSlack([deal], {
    now,
    maxAgeDays: 7,
    concurrency: 1,
    inspectDealUrlHealth,
    ...extraOptions,
  });
  return result.results[0];
}

const discoveryOnly = await validate({
  ...baseSocialDeal,
  discoveredAt: '2026-07-17T11:00:00.000Z',
});
assert.equal(discoveryOnly.decision.allowed, false);
assert.match(discoveryOnly.decision.reasons.join(' '), /kein echtes Social-Post-Datum/);
assert.match(discoveryOnly.decision.reasons.join(' '), /nicht eindeutig in Wien/);

const graphTagKey = 'instagram:VALIDITY_EVIDENCE';
const graphTagPost = {
  postKey: graphTagKey,
  url: 'https://www.instagram.com/reel/VALIDITY_EVIDENCE/',
  caption: 'Der zweite Kaffee ist gratis. #Wien',
  mediaId: '17900000000000001',
  sourcePublishedAt: '2026-07-16T08:00:00.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp',
  verifiedAt: '2026-07-17T11:00:00.000Z',
};
const originalTagIndex = new Map([[graphTagKey, graphTagPost]]);
const originalTagDeal = enrichDealWithInstagramGraphEvidence(baseSocialDeal, originalTagIndex, { now }).deal;
const exactGraphTag = await validate(originalTagDeal, { graphEvidence: originalTagIndex });
assert.equal(exactGraphTag.decision.allowed, true, exactGraphTag.decision.reasons.join(' '));
assert.equal(exactGraphTag.deal.address || '', '');
const graphTagCollectorDeal = enrichDealWithInstagramGraphEvidence({
  ...baseSocialDeal,
  city: 'Wien',
  location: 'Wien',
  caption: graphTagPost.caption,
  description: graphTagPost.caption,
  viennaVerified: false,
  viennaEvidence: { verified: true, source: 'instagram-caption-hashtag', detail: '#wien', scope: 'city' },
}, originalTagIndex, { now }).deal;
assert.equal(graphTagCollectorDeal.viennaEvidence.source, 'instagram-caption-hashtag');
assert.equal(graphTagCollectorDeal.viennaVerified, false);
assert.equal((await validate(graphTagCollectorDeal, { graphEvidence: originalTagIndex })).decision.allowed, true);
for (const description of [
  graphTagPost.caption,
  'Zweiter Kaffee gratis. #wien.food',
  'Zweiter Kaffee gratis. Siehe https://example.com/aktionen/wien',
]) {
  const result = await validate({ ...graphTagCollectorDeal, description });
  assert.match(result.decision.reasons.join(' '), /nicht eindeutig in Wien/,
    'a caption-tag record needs a matched Graph original when its only signal is a tag or link');
}
assert.equal((await validate({ ...graphTagCollectorDeal, description: 'Zweiter Kaffee gratis in Wien. #wien' })).decision.allowed, true);
assert.equal((await validate({ ...graphTagCollectorDeal, address: 'Neubaugasse 12, 1070 Wien' })).decision.allowed, true);
assert.match((await validate(originalTagDeal)).decision.reasons.join(' '), /nicht eindeutig in Wien/,
  'serialized Graph flags and text alone do not prove a current exact lookup');
for (const original of [
  { ...graphTagPost, url: 'https://www.instagram.com/p/OTHERPOST/' },
  { ...graphTagPost, verifiedAt: '2026-07-15T08:00:00.000Z' },
  { ...graphTagPost, verifiedAt: '2026-07-18T08:00:00.000Z' },
  { ...graphTagPost, caption: 'Zweiter Kaffee gratis. https://example.com/?q=#wien' },
  { ...graphTagPost, caption: 'Zweiter Kaffee gratis. #wienfood' },
  { ...graphTagPost, caption: 'Nur in Graz: zweiter Kaffee gratis. #wien' },
  { ...graphTagPost, caption: 'Nicht in Wien verfügbar. Zweiter Kaffee gratis. #wien' },
  { ...graphTagPost, caption: 'Wien ist ausgenommen. Zweiter Kaffee gratis. #wien' },
  ...['Repost', 'Regram', 'Throwback', 'Rückblick', 'Rueckblick'].map(label => ({
    ...graphTagPost, isRepost: false, caption: `${label}: zweiter Kaffee gratis. #wien`,
  })),
  { ...graphTagPost, isRepost: true },
]) {
  const result = await validate(originalTagDeal, { graphEvidence: new Map([[graphTagKey, original]]) });
  assert.match(result.decision.reasons.join(' '), /nicht eindeutig in Wien/);
}

const urlInspectionDateOnly = await validate({
  ...baseSocialDeal,
  title: 'Zweiter Kaffee gratis in Wien',
  discoveredAt: '2026-07-17T11:00:00.000Z',
}, {
  inspectDealUrlHealth: async (url) => ({
    status: 200,
    finalUrl: url,
    dateHints: { publicationDate: '2026-07-17T10:00:00.000Z' },
    contentHints: {},
  }),
});
assert.equal(urlInspectionDateOnly.decision.allowed, false);
assert.match(urlInspectionDateOnly.decision.reasons.join(' '), /kein echtes Social-Post-Datum/);

const unmarkedPubDate = await validate({
  ...baseSocialDeal,
  title: 'Zweiter Kaffee gratis in Wien',
  pubDate: '2026-07-17T11:00:00.000Z',
});
assert.equal(unmarkedPubDate.decision.allowed, false);
assert.match(unmarkedPubDate.decision.reasons.join(' '), /kein echtes Social-Post-Datum/);

const syntheticCrawlerDate = await validate({
  ...baseSocialDeal,
  title: 'Zweiter Kaffee gratis in Wien',
  pubDate: '2026-07-17T11:00:00.000Z',
  pubDateSource: 'firecrawlAgentRun',
  discoveredAt: '2026-07-17T11:00:00.000Z',
});
assert.equal(syntheticCrawlerDate.decision.allowed, false);
assert.match(syntheticCrawlerDate.decision.reasons.join(' '), /kein echtes Social-Post-Datum/);
assert.equal(syntheticCrawlerDate.decision.sourceDate, '');

const copiedCrawlerDate = await validate({
  ...baseSocialDeal,
  title: 'Zweiter Kaffee gratis in Wien',
  sourcePublishedAt: '2026-07-17T11:00:00.000Z',
  sourcePublishedAtSource: 'firecrawlAgentRun',
  pubDate: '2026-07-17T11:00:00.000Z',
  pubDateSource: 'firecrawlAgentRun',
});
assert.equal(copiedCrawlerDate.decision.allowed, false);
assert.match(copiedCrawlerDate.decision.reasons.join(' '), /kein echtes Social-Post-Datum/);

const trustedButSyntheticVienna = await validate({
  ...baseSocialDeal,
  sourcePublishedAt: '2026-07-16T11:00:00.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp',
});
assert.equal(trustedButSyntheticVienna.decision.allowed, false);
assert.match(trustedButSyntheticVienna.decision.reasons.join(' '), /nicht eindeutig in Wien/);

const titleEvidence = await validate({
  ...baseSocialDeal,
  title: 'Zweiter Kaffee gratis in Wien',
  description: 'Zweiter Kaffee gratis in Wien.',
  sourcePublishedAt: '2026-07-16T11:00:00.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp',
});
assert.equal(titleEvidence.decision.allowed, true);
assert.equal(titleEvidence.decision.sourceDate, '2026-07-16T11:00:00.000Z');

const freeBookingOnly = await validate({
  ...baseSocialDeal,
  brand: 'HCI Kitchen',
  title: 'Come experience it for yourself, book with us for FREE!',
  description: 'Healthy cooking tips, delicious food and the Saladmaster experience in 1020 Wien. Contact us and book with us for FREE!',
  sourcePublishedAt: '2026-07-16T11:00:00.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp',
});
assert.equal(freeBookingOnly.decision.allowed, false);
assert.match(freeBookingOnly.decision.reasons.join(' '), /kostenlose Buchung\/Kontaktaufnahme/);

const bookableFreeClass = await validate({
  ...baseSocialDeal,
  title: 'Kostenloser Tanzkurs in Wien',
  description: 'Book your FREE dance class in 1110 Wien. Anmeldung erforderlich.',
  sourcePublishedAt: '2026-07-16T11:00:00.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp',
});
assert.equal(bookableFreeClass.decision.allowed, true);

const editorialRoundup = await validate({
  ...baseSocialDeal,
  brand: 'Wien Tipps',
  title: 'September in Wien: 8 Ideen - Teil 2',
  description: 'Viele weitere Events findest du auf meinem Blog. Musicalfest am 19. September gratis. Vienna Coffee Festival von 11. bis 13. September. Tag des Sports am 26. September gratis.',
  sourcePublishedAt: '2026-07-16T11:00:00.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp',
});
assert.equal(editorialRoundup.decision.allowed, false);
assert.match(editorialRoundup.decision.reasons.join(' '), /Mehrfach-Roundup/);

const hardSocialAgeClamp = await validate({
  ...baseSocialDeal,
  title: 'Zweiter Kaffee gratis in Wien',
  description: 'Zweiter Kaffee gratis in Wien, gültig bis Ende Juli.',
  sourcePublishedAt: '2026-07-01T11:00:00.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp',
  validUntil: '2026-07-31',
  expirySource: 'instagram-post-caption',
}, { maxAgeDays: 45 });
assert.equal(hardSocialAgeClamp.decision.allowed, false, 'configuration cannot extend social-post age beyond seven days');
assert.match(hardSocialAgeClamp.decision.reasons.join(' '), /älter als 7 Tage/);

const handleOnlyVienna = await validate({
  ...baseSocialDeal,
  brand: 'vienna.coffee',
  title: 'vienna.coffee: 20 % Rabatt auf Pizza',
  description: 'Heute 20 % Rabatt auf Pizza.',
  sourcePublishedAt: '2026-07-16T11:00:00.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp',
});
assert.equal(handleOnlyVienna.decision.allowed, false, 'a Vienna-like merchant handle/title is not offer-location evidence');
assert.match(handleOnlyVienna.decision.reasons.join(' '), /nicht eindeutig in Wien/);

const postcodeEvidence = await validate({
  ...baseSocialDeal,
  description: 'Nur in unserer Filiale in 1070, solange der Vorrat reicht.',
  postTimestamp: '2026-07-16T10:00:00.000Z',
});
assert.equal(postcodeEvidence.decision.allowed, true);

const metaEvidence = await validate({
  ...baseSocialDeal,
  sourcePublishedAt: '2026-07-16T09:00:00.000Z',
  sourcePublishedAtSource: 'meta-business-discovery-timestamp',
  viennaEvidence: {
    verified: true,
    source: 'meta-target-location',
    detail: 'Vienna, Austria',
  },
});
assert.equal(metaEvidence.decision.allowed, true);

const apifyEvidence = await validate({
  ...baseSocialDeal,
  sourcePublishedAt: '2026-07-16T08:00:00.000Z',
  sourcePublishedAtSource: 'apify-post-timestamp',
  viennaEvidence: {
    verified: true,
    source: 'apify-location',
    detail: 'Neubaugasse 12, 1070 Wien',
  },
});
assert.equal(apifyEvidence.decision.allowed, true);

const apifyStructuredFields = await validate({
  ...baseSocialDeal,
  postTimestamp: '2026-07-16T07:00:00.000Z',
  locationVerified: true,
  city: 'Wien',
});
assert.equal(apifyStructuredFields.decision.allowed, true);

const strongerFutureExpiry = await validate({
  ...baseSocialDeal,
  sourcePublishedAt: '2026-07-16T08:00:00.000Z',
  sourcePublishedAtSource: 'apify-post-timestamp',
  viennaEvidence: {
    verified: true,
    source: 'apify-location',
    detail: 'Neubaugasse 12, 1070 Wien',
  },
  expires: '2026-07-10',
  expiresSource: 'weak-import',
  validUntil: '2026-07-31',
  expirySource: 'apify-post-caption',
});
assert.equal(strongerFutureExpiry.decision.allowed, true, 'strong structured future validity beats a stale weak expiry field');
assert.equal(strongerFutureExpiry.decision.expiryDate, '2026-07-31');
assert.equal(strongerFutureExpiry.deal.validUntil, '2026-07-31');
assert.equal(strongerFutureExpiry.deal.expires, '2026-07-31');

const explicitExpiredVsFallback = await validate({
  ...baseSocialDeal,
  sourcePublishedAt: '2026-07-16T08:00:00.000Z',
  sourcePublishedAtSource: 'apify-post-timestamp',
  viennaEvidence: {
    verified: true,
    source: 'apify-location',
    detail: 'Neubaugasse 12, 1070 Wien',
  },
  expires: '2026-12-31',
  expiresSource: 'fallback',
  validUntil: '2026-07-10',
  expirySource: 'content-date',
  dateConfidence: 'high',
});
assert.equal(explicitExpiredVsFallback.decision.allowed, false, 'strong expired validity must beat a weak future fallback');
assert.match(explicitExpiredVsFallback.decision.reasons.join(' '), /abgelaufen/);

const futureRange = await validate({
  ...baseSocialDeal,
  sourcePublishedAt: '2026-07-16T08:00:00.000Z',
  sourcePublishedAtSource: 'apify-post-timestamp',
  viennaEvidence: {
    verified: true,
    source: 'apify-location',
    detail: 'Neubaugasse 12, 1070 Wien',
  },
  validFrom: '2026-07-20',
  validUntil: '2026-07-25',
  expirySource: 'content-date',
  dateConfidence: 'high',
});
assert.equal(futureRange.decision.allowed, true, 'published upcoming deals should reach Slack before their explicit start date');
assert.match(futureRange.decision.warnings.join(' '), /startet am 2026-07-20/);

const futureSingleDay = await validate({
  ...baseSocialDeal,
  sourcePublishedAt: '2026-07-16T08:00:00.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp',
  viennaEvidence: {
    verified: true,
    source: 'meta-target-location',
    detail: 'Vienna',
  },
  validOn: '2026-07-20',
  expires: '2026-07-20',
  expirySource: 'content-date',
  dateConfidence: 'high',
});
assert.equal(futureSingleDay.decision.allowed, true, 'published future single-day offers should reach Slack early');
assert.match(futureSingleDay.decision.warnings.join(' '), /startet am 2026-07-20/);

const liveUrlExpired = await validate({
  ...baseSocialDeal,
  sourcePublishedAt: '2026-07-16T08:00:00.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp',
  title: 'Zweiter Kaffee gratis in Wien',
  validUntil: '2026-07-31',
  expirySource: 'content-date',
  dateConfidence: 'high',
}, {
  inspectDealUrlHealth: async (url) => ({
    status: 200,
    finalUrl: url,
    dateHints: {
      targetDateKind: 'end',
      targetDateRaw: 'Aktion beendet am 10.07.2026',
      validUntil: '2026-07-10',
    },
    contentHints: {},
  }),
});
assert.equal(liveUrlExpired.decision.allowed, false, 'fresh live URL expiry evidence must beat a stale stored future date');
assert.match(liveUrlExpired.decision.reasons.join(' '), /abgelaufen/);

const captionRangeBeatsReviewTtl = await validate({
  ...baseSocialDeal,
  title: 'Gratis Kaffee in Wien',
  description: 'Gratis Kaffee in Wien beim aktuellen Sommerfest.',
  sourcePublishedAt: '2026-07-16T08:00:00.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp',
  expires: '2026-07-20T12:00:00.000Z',
  validUntil: '2026-07-20T12:00:00.000Z',
  expirySource: 'short-review-ttl',
  expiryKind: 'review-ttl',
  dateConfidence: 'low',
}, {
  inspectDealUrlHealth: async (url) => ({
    status: 200,
    finalUrl: url,
    dateHints: {},
    contentHints: {
      title: 'Cafe auf Instagram: "Gratis Kaffee in Wien beim Sommerfest, 15.–18. Juli 2026."',
    },
  }),
});
assert.equal(captionRangeBeatsReviewTtl.decision.allowed, true);
assert.equal(captionRangeBeatsReviewTtl.decision.expiryDate, '2026-07-18');
assert.equal(captionRangeBeatsReviewTtl.deal.validUntil, '2026-07-18');

const futurePublication = await validate({
  ...baseSocialDeal,
  title: 'Zweiter Kaffee gratis in Wien',
  sourcePublishedAt: '2027-07-16T08:00:00.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp',
});
assert.equal(futurePublication.decision.allowed, false);
assert.match(futurePublication.decision.reasons.join(' '), /Zukunft/);

const expiredIsoStructured = await validate({
  ...baseSocialDeal,
  sourcePublishedAt: '2026-07-16T08:00:00.000Z',
  sourcePublishedAtSource: 'instagram-graph-timestamp',
  title: 'Zweiter Kaffee gratis in Wien',
  expires: '2026-07-10T23:59:59.999Z',
  validUntil: '2026-07-10T23:59:59.999Z',
});
assert.equal(expiredIsoStructured.decision.allowed, false);
assert.match(expiredIsoStructured.decision.reasons.join(' '), /abgelaufen/);

const legacyFirecrawlCompatibility = await validate({
  ...baseSocialDeal,
  id: 'firecrawl-compatibility',
  title: 'Zweiter Kaffee gratis',
  source: 'Firecrawl Instagram Gastro #5',
  originSource: 'Firecrawl Instagram Gastro #5',
  pubDate: '2026-07-17T08:00:00.000Z',
  pubDateSource: 'socialPostDate',
  distance: 'Wien',
});
assert.equal(
  legacyFirecrawlCompatibility.decision.allowed,
  true,
  'Firecrawl keeps its pre-existing publication and Vienna compatibility path',
);

const unverifiedDeclaredEvidence = await validate({
  ...baseSocialDeal,
  sourcePublishedAt: '2026-07-16T06:00:00.000Z',
  sourcePublishedAtSource: 'apify-post-timestamp',
  viennaEvidence: {
    verified: false,
    source: 'post-text',
    detail: 'Wien keyword supplied outside the actual title/description',
  },
});
assert.equal(unverifiedDeclaredEvidence.decision.allowed, false);
assert.match(unverifiedDeclaredEvidence.decision.reasons.join(' '), /nicht eindeutig in Wien/);

const nonSocialCompatibility = await validate({
  ...baseSocialDeal,
  id: 'website-validity-compatibility',
  source: 'Merchant website',
  originSource: 'merchant-website',
  url: 'https://example.com/angebot',
  pubDate: '',
  discoveredAt: '2026-07-16T06:00:00.000Z',
});
assert.equal(nonSocialCompatibility.decision.allowed, true, 'non-social discovery timestamps and distance keep their prior behavior');

const regionalDeal = {
  id: 'regional-coupon', brand: 'Gasthaus', source: 'Firecrawl Gastro #2', originSource: 'Firecrawl Gastro #2',
  title: 'Spareribs 1+1 gratis', description: 'Beim Kauf einer Portion gibt es die zweite Portion gratis.',
  category: 'essen', type: 'bogo', url: 'https://example.com/angebot',
  discoveredAt: '2026-07-16T08:00:00.000Z', validUntil: '2026-07-31',
};
const nearby = 'Linke Dorfstraße 39, 2201 Seyring (bei Wien)';
for (const patch of [
  { distance: nearby },
  { distance: nearby, city: 'Wien', missingFields: ['Ort'] },
  { distance: 'Wien', description: 'Spareribs 1+1 gratis in 2201 Seyring (bei Wien).' },
  { distance: 'Wien', address: '2201 Seyring', description: 'Spareribs 1+1 gratis bei Wien.' },
  { address: '2201 Seyring (Großraum Wien)', distance: 'Wien' },
  { location: { postalCode: '2331', city: 'Vösendorf bei Wien' } },
  { postalCode: '3002', ort: 'Purkersdorf, Nähe Wien' },
  { distance: '2100 Korneuburg, Wien-Umgebung' },
  { distance: '2201 Seyring (near Vienna)' },
]) {
  const result = await validate({ ...regionalDeal, ...patch }, { requireVienna: true, communityApproval: true });
  assert.equal(result.decision.allowed, false, JSON.stringify(patch));
  assert.ok(result.decision.reasons.includes('nicht eindeutig in Wien'), JSON.stringify(patch));
}
const regionalSocial = await validate({
  ...baseSocialDeal, title: 'Gratis Kaffee in Wien', distance: nearby,
  sourcePublishedAt: '2026-07-16T08:00:00.000Z', sourcePublishedAtSource: 'instagram-graph-timestamp',
});
assert.ok(regionalSocial.decision.reasons.includes('nicht eindeutig in Wien'));
for (const patch of [
  { distance: 'Wien' },
  { distance: 'Großraum Wien, Filiale Musterweg 1, 1010 Wien' },
  { distance: 'Wien', description: '1+1 gratis im Großraum Wien bis 31. Juli 2026.' },
  { distance: 'Wien', description: 'Aktion bis 31. Juli 2026 Großraum Wien, 1+1 gratis.' },
  { distance: nearby, address: 'Musterweg 1, 1010 Wien' },
  { distance: nearby, description: 'Im Onlineshop österreichweit 1+1 gratis.' },
  { distance: '1300 Schwechat bei Wien', title: 'Wien–Madrid hin und zurück um 30 % günstiger',
    description: 'Wien–Madrid retour 30 % Rabatt', category: 'reisen', type: 'rabatt',
    originSource: 'Flights Vienna', url: 'https://example.com/flight?originIata=VIE' },
]) {
  const result = await validate({ ...regionalDeal, ...patch }, { requireVienna: true });
  assert.equal(result.decision.allowed, true, result.decision.reasons.join(' '));
}

console.log('Deal validity evidence tests passed.');
