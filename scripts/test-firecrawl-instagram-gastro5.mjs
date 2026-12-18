import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Firecrawl from '@mendable/firecrawl-js';

if (process.argv[2] === '--replay') {
  const scenario = process.argv[3];
  // Four-target rotation of run 48957853089, or one target for isolated checks.
  const day = scenario === 'rotation' || scenario === 'denied' ? 12 : scenario === 'other' ? 9 : 7;
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, day, 9, 29) });
  mock.method(Socket.prototype, 'connect', () => { throw new Error('Offline replay'); });
  const search = Firecrawl.prototype.search;
  mock.method(Firecrawl.prototype, 'search', function (...args) {
    // Exercise the real SDK, replacing its transport before the very first request.
    this.http.instance.defaults.adapter = async ({ url, data, method }) => {
      const body = data ? JSON.parse(data) : {};
      console.log('Replay', method, url, body.maxCredits || body.limit || '');
      mock.timers.tick(7000);
      if (url === '/v2/agent') return { status: 200, data: { success: true, id: 'fixture' } };
      if (url === '/v2/agent/fixture') {
        return { status: 200, data: { success: true, status: 'completed', data: { offers: [] } } };
      }
      assert.equal(url, '/v2/search');
      if (scenario === 'denied') return { status: 402, data: { success: false, error: 'Billing' } };
      if (scenario === 'limited') return { status: 429, data: { success: false, error: 'Retry after 180s' } };
      if (scenario === 'malformed') return { status: 200, data: { success: true, data: {} } };
      const owner = body.query.match(/"@([^"]+)"/)[1];
      // The report has filtered counts, not raw provider replies. Use synthetic posts.
      const counts = { corner_xvi: 1, tokki_korean_bbq: 2, 'sajado.bbq': 1 };
      const length = scenario === 'rotation' ? counts[owner] || 0 : ['hit', 'filtered'].includes(scenario) ? 1 : 0;
      const web = Array.from({ length }, (_, i) => ({
        title: owner + ' auf Instagram',
        description: scenario === 'filtered' ? 'Gewinnspiel: Gratis Kaffee gewinnen' : 'Gratis Kaffee in Wien',
        url: 'https://www.instagram.com/p/Fixture' + owner.replace(/\W/g, '') + i + '/',
      }));
      return { status: 200, data: { success: true, data: { web } } };
    };
    return search.apply(this, args);
  });
  await import(pathToFileURL(join(process.cwd(), 'scraper/firecrawl-instagram-gastro5.js')).href);
} else {
  const dir = mkdtempSync(join(tmpdir(), 'firecrawl5-replay-'));
  const root = fileURLToPath(new URL('../', import.meta.url));
  function replay(scenario, targets = 1, agent = false) {
    const log = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--replay', scenario], {
      cwd: dir, encoding: 'utf8', timeout: 15000,
      env: {
        PATH: process.env.PATH, SENTRY_DISABLED: '1', FIRECRAWL_API_KEY5: 'offline-fixture',
        FIRECRAWL_API_URL: 'https://offline.invalid', FIRECRAWL5_TARGETS_PER_RUN: String(targets),
        FIRECRAWL_POST_VERIFY_MAX: '0',
      },
    });
    const report = JSON.parse(readFileSync(join(dir, 'docs/deal-pipeline-last-run-firecrawl5.json'), 'utf8'));
    const calls = log.split('\n').filter((line) => line.startsWith('Replay ')).map((s) => s.trim());
    assert.deepEqual(calls, [
      ...Array(scenario === 'denied' ? 1 : targets).fill('Replay post /v2/search 12'),
      ...(agent ? ['Replay post /v2/agent 300', 'Replay get /v2/agent/fixture'] : []),
    ], log);
    return report;
  }
  try {
    cpSync(join(root, 'scraper'), join(dir, 'scraper'), { recursive: true });
    for (const name of ['sentry', 'node_modules', 'package.json', 'scripts']) symlinkSync(join(root, name), join(dir, name));
    mkdirSync(join(dir, 'docs'));
    const rotation = replay('rotation', 4);
    const stats = rotation.diagnostics.sourceStats;
    assert.equal(rotation.status, 'completed');
    assert.equal(rotation.diagnostics.completedSources, 4);
    assert.deepEqual(stats.map((row) => row.searchCandidates), [1, 2, 1, 0]);
    assert.match(stats[3].url, /mosquito_mexican/);
    assert.equal(stats[3].status, 'completed-search-empty');
    assert.equal(stats[3].searchPosts, 0);
    assert.equal(rotation.counts.acceptedDeals, 0, 'unverified hits stay out of the feed');
    const filtered = replay('filtered').diagnostics.sourceStats[0];
    assert.equal(filtered.status, 'completed-search-empty');
    assert.equal(filtered.searchPosts, 1);
    assert.equal(filtered.searchCandidates, 0);
    const hit = replay('hit');
    assert.equal(hit.diagnostics.sourceStats[0].status, 'completed-search');
    assert.equal(hit.counts.rawCandidates, 1);
    for (const scenario of ['denied', 'limited', 'malformed']) {
      const failure = replay(scenario, scenario === 'denied' ? 4 : 1);
      assert.equal(failure.status, 'completed-with-errors');
      assert.equal(failure.diagnostics.completedSources, 0);
      assert.equal(failure.diagnostics.sourceStats[0].status, 'failed');
      if (scenario === 'malformed') assert.match(failure.errors[0], /Web-Ergebnisliste/);
    }
    const other = replay('other', 1, true);
    assert.equal(other.diagnostics.sourceStats[0].status, 'completed');
    assert.equal(other.diagnostics.agentTimeoutSeconds, 120);
    console.log('Firecrawl #5 offline SDK replay passed (7 scenarios).');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
