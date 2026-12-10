import assert from 'node:assert/strict';

import { alignNativeWeeklyDealRotation, syncFeaturedDealSnapshots } from '../scraper/native-weekly-utils.js';
import { CHRISTMAS_CONCERT_ID } from '../scraper/manual-weekly-event.js';

const now = new Date('2026-08-26T12:00:00.000Z');
const deals = [
  {
    id: 'community-dyson',
    brand: 'Dyson',
    title: 'Gratis Haarstyling und Drinks beim Dyson Pop-up',
    description: 'Gratis Styling am Rathausplatz, 1010 Wien.',
    url: 'https://www.instagram.com/reel/DYSONNEW/',
    type: 'gratis',
    category: 'beauty',
    distance: 'Rathausplatz, 1010 Wien',
    logo: '💇',
    logoUrl: 'https://freefinder.at/assets/brand-logos/dyson.png',
  },
  {
    id: 'weekly-coffee',
    brand: 'Cafe Wien',
    title: 'Gratis Kaffee',
    description: 'Gratis Kaffee in 1070 Wien.',
    url: 'https://cafe.example/kaffee',
    type: 'gratis',
    category: 'kaffee',
    distance: '1070 Wien',
    logo: '☕',
    logoUrl: '',
  },
];

const synced = syncFeaturedDealSnapshots({ deals }, {
  date: '2026-08-26',
  dealId: 'removed-tiktok-dyson',
  brand: 'Dyson',
  title: 'Gratis Haarstyling und Drinks beim Dyson Pop-up',
  description: 'Old copy',
  url: 'https://www.tiktok.com/@example/video/123',
  manualPick: false,
}, {
  week: '2026-08-24',
  dealId: 'weekly-coffee',
  brand: 'Cafe Wien',
  title: 'Stale weekly title',
}, { now });

assert.equal(synced.daily.report.reason, 'semantic_relink');
assert.equal(synced.daily.payload.dealId, 'community-dyson');
assert.equal(synced.daily.payload.url, 'https://www.instagram.com/reel/DYSONNEW/');
assert.equal(synced.daily.payload.distance, 'Rathausplatz, 1010 Wien');
assert.equal(synced.weekly.report.reason, 'current_id');
assert.equal(synced.weekly.payload.title, 'Gratis Kaffee');
assert.equal(synced.changed, true);

const stable = syncFeaturedDealSnapshots(
  { deals },
  synced.daily.payload,
  synced.weekly.payload,
  { now },
);
assert.equal(stable.changed, false, 'a second sync must be idempotent');

const coffee = { ...deals[1], dateConfidence: 'high', expiryKind: 'end', validUntil: '2026-08-31' };
const second = { ...coffee, id: 'weekly-tea', title: '20 % Rabatt auf Tee' };
for (const period of [
  { expires: '2020-01-01' },
  { validUntil: '2020-01-01' },
  { validity: { expiryDate: '2020-01-01' } },
  { validity: { status: 'invalid' } },
  { validFrom: '2030-01-01' },
]) {
  const ineligible = { ...deals[1], id: 'ineligible', ...period };
  const repaired = syncFeaturedDealSnapshots({ deals: [ineligible, coffee, second] },
    { ...ineligible, date: '2026-08-26', dealId: ineligible.id }, { ...ineligible, dealId: ineligible.id }, { now });
  assert.equal(repaired.daily.payload.dealId, coffee.id, 'Daily replacement must be currently valid');
  assert.equal(repaired.weekly.payload.dealId, second.id, 'Weekly replacement must be valid and distinct from today');
  assert.deepEqual(ineligible, { ...deals[1], id: 'ineligible', ...period }, 'Source record is not deleted or changed');
}

const absent = syncFeaturedDealSnapshots({ deals: [deals[1]] }, { dealId: 'no-longer-live' }, {}, { now });
assert.equal(absent.daily.payload.dealId, '');
assert.equal(absent.daily.payload.selectionReason, 'no-verified-daily-deal');
const repairedBest = syncFeaturedDealSnapshots({ deals: [coffee, { ...coffee, id: 'free-pizza', title: 'Pizza gratis' }] },
  absent.daily.payload, {}, { now });
assert.equal(repairedBest.daily.payload.dealId, 'free-pizza');
assert.equal(repairedBest.weekly.payload.dealId, coffee.id);
const noWeekly = syncFeaturedDealSnapshots({ deals: [coffee] }, { date: '2026-08-26', dealId: coffee.id }, {}, { now });
assert.equal(noWeekly.weekly.payload.selectionReason, 'no-verified-weekly-deal');
assert.equal(noWeekly.weekly.payload.dealId, '');
const apiChoice = { date: '2026-08-26', dealId: 'gone', brand: coffee.brand, title: coffee.title,
  selectionReason: 'automatic-openai-selection' };
const changedIdentity = syncFeaturedDealSnapshots({ deals: [coffee] }, apiChoice, {}, { now });
assert.equal(changedIdentity.daily.report.reason, 'automatic_fallback');
assert.equal(changedIdentity.daily.payload.dealId, coffee.id);
assert.equal(changedIdentity.daily.payload.selectionReason, 'automatic-rotation-fallback', 'an API selection binds to one exact ID');
const existingApiChoice = syncFeaturedDealSnapshots({ deals: [coffee] }, { ...apiChoice, dealId: coffee.id }, {}, { now });
assert.equal(existingApiChoice.daily.payload.selectionReason, 'automatic-openai-selection');

const concertNow = new Date('2026-12-10T12:00:00Z');
const concertPhotoSha = '7559e418b9df9bd1d60f534df21acf371809ac9ea76f2b91a1e56f792e315748';
const concertPhotoUrl = `https://freefinder.at/assets/approved-deal-photos/5c151a080905acb5-${concertPhotoSha}.jpg`;
const concert = { id: CHRISTMAS_CONCERT_ID, brand: 'Jesus Zentrum', title: 'Kostenloses Weihnachtskonzert',
  description: 'Gültigkeit: am 12.12 um 17:00', category: 'events', type: 'event',
  url: 'https://jesuszentrum.at/event/weihnachtskonzert-vcc-jesus-zentrum',
  validOn: '2026-12-12', expires: '2026-12-12', expiryKind: 'single', dateConfidence: 'high',
  pipelineLifecycle: { manualDecision: 'approved', stage: 'published' },
  photoUrl: concertPhotoUrl, approvedDealImage: { status: 'locked', photoUrl: concertPhotoUrl, sha256: concertPhotoSha } };
const holidayFood = { ...coffee, validUntil: '2026-12-31', dateConfidence: 'high', expiryKind: 'end' };
const manualConcert = { week: '2026-12-07', dealId: concert.id, manualPick: true, manualEventPick: true,
  selectionReason: 'slack-live-review', selectionHistory: [{ week: '2026-11-30', dealId: 'earlier' }] };
const concertSync = syncFeaturedDealSnapshots({ deals: [concert, holidayFood] }, {}, manualConcert, { now: concertNow });
assert.equal(concertSync.weekly.payload.dealId, concert.id);
assert.equal(concertSync.weekly.payload.manualEventPick, true);
assert.equal(concertSync.weekly.payload.category, 'events');
assert.deepEqual(concertSync.weekly.payload.selectionHistory, manualConcert.selectionHistory);
const concertRotation = alignNativeWeeklyDealRotation({ deals: [concert, holidayFood] }, manualConcert, { now: concertNow });
assert.equal(concertRotation.changed, false);
assert.equal(concertRotation.report.reason, 'manual_event_explicit_reference');
assert.deepEqual(concertRotation.bundle.deals, [concert, holidayFood], 'legacy food rotation order stays unchanged');
assert.equal(alignNativeWeeklyDealRotation({ deals: [concert, holidayFood] }, manualConcert,
  { now: new Date('2026-12-12T23:00:00Z') }).report.reason, 'target_not_food_or_drink');
const unmarkedConcert = syncFeaturedDealSnapshots({ deals: [concert, holidayFood] }, {},
  { ...manualConcert, manualEventPick: false }, { now: concertNow });
assert.notEqual(unmarkedConcert.weekly.payload.dealId, concert.id, 'only a marked exact manual event may survive sync');
const unlockedConcert = syncFeaturedDealSnapshots({ deals: [{ ...concert, approvedDealImage: { ...concert.approvedDealImage, status: 'pending' } }, holidayFood] },
  {}, manualConcert, { now: concertNow });
assert.notEqual(unlockedConcert.weekly.payload.dealId, concert.id, 'lost image approval removes the manual event pick');
const afterConcert = syncFeaturedDealSnapshots({ deals: [concert, holidayFood] }, {}, manualConcert,
  { now: new Date('2026-12-12T23:00:00Z') });
assert.notEqual(afterConcert.weekly.payload.dealId, concert.id);
assert.equal(afterConcert.weekly.payload.manualEventPick, undefined);
assert.deepEqual(afterConcert.weekly.payload.selectionHistory.at(0), manualConcert.selectionHistory[0]);

console.log('featured deal reference sync tests passed');
