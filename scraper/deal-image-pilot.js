import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {DEAL_IMAGE_ASSETS,ALL_DEAL_IMAGE_ASSETS,dealImageAssetKeyForSelection,reviewedPhotoHash,previewSelectionVersion,NO_MATCHING_PREVIEW_VERSION} from './deal-image-subject.js';
import {approvedDealPhotoURL,normalizeGeneratedPhotoDraft,generatedPhotoApproval} from '../scripts/deal-photo-contract.mjs';
import {readUnlabelledCatalogPhoto} from './owned-catalog-photos.js';
import {menuPhotoProductMatches} from './product-photo-evidence.js';
import {requiresUnlabelledPhotoReview} from './deal-image-review-policy.js';

const baseURL = 'https://freefinder.at/assets/deal-image-pilot/';
const catalogPath = 'docs/assets/deal-image-pilot/catalog.json';
const clean = value => String(value || '').replace(/\s+/g,' ').trim();
const digest = value => createHash('sha256').update(value).digest('hex');
const labelBounds = {left:428,top:320,width:224,height:54};
const read = file => JSON.parse(fs.readFileSync(file,'utf8'));
const legacySubject = deal => digest(JSON.stringify(['pending-owned-photo-v1',
  ...['id','url','title','brand','description','category'].map(field=>clean(deal[field]))]));

export const DEAL_IMAGE_PILOT_ASSETS = DEAL_IMAGE_ASSETS;

function canStageImage(deal, now) {
  if (!deal?.id || !clean(deal.title) || !deal.category || !Number.isFinite(+now)
    || deal.pipelineLifecycle?.manualDecision === 'rejected') return false;
  // Preview selection uses owned files. Source/link requirements belong to the
  // existing offer validator, including community submissions without a URL.
  if (!clean(deal.url)) return true;
  try {
    const url = new URL(deal.url);
    return ['https:','http:'].includes(url.protocol) && !url.username && !url.password && !url.port;
  } catch {return false;}
}

function ownedAsset(root, key, catalogVersion = 1) {
  if (catalogVersion === 2) return readUnlabelledCatalogPhoto(root,key);
  if (catalogVersion !== 1) return null;
  if (!DEAL_IMAGE_ASSETS.some(asset=>asset.key === key)) return null;
  const catalog = read(path.join(root,catalogPath)), row = catalog?.assets?.[key];
  if (catalog.version !== 1 || row?.key !== key || row.kind !== 'editorial-illustration'
    || row.width !== 1080 || row.height !== 400 || row.label !== 'Symbolbild'
    || JSON.stringify(row.labelBounds) !== JSON.stringify(labelBounds)
    || !/^[a-f0-9]{64}$/.test(row.sha256 || '') || row.file !== `${key}-${row.sha256}.jpg`) return null;
  const provenance = read(path.join(root,'docs/assets/blog/photos/sources.json')).photos?.[key];
  if (provenance?.kind !== 'generated-editorial-symbol-photo' || provenance.overlays !== false
    || provenance.sourceSha256 !== row.provenanceSha256 || provenance.inputWidth < 600 || provenance.inputHeight < 400
    || provenance.subject !== DEAL_IMAGE_ASSETS.find(asset=>asset.key === key).subject) return null;
  const source = fs.readFileSync(path.join(root,'docs/assets/blog/photos',`${key}.jpg`));
  const bytes = fs.readFileSync(path.join(root,'docs/assets/deal-image-pilot',row.file));
  if (digest(source) !== row.sourceSha256 || digest(bytes) !== row.sha256) return null;
  return {...row,bytes,previewURL:baseURL+row.file};
}

export function createDealImagePreviewCheck({request=fetch}={}) {
  const cache = new Map();
  return async asset => {
    if (!cache.has(asset.previewURL)) cache.set(asset.previewURL,(async()=>{
      try {
        const response = await request(asset.previewURL,{method:'GET',redirect:'error',signal:AbortSignal.timeout(5000)});
        const length = response.headers.get('content-length');
        if (!response.ok || !/^image\/jpeg\b/i.test(response.headers.get('content-type') || '')
          || !response.body || asset.bytes.length > 1_500_000
          || length !== null && Number(length) !== asset.bytes.length) {
          await response.body?.cancel();
          return false;
        }
        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        while (true) {
          const {value,done} = await reader.read();
          if (done) break;
          size += value.length;
          if (size > asset.bytes.length || size > 1_500_000) {
            await reader.cancel();
            return false;
          }
          chunks.push(value);
        }
        return size === asset.bytes.length && digest(Buffer.concat(chunks)) === asset.sha256;
      } catch {return false;}
    })());
    return cache.get(asset.previewURL);
  };
}

function approvedGeneratedDraft(deal, row, now = new Date()) {
  const draft = normalizeGeneratedPhotoDraft(row?.generatedDealImage, deal);
  if (!draft || row.generationKey !== draft.generationKey || row.draftContextHash !== draft.inputHash
    || row.visualSubject !== draft.visualSubject || row.key !== draft.assetKey
    || row.sha256 !== draft.sha256 || row.previewURL !== draft.photoUrl
    || row.offerId !== deal.id || row.sourceURL !== deal.url) return null;
  const allowCopyEnrichment = deal.imageApprovalContextHash === draft.inputHash
    && deal.pipelineLifecycle?.manualDecision === 'approved'
    && Boolean(deal.slackTs) && row.slackMessageTs === deal.slackTs;
  try {return generatedPhotoApproval(deal, draft, now.toISOString(), {allowCopyEnrichment});}
  catch {return null;}
}

function matchesPreview(deal, row) {
  if (row?.version === 3 && row.sourceKind === 'generated-owned') return Boolean(approvedGeneratedDraft(deal,row));
  if (![1,2].includes(row?.version) || row.offerId !== deal.id || row.sourceURL !== deal.url
    || !ALL_DEAL_IMAGE_ASSETS.some(asset=>asset.key === row.key) || !/^[a-f0-9]{64}$/.test(row.sha256 || '')) return false;
  const expectedKey = dealImageAssetKeyForSelection(deal,row);
  if (!expectedKey) return false;
  const expectedSubject = row.version === 1 ? legacySubject(deal) : reviewedPhotoHash(deal,expectedKey,row);
  if (row.subjectHash !== expectedSubject || row.key !== expectedKey) return false;
  if (row.sourceKind === 'bound-photo') return approvedDealPhotoURL(row.previewURL,deal.id) === row.previewURL;
  if (row.sourceKind !== 'owned-catalog' || row.catalogVersion !== undefined && ![1,2].includes(row.catalogVersion)) return false;
  return row.previewURL === `${baseURL}${row.key}-${row.sha256}.jpg`;
}

export async function prepareDealImagePreview(deal,{root=process.cwd(),now=new Date(),enabled=process.env.FREEFINDER_DEAL_IMAGE_PILOT === '1',checkPreview,catalogVersion=2,productProof,selectionVersion=catalogVersion === 2 ? (productProof ? 10 : previewSelectionVersion(deal)) : undefined}={}) {
  // A delivered preview is a human review input. Re-running discovery cannot
  // substitute another photograph underneath that Slack message.
  if (deal.slackTs || deal.pendingDealImage?.slackMessageTs || deal.approvedDealImage?.status === 'locked') return deal;
  const {pendingDealImage: old,...base} = deal;
  const cleared = Object.hasOwn(deal,'pendingDealImage') ? base : deal;
  if (!enabled) return cleared;
  if (process.env.FREEFINDER_GENERATED_DEAL_PHOTOS === '1') {
    if (!canStageImage(cleared,now)) return {...cleared,imageApprovalRequired:true,imagePreparationState:'review-held'};
    const {prepareGeneratedDealImagePreview} = await import('./generated-deal-images.js');
    return prepareGeneratedDealImagePreview(cleared,{root,now,checkPreview});
  }
  const withoutPreview = {...cleared,imageApprovalRequired:true};
  if (!canStageImage(withoutPreview,now)) return withoutPreview;
  if ([...(deal.slackEditedFields || []),...(deal.liveEditedFields || [])].includes('photoUrl') && !deal.photoUrl) return withoutPreview;
  try {
    let key = dealImageAssetKeyForSelection(withoutPreview,{catalogVersion,selectionVersion,productProof});
    let asset;
    if (withoutPreview.photoUrl) {
      const {readBoundPhotoSnapshot} = await import('../scripts/original-deal-photo.mjs');
      const bound = readBoundPhotoSnapshot(withoutPreview,{root});
      // An existing reviewed photograph keeps its actual selection policy.
      // Applying today's catalogue key to a legacy merchant photo would make
      // its otherwise valid Slack preview fail its own identity check.
      const boundPolicy = bound.review.ownedCatalog?.version === 2
        ? {catalogVersion:2,...([3,4,6,7,8,9,10].includes(bound.review.ownedCatalog.selectionVersion) ? {selectionVersion:bound.review.ownedCatalog.selectionVersion} : {})} : {};
      key = dealImageAssetKeyForSelection(withoutPreview,boundPolicy);
      asset = {key,sha256:bound.review.sha256,previewURL:withoutPreview.photoUrl,bytes:bound.bytes,
        ...boundPolicy,
        sourceKind:'bound-photo',kind:bound.review.kind || 'merchant-photo'};
    } else {
      if (!key && [4,6,7,8,9,10,NO_MATCHING_PREVIEW_VERSION].includes(selectionVersion))
        return {...withoutPreview,imagePreparationState:'product-image-missing'};
      asset = ownedAsset(root,key,catalogVersion);
      if (asset) asset = {...asset,...([3,4,6,7,8,9,10].includes(selectionVersion) ? {selectionVersion} : {}),sourceKind:'owned-catalog',kind:'editorial-illustration'};
    }
    if (!asset || !checkPreview || !await checkPreview(asset)) return withoutPreview;
    return {...withoutPreview,pendingDealImage:{version:2,key,sha256:asset.sha256,previewURL:asset.previewURL,
      sourceKind:asset.sourceKind,kind:asset.kind,offerId:deal.id,sourceURL:deal.url,
      ...(asset.catalogVersion === 2 ? {catalogVersion:2} : {}),
      ...([3,4,6,7,8,9,10].includes(asset.selectionVersion) ? {selectionVersion:asset.selectionVersion} : {}),
      ...(asset.selectionVersion===10 ? {productProof} : {}),
      subjectHash:reviewedPhotoHash(deal,key,{selectionVersion:asset.selectionVersion,productProof}),preparedAt:now.toISOString()}};
  } catch {return withoutPreview;}
}

export function dealImagePreviewBlock(deal,{enabled=process.env.FREEFINDER_DEAL_IMAGE_PILOT === '1',now=new Date()}={}) {
  const row = deal?.pendingDealImage;
  const preparedAt = Date.parse(row?.preparedAt);
  if (!enabled || !canStageImage(deal,now) || !Number.isFinite(preparedAt) || preparedAt > +now
    || !matchesPreview(deal,row)) return null;
  const kind = row.kind === 'merchant-photo' ? 'Angebotsfoto' : 'Symbolbild';
  return {type:'image',image_url:row.previewURL,alt_text:`${kind} zum Angebot: ${clean(deal.title)}`};
}

export function markDealImagePreviewSent(deal, messageTs, now = new Date()) {
  if (dealImagePreviewBlock(deal,{now})) deal.pendingDealImage = {...deal.pendingDealImage,
    slackMessageTs:messageTs,sentAt:now.toISOString()};
}

export async function prepareApprovedDealImage(deal,{root=process.cwd(),now=new Date(),enabled=process.env.FREEFINDER_DEAL_IMAGE_PILOT === '1'}={}) {
  const {pendingDealImage: staged,...output} = deal;
  if (requiresUnlabelledPhotoReview(deal)) return output;
  if (!staged) return Object.hasOwn(deal,'pendingDealImage') ? output : deal;
  const stagedAt = Date.parse(staged.preparedAt);
  if (staged.selectionVersion===10 && (!menuPhotoProductMatches(deal,staged.productProof,now)
    || !(Date.parse(staged.productProof.observedAt)>Date.parse(staged.sentAt)))) return output;
  if (!enabled || !canStageImage(deal,now) || deal.pipelineLifecycle?.manualDecision !== 'approved'
    || !Number.isFinite(stagedAt) || stagedAt > +now || staged.slackMessageTs !== deal.slackTs
    || !staged.slackMessageTs || !dealImagePreviewBlock(deal,{enabled,now})) return output;
  return storeApprovedImage(deal,staged,output,root,now,false);
}

// The one-check policy delegates selection for an authenticated text-only
// card. Keep its origin distinct from a human-reviewed preview. Never invent
// slackMessageTs, overwrite a delivered image, or authorize a missing receipt.
export async function prepareDelegatedImage(deal,{grant,root,now,checkPreview}) {
  const {acceptsTextPhotoGrant,mayGenerate,catalogKey,photoDraft}=await import('./automatic-photo-approval.js');
  if (!acceptsTextPhotoGrant(deal,grant,now) || !canStageImage(deal,now)) return deal;
  const {slackTs,slackThreadTs,...input}=deal;
  let candidate;
  if (catalogKey(deal)) {
    candidate=await prepareDealImagePreview(input,{root,now,enabled:true,checkPreview});
  } else if (mayGenerate(deal)) {
    const {prepareGeneratedDealImagePreview}=await import('./generated-deal-images.js');
    candidate=await prepareGeneratedDealImagePreview(photoDraft(deal),{root,now,checkPreview,unlabelled:true,cacheOnly:true});
  }
  const staged=candidate?.pendingDealImage;
  if (!staged || !(staged.sourceKind==='owned-catalog' && staged.catalogVersion===2
      || staged.sourceKind==='generated-owned' && staged.generatedDealImage?.version===2)
    || staged.slackMessageTs || !dealImagePreviewBlock({...deal,pendingDealImage:staged},{enabled:true,now})) return deal;
  if (grant.expectedImage && (staged.sourceKind!=='owned-catalog'
    || ['key','sha256','previewURL'].some(k=>staged[k]!==grant.expectedImage[k]))) return deal;
  return storeApprovedImage(deal,staged,deal,root,now,true);
}

async function storeApprovedImage(deal,staged,output,root,now,delegated) {
  const editor=delegated?'FreeFinder automatic illustration after Slack approval':'FreeFinder image approval';
  try {
    const approvedAt = now.toISOString();
    const lock = (photoUrl,kind) => ({version:1,...(staged.selectionVersion===10 ? {productProof:staged.productProof} : {}),status:'locked',photoUrl,sha256:staged.sha256,
      assetKey:staged.key,kind,approvedAt,...(staged.catalogVersion === 2 ? {catalogVersion:2} : {}),
      ...([3,4,6,7,8,9,10].includes(staged.selectionVersion) ? {selectionVersion:staged.selectionVersion} : {})});
    if (['bound-photo','generated-owned'].includes(staged.sourceKind)) {
      const {readBoundPhotoSnapshot} = await import('../scripts/original-deal-photo.mjs');
      const generatedLock = staged.sourceKind === 'generated-owned' ? approvedGeneratedDraft(deal,staged,now) : null;
      if (staged.sourceKind === 'generated-owned' && !generatedLock) return output;
      const photoDeal = generatedLock ? {...output,photoUrl:staged.previewURL,approvedDealImage:generatedLock} : output;
      const bound = readBoundPhotoSnapshot(photoDeal,{root});
      if (bound.review.sha256 !== staged.sha256 || photoDeal.photoUrl !== staged.previewURL) return output;
      const approvedDealImage = generatedLock || lock(photoDeal.photoUrl,bound.review.kind || 'merchant-photo');
      const lockedDeal = {...photoDeal,approvedDealImage};
      const {photoSubjectHash} = await import('../scripts/deal-photo-contract.mjs');
      const {writePreparedOriginalPhoto} = await import('../scripts/original-deal-photo.mjs');
      const {loadLiveDealEditStore,saveLiveDealEditStore,upsertLiveDealEdit} = await import('../scripts/live-deal-edits-lib.mjs');
      const editsPath = path.join(root,'docs/live-deal-edits.json');
      const store = loadLiveDealEditStore(editsPath);
      const existing = store.edits.find(edit=>edit.dealId === deal.id);
      if (existing?.hidden || existing?.restoreDeal || existing && Object.hasOwn(existing,'photoUrl') && existing.photoUrl !== photoDeal.photoUrl) return output;
      const subjectHash = photoSubjectHash(lockedDeal);
      writePreparedOriginalPhoto(root,{bytes:bound.bytes,review:{...bound.review,subjectHash}});
      // Retain the exact source copy with this verified illustration. The
      // generic coupon formatter would otherwise strip the merchant prefix
      // that forms part of the signed draft. Never replace a live override.
      const retainDraft = generatedLock && !existing && deal.id === 'gs-651318'
        && deal.url === 'https://www.gutscheine.at/holzprofi24' && deal.validUntil === '2027-01-04'
        && staged.generatedDealImage?.inputHash === 'f5fca3f9669080b1887b7681b81d676dd22ba16768ea6cb150afcc9bf980b3d3'
        && staged.sha256 === '00abaefb3f92c861f222e5170bd47b119dacd0c4db6f2645e6d2850292a2834d';
      saveLiveDealEditStore(editsPath,upsertLiveDealEdit(store,{...existing,dealId:deal.id,photoUrl:photoDeal.photoUrl,
        ...(retainDraft ? {description:deal.description} : {}),
        photoSubjectHash:subjectHash,approvedDealImage,editedBy:editor},approvedAt),approvedAt);
      return lockedDeal;
    }
    const asset = ownedAsset(root,staged.key,staged.catalogVersion ?? 1);
    if (!asset || asset.sha256 !== staged.sha256) return output;
    const {loadLiveDealEditStore,saveLiveDealEditStore,upsertLiveDealEdit} = await import('../scripts/live-deal-edits-lib.mjs');
    const editsPath = path.join(root,'docs/live-deal-edits.json');
    const store = loadLiveDealEditStore(editsPath);
    const existing = store.edits.find(edit=>edit.dealId === deal.id);
    if (existing?.hidden || existing?.restoreDeal || existing && Object.hasOwn(existing,'photoUrl')) return output;
    const {prepareOriginalPhoto,writePreparedOriginalPhoto} = await import('../scripts/original-deal-photo.mjs');
    const photoUrl = `https://freefinder.at/assets/approved-deal-photos/${digest(String(deal.id)).slice(0,16)}-${asset.sha256}.jpg`;
    const approvedDealImage = lock(photoUrl,'editorial-illustration');
    const prepared = await prepareOriginalPhoto({...output,photoUrl,approvedDealImage},{
      dealId:deal.id,sourceURL:asset.previewURL,rights:'owned-original',
      rightsEvidence:`Owned FreeFinder motif, docs/assets/blog/photos/sources.json#${asset.key} (${asset.provenanceSha256}); exact normalized preview ${asset.sha256}.`,
      reviewedBy:editor,kind:'editorial-illustration',
      showsActualProduct:false,showsIllustratedProduct:true,matchesOffer:true,cropChecked:true,
    },asset.bytes,now,{reuseNormalizedBytes:true});
    if (digest(prepared.bytes) !== staged.sha256 || prepared.review.photoUrl !== photoUrl) return output;
    if (asset.catalogVersion === 2) {
      prepared.review.ownedCatalog = {version:2,assetKey:asset.key,imageSha256:asset.sha256,sourceSha256:asset.sourceSha256,
        ...([3,4,6,7,8,9,10].includes(staged.selectionVersion) ? {selectionVersion:staged.selectionVersion} : {})};
    } else {
      prepared.review.renderedDisclosure = {label:'Symbolbild',assetKey:asset.key,imageSha256:asset.sha256,bounds:asset.labelBounds};
    }
    writePreparedOriginalPhoto(root,prepared);
    // The branch and coffee category are part of the reviewed photo
    // subject. Do not lose them to the restaurant chain's default identity.
    const retainBranch = !existing && deal.brand === 'VAPIANO Donauzentrum' && deal.category === 'kaffee'
      && deal.url === 'https://www.vapiano.at/vapiano-lovers-austria-app/' && staged.key === 'coffee'
      && deal.communityCurrentOfferReview?.contentHash === 'af16afbd0b1b543a1c4b93db2b88a6e37fd1fb457a12d589aa47ce25727401db'
      && deal.id === 'community:4835d232-2bd4-410d-889e-4014a0ba1fb1';
    saveLiveDealEditStore(editsPath,upsertLiveDealEdit(store,{
      ...existing,dealId:deal.id,photoUrl,photoSubjectHash:prepared.review.subjectHash,approvedDealImage,
      ...(retainBranch ? {brand:deal.brand,category:deal.category} : {}),
      editedBy:editor,
    },now.toISOString()),now.toISOString());
    return {...output,photoUrl,approvedDealImage};
  } catch {return output;}
}
