// Private discovery state only. The caller supplies the authenticated store.
// A durable observation, an interpretation, and a delivery receipt are three
// different things. No queue entry is a publication decision.
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { discoveryCandidateHash, discoveryDeliveryReceipt } from './discovery-work-handoff.js';
import { discoveryContentHash, discoveryReceiptKey } from './discovery-work-state.js';
import { archiveCut, archivedVersion, isArchived, needsSettlement } from './discovery-archive.js';
import {mediaReviewGap} from './instagram-media-evidence.js';
import { storedItem, storedContext } from './instagram-media-backlog.js';
import { absentMedia, awaitingVienna } from './instagram-work-routing.js';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const keyOf = row => discoveryReceiptKey(row.key,row.version);
const source = 'meta-instagram';
const id = entry => String(entry?.item?.id || '');
const inactiveMedia = new Set(['age-window-unreviewed','version-changed','metadata-missing','historical-current-proof-required']);
const snapshot = entry => ({
  item: storedItem(entry.item), context: storedContext(entry.context),
  ...(entry.mediaQueuedAt && { mediaQueuedAt:entry.mediaQueuedAt }),
  ...(entry.mediaLastAttemptAt && { mediaLastAttemptAt:entry.mediaLastAttemptAt }),
  ...(entry.mediaRetry && { mediaRetry:entry.mediaRetry }),
});

// Renewable signatures do not define new campaign versions. The actual
// media cache still requires exact source keys or verified original bytes.
function revision(item) {
  const path = url => url ? new URL(url).pathname : null;
  return [item.id, item.timestamp, item.permalink, item.username, item.caption, item.media_type,
    path(item.media_url), path(item.thumbnail_url), item.children?.data.map(revision)];
}
function identity(entry) {
  const item = storedItem(entry.item);
  const version = digest(revision(item));
  return { key:digest(['instagram',item.id || item.permalink || version]), version };
}
export function historicalGraphRecord(entry) {
  return {...identity(entry),...snapshot(entry)};
}
// This is an inventory of held requests, not a way to release a hold.
// Even a local response needs the normal model and media validation.
// In particular, delivery receipts or billing events are not model replies.
export function inspectModelReceipts(state, rows=state?.queue) {
  if (state?.source!==source || !Array.isArray(state.queue) || !Array.isArray(rows))
    throw Error('Invalid Instagram receipt inventory');
  const pending=new Set(state.receiptPending || []);
  const flight=state.inFlight && keyOf(state.inFlight);
  const handedOff=new Set((state.outbox || []).map(keyOf));
  const stats={total:0,mismatch:0,conflicting:0,ambiguous:0,interrupted:0,localResponse:0,missing:0};
  const owned=new Set(state.queue);
  for (const row of rows) {
    const key=keyOf(row);
    if (row.kind==='ad' || !(pending.has(key) || key===flight || row.evidence?.aiFailure?.needsReceipt
        || ['submitted','uncertain'].includes(row.model?.status)
        || ['model-receipt-pending','model-submitted'].includes(row.reason))) continue;
    stats.total++;
    if (!owned.has(row) || !row.item?.id || keyOf(identity(row))!==key
        || (row.model?.version && row.model.version!==row.version)) { stats.mismatch++;continue; }
    const local=row.evidence?.ai || row.model?.response;
    const uncertain=row.evidence?.aiFailure?.needsReceipt || row.model?.status==='uncertain';
    if (handedOff.has(key) || state.decisions?.[key] || state.receipts?.[key]
        || row.retainedCandidate || row.revisedCandidate || (local && (uncertain || key===flight)))
      stats.conflicting++;
    else if (uncertain) stats.ambiguous++;
    else if (local) stats.localResponse++;
    else if (key===flight || row.reason==='model-submitted' || row.model?.status==='submitted') stats.interrupted++;
    else stats.missing++;
  }
  return stats;
}
function adIdentity(raw) {
  const item = Object.fromEntries(['id','page_id','page_name','ad_creation_time','ad_delivery_start_time',
    'ad_delivery_stop_time','publisher_platforms','target_locations','ad_creative_bodies','ad_creative_link_titles',
    'ad_creative_link_descriptions','ad_creative_link_captions'].filter(k=>raw?.[k]!=null).map(k=>[k,raw[k]]));
  item.hadSnapshot = /^https?:\/\//i.test(String(raw?.ad_snapshot_url || ''));
  const version = discoveryContentHash(item);
  return {item,version};
}

// Meta sometimes sends many near-identical, very large creative variants.
// Keep the full revision and its existing identity. Never persist raw Graph
// responses (the snapshot URL can include a credential). Compress only the
// already allowlisted bodies, inside the ordinary authenticated record.
const maxAdBodyBytes = 8 * 1024 * 1024;
function compactAd(row) {
  if (row.kind !== 'ad' || !Array.isArray(row.item?.ad_creative_bodies)) return row;
  const {ad_creative_bodies:bodies,...item} = row.item;
  const json = JSON.stringify(bodies), bytes = Buffer.byteLength(json);
  if (bytes < 4096 || bytes > maxAdBodyBytes) return row;
  const data = gzipSync(json,{level:1}).toString('base64');
  if (data.length + 128 >= bytes) return row;
  if (item.creativeArchive || discoveryContentHash(row.item) !== row.version)
    throw new Error('Invalid Instagram ad revision');
  return {...row,item:{...item,creativeArchive:{codec:'gzip-json-v1',bytes,data}}};
}

export function originalAdItem(row) {
  if (!row.item?.creativeArchive) return row.item;
  const {creativeArchive:{codec,bytes,data},...item} = row.item;
  if (row.kind !== 'ad' || codec !== 'gzip-json-v1' || !Number.isSafeInteger(bytes)
      || bytes < 4096 || bytes > maxAdBodyBytes || typeof data !== 'string'
      || data.length >= bytes || Object.hasOwn(item,'ad_creative_bodies'))
    throw new Error('Invalid Instagram creative archive');
  const packed = Buffer.from(data,'base64');
  if (packed.toString('base64') !== data) throw new Error('Invalid Instagram creative encoding');
  const raw = gunzipSync(packed,{maxOutputLength:bytes});
  if (raw.length !== bytes) throw new Error('Invalid Instagram creative size');
  item.ad_creative_bodies = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  if (!Array.isArray(item.ad_creative_bodies) || discoveryContentHash(item) !== row.version)
    throw new Error('Invalid Instagram ad revision');
  return item;
}
function delivered(row, receipts) {
  const receipt = receipts?.[keyOf(row)];
  return receipt?.key === row.key && receipt.version === row.version
    && ['slack-delivered','review-delivered'].includes(receipt.stage)
    && Number.isFinite(Date.parse(receipt.at)) && (!row.deal || receipt.candidateHash === discoveryCandidateHash(row.deal));
}
export function graphDiscoveryRecords(payload) {
  const records = new Map();
  for (const row of [...Object.values(payload?.decisions || {}), ...(payload?.outbox || []), ...(payload?.queue || [])]) {
    const {key,version,firstSeenAt,lastSeenAt,reviewedAt,status,reason} = row;
    const terminal = status === 'candidate' && delivered(row, payload.receipts);
    records.set(keyOf(row), {key,version,firstSeenAt,lastSeenAt,reviewedAt,
      status: terminal ? 'handed-off' : status, reason: terminal ? 'delivered' : reason});
  }
  for (const receipt of Object.values(payload?.receipts || {})) {
    if (!delivered(receipt,payload.receipts) || records.has(keyOf(receipt))) continue;
    const {key,version,at,firstSeenAt} = receipt;
    records.set(keyOf(receipt),{key,version,firstSeenAt,lastSeenAt:at,status:'handed-off',reason:'delivered'});
  }
  return [...records.values()];
}

const closedReasons = new Set(['non-vienna-location','self-syndicated-deal','source-owner-mismatch',
  'expired','non-public-offer','vorteilsclub']);
const ambiguousReasons = new Set(['missing-text','general-recommendation','no-concrete-offer',
  'missing-vienna-evidence','media-ai-required-for-ocr-offer','media-ai-required-for-combined-offer']);

// Only explicit exclusions already made by the collector are final here.
// Missing location, a weak benefit and an absent image remain open. Neither
// a late arrival nor the media age cutoff is a negative review.
const captionExclusions = new Set(['alcohol-offer','business-lead-generation','excluded-promotion-type',
  'negated-offer','non-offer-content','non-original-repost','offer-expired','paid-upsell-without-saving',
  'regular-priced-activity','vienna-vorteilsclub']);
const adExclusions = new Set([...captionExclusions,'non-food-ad','employment-only-food-benefit',
  'no-consumer-food-benefit']);

function completeCreative(item) {
  const parts=['ad_creative_bodies','ad_creative_link_titles','ad_creative_link_descriptions','ad_creative_link_captions'];
  return /^\d+$/.test(item?.id) && Array.isArray(item.publisher_platforms)
    && item.publisher_platforms.some(p=>['instagram','facebook'].includes(String(p).toLowerCase()))
    && parts.every(k=>item[k]==null || (Array.isArray(item[k])
      && item[k].every(text=>typeof text==='string' && text.length<=1800)))
    && parts.slice(0,2).some(k=>item[k]?.some(text=>text.trim()))
    && parts.flatMap(k=>item[k]||[]).join('\n').length<=6000;
}

export function createGraphCheckpoint({ previous, now, save, owner, onSaved, config={mediaLlmMinConfidence:0.82},
  archive={archivedVersion,isArchived} }) {
  if (previous != null && (previous.version !== 1 || previous.source !== source
      || !Array.isArray(previous.queue) || !Array.isArray(previous.outbox)
      || !previous.receipts || Array.isArray(previous.receipts) || typeof previous.receipts !== 'object'))
    throw new Error('Invalid Instagram discovery checkpoint');
  const at = now.toISOString();
  const index = list => {
    const rows = new Map();
    for (const row of list || []) {
      if (!/^[a-f0-9]{64}$/.test(row?.key) || !/^[a-f0-9]{64}$/.test(row?.version)
        || !Number.isFinite(Date.parse(row.firstSeenAt)) || rows.has(keyOf(row)))
        throw new Error('Invalid Instagram discovery version');
      rows.set(keyOf(row),row);
    }
    return rows;
  };
  const queue = index(previous?.queue?.map(compactAd)), outbox = index(previous?.outbox), decisions = index(Object.values(previous?.decisions || {}));
  // Central can still acknowledge the original outbox while this collector
  // works. Bind any different replacement to that exact earlier draft, even
  // across a checkpoint taken halfway through re-evaluation.
  const offered = new Map([...outbox].filter(([,r])=>r.deal)
    .map(([token,r])=>[token,discoveryCandidateHash(r.deal)]));
  for (const [token,row] of queue) {
    const draft=row.retainedCandidate;
    if (!draft) continue;
    if (!draft.deal || keyOf(draft)!==token || draft.candidateHash!==discoveryCandidateHash(draft.deal))
      throw new Error('Invalid Instagram retained candidate');
    if (!offered.has(token)) offered.set(token,draft.candidateHash);
  }
  // An older packet could reopen an outbox item without retiring its draft.
  // The newer raw work must be reviewed, not delivered as the older offer;
  // keep that draft (including its original hash) private for a late exact
  // receipt or replacement. Never fabricate a receipt or drop raw evidence.
  const retainDraft = (token,row) => {
    const draft=outbox.get(token);
    if (!draft) return;
    if (draft.status!=='candidate' || !draft.deal)
      throw new Error('Inconsistent Instagram checkpoint');
    const candidateHash=discoveryCandidateHash(draft.deal);
    if (row.deal && discoveryCandidateHash(row.deal)!==candidateHash)
      throw new Error('Inconsistent Instagram checkpoint');
    row.retainedCandidate={...draft,candidateHash};
    if (Date.parse(draft.firstSeenAt)<Date.parse(row.firstSeenAt)) row.firstSeenAt=draft.firstSeenAt;
    // The existing version-changed representation is deliberately different:
    // Central may acknowledge exactly its already parked candidate.
    if (row.reason!=='version-changed') delete row.deal;
    offered.set(token,candidateHash);
    outbox.delete(token);
  };
  const receipts = previous?.receipts || {};
  let mediaCache = previous?.mediaCache || {};
  const interrupted = previous?.inFlight;
  // A missing reservation is not safe to guess. In particular do not lose an
  // unconfirmed paid request, clear its identity or resubmit it speculatively.
  if (interrupted && !queue.has(keyOf(interrupted))) throw new Error('Inconsistent Instagram checkpoint');
  let reconciledOverlaps=0;
  for (const [token,row] of queue) {
    if (!outbox.has(token)) continue;
    const repaired={...row};
    retainDraft(token,repaired);
    queue.set(token,repaired);
    reconciledOverlaps++;
  }
  const historicalIds=new Set([...queue.values()].filter(r=>r.historicalMedia).map(id));
  const initial = new Set([...queue.keys(),...outbox.keys()]);
  const added = new Set();
  let received = 0, repeated = 0;
  const receiptPending = new Set(previous?.receiptPending || []);
  if (interrupted) receiptPending.add(keyOf(interrupted));
  const submittedHere = new Set();
  let inFlight = null;
  // The cut is a set of exact revisions, never a post-ID or publication-age
  // filter. A live handoff or unresolved model reservation always takes
  // precedence, including one made after the manifest was prepared.
  const archived = ref => {
    const token=keyOf(ref);
    if (receiptPending.has(token) || submittedHere.has(token)
        || outbox.has(token) || offered.has(token) || receipts[token]?.stage==='candidate-retained') return false;
    const row=queue.get(token);
    return row ? archive.isArchived(source,row) : archive.archivedVersion(source,ref.key,ref.version);
  };
  const archivedPost = entry => archived(identity(entry));
  // Freeze only unresolved requests present on entry. They are still open
  // and available for reconciliation. An in-flight request created below
  // must be able to complete its own packet even if its model times out.
  const receiptRows=new Map();
  for (const token of receiptPending) {
    const row=queue.get(token);
    if (!row?.item?.id || row.kind==='ad' || receipts[token] || outbox.has(token) || offered.has(token)
        || row.parkedCandidateHash || row.evidence?.ai || row.evidence?.localDecision
        || row.evidence?.awaitingVerification || !archive.archivedVersion(source,row.key,row.version)) continue;
    // Exclude only the model wait itself from the protection check. Other
    // obligations and fresh proof on an unchanged post remain actionable.
    const reason=['model-receipt-pending','model-submitted'].includes(row.reason) ? '' : row.reason;
    if (needsSettlement({...row,reason,model:undefined})
        || [row.mediaLastAttemptAt,row.evidence?.analyzedAt,row.evidence?.ocrAnalyzedAt,row.model?.submittedAt,
          interrupted && keyOf(interrupted)===token && interrupted.at].some(t=>Date.parse(t)>Date.parse(archiveCut))
        || keyOf(identity(row))!==token) continue;
    receiptRows.set(token,row);
  }
  const receiptOnly = entry => receiptRows.has(keyOf(identity(entry)));
  const skipMedia = entry => {
    const ref=identity(entry);
    return archived(ref) || receiptRows.has(keyOf(ref));
  };
  const archivedAd = raw => {
    const {item,version}=adIdentity(raw);
    return archived({key:digest(['ad',item.id || version]),version});
  };
  let mediaHoldUntil = previous?.mediaHoldUntil || null;
  if (mediaHoldUntil && !Number.isFinite(Date.parse(mediaHoldUntil))) throw new Error('Invalid Instagram media deadline');
  if (Date.parse(mediaHoldUntil)<=+now) mediaHoldUntil = null;
  let hold = previous?.hold || null;
  if (hold && !Number.isFinite(Date.parse(hold.retryAt))) throw new Error('Invalid Instagram provider deadline');
  if (hold && Date.parse(hold.retryAt) <= +now) hold = null;
  const stage = entry => {
    const ref = identity(entry);
    const token = keyOf(ref);
    const prior = queue.get(token) || outbox.get(token) || decisions.get(token);
    const row = {...prior, ...ref, firstSeenAt:prior?.firstSeenAt || receipts[token]?.firstSeenAt || (Date.parse(entry.mediaQueuedAt)<=+now ? entry.mediaQueuedAt : at),
      lastSeenAt:prior?.historicalMedia ? prior.lastSeenAt : at,status:'open',reason:prior?.reason || 'received',...snapshot(entry)};
    delete row.deal;
    return row;
  };
  const priorVersions = new Map();
  for (const [token,row] of [...queue,...outbox]) {
    if (!receiptRows.has(token) && !archived(row)) priorVersions.set(row.key,token);
  }
  const observe = row => {
    received++;
    const token=keyOf(row);
    if (initial.has(token) || added.has(token) || decisions.has(token) || receipts[token]) repeated++;
    const priorToken=priorVersions.get(row.key);
    if (priorToken && priorToken!==token) {
      // Retain the old material for reconciliation, but never offer an
      // earlier price/venue as an active handoff for a changed original.
      const prior=queue.get(priorToken) || outbox.get(priorToken);
      if (prior) {
        queue.set(priorToken,{...prior,status:'open',reason:'version-changed'});
        outbox.delete(priorToken);
      }
    }
    priorVersions.set(row.key,token);
    if (!initial.has(token)) added.add(token);
    retainDraft(token,row);
    decisions.delete(token);
    queue.set(token,row);
  };
  function register(entries) {
    for (const entry of entries) {
      const row = stage(entry);
      const token = keyOf(row);
      if (receiptRows.has(token) || archived(row)) continue;
      if (row.item.id && !row.mediaQueuedAt) row.mediaQueuedAt = row.firstSeenAt;
      if (receiptPending.has(token)) row.reason = 'model-receipt-pending';
      observe(row);
    }
  }
  let failed = false, publicationFailed = false;
  const commit = (phase='packet') => {
    if (failed) throw new Error('Instagram checkpoint unavailable');
    if ((inFlight && !queue.has(keyOf(inFlight))) || [...outbox.keys()].some(token=>queue.has(token)))
      throw new Error('Inconsistent Instagram checkpoint');
    const payload = { ...previous,version:1,source,owner,updatedAt:at,queue:[...queue.values()],
      outbox:[...outbox.values()],decisions:Object.fromEntries(decisions),receipts,hold,mediaHoldUntil,
      inFlight,receiptPending:[...receiptPending],mediaCache,
      counts:{opening:initial.size,received,repeated,added:added.size,pending:queue.size,awaitingDelivery:outbox.size,
        closed:initial.size+added.size-queue.size-outbox.size} };
    try {
      save(payload);
    } catch (error) {
      failed=true;
      throw error;
    }
    // A disconnected publisher may already have committed this reservation.
    // Keep local work for the final recovery step. No more model submissions
    // are admitted until the exact state can be reconciled in a new run.
    if (publicationFailed) return false;
    const force=phase==='before-model' || phase==='after-model';
    try {
      const result=onSaved?.({source,now,phase,force,counts:{queue:queue.size,outbox:outbox.size,decisions:decisions.size}});
      if (result===false || (result?.published===false && (force || result.reason!=='checkpoint-interval'))) publicationFailed=true;
    } catch {publicationFailed=true;}
    return !publicationFailed;
  };
  function capture(entry, evidence, reason) {
    const row = stage(entry);
    const token = keyOf(row);
    if (evidence && !entry.mediaRetry) delete row.mediaRetry;
    if (evidence && !entry.mediaLastAttemptAt && !row.mediaLastAttemptAt) row.mediaLastAttemptAt=at;
    row.reason = reason;
    if (evidence) row.evidence = evidence;
    if (!initial.has(token)) added.add(token);
    if (Date.parse(evidence?.mediaRetryAt)>(Date.parse(mediaHoldUntil)||0)) mediaHoldUntil=evidence.mediaRetryAt;
    if (evidence?.aiFailure?.haltBatch && (!hold || Date.parse(hold.retryAt)<Date.parse(evidence.aiFailure.retryAt)))
      hold = evidence.aiFailure;
    if (evidence?.aiFailure?.needsReceipt) receiptPending.add(token);
    // packet(), beforeModel() and resolve() can see a retained draft without
    // a matching fresh intake. Reopening must be the same transition as
    // register(), including when a previously terminal decision is reviewed.
    retainDraft(token,row);
    decisions.delete(token);
    queue.set(token,row);
  }
  function finish(row, reason, status, deal) {
    const token = keyOf(row);
    const {key,version,firstSeenAt,lastSeenAt} = row;
    const record = {key,version,firstSeenAt,lastSeenAt,reason,status,at,reviewedAt:at};
    // A post can yield a different interpretation without changing the Graph
    // version. Its old Slack receipt cannot close that interpretation or share
    // its outbox token. Keep it private for reconciliation. In particular, do
    // not put it in row.deal, which identifies a superseded outbox delivery.
    const pending = status === 'candidate' && !delivered({...row,deal},receipts);
    if (pending && discoveryDeliveryReceipt(token,receipts[token])) {
      if (!initial.has(token)) added.add(token);
      decisions.delete(token);
      outbox.delete(token);
      queue.set(token,{...row,status:'open',reason:'candidate-handoff-pending',
        revisedCandidate:{deal:structuredClone(deal),candidateHash:discoveryCandidateHash(deal),at}});
      return;
    }
    queue.delete(token);
    if (pending) {
      const previousHash=offered.get(token);
      const replacement=previousHash && previousHash!==discoveryCandidateHash(deal);
      outbox.set(token,{...record,deal,...(replacement && {previousHash,
        observation:row.kind==='ad'?{kind:row.kind,item:row.item}:snapshot(row)})});
      decisions.delete(token);
    } else {
      outbox.delete(token);
      decisions.set(token, status === 'candidate' ? {...record,status:'handed-off',reason:'delivered'} : record);
    }
  }
  for (const row of outbox.values()) if (delivered(row,receipts)) finish(row,'delivered','handed-off');
  // Save the reconciled state before acquisition / replay begins even when
  // there are no fresh posts. A failed durable checkpoint still blocks model
  // admission via publicationFailed.
  if (reconciledOverlaps) commit('reconcile');
  return {
    get publicationFailed() {return publicationFailed;},
    archivedPost, archivedAd, receiptOnly, skipMedia,
    get receiptOnlyCount() {return receiptRows.size;},
    receiptOnlyMediaIds(maxDays) {
      return [...receiptRows.values()].filter(row=>{
        const age=+now-Date.parse(row.item.timestamp);
        return !inactiveMedia.has(row.reason) && age>=0 && age<=maxDays*86400000;
      }).map(id);
    },
    historical(entry) {return historicalIds.has(id(entry));},
    // Exclude only unchanged, already text-screened, assetless copies
    // from a saved-media replay. A new Graph observation is always seen.
    // Let aged copies reach the normal history transition.
    waitingForSource(entry) {
      const token=keyOf(identity(entry)), row=queue.get(token);
      if(!absentMedia(row) || !absentMedia({...entry,reason:row.reason})
          || this.protectsCandidate(entry) || needsSettlement(row) || receiptPending.has(token)
          || row.evidence || entry.item._mediaEvidence || mediaCache[id(entry)] || row.mediaRetry
          || entry.mediaRetry || row.parked || row.parkedCandidateHash || row.model) return false;
      const age=+now-Date.parse(row.item.timestamp);
      return age>=0 && age<=config.maxOrganicAgeWithExpiryDays*86400000;
    },
    // A repeat observation is not a new extraction when the existing draft
    // and the new normalisation both match the original delivery exactly
    // after restoring just the original extraction clock. Never copy a
    // price, expiry, provider timestamp or approval from a previous draft.
    bindDeliveredDraft(entry, fresh, prior) {
      if (!fresh || !prior || fresh.id!==prior.id) return fresh;
      const token=keyOf(identity(entry)), receipt=receipts[token];
      if (!discoveryDeliveryReceipt(token,receipt) || !(Date.parse(receipt.at)<=+now)
          || receipt.candidateHash!==discoveryCandidateHash(prior)) return fresh;
      const life=prior.pipelineLifecycle, current=fresh.pipelineLifecycle;
      if (life?.stage!=='extracted' || current?.stage!=='extracted'
          || life.slackSentAt || life.manualDecision || life.publishedAt
          || life.discoveredAt!==prior.discoveredAt || life.extractedAt!==life.discoveredAt
          || !(Date.parse(life.extractedAt)<=Date.parse(receipt.at))) return fresh;
      const draft={...fresh,discoveredAt:prior.discoveredAt,
        pipelineLifecycle:{...current,discoveredAt:life.discoveredAt,extractedAt:life.extractedAt}};
      return discoveryCandidateHash(draft)===receipt.candidateHash ? draft : fresh;
    },
    resume({forMedia=false}={}) {
      const cache = Object.assign(Object.create(null),mediaCache), backlog = [];
      const archivedRetries=[];
      for (const row of queue.values()) {
        if (row.kind === 'ad' || !row.item?.id) continue;
        const inactive=inactiveMedia.has(row.reason);
        if (inactive && !row.mediaRetry) continue;
        if (archived(row) || (forMedia && receiptRows.has(keyOf(row)))) {
          // A new revision can share the same provider cooldown.
          if (row.mediaRetry) archivedRetries.push({item:{id:row.item.id},mediaRetry:row.mediaRetry});
          continue;
        }
        if (inactive) continue;
        const entry = snapshot(row);
        backlog.push(entry);
        if (row.evidence) cache[id(entry)] = row.evidence;
      }
      return { backlog,cache,hold,mediaHoldUntil,...(archivedRetries.length && {archivedRetries}) };
    },
    intake(entries) {
      if (!entries.length) return;
      const before=received;
      register(entries);
      if (received!==before) commit('intake');
    },
    adVersion:raw=>adIdentity(raw).version,
    ads(rows) {
      // Snapshot links supplied by Meta can contain API credentials. Keep
      // just the creative fields and a boolean about link availability.
      const before=received;
      for (const raw of rows) {
        const {item,version} = adIdentity(raw);
        const key=digest(['ad',item.id || version]),token=discoveryReceiptKey(key,version);
        if (archived({key,version})) continue;
        const prior=queue.get(token) || outbox.get(token) || decisions.get(token);
        observe(compactAd({key,version,item,kind:'ad',status:'open',reason:'ad-received',firstSeenAt:prior?.firstSeenAt || at,lastSeenAt:at}));
      }
      if (received!==before) commit('intake');
    },
    protectsCandidate(entry) {
      const token=keyOf(identity(entry)), row=queue.get(token);
      return Boolean(receipts[token] || outbox.has(token) || offered.has(token)
        || row?.deal || row?.retainedCandidate || row?.revisedCandidate || row?.historicalMedia
        || row?.reason==='version-changed' || row?.reason==='candidate-handoff-pending');
    },
    unconfirmed(entry) { return receiptPending.has(keyOf(identity(entry))); },
    beforeModel(entry,evidence) {
      if (publicationFailed || skipMedia(entry)) return false;
      if (inFlight) throw new Error('Concurrent Instagram model submission');
      const reservation={...identity(entry),at,owner}, token=keyOf(reservation);
      if (receiptPending.has(token) || evidence?.aiFailure?.needsReceipt
          || queue.get(token)?.evidence?.aiFailure?.needsReceipt) return false;
      const firstAttempt=!submittedHere.has(token);
      inFlight=reservation;
      submittedHere.add(token);
      capture(entry,{...evidence,aiPending:true},'model-submitted');
      const row=queue.get(token);
      if (commit('before-model')) return true;
      // The caller cannot POST until this synchronous gate returns true.
      // Undo only this unsent reservation. A remote copy may still exist:
      // publicationFailed stays latched, so commit saves locally only and
      // the normal guarded final publisher must reconcile any remote change.
      if (firstAttempt && inFlight===reservation && queue.get(token)===row
          && row.reason==='model-submitted' && !receiptPending.has(token)) {
        inFlight=null;
        submittedHere.delete(token);
        queue.set(token,{...row,reason:'pending'});
        commit();
      }
      return false;
    },
    afterModel(entry,evidence) {
      if (!inFlight || keyOf(inFlight)!==keyOf(identity(entry))) throw Error('Mismatched Instagram model receipt');
      capture(entry,evidence,evidence.aiFailure?.needsReceipt ? 'model-receipt-pending' : 'model-returned');
      inFlight = null;
      return commit('after-model');
    },
    packet(entries) {
      for (const entry of entries) {
        const evidence = entry.item._mediaEvidence;
        if (!evidence || skipMedia(entry)) continue;
        const pending = evidence.aiPending || evidence.aiError || evidence.retryableFailure || evidence.mediaRetryAt;
        capture(entry,evidence,pending ? 'pending' : 'interpreted');
      }
      commit();
    },
    resolve(media, decisionsForGraph, published, adDecisions = new Map(), review = {}) {
      const reconciliation = {captionExclusions:0, outsideMediaWindow:0, recheckedAds:0, adExclusions:0,
        openAdsMissingVienna:0, openPostsWithoutAsset:0};
      for (const row of queue.values()) {
        if (row.kind!=='ad' || row.reason==='version-changed' || archived(row)) continue;
        const outcome=adDecisions.get(row.version);
        if (!outcome) {
          // A stopped acquisition may have saved the creative before its
          // decision. Re-run only on the ordinary Ad Library path. A stored
          // snapshot flag cannot establish freshness, identity or a handoff.
          const token=keyOf(row);
          // A stored creative cannot acquire a Vienna redemption location by
          // replay. Only a fresh poll can provide new proof. A fresh outcome
          // above is never suppressed, even for the same ad ID.
          if (!review.ad || row.reason!=='ad-received'
              || row.deal || row.retainedCandidate || row.revisedCandidate || row.historicalMedia
              || offered.has(token) || receipts[token] || receiptPending.has(token)
              || (inFlight && keyOf(inFlight)===token)) continue;
          const original=originalAdItem(row);
          if (!completeCreative(original) || row.key!==digest(['ad',original.id])
              || row.version!==discoveryContentHash(original) || published.has('meta-ad-'+original.id)) continue;
          const check=review.ad(original);
          reconciliation.recheckedAds++;
          if (check && !check.deal && adExclusions.has(check.rejection)) {
            finish(row,check.rejection,'excluded');
            reconciliation.adExclusions++;
          } else if (check && !check.deal && awaitingVienna({kind:'ad',reason:check.rejection})) {
            row.reason=check.rejection;
          }
          continue;
        }
        const creative=originalAdItem(row);
        const target=published.get(outcome.deal?.id);
        if (target && discoveryCandidateHash(target)===discoveryCandidateHash(outcome.deal))
          finish(row,'verified-ad','candidate',target);
        else if (!outcome.deal && outcome.rejection && !/^missing-|^ad-not-started/.test(outcome.rejection)
            && (creative.ad_creative_bodies?.length || creative.ad_creative_link_titles?.length))
          finish(row,outcome.rejection,'excluded');
        else row.reason=outcome.rejection || 'ad-evidence-pending';
      }
      const pending = new Map(media.backlog.map(entry=>[id(entry),entry]));
      const local = new Set(media.report.audit.localReviewIds || []);
      const aged = new Set(media.report.audit.expiredIds || []);
      const observed = new Set(), selected = new Set();
      const copies=new Map();
      for (const {entry} of decisionsForGraph) copies.set(id(entry),(copies.get(id(entry))||0)+1);
      const ageMs=config.maxOrganicAgeWithExpiryDays*86400000;
      for (const {entry, outcome, privateHistory} of decisionsForGraph) {
        const row = stage(entry);
        const token = keyOf(row);
        if (receiptRows.has(token) || archived(row)) continue;
        // A post can normalize through multiple accounts/hashtags. Once the
        // exact selected draft is recorded, a later non-selected interpretation
        // of the same version cannot reopen or replace it.
        if (selected.has(token) || (observed.has(token) && !outcome.deal)) continue;
        observed.add(token);
        const evidence = entry.item._mediaEvidence;
        const next = pending.get(id(entry));
        const match = next && keyOf(identity(next)) === token;
        const reason = outcome.rejection;
        if ((inFlight && keyOf(inFlight)===token) || receiptPending.has(token)) {
          capture(entry,evidence || media.cache[id(entry)],'model-receipt-pending');
          continue;
        }
        const target = outcome.deal && published.get(outcome.deal.id);
        if (target && discoveryCandidateHash(target) === discoveryCandidateHash(outcome.deal)) {
          finish(row,'verified-candidate','candidate',target);
          selected.add(token);
          continue;
        }
        let open;
        if (!id(entry) || !(Date.parse(row.item.timestamp)<=+now)) open = 'metadata-missing';
        else if (reason==='post-too-old') open = 'age-window-unreviewed';
        else if (reason==='historical-current-proof-required') open = reason;
        else if (match || evidence?.reviewGap || evidence?.aiError || evidence?.retryableFailure) {
          open = evidence?.reviewGap || (next?.mediaRetry ? 'media-retry' : evidence?.aiError ? 'model-error' : 'pending');
        } else if (outcome.deal) open = 'candidate-handoff-pending';
        else if (evidence?.reelFiltered===true && evidence.reelScreenVersion===1
            && !this.protectsCandidate(entry) && media.report.audit.reelFilteredIds?.includes(
              createHash('sha256').update(id(entry)).digest('hex'))) {
          finish(row,'reel-prefilter','excluded');
          continue;
        }
        else if (evidence?.localDecision || local.has(createHash('sha256').update(id(entry)).digest('hex'))) {
          finish(row,'local-evidence','excluded');
          continue;
        } else if (evidence?.ai?.isDeal === false && evidence.ai.exclusion !== 'unreadable') {
          open=mediaReviewGap(row.item,evidence,config);
          if(!open) {
            finish(row,'model-'+evidence.ai.exclusion,'excluded');
            continue;
          }
        } else if (closedReasons.has(reason)) {
          finish(row,reason,'excluded');
          continue;
        } else {
          open = ambiguousReasons.has(reason) ? 'media-or-evidence-missing' : (reason || 'unresolved');
          const age=+now-Date.parse(row.item.timestamp);
          const unclaimedText=review.post && !privateHistory && !this.historical(entry)
            && copies.get(id(entry))===1 && !pending.has(id(entry)) && !this.protectsCandidate(entry)
            && !entry.mediaRetry && !row.mediaRetry && !row.evidence && !evidence && !media.cache[id(entry)]
            && !published.has('meta-ig-'+id(entry));
          const textOnly=unclaimedText && !entry.context?.account?.graphRotationReplacement;
          const ageReason=captionExclusions.has(reason) || ambiguousReasons.has(reason);
          // A rotated account or another low-signal label cannot turn the
          // very same aged version back into media work. Keep it open in
          // history only. A changed revision, fresh evidence, or a genuine
          // offer (handled above) must still follow the ordinary checks.
          const keepAged=unclaimedText && row.reason==='age-window-unreviewed'
            && !needsSettlement(row) && !row.parked && !row.parkedCandidateHash && !row.model
            && (ageReason || reason==='weak-food-offer' || reason==='conditional-game-prize');
          // A profile may return months-old posts on every read. Keep these
          // open under the same media window used by mergeMediaBacklog, rather
          // than putting them back on the next worker's active list each time.
          if (row.reason==='candidate-handoff-pending') open=row.reason;
          else if (ageMs>0 && age>ageMs && ((textOnly && ageReason) || keepAged)) {
            open='age-window-unreviewed';
            reconciliation.outsideMediaWindow++;
          } else if (textOnly && captionExclusions.has(reason)
              && age>=0 && age<=ageMs && row.item.caption?.trim() && row.item.caption.length<=4000
              && /^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel|tv)\/[a-zA-Z0-9_-]+\/?$/.test(row.item.permalink)) {
            // Require agreement on exactly the allowlisted stored source,
            // independent of model, OCR, transport metadata and live context.
            const check=review.post(row.item,row.context);
            if (check && !check.deal && check.rejection===reason) {
              finish(row,reason,'excluded');
              reconciliation.captionExclusions++;
              continue;
            }
          }
        }
        capture(match ? next : entry,evidence || media.cache[id(entry)],open);
      }
      let archivedCount=0;
      for (const row of queue.values()) {
        if (archived(row)) { archivedCount++; continue; }
        if (receiptRows.has(keyOf(row))) continue;
        if (row.kind==='ad') {
          if (awaitingVienna(row))
            reconciliation.openAdsMissingVienna++;
          continue;
        }
        const hash = createHash('sha256').update(id(row)).digest('hex');
        if (aged.has(hash) && !observed.has(keyOf(row))) row.reason = 'age-window-unreviewed';
        if (absentMedia(row))
          reconciliation.openPostsWithoutAsset++;
      }
      // Complete receipts are reusable only under the caller's ordinary
      // source, provider and age checks. Keep raw text out of public state.
      const queued=new Set([...queue.values()].filter(r=>r.evidence && r.reason!=='version-changed').map(id));
      mediaCache=Object.fromEntries(Object.entries(media.cache || {}).filter(([key])=>!queued.has(key)));
      commit();
      return {open:queue.size,candidates:outbox.size,receiptPending:receiptPending.size+Number(!!inFlight),
        ...(archivedCount && {archived:archivedCount}),
        ...(receiptRows.size && {receiptOnly:receiptRows.size}),
        ...(reconciledOverlaps && {reconciledOverlaps}),
        ...(review.post && {reconciliation}),
        revisedCandidates:[...queue.values()].filter(r=>r.reason==='candidate-handoff-pending' && r.revisedCandidate).length,
        ...(publicationFailed && {publicationFailed:true}),
        ...(previous?.dec17MediaRecovery && {legacyRecovery:{registered:previous.dec17MediaRecovery.added,
          existing:previous.dec17MediaRecovery.existing,additional:previous.dec17MediaRecovery.additional,registeredAt:previous.dec17MediaRecovery.registeredAt}}),
        agedOpen:[...queue.values()].filter(r=>r.reason==='age-window-unreviewed').length};
    },
  };
}
