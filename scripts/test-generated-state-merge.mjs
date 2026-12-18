import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPT_PATH = path.resolve('scripts/commit-generated.mjs');
const GIT_ENV = {
  ...process.env,
  // This fixture creates only a local main branch. A branch-dispatched CI
  // run must not redirect its isolated remote to the caller's branch name.
  GITHUB_REF_NAME: 'main',
  GITHUB_REF: 'refs/heads/main',
  GIT_AUTHOR_NAME: 'Merge Test',
  GIT_AUTHOR_EMAIL: 'merge-test@example.com',
  GIT_COMMITTER_NAME: 'Merge Test',
  GIT_COMMITTER_EMAIL: 'merge-test@example.com',
};

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, env: GIT_ENV, encoding: 'utf8' });
  assert.equal(
    result.status,
    0,
    `${command} ${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`,
  );
  return result.stdout;
}

function writeQueue(directory, deals, updatedAt) {
  const docsDir = path.join(directory, 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.writeFileSync(path.join(docsDir, 'deals-pending-all.json'), `${JSON.stringify({
    deals,
    totalDeals: deals.length,
    updatedAt,
  }, null, 2)}\n`);
}

function writeCarrierPauses(directory, state) {
  fs.writeFileSync(path.join(directory, 'docs/carrier-benefit-pause.json'), JSON.stringify(state) + '\n');
}

function writeFixture(directory, name, payload) {
  fs.writeFileSync(path.join(directory, 'docs', name), JSON.stringify(payload) + '\n');
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'generated-state-merge-'));
const seedDir = path.join(tempDir, 'seed');
const remoteDir = path.join(tempDir, 'remote.git');
const localDir = path.join(tempDir, 'local');
const concurrentDir = path.join(tempDir, 'concurrent');
const verifyDir = path.join(tempDir, 'verify');
const replaceVerifyDir = path.join(tempDir, 'replace-verify');

try {
  fs.mkdirSync(seedDir, { recursive: true });
  run('git', ['init', '--initial-branch=main'], seedDir);
  writeQueue(seedDir, [{ id: 'approved-old', slackTs: '100.1', title: 'Old queue row' }], '2026-08-22T09:00:00.000Z');
  fs.writeFileSync(path.join(seedDir, 'docs/vienna-food-benefit-pause.json'), '{"retryAt":""}\n');
  writeCarrierPauses(seedDir, {});
  writeFixture(seedDir, 'reviewed-social-source-pause.json', {});
  writeFixture(seedDir, 'deals-pending-firecrawl2.json', { deals: [
    { id: 'corrected', title: 'Old title', verified: false },
    { id: 'removed', title: 'Old campaign' },
    { id: 'edited-during-prune', title: 'Original' },
  ] });
  writeFixture(seedDir, 'instagram-merchant-registry.json', { accounts: [{ username: 'before' }] });
  run('git', ['add', 'docs'], seedDir);
  run('git', ['commit', '-m', 'seed queue'], seedDir);
  fs.mkdirSync(remoteDir, { recursive: true });
  run('git', ['init', '--bare'], remoteDir);
  run('git', ['remote', 'add', 'origin', remoteDir], seedDir);
  run('git', ['push', '-u', 'origin', 'main'], seedDir);

  run('git', ['clone', '--branch', 'main', remoteDir, localDir], tempDir);
  run('git', ['clone', '--branch', 'main', remoteDir, concurrentDir], tempDir);

  // A concurrent approval removes the old row and another source adds a row.
  writeQueue(concurrentDir, [{ id: 'remote-new', slackTs: '200.1', title: 'Remote deal' }], '2026-08-22T10:00:00.000Z');
  fs.writeFileSync(path.join(concurrentDir, 'docs/vienna-food-benefit-pause.json'), '{"retryAt":"2026-11-10T00:00:00Z"}\n');
  writeCarrierPauses(concurrentDir, {'https://www.a1.net':{retryAt:'2026-11-10T00:00:00Z'}});
  writeFixture(concurrentDir, 'reviewed-social-source-pause.json', {'https://www.napoleon.wien':{retryAt:'2026-11-14T00:00:00Z'}});
  writeFixture(concurrentDir, 'deals-pending-firecrawl2.json', { deals: [
    { id: 'corrected', title: 'Reviewed title', verified: false },
    { id: 'edited-during-prune', title: 'New human correction' },
    { id: 'remote-source-new', title: 'Remote new offer' },
  ] });
  const remoteRegistry = { accounts: [{ username: 'fresh-remote', approvedDeals: 3 }] };
  writeFixture(concurrentDir, 'instagram-merchant-registry.json', remoteRegistry);
  run('git', ['add', 'docs'], concurrentDir);
  run('git', ['commit', '-m', 'approve old and add remote'], concurrentDir);
  run('git', ['push', 'origin', 'main'], concurrentDir);

  // This stale checkout posts a different new deal while still containing the
  // now-approved row. The three-way merge must not resurrect that old row.
  writeQueue(localDir, [
    { id: 'approved-old', slackTs: '100.1', title: 'Old queue row' },
    { id: 'local-new', slackTs: '300.1', title: 'Local deal' },
  ], '2026-08-22T11:00:00.000Z');
  fs.writeFileSync(path.join(localDir, 'docs/vienna-food-benefit-pause.json'), '{"retryAt":"2026-10-24T00:00:00Z"}\n');
  writeCarrierPauses(localDir, {'https://www.drei.at':{retryAt:'2026-11-11T00:00:00Z'}});
  writeFixture(localDir, 'reviewed-social-source-pause.json', {'https://www.napoleon.wien':{retryAt:'2026-11-13T00:00:00Z'}});
  writeFixture(localDir, 'deals-pending-firecrawl2.json', { deals: [
    { id: 'corrected', title: 'Stale automated title', verified: true },
    { id: 'removed', title: 'Stale enrichment' },
    { id: 'local-source-new', title: 'Local new offer' },
  ] });
  writeFixture(localDir, 'instagram-merchant-registry.json', { accounts: [{ username: 'stale-local' }] });
  // The ordinary strict approval writer must retain its authoritative output
  // even when the independently rebuilt helper registry changed concurrently.
  writeFixture(localDir, 'approval-checkpoint.json', { confirmed: true });
  const logoPath = 'docs/assets/brand-logos/xxxlutz-xxxlutz-at.png';
  const logoBytes = fs.readFileSync(logoPath);
  fs.mkdirSync(path.dirname(path.join(localDir, logoPath)), { recursive: true });
  fs.writeFileSync(path.join(localDir, logoPath), logoBytes);
  const logoPattern = 'docs/assets/brand-logos/*.png';
  for (const workflow of ['approve-deals', 'live-deal-edit']) {
    const yaml = fs.readFileSync(`.github/workflows/${workflow}.yml`, 'utf8');
    const command = yaml.split('\n').find(line => line.includes('scripts/commit-generated.mjs --message'));
    assert.ok(command.includes(`'${logoPattern}'`), `${workflow} must pass logo files to the publisher`);
  }
  run(process.execPath, [SCRIPT_PATH, '--message', 'strict approval with registry movement',
    '--files', 'docs/approval-checkpoint.json', 'docs/instagram-merchant-registry.json',
    'docs/deals-pending-firecrawl2.json', logoPattern], localDir);
  run(process.execPath, [
    SCRIPT_PATH,
    '--skip-conflicts',
    '--message',
    'merge generated queue',
    '--remote',
    'origin',
    '--branch',
    'main',
    '--files',
    'docs/deals-pending-all.json',
    'docs/vienna-food-benefit-pause.json',
    'docs/carrier-benefit-pause.json',
    'docs/reviewed-social-source-pause.json',
    'docs/deals-pending-firecrawl2.json',
    'docs/instagram-merchant-registry.json',
  ], localDir);

  run('git', ['clone', '--branch', 'main', remoteDir, verifyDir], tempDir);
  assert.deepEqual(fs.readFileSync(path.join(verifyDir, logoPath)), logoBytes);
  const payload = JSON.parse(fs.readFileSync(path.join(verifyDir, 'docs/deals-pending-all.json'), 'utf8'));
  assert.deepEqual(payload.deals.map((deal) => deal.id).sort(), ['local-new', 'remote-new']);
  assert.equal(payload.totalDeals, 2);
  const source = JSON.parse(fs.readFileSync(path.join(verifyDir, 'docs/deals-pending-firecrawl2.json')));
  assert.deepEqual(source.deals.map(row => row.id).sort(), ['corrected', 'edited-during-prune', 'local-source-new', 'remote-source-new']);
  assert.deepEqual(source.deals.find(row => row.id === 'corrected'), { id: 'corrected', title: 'Reviewed title', verified: true });
  assert.equal(source.deals.find(row => row.id === 'edited-during-prune').title, 'New human correction');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(verifyDir, 'docs/instagram-merchant-registry.json'))), remoteRegistry);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(verifyDir, 'docs/approval-checkpoint.json'))), { confirmed: true });
  assert.equal(JSON.parse(fs.readFileSync(path.join(verifyDir, 'docs/vienna-food-benefit-pause.json'))).retryAt, '2026-11-10T00:00:00Z');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(verifyDir, 'docs/carrier-benefit-pause.json'))), {
    'https://www.a1.net':{retryAt:'2026-11-10T00:00:00Z'}, 'https://www.drei.at':{retryAt:'2026-11-11T00:00:00Z'},
  });
  assert.equal(JSON.parse(fs.readFileSync(path.join(verifyDir, 'docs/reviewed-social-source-pause.json')))['https://www.napoleon.wien'].retryAt, '2026-11-14T00:00:00Z');

  // A source-owned collector may intentionally replace its own generated file
  // even if a verifier enriched the previous version while the collector ran.
  writeQueue(verifyDir, [{ id: 'remote-verification', title: 'Concurrent verifier output' }], '2026-08-22T12:00:00.000Z');
  fs.writeFileSync(path.join(verifyDir, 'docs/vienna-food-benefit-pause.json'), '{"retryAt":"2026-11-12T00:00:00Z"}\n');
  writeCarrierPauses(verifyDir, {'https://www.a1.net':{retryAt:'2026-11-12T00:00:00Z'},'https://www.drei.at':{retryAt:'2026-11-11T00:00:00Z'}});
  writeFixture(verifyDir, 'reviewed-social-source-pause.json', {'https://www.napoleon.wien':{retryAt:'2026-11-16T00:00:00Z'}});
  run('git', ['add', 'docs'], verifyDir);
  run('git', ['commit', '-m', 'concurrent verifier output'], verifyDir);
  run('git', ['push', 'origin', 'main'], verifyDir);

  writeQueue(localDir, [{ id: 'source-owned', title: 'Fresh collector output' }], '2026-08-22T13:00:00.000Z');
  fs.writeFileSync(path.join(localDir, 'docs/vienna-food-benefit-pause.json'), '{"retryAt":"2026-11-11T00:00:00Z"}\n');
  writeCarrierPauses(localDir, {'https://www.a1.net':{retryAt:'2026-11-11T00:00:00Z'},'https://www.hot.at':{retryAt:'2026-11-13T00:00:00Z'}});
  writeFixture(localDir, 'reviewed-social-source-pause.json', {'https://www.napoleon.wien':{retryAt:'2026-11-15T00:00:00Z'}});
  run(process.execPath, [
    SCRIPT_PATH,
    '--replace-conflicts',
    '--message',
    'replace source-owned generated state',
    '--remote',
    'origin',
    '--branch',
    'main',
    '--files',
    'docs/deals-pending-all.json',
    'docs/vienna-food-benefit-pause.json',
    'docs/carrier-benefit-pause.json',
    'docs/reviewed-social-source-pause.json',
  ], localDir);

  run('git', ['clone', '--branch', 'main', remoteDir, replaceVerifyDir], tempDir);
  const replacedPayload = JSON.parse(fs.readFileSync(path.join(replaceVerifyDir, 'docs/deals-pending-all.json'), 'utf8'));
  assert.deepEqual(replacedPayload.deals.map((deal) => deal.id), ['source-owned']);
  assert.equal(replacedPayload.totalDeals, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(replaceVerifyDir, 'docs/vienna-food-benefit-pause.json'))).retryAt, '2026-11-12T00:00:00Z', 'replace mode must not shorten a source pause');
  const carrierPauses=JSON.parse(fs.readFileSync(path.join(replaceVerifyDir, 'docs/carrier-benefit-pause.json')));
  assert.equal(carrierPauses['https://www.a1.net'].retryAt,'2026-11-12T00:00:00Z');
  assert.equal(carrierPauses['https://www.drei.at'].retryAt,'2026-11-11T00:00:00Z');
  assert.equal(carrierPauses['https://www.hot.at'].retryAt,'2026-11-13T00:00:00Z');
  assert.equal(JSON.parse(fs.readFileSync(path.join(replaceVerifyDir, 'docs/reviewed-social-source-pause.json')))['https://www.napoleon.wien'].retryAt, '2026-11-16T00:00:00Z', 'Even replace mode must preserve a later official-source refusal pause');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

console.log('generated state three-way merge tests passed');
