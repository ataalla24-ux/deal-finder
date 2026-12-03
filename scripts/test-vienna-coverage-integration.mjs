import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const workflow = file => readFileSync(new URL(`.github/workflows/${file}`, root), 'utf8');

function step(file, name) {
  const lines = workflow(file).split('\n');
  const first = lines.findIndex(line => line === `      - name: ${name}`);
  assert.notEqual(first, -1, name);
  const following = lines.slice(first + 1).findIndex(line => /^      - /.test(line));
  const stepLines = lines.slice(first + 1, following === -1 ? undefined : first + 1 + following);
  const run = stepLines.indexOf('        run: |');
  if (run === -1) return { config: stepLines.join('\n') };
  const commands = stepLines.slice(run + 1).filter(line => !line || line.startsWith('          '));
  return { config: stepLines.slice(0, run).join('\n'), script: commands.map(line => line.slice(10)).join('\n') };
}

function runBash(script, env = {}) {
  const result = spawnSync('bash', ['-e', '-o', 'pipefail'], { input: script, env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return result.stdout;
}

test('merchant publication keeps the six existing files on a failed report and commits the coverage pair together', () => {
  const file = 'vienna-merchant-discovery.yml';
  const coverage = step(file, 'Describe verified source coverage without extra requests');
  assert.match(coverage.config, /continue-on-error: true/);
  const commit = step(file, 'Save discovery sources only');
  const call = (outcome) => runBash(`node() { printf '%s\n' "$@"; }\n${commit.script}`,
    { COVERAGE_BUILD_OUTCOME: outcome }).trim().split('\n');
  const legacy = call('failure');
  const originalFiles = legacy.slice(legacy.indexOf('--files') + 1);
  assert.deepEqual(originalFiles, [
    'reviews/vienna-merchant-directory.json', 'reviews/vienna-merchant-website-state.json',
    'reviews/vienna-merchant-discovery-report.json', 'reviews/vienna-merchant-offer-state.json',
    'docs/deals-pending-vienna-websites.json', 'docs/vienna-discovery-accounts.json',
  ]);
  assert.deepEqual(call('skipped'), legacy);
  assert.deepEqual(call('success'), [...legacy, 'reviews/vienna-coverage-registry.json', 'docs/vienna-coverage-report.json']);
});

test('existing pilot retains the 40/300 page caps, summary excludes raw review entries and cache save follows failures', () => {
  const file = 'vienna-deal-coverage-v2.yml';
  const coverage = step(file, 'Validate source coverage reports using saved inputs only');
  assert.match(coverage.config, /continue-on-error: true/);
  const scan = step(file, 'Check public offers and previously verified Instagram evidence');
  const checkpoint = step(file, 'Check whether a cooldown checkpoint exists');
  assert.match(checkpoint.config, /always\(\).*github\.event_name == 'schedule' \|\| inputs\.live_scan/);
  assert.match(workflow(file), /- uses: actions\/cache\/save@v4\s+if:.*always\(\).*steps\.checkpoint\.outputs\.exists == 'true'/);
  const temp = mkdtempSync(join(tmpdir(), 'vienna-pilot-contract-'));
  try {
    const raw = 'MOCK-CAPTION-SENSITIVE-RAW-REVIEW';
    const mockedNode = `node() {
      printf '%s\n' "$@" > "$RUNNER_TEMP/arguments"
      while [ "$#" -gt 0 ]; do
        if [ "$1" = --out ]; then printf '%s\n' "$MOCK_REPORT" > "$2"; break; fi
        shift
      done
      printf '%s\n' "$MOCK_RAW"
    }`;
    const env = { RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: join(temp, 'step-summary'), GITHUB_OUTPUT: join(temp, 'outputs'),
      MOCK_RAW: raw, MOCK_REPORT: JSON.stringify({ localDay: '2026-12-04', candidates: [{ rawCaption: raw }] }) };
    for (const [event, cap] of [['workflow_dispatch', '40'], ['schedule', '300']]) {
      const output = runBash(`${mockedNode}\n${scan.script}`, { ...env, EVENT: event });
      const args = readFileSync(join(temp, 'arguments'), 'utf8').trim().split('\n');
      assert.equal(args[args.indexOf('--pages') + 1], cap);
      assert.equal(args[args.indexOf('--state') + 1], join(temp, 'ff-coverage-state', 'state.json'));
      assert.equal(args[args.indexOf('--out') + 1], join(temp, 'ff-coverage-result.json'));
      assert(!output.includes(raw));
      assert.equal(JSON.parse(output).candidates, 1);
    }
    writeFileSync(env.GITHUB_OUTPUT, '');
    runBash(checkpoint.script, env);
    assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8'), '');
    writeFileSync(join(temp, 'ff-coverage-state', 'state.json'), '{"cooldowns":{"merchant.example":9999999999999}}');
    runBash(checkpoint.script, env);
    assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8'), 'exists=true\n');
    assert(!readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8').includes(raw));
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('Central coverage CLI writes a single report without touching the saved deal feed or Slack state', () => {
  const temp = mkdtempSync(join(tmpdir(), 'vienna-funnel-contract-'));
  const feed = '{"lastUpdated":"2026-12-02T18:00:00Z","deals":[{"id":"fixture-private-content"}]}';
  const seen = '{"seenPostKeys":["fixture-private-slack-key"]}';
  try {
    mkdirSync(join(temp, 'docs'));
    writeFileSync(join(temp, 'docs', 'deals.json'), feed);
    writeFileSync(join(temp, 'docs', 'slack-seen-posts.json'), seen);
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('scripts/vienna-coverage-funnel.mjs', root)), '--write'],
      { cwd: temp, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || String(result.error));
    assert.deepEqual(readdirSync(join(temp, 'docs')).sort(), ['deals.json', 'slack-seen-posts.json', 'vienna-coverage-funnel.json']);
    assert.equal(readFileSync(join(temp, 'docs', 'deals.json'), 'utf8'), feed);
    assert.equal(readFileSync(join(temp, 'docs', 'slack-seen-posts.json'), 'utf8'), seen);
    const report = readFileSync(join(temp, 'docs', 'vienna-coverage-funnel.json'), 'utf8');
    assert(!report.includes('fixture-private-'));
    assert.equal(JSON.parse(report).savedState.repositoryFeed.listedOffers, 1);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('pilot artifact CLI retains exact public offer references and drops sensitive raw content', () => {
  const temp = mkdtempSync(join(tmpdir(), 'vienna-artifact-contract-'));
  const raw = 'MOCK-CREDENTIAL-NOT-PUBLIC';
  const hash = 'a'.repeat(64);
  try {
    const input = join(temp, 'raw.json');
    const output = join(temp, 'pilot.json');
    const offer = { evidenceHash: hash, benefit: { kind: '1+1', value: 1 }, validUntil: '2026-12-10',
      coverage: { district: '1080', category: 'cafe' }, caption: raw, conditions: raw, cookies: [raw] };
    writeFileSync(input, JSON.stringify({ schemaVersion: 2, mode: 'review-only', generatedAt: '2026-12-04T06:00:00Z',
      localDay: '2026-12-04', checkoutToken: raw, web: { pageRequests: 1, rawCookie: raw, errors: { [raw]: 2 },
        coverage: { districts: { '1080': { readablePages: 1, capture: raw }, [raw]: { readablePages: 900 } } } },
      instagram: { newInstagramApiRequests: 0, headers: { authorization: raw } }, held: [{ reason: raw }], candidates: [
        { ...offer, url: 'https://www.instagram.com/reel/CafePost2026/' },
        { ...offer, url: `https://merchant.example/angebot?session=${raw}` },
        { ...offer, url: `https://test:${raw}@merchant.example/angebot` },
        { ...offer, url: `https://merchant.example/angebot%3Fsession%3D${raw}` },
      ] }));
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('scripts/vienna-coverage-artifact.mjs', root)), input, output],
      { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || String(result.error));
    assert(!result.stdout.includes(raw));
    const proof = readFileSync(output, 'utf8');
    assert(!proof.includes(raw));
    const artifact = JSON.parse(proof);
    assert.deepEqual(artifact.candidates, [{ url: 'https://www.instagram.com/p/CafePost2026/', evidenceHash: hash,
      benefit: { kind: '1+1', value: 1 }, validFrom: null, validUntil: '2026-12-10', district: '1080', category: 'cafe' }]);
    assert.deepEqual(artifact.droppedCandidates, { 'unsafe-reference': 3 });
    assert.deepEqual(artifact.web.errors, { other: 2 });
    assert.deepEqual(artifact.web.coverage.districts, { '1080': { readablePages: 1 } });
    assert.deepEqual(artifact.held, { other: 1 });
    assert.match(artifact.source.rawReportSha256, /^[a-f0-9]{64}$/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
