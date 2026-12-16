import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { previewKeywords } from '../scraper/tiktok-preview-keywords.js';

const december = new Date('2026-12-14T12:00:00Z');

test('replaces exactly one retired query in the measured December list in place', () => {
  const terms = previewKeywords(december);
  assert.equal(terms.length, 48);
  assert.equal(terms[0], 'wien 1+1 aktion dezember 2026');
  assert.equal(terms.at(-1), 'wien free events');
  // SHA-256 of the measured query strings separated by a single newline.
  assert.equal(terms.filter(t=>t==='wien eröffnung gratis kaffee').length,1);
  assert.ok(!terms.some(t=>/happy[ -]?hour/i.test(t)));
  const measured=terms.map(t=>t==='wien eröffnung gratis kaffee'?'wien happy hour':t);
  assert.equal(createHash('sha256').update(measured.join('\n')).digest('hex'),
    'f9f55efaaf4f43bd45867d9ab8075d77747f4f333a97691981388dd12a3f784f');
});

test('each month has 48 distinct Vienna searches without retired sources', () => {
  for (let month = 0; month < 12; month++) {
    const terms = previewKeywords(new Date(Date.UTC(2027, month, 15)), 48 * month);
    assert.equal(terms.length, 48);
    assert.equal(new Set(terms).size, terms.length);
    assert.ok(terms.every(term => /^(?:wien|vienna) /.test(term) && term.length <= 160 && !/vorteilsclub/i.test(term)));
    assert.equal(terms.filter(term => term.endsWith(' 2027')).length, 3);
    assert.equal(terms.includes('wien advent gratis'), month >= 10);
    assert.equal(terms.includes('wien gratis schwimmen'), month >= 5 && month <= 7);
  }
});

test('changes season and year at Vienna midnight including daylight saving time', () => {
  const before = previewKeywords(new Date('2026-12-24T22:59:59Z'));
  const after = previewKeywords(new Date('2026-12-24T23:00:00Z'));
  assert.ok(before.includes('wien adventkalender angebote'));
  assert.ok(after.includes('wien gratis eislaufen'));
  assert.ok(!after.some(term => /advent|weihnacht/.test(term)));
  assert.match(previewKeywords(new Date('2026-12-31T23:00:00Z'))[0], /jänner 2027$/);
  assert.match(previewKeywords(new Date('2027-05-31T21:59:59Z'))[0], /mai 2027$/);
  assert.match(previewKeywords(new Date('2027-05-31T22:00:00Z'))[0], /juni 2027$/);
});

test('rotates both groups while preserving all seven priority slots and the full set', () => {
  const original = previewKeywords(december);
  const first = new Set();
  const next = new Set();
  for (let cursor = 0; cursor < 41 * 48; cursor += 48) {
    const terms = previewKeywords(december, cursor);
    first.add(terms[0]);
    next.add(terms[7]);
    assert.deepEqual(new Set(terms.slice(0, 7)), new Set(original.slice(0, 7)));
    assert.deepEqual(new Set(terms), new Set(original));
  }
  assert.equal(first.size, 7);
  assert.equal(next.size, 41);
  for (const invalid of [-1, 0.5, '5', NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.deepEqual(previewKeywords(december, invalid), original);
  }
});
