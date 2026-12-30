import test from 'node:test';
import assert from 'node:assert/strict';
import { districtAccountReads } from '../scraper/vienna-district-accounts.js';

const now = new Date('2026-12-30T06:00:00Z');
const zero = Array(24).fill(0);
const account = (district, username = 'lokal_' + district) => ({
  username, accountType: 'merchant',
  merchants: [{ rotationDistrict: district, postcode: String(1000 + district * 10),
    profileEvidenceKind: 'directory-tag', observedAt: now.toISOString(), profileObservedAt: now.toISOString() }],
});
const source = (at = now.toISOString()) => ({
  updatedAt: at, checkpoint: { lastAttemptAt: at, lastSuccessfulAt: at, resumeAfter: '' },
  report: { pages: 1, uniquePosts: 0, incomplete: false, stopReason: 'exhausted' }, rows: [],
});
function count(accounts, sources, date = now) {
  const discovery = { generatedAt: date.toISOString(), accounts };
  const scan = { sources: Object.fromEntries(accounts.map((a, i) => ['account:' + a.username, sources[i]])) };
  return districtAccountReads(discovery, scan, date);
}

test('one slot per district, per-account deduplication and complete scans with no posts', () => {
  const accounts = Array.from({ length: 23 }, (_, i) => account(i + 1));
  accounts[1].merchants[0].postcode = '';
  accounts[1].merchants[0].profileEvidenceKind = 'directory-and-website-link';
  accounts.push(account(1), account(23, 'extra.cafe'));
  const sources = accounts.map(() => source());
  sources[1].report.stopReason = 'age-window';
  sources[2].report.stopReason = 'known-pages';
  sources[2].report.uniquePosts = 1;
  sources[2].rows.push({ id: '1' });
  const original = JSON.stringify([accounts, sources]);
  assert.deepEqual(count(accounts, sources), [0, ...Array(22).fill(1), 2]);
  assert.equal(JSON.stringify([accounts, sources]), original);
});

test('uses Vienna midnight in winter and summer, excluding future and invalid receipts', () => {
  for (const [at, before, during] of [
    [now, '2026-12-29T22:59:59.999Z', '2026-12-29T23:00:00Z'],
    [new Date('2027-07-02T03:00:00Z'), '2027-07-01T21:59:59.999Z', '2027-07-01T22:00:00.000Z'],
  ]) {
    const accounts = [account(1), account(2), account(3)];
    for (const a of accounts) Object.assign(a.merchants[0], { observedAt: during, profileObservedAt: during });
    const counts = count(accounts, [source(before), source(during), source(new Date(+at + 1).toISOString())], at);
    assert.deepEqual(counts, [0, 0, 1, ...Array(21).fill(0)]);
  }
  for (const date of ['2026-12-30T05:30:00', '2026-12-29T24:00:00Z', '2026-12-30', 123, null])
    assert.deepEqual(count([account(1)], [source(date)]), zero);
});

test('does not count partial reads, failed retries, cached replays or missing evidence', () => {
  for (const change of [
    s => { s.report.incomplete = true; }, s => { s.report.cacheHit = true; },
    s => { s.report.pages = 0; }, s => { s.report.stopReason = 'page-error'; },
    s => { s.report.uniquePosts = 1; }, s => { s.checkpoint.resumeAfter = 'pending'; },
    s => { s.checkpoint.lastSuccessfulAt = '2026-12-30T05:50:00Z'; },
    s => { s.updatedAt = '2026-12-30T05:50:00Z'; },
    s => { delete s.checkpoint; }, s => { delete s.report; }, s => { delete s.rows; },
  ]) {
    const s = source();
    change(s);
    assert.deepEqual(count([account(11)], [s]), zero, String(change));
  }
});

test('excludes missing, stale, blocked and ambiguous merchant identities', () => {
  for (const change of [
    a => { a.merchants = []; }, a => { a.accountType = 'creator'; },
    a => { a.blockedByModeration = true; }, a => { a.username = 'not a handle'; },
    a => { a.merchants.push(account(12).merchants[0]); },
    a => { a.merchants[0].postcode = '1220'; }, a => { a.merchants[0].rotationDistrict = 24; },
    a => { a.merchants[0].profileEvidenceKind = 'mention'; },
    a => { a.merchants[0].observedAt = '2026-12-30T06:00:01Z'; },
    a => { a.merchants[0].profileObservedAt = '2026-10-30T06:00:00Z'; },
  ]) {
    const a = account(11);
    change(a);
    assert.deepEqual(count([a], [source()]), zero, String(change));
  }
  assert.deepEqual(count([account(11, 'same'), account(12, 'same')], [source(), source()]), zero);
});

test('missing optional inputs and unrelated hashtag scans return zeroes', () => {
  const discovery = { generatedAt: now.toISOString(), accounts: [null, account(11)] };
  const scan = { sources: { 'account:lokal_11': source() } };
  for (const bad of [null, undefined, {}, [], false]) {
    assert.deepEqual(districtAccountReads(bad, scan, now), zero);
    assert.deepEqual(districtAccountReads(discovery, bad, now), zero);
  }
  assert.deepEqual(districtAccountReads(discovery, scan, new Date('invalid')), zero);
  assert.deepEqual(districtAccountReads({ ...discovery, generatedAt: '2026-11-01T00:00:00Z' }, scan, now), zero);
  assert.deepEqual(districtAccountReads(discovery, { sources: { 'hashtag:lokal_11': source() } }, now), zero);
});
