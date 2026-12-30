import { createHash } from 'node:crypto';
import { mediaReviewGap } from './instagram-media-evidence.js';

// Queued workflows can still carry the previous YAML when they check out
// fresh main. A normal production collector always delegates classification.
export function delegateMedia(env,config,backlogOnly) {
  const production=env.GITHUB_ACTIONS==='true' &&
    env.GITHUB_WORKFLOW_REF==='ataalla24-ux/deal-finder/.github/workflows/meta-instagram-deals.yml@refs/heads/main';
  return !backlogOnly && config.mediaProcessAll===true
    && (env.META_INSTAGRAM_DEFER_REVIEW==='1' || production);
}

// Only these fields belong to the media processor. In particular it cannot
// move a Graph cursor, renew a source observation or claim a fresh account.
export function mediaState(previous, next) {
  const state={...previous};
  for(const name of ['mediaBacklog','mediaEvidence','mediaLlmUsage','intakePublicationSafety'])
    if(Object.hasOwn(next,name)) state[name]=next[name];
  return state;
}

// This is a rolling 24-hour snapshot of the *active* media backlog at the
// run's generatedAt. It is not a sum of past runs or of archived versions.
// The encrypted replay may still contain thousands of age-window records.
const coverageFields = [
  'opening','retained','added','open','exited','agedOut','agedOutNeverAttempted',
  'reviewedExits','savedLocalExits','reusedExits','unverifiedExits','expiredOutsideOpening',
  'over24Hours','oldestOpenHours','unknownAge','neverAttempted','lastAttemptOver24Hours',
  'attemptedWithin24Hours','unknownAttempt','overdue','missingOriginal','missingEvidence',
  'awaitingModel','mediaRetry','otherOpen','freshDecisions','reusedDecisions','unconfirmedRequests',
];
const reelFields = [
  'previewed','filtered','savedFiltered','sampled','sampleWithFrames','sampleCandidates',
  'priority','signals','missingPreview','previewFailed','selected',
];
const unavailable = () => ({version:1,available:0});
const hour = 3600000;
const time = (value, at) => {
  const parsed = typeof value==='string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
  return parsed > 0 && parsed <= at ? parsed : NaN;
};
const mediaId = entry => String(entry?.item?.id ?? '').trim();
const digest = id => createHash('sha256').update(id).digest('hex');
function indexQueue(entries) {
  const indexed = new Map();
  for(const entry of entries){
    const id=mediaId(entry);
    if(!/^\d+$/.test(id) || indexed.has(id)) return null;
    indexed.set(id,entry);
  }
  return indexed;
}

// Empty compatibility timestamps can coexist with a saved image review.
// A deferred OCR hint alone or an invalid clock cannot prove an attempt.
function attempt(entry, evidence, at) {
  const stamp=entry.mediaLastAttemptAt;
  const recorded=time(stamp,at);
  if(Number.isFinite(recorded)) return recorded;
  if(stamp || evidence?.awaitingVerification) return NaN;
  if(evidence?.imageCount>0 || evidence?.videoFrameCount>0 || evidence?.visionImageCount>0)
    return time(evidence.analyzedAt,at);
  return stamp==='' && !entry.mediaRetry && !evidence ? 0 : NaN;
}

function auditSets(stats) {
  const audit=stats?.audit;
  if(!audit) return null;
  const reels=stats.reelPrefilter;
  if(reels!==undefined) {
    if(!reels || !reelFields.every(k=>Number.isSafeInteger(reels[k]) && reels[k]>=0)
      || reels.savedFiltered>reels.filtered || reels.sampleWithFrames>reels.sampled
      || reels.sampleCandidates>reels.sampleWithFrames
      || reels.selected!==reels.sampled+reels.priority+reels.signals+reels.missingPreview+reels.previewFailed
      || reels.previewed<reels.filtered+reels.sampled+reels.priority+reels.signals) return null;
  } else if(audit.reelFilteredIds!==undefined
    && (!Array.isArray(audit.reelFilteredIds) || audit.reelFilteredIds.length)) return null;
  const sets={};
  for (const [key,expected] of [
    ['expiredIds',stats.backlogExpired],['analyzedIds',stats.analyzed],
    ['aiCallIds',stats.aiCalls],['localReviewIds',stats.localReview?.closed],
    ['contentReusedIds',stats.contentReused],
    ...(reels ? [['reelFilteredIds',reels.filtered]] : []),
  ]) {
    const ids=audit[key];
    if(!Array.isArray(ids) || ids.length!==expected
      || ids.some(id=>typeof id!=='string' || !/^[a-f0-9]{64}$/.test(id))) return null;
    sets[key]=new Set(ids);
  }
  if(reels) {
    if(sets.reelFilteredIds.size!==reels.filtered) return null;
    let saved=0;
    for(const key of sets.reelFilteredIds) {
      if(sets.localReviewIds.has(key) || sets.aiCallIds.has(key)
        || sets.contentReusedIds.has(key) || sets.expiredIds.has(key)) return null;
      if(!sets.analyzedIds.has(key)) saved++;
    }
    if(saved!==reels.savedFiltered) return null;
  }
  return sets;
}

// Use the very same proof gate as the classifier. A successful fetch, a
// text hint, a charge or the disappearance of a row is never a verdict.
export function instagramMediaCoverage({ previous, media, report, activeBacklog, config }) {
  const at=Date.parse(report?.generatedAt), stats=media?.report, sets=auditSets(stats);
  if(!Number.isFinite(at) || !Array.isArray(previous?.mediaBacklog) || !Array.isArray(media?.backlog)
    || !Array.isArray(media?.entries) || !Array.isArray(activeBacklog) || !sets
    || !Number.isFinite(config?.mediaLlmMinConfidence) || report.discoveryWork?.publicationFailed)
    return unavailable();
  const before=indexQueue(previous.mediaBacklog), after=indexQueue(media.backlog);
  if(!before || !after || after.size!==stats.backlogPending) return unavailable();
  const c=Object.fromEntries(coverageFields.map(k=>[k,0]));
  c.opening=before.size;
  c.open=after.size;
  c.unconfirmedRequests=stats.unconfirmedRequests;
  c.reusedDecisions=sets.contentReusedIds.size;
  const cutoff=at-24*hour, replay=new Map(activeBacklog.map(row=>[mediaId(row),row]));
  const fresh=new Set(), reused=new Set(), filtered=new Set();
  for(const entry of media.entries){
    const id=mediaId(entry), e=entry?.item?._mediaEvidence;
    if(!id || after.has(id) || !e
      || e.aiPending || e.aiError || e.aiFailure || e.reviewGap || e.awaitingVerification
      || e.retryableFailure || e.mediaRetryAt || e.partialOriginal || e.errors?.length || e.warnings?.length) continue;
    const key=digest(id);
    // A thumbnail can be freshly read or retained from a previous run.
    // Neither counts as a model verdict or as complete video coverage.
    if(sets.reelFilteredIds?.has(key)) {
      if(e.reelFiltered===true && ['VIDEO','REELS'].includes(entry.item.media_type)
        && !e.ai && !e.localDecision && !e.truncatedText && e.imageCount===1 && e.videoFrameCount===0) filtered.add(key);
      continue;
    }
    if(!sets.analyzedIds.has(key) || sets.expiredIds.has(key)) continue;
    // Replayed decisions retain their original time. Only this run's
    // verified reuse receipt may account for the older decision.
    const isReuse=sets.contentReusedIds.has(key);
    if(isReuse ? !(time(e.analyzedAt,at)>=cutoff) : e.analyzedAt!==report.generatedAt) continue;
    if(!isReuse && e.localDecision && sets.localReviewIds.has(key)) fresh.add(id);
    else if(typeof e.ai?.isDeal==='boolean') {
      try {
        if(mediaReviewGap(entry.item,e,config)) continue;
      } catch { continue; } // Malformed legacy evidence is not a review.
      if(isReuse) reused.add(id);
      else if(sets.aiCallIds.has(key)) fresh.add(id);
    }
  }
  if(sets.reelFilteredIds) {
    if(filtered.size!==sets.reelFilteredIds.size) return unavailable();
    c.prefilterExits=0;
  }
  c.freshDecisions=fresh.size;
  // A verified, pre-existing OCR result can settle a complete photo before
  // the download loop. It has a local decision but no new media attempt.
  const savedLocal=new Set([...sets.localReviewIds].filter(key=>!sets.analyzedIds.has(key)));
  if(savedLocal.size!==stats.localReview?.closedBeforeOcr) return unavailable();
  for(const [id,entry] of before){
    if(after.has(id)){c.retained++;continue;}
    if(sets.expiredIds.has(digest(id))){
      c.agedOut++;
      const old=previous.mediaEvidence?.[id];
      if(attempt(entry,old,at)===0 && attempt(replay.get(id)||entry,old,at)===0)
        c.agedOutNeverAttempted++;
    } else if(filtered.has(digest(id))) c.prefilterExits++;
    else if(reused.has(id)) c.reusedExits++;
    else if(fresh.has(id)) c.reviewedExits++;
    else if(savedLocal.has(digest(id))) c.savedLocalExits++;
    else c.unverifiedExits++;
  }
  c.exited=c.opening-c.retained;
  c.added=c.open-c.retained;
  c.expiredOutsideOpening=sets.expiredIds.size-c.agedOut;
  for(const [id,entry] of after){
    const saved=media.cache?.[id];
    const queued=time(entry.mediaQueuedAt,at), last=attempt(entry,saved,at);
    if(!Number.isFinite(queued)) c.unknownAge++;
    else {
      c.oldestOpenHours=Math.max(c.oldestOpenHours,Math.floor((at-queued)/hour));
      if(queued<=cutoff) {
        c.over24Hours++;
        if(!(last>cutoff)) c.overdue++;
      }
    }
    if(!Number.isFinite(last)) c.unknownAttempt++;
    else if(!last) c.neverAttempted++;
    else if(last<=cutoff) c.lastAttemptOver24Hours++;
    else c.attemptedWithin24Hours++;
    if(['missing-original','partial-original','carousel-incomplete'].includes(saved?.reviewGap)) c.missingOriginal++;
    else if(saved?.reviewGap || saved?.awaitingVerification || saved?.aiFailure?.needsReceipt) c.missingEvidence++;
    else if(entry.mediaRetry || saved?.retryableFailure) c.mediaRetry++;
    else if(saved?.aiPending || saved?.aiError) c.awaitingModel++;
    else c.otherOpen++;
  }
  return publicCoverage({version:1,available:1,...c},stats,sets);
}

function publicCoverage(c, media, sets) {
  const fields=sets?.reelFilteredIds ? [...coverageFields,'prefilterExits'] : coverageFields;
  const previewReads=sets?.reelFilteredIds ? media.reelPrefilter.filtered-media.reelPrefilter.savedFiltered : 0;
  if(!sets || c?.version!==1 || c.available!==1 || !fields.every(k=>Number.isSafeInteger(c[k]) && c[k]>=0)
    || c.open!==media.backlogPending || c.unconfirmedRequests!==media.unconfirmedRequests
    || c.opening!==c.retained+c.exited || c.open!==c.retained+c.added
    || c.exited!==c.agedOut+c.reviewedExits+c.savedLocalExits+c.reusedExits+c.unverifiedExits
      +(sets.reelFilteredIds ? c.prefilterExits : 0)
    || (sets.reelFilteredIds && c.prefilterExits>sets.reelFilteredIds.size)
    || c.savedLocalExits>media.localReview.closedBeforeOcr
    || c.agedOutNeverAttempted>c.agedOut || c.agedOut+c.expiredOutsideOpening!==sets.expiredIds.size
    || c.reviewedExits>c.freshDecisions || c.freshDecisions>sets.analyzedIds.size-previewReads
    || c.reusedExits>c.reusedDecisions || c.reusedDecisions!==sets.contentReusedIds.size
    || c.overdue>c.over24Hours || c.over24Hours+c.unknownAge>c.open
    || c.open!==c.neverAttempted+c.lastAttemptOver24Hours+c.attemptedWithin24Hours+c.unknownAttempt
    || c.open!==c.missingOriginal+c.missingEvidence+c.awaitingModel+c.mediaRetry+c.otherOpen)
    return unavailable();
  return {version:1,available:1,...Object.fromEntries(fields.map(k=>[k,c[k]]))};
}

// Include only completed worker reports. Count transfers, not unique posts;
// a replay of the same GitHub run must not add its downloads a second time.
export function mediaDownloadsToday(previous,finishedAt,runId,downloads) {
  if(!Number.isSafeInteger(downloads)||downloads<0||!Number.isFinite(Date.parse(finishedAt)))return;
  const zone=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'});
  const day=zone.format(new Date(finishedAt));
  const old=previous?.originalsToday;
  if(previous?.version===1 && Number.isFinite(Date.parse(previous.finishedAt))
    && zone.format(new Date(previous.finishedAt))===day && old?.day===day
    && Number.isSafeInteger(old.workerRuns)&&old.workerRuns>0&&Number.isSafeInteger(old.originalDownloads)
    &&old.originalDownloads>=0&&Date.parse(previous.finishedAt)<=Date.parse(finishedAt)){
    const again=previous.runId===runId;
    const total=old.originalDownloads+(again?0:downloads);
    if(!Number.isSafeInteger(total)||old.workerRuns>=Number.MAX_SAFE_INTEGER)return;
    return {day,workerRuns:old.workerRuns+(again?0:1),originalDownloads:total};
  }
  return {day,workerRuns:1,originalDownloads:downloads};
}
// Keep only the timestamps needed by automatic admission. Repeated
// selections must neither advance the full-review clock nor erase it.
function lastFullReview(previous, generatedAt) {
  const full=previous?.targetedReview===true ? previous.lastFullReview : previous;
  const start=Date.parse(full?.generatedAt),end=Date.parse(full?.finishedAt);
  if (!(start<=end && end<=Date.parse(generatedAt))) return null;
  return {generatedAt:new Date(start).toISOString(),finishedAt:new Date(end).toISOString()};
}

export function workerSummary(report, state, runId, previous) {
  const graph=report?.sources?.instagramGraph;
  const media=graph?.mediaEvidence;
  const remaining=media?.localReview?.remaining;
  const count=n=>Number.isSafeInteger(n)&&n>=0;
  const keys=['awaitingModel','mediaRetry','unattempted','recheck','incomplete'];
  if(!/^\d+$/.test(runId||'') || report?.runProvenance?.runId!==runId
    || !report.mediaWorker || report.backlogOnly!==true || report.replayMode!=='stored-originals'
    || !report.discoveryWork || report.configured?.adLibrary!==false
    || graph?.fetched!==0 || graph.requestBudget?.requests!==0 || report.sources.adLibrary?.fetched!==0
    || report.freshPostsFetched!==0 || media?.evaluationProfile!=='instagram-evaluation'
    || ![media.totalModelCalls,media.visionCalls,media.analyzed,media.withOcrText,media.backlogPending,
      media.backlogExpired,media.runtimeDeferred,media.unconfirmedRequests,media.totalTokens].every(count)
    || media.visionCalls>media.totalModelCalls || !keys.every(k=>count(remaining?.[k]))
    || keys.reduce((n,k)=>n+remaining[k],0)!==media.backlogPending
    || !Array.isArray(state?.mediaBacklog) || state.mediaBacklog.length!==media.backlogPending
    || new Set(state.mediaBacklog.map(e=>e.item.id)).size!==media.backlogPending
    || !Number.isFinite(Date.parse(report.generatedAt)) || !(Date.parse(report.finishedAt)>=Date.parse(report.generatedAt)))
    throw Error('Invalid Instagram media worker result');
  // The replay deliberately marks the Graph request budget as stopped.
  // Report only the health of the media work and any unfinished queue.
  const status=media.status!=='ok' || media.ocrAvailable===false || media.providerPaused || media.modelHold || media.aiCircuit
    || media.unconfirmedRequests ? 'degraded' : media.backlogPending ? 'partial' : 'ok';
  const gapNames=['uncertain-model','partial-original','carousel-incomplete','missing-original',
    'video-or-audio-unsampled','carousel-visual-coverage','truncated-text','visual-coverage',
    'video-next','audio-unavailable','carousel-next','unreadable','local-recheck'];
  const sets=auditSets(media);
  const dailyCoverage=publicCoverage(media.dailyCoverage,media,sets);
  // Never publish the candidate audit, signed URLs, responses or user text.
  const originalsToday=mediaDownloadsToday(previous,report.finishedAt,runId,media.originalDownloads);
  return {version:1,runId,generatedAt:report.generatedAt,finishedAt:report.finishedAt,
    ...(originalsToday&&{originalsToday}),
    ...(report.targetedReview===true && {targetedReview:true,lastFullReview:lastFullReview(previous,report.generatedAt)}),
    status,graphReads:0,adReads:0,newCandidates:report.newDeals,
    analyzed:media.analyzed,withOcrText:media.withOcrText,modelCalls:media.totalModelCalls,
    visionCalls:media.visionCalls,totalTokens:media.totalTokens,accepted:media.aiAccepted,
    unconfirmedRequests:media.unconfirmedRequests,modelHold:media.modelHold || null,
    admissionHold:media.admissionHold || null,providerPaused:media.providerPaused,
    circuit:media.aiCircuit?.code || null,retryAt:media.aiCircuit?.retryAt || null,
    expired:media.backlogExpired,runtimeDeferred:media.runtimeDeferred,backlogPending:media.backlogPending,
    remaining:Object.fromEntries(keys.map(k=>[k,remaining[k]])),
    ...(sets && {contentReused:media.contentReused}),
    ...(dailyCoverage.available && count(media.reusedOpenPreviews)
      && media.reusedOpenPreviews<=Math.min(dailyCoverage.missingOriginal,media.analyzed)
      && {reusedOpenPreviews:media.reusedOpenPreviews}),
    dailyCoverage,
    ...(dailyCoverage.available && sets?.reelFilteredIds && {
      reelPrefilter:Object.fromEntries(reelFields.map(k=>[k,media.reelPrefilter[k]])),
    }),
    ...(media.strongOffer && ['review','reject','defer'].every(k=>count(media.strongOffer[k]))
      && {strongOffer:{review:media.strongOffer.review,reject:media.strongOffer.reject,defer:media.strongOffer.defer}}),
    tools:Object.fromEntries(['tesseract','ffmpeg','ffprobe'].map(k=>[k,media.tools?.[k]===true])),
    coverageGaps:Object.fromEntries(gapNames.filter(k=>count(media.coverageGaps?.[k]))
      .map(k=>[k,media.coverageGaps[k]]))};
}
