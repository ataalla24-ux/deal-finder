import test from 'node:test';
import assert from 'node:assert/strict';
import { pruneMediaCache } from '../scraper/instagram-media-cache.js';

const now = new Date('2026-12-17T17:00:00.000Z');
const hour = 3600000;
const time = ms => new Date(+now + ms).toISOString();
const analyzed = ms => ({ analyzedAt: time(ms) });
const recent = n => Object.fromEntries(Array.from({ length:n }, (_, i) =>
  ['post-' + i, analyzed(i - n)]));
const ocr = (patch = {}) => ({
  ...analyzed(-hour), aiPending:true, contentKey:'f'.repeat(64), ocrText:'Ein Kaffee gratis',
  errors:[], warnings:[], ...patch,
});
const prune = (rows, pending = new Set()) => pruneMediaCache(rows, now, 7, pending);

test('TTL boundaries apply before priorities, including holds and future or corrupt observations', () => {
  const age = 7 * 24 * hour;
  const rows = { cutoff:analyzed(-age), old:analyzed(-age-1), exact:analyzed(0), future:analyzed(1),
    expired:{...analyzed(-age-1),aiFailure:{haltBatch:true,retryAt:time(hour)}},
    invalid:{analyzedAt:'not-a-date'}, absent:{}, type:{analyzedAt:[time(0)]}, broken:null };
  assert.deepEqual(prune(rows), {cutoff:rows.cutoff,exact:rows.exact});
  assert.deepEqual(pruneMediaCache(rows, now, 0), {exact:rows.exact});
  for (const invalid of [null, [], false, 'bad']) assert.deepEqual(prune(invalid), {});
  for (const ttl of [NaN, Infinity, -1, null]) assert.deepEqual(pruneMediaCache(rows, now, ttl), {});
  assert.deepEqual(pruneMediaCache(rows, new Date(NaN), 7), {});
});

test('legacy order and last-in tie break are stable, with no writes to the original records', () => {
  const record=Object.freeze(analyzed(-hour));
  const rows=Object.freeze({newer:analyzed(-1),first:record,second:record,...recent(2998)});
  const first=prune(rows);
  assert.equal(Object.keys(first).length,3000);
  assert.ok(!Object.hasOwn(first,'first'));
  assert.equal(first.second,record);
  assert.equal(Object.keys(first)[0],'second');
  assert.deepEqual(Object.keys(prune(first)),Object.keys(first));
  assert.deepEqual(Object.keys(prune({...recent(3001)})),Object.keys(recent(3001)).slice(1));
});

test('active AI and provider pauses survive heavy churn, ordinary pending OCR and expiration never trump them',()=>{
  const rows = {...recent(3000),
    network:{...analyzed(-6*24*hour),mediaRetryAt:time(1),errors:['media HTTP 429']},
    model:{...analyzed(-4*24*hour),aiFailure:{retryAt:time(1)}},
    global:{...analyzed(-5*24*hour),aiFailure:{haltBatch:true,retryAt:time(hour)}},
    elapsed:{...analyzed(-hour),mediaRetryAt:time(0),aiFailure:{retryAt:time(-1),haltBatch:true}},
    waiting:ocr(), done:ocr({aiPending:false})};
  const pending=new Set(['waiting','done']);
  const result=prune(rows,pending);
  assert.equal(Object.keys(result).length,3000);
  for (const id of ['network','model','global','waiting']) assert.equal(result[id],rows[id]);
  for (const id of ['elapsed','done','post-3']) assert.equal(result[id],undefined);
  assert.equal(result['post-4'],rows['post-4']);
  const later=pruneMediaCache(rows,new Date(+now+hour),7,pending);
  assert.equal(later.global,undefined);
  assert.equal(later.network,undefined);
  assert.equal(later.model,undefined);
  assert.equal(later.waiting,rows.waiting);
});

test('when holds alone overflow, global circuit and strongest outstanding deadlines win within 3000',()=>{
  const rows={global:{...analyzed(-hour),aiFailure:{haltBatch:true,retryAt:time(1)}},
    long:{...analyzed(-2*hour),mediaRetryAt:time(3*hour)},waiting:ocr()};
  for (let i=0;i<3000;i++) rows['busy-'+i]={...analyzed(0),aiFailure:{retryAt:time(1000+i)}};
  const result=prune(rows,new Set(['waiting']));
  assert.equal(Object.keys(result).length,3000);
  assert.equal(result.global,rows.global);
  assert.equal(result.long,rows.long);
  assert.equal(result.waiting,undefined);
  assert.equal(result['busy-1'],undefined);
  assert.equal(result['busy-2'],rows['busy-2']);
});

test('only clean OCR from the current queue with its own 24h capture deadline earns protection',()=>{
  const rows={...recent(3000),legacy:ocr(),cutoff:ocr({ocrAnalyzedAt:time(-24*hour)}),unlisted:ocr()};
  const bad=[
    {ocrAnalyzedAt:time(-24*hour-1)}, {ocrAnalyzedAt:time(-hour+1)}, {ocrAnalyzedAt:time(1)},
    {ocrAnalyzedAt:'invalid'}, {ocrAnalyzedAt:''}, {ocrAnalyzedAt:null}, {ocrText:' \t\u0000'},
    {ocrText:123}, {aiPending:'true'}, {ai:{isDeal:true}}, {contentKey:''}, {contentKey:undefined},
    {errors:['incomplete']}, {warnings:['timeout']}, {errors:{}}, {warnings:'none'}, {errors:undefined}, {warnings:undefined},
    {aiError:'failed'}, {aiFailure:{retryAt:time(-1)}}, {retryableFailure:true},
    {mediaRetryAt:time(-1)}, {awaitingVerification:{...ocr()}}
  ];
  bad.forEach((v,i)=>{rows['bad-'+i]=ocr(v);});
  const pending=new Set(Object.keys(rows));
  pending.delete('unlisted');
  const result=prune(rows,pending);
  assert.equal(Object.keys(result).length,3000);
  assert.equal(result.legacy,rows.legacy);
  assert.equal(result.cutoff,rows.cutoff);
  assert.equal(result.unlisted,undefined);
  for (let i=0;i<bad.length;i++) assert.equal(result['bad-'+i],undefined,'case '+i);
  assert.equal(prune(rows,null).legacy,undefined);
  assert.equal(prune(rows).legacy,undefined);
});

test('a later model attempt cannot move an old OCR capture ahead of a fresher one',()=>{
  const rows={};
  for(let i=0;i<3000;i++) rows['queued-'+i]=ocr({ocrAnalyzedAt:time(-2*hour)});
  rows.old=ocr({...analyzed(-1),ocrAnalyzedAt:time(-23*hour)});
  const pending=new Set(Object.keys(rows));
  const result=prune(rows,pending);
  assert.equal(Object.keys(result).length,3000);
  assert.equal(result.old,undefined);
  assert.deepEqual(prune(result,pending),result);
});

test('all 3000 ordinary entries fit, including a backlog larger than the previous cache', () => {
  const backlog = Object.fromEntries(Array.from({ length: 1366 }, (_, i) =>
    ['queued-' + i, ocr({ ocrText: 'Äpfel '.repeat(130) })]));
  const rows = { ...backlog, ...recent(1634) };
  assert.deepEqual(prune(rows, new Set(Object.keys(backlog))), rows);
});

test('UTF-8 byte budget counts indented records and prefers holds and reusable OCR over newer ordinary rows', () => {
  const text = '🍕'.repeat(1000);
  const rows = { early: ocr({ ocrText: text }),
    held: { ...analyzed(-6*24*hour), mediaRetryAt: time(hour) } };
  for (const [id, row] of Object.entries(recent(2000))) rows[id] = { ...row, ocrText: text };
  const pending = new Set(['early']);
  const result = prune(rows, pending);
  assert.ok(Buffer.byteLength(JSON.stringify({ mediaEvidence: result }, null, 2)) <= 6 * 1024 * 1024);
  assert.equal(result.held, rows.held);
  assert.equal(result.early, rows.early);
  assert.equal(result['post-1999'], rows['post-1999']);
  assert.ok(!result['post-0']);
  assert.deepEqual(prune(result, pending), result);
});

test('even a hold-only payload above the byte target cannot silently release a provider pause', () => {
  const held = { ...analyzed(-hour), aiFailure: { haltBatch: true, retryAt: time(hour) },
    ocrText: 'W'.repeat(4000) };
  const rows = Object.fromEntries(Array.from({ length: 1600 }, (_, i) => ['held-' + i, held]));
  const result = prune({ ...rows, ordinary: analyzed(0) });
  assert.deepEqual(result, rows);
});
