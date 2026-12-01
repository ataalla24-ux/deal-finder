import assert from 'node:assert/strict';
import { resolveDailyFeaturedSelection, resolveWeeklyFeaturedSelection, buildDailyFeaturedSnapshot,
  buildWeeklyFeaturedSnapshot } from '../scraper/set-daily-deal.js';
import { syncFeaturedDealSnapshots } from '../scraper/native-weekly-utils.js';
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
console.log('Featured freshness integration: stable periods, history, merchant variety, migration and safe fallbacks passed.');
