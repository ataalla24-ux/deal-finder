// SENTRY_DISABLED=1 node scripts/replay-instagram-strong-offer.mjs ../snapshots
// Each immediate subdirectory contains docs/ from one revision. Extra scans
// may reconstruct originals, but only a run's own audited requests count.
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildConfig, graphAccountCatalog, normalizeGraphMediaItem} from '../scraper/meta-instagram-deals.js';
import {storedItem, storedContext} from '../scraper/instagram-media-backlog.js';
import {mediaContentKey, mediaContextKey, enrichInstagramGraphMedia} from '../scraper/instagram-media-evidence.js';
import {currentMediaResponse} from '../scraper/instagram-media-identity.js';
import {strongOfferGate} from '../scraper/instagram-strong-offer.js';

const digest = id => createHash('sha256').update(id).digest('hex');
const read = (dir, name) => {
  const path = join(dir, name + '.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
};
const check = ok => { if (!ok) throw Error('Inconsistent archive'); };
const routes = ['review','defer','reject'];

export function replayConfig(now) {
  return {...buildConfig({META_INSTAGRAM_FOOD_SOURCES_ONLY:'1', META_INSTAGRAM_MEDIA_PROCESS_ALL:'1',
    META_INSTAGRAM_MEDIA_LOCAL_REVIEW:'1', META_INSTAGRAM_MEDIA_LLM_ENABLED:'1',
    META_INSTAGRAM_MEDIA_VISION_ENABLED:'1', META_INSTAGRAM_MEDIA_VISION_MAX_IMAGES_PER_POST:'2',
    META_INSTAGRAM_MEDIA_MAX_ASSETS_PER_POST:'4', META_INSTAGRAM_MEDIA_VISION_DETAIL:'low'}, now), scanNow:now};
}

// Keep all source variants until both content AND context are checked.
// A matching caption alone cannot bind an OCR result to a post.
function remember(originals, raw, source) {
  const item = storedItem(raw);
  if (!/^\d+$/.test(item.id || '') || !['IMAGE','VIDEO','REELS','CAROUSEL_ALBUM'].includes(item.media_type)
      || !Number.isFinite(Date.parse(item.timestamp)) || !item.permalink
      || !(item.media_url || item.thumbnail_url || item.children?.data?.length)) return;
  if (source.startsWith('account:') && source.slice(8)!==item.username) return;
  if (!/^(?:account|hashtag):/.test(source)) return;
  const key = mediaContentKey(item);
  if (!originals.has(key)) originals.set(key,new Map());
  const variants = originals.get(key);
  const old = variants.get(source);
  if (old===undefined) variants.set(source,item);
  else if (old && JSON.stringify(old)!==JSON.stringify(item)) variants.set(source,null);
}

function indexArchive(root) {
  const originals = new Map(), accepted = new Set(), runs = new Map(), snapshots = [];
  const targets = new Set(), scans = [];
  for (const folder of readdirSync(root,{withFileTypes:true}).filter(f=>f.isDirectory()).map(f=>f.name).sort()) {
    const dir = join(root,folder,'docs');
    const catalog = existsSync(join(dir,'meta-instagram-scan-state.json'));
    if (catalog) scans.push(dir);
    // Historical collector acceptance is a comparator, never a gate input
    // and never a claim that the offer was published or actually valid.
    for (const post of read(dir,'instagram-graph-post-evidence')?.posts || [])
      if (post.graphAccepted===true) accepted.add(post.mediaId);
    for (const name of ['deals-pending-meta-instagram','deals'])
      for (const deal of read(dir,name)?.deals || [])
        if (deal.id?.startsWith('meta-ig-')) accepted.add(deal.id.slice(8));
    const report = read(dir,'meta-instagram-report');
    if (!report) continue;
    const time = Date.parse(report.generatedAt);
    check(Number.isFinite(time));
    for (const row of report.candidateAudit || [])
      if (row.status==='collector-accepted') accepted.add(row.id);
    const state = read(dir,'meta-instagram-state');
    if (state) {
      check(state.updatedAt===report.generatedAt);
      snapshots.push({dir,time,catalog});
      for (const key of Object.keys(state.acceptedSeenIds || {}))
        if (key.startsWith('meta-ig-')) accepted.add(key.slice(8));
      for (const row of state.mediaBacklog || []) {
        const c = row.context;
        if (c?.sourceType==='account' && c.sourceName==='@'+c.account?.username)
          remember(originals,row.item,'account:'+c.account.username);
      }
    }
    const media = report.sources?.instagramGraph?.mediaEvidence;
    if (!media?.aiCalls && !media?.totalModelCalls) continue;
    const {runId,runAttempt} = report.runProvenance;
    const run = runId+'/'+runAttempt;
    const hashes = new Set(media.audit.aiCallIds);
    const total = media.totalModelCalls ?? media.aiCalls;
    check(runId && runAttempt && media.audit.aiCallIds.length===hashes.size
      && hashes.size===media.aiCalls && total===hashes.size+(media.textScreen?.calls || 0));
    check(Number.isSafeInteger(media.totalTokens) && media.totalTokens>=0);
    for (const [id,proof] of Object.entries(state?.mediaEvidence || {}))
      if (proof.analyzedAt===report.generatedAt && hashes.has(digest(id))) targets.add(id);
    const old = runs.get(run);
    if (old) {
      check(old.time===time && old.total===total && old.tokens===media.totalTokens
        && old.hashes.size===hashes.size && [...hashes].every(k=>old.hashes.has(k)));
      if (old.dir || !state) continue;
    }
    runs.set(run,{time,hashes,total,dir:state ? dir : null,tokens:media.totalTokens});
  }
  // Avoid normalizing the full scan history for each audited request.
  for (const dir of scans) {
    const scan=read(dir,'meta-instagram-scan-state');
    for (const [source,group] of Object.entries(scan?.sources || {}))
      for (const raw of group.rows || [])
        if (targets.has(raw.id)) remember(originals,raw,source);
  }
  return {originals,accepted,snapshots:snapshots.sort((a,b)=>a.time-b.time),
    runs:[...runs.values()].sort((a,b)=>a.time-b.time)};
}

function addContext(contexts, context) {
  const name = context?.account?.username;
  if (!name || context.sourceType!=='account' || context.sourceName!=='@'+name) return;
  const stored = storedContext(context);
  if (!contexts.has(name)) contexts.set(name,new Map());
  contexts.get(name).set(JSON.stringify(stored),stored);
}

// Preserve prior catalog contexts because a queued OCR job can span runs.
// Do not substitute today's watchlist, moderation or candidate history.
function loadContexts({dir,catalog,time},state,contexts) {
  for (const queued of state.mediaBacklog || []) addContext(contexts,queued.context);
  if (!catalog) return;
  const paths = {watchlistPath:join(dir,'instagram-watchlist.json'),
    registryPath:join(dir,'instagram-merchant-registry.json'),candidatePaths:[]};
  if (!existsSync(paths.watchlistPath) || !existsSync(paths.registryPath)) return;
  const {loadedAccounts} = graphAccountCatalog(replayConfig(new Date(time)),paths,state);
  for (const account of loadedAccounts)
    addContext(contexts,{sourceType:'account',sourceName:'@'+account.username,account});
}

function matchedEntry(variants,id,proof,config,contexts) {
  let match;
  for (const [source,item] of variants || []) {
    if (!item || item.id!==id || Date.parse(item.timestamp)>+config.scanNow) continue;
    const candidates = source.startsWith('hashtag:')
      ? [{sourceType:'hashtag',sourceName:'#'+source.slice(8),account:null}]
      : contexts.get(item.username)?.values() || [];
    for (const context of candidates) {
      const entry = {item,context};
      if (mediaContextKey(entry,config)!==proof.contextKey) continue;
      if (match && JSON.stringify(match.item)!==JSON.stringify(item)) return;
      match = entry;
    }
  }
  return match;
}

// Deliberate allowlist. No paid answer, review reason, interpretation,
// nested panel verdicts, decision hash or approval data reaches the gate.
function inputs(proof) {
  const {analyzedAt,ocrAnalyzedAt,contentKey,contextKey,ocrText,imageCount,videoFrameCount,
    assetCount,availableAssetCount,errors,warnings,truncatedText,partialOriginal,speech,
    visionImageCount,downloadAttempts,downloadRetries,mediaIdentity:{digest,ocr}} = proof;
  return {analyzedAt,ocrAnalyzedAt,contentKey,contextKey,ocrText,imageCount,videoFrameCount,
    assetCount,availableAssetCount,errors,warnings,truncatedText,partialOriginal,speech,
    visionImageCount,downloadAttempts,downloadRetries,mediaIdentity:{digest,ocr}};
}

function counts() {
  return {calls:0,aiPositive:0,knownOffers:0,inputTokens:0,outputTokens:0,tokens:0,
    posts:new Set(),positivePosts:new Set(),knownPosts:new Set()};
}
function add(group,id,ai,known) {
  group.calls++;
  group.posts.add(id);
  if (ai.isDeal) {group.aiPositive++; group.positivePosts.add(id);}
  if (known) {group.knownOffers++; group.knownPosts.add(id);}
  group.inputTokens+=ai.usage.inputTokens;
  group.outputTokens+=ai.usage.outputTokens;
  group.tokens+=ai.usage.totalTokens;
}
function summarize({posts,positivePosts,knownPosts,...rest}) {
  return {...rest,uniquePosts:posts.size,uniqueAiPositive:positivePosts.size,uniqueKnownOffers:knownPosts.size};
}
function summaryMap(groups) {
  return Object.fromEntries([...groups.entries()].map(([key,group])=>[key,summarize(group)]));
}
function bucket(groups,key) {
  if (!groups.has(key)) groups.set(key,counts());
  return groups.get(key);
}

export function replayArchive(root,onMatch) {
  const archive = indexArchive(root);
  const contexts = new Map(), seen = new Set(), byDay = {}, byReason = new Map(), byMedia = new Map();
  const byRoute = new Map(routes.map(route=>[route,counts()]));
  const total = {runs:archive.runs.length,modelCalls:0,auditedMediaCalls:0,textScreenCalls:0,reportedMediaTokens:0,
    sameRunReceipts:0,verifiedResponses:0,verifiedAiPositive:0};
  const matched = counts();
  let index=0;
  for (const run of archive.runs) {
    const now = new Date(run.time), config = replayConfig(now);
    let state;
    while (archive.snapshots[index]?.time<=run.time) {
      const snapshot = archive.snapshots[index++];
      const record = read(snapshot.dir,'meta-instagram-state');
      loadContexts(snapshot,record,contexts);
      if (snapshot.dir===run.dir) state=record;
    }
    if (!state && run.dir) state=read(run.dir,'meta-instagram-state');
    const day = byDay[now.toISOString().slice(0,10)] ??= {modelCalls:0,review:0,defer:0,reject:0};
    day.modelCalls+=run.total;
    total.modelCalls+=run.total;
    total.auditedMediaCalls+=run.hashes.size;
    total.textScreenCalls+=run.total-run.hashes.size;
    total.reportedMediaTokens+=run.tokens;
    for (const [id,proof] of Object.entries(state?.mediaEvidence || {})) {
      if (proof.analyzedAt!==now.toISOString() || !run.hashes.has(digest(id))) continue;
      total.sameRunReceipts++;
      const usage=proof.ai?.usage;
      if (typeof proof.ai?.isDeal!=='boolean' || !currentMediaResponse(proof,now)
          || ![usage?.inputTokens,usage?.outputTokens,usage?.totalTokens].every(n=>Number.isSafeInteger(n) && n>0)
          || usage.totalTokens!==usage.inputTokens+usage.outputTokens) continue;
      // The exact receipt can survive across snapshots. Never present it
      // as fresh work twice or count a cache entry as a model request.
      if (seen.has(proof.mediaIdentity.decision)) continue;
      seen.add(proof.mediaIdentity.decision);
      total.verifiedResponses++;
      if (proof.ai.isDeal) total.verifiedAiPositive++;
      const entry=matchedEntry(archive.originals.get(proof.contentKey),id,proof,config,contexts);
      if (!entry || proof.panels || proof.segments) continue;
      const {route,reason}=strongOfferGate(entry,inputs(proof),{now,config});
      check(routes.includes(route) && typeof reason==='string' && /^[a-z][a-z0-9_-]{0,80}$/i.test(reason));
      const known=archive.accepted.has(id);
      onMatch?.({entry,evidence:inputs(proof),answer:proof.ai,now,config,known});
      day[route]++;
      for (const group of [matched,byRoute.get(route),bucket(byReason,route+'/'+reason),bucket(byMedia,entry.item.media_type)])
        add(group,id,proof.ai,known);
    }
  }
  check(total.runs>0 && matched.calls>0 && matched.calls<=total.auditedMediaCalls
    && matched.tokens<=total.reportedMediaTokens && Object.values(byDay).reduce((n,d)=>n+d.review+d.defer+d.reject,0)===matched.calls);
  return {timeZone:'UTC',total,matched:summarize(matched),unmatchedMediaCalls:total.auditedMediaCalls-matched.calls,
    // These archived receipts contain token counts only, no billed amount.
    actualCostUsd:null,byRoute:summaryMap(byRoute),byReason:summaryMap(byReason),byMedia:summaryMap(byMedia),byDay};
}

// Exercise the real scheduling code in both modes. Model answers are
// returned only inside the mock classifier. The stored count of vision
// inputs stands in for their bytes. This never repeats image extraction,
// Graph requests, private receipt checks, or an external POST.
async function replayWorker(rows) {
  const result={checked:rows.length,before:0,after:0,existingSkips:0,deferred:0,rejected:0,
    deferredTokens:0,rejectedTokens:0,rejectedAiPositive:0,rejectedKnown:0};
  const offline=()=>{throw Error('Network disabled');};
  for (const {entry,evidence,answer,now,config,known} of rows) {
    const run=async enabled=>{
      let calls=0;
      const cfg={...config,mediaStrongOffer:enabled,openAiApiKey:'offline'};
      const {report,backlog}=await enrichInstagramGraphMedia([structuredClone(entry)],cfg,now,{
        tools:{tesseract:true,ffmpeg:true,ffprobe:true},prioritizeOffers:true,
        mediaFetchImpl:offline,openAiFetchImpl:offline,execFileImpl:offline,
        analyzeItem:async()=>({...structuredClone(evidence),
          visionImages:Array(evidence.visionImageCount || 0).fill('data:image/jpeg;base64,AQID')}),
        classifyOcr:async()=>{calls++;return structuredClone(answer);},
        evidenceReason:(e,proof)=>normalizeGraphMediaItem({...e.item,_mediaEvidence:proof},e.context,cfg,now).rejection,
      });
      check(calls===report.totalModelCalls && calls<=1 && !report.aiCircuit);
      return {calls,stats:report.strongOffer,backlog};
    };
    const before=await run(false), after=await run(true);
    check(after.calls<=before.calls);
    result.before+=before.calls;
    result.after+=after.calls;
    if (!before.calls) { result.existingSkips++; continue; }
    if (after.calls) continue;
    check(after.stats.defer+after.stats.reject===1);
    if (after.stats.defer) {
      check(after.backlog.length===1);
      result.deferred++;
      result.deferredTokens+=answer.usage.totalTokens;
    } else {
      result.rejected++;
      result.rejectedTokens+=answer.usage.totalTokens;
      if (answer.isDeal) result.rejectedAiPositive++;
      if (known) result.rejectedKnown++;
    }
  }
  check(result.before-result.after===result.deferred+result.rejected);
  return result;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  globalThis.fetch=()=>{throw Error('Offline replay');};
  try {
    const rows=[];
    const result=replayArchive(resolve(process.argv[2]),row=>rows.push(row));
    result.worker=await replayWorker(rows);
    console.log(JSON.stringify(result,null,2));
    if (result.worker.rejectedKnown || result.worker.rejectedAiPositive) process.exitCode=1;
  } catch {
    console.error('Supply a local archive with consistent Instagram reports, states and scan snapshots.');
    process.exitCode=1;
  }
}
