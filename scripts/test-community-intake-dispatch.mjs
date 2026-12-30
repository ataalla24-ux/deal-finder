import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const workflow = fs.readFileSync(path.join(root, '.github/workflows/daily-digest.yml'), 'utf8');
const step = name => workflow.split(`      - name: ${name}\n`)[1]?.split('\n      - ')[0];
const delivery = step('Deliver validated new deals to Slack');
const run = delivery?.split('        run: |\n')[1]?.split('\n').map(line => line.replace(/^          /, '')).join('\n');

test('Community completion and explicit recovery use the private fast path without unrelated collectors', () => {
  assert.match(workflow, /workflow_dispatch:\s+inputs:\s+community_intake_only:\s+description:[^\n]+\s+type: boolean\s+default: false/);
  const expression = workflow.match(/COMMUNITY_ONLY_DISPATCH: \$\{\{ (.+) \}\}/)?.[1];
  assert.ok(expression, 'the workflow must select its actual Community-only mode');
  const communityOnly = (eventName, inputs = {}, run = {}) => Boolean(Function('github', 'inputs', `return (${expression});`)({event_name: eventName, event: {workflow_run: run}}, inputs));
  const completed = {path: '.github/workflows/community-submissions.yml', name: 'Community Deal Intake', conclusion: 'success'};
  assert.equal(communityOnly('workflow_run', {}, completed), true, 'normal intake completion is fast without manual inputs');
  assert.equal(communityOnly('workflow_dispatch', {community_intake_only: true}), true);
  assert.equal(communityOnly('workflow_dispatch', {watchdog_community_recovery: true}), true);
  for (const [event, inputs, run] of [
    ['schedule', {}, completed], ['workflow_dispatch', {}, {}],
    ['workflow_run', {}, {...completed, path: '.github/workflows/power-scraper.yml'}],
    ['workflow_run', {}, {...completed, name: 'Unrelated collector'}],
    ['workflow_run', {}, {...completed, conclusion: 'failure'}],
  ]) assert.equal(communityOnly(event, inputs, run), false, JSON.stringify({event, inputs, run}));
  for (const name of ['Refresh Instagram merchant registry', 'Verify fresh Instagram candidates via Graph API',
    'Reverify Firecrawl outputs', 'Build Deal Source Health', 'Build Social Food loss funnel and review candidates',
    'Include verified daily website changes in the normal review queue',
    'Persist encrypted discovery checkpoints', 'Report complete discovery processing and outstanding work',
    'Measure source-to-public coverage without extra requests', 'Commit dispatch state']) {
    assert.match(step(name), /if:.*steps\.wien-combined\.outputs\.deferred != 'true'/);
    assert.match(step(name), /if:.*env\.COMMUNITY_ONLY_DISPATCH != 'true'/);
  }
  for (const name of ['Install Dependencies', 'Send validated new deals to Slack', 'Deliver validated new deals to Slack',
    'Mark posted community submissions as queued']) {
    assert.doesNotMatch(step(name), /if:.*COMMUNITY_ONLY_DISPATCH/);
  }
  assert.match(delivery, /COMMUNITY_INTAKE_ONLY:.*env\.COMMUNITY_ONLY_DISPATCH/);
  assert.match(workflow, /run-name:.*'Central community intake catch-up'.*'Central community intake'/);
  assert.match(workflow, /!\(github\.event\.workflow_run\.path == '\.github\/workflows\/community-submissions\.yml' && github\.event\.workflow_run\.display_title == 'Community intake catch-up'\)/);
  const intake = fs.readFileSync(path.join(root, '.github/workflows/community-submissions.yml'), 'utf8');
  assert.match(intake, /run-name:.*inputs\.watchdog_recovery.*'Community intake catch-up'/);
  assert.match(intake, /watchdog_recovery:\s+description:[^\n]+\s+type: boolean\s+default: false/);
  assert.match(intake, /dispatch-watchdog-delivery:\s+needs: intake\s+if:.*inputs\.watchdog_recovery == true/);
  assert.match(intake, /actions: write[\s\S]*gh workflow run daily-digest\.yml --repo "\$GITHUB_REPOSITORY" --ref main -f watchdog_community_recovery=true/);
  assert.match(intake, /load-intake\s+node scraper\/fetch-community-submissions\.js\s+node scripts\/community-private-state\.mjs save-intake/);
  const approval = fs.readFileSync(path.join(root, '.github/workflows/approve-deals.yml'), 'utf8');
  assert.match(approval, /run-name:.*inputs\.message_ts.*'Slack approval targeted'.*'Slack approval full scan'/);
  assert.match(approval, /OPENAI_API_KEY:.*cached_review_only != 'true'.*secrets\.OPENAI_API_KEY \|\| ''/);
  assert.match(delivery, /DEAL_CARD_EDITOR_ENABLED: '0'/);
  assert.match(step('Mark posted community submissions as queued'), /node scraper\/ack-community-submissions\.js/);
});

function dispatchEnvironment(extra = {}) {
  return {...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH || ''}`,
    SENTRY_DISABLED: '1', COMMUNITY_QUEUE_PATH: '.community-internal/queue.json',
    SLACK_BOT_TOKEN: 'offline-token', SLACK_CHANNEL_ID: 'offline-channel',
    OPENAI_API_KEY: 'offline-model-sentinel', DEAL_CARD_EDITOR_ENABLED: '0',
    FREEFINDER_DEAL_IMAGE_PILOT: '1', FREEFINDER_GENERATED_DEAL_PHOTOS: '1', FREEFINDER_ASTRA_ENRICHMENT: '1',
    PENDING_FILE_NAMES: '', FIRECRAWL_REVIEW_ENABLED: '1', SOCIAL_FOOD_REVIEW_ENABLED: '1', APPROVAL_COPY_CACHE_ONLY: '',
    ...extra};
}

test('normal dispatch keeps its source lanes and model environment when the opt-in is absent or false', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'community-dispatch-default-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const trace = path.join(directory, 'trace.jsonl');
  // Execute the real workflow shell with only its node commands replaced by a
  // memory/environment recorder. No sender or model is invoked in this control.
  const record = 'require("node:fs").appendFileSync(process.env.OFFLINE_TRACE, JSON.stringify({args:process.argv.slice(1),pending:process.env.PENDING_FILE_NAMES,firecrawl:process.env.FIRECRAWL_REVIEW_ENABLED,social:process.env.SOCIAL_FOOD_REVIEW_ENABLED,cacheOnly:process.env.APPROVAL_COPY_CACHE_ONLY,modelKeyPresent:Boolean(process.env.OPENAI_API_KEY)})+"\\n")';
  const wrapper = `node() { '${process.execPath}' -e '${record}' "$@"; }\n${run}`;
  for (const flag of ['', 'false']) {
    fs.writeFileSync(trace, '');
    const result = spawnSync('bash', ['-e', '-c', wrapper], {cwd: directory, encoding: 'utf8', timeout: 10000,
      env: dispatchEnvironment({COMMUNITY_INTAKE_ONLY: flag, OFFLINE_TRACE: trace})});
    assert.equal(result.status, 0, result.stderr);
    const rows = fs.readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows.map(row => row.args), [
      ['scripts/discovery-work.mjs', 'preflight'], ['scripts/discovery-work.mjs', 'stage'],
      ['scripts/community-private-state.mjs', 'hydrate'], ['scraper/slack-notify.js'], ['scripts/community-private-state.mjs', 'persist'],
    ]);
    assert.ok(rows.every(row => row.pending === '' && row.firecrawl === '1' && row.social === '1'
      && row.cacheOnly === '' && row.modelKeyPresent));
  }
});

test('the actual opt-in shell and sender read only private Community intake without models and do not repost it', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'community-dispatch-integration-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  for (const name of ['scraper', 'scripts', 'sentry']) fs.cpSync(path.join(root, name), path.join(directory, name), {recursive: true});
  fs.copyFileSync(path.join(root, 'package.json'), path.join(directory, 'package.json'));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(directory, 'node_modules'), 'dir');
  for (const name of ['docs', 'reviews', '.community-internal']) fs.mkdirSync(path.join(directory, name));
  for (const name of ['restaurant-coupon-documents.json', 'nordsee-coupon-cards-20261113.json', 'ai-credit-policy.json']) {
    fs.copyFileSync(path.join(root, 'reviews', name), path.join(directory, 'reviews', name));
  }
  const write = (name, value) => fs.writeFileSync(path.join(directory, name), JSON.stringify(value));
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const nowSeconds = Math.floor(nowMs / 1000);
  // Slack queue age is based on the message timestamp, not the current pubDate.
  const queuedTs = secondsAgo => `${nowSeconds - secondsAgo}.000001`;
  const community = {id: 'community:offline-concert', submissionId: 'offline-concert', originSource: 'community-submission',
    title: 'Kostenloses Weihnachtskonzert', brand: 'Fixture Veranstalter', category: 'kultur', type: 'gratis',
    description: 'Eine eingereichte Veranstaltung zur manuellen Prüfung.', distance: 'Wien', url: '', submittedAt: now, pubDate: now};
  const foreign = {id: 'foreign-pending', title: 'Gratis fremder Kaffee', brand: 'Fixture Cafe', category: 'kaffee',
    type: 'gratis', description: 'Ein Kaffee gratis.', distance: 'Wien', url: 'https://example.invalid/foreign', pubDate: now};
  write('docs/deals.json', {deals: []});
  write('docs/deals-pending-food3.json', {deals: [foreign]});
  write('docs/deals-pending-community.json', {deals: [{...community, id: 'community:public-must-not-load', submissionId: 'public-must-not-load'}]});
  write('docs/deals-pending-all.json', {deals: [{...foreign, id: 'public-queue-must-not-load'}]});
  write('docs/deals-pending-firecrawl4-review.json', {deals: [{...foreign, id: 'foreign-review', firecrawlReview: true}], generatedAt: now});
  write('docs/deals-review-social-food.json', {deals: [{...foreign, id: 'foreign-social', socialFoodReview: true}], generatedAt: now});
  write('docs/slack-seen-posts.json', {generatedAt: now, suppressionDays: 30, seenPostKeys: []});
  write('.community-internal/intake.json', {deals: [community]});
  write('.community-internal/queue.json', {deals: [{...foreign, id: 'existing-queued', slackTs: queuedTs(60),
    slackThreadTs: queuedTs(120), queueValidationCheckedAt: now, cardEditorial: {version: 1, status: 'pending'}},
    {...foreign, id: 'stale-queued', url: 'https://example.invalid/stale-queue', slackTs: queuedTs(31 * 86400), slackThreadTs: queuedTs(31 * 86400 + 60),
      queueValidationCheckedAt: now, cardEditorial: {version: 1, status: 'pending'}}]});
  fs.writeFileSync(path.join(directory, '.env'), 'OPENAI_API_KEY=offline-local-model-sentinel\n');
  const trace = path.join(directory, 'trace.jsonl');
  fs.writeFileSync(path.join(directory, 'scripts/community-private-state.mjs'),
    'import fs from "node:fs"; fs.appendFileSync(process.env.OFFLINE_TRACE, JSON.stringify({phase:process.argv[2]})+"\\n");');
  const preload = path.join(directory, 'offline-network.mjs');
  fs.writeFileSync(preload, `import fs from 'node:fs';
if(process.argv[1]?.endsWith('/scraper/slack-notify.js')) fs.appendFileSync(process.env.OFFLINE_TRACE,JSON.stringify({phase:'sender',modelKeyPresent:Boolean(process.env.OPENAI_API_KEY),pending:process.env.PENDING_FILE_NAMES,firecrawl:process.env.FIRECRAWL_REVIEW_ENABLED,social:process.env.SOCIAL_FOOD_REVIEW_ENABLED,cacheOnly:process.env.APPROVAL_COPY_CACHE_ONLY})+'\\n');
let serial=0; globalThis.fetch=async (url,options={})=>{
  const target=new URL(url),body=options.body?JSON.parse(options.body):null;
  fs.appendFileSync(process.env.OFFLINE_TRACE,JSON.stringify({url:target.href,body})+'\\n');
  if(target.hostname!=='slack.com') throw Error('Offline test forbids non-Slack network');
  if(target.pathname.endsWith('/chat.postMessage')) return Response.json({ok:true,ts:'${nowSeconds}.'+String(++serial).padStart(6,'0')});
  if(target.pathname.endsWith('/chat.update')) return Response.json({ok:true});
  throw Error('Offline test forbids unexpected Slack endpoint');
};`);
  const env = dispatchEnvironment({COMMUNITY_INTAKE_ONLY: 'true', OFFLINE_TRACE: trace,
    NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`});
  for (let attempt = 0; attempt < 2; attempt++) {
    fs.writeFileSync(trace, '');
    const result = spawnSync('bash', ['-e', '-c', run], {cwd: directory, encoding: 'utf8', timeout: 15000, env});
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const rows = fs.readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows.filter(row => row.phase).map(row => row.phase), ['hydrate', 'sender', 'persist']);
    assert.deepEqual(rows.find(row => row.phase === 'sender'), {phase: 'sender', modelKeyPresent: false,
      pending: 'deals-pending-community.json', firecrawl: '0', social: '0', cacheOnly: '1'});
    assert.ok(rows.filter(row => row.url).every(row => new URL(row.url).hostname === 'slack.com'));
    const posts = rows.filter(row => row.url?.endsWith('/chat.postMessage'));
    assert.equal(posts.length, attempt === 0 ? 2 : 0, 'only one header and Community card, no replay duplicate');
    assert.ok(posts.every(row => !/foreign|public-must-not-load/.test(row.body.text)));
    assert.match(result.stdout, /Found 0 pending deal files/);
    const queue = JSON.parse(fs.readFileSync(path.join(directory, '.community-internal/queue.json'), 'utf8')).deals;
    assert.deepEqual(new Set(queue.map(deal => deal.id)), new Set(['existing-queued', community.id]), 'recent queue item retained, 31-day stale non-Community item pruned');
    const posted = queue.find(deal => deal.id === community.id);
    assert.ok(posted.slackTs);
    assert.equal(posted.imageApprovalRequired, true);
  }
});
