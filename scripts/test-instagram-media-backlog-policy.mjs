import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeMediaBacklog, saveMediaBacklog, mediaRetryDeferred, noteMediaAttempt,
} from '../scraper/instagram-media-backlog.js';
import { entryMediaPriority } from '../scraper/instagram-media-evidence.js';

const now = new Date('2026-12-17T15:00:00Z');
const hour = 3600000;
const at = h => new Date(+now + h * hour);
const config = { maxOrganicAgeWithExpiryDays: 7 };
function row(id = 'one', age = 1, caption = 'Pizza in Wien') {
  return {
    item: { id, caption, timestamp: at(-age).toISOString(), media_type: 'IMAGE',
      media_url: 'https://scontent.cdninstagram.com/photo.jpg?sig=old' },
    context: { sourceType: 'account', account: { verifiedVienna: false } },
  };
}
const save = (items, when = now, cache = {}, gate) =>
  saveMediaBacklog(items, cache, when, config, gate, entry => entryMediaPriority(entry, when) > -1000);
const failure = (status = 503, mediaRetryAt) => ({
  retryableFailure: true, errors: ['media HTTP ' + status + ' after 3 attempts'], mediaRetryAt,
});
function attempt(entry, evidence, when = now) {
  entry.mediaLastAttemptAt = when.toISOString();
  noteMediaAttempt(entry, evidence, when);
}

test('only true post-age expirations count, not invalid dates, future timestamps or duplicate receipts', () => {
  const old = row('old', 169);
  const attempted = { ...row('tried', 170), mediaLastAttemptAt: at(-4).toISOString() };
  const malformed = row('malformed');
  malformed.item.timestamp = 'unknown';
  const result = mergeMediaBacklog([], [old, attempted, old, row('edge', 168), row('future', -1), malformed, null], now);
  assert.equal(result.invalid, 3);
  assert.equal(result.expired, 2);
  assert.equal(result.expiredUnattempted, 1);
  assert.deepEqual(result.expiredIds, ['old', 'tried']);
  assert.equal(result.resumed, 1);
  assert.deepEqual(result.entries.map(r => r.item.id), ['edge']);
});

test('age or eligibility filters beat pending AI and retry metadata; ambiguous offers older than 72h stay eligible', () => {
  const records = [
    row('unknown', 120), row('old', 169), row('blocked', 3, '20 % Rabatt auf Wein in Wien'),
    row('expired', 120, '20 % Rabatt auf Burger bis 15.12.2026 in Wien'),
    row('future', 120, '20 % Rabatt auf Burger bis 20.12.2026 in Wien'), row('resolved'),
  ];
  for (const entry of records) {
    entry.item._mediaEvidence = { aiPending: true };
    attempt(entry, failure(403));
  }
  const saved = save(records, now, {}, entry => entry.item.id !== 'resolved');
  assert.deepEqual(saved.map(r => r.item.id), ['unknown', 'future']);
});

test('a provider deadline survives signed URL rotation and fresh duplicate contexts without reusing an old decision', () => {
  const one = row();
  one.item._mediaEvidence = { ai: { isDeal: true }, ocrText: 'old evidence' };
  attempt(one, failure(429, at(36).toISOString()));
  one.mediaRetry.privateHeader = 'secret';
  const prior = save([one]);
  const live = row();
  live.item.media_url = 'https://scontent.cdninstagram.com/photo.jpg?sig=fresh';
  live.item.caption = 'Neue Speisekarte in Wien';
  const other = structuredClone(live);
  other.context.sourceType = 'hashtag';
  other.context.account.verifiedVienna = true;
  const { entries, resumed, retryDeferred } = mergeMediaBacklog([live, other], prior, at(1));
  assert.equal(resumed, 0);
  assert.equal(retryDeferred, 1);
  for (const entry of entries) {
    assert.ok(mediaRetryDeferred(entry, at(35)));
    assert.ok(!mediaRetryDeferred(entry, at(36)));
    assert.equal(entry.item._mediaEvidence, undefined);
  }
  const saved = save(entries, at(1), { one: { ai: { isDeal: true }, contentKey: 'old' } });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].item.media_url, live.item.media_url);
  assert.equal(saved[0].item.caption, live.item.caption);
  assert.equal(saved[0].context.account.verifiedVienna, true);
  assert.deepEqual(saved[0].mediaRetry, { attempts: 1, until: at(36).toISOString() });
  assert.doesNotMatch(JSON.stringify(saved), /old evidence|isDeal|secret|sig=old/);
});

test('an active hold is not extended by an idle run or a fresh API entry and other IDs sharing a URL can progress', () => {
  const item = row();
  attempt(item, failure(401));
  const first = save([item]);
  const { entries, retryDeferred } = mergeMediaBacklog([row('unrelated')], first, at(2));
  assert.equal(retryDeferred, 1);
  assert.ok(!mediaRetryDeferred(entries[0], at(2)));
  assert.ok(mediaRetryDeferred(entries[1], at(2)));
  noteMediaAttempt(entries[1], failure(401), at(2));
  assert.deepEqual(save(entries, at(2))[1].mediaRetry, first[0].mediaRetry);
  const resumed = mergeMediaBacklog([], first, at(6));
  assert.equal(resumed.retryDeferred, 0);
  assert.equal(resumed.resumed, 1);
});

test('bounded exponential waits count completed media failures only and reset after success', () => {
  for (const [status, sequence] of [[401,[6,12,24,24]], [403,[6,12,24,24]], [429,[6,12,24,24]], [503,[1,2,4,8,16,24,24]]]) {
    let one = row(), elapsed = 0;
    for (const wait of sequence) {
      attempt(one, failure(status), at(elapsed));
      assert.equal(one.mediaRetry.until, at(elapsed + wait).toISOString());
      assert.ok(one.mediaRetry.attempts <= 6);
      one = mergeMediaBacklog([], save([one], at(elapsed)), at(elapsed + wait)).entries[0];
      elapsed += wait;
    }
    attempt(one, { aiPending: true, retryableFailure: false }, at(elapsed));
    assert.equal(one.mediaRetry, undefined);
    attempt(one, failure(503), at(elapsed + 1));
    assert.equal(one.mediaRetry.attempts, 1);
    assert.equal(one.mediaRetry.until, at(elapsed + 2).toISOString());
  }
});

test('an explicit Retry-After wins even if error text was truncated, without extending the seven-day horizon', () => {
  const entry = row();
  attempt(entry, { errors: [], mediaRetryAt: at(240).toISOString() });
  const saved = save([entry]);
  assert.equal(saved[0].mediaRetry.until, at(240).toISOString());
  const expired = mergeMediaBacklog([], saved, at(168));
  assert.equal(expired.expired, 1);
  assert.equal(expired.retryDeferred, 0);
  assert.equal(expired.entries.length, 0);
});

test('a failed attempt on one copy is retained on the preferred duplicate and clears once successfully processed', () => {
  const preferred = row(), selected = row();
  preferred.context.account.verifiedVienna = true;
  attempt(selected, failure(403));
  const first = save([preferred, selected]);
  assert.equal(first[0].context.account.verifiedVienna, true);
  assert.equal(first[0].mediaLastAttemptAt, now.toISOString());
  assert.equal(first[0].mediaRetry.attempts, 1);
  const { entries } = mergeMediaBacklog([row(), row()], first, at(6));
  attempt(entries[1], { aiPending: true }, at(6));
  const saved = save(entries, at(6), { one: { aiPending: true } });
  assert.equal(saved[0].mediaRetry, undefined);
  assert.equal(saved[0].mediaLastAttemptAt, at(6).toISOString());
  assert.equal(save(entries, at(6), { one: { ai: { isDeal: false } } }).length, 0);
});
