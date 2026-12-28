import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { publicationConsumers, parsePagesPolicy, isPublicChange, publicationPlan, pagesConfiguration, publicSourceManifest,
  verifyPagesBuild, successfulPagesBaseline, currentMainGuard, PAGES_WRITERS, PAGES_WRITER_IDENTITIES,
  REQUIRED_PRIVATE_FILES, REQUIRED_PUBLIC_FILES, PAGES_WORKFLOW_NAME } from './prepare-pages-publication.mjs';

const repository = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const config = fs.readFileSync(path.join(repository, 'docs/_config.yml'), 'utf8');
const policy = parsePagesPolicy(config);
function fixture(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-publication-'));
  const put = (file, value = file) => { const name = path.join(root, file); fs.mkdirSync(path.dirname(name), { recursive: true }); fs.writeFileSync(name, value); };
  try {
    put('docs/_config.yml', config);
    for (const file of REQUIRED_PUBLIC_FILES) put(`docs/${file}`, file === 'CNAME' ? 'freefinder.at\n' : file);
    for (const file of policy.exclude) put(`docs/${file}`, 'private-state');
    put('docs/assets/approved-deal-photos/current.jpg', Buffer.from([255, 216, 1, 2, 255, 217]));
    put('docs/live-deal-quality-report.json', '{"current":true}\n');
    fn({ root, put, build() {
      for (const row of publicSourceManifest(root).files) put(`_site/${row.path}`, fs.readFileSync(path.join(root, 'docs', row.path)));
    } });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
function git(root, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const result = spawnSync('git', ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'user.name=Offline Pages Test',
    '-c', 'user.email=pages@example.test', ...args], { cwd: root, env: { ...env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); return result.stdout.trim();
}
function commit(root) { git(root, ['add', '.']); git(root, ['commit', '-qm', 'offline fixture']); return git(root, ['rev-parse', 'HEAD']); }

test('all public feeds, maps, selections, images, reports and app associations trigger publication', () => {
  for (const file of ['deals.json', 'deal-map-locations.json', 'deal-of-the-day.json', 'deal-of-the-week.json',
    'live-deal-quality-report.json', 'assets/approved-deal-photos/new.jpg', '.well-known/apple-app-site-association',
    '.well-known/assetlinks.json', 'new-public-resource.json', '_config.yml', 'CNAME']) assert.equal(isPublicChange(`docs/${file}`, policy), true, file);
});

test('reviews-only Slack identities and every existing Jekyll exclusion skip the public build', () => {
  for (const file of ['reviews/slack-live-deal-list-state.json', 'reviews/server-blog-public-receipt.json',
    'reviews/live-deal-integrity-state.json', 'source-state/internal.json', ...policy.exclude.map(file => `docs/${file}`)])
    assert.equal(isPublicChange(file, policy), false, file);
});

test('publisher changes are relevant, ordinary backend and test-only changes are not', () => {
  for (const file of ['.github/workflows/pages-publication.yml', 'scripts/prepare-pages-publication.mjs',
    'scripts/repository-secret-guard.mjs', 'scripts/test-pages-public-boundary.rb']) assert.equal(isPublicChange(file, policy), true);
  for (const file of ['scripts/test-pages-publication.mjs', 'scraper/slack-approve.js']) assert.equal(isPublicChange(file, policy), false);
});

test('real multi-commit diff includes deletes and renames but skips internal-only commits', () => fixture(({ root, put }) => {
  git(root, ['init', '-q']); const initial = commit(root);
  put('reviews/slack-live-deal-list-state.json', '{}'); put('docs/deals-pending-all.json', 'updated private queue');
  const internal = commit(root);
  const plan = before => publicationPlan({ root, eventName: 'push', event: { ref: 'refs/heads/main', before }, sha: git(root, ['rev-parse', 'HEAD']) });
  assert.equal(plan(initial).publish, false);
  fs.renameSync(path.join(root, 'docs/live-deal-quality-report.json'), path.join(root, 'docs/new-report.json'));
  commit(root);
  const result = plan(internal); assert.equal(result.publish, true);
  assert.deepEqual(result.publicChanges, ['docs/live-deal-quality-report.json', 'docs/new-report.json']);
  assert.equal(plan(initial).publish, true, 'all commits in the push are considered');
}));

test('an unavailable shallow push range builds conservatively, without fetching or claiming no public changes', () => fixture(({ root }) => {
  git(root, ['init', '-q']); const sha = commit(root);
  const result = publicationPlan({ root, eventName: 'push', sha, event: { ref: 'refs/heads/main', before: 'a'.repeat(40) } });
  assert.equal(result.publish, true); assert.equal(result.reason, 'push-range-unavailable');
  assert.equal(publicationPlan({ root, eventName: 'push', sha, event: { ref: 'refs/heads/main', before: '0'.repeat(40) } }).publish, true);
  assert.equal(publicationPlan({ root, eventName: 'push', sha, baseline: null,
    event: { ref: 'refs/heads/main', before: sha } }).publish, true,
  'an unavailable deployment baseline cannot hide public data from a previous failed publication');
}));

test('manual validation remains available while branches and unsupported events cannot publish', () => fixture(({ root }) => {
  assert.equal(publicationPlan({ root, eventName: 'workflow_dispatch' }).publish, true);
  assert.equal(publicationPlan({ root, eventName: 'pull_request' }).publish, false);
  assert.equal(publicationPlan({ root, eventName: 'push', event: { ref: 'refs/heads/feature' } }).publish, false);
}));

test('completed GITHUB_TOKEN writers publish from the last successful deployment even when writer head precedes its generated commit', () => fixture(({ root, put }) => {
  git(root, ['init', '-q']); const deployed = commit(root);
  put('reviews/internal.json', '{}'); const writerHead = commit(root);
  put('docs/deals.json', 'approved public change'); const generated = commit(root);
  const event = { action: 'completed', workflow_run: { name: 'Slack approval full scan',
    path: '.github/workflows/approve-deals.yml', workflow_id: 234643359, head_branch: 'main',
    head_sha: writerHead, conclusion: 'failure', head_repository: { full_name: 'owner/repo' } } };
  const options = { root, repository: 'owner/repo', eventName: 'workflow_run', sha: generated, baseline: { sha: deployed }, event };
  assert.equal(publicationPlan(options).publish, true, 'a later failed job does not suppress already committed approved data');
  assert.deepEqual(publicationPlan(options).publicChanges, ['docs/deals.json']);
  assert.equal(publicationPlan({ ...options, baseline: { sha: generated } }).publish, false, 'already published snapshot is deduplicated');
  for (const mutation of [{ path: '.github/workflows/pages-publication.yml' }, { workflow_id: 448315067 },
    { path: '.github/workflows/slack-live-deal-list.yml' }, { path: '.github/workflows/server-blog-publication.yml' },
    { path: undefined }, { workflow_id: undefined },
    { head_branch: 'other' }, { head_repository: { full_name: 'fork/repo' } }])
    assert.equal(publicationPlan({ ...options, event: { ...event, workflow_run: { ...event.workflow_run, ...mutation } } }).publish, false);
}));

test('real run-name overrides do not reject exact writer identities, while matching display names never authorize another workflow', () => fixture(({ root, put }) => {
  git(root, ['init', '-q']); const deployed = commit(root);
  put('docs/deals.json', 'approved public change'); const sha = commit(root);
  const run = { name: 'Slack approval full scan', path: '.github/workflows/approve-deals.yml', workflow_id: 234643359,
    head_branch: 'main', head_repository: { full_name: 'owner/repo' } };
  const plan = patch => publicationPlan({ root, repository: 'owner/repo', eventName: 'workflow_run', sha,
    baseline: { sha: deployed }, event: { action: 'completed', workflow_run: { ...run, ...patch } } });
  assert.equal(plan({}).publish, true);
  assert.equal(plan({ name: 'Slack approval targeted' }).publish, true);
  assert.equal(plan({ name: '✅ Approve Deals from Slack', workflow_id: 1 }).publish, false);
  assert.equal(plan({ name: '✅ Approve Deals from Slack', path: '.github/workflows/other.yml' }).publish, false);
}));

test('Instagram media completion checks the exact worker and distinguishes checkpoint writes from public updates', () => fixture(({ root, put }) => {
  const worker = PAGES_WRITER_IDENTITIES.find(row => row.path === '.github/workflows/instagram-media-worker.yml');
  const graph = PAGES_WRITER_IDENTITIES.find(row => row.path === '.github/workflows/meta-instagram-deals.yml');
  assert.equal(worker?.name, 'Instagram Media Review');
  git(root, ['init', '-q']); const deployed = commit(root);
  const plan = (sha, patch = {}) => publicationPlan({ root, repository: 'owner/repo', eventName: 'workflow_run', sha,
    baseline: { sha: deployed }, event: { action: 'completed', workflow_run: { path: worker.path, workflow_id: worker.workflowId,
      head_branch: 'main', head_repository: { full_name: 'owner/repo' }, ...patch } } });
  put('source-state/instagram-media-report.json', '{}'); put('docs/meta-instagram-state.json', '{}');
  assert.equal(plan(commit(root)).reason, 'internal-state-only');
  put('docs/deals.json', '{"deals":[]}');
  const integrity = commit(root);
  assert.deepEqual(plan(integrity).publicChanges, ['docs/deals.json']);
  assert.equal(plan(integrity, { workflow_id: graph.workflowId }).publish, false);
  assert.equal(plan(integrity, { path: graph.path }).publish, false);
}));

test('deployment baseline accepts only current successful main/site status, never an old inactive success', async () => {
  const calls = [];
  const rows = [
    { id: 3, environment: 'github-pages', ref: 'main', sha: 'c'.repeat(40) },
    { id: 2, environment: 'github-pages', ref: 'main', sha: 'b'.repeat(40) },
    { id: 1, environment: 'github-pages', ref: 'main', sha: 'a'.repeat(40) },
  ];
  const result = await successfulPagesBaseline({ repository: 'owner/repo', readAPI: async endpoint => {
    calls.push(endpoint);
    if (endpoint.includes('?environment=')) return rows;
    if (endpoint.includes('/3/')) return [{ state: 'inactive' }, { state: 'success' }];
    if (endpoint.includes('/2/')) return [{ state: 'success', environment: 'github-pages', environment_url: 'https://other.example/' }];
    return [{ state: 'success', environment: 'github-pages', environment_url: 'https://freefinder.at/' }];
  } });
  assert.deepEqual(result, { sha: 'a'.repeat(40), deploymentId: 1 }); assert.equal(calls.length, 4);
  assert.ok(calls.every(endpoint => endpoint.startsWith('/repos/owner/repo/')));
  const bounded = await successfulPagesBaseline({ repository: 'owner/repo', readAPI: async endpoint => endpoint.includes('?environment=')
    ? [...rows, { ...rows[2], id: 4 }] : [{ state: 'inactive' }, { state: 'success' }] });
  assert.equal(bounded, null, 'no fabricated current deployment when the bounded status scan is inconclusive');
});

test('an older queued public artifact is blocked, internal advancement is allowed, and unknown comparison fails closed', () => fixture(({ root, put }) => {
  git(root, ['init', '-q']); const source = commit(root);
  put('reviews/slack-live-deal-list-state.json', '{}'); put('docs/deals-pending-all.json', 'private update');
  const internal = commit(root);
  assert.equal(currentMainGuard({ root, sourceSha: source, currentSha: internal }).current, true);
  put('docs/deals.json', 'newer public feed'); const publicHead = commit(root);
  assert.equal(currentMainGuard({ root, sourceSha: source, currentSha: publicHead }).current, false);
  assert.equal(currentMainGuard({ root, sourceSha: source, currentSha: 'f'.repeat(40) }).current, false);
  assert.equal(currentMainGuard({ root, sourceSha: source, currentSha: null }).current, false);
}));

test('the real predeploy CLI fails an obsolete or unknown environment job instead of recording a false successful deployment', () => fixture(({ root, put }) => {
  git(root, ['init', '-q', '-b', 'main']); const source = commit(root);
  const invoke = () => spawnSync(process.execPath, [path.join(repository, 'scripts/prepare-pages-publication.mjs'), '--current-main-guard'],
    { cwd: root, env: { ...process.env, GITHUB_SHA: source }, encoding: 'utf8' });
  assert.equal(invoke().status, 1, 'missing origin is not a successful environment deployment');
  git(root, ['remote', 'add', 'origin', root]);
  put('reviews/internal.json', '{}'); commit(root);
  assert.equal(invoke().status, 0, 'internal-only advancement preserves the public snapshot');
  put('docs/deals.json', 'newer feed'); commit(root);
  const obsolete = invoke(); assert.equal(obsolete.status, 1);
  assert.equal(JSON.parse(obsolete.stdout).current, false);
}));

test('shallow deployment checks compare trees without downloading unrelated file contents', () => fixture(({ root, put }) => {
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'uploadpack.allowFilter', 'true']);
  const source = commit(root);
  const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-shallow-'));
  try {
    git(root, ['clone', '-q', '--no-local', '--depth=1', root, checkout]);
    const invoke = () => spawnSync(process.execPath, [path.join(repository, 'scripts/prepare-pages-publication.mjs'), '--current-main-guard'],
      { cwd: checkout, env: { ...process.env, GITHUB_SHA: source, GITHUB_OUTPUT: os.devNull }, encoding: 'utf8' });
    put('reviews/internal.json', '{"changed":"only internal data"}');
    const internal = commit(root);
    const result = invoke();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).reason, 'current-public-snapshot');
    const blob = git(root, ['rev-parse', internal + ':reviews/internal.json']);
    const localObjects = git(checkout, ['cat-file', '--batch-all-objects', '--batch-check=%(objectname)']);
    assert.ok(!localObjects.split('\n').includes(blob), 'unneeded content fetched for a path-only comparison');
    put('docs/deals.json', 'changed public content');
    commit(root);
    const obsolete = invoke();
    assert.equal(obsolete.status, 1, obsolete.stderr);
    assert.equal(JSON.parse(obsolete.stdout).reason, 'newer-public-snapshot-awaits-publication');
  } finally { fs.rmSync(checkout, { recursive: true, force: true }); }
}));

test('legacy mode is read-only and refuses deployment until the existing site is switched to Actions', () => {
  const baseline = { cname: 'freefinder.at', https_enforced: true, build_type: 'legacy', source: { branch: 'main', path: '/docs' } };
  const before = structuredClone(baseline);
  assert.equal(pagesConfiguration(baseline).deploy, false); assert.deepEqual(baseline, before);
  assert.equal(pagesConfiguration({ ...baseline, build_type: 'workflow' }).deploy, true);
  for (const patch of [{ cname: 'other.example' }, { https_enforced: false }, { build_type: 'unknown' }, { source: { branch: 'other', path: '/docs' } }])
    assert.throws(() => pagesConfiguration({ ...baseline, ...patch }));
});

test('public policy retains all private exclusions and association files, and fails closed on unsupported YAML', () => {
  for (const file of REQUIRED_PRIVATE_FILES) assert.ok(policy.exclude.includes(file));
  for (const bad of [config.replace('  - .well-known\n', ''), config.replace('  - deal-admin.html\n', ''),
    config.replace('  - deals-pending-tiktok-api.json\n', ''),
    config + '\nplugins:\n  - custom-plugin\n', config + '\nexclude:\n  - ../reviews\n',
    config + '\ninclude:\n  - .env\n', config + '\nexclude:\n  - deals.json\n']) assert.throws(() => parsePagesPolicy(bad));
});

test('build verification proves exact static bytes, including .well-known and all images/reports', () => fixture(({ root, build }) => {
  build(); const result = verifyPagesBuild({ root });
  assert.equal(result.associationFilesPreserved, true); assert.equal(result.staticFilesVerified, REQUIRED_PUBLIC_FILES.length + 2);
  assert.ok(result.publicFiles.some(row => row.path === 'assets/approved-deal-photos/current.jpg'));
  assert.ok(result.publicFiles.some(row => row.path === 'live-deal-quality-report.json'));
  assert.equal(result.manifestHash, publicSourceManifest(root).manifestHash);
}));

test('missing association, changed feed, changed image or excluded internal output prevents upload', () => {
  for (const attack of ['missing-association', 'changed-feed', 'changed-image', 'private-file', 'private-tiktok', 'private-markdown-output', 'hidden-file'])
    fixture(({ root, put, build }) => {
      build();
      if (attack === 'missing-association') fs.unlinkSync(path.join(root, '_site/.well-known/assetlinks.json'));
      if (attack === 'changed-feed') put('_site/deals.json', 'changed');
      if (attack === 'changed-image') put('_site/assets/approved-deal-photos/current.jpg', 'changed');
      if (attack === 'private-file') put('_site/deals-pending-all.json', 'private');
      if (attack === 'private-tiktok') put('_site/deals-pending-tiktok-api.json', 'private');
      if (attack === 'private-markdown-output') put('_site/slack-live-review-setup.html', 'private');
      if (attack === 'hidden-file') put('_site/.credentials', 'private');
      assert.throws(() => verifyPagesBuild({ root }), undefined, attack);
    });
});

test('symlink and .nojekyll cannot bypass the existing public boundary', () => {
  fixture(({ root, build }) => { build(); fs.symlinkSync(path.join(root, 'docs/deals-pending-all.json'), path.join(root, '_site/leak.json'));
    assert.throws(() => verifyPagesBuild({ root }), /symlink/); });
  fixture(({ root, put }) => { put('docs/.nojekyll', ''); assert.throws(() => publicSourceManifest(root), /bypassed/); });
});

test('workflow preserves publication consumers, domain setup, restricted permissions, exact Jekyll source and hidden association upload', () => {
  const workflow = fs.readFileSync(path.join(repository, '.github/workflows/pages-publication.yml'), 'utf8');
  assert.match(workflow, new RegExp(`name: ${PAGES_WORKFLOW_NAME}`));
  assert.match(workflow, /paths:\s+- 'docs\/\*\*'/); assert.doesNotMatch(workflow, /schedule:|cron:|reviews\/\*\*/);
  assert.ok(workflow.includes("- '.github/workflows/**'"), 'new or renamed writers must run the subscription inventory guard');
  assert.match(workflow, /verify_only:[\s\S]*?type: boolean[\s\S]*?default: false/);
  assert.match(workflow, /enablement: false/); assert.doesNotMatch(workflow, /npm ci|--method PATCH|--method POST/);
  assert.match(workflow, /source: \.\/docs\s+destination: \.\/_site/);
  assert.match(workflow, /include-hidden-files: true/); assert.match(workflow, /prepare-pages-publication\.mjs --verify _site/);
  assert.match(workflow, /needs\.build\.outputs\.deploy == 'true'/); assert.match(workflow, /inputs\.verify_only != true/);
  assert.match(workflow, /environment:\s+name: github-pages/); assert.match(workflow, /pages: write\s+id-token: write/);
  const actions = [...workflow.matchAll(/uses: (actions\/[a-z-]+)@([^\s]+)/g)];
  assert.equal(actions.length, 9); assert.ok(actions.every(([, , ref]) => /^[a-f0-9]{40}$/.test(ref)), 'official actions are pinned');
  const subscriptions = workflow.match(/workflow_run:\s+workflows:\n([\s\S]*?)    branches: \[main\]/)?.[1];
  assert.ok(subscriptions); const names = [...subscriptions.matchAll(/^      - '(.+)'$/gm)].map(match => match[1]);
  assert.deepEqual(names, PAGES_WRITERS);
  for (const forbidden of [PAGES_WORKFLOW_NAME, 'Slack Live Deal List', 'Server Blog Publication', 'Server Quality Publication'])
    assert.ok(!names.includes(forbidden), `no publication receipt loop: ${forbidden}`);
  assert.match(workflow, /types: \[completed\]/); assert.doesNotMatch(workflow, /workflow_run.conclusion == 'success'/);
  assert.match(workflow, /--deployed-baseline/); assert.match(workflow, /--current-main-guard/);
  assert.match(workflow, /if: steps.fresh.outputs.current == 'true'/);
  assert.match(workflow, /ref: \$\{\{ github.sha \}\}/);
  assert.match(workflow, /published: .*steps\.deployment\.outcome == 'success'/);
  for (const [key, name] of [['blog','server-blog-publication'], ['quality','server-quality-publication'], ['slack','slack-live-deal-list']]) {
    const job = workflow.split('\n  ' + key + ':\n')[1].split(/\n  \w+:\n/)[0];
    assert.match(job, /needs: \[build, deploy\]/);
    assert.match(job, /needs\.deploy\.result == 'success' && needs\.deploy\.outputs\.published == 'true'/);
    assert.ok(job.includes(`needs.build.outputs.${key} == 'true'`));
    assert.ok(job.includes(`uses: ./.github/workflows/${name}.yml`));
    assert.ok(job.includes(key === 'quality' ? 'contents: read' : 'contents: write'));
    if (key !== 'slack') assert.doesNotMatch(job, /secrets:/);
  }
  assert.doesNotMatch(workflow, /secrets: inherit/);
});

// An internal writer may skip a Pages subscription only for this one literal
// command. Fail closed on extra files, multiple writes and folded continuations.
const apiOutput = 'source-state/tiktok-api.json';
const apiWrite = 'run: node scripts/commit-generated.mjs --message "Collect TikTok API evidence [skip ci]" --files ' + apiOutput;
function isInternalApiWriter(file, text) {
  if (file !== 'tiktok-api.yml' || isPublicChange(apiOutput, policy)) return false;
  const lines = text.split(/\r?\n/).filter(line => line.trim() && !line.trimStart().startsWith('#'));
  const writes = lines.filter(line => /commit-generated|docs\//.test(line));
  if (writes.length !== 1 || writes[0].trimStart() !== apiWrite) return false;
  const next = lines[lines.indexOf(writes[0]) + 1];
  return !next || next.search(/\S/) <= writes[0].search(/\S/);
}

test('only the fixed internal TikTok API write can skip a public writer subscription', () => {
  const file = 'tiktok-api.yml', line = '        ' + apiWrite;
  assert.equal(isInternalApiWriter(file, line), true);
  assert.equal(isInternalApiWriter('other.yml', line), false);
  for (const changed of [line + ' docs/deals.json', line + '\n          extra.json',
    line + '\n' + line, line + ' docs/deals-pending-tiktok-api.json',
    line.replace(apiOutput, 'docs/live-deal-quality-report.json'),
    line.replace(apiOutput, 'source-state/*.json')]) assert.equal(isInternalApiWriter(file, changed), false);
});

test('every existing public generated-state writer has a completion bridge, independent of GITHUB_TOKEN and skip-ci text', () => {
  const workflows = path.join(repository, '.github/workflows');
  assert.equal(new Set(PAGES_WRITER_IDENTITIES.map(row => row.workflowId)).size, PAGES_WRITERS.length);
  for (const row of PAGES_WRITER_IDENTITIES) {
    assert.ok(Number.isSafeInteger(row.workflowId) && row.workflowId > 0);
    assert.equal(fs.readFileSync(path.join(repository, row.path), 'utf8').match(/^name: ["']?(.+?)["']?$/m)?.[1], row.name);
  }
  for (const file of fs.readdirSync(workflows).filter(file => file.endsWith('.yml'))) {
    const text = fs.readFileSync(path.join(workflows, file), 'utf8');
    if (file === 'tiktok-api.yml') {
      assert.ok(isInternalApiWriter(file, text), 'TikTok API writes must stay limited to its internal state file');
      continue;
    }
    // Both Instagram workflows delegate to commit-generated, including its due feed audit.
    const directWriter = text.includes('node scripts/commit-generated.mjs') && text.includes('docs/') && file !== 'slack-live-deal-list.yml';
    if (!directWriter && !text.includes('node scripts/commit-meta-instagram.mjs')) continue;
    const name = text.match(/^name: ["']?(.+?)["']?$/m)?.[1];
    assert.ok(PAGES_WRITER_IDENTITIES.some(row => row.name === name && row.path === `.github/workflows/${file}`),
      `missing public writer subscription and identity: ${file} (${name})`);
  }
});

test('only affected consumers run after deployment, pending receipts survive unrelated changes', () => fixture(({ root, put }) => {
  const scope = (...files) => publicationConsumers({publish:files.length > 0, publicChanges:files},root);
  const none = {blog:false,quality:false,slack:false};
  assert.deepEqual(scope(),none);
  assert.deepEqual(scope('docs/deal-integrity-status.json'),{...none,quality:true});
  assert.deepEqual(scope('docs/deals.json'),{...none,quality:true,slack:true});
  assert.deepEqual(scope('docs/blog/new.html'),{...none,blog:true});
  assert.deepEqual(publicationConsumers({publish:true},root),{quality:true,blog:true,slack:true});
  const articlePath='docs/blog/new.html',day='2026-12-27';
  put('reviews/server-blog-report.json',JSON.stringify({status:'prepared-for-publication',day,articlePath,articleHash:'proof'}));
  assert.equal(scope('docs/index.html').blog,true);
  put('reviews/server-blog-public-receipt.json',JSON.stringify({published:true,day,articlePath,checks:[{file:articlePath,verified:true,actual:'proof'}]}));
  assert.equal(scope('docs/index.html').blog,false);
}));
