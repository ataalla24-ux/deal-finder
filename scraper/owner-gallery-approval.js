import path from 'node:path';
import { readUnlabelledCatalogPhoto } from './owned-catalog-photos.js';
import { photoDigest, photoSubjectHash } from '../scripts/deal-photo-contract.mjs';

const grants = new Map([
  ['g2-105k1g7', { brand:'Haveli Express', url:'https://www.haveli-express.at/', card:'1796505349.082189',
    thread:'1796505346.048339', key:'indian-meal', hash:'63665721b622245ad180762fb68855d9ab82043d2eb0a02ae0a22f79b3cc1cf2',
    terms:[/20\s*%/,/abhol/i] }],
  ['meta-ig-17985483531004896', { brand:'Freiherz', url:'https://www.instagram.com/p/DgfikGWMXMf/', card:'1796319007.657359',
    thread:'1796319007.495139', key:'family-lunch', hash:'04a6c4ef8dd866ed815f2cadf6cb5f85b8cb34b1b37716eeb3fd371b51373d1b',
    terms:[/kind/i,/sonntag/i,/(?:12|zwölf)/i] }],
]);

// The owner designated these already checked text cards for hand-selected,
// unlabelled gallery artwork. This is separate from Slack photo approval;
// never simulate a photo receipt or make it a fallback for other deals.
export function ownerGalleryGrant(deal, now) {
  const grant = grants.get(deal?.id);
  if (!grant || !Number.isFinite(+now) || +now < Date.parse('2026-12-08T18:30:15Z')
    || +now >= Date.parse('2026-12-31T23:00:00Z')
    || deal.brand !== grant.brand || deal.url !== grant.url || deal.category !== 'essen'
    || deal.slackTs !== grant.card || deal.slackThreadTs !== grant.thread
    || Number(deal.slackFormEditTs || 0) > Number(grant.card)
    || deal.validUntil !== '2026-12-31' || !['ok','warning'].includes(deal.validity?.status)
    || deal.imageApprovalRequired !== true || deal.pendingDealImage || deal.photoUrl || deal.approvedDealImage
    || deal.pipelineLifecycle?.stage !== 'manually-approved' || deal.pipelineLifecycle.manualDecision !== 'approved'
    || deal.pipelineLifecycle.manualDecisionUser !== 'U0AF1SYRBQD'
    || !Number.isFinite(Date.parse(deal.pipelineLifecycle.manualDecisionAt))
    || Date.parse(deal.pipelineLifecycle.manualDecisionAt) > +now
    || !grant.terms.every(term=>term.test(`${deal.title} ${deal.description}`))) return null;
  return grant;
}

export async function prepareOwnerGalleryImage(deal, {root, now, checkPreview}) {
  const grant = ownerGalleryGrant(deal, now);
  if (!grant) return deal;
  try {
    const asset = readUnlabelledCatalogPhoto(root,grant.key);
    if (!asset || asset.sha256 !== grant.hash || !await checkPreview(asset)) return deal;
    const { prepareOriginalPhoto, writePreparedOriginalPhoto } = await import('../scripts/original-deal-photo.mjs');
    const { loadLiveDealEditStore, upsertLiveDealEdit, saveLiveDealEditStore } = await import('../scripts/live-deal-edits-lib.mjs');
    const editsPath = path.join(root,'docs/live-deal-edits.json');
    const edits = loadLiveDealEditStore(editsPath);
    const existing = edits.edits.find(edit=>edit.dealId === deal.id);
    if (existing?.hidden || existing?.restoreDeal || existing && Object.hasOwn(existing,'photoUrl')) return deal;
    const photoUrl = `https://freefinder.at/assets/approved-deal-photos/${photoDigest(deal.id).slice(0,16)}-${asset.sha256}.jpg`;
    const approvedDealImage = {version:1, status:'locked', kind:'editorial-illustration',
      catalogVersion:2, assetKey:grant.key, sha256:asset.sha256, photoUrl, approvedAt:now.toISOString()};
    const result = {...deal,photoUrl,approvedDealImage};
    const prepared = await prepareOriginalPhoto(result,{
      dealId:deal.id,sourceURL:asset.previewURL,rights:'owned-original',
      rightsEvidence:`FreeFinder owned, unlabelled gallery motif ${grant.key}; catalog source ${asset.sourceSha256}. Owner delegated this visual selection separately from Slack.`,
      reviewedBy:'FreeFinder editorial review (owner gallery authorization)',kind:'editorial-illustration',
      showsActualProduct:false,showsIllustratedProduct:true,matchesOffer:true,cropChecked:true,
    },asset.bytes,now,{reuseNormalizedBytes:true});
    if (prepared.review.photoUrl !== photoUrl || prepared.review.sha256 !== asset.sha256) return deal;
    prepared.review.ownedCatalog = {version:2,assetKey:grant.key,imageSha256:asset.sha256,sourceSha256:asset.sourceSha256};
    writePreparedOriginalPhoto(root,prepared);
    saveLiveDealEditStore(editsPath,upsertLiveDealEdit(edits,{...existing, dealId:deal.id, photoUrl,approvedDealImage,
      photoSubjectHash:photoSubjectHash(result),editedBy:'FreeFinder owner-authorized gallery'},now.toISOString()),now.toISOString());
    return result;
  } catch (error) {
    console.warn(`Owner gallery review held for ${deal.id}: ${error.message}`);
    return deal;
  }
}
