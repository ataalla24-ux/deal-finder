import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const workflowsDir = path.join(root, '.github', 'workflows');
const workflowFiles = fs.readdirSync(workflowsDir)
  .filter((file) => /\.ya?ml$/i.test(file))
  .sort();
const workflows = new Map(workflowFiles.map((file) => [
  file,
  fs.readFileSync(path.join(workflowsDir, file), 'utf8'),
]));

for (const [file, source] of workflows) {
  if (source.includes('group: deal-state-writer')) {
    assert.match(source, /cancel-in-progress: false\s+queue: max/, `${file} must retain pending manual actions`);
  }
  const liveCommit = source.search(/node scripts\/commit-generated\.mjs[^\n]*docs\/deals\.json/);
  if (liveCommit >= 0) {
    // Live-feed commits also generate SEO HTML, which imports package dependencies.
    const install = source.search(/^\s*(?:-\s+)?run:\s*npm ci(?:\s|$)/m);
    assert.ok(install >= 0 && install < liveCommit,
      `${file} must install locked dependencies before publishing live feed changes`);
  }
}
const removalWorkflow = workflows.get('deal-moderation.yml');
assert.ok(removalWorkflow.indexOf('node scripts/sync-featured-deal-references.mjs') >= 0);
assert.ok(removalWorkflow.indexOf('node scripts/sync-featured-deal-references.mjs')
  < removalWorkflow.indexOf('npm run test:production-feed'), 'Featured references must be repaired before validation');

function workflowJob(file, name) {
  return (workflows.get(file) || '').match(new RegExp(`^  ${name}:\\s*\\n([\\s\\S]*?)(?=^  [\\w-]+:\\s*\\n|$(?![\\s\\S]))`, 'm'))?.[1] || '';
}
function concurrencyFor(file, job) {
  const text = job ? workflowJob(file, job) : workflows.get(file) || '';
  const match = text.match(job
    ? /(?:^|\n)    concurrency:\s*\n\s+group:\s*([^\n]+)\n\s+cancel-in-progress:\s*([^\n]+)/
    : /(?:^|\n)concurrency:\s*\n\s+group:\s*([^\n]+)\n\s+cancel-in-progress:\s*([^\n]+)/);
  assert.ok(match, `${file}${job ? `/${job}` : ''} must define its writer concurrency`);
  assert.equal(match[2].trim(), 'false', `${file} must never cancel its active run`);
  return match[1].trim();
}

const slackDealPublishers = workflowFiles.filter((file) => (
  workflows.get(file).includes('node scraper/slack-notify.js')
));
assert.deepEqual(slackDealPublishers, ['daily-digest.yml'], 'only the central dispatch may publish deals to Slack');
const communityAcknowledgeWorkflows = workflowFiles.filter((file) => (
  workflows.get(file).includes('node scraper/ack-community-submissions.js')
));
assert.deepEqual(communityAcknowledgeWorkflows, ['daily-digest.yml']);

const slackNotifySource = fs.readFileSync(path.join(root, 'scraper', 'slack-notify.js'), 'utf8');
assert.match(
  slackNotifySource,
  /EXCLUDED_PENDING_FILES[\s\S]*deals-pending-instagram-verified\.json/,
  'the stale derived Instagram aggregate must not duplicate raw collector inputs',
);

const centralDispatch = workflows.get('daily-digest.yml');
assert.match(centralDispatch, /name:\s*["']Central Deal Dispatch["']/);
assert.match(centralDispatch, /cron:\s*['"]7,22,37,52 \* \* \* \*['"]/);
assert.match(centralDispatch, /workflow_run:[\s\S]*Meta Instagram Deal Discovery/);
assert.match(centralDispatch, /workflow_run:[\s\S]*Flights Vienna Scraper/);
assert.match(centralDispatch, /github\.event\.workflow_run\.conclusion == 'success'/);
assert.equal(concurrencyFor('daily-digest.yml'), 'deal-state-writer');
assert.ok(
  centralDispatch.indexOf('node scraper/slack-notify.js')
    < centralDispatch.indexOf('node scraper/ack-community-submissions.js'),
  'community submissions must only be acknowledged after central Slack publishing',
);
assert.match(centralDispatch, /commit-generated\.mjs --skip-conflicts/);
assert.match(centralDispatch, /docs\/slack-seen-posts\.json/, 'the reusable Slack seen index must be committed atomically');

const approvalWorkflow = workflows.get('approve-deals.yml');
assert.match(approvalWorkflow, /npm run logos:cache/);
assert.match(
  approvalWorkflow,
  /commit-generated\.mjs[^\n]*docs\/assets\/brand-logos/,
  'approval must commit newly cached logo files with the live feed that references them',
);

const collectors = new Map([
  ['apify-instagram-daily.yml', 'apify-instagram-scan'],
  ['community-submissions.yml', 'deal-state-writer'],
  ['flights-vienna.yml', 'flights-vienna-scan'],
  ['instagram-ai-agent.yml', 'instagram-ai-scan'],
  ['meta-instagram-deals.yml', 'meta-instagram-scan'],
  ['power-scraper.yml', 'power-scraper'],
  ['tiktok-deals.yml', 'tiktok-deal-scan'],
  ['wien-deals-combined.yml', 'wien-deals-combined'],
]);
for (const [file, expectedGroup] of collectors) {
  const text = workflows.get(file) || '';
  assert.equal(concurrencyFor(file, file === 'community-submissions.yml' ? 'intake' : undefined), expectedGroup, `${file} must run independently`);
  assert.doesNotMatch(text, /scraper\/slack-notify\.js/, `${file} must not publish deals directly`);
  assert.doesNotMatch(text, /docs\/deals-pending-all\.json/, `${file} must not write the shared queue`);
}

const queueWriterFiles = workflowFiles.filter((file) => {
  const text = workflows.get(file);
  return /commit-generated\.mjs[^\n]*docs\/deals-pending-(?:all|\*)\.json/.test(text);
});

assert.deepEqual(queueWriterFiles, [
  'approve-deals.yml',
  'daily-digest.yml',
  'deal-moderation.yml',
  'pending-deal-edit.yml',
  'refresh-pending-food-photos.yml',
  'repair-slack-queued-deal.yml',
]);
const sharedStateWriters = [
  'approve-deals.yml',
  'daily-digest.yml',
  'deal-moderation.yml',
  'live-deal-edit.yml',
  'pending-deal-edit.yml',
  'refresh-pending-food-photos.yml',
  'repair-slack-queued-deal.yml',
  'smart-summary.yml',
];
for (const file of sharedStateWriters) {
  assert.equal(concurrencyFor(file, file === 'approve-deals.yml' ? 'approve-deals' : undefined), 'deal-state-writer', `${file} must serialize shared deal state writes`);
  assert.match(
    workflows.get(file) || '',
    /uses:\s*actions\/checkout@v4[\s\S]{0,180}\n\s+ref:\s*main(?:\s|$)/,
    `${file} must checkout the latest main after waiting for the shared writer lock`,
  );
}

const summaryCheckout = workflowJob('smart-summary.yml', 'smart-summary').split('uses: actions/setup-node')[0];
assert.match(summaryCheckout, /fetch-depth:\s*1\s*$/m, 'Do not download historical media checkpoints while blocking Slack');
assert.match(summaryCheckout, /timeout-minutes:\s*5\s*$/m, 'Limit the checkout step under the shared writer lock');

for (const file of ['approve-deals.yml', 'community-submissions.yml']) {
  assert.doesNotMatch(workflows.get(file), /^concurrency:/m, `${file} must not lock read-only follow-up jobs`);
}
const approvalPreflight = workflowJob('approve-deals.yml', 'preflight');
const approvalWriter = workflowJob('approve-deals.yml', 'approve-deals');
const approvalConfirmation = workflowJob('approve-deals.yml', 'confirm-public-feed');
assert.match(approvalPreflight, /contents: read/);
assert.match(approvalPreflight, /ref: \$\{\{ github\.sha \}\}/, 'test commands and checked-out code must share the immutable workflow revision');
assert.doesNotMatch(approvalPreflight, /ref: main/, 'a newer main must not be certified by an older workflow definition');
assert.doesNotMatch(approvalPreflight, /group: deal-state-writer|secrets\.|commit-generated\.mjs/);
assert.match(approvalPreflight, /workflow-preflight-source\.mjs capture[\s\S]*Test immediate approval safeguards[\s\S]*Verify fixed photo publication[\s\S]*workflow-preflight-source\.mjs verify/);
assert.match(approvalWriter, /needs: preflight/);
assert.match(approvalWriter, /ref: main[\s\S]*needs\.preflight\.outputs\.source_hash[\s\S]*workflow-preflight-source\.mjs verify[\s\S]*community-private-state\.mjs hydrate/);
assert.doesNotMatch(approvalConfirmation, /group: deal-state-writer|commit-generated\.mjs/);
assert.match(approvalConfirmation, /needs: approve-deals[\s\S]*verify-slack-approval-public\.mjs/);
assert.doesNotMatch(workflowJob('community-submissions.yml', 'dispatch-watchdog-delivery'), /group: deal-state-writer/);
const intakePreflight = workflowJob('community-submissions.yml', 'preflight');
const intakeWriter = workflowJob('community-submissions.yml', 'intake');
assert.match(intakePreflight, /contents: read/);
assert.match(intakePreflight, /ref: \$\{\{ github\.sha \}\}/, 'Community preflight must test its immutable workflow revision');
assert.doesNotMatch(intakePreflight, /ref: main/);
assert.doesNotMatch(intakePreflight, /group: deal-state-writer|secrets\.|community-private-state\.mjs/);
assert.match(intakePreflight, /workflow-preflight-source\.mjs capture[\s\S]*Test community extraction and manual review[\s\S]*workflow-preflight-source\.mjs verify/);
assert.match(intakeWriter, /needs: preflight/);
assert.match(intakeWriter, /ref: main[\s\S]*needs\.preflight\.outputs\.source_hash[\s\S]*workflow-preflight-source\.mjs verify[\s\S]*community-private-state\.mjs load-intake/);

// Model computation can take six full provider deadlines. Only the two jobs
// that publish state may hold the shared queue used by Slack actions.
const liveReviewWorkflow = workflows.get('validate-live-deals.yml');
assert.equal(concurrencyFor('validate-live-deals.yml'), 'live-deal-llm-review');
assert.notEqual(concurrencyFor('validate-live-deals.yml'), concurrencyFor('live-deal-review.yml'),
  'slow AI computation must not hold the Slack review overview lane');
const liveReviewJobs = new Map([...liveReviewWorkflow.matchAll(/^  ([\w-]+):\s*\n([\s\S]*?)(?=^  [\w-]+:\s*\n|$(?![\s\S]))/gm)]
  .filter(([, , body]) => /runs-on:/.test(body)).map(([, name, body]) => [name, body]));
assert.deepEqual([...liveReviewJobs.keys()], ['maintain-live-deals', 'review-live-deals', 'publish-live-review']);
for (const name of ['maintain-live-deals', 'publish-live-review']) {
  const body = liveReviewJobs.get(name);
  assert.match(body, /concurrency:\s+group: deal-state-writer\s+cancel-in-progress: false\s+queue: max/,
    `${name} must retain the shared writer lock and pending actions`);
  assert.match(body, /uses:\s*actions\/checkout@v4[\s\S]{0,180}\n\s+ref:\s*main(?:\s|$)/,
    `${name} must read current main after acquiring its writer lock`);
  assert.match(body, /node scripts\/commit-generated\.mjs/, `${name} is a guarded writer job`);
}
const reviewComputeJob = liveReviewJobs.get('review-live-deals');
assert.doesNotMatch(reviewComputeJob, /group: deal-state-writer|node scripts\/commit-generated\.mjs/,
  'slow model computation must neither block Slack writers nor publish its stale feed snapshot');
assert.match(reviewComputeJob, /needs: maintain-live-deals/);
assert.match(liveReviewJobs.get('publish-live-review'), /needs: \[maintain-live-deals, review-live-deals\]/);

const pendingFoodPhotos = workflows.get('refresh-pending-food-photos.yml');
assert.match(pendingFoodPhotos, /^  workflow_dispatch:/m, 'targeted photo replacements must be explicitly dispatched');
assert.doesNotMatch(pendingFoodPhotos, /^  (?:schedule|workflow_run|push|pull_request|repository_dispatch):/m,
  'targeted photo replacements must not introduce automatic triggers');
assert.match(pendingFoodPhotos, /targets:[\s\S]*?type: string\s+required: true/,
  'photo replacements require an explicit exact target inventory');
assert.match(pendingFoodPhotos, /apply:[\s\S]*?type: boolean\s+default: false/,
  'photo replacements must default to read-only verification');
for (const variable of ['FREEFINDER_GENERATED_DEAL_PHOTOS','FREEFINDER_ASTRA_ENRICHMENT',
  'MAP_SOURCE_REQUESTS','MAP_GEOCODE_REQUESTS','MAP_REFRESH_BUSINESS']) {
  assert.match(pendingFoodPhotos, new RegExp(`^\\s+${variable}: ['"]0['"]$`, 'm'),
    `photo-only recovery must keep ${variable} disabled`);
}
assert.match(pendingFoodPhotos, /^\s+OPENAI_API_KEY: (['"])\1$/m,
  'photo-only recovery must have no model API key');
assert.doesNotMatch(pendingFoodPhotos, /secrets\.OPENAI_API_KEY|apply-pending-deal-edit|apply-pending-edit/,
  'photo-only recovery must not acquire a model key or apply semantic deal edits');
assert.match(pendingFoodPhotos, /run: node --test scripts\/test-refresh-pending-food-photos\.mjs/,
  'targeted replacement safeguards must pass before dispatch');
assert.ok(pendingFoodPhotos.indexOf('run: node --test scripts/test-refresh-pending-food-photos.mjs')
  < pendingFoodPhotos.indexOf('run: node scripts/refresh-pending-food-photos.mjs'));
assert.match(pendingFoodPhotos,
  /name: Preserve every confirmed replacement receipt\s+if: always\(\) && inputs\.apply\s+run: node scripts\/commit-generated\.mjs[^\n]*--files docs\/deals-pending-all\.json/,
  'every confirmed per-row receipt must be committed even if a later target fails');
assert.doesNotMatch(pendingFoodPhotos, /commit-generated\.mjs[^\n]*--skip-conflicts/,
  'targeted replacement receipts must retain the shared-queue conflict guard');

const moderationWorkflow = workflows.get('deal-moderation.yml');
assert.match(moderationWorkflow, /deal_ids:/, 'manual moderation accepts multiple exact IDs');
assert.match(moderationWorkflow, /deal_urls:/, 'manual moderation accepts multiple exact URLs');
assert.ok(
  moderationWorkflow.indexOf('npm run deals:stamp') < moderationWorkflow.indexOf('npm run test:production-feed'),
  'manual removals must refresh the feed contract before validation',
);

for (const [file, stepName, expectedRemovalGate] of [
  ['approve-deals.yml', 'Normalize Live Deals After Approvals', '0'],
  ['validate-live-deals.yml', 'Validate Live Deals', '0'],
]) {
  const text = workflows.get(file) || '';
  const stepStart = text.indexOf(stepName);
  const runStart = text.indexOf('run: node scraper/normalize-live-deals.js', stepStart);
  assert.ok(stepStart >= 0 && runStart > stepStart, `${file} must run live normalization`);
  const normalizationStep = text.slice(stepStart, runStart);
  assert.match(normalizationStep, /LIVE_DEAL_VALIDATION_APPLY:\s*['"]1['"]/);
  assert.match(normalizationStep, new RegExp(`LIVE_DEAL_REMOVALS_ENABLED:\\s*['"]${expectedRemovalGate}['"]`));
  assert.match(normalizationStep, new RegExp(`ALLOW_AUTOMATED_LIVE_REMOVALS:\\s*['"]${expectedRemovalGate}['"]`));
  if (expectedRemovalGate === '1') {
    assert.match(normalizationStep, /MIN_LIVE_AUTOREMOVE_EXPIRY_GRACE_HOURS:\s*['"]12['"]/);
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      ...(options.env || {}),
    },
    encoding: 'utf8',
  });
  if (!options.allowFailure && result.status !== 0) {
    throw new Error([
      `${command} ${args.join(' ')} failed with ${result.status}`,
      result.stdout,
      result.stderr,
    ].filter(Boolean).join('\n'));
  }
  return result;
}

function writeQueue(repoPath, ids) {
  const docsDir = path.join(repoPath, 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  const deals = ids.map((id) => ({
    id,
    title: `Deal ${id}`,
    url: `https://example.com/${id}`,
    slackTs: `1784550000.${id.charCodeAt(0)}`,
  }));
  fs.writeFileSync(path.join(docsDir, 'deals-pending-all.json'), `${JSON.stringify({
    deals,
    totalDeals: deals.length,
  }, null, 2)}\n`);
}

function configureGit(repoPath) {
  run('git', ['config', 'user.name', 'Queue Safety Test'], { cwd: repoPath });
  run('git', ['config', 'user.email', 'queue-safety@example.test'], { cwd: repoPath });
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'deal-queue-race-test-'));
try {
  const remotePath = path.join(tempRoot, 'remote.git');
  const seedPath = path.join(tempRoot, 'seed');
  const approvalJobPath = path.join(tempRoot, 'approval-job');
  const concurrentJobPath = path.join(tempRoot, 'concurrent-job');

  run('git', ['init', '--bare', remotePath]);
  run('git', ['init', seedPath]);
  configureGit(seedPath);
  run('git', ['checkout', '-b', 'main'], { cwd: seedPath });
  writeQueue(seedPath, ['a', 'b']);
  run('git', ['add', 'docs/deals-pending-all.json'], { cwd: seedPath });
  run('git', ['commit', '-m', 'seed queue'], { cwd: seedPath });
  run('git', ['remote', 'add', 'origin', remotePath], { cwd: seedPath });
  run('git', ['push', '-u', 'origin', 'main'], { cwd: seedPath });

  run('git', ['clone', '--branch', 'main', remotePath, approvalJobPath]);
  run('git', ['clone', '--branch', 'main', remotePath, concurrentJobPath]);
  configureGit(approvalJobPath);
  configureGit(concurrentJobPath);

  // Approval removes A locally while another workflow adds C remotely.
  writeQueue(approvalJobPath, ['b']);
  writeQueue(concurrentJobPath, ['a', 'b', 'c']);
  run('git', ['add', 'docs/deals-pending-all.json'], { cwd: concurrentJobPath });
  run('git', ['commit', '-m', 'concurrent queue addition'], { cwd: concurrentJobPath });
  run('git', ['push', 'origin', 'main'], { cwd: concurrentJobPath });

  const commitAttempt = run(process.execPath, [
    path.join(root, 'scripts', 'commit-generated.mjs'),
    '--message',
    'approval removes A',
    '--branch',
    'main',
    '--retries',
    '0',
    '--files',
    'docs/deals-pending-all.json',
  ], {
    cwd: approvalJobPath,
    allowFailure: true,
    env: {
      GIT_GENERATED_BRANCH: 'main',
      GIT_GENERATED_PUSH_RETRIES: '0',
    },
  });

  assert.notEqual(commitAttempt.status, 0, 'a same-file remote queue change must abort the generated commit');
  assert.match(
    `${commitAttempt.stdout}\n${commitAttempt.stderr}`,
    /Remote changed the same generated file\(s\).*docs\/deals-pending-all\.json.*Rerun this workflow/s,
  );

  const remoteQueueRaw = run('git', [
    '--git-dir',
    remotePath,
    'show',
    'main:docs/deals-pending-all.json',
  ]).stdout;
  const remoteQueue = JSON.parse(remoteQueueRaw);
  assert.deepEqual(remoteQueue.deals.map((deal) => deal.id), ['a', 'b', 'c']);
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

console.log('queue workflow safety ok');
