import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessOriginalOffer, originalOfferPeriod } from '../scraper/tiktok-official-offer.js';
import { collectOfficial, takeApiInputs } from '../scraper/tiktok-official.js';
import { selectTikTokIndexedLeads, readKnownTikTokLinks } from '../scraper/tiktok-known-links.js';
import { moderationReasonForDeal } from '../scraper/deal-moderation-utils.js';
import { openReview, sealReviewBatch as sealReview } from '../scraper/tiktok-official-vault.js';
import { originalHistory } from '../scraper/tiktok-official-original.js';
import { githubRunProvenance } from '../scraper/pipeline-run-report-utils.js';

import { readViennaTikTokFocusHandles } from '../scraper/tiktok-vienna-focus.js';
import { maxClips, clipSource, clipHistory, selectClips, inspectClips, addClipDeals } from '../scraper/tiktok-official-clips.js';
import { deliverTikTokSlack } from '../scraper/tiktok-official-slack.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const state = 'source-state/tiktok-api.json';
const queue = 'deals-pending-tiktok-api.json';
const mediaFile = 'tiktok-private-clips.json';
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
    // Keep an expired delivery window out of Slack without losing unsent work.
    // Only confirmed deliveries may leave the encrypted queue on age alone.
    stored.deals = stored.deals.filter(row=>fresh(Date.parse(row.sourcePublishedAt))
      || row.slackReview?.state !== 'sent');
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
  const clips = [], sources={ads:{},commercial:{}};
  const checks=cloud ? clipHistory(previous,now) : {};
  const pause=previous?.mediaHold;
  const paused=pause!=null && !(Date.parse(pause)<=+now);
  const focusHandles=new Set(cloud?.media && !cloud.resume && !paused ? readViennaTikTokFocusHandles(docs,{now}) : []);
  const onMedia=cloud?.media && !cloud.resume && !paused ? input=>{
    const clip=clipSource(input,now,sources[input.kind],focusHandles);
    if(clip)clips.push(clip);
  } : undefined;
  const result = await collectOfficial({ onMedia, focusHandles:[...focusHandles], verifyOriginals:true, inputs:cloud?.resume ? {} : inputs, previous, browserReport,
    publicLinks:cloud ? [] : publicLinks, now, fetchImpl, wait, privateMode:Boolean(cloud), carry:stored?.queue || [],
    permit: url => !known.has(url) && !moderationReasonForDeal({ url }, moderation) });
  // Persist any provider holds even if the later, credential-free review fails.
  const report = { ...result.report, runProvenance: provenance, status: 'failed', review: 'pending' };
  if (cloud) {
    report.privateMode = true;
    report.mediaChecks=checks;
    report.mediaAttempts=clipHistory({mediaChecks:previous.mediaAttempts},now);
    report.mediaHold=paused ? (Number.isFinite(Date.parse(pause)) ? pause : 'review') : null;
    report.slackHold=previous.slackHold||null;
    // Keep independently validated Commercial Content when the subsequent
    // Ads query returned a plain 500. No further API call, retry or partial
    // Ads page is allowed. Shared holds still block all buffered media.
    const lanes=['commercial','ads'];
    const valid=name=>['completed','partial'].includes(report.lanes[name].status);
    const ads=report.lanes.ads;
    const isolatedAdsError=ads.status==='http-error' && ads.failure?.httpStatus===500 &&
      ads.failure.isolated===true && report.lanes.commercial.status==='completed';
    const libraryReady=!report.holds.library && lanes.some(valid) &&
      lanes.every(name=>valid(name) || report.lanes[name].status==='invalid-data' || (name==='ads' && isolatedAdsError));
    const eligible=clips.filter(clip=>valid(clip.kind));
    const chosen=onMedia && libraryReady ? selectClips(eligible,checks,new Set([...known,...stored.deals.map(d=>d.id)]),moderation,report.mediaAttempts) : [];
    report.media={sources,status:paused?'paused':cloud.resume?'skipped':!onMedia?'unavailable':
      !libraryReady?'api-unavailable':chosen.length?'pending':'no-new-media',available:clips.length,selected:chosen.length};
    if (chosen.length) write(path.join(temp,mediaFile),{at:report.lastUpdated,clips:chosen});
    report.reviewOnly = Boolean(cloud.resume);
    const recover = result.posts.map(post => ({url:post.url,observedAt:+now}));
    report.vault = sealReview({deals:stored.deals,queue:[...recover,...result.pending]},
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

export async function mediaStep({base=root,temp,analyze,fetchMedia,now=new Date(),wait}) {
  const file=path.join(base,state), report=read(file);
  if (!report.privateMode || report.review!=='pending') throw Error('invalid-media-state');
  if (report.media?.status!=='pending') return report.media;
  const input=path.join(temp,mediaFile), data=read(input);
  fs.unlinkSync(input);
  if (data.at!==report.lastUpdated || !Array.isArray(data.clips) || data.clips.length>maxClips ||
      data.clips.length!==report.media.selected || report.mediaHold) throw Error('invalid-media-handoff');
  const batch=path.join(temp,temporary), handoff=read(batch);
  if (handoff.at!==data.at) throw Error('invalid-media-batch');
  const save=({stats,hold,checks,attempts,deals})=>{
    write(batch,{...handoff,clipDeals:deals});
    report.mediaAttempts=attempts;
    report.media={...stats,available:report.media.available,sources:report.media.sources};
    report.mediaHold=hold;
    report.mediaChecks=checks;
    write(file,report);
  };
  const result=await inspectClips({clips:data.clips,checks:report.mediaChecks,attempts:report.mediaAttempts,fetchMedia,analyze,now,wait,checkpoint:save});
  save(result);
  return report.media;
}

function reviewInputs(base,privateMode) {
  const docs = path.join(base, 'docs');
  const rows = (name, field = 'deals', optional = false) => {
    const value = read(path.join(docs, name), optional ? { [field]: [] } : undefined)[field];
    if (!Array.isArray(value)) throw Error('invalid-deal-store');
    return value;
  };
  return {
    knownDeals: [
      ...rows('deals.json'), ...rows('deals-pending-all.json'), ...rows('deals-pending-tiktok.json'),
      ...rows('deals-pending-tiktok-browser.json', 'deals', true),
      ...rows('deals-pending-meta-instagram.json', 'deals', true),
      ...rows('deal-candidates-index.json', 'candidates'),
      ...(privateMode ? rows(queue,'deals',true) : []),
    ],
    previous:privateMode ? [] : rows(queue,'deals',true),
    seenPostKeys: rows('slack-seen-posts.json', 'seenPostKeys'),
    moderation: read(path.join(docs, 'deal-moderation.json')),
  };
}

export async function slackStep({base=root,cloud,token,channel,provenance,probe=false,fetchImpl,wait,now}) {
  const file=path.join(base,state), report=read(file);
  if (!report.privateMode || !report.vault || report.review!=='completed' || !provenance?.runId ||
      report.runProvenance?.runId!==provenance.runId || report.runProvenance?.runAttempt!==provenance.runAttempt)
    throw Error('invalid-slack-handoff');
  const stored=openReview(report.vault,cloud.key,report.lastUpdated);
  const options=reviewInputs(base,true);
  const sent=stored.deals.filter(row=>row.slackReview?.state==='sent');
  const pending=stored.deals.filter(row=>row.slackReview?.state!=='sent');
  // Keep the existing single Slack batch and history/read/write limits.
  // Rotate only the unsent queue. Sent receipts from all pages prevent retries.
  const delivered=await deliverTikTokSlack({...options,knownDeals:[...options.knownDeals,...sent],deals:pending.slice(0,120),
    token,channel,hold:report.slackHold,probe,fetchImpl,wait,now});
  report.slack=delivered.counts;
  report.slackHold=delivered.hold;
  const waiting=pending.slice(120);
  if(waiting.length) {
    report.slack.deferred+=waiting.length;
    if(['idle','completed'].includes(report.slack.status)) report.slack.status='partial';
  }
  report.vault=sealReview({...stored,deals:[...waiting,...delivered.deals,...sent]},cloud.key,report.lastUpdated);
  if(!['idle','ready','completed'].includes(report.slack.status) && report.status==='ok')report.status='degraded';
  write(file,report);
  return report.slack;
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
  const docs=path.join(base,'docs');
  const options={...reviewInputs(base,Boolean(cloud)),now:now || new Date(report.lastUpdated)};
  if(stored)options.previous=stored.deals;
  const reviewed=reviewOfficialPosts(data.posts,options,importTikTokBrowserPosts);
  if(cloud && data.clipDeals) addClipDeals(reviewed,data.clipDeals,options);
  if (cloud) {
    const retained = new Set(reviewed.deals);
    const unconfirmed = stored.deals.filter(deal=>!retained.has(deal) && deal.slackReview?.state!=='sent');
    const deals=[...reviewed.deals,...unconfirmed];
    report.vault = sealReview({deals,queue:data.pending},cloud.key,report.lastUpdated);
    report.privateCandidateCount = deals.length;
    report.staleUnsentCount=unconfirmed.length;
  } else if (reviewed.added.length) {
    write(path.join(docs, queue), { version: 1, source: 'TikTok API', lastUpdated: report.lastUpdated,
      runProvenance: report.runProvenance, totalDeals: reviewed.deals.length, deals: reviewed.deals });
  }
  Object.assign(report, { status: outcome(report), review: 'completed', counts: reviewed.counts,
    newCandidates: reviewed.added.length });
  if(cloud && report.media?.status==='pending')report.media.status='interrupted';
  if(cloud && report.status==='ok' && !['skipped','no-new-media','completed'].includes(report.media?.status))
    report.status='degraded';
  write(file, report);
  return report;
}

async function main() {
  const inputs = takeApiInputs(process.env);
  const cloud = {media:process.env.TIKTOK_ANALYSIS_READY==='true',key:process.env.TIKTOK_API_REVIEW_KEY,seed:process.env.TIKTOK_ORIGINAL_HISTORY,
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
  if(process.argv[2]==='media'){
    const {analyzeTikTokMedia}=await import('./tiktok-official-media.mjs');
    const stats=await mediaStep({temp,analyze:analyzeTikTokMedia});
    console.log('TikTok media summary '+JSON.stringify(stats));
    return;
  }
  if(process.argv[2]==='slack'){
    const token=process.env.SLACK_BOT_TOKEN,channel=process.env.SLACK_CHANNEL_ID;
    delete process.env.SLACK_BOT_TOKEN;
    delete process.env.SLACK_CHANNEL_ID;
    const sent=await slackStep({cloud,token,channel,provenance,probe:process.env.GITHUB_EVENT_NAME==='workflow_dispatch'});
    console.log('TikTok Slack summary '+JSON.stringify(sent));
    if(process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      '\nSlack · '+sent.status+' · '+sent.sent+' zugestellt · '+sent.recovered+' wiedererkannt.\n');
    if(!['idle','completed','ready','paused','partial'].includes(sent.status))process.exitCode=1;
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
