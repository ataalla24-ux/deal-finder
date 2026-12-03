export function privateCommunityRow(row) {
  return /^community:/i.test(String(row?.id || row?.dealId || ''))
    || row?.originSource === 'community-submission' || Boolean(row?.submittedContent || row?.communityExtraction);
}

export function redactPublishedCommunityDraft(row) {
  const privateDraft = privateCommunityRow(row) || Boolean(row?.communityPhotoRefresh);
  const privateReviewer = row?.pipelineLifecycle && Object.hasOwn(row.pipelineLifecycle, 'manualDecisionUser');
  const privateDateReviewer = row?.communityDateReview && Object.hasOwn(row.communityDateReview, 'user');
  if (!privateDraft && !privateReviewer && !privateDateReviewer) return row;
  // Keep approval state and offer fields, not raw drafts or reviewer identities.
  const { submittedContent, communityExtraction, communityPhotoRefresh, communitySingleApproval, ...published } = row;
  if (privateReviewer) {
    const { manualDecisionUser, ...lifecycle } = row.pipelineLifecycle;
    published.pipelineLifecycle = lifecycle;
  }
  if (privateDateReviewer) {
    const { user, ...dateReview } = row.communityDateReview;
    published.communityDateReview = dateReview;
  }
  return published;
}
