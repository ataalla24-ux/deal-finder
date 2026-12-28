import fs from 'node:fs';
import path from 'node:path';
import {photoDigest,generatedPhotoInputHash,reservationPhotoDescription} from '../scripts/deal-photo-contract.mjs';
import {dealImageAssetKeyForSelection,previewSelectionVersion} from './deal-image-subject.js';
import {privateCommunityRow} from '../scripts/community-public-boundary.mjs';
import {AUTOMATIC_PHOTO_NOTICE as textNotice} from './slack-digest-utils.js';
import {ownerGalleryOffer} from './owner-gallery-offers.js';

const missing = 'Bildfreigabe ausstehend: Ein passendes Produktfoto fehlt.';
const oldTextNotice = 'Foto folgt vor der Veröffentlichung zur separaten Freigabe.';
const ts = value => typeof value === 'string' && /^\d{10}\.\d{6}$/.test(value);
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const automaticPhotosEnabled = () => process.env.FREEFINDER_AUTOMATIC_DEAL_PHOTOS === '1'
  && process.env.FREEFINDER_GENERATED_DEAL_PHOTOS === '0' && process.env.FREEFINDER_DEAL_IMAGE_PILOT === '1';

function textOnly(deal) {
  return deal?.imageApprovalRequired === true && ts(deal.slackTs) && ts(deal.slackThreadTs)
    && deal.slackTs !== deal.slackThreadTs && !!deal.id && !deal.photoUrl && !deal.pendingDealImage
    && !deal.approvedDealImage && !deal.generatedDealImage && !deal.imageApprovalContextHash
    && !deal.communityPhotoRefresh && !deal.communitySingleApproval && !deal.publishedAt
    && !deal.pipelineLifecycle?.publishedAt && !['published','manually-rejected'].includes(deal.pipelineLifecycle?.stage)
    && deal.pipelineLifecycle?.manualDecision !== 'rejected' && !ownerGalleryOffer(deal)
    && ![deal.slackEditedFields,deal.liveEditedFields].some(v=>v!=null && (!Array.isArray(v)||v.includes('photoUrl')))
    && (!deal.imagePreparationState || deal.imagePreparationState==='product-image-missing');
}

// The owner delegates illustration selection only for genuine text-only offers.
// A lost photo receipt, a superseded card or a targeted event alone is never a grant.
// This evidence exists for one approval pass only. Every retry reads Slack again.
export function textPhotoGrant(deal,thread,decision) {
  if (!automaticPhotosEnabled() || !textOnly(deal) || !thread?.botUserId || thread.incomplete
    || decision?.decision!=='approved' || decision.source!=='reaction-scan' || !decision.user
    || decision.user===thread.botUserId || !Array.isArray(thread.messages)) return null;
  const rows=thread.messages.filter(m=>m.ts===deal.slackTs);
  if (rows.length!==1) return null;
  const [message]=rows;
  const text=String(message.text||'');
  const ids=[...text.matchAll(/Deal-ID:\s*([^\s]+)/g)];
  const notice=ids.length===1 && text.slice(ids[0].index+ids[0][0].length).trimStart()
    .match(/^(?:📷\uFE0F?|:camera:)\s+(?:Passendes Produktbild fehlt\.\s+)?(.+)/u)?.[1];
  const hasMedia=m=>m.files?.length || /"(?:image_url|image_bytes|thumb_url|slack_file)"\s*:|"type"\s*:\s*"image"/.test(JSON.stringify([m.blocks,m.attachments]));
  if (message.user!==thread.botUserId || message.thread_ts!==deal.slackThreadTs || message.hidden
    || hasMedia(message) || ids.length!==1 || ids[0][1]!==deal.id
    || !(notice?.startsWith(textNotice)||notice?.startsWith(oldTextNotice)) || text.includes('Genau dieses Foto')) return null;
  const related=thread.messages.some(m=>m.ts!==deal.slackTs && m.thread_ts===deal.slackThreadTs
    && m.user===thread.botUserId && [...String(m.text||'').matchAll(/Deal-ID:\s*([^\s]+)/g)].some(x=>x[1]===deal.id)
    && hasMedia(m));
  if (related) return null;
  return {id:deal.id,ts:deal.slackTs,thread:deal.slackThreadTs,user:decision.user};
}

export function acceptsTextPhotoGrant(deal,grant,now) {
  const life=deal?.pipelineLifecycle;
  return automaticPhotosEnabled() && textOnly(deal) && grant?.id===deal.id
    && grant.ts===deal.slackTs && grant.thread===deal.slackThreadTs && grant.user && grant.user===life?.manualDecisionUser
    && life.stage==='manually-approved' && life.manualDecision==='approved'
    && Date.parse(life.manualDecisionAt)<=+now && Date.parse(life.manualDecisionAt)>=Number(deal.slackTs)*1000-1000
    && ['ok','warning'].includes(deal.validity?.status);
}

export const catalogKey = d => dealImageAssetKeyForSelection(d,{catalogVersion:2,selectionVersion:previewSelectionVersion(d)});

// No private submission payload, user identifiers, Slack annotations, source
// instructions or contact fields are part of the model input.
export function photoDraft(d) {
  return Object.fromEntries(['id','url','brand','title','description','category'].map(k=>[k,d[k]]));
}

export function mayGenerate(d) {
  if (!textOnly(d) || !d.title || !d.category || !d.description || catalogKey(d)) return false;
  const fields=[d.title,d.description,d.brand??'',d.category];
  if (!fields.every(v=>typeof v==='string')) return false;
  const masked=reservationPhotoDescription(d);
  if (masked) {
    // The full merchant text is still required for validation and binding.
    // A redacted draft cannot turn Community data or a manual edit into a job.
    if (privateCommunityRow(d) || d.originSource!=='vienna-merchant-website' || d.isBusiness || d.campaignId
      || d.editedInSlack || d.liveEditedAt || d.slackEditedAt || d.slackFormEditTs || d.lastSlackEditTs
      || d.liveEditedFields?.length || d.slackEditedFields?.length
      || d.evidence?.source!=='official-merchant-page' || d.evidence.sourceUrl!==d.url
      || d.evidence.textSample!==d.description || d.evidence.contentHash!==photoDigest(d.description)
      || !d.officialFoodReverifiedAt || !Number.isFinite(Date.parse(d.officialFoodReverifiedAt))
      || /@|https?:|(?:\d[ /().-]*){7}/i.test([d.title,d.brand,d.category].join(' '))) return false;
    fields[1]=masked;
  }
  const text=fields.join(' ');
  // Never infer an eligible menu item from a restaurant name or a stale example.
  if (/lieferando\.|wolt\.|foodora\./i.test(d.url||'')
    || /(?:^|\s)[àa] la carte\b/i.test(d.title)
    || /\b(?:ausgewählte\w* (?:produ[kc]te|speisen|artikel|gerichte)|auf (?:alles|die bestellung|das gesamte sortiment)|happy hour)\b/i.test(d.title)
    || /\b(?:bier|wein|schnaps|prosecco|cocktails?|alkohol|wodka|whisk[e]?y|gin tonic|spritzer|glühwein)\b/i.test(d.title)
    || /[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+43|0043)\s*\d|(?:passwort|password|api[_ -]?key|bearer token)\b/i.test(text)) return false;
  if (privateCommunityRow(d) && /https?:|@|\d(?:[ /().-]*\d){7}/i.test(text)) return false;
  return Buffer.byteLength(text,'utf8')<=16000;
}

export function jobFingerprint(d) {
  return photoDigest(JSON.stringify(['automatic-photo-v1',generatedPhotoInputHash(d),d.slackTs,d.slackThreadTs,
    d.pipelineLifecycle?.manualDecisionAt,d.approvalBlock?.checkedAt,d.slackFormEditTs,d.lastSlackEditTs]));
}

export function jobMatches(d,now) {
  const block=d?.approvalBlock, life=d?.pipelineLifecycle;
  const at=Date.parse(block?.checkedAt);
  return block?.reasons?.length===1 && block.reasons[0]===missing && hex(block.automaticPhoto)
    && block.automaticPhoto===jobFingerprint(d) && at<=+now && at>+now-3600000
    && !(Date.parse(block.lastRetryAttemptAt)>at)
    && ['ok','warning'].includes(d.validity?.status) && life?.stage==='manually-approved'
    && life.manualDecision==='approved' && !!life.manualDecisionUser && Date.parse(life.manualDecisionAt)<=at
    && !d.approvedAt && mayGenerate(d);
}

export function loadPhotoRows(root) {
  const file=path.join(root,'reviews/generated-deal-images.json');
  if (!fs.existsSync(file)) return {};
  if (!fs.lstatSync(file).isFile() || fs.statSync(file).size>8000000) throw Error('Invalid image index');
  const index=JSON.parse(fs.readFileSync(file,'utf8'));
  if (index.version!==1 || !index.entries || Array.isArray(index.entries)) throw Error('Invalid image index');
  return index.entries;
}

// Schedules verification only. The actual reaction, validation, approved input
// and public bytes are all read again before publication.
export async function automaticPhotoCandidates(deals,root,now=new Date()) {
  const keys=new Set();
  if (!automaticPhotosEnabled()) return keys;
  const {generatedDealImageKey}=await import('./generated-deal-images.js');
  const rows=loadPhotoRows(root);
  for (const d of deals) {
    if (!d.approvalBlock || !mayGenerate(d)) continue;
    const row=rows[generatedDealImageKey(d,{unlabelled:true})];
    const block=d.approvalBlock;
    const wasChecked=Math.max(Date.parse(block.checkedAt)||0,Date.parse(block.lastRetryAttemptAt)||0);
    // A validated job outside the first two slots, or interrupted before
    // checkpointing, should not wait the full six hours. Leave a running
    // image job its complete timeout. Never re-purchase a disputed image.
    const queued=block.automaticPhoto && !row && +now-wasChecked>=22*60000;
    const due=block.automaticPhoto && ['new','brief-ready','generated'].includes(row?.status)
      && Date.parse(row.nextAttemptAt)<=+now && +now-wasChecked>=22*60000;
    // A genuinely corrected category can schedule a fresh read of the
    // existing card. Never reopen or overwrite a failed generation.
    if (row?.status==='held' && ['subject-unproven','visual-review-failed'].includes(row.reason)
      && d.originSource==='Meta Ad Library API' && block.automaticPhoto===jobFingerprint(d)
      && +now-wasChecked>=22*60000) {
      const {reviewedStay}=await import('./meta-ad-review.js');
      const corrected=reviewedStay(d,now);
      if (corrected && mayGenerate(corrected) && !rows[generatedDealImageKey(corrected,{unlabelled:true})])
        keys.add(d.slackTs);
    }
    // Revisit old eligible reservation holds once. A new job remains bound
    // to the current Slack reaction and the normal merchant verification.
    const redactedRetry=!row && !block.automaticPhoto && reservationPhotoDescription(d)
      && block.notifiedSignature===JSON.stringify([3,missing]) && +now-wasChecked>=22*60000;
    if (row?.status==='ready' || queued || due || redactedRetry
      || !row && block.notifiedSignature===JSON.stringify([2,missing])) keys.add(d.slackTs);
  }
  return keys;
}
