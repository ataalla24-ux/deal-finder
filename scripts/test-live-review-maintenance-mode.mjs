import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repository = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(repository, 'scripts/automatic-deal-maintenance.mjs');
const fixedTime = '2026-12-10T08:00:00.000Z';
const policy = { version: 1, enabled: true, automaticExpiry: true, automaticLocalCopy: true,
  maxNewHidesPerRun: 5, expiryGraceHours: 12, protectedMerchants: ['Wolt'], maxAiCandidatesPerRun: 4 };
const actionable = {
  id: 'actionable-copy', title: 'Unsere fantastische neue Kaffeeaktion in Wien mit vielen Worten und einer besonders langen Überschrift',
  description: 'Nur solange der Vorrat reicht.', metaGraphCaption: 'Gratis Kaffee mit Gutschein in Wien.',
  votes: 17, approvedAt: '2026-11-01T10:00:00Z',
};
const expired = { id: 'confirmed-expired', title: 'Gratis Kaffee', description: 'Gratis Kaffee bei der Aktion.', brand: 'Cafe Wien',
  url: 'https://www.instagram.com/p/fixture/', expiryKind: 'end', validUntil: '2026-11-04',
  expires: '2026-11-04T23:59:59.999Z', metaGraphCaption: 'Gratis Kaffee in Wien. Angebot gueltig bis 04.11.2026.' };
const localCopy = { id: 'local-copy', title: 'Jetzt Sichere dir 20 Prozent Rabatt auf ausgewählte Snacks',
  description: 'Nur mit Gutschein. Mindestbestellwert 10 Euro.' };
const protectedCopy = { ...localCopy, id: 'protected-copy', liveEditedFields: ['title', 'description'] };
const uncertain = { ...expired, id: 'unproven-expiry', metaGraphCaption: 'Veroeffentlicht am 04.11.2026. Gratis Kaffee.' };
const protectedExpiry = { ...expired, id: 'owner-keeps', forceKeep: true };
const priorCheck = { id: 'historical-copy', hash: 'verified-historical-input', at: '2026-12-09T08:00:00.000Z',
  outcome: 'no-safe-patch', models: { editor: 'gpt-6.2-sol', review: 'gpt-6.2-sol' } };
const oldReport = '{ "checkedAt": "2026-12-09T08:00:00.000Z", "ai": { "attempted": 4, "deferred": 1 }, "note": "prior actual copy-model assessment" }\n';
const oldCache = '{"version":1,"entries":{},"fixture":"existing review cache must remain unchanged"}\n';

function runCli({ skipAi, apply = '1', args = [], policyOverride, entries = [actionable, expired, localCopy, protectedCopy, uncertain, protectedExpiry] } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'live-review-maintenance-mode-'));
  try {
    fs.mkdirSync(path.join(cwd, 'docs')); fs.mkdirSync(path.join(cwd, 'reviews'));
    const write = (file, value) => fs.writeFileSync(path.join(cwd, file), typeof value === 'string' ? value : JSON.stringify(value));
    const feed = { deals: entries, totalDeals: entries.length };
    const initialState = { version: 1, hidden: [], corrections: [], checks: [priorCheck], enrichmentRetries: [] };
    write('docs/deals.json', feed);
    write('reviews/automatic-maintenance-policy.json', policyOverride || policy);
    write('reviews/automatic-deal-maintenance-state.json', initialState);
    write('docs/automatic-deal-maintenance-report.json', oldReport);
    write('docs/source-review-cache.json', oldCache);
    const preload = path.join(cwd, 'offline-preload.mjs');
    fs.writeFileSync(preload, `import fs from 'node:fs';
import net from 'node:net';
const RealDate = globalThis.Date;
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [${JSON.stringify(fixedTime)}])); }
  static now() { return RealDate.parse(${JSON.stringify(fixedTime)}); }
};
let networkAttempts = 0;
const denyNetwork = () => { networkAttempts++; throw new Error('Network forbidden in maintenance-mode test'); };
globalThis.fetch = async () => denyNetwork();
net.Socket.prototype.connect = denyNetwork;
process.on('exit', () => fs.writeFileSync(${JSON.stringify(path.join(cwd, 'network-proof.json'))}, JSON.stringify({ networkAttempts })));
`);
    const env = { ...process.env, OPENAI_API_KEY: 'offline-fixture-never-send', GH_TOKEN: '', GITHUB_TOKEN: '',
      GITHUB_REPOSITORY: 'owner/repo', SENTRY_DISABLED: '1', FREEFINDER_ASTRA_ENRICHMENT: '0',
      AUTOMATIC_MAINTENANCE_APPLY: apply, MAINTENANCE_TARGET_DEAL_ID: '', NODE_OPTIONS: '' };
    if (skipAi === undefined) delete env.AUTOMATIC_MAINTENANCE_SKIP_AI;
    else env.AUTOMATIC_MAINTENANCE_SKIP_AI = skipAi;
    const result = spawnSync(process.execPath, ['--import', preload, cli, ...args], { cwd, env, encoding: 'utf8', timeout: 20000 });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const lines = result.stdout.trim().split('\n').filter(Boolean);
    const report = JSON.parse(lines.at(-1));
    const read = file => fs.readFileSync(path.join(cwd, file), 'utf8');
    assert.equal(JSON.parse(read('network-proof.json')).networkAttempts, 0, 'neither GitHub nor any provider may be contacted');
    return { report, feed: JSON.parse(read('docs/deals.json')), state: JSON.parse(read('reviews/automatic-deal-maintenance-state.json')),
      reportBytes: read('docs/automatic-deal-maintenance-report.json'), cacheBytes: read('docs/source-review-cache.json'),
      initialState, initialFeed: feed };
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
}

function assertDeterministicSafety(result) {
  const byId = new Map(result.feed.deals.map(row => [row.id, row]));
  assert.equal(byId.has(expired.id), false, 'confirmed source/year expiry still runs');
  assert.equal(byId.has(uncertain.id), true, 'publication date alone cannot establish expiry');
  assert.deepEqual(byId.get(protectedExpiry.id), protectedExpiry, 'owner keep remains authoritative');
  assert.deepEqual(byId.get(protectedCopy.id), protectedCopy, 'reviewed copy is not overwritten');
  assert.notEqual(byId.get(localCopy.id).title, localCopy.title, 'existing deterministic copy compaction still runs');
  assert.ok(byId.get(localCopy.id).description.includes(localCopy.description));
  assert.ok(byId.get(localCopy.id).description.includes(localCopy.title));
  assert.deepEqual(byId.get(actionable.id), actionable, 'no invented copy-model completion');
  assert.deepEqual(result.state.checks, [priorCheck], 'no successful/failed paid attempt is invented');
  assert.deepEqual(result.state.enrichmentRetries, [], 'no artificial retry hold is created');
  assert.equal(result.cacheBytes, oldCache);
}

test('manual AI skip runs the real CLI with actionable evidence, no calls and intact prior paid report', () => {
  const result = runCli({ skipAi: '1' });
  assert.equal(result.report.ai.readyForModel, 1, 'fixture must contain actually actionable copy work');
  assert.equal(result.report.ai.attempted, 0);
  assert.equal(result.report.ai.corrected, 0);
  assert.equal(result.report.ai.deferred, 0, 'intentional omission is not a failed model attempt');
  assert.equal(result.report.enrichment.find(row => row.id === actionable.id).reason, 'model-disabled-for-this-run');
  assert.equal(result.reportBytes, oldReport, 'do not erase/relabel the last real copy-model assessment');
  assertDeterministicSafety(result);
});

test('default and explicit zero keep AI maintenance enabled and fail closed at missing shared credentials', () => {
  for (const skipAi of [undefined, '0', 'true']) {
    const result = runCli({ skipAi });
    assert.equal(result.report.ai.readyForModel, 1);
    assert.equal(result.report.ai.attempted, 0, 'denied admission cannot count as a dispatched model call');
    assert.equal(result.report.ai.deferred, 1, 'the ordinary path still reaches real budget admission');
    assert.equal(result.report.enrichment.find(row => row.id === actionable.id).reason, 'model-admission-deferred');
    assert.notEqual(result.reportBytes, oldReport);
    assert.deepEqual(JSON.parse(result.reportBytes).ai, result.report.ai);
    assertDeterministicSafety(result);
  }
});

test('AI skip does not authorize preview mutations or bypass the owner maintenance policy', () => {
  const preview = runCli({ skipAi: '1', apply: '0' });
  assert.deepEqual(preview.feed, preview.initialFeed);
  assert.deepEqual(preview.state, preview.initialState);
  assert.equal(preview.report.ai.attempted, 0);
  assert.equal(preview.reportBytes, oldReport);
  const disabled = runCli({ skipAi: '1', policyOverride: { ...policy, enabled: false } });
  assert.deepEqual(disabled.feed, disabled.initialFeed);
  assert.deepEqual(disabled.state, disabled.initialState);
  assert.equal(disabled.report.mode, 'disabled');
  assert.equal(disabled.reportBytes, oldReport);
});

test('existing expiry-only CLI keeps its original no-enrichment behavior independently of the new flag', () => {
  const result = runCli({ skipAi: '0', args: ['--scheduled-expiry-only'] });
  assert.equal(result.report.ai, undefined);
  assert.equal(result.feed.deals.some(row => row.id === expired.id), false);
  assert.deepEqual(result.feed.deals.find(row => row.id === localCopy.id), localCopy);
  assert.deepEqual(result.feed.deals.find(row => row.id === protectedCopy.id), protectedCopy);
  assert.equal(result.reportBytes, oldReport);
  assert.deepEqual(result.state.checks, [priorCheck]);
});

test('workflow enables continuation only for explicit manual boolean input and retains normal guards and caps', () => {
  const workflow = fs.readFileSync(path.join(repository, '.github/workflows/validate-live-deals.yml'), 'utf8');
  assert.match(workflow, /review_only:\s+description:[^\n]+\s+type: boolean\s+required: false\s+default: false/);
  const expression = workflow.match(/^\s+AUTOMATIC_MAINTENANCE_SKIP_AI: \$\{\{ (.+) \}\}$/m)?.[1];
  assert.ok(expression, 'the maintained CLI step must receive the explicit opt-in flag');
  // Evaluate the checked-in boolean expression for the actual typed input/event
  // combinations. The expression contains only these trusted workflow fields.
  assert.match(expression, /^[\w\s.'=&|]+$/);
  const value = new Function('github', 'inputs', `return (${expression});`);
  assert.equal(value({ event_name: 'workflow_dispatch' }, { review_only: true }), '1');
  for (const event_name of ['schedule', 'push', 'workflow_run']) {
    assert.equal(value({ event_name }, { review_only: true }), '0', event_name);
  }
  for (const inputs of [{}, { review_only: false }]) assert.equal(value({ event_name: 'workflow_dispatch' }, inputs), '0');
  assert.match(workflow, /cron: '30 8 \* \* \*'/);
  for (const command of ['node scraper/normalize-live-deals.js', 'node scripts/automatic-deal-maintenance.mjs',
    'node scripts/verified-expiry-review.mjs', 'node scripts/apply-live-deal-edits.mjs', 'node scripts/enrich-deal-map.mjs',
    'node scripts/validate-deal-map-locations.mjs', 'node scripts/validate-map-coverage.mjs', 'node scripts/verified-expiry-apply.mjs',
    'node scripts/commit-generated.mjs']) assert.ok(workflow.includes(command), command);
  assert.match(workflow, /DEAL_REVIEW_MAX_BATCHES: '6'/);
  assert.match(workflow, /DEAL_REVIEW_CHUNK_SIZE: '8'/);
  assert.match(workflow, /DEAL_REVIEW_MAX_RUN_MS: '5460000'/);
  assert.match(workflow, /DEAL_REVIEW_APPLY: '0'/);
  assert.match(workflow, /LIVE_DEAL_REMOVALS_ENABLED: '0'/);
  assert.ok(workflow.includes('scripts/test-live-review-maintenance-mode.mjs'));
});
