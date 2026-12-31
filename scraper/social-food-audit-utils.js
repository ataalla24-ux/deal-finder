import { canonicalInstagramPostKey, canonicalSocialPostKey } from './deal-evidence-utils.js';
import { concreteFoodOfferTitle, socialOfferDisplayText } from './offer-title-utils.js';
import { advanceDealLifecycle, lifecycleState } from './deal-lifecycle.js';
import { extractActiveOfferWindow } from './instagram-ai-validity-utils.js';
import { discoveryRejection } from './deal-discovery-policy.js';
import { locationConflictReason } from './deal-factual-guards.js';
import { hasOriginalViennaExclusion, originalViennaHashtag } from './vienna-hashtag-evidence.js';
import {
  inferInstagramAccountRole,
  instagramUsernameDisplayName,
  normalizeInstagramUsername,
} from './instagram-entity-resolution.js';
import {
  getEditorialRoundupPromotionReason,
  getNonOfferContentReason,
} from './promotion-quality-utils.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const FOOD_PATTERNS = [
  /\b(?:restaurant|lokal|gastronomie|gastro|essen|food|meal|lunch|dinner|brunch|fruehstueck|fruhstuck|frühstück|mittag(?:s)?(?:essen|steller|menü|menue))\b/i,
  /\b(?:pizza|burger|kebab|kebap|doener|döner|dürüm|durum|sushi|ramen|pasta|taco|falafel|huhn|chicken|steak|schnitzel|hotdog|wrap|burrito|bowl|sandwich|pommes|fries)\b/i,
  /\b(?:cafe|café|coffee|kaffee|espresso|latte|matcha|boba|bubble\s*tea|cocktail|spritz|drink|getränk|getraenk|bier|wein|saft|juice|limonade)\b/i,
  /\b(?:eis|gelato|dessert|kuchen|croissant|baeckerei|bäckerei|bakery|snack|menu|menue|menü|hauptspeise|vorspeise)\b/i,
];

const DEAL_PATTERNS = [
  /\b(?:gratis|kostenlos|freebie|geschenkt|umsonst)\b/i,
  /\b(?:rabatt|discount|gutschein|coupon|voucher|aktionspreis|angebot|aktion|deal|happy\s*hour)\b/i,
  /\b(?:1\s*[+x:]\s*1|2\s*(?:fuer|für|for)\s*1|bogo)\b/i,
  /\b\d{1,2}\s*%\b/i,
  /\b(?:nur|only|statt|save|spare?n?|deal|angebot|aktion|special|menu|menue|menü)\b.{0,45}(?:€\s*)?\d{1,3}(?:[,.]\d{1,2})?\s*(?:€|euro|eur)\b/i,
  /\b(?:nur|only|um|for)\s+€\s*\d{1,3}(?:[,.]\d{1,2})?\b/i,
  /\b(?:starter|vorspeise|kaffee|coffee|espresso|drink|pizza|burger|kebab|döner|doener|dessert)\b.{0,45}\b(?:on\s+us|aufs\s+haus)\b/i,
  /\b(?:zweite(?:r|s|n)?|second)\s+(?:kaffee|coffee|espresso|drink|pizza|burger|kebab|döner|doener|dessert|portion)\b.{0,35}\b(?:gratis|kostenlos|free|on\s+us|aufs\s+haus)\b/i,
];

const VIENNA_PATTERNS = [
  /\b(?:wien|vienna)\b/i,
  /\b1(?:0[1-9]|1\d|2[0-3])0\b/,
  /\b(?:favoriten|leopoldstadt|neubau|ottakring|donaustadt|floridsdorf|meidling|mariahilf|währing|waehring)\b/i,
];

const HARD_REJECTION_PATTERNS = [
  /(?:business-lead-generation|employment-only-food-benefit|non-food-ad)/i,
  /(?:expired|abgelaufen|offer-expired|ad-inactive|aktion galt|kurz-aktion ist abgelaufen)/i,
  /(?:terminal)/i,
  /(?:non-vienna|nicht wien|wrong.location|außerhalb wien|ausserhalb wien)/i,
  /(?:giveaway|gewinnspiel|verlosung|excluded-promotion|personal.compensation|job|property)/i,
  /(?:self-syndicated|selbst syndiziert|future.clock|unplausibel in der zukunft)/i,
  /(?:missing.source.published|kein echtes .*postdatum|missing.*date|ohne post-datum)/i,
  /(?:generic-content|editorial|roundup)/i,
];

const UNSAFE_REVIEW_CONTENT_PATTERNS = [
  /\b(?:top\s*\d+|bucket\s*list|must[- ]?visit|favourites?|favorites?|recommendations?|restaurant\s+tipps?)\b/i,
  /\b(?:vienna,?\s*(?:va|virginia)|northern\s+virginia|tysons|washingtonian|washington\s*dc)\b/i,
  /\b(?:richland\s*,?\s*(?:wa|washington)|george\s+washington\s+way|tri[.\s-]*cities[.\s-]*foodie)\b/i,
  /\b(?:dog|hund|hunde|napf|näpfe|tierbedarf|pet)\b/i,
  /\b(?:hotel|stay|übernachtung|uebernachtung)\b.{0,120}\b(?:save|rabatt|discount|\d{1,2}\s*%)\b/i,
  /\b(?:umrah|mekka|medina|flug|flight|reisepaket|travel\s+package|hotel\s*[•·+]\s*(?:transfer|flug))\b.{0,220}(?:€\s*\d|\d\s*€|\b(?:deal|angebot|rabatt|discount)\b)/i,
  /\b(?:concert|konzert|event|workshop|ticket|eintritt)\b.{0,100}\b(?:drink|brunch|coffee|kaffee)\b/i,
  /\b(?:sorry|entschuldigung|leider ausverkauft|replacement|compensation)\b.{0,120}\b(?:gratis|kostenlos|free)\b/i,
  /\b(?:anna|kunde|kundin|customer)\b.{0,80}\bbekommt\b.{0,80}\bgratis\b/i,
];

const FREEFINDER_ACCOUNT_KEYS = new Set([
  'freefinder',
  'freefinderat',
  'freefinderwien',
]);

function cleanText(value, max = 4000) {
  return String(value || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function normalizeUsername(value) {
  return cleanText(value, 80).replace(/^@/, '').toLowerCase();
}

function isoDate(value) {
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : '';
}

function stableHash(value) {
  let hash = 2166136261;
  for (const char of String(value || '')) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function patternHits(value, patterns) {
  const text = cleanText(value, 8000);
  return patterns.reduce((count, pattern) => count + (pattern.test(text) ? 1 : 0), 0);
}

function textWithoutHashtags(value) {
  return cleanText(value, 8000)
    .replace(/#[\p{L}\p{N}_.-]+/gu, ' ')
    .replace(/\b(?:wien|vienna)\s+(?:gratis|kostenlos|free|deal|deals|aktion|rabatt|1\s*\+\s*1|neueröffnung|neueroeffnung)\s+(?:\d{1,2}\s+)?(?:january|february|march|april|may|june|july|august|september|october|november|december|jänner|jaenner|januar|februar|märz|maerz|mai|juni|juli|oktober|november|dezember)\s+20\d{2}\b/gi, ' ');
}

export function foodDrinkScore(value) {
  return patternHits(value, FOOD_PATTERNS);
}

export function hasDealSignal(value) {
  return patternHits(value, DEAL_PATTERNS) > 0;
}

export function hasViennaSignal(value) {
  return patternHits(value, VIENNA_PATTERNS) > 0;
}

export function hasTrustedSocialFoodViennaSignal(value) {
  return hasViennaSignal(textWithoutHashtags(value));
}

export function normalizeLossReason(value) {
  const reason = cleanText(value, 240).toLowerCase();
  if (!reason) return 'unknown';
  if (/(?:expired|abgelaufen|offer-expired|ad-inactive|aktion galt|kurz-aktion)/i.test(reason)) return 'expired-offer';
  if (/(?:post-too-old|zu alt|liegt außerhalb|older than|terminal)/i.test(reason)) return 'stale-post';
  if (/(?:non-vienna|nicht wien|outside.vienna|wrong.location|außerhalb wien|ausserhalb wien)/i.test(reason)) return 'outside-vienna';
  if (/(?:missing-vienna|kein eindeutiges wien|kein .*wien-signal)/i.test(reason)) return 'missing-vienna-evidence';
  if (/(?:no-concrete-offer|kein starkes gratis|kein konkretes angebot|deal-signal)/i.test(reason)) return 'no-concrete-offer';
  if (/(?:missing.*date|kein echtes .*postdatum|ohne post-datum|source-published)/i.test(reason)) return 'missing-post-date';
  if (/(?:marke|brand|merchant|anbieter|quelle)/i.test(reason)) return 'weak-merchant-evidence';
  if (/(?:media.*403|http 403|download|unreadable|tesseract|vision|ocr)/i.test(reason)) return 'media-access-or-reading';
  if (/(?:giveaway|gewinnspiel|verlosung|excluded|job|property|compensation|syndicated)/i.test(reason)) return 'excluded-content';
  if (/(?:general-recommendation|generic-content|editorial|roundup)/i.test(reason)) return 'generic-recommendation';
  if (/(?:duplicate|doppelt|already|bereits)/i.test(reason)) return 'duplicate';
  if (/(?:llm|media-ai)/i.test(reason)) return 'ai-rejected-or-missing';
  if (/(?:normalisierung|validity|validator|blockiert)/i.test(reason)) return 'validator-blocked';
  return 'other';
}

export function isHardSocialRejection(value) {
  const reason = cleanText(value, 500);
  return HARD_REJECTION_PATTERNS.some((pattern) => pattern.test(reason));
}

export function isUnsafeSocialFoodReviewContent(value) {
  const text = cleanText(value, 8000);
  return Boolean(discoveryRejection(text))
    || UNSAFE_REVIEW_CONTENT_PATTERNS.some((pattern) => pattern.test(text))
    || Boolean(getEditorialRoundupPromotionReason(text))
    || Boolean(getNonOfferContentReason(text));
}

export function isFreeFinderSocialAccount(value) {
  const key = normalizeUsername(value).replace(/[^a-z0-9]/g, '');
  return FREEFINDER_ACCOUNT_KEYS.has(key);
}

function viennaIsoDay(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Vienna',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

export function isExpiredSocialFoodReviewContent(value, pubDate, now = new Date(), explicitValidUntil = '') {
  const today = viennaIsoDay(now);
  const explicitEndDay = viennaIsoDay(explicitValidUntil);
  if (today && explicitEndDay && explicitEndDay < today) return true;

  const publication = new Date(pubDate);
  if (Number.isNaN(publication.getTime())) return false;
  const publicationDay = viennaIsoDay(publication);
  const text = cleanText(value, 8000);
  if (publicationDay && today && publicationDay < today
      && /\b(?:nur\s+heute|heute\s+(?:gratis|kostenlos|aktion)|today\s+only|free\s+today)\b/i.test(text)) {
    return true;
  }
  if (publicationDay && today && /\b(?:dieses\s+wochenende|this\s+weekend)\b/i.test(text)) {
    const publicationDate = new Date(`${publicationDay}T12:00:00.000Z`);
    const sunday = new Date(publicationDate.getTime() + ((7 - publicationDate.getUTCDay()) % 7) * DAY_MS);
    if (today > sunday.toISOString().slice(0, 10)) return true;
  }
  const offerWindow = extractActiveOfferWindow(cleanText(value, 8000), { now, pubDate: publication });
  const extractedEndDay = viennaIsoDay(offerWindow?.endDate);
  return Boolean(today && extractedEndDay && extractedEndDay < today);
}

function candidateText(input = {}) {
  return cleanText([
    input.text,
    input.textSample,
    input.caption,
    input.description,
    input.title,
    input.brand,
    input.source,
    input.mediaEvidence?.ocrText,
    input.mediaEvidence?.ai?.offerText,
  ].filter(Boolean).join(' '), 8000);
}

function candidateEvidenceText(input = {}) {
  return cleanText([
    input.text,
    input.textSample,
    input.caption,
    input.description,
    input.title,
    input.mediaEvidence?.ocrText,
    input.mediaEvidence?.ai?.offerText,
  ].filter(Boolean).join(' '), 8000);
}

function inferredPlatform(input = {}, source = '') {
  const signal = cleanText([input.platform, input.url, source].filter(Boolean).join(' '), 1200);
  if (/tiktok/i.test(signal)) return 'tiktok';
  if (/instagram|meta/i.test(signal)) return 'instagram';
  return 'social';
}

function mediaAudit(input = {}) {
  const evidence = input.mediaEvidence && typeof input.mediaEvidence === 'object'
    ? input.mediaEvidence
    : {};
  return {
    attempted: Boolean(
      evidence.analyzedAt
      || Number(evidence.assetCount || 0) > 0
      || (Array.isArray(evidence.errors) && evidence.errors.length > 0)
    ),
    assetCount: Math.max(0, Number(evidence.assetCount || 0)),
    imageCount: Math.max(0, Number(evidence.imageCount || 0)),
    videoFrameCount: Math.max(0, Number(evidence.videoFrameCount || 0)),
    ocrChars: cleanText(evidence.ocrText, 8000).length,
    aiCalled: Boolean(evidence.ai || evidence.aiError),
    aiAccepted: evidence.ai?.isDeal === true,
    errors: Array.isArray(evidence.errors) ? evidence.errors.map((entry) => cleanText(entry, 180)).filter(Boolean).slice(0, 5) : [],
  };
}

function matchingGraphReviewPost(post, reference, now) {
  const postKey = canonicalInstagramPostKey(reference.url);
  const publishedAt = isoDate(reference.sourcePublishedAt || reference.pubDate);
  const verifiedAt = Date.parse(post?.verifiedAt || '');
  const owner = normalizeUsername(reference.ownerUsername);
  const mediaId = cleanText(reference.metaGraphMediaId || reference.mediaId, 160);
  return Boolean(postKey && post?.postKey === postKey && canonicalInstagramPostKey(post.url) === postKey
    && publishedAt && isoDate(post.sourcePublishedAt) === publishedAt
    && post.sourcePublishedAtSource === 'instagram-graph-timestamp'
    && verifiedAt >= Date.parse(publishedAt) && verifiedAt <= now.getTime()
    && owner && normalizeUsername(post.ownerUsername) === owner
    && cleanText(post.mediaId, 160) && (!mediaId || cleanText(post.mediaId, 160) === mediaId)
    && (reference.caption === undefined || cleanText(reference.caption) === cleanText(post.caption)));
}

export function socialFoodReviewGraphViennaExcluded(post, reference = {}, now = new Date()) {
  return matchingGraphReviewPost(post, reference, now)
    && Boolean(originalViennaHashtag(post.caption))
    && hasOriginalViennaExclusion(post.caption);
}

export function socialFoodReviewGraphViennaHashtag(post, reference = {}, now = new Date()) {
  if (!matchingGraphReviewPost(post, reference, now)
    || post.sourceAccountType !== 'merchant' || post.isRepost !== false
    || post.graphAccepted !== false || post.graphRejection !== 'missing-vienna-evidence'
    || cleanText(post.blockingReason, 120)) return '';
  const tag = originalViennaHashtag(post.caption);
  if (!tag) return '';
  const prose = textWithoutHashtags(post.caption);
  return foodDrinkScore(prose) > 0 && hasDealSignal(prose)
    && !isUnsafeSocialFoodReviewContent(prose)
    && !hasOriginalViennaExclusion(post.caption)
    && !/\b(?:repost|regram|throwback|rückblick|rueckblick)\b/i.test(prose)
    && !locationConflictReason({ description: prose }) ? tag : '';
}

// Only the selected collector row can identify the query. A caption hashtag
// (even a verified Vienna hint) or a post's accumulated sightings cannot.
function reviewGraphDiscovery(input, source) {
  let { sourceType, sourceName } = input;
  const combined = source === 'wien-combined';
  if (combined) {
    const tags = input.hashtags; // Combined's candidateAudit records actual query hits, without '#'.
    if (!Array.isArray(tags)) return null;
    // Older reports had no primary query. Only a singleton is unambiguous.
    if (sourceType === undefined && sourceName === undefined && tags.length === 1 && typeof tags[0] === 'string') {
      sourceType = 'hashtag';
      sourceName = `#${tags[0]}`;
    }
    if (typeof sourceName !== 'string' || !tags.includes(sourceName.slice(1))) return null;
  } else if (source !== 'meta-instagram') return null;
  if (sourceType !== 'hashtag' || typeof sourceName !== 'string'
      || !/^#[a-z0-9_.äöüß-]{1,80}$/i.test(sourceName)) return null;
  return {
    sourceType,
    sourceName,
    originSource: combined ? 'Wien Deals Combined Graph' : 'Meta Instagram Hashtag API',
  };
}

export function normalizeSocialAuditCandidate(input = {}, defaults = {}, now = new Date()) {
  const source = cleanText(input.auditSource || input.source || defaults.source || 'unknown', 120);
  const sourceLabel = cleanText(input.sourceLabel || defaults.sourceLabel || source, 160);
  const url = cleanText(input.url || input.permalink || input.postUrl, 1200);
  const text = candidateText(input);
  const displayParts = [input.caption, input.description, input.text, input.textSample]
    .map(value => cleanText(value, 4000)).filter(Boolean);
  const displayText = displayParts.filter((value, index) => !displayParts.some((other, j) =>
    j !== index && other.includes(value) && (other.length > value.length || j < index))).join(' ');
  const status = cleanText(input.status || defaults.status || (input.rejectionReason || input.reason ? 'rejected' : 'collector-accepted'), 40);
  const rejectionReason = cleanText(input.rejectionReason || input.reason, 240);
  const pubDate = isoDate(input.pubDate || input.sourcePublishedAt || input.timestamp);
  const pubDateMs = Date.parse(pubDate || '');
  const age = Number.isFinite(pubDateMs) ? (now.getTime() - pubDateMs) / DAY_MS : null;
  const ageDays = age === null ? null : Number(age.toFixed(2));
  const ownerUsername = normalizeUsername(
    input.ownerUsername || input.accountHandle || input.username || input.sourceAccount,
  );
  const merchantUsername = normalizeUsername(input.merchantUsername || input.providerUsername);
  const foodScore = foodDrinkScore(text);
  const evidenceText = candidateEvidenceText(input);
  const prose = textWithoutHashtags(evidenceText);
  const contentViennaSignal = hasViennaSignal(prose);
  const explicitViennaSignal = hasViennaSignal([
    input.location,
    input.distance,
    input.viennaEvidence?.detail,
    input.mediaEvidence?.ai?.locationText,
  ].filter(Boolean).join(' '));
  const verifiedViennaSignal = input.viennaVerified === true;
  const regularViennaSignal = verifiedViennaSignal || contentViennaSignal || explicitViennaSignal;
  const graphReference = {
    url, pubDate, ownerUsername, mediaId: input.id, caption: input.caption,
  };
  const graphViennaHashtag = regularViennaSignal ? '' : socialFoodReviewGraphViennaHashtag(defaults.graphOriginal, graphReference, now);
  const locationEvidenceKind = graphViennaHashtag ? 'original-vienna-hashtag-city-only' : '';
  const viennaSignal = regularViennaSignal || Boolean(graphViennaHashtag);
  const dealSignal = hasDealSignal(prose);
  const media = mediaAudit(input);
  const directPostUrl = /^https:\/\/(?:www\.|m\.)?(?:instagram\.com\/(?:p|reel|tv)\/|tiktok\.com\/@[^/]+\/video\/)/i.test(url);
  const fresh = age !== null && age >= -0.05 && age <= 7;
  const ownAccount = isFreeFinderSocialAccount(ownerUsername);
  const unsafeContent = isUnsafeSocialFoodReviewContent(evidenceText)
    || socialFoodReviewGraphViennaExcluded(defaults.graphOriginal, graphReference, now);
  const expiredOfferWindow = isExpiredSocialFoodReviewContent(evidenceText, pubDate, now);
  const reviewEligible = status === 'rejected'
    && directPostUrl
    && fresh
    && foodScore > 0
    && dealSignal
    && viennaSignal
    && !ownAccount
    && !unsafeContent
    && !expiredOfferWindow
    && !isHardSocialRejection(rejectionReason);
  const canonicalKey = canonicalSocialPostKey(url) || `${source}:${stableHash(`${url}|${input.id || ''}|${text.slice(0, 300)}`)}`;
  const graphDiscovery = reviewEligible && source === defaults.source && !defaults.graphOriginal && canonicalInstagramPostKey(url)
    ? reviewGraphDiscovery(input, source) : null;

  return {
    key: canonicalKey,
    id: cleanText(input.id, 180),
    source,
    sourceLabel,
    ...(graphDiscovery ? { graphDiscovery } : {}),
    platform: inferredPlatform(input, source),
    status,
    stage: status === 'rejected' ? 'collector-rejected' : 'collector-accepted',
    url,
    title: cleanText(input.title || input.brand || (ownerUsername ? `@${ownerUsername}` : ''), 180),
    textSample: cleanText(text, 700),
    displayText,
    originalOcrText: cleanText(input.mediaEvidence?.ocrText, 4000),
    ownerUsername,
    ownerRole: cleanText(input.ownerRole || input.accountType, 40),
    merchantUsername,
    pubDate,
    ageDays,
    rejectionReason,
    lossCategory: status === 'rejected' ? normalizeLossReason(rejectionReason) : '',
    collectorScore: Number.isFinite(Number(input.score ?? input.qualityScore)) ? Number(input.score ?? input.qualityScore) : null,
    foodDrinkScore: foodScore,
    foodDrinkRelevant: foodScore > 0,
    dealSignal,
    viennaSignal,
    contentViennaSignal,
    explicitViennaSignal,
    verifiedViennaSignal,
    ...(graphViennaHashtag ? { originalViennaHashtag: graphViennaHashtag, locationEvidenceKind } : {}),
    ownAccount,
    unsafeContent,
    expiredOfferWindow,
    media,
    reviewEligible,
  };
}

function rowHash(row) {
  return stableHash(`${row.source}|${row.lossCategory}|${row.key}`);
}

export function buildStratifiedAuditSample(rows, limit = 80) {
  const candidates = (Array.isArray(rows) ? rows : [])
    .filter((row) => (
      row.status === 'rejected'
      && row.foodDrinkRelevant
      && typeof row.ageDays === 'number'
      && row.ageDays >= -0.05
      && row.ageDays <= 7
    ))
    .sort((left, right) => rowHash(left).localeCompare(rowHash(right)));
  const groups = new Map();
  for (const row of candidates) {
    const key = `${row.source}|${row.lossCategory || 'unknown'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const orderedGroups = [...groups.entries()]
    .sort((left, right) => right[1].length - left[1].length || left[0].localeCompare(right[0]));
  const sample = [];
  let round = 0;
  while (sample.length < limit) {
    let added = 0;
    for (const [, group] of orderedGroups) {
      if (group[round]) {
        sample.push(group[round]);
        added += 1;
        if (sample.length >= limit) break;
      }
    }
    if (!added) break;
    round += 1;
  }
  return sample;
}

function increment(counts, key) {
  const normalized = cleanText(key || 'unknown', 160);
  counts[normalized] = (counts[normalized] || 0) + 1;
}

function sortedCounts(counts) {
  return Object.fromEntries(Object.entries(counts).sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])));
}

export function isFoodDrinkFeedbackEvent(event = {}) {
  const category = cleanText(event.category, 80).toLowerCase();
  return event.socialFoodReview === true
    || ['essen', 'kaffee', 'trinken', 'essen & trinken', 'food', 'food & drink', 'restaurant'].includes(category);
}

function postCounts(rows, outcomes) {
  const count = test => rows.filter(row => test(row, outcomes.get(row.key))).length;
  return {
    discovered: rows.length,
    foodDrinkDiscovered: count(row => row.foodDrinkRelevant),
    collectorAccepted: count(row => row.status === 'collector-accepted'),
    collectorRejected: count(row => row.status === 'rejected'),
    foodDrinkRejected: count(row => row.foodDrinkRelevant && row.status === 'rejected'),
    mediaAttempted: count(row => row.media?.attempted),
    reviewEligible: count(row => row.reviewEligible),
    slackSent: count((_, result) => result?.slackSent),
    manuallyApproved: count((_, result) => result?.decision === 'approved'),
    manuallyRejected: count((_, result) => result?.decision === 'rejected'),
    published: count((_, result) => result?.published),
  };
}

export function buildSocialFoodFunnel(observations, feedbackEvents = [], now = new Date()) {
  const sourceCounts = {}, lossReasons = {};
  const rows = dedupeAuditRows(observations);
  const keys = new Map(rows.map(row => [row.key, row]));
  const ids = new Map();
  for (const row of rows) {
    increment(sourceCounts, row.source);
    if (row.foodDrinkRelevant && row.status === 'rejected') increment(lossReasons, row.lossCategory);
    if (row.id) ids.set(row.id, ids.has(row.id) ? null : row.key);
  }
  const feedback = (Array.isArray(feedbackEvents) ? feedbackEvents : []).filter(isFoodDrinkFeedbackEvent);
  const outcomes = new Map();
  const start = +now - 7 * DAY_MS;
  const feedbackCoverage = { events: feedback.length, matchedPosts: 0, repeatedEvents: 0, olderOutsideSnapshot: 0, unmatched: 0 };
  for (const event of feedback) {
    const urlKey = canonicalSocialPostKey(event.url);
    // Never use a weaker deal ID to override a conflicting post identity.
    const key = urlKey || event.postKey || ids.get(event.dealId);
    const date = Date.parse(event.decidedAt || event.slackSentAt || event.updatedAt);
    if (!keys.has(key) || (urlKey && event.postKey && urlKey !== event.postKey)) {
      if (date < start) feedbackCoverage.olderOutsideSnapshot++;
      else feedbackCoverage.unmatched++;
      continue;
    }
    const previous = outcomes.get(key);
    if (previous) feedbackCoverage.repeatedEvents++;
    const time = Number.isFinite(date) ? date : -Infinity;
    const newerDecision = ['approved', 'rejected'].includes(event.decision) && time >= (previous?.decisionAt ?? -Infinity);
    outcomes.set(key, {
      slackSent: Boolean(previous?.slackSent || event.slackSentAt),
      published: previous?.published || event.publicationStatus === 'published',
      decision: newerDecision ? event.decision : previous?.decision,
      decisionAt: newerDecision ? time : previous?.decisionAt,
    });
  }
  feedbackCoverage.matchedPosts = outcomes.size;
  const recent = rows.filter(row => Date.parse(row.pubDate) >= start && Date.parse(row.pubDate) <= +now);
  const platforms = [...new Set(recent.map(row => row.platform || 'unknown'))];
  return {
    definitions: {
      discovered: 'Unique posts in this snapshot. Each outcome is counted at most once per matching post.',
      collectorAccepted: 'Technically extracted. Independent review can also recover a rejected post.',
      slackSent: 'At least one confirmed Slack timestamp.',
      manuallyApproved: 'Latest recorded decision on the matching post is approval.',
      manuallyRejected: 'Latest recorded decision on the matching post is rejection.',
      published: 'At least one confirmed publication of the matching post.',
    },
    counts: postCounts(rows, outcomes),
    feedbackCoverage,
    publishedPostWindow: {
      from: new Date(start).toISOString(), through: now.toISOString(), excludedOrUndated: rows.length - recent.length,
      counts: postCounts(recent, outcomes),
      byPlatform: Object.fromEntries(platforms.map(platform => [platform,
        postCounts(recent.filter(row => (row.platform || 'unknown') === platform), outcomes)])),
    },
    sourceCounts: sortedCounts(sourceCounts),
    foodLossReasons: sortedCounts(lossReasons),
  };
}

function inferredReviewType(row) {
  const text = row.textSample;
  if (/\b(?:1\s*[+x:]\s*1|2\s*(?:fuer|für|for)\s*1|bogo)\b/i.test(text)
      || /\b(?:zweite(?:r|s|n)?|second)\s+\p{L}[^.!?]{0,45}\b(?:gratis|kostenlos|free|on\s+us|aufs\s+haus)\b/iu.test(text)) return 'bogo';
  if (/\b(?:gratis|kostenlos|freebie|geschenkt|on\s+us|aufs\s+haus)\b/i.test(text)) return 'gratis';
  return 'rabatt';
}

function inferredReviewCategory(row) {
  return /\b(?:kaffee|coffee|espresso|latte|matcha|boba|bubble\s*tea)\b/i.test(row.textSample)
    ? 'kaffee'
    : 'essen';
}

function inferredReviewIdentity(row) {
  const bylineUsername = normalizeInstagramUsername(
    row.textSample.match(/(?:likes?|comments?)\s*[-–]\s*([a-z0-9._]{2,30})\s+(?:am|on)\s+/i)?.[1],
  );
  const ownerUsername = normalizeInstagramUsername(row.ownerUsername || bylineUsername);
  const merchantUsername = normalizeInstagramUsername(row.merchantUsername)
    || (inferInstagramAccountRole({ username: ownerUsername }) === 'merchant' ? ownerUsername : '');
  const headingBrand = cleanText(row.title, 180).match(/^(.{2,90}?)\s+(?:auf|on)\s+Instagram\s*:/i)?.[1] || '';
  const locationBrandCandidate = cleanText(row.textSample.match(/📍\s*([^|,\n]{2,60})\s*(?:[|,])/u)?.[1], 60);
  const locationBrand = locationBrandCandidate && !/\d|^(?:wien|vienna)$/i.test(locationBrandCandidate)
    ? locationBrandCandidate
    : '';
  const uppercaseBrand = row.textSample.match(/\b[Bb]ei\s+([A-ZÄÖÜ][A-ZÄÖÜ0-9][A-ZÄÖÜ0-9&.'’_-]{1,38})\b/u)?.[1] || '';
  let brand = locationBrand || (merchantUsername
    ? instagramUsernameDisplayName(merchantUsername)
    : cleanText(headingBrand || uppercaseBrand, 90));
  if (uppercaseBrand && brand === uppercaseBrand) brand = instagramUsernameDisplayName(uppercaseBrand.toLowerCase());
  if (/^2[‘'’]?nd\s+street\s+burger$/i.test(brand)) brand = '2nd Street Burger';
  if (!brand) brand = ownerUsername ? instagramUsernameDisplayName(ownerUsername) : 'Social Food Fund';
  return { ownerUsername, merchantUsername, brand };
}

function inferredReviewTitle(row, brand) {
  const concrete = concreteFoodOfferTitle(row.displayText || row.textSample);
  if (concrete) return concrete;
  if (row.locationEvidenceKind === 'original-vienna-hashtag-city-only') {
    const firstSentence = textWithoutHashtags(row.displayText).split(/[!?;]/, 1)[0].trim();
    if (firstSentence.length <= 110 && foodDrinkScore(firstSentence) > 0
      && /\b1\s*\+\s*1\b/i.test(firstSentence)) return firstSentence;
  }
  const percent = row.textSample.match(/\b(\d{1,2}\s*%\s*Rabatt\s+auf\s+[^.!?📍#⏰]{2,80})/i)?.[1];
  if (percent) {
    const offer = cleanText(percent, 100)
      .replace(/[^\p{L}\p{N}%€.'’ -]+$/gu, '')
      .replace(/\bALLE\b/g, 'alle')
      .trim();
    return `${offer} bei ${brand}`;
  }
  const happyHour = row.textSample.match(/\b(Happy\s+Hour[^.!?📍#]{0,85})/i)?.[1];
  if (happyHour) return `${cleanText(happyHour, 100)} bei ${brand}`;
  const priceOffer = row.textSample.match(/\b((?:[\p{L}\p{N}&+.'’_-]+\s+){0,6}(?:für\s+|fuer\s+|for\s+)?nur\s+€\s*\d{1,3}(?:[,.]\d{1,2})?)/iu)?.[1];
  if (priceOffer) return `${cleanText(priceOffer, 105)} bei ${brand}`;
  const titleSignal = cleanText(row.title, 130);
  return titleSignal && !/\s(?:auf|on)\s+Instagram\s*:/i.test(titleSignal)
    ? titleSignal
    : `Food-Angebot bei ${brand}`;
}

export function buildSocialFoodReviewDeal(row, now = new Date()) {
  if (!row?.reviewEligible) return null;
  const identity = inferredReviewIdentity(row);
  const title = inferredReviewTitle(row, identity.brand);
  const pubDate = new Date(row.pubDate);
  let offerWindow = Number.isNaN(pubDate.getTime())
    ? null
    : extractActiveOfferWindow(row.textSample, { now, pubDate });
  const durationWeeks = row.textSample.match(/\bab\s+heute\b.{0,50}?\b(\d{1,2})\s+wochen\s+lang\b/i)?.[1];
  if (!offerWindow && durationWeeks && !Number.isNaN(pubDate.getTime())) {
    const endDate = new Date(pubDate);
    endDate.setUTCDate(endDate.getUTCDate() + Number(durationWeeks) * 7);
    endDate.setUTCHours(23, 59, 59, 999);
    offerWindow = {
      kind: 'relative-duration',
      startDate: pubDate,
      endDate,
      evidence: `ab heute ${durationWeeks} Wochen lang`,
    };
  }
  const fallbackReviewEnd = Number.isNaN(pubDate.getTime())
    ? null
    : new Date(Math.min(
      now.getTime() + 72 * 60 * 60 * 1000,
      pubDate.getTime() + 7 * DAY_MS,
    ));
  const hasExplicitEnd = Boolean(offerWindow?.endDate);
  const cityOnly = row.locationEvidenceKind === 'original-vienna-hashtag-city-only';
  const publicationSource = cityOnly ? 'instagram-graph-timestamp' : `${row.platform}.collector-evidence`;
  const validFrom = offerWindow?.startDate?.toISOString().slice(0, 10) || '';
  const validUntil = hasExplicitEnd
    ? offerWindow.endDate.toISOString()
    : (fallbackReviewEnd && fallbackReviewEnd.getTime() > now.getTime() ? fallbackReviewEnd.toISOString() : '');
  const expiryKind = hasExplicitEnd ? offerWindow.kind : (validUntil ? 'review-ttl' : '');
  const expirySource = hasExplicitEnd ? 'social-post-content-date' : (validUntil ? 'short-review-ttl' : '');
  const extracted = advanceDealLifecycle({
    id: `social-food-review-${stableHash(row.key)}`,
    title,
    brand: identity.brand,
    description: cleanText(socialOfferDisplayText(row.displayText ?? row.textSample, row.originalOcrText), 4000),
    type: inferredReviewType(row),
    category: inferredReviewCategory(row),
    source: row.platform === 'tiktok' ? 'TikTok Review' : 'Instagram Review',
    originSource: row.sourceLabel || row.source,
    ...(row.graphDiscovery ? { graphDiscovery: row.graphDiscovery } : {}),
    url: row.url,
    pubDate: row.pubDate,
    sourcePublishedAt: row.pubDate,
    pubDateSource: publicationSource,
    sourcePublishedAtSource: publicationSource,
    discoveredAt: now.toISOString(),
    expires: validUntil,
    validFrom,
    validUntil,
    expiryKind,
    expirySource,
    expiresSource: expirySource,
    dateConfidence: hasExplicitEnd ? 'high' : (validUntil ? 'low' : ''),
    distance: 'Wien',
    location: 'Wien',
    city: 'Wien',
    viennaVerified: false,
    ...(cityOnly ? {
      viennaEvidence: { verified: true, source: 'instagram-caption-hashtag', detail: row.originalViennaHashtag, scope: 'city' },
    } : {}),
    qualityScore: Math.max(35, Math.min(69, Number(row.collectorScore || 50))),
    reviewTier: 'manual-food-review',
    socialFoodReview: true,
    socialFoodReviewReason: row.rejectionReason,
    socialFoodAuditKey: row.key,
    ownerUsername: identity.ownerUsername,
    sourceAccountType: inferInstagramAccountRole({ username: identity.ownerUsername }),
    scoutUsername: row.ownerRole === 'creator' || row.ownerRole === 'discovery' ? identity.ownerUsername : '',
    merchantUsername: identity.merchantUsername,
    evidence: {
      originalOcrText: row.originalOcrText || '',
      socialFoodAudit: {
        source: row.source,
        lossCategory: row.lossCategory,
        foodDrinkScore: row.foodDrinkScore,
        dealSignal: row.dealSignal,
        viennaSignal: row.viennaSignal,
        contentViennaSignal: row.contentViennaSignal,
        explicitViennaSignal: row.explicitViennaSignal,
        verifiedViennaSignal: row.verifiedViennaSignal,
        ...(cityOnly ? {
          locationEvidenceKind: row.locationEvidenceKind,
          originalViennaHashtag: row.originalViennaHashtag,
        } : {}),
        ownAccount: row.ownAccount,
        unsafeContent: row.unsafeContent,
        expiredOfferWindow: row.expiredOfferWindow,
        hardRejection: isHardSocialRejection(row.rejectionReason),
        media: row.media,
      },
    },
    hot: false,
    isNew: true,
    priority: 20,
    votes: 0,
  }, 'discovered', { at: now });
  return advanceDealLifecycle(extracted, 'extracted', { at: now });
}

export function dedupeAuditRows(rows) {
  const byKey = new Map();
  for (const row of rows) {
    if (!row?.key) continue;
    const previous = byKey.get(row.key);
    const previousAccepted = previous?.status === 'collector-accepted';
    const rowAccepted = row.status === 'collector-accepted';
    if (!previous || (!previousAccepted && rowAccepted) || (!previousAccepted && !previous.reviewEligible && row.reviewEligible)) {
      byKey.set(row.key, row);
    }
  }
  return [...byKey.values()];
}

export { cleanText, lifecycleState, stableHash };
