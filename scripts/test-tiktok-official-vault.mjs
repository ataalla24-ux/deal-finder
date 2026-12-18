import assert from 'node:assert/strict';
import test from 'node:test';
import { createCipheriv, randomBytes } from 'node:crypto';
import { openReview, sealReview, sealReviewBatch } from '../scraper/tiktok-official-vault.js';

const key = randomBytes(32).toString('hex');
const at = '2026-12-14T19:00:00.000Z';
const url = 'https://www.tiktok.com/@demo/video/7711000000000000001';
const row = { url, observedAt: Date.parse(at) - 1000 };
const fixture = { deals: [{ id: 'opaque-test-id', caption: 'Geheime Prüfkarte ☕' }], queue: [row] };
const rejects = fn => assert.throws(fn, { message: 'invalid-tiktok-review' });

test('authenticated queue pages preserve every item and cannot be reordered, dropped, spliced or downgraded', () => {
  const queue=Array.from({length:327},(_,i)=>({...row,observedAt:row.observedAt-i}));
  const deals=Array.from({length:140},(_,i)=>({...fixture.deals[0],id:String(i)}));
  const payload={deals,queue};
  const snapshot=sealReviewBatch(payload,key,at);
  const other=sealReviewBatch(payload,key,at);
  assert.equal(snapshot.pages.length,3);
  const serialized=JSON.stringify(snapshot);
  assert.doesNotMatch(serialized,/Geheime|tiktok\.com|observedAt/);
  assert.deepEqual(openReview(JSON.parse(serialized),key,at),payload);
  const [a,b,c]=snapshot.pages;
  for(const pages of [[b,a,c],[a,a,c],[a,b],[a,null,c],[a,other.pages[1],c]]) {
    rejects(()=>openReview({...snapshot,pages},key,at));
  }
  rejects(()=>openReview(a,key,at));
  rejects(()=>openReview({...snapshot,batch:other.batch},key,at));
  rejects(()=>sealReviewBatch({deals,queue:[...queue,{...row,extra:1}]},key,at));
});

test('private review survives JSON with fresh IVs, bounded rows and no visible evidence', () => {
  for (const payload of [fixture, { deals: [], queue: [] },
    { deals: Array(120).fill(fixture.deals[0]), queue: Array(120).fill(row) }]) {
    const a = sealReview(payload, key, at);
    const b = sealReview(payload, key, at);
    assert.deepEqual(Object.keys(a).sort(), ['at','body','iv','tag','version']);
    assert.equal(a.version, 1);
    assert.equal(a.at, at);
    assert.notEqual(a.iv, b.iv);
    assert.notEqual(a.body, b.body);
    const serialized = JSON.stringify(a);
    assert.doesNotMatch(serialized, /opaque-test-id|Geheime|tiktok\.com|observedAt/);
    assert.deepEqual(openReview(JSON.parse(serialized), key, at), payload);
  }
});

test('only an absent envelope with a valid key initializes empty state', () => {
  assert.deepEqual(openReview(undefined, key, at), { deals: [], queue: [] });
  for (const wrong of [undefined, null, '', '0'.repeat(63), 'F'.repeat(64), 'x'.repeat(64), key + '\n']) {
    rejects(() => openReview(undefined, wrong, at));
    rejects(() => sealReview(fixture, wrong, at));
  }
  for (const invalid of [null, {}, false, '', [], {version: 1}]) rejects(() => openReview(invalid, key, at));
});

test('authentication binds the entire envelope, exact creation timestamp and key', () => {
  const box = sealReview(fixture, key, at);
  for (const field of ['iv', 'tag', 'body']) {
    const bytes = Buffer.from(box[field], 'base64');
    bytes[0] ^= 1;
    for (const altered of [bytes.toString('base64'), box[field] + ' ', box[field].slice(4), null, '']) {
      rejects(() => openReview({ ...box, [field]: altered }, key, at));
    }
  }
  rejects(() => openReview({ ...box, version: 2 }, key, at));
  rejects(() => openReview({ ...box, deals: [] }, key, at));
  rejects(() => openReview(box, randomBytes(32).toString('hex'), at));
  for (const other of [at.replace('.000Z', 'Z'), '2026-12-15T19:00:00.000Z']) {
    rejects(() => openReview(box, key, other));
    rejects(() => openReview({ ...box, at: other }, key, other));
  }
  for (const other of ['', undefined, '2026-02-31T12:00:00Z', Date.parse(at)]) {
    rejects(() => sealReview(fixture, key, other));
  }
});

test('rejects foreign context and authenticated invalid data', () => {
  const box = (context, payload) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
    cipher.setAAD(Buffer.from(JSON.stringify(context)));
    const body = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
    return { version: 1, at, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
      body: body.toString('base64') };
  };
  const ctx = ['freefinder-tiktok-api-review','ataalla24-ux/deal-finder',1,at];
  rejects(() => openReview(box(['session',...ctx.slice(1)], fixture), key, at));
  rejects(() => openReview(box([ctx[0], 'another/repository', 1, at], fixture), key, at));
  for (const data of [null, {}, { ...fixture, extra: true }, { ...fixture, deals: [null] },
    { ...fixture, deals: [[]] }, { ...fixture, deals: [{}] }, { ...fixture, deals: Array(121).fill({ id: 1 }) },
    { ...fixture, queue: Array(121).fill(row) }, { ...fixture, queue: [null] },
    ...[{ url: '' }, { url: url + '?tracking=discard' }, { observedAt: 0.1 }, { observedAt: Date.parse(at) + 1 },
      { observedAt: String(row.observedAt) }, { extra: 'private' }].map(patch => ({ ...fixture, queue: [{ ...row, ...patch }] }))]) {
    rejects(() => sealReview(data, key, at));
    rejects(() => openReview(box(ctx, data), key, at));
  }
});
