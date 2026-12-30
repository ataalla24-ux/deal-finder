import { editorialPeriod, internalReviewDeadline, urgentEditorialRank } from './editorial-priority.js';
import { createDiscoveryLookup, selectedVoucherDeals } from './discovery-work-handoff.js';
import { screenFoodAds } from './meta-ad-review.js';
import { foodReviewPriority, foodReviewQuestion } from './social-food-signals.js';
import { screenDiscoveryRows } from './discovery-admission.js';
import { exactCampaignKey, groupVerifiedCampaigns, campaignTermsSuffix } from './discovery-campaign.js';
import { officialFoodOfferKey } from './power-food-sources.js';
import { isMerchantWebsiteReview } from './merchant-offer-discovery.js';
import { originalDailyClockMismatch } from '../scripts/expiry-embedded-clock-range.mjs';
import { bogoTitleMismatch, correctedBogoTitle, explicitBogoProduct, polishOfferTitle, publicationTitleIssue } from './offer-title-utils.js';
import { preparePublicationTitle } from './pre-publication-title.js';
import { normalizeDealRecord } from './deal-normalization-utils.js';
import { automaticPhotosEnabled, catalogKey, loadPhotoRows } from './automatic-photo-approval.js';
import { generatedPhotoInputHash, photoDigest } from '../scripts/deal-photo-contract.mjs';
import { carrierBenefitPostKey } from './carrier-benefits.js';
import { historicalKey as westfieldHistoryKey, offerKey as westfieldOfferKey } from './centre-offers.js';
import { admissionOfferCategory, normalizeCategoryForScraper } from './category-utils.js';
import { merchantInstructionCampaign, officialFamilyMealCampaignKey, officialOmvVariantKey, voucherOfferKey, semanticVenueCampaignKey, semanticVenueTimeGapKey } from './deal-evidence-utils.js';
import { automaticSlackOfferAssessment, consumerOfferAssessment, filterDiscoveryDeals, foodDiscoveryPriority, isVorteilsclubDeal, VORTEILSCLUB_REJECTION } from './deal-discovery-policy.js';
import { graphFoodPriceOffer } from './instagram-food-price-offers.js';
import { normalizeDealFacts, locationConflictReason, materialOfferConditions } from './deal-factual-guards.js';
import { isCommunitySubmission } from './community-review-utils.js';
import { communityHasHumanDecision, enrichCommunityCard, refreshQueuedCommunityCards, untouchedCommunityThread } from './community-card-enrichment.js';
import { createCardEditor } from './deal-card-editor.js';
import { retryQueuedEditorial } from './card-editor-retry.js';
import { buildInstagramDeliveryAudit, buildTikTokDeliveryAudit } from './instagram-delivery-audit.js';
import { githubRunProvenance } from './pipeline-run-report-utils.js';
import { loadDealMapReviewContext, reviewDealMap } from '../scripts/deal-map-review.mjs';
import fs from 'fs';
import { sourceQualitySlackText } from './source-backed-quality.js';
import crypto from 'node:crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import {createDealImagePreviewCheck,prepareDealImagePreview,dealImagePreviewBlock,markDealImagePreviewSent} from './deal-image-pilot.js';
import {dealImageAssetKeyForSelection,previewSelectionVersion,missingPhotoGuidance,NO_MATCHING_PREVIEW_VERSION} from './deal-image-subject.js';
import {communityApprovalVersionMatches,prepareSingleCommunityCard} from './community-single-approval.js';

import {
  DEFAULT_REPORT_PATH,
  validateDealsForSlack,
  writeDealValidityReport,
} from './deal-validity-agent.js';
import { matchingTimedOfferPeriod, parseExpiryShape, inspectDealUrlHealth } from './expiry-utils.js';
import { readMenuPhotoEvidence, menuPhotoProduct } from './menu-photo-evidence.js';
import { previewScopeNote } from './offer-photo-scope.js';
import {
  filterModeratedDeals,
  loadDealModeration,
  moderationCounts,
} from './deal-moderation-utils.js';
import { AUTOMATIC_PHOTO_NOTICE, MISSING_PRODUCT_PHOTO_NOTICE, extractDealsFromThreadMessages } from './slack-digest-utils.js';
import {
  canonicalInstagramPostKey,
  canonicalSocialPostKey,
  extractStructuredOwnerUsername,
  getPublicationEvidence,
  getViennaEvidence,
  mergeDealEvidence,
  mergeDuplicateDealRecords,
  semanticCrossPlatformOfferKey,
} from './deal-evidence-utils.js';
import {
  enrichDealWithInstagramGraphEvidence,
  loadInstagramGraphEvidence,
} from './instagram-graph-evidence.js';
import { advanceDealLifecycle } from './deal-lifecycle.js';
import {
  loadReviewFeedback,
  upsertReviewFeedback,
  writeReviewFeedback,
} from './deal-review-feedback.js';
import {
  isExpiredSocialFoodReviewContent,
  isFreeFinderSocialAccount,
  isHardSocialRejection,
  hasTrustedSocialFoodViennaSignal,
  isUnsafeSocialFoodReviewContent,
  socialFoodReviewGraphViennaExcluded,
  socialFoodReviewGraphViennaHashtag,
} from './social-food-audit-utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const LIVE_DEALS_PATH = path.join(DOCS_DIR, 'deals.json');
const PENDING_ALL_PATH = process.env.COMMUNITY_QUEUE_PATH || path.join(DOCS_DIR, 'deals-pending-all.json');
const SLACK_SEEN_CACHE_PATH = path.join(DOCS_DIR, 'slack-seen-posts.json');
const KEY4_REVIEW_PATH = path.join(DOCS_DIR, 'deals-review-firecrawl4.json');
const SOCIAL_FOOD_REVIEW_PATH = path.join(DOCS_DIR, 'deals-review-social-food.json');
const SOCIAL_FOOD_REVIEW_STATE_PATH = path.join(DOCS_DIR, 'social-food-review-state.json');
const REVIEW_FEEDBACK_PATH = path.join(DOCS_DIR, 'deal-review-feedback.json');
const GRAPH_EVIDENCE_PATH = path.join(DOCS_DIR, 'instagram-graph-post-evidence.json');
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
const PENDING_FILE_NAMES = process.env.PENDING_FILE_NAMES || '';
const SEEN_DEAL_SUPPRESSION_DAYS = Number(process.env.SLACK_SEEN_DEAL_SUPPRESSION_DAYS || 30);
const QUEUE_REVALIDATION_INTERVAL_HOURS = Number(
  process.env.SLACK_QUEUE_REVALIDATION_INTERVAL_HOURS || 6,
);
const SLACK_SEEN_CACHE_MAX_AGE_MINUTES = boundedInteger(
  process.env.SLACK_SEEN_CACHE_MAX_AGE_MINUTES,
  10,
  1,
  60,
);
const FIRECRAWL_REVIEW_ENABLED = /^(?:1|true|yes)$/i.test(cleanText(process.env.FIRECRAWL_REVIEW_ENABLED));
const FIRECRAWL_REVIEW_MAX_PER_SOURCE = boundedInteger(
  process.env.FIRECRAWL_REVIEW_MAX_PER_SOURCE,
  10,
  1,
  25,
);
const FIRECRAWL_REVIEW_MAX_TOTAL = boundedInteger(
  process.env.FIRECRAWL_REVIEW_MAX_TOTAL,
  30,
  1,
  100,
);
const FIRECRAWL_REVIEW_MAX_AGE_DAYS = boundedInteger(
  process.env.FIRECRAWL_REVIEW_MAX_AGE_DAYS,
  7,
  1,
  14,
);
const KEY4_REVIEW_ARTIFACT_MAX_AGE_HOURS = boundedInteger(
  process.env.FIRECRAWL_KEY4_REVIEW_ARTIFACT_MAX_AGE_HOURS,
  48,
  12,
  168,
);
const SOCIAL_FOOD_REVIEW_ENABLED = /^(?:1|true|yes)$/i.test(cleanText(process.env.SOCIAL_FOOD_REVIEW_ENABLED));
const SOCIAL_FOOD_REVIEW_SEND_ALL = /^(?:1|true|yes)$/i.test(cleanText(process.env.SOCIAL_FOOD_REVIEW_SEND_ALL));
const SOCIAL_FOOD_REVIEW_MAX_PER_DAY = boundedInteger(
  process.env.SOCIAL_FOOD_REVIEW_MAX_PER_DAY,
  16,
  1,
  30,
);
const SOCIAL_FOOD_REVIEW_ARTIFACT_MAX_AGE_HOURS = boundedInteger(
  process.env.SOCIAL_FOOD_REVIEW_ARTIFACT_MAX_AGE_HOURS,
  12,
  1,
  48,
);
const EXCLUDED_PENDING_FILES = new Set([
  'deals-pending-all.json',
  'deals-pending-firecrawl.json',
  'deals-pending-instagram-verified.json',
  'deals-pending-merged.json',
]);

function ensureObject(value, fallback = {}) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : fallback;
}

function ensureArray(value) {
  return Array.isArray(value) ? value : [];
}

function cleanText(value) {
  if (!value) return '';
  return String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function boundedInteger(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function normalizeLooseText(value) {
  return cleanText(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeUrl(url) {
  const text = cleanText(url);
  if (!text) return '';
  if (!/^https?:\/\//i.test(text)) return '';
  return text;
}

function dealPostKey(deal) {
  return voucherOfferKey(deal) || officialFoodOfferKey(deal) || carrierBenefitPostKey(deal) || officialOmvVariantKey(deal) || canonicalPostKey(deal?.url);
}

function canonicalPostKey(url) {
  const text = normalizeUrl(url);
  if (!text) return '';
  try {
    const parsed = new URL(text);
    parsed.hash = '';
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const pathParts = parsed.pathname.split('/').filter(Boolean);

    if (host === 'instagram.com' && parsed.pathname.toLowerCase().startsWith('/accounts/login')) {
      const next = cleanText(parsed.searchParams.get('next'));
      if (next) {
        const nextUrl = next.startsWith('http') ? next : `https://instagram.com${next}`;
        return canonicalPostKey(nextUrl);
      }
    }

    if (host === 'instagram.com') {
      const postTypeIndex = pathParts.findIndex((part) => ['p', 'reel', 'tv'].includes(part.toLowerCase()));
      if (postTypeIndex >= 0 && pathParts[postTypeIndex + 1]) {
        return `instagram:${pathParts[postTypeIndex].toLowerCase()}:${pathParts[postTypeIndex + 1]}`;
      }
    }

    if (host === 'tiktok.com') {
      const videoIndex = pathParts.findIndex((part) => part.toLowerCase() === 'video');
      if (videoIndex >= 0 && pathParts[videoIndex + 1]) {
        return `tiktok:video:${pathParts[videoIndex + 1].toLowerCase()}`;
      }
    }

    parsed.hostname = host;
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    const queryEntries = [...parsed.searchParams.entries()]
      .filter(([key]) => !/^(?:utm_.+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|igsh|_hsenc|_hsmi)$/i.test(key))
      .sort(([leftKey, leftValue], [rightKey, rightValue]) => (
        leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue)
      ));
    parsed.search = '';
    for (const [key, value] of queryEntries) parsed.searchParams.append(key, value);
    return parsed.toString();
  } catch {
    return text.replace(/#.*$/, '').replace(/\/+$/, '');
  }
}

function isDigestHeader(message) {
  return cleanText(message?.text).includes('FreeFinder Wien');
}

function toIsoDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString();
}

function inferBrand(deal, sourceKey) {
  const brand = cleanText(deal.brand);
  if (brand) return brand;
  const title = cleanText(deal.title);
  if (title.includes(' - ')) return title.split(' - ')[0].trim();
  if (title.includes(':')) return title.split(':')[0].trim();
  return sourceKey;
}

function inferTitle(deal, brand) {
  const title = cleanText(deal.title);
  if (title) return title;
  const desc = cleanText(deal.description);
  if (desc) return desc.slice(0, 80);
  return `${brand} Deal`;
}

function inferType(deal) {
  const t = cleanText(deal.type).toLowerCase();
  if (['gratis', 'rabatt', 'testabo', 'bogo'].includes(t)) return t;
  return 'rabatt';
}

function inferCategory(deal) {
  const c = cleanText(deal.category).toLowerCase();
  return c || 'wien';
}

function inferLogo(deal, type) {
  const logo = cleanText(deal.logo);
  if (logo) return logo;
  if (type === 'gratis') return '🎁';
  return '🎯';
}

function inferDistance(deal) {
  const structuredLocation = deal.location && typeof deal.location === 'object'
    ? (deal.location.address || deal.location.streetAddress || deal.location.name || deal.location.city)
    : deal.location;
  return cleanText(deal.distance || structuredLocation || deal.ort || deal.address || deal.city);
}

function inferExpires(deal) {
  const raw = deal.expires || deal.validUntil || deal.validOn || deal.end_date || deal.validity_date || '';
  const text = cleanText(raw);
  if (!text || /^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const period = matchingTimedOfferPeriod(deal.expiresOriginal || deal.expiryDisplayText,
    deal.validFrom, deal.validUntil || deal.validOn);
  if (period && Date.parse(text) === Date.parse(period.expires)) return period.expires;
  if (/^(?:abflug|departure|hinflug)\b/i.test(text)) return text;
  if (!/\b(?:19|20)\d{2}\b/.test(text)) return text;
  const shape = parseExpiryShape(text, {
    contextText: [deal.title, deal.description, deal.category, deal.type].map(cleanText).filter(Boolean).join(' '),
  });
  return cleanText(shape.validOn || shape.validUntil || text);
}

function repairKnownDealIdentity(deal, url, inferredBrand, inferredTitle) {
  let hostname = '';
  try {
    hostname = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    hostname = '';
  }
  if (hostname === 'watertuin.at' && /^tui$/i.test(inferredBrand)) {
    return {
      brand: 'Watertuin',
      title: /free all-you-can-eat/i.test(inferredTitle)
        ? 'Gratis All-you-can-eat & Drinks am Geburtstag'
        : inferredTitle,
      logo: '🍽️',
      logoUrl: 'https://www.google.com/s2/favicons?sz=256&domain_url=https://www.watertuin.at',
    };
  }
  if (hostname.endsWith('foodora.at') && /^mcdonald'?s$/i.test(inferredBrand) && /^1\s*\+\s*1\s+gratis\s+burger/i.test(inferredTitle)) {
    return {
      brand: "McDonald's",
      title: "1+1 gratis Burger bei McDonald's",
      logo: inferLogo(deal, inferType(deal)),
      logoUrl: cleanText(deal.logoUrl),
    };
  }
  if (hostname.endsWith('burgerking.at') && /^burger\s+king$/i.test(inferredBrand) && /^verschiedene\s+coupons/i.test(inferredTitle)) {
    return {
      brand: 'Burger King',
      title: 'Verschiedene Burger-King-Coupons und 1+1-Aktionen',
      logo: inferLogo(deal, inferType(deal)),
      logoUrl: cleanText(deal.logoUrl),
    };
  }
  if (hostname.endsWith('tiktok.com') && /^@?lovinghut\.neubau$/i.test(inferredBrand) && /^strawberry:\s*/i.test(inferredTitle)) {
    return {
      brand: '@lovinghut.neubau',
      title: inferredTitle.replace(/^strawberry:\s*/i, ''),
      logo: inferLogo(deal, inferType(deal)),
      logoUrl: cleanText(deal.logoUrl),
    };
  }
  return {
    brand: inferredBrand,
    title: inferredTitle,
    logo: inferLogo(deal, inferType(deal)),
    logoUrl: cleanText(deal.logoUrl),
  };
}

function stableId(seed) {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

function normalizeDeal(rawDeal, sourceKey) {
  const deal = normalizeDealFacts(ensureObject(rawDeal));
  const rawUrl = normalizeUrl(deal.url || deal.post_url || deal.postUrl);
  const inferredBrand = inferBrand(deal, sourceKey);
  const inferredTitle = inferTitle(deal, inferredBrand);
  const identity = repairKnownDealIdentity(deal, rawUrl, inferredBrand, inferredTitle);
  const brand = identity.brand;
  const protectedTitle = deal.slackTs || deal.editedInSlack || deal.slackEditedAt || deal.slackEditedFields?.length
    || deal.slackFormEditTs || deal.liveEditedAt || deal.liveEditedFields?.length || deal.cardEditorial
    || deal.approvedAt || deal.pipelineLifecycle?.publishedAt || deal.pipelineLifecycle?.manualDecision;
  const title = protectedTitle ? identity.title : correctedBogoTitle({ ...deal, ...identity }, deal.metaGraphCaption || deal.caption)
    || polishOfferTitle(identity.title, deal.description || '');
  const rawDistance = inferDistance(deal);
  const rawExpires = cleanText(deal.expires || deal.validUntil || deal.validOn || deal.end_date || deal.validity_date || '');
  const normalizedExpires = inferExpires(deal);
  const rawSource = cleanText(deal.source);
  const originSource = cleanText(deal.originSource) || rawSource || sourceKey;
  const url = rawUrl;
  const publication = getPublicationEvidence(deal);
  const viennaEvidence = getViennaEvidence(deal);
  const suppliedViennaEvidence = ensureObject(deal.viennaEvidence);
  const normalizedViennaEvidence = Object.keys(suppliedViennaEvidence).length > 0
    ? { ...suppliedViennaEvidence }
    : (viennaEvidence.hasViennaEvidence
        ? {
            verified: true,
            type: viennaEvidence.type,
            source: viennaEvidence.type,
            value: viennaEvidence.value,
            detail: viennaEvidence.value,
          }
        : undefined);
  const legacyFirecrawl = /\bfirecrawl\b/i.test([rawSource, originSource, sourceKey].join(' '));
  const legacyPubDate = toIsoDate(deal.pubDate);
  const pubDate = legacyFirecrawl ? legacyPubDate : publication.sourcePublishedAt;
  const pubDateSource = legacyFirecrawl ? cleanText(deal.pubDateSource) : publication.sourcePublishedAtSource;
  const idSeed = `${sourceKey}|${deal.id || ''}|${url}|${title}`;
  const id = cleanText(deal.id) || `${sourceKey}-${stableId(idSeed)}`;
  const type = inferType(deal);
  const resolvedMissingFields = new Set([
    (rawUrl || isCommunitySubmission(deal)) && 'Ziel-URL',
    rawDistance && 'Ort',
    rawExpires && 'Ablauf',
    rawSource && 'Quelle',
  ].filter(Boolean));
  const missingFields = ensureArray(deal.missingFields)
    .map(cleanText)
    .filter((field) => field && !resolvedMissingFields.has(field));
  if (!rawUrl && !isCommunitySubmission(deal)) missingFields.push('Ziel-URL');
  if (!rawDistance) missingFields.push('Ort');
  if (!rawExpires) missingFields.push('Ablauf');
  if (!rawSource) missingFields.push('Quelle');

  return {
    ...deal,
    id,
    brand,
    title,
    description: cleanText(deal.description),
    url,
    category: deal.flight ? inferCategory(deal) : protectedTitle
      ? (admissionOfferCategory({ ...deal, title }) || inferCategory(deal))
      : normalizeCategoryForScraper(inferCategory(deal), [title, deal.description], deal),
    type,
    logo: identity.logo,
    logoUrl: identity.logoUrl,
    distance: rawDistance,
    address: cleanText(deal.address),
    location: deal.location && typeof deal.location === 'object'
      ? { ...deal.location }
      : cleanText(deal.location),
    ort: cleanText(deal.ort),
    city: cleanText(deal.city || (deal.location && typeof deal.location === 'object' ? deal.location.city : '')),
    postalCode: cleanText(deal.postalCode || deal.zip || deal.zipCode || (deal.location && typeof deal.location === 'object' ? (deal.location.postalCode || deal.location.zip) : '')),
    latitude: deal.latitude ?? deal.lat ?? (deal.location && typeof deal.location === 'object' ? deal.location.latitude : undefined),
    longitude: deal.longitude ?? deal.lng ?? deal.lon ?? (deal.location && typeof deal.location === 'object' ? deal.location.longitude : undefined),
    pubDate,
    pubDateSource,
    sourcePublishedAt: toIsoDate(deal.sourcePublishedAt || deal.source_published_at),
    sourcePublishedAtSource: cleanText(deal.sourcePublishedAtSource || deal.sourceDateSource),
    createdAt: toIsoDate(deal.createdAt),
    discoveredAt: toIsoDate(deal.discoveredAt),
    submittedAt: toIsoDate(deal.submittedAt),
    lastUpdated: toIsoDate(deal.lastUpdated),
    expires: normalizedExpires,
    expiresOriginal: cleanText(deal.expiresOriginal || (rawExpires && rawExpires !== normalizedExpires ? rawExpires : '')),
    expiresSource: cleanText(deal.expiresSource),
    expirySource: cleanText(deal.expirySource || deal.expiresSource),
    expiryKind: cleanText(deal.expiryKind),
    expiryDisplayText: cleanText(deal.expiryDisplayText),
    validOn: cleanText(deal.validOn),
    validFrom: cleanText(deal.validFrom),
    validUntil: cleanText(deal.validUntil),
    dateConfidence: cleanText(deal.dateConfidence),
    source: cleanText(deal.source) || sourceKey,
    originSource,
    qualityScore: Number(deal.qualityScore) || 0,
    hot: Boolean(deal.hot),
    isNew: true,
    votes: Number(deal.votes) || (deal.carrierProvider || deal.evidence?.type==='official-centre-offer' ? 0 : 1),
    priority: Number(deal.priority) || 3,
    ownerUsername: extractStructuredOwnerUsername(deal),
    viennaVerified: deal.viennaVerified === true || viennaEvidence.hasViennaEvidence,
    viennaEvidence: normalizedViennaEvidence,
    slackTs: cleanText(deal.slackTs),
    slackThreadTs: cleanText(deal.slackThreadTs),
    slackPostFormatVersion: cleanText(deal.slackPostFormatVersion),
    missingFields: [...new Set(missingFields)],
  };
}

// The binding follows the selected candidate through object spreads, but
// cannot serialize into the public queue, a card, a report or the model input.
const discoveryInput = Symbol('discoveryInput');
let discoveryLookup;
function discoveryTerms(deal) {
  const fields=['price','originalPrice','discount','discountPercent','validFrom','validUntil','validOn','expires','expiresOriginal',
    'branch','branches','location','locations','address','addresses','distance','city','postalCode','latitude','longitude',
    'redemptionCode','redemptionUrl','redemptionMethod','conditions','minimumOrder','membershipRequired',
    'terms','minimumSpend','minOrderValue','couponCode','promoCode','code','eligibility','redemptionConditions'];
  return JSON.stringify([fields.map(key=>deal[key]),materialOfferConditions(deal),
    deal.expiryKind==='recurring' ? deal.expiryDisplayText : undefined]);
}
// Validation removes empty date fields, projects a known end onto validUntil,
// or restores the original instant behind a display date. Rebind only at this
// in-process boundary. A changed day, time, branch or condition stays open.
function bindValidatedDiscovery(deal) {
  const binding=deal[discoveryInput];
  if (!binding) return;
  const {period,terms}=binding;
  if (terms!==discoveryTerms({...deal,...period,expiryKind:binding.kind,expiryDisplayText:binding.display})) return;
  if (binding.kind==='recurring' && (deal.expiryKind!==binding.kind || deal.expiryDisplayText!==binding.display)) return;
  const {validFrom,validOn,validUntil,expires,expiresOriginal}=period;
  if ((deal.expiresOriginal??'')!==expiresOriginal) return;
  const from=deal.validFrom??'', until=deal.validUntil??'', on=deal.validOn??'';
  const dateOnly=value=>/^20\d\d-\d\d-\d\d$/.test(value);
  // A date extracted again from the caption can replace only the exact
  // UTC day boundaries emitted by the original whole-day parser.
  const dayWindow=deal.expirySource==='deal.caption.offer-window'
    && ['end','range','single'].includes(deal.expiryKind)
    && dateOnly(until) && expires===until && deal.expires===until
    && validUntil===until+'T23:59:59.999Z' && on===validOn
    && ((!from && !validFrom) || (dateOnly(from) && validFrom===from+'T00:00:00.000Z'));
  const projectedDay=deal.expirySource==='deal.expires' && dateOnly(expires)
    && !validFrom && !validUntil && !validOn && !from && deal.expires===expires
    && ((deal.expiryKind==='end' && until===expires && !on)
      || (deal.expiryKind==='single' && on===expires && !until));
  const recurring=deal.expirySource==='deal.expires' && deal.expiryKind==='recurring'
    && !from && !until && !on && !validFrom && !validUntil && !validOn
    && !deal.expires && /^Jeden (?:Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag)$/i.test(expires)
    && deal.expiryDisplayText===expires;
  const unchanged=from===validFrom && until===validUntil && on===validOn;
  const restored=deal.expirySource==='deal.structured' && deal.expires===validUntil
    && validUntil===expiresOriginal && /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(validUntil)
    && validUntil.slice(0,10)===expires;
  if (!dayWindow && !projectedDay && !recurring && !(unchanged && (deal.expires===expires || restored))) return;
  deal[discoveryInput]={...binding,terms:discoveryTerms(deal)};
}
function normalizeDealWithGraphEvidence(rawDeal, sourceKey, graphEvidence) {
  const { _discoveryWork, ...input } = rawDeal || {};
  const graphResult = enrichDealWithInstagramGraphEvidence(input, graphEvidence);
  const normalized = normalizeDeal(graphResult.deal, sourceKey);
  if (process.env.DISCOVERY_STATE_KEY && !isCommunitySubmission(normalized)
      && input.id === normalized.id && normalizeUrl(input.url) === normalized.url) {
    const {validOn,validFrom,validUntil,expires,expiresOriginal}=normalized;
    normalized[discoveryInput] = {input:rawDeal,sourceKey,terms:discoveryTerms(normalized),
      kind:normalized.expiryKind,display:normalized.expiryDisplayText,
      period:{validOn,validFrom,validUntil,expires,expiresOriginal}};
  }
  return normalized;
}

async function acknowledgeSlackDiscovery(deal, stage, now, root = ROOT) {
  const {input,terms} = deal[discoveryInput] || {};
  if (!input || input.id !== deal.id || normalizeUrl(input.url) !== deal.url || !deal.slackTs
      || terms !== discoveryTerms(deal)) return;
  const { acknowledgeDiscoveryOutbox } = await import('./discovery-work-handoff.js');
  // Only authenticated matches to the collector's own pending selection
  // count. Never trust a receipt handle from the incoming JSON.
  const lookup = root === ROOT ? (discoveryLookup ??= createDiscoveryLookup({root})) : createDiscoveryLookup({root});
  return acknowledgeDiscoveryOutbox(input, {stage, slackTs: deal.slackTs, now, root, lookup});
}

function hasConfirmedDelivery(deal,now) {
  const {input,sourceKey,terms}=deal[discoveryInput] || {};
  if (!input || input.id!==deal.id || normalizeUrl(input.url)!==deal.url || terms!==discoveryTerms(deal)
      || deal.pipelineLifecycle?.manualDecision || deal.editedInSlack || deal.isBusiness || deal.approvedAt) return false;
  discoveryLookup ??= createDiscoveryLookup({root:ROOT});
  return discoveryLookup.alreadyDelivered(input,sourceKey,now,SEEN_DEAL_SUPPRESSION_DAYS);
}

function getPendingFiles() {
  const allPendingFiles = fs.readdirSync(DOCS_DIR).filter((file) => {
    if (!file.startsWith('deals-pending-') || !file.endsWith('.json')) return false;
    if (file === 'deals-pending-community.json') return false;
    return !EXCLUDED_PENDING_FILES.has(file);
  });
  if (!cleanText(PENDING_FILE_NAMES)) {
    return allPendingFiles.sort((left, right) => left.localeCompare(right));
  }

  const requested = PENDING_FILE_NAMES
    .split(',')
    .map((name) => cleanText(name))
    .filter(Boolean);
  return requested.filter((name) => allPendingFiles.includes(name) && !EXCLUDED_PENDING_FILES.has(name));
}

function normalizePrivateCommunityIntake(deal, sourceKey, graphEvidence) {
  // Identity is durable input, never reconstructed from a URL or generated.
  if (!deal || typeof deal !== 'object' || Array.isArray(deal)
    || typeof deal.submissionId !== 'string' || !deal.submissionId.trim()
    || deal.id !== `community:${deal.submissionId}` || deal.originSource !== 'community-submission') {
    throw new Error('Invalid private Community submission identity');
  }
  try { return normalizeDealWithGraphEvidence(enrichCommunityCard(deal, graphEvidence), sourceKey, graphEvidence); }
  catch {
    console.log(`  Community optional enrichment unavailable: ${deal.id}; retaining submitted review copy`);
  }
  try { return normalizeDeal(deal, sourceKey); }
  catch {
    // Malformed optional metadata must not erase the submitted card. Keep only
    // scalar offer fields for the fallback, while retaining every human/receipt
    // guard verbatim so a damaged optional field cannot reset prior decisions.
    const fields = ['brand', 'title', 'description', 'url', 'category', 'type', 'logo', 'logoUrl', 'distance',
      'address', 'ort', 'city', 'postalCode', 'expires', 'expiresOriginal', 'expiryDisplayText', 'expiryKind',
      'expiresSource', 'expirySource', 'validFrom', 'validUntil', 'validOn', 'dateConfidence', 'submittedAt',
      'pubDate', 'pubDateSource', 'source', 'metaGraphBlockingReason', 'metaGraphRejection'];
    const scalar = value => typeof value === 'string' || typeof value === 'number' ? cleanText(value) : '';
    const base = { ...Object.fromEntries(fields.map(key => [key, scalar(deal[key])])),
      id: deal.id, submissionId: deal.submissionId, originSource: 'community-submission',
      imageApprovalRequired: true,
      submittedContent: Object.fromEntries(fields.map(key => [key, scalar(deal.submittedContent?.[key] ?? deal[key])])),
      communityExtraction: {status: 'needs-review', sourceStatus: 'submitted-only', requiresReview: true},
    };
    const normalized = normalizeDeal(base, sourceKey);
    for (const key of ['slackTs', 'slackThreadTs', 'slackSentAt', 'pipelineLifecycle', 'editedInSlack', 'slackEditedAt',
      'slackFormEditTs', 'slackEditedFields', 'liveEditedAt', 'liveEditedFields', 'approvedAt', 'rejectedAt',
      'manualDecision', 'pendingDealImage', 'approvedDealImage', 'approvalBlock', 'metaGraphAccepted', 'communityLinkedSubmissionIds', 'communityPhotoRefresh']) {
      if (Object.hasOwn(deal, key)) normalized[key] = deal[key];
    }
    return normalized;
  }
}

function loadPendingDeals(files, graphEvidence = new Map()) {
  const deals = [];
  console.log(`📂 Found ${files.length} pending deal files`);

  for (const file of [...files, ...(process.env.COMMUNITY_QUEUE_PATH ? ['deals-pending-community.json'] : [])]) {
    const sourceKey = file.replace(/^deals-pending-/, '').replace(/\.json$/, '');
    const filePath = file === 'deals-pending-community.json' && process.env.COMMUNITY_QUEUE_PATH
      ? path.join(ROOT, '.community-internal/intake.json') : path.join(DOCS_DIR, file);
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      const privateIntake = file === 'deals-pending-community.json' && process.env.COMMUNITY_QUEUE_PATH;
      if (privateIntake && !Array.isArray(parsed?.deals)) throw new Error('Invalid private Community intake schema');
      const items = sourceKey === 'gutscheine' && Array.isArray(parsed.deals)
        ? selectedVoucherDeals(parsed) : ensureArray(parsed.deals || parsed);
      const normalized = items.map((deal) => privateIntake
        ? normalizePrivateCommunityIntake(deal, sourceKey, graphEvidence)
        : normalizeDealWithGraphEvidence(enrichCommunityCard(deal, graphEvidence), sourceKey, graphEvidence));
      console.log(`  - ${file}: ${normalized.length} deals`);
      deals.push(...normalized);
    } catch (error) {
      if (file === 'deals-pending-community.json' && process.env.COMMUNITY_QUEUE_PATH) {
        throw new Error('Private Community intake is unavailable; retry without acknowledging submissions');
      }
      console.log(`  ⚠️ Error reading ${file}: ${error.message}`);
    }
  }

  return deals;
}

const KEY4_REVIEW_REASON_PATTERN = /^(?:missing-original-offer-evidence|not-verified-vienna|missing-real-post-date|older-than-\d+-days)$/i;

function automaticOfferBlocked(deal) {
  const {status} = automaticSlackOfferAssessment(deal);
  return status === 'exclude' || status === 'hold';
}

function formatKey4ReviewReason(reason) {
  const normalized = cleanText(reason).toLowerCase();
  if (normalized === 'missing-original-offer-evidence') return 'Originalpost-Inhalt nicht vollständig lesbar';
  if (normalized === 'not-verified-vienna') return 'Wien-Nachweis manuell prüfen';
  if (normalized === 'missing-real-post-date') return 'Original-Postdatum fehlt';
  const ageDays = normalized.match(/^older-than-(\d+)-days$/)?.[1];
  if (ageDays) return `Post älter als ${ageDays} Tage, möglicher wiederkehrender Deal`;
  return normalized;
}

function isKey4ReviewDeal(deal) {
  return cleanText(deal?.key4Decision?.status).toLowerCase() === 'review'
    && /(?:^|\b)firecrawl4\b/i.test(cleanText(deal?.originSource))
    && /^instagram:/i.test(dealPostKey(deal));
}

function prepareKey4ReviewDeals(deals, options = {}) {
  const maxAgeDays = boundedInteger(options.maxAgeDays, 7, 1, 14);
  const selected = [];
  let discarded = 0;

  for (const deal of ensureArray(deals)) {
    if (!isKey4ReviewDeal(deal) || automaticOfferBlocked(deal)) {
      discarded += 1;
      continue;
    }
    const rawReasons = ensureArray(deal?.key4Decision?.reasons).map(cleanText).filter(Boolean);
    if (rawReasons.length === 0 || rawReasons.some((reason) => !KEY4_REVIEW_REASON_PATTERN.test(reason))) {
      discarded += 1;
      continue;
    }
    const sourceAgeDays = Number(deal?.postAgeDays);
    if (Number.isFinite(sourceAgeDays) && sourceAgeDays > maxAgeDays) {
      discarded += 1;
      continue;
    }
    const reasons = rawReasons.map(formatKey4ReviewReason);
    selected.push({
      ...deal,
      firecrawlReview: true,
      firecrawlReviewSource: 'Firecrawl Key 4 - Instagram Direct',
      firecrawlReviewReasons: reasons,
      key4ReviewReasons: rawReasons,
      validity: {
        ...ensureObject(deal?.validity),
        status: 'blocked',
        reasons,
        sourceDate: cleanText(deal?.pubDate || deal?.sourcePublishedAt),
        sourceAgeDays: Number.isFinite(sourceAgeDays) ? sourceAgeDays : null,
      },
    });
  }

  return {
    deals: selected.sort(compareFirecrawlReviewDeals),
    eligible: selected.length,
    discarded,
    maxAgeDays,
  };
}

function loadKey4ReviewArtifact(options = {}) {
  if (!fs.existsSync(KEY4_REVIEW_PATH)) {
    return { deals: [], eligible: 0, discarded: 0, maxAgeDays: 7, status: 'missing' };
  }
  try {
    const payload = ensureObject(JSON.parse(fs.readFileSync(KEY4_REVIEW_PATH, 'utf-8')));
    const updatedAt = new Date(cleanText(payload.lastUpdated));
    const now = options.now instanceof Date ? options.now : new Date();
    const ageHours = Number.isNaN(updatedAt.getTime())
      ? Number.POSITIVE_INFINITY
      : Math.max(0, (now.getTime() - updatedAt.getTime()) / (60 * 60 * 1000));
    if (ageHours > KEY4_REVIEW_ARTIFACT_MAX_AGE_HOURS) {
      return { deals: [], eligible: 0, discarded: 0, maxAgeDays: 7, status: 'stale', ageHours };
    }
    const normalized = ensureArray(payload.deals).map((deal) => (
      normalizeDealWithGraphEvidence(deal, 'firecrawl4-review', options.graphEvidence || new Map())
    ));
    return {
      ...prepareKey4ReviewDeals(normalized, { maxAgeDays: 7 }),
      status: 'loaded',
      ageHours,
    };
  } catch (error) {
    return {
      deals: [],
      eligible: 0,
      discarded: 0,
      maxAgeDays: 7,
      status: 'invalid',
      error: cleanText(error?.message),
    };
  }
}

function viennaDayKey(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Vienna',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

function prepareSocialFoodReviewDeals(deals, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const maxAgeDays = boundedInteger(options.maxAgeDays, 7, 1, 7);
  const eligible = [];
  const rejectionCounts = {};
  const reject = (reason) => {
    rejectionCounts[reason] = (rejectionCounts[reason] || 0) + 1;
  };

  for (const deal of ensureArray(deals)) {
    const audit = ensureObject(deal?.evidence?.socialFoodAudit);
    const postKey = dealPostKey(deal);
    const graphOriginal = options.graphEvidence instanceof Map
      ? options.graphEvidence.get(canonicalInstagramPostKey(deal.url)) : null;
    const cityTagOnly = audit.locationEvidenceKind === 'original-vienna-hashtag-city-only';
    const checkedCityTag = cityTagOnly ? socialFoodReviewGraphViennaHashtag(graphOriginal, deal, now) : '';
    const publishedAt = new Date(cleanText(deal?.sourcePublishedAt || deal?.pubDate));
    const ageDays = Number.isNaN(publishedAt.getTime())
      ? null
      : (now.getTime() - publishedAt.getTime()) / (24 * 60 * 60 * 1000);
    const reviewText = cleanText([
      deal?.title,
      deal?.description,
      deal?.promotionEvidence,
    ].filter(Boolean).join(' '), 8000);
    let reason = '';
    if (deal?.socialFoodReview !== true) reason = 'not-social-food-review';
    else if (isVorteilsclubDeal(deal)) reason = VORTEILSCLUB_REJECTION;
    else if (locationConflictReason(deal) || socialFoodReviewGraphViennaExcluded(graphOriginal, deal, now)) reason = 'outside-vienna';
    else if (!isSocialPostKey(postKey)) reason = 'not-direct-social-post';
    else if (ageDays === null) reason = 'missing-post-date';
    else if (ageDays < -0.05) reason = 'future-post-date';
    else if (ageDays > maxAgeDays) reason = 'stale-post';
    else if (Number(audit.foodDrinkScore || 0) <= 0) reason = 'missing-food-signal';
    else if (audit.dealSignal !== true) reason = 'missing-deal-signal';
    else if (audit.viennaSignal !== true) reason = 'missing-vienna-signal';
    else if (cityTagOnly && (!checkedCityTag || checkedCityTag !== audit.originalViennaHashtag)) reason = 'untrusted-vienna-signal';
    else if (audit.ownAccount === true || isFreeFinderSocialAccount(deal?.ownerUsername)) reason = 'freefinder-self-post';
    else if (audit.unsafeContent === true || isUnsafeSocialFoodReviewContent(reviewText)) reason = 'unsafe-review-content';
    else if (audit.contentViennaSignal !== true
      && audit.explicitViennaSignal !== true
      && audit.verifiedViennaSignal !== true
      && !checkedCityTag
      && !hasTrustedSocialFoodViennaSignal(reviewText)) reason = 'untrusted-vienna-signal';
    else if (audit.expiredOfferWindow === true || isExpiredSocialFoodReviewContent(
      reviewText,
      publishedAt,
      now,
      deal?.validUntil || deal?.expires,
    )) reason = 'expired-offer';
    else if (audit.hardRejection === true || isHardSocialRejection(deal?.socialFoodReviewReason)) reason = 'hard-rejection';
    else if (automaticOfferBlocked(deal)) reason = automaticSlackOfferAssessment(deal).reason;
    if (reason) {
      reject(reason);
      continue;
    }
    eligible.push({
      ...deal,
      socialFoodReview: true,
      socialFoodReviewPostAgeDays: Number(ageDays.toFixed(2)),
    });
  }

  return {
    deals: eligible.sort(compareSlackDeals),
    eligible: eligible.length,
    discarded: ensureArray(deals).length - eligible.length,
    rejectionCounts,
    maxAgeDays,
  };
}

function loadSocialFoodReviewArtifact(options = {}) {
  if (!fs.existsSync(SOCIAL_FOOD_REVIEW_PATH)) {
    return { deals: [], eligible: 0, discarded: 0, status: 'missing', rejectionCounts: {} };
  }
  try {
    const payload = ensureObject(JSON.parse(fs.readFileSync(SOCIAL_FOOD_REVIEW_PATH, 'utf8')));
    const generatedAt = new Date(cleanText(payload.generatedAt));
    const now = options.now instanceof Date ? options.now : new Date();
    const ageHours = Number.isNaN(generatedAt.getTime())
      ? Number.POSITIVE_INFINITY
      : Math.max(0, (now.getTime() - generatedAt.getTime()) / (60 * 60 * 1000));
    if (ageHours > SOCIAL_FOOD_REVIEW_ARTIFACT_MAX_AGE_HOURS) {
      return { deals: [], eligible: 0, discarded: 0, status: 'stale', ageHours, rejectionCounts: {} };
    }
    const normalized = ensureArray(payload.deals).map((deal) => (
      normalizeDealWithGraphEvidence(deal, 'social-food-review', options.graphEvidence || new Map())
    ));
    return {
      ...prepareSocialFoodReviewDeals(normalized, {
        now,
        graphEvidence: options.graphEvidence,
        maxAgeDays: Math.min(7, Number(payload?.policy?.maxPostAgeDays || 7)),
      }),
      status: 'loaded',
      ageHours,
    };
  } catch (error) {
    return {
      deals: [],
      eligible: 0,
      discarded: 0,
      status: 'invalid',
      error: cleanText(error?.message),
      rejectionCounts: {},
    };
  }
}

function normalizeSocialFoodReviewState(value = {}, now = new Date()) {
  const day = viennaDayKey(now);
  if (cleanText(value?.day) !== day) return { version: 1, day, posted: [] };
  const posted = ensureArray(value?.posted)
    .filter((entry) => entry && typeof entry === 'object' && cleanText(entry.key))
    .map((entry) => ({
      key: cleanText(entry.key, 300),
      slackTs: cleanText(entry.slackTs, 80),
      postedAt: toIsoDate(entry.postedAt),
    }));
  return { version: 1, day, posted };
}

function loadSocialFoodReviewState(now = new Date()) {
  try {
    return normalizeSocialFoodReviewState(
      JSON.parse(fs.readFileSync(SOCIAL_FOOD_REVIEW_STATE_PATH, 'utf8')),
      now,
    );
  } catch {
    return normalizeSocialFoodReviewState({}, now);
  }
}

function writeSocialFoodReviewState(state) {
  const normalized = normalizeSocialFoodReviewState(state);
  const temporary = `${SOCIAL_FOOD_REVIEW_STATE_PATH}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(temporary, `${JSON.stringify(normalized, null, 2)}\n`);
  fs.renameSync(temporary, SOCIAL_FOOD_REVIEW_STATE_PATH);
  return normalized;
}

function selectSocialFoodReviewDeals(deals, state, options = {}) {
  const maxPerDay = options.sendAll === true ? null : boundedInteger(options.maxPerDay, 16, 1, 30);
  const normalizedState = normalizeSocialFoodReviewState(state, options.now || new Date());
  const postedKeys = new Set(normalizedState.posted.map((entry) => entry.key));
  const remaining = maxPerDay === null ? ensureArray(deals).length : Math.max(0, maxPerDay - normalizedState.posted.length);
  const selected = ensureArray(deals)
    .filter((deal) => {
      const key = dealPostKey(deal) || cleanText(deal?.socialFoodAuditKey) || cleanText(deal?.id);
      return key && !postedKeys.has(key);
    })
    .sort((a,b) => foodReviewPriority(b) - foodReviewPriority(a) || compareSlackDeals(a,b))
    .slice(0, remaining);
  return {
    deals: selected,
    remainingBeforeSelection: remaining,
    maxPerDay,
    state: normalizedState,
  };
}

function recordSocialFoodReviewPost(state, deal, at = new Date()) {
  const normalized = normalizeSocialFoodReviewState(state, at);
  const key = dealPostKey(deal) || cleanText(deal?.socialFoodAuditKey) || cleanText(deal?.id);
  if (!key || normalized.posted.some((entry) => entry.key === key)) return normalized;
  normalized.posted.push({
    key,
    slackTs: cleanText(deal?.slackTs),
    postedAt: at.toISOString(),
  });
  return normalized;
}

function loadPendingQueue(graphEvidence = new Map()) {
  try {
    if (!fs.existsSync(PENDING_ALL_PATH)) {
      if (process.env.COMMUNITY_QUEUE_PATH) throw new Error('missing-private-queue');
      return [];
    }
    const parsed = JSON.parse(fs.readFileSync(PENDING_ALL_PATH, 'utf-8'));
    if (process.env.COMMUNITY_QUEUE_PATH && !Array.isArray(parsed.deals)) throw new Error('invalid-private-queue');
    const deals = ensureArray(parsed.deals);
    return deals.map((deal) => isCommunitySubmission(deal)
      ? normalizePrivateCommunityIntake(deal, 'community', graphEvidence)
      : normalizeDealWithGraphEvidence(deal, cleanText(deal.source) || 'queue', graphEvidence));
  } catch (error) {
    if (process.env.COMMUNITY_QUEUE_PATH) throw new Error('Private Community delivery receipts are unavailable; retry without resending');
    return [];
  }
}

function loadLiveDeals(filePath = LIVE_DEALS_PATH) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Live-Feed für Duplikatprüfung fehlt: ${path.relative(ROOT, filePath)}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch (error) {
    throw new Error(`Live-Feed für Duplikatprüfung ist ungültig: ${error.message}`);
  }

  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed?.deals)) return parsed.deals;
  throw new Error(`Live-Feed für Duplikatprüfung enthält kein deals-Array: ${path.relative(ROOT, filePath)}`);
}

function formatDate(value) {
  if (!value) return 'k.A.';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  // Calendar fields are civil days. Midnight UTC would move them to the
  // previous day on a worker west of UTC.
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value))
    return d.toLocaleDateString('de-AT', { timeZone: 'Europe/Vienna' });
  return d.toLocaleDateString('de-AT');
}

function formatValidationDetails(deal) {
  const validity = ensureObject(deal.validity);
  if (!validity.status) return '';

  const icon = validity.status === 'ok'
    ? '✅'
    : (validity.status === 'warning' ? '⚠️' : '🚫');
  const lines = [`🧪 Prüfstatus: ${icon} ${validity.status}`];

  if (validity.sourceDate) {
    lines.push(`🗓️ Quell-/Post-Datum: ${formatDate(validity.sourceDate)} (${validity.sourceDateSource || 'k.A.'})`);
  }
  if (validity.expiryDate) {
    lines.push(`⏳ Gefundene Gültigkeit: ${formatDate(validity.expiryDate)} (${validity.expirySource || 'k.A.'})`);
  }

  const reasons = ensureArray(validity.reasons).filter(Boolean);
  if (reasons.length > 0) {
    lines.push(`🚫 Automatisch blockiert: ${reasons.slice(0, 3).join('; ')}`);
  }

  const warnings = ensureArray(validity.warnings).filter(Boolean);
  if (warnings.length > 0) {
    lines.push(`⚠️ Hinweise: ${warnings.slice(0, 2).join('; ')}`);
  }

  return `\n${lines.join('\n')}`;
}

function formatReasonCategoryCounts(counts) {
  const entries = Object.entries(ensureObject(counts))
    .filter(([, count]) => Number(count) > 0)
    .sort((left, right) => Number(right[1]) - Number(left[1]));
  if (entries.length === 0) return '';
  return entries.map(([reason, count]) => `${count} ${reason}`).join(' | ');
}

function slackTextPrefix(text, limit) {
  return Array.from(String(text).toWellFormed()).slice(0, limit).join('');
}

function photoApprovalNotice(deal) {
  const automatic = process.env.FREEFINDER_AUTOMATIC_DEAL_PHOTOS === '1';
  const followup = automatic ? AUTOMATIC_PHOTO_NOTICE : 'Foto folgt vor der Veröffentlichung zur separaten Freigabe.';
  if (isNewCommunityTextIntake(deal)) return '📷 ' + followup;
  // Editorial updates to an already posted text card must not claim there is
  // an attached photo. This changes messaging only, never posting eligibility.
  if (automatic && !deal.pendingDealImage && !deal.approvedDealImage && !deal.photoUrl
    && isCommunitySubmission(deal)) return '📷 ' + followup;
  if (isNewProductTextReview(deal) || automatic && deal.imagePreparationState === 'product-image-missing'
    && !deal.pendingDealImage && !deal.approvedDealImage && !deal.photoUrl) {
    const guidance = automatic
      ? 'Bitte Produkt und Variante vor der Freigabe mit der Originalquelle abgleichen.'
      : missingPhotoGuidance(deal);
    return `📷 ${MISSING_PRODUCT_PHOTO_NOTICE} ${followup} ${guidance}`;
  }
  return '📷 Bildfreigabe: Genau dieses Foto erscheint in der App.';
}

function buildSlackMessage(deal, index, mapContext = loadDealMapReviewContext(), liveDeals, crossSource) {
  const validity = ensureObject(deal.validity);
  const question = isCommunitySubmission(deal) ? '' : automaticSlackOfferAssessment(deal).question;
  const source = deal.metaGraphCaption || deal.caption;
  const clockMismatch = originalDailyClockMismatch(deal);
  const sourceProduct = bogoTitleMismatch(deal.title, source);
  const unspecifiedProduct = source && deal.type === 'bogo' && /\b1\s*\+\s*1\b/u.test(source)
    && /^1\s*\+\s*1(?:[ -][\p{L}]+)? bei /iu.test(deal.title) && !explicitBogoProduct(source);
  const campaign = !isCommunitySubmission(deal) && merchantInstructionCampaign(deal);
  const similar = campaign && (liveDeals || loadLiveDeals()).find(other => other.id !== deal.id
    && other.ownerUsername === deal.ownerUsername && merchantInstructionCampaign(other)?.review === campaign.review);
  // A queued draft can predate bundle recognition. Render the quoted price
  // without rewriting the draft bound to its delivery receipt or a human edit.
  const graphPrice = !isCommunitySubmission(deal) && !deal.editedInSlack && !deal.pipelineLifecycle?.manualDecision
    && deal.type === 'rabatt' && graphFoodPriceOffer(deal);
  const priceTip = graphPrice?.kind === 'bundle' && graphPrice;
  const conditions = materialOfferConditions(deal);
  const quotedLunch = graphPrice?.kind === 'comparison' && !conditions.includes(graphPrice.evidence);
  const uncertainYear = priceTip?.yearConflict;
  const displayedType = deal.offerKind === 'low-price' || priceTip ? 'Preis-Tipp (kein Rabatt behauptet)' : deal.type;
  const displayedOfferDate = validity.status ? validity.sourceDate : deal.pubDate;
  const displayedStart = deal.validFrom || (deal.expiryKind === 'single' ? deal.validOn : '');
  const displayedExpiry = validity.expiryDate || deal.validUntil || deal.validOn || deal.expires;
  const internalExpiry = /ttl|fallback/i.test([deal.expiryKind, deal.expirySource, deal.expiresSource].join(' '));
  const literal = deal.expiresOriginal || deal.expiryDisplayText;
  const showSourcePeriod = !internalExpiry && matchingTimedOfferPeriod(literal, displayedStart, displayedExpiry);
  const link = deal.url ? `<${deal.url}|Zum Angebot>` : isCommunitySubmission(deal) ? 'Kein Link angegeben (optional)' : '⚠️ FEHLT';
  const description = String(deal.description || '');
  const desc = description ? `\n📝 ${slackTextPrefix(description, 6000)}${Array.from(description).length > 6000 ? '\n⚠️ Text gekürzt: vollständige Bedingungen in der Quelle prüfen.' : ''}` : '';
  const missingNote = Array.isArray(deal.missingFields) && deal.missingFields.length > 0
    ? `\n⚠️ FEHLT: ${deal.missingFields.join(', ')}`
    : '';
  const validationDetails = formatValidationDetails(uncertainYear ? {...deal, validity:{...validity, expiryDate:''}} : deal);
  const editorial = deal.cardEditorial;
  const editorialNote = editorial ? [
    '\n✍️ Textentwurf: manuell prüfen, keine bestätigte Gültigkeit',
    editorial.suggestions?.where ? `Wo (Beleg): ${slackTextPrefix(editorial.suggestions.where, 500)}` : '',
    editorial.suggestions?.when ? `Wann (Beleg): ${slackTextPrefix(editorial.suggestions.when, 500)}` : '',
    editorial.suggestions?.conditions ? `Bedingungen (Beleg): ${slackTextPrefix(editorial.suggestions.conditions, 1800)}` : '',
    ...(editorial.warnings || []).map(warning => `⚠️ ${warning}`),
  ].filter(Boolean).join('\n') : '';
  return [
    `*${index}. ${priceTip?.title || deal.title}*`,
    ...(similar ? [`⚠️ Mögliche Wiederholung von ${cleanText(similar.id)}. Der andere Originalpost nennt dieselben Einlösebedingungen, Zeiten und denselben Standort. Unterschiede vor der Freigabe prüfen.`] : []),
    ...(unspecifiedProduct ? ['⚠️ Das Produkt der 1+1-Aktion ist im Quelltext nicht eindeutig zugeordnet. Bitte am Original prüfen.'] : []),
    ...(clockMismatch ? [`⚠️ ${clockMismatch}`] : []),
    ...(sourceProduct ? [`⚠️ Titel prüfen. Die Quelle nennt ein 1+1-Angebot für ${sourceProduct}.`] : []),
    ...(quotedLunch ? [`*Mittagsangebot laut Original:* ${graphPrice.evidence}`] : []),
    ...(conditions ? [`*Wichtige Bedingungen:* ${slackTextPrefix(conditions, 900)}`] : []),
    `🏷️ Marke/Restaurant: ${deal.brand || 'k.A.'}`,
    `📍 Ort: ${deal.address || deal.distance || 'k.A.'}`,
    isCommunitySubmission(deal)
      ? `📨 Eingereicht: ${formatDate(deal.submittedAt || deal.pubDate)} (kein Aktionsdatum)`
      : `📅 Quellendatum: ${formatDate(displayedOfferDate)}`,
    ...(showSourcePeriod || (isCommunitySubmission(deal) && deal.expiresOriginal)
      ? [`🗓️ Gültigkeit laut Text: ${literal}`] : []),
    ...(!uncertainYear && displayedStart ? [`🚀 Startet am: ${formatDate(displayedStart)}`] : []),
    uncertainYear ? '⚠️ Aktionsjahr unklar. Bitte den Zeitraum im Original prüfen.'
      : `⏳ Gültig bis: ${!internalExpiry && displayedExpiry ? formatDate(displayedExpiry) : 'k.A.'}`,
    ...(internalExpiry ? [`⚠️ Interne Prüffrist: ${formatDate(displayedExpiry)} (kein Angebotsende)`] : []),
    `🧭 Kategorie: ${deal.category} | Typ: ${displayedType}`,
    `🧩 Ursprung intern: ${deal.originSource || deal.source || 'k.A.'}`,
    `🔗 Direktlink: ${link}`,
    ...(crossSource ? [`🔎 Dieselbe Aktion wurde in ${crossSource.count} Quellenmeldungen gefunden (${crossSource.hosts.join(', ')}). Maßgeblich ist der verlinkte Originalbeleg.`] : []),
    `🆔 Deal-ID: ${deal.id}`,
    ...(deal.imageApprovalRequired ? [photoApprovalNotice(deal)] : []),
    validationDetails,
    editorialNote,
    missingNote,
    desc,
    reviewDealMap(deal, mapContext).text,
    sourceQualitySlackText(deal),
    `✏️ Bearbeiten: \`edit ${index} titel: Neuer Titel | datum: TT.MM.JJJJ | ablauf: TT.MM.JJJJ | ort: Adresse | link: https://... | quelle: Quelle\``,
    ...(question ? ['*Vor der Freigabe prüfen*', question] : []),
    '_Mit ✅ freigeben_',
  ].join('\n');
}

function buildFirecrawlReviewMessage(deal, index, mapContext) {
  return '*Prüfkandidat – Angaben noch unvollständig, nicht live*\n' + buildSlackMessage(deal, index, mapContext).replace(
    '_Mit ✅ freigeben_',
    '_Review: Link prüfen. Wenn der Deal aktuell ist, Datum/Ablauf/Ort mit `edit` belegen und erst danach ✅ setzen._',
  );
}

function buildPendingDealMessage(deal, index, mapContext, campaign) {
  if (isCommunitySubmission(deal) && isVorteilsclubDeal(deal)) {
    const escaped = value => String(value || '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return ['*COMMUNITY-EINSENDUNG*','*Gesperrt für die Veröffentlichung*',
      'Das eingereichte Angebot betrifft den ausgeschlossenen Vorteilsclub der Stadt Wien.',
      'Nur zur menschlichen Prüfung. Eine Reaktion kann die Sperre nicht aufheben.',
      escaped(slackTextPrefix([deal.brand, deal.title, deal.description].filter(Boolean).join(' – '), 1600)),
      'Deal-ID: ' + deal.id].join('\n');
  }
  const note=previewScopeNote(deal.pendingDealImage);
  return (isCommunitySubmission(deal)
    ? (communityApprovalVersionMatches(deal) ? '*COMMUNITY-EINSENDUNG*\n*Status: Freigabebereit – Angebot und Bild einmal bestätigen*\n' : '*COMMUNITY-EINSENDUNG*\n*Status: Neu – manuell prüfen*\n') : '')
    + buildSlackMessage(deal, index, mapContext, undefined, campaign) + (note ? '\n'+note : '');
}

function pendingDealGroups(deals) {
  return [
    { deals: deals.filter(isCommunitySubmission), label: 'Community-Einsendungen', kind: 'community' },
    { deals: deals.filter(deal => !isCommunitySubmission(deal)), label: '', kind: '' },
  ].filter(group => group.deals.length);
}

function buildSocialFoodReviewMessage(deal, index, mapContext) {
  const note = automaticSlackOfferAssessment(deal).question ? '' : '*'+foodReviewQuestion(deal)+'*\n';
  return buildSlackMessage(deal, index, mapContext).replace(
    '_Mit ✅ freigeben_',
    note+'_Food-Review: Originalpost prüfen, bei Bedarf mit `edit` korrigieren, dann ✅ freigeben oder mit ❌ als unpassend markieren._',
  );
}

function markDealSlackSent(deal, slackTs, slackThreadTs, at = new Date()) {
  const sent = advanceDealLifecycle({
    ...deal,
    slackTs,
    slackThreadTs,
  }, 'slack-sent', { at });
  Object.assign(deal, sent);
  markDealImagePreviewSent(deal,slackTs,at);
  return deal;
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function isNewCommunityTextIntake(deal) {
  if (!isCommunitySubmission(deal) || communityHasHumanDecision(deal) || communityApprovalVersionMatches(deal)) return false;
  const lifecycle = deal.pipelineLifecycle;
  return !deal.slackTs && !deal.slackThreadTs && !deal.slackSentAt
    && !lifecycle?.slackSentAt && !lifecycle?.manualDecisionAt && !lifecycle?.manualDecisionUser
    && !['slack-sent', 'manually-approved', 'manually-rejected', 'published'].includes(lifecycle?.stage)
    && !deal.pendingDealImage?.slackMessageTs && !deal.pendingDealImage?.sentAt
    && deal.approvedDealImage?.status !== 'locked';
}

function prepareCommunityTextIntake(deal) {
  if (!isNewCommunityTextIntake(deal)) return null;
  // Intake asks a person to review the submitted facts. It must not wait for
  // image generation, or display an unapproved cached image as review evidence.
  const {pendingDealImage, approvedDealImage, generatedDealImage, imageApprovalContextHash,
    imagePreparationState, photoUrl, ...textIntake} = deal;
  // A text decision alone is insufficient for publication. The approval
  // worker still needs a valid photo receipt before it can publish the deal.
  return {...textIntake, imageApprovalRequired: true};
}

function isNewProductTextReview(deal) {
  if (!deal?.id || !deal.title || !deal.category || deal.imageApprovalRequired !== true
    || deal.imagePreparationState !== 'product-image-missing' || communityHasHumanDecision(deal)
    || ![4,7,9,NO_MATCHING_PREVIEW_VERSION].includes(previewSelectionVersion(deal))
    || dealImageAssetKeyForSelection(deal,{catalogVersion:2,selectionVersion:previewSelectionVersion(deal)}) !== '') return false;
  const lifecycle=deal.pipelineLifecycle;
  return !deal.slackTs && !deal.slackThreadTs && !deal.slackSentAt && !deal.publishedAt
    && !lifecycle?.slackSentAt && !lifecycle?.publishedAt && !lifecycle?.manualDecisionAt && !lifecycle?.manualDecisionUser
    && !['slack-sent','manually-approved','manually-rejected','published'].includes(lifecycle?.stage)
    && !deal.pendingDealImage && !deal.approvedDealImage && !deal.generatedDealImage && !deal.photoUrl
    && !deal.imageApprovalContextHash;
}

function pendingEditBlocks(text, deal) {
  text = String(text).toWellFormed();
  const dealId = text.match(/Deal-ID:\s*([^\s]+)/)?.[1];
  const secret = process.env.DEAL_REMOVE_LINK_SECRET;
  const mapNotes = text.split('\n').filter(line => line.startsWith('INTERN Karte:'));
  const body = mapNotes.length ? text.split('\n').filter(line => !line.startsWith('INTERN Karte:')).join('\n') : text;
  const blocks = [
    ...(body.match(/[\s\S]{1,2900}/gu) || []).map(part => ({ type: 'section', text: { type: 'mrkdwn', text: part } })),
    ...mapNotes.map(note => ({ type: 'context', elements: [{ type: 'mrkdwn', text: note }] })),
  ];
  const image = isNewCommunityTextIntake(deal) ? null : dealImagePreviewBlock(deal);
  if (image) blocks.push(image);
  if (dealId && secret) {
    const signed = Buffer.from(JSON.stringify({ dealId, scope: 'pending-edit' })).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(signed).digest('hex');
    return [
      ...blocks,
      { type: 'actions', elements: [{ type: 'button', action_id: 'freefinder_edit_pending',
        text: { type: 'plain_text', text: 'Bearbeiten' },
        url: `https://freefinder-referrals.freefinder-stefan.workers.dev/api/deals/admin/pending-edit?payload=${signed}&sig=${sig}` }] },
    ];
  }
  return mapNotes.length || image ? blocks : undefined;
}

function pendingSlackPayload(text, threadTs = null, deal, kind = '') {
  text = String(text).toWellFormed();
  const community = kind === 'community' || isCommunitySubmission(deal);
  const body = community ? text.replace(/^\*COMMUNITY-EINSENDUNG\*\n/, '') : text;
  const blockedSubmission = community && isVorteilsclubDeal(deal);
  const blocks = blockedSubmission ? [{type:'section',text:{type:'plain_text',text:body}}] : pendingEditBlocks(body, deal);
  const payload = { channel: SLACK_CHANNEL_ID, text };
  if (isNewProductTextReview(deal)) {
    payload.unfurl_links = false;
    payload.unfurl_media = false;
  }
  if (isNewCommunityTextIntake(deal) || communityApprovalVersionMatches(deal)) {
    payload.unfurl_links = false;
    payload.unfurl_media = false;
    const identity = crypto.createHash('sha256').update(`community-initial:${deal.submissionId}${deal.communitySingleApproval ? ':'+deal.communitySingleApproval.version : ''}`).digest('hex');
    payload.client_msg_id = `${identity.slice(0, 8)}-${identity.slice(8, 12)}-5${identity.slice(13, 16)}-a${identity.slice(17, 20)}-${identity.slice(20, 32)}`;
  }
  if (community) {
    payload.attachments = [{ color: '#EAB308', fallback: text, blocks: [
      { type: 'header', text: { type: 'plain_text', text: /Deal-ID:/.test(text) ? 'COMMUNITY-EINSENDUNG' : 'COMMUNITY-EINSENDUNGEN' } },
      ...(blocks || (body.match(/[\s\S]{1,2900}/gu) || []).map(part => ({ type: 'section', text: { type: 'mrkdwn', text: part } }))),
    ] }];
  } else if (blocks) payload.blocks = blocks;
  if (threadTs) payload.thread_ts = threadTs;
  return payload;
}

// The voucher collector repeats the title after the shop logo. Live copy
// cleanup removes that repetition and spaces monetary units, which would
// invalidate a generated image bound to the earlier text. Present the dated
// source copy before the very first review. Never migrate an existing job.
function freshVoucherPreview(d, now, alreadyKnown) {
  const c=d.evidence?.couponOfferPeriod;
  if (!c || d.source!=='Gutscheine.at' || d.originSource!=='Gutscheine.at' || d.category!=='shopping'
    || !automaticPhotosEnabled() || !/^gs-\d+$/.test(d.id) || d.id!=='gs-'+d.voucherId || !voucherOfferKey(d)
    || c.voucherId!==d.voucherId || c.brand!==d.brand || c.offerUrl!==d.url || c.title!==d.title
    || !/^https:\/\/www\.gutscheine\.at\/(?:neue|beste|exklusive)-gutscheine$/.test(c.sourceUrl)
    || !d.logo || !d.brand || d.description!==d.logo+' '+d.brand+': '+d.title
    || !/\d[€%](?: |$)/.test(d.title) || publicationTitleIssue(d)
    || d.approvalBlock || d.prePublicationTitleEdit || d.cardEditorial || d.imageApprovalRequired
    || d.imagePreparationState || d.pendingDealImage || d.approvedDealImage || d.generatedDealImage
    || d.photoUrl || d.imageApprovalContextHash || d.slackTs || d.slackThreadTs || d.slackSentAt
    || d.lastSlackEditTs || d.publishedAt || d.pipelineLifecycle?.slackSentAt || d.pipelineLifecycle?.manualDecisionAt
    || d.pipelineLifecycle?.manualDecisionUser || ['slack-sent','manually-approved','manually-rejected','published'].includes(d.pipelineLifecycle?.stage)
    || communityHasHumanDecision(d) || isCommunitySubmission(d) || d.submissionId || d.isBusiness || d.campaignId
    || d.queueValidationBlocked || d.validity?.status && !['ok','warning'].includes(d.validity.status)
    || d.validOn || d.validFrom || d.expiryKind && d.expiryKind!=='end' || catalogKey(d)) return d;
  const end=/^Gültig bis: (\d{2})\.(\d{2})\.(20\d{2})$/.exec(c.quote);
  if (!end || !(Date.parse(c.capturedAt)<=+now)) return d;
  const literal=end.slice(1).join('.');
  const day=end[3]+'-'+end[2]+'-'+end[1], date=new Date(day+'T00:00:00Z');
  if (!Number.isFinite(+date) || date.toISOString().slice(0,10)!==day || day<viennaDayKey(now)
    || d.expiresOriginal!=='Bis '+literal || d.expires!==day || d.validUntil && d.validUntil!==day || alreadyKnown(d.id)) return d;
  const title=d.title.replace(/(\d)([€%])(?= |$)/g,'$1 $2');
  const draft={...d,title,description:'Gültig bis '+literal+' laut Gutscheine.at.',
    prePublicationTitleEdit:{version:1,method:'voucher-preview-spacing',originalTitle:d.title,title}};
  if (publicationTitleIssue(draft) || voucherOfferKey(draft)!==voucherOfferKey(d) || catalogKey(draft)
    || [d,draft].some(row=>automaticSlackOfferAssessment(row).status!=='pass')) return d;
  const approved=preparePublicationTitle(draft,{approval:true});
  const normalized=normalizeDealRecord(approved);
  const hash=generatedPhotoInputHash(draft);
  return [approved,normalized,normalizeDealRecord(normalized)].every(row=>generatedPhotoInputHash(row)===hash) ? draft : d;
}

export async function prepareSlackImageDeals(deals, {
  root = ROOT, now = new Date(), checkPreview, photoMenus, knownIds = new Set(),
  editCard = async deal => deal, prepareImage = prepareDealImagePreview,
} = {}) {
  const ready = [], deferred = [];
  let photoOwners;
  const alreadyKnown=id=>{
    if (knownIds.has(id)) return true;
    try {
      photoOwners ??= new Set(Object.values(loadPhotoRows(root)).map(row=>row?.dealHash));
      return photoOwners.has(photoDigest(id)) || [...photoOwners].some(v=>typeof v!=='string' || !/^[a-f0-9]{64}$/.test(v));
    } catch { return true; }
  };
  for (const candidate of deals) {
    const textIntake = prepareCommunityTextIntake(candidate);
    if (textIntake) {
      ready.push(textIntake);
      continue;
    }
    const reviewed = await editCard(candidate);
    let edited = reviewed;
    if (reviewed===candidate && reviewed?.source==='Gutscheine.at') {
      try { edited=freshVoucherPreview(reviewed,now,alreadyKnown); }
      catch { /* Optional display cleanup must not replace a malformed offer. */ }
    }
    const menu = photoMenus?.get(edited.url);
    const productProof = menu && !isCommunitySubmission(edited) && !edited.photoUrl && !edited.pendingDealImage
      ? menuPhotoProduct(edited,menu,new Date()) : null;
    const deal = await prepareImage(edited, { root, now, checkPreview, ...(productProof ? {productProof} : {}) });
    if (deal.imageApprovalRequired && !isNewProductTextReview(deal) && !dealImagePreviewBlock(deal, { enabled: true, now })) deferred.push(deal);
    else ready.push(deal);
  }
  return { ready, deferred };
}

async function postSlackMessage(text, threadTs = null, attempt = 0, deal, kind = '') {
  if (deal && !isCommunitySubmission(deal) && automaticOfferBlocked(deal)) return null;
  text = String(text).toWellFormed();
  deal = prepareCommunityTextIntake(deal) || deal;
  if (deal?.imageApprovalRequired && !isNewCommunityTextIntake(deal) && !isNewProductTextReview(deal) && !dealImagePreviewBlock(deal)) {
    console.log('Deal image is not ready for Slack approval; delivery deferred');
    return null;
  }
  kind = kind || (isCommunitySubmission(deal) ? 'community' : '');
  const payload = pendingSlackPayload(text, threadTs, deal, kind);

  const response = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${SLACK_BOT_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const data = await response.json();
  if (data.ok) return data.ts;
  if (!deal?.imageApprovalRequired && dealImagePreviewBlock(deal) && ['invalid_blocks','invalid_arguments','invalid_attachments','invalid_url','url_not_allowed'].includes(data.error)) {
    delete deal.pendingDealImage;
    return postSlackMessage(text,threadTs,attempt,undefined,kind);
  }

  if (data.error === 'ratelimited' && attempt < 5) {
    const retryMs = Math.max(1000, Number(response.headers.get('retry-after') || data.retry_after || 2) * 1000);
    console.log(`  ⏳ Rate limited, waiting ${retryMs}ms...`);
    await sleep(retryMs);
    return postSlackMessage(text, threadTs, attempt + 1, deal, kind);
  }

  console.log(`❌ Slack post failed: ${data.error || 'unknown_error'}`);
  return null;
}

function deliverySummary(label, sent, total) {
  const instruction = process.env.FREEFINDER_AUTOMATIC_DEAL_PHOTOS === '1'
    ? 'Deals stehen in diesem Thread. Bei Bedarf bearbeiten, dann pro Deal einmal mit ✅ freigeben.\n'
    : 'Deals stehen in diesem Thread. Bearbeiten und danach separat mit ✅ freigeben.\n';
  return `*FreeFinder Wien${label ? ` – ${label}` : ''}* — ${sent} von ${total} Deal-Nachrichten gesendet\n`
    + (sent ? instruction : 'Noch keine Deal-Nachricht zugestellt.\n')
    + (sent < total ? `${total - sent} Nachricht(en) konnten nicht zugestellt werden; sie bleiben fuer einen erneuten Versand vorgemerkt.` : 'Versand abgeschlossen.');
}

async function updateDeliverySummary(ts, label, sent, total, attempt = 0, kind = '') {
  const response = await fetch('https://slack.com/api/chat.update', {
    method: 'POST', headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...pendingSlackPayload(deliverySummary(label, sent, total), null, undefined, kind), ts }),
  });
  const result = await response.json();
  if (result.error === 'ratelimited' && attempt < 5) {
    await sleep(Math.max(1000, Number(response.headers.get('retry-after') || 2) * 1000));
    return updateDeliverySummary(ts, label, sent, total, attempt + 1, kind);
  }
  if (!result.ok) throw new Error(`Slack delivery summary failed: ${result.error || response.status}`);
}

async function slackApi(url, attempt = 0, options = {}) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${SLACK_BOT_TOKEN}`,
    },
  });

  const retryAfterHeader = response.headers.get('retry-after');
  const data = await response.json();

  if (response.status === 429 || data.error === 'ratelimited') {
    if (attempt >= (options.rateLimitRetries ?? 5)) return { ok: false, error: 'ratelimited' };
    const retryMs = Math.max(1000, Number(retryAfterHeader || data.retry_after || 2) * 1000);
    console.log(`  ⏳ Rate limited, waiting ${retryMs}ms...`);
    await sleep(retryMs);
    return slackApi(url, attempt + 1, options);
  }

  return data;
}

async function findRecentDigestThreadTs(days = SEEN_DEAL_SUPPRESSION_DAYS, options = {}) {
  if (!Number.isFinite(days) || days <= 0) return [];
  const oldest = Math.floor(Math.max(Date.now() - days * 24 * 60 * 60 * 1000,
    Date.parse(options.oldest || '') || 0) / 1000);
  let cursor = '';
  const threadTs = [];

  while (true) {
    const query = new URLSearchParams({
      channel: SLACK_CHANNEL_ID,
      limit: '100',
      oldest: String(oldest),
    });
    if (cursor) query.set('cursor', cursor);

    const data = await slackApi(`https://slack.com/api/conversations.history?${query.toString()}`, 0, { rateLimitRetries: 0 });
    if (!data.ok) {
      throw new Error(`Slack history unavailable: ${data.error || 'unknown_error'}`);
    }

    for (const msg of ensureArray(data.messages)) {
      if (isDigestHeader(msg)) {
        const ts = cleanText(msg.ts);
        if (ts) threadTs.push(ts);
      }
    }

    cursor = cleanText(data.response_metadata?.next_cursor);
    if (data.has_more && !cursor) throw new Error('Slack history pagination incomplete');
    if (!cursor) break;
    await sleep(300);
  }

  return [...new Set(threadTs)];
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

    const data = await slackApi(`https://slack.com/api/conversations.replies?${query.toString()}`, 0, { rateLimitRetries: 0 });
    if (!data.ok) throw new Error(`Slack thread unavailable: ${data.error || 'unknown_error'}`);
    messages.push(...ensureArray(data.messages));

    cursor = cleanText(data.response_metadata?.next_cursor);
    if (data.has_more && !cursor) throw new Error('Slack thread pagination incomplete');
    if (!cursor) break;
    await sleep(300);
  }

  return messages;
}

async function untouchedEditorialThread(deal) {
  const query = new URLSearchParams({ channel: SLACK_CHANNEL_ID, ts: deal.slackThreadTs, limit: '100' });
  const result = await slackApi(`https://slack.com/api/conversations.replies?${query}`);
  // Partial reads, human replies and any reactions are deliberately ineligible.
  if (!result.ok || result.has_more || result.response_metadata?.next_cursor) return false;
  const messages = ensureArray(result.messages);
  if (!messages.length || messages.some(message => !message.bot_id || message.reactions?.length)) return false;
  const target = messages.find(message => message.ts === deal.slackTs);
  return Boolean(target?.text?.includes(`Deal-ID: ${deal.id}`) && target.text.includes(deal.title));
}

async function untouchedCommunityCard(deal, replacement) {
  const query = new URLSearchParams({ channel: SLACK_CHANNEL_ID, ts: deal.slackThreadTs, limit: '100' });
  const result = await slackApi(`https://slack.com/api/conversations.replies?${query}`);
  return untouchedCommunityThread(result, deal, replacement);
}

async function updateEditorialMessage(deal) {
  if (!isCommunitySubmission(deal) && ['exclude','hold'].includes(consumerOfferAssessment(deal).status)) return false;
  const build = deal.socialFoodReview ? buildSocialFoodReviewMessage
    : deal.firecrawlReview ? buildFirecrawlReviewMessage : buildSlackMessage;
  const text = isCommunitySubmission(deal) ? buildPendingDealMessage(deal, deal.order || 1) : build(deal, deal.order || 1);
  const response = await fetch('https://slack.com/api/chat.update', {
    method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...pendingSlackPayload(text, null, deal), ts: deal.slackTs }),
  });
  return response.ok && (await response.json()).ok === true;
}

function addSeenDealsFromThread(seenKeys, deals) {
  let added = 0;
  for (const deal of deals) {
    const key = dealPostKey(deal);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    added += 1;
  }
  return added;
}

function normalizeSeenPostCache(payload, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const maxAgeMinutes = boundedInteger(options.maxAgeMinutes, SLACK_SEEN_CACHE_MAX_AGE_MINUTES, 1, 60);
  const suppressionDays = boundedInteger(options.suppressionDays, SEEN_DEAL_SUPPRESSION_DAYS, 1, 30);
  const generatedAt = toIsoDate(payload?.generatedAt);
  const generatedMs = Date.parse(generatedAt || '');
  const ageMinutes = Number.isFinite(generatedMs)
    ? Math.max(0, (now.getTime() - generatedMs) / (60 * 1000))
    : Number.POSITIVE_INFINITY;
  const sameWindow = Number(payload?.suppressionDays || suppressionDays) === suppressionDays;
  const usable = sameWindow && ageMinutes <= suppressionDays * 24 * 60;
  const seenAtByKey = ensureObject(payload?.seenAtByKey);
  const keys = new Set((usable ? ensureArray(payload?.seenPostKeys) : [])
    .map((key) => cleanText(key))
    .filter((key) => key && key.length <= 1000)
    .filter((key) => {
      const seenAt = Date.parse(seenAtByKey[key] || generatedAt);
      return Number.isFinite(seenAt) && now.getTime() - seenAt <= suppressionDays * 86400000;
    })
    .slice(0, 5000));
  return {
    generatedAt,
    ageMinutes,
    fresh: usable && ageMinutes <= maxAgeMinutes,
    usable,
    keys,
    seenAtByKey,
    historyScannedAt: toIsoDate(payload?.historyScannedAt) || generatedAt,
    suppressionDays,
  };
}

function loadSeenPostCache(options = {}) {
  const cachePath = options.cachePath || SLACK_SEEN_CACHE_PATH;
  if (!fs.existsSync(cachePath)) return normalizeSeenPostCache({}, options);
  try {
    return normalizeSeenPostCache(JSON.parse(fs.readFileSync(cachePath, 'utf8')), options);
  } catch {
    return normalizeSeenPostCache({}, options);
  }
}

function writeSeenPostCache(seenKeys, options = {}) {
  const cachePath = options.cachePath || SLACK_SEEN_CACHE_PATH;
  const now = options.now instanceof Date ? options.now : new Date();
  const previous = loadSeenPostCache({ ...options, now });
  const payload = {
    version: 2,
    generatedAt: options.generatedAt || now.toISOString(),
    suppressionDays: boundedInteger(options.suppressionDays, SEEN_DEAL_SUPPRESSION_DAYS, 1, 30),
    totalKeys: seenKeys.size,
    seenPostKeys: [...seenKeys].sort(),
    seenAtByKey: Object.fromEntries([...seenKeys].map(key => [key,
      previous.seenAtByKey[key] || (previous.keys.has(key) ? previous.generatedAt : now.toISOString())])),
    historyScannedAt: options.historyScannedAt || previous.historyScannedAt || now.toISOString(),
  };
  const tempPath = `${cachePath}.tmp-${process.pid}`;
  fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2));
  fs.renameSync(tempPath, cachePath);
}

async function loadRecentlySeenPostKeys(options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const cache = loadSeenPostCache({ ...options, now });
  if (cache.fresh) {
    console.log(
      `👀 Seen filter cache: ${cache.keys.size} exakte Post-URLs `
      + `(${cache.ageMinutes.toFixed(1)} Minuten alt)`,
    );
    return cache.keys;
  }

  // Confirmed sends are checkpointed individually. Re-read only new headers,
  // with overlap to recover a send interrupted before its checkpoint committed.
  const oldest = cache.usable && cache.historyScannedAt
    ? new Date(Date.parse(cache.historyScannedAt) - 60 * 60000).toISOString() : '';
  const seenKeys = new Set(cache.keys);
  let threadTsList;
  try {
    threadTsList = await (options.listThreads || findRecentDigestThreadTs)(SEEN_DEAL_SUPPRESSION_DAYS, { oldest });
    for (const threadTs of threadTsList) {
      const messages = await (options.readThread || getThreadMessages)(threadTs);
      addSeenDealsFromThread(seenKeys, extractDealsFromThreadMessages(messages));
    }
  } catch (error) {
    // Do not advance the cursor after a failed or partial read.
    if (cache.usable) {
      if (seenKeys.size > cache.keys.size) {
        writeSeenPostCache(seenKeys, { ...options, now, generatedAt: cache.generatedAt,
          historyScannedAt: cache.historyScannedAt });
      }
      console.log(`Slack seen refresh deferred (${error.message}); retaining ${seenKeys.size} confirmed keys`);
      return seenKeys;
    }
    throw error;
  }

  console.log(
    `👀 Seen filter: ${seenKeys.size} exakte Post-URLs aus ${threadTsList.length} Slack-Digest(s) ` +
    `der letzten ${SEEN_DEAL_SUPPRESSION_DAYS} Tage (zugestellte Nachrichten, keine Reaktionsabfragen)`
  );
  writeSeenPostCache(seenKeys, { ...options, now, historyScannedAt: now.toISOString() });
  return seenKeys;
}

function incomingCentreKey(d) {
  const key=d?.originSource==='member-benefits-scraper' && d.evidence?.type==='official-centre-offer'
    && d.evidence.sourceUrl===d.url && westfieldOfferKey(d.url);
  return key && d.id==='benefit-centre-'+key ? key : '';
}

function filterRecentlySeenDeals(deals, seenKeys) {
  if (!seenKeys || seenKeys.size === 0) return { deals, removed: 0 };
  // Old messages (including Community) store exact URLs. Keep their 30-day
  // window and only compare language aliases for incoming centre candidates.
  const centres = new Set();
  if (deals.some(incomingCentreKey)) {
    for (const seen of seenKeys) {
      if (!String(seen).includes('westfield.com/')) continue;
      const key = westfieldHistoryKey(seen);
      if (key) centres.add(key);
    }
  }
  const filtered = deals.filter((deal) => {
    if (centres.has(incomingCentreKey(deal))) return false;
    const key = dealPostKey(deal);
    return !key || !seenKeys.has(key);
  });
  return { deals: filtered, removed: deals.length - filtered.length };
}

function isSocialPostKey(key) {
  return /^instagram:|^tiktok:/i.test(cleanText(key));
}

// A creator may post the same discount twice, tagging a local handle in
// one caption. Only fold that handle before the location marker when its
// base name is repeated in the prose. All benefits and exclusions must match.
function creatorCouponKey(deal) {
  if (deal.sourceAccountType !== 'creator' || deal.sourcePublishedAtSource !== 'instagram-graph-timestamp'
    || !canonicalInstagramPostKey(deal.url) || !/^[a-z0-9._]{1,30}$/i.test(deal.ownerUsername || '')
    || deal.metaGraphOcrText || deal.evidence?.mediaEvidence?.ocrText || deal.evidence?.mediaEvidence?.ai?.offerText
    || !/^meta-ig-\d+$/.test(deal.id)
    || deal.expiryKind !== 'review-ttl' || !Number.isFinite(Date.parse(deal.sourcePublishedAt))) return '';
  const caption = String(deal.caption || '').normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!/\b\d{1,2}\s*%\s*rabatt\b/iu.test(caption) || !/\b(?:rabatt)?code\s+[A-Za-z0-9]{5,24}\b/iu.test(caption)) return '';
  const alias = caption.match(/(?:^|\s)@?([a-z0-9]{5,40}?)(?:vienna|wien)?\s+📍(.+)$/iu);
  if (!alias || !alias[2].toLowerCase().includes(alias[1].toLowerCase())) return '';
  const canonical = caption.slice(0, alias.index) + ' ' + alias[1].toLowerCase() + ' 📍' + alias[2];
  return 'creator-coupon:' + crypto.createHash('sha256').update(JSON.stringify([
    deal.ownerUsername.toLowerCase(), new Date(deal.sourcePublishedAt).toISOString().slice(0, 10), canonical,
  ])).digest('hex');
}

function buildDealDuplicateKeys(deal) {
  const voucher = voucherOfferKey(deal);
  if (voucher) return [voucher];
  const keys = [];
  const exact = exactCampaignKey(deal);
  if (exact) keys.push(exact);
  const socialPostKey = canonicalSocialPostKey(deal.url);
  const postKey = socialPostKey || dealPostKey(deal);
  const titleKey = normalizeLooseText(deal.title);
  const sourceKey = normalizeLooseText(deal.source || deal.originSource);
  const idKey = cleanText(deal.id).toLowerCase();

  if (socialPostKey) {
    keys.push(`post:${postKey}`);
  }
  if (idKey) {
    keys.push(`deal-id:${idKey}`);
  }
  // Do not suppress differing originals just because a rewritten title,
  // merchant and venue match. Exact instructions with a different context
  // are shown to the reviewer alongside the already published offer.
  const campaign = merchantInstructionCampaign(deal);
  if (campaign) return [...keys, `merchant-campaign:${campaign.exact}`];
  const coupon = creatorCouponKey(deal);
  if (coupon) keys.push(coupon);
  const semanticOfferKey = semanticCrossPlatformOfferKey(deal);
  if (semanticOfferKey) keys.push(semanticOfferKey);
  const venueCampaign = semanticVenueCampaignKey(deal);
  if (venueCampaign) keys.push(venueCampaign);
  const incompleteTimeKey = semanticVenueTimeGapKey(deal);
  if (incompleteTimeKey) keys.push(incompleteTimeKey);
  const familyMealKey = officialFamilyMealCampaignKey(deal);
  if (familyMealKey) keys.push(familyMealKey);
  if (postKey && titleKey) {
    keys.push(`url-title:${postKey}|${titleKey}`);
  }
  if (sourceKey && idKey) {
    keys.push(`source-id:${sourceKey}|${idKey}`);
  }

  const crawlerSignal = normalizeLooseText([deal.source, deal.originSource].map(cleanText).join(' '));
  if (postKey && /\b(?:firecrawl|crawler)\b/.test(crawlerSignal)) {
    const offer = normalizeLooseText(`${deal.title || ''} ${deal.description || ''}`);
    if (/\bikea\b/i.test(deal.brand || '') && /\bhot\s*dog\b/.test(offer)) {
      keys.push(`crawler-ikea-hotdog:${postKey}`);
    }
    const brandKey = normalizeLooseText(deal.brand)
      .replace(/\b(?:wien|vienna|österreich|oesterreich|austria)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (brandKey) keys.push(`crawler-url-brand:${postKey}|${brandKey}`);
  }

  if (postKey && /\bgutscheine\s+at\b/.test(crawlerSignal)) {
    keys.push(`gutscheine-url:${postKey}`);
  }
  if (!officialFoodOfferKey(deal) && postKey && (/^power-/i.test(idKey) || /\bpower\s+scraper\b/.test(crawlerSignal))) {
    keys.push(`power-url:${postKey}`);
  }

  const variant=campaignTermsSuffix(deal, exact);
  return [...new Set(keys.map(k => variant && /^(?:url-title|offer|venue-campaign|time-unspecified|power-url|crawler-url-brand|gutscheine-url):/.test(k)
    ? k + variant : k))];
}

function collectDealDuplicateKeys(deals, options = {}) {
  const requireSlackTs = options.requireSlackTs === true;
  const keys = new Set();
  for (const deal of ensureArray(deals)) {
    if (requireSlackTs && !cleanText(deal.slackTs)) continue;
    if (String(deal.url).includes('westfield.com/')) {
      const centre=westfieldHistoryKey(deal);
      if (centre) keys.add('westfield:'+centre);
    }
    for (const key of buildDealDuplicateKeys(deal)) keys.add(key);
    const coveredTimeKey = !merchantInstructionCampaign(deal) && semanticVenueTimeGapKey(deal, true);
    if (coveredTimeKey) keys.add(coveredTimeKey + campaignTermsSuffix(deal));
  }
  return keys;
}

function loadQueuedDealDuplicateKeys(existingDeals) {
  return collectDealDuplicateKeys(existingDeals, { requireSlackTs: true });
}

function loadLiveDealDuplicateKeys(liveDeals) {
  return collectDealDuplicateKeys(liveDeals);
}

function filterDuplicateDealsInRun(deals) {
  const sharedDuplicates = mergeDuplicateDealRecords(deals, { termsSuffix: campaignTermsSuffix });
  const filtered = [];
  const keyToIndex = new Map();
  let removed = sharedDuplicates.duplicateCount;

  for (const deal of sharedDuplicates.deals) {
    const keys = buildDealDuplicateKeys(deal);
    const existingIndex = keys
      .map((key) => keyToIndex.get(key))
      .find((index) => Number.isInteger(index));

    if (Number.isInteger(existingIndex)) {
      const merged = mergeDealEvidence(filtered[existingIndex], deal);
      filtered[existingIndex] = merged;
      for (const key of buildDealDuplicateKeys(merged)) keyToIndex.set(key, existingIndex);
      removed += 1;
      continue;
    }

    const index = filtered.length;
    filtered.push(deal);
    for (const key of keys) keyToIndex.set(key, index);
  }

  return { deals: filtered, removed };
}

function explicitValidityRank(deal) {
  if (internalReviewDeadline(deal) || deal.expiryEstimated === true) return 0;
  if (cleanText(deal.validUntil || deal.validOn || deal.validity?.expiryDate)) return 3;
  const raw = cleanText(deal.expires);
  if (/\b(?:20\d{2}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}[./]20\d{2})\b/.test(raw)) return 2;
  if (raw && !/\b(?:siehe|unbekannt|laut\s+quelle|regelmäßig|regelmaessig|ongoing|k\.a\.)\b/i.test(raw)) return 1;
  return 0;
}

function directOfferUrlRank(deal) {
  try {
    const hostname = new URL(cleanText(deal.url)).hostname.toLowerCase().replace(/^www\./, '');
    return /(?:goodnight\.at|news\.google\.com|yelp\.|tripadvisor\.|1000things)/i.test(hostname) ? 0 : 1;
  } catch {
    return 0;
  }
}

// Reorder only the cards already eligible for dispatch, after campaign
// selection, evidence checks and preview preparation. Never enqueue a retry.
export function sortSlackDelivery(freshDeals, now = new Date()) {
  freshDeals.sort(compareSlackDeals);
  const urgent = new Map(freshDeals.map(d => [d,urgentEditorialRank(d,now)]));
  // Stable sort preserves normal priority within each time window.
  return freshDeals.sort((a,b) => urgent.get(b)-urgent.get(a));
}

function compareSlackDeals(left, right) {
  const foodDifference = foodDiscoveryPriority(right) - foodDiscoveryPriority(left);
  if (foodDifference) return foodDifference;
  const validityDifference = explicitValidityRank(right) - explicitValidityRank(left);
  if (validityDifference) return validityDifference;
  const directUrlDifference = directOfferUrlRank(right) - directOfferUrlRank(left);
  if (directUrlDifference) return directUrlDifference;
  // Keep the existing source and validity order. Break ties between
  // automated food cards by what the source says customers can redeem.
  if (foodDiscoveryPriority(left)) {
    const rank = d => isCommunitySubmission(d) || d.businessSubmissionId ? 0 : foodReviewPriority(d);
    const benefit = rank(right) - rank(left);
    if (benefit) return benefit;
  }
  const qualityDifference = Number(right.qualityScore || 0) - Number(left.qualityScore || 0);
  if (qualityDifference) return qualityDifference;
  const rightDate = parseDealDate(right.pubDate)?.getTime() || 0;
  const leftDate = parseDealDate(left.pubDate)?.getTime() || 0;
  return rightDate - leftDate;
}

const FIRECRAWL_REVIEW_HARD_REASON_PATTERN = /(?:abgelaufen|nicht eindeutig in wien|url ungültig|ausgeschlossene quelle|gewinnspiel|noch nicht gestartet|liegt in der zukunft|nur gratis-lieferung|gottesdienste|meta-graph-widerspruch|kein echtes social-post-datum)/i;
const FIRECRAWL_REVIEW_SOFT_REASON_PATTERN = /^(?:älter als \d+ tage(?: trotz [^(]+)? \(\d{4}-\d{2}-\d{2}\)|kein konkretes angebot erkennbar|allgemeine empfehlung\/gratis-event statt konkreter aktion|kein echtes social-post-datum gefunden|kein verlässliches quell-\/post-datum gefunden)$/i;

function isFirecrawlReviewSource(deal) {
  return /\bfirecrawl\b/i.test([
    deal?.source,
    deal?.originSource,
    deal?.sourceKeys,
    deal?.evidenceSources,
  ].map(cleanText).join(' '));
}

function firecrawlReviewSourceKey(deal) {
  const signal = [deal?.originSource, deal?.source].map(cleanText).filter(Boolean).join(' ');
  if (/instagram direct\s*#?\s*4/i.test(signal)) return 'Firecrawl Key 4 - Instagram Direct';
  if (/instagram gastro\s*#?\s*5/i.test(signal)) return 'Firecrawl Key 5 - Instagram Gastro';
  if (/key\s*3|consumables/i.test(signal)) return 'Firecrawl Key 3 - Consumables';
  if (/food\s*#?\s*2/i.test(signal)) return 'Firecrawl Key 2 - Food';
  if (/gastro\s*#?\s*2/i.test(signal)) return 'Firecrawl Key 1 - Gastro';
  return cleanText(deal?.originSource || deal?.source) || 'Firecrawl';
}

function compareFirecrawlReviewDeals(left, right) {
  const leftAgeRaw = left?.validity?.sourceAgeDays;
  const rightAgeRaw = right?.validity?.sourceAgeDays;
  const leftAge = leftAgeRaw === null || leftAgeRaw === undefined || leftAgeRaw === ''
    ? Number.NaN
    : Number(leftAgeRaw);
  const rightAge = rightAgeRaw === null || rightAgeRaw === undefined || rightAgeRaw === ''
    ? Number.NaN
    : Number(rightAgeRaw);
  const leftAgeRank = Number.isFinite(leftAge) ? leftAge : Number.POSITIVE_INFINITY;
  const rightAgeRank = Number.isFinite(rightAge) ? rightAge : Number.POSITIVE_INFINITY;
  if (leftAgeRank !== rightAgeRank) return leftAgeRank - rightAgeRank;

  const leftReasons = ensureArray(left?.firecrawlReviewReasons).length;
  const rightReasons = ensureArray(right?.firecrawlReviewReasons).length;
  if (leftReasons !== rightReasons) return leftReasons - rightReasons;

  const qualityDifference = Number(right?.qualityScore || 0) - Number(left?.qualityScore || 0);
  if (qualityDifference) return qualityDifference;
  return compareSlackDeals(left, right);
}

function selectFirecrawlReviewDeals(results, options = {}) {
  const maxPerSource = boundedInteger(options.maxPerSource, 10, 1, 25);
  const maxTotal = boundedInteger(options.maxTotal, 30, 1, 100);
  const maxAgeDays = boundedInteger(options.maxAgeDays, 7, 1, 14);
  const candidates = [];

  for (const result of ensureArray(results)) {
    const websiteReview = isMerchantWebsiteReview(result?.deal, options.now || new Date());
    if (result?.decision?.allowed || !isFirecrawlReviewSource(result?.deal) && !websiteReview || automaticOfferBlocked(result.deal)) continue;
    const reasons = ensureArray(result?.decision?.reasons).map(cleanText).filter(Boolean);
    if (reasons.length === 0) continue;
    if (websiteReview) {
      if (reasons.some(reason => !/^(?:nicht eindeutig in Wien|Aktionszeitraum auf Lokal-Website unklar)$/i.test(reason))) continue;
    } else {
      if (reasons.some((reason) => FIRECRAWL_REVIEW_HARD_REASON_PATTERN.test(reason))) continue;
      if (reasons.some((reason) => !FIRECRAWL_REVIEW_SOFT_REASON_PATTERN.test(reason))) continue;
    }

    const sourceAgeRaw = result?.decision?.sourceAgeDays;
    const sourceAgeDays = sourceAgeRaw === null || sourceAgeRaw === undefined || sourceAgeRaw === ''
      ? Number.NaN
      : Number(sourceAgeRaw);
    if (Number.isFinite(sourceAgeDays) && sourceAgeDays > maxAgeDays) continue;

    const sourceKey = firecrawlReviewSourceKey(result.deal);
    candidates.push({
      ...result.deal,
      firecrawlReview: true,
      firecrawlReviewSource: sourceKey,
      firecrawlReviewReasons: reasons,
      validity: {
        ...ensureObject(result.deal?.validity),
        status: 'blocked',
        reasons,
        sourceAgeDays: Number.isFinite(sourceAgeDays) ? sourceAgeDays : null,
      },
    });
  }

  candidates.sort(compareFirecrawlReviewDeals);
  const sourceCounts = new Map();
  const duplicateKeys = new Set();
  const selected = [];
  let duplicateRemoved = 0;
  let sourceLimitRemoved = 0;

  for (const deal of candidates) {
    const keys = buildDealDuplicateKeys(deal);
    if (keys.length > 0 && keys.some((key) => duplicateKeys.has(key))) {
      duplicateRemoved += 1;
      continue;
    }

    const sourceKey = firecrawlReviewSourceKey(deal);
    const sourceCount = sourceCounts.get(sourceKey) || 0;
    if (sourceCount >= maxPerSource) {
      sourceLimitRemoved += 1;
      continue;
    }

    selected.push(deal);
    sourceCounts.set(sourceKey, sourceCount + 1);
    for (const key of keys) duplicateKeys.add(key);
    if (selected.length >= maxTotal) break;
  }

  return {
    deals: selected,
    eligible: candidates.length,
    duplicateRemoved,
    sourceLimitRemoved,
    sourceCounts: Object.fromEntries(sourceCounts),
    maxPerSource,
    maxTotal,
    maxAgeDays,
  };
}

function combineFirecrawlReviewSelections(key4Selection, validitySelection, allowedDeals = []) {
  const excludedKeys = new Set(ensureArray(allowedDeals).flatMap(buildDealDuplicateKeys));
  const excludedPostKeys = new Set(
    ensureArray(allowedDeals).map((deal) => dealPostKey(deal)).filter(Boolean),
  );
  const selectedKeys = new Set();
  const selectedPostKeys = new Set();
  const selected = [];
  let duplicateRemoved = Number(validitySelection?.duplicateRemoved || 0);

  for (const deal of [
    ...ensureArray(key4Selection?.deals),
    ...ensureArray(validitySelection?.deals),
  ]) {
    const keys = buildDealDuplicateKeys(deal);
    const postKey = dealPostKey(deal);
    if ((postKey && (excludedPostKeys.has(postKey) || selectedPostKeys.has(postKey)))
      || keys.some((key) => excludedKeys.has(key) || selectedKeys.has(key))) {
      duplicateRemoved += 1;
      continue;
    }
    selected.push(deal);
    for (const key of keys) selectedKeys.add(key);
    if (postKey) selectedPostKeys.add(postKey);
  }

  const sourceCounts = {};
  for (const deal of selected) {
    const sourceKey = firecrawlReviewSourceKey(deal);
    sourceCounts[sourceKey] = (sourceCounts[sourceKey] || 0) + 1;
  }

  return {
    deals: selected,
    eligible: Number(key4Selection?.eligible || 0) + Number(validitySelection?.eligible || 0),
    key4Eligible: Number(key4Selection?.eligible || 0),
    validityEligible: Number(validitySelection?.eligible || 0),
    duplicateRemoved,
    sourceLimitRemoved: Number(validitySelection?.sourceLimitRemoved || 0),
    sourceCounts,
    maxPerSource: Number(validitySelection?.maxPerSource || FIRECRAWL_REVIEW_MAX_PER_SOURCE),
    maxTotal: Number(validitySelection?.maxTotal || FIRECRAWL_REVIEW_MAX_TOTAL),
    maxAgeDays: Math.max(
      Number(key4Selection?.maxAgeDays || 0),
      Number(validitySelection?.maxAgeDays || 0),
    ),
  };
}

async function validateAndDedupeDealsForSlack(deals, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const screen = screenDiscoveryRows(deals, now, options.previousDiscoveryScreen);
  // Observe only the HTML already admitted and read by the URL validator.
  // Never start a second request or add menus to the published report.
  const photoMenus = new Map();
  const inspect = options.inspectDealUrlHealth || inspectDealUrlHealth;
  const validation = await validateDealsForSlack(screen.selected, {...options, now,
    inspectDealUrlHealth(url,settings) {
      if (!String(url).startsWith('https://www.lieferando.at/')) return inspect(url,settings);
      return inspect(url,{...settings,observePhotoMenu(html,meta) {
        const observed=readMenuPhotoEvidence(html,meta);
        if (observed) photoMenus.set(url,observed);
      }});
    },
  });
  validation.report.discoveryScreen = screen.report(validation.results);
  for (const result of validation.results) bindValidatedDiscovery(result.deal);
  const rankedAllowed = [...validation.allowedDeals].sort(compareSlackDeals);
  const grouped = groupVerifiedCampaigns(rankedAllowed);
  const duplicateFilter = filterDuplicateDealsInRun(grouped.deals);
  validation.report.campaigns = grouped.campaigns;
  return {
    validation,
    references: grouped.references,
    photoMenus,
    allowedDeals: duplicateFilter.deals,
    duplicateRemoved: grouped.removed + duplicateFilter.removed,
  };
}

function parseDealDate(value) {
  const text = cleanText(value);
  if (!text) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function queueDealAgeDays(deal, now = new Date()) {
  const slackSeconds = Number(cleanText(deal.slackTs).split('.')[0]);
  const slackDate = Number.isFinite(slackSeconds) && slackSeconds > 0
    ? new Date(slackSeconds * 1000)
    : null;
  const date = slackDate && !Number.isNaN(slackDate.getTime())
    ? slackDate
    : parseDealDate(deal.pubDate || deal.createdAt || deal.discoveredAt || deal.lastUpdated);
  if (!date) return null;
  return Math.max(0, Math.floor((now.getTime() - date.getTime()) / (24 * 60 * 60 * 1000)));
}

function pruneStaleQueueDeals(deals, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const maxAgeDays = Number.isFinite(Number(options.maxAgeDays))
    ? Number(options.maxAgeDays)
    : SEEN_DEAL_SUPPRESSION_DAYS;
  const filtered = [];
  let removed = 0;

  for (const deal of deals) {
    const postKey = dealPostKey(deal);
    const socialSignal = normalizeLooseText([deal.url, deal.source, deal.originSource, deal.id].map(cleanText).join(' '));
    const isSocialQueueDeal = isSocialPostKey(postKey) || /\b(instagram|tiktok)\b/i.test(socialSignal);
    const age = queueDealAgeDays(deal, now);
    if (!deal.approvalBlock && ((isSocialQueueDeal && age === null) || (age !== null && age >= maxAgeDays))) {
      removed += 1;
      continue;
    }

    filtered.push(deal);
  }

  return { deals: filtered, removed };
}

async function revalidateRecentPostedQueue(deals, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const maxAgeDays = Number.isFinite(Number(options.revalidationDays))
    ? Number(options.revalidationDays)
    : SEEN_DEAL_SUPPRESSION_DAYS;
  const entries = deals
    .map((deal, index) => ({ deal, index }))
    // Review candidates intentionally remain queued so a human can add
    // factual date/expiry/location evidence before approving them. The
    // approval workflow still runs the full validator after any edit.
    .filter(({ deal }) => deal.firecrawlReview !== true
      && deal.socialFoodReview !== true
      && !isCommunitySubmission(deal)
      && !deal.approvalBlock
      && cleanText(deal.slackTs)
      && (queueDealAgeDays(deal, now) ?? Infinity) < maxAgeDays
      && (() => {
        const checkedAt = Date.parse(cleanText(deal.queueValidationCheckedAt));
        const intervalHours = Number.isFinite(Number(options.revalidationIntervalHours))
          ? Number(options.revalidationIntervalHours)
          : QUEUE_REVALIDATION_INTERVAL_HOURS;
        return !Number.isFinite(checkedAt)
          || !Number.isFinite(intervalHours)
          || intervalHours <= 0
          || (now.getTime() - checkedAt) >= intervalHours * 60 * 60 * 1000;
      })());
  if (entries.length === 0) {
    return { deals, removed: 0, blocked: 0, changed: false, validation: null };
  }

  const validation = await validateDealsForSlack(entries.map((entry) => entry.deal), {
    ...options,
    now,
  });
  const blockedByIndex = new Map();
  const validatedByIndex = new Map();
  validation.results.forEach((result, resultIndex) => {
    const originalIndex = entries[resultIndex].index;
    if (result.decision.allowed) validatedByIndex.set(originalIndex, result.deal);
    else blockedByIndex.set(originalIndex, result);
  });

  // A transient validator decision must never erase the recent-post ledger,
  // otherwise the same deal can be posted again as soon as validation flips.
  const checkedAt = now.toISOString();
  const revalidated = deals.map((deal, index) => {
    const validated = validatedByIndex.get(index);
    if (validated) {
      const next = { ...deal, ...validated };
      next.queueValidationCheckedAt = checkedAt;
      delete next.queueValidationBlocked;
      delete next.queueValidationReasons;
      delete next.queueValidationFirstBlockedAt;
      return next;
    }

    const blocked = blockedByIndex.get(index);
    if (!blocked) return deal;
    return {
      ...deal,
      queueValidationCheckedAt: checkedAt,
      queueValidationBlocked: true,
      queueValidationReasons: ensureArray(blocked.decision?.reasons).map(cleanText).filter(Boolean),
      queueValidationFirstBlockedAt: cleanText(deal.queueValidationFirstBlockedAt) || checkedAt,
    };
  });
  return {
    deals: revalidated,
    removed: 0,
    blocked: blockedByIndex.size,
    changed: revalidated.some((deal, index) => JSON.stringify(deal) !== JSON.stringify(deals[index])),
    validation,
  };
}

function filterAlreadyQueuedDeals(deals, queuedDealKeys) {
  if (!queuedDealKeys || queuedDealKeys.size === 0) return { deals, removed: 0 };
  const filtered = deals.filter((deal) => {
    const centre=incomingCentreKey(deal);
    if (centre && queuedDealKeys.has('westfield:'+centre)) return false;
    const keys = buildDealDuplicateKeys(deal);
    return keys.length === 0 || !keys.some((key) => queuedDealKeys.has(key));
  });
  return { deals: filtered, removed: deals.length - filtered.length };
}

function writePendingAll(deals) {
  const payload = {
    deals,
    totalDeals: deals.length,
    updatedAt: new Date().toISOString(),
  };
  const tempPath = `${PENDING_ALL_PATH}.tmp-${process.pid}`;
  fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), process.env.COMMUNITY_QUEUE_PATH ? {mode: 0o600, flag: 'wx'} : undefined);
  if (process.env.COMMUNITY_QUEUE_PATH) fs.chmodSync(tempPath, 0o600);
  fs.renameSync(tempPath, PENDING_ALL_PATH);
}

// A saved submission is a review request, not an asserted offer. Only a receipt
// for this submission may suppress its initial delivery; offer URLs and facts
// deliberately do not form the intake identity.
function communitySubmissionKey(deal) {
  if (!isCommunitySubmission(deal)) return '';
  const id = cleanText(deal.submissionId);
  return deal.id === `community:${id}` ? id : '';
}

function selectUnsentCommunitySubmissions(candidates, queue) {
  const posted = new Set();
  for (const deal of queue) {
    const id = communitySubmissionKey(deal);
    if (!id || !cleanText(deal.slackTs)) continue;
    posted.add(id);
    // These historical aliases were durably acknowledged by the previous
    // enrichment path. Preserve their existing delivery receipts on retries.
    for (const linked of ensureArray(deal.communityLinkedSubmissionIds)) {
      const alias = cleanText(linked).replace(/^community:/, '');
      if (alias) posted.add(alias);
    }
  }
  const selected = new Map();
  for (const deal of candidates) {
    const id = communitySubmissionKey(deal);
    if (!id || posted.has(id) || cleanText(deal.slackTs) || selected.has(id)) continue;
    selected.set(id, deal);
  }
  return [...selected.values()];
}

function queueKey(deal) {
  const submission = communitySubmissionKey(deal);
  if (submission) return `community-submission:${submission}`;
  const postKey = dealPostKey(deal);
  if (isSocialPostKey(postKey)) return postKey;
  const id = cleanText(deal.id);
  if (id) return `id:${id.toLowerCase()}`;
  const slackTs = cleanText(deal.slackTs);
  if (slackTs) return `slack:${slackTs}`;
  return normalizeUrl(deal.url);
}

function mergePendingQueue(existingDeals, newPostedDeals) {
  const mergedDeals = [];
  const keyToIndex = new Map();

  for (const deal of [...existingDeals, ...newPostedDeals]) {
    // Once sent, every Slack message must remain addressable for edits/reactions.
    // Offer deduplication belongs before sending and at the live-feed merge.
    const keys = cleanText(deal.slackTs) ? [`slack:${deal.slackTs}`]
      : communitySubmissionKey(deal) ? [queueKey(deal)]
        : [queueKey(deal), ...buildDealDuplicateKeys(deal)].filter(Boolean);
    if (keys.length === 0) continue;
    const existingIndex = keys
      .map((key) => keyToIndex.get(key))
      .find((index) => Number.isInteger(index));

    if (Number.isInteger(existingIndex)) {
      const merged = mergeDealEvidence(mergedDeals[existingIndex], deal);
      mergedDeals[existingIndex] = merged;
      for (const key of keys) {
        keyToIndex.set(key, existingIndex);
      }
      continue;
    }

    const index = mergedDeals.length;
    mergedDeals.push(deal);
    for (const key of keys) keyToIndex.set(key, index);
  }

  return mergedDeals;
}

async function deliverInitialCommunitySubmissions(candidates, queue, now) {
  const selected = selectUnsentCommunitySubmissions(candidates, queue);
  if (!selected.length) return queue;
  const automatic = process.env.FREEFINDER_AUTOMATIC_DEAL_PHOTOS === '1';
  const singleApproval = !automatic && process.env.FREEFINDER_COMMUNITY_SINGLE_APPROVAL === '1';
  const prepared = singleApproval ? {ready:[]} : await prepareSlackImageDeals(selected, { root: ROOT, now });
  if (singleApproval) {
    const {validateApprovalCandidates,normalizePendingDeal} = await import('./slack-approve.js');
    const checkPreview = createDealImagePreviewCheck();
    const start = (Math.floor(+now / 900000) * 5) % selected.length;
    const batch = [...selected.slice(start), ...selected.slice(0,start)].filter(d => !isVorteilsclubDeal(d)).slice(0,5);
    for (const candidate of batch) {
      try {
        const outcome = await prepareSingleCommunityCard(normalizePendingDeal(candidate),{
          now,
          validate: deal => validateApprovalCandidates([deal],{now,preflight:true,requireMap:true,timeoutMs:5000}),
          prepareImage: deal => prepareDealImagePreview(deal,{root:ROOT,now,checkPreview}),
          hasPreview: deal => Boolean(dealImagePreviewBlock(deal,{now})),
        });
        if (outcome.deal) prepared.ready.push(outcome.deal);
        else console.log('Community preflight incomplete, send for manual review:', outcome.reason);
      } catch {
        console.warn('Community preflight unavailable, send for manual review');
      }
    }
    // Keep the five existing preflights. A failed, excluded or unselected
    // submission still receives its private text intake, never a photo grant.
    const preparedKeys = new Set(prepared.ready.map(communitySubmissionKey));
    for (const candidate of selected) {
      if (preparedKeys.has(communitySubmissionKey(candidate))) continue;
      const intake = prepareCommunityTextIntake(candidate);
      if (intake) prepared.ready.push(intake);
    }
  }
  if (!prepared.ready.length) throw new Error('Community initial delivery is waiting for its retained review state');
  // Private KV returns UUID order. Preserve the existing preflight rotation,
  // then show imminent offers first and the oldest waiting tips next.
  const due = new Map(prepared.ready.map(row => {
    const { daysLeft, expired } = editorialPeriod(row,now);
    return [row, !expired && daysLeft !== null && daysLeft <= 1 ? daysLeft : 2];
  }));
  prepared.ready.sort((a,b) => due.get(a)-due.get(b)
    || (Date.parse(a.submittedAt) || Infinity)-(Date.parse(b.submittedAt) || Infinity));
  const headerTs = await postSlackMessage(
    `*FreeFinder Wien – COMMUNITY-EINSENDUNGEN* — ${prepared.ready.length} neue Einsendung(en)\n`
    + (prepared.ready.some(isVorteilsclubDeal) ? '*Gesperrte Karten dienen nur zur Prüfung. Alle übrigen Karten einzeln prüfen.*'
      : singleApproval && prepared.ready.every(d => communityApprovalVersionMatches(d)) ? '*Angebot und Bild sind vorbereitet. Pro Karte einmal ✅ oder ❌.*'
      : '*Status: Eingang – manuell prüfen*\nVon Nutzerinnen und Nutzern eingereicht. Anbieter, Angebot, Ort und Zeitraum prüfen.\n'
        + (automatic ? '_Pro Deal einmal mit ✅ freigeben oder mit ❌ ablehnen._'
          : '_Jeden Deal mit ✅ bestätigen oder mit ❌ ablehnen. Die App-Veröffentlichung wird separat geprüft._')),
    null, 0, undefined, 'community');
  if (!headerTs) throw new Error('Community review header could not be delivered');
  const posted = [];
  for (const [index, deal] of prepared.ready.entries()) {
    let ts;
    try { ts = await postSlackMessage(buildPendingDealMessage(deal, index + 1), headerTs, 0, deal); }
    catch { console.warn(`Community submission delivery failed: ${deal.id}; continuing other saved submissions`); }
    if (!ts) continue;
    markDealSlackSent(deal, ts, headerTs, new Date());
    deal.order = index + 1;
    posted.push(deal);
    // Checkpoint each confirmed submission before any unrelated source or
    // image work. A later failure must not lose its receipt or resend it.
    writePendingAll(mergePendingQueue(queue, posted));
    await sleep(600);
  }
  await updateDeliverySummary(headerTs, 'Community-Einsendungen', posted.length, prepared.ready.length, 0, 'community');
  console.log(`Community initial delivery: ${posted.length}/${selected.length} confirmed`);
  if (posted.length !== (singleApproval ? prepared.ready.length : selected.length)) throw new Error('One or more prepared Community cards could not be delivered');
  return mergePendingQueue(queue, posted);
}

async function main() {
  console.log('📱 SLACK NOTIFY - APPROVAL PIPELINE');
  console.log('========================================');

  if (!SLACK_BOT_TOKEN || !SLACK_CHANNEL_ID) {
    console.log('❌ SLACK_BOT_TOKEN oder SLACK_CHANNEL_ID fehlt (ENV oder .env)');
    process.exit(1);
  }

  const runNow = new Date();
  const pendingFiles = getPendingFiles();
  const moderation = loadDealModeration();
  let reviewFeedback = loadReviewFeedback(REVIEW_FEEDBACK_PATH);
  let socialFoodReviewState = loadSocialFoodReviewState(runNow);
  const graphEvidence = loadInstagramGraphEvidence(GRAPH_EVIDENCE_PATH).byKey;
  const loadedPendingDeals = loadPendingDeals(pendingFiles, graphEvidence);
  const communityIntakeDeals = loadedPendingDeals.filter(isCommunitySubmission);
  const rawQueue = await deliverInitialCommunitySubmissions(communityIntakeDeals, loadPendingQueue(graphEvidence), runNow);
  const graphMatchedDeals = loadedPendingDeals.filter((deal) => deal.metaGraphVerified === true);
  const graphBlockedDeals = graphMatchedDeals.filter((deal) => cleanText(deal.metaGraphBlockingReason));
  console.log(`🧬 Instagram Graph evidence: ${graphMatchedDeals.length} exakte Treffer, ${graphBlockedDeals.length} harte Widersprüche`);
  const key4ReviewArtifact = FIRECRAWL_REVIEW_ENABLED
    ? loadKey4ReviewArtifact({ graphEvidence })
    : { deals: [], eligible: 0, discarded: 0, maxAgeDays: 7, status: 'disabled' };
  const socialFoodReviewArtifact = SOCIAL_FOOD_REVIEW_ENABLED
    ? loadSocialFoodReviewArtifact({ graphEvidence, now: runNow })
    : { deals: [], eligible: 0, discarded: 0, status: 'disabled', rejectionCounts: {} };
  const moderationPendingFilter = filterModeratedDeals(loadedPendingDeals.filter(deal => !isCommunitySubmission(deal)), moderation);
  if (moderationPendingFilter.removed.length > 0) {
    console.log(`🛡️ Moderation filter: ${moderationPendingFilter.removed.length} pending Deals vor Slack entfernt`);
    const counts = formatReasonCategoryCounts(moderationCounts(moderationPendingFilter.removed));
    if (counts) console.log(`🛡️ Moderation reasons: ${counts}`);
  }
  const moderationPassed = moderationPendingFilter.deals;
  const moderationKey4ReviewFilter = filterModeratedDeals(key4ReviewArtifact.deals, moderation);
  if (moderationKey4ReviewFilter.removed.length > 0) {
    console.log(`🛡️ Key4 review moderation: ${moderationKey4ReviewFilter.removed.length} Kandidaten entfernt`);
  }
  const key4ReviewDeals = moderationKey4ReviewFilter.deals;
  const moderationSocialFoodReviewFilter = filterModeratedDeals(socialFoodReviewArtifact.deals, moderation);
  if (moderationSocialFoodReviewFilter.removed.length > 0) {
    console.log(`🛡️ Social Food review moderation: ${moderationSocialFoodReviewFilter.removed.length} Kandidaten entfernt`);
  }
  const socialFoodArtifactDeals = moderationSocialFoodReviewFilter.deals;
  console.log(`📋 Total pending deals loaded: ${moderationPassed.length}`);
  if (FIRECRAWL_REVIEW_ENABLED) {
    console.log(
      `🔎 Key4 Review-Artefakt: ${key4ReviewArtifact.status}, ${key4ReviewDeals.length} Kandidaten`
      + (Number.isFinite(key4ReviewArtifact.ageHours)
        ? `, ${key4ReviewArtifact.ageHours.toFixed(1)} Stunden alt`
        : ''),
    );
  }
  if (SOCIAL_FOOD_REVIEW_ENABLED) {
    console.log(
      `🍽️ Social Food Review-Artefakt: ${socialFoodReviewArtifact.status}, ${socialFoodArtifactDeals.length} Kandidaten`
      + (Number.isFinite(socialFoodReviewArtifact.ageHours)
        ? `, ${socialFoodReviewArtifact.ageHours.toFixed(1)} Stunden alt`
        : ''),
    );
    const reviewRejections = formatReasonCategoryCounts(socialFoodReviewArtifact.rejectionCounts);
    if (reviewRejections) console.log(`🍽️ Social Food Review verworfen: ${reviewRejections}`);
  }
  // Keep delivery receipts even when the submitted offer is old or moderated.
  // The private intake store owns retention; offer filters must not erase ACKs.
  const communityQueue = rawQueue.filter(isCommunitySubmission);
  const queuePrune = pruneStaleQueueDeals(rawQueue.filter(deal => !isCommunitySubmission(deal)));
  if (queuePrune.removed > 0) {
    console.log(`🧹 Queue prune: ${queuePrune.removed} mehr als ${SEEN_DEAL_SUPPRESSION_DAYS} Tage alte Deals aus der Slack-Queue entfernt`);
  }
  const moderationQueueFilter = filterModeratedDeals(queuePrune.deals, moderation);
  if (moderationQueueFilter.removed.length > 0) {
    console.log(`🛡️ Queue moderation: ${moderationQueueFilter.removed.length} Deals aus der Slack-Queue entfernt`);
  }
  let existingQueue = [...moderationQueueFilter.deals, ...communityQueue];
  let queueChanged = queuePrune.removed > 0 || moderationQueueFilter.removed.length > 0;
  const deduplicatedQueue = mergePendingQueue(existingQueue, []);
  if (deduplicatedQueue.length !== existingQueue.length) {
    console.log(`🔁 Queue cleanup: ${existingQueue.length - deduplicatedQueue.length} alte Dubletten zusammengeführt`);
    queueChanged = true;
  }
  existingQueue = deduplicatedQueue;
  const validityUrlCache = new Map();
  const recentQueueValidation = await revalidateRecentPostedQueue(existingQueue, { urlCache: validityUrlCache, graphEvidence });
  existingQueue = recentQueueValidation.deals;
  if (recentQueueValidation.blocked > 0) {
    console.log(
      `🧷 Queue validity: ${recentQueueValidation.blocked} aktuell blockierte Deals `
      + 'bleiben zur Duplikatunterdrückung bis zum TTL gespeichert',
    );
  }
  if (recentQueueValidation.changed) {
    queueChanged = true;
  }

  const liveDeals = loadLiveDeals();
  const adScreen = screenFoodAds(moderationPassed,[...existingQueue,...liveDeals],runNow);
  console.log('Meta food ad preflight', JSON.stringify(adScreen.counts));
  const pendingDeals = adScreen.deals;
  const discoveryFilter = filterDiscoveryDeals(
    [...pendingDeals, ...key4ReviewDeals, ...socialFoodArtifactDeals],
    { automatic: true },
  );
  console.log(`Discovery policy: ${discoveryFilter.deals.length} candidates retained; excluded ${JSON.stringify(discoveryFilter.reasonCounts)}`);
  const communityRefresh = await refreshQueuedCommunityCards(existingQueue, discoveryFilter.deals, {
    graphEvidence, liveDeals, now: runNow, isUntouched: (...args) => !isVorteilsclubDeal(args[0]) && !args[0]?.communitySingleApproval && untouchedCommunityCard(...args),
    updateMessage: updateEditorialMessage,
    persist: writePendingAll,
  });
  existingQueue = communityRefresh.deals;
  console.log(`Community card enrichment: ${communityRefresh.updated} existing cards updated, ${communityRefresh.checked} checked`);
  const seenPostKeys = discoveryFilter.deals.length ? await loadRecentlySeenPostKeys() : new Set();
  const preSlackSeenFilter = filterRecentlySeenDeals(
    discoveryFilter.deals,
    seenPostKeys,
  );
  if (preSlackSeenFilter.removed > 0) {
    console.log(`👀 Seen filter: ${preSlackSeenFilter.removed} bereits gesehene exakte Posts vor Slack entfernt`);
  }

  const liveDealKeys = loadLiveDealDuplicateKeys(liveDeals);
  const preSlackLiveFilter = filterAlreadyQueuedDeals(preSlackSeenFilter.deals, liveDealKeys);
  console.log(
    `📲 Live filter: ${preSlackLiveFilter.removed} bereits veröffentlichte Deals entfernt `
    + `(${liveDeals.length} Live-Deals, ${liveDealKeys.size} Duplikatschlüssel)`,
  );

  const queuedDealKeys = loadQueuedDealDuplicateKeys(existingQueue);
  const preSlackQueueFilter = filterAlreadyQueuedDeals(preSlackLiveFilter.deals, queuedDealKeys);
  if (preSlackQueueFilter.removed > 0) {
    console.log(`🔁 Queue filter: ${preSlackQueueFilter.removed} bereits gepostete Deals vor Slack entfernt`);
  }

  const queuedKey4ReviewDeals = preSlackQueueFilter.deals.filter((deal) => (
    deal.firecrawlReview === true && isKey4ReviewDeal(deal)
  ));
  const queuedSocialFoodReviewDeals = preSlackQueueFilter.deals.filter((deal) => (
    deal.socialFoodReview === true
  ));
  const regularPendingDeals = preSlackQueueFilter.deals.filter((deal) => !isCommunitySubmission(deal) && !(
    deal.firecrawlReview === true && isKey4ReviewDeal(deal)
  ) && deal.socialFoodReview !== true);
  let previousDiscoveryScreen;
  if (regularPendingDeals.length) {
    try { previousDiscoveryScreen = JSON.parse(fs.readFileSync(DEFAULT_REPORT_PATH, 'utf8')).discoveryScreen; }
    catch { /* Missing cache means regular validation. */ }
  }
  const validatedRun = await validateAndDedupeDealsForSlack(regularPendingDeals, {
    urlCache: validityUrlCache, graphEvidence, previousDiscoveryScreen,
  });
  const validation = validatedRun.validation;
  validation.report.consumerOfferScreen = {
    exclusions: discoveryFilter.reasonCounts, held: discoveryFilter.heldCounts,
  };
  const freshDeals = validatedRun.allowedDeals.map((deal) => (
    advanceDealLifecycle(deal, 'validator-passed', { at: runNow })
  ));
  // Saved Community intake was already delivered and checkpointed before
  // these offer filters and source/image preparations ran.
  const blockedSummary = formatReasonCategoryCounts(validation.summary.reasonCategoryCounts);
  const validityFirecrawlReview = FIRECRAWL_REVIEW_ENABLED
    ? selectFirecrawlReviewDeals(validation.results, {
        now: runNow,
        maxPerSource: FIRECRAWL_REVIEW_MAX_PER_SOURCE,
        maxTotal: FIRECRAWL_REVIEW_MAX_TOTAL,
        maxAgeDays: FIRECRAWL_REVIEW_MAX_AGE_DAYS,
      })
    : {
        deals: [],
        eligible: 0,
        duplicateRemoved: 0,
        sourceLimitRemoved: 0,
        sourceCounts: {},
        maxPerSource: FIRECRAWL_REVIEW_MAX_PER_SOURCE,
        maxTotal: FIRECRAWL_REVIEW_MAX_TOTAL,
        maxAgeDays: FIRECRAWL_REVIEW_MAX_AGE_DAYS,
      };
  const firecrawlReview = FIRECRAWL_REVIEW_ENABLED
    ? combineFirecrawlReviewSelections({
        deals: queuedKey4ReviewDeals,
        eligible: queuedKey4ReviewDeals.length,
        maxAgeDays: key4ReviewArtifact.maxAgeDays,
      }, validityFirecrawlReview, freshDeals)
    : validityFirecrawlReview;
  const firecrawlReviewDeals = firecrawlReview.deals;
  const socialFoodReviewDedupe = filterDuplicateDealsInRun(queuedSocialFoodReviewDeals);
  const socialFoodCrossLaneFilter = filterAlreadyQueuedDeals(
    socialFoodReviewDedupe.deals,
    collectDealDuplicateKeys([...freshDeals, ...firecrawlReviewDeals]),
  );
  const socialFoodReviewSelection = selectSocialFoodReviewDeals(
    socialFoodCrossLaneFilter.deals,
    socialFoodReviewState,
    { maxPerDay: SOCIAL_FOOD_REVIEW_MAX_PER_DAY, sendAll: SOCIAL_FOOD_REVIEW_SEND_ALL, now: runNow },
  );
  const socialFoodReviewDeals = socialFoodReviewSelection.deals;

  const writeDeliveryAudit = (delivered = []) => {
    const auditInput = {
      candidates: loadedPendingDeals,
      stages: [
        { reason: 'moderated', deals: pendingDeals },
        { reason: 'discovery-excluded', deals: discoveryFilter.deals },
        { reason: 'already-seen-post', deals: preSlackSeenFilter.deals },
        { reason: 'already-live', deals: preSlackLiveFilter.deals },
        { reason: 'already-queued', deals: preSlackQueueFilter.deals },
      ],
      validation, selected: freshDeals, delivered,
    };
    validation.report.runProvenance = githubRunProvenance();
    validation.report.instagramDelivery = buildInstagramDeliveryAudit(auditInput);
    validation.report.tiktokDelivery = buildTikTokDeliveryAudit(auditInput);
    writeDealValidityReport(validation.report);
  };
  writeDeliveryAudit();
  console.log(`Instagram AI delivery: ${JSON.stringify(validation.report.instagramDelivery.counts)}`);
  console.log(`TikTok delivery: ${JSON.stringify(validation.report.tiktokDelivery.counts)}`);

  console.log(
    `🧪 Deal validity agent: ${validation.summary.allowed}/${validation.summary.total} allowed, ` +
    `${validation.summary.blocked} blocked, ${validation.summary.warnings} warnings`
  );
  if (blockedSummary) {
    console.log(`🚫 Blocked reasons: ${blockedSummary}`);
  }
  if (validatedRun.duplicateRemoved > 0) {
    console.log(`🔁 Run filter: ${validatedRun.duplicateRemoved} doppelte gültige Deals innerhalb dieses Laufs entfernt`);
  }
  console.log(`💾 saved: ${path.relative(ROOT, DEFAULT_REPORT_PATH)}`);
  console.log(`📨 Pending: ${pendingDeals.length}, posting to Slack: ${freshDeals.length}`);
  if (FIRECRAWL_REVIEW_ENABLED) {
    console.log(
      `🔎 Firecrawl Review: ${firecrawlReviewDeals.length}/${firecrawlReview.eligible} Kandidaten `
      + `(${firecrawlReview.key4Eligible} direkt von Key4; andere Quellen begrenzt auf `
      + `${firecrawlReview.maxPerSource}/Quelle und ${firecrawlReview.maxTotal} gesamt)`,
    );
    if (Object.keys(firecrawlReview.sourceCounts).length > 0) {
      console.log(`🔎 Firecrawl Review sources: ${formatReasonCategoryCounts(firecrawlReview.sourceCounts)}`);
    }
  }
  if (SOCIAL_FOOD_REVIEW_ENABLED) {
    console.log(
      `🍽️ Social Food Review: ${socialFoodReviewDeals.length}/${queuedSocialFoodReviewDeals.length} Kandidaten, `
      + (SOCIAL_FOOD_REVIEW_SEND_ALL ? 'ohne Tageslimit, mit Duplikatschutz' : `${socialFoodReviewSelection.remainingBeforeSelection}/${socialFoodReviewSelection.maxPerDay} Tagesplätze vor Auswahl`),
    );
    const duplicateReviewsRemoved = socialFoodReviewDedupe.removed + socialFoodCrossLaneFilter.removed;
    if (duplicateReviewsRemoved > 0) {
      console.log(`🍽️ Social Food Review: ${duplicateReviewsRemoved} Dublette(n) innerhalb des Laufs oder anderer Slack-Lanes entfernt`);
    }
  }

  const editorialCachePath = path.join(DOCS_DIR, 'deal-card-editor-cache.json');
  let editorialCache = {};
  try { editorialCache = JSON.parse(fs.readFileSync(editorialCachePath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') console.warn('Text editor cache unreadable; starting fresh'); }
  const editorialEnabled = process.env.DEAL_CARD_EDITOR_ENABLED === '1';
  console.log(`AI card editor: ${editorialEnabled ? 'enabled' : 'disabled; no AI drafts or retries'}`);
  const editCard = createCardEditor({
    enabled: editorialEnabled,
    cache: editorialCache,
    onCache: cache => {
      const entries = Object.entries(cache).slice(-1000);
      const temp = `${editorialCachePath}.tmp`;
      fs.writeFileSync(temp, `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`);
      fs.renameSync(temp, editorialCachePath);
    },
  });
  const retryEditorial = deals => retryQueuedEditorial(deals, {
    enabled: editorialEnabled,
    editCard, isUntouched: untouchedEditorialThread, updateMessage: updateEditorialMessage,
    persist: writePendingAll, liveIds: new Set(liveDeals.map(deal => deal.id)),
  });

  const checkImagePreview = createDealImagePreviewCheck();
  const imagePreparation = {};
  const knownIds = new Set([...rawQueue,...liveDeals].map(row=>row?.id));
  for (const lane of [freshDeals, firecrawlReviewDeals, socialFoodReviewDeals]) {
    const unsent=lane.filter(deal=>!hasConfirmedDelivery(deal,runNow));
    if (unsent.length<lane.length) console.log('Confirmed discovery deliveries skipped:',lane.length-unsent.length);
    const prepared = await prepareSlackImageDeals(unsent, {
      editCard, root: ROOT, now: runNow, checkPreview: checkImagePreview, photoMenus: validatedRun.photoMenus, knownIds,
    });
    lane.splice(0, lane.length, ...prepared.ready.filter(deal => !automaticOfferBlocked(deal)));
    for (const deal of prepared.deferred) {
      const reason = deal.imagePreparationState || 'preview-unavailable';
      imagePreparation[reason] = (imagePreparation[reason] || 0) + 1;
    }
  }
  validation.report.imagePreparationDeferred = imagePreparation;
  writeDeliveryAudit();
  if (Object.keys(imagePreparation).length) console.log(`Deal photo preparation deferred: ${JSON.stringify(imagePreparation)}`);

  if (freshDeals.length === 0 && firecrawlReviewDeals.length === 0 && socialFoodReviewDeals.length === 0) {
    if (queueChanged) {
      writePendingAll(existingQueue);
      console.log(`💾 pending queue updated after moderation/prune: ${existingQueue.length} deals left`);
    }
    await retryEditorial(existingQueue);
    console.log('✅ Keine neuen Deals für Slack');
    return;
  }

  sortSlackDelivery(freshDeals,runNow);
  const postedDeals = [];
  for (const group of pendingDealGroups(freshDeals)) {
    const freeCount = group.deals.filter((d) => d.type === 'gratis').length;
    const headerTs = await postSlackMessage(
      (group.kind === 'community'
        ? `*FreeFinder Wien – COMMUNITY-EINSENDUNGEN* — ${group.deals.length} neue Einsendung(en)\n*Status: Eingang – manuell prüfen*\n`
        : `🎯 *FreeFinder Wien* — Versand laeuft (${group.deals.length} Deals vorgesehen)\n`) +
      `🆓 ${freeCount} gratis | 💰 ${group.deals.length - freeCount} rabatt/test\n` +
      (group.kind === 'community'
        ? 'Von Nutzerinnen und Nutzern eingereicht. Anbieter, Angebot, Ort und Zeitraum prüfen.\n'
        : `🧪 Gültigkeitscheck: ${validation.summary.allowed}/${validation.summary.total} prüfbar | ${validation.summary.blocked} blockiert; ältere Originalaktionen nur mit frischem Gültigkeitsbeleg\n`
          + (blockedSummary ? `🚫 Blockiert: ${blockedSummary}\n` : '')) +
      `_Jeden Deal mit ✅ bestätigen oder mit ❌ ablehnen. Nur ✅ kann ihn in die iOS-App bringen._\n` +
      `_Bearbeiten vor Freigabe: z. B. edit 3 titel: Gratis Matcha | ort: Neubaugasse 12, 1070 Wien | ablauf: TT.MM.JJJJ_`,
      null, 0, undefined, group.kind,
    );

    if (!headerTs) {
      throw new Error('Konnte Header-Nachricht nicht senden');
    }

    let groupSent = 0;
    for (let i = 0; i < group.deals.length; i += 1) {
      const deal = group.deals[i];
      const text = buildPendingDealMessage(deal, i + 1, undefined, validatedRun.references.get(deal.id));
      const ts = await postSlackMessage(text, headerTs,0,deal);
      if (!ts) continue;

      const sentAt = new Date();
      markDealSlackSent(deal, ts, headerTs, sentAt);
      deal.order = i + 1;
      postedDeals.push(deal);
      groupSent += 1;
      if (!isCommunitySubmission(deal)) {
        reviewFeedback = upsertReviewFeedback(reviewFeedback, deal, { slackSentAt: sentAt, at: sentAt });
        writeReviewFeedback(REVIEW_FEEDBACK_PATH, reviewFeedback);
      }
      if (!isCommunitySubmission(deal) && addSeenDealsFromThread(seenPostKeys, [deal]) > 0) {
        writeSeenPostCache(seenPostKeys);
      }

      // Persist each confirmed Slack message immediately. If a later request
      // times out, the always-run workflow commit still has a durable queue
      // checkpoint and the next scan will not repost these rows.
      writePendingAll(mergePendingQueue(existingQueue, postedDeals));
      await acknowledgeSlackDiscovery(deal, 'slack-delivered', sentAt);
      writeDeliveryAudit(postedDeals);

      if ((i + 1) % 10 === 0) {
        console.log(`  ✅ posted ${i + 1}/${group.deals.length}`);
      }
      await sleep(600);
    }
    await updateDeliverySummary(headerTs, group.label, groupSent, group.deals.length, 0, group.kind);
  }

  const postedReviewDeals = [];
  if (firecrawlReviewDeals.length > 0) {
    const reviewSources = Object.entries(firecrawlReview.sourceCounts)
      .map(([source, count]) => `${source.replace(/^Firecrawl\s*/i, '')}: ${count}`)
      .join(' | ');
    const reviewHeaderTs = await postSlackMessage(
      `🔎 *FreeFinder Wien – Quellenprüfung* — Versand laeuft (${firecrawlReviewDeals.length} Kandidaten vorgesehen)\n` +
      `📦 ${reviewSources || 'Firecrawl'}\n` +
      `🛡️ Noch nicht freigabefertig: Originalbeleg, Wien-Nachweis, Datum oder Dealtext prüfen. Lokal-Websites können einen Wiener Verzeichniseintrag haben, aber noch keinen belegten Einlösestandort.\n` +
      `_Eindeutig abgelaufene, Nicht-Wien-, Gewinnspiel-, ungültige und ausgeschlossene Quellen bleiben blockiert._\n` +
      `_Link prüfen; bei aktuellem Deal zuerst Datum/Ablauf/Ort mit \`edit\` belegen und danach ✅ setzen._`,
    );

    if (!reviewHeaderTs) {
      throw new Error('Konnte Firecrawl-Review-Header nicht senden');
    }

    for (let i = 0; i < firecrawlReviewDeals.length; i += 1) {
      const deal = firecrawlReviewDeals[i];
      const ts = await postSlackMessage(buildFirecrawlReviewMessage(deal, i + 1), reviewHeaderTs,0,deal);
      if (!ts) continue;

      const sentAt = new Date();
      markDealSlackSent(deal, ts, reviewHeaderTs, sentAt);
      deal.order = i + 1;
      deal.firecrawlReviewQueuedAt = sentAt.toISOString();
      postedReviewDeals.push(deal);
      reviewFeedback = upsertReviewFeedback(reviewFeedback, deal, {
        slackSentAt: sentAt,
        at: sentAt,
      });
      writeReviewFeedback(REVIEW_FEEDBACK_PATH, reviewFeedback);
      if (addSeenDealsFromThread(seenPostKeys, [deal]) > 0) {
        writeSeenPostCache(seenPostKeys);
      }
      writePendingAll(mergePendingQueue(existingQueue, [...postedDeals, ...postedReviewDeals]));
      await acknowledgeSlackDiscovery(deal, 'review-delivered', sentAt);

      if ((i + 1) % 10 === 0) {
        console.log(`  🔎 review posted ${i + 1}/${firecrawlReviewDeals.length}`);
      }
      await sleep(600);
    }
    await updateDeliverySummary(reviewHeaderTs, 'Firecrawl Review', postedReviewDeals.length, firecrawlReviewDeals.length);
  }

  const postedSocialFoodReviewDeals = [];
  if (socialFoodReviewDeals.length > 0) {
    const reviewHeaderTs = await postSlackMessage(
      `🍽️ *FreeFinder Wien – Social Food Review* — Versand laeuft (${socialFoodReviewDeals.length} Kandidaten vorgesehen)\n` +
      (SOCIAL_FOOD_REVIEW_SEND_ALL ? 'Alle geeigneten neuen Prüfkandidaten, ohne Tageslimit.\n' : `🧪 Maximal ${SOCIAL_FOOD_REVIEW_MAX_PER_DAY} pro Wiener Kalendertag; nur aktuelle direkte Posts mit Food-, Deal- und Wien-Signal.\n`) +
      `_Originalpost prüfen, bei Bedarf per \`edit\` korrigieren, dann ✅ freigeben oder ❌ als unpassend markieren._`,
    );

    if (!reviewHeaderTs) {
      throw new Error('Konnte Social-Food-Review-Header nicht senden');
    }

    for (let i = 0; i < socialFoodReviewDeals.length; i += 1) {
      const deal = socialFoodReviewDeals[i];
      const ts = await postSlackMessage(buildSocialFoodReviewMessage(deal, i + 1), reviewHeaderTs,0,deal);
      if (!ts) continue;

      const sentAt = new Date();
      markDealSlackSent(deal, ts, reviewHeaderTs, sentAt);
      deal.order = i + 1;
      deal.socialFoodReviewQueuedAt = sentAt.toISOString();
      postedSocialFoodReviewDeals.push(deal);
      socialFoodReviewState = recordSocialFoodReviewPost(socialFoodReviewState, deal, sentAt);
      writeSocialFoodReviewState(socialFoodReviewState);
      reviewFeedback = upsertReviewFeedback(reviewFeedback, deal, {
        slackSentAt: sentAt,
        at: sentAt,
      });
      writeReviewFeedback(REVIEW_FEEDBACK_PATH, reviewFeedback);
      if (addSeenDealsFromThread(seenPostKeys, [deal]) > 0) {
        writeSeenPostCache(seenPostKeys);
      }
      writePendingAll(mergePendingQueue(
        existingQueue,
        [...postedDeals, ...postedReviewDeals, ...postedSocialFoodReviewDeals],
      ));
      await acknowledgeSlackDiscovery(deal, 'review-delivered', sentAt);
      await sleep(600);
    }
    await updateDeliverySummary(reviewHeaderTs, 'Social Food Review', postedSocialFoodReviewDeals.length, socialFoodReviewDeals.length);
  }

  const mergedQueue = mergePendingQueue(
    existingQueue,
    [...postedDeals, ...postedReviewDeals, ...postedSocialFoodReviewDeals],
  );
  writePendingAll(mergedQueue);
  await retryEditorial(mergedQueue);

  console.log(`✅ ${postedDeals.length} Deals an Slack gesendet`);
  if (FIRECRAWL_REVIEW_ENABLED) {
    console.log(`🔎 ${postedReviewDeals.length} Firecrawl-Kandidaten zur manuellen Prüfung gesendet`);
  }
  if (SOCIAL_FOOD_REVIEW_ENABLED) {
    console.log(`🍽️ ${postedSocialFoodReviewDeals.length} Social-Food-Kandidaten zur manuellen Prüfung gesendet`);
  }
  console.log(`🗂️ pending queue size: ${mergedQueue.length}`);
  console.log(`💾 saved: ${path.relative(ROOT, PENDING_ALL_PATH)}`);
  if (postedDeals.length !== freshDeals.length) {
    throw new Error(`${freshDeals.length - postedDeals.length} Deal(s) konnten nicht an Slack gesendet werden`);
  }
  if (postedReviewDeals.length !== firecrawlReviewDeals.length) {
    throw new Error(`${firecrawlReviewDeals.length - postedReviewDeals.length} Firecrawl-Review(s) konnten nicht an Slack gesendet werden`);
  }
  if (postedSocialFoodReviewDeals.length !== socialFoodReviewDeals.length) {
    throw new Error(`${socialFoodReviewDeals.length - postedSocialFoodReviewDeals.length} Social-Food-Review(s) konnten nicht an Slack gesendet werden`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((error) => {
    console.error('❌ slack-notify failed:', error.message);
    process.exit(1);
  });
}

export {
  normalizeDealWithGraphEvidence,
  acknowledgeSlackDiscovery,
  isCommunitySubmission,
  filterRecentlySeenDeals,
  addSeenDealsFromThread,
  buildFirecrawlReviewMessage,
  buildSocialFoodReviewMessage,
  buildSlackMessage,
  buildPendingDealMessage,
  pendingDealGroups,
  pendingSlackPayload,
  pendingEditBlocks,
  postSlackMessage,
  deliverySummary,
  compareSlackDeals,
  filterAlreadyQueuedDeals,
  filterDuplicateDealsInRun,
  loadLiveDealDuplicateKeys,
  loadQueuedDealDuplicateKeys,
  loadRecentlySeenPostKeys,
  normalizeSeenPostCache,
  normalizeDeal,
  prepareKey4ReviewDeals,
  prepareSocialFoodReviewDeals,
  pruneStaleQueueDeals,
  revalidateRecentPostedQueue,
  combineFirecrawlReviewSelections,
  mergePendingQueue,
  selectFirecrawlReviewDeals,
  selectSocialFoodReviewDeals,
  validateAndDedupeDealsForSlack,
};
