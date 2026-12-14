import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runSignedIn } from './run-tiktok-signed-in.mjs';

function fixture(t) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-preview-test-'));
  fs.mkdirSync(path.join(workDir, 'Browser'), { mode: 0o700 });
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const time = Math.floor(Date.now() / 1000) - 3600;
  const post = {
    url: 'https://www.tiktok.com/@cafemilano/video/' + ((BigInt(time) << 32n) | 1n),
    caption: 'Zweiter Kaffee gratis bei Cafe Milano. Kaiserstraße 105, 1070 Wien.',
    createTime: new Date(time * 1000).toISOString(),
  };
  const result = { posts: [post], errors: [], stop: null, previewCount: 1200, queryCount: 32, videoCount: 1 };
  const log = [];
  const calls = [];
  const configs = [];
  const options = {
    workDir, log: value => log.push(value),
    open: async () => ({ pages: () => [{}], close: async () => {} }),
    collect: async (_page, config) => { configs.push(config); return result; },
    api: (url, body) => { calls.push({ url, body }); return { workflow_run_id: 123 }; },
  };
  const file = name => path.join(workDir, name);
  return { options, file, result, post, log, calls, configs };
}

test('probe stays small and audit exercises the full scan without dispatch, cursor change or preview persistence', async t => {
  const { options, calls, file, configs, log } = fixture(t);
  await runSignedIn('probe', options);
  await runSignedIn('audit', options);
  assert.deepEqual(configs.map(v => [v.previewFirst, v.keywords.length, v.maxPosts]), [[false, 1, 3], [true, 48, 16]]);
  assert.equal(calls.length, 0);
  assert.equal(log.at(-1).offerPosts, 1);
  const state = JSON.parse(fs.readFileSync(file('run-state.json')));
  assert.equal(state.previewCursor, 0);
  assert.deepEqual(state.checked, {});
  assert.doesNotMatch(JSON.stringify({ state, log }), /Milano|tiktok\.com/i);
});

test('one bounded original batch, matching receipt, hash-based skip across handles and no duplicate POST', async t => {
  const { options, calls, file, configs, result, post } = fixture(t);
  result.posts.push({ ...post, url: post.url + '?extra' }, { ...post, caption: '' });
  await runSignedIn('run', options);
  assert.equal(calls.length, 1);
  const sent = JSON.parse(calls[0].body.inputs.browsed_posts);
  assert.deepEqual(sent, { version: 1, posts: [{ ...post, createTime: Date.parse(post.createTime) / 1000 }] });
  assert.deepEqual(JSON.parse(fs.readFileSync(file('pending-posts.json'))), { runId: 123 });
  result.posts = [];
  options.api = (url, body) => {
    assert.ok(url.endsWith('/runs/123'));
    assert.equal(body, undefined);
    return { id: 123, run_attempt: 1, head_branch: 'main', event: 'workflow_dispatch',
      path: '.github/workflows/tiktok-deals.yml', display_title: 'TikTok browser candidate import',
      status: 'completed', conclusion: 'success' };
  };
  await runSignedIn('run', options);
  assert.ok(configs[1].skipVideo(post.url.replace('cafemilano', 'different')));
  assert.equal(fs.existsSync(file('pending-posts.json')), false);
  assert.notDeepEqual(configs[0].keywords, configs[1].keywords);
});

test('interrupted dispatch is held for review before any further POST or browser visit', async t => {
  const { options, configs, log } = fixture(t);
  options.api = () => { throw Error('unconfirmed-post'); };
  await assert.rejects(runSignedIn('run', options), /unconfirmed-post/);
  await runSignedIn('run', options);
  assert.equal(configs.length, 1);
  assert.equal(log.at(-1).status, 'github-receipt-review');
});

test('a late refusal prevents sending partial originals or another query before the deadline', async t => {
  const { options, configs, calls, result, log } = fixture(t);
  const nextRetryAt = new Date(Date.now() + 7200000).toISOString();
  result.stop = { reason: 'search-response-refused', nextRetryAt };
  await runSignedIn('run', options);
  await runSignedIn('run', options);
  assert.equal(configs.length, 1);
  assert.deepEqual(log.at(-1), { status: 'browser-cooldown', nextRetryAt });
  assert.equal(calls.length, 0);
});

test('reports the skipped search separately from the verified pending batch', async t => {
  const { options, file, result, calls } = fixture(t);
  Object.assign(result, { previewCount: 1148, queryCount: 31, errors: [{ reason: 'normal-search-controls-unavailable' }] });
  await runSignedIn('run', options);
  const saved = JSON.parse(fs.readFileSync(file('run-state.json')));
  assert.equal(saved.status, 'completed-with-skipped-search');
  assert.equal(saved.skippedSearches, 1);
  assert.equal(saved.previewCursor, 31);
  assert.equal(calls.length, 1);
});

test('an interrupted grid preserves only public URLs locally and keeps logs and GitHub clean', async t => {
  const { options, file, result, post, log, calls, configs } = fixture(t);
  const entry = { at: Date.now() - 1000, url: post.url };
  result.stop = { reason: 'normal-search-controls-unavailable', detail: 'visible-dialog', control: 'fill-search' };
  result.pendingOriginals = [{ ...entry, caption: 'sensitive-preview' }];
  await runSignedIn('run', options);
  const saved = JSON.parse(fs.readFileSync(file('run-state.json')));
  assert.equal(saved.searchInterruption, 'visible-dialog');
  assert.equal(saved.searchControl, 'fill-search');
  assert.deepEqual(saved.pendingOriginals, [entry]);
  assert.equal(fs.statSync(file('run-state.json')).mode & 0o077, 0);
  assert.doesNotMatch(JSON.stringify(log), /sensitive-preview|cafemilano|tiktok\.com/);
  assert.equal(calls.length, 0);
  result.stop = null;
  result.posts = [];
  await runSignedIn('run', options);
  assert.deepEqual(configs[1].pendingOriginals, [entry]);
  assert.equal(JSON.parse(fs.readFileSync(file('run-state.json'))).pendingOriginals, undefined);
  assert.equal(calls.length, 0);
});

test('non-public fields in a persisted batch cannot reach the workflow', async t => {
  const { options, file, calls, post } = fixture(t);
  const batch = { version: 1, posts: [{ ...post, createTime: Date.parse(post.createTime) / 1000, extra: true }] };
  fs.writeFileSync(file('pending-posts.json'), JSON.stringify({ batch }), { mode: 0o600 });
  await runSignedIn('run', options);
  assert.equal(calls.length, 0);
});

test('a verification pause outlives the normal link cache without losing unprocessed links or changing age',async t=>{
  const {options,configs,file,post,result,log,calls}=fixture(t);
  const entry={url:post.url,at:Date.now()-33*3600000};
  const nextRetryAt=new Date(Date.now()-8*3600000).toISOString();
  fs.writeFileSync(file('run-state.json'),JSON.stringify({
    status:'access-challenge',nextRetryAt,pendingOriginals:[{...entry,caption:'must not survive'}],
  }),{mode:0o600});
  result.posts=[];
  result.remainingOriginals=[entry];
  await runSignedIn('run',options);
  assert.deepEqual(configs[0].pendingOriginals,[entry]);
  assert.equal(configs[0].resumeAfter,nextRetryAt);
  const state=JSON.parse(fs.readFileSync(file('run-state.json')));
  assert.deepEqual(state.pendingOriginals,[entry]);
  assert.equal(state.pendingResumeAfter,nextRetryAt);
  assert.doesNotMatch(JSON.stringify(log),/survive|tiktok\.com/);
  assert.equal(calls.length,0);
});
