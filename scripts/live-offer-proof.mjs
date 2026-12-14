import { createHash } from 'node:crypto';
import { privateCommunityRow } from './community-public-boundary.mjs';
import { selectLiveDealSourceProof } from './live-deal-source-consistency.mjs';
import { flightOfferProof } from './flight-offer-proof.mjs';
import { socialOfferProof } from './social-offer-proof.mjs';
import { loadProviderProofContext, providerOfferProof } from './provider-offer-proof.mjs';
import { evidenceMatchesTitle, merchantKey, offerFacts } from './offer-proof-normalization.mjs';

const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', dateStyle: 'short' });
const levels = ['current','original','partial','conflict'];
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const timestamp = value => typeof value === 'string' && /^20\d\d-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  && exactDate(value.slice(0,10)) && Number.isFinite(Date.parse(value));
const instant = (value, now) => timestamp(value) && Date.parse(value) <= +now;
const exactDate = value => typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
const partial = (reason, kind = 'unbound') => ({ level: 'partial', reason, kind });

export function proofCounts(rows) {
  const count = { current: 0, original: 0, partial: 0, conflict: 0 };
  for (const row of rows) {
    if (!levels.includes(row.level)) throw Error('Invalid source assessment');
    count[row.level]++;
  }
  return { ...count, open: rows.length - count.current, missingEvidence: count.partial };
}

function publicSource(sourceUrl) {
  try {
    const url = new URL(sourceUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.port
      || /(?:^|\.)(?:slack\.com|slack-files\.com|slack-edge\.com|localhost)$/.test(url.hostname)
      || !url.hostname.includes('.') || /^[0-9.]+$/.test(url.hostname)) return null;
    // Keep an exact reference without copying search parameters, private paths
    // or a social caption to the report. The live record supplies the link.
    return { origin: url.origin, urlHash: hash(sourceUrl) };
  } catch { return null; }
}

function boundText(deal, source, latest, now) {
  const key = deal.evidence?.merchantSourceKey;
  const normalized = !latest && !deal.approvedExpiryEvidence && deal.evidence?.source === 'official-merchant-page'
    && typeof key === 'string' && merchantKey(key) && merchantKey(key) === merchantKey(deal.brand);
  const selection = selectLiveDealSourceProof(normalized ? { ...deal, brand:key } : deal, latest, now);
  const proof = selection.proof;
  if (!proof) return partial(selection.reason);
  const merchant = proof.kind === 'bound-official-offer-card';
  if (merchant && merchantKey(deal.evidence?.merchantSourceKey) !== merchantKey(deal.brand)) return partial('merchant-key-mismatch');
  const current = proof.current && ['current-approved-source-page','bound-official-offer-card'].includes(proof.kind);
  // A dated approval receipt preserves the original, not the result of a GET.
  return { ...proof, level: current ? 'current' : 'original', fields: ['title','terms'],
    reason: current ? 'source-read-within-24h' : source.status === 'review' ? 'normalized-original' : 'source-original' };
}

function assess(deal, { now, source, latest, context, delivery, expiry, ...opts }) {
  if (source.status === 'confirmedConflict') return { kind: 'source', level: 'conflict', reason: source.reason };
  if (expiry?.eligible === true) return { kind:'expiry', level:'conflict', reason:'confirmed-expired' };
  if (deal.pipelineLifecycle?.manualDecision && deal.pipelineLifecycle.manualDecision !== 'approved'
    || deal.approvalBlock || deal.metaGraphBlockingReason || deal.metaGraphIsRepost || latest?.isRepost
    || latest?.isReshare || latest?.blockingReason && latest.blockingReason !== 'post-too-old'
    || ['invalid','blocked','expired'].includes(deal.validity?.status)) return partial('source-or-approval-blocked');
  if (source.issues.some(issue => issue.code !== 'source-claim-review')) return partial('period-or-copy-review');
  const today = day.format(now), end = deal.validUntil || deal.validOn;
  const displayDay = value => exactDate(value) ? value : timestamp(value) ? value.slice(0,10) : '';
  if (end && (!exactDate(end) || end < today)
    || deal.validFrom && (!exactDate(deal.validFrom) || end && deal.validFrom > end)
    || deal.validOn && deal.validUntil && deal.validOn !== deal.validUntil
    || deal.expires && (!displayDay(deal.expires) || displayDay(deal.expires) < today
      || end && displayDay(deal.expires) !== end || timestamp(deal.expires) && Date.parse(deal.expires) <= +now))
    return partial('period-needs-proof');
  let evidence;
  if (delivery && ['confirmed','changed'].includes(delivery.status)) {
    const p = delivery.provenance;
    evidence = { kind:'lieferando', level:'current', reason:'current-restaurant-offer', sourceUrl:p.sourceUrl,
      verifiedAt:p.checkedAt || p.verifiedAt, sourceHash:p.sourceHash || p.contentHash, fields:['restaurant','discount'] };
  }
  if (privateCommunityRow(deal)) {
    // Never use a community draft, attachment or personal submission as
    // corroboration. A separately captured merchant offer can stand on its own.
    const external = providerOfferProof(deal, { now, latest, context, root:opts.root });
    if (external?.kind !== 'independent-public-merchant-offer' || external.sourceUrl !== deal.url)
      return partial('community-draft-is-not-evidence');
    evidence = external;
  }
  const social = socialOfferProof(deal, { now, latest });
  if (latest?.blockingReason && !(social?.level === 'original' && social.reason === 'instagram-discovery-age-only'))
    return partial('instagram-discovery-age-unbound');
  evidence ||= social || flightOfferProof(deal, { now, ...opts })
    || providerOfferProof(deal, { now, latest, context, root:opts.root }) || boundText(deal, source, latest, now);
  if (evidence.level === 'partial') return evidence;
  if (!instant(deal.approvedAt, now) || !instant(evidence.verifiedAt, now) || !digest(evidence.sourceHash)
    || !publicSource(evidence.sourceUrl)) return partial('evidence-binding-incomplete', evidence.kind);
  if (deal.validity?.expiryDate && displayDay(deal.validity.expiryDate) !== end
    && !(evidence.fields?.includes('period') && instant(deal.validity.checkedAt,now)
      && Date.parse(deal.validity.checkedAt) < Date.parse(evidence.verifiedAt)))
    return partial('period-needs-proof',evidence.kind);
  if (evidence.text && !evidenceMatchesTitle(deal, evidence.text, now)) return partial('terms-not-covered', evidence.kind);
  if (source.status === 'review' && source.issues.length && !evidence.text) return partial('claims-or-conditions-need-review', evidence.kind);
  if (evidence.level === 'current' && +now - Date.parse(evidence.verifiedAt) >= 86400000)
    return { ...evidence, level:'original', reason:'source-older-than-24h' };
  if (evidence.level === 'current' && (deal.validOn > today || deal.validFrom > today))
    return { ...evidence, level:'original', reason:'future-period' };
  return evidence;
}

// Persist structured facts only. Separate what was published from what the
// source actually proved. Never use a receipt to issue an approval, edit a
// title, infer an expiry, revive a deal or mark a new observation as current.
function capture(deal, evidence, binding, now) {
  const privateInput = privateCommunityRow(deal) && evidence.kind !== 'independent-public-merchant-offer';
  const period = {};
  for (const key of ['validFrom','validUntil','validOn']) if (exactDate(deal[key])) period[key] = deal[key];
  const claim = { id:deal.id, binding, approvedAt:instant(deal.approvedAt, now) ? deal.approvedAt : null,
    source:privateInput ? null : publicSource(deal.url), period, titleHash:hash(deal.title || ''),
    titleFacts:privateInput ? [] : offerFacts(deal.title).tokens.slice(0,32) };
  const supported = ['current','original'].includes(evidence.level);
  const source = supported ? { kind:evidence.kind, ...publicSource(evidence.sourceUrl), sourceHash:evidence.sourceHash,
    fields:evidence.fields || ['title','terms'], facts:offerFacts(evidence.text).tokens.slice(0,64),
    ...(evidence.fareCents ? {fareCents:evidence.fareCents} : {}) } : null;
  const key = hash([claim,source]);
  const payload = { version:1, key, recordedAt:now.toISOString(), claim,
    evidence:source ? { ...source, verifiedAt:evidence.verifiedAt } : null };
  return { ...payload, checksum:hash(payload) };
}

function validateReceipts(receipts) {
  if (!Array.isArray(receipts) || new Set(receipts.map(r => r?.key)).size !== receipts.length) throw Error('Invalid offer receipt ledger');
  for (const row of receipts) {
    const { checksum, ...payload } = row || {};
    if (payload.version !== 1 || checksum !== hash(payload) || !digest(payload.key)
      || !digest(payload.claim?.binding)) throw Error('Damaged offer receipt');
  }
}

export function assessPublishedSources(deals, { now, root, sourceRows, sourceEvidence, state,
  delivery, expiry, pendingFlights, archivedFlights, binding }) {
  const context = loadProviderProofContext(root);
  const receipts = state.offerReceipts === undefined ? [] : state.offerReceipts;
  validateReceipts(receipts);
  const existing = new Map(receipts.map(r => [r.key,r]));
  const sources = new Map(sourceRows.map(r => [r.id,r]));
  const deliveries = new Map(delivery.assessments.map(r => [r.id,r]));
  const periods = new Map(expiry.assessments.map(r => [r.id,r]));
  const rows = deals.map(deal => {
    const latest = sourceEvidence.get(deal.id);
    let proof = assess(deal, { root, now, source:sources.get(deal.id), latest, context,
      delivery:deliveries.get(deal.id), expiry:periods.get(deal.id), pendingFlights, archivedFlights });
    const identity = binding(deal);
    // A verified, time-limited page can age out of the active maintenance map.
    // Reuse its original proof only if the underlying, successful observation
    // still matches the receipt. A failed or substituted read supersedes it.
    if (!latest && proof.reason === 'independent-bound-source-unavailable' && !privateCommunityRow(deal)) {
      const cached = context.maintenance?.entries?.[deal.url];
      if (cached?.status === 'verified' && cached.sourceKind === 'approval-source-caption' && cached.parserVersion === 4
        && cached.url === deal.url && cached.brand === deal.brand && cached.approvalSourceEvidence?.sourceUrl === deal.url
        && !cached.approvalSourceEvidence.blockingReason && instant(cached.checkedAt,now)
        && +now - Date.parse(cached.checkedAt) >= 86400000 && typeof cached.text === 'string'
        && cached.text === cached.approvalSourceEvidence.caption
        && createHash('sha256').update(cached.text).digest('hex') === cached.hash) {
        const prior = receipts.find(r => r.claim.binding === identity && r.evidence?.kind === 'current-approved-source-page'
          && r.evidence.urlHash === hash(deal.url) && r.evidence.sourceHash === cached.hash && instant(r.evidence.verifiedAt,now));
        if (prior && evidenceMatchesTitle(deal,cached.text,now))
          proof = { ...prior.evidence, level:'original', text:cached.text, sourceUrl:deal.url, reason:'source-older-than-24h' };
      }
    }
    // A later collector export drops previous flights from the search window.
    // Preserve only an identical, previously evidenced itinerary. A changed
    // fare, owner edit, negative observation or different approval cannot reuse it.
    if (proof.reason === 'flight-no-independent-quote' && !latest) {
      const prior = receipts.find(r => r.claim.binding === identity && r.evidence?.kind === 'ryanair-roundtrip'
        && r.evidence.urlHash === hash(deal.url) && r.evidence.fareCents === Math.round(deal.flight.price.value * 100)
        && instant(r.evidence.verifiedAt, now));
      if (prior) proof = { ...prior.evidence, level:'original', sourceUrl:deal.url, reason:'flight-historical-fare' };
    }
    const receipt = capture(deal,proof,identity,now);
    if (!existing.has(receipt.key)) {
      receipts.push(receipt);
      existing.set(receipt.key,receipt);
    }
    return { id:deal.id, level:proof.level, kind:proof.kind, reason:proof.reason, receipt:receipt.key,
      verifiedAt:receipt.evidence?.verifiedAt || null };
  });
  state.offerReceipts = receipts;
  return { version:1, ...proofCounts(rows), rows };
}
