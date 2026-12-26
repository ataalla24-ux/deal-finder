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

export function workerSummary(report, state, runId) {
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
    'video-next','audio-unavailable','carousel-next','unreadable'];
  // Never publish the candidate audit, signed URLs, responses or user text.
  return {version:1,runId,generatedAt:report.generatedAt,finishedAt:report.finishedAt,
    status,graphReads:0,adReads:0,newCandidates:report.newDeals,
    analyzed:media.analyzed,withOcrText:media.withOcrText,modelCalls:media.totalModelCalls,
    visionCalls:media.visionCalls,totalTokens:media.totalTokens,accepted:media.aiAccepted,
    unconfirmedRequests:media.unconfirmedRequests,modelHold:media.modelHold || null,
    admissionHold:media.admissionHold || null,providerPaused:media.providerPaused,
    circuit:media.aiCircuit?.code || null,retryAt:media.aiCircuit?.retryAt || null,
    expired:media.backlogExpired,runtimeDeferred:media.runtimeDeferred,backlogPending:media.backlogPending,
    remaining:Object.fromEntries(keys.map(k=>[k,remaining[k]])),
    tools:Object.fromEntries(['tesseract','ffmpeg','ffprobe'].map(k=>[k,media.tools?.[k]===true])),
    coverageGaps:Object.fromEntries(gapNames.filter(k=>count(media.coverageGaps?.[k]))
      .map(k=>[k,media.coverageGaps[k]]))};
}
