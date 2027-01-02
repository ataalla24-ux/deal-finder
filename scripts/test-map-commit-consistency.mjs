import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { integrityFallbackDue } from './commit-generated.mjs';
import { captureApprovedExpiryEvidence } from './approved-expiry-evidence.mjs';
import { createLieferandoOfferObservation, lieferandoClaimHash } from '../scraper/lieferando-offer-validity.js';

const SCRIPT_PATH = fileURLToPath(new URL('./commit-generated.mjs', import.meta.url));
const FEED = 'docs/deals.json';
const MAP = 'docs/deal-map-locations.json';
const WEBSITE = 'docs/angebote-wien-heute.html';
const REFRESH_PAGE = '--refresh-deals-page';
const COVERAGE = 'reviews/map-coverage.json';
const OPTIONAL_OUTPUTS = [
  'reviews/map-location-catalog.json',
  'reviews/map-source-address-cache.json',
  'reviews/map-business-campaigns.json',
];
const OUTPUTS = [MAP, COVERAGE, 'reviews/map-geocode-cache.json', ...OPTIONAL_OUTPUTS];
const SOURCE_INPUTS = [
  'reviews/map-chain-rules.json',
  'reviews/enrichment-inputs.json',
  'scraper/deal-enrichment-state.js',
  'scraper/delivery-menu-evidence.js',
  'scraper/lieferando-offer-validity.js',
  'scraper/lieferando-discovery-evidence.js',
  'scripts/live-deal-edits-lib.mjs',
  'scripts/deal-photo-contract.mjs',
  'scraper/deal-image-subject.js',
  'scraper/owner-gallery-offers.js','scraper/product-photo-evidence.js','scraper/reviewed-product-assets.js','scraper/offer-photo-scope.js',
  'scraper/deal-moderation-utils.js',
  'scraper/source-http-policy.js',
  'scraper/offer-period-fields.js',
  'scripts/deals-feed-contract.mjs',
  'docs/live-deal-edits.json',
  'reviews/verified-expiry-state.json',
  'reviews/verified-expiry-archive.json',
  'scripts/verified-expiry-apply.mjs',
  'reviews/automatic-maintenance-policy.json',
  'reviews/automatic-deal-maintenance-state.json',
  'scripts/automatic-deal-maintenance.mjs',
  'scripts/live-deal-duplicates.mjs',
  'scripts/approved-expiry-evidence.mjs',
  'scripts/repair-approved-social-start.mjs',
  'scripts/approved-offer-schedule.mjs',
  'scraper/community-review-utils.js',
  'scraper/deal-validity-agent.js',
  'scraper/instagram-ai-validity-utils.js',
  'scraper/deal-normalization-utils.js',
  'scripts/expiry-embedded-clock-range.mjs',
  'scripts/expiry-original-today.mjs',
  'scraper/explicit-offer-period.js',
  'scripts/public-offer-window.mjs',
  'scraper/deal-evidence-utils.js',
  'scraper/offer-title-utils.js',
  'scripts/original-social-copy.mjs',
  'scripts/expiry-fixed-flight.mjs',
  'scripts/expiry-instagram-finite-range.mjs',
  'scripts/expiry-sparhamster-coupon.mjs',
  'docs/instagram-graph-post-evidence.json',
  'scripts/enrich-deal-map.mjs',
  'scripts/deal-map-enrichment.mjs',
  'scripts/deal-map-chain-rules.mjs',
  'scripts/deal-map-source-addresses.mjs',
  'scripts/deal-map-business.mjs',
  'scripts/sync-deal-map-references.mjs',
  'scripts/discover-vienna-merchants.mjs',
  'scraper/vienna-merchant-discovery.js',
];
const GIT_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  // The isolated file:// fixture has only main, even in a branch CI run.
  GIT_GENERATED_BRANCH: 'main',
  GIT_AUTHOR_NAME: 'Map Consistency Test',
  GIT_AUTHOR_EMAIL: 'map-test@example.com',
  GIT_COMMITTER_NAME: 'Map Consistency Test',
  GIT_COMMITTER_EMAIL: 'map-test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_TERMINAL_PROMPT: '0',
  // Even an accidentally inherited URL rewrite cannot send these tests outside the fixture.
  GIT_ALLOW_PROTOCOL: 'file',
};

function run(command, args, cwd, env = {}) {
  const result = spawnSync(command, args, { cwd, env: { ...GIT_ENV, ...env }, encoding: 'utf8' });
  assert.equal(result.status, 0, `${command} ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout.trim();
}

function write(directory, file, value) {
  const target = path.join(directory, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
}

function commit(directory, message) {
  run('git', ['add', '.'], directory);
  return run('git', ['commit', '-m', message], directory);
}

function fixture(t, { optionalInputs = false, largeCache = false, integrity = false, initialDeals, integrityStatus } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'map-commit-consistency-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const seed = path.join(root, 'seed');
  const remote = path.join(root, 'remote.git');
  const local = path.join(root, 'local');
  const concurrent = path.join(root, 'concurrent');
  fs.mkdirSync(seed);
  run('git', ['init', '--initial-branch=main'], seed);
  const deals = initialDeals || [{ id: 'base', title: 'Base deal' }];
  write(seed, FEED, { deals });
  write(seed, MAP, { locations: [] });
  write(seed, COVERAGE, { totalDeals: 1 });
  write(seed, 'reviews/map-addresses.json', {});
  write(seed, 'reviews/map-geocode-cache.json', {});
  write(seed, 'docs/deals-pending-all.json', { deals: [{ id: 'old', slackTs: '100.1' }] });
  write(seed, 'README.md', 'Unrelated main state\n');
  if (optionalInputs) for (const file of OPTIONAL_OUTPUTS) write(seed, file, {});
  if (largeCache) write(seed, 'reviews/map-source-address-cache.json', { fixture: 'x'.repeat(2 * 1024 * 1024) });
  for (const file of SOURCE_INPUTS) write(seed, file, file.startsWith('reviews/automatic-') || file === 'docs/instagram-graph-post-evidence.json' ? {} : '// Map source version 1\n');
  if (integrity) {
    write(seed, 'reviews/live-deal-integrity-policy.json', { version: 1, enabled: true,
      confirmedExpirySweep: true, confirmedDuplicateRemoval: true, confirmedSourceConflictQuarantine: true,
      sourceBackedCorrections: true, expectedCheckIntervalMinutes: 60 });
    write(seed, 'reviews/automatic-maintenance-policy.json', { version: 1, enabled: true,
      automaticExpiry: true, automaticLocalCopy: false, maxNewHidesPerRun: 5, maxAiCandidatesPerRun: 0 });
    write(seed, 'docs/live-deal-edits.json', { edits: [] });
    write(seed, 'docs/instagram-graph-post-evidence.json', { posts: [], padding: 'x'.repeat(2 * 1024 * 1024) });
    if (integrityStatus !== undefined) write(seed, 'docs/deal-integrity-status.json', integrityStatus);
  }

  // Local hooks deliberately have no network or live-data dependencies. The map
  // hook records the exact feed bytes it read, including stamping/sanitization.
  write(seed, 'scripts/enrich-deal-map.mjs', `
import fs from 'node:fs';
import { createHash } from 'node:crypto';
const text = fs.readFileSync('docs/deals.json', 'utf8');
const feed = JSON.parse(text);
if (!feed.feedVersion) throw new Error('Map hook ran before feed stamping');
const result = { feedHash: createHash('sha256').update(text).digest('hex'),
  feedVersion: feed.feedVersion, dealIds: feed.deals.map(deal => deal.id) };
for (const file of ${JSON.stringify(OUTPUTS)}) fs.writeFileSync(file, JSON.stringify(result) + '\\n');
`);
  write(seed, 'scripts/sync-deal-guides.mjs', `
import fs from 'node:fs';
fs.writeFileSync('reviews/deal-guide-candidates.json', '{"candidates":[]}\\n');
`);
  write(seed, 'scripts/sync-featured-deal-references.mjs', `
import fs from 'node:fs';
for (const file of ['docs/deal-of-the-day.json', 'docs/deal-of-the-week.json']) {
  fs.writeFileSync(file, '{"id":"local"}\\n');
}
`);
  write(seed, 'scripts/generate-seo-deals-page.mjs', `
import fs from 'node:fs';
fs.writeFileSync('docs/angebote-wien-heute.html', '<html>Local fixture</html>\\n');
fs.writeFileSync('docs/sitemap.xml', '<urlset/>\\n');
`);
  commit(seed, 'seed map inputs');
  run('git', ['init', '--bare', '--initial-branch=main', remote], root);
  run('git', ['remote', 'add', 'origin', remote], seed);
  run('git', ['push', '-u', 'origin', 'main'], seed);
  run('git', ['clone', '--branch', 'main', remote, local], root);
  run('git', ['clone', '--branch', 'main', remote, concurrent], root);
  return { root, remote, local, concurrent };
}

function remoteHead(f) {
  return run('git', ['rev-parse', 'refs/heads/main'], f.remote);
}

function remoteText(f, file) {
  return run('git', ['show', `refs/heads/main:${file}`], f.remote);
}

function publishRemote(f, file, value) {
  if (value === null) fs.rmSync(path.join(f.concurrent, file));
  else write(f.concurrent, file, value);
  commit(f.concurrent, `concurrent ${file}`);
  run('git', ['push', 'origin', 'main'], f.concurrent);
}

function generate(f, files = [MAP, COVERAGE], flags = []) {
  const result = spawnSync(process.execPath, [SCRIPT_PATH, '--message', 'generated map fixture',
    '--remote', 'origin', '--branch', 'main', '--retries', '0', ...flags, '--files', ...files], {
    cwd: f.local, env: { ...GIT_ENV, PATH: f.gitPath || GIT_ENV.PATH, ...f.env }, encoding: 'utf8',
  });
  return { ...result, output: `${result.stdout}\n${result.stderr}` };
}

function expectRejected(f, result, previousHead, file) {
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Map input consistency check failed/);
  assert.match(result.output, /Rerun this workflow/);
  assert.ok(result.output.includes(file), result.output);
  assert.equal(remoteHead(f), previousHead, 'must not publish any part of the rejected batch');
}

function changeMap(f, files = [MAP, COVERAGE]) {
  for (const file of files) write(f.local, file, { generated: 'local' });
}

const feedVersion = deals => `ff1-${createHash('sha256').update(JSON.stringify(deals)).digest('hex').slice(0, 20)}`;
const statusFor = (deals, checkedAt) => ({ version: 1, checkedAt,
  publishedFeedVersion: feedVersion(deals), liveCount: deals.length });
function denyNetwork(f) {
  const preload = path.join(f.root, 'no-network.mjs');
  fs.writeFileSync(preload, 'globalThis.fetch = () => { throw Error("Offline publisher fixture forbids network"); };\n');
  f.env = { NODE_OPTIONS: `--import=${preload}`, SENTRY_DISABLED: '1' };
}

test('metadata integrity fallback accepts only a fresh bound status and honors the configured interval', () => {
  const now = new Date('2026-11-30T10:00:00.000Z'), deals = [{ id: 'base', title: 'Base deal' }];
  const policy = { version: 1, enabled: true, expectedCheckIntervalMinutes: 60 };
  const due = status => integrityFallbackDue({ policy, status, deals, now });
  assert.equal(due(statusFor(deals, new Date(+now - 3600000 + 1).toISOString())), false);
  assert.equal(due(statusFor(deals, new Date(+now - 3600000).toISOString())), true);
  assert.equal(due(statusFor(deals, new Date(+now + 1).toISOString())), true);
  for (const status of [undefined, null, {}, { checkedAt: 'not-a-date' },
    statusFor(deals, '2026-11-30'), statusFor(deals, '2026-11-30T10:00:00Z'),
    { ...statusFor(deals, now.toISOString()), publishedFeedVersion: 'ff1-stale' },
    { ...statusFor(deals, now.toISOString()), liveCount: 2 }]) assert.equal(due(status), true);
  assert.equal(integrityFallbackDue({ policy: { ...policy, expectedCheckIntervalMinutes: 120 },
    status: statusFor(deals, new Date(+now - 3600000).toISOString()), deals, now }), false);
  assert.equal(integrityFallbackDue(), false);
  assert.equal(integrityFallbackDue({ policy: { ...policy, enabled: false } }), false);
  assert.throws(() => integrityFallbackDue({ policy: { ...policy, expectedCheckIntervalMinutes: 0 }, deals, now }), /Invalid integrity fallback policy/);
});

function feedWithExpiredDeal(now) {
  const end = new Date(+now - 3 * 86400000).toISOString().slice(0, 10);
  const day = end.split('-').reverse().join('.');
  const expired = { id: 'expired', brand: 'Testcafé', title: 'Kaffee für 3 €', description: 'Kaffee im Testcafé.',
    url: 'https://merchant.example/expired', approvedAt: new Date(+now - 7 * 86400000).toISOString(),
    validUntil: end, expires: `${end}T23:59:59.999Z`, expiryKind: 'end', expiresOriginal: `Gültig bis ${day}` };
  expired.approvedExpiryEvidence = captureApprovedExpiryEvidence(expired, { now,
    verifiedAt: expired.approvedAt, sourceText: `Kaffee für 3 €. Gültig bis ${day}.` });
  assert.ok(expired.approvedExpiryEvidence);
  return [{ id: 'base', title: 'Base deal' }, expired];
}

test('overdue metadata publication applies the full offline audit and derives feed, map, featured and status atomically', t => {
  const now = new Date(), deals = feedWithExpiredDeal(now);
  const f = fixture(t, { integrity: true, initialDeals: deals,
    integrityStatus: statusFor(deals, new Date(+now - 61 * 60000).toISOString()) });
  denyNetwork(f);
  const metadata = 'docs/instagram-source-stats.json';
  write(f.local, metadata, { fixture: 'metadata-only' });
  const result = generate(f, [metadata]);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /Due integrity fallback/);
  const bytes = remoteText(f, FEED), feed = JSON.parse(bytes);
  assert.deepEqual(feed.deals.map(deal => deal.id), ['base']);
  const report = JSON.parse(remoteText(f, 'reviews/live-deal-integrity-report.json'));
  assert.equal(report.assessedCount, 2); assert.equal(report.expired.length, 1);
  assert.equal(report.providerRequests, 0); assert.equal(report.modelRequests, 0);
  const map = JSON.parse(remoteText(f, MAP));
  // remoteText trims the file's newline; the map hashes the actual stored bytes.
  assert.equal(map.feedHash, createHash('sha256').update(bytes + '\n').digest('hex'));
  assert.deepEqual(map.dealIds, ['base']);
  for (const file of ['docs/deal-of-the-day.json', 'docs/deal-of-the-week.json']) {
    assert.deepEqual(JSON.parse(remoteText(f, file)), { id: 'local' });
  }
  const status = JSON.parse(remoteText(f, 'docs/deal-integrity-status.json'));
  assert.equal(status.liveCount, 1); assert.equal(status.publishedFeedVersion, feedVersion(feed.deals));
  assert.deepEqual(JSON.parse(remoteText(f, metadata)), { fixture: 'metadata-only' });
});

test('missing or invalid status also triggers the metadata integrity fallback', t => {
  for (const integrityStatus of [undefined, '{ invalid JSON', statusFor([{ id: 'base', title: 'Base deal' }], 'invalid')]) {
    const f = fixture(t, { integrity: true, integrityStatus }); denyNetwork(f);
    const metadata = 'reviews/slack-live-deal-list-state.json';
    write(f.local, metadata, { fixture: true });
    const result = generate(f, [metadata]);
    assert.equal(result.status, 0, result.output); assert.match(result.output, /Due integrity fallback/);
    assert.equal(JSON.parse(remoteText(f, 'docs/deal-integrity-status.json')).assessedCount, 1);
  }
});

test('fresh status leaves metadata-only publication unchanged', t => {
  const deals = [{ id: 'base', title: 'Base deal' }], status = statusFor(deals, new Date().toISOString());
  const f = fixture(t, { integrity: true, integrityStatus: status }); denyNetwork(f);
  const originalFeed = remoteText(f, FEED), originalMap = remoteText(f, MAP);
  const metadata = 'reviews/slack-live-deal-list-state.json'; write(f.local, metadata, { fixture: true });
  const result = generate(f, [metadata]);
  assert.equal(result.status, 0, result.output); assert.doesNotMatch(result.output, /Due integrity fallback|Live integrity:/);
  assert.equal(remoteText(f, FEED), originalFeed); assert.equal(remoteText(f, MAP), originalMap);
  assert.deepEqual(JSON.parse(remoteText(f, 'docs/deal-integrity-status.json')), status);
  assert.deepEqual(JSON.parse(remoteText(f, metadata)), { fixture: true });
});

test('metadata integrity fallback rejects a dirty live feed that the writer did not select', t => {
  const f = fixture(t, { integrity: true }); denyNetwork(f);
  const metadata = 'docs/instagram-source-stats.json';
  write(f.local, metadata, { fixture: 'source output' });
  write(f.local, FEED, { deals: [{ id: 'unapproved-foreign-row', title: 'Unrelated work' }] });
  const feedBefore = fs.readFileSync(path.join(f.local, FEED), 'utf8');
  const metadataBefore = fs.readFileSync(path.join(f.local, metadata), 'utf8');
  const head = remoteHead(f), result = generate(f, [metadata]);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /dirty unselected feed; explicitly request docs\/deals\.json/);
  assert.equal(remoteHead(f), head, 'neither foreign feed nor metadata may publish partially');
  assert.equal(fs.readFileSync(path.join(f.local, FEED), 'utf8'), feedBefore);
  assert.equal(fs.readFileSync(path.join(f.local, metadata), 'utf8'), metadataBefore);
  assert.equal(fs.existsSync(path.join(f.local, 'docs/deal-integrity-status.json')), false);
});

test('metadata integrity fallback cannot publish over a concurrent source observation or feed change', t => {
  for (const file of ['docs/instagram-graph-post-evidence.json', FEED, 'docs/deals-pending-flights.json',
    'docs/deals-pending-member-benefits.json', 'reviews/historical-offer-facts.json',
    'scraper/approved-cinema-offer.js', 'scripts/offer-proof-archive.mjs', 'scripts/public-page-offer-proof.mjs', 'scraper/coupon-offer-proof.js',
    'reviews/vienna-merchant-offer-state.json', 'reviews/flight-offer-observations.json', 'scripts/live-offer-proof.mjs', 'scripts/provider-offer-proof.mjs']) {
    const f = fixture(t, { integrity: true }); denyNetwork(f);
    write(f.local, 'reviews/slack-live-deal-list-state.json', { fixture: true });
    publishRemote(f, file, file === FEED ? { deals: [{ id: 'base', title: 'Newer offer' }] } : { posts: [], padding: 'new proof' });
    const head = remoteHead(f), result = generate(f, ['reviews/slack-live-deal-list-state.json'], ['--skip-conflicts', '--replace-conflicts']);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /Live integrity consistency failed: remote changed/);
    assert.ok(result.output.includes(file)); assert.equal(remoteHead(f), head);
  }
});

test('a report-only integrity sweep publishes every assessed ID and preserves unrelated concurrent work', t => {
  const f = fixture(t, { integrity: true });
  publishRemote(f, 'README.md', 'Concurrent documentation stays intact\n');
  const result = generate(f, [FEED]);
  assert.equal(result.status, 0, result.output);
  const report = JSON.parse(remoteText(f, 'reviews/live-deal-integrity-report.json'));
  assert.deepEqual(report.assessedIds, ['base']);
  assert.equal(report.source.length, 1);
  const status = JSON.parse(remoteText(f, 'docs/deal-integrity-status.json'));
  assert.equal(status.assessedCount, 1); assert.equal(status.liveCount, 1);
  assert.equal(remoteText(f, 'README.md'), 'Concurrent documentation stays intact');
});

test('a delivery correction publishes its receipt cache with feed and map even when the caller selected only the feed', t => {
  const now = new Date(), deal = { id: 'delivery-fixture', brand: 'Fixture Pizza', title: '40 % auf Super Deals',
    description: '40 % auf ausgewählte Lieferando Super Deals.', address: 'Beispielgasse 1, 1010 Wien',
    approvedAt: new Date(+now - 86400000).toISOString(), url: 'https://www.lieferando.at/speisekarte/fixture-pizza' };
  const state = { common: { shippingType: { isDetected: true, selectedShippingType: 'delivery' },
    menu: { restaurantInfo: { restaurant: { id: 'fixture-restaurant', uniqueSlug: 'fixture-pizza', brand: { name: deal.brand },
      location: { postalCode: '1010', city: 'Wien' } } } } }, menu: { restaurant: {
    cdn: { restaurant: { httpStatusCode: 200, restaurantId: 'fixture-restaurant' } },
    menu: { isOfferFetchFinished: true }, restaurantPromotions: { isFetchFinished: true } } } };
  const html = `<link rel="canonical" href="${deal.url}"><script id="__NEXT_DATA__">`
    + JSON.stringify({ props: { appProps: { preloadedState: state } } })
    + `</script><main><h1>${deal.brand}</h1><article><h2>Super Deals</h2><p>30 % Rabatt auf ausgewählte Super Deals.</p></article></main>`;
  const observation = createLieferandoOfferObservation(deal, { status: 200, finalUrl: deal.url, html }, now);
  assert.equal(observation.status, 'verified', observation.reason);
  const f = fixture(t, { integrity: true, initialDeals: [deal] }); denyNetwork(f);
  const policyFile = 'reviews/live-deal-integrity-policy.json', cacheFile = 'reviews/maintenance-source-evidence.json';
  const policy = JSON.parse(fs.readFileSync(path.join(f.local, policyFile), 'utf8'));
  write(f.local, policyFile, { ...policy, lieferandoFreshness: { enabled: true, maxAgeHours: 24, ownerAuthorizedAt: now.toISOString() } });
  write(f.local, cacheFile, { lieferandoOffers: { [deal.id]: observation } });
  commit(f.local, 'Seed synthetic complete delivery observation');
  run('git', ['push', 'origin', 'main'], f.local);
  const result = generate(f, [FEED]);
  assert.equal(result.status, 0, result.output);
  const feed = JSON.parse(remoteText(f, FEED)), cache = JSON.parse(remoteText(f, cacheFile));
  assert.match(feed.deals[0].title, /30 %/);
  assert.equal(cache.lieferandoCorrections[deal.id].inputHash, lieferandoClaimHash(deal));
  assert.equal(cache.lieferandoCorrections[deal.id].resultHash, lieferandoClaimHash(feed.deals[0]));
  assert.deepEqual(JSON.parse(remoteText(f, MAP)).dealIds, [deal.id]);
});

test('a report-only integrity sweep cannot publish a fresh status for a concurrently changed feed', t => {
  const f = fixture(t, { integrity: true });
  publishRemote(f, FEED, { deals: [{ id: 'base', title: 'Different actual offer' }] });
  const head = remoteHead(f), result = generate(f, [FEED], ['--skip-conflicts', '--replace-conflicts']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Live integrity consistency failed: remote changed docs\/deals.json/);
  assert.equal(remoteHead(f), head);
});

test('a concurrent change to the merchant page receipt prevents publishing an outdated expiry decision', t => {
  const f = fixture(t, { integrity: true, initialDeals: [{ id: 'card', brand:'MediaMarkt',
    title:'Kaufe 2 Produkte', expirySource:'url.dateHints', expiryKind:'end' }] });
  publishRemote(f, 'docs/live-deal-llm-review.json', { targetEvidence: [] });
  const head = remoteHead(f), result = generate(f, [FEED]);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Live integrity consistency failed: remote changed docs\/live-deal-llm-review.json/);
  assert.equal(remoteHead(f), head);
});

test('large unchanged API evidence is retained, but a concurrent large evidence change still blocks publication', t => {
  const f = fixture(t, { integrity: true });
  publishRemote(f, 'docs/instagram-graph-post-evidence.json', { posts: [], padding: 'y'.repeat(2 * 1024 * 1024) });
  const head = remoteHead(f), result = generate(f, [FEED]);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Live integrity consistency failed: remote changed docs\/instagram-graph-post-evidence.json/);
  assert.equal(remoteHead(f), head);
});

const conflictModes = [[], ['--skip-conflicts'], ['--replace-conflicts'], ['--skip-conflicts', '--replace-conflicts']];
for (const flags of conflictModes) {
  test(`map-only stale feed cannot bypass the guard: ${flags.join(' ') || 'default'}`, t => {
    const f = fixture(t);
    changeMap(f);
    publishRemote(f, FEED, { deals: [{ id: 'remote' }] });
    const head = remoteHead(f);
    expectRejected(f, generate(f, [MAP, COVERAGE], flags), head, FEED);
  });

  test(`feed/map batch is atomic when remote feed moved: ${flags.join(' ') || 'default'}`, t => {
    const f = fixture(t);
    write(f.local, FEED, { deals: [{ id: 'local', title: 'Local deal' }] });
    write(f.local, 'docs/deals-pending-all.json', { deals: [{ id: 'new-local' }] });
    publishRemote(f, FEED, { deals: [{ id: 'remote' }] });
    const head = remoteHead(f);
    expectRejected(f, generate(f, [FEED, 'docs/deals-pending-all.json'], flags), head, FEED);
    assert.deepEqual(JSON.parse(remoteText(f, 'docs/deals-pending-all.json')).deals, [{ id: 'old', slackTs: '100.1' }]);
  });
}

for (const file of ['reviews/map-addresses.json', 'reviews/map-geocode-cache.json', MAP, ...OPTIONAL_OUTPUTS, ...SOURCE_INPUTS]) {
  test(`coverage-only job rejects remote input changes: ${file}`, t => {
    const f = fixture(t);
    changeMap(f, [COVERAGE]);
    publishRemote(f, file, file.endsWith('.json') ? { changed: 'remote' } : '// Map source version 2\n');
    const head = remoteHead(f);
    expectRejected(f, generate(f, [COVERAGE], ['--replace-conflicts']), head, file);
  });
}

for (const file of [FEED, 'reviews/map-addresses.json', ...OPTIONAL_OUTPUTS]) {
  test(`missing/deleted remote inputs are not ignored: ${file}`, t => {
    const f = fixture(t, { optionalInputs: true });
    changeMap(f);
    publishRemote(f, file, null);
    const head = remoteHead(f);
    expectRejected(f, generate(f), head, file);
  });
}

test('map-only batch can cross unrelated main changes with optional inputs absent', t => {
  const f = fixture(t);
  changeMap(f);
  publishRemote(f, 'README.md', 'Keep this remote documentation edit\n');
  const base = remoteHead(f);
  const result = generate(f);
  assert.equal(result.status, 0, result.output);
  assert.equal(run('git', ['rev-parse', 'refs/heads/main^'], f.remote), base);
  assert.equal(remoteText(f, 'README.md'), 'Keep this remote documentation edit');
  assert.deepEqual(JSON.parse(remoteText(f, MAP)), { generated: 'local' });
  assert.deepEqual(JSON.parse(remoteText(f, COVERAGE)), { generated: 'local' });
});

test('canonical feed writer archives source-proven expiry before stamping and mapping the remaining feed', t => {
  const f = fixture(t);
  const expired = { id: 'expired', brand: 'Cafe Wien', title: 'Gratis Kaffee', description: 'Aktion in Wien.',
    url: 'https://example.com/coffee', validUntil: '2025-10-01', expiryKind: 'end',
    expires: '2025-10-01T23:59:59.999Z', metaGraphCaption: 'Gratis Kaffee. Gueltig bis 01.10.2025.' };
  const future = { id: 'future', title: 'Kaffee fuer 2 Euro', votes: 17 };
  publishRemote(f, 'reviews/automatic-maintenance-policy.json', { version: 1, enabled: true, automaticExpiry: true,
    automaticLocalCopy: true, expiryGraceHours: 12, maxNewHidesPerRun: 5, protectedMerchants: ['Wolt'] });
  publishRemote(f, 'docs/live-deal-edits.json', { edits: [] });
  run('git', ['pull', '--ff-only', 'origin', 'main'], f.local);
  write(f.local, FEED, { deals: [expired, future], totalDeals: 2 });
  const result = generate(f, [FEED]);
  assert.equal(result.status, 0, result.output);
  const published = JSON.parse(remoteText(f, FEED));
  assert.deepEqual(published.deals.map(deal => deal.id), ['future']);
  assert.equal(published.deals[0].votes, 17);
  const archive = JSON.parse(remoteText(f, 'reviews/automatic-deal-maintenance-state.json'));
  assert.deepEqual(archive.hidden[0].originalDeal, expired);
  assert.deepEqual(JSON.parse(remoteText(f, MAP)).dealIds, ['future']);
});

test('an unchanged feed is swept for source-confirmed expiry before atomic feed/map publication', t => {
  const f = fixture(t);
  const expired = { id: 'elapsed-calendar', brand: 'Cafe Wien', title: 'Gratis Kaffee',
    url: 'https://example.com/coffee', validUntil: '2025-10-01', expiryKind: 'end',
    expires: '2025-10-01T23:59:59.999Z', metaGraphCaption: 'Gratis Kaffee. Gueltig bis 01.10.2025.' };
  const ongoing = { id: 'ongoing', title: 'Kaffee fuer 2 Euro', votes: 17 };
  publishRemote(f, 'reviews/automatic-maintenance-policy.json', { version: 1, enabled: true, automaticExpiry: true,
    expiryGraceHours: 12, maxNewHidesPerRun: 5 });
  publishRemote(f, 'docs/live-deal-edits.json', { edits: [] });
  publishRemote(f, FEED, { deals: [expired, ongoing], totalDeals: 2 });
  run('git', ['pull', '--ff-only', 'origin', 'main'], f.local);
  assert.equal(run('git', ['status', '--porcelain'], f.local), '');
  const result = generate(f, [FEED]);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(JSON.parse(remoteText(f, FEED)).deals.map(deal => deal.id), ['ongoing']);
  assert.deepEqual(JSON.parse(remoteText(f, MAP)).dealIds, ['ongoing']);
  assert.deepEqual(JSON.parse(remoteText(f, 'reviews/automatic-deal-maintenance-state.json')).hidden[0].originalDeal, expired);
  assert.equal(JSON.parse(remoteText(f, FEED)).deals[0].votes, 17);
});

test('large unchanged source caches do not break map-only writers', t => {
  const f = fixture(t, { largeCache: true });
  changeMap(f);
  const result = generate(f);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(JSON.parse(remoteText(f, MAP)), { generated: 'local' });
});

test('hourly website reconciliation uses the existing serialized writer and publication bridge', () => {
  const workflow = name => fs.readFileSync(new URL('../.github/workflows/' + name + '.yml', import.meta.url), 'utf8');
  const sync = workflow('deal-map-sync');
  assert.match(sync, /cron: '23 \* \* \* \*'/);
  assert.match(sync, /group: deal-state-writer\s+cancel-in-progress: false\s+queue: max/);
  assert.match(sync, /node scripts\/test-seo-deals-page\.mjs[\s\S]*node scripts\/commit-generated\.mjs --refresh-deals-page [^\n]*\s+--files docs\/deals\.json docs\/deal-map-locations\.json/);
  assert.match(workflow('pages-publication'), /- 'Deal Map Reconciliation'/);
});

test('an unchanged feed can refresh the website without stamping, remapping or hourly commits', t => {
  const f = fixture(t);
  denyNetwork(f);
  const before = remoteHead(f);
  const ordinary = generate(f, [FEED, MAP]);
  assert.equal(ordinary.status, 0, ordinary.output);
  assert.equal(remoteHead(f), before, 'ordinary clean feed writers remain no-ops');
  const refreshed = generate(f, [FEED, MAP], [REFRESH_PAGE]);
  assert.equal(refreshed.status, 0, refreshed.output);
  const updated = remoteHead(f);
  assert.deepEqual(run('git', ['diff', '--name-only', before, updated], f.remote).split('\n'), [WEBSITE, 'docs/sitemap.xml']);
  assert.match(remoteText(f, WEBSITE), /Local fixture/);
  assert.equal(run('git', ['diff', '--name-only', '--', FEED, MAP], f.local), '');
  // The writer uses a temporary index. The next hourly job has a new checkout.
  run('git', ['pull', '--ff-only', 'origin', 'main'], f.concurrent);
  const repeat = generate({ ...f, local: f.concurrent }, [FEED, MAP], [REFRESH_PAGE]);
  assert.equal(repeat.status, 0, repeat.output);
  assert.match(repeat.output, /No generated file changes/);
  assert.equal(remoteHead(f), updated);
});

test('a map edit also publishes the website while retaining the original app feed', t => {
  const f = fixture(t);
  denyNetwork(f);
  const feed = remoteText(f, FEED);
  changeMap(f, [MAP]);
  const result = generate(f, [FEED, MAP], [REFRESH_PAGE]);
  assert.equal(result.status, 0, result.output);
  assert.equal(remoteText(f, FEED), feed);
  assert.deepEqual(JSON.parse(remoteText(f, MAP)), { generated: 'local' });
  assert.match(remoteText(f, WEBSITE), /Local fixture/);
});

for (const file of [FEED, MAP, 'scripts/website-deal-articles.mjs', 'docs/deals.js']) {
  test('website-only reconciliation rejects a concurrent change to ' + file, t => {
    const f = fixture(t);
    denyNetwork(f);
    publishRemote(f, file, file.endsWith('.json') ? { revision: 'newer' } : '// newer source\n');
    const head = remoteHead(f);
    expectRejected(f, generate(f, [FEED, MAP], [REFRESH_PAGE]), head, file);
  });
}

test('website-only reconciliation rechecks source edits after a rejected push', t => {
  const f = fixture(t);
  denyNetwork(f);
  const file = 'scripts/public-offer-window.mjs';
  const head = arrangePushRace(f, file);
  const result = generate(f, [FEED, MAP], [REFRESH_PAGE, '--retries', '1']);
  assert.match(result.output, /Push attempt 1 failed/);
  expectRejected(f, result, head, file);
});

test('a website renderer cannot mutate the feed or map', t => {
  for (const file of [FEED, MAP]) {
    const f = fixture(t);
    denyNetwork(f);
    const head = remoteHead(f);
    write(f.local, 'scripts/generate-seo-deals-page.mjs', `import fs from 'node:fs'; fs.writeFileSync('${file}', '{}');`);
    const result = generate(f, [FEED, MAP], [REFRESH_PAGE]);
    assert.equal(result.status, 1, result.output);
    assert.ok(result.output.includes('Website refresh mutated ' + file), result.output);
    assert.equal(remoteHead(f), head);
  }
});

test('feed writers retain the final stamped feed and every map hook output', t => {
  const f = fixture(t);
  write(f.local, FEED, { deals: [{ id: 'local', title: 'Cafe (manual review required)' }] });
  publishRemote(f, 'README.md', 'Concurrent unrelated edit\n');
  const result = generate(f, [FEED], ['--skip-conflicts']);
  assert.equal(result.status, 0, result.output);
  const feedText = `${remoteText(f, FEED)}\n`;
  const feed = JSON.parse(feedText);
  assert.ok(feed.feedVersion);
  assert.equal(feed.deals[0].title, 'Cafe');
  for (const file of OUTPUTS) {
    const output = JSON.parse(remoteText(f, file));
    assert.equal(output.feedHash, createHash('sha256').update(feedText).digest('hex'), file);
    assert.equal(output.feedVersion, feed.feedVersion, file);
    assert.deepEqual(output.dealIds, ['local'], file);
  }
  assert.equal(remoteText(f, 'README.md'), 'Concurrent unrelated edit');
  assert.match(remoteText(f, 'docs/angebote-wien-heute.html'), /Local fixture/);
});

for (const file of [FEED, 'reviews/map-addresses.json', 'reviews/map-chain-rules.json', ...OPTIONAL_OUTPUTS, 'scripts/deal-map-enrichment.mjs', 'scripts/deal-map-chain-rules.mjs']) {
  test(`uncommitted input omitted from map batch is rejected: ${file}`, t => {
    const f = fixture(t);
    changeMap(f);
    write(f.local, file, file.endsWith('.json') ? { local: 'not retained' } : '// Uncommitted policy\n');
    const head = remoteHead(f);
    expectRejected(f, generate(f, [MAP, COVERAGE], ['--replace-conflicts']), head, file);
  });
}

test('local reviewed inputs can be retained in the same map batch', t => {
  const f = fixture(t);
  changeMap(f);
  write(f.local, 'reviews/map-addresses.json', { local: 'reviewed address' });
  const result = generate(f, [MAP, COVERAGE, 'reviews/map-addresses.json']);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(JSON.parse(remoteText(f, 'reviews/map-addresses.json')), { local: 'reviewed address' });
});

test('skipping a conflicting coverage output cannot publish a partial map batch', t => {
  const f = fixture(t);
  changeMap(f);
  publishRemote(f, COVERAGE, { generated: 'remote' });
  const head = remoteHead(f);
  expectRejected(f, generate(f, [MAP, COVERAGE], ['--skip-conflicts']), head, COVERAGE);
});

test('a later hook cannot change the feed after the map has read it', t => {
  const f = fixture(t);
  write(f.local, FEED, { deals: [{ id: 'local' }] });
  write(f.local, 'scripts/sync-featured-deal-references.mjs', `
import fs from 'node:fs';
fs.writeFileSync('docs/deals.json', '{"deals":[{"id":"too-late"}]}\\n');
`);
  const head = remoteHead(f);
  expectRejected(f, generate(f, [FEED]), head, FEED);
});

function arrangePushRace(f, file) {
  write(f.concurrent, file, file === FEED ? { deals: [{ id: 'raced' }] } : 'Raced unrelated edit\n');
  commit(f.concurrent, 'move main during first push');
  const racedHead = run('git', ['rev-parse', 'HEAD'], f.concurrent);
  const hooks = path.join(f.root, 'hooks');
  const marker = path.join(f.root, 'push-race-done');
  const hook = `#!${process.execPath}
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
if (!fs.existsSync(${JSON.stringify(marker)})) {
  fs.writeFileSync(${JSON.stringify(marker)}, 'raced');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  env.GIT_ALLOW_PROTOCOL = 'file';
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = ${JSON.stringify(os.devNull)};
  const result = spawnSync('git', ['push', 'origin', 'main'], {
    cwd: ${JSON.stringify(f.concurrent)}, env, encoding: 'utf8'
  });
  if (result.status !== 0) { console.error(result.stderr); process.exit(1); }
}
`;
  write(f.root, 'hooks/package.json', { type: 'module' });
  write(f.root, 'hooks/pre-push', hook);
  fs.chmodSync(path.join(hooks, 'pre-push'), 0o755);
  run('git', ['config', 'core.hooksPath', hooks], f.local);
  return racedHead;
}

for (const flags of [[], ['--skip-conflicts'], ['--replace-conflicts']]) {
  test(`push retry rechecks original input hashes: ${flags.join(' ') || 'default'}`, t => {
    const f = fixture(t);
    changeMap(f);
    const racedHead = arrangePushRace(f, FEED);
    const result = generate(f, [MAP, COVERAGE], ['--retries', '1', ...flags]);
    assert.match(result.output, /Push attempt 1 failed/);
    expectRejected(f, result, racedHead, FEED);
    assert.deepEqual(JSON.parse(remoteText(f, MAP)), { locations: [] });
  });
}

function installGitFault(f, fault) {
  const calls = path.join(f.root, 'git-calls'), leaked = path.join(f.root, 'orphan'), output = path.join(f.root, 'outputs');
  // Accelerate the publisher's deadline in this process only. Neither Git
  // nor the child shell can obtain a shorter timeout from production input.
  write(f.root, 'deadline.mjs', `
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
const original = cp.spawnSync;
cp.spawnSync=(cmd,args,opts)=>{
  if(cmd==='git'&&process.env.FAULT.startsWith('stalled-')){
    assert.equal(opts.timeout,45000);
    assert.equal(opts.killSignal,'SIGKILL');
    if(args[0]==='status') opts={...opts,timeout:400};
  }
  return original(cmd,args,opts);
};
syncBuiltinESMExports();
const later=globalThis.setTimeout;
globalThis.setTimeout=(fn,ms,...a)=>later(fn,ms===45000?400:ms,...a);
`);
  write(f.root,'bin/git', `#!/bin/sh
export PATH="$ORIGINAL_PATH"
case "$1" in
  fetch|push) echo "$1" >> "$CALLS" ;;
esac
case "$FAULT:$1" in
  stalled-status:status)
    trap '' TERM
    exec sleep 3 ;;
  stalled-fetch:fetch|stalled-push:push)
    trap '' TERM
    (sleep 1; echo leaked > "$LEAKED") &
    wait
    exit 1 ;;
  lost-response:push)
    git "$@" || exit 2
    echo "error: RPC failed; HTTP 502" >&2
    exit 128 ;;
  throttled:push)
    printf '!\\t%s\\t[rejected] (fetch first)\\n' "$4"
    echo "Retry-After: 60" >&2
    exit 1 ;;
  other-ref:push)
    printf '!\\t%s:refs/heads/another\\t[rejected] (fetch first)\\n' "${'$'}{4%%:*}"
    exit 1 ;;
  policy:push)
    printf '!\\t%s\\t[remote rejected] (protected branch hook declined)\\n' "$4"
    exit 1 ;;
esac
exec git "$@"
`);
  fs.chmodSync(path.join(f.root,'bin/git'),0o755);
  f.gitPath=path.join(f.root, 'bin')+path.delimiter+GIT_ENV.PATH;
  f.env={NODE_OPTIONS:'--import='+path.join(f.root,'deadline.mjs'),ORIGINAL_PATH:GIT_ENV.PATH,
    FAULT:fault,CALLS:calls,LEAKED:leaked,GITHUB_OUTPUT:output};
  return {calls,leaked,output};
}

for (const fault of ['stalled-status','stalled-fetch','stalled-push','lost-response','throttled','other-ref','policy']) {
  test('generated writer fails closed without a second send on '+fault, async t => {
    const f=fixture(t), initial=remoteHead(f), {calls,leaked,output}=installGitFault(f,fault);
    changeMap(f);
    const result=generate(f,[MAP,COVERAGE],['--retries','2']);
    assert.equal(result.status,1,result.output);
    if(fault.startsWith('stalled-')) assert.match(result.output,/timed out/);
    else assert.match(result.output,/git push failed/);
    assert.doesNotMatch(result.output,/Retrying|Pushed generated commit|retryable_conflict/);
    assert.equal(fs.existsSync(output),false);
    const requests=fs.existsSync(calls)?fs.readFileSync(calls,'utf8').trim().split('\n'):[];
    assert.deepEqual(requests,fault==='stalled-status'?[]:fault==='stalled-fetch'?['fetch']:['fetch','push']);
    if(fault==='lost-response') {
      assert.equal(run('git',['rev-parse','main^'],f.remote),initial);
      assert.deepEqual(JSON.parse(remoteText(f,MAP)),{generated:'local'});
    } else assert.equal(remoteHead(f),initial);
    if(fault==='stalled-fetch'||fault==='stalled-push') {
      await new Promise(resolve=>setTimeout(resolve,1100));
      assert.equal(fs.existsSync(leaked),false,'Git helpers must not continue after a timeout');
    }
  });
}

test('approval recovery signals only a confirmed map conflict before the first push', t => {
  const before = fixture(t), after = fixture(t);
  for (const f of [before, after]) {
    changeMap(f);
    const output = path.join(f.root, 'step-output');
    fs.writeFileSync(output, '');
    f.env = { ...f.env, GITHUB_OUTPUT: output, APPROVAL_REPORT_MAP_CONFLICT: '1' };
    const beforePush = f === before;
    if (beforePush) publishRemote(f, FEED, { deals: [{ id: 'remote' }] });
    const head = beforePush ? remoteHead(f) : arrangePushRace(f, FEED);
    const result = generate(f, [MAP, COVERAGE], ['--retries', '1']);
    expectRejected(f, result, head, FEED);
    assert.equal(fs.readFileSync(output, 'utf8'), beforePush ? 'retryable_conflict=map-input-changed\n' : '');
  }
});

test('push retry permits unrelated main movement and retains the map batch', t => {
  const f = fixture(t);
  changeMap(f);
  const racedHead = arrangePushRace(f, 'README.md');
  const result = generate(f, [MAP, COVERAGE], ['--retries', '1']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /Push attempt 1 failed/);
  assert.equal(run('git', ['rev-parse', 'refs/heads/main^'], f.remote), racedHead);
  assert.equal(remoteText(f, 'README.md'), 'Raced unrelated edit');
  assert.deepEqual(JSON.parse(remoteText(f, MAP)), { generated: 'local' });
});

test('tree creation stays pinned if another fetch moves the checked remote-tracking ref', t => {
  const f = fixture(t);
  changeMap(f);
  write(f.concurrent, FEED, { deals: [{ id: 'raced' }] });
  commit(f.concurrent, 'move main after map input checks');
  const racedHead = run('git', ['rev-parse', 'HEAD'], f.concurrent);
  const marker = path.join(f.root, 'read-tree-race');
  write(f.root, 'bin/package.json', { type: 'module' });
  write(f.root, 'bin/git', `#!${process.execPath}
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
const env = { ...process.env, PATH: ${JSON.stringify(GIT_ENV.PATH)} };
if (args[0] === 'read-tree' && !fs.existsSync(${JSON.stringify(marker)})) {
  fs.writeFileSync(${JSON.stringify(marker)}, 'raced');
  const cleanEnv = { ...env };
  delete cleanEnv.GIT_INDEX_FILE;
  for (const [cwd, command] of [
    [${JSON.stringify(f.concurrent)}, ['push', 'origin', 'main']],
    [${JSON.stringify(f.local)}, ['fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main']],
  ]) {
    const result = spawnSync('git', command, { cwd, env: cleanEnv, encoding: 'utf8' });
    if (result.status !== 0) { console.error(result.stderr); process.exit(1); }
  }
}
const result = spawnSync('git', args, { env, stdio: 'inherit' });
process.exit(result.status ?? 1);
`);
  fs.chmodSync(path.join(f.root, 'bin/git'), 0o755);
  f.gitPath = `${path.join(f.root, 'bin')}${path.delimiter}${GIT_ENV.PATH}`;
  const result = generate(f, [MAP, COVERAGE], ['--retries', '1']);
  assert.match(result.output, /Push attempt 1 failed/);
  expectRejected(f, result, racedHead, FEED);
  assert.deepEqual(JSON.parse(remoteText(f, MAP)), { locations: [] });
});

test('queue three-way conflict merging still works in a valid map batch', t => {
  const f = fixture(t);
  changeMap(f);
  publishRemote(f, 'docs/deals-pending-all.json', { deals: [{ id: 'remote-new', slackTs: '200.1' }] });
  write(f.local, 'docs/deals-pending-all.json', { deals: [
    { id: 'old', slackTs: '100.1' }, { id: 'local-new', slackTs: '300.1' },
  ] });
  const result = generate(f, [MAP, COVERAGE, 'docs/deals-pending-all.json'], ['--skip-conflicts']);
  assert.equal(result.status, 0, result.output);
  const queue = JSON.parse(remoteText(f, 'docs/deals-pending-all.json'));
  assert.deepEqual(queue.deals.map(deal => deal.id).sort(), ['local-new', 'remote-new']);
  assert.equal(queue.totalDeals, 2);
});

test('queue-only writers ignore map input drift entirely', t => {
  const f = fixture(t);
  publishRemote(f, FEED, { deals: [{ id: 'remote' }] });
  write(f.local, 'docs/deals-pending-all.json', { deals: [{ id: 'local-new' }] });
  const result = generate(f, ['docs/deals-pending-all.json'], ['--skip-conflicts']);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(JSON.parse(remoteText(f, FEED)).deals, [{ id: 'remote' }]);
  assert.deepEqual(JSON.parse(remoteText(f, 'docs/deals-pending-all.json')).deals, [{ id: 'local-new' }]);
});


test('map completion publishes its final feed and projection atomically', t => {
  const f = fixture(t);
  const script = fs.readFileSync(path.join(f.local, 'scripts/enrich-deal-map.mjs'), 'utf8');
  fs.writeFileSync(path.join(f.local, 'scripts/enrich-deal-map.mjs'), script.replace("const text = fs.readFileSync('docs/deals.json', 'utf8');", `
const updated = JSON.parse(fs.readFileSync('docs/deals.json', 'utf8'));
updated.deals[0].enrichmentPending = false;
fs.writeFileSync('docs/deals.json', JSON.stringify(updated));
const text = fs.readFileSync('docs/deals.json', 'utf8');`));
  // This is the implementation already installed on main, not an unstaged input.
  commit(f.local, 'install fixture map completion');
  run('git', ['push', 'origin', 'main'], f.local);
  write(f.local, FEED, { deals: [{ id: 'base', title: 'Base deal', enrichmentPending: true }] });
  const result = generate(f, [FEED]);
  assert.equal(result.status, 0, result.output);
  const feed = remoteText(f, FEED);
  assert.equal(JSON.parse(feed).deals[0].enrichmentPending, false);
  assert.equal(JSON.parse(remoteText(f, MAP)).feedHash, createHash('sha256').update(feed).digest('hex'));
});

test('a concurrent redemption correction must survive an unrelated feed update', t => {
  const f = fixture(t);
  write(f.local, FEED, {deals:[{id:'local', title:'Updated local deal'}]});
  publishRemote(f, 'reviews/deal-redemptions.json', {reviews:[]});
  const before = remoteHead(f);
  const result = generate(f, [FEED], ['--replace-conflicts']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Redemption consistency failed: remote changed reviews\/deal-redemptions.json/);
  assert.equal(remoteHead(f), before);
});

test('captured blob IDs match repository Git for absent, empty, Unicode, binary and multi-megabyte inputs', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-blob-object-id-'));
  const publisher = new URL('./commit-generated.mjs', import.meta.url).href;
  const inputs = [Buffer.alloc(0), Buffer.from('Wien · Größen 🥐\r\n'), Buffer.from([255,0,10,128,13]),
    Buffer.alloc(8 * 1024 * 1024, 0xcb)];
  try {
    for (const format of ['sha1', 'sha256']) {
      const cwd = path.join(parent,format);
      fs.mkdirSync(cwd);
      const init = spawnSync('git',['init','-q','--object-format=' + format],{cwd,env:GIT_ENV,encoding:'utf8'});
      assert.equal(init.status,0,init.stderr);
      const files = inputs.map((content, index) => {
        const name = 'blob-' + index;
        fs.writeFileSync(path.join(cwd,name),content);
        return name;
      });
      const reference = spawnSync('git',['hash-object','--no-filters',...files],{cwd,env:GIT_ENV,encoding:'utf8'});
      assert.equal(reference.status,0,reference.stderr);
      const invocation = `import fs from 'node:fs'; import {contentHash} from ${JSON.stringify(publisher)};
        console.log(JSON.stringify([contentHash(null), ...process.argv.slice(1).map(file=>contentHash(fs.readFileSync(file)))]));`;
      const actual = spawnSync(process.execPath,['--input-type=module','-e',invocation,...files],
        {cwd,env:GIT_ENV,encoding:'utf8',timeout:10000});
      assert.equal(actual.status,0,actual.error?.message || actual.stderr);
      assert.deepEqual(JSON.parse(actual.stdout),[null,...reference.stdout.trim().split('\n')]);
    }
  } finally { fs.rmSync(parent,{recursive:true,force:true}); }
});

const powerOutputs=['docs/deals-pending-power.json','docs/power-scraper-report.json',
  'docs/deal-pipeline-last-run-power.json','docs/deal-pipeline-runs-power.json'];
const graphEvidence='docs/instagram-graph-post-evidence.json';

for (const mode of ['collector','pending only','push retry']) {
  test('Power keeps only its original files across a Central Graph refresh: '+mode, t=>{
    const raced=mode==='push retry';
    const f=fixture(t,{integrity:true,initialDeals:raced?feedWithExpiredDeal(new Date()):undefined}); denyNetwork(f);
    const changed=mode==='pending only'?powerOutputs.slice(0,1):powerOutputs;
    for (const file of changed) write(f.local,file,file===powerOutputs[0]?{deals:[{id:'fresh'}]}:{run:'fresh'});
    // Public paths changed between f119a74f9e and 3edc4c99 in run 52629430098,
    // plus review feedback which may also move when Central actually sends.
    for (const name of ['deal-candidates-index','deal-source-health','deal-validity-report',
      'deals-pending-firecrawl2','deals-pending-firecrawl4','deals-pending-firecrawl5',
      'deals-pending-food3','deals-pending-gastro2','deals-review-social-food','discovery-processing-report',
      'instagram-graph-verification-report','instagram-merchant-registry','social-food-candidate-audit',
      'vienna-coverage-funnel','deal-review-feedback']) write(f.concurrent,'docs/'+name+'.json',{from:'Central'});
    write(f.concurrent,graphEvidence,{posts:[],generatedAt:'2026-12-29T22:41:55.000Z'});
    if (!raced) publishRemote(f,'README.md','Central dispatch');
    const before=raced?arrangePushRace(f,'README.md'):remoteHead(f);
    const result=generate(f,powerOutputs,raced?['--retries','1']:[]);
    assert.equal(result.status,0,result.output);
    if (raced) {
      assert.match(result.output,/Push attempt 1 failed/);
      assert.match(result.output,/1 expired/);
      assert.equal(JSON.parse(remoteText(f,FEED)).deals.length,2,'discard all of the stale feed and map update');
    }
    assert.match(result.output,/Power.*integrity audit deferred/);
    assert.equal(run('git',['rev-parse','main^'],f.remote),before);
    assert.deepEqual(run('git',['diff','--name-only',before,remoteHead(f)],f.remote).split('\n'),changed.slice().sort());
    for (const file of changed) assert.equal(remoteText(f,file),fs.readFileSync(path.join(f.local,file),'utf8').trim());
    assert.equal(JSON.parse(remoteText(f,graphEvidence)).generatedAt,'2026-12-29T22:41:55.000Z');
  });
}

for (const mode of ['power conflict','history conflict','feed','policy','status','mixed','override','other collector']) {
  test('Power Graph refresh cannot bypass publication guards: '+mode, t=>{
    const f=fixture(t,{integrity:true}); denyNetwork(f);
    const files=mode==='other collector'?powerOutputs.filter(p=>p!==powerOutputs[1]).map(p=>p.replace('power','food3')):powerOutputs.slice();
    if(mode==='mixed') files.push('reviews/unrelated.json');
    for(const file of mode==='history conflict'?files.slice(0,1):files)write(f.local,file,{deals:[],run:'local'});
    const competing={'power conflict':powerOutputs[0],'history conflict':powerOutputs[3],feed:FEED,policy:'reviews/live-deal-integrity-policy.json',
      status:'docs/deal-integrity-status.json'}[mode];
    if(competing)write(f.concurrent,competing,{deals:[],run:'other'});
    publishRemote(f,graphEvidence,{posts:[],generatedAt:'2026-12-29T22:41:55.000Z'});
    const before=remoteHead(f),result=generate(f,files,mode==='override'?['--skip-conflicts']:[]);
    assert.equal(result.status,1,result.output);
    assert.match(result.output,/Remote changed the same generated file|consistency (?:check )?failed/);
    assert.equal(remoteHead(f),before);
  });
}

test('Power without a competing observation still completes the due integrity audit', t=>{
  const f=fixture(t,{integrity:true}); denyNetwork(f);
  write(f.local,powerOutputs[0],{deals:[{id:'fresh'}]});
  const result=generate(f,powerOutputs);
  assert.equal(result.status,0,result.output);
  assert.equal(JSON.parse(remoteText(f,'docs/deal-integrity-status.json')).assessedCount,1);
  assert.equal(JSON.parse(remoteText(f,powerOutputs[0])).deals[0].id,'fresh');
});

for (const mode of ['power','member','conflict','stale','mixed']) {
  test('a completed competing audit only supersedes optional maintenance for a standalone collector: '+mode, t=>{
    const f=fixture(t,{integrity:true}); denyNetwork(f);
    const files=mode==='member'
      ? ['docs/deals-pending-member-benefits.json','docs/vienna-food-benefit-pause.json',
        'docs/carrier-benefit-pause.json','docs/carrier-benefit-coverage.json']
      : powerOutputs.slice();
    const audit=generate({...f,local:f.concurrent},[FEED]);
    assert.equal(audit.status,0,audit.output);
    if(['stale','conflict'].includes(mode)) {
      f.concurrent=path.join(f.root,'after-audit');
      run('git',['clone','--branch','main',f.remote,f.concurrent],f.root);
    }
    if(mode==='mixed') files.push('reviews/unrelated.json');
    if(mode==='stale') publishRemote(f,'docs/deal-integrity-status.json',{version:1,checkedAt:'2000-01-01T00:00:00.000Z'});
    if(mode==='conflict') publishRemote(f,files[1],{competing:true});
    const before=remoteHead(f), saved=remoteText(f,'reviews/live-deal-integrity-report.json');
    write(f.local,files[0],{deals:[]});
    write(f.local,files[1],{collector:mode});
    const runResult=generate(f,files);
    if(['power','member'].includes(mode)) {
      assert.equal(runResult.status,0,runResult.output);
      assert.match(runResult.output,/Concurrent integrity audit already current/);
      assert.deepEqual(run('git',['diff','--name-only',before,remoteHead(f)],f.remote).split('\n'),files.slice(0,2).sort());
      assert.equal(JSON.parse(remoteText(f,files[1])).collector,mode);
    } else {
      assert.equal(runResult.status,1,runResult.output);
      assert.equal(remoteHead(f),before);
    }
    assert.equal(remoteText(f,'reviews/live-deal-integrity-report.json'),saved);
  });
}
