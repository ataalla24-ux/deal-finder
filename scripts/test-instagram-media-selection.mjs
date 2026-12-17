import assert from 'node:assert/strict';
import test from 'node:test';
import { orderExtraOcr, planMediaSelection } from '../scraper/instagram-media-selection.js';

const now = new Date('2026-12-17T17:00:00Z');
const ago = hours => new Date(+now - hours * 3600000).toISOString();
function post(id, age = 4, waiting = 1, props = {}, media = {}) {
  const item = Object.freeze({ id: String(id), timestamp: ago(age), media_type: 'IMAGE',
    media_url: 'https://example.invalid/photo.jpg', ...media });
  return Object.freeze({ item, mediaQueuedAt: ago(waiting), ...props });
}
const top = n => Array.from({ length: n }, (_, i) => post(i));
const plan = (ranked, options = {}) => planMediaSelection({
  ranked: Object.freeze(ranked), now, maxPosts: 48, ...options,
});
const ids = entries => entries.map(entry => entry.item.id);

test('48 slots protect the top 40, four imminent first reads and four independent longest waits', () => {
  const strong = top(44);
  const due = [167, 162, 162, 157].map((age, i) => post('urgent' + i, age));
  const later = post('later', 145);
  const waiting = [80, 75, 74, 73].map(h => post('wait' + h, 120, h));
  const ranked = [...strong, later, ...due, ...waiting.slice().reverse()];
  const result = plan(ranked);
  assert.equal(result.prioritySlots, 44);
  assert.deepEqual(result.planned, [...strong.slice(0, 40), ...due, ...waiting]);
  assert.deepEqual(result.standbyOrder, [...strong.slice(40), later]);
  assert.deepEqual(result.oldest.slice(0, 4), waiting);
  assert.ok([...result.planned, ...result.standbyOrder].every(entry => ranked.includes(entry)));
  assert.deepEqual(plan(ranked), result);
});

test('already-ranked urgent entries count toward the share and unused places stay in rank order', () => {
  for (const n of [0, 1, 4, 5]) {
    const strong = [...top(44 - n), ...Array.from({ length: n }, (_, i) => post('due' + i, 147))];
    const sparse = [...strong, post('waiting', 101, 100)];
    assert.deepEqual(plan(sparse).planned, sparse);
    const candidates = Array.from({ length: 5 }, (_, i) => post('extra' + i, 165));
    const { planned } = plan([...sparse, ...candidates]);
    assert.deepEqual(planned.slice(0, 40), strong.slice(0, 40));
    assert.equal(planned.slice(0, 44).filter(entry => candidates.includes(entry)).length, Math.max(0, 4 - n));
    assert.equal(planned[44], sparse[44]);
  }
});

test('urgent places follow the original post age, the configured cutoff and first attempts only', () => {
  const waiting = post('waiting', 15, 14);
  const reusableOcr = new Map([['cached', {}]]);
  const retries = [post('cached', 23), post('attempted', 23, 1, { mediaLastAttemptAt: ago(2) }),
    post('retry', 23, 1, { mediaRetry: { attempts: 1 } })];
  for (const age of [18, 24]) {
    const urgent = post('just queued', age, 0);
    const ranked = [...top(9), ...retries, post('younger', 17.99), urgent, waiting];
    const result = plan(ranked, { maxPosts: 10, maxAgeDays: 1, reusableOcr });
    assert.deepEqual(ids(result.planned.slice(8)), ['just queued', 'waiting']);
    assert.deepEqual(ids(result.standbyOrder), ['8', 'attempted', 'retry', 'younger']);
    const standby = new Set(result.standbyOrder);
    assert.equal(result.oldest.find(row => standby.has(row)), retries[1]);
  }
});

test('caps, unique identities, stable ties and cached OCR standby exclusions are preserved', () => {
  const entries = [...top(43), ...Array.from({ length: 8 }, (_, i) => post('due' + i, 148))];
  const ranked = [entries[0], post(0, 165), ...entries.slice(1)];
  const reusableOcr = new Set(['41', 'due2']);
  for (const maxPosts of [0, 1, 2, 9, 10, 11, 20, 48, 60]) {
    const { planned, standbyOrder } = plan(ranked, { maxPosts, reusableOcr });
    assert.equal(planned.length, Math.min(entries.length, maxPosts));
    assert.deepEqual(planned.slice(0, Math.min(maxPosts - Math.floor(maxPosts / 10) * 2, 43)),
      entries.slice(0, Math.min(maxPosts - Math.floor(maxPosts / 10) * 2, 43)));
    assert.deepEqual(standbyOrder, maxPosts ? entries.filter(e => !planned.includes(e) && !reusableOcr.has(e.item.id)) : []);
    assert.equal(new Set(ids(planned)).size, planned.length);
  }
});

test('extra OCR mixes three fresh unattempted images with one near cutoff and keeps all others in rank order', () => {
  const rest = [post('video', 1, 1, {}, { media_type: 'VIDEO' }),
    post('carousel', 167, 1, {}, { children: { data: [{}] } }),
    post('retry', 167, 1, { mediaLastAttemptAt: ago(1) }), post('older', 73),
    post('no image', 1, 1, {}, { media_url: '' }), post('unknown', 0, 1, {}, { timestamp: '' })];
  const fresh = [post('a'), post('b'), post('c', 72), post('d')];
  const urgent = post('next', 165), later = post('later', 144);
  const standby = new Set([...rest, later, ...fresh, urgent]);
  const ordered = orderExtraOcr(standby, now);
  assert.deepEqual(ordered, [...fresh.slice(0, 3), urgent, fresh[3], later, ...rest]);
  assert.deepEqual([...standby], [...rest, later, ...fresh, urgent]);
  assert.deepEqual(orderExtraOcr([later, urgent], now), [urgent, later]);
  assert.deepEqual(orderExtraOcr([], now), []);
  const short = post('short', 23);
  assert.deepEqual(orderExtraOcr([short, ...fresh.slice(0, 2)], now, 1), [fresh[0], fresh[1], short]);
});

test('first reads in their last two hours keep priority over less urgent first reads without touching the top 40',()=>{
  const front=top(40),later=[0,1,2,3].map(i=>post('later'+i,145));
  const expiring=[0,1,2,3].map(i=>post('now'+i,167));
  const waiting=[1,2,3,4].map(i=>post('wait'+i,90,90-i));
  const result=plan([...front,...later,...expiring,...waiting]);
  assert.deepEqual(result.planned,[...front,...expiring,...waiting]);
  assert.deepEqual(result.standbyOrder,later);
  assert.equal(new Set(result.planned).size,48);
});
test('a thumbnail-only Reel can use the existing fourth idle OCR place, no video or carousel is truncated',()=>{
  const thumb={media_type:'VIDEO',media_url:'',thumbnail_url:'https://example.invalid/preview.jpg'};
  const due=post('thumb',167,2,{},thumb);
  const full=post('movie',167,2,{}, {...thumb,media_url:'https://example.invalid/clip.mp4'});
  const delayed=post('retry',167,2,{mediaRetry:{attempts:1}},thumb);
  const child=post('child',167,2,{}, {...thumb,children:[{media_type:'IMAGE'}]});
  const young=post('young',24,2,{},thumb);
  const expired=post('expired',169,2,{},thumb);
  const others=[full,delayed,child,young,expired];
  const fresh=top(5);
  assert.deepEqual(orderExtraOcr([...others,...fresh,due],now),
    [...fresh.slice(0,3),due,...fresh.slice(3),...others]);
});
