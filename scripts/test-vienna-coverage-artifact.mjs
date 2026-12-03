import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { sanitizeViennaCoverageArtifact } from './vienna-coverage-artifact.mjs';

const at = '2026-12-04T05:40:00.000Z';
const knownHash = 'a'.repeat(64);
const secret = 'fixture-unredacted-secret-907819';
const row = (url, extras = {}) => ({ url, evidenceHash: knownHash, validFrom: '2026-12-04', validUntil: '2026-12-31',
  benefit: { kind: '1+1', value: 1 }, coverage: { district: '1100', category: 'food' }, ...extras });
const raw = (extras = {}) => ({ schemaVersion: 2, mode: 'review-only', generatedAt: at, localDay: '2026-12-04',
  candidates: [], held: [], skipped: [], duplicates: [], ...extras });

test('sanitizer exports only allowlisted metrics and offer references, with no free-form evidence or errors', () => {
  const result = sanitizeViennaCoverageArtifact(raw({
    comparedKnownRows: 215, knownRows: [{ raw: secret }],
    web: { pageRequests: 40, robotsRequests: 15, pilotRecentlyReadDomainsExcluded: 7, pageText: secret, errors: { 'http-429': 1, [secret]: 2 },
      coverage: { unknownDistrictRows: 100, districts: { '1100': { readablePages: 8, ambiguousBusinessDomains: 2, raw: secret }, [secret]: { readablePages: 99 } },
        categories: { food: { reviewCandidates: 3 }, post_partner: { directoryRows: 4 } }, districtCategories: { '1100/food': { directoryRows: 25 }, [`1100/${secret}`]: { directoryRows: 99 } } } },
    instagram: { accountsSelected: 20, newInstagramApiRequests: 0, authorizedSession: secret, sourceSnapshotAt: at },
    candidates: [row('https://www.instagram.com/reel/DgaaIoeiAls/', { title: secret, address: secret, brand: secret,
      conditions: secret, dateText: secret, merchantRef: secret, credentials: secret, potentialCustomer: secret })],
    held: [{ reason: 'offer-period-not-verified', title: secret }, { hold: 'merchant-attribution-ambiguous' }, { reason: secret }],
    duplicates: [{ reason: 'same-source-url', slug: secret }], skipped: [{ reason: 'ended', url: secret }],
  }), { rawReportSha256: knownHash, env: { GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: 'b'.repeat(40),
    GITHUB_RUN_ID: '19', GITHUB_RUN_ATTEMPT: '2', GITHUB_EVENT_NAME: 'schedule', GITHUB_TOKEN: secret } });
  assert(!JSON.stringify(result).includes(secret));
  assert.deepEqual(result.candidates, [{ url: 'https://www.instagram.com/p/DgaaIoeiAls/', evidenceHash: knownHash,
    benefit: { kind: '1+1', value: 1 }, validFrom: '2026-12-04', validUntil: '2026-12-31', district: '1100', category: 'food' }]);
  assert.deepEqual(result.web.errors, { 'http-429': 1, other: 2 });
  assert.deepEqual(result.web.coverage.districts, { '1100': { readablePages: 8, ambiguousBusinessDomains: 2 } });
  assert.equal(result.web.pilotRecentlyReadDomainsExcluded, 7);
  assert.equal(result.web.coverage.categories.post_partner.directoryRows, 4);
  assert.equal(result.web.coverage.districtCategories['1100/food'].directoryRows, 25);
  assert.deepEqual(result.held, { 'offer-period-not-verified': 1, 'merchant-attribution-ambiguous': 1, other: 1 });
  assert.deepEqual(result.source, { rawReportSha256: knownHash, repository: 'owner/repo', headSha: 'b'.repeat(40),
    runId: '19', runAttempt: '2', event: 'schedule' });
});

test('unsafe references, unverified hashes and invalid numeric or date data are dropped explicitly', () => {
  const good = row('https://bistro-example.at/aktionen');
  const report = sanitizeViennaCoverageArtifact(raw({ candidates: [good, good,
    row('https://www.instagram.com/p/DgaaIoeiAls/?access_token=' + secret),
    row('https://user:' + secret + '@bistro-example.at/aktionen'),
    row('https://bistro-example.at/aktionen%3Ftoken=' + secret),
    row('http://bistro-example.at/aktionen'), row('https://service.internal/aktionen'), row('https://127.0.0.1/aktionen'),
    row('https://bistro-example.at/februar', { validUntil: '2026-02-31' }),
    row('https://bistro-example.at/zahlendatum', { validFrom: 0 }),
    row('https://bistro-example.at/rabatt', { benefit: { kind: 'percent', value: 125 } }),
    row('https://bistro-example.at/preis', { benefit: { kind: 'price-eur', value: '5.90' } }),
    row('https://bistro-example.at/hash', { evidenceHash: secret }),
  ] }));
  assert.equal(report.candidates.length, 1);
  assert.deepEqual(report.droppedCandidates, { 'repeat-reference': 1, 'unsafe-reference': 6, 'invalid-validity': 2,
    'invalid-benefit': 2, 'invalid-evidence-hash': 1 });
  assert(!JSON.stringify(report).includes(secret));
});

test('empty, missing, skipped and unsupported reports keep different evidence statuses', () => {
  assert.equal(sanitizeViennaCoverageArtifact(raw()).candidateCount, 0);
  const missing = sanitizeViennaCoverageArtifact(raw({ candidates: null, held: undefined }));
  assert.equal(missing.status, 'candidate-inventory-unavailable');
  assert.equal(missing.candidateCount, null);
  assert.equal(missing.held, null);
  assert.equal(sanitizeViennaCoverageArtifact({ mode: 'review-only', status: 'daily-run-already-completed' }).status,
    'daily-run-already-completed');
  assert.equal(sanitizeViennaCoverageArtifact(raw({ generatedAt: '2026-02-31T12:00:00Z' })).status, 'unsupported-report');
});

test('artifact refuses sensitive decoded path segments and oversized prices', () => {
  const sensitive = ['reset', 'token', '%76erify', 'oauth', 'auth-callback', 'password', '%70rivate', 'session'];
  const report = sanitizeViennaCoverageArtifact(raw({ candidates: [
    ...sensitive.map(segment => row(`https://bistro-example.at/aktionen/${segment}/${secret}`)),
    row(`https://bistro-example.at/aktionen/%2576erify/${secret}`),
    row(`https://bistro-example.at/aktionen%3Btoken/${secret}`),
    row('https://bistro-example.at/unrealistisch', { benefit: { kind: 'price-eur', value: 1e100 } }),
    row('https://bistro-example.at/sessional-angebot', { benefit: { kind: 'price-eur', value: 9.99 } }),
    row('https://bistro-example.at/kaffee-f%C3%BCr-zwei'),
  ] }));
  assert.deepEqual(report.droppedCandidates, { 'unsafe-reference': 10, 'invalid-benefit': 1 });
  assert.deepEqual(report.candidates.map(item => item.url), [
    'https://bistro-example.at/sessional-angebot', 'https://bistro-example.at/kaffee-f%C3%BCr-zwei',
  ]);
  assert(!JSON.stringify(report).includes(secret));
});

test('CLI proves exact input bytes, emits no stdout and never overwrites an existing artifact', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'vienna-coverage-artifact-'));
  try {
    const script = fileURLToPath(new URL('./vienna-coverage-artifact.mjs', import.meta.url));
    const input = path.join(cwd, 'raw.json'), output = path.join(cwd, 'proof.json');
    const bytes = JSON.stringify(raw({ conditions: secret })) + '\n';
    fs.writeFileSync(input, bytes);
    assert.equal(execFileSync(process.execPath, [script, input, output], { encoding: 'utf8' }), '');
    const original = fs.readFileSync(output, 'utf8');
    assert.equal(JSON.parse(original).source.rawReportSha256, createHash('sha256').update(bytes).digest('hex'));
    const repeated = spawnSync(process.execPath, [script, input, output], { encoding: 'utf8' });
    assert.notEqual(repeated.status, 0);
    assert.equal(fs.readFileSync(output, 'utf8'), original);
    fs.writeFileSync(input, `{\n${secret}`);
    const bad = spawnSync(process.execPath, [script, input, path.join(cwd, 'bad.json')], { encoding: 'utf8' });
    assert.notEqual(bad.status, 0);
    assert(!bad.stderr.includes(secret));
    assert.deepEqual(fs.readdirSync(cwd).sort(), ['proof.json', 'raw.json']);
  } finally { fs.rmSync(cwd, { force: true, recursive: true }); }
});
