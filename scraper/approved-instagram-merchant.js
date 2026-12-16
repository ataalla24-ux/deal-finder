import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolveHumanReviewDecision } from './deal-review-feedback.js';
import { moderationReasonForDeal } from './deal-moderation-utils.js';
import { inferInstagramAccountRole } from './instagram-entity-resolution.js';
import { isViennaFoodGuide } from './instagram-food-bloggers.js';
import { merchantProfileEvidence } from './vienna-merchant-discovery.js';

const DAY = 86400000;
const readLocal = file => JSON.parse(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
const unique = rows => rows.length === 1 ? rows[0] : null;
const fresh = (at, now) => Date.parse(at) <= +now && Date.parse(at) >= +now - DAY;
// Graph captions in the queue have whitespace folded. Keep all words, numbers,
// punctuation, Unicode and case. A truncated prefix is never a full match.
const captionHash = value => createHash('sha256').update(value.replace(/\s+/gu, ' ').trim()).digest('hex');
const words = text => ' ' + text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';

function originalApproval(deal, message, botUserId) {
  if (!botUserId || message?.user !== botUserId || message.edited
    || !/^\d{10}\.\d{6}$/.test(deal.slackTs) || message.ts !== deal.slackTs
    || !deal.slackThreadTs || message.thread_ts !== deal.slackThreadTs
    || !message.text?.includes('<' + deal.url + '|Zum Angebot>')) return false;
  const approval = resolveHumanReviewDecision({ botUserId, reactions: message.reactions });
  const lifecycle = deal.pipelineLifecycle || {};
  return approval.decision === 'approved' && lifecycle.manualDecision === 'approved'
    && lifecycle.manualDecisionUser === approval.user && !lifecycle.publishedAt;
}

function accountPost(deal, postKey, read, now) {
  const mediaId = deal.metaGraphMediaId;
  const post = unique(read('docs/instagram-graph-post-evidence.json').posts.filter(p =>
    p.mediaId === mediaId || p.postKey === postKey || p.url === deal.url));
  const username = post?.ownerUsername;
  if (!username || !/^[a-z0-9._]{1,30}$/.test(username)
    || post.postKey !== postKey || post.mediaId !== mediaId || post.url !== deal.url
    || post.sourcePublishedAt !== deal.sourcePublishedAt || post.sourcePublishedAtSource !== 'instagram-graph-timestamp'
    || !fresh(post.verifiedAt, now) || Date.parse(post.verifiedAt) < Date.parse(deal.metaGraphVerifiedAt)
    || post.sourceAccountType !== 'merchant' || post.isRepost !== false
    || post.graphAccepted !== true || post.blockingReason || post.graphRejection
    || !Array.isArray(post.sourceTypes) || !Array.isArray(post.sourceNames)
    || !post.sourceTypes.includes('account') || !post.sourceTypes.includes('hashtag')
    || !post.sourceNames.includes(deal.evidence.sourceName) || !post.sourceNames.includes('@' + username)
    || post.sourceNames.some(s => s.startsWith('@') && s !== '@' + username)
    || [deal.ownerUsername, deal.merchantUsername, deal.evidence.username, deal.evidence.entityResolution?.ownerUsername,
      deal.evidence.entityResolution?.merchantUsername].some(s => s && s !== username)
    || captionHash(post.caption) !== captionHash(deal.caption)) return null;
  return post;
}

function verifiedMerchant(post, read, now) {
  const username = post.ownerUsername;
  const registry = read('docs/instagram-merchant-registry.json');
  const account = unique(registry.accounts.filter(a => a.username === username));
  if (!fresh(registry.generatedAt, now) || account?.accountType !== 'merchant'
    || account.viennaVerified !== true || account.blockedByModeration !== false
    || inferInstagramAccountRole(account) !== 'merchant'
    || ['creator', 'platform', 'discovery'].includes(inferInstagramAccountRole({ username, note: account.watchlistNote }))
    || isViennaFoodGuide({ username, accountType: 'creator' })) return null;

  // A directory tag or Vienna flag alone is insufficient. The merchant's own
  // site must also link this exact handle, with one unambiguous venue.
  const directory = read('reviews/vienna-merchant-directory.json');
  const sites = read('reviews/vienna-merchant-website-state.json');
  const proofs = merchantProfileEvidence(directory, sites, now);
  const venue = unique(directory.merchants.filter(v => proofs.get(v.sourceUrl)?.username === username));
  if (!venue || proofs.get(venue.sourceUrl).evidenceKind !== 'directory-and-website-link'
    || !venue.name || !venue.address || !/^1(?:0[1-9]|1\d|2[0-3])0$/.test(venue.postcode)
    || !/\p{L}/u.test(venue.name) || !/\p{L}.*\d+\s+1\d{3}\b/u.test(venue.address)
    || !words(venue.address).includes(' ' + venue.postcode + ' ')
    || !words(post.caption).includes(words(venue.name))
    || !words(post.caption).includes(words(venue.address))) return null;
  return venue.name;
}

function currentBusinessDiscovery(post, read, now) {
  // Merged Graph evidence can carry an older owner across a new hashtag hit.
  // Check the actual account row last. Never read or return its media links.
  const state = read('docs/meta-instagram-scan-state.json');
  const source = state.sources['account:' + post.ownerUsername];
  if (state.version !== 1 || !fresh(state.updatedAt, now) || source?.report?.incomplete !== false
    || !fresh(source.updatedAt, now) || source.updatedAt !== post.verifiedAt) return false;
  const raw = unique(source.rows.filter(row => row.id === post.mediaId || row.permalink === post.url));
  return raw?.id === post.mediaId && raw.permalink === post.url && raw.username === post.ownerUsername
    && ['IMAGE', 'VIDEO', 'CAROUSEL_ALBUM'].includes(raw.media_type)
    && !raw.is_repost && raw.media_type === post.mediaType
    && Date.parse(raw.timestamp) === Date.parse(post.sourcePublishedAt)
    && captionHash(raw.caption) === captionHash(post.caption);
}

// For the current approval attempt only. The caller retains the original
// pending record on a hold and runs every existing validation and photo check.
export function resolveApprovedInstagramMerchant(deal, { now = new Date(), message, botUserId, read = readLocal, warn = console.warn } = {}) {
  try {
    if (deal?.brand !== 'Instagram' || deal.originSource !== 'Meta Instagram Hashtag API'
      || deal.source !== 'Instagram' || deal.evidence?.sourceType !== 'hashtag'
      || !/^#[a-zA-Z0-9_]+$/.test(deal.evidence.sourceName)
      || deal.evidence.mediaId !== deal.metaGraphMediaId || !/^\d{15,20}$/.test(deal.metaGraphMediaId)
      || deal.id !== 'meta-ig-' + deal.metaGraphMediaId || deal.metaGraphVerified !== true
      || deal.metaGraphAccepted !== true || deal.metaGraphIsRepost !== false
      || deal.metaGraphRejection || deal.metaGraphBlockingReason || deal.scoutUsername || deal.evidence.entityResolution?.scoutUsername
      || !['', 'unknown', 'merchant'].includes(deal.evidence.entityResolution?.ownerRole || '')
      || !['unknown', 'merchant'].includes(deal.sourceAccountType)
      || deal.sourcePublishedAtSource !== 'instagram-graph-timestamp'
      || !(Date.parse(deal.sourcePublishedAt) <= +now && Date.parse(deal.sourcePublishedAt) >= +now - 3 * DAY)
      || !(Date.parse(deal.metaGraphVerifiedAt) >= Date.parse(deal.sourcePublishedAt) && Date.parse(deal.metaGraphVerifiedAt) <= +now)
      || !deal.caption || captionHash(deal.caption) !== captionHash(deal.metaGraphCaption)
      || /@|\b(?:repost|regram|throwback|rückblick|rueckblick|werbung|anzeige|kooperation)\b/iu.test(deal.caption)
      || deal.editedInSlack || deal.slackFormEditTs || deal.lastSlackEditTs || deal.slackEditedFields?.length
      || deal.liveEditedAt || deal.liveEditedFields?.length || deal.submissionId || deal.publishedAt
      || !originalApproval(deal, message, botUserId)) return deal;
    const slug = /^https:\/\/www\.instagram\.com\/(?:p|reel)\/([A-Za-z0-9_-]+)\/$/.exec(deal.url)?.[1];
    if (!slug) return deal;
    const post = accountPost(deal, 'instagram:' + slug, read, now);
    if (!post) return deal;
    const brand = verifiedMerchant(post, read, now);
    if (!brand) return deal;
    const stored = read('docs/deal-moderation.json');
    if (!['blockedIds', 'blockedProviders', 'blockedUrls', 'blockedText', 'hiddenDeals'].every(k => Array.isArray(stored[k]))) return deal;
    // The Graph collector also understands provider/url entries, while the
    // generic moderation matcher consumes strings or objects with a value.
    const moderation = { ...stored,
      blockedProviders: stored.blockedProviders.flatMap(row => row?.provider ? [row, row.provider] : [row]),
      blockedUrls: stored.blockedUrls.flatMap(row => row?.url ? [row, row.url] : [row]),
    };
    const candidate = { ...deal, brand };
    if (moderationReasonForDeal(candidate, moderation)
      || moderationReasonForDeal({ brand: post.ownerUsername, url: 'https://www.instagram.com/' + post.ownerUsername + '/' }, moderation)
      || !currentBusinessDiscovery(post, read, now)) return deal;
    // Both catalog and generated photo receipts bind the original brand.
    // Only an unbound text card can take the name without invalidating one.
    if (deal.pendingDealImage || deal.approvedDealImage || deal.generatedDealImage || deal.photoUrl
      || deal.imageApprovalContextHash || deal.photoSubjectHash || deal.communityPhotoRefresh || deal.communitySingleApproval) {
      warn('[instagram-merchant-photo-recheck]', deal.id,
        'Anbieter belegt. Das Foto ist an den bisherigen Anbieter gebunden und muss erneut bestätigt werden.');
      return deal;
    }
    return candidate;
  } catch {
    // Missing or malformed optional snapshots must never create evidence.
    return deal;
  }
}
