import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { importTikTokBrowserPosts, parseTikTokBrowserBatch } from './import-tiktok-browser-posts.mjs';
import { readMacPriority, focusPreviewTerms } from '../scraper/tiktok-mac-priority.js';
import { previewKeywords } from '../scraper/tiktok-preview-keywords.js';
import { collectTikTokBrowserEvidence, pendingTikTokOriginals } from '../scraper/tiktok-signed-in-browser.js';

const defaultDir = path.join(os.homedir(), 'Library', 'Application Support', 'FreeFinder TikTok');
const githubRepository = 'ataalla24-ux/deal-finder';
const workflow = 'tiktok-deals.yml';
const apiPrefix = `repos/${githubRepository}/actions`;
const maxPayloadBytes = 55_000;
const maxCaptionChars = 1_800;
const postPattern = /^https:\/\/www\.tiktok\.com\/@([\w.-]{1,40})\/video\/\d{16,22}$/;
const ghCommand = process.env.FREEFINDER_GH_CLI || 'gh';

function checkDirectory(directory, create = false) {
  if (create) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) {
    throw new Error('local-profile-permissions');
  }
}

function readJson(file, missing) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 256000) {
      throw new Error('invalid-local-state-file');
    }
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return missing;
    throw error;
  }
}

function writeLocalJson(file, value) {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
  try {
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function githubApi(endpoint, input) {
  const args = ['api', '--hostname', 'github.com', '-H', 'X-GitHub-Api-Version: 2026-03-10', endpoint];
  if (input) args.push('--method', 'POST', '--input', '-');
  const result = spawnSync(ghCommand, args, {
    input: input ? JSON.stringify(input) : undefined,
    encoding: 'utf8', timeout: 30_000, maxBuffer: 256_000, stdio: ['pipe', 'pipe', 'ignore'],
  });
  if (result.status !== 0) throw new Error('github-request-failed');
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error('github-receipt-unavailable');
  }
}

function publicOfferPosts(posts, now) {
  const candidates = [];
  const seen = new Set();
  for (const post of posts) {
    const account = postPattern.exec(post.url)?.[1];
    const date = new Date(post.createTime);
    if (!account || !post.createTime || Number.isNaN(date.valueOf()) || seen.has(post.url)
        || typeof post.caption !== 'string' || !post.caption.trim() || post.caption.length > maxCaptionChars) continue;
    const candidate = { url: post.url, caption: post.caption, createTime: Math.floor(date.valueOf() / 1000) };
    candidates.push(candidate);
    seen.add(post.url);
  }
  const { added, counts } = importTikTokBrowserPosts(candidates, { now });
  const accepted = new Set(added.map(deal => deal.url));
  const offers = [];
  for (const candidate of candidates) {
    if (!accepted.has(candidate.url)) continue;
    if (Buffer.byteLength(JSON.stringify({ version: 1, posts: [...offers, candidate] })) > maxPayloadBytes) continue;
    offers.push(candidate);
  }
  return { offers, counts };
}

function selectedKeywords(now, mode, cursor) {
  const month = new Intl.DateTimeFormat('de-AT', {
    month: 'long', year: 'numeric', timeZone: 'Europe/Vienna',
  }).format(now).toLowerCase();
  const openingQuery = `wien neueröffnung gratis ${month}`;
  if (mode === 'probe') return [openingQuery];
  return previewKeywords(now, cursor);
}

function deliveryStatus(pendingFile, api) {
  const pending = readJson(pendingFile, null);
  if (!pending) return null;
  if (pending.sending) return { status: 'github-receipt-review' };
  if (Object.hasOwn(pending, 'runId')) {
    if (!Number.isSafeInteger(pending.runId) || pending.runId <= 0) return { status: 'github-receipt-review' };
    const run = api(`${apiPrefix}/runs/${pending.runId}`);
    if (run.id !== pending.runId || run.run_attempt !== 1 || run.head_branch !== 'main' || run.path !== '.github/workflows/' + workflow
        || run.event !== 'workflow_dispatch' || run.display_title !== 'TikTok browser candidate import') {
      return { status: 'github-receipt-review' };
    }
    if (run.status !== 'completed') return { status: 'github-pending', runId: pending.runId };
    if (run.conclusion === 'success') {
      fs.unlinkSync(pendingFile);
      return null;
    }
    return { status: 'github-import-failed', runId: pending.runId };
  }
  const encoded = JSON.stringify(pending.batch);
  const posts = parseTikTokBrowserBatch(encoded);
  if (!posts.length || posts.length > 16 || importTikTokBrowserPosts(posts).added.length !== posts.length) {
    return { status: 'github-batch-review' };
  }
  // An ambiguous POST must not be repeated on the next scheduled run.
  writeLocalJson(pendingFile, { sending: true, batch: pending.batch });
  const response = api(`${apiPrefix}/workflows/${workflow}/dispatches`, {
    ref: 'main', inputs: { browsed_posts: encoded },
  });
  const runId = response.workflow_run_id;
  if (!Number.isSafeInteger(runId) || runId <= 0) throw new Error('github-receipt-unavailable');
  writeLocalJson(pendingFile, { runId });
  return { status: 'github-queued', runId };
}

async function openProfile(profileDir) {
  return chromium.launchPersistentContext(profileDir, {
    headless: false, locale: 'de-AT', timezoneId: 'Europe/Vienna',
    serviceWorkers: 'block', acceptDownloads: false,
  });
}

// The existing launchd job runs at login and at 06:15/18:15. Its lockf
// covers the whole process including any hold. Keep idle sleep enabled
// during that wait. Only protect the actual work after a durable claim.
const viennaTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
function viennaMinute(at) {
  const { year, month, day, hour, minute } = Object.fromEntries(
    viennaTime.formatToParts(at).map(({ type, value }) => [type, value]));
  return `${year}-${month}-${day} ${hour}:${minute}`;
}

function timestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))
    || new Date(value).toISOString() !== value) throw new Error('invalid-browser-schedule-time');
  return Date.parse(value);
}

function activeSlot(now, since) {
  const start = timestamp(since);
  if (!Number.isFinite(+now) || +now < start) return null;
  const local = viennaMinute(now);
  const day = local.slice(0, 10);
  const time = local.slice(-5);
  const slot = day + (time >= '18:15' ? ' 18:15' : ' 06:15');
  // Never replay yesterday, a pre-installation slot or a late morning
  // attempt close to the evening scan. No new periodic timer is required.
  if (local < slot || (time >= '12:15' && time < '18:15') || viennaMinute(start) >= slot)
    return null;
  return slot;
}

function scheduledAdmission(workDir, state, now, since) {
  const slot = activeSlot(now, since);
  if (!slot) return { status: 'schedule-not-due' };
  const file = path.join(workDir, 'scheduled-slot.json');
  const receipt = readJson(file, {});
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)
    || !state || typeof state !== 'object' || Array.isArray(state)) throw new Error('invalid-browser-schedule-state');
  const attempted = [receipt.at, state.checkedAt, state.finishedAt];
  if (Object.keys(receipt).length && !receipt.at) throw new Error('invalid-browser-schedule-state');
  if (attempted.some(value => value !== undefined && viennaMinute(timestamp(value)) >= slot))
    return { status: 'schedule-already-attempted', slot };
  if (state.nextRetryAt || state.status === 'access-challenge') {
    if (timestamp(state.nextRetryAt) > +now) return { status: 'browser-cooldown', nextRetryAt: state.nextRetryAt };
  }
  writeLocalJson(file, { at: now.toISOString() });
}

// The scheduled CLI can defer an unused slot in-place. Reboots use the
// existing login check. No extra timer, earlier provider retry or carryover
// to the next slot. Re-read state and the claim before any external work.
async function admitOrWait(workDir, stateFile, since, clock, wait, log) {
  const start = clock();
  const prior = readJson(stateFile, {});
  const skipped = scheduledAdmission(workDir, prior, start, since);
  if (skipped?.status !== 'browser-cooldown' || !wait) return skipped;
  const slot = activeSlot(start, since);
  const target = timestamp(skipped.nextRetryAt);
  if (activeSlot(target, since) !== slot) return skipped;
  log({ status: 'waiting-for-browser-cooldown', slot, nextRetryAt: skipped.nextRetryAt });
  let now = start;
  while (+now < target) {
    // Reconcile wall time after waking from sleep, even for long holds.
    await wait(Math.min(60_000, target - now));
    const wake = clock();
    if (!(+wake > +now) || activeSlot(wake, since) !== slot) return { status:'schedule-not-due' };
    now = wake;
  }
  checkDirectory(workDir);
  checkDirectory(path.join(workDir, 'Browser'));
  const current = readJson(stateFile, null);
  if (JSON.stringify(current) !== JSON.stringify(prior)) return { status:'schedule-state-changed' };
  return scheduledAdmission(workDir, current, now, since);
}

function protectActiveWork() {
  // Exit automatically even if the runner dies during an active scan.
  const child = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio:'ignore' });
  child.on('error', () => console.error('idle-sleep-protection-unavailable'));
  child.unref();
}

export async function runSignedIn(mode, {
  workDir = defaultDir, api = githubApi, open = openProfile, collect = collectTikTokBrowserEvidence,
  log = value => console.log(JSON.stringify(value)), clock = () => new Date(),
  scheduleFrom = process.env.FREEFINDER_TIKTOK_SCHEDULE_FROM, wait, protect, usePriority = false,
} = {}) {
  const profileDir = path.join(workDir, 'Browser');
  const stateFile = path.join(workDir, 'run-state.json');
  const pendingFile = path.join(workDir, 'pending-posts.json');
  if (!['login', 'preflight', 'probe', 'audit', 'run', 'scheduled'].includes(mode)) {
    throw new Error('use-login-preflight-probe-audit-run-or-scheduled');
  }
  checkDirectory(workDir, mode === 'login');
  checkDirectory(profileDir, mode === 'login');

  if (mode === 'preflight') {
    const browserInstalled = fs.existsSync(chromium.executablePath());
    const active = api(`${apiPrefix}/workflows/${workflow}`).state === 'active';
    const githubWriteAuthenticated = api(`repos/${githubRepository}`).permissions?.push === true;
    if (!browserInstalled || !active || !githubWriteAuthenticated) throw new Error('local-runner-preflight-failed');
    log({ status: 'preflight-ok', browserInstalled, active, githubWriteAuthenticated });
    return;
  }
  if (mode === 'login') {
    const context = await open(profileDir);
    try {
      const closed = new Promise(resolve => context.once('close', resolve));
      const page = context.pages()[0] || await context.newPage();
      await page.goto('https://www.tiktok.com/login', { waitUntil: 'domcontentloaded', timeout: 30_000 });
      console.log('TikTok-Anmeldung im lokalen FreeFinder-Profil geöffnet.');
      await closed;
    } finally {
      await context.close().catch(() => {});
    }
    return;
  }

  const scheduled = mode === 'scheduled';
  if (scheduled) {
    const skipped = await admitOrWait(workDir, stateFile, scheduleFrom, clock, wait, log);
    if (skipped) { log(skipped); return; }
    protect?.();
    mode = 'run';
  }
  if (mode === 'run') {
    const delivery = deliveryStatus(pendingFile, api);
    if (delivery) {
      log(delivery);
      return;
    }
  }
  const state = readJson(stateFile, {});
  const now = clock();
  if (state.nextRetryAt && !Number.isFinite(Date.parse(state.nextRetryAt))) throw new Error('invalid-browser-hold');
  if (Date.parse(state.nextRetryAt) > +now) {
    log({ status: 'browser-cooldown', nextRetryAt: state.nextRetryAt });
    return;
  }
  const priority = scheduled && usePriority ? readMacPriority(api, githubRepository, now) : undefined;
  const keywords = focusPreviewTerms(selectedKeywords(now, mode, state.previewCursor), priority, now);
  const resumeAfter = state.status === 'access-challenge' ? state.nextRetryAt : state.pendingResumeAfter;
  const pending = pendingTikTokOriginals(state.pendingOriginals, now, resumeAfter);
  const key = url => createHash('sha256').update(url.split('/').at(-1)).digest('hex');
  const checked = Object.fromEntries(Object.entries(state.checked || {}).filter(([id, at]) =>
    /^[0-9a-f]{64}$/.test(id) && Number.isSafeInteger(at) && at <= +now && +now - at < 86400000));
  const context = await open(profileDir);
  let result;
  try {
    const page = context.pages()[0] || await context.newPage();
    result = await collect(page, {
      keywords, maxQueries: keywords.length, maxPosts: mode === 'probe' ? 3 : 16, nextRetryAt: state.nextRetryAt,
      previewFirst: mode !== 'probe', skipVideo: url => Boolean(checked[key(url)]),
      pendingOriginals: mode === 'run' ? pending : [], resumeAfter, priority,
      onProgress: log,
    });
  } finally {
    await context.close();
  }

  const { offers, counts } = result.stop ? { offers: [] } : publicOfferPosts(result.posts, new Date());
  const skippedSearches = result.errors.filter(error => error.reason === 'search-page-mismatch'
    || (!result.stop && error.reason === 'normal-search-controls-unavailable')).length;
  const controls = result.stop?.reason === 'normal-search-controls-unavailable' ? result.stop
    : result.errors.find(error => error.reason === 'normal-search-controls-unavailable');
  const pendingOriginals = mode !== 'run' ? pending : result.stop
    ? pendingTikTokOriginals([...pending, ...(result.pendingOriginals || [])], new Date(), resumeAfter)
    : pendingTikTokOriginals(result.remainingOriginals, new Date(), resumeAfter);
  const summary = {
    status: result.stop?.reason || (result.videoCount && !result.posts.length ? 'no-public-evidence'
      : skippedSearches ? 'completed-with-skipped-search' : 'completed'),
    checkedAt: now.toISOString(), queryCount: result.queryCount, videoCount: result.videoCount,
    previewCount: result.previewCount, recentCount: result.recentCount, recentLocalOfferCount: result.recentLocalOfferCount,
    staleCount: result.staleCount, previouslyChecked: result.previouslyChecked,
    publicPosts: result.posts.length, offerPosts: offers.length, localImport: counts, skippedSearches,
    ...(scheduled && usePriority && { priorityHandles:priority?.names.size || 0, priorityLinks:priority?.urls.size || 0 }),
    ...(controls && { searchControl: controls.control, searchInterruption: controls.detail || 'input-unavailable' }),
    ...(pendingOriginals.length && { deferredOriginalCount: pendingOriginals.length }),
    ...(result.resumedOriginals && { prioritizedOriginalCount: result.resumedOriginals }),
    finishedAt: clock().toISOString(),
    nextRetryAt: result.stop?.nextRetryAt || '',
  };
  if (mode === 'run' && offers.length) {
    writeLocalJson(pendingFile, { batch: { version: 1, posts: offers } });
  }
  if (mode === 'run' && !result.stop) {
    for (const post of result.posts) if (post.createTime) checked[key(post.url)] = +now;
  }
  writeLocalJson(stateFile, {
    ...summary, checked, cursor: state.cursor || 0,
    ...(pendingOriginals.length && { pendingOriginals }),
    ...(pendingOriginals.length && Date.parse(resumeAfter) <= +now && {
      pendingResumeAfter: new Date(resumeAfter).toISOString(),
    }),
    previewCursor: (state.previewCursor || 0) + (mode === 'run' && !result.stop ? result.queryCount : 0),
  });
  log(summary);
  if (mode !== 'run' || !offers.length) return;

  log(deliveryStatus(pendingFile, api));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  runSignedIn(process.argv.length === 3 ? process.argv[2] : '', { wait:sleep, protect:protectActiveWork, usePriority:true }).catch(error => {
    // Browser or CLI errors can contain full URLs, credentials or local paths.
    const reason = /^[a-z]+(?:-[a-z]+)+$/.test(error?.message) ? error.message : 'local-runner-failed';
    console.error(JSON.stringify({ status: 'error', reason }));
    process.exitCode = 1;
  });
}
