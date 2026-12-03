import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { cachedSourceReview, loadSourceReviewCache, rememberSourceReview, reviewClockContext,
  reviewFingerprint, saveSourceReviewCache } from '../scraper/source-review-cache.js';
import { prepareFreeCreditCall, loadAiCreditPolicy } from '../scraper/ai-credit-budget.js';
import { liveReviewRequest, reviewLiveDealBatches } from './review-live-deals-llm.mjs';
import { getFeaturedDealEligibility } from '../scraper/set-daily-deal.js';

const now = new Date('2026-10-23T10:00:00Z');
const cache = () => ({ version: 1, entries: {} });
const row = id => ({ id, brand: 'Testlokal', title: 'Pizza für 5 €', description: 'Pizza für 5 € bis 30.11.2026.',
  category: 'essen', url: `https://example.com/${id}`, validUntil: '2026-11-30',
  targetEvidence: { status: 'ok', page: { title: 'Pizza für 5 €' } } });
const response = rows => ({ parsed: { reviews: rows.map(deal => ({ dealID: deal.id, decision: 'keep',
  reason: 'ok', confidence: 0.95, message: 'Konkretes Angebot.', suggestion: '', proposedPatch: {} })) },
  usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } });

test('unchanged live deals reuse decisions across runs without charging old tokens', async () => {
  const store = cache();
  let calls = 0;
  const classify = async rows => { calls++; return response(rows); };
  const first = await reviewLiveDealBatches([row('a'), row('b'), row('c')], { cache: store, now, chunkSize: 2, classify });
  assert.equal(calls, 2);
  const second = await reviewLiveDealBatches([row('a'), row('b'), row('c')], {
    cache: store, now: new Date('2026-10-24T10:00:00Z'), chunkSize: 2, classify });
  assert.equal(calls, 2);
  assert.deepEqual(second.reviews, first.reviews);
  assert.equal(second.stats.aiCalls, 0);
  assert.equal(second.stats.cachedDeals, 3);
  assert.equal(second.usage.total_tokens, 0);
  assert.equal(second.stats.reusedReviews[0].reviewedAt, now.toISOString());
});

test('changed copy, source evidence, model and original untruncated terms invalidate affected deals', async () => {
  for (const change of [
    input => { input[0].title = 'Pizza für 6 €'; },
    input => { input[0].targetEvidence.page.title = 'Aktion beendet'; },
  ]) {
    const store = cache(); let calls = 0;
    const classify = async rows => { calls++; return response(rows); };
    const input = [row('a'), { ...row('b'), brand: 'Kino', title: 'Kinokarte' },
      { ...row('c'), brand: 'Buchladen', title: 'Buchrabatt' }];
    await reviewLiveDealBatches(input, { cache: store, now, chunkSize: 2, classify });
    change(input);
    const next = await reviewLiveDealBatches(input, { cache: store, now, chunkSize: 2, classify });
    assert.equal(calls, 3);
    assert.equal(next.stats.aiReviewedDeals, 1);
    assert.equal(next.stats.cachedDeals, 2);
  }
  const store = cache(); let calls = 0;
  const classify = async rows => { calls++; return response(rows); };
  await reviewLiveDealBatches([row('a')], { cache: store, now, classify });
  await reviewLiveDealBatches([row('a')], { cache: store, now, classify, model: 'gpt-6.2-astra' });
  await reviewLiveDealBatches([row('a')], { cache: store, now, classify, originals: [{ ...row('a'), description: 'Changed full condition beyond the compact preview' }] });
  assert.equal(calls, 3);
  const dated = cache(); let dateCalls = 0;
  const full = [{ ...row('a'), description: 'Nur heute, vollstaendige Bedingung ausserhalb der kompakten Vorschau.' }];
  const dateClassify = async rows => { dateCalls++; return response(rows); };
  await reviewLiveDealBatches([row('a')], { cache: dated, now, originals: full, classify: dateClassify });
  await reviewLiveDealBatches([row('a')], { cache: dated, now: new Date('2026-10-24T10:00:00Z'), originals: full, classify: dateClassify });
  assert.equal(dateCalls, 2, 'temporal conditions outside compact text are also rechecked');
});

test('new comparison context, stale entries and errors never masquerade as cache hits', async () => {
  const store = cache(); let calls = 0;
  const classify = async rows => { calls++; return response(rows); };
  await reviewLiveDealBatches([row('a')], { cache: store, now, classify });
  await reviewLiveDealBatches([row('a'), row('duplicate')], { cache: store, now, classify });
  await reviewLiveDealBatches([row('a')], { cache: store, now: new Date('2026-10-26T10:00:00Z'), classify });
  assert.equal(calls, 3);
  const failed = cache();
  for (let i = 0; i < 2; i++) {
    const result = await reviewLiveDealBatches([row('a')], { cache: failed, now,
      classify: async () => { throw Error('temporary model outage'); } });
    assert.equal(result.errors.length, 1);
    assert.equal(result.stats.cachedDeals, 0);
  }
  assert.equal(Object.keys(failed.entries).length, 0);
  const partial = await reviewLiveDealBatches([row('a'), row('b')], { cache: failed, now,
    classify: async rows => response(rows.slice(0, 1)) });
  assert.equal(partial.stats.uncachedIncompleteGroups, 1);
  assert.equal(partial.reviews[0].dealID, 'a');
  assert.equal(Object.keys(failed.entries).length, 0);
});

test('expiry, publication age, relative schedules and missing evidence force fresh temporal decisions', () => {
  for (const input of [
    { validUntil: '2026-10-23' }, { validUntil: '2026-10-23T12:00:00Z' },
    { validUntil: '2026-11-30', publishedAt: '2026-10-16T12:00:00Z' },
    { validUntil: '2026-11-30', description: 'Nur heute' },
    { validUntil: '2026-11-30', description: 'Jeden Dienstag' },
    { validUntil: '2026-11-30', targetEvidence: null },
    { validUntil: '2026-11-30', targetEvidence: { status: 'blocked' } },
    { title: 'Kaffee für 2 €' },
  ]) assert.notDeepEqual(reviewClockContext(input, now), reviewClockContext(input, new Date('2026-10-24T14:00:00Z')));
});

test('corrupt, future-dated, tampered and schema-invalid cache entries fail closed; storage is bounded', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'freefinder-review-cache-'));
  try {
    const file = path.join(temp, 'cache.json');
    fs.writeFileSync(file, '{broken');
    const store = loadSourceReviewCache(file);
    const key = reviewFingerprint({ a: 1, b: 2 });
    assert.equal(key, reviewFingerprint({ b: 2, a: 1 }));
    rememberSourceReview(store, key, { ok: true }, now);
    const options = { now, validate: value => value.ok === true };
    assert.ok(cachedSourceReview(store, key, options));
    assert.equal(cachedSourceReview(store, key, { ...options, now: new Date(now.getTime() - 1) }), null);
    assert.equal(cachedSourceReview(store, key, { ...options, validate: () => false }), null);
    store.entries[key].result.ok = false;
    assert.equal(cachedSourceReview(store, key, { ...options, validate: () => true }), null);
    delete store.entries[key].result;
    assert.equal(cachedSourceReview(store, key, { ...options, validate: () => true }), null);
    for (let i = 0; i < 300; i++) rememberSourceReview(store, `${i}`, { ok: true }, now);
    saveSourceReviewCache(file, store, now);
    assert.equal(Object.keys(loadSourceReviewCache(file).entries).length, 256);
    saveSourceReviewCache(file, store, new Date('2026-10-27T10:00:00Z'));
    assert.equal(Object.keys(loadSourceReviewCache(file).entries).length, 0);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('weekly reuse still reads fresh source evidence and stops at changes, six hours or expiry', async () => {
  const old = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'offline-fixture-not-a-real-key';
  try {
    const store = cache(); let requests = 0; let inspections = 0;
    let heading = 'Pizza für 5 €';
    const options = { now, cache: store,
      inspectUrl: async () => { inspections++; return { status: 200, contentHints: { title: heading } }; },
      request: async () => { requests++; return Response.json({ choices: [{ message: {
        content: JSON.stringify({ decision: 'active', confidence: 0.95, reason: 'Beleg bestätigt das Angebot.' }) } }] }); } };
    const first = await getFeaturedDealEligibility(row('weekly'), 'weekly', options);
    assert.equal(first.eligible, true);
    const second = await getFeaturedDealEligibility(row('weekly'), 'weekly', options);
    assert.equal(second.llmActiveCheck.cacheHit, true);
    assert.equal(requests, 1); assert.equal(inspections, 2);
    heading = 'Pizza für 6 €';
    await getFeaturedDealEligibility(row('weekly'), 'weekly', options);
    assert.equal(requests, 2);
    await getFeaturedDealEligibility(row('weekly'), 'weekly', { ...options, now: new Date('2026-10-23T16:00:00Z') });
    assert.equal(requests, 3);
    const ended = await getFeaturedDealEligibility({ ...row('weekly'), expires: '2026-10-22' }, 'weekly', options);
    assert.equal(ended.eligible, false);
    assert.equal(requests, 3);
  } finally {
    if (old === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = old;
  }
});

test('weekly blocked evidence, inactive responses and API errors are never reused', async () => {
  const old = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'offline-fixture-not-a-real-key';
  try {
    for (const mode of ['blocked', 'inactive', 'error']) {
      const store = cache(); let requests = 0;
      const options = { now, cache: store,
        inspectUrl: async () => ({ status: mode === 'blocked' ? 403 : 200,
          blockedByProtection: mode === 'blocked', contentHints: { title: 'Pizza fuer 5 Euro' } }),
        request: async () => { requests++;
          if (mode === 'error') throw Error('offline model outage');
          return Response.json({ choices: [{ message: { content: JSON.stringify({
            decision: mode === 'inactive' ? 'inactive' : 'active', confidence: 0.95, reason: 'Offline test.' }) } }] });
        } };
      await getFeaturedDealEligibility(row('weekly'), 'weekly', options);
      const again = await getFeaturedDealEligibility(row('weekly'), 'weekly', options);
      assert.notEqual(again.llmActiveCheck?.cacheHit, true);
      assert.equal(requests, 2);
      assert.equal(Object.keys(store.entries).length, 0);
    }
  } finally {
    if (old === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = old;
  }
});


test('insertion and reorder preserve independent decisions; duplicates compare across batch boundaries', async () => {
  const store = cache();
  const calls = [];
  const classify = async (rows, _now, comparisons) => {
    calls.push({ ids: rows.map(row => row.id), comparisons });
    return response(rows);
  };
  const cinema = { ...row('kino'), title: 'Kinoeintritt', brand: 'Kino' };
  const books = { ...row('buch'), title: 'Buchrabatt', brand: 'Buchladen' };
  await reviewLiveDealBatches([cinema, row('pizza'), books], { cache: store, classify, now, chunkSize: 1 });
  calls.length = 0;
  const second = await reviewLiveDealBatches([books, row('pizza2'), cinema, row('pizza')], { cache: store, classify, now, chunkSize: 1 });
  assert.deepEqual(second.reviews.map(value => value.dealID), ['buch', 'pizza2', 'kino', 'pizza']);
  assert.equal(second.stats.cachedDeals, 2);
  assert.deepEqual(calls.map(call => call.ids), [['pizza2'], ['pizza']]);
  assert.equal(calls[0].comparisons[0].id, 'pizza');
  assert.equal(calls[1].comparisons[0].id, 'pizza2');
  calls.length = 0;
  await reviewLiveDealBatches([row('pizza'), cinema, books, row('pizza2')], { cache: store, classify, now, chunkSize: 2 });
  assert.equal(calls.length, 0);
});

test('unrelated rows cannot be returned or cached as duplicate targets', async () => {
  const store = cache();
  const result = await reviewLiveDealBatches([row('a')], { cache: store, now, classify: async rows => {
    const result = response(rows);
    Object.assign(result.parsed.reviews[0], { reason: 'duplicate', decision: 'remove', duplicateDealID: 'other' });
    return result;
  } });
  assert.equal(result.reviews.length, 0);
  assert.equal(result.stats.uncachedIncompleteGroups, 1);
  assert.equal(Object.keys(store.entries).length, 0);
});

test('stable undated and still-blocked sources are reused within 72h and removals remain day-sensitive', async () => {
  const fixture = { ...row('x'), validUntil: '', targetEvidence: { status: 'blocked' } };
  const dayTwo = new Date(+now + 86400000);
  for (const decision of ['flag', 'remove']) {
    const store = cache();
    const classify = async rows => {
      const result = response(rows);
      Object.assign(result.parsed.reviews[0], { decision, reason: decision === 'remove' ? 'expired' : 'weak_evidence' });
      return result;
    };
    await reviewLiveDealBatches([fixture], { cache: store, now, classify });
    const later = await reviewLiveDealBatches([fixture], { cache: store, now: dayTwo, classify });
    assert.equal(later.stats.cachedDeals, decision === 'remove' ? 0 : 1);
  }
});


test('live cache keeps generic current copy and young posts but rechecks actual temporal boundaries', () => {
  const base = { description: 'Dieser Coupon ist Teil der aktuellen Angebote.', publishedAt: '2026-10-20T08:00:00Z' };
  const clock = (input, at) => reviewClockContext(input, new Date(at), { liveFeedReview: true });
  const first = '2026-10-23T10:00:00Z';
  const later = '2026-10-24T10:00:00Z';
  assert.deepEqual(clock(base, first), clock(base, later));
  assert.notDeepEqual(clock(base, first), clock(base, '2026-10-27T12:00:00Z'));
  for (const description of ['Nur diesen Monat', 'Noch 2 Tage', 'Heute gratis', 'Jeden Dienstag']) {
    assert.notDeepEqual(clock({ ...base, description }, first), clock({ ...base, description }, later));
  }
});


test('real schema and escaped target evidence determine review batches without a monetary cap', async () => {
  const items = Array.from({ length: 24 }, (_, i) => ({
    ...row('escaped-' + i), description: 'Ü"'.repeat(155), targetEvidence: { status: 'ok',
      page: { title: 'Zitat', textSnippet: 'Ü"'.repeat(380), description: 'Ü'.repeat(310) } },
  }));
  const endpoint = 'https://api.openai.com/v1/chat/completions';
  const policy = loadAiCreditPolicy();
  assert.equal(policy.mode, 'provider-enforced');
  assert.equal(policy.requestLimitUsd, null);
  for (const model of ['gpt-6.2-astra', 'gpt-6.2-sol']) {
    const sizes = [];
    const output = await reviewLiveDealBatches(items, { now, model, classify: async (batch, date, candidates, chosenModel) => {
      const request = liveReviewRequest(batch, date, candidates, chosenModel);
      const { reservedUsd, init } = prepareFreeCreditCall(endpoint, request);
      assert.equal(chosenModel, model);
      assert.ok(reservedUsd > 0);
      assert.ok(Buffer.byteLength(init.body) <= 80000);
      sizes.push(batch.length);
      return response(batch);
    } });
    assert.deepEqual(output.errors, []);
    assert.equal(output.reviews.length, items.length);
    assert.ok(sizes.length > 1);
  }
});

test('oversize comparison neighbourhoods preserve factual reviews and disclose unmatched duplicate context', async () => {
  const items = Array.from({ length: 64 }, (_, i) => ({ ...row('peer-' + i), title: 'Ö'.repeat(180),
    brand: 'Ä'.repeat(85), location: 'Ö'.repeat(150), description: 'Ü'.repeat(350) }));
  const store = cache();
  const result = await reviewLiveDealBatches(items, { cache: store, now, model: 'gpt-6.2-astra',
    chunkSize: 1, classify: async (batch, _date, peers) => {
      assert.equal(peers.length, 0);
      assert.deepEqual(batch[0].duplicateCandidateIDs, []);
      return response(batch);
    } });
  assert.equal(result.errors.length, 0);
  assert.equal(result.reviews.length, items.length);
  assert.equal(result.stats.deferredDuplicateDealIDs.length, items.length);
  assert.equal(Object.keys(store.entries).length, 0);
});

test('83 selected, one transport failure and a halted run cannot become 83 completed reviews', async () => {
  const deals = Array.from({ length: 83 }, (_, i) => ({ id: 'item-' + i, title: 'Artikel ' + i,
    brand: 'Brand ' + i, url: 'https://example.com/' + i }));
  let calls = 0;
  const result = await reviewLiveDealBatches(deals, { now, classify: async () => {
    calls++;
    throw Object.assign(Error('PRIVATE url or credential'), { haltBatch: true });
  } });
  assert.equal(calls, 1);
  assert.equal(result.stats.aiReviewedDeals, 0);
  assert.equal(result.stats.attemptedDeals, 6);
  assert.equal(result.stats.failedDeals, 6);
  assert.equal(result.stats.deferredDeals, 77);
  assert.equal(result.stats.status, 'degraded');
  assert.equal(result.stats.freshnessMet, false);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  assert.deepEqual(result.reviews, []);
  assert.equal(Object.keys(result.cache.entries).length, 0);
});

test('partial validation counts only unambiguous rows and preserves cache-only freshness', async () => {
  const deals = ['a', 'b', 'c'].map(row);
  const partial = await reviewLiveDealBatches(deals, { now, classify: async rows => response(rows.slice(0, 1)) });
  assert.equal(partial.stats.aiReviewedDeals, 1);
  assert.equal(partial.stats.failedDeals, 2);
  assert.equal(partial.stats.attemptedDeals, 3);
  assert.equal(partial.stats.deferredDeals, 0);
  assert.equal(partial.stats.freshnessMet, false);
  const first = await reviewLiveDealBatches(deals, { now, classify: async rows => response(rows) });
  const reused = await reviewLiveDealBatches(deals, { now, cache: first.cache, classify: () => assert.fail() });
  assert.equal(reused.stats.cachedDeals, 3);
  assert.equal(reused.stats.attemptedDeals, 0);
  assert.equal(reused.stats.status, 'complete');
  assert.equal(reused.stats.freshnessMet, true);
});

test('the normal CLI saves a degraded report before failing; an intentionally keyless run skips', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-review-outcome-'));
  try {
    for (const dir of ['scripts','docs']) fs.mkdirSync(path.join(temp,dir));
    const cli = 'scripts/review-live-deals-llm.mjs';
    fs.copyFileSync(path.join(root, cli),path.join(temp,cli));
    fs.symlinkSync(path.join(root,'scraper'),path.join(temp,'scraper'));
    const utility = 'scripts/live-deal-llm-patch-utils.mjs';
    fs.symlinkSync(path.join(root,utility),path.join(temp,utility));
    fs.writeFileSync(path.join(temp,'docs/deals.json'),JSON.stringify({deals:[row('a'),row('b')]}));
    fs.writeFileSync(path.join(temp,'offline.mjs'), "globalThis.fetch = () => { throw Error('Forbidden network'); };");
    for (const [key,required] of [['offline-fixture',false],['',false],['',true]]) {
      const run = spawnSync(process.execPath,['--import','./offline.mjs',cli],{cwd:temp,encoding:'utf8',
        env:{ SENTRY_DISABLED:'1', DEAL_REVIEW_TARGET_EVIDENCE:'0', OPENAI_API_KEY:key, ENABLE_LIVE_DEAL_LLM_REVIEW:required ? '1' : '0' }});
      const report = JSON.parse(fs.readFileSync(path.join(temp,'docs/live-deal-llm-review.json')));
      assert.equal(run.status,key || required ? 1 : 0,run.stderr);
      assert.equal(report.status,key || required ? 'degraded' : 'skipped');
      assert.equal(report.freshnessMet,false);
      assert.equal(report.attemptedDeals,0);
      assert.equal(report.deferredDeals,2);
      assert.equal(report.completedDeals,0);
      assert.equal(report.reviewedDeals,0);
      assert.match(run.stdout,/0 newly reviewed/);
      assert.doesNotMatch(JSON.stringify(report),/offline-fixture|Forbidden network/);
      if (required) assert.deepEqual(report.reviewCache.failures,[{phase:'admission',code:'missing-api-key',deals:2}]);
      if (key) assert.deepEqual(report.reviewCache.failures,[{phase:'admission',code:'shared-github-storage-unavailable',deals:2}]);
    }
    const workflow = fs.readFileSync(path.join(root,'.github/workflows/validate-live-deals.yml'),'utf8');
    const maintenance = workflow.indexOf('name: Commit validated live deals');
    const review = workflow.indexOf('id: llm_review');
    const capture = workflow.indexOf('name: Capture source-bound review results');
    const publish = workflow.indexOf('name: Persist completed LLM evidence in the short writer job');
    const requireReview = workflow.indexOf('name: Require completed live LLM review');
    assert.ok(maintenance > 0 && review > maintenance && capture > review && publish > capture && requireReview > publish);
    assert.match(workflow.slice(review, capture), /continue-on-error: true/,
      'partial model completion must still preserve completed evidence');
    assert.match(workflow.slice(review, capture), /ENABLE_LIVE_DEAL_LLM_REVIEW: \$\{\{ vars\.ENABLE_LIVE_DEAL_LLM_REVIEW \}\}/);
    assert.match(workflow.slice(publish, requireReview), /commit-generated\.mjs --live-review-checkpoint-only/);
    assert.match(workflow.slice(requireReview), /report\.freshnessMet !== true \|\| report\.status !== 'complete'/,
      'the final gate must verify current reconciled coverage after checkpoint publication');
  } finally { fs.rmSync(temp,{force:true,recursive:true}); }
});
