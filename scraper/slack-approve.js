import { editorialPeriod, editorialSignal } from './editorial-priority.js';
import {isDeepStrictEqual} from 'node:util';
import {readMenuPhotoEvidence,menuPhotoSuggestion,menuPhotoProduct,currentMenuPrices} from './menu-photo-evidence.js';
import {communityApprovalVersionMatches} from './community-single-approval.js';
import { mcflurryApprovalHold, mcflurryPost } from './reviewed-mcflurry-coupon.js';
import { pizzaPost, prepareReviewedCampaign, reviewedCampaignHold, reviewedCouponAliasHold, isReviewedCampaignRetry } from './reviewed-pending-campaigns.js';
import { prepareReviewedApprovalCopy } from './approval-reviewed-source-copy.js';
import { curatedMerchantTask, isReviewedMerchantHome } from './merchant-offer-discovery.js';
import { originalDailyCampaignWindow, originalDailyClockMismatch } from '../scripts/expiry-embedded-clock-range.mjs';
import { bogoTitleMismatch, publicationTitleIssue } from './offer-title-utils.js';
import { basicCopyHold, contradictedOfferPriceHold, prepareTwoStagePublication } from './approval-two-stage.js';
import { captureMapEnrichmentInput, projectEnrichmentDeal } from './deal-enrichment-state.js';
import { officialFoodOfferKey } from './power-food-sources.js';
import { canMergeApprovedDealRecords, preferredDuplicateKeeper } from '../scripts/live-deal-duplicates.mjs';
import '../sentry/instrument.mjs';
import fs from 'fs';
import { isViennaFlight } from './vienna-flight-offer.js';
import path from 'path';
import { fileURLToPath } from 'url';
import { cleanText, extractDealsFromThreadMessages, extractSlackMessageText } from './slack-digest-utils.js';
import { normalizeCategoryForScraper } from './category-utils.js';
import {
  filterModeratedDeals,
  loadDealModeration,
  moderationCounts,
} from './deal-moderation-utils.js';
import { inspectDealUrlHealth, isVagueExpiry, matchingGraphOfferDays, normalizeDealExpiry, parseExpiryDetails, repairObservationExpiry, repairStartOnlyExpiry } from './expiry-utils.js';
import { copyOfferPeriod, hasReviewedOfferPeriod, offerPeriodFields } from './offer-period-fields.js';
import { matchingScheduledOffer } from './explicit-offer-period.js';
import { hasOnlyPreviewDescription, preisjaegerThreadId } from './approval-source-evidence.js';
import { isSupportedIamstudentApprovalUrl, isReviewedIamstudentApprovalEvidence, iamstudentApprovalDateHold, prepareIamstudentApprovalCopy, prepareIamstudentApprovalPeriod } from './approval-iamstudent-source-evidence.js';
import { isRestoredIamstudentApprovalRetry, MISSING_PRODUCT_PHOTO, productPhotoRecovery, isolatedPhotoRecovery } from './approval-restored-source-retry.js';
import { isDealNewByDate } from './deal-freshness-utils.js';
import { buildReport, buildSummary, hasViennaAreaConflict, validateDealsForSlack } from './deal-validity-agent.js';
import { isVorteilsclubDeal } from './deal-discovery-policy.js';
import { canonicalSocialPostKey, mergeDealEvidence, officialOmvVariantKey } from './deal-evidence-utils.js';
import { advanceDealLifecycle } from './deal-lifecycle.js';
import { isCommunitySubmission, prepareCommunityApproval } from './community-review-utils.js';
import { approvedFlyerTitle, FLYER_EDIT, retainFlyerSourceTime } from './approved-flyer-title.js';
import { compactApprovedPickupTitle, menuTitleReview, preparePublicationTitle, verifiedSelectionList } from './pre-publication-title.js';
import {prepareApprovedDealImage,dealImagePreviewBlock,createDealImagePreviewCheck} from './deal-image-pilot.js';
import {prepareOwnerGalleryImage} from './owner-gallery-approval.js';
import {needsOwnerGalleryRetry,reviewedBakeryCalendarDay,reviewedGenusszeitCalendar,reviewedFleischmarktOpening} from './owner-gallery-offers.js';
import {requiresUnlabelledPhotoReview} from './deal-image-review-policy.js';
import { normalizeApprovedDealImage } from '../scripts/deal-photo-contract.mjs';
import { captureApprovedExpiryEvidence, readApprovedExpiryEvidence } from '../scripts/approved-expiry-evidence.mjs';
import { findApprovalAddresses, isApprovalMapReason, requireApprovalMap } from '../scripts/approval-map-readiness.mjs';
import {
  loadReviewFeedback,
  resolveHumanReviewDecision,
  upsertReviewFeedback,
  writeReviewFeedback,
} from './deal-review-feedback.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const DEALS_JSON_PATH = path.join(DOCS_DIR, 'deals.json');
const PENDING_ALL_PATH = process.env.COMMUNITY_QUEUE_PATH || path.join(DOCS_DIR, 'deals-pending-all.json');
const REVIEW_FEEDBACK_PATH = path.join(DOCS_DIR, 'deal-review-feedback.json');
const ENV_PATH = path.join(ROOT, '.env');

function loadEnvFile() {
  if (!fs.existsSync(ENV_PATH)) return;
  const lines = fs.readFileSync(ENV_PATH, 'utf-8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile();

const SLACK_BOT_TOKEN = process.env.SLACK_BOT_TOKEN || '';
const SLACK_CHANNEL_ID = process.env.SLACK_CHANNEL_ID || '';
const APPROVE_SLACK_CHANNEL_ID = cleanText(process.env.APPROVE_SLACK_CHANNEL_ID || '');
const APPROVE_SLACK_MESSAGE_TS = cleanText(process.env.APPROVE_SLACK_MESSAGE_TS || '');
const APPROVE_SLACK_REACTION = cleanText(process.env.APPROVE_SLACK_REACTION || '');
const APPROVE_SLACK_REACTION_USER = cleanText(process.env.APPROVE_SLACK_REACTION_USER || '');
const MAX_APPROVAL_URL_EXPIRY_CHECKS = Number(process.env.MAX_APPROVAL_URL_EXPIRY_CHECKS || 50);
const APPROVE_FULL_SCAN_MAX_THREADS = Number(process.env.APPROVE_FULL_SCAN_MAX_THREADS || 8);
const APPROVE_FULL_SCAN_MAX_DEALS = Number(process.env.APPROVE_FULL_SCAN_MAX_DEALS || 250);
const PENDING_QUEUE_TTL_DAYS = Number(process.env.PENDING_QUEUE_TTL_DAYS || 14);
const BLOCKED_APPROVAL_URL_PATTERNS = [
  /tiktok\.com\/@planetmatters\/video\/7634961057521437975/i,
  /tiktok\.com\/@viennas_joy\/video\/7635566976642911510/i,
];

function ensureObject(value, fallback = {}) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : fallback;
}

function ensureArray(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeEditKey(value) {
  return cleanText(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

function parseFlexibleDateInput(value, mode = 'datetime') {
  const raw = cleanText(value);
  if (!raw) return '';

  const direct = new Date(raw);
  if (!Number.isNaN(direct.getTime())) {
    if (mode === 'expiry') {
      const d = new Date(direct);
      d.setHours(23, 59, 59, 999);
      return d.toISOString();
    }
    return direct.toISOString();
  }

  const dmY = raw.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/);
  if (dmY) {
    const day = Number(dmY[1]);
    const month = Number(dmY[2]);
    const year = Number(dmY[3].length === 2 ? `20${dmY[3]}` : dmY[3]);
    const isoBase = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const iso = mode === 'expiry' ? `${isoBase}T23:59:59.999` : `${isoBase}T12:00:00.000`;
    const parsed = new Date(iso);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }

  return '';
}

function normalizeEditFieldName(value) {
  const key = normalizeEditKey(value);
  if (!key) return '';

  const fieldMap = new Map([
    [['titel', 'title', 'headline', 'ueberschrift'], 'title'],
    [['brand', 'marke', 'restaurant', 'restaurantname', 'anbieter'], 'brand'],
    [['ort', 'location', 'distance', 'adresse', 'bezirk'], 'distance'],
    [['beschreibung', 'description', 'desc', 'memo', 'text'], 'description'],
    [['link', 'url', 'direktlink', 'posturl', 'zielurl'], 'url'],
    [['kategorie', 'category'], 'category'],
    [['typ', 'type', 'dealtyp', 'angebotstyp'], 'type'],
    [['logo', 'emoji', 'icon'], 'logo'],
    [['datum', 'pubdate', 'postdate', 'angebotsdatum'], 'pubDate'],
    [['ablauf', 'expires', 'gueltigbis', 'gultigbis', 'validuntil', 'enddatum'], 'expires'],
    [['quelle', 'source'], 'source'],
  ]);

  for (const [keys, target] of fieldMap.entries()) {
    if (keys.includes(key)) return target;
  }
  return '';
}

function normalizeEditedFieldValue(field, value) {
  const raw = cleanText(value);
  if (!raw) return '';

  if (field === 'pubDate') {
    return parseFlexibleDateInput(raw, 'datetime') || raw;
  }

  if (field === 'expires') {
    return parseFlexibleDateInput(raw, 'expiry') || raw;
  }

  if (field === 'category' || field === 'type') {
    return raw.toLowerCase();
  }

  return raw;
}

function parseSlackEditCommand(messageText) {
  const text = cleanText(messageText);
  if (!text) return null;

  const match = text.match(/^edit(?:iere)?\s+([^\s|;]+)\s+([\s\S]+)$/i);
  if (!match) return null;

  const target = cleanText(match[1]);
  const body = cleanText(match[2]);
  if (!target || !body) return null;

  const changes = {};
  const segments = body.split(/\s*(?:\||;|\n)\s*/).filter(Boolean);
  for (const segment of segments) {
    const fieldMatch = segment.match(/^([^:]+):\s*(.+)$/) || segment.match(/^([^\s:]+)\s+(.+)$/);
    if (!fieldMatch) continue;
    const field = normalizeEditFieldName(fieldMatch[1]);
    const value = normalizeEditedFieldValue(field, fieldMatch[2]);
    if (!field || !value) continue;
    changes[field] = value;
  }

  if (Object.keys(changes).length === 0) return null;
  return { target, changes };
}

function findDealIndexByEditTarget(deals, target) {
  const normalizedTarget = cleanText(target);
  if (!normalizedTarget) return -1;

  const numericTarget = Number(normalizedTarget);
  if (Number.isInteger(numericTarget)) {
    const byOrder = deals.findIndex((deal, index) => Number(deal?.order || index + 1) === numericTarget);
    if (byOrder >= 0) return byOrder;
  }

  const lowered = normalizedTarget.toLowerCase();
  return deals.findIndex((deal) => {
    return lowered === cleanText(deal?.id).toLowerCase() ||
      lowered === cleanText(deal?.slackTs).toLowerCase() ||
      lowered === cleanText(deal?.submissionId).toLowerCase();
  });
}

function applyEditChangesToDeal(deal, changes, message) {
  const next = { ...deal };
  for (const [field, value] of Object.entries(changes)) {
    next[field] = value;
  }

  if (changes.pubDate) {
    next.sourcePublishedAt = changes.pubDate;
    next.sourcePublishedAtSource = 'slack.human-review';
    next.pubDateSource = 'slack.human-review';
  }
  if (changes.expires) {
    // The inferred two-day literal must not become a human-reviewed period
    // when the reviewer replaces its end date in the thread.
    if (matchingGraphOfferDays(deal)) copyOfferPeriod(next, { expires: changes.expires });
    next.validUntil = changes.expires;
    next.expirySource = 'slack.human-review';
    next.expiresSource = 'slack.human-review';
    next.dateConfidence = 'high';
  }

  next.editedInSlack = true;
  next.slackEditedAt = new Date().toISOString();
  next.slackEditedFields = [...new Set([...(ensureArray(deal?.slackEditedFields)), ...Object.keys(changes)])];
  next.lastSlackEditTs = cleanText(message?.ts);
  return next;
}

function applySlackEdits(deals, threadMessages) {
  const editedDeals = deals.map((deal, index) => ({
    ...deal,
    order: Number(deal?.order || index + 1),
  }));
  const unresolvedTargets = [];
  let appliedCount = 0;

  for (const message of threadMessages) {
    const parsed = parseSlackEditCommand(extractSlackMessageText(message));
    if (!parsed) continue;

    const targetIndex = findDealIndexByEditTarget(editedDeals, parsed.target);
    if (targetIndex < 0) {
      unresolvedTargets.push(parsed.target);
      continue;
    }

    if (Number(message.ts) <= Number(editedDeals[targetIndex].slackFormEditTs || 0)) continue;
    editedDeals[targetIndex] = applyEditChangesToDeal(editedDeals[targetIndex], parsed.changes, message);
    appliedCount += 1;
  }

  return {
    deals: editedDeals,
    appliedCount,
    unresolvedTargets: [...new Set(unresolvedTargets)],
  };
}

function mergeParsedDealsWithQueue(parsedDeals, queuedDeals) {
  const queuedBySlackTs = new Map(ensureArray(queuedDeals)
    .map((deal) => [cleanText(deal.slackTs), deal])
    .filter(([slackTs]) => slackTs));
  if (ensureArray(parsedDeals).length === 0) return ensureArray(queuedDeals);
  return parsedDeals.map((parsed) => {
    const queued = queuedBySlackTs.get(cleanText(parsed.slackTs));
    if (!queued || (parsed.id && queued.id && parsed.id !== queued.id)
      || (parsed.url && queued.url && parsed.url !== queued.url)) return parsed;
    return {
      ...queued,
      ...parsed,
      // Slack is a preview, not the authoritative full editorial text. Human
      // thread edits are applied afterwards; form edits below retain priority.
      ...Object.fromEntries(['title', 'description', 'brand', 'source', 'originSource', 'evidence',
        'address', 'distance', 'city', 'postalCode', 'category', 'type',
        'sourcePublishedAt', 'sourcePublishedAtSource', 'pubDate', 'pubDateSource',
        ].filter(field => Object.hasOwn(queued, field)).map(field => [field, queued[field]])),
      ...(offerPeriodFields.some(field => queued[field])
        ? Object.fromEntries(offerPeriodFields.map(field => [field, queued[field]])) : {}),
      ...(queued.cardEditorial?.appliedFields?.includes('expiryDisplayText')
        ? { expiryDisplayText: queued.expiryDisplayText } : {}),
      ...(queued.slackFormEditTs ? Object.fromEntries([
        ...ensureArray(queued.slackEditedFields), 'validOn', 'validFrom', 'validUntil',
        'expiresOriginal', 'expiryKind', 'expiryDisplayText',
      ].map(field => [field, queued[field] ?? ''])) : {}),
      pipelineLifecycle: queued.pipelineLifecycle,
      socialFoodReview: queued.socialFoodReview === true,
      firecrawlReview: queued.firecrawlReview === true,
      ownerUsername: cleanText(queued.ownerUsername || parsed.ownerUsername),
      sourceAccountType: cleanText(queued.sourceAccountType || parsed.sourceAccountType),
      scoutUsername: cleanText(queued.scoutUsername || parsed.scoutUsername),
      merchantUsername: cleanText(queued.merchantUsername || parsed.merchantUsername),
    };
  });
}

function normalizeUrl(url) {
  const text = cleanText(url);
  if (!text) return '';
  if (!/^https?:\/\//i.test(text)) return '';
  return text;
}

function slackTsNumber(value) {
  const num = Number.parseFloat(cleanText(value));
  return Number.isFinite(num) ? num : 0;
}

function pendingApprovalKey(deal) {
  const slackTs = cleanText(deal?.slackTs);
  if (slackTs) return `slack:${slackTs}`;
  const socialPostKey = canonicalSocialPostKey(deal?.url);
  if (socialPostKey) return socialPostKey;
  const id = cleanText(deal?.id);
  if (id) return `id:${id}`;
  const url = normalizeUrl(deal?.url).toLowerCase();
  const title = normalizeLooseText(deal?.title);
  if (url && title) return `url-title:${url}|${title}`;
  if (url) return `url:${url}`;
  return title ? `title:${title}` : '';
}

function uniqueDealsByApprovalKey(deals) {
  const byKey = new Map();
  for (const deal of deals) {
    const key = pendingApprovalKey(deal);
    if (!key) continue;
    const existing = byKey.get(key);
    byKey.set(key, existing ? mergeDealEvidence(existing, deal) : deal);
  }
  return [...byKey.values()];
}

// A full poll may see the very same reaction and the very same hold.
// Its clock is not a new human decision. Only restore the saved row after
// validation, and only if every other persisted field matches exactly.
export function preservePrivateHold(previous, current, now = new Date()) {
  const block = previous?.approvalBlock;
  const lifecycle = previous?.pipelineLifecycle;
  if (!previous || !current || !isCommunitySubmission(previous)
      || previous.id !== 'community:' + previous.submissionId
      || !previous.slackThreadTs || !previous.slackTs || !block?.noticeTs || !block.notifiedSignature
      || !Array.isArray(block.reasons) || !block.reasons.length || !current.approvalBlock
      || !lifecycle?.manualDecisionUser || lifecycle.manualDecision !== 'approved'
      || lifecycle.stage !== 'manually-approved' || !current.pipelineLifecycle
      || previous.publishedAt || previous.approvedAt || lifecycle.publishedAt
      || needsOwnerGalleryRetry(previous, now)) return current;
  const checked = Date.parse(current.approvalBlock.checkedAt);
  const observed = Date.parse(current.pipelineLifecycle.manualDecisionAt);
  if (!(checked > Date.parse(block.checkedAt) && checked <= +now && observed <= checked
      && observed > Date.parse(lifecycle.manualDecisionAt))) return current;
  const restored = {...current,
    approvalBlock: {...current.approvalBlock, checkedAt: block.checkedAt},
    pipelineLifecycle: {...current.pipelineLifecycle, manualDecisionAt: lifecycle.manualDecisionAt},
  };
  return isDeepStrictEqual(JSON.parse(JSON.stringify(previous)), JSON.parse(JSON.stringify(restored)))
    ? previous : current;
}

function mergeRemainingPendingQueue(allQueuedDeals, checkedDeals, stillUnapprovedDeals) {
  const checkedKeys = new Set(checkedDeals.map(pendingApprovalKey).filter(Boolean));
  const original = new Map();
  for (const deal of allQueuedDeals) {
    const key = pendingApprovalKey(deal);
    if (checkedKeys.has(key)) original.set(key, original.has(key) ? null : deal);
  }
  let unchanged = 0;
  const pending = stillUnapprovedDeals.map(deal => {
    const saved = preservePrivateHold(original.get(pendingApprovalKey(deal)), deal);
    if (saved !== deal) unchanged++;
    return saved;
  });
  if (unchanged) console.log('Private review unchanged holds ' + unchanged);
  return uniqueDealsByApprovalKey([
    ...allQueuedDeals.filter((deal) => !checkedKeys.has(pendingApprovalKey(deal))),
    ...pending,
  ]);
}

function isBlockedApprovalDeal(deal) {
  const url = normalizeUrl(deal?.url);
  return BLOCKED_APPROVAL_URL_PATTERNS.some((pattern) => pattern.test(url));
}

function normalizeLooseText(value) {
  return cleanText(String(value || ''))
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/discount/g, 'rabatt')
    .replace(/\bfree\b/g, 'gratis')
    .replace(/all you can eat/g, 'brunch')
    .replace(/2for1/g, '1+1')
    .replace(/buy one get one/g, '1+1')
    .replace(/[^a-z0-9%+ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeBrandSignature(value) {
  return normalizeLooseText(value)
    .replace(/\b(restaurant|osterreich|austria|wien|vienna|gmbh|cafe|café|food|store|stores|official)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getCanonicalUrlBrandKey(deal) {
  return getSameUrlVariantKey(deal);
}

function getSameUrlVariantKey(deal) {
  if (isViennaFlight(deal)) return `flight-offer:${deal.id}`;
  const officialKey = officialFoodOfferKey(deal) || officialOmvVariantKey(deal);
  if (officialKey) return officialKey;
  const id = cleanText(deal?.id).toLowerCase();
  const brand = normalizeBrandSignature(deal?.brand);
  const url = normalizeUrl(deal?.url).toLowerCase();
  const title = normalizeLooseText(deal?.title);
  if (!brand || !url || !title) return '';

  const sourceText = normalizeLooseText([deal?.source, deal?.originSource].filter(Boolean).join(' '));
  const isJoeOmvFreeTaste =
    id.startsWith('joe-omv-viva-free-taste-') ||
    (
      sourceText.includes('jo bonus club') &&
      brand.includes('omv viva') &&
      /gratis/.test(title) &&
      /(coconut|strawberry|sunny|orange|espresso|sparkling|tonic|iced|matcha|latte|sunset)/.test(title)
    );

  if (!isJoeOmvFreeTaste) return '';
  return `${brand}|${url}|${title}`;
}

function getApprovedMergeKeys(deal) {
  const keys = [
    getCanonicalSocialPostKey(deal),
    getCanonicalUrlBrandKey(deal),
    cleanText(deal?.id),
  ];

  return keys.filter(Boolean);
}

function isExactLiveDuplicate(deal, liveDeal) {
  return canMergeApprovedDealRecords(deal, liveDeal);
}

function getLiveFallbackKeys(deal) {
  const keys = getApprovedMergeKeys(deal);
  const title = normalizeLooseText(deal?.title);
  const brand = normalizeBrandSignature(deal?.brand);
  if (title.length >= 10 && brand) keys.push(`title-brand:${brand}|${title}`);
  return [...new Set(keys)];
}

function filterAlreadyLiveFallbackDeals(deals, queuedDeals, liveDeals) {
  const queuedByKey = new Map(
    ensureArray(queuedDeals)
      .map((deal) => [pendingApprovalKey(deal), deal])
      .filter(([key]) => Boolean(key)),
  );
  const liveByKey = new Map();
  for (const liveDeal of ensureArray(liveDeals)) {
    for (const key of getLiveFallbackKeys(liveDeal)) {
      const matching = liveByKey.get(key) || [];
      matching.push(liveDeal);
      liveByKey.set(key, matching);
    }
  }
  const removed = [];
  const filtered = ensureArray(deals).filter((deal) => {
    const approvalKey = pendingApprovalKey(deal);
    const queuedDeal = approvalKey ? queuedByKey.get(approvalKey) : null;
    const liveMatches = getLiveFallbackKeys(deal)
      .flatMap((key) => liveByKey.get(key) || []);
    if (liveMatches.length === 0) return true;

    const explicitlyEdited = deal.editedInSlack === true
      || queuedDeal?.editedInSlack === true
      || ensureArray(deal.slackEditedFields).length > 0
      || ensureArray(queuedDeal?.slackEditedFields).length > 0;
    if (explicitlyEdited) return true;

    // A title, post or landing page can contain multiple offers or periods.
    if (!liveMatches.some((liveDeal) => isExactLiveDuplicate(deal, liveDeal))) {
      return true;
    }

    removed.push(deal);
    return false;
  });
  return { deals: filtered, removed };
}

function isSocialDeal(deal) {
  const url = normalizeUrl(deal?.url).toLowerCase();
  return url.includes('instagram.com/') || url.includes('tiktok.com/');
}

function getCanonicalSocialPostKey(deal) {
  if (!isSocialDeal(deal)) return '';
  return canonicalSocialPostKey(deal?.url) || normalizeUrl(deal?.url).toLowerCase();
}

function getSemanticOfferKey(deal) {
  if (!isSocialDeal(deal)) return '';

  const brand = normalizeBrandSignature(deal?.brand);
  const title = normalizeLooseText(deal?.title);
  if (!brand || !title) return '';

  const percentMatch = title.match(/(\d+)\s*%/);
  if (percentMatch && /rabatt/.test(title)) {
    return `${brand}|${percentMatch[1]}%|rabatt`;
  }
  if (/1\s*\+\s*1|bogo/.test(title) && /pizza/.test(title)) {
    return `${brand}|1+1|pizza`;
  }
  if (/brunch/.test(title)) {
    return `${brand}|brunch`;
  }
  if (/gratis/.test(title) && /kaffee/.test(title)) {
    return `${brand}|gratis|kaffee`;
  }
  if (/gratis/.test(title) && /drink|getr[aä]nk|cola|limonade/.test(title)) {
    return `${brand}|gratis|drink`;
  }
  if (/gratis/.test(title) && /falafel|wrap|sandwich|burger|speisen|essen|gerichte|men[uü]/.test(title)) {
    return `${brand}|gratis|food`;
  }

  return '';
}

function dealRecencyScore(deal) {
  const approvedAt = Date.parse(cleanText(deal?.approvedAt) || '');
  if (!Number.isNaN(approvedAt)) return approvedAt;
  const pubDate = Date.parse(cleanText(deal?.pubDate) || '');
  if (!Number.isNaN(pubDate)) return pubDate;
  return 0;
}

function dealCompletenessScore(deal) {
  const location = cleanText([
    deal?.distance,
    deal?.address,
    deal?.postalCode,
    typeof deal?.location === 'string' ? deal.location : '',
  ].filter(Boolean).join(' '));
  const publicationSource = cleanText(deal?.sourcePublishedAtSource || deal?.pubDateSource);
  const descriptionLength = cleanText(deal?.description).length;
  const missingFields = ensureArray(deal?.missingFields).filter(Boolean).length;

  let score = 0;
  if (/\b1(?:0[1-9]|1\d|2[0-3])0\b/.test(location)) score += 14;
  else if (/\b(?:wien|vienna)\b/i.test(location)) score += 5;
  if (deal?.viennaVerified === true || deal?.viennaEvidence?.verified === true) score += 5;
  if (cleanText(deal?.validUntil || deal?.validOn || deal?.expires)) score += 6;
  if (cleanText(deal?.sourcePublishedAt || deal?.pubDate)) {
    score += /(?:slack\.message|fallback|discover|generated)/i.test(publicationSource) ? 2 : 6;
  }
  if (getCanonicalSocialPostKey(deal)) score += 3;
  score += Math.min(descriptionLength / 40, 5);
  score -= missingFields * 4;
  return score;
}

function pickBetterDeal(current, candidate) {
  if (candidate?.editedInSlack === true && current?.editedInSlack !== true) return candidate;

  const currentCompleteness = dealCompletenessScore(current);
  const candidateCompleteness = dealCompletenessScore(candidate);
  if (candidateCompleteness !== currentCompleteness) {
    return candidateCompleteness > currentCompleteness ? candidate : current;
  }

  const currentQuality = Number(current?.qualityScore) || 0;
  const candidateQuality = Number(candidate?.qualityScore) || 0;
  if (candidateQuality !== currentQuality) {
    return candidateQuality > currentQuality ? candidate : current;
  }

  const currentRecency = dealRecencyScore(current);
  const candidateRecency = dealRecencyScore(candidate);
  if (candidateRecency !== currentRecency) {
    return candidateRecency > currentRecency ? candidate : current;
  }

  const currentVotes = Number(current?.votes) || 0;
  const candidateVotes = Number(candidate?.votes) || 0;
  if (candidateVotes !== currentVotes) {
    return candidateVotes > currentVotes ? candidate : current;
  }

  const currentDescription = cleanText(current?.description).length;
  const candidateDescription = cleanText(candidate?.description).length;
  if (candidateDescription !== currentDescription) {
    return candidateDescription > currentDescription ? candidate : current;
  }

  return candidate;
}

function dedupeApprovedDeals(deals) {
  const byBrandUrl = new Map();
  const bySocialPost = new Map();
  const bySemanticKey = new Map();
  const deduped = [];

  for (const deal of deals) {
    let existingIndex = -1;

    const socialPostKey = getCanonicalSocialPostKey(deal);
    if (socialPostKey && bySocialPost.has(socialPostKey)) {
      existingIndex = bySocialPost.get(socialPostKey);
    }

    const brandUrlKey = existingIndex === -1 ? getCanonicalUrlBrandKey(deal) : '';
    if (brandUrlKey && byBrandUrl.has(brandUrlKey)) {
      existingIndex = byBrandUrl.get(brandUrlKey);
    }

    const semanticKey = existingIndex === -1 ? getSemanticOfferKey(deal) : '';
    if (semanticKey && bySemanticKey.has(semanticKey)) {
      existingIndex = bySemanticKey.get(semanticKey);
    }

    const sameId = deduped.findIndex(existing => cleanText(existing.id) && existing.id === deal.id);
    if (sameId >= 0) existingIndex = sameId;
    if (existingIndex >= 0 && !canMergeApprovedDealRecords(deduped[existingIndex], deal)) existingIndex = -1;

    if (existingIndex >= 0) {
      const current = deduped[existingIndex];
      const merged = current.id === deal.id ? pickBetterDeal(current, { ...current, ...deal })
        : preferredDuplicateKeeper(current, deal);
      deduped[existingIndex] = merged;

      const mergedSocialPostKey = getCanonicalSocialPostKey(merged);
      if (mergedSocialPostKey) bySocialPost.set(mergedSocialPostKey, existingIndex);

      const mergedBrandUrlKey = getCanonicalUrlBrandKey(merged);
      if (mergedBrandUrlKey) byBrandUrl.set(mergedBrandUrlKey, existingIndex);

      const mergedSemanticKey = getSemanticOfferKey(merged);
      if (mergedSemanticKey) bySemanticKey.set(mergedSemanticKey, existingIndex);
      continue;
    }

    const index = deduped.length;
    deduped.push(deal);
    if (socialPostKey) bySocialPost.set(socialPostKey, index);
    if (brandUrlKey) byBrandUrl.set(brandUrlKey, index);
    const newSemanticKey = getSemanticOfferKey(deal);
    if (newSemanticKey) bySemanticKey.set(newSemanticKey, index);
  }

  return deduped;
}

function toIsoDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString();
}

function normalizeDeal(raw, options = {}) {
  const deal = ensureObject(raw);
  const brand = cleanText(deal.brand) || 'Wien Deals';
  const title = cleanText(deal.title) || `${brand} Deal`;
  const description = cleanText(deal.description);
  const url = normalizeUrl(deal.url);
  const type = cleanText(deal.type).toLowerCase() || 'rabatt';
  const structuredLocation = deal.location && typeof deal.location === 'object'
    ? (deal.location.address || deal.location.streetAddress || deal.location.name || deal.location.city)
    : deal.location;
  const distance = cleanText(deal.distance || structuredLocation || deal.ort || deal.address || deal.city);
  const category = normalizeCategoryForScraper(deal.category, [
    brand,
    title,
    description,
    distance,
    url,
    type,
    deal.source,
    deal.originSource,
  ], deal);
  const pubDate = toIsoDate(deal.sourcePublishedAt || deal.postPublishedAt || deal.pubDate);
  const approvedAt = toIsoDate(deal.approvedAt);
  const rawMissing = Array.isArray(deal.missingFields) ? deal.missingFields : [];
  const hasExpiry = Boolean(cleanText(
    deal.expires || deal.validUntil || deal.validOn || deal.end_date || deal.validity_date || '',
  ));
  const resolvedMissingFields = new Set([
    (url || isCommunitySubmission(deal)) && 'Ziel-URL',
    distance && 'Ort',
    hasExpiry && 'Ablauf',
    cleanText(deal.source) && 'Quelle',
  ].filter(Boolean));
  const missingFields = [];
  if (!url && !isCommunitySubmission(deal)) missingFields.push('Ziel-URL');
  if (!distance) missingFields.push('Ort');
  if (!hasExpiry) missingFields.push('Ablauf');
  if (!cleanText(deal.source)) missingFields.push('Quelle');
  for (const item of rawMissing) {
    const t = cleanText(item);
    if (t && !resolvedMissingFields.has(t) && !missingFields.includes(t)) missingFields.push(t);
  }

  const normalized = {
    ...deal,
    id: cleanText(deal.id) || `slack-${cleanText(deal.slackTs)}`,
    submissionId: cleanText(deal.submissionId).replace(/^community:/, ''),
    brand,
    title,
    description,
    url,
    category,
    type,
    logo: cleanText(deal.logo) || '🎯',
    distance,
    source: cleanText(deal.source) || 'Slack Approved',
    originSource: cleanText(deal.originSource) || cleanText(deal.source) || 'Slack Approved',
    expires: cleanText(deal.expires || deal.validUntil || deal.validOn),
    expiresOriginal: cleanText(deal.expiresOriginal || deal.expires || deal.validUntil || deal.validOn),
    expiresPrecision: cleanText(deal.expiresPrecision),
    expiresSource: cleanText(deal.expiresSource),
    expirySource: cleanText(deal.expirySource || deal.expiresSource),
    expiryKind: cleanText(deal.expiryKind),
    expiryDisplayText: cleanText(deal.expiryDisplayText),
    validOn: cleanText(deal.validOn),
    validFrom: cleanText(deal.validFrom),
    validUntil: cleanText(deal.validUntil),
    dateConfidence: cleanText(deal.dateConfidence),
    expiresDetectedFromUrl: Boolean(deal.expiresDetectedFromUrl),
    ownerUsername: cleanText(deal.ownerUsername || deal.owner?.username),
    instagramHandle: cleanText(deal.instagramHandle || deal.instagramUsername),
    city: cleanText(deal.city),
    postalCode: cleanText(deal.postalCode || deal.zip || deal.zipCode),
    address: cleanText(deal.address || deal.streetAddress || deal.venueAddress),
    location: cleanText(typeof deal.location === 'string' ? deal.location : deal.location?.name),
    viennaVerified: deal.viennaVerified === true,
    viennaEvidence: ensureObject(deal.viennaEvidence),
    evidence: ensureObject(deal.evidence),
    sourcePublishedAt: pubDate,
    sourcePublishedAtSource: cleanText(deal.sourcePublishedAtSource || deal.pubDateSource),
    pubDate,
    pubDateSource: cleanText(deal.pubDateSource || deal.sourcePublishedAtSource),
    discoveredAt: toIsoDate(deal.discoveredAt),
    qualityScore: Number(deal.qualityScore) || 0,
    votes: Number(deal.votes) || (deal.carrierProvider || deal.evidence?.type==='official-centre-offer' ? 0 : 1),
    priority: Number(deal.priority) || 3,
    hot: Boolean(deal.hot),
    isNew: false,
    slackTs: cleanText(deal.slackTs),
    slackThreadTs: cleanText(deal.slackThreadTs),
    slackPostFormatVersion: cleanText(deal.slackPostFormatVersion),
    approvedAt,
    missingFields,
  };
  // Loading an already approved offer must preserve the bound period, including
  // absent optional dates. Empty defaults would invalidate the original receipt
  // and let a later expiry parser replace its reviewed source marker.
  if (readApprovedExpiryEvidence(deal, { now: options.now ?? new Date() })) {
    copyOfferPeriod(normalized, deal);
  }
  normalized.isNew = isDealNewByDate(normalized);
  return normalized;
}

function normalizePendingDeal(raw) {
  return {
    ...normalizeDeal(raw),
    // Presence in deals-pending-all.json is authoritative: this record is
    // still waiting for approval, even if an older workflow polluted it.
    approvedAt: '',
  };
}

function redactPublishedCommunityDraft(deal) {
  const { approvalCopyReview, pendingDealImage, imageApprovalContextHash, imagePreparationState, generatedDealImage, communityPhotoRefresh, communitySingleApproval, ...publicDeal } = deal;
  if (publicDeal.communityDateReview && Object.hasOwn(publicDeal.communityDateReview, 'user')) {
    const { user, ...dateReview } = publicDeal.communityDateReview;
    publicDeal.communityDateReview = dateReview;
  }
  if (publicDeal.pipelineLifecycle && Object.hasOwn(publicDeal.pipelineLifecycle, 'manualDecisionUser')) {
    const { manualDecisionUser, ...lifecycle } = publicDeal.pipelineLifecycle;
    publicDeal.pipelineLifecycle = lifecycle;
  }
  if (!isCommunitySubmission(deal)) return publicDeal;
  const { submittedContent, communityExtraction, ...published } = publicDeal;
  return published;
}

function approvedSocialReplay(input, existing, now) {
  if (!existing || !['approved-original-start', 'approved-original-consecutive-days', 'approved-original-schedule']
    .includes(input.expirySource) || hasReviewedOfferPeriod(input) || hasReviewedOfferPeriod(existing)
    || input.validity?.expirySource !== input.expirySource || input.validity.expiryDate !== (input.validUntil || '')
    || input.end_date || input.validity_date || input.validOn || input.expiryEstimated
    || (input.expirySource === 'approved-original-schedule' && !matchingScheduledOffer(input))
    || (input.expirySource === 'approved-original-consecutive-days' && !matchingGraphOfferDays(input))
    || input.expiresDetectedFromUrl || input.metaGraphIsRepost || input.metaGraphBlockingReason) return false;
  const receipt = readApprovedExpiryEvidence(input, { now });
  return receipt?.manualDecision === 'approved' && receipt.sourceText === input.metaGraphCaption
    && receipt.sourceText === existing.metaGraphCaption
    && receipt.bindingHash === readApprovedExpiryEvidence(existing, { now })?.bindingHash;
}

function retainValidatedSocialPeriod(row, original, now, sourceTitle) {
  const { deal } = row;
  // Slack can reduce the verified clock to its date or a literal start to
  // "Ab YYYY-MM-DD". Preserve the receipt only for the same calendar. A new
  // source deadline, changed identity or changed approval must win.
  if (!original || deal.metaGraphCaption !== original.metaGraphCaption
    || !['deal.structured', 'deal.caption.offer-window', 'url.contentHints.title'].includes(deal.expirySource)) return;
  const sameCalendar = ['expiryKind', 'validOn', 'validFrom', 'validUntil'].every(key => deal[key] === original[key])
    && [original.expires, original.validUntil].includes(deal.expires);
  // The generic parser reads only "bis Ende Dezember" in a bounded weekly
  // caption. Restore the earlier last session only from that exact schedule.
  const weekly = (deal.expirySource === 'deal.caption.offer-window'
    || (deal.expirySource === 'url.contentHints.title' && sourceTitle === original.metaGraphCaption))
    && deal.expiryKind === 'month-end'
    && original.expirySource === 'approved-original-schedule' && original.expiryKind === 'recurring'
    && deal.expires === deal.validUntil && deal.validUntil >= original.validUntil
    && deal.validUntil.slice(0, 7) === original.validUntil.slice(0, 7);
  if (!sameCalendar && !weekly) return;
  const period = { expirySource: original.expirySource, expiryDate: original.validity.expiryDate };
  const retained = { ...deal, validity: { ...deal.validity, ...period } };
  copyOfferPeriod(retained, original);
  if (readApprovedExpiryEvidence(retained, { now })?.bindingHash !== original.approvedExpiryEvidence.bindingHash) return;
  row.deal = retained;
  Object.assign(row.decision, period);
}

async function validateApprovalCandidates(deals, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const existingDeals = options.existingDeals ?? loadExistingApprovedDeals();
  const existingById = new Map(existingDeals.map(deal => [deal.id, deal]));
  const existingIds = new Set(existingById.keys());
  const requireMap = options.requireMap ?? process.env.APPROVAL_REQUIRE_MAP === '1';
  const mapOptions = requireMap ? {
    existingDeals,
    map: loadJson(path.join(DOCS_DIR, 'deal-map-locations.json'), { locations: [] }),
    catalog: {...loadJson(path.join(ROOT, 'reviews/map-location-catalog.json'), {}),
      chainRules: loadJson(path.join(ROOT, 'reviews/map-chain-rules.json'), {}).rules || []},
    reviewed: loadJson(path.join(ROOT, 'reviews/map-addresses.json'), {}),
    cache: loadJson(path.join(ROOT, 'reviews/map-geocode-cache.json'), {}), now,
    sourceCache: loadJson(path.join(ROOT, 'reviews/map-source-address-cache.json'), {}),
    lookup: options.approvalGeocode,
    fetchPage: options.approvalFetchPage,
    maxRequests: options.preflight ? 0 : process.env.APPROVAL_MAP_GEOCODE_REQUESTS ?? 8,
    maxSourceRequests: options.preflight ? 0 : process.env.APPROVAL_MAP_SOURCE_REQUESTS ?? 0,
  } : null;
  const approvedPeriods = [];
  const inputs = ensureArray(deals).map((deal, index) => {
    const input = { ...reviewedFleischmarktOpening(reviewedGenusszeitCalendar(reviewedBakeryCalendarDay(deal),now),now) };
    // A prior editorial pass with a downstream photo hold is not a
    // permanent price receipt. Reconstruct the approved draft for a fresh read.
    if (!existingIds.has(input.id) && input.prePublicationTitleEdit?.method==='current-menu-prices'
      && input.title===input.prePublicationTitleEdit.title && !input.editedInSlack && !input.liveEditedAt
      && !input.slackEditedFields?.length && !input.liveEditedFields?.length) {
      const prior={...input,title:input.prePublicationTitleEdit.originalTitle};
      if (menuTitleReview(prior,existingIds)?.title===input.title) {
        input.title=prior.title;
        delete input.prePublicationTitleEdit;
      }
    }
    repairObservationExpiry(input, { now });
    if (approvedSocialReplay(input, existingById.get(input.id), now)) approvedPeriods[index] = input;
    else repairStartOnlyExpiry(input, { now });
    return input;
  });
  let candidates = inputs.map(deal => prepareCommunityApproval(deal, now));
  const humanApproved = deal => deal.pipelineLifecycle?.manualDecision === 'approved' && !isVorteilsclubDeal(deal);
  if (!options.preflight && options.instagramChecks?.size && candidates.some(d=>d.originSource==='Meta Ad Library API')) {
    const {reviewedStay}=await import('./meta-ad-review.js');
    const {acceptsTextPhotoGrant}=await import('./automatic-photo-approval.js');
    candidates=candidates.map(deal=>{
      const card=options.instagramChecks.get(deal.slackTs)?.message;
      const grant=options.photoGrants?.get(deal.slackTs);
      if (!humanApproved(deal) || existingIds.has(deal.id) || !card || card.edited || !grant || grant.expectedImage
        || !acceptsTextPhotoGrant(deal,grant,now) || !card.text?.includes(deal.title+'*')
        || !card.text.includes(deal.brand) || !card.text.includes('<'+deal.url+'|Zum Angebot>')
        || !card.text.includes('31.1.2027')) return deal;
      return reviewedStay(deal,now) || deal;
    });
  }
  if (options.instagramChecks?.size && candidates.some(d=>d.brand==='Instagram' && d.metaGraphVerified)) {
    const {resolveApprovedInstagramMerchant}=await import('./approved-instagram-merchant.js');
    candidates=candidates.map(d=>humanApproved(d) && !existingIds.has(d.id) && !isCommunitySubmission(d)
      && options.instagramChecks.has(d.slackTs)
      ? resolveApprovedInstagramMerchant(d,{...options.instagramChecks.get(d.slackTs),now}) : d);
  }
  // Reuse exactly the URL check validation already performs. No second source
  // request, crawler, OCR or model call is needed to read this thread's text.
  const healthCache = new Map();
  const menus = new Map();
  const recoveredOrder = candidates.find(d=>d.id==='g2-xcz4i0' && options.photoGrants?.get(d.slackTs)?.expectedImage);
  let currentOrder = false;
  const orderReader = recoveredOrder && (await import('./delivery-menu-evidence.js')).extractDeliveryOffer;
  const photoMenus = new Set(candidates.filter(d=>humanApproved(d) && !isCommunitySubmission(d)
    && (d.pendingDealImage?.selectionVersion===10 || d.imagePreparationState === 'product-image-missing' && !d.pendingDealImage
      || d.pendingDealImage?.selectionVersion===4 && menuTitleReview(d,existingIds)?.prices)
    && !existingIds.has(d.id) && typeof d.url==='string' && d.url.startsWith('https://www.lieferando.at/')).map(d=>d.url));
  const inspect = async (url, settings) => {
    if (!healthCache.has(url)) {
      const current = photoMenus.has(url) ? {...settings,observePhotoMenu(html,meta) {
        const observed=readMenuPhotoEvidence(html,meta);
        if (observed) menus.set(url,observed);
      }} : settings;
      const optionsForUrl = recoveredOrder && recoveredOrder.url===url ? {...current,
        readCurrentMerchantOffers(html,finalUrl) {
          const title=options.photoGrants.get(recoveredOrder.slackTs).shortTitle;
          currentOrder=!!orderReader({...recoveredOrder,title},html,finalUrl,now);
          return current?.readCurrentMerchantOffers?.(html,finalUrl);
        }} : current;
      healthCache.set(url, (options.inspectDealUrlHealth || inspectDealUrlHealth)(url, optionsForUrl));
    }
    return healthCache.get(url);
  };
  const sourceEvidence = new Map();
  for (const deal of candidates) {
    if (!humanApproved(deal) || existingIds.has(deal.id)
      || (!preisjaegerThreadId(deal.url) && !isSupportedIamstudentApprovalUrl(deal.url) && deal.url !== pizzaPost && deal.url !== mcflurryPost)
      || deal.editedInSlack || (deal.slackFormEditTs && deal.url !== mcflurryPost) || deal.liveEditedAt || isCommunitySubmission(deal)) continue;
    let health;
    try { health = await inspect(deal.url, { now, timeoutMs: options.timeoutMs }); } catch { health = {}; }
    const evidence = !health.invalid && !health.transientError && !health.blockedByProtection
      && health.status === 200 && health.approvalSourceEvidence?.sourceUrl === deal.url
      ? health.approvalSourceEvidence : null;
    sourceEvidence.set(deal.id, evidence ? { ...evidence, checkedAt: health.checkedAt } : { sourceUrl: deal.url,
      blockingReason: 'Aktueller Angebotsbeleg nicht eindeutig lesbar.' });
  }
  candidates = candidates.map(deal => {
    const reviewed = prepareReviewedCampaign(deal, sourceEvidence.get(deal.id), now);
    const periodPrepared = prepareIamstudentApprovalPeriod(reviewed, sourceEvidence.get(deal.id), { existingIds, now });
    const prepared = prepareReviewedApprovalCopy(prepareIamstudentApprovalCopy(periodPrepared, sourceEvidence.get(deal.id), { existingIds }), sourceEvidence.get(deal.id), { existingIds, now });
    if (prepared !== periodPrepared) console.log(`${isSupportedIamstudentApprovalUrl(deal.url) ? 'IAMSTUDENT' : 'Reviewed'} source copy prepared:`, JSON.stringify({ id: deal.id,
      fields: prepared.reviewedSourceCopy.fields, method: prepared.reviewedSourceCopy.method }));
    return prepared;
  });
  const {offerKey} = await import('./centre-offers.js');
  const mayInspect = d => humanApproved(d) && (!offerKey(d.url) || !!options.fetchCarrierBenefitPage);
  const sourceLookup = mapOptions ? await findApprovalAddresses(candidates.filter(mayInspect), mapOptions) : null;
  const officialSourceCopy = new Map(candidates.filter(deal => deal.originSource === 'power-official-food'
    || deal.evidence?.type === 'official-centre-offer' && String(deal.id).startsWith('benefit-centre-')
    || isReviewedMerchantHome(deal) || deal.originSource === 'vienna-merchant-website' && curatedMerchantTask(deal.url, now))
    .map(deal => [deal.id, { title: deal.title, description: deal.description }]));
  // A text-only approval may be waiting for its automatic photo on a later
  // pass. Recheck that exact Slack card and the same first product each time.
  const flyerChecks = new Map();
  let flyerPosts;
  candidates = candidates.map(deal => {
    const replay = deal.prePublicationTitleEdit?.method === FLYER_EDIT && deal.prePublicationTitleEdit.title === deal.title;
    if (!options.preflight && humanApproved(deal) && !existingIds.has(deal.id) && !isCommunitySubmission(deal)
      && !deal.editedInSlack && !deal.liveEditedAt && !deal.slackEditedFields?.length && !deal.liveEditedFields?.length
      && (replay || deal.originSource === 'Meta Instagram Business Discovery' && deal.title?.includes('Highlights: ⚡ ')
        && options.photoGrants?.has(deal.slackTs) && options.instagramChecks?.has(deal.slackTs))) {
      flyerPosts ??= loadJson(path.join(ROOT,'docs/instagram-graph-post-evidence.json'),{})?.posts || [];
      const prepared = approvedFlyerTitle(deal, { now, posts:flyerPosts, grant:options.photoGrants?.get(deal.slackTs),
        ...options.instagramChecks?.get(deal.slackTs) });
      if (prepared || replay) flyerChecks.set(deal.id,prepared);
      if (prepared) return prepared;
    }
    const compact = !options.preflight && humanApproved(deal) && !isCommunitySubmission(deal)
      ? compactApprovedPickupTitle(deal, { now, existingIds, preview: dealImagePreviewBlock }) : deal;
    return compact === deal ? preparePublicationTitle(deal, { existingIds, approval: true }) : compact;
  });
  if (process.env.APPROVAL_SOURCE_COPY_REVIEW === '1' && (options.approvalModelRequest || process.env.OPENAI_API_KEY || process.env.APPROVAL_COPY_CACHE_ONLY === '1')) {
    const { reviewApprovedCopy } = await import('../scripts/automatic-deal-maintenance.mjs');
    const reviewed = await reviewApprovedCopy(candidates.filter(deal => mayInspect(deal) && !isCommunitySubmission(deal)
      && !(deal.reviewedSourceCopy?.rule === deal.id && sourceEvidence.get(deal.id)?.campaignId === deal.id)), {
      cwd: ROOT, now, existingIds, request: options.approvalModelRequest, sourceEvidence,
      ...(options.approvalCachedReviewOnly || process.env.APPROVAL_COPY_CACHE_ONLY === '1' ? { maxCandidates: 0 } : {}),
    });
    const byId = new Map(reviewed.map(deal => [deal.id, deal]));
    candidates = candidates.map(deal => byId.get(deal.id) || deal);
  }
  // Preserve the proven machine-period correction across unrelated holds, but
  // restore original copy so a prior suggestion can never become source proof.
  const originals = new Map(inputs.map(deal => [deal.id,
    prepareIamstudentApprovalPeriod(deal, sourceEvidence.get(deal.id), { existingIds, now })]));
  const sourceAddresses = new Map();
  candidates = candidates.map(deal => {
    const proof = sourceLookup?.reviewed[deal.id];
    const voucherVenue = proof?.managedBy === 'reviewed-public-voucher-venue-v1'
      && proof.dealUrl === deal.url && proof.locations?.length === 1
      && proof.offerContentHash === sourceEvidence.get(deal.id)?.contentHash
      && isReviewedIamstudentApprovalEvidence(deal, sourceEvidence.get(deal.id));
    const site = proof?.managedBy === 'source-address-discovery-v1' || voucherVenue ? proof.locations[0] : null;
    if (!site) return deal;
    // Persist the address, not a temporary map override tied to the title.
    // Event locations also require an independently confirmed end day.
    if (!voucherVenue) delete sourceLookup.reviewed[deal.id];
    const edited = [...ensureArray(deal.slackEditedFields), ...ensureArray(deal.liveEditedFields)];
    const end = cleanText(deal.validUntil || deal.validOn).slice(0, 10);
    if (deal.address || ['address', 'distance', 'city', 'postalCode'].some(field => edited.includes(field))
      || (proof.evidenceKind === 'jsonld-event-location' && (!/^\d{4}-\d{2}-\d{2}$/.test(end) || !site.validUntil
        || end > site.validUntil || (proof.evidenceExpiresAt && !deal.expires?.includes('T'))))) return deal;
    const address = `${site.street} ${site.number}, ${site.postalCode} Wien`;
    sourceAddresses.set(deal.id, { address, end: site.validUntil, expiresAt: proof.evidenceExpiresAt });
    return { ...deal, address, city: 'Wien', postalCode: site.postalCode, distance: address,
      missingFields: ensureArray(deal.missingFields).filter(field => field !== 'Ort') };
  });
  // Re-extract and compare the original merchant copy, not our own paraphrase.
  // The in-memory snapshot is taken before either editor; a stored memo/hash
  // cannot substitute for the current official source check.
  const validation = await validateDealsForSlack(candidates.map(deal => officialSourceCopy.has(deal.id)
    ? { ...deal, ...officialSourceCopy.get(deal.id) } : deal), { ...options, now, communityApproval: true,
    inspectDealUrlHealth: inspect });
  const editorialCopy = new Map(candidates.map(deal => [deal.id, deal]));
  let addedBlock = false;
  for (const [index, row] of validation.results.entries()) {
    if (!row.decision.allowed) continue;
    if (approvedPeriods[index]) {
      const sourceTitle = row.deal.expirySource === 'url.contentHints.title'
        ? (await healthCache.get(row.deal.url))?.contentHints?.title : undefined;
      retainValidatedSocialPeriod(row, approvedPeriods[index], now, sourceTitle);
    }
    if (row.deal.expirySource === 'approved-original-schedule' && approvedPeriods[index]
      && Date.parse(row.deal.expires) <= +now) {
      row.decision.allowed = false;
      row.decision.reasons.push('Grundprüfung: Der belegte Aktionszeitraum ist beendet.');
      addedBlock = true;
      continue;
    }
    if (!officialSourceCopy.has(row.deal.id)
      || row.deal.officialFoodReverifiedAt !== now.toISOString()) continue;
    const edited = editorialCopy.get(row.deal.id);
    // Source-verified dates and participation always win over editorial output.
    row.deal = { ...row.deal, title: edited.title, description: edited.description };
  }
  validation.allowedDeals = validation.results.filter(row => row.decision.allowed).map(row => row.deal);
  validation.report = buildReport(validation.results, validation.summary);
  await normalizeApprovedDealExpiries(validation.allowedDeals, { now, allowUrlLookup: false });
  // The source lookup and the validity check must agree before the address can
  // outlive the ephemeral evidence used to discover it.
  for (const { deal, decision } of validation.results) {
    const sourceDateHold = iamstudentApprovalDateHold(deal, sourceEvidence.get(deal.id))
      || iamstudentApprovalDateHold(originals.get(deal.id), sourceEvidence.get(deal.id));
    if (sourceDateHold) {
      decision.allowed = false;
      decision.reasons.push(sourceDateHold);
      addedBlock = true;
    }
    const duplicateCoupon = reviewedCouponAliasHold(deal, existingDeals);
    if (duplicateCoupon) {
      decision.allowed = false;
      decision.reasons.push(duplicateCoupon);
      addedBlock = true;
      continue;
    }
    const sourceHold = (!existingIds.has(deal.id) && mcflurryApprovalHold(deal, sourceEvidence.get(deal.id), now))
      || sourceEvidence.get(deal.id)?.blockingReason
      || (!existingIds.has(deal.id) && reviewedCampaignHold(originals.get(deal.id), sourceEvidence.get(deal.id), now));
    if (sourceHold) {
      decision.allowed = false;
      decision.reasons.push(`Angebotsbeleg ausstehend: ${sourceHold} Die Freigabe bleibt gespeichert; automatische Nachpruefung folgt.`);
      addedBlock = true;
    }
    if (!decision.allowed) continue;
    if (humanApproved(deal) && !existingIds.has(deal.id) && !isCommunitySubmission(deal)) {
      const copyPending = hasOnlyPreviewDescription(deal) || deal.approvalCopyReview?.deferred || deal.approvalCopyReview?.waitingForSlot;
      const currentSource = sourceEvidence.get(deal.id);
      const originalCaption = currentSource?.caption || (deal.metaGraphVerified === true && deal.metaGraphAccepted === true
        && !deal.metaGraphRejection && !deal.metaGraphBlockingReason && !deal.metaGraphIsRepost ? deal.metaGraphCaption : '');
      const window = originalDailyCampaignWindow(deal, originalCaption);
      const original = originals.get(deal.id);
      if (window && +now < Date.parse(window.expires) && deal.expires !== window.expires
        && original?.expires === window.expires && original.validFrom === window.validFrom
        && original.validUntil === window.validUntil && originalDailyCampaignWindow(original, originalCaption)?.expires === window.expires) {
        // The general date normalizer may round a literal clock to end of day.
        // Restore only the input period independently corroborated by the post.
        copyOfferPeriod(deal, original);
      }
      const sourceProduct = bogoTitleMismatch(deal.title, originalCaption);
      const hold = sourceProduct ? `Grundprüfung: Der 1+1-Titel widerspricht dem belegten Produkt (${sourceProduct}).`
        : window && Date.parse(window.expires) <= +now ? 'Grundprüfung: Der belegte Aktionszeitraum ist beendet.'
        : originalDailyClockMismatch(deal, window) || contradictedOfferPriceHold(deal, currentSource)
          || (copyPending ? basicCopyHold(deal, currentSource, { now }) : '');
      if (hold) {
        decision.allowed = false;
        decision.reasons.push(hold);
        addedBlock = true;
      } else Object.assign(deal, prepareTwoStagePublication(deal, { now, sourceEvidence: currentSource }));
    }
    const site = sourceAddresses.get(deal.id);
    if (!decision.allowed || !site || cleanText(deal.address) !== site.address) continue;
    const checkedEnd = cleanText(deal.validUntil || deal.validOn).slice(0, 10);
    if ((site.end && (!checkedEnd || checkedEnd > site.end)) || (site.expiresAt
      && (!deal.expires?.includes('T') || !(Date.parse(deal.expires) <= Date.parse(site.expiresAt))))) {
      decision.allowed = false;
      decision.reasons.push('Kartenstandort fehlt (source-period-conflict): Angebotszeitraum und Standortbeleg passen nicht zusammen.');
      addedBlock = true;
    }
  }
  for (const row of validation.results) {
    if (options.preflight && row.decision.allowed) {
      let health;
      try { health = await inspect(row.deal.url, {now,timeoutMs:options.timeoutMs}); } catch { health = {}; }
      if (health?.status !== 200 || health.invalid || health.transientError || health.blockedByProtection) {
        row.decision.allowed = false;
        row.decision.reasons.push('Offizielle Quelle ist noch nicht zuverlässig erreichbar');
        addedBlock = true;
      }
    }
    const expected = originals.get(row.deal.id)?.communitySingleApproval?.version;
    if (expected && row.decision.allowed && !communityApprovalVersionMatches(row.deal, expected)) {
      row.decision.allowed = false;
      row.decision.reasons.push('Inhalt hat sich seit der Slack-Freigabe geändert; neue Vorschau erforderlich');
      addedBlock = true;
    }
  }
  if (recoveredOrder) {
    const row=validation.results.find(x=>x.deal.id===recoveredOrder.id);
    const health=await healthCache.get(recoveredOrder.url);
    if (row?.decision.allowed && (!currentOrder || health?.status!==200 || health.invalid
      || health.transientError || health.blockedByProtection || health.finalUrl!==recoveredOrder.url)) {
      row.decision.allowed=false;
      row.decision.reasons.push('Angebotsbeleg ausstehend: Wolt bestätigt Rabatt, Höchstbetrag und Mindestbestellwert nicht gemeinsam.');
      addedBlock=true;
    }
  }
  // A named menu illustration is eligible only with an independent, current
  // match for the exact item and both prices on the reviewed delivery menu.
  for (const row of validation.results) {
    const card=row.deal.pendingDealImage;
    if (!row.decision.allowed || card?.selectionVersion!==10) continue;
    const proof=card.productProof && menuPhotoProduct(row.deal,menus.get(row.deal.url),new Date(),card.productProof);
    if (proof && proof.key===card.key) {
      row.deal={...row.deal,pendingDealImage:{...card,productProof:proof}};
      addedBlock=true; // rebuild the allowed/held arrays from these rows
    } else {
      row.decision.allowed=false;
      row.decision.reasons.push('Angebotsbeleg ausstehend: Gericht und Aktionspreis im Liefermenü erneut prüfen.');
      addedBlock=true;
    }
  }
  // Check only the final candidate after local editing, source validation
  // and any ordinary copy review. Do not suppress intake or re-block an
  // existing feed entry when replaying an older Slack decision.
  if (!options.preflight) for (const { deal, decision } of validation.results) {
    if (!humanApproved(deal) || existingIds.has(deal.id)) continue;
    const original=originals.get(deal.id);
    const draft=menuTitleReview(original,existingIds);
    if (draft) {
      const question='Angebotsbeleg ausstehend: '+draft.question+' Titelvorschlag bei Bestätigung – '+draft.title;
      if (!decision.allowed) {
        if (decision.reasons.some(reason=>reason.includes('westfield-authorized-source-required')))
          decision.reasons.push(question);
        continue;
      }
      // Never let an editor or stale receipt turn a draft into price proof.
      // Only a freshly observed selection with the same product-only preview
      // can be abbreviated. Club and Plus conditions need separate proof.
      const card=deal.pendingDealImage, health=await healthCache.get(deal.url);
      const unchanged=['brand','url','description','distance','slackTs','slackThreadTs']
        .every(field=>deal[field]===original[field]) && deal.title===original.title;
      const separateTerms=['memberOnly','membershipRequired','minimumOrder','minOrder','maxDiscount','coupon',
        'couponCode','code','promoCode','conditions','terms','redemption','restrictions','price','originalPrice',
        'discount','discountPercent','deliveryFee','serviceFee','pickupOnly'];
      const verified=unchanged && !!draft.prices && deal.imageApprovalRequired===true
        && !separateTerms.some(field=>original[field] || deal[field])
        && !deal.generatedDealImage && !deal.imageApprovalContextHash && !deal.communityPhotoRefresh
        && !deal.approvalCopyReview?.deferred && !deal.approvalCopyReview?.waitingForSlot
        && card?.sourceKind==='owned-catalog' && card.selectionVersion===4 && card.version===2
        && card.slackMessageTs===deal.slackTs && !!deal.slackTs && !!deal.slackThreadTs
        && deal.pipelineLifecycle?.stage==='manually-approved' && !!deal.pipelineLifecycle.manualDecisionUser
        && Date.parse(card.preparedAt)<=Date.parse(card.sentAt)
        && Date.parse(card.sentAt)<=Date.parse(deal.pipelineLifecycle.manualDecisionAt)
        && Date.parse(deal.pipelineLifecycle.manualDecisionAt)<=+now
        && health?.status===200 && health.finalUrl===deal.url && !health.invalid && !health.transientError
        && !health.blockedByProtection && currentMenuPrices(deal,menus.get(deal.url),draft.prices,now,new Date())
        && dealImagePreviewBlock(deal,{enabled:true,now})
        && dealImagePreviewBlock({...deal,title:draft.title},{enabled:true,now});
      if (!verified) {
        decision.allowed=false;
        decision.reasons.push(question);
        addedBlock=true;
        continue;
      }
      deal.prePublicationTitleEdit={version:1,method:'current-menu-prices',originalTitle:deal.title,title:draft.title};
      deal.title=draft.title;
    }
    if (!decision.allowed) continue;
    const grant = options.photoGrants?.get(deal.slackTs);
    if (grant?.expectedImage && grant.shortTitle && !existingIds.has(deal.id)
      && deal.id===grant.id && deal.title===grant.originalTitle && publicationTitleIssue(deal)==='title-too-long'
      && !deal.pendingDealImage && !deal.approvedDealImage && !deal.photoUrl && !deal.editedInSlack && !deal.liveEditedAt) {
      deal.prePublicationTitleEdit={version:1,method:'verified-text-recovery',originalTitle:deal.title,title:grant.shortTitle};
      deal.title=grant.shortTitle;
    }
    if (flyerChecks.has(deal.id)) {
      const expected = flyerChecks.get(deal.id);
      if (!expected || ![expected.validUntil,expected.validUntil+'T23:59:59.999Z'].includes(deal.expires)
        || ['title','description','url','brand','validFrom','validUntil','expiryKind']
        .some(field => expected[field] !== deal[field])) {
        decision.allowed = false;
        decision.reasons.push('Inhaltsprüfung ausstehend: Die erste Angebotszeile ist nicht mehr vollständig bestätigt.');
        addedBlock = true;
        continue;
      }
    }
    const issue = publicationTitleIssue(deal);
    if (!issue || issue === 'title-too-long' && verifiedSelectionList(deal, officialSourceCopy.get(deal.id), now)) continue;
    decision.allowed = false;
    decision.reasons.push('Inhaltsprüfung ausstehend: Bitte den Titel unter Bearbeiten als vollständiges Angebot mit höchstens 60 Zeichen angeben (' + issue + ').');
    addedBlock = true;
  }
  if (addedBlock) {
    validation.allowedDeals = validation.results.filter(row => row.decision.allowed).map(row => row.deal);
    validation.blockedDeals = validation.results.filter(row => !row.decision.allowed).map(row => row.deal);
    validation.summary = buildSummary(validation.results, validation.summary.maxAgeDays);
    validation.report = buildReport(validation.results, validation.summary);
  }
  // Retain the literal source before either editor, bound to the period that
  // actually passed approval. Descriptions are reader copy and never a fallback.
  for (const deal of validation.allowedDeals) {
    if (existingIds.has(deal.id)) continue;
    delete deal.approvedExpiryEvidence;
    if (!humanApproved(deal) || isCommunitySubmission(deal)
      || !['single', 'range', 'end'].includes(deal.expiryKind)) continue;
    const original = originals.get(deal.id);
    const health = await healthCache.get(deal.url);
    const current = sourceEvidence.get(deal.id) || health?.approvalSourceEvidence;
    if (health && health.status !== 200 || health?.invalid || health?.transientError || health?.blockedByProtection
      || current && (current.blockingReason || current.sourceUrl !== deal.url || !cleanText(current.caption))) continue;
    const currentText = current?.sourceUrl === deal.url ? cleanText(current.caption) : '';
    const originalText = cleanText(original?.caption)
      || (original?.metaGraphVerified && original?.metaGraphAccepted ? cleanText(original.metaGraphCaption) : '');
    const receipt = captureApprovedExpiryEvidence(deal, {
      sourceText: currentText || originalText, sourceUrl: deal.url, verifiedAt: now.toISOString(), now,
    });
    if (receipt) deal.approvedExpiryEvidence = receipt;
  }
  // A hint stays on this attempt only. Carry neither raw HTML nor the
  // restaurant's menu into the draft, live deal or approval decision.
  if (!options.preflight && options.photoSuggestions instanceof Map) {
    for (const deal of validation.allowedDeals) {
      if (!menus.has(deal.url) || !humanApproved(deal) || isCommunitySubmission(deal)) continue;
      const hint=menuPhotoSuggestion(deal,menus.get(deal.url),new Date());
      if (hint) options.photoSuggestions.set(pendingApprovalKey(deal),hint);
    }
  }
  // Keep the already inspected source through the moderation and photo gates.
  // This map is process-local, never part of a public deal or pending draft.
  if (!options.preflight && options.approvalSources instanceof Map) for (const deal of validation.allowedDeals) {
    if (!existingIds.has(deal.id) && humanApproved(deal) && !isCommunitySubmission(deal)
      && sourceEvidence.has(deal.id) && !deal.enrichmentFields?.includes('description'))
      options.approvalSources.set(deal.id, { observedAt:now, evidence:sourceEvidence.get(deal.id), brand:deal.brand });
  }
  const cacheCandidates = validation.allowedDeals.filter(deal => deal.enrichmentFields?.includes('description') && sourceEvidence.has(deal.id));
  if (!options.preflight && cacheCandidates.length) {
    const { createMaintenanceSourceEntry } = await import('../scripts/refresh-maintenance-evidence.mjs');
    const cache = loadJson(path.join(ROOT, 'reviews/maintenance-source-evidence.json'), { version: 1, entries: {} });
    let changed = false;
    for (const deal of cacheCandidates) {
      const entry = createMaintenanceSourceEntry(deal, sourceEvidence.get(deal.id), now);
      if (entry) { cache.entries[deal.url] = entry; changed = true; }
    }
    if (changed) fs.writeFileSync(path.join(ROOT, 'reviews/maintenance-source-evidence.json'), JSON.stringify(cache, null, 2) + '\n');
  }
  // Keep only the original input and the review memo in pending state. Retried
  // validations must not mistake an earlier machine suggestion for evidence.
  const restorePending = validation => {
    const results = validation.results.map(row => {
      if (row.decision.allowed) return row;
      const original = originals.get(row.deal.id);
      if (!original) return row;
      const pending = { ...original, approvalCopyReview: row.deal.approvalCopyReview };
      // Current source corroboration is recomputed on every approval attempt.
      // Restoring the pending input must not resurrect an older successful proof.
      delete pending.officialSourceCorroboration;
      return { ...row, deal: pending };
    });
    return { ...validation, results, blockedDeals: results.filter(row => !row.decision.allowed).map(row => row.deal) };
  };
  if (!mapOptions) return restorePending(validation);
  const readiness = await requireApprovalMap(validation, { ...mapOptions, sourceLookup, twoStage: true });
  if (!options.preflight && readiness.changed) {
    for (const [file, payload] of [
      ...(readiness.projectionChanged ? [
        ['docs/deal-map-locations.json', readiness.map],
        ['reviews/map-location-catalog.json', readiness.catalog],
      ] : []),
      ['reviews/map-geocode-cache.json', readiness.cache],
      ['reviews/map-source-address-cache.json', readiness.sourceCache],
      ['reviews/approval-map-readiness.json', { checkedAt: now.toISOString(), requests: readiness.requests,
        sourceRequests: readiness.sourceRequests, checks: readiness.checks }],
    ]) fs.writeFileSync(path.join(ROOT, file), JSON.stringify(payload, null, 2) + '\n');
  }
  if (options.preflight) return restorePending(readiness.validation);
  const enrichmentInputs = loadJson(path.join(ROOT, 'reviews/enrichment-inputs.json'), { version: 1, entries: {} });
  let inputsChanged = false;
  for (const deal of readiness.validation.allowedDeals) {
    if (!deal.enrichmentFields?.includes('map')) continue;
    enrichmentInputs.entries[deal.id] = captureMapEnrichmentInput(deal);
    inputsChanged = true;
  }
  if (inputsChanged) fs.writeFileSync(path.join(ROOT, 'reviews/enrichment-inputs.json'), JSON.stringify(enrichmentInputs, null, 2) + '\n');
  return restorePending(readiness.validation);
}

// Complete cards also need an original source at publication. Reuse the
// existing checked URL, parser and clock. Do not retry or renew a hold.
async function retainPublishedSources(deals, observations) {
  if (!observations.size) return;
  const { createMaintenanceSourceEntry } = await import('../scripts/refresh-maintenance-evidence.mjs');
  const file = path.join(ROOT, 'reviews/maintenance-source-evidence.json');
  const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { version:1, entries:{} };
  let changed = false;
  for (const deal of deals) {
    const observed = observations.get(deal.id);
    if (!observed || observed.brand !== deal.brand || deal.pipelineLifecycle?.stage !== 'published'
      || deal.pipelineLifecycle.manualDecision !== 'approved' || isCommunitySubmission(deal)) continue;
    const entry = createMaintenanceSourceEntry(deal, observed.evidence, observed.observedAt);
    if (!entry) continue;
    const previous = cache.entries[deal.url];
    if (previous && (!(Date.parse(previous.checkedAt) < +observed.observedAt)
      || previous.nextAttemptAt && !(Date.parse(previous.nextAttemptAt) <= +observed.observedAt))) continue;
    cache.entries[deal.url] = entry;
    changed = true;
  }
  if (changed) fs.writeFileSync(file, JSON.stringify(cache, null, 2) + '\n');
}

function recoverTargetedCommunityDeal(message, event, sourceDeals, botUserId) {
  if (!botUserId || message?.user !== botUserId || message?.ts !== event?.slackTs) {
    console.warn('Community recovery identity mismatch', {
      messagePresent: Boolean(message), authorMatches: message?.user === botUserId,
      timestampMatches: message?.ts === event?.slackTs, messageKeys: Object.keys(message || {}),
    });
    return null;
  }
  const source = sourceDeals.find(deal => deal.id === event.dealId && isCommunitySubmission(deal));
  if (!source) {
    console.warn(`Community recovery source missing: ${event.dealId}`);
    return null;
  }
  const [parsed] = extractDealsFromThreadMessages([message], { pendingQueue: [source] });
  if (parsed?.id !== source.id || parsed.originSource !== 'community-submission') {
    console.warn('Community recovery parse mismatch', {
      parsedId: parsed?.id, expectedId: source.id, origin: parsed?.originSource,
    });
    return null;
  }
  return normalizePendingDeal({ ...source, ...parsed,
    pubDate: source.pubDate || '', pubDateSource: source.pubDateSource || '',
    sourcePublishedAt: source.sourcePublishedAt || '', sourcePublishedAtSource: source.sourcePublishedAtSource || '',
    submissionId: source.submissionId, slackThreadTs: event.slackThreadTs,
  });
}

// After a rejected local batch, an immediate rerun must not duplicate a Slack
// write whose receipt was staged locally or whose response may have been lost.
let approvalSlackWriteAttempted = false;

async function retainBlockedApproval(deal, reasons, {automatic=false}={}) {
  const blocked = { ...deal, approvedAt: '', approvalBlock: {
    ...deal.approvalBlock, reasons, checkedAt: new Date().toISOString(),
  } };
  delete blocked.approvalBlock.automaticPhoto;
  if (automatic) {
    const {jobFingerprint,mayGenerate}=await import('./automatic-photo-approval.js');
    if (mayGenerate(blocked)) blocked.approvalBlock.automaticPhoto=jobFingerprint(blocked);
  }
  if (!reasons.includes(MISSING_PRODUCT_PHOTO)
    || !(Date.parse(blocked.approvalBlock.menuPhotoSuggestion?.expiresAt) > Date.now()))
    delete blocked.approvalBlock.menuPhotoSuggestion;
  if (blocked.approvalBlock.photoFailureKey) {
    delete blocked.approvalBlock.photoFailureKey;
    delete blocked.approvalBlock.retryAt;
  }
  const retryable = reasons.some(isApprovalRetryReason);
  const signature = JSON.stringify(retryable ? [automatic ? 3 : 2, ...reasons] : reasons);
  if (blocked.approvalBlock.notifiedSignature === signature) return blocked;
  const truncate = (text, limit) => Array.from(String(text || '')).slice(0, limit).join('');
  const suggestion = reasons.includes(MISSING_PRODUCT_PHOTO) && blocked.approvalBlock.menuPhotoSuggestion;
  // This is a review hint only. The existing notice signature stays fixed,
  // so a changed menu cannot cause an additional Slack post or update.
  const text = `Noch nicht veröffentlicht: ${truncate(deal.title, 180)}\n`
    + reasons.map(reason => `- ${truncate(reason, 500)}`).join('\n')
    + (suggestion ? '\nIm aktuellen Liefermenü unter Super Deals gefunden: ' + suggestion.product
      + '. Bitte vor dem Ergänzen in der Karte den Rabatt für diesen Artikel bestätigen.' : '')
    + (automatic
      ? '\nDein Häkchen reicht. FreeFinder veröffentlicht das Angebot, sobald ein passendes Symbolbild und alle Angebotsprüfungen bestätigt sind. Bei unklaren Produkten bitte die Angaben ergänzen.'
      : reasons.includes(MISSING_PRODUCT_PHOTO)
      ? '\nFreeFinder prüft automatisch erneut, ob ein passendes Produktfoto verfügbar ist. Lass das Häkchen gesetzt. Sobald eine neue Vorschau im Thread erscheint, prüfe sie und gib die neue Nachricht separat frei.'
      : retryable
      ? '\nDein Freigabe-Häkchen kann gesetzt bleiben. FreeFinder prüft den Deal automatisch erneut und veröffentlicht nach erfolgreicher Prüfung. Fehlende Belege kannst du unter Bearbeiten ergänzen.'
      : '\nDer Deal bleibt gespeichert. Bitte beim Deal auf Bearbeiten klicken, fehlende Angaben ergänzen und danach das Freigabe-Häkchen entfernen und erneut setzen.');
  const noticeTs = blocked.approvalBlock.noticeTs;
  approvalSlackWriteAttempted = true;
  try {
    const response = await fetch(`https://slack.com/api/${noticeTs ? 'chat.update' : 'chat.postMessage'}`, {
      method: 'POST', headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: SLACK_CHANNEL_ID, text, mrkdwn: false,
        ...(noticeTs ? { ts: noticeTs } : { thread_ts: deal.slackThreadTs || deal.slackTs }),
        unfurl_links: false, unfurl_media: false,
      }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`);
    blocked.approvalBlock.noticeTs = result.ts || noticeTs;
    blocked.approvalBlock.notifiedSignature = signature;
  } catch (error) {
    console.error(`Slack approval notice failed for ${deal.id}: ${error.message}; retained for retry`);
  }
  return blocked;
}

async function retainImageBlockedApproval(deal, previous, suggestions, grant) {
  const automatic = grant && (await import('./automatic-photo-approval.js')).acceptsTextPhotoGrant(deal,grant,new Date());
  if (automatic) deal={...deal,imagePreparationState:'product-image-missing'};
  // The publishable candidate deliberately omits private Slack reminder state.
  // Restore it only on a hold for the same offer and exact Slack card.
  const sameCard = previous?.id === deal.id && previous?.slackTs && previous.slackTs === deal.slackTs;
  if (sameCard) deal = retainFlyerSourceTime(deal,previous);
  if (sameCard && previous.brand==='Instagram' && deal.brand!==previous.brand) deal={...deal,brand:previous.brand};
  const reason = deal.imagePreparationState === 'product-image-missing' && !deal.pendingDealImage
    ? MISSING_PRODUCT_PHOTO
    : 'Bildfreigabe ausstehend: Das in Slack bestätigte Foto ist noch nicht vollständig vorbereitet oder passt nicht mehr zum Angebot.';
  const block = { ...(sameCard ? previous.approvalBlock : {}) };
  delete block.menuPhotoSuggestion;
  const suggestion = suggestions?.get(pendingApprovalKey(deal));
  if (sameCard && reason === MISSING_PRODUCT_PHOTO && suggestion && Date.parse(suggestion.expiresAt)>Date.now())
    block.menuPhotoSuggestion = suggestion;
  return retainBlockedApproval({ ...deal, approvalBlock:block }, [reason],{automatic});
}

function isApprovalRetryReason(reason) {
  return isApprovalMapReason(reason) || /^(?:Grundprüfung|Angebotsbeleg ausstehend|Bildfreigabe ausstehend|Inhaltsprüfung ausstehend|Beschreibung fehlt|nicht eindeutig in Wien|noch nicht gestartet|Aktionszeitraum auf Lokal-Website unklar|Community-Aktionszeitraum unklar|Aktionszeitraum widersprüchlich|Aktionszeitraum ungültig|Ablaufdatum passt nicht zur aktuellen Couponrunde|Offizielle Aktion nicht erneut bestätigt)\b/i.test(reason);
}

async function clearBlockedApprovalNotice(deal) {
  if (!deal?.approvalBlock?.noticeTs) return;
  approvalSlackWriteAttempted = true;
  try {
    const response = await fetch('https://slack.com/api/chat.update', {
      method: 'POST', headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: SLACK_CHANNEL_ID, ts: deal.approvalBlock.noticeTs, mrkdwn: false,
        text: `Prüfung bestanden: ${Array.from(String(deal.title || 'Deal')).slice(0, 180).join('')}\nDie Blockierung ist behoben. Die Aktualisierung des Live-Feeds wird vorbereitet.`,
      }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`);
  } catch (error) {
    console.error(`Could not update resolved approval notice for ${deal.id}: ${error.message}`);
  }
}

function formatApprovalValidationReasons(validation) {
  return ensureArray(validation?.results)
    .filter((result) => !result?.decision?.allowed)
    .map((result) => {
      if (isCommunitySubmission(result?.deal)) return 'Community-Entwurf: Prüfung fehlgeschlagen (Details nur in Slack)';
      const label = cleanText(result?.deal?.title || result?.deal?.id || result?.deal?.url) || 'Deal';
      const reasons = ensureArray(result?.decision?.reasons).map(cleanText).filter(Boolean).join('; ');
      return `${label}: ${reasons || 'Gültigkeitsprüfung fehlgeschlagen'}`;
    });
}

async function normalizeApprovedDealExpiries(approvedDeals, { now = new Date(), allowUrlLookup: enableUrlLookup = true } = {}) {
  const urlCache = new Map();
  let urlChecksUsed = 0;
  let urlExpiryHits = 0;

  for (const deal of approvedDeals) {
    // Revalidated merchant blocks already have offer-specific dates; a shared
    // page lookup here could replace them with another campaign's expiry.
    if (officialFoodOfferKey(deal) && deal.officialFoodReverifiedAt) continue;
    const rawExpiry = cleanText(deal.expires);
    const parsedExpiry = parseExpiryDetails(rawExpiry, { now });
    const wantsUrlLookup = Boolean(
      deal.url &&
      (!rawExpiry || isVagueExpiry(rawExpiry) || !parsedExpiry || parsedExpiry.precision !== 'day')
    );
    const cached = deal.url ? urlCache.has(deal.url) : false;
    const allowUrlLookup = enableUrlLookup && wantsUrlLookup && (cached || urlChecksUsed < MAX_APPROVAL_URL_EXPIRY_CHECKS);

    const beforeCacheSize = urlCache.size;
    await normalizeDealExpiry(deal, { now, urlCache, allowUrlLookup });
    if (allowUrlLookup && deal.url && !cached && urlCache.size > beforeCacheSize) {
      urlChecksUsed += 1;
    }
    if (deal.expiresDetectedFromUrl) {
      urlExpiryHits += 1;
    }
  }

  return { urlChecksUsed, urlExpiryHits };
}

function loadJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return fallback;
  }
}

function pendingQueueTimestamp(deal) {
  const slackTs = Number.parseFloat(cleanText(deal?.slackTs));
  if (Number.isFinite(slackTs) && slackTs > 0) return slackTs * 1000;
  for (const value of [deal?.discoveredAt, deal?.sourcePublishedAt, deal?.pubDate]) {
    const timestamp = Date.parse(cleanText(value));
    if (Number.isFinite(timestamp)) return timestamp;
  }
  return 0;
}

function prunePendingQueue(deals, now = Date.now()) {
  const ttlMs = Number.isFinite(PENDING_QUEUE_TTL_DAYS) && PENDING_QUEUE_TTL_DAYS > 0
    ? PENDING_QUEUE_TTL_DAYS * 24 * 60 * 60 * 1000
    : 0;
  let expiredCount = 0;
  let staleCount = 0;
  const kept = uniqueDealsByApprovalKey(deals).filter((deal) => {
    if (deal.approvalBlock) return true;
    const expiryText = cleanText(deal?.validUntil || deal?.expires);
    const dateOnlyOrMidnight = expiryText.match(/^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.000)?Z)?$/)?.[1];
    const expiry = Date.parse(dateOnlyOrMidnight
      ? `${dateOnlyOrMidnight}T23:59:59.999Z`
      : expiryText);
    if (Number.isFinite(expiry) && expiry < now) {
      expiredCount += 1;
      return false;
    }
    const queuedAt = pendingQueueTimestamp(deal);
    if (ttlMs > 0 && queuedAt > 0 && now - queuedAt > ttlMs) {
      staleCount += 1;
      return false;
    }
    return true;
  });
  if (expiredCount || staleCount) {
    console.log(`🧹 pending queue cleanup: ${expiredCount} expired, ${staleCount} older than ${PENDING_QUEUE_TTL_DAYS} day(s)`);
  }
  return kept;
}

function loadPendingDeals() {
  const parsed = loadJson(PENDING_ALL_PATH, { deals: [] });
  return ensureArray(parsed.deals).map(normalizePendingDeal).filter((d) => d.slackTs);
}

function loadExistingApprovedDeals() {
  const parsed = loadJson(DEALS_JSON_PATH, { deals: [] });
  return ensureArray(parsed.deals).map(normalizeDeal);
}

function loadExistingApprovedDealsForMerge(moderation) {
  const existingDeals = loadExistingApprovedDeals();
  const moderated = filterModeratedDeals(existingDeals, moderation);
  if (moderated.removed.length > 0) {
    console.log(`🛡️ Moderation filter: ${moderated.removed.length} manuell moderierte Live-Deals entfernt`);
  }
  return moderated.deals;
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

class UnreadableSlackResponse extends Error {
  constructor() {super('Unreadable Slack GET response');}
}

async function slackApi(url, attempt = 0) {
  // Keep the timeout active while consuming the body. An HTML gateway page
  // must never appear in logs or be interpreted as a human decision.
  let response, data;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}` },
    });
    data = await response.json();
  } catch (error) {
    if (response?.status === 429 || response?.headers.get('retry-after'))
      throw Error('Slack requested a pause during approval reads');
    if (response?.status >= 400 && response.status < 500)
      throw Error('Slack refused approval reads');
    if (error instanceof SyntaxError || error?.name === 'TimeoutError')
      throw new UnreadableSlackResponse();
    throw error;
  }

  const retryAfterHeader = response.headers.get('retry-after');
  if (response.status !== 429 && data?.error !== 'ratelimited'
      && (!data || typeof data.ok !== 'boolean' || response.ok === false)) {
    if (retryAfterHeader) throw Error('Slack requested a pause during approval reads');
    if (response.status >= 400 && response.status < 500) throw Error('Slack refused approval reads');
    throw new UnreadableSlackResponse();
  }

  if (response.status === 429 || data.error === 'ratelimited') {
    if (attempt >= 6) throw Error('Slack rate limit during approval reads');
    const retrySeconds = Number(retryAfterHeader || data?.retry_after || 2);
    if (!Number.isFinite(retrySeconds) || retrySeconds < 0 || retrySeconds > 2147483)
      throw Error('Invalid Slack retry interval');
    const waitMs = Math.max(1000, retrySeconds * 1000);
    console.log(`  ⏳ Rate limited, waiting ${waitMs}ms...`);
    await sleep(waitMs);
    return slackApi(url, attempt + 1);
  }

  return data;
}

async function getBotUserId() {
  const data = await slackApi('https://slack.com/api/auth.test');
  if (!data.ok || typeof data.user_id !== 'string' || !data.user_id.trim())
    throw Error('Slack bot identity unavailable');
  return data.user_id;
}

async function findRecentDigestThreadTs() {
  const query = new URLSearchParams({
    channel: SLACK_CHANNEL_ID,
    limit: '50',
  });
  const data = await slackApi(`https://slack.com/api/conversations.history?${query.toString()}`);
  if (!data.ok) return [];

  const messages = ensureArray(data.messages);
  const today = new Date().toDateString();
  return messages.filter((msg) => {
    const text = cleanText(msg?.text);
    if (!text.includes('FreeFinder Wien')) return false;
    const msgDate = new Date(parseFloat(msg.ts || '0') * 1000).toDateString();
    return msgDate === today;
  }).map((msg) => cleanText(msg?.ts)).filter(Boolean);
}

async function getThreadMessages(threadTs) {
  let cursor = '';
  const messages = [];

  while (true) {
    const query = new URLSearchParams({
      channel: SLACK_CHANNEL_ID,
      ts: threadTs,
      limit: '200',
    });
    if (cursor) query.set('cursor', cursor);

    const url = `https://slack.com/api/conversations.replies?${query.toString()}`;
    const data = await slackApi(url);
    if (!data.ok) {
      console.warn(`Slack thread ${threadTs} could not be read: ${data.error || 'unknown_error'}`);
      messages.incomplete=true;
      break;
    }

    const pageMessages = ensureArray(data.messages);
    messages.push(...pageMessages);
    if (data.has_more && !cleanText(data.response_metadata?.next_cursor)) messages.incomplete=true;

    cursor = cleanText(data.response_metadata?.next_cursor);
    if (!cursor) break;
    await sleep(350);
  }

  return messages;
}

async function getReactions(messageTs, channelId = SLACK_CHANNEL_ID, fallback = [], binding = null) {
  const url = `https://slack.com/api/reactions.get?channel=${encodeURIComponent(channelId)}&timestamp=${encodeURIComponent(messageTs)}`;
  const data = await slackApi(url);
  if (!data.ok || !data.message) return fallback;
  // A reply for another timestamp is never a decision for this message,
  // even when an event fallback or a thread snapshot supplied a reaction.
  if (data.message.ts && data.message.ts !== messageTs) throw new UnreadableSlackResponse();
  if (binding && !exactFallbackCards([binding.deal], [data.message], binding.botUserId).length) return [];
  return ensureArray(data.message?.reactions);
}

function persistReviewDecision(store, deal, decision, options = {}) {
  if (isCommunitySubmission(deal)) return store;
  const next = upsertReviewFeedback(store, deal, {
    decision,
    user: options.user,
    decisionSource: options.source,
    publicationStatus: options.publicationStatus,
    validationReasons: options.validationReasons,
    at: options.at || new Date(),
  });
  return writeReviewFeedback(REVIEW_FEEDBACK_PATH, next);
}

function getChurchReplacementScope(deal) {
  const category = cleanText(deal?.category).toLowerCase();
  const source = `${cleanText(deal?.source)} ${cleanText(deal?.originSource)}`.toLowerCase();
  const fromChurchSource = source.includes('freikirchen wien');

  if (category === 'gottesdienste') return 'church-services';
  if (category === 'events' && fromChurchSource) return 'church-events';
  if (['kirche', 'freikirche', 'gemeinde'].includes(category) || (fromChurchSource && category === '')) {
    return 'church-community';
  }

  if (fromChurchSource && category === 'events') return 'church-events';
  if (fromChurchSource) return 'church-community';
  return '';
}

function mergeApprovedDeals(existingDeals, newlyApproved) {
  const replacementScopes = new Set(
    newlyApproved
      .map(getChurchReplacementScope)
      .filter(Boolean)
  );

  const merged = existingDeals.filter((deal) => {
    const scope = getChurchReplacementScope(deal);
    return !scope || !replacementScopes.has(scope);
  });

  const indexByKey = new Map();
  for (let i = 0; i < merged.length; i += 1) {
    const keys = getApprovedMergeKeys(merged[i]);
    for (const key of keys) {
      indexByKey.set(key, i);
    }
  }

  for (const deal of newlyApproved) {
    const keys = getApprovedMergeKeys(deal);
    if (keys.length === 0) continue;
    const existingIndex = keys
      .map((key) => indexByKey.get(key))
      .find((value) => Number.isInteger(value) && canMergeApprovedDealRecords(merged[value], deal));
    if (Number.isInteger(existingIndex)) {
      const current = merged[existingIndex];
      merged[existingIndex] = current.id === deal.id ? pickBetterDeal(current, { ...current, ...deal })
        : preferredDuplicateKeeper(current, deal);
      const mergedDeal = merged[existingIndex];
      for (const key of getApprovedMergeKeys(mergedDeal)) {
        indexByKey.set(key, existingIndex);
      }
    } else {
      for (const key of keys) {
        indexByKey.set(key, merged.length);
      }
      merged.push(deal);
    }
  }

  return dedupeApprovedDeals(merged);
}

function saveDealsJson(deals) {
  const payload = {
    deals: deals.map(projectEnrichmentDeal),
    totalDeals: deals.length,
    lastUpdated: new Date().toISOString(),
  };
  fs.writeFileSync(DEALS_JSON_PATH, JSON.stringify(payload, null, 2));
}

function savePendingRemaining(unapprovedDeals) {
  const cleanedDeals = prunePendingQueue(unapprovedDeals).map((deal) => {
    const { approvedAt: _approvedAt, ...pendingDeal } = deal;
    return pendingDeal;
  });
  const payload = {
    deals: cleanedDeals,
    totalDeals: cleanedDeals.length,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(PENDING_ALL_PATH, JSON.stringify(payload, null, 2));
}

async function runTargetedApproval({ moderation, botUserId }) {
  if (!APPROVE_SLACK_MESSAGE_TS) return false;

  const targetChannel = APPROVE_SLACK_CHANNEL_ID || SLACK_CHANNEL_ID;
  console.log(`🎯 Targeted Slack approval mode: ${APPROVE_SLACK_MESSAGE_TS}${APPROVE_SLACK_REACTION ? ` (${APPROVE_SLACK_REACTION})` : ''}`);
  if (targetChannel !== SLACK_CHANNEL_ID) {
    console.log(`ℹ️ Ignoring approval from unexpected channel ${targetChannel}`);
    return true;
  }

  const queuedModeration = filterModeratedDeals(loadPendingDeals(), moderation);
  if (queuedModeration.removed.length > 0) {
    console.log(`🛡️ Moderation filter: ${queuedModeration.removed.length} queued Deals entfernt`);
  }

  const queuedDeals = queuedModeration.deals;
  let targetDeal = queuedDeals.find((deal) => cleanText(deal.slackTs) === APPROVE_SLACK_MESSAGE_TS);
  if (!targetDeal) {
    // Recover only our own previously recorded community message, never an
    // arbitrary Slack post. Normal moderation and human reaction checks follow.
    const event = loadReviewFeedback(REVIEW_FEEDBACK_PATH).events.find(item => item.slackTs === APPROVE_SLACK_MESSAGE_TS);
    if (event?.publicationStatus === 'published' && loadExistingApprovedDeals().some(deal => (
      deal.id === event.dealId || deal.slackTs === event.slackTs
    ))) {
      console.log('Targeted Slack deal is already published; no changes');
      return true;
    }
  }
  if (!targetDeal) {
    console.log('ℹ️ Targeted Slack message is not in the pending queue anymore');
    return true;
  }

  let dealToApprove = targetDeal;
  let readThread;
  const threadTs = cleanText(targetDeal.slackThreadTs);
  if (threadTs) {
    const threadMessages = await getThreadMessages(threadTs);
    readThread={messages:threadMessages,botUserId,incomplete:threadMessages.incomplete};
    const editResult = applySlackEdits([targetDeal], threadMessages);
    const editedTarget = editResult.deals.find((deal) => cleanText(deal.slackTs) === APPROVE_SLACK_MESSAGE_TS);
    if (editedTarget) dealToApprove = editedTarget;
    console.log(`✏️ Slack edits applied for targeted approval: ${editResult.appliedCount}`);
    if (editResult.unresolvedTargets.length > 0) {
      console.log(`⚠️ Unresolved edit targets: ${editResult.unresolvedTargets.join(', ')}`);
    }
  }

  const remainingPending = queuedDeals.filter((deal) => cleanText(deal.slackTs) !== APPROVE_SLACK_MESSAGE_TS);
  const reactions = await getReactions(APPROVE_SLACK_MESSAGE_TS, targetChannel, null);
  const reviewDecision = resolveHumanReviewDecision({
    reactions,
    botUserId,
    eventReaction: reactions === null && !targetDeal.approvalBlock ? APPROVE_SLACK_REACTION : '',
    eventUser: reactions === null && !targetDeal.approvalBlock ? APPROVE_SLACK_REACTION_USER : '',
  });
  if (!reviewDecision.decision) {
    console.log('ℹ️ Targeted Slack message has no human approval/rejection reaction yet');
    return true;
  }

  let reviewFeedback = loadReviewFeedback(REVIEW_FEEDBACK_PATH);
  const decisionAt = new Date();
  if (reviewDecision.decision === 'rejected') {
    const rejectedDeal = advanceDealLifecycle(dealToApprove, 'manually-rejected', {
      at: decisionAt,
      user: reviewDecision.user,
    });
    reviewFeedback = persistReviewDecision(reviewFeedback, rejectedDeal, 'rejected', {
      user: reviewDecision.user,
      source: reviewDecision.source,
      publicationStatus: 'rejected',
      at: decisionAt,
    });
    savePendingRemaining(remainingPending);
    console.log('❌ Slack-Kandidat manuell abgelehnt');
    return true;
  }

  const photoGrants=new Map();
  const refreshedImage = await refreshChangedApprovalImage(dealToApprove,decisionAt,readThread,reviewDecision,photoGrants);
  if (refreshedImage.status === 'refreshed') {
    savePendingRemaining([...remainingPending,refreshedImage.deal]);
    console.log('📷 Updated offer has a new photo card; waiting for its own human approval');
    return true;
  }
  if (requiresUnlabelledPhotoReview(dealToApprove)) {
    savePendingRemaining([...remainingPending,refreshedImage.deal]);
    console.log('📷 Replacement photo is not ready; retaining the old review without publishing it');
    return true;
  }

  const manuallyApprovedDeal = advanceDealLifecycle(dealToApprove, 'manually-approved', {
    at: decisionAt,
    user: reviewDecision.user,
  });
  bindHumanApprovedImageContext(manuallyApprovedDeal,decisionAt);
  reviewFeedback = persistReviewDecision(reviewFeedback, manuallyApprovedDeal, 'approved', {
    user: reviewDecision.user,
    source: reviewDecision.source,
    publicationStatus: 'pending-validation',
    at: decisionAt,
  });

  if (isBlockedApprovalDeal(manuallyApprovedDeal)) {
    const reasons = ['blocked expired/invalid Slack deal'];
    persistReviewDecision(reviewFeedback, manuallyApprovedDeal, 'approved', {
      user: reviewDecision.user,
      source: reviewDecision.source,
      publicationStatus: 'validator-blocked',
      validationReasons: reasons,
      at: decisionAt,
    });
    console.log('🚫 blocked expired/invalid Slack deal');
    savePendingRemaining([...remainingPending, await retainBlockedApproval(manuallyApprovedDeal, reasons)]);
    return true;
  }

  const approvalSources = new Map();
  const photoSuggestions = new Map();
  const instagramChecks=new Map();
  const msg=readThread?.messages.find(m=>m.ts===dealToApprove.slackTs);
  if (msg && !readThread.incomplete && reactions)
    instagramChecks.set(msg.ts,{message:{...msg,reactions},botUserId});
  const approvalValidation = await validateApprovalCandidates([manuallyApprovedDeal], { approvalSources, photoSuggestions, photoGrants, instagramChecks });
  if (approvalValidation.allowedDeals.length === 0) {
    const reasons = ensureArray(approvalValidation.results[0]?.decision?.reasons);
    persistReviewDecision(reviewFeedback, manuallyApprovedDeal, 'approved', {
      user: reviewDecision.user,
      source: reviewDecision.source,
      publicationStatus: 'validator-blocked',
      validationReasons: reasons,
      at: decisionAt,
    });
    console.log('🚫 Slack-Approval durch aktuelle Gültigkeitsprüfung blockiert');
    savePendingRemaining([...remainingPending, await retainBlockedApproval(
      approvalValidation.blockedDeals[0] || manuallyApprovedDeal, reasons)]);
    return true;
  }

  const approved = approvalValidation.allowedDeals.map((deal) => ({
    ...manuallyApprovedDeal,
    ...deal,
    ...Object.fromEntries(offerPeriodFields.map(field => [field, deal[field]])),
    pipelineLifecycle: manuallyApprovedDeal.pipelineLifecycle,
    approvedAt: decisionAt.toISOString(),
    approvalBlock: undefined,
  }));
  const approvedModeration = filterModeratedDeals(approved, moderation);
  if (approvedModeration.removed.length > 0) {
    console.log(`🛡️ Moderation filter: ${approvedModeration.removed.length} approved Deals vor Live-Merge entfernt`);
    for (const removed of approvedModeration.removed) {
      const removedDeal = removed.deal || removed;
      reviewFeedback = persistReviewDecision(reviewFeedback, removedDeal, 'approved', {
        user: reviewDecision.user,
        source: reviewDecision.source,
        publicationStatus: 'moderation-blocked',
        validationReasons: [removed.reason || 'moderation-blocked'],
        at: decisionAt,
      });
    }
  }
  if (approvedModeration.deals.length === 0) {
    savePendingRemaining(remainingPending);
    console.log('ℹ️ Targeted approval wurde durch die Moderation blockiert');
    return true;
  }

  const existingApprovedDeals = loadExistingApprovedDealsForMerge(moderation);
  const publishedAt = new Date();
  const imageBlockedDeals = [];
  const publishedDeals = await preparePublishedApprovedDeals(approvedModeration.deals,{now:publishedAt,existingDeals:existingApprovedDeals,blockedDeals:imageBlockedDeals,photoGrants});
  for (const deal of imageBlockedDeals) {
    const blocked = await retainImageBlockedApproval(deal, manuallyApprovedDeal, photoSuggestions, photoGrants.get(deal.slackTs));
    const reasons = blocked.approvalBlock.reasons;
    remainingPending.push(blocked);
    reviewFeedback = persistReviewDecision(reviewFeedback,deal,'approved',{
      user:deal.pipelineLifecycle?.manualDecisionUser,source:'reaction-scan',
      publicationStatus:'validator-blocked',validationReasons:reasons,at:publishedAt,
    });
  }
  const mergedApproved = mergeApprovedDeals(existingApprovedDeals, publishedDeals);
  await retainPublishedSources(mergedApproved, approvalSources);
  saveDealsJson(mergedApproved);
  savePendingRemaining(remainingPending);
  for (const deal of publishedDeals) {
    reviewFeedback = persistReviewDecision(reviewFeedback, deal, 'approved', {
      user: reviewDecision.user,
      source: reviewDecision.source,
      publicationStatus: 'published',
      at: publishedAt,
    });
  }

  console.log(`✅ Newly approved in this targeted run: ${publishedDeals.length}`);
  if (publishedDeals.length) await clearBlockedApprovalNotice(manuallyApprovedDeal);
  console.log(`✅ deals.json updated with approved-only deals: ${mergedApproved.length}`);
  console.log(`💾 pending queue updated: ${remainingPending.length} deals left`);
  return true;
}

export function planApprovalRetries(queuedDeals, { now = new Date(), root = ROOT, automaticCandidates,
  recoverable = new Set(), maxThreads = APPROVE_FULL_SCAN_MAX_THREADS, maxDeals = APPROVE_FULL_SCAN_MAX_DEALS,
  runNumber = Number(process.env.GITHUB_RUN_NUMBER || 0) } = {}) {
  const candidates = queuedDeals.filter(deal => cleanText(deal.slackTs) && cleanText(deal.slackThreadTs)
    && (recoverable.has(deal.slackTs) || ensureArray(deal.approvalBlock?.reasons).some(isApprovalRetryReason)
      || isRestoredIamstudentApprovalRetry(deal, now) || isReviewedCampaignRetry(deal, now)));
  const lastAttempt = deal => Math.max(...[deal.approvalBlock?.checkedAt, deal.approvalBlock?.lastRetryAttemptAt]
    .map(value => Date.parse(value)).map(time => time <= +now ? time : 0));
  candidates.sort((a, b) => lastAttempt(a) - lastAttempt(b));
  const photoHolds = new Map();
  for (const deal of candidates) {
    const recovery = isolatedPhotoRecovery(deal, now) || productPhotoRecovery(deal, { now, root, automaticCandidates });
    if (recovery) photoHolds.set(pendingApprovalKey(deal), recovery);
  }
  // Keep the existing gallery priority and give one recovered preview a
  // chance without letting a backlog of photos occupy all reserved places.
  const ready = candidates.find(deal => photoHolds.get(pendingApprovalKey(deal))?.status === 'preview-candidate'
    && !(Date.parse(deal.approvalBlock.lastRetryAttemptAt) > Date.parse(deal.approvalBlock.checkedAt)));
  const due = candidates.filter(deal => !photoHolds.get(pendingApprovalKey(deal))?.retryNotBefore);
  const gallery = due.filter(deal => needsOwnerGalleryRetry(deal, now)).slice(0, 2);
  const limit = Math.min(4, maxThreads > 0 ? maxThreads : 4, maxDeals > 0 ? maxDeals : 4);
  const priority = [...new Set([...gallery, ...(ready ? [ready] : [])])];
  // Private rechecks do not advance the stored approval clock. Rotate
  // them by run number without persisting submission IDs in the repo.
  // Keep the gallery and recovered photo priority and oldest public retries.
  const available = due.filter(deal => !priority.includes(deal));
  const privateRows = available.filter(isCommunitySubmission)
    .sort((a,b) => a.id.localeCompare(b.id));
  const ordinary = available.filter(deal => !isCommunitySubmission(deal));
  const turn = Number.isSafeInteger(runNumber) && runNumber > 0 ? runNumber : 0;
  const oneSeat = limit - priority.length === 1 && ordinary.length > 0;
  // Targeted runs share the counter. Shift by one after each cycle to
  // avoid selecting only even or odd positions on alternating full runs.
  const cycle = Math.max(2, privateRows.length * (oneSeat ? 2 : 1));
  const phase = turn + Math.floor(Math.max(0, turn - 1) / cycle);
  const offset = privateRows.length ? (oneSeat ? Math.floor(phase / 2) : phase) % privateRows.length : 0;
  const rotated = [...privateRows.slice(offset), ...privateRows.slice(0, offset)];
  const first = oneSeat && phase % 2 ? [] : rotated.splice(0, 1);
  const approvalRetries = [...priority, ...first, ...ordinary, ...rotated].slice(0, limit);
  return { approvalRetries, photoHolds };
}

// Fallback only. Keep the retry seats and at least 7/8 of the ordinary
// newest-first window. The other seats rotate through still-open cards.
// Older threads never act as a way to rediscover deleted or superseded cards.
export function planFallbackThreads(threads, retries, queued, {
  limit = APPROVE_FULL_SCAN_MAX_THREADS, runNumber = Number(process.env.GITHUB_RUN_NUMBER),
  now = new Date(), ttlDays = PENDING_QUEUE_TTL_DAYS,
} = {}) {
  const all = [...new Set(threads.filter(Boolean))].sort((a,b) => slackTsNumber(b)-slackTsNumber(a));
  const rotated = new Map();
  if (!(limit > 0) || all.length <= limit) return { threads: all, rotated };
  const retry = [...new Set(retries)].filter(ts => all.includes(ts));
  const order = [...new Set([...retry, ...all])];
  const newest = order.slice(0,limit);
  const seats = Math.min(3, Math.floor((newest.length-retry.length)/8));
  if (seats <= 0) return { threads: newest, rotated };
  const older = new Set(order.slice(limit));
  const byThread = new Map(), strong = new Set();
  const ids = new Set(), stamps = new Set(), duplicate = new Set();
  for (const row of queued) {
    if (ids.has(row.id)) duplicate.add('id:'+row.id);
    if (stamps.has(row.slackTs)) duplicate.add('ts:'+row.slackTs);
    ids.add(row.id);
    stamps.add(row.slackTs);
  }
  for (const row of queued) {
    const ts = row.slackThreadTs;
    if (!older.has(ts) || !row.id || !row.url || !/^\d+\.\d+$/.test(row.slackTs)
      || !/^\d+\.\d+$/.test(ts) || duplicate.has('id:'+row.id)
      || duplicate.has('ts:'+row.slackTs) || String(row.id).startsWith('community:')
      || row.originSource === 'community-submission' || row.submissionId
      || row.approvalBlock || row.pipelineLifecycle?.manualDecision
      || row.pipelineLifecycle?.stage !== 'slack-sent') continue;
    const age = +now - slackTsNumber(row.slackTs)*1000;
    if (age < 0 || !Number.isFinite(age) || !(ttlDays > 0) || age > ttlDays*86400000) continue;
    const period = editorialPeriod(row,now);
    if (period.expired || period.status === 'conflict') continue;
    if (!byThread.has(ts)) byThread.set(ts,[]);
    byThread.get(ts).push(row);
    if (editorialSignal(row).strength >= 3) strong.add(ts);
  }
  const pool = [...older].filter(ts => byThread.has(ts));
  const priority = pool.filter(ts => strong.has(ts));
  const run = Number.isSafeInteger(runNumber) && runNumber > 0 ? runNumber : Math.floor(+now/900000);
  // Targeted runs share the counter. Change phase after each cycle to
  // avoid repeated parity bias when scheduled and targeted runs alternate.
  function choose(list) {
    if (!list.length) return;
    const offset = (run + Math.floor(run/list.length)) % list.length;
    const ts = (list.slice(offset).concat(list.slice(0,offset))).find(t => !rotated.has(t));
    if (ts) rotated.set(ts,byThread.get(ts));
  }
  if (seats > 1 || run % 2 === 0) choose(priority);
  for (let n=rotated.size; n<seats; n++) choose(pool);
  // Alternate which part of the tail yields seats. Otherwise the same
  // boundary threads could sit forever between the newest and older groups.
  const tail = (run + Math.floor(run/2)) % 2 ? rotated.size : 0;
  newest.splice(newest.length-tail-rotated.size,rotated.size);
  return { threads: [...newest, ...rotated.keys()], rotated };
}

export function exactFallbackCards(rows, messages, botUserId) {
  if (!botUserId || messages.incomplete) return [];
  // Bot card, thread, posting timestamp, ID and URL must still agree.
  // Leave edits to the normal direct path when their target could have
  // changed due to a missing peer or a newer card.
  if (messages.some(msg => parseSlackEditCommand(extractSlackMessageText(msg)))) return [];
  return rows.flatMap(row => {
    const matches = messages.filter(msg => msg.ts === row.slackTs);
    if (matches.length !== 1) return [];
    const msg = matches[0];
    if (msg.user !== botUserId || (msg.thread_ts || msg.ts) !== row.slackThreadTs
        || !ensureArray(msg.reactions).length) return [];
    const [parsed] = extractDealsFromThreadMessages([msg],{pendingQueue:[]});
    if (parsed?.id !== row.id || parsed.url !== row.url) return [];
    if ((parsed.imageApprovalRequired && !row.imageApprovalRequired) ||
        (parsed.imagePreparationState && parsed.imagePreparationState !== row.imagePreparationState)) return [];
    return [row];
  });
}

async function main() {
  console.log('🔍 SLACK APPROVE - strict approved-only mode');

  if (!SLACK_BOT_TOKEN || !SLACK_CHANNEL_ID) {
    console.log('❌ SLACK_BOT_TOKEN oder SLACK_CHANNEL_ID fehlt (ENV oder .env)');
    process.exit(1);
  }

  const moderation = loadDealModeration();
  const botUserId = await getBotUserId();
  console.log(`🤖 Bot User ID: ${botUserId || 'unknown'}`);

  if (await runTargetedApproval({ moderation, botUserId })) {
    return;
  }

  const queuedModeration = filterModeratedDeals(loadPendingDeals(), moderation);
  if (queuedModeration.removed.length > 0) {
    console.log(`🛡️ Moderation filter: ${queuedModeration.removed.length} queued Deals entfernt`);
  }
  const queuedDeals = queuedModeration.deals;
  let automaticCandidates;
  if (process.env.FREEFINDER_AUTOMATIC_DEAL_PHOTOS==='1') {
    try {
      const {automaticPhotoCandidates}=await import('./automatic-photo-approval.js');
      automaticCandidates=await automaticPhotoCandidates(queuedDeals,ROOT);
    } catch { console.warn('Automatic image index unavailable, retaining regular photo recovery'); }
  }
  const recovery = process.env.FREEFINDER_AUTOMATIC_DEAL_PHOTOS==='1'
    ? await import('./recover-text-photo-approval.js') : null;
  const eligible = queuedDeals.filter(d=>recovery?.needsTextRecovery(d));
  const delivery = eligible.some(d=>d.url.startsWith('https://www.lieferando.at/'))
    ? await recovery.currentDeliveryClaims(queuedDeals, {
        events:loadReviewFeedback(REVIEW_FEEDBACK_PATH).events, moderation,
        active:loadExistingApprovedDeals(),
        recovery:loadJson(path.join(ROOT,'reviews/live-deal-integrity-state.json'),{}).quarantined,
        edits:loadJson(path.join(ROOT,'docs/live-deal-edits.json'),{}).edits,
        cache:loadJson(path.join(ROOT,'reviews/maintenance-source-evidence.json'),{}),
        policy:loadJson(path.join(ROOT,'reviews/live-deal-integrity-policy.json'),{}),
      }) : new Map();
  const recoverable = new Set(eligible.filter(d=>!d.url.startsWith('https://www.lieferando.at/')
    || delivery.has(d.id)).map(d=>d.slackTs));
  const { approvalRetries, photoHolds } = planApprovalRetries(queuedDeals,{automaticCandidates,recoverable});
  if (photoHolds.size) {
    const holds = [...photoHolds.values()];
    console.log(`📷 Product photo holds: ${holds.length} checked locally, ` +
      `${holds.filter(row => row.status === 'preview-candidate').length} preview candidates, ` +
      `${holds.filter(row => row.retryNotBefore).length} waiting for a matching file or full recheck`);
  }
  const retryThreads = [...new Set(approvalRetries.map(deal => cleanText(deal.slackThreadTs)))];
  const retryKeys = new Set(approvalRetries.map(pendingApprovalKey));
  const queueThreadTs = [...new Set(queuedDeals.map((deal) => cleanText(deal.slackThreadTs)).filter(Boolean))];
  const recentThreadTs = [...new Set(await findRecentDigestThreadTs())].filter(Boolean);
  const {threads: threadCandidates, rotated} = planFallbackThreads(
    [...queueThreadTs, ...recentThreadTs], retryThreads, queuedDeals);
  if (rotated.size) console.log('Rotating queued fallback threads within existing limit:',rotated.size);

  if (threadCandidates.length === 0) {
    console.log('ℹ️ Kein offener Digest- oder Community-Thread gefunden');
    return;
  }

  if (queueThreadTs.length > 0 && recentThreadTs.length > 0) {
    console.log(`🧭 using queued thread state + recent digest discovery: ${queueThreadTs.length} queued, ${recentThreadTs.length} recent, ${threadCandidates.length} total`);
  } else if (queueThreadTs.length > 0) {
    console.log(`🧭 using queued thread state only: ${queueThreadTs.length} thread(s)`);
  } else {
    console.log(`🧭 using recent digest discovery fallback: ${threadCandidates.length} thread(s)`);
  }

  const photoGrants=new Map(), incompleteThreads=new Set(), instagramChecks=new Map();
  const messageByTs = new Map();
  const pendingDeals = [];
  let appliedEditCount = 0;
  const unresolvedEditTargets = [];

  for (const threadTs of threadCandidates) {
    const threadMessages = await getThreadMessages(threadTs);
    if (threadMessages.incomplete) incompleteThreads.add(threadTs);
    console.log(`🧵 loaded digest thread ${threadTs}: ${threadMessages.length} messages`);

    for (const msg of threadMessages) {
      if (msg?.ts) messageByTs.set(String(msg.ts), msg);
    }

    if (rotated.has(threadTs)) {
      pendingDeals.push(...exactFallbackCards(rotated.get(threadTs), threadMessages, botUserId));
      continue;
    }
    const queueDealsForThread = queuedDeals.filter((deal) => cleanText(deal.slackThreadTs) === threadTs);
    const parsedDeals = extractDealsFromThreadMessages(threadMessages).filter(deal => (
      !String(deal.id || '').startsWith('community:')
      || queueDealsForThread.some(row => row.id === deal.id && row.slackTs === deal.slackTs)
    ));
    const queuedRetries = new Map(queueDealsForThread.filter(deal => retryKeys.has(pendingApprovalKey(deal))
      || photoHolds.has(pendingApprovalKey(deal)))
      .map(deal => [pendingApprovalKey(deal), deal]));
    const basePendingDeals = mergeParsedDealsWithQueue(parsedDeals, queueDealsForThread)
      .map(deal => queuedRetries.get(pendingApprovalKey(deal)) || deal);
    const parsedKeys = new Set(basePendingDeals.map(pendingApprovalKey));
    for (const deal of queueDealsForThread) {
      const key = pendingApprovalKey(deal);
      if (retryKeys.has(key) && !parsedKeys.has(key)) basePendingDeals.push(deal);
    }
    const editResult = applySlackEdits(basePendingDeals, threadMessages);
    pendingDeals.push(...editResult.deals);
    appliedEditCount += editResult.appliedCount;
    unresolvedEditTargets.push(...editResult.unresolvedTargets);
  }

  const dedupedPendingDeals = [];
  const seenPendingKeys = new Set();
  for (const deal of pendingDeals) {
    const key = cleanText(deal.slackTs) || cleanText(deal.id);
    if (!key || seenPendingKeys.has(key)) continue;
    seenPendingKeys.add(key);
    dedupedPendingDeals.push(deal);
  }

  const pendingModeration = filterModeratedDeals(dedupedPendingDeals, moderation);
  if (pendingModeration.removed.length > 0) {
    console.log(`🛡️ Moderation filter: ${pendingModeration.removed.length} pending Deals vor Approval entfernt`);
    const counts = moderationCounts(pendingModeration.removed);
    console.log(`🛡️ Moderation reasons: ${Object.entries(counts).map(([reason, count]) => `${count} ${reason}`).join(' | ')}`);
  }
  const existingApprovedDeals = loadExistingApprovedDealsForMerge(moderation);
  const liveFallbackFilter = filterAlreadyLiveFallbackDeals(
    pendingModeration.deals,
    queuedDeals,
    existingApprovedDeals,
  );
  if (liveFallbackFilter.removed.length > 0) {
    console.log(`🧹 Already-live Slack fallback: ${liveFallbackFilter.removed.length} alte Approval-Reaktion(en) übersprungen`);
  }
  const moderatedPendingDeals = liveFallbackFilter.deals;
  const approvalCheckDeals = moderatedPendingDeals
    .slice()
    .sort((left, right) => Number(retryKeys.has(pendingApprovalKey(right))) - Number(retryKeys.has(pendingApprovalKey(left)))
      || slackTsNumber(right.slackTs) - slackTsNumber(left.slackTs))
    .slice(0, APPROVE_FULL_SCAN_MAX_DEALS > 0 ? APPROVE_FULL_SCAN_MAX_DEALS : undefined);
  const deferredPendingDeals = moderatedPendingDeals.filter((deal) => {
    const key = pendingApprovalKey(deal);
    return key && !approvalCheckDeals.some((candidate) => pendingApprovalKey(candidate) === key);
  });

  console.log(`📋 Pending posted deals across ${threadCandidates.length} thread(s): ${moderatedPendingDeals.length}`);
  if (approvalCheckDeals.length < moderatedPendingDeals.length) {
    console.log(`🧭 checking newest ${approvalCheckDeals.length}/${moderatedPendingDeals.length} pending deals in fallback mode`);
  }
  console.log(`✏️ Slack edits applied: ${appliedEditCount}`);
  if (unresolvedEditTargets.length > 0) {
    console.log(`⚠️ Unresolved edit targets: ${new Set(unresolvedEditTargets).size}`);
  }

  if (approvalCheckDeals.length === 0) {
    console.log('✅ Keine offenen Slack-Deals zum Prüfen');
    savePendingRemaining(uniqueDealsByApprovalKey([...queuedDeals, ...deferredPendingDeals]));
    return;
  }

  const approved = [];
  const unapproved = [];
  const replacedCards = new Map();
  // Never leave an obsolete Slack timestamp in the queue on a source, map,
  // title or photo failure. The next attempt needs *both* original cards.
  const asPending = d => {
    const card = replacedCards.get(d.slackTs);
    return card ? {...card,approvalBlock:d.approvalBlock,approvalCopyReview:d.approvalCopyReview} : d;
  };
  const rejected = [];
  let reviewFeedback = loadReviewFeedback(REVIEW_FEEDBACK_PATH);

  for (let i = 0; i < approvalCheckDeals.length; i += 1) {
    let deal = approvalCheckDeals[i];
    const key = pendingApprovalKey(deal);
    const isRetry = retryKeys.has(key);
    const msg = messageByTs.get(deal.slackTs);
    let reactions = msg && Array.isArray(msg.reactions) ? msg.reactions : [];
    const proof = isRetry && recoverable.has(deal.slackTs) && !reactions.length
      && !existingApprovedDeals.some(row=>row.id===deal.id)
      && recovery.recoverableTextCard(deal,{messages:[...messageByTs.values()],botUserId,
        incomplete:incompleteThreads.has(deal.slackThreadTs),events:reviewFeedback.events});
    if ((isRetry || rotated.has(deal.slackThreadTs) || reactions.length === 0) && deal.slackTs) {
      try {
        reactions = rotated.has(deal.slackThreadTs)
          ? await getReactions(deal.slackTs, SLACK_CHANNEL_ID, [], {deal,botUserId})
          : await getReactions(proof?.ts || deal.slackTs);
      } catch (error) {
        // Only a single failed fallback read is deferrable. Never use the
        // thread snapshot, an older photo grant or a targeted event for it.
        if (!(error instanceof UnreadableSlackResponse)) throw error;
        console.warn('Slack reaction unavailable, retaining this card for the next scan');
        unapproved.push(deal);
        await sleep(200);
        continue;
      }
    }
    const restored = proof ? recovery.confirmTextRecovery(deal,proof,reactions,botUserId) : null;
    if (proof && !restored) reactions=[];
    if (restored) {
      if (delivery.has(deal.id)) {
        const {approvedAt, address, title, description} = delivery.get(deal.id);
        Object.assign(restored.input,{title,description,...(address ? {address} : {})});
        restored.grant.deliveryApprovedAt=approvedAt;
      }
      replacedCards.set(proof.ts,deal);
      photoGrants.set(proof.ts,restored.grant);
      deal=restored.input;
    }
    const reviewDecision = resolveHumanReviewDecision({ reactions, botUserId });
    const decisionAt = new Date();

    if (reviewDecision.decision === 'rejected') {
      const rejectedDeal = advanceDealLifecycle(deal, 'manually-rejected', {
        at: decisionAt,
        user: reviewDecision.user,
      });
      rejected.push(rejectedDeal);
      reviewFeedback = persistReviewDecision(reviewFeedback, rejectedDeal, 'rejected', {
        user: reviewDecision.user,
        source: reviewDecision.source,
        publicationStatus: 'rejected',
        at: decisionAt,
      });
    } else if (reviewDecision.decision === 'approved') {
      // Recent threads can also include unselected holds. Save any edits for
      // the next local check. Only a selected retry has a fresh reactions.get
      // for this card. Rejections above and direct Slack events stay immediate.
      if (photoHolds.has(key) && !isRetry) {
        unapproved.push(deal);
        await sleep(200);
        continue;
      }
      if (!restored && !proof && msg && !incompleteThreads.has(deal.slackThreadTs))
        instagramChecks.set(deal.slackTs,{message:{...msg,reactions},botUserId});
      const refreshedImage = restored ? {status:'delegated',deal} : await refreshChangedApprovalImage(deal,decisionAt,{messages:[...messageByTs.values()],botUserId,
        incomplete:incompleteThreads.has(deal.slackThreadTs)},reviewDecision,photoGrants);
      if (refreshedImage.status === 'refreshed') {
        unapproved.push(refreshedImage.deal);
        continue;
      }
      if (photoHolds.get(key)?.status === 'preview-candidate' && refreshedImage.status === 'unavailable') {
        // A public-byte mismatch or failed Slack replacement is still a
        // photo hold. No source/API revalidation can publish this old card.
        unapproved.push({ ...deal, approvalBlock: { ...deal.approvalBlock, lastRetryAttemptAt: decisionAt.toISOString() } });
        await sleep(200);
        continue;
      }
      if (requiresUnlabelledPhotoReview(deal)) {
        unapproved.push(refreshedImage.deal);
        continue;
      }
      const approvedDeal = advanceDealLifecycle(deal, 'manually-approved', {
        at: decisionAt,
        user: reviewDecision.user,
      });
      bindHumanApprovedImageContext(approvedDeal,decisionAt);
      reviewFeedback = persistReviewDecision(reviewFeedback, approvedDeal, 'approved', {
        user: reviewDecision.user,
        source: reviewDecision.source,
        publicationStatus: 'pending-validation',
        at: decisionAt,
      });
      if (isBlockedApprovalDeal(approvedDeal)) {
        const reasons = ['blocked expired/invalid Slack deal'];
        reviewFeedback = persistReviewDecision(reviewFeedback, approvedDeal, 'approved', {
          user: reviewDecision.user,
          source: reviewDecision.source,
          publicationStatus: 'validator-blocked',
          validationReasons: reasons,
          at: decisionAt,
        });
        console.log('  🚫 blocked expired/invalid Slack deal');
        unapproved.push(asPending(await retainBlockedApproval(approvedDeal, reasons)));
      } else {
        approved.push({ ...approvedDeal, approvedAt: restored?.grant.deliveryApprovedAt || decisionAt.toISOString() });
      }
    } else if (isBlockedApprovalDeal(deal)) {
      console.log('  🚫 blocked expired/invalid Slack deal');
    } else if (isRetry && deal.approvalBlock) {
      // A removed reaction or an unreadable card is not an approval. Rotate
      // the slot without claiming a successful validation or changing checkedAt.
      unapproved.push({ ...deal, approvalBlock: { ...deal.approvalBlock, lastRetryAttemptAt: decisionAt.toISOString() } });
    } else {
      unapproved.push(deal);
    }

    if ((i + 1) % 25 === 0) {
      console.log(`  ✅ checked ${i + 1}/${approvalCheckDeals.length}`);
    }

    await sleep(200);
  }

  console.log(`✅ Newly approved in this run: ${approved.length}`);
  console.log(`❌ Newly rejected in this run: ${rejected.length}`);
  console.log(`🕓 Still waiting approval: ${unapproved.length}`);

  if (approved.length === 0) {
    savePendingRemaining(mergeRemainingPendingQueue([...queuedDeals, ...deferredPendingDeals], approvalCheckDeals, unapproved));
    console.log('ℹ️ Keine neuen approvals gefunden, deals.json bleibt unverändert');
    return;
  }

  const approvalSources = new Map();
  const photoSuggestions = new Map();
  const approvalValidation = await validateApprovalCandidates(approved, { approvalSources, photoSuggestions, photoGrants, instagramChecks });
  const validationBlockedReasons = formatApprovalValidationReasons(approvalValidation);
  for (const result of ensureArray(approvalValidation.results).filter((entry) => !entry?.decision?.allowed)) {
    const blockedDeal = result.deal;
    unapproved.push(asPending(await retainBlockedApproval(blockedDeal, ensureArray(result.decision.reasons))));
    reviewFeedback = persistReviewDecision(reviewFeedback, blockedDeal, 'approved', {
      user: blockedDeal?.pipelineLifecycle?.manualDecisionUser,
      source: 'reaction-scan',
      publicationStatus: 'validator-blocked',
      validationReasons: ensureArray(result?.decision?.reasons),
    });
  }
  if (validationBlockedReasons.length > 0) {
    console.log(`🚫 Approval validity filter: ${validationBlockedReasons.length} Deal(s) blockiert`);
    for (const reason of validationBlockedReasons.slice(0, 10)) console.log(`  - ${reason}`);
  }

  if (approvalValidation.allowedDeals.length === 0) {
    const remainingPending = mergeRemainingPendingQueue(
      [...queuedDeals, ...deferredPendingDeals],
      approvalCheckDeals,
      unapproved,
    );
    savePendingRemaining(remainingPending);
    console.log('ℹ️ Keine aktuell gültigen Approvals zum Veröffentlichen');
    return;
  }

  const approvedByKey = new Map(approved.map((deal) => [pendingApprovalKey(deal), deal]));
  const validatedApprovedDeals = approvalValidation.allowedDeals.map((deal) => {
    const original = approvedByKey.get(pendingApprovalKey(deal)) || {};
    return {
      ...original,
      ...deal,
      ...Object.fromEntries(offerPeriodFields.map(field => [field, deal[field]])),
      pipelineLifecycle: original.pipelineLifecycle || deal.pipelineLifecycle,
      approvedAt: original.approvedAt || deal.approvedAt,
      approvalBlock: undefined,
    };
  });
  const approvedModeration = filterModeratedDeals(validatedApprovedDeals, moderation);
  if (approvedModeration.removed.length > 0) {
    console.log(`🛡️ Moderation filter: ${approvedModeration.removed.length} approved Deals vor Live-Merge entfernt`);
    for (const removed of approvedModeration.removed) {
      reviewFeedback = persistReviewDecision(reviewFeedback, removed.deal || removed, 'approved', {
        user: (removed.deal || removed)?.pipelineLifecycle?.manualDecisionUser,
        source: 'reaction-scan',
        publicationStatus: 'moderation-blocked',
        validationReasons: [removed.reason || 'moderation-blocked'],
      });
    }
  }

  const publishedAt = new Date();
  const imageBlockedDeals = [];
  const publishedDeals = await preparePublishedApprovedDeals(approvedModeration.deals,{now:publishedAt,existingDeals:existingApprovedDeals,blockedDeals:imageBlockedDeals,photoGrants});
  for (const deal of imageBlockedDeals) {
    const blocked = await retainImageBlockedApproval(deal, approvedByKey.get(pendingApprovalKey(deal)), photoSuggestions, photoGrants.get(deal.slackTs));
    const reasons = blocked.approvalBlock.reasons;
    unapproved.push(asPending(blocked));
    reviewFeedback = persistReviewDecision(reviewFeedback,deal,'approved',{
      user:deal.pipelineLifecycle?.manualDecisionUser,source:'reaction-scan',
      publicationStatus:'validator-blocked',validationReasons:reasons,at:publishedAt,
    });
  }
  const mergedApproved = mergeApprovedDeals(existingApprovedDeals, publishedDeals);
  await retainPublishedSources(mergedApproved, approvalSources);
  saveDealsJson(mergedApproved);
  const remainingPending = mergeRemainingPendingQueue([...queuedDeals, ...deferredPendingDeals], approvalCheckDeals, unapproved);
  savePendingRemaining(remainingPending);

  for (const deal of publishedDeals) {
    reviewFeedback = persistReviewDecision(reviewFeedback, deal, 'approved', {
      user: deal?.pipelineLifecycle?.manualDecisionUser,
      source: 'reaction-scan',
      publicationStatus: 'published',
      at: publishedAt,
    });
    await clearBlockedApprovalNotice(approvedByKey.get(pendingApprovalKey(deal)));
  }

  console.log(`✅ deals.json updated with approved-only deals: ${mergedApproved.length}`);
  console.log(`💾 pending queue updated: ${remainingPending.length} deals left`);
}

async function refreshChangedApprovalImage(deal,now,readThread,decision,photoGrants) {
  if (process.env.FREEFINDER_AUTOMATIC_DEAL_PHOTOS==='1' && deal.imageApprovalRequired
    && !deal.pendingDealImage && !deal.photoUrl && !deal.communityPhotoRefresh && !deal.approvedDealImage) {
    const {textPhotoGrant}=await import('./automatic-photo-approval.js');
    const grant=textPhotoGrant(deal,readThread,decision);
    if (grant) {
      photoGrants.set(deal.slackTs,grant);
      return {deal,status:'delegated'};
    }
    // Never exchange a missing preview receipt for a supposed text approval.
    return {deal,status:'unavailable'};
  }
  // A newly available asset must not ask for another human decision about
  // a local offer already known to be outside the city. Fall through to the
  // ordinary validator, which records the reason on the existing card.
  if (!deal.pendingDealImage && deal.approvalBlock?.reasons?.includes(MISSING_PRODUCT_PHOTO)
    && !isCommunitySubmission(deal) && hasViennaAreaConflict(deal)) return {deal,status:'deferred'};
  if (!deal.imageApprovalRequired
    || !requiresUnlabelledPhotoReview(deal)
      && dealImagePreviewBlock({...deal,imageApprovalContextHash:undefined},{enabled:true,now})) return {deal,status:'unchanged'};
  const {refreshPendingDealPhoto} = await import('../scripts/refresh-pending-deal-photo.mjs');
  // A missing preview may only have required local checks or GET requests.
  // Mark the attempt before the first Slack write, including a lost response.
  return refreshPendingDealPhoto({...deal,imageApprovalContextHash:undefined},{
    root:ROOT,now,readThread,beforeSlackWrite:()=>{ approvalSlackWriteAttempted = true; },
  });
}

function bindHumanApprovedImageContext(deal,now) {
  delete deal.imageApprovalContextHash;
  if (deal.pendingDealImage?.version === 3 && deal.pendingDealImage.slackMessageTs === deal.slackTs
    && dealImagePreviewBlock(deal,{enabled:true,now})) {
    deal.imageApprovalContextHash=deal.pendingDealImage.generatedDealImage.inputHash;
  }
}

export async function preparePublishedApprovedDeals(deals,{root=ROOT,now=new Date(),enabled,existingDeals=[],blockedDeals=[],photoGrants=new Map()}={}) {
  const published = [];
  const checkPreview = createDealImagePreviewCheck();
  for (const deal of deals) {
    const alreadyLive = existingDeals.some(existing => canMergeApprovedDealRecords(existing, deal, { now }));
    let prepared = { ...await prepareApprovedDealImage(deal,{root,now,enabled:alreadyLive ? false : enabled}) };
    if (!alreadyLive && !prepared.photoUrl && !deal.pendingDealImage) {
      prepared = {...await prepareOwnerGalleryImage(prepared,{root,now,checkPreview})};
      const grant=photoGrants.get(deal.slackTs);
      if (grant && !prepared.photoUrl && enabled!==false) {
        const {prepareDelegatedImage}=await import('./deal-image-pilot.js');
        prepared={...await prepareDelegatedImage(prepared,{root,now,checkPreview,grant})};
      }
    }
    if (!alreadyLive && deal.imageApprovalRequired
      && !normalizeApprovedDealImage(prepared.approvedDealImage,prepared.id,prepared.photoUrl)) {
      blockedDeals.push(deal);
      continue;
    }
    if (!alreadyLive && prepared.approvedExpiryEvidence) {
      const receipt = prepared.approvedExpiryEvidence;
      // The real reaction merge can normalize approvedAt after validation.
      // Rebind that approval only; period/source changes invalidate the receipt.
      const originalApproval = { ...prepared, approvedAt: receipt.approvedAt,
        pipelineLifecycle: { ...prepared.pipelineLifecycle, manualDecision: receipt.manualDecision,
          manualDecisionAt: receipt.manualDecisionAt } };
      const source = readApprovedExpiryEvidence(originalApproval, { now });
      delete prepared.approvedExpiryEvidence;
      if (source) {
        const rebound = captureApprovedExpiryEvidence(prepared, { sourceText: source.sourceText,
          sourceUrl: source.sourceUrl, verifiedAt: source.verifiedAt, now });
        if (rebound) prepared.approvedExpiryEvidence = rebound;
      }
    }
    published.push(redactPublishedCommunityDraft(advanceDealLifecycle(prepared,'published',{at:now})));
  }
  return published;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().then(() => {
    if (process.env.APPROVAL_REPORT_RECOVERY === '1' && process.env.GITHUB_OUTPUT) {
      fs.appendFileSync(process.env.GITHUB_OUTPUT, `no_slack_writes=${!approvalSlackWriteAttempted}\n`);
    }
  }).catch((error) => {
    console.error('❌ slack-approve failed:', error.message);
    process.exit(1);
  });
}

export {
  main,
  applySlackEdits,
  dedupeApprovedDeals,
  filterAlreadyLiveFallbackDeals,
  mergeParsedDealsWithQueue,
  normalizeDeal,
  normalizePendingDeal,
  pendingApprovalKey,
  prunePendingQueue,
  uniqueDealsByApprovalKey,
  validateApprovalCandidates,
  normalizeApprovedDealExpiries,
  recoverTargetedCommunityDeal,
  retainBlockedApproval,
};
