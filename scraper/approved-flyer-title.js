import { acceptsTextPhotoGrant, textPhotoGrant } from './automatic-photo-approval.js';
import { resolveHumanReviewDecision } from './deal-review-feedback.js';
import { publicationTitleIssue } from './offer-title-utils.js';
import { socialFoodDraft } from './social-food-signals.js';

export const FLYER_EDIT = 'verified-first-flyer-item';
const clean = value => String(value || '').replace(/\s+/gu,' ').trim();

// Older Graph cards used the first 140 characters of a sentence even if this
// also included a fragment of the next product. Only repair a complete first
// price comparison on an unchanged, authenticated, text-only merchant card.
export function approvedFlyerTitle(deal, { now, grant, message, botUserId, posts }) {
  const prior = deal.prePublicationTitleEdit;
  const title = prior?.method === FLYER_EDIT ? prior.originalTitle : deal.title;
  const caption = deal.metaGraphCaption;
  if (deal.originSource !== 'Meta Instagram Business Discovery' || deal.source !== 'Instagram'
    || deal.category !== 'essen' || deal.type !== 'rabatt' || deal.imagePreparationState !== 'product-image-missing'
    || deal.lastSlackEditTs || deal.slackFormEditTs || deal.slackEditedAt || deal.editedInSlack || deal.slackEditedFields?.length
    || deal.liveEditedAt || deal.liveEditedFields?.length || deal.forceKeep || deal.liveForceKeep || deal.photoSubjectHash
    || deal.isBusiness || deal.campaignId || deal.isBusinessAdvertisement || deal.submissionId || deal.scoutUsername
    || prior && (prior.method !== FLYER_EDIT || prior.version !== 1 || prior.title !== deal.title)
    || typeof title !== 'string' || title.length !== 140 || publicationTitleIssue({...deal,title}) !== 'incomplete-title'
    || typeof caption !== 'string' || caption !== deal.caption || caption !== deal.description || !caption.includes(title)
    || !acceptsTextPhotoGrant(deal,grant,now) || grant.expectedImage) return null;

  // Slack can serialize emoji in the heading as aliases. Do not ignore other
  // differences such as a changed product, quantity, deposit, or date.
  const text = message?.text;
  if (typeof text !== 'string') return null;
  const heading = text.split('\n')[0]?.replace(/:zap:/gu,'⚡').replace(/:chocolate_bar:/gu,'🍫');
  const decision = resolveHumanReviewDecision({botUserId,reactions:message?.reactions});
  if (!botUserId || message?.user !== botUserId || message.edited || message.hidden
    || message.ts !== deal.slackTs || message.thread_ts !== deal.slackThreadTs
    || decision.decision !== 'approved' || decision.user !== grant.user
    || !textPhotoGrant(deal,{messages:[message],botUserId},decision)
    || !/^\*\d+\. /u.test(heading) || !text.includes('<' + deal.url + '|Zum Angebot>')
    || heading.replace(/^\*\d+\. /u,'') !== title + '*') return null;

  const mediaId = deal.metaGraphMediaId;
  const username = deal.ownerUsername;
  const slug = /^https:\/\/www\.instagram\.com\/(?:p|reel)\/([A-Za-z0-9_-]+)\/$/.exec(deal.url)?.[1];
  if (!slug || !/^\d{15,20}$/.test(mediaId) || deal.id !== 'meta-ig-' + mediaId
    || !username || username !== deal.merchantUsername || username !== deal.evidence?.username
    || deal.evidence.sourceType !== 'account' || deal.evidence.sourceName !== '@' + username || deal.evidence.mediaId !== mediaId
    || deal.evidence.entityResolution?.ownerRole !== 'merchant' || deal.sourceAccountType !== 'merchant'
    || deal.evidence.entityResolution.ownerUsername !== username || deal.evidence.entityResolution.merchantUsername !== username
    || deal.metaGraphVerified !== true || deal.metaGraphAccepted !== true || deal.metaGraphIsRepost !== false
    || deal.metaGraphRejection || deal.metaGraphBlockingReason || !Array.isArray(posts)) return null;
  const matches = posts.filter(p => p?.mediaId === mediaId || p?.url === deal.url || p?.postKey === 'instagram:' + slug);
  const post = matches[0];
  if (matches.length !== 1 || post.mediaId !== mediaId || post.url !== deal.url || post.postKey !== 'instagram:' + slug
    || post.ownerUsername !== username || post.sourceAccountType !== 'merchant'
    || !Array.isArray(post.sourceTypes) || !post.sourceTypes.includes('account')
    || !Array.isArray(post.sourceNames) || !post.sourceNames.includes('@' + username)
    || post.sourceNames.some(name => typeof name !== 'string' || name.startsWith('@') && name !== '@' + username)
    || post.graphAccepted !== true || post.isRepost !== false || post.graphRejection || post.blockingReason
    || post.sourcePublishedAtSource !== 'instagram-graph-timestamp' || post.sourcePublishedAt !== deal.sourcePublishedAt
    || deal.sourcePublishedAtSource !== post.sourcePublishedAtSource || clean(post.caption) !== caption
    || !(Date.parse(post.sourcePublishedAt) <= Date.parse(deal.metaGraphVerifiedAt)
      && Date.parse(deal.metaGraphVerifiedAt) >= +now - 86400000
      && Date.parse(deal.metaGraphVerifiedAt) <= Date.parse(post.verifiedAt) && Date.parse(post.verifiedAt) <= +now)) return null;

  const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'}).format(now);
  const period = /\bGültig vom (\d\d)\.(\d\d)\. bis (\d\d)\.(\d\d)\.(\d{4})\b/u.exec(caption);
  if (!period || deal.expiryKind !== 'range' || deal.validOn || ![deal.validUntil,deal.validUntil+'T23:59:59.999Z'].includes(deal.expires)
    || deal.validFrom !== [period[5],period[2],period[1]].join('-') || deal.validUntil !== [period[5],period[4],period[3]].join('-')
    || today < deal.validFrom || today > deal.validUntil || (caption.match(/\b\d{1,2}\.\d{1,2}\./gu) || []).length !== 2
    || /\b(?:nur (?!\d+,\d\d €|solange der Vorrat reicht!)|außer|zusätzlich|ausnahme|wenn|voraussetzung|bei kauf|mit karte|je kunde)/iu.test(caption)) return null;

  const line = socialFoodDraft(caption);
  if (!line || !/^Schauen Sie jetzt vorbei und sichern Sie sich unsere neuen Highlights: ⚡ /u.test(title)
    || !line.quote.includes(', + Pfand)') || !line.quote.includes(' – ' + deal.promotionEvidence + ' (statt ')
    || !title.includes('Highlights: ⚡ ' + line.quote) || !caption.includes('Highlights: ⚡ ' + line.quote)
    || caption.indexOf(line.quote) !== caption.lastIndexOf(line.quote)
    || /€|%|\d+[,.]\d{2}\s*(?:eur|euro)\b/iu.test(caption.slice(0,caption.indexOf(line.quote)))
    || !/^ \p{Extended_Pictographic}\uFE0F? [\p{L} -]+$/u.test(title.split(line.quote)[1] || '')
    || prior && prior.title !== line.title || publicationTitleIssue({...deal,title:line.title})) return null;
  return { ...deal, title:line.title, prePublicationTitleEdit:{
    version:1,method:FLYER_EDIT,originalTitle:title,title:line.title,
  }};
}

// A first pass waiting for a photo can have a rounded Instagram shortcode
// timestamp. Keep the pending card's original Graph time for the next exact
// comparison. The normal publication-time validation runs again on retry.
export function retainFlyerSourceTime(deal, previous) {
  if (deal.prePublicationTitleEdit?.method !== FLYER_EDIT || previous?.id !== deal.id
    || previous.url !== deal.url || !deal.slackTs || previous.slackTs !== deal.slackTs
    || previous.sourcePublishedAtSource !== 'instagram-graph-timestamp'
    || previous.metaGraphMediaId !== deal.metaGraphMediaId) return deal;
  return { ...deal, sourcePublishedAt:previous.sourcePublishedAt, sourcePublishedAtSource:previous.sourcePublishedAtSource };
}
