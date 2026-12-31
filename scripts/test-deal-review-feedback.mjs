import assert from 'node:assert/strict';

import {
  normalizeReviewFeedbackStore,
  resolveHumanReviewDecision,
  reviewFeedbackKey,
  upsertReviewFeedback,
} from '../scraper/deal-review-feedback.js';

const deal = {
  id: 'food-1',
  url: 'https://www.instagram.com/reel/DealPost1/?igsh=tracking',
  title: 'Gratis Kaffee',
  category: 'kaffee',
  ownerUsername: 'foodiewien',
  sourceAccountType: 'creator',
  scoutUsername: 'foodiewien',
  merchantUsername: 'testcafe',
  slackTs: '123.456',
};

assert.equal(reviewFeedbackKey(deal), 'instagram:DealPost1');
assert.deepEqual(
  resolveHumanReviewDecision({
    botUserId: 'BOT',
    reactions: [
      { name: 'white_check_mark', users: ['U1'] },
      { name: 'x', users: ['U2'] },
    ],
  }),
  { decision: 'rejected', user: 'U2', source: 'reaction-scan' },
  'a rejection wins in fallback scans when both reactions exist',
);
assert.deepEqual(
  resolveHumanReviewDecision({
    botUserId: 'BOT',
    reactions: [{ name: 'x', users: ['U2'] }],
    eventReaction: 'white_check_mark',
    eventUser: 'U1',
  }),
  { decision: 'approved', user: 'U1', source: 'targeted-event' },
  'the exact targeted reaction event reflects the newest explicit decision',
);

let store = upsertReviewFeedback(normalizeReviewFeedbackStore(), deal, {
  slackSentAt: '2026-08-31T08:00:00Z',
  at: '2026-08-31T08:00:00Z',
});
store = upsertReviewFeedback(store, deal, {
  decision: 'approved',
  user: 'U1',
  decisionSource: 'targeted-event',
  publicationStatus: 'validator-blocked',
  validationReasons: ['missing expiry'],
  at: '2026-08-31T08:03:00Z',
});
assert.equal(store.events.length, 1);
assert.equal(store.events[0].decision, 'approved');
assert.equal(store.events[0].publicationStatus, 'validator-blocked');
assert.equal(store.events[0].slackSentAt, '2026-08-31T08:00:00.000Z');
assert.deepEqual(store.events[0].validationReasons, ['missing expiry']);

console.log('deal review feedback tests passed');

import { hashtagDelivery } from '../scraper/instagram-hashtag-delivery.js';

// Delivery is independent of collection, status edits and repeated reports.
const at = '2027-01-30T23:01:00.000Z';
const asOf = new Date('2027-01-30T23:04:00Z');
const sent = (time, id, fields = {}) => ({
  ...deal, id, url: 'https://instagram.com/p/' + id + '/', slackTs: (Date.parse(time) / 1000).toFixed(6),
  slackThreadTs: '1798719612.123456', originSource: 'Meta Instagram Hashtag API',
  evidence: { sourceType: 'hashtag', sourceName: '#wienessen' }, ...fields,
});
const record = (time, id, fields) => upsertReviewFeedback({}, sent(time, id, fields),
  { slackSentAt: time, at: time }).events[0];
const firstCard = sent(at,'Winner');
const receipt = upsertReviewFeedback({}, firstCard, { slackSentAt: at });
const edit = upsertReviewFeedback(receipt, { ...firstCard,
  evidence: { sourceType: 'hashtag', sourceName: '#wien' } },
  { decision: 'approved', publicationStatus: 'published', at: asOf }).events[0];
assert.equal(edit.graphHashtagReceipt.tag, 'wienessen');
const review = record('2027-01-30T22:59:00Z', 'Other', {
  originSource: 'Wien Deals Combined', socialFoodReview: true, evidence: {},
  graphDiscovery: { originSource: 'Wien Deals Combined Graph', sourceType: 'hashtag', sourceName: '#DönerWien' },
});
assert.equal(review.discoverySourceName, '');
const pre = record('2026-12-30T11:00:00Z','Earlier');
delete pre.graphHashtagReceipt;
const old = { ...pre, discoverySourceName: undefined, discoverySourceType: undefined };
const future = record('2027-02-01T10:01:00Z','Future');
const sample = [
  edit, edit, { ...edit, slackTs: edit.slackTs.replace('000000', '100000') },
  { ...edit, key: 'instagram:Same', postKey: 'instagram:Same', url: 'https://instagram.com/p/Same/' },
  review, old, future,
  record('2027-01-30T23:02:00Z', 'Account', { caption: '#wien', evidence: {sourceType:'account', sourceName:'@wien'} }),
  record('2027-01-30T23:03:00Z', 'Header', {slackThreadTs: (Date.parse('2027-01-30T23:03:00Z') / 1000).toFixed(6)}),
  record('2027-01-30T23:03:10Z', 'Unconfirmed', {slackTs: ''}),
  record('2027-01-30T23:03:20Z', 'OtherOrigin', {originSource: 'Meta Instagram Business Discovery'}),
  record('2027-01-30T23:03:30Z', 'ForgedReview', {socialFoodReview: true, graphDiscovery: review.graphHashtagReceipt}),
  { ...future, slackTs: '1800000001.000000' }, null,
];
const stats = hashtagDelivery(sample, asOf);
assert.deepEqual(stats, hashtagDelivery(sample, asOf));
assert.equal(stats.rows.length, 30);
assert.equal(stats.day, '2027-01-31');
assert.equal(stats.from, '2027-01-02');
assert.equal(stats.selected.history.delivered, 2);
assert.equal(stats.selected.today.delivered, 1);
assert.equal(stats.selected.today.foodPublished, 1);
assert.equal(stats.selected.sinceStart.combined, 1);
assert.equal(stats.selected.sinceStart.review, 1);
assert.equal(stats.selected.last30Days.standard, 1);
assert.equal(stats.unknown.history.delivered, 1);
assert.equal(stats.rows.find(r => r.tag === 'dönerwien').last30Days.review, 1);
assert.equal(stats.rows.find(r => r.tag === 'wienessen').history.foodApproved, 1);
assert.equal(stats.rows.find(r => r.tag === 'wien').history.delivered, 0);
assert.doesNotMatch(JSON.stringify(stats), /instagram:|Winner|https:|slackTs|slackThreadTs|foodiewien/);
assert.equal(hashtagDelivery([pre], asOf).selected.history.delivered, 1);
assert.equal(hashtagDelivery([pre], asOf).selected.last30Days.delivered, 0);
assert.equal(hashtagDelivery(undefined, asOf).available, false);
const repost = { ...review, offerKey: edit.offerKey };
assert.equal(hashtagDelivery([edit, repost], asOf).selected.sinceStart.firstOffers, 1);
console.log('Verified Graph hashtag cards, review decisions, Vienna dates and deduplication');
