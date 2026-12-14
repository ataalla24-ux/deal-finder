import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  formatSourceOperations, monitorSources, sourceOperationsRegistry, workflowSchedule,
} from './source-operations-monitor.mjs';

const now = new Date('2026-11-27T20:00:00.000Z');
const env = { GH_TOKEN: 'fixture-token', GITHUB_REPOSITORY: 'owner/repo' };
const daily = "name: fixture\non:\n  workflow_dispatch:\n  schedule:\n    - cron: '0 7 * * *'\njobs:\n";
const weekly = daily.replace('* * *', '* * 1');
const run = (id, created_at, conclusion = 'success', event = 'schedule', status = 'completed') =>
  ({ id, event, created_at, run_started_at: created_at, status, conclusion, html_url: 'https://invalid.example/untrusted' });
const json = workflow_runs => Response.json({ workflow_runs });
const fixture = (key, workflow, extra = {}) =>
  ({ key, label: key, workflow, report: `${key}-report.json`, output: `${key}-output.json`, ...extra });

test('a Mac import cannot make a parked TikTok cloud collector appear healthy', async () => {
  const registry = sourceOperationsRegistry.filter(row => ['tiktok', 'tiktok-browser'].includes(row.key));
  const quality = fs.readFileSync(new URL('../.github/workflows/server-deal-quality.yml', import.meta.url), 'utf8');
  assert.ok(quality.includes('TIKTOK_CLOUD_SCAN_ENABLED: ${{ vars.TIKTOK_CLOUD_SCAN_ENABLED }}'));
  const rows = await monitorSources({ now, registry, env: { ...env, TIKTOK_CLOUD_SCAN_ENABLED: 'false' },
    readWorkflow: () => assert.fail('inactive collector must not read its schedule'), readJson: () => null,
    request: () => assert.fail('no cloud run lookup') });
  assert.deepEqual(rows.map(row => row.schedule.status), ['disabled', 'manual-only']);
});

const apiAt = '2026-11-27T18:05:00.000Z';
const apiReport = {
  lastUpdated: apiAt, runProvenance: { runId: '51', event: 'schedule' }, status: 'ok',
  completePosts: 2, distinctVideoLinks: 5, newCandidates: 1,
  requests: { display: 1, embed: 3, token: 1, private: 17 },
  lanes: { display: { status: 'completed', records: 2 }, embed: { status: 'completed', records: 3 },
    private: { status: 'fixture-secret' } }, holds: {}, leads: [{ url: 'fixture-secret' }],
};
async function monitorApi(report, previous = [], output = null) {
  const registry = sourceOperationsRegistry.filter(row => row.key === 'tiktok-api');
  const [row] = await monitorSources({ now, env: { ...env, TIKTOK_CLOUD_SCAN_ENABLED: 'false' }, registry, previous,
    readWorkflow: file => fs.readFileSync(new URL('../.github/workflows/' + file, import.meta.url), 'utf8'),
    readJson: file => ({ 'source-state/tiktok-api.json': report, 'docs/deals-pending-tiktok-api.json': output })[file],
    request: async () => json([run(51, '2026-11-27T17:50:00Z')]) });
  return row;
}

test('TikTok API has a separate schedule, counts and evidence even without a pending file', async () => {
  const row = await monitorApi(apiReport);
  assert.equal(row.workflowFile, 'tiktok-api.yml');
  assert.equal(row.file, 'source-state/tiktok-api.json');
  assert.equal(row.schedule.status, 'workflow-succeeded');
  assert.equal(row.collectorOutcome, 'new-candidates');
  assert.equal(row.lastConfirmedCollection.runId, '51');
  assert.equal(row.lastConfirmedNew.count, 1);
  assert.equal(row.counts.outboxCount, null);
  assert.deepEqual(row.counts.requests, { display: 1, embed: 3, token: 1 });
  assert.equal(row.counts.branches.display.fetched, 2);
  assert.equal(row.counts.branches.embed.requests, 3);
  assert.doesNotMatch(JSON.stringify(row), /fixture-secret|fixture-token/);
  assert.match(formatSourceOperations([row]), /Vollständige Beiträge 2 · Verschiedene Videolinks 5 · API-Aufrufe 5/);
});

test('TikTok public original and robots requests count without implying an authenticated scan', async () => {
  const result = await monitorApi({...apiReport, requests:{original:7,robots:1},
    lanes:{original:{status:'completed',records:4}}});
  assert.equal(result.counts.attempted,8);
  assert.equal(result.counts.branches.original.fetched,4);
  assert.equal(result.counts.authenticatedRecords,false);
});

test('oEmbed-only, absent credentials and token requests cannot refresh authenticated collection evidence', async () => {
  const lanes = Object.fromEntries(['display', 'mentions', 'discovery', 'commercial', 'ads'].map(name =>
    [name, { status: 'not-configured', records: 0 }]));
  const idle = { ...apiReport, status: 'idle', newCandidates: 0, completePosts: 0, requests: {}, lanes };
  const first = await monitorApi(idle);
  assert.equal(first.collectorOutcome, 'not-configured');
  assert.equal(first.lastConfirmedCollection, null);
  const prior = await monitorApi(apiReport);
  for (const status of ['ok', 'idle', 'degraded']) {
    const row = await monitorApi({ ...idle, status, lastUpdated: '2026-11-27T18:30:00Z',
      requests: { token: 1, embed: 3 }, lanes: { ...lanes, embed: { status: 'completed', records: 3 } } },
    [prior], { lastUpdated: apiAt, deals: [{ id: 'existing' }] });
    assert.equal(row.counts.authenticatedStatus, 'oembed-only');
    assert.equal(row.counts.outboxCount, 1);
    assert.equal(row.lastConfirmedCollection.at, apiAt);
    assert.equal(row.lastConfirmedNew.at, apiAt);
    assert(!['no-new-candidates', 'report-observed', 'collector-ran'].includes(row.collectorOutcome));
    assert.match(formatSourceOperations([row]), /oembed-only/);
  }
});

test('TikTok API failures, degraded reports and timed or manual holds remain explicit', async () => {
  const upcoming = '2026-11-28T07:00:00.000Z';
  const holds = { discovery: '2026-11-29T07:00:00Z', organic: upcoming, display: '2026-11-27T19:00:00Z',
    private: '2026-11-27T22:00:00Z' };
  const degraded = await monitorApi({ ...apiReport, status: 'degraded', holds });
  assert.equal(degraded.collectorOutcome, 'partially-available');
  assert.equal(degraded.nextRetryAt, upcoming);
  assert.deepEqual(degraded.holds.map(h => h.scope), ['display', 'organic', 'discovery']);
  const failed = await monitorApi({ ...apiReport, status: 'failed' });
  assert.equal(failed.collectorOutcome, 'collection-failed');
  assert.equal(failed.lastConfirmedNew, null);
  assert.equal(failed.lastConfirmedCollection, null);
  const paused = { ...apiReport, status: 'paused', lanes: { display: { status: 'paused' } }, requests: {} };
  const review = await monitorApi({ ...paused, holds: { display: 'review' } });
  assert.equal(review.collectorOutcome, 'held');
  assert.equal(review.nextRetryAt, null);
  assert.match(formatSourceOperations([review]), /Manuelle Prüfung nötig/);
  assert.equal((await monitorApi({ ...paused, holds: { display: holds.display } })).collectorOutcome, 'awaiting-post-hold-observation');
  const missing = await monitorApi(null, [], { lastUpdated: apiAt, deals: [] });
  assert.equal(missing.collectorOutcome, 'report-missing');
});

test('registry covers active collection, intake and review workflows and parses real schedule declarations', () => {
  const workflows = new Set(sourceOperationsRegistry.filter(spec => !spec.mode).map(spec => spec.workflow));
  assert(workflows.size >= 20 && workflows.size <= 25);
  for (const workflow of workflows) {
    const contents = fs.readFileSync(new URL(`../.github/workflows/${workflow}`, import.meta.url), 'utf8');
    assert(workflowSchedule(contents), workflow);
  }
  for (const key of ['tiktok-browser', 'freikirchen', 'google']) {
    assert.equal(sourceOperationsRegistry.find(spec => spec.key === key).mode, 'manual-only');
  }
  assert.equal(sourceOperationsRegistry.find(spec => spec.key === 'telegram').mode, 'inactive');
  assert.equal(sourceOperationsRegistry.find(spec => spec.key === 'instagram-web').mode, 'disabled');
  assert.equal(workflowSchedule(daily.replace("    - cron: '0 7 * * *'", "    - cron: '0 7 * * *'\n      timezone: Europe/Vienna")), null);
  assert.equal(workflowSchedule(daily.replace('0 7 * * *', '0 7 15 * *')), null);
});

test('a weekly run stays current; a missing daily run and failed run link remain explicit', async () => {
  const values = [
    fixture('church', 'weekly.yml'), fixture('daily', 'daily.yml'),
    fixture('failed', 'failed.yml'), fixture('queued', 'queued.yml'), fixture('denied', 'denied.yml'),
    fixture('shared', 'daily.yml'), fixture('never', 'disabled.yml', { enabledBy: 'NEVER' }),
    fixture('held-activation', 'off.yml', { enabledBy: 'OFF' }),
    fixture('manual', 'weekly.yml', { mode: 'manual-only' }),
  ];
  const visited = [];
  const data = {
    'weekly.yml': [run(8, '2026-11-23T08:00:00Z')],
    'daily.yml': [run(7, '2026-11-26T08:00:00Z'), run(99, '2026-11-27T19:00:00Z', 'success', 'workflow_dispatch')],
    'failed.yml': [run(9, '2026-11-27T08:00:00Z', 'failure'), run(6, '2026-11-26T08:00:00Z')],
    'queued.yml': [run(10, '2026-11-27T08:00:00Z', null, 'schedule', 'queued')],
  };
  const output = await monitorSources({ now, env: { ...env, OFF: '' }, registry: values, readJson: () => null,
    readWorkflow: file => file === 'weekly.yml' ? weekly : daily,
    request: async (value, options) => {
      const url = new URL(value);
      assert.equal(url.origin, 'https://api.github.com');
      assert.equal(url.search, '?branch=main&event=schedule&per_page=8');
      assert.equal(options.method, 'GET');
      const file = url.pathname.split('/').at(-2);
      visited.push(file);
      return file === 'denied.yml' ? new Response('', {status: 403}) : json(data[file]);
    } });
  const rows = Object.fromEntries(output.map(row => [row.key, row]));
  assert.equal(visited.length, 5);
  assert.equal(visited.filter(file => file === 'daily.yml').length, 1);
  assert.equal(rows.church.schedule.status, 'workflow-succeeded');
  assert.equal(rows.church.schedule.expectedByNow, '2026-11-23T07:00:00.000Z');
  assert.equal(rows.daily.schedule.status, 'scheduled-run-overdue');
  assert.equal(rows.daily.schedule.latestScheduledRun.runId, '7');
  assert.equal(rows.failed.schedule.status, 'workflow-failed');
  assert.equal(rows.failed.schedule.latestScheduledRun.url, 'https://github.com/owner/repo/actions/runs/9');
  assert.equal(rows.failed.schedule.lastSuccessfulScheduledRun.runId, '6');
  assert.equal(rows.queued.schedule.status, 'awaiting-runner');
  assert.equal(rows.denied.schedule.metadata, 'github-http-403');
  assert.equal(rows.denied.schedule.status, 'schedule-unverified');
  assert.equal(rows.manual.schedule.status, 'manual-only');
  assert.equal(rows.never.schedule.status, 'activation-unknown');
  assert.equal(rows['held-activation'].schedule.status, 'disabled');
  assert(!JSON.stringify(output).includes('fixture-token'));
  assert.match(formatSourceOperations(output), /scheduled-run-overdue.*\[7\]/);
});

test('a green workflow cannot imply a new collection, reset a hold, or create a delivery receipt', async () => {
  const registry = [
    fixture('wien-combined', 'pass.yml', { history: 'history.json' }),
    fixture('food-providers', 'pass.yml'),
    fixture('joe', 'pass.yml'),
    fixture('unknown', 'pass.yml'),
  ];
  const at = '2026-11-27T09:25:00.000Z';
  const rows = new Map([
    ['wien-combined-report.json', { generatedAt: at, status: 'degraded', budgetDeferred: true, fetchedPosts: 0,
      sharedQuota: { retryAt: '2026-11-28T09:00:00Z', reason: 'quota-hold' } }],
    ['wien-combined-output.json', { lastUpdated: at, deals: [{ id: 'prior-candidate' }] }],
    ['history.json', { runs: [{ finishedAt: '2026-11-26T09:25:00Z', status: 'completed',
      runProvenance: { runId: '5', event: 'schedule' }, counts: { rawCandidates: 2 } }] }],
    ['food-providers-report.json', { createdAt: at, runId: '8', status: 'skipped', eligiblePages: 0 }],
    ['food-providers-output.json', { updatedAt: '2026-11-26T09:25:00Z', deals: [] }],
    ['joe-report.json', { generatedAt: at, status: 'degraded', authenticatedCoverage: { status: 'provider-rate-limited', readableOffers: 0 },
      privateAccessPause: { reason: 'provider-rate-limited', retryAt: '2026-11-29T10:00:00Z' }, publicDiscovery: { requests: 6 } }],
    ['unknown-output.json', { generatedAt: at, deals: [] }],
  ]);
  const evaluate = async at => monitorSources({ now: new Date(at), env, registry, readWorkflow: () => daily,
    readJson: f => rows.get(f), request: async () => json([run(8, '2026-11-27T09:00:00Z')]) });
  const [combined, food, joe, unknown] = await evaluate(now);
  assert.equal(combined.schedule.status, 'workflow-succeeded');
  assert.equal(combined.collectorOutcome, 'held');
  assert.equal(combined.lastConfirmedCollection.runId, '5');
  assert.equal(combined.lastConfirmedNew, null);
  assert.equal(combined.nextRetryAt, '2026-11-28T09:00:00.000Z');
  assert.equal(food.collectorOutcome, 'no-eligible-inputs');
  assert.equal(food.counts.outboxCount, 0);
  assert.equal(food.counts.newCandidates, null);
  assert.equal(joe.collectorOutcome, 'partially-available');
  assert.equal(joe.counts.authenticatedOffers, 0);
  assert.equal(joe.counts.attempted, 6);
  assert.equal(unknown.collectorOutcome, 'report-missing');
  assert.equal(unknown.newlyDeliveredToSlack, null);
  assert.equal((await evaluate('2026-11-28T09:30:00Z'))[0].collectorOutcome, 'awaiting-post-hold-observation');
});

test('output observations are bounded, preserve zero versus unknown and retain explicit new-candidate dates', async () => {
  const registry = [fixture('meta-instagram', 'pass.yml')];
  const at = '2026-11-27T09:25:00.000Z';
  let report = { generatedAt: at, newDeals: 2, freshPostsFetched: 6,
    runProvenance: { runId: '8', event: 'schedule' },
    sources: { adLibrary: { status: 'ok', fetched: 10, accepted: 4, newAccepted: 1, errors: ['secret fixture'] } } };
  let output = { generatedAt: at, deals: [{ id: 'private fixture id' }, { id: 'old' }] };
  const evaluate = async previous => monitorSources({ now, env: {}, registry, previous, readWorkflow: () => daily,
    readJson: file => file.endsWith('report.json') ? report : output });
  const initial = await evaluate([]);
  assert.equal(initial[0].outboxObservation.newIds, null);
  assert.equal(initial[0].lastConfirmedNew.count, 2);
  assert.equal(initial[0].lastConfirmedNew.event, 'schedule');
  assert.equal(initial[0].counts.branches.adLibrary.newCandidates, 1);
  assert(!JSON.stringify(initial).includes('fixture'));
  report = { generatedAt: '2026-11-27T10:00:00Z', freshPostsFetched: 0, newDeals: 0 };
  output = { generatedAt: report.generatedAt, deals: [{ id: 'old' }, { id: 'new-arrival' }] };
  const later = (await evaluate(initial))[0];
  assert.equal(later.lastConfirmedNew.at, at);
  assert.equal(later.counts.newCandidates, 0);
  assert.equal(later.outboxObservation.newIds, 1);
  assert.equal(later.outboxObservation.retainedIds, 1);
  assert.equal(later.schedule.status, 'schedule-unverified');
});

test('bad source artifacts and future previous observations never become valid receipts', async () => {
  const registry = [fixture('broken', 'pass.yml'), fixture('healthy', 'pass.yml')];
  const past = '2026-11-26T10:00:00.000Z';
  const future = '2026-11-29T10:00:00.000Z';
  const result = await monitorSources({ now, env, registry, readWorkflow: () => daily,
    previous: [{ key: 'broken', lastConfirmedNew: { at: future, count: 10, runId: '9' },
      lastConfirmedCollection: { at: past, runId: '8', event: 'schedule', url: 'https://invalid.example' },
      schedule: { lastSuccessfulScheduledRun: { runId: '7', event: 'schedule', createdAt: past,
        status: 'completed', conclusion: 'success' } } }],
    request: async () => new Response('', { status: 503 }),
    readJson: file => {
      if (file === 'broken-report.json') throw new SyntaxError('internal token');
      if (file === 'healthy-report.json') return { generatedAt: future, newDeals: 9,
        runProvenance: { runId: '8', repository: 'wrong/repo' } };
      return null;
    } });
  const [broken, healthy] = result;
  assert.equal(broken.collectorOutcome, 'report-unreadable');
  assert.equal(broken.lastConfirmedNew, null);
  assert.equal(broken.lastConfirmedCollection.url, 'https://github.com/owner/repo/actions/runs/8');
  assert.equal(broken.schedule.lastSuccessfulScheduledRun.runId, '7');
  assert.equal(broken.schedule.status, 'schedule-unverified');
  assert.equal(healthy.collectorOutcome, 'report-timestamp-unverified');
  assert.equal(healthy.lastConfirmedNew, null);
  assert.equal(healthy.runProvenance, null);
  assert(!JSON.stringify(result).includes('internal token'));
});

test('social counts distinguish checked, discovered and accepted from truly new deals', async () => {
  const registry = ['tiktok', 'instagram-ai', 'instagram-apify', 'other'].map(key => fixture(key, 'daily.yml'));
  const at = '2026-11-27T09:25:00.000Z';
  const reports = {
    'tiktok-report.json': { lastUpdated: at, coverage: { uniqueVideosChecked: 25, publicPageAttempts: 27 },
      accepted: 0, outputPreserved: true },
    'instagram-ai-report.json': { lastUpdated: at, discoveredCandidates: 62, acceptedDeals: 3 },
    'instagram-apify-report.json': { updatedAt: at, inspectedPosts: 8, rawDatasetItems: 1, newDiscoveredPosts: 0, acceptedDeals: 1 },
    'other-report.json': { updatedAt: at, coverage: { uniqueVideosChecked: 9 }, discoveredCandidates: 8,
      inspectedPosts: 7, newDiscoveredPosts: 6 },
    'tiktok-output.json': { lastUpdated: at, deals: [{ id: 'retained' }] },
  };
  const rows = await monitorSources({ now, env: {}, registry, readWorkflow: () => daily, readJson: file => reports[file] });
  const [tiktok, ai, apify, other] = rows.map(row => row.counts);
  assert.deepEqual([tiktok.fetched, tiktok.checked, tiktok.accepted, tiktok.outboxCount], [null, 25, 0, 1]);
  assert.deepEqual([ai.fetched, ai.discovered, ai.checked, ai.accepted], [null, 62, null, 3]);
  assert.deepEqual([apify.fetched, apify.checked, apify.newDiscoveredPosts, apify.accepted], [1, 8, 0, 1]);
  assert.deepEqual([other.discovered, other.checked, other.newDiscoveredPosts], [null, null, null]);
  assert.equal(rows[0].lastConfirmedCollection.at, at);
  assert.equal(rows[1].lastConfirmedCollection, null);
  assert(rows.every(row => row.counts.newCandidates === null && row.lastConfirmedNew === null));
  const markdown = formatSourceOperations(rows);
  assert.match(markdown, /Geprüft 25 · Akzeptiert 0 · Neue bestätigte Kandidaten unbekannt · Im Ausgang 1/);
  assert.match(markdown, /Entdeckte Kandidaten 62 · Akzeptiert 3 · Neue bestätigte Kandidaten unbekannt/);
  assert.match(markdown, /Abgerufene Datensätze 1 · Geprüft 8 · Neu entdeckte Posts 0 · Akzeptiert 1/);
});

test('private original continuation neither fabricates API access nor reports missing credentials', async () => {
  const prior = await monitorApi(apiReport);
  for (const [status,expected] of [['degraded','partially-available'],['ok','review-only'],['failed','collection-failed']]) {
    const row=await monitorApi({...apiReport,status,privateMode:true,reviewOnly:true,
      lastUpdated:'2026-11-27T18:30:00Z',requests:{robots:1,original:7},lanes:{original:{status:'completed',records:6}}},[prior]);
    assert.equal(row.counts.authenticatedStatus,'review-only');
    assert.equal(row.collectorOutcome,expected);
    assert.equal(row.lastConfirmedCollection.at,apiAt);
  }
});
