import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { computeDealsFeedVersion } from './deals-feed-contract.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'manual-weekly-event-'));
try {
  fs.mkdirSync(path.join(temp, 'docs'));
  fs.mkdirSync(path.join(temp, 'scripts'));
  fs.writeFileSync(path.join(temp, 'package.json'), '{"type":"module"}');
  fs.cpSync(path.join(root, 'scraper'), path.join(temp, 'scraper'), { recursive: true });
  for (const name of ['validate-production-feed.mjs', 'deals-feed-contract.mjs',
    'deal-redemptions.mjs', 'community-public-boundary.mjs']) {
    fs.copyFileSync(path.join(root, 'scripts', name), path.join(temp, 'scripts', name));
  }
  const food = { id: 'coffee', brand: 'Cafe Test', title: 'Gratis Kaffee', description: '',
    url: 'https://example.com/coffee', category: 'kaffee', type: 'gratis', distance: 'Wien',
    logo: '☕', logoUrl: '', validUntil: '2099-12-31', expiryKind: 'end', dateConfidence: 'high' };
  const photoSha = '7559e418b9df9bd1d60f534df21acf371809ac9ea76f2b91a1e56f792e315748';
  const photoUrl = `https://freefinder.at/assets/approved-deal-photos/5c151a080905acb5-${photoSha}.jpg`;
  const concert = { id: 'community:d6d8634c-0021-4e05-a0e9-f98e96e6b8af', brand: 'Jesus Zentrum',
    title: 'Kostenloses Weihnachtskonzert', description: 'Gültigkeit: am 12.12 um 17:00',
    url: 'https://jesuszentrum.at/event/weihnachtskonzert-vcc-jesus-zentrum',
    category: 'events', type: 'event', distance: 'Guglgasse 11, 1110 Wien', logo: '🎫', logoUrl: '',
    validOn: '2026-12-12', expires: '2026-12-12', expiryKind: 'single', dateConfidence: 'high',
    pipelineLifecycle: { stage: 'published', manualDecision: 'approved' }, photoUrl,
    approvedDealImage: { status: 'locked', photoUrl, sha256: photoSha } };
  const write = (name, value) => fs.writeFileSync(path.join(temp, 'docs', name), JSON.stringify(value));
  const setFeed = (rows) => write('deals.json', { schemaVersion: 1, totalDeals: rows.length,
    lastUpdated: '2026-12-10T12:00:00Z', feedVersion: computeDealsFeedVersion(rows), deals: rows });
  const weekly = { ...concert, dealId: concert.id, week: '2026-12-07', manualPick: true, manualEventPick: true };
  const runAt = iso => {
    const frozenClock = `const NativeDate=Date;globalThis.Date=class extends NativeDate {constructor(...args){super(...(args.length?args:[${JSON.stringify(iso)}]));}static now(){return NativeDate.parse(${JSON.stringify(iso)});}};`;
    const result = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(frozenClock)}`,
      path.join(temp, 'scripts/validate-production-feed.mjs')], { cwd: temp, encoding: 'utf8' });
    assert.match(result.stdout, /"totalDeals": 2/, result.stderr);
    return result;
  };

  setFeed([food, concert]);
  write('deal-map-locations.json', { locations: [] });
  write('deal-of-the-day.json', { ...food, dealId: food.id });
  write('deal-of-the-week.json', weekly);
  const start = runAt('2026-12-10T12:00:00Z');
  assert.equal(start.status, 0, start.stderr);
  const lastDay = runAt('2026-12-12T22:30:00Z');
  assert.equal(lastDay.status, 0, lastDay.stderr);
  write('deal-of-the-week.json', { ...weekly, manualEventPick: false });
  assert.match(runAt('2026-12-10T12:00:00Z').stderr, /weekly deal is not food\/drink/);
  write('deal-of-the-week.json', { ...weekly, manualPick: false });
  assert.match(runAt('2026-12-10T12:00:00Z').stderr, /weekly deal is not food\/drink/);
  write('deal-of-the-week.json', weekly);
  assert.match(runAt('2026-12-12T23:00:00Z').stderr, /expired but still live/);
  setFeed([food, { ...concert, approvedDealImage: { ...concert.approvedDealImage, status: 'pending' } }]);
  assert.match(runAt('2026-12-10T12:00:00Z').stderr, /weekly deal is not food\/drink/);
  setFeed([food, { ...concert, url: 'https://example.com/impostor' }]);
  assert.match(runAt('2026-12-10T12:00:00Z').stderr, /weekly deal is not food\/drink/);
  console.log('Manual weekly event production-validator boundary passed');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
