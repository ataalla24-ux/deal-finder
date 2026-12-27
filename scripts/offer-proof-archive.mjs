import { createHash } from 'node:crypto';
import { privateCommunityRow } from './community-public-boundary.mjs';
import { offerFacts } from './offer-proof-normalization.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const approved = proof => ['original','current'].includes(proof.level);
const body = d => [d.id,d.brand,d.url,d.title,d.description,d.address,d.type,d.category,d.validFrom,d.validUntil,d.validOn,d.expires,
  d.price,d.originalPrice,d.discount,d.discountPercent,d.conditions,d.minimumSpend,d.couponCode,d.redemption,d.evidence,
  d.metaGraphMediaId,d.metaGraphCaption,d.metaGraphVerifiedAt,d.sourceAccountType,d.ownerUsername,d.merchantUsername,
  d.approvedAt,d.approvedExpiryEvidence,d.sourcePublishedAt,d.pipelineLifecycle?.manualDecisionAt,d.pipelineLifecycle?.publishedAt];
const entryKey = record => hash([record.receipt,record.fingerprint,record.graph,record.change,record.observation,record.observedAt]);
function validate(row) {
  const {checksum,...payload} = row || {};
  if (payload.version !== 1 || !digest(payload.receipt) || !digest(payload.fingerprint)
    || entryKey(payload) !== payload.key || checksum !== hash(payload)) throw Error('Damaged private offer archive');
}

// Keep exact references to the original public feed fields and independent
// corroboration, never request URLs, private submissions or user identities.
// The posted text already lives in the versioned feed. Only reconstruct a
// graph read if those exact bytes are still available, including the caption.
function observation(d, latest, proof) {
  if (!latest || !/^instagram-(?:merchant|corroborated-account)-caption$/.test(proof.kind) || !approved(proof)
    || latest.caption !== d.metaGraphCaption || latest.isRepost !== false || latest.mediaId !== d.metaGraphMediaId
    || latest.sourceAccountType !== 'merchant' || !Array.isArray(latest.sourceNames)
    || !latest.sourceNames.every(s=>typeof s === 'string' && /^[@#][\p{L}0-9._]{1,60}$/u.test(s))
    || !latest.sourceTypes?.every(type=>['account','hashtag'].includes(type))) return null;
  return { mediaId:latest.mediaId, postKey:latest.postKey, captionHash:hash(latest.caption),
    sourceAccountType:'merchant', ownerUsername:latest.ownerUsername, isRepost:false,
    sourceNames:latest.sourceNames, sourceTypes:latest.sourceTypes, graphAccepted:latest.graphAccepted,
    graphRejection:latest.graphRejection || '', blockingReason:latest.blockingReason || '',
    sourcePublishedAt:latest.sourcePublishedAt, sourcePublishedAtSource:latest.sourcePublishedAtSource,
    verifiedAt:latest.verifiedAt };
}

export function openArchive(state, receipts) {
  const entries = state.offerArchives === undefined ? [] : state.offerArchives;
  if (!Array.isArray(entries)) throw Error('Invalid private offer archive');
  const keys = new Set(), lastGraph = new Map(), changedFares = new Map();
  function index(row) {
    const r = receipts.get(row.receipt);
    if (!r || r.claim.binding !== row.binding || keys.has(row.key)) throw Error('Unbound private offer archive');
    keys.add(row.key);
    const previous = lastGraph.get(row.binding);
    if (row.observation && (!previous || row.observedAt > previous.observedAt
      || row.observedAt === previous.observedAt && row.observation === 'unresolved')) lastGraph.set(row.binding,row);
    const fare = changedFares.get(row.binding);
    if (row.change && (!fare || fare.observedAt < row.change.observedAt)) changedFares.set(row.binding,row.change);
  }
  for (const row of entries) { validate(row); index(row); }
  state.offerArchives = entries;
  return {
    rejected(binding,latest) {
      const row = lastGraph.get(binding);
      return row?.observation === 'unresolved' && (!latest || !(Date.parse(latest.verifiedAt) > Date.parse(row.observedAt)));
    },
    graph(d, binding, now) {
      const row = lastGraph.get(binding), graph = row?.graph;
      if (!graph || privateCommunityRow(d) || row.fingerprint !== hash(body(d))
        || row.observation !== 'supported' || graph.captionHash !== hash(d.metaGraphCaption)
        || !(Date.parse(graph.verifiedAt) <= +now && Date.parse(row.recordedAt) <= +now)) return null;
      return { ...graph, url:d.url, caption:d.metaGraphCaption };
    },
    priorChange(binding) { return changedFares.get(binding); },
    append(d, receipt, latest, proof, now) {
      const hidden = privateCommunityRow(d);
      const graph = !hidden && observation(d,latest,proof) || null;
      const seen = !hidden && latest && /^https:\/\/(?:www\.)?instagram\.com\//.test(d.url);
      const record = { version:1, receipt:receipt.key, binding:receipt.claim.binding, fingerprint:hash(body(d)),
        // Resolve the original from the same commit that first added this key
        // to the ledger. No expiring CDN link, token or caption is copied.
        reference:hidden ? null : { path:'docs/deals.json', id:d.id, rowHash:hash(body(d)),
          postHash:typeof d.metaGraphCaption === 'string' ? hash(d.metaGraphCaption) : null,
          mediaHash:d.evidence?.media ? hash(d.evidence.media) : null },
        merchantHash:hidden ? null : hash(d.brand || ''), descriptionHash:hidden ? null : hash(d.description || ''),
        terms:hidden ? [] : offerFacts(d.description || '').tokens.slice(0,64),
        publication:!hidden && Number.isFinite(Date.parse(d.sourcePublishedAt)) ? new Date(d.sourcePublishedAt).toISOString() : null,
        // A later rejection supersedes an earlier account match even if both
        // reads have since disappeared from the rolling Graph evidence file.
        observedAt:seen ? (Date.parse(latest.verifiedAt) <= +now ? new Date(latest.verifiedAt).toISOString() : now.toISOString()) : null,
        observation:seen ? graph ? 'supported' : 'unresolved' : null,
        graph, change:proof.change || null };
      const key = entryKey(record);
      if (keys.has(key)) return;
      const payload = { ...record, key, recordedAt:now.toISOString() };
      const row = { ...payload,checksum:hash(payload) };
      index(row);
      entries.push(row);
    }
  };
}
