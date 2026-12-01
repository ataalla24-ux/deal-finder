import assert from 'node:assert/strict';
import { dailyFeaturedValue, featuredFreshness, rankDailyFeaturedDeals, rankWeeklyFeaturedDeals } from '../scraper/daily-featured-policy.js';
import { featuredSelectionHistory, recentFeaturedDealIds, weeklyFeaturedSelectionHistory,
  recentWeeklyFeaturedDealIds } from '../scraper/featured-selection-history.js';

const now = new Date('2026-12-01T10:00:00Z');
const offer = (id, changes = {}) => ({ id, title: '1+1 Pizza gratis', description: 'Pizza zum Mitnehmen in Wien.',
  brand: 'Pizzeria', category: 'essen', type: 'gratis', url: 'https://pizzeria.example/pizza',
  dateConfidence: 'high', expiryKind: 'end', validUntil: '2026-12-31',
  pipelineLifecycle: { manualDecision: 'approved' }, ...changes });
const ids = ranked => ranked.map(row => row.deal.id);

assert.deepEqual(featuredFreshness({}, now), { freshnessTier: 2 });
for (const value of ['', 'not a date', '2026-02-30', '2026-02-30T10:00:00Z', '2026-02-30t10:00:00z',
  '2026-12-01T10:00:00.001Z', '2027-01-01', '2026-12-01T09:00:00', 1796100000000]) {
  assert.deepEqual(featuredFreshness({ approvedAt: value }, now), { freshnessTier: 2 }, `invalid/future clock: ${value}`);
}
assert.throws(() => featuredFreshness({}, new Date('invalid')), /clock/);
for (const [timestamp, tier] of [
  ['2026-12-01T10:00:00Z', 0], ['2026-11-24T10:00:00Z', 0], ['2026-11-24T09:59:59.999Z', 1],
  ['2026-11-01T10:00:00Z', 1], ['2026-11-01T09:59:59.999Z', 2], ['2026-10-01T10:00:00Z', 2],
]) {
  assert.deepEqual(featuredFreshness({ approvedAt: timestamp }, now), {
    freshnessTier: tier, firstSeenAt: new Date(timestamp).toISOString(),
  }, `inclusive freshness boundary: ${timestamp}`);
}

const originallyPublished = {
  approvedAt: '2026-11-30T20:00:00Z',
  pipelineLifecycle: { manualDecision: 'approved', manualDecisionAt: '2026-10-15T10:00:00Z', publishedAt: '2026-10-15T10:01:00Z' },
  sourcePublishedAt: '2026-09-01T10:00:00Z',
};
assert.deepEqual(featuredFreshness(originallyPublished, now), {
  freshnessTier: 2, firstSeenAt: '2026-10-15T10:00:00.000Z',
}, 'earliest actual app approval/publication wins over subsequent approval and older source publication');
assert.deepEqual(featuredFreshness({ ...originallyPublished,
  updatedAt: now.toISOString(), lastUpdated: now.toISOString(), dateVerifiedAt: now.toISOString(),
  imageReview: { approvedAt: now.toISOString() }, sourceReview: { checkedAt: now.toISOString() },
  pipelineLifecycle: { ...originallyPublished.pipelineLifecycle, validatorPassedAt: now.toISOString() },
}, now), featuredFreshness(originallyPublished, now), 'metadata/image/source repairs never rejuvenate an existing deal');
assert.equal(featuredFreshness({ approvedAt: '2026-11-28T10:00:00Z',
  pipelineLifecycle: { manualDecision: 'approved', manualDecisionAt: '2026-11-29T10:00:00Z', publishedAt: '2026-11-20T10:00:00Z' },
}, now).firstSeenAt, '2026-11-20T10:00:00.000Z', 'original publication can precede later approval');
assert.equal(featuredFreshness({ sourcePublishedAt: '2026-11-30T10:00:00Z', pubDate: '2026-11-20T10:00:00Z',
  createdAt: '2026-11-22T10:00:00Z', discoveredAt: '2026-11-21T10:00:00Z',
}, now).firstSeenAt, '2026-11-20T10:00:00.000Z', 'fallback uses earliest valid original source clock');
assert.equal(featuredFreshness({ approvedAt: '2027-01-01T10:00:00Z', sourcePublishedAt: '2026-11-20T10:00:00Z',
  pipelineLifecycle: { manualDecision: 'rejected', manualDecisionAt: '2026-11-01T10:00:00Z' },
}, now).firstSeenAt, '2026-11-20T10:00:00.000Z', 'future approval and rejected manual decision are not publication clocks');
assert.equal(featuredFreshness({ approvedAt: '2026-11-30T11:00:00+01:00' }, now).firstSeenAt,
  '2026-11-30T10:00:00.000Z', 'offset timestamps normalize deterministically');
assert.equal(featuredFreshness({ pubDate: 'Mon, 30 Nov 2026 10:00:00 GMT' }, now).firstSeenAt,
  '2026-11-30T10:00:00.000Z', 'dated source feeds retain RFC timestamps');

const newWeak = offer('new-weak', { title: '10 % Rabatt auf Pizza', approvedAt: '2026-11-30T10:00:00Z' });
const oldStrong = offer('old-strong', { title: 'Gratis Pizza', approvedAt: '2026-10-01T10:00:00Z' });
assert(dailyFeaturedValue(oldStrong) > dailyFeaturedValue(newWeak));
assert.deepEqual(ids(rankDailyFeaturedDeals([oldStrong, newWeak], now)), ['new-weak', 'old-strong'],
  'a newly approved real offer outranks an old stronger one');
assert.deepEqual(ids(rankDailyFeaturedDeals([oldStrong, newWeak], now, { recentDealIds: new Set(['new-weak']) })),
  ['old-strong', 'new-weak'], 'unseen offers precede recent selections even across freshness buckets');
const freshStrong = offer('fresh-strong', { title: 'Gratis Pizza', approvedAt: '2026-11-28T10:00:00Z' });
assert.deepEqual(ids(rankDailyFeaturedDeals([freshStrong, newWeak], now, { recentDealIds: new Set(['fresh-strong']) })),
  ['new-weak', 'fresh-strong'], 'a recent strong selection cannot crowd out an unseen weaker offer');
assert.deepEqual(ids(rankDailyFeaturedDeals([freshStrong, newWeak], now)), ['fresh-strong', 'new-weak'],
  'actual benefit still determines order within the same freshness bucket');
assert.equal(rankDailyFeaturedDeals([oldStrong], now, { recentDealIds: new Set(['old-strong']) })[0].deal.id,
  oldStrong.id, 'history is a preference, not an eligibility block when no alternative exists');
const equalNewer = offer('equal-newer', { approvedAt: '2026-11-30T10:00:00Z' });
const equalOlder = offer('equal-older', { approvedAt: '2026-11-28T10:00:00Z' });
assert.deepEqual(ids(rankDailyFeaturedDeals([equalOlder, equalNewer], now, { currentId: equalOlder.id })),
  ['equal-newer', 'equal-older'], 'first publication time precedes the final current-ID tie breaker');
assert.deepEqual(ids(rankDailyFeaturedDeals([offer('a'), offer('b')], now, { currentId: 'b' })), ['b', 'a']);
assert.deepEqual(ids(rankDailyFeaturedDeals([offer('b'), offer('a')], now)), ['a', 'b']);
assert.equal(rankDailyFeaturedDeals([equalNewer], now)[0].freshnessTier, 0, 'ranked rows expose freshness for a strict API shortlist');

for (const changes of [
  { title: 'Pizza für 12 €' }, { title: 'Gratis Wein zur Pizza' }, { hidden: true },
  { status: 'expired' }, { dateConfidence: 'low' }, { expiryKind: 'unknown' }, { validUntil: '2026-02-30' },
  { validUntil: '2026-11-30' }, { validFrom: '2026-12-02' }, { pipelineLifecycle: { manualDecision: 'rejected' } },
  { description: 'Nur mit personalisiertem Code.' }, { campaignId: 'advertisement' },
  { category: 'shopping', title: '50 % auf Schuhe', description: 'Schuhe kaufen' },
]) {
  const invalid = offer('ineligible-new', { ...changes, approvedAt: now.toISOString() });
  assert.deepEqual(rankDailyFeaturedDeals([invalid], now), [], `newness never weakens daily eligibility: ${JSON.stringify(changes)}`);
  assert.deepEqual(rankWeeklyFeaturedDeals([invalid], now), [], `newness never weakens weekly eligibility: ${JSON.stringify(changes)}`);
}
assert.deepEqual(rankDailyFeaturedDeals([offer('wrong-day', { description: 'Einlösbar nur am Montag.' })], now), [],
  'freshness does not override actual daily redeemability');
assert.deepEqual(ids(rankWeeklyFeaturedDeals([oldStrong, newWeak], now)), ['new-weak', 'old-strong']);
assert.deepEqual(ids(rankWeeklyFeaturedDeals([freshStrong, newWeak], now, { recentDealIds: new Set(['fresh-strong']) })),
  ['new-weak', 'fresh-strong'], 'weekly rotation uses its own recent-selection set');
assert.deepEqual(ids(rankWeeklyFeaturedDeals([freshStrong, newWeak], now, { excludedIds: new Set(['fresh-strong']) })),
  ['new-weak'], 'explicit exclusions are unchanged');
const shortWeek = offer('short-week', { approvedAt: '2026-11-30T10:00:00Z', validUntil: '2026-12-01' });
const fullWeek = offer('full-week', { approvedAt: '2026-11-28T10:00:00Z' });
const weekly = rankWeeklyFeaturedDeals([shortWeek, fullWeek], now);
assert.deepEqual(ids(weekly), ['full-week', 'short-week'], 'redeemable days remain ahead of timestamp within equal freshness and value');
assert.equal(weekly[0].days.length, 6);
assert.equal(weekly[1].days.length, 1);

const previous = { week: '2026-11-23', dealId: 'previous', selectionHistory: [
  { week: '2026-11-02', dealId: 'four-weeks' }, { week: '2026-10-26', dealId: 'too-old' },
  { week: '2026-11-23', dealId: 'previous' }, { week: '2026-12-07', dealId: 'future' },
  { week: '2026-12-01', dealId: 'tuesday' }, { week: '2026-02-30', dealId: 'invalid' },
  { week: '2026-11-30', dealId: '' }, { week: '2026-11-30', dealId: 'unsafe/id' },
  { week: '2026-11-30', dealId: 123 }, { date: '2026-11-30', dealId: 'daily-not-weekly' },
] };
assert.deepEqual(weeklyFeaturedSelectionHistory(previous, { week: '2026-11-30', dealId: 'next' }, '2026-11-30'), [
  { week: '2026-11-02', dealId: 'four-weeks' }, { week: '2026-11-23', dealId: 'previous' },
  { week: '2026-11-30', dealId: 'next' },
]);
assert.deepEqual([...recentWeeklyFeaturedDealIds(previous, '2026-11-30')], ['four-weeks', 'previous']);
assert.deepEqual(weeklyFeaturedSelectionHistory(null, null, '2026-11-30'), []);
for (const invalid of ['2026-12-01', '2026-02-30', '2026-01-01', '', null]) {
  assert.throws(() => weeklyFeaturedSelectionHistory({}, {}, invalid), /week/);
}
for (const [week, oldest, expired] of [
  ['2027-01-04', '2026-12-07', '2026-11-30'],
  ['2026-11-02', '2026-10-05', '2026-09-28'],
  ['2026-04-06', '2026-03-09', '2026-03-02'],
]) {
  assert.deepEqual(weeklyFeaturedSelectionHistory({ selectionHistory: [
    { week: expired, dealId: 'expired' }, { week: oldest, dealId: 'boundary' },
  ] }, {}, week), [{ week: oldest, dealId: 'boundary' }], 'four complete weeks survive year and both DST boundaries');
}
const largeHistory = { selectionHistory: Array.from({ length: 140 }, (_, index) => ({
  week: '2026-11-30', dealId: `offer-${String(index).padStart(3, '0')}`,
})) };
const capped = weeklyFeaturedSelectionHistory(largeHistory, {}, '2026-11-30');
assert.equal(capped.length, 128);
assert.equal(capped[0].dealId, 'offer-012');
assert.deepEqual(largeHistory.selectionHistory[0], { week: '2026-11-30', dealId: 'offer-000' }, 'history input is not mutated');

const dailyPrevious = { date: '2026-11-30', dealId: 'yesterday', selectionHistory: [
  { date: '2026-11-24', dealId: 'seven-days' }, { date: '2026-11-23', dealId: 'too-old' },
] };
assert.deepEqual(featuredSelectionHistory(dailyPrevious, { date: '2026-12-01', dealId: 'today' }, '2026-12-01'), [
  { date: '2026-11-24', dealId: 'seven-days' }, { date: '2026-11-30', dealId: 'yesterday' },
  { date: '2026-12-01', dealId: 'today' },
], 'daily history retains its original seven-day schema and window');
assert.deepEqual([...recentFeaturedDealIds(dailyPrevious, '2026-12-01')], ['seven-days', 'yesterday']);
console.log('Featured freshness, strict eligibility, deterministic ranking and weekly history checks passed.');
