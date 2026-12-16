import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { generatedDealImageKey, prepareGeneratedDealImagePreview } from '../scraper/generated-deal-images.js';
import {
  createCreditBudget, loadAiCreditPolicy, DEAL_IMAGE_GENERATION_MODEL, DEAL_IMAGE_GENERATION_URL,
  meteredImageUsageUsd, meteredUsageUsd, prepareFreeCreditCall,
} from '../scraper/ai-credit-budget.js';

const policy = loadAiCreditPolicy();
const now = Date.parse(policy.notBefore) + 10 * 86400000;
const month = 30 * 86400000;
const chat = 'https://api.openai.com/v1/chat/completions';
const key = 'a'.repeat(64), other = 'b'.repeat(64);
const astra = 'gpt-6.2-astra';
const usage = { input_tokens: 300, output_tokens: 1200, total_tokens: 1500,
  input_tokens_details: { text_tokens: 300, image_tokens: 0 } };
const reply = async () => Response.json({ status: 'completed', usage });
const post = body => ({ method: 'POST', body: JSON.stringify(body) });
const image = post({ model: DEAL_IMAGE_GENERATION_MODEL, n: 1, prompt: 'PRIVATE picture',
  size: '1536x1024', quality: 'high', complexity: 'high', output_format: 'jpeg', output_compression: 95, moderation: 'auto' });
function call(stage, id = key) {
  const dealPhotoJob = { key: id, stage };
  if (stage === 'image') return [DEAL_IMAGE_GENERATION_URL, image,
    { imageGenerationKey: id, dealPhotoJob, preserveDealCorrectionCapacity: true }];
  const review = stage === 'review';
  return [chat, post({ model: astra, max_tokens: 1400,
    response_format: { type: 'json_schema', json_schema: {
      name: review ? 'deal_photo_visual_review' : 'deal_photo_brief', strict: true, schema: { type: 'object' },
    } },
    messages: [{ role: 'user', content: review
      ? [{ type: 'text', text: 'PRIVATE product' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,PRIVATE' } }]
      : 'PRIVATE brief' }],
  }), { dealPhotoJob, preserveDealCorrectionCapacity: true }];
}
const prior = (usd, extra = {}) => ({ at: now - 1, status: 'settled', usd, dealPhotoJob: { key: other, stage: 'brief' }, ...extra });
function fixture(rows = [], transport = reply, initial = {}) {
  let state = { version: 1, pausedUntil: 0, creditPeriod: policy.periodId, reservations: rows, ...initial }, revision = 0;
  const store = {
    async read() { return { state: structuredClone(state), revision }; },
    async compareAndSwap(expected, next) {
      if (expected !== revision) return false;
      state = structuredClone(next);
      revision++;
      return true;
    },
  };
  let requests = 0;
  return {
    runner: (at = now, grant = policy) => createCreditBudget({ store, policy: grant, clock: () => at, allowAstraEnrichment: true,
      request: async (...args) => { requests++; return transport(...args); } }),
    get rows() { return state.reservations; },
    get requests() { return requests; },
  };
}

test('one AI photo links three reservations and exact receipts without storing input or changing the active model', async () => {
  const f = fixture();
  for (const stage of ['brief', 'image', 'review']) {
    const args = call(stage);
    await f.runner()(...args);
    const row = f.rows.at(-1);
    assert.deepEqual(row.dealPhotoJob, { key, stage });
    assert.equal(row.status, 'settled');
    assert.equal(row.estimatedUsd, prepareFreeCreditCall(args[0], args[1]).reservedUsd);
    assert.equal(row.model, stage === 'image' ? DEAL_IMAGE_GENERATION_MODEL : astra);
    assert.equal(row.usd, stage === 'image' ? meteredImageUsageUsd(usage)
      : meteredUsageUsd(astra, usage.input_tokens, usage.output_tokens));
  }
  assert.equal(f.requests, 3);
  assert.doesNotMatch(JSON.stringify(f.rows), /PRIVATE/);
});

test('the rolling $25 photo ceiling holds for every stage, including unresolved reservations, but never blocks unrelated work', async () => {
  for (const stage of ['brief', 'image', 'review']) {
    const args = call(stage);
    const ceiling = prepareFreeCreditCall(args[0], args[1]).reservedUsd;
    const full = fixture([prior(24), prior(1 - ceiling + 0.000001, { status: 'reserved' })]);
    await assert.rejects(full.runner()(...args), /photo-rolling-spend-limit/);
    assert.equal(full.requests, 0);
    await full.runner()(chat, post({ model: astra, messages: [{ role: 'user', content: 'unrelated' }] }));
    assert.equal(full.requests, 1);
    assert.equal(Object.hasOwn(full.rows.at(-1), 'dealPhotoJob'), false);
    const boundary = fixture([prior(25 - ceiling), { at: now, status: 'settled', usd: 99 }]);
    await boundary.runner()(...args);
    assert.equal(boundary.requests, 1);
  }
});

test('the 30-day window rolls across ledger periods without resetting the provider policy or deleting earlier receipts', async () => {
  const history = [prior(25, { at: now, creditPeriod: 'earlier-credit-period' })];
  const f = fixture(history);
  await assert.rejects(f.runner(now + month - 1)(...call('image')), /photo-rolling-spend-limit/);
  await f.runner(now + month)(...call('image'));
  assert.deepEqual(f.rows[0], history[0]);
  assert.equal(f.requests, 1);
  assert.equal(policy.providerGuard.monthlyLimitUsd, 100);
  assert.equal(policy.paidFallback, false);
  assert.equal(policy.providerGuard.autoReload, false);
});

test('competing reservations at the ceiling cannot both claim the remaining allowance', async () => {
  const f = fixture([prior(24)], async () => Response.json({}));
  const result = await Promise.allSettled([key, 'c'.repeat(64)].map(id => f.runner()(...call('image', id))));
  assert.equal(result.filter(r => r.reason?.budgetReason === 'photo-rolling-spend-limit').length, 1);
  assert.equal(f.requests, 1);
  assert.equal(f.rows.at(-1).status, 'reserved');
  assert.equal(f.rows.at(-1).usd, 1);
});

test('photo generation remains exactly one POST per key even after a timeout, lost cache or the rolling window', async () => {
  const f = fixture([], async () => { throw Error('timeout'); });
  await assert.rejects(f.runner()(...call('image')), /provider-transport-unavailable/);
  for (const stage of ['brief', 'image']) {
    await assert.rejects(f.runner(now + month)(...call(stage)), /image-generation-already-dispatched/);
  }
  assert.equal(f.requests, 1);
});

test('concurrent brief and review claims each allow a single bounded recovery after an hour', async () => {
  for (const stage of ['brief', 'review']) {
    const f = fixture();
    const results = await Promise.allSettled([f.runner()(...call(stage)), f.runner()(...call(stage))]);
    assert.equal(results.filter(r => r.reason?.budgetReason === 'photo-stage-retry-held').length, 1);
    await assert.rejects(f.runner(now + 3599999)(...call(stage)), /photo-stage-retry-held/);
    await f.runner(now + 3600000)(...call(stage));
    await assert.rejects(f.runner(now + month)(...call(stage)), /photo-stage-exhausted/);
    assert.equal(f.requests, 2);
  }
});

test('missing, zero and inconsistent receipts keep the full quote even after a provider success', async () => {
  for (const bad of [undefined, { ...usage, total_tokens: 9 }, { input_tokens: 0, output_tokens: 0, total_tokens: 0 }]) {
    const f = fixture([], async () => Response.json({ usage: bad }));
    for (const stage of ['brief', 'image', 'review']) {
      await f.runner()(...call(stage));
      assert.equal(f.rows.at(-1).status, 'reserved');
      assert.equal(f.rows.at(-1).usd, f.rows.at(-1).estimatedUsd);
    }
  }
});

test('invalid descriptors, stage mismatches and invalid stored metadata cannot dispatch', async () => {
  const f = fixture();
  for (const job of [null, {}, { stage: 'brief', key: 'PRIVATE' }, { stage: 'unknown', key },
    { stage: 'image', key }, { stage: 'review', key }, { stage: 'brief', key, prompt: 'PRIVATE' }]) {
    const [url, body] = call('brief');
    await assert.rejects(f.runner()(url, body, { dealPhotoJob: job }), /invalid-photo-job/);
  }
  await assert.rejects(f.runner()(DEAL_IMAGE_GENERATION_URL, image, { imageGenerationKey: key,
    dealPhotoJob: { key: other, stage: 'image' } }), /invalid-photo-job/);
  assert.equal(f.requests, 0);
  assert.equal(f.rows.length, 0);
  const bad = fixture([prior(1, { dealPhotoJob: { key: other, stage: 'image' } })]);
  await assert.rejects(bad.runner()(...call('image')), /invalid-photo-ledger/);
  assert.equal(bad.requests, 0);
});

test('existing shared provider, model and correction priority guards remain authoritative', async () => {
  const blocked = fixture([], reply, { pausedUntil: now + 60000 });
  await assert.rejects(blocked.runner()(...call('brief')), /storage-or-provider-pause/);
  const held = fixture([], reply, { modelPausedUntil: { [DEAL_IMAGE_GENERATION_MODEL]: now + 60000 } });
  await assert.rejects(held.runner()(...call('image')), /model-provider-pause/);
  const grant = { ...policy, mode: 'free-credit-only', periodLimitUsd: 100, requestLimitUsd: 1 };
  const near = fixture([{ at: now, status: 'settled', usd: 98.9 }]);
  await assert.rejects(near.runner(now, grant)(...call('image')), /pending-deal-correction-priority/);
  assert.equal(blocked.requests + held.requests + near.requests, 0);
});

test('real unlabelled generator accounts for all three stages and reuses the result without further spend', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-budget-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const previous = process.env.FREEFINDER_ASTRA_ENRICHMENT;
  t.after(() => {
    if (previous === undefined) delete process.env.FREEFINDER_ASTRA_ENRICHMENT;
    else process.env.FREEFINDER_ASTRA_ENRICHMENT = previous;
  });
  process.env.FREEFINDER_ASTRA_ENRICHMENT = '1';
  const deal = { id: 'fixture-donut', title: 'Gratis Donut', brand: 'Fixture Bakery',
    category: 'essen', url: 'https://example.test/donut', description: 'Ein Donut pro Person.' };
  const bytes = await sharp({ create: { width: 1536, height: 1024, channels: 3, background: '#ab7856' } }).jpeg().toBuffer();
  const f = fixture([], async (url, init) => {
    if (url === DEAL_IMAGE_GENERATION_URL) return Response.json({ data: [{ b64_json: bytes.toString('base64') }], usage });
    const body = JSON.parse(init.body);
    const outcome = body.text.format.name === 'deal_photo_brief'
      ? { eligible: true, visualSubject: 'A single ring donut', requiredFeatures: ['ring donut'], avoidFeatures: ['cake'] }
      : Object.fromEntries(body.text.format.schema.required.map(field => [field, true]));
    return Response.json({ status: 'completed', model: body.model, usage,
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(outcome) }] }] });
  });
  const options = { root, unlabelled: true, apiKey: 'offline', batch: { used: 0, paused: false },
    now: new Date(now), request: f.runner(), checkModelAccess: async () => true };
  const staged = await prepareGeneratedDealImagePreview(deal, options);
  assert.equal(staged.imagePreparationState, 'waiting-publication');
  const id = generatedDealImageKey(deal, { unlabelled: true });
  assert.deepEqual(f.rows.map(row => row.dealPhotoJob), ['brief', 'image', 'review'].map(stage => ({ key: id, stage })));
  assert.ok(f.rows.every(row => row.status === 'settled'));
  const ready = await prepareGeneratedDealImagePreview(deal, { ...options, cacheOnly: true, checkPreview: async () => true });
  assert.equal(ready.pendingDealImage?.generationKey, id);
  assert.equal(f.requests, 3);
});
