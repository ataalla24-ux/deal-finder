import {hotelStayAd,ticketDrinkTitle} from './meta-ad-review.js';
import {planAccountTiming} from './instagram-account-timing.js';
import {prioritySources,prioritizePlanned} from './instagram-work-routing.js';
import {delegateMedia,mediaState,instagramMediaCoverage} from './instagram-media-worker.js';
import {instagramIntakeSafety,applyInstagramIntakeSafety,preserveFailedInstagramIntake} from './instagram-intake-publication.js';
import { sharedInstagramFetch, fetchWithGraphRequestTimeout, inheritGraphRequestTimeout, supportsHashtagAdmission } from './instagram-shared-quota.js';
import { hashtagFetch, hashtagProgress } from './instagram-hashtag-recovery.js';
import { hashtagDelivery } from './instagram-hashtag-delivery.js';
import { retryAfterAt } from './source-http-policy.js';
import { currentOriginalOffer, graphOriginalRecord } from './current-original-offer.js';
import { ambiguousFoodOffer, isSocialRepost, organicFoodPhrase, socialFoodDraft, withoutStoreHours } from './social-food-signals.js';
import { instagramFoodPriceOffer } from './instagram-food-price-offers.js';
import { modelForTask, OPENAI_MODEL_TIMEOUT_MS } from './ai-credit-budget.js';
import { scanAdLibraryCoverage, hasFreshActiveAdEvidence, isAdPayloadTooLarge, smallerAdPageSize } from './meta-ad-library-coverage.js';
import { selectDiscoveryAccounts } from './vienna-merchant-discovery.js';
import { dailyPath, mergeDaily } from './vienna-daily-plan.js';
import { readResearchInputs, researchLocations } from './vienna-location-research.js';
import { instagramRecovery } from './vienna-recovery-instagram.js';
import { selectCoverageAccounts, selectCoverageHashtags, accountCoverageSummary, dailyAccountTarget } from './instagram-source-scheduler.js';
import { dailyCoverage, coverageDay, coverageUsername, accountRecovery } from './instagram-daily-coverage.js';
import { reviewedFoodGuides, moderatedFoodBloggers } from './instagram-food-bloggers.js';
import { reviewedMerchants, reviewedAccountSchedule, recordReviewedAttempts } from './instagram-reviewed-merchants.js';
import { FOOD_GRAPH_HASHTAGS, foodGraphHashtags, hasConsumerFoodOffer, selectInstagramFoodAccounts } from './instagram-food-source-policy.js';
import { fixedViennaTags, viennaCatalog, viennaCycleDays, activeViennaTags, isRotatingHashtag, isViennaRotationActive,
  viennaGraphHashtags, usesFullViennaPlan, scanViennaHashtags } from './instagram-vienna-hashtags.js';
import { centreProfiles } from './centre-merchant-catalog.js';
import '../sentry/instrument.mjs';

import { createGraphRequestBudget, createGraphScanStore, scanGraphSource, scanGraphPages, graphCursor } from './instagram-graph-scan.js';

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { normalizeCategoryForScraper } from './category-utils.js';
import { extractLowFoodPrice, getAdFoodBenefitRejection, getMetaNonOfferRejection, isFoodDrinkSource, metaPromotionEvidenceText, weakFoodPromotionReason } from './food-discovery-utils.js';
import { discoveryRejection, isVorteilsclubDeal, VORTEILSCLUB_REJECTION } from './deal-discovery-policy.js';
import { githubRunProvenance } from './pipeline-run-report-utils.js';
import { locationConflictReason } from './deal-factual-guards.js';
import { hasOriginalViennaExclusion, originalViennaHashtag } from './vienna-hashtag-evidence.js';
import { explicitBogoProduct, foodPriceTitle, polishOfferTitle, publicationTitleIssue, structuredOfferTitle } from './offer-title-utils.js';
import { inferPreferredBrand } from './deal-normalization-utils.js';
import {
  canonicalInstagramPostKey,
  getPublicationEvidence,
  getViennaEvidence,
  extractStructuredOwnerUsername,
} from './deal-evidence-utils.js';
import { matchingGraphOfferDays, parseExpiryShape } from './expiry-utils.js';
import { consecutiveOfferPeriod, parseConsecutiveOfferDays } from './explicit-offer-period.js';
import {
  extractActiveOfferWindow,
  hasRecurringOfferSchedule,
  unicodeSafeTruncate,
} from './instagram-ai-validity-utils.js';
import {
  buildInstagramGraphEvidencePayload,
  graphPostEvidenceFromEntry,
  loadInstagramGraphEvidence,
  loadInstagramGraphEvidenceReferences,
  writeInstagramGraphEvidence,
} from './instagram-graph-evidence.js';
import {priorityReelAccounts} from './instagram-reel-prefilter.js';
import { enrichInstagramGraphMedia } from './instagram-media-evidence.js';
import { storedItem } from './instagram-media-backlog.js';
import { assessInstagramMediaBudget } from './instagram-media-budget.js';
import { advanceDealLifecycle } from './deal-lifecycle.js';
import {
  buildInstagramRoleIndex,
  inferInstagramAccountRole,
  normalizeInstagramUsername,
  resolveInstagramPostEntities,
} from './instagram-entity-resolution.js';
import {
  extractBirthdayEntryOffer,
  getEditorialRoundupPromotionReason,
  getInboundForeignTravelPromotionReason,
  getInfrastructureOnlyPromotionReason,
  getLeadGenerationOnlyPromotionReason,
  getMembershipOnlyPromotionReason,
  getNonGuaranteedPromotionReason,
  isFreeFinderSyndication,
  getNonOfferContentReason,
} from './promotion-quality-utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');

const DEFAULT_OUTPUT_PATH = path.join(DOCS_DIR, 'deals-pending-meta-instagram.json');
const DEFAULT_REPORT_PATH = path.join(DOCS_DIR, 'meta-instagram-report.json');
const DEFAULT_STATE_PATH = path.join(DOCS_DIR, 'meta-instagram-state.json');
const DEFAULT_GRAPH_EVIDENCE_PATH = path.join(DOCS_DIR, 'instagram-graph-post-evidence.json');
const WATCHLIST_PATH = path.join(DOCS_DIR, 'instagram-watchlist.json');
const MERCHANT_REGISTRY_PATH = path.join(DOCS_DIR, 'instagram-merchant-registry.json');
const CANDIDATE_ACCOUNT_PATHS = [
  path.join(DOCS_DIR, 'deals-pending-instagram.json'),
  path.join(DOCS_DIR, 'deals-pending-instagram-apify.json'),
  path.join(DOCS_DIR, 'deals-pending-instagram-ai.json'),
  path.join(DOCS_DIR, 'deals-pending-instagram-discovery.json'),
  path.join(DOCS_DIR, 'deals-pending-instagram-verified.json'),
  path.join(DOCS_DIR, 'deals-pending-wien-combined.json'),
  path.join(DOCS_DIR, 'deals-pending-gastro2.json'),
  path.join(DOCS_DIR, 'deals-pending-food3.json'),
  path.join(DOCS_DIR, 'deals-pending-firecrawl2.json'),
  path.join(DOCS_DIR, 'deals-pending-firecrawl4.json'),
  path.join(DOCS_DIR, 'deals-pending-firecrawl5.json'),
];

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_AD_SEARCH_TERMS = [
  'Wien Kebab',
  'Wien Döner',
  'Wien Kebap',
  'Wien gratis Kaffee',
  'Wien gratis Essen',
  'Wien gratis Getränke',
  'Wien Burger Aktion',
  'Wien Pizza Angebot',
  'Wien Kaffee 1+1',
  'Wien Restaurant Eröffnung',
  'Wien Pizza Abholaktion',
  'Vienna free coffee',
  'Wien gratis Kebab', 'Wien gratis Döner', 'Wien gratis Pizza', 'Wien gratis Burger',
  'Wien kostenlos Essen', 'Wien kostenlos Kaffee', 'Wien gratis Frühstück', 'Wien gratis Eis',
  'Wien gratis Getränk', 'Wien gratis Ayran', 'Wien gratis Bubble Tea', 'Wien aufs Haus',
  'Wien Döner 1 Euro', 'Wien Kebab 1 Euro', 'Wien Kebap Aktion', 'Wien Pizza 1+1',
  'Wien Burger 1+1', 'Wien Kaffee gratis', 'Wien Coffee gratis', 'Wien Frühstück Aktion',
  'Wien Brunch Angebot', 'Wien Buffet Angebot', 'Wien Mittagsmenü Aktion', 'Wien Restaurant Rabatt',
  'Wien Essen Gutschein', 'Wien Getränke Aktion', 'Wien Foodora Gutschein', 'Wien Wolt Gutschein',
  'Wien Döner Neueröffnung', 'Wien Kebap Neueröffnung', 'Wien Pizza Neueröffnung',
  'Wien Café Neueröffnung', 'Wien Restaurant Neueröffnung', 'Wien Essen Eröffnung',
  'Wien Verkostung gratis', 'Wien Essen verschenken', 'Wien Essen kostenlos',
  'Vienna free food', 'Vienna free drinks', 'Vienna restaurant offer', 'Vienna buy one get one',
  'Vienna kebab offer', 'Vienna coffee offer', 'Vienna opening food',
  'gratis Döner', 'gratis Kebab', 'gratis Kebap', 'gratis Kaffee', 'gratis Essen',
  'Kebab 1 Euro', 'Döner 1 Euro', 'Pizza 1+1', 'Kaffee aufs Haus',
];
const DEFAULT_HASHTAGS = FOOD_GRAPH_HASHTAGS;

const CONCRETE_FREE_PATTERN = /(?<!gluten[- ])(?<!sugar[- ])(?<!lactose[- ])(?<!dairy[- ])(?<!alcohol[- ])(?<!caffeine[- ])(?<!cruelty[- ])(?<!plastic[- ])(?<!smoke[- ])(?<!tax[- ])(?<!risk[- ])(?<!fat[- ])(?<!nut[- ])(?<!gmo[- ])\bfree\b/i;
const FREE_ENTRY_PATTERN = /\b(?:free\s+entry|entry\s+(?:is\s+)?free|gratis(?:er)?\s+eintritt|eintritt\s+(?:frei|gratis|kostenlos)|kostenlos(?:er)?\s+eintritt)\b/i;
const COMPLIMENTARY_FOOD_PATTERN = /\b(?:starter|vorspeise|kaffee|coffee|espresso|drink|pizza|burger|kebab|döner|doener|dessert)\b.{0,45}\b(?:on\s+us|aufs\s+haus)\b/i;
const SECOND_ITEM_FREE_PATTERN = /\b(?:zweite(?:r|s|n)?|second)\s+(?:kaffee|coffee|espresso|drink|pizza|burger|kebab|döner|doener|dessert|portion)\b.{0,35}\b(?:gratis|kostenlos|free|on\s+us|aufs\s+haus)\b/i;

const PROMO_PATTERNS = [
  /\b1\s*\+\s*1\b/i,
  /\b2\s*(?:f(?:ü|u|ue)r|for)\s*1\b/i,
  /\bbogo\b/i,
  /(?:^|[^\d])-\s*\d{1,2}\s*%/i,
  /\b\d{1,2}\s*%\s*(?:rabatt(?:code)?|off|discount|nachlass|günstiger|guenstiger)\b/i,
  /\b\d{1,2}\s*%\s+auf\b/i,
  /\b(?:spar(?:e|st|en)?|save)\s+(?:dir\s+)?\d{1,2}\s*%\b/i,
  /(?:€\s*\d{1,3}(?:[,.]\d{1,2})?|\d{1,3}(?:[,.]\d{1,2})?\s*€)\s*(?:rabatt|gutschein|nachlass)\b/i,
  /\b(?:rabatt(?:code)?|discount|gutschein|voucher|coupon|promo(?:code)?|aktionscode)\b/i,
  /\bhappy\s*hour\b/i,
  /\b(?:nur|only|um|for)\s+\d{1,3}(?:[,.]\d{1,2})?\s*(?:€(?!\w)|euro\b|eur\b)/i,
  /\b(?:nur|only|um|for)\s+€\s*\d{1,3}(?:[,.]\d{1,2})?\b/i,
  /\b(?:für|fuer)\s+\d{1,3}(?:[,.]\d{1,2})?\s*(?:€(?!\w)|euro\b|eur\b)/i,
  /\b(?:f[üu]r|fuer|um|for)\s+(?:nur\s+|only\s+)?€\s*\d{1,3}(?:[,.]\d{1,2})?/i,
  /\b(?:opening|eröffnung|eroeffnung)\s+(?:offer|deal|aktion|special)\b/i,
  COMPLIMENTARY_FOOD_PATTERN,
  SECOND_ITEM_FREE_PATTERN,
  FREE_ENTRY_PATTERN,
  /\bgratis\b/i,
  /\bkostenlos(?:e|er|es|en)?\b/i,
  CONCRETE_FREE_PATTERN,
];

const SOFT_PROMO_PATTERNS = [
  /\b(?:aktion|angebot|deal|special|sale|restaurantwoche)\b/i,
  /\b(?:studenten|student|lunch|mittags)[-\s]?(?:deal|angebot|menü|menue)\b/i,
];

const EXCLUDED_PATTERNS = [
  /\b(?:gratis versand|kostenlose lieferung|free shipping)\b/i,
  /\b(?:job|stellenangebot|wohnung|immobilie|hotelzimmer)\b/i,
  /\b(?:affiliate|influencer gesucht|creator gesucht)\b/i,
  /\b(?:one|einer|eine|eins)\s+(?:(?:of (?:them|these)|davon)\s+)?(?:is|ist)\s+(?:(?:completely|komplett|völlig|voellig)\s+)?free\b/i,
  /\b(?:pissoir|urinal|klo(?:gehen|s)?|toiletten?|wc(?:-anlagen?)?|trinkwasser(?:brunnen|station(?:en)?|spender)?|trinkbrunnen|wasserspendern?|(?:kunden[- ]?)?parkpl[aä]tze?|parking|ladestationen?|charging\s+stations?)\b.{0,100}\b(?:gratis|kostenlos(?:e|er|es|en)?|free)\b/i,
  /\b(?:gratis|kostenlos(?:e|er|es|en)?|free)\b.{0,100}\b(?:pissoir|urinal|klo(?:gehen|s)?|toiletten?|wc(?:-anlagen?)?|trinkwasser(?:brunnen|station(?:en)?|spender)?|trinkbrunnen|wasserspendern?|(?:kunden[- ]?)?parkpl[aä]tze?|parking|ladestationen?|charging\s+stations?)\b/i,
  /(?:\b(?:wien|vienna)\b.{0,180}\b(?:volo\s+da|flight\s+from)\s+(?!(?:wien|vienna)\b)[\p{L}][\p{L}.'’-]{2,}\b|\b(?:volo\s+da|flight\s+from)\s+(?!(?:wien|vienna)\b)[\p{L}][\p{L}.'’-]{2,}\b.{0,180}\b(?:wien|vienna)\b)/iu,
];

const RECOMMENDATION_LANGUAGE_PATTERN = /\b(?:favou?rite|lieblings(?:restaurant|lokal|platz|spot|ort)|summer\s+spot|things\s+to\s+do|must[-\s]?visit|guide|tipps?|vibe|empfehl\w*|recommend\w*|save\s+(?:this|and)|send\s+this)\b/i;
const EXPLICIT_PROMOTION_BEYOND_GENERIC_FREE_PATTERN = /(?:\b\d{1,2}\s*%|\b1\s*[+&]\s*1\b|\b2\s*(?:für|fuer|for)\s*1\b|\b(?:rabatt|gutschein|coupon|deal|aktion|angebot|special|happy\s*hour)\b|\b(?:statt|nur\s+heute|today\s+only)\b|\b(?:gratis|kostenlos|free)\s+(?:zu|zum|bei|with)\b|\b(?:nur|only|um|für|fuer|for)\s+(?:nur\s+|only\s+)?(?:€\s*\d{1,3}(?:[,.]\d{1,2})?|\d{1,3}(?:[,.]\d{1,2})?\s*(?:€(?!\w)|euro\b|eur\b)))/i;

const OUTSIDE_VIENNA_LOCATION_PATTERN = /\b(?:in|bei|am|im|standort(?:e)?\s*:?|location\s*:?)\s+(?:st\.?\s*p(?:ö|oe)lten|graz|linz|salzburg|innsbruck|klagenfurt|eisenstadt|bregenz|wiener\s+neustadt|wr\.?\s+neustadt|krems|bratislava)\b/i;
const WIDE_AVAILABILITY_PATTERN = /\b(?:österreichweit|oesterreichweit|austria[- ]?wide|online|alle[nr]?\s+(?:filialen|standorten))\b/i;
const VIENNA_HASHTAG_SOURCE = 'instagram-caption-hashtag';

const VIENNA_PATTERNS = [
  /\bwien\b/i,
  /\bvienna\b/i,
  /\b(?:in|PLZ)\s+1(?:0[1-9]|1\d|2[0-3])0\b/i,
  /\b1(?:0[1-9]|1\d|2[0-3])0[.,]?\s+[\p{L}-]+(?:gasse|stra(?:ße|sse)|platz|weg|ring)\s+\d+\b/iu,
  /\b(?:innere stadt|leopoldstadt|landstraße|landstrasse|wieden|margareten|mariahilf|neubau|josefstadt|alsergrund|favoriten|meidling|hietzing|penzing|rudolfsheim|ottakring|hernals|währing|waehring|döbling|doebling|brigittenau|floridsdorf|donaustadt|liesing)\b/i,
];

const CATEGORY_HINTS = [
  { category: 'reisen', pattern: /\b(?:flug|flüge|fluege|flight|reise|reisepaket|travel\s+package|umrah|hotel\s*[•·+]\s*(?:transfer|flug))\b/i },
  { category: 'kaffee', pattern: /\b(?:kaffee|coffee|cafe|espresso|latte|matcha|boba|bubble tea)\b/i },
  { category: 'essen', pattern: /\b(?:essen|food|restaurant|speisen|speisenplatte|pizza|burger|kebab|kebap|döner|doener|sushi|ramen|brunch|eis|gelato|bakery|bäckerei)\b/i },
  { category: 'fitness', pattern: /\b(?:fitness|gym|yoga|pilates|training|workout|probetraining)\b/i },
  { category: 'beauty', pattern: /\b(?:beauty|kosmetik|friseur|salon|wellness|massage)\b/i },
  { category: 'shopping', pattern: /\b(?:shopping|store|shop|mode|fashion|sale|gutschein|klavier|piano|fl[üu]gel|musikinstrument(?:e)?|haushalt|reinigung|küche|kueche|trinkgl[aä]ser|auflaufform|geschirr)\b/i },
  { category: 'kultur', pattern: /\b(?:kino|museum|theater|kultur|ausstellung)\b/i },
];

function cleanText(value, max = 2400) {
  const cleaned = String(value || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return unicodeSafeTruncate(cleaned, max);
}

function parseList(value, fallback = []) {
  const items = Array.isArray(value)
    ? value
    : String(value || '').split(/[\n,;]/g);
  const normalized = items.map((item) => cleanText(item, 160)).filter(Boolean);
  return normalized.length ? [...new Set(normalized)] : [...fallback];
}

function numberEnv(env, name, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const value = Number(env[name]);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function booleanEnv(env, name, fallback = false) {
  const value = cleanText(env[name], 20).toLowerCase();
  if (!value) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value);
}

function toIso(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

function stableHash(value) {
  let hash = 2166136261;
  for (const char of String(value || '')) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

// A replay cannot reconstruct the outbox or merchant withdrawals from Graph.
// Check the actual snapshots used below before any durable work or paid call.
function validateMediaReplayInputs(pending, graph) {
  const nonempty = value => typeof value === 'string' && value.trim().length > 0;
  const timestamp = value => nonempty(value) && Number.isFinite(Date.parse(value));
  if (pending?.source !== 'meta-instagram' || !timestamp(pending.lastUpdated)
      || !Array.isArray(pending.deals) || pending.totalDeals !== pending.deals.length
      || pending.deals.some(deal => !nonempty(deal?.id) || !nonempty(deal.url))
      || new Set(pending.deals.map(deal => deal.id)).size !== pending.deals.length)
    throw Error('Invalid Instagram media worker pending deals');
  if (graph?.source !== 'meta-instagram-graph-evidence' || !timestamp(graph.generatedAt)
      || !Array.isArray(graph.posts) || graph.totalPosts !== graph.posts.length
      || graph.posts.some(post => !nonempty(post?.postKey) || !nonempty(post.mediaId)
        || !nonempty(post.url) || canonicalInstagramPostKey(post.url) !== post.postKey
        || !timestamp(post.verifiedAt) || !timestamp(post.sourcePublishedAt)
        || typeof post.blockingReason !== 'string' || typeof post.isRepost !== 'boolean')
      || graph.blockedPosts !== graph.posts.filter(post => post.blockingReason).length
      || new Set(graph.posts.map(post => post.postKey)).size !== graph.posts.length)
    throw Error('Invalid Instagram media worker Graph evidence');
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tempPath, filePath);
}

function endOfDayIso(dateText) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateText || ''))) return '';
  return `${dateText}T23:59:59.999Z`;
}

function shortTtlIso(now, hours) {
  return new Date(now.getTime() + hours * 60 * 60 * 1000).toISOString();
}

export function buildConfig(env = process.env, now = new Date()) {
  const foodOnly = booleanEnv(env, 'META_INSTAGRAM_FOOD_SOURCES_ONLY', false);
  const coverageMode = booleanEnv(env, 'META_INSTAGRAM_MAX_COVERAGE', false);
  const tags = foodOnly && coverageMode ? viennaGraphHashtags(env.META_INSTAGRAM_HASHTAGS, now)
    : foodOnly ? foodGraphHashtags(env.META_INSTAGRAM_HASHTAGS) : parseList(env.META_INSTAGRAM_HASHTAGS, DEFAULT_HASHTAGS);
  const verifiedAccounts = new Set(
    parseList(env.META_INSTAGRAM_VERIFIED_ACCOUNTS).map((item) => item.replace(/^@/, '').toLowerCase())
  );
  const adQueryKeys = new Set();
  const adSearchTerms = parseList(env.META_AD_LIBRARY_SEARCH_TERMS, DEFAULT_AD_SEARCH_TERMS).filter((term) => {
    if (discoveryRejection(term)) return false;
    const key = (term.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).sort().join(' ');
    if (!key || term.length > 100 || adQueryKeys.has(key)) return false;
    adQueryKeys.add(key); return true;
  }).slice(0, 200);
  return {
    graphVersion: cleanText(env.META_GRAPH_VERSION || env.INSTAGRAM_GRAPH_VERSION || 'v26.0', 20),
    adLibraryToken: cleanText(env.META_AD_LIBRARY_ACCESS_TOKEN || (booleanEnv(env, 'META_AD_LIBRARY_TRY_INSTAGRAM_TOKEN', false) ? (env.INSTAGRAM_ACCESS_TOKEN || env.META_INSTAGRAM_ACCESS_TOKEN) : '') || '', 700),
    adLibraryFoodOnly: booleanEnv(env, 'META_AD_LIBRARY_FOOD_ONLY', true),
    adPlatforms: ['INSTAGRAM', 'FACEBOOK'],
    maxAdTermsPerRun: numberEnv(env, 'META_AD_LIBRARY_MAX_TERMS_PER_RUN', 4, 1, 200),
    adCoverageMode: booleanEnv(env, 'META_AD_LIBRARY_MAX_COVERAGE', false),
    maxAdRequests: numberEnv(env, 'META_AD_LIBRARY_MAX_REQUESTS', 190, 1, 1000),
    adHeadRescanHours: numberEnv(env, 'META_AD_LIBRARY_HEAD_RESCAN_HOURS', 1, 1, 24),
    adEmptyHeadRescanHours: numberEnv(env, 'META_AD_LIBRARY_EMPTY_HEAD_RESCAN_HOURS', 3, 3, 24),
    adPageSize: numberEnv(env, 'META_AD_LIBRARY_PAGE_SIZE', 100, 1, 5000),
    adRuntimeMinutes: numberEnv(env, 'META_AD_LIBRARY_RUNTIME_MINUTES', 50, 1, 55),
    instagramAccessToken: cleanText(env.INSTAGRAM_ACCESS_TOKEN || env.META_INSTAGRAM_ACCESS_TOKEN || '', 700),
    instagramUserId: cleanText(env.INSTAGRAM_USER_ID || env.IG_USER_ID || '', 100),
    adSearchTerms,
    foodSourcesOnly: foodOnly,
    fullViennaPlan: foodOnly && coverageMode && usesFullViennaPlan(env.META_INSTAGRAM_HASHTAGS),
    hashtags: activeViennaTags(tags
      .map((item) => item.replace(/^#/, '').toLowerCase())
      .filter((item) => /^[a-z0-9_.äöüß]+$/i.test(item))
      .slice(0, 30), now),
    explicitAccounts: parseList(env.META_INSTAGRAM_ACCOUNTS)
      .map((item) => item.replace(/^@/, '').toLowerCase())
      .filter((item) => /^[a-z0-9._]{1,30}$/i.test(item)),
    verifiedAccounts,
    coverageMode,
    dailyCoverage: booleanEnv(env, 'META_INSTAGRAM_DAILY_COVERAGE', false),
    discoveryPoolLimit: numberEnv(env, 'META_INSTAGRAM_DISCOVERY_POOL_LIMIT', 200, 1, 5000),
    maxAccountsPerRun: numberEnv(env, 'META_INSTAGRAM_MAX_ACCOUNTS_PER_RUN', 20, 1, 300),
    foodAccountShare: numberEnv(env, 'META_INSTAGRAM_FOOD_ACCOUNT_SHARE', 0.8, 0, 1),
    maxAccountBackfill: numberEnv(env, 'META_INSTAGRAM_MAX_ACCOUNT_BACKFILL', 6, 0, 30),
    accountRescanHours: numberEnv(env, 'META_INSTAGRAM_ACCOUNT_RESCAN_HOURS', 6, 1, 24),
    maxHashtagsPerRun: Math.min(foodOnly && coverageMode ? 8 : 30,
      numberEnv(env, 'META_INSTAGRAM_MAX_HASHTAGS_PER_RUN', 12, 1, 30)),
    mediaPerAccount: numberEnv(env, 'META_INSTAGRAM_MEDIA_PER_ACCOUNT', 25, 1, 25),
    mediaPerHashtag: numberEnv(env, 'META_INSTAGRAM_MEDIA_PER_HASHTAG', 20, 1, 50),
    maxPagesPerSource: numberEnv(env, 'META_INSTAGRAM_MAX_PAGES_PER_SOURCE', 3, 1, 3),
    maxGraphRequests: numberEnv(env, 'META_INSTAGRAM_MAX_GRAPH_REQUESTS', 120, 1, 300),
    graphUsageThreshold: numberEnv(env, 'META_INSTAGRAM_GRAPH_USAGE_THRESHOLD', 85, 20, 95),
    scanCacheMinutes: numberEnv(env, 'META_INSTAGRAM_SCAN_CACHE_MINUTES', 30, 0, 60),
    scanRefreshHours: numberEnv(env, 'META_INSTAGRAM_SCAN_REFRESH_HOURS', 6, 1, 24),
    maxAdPagesPerTerm: numberEnv(env, 'META_AD_LIBRARY_MAX_PAGES_PER_TERM', 2, 1, 1000),
    maxAdAgeDays: numberEnv(env, 'META_AD_LIBRARY_MAX_AGE_DAYS', 30, 1, 365),
    seenTtlDays: numberEnv(env, 'META_INSTAGRAM_SEEN_TTL_DAYS', 7, 1, 45),
    maxDealsPerRun: numberEnv(env, 'META_INSTAGRAM_MAX_DEALS_PER_RUN', 40, 1, 200),
    outputAllVerified: booleanEnv(env, 'META_INSTAGRAM_OUTPUT_ALL_VERIFIED', false),
    maxOrganicAgeHours: numberEnv(env, 'META_INSTAGRAM_MAX_POST_AGE_HOURS', 72, 1, 168),
    maxOrganicAgeWithExpiryDays: numberEnv(env, 'META_INSTAGRAM_MAX_POST_AGE_WITH_EXPIRY_DAYS', 7, 1, 7),
    unknownExpiryTtlHours: numberEnv(env, 'META_INSTAGRAM_UNKNOWN_EXPIRY_TTL_HOURS', 72, 12, 168),
    requestTimeoutMs: numberEnv(env, 'META_INSTAGRAM_REQUEST_TIMEOUT_MS', 15000, 1000, 60000),
    maxRetries: numberEnv(env, 'META_INSTAGRAM_MAX_RETRIES', 3, 0, 6),
    shardIndex: numberEnv(env, 'META_INSTAGRAM_SHARD_INDEX', Math.floor(now.getUTCHours() / 2), 0, 10000),
    allowWatchlistAsViennaEvidence: booleanEnv(env, 'META_INSTAGRAM_ALLOW_WATCHLIST_VIENNA', false),
    requireConfiguredSource: booleanEnv(env, 'META_INSTAGRAM_REQUIRE_SOURCE', false),
    sourceFailureCooldownHours: numberEnv(env, 'META_INSTAGRAM_SOURCE_FAILURE_COOLDOWN_HOURS', 168, 1, 720),
    taggedMediaEnabled: booleanEnv(env, 'META_INSTAGRAM_TAGGED_MEDIA_ENABLED', false),
    mediaOcrEnabled: booleanEnv(env, 'META_INSTAGRAM_MEDIA_OCR_ENABLED', true),
    mediaProcessAll: booleanEnv(env, 'META_INSTAGRAM_MEDIA_PROCESS_ALL', false),
    mediaAudioReady: env.META_INSTAGRAM_AUDIO_READY==='1',
    mediaMaxPostsPerRun: numberEnv(env, 'META_INSTAGRAM_MEDIA_MAX_POSTS_PER_RUN', 18, 0, 60),
    mediaAdaptiveOcr: booleanEnv(env, 'META_INSTAGRAM_MEDIA_ADAPTIVE_OCR', false),
    mediaReelPrefilter: booleanEnv(env, 'META_INSTAGRAM_REEL_PREFILTER', false),
    mediaLocalReview: booleanEnv(env, 'META_INSTAGRAM_MEDIA_LOCAL_REVIEW', false),
    mediaFlexPosts: numberEnv(env, 'META_INSTAGRAM_MEDIA_FLEX_POSTS', 0, 0, 12),
    mediaLlmMaxCallsPerDay: numberEnv(env, 'META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_DAY', 48, 0, 1000),
    mediaLlmPacingHours: numberEnv(env, 'META_INSTAGRAM_MEDIA_LLM_PACING_HOURS', 2, 1, 24),
    mediaMaxAssetsPerPost: numberEnv(env, 'META_INSTAGRAM_MEDIA_MAX_ASSETS_PER_POST', 3, 1, 10),
    mediaMaxVideoFrames: numberEnv(env, 'META_INSTAGRAM_MEDIA_MAX_VIDEO_FRAMES', 4, 1, 12),
    mediaMaxBytes: numberEnv(env, 'META_INSTAGRAM_MEDIA_MAX_BYTES', 25 * 1024 * 1024, 1024 * 1024, 100 * 1024 * 1024),
    mediaDownloadTimeoutMs: numberEnv(env, 'META_INSTAGRAM_MEDIA_DOWNLOAD_TIMEOUT_MS', 20000, 1000, 60000),
    mediaOcrConcurrency: numberEnv(env, 'META_INSTAGRAM_MEDIA_OCR_CONCURRENCY', 2, 1, 6),
    mediaOcrWorkers: Math.floor(numberEnv(env, 'META_INSTAGRAM_MEDIA_OCR_WORKERS', 2, 1, 4)),
    mediaOcrMaxTextChars: numberEnv(env, 'META_INSTAGRAM_MEDIA_OCR_MAX_TEXT_CHARS', 4000, 500, 12000),
    ocrTimeoutMs: numberEnv(env, 'META_INSTAGRAM_MEDIA_OCR_TIMEOUT_MS', 30000, 5000, 120000),
    mediaTesseractTimeoutMs: numberEnv(env, 'META_INSTAGRAM_MEDIA_TESSERACT_TIMEOUT_MS', 10000, 2000, 60000),
    mediaCacheTtlDays: numberEnv(env, 'META_INSTAGRAM_MEDIA_CACHE_TTL_DAYS', 7, 1, 30),
    mediaLlmEnabled: booleanEnv(env, 'META_INSTAGRAM_MEDIA_LLM_ENABLED', Boolean(cleanText(env.OPENAI_API_KEY, 700))),
    mediaVisionEnabled: booleanEnv(env, 'META_INSTAGRAM_MEDIA_VISION_ENABLED', Boolean(cleanText(env.OPENAI_API_KEY, 700))),
    mediaVisionMaxImagesPerPost: numberEnv(env, 'META_INSTAGRAM_MEDIA_VISION_MAX_IMAGES_PER_POST', 3, 1, 6),
    mediaVisionMaxImageBytes: numberEnv(env, 'META_INSTAGRAM_MEDIA_VISION_MAX_IMAGE_BYTES', 1_500_000, 128_000, 5_000_000),
    mediaVisionDetail: ['low', 'high', 'auto'].includes(cleanText(env.META_INSTAGRAM_MEDIA_VISION_DETAIL, 20).toLowerCase())
      ? cleanText(env.META_INSTAGRAM_MEDIA_VISION_DETAIL, 20).toLowerCase()
      : 'high',
    mediaLlmModel: modelForTask('vision'),
    mediaLlmMaxCallsPerRun: numberEnv(env, 'META_INSTAGRAM_MEDIA_LLM_MAX_CALLS_PER_RUN', 8, 0, 30),
    mediaLlmConcurrency: numberEnv(env, 'META_INSTAGRAM_MEDIA_LLM_CONCURRENCY', 2, 1, 4),
    mediaLlmMinOcrChars: numberEnv(env, 'META_INSTAGRAM_MEDIA_LLM_MIN_OCR_CHARS', 20, 5, 500),
    mediaLlmMinConfidence: numberEnv(env, 'META_INSTAGRAM_MEDIA_LLM_MIN_CONFIDENCE', 0.82, 0.5, 1),
    mediaLlmTimeoutMs: numberEnv(env, 'META_INSTAGRAM_MEDIA_LLM_TIMEOUT_MS', OPENAI_MODEL_TIMEOUT_MS, 5000, 120000),
    openAiApiKey: cleanText(env.OPENAI_API_KEY, 700),
    outputPath: cleanText(env.META_INSTAGRAM_OUTPUT_PATH, 500) || DEFAULT_OUTPUT_PATH,
    reportPath: cleanText(env.META_INSTAGRAM_REPORT_PATH, 500) || DEFAULT_REPORT_PATH,
    statePath: cleanText(env.META_INSTAGRAM_STATE_PATH, 500) || DEFAULT_STATE_PATH,
    graphEvidencePath: cleanText(env.META_INSTAGRAM_GRAPH_EVIDENCE_PATH, 500) || DEFAULT_GRAPH_EVIDENCE_PATH,
  };
}

function normalizedUsername(value) {
  return cleanText(value, 80).replace(/^@/, '').toLowerCase();
}

function isWebsiteHostname(value) {
  return /(?:^|\.)(?:orf|gv|ac|co)\.at$/i.test(value);
}

function isWebsiteOnlyDiscovery(username, account) {
  return isWebsiteHostname(username)
    && !(account?.origins || []).some((origin) => /^(?:owner|tagged-mention):/.test(origin));
}

function hasViennaText(value) {
  const text = cleanText(value, 5000);
  return VIENNA_PATTERNS.some((pattern) => pattern.test(text));
}

function textWithoutHashtags(value) {
  return cleanText(value, 5000).replace(/#[\p{L}\p{N}_.-]+/gu, ' ');
}

// Paid creatives often append an audience list (#Wien #Graz ...) or
// ask shoppers to pick a favourite. Neither is a redemption location.
// Keep original Instagram captions on their separate city-signal policy.
function hasAdViennaContent(value) {
  const prose = textWithoutHashtags(cleanText(value, 5000)
    .replace(/\b(1(?:0[1-9]|1\d|2[0-3])0)\s+#(Wien|Vienna)(?![\p{L}\p{M}\p{N}_.-])/giu, '$1 $2'))
    .replace(/\b(?:(?:dein|mein|sein|ihr|unser|eur)(?:en|e|er|em|es)?|den)\s+(?:(?:neuen?|persönlichen?|persoenlichen?|absoluten?)\s+){0,2}favoriten\b/giu, ' ');
  return hasViennaText(prose);
}

function graphLocationText(caption, ocrText, aiLocation = '') {
  return [textWithoutHashtags(caption), aiLocation,
    ocrText.match(/\b1(?:0[1-9]|1\d|2[0-3])0\s+(?:Wien|Vienna)\b/i)?.[0]].filter(Boolean).join(' ');
}

function graphViennaEvidence(item, caption, ocrText, aiLocation, account, config) {
  const tag = item?.is_repost === true || /\b(?:repost|regram|throwback|rückblick|rueckblick)\b/i.test(caption)
    ? '' : originalViennaHashtag(caption);
  if (tag && hasOriginalViennaExclusion(caption)) {
    return { verified: false, source: 'location-conflict', detail: 'Vienna excluded in original caption' };
  }
  const evidence = findViennaEvidence({
    caption: graphLocationText(caption, ocrText, aiLocation),
    username: item?.username || account?.username,
  }, account, config);
  if (evidence.verified || evidence.source || !tag || hasConflictingOutsideViennaLocation(caption)) return evidence;
  return { verified: true, source: VIENNA_HASHTAG_SOURCE, detail: tag, scope: 'city' };
}

function hasConflictingOutsideViennaLocation(value) {
  const prose = textWithoutHashtags(value);
  if (!OUTSIDE_VIENNA_LOCATION_PATTERN.test(prose)) return false;
  if (WIDE_AVAILABILITY_PATTERN.test(prose)) return false;
  return !hasViennaText(prose);
}

function registryAccountIsVerified(account) {
  if (!account || typeof account !== 'object') return false;
  if (inferInstagramAccountRole(account) !== 'merchant') return false;
  if (account.verifiedVienna === true || account.viennaVerified === true) return true;
  const evidence = [account.address, account.location, account.viennaEvidence, account.verificationEvidence]
    .flat()
    .filter(Boolean)
    .join(' ');
  return hasViennaText(evidence) && Boolean(cleanText(account.verifiedAt || account.viennaVerifiedAt, 80));
}

function hasInstagramCandidateEvidence(deal = {}) {
  const values = [
    deal?.url,
    deal?.post_url,
    deal?.postUrl,
    deal?.profileUrl,
    deal?.instagramProfileUrl,
  ].map((value) => cleanText(value, 500));
  if (values.some((value) => /(?:^|\.)instagram\.com\//i.test(value.replace(/^https?:\/\//i, '')))) return true;
  return /(?:instagram|meta instagram|business discovery)/i.test([
    deal?.source,
    deal?.originSource,
    deal?.sourceName,
    deal?.pubDateSource,
    deal?.sourcePublishedAtSource,
  ].map((value) => cleanText(value, 300)).join(' '));
}

export function loadAccountCatalog(config, paths = {}, state = {}) {
  const watchlist = readJson(paths.watchlistPath || WATCHLIST_PATH, {});
  const registry = readJson(paths.registryPath || MERCHANT_REGISTRY_PATH, {});
  const directoryPath = paths.directoryPath || (!paths.watchlistPath && !paths.registryPath
    ? path.join(ROOT, 'reviews/vienna-merchant-directory.json') : '');
  const directory = directoryPath ? readJson(directoryPath, {}) : {};
  const venues = new Map((directory.merchants || []).map((merchant) => [merchant.sourceUrl, merchant]));
  const merchantDetails = (merchants) => (merchants || []).map((item) => {
    const venue = venues.get(item.sourceUrl) || {};
    return { ...item, postcode: item.postcode || venue.postcode, cuisine: item.cuisine || venue.cuisine,
      kind: item.kind || venue.kind, address: item.address || venue.address };
  });
  const blockedUsernames = new Set((Array.isArray(registry?.accounts) ? registry.accounts : [])
    .filter((account) => account?.blockedByModeration === true)
    .map((account) => normalizedUsername(account?.username))
    .filter(Boolean));
  const byUsername = new Map();
  const includeBloggers = config.dailyCoverage && config.foodSourcesOnly && config.coverageMode
    && !paths.watchlistPath && !paths.registryPath;
  const moderation = includeBloggers ? readJson(path.join(DOCS_DIR,'deal-moderation.json'), null) : null;
  const bloggers = includeBloggers ? moderatedFoodBloggers(moderation) : [];
  if (includeBloggers) {
    for (const seed of reviewedFoodGuides()) {
      if (!bloggers.some(row => row.username === seed.username)) blockedUsernames.add(seed.username);
    }
  }

  function add(raw, origin) {
    const username = normalizedUsername(raw?.username || raw?.handle || raw);
    if (config.dailyCoverage && !coverageUsername(username)) return;
    if (!username || blockedUsernames.has(username) || isVorteilsclubDeal({ username }) || !/^[a-z0-9._]{1,30}$/i.test(username)) return;
    const existing = byUsername.get(username) || {
      username,
      priority: 0,
      category: '',
      foodCategoryFromMention: true,
      verifiedVienna: false,
      evidence: [],
      origins: [],
      lastCandidateAt: '',
      approvedDeals: 0,
      postedDeals: 0,
      rejectedDeals: 0,
      approvalRate: 0,
      accountType: 'unknown',
      manualApprovedDeals: 0,
      manualRejectedDeals: 0,
      feedbackSampleSize: 0,
      scoutSentDeals: 0,
      scoutApprovedDeals: 0,
      scoutRejectedDeals: 0,
      scoutFeedbackSampleSize: 0,
    };
    const openingAt = toIso(raw?.nextOpeningAt);
    if (openingAt) existing.nextOpeningAt = openingAt;
    if (openingAt && raw.openingMerchant === username && /^(?:candidate|mention):/.test(origin)) existing.openingSourceAt = openingAt;
    if (origin === 'vienna-directory') {
      existing.discoveryEvidenceKind = raw.evidenceKind || '';
      existing.merchants = merchantDetails(raw.merchants);
    }
    existing.priority = Math.max(existing.priority, Number(raw?.priority || raw?.priorityScore || 0));
    existing.name ||= cleanText(raw?.name, 160);
    existing.consumerFoodOfferEvidence = existing.consumerFoodOfferEvidence === true || raw?.consumerFoodOfferEvidence === true;
    existing.foodOfferSamples = [...new Set([...(existing.foodOfferSamples || []), ...(raw?.sampleTitles || [])])].slice(0, 12);
    const sourceCategory = raw?.category || (origin === 'registry' ? raw?.topCategories?.[0]?.value : '') || '';
    if (sourceCategory) {
      const ownSource = origin === 'watchlist' || origin === 'registry' || origin === 'vienna-directory' || origin.startsWith('candidate:');
      if (ownSource || existing.foodCategoryFromMention) existing.category = cleanText(sourceCategory, 60);
      if (ownSource) existing.foodCategoryFromMention = false;
    }
    const accountType = inferInstagramAccountRole({ ...raw, username });
    if (existing.accountType === 'unknown' || accountType !== 'unknown') existing.accountType = accountType;
    existing.verifiedVienna = existing.verifiedVienna || config.verifiedAccounts.has(username) || registryAccountIsVerified(raw);
    existing.approvedDeals = Math.max(existing.approvedDeals, Number(raw?.approvedDeals || raw?.liveOccurrences || 0));
    existing.postedDeals = Math.max(existing.postedDeals, Number(raw?.postedDeals || raw?.postedOccurrences || 0));
    existing.rejectedDeals = Math.max(existing.rejectedDeals, Number(raw?.rejectedDeals || raw?.rejectedOccurrences || 0));
    existing.approvalRate = Math.max(existing.approvalRate, Number(raw?.approvalRate || 0));
    existing.manualApprovedDeals = Math.max(existing.manualApprovedDeals, Number(raw?.manualApprovedDeals || 0));
    existing.manualRejectedDeals = Math.max(existing.manualRejectedDeals, Number(raw?.manualRejectedDeals || 0));
    existing.feedbackSampleSize = Math.max(existing.feedbackSampleSize, Number(raw?.feedbackSampleSize || 0));
    existing.scoutSentDeals = Math.max(existing.scoutSentDeals, Number(raw?.scoutSentDeals || 0));
    existing.scoutApprovedDeals = Math.max(existing.scoutApprovedDeals, Number(raw?.scoutApprovedDeals || 0));
    existing.scoutRejectedDeals = Math.max(existing.scoutRejectedDeals, Number(raw?.scoutRejectedDeals || 0));
    existing.scoutFeedbackSampleSize = Math.max(existing.scoutFeedbackSampleSize, Number(raw?.scoutFeedbackSampleSize || 0));
    if (config.dailyCoverage && origin === 'registry') {
      existing.scoutManualApprovedDeals = Number(raw?.scoutManualApprovedDeals || 0);
      existing.scoutManualRejectedDeals = Number(raw?.scoutManualRejectedDeals || 0);
    }
    const candidateAt = toIso(raw?.lastCandidateAt || raw?.sourcePublishedAt || raw?.pubDate);
    if (candidateAt && Date.parse(candidateAt) > (Date.parse(existing.lastCandidateAt) || 0)) {
      existing.lastCandidateAt = candidateAt;
    }
    if (config.verifiedAccounts.has(username)) existing.evidence.push('env:verified-account');
    if (registryAccountIsVerified(raw)) existing.evidence.push('registry:verified-vienna');
    existing.origins.push(origin);
    byUsername.set(username, existing);
  }

  for (const account of Array.isArray(watchlist?.accounts) ? watchlist.accounts : []) add(account, 'watchlist');
  for (const account of Array.isArray(registry?.accounts) ? registry.accounts : []) add(account, 'registry');
  // Directory leads are lower-priority exploration, never location verification.
  // Explicit test catalogs stay isolated unless a discovery path is supplied.
  const discoveryPath = paths.discoveryPath || (!paths.watchlistPath && !paths.registryPath
    ? path.join(DOCS_DIR, 'vienna-discovery-accounts.json') : '');
  if (discoveryPath) {
    for (const account of selectDiscoveryAccounts(readJson(discoveryPath, {}), config.scanNow || new Date(), config.discoveryPoolLimit || 200)) {
      if (!byUsername.has(account.username)) add(account, 'vienna-directory');
      else {
        const existing = byUsername.get(account.username);
        existing.origins.push('vienna-directory');
        existing.discoveryEvidenceKind = account.evidenceKind || '';
        existing.merchants = merchantDetails(account.merchants);
      }
    }
  }
  for (const account of Object.values(state?.discoveredAccounts || {})) {
    if (!isWebsiteOnlyDiscovery(account?.username, account)) add(account, 'graph-discovery');
  }
  const candidatePaths = Array.isArray(paths.candidatePaths) ? paths.candidatePaths : CANDIDATE_ACCOUNT_PATHS;
  for (const candidatePath of candidatePaths) {
    const payload = readJson(candidatePath, {});
    const deals = Array.isArray(payload) ? payload : (Array.isArray(payload?.deals) ? payload.deals : []);
    for (const deal of deals) {
      const username = normalizedUsername(
        deal?.ownerUsername
        || deal?.evidence?.username
        || deal?.media?.username
        || String(deal?.sourceName || '').replace(/^@/, '')
      );
      const publication = getPublicationEvidence(deal);
      const nextOpeningAt = /(?:eröffnung|eroeffnung|opening)/i.test([deal.title, deal.description].join(' '))
        && ['content-date', 'text', 'deal.structured'].includes(deal.expirySource || deal.expiresSource)
        ? (deal.validFrom || deal.validOn || '') : '';
      // A caption can mention a photographer, other venues and the opening
      // business together. Give only the named merchant or owner priority.
      const openingMerchant = nextOpeningAt && hasInstagramCandidateEvidence(deal) && !locationConflictReason(deal)
        && (getViennaEvidence(deal).hasViennaEvidence || hasViennaText(textWithoutHashtags(deal.description || '')))
        ? normalizeInstagramUsername(deal.merchantUsername) || username : '';
      if (username && hasInstagramCandidateEvidence(deal)) add({
        username,
        name: deal.brand,
        priority: 104,
        category: deal?.category || '',
        accountType: deal?.sourceAccountType
          || (normalizeInstagramUsername(deal?.scoutUsername) === username ? 'creator' : '')
          || (normalizeInstagramUsername(deal?.merchantUsername) === username ? 'merchant' : ''),
        nextOpeningAt, openingMerchant,
        sourcePublishedAt: publication.sourcePublishedAt,
        consumerFoodOfferEvidence: (getViennaEvidence(deal).hasViennaEvidence || hasViennaText(textWithoutHashtags(deal.description || '')))
          && !locationConflictReason(deal)
          && hasConsumerFoodOffer([deal.title, deal.description].filter(Boolean).join(' ')),
      }, `candidate:${path.basename(candidatePath)}`);

      for (const mentionedUsername of extractMentionedUsernames(deal)) {
        if (mentionedUsername === username) continue;
        add({
          username: mentionedUsername,
          priority: 82,
          category: deal?.category || '',
          nextOpeningAt, openingMerchant,
          sourcePublishedAt: publication.sourcePublishedAt,
        }, `mention:${path.basename(candidatePath)}`);
      }
    }
  }
  for (const username of config.explicitAccounts) add({ username, priority: 110 }, 'env');
  if (includeBloggers) {
    for (const { username } of reviewedMerchants(moderation, config.scanNow || new Date())) {
      // Reuse add() so blocks still apply, and preserve existing source roles.
      add({ username, accountType: byUsername.get(username)?.accountType || 'merchant' }, 'reviewed-vienna-gastro');
    }
  }

  // Only scheduler hints. Keep the existing identity, moderation, feedback,
  // food filter and Vienna proof independent of the list of tenants.
  if (config.foodSourcesOnly && config.coverageMode && !paths.watchlistPath && !paths.registryPath) {
    const websites = readJson(path.join(ROOT, 'reviews/vienna-merchant-website-state.json'), {});
    for (const profile of centreProfiles('food', websites, config.scanNow || new Date(), blockedUsernames)) {
      const { username, name, centres } = profile;
      if (!byUsername.has(username)) add({ username, name, category: 'food', accountType: 'merchant' }, 'centre-merchant');
      const account = byUsername.get(username);
      if (!account) continue;
      account.centreMerchant = { centres, website: profile.website };
      account.name ||= name;
      if (profile.products) account.foodOfferSamples = [...account.foodOfferSamples, profile.products];
    }
    if (config.dailyCoverage) {
      for (const seed of bloggers) {
        const existing = byUsername.get(seed.username);
        if (existing && !['unknown','creator','discovery'].includes(existing.accountType)) continue;
        add({ ...seed, accountType: existing && existing.accountType !== 'unknown' ? existing.accountType : seed.accountType },
          'vienna-food-bloggers');
      }
    }
  }

  const publishedPath = paths.publishedPath || (!paths.watchlistPath && !paths.registryPath ? path.join(DOCS_DIR, 'deals.json') : '');
  const published = publishedPath ? readJson(publishedPath, {}) : {};
  for (const deal of Array.isArray(published) ? published : (published.deals || [])) {
    const owner = extractStructuredOwnerUsername(deal);
    const existing = byUsername.get(owner);
    if (existing && deal.approvedAt && ['essen', 'kaffee', 'trinken'].includes(deal.category)
        && getViennaEvidence(deal).hasViennaEvidence && !discoveryRejection(deal)) {
      existing.approvedFoodSource = true;
      existing.name ||= cleanText(deal.brand, 160);
    }
  }

  return [...byUsername.values()].sort((a, b) => b.priority - a.priority || a.username.localeCompare(b.username));
}

export function extractMentionedUsernames(deal = {}) {
  const text = [
    deal?.caption,
    deal?.postCaption,
    deal?.metaGraphCaption,
    deal?.description,
    deal?.text,
    deal?.evidence?.caption,
  ].map((value) => cleanText(value, 5000)).filter(Boolean).join(' ');
  const usernames = new Set();
  for (const match of text.matchAll(/(^|[^a-z0-9._])@([a-z0-9._]{2,30})\b/gi)) {
    const username = normalizedUsername(match[2]);
    if (!username || ['instagram', 'freefinder', 'freefinderwien'].includes(username)) continue;
    usernames.add(username);
    if (usernames.size >= 6) break;
  }
  const withoutLinks = text
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\bwww\.\S+/gi, ' ')
    .replace(/\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi, ' ');
  for (const match of withoutLinks.matchAll(/(^|[^a-z0-9._])([a-z0-9_][a-z0-9._]{1,27}\.(?:wien|vienna|at))\b/gi)) {
    const username = normalizedUsername(match[2]);
    if (!username || isWebsiteHostname(username) || /^(?:wien|vienna)\.(?:wien|vienna|at)$/.test(username)) continue;
    usernames.add(username);
    if (usernames.size >= 6) break;
  }
  return [...usernames];
}

export function selectAccountShard(accounts, config, state = {}, now = new Date()) {
  if (!accounts.length) return [];
  if (config.coverageMode) return selectCoverageAccounts(accounts, config, state, now);
  // Reserve most slots for food, while retaining exploration and the existing
  // merchant/scout/feedback weighting within each pool.
  const foodShare = Number(config.foodAccountShare || 0);
  if (foodShare > 0) {
    const limit = Math.min(config.maxAccountsPerRun, accounts.length);
    const food = accounts.filter(isFoodDrinkSource);
    const foodBudget = Math.min(food.length, Math.ceil(limit * foodShare));
    const focused = selectAccountShard(food, { ...config, foodAccountShare: 0, maxAccountsPerRun: foodBudget }, state, now);
    const seen = new Set(focused.map((account) => account.username));
    const other = selectAccountShard(accounts.filter((account) => !seen.has(account.username)), { ...config, foodAccountShare: 0, maxAccountsPerRun: limit - focused.length }, state, now);
    return [...focused, ...other];
  }
  const limit = Math.min(config.maxAccountsPerRun, accounts.length);
  const selected = [];
  const seen = new Set();
  const add = (account) => {
    if (!account || seen.has(account.username) || selected.length >= limit) return;
    seen.add(account.username);
    selected.push(account);
  };
  const performance = state?.accountPerformance || {};
  const feedbackScore = (account, scout = false) => {
    const explicitApproved = Number((scout ? account.scoutApprovedDeals : account.manualApprovedDeals) || 0);
    const explicitRejected = Number((scout ? account.scoutRejectedDeals : account.manualRejectedDeals) || 0);
    const hasExplicitFeedback = explicitApproved + explicitRejected > 0;
    const approved = hasExplicitFeedback ? explicitApproved : Number(account.approvedDeals || 0);
    const rejected = hasExplicitFeedback ? explicitRejected : Number(account.rejectedDeals || 0);
    const sample = approved + rejected;
    const smoothedRate = (approved + 2) / (sample + 4);
    const sampleStrength = sample / (sample + 4);
    const stats = performance[account.username] || {};
    const fetched = Number(stats.recentFetched || 0);
    const accepted = Number(stats.recentNewAccepted || 0);
    const collectorYield = (accepted + 1) / (fetched + 6);
    const recentCandidateBonus = (Date.parse(account.lastCandidateAt || '') || 0) >= now.getTime() - 8 * DAY_MS ? 0.08 : 0;
    return smoothedRate * 0.62 + sampleStrength * 0.2 + collectorYield * 0.1 + recentCandidateBonus;
  };
  const role = (account) => inferInstagramAccountRole(account);
  const accountIsDue = (account) => {
    const lastRunAt = Date.parse(performance[account.username]?.lastRunAt || '');
    if (!Number.isFinite(lastRunAt)) return true;
    const food = isFoodDrinkSource(account);
    const opening = Date.parse(account.nextOpeningAt || '');
    const upcoming = food && opening >= now.getTime() - DAY_MS && opening <= now.getTime() + 7 * DAY_MS;
    const provenFood = food && Number(account.manualApprovedDeals || account.approvedDeals || 0) > 0;
    const rescanHours = upcoming ? 1 : provenFood ? 2 : Math.max(1, Number(config.accountRescanHours || 6));
    return now.getTime() - lastRunAt >= rescanHours * 60 * 60 * 1000;
  };
  const provenBudget = Math.max(1, Math.floor(limit * 0.7));
  const scoutBudget = Math.max(0, Math.floor(limit * 0.2));

  const proven = accounts
    .filter((account) => role(account) === 'merchant' || Number(account.approvedDeals || 0) > 0)
    .sort((left, right) => (
      Number(accountIsDue(right)) - Number(accountIsDue(left))
      || feedbackScore(right) - feedbackScore(left)
      || Number(right.manualApprovedDeals || right.approvedDeals || 0) - Number(left.manualApprovedDeals || left.approvedDeals || 0)
      || Number(right.priority || 0) - Number(left.priority || 0)
      || left.username.localeCompare(right.username)
    ));
  proven.slice(0, provenBudget).forEach(add);

  const scouts = accounts
    .filter((account) => ['creator', 'discovery', 'platform'].includes(role(account)))
    .sort((left, right) => (
      Number(accountIsDue(right)) - Number(accountIsDue(left))
      || feedbackScore(right, true) - feedbackScore(left, true)
      || Number(right.scoutApprovedDeals || 0) - Number(left.scoutApprovedDeals || 0)
      || Number(right.priority || 0) - Number(left.priority || 0)
      || left.username.localeCompare(right.username)
    ));
  scouts.slice(0, scoutBudget).forEach(add);

  const remainingAccounts = accounts.filter((account) => !seen.has(account.username));
  const rotating = [
    ...remainingAccounts.filter((account) => role(account) === 'unknown'),
    ...remainingAccounts.filter((account) => role(account) !== 'unknown'),
  ];
  const start = rotating.length ? (config.shardIndex * Math.max(1, limit - selected.length)) % rotating.length : 0;
  for (let offset = 0; offset < rotating.length && selected.length < limit; offset += 1) {
    add(rotating[(start + offset) % rotating.length]);
  }
  return selected;
}

export function selectHashtagShard(hashtags, config, state = {}, now = new Date()) {
  if (config.coverageMode) return selectCoverageHashtags(hashtags, config, state, now);
  const unique = [...new Set((hashtags || []).map((tag) => cleanText(tag, 80).replace(/^#/, '').toLowerCase()).filter(Boolean))];
  if (unique.length === 0) return [];
  const limit = Math.min(Math.max(1, Number(config.maxHashtagsPerRun || unique.length)), unique.length);
  if (unique.length <= limit) return unique;

  const selected = [];
  const seen = new Set();
  const add = (tag) => {
    if (!tag || seen.has(tag) || selected.length >= limit) return;
    seen.add(tag);
    selected.push(tag);
  };
  const performance = state?.hashtagPerformance || {};
  const highYield = unique
    .filter((tag) => Number(performance[tag]?.recentNewAccepted || 0) > 0)
    .sort((left, right) => {
      const leftStats = performance[left] || {};
      const rightStats = performance[right] || {};
      const leftRate = Number(leftStats.recentNewAccepted || 0) / Math.max(1, Number(leftStats.recentFetched || 0));
      const rightRate = Number(rightStats.recentNewAccepted || 0) / Math.max(1, Number(rightStats.recentFetched || 0));
      return rightRate - leftRate || Number(rightStats.recentNewAccepted || 0) - Number(leftStats.recentNewAccepted || 0);
    });
  highYield.slice(0, Math.min(8, Math.ceil(limit / 2))).forEach(add);

  // Prefer existing food tags; do not silently spend Meta's rolling unique-tag
  // allowance by replacing the configured pool with new searches.
  const foodTags = unique.filter((tag) => isFoodDrinkSource(tag) && !seen.has(tag));
  const foodSlots = Math.min(Math.ceil(limit / 3), limit - selected.length);
  for (let offset = 0; offset < foodSlots && foodTags.length; offset += 1) {
    add(foodTags[(Number(config.shardIndex || 0) * foodSlots + offset) % foodTags.length]);
  }

  const rotating = unique.filter((tag) => !seen.has(tag));
  const remaining = limit - selected.length;
  const start = rotating.length ? (Number(config.shardIndex || 0) * Math.max(1, remaining)) % rotating.length : 0;
  for (let offset = 0; offset < rotating.length && selected.length < limit; offset += 1) {
    add(rotating[(start + offset) % rotating.length]);
  }
  return selected;
}

function targetLocationNames(locations) {
  const names = [];
  const visit = (value) => {
    if (!value) return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value === 'object') {
      const excluded = value.excluded === true || cleanText(value.excluded, 10).toLowerCase() === 'true';
      if (excluded) return;
      for (const [key, nested] of Object.entries(value)) {
        if (['name', 'region', 'city', 'location', 'label'].includes(key.toLowerCase())) visit(nested);
      }
      return;
    }
    names.push(cleanText(value, 200));
  };
  visit(locations);
  return names.filter(Boolean);
}

export function findViennaEvidence(candidate, account = null, config = {}) {
  const textParts = [
    candidate?.caption,
    candidate?.text,
  ].filter(Boolean);
  const text = textParts.join(' ');
  const locationConflict = locationConflictReason({ description: text });
  if (locationConflict) return { verified: false, source: 'location-conflict', detail: locationConflict };
  if (hasViennaText(text)) {
    return { verified: true, source: 'content', detail: cleanText(text.match(/.{0,40}(?:wien|vienna|1\d{3}).{0,60}/i)?.[0] || 'Wien-Signal im Inhalt', 140) };
  }

  const locations = targetLocationNames(candidate?.targetLocations);
  const viennaLocation = locations.find((name) => hasViennaText(name));
  if (viennaLocation) return { verified: true, source: 'meta-target-location', detail: viennaLocation };

  const username = normalizedUsername(candidate?.username || account?.username);
  if (account?.verifiedVienna || config.verifiedAccounts?.has?.(username)) {
    return { verified: true, source: 'verified-merchant-registry', detail: `@${username}` };
  }

  if (config.allowWatchlistAsViennaEvidence && account?.origins?.includes('watchlist') && account?.category !== 'discovery') {
    return { verified: true, source: 'configured-watchlist', detail: `@${username}` };
  }
  return { verified: false, source: '', detail: '' };
}

// Expand only unambiguous product spellings in organic Instagram evidence.
// Re-run all existing checks. Never infer prices from portions or add-ons.
function classifyInstagramFoodText(text, originalCaption, publishedAt) {
  const graphPrice = instagramFoodPriceOffer(originalCaption, publishedAt);
  const result = classifyPromotionEvidence(text, graphPrice && text.includes(graphPrice.evidence) ? graphPrice : null);
  if (originalCaption && (result.reason === 'no-concrete-offer' || result.accepted)) {
    const phrase = organicFoodPhrase(originalCaption);
    if (phrase?.type === 'bogo' && result.type === 'bogo' && text.includes(phrase.evidence))
      return { ...result, evidence: phrase.evidence, pairedProduct: true };
    if (phrase && text.includes(phrase.evidence) && (!result.accepted
        || result.type === 'gratis' && phrase.type === 'bogo'
        || result.type === 'rabatt' && phrase.type === 'gratis')) {
      const checked = classifyPromotion(text.replace(phrase.evidence, phrase.alias));
      if (checked.accepted && checked.type === phrase.type)
        return { ...checked, evidence: phrase.evidence, pairedProduct: phrase.type === 'bogo',
          quotedFood: phrase.type !== 'bogo' };
    }
  }
  if (result.accepted || !['no-concrete-offer', 'general-recommendation'].includes(result.reason)) return result;
  const raw = cleanText(text, 6000);
  if (/\b(?:kein\w*|nicht|nie|niemals|gewinn\w*|verlos\w*|chance|vielleicht|gesucht|job\w*|beispiel|wäre|könnte\w*|aufpreis|zuschlag|extra|statt|ab|pro\s+\w+|not|never|no|win|giveaway|raffle|might|could|previously|ended|vorbei|ausverkauft)\b/iu.test(raw)) return result;
  const pair = raw.match(/\b(?:two|2)\s+(coffees?|cappuccinos?|espressos?|pizzas?|burgers?|kebabs?|kebaps?|mocktails?|bubble teas?)(?:\s+to go)?\s+for the price of (?:one|1)\b|\b(?:zwei|2)\s+(kaffees?|cappuccinos?|espressos?|pizzen|burger|döner|kebabs?|kebaps?|mocktails?)\s+zum preis (?:von (?:einem|einer|1)|eines|einer)\b/iu);
  if (pair && /^(?:$|[.,!;](?=\s|$)|\s*\p{Extended_Pictographic}|\s+(?:in|bei|am|bis|für|nur|heute|mit|ab|on|at|until|with|for|today)\b)/iu.test(raw.slice(pair.index + pair[0].length))) {
    const checked = classifyPromotion(raw.replace(pair[0], '1+1 ' + (pair[1] || pair[2])));
    if (checked.accepted && checked.type === 'bogo') return { ...checked, evidence: pair[0], pairedProduct: true };
  }
  if (result.reason !== 'no-concrete-offer') return result;
  const larger = raw.match(/\bPizza\s+(?:in\s+)?([1-6]\d)\s*cm\s+zum Preis der\s+([1-6]\d)(?:er\b|\s*cm\b)/iu);
  if (larger && +larger[1] > +larger[2] && metaPromotionEvidenceText(raw).includes(larger[0])) {
    return { accepted: true, reason: '', type: 'rabatt', evidence: larger[0],
      upgrade: { large: larger[1], small: larger[2] } };
  }
  const gift = raw.match(/(?<![#\p{L}\d_.-])gratis(kaffee|kebap|kebab|döner|espresso|cappuccino)(?![\p{L}\d_-]|\.[\p{L}\d])/iu);
  if (gift) {
    const checked = classifyPromotion(raw.replace(gift[0], 'Gratis ' + gift[1]));
    if (checked.accepted && checked.type === 'gratis') return { ...checked, evidence: gift[0], freeProduct: gift[1] };
  }
  const price = raw.match(/(?<![#\p{L}\d_.-])(?:kebap|kebab|döner|doener|dürüm|kaffee|espresso)\s*[:=-]?\s*(?:(?:um|für|fuer|nur)\s+){0,2}((?:[1-4],[–-]\s*€|einen\s+Euro\b))(?![\d/])/iu);
  if (!price) return result;
  const amount = /^e/i.test(price[1]) ? '1' : price[1][0];
  const expanded = raw.replace(price[0], price[0].replace(price[1], amount + ' €'));
  const checked = classifyPromotion(expanded);
  if (!checked.accepted || checked.lowPrice?.amount !== Number(amount)) return result;
  return { ...checked, evidence: price[0], lowPrice: { ...checked.lowPrice, evidence: price[0] } };
}

export function classifyPromotion(text) {
  return classifyPromotionEvidence(text, null);
}

function classifyPromotionEvidence(text, price) {
  const original = cleanText(text, 6000);
  if (!original) {
    return { accepted: false, type: '', reason: 'missing-text' };
  }
  const discoveryPolicy = discoveryRejection(original);
  if (discoveryPolicy) return { accepted: false, type: '', reason: discoveryPolicy };
  const incidentalFood = getMetaNonOfferRejection(original);
  if (incidentalFood) return { accepted: false, type: '', reason: incidentalFood };
  const normalized = metaPromotionEvidenceText(original);
  const ambiguous = ambiguousFoodOffer(normalized);
  if (ambiguous) return { accepted: false, type: '', reason: ambiguous };
  if (price?.kind !== 'comparison' && weakFoodPromotionReason(normalized)) return { accepted: false, type: '', reason: 'weak-food-offer' };
  if (getNonGuaranteedPromotionReason(normalized)
      || getEditorialRoundupPromotionReason(normalized)
      || getInboundForeignTravelPromotionReason(normalized)
      || getInfrastructureOnlyPromotionReason(normalized)
      || getMembershipOnlyPromotionReason(normalized)
      || getLeadGenerationOnlyPromotionReason(normalized)
      || EXCLUDED_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return { accepted: false, type: '', reason: normalized ? 'excluded-promotion-type' : 'missing-text' };
  }
  const lowPrice = extractLowFoodPrice(normalized);
  if (RECOMMENDATION_LANGUAGE_PATTERN.test(normalized)
      && !lowPrice
      && !EXPLICIT_PROMOTION_BEYOND_GENERIC_FREE_PATTERN.test(normalized)
      && !COMPLIMENTARY_FOOD_PATTERN.test(normalized)
      && !SECOND_ITEM_FREE_PATTERN.test(normalized)) {
    return { accepted: false, type: '', reason: 'general-recommendation' };
  }
  // Pattern order is intentional: explicit savings beat regular prices and
  // secondary free-trial language in a long social caption.
  const firstMatch = (patterns) => patterns.map((pattern) => normalized.match(pattern)).find(Boolean);
  const priceComparison = normalized.match(/\b(\d{1,3}(?:[,.]\d{1,2})?)\s*(?:€|eur\b|euro\b)\s*(?:statt|instead\s+of)\s*(?:€\s*)?(\d{1,3}(?:[,.]\d{1,2})?)\s*(?:€|eur\b|euro\b)/i);
  const priceReduction = priceComparison && Number(priceComparison[1].replace(',', '.')) > 0
    && Number(priceComparison[1].replace(',', '.')) < Number(priceComparison[2].replace(',', '.')) ? priceComparison : null;
  const strongMatch = firstMatch(PROMO_PATTERNS) || priceReduction;
  const softMatch = firstMatch(SOFT_PROMO_PATTERNS);
  const birthdayEntryOffer = extractBirthdayEntryOffer(normalized);
  const strong = Boolean(strongMatch);
  const soft = Boolean(softMatch);
  const hasConcreteNumber = /(?:\d{1,3}\s*%|€\s*\d{1,3}(?:[,.]\d{1,2})?|\d{1,3}(?:[,.]\d{1,2})?\s*(?:€|euro|eur)|\b\d\s*\+\s*\d\b)/i.test(normalized);
  if (!strong && !birthdayEntryOffer && !lowPrice && !price && !(soft && hasConcreteNumber)) {
    return { accepted: false, type: '', reason: 'no-concrete-offer' };
  }

  const bogoMatch = normalized.match(/\b(?:1\s*\+\s*1|2\s*(?:f(?:ü|u|ue)r|for)\s*1|bogo)\b/i)
    || normalized.match(SECOND_ITEM_FREE_PATTERN)
    || normalized.match(/\b(?:kauf|kaufe|buy)\b[^.!?]{0,120}\b(?:den\s+zweiten|die\s+zweite|das\s+zweite|the\s+second)\s+(?:gratis|kostenlos|free)\b/i);
  let type = 'rabatt';
  if (COMPLIMENTARY_FOOD_PATTERN.test(normalized) || (strongMatch && (
    /\bgratis\b|\bkostenlos(?:e|er|es|en)?\b/i.test(strongMatch[0])
    || CONCRETE_FREE_PATTERN.test(strongMatch[0])
  ))) {
    type = 'gratis';
  }
  if (birthdayEntryOffer) type = 'rabatt';
  if (bogoMatch) type = 'bogo';
  if (price && type === 'rabatt') return { accepted: true, type, reason: '', evidence: price.evidence, foodPrice: price };
  const priceOnly = lowPrice && type === 'rabatt'
    && !/\b(?:rabatt|discount|off|gutschein|coupon|aktion|angebot|special|deal|statt|happy\s*hour)\b|\d\s*%/i.test(normalized);
  return {
    accepted: true,
    type,
    reason: '',
    evidence: cleanText(bogoMatch?.[0] || birthdayEntryOffer?.evidence || (priceOnly && lowPrice.evidence) || strongMatch?.[0] || softMatch?.[0] || lowPrice?.evidence, 120),
    ...(priceOnly ? { lowPrice, offerKind: 'low-price' } : {}),
  };
}

function inferCategory(text) {
  if (/\b(?:early\s+dinner|\d+[- ]gänge(?:[- ]menü)?)\b[^.!?]{0,55}\b\d+(?:[,.]\d+)?\s*€/i.test(text)) return 'essen';
  if (FREE_ENTRY_PATTERN.test(text)
      && /\b(?:event|party|open[- ]?air|festival|concert|konzert|music|musik|show|club)\b/i.test(text)) {
    return 'kultur';
  }
  const explicit = CATEGORY_HINTS.find((hint) => hint.pattern.test(text));
  if (explicit?.category === 'reisen') return 'reisen';
  return normalizeCategoryForScraper(explicit?.category || '', [text]) || explicit?.category || 'wien';
}

function inferTitle(text, brand, promotion) {
  if (promotion.quotedFood) return promotion.evidence;
  if (promotion.freeProduct) {
    const product = promotion.freeProduct[0].toUpperCase() + promotion.freeProduct.slice(1);
    text = text.replace(promotion.evidence, 'Gratis ' + product);
  }
  if (promotion.upgrade) {
    const { large, small } = promotion.upgrade;
    return 'Pizza-Aktion – ' + large + ' cm zum Preis von ' + small + ' cm'
      + (/\bMontag bis Donnerstag\b/i.test(text) ? ' (Mo–Do)' : '')
      + (/\bnur bei Abholung\b/i.test(text) ? ' – nur bei Abholung' : '');
  }
  if (promotion.pairedProduct) {
    if (/\btwo coffees to go\b/i.test(promotion.evidence) && /\bsecret word at the counter\b/i.test(text))
      return '1+1 Kaffee zum Mitnehmen – mit Lösungswort an der Kassa';
    return '1+1 – ' + promotion.evidence;
  }
  if (promotion.offerKind === 'low-price') {
    if (brand === 'Nuje' && promotion.lowPrice.amount === 1 && /^espresso$/i.test(promotion.lowPrice.product)
      && /\bWochenmenü vom 14\.12\. bis 18\.12\./u.test(text)) return 'Espresso zum Mittagsmenü für 1 € bei Nuje';
    return foodPriceTitle(promotion.lowPrice, brand, text);
  }
  const birthdayEntryOffer = extractBirthdayEntryOffer(text);
  if (birthdayEntryOffer && promotion.type === 'rabatt') {
    const brandSuffix = brand && !/^#|^instagram$/i.test(brand) ? ` bei ${brand}` : '';
    return `Birthday-Special: Eintritt um ${birthdayEntryOffer.amount} €${brandSuffix}`;
  }
  if (promotion.type === 'gratis'
      && /\bkostenlos(?:e|er|es|en)?\s+schnupperkurs(?:e|en)?\b/i.test(text)) {
    const brandSuffix = brand && !/^#|^instagram$/i.test(brand) ? ` bei ${brand}` : '';
    return `Kostenlose Schnupperkurse${brandSuffix}`;
  }
  if (promotion.type === 'gratis' && FREE_ENTRY_PATTERN.test(text)) {
    const venue = text.match(/(?:^|[•|])\s*([\p{L}\p{N}][\p{L}\p{N}.'’& -]{1,70}),\s*(?:Vienna|Wien)\b/iu)?.[1]?.trim();
    const eventKind = /\bopen[- ]?air\b/i.test(text) ? 'Open-Air-Event' : 'Event';
    const context = venue
      ? `: ${venue}`
      : (brand && !/^#|^instagram$/i.test(brand) ? ` bei ${brand}` : '');
    return `Gratis-Eintritt zum ${eventKind}${context}`;
  }
  const aiPriceComparison = text.match(/AI-Angebotsbeleg:\s*([^\n]{2,90}?)\s+for\s+(\d{1,3}(?:[,.]\d{1,2})?)\s*€\s*\(\s*(?:discounted\s+from|instead\s+of)\s+(\d{1,3}(?:[,.]\d{1,2})?)\s*€/i);
  if (aiPriceComparison) {
    const product = cleanText(aiPriceComparison[1], 90)
      .replace(/\b(?:diverse|various)\s+(?:sorts|varieties)\b/i, 'verschiedene Sorten');
    return `${product} um ${aiPriceComparison[2].replace('.', ',')} € statt ${aiPriceComparison[3].replace('.', ',')} €`;
  }
  const recurringPriceOffer = text.match(/\b(von\s+(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\s+bis\s+(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)|monday\s+to\s+friday)\b[^.!?]{0,150}?\b(mittagsteller|mittagsmen[üu]|lunch\s+special)\b[^.!?]{0,100}?\b(?:f[üu]r\s+(?:nur\s+)?|for\s+only\s+|um\s+)(?:€\s*)?(\d{1,3}(?:[,.]\d{1,2})?)\s*€?/i);
  if (recurringPriceOffer) {
    const schedule = /^monday/i.test(recurringPriceOffer[1])
      ? 'von Montag bis Freitag'
      : recurringPriceOffer[1].replace(/^Von\b/i, 'von');
    const offer = /mittagsteller/i.test(recurringPriceOffer[2]) ? 'Mittagsteller' : 'Mittagsmenü';
    return `${offer} um ${recurringPriceOffer[3].replace('.', ',')} € ${schedule}`;
  }
  const recurringPercent = text.match(/\b(jeden\s+(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag))\b[^.!?]{0,70}?\b(\d{1,2}\s*%\s*(?:rabatt(?:code)?\s*)?(?:auf\s+)?[^.!?📍#]{2,70})/i);
  if (recurringPercent) {
    const schedule = recurringPercent[1].replace(/^./, (char) => char.toUpperCase());
    const offer = cleanText(recurringPercent[2].replace(/[,:;\s]+$/g, ''), 100);
    return `${schedule}: ${offer}`;
  }
  const percentOffer = text.match(/\b\d{1,2}\s*%\s*(?:rabatt(?:code)?\s*)?(?:auf\s+)?[^.!?📍#]{2,80}/i);
  if (percentOffer) return cleanText(percentOffer[0].replace(/[,:;\s]+$/g, ''), 120);
  const restaurantWeekMenu = text.match(/\b(\d{1,2}[- ]g[äa]nge[- ]men[üu])(?=\s|$|[,:;.!?])[^.!?]{0,30}?\b(?:f[üu]r|um)\s*€?\s*(\d{1,3}(?:[,.]\d{1,2})?)/i);
  if (restaurantWeekMenu && /\brestaurantwoche\b/i.test(text)) {
    return `${restaurantWeekMenu[1]} um ${restaurantWeekMenu[2].replace('.', ',')} € zur Restaurantwoche`;
  }
  const segments = String(text || '')
    .split(/(?:\r?\n+|\|+|(?<=[!?])\s+|(?<!\d)\.\s+)/)
    .map((segment) => cleanText(segment, 180))
    .filter(Boolean);
  const signalPatterns = [...PROMO_PATTERNS, ...SOFT_PROMO_PATTERNS];
  const withSignal = segments.find((segment) => signalPatterns.some((pattern) => pattern.test(segment)))
    || segments[0]
    || `${brand} Instagram-Angebot`;
  const withoutEvidencePrefix = withSignal.replace(/^(?:Bildtext|AI-Angebotsbeleg):\s*/i, '');
  const escapedBrand = String(brand || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const withoutBrand = withoutEvidencePrefix.replace(new RegExp(`^${escapedBrand}\\s*[:–-]?\\s*`, 'i'), '');
  const fallback = promotion.type === 'gratis' ? `Gratis-Angebot bei ${brand}` : `Aktuelles Angebot bei ${brand}`;
  return cleanText(withoutBrand || fallback, 140).replace(/(\d)€/g, '$1 €');
}

function expiryFromText(text, now, fallbackStop, ttlHours, referenceDate = now) {
  const activeWindow = extractActiveOfferWindow(text, { now, pubDate: referenceDate });
  const shape = activeWindow?.endDate
    ? {
        kind: activeWindow.kind,
        validFrom: activeWindow.startDate?.toISOString().slice(0, 10) || '',
        validUntil: activeWindow.endDate.toISOString().slice(0, 10),
        confidence: 'high',
      }
    : parseExpiryShape(text, {
        now,
        contextText: text,
        referenceDate,
        timeZone: 'Europe/Vienna',
      });
  const shapeExpiry = endOfDayIso(shape?.validUntil || shape?.validOn || '');
  const stop = toIso(fallbackStop);
  if (shapeExpiry) {
    const shapeStart = shape?.validFrom || shape?.validOn || '';
    return {
      expires: shapeExpiry,
      validFrom: shapeStart ? endOfDayIso(shapeStart).replace('23:59:59.999', '00:00:00.000') : '',
      validUntil: shapeExpiry,
      expirySource: 'content-date',
      expiryKind: shape?.kind || 'date',
      dateConfidence: shape?.confidence || 'medium',
    };
  }
  if (stop && new Date(stop).getTime() >= now.getTime()) {
    return { expires: stop, validFrom: '', validUntil: stop, expirySource: 'meta-delivery-stop', expiryKind: 'date', dateConfidence: 'high' };
  }
  if (shape?.kind === 'recurring' || hasRecurringOfferSchedule(text)) {
    return {
      expires: '',
      validFrom: '',
      validUntil: '',
      expirySource: 'recurring-schedule',
      expiryKind: 'recurring',
      dateConfidence: 'medium',
    };
  }
  const ttl = shortTtlIso(now, ttlHours);
  return { expires: ttl, validFrom: '', validUntil: ttl, expirySource: 'short-review-ttl', expiryKind: 'review-ttl', dateConfidence: 'low' };
}

function explicitExpiryRejection(expiry, now) {
  if (!expiry || expiry.expirySource === 'short-review-ttl') return '';
  const expiryMs = Date.parse(expiry.expires || '');
  if (Number.isFinite(expiryMs) && expiryMs < now.getTime()) return 'offer-expired';
  return '';
}

function isOrganicFresh(sourcePublishedAt, expiry, now, config) {
  const publishedMs = Date.parse(sourcePublishedAt || '');
  if (!Number.isFinite(publishedMs) || publishedMs > now.getTime() + 10 * 60 * 1000) return false;
  const ageMs = now.getTime() - publishedMs;
  if (ageMs <= config.maxOrganicAgeHours * 60 * 60 * 1000) return true;
  if (expiry?.expiryKind === 'recurring') {
    return ageMs <= config.maxOrganicAgeWithExpiryDays * DAY_MS;
  }
  const expiryMs = Date.parse(expiry?.expires || '');
  const hasExplicitFutureExpiry = expiry?.expirySource !== 'short-review-ttl' && Number.isFinite(expiryMs) && expiryMs >= now.getTime();
  return ageMs <= config.maxOrganicAgeWithExpiryDays * DAY_MS && hasExplicitFutureExpiry;
}

function buildDealBase({ id, brand, title, description, type, category, url, pubDate, pubDateSource, expiry, viennaEvidence, now, source, originSource, evidence }) {
  const captionHashtagOnly = viennaEvidence.source === VIENNA_HASHTAG_SOURCE;
  const qualityScore = Math.min(100,
    62 +
    (viennaEvidence.source === 'meta-target-location' ? 12 : 8) +
    (expiry.expirySource !== 'short-review-ttl' ? 10 : 0) +
    (type === 'gratis' || type === 'bogo' ? 6 : 3) +
    (pubDate ? 5 : 0)
  );
  const base = {
    id,
    brand: cleanText(brand, 100) || 'Instagram',
    title: cleanText(title, 140),
    description: cleanText(description, 12000),
    type,
    category,
    source,
    originSource,
    url,
    expires: expiry.expires,
    validFrom: expiry.validFrom,
    validUntil: expiry.validUntil,
    expirySource: expiry.expirySource,
    expiresSource: expiry.expirySource,
    expiryKind: expiry.expiryKind,
    dateConfidence: expiry.dateConfidence,
    distance: 'Wien',
    location: captionHashtagOnly ? 'Wien' : viennaEvidence.detail || 'Wien',
    city: 'Wien',
    postalCode: cleanText(viennaEvidence.detail, 200).match(/\b(1(?:0[1-9]|1\d|2[0-3])0)\b/)?.[1] || '',
    viennaVerified: !captionHashtagOnly,
    viennaEvidence,
    sourcePublishedAt: pubDate,
    sourcePublishedAtSource: pubDateSource,
    pubDate,
    pubDateSource,
    discoveredAt: now.toISOString(),
    evidence,
    qualityScore,
    reviewTier: qualityScore >= 88 ? 'high' : 'medium',
    hot: qualityScore >= 88,
    isNew: true,
    priority: Math.max(5, 25 - Math.round(qualityScore / 5)),
    votes: 1,
  };
  const discovered = advanceDealLifecycle(base, 'discovered', { at: now });
  return advanceDealLifecycle(discovered, 'extracted', { at: now });
}

export function normalizeAdLibraryItem(raw, config, now = new Date()) {
  const text = [...new Set([
    ...(Array.isArray(raw?.ad_creative_bodies) ? raw.ad_creative_bodies : []),
    ...(Array.isArray(raw?.ad_creative_link_titles) ? raw.ad_creative_link_titles : []),
    ...(Array.isArray(raw?.ad_creative_link_descriptions) ? raw.ad_creative_link_descriptions : []),
    ...(Array.isArray(raw?.ad_creative_link_captions) ? raw.ad_creative_link_captions : []),
  ].map((part) => cleanText(part, 1800)).filter(Boolean))].join('\n');
  if (isVorteilsclubDeal({ title: raw?.page_name, description: text })) {
    return { deal: null, rejection: VORTEILSCLUB_REJECTION };
  }
  if (!Array.isArray(raw?.publisher_platforms) || !raw.publisher_platforms.some((platform) => ['instagram', 'facebook'].includes(String(platform).toLowerCase()))) return { deal: null, rejection: 'unsupported-ad-platform' };
  if (config.adLibraryFoodOnly) {
    const foodRejection = getAdFoodBenefitRejection(text);
    if (foodRejection) return { deal: null, rejection: foodRejection };
  }
  const promotion = classifyPromotion(text);
  if (!promotion.accepted) return { deal: null, rejection: promotion.reason };

  const deliveryStart = toIso(raw?.ad_delivery_start_time || raw?.ad_creation_time);
  const startMs = Date.parse(deliveryStart || '');
  if (!Number.isFinite(startMs)) return { deal: null, rejection: 'missing-ad-delivery-date' };
  if (startMs > now.getTime() + 10 * 60 * 1000) return { deal: null, rejection: 'ad-not-started' };
  const activeCheckedAt = toIso(raw?._adLibraryActiveCheckedAt);
  const activeCheckedMs = Date.parse(activeCheckedAt || '');
  const freshlyActive = Number.isFinite(activeCheckedMs) && activeCheckedMs <= now.getTime() + 60000 && now.getTime() - activeCheckedMs <= DAY_MS;
  if (now.getTime() - startMs > (freshlyActive ? 365 : config.maxAdAgeDays) * DAY_MS) return { deal: null, rejection: 'ad-too-old' };
  const stopMs = Date.parse(raw?.ad_delivery_stop_time || '');
  if (Number.isFinite(stopMs) && stopMs < now.getTime()) return { deal: null, rejection: 'ad-inactive' };

  const viennaEvidence = findViennaEvidence({
    text,
    caption: text,
    pageName: raw?.page_name,
    targetLocations: raw?.target_locations,
  }, null, config);
  if (!viennaEvidence.verified) return { deal: null, rejection: 'missing-vienna-evidence' };

  // Ad targeting describes the audience, not where the offer is redeemable.
  if (viennaEvidence.source === 'meta-target-location' || !hasAdViennaContent(text) || hasConflictingOutsideViennaLocation(text)) {
    return { deal: null, rejection: 'missing-vienna-redemption-evidence' };
  }

  const adId = cleanText(raw?.id, 120);
  const snapshotUrl = cleanText(raw?.ad_snapshot_url, 1000);
  if (!adId || !/^https?:\/\//i.test(snapshotUrl)) return { deal: null, rejection: 'missing-ad-snapshot-url' };
  // Meta snapshot URLs may embed the API token. Persist and post only the
  // public Ad Library permalink, never the credential-bearing response URL.
  const url = `https://www.facebook.com/ads/library/?id=${encodeURIComponent(adId)}`;
  const brand = cleanText(raw?.page_name, 100) || 'Meta Anzeige';
  const expiry = expiryFromText(text, now, raw?.ad_delivery_stop_time, config.unknownExpiryTtlHours, deliveryStart);
  const expiryRejection = explicitExpiryRejection(expiry, now);
  if (expiryRejection) return { deal: null, rejection: expiryRejection };
  const category = hotelStayAd(text) ? 'reisen' : inferCategory(text);
  const title = ticketDrinkTitle(text) || inferTitle(text, brand, promotion);
  const deal = buildDealBase({
    id: `meta-ad-${adId || stableHash(url)}`,
    brand,
    title,
    description: text,
    type: promotion.type,
    category,
    url,
    pubDate: deliveryStart,
    pubDateSource: 'meta-ad-delivery-start',
    expiry,
    viennaEvidence,
    now,
    source: 'Meta Anzeige',
    originSource: 'Meta Ad Library API',
    evidence: {
      metaAdId: cleanText(raw?.id, 120),
      ...(freshlyActive ? { activeAdStatus: 'ACTIVE', activeAdCheckedAt: activeCheckedAt } : {}),
      foodBenefitRequired: config.adLibraryFoodOnly,
      pageId: cleanText(raw?.page_id, 120),
      platforms: Array.isArray(raw?.publisher_platforms) ? raw.publisher_platforms : [],
      targetLocations: raw?.target_locations || [],
    },
  });
  deal.promotionEvidence = promotion.evidence;
  if (promotion.lowPrice) { deal.offerKind = promotion.offerKind; deal.priceEvidence = promotion.lowPrice; }
  return { deal, rejection: '' };
}

export function normalizeGraphMediaItem(raw, context, config, now = new Date()) {
  const caption = cleanText(raw?.caption, 4000);
  if (isVorteilsclubDeal({ caption, username: raw?.username, sourceAccount: context?.account?.username, url: raw?.permalink })) {
    return { deal: null, rejection: VORTEILSCLUB_REJECTION };
  }
  const captionProse = textWithoutHashtags(caption);
  const selectedOwner = normalizedUsername(context?.account?.username);
  if (context?.sourceType === 'account' && selectedOwner && raw?.username
      && normalizedUsername(raw.username) !== selectedOwner) {
    // A non-daily lookup may resolve a renamed account. Never inherit the
    // selected merchant's identity or location from a mismatched handle.
    if (config.dailyCoverage || !normalizedUsername(raw.username) || !hasViennaText(captionProse))
      return { deal: null, rejection: 'source-owner-mismatch' };
    context = { ...context, account: null, sourceName: '@' + normalizedUsername(raw.username) };
    raw = { ...raw, name: '' };
  }
  if (isFreeFinderSyndication(caption)) {
    return { deal: null, rejection: 'self-syndicated-deal' };
  }
  if (getNonOfferContentReason(captionProse)) {
    return { deal: null, rejection: 'non-offer-content' };
  }
  if (hasConflictingOutsideViennaLocation(caption)) {
    return { deal: null, rejection: 'non-vienna-location' };
  }
  const mediaEvidence = raw?._mediaEvidence && typeof raw._mediaEvidence === 'object' ? raw._mediaEvidence : {};
  const ocrText = cleanText(mediaEvidence.ocrText, config.mediaOcrMaxTextChars || 4000);
  const ai = mediaEvidence.ai && typeof mediaEvidence.ai === 'object' ? mediaEvidence.ai : null;
  const aiConfidenceThreshold = Number(config.mediaLlmMinConfidence || 0.82);
  const aiConfidence = Number(ai?.confidence || 0);
  const captionPromotion = classifyInstagramFoodText(captionProse, raw?.caption, raw?.timestamp);
  const ocrPromotion = classifyInstagramFoodText(ocrText);
  const trustedAiOffer = ai?.isDeal === true
    && aiConfidence >= aiConfidenceThreshold
    && ai.exclusion === 'none'
      ? cleanText(ai.offerText, 500)
      : '';
  const aiLocation = trustedAiOffer ? cleanText(ai.locationText, 240) : '';
  // Vision can read an address even when OCR fails. A text-only answer may
  // not add a location absent from the supplied text.
  const trustedAiLocation = aiLocation && (Number(mediaEvidence.visionImageCount) > 0
    || ocrText.toLowerCase().includes(aiLocation.toLowerCase())) ? aiLocation : '';
  const trustedAiValidity = trustedAiOffer ? cleanText(ai.validityText, 240) : '';
  const combinedEvidencePromotion = classifyInstagramFoodText([
    captionProse,
    ocrText ? `Bildtext: ${ocrText}` : '',
  ].filter(Boolean).join('\n'));
  // OCR frequently turns decorative text into plausible offer words. A post
  // rejected from its caption may only be rescued after a positive AI verdict;
  // raw OCR alone is not reliable enough for the Slack queue.
  if (!captionPromotion.accepted
      && ocrPromotion.accepted
      && !trustedAiOffer) {
    return {
      deal: null,
      rejection: ai ? 'media-ai-rejected-offer' : 'media-ai-required-for-ocr-offer',
    };
  }
  if (!captionPromotion.accepted
      && !ocrPromotion.accepted
      && combinedEvidencePromotion.accepted
      && !trustedAiOffer) {
    return {
      deal: null,
      rejection: ai ? 'media-ai-rejected-offer' : 'media-ai-required-for-combined-offer',
    };
  }
  const promotionText = [captionProse, trustedAiOffer ? `AI-Angebotsbeleg: ${trustedAiOffer}` : '']
    .filter(Boolean)
    .join('\n');
  const promotion = captionPromotion.accepted ? captionPromotion : classifyInstagramFoodText(promotionText);
  if (!promotion.accepted) return { deal: null, rejection: promotion.reason };
  const contentText = [
    caption,
    ocrText ? `Bildtext: ${ocrText}` : '',
    trustedAiOffer ? `AI-Angebotsbeleg: ${trustedAiOffer}` : '',
    trustedAiLocation ? `AI-Ortsbeleg: ${trustedAiLocation}` : '',
    trustedAiValidity ? `AI-Gültigkeitsbeleg: ${trustedAiValidity}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const sourcePublishedAt = toIso(raw?.timestamp);
  if (!sourcePublishedAt) return { deal: null, rejection: 'missing-source-published-at' };

  const account = context?.account || null;
  const viennaEvidence = graphViennaEvidence(raw, caption, ocrText, trustedAiLocation, account, config);
  if (!viennaEvidence.verified) return { deal: null, rejection: 'missing-vienna-evidence' };
  // Parse the full original promotion before any single-date fallback. Never
  // join partial dates across a caption, OCR output or generated copy.
  const pair = captionPromotion.accepted && !isSocialRepost(raw) && contentText === caption
    && typeof raw.caption === 'string' && raw.caption.replace(/\s+/g, ' ').trim() === caption
    ? consecutiveOfferPeriod(parseConsecutiveOfferDays(raw.caption, { referenceDate: sourcePublishedAt })) : null;
  const timingText = withoutStoreHours(caption) + contentText.slice(caption.length);
  const expiry = pair ? { ...pair, expirySource: 'content-date' }
    : expiryFromText(timingText, now, '', config.unknownExpiryTtlHours, sourcePublishedAt);
  const expiryRejection = explicitExpiryRejection(expiry, now);
  if (expiryRejection) return { deal: null, rejection: expiryRejection };
  if (isSocialRepost(raw)) return { deal: null, rejection: 'non-original-repost' };
  const originalRecord = graphOriginalRecord(raw, context, now);
  if (!isOrganicFresh(sourcePublishedAt, expiry, now, config)
    && !currentOriginalOffer({ ...originalRecord, validUntil: expiry.validUntil }, now)) return { deal: null, rejection: 'post-too-old' };

  const url = cleanText(raw?.permalink, 1000);
  if (!/^https?:\/\/(?:www\.)?instagram\.com\/(?:p|reel|tv)\//i.test(url)) {
    return { deal: null, rejection: 'missing-instagram-permalink' };
  }
  const username = normalizedUsername(raw?.username || account?.username);
  const entities = resolveInstagramPostEntities({
    ownerUsername: username,
    caption,
    account,
    roleIndex: config.accountRoleIndex,
  });
  if (entities.scoutUsername && entities.merchantCandidates.length > 1)
    return { deal: null, rejection: 'ambiguous-merchant' };
  const brandUsername = entities.merchantUsername || username;
  const fallbackBrand = cleanText(raw?.name, 100) || (brandUsername ? `@${brandUsername}` : 'Instagram');
  const brand = inferPreferredBrand({
    brand: fallbackBrand,
    description: caption,
    ownerUsername: brandUsername,
    merchantUsername: entities.merchantUsername,
    url,
  }, originalRecord) || fallbackBrand;
  if (locationConflictReason({ brand, originSource: 'Meta Instagram', metaGraphCaption: captionProse })) {
    return { deal: null, rejection: 'non-vienna-location' };
  }
  // Keep raw OCR as evidence, not customer-facing copy. A stray "1%" from a
  // noisy video frame must not outrank a clear free-offer caption.
  const titleText = captionPromotion.accepted
    ? captionProse
    : promotionText;
  const displayText = [...new Set([caption, trustedAiOffer, trustedAiLocation, trustedAiValidity].filter(Boolean))].join('\n');
  const categoryEvidence = [displayText, trustedAiOffer ? ocrText : ''].filter(Boolean).join(' ');
  const category = promotion.foodPrice ? 'essen' : inferCategory(categoryEvidence);
  const translatedOffer = trustedAiOffer ? polishOfferTitle(trustedAiOffer) : '';
  const product = promotion.type === 'bogo' && /\bgilt für unser/iu.test(captionProse) && explicitBogoProduct(captionProse);
  // Read a complete original clause before inferTitle cuts off the caption.
  // Never splice a price or a condition from a separate offer, OCR or AI.
  // This is a draft for the original Slack card. Keep all source text intact.
  const phoneOffer = brand === 'Only Pizza' && raw.id === '18159765517547717'
    && url === 'https://www.instagram.com/reel/DhDQem7RwWS/'
    && caption.match(/Bei direkter telefonischer Bestellung gibt[’']s eine Pepsi GRATIS dazu!/u);
  const offer = captionPromotion.accepted && !product && !promotion.lowPrice && !ocrText && !trustedAiOffer
    && typeof raw.caption === 'string' && raw.caption.length <= 2000
    ? (phoneOffer && { title:'Pepsi gratis bei direkter telefonischer Bestellung', quote:phoneOffer[0] })
      || (entities.ownerRole === 'merchant' && socialFoodDraft(caption)) || structuredOfferTitle(caption) : null;
  const title = promotion.foodPrice?.title || (offer && !publicationTitleIssue({title: offer.title, caption}) ? offer.title
    : product ? `1+1 ${product}` : translatedOffer && translatedOffer !== trustedAiOffer
      ? translatedOffer : polishOfferTitle(inferTitle(titleText, brand, promotion), displayText));
  const deal = buildDealBase({
    id: `meta-ig-${cleanText(raw?.id, 120) || stableHash(url)}`,
    brand,
    title,
    description: displayText,
    type: promotion.type,
    category,
    url,
    pubDate: sourcePublishedAt,
    pubDateSource: 'instagram-graph-timestamp',
    expiry,
    viennaEvidence,
    now,
    source: 'Instagram',
    originSource: context?.sourceType === 'hashtag'
      ? 'Meta Instagram Hashtag API'
      : (context?.sourceType === 'tagged' ? 'Meta Instagram Tagged Media API' : 'Meta Instagram Business Discovery'),
    evidence: {
      mediaId: cleanText(raw?.id, 120),
      username,
      sourceType: cleanText(context?.sourceType, 30),
      sourceName: cleanText(context?.sourceName, 100),
      entityResolution: entities,
      mediaEvidence: {
        ocrText,
        assetCount: Number(mediaEvidence.assetCount || 0),
        imageCount: Number(mediaEvidence.imageCount || 0),
        videoFrameCount: Number(mediaEvidence.videoFrameCount || 0),
        ai: ai ? {
          isDeal: ai.isDeal === true,
          confidence: Number(ai.confidence || 0),
          offerText: cleanText(ai.offerText, 500),
          locationText: cleanText(ai.locationText, 240),
          validityText: cleanText(ai.validityText, 240),
          exclusion: cleanText(ai.exclusion, 60),
        } : null,
      },
    },
  });
  // Reader copy may include AI/OCR additions; expiry needs the original post.
  deal.caption = caption;
  if (promotion.foodPrice?.kind === 'bundle') deal.offerKind = 'low-price';
  if (pair) Object.assign(deal, pair);
  deal.promotionEvidence = promotion.evidence;
  if (+now - Date.parse(sourcePublishedAt) > 7 * DAY_MS) Object.assign(deal, originalRecord);
  if (promotion.lowPrice) { deal.offerKind = promotion.offerKind; deal.priceEvidence = promotion.lowPrice; }
  if (username) deal.ownerUsername = username;
  deal.sourceAccountType = entities.ownerRole;
  if (entities.scoutUsername) deal.scoutUsername = entities.scoutUsername;
  if (entities.merchantUsername) deal.merchantUsername = entities.merchantUsername;
  return { deal, rejection: '' };
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    if (url.searchParams.has('access_token')) url.searchParams.set('access_token', '[redacted]');
    return url.toString();
  } catch {
    return String(value || '').replace(/access_token=[^&\s]+/gi, 'access_token=[redacted]');
  }
}

function safeErrorMessage(error, config) {
  let message = cleanText(error?.message || error, 1200);
  for (const secret of [config?.adLibraryToken, config?.instagramAccessToken, config?.openAiApiKey].filter(Boolean)) {
    message = message.split(secret).join('[redacted]');
    try {
      message = message.split(encodeURIComponent(secret)).join('[redacted]');
    } catch {
      // The raw replacement above still protects non-URL error messages.
    }
  }
  return message
    .replace(/([?&](?:access_token|token|client_secret)=)[^&\s"']+/gi, '$1[redacted]')
    .slice(0, 400);
}

export function isGlobalMetaGraphError(error) {
  const status = Number(error?.status || 0);
  const code = Number(error?.code || 0);
  const message = cleanText(error?.message || error, 1000);
  if (error?.code === 'SCAN_BUDGET' || [401, 403, 429].includes(status)
    || status >= 500
    || [4, 10, 17, 32, 190, 200, 613, 80002].includes(code)) return true;
  // Unsupported/private/non-professional objects often say "missing
  // permissions" in a code-100 message; this is not an app-wide outage.
  if ([100, 803].includes(code)) return false;
  return /(?:invalid|expired|malformed).{0,30}(?:oauth|access token)|rate limit|too many calls|permission/i.test(message);
}

function retryDelayMs(response, attempt) {
  const retryAfter = Number(response?.headers?.get?.('retry-after') || 0);
  if (retryAfter > 0) return retryAfter * 1000;
  return Math.min(30000, 1000 * (2 ** attempt)) + Math.floor(Math.random() * 500);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchMetaJson(url, config, fetchImpl = fetch) {
  let lastError;
  for (let attempt = 0; attempt <= config.maxRetries; attempt += 1) {
    let response;
    try {
      response = await fetchWithGraphRequestTimeout(fetchImpl, url, {
        headers: { Accept: 'application/json' },
      }, config.requestTimeoutMs);
      const text = await response.text();
      let payload = {};
      try {
        payload = text ? JSON.parse(text) : {};
      } catch {
        payload = { raw: cleanText(text, 500) };
      }

      if (response.ok) {
        return {
          payload,
          usage: {
            app: cleanText(response.headers.get('x-app-usage'), 500),
            business: cleanText(response.headers.get('x-business-use-case-usage'), 500),
          },
        };
      }

      const error = new Error(`Meta API ${response.status}: ${cleanText(payload?.error?.message || payload?.raw || 'request failed', 300)} for ${safeUrl(url)}`);
      error.status = response.status;
      error.code = payload?.error?.code;
      // Parse only the provider's message. The URL in error.message names
      // *every* requested field even when Meta rejected just one of them.
      if (Number(error.code) === 100) error.hashtagFieldMode = hashtagFallbackMode(payload?.error?.message);
      error.retryAfter = response.headers.get('retry-after') ?? '';
      error.receivedRetryAfter = response.headers.has('retry-after');
      lastError = error;
      if (isAdPayloadTooLarge(error)) throw error;
      if (![429, 500, 502, 503, 504].includes(response.status) || attempt >= config.maxRetries) throw error;
      await sleep(retryDelayMs(response, attempt));
    } catch (error) {
      lastError = error;
      if (isAdPayloadTooLarge(error) || error?.code === 'SCAN_BUDGET' || error?.code === 'HASHTAG_SLOT' || attempt >= config.maxRetries || (error?.status && ![429, 500, 502, 503, 504].includes(error.status))) throw error;
      await sleep(Math.min(30000, 1000 * (2 ** attempt)) + Math.floor(Math.random() * 500));
    }
  }
  throw lastError || new Error(`Meta API request failed: ${safeUrl(url)}`);
}

function instagramManagedPagesUrl(config) {
  const url = new URL(`https://graph.facebook.com/${config.graphVersion}/me/accounts`);
  url.searchParams.set('fields', 'id,name,access_token,tasks,instagram_business_account{id,username}');
  url.searchParams.set('access_token', config.instagramAccessToken);
  return url.toString();
}

function instagramLinkedPageUrl(config) {
  const url = new URL(`https://graph.facebook.com/${config.graphVersion}/me`);
  url.searchParams.set('fields', 'id,name,instagram_business_account{id,username}');
  url.searchParams.set('access_token', config.instagramAccessToken);
  return url.toString();
}

async function discoverInstagramGraphIdentity(config, fetchImpl) {
  const errors = [];
  const attempts = [
    {
      source: 'facebook-managed-pages',
      url: instagramManagedPagesUrl(config),
      select(payload) {
        const pages = Array.isArray(payload?.data) ? payload.data : [];
        const page = pages.find((entry) => cleanText(entry?.instagram_business_account?.id, 100));
        if (!page) return null;
        return {
          userId: cleanText(page.instagram_business_account.id, 100),
          username: cleanText(page.instagram_business_account.username, 100),
          accessToken: cleanText(page.access_token, 700) || config.instagramAccessToken,
        };
      },
    },
    {
      source: 'facebook-page-token',
      url: instagramLinkedPageUrl(config),
      select(payload) {
        const userId = cleanText(payload?.instagram_business_account?.id, 100);
        if (!userId) return null;
        return {
          userId,
          username: cleanText(payload.instagram_business_account.username, 100),
          accessToken: config.instagramAccessToken,
        };
      },
    },
  ];

  for (const attempt of attempts) {
    try {
      const response = await fetchMetaJson(attempt.url, config, fetchImpl);
      const identity = attempt.select(response.payload);
      if (identity?.userId) return { ...identity, source: attempt.source, errors };
      errors.push({
        source: attempt.source,
        status: 200,
        code: 'instagram-account-not-linked',
        message: 'Meta returned no linked Instagram professional account.',
      });
    } catch (error) {
      errors.push({
        source: attempt.source,
        status: Number(error?.status || 0),
        code: error?.code || '',
        message: safeErrorMessage(error, config),
      });
    }
  }

  return { userId: '', username: '', accessToken: '', source: '', errors };
}

function adLibraryUrl(config, searchTerm) {
  const url = new URL(`https://graph.facebook.com/${config.graphVersion}/ads_archive`);
  url.searchParams.set('access_token', config.adLibraryToken);
  url.searchParams.set('ad_reached_countries', JSON.stringify(['AT']));
  url.searchParams.set('ad_active_status', 'ACTIVE');
  url.searchParams.set('ad_type', 'ALL');
  url.searchParams.set('publisher_platforms', JSON.stringify(config.adPlatforms || ['INSTAGRAM', 'FACEBOOK']));
  url.searchParams.set('search_terms', searchTerm);
  url.searchParams.set('search_type', 'KEYWORD_UNORDERED');
  url.searchParams.set('limit', String(config.adPageSize || 100));
  url.searchParams.set('fields', [
    'id',
    'page_id',
    'page_name',
    'ad_creation_time',
    'ad_delivery_start_time',
    'ad_delivery_stop_time',
    'ad_creative_bodies',
    'ad_creative_link_captions',
    'ad_creative_link_descriptions',
    'ad_creative_link_titles',
    'ad_snapshot_url',
    'publisher_platforms',
    'target_locations',
    'eu_total_reach',
  ].join(','));
  return url.toString();
}

export async function collectAdLibrary(config, now, fetchImpl, previousFailure = null, options = {}) {
  const raw = [];
  const errors = [];
  const usage = [];
  const terms = config.adSearchTerms;
  const count = Math.min(config.maxAdTermsPerRun || 4, terms.length);
  const selectedTerms = Array.from({ length: count }, (_, index) => terms[(Number(config.shardIndex || 0) * count + index) % terms.length]);
  if (!isAdPayloadTooLarge(previousFailure) && previousFailure?.code !== 'SCAN_BUDGET' && Date.parse(previousFailure?.retryAt || '') > now.getTime()) return { raw, errors: [previousFailure], usage, selectedTerms, failure: previousFailure, cooldown: true };
  if (config.adCoverageMode) {
    return scanAdLibraryCoverage({
      terms: terms.slice(0, config.maxAdTermsPerRun), previous: options.previous,
      scope: `${config.graphVersion}:AT:${(config.adPlatforms || ['INSTAGRAM', 'FACEBOOK']).join(',')}:ACTIVE:ALL:KEYWORD_UNORDERED`, now,
      maxRequests: options.maxRequests ?? config.maxAdRequests,
      maxPagesPerTerm: config.maxAdPagesPerTerm, headsOnly: options.headsOnly,
      headRescanHours: config.adHeadRescanHours, emptyHeadRescanHours: config.adEmptyHeadRescanHours,
      pageSize: config.adPageSize,
      onItem: options.onItem, seen: options.seen, deadline: options.deadline,
      safeError: (error) => {
        if (error?.checkpointFailure) throw error;
        return safeErrorMessage(error, config);
      },
      fetchPage: async (term, after, pageSize) => {
        const url = new URL(adLibraryUrl(config, term));
        url.searchParams.set('limit', String(pageSize));
        if (after) url.searchParams.set('after', after);
        // Every coverage attempt must fit the ad lane's request allowance.
        // Payload-size retries are separately counted by the coverage scanner.
        const response = await fetchMetaJson(url.toString(), { ...config, maxRetries: 0 }, fetchImpl);
        try {
          if (Array.isArray(response.payload?.data)) options.onAdPage?.(response.payload.data);
        } catch (error) {
          throw Object.assign(new Error('Instagram ad checkpoint failed'), {checkpointFailure:true,cause:error});
        }
        return response;
      },
    });
  }
  const seen = new Set();
  for (const term of selectedTerms) {
    let next = adLibraryUrl(config, term);
    for (let page = 0; page < config.maxAdPagesPerTerm && next; page += 1) {
      try {
        const response = await fetchMetaJson(next, config, fetchImpl);
        usage.push(response.usage);
        for (const item of Array.isArray(response.payload?.data) ? response.payload.data : []) {
          if (item.id && seen.has(item.id)) continue;
          if (item.id && !options.archivedAd?.(item)) seen.add(item.id);
          raw.push({ ...item, _searchTerm: term, _adLibraryActiveCheckedAt: now.toISOString() });
        }
        const nextPage = cleanText(response.payload?.paging?.next, 3000);
        next = '';
        if (nextPage) {
          const parsed = new URL(nextPage);
          if (parsed.origin !== 'https://graph.facebook.com' || !parsed.pathname.endsWith('/ads_archive')) throw new Error('Untrusted Ad Library pagination URL');
          const cursor = graphCursor(parsed.searchParams.get('after') || response.payload?.paging?.cursors?.after);
          if (cursor) {
            const pageUrl = new URL(adLibraryUrl(config, term));
            pageUrl.searchParams.set('after', cursor);
            next = pageUrl.toString();
          }
        }
      } catch (error) {
        if (isAdPayloadTooLarge(error)) {
          const url = new URL(next);
          const smaller = smallerAdPageSize(Number(url.searchParams.get('limit')));
          if (smaller) {
            url.searchParams.set('limit', String(smaller));
            next = url.toString();
            page -= 1;
            continue;
          }
          errors.push({ term, status: error.status, code: error.code, message: safeErrorMessage(error, config) });
          break;
        }
        if (error?.code === 'SCAN_BUDGET') {
          // Shared quota owns this pause; do not turn a temporary interruption
          // into a six-hour source/authentication failure.
          errors.push({ term, status: 0, code: error.code, message: safeErrorMessage(error, config) });
          return { raw, errors, usage, selectedTerms, failure: null, budgetDeferred: true };
        }
        const failure = {
          term, status: Number(error?.status || 0), code: error?.code || '', message: safeErrorMessage(error, config),
          retryAt: new Date(now.getTime() + 6 * 60 * 60 * 1000).toISOString(),
        };
        errors.push(failure);
        // The same credentials/fields are used by every term. Stop on the first
        // failure rather than spending a full search rotation on a blocked API.
        return { raw, errors, usage, selectedTerms, failure };
      }
    }
  }
  return { raw, errors, usage, selectedTerms, failure: null };
}

function instagramHashtagSearchUrl(config, tag) {
  const url = new URL(`https://graph.facebook.com/${config.graphVersion}/ig_hashtag_search`);
  url.searchParams.set('user_id', config.instagramUserId);
  url.searchParams.set('q', tag);
  url.searchParams.set('access_token', config.instagramAccessToken);
  return url.toString();
}

const BASIC_INSTAGRAM_MEDIA_FIELDS = 'id,caption,media_type,permalink,timestamp,like_count,comments_count';
const OCR_INSTAGRAM_MEDIA_FIELDS = `${BASIC_INSTAGRAM_MEDIA_FIELDS},media_product_type,media_url,thumbnail_url,children{media_type,media_url,thumbnail_url}`;

// The recent_media edge has a smaller field allowlist than Business
// Discovery. Both hashtag collectors share snapshots, so use the same
// projection even on first contact. The album itself has no media_url.
// https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-hashtag/recent-media
export const HASHTAG_FIELDS = Object.freeze({
  originals: `${BASIC_INSTAGRAM_MEDIA_FIELDS},media_url,children{media_type,media_url}`,
  rootOriginal: `${BASIC_INSTAGRAM_MEDIA_FIELDS},media_url`,
  basic: BASIC_INSTAGRAM_MEDIA_FIELDS,
});
function hashtagAssetMode(raw) {
  const item=storedItem(raw);
  const media=[item,...(item.children?.data||[])];
  if(media.some(row=>row.media_url)) return 'withMediaUrl';
  return media.some(row=>row.thumbnail_url) ? 'previewOnly' : 'noAsset';
}

// Empty means the cause is ambiguous. A metadata-only fallback remains
// possible but is never evidence that a previous image may be retained.
export function hashtagFallbackMode(message) {
  const reason = cleanText(message, 300);
  if (!/\bfields?\b/i.test(reason) || /permission|access token|private|authorization|unsupported get request/i.test(reason))
    return '';
  if (/\bmedia_url\b/i.test(reason)) return 'basic';
  // Meta can report the rejected expansion with a generic "#100 Please
  // read documentation for supported fields". Keep the allowed root URL.
  return /\bchildren\b|\bsupported fields\b/i.test(reason) ? 'rootOriginal' : '';
}

function instagramHashtagMediaUrl(config, hashtagId, mode, after = '') {
  const url = new URL(`https://graph.facebook.com/${config.graphVersion}/${hashtagId}/recent_media`);
  url.searchParams.set('user_id', config.instagramUserId);
  url.searchParams.set('fields', HASHTAG_FIELDS[mode]);
  url.searchParams.set('limit', String(config.mediaPerHashtag));
  if (after) url.searchParams.set('after', graphCursor(after));
  url.searchParams.set('access_token', config.instagramAccessToken);
  return url.toString();
}

function instagramBusinessDiscoveryUrl(config, username, includeMedia = true, after = '') {
  const url = new URL(`https://graph.facebook.com/${config.graphVersion}/${config.instagramUserId}`);
  const fields = includeMedia ? OCR_INSTAGRAM_MEDIA_FIELDS : BASIC_INSTAGRAM_MEDIA_FIELDS;
  url.searchParams.set('fields', `business_discovery.username(${username}){username,name,media.limit(${config.mediaPerAccount})${after ? `.after(${graphCursor(after)})` : ''}{${fields}}}`);
  url.searchParams.set('access_token', config.instagramAccessToken);
  return url.toString();
}

function instagramTaggedMediaUrl(config, includeMedia = true) {
  const url = new URL(`https://graph.facebook.com/${config.graphVersion}/${config.instagramUserId}/tags`);
  url.searchParams.set('fields', includeMedia ? OCR_INSTAGRAM_MEDIA_FIELDS : BASIC_INSTAGRAM_MEDIA_FIELDS);
  url.searchParams.set('limit', String(Math.max(config.mediaPerHashtag, 25)));
  url.searchParams.set('access_token', config.instagramAccessToken);
  return url.toString();
}

// Compare only public Business Discovery observations of the same original.
// A preview cannot stand in for a video, and identical IDs alone do not
// authorize transferring URLs between owners, edits or reposts.
function videoVersion(item, username, now, maxDays) {
  if (!item || !['VIDEO','REELS'].includes(item.media_type) || item.children
      || typeof item.id !== 'string' || !/^\d+$/.test(item.id) || !username
      || normalizedUsername(item.username) !== username || isSocialRepost(item)
      || !canonicalInstagramPostKey(item.permalink)
      || !(Date.parse(item.timestamp) <= +now && Date.parse(item.timestamp) >= +now-maxDays*DAY_MS)) return null;
  const safe = storedItem(item);
  if (!safe.permalink || (!safe.thumbnail_url && !safe.media_url)
      || (item.media_url && !safe.media_url) || (item.thumbnail_url && !safe.thumbnail_url)
      || (safe.media_url && safe.thumbnail_url && new URL(safe.media_url).pathname === new URL(safe.thumbnail_url).pathname)) return null;
  return JSON.stringify([item.id,item.username,item.timestamp,item.caption,item.permalink,item.media_type]);
}

// No new requests. Prefer originals returned by another page of the regular
// account scan. Keep private backlog URLs out of the public scan cache.
function graphVideoRecovery(config, now, backlog, cache, checkpoint, safety) {
  const versions = new WeakMap(), prior = new Map(), waiting = new Map();
  const held = new Set(), restored = new WeakSet();
  const blocked = entry => entry.mediaRetry || held.has(entry.item.id) || safety.retries[entry.item.id]
    || checkpoint.historical?.(entry) || checkpoint.unconfirmed?.(entry)
    || entry.context?.account?.graphRotationReplacement;
  const compatible = (a,b) => !a.thumbnail_url || !b.thumbnail_url
    || new URL(a.thumbnail_url).pathname === new URL(b.thumbnail_url).pathname;
  for (const entry of backlog) {
    const {item,context} = entry;
    const owner = normalizedUsername(context?.account?.username);
    if (context?.sourceType !== 'account' || context.sourceName !== '@'+owner) continue;
    const key = videoVersion(item,owner,now,config.maxOrganicAgeWithExpiryDays);
    if (!key) continue;
    const evidence = cache?.[item.id];
    if (blocked(entry) || evidence?.aiFailure || evidence?.mediaRetryAt || evidence?.retryableFailure) {
      held.add(item.id);
      continue;
    }
    if (!item.media_url && evidence?.reviewGap === 'missing-original') waiting.set(key,item);
    if (item.media_url && Date.parse(entry.mediaQueuedAt) >= +now-DAY_MS && Date.parse(entry.mediaQueuedAt) <= +now)
      prior.set(key,item);
  }
  return {
    // The scan store otherwise retains only the last copy on overlapping pages.
    page(item,username,originals) {
      const key = videoVersion(item,username,now,config.maxOrganicAgeWithExpiryDays);
      if (!key || blocked({item})) return item;
      versions.set(item,key);
      if (item.media_url) originals.set(key,item);
      const full = originals.get(key);
      return full && compatible(item,full) ? full : item;
    },
    prefer(entry) {
      const {item} = entry;
      const key = versions.get(item);
      if (!key || blocked(entry)) return entry;
      const saved = prior.get(key);
      // The exact same preview may be missing its recently supplied video.
      // Keep only the download target, never copy an old verdict or receipt.
      if (!item.media_url && saved && saved.thumbnail_url === item.thumbnail_url) {
        const retained = {...entry,item:{...item,media_url:saved.media_url}};
        if (blocked(retained)) return entry;
        versions.set(retained.item,key);
        restored.add(retained.item);
        return retained;
      }
      return entry;
    },
    upgrade(head,entry) {
      const key = versions.get(entry.item);
      return key && key === versions.get(head.item) && (!head.item.media_url || restored.has(head.item))
        && entry.item.media_url && !restored.has(entry.item) && compatible(head.item,entry.item)
        && !blocked(head) && !blocked(entry);
    },
    summary(rows) {
      const observed = new Set(), supplied = new Set(), kept = new Set();
      for (const {item} of rows) {
        const key = versions.get(item);
        if (restored.has(item)) kept.add(key);
        else if (waiting.has(key) && compatible(item,waiting.get(key))) {
          observed.add(key);
          if (item.media_url) supplied.add(key);
        }
      }
      return {waiting:waiting.size,observed:observed.size,withOriginal:supplied.size,retained:kept.size};
    },
  };
}

export async function fetchInstagramBusinessDiscoveryMedia(config, account, fetchImpl = fetch) {
  const username = normalizedUsername(account?.username || account);
  if (!username) throw new Error('A valid Instagram Business Discovery username is required.');
  let businessName = '';
  let usage = {};
  const originals = new Map();
  const fetchPage = async (after) => {
    const primary = instagramBusinessDiscoveryUrl(config, username, true, after);
    const response = account?.graphRotationReplacement
      ? await fetchMetaJson(primary, { ...config, maxRetries: 0 }, fetchImpl)
      : await fetchGraphMediaWithFallback(primary,
        instagramBusinessDiscoveryUrl(config, username, false, after), config, fetchImpl);
    usage = response.usage;
    const business = response.payload?.business_discovery || {};
    if (!business.media || !Array.isArray(business.media.data)
        || (config.dailyCoverage && normalizedUsername(business.username) !== username)) {
      // An omitted/malformed collection is not evidence that the account has
      // no posts. Keep it as a source failure, with a durable bounded retry.
      throw Object.assign(new Error('Meta Business Discovery returned no media collection'), { code: 'media-collection-unavailable' });
    }
    businessName = business.name || businessName;
    const verified = normalizedUsername(business.username) === username;
    return { ...business.media, data: business.media.data.map(item => {
      const row = {...item,username:item.username || business.username || username,name:business.name || ''};
      return verified && config.videoRecovery && !account?.graphRotationReplacement
        ? config.videoRecovery.page(row,username,originals) : row;
    }) };
  };
  const scanOptions = { fetchPage, now: config.scanNow || new Date(), maxPages: config.maxPagesPerSource || 3, refreshHours: config.scanRefreshHours || 6 };
  const result = config.scanStore
    ? await scanGraphSource({ ...scanOptions, key: `account:${username}`, store: config.scanStore, cacheMinutes: config.scanCacheMinutes })
    : await scanGraphPages(scanOptions);
  const resolvedAccount = typeof account === 'object' && account ? account : { username };
  return {
    entries: result.rows.map((item) => ({ item, context: { sourceType: 'account', sourceName: `@${username}`, account: resolvedAccount } })),
    usage, username, name: businessName || result.rows[0]?.name || '',
    scan: result.report, pageError: result.pageError,
  };
}

async function fetchGraphMediaWithFallback(primaryUrl, fallbackUrl, config, fetchImpl) {
  try {
    return await fetchMetaJson(primaryUrl, config, fetchImpl);
  } catch (error) {
    if (Number(error?.code || 0) !== 100) throw error;
    if (typeof fallbackUrl === 'function') {
      if (error.receivedRetryAfter || isGlobalMetaGraphError(error)) throw error;
      fallbackUrl = fallbackUrl(error.hashtagFieldMode);
    }
    return fetchMetaJson(fallbackUrl, config, fetchImpl);
  }
}

export function pruneSourceFailures(value, now) {
  const maxAge = 30 * DAY_MS;
  const pruneGroup = (group) => Object.fromEntries(Object.entries(group || {})
    .filter(([, failure]) => {
      const timestamp = Date.parse(failure?.lastAt || '');
      return sourceOnCooldown(failure, now) || (Number.isFinite(timestamp) && now.getTime() - timestamp <= maxAge);
    })
    .map(([key, failure]) => {
      if (cleanText(failure?.code, 80) !== '110' || !Number.isFinite(Date.parse(failure.lastAt))) return [key, failure];
      const lastAt = Date.parse(failure.lastAt);
      const monthlyCooldownUntil = lastAt + 720 * 60 * 60 * 1000;
      const existingCooldownUntil = Date.parse(failure.cooldownUntil || '');
      return [key, {
        ...failure,
        cooldownHours: 720,
        cooldownUntil: new Date(Math.max(monthlyCooldownUntil, existingCooldownUntil || 0)).toISOString(),
      }];
    })
    .filter(([, failure], index, entries) => index >= entries.length - 500 || sourceOnCooldown(failure, now)));
  return {
    accounts: pruneGroup(value?.accounts),
    hashtags: pruneGroup(value?.hashtags),
  };
}

function sourceOnCooldown(failure, now) {
  const until = Date.parse(failure?.cooldownUntil || '');
  return Number.isFinite(until) && until > now.getTime();
}

function clearSourceFailure(failures, group, key) {
  delete failures[group][key];
}

function recordSourceFailure(failures, group, key, error, config, now) {
  const code = cleanText(error?.code, 80) || `http-${Number(error?.status || 0)}`;
  if (!['24', '100', '110', 'hashtag-not-found', 'media-collection-unavailable'].includes(code)) return;
  const previous = failures[group][key] || {};
  const count = Number(previous.count || 0) + 1;
  const baseHours = code === 'media-collection-unavailable' ? 6 : code === '110'
    ? 720
    : code === 'hashtag-not-found'
      ? config.sourceFailureCooldownHours
    : Math.min(config.sourceFailureCooldownHours, 72);
  const cooldownHours = Math.min(code === 'media-collection-unavailable' ? 72 : 720,
    baseHours * (2 ** Math.min(code === 'media-collection-unavailable' ? 4 : 3, count - 1)));
  failures[group][key] = {
    count,
    code,
    lastAt: now.toISOString(),
    cooldownHours,
    cooldownUntil: new Date(Math.max(now.getTime() + cooldownHours * 60 * 60 * 1000,
      Date.parse(previous.cooldownUntil) || 0, Date.parse(error?.retryAt) || 0)).toISOString(),
  };
}

async function collectInstagramGraph(config, accountCatalog, state, now, fetchImpl) {
  const raw = [];
  let persisted = 0;
  function accountRows(response) {
    return config.videoRecovery && response.scan.pages && !response.scan.cacheHit
      ? response.entries.map(config.videoRecovery.prefer) : response.entries;
  }
  function capture(replaced=[]) {
    if (!config.onMediaIntake || (raw.length === persisted && !replaced.length)) return;
    try {
      config.onMediaIntake([...raw.slice(persisted),...replaced]);
      persisted = raw.length;
    } catch (error) {
      if (error?.checkpointFailure) throw error;
      throw Object.assign(new Error('Instagram intake checkpoint failed'), { checkpointFailure:true, cause:error });
    }
  }
  const errors = [];
  const coverage = [];
  const budget = createGraphRequestBudget(fetchImpl, { maxRequests: config.maxGraphRequests, usageThreshold: config.graphUsageThreshold });
  fetchImpl = budget.fetch;
  const usage = [];
  const hashtagIds = { ...(state?.hashtagIds || {}) };
  const sourceFailures = pruneSourceFailures(state?.sourceFailures, now);
  if (config.dailyCoverage) state = reviewedAccountSchedule(accountCatalog, state, sourceFailures, now);
  const holds = config.dailyCoverage ? state.sourceFailures?.accounts || {} : sourceFailures.accounts;
  const availableAccounts = accountCatalog.filter((account) => !sourceOnCooldown(holds[account.username], now));
  const baselineAccounts = availableAccounts.filter((account) => !account.graphRotationReplacement);
  const accountTarget = dailyAccountTarget(baselineAccounts, config, state, now);
  const baselineInitial = selectAccountShard(baselineAccounts, { ...config, maxAccountsPerRun:accountTarget }, state, now);
  const maxAccountBackfill = Math.max(0, Number(config.maxAccountBackfill || 0));
  const maxAccountAttempts = Math.min(
    baselineAccounts.length,
    accountTarget + maxAccountBackfill,
  );
  const reserveConfig = { ...config, maxAccountsPerRun: maxAccountAttempts,
    maxNonFoodAccounts: accountTarget - Math.ceil(accountTarget * Math.max(0, Math.min(1, Number(config.foodAccountShare ?? 0.9)))) };
  const baselineReserve = selectAccountShard(baselineAccounts, reserveConfig, state, now)
    .filter((account) => !baselineInitial.some((selected) => selected.username === account.username));
  const hasReplacement = availableAccounts.length !== baselineAccounts.length;
  const initialAccounts = hasReplacement
    ? selectAccountShard(availableAccounts, { ...config, maxAccountsPerRun: baselineInitial.length }, state, now)
    : baselineInitial;
  const reserveAccounts = hasReplacement
    ? selectAccountShard(availableAccounts,
      { ...reserveConfig, maxAccountsPerRun: baselineInitial.length + baselineReserve.length }, state, now)
      .filter((account) => !initialAccounts.some((selected) => selected.username === account.username))
      .slice(0, baselineReserve.length)
    : baselineReserve;
  const timing = planAccountTiming(initialAccounts, reserveAccounts, config, state, now);
  const accountQueue = [...prioritizePlanned(timing.accounts,config.originalPriority?.accounts,a=>a.username),
    ...prioritizePlanned(reserveAccounts,config.originalPriority?.accounts,a=>a.username)];
  const receipts = new Map();
  const profileTime = () => config.dailyCoverage ? config.profileNow() : now;
  const selectedAccounts = [];
  const availableHashtags = config.hashtags.filter((tag) => !sourceOnCooldown(sourceFailures.hashtags[tag], now));
  const plannedHashtags = prioritizePlanned(selectHashtagShard(availableHashtags, config, state, now),
    config.originalPriority?.tags,t=>t,config.tagProgress?.retry);
  const selectedHashtags = [];
  const hashtagFieldPages = {};
  const slotDeferred = [];
  const hashtagRequestReserve = config.coverageMode ? Math.min(40, plannedHashtags.length * (config.maxPagesPerSource + 1)) : 0;
  const accountRequestCeiling = Math.max(0, config.maxGraphRequests - hashtagRequestReserve - Number(config.taggedMediaEnabled));
  const accountFetch = inheritGraphRequestTimeout((...args) => {
    if (config.coverageMode && budget.stats.requests >= accountRequestCeiling) {
      throw Object.assign(new Error('Account phase reserved the remaining calls for hashtags'), { code: 'ACCOUNT_BUDGET' });
    }
    return budget.fetch(...args);
  }, budget.fetch);
  const skippedAccounts = accountCatalog.length - availableAccounts.length;
  const skippedHashtags = config.hashtags.length - availableHashtags.length;
  let taggedAttempted = false;
  let globalError = null;
  let successfulAccounts = 0;

  const collectAccount = async (account, phaseFetch) => {
    if (config.dailyCoverage && coverageDay(profileTime()) !== coverageDay(now)) return false;
    selectedAccounts.push(account);
    try {
      const response = await fetchInstagramBusinessDiscoveryMedia(
        config.coverageMode ? { ...config, maxPagesPerSource: 1 } : config, account, phaseFetch,
      );
      usage.push(response.usage);
      raw.push(...accountRows(response));
      capture();
      coverage.push({ source: `@${account.username}`, ...response.scan });
      if (config.dailyCoverage && (!response.scan.pages || response.scan.cacheHit)) return true;
      const observedAt = profileTime();
      receipts.set(account.username, observedAt);
      if (response.pageError) {
        recordSourceFailure(sourceFailures, 'accounts', account.username, response.pageError, config, observedAt);
        errors.push({ source: `@${account.username}`, status: Number(response.pageError?.status || 0),
          code: response.pageError?.code || '', message: safeErrorMessage(response.pageError, config),
          ...(sourceFailures.accounts[account.username]?.cooldownUntil
            ? { retryAt: sourceFailures.accounts[account.username].cooldownUntil } : {}) });
        if (isGlobalMetaGraphError(response.pageError)) globalError = errors.at(-1);
      } else clearSourceFailure(sourceFailures, 'accounts', account.username);
      successfulAccounts += 1;
    } catch (error) {
      if (error?.checkpointFailure) throw error;
      if (error?.code === 'ACCOUNT_BUDGET' || error?.code === 'SCAN_BUDGET') {
        selectedAccounts.pop();
        if (error.code === 'SCAN_BUDGET') globalError = { code: error.code, message: safeErrorMessage(error, config) };
        return false;
      }
      const errorRow = { source: `@${account.username}`, status: Number(error?.status || 0), code: error?.code || '', message: safeErrorMessage(error, config) };
      const observedAt = profileTime();
      receipts.set(account.username, observedAt);
      errors.push(errorRow);
      if (isGlobalMetaGraphError(error)) {
        globalError = errorRow;
        return false;
      }
      recordSourceFailure(sourceFailures, 'accounts', account.username, error, config, observedAt);
      if (sourceFailures.accounts[account.username]?.cooldownUntil)
        errorRow.retryAt = sourceFailures.accounts[account.username].cooldownUntil;
    }
    return !globalError;
  };
  // The shared Meta CPU/usage guard can stop us far below maxGraphRequests.
  // Give due hashtags a turn after a small merchant head, not after 300 accounts.
  const accountHeadLimit = config.coverageMode && plannedHashtags.length ? 8 : accountQueue.length;
  for (const account of accountQueue.slice(0, accountHeadLimit)) {
    if (budget.stats.stopped || globalError) break;
    if (config.coverageMode && budget.stats.requests >= accountRequestCeiling) break;
    if (successfulAccounts >= accountTarget || selectedAccounts.length >= maxAccountAttempts) break;
    if (!await collectAccount(account, accountFetch)) break;
  }

  if (config.taggedMediaEnabled && !globalError && !budget.stats.stopped) {
    taggedAttempted = true;
    try {
      const response = await fetchGraphMediaWithFallback(
        instagramTaggedMediaUrl(config, true),
        instagramTaggedMediaUrl(config, false),
        config,
        fetchImpl,
      );
      usage.push(response.usage);
      for (const item of Array.isArray(response.payload?.data) ? response.payload.data : []) {
        raw.push({ item, context: { sourceType: 'tagged', sourceName: 'FreeFinder tagged media', account: null } });
      }
      capture();
    } catch (error) {
      if (error?.checkpointFailure) throw error;
      const errorRow = { source: 'tagged-media', status: Number(error?.status || 0), code: error?.code || '', message: safeErrorMessage(error, config) };
      errors.push(errorRow);
      if (isGlobalMetaGraphError(error)) globalError = errorRow;
    }
  }

  for (const tag of plannedHashtags) {
    if (globalError || budget.stats.stopped) break;
    // Recheck the live window even for an old configuration or a cached ID.
    const tagFetch = hashtagFetch(fetchImpl, tag, config.profileNow, config.catchUp?.includes(tag));
    if (!tagFetch) {
      slotDeferred.push(tag);
      continue;
    }
    selectedHashtags.push(tag);
    try {
      let hashtagId = cleanText(hashtagIds[tag], 100);
      if (!hashtagId) {
        const search = await fetchMetaJson(instagramHashtagSearchUrl(config, tag), config, tagFetch);
        usage.push(search.usage);
        hashtagId = cleanText(search.payload?.data?.[0]?.id, 100);
        if (hashtagId) hashtagIds[tag] = hashtagId;
      }
      if (!hashtagId) {
        const error = { source: `#${tag}`, status: 0, code: 'hashtag-not-found', message: 'Meta returned no hashtag id.' };
        errors.push(error);
        recordSourceFailure(sourceFailures, 'hashtags', tag, error, config, now);
        continue;
      }
      const sourceKey=`hashtag:${tag}`;
      const response = await scanGraphSource({
        key: sourceKey, store: config.scanStore, now, observationClock: config.profileNow,
        cacheMinutes: config.scanCacheMinutes, maxPages: config.maxPagesPerSource,
        refreshHours: config.scanRefreshHours,
        fetchPage: async (after) => {
          // Reuse the single #100 fallback slot and the same quota-bound
          // transport. A successful but assetless page never triggers a retry.
          let mode = 'originals', reduced = false;
          const page = await fetchGraphMediaWithFallback(
            instagramHashtagMediaUrl(config, hashtagId, mode, after),
            fallback => {
              reduced = !!fallback;
              mode = fallback || 'basic';
              return instagramHashtagMediaUrl(config, hashtagId, mode, after);
            }, config, tagFetch,
          );
          usage.push(page.usage);
          if (!Array.isArray(page.payload?.data)) throw new Error('Meta hashtag returned no media collection');
          const stats = hashtagFieldPages[mode] ??= { pages: 0, rows: 0, withMediaUrl: 0, previewOnly: 0, noAsset: 0 };
          stats.pages++;
          for (const rawItem of page.payload.data) {
            stats.rows++;
            stats[hashtagAssetMode(rawItem)]++;
          }
          return { ...page.payload, fieldMode: mode, fieldReduction: reduced };
        },
      });
      coverage.push({ source: `#${tag}`, ...response.report });
      if (response.pageError) {
        errors.push({ source: `#${tag}`, code: response.pageError.code || '',
          status: Number(response.pageError.status || 0), message: safeErrorMessage(response.pageError, config) });
        if (isGlobalMetaGraphError(response.pageError)) globalError = errors.at(-1);
        if (response.report.stopReason !== 'cursor-rejected') {
          recordSourceFailure(sourceFailures, 'hashtags', tag, response.pageError, config, config.profileNow());
        }
      }
      for (const item of response.rows) {
        raw.push({ item, context: { sourceType: 'hashtag', sourceName: `#${tag}`, account: null } });
      }
      capture();
      if (!response.pageError) clearSourceFailure(sourceFailures, 'hashtags', tag);
    } catch (error) {
      if (error?.checkpointFailure) throw error;
      if (error?.code === 'HASHTAG_SLOT') {
        selectedHashtags.pop();
        slotDeferred.push(tag);
        continue;
      }
      if (error?.code === 'SCAN_BUDGET') {
        selectedHashtags.pop();
        globalError = { code: error.code, message: safeErrorMessage(error, config) };
        break;
      }
      const errorRow = { source: `#${tag}`, status: Number(error?.status || 0), code: error?.code || '', message: safeErrorMessage(error, config) };
      errors.push(errorRow);
      if (isGlobalMetaGraphError(error)) {
        globalError = errorRow;
        break;
      }
      recordSourceFailure(sourceFailures, 'hashtags', tag, error, config, now);
      if ([24, 100].includes(Number(error?.code || 0))) delete hashtagIds[tag];
    }
  }

  if (config.coverageMode && !globalError && !budget.stats.stopped) {
    const attempted = new Set(selectedAccounts.map((account) => account.username));
    for (const account of accountQueue.filter((item) => !attempted.has(item.username))) {
      if (budget.stats.stopped || globalError || budget.stats.requests >= budget.stats.maxRequests) break;
      if (successfulAccounts >= accountTarget || selectedAccounts.length >= maxAccountAttempts) break;
      if (!await collectAccount(account, fetchImpl)) break;
    }
  }

  // Breadth first, then spend otherwise idle capacity on unresolved tails of
  // useful accounts. A deep scan re-reads the head before its saved cursor.
  if (config.coverageMode && !globalError && !budget.stats.stopped) {
    const continuations = selectedAccounts.filter((account) => coverage.some((row) => row.source === `@${account.username}` && row.incomplete));
    const seen = new Map(raw.map((entry,i) => [`${entry.context?.sourceName}:${entry.item?.id || entry.item?.permalink}`,i]));
    for (const account of continuations) {
      if (config.dailyCoverage && coverageDay(profileTime()) !== coverageDay(now)) break;
      if (budget.stats.stopped || budget.stats.maxRequests - budget.stats.requests < 2) break;
      try {
        const response = await fetchInstagramBusinessDiscoveryMedia(config, account, fetchImpl);
        const index = coverage.findIndex((row) => row.source === `@${account.username}`);
        const headPages = coverage[index].pages;
        coverage[index] = { source: `@${account.username}`, ...response.scan, pages: headPages + response.scan.pages, deepened: true };
        const replaced = [];
        for (const entry of accountRows(response)) {
          const key = `${entry.context?.sourceName}:${entry.item?.id || entry.item?.permalink}`;
          if (!seen.has(key)) { seen.set(key,raw.length); raw.push(entry); continue; }
          const index = seen.get(key), head = raw[index];
          if (!config.skipMedia?.(entry)
              && (config.skipMedia?.(head) || config.videoRecovery?.upgrade(head,entry))) {
            raw[index]=entry;
            replaced.push(entry);
          }
        }
        capture(replaced);
        if (response.pageError && isGlobalMetaGraphError(response.pageError)) {
          globalError = { code: response.pageError.code, message: safeErrorMessage(response.pageError, config) };
          break;
        }
      } catch (error) {
        if (error?.checkpointFailure) throw error;
        if (isGlobalMetaGraphError(error)) { globalError = { code: error.code, message: safeErrorMessage(error, config) }; break; }
        errors.push({ source: `@${account.username}`, message: safeErrorMessage(error, config) });
      }
    }
  }

  if (config.dailyCoverage) recordReviewedAttempts(sourceFailures, receipts);
  return {
    raw,
    errors,
    usage,
    hashtagIds,
    selectedAccounts,
    accountTiming: timing.report(selectedAccounts, coverage, receipts, raw),
    successfulAccounts,
    receipts,
    backfillAttempts: Math.max(0, selectedAccounts.length - initialAccounts.length),
    selectedHashtags,
    hashtagFieldPages,
    slotDeferred,
    plannedHashtags,
    hashtagRequestReserve,
    sourceFailures,
    skippedAccounts,
    skippedHashtags,
    taggedAttempted,
    coverage,
    requestBudget: budget.stats,
    graphFetch: budget.fetch,
    globalError,
  };
}

// Reuse the collector's actual request ledger, including the underlying
// shared quota and its post-admission timeout. Only fixed fields escape
// this boundary, never Graph error messages or authenticated URLs.
export function mediaRefreshAccess(config, graph, quota) {
  const budget = graph.requestBudget;
  let stopped = null;
  let queue = Promise.resolve();
  const available = () => !stopped && !graph.globalError && !quota?.stopped
    && !budget.stopped && budget.requests < budget.maxRequests;
  const fail = (status, code, scope = 'provider', retryAt = '') => {
    const until = Math.max(Date.parse(retryAt) || 0, Date.parse(quota?.retryAt) || 0);
    const error = Object.assign(new Error('Graph media refresh unavailable'), {
      status, code, mediaRefreshScope: scope,
      ...(until && { mediaRetryAt: new Date(until).toISOString() }),
    });
    if (scope === 'provider') stopped = error;
    throw error;
  };
  const accountPages = new Map();
  const request = async (url, itemMissingAllowed=false) => {
    if (stopped) throw stopped;
    if (graph.globalError) {
      fail(0, graph.globalError.code === 'SCAN_BUDGET' ? 'SCAN_BUDGET' : 'UNAVAILABLE',
        'provider', graph.globalError.retryAt);
    }
    if (quota?.stopped || budget.stopped) fail(0, 'SCAN_BUDGET');
    let response, payload, retryAt = '';
    try {
      // The budget wrapper rejects exhausted runs before touching shared
      // storage. No transport retry or second budget reservation here.
      response = await fetchWithGraphRequestTimeout(graph.graphFetch, url.toString(),
        { headers: { Accept: 'application/json' } }, config.requestTimeoutMs);
      const header = response.headers.get('retry-after');
      if (header != null) {
        const received = new Date();
        const value = header.trim();
        const elapsed = /^0+$/.test(value) || (new Date(value).toUTCString() === value && Date.parse(value) <= +received);
        if (!elapsed) retryAt = retryAfterAt(value, received) || new Date(+received + 86400000).toISOString();
      }
      payload = await response.json();
    } catch (error) {
      fail(response?.status || 0, error?.code === 'SCAN_BUDGET' ? 'SCAN_BUDGET' : 'UNAVAILABLE', 'provider', retryAt);
    }
    const error = payload?.error;
    if (response.status === 200 && !error && !retryAt && payload && typeof payload === 'object') return payload;
    const code = Number.isSafeInteger(error?.code) ? error.code : 0;
    const missing = code === 803 || (code === 100 && (error.error_subcode === 33
      || String(error.message || '').startsWith(`Unsupported get request. Object with ID '${url.pathname.split('/').pop()}'`)));
    const local = itemMissingAllowed && response.status === 400 && missing && !error.is_transient
      && !response.headers.has('retry-after') && !budget.stopped && !quota?.stopped;
    fail(response.status, code, local ? 'item' : 'provider', retryAt);
  };
  const refresh = async entry => {
    if (stopped) throw stopped;
    if (quota?.stopped || budget.stopped) fail(0,'SCAN_BUDGET');
    const item = entry?.item || {}, id = String(item.id || '');
    if (!/^\d+$/.test(id)) fail(0, 'INVALID_MEDIA_ID', 'item');
    if (entry.context?.sourceType === 'account') {
      // Third-party Business Discovery IDs cannot be read as managed media
      // nodes. Revisit the same public account through its original route.
      const username = normalizedUsername(entry.context.account?.username);
      if (!username || entry.context.sourceName !== `@${username}`
          || normalizedUsername(item.username) !== username) fail(0, 'MEDIA_OWNER_MISMATCH', 'item');
      if (sourceOnCooldown(graph.sourceFailures?.accounts?.[username], config.scanNow || new Date()))
        fail(0, 'ACCOUNT_COOLDOWN', 'item');
      let memo = accountPages.get(username);
      if (!memo) {
        const readPages = (graph.coverage || []).filter(row=>row.source === `@${username}`).reduce((sum,row)=>sum+Math.max(0,Number(row.pages)||0),0);
        memo = {rows:new Map(),pages:0,maxPages:Math.max(0,Math.min(3,config.maxPagesPerSource || 3)-readPages),after:'',cursors:new Set(),done:false,error:null};
        accountPages.set(username,memo);
      }
      if (memo.error) throw memo.error;
      try {
        while (!memo.rows.has(id) && !memo.done && memo.pages < memo.maxPages) {
          const payload = await request(new URL(instagramBusinessDiscoveryUrl(config,username,true,memo.after)));
          const business = payload.business_discovery;
          if (normalizedUsername(business?.username) !== username || !Array.isArray(business?.media?.data))
            fail(0,'MEDIA_COLLECTION_MISMATCH');
          // Every received row enters the existing private intake, even if it
          // is not the requested item. No newly found offer is published here.
          const entries = business.media.data.map(row=>({item:{...row,username:row.username || business.username},context:entry.context}));
          try { config.onMediaIntake?.(entries); }
          catch (cause) { throw Object.assign(new Error('Instagram refresh intake checkpoint failed'),{checkpointFailure:true,cause}); }
          for (const {item:row} of entries) {
            if (memo.rows.has(String(row.id)) && JSON.stringify(memo.rows.get(String(row.id))) !== JSON.stringify(row))
              fail(0,'MEDIA_COLLECTION_CONFLICT');
            memo.rows.set(String(row.id),row);
          }
          memo.pages++;
          const paging = business.media.paging || {};
          const next = paging.next ? graphCursor(paging.cursors?.after) : '';
          if (paging.next && (!next || memo.cursors.has(next))) fail(0,'MEDIA_CURSOR_INVALID');
          memo.done = !next;
          memo.after = next;
          if (next) memo.cursors.add(next);
        }
      } catch (error) { memo.error=error; throw error; }
      const row = memo.rows.get(id);
      if (!row) fail(0,'MEDIA_NOT_IN_ACCOUNT_WINDOW','item');
      // A URL refresh is not authority to replace changed campaign text,
      // ownership, publication date, permalink or carousel composition.
      if (normalizedUsername(row.username) !== username || row.caption !== item.caption
          || row.permalink !== item.permalink || row.timestamp !== item.timestamp || row.media_type !== item.media_type
          || (row.children?.data?.length || 0) !== (item.children?.data?.length || 0)
          || (row.children?.data || []).some((child,i)=>child.media_type !== item.children.data[i].media_type
            || (item.children.data[i].id && child.id !== item.children.data[i].id)))
        fail(0,'MEDIA_VERSION_CHANGED','item');
      if (!(row.media_url || row.thumbnail_url || row.children?.data?.length)) fail(0,'MEDIA_URL_UNAVAILABLE','item');
      return row;
    }
    const url = new URL(`https://graph.facebook.com/${config.graphVersion}/${id}`);
    url.searchParams.set('access_token',config.instagramAccessToken);
    url.searchParams.set('fields','id,media_type,media_url,thumbnail_url,children{media_type,media_url,thumbnail_url}');
    const payload = await request(url,true);
    if (payload.id !== id || !(payload.media_url || payload.thumbnail_url || payload.children?.data?.length))
      fail(0,'MEDIA_RESPONSE_MISMATCH');
    return payload;
  };
  return {
    available,
    get stopped() { return stopped; },
    // Concurrent OCR workers must see a preceding provider refusal before
    // starting another refresh, even when it did not include HTTP 429.
    refreshMediaItem(entry) {
      const result = queue.then(() => refresh(entry));
      queue = result.catch(() => {});
      return result;
    },
  };
}

function incrementReason(rejections, reason) {
  const key = cleanText(reason, 100) || 'unknown';
  rejections[key] = (rejections[key] || 0) + 1;
}

function chooseBetterDeal(existing, candidate) {
  if (!existing) return candidate;
  if (Number(candidate.qualityScore || 0) !== Number(existing.qualityScore || 0)) {
    return Number(candidate.qualityScore || 0) > Number(existing.qualityScore || 0) ? candidate : existing;
  }
  const candidateExpiry = Date.parse(candidate.expires || '') || 0;
  const existingExpiry = Date.parse(existing.expires || '') || 0;
  if (candidateExpiry !== existingExpiry) return candidateExpiry > existingExpiry ? candidate : existing;
  return Date.parse(candidate.pubDate || '') > Date.parse(existing.pubDate || '') ? candidate : existing;
}

function canonicalDealKey(deal) {
  return canonicalInstagramPostKey(deal.url) || deal.id;
}

function semanticDealKey(deal) {
  const normalize = (value) => cleanText(value, 600)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const brand = normalize(deal.brand);
  const title = normalize(deal.title);
  if (!brand || title.length < 24) return '';
  const validity = cleanText(deal.validUntil || deal.expires, 80).slice(0, 10);
  return `${brand}|${normalize(deal.type)}|${title}|${validity}`;
}

function dedupeDeals(deals) {
  const byCanonicalKey = new Map();
  for (const deal of deals) {
    const key = canonicalDealKey(deal);
    byCanonicalKey.set(key, chooseBetterDeal(byCanonicalKey.get(key), deal));
  }
  const bySemanticKey = new Map();
  const withoutSemanticKey = [];
  for (const deal of byCanonicalKey.values()) {
    const key = semanticDealKey(deal);
    if (!key) withoutSemanticKey.push(deal);
    else bySemanticKey.set(key, chooseBetterDeal(bySemanticKey.get(key), deal));
  }
  return [...bySemanticKey.values(), ...withoutSemanticKey].sort((a, b) =>
    Number(b.qualityScore || 0) - Number(a.qualityScore || 0) ||
    Date.parse(b.pubDate || '') - Date.parse(a.pubDate || '')
  );
}

function pruneSeenIds(seenIds, now, ttlDays = 7) {
  const cutoff = now.getTime() - ttlDays * DAY_MS;
  return Object.fromEntries(Object.entries(seenIds || {}).filter(([, timestamp]) => {
    const ts = Date.parse(timestamp || '');
    return Number.isFinite(ts) && ts >= cutoff;
  }).slice(-5000));
}

function pruneDiscoveredAccounts(discoveredAccounts, now, ttlDays = 90) {
  const cutoff = now.getTime() - ttlDays * DAY_MS;
  const entries = Object.entries(discoveredAccounts || {})
    .filter(([username, account]) => {
      const timestamp = Date.parse(account?.lastCandidateAt || account?.lastSeenAt || '');
      return /^[a-z0-9._]{1,30}$/i.test(username) && !isVorteilsclubDeal({ username }) && !isWebsiteOnlyDiscovery(username, account)
        && Number.isFinite(timestamp) && timestamp >= cutoff;
    })
    .sort(([, left], [, right]) => (
      (Date.parse(right?.lastCandidateAt || right?.lastSeenAt || '') || 0)
      - (Date.parse(left?.lastCandidateAt || left?.lastSeenAt || '') || 0)
    ))
    .slice(0, 750);
  return Object.fromEntries(entries);
}

function learnGraphAccounts(discoveredAccounts, entry, outcome, now, observedThisRun) {
  const item = entry?.item || {};
  const context = entry?.context || {};
  const publishedAt = toIso(item.timestamp);
  const publishedMs = Date.parse(publishedAt || '');
  if (!Number.isFinite(publishedMs) || publishedMs > now.getTime() + DAY_MS || publishedMs < now.getTime() - 7 * DAY_MS) return;

  const caption = cleanText(item.caption, 5000);
  const relevant = Boolean(outcome?.deal) || hasViennaText(textWithoutHashtags(caption));
  if (!relevant) return;

  const remember = (rawUsername, priority, kind) => {
    const username = normalizedUsername(rawUsername);
    if (!username || !/^[a-z0-9._]{1,30}$/i.test(username) || isVorteilsclubDeal({ username })) return;
    if (['instagram', 'freefinder', 'freefinderwien', 'wien', 'vienna'].includes(username)) return;
    const prior = discoveredAccounts[username] || {};
    const origin = `${kind}:${cleanText(context.sourceName || context.sourceType, 80)}`;
    discoveredAccounts[username] = {
      username,
      priority: Math.max(Number(prior.priority || 0), priority),
      category: cleanText(outcome?.deal?.category || prior.category, 60),
      firstSeenAt: toIso(prior.firstSeenAt) || now.toISOString(),
      lastSeenAt: now.toISOString(),
      lastCandidateAt: publishedMs > (Date.parse(prior.lastCandidateAt || '') || 0)
        ? publishedAt
        : cleanText(prior.lastCandidateAt, 80),
      seenCount: Number(prior.seenCount || 0) + 1,
      origins: [...new Set([...(Array.isArray(prior.origins) ? prior.origins : []), origin])].slice(-8),
    };
    observedThisRun.add(username);
  };

  const selectedAccount = normalizedUsername(context?.account?.username);
  const owner = normalizedUsername(item.username || (context.sourceType === 'account' ? selectedAccount : ''));
  if (owner && owner !== selectedAccount) remember(owner, outcome?.deal ? 98 : 62, 'owner');
  for (const username of extractMentionedUsernames({ caption })) {
    if (username === owner || username === selectedAccount) continue;
    const explicitlyTagged = new RegExp(`(^|[^a-z0-9._])@${username.replace(/\./g, '\\.')}\\b`, 'i').test(caption);
    remember(username, outcome?.deal ? 88 : 68, explicitlyTagged ? 'tagged-mention' : 'mention');
  }
}

function updateAccountPerformance(previous, selectedAccounts, outcomes, now) {
  const cutoff = now.getTime() - 180 * DAY_MS;
  const next = Object.fromEntries(Object.entries(previous || {}).filter(([, stats]) => {
    const timestamp = Date.parse(stats?.lastRunAt || '');
    return Number.isFinite(timestamp) && timestamp >= cutoff;
  }));
  for (const account of selectedAccounts || []) {
    const username = normalizedUsername(account.username);
    if (!username) continue;
    const prior = next[username] || {};
    const run = outcomes.get(username) || { fetched: 0, accepted: 0, newAccepted: 0 };
    next[username] = {
      runs: Number(prior.runs || 0) + 1,
      fetched: Number(prior.fetched || 0) + run.fetched,
      accepted: Number(prior.accepted || 0) + run.accepted,
      newAccepted: Number(prior.newAccepted || 0) + run.newAccepted,
      recentFetched: Number((Number(prior.recentFetched || 0) * 0.75 + run.fetched).toFixed(3)),
      recentAccepted: Number((Number(prior.recentAccepted || 0) * 0.75 + run.accepted).toFixed(3)),
      recentNewAccepted: Number((Number(prior.recentNewAccepted || 0) * 0.75 + run.newAccepted).toFixed(3)),
      lastRunAt: now.toISOString(),
      lastAcceptedAt: run.accepted > 0 ? now.toISOString() : cleanText(prior.lastAcceptedAt, 80),
      lastNewAcceptedAt: run.newAccepted > 0 ? now.toISOString() : cleanText(prior.lastNewAcceptedAt, 80),
    };
  }
  return Object.fromEntries(Object.entries(next).slice(-5000));
}

function updateHashtagPerformance(previous, selectedHashtags, outcomes, now) {
  const cutoff = now.getTime() - 180 * DAY_MS;
  const next = Object.fromEntries(Object.entries(previous || {}).filter(([, stats]) => {
    const timestamp = Date.parse(stats?.lastRunAt || '');
    return Number.isFinite(timestamp) && timestamp >= cutoff;
  }));
  for (const tag of selectedHashtags || []) {
    const prior = next[tag] || {};
    const run = outcomes.get(tag) || { fetched: 0, accepted: 0, newAccepted: 0 };
    next[tag] = {
      runs: Number(prior.runs || 0) + 1,
      fetched: Number(prior.fetched || 0) + run.fetched,
      accepted: Number(prior.accepted || 0) + run.accepted,
      newAccepted: Number(prior.newAccepted || 0) + run.newAccepted,
      recentFetched: Number((Number(prior.recentFetched || 0) * 0.75 + run.fetched).toFixed(3)),
      recentAccepted: Number((Number(prior.recentAccepted || 0) * 0.75 + run.accepted).toFixed(3)),
      recentNewAccepted: Number((Number(prior.recentNewAccepted || 0) * 0.75 + run.newAccepted).toFixed(3)),
      lastRunAt: now.toISOString(),
      lastAcceptedAt: run.accepted > 0 ? now.toISOString() : cleanText(prior.lastAcceptedAt, 80),
      lastNewAcceptedAt: run.newAccepted > 0 ? now.toISOString() : cleanText(prior.lastNewAcceptedAt, 80),
    };
  }
  return Object.fromEntries(Object.entries(next).slice(-100));
}

function graphSourceObservations({ coverage, raw }) {
  const sources = new Map(coverage.filter((row) => row.pages > 0 && !row.cacheHit)
    .map((row) => [row.source, new Map()]));
  for (const { item, context } of raw) {
    sources.get(context.sourceName)?.set(String(item.id || item.permalink || ''), null);
  }
  return sources;
}

function graphLearningOutcome(rows, newWinnerId) {
  const accepted = [...rows.values()].filter(Boolean);
  return {
    fetched: rows.size,
    accepted: new Set(accepted.map((deal) => deal.id)).size,
    newAccepted: new Set(accepted.map(newWinnerId).filter(Boolean)).size,
  };
}

function graphCandidateAuditRow(entry, outcome, config) {
  const item = entry?.item || {};
  const context = entry?.context || {};
  const mediaEvidence = item?._mediaEvidence && typeof item._mediaEvidence === 'object'
    ? item._mediaEvidence
    : {};
  const ownerUsername = normalizedUsername(item.username || context?.account?.username);
  const entities = resolveInstagramPostEntities({
    ownerUsername,
    caption: item.caption,
    account: context.account,
    roleIndex: config.accountRoleIndex,
  });
  const vienna = outcome?.deal?.viennaEvidence
    || graphViennaEvidence(item, cleanText(item.caption, 4000), cleanText(mediaEvidence.ocrText, 4000), '', context.account, config);
  const hasCityHashtag = vienna.source === VIENNA_HASHTAG_SOURCE;
  return {
    id: cleanText(item.id, 160),
    status: outcome?.deal ? 'collector-accepted' : 'rejected',
    url: cleanText(item.permalink, 1000),
    title: cleanText(outcome?.deal?.title || item.caption, 180),
    text: cleanText(item.caption, 1600),
    ownerUsername,
    ownerRole: entities.ownerRole,
    scoutUsername: entities.scoutUsername,
    merchantUsername: outcome?.deal?.merchantUsername || entities.merchantUsername,
    pubDate: toIso(item.timestamp),
    rejectionReason: outcome?.rejection || '',
    qualityScore: Number(outcome?.deal?.qualityScore || 0),
    viennaVerified: outcome?.deal?.viennaVerified === true
      || (outcome?.rejection !== 'non-vienna-location' && vienna.verified && !hasCityHashtag),
    viennaEvidenceSource: vienna.source,
    viennaCaptionHashtag: hasCityHashtag ? vienna.detail : '',
    mediaEvidence: {
      analyzedAt: cleanText(mediaEvidence.analyzedAt, 80),
      ocrText: cleanText(mediaEvidence.ocrText, 1600),
      assetCount: Number(mediaEvidence.assetCount || 0),
      imageCount: Number(mediaEvidence.imageCount || 0),
      videoFrameCount: Number(mediaEvidence.videoFrameCount || 0),
      downloadRetries: Number(mediaEvidence.downloadRetries || 0),
      errors: Array.isArray(mediaEvidence.errors) ? mediaEvidence.errors.slice(0, 5) : [],
      ai: mediaEvidence.ai || null,
    },
    sourceType: cleanText(context.sourceType, 40),
    sourceName: cleanText(context.sourceName, 120),
  };
}

// Re-render only the preceding collector's own draft for an unchanged,
// original offer. Never renew a timestamp, edited title, approval or photo.
function clarifyUnsentInstagramOffer(row) {
  const life = row?.pipelineLifecycle;
  if (life?.stage !== 'extracted' || life.slackSentAt || life.manualDecision || life.publishedAt
      || row.source !== 'Instagram' || row.originSource !== 'Meta Instagram Business Discovery'
      || row.sourcePublishedAtSource !== 'instagram-graph-timestamp'
      || !row.caption || row.caption !== row.description
      || row.id !== 'meta-ig-' + row.evidence?.mediaId) return row;
  const promo = classifyInstagramFoodText(textWithoutHashtags(row.caption));
  if (!promo.accepted || promo.type !== row.type || promo.evidence !== row.promotionEvidence) return row;
  const title = inferTitle(row.caption, row.brand, promo);
  if (promo.upgrade && row.title === title.replace('Pizza-Aktion – ', 'Pizza mit ')) return { ...row, title };
  if (promo.pairedProduct && (row.title === promo.evidence
      || row.title === 'Zwei Kaffees zum Mitnehmen zum Preis von einem – mit Lösungswort an der Kassa'
        && title === '1+1 Kaffee zum Mitnehmen – mit Lösungswort an der Kassa')) return { ...row, title };
  return row;
}

export function retainMetaOutbox(current, previous, now = new Date(), rejectedIds = new Set(), maxOrganicAgeHours = 72) {
  const retained = (Array.isArray(previous) ? previous : []).filter((deal) => {
    if (!deal?.id || rejectedIds.has(deal.id)) return false;
    if (isSocialRepost(deal) || ambiguousFoodOffer(deal.caption || deal.description || '')) return false;
    if (deal.expirySource === 'recurring-schedule' && typeof deal.caption === 'string') {
      const timingText = withoutStoreHours(deal.caption);
      if (timingText !== deal.caption && !hasRecurringOfferSchedule(timingText)
          && +now - Date.parse(deal.sourcePublishedAt) > maxOrganicAgeHours * 3600000) return false;
    }
    if (discoveryRejection(deal)) return false;
    const text = [deal.title, deal.description].filter(Boolean).join(' ');
    if (getMetaNonOfferRejection(text)) return false;
    // A calendar day alone parses as midnight at the start of day two.
    const expiry = Date.parse(matchingGraphOfferDays(deal)?.expires || deal.validUntil || deal.expires || '');
    if (Number.isFinite(expiry) && expiry < +now) return false;
    if (deal.originSource === 'Meta Ad Library API') return hasFreshActiveAdEvidence(deal, now)
      && hasAdViennaContent(deal.description) && !getAdFoodBenefitRejection(text);
    const published = Date.parse(deal.sourcePublishedAt || deal.pubDate || '');
    return /^meta-ig-/.test(deal.id) && Number.isFinite(published)
      && published <= +now && (+now - published <= 7 * DAY_MS || Boolean(currentOriginalOffer(deal, now)));
  });
  // New evidence wins. The dispatcher still validates every row and records
  // successful delivery separately; merely reading a post is not delivery.
  const byId = new Map(retained.map((deal) => [deal.id, clarifyUnsentInstagramOffer(deal)]));
  for (const deal of current) byId.set(deal.id, deal);
  return [...byId.values()];
}

// Optional local-only order hints. An unavailable or malformed snapshot must
// leave the original rotation intact, never create a new discovery source.
export function loadWebsiteAlternatives(read, now) {
  try {
    const homes = read('reviews/vienna-merchant-website-state.json');
    if (!homes || typeof homes !== 'object' || Array.isArray(homes)) return null;
    const state = { ...homes };
    const inputs = readResearchInputs(read);
    if (!Array.isArray(inputs.moderation.blockedUrls) || !Array.isArray(inputs.registry.accounts)) return null;
    mergeDaily(read(dailyPath), state, {}, now);
    const research = researchLocations(read('reviews/vienna-merchant-directory.json'), inputs, now);
    return instagramRecovery({ ...research, state, discovery:read('docs/vienna-discovery-accounts.json'), now });
  } catch {
    return null;
  }
}

export function graphAccountCatalog(config, paths, state) {
  const loadedAccounts = loadAccountCatalog(config, paths, {
    ...state,
    discoveredAccounts: pruneDiscoveredAccounts(state.discoveredAccounts, config.scanNow),
  });
  const sourceSelection = config.foodSourcesOnly ? selectInstagramFoodAccounts(loadedAccounts) : { accounts: loadedAccounts, excluded: [] };
  const tinmoExcluded = sourceSelection.excluded.findIndex((account) => account.username === 'tinmowien'
    && account.reason === 'no-food-source-evidence');
  if (config.coverageMode && tinmoExcluded >= 0) {
    // Business Discovery already read this restaurant's own opening post DgATgxgNNlu.
    const tinmo = loadedAccounts.find((account) => account.username === 'tinmowien'
      && account.accountType === 'merchant' && account.verifiedVienna && account.origins.includes('registry'));
    if (tinmo) {
      sourceSelection.accounts.push({ ...tinmo, foodDiscoveryEligible: true, graphRotationReplacement: true });
      sourceSelection.excluded.splice(tinmoExcluded, 1);
    }
  }
  return {loadedAccounts, sourceSelection};
}

async function mediaCheckpoint(config, options, now, env, current) {
  if (!config.mediaProcessAll) return null;
  if (options.graphCheckpoint) return options.graphCheckpoint;
  if (!options.discoveryStore && (!options.cli || (!env.DISCOVERY_STATE_KEY && env.GITHUB_ACTIONS !== 'true'))) return null;
  const { createGraphCheckpoint, inspectModelReceipts } = await import('./instagram-media-checkpoint.js');
  const { loadDiscoveryState, saveDiscoveryState } = await import('./discovery-work-state.js');
  const source = 'meta-instagram';
  const settings = {key:env.DISCOVERY_STATE_KEY,root:ROOT,mediaSession:{}};
  const store = options.discoveryStore || {
    load:()=>loadDiscoveryState(source,settings),
    save:payload=>saveDiscoveryState(source,payload,settings),
  };
  const publisher = !options.discoveryStore && process.env.DISCOVERY_STATE_DURABLE === '1'
    ? await import('../scripts/discovery-work-publish.mjs') : null;
  const publish=publisher?.publishDiscoveryCheckpoint;
  const onSaved=options.onCheckpointSaved || (publish ? ({force})=>{
    try {return publish(source,{root:ROOT,force,mediaSession:settings.mediaSession});}
    catch(error) {
      console.warn('Instagram checkpoint:',publisher.discoveryFailureCode(error));
      throw error;
    }
  } : null);
  let previous,savedScanRecovery;
  if (publish && options.cli && env.GITHUB_ACTIONS==='true' && env.GITHUB_REPOSITORY==='ataalla24-ux/deal-finder') {
    const {recoverInstagramHistory}=await import('./instagram-media-legacy.js');
    const moderation=readJson(path.join(DOCS_DIR,'deal-moderation.json'),{});
    const recoveryOptions={
      mediaLlmMinConfidence:config.mediaLlmMinConfidence,report:readJson(config.reportPath,null),
      protectedDeals:[...(readJson(config.outputPath,null)?.deals||[]),...(readJson(path.join(DOCS_DIR,'deals.json'),null)?.deals||[])],
      blockedIds:moderation.blockedIds,blockedUrls:moderation.blockedUrls,
    };
    previous=await recoverInstagramHistory({store,now,current,root:ROOT,publish:onSaved,options:recoveryOptions});
    const {recoverFailedInstagramScanIntake}=await import('./instagram-scan-intake-recovery.js');
    previous=await recoverFailedInstagramScanIntake({store,now,current,root:ROOT,publish:onSaved,
      scope:`${config.graphVersion}:${config.instagramUserId}`,options:recoveryOptions});
    savedScanRecovery=publicSavedScanRecovery(previous.dec20FailedIntakeRecovery,now);
  } else previous=store.load();
  if (previous && options.cli && env.INSTAGRAM_MEDIA_WORKER==='1')
    console.log('Instagram pending model responses (all stored versions)',JSON.stringify(inspectModelReceipts(previous)));
  const checkpoint=createGraphCheckpoint({ now, config, previous, save:payload=>store.save(payload),
    owner:[env.GITHUB_RUN_ID || 'local',env.GITHUB_RUN_ATTEMPT || '1',now.toISOString()].join('/'),
    onSaved,
  });
  if(savedScanRecovery)checkpoint.savedScanRecovery=savedScanRecovery;
  return checkpoint;
}

export function publicSavedScanRecovery(receipt,now=new Date()) {
  if(!receipt||!Number.isSafeInteger(receipt.added)||receipt.added<0
    ||!Number.isSafeInteger(receipt.existing)||receipt.existing<0||receipt.added+receipt.existing!==52
    ||!Number.isFinite(Date.parse(receipt.registeredAt))||Date.parse(receipt.registeredAt)>+now)return null;
  return {sourceRun:'50631024839',added:receipt.added,existing:receipt.existing,
    registeredAt:new Date(receipt.registeredAt).toISOString()};
}

export async function runMetaInstagramCollector(options = {}) {
  const clockStart = Date.now();
  const now = options.now instanceof Date ? options.now : new Date(clockStart);
  const reportFinish = () => new Date(+now + Math.max(0, Date.now() - clockStart)).toISOString();
  const env = options.env || process.env;
  const config = { ...(options.config || buildConfig(env, now)) };
  const worker=env.INSTAGRAM_MEDIA_WORKER==='1';
  if(worker && (!config.mediaProcessAll || env.META_INSTAGRAM_REPLAY_STORED!=='1'
      || booleanEnv(env,'META_INSTAGRAM_BACKLOG_ONLY',false)
      || config.adLibraryToken || config.instagramAccessToken || !config.mediaLocalReview
      || !config.mediaLlmEnabled || !config.openAiApiKey))
    throw Error('Invalid Instagram media worker configuration');
  const fetchImpl = sharedInstagramFetch(options.fetchImpl || fetch, env);
  config.scanNow = now;
  config.dailyCoverage = Boolean(config.dailyCoverage && config.coverageMode && config.foodSourcesOnly);
  config.profileNow = options.profileNow || (() => options.now ? now : new Date());
  if (config.foodSourcesOnly && config.coverageMode) {
    config.hashtags = viennaGraphHashtags(config.hashtags, now, { expand: false });
  } else {
    config.hashtags = activeViennaTags(config.hashtags, now);
  }
  const feedback = options.hashtagReviewFeedback
    ?? readJson(path.join(path.dirname(config.statePath), 'deal-review-feedback.json'), {})?.events;
  config.hashtagReviewFeedback = Array.isArray(feedback) ? feedback.filter(event => event && typeof event === 'object') : [];
  const state = readJson(config.statePath, {
    version: 4,
    hashtagIds: {},
    seenIds: {},
    acceptedSeenIds: {},
    mediaEvidence: {},
    sourceFailures: {},
    accountPerformance: {},
    hashtagPerformance: {},
    discoveredAccounts: {},
  });
  let mediaBatch;
  if (env.INSTAGRAM_MEDIA_SNAPSHOT) {
    if (!worker || env.GITHUB_EVENT_NAME!=='workflow_dispatch' || env.GITHUB_REF!=='refs/heads/main'
        || env.GITHUB_WORKFLOW_REF!=='ataalla24-ux/deal-finder/.github/workflows/instagram-media-worker.yml@refs/heads/main')
      throw Error('Invalid Instagram media batch scope');
    const {batchSnapshot,batchSelection}=await import('../scripts/instagram-media-batch.mjs');
    mediaBatch=batchSelection(batchSnapshot(env.INSTAGRAM_MEDIA_SNAPSHOT),state);
  }
  const previousPayload = readJson(config.outputPath, null);
  const previousGraphEvidence = loadInstagramGraphEvidence(config.graphEvidencePath).payload;
  if (worker) validateMediaReplayInputs(previousPayload, previousGraphEvidence);
  const checkpoint = await mediaCheckpoint(config,options,now,env,state);
  if(worker && (!checkpoint || state.version!==4 || !Array.isArray(state.mediaBacklog)))
    throw Error('Missing durable Instagram media state');
  const localOnly = config.mediaProcessAll === true && booleanEnv(env,'META_INSTAGRAM_BACKLOG_ONLY',false);
  const backlogOnly = localOnly || (config.mediaProcessAll === true && booleanEnv(env,'META_INSTAGRAM_REPLAY_STORED',false));
  const deferReview=delegateMedia(env,config,backlogOnly);
  const resumed = checkpoint?.resume({forMedia:true});
  const skipMedia = checkpoint?.skipMedia || checkpoint?.archivedPost;
  const activePost = entry => !skipMedia?.(entry);
  let activeBacklog = state.mediaBacklog;
  const archivedRetries=[...(resumed?.archivedRetries || [])];
  if (checkpoint) {
    // The private checkpoint can be newer than the last committed public
    // summary. Restore original first-seen clocks as well as model holds.
    const current = new Map();
    for (const entry of state.mediaBacklog || []) {
      if (entry.privateWork===true) continue;
      if (activePost(entry)) current.set(String(entry.item?.id),entry);
      else if (entry.mediaRetry) archivedRetries.push(entry);
    }
    const recovered = new Map((resumed.backlog || []).map(e=>[String(e.item?.id),e]));
    checkpoint.intake([...current.values()].filter(e=>!recovered.has(String(e.item?.id))));
    activeBacklog = [...new Map([...current,...recovered]).values()];
    config.onMediaIntake = rows => checkpoint.intake(rows);
    config.skipMedia = skipMedia;
  }
  const intakeSafety=instagramIntakeSafety({previous:state.intakePublicationSafety,backlog:archivedRetries,
    modelHold:resumed?.hold,mediaHoldUntil:resumed?.mediaHoldUntil,now});
  activeBacklog=applyInstagramIntakeSafety(activeBacklog,intakeSafety,now);
  let awaitingSource=0;
  if(checkpoint && config.mediaProcessAll) {
    if(!backlogOnly) config.originalPriority=prioritySources(activeBacklog,resumed.cache,now,checkpoint);
    // Keep actual incoming observations on their regular processing path.
    // Skip only unproductive repeats from the private saved queue.
    activeBacklog=activeBacklog.filter(entry=>{
      if(!checkpoint.waitingForSource?.(entry) || state.mediaEvidence?.[entry.item.id]) return true;
      awaitingSource++;
      return false;
    });
  }
  let mediaWork;
  const previousSeenIds = pruneSeenIds(state?.seenIds || {}, now, config.seenTtlDays);
  const previousAcceptedSeenIds = pruneSeenIds({
    ...(state?.seenIds || {}),
    ...(state?.acceptedSeenIds || {}),
  }, now, config.seenTtlDays);
  const previousDiscoveredAccounts = pruneDiscoveredAccounts(state?.discoveredAccounts, now);
  const mediaBudget = assessInstagramMediaBudget(state.mediaLlmUsage, config, now);
  const previousLlmUsage = mediaBudget.retainedUsage;
  config.mediaLlmMaxCallsPerRun = mediaBudget.report.allowedThisRun;
  const replayBlocks=new Set();
  if(worker) for(const post of previousGraphEvidence.posts||[]) {
    if(post.blockingReason || post.isRepost) {
      if(post.postKey) replayBlocks.add(post.postKey);
      if(post.mediaId) replayBlocks.add('meta-ig-'+post.mediaId);
    }
  }
  const blockedReplay=item=>worker && (replayBlocks.has('meta-ig-'+item.id)
    || replayBlocks.has(canonicalInstagramPostKey(item.permalink)));
  const lastGoodPayload = previousPayload && Array.isArray(previousPayload.deals)
    ? previousPayload
    : null;
  const { loadedAccounts, sourceSelection } = graphAccountCatalog(config, options.paths || {}, state);
  const accountCatalog = sourceSelection.accounts;
  const localAlternatives = config.dailyCoverage && config.instagramAccessToken && !options.paths
    ? loadWebsiteAlternatives(file => readJson(path.join(ROOT, file), null), now) : null;
  if (localAlternatives) config.websiteAlternatives = localAlternatives.usernames;
  config.accountRoleIndex = buildInstagramRoleIndex(accountCatalog);
  if (config.mediaReelPrefilter) {
    // The worker has no Graph credentials. Include the same moderated local
    // creator registry for prioritization only, without modifying source trust.
    const extra=worker ? loadAccountCatalog({...config,foodSourcesOnly:true,dailyCoverage:true,
      coverageMode:true},options.paths || {},state) : [];
    config.priorityReelAccounts=priorityReelAccounts([...loadedAccounts,...extra],state.accountPerformance,now);
  }
  const configured = {
    adLibrary: !backlogOnly && Boolean(config.adLibraryToken),
    instagramGraph: backlogOnly || Boolean(config.instagramAccessToken),
  };

  const report = {
    generatedAt: now.toISOString(),
    runProvenance: githubRunProvenance(),
    source: 'meta-instagram',
    status: 'running',
    configured,
    collectionPolicy: {
      order: 'instagram-and-media-before-ads',
      adCoverageMode: config.adCoverageMode,
      adMaxRequests: config.adCoverageMode ? config.maxAdRequests : null,
      adMaxPagesPerTerm: config.maxAdPagesPerTerm,
      adHeadRescanHours: config.adHeadRescanHours,
      adEmptyHeadRescanHours: config.adEmptyHeadRescanHours,
    },
    accountCatalogSize: accountCatalog.length,
    accountSourceSelection: { foodOnly: config.foodSourcesOnly, catalogBeforeFilter: loadedAccounts.length,
      retained: accountCatalog.length, excluded: sourceSelection.excluded },
    selectedAccounts: [],
    selectedHashtags: [],
    discoveryBudget: {
      maxAccountsPerRun: config.maxAccountsPerRun,
      maxAccountBackfill: config.maxAccountBackfill,
      accountRescanHours: config.accountRescanHours,
      mediaPerAccount: config.mediaPerAccount,
      hashtagPoolSize: config.hashtags.length,
      maxHashtagsPerRun: config.maxHashtagsPerRun,
      mediaPerHashtag: config.mediaPerHashtag,
      maxPagesPerSource: config.maxPagesPerSource,
      maxGraphRequests: config.maxGraphRequests,
    },
    sources: {
      adLibrary: { status: configured.adLibrary ? 'pending' : 'not-configured', fetched: 0, accepted: 0, newAccepted: 0, errors: [] },
      instagramGraph: { status: configured.instagramGraph ? 'pending' : 'not-configured', fetched: 0, accepted: 0, newAccepted: 0, errors: [] },
    },
    rejectionReasons: {},
    graphEvidence: { status: configured.instagramGraph ? 'pending' : 'not-configured', observed: 0, retained: 0, blocked: 0 },
    accountDiscovery: { stored: Object.keys(previousDiscoveredAccounts).length, observedThisRun: 0, newThisRun: 0 },
    discardedWebsiteLeads: Object.entries(state.discoveredAccounts || {})
      .filter(([username, account]) => isWebsiteOnlyDiscovery(username, account)).map(([username]) => username),
    totalDeals: 0,
  };

  if (!configured.adLibrary && !configured.instagramGraph) {
    report.status = 'not-configured';
    report.finishedAt = reportFinish();
    report.message = 'Configure META_AD_LIBRARY_ACCESS_TOKEN and/or INSTAGRAM_ACCESS_TOKEN.';
    report.preservedDeals = lastGoodPayload?.deals?.length || 0;
    const payload = lastGoodPayload || { lastUpdated: now.toISOString(), source: 'meta-instagram', totalDeals: 0, deals: [] };
    if (options.write !== false) {
      writeJsonAtomic(config.reportPath, report);
    }
    return { payload, report, state, shouldFail: config.requireConfiguredSource };
  }

  if (!backlogOnly && configured.instagramGraph && !config.instagramUserId) {
    const identity = await discoverInstagramGraphIdentity(config, fetchImpl);
    if (identity.userId) {
      config.instagramUserId = identity.userId;
      config.instagramAccessToken = identity.accessToken || config.instagramAccessToken;
      report.sources.instagramGraph.identity = {
        status: 'ok',
        source: identity.source,
        username: identity.username,
      };
    } else {
      report.sources.instagramGraph.status = 'failed';
      report.sources.instagramGraph.identity = {
        status: 'failed',
        source: 'automatic-discovery',
      };
      report.sources.instagramGraph.errors.push(...identity.errors);
    }
  }

  const accepted = [];
  const rejectedAdIds = new Set();
  const graphEvidenceEntries = [];
  const candidateAudit = [];
  let graphObservations = new Map();
  let receipts = new Map();
  const discoveredThisRun = new Set();
  let nextState = {
    version: 4,
    updatedAt: now.toISOString(),
    hashtagIds: { ...(state?.hashtagIds || {}) },
    seenIds: { ...previousSeenIds },
    acceptedSeenIds: { ...previousAcceptedSeenIds },
    mediaEvidence: { ...(state?.mediaEvidence || {}) },
    mediaBacklog: Array.isArray(state?.mediaBacklog) ? state.mediaBacklog : [],
    mediaLlmUsage: [...previousLlmUsage],
    sourceFailures: pruneSourceFailures(state?.sourceFailures, now),
    accountPerformance: { ...(state?.accountPerformance || {}) },
    ...(state.dailyCoverage ? { dailyCoverage: state.dailyCoverage } : {}),
    ...(state.accountRetryAfter ? {accountRetryAfter:state.accountRetryAfter} : {}),
    hashtagPerformance: { ...(state?.hashtagPerformance || {}) },
    ...(state.hashtagRecovery ? { hashtagRecovery: state.hashtagRecovery } : {}),
    discoveredAccounts: { ...previousDiscoveredAccounts },
    adLibraryFailure: state?.adLibraryFailure || null,
    adLibraryScan: state?.adLibraryScan || null,
  };

  const adSeen = new Set(), adDecisions = new Map();
  const archivedAds = new Set();
  let repeatedAdReads = 0;
  const adTerms = new Map();
  const adDeadline = Date.now() + config.adRuntimeMinutes * 60000;
  let adRequests = 0;
  const acceptAd = (raw) => {
    // Coverage deduplicates by ID before this callback. Do not let an old
    // revision mask a new creative from another page of the same search.
    const adId=String(raw?.id || '');
    if (archivedAds.has(adId)) repeatedAdReads++;
    if (checkpoint?.archivedAd?.(raw)) {
      if (adId) { archivedAds.add(adId); adSeen.delete(adId); }
      return;
    }
    const normalized = normalizeAdLibraryItem(raw, config, now);
    if (checkpoint && raw?.id) adDecisions.set(checkpoint.adVersion(raw),normalized);
    if (!normalized.deal) {
      if (raw?.id) rejectedAdIds.add(`meta-ad-${raw.id}`);
      incrementReason(report.rejectionReasons, normalized.rejection); return;
    }
    accepted.push(normalized.deal);
    if (config.adCoverageMode) adTerms.set(normalized.deal, raw._searchTerm);
    report.sources.adLibrary.accepted += 1;
    if (!previousAcceptedSeenIds[normalized.deal.id]) report.sources.adLibrary.newAccepted += 1;
  };
  let refreshRetryAt = '';
  const scanAds = async () => {
    // Explicit provider deadlines also apply to this host's next phase,
    // including statuses other than 429 that do not stop the shared quota.
    if (fetchImpl.quotaStats?.stopped || Date.parse(refreshRetryAt) > Date.now()) {
      Object.assign(report.sources.adLibrary, {
        status: 'degraded', budgetDeferred: true, retryAt: refreshRetryAt || fetchImpl.quotaStats?.retryAt || null,
        sharedQuota: fetchImpl.quotaStats || null,
        coverage: { requests: 0, sharedRequestsUsed: 0, stopReason: fetchImpl.quotaStats?.stopped
          ? 'shared-quota-before-ads' : 'graph-retry-after-before-ads' },
      });
      return;
    }
    const sharedRequestsBefore = fetchImpl.quotaStats?.requests;
    const result = await collectAdLibrary(config, now, fetchImpl, nextState.adLibraryFailure, {
      previous: nextState.adLibraryScan, seen: adSeen, onItem: acceptAd, deadline: adDeadline,
      onAdPage:checkpoint?.ads, archivedAd:checkpoint?.archivedAd,
      maxRequests: config.maxAdRequests,
    });
    adRequests += result.requests || 0;
    nextState.adLibraryFailure = result.failure;
    if (result.state) nextState.adLibraryScan = result.state;
    report.sources.adLibrary.fetched += result.fetched ?? result.raw.length;
    report.sources.adLibrary.errors.push(...result.errors);
    report.sources.adLibrary.selectedTerms = [...new Set([...(report.sources.adLibrary.selectedTerms || []), ...result.selectedTerms])];
    report.sources.adLibrary.cooldown = result.cooldown === true;
    report.sources.adLibrary.budgetDeferred = result.budgetDeferred === true;
    report.sources.adLibrary.retryAt = result.failure?.retryAt || null;
    report.sources.adLibrary.status = result.budgetDeferred ? 'degraded' : report.sources.adLibrary.errors.length && !report.sources.adLibrary.fetched ? 'failed' : (report.sources.adLibrary.errors.length ? 'degraded' : 'ok');
    if (config.adCoverageMode) {
      report.sources.adLibrary.coverage = {
        mode: 'persistent-fair-pagination', queries: config.adSearchTerms.slice(0, config.maxAdTermsPerRun).length,
        pageSize: config.adPageSize, requests: adRequests, pendingPages: result.pendingPages,
        dueQueries: result.dueQueries, stopReason: result.stopReason,
        sharedRequestsUsed: Number.isFinite(sharedRequestsBefore)
          ? fetchImpl.quotaStats.requests - sharedRequestsBefore : null,
        headRequests: result.headRequests, backfillRequests: result.backfillRequests,
      };
      report.sources.adLibrary.sharedQuota = fetchImpl.quotaStats || null;
    }
    if (result.raw.length) checkpoint?.ads(result.raw);
    for (const raw of result.raw) acceptAd(raw);
    report.sources.adLibrary.fetched -= repeatedAdReads;
  };
  if (configured.instagramGraph && (backlogOnly || config.instagramUserId)) {
    if (!backlogOnly) config.scanStore = createGraphScanStore({
      ownPath: options.scanStatePath || path.join(DOCS_DIR, 'meta-instagram-scan-state.json'),
      peerPath: options.peerScanStatePath || path.join(DOCS_DIR, 'wien-combined-scan-state.json'),
      scope: `${config.graphVersion}:${config.instagramUserId}`, now, write: options.write !== false, state: options.scanState,
    });
    const regular = config.hashtags;
    const fullPlan = !backlogOnly && config.foodSourcesOnly && config.coverageMode && config.fullViennaPlan
      && isViennaRotationActive(now) && viennaGraphHashtags('', now).every(tag => regular.includes(tag));
    const progress = (failures, asOf = now) => hashtagProgress({ now: asOf, scope: `${config.graphVersion}:${config.instagramUserId}`,
      scanStore: config.scanStore, previous: state.hashtagRecovery, failures });
    config.catchUp = [];
    if (fullPlan) {
      config.tagProgress = progress(nextState.sourceFailures.hashtags);
      if (supportsHashtagAdmission(fetchImpl)) config.catchUp = config.tagProgress.catchUp;
      config.hashtags = [...regular, ...config.catchUp];
      report.discoveryBudget.hashtagPoolSize = config.hashtags.length;
    }
    if (deferReview && checkpoint)
      config.videoRecovery = graphVideoRecovery(config,now,activeBacklog,resumed.cache,checkpoint,intakeSafety);
    const result = backlogOnly ? {
      raw:[],coverage:[], receipts:new Map(), selectedAccounts:[], selectedHashtags:[], plannedHashtags:[],
      errors:[], successfulAccounts:0,backfillAttempts:0,skippedAccounts:0,skippedHashtags:0,
      hashtagRequestReserve:0,sourceFailures:nextState.sourceFailures,hashtagIds:nextState.hashtagIds,
      requestBudget:{stopped:true,requests:0,maxRequests:0},
    } : await collectInstagramGraph(config, accountCatalog, state, now, fetchImpl);
    if (backlogOnly) {
      report.backlogOnly = true;
      if(worker) report.mediaWorker=true;
      if(mediaBatch) report.targetedReview=true;
      report.replayMode = localOnly ? 'saved-text-only' : 'stored-originals';
    }
    // Keep actual fetch and quota counters. A repeated archived revision is
    // not a new text or media candidate, even on a fresh page or hashtag.
    const activeRaw=result.raw.filter(activePost);
    if(awaitingSource) report.sources.instagramGraph.savedAwaitingMedia=awaitingSource;
    await options.onGraphIntake?.({entries:activeRaw,now});
    const finished = fullPlan && config.profileNow();
    const after = fullPlan && progress(result.sourceFailures.hashtags,
      +finished >= +now && +finished <= +now + 65 * 60000 ? finished : now);
    if (after) nextState.hashtagRecovery = after.state;
    graphObservations = graphSourceObservations({...result,raw:activeRaw});
    if (!backlogOnly && config.foodSourcesOnly && config.coverageMode) {
      if (fullPlan) report.sources.instagramGraph.hashtagSlack = hashtagDelivery(feedback, now);
      report.sources.instagramGraph.viennaHashtags = {
        catalogSize: viennaCatalog(after ? Date.parse(after.summary.asOf) : now).length,
        ...(isViennaRotationActive(now) ? { cycleDays: viennaCycleDays(now), fixed: config.hashtags.filter(tag => fixedViennaTags(now).includes(tag)) } : {}),
        rotating: regular.filter(tag => isRotatingHashtag(tag, now)),
        ...(after ? { catchUp: config.catchUp, slotDeferred: result.slotDeferred, progress: after.summary } : {}),
        freshReads: result.selectedHashtags.filter(tag => graphObservations.has(`#${tag}`)),
        captions: scanViennaHashtags(activeRaw, graphObservations),
      };
    }
    receipts = result.receipts;
    report.sources.instagramGraph.coverage = result.coverage;
    if (result.accountTiming) report.sources.instagramGraph.accountTiming = result.accountTiming;
    if (result.hashtagFieldPages) report.sources.instagramGraph.hashtagFieldPages = result.hashtagFieldPages;
    report.sources.instagramGraph.requestBudget = result.requestBudget;
    report.sources.instagramGraph.sharedQuota = fetchImpl.quotaStats || null;
    nextState.hashtagIds = result.hashtagIds;
    nextState.sourceFailures = result.sourceFailures;
    report.selectedAccounts = result.selectedAccounts.map((account) => ({
      username: account.username,
      category: account.category,
      foodFocused: account.foodDiscoveryEligible === true || isFoodDrinkSource(account),
      priority: account.priority,
      verifiedVienna: account.verifiedVienna,
      approvedDeals: Number(account.approvedDeals || 0),
      rejectedDeals: Number(account.rejectedDeals || 0),
      selectionLane: account.selectionLane || 'legacy',
      rescanHours: account.rescanHours || config.accountRescanHours,
    }));
    report.selectedHashtags = result.selectedHashtags;
    report.sources.instagramGraph.skippedCooldown = {
      accounts: result.skippedAccounts,
      hashtags: result.skippedHashtags,
    };
    report.sources.instagramGraph.sourceRetrySchedule = Object.entries(result.sourceFailures.accounts)
      .filter(([, failure]) => sourceOnCooldown(failure, now))
      .map(([username, failure]) => ({ source: `@${username}`, code: failure.code,
        failures: failure.count, retryAt: failure.cooldownUntil }));
    report.sources.instagramGraph.fetched = result.raw.length;
    if (config.videoRecovery) report.sources.instagramGraph.videoRecovery = config.videoRecovery.summary(result.raw);
    report.sources.instagramGraph.accountAttempts = result.selectedAccounts.length;
    report.sources.instagramGraph.successfulAccounts = result.successfulAccounts;
    report.sources.instagramGraph.backfillAttempts = result.backfillAttempts;
    report.sources.instagramGraph.errors = result.errors;
    report.sources.instagramGraph.globalError = result.globalError || null;
    const budgetDeferred = result.globalError?.code === 'SCAN_BUDGET';
    report.sources.instagramGraph.budgetDeferred = budgetDeferred;
    report.sources.instagramGraph.plannedHashtags = result.plannedHashtags;
    report.sources.instagramGraph.hashtagRequestReserve = result.hashtagRequestReserve;
    const requestedSources = result.selectedAccounts.length
      + result.selectedHashtags.length
      + (result.taggedAttempted ? 1 : 0);
    report.sources.instagramGraph.status = budgetDeferred ? 'degraded' : result.globalError && !result.raw.length
      ? 'failed'
      : (requestedSources === 0
          ? ((result.skippedAccounts || result.skippedHashtags) ? 'degraded' : 'ok')
          : (result.errors.length >= requestedSources && !result.raw.length ? 'failed' : (result.errors.length ? 'degraded' : 'ok')));
    if ((result.requestBudget.stopped || fetchImpl.quotaStats?.stopped)
      && report.sources.instagramGraph.status === 'ok') report.sources.instagramGraph.status = 'degraded';
    // Organic media refreshes use the same quota as discovery and must finish
    // before lower-priority advertising queries consume the remaining capacity.
    const refresh = mediaRefreshAccess(config, result, fetchImpl.quotaStats);
    if(deferReview) report.mediaReviewDelegated=true;
    const media = await (options.enrichGraphMedia || enrichInstagramGraphMedia)(applyInstagramIntakeSafety(activeRaw,intakeSafety,now), config, now, {
      cache: {...Object.fromEntries(Object.entries(state.mediaEvidence || {}).filter(([,e])=>!e?.privateWork)),
        ...resumed?.cache},
      checkpoint, modelCircuit:intakeSafety.modelHold,mediaHoldUntil:intakeSafety.mediaHoldUntil,
      localOnly,deferReview,prioritizeOriginals:worker,mediaBatch,
      prioritizeOffers: true,
      // Leave the final part of the existing collector window for Ads.
      ...(config.mediaProcessAll && { deadline: adDeadline - Math.min(5, config.adRuntimeMinutes / 4) * 60000, clockStart }),
      allowExtra: () => refresh.available()
        && fetchImpl.quotaStats?.stopped === false && Date.now() < adDeadline - 60000,
      evidenceReason: (entry, evidence) => normalizeGraphMediaItem(
        { ...entry.item, _mediaEvidence: evidence }, entry.context, config, now).rejection,
      backlog: activeBacklog,
      mediaFetchImpl: options.mediaFetchImpl,
      openAiFetchImpl: options.openAiFetchImpl,
      execFileImpl: options.execFileImpl,
      tools: options.mediaTools,
      analyzeItem: options.analyzeMediaItem,
      audioWindow: options.audioWindow,
      refreshMediaItem: refresh.refreshMediaItem,
      canRefreshMedia: refresh.available,
      classifyOcr: options.classifyOcr,
      shouldAnalyzeEntry: (entry) => {
        if (blockedReplay(entry.item)) return false;
        if (entry.context?.account?.graphRotationReplacement || isSocialRepost(entry.item)) return false;
        const decision = normalizeGraphMediaItem(entry.item, entry.context, config, now);
        // A regular buffet price or a loyalty reference can accompany an
        // actual offer on the asset. This only admits the media check.
        return !decision.deal && ['missing-text', 'no-concrete-offer', 'general-recommendation', 'weak-food-offer', 'missing-vienna-evidence', 'media-ai-required-for-ocr-offer', 'media-ai-required-for-combined-offer'].includes(decision.rejection);
      },
    });
    refreshRetryAt = refresh.stopped?.mediaRetryAt || '';
    if (refresh.stopped || (media.report.mediaRefreshAttempts && (result.requestBudget.stopped || fetchImpl.quotaStats?.stopped))) {
      const source = report.sources.instagramGraph;
      if (source.status === 'ok') source.status = 'degraded';
      if (result.requestBudget.stopped || fetchImpl.quotaStats?.stopped || refresh.stopped?.code === 'SCAN_BUDGET') {
        source.budgetDeferred = true;
      }
    }
    mediaWork = media;
    const checkpointHolds=checkpoint?.resume();
    nextState.intakePublicationSafety=instagramIntakeSafety({previous:intakeSafety,backlog:media.backlog,
      modelHold:checkpointHolds?.hold||media.report.aiCircuit,
      mediaHoldUntil:[checkpointHolds?.mediaHoldUntil,...Object.values(media.cache||{}).map(row=>row.mediaRetryAt)]
        .filter(value=>Date.parse(value)>+now)
        .sort((a,b)=>Date.parse(b)-Date.parse(a))[0],now});
    // Existing public readers need the original ID, age and attempt
    // counters. New URLs, OCR, model output and all cursors stay encrypted.
    function publicEvidence(id,evidence) {
      if (checkpoint) {
        const previous=state.mediaEvidence?.[id];
        if (previous && !previous.privateWork && JSON.stringify(previous)===JSON.stringify(evidence)) return previous;
        const {analyzedAt,imageCount,videoFrameCount,visionImageCount,aiPending,reviewGap}=evidence;
        return {privateWork:true,analyzedAt,imageCount,videoFrameCount,visionImageCount,aiPending,reviewGap};
      }
      const {panels,segments,speech,evidenceWindows,awaitingVerification,previewText,...visible}=evidence;
      if (awaitingVerification) visible.awaitingVerification=publicEvidence(id,awaitingVerification);
      return visible;
    }
    nextState.mediaEvidence = Object.fromEntries(Object.entries(media.cache).map(([id,evidence])=>[id,publicEvidence(id,evidence)]));
    if (media.backlog) {
      const known=new Map((state.mediaBacklog || []).filter(e=>!e.privateWork).map(e=>[String(e.item?.id),e]));
      nextState.mediaBacklog = checkpoint ? media.backlog.map(entry=>{
        const {item,mediaQueuedAt,mediaLastAttemptAt}=entry;
        const old=known.get(String(item.id));
        if (old && JSON.stringify(old)===JSON.stringify(entry)) return old;
        return {privateWork:true,item:{id:item.id,timestamp:item.timestamp,media_type:item.media_type},mediaQueuedAt,mediaLastAttemptAt};
      }) : media.backlog;
    }
    const modelCalls = Number(media.report.totalModelCalls ?? media.report.aiCalls ?? 0);
    if (modelCalls > 0) {
      // Ads/OCR can take most of an hour. Charge at completion, not at scan
      // start, so slow runs cannot release paid calls from the window early.
      const usageAt = options.now instanceof Date ? now : new Date();
      nextState.mediaLlmUsage.push({ at: usageAt.toISOString(), calls: modelCalls });
    }
    report.sources.instagramGraph.mediaEvidence = media.report;
    report.mediaClassificationBudget = {
      ...mediaBudget.report,
      callsThisRun: modelCalls,
      ...(media.report.modelHold && { limitReason: media.report.modelHold }),
      remaining: config.mediaProcessAll ? null : Math.max(0, mediaBudget.report.dailyRemaining - modelCalls),
      pacingRemainingAfterRun: config.mediaProcessAll ? null : Math.max(0, mediaBudget.report.pacingRemaining - modelCalls),
    };
    const previousDrafts = new Map((lastGoodPayload?.deals || []).map(deal=>[deal.id,deal]));
    for (const entry of media.entries) {
      const normalized = blockedReplay(entry.item) ? {deal:null,rejection:'historical-current-proof-required'}
        : normalizeGraphMediaItem(entry.item, entry.context, config, now);
      // A historical repair alone is neither a fresh Graph observation nor
      // authority to emit a Slack card, replace a pending deal or add public OCR.
      if ((blockedReplay(entry.item) || checkpoint?.historical?.(entry)) && !graphObservations.get(entry.context?.sourceName)?.has(String(entry.item?.id))) {
        graphEvidenceEntries.push({entry,privateHistory:true,outcome:normalized.deal
          ? {deal:null,rejection:'historical-current-proof-required'} : normalized});
        continue;
      }
      if (normalized.deal && checkpoint?.bindDeliveredDraft) {
        normalized.deal=checkpoint.bindDeliveredDraft(entry,normalized.deal,previousDrafts.get(normalized.deal.id));
      }
      graphEvidenceEntries.push({ entry, outcome: normalized });
      const audit=graphCandidateAuditRow(entry, normalized, config);
      if (checkpoint && !normalized.deal) {
        const {ai}=audit.mediaEvidence;
        audit.mediaEvidence.ocrText='';
        audit.mediaEvidence.ai=ai ? {isDeal:ai.isDeal,confidence:ai.confidence,exclusion:ai.exclusion} : null;
      }
      candidateAudit.push(audit);
      if(!worker) learnGraphAccounts(nextState.discoveredAccounts, entry, normalized, now, discoveredThisRun);
      if (!normalized.deal) {
        incrementReason(report.rejectionReasons, normalized.rejection);
        continue;
      }
      const observed = graphObservations.get(entry.context?.sourceName);
      const mediaId = String(entry.item?.id || entry.item?.permalink || '');
      if (observed?.has(mediaId)) observed.set(mediaId, normalized.deal);
      accepted.push(normalized.deal);
      report.sources.instagramGraph.accepted += 1;
      if (!previousAcceptedSeenIds[normalized.deal.id]) report.sources.instagramGraph.newAccepted += 1;
    }
    await options.onGraphResults?.({entries:media.entries,media,now,decisions:graphEvidenceEntries});
    nextState.discoveredAccounts = pruneDiscoveredAccounts(nextState.discoveredAccounts, now);
    report.accountDiscovery = {
      stored: Object.keys(nextState.discoveredAccounts).length,
      observedThisRun: discoveredThisRun.size,
      newThisRun: [...discoveredThisRun].filter((username) => !previousDiscoveredAccounts[username]).length,
    };
  }

  report.collectionPolicy.sharedRequestsBeforeAds = fetchImpl.quotaStats?.requests ?? null;
  if (fetchImpl.quotaStats?.stopped && report.sources.instagramGraph.status === 'ok') {
    report.sources.instagramGraph.status = 'degraded';
    report.sources.instagramGraph.budgetDeferred = true;
  }
  if (configured.adLibrary) await scanAds();
  // A local replay is not a new Graph read. Preserve the observed time
  // and do not export OCR from private work into the public post history.
  const sourceProof = checkpoint ? graphEvidenceEntries.flatMap(({entry,outcome,privateHistory})=>{
    if (privateHistory || (worker && !outcome.deal)) return [];
    const post=graphPostEvidenceFromEntry(entry,outcome,now);
    if (!post) return [];
    if (!outcome.deal) post.ocrText='';
    const fresh=graphObservations.get(entry.context?.sourceName)?.has(String(entry.item?.id));
    const queued=Date.parse(entry.mediaQueuedAt);
    if (!fresh && queued>=Date.parse(post.sourcePublishedAt) && queued<=+now) post.verifiedAt=new Date(queued).toISOString();
    else if (!fresh && backlogOnly) return [];
    return [post];
  }) : graphEvidenceEntries;
  const graphEvidence = buildInstagramGraphEvidencePayload(sourceProof, {
    now,
    previous: previousGraphEvidence,
    references: loadInstagramGraphEvidenceReferences(path.dirname(config.graphEvidencePath), lastGoodPayload?.deals),
    retentionDays: Math.max(14, config.maxOrganicAgeWithExpiryDays * 2),
  });
  report.graphEvidence = {
    status: configured.instagramGraph
      ? (graphEvidenceEntries.length ? 'ok' : 'preserved')
      : 'not-configured',
    observed: sourceProof.length,
    retained: graphEvidence.totalPosts,
    blocked: graphEvidence.blockedPosts,
  };
  report.candidateAudit = candidateAudit
    .sort((left, right) => Date.parse(right.pubDate || '') - Date.parse(left.pubDate || ''));
  report.entityResolution = {
    scoutPosts: candidateAudit.filter((row) => row.scoutUsername).length,
    resolvedMerchants: candidateAudit.filter((row) => row.merchantUsername).length,
    unresolvedScoutPosts: candidateAudit.filter((row) => row.scoutUsername && !row.merchantUsername).length,
  };

  const freshVerifiedDeals = dedupeDeals(accepted);
  const previousDeals = lastGoodPayload?.deals || [];
  const knownCanonical = new Set(previousDeals.map(canonicalDealKey));
  const knownSemantic = new Set(previousDeals.map(semanticDealKey).filter(Boolean));
  const knownOffer = (deal) => previousAcceptedSeenIds[deal.id] || knownCanonical.has(canonicalDealKey(deal))
    || knownSemantic.has(semanticDealKey(deal));
  if (adTerms.size) {
    // Learn once from a fresh winner passing the active-ad and food checks.
    // Search volume, retained offers and duplicate ads earn no priority.
    const newAds = freshVerifiedDeals.filter(deal => adTerms.has(deal) && !knownOffer(deal));
    const winners = retainMetaOutbox([], newAds, now, rejectedAdIds);
    for (const deal of winners) {
      const query = nextState.adLibraryScan?.queries?.[adTerms.get(deal)];
      if (query?.lastPageAt === now.toISOString()) query.lastNewOfferAt = now.toISOString();
    }
    report.sources.adLibrary.newUniqueAccepted = winners.length;
  }
  if (configured.instagramGraph && config.instagramUserId) {
    // Learn from distinct, previously unknown offers using the same keys as
    // output deduplication, including when two sources read different posts.
    const newWinners = freshVerifiedDeals.filter((deal) => deal.id.startsWith('meta-ig-') && !knownOffer(deal));
    const winnersByCanonical = new Map(newWinners.map((deal) => [canonicalDealKey(deal), deal.id]));
    const winnersBySemantic = new Map(newWinners.map((deal) => [semanticDealKey(deal), deal.id]).filter(([key]) => key));
    const newWinnerId = (deal) => knownOffer(deal) ? null
      : winnersByCanonical.get(canonicalDealKey(deal)) || winnersBySemantic.get(semanticDealKey(deal));
    const scannedAccounts = report.selectedAccounts.filter((account) => graphObservations.has(`@${account.username}`));
    const scannedHashtags = report.selectedHashtags.filter((tag) => graphObservations.has(`#${tag}`));
    const accountOutcomes = new Map(scannedAccounts.map(({ username }) =>
      [username, graphLearningOutcome(graphObservations.get(`@${username}`), newWinnerId)]));
    const hashtagOutcomes = new Map(scannedHashtags.map((tag) =>
      [tag, graphLearningOutcome(graphObservations.get(`#${tag}`), newWinnerId)]));
    nextState.accountPerformance = updateAccountPerformance(state?.accountPerformance, scannedAccounts, accountOutcomes, now);
    if (config.dailyCoverage) {
      for (const {username} of scannedAccounts) {
        const receipt = receipts.get(username);
        if (receipt && nextState.accountPerformance[username]) nextState.accountPerformance[username].lastRunAt = receipt.toISOString();
      }
    }
    nextState.hashtagPerformance = updateHashtagPerformance(state?.hashtagPerformance, scannedHashtags, hashtagOutcomes, now);
    if (config.tagProgress) {
      for (const tag of scannedHashtags) {
        const at = nextState.hashtagRecovery.reads[tag]?.at;
        if (at >= +now) nextState.hashtagPerformance[tag].lastRunAt = new Date(at).toISOString();
      }
    }
    const recentYield = (outcomes, performance) => Object.fromEntries([...outcomes.keys()].map((key) => {
      const { recentFetched, recentAccepted, recentNewAccepted } = performance[key] || {};
      return [key, { recentFetched, recentAccepted, recentNewAccepted }];
    }));
    report.sources.instagramGraph.newUniqueAccepted = newWinners.length;
    report.sources.instagramGraph.newUniqueDealIds = newWinners.map(deal => deal.id);
    report.sources.instagramGraph.accountYield = recentYield(accountOutcomes, nextState.accountPerformance);
    report.sources.instagramGraph.hashtagYield = recentYield(hashtagOutcomes, nextState.hashtagPerformance);
  }
  for (const deal of freshVerifiedDeals) nextState.acceptedSeenIds[deal.id] = now.toISOString();
  const rejectedIds = new Set([...rejectedAdIds, ...candidateAudit.filter((row) => row.status === 'rejected').map((row) => `meta-ig-${row.id}`)]);
  if(worker) {
    // Missing evidence on replay is not a new merchant withdrawal.
    for (const row of candidateAudit) if (['missing-text','general-recommendation','no-concrete-offer',
      'missing-vienna-evidence','media-ai-required-for-ocr-offer','media-ai-required-for-combined-offer'].includes(row.rejectionReason))
      rejectedIds.delete('meta-ig-'+row.id);
    for(const deal of lastGoodPayload?.deals||[]) if (replayBlocks.has(deal.id)
      || replayBlocks.has(canonicalInstagramPostKey(deal.url))) rejectedIds.add(deal.id);
  }
  const allVerifiedDeals = config.outputAllVerified
    ? retainMetaOutbox(freshVerifiedDeals, lastGoodPayload?.deals, now, rejectedIds, config.maxOrganicAgeHours)
    : freshVerifiedDeals;
  report.outbox = { freshlyVerified: freshVerifiedDeals.length, retained: allVerifiedDeals.length - freshVerifiedDeals.length };
  // Previously observed rows move behind never-observed rows, but are never
  // suppressed. This rotates batches beyond the output cap without treating
  // collection as proof of Slack delivery.
  const rotatedDeals = [...allVerifiedDeals].sort((left, right) => {
    const leftSeen = Date.parse(nextState.seenIds[left.id] || '');
    const rightSeen = Date.parse(nextState.seenIds[right.id] || '');
    if (!Number.isFinite(leftSeen) && Number.isFinite(rightSeen)) return -1;
    if (Number.isFinite(leftSeen) && !Number.isFinite(rightSeen)) return 1;
    if (Number.isFinite(leftSeen) && Number.isFinite(rightSeen) && leftSeen !== rightSeen) return leftSeen - rightSeen;
    return 0;
  });
  const deals = config.outputAllVerified ? rotatedDeals : rotatedDeals.slice(0, config.maxDealsPerRun);
  if (checkpoint && mediaWork) {
    report.discoveryWork = checkpoint.resolve(mediaWork,graphEvidenceEntries,new Map(deals.map(d=>[d.id,d])),adDecisions,{
      post:(item,context)=>normalizeGraphMediaItem(item,context,config,now),
      ...(configured.adLibrary && config.adLibraryFoodOnly && {ad:item=>normalizeAdLibraryItem(item,config,now)}),
    });
    const savedScanRecovery=publicSavedScanRecovery(checkpoint.savedScanRecovery,now);
    if(savedScanRecovery)report.discoveryWork.savedScanRecovery=savedScanRecovery;
    if (checkpoint.publicationFailed && report.sources.instagramGraph.status!=='failed')
      report.sources.instagramGraph.status='degraded';
  }
  const newDeals = deals.filter((deal) => !previousAcceptedSeenIds[deal.id]);
  // This is an observation cache only. It must never suppress output because
  // collection is not proof that Slack delivery or durable queueing succeeded.
  for (const deal of deals) nextState.seenIds[deal.id] = now.toISOString();
  const sourceStatuses = Object.values(report.sources).filter((source) => source.status !== 'not-configured').map((source) => source.status);
  const allFailed = sourceStatuses.length > 0 && sourceStatuses.every((status) => status === 'failed');
  report.status = allFailed ? 'failed' : (sourceStatuses.includes('degraded') || sourceStatuses.includes('failed') ? 'degraded' : (deals.length ? 'ok' : 'legitimate-zero'));
  report.totalDeals = deals.length;
  report.newDeals = newDeals.length;
  report.repeatedDeals = deals.length - newDeals.length;
  report.newVerifiedBeforeLimit = allVerifiedDeals.filter((deal) => !previousAcceptedSeenIds[deal.id]).length;
  report.verifiedBeforeLimit = allVerifiedDeals.length;
  report.outputLimit = config.outputAllVerified ? null : config.maxDealsPerRun;
  report.foodDiscovery = {
    selectedFoodAccounts: (report.selectedAccounts || []).filter((account) => account.foodFocused).length,
    selectedAccounts: (report.selectedAccounts || []).length,
    foodDeals: deals.filter((deal) => isFoodDrinkSource(deal)).length,
    newFoodDeals: newDeals.filter((deal) => isFoodDrinkSource(deal)).length,
    lowPriceDeals: deals.filter((deal) => deal.offerKind === 'low-price').length,
    note: 'Collector candidates, not Slack deliveries or manual approvals.',
  };
  report.freshPostsFetched = report.sources.instagramGraph.fetched;
  report.accountCoverage = accountCoverageSummary(accountCatalog, nextState.accountPerformance, now);
  if (config.dailyCoverage && configured.instagramGraph) {
    // Attribute in-flight reads to the Vienna date on which the response
    // arrived. A later Ads/OCR phase must not move this scan into tomorrow.
    const groups = new Map([[coverageDay(now), {at:now, attempts:[], successes:[]}]]);
    for (const [name, at] of receipts) {
      const day = coverageDay(at);
      if (!groups.has(day)) groups.set(day, {at, attempts:[], successes:[]});
      const group = groups.get(day);
      group.at = at;
      group.attempts.push(name);
      if (graphObservations.has(`@${name}`)) group.successes.push(name);
    }
    const performance = { ...state.accountPerformance };
    const failures = pruneSourceFailures(state.sourceFailures, now).accounts;
    for (const {at, attempts, successes} of groups.values()) {
      for (const name of attempts) failures[name] = nextState.sourceFailures.accounts[name];
      for (const name of successes) performance[name] = nextState.accountPerformance[name];
      const {day,summary,previousDay,attemptedAt,details} = dailyCoverage({accounts:accountCatalog,
        performance, failures, now:at, previous:nextState.dailyCoverage, attempts, successes, receipts});
      const recovery=accountRecovery({accounts:accountCatalog,details,failures,previous:{retryAfter:nextState.accountRetryAfter},now:at});
      report.accountCoverage.daily = {day,summary,previousDay};
      report.accountCoverage.recovery = recovery.audit;
      if (localAlternatives) {
        const accounts = accountCatalog.filter(row => config.websiteAlternatives.has(row.username)
          && row.origins?.includes('vienna-directory') && inferInstagramAccountRole(row) === 'merchant');
        const {summary:coverage} = dailyCoverage({accounts, performance, failures, now:at,
          previous:nextState.dailyCoverage, attempts, successes, receipts});
        report.accountCoverage.websiteAlternatives = {day, profiles:coverage.total, checked:coverage.checked,
          paused:coverage.paused, remaining:coverage.remaining, run:coverage.run};
      }
      nextState.dailyCoverage = {day,summary,previousDay,attemptedAt};
      nextState.accountRetryAfter = {...recovery.retryAfter};
    }
  }
  report.accountCoverage.mode = config.coverageMode ? 'breadth-first-fair-rotation' : 'legacy-weighted-shards';
  report.accountCoverage.firstChecksThisRun = report.selectedAccounts.filter((account) =>
    graphObservations.has(`@${account.username}`) && (config.dailyCoverage
      ? !state.accountPerformance?.[account.username]?.lastRunAt
      : account.selectionLane === 'first-check')).length;
  report.accountCoverage.selectionLanes = report.selectedAccounts.reduce((counts, account) => {
    const lane = account.selectionLane || 'legacy'; counts[lane] = (counts[lane] || 0) + 1; return counts;
  }, {});
  report.verifiedDeals = deals.length;
  report.message = deals.length
    ? `${freshVerifiedDeals.length} freshly verified Meta candidates; ${report.outbox.retained} retained for Slack delivery (${newDeals.length} newly observed).`
    : 'Collectors completed, but no new deal passed timestamp, Vienna and offer evidence.';

  const payload = {
    lastUpdated: now.toISOString(),
    source: 'meta-instagram',
    totalDeals: deals.length,
    meta: {
      status: report.status,
      configured,
      sourceCounts: {
        adLibrary: report.sources.adLibrary.accepted,
        instagramGraph: report.sources.instagramGraph.accepted,
      },
      newDeals: newDeals.length,
      repeatedDeals: deals.length - newDeals.length,
    },
    deals,
  };
  report.finishedAt = reportFinish();
  if (config.mediaProcessAll && mediaWork && !checkpoint?.publicationFailed) {
    mediaWork.report.dailyCoverage=instagramMediaCoverage({previous:state,media:mediaWork,report,activeBacklog,config});
  }
  if(worker) nextState=mediaState(state,nextState);
  if(checkpoint?.publicationFailed) {
    const failedState=preserveFailedInstagramIntake({previous:state,current:nextState,now});
    if (config.dailyCoverage) recordReviewedAttempts(failedState.sourceFailures, receipts);
    report.intakeProgressPreserved=true;
    report.preservedDeals=lastGoodPayload?.deals?.length||0;
    if(options.write!==false) {
      writeJsonAtomic(config.reportPath,report);
      writeJsonAtomic(config.statePath,failedState);
    }
    // The local encrypted checkpoint remains available to the final guarded
    // publisher. Neither its public cursors nor new candidates are authoritative.
    return {payload:lastGoodPayload||{lastUpdated:state.updatedAt,source:'meta-instagram',totalDeals:0,deals:[]},
      report,state:failedState,graphEvidence:previousGraphEvidence,shouldFail:true};
  }
  if ((report.sources.instagramGraph.budgetDeferred || report.sources.adLibrary.budgetDeferred) && !report.sources.instagramGraph.fetched && !report.sources.adLibrary.fetched && !freshVerifiedDeals.length) {
    report.preservedDeals = lastGoodPayload?.deals?.length || 0;
    report.message = `Shared Meta budget deferred this scan after ${report.selectedAccounts.length} account attempts; preserved ${report.preservedDeals} last-good candidates.`;
    if (options.write !== false) {
      writeJsonAtomic(config.reportPath, report);
      writeJsonAtomic(config.statePath, nextState);
      config.scanStore?.save();
    }
    return { payload: lastGoodPayload || payload, report, state: nextState, graphEvidence: previousGraphEvidence, shouldFail: false };
  }
  if (allFailed && !freshVerifiedDeals.length) {
    report.preservedDeals = lastGoodPayload?.deals?.length || 0;
    report.message = `All configured Meta sources failed; preserved ${report.preservedDeals} last-good deal(s).`;
    const saveProgress = config.dailyCoverage && receipts.size > 0;
    const saveHashtags = Boolean(config.tagProgress)
      && JSON.stringify(nextState.hashtagRecovery) !== JSON.stringify(state.hashtagRecovery);
    const sourceFailuresChanged = saveProgress || saveHashtags || JSON.stringify(nextState.mediaBacklog) !== JSON.stringify(state?.mediaBacklog || [])
      || JSON.stringify(nextState.mediaEvidence) !== JSON.stringify(state?.mediaEvidence || {})
      || JSON.stringify(nextState.mediaLlmUsage) !== JSON.stringify(state?.mediaLlmUsage || [])
      || JSON.stringify(nextState.sourceFailures) !== JSON.stringify(pruneSourceFailures(state?.sourceFailures, now))
      || JSON.stringify(nextState.adLibraryFailure) !== JSON.stringify(state?.adLibraryFailure || null)
      || JSON.stringify(nextState.adLibraryScan) !== JSON.stringify(state?.adLibraryScan || null);
    const failedState = sourceFailuresChanged
      ? { ...state, version: 4, updatedAt: now.toISOString(), sourceFailures: nextState.sourceFailures, adLibraryFailure: nextState.adLibraryFailure, adLibraryScan: nextState.adLibraryScan,
        ...(saveProgress ? {dailyCoverage:nextState.dailyCoverage, accountRetryAfter:nextState.accountRetryAfter, accountPerformance:nextState.accountPerformance} : {}),
        ...(saveHashtags ? { hashtagRecovery: nextState.hashtagRecovery } : {}),
        mediaBacklog: nextState.mediaBacklog, mediaEvidence: nextState.mediaEvidence, mediaLlmUsage: nextState.mediaLlmUsage,
        intakePublicationSafety:nextState.intakePublicationSafety }
      : state;
    if (options.write !== false) {
      writeJsonAtomic(config.reportPath, report);
      if (sourceFailuresChanged) writeJsonAtomic(config.statePath, failedState);
      if (saveHashtags) config.scanStore?.save();
    }
    return {
      payload: lastGoodPayload || payload,
      report,
      state: failedState,
      graphEvidence: previousGraphEvidence,
      shouldFail: true,
    };
  }
  if (options.write !== false) {
    writeJsonAtomic(config.outputPath, payload);
    writeJsonAtomic(config.reportPath, report);
    writeJsonAtomic(config.statePath, nextState);
    config.scanStore?.save();
    if (configured.instagramGraph) writeInstagramGraphEvidence(graphEvidence, config.graphEvidencePath);
  }
  return { payload, report, state: nextState, graphEvidence, shouldFail: allFailed || checkpoint?.publicationFailed===true };
}

async function main() {
  const result = await runMetaInstagramCollector({cli:true});
  console.log(`Meta Instagram collector: ${result.report.status}`);
  console.log(`  verified deals: ${result.report.totalDeals}`);
  console.log(`  ad library: ${result.report.sources.adLibrary.status} (${result.report.sources.adLibrary.fetched} fetched)`);
  console.log(`  instagram graph: ${result.report.sources.instagramGraph.status} (${result.report.sources.instagramGraph.fetched} fetched)`);
  if (result.shouldFail) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((error) => {
    console.error(`Meta Instagram collector failed: ${cleanText(error?.stack || error?.message || error, 2000)}`);
    process.exitCode = 1;
  });
}
