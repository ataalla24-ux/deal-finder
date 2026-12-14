import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rankTikTokPreviews } from '../scraper/tiktok-preview-ranking.js';

const now = new Date('2026-12-14T11:00:00Z');
const card = (id, dateLabel, text = '1+1 Bubble Tea #Wien') => Object.freeze({
  url: 'https://www.tiktok.com/@fixture/video/' + id, text, dateLabel,
});
const rank = (cards, options) => rankTikTokPreviews(cards, { now, ...options });

test('recent local offer intent outranks price, stale and incomplete cards without changing them', () => {
  const unknown = card(1, '');
  const old = card(2, 'Vor 8 T.');
  const price = card(3, 'Vor 2 Std.', 'Nur 3,50 € in 1070');
  const unrelated = card(4, 'heute', 'Konzert in Wien');
  const strong = card(5, 'Vor 6 T.');
  const other = card(6, 'Gestern', 'Kostenloser Eintritt in Salzburg');
  const cards = Object.freeze([unknown, old, price, unrelated, strong, other]);
  const result = rank(cards, { maxPosts: 2 });
  assert.deepEqual(result, { selected: [strong, price], recentCount: 4, recentLocalOfferCount: 2, staleCount: 1 });
  assert.equal(result.selected[0], strong);
  assert.deepEqual(rank(cards).selected, [strong, price, other, unknown, unrelated]);
});

test('German and English relative labels retain within-week order and ties', () => {
  const cards = ['Vor 6 T.', '2d ago', 'Vor 2 Tagen', 'Vor 1 Tag', 'Vor 2\u00a0Std.', '5h', '3 min ago',
    'Vor 1 W.', 'Vor 7 T.', 'Vor 2 Wochen', 'Vor 1 Monat', '1y ago'].map((label, i) => card(i, label));
  const { selected, recentCount, staleCount } = rank(cards);
  assert.equal(recentCount, 7);
  assert.equal(staleCount, 3);
  assert.deepEqual(selected, [4, 5, 6, 3, 1, 2, 0, 7, 8].map(i => cards[i]));
});

test('Vienna midnight and year rollover handle month-day and German dates without a process timezone assumption', () => {
  const cards = ['12-31', '01-01', '2026-12-24', '31.12.2026', '25.12.', '2027-01-02'].map((label, i) => card(i, label));
  const result = rank(cards, { now: new Date('2026-12-31T23:15:00Z') });
  assert.equal(result.recentCount, 3);
  assert.equal(result.staleCount, 1);
  assert.deepEqual(result.selected, [1, 0, 3, 4, 5].map(i => cards[i]));
});

test('a calendar day overlapping the seven-day cut-off stays eligible across daylight saving', () => {
  // 30 Mar 00:30 CEST, a week earlier was 22 Mar 23:30 CET.
  const cards = ['2026-03-21', '2026-03-22', '2026-03-23'].map((label, i) => card(i, label));
  assert.deepEqual(rank(cards, { now: new Date('2026-03-29T22:30:00Z') }), {
    selected: [cards[2], cards[1]], recentCount: 1, recentLocalOfferCount: 1, staleCount: 1,
  });
});

test('invalid, future, ambiguous and caption dates never claim recency', () => {
  const cards = ['2026-02-29', '13-32', '2026-12-15', '12/13/26', '99:99', 'Vor 2 T. gültig bis 12-14',
    '1+1', '14-12-2026', '12-07', '9'.repeat(1000), null, undefined].map((label, i) =>
    card(i, label, 'Wien gratis heute 2026-12-14'));
  assert.deepEqual(rank(cards), { selected: cards, recentCount: 0, recentLocalOfferCount: 0, staleCount: 0 });
});

test('Vienna hashtags and district postcodes work without treating shipping, contests and lookalikes as local offers', () => {
  const cards = [
    '1+1 #Wien', '2 für 1 #Vienna', 'freier Eintritt 1010', '50 % Rabatt in 1230', 'Gratis Kaffee in 1100',
    'Free admission Vienna, VA', 'Gratis Versand Wien', 'Eintritt frei Wiener Neustadt', '€5 1240', 'Sugar-free #Wien',
    'Gewinnspiel gratis Pizza Wien',
  ].map((text, i) => card(i, 'today', text));
  assert.equal(rank(cards).recentLocalOfferCount, 5);
  assert.deepEqual(rank(cards).selected.slice(0, 5), cards.slice(0, 5));
});

test('only the first 1200 cards are processed, recent late hits compete and selection stays bounded', () => {
  const cards = Array.from({ length: 1201 }, (_, i) => card(i, i >= 1199 ? 'Vor 2 T.' : undefined));
  assert.equal(rank(cards).selected.length, 16);
  assert.equal(rank(cards).recentCount, 1);
  assert.equal(rank(cards).selected[0], cards[1199]);
  assert.equal(rank(cards, { maxPosts: 1200 }).selected.length, 20);
  assert.equal(rank(cards, { maxPosts: 0 }).selected.length, 0);
  assert.equal(rank(cards, { maxPosts: -1 }).selected.length, 0);
  assert.equal(rank(cards, { maxPosts: Infinity }).selected.length, 0);
  assert.deepEqual(rank([null, {}, { url: '' }]).selected, []);
  assert.deepEqual(rank(cards, { now: new Date('invalid') }).selected, []);
});
