import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessOriginalOffer, originalOfferPeriod } from '../scraper/tiktok-official-offer.js';
import { collectOfficial, takeApiInputs } from '../scraper/tiktok-official.js';
import { selectTikTokIndexedLeads, readKnownTikTokLinks } from '../scraper/tiktok-known-links.js';
import { moderationReasonForDeal } from '../scraper/deal-moderation-utils.js';
import { openReview, sealReview } from '../scraper/tiktok-official-vault.js';
import { originalHistory } from '../scraper/tiktok-official-original.js';
import { githubRunProvenance } from '../scraper/pipeline-run-report-utils.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const state = 'source-state/tiktok-api.json';
const queue = 'deals-pending-tiktok-api.json';
const temporary = 'tiktok-official-posts.json';
function read(file, missing) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' && missing !== undefined) return missing;
    throw Error('unreadable-state');
  }
}
function write(file, value) {
  const temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  fs.renameSync(temp, file);
}
function outcome({lanes, privateMode, reviewOnly, originalBatch}) {
  // A continuation deliberately makes no fresh API call. Display and
  // Mentions are optional for the two-API cloud job.
  const codes = Object.entries(lanes)
    .filter(([name,row]) => !privateMode || row.status !== 'not-configured' ||
      (!reviewOnly && !['display','mentions'].includes(name)))
    .map(([,row]) => row.status);
  if (privateMode && lanes.original?.status === 'partial' && originalBatch?.inspected > 0) return 'degraded';
  const completed = codes.includes('completed');
  if (codes.every(code => code === 'completed' || code === 'no-links')) return completed ? 'ok' : 'idle';
  if (completed) return 'degraded';
  if (codes.some(code => !['no-links', 'paused', 'not-configured'].includes(code))) return 'failed';
  return codes.includes('paused') ? 'paused' : 'idle';
}

export async function collectStep({ base = root, temp, inputs, now = new Date(), provenance, fetchImpl, wait, cloud }) {
  const docs = path.join(base, 'docs');
  const file = path.join(base, state);
  const previous = read(file, null);
  if (!previous && fs.existsSync(file)) throw Error('invalid-history');
  const fresh = time => Number.isFinite(time) && time <= +now && +now-time < 7*86400000;
  let stored;
  if (cloud) {
    if (!previous || (previous.privateMode && !previous.vault)) throw Error('missing-private-checkpoint');
    stored = openReview(previous.vault,cloud.key,previous.lastUpdated);
    stored.queue = stored.queue.filter(row=>fresh(row.observedAt));
    stored.deals = stored.deals.filter(row=>fresh(Date.parse(row.sourcePublishedAt)));
    if (!previous.vault && cloud.seed) {
      const local = originalHistory({originalChecks:JSON.parse(cloud.seed)},now);
      previous.originalChecks = {...local,...originalHistory(previous,now)};
    }
    if (!cloud.resume && !(inputs.discovery && inputs.advertiserId && inputs.key && inputs.secret))
      throw Error('missing-cloud-credentials');
  } else if (previous?.privateMode || previous?.vault) throw Error('private-key-required');
  const browserReport = read(path.join(docs, 'tiktok-scanner-report.json'));
  const moderation = read(path.join(docs, 'deal-moderation.json'));
  const selected = selectTikTokIndexedLeads(docs, { previous: browserReport.pendingIndexedTikTokLinks, now });
  if (!selected.ready) throw Error('invalid-source-data');
  const prior = read(path.join(docs, queue), { deals: [] });
  if (!Array.isArray(prior.deals)) throw Error('invalid-queue');
  const known = new Set([...prior.deals,...(stored?.deals || [])].map(row => row.url));
  const publicLinks = [...selected.leads.map(row => row.url), ...readKnownTikTokLinks(docs, { now })];
  const result = await collectOfficial({ verifyOriginals:true, inputs:cloud?.resume ? {} : inputs, previous, browserReport,
    publicLinks:cloud ? [] : publicLinks, now, fetchImpl, wait, privateMode:Boolean(cloud), carry:stored?.queue || [],
    permit: url => !known.has(url) && !moderationReasonForDeal({ url }, moderation) });
  // Persist any provider holds even if the later, credential-free review fails.
  const report = { ...result.report, runProvenance: provenance, status: 'failed', review: 'pending' };
  if (cloud) {
    report.privateMode = true;
    report.reviewOnly = Boolean(cloud.resume);
    const recover = result.posts.map(post => ({url:post.url,observedAt:+now}));
    report.vault = sealReview({deals:stored.deals,queue:[...recover,...result.pending].slice(0,120)},
      cloud.key,report.lastUpdated);
  }
  write(file, report);
  write(path.join(temp, temporary), { at: report.lastUpdated, posts: result.posts, ...(cloud && {pending:result.pending}) });
  return report;
}

export function reviewOfficialPosts(posts, options, importer) {
  const { now } = options;
  const periods = new Map();
  let invalid = 0, duplicate = 0;
  const qualified = posts.filter(post => {
    const {status} = assessOriginalOffer(post,now);
    if (status === 'invalid') invalid++;
    if (status !== 'eligible') return false;
    const period = originalOfferPeriod(post.caption, post.createTime, now);
    if (!period) return false;
    if (periods.has(post.url)) { duplicate++; return false; }
    periods.set(post.url,period);
    return true;
  });
  const result = importer(qualified,options);
  result.counts.received = posts.length;
  result.counts.invalid += invalid;
  result.counts.duplicate += duplicate;
  result.counts.rejected += posts.length-qualified.length-invalid-duplicate;
  for (const candidate of result.added) {
    const period = periods.get(candidate.url);
    if (!period) throw Error('missing-original-period');
    Object.assign(candidate,{
      collectionMode:'official-api',
      validFrom:period.validFrom || '', validUntil:period.validUntil,
      expires:period.expires || period.validUntil,
      expirySource:'tiktok-post-caption', dateConfidence:'high',
    });
    if (period.validFrom && period.validFrom === period.validUntil) candidate.validOn = period.validFrom;
    else delete candidate.validOn;
  }
  return result;
}

export async function reviewStep({ base = root, temp, now, cloud }) {
  const file = path.join(base, state);
  const report = read(file);
  const batch = path.join(temp, temporary);
  const data = read(batch);
  fs.unlinkSync(batch);
  if (report.review !== 'pending' || data.at !== report.lastUpdated || !Array.isArray(data.posts)
      || data.posts.length !== report.completePosts) throw Error('invalid-handoff');
  if (Boolean(cloud)!==Boolean(report.privateMode) || (cloud && (!report.vault || !Array.isArray(data.pending))))
    throw Error('invalid-private-handoff');
  const stored = cloud ? openReview(report.vault,cloud.key,report.lastUpdated) : null;
  const { importTikTokBrowserPosts } = await import('./import-tiktok-browser-posts.mjs');
  const docs = path.join(base, 'docs');
  const rows = (name, field = 'deals', optional = false) => {
    const value = read(path.join(docs, name), optional ? { [field]: [] } : undefined)[field];
    if (!Array.isArray(value)) throw Error('invalid-deal-store');
    return value;
  };
  const reviewed = reviewOfficialPosts(data.posts, {
    now: now || new Date(report.lastUpdated),
    knownDeals: [
      ...rows('deals.json'), ...rows('deals-pending-all.json'), ...rows('deals-pending-tiktok.json'),
      ...rows('deals-pending-tiktok-browser.json', 'deals', true),
      ...rows('deals-pending-meta-instagram.json', 'deals', true),
      ...rows('deal-candidates-index.json', 'candidates'),
      ...(cloud ? rows(queue,'deals',true) : []),
    ],
    previous: stored?.deals || rows(queue, 'deals', true),
    seenPostKeys: rows('slack-seen-posts.json', 'seenPostKeys'),
    moderation: read(path.join(docs, 'deal-moderation.json')),
  },importTikTokBrowserPosts);
  if (cloud) {
    report.vault = sealReview({deals:reviewed.deals,queue:data.pending},cloud.key,report.lastUpdated);
    report.privateCandidateCount = reviewed.deals.length;
  } else if (reviewed.added.length) {
    write(path.join(docs, queue), { version: 1, source: 'TikTok API', lastUpdated: report.lastUpdated,
      runProvenance: report.runProvenance, totalDeals: reviewed.deals.length, deals: reviewed.deals });
  }
  Object.assign(report, { status: outcome(report), review: 'completed', counts: reviewed.counts,
    newCandidates: reviewed.added.length });
  write(file, report);
  return report;
}

async function main() {
  const inputs = takeApiInputs(process.env);
  const cloud = {key:process.env.TIKTOK_API_REVIEW_KEY,seed:process.env.TIKTOK_ORIGINAL_HISTORY,
    resume:process.env.GITHUB_EVENT_NAME==='workflow_dispatch' && process.env.TIKTOK_RESUME_ONLY==='true'};
  delete process.env.TIKTOK_API_REVIEW_KEY;
  delete process.env.TIKTOK_ORIGINAL_HISTORY;
  const temp = process.env.RUNNER_TEMP;
  const provenance = githubRunProvenance();
  if (!temp || !provenance || process.env.GITHUB_REF !== 'refs/heads/main'
    || !['schedule','workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME)) throw Error('unexpected-run');
  if (process.argv[2] === 'collect') {
    await collectStep({ inputs, temp, provenance, cloud });
    return;
  }
  if (process.argv[2] !== 'review') throw Error('unknown-step');
  const { status, lanes, requests, completePosts, newCandidates, needsReview, counts, originalBatch } = await reviewStep({ temp, now:new Date(), cloud });
  console.log('TikTok API summary ' + JSON.stringify({ status, lanes, requests, completePosts, newCandidates, needsReview, counts, originalBatch }));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    '### TikTok API · ' + status, '', '| Quelle | Status | Abrufe | Datensätze |', '|---|---|---:|---:|',
    ...Object.entries(lanes).map(([name, row]) => '| ' + [name, row.status, requests[name] || 0, row.records].join(' | ') + ' |'),
    ...(requests.robots ? ['| robots.txt | – | ' + requests.robots + ' | – |'] : []),
    ...(lanes.original ? ['', 'Originalabrufe: ' + (requests.original || 0) +
      '. Eindeutig geprüft: ' + originalBatch.inspected + '. Offen: ' + originalBatch.remaining +
      '. Über der Speichergrenze: ' + originalBatch.overflow + '.'] : []),
    '', completePosts + ' datierte Beiträge mit Text, ' + newCandidates + ' neue Prüfkandidaten.',
    'Weitere unvollständige Hinweise außerhalb der Prüfliste: ' + needsReview + '.', '',
  ].join('\n'));
  if (status === 'failed') process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    console.error('TikTok API validation or publication preparation failed. Check the source state and workflow configuration.');
    process.exitCode = 1;
  });
}
