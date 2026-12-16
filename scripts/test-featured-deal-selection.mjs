import assert from 'node:assert/strict';

import {
  getFeaturedDealEligibility,
  buildDailyFeaturedSnapshot,
  buildWeeklyFeaturedSnapshot,
  isFoodDrinkDeal,
  normalizeFeaturedDeal,
  resolveDailyFeaturedSelection,
  resolveDigestFeaturedDeal,
  resolveWeeklyFeaturedSelection,
  selectAutomaticFeaturedDeal,
  shouldPreserveManualPick,
  getViennaWeekKey,
} from '../scraper/set-daily-deal.js';
import { dailyFeaturedValue, rankDailyFeaturedDeals, rankWeeklyFeaturedDeals, weeklyRedeemableDays } from '../scraper/daily-featured-policy.js';
import { CHRISTMAS_CONCERT_ID } from '../scraper/manual-weekly-event.js';
import { buildLiveFeaturedPick } from './set-live-featured-deal.mjs';

const now = new Date('2026-06-29T12:00:00.000Z');

for (const selectionReason of ['slack-pick', 'slack-live-review']) {
  const pick = { manualPick: true, selectionReason, pickedAt: '2026-06-29T12:00:00Z' };
  assert.equal(shouldPreserveManualPick(pick), true, 'next daily run preserves manual weekly choice');
  assert.equal(shouldPreserveManualPick(pick, '2026-06-29T11:00:00Z'), true, 'old reply cannot overwrite choice');
  assert.equal(shouldPreserveManualPick(pick, pick.pickedAt), true, 'reply replay is idempotent');
  assert.equal(shouldPreserveManualPick(pick, '2026-06-30T12:00:00Z'), false, 'new explicit selection remains possible');
}
assert.equal(shouldPreserveManualPick({ manualPick: false }), false);
assert.equal(getViennaWeekKey('2026-09-22T21:59:00Z'), getViennaWeekKey('2026-09-22T22:01:00Z'), 'Vienna midnight does not rotate a weekly pick');
assert.notEqual(getViennaWeekKey('2026-09-27T21:59:00Z'), getViennaWeekKey('2026-09-27T22:01:00Z'), 'Monday starts a new Vienna calendar week');

const featuredWithoutCachedLogo = normalizeFeaturedDeal({
  id: 'chocoberry-live',
  brand: 'Chocoberry',
  title: '1+1 bei Chocoberry',
  type: 'bogo',
  category: 'essen',
  url: 'https://www.tiktok.com/@chocoberry.at/video/123',
  logoUrl: '',
});
assert.equal(
  featuredWithoutCachedLogo.logoUrl,
  '',
  'featured snapshots must preserve an intentionally empty live logo after cache rejection',
);

assert.equal(isFoodDrinkDeal({
  brand: 'Apapika',
  title: 'Bowl kostenlos',
  description: 'Gratis Bowl in Wien',
  category: 'essen',
}), true, 'food category should be weekly-eligible');

assert.equal(isFoodDrinkDeal({
  brand: 'Starbucks',
  title: 'Gratis Iced Latte',
  description: 'Kaffee Deal',
  category: 'kaffee',
}), true, 'coffee category should be weekly-eligible');

assert.equal(isFoodDrinkDeal({
  brand: 'Shop',
  title: '20% auf Schuhe',
  description: 'Shopping Rabatt',
  category: 'shopping',
}), false, 'shopping should not be weekly-eligible');

assert.equal(isFoodDrinkDeal({
  brand: 'Hillsong Vienna',
  title: 'Hillsong Vienna Events',
  description: 'Community genießen und unserer Stadt dienen',
  category: 'events',
}), false, 'church/event copy should not be weekly-eligible via genießen');

assert.equal(isFoodDrinkDeal({
  brand: 'CIG Gemeinde',
  title: 'CIG Gemeinde',
  description: 'Gratis Event in Wien',
  category: 'gemeinde',
}), false, 'church/community deals should never be weekly food deals');

assert.equal(isFoodDrinkDeal({
  brand: 'Raiffeisen RaiffEIStag',
  title: 'Gratis Eis in teilnehmenden Eissalons',
  description: 'Gratis Eis im Juli',
  category: 'essen',
}), true, 'ice cream deals should remain weekly-eligible');

assert.equal(isFoodDrinkDeal({
  brand: 'lisa.maria.b',
  title: 'Indoor-Minigolf mitten in Wien',
  description: '10% Rabatt, danach vielleicht Kino oder Restaurant',
  category: 'essen',
  type: 'rabatt',
}), false, 'a miscategorized activity must not become the weekly food deal');

assert.equal(isFoodDrinkDeal({
  brand: 'EVO Fitness',
  title: '7 Tage kostenloses Probetraining',
  category: 'essen',
  type: 'gratis',
}), false, 'a miscategorized fitness trial must not become the weekly food deal');

const weeklyEligibility = await getFeaturedDealEligibility({
  id: 'food-1',
  brand: 'Pizza Wien',
  title: 'Gratis Pizza',
  description: 'Gratis Pizza am Montag',
  category: 'essen',
  type: 'gratis',
  expires: '2026-07-01T23:59:59.999Z',
  url: 'https://example.com/pizza',
}, 'weekly', { now, llmEnabled: false });
assert.equal(weeklyEligibility.eligible, true, 'food/drink weekly deal should pass deterministic eligibility');

const expiredEligibility = await getFeaturedDealEligibility({
  id: 'food-old',
  brand: 'Pizza Wien',
  title: 'Gratis Pizza',
  category: 'essen',
  expires: '2026-06-01T23:59:59.999Z',
  url: 'https://example.com/pizza',
}, 'weekly', { now, llmEnabled: false });
assert.equal(expiredEligibility.eligible, false, 'expired weekly deal should fail eligibility');

const selectedWeekly = await selectAutomaticFeaturedDeal([
  {
    id: 'church-1',
    brand: 'Hillsong Vienna',
    title: 'Hillsong Vienna Events',
    description: 'Community genießen und Gottesdienst',
    category: 'events',
    type: 'gratis',
    pubDate: '2026-06-29T10:00:00.000Z',
    url: 'https://example.com/hillsong',
  },
  {
    id: 'fitness-1',
    brand: 'Gym',
    title: 'Gratis Probetraining',
    description: 'Sehr guter Fitness Deal',
    category: 'fitness',
    type: 'gratis',
    pubDate: '2026-06-29T09:00:00.000Z',
    url: 'https://example.com/gym',
  },
  {
    id: 'food-2',
    brand: 'Cafe Wien',
    title: 'Gratis Kaffee',
    description: 'Gratis Kaffee in Wien',
    category: 'kaffee',
    type: 'gratis',
    dateConfidence: 'high',
    expiryKind: 'end',
    validUntil: '2026-07-05',
    pubDate: '2026-06-28T09:00:00.000Z',
    url: 'https://example.com/coffee',
  },
], { kind: 'weekly', now, llmEnabled: false });

assert.equal(selectedWeekly?.deal?.id, 'food-2', 'weekly automatic fallback should ignore non-food deals');

const noWeekly = await selectAutomaticFeaturedDeal([
  {
    id: 'shop-1',
    brand: 'Shop',
    title: 'Gratis Tasche',
    description: 'Shopping Deal',
    category: 'shopping',
    type: 'gratis',
    pubDate: '2026-06-29T09:00:00.000Z',
    url: 'https://example.com/shop',
  },
], { kind: 'weekly', now, llmEnabled: false });

assert.equal(noWeekly, null, 'weekly fallback must not pick non-food when no food/drink candidate exists');

const weekNow = new Date('2026-11-11T10:00:00Z');
const offer = (id, title, fields = {}) => ({ id, title, brand: 'Pizza Wien', category: 'essen',
  type: 'rabatt', description: 'Vor Ort in Wien.', url: 'https://example.com/pizza', dateConfidence: 'high',
  expiryKind: 'end', validUntil: '2026-11-16', ...fields });
const strongest = offer('strongest', 'Pizza für 5 € statt 15 €');
const weaker = offer('weaker', '25 % Rabatt auf Pizza', { pubDate: weekNow.toISOString(), votes: 500, hot: true });
const daily = { date: '2026-11-11', dealId: strongest.id };
const weekly = { week: '2026-11-09', dealId: weaker.id, manualPick: false };
assert.equal((await resolveWeeklyFeaturedSelection([weaker, strongest], weekly, null, weekNow)).deal.id, strongest.id);
assert.equal((await resolveWeeklyFeaturedSelection([weaker, strongest], weekly, daily, weekNow)).deal.id, weaker.id);
assert.equal((await resolveWeeklyFeaturedSelection([weaker, strongest], weekly, { ...daily, date: '2026-11-10' }, weekNow)).deal.id, strongest.id);
assert.equal(await resolveWeeklyFeaturedSelection([strongest], null, daily, weekNow), null, 'do not duplicate today in the weekly card');
assert.equal((await resolveWeeklyFeaturedSelection([weaker, strongest], { ...weekly, manualPick: true }, null, weekNow)).deal.id, weaker.id);
assert.equal((await resolveWeeklyFeaturedSelection([{ ...weaker, validUntil: '2026-11-10' }, strongest],
  { ...weekly, manualPick: true }, null, weekNow)).deal.id, strongest.id);
const concertNow = new Date('2026-12-10T12:00:00Z');
const concertPhotoSha = '7559e418b9df9bd1d60f534df21acf371809ac9ea76f2b91a1e56f792e315748';
const concertPhotoUrl = `https://freefinder.at/assets/approved-deal-photos/5c151a080905acb5-${concertPhotoSha}.jpg`;
const concert = { id: CHRISTMAS_CONCERT_ID, brand: 'Jesus Zentrum', title: 'Kostenloses Weihnachtskonzert',
  description: 'Gültigkeit: am 12.12 um 17:00', category: 'events', type: 'event',
  url: 'https://jesuszentrum.at/event/weihnachtskonzert-vcc-jesus-zentrum',
  validOn: '2026-12-12', expires: '2026-12-12', expiryKind: 'single', dateConfidence: 'high',
  pipelineLifecycle: { manualDecision: 'approved', stage: 'published' },
  photoUrl: concertPhotoUrl, approvedDealImage: { status: 'locked', photoUrl: concertPhotoUrl, sha256: concertPhotoSha } };
const foodInConcertWeek = offer('holiday-food', 'Gratis Pizza', { type: 'gratis', description: 'Gratis Pizza in Wien.', validUntil: '2026-12-14' });
const concertPick = { week: '2026-12-07', dealId: concert.id, manualPick: true, manualEventPick: true };
const preservedConcert = await resolveWeeklyFeaturedSelection([concert, foodInConcertWeek], concertPick, null, concertNow);
assert.equal(preservedConcert.deal.id, concert.id);
assert.equal(preservedConcert.preserve, true);
assert.equal((await resolveWeeklyFeaturedSelection([concert, foodInConcertWeek],
  { ...concertPick, manualEventPick: false }, null, concertNow)).deal.id, foodInConcertWeek.id);
assert.equal((await resolveWeeklyFeaturedSelection([concert, foodInConcertWeek], concertPick, null,
  new Date('2026-12-12T23:00:00Z'))).deal.id, foodInConcertWeek.id);
assert.equal((await selectAutomaticFeaturedDeal([concert, foodInConcertWeek],
  { kind: 'weekly', now: concertNow, llmEnabled: false })).deal.id, foodInConcertWeek.id);
assert.deepEqual(weeklyRedeemableDays(offer('breakfast', '1+1 Pizza', { description: 'Aktion bis 10:30 Uhr.' }), weekNow,
  { verified: true }), ['2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15']);
assert.deepEqual(weeklyRedeemableDays(offer('friday', '1+1 Pizza freitags'), weekNow, { verified: true }), ['2026-11-13']);
assert.deepEqual(weeklyRedeemableDays(offer('next', '1+1 Pizza montags'), weekNow, { verified: true }), []);
assert.deepEqual(weeklyRedeemableDays(offer('sunday', '1+1 Pizza sonntags'), new Date('2026-11-15T23:01:00Z'), { verified: true }), []);
assert.deepEqual(weeklyRedeemableDays(offer('sunday', '1+1 Pizza sonntags'), new Date('2026-11-15T22:59:00Z'), { verified: true }), ['2026-11-15']);
assert.deepEqual(weeklyRedeemableDays(offer('dst', '1+1 Pizza sonntags', { validUntil: '2026-10-25' }),
  new Date('2026-10-24T20:00:00Z'), { verified: true }), ['2026-10-25']);
const sameValue = offer('equal', strongest.title, { validUntil: '2026-11-12' });
assert.equal((await resolveWeeklyFeaturedSelection([sameValue, strongest], { ...weekly, dealId: 'equal' }, null, weekNow)).deal.id,
  strongest.id, 'more redeemable days win ties');
for (const candidate of [offer('private', '1+1 Pizza', { description: 'Personalisierter Code.' }),
  offer('no-date', '1+1 Pizza', { dateConfidence: 'low' }), offer('next', '1+1 Pizza montags')]) {
  assert.equal(await resolveWeeklyFeaturedSelection([candidate], null, null, weekNow), null, candidate.id);
}

const priorWeek = { ...weekly, week: '2026-11-02' };
let weeklyModelCalls = 0;
const chosen = await resolveWeeklyFeaturedSelection([weaker, strongest, sameValue], priorWeek, daily, weekNow, {
  apiSelector: async rows => {
    weeklyModelCalls++;
    assert.deepEqual(rows.map(row => row.deal.id), [sameValue.id], 'exclude today and last week when alternatives exist');
    assert(rows[0].days.length > 0);
    return sameValue.id;
  },
});
assert.equal(chosen.deal.id, sameValue.id);
assert.equal(chosen.selectionReason, 'automatic-openai-selection');
const weeklyApiPick = { ...weekly, selectionPolicyVersion: 2, dealId: sameValue.id, selectionReason: chosen.selectionReason };
assert.equal((await resolveWeeklyFeaturedSelection([weaker, strongest, sameValue], weeklyApiPick, daily, weekNow, {
  apiSelector: async () => { weeklyModelCalls++; return strongest.id; },
})).preserve, true);
assert.equal(weeklyModelCalls, 1);

// A stale, edited or pending digest message cannot replace the canonical live title.
const clipped = offer('clipped', 'Gratis Pizza mit Mozzare', { metaGraphCaption: 'Gratis Pizza mit Mozzarella für Gäste' });
const digest = { ...clipped, title: 'Gratis Pizza', metaGraphCaption: '' };
assert.equal(resolveDigestFeaturedDeal([clipped], digest), clipped);
assert.equal(resolveDigestFeaturedDeal([strongest], digest), null, 'a shared URL cannot replace a different ID');
assert.equal(resolveDigestFeaturedDeal([], digest), null);
assert.equal(resolveDigestFeaturedDeal([strongest], { ...strongest, title: clipped.title }), strongest);
const full = offer('full', '20 % auf Pizza und Pasta für alle Studierenden bis 19:00 Uhr');
assert.equal([...full.title].length, 60);
for (const kind of ['daily', 'weekly']) {
  const build = kind === 'daily' ? buildDailyFeaturedSnapshot : buildWeeklyFeaturedSnapshot;
  const rank = kind === 'daily' ? rankDailyFeaturedDeals : rankWeeklyFeaturedDeals;
  const pick = await buildLiveFeaturedPick([full], full.id, kind, weekNow);
  assert.equal(pick.title, full.title);
  assert.equal(build(full, { now: weekNow, manualPick: false }).title, full.title);
  for (const bad of [clipped, offer('social', 'Gratis Pizza #Wien'), offer('cut', 'Gratis Pizza mit'),
    offer('long', '25 % Rabatt auf Pizza und Pasta mit Beilagensalat und Getränk')]) {
    const eligibility = await getFeaturedDealEligibility(bad, kind, {now: weekNow, llmEnabled: true});
    assert.equal(eligibility.eligible, false);
    assert.equal(eligibility.llmActiveCheck, null);
    assert.equal(dailyFeaturedValue(bad), 0);
    assert.deepEqual(rank([bad], weekNow), []);
    assert.throws(() => build(bad, { now: weekNow }), /Titel/);
    await assert.rejects(buildLiveFeaturedPick([bad], bad.id, kind, weekNow), /Titel/);
    assert.equal(await selectAutomaticFeaturedDeal([bad], { kind, now: weekNow, pinnedId: bad.id,
      apiSelector: assert.fail }), null, 'no call without a safe candidate');
  }
  const fallback = await selectAutomaticFeaturedDeal([clipped, strongest], {
    kind, now: weekNow, pinnedId: clipped.id,
    apiSelector: async rows => {
      assert.deepEqual(rows.map(row => row.deal.id), [strongest.id]);
      return clipped.id;
    },
  });
  assert.equal(fallback.deal.id, strongest.id);
  assert.equal(fallback.selectionReason, 'automatic-rotation-fallback');
}
assert.equal((await resolveDailyFeaturedSelection([clipped, strongest],
  { ...daily, dealId: clipped.id, manualPick: true }, weekNow)).deal.id, strongest.id);
assert.equal((await resolveWeeklyFeaturedSelection([clipped, strongest],
  { ...weekly, dealId: clipped.id, manualPick: true }, null, weekNow)).deal.id, strongest.id);
const badConcert = { ...concert, title: 'Gratis Konzert mit' };
await assert.rejects(buildLiveFeaturedPick([badConcert], concert.id, 'weekly', concertNow), /Titel/);
assert.equal((await resolveWeeklyFeaturedSelection([badConcert, foodInConcertWeek], concertPick, null, concertNow)).deal.id,
  foodInConcertWeek.id, 'even the approved one-off event needs a complete title');

console.log('Featured deal selection checks passed.');
