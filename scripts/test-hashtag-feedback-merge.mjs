import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { upsertReviewFeedback } from '../scraper/deal-review-feedback.js';

const publisher = fileURLToPath(new URL('./commit-generated.mjs', import.meta.url));
const file = 'docs/deal-review-feedback.json';
const at = '2026-12-31T12:21:38.000Z';
const store = (...events) => ({ version: 1, updatedAt: at, events });
function dispatch(id, combined = false, review = false) {
  const originSource = combined ? 'Wien Deals Combined Graph' : 'Meta Instagram Hashtag API';
  const search = { sourceType: 'hashtag', sourceName: '#DönerWien', originSource };
  const deal = {
    id: 'meta-ig-' + id, url: 'https://' + (review ? 'm' : 'www') + '.instagram.com/reel/Test_' + id + '/',
    slackTs: '1798719698.' + String(id).padStart(6, '0'), slackThreadTs: '1798719696.111111',
    ...(review ? { socialFoodReview: true, graphDiscovery: search,
      originSource: combined ? 'Wien Deals Combined' : 'Meta Instagram Graph' }
    : { evidence: search, originSource }),
  };
  const event = upsertReviewFeedback(store(), deal, { slackSentAt: at, at }).events[0];
  assert.deepEqual(event.graphHashtagReceipt, { collector: combined ? 'combined' : 'meta',
    lane: review ? 'review' : 'standard', tag: 'dönerwien', at });
  return event;
}

// The entire Git race stays inside a disposable directory. Neither checkout
// shares config, index, refs, network protocols nor Actions output with CI.
function race(t, base, remote) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-feedback-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bot = path.join(root, 'bot'), other = path.join(root, 'other');
  const env = { PATH: process.env.PATH, HOME: root, GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test', GIT_COMMITTER_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.test',
    GIT_COMMITTER_EMAIL: 'test@example.test', SENTRY_DISABLED: '1' };
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (dir, data) => fs.writeFileSync(path.join(dir, file), JSON.stringify(data) + '\n');
  git('init', '--bare', '-b', 'main', 'origin.git');
  git('clone', 'origin.git', 'other');
  fs.mkdirSync(path.join(other, 'docs'));
  for (const [label, payload] of [['base', base], ['review', remote]]) {
    write(other, payload);
    git('-C', other, 'add', file);
    git('-C', other, 'commit', '-m', label);
    git('-C', other, 'push', 'origin', 'main');
    if (label === 'base') git('clone', 'origin.git', 'bot');
  }
  return (payload, skip = true) => {
    write(bot, payload);
    const args = [publisher, '--message', 'Dispatch', ...(skip ? ['--skip-conflicts'] : []), '--files', file];
    const result = spawnSync(process.execPath, args, { cwd: bot, env, encoding: 'utf8' });
    if (skip) assert.equal(result.status, 0, result.stderr);
    else assert.match(result.stderr, /Remote changed the same generated file/);
    const read = (...args) => git('-C', 'origin.git', ...args);
    return { data: JSON.parse(read('show', 'main:' + file)), head: read('rev-parse', 'main') };
  };
}

test('a concurrent approval, deletion and correction survive a stale dispatch and its retry', t => {
  const stale = dispatch(1), deleted = dispatch(2), concurrent = dispatch(3);
  const remote = { ...store({ ...stale, decision: 'approved', publicationStatus: 'published' }, concurrent,
    { ...dispatch(4), key: 'corrected:4' }), updatedAt: '2026-12-31T12:24:00.000Z', other: 'keep' };
  const publish = race(t, store(stale, deleted), remote);
  const fresh = [dispatch(10), dispatch(11, true), dispatch(12, false, true), dispatch(13, true, true)];
  const local = store(stale, { ...deleted, title: 'Edited locally' }, { ...concurrent, decision: 'rejected' },
    dispatch(4), { ...dispatch(5), slackTs: deleted.slackTs }, { ...dispatch(6), slackTs: concurrent.slackTs },
    ...fresh, { ...fresh[0], title: 'duplicate' }, { ...dispatch(14), slackTs: fresh[2].slackTs });
  assert.deepEqual(publish(local, false).data, remote);
  const first = publish(local);
  assert.deepEqual(first.data, { ...remote, events: [...remote.events, ...fresh] });
  assert.deepEqual(publish(local), first);
});

test('unsupported schemas, old records and invalid or conflicting receipts stay skipped', t => {
  const remote = store(dispatch(1));
  const publish = race(t, store(), remote);
  const valid = dispatch(2);
  const first = publish({ ...store(valid), version: 2 });
  assert.deepEqual(first.data, remote);
  const forged = [ { tag: '#wien' }, { collector: 'combined' }, { lane: 'review' },
    { at: 'invalid' }, { extra: 'unexpected' } ].map((change, i) => ({
    ...dispatch(10 + i), graphHashtagReceipt: { ...valid.graphHashtagReceipt, ...change },
  }));
  assert.deepEqual(publish(store(...forged, { ...valid, graphHashtagReceipt: undefined },
    { ...dispatch(20), slackTs: 'bad' }, { ...dispatch(21), slackTs: '1798711111.111111' },
    { ...dispatch(22), slackTs: valid.slackThreadTs }, { ...dispatch(23), postKey: 'instagram:other' },
    { ...dispatch(24), discoverySourceType: 'account' }, { ...dispatch(25), decision: 'approved' },
    { ...dispatch(26), publicationStatus: 'published' }, { ...dispatch(27), slackSentAt: '2026-12-30' },
    { ...dispatch(28, true, true), originSource: 'unknown' }, { ...dispatch(29), url: valid.url },
    { ...dispatch(30), discoverySourceName: ['#dönerwien'] })), first);
});
