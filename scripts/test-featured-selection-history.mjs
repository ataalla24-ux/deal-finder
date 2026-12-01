import assert from 'node:assert/strict';
import { featuredSelectionHistory, recentFeaturedDealIds } from '../scraper/featured-selection-history.js';
import { resolveDailyFeaturedSelection, selectAutomaticFeaturedDeal } from '../scraper/set-daily-deal.js';
import { dailyFeaturedValue } from '../scraper/daily-featured-policy.js';

const now = new Date('2026-10-28T06:00:00Z');
const previous = { date: '2026-10-27', dealId: 'ikea', selectionHistory: [
  { date: '2026-10-27', dealId: 'ikea' }, { date: '2026-10-21', dealId: 'coffee' },
  { date: '2026-10-20', dealId: 'old' }, { date: '2026-10-29', dealId: 'future' },
  { date: '2026-02-30', dealId: 'invalid' }, { date: '2026-10-27', dealId: '' },
] };
const recent = recentFeaturedDealIds(previous, '2026-10-28');
assert.deepEqual([...recent], ['coffee', 'ikea']);
assert.deepEqual(featuredSelectionHistory(previous, { date: '2026-10-28', dealId: 'pizza' }, '2026-10-28'), [
  { date: '2026-10-21', dealId: 'coffee' }, { date: '2026-10-27', dealId: 'ikea' }, { date: '2026-10-28', dealId: 'pizza' },
]);
assert.throws(() => featuredSelectionHistory({}, {}, '2026-02-30'));
assert.deepEqual(featuredSelectionHistory(null, {}, '2026-10-28'), []);

const offer = (id, edits = {}) => ({ id, title: '1+1 Pizza gratis', description: 'Pizza zum Mitnehmen in Wien.',
  brand: 'Pizzeria', category: 'essen', type: 'gratis', url: 'https://pizzeria.example/pizza',
  dateConfidence: 'high', expiryKind: 'end', validUntil: '2026-11-10',
  pipelineLifecycle: { manualDecision: 'approved' }, ...edits });
const options = { kind: 'daily', now, llmEnabled: false, recentDealIds: recent };
const selected = await selectAutomaticFeaturedDeal([offer('ikea'), offer('pizza')], options);
assert.equal(selected?.deal.id, 'pizza');
assert.equal((await selectAutomaticFeaturedDeal([offer('ikea')], options))?.deal.id, 'ikea', 'the best verified offer may repeat');
const ranked = await selectAutomaticFeaturedDeal([offer('recurring', { dateConfidence: 'low', pubDate: now.toISOString() }),
  offer('verified', { pubDate: '2026-10-23T10:00:00Z' })], { ...options, recentDealIds: new Set() });
assert.equal(ranked?.deal.id, 'verified', 'an unverified offer must not become the daily deal');
assert.equal(await selectAutomaticFeaturedDeal([offer('alcohol', { title: 'Gratis Wein zur Pizza' })], options), null);
assert.equal(await selectAutomaticFeaturedDeal([offer('shoes', { category: 'shopping', title: '50 % auf Schuhe', description: 'Schuhe kaufen' })], options), null);

const weaker = offer('weak', { title: '10 % Rabatt auf Pizza', hot: true, votes: 300, pubDate: now.toISOString() });
const stronger = offer('strong', { title: 'Pizza für 6 € statt 15 €', type: 'rabatt', pubDate: '2026-10-22T12:00:00Z' });
assert(dailyFeaturedValue(stronger) > dailyFeaturedValue(weaker));
assert.equal((await selectAutomaticFeaturedDeal([weaker, stronger], { ...options, recentDealIds: new Set(['strong']) })).deal.id,
  'weak', 'an unseen verified offer outranks a recent repeat');
const current = { date: '2026-10-28', dealId: weaker.id, manualPick: false };
assert.equal((await resolveDailyFeaturedSelection([weaker, stronger], current, now)).deal.id, stronger.id);
assert.equal((await resolveDailyFeaturedSelection([weaker, stronger], { ...current, manualPick: true }, now)).deal.id, weaker.id);
assert.equal((await resolveDailyFeaturedSelection([{ ...weaker, validFrom: '2026-10-29' }, stronger], { ...current, manualPick: true }, now)).deal.id, stronger.id);
assert.equal((await resolveDailyFeaturedSelection([offer('a'), offer('b')],
  { ...current, dealId: 'b', selectionReason: 'automatic-strongest-verified', selectionPolicyVersion: 2 }, now)).preserve, true, 'same-day ties do not switch');

for (const change of [
  { validFrom: '2026-10-29' }, { validOn: '2026-10-29' }, { validUntil: '2026-10-27' },
  { expires: '2026-10-28T05:00:00Z' }, { dateConfidence: 'low' }, { validUntil: '2026-02-30' },
  { expiryKind: 'unknown' }, { title: 'Pizza mit 40 % Vollkornmehl' },
  { description: 'Gratis Pizza donnerstags.' }, { description: 'Gratis Pizza Mo–Di.' },
  { description: 'Aktion täglich bis 07:00 Uhr.' }, { description: 'Aktuelle Gültigkeit nicht bestätigt.' },
  { description: 'Aktion täglich bis 07:00.' },
  { description: 'Nur mit personalisiertem Code.' }, { campaignId: 'ad-1' }, { hidden: true },
  { title: 'Pizza für 12 €' },
]) assert.equal(await selectAutomaticFeaturedDeal([offer('bad', change)], options), null, JSON.stringify(change));
assert.equal((await selectAutomaticFeaturedDeal([offer('wed', { description: 'Einlösbar Mo–Sa, 11:00 bis 19:00 Uhr.' })], options)).deal.id,
  'wed', 'a verified offer with a later window today is eligible');
assert.equal((await selectAutomaticFeaturedDeal([offer('vienna', { validOn: '2026-10-29', validUntil: '2026-10-29' })],
  { ...options, now: new Date('2026-10-28T23:10:00Z') })).deal.id, 'vienna', 'offer day follows Vienna, not UTC');
assert(dailyFeaturedValue(offer('fixed', { title: '25 % Rabatt auf Pizza' })) > dailyFeaturedValue(offer('max', { title: 'Bis zu 60 % auf Pizza' })));
assert(dailyFeaturedValue(offer('public', { title: '10 € Rabatt ab 20 € für Pizza' })) >
  dailyFeaturedValue(offer('new', { title: '10 € Rabatt ab 20 € für Pizza, nur für Neukunden' })));
assert.equal(dailyFeaturedValue(offer('paid-menu', { title: 'Burger, Pommes & Gratis-Donut für 5,50 €' })), 28,
  'a complimentary extra cannot turn the entire paid menu into a free offer');

const alternative = offer('alt', { title: '25 % Rabatt auf Pizza', approvedAt: now.toISOString() });
const recentWinner = { date: '2026-10-27', dealId: stronger.id };
let modelCalls = 0;
const apiSelector = async (ranked, context) => {
  modelCalls++;
  assert.equal(context.kind, 'daily');
  assert.deepEqual(ranked.map(row => row.deal.id), [alternative.id, weaker.id]);
  return weaker.id;
};
const fromApi = await resolveDailyFeaturedSelection([weaker, stronger, alternative, offer('expired', { validUntil: '2026-10-27' })],
  recentWinner, now, { apiSelector });
assert.equal(fromApi.deal.id, weaker.id, 'the API chooses among verified, unseen offers even if it disagrees with the scorer');
assert.equal(fromApi.selectionReason, 'automatic-openai-selection');
const apiPick = { selectionPolicyVersion: 2, date: current.date, dealId: weaker.id, selectionReason: fromApi.selectionReason };
assert.equal((await resolveDailyFeaturedSelection([stronger, weaker, alternative], apiPick, now, { apiSelector })).preserve, true);
assert.equal((await resolveDailyFeaturedSelection([stronger, weaker, alternative], { ...current, manualPick: true }, now,
  { apiSelector })).deal.id, weaker.id);
assert.equal(modelCalls, 1, 'repeated runs and a valid manual override do not request another model choice');
const modelFailure = await resolveDailyFeaturedSelection([stronger, weaker, alternative], recentWinner, now, {
  apiSelector: async () => 'not-live', weekly: { week: '2026-10-26', dealId: alternative.id },
});
assert.equal(modelFailure.deal.id, weaker.id, 'fallback rotates and avoids the current weekly pick');
assert.equal(modelFailure.selectionReason, 'automatic-rotation-fallback');
assert.equal((await resolveDailyFeaturedSelection([stronger], recentWinner, now, { apiSelector: async () => '' })).deal.id,
  stronger.id, 'a sole eligible deal can repeat');
console.log('Featured history, actual value and Vienna availability checks passed.');
