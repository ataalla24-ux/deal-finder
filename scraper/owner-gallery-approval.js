import path from 'node:path';
import { readUnlabelledCatalogPhoto } from './owned-catalog-photos.js';
import { photoDigest, photoSubjectHash } from '../scripts/deal-photo-contract.mjs';

import { exactOwnerGalleryCard } from './owner-gallery-offers.js';

// The owner designated these already checked text cards for hand-selected,
// unlabelled gallery artwork. This is separate from Slack photo approval;
// never simulate a photo receipt or make it a fallback for other deals.
export function ownerGalleryGrant(deal, now) {
  const grant = exactOwnerGalleryCard(deal);
  if (!grant || !Number.isFinite(+now) || +now < Date.parse(grant.earliest || '2026-12-08T18:30:15Z')
    || +now >= Date.parse(grant.latest || grant.day+'T23:00:00Z')
    || (grant.start && deal.validFrom !== grant.start)
    || (deal.validUntil || deal.validOn) !== grant.day || !['ok','warning'].includes(deal.validity?.status)
    || deal.imageApprovalRequired !== true || deal.pendingDealImage || deal.photoUrl || deal.approvedDealImage
    || !Number.isFinite(Date.parse(deal.pipelineLifecycle.manualDecisionAt))
    || Date.parse(deal.pipelineLifecycle.manualDecisionAt) > +now) return null;
  return grant;
}

export async function prepareOwnerGalleryImage(deal, {root, now, checkPreview}) {
  const grant = ownerGalleryGrant(deal, now);
  if (!grant) return deal;
  try {
    const asset = readUnlabelledCatalogPhoto(root,grant.key);
    if (!asset || asset.sha256 !== grant.hash) return deal;
    const pendingPagesPreview = ['nascheck-bubble-waffle','topfen-nougat-baellchen'].includes(grant.key)
      ? `https://raw.githubusercontent.com/ataalla24-ux/deal-finder/132c84b2261c951a3f5dbaada10e628aa914fd0a/docs/assets/deal-image-pilot/${asset.file}`
      : '';
    // A verified, immutable repository copy may precede the public site
    // deployment. Both routes require the same exact SHA and image type.
    if (!await checkPreview(asset) && !(pendingPagesPreview
      && await checkPreview({...asset,previewURL:pendingPagesPreview}))) return deal;
    const { prepareOriginalPhoto, writePreparedOriginalPhoto } = await import('../scripts/original-deal-photo.mjs');
    const { loadLiveDealEditStore, upsertLiveDealEdit, saveLiveDealEditStore } = await import('../scripts/live-deal-edits-lib.mjs');
    const editsPath = path.join(root,'docs/live-deal-edits.json');
    const edits = loadLiveDealEditStore(editsPath);
    const existing = edits.edits.find(edit=>edit.dealId === deal.id);
    if (existing?.hidden || existing?.restoreDeal || existing && Object.hasOwn(existing,'photoUrl')) return deal;
    const photoUrl = `https://freefinder.at/assets/approved-deal-photos/${photoDigest(deal.id).slice(0,16)}-${asset.sha256}.jpg`;
    const approvedDealImage = {version:1, status:'locked', kind:'editorial-illustration',
      catalogVersion:2, selectionVersion:5, assetKey:grant.key, sha256:asset.sha256, photoUrl, approvedAt:now.toISOString()};
    const result = {...deal,photoUrl,approvedDealImage};
    const prepared = await prepareOriginalPhoto(result,{
      dealId:deal.id,sourceURL:asset.previewURL,rights:'owned-original',
      rightsEvidence:`FreeFinder owned, unlabelled gallery motif ${grant.key}; catalog source ${asset.sourceSha256}. Owner delegated this visual selection separately from Slack.`,
      reviewedBy:'FreeFinder editorial review (owner gallery authorization)',kind:'editorial-illustration',
      showsActualProduct:false,showsIllustratedProduct:true,matchesOffer:true,cropChecked:true,
    },asset.bytes,now,{reuseNormalizedBytes:true});
    if (prepared.review.photoUrl !== photoUrl || prepared.review.sha256 !== asset.sha256) return deal;
    prepared.review.ownedCatalog = {version:2,selectionVersion:5,assetKey:grant.key,imageSha256:asset.sha256,sourceSha256:asset.sourceSha256};
    writePreparedOriginalPhoto(root,prepared);
    saveLiveDealEditStore(editsPath,upsertLiveDealEdit(edits,{...existing, dealId:deal.id, photoUrl,approvedDealImage,
      photoSubjectHash:photoSubjectHash(result),editedBy:'FreeFinder owner-authorized gallery'},now.toISOString()),now.toISOString());
    return result;
  } catch (error) {
    console.warn(`Owner gallery review held for ${deal.id}: ${error.message}`);
    return deal;
  }
}
