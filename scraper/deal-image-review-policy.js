import {EMPTY_FOOD_SCENE_KEYS,foodFocusedDealImageAssetKey} from './deal-image-subject.js';

// A policy change never transfers the checkmark on an older photograph to its
// replacement. Only unpublished pending image reviews are eligible here.
export function isLabelledPendingDealImage(image) {
  return image?.sourceKind === 'generated-owned'
    || image?.sourceKind === 'owned-catalog' && (image.catalogVersion === undefined || image.catalogVersion === 1);
}

export function requiresUnlabelledPhotoReview(deal,{generatedPhotos=process.env.FREEFINDER_GENERATED_DEAL_PHOTOS}={}) {
  return generatedPhotos === '0' && deal?.imageApprovalRequired === true && Boolean(deal.slackTs)
    && deal.approvedDealImage?.status !== 'locked' && !deal.pipelineLifecycle?.publishedAt
    && deal.pipelineLifecycle?.stage !== 'published' && !deal.publishedAt
    && (isLabelledPendingDealImage(deal.pendingDealImage)
      || deal.pendingDealImage?.sourceKind === 'owned-catalog' && deal.pendingDealImage.catalogVersion === 2
        && deal.pendingDealImage.selectionVersion === undefined && EMPTY_FOOD_SCENE_KEYS.has(deal.pendingDealImage.key)
        && foodFocusedDealImageAssetKey(deal) !== deal.pendingDealImage.key);
}
