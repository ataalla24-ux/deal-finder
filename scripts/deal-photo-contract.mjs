import { createHash } from 'node:crypto';
import { ENRICHMENT_MODE, ENRICHMENT_NOTICE } from '../scraper/deal-enrichment-state.js';
import { dealImageAssetKey, dealImageAssetKeyForSelection, dealImageSubjectHash, reviewedPhotoHash } from '../scraper/deal-image-subject.js';

export const photoDigest = value => createHash('sha256').update(value).digest('hex');
// Scheduling only. This fingerprint never acts as proof of approval or
// permission, and it cannot be used to bind a replacement photo.
export function isolatedPhotoKey(deal, reason) {
  const img = deal.pendingDealImage;
  return photoDigest(JSON.stringify(['publication-photo-retry-v1',reason,
    ...['id','slackTs','url','brand','title','description','category','photoUrl','slackFormEditTs','lastSlackEditTs']
      .map(k => String(deal[k] ?? '').trim()),
    img?.subjectHash,img?.sha256,img?.key,img?.selectionVersion,img?.slackMessageTs,
    deal.evidence?.contentHash]));
}

// A reviewed headline change on this already published coupon keeps the
// original receipt. Never use an editorial alias to select a new preview.
function reviewedSalmonCouponSubject(deal, approved) {
  if (approved?.selectionVersion !== 8 || approved.assetKey !== 'fish-grilled-salmon'
    || approved.approvedAt !== '2026-12-16T20:50:36.022Z'
    || approved.sha256 !== '4f0958b0b377f011084ac300bf477396c6fc35ebb9c9e199ce4001879202de9f'
    || deal.id !== 'power-food-84e29363984e'
    || deal.title !== 'Lachsfilet, Beilage, 1 Softdrink 0,2l: mehr als 27% (Coupon)'
    || deal.pipelineLifecycle?.stage !== 'published' || deal.pipelineLifecycle.manualDecision !== 'approved'
    || deal.evidence?.sourceUrl !== deal.url || deal.evidence?.media?.review?.couponCode !== 'ATW187'
    || typeof deal.evidence?.textSample !== 'string'
    || photoDigest(deal.evidence.textSample) !== deal.evidence.contentHash) return null;
  const original = {...deal, title:'Lachsfilet vom Grill & Beilage + 1 Softdrink 0,2 l: Mehr als 27 % Rabatt'};
  // Re-run the exact campaign, original coupon card and expiry checks.
  if (dealImageAssetKeyForSelection(original, approved) !== approved.assetKey) return null;
  const subject = reviewedPhotoHash(original, approved.assetKey, approved);
  return subject === 'bed3ec030f8892f2f15c324d10bfda58885d726ab378b31f80324d91be6efef8' ? subject : null;
}

export function photoSubjectHash(deal) {
  const approved = normalizeApprovedDealImage(deal?.approvedDealImage,deal?.id,deal?.photoUrl);
  if (approved?.version === 2) return generatedPhotoSubjectHash(deal,approved);
  const selectedKey = dealImageAssetKeyForSelection(deal,approved || {});
  if (approved && approved.assetKey === selectedKey) return reviewedPhotoHash(deal,approved.assetKey,approved);
  const reviewedSubject = reviewedSalmonCouponSubject(deal, approved);
  if (reviewedSubject) return reviewedSubject;
  return photoDigest(JSON.stringify(['original-photo-subject-v1',
    ...['id','title','brand','description','category','url'].map(field=>String(deal?.[field]||'').trim())]));
}
export function disclosedPhotoDescription(description) {
  const text = String(description || '').trim();
  return /\bSymbol(?:bild|foto)\b/i.test(text) ? text : `${text} Symbolbild.`.trim();
}
export function approvedDealPhotoURL(value, dealId) {
  if (!dealId || typeof value !== 'string') return '';
  const owner = photoDigest(String(dealId)).slice(0, 16);
  return new RegExp(`^https://freefinder\\.at/assets/approved-deal-photos/${owner}-[a-f0-9]{64}\\.jpg$`).test(value) ? value : '';
}

export function inspectOriginalJPEG(bytes) {
  if (bytes.length < 4 || bytes.length > 1_500_000 || bytes.readUInt16BE(0) !== 0xffd8) throw new Error('JPEG required, at most 1.5 MB');
  let size;
  for (let offset = 2; offset + 4 < bytes.length;) {
    if (bytes[offset] !== 0xff) throw new Error('Invalid JPEG marker');
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) throw new Error('Invalid JPEG length');
    if (marker === 0xe1) throw new Error('Export a normalized JPEG without EXIF/GPS metadata first');
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (length < 8) throw new Error('Invalid JPEG dimensions');
      size = {width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5)};
    }
    offset += 2 + length;
  }
  if (!size || size.width < 600 || size.height < 400 || size.width > 6000 || size.height > 6000
      || size.width * size.height > 12_000_000) throw new Error('Expected 600x400 minimum, at most 12 megapixels');
  return size;
}

export function normalizeApprovedDealImage(raw, dealId, photoUrl) {
  if (!raw || ![1,2].includes(raw.version) || raw.status !== 'locked'
    || !['editorial-illustration','merchant-photo'].includes(raw.kind)
    || typeof raw.assetKey !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(raw.assetKey)
    || typeof raw.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(raw.sha256)
    || !approvedDealPhotoURL(raw.photoUrl,dealId) || raw.photoUrl !== photoUrl
    || !raw.photoUrl.endsWith(`-${raw.sha256}.jpg`)
    || typeof raw.approvedAt !== 'string' || !Number.isFinite(Date.parse(raw.approvedAt))) return null;
  if (raw.version === 2 && (raw.sourceKind !== 'generated-owned' || raw.kind !== 'editorial-illustration'
    || !validGeneratedHash(raw.generationKey) || !validGeneratedHash(raw.draftContextHash)
    || typeof raw.visualSubject !== 'string' || !raw.visualSubject.trim() || raw.visualSubject.length > 1200)) return null;
  if (/^auto-[a-f0-9]{64}$/.test(raw.assetKey) && (raw.version !== 2 || raw.assetKey !== 'auto-'+raw.generationKey)) return null;
  if (raw.catalogVersion !== undefined && (raw.catalogVersion !== 2 || raw.version !== 1 || raw.kind !== 'editorial-illustration')) return null;
  if (raw.selectionVersion !== undefined && (![3,4,5,6,7,8,9,10].includes(raw.selectionVersion) || raw.catalogVersion !== 2
    || raw.version !== 1 || raw.kind !== 'editorial-illustration')) return null;
  if (raw.selectionVersion===10 ? !raw.productProof || raw.productProof.key!==raw.assetKey
    || !/^[a-f0-9]{64}$/.test(raw.productProof.binding) : raw.productProof!==undefined) return null;
  return {version:raw.version,...(raw.selectionVersion===10?{productProof:raw.productProof}:{}),status:'locked',photoUrl:raw.photoUrl,sha256:raw.sha256,assetKey:raw.assetKey,
    kind:raw.kind,approvedAt:raw.approvedAt,...(raw.catalogVersion === 2 ? {catalogVersion:2} : {}),
    ...([3,4,5,6,7,8,9,10].includes(raw.selectionVersion) ? {selectionVersion:raw.selectionVersion} : {}),...(raw.version === 2 ? {sourceKind:'generated-owned',
      generationKey:raw.generationKey,draftContextHash:raw.draftContextHash,visualSubject:cleanGeneratedPhotoText(raw.visualSubject)} : {})};
}

const cleanGeneratedPhotoText = value => String(value ?? "").replace(/\s+/g," ").trim();
const validGeneratedHash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const validGeneratedTime = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const validGeneratedModel = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(value);
export const GENERATED_PHOTO_LABEL_BOUNDS = Object.freeze({left:428,top:320,width:224,height:54});
export const UNLABELLED_VISUAL_CHECKS = Object.freeze([
  'matchesSubject','specificEnough','noContradictions','cropComplete','noText','noLogos','notMisleading',
]);

// Separate dispatch identity and exact offer binding. A historical labelled
// asset cannot be used to satisfy an unlabelled job, even for the same text.
export function unlabelledPhotoKey(model,inputHash) {
  return photoDigest(JSON.stringify(['specific-deal-photo-v3-unlabelled',model,inputHash]));
}

// The local generation key and the final lock always cover the original
// description. For the model only, omit a merchant's reservation mailbox.
// Only a single, generic address on that merchant's own host is recognized.
export function reservationPhotoDescription(deal) {
  const d=deal?.description;
  if (typeof d!=='string' || typeof deal.url!=='string' || !/^merchant-web-[a-f0-9]{20}$/.test(deal.id)
    || d.length>16000 || d.split('@').length!==2 || !d.startsWith(deal.title+' ')) return null;
  let url;
  try {url=new URL(deal.url);} catch {return null;}
  if (url.protocol!=='https:' || url.username || url.password || url.port) return null;
  const match=d.match(/\bReservierung (?:unter|per E-Mail an) (?:info|reservierung|office)@([a-z0-9.-]+\.[a-z]{2,})(?= |$)/i);
  if (!match || match[1].toLowerCase()!==url.hostname.replace(/^www\./,'')) return null;
  const safe=d.replace(match[0],'Reservierung per E-Mail');
  if (/@|https?:|(?:\d[ /().-]*){7}/i.test(safe)) return null;
  return safe;
}

export function generatedPhotoInputHash(deal) {
  return photoDigest(JSON.stringify(['generated-photo-input-v1',
    ...['id','url','brand','category','title','description'].map(field => cleanGeneratedPhotoText(deal?.[field]))]));
}

export function generatedPhotoIdentityHash(deal) {
  return photoDigest(JSON.stringify(['generated-photo-identity-v1',
    ...['id','url','brand','category'].map(field => cleanGeneratedPhotoText(deal?.[field]))]));
}

// projectEnrichmentDeal adds a display-only notice after approval. Recover
// the locked input only on public replay, never for a draft or new grant.
function lockedPhotoInput(deal, image) {
  if (deal?.approvalPublicationMode !== ENRICHMENT_MODE || deal.enrichmentPending !== true
    || !Array.isArray(deal.enrichmentFields) || !deal.enrichmentFields.includes('description')
    || deal.pipelineLifecycle?.stage !== 'published' || deal.pipelineLifecycle.manualDecision !== 'approved'
    || typeof deal.description !== 'string' || !deal.description.startsWith(ENRICHMENT_NOTICE)
    || image?.version !== 2 || image.assetKey !== 'auto-'+image.generationKey) return deal;
  const lock = normalizeApprovedDealImage(deal.approvedDealImage,deal.id,deal.photoUrl);
  if (lock?.version !== 2 || lock.draftContextHash !== (image.draftContextHash || image.inputHash)
    || lock.generationKey !== image.generationKey || lock.assetKey !== image.assetKey
    || lock.photoUrl !== image.photoUrl || lock.sha256 !== image.sha256 || lock.visualSubject !== image.visualSubject) return deal;
  const description = deal.description.slice(ENRICHMENT_NOTICE.length);
  if (!description || description !== description.trimStart() || description.startsWith(ENRICHMENT_NOTICE.trimEnd())) return deal;
  const original = {...deal,description};
  return generatedPhotoInputHash(original) === lock.draftContextHash ? original : deal;
}

export function generatedPhotoSubjectHash(deal, image) {
  if (!validGeneratedHash(image?.generationKey) || !validGeneratedHash(image?.draftContextHash || image?.inputHash)
    || typeof image?.visualSubject !== 'string' || !image.visualSubject.trim() || image.visualSubject.length > 1200) return '';
  if (image.assetKey === 'auto-'+image.generationKey) {
    if ((image.draftContextHash || image.inputHash) !== generatedPhotoInputHash(lockedPhotoInput(deal,image))) return '';
  } else if (image.assetKey !== dealImageAssetKey(deal)) return '';
  return photoDigest(JSON.stringify(['generated-photo-subject-v1',generatedPhotoIdentityHash(deal),
    image.assetKey,image.generationKey,image.draftContextHash || image.inputHash,cleanGeneratedPhotoText(image.visualSubject)]));
}

export function normalizeGeneratedPhotoDraft(raw, deal) {
  if (!raw || ![1,2].includes(raw.version) || raw.sourceKind !== 'generated-owned'
    || !validGeneratedHash(raw.generationKey) || !validGeneratedHash(raw.inputHash) || !validGeneratedHash(raw.identityHash)
    || !validGeneratedHash(raw.sha256) || !validGeneratedHash(raw.promptHash) || !validGeneratedModel(raw.model)
    || typeof raw.visualSubject !== 'string' || !raw.visualSubject.trim() || raw.visualSubject.length > 1200
    || typeof raw.assetKey !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(raw.assetKey)
    || !validGeneratedTime(raw.generatedAt) || typeof raw.photoUrl !== 'string'
    || !/^https:\/\/freefinder\.at\/assets\/approved-deal-photos\/[a-f0-9]{16}-[a-f0-9]{64}\.jpg$/.test(raw.photoUrl)
    || !raw.photoUrl.endsWith(`-${raw.sha256}.jpg`)) return null;
  if (raw.version === 2 && (raw.generationKey !== unlabelledPhotoKey(raw.model,raw.inputHash)
    || raw.assetKey !== 'auto-'+raw.generationKey)) return null;
  if (raw.version === 1 && /^auto-[a-f0-9]{64}$/.test(raw.assetKey)) return null;
  if (deal && (raw.identityHash !== generatedPhotoIdentityHash(deal)
    || (raw.version === 2 ? raw.inputHash !== generatedPhotoInputHash(deal) : raw.assetKey !== dealImageAssetKey(deal))
    || !raw.photoUrl.includes(`/${photoDigest(String(deal.id)).slice(0,16)}-`))) return null;
  return {version:raw.version,sourceKind:'generated-owned',generationKey:raw.generationKey,inputHash:raw.inputHash,
    identityHash:raw.identityHash,photoUrl:raw.photoUrl,sha256:raw.sha256,assetKey:raw.assetKey,
    visualSubject:cleanGeneratedPhotoText(raw.visualSubject),promptHash:raw.promptHash,model:raw.model,generatedAt:raw.generatedAt};
}

export function generatedPhotoDraftMatches(deal, draft) {
  const normalized = normalizeGeneratedPhotoDraft(draft,deal);
  return Boolean(normalized && normalized.inputHash === generatedPhotoInputHash(deal));
}

export function generatedPhotoApproval(deal, draft, approvedAt = new Date(), {allowCopyEnrichment=false}={}) {
  const normalized = normalizeGeneratedPhotoDraft(draft,deal);
  const at = approvedAt instanceof Date ? approvedAt.toISOString() : approvedAt;
  if (!normalized || !validGeneratedTime(at) || !allowCopyEnrichment && !generatedPhotoDraftMatches(deal,normalized)) {
    throw Error('generated-photo-approval-context-mismatch');
  }
  return {version:2,status:'locked',sourceKind:'generated-owned',photoUrl:normalized.photoUrl,
    sha256:normalized.sha256,assetKey:normalized.assetKey,kind:'editorial-illustration',approvedAt:at,
    generationKey:normalized.generationKey,draftContextHash:normalized.inputHash,visualSubject:normalized.visualSubject};
}

// Both the immutable artifact checkpoint and the final post-approval read
// require the same disclosure policy and visual attestation.
export function validateGeneratedPhotoEvidence(review,generated) {
  const disclosure = review.renderedDisclosure;
  const unlabelled = generated?.version === 2;
  if (!generated || generated.photoUrl !== review.photoUrl || generated.sha256 !== review.sha256
    || review.kind !== 'editorial-illustration' || review.rights !== 'owned-original'
    || review.showsActualProduct !== false || review.showsIllustratedProduct !== true
    || review.sourceURL !== review.photoUrl
    || (unlabelled ? Object.hasOwn(review,'renderedDisclosure') || Object.hasOwn(review,'ownedCatalog')
    : disclosure?.version !== 2 || disclosure.sourceKind !== 'generated-owned'
    || disclosure.label !== 'Symbolbild' || disclosure.imageSha256 !== review.sha256
    || JSON.stringify(disclosure.bounds) !== JSON.stringify(GENERATED_PHOTO_LABEL_BOUNDS))
    || review.width !== 1080 || review.height !== 400) throw Error('generated-photo-provenance-invalid');
  const visualReview = review.generatedVisualReview;
  if (!visualReview || visualReview.version !== generated.version || !['gpt-6.2-sol','gpt-6.2-astra'].includes(visualReview.model)
    || !validGeneratedTime(visualReview.checkedAt) || visualReview.imageSha256 !== generated.sha256
    || visualReview.inputHash !== generated.inputHash
    || unlabelled && (visualReview.generationKey !== generated.generationKey
      || visualReview.promptHash !== generated.promptHash || Date.parse(visualReview.checkedAt) < Date.parse(generated.generatedAt)
      || Object.hasOwn(visualReview,'labelReadable'))
    || (unlabelled ? UNLABELLED_VISUAL_CHECKS :
      ['matchesSubject','specificEnough','noContradictions','cropComplete','labelReadable','notMisleading'])
      .some(field => visualReview[field] !== true)) throw Error('generated-photo-visual-review-unverified');
}

export function validateGeneratedPhotoReceipt(deal, review, {approvedImage}={}) {
  const input = approvedImage ? lockedPhotoInput(deal,review.generation) : deal;
  const generated = normalizeGeneratedPhotoDraft(review.generation,input);
  validateGeneratedPhotoEvidence(review,generated);
  if (approvedImage) {
    if (approvedImage.version !== 2 || approvedImage.sourceKind !== 'generated-owned'
      || approvedImage.photoUrl !== generated.photoUrl || approvedImage.sha256 !== generated.sha256
      || approvedImage.assetKey !== generated.assetKey || approvedImage.generationKey !== generated.generationKey
      || approvedImage.draftContextHash !== generated.inputHash || approvedImage.visualSubject !== generated.visualSubject) {
      throw Error('generated-photo-approval-receipt-mismatch');
    }
  } else if (!generatedPhotoDraftMatches(deal,generated)) {
    throw Error('generated-photo-draft-stale');
  }
  if (!review.subjectHash || review.subjectHash !== generatedPhotoSubjectHash(deal,generated)) throw Error('generated-photo-subject-stale');
  return generated;
}
