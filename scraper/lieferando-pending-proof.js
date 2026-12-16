import { createHash } from 'node:crypto';
import { isSealedTextDraft } from './recover-text-photo-approval.js';
import { lieferandoClaimHash, lieferandoEditHash } from './lieferando-offer-validity.js';
import { lieferandoDiscoveryUrlFor } from './lieferando-discovery-evidence.js';
import { moderationReasonForDeal } from './deal-moderation-utils.js';

// First recorded reaction scans, not the later retry times. These three input
// hashes match the diagnostic discovery receipts from 2026-12-16. They identify
// a question to ask the source, never permission to publish or proof of a rate.
const originals = new Map([
  // 1c7dc46e1dad4a10907579309a9fa63149c8c8ed
  ['fc4g-is85ar', ['2026-12-14T15:18:27.000Z', 'bbd122da5bc54ba9c156bfaf93b9b379df70f966a899dfb0d70b77eb8268534e']],
  // 5a14878b96ea6943c80ff3b7b14b8e74dfbadfbd
  ['fc4g-smgjv2', ['2026-12-14T15:19:12.000Z', '80ebb329a019a5c1a12cfc18b405316533fa38ca884f032e5904f044cea1afca']],
  // d1bba90c465b7396cce8b2d27f0bd728d846454f
  ['g2-cfa7vh', ['2026-12-15T08:09:04.000Z', '40f0ad7b297a549528fc74cc56d8f527f5cfe682cbfe84ead588168d0b9c25e4']],
]);
const originalFields = ['id','brand','url','title','description','source','category','expires','expiresOriginal',
  'expiryKind','address','distance','location','postalCode'];
const day = 86400000;

// Reproduce the original claim, including absent optional fields. The photo
// replacement timestamp is a new card identity, not a manual change of terms.
export function pendingLieferandoClaim(d) {
  const record = originals.get(d?.id);
  if (!record || !isSealedTextDraft(d) || d.imageApprovalRequired !== true || d.slackFormEditTs !== d.slackTs
    || d.editedInSlack || d.slackEditedAt || d.lastSlackEditTs || d.liveEditedAt || d.slackEditedFields?.length
    || d.liveEditedFields?.length || d.photoUrl || d.approvedDealImage || d.generatedDealImage || d.imageApprovalContextHash
    || d.submissionId || d.communityPhotoRefresh || d.communitySingleApproval || d.forceKeep || d.liveForceKeep
    || d.approvedAt || d.publishedAt || d.approvalBlock || d.pipelineLifecycle?.stage !== 'slack-sent'
    || d.pipelineLifecycle.publishedAt || d.pipelineLifecycle.manualDecision || d.pipelineLifecycle.manualDecisionAt
    || d.pipelineLifecycle.manualDecisionUser || d.latitude != null || d.longitude != null) return null;
  const [approvedAt, hash] = record;
  const claim = Object.fromEntries(originalFields.map(key => [key, d[key]]));
  claim.approvedAt = approvedAt;
  // The card says "1160 Wien (Thaliastraße)". The Vienna merchant directory,
  // node/9860874733, tightens the match to that exact branch, never 1030.
  if (d.id === 'g2-cfa7vh') claim.address = 'Thaliastraße 116 1160 Wien';
  return lieferandoClaimHash(claim) === hash ? claim : null;
}

function hasApproval(d, claim, events, now) {
  const ts = d.pendingDealImage.supersedesSlackMessageTs;
  const history = events.filter(e => e?.dealId === d.id || e?.slackTs === ts || e?.slackTs === d.slackTs);
  const [event] = history;
  return history.length === 1 && event.dealId === d.id && event.slackTs === ts && event.slackThreadTs === d.slackThreadTs
    && event.url === d.url && event.brand === d.brand && event.title === d.title && event.decision === 'approved'
    && event.decisionSource === 'reaction-scan' && event.publicationStatus === 'validator-blocked'
    && event.validationReasons?.length === 1 && event.validationReasons[0] === 'Bildfreigabe ausstehend: Ein passendes Produktfoto fehlt.'
    && Date.parse(claim.approvedAt) <= Date.parse(event.decidedAt) && Date.parse(event.decidedAt) < Number(d.slackTs) * 1000
    && Number(d.slackTs) * 1000 <= +now;
}

// Only continue the existing, independently clocked receipt. A missing or
// malformed checkpoint must never silently open a fresh request allowance.
function canContinue(claim, cache, now) {
  const row = cache.lieferandoOffers?.[claim.id];
  const url = lieferandoDiscoveryUrlFor(claim);
  const endpoint = cache.entries?.[url];
  if (!row || !url || endpoint?.url !== url) return false;
  const { receiptHash, ...unsigned } = row;
  return receiptHash === createHash('sha256').update(JSON.stringify(unsigned)).digest('hex')
    && row.version === 1 && row.sourceKind === 'lieferando-discovery-offer-v1'
    && row.dealId === claim.id && row.sourceUrl === claim.url && row.brand === claim.brand
    && row.approvedAt === claim.approvedAt && row.claimHash === lieferandoClaimHash(claim)
    && row.editHash === lieferandoEditHash(claim) && Date.parse(row.checkedAt) > Date.parse(claim.approvedAt)
    && [row, endpoint].every(x => Date.parse(x.checkedAt) <= +now && Date.parse(x.nextAttemptAt) >= Date.parse(x.checkedAt) + day);
}

export function pendingLieferandoProofs({ drafts, events, moderation, active, recovery, edits, cache, now }) {
  if (!Array.isArray(events) || !['blockedIds','blockedUrls','blockedProviders','blockedText','hiddenDeals']
    .every(k => Array.isArray(moderation?.[k]))) return [];
  const claims = [];
  for (const d of drafts) {
    const claim = pendingLieferandoClaim(d);
    if (!claim || !['ok','warning'].includes(d.validity?.status) || d.validity.reasons?.length
      || !hasApproval(d, claim, events, now) || !canContinue(claim, cache, now)) continue;
    const matches = x => x?.id === d.id || x?.url === d.url || x?.slackTs === d.slackTs
      || x?.slackTs === d.pendingDealImage.supersedesSlackMessageTs;
    if (drafts.filter(matches).length !== 1 || active.some(matches) || recovery.some(r => matches(r) || matches(r.originalDeal))
      || edits.some(e => e.dealId === d.id || e.url === d.url) || moderationReasonForDeal(d, moderation)
      || moderationReasonForDeal({ ...d, slackTs: d.pendingDealImage.supersedesSlackMessageTs }, moderation)) continue;
    claims.push(claim);
  }
  return claims;
}
