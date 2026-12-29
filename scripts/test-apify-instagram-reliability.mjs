import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectorState } from '../scraper/discovery-collector-state.js';
import { discoveryCandidateHash } from '../scraper/discovery-work-handoff.js';
import {
  buildShardedActorInput,
  classifyApifyApiFailure,
  classifyApifyRunHealth,
  collectDirectPostSeedUrls,
  mergeTargetedApifyOutbox,
  normalizeApifyItem,
  registerApifyImport,
  resumeApifyImport,
  resumeIdleApifyImport,
  selectAccountShard,
  shouldSkipBudgetBlockedRetry,
  toIso,
} from '../scraper/import-apify-instagram-deals.js';
import {
  calendarDateKeyInVienna,
  extractCaptionDateRange,
  inferCaptionDateYear,
  isCalendarDateAfter,
  relativeCaptionValidity,
  stripInstagramMetaDescriptionPrefix,
} from '../apify/instagram-vienna-food-offers/src/validity-utils.js';

const now = new Date('2026-07-17T12:00:00.000Z');
const testDir = path.dirname(fileURLToPath(import.meta.url));
const actorSource = fs.readFileSync(path.join(testDir, '..', 'apify', 'instagram-vienna-food-offers', 'src', 'main.js'), 'utf8');

assert.doesNotMatch(actorSource, /postPublishedAt\s*:\s*new Date\s*\(/, 'actor must never manufacture a publication timestamp');
assert.match(actorSource, /missingRealPostTimestamp/, 'actor must reject records without real Instagram timestamps');
assert.match(actorSource, /sourceType:\s*'direct'/, 'actor must support direct public post fallbacks');
const captionCandidateBlock = actorSource.match(/const captionCandidates\s*=\s*\[[\s\S]*?\.filter\(Boolean\);/)?.[0] || '';
assert.ok(captionCandidateBlock, 'caption candidate block must remain inspectable');
assert.doesNotMatch(captionCandidateBlock, /snapshot\.bodyText/, 'generic Instagram page chrome/body text must not become deal-classification caption evidence');
assert.equal(
  stripInstagramMetaDescriptionPrefix('123 likes, 4 comments - vienna.coffee on Instagram: Heute 20 % Rabatt auf Pizza'),
  'Heute 20 % Rabatt auf Pizza',
  'Instagram metadata/byline must not leak a Vienna-like username into location evidence',
);

const oldToday = relativeCaptionValidity(
  'Nur heute: Burger 1+1',
  now,
  '2026-07-12T08:00:00.000Z',
);
assert.equal(oldToday.validUntil, '2026-07-12T23:59:59.999Z', 'relative validity is anchored to the post day, not each crawl');
assert.ok(Date.parse(oldToday.validUntil) < now.getTime());
const oldTomorrow = relativeCaptionValidity(
  'Nur morgen: Burger 1+1',
  now,
  '2026-07-12T08:00:00.000Z',
);
assert.equal(oldTomorrow.validUntil, '2026-07-13T23:59:59.999Z');
assert.equal(inferCaptionDateYear(0, 5, new Date('2026-07-17T12:00:00.000Z')), 2026, 'old January dates stay expired in summer');
assert.equal(inferCaptionDateYear(0, 5, new Date('2026-12-17T12:00:00.000Z')), 2027, 'nearby New-Year dates may roll forward');
assert.equal(calendarDateKeyInVienna(new Date('2026-07-16T22:30:00.000Z')), '2026-07-17');
assert.equal(
  isCalendarDateAfter('2026-07-17T12:00:00.000Z', new Date('2026-07-17T07:00:00.000Z')),
  false,
  'a calendar-day offer is active from the start of that Vienna day, not only from its parsed clock time',
);
assert.deepEqual(
  extractCaptionDateRange('Wien: gültig 20.07.–25.07.2026', now, 120),
  {
    explicit: true,
    validFrom: '2026-07-20T00:00:00.000Z',
    validUntil: '2026-07-25T23:59:59.999Z',
    isFuture: true,
  },
  'unprefixed fully written ranges remain explicit',
);
assert.deepEqual(
  extractCaptionDateRange('Wien: 20.–25.07.', now, 120),
  {
    explicit: true,
    validFrom: '2026-07-20T00:00:00.000Z',
    validUntil: '2026-07-25T23:59:59.999Z',
    isFuture: true,
  },
  'compact social-caption ranges retain both dates',
);
assert.deepEqual(
  extractCaptionDateRange('Wien: 28.12.–05.01.', new Date('2027-01-02T12:00:00.000Z'), 120),
  {
    explicit: true,
    validFrom: '2026-12-28T00:00:00.000Z',
    validUntil: '2027-01-05T23:59:59.999Z',
    isFuture: false,
  },
  'an active Dec-Jan range stays active just after New Year',
);
assert.deepEqual(
  extractCaptionDateRange(
    'Wien: 28.12.–31.12.',
    new Date('2027-01-02T12:00:00.000Z'),
    120,
    new Date('2026-12-30T10:00:00.000Z'),
  ),
  {
    explicit: true,
    validFrom: '2026-12-28T00:00:00.000Z',
    validUntil: '2026-12-31T23:59:59.999Z',
    isFuture: false,
  },
  'yearless non-crossing ranges use the post year instead of a later crawl year',
);

assert.equal(toIso(1_752_750_000), '2025-07-17T11:00:00.000Z', 'Unix seconds must not be treated as milliseconds');

const currentItem = {
  accepted: true,
  postUrl: 'https://www.instagram.com/p/Current123/?utm_source=test',
  venueName: 'Test Cafe',
  instagramHandle: '@test.cafe',
  description: 'Heute in Wien ein Kaffee gratis',
  offerKind: 'free',
  isVienna: true,
  stillValid: true,
  postPublishedAt: '2026-07-16T12:00:00.000Z',
  matchedKeywords: { vienna: ['wien'] },
};

const current = normalizeApifyItem(currentItem, { now, maxPostAgeDays: 7 });
assert.equal(current.rejectReason, '');
assert.equal(current.deal.url, 'https://www.instagram.com/p/Current123/');
assert.equal(current.deal.pubDate, currentItem.postPublishedAt);
assert.equal(current.deal.sourcePublishedAt, currentItem.postPublishedAt);
assert.equal(current.deal.instagramHandle, 'test.cafe');
assert.equal(current.deal.description, currentItem.description, 'the importer must preserve the real caption as offer evidence');
assert.equal(current.deal.distance, '', 'missing location must not be replaced with synthetic Wien');
assert.equal(current.deal.viennaEvidence.verified, false, 'a plain text keyword must not masquerade as verified location evidence');

const freeBookingOnly = normalizeApifyItem({
  ...currentItem,
  postUrl: 'https://www.instagram.com/reel/FreeBookingOnly/',
  venueName: 'HCI Kitchen',
  description: 'Healthy cooking tips and the Saladmaster experience in 1020 Vienna. Contact us and book with us for FREE!',
  caption: 'Healthy cooking tips and the Saladmaster experience in 1020 Vienna. Contact us and book with us for FREE!',
}, { now, maxPostAgeDays: 7 });
assert.equal(freeBookingOnly.deal, null);
assert.equal(freeBookingOnly.rejectReason, 'freeLeadGenerationOnly');

const editorialRoundup = normalizeApifyItem({
  ...currentItem,
  postUrl: 'https://www.instagram.com/reel/EditorialRoundup/',
  venueName: 'Wien Tipps',
  description: 'September in Wien: 8 Ideen - Teil 2. Viele weitere Events findest du auf meinem Blog. Musicalfest gratis. Tag des Sports gratis.',
  caption: 'September in Wien: 8 Ideen - Teil 2. Viele weitere Events findest du auf meinem Blog. Musicalfest gratis. Tag des Sports gratis.',
}, { now, maxPostAgeDays: 7 });
assert.equal(editorialRoundup.deal, null);
assert.equal(editorialRoundup.rejectReason, 'editorialRoundup');

const inboundViennaPackage = normalizeApifyItem({
  ...currentItem,
  postUrl: 'https://www.instagram.com/reel/InboundViennaPackage/',
  venueName: 'Travel Agency',
  description: 'Vienna trip from 13 to 15 October for €199. Vienna ti aspetta per un viaggio da sogno. #Viaggiare',
  caption: 'Vienna trip from 13 to 15 October for €199. Vienna ti aspetta per un viaggio da sogno. #Viaggiare',
}, { now, maxPostAgeDays: 7 });
assert.equal(inboundViennaPackage.deal, null);
assert.equal(inboundViennaPackage.rejectReason, 'inboundForeignTravel');

const trustedAccount = normalizeApifyItem({
  ...currentItem,
  description: 'Heute ein Kaffee gratis',
  viennaEvidence: { type: 'trustedSeedAccount', values: ['test.cafe'] },
}, { now });
assert.equal(trustedAccount.deal.viennaEvidence.verified, true);
assert.equal(trustedAccount.deal.viennaEvidence.source, 'verified-account');

const selfCertifiedViennaHandle = normalizeApifyItem({
  ...currentItem,
  venueName: 'vienna.coffee',
  instagramHandle: 'vienna.coffee',
  description: '123 likes - vienna.coffee on Instagram: Heute 20 % Rabatt auf Pizza',
  isVienna: true,
  matchedKeywords: { vienna: ['vienna'] },
}, { now });
assert.equal(selfCertifiedViennaHandle.deal, null);
assert.equal(selfCertifiedViennaHandle.rejectReason, 'missingViennaEvidence', 'merchant handles and actor booleans cannot self-certify Vienna');

const geotagged = normalizeApifyItem({
  ...currentItem,
  locationText: '1010 Wien, Stephansplatz',
}, { now });
assert.equal(geotagged.deal.viennaVerified, true);
assert.equal(geotagged.deal.viennaEvidence.source, 'apify-location');
assert.equal(geotagged.deal.city, 'Wien');
assert.equal(geotagged.deal.postalCode, '1010');

const freeCustomerParking = normalizeApifyItem({
  ...currentItem,
  description: 'Parkplatzsuche in Wien? Wer bei uns essen geht, parkt 2 Stunden gratis direkt im Haus.',
  offerKind: 'free',
  locationText: '1020 Wien',
}, { now });
assert.equal(freeCustomerParking.deal, null);
assert.equal(freeCustomerParking.rejectReason, 'freeInfrastructure');

const discountWithCustomerParking = normalizeApifyItem({
  ...currentItem,
  description: '20 % Rabatt auf alle Pizzen und 2 Stunden gratis Kundenparkplatz in 1020 Wien.',
  offerKind: 'discount',
  locationText: '1020 Wien',
}, { now });
assert.ok(discountWithCustomerParking.deal, 'a real discount must survive an additional parking amenity');

for (const price of ['nur 8 € + Pepsi', 'nur 8 €', 'heute 20 %']) {
  const discount = normalizeApifyItem({
    ...currentItem,
    offerKind: '',
    description: 'Pizza-Fans in 1110 Wien: ' + price,
    caption: '',
  }, { now });
  assert.ok(discount.deal, price + ' should survive the text-only fallback');
}

const missingTimestamp = normalizeApifyItem({ ...currentItem, postPublishedAt: '' }, { now });
assert.equal(missingTimestamp.deal, null);
assert.equal(missingTimestamp.rejectReason, 'missingRealPostTimestamp');

const oldButExplicitlyValid = normalizeApifyItem({
  ...currentItem,
  postPublishedAt: '2026-06-01T12:00:00.000Z',
  validUntil: '2026-07-31T23:59:59.000Z',
  explicitValidityDetected: true,
}, { now, maxPostAgeDays: 7 });
assert.equal(oldButExplicitlyValid.deal, null);
assert.equal(oldButExplicitlyValid.rejectReason, 'postTooOld');

const watchlist = {
  accounts: Array.from({ length: 14 }, (_, index) => ({
    username: `account_${String(index).padStart(2, '0')}`,
    priority: 100 - index,
    viennaVerified: index < 2,
  })),
};
const shardZero = selectAccountShard({ watchlist, shardCount: 2, shardIndex: 0, hotAccountCount: 2, maxAccounts: 20 });
const shardOne = selectAccountShard({ watchlist, shardCount: 2, shardIndex: 1, hotAccountCount: 2, maxAccounts: 20 });
assert.deepEqual(shardZero.hotAccounts, shardOne.hotAccounts, 'hot accounts must be scanned in every shard');
assert.deepEqual(
  new Set([...shardZero.verifiedAccounts, ...shardOne.verifiedAccounts]),
  new Set(['account_00', 'account_01']),
  'only explicitly verified watchlist accounts may become Vienna evidence',
);
const rotatingZero = shardZero.accounts.filter((account) => !shardZero.hotAccounts.includes(account));
const rotatingOne = shardOne.accounts.filter((account) => !shardOne.hotAccounts.includes(account));
assert.equal(rotatingZero.some((account) => rotatingOne.includes(account)), false, 'rotating shards must not overlap');
assert.equal(new Set([...shardZero.accounts, ...shardOne.accounts]).size, 14, 'all accounts must be covered by a complete shard cycle');

const built = buildShardedActorInput({
  seedAccounts: [],
  seedPostUrls: ['https://www.instagram.com/reel/DirectSeed123/?utm_source=test'],
  seedHashtags: ['gratiswien', 'wiengastro', 'wienessen', 'wienkaffee'],
}, {
  now,
  watchlist,
  shardCount: 2,
  shardIndex: 1,
  maxPostsPerSource: 6,
  maxPostAgeDays: 7,
});
assert.equal(built.input.maxPostsPerSource, 6);
assert.equal(built.input.maxPostAgeDays, 7);
assert.equal(built.input.maxAgeDaysWithoutExplicitValidity, 3);
assert.deepEqual(built.input.seedPostUrls, ['https://www.instagram.com/reel/DirectSeed123/?utm_source=test']);
assert.ok(built.input.seedAccounts.length > 0);
assert.ok(built.input.verifiedViennaAccounts.every((account) => built.input.seedAccounts.includes(account)));

assert.deepEqual(
  collectDirectPostSeedUrls({
    output: {
      deals: [
        { url: 'https://www.instagram.com/reel/FreshAccepted1/?utm_source=test' },
        { url: 'https://example.com/not-instagram' },
      ],
    },
    report: {
      freshRejected: [
        { url: 'https://www.instagram.com/reel/FreshAccepted1/' },
        { url: 'https://www.instagram.com/p/FreshRejected2/' },
      ],
    },
  }),
  [
    'https://www.instagram.com/reel/FreshAccepted1/',
    'https://www.instagram.com/p/FreshRejected2/',
  ],
  'the Actor fallback receives only normalized, deduplicated recent Instagram posts',
);

assert.deepEqual(
  classifyApifyRunHealth({ summary: { inspectedPosts: 0, sources: { a: { state: 'loginWall' } } }, rawDatasetItems: 0, acceptedDeals: 0 }),
  { usable: false, operationalStatus: 'source-unusable', reason: 'no-usable-source-data', inspectedPosts: 0, sourceStates: { loginWall: 1 } },
);

assert.deepEqual(
  classifyApifyApiFailure(Object.assign(new Error('platform-feature-disabled: Monthly usage hard limit exceeded'), { httpStatus: 403 })),
  {
    operationalStatus: 'budget-blocked',
    reasonCode: 'monthly-usage-hard-limit',
    controlled: true,
  },
  'an exhausted external Apify budget is reported without erasing output or creating recurring false outage failures',
);
assert.equal(classifyApifyApiFailure({ message: 'too many requests', httpStatus: 429 }).controlled, false);
assert.deepEqual(classifyApifyApiFailure({ message: 'user-or-token-not-found', httpStatus: 401 }), {
  operationalStatus: 'authentication-invalid', reasonCode: 'api-token-invalid', controlled: false,
});
assert.equal(classifyApifyApiFailure({ message: 'Actor access denied', httpStatus: 403 }).operationalStatus, 'failed',
  'an Actor permission error is not proof of an invalid account token');
assert.equal(shouldSkipBudgetBlockedRetry({
  operationalStatus: 'budget-blocked',
  updatedAt: '2026-07-17T10:00:00.000Z',
}, now, 6), true);
assert.equal(shouldSkipBudgetBlockedRetry({
  operationalStatus: 'budget-blocked',
  updatedAt: '2026-07-17T01:00:00.000Z',
}, now, 6), false);
assert.equal(
  classifyApifyRunHealth({ summary: { inspectedPosts: 3, sources: {} }, rawDatasetItems: 0, acceptedDeals: 0 }).operationalStatus,
  'source-unusable',
);

assert.deepEqual(
  classifyApifyRunHealth({
    summary: { inspectedPosts: 2, acceptedDeals: 2, sources: { a: { state: 'ok' } } },
    rawDatasetItems: 2,
    acceptedDeals: 0,
  }),
  {
    usable: false,
    operationalStatus: 'source-unusable',
    reason: 'accepted-dataset-missing',
    inspectedPosts: 2,
    sourceStates: { ok: 1 },
  },
  'actor/importer schema mismatches must preserve the last-good output instead of writing an empty success',
);

const policyRejectedRecord = { ...currentItem, caption: 'Kaffee zum Aktionspreis', description: 'Kaffee zum Aktionspreis' };
const pendingSeed = { id: 'pending', url: 'https://www.instagram.com/p/PendingCoffee/', pubDate: now.toISOString(), expires: '2026-07-18T12:00:00Z' };
assert.deepEqual(mergeTargetedApifyOutbox([], [pendingSeed], now), [pendingSeed], 'zero-result enrichment must retain fresh pending deals');
assert.equal(mergeTargetedApifyOutbox([], [{ ...pendingSeed, expires: '2026-07-16T12:00:00Z' }], now).length, 0);
assert.equal(mergeTargetedApifyOutbox([], [{ ...pendingSeed, pubDate: '2025-07-17T12:00:00Z' }], now).length, 0);
assert.equal(mergeTargetedApifyOutbox([], [{ ...pendingSeed, expires: null }], now).length, 0);
assert.equal(mergeTargetedApifyOutbox([pendingSeed], [pendingSeed], now).length, 1, 'retained outbox cannot duplicate newly enriched posts');
{
  const rows=['p/ExactCase','reel/ExactCase','tv/ExactCase','reel/exactCase','tv/KnownPost'].map(path=>({
    url:`https://www.instagram.com/${path}/`,title:'Gratis Kaffee',pubDate:now.toISOString(),
  }));
  const seeds=collectDirectPostSeedUrls({targeted:true,now,output:{deals:rows},
    excludeUrls:['https://www.instagram.com/p/KnownPost/?utm_source=test']});
  assert.deepEqual(seeds,[rows[0].url,rows[3].url],'one paid slot per case-sensitive shortcode across permalink types');
  const work=collectorState('apify-import',null,{now});
  const postUrl='https://www.instagram.com/p/TimeDeferred/';
  registerApifyImport(work,[currentItem,{...currentItem,postUrl,postPublishedAt:'2026-07-17T12:30:00Z'}]);
  resumeApifyImport(work,[],now);
  assert.equal(work.pending()[0].reason,'futurePostTimestamp');
  assert.equal(resumeIdleApifyImport(work,[],now),null);
  const later=new Date(+now+3600000);
  const next=collectorState('apify-import',work.store,{now:later});
  const replay=resumeIdleApifyImport(next,[pendingSeed],later);
  assert.equal(replay.restored,1);
  assert.deepEqual(replay.deals.map(d=>d.url).sort(),[pendingSeed.url,postUrl].sort(),
    'local replay must retain current output without restoring a previously withheld deal');
  const restored=replay.deals.find(d=>d.url===postUrl);
  assert.equal(restored.discoveredAt,now.toISOString());
  assert.equal(restored.expires,new Date(+now+72*3600000).toISOString());
  assert.equal(restored.validUntil,restored.expires);
  assert.equal(restored.expiresOriginal,restored.expires);
  assert.equal(discoveryCandidateHash(restored),discoveryCandidateHash(next.outgoing().find(row=>row.key===postUrl).deal));
  assert.equal(resumeIdleApifyImport(next,replay.deals,later),null);
  assert.equal(mergeTargetedApifyOutbox([],[{...restored,expires:later.toISOString()}],later).length,0);
}
{
  const first=new Date('2026-12-29T09:10:22.970Z');
  const checked=new Date('2026-12-29T09:10:56.195Z');
  const end='2027-01-01T09:10:22.970Z';
  const legacy={...pendingSeed,expiryKind:'review-ttl',expirySource:'short-review-ttl',
    pubDate:'2026-12-28T10:38:45.000Z',discoveredAt:checked.toISOString(),
    expires:end,validUntil:'2027-01-01T09:10:56.195Z'};
  const work=collectorState('apify-import',null,{now:first});
  work.stage(work.receive(legacy.url,{postUrl:legacy.url}),legacy);
  const assertDeadline=(deal,expected)=>{
    assert.equal(deal.expiryKind,'review-ttl');
    assert.deepEqual([deal.expires,deal.validUntil,deal.expiresOriginal],[expected,expected,expected]);
  };
  assert.equal(resumeIdleApifyImport(work,[{...legacy,price:42}],checked),null,
    'matching URLs cannot bind a changed offer to stored original evidence');
  const fixed=resumeIdleApifyImport(work,[legacy],checked);
  assert.equal(fixed.alignedReviews,1);
  assert.equal(fixed.restored,0);
  assertDeadline(fixed.deals[0],end);
  assert.equal(discoveryCandidateHash(fixed.deals[0]),discoveryCandidateHash(work.store.outbox[0].deal));
  assert.equal(resumeIdleApifyImport(work,fixed.deals,checked),null,'repair is idempotent');
  const earlier='2027-01-01T09:09:00.001Z';
  for (const field of ['expires','validUntil','expiresOriginal']) {
    const mixed={...legacy,[field]:earlier};
    assertDeadline(mergeTargetedApifyOutbox([],[mixed],checked)[0],earlier);
    assertDeadline(mergeTargetedApifyOutbox([mixed],[],checked)[0],earlier);
    assert.equal(mergeTargetedApifyOutbox([],[mixed],new Date(earlier)).length,0);
  }
  const repeated=resumeApifyImport(work,[legacy],checked);
  assertDeadline(repeated.deals[0],end);
  assert.equal(discoveryCandidateHash(repeated.deals[0]),discoveryCandidateHash(work.store.outbox[0].deal));
  const literal={...legacy,expiryKind:'date',expiresOriginal:'Bis 1. Jänner 2027'};
  assert.deepEqual(mergeTargetedApifyOutbox([],[literal],checked),[literal]);
}
assert.equal(classifyApifyRunHealth({
  summary: { inspectedPosts: 18, acceptedDeals: 1, sources: { direct: { state: 'ok' } } },
  rawDatasetItems: 1,
  acceptedDeals: 0,
  datasetRecords: [policyRejectedRecord],
  normalizedResults: [{ deal: null, rejectReason: 'missingViennaEvidence' }],
}).operationalStatus, 'healthy-no-verified-deals', 'a source-backed policy rejection is not a missing dataset');
assert.equal(classifyApifyRunHealth({
  summary: { inspectedPosts: 18, acceptedDeals: 1, sources: { direct: { state: 'ok' } } },
  rawDatasetItems: 1,
  acceptedDeals: 0,
  datasetRecords: [{}],
  normalizedResults: [{ deal: null, rejectReason: 'missingViennaEvidence' }],
}).usable, false, 'malformed rows must not be disguised as successful quality filtering');

assert.deepEqual(
  classifyApifyRunHealth({
    summary: {
      inspectedPosts: 3,
      acceptedDeals: 0,
      sources: { a: { state: 'ok' } },
      rejectReasons: { missingRealPostTimestamp: 3 },
    },
    rawDatasetItems: 0,
    acceptedDeals: 0,
  }),
  {
    usable: false,
    operationalStatus: 'source-unusable',
    reason: 'all-posts-missing-source-timestamps',
    inspectedPosts: 3,
    sourceStates: { ok: 1 },
  },
  'a markup failure must not erase the last healthy output',
);

assert.deepEqual(
  classifyApifyRunHealth({
    summary: {
      inspectedPosts: 3,
      acceptedDeals: 0,
      sources: { a: { state: 'ok' } },
      rejectReasons: { noConcreteOffer: 3 },
    },
    rawDatasetItems: 0,
    acceptedDeals: 0,
  }),
  {
    usable: true,
    operationalStatus: 'healthy-no-verified-deals',
    inspectedPosts: 3,
    sourceStates: { ok: 1 },
  },
  'a healthy source may legitimately yield zero verified deals',
);

const quantifiedDiscount = normalizeApifyItem({
  ...currentItem,
  offerKind: 'discount',
  description: 'Wien: 20 % Rabatt auf alle Burger',
  postPublishedAt: '2026-07-17T08:00:00.000Z',
}, { now });
assert.equal(quantifiedDiscount.deal.type, 'rabatt');
assert.equal(quantifiedDiscount.deal.expiresSource, 'short-review-ttl');
assert.equal(quantifiedDiscount.deal.expires, '2026-07-20T12:00:00.000Z');

const fourDaysOldWithoutEnd = normalizeApifyItem({
  ...currentItem,
  postPublishedAt: '2026-07-13T12:00:00.000Z',
}, { now, maxPostAgeDays: 7, maxAgeWithoutExplicitValidityDays: 3 });
assert.equal(fourDaysOldWithoutEnd.rejectReason, 'postTooOldWithoutExplicitValidity');

const fourDaysOldWithEnd = normalizeApifyItem({
  ...currentItem,
  postPublishedAt: '2026-07-13T12:00:00.000Z',
  validUntil: '2026-07-25T23:59:59.000Z',
}, { now, maxPostAgeDays: 7, maxAgeWithoutExplicitValidityDays: 3 });
assert.ok(fourDaysOldWithEnd.deal);

const futureApifyRange = normalizeApifyItem({
  ...currentItem,
  postPublishedAt: '2026-07-17T08:00:00.000Z',
  validFrom: '2026-07-20T00:00:00.000Z',
  validUntil: '2026-07-25T23:59:59.999Z',
  stillValid: true,
}, { now });
assert.ok(futureApifyRange.deal, 'published upcoming ranges must survive the importer');
assert.equal(futureApifyRange.deal.validFrom, '2026-07-20T00:00:00.000Z');

const genericDiscoveryDate = normalizeApifyItem({
  ...currentItem,
  postPublishedAt: '',
  date: '2026-07-17T08:00:00.000Z',
}, { now });
assert.equal(genericDiscoveryDate.rejectReason, 'missingRealPostTimestamp');

console.log('apify instagram reliability tests passed');

{
  const { extractValidity, captionStillValid }=await import('../apify/instagram-vienna-food-offers/src/validity-utils.js');
  const current=new Date('2026-12-27T13:00:00Z');
  const published=new Date('2026-12-27T08:00:00Z');
  const read=text=>extractValidity(text,current,published.toISOString(),120);
  const live=text=>captionStillValid(read(text),current,published,3);
  for (const text of ['Kaffee gratis in Wien um 10.00 Uhr','ab 10.05 – 12.30 Uhr','€ 10.01 statt 20.00 EUR','Dezember 2026']) {
    assert.equal(read(text).explicit,false,text);
    assert.ok(live(text),text);
  }
  for (const text of ['bis 31.02.2027','bis 29. Februar 2027','bis February 30, 2027','31.02.2027–04.03.2027','30.12.2026 bis 29.12.2026']) {
    assert.equal(read(text).validUntil,null,text);
    assert.equal(live(text),false,text);
  }
  const repeated='am 24.12.2026 am 24.12.2026 am 24. Dezember 2026';
  assert.equal(read(repeated).validUntil,'2026-12-24T23:59:59.999Z');
  assert.equal(live(repeated),false);
  assert.equal(read('ab 2. Jänner 2027').validFrom,'2027-01-02T00:00:00.000Z');
  assert.equal(live('ab 2. Jänner 2027'),false);
  assert.equal(read('bis January 5, 2027').validUntil,'2027-01-05T23:59:59.999Z');
  assert.equal(read('27.12. bis 06.01.').validUntil,'2027-01-06T23:59:59.999Z');
}
