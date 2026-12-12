import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readViennaTikTokFocusHandles } from '../scraper/tiktok-vienna-focus.js';

const now = new Date('2026-12-12T11:00:00.000Z');
const fresh = '2026-12-11T15:00:00.000Z';
const old = '2026-04-04T15:00:00.000Z';
const future = '2026-12-14T15:00:00.000Z';
const home = 'https://cafe.example/';
const key = 'node/12345';

function approval(handle = 'merchant.wien', index = 0) {
  const id = '77106354798839923' + String(index).padStart(2, '0');
  return {
    key: 'tiktok:video:' + id, postKey: 'tiktok:video:' + id, dealId: 'approved-' + index,
    url: 'https://www.tiktok.com/@' + handle + '/video/' + id,
    ownerUsername: handle, brand: 'Lokales Café', category: 'essen',
    decision: 'approved', publicationStatus: 'published', validationReasons: [],
    slackSentAt: fresh, decidedAt: fresh, updatedAt: fresh,
  };
}

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'vienna-tiktok-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const docs = path.join(root, 'docs');
  mkdirSync(docs);
  mkdirSync(path.join(root, 'reviews'));
  const save = (name, value) => writeFileSync(path.join(root, name), JSON.stringify(value));
  const read = () => readViennaTikTokFocusHandles(docs, { now });
  const moderation = values => save('docs/deal-moderation.json', {
    hiddenDeals: [], blockedIds: [], blockedUrls: [], blockedProviders: [], blockedText: [], ...values,
  });
  const feedback = events => save('docs/deal-review-feedback.json', { version: 1, updatedAt: fresh, events });
  function site({ handle = 'cafe_wien', profile, branch, website, evidence, registry } = {}) {
    const url = 'https://www.tiktok.com/@' + handle;
    save('reviews/vienna-coverage-registry.json', {
      schemaVersion: 1, generatedAt: fresh, businesses: [{ id: 'm', name: 'Wiener Café', branchIds: [key] }],
      branches: [{ id: key, sourceUrl: 'https://www.openstreetmap.org/' + key, sourceIds: ['p', 'w'],
        category: 'coffee', postcode: '1120', directoryObservedAt: fresh, businessId: 'm', ...branch }],
      sources: [
        { id: 'p', platform: 'tiktok', roles: ['profile'], branchIds: [key], url,
          provenance: ['website-profile-link'], lastSeenAt: fresh, ...profile },
        { id: 'w', platform: 'website', roles: ['homepage'], branchIds: [key], url: home,
          accessBasis: 'successful-website-response', ...website },
      ], ...registry,
    });
    save('reviews/vienna-merchant-website-state.json', { [home]: { lastSuccessfulAt: fresh, coverageLinkEvidence: {
      basis: 'same-merchant-host-response', pageUrl: home, observedAt: fresh, socialLinks: { tiktok: [url] }, ...evidence,
    } } });
  }
  moderation({});
  return { docs, save, read, moderation, feedback, site };
}

test('historical approvals supply only unique lowercase query terms before website leads', t => {
  const { read, feedback, site } = fixture(t);
  feedback([approval('Merchant.Wien'), approval('merchant.wien', 1)]);
  assert.deepEqual(read(), ['merchant.wien']);
  site();
  assert.deepEqual(read(), ['merchant.wien', 'cafe_wien']);
  site({ handle: 'merchant.wien' });
  assert.deepEqual(read(), ['merchant.wien']);
});

test('rejects mismatched, unconfirmed, stale or subsequently removed posts', t => {
  const { read, feedback } = fixture(t);
  for (const change of [
    { ownerUsername: 'someone_else' }, { postKey: 'unrelated' }, { publicationStatus: 'pending' },
    { decision: 'rejected' }, { category: 'shopping' }, { validationReasons: ['review'] },
    { url: approval().url + '?p=1' }, { url: approval().url + '\n' },
    { slackSentAt: old, decidedAt: old }, { decidedAt: future }, { updatedAt: '2026-02-31T12:00:00.000Z' },
  ]) {
    feedback([{ ...approval(), ...change }]);
    assert.deepEqual(read(), []);
  }
  feedback([approval(), { ...approval(), publicationStatus: 'removed' }]);
  assert.deepEqual(read(), []);
});

test('requires a current reciprocal food branch and matching successful primary website link', t => {
  const { read, site } = fixture(t);
  site();
  assert.deepEqual(read(), ['cafe_wien']);
  for (const changes of [
    { registry: { generatedAt: future } }, { branch: { sourceIds: ['w'] } }, { branch: { category: 'drinks' } },
    { branch: { postcode: '8010' } }, { branch: { directoryObservedAt: old } }, { branch: { address: 'https://other.invalid' } },
    { branch: { sourceUrl: 'https://www.openstreetmap.org.attacker.com/node/12345' } },
    { profile: { provenance: ['directory-tag'] } }, { profile: { lastSeenAt: old } },
    { website: { branchIds: ['node/55'] } }, { website: { accessBasis: 'no-success-proven' } },
    { evidence: { observedAt: old } }, { evidence: { socialLinks: { tiktok: ['https://www.tiktok.com/@someone'] } } },
    { evidence: { pageUrl: 'https://cafe.example.private.test/' } }, { evidence: { pageUrl: 'https://user@cafe.example/' } },
    { website: { url: 'https://127.0.0.1/' } },
  ]) {
    site(changes);
    assert.deepEqual(read(), []);
  }
});

test('self accounts, excluded providers and malformed handles do not produce query terms', t => {
  const { read, site, feedback } = fixture(t);
  for (const name of ['freefinder.at', 'free_finder_wien', 'vorteilsclub.wien', 'vorteilsclubwien',
    'query #wien', 'a/b', 'x@y', 'cafe..wien', 'example.', 'a\n', '12345678', 'z'.repeat(25)]) {
    site({ handle: name });
    feedback([approval(name)]);
    assert.deepEqual(read(), []);
  }
});

test('both sources respect removals, provider blocks and missing or invalid moderation', t => {
  const { read, save, site, feedback, moderation } = fixture(t);
  feedback([approval()]);
  site();
  moderation({ hiddenDeals: [{ id: approval().dealId }], blockedProviders: ['cafe_wien'] });
  assert.deepEqual(read(), []);
  moderation({ blockedUrls: [approval().url, 'https://www.tiktok.com/@cafe_wien'] });
  assert.deepEqual(read(), []);
  save('docs/deal-moderation.json', {});
  assert.deepEqual(read(), []);
});

test('malformed optional feeds cannot interrupt the original scan or the other source', t => {
  const { read, feedback, site } = fixture(t);
  feedback([approval()]);
  site({ branch: { postcode: { toString: 0 } } });
  assert.deepEqual(read(), ['merchant.wien']);
  feedback([{ ...approval(), title: { toString: 0 } }]);
  assert.deepEqual(read(), []);
  site();
  assert.deepEqual(read(), ['cafe_wien']);
});

test('caps the amount of retrospective data that can compete with fresh search terms', t => {
  const { read, feedback } = fixture(t);
  feedback(Array.from({ length: 42 }, (_, index) => approval('cafe' + index, index)));
  assert.equal(read().length, 32);
});
