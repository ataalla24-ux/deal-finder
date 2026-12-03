import {createHash} from 'node:crypto';
import {isCommunitySubmission} from './community-identity-utils.js';

const fields = ['id','brand','title','description','type','category','url','address','location','distance',
  'city','postalCode','validOn','validFrom','validUntil','expires','expiryKind','expiryDisplayText'];
const clean = value => String(value ?? '').replace(/\s+/g,' ').trim();
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function communityApprovalVersion(deal) {
  const sha = deal.pendingDealImage?.sha256 || deal.approvedDealImage?.sha256;
  if (!isCommunitySubmission(deal) || !/^[a-f0-9]{64}$/.test(sha || '')) return '';
  const route = deal.redemption || {};
  return hash([1,...fields.map(key => clean(deal[key])),sha,
    ...['details','url','mode','code','appName'].map(key => clean(route[key]))]);
}

export function communityApprovalVersionMatches(deal, expected=deal?.communitySingleApproval?.version) {
  return typeof expected === 'string' && /^[a-f0-9]{64}$/.test(expected)
    && communityApprovalVersion(deal) === expected;
}

export async function prepareSingleCommunityCard(deal,{validate,prepareImage,hasPreview,now=new Date()}={}) {
  if (!isCommunitySubmission(deal) || deal.slackTs) return {reason:'not-a-new-community-card'};
  // A preflight is not human approval; it cannot anchor a yearless date.
  const result = await validate(deal,now);
  let candidate = result.allowedDeals?.find(row => row.id === deal.id);
  if (!candidate) return {reason:result.results?.[0]?.decision?.reasons?.[0] || 'offer-verification-pending'};
  if (candidate.enrichmentPending || candidate.enrichmentFields?.length) return {reason:'incomplete-public-card'};
  candidate = await prepareImage(candidate);
  if (!hasPreview(candidate)) return {reason:'photo-preview-pending'};
  const version = communityApprovalVersion(candidate);
  if (!version) return {reason:'photo-binding-pending'};
  return {deal:{...candidate,communitySingleApproval:{version}}};
}
