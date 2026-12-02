import assert from 'node:assert/strict';
import { checkRemovalIntent } from './check-deal-removal-intent.mjs';

const requestId = 'c0d0a000-1234-4321-9abc-123456789abc';
const env = { DEAL_REMOVAL_REQUEST_ID: requestId, COMMUNITY_SYNC_TOKEN: 'offline-only',
  DEAL_MODERATION_ID: 'deal-1', DEAL_MODERATION_URL: 'https://merchant.example/offer' };
const intent = { active: true, requestId, dealId: env.DEAL_MODERATION_ID, dealUrl: env.DEAL_MODERATION_URL };
let reads = 0;
const mock = data => async (url, init) => {
  reads++;
  assert.equal(new URL(url).hostname, 'freefinder-referrals.freefinder-stefan.workers.dev');
  assert.equal(new URL(url).searchParams.get('request_id'), requestId);
  assert.equal(init.redirect, 'error');
  return Response.json(data);
};
assert.equal((await checkRemovalIntent({ env: {}, fetchImpl: () => assert.fail('legacy must not fetch') })).active, true);
assert.equal((await checkRemovalIntent({ env, fetchImpl: mock(intent) })).active, true);
for (const reason of ['superseded', 'completed', 'cancelled']) {
  assert.equal((await checkRemovalIntent({ env, fetchImpl: mock({ active: false, reason }) })).active, false);
}
for (const reason of ['missing', 'invalid', 'unavailable']) {
  await assert.rejects(checkRemovalIntent({ env, fetchImpl: mock({ active: false, reason }) }), /cannot yet/);
}
for (const changed of [{ dealId: 'other' }, { dealUrl: 'https://other.example/' }, { requestId: 'other' }]) {
  await assert.rejects(checkRemovalIntent({ env, fetchImpl: mock({ ...intent, ...changed }) }), /mismatch/);
}
await assert.rejects(checkRemovalIntent({ env, fetchImpl: mock({}) }), /Invalid/);
await assert.rejects(checkRemovalIntent({ env, fetchImpl: async () => new Response('', { status: 503 }) }), /503/);
await assert.rejects(checkRemovalIntent({ env, fetchImpl: async () => { throw Error('network unavailable'); } }), /network/);
await assert.rejects(checkRemovalIntent({ env: { ...env, COMMUNITY_SYNC_TOKEN: '' }, fetchImpl: () => assert.fail('no credential') }), /credential/);
await assert.rejects(checkRemovalIntent({ env: { ...env, DEAL_MODERATION_IDS: 'other' }, fetchImpl: () => assert.fail('broad target') }), /single targets/);
console.log(`Removal intent guard passed (legacy, exact identity, cancellation, unavailable storage, transport faults; ${reads} mock reads).`);
