import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessOriginalOffer, originalOfferPeriod } from '../scraper/tiktok-official-offer.js';
import { collectOfficial, takeApiInputs } from '../scraper/tiktok-official.js';
import { selectTikTokIndexedLeads, readKnownTikTokLinks } from '../scraper/tiktok-known-links.js';
import { moderationReasonForDeal } from '../scraper/deal-moderation-utils.js';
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
function outcome(lanes) {
  const codes = Object.values(lanes).map(row => row.status);
  const completed = codes.includes('completed');
  if (codes.every(code => code === 'completed' || code === 'no-links')) return completed ? 'ok' : 'idle';
  if (completed) return 'degraded';
  if (codes.some(code => !['no-links', 'paused', 'not-configured'].includes(code))) return 'failed';
  return codes.includes('paused') ? 'paused' : 'idle';
}

export async function collectStep({ base = root, temp, inputs, now = new Date(), provenance, fetchImpl, wait }) {
  const docs = path.join(base, 'docs');
  const file = path.join(base, state);
  const previous = read(file, null);
  if (!previous && fs.existsSync(file)) throw Error('invalid-history');
  const browserReport = read(path.join(docs, 'tiktok-scanner-report.json'));
  const moderation = read(path.join(docs, 'deal-moderation.json'));
  const selected = selectTikTokIndexedLeads(docs, { previous: browserReport.pendingIndexedTikTokLinks, now });
  if (!selected.ready) throw Error('invalid-source-data');
  const prior = read(path.join(docs, queue), { deals: [] });
  if (!Array.isArray(prior.deals)) throw Error('invalid-queue');
  const known = new Set(prior.deals.map(row => row.url));
  const publicLinks = [...selected.leads.map(row => row.url), ...readKnownTikTokLinks(docs, { now })];
  const result = await collectOfficial({ verifyOriginals:true, inputs, previous, browserReport, publicLinks, now, fetchImpl, wait,
    permit: url => !known.has(url) && !moderationReasonForDeal({ url }, moderation) });
  // Persist any provider holds even if the later, credential-free review fails.
  const report = { ...result.report, runProvenance: provenance, status: 'failed', review: 'pending' };
  write(file, report);
  write(path.join(temp, temporary), { at: report.lastUpdated, posts: result.posts });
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

export async function reviewStep({ base = root, temp, now }) {
  const file = path.join(base, state);
  const report = read(file);
  const batch = path.join(temp, temporary);
  const data = read(batch);
  fs.unlinkSync(batch);
  if (report.review !== 'pending' || data.at !== report.lastUpdated || !Array.isArray(data.posts)
      || data.posts.length !== report.completePosts) throw Error('invalid-handoff');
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
    ],
    previous: rows(queue, 'deals', true),
    seenPostKeys: rows('slack-seen-posts.json', 'seenPostKeys'),
    moderation: read(path.join(docs, 'deal-moderation.json')),
  },importTikTokBrowserPosts);
  if (reviewed.added.length) {
    write(path.join(docs, queue), { version: 1, source: 'TikTok API', lastUpdated: report.lastUpdated,
      runProvenance: report.runProvenance, totalDeals: reviewed.deals.length, deals: reviewed.deals });
  }
  Object.assign(report, { status: outcome(report.lanes), review: 'completed', counts: reviewed.counts,
    newCandidates: reviewed.added.length });
  write(file, report);
  return report;
}

async function main() {
  const inputs = takeApiInputs(process.env);
  const temp = process.env.RUNNER_TEMP;
  const provenance = githubRunProvenance();
  if (!temp || !provenance || process.env.GITHUB_REF !== 'refs/heads/main'
    || !['schedule','workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME)) throw Error('unexpected-run');
  if (process.argv[2] === 'collect') {
    await collectStep({ inputs, temp, provenance });
    return;
  }
  if (process.argv[2] !== 'review') throw Error('unknown-step');
  const { status, lanes, requests, completePosts, newCandidates, needsReview, counts } = await reviewStep({ temp, now:new Date() });
  console.log('TikTok API summary ' + JSON.stringify({ status, lanes, requests, completePosts, newCandidates, needsReview, counts }));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    '### TikTok API · ' + status, '', '| Quelle | Status | Abrufe | Datensätze |', '|---|---|---:|---:|',
    ...Object.entries(lanes).map(([name, row]) => '| ' + [name, row.status, requests[name] || 0, row.records].join(' | ') + ' |'),
    ...(requests.robots ? ['| robots.txt | – | ' + requests.robots + ' | – |'] : []),
    ...(lanes.original ? ['', 'Originalbeiträge geprüft: ' + (requests.original || 0) +
      '. Zurückgestellt: ' + lanes.original.deferred + '.'] : []),
    '', completePosts + ' datierte Beiträge mit Text, ' + newCandidates + ' neue Prüfkandidaten.',
    'Unvollständige Videohinweise im Bestand: ' + needsReview + '.', '',
  ].join('\n'));
  if (status === 'failed') process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    console.error('TikTok API validation or publication preparation failed. Check the source state and workflow configuration.');
    process.exitCode = 1;
  });
}
