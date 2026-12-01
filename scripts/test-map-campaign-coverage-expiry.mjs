import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const id = 'g2-1ffpc0f';
const rule = JSON.parse(fs.readFileSync(path.join(root, 'reviews/map-chain-rules.json'))).rules
  .find(row => row.id === 'nordsee-november-coupons-2026');
const offer = { id, brand: 'NORDSEE', title: '10–40 % Rabatt mit NORDSEE-Menü-Coupons',
  url: 'https://www.nordsee.com/at/coupons', validUntil: '2026-11-30',
  expires: '2026-11-30T22:59:59.999Z', distance: 'Wien' };
const point = (index, dealId = id, chainId = 'nordsee-vienna-area') => ({
  id: `point-${index}`, name: 'Verified fixture', address: 'Am Hof 1, 1010 Wien',
  latitude: 48.21, longitude: 16.37, source: 'verified-fixture', confidence: 1,
  chainId, dealIds: [dealId],
});

function run(t, { now = '2026-12-01T00:00:00Z', deals = [offer], rules = [rule], points = [], mutate } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-campaign-expiry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const folder of ['scripts', 'docs', 'reviews']) fs.mkdirSync(path.join(dir, folder));
  for (const name of ['validate-deal-map-locations.mjs', 'deal-map-chain-rules.mjs']) {
    fs.copyFileSync(path.join(root, 'scripts', name), path.join(dir, 'scripts', name));
  }
  const feed = { deals: [...structuredClone(deals), { id: 'unrelated' }] };
  const map = { schemaVersion: 1, lastUpdated: now,
    locations: [...structuredClone(points), point('unrelated', 'unrelated', '')] };
  mutate?.(feed, map);
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  write('docs/deals.json', feed); write('docs/deal-map-locations.json', map);
  if (rules !== null) write('reviews/map-chain-rules.json', { rules });
  fs.writeFileSync(path.join(dir, 'clock.mjs'), `const OriginalDate=Date; const frozen=${JSON.stringify(now)};
globalThis.Date=class extends OriginalDate {
 constructor(...args){super(...(args.length?args:[frozen]));}
 static now(){return OriginalDate.parse(frozen);}
};`);
  const before = fs.readFileSync(path.join(dir, 'docs/deals.json'), 'utf8');
  const result = spawnSync(process.execPath, ['--import', path.join(dir, 'clock.mjs'),
    path.join(dir, 'scripts/validate-deal-map-locations.mjs')], { cwd: dir, encoding: 'utf8', timeout: 5000,
    env: { ...process.env, TZ: 'UTC', NODE_OPTIONS: '' } });
  assert.equal(fs.readFileSync(path.join(dir, 'docs/deals.json'), 'utf8'), before, 'validator cannot remove a retained offer');
  return result;
}
const failsMinimum = result => {
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /must (?:include|be mapped to) at least/);
};

test('reviewed November campaign requires 12 pins through its inclusive Vienna final day', t => {
  failsMinimum(run(t, { now: '2026-11-30T22:59:59.999Z' }));
  failsMinimum(run(t, { now: '2026-11-30T22:59:59.999Z', points: Array.from({ length: 11 }, (_, i) => point(i)) }));
  const complete = run(t, { now: '2026-11-30T22:59:59.999Z', points: Array.from({ length: 12 }, (_, i) => point(i)) });
  assert.equal(complete.status, 0, complete.stderr);
});

test('only the exact retired campaign may retain its feed row without obsolete pins', t => {
  const result = run(t, { now: '2026-11-30T23:00:00.000Z' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Validated 1 map locations/);
});

test('missing, ambiguous or invalid rule and changed offer identity or period cannot waive a minimum', t => {
  for (const options of [
    { rules: null }, { rules: [] }, { rules: [rule, rule] },
    { rules: [{ ...rule, reviewed: false }] }, { rules: [{ ...rule, validUntil: '2026-11-31' }] },
    { rules: [{ ...rule, validUntil: null }] }, { rules: [{ ...rule, validFrom: 'invalid' }] },
    { rules: [{ ...rule, validUntil: '' }], deals: [{ ...offer, validUntil: '' }] },
    { rules: [{ ...rule, validUntil: '2026-11-30T00:00:00Z' }], deals: [{ ...offer, validUntil: '2026-11-30T00:00:00Z' }] },
    { rules: [{ ...rule, evidenceUrl: '' }] }, { rules: [{ ...rule, id: 'another-campaign' }] },
    { deals: [{ ...offer, url: 'https://www.nordsee.com/at/other' }] },
    { deals: [{ ...offer, brand: 'Different merchant' }] }, { deals: [{ ...offer, title: 'Different product' }] },
    { deals: [{ ...offer, validUntil: '2026-12-31' }] }, { deals: [{ ...offer, validUntil: undefined }] },
    { deals: [{ ...offer, description: 'Nur im Restaurant Donauzentrum.' }] },
    { now: '2026-11-29T12:00:00Z', deals: [{ ...offer, expires: '2020-01-01T00:00:00Z' }] },
  ]) failsMinimum(run(t, options));
});

test('active Drei Nordsee coverage and other chain minimums remain mandatory after November', t => {
  const benefitId = 'benefit-drei-plus-aekytk';
  failsMinimum(run(t, { deals: [offer, { id: benefitId }] }));
  const complete = run(t, { deals: [offer, { id: benefitId }], points: Array.from({ length: 12 }, (_, i) => point(i, benefitId)) });
  assert.equal(complete.status, 0, complete.stderr);
  for (const [dealId, chainId, minimum] of [
    ['joe-omv-xlrh16', 'omv-vienna', 17], ['b1-s5vhj5', 'ikea-vienna-area', 2], ['g2-5ntng7', 'ikea-vienna-area', 3],
  ]) failsMinimum(run(t, { deals: [offer, { id: dealId }], points: Array.from({ length: minimum - 1 }, (_, i) => point(i, dealId, chainId)) }));
});

test('retired campaign exemption does not weaken coordinate or live-reference validation', t => {
  for (const mutate of [
    (_feed, map) => { map.locations[0].latitude = 0; },
    (_feed, map) => { map.locations[0].dealIds = ['missing-live-deal']; },
  ]) {
    const result = run(t, { mutate });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Vienna map bounds|missing live deal/);
  }
});
