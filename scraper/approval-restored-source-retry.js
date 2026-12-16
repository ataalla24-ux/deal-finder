import { isolatedPhotoKey } from '../scripts/deal-photo-contract.mjs';
import { isSupportedIamstudentApprovalUrl } from './approval-iamstudent-source-evidence.js';
import { dealImageAssetKeyForSelection, previewSelectionVersion } from './deal-image-subject.js';
import { readUnlabelledCatalogPhoto } from './owned-catalog-photos.js';
import { ownerGalleryOffer } from './owner-gallery-offers.js';

const OLD_UNAVAILABLE_REASON = 'URL ungültig (Inhalt nicht mehr verfügbar)';
export const MISSING_PRODUCT_PHOTO = 'Bildfreigabe ausstehend: Ein passendes Produktfoto fehlt.';

// A late publisher rollback happens after the Slack worker has finished.
// Avoid retrying unchanged broken bindings on every tick. Direct reactions
// and rejections retain their existing handling. Other reasons stay separate.
export function isolatedPhotoRecovery(deal, now) {
  const block = deal?.approvalBlock;
  const reason = 'locked-photo-binding-invalid';
  if (!block?.photoFailureKey || !deal.slackTs || !deal.slackThreadTs
    || block.reasons?.length !== 1 || block.reasons[0] !== 'Bildfreigabe ausstehend: ' + reason
    || isolatedPhotoKey(deal,reason) !== block.photoFailureKey) return null;
  const checkedAt = Date.parse(block.checkedAt), due = Date.parse(block.retryAt);
  if (!(checkedAt <= +now && due > checkedAt && due <= checkedAt + 6*3600000)) return null;
  return {status:'photo-binding-invalid',retryNotBefore:due > +now ? block.retryAt : null};
}

// Inspect the exact, already notified hold locally on every fallback scan.
// The only decision here is when to look at the Slack card again. In particular
// a local JPEG is neither proof of its public bytes nor approval of a new photo.
export function productPhotoRecovery(deal, { now = new Date(), root = process.cwd(),
  automaticCandidates, generatedPhotos = process.env.FREEFINDER_GENERATED_DEAL_PHOTOS } = {}) {
  const block = deal?.approvalBlock;
  const automatic=process.env.FREEFINDER_AUTOMATIC_DEAL_PHOTOS==='1' && generatedPhotos==='0'
    && block?.notifiedSignature===JSON.stringify([3,MISSING_PRODUCT_PHOTO]);
  if (generatedPhotos === '1' || deal?.imagePreparationState !== 'product-image-missing'
    || !deal.slackTs || !deal.slackThreadTs || deal.imageApprovalRequired !== true
    || !block?.noticeTs || block.reasons?.length !== 1 || block.reasons[0] !== MISSING_PRODUCT_PHOTO
    || !automatic && block.notifiedSignature !== JSON.stringify([2, MISSING_PRODUCT_PHOTO])
    || deal.pipelineLifecycle?.manualDecision !== 'approved' || deal.pipelineLifecycle.stage === 'published'
    || deal.pipelineLifecycle.publishedAt || deal.publishedAt || deal.approvedAt
    || deal.pendingDealImage || deal.approvedDealImage || deal.photoUrl || deal.communityPhotoRefresh
    || !automatic && (String(deal.id).startsWith('community:') || deal.originSource === 'community-submission')
    || [deal.slackEditedFields, deal.liveEditedFields].some(fields => fields != null
      && (!Array.isArray(fields) || fields.includes('photoUrl')))
    || ownerGalleryOffer(deal)) return null;
  const checkedAt = Date.parse(block.checkedAt);
  if (!Number.isFinite(checkedAt) || !Number.isFinite(+now) || checkedAt > +now) return null;

  if (automaticCandidates?.has(deal.slackTs)) return {status:'preview-candidate',retryNotBefore:null};
  const key = dealImageAssetKeyForSelection(deal, { catalogVersion: 2, selectionVersion: previewSelectionVersion(deal) });
  if (key) {
    try {
      if (readUnlabelledCatalogPhoto(root, key)) return { status: 'preview-candidate', retryNotBefore: null };
    } catch { /* Missing or incomplete files remain held. */ }
  }
  // Keep the ordinary path available for edits and a periodic full recheck,
  // even when nothing in this checkout can satisfy the photo requirement.
  const edited = [deal.slackFormEditTs, deal.lastSlackEditTs].some(ts => Number(ts) * 1000 > checkedAt);
  const attempted = Date.parse(block.lastRetryAttemptAt);
  const due = Math.max(checkedAt, attempted <= +now ? attempted : 0) + 6 * 60 * 60 * 1000;
  return { status: key ? 'catalog-photo-unavailable' : 'product-image-missing',
    retryNotBefore: !edited && due > +now ? new Date(due).toISOString() : null };
}

// Slot eligibility only. The caller filters moderation first, then rereads the
// actual Slack reaction and runs the ordinary source, date and location checks.
export function isRestoredIamstudentApprovalRetry(deal, now = Date.now()) {
  if (!isSupportedIamstudentApprovalUrl(deal?.url)
    || deal?.pipelineLifecycle?.manualDecision !== 'approved') return false;
  const reasons = deal.approvalBlock?.reasons;
  if (!Array.isArray(reasons) || !reasons.length
    || !reasons.every(reason => reason === OLD_UNAVAILABLE_REASON)) return false;

  const currentTime = Number(now);
  if (!Number.isFinite(currentTime)) return false;
  const endValues = [deal.validUntil, deal.expires,
    ...(deal.expiryKind === 'single' ? [deal.validOn] : [])];
  for (const value of endValues) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value)) continue;
    // Retain the existing pending-queue date-only end-of-day convention.
    const end = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59.999Z` : value);
    if (!Number.isFinite(end) || end < currentTime) return false;
  }
  return true;
}
