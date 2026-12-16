import {photoDigest} from '../scripts/deal-photo-contract.mjs';
import {automaticPhotosEnabled,catalogKey} from './automatic-photo-approval.js';
import {dealImagePreviewBlock} from './deal-image-pilot.js';
import {resolveHumanReviewDecision} from './deal-review-feedback.js';

// The old bot overwrote eight *text-only* cards before automatic illustrations
// were enabled. No blanket transfer between Slack messages is permissible.
// Offline comparison: afe108d3f216f7c8c31a501a6075cda7bfb14183 (missing photo,
// manual approval, no attachment) vs f6d1474d38 (first catalogue illustration).
// Each seal includes the original reviewer, exact pair of cards, offer, image
// and actual Slack copy. These are constraints, never stored approval tokens.
const receipts = new Map([
  ["g2-xcz4i0",["3157f22f035b4a3dda0ae2e814d5f9e5e4272c6b7ba4f49755b310a6b33a6a4d","30 % auf die Bestellung, maximal 10 €, ab 16 €","f2c2b9c24ebf48c3e3c46621b44ee05588bf6d0193037111a531581e0f236e0c"]],
  ["g2-ofa4nm",["8d6f67bc6385469d163bb8a38db97b8b1d9d57fa87d7ade0817dec54d8c24c14","Clubhouse King um 3 € oder King Deal um 5, 6 oder 7 €","8648f23c3d28fbb7d9542c39172815e81fb016bd8c29eba85b11c330bddbd3c5"]],
  ["benefit-centre-detail-0bfb226965abddc0",["8b13b8f8de89422c7fef52ae9ff8631fc0e2e657a65d3f2ab9286de88f6ef0ed","","9f3cdee5c76df310c4bfdc70bce3b9b294f703ca07b3e5ec03ae623639cfbdcc"]],
  ["fc4g-is85ar",["31771e3875f348585575478c3882dcb4a3a4872625090f92ba288d2a46705bda","40 % auf ausgewählte Produkte","acbed509daf41aed76518b3e208ffbe36752f3c5af36509b7af18fa4c438ceef"]],
  ["fc4g-smgjv2",["ec1e670ff18823a01b87d5cc04ad80f80befd0f078117b0a53dcb50a2f23c6b9","30 % auf ausgewählte Produkte","c230de18df806a9c5dbc17b0a7cd64034c073c6e8f4eaebfdda465c6e2290b1d"]],
  ["instagram-ai-63a9e99b112b",["3f1a117a13699c4e8b93b409972f78bf10969caa45125fe441bf1a8caf3fe781","","8290f59c71d9c2f6a69753f2927425ec13ae96fe168abaede4a74f5cb8bcb86b"]],
  ["meta-ig-18116246288240155",["8adf1e84514d99ef8250d2a8f39607fff211ddf65bddbb8840ec8fb7426ae4b5","","9d30ea2f6f60f091a8f14122240e80e8771b9718c2b6943ea4c2c68f0fc84c43"]],
  ["g2-cfa7vh",["b99dcc65963092456d44a9a057ad9742bcc8a8d6b55f0b9710abb6d0603d3e4b","","b03ebf92d59daae55597add1221506be1935d19f8f0ec7f5f0bea4ef3a896341"]],
]);

const clean = value => String(value ?? '').replace(/\s+/gu,' ').trim();
const fields = ['id','brand','url','title','description','type','category','source','originSource',
  'address','postalCode','city','location','distance','validOn','validFrom','validUntil','expires',
  'expiresOriginal','expiryKind','sourcePublishedAt','price','originalPrice','discount','discountPercent',
  'conditions','couponCode','minimumSpend','promotionEvidence','metaGraphCaption','slackThreadTs','slackTs'];
export function recoverySeal(deal, user, text) {
  const img = deal.pendingDealImage;
  return photoDigest(JSON.stringify(['missing-illustration-v1',user,clean(text),
    ...fields.map(k=>deal[k]??''),deal.evidence??{},...[ 'offerId','sourceURL','sourceKind','kind','catalogVersion',
      'selectionVersion','version','key','sha256','previewURL','subjectHash','preparedAt','sentAt',
      'slackMessageTs','supersedesSlackMessageTs'].map(k=>img[k])]));
}

export function isSealedTextDraft(d) {
  return receipts.has(d?.id) && !!d.pendingDealImage && receipts.get(d.id)[2]===recoverySeal(d,'','');
}

export function needsTextRecovery(d) {
  const card=d?.pendingDealImage;
  return automaticPhotosEnabled() && isSealedTextDraft(d) && d.imageApprovalRequired===true
    && !!card?.supersedesSlackMessageTs && card.slackMessageTs===d.slackTs
    && d.slackFormEditTs===d.slackTs && !d.editedInSlack && !d.slackEditedAt && !d.lastSlackEditTs
    && !d.liveEditedAt && !d.slackEditedFields?.length && !d.liveEditedFields?.length
    && !d.photoUrl && !d.approvedDealImage && !d.generatedDealImage && !d.imageApprovalContextHash
    && !d.communityPhotoRefresh && !d.communitySingleApproval && !d.submissionId
    && !d.approvedAt && !d.publishedAt && !d.pipelineLifecycle?.publishedAt
    && d.pipelineLifecycle?.stage==='slack-sent' && !d.pipelineLifecycle.manualDecision
    && card.sourceKind==='owned-catalog' && card.catalogVersion===2 && card.key===catalogKey(d);
}

const stub = 'Bildvorschau nach Bearbeitung erneuert. Bitte die neue Deal-Nachricht in diesem Thread prüfen und dort ✅ setzen.';
const images = m => [...(m.blocks||[]), ...(m.attachments||[]).flatMap(a=>a.blocks||[])]
  .filter(b=>b.type==='image').map(b=>b.image_url);
const oneCheck = (rows,botUserId) => {
  if (!Array.isArray(rows) || rows.length!==1 || rows[0].name!=='white_check_mark'
    || rows[0].count!==1 || rows[0].users?.length!==1) return null;
  const decision=resolveHumanReviewDecision({botUserId,reactions:rows});
  return decision.decision==='approved' ? decision : null;
};

// Spend the ordinary single reactions.get slot on the original card only if
// its successor is untouched and the complete thread already confirms both.
export function recoverableTextCard(d,{messages,botUserId,incomplete,events,now=new Date()}) {
  if (!needsTextRecovery(d) || !botUserId || incomplete || !Array.isArray(messages)
    || !dealImagePreviewBlock(d,{enabled:true,now})) return null;
  const image=d.pendingDealImage, ts=image.supersedesSlackMessageTs;
  const originals=messages.filter(m=>m.ts===ts), current=messages.filter(m=>m.ts===d.slackTs);
  if (originals.length!==1 || current.length!==1) return null;
  const [old]=originals,[card]=current;
  const owned = m=>m.user===botUserId && m.thread_ts===d.slackThreadTs && !m.hidden && !m.files?.length;
  if (!owned(old) || !owned(card) || card.edited || card.reactions?.length
    || clean(old.text).replace(':white_check_mark:','✅')!==stub || images(old).length
    || images(card).length!==1 || images(card)[0]!==image.previewURL) return null;
  const related=messages.filter(m=>m.thread_ts===d.slackThreadTs && m.user===botUserId
    && [...String(m.text||'').matchAll(/Deal-ID:\s*(\S+)/g)].some(x=>x[1]===d.id));
  if (related.length!==1 || related[0]!==card) return null;
  const decision=oneCheck(old.reactions,botUserId);
  const [seal,shortTitle]=receipts.get(d.id);
  if (!decision || seal!==recoverySeal(d,decision.user,card.text)) return null;
  const history=events.filter(e=>e.dealId===d.id || e.slackTs===ts || e.slackTs===d.slackTs);
  const [prior]=history;
  if (history.length!==1 || prior.slackTs!==ts || prior.slackThreadTs!==d.slackThreadTs
    || prior.dealId!==d.id || prior.url!==d.url || prior.decision!=='approved'
    || prior.publicationStatus!=='validator-blocked' || prior.decisionSource!=='reaction-scan'
    || !(Date.parse(prior.slackSentAt)<=Number(ts)*1000+1000)) return null;
  return {ts,user:decision.user,shortTitle,slackSentAt:prior.slackSentAt,seal};
}

export function confirmTextRecovery(deal, proof, reactions, botUserId) {
  const decision=oneCheck(reactions,botUserId);
  if (!proof || !decision || proof.user!==decision.user || !needsTextRecovery(deal)
    || proof.ts!==deal.pendingDealImage.supersedesSlackMessageTs || receipts.get(deal.id)[0]!==proof.seal) return null;
  // Validate and publish as an automatic illustration of the original text
  // approval. Never record a human image approval on the replacement.
  const {pendingDealImage:image,slackFormEditTs,...draft}=deal;
  const input={...draft,slackTs:proof.ts,imagePreparationState:'product-image-missing',
    pipelineLifecycle:{...draft.pipelineLifecycle,slackSentAt:proof.slackSentAt}};
  const grant={id:input.id,ts:input.slackTs,thread:input.slackThreadTs,user:decision.user,
    expectedImage:{key:image.key,sha256:image.sha256,previewURL:image.previewURL},
    shortTitle:proof.shortTitle,originalTitle:input.title};
  return {decision,input,grant};
}

// A delivery illustration cannot stand in for a current discount. Select
// only unambiguous original rates after the normal bounded source rotation.
// The provider never confirms add-ons, item prices or membership benefits.
export async function currentDeliveryClaims(drafts,{events,moderation,active,recovery,edits,cache,policy,now=new Date()}) {
  const ready=new Map();
  if (!policy?.enabled || policy.lieferandoFreshness?.enabled!==true || !cache?.entries
    || ![drafts,events,active,recovery,edits].every(Array.isArray)) return ready;
  const {pendingLieferandoProofs}=await import('./lieferando-pending-proof.js');
  const {assessLieferandoOfferValidity}=await import('./lieferando-offer-validity.js');
  const rows=pendingLieferandoProofs({drafts,events,moderation,active,recovery,edits,cache,now});
  for (const claim of rows) {
    const verdict=assessLieferandoOfferValidity(claim,{cache,edits,policy,now});
    const rate=cache.lieferandoOffers[claim.id]?.observation?.percent;
    if (!['confirmed','changed'].includes(verdict?.status) || verdict.merchantIdentity
      || !Number.isInteger(rate) || !claim.title.startsWith(rate+' % auf ausgewählte Produkte')
      || ![rate+' % auf ausgewählte Produkte',rate+' % auf ausgewählte Produkte; mehrere Super-Deal-Gerichte sind z. B. mit 9,90 € statt 16,50 € ausgewiesen'].includes(claim.title)) continue;
    ready.set(claim.id,{...claim,title:rate+' % auf ausgewählte Produkte',
      description:rate+' % Rabatt auf ausgewählte Produkte – '+claim.distance});
  }
  return ready;
}
