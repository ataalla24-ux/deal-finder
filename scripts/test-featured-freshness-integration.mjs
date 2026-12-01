import assert from 'node:assert/strict';
import { resolveDailyFeaturedSelection, resolveWeeklyFeaturedSelection, buildDailyFeaturedSnapshot,
  buildWeeklyFeaturedSnapshot } from '../scraper/set-daily-deal.js';
import { syncFeaturedDealReference, syncFeaturedDealSnapshots } from '../scraper/native-weekly-utils.js';
import { FEATURED_SELECTION_POLICY_VERSION as version } from '../scraper/featured-rotation-policy.js';

const now = new Date('2026-12-01T10:00:00Z');
const offer = (id, fields = {}) => ({ id, brand: id, title: '1+1 Pizza gratis', description: 'Vor Ort in Wien.',
  type: 'gratis', category: 'essen', url: `https://example.com/${id}`, dateConfidence: 'high', expiryKind: 'end',
  validUntil: '2027-01-31', approvedAt: '2026-11-30T10:00:00Z', ...fields });
const older = offer('old', { approvedAt: '2026-09-01T10:00:00Z', title: 'Pizza gratis' });
const newest = offer('new');
const newer = offer('newer', { approvedAt: '2026-11-20T10:00:00Z' });
let calls = 0;
const selector = async rows => { calls++; assert.deepEqual(rows.map(row => row.deal.id), ['new']); return 'old'; };
const first = await resolveDailyFeaturedSelection([older, newest, newer], {}, now, { apiSelector: selector });
assert.equal(first.deal.id, 'new', 'model cannot override freshness by returning an ID outside the allowed tier');
const snapshot = buildDailyFeaturedSnapshot(first.deal, { now, manualPick: false, selectionReason: first.selectionReason });
assert.equal(snapshot.selectionPolicyVersion, version);
const changedFeed = [older, newest, newer, offer('latest', { approvedAt: now.toISOString() })];
const again = await resolveDailyFeaturedSelection(changedFeed, snapshot, now, { apiSelector: selector });
assert.equal(again.preserve, true, 'valid selection stays stable during its day');
assert.equal(again.deal.id, newest.id);
assert.equal(calls, 1, 'no extra model request on repeated runs');
const manual = await resolveDailyFeaturedSelection(changedFeed, { ...snapshot, dealId: older.id, manualPick: true }, now,
  { apiSelector: selector });
assert.equal(manual.deal.id, older.id);
assert.equal(calls, 1);
const tomorrow = new Date('2026-12-02T10:00:00Z');
assert.equal((await resolveDailyFeaturedSelection([older, newest, newer], snapshot, tomorrow)).deal.id, newer.id,
  'next day rotates away from yesterday even when yesterday is newer');

const weeklyOld = { week: '2026-11-23', dealId: older.id, brand: older.brand, selectionHistory: [
  { week: '2026-11-16', dealId: newest.id }, { week: '2026-11-02', dealId: 'earlier' },
] };
const weekSelection = await resolveWeeklyFeaturedSelection([older, newest, newer], weeklyOld, null, now);
assert.equal(weekSelection.deal.id, newer.id, 'weekly history excludes all four preceding weeks where alternatives exist');
const weekSnapshot = buildWeeklyFeaturedSnapshot(weekSelection.deal, { now, manualPick: false, existing: weeklyOld });
assert.deepEqual(weekSnapshot.selectionHistory.map(row => row.dealId), ['earlier', 'new', 'old', 'newer']);
assert.equal((await resolveWeeklyFeaturedSelection(changedFeed, weekSnapshot, null, now, { apiSelector: selector })).preserve, true);
assert.equal(calls, 1, 'the weekly selection stays stable without another model call');
const nextMonday = new Date('2026-12-07T10:00:00Z');
assert.equal((await resolveWeeklyFeaturedSelection([...changedFeed, offer('fresh-week', { approvedAt: '2026-12-06T10:00:00Z' })],
  weekSnapshot, null, nextMonday)).deal.id, 'fresh-week');

const coffee = offer('coffee', { brand: 'OMV VIVA' });
const coffeeVariant = offer('coffee-variant', { brand: 'OMV VIVA', title: 'Gratis Kaffee' });
const cafeHistory = { date: '2026-11-30', dealId: coffee.id, brand: coffee.brand };
assert.equal((await resolveDailyFeaturedSelection([coffee, coffeeVariant, newest], cafeHistory, now)).deal.id, newest.id,
  'another flavor from the same merchant does not defeat variety');
assert.equal((await resolveDailyFeaturedSelection([coffeeVariant, older], cafeHistory, now)).deal.id, coffeeVariant.id,
  'a fresh distinct offer outranks a much older merchant despite merchant repetition');
assert.equal((await resolveDailyFeaturedSelection([coffeeVariant], cafeHistory, now)).deal.id, coffeeVariant.id,
  'merchant variety never empties the only valid choice');
assert.equal((await resolveWeeklyFeaturedSelection([newest, newer], {}, snapshot, now)).deal.id, newer.id,
  'daily and weekly cards stay distinct');
assert.equal(await resolveDailyFeaturedSelection([offer('expired', { validUntil: '2026-11-30' }),
  offer('future', { validFrom: '2026-12-05' }), offer('unverified', { dateConfidence: 'low' })], {}, now), null);
const legacy = { date: snapshot.date, dealId: older.id, manualPick: false, selectionReason: 'automatic-openai-selection' };
assert.equal((await resolveDailyFeaturedSelection([older, newest], legacy, now)).deal.id, newest.id,
  'legacy automatic picks migrate once; manual picks are not overridden');
const fallback = syncFeaturedDealSnapshots({ deals: [newest, newer] }, { ...snapshot, dealId: 'removed' }, weekSnapshot, { now });
assert.equal(fallback.daily.payload.selectionPolicyVersion, version);
assert.notEqual(fallback.daily.payload.dealId, fallback.weekly.payload.dealId);
assert(fallback.weekly.payload.selectionHistory.some(row => row.dealId === older.id), 'fallback keeps weekly history');
for (const title of ['App-Coupons: Cheeseburger & Nuggets 1+1', 'Drei-Kunden: 1+1 Thunfisch-Wrap gratis']) {
  assert.equal((await resolveDailyFeaturedSelection([offer('prefix', { title, brand: 'NORDSEE', description: 'Restaurant in Wien, Coupon für ein Essen vorzeigen.' })], {}, now)).deal.id, 'prefix',
    'real offer prefixes must not be mistaken for social handles');
}
assert.equal(await resolveDailyFeaturedSelection([offer('handle', { title: '@pizza: 1+1 Pizza gratis' })], {}, now), null);

const nextDayPublication = syncFeaturedDealSnapshots({ deals: changedFeed }, snapshot, weekSnapshot, { now: tomorrow });
assert.equal(nextDayPublication.daily.payload.dealId, 'latest', 'ordinary feed publication rotates an elapsed daily pick even while its old ID remains live');
assert.equal(nextDayPublication.daily.payload.date, '2026-12-02');
assert.equal(nextDayPublication.daily.payload.pickedAt, tomorrow.toISOString());
assert.equal(nextDayPublication.daily.payload.selectionPolicyVersion, version);
assert.equal(nextDayPublication.daily.payload.manualPick, false);
assert.deepEqual(nextDayPublication.daily.payload.selectionHistory, [
  { date: '2026-12-01', dealId: 'new' }, { date: '2026-12-02', dealId: 'latest' },
], 'publication rollover records both the previous and current daily selection');
assert.equal(syncFeaturedDealSnapshots({ deals: changedFeed }, nextDayPublication.daily.payload,
  nextDayPublication.weekly.payload, { now: tomorrow }).changed, false, 'a repeated publication on the same day is stable');

const freshWeek = offer('fresh-week', { approvedAt: '2026-12-06T10:00:00Z' });
const weekFeed = [...changedFeed, freshWeek];
const fixedMondayDaily = buildDailyFeaturedSnapshot(newest, { now: nextMonday, manualPick: true });
const nextWeekPublication = syncFeaturedDealSnapshots({ deals: weekFeed }, fixedMondayDaily, weekSnapshot, { now: nextMonday });
assert.equal(nextWeekPublication.daily.payload.dealId, newest.id, 'same-period manual daily pick survives publication');
assert.equal(nextWeekPublication.daily.payload.manualPick, true);
assert.equal(nextWeekPublication.weekly.payload.dealId, freshWeek.id, 'ordinary publication rotates a live weekly ID after its week ends');
assert.equal(nextWeekPublication.weekly.payload.week, '2026-12-07');
assert.equal(nextWeekPublication.weekly.payload.pickedAt, nextMonday.toISOString());
assert.equal(nextWeekPublication.weekly.payload.selectionPolicyVersion, version);
assert(nextWeekPublication.weekly.payload.selectionHistory.some(row => row.week === '2026-11-30' && row.dealId === newer.id));
assert(nextWeekPublication.weekly.payload.selectionHistory.some(row => row.week === '2026-12-07' && row.dealId === freshWeek.id));
assert.equal(syncFeaturedDealSnapshots({ deals: weekFeed }, nextWeekPublication.daily.payload,
  nextWeekPublication.weekly.payload, { now: nextMonday }).changed, false, 'second publication in the same week does not rotate again');

const currentManualWeekly = buildWeeklyFeaturedSnapshot(older, { now, manualPick: true });
const keptManualWeekly = syncFeaturedDealReference(changedFeed, currentManualWeekly, { kind: 'weekly', now, dailyDeal: older });
assert.equal(keptManualWeekly.payload.dealId, older.id, 'same-period manual weekly selection retains existing override semantics');
assert.equal(keptManualWeekly.payload.manualPick, true);
const elapsedManualDaily = { ...snapshot, manualPick: true };
assert.equal(syncFeaturedDealReference(changedFeed, elapsedManualDaily, { now: tomorrow }).payload.dealId, 'latest',
  'an elapsed manual daily pick does not pin the same live offer forever');
const elapsedManualWeekly = { ...currentManualWeekly, dealId: newest.id };
const manualWeekRollover = syncFeaturedDealReference(weekFeed, elapsedManualWeekly,
  { kind: 'weekly', now: nextMonday, dailyDeal: newest });
assert.equal(manualWeekRollover.payload.dealId, freshWeek.id, 'an elapsed manual weekly pick rotates and no longer bypasses daily exclusion');
assert.equal(manualWeekRollover.payload.manualPick, false);
const semanticClone = offer('relinked-old', { brand: older.brand, title: older.title, approvedAt: older.approvedAt });
const staleSemanticPick = { date: '2026-11-30', dealId: 'removed-old', brand: older.brand, title: older.title, manualPick: true };
assert.equal(syncFeaturedDealReference([semanticClone, newest], staleSemanticPick, { now }).payload.dealId, newest.id,
  'semantic relinking cannot preserve an elapsed manual daily selection over a fresh eligible alternative');

const expiredManualOffer = { ...older, validUntil: '2026-11-30' };
const expiredManualCurrent = buildDailyFeaturedSnapshot(expiredManualOffer, { now, manualPick: true });
const repairedExpiredManual = syncFeaturedDealReference([expiredManualOffer, newest], expiredManualCurrent, { now });
assert.equal(repairedExpiredManual.payload.dealId, newest.id, 'current-period manual choice still cannot preserve an expired deal');
assert(repairedExpiredManual.payload.selectionHistory.some(row => row.dealId === older.id), 'expired choice remains in selection history');
for (const [kind, field, invalidOrFuture] of [
  ['daily', 'date', '2026-02-30'], ['daily', 'date', '2026-12-02'], ['daily', 'date', 'not-a-date'],
  ['weekly', 'week', '2026-11-24'], ['weekly', 'week', '2026-11-31'], ['weekly', 'week', '2026-12-07'],
]) {
  const pick = { [field]: invalidOrFuture, dealId: older.id, manualPick: true, pickedAt: '2026-11-30T10:00:00Z' };
  const untouchedPeriod = syncFeaturedDealReference(changedFeed, pick, { kind, now });
  assert.equal(untouchedPeriod.report.reason, 'current_id', 'only a genuinely elapsed valid period triggers rollover');
  assert.equal(untouchedPeriod.payload[field], invalidOrFuture, 'invalid/future period keys are not silently restamped as current');
  assert.equal(untouchedPeriod.payload.pickedAt, pick.pickedAt);
  assert.equal(untouchedPeriod.payload.manualPick, true);
}
const viennaDayRollover = syncFeaturedDealReference([older, newest], { date: '2026-11-30', dealId: older.id },
  { now: new Date('2026-11-30T23:01:00Z') });
assert.equal(viennaDayRollover.payload.date, '2026-12-01', 'publication rollover uses Vienna midnight, not UTC midnight');
assert.equal(viennaDayRollover.payload.dealId, newest.id);
const viennaWeekRollover = syncFeaturedDealReference([older, freshWeek], { week: '2026-11-30', dealId: older.id },
  { kind: 'weekly', now: new Date('2026-12-06T23:01:00Z') });
assert.equal(viennaWeekRollover.payload.week, '2026-12-07', 'weekly rollover starts at Vienna Monday midnight');
assert.equal(viennaWeekRollover.payload.dealId, freshWeek.id);
assert.equal(calls, 1, 'publication fallbacks do not make an additional API request');
console.log('Featured freshness integration: stable periods, history, merchant variety, migration, publication rollover and safe fallbacks passed.');
