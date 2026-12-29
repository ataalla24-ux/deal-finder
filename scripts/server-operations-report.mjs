import { privateCommunityRow } from './community-public-boundary.mjs';
import { campaignReport,formatCampaignReport } from './offer-audit/report.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { buildEditorialRevisit, formatEditorialRevisit } from './editorial-revisit.mjs';
import { decodeCreditLedger } from '../scraper/instagram-shared-quota.js';
import { duplicateDealKey } from '../scraper/deal-evidence-utils.js';
import { productPhotoRecovery } from '../scraper/approval-restored-source-retry.js';
import { creditPeriodExposure, dailyCreditExposureUsd, DEAL_IMAGE_GENERATION_MODEL, executionProfileSettings, LIVE_DEAL_REVIEW_EXECUTION_PROFILE, isAstraEnrichmentActive, loadAiCreditPolicy, modelForTask } from '../scraper/ai-credit-budget.js';
import { inspectSourceBackedQuality } from '../scraper/source-backed-quality.js';
import { loadDealMapReviewContext, reviewDealMap } from './deal-map-review.mjs';
import { maintenanceEvidenceFor } from './refresh-maintenance-evidence.mjs';
import { applyDealRedemptions } from './deal-redemptions.mjs';
import { probeLiveFeed } from './check-launch-readiness.mjs';
import { sourcePublicationYield, formatSourcePublicationYield } from './source-publication-yield.mjs';
import { qualitySlotReceipt } from './vienna-quality-slot.mjs';
import { formatSourceOperations, monitorSources } from './source-operations-monitor.mjs';

const read = (root, file, fallback) => { try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); } catch(e) { if(e.code === 'ENOENT') return fallback; throw e; } };
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const rows = value => Array.isArray(value) ? value : value?.deals || [];
const countBy = values => values.reduce((result, key) => ({ ...result, [key]: (result[key] || 0) + 1 }), {});

const timestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)
  && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const lastObservedTime = (now, ...values) => values.map(timestamp)
  .find(value => value && Date.parse(value) <= +now) || null;
const ageHours = (now, since) => since ? Number(((+now - Date.parse(since)) / 3600000).toFixed(2)) : null;
const reasonCode = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,79}$/i.test(value) ? value : null;
const queueCell = value => String(value ?? 'unbekannt').replace(/[|\r\n<>]/g, ' ');

function approvalReason(reason) {
  if (typeof reason !== 'string') return 'approval-review-required';
  if (/bild|produktfoto/i.test(reason)) return 'photo-review-needed';
  if (/beschreibung|inhaltspr[üu]fung/i.test(reason)) return 'copy-review-needed';
  if (/standort|filiale|adresse|nicht eindeutig in wien/i.test(reason)) return 'venue-evidence-needed';
  if (/aktionszeitraum|ablaufdatum|abgelaufen|noch nicht gestartet/i.test(reason)) return 'offer-period-needed';
  if (/beleg|quelle|http \d{3}|offizielle aktion/i.test(reason)) return 'source-evidence-needed';
  if (/grundpr[üu]fung/i.test(reason)) return 'mandatory-terms-review';
  return 'approval-review-required';
}

export function buildRecoveryQueue(live, pending, { mapContext, now = new Date(), root = process.cwd() } = {}) {
  const existing = new Set(live.map(duplicateDealKey).filter(Boolean));
  const ids = new Set(live.map(d => d.id)), seen = new Set();
  const idCounts = countBy(pending.map(deal => deal.id));
  return pending.filter(d => !ids.has(d.id)).map(deal => {
    // This is a cheap local inspection. Never borrow a prior row by ID: source
    // queues, dates and venue evidence can change between audit and report.
    const map = mapContext ? reviewDealMap(deal, mapContext) : null;
    const audit = inspectSourceBackedQuality(deal, { mapReview: map, today: mapContext?.today || '' });
    const key = duplicateDealKey(deal);
    const duplicate = key && (existing.has(key) ? 'already-live' : seen.has(key) ? 'same-pending-source' : null);
    if (key) seen.add(key);
    const issues = audit.issues.map(i => i.code);
    if (!mapContext?.today) issues.push('audit-context-missing');
    if (idCounts[deal.id] > 1) issues.push('duplicate-pending-id');
    const photoRecovery = productPhotoRecovery(deal, { now, root });
    const priority = duplicate || issues.includes('duplicate-pending-id') ? 'duplicate-review'
      : issues.includes('audit-context-missing') ? 'audit-needed' : !issues.length && photoRecovery ? 'photo-review-needed'
      : !issues.length ? 'human-review-ready'
      : issues.includes('source-blocked') || issues.includes('excluded-offer') ? 'blocked-source'
      : issues.includes('evidence-missing') ? 'source-evidence-needed'
      : issues.includes('map-incomplete') ? 'venue-verification-needed' : 'copy-or-period-review';
    const queuedAt = lastObservedTime(now, deal.pipelineLifecycle?.slackSentAt, deal.slackSentAt, deal.discoveredAt);
    const lastCheckedAt = lastObservedTime(now, deal.approvalBlock?.checkedAt);
    const blockedReasons = [...new Set((Array.isArray(deal.approvalBlock?.reasons) ? deal.approvalBlock.reasons : [])
      .slice(0, 10).map(approvalReason))];
    const approvalRecordedAt = deal.pipelineLifecycle?.manualDecision === 'approved'
      ? lastObservedTime(now, deal.pipelineLifecycle.manualDecisionAt) : null;
    // Keep the full operational fingerprint. Only the passive comparison
    // cohort ignores polling time. Source timestamps, URLs, proof and
    // changes to the observed decision all remain bound to the sample.
    const { queueValidationCheckedAt, ...sample } = deal;
    const fingerprint = input => hash([input, audit.fingerprint, issues, key, priority]);
    return { id: deal.id, title: deal.title, source: deal.originSource || deal.source || 'unknown',
      url: deal.url, duplicateOf: duplicate || null, priority, issues, blockedReasons, queuedAt,
      ...(photoRecovery ? { photoRecovery } : {}),
      ageHours: ageHours(now, queuedAt), lastCheckedAt, approvalRecordedAt, approvalAgeHours: ageHours(now, approvalRecordedAt),
      retryAt: timestamp(deal.approvalBlock?.retryAt || deal.approvalBlock?.nextRetryAt),
      fingerprint: fingerprint(deal), sampleFingerprint: fingerprint(sample), automaticPublicationAllowed: false };
  }).sort((a,b) => Number(b.priority === 'human-review-ready') - Number(a.priority === 'human-review-ready') || a.id.localeCompare(b.id));
}

export function buildEnrichmentQueue(live, maintenance, sourceRefresh, now = new Date()) {
  const indexed = value => new Map((Array.isArray(value) ? value : []).filter(row => typeof row?.id === 'string')
    .map(row => [row.id, row]));
  const maintenanceRows = indexed(maintenance?.enrichment);
  const sourceRows = indexed(sourceRefresh?.unresolved);
  const rows = live.filter(deal => deal.enrichmentPending === true && Array.isArray(deal.enrichmentFields))
    .flatMap(deal => {
      const fields = deal.enrichmentFields.filter(field => field === 'description' || field === 'map');
      if (!fields.length) return [];
      const queuedAt = lastObservedTime(now, deal.pipelineLifecycle?.publishedAt, deal.approvedAt);
      const earliestEvidence = Math.max(Date.parse(queuedAt) || 0, Date.parse(deal.liveEditedAt) || 0);
      const matching = (report, row) => {
        const checkedAt = lastObservedTime(now, report?.checkedAt);
        return checkedAt && Date.parse(checkedAt) >= earliestEvidence ? row : null;
      };
      const latestMaintenance = matching(maintenance, maintenanceRows.get(deal.id));
      const latestSource = matching(sourceRefresh, sourceRows.get(deal.id));
      // Copy telemetry cannot diagnose a map-only queue entry.
      const copyReason = fields.includes('description') ? reasonCode(latestMaintenance?.reason) : null;
      const sourceReason = fields.includes('description') ? reasonCode(latestSource?.reason) : null;
      const copyRetry = fields.includes('description')
        ? [latestMaintenance?.nextAttemptAt, latestSource?.nextAttemptAt].map(timestamp).filter(Boolean).sort().at(-1) : null;
      const reason = copyReason || (fields.includes('map') ? 'venue-verification-needed' : 'description-review-needed');
      let nextAttemptAt = copyRetry || timestamp(deal.enrichmentNextReviewAt);
      let status = nextAttemptAt && Date.parse(nextAttemptAt) > +now ? 'waiting' : nextAttemptAt ? 'retry-due' : 'needs-review';
      let nextAction = fields.includes('description') ? 'review-copy-in-existing-lane' : 'verify-venue';
      const sourceMissing = !copyReason || copyReason === 'source-unavailable';
      if (fields.includes('description') && (copyReason === 'protected-fields' || sourceReason === 'manual-copy-protected')) {
        status = 'manual-hold'; nextAction = 'review-protected-description'; nextAttemptAt = null;
      } else if (sourceMissing && sourceReason === 'no-reviewed-source-adapter') {
        status = 'needs-source-adapter'; nextAction = 'verify-exact-offer-source'; nextAttemptAt = null;
      } else if (copyReason === 'unchanged-source-needs-review' || copyReason === 'retry-limit-needs-review') {
        status = 'needs-review'; nextAction = 'review-terms-or-supply-new-evidence'; nextAttemptAt = null;
      } else if (sourceMissing && (copyReason === 'source-unavailable' || sourceReason)) {
        nextAttemptAt = timestamp(latestSource?.nextAttemptAt);
        status = nextAttemptAt ? (Date.parse(nextAttemptAt) > +now ? 'waiting' : 'retry-due') : 'source-blocked';
        nextAction = 'obtain-current-offer-evidence';
        if (sourceReason === 'run-request-budget' || sourceReason === 'offline') {
          status = 'waiting-for-source-slot'; nextAction = 'wait-for-source-slot';
        }
      } else if (['waiting-for-model-slot','model-disabled-for-this-run','run-stopped-after-model-error'].includes(copyReason)
        && !(Date.parse(nextAttemptAt) > +now)) {
        status = 'waiting-for-model-slot'; nextAction = 'wait-for-existing-model-lane'; nextAttemptAt = null;
      }
      const observed = [latestMaintenance?.lastAttemptAt, latestSource?.lastAttemptAt].map(timestamp)
        .filter(at => at && Date.parse(at) >= earliestEvidence && Date.parse(at) <= +now).sort();
      return [{ id: deal.id, title: deal.title, fields, status, queuedAt, ageHours: ageHours(now, queuedAt),
        reason, sourceReason, nextAction, nextAttemptAt, lastAttemptAt: observed.at(-1) || null }];
    }).sort((a, b) => Number(b.status !== 'waiting') - Number(a.status !== 'waiting')
      || (b.ageHours ?? -1) - (a.ageHours ?? -1) || a.id.localeCompare(b.id));
  return { count: rows.length, byStatus: countBy(rows.map(row => row.status)), byReason: countBy(rows.map(row => row.reason)), rows };
}

function formatRecoveryQueues(sourceRecovery, enrichment) {
  const photos = sourceRecovery.byPhotoRecovery;
  const sections = ['', '## Offene Prüfungen', '',
    'Wartezeiten stammen aus gespeicherten Prüfdaten. Ein abgelaufener Termin beweist keinen erneuten Versuch.',
    '', `Lokal geprüfte Produktfotos bei blockierten Freigaben · ${photos['product-image-missing'] || 0} ohne passenden Treffer, ` +
      `${photos['catalog-photo-unavailable'] || 0} mit fehlender oder ungültiger Datei, ` +
      `${photos['preview-candidate'] || 0} mögliche Vorschauen. Jede neue Vorschau benötigt eine eigene Slack-Freigabe.`,
    '', '| ID | Aufgabe | Wartealter in Stunden | Letzter belegter Versuch | Bekannte Wiederprüfung |',
    '|---|---|---:|---|---|'];
  const blocked = sourceRecovery.rows.filter(row => row.approvalRecordedAt || row.blockedReasons.length)
    .sort((a, b) => (b.ageHours ?? -1) - (a.ageHours ?? -1)).slice(0, 10);
  const visible = [...enrichment.rows.slice(0, 10).map(row => [row.id,
    [row.fields.join(', '), row.status, row.reason, row.sourceReason, row.nextAction].filter(Boolean).join(' · '),
    row.ageHours, row.lastAttemptAt, row.nextAttemptAt]),
  ...blocked.map(row => [row.id, row.blockedReasons.join(', ') || row.priority,
    row.approvalAgeHours ?? row.ageHours, row.lastCheckedAt, row.retryAt])];
  for (const row of visible) sections.push(`| ${row.map(queueCell).join(' | ')} |`);
  if (!visible.length) sections.push('| — | Keine gespeicherten offenen Nachprüfungen | — | — | — |');
  return sections.join('\n') + '\n';
}

export function updatePublicationPilot(previous, queue, { now = new Date(), event = '', runId = '', sha = '' } = {}) {
  const state = structuredClone(previous || { version: 1, samples: [], regularRuns: [] });
  // Only actual scheduled GitHub events count toward the multi-run observation.
  if (event === 'schedule' && /^\d+$/.test(runId) && /^[a-f0-9]{40}$/.test(sha)
    && !state.regularRuns.some(r => r.runId === runId)) state.regularRuns.push({ runId, sha, observedAt: now.toISOString() });
  const counts=countBy(queue.map(row=>row.id));
  const current=new Map(queue.filter(row=>counts[row.id]===1).map(row=>[row.id,row]));
  for(const sample of state.samples){
    const row=current.get(sample.id);
    sample.source=row?.source||sample.source||'unknown';
    // An unlabelled legacy case can be migrated only on an exact match.
    if (row?.sampleFingerprint && row.fingerprint===sample.fingerprint &&
        sample.expected===null && sample.reviewStatus==='awaiting-independent-human-label')
      sample.fingerprint=row.sampleFingerprint;
    sample.currentFingerprintMatches=Boolean(row&&(row.sampleFingerprint||row.fingerprint)===sample.fingerprint);
  }
  state.archivedSamples ||= [];
  for(const sample of state.samples.filter(s=>!s.currentFingerprintMatches)){
    if(!state.archivedSamples.some(s=>s.id===sample.id && s.fingerprint===sample.fingerprint))
      state.archivedSamples.push({...sample,supersededAt:now.toISOString()});
  }
  state.samples=state.samples.filter(s=>s.currentFingerprintMatches);
  const groups=new Map();
  for(const row of queue){const key=row.priority+'|'+row.source;groups.set(key,[...(groups.get(key)||[]),row]);}
  const representative=[];
  while([...groups.values()].some(rows=>rows.length))for(const rows of groups.values())if(rows.length)representative.push(rows.shift());
  for (const row of representative) {
    if (state.samples.length >= 50) break;
    if(counts[row.id]!==1)continue;
    if (!state.samples.some(s => s.id === row.id)) state.samples.push({
      id: row.id, fingerprint: row.sampleFingerprint||row.fingerprint, expected: null, observed: row.priority,
      source:row.source||'unknown',currentFingerprintMatches:true,
      issues: row.issues, sampledAt: now.toISOString(), reviewStatus: 'awaiting-independent-human-label' });
  }
  state.automaticPublicationEnabled = false;
  const reviewed=state.samples.filter(s => ['approve', 'reject', 'hold'].includes(s.expected)
    && s.reviewStatus === 'human-reviewed' && typeof s.reviewedBy==='string' && s.reviewedBy.trim()
    && Number.isFinite(Date.parse(s.sampledAt)) && Number.isFinite(Date.parse(s.reviewedAt))
    && Date.parse(s.reviewedAt)>=Date.parse(s.sampledAt) && Date.parse(s.reviewedAt)<=+now
    && s.currentFingerprintMatches);
  state.evaluatedCases = reviewed.length;
  state.status = 'shadow-only';
  state.requirements = { atLeastHumanReviewedCases: 30, targetCases: 50, atLeastRegularRuns: 3,
    activationRequiresSeparateDecision: true, cannotInferHumanApprovalFromFeedPresence: true };
  state.evaluation={ currentSamples:state.samples.filter(s=>s.currentFingerprintMatches).length,
    staleOrMissingSamples:state.samples.filter(s=>!s.currentFingerprintMatches).length,
    archivedSamples:state.archivedSamples.length,
    independentlyReviewed:reviewed.length,
    unsafeFormalReady:reviewed.filter(s=>s.observed==='human-review-ready' && s.expected!=='approve').length,
    heldDespiteHumanApproval:reviewed.filter(s=>s.observed!=='human-review-ready' && s.expected==='approve').length,
    agreement:reviewed.length ? reviewed.filter(s=>(s.observed==='human-review-ready')===(s.expected==='approve')).length/reviewed.length : null,
    measuresFormalReadinessOnly:true, automaticPublicationEnabled:false,
    blockers:[...(reviewed.length<30?['independent-current-labels-needed']:[]),
      ...(state.regularRuns.length<3?['regular-run-observation-needed']:[]),
      ...(reviewed.some(s=>s.observed==='human-review-ready' && s.expected!=='approve')?['unsafe-formal-ready-prediction']:[]),
      'separate-activation-decision-required'] };
  return state;
}

function shareablePilotQueue(pending, queue) {
  const hidden = new Set(pending.filter(d=>privateCommunityRow(d) || d.submissionId || d.communityPhotoRefresh).map(d=>d.id));
  return queue.filter(row=>!hidden.has(row.id));
}

export function buildPublicationReviewPack(live, pending, queue, {now=new Date(), pilot}={}) {
  const counts=countBy(pending.map(d=>d.id)), current=new Map(pending.filter(d=>counts[d.id]===1).map(d=>[d.id,d]));
  const eligible = shareablePilotQueue(pending,queue);
  const selected=[];
  if (pilot !== undefined) {
    // The persistent cohort can differ from a fresh draw, even when both
    // are 50 rows long. Never refill a stale or labelled case with a peer.
    const queued = new Map(eligible.map(row=>[row.id,row]));
    const multiplicity = countBy(eligible.map(row=>row.id));
    const seen = new Set();
    for (const sample of pilot.samples) {
      const row = queued.get(sample.id);
      if (!row || counts[row.id]!==1 || multiplicity[row.id]!==1 || seen.has(row.id)
          || sample.currentFingerprintMatches!==true || sample.expected!==null
          || sample.reviewStatus!=='awaiting-independent-human-label'
          || sample.fingerprint!==(row.sampleFingerprint||row.fingerprint)) continue;
      seen.add(row.id);
      selected.push(row);
      if (selected.length===50) break;
    }
  } else {
    const groups=new Map();
    for(const row of eligible){
      const key=row.priority+'|'+row.source;
      groups.set(key,[...(groups.get(key)||[]),row]);
    }
    while(selected.length<50 && [...groups.values()].some(rows=>rows.length)){
      for(const group of groups.values())if(group.length && selected.length<50)selected.push(group.shift());
    }
  }
  return {version:1,checkedAt:now.toISOString(),feedHash:hash(live),pendingHash:hash(pending),
    purpose:'Independent human review input; no labels or approvals inferred from model output or feed presence.',
    automaticPublicationEnabled:false,
    cases:selected.map(row=>{const deal=current.get(row.id);return {...row,
      brand:deal?.brand||null,description:deal?.description||null,
      dates:deal?Object.fromEntries(['validOn','validFrom','validUntil'].filter(k=>deal[k]).map(k=>[k,deal[k]])):null,
      evidence:deal?{caption:deal.metaGraphCaption||deal.caption||null,ocr:deal.metaGraphOcrText||null,
        text:deal.evidence?.textSample||null}:null,
      ambiguousId:counts[row.id]!==1,expected:null,reviewedBy:null,reviewedAt:null,
      reviewStatus:counts[row.id]===1?'awaiting-independent-human-label':'resolve-duplicate-id-before-labeling'};})};
}

export function redemptionSummary(live, manifest, now=new Date()) {
  const reviewed=applyDealRedemptions(live,manifest,+now);
  const byMethod=countBy(reviewed.map(d=>d.redemption?.method||'not-verified'));
  return {checkedAt:now.toISOString(),feedHash:hash(live),total:live.length,byMethod,
    sourceReviewedRoutes:reviewed.filter(d=>d.redemption && d.redemption.method!=='unknown').length,
    unconfirmedReviews:byMethod.unknown||0,missingReviews:byMethod['not-verified']||0,
    completeCoverage:reviewed.every(d=>d.redemption && d.redemption.method!=='unknown'),
    rows:reviewed.map(d=>({id:d.id,title:d.title,brand:d.brand,method:d.redemption?.method||'not-verified',
      reviewUntil:d.redemption?.reviewUntil||null,hasInstructions:Boolean(d.redemption?.instructions),
      hasPublicCode:Boolean(d.redemption?.publicCode),externalStepRequired:['external','provider_coupon'].includes(d.redemption?.method),
      missingDescription:!String(d.description||'').trim()})),
    caveat:'Descriptions do not prove complete redemption. Unknown reviews are not verified routes. Booking-route checks do not confirm current fares. Personal coupons, provider checkout and eligibility still require the provider; review TTL is not offer validity.'};
}

export function nativeImageSummary(native) {
  const count=key=>Array.isArray(native[key])?native[key].length:'unbekannt';
  return `\n## Native Bilder\n\n- Auswahlpruefung: ${native.status}; ${native.observedDeals||0} aktuelle Angebote.\n- ${native.reviewedPlatformImages||0} Plattformbilder inhaltlich geprueft (einschliesslich Cache).\n- ${count('lowResolutionDeals')} Angebote mit zu kleinen gebuendelten Fallback-Motiven.\n- ${count('reviewedPrimaryPhotoDeals')} Angebote mit aktuell gebundenem, dokumentiertem primaerem Bild; ${count('effectiveLowResolutionDeals')} verbleibende primaere Aufloesungsluecken.\n- ${count('sharedAssignments')} mehrfach verwendete Fallback-Plattformmotive. Ein neues primaeres Bild vergroessert nicht die alte Fallback-Datei.\n- Kein Nachweis der installierten App-Version oder der Darstellung beim Empfaenger.\n`;
}

export function creditSnapshot(ledger, policy, now = new Date(), dailyWarningUsd = process.env.AI_DAILY_WARNING_USD) {
  const providerEnforced = policy.mode === 'provider-enforced';
  const providerMode = providerEnforced ? { mode: policy.mode, localMonetaryLimitsEnforced: false,
    periodLimitUsd: null, rollingDayLimitUsd: null, requestLimitUsd: null, expiresAt: null, expired: null,
    historicalLocalExpiryAt: timestamp(policy.expiresAt) } : {};
  if (providerEnforced && (policy.periodLimitUsd !== null || policy.rollingDayLimitUsd !== null
      || policy.requestLimitUsd !== null || (policy.astraEnrichment !== undefined && policy.astraEnrichment?.rollingDayLimitUsd !== null))) {
    return { status: 'invalid-local-policy', mode: policy.mode, localMonetaryLimitsEnforced: null, providerBalanceKnown: false };
  }
  if (!ledger || ledger.creditPeriod !== policy.periodId || !Array.isArray(ledger.reservations)
    || ledger.reservations.some(r => !Number.isFinite(r?.usd) || r.usd < 0 || !Number.isFinite(r.at) || r.at > +now)) {
    return { status: 'unavailable-or-invalid', providerBalanceKnown: false, ...providerMode };
  }
  const all = ledger.reservations, recent = all.filter(r => r.at > +now - 86400000);
  const sum = (values, amount = row => row.usd) => Number(values.reduce((total, row) => total + amount(row), 0).toFixed(6));
  const dayAmount = row => providerEnforced ? row.usd : dailyCreditExposureUsd(row, +now);
  const exposed = creditPeriodExposure(all, policy.periodId);
  const settled = rows => rows.filter(row => row.status === 'settled');
  const unsettled = rows => rows.filter(row => row.status !== 'settled');
  const open = unsettled(exposed).sort((a,b) => a.at - b.at);
  const summarize = rows => ({ count: rows.length, usd: sum(rows) });
  const day = 86400000;
  const warningUsd = Number(dailyWarningUsd);
  const validWarning = Number.isFinite(warningUsd) && warningUsd > 0;
  const openByProfile = new Map();
  for (const row of open) {
    const key = row.profile || row.executionProfile || 'unknown';
    if (!openByProfile.has(key)) openByProfile.set(key, []);
    openByProfile.get(key).push(row);
  }
  const reconciliation = {
    oldestAt: open.length ? new Date(open[0].at).toISOString() : null,
    last24h: summarize(open.filter(row => +now - row.at < day)),
    oneToSevenDays: summarize(open.filter(row => +now - row.at >= day && +now - row.at < 7 * day)),
    sevenDaysOrMore: summarize(open.filter(row => +now - row.at >= 7 * day)),
    byProfile: Object.fromEntries([...openByProfile].map(([key, rows]) => [key, summarize(rows)])),
    dailyWarningUsd: validWarning ? warningUsd : null,
    dailyWarningReached: validWarning ? sum(recent, dayAmount) >= warningUsd : null,
    needsReview: open.length > 0 && +now - open[0].at >= day,
  };
  const astra = exposed.filter(r => r.profile === 'astra-deal-enrichment');
  const pausedUntil = ledger.pausedUntil;
  const pauseKnown = Number.isFinite(pausedUntil) && Number.isFinite(+new Date(pausedUntil));
  const sharedPauseUntil = pauseKnown && pausedUntil > +now ? new Date(pausedUntil).toISOString() : null;
  const modelPauses = providerEnforced ? Object.fromEntries(['gpt-6.2-sol', 'gpt-6.2-astra', DEAL_IMAGE_GENERATION_MODEL]
    .flatMap(model => {
      const deadlines = [ledger.modelPausedUntil?.[model]];
      if (model === 'gpt-6.2-astra') deadlines.push(ledger.astraPausedUntil);
      const at = Math.max(0, ...deadlines.filter(value => Number.isFinite(value) && Number.isFinite(+new Date(value))));
      return at > +now ? [[model, new Date(at).toISOString()]] : [];
    })) : {};
  const astraOpen = pauseKnown && !sharedPauseUntil
    && !(ledger.astraPausedUntil > +now || ledger.modelPausedUntil?.['gpt-6.2-astra'] > +now)
    && isAstraEnrichmentActive({ enabled: true, now: +now, policy });
  return { status: 'internal-ledger', observedAt: now.toISOString(), providerBalanceKnown: false,
    periodId: policy.periodId, periodLimitUsd: policy.periodLimitUsd, rollingDayLimitUsd: policy.rollingDayLimitUsd,
    periodReservedOrSettledUsd: sum(exposed), rollingDayReservedOrSettledUsd: sum(recent, dayAmount),
    ...(pauseKnown ? { sharedPauseUntil } : {}),
    unsettledReservations: open.length, reconciliation,
    ...(policy.astraEnrichment ? { astraEnrichment: { active: astraOpen,
      rollingDayLimitUsd: policy.astraEnrichment.rollingDayLimitUsd,
      reservedOrSettledUsd: sum(astra), settledCalls: astra.filter(r => r.status === 'settled').length,
      regularRollingDayReservedOrSettledUsd: sum(recent.filter(r => r.profile !== 'astra-deal-enrichment'), dayAmount) } } : {}),
    expiresAt: policy.expiresAt, expired: +now >= Date.parse(policy.expiresAt),
    modelsLast24Hours: countBy(recent.map(r => r.model || 'unknown')),
    ...providerMode,
    ...(providerEnforced ? { periodSettledUsd: sum(settled(exposed)), periodUnsettledLedgerUsd: sum(unsettled(exposed)),
      rollingDaySettledUsd: sum(settled(recent)), rollingDayUnsettledLedgerUsd: sum(unsettled(recent)),
      modelPausedUntil: modelPauses } : {}) };
}

export function formatCreditSummary(credits) {
  const pause = credits.sharedPauseUntil ? ' Gemeinsame Modellsperre bis ' + credits.sharedPauseUntil + '.' : '';
  if (credits.status === 'invalid-local-policy') return 'API-Richtlinie ungültig. Anbieter-Kontostand unbekannt.';
  if (credits.mode !== 'provider-enforced') {
    return `API: ${credits.status}; ${credits.rollingDayReservedOrSettledUsd ?? 'unbekannt'} USD intern gebucht/reserviert in 24 Stunden. Kein Anbieter-Kontostand.${pause}`;
  }
  const usage = credits.status === 'internal-ledger'
    ? `In 24 Stunden sind intern ${credits.rollingDaySettledUsd} USD mit Nutzungsbeleg erfasst. Offene Ledger-Beträge in diesem Zeitraum summieren sich auf ${credits.rollingDayUnsettledLedgerUsd} USD.`
    : 'Interne Nutzungsdaten sind derzeit nicht verfügbar.';
  const modelPauses = Object.entries(credits.modelPausedUntil || {}).map(([model, at]) => ` ${model} pausiert bis ${at}.`).join('');
  const audit = credits.reconciliation;
  const older = audit?.needsReview ? ` Abgleich offen seit ${audit.oldestAt}. Mindestens einen Tag alt sind ${audit.oneToSevenDays.count + audit.sevenDaysOrMore.count} Reservierungen, davon ${audit.sevenDaysOrMore.count} seit mindestens sieben Tagen.` : '';
  const warning = audit?.dailyWarningReached ? ` Der interne 24-Stunden-Warnwert von ${audit.dailyWarningUsd} USD ist erreicht.` : '';
  return `Die API folgt den Anbieterlimits ohne lokale Geldgrenzen. ${usage}${older}${warning} Anbieter-Kontostand unbekannt.${pause}${modelPauses}`;
}

export async function readCreditLedger(request, env = process.env) {
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  const repo = env.GITHUB_REPOSITORY;
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo || '')) return null;
  try {
    const response = await request(`https://api.github.com/repos/${repo}/contents/openai-free-credit-budget.json?ref=automation%2Fopenai-free-credit-budget`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github.raw+json' }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) return null;
    // One bounded, read-only request even when Contents omits inline base64.
    const limit = 3000000;
    if (Number(response.headers.get('content-length')) > limit || !response.body) return null;
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > limit) return null;
      chunks.push(chunk);
    }
    return decodeCreditLedger(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch { return null; }
}

export function summarizeSourceReport(report, {file='',now=new Date()}={}) {
  if (!report) return { file, status: 'missing-report' };
  const at = report.generatedAt || report.finishedAt || report.lastUpdated;
  const ageHours = Number.isFinite(Date.parse(at)) ? Number(((+now-Date.parse(at))/3600000).toFixed(2)) : null;
  const counts = {};
  for (const key of ['fetchedRecords','freshAcceptedDeals','pendingDeals','duplicatePosts','unchangedPosts','providerErrors',
    'discoveredCandidates','acceptedDeals','aiRescueCandidates','aiRescued','healthySources','failedSources','deferredSources','rawDeals',
    'freshPostsFetched','newDeals','repeatedDeals','totalDeals']) {
    const value = report[key] ?? report.summary?.[key];
    if (Number.isFinite(value)) counts[key] = value;
  }
  const branches=report.sources && !Array.isArray(report.sources) ? Object.entries(report.sources).map(([source,s])=>({source,
    status:s.status||null,fetched:Number.isFinite(s.fetched)?s.fetched:null,
    accepted:Number.isFinite(s.accepted)?s.accepted:null,newAccepted:Number.isFinite(s.newAccepted)?s.newAccepted:null,
    errors:Array.isArray(s.errors)?s.errors.length:null})) : [];
  const candidateReasons=countBy((report.candidateAudit||[]).filter(r=>r.status==='rejected').map(r=>r.reason||r.rejectionReason||'unspecified'));
  return { file, observedAt: at || null, ageHours, stale: ageHours === null || ageHours < 0 || ageHours > 30,
    status: report.status || 'see-source-results', counts,
    branches,retainedOutbox:Number.isFinite(report.outbox?.retained)?report.outbox.retained:null,
    rejectionReasons:candidateReasons,reportedChargeUsd:Number.isFinite(report.reportedChargeUsd)?report.reportedChargeUsd:null,
    runProvenance:report.runProvenance||null,newlyDeliveredToSlack:null,
    caveat: 'Collector counts and retained outbox are not unique new deals or Slack delivery receipts. Branch counts overlap and must not be added. Rejection counts cover the recorded audit rows only; absent run provenance does not prove a scheduled run.' };
}

const westfieldCentres = { scs: 'SCS', donauzentrum: 'Donau Zentrum' };

// Keep only bounded numeric summaries. A later carrier-only refresh can update
// the enclosing file without checking either centre or the app again.
export function summarizeWestfieldCoverage(snapshot, now = new Date()) {
  const unavailable = (status, checkedAt = null) => ({ status, checkedAt, centres: {} });
  if (snapshot == null) return unavailable('missing-report');
  const at = timestamp(snapshot.checkedAt);
  if (snapshot.version !== 1 || !at || ![at, at.replace('.000Z', 'Z')].includes(snapshot.checkedAt)
      || !Number.isFinite(+now) || Date.parse(at) > +now) return unavailable('invalid-report');
  if (+now - Date.parse(at) > 30 * 3600000) return unavailable('stale', at);
  const centres = {};
  const count = n => Number.isSafeInteger(n) && n >= 0;
  for (const key of Object.keys(westfieldCentres)) {
    const row = snapshot.centres?.[key];
    if (typeof row?.covered !== 'boolean') continue;
    const fields = ['known','checked','verified','held','changed','unreachable','expired','roster'];
    if (!fields.every(name => count(row[name])) || row.verified > row.checked) continue;
    const observed = raw => {
      const iso=timestamp(raw);
      return iso && raw===iso && iso<=at && +now-Date.parse(iso)<86400000 ? iso : null;
    };
    const webObservedAt=observed(row.webObservedAt), appObservedAt=observed(row.appObservedAt);
    const listed = webObservedAt && count(row.listed) ? row.listed : null;
    const expected = webObservedAt && count(row.expected) ? row.expected : null;
    const covered = row.covered && listed !== null && listed === expected;
    // The collector only emits app counts for a fresh, separate comparison.
    // Even a complete public list cannot prove that the app was read.
    const appListed = appObservedAt && count(row.appListed) ? row.appListed : null;
    const comparable=covered && appListed!==null && Math.abs(Date.parse(webObservedAt)-Date.parse(appObservedAt))<=3600000;
    centres[key] = { ...Object.fromEntries(fields.map(name => [name, row[name]])), listed, expected, covered,
      webObservedAt,appObservedAt,
      missing: covered && count(row.missing) ? row.missing : null, appListed,
      appOnly: comparable && count(row.appOnly) && row.appOnly <= appListed ? row.appOnly : null };
  }
  const valid = Object.keys(centres).length;
  return { status: !valid ? 'invalid-report' : valid < 2 ? 'partial' : 'current', checkedAt: at, centres };
}

export function formatWestfieldCoverage(report) {
  const heading = '\n## Westfield-Angebote\n\n';
  if (report.status === 'stale') return heading + '- Der letzte Abgleich vom ' + report.checkedAt + ' ist veraltet.\n';
  if (!Object.keys(report.centres).length) return heading + '- Kein aktueller, auswertbarer Abgleich vorhanden.\n';
  const value = n => n ?? 'unbekannt';
  return heading + 'Stand ' + report.checkedAt + '\n\n' + Object.entries(westfieldCentres).map(([key, name]) => {
    const r = report.centres[key];
    if (!r) return '- ' + name + ' ohne auswertbaren Abgleich.';
    const app = r.appListed === null ? 'Kein aktueller App-Abgleich.' :
      `App-Abgleich vom ${r.appObservedAt} mit ${r.appListed} Angeboten. ` + (r.appOnly === null
        ? 'Anzahl der ausschließlich in der App gefundenen Angebote unbekannt.' : `${r.appOnly} davon nur in der App gefunden.`);
    const list=r.listed===null ? 'Keine aktuelle öffentliche Gesamtübersicht. ' :
      `Öffentliche Liste ${r.covered ? 'vollständig' : 'unvollständig'} (${r.listed} von ${value(r.expected)}) vom ${r.webObservedAt}. `;
    return `- **${name}** · ${r.roster || 'keine aktuell bestätigten'} Gastronomieeinträge, ${r.known} bekannte Angebotslinks. `
      + list
      + `Detailprüfungen ${r.checked}, bestätigt ${r.verified}, zurückgehalten ${r.held}, geändert ${report.replay ? 'unbekannt' : r.changed}, `
      + `in der Liste fehlend ${value(r.missing)}, nicht erreichbar ${r.unreachable}, abgelaufen ${r.expired}. ${app}`;
  }).join('\n') + '\n';
}

export async function writeOperationsReport({ root = process.cwd(), now = new Date(), request = fetch, apply = true,
  event = process.env.GITHUB_EVENT_NAME, scheduledSlot = process.env.QUALITY_SLOT, sourceEnv = process.env } = {}) {
  const quality = read(root,'reviews/server-quality-audit.json',{});
  const live = rows(read(root,'docs/deals.json',{})), pending = rows(read(root,'docs/deals-pending-all.json',{}));
  const mapContext = loadDealMapReviewContext({root,now});
  const queue = buildRecoveryQueue(live,pending,{mapContext,now,root});
  const qualitySnapshot = { checkedAt:quality.checkedAt || null,
    feedMatches:quality.feedHash === hash(live), mapContextMatches:quality.mapContextHash === hash(mapContext),
    sourceEvidenceMatches:quality.sourceEvidenceHash === hash([...maintenanceEvidenceFor(live,
      read(root,'reviews/maintenance-source-evidence.json',{}),now)]) };
  const age = +now - Date.parse(quality.checkedAt);
  qualitySnapshot.status = qualitySnapshot.feedMatches && qualitySnapshot.mapContextMatches && qualitySnapshot.sourceEvidenceMatches
    && Number.isFinite(age) && age >= 0 && age < 86400000 ? 'current' : 'stale-or-missing';
  const currentQuality = qualitySnapshot.status === 'current' ? quality : {};
  const pilot = updatePublicationPilot(read(root,'reviews/automatic-publication-pilot.json',null),shareablePilotQueue(pending,queue),
    {now,event,runId:process.env.GITHUB_RUN_ID,sha:process.env.GITHUB_SHA});
  const prior = read(root,'reviews/server-operations-report.json',null);
  const feedback = read(root,'docs/deal-review-feedback.json',null);
  let westfield = summarizeWestfieldCoverage(null, now);
  const [publicFeed, sources, ledger] = await Promise.all([
    feedback ? probeLiveFeed(request, { includeReceipts:true, includeRowDigest:true }) : { status:'not-checked' },
    monitorSources({
      readJson: file => {
        const data = read(root,file,null);
        if (file === 'docs/deals-pending-member-benefits.json') westfield = summarizeWestfieldCoverage(data?.centreReport?.westfield, now);
        return data;
      },
      readWorkflow: file => {
        try { return fs.readFileSync(path.join(root,'.github/workflows',file),'utf8'); }
        catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
      },
      previous: prior?.sources || [], now, request, env: sourceEnv,
    }),
    readCreditLedger(request),
  ]);
  const baseline = read(root,'reviews/source-publication-baseline.json',null);
  const sourceYield = sourcePublicationYield(feedback, publicFeed, prior?.sourceYield, now, baseline);
  const added = prior?.liveIds ? live.filter(d => !prior.liveIds.includes(d.id)).map(d => d.id) : null;
  const maintenance = read(root,'docs/automatic-deal-maintenance-report.json',{});
  const sourceRecovery = { total:queue.length, uniqueIds:new Set(queue.map(row=>row.id)).size,
    auditMode:'fresh-offline-check', byPriority:countBy(queue.map(row=>row.priority)),
    byPhotoRecovery:countBy(queue.flatMap(row=>row.photoRecovery ? [row.photoRecovery.status] : [])),
    bySource:countBy(queue.map(row=>row.source)), rows:queue };
  const enrichment = buildEnrichmentQueue(live,maintenance,read(root,'reviews/maintenance-source-report.json',{}),now);
  const reviewPack=buildPublicationReviewPack(live,pending,queue,{now,pilot});
  const mapRows=live.map(deal=>({id:deal.id,...reviewDealMap(deal,mapContext)}));
  const lastScheduledQualitySlot = qualitySlotReceipt(prior?.lastScheduledQualitySlot,
    event === 'schedule' || event === 'workflow_run' || (event === 'workflow_dispatch' && sourceEnv.QUALITY_RECOVER_DUE_ONLY === 'true')
      ? scheduledSlot : '', now);
  const report = { version:1, checkedAt:now.toISOString(), lastScheduledQualitySlot, liveCount:live.length, liveIds:live.map(d=>d.id),
    addedSincePreviousObservedFeed:added, addedAreNotAttributedToThisJob:true,
    qualitySnapshot,
    sourceRecovery, enrichment, editorialRevisit:buildEditorialRevisit(live,pending,{now,
      photoCache: read(root,'reviews/generated-deal-images.json',null)}),
    maintenance:{ checkedAt:maintenance.checkedAt, corrected:maintenance.corrected || [], hidden:maintenance.hidden || [], ai:maintenance.ai || null },
    missingInformation:currentQuality.live?.filter(r=>r.requiresReview) || [],
    images:{ status:qualitySnapshot.status, checkedAt:qualitySnapshot.checkedAt,
      shared:currentQuality.sharedWebsiteImages || [], review:currentQuality.live?.filter(r=>r.websitePhoto?.status === 'needs-review').map(r=>r.id) || [],
      native:currentQuality.nativeContracts||{status:'requires-native-contract-audit'},
      nativeSelection:currentQuality.nativeSelection||{status:'missing-current-quality-audit',reviewedPlatformImages:0},
      nativeReview:currentQuality.live?.filter(r=>Object.values(r.nativePhoto?.platforms||{}).some(p=>p.status==='needs-review')
        || (r.nativePhoto?.originalPhoto && r.nativePhoto.originalPhoto.status!=='visual-match')).map(r=>({id:r.id,review:r.nativePhoto}))||[] },
    publicationPilot:{ status:pilot.status, sampled:pilot.samples.length, independentlyReviewed:pilot.evaluatedCases, regularRuns:pilot.regularRuns.length,
      evaluation:pilot.evaluation,currentReviewPackCases:reviewPack.cases.length,automaticPublicationEnabled:false },
    redemptions:redemptionSummary(live,read(root,'reviews/deal-redemptions.json',null),now),
    map:{checkedAt:now.toISOString(),feedHash:hash(live),auditMode:'fresh-offline-check',
      byStatus:countBy(mapRows.map(r=>r.status)),reviewNeeded:mapRows.filter(r=>!['mapped','online-only'].includes(r.status))},
    blog:{...read(root,'reviews/server-blog-report.json',{status:'not-run',automaticPublicationEnabled:false,localBlogReplacementReady:false}),
      lastPublicReceipt:read(root,'reviews/server-blog-public-receipt.json',null)},
    sources, westfield,
    credits:creditSnapshot(ledger,loadAiCreditPolicy(),now),
    routing:Object.fromEntries(['extract','vision','editor','review'].map(role=>[role,modelForTask(role)])),
    routingReasoningEffort:'max',routingReasoningMode:'pro',routingScope:'default-new-requests',
    routingExecutionProfiles:{default:executionProfileSettings(),
      [LIVE_DEAL_REVIEW_EXECUTION_PROFILE]:{...executionProfileSettings(LIVE_DEAL_REVIEW_EXECUTION_PROFILE),
        model:'gpt-6.2-sol',transport:'background-responses'}},
    sourceYield,
    campaignAudit:campaignReport(live,pending,publicFeed,prior?.campaignAudit,now),
    slack:{ newlyDelivered:null, status:'not-proven-by-this-report', reason:'Only actual message IDs/run-linked receipts count, never candidate counts.' } };
  const markdown = `# FreeFinder Betriebsbericht\n\nStand: ${report.checkedAt}\n\n- ${live.length} Live-Angebote; ${queue.length} nicht-live Entwuerfe geprueft.\n- ${added === null ? 'Erste Bestandsaufnahme' : added.length+' neue IDs seit letzter Bestandsaufnahme'}; keine automatische Erfolgszuordnung.\n- ${queue.filter(r=>r.priority==='human-review-ready').length} Entwuerfe ohne formale Pruefluecke, weiterhin menschliche Freigabe.\n- Pilot: ${pilot.samples.length} Faelle gesammelt, ${pilot.evaluatedCases} unabhaengig bewertet, ${pilot.regularRuns.length} regulaere Qualitaetslaeufe beobachtet. Automatische Freigabe AUS.\n- Zugestellte und veröffentlichte Angebote nach Quelle stehen unten im Abschnitt Ertrag je Quelle.\n- ${formatCreditSummary(report.credits)}\n\n## Naechste Schritte\n\n${Object.entries(report.sourceRecovery.byPriority).map(([key,n])=>'- '+key+': '+n).join('\n')}\n`;
  if(apply) {
    for(const [file,value] of [['server-operations-report.json',report],['automatic-publication-pilot.json',pilot],
      ['automatic-publication-review-pack.json',reviewPack]]) fs.writeFileSync(path.join(root,'reviews',file),JSON.stringify(value,null,2)+'\n');
    const native=report.images.nativeSelection;
    const imageSummary=qualitySnapshot.status==='current'
      ? nativeImageSummary(native)
      : '\n## Native Bilder\n\n- Aktueller Pruefstand fehlt; historische Bildzaehler werden nicht als heutiges Ergebnis ausgegeben. Keine Entwarnung oder bestaetigte Bildqualitaet.\n';
    const freshnessSummary=`\n## Aktualitaet\n\n- Entwurfsregeln frisch und lokal geprueft, ohne Modell- oder Quellenaufruf. ${report.sourceRecovery.uniqueIds} unterschiedliche IDs in ${queue.length} Eintraegen; doppelte IDs bleiben Prueffaelle.\n- Live-/Bildpruefstand: ${qualitySnapshot.status}; letzte Pruefung ${qualitySnapshot.checkedAt || 'unbekannt'}. Bei veraltetem Stand sind leere Hinweisliste und Bildzaehler KEIN Entwarnungsnachweis.\n`;
    const readinessSummary=`\n## Freigabe und Einloesung\n\n- ${pilot.evaluation.currentSamples} Pilotfaelle aktuell, ${pilot.evaluation.archivedSamples} fruehere Pruefstaende unveraendert archiviert. Keine alten Bewertungen uebernehmen.\n- Aktueller, unbewerteter Pruefbogen: ${reviewPack.cases.length} Faelle; reviews/automatic-publication-review-pack.json. Keine unabhaengige menschliche Bewertung erfunden.\n- Quellengepruefte Einloese-/Buchungswege: ${report.redemptions.sourceReviewedRoutes} von ${live.length}; ${report.redemptions.unconfirmedReviews} ausdruecklich unbestaetigte, ${report.redemptions.missingReviews} fehlende aktuelle Einloesepruefungen. Besuchsinfos sind keine Gutscheine; ein Buchungslink bestaetigt keinen aktuellen Flugpreis.\n- Karte frisch lokal geprueft: ${JSON.stringify(report.map.byStatus)}.\n`;
    const text = markdown + imageSummary + freshnessSummary + formatEditorialRevisit(report.editorialRevisit) + readinessSummary + formatRecoveryQueues(sourceRecovery, enrichment)
      + formatSourceOperations(sources) + formatWestfieldCoverage(westfield) + formatSourcePublicationYield(sourceYield) + formatCampaignReport(report.campaignAudit);
    fs.writeFileSync(path.join(root,'reviews/server-operations-report.md'),text);
    if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,text);
  }
  return report;
}

if(process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report=await writeOperationsReport({apply:!process.argv.includes('--read-only')});
  console.log(JSON.stringify({live:report.liveCount,queue:report.sourceRecovery.byPriority,pilot:report.publicationPilot,credits:report.credits},null,2));
}
