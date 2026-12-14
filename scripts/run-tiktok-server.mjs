// Private persistent Linux browser. No credential entry, copying or storage by
// this script. Only the operator can sign in through the visible login command.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { TIKTOK_AUTH_REPO } from '../scraper/tiktok-cloud-auth-control.js';
import { inspectTikTokPassportReply, passportBarrier, recognizedTikTokAuthOrigin } from '../scraper/tiktok-cloud-login-diagnostics.js';
import { tikTokRetryAt } from '../scraper/tiktok-search-discovery.js';
import { retryAfterAt } from '../scraper/source-http-policy.js';
import { collectTikTokBrowserEvidence } from '../scraper/tiktok-signed-in-browser.js';
import { admission, dispatchOnce, receiptStatus, readControls, publicBatch } from './tiktok-server-state.mjs';

const day = 86_400_000;
const modes = ['status', 'preflight', 'connect', 'login', 'probe', 'run'];
function github(endpoint, body) {
  const args = ['api', '--hostname', 'github.com', '-H', 'X-GitHub-Api-Version: 2026-03-10',
    'repos/' + TIKTOK_AUTH_REPO + '/' + endpoint];
  if (body) args.push('--method', 'POST', '--input', '-');
  if (endpoint.endsWith('/runs?per_page=100')) {
    args.push('--jq', '{workflow_runs: [.workflow_runs[] | {status}]}');
  }
  const response = spawnSync('gh', args, { timeout: 25000, encoding: 'utf8', maxBuffer: 3_000_000,
    input: body ? JSON.stringify(body) : undefined, stdio: ['pipe', 'pipe', 'ignore'] });
  if (response.status !== 0) throw Error('github-unavailable');
  return JSON.parse(response.stdout);
}

export function browserOptions(env) {
  const keys = ['HOME', 'PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'TZ', 'DISPLAY', 'XAUTHORITY', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME'];
  return { headless: false, chromiumSandbox: true, serviceWorkers: 'block', acceptDownloads: false,
    locale: 'de-AT', timezoneId: 'Europe/Vienna', viewport: { width: 1366, height: 768 },
    env: Object.fromEntries(keys.filter(k => env[k]).map(k => [k, env[k]])) };
}

function checkDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw Error('private-folder-required');
  return String(stat.dev) + '-' + stat.ino;
}

function storage(dir) {
  function read(name, fallback) {
    const target = path.join(dir, name);
    try {
      const file = fs.lstatSync(target);
      if (!file.isFile() || file.uid !== process.getuid() || (file.mode & 0o077) || file.size > 500000) throw Error('invalid-state-file');
      return JSON.parse(fs.readFileSync(target, 'utf8'));
    } catch (e) {
      if (e.code === 'ENOENT') return fallback;
      throw e;
    }
  }
  function save(name, value) {
    const dest = path.join(dir, name);
    const tmp = dest + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(tmp, dest);
  }
  return { read, save, invalidate: () => fs.rmSync(path.join(dir, 'verified.json'), { force: true }) };
}

// Observe provider refusals only. No form entry, cookie reading or request body logging.
export function watchManualLogin(browser, onHold, clock = () => new Date()) {
  const pending = passportBarrier();
  const block = {};
  const relevant = request => recognizedTikTokAuthOrigin(request.url()) &&
    (request.isNavigationRequest() || (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/passport/')));
  const inspect = async response => {
    const request = response.request();
    const now = clock();
    const retry = await response.headerValue('retry-after');
    let readable = true;
    if (!request.isNavigationRequest()) {
      readable = (await inspectTikTokPassportReply(response, block)).readable === true;
    }
    if (retry !== null && !retryAfterAt(retry, now)) onHold({ review: true });
    if (retry !== null || response.status() === 429 || block.rateLimited) {
      onHold({ nextRetryAt: tikTokRetryAt(retry, now) });
    }
    return readable;
  };
  browser.on('request', request => { if (relevant(request)) pending.start(request); });
  browser.on('requestfailed', request => pending.settle(request, true));
  browser.on('response', response => {
    const request = response.request();
    if (relevant(request)) void inspect(response).then(ok => pending.settle(request, !ok))
      .catch(() => pending.settle(request, true));
  });
  return async () => {
    if (!await pending.ready() || !pending.isReady()) onHold({ review: true });
  };
}

async function visibleBrowser({ profile, mode, keywords, maxPosts, onHold }) {
  const browser = await chromium.launchPersistentContext(profile, browserOptions(process.env));
  try {
    const page = browser.pages()[0] || await browser.newPage();
    if (mode === 'login') {
      const finish = watchManualLogin(browser, onHold);
      const closed = new Promise(resolve => browser.once('close', resolve));
      try {
        const document = await page.goto('https://www.tiktok.com/login', { waitUntil: 'domcontentloaded', timeout: 30000 });
        if (!document || !document.ok() || await document.headerValue('retry-after') !== null) {
          onHold({ review: true });
          return;
        }
        await closed;
      } finally { await finish(); }
      return;
    }
    return await collectTikTokBrowserEvidence(page, { keywords, maxQueries: keywords.length, maxPosts });
  } finally { await browser.close(); }
}

function keywordsFor(now, all, cursor, probe) {
  const month = new Intl.DateTimeFormat('de-AT', { month: 'long', year: 'numeric', timeZone: 'Europe/Vienna' }).format(now);
  const primary = 'wien neueröffnung gratis ' + month.toLowerCase();
  if (probe) return [primary];
  const terms = [...new Set(all)].filter(t => t !== primary);
  const start = cursor % terms.length;
  return [primary, ...[...terms.slice(start), ...terms.slice(0, start)].slice(0, 4)];
}

export async function serverCommand(mode, { dir, api = github, visit = visibleBrowser, clock = () => new Date() }) {
  if (!modes.includes(mode)) throw Error('unknown-mode');
  // Private, operator-present session only. Re-read shared controls after
  // the user closes the window. No scan or GitHub delivery on this command.
  if (mode === 'connect') {
    const options = { dir, api, visit, clock };
    const existing = await serverCommand('status', options);
    if (existing.verified) return serverCommand('probe', options);
    const login = await serverCommand('login', options);
    if (login.status !== 'browser-closed-probe-required') return login;
    return serverCommand('probe', options);
  }
  checkDirectory(dir);
  const profile = path.join(dir, 'profile');
  const profileId = checkDirectory(profile);
  const { read, save, invalidate } = storage(dir);
  const state = read('state.json', { cursor: 0, sent: {} });
  if (!Number.isSafeInteger(state.cursor) || state.cursor < 0 || !state.sent || typeof state.sent !== 'object'
    || Array.isArray(state.sent)) throw Error('invalid-state');
  const mark = read('verified.json', null);
  const verified = mark?.profileId === profileId && mark?.publicPosts > 0 && Date.parse(mark.checkedAt) <= +clock();
  const last = state.last;
  if (mode === 'status') return { status: 'local-state', verified, last,
    pending: Boolean(state.pending), review: Boolean(state.review), nextRetryAt: state.nextRetryAt };
  const persist = () => save('state.json', state);
  if (state.pending) {
    const status = receiptStatus(api, state.pending);
    if (status !== 'import-complete') return { status };
    for (const id of state.pending.ids) state.sent[id] = +clock();
    delete state.pending;
    persist();
  }
  const access = admission(readControls(api), state, clock());
  if (access.status !== 'ready') return access;
  if (mode === 'preflight') return { status: 'ready', verified, browserInstalled: fs.existsSync(chromium.executablePath()) };
  if (mode === 'run' && !verified) return { status: 'probe-required' };
  const { buildTikTokApiKeywords } = await import('../scraper/tiktok-deals-scanner.js');
  const { importTikTokBrowserPosts } = await import('./import-tiktok-browser-posts.mjs');
  const now = clock();
  const probe = mode === 'probe';
  const keywords = keywordsFor(now, buildTikTokApiKeywords(now), state.cursor, probe);
  // A crash, challenge or interrupted login cannot leave the timer armed.
  invalidate();
  function onHold({ review, nextRetryAt }) {
    if (review) state.review = true;
    if (nextRetryAt && Date.parse(nextRetryAt) > (Date.parse(state.nextRetryAt) || 0)) state.nextRetryAt = nextRetryAt;
    persist();
  }
  const result = await visit({ mode, profile, keywords, maxPosts: probe ? 3 : 16, onHold });
  if (mode === 'login') {
    if (state.review) return { status: 'manual-review' };
    if (Date.parse(state.nextRetryAt) > +clock()) return { status: 'paused', nextRetryAt: state.nextRetryAt };
    return { status: 'browser-closed-probe-required' };
  }
  const checkedAt = clock().toISOString();
  const verifiedPosts = result.posts.filter(post => Number.isFinite(Date.parse(post.createTime)));
  const summary = { checkedAt, queryCount: result.queryCount, visits: result.videoCount, publicPosts: verifiedPosts.length };
  if (result.stop || !summary.queryCount || !summary.publicPosts) {
    const reason = result.stop?.reason || 'no-public-evidence';
    state.nextRetryAt = result.stop?.nextRetryAt || '';
    if (result.stop && (!state.nextRetryAt || !Number.isFinite(Date.parse(state.nextRetryAt)))
      && !['login-wall', 'session-unverified'].includes(reason)) state.review = true;
    state.last = { ...summary, status: reason };
    persist();
    return { ...state.last, nextRetryAt: state.nextRetryAt };
  }
  for (const [id, at] of Object.entries(state.sent)) if (+now - at > 8 * day) delete state.sent[id];
  const batch = publicBatch(verifiedPosts, state.sent, now, importTikTokBrowserPosts);
  state.last = { ...summary, status: probe ? 'verified' : 'checked', candidates: batch.posts.length };
  if (!probe) state.cursor += keywords.length - 1;
  persist();
  save('verified.json', { profileId, checkedAt, publicPosts: summary.publicPosts });
  if (probe) return state.last;
  const delivery = dispatchOnce(api, batch, pending => { state.pending = pending; persist(); });
  return { ...state.last, ...delivery };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  process.env.SENTRY_DISABLED = '1';
  try {
    if (process.argv.length !== 3 || process.getuid() === 0 || process.env.GITHUB_ACTIONS) throw Error('invalid-context');
    const summary = await serverCommand(process.argv[2], { dir: path.join(os.homedir(), '.local/state/freefinder-tiktok') });
    console.log(JSON.stringify(summary));
    if (!['local-state', 'ready', 'browser-closed-probe-required', 'verified', 'no-candidates',
      'import-queued', 'import-pending'].includes(summary.status) || summary.browserInstalled === false) process.exitCode = 2;
  } catch {
    // Playwright and CLI exceptions may include private URLs or profile data.
    console.error('FreeFinder TikTok stopped. Check server state, browser and GitHub access.');
    process.exitCode = 1;
  }
}
