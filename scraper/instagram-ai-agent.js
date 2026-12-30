import '../sentry/instrument.mjs';

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { setTimeout as waitForDelay } from 'node:timers/promises';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

import {
  filterModeratedDeals,
  loadDealModeration,
  moderationCounts,
} from './deal-moderation-utils.js';
import { normalizeCategoryForScraper } from './category-utils.js';
import { discoveryRejection, isVorteilsclubDeal, VORTEILSCLUB_REJECTION } from './deal-discovery-policy.js';
import { requestOpenAi } from './instagram-media-evidence.js';
import { strongOfferGate } from './instagram-strong-offer.js';
import { modelForTask, OPENAI_MODEL_TIMEOUT_MS, OPENAI_BACKGROUND_TIMEOUT_MS } from './ai-credit-budget.js';
import { partitionInstagramAiDeals } from '../scripts/validate-instagram-ai-output.mjs';
import {openCollectorState,collectorState,discoveryVersion} from './discovery-collector-state.js';
import {needsSettlement} from './discovery-archive.js';
import {discoveryReceiptKey,loadDiscoveryState,saveDiscoveryState} from './discovery-work-state.js';
import { createInstagramWebAccess } from './instagram-web-access-policy.js';
import { loadInstagramGraphEvidence } from './instagram-graph-evidence.js';
import { isSocialRepost } from './social-food-signals.js';
import {
  instagramAbsoluteDate, instagramDocumentSnapshot, instagramPageHasAccessWall, isInstagramOpenGraphHeaderOnly,
  normalizeInstagramPublicPostUrl, readInstagramBoundStructuredCaption, readInstagramBoundVisibleCaption,
  readInstagramPostLinkedDate, readInstagramProfileTimeline,
} from './instagram-page-access.js';
import { githubRunProvenance } from './pipeline-run-report-utils.js';
import { parseInstagramSearchResults, runInstagramSearchQueries } from './instagram-search-discovery.js';
import { INSTAGRAM_TAVILY_CACHE, INSTAGRAM_TAVILY_SOURCE, getInstagramTavilyLeads, readInstagramTavilyCache } from './instagram-tavily-index.js';
import {savedIndexLeads} from './social-index-work.js';
import { readPublicSearchResponse } from './public-search-response.js';
import { planInstagramQueries } from './instagram-query-plan.js';
import { selectInstagramFoodAccounts } from './instagram-food-source-policy.js';
import { canonicalInstagramPostKey } from './deal-evidence-utils.js';
import { isCommunitySubmission } from './community-identity-utils.js';
import { advanceDealLifecycle } from './deal-lifecycle.js';
import { parseExpiryShape } from './expiry-utils.js';
import {
  applyInstagramCookies,
  instagramAuthCircuitStatus,
  instagramAuthSummary,
  instagramCookieHeader,
  loadInstagramCookieHints,
} from './instagram-auth-utils.js';
import {
  buildInstagramRoleIndex,
  inferInstagramAccountRole,
  instagramUsernameDisplayName,
  resolveInstagramPostEntities,
} from './instagram-entity-resolution.js';
import {
  cleanText as cleanDealText,
  isExpiredDealRecord,
  isFalsePositiveFreeDeal,
  normalizeDealRecord,
} from './deal-normalization-utils.js';
import {
  evaluateInstagramOfferTiming,
  extractActiveOfferWindow,
  hasRecurringWeekdaySchedule,
  hasViennaInstagramEvidence,
  unicodeSafeTruncate,
} from './instagram-ai-validity-utils.js';

// Relative offer language ("heute", "morgen", weekdays) always refers to
// Vienna calendar days, independent of the GitHub runner's host timezone.
process.env.TZ = 'Europe/Vienna';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const ENV_PATH = path.join(ROOT, '.env');
const OUTPUT_PATH = path.join(DOCS_DIR, 'deals-pending-instagram-ai.json');
const REPORT_PATH = path.join(DOCS_DIR, 'instagram-ai-report.json');
const WATCHLIST_PATH = path.join(DOCS_DIR, 'instagram-watchlist.json');
const SEEDS_PATH = path.join(DOCS_DIR, 'instagram-ai-seeds.json');
const CANDIDATES_INDEX_PATH = path.join(DOCS_DIR, 'deal-candidates-index.json');
const MERCHANT_REGISTRY_PATH = path.join(DOCS_DIR, 'instagram-merchant-registry.json');
const INSTAGRAM_AUTH_HEALTH_PATH = path.join(DOCS_DIR, 'instagram-auth-health.json');

let instagramRoleIndexCache = null;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const FRESH_PRIORITY_HOURS = 72;
const ABSOLUTE_MAX_POST_AGE_DAYS = 7;
const MAX_FUTURE_CLOCK_SKEW_MS = 10 * 60 * 1000;
const CAPTION_METADATA_ONLY = 'open-graph-header-only';
const CAPTION_EXACT_ORIGINAL = 'exact-original-caption';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const INSTAGRAM_SHORTCODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

loadEnvFile();

const CONFIG = {
  maxCandidates: numberEnv('INSTAGRAM_AI_MAX_CANDIDATES', 80),
  maxDeals: numberEnv('INSTAGRAM_AI_MAX_DEALS', 35),
  maxSearchQueries: numberEnv('INSTAGRAM_AI_MAX_SEARCH_QUERIES', 54),
  maxPreviewFetches: numberEnv('INSTAGRAM_AI_MAX_PREVIEW_FETCHES', 80),
  maxRenderFetches: numberEnv('INSTAGRAM_AI_MAX_RENDER_FETCHES', 80),
  maxProfileAccounts: numberEnv('INSTAGRAM_AI_MAX_PROFILE_ACCOUNTS', 8),
  maxProfilePostsPerAccount: numberEnv('INSTAGRAM_AI_MAX_PROFILE_POSTS', 4),
  maxAgeDays: Math.min(numberEnv('INSTAGRAM_AI_MAX_AGE_DAYS', 7), ABSOLUTE_MAX_POST_AGE_DAYS),
  activeOfferMaxAgeDays: Math.min(numberEnv('INSTAGRAM_AI_ACTIVE_OFFER_MAX_AGE_DAYS', 7), ABSOLUTE_MAX_POST_AGE_DAYS),
  publicationFutureSkewMinutes: numberEnv('INSTAGRAM_AI_PUBLICATION_FUTURE_SKEW_MINUTES', 10),
  minScore: numberEnv('INSTAGRAM_AI_MIN_SCORE', 62),
  aiCandidateLimit: numberEnv('INSTAGRAM_AI_LLM_CANDIDATES', 32),
  profileDiscoveryEnabled: process.env.INSTAGRAM_AI_DISABLE_PROFILES !== '1',
  searchEnabled: process.env.INSTAGRAM_AI_DISABLE_SEARCH !== '1',
  previewFetchEnabled: process.env.INSTAGRAM_AI_FETCH_PAGES !== '0',
  renderFetchEnabled: process.env.INSTAGRAM_AI_RENDER_PAGES !== '0',
  aiEnabled: process.env.INSTAGRAM_AI_DISABLE_AI !== '1',
  model: modelForTask('review'),
};

const INSTAGRAM_COOKIE_HINTS = loadInstagramCookieHints();
const INSTAGRAM_AUTH = instagramAuthSummary(INSTAGRAM_COOKIE_HINTS);
const INSTAGRAM_AUTH_CIRCUIT = instagramAuthCircuitStatus(readJson(INSTAGRAM_AUTH_HEALTH_PATH, {}));
const WEB_ACCESS = createInstagramWebAccess({
  previousReport: readJson(REPORT_PATH, {}),
  relatedReport: readJson(path.join(DOCS_DIR, 'instagram-discovery-report.json'), {}),
  healthReport: readJson(INSTAGRAM_AUTH_HEALTH_PATH, {}),
});
let instagramCookieAccessEnabled = INSTAGRAM_AUTH.authenticatedSession && INSTAGRAM_AUTH_CIRCUIT.allowed;
let instagramRateLimitedDuringRun = false;
let previewTransportBlocked = false;
let instagramRuntimeCircuitReason = INSTAGRAM_AUTH_CIRCUIT.reason;

function activeInstagramCookies() {
  return instagramCookieAccessEnabled ? INSTAGRAM_COOKIE_HINTS : [];
}

function activeInstagramCookieHeader() {
  return instagramCookieAccessEnabled ? instagramCookieHeader(INSTAGRAM_COOKIE_HINTS) : '';
}

function openInstagramRuntimeCircuit(reason, options = {}) {
  instagramCookieAccessEnabled = false;
  instagramRuntimeCircuitReason = cleanText(reason, 100);
  if (options.rateLimited) instagramRateLimitedDuringRun = true;
}

function instagramRuntimeAuthSummary() {
  return {
    ...INSTAGRAM_AUTH,
    cookieAccessEnabledAtStart: INSTAGRAM_AUTH.authenticatedSession && INSTAGRAM_AUTH_CIRCUIT.allowed,
    cookieAccessEnabledAtEnd: instagramCookieAccessEnabled,
    healthCircuitOpen: !INSTAGRAM_AUTH_CIRCUIT.allowed,
    healthNextRetryAt: INSTAGRAM_AUTH_CIRCUIT.nextRetryAt,
    runtimeCircuitReason: instagramRuntimeCircuitReason,
    rateLimitedDuringRun: instagramRateLimitedDuringRun,
  };
}

const BASE_SEARCH_QUERIES = [
  'site:instagram.com/reel wien gratis essen',
  'site:instagram.com/p wien gratis essen',
  'site:instagram.com/reel wien gratis kaffee',
  'site:instagram.com/p vienna free coffee',
  'site:instagram.com/reel vienna free food',
  'site:instagram.com/p wien 1+1 restaurant',
  'site:instagram.com/reel wien 2 fuer 1 essen',
  'site:instagram.com/p wien gratis frühstück eröffnung',
  'site:instagram.com/reel wien neueroeffnung gratis',
  'site:instagram.com/p wien neueroeffnung gratis',
  'site:instagram.com/reel vienna opening free food',
  'site:instagram.com/p wien goodie bag gratis',
  'site:instagram.com/reel wien rabatt gutschein essen',
  'site:instagram.com/p vienna food deal',
  'site:instagram.com/reel wien gratis drink',
  'site:instagram.com/p vienna free drinks',
  'site:instagram.com/reel wien gratis kebab döner',
  'site:instagram.com/p wien kebab angebot',
  'site:instagram.com/reel wien 1+1 pizza',
  'site:instagram.com/p wien zweiter kaffee gratis',
  'site:instagram.com/reel wien gratis burger neueröffnung',
  'site:instagram.com/p wien mittagsmenü angebot',
  'site:instagram.com/reel wien schüler studenten essen gratis',
  'site:instagram.com/p vienna brunch deal',
];

const LOCAL_DEAL_CORPUS_FILES = [
  'deals.json',
  'deals-pending-all.json',
  'deals-pending-merged.json',
  'deals-pending-community.json',
  'deals-pending-instagram-apify.json',
  'deals-pending-instagram-verified.json',
  'deals-pending-meta-instagram.json',
  'deals-pending-instagram-discovery.json',
  'deals-pending-instagram-web.json',
  'deals-pending-firecrawl4.json',
  'deals-pending-firecrawl5.json',
];

const CORE_PROFILE_ACCOUNTS = [
  { username: 'tastyfood.vienna', priority: 96, category: 'discovery', note: 'High-volume Vienna food deals and restaurant promos' },
  { username: 'foodiewien', priority: 96, category: 'discovery', note: 'Vienna food discovery account with promo posts' },
  { username: 'zushimarket', priority: 94, category: 'food', note: 'Merchant account with frequent opening and discount posts' },
  { username: 'german.doener.house', priority: 88, category: 'food', note: 'Merchant account with recent promos' },
  { username: 'merdins_cheesy_doener', priority: 88, category: 'food', note: 'Merchant account with recent promos' },
  { username: 'doenerwerkwien', priority: 84, category: 'food', note: 'Vienna kebab merchant/discovery source' },
  { username: 'seelokaya', priority: 82, category: 'food', note: 'Vienna restaurant source' },
  { username: '2ndstreetburger', priority: 82, category: 'food', note: 'Vienna burger merchant source' },
  { username: 'birbsbagel', priority: 80, category: 'food', note: 'Vienna bagel merchant source' },
  { username: 'blumencafe.wien', priority: 80, category: 'food', note: 'Vienna cafe merchant source' },
  { username: 'lebaron.wien', priority: 78, category: 'food', note: 'Vienna food merchant source' },
  { username: 'friendscovienna', priority: 76, category: 'food', note: 'Vienna food merchant source' },
  { username: 'behalal.official', priority: 76, category: 'food', note: 'Vienna halal food discovery source' },
  { username: 'viennaafterclass', priority: 72, category: 'discovery', note: 'Vienna student/deal discovery source' },
];

const VIENNA_PATTERNS = [
  /\bwien\b/i,
  /\bvienna\b/i,
  /\b(?:viennafood|viennaeats|viennarestaurants|viennafoodie|viennafoodies|wienfood|wieneats)\b/i,
  /\b1(?:0[1-9]0|1[0-9]0|2[0-3]0)\b/i,
  /\binnere stadt|leopoldstadt|landstrasse|wieden|margareten|mariahilf|neubau|josefstadt|alsergrund|favoriten|meidling|hietzing|penzing|rudolfsheim|ottakring|hernals|waehring|doebling|brigittenau|floridsdorf|donaustadt|liesing\b/i,
];

const CONCRETE_FREE_PATTERN = /(?<!gluten[- ])(?<!sugar[- ])(?<!lactose[- ])(?<!dairy[- ])(?<!alcohol[- ])(?<!caffeine[- ])(?<!cruelty[- ])(?<!plastic[- ])(?<!smoke[- ])(?<!tax[- ])(?<!risk[- ])(?<!fat[- ])(?<!nut[- ])(?<!gmo[- ])\bfree\b/i;

const STRONG_DEAL_PATTERNS = [
  /\bgratis\b/i,
  /\bkostenlos(?:e|er|es|en)?\b/i,
  CONCRETE_FREE_PATTERN,
  /\b0\s*(?:euro|eur)\b/i,
  /\b1\s*\+\s*1\b/i,
  /\b2\s*(?:fuer|fur)\s*1\b/i,
  /\bbogo\b/i,
  /\b(?:rabatt|gutschein|coupon|voucher|deal|aktion|promo|happy hour|goodie bag)\b/i,
  /\b(?:neuer(?:o)?effnung|opening offer|opening deal)\b/i,
  /\b(?:nur heute|heute gratis|this week only|limited offer)\b/i,
  /\b(?:nur|only|um|for just|for only)\s+\d{1,2}(?:[,.]\d{1,2})?\s*(?:€|euro|eur)?\b/i,
  /\b(?:nur|only|um|for just|for only)\s+€\s*\d{1,3}(?:[,.]\d{1,2})?\b/i,
  /\b\d{1,2}(?:[,.]\d{1,2})?\s*(?:€|euro|eur)\s*(?:angebot|aktion|special|deal)\b/i,
  /\b\d{1,2}(?:[,.]\d{1,2})?\s*(?:€|euro|eur)\s*(?:doner|doener|kebab|kebap|durum|burger|pizza|kaffee|coffee|drink|taco|wrap|falafel|croissant|baklava|menu|menue)\b/i,
  /\b\d{1,2}(?:[,.]\d{1,2})?\s*(?:€|euro|eur)\s*(?:matcha|latte|espresso|cappuccino)\b/i,
  /(?:€\s*)\d{1,3}(?:[,.]\d{1,2})?\s+statt\s+(?:€\s*)?\d{1,3}(?:[,.]\d{1,2})?/i,
  /\b\d{1,3}(?:[,.]\d{1,2})?\s*€\s+statt\s+(?:€\s*)?\d{1,3}(?:[,.]\d{1,2})?\s*€/i,
  /\b(?:starter|vorspeise|kaffee|coffee|espresso|drink|pizza|burger|kebab|döner|doener|dessert)\b.{0,35}\b(?:on us|aufs haus)\b/i,
  /\b\d{1,2}\s*%\s*(?:rabatt|off|discount)\b/i,
  /\b(?:mittag(?:s)?deal|lunch deal|student(?:en)?deal|special price|spezialpreis)\b/i,
];

const FOOD_DRINK_PATTERNS = [
  /\b(?:essen|food|restaurant|pizza|burger|kebab|kebap|doner|doener|durum|sushi|ramen|falafel|wrap|brunch|breakfast|croissant|bakery|cake|eis|gelato|ice cream|snack)\b/i,
  /\b(?:kaffee|coffee|cafe|espresso|latte|matcha|drink|drinks|cocktail|bar|bubble tea|boba)\b/i,
];

const CURRENT_PATTERNS = [
  /\b(?:heute|morgen|wochenende|diese woche|nur heute|ab heute|bis sonntag|bis morgen)\b/i,
  /\b(?:today|tomorrow|weekend|this week|now open|grand opening|opening weekend)\b/i,
];

const FALSE_POSITIVE_PATTERNS = [
  /\b(?:gewinnspiel|verlosung|giveaway|win a|zu gewinnen)\b/i,
  /\b(?:gratis versand|kostenlose lieferung|free shipping)\b/i,
  /\b(?:job|stellenangebot|wohnung|immobilie|airbnb|hotelzimmer)\b/i,
  /\b(?:things to do|wochenendtipps|guide|was in wien geht|top \d+)\b/i,
];

const BLOCKED_SOURCE_PATTERNS = [
  /\bneotaste\b/i,
  /\bneotaste\.app\b/i,
  /\bneotaste\.wien\b/i,
];

const SELF_SYNDICATED_PATTERNS = [
  /\balle aktuellen bedingungen\b.{0,180}\bfreefinder\b/i,
  /\boriginal[- ]?link\b.{0,180}\b(?:direkt\s+)?in\s+freefinder\b/i,
];
const SELF_SYNDICATED_IDENTITY_PATTERN = /^@?freefinder(?:\.at|wien)?$/i;

const DISCOVERY_ACCOUNT_PATTERNS = [
  /\b(?:eatinvienna|foodiewien|tastyfood|viennafood|viennaeats|viennarestaurants|viennas_joy|1000things|foodspots|shaysfoodblog|lisapestschansky)\b/i,
];

const EXPLICIT_EXPIRY_PATTERNS = [
  /\b(?:abgelaufen|beendet|nicht mehr g(?:ue|u)ltig|expired|offer ended|promotion ended|deal ended)\b/i,
  /\b(?:aktion|angebot|deal|promo(?:tion)?|event|veranstaltung)\b.{0,30}\b(?:ist|war|sei|schon|bereits|nun|jetzt)?\s*vorbei\b/i,
  /\b(?:ist|war|sei|schon|bereits)\s+(?:leider\s+)?vorbei\b/i,
  /(?:^|[.!?]\s+)vorbei(?:[.!?]|$)/i,
];

const SYNTHETIC_POST_DATE_SOURCE_PATTERN = /(?:agent[-_ ]?run|instagram[-_ ]?ai[-_ ]?agent|ai[-_ ]?agent|firecrawl.*run|current[-_ ]?language|discover(?:ed|y)|crawl(?:ed|er)?(?:at|time)?|scrap(?:ed|er)?(?:at|time)?|generated(?:at|time)?|communitysubmission|submittedat|import(?:ed|er)?(?:at|time)?)/i;
const TERMINAL_REJECTION_PATTERN = /(?:Instagram-Post (?:aelter|älter) als \d+ Tage$|aktionsdatum liegt in der vergangenheit|kurz-aktion ist abgelaufen|abgelaufen oder vorbei|gewinnspiel|neotaste blockiert|selbst syndizierter freefinder-post)/i;

let terminalHistoryKeysCache = null;
let viennaAccountContextCache = null;

function numberEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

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

function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const json = JSON.stringify(
    value,
    (_key, item) => (typeof item === 'string' ? unicodeSafeTruncate(item) : item),
    2
  );
  fs.writeFileSync(filePath, `${json}\n`);
}

function cleanText(value = '', max = 1800) {
  return unicodeSafeTruncate(
    cleanDealText(value).replace(/[\u200B-\u200D\uFEFF]/g, ''),
    max
  ).trim();
}

function decodeHtmlEntities(value = '') {
  return String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function stripTags(value = '') {
  return cleanText(decodeHtmlEntities(String(value).replace(/<[^>]+>/g, ' ')), 1400);
}

function normalizeAscii(value = '') {
  return cleanText(value, 5000)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u00df/g, 'ss')
    .toLowerCase();
}

const MONTH_NAMES = new Map([
  ['january', 1],
  ['february', 2],
  ['march', 3],
  ['april', 4],
  ['may', 5],
  ['june', 6],
  ['july', 7],
  ['august', 8],
  ['september', 9],
  ['october', 10],
  ['november', 11],
  ['december', 12],
  ['januar', 1],
  ['jaenner', 1],
  ['janner', 1],
  ['februar', 2],
  ['maerz', 3],
  ['marz', 3],
  ['mai', 5],
  ['juni', 6],
  ['juli', 7],
  ['oktober', 10],
  ['dezember', 12],
]);

function parseDateText(value = '') {
  const text = normalizeAscii(value);
  if (!text) return null;

  const english = text.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+([0-3]?\d),\s*(20\d{2})\b/);
  if (english) {
    return new Date(Date.UTC(Number(english[3]), MONTH_NAMES.get(english[1]) - 1, Number(english[2])));
  }

  const german = text.match(/\b([0-3]?\d)\.\s*(januar|jaenner|janner|februar|maerz|marz|april|mai|juni|juli|august|september|oktober|november|dezember)\s+(20\d{2})\b/);
  if (german) {
    return new Date(Date.UTC(Number(german[3]), MONTH_NAMES.get(german[2]) - 1, Number(german[1])));
  }

  const iso = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) {
    return new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
  }

  return null;
}

function stableHash(value) {
  return crypto.createHash('sha1').update(String(value)).digest('hex').slice(0, 12);
}

function splitEnvList(value) {
  return String(value || '')
    .split(/[\n,]+/)
    .map((item) => cleanText(item, 500))
    .filter(Boolean);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function unwrapRedirectUrl(value) {
  const text = decodeHtmlEntities(cleanText(value, 2000));
  if (!text) return '';
  try {
    const parsed = new URL(text, 'https://duckduckgo.com');
    const redirect = parsed.searchParams.get('uddg') || parsed.searchParams.get('url') || parsed.searchParams.get('u');
    if (redirect) return decodeURIComponent(redirect);
    return parsed.href;
  } catch {
    return text;
  }
}

function normalizeInstagramPostUrl(value) {
  const unwrapped = unwrapRedirectUrl(value);
  if (!/^https?:\/\//i.test(unwrapped)) return '';

  try {
    const parsed = new URL(unwrapped);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host !== 'instagram.com' && host !== 'm.instagram.com') return '';

    if (parsed.pathname.toLowerCase().startsWith('/accounts/login')) {
      const next = parsed.searchParams.get('next');
      if (!next) return '';
      const nextUrl = next.startsWith('http') ? next : `https://www.instagram.com${next}`;
      return normalizeInstagramPostUrl(nextUrl);
    }

    const parts = parsed.pathname.split('/').filter(Boolean);
    const typeIndex = parts.findIndex((part) => ['p', 'reel', 'reels', 'tv'].includes(part.toLowerCase()));
    if (typeIndex < 0 || !parts[typeIndex + 1]) return '';
    const type = /^reels?$/i.test(parts[typeIndex]) ? 'reel' : parts[typeIndex].toLowerCase();
    const shortcode = parts[typeIndex + 1].replace(/[^a-z0-9_-]/gi, '');
    if (!shortcode) return '';
    return `https://www.instagram.com/${type}/${shortcode}/`;
  } catch {
    return '';
  }
}

function instagramShortcodeRank(url) {
  const normalized = normalizeInstagramPostUrl(url);
  if (!normalized) return 0n;
  try {
    const parsed = new URL(normalized);
    const shortcode = parsed.pathname.split('/').filter(Boolean)[1] || '';
    let rank = 0n;
    for (const char of shortcode) {
      const value = INSTAGRAM_SHORTCODE_ALPHABET.indexOf(char);
      if (value < 0) continue;
      rank = (rank * 64n) + BigInt(value);
    }
    return rank;
  } catch {
    return 0n;
  }
}

function canonicalPostKey(url) {
  return canonicalInstagramPostKey(normalizeInstagramPostUrl(url));
}

function isSyntheticPostDateSource(value = '') {
  return SYNTHETIC_POST_DATE_SOURCE_PATTERN.test(cleanText(value, 180));
}

function isTrustedPostDateSource(value = '') {
  const source = cleanText(value, 180);
  if (!source || isSyntheticPostDateSource(source)) return false;
  const compact = source.toLowerCase().replace(/[^a-z0-9]/g, '');
  const hasProvider = /(?:instagram|apify|meta|graph)/.test(compact);
  const hasConcreteTimestampProvenance = /(?:timestamp|datetime|timetext|datepublished|datecreated|publishedat|uploaddate|takenat|postmetadata|postdate|posttime)/.test(compact);
  const trustedStandalone = /^(?:timedatetime|datepublished|lddatepublished|lddatecreated|lduploaddate|articledatepublished)$/.test(compact);
  return (hasProvider && hasConcreteTimestampProvenance) || trustedStandalone;
}

function isTerminalRejection(reason = '') {
  return TERMINAL_REJECTION_PATTERN.test(cleanText(reason, 300));
}

function isTerminalRejectionRow(row = {}) {
  const reason = cleanText(row.reason, 300);
  if (!reason) return false;
  return isTerminalRejection(reason);
}

function loadTerminalHistoryKeys() {
  const report = readJson(REPORT_PATH, {});
  const rejected = [
    ...(Array.isArray(report.terminalRejected) ? report.terminalRejected : []),
    ...(Array.isArray(report.rejected) ? report.rejected : []),
  ];
  return new Set(rejected
    .filter(isTerminalRejectionRow)
    .map((row) => canonicalPostKey(row.url))
    .filter(Boolean));
}

function buildTerminalRejectionHistory(candidates, acceptedDeals = []) {
  const previous = readJson(REPORT_PATH, {});
  const acceptedKeys = new Set(acceptedDeals.map((deal) => canonicalPostKey(deal.url)).filter(Boolean));
  const rows = [
    ...(Array.isArray(previous.terminalRejected) ? previous.terminalRejected.filter(isTerminalRejectionRow) : []),
    ...(Array.isArray(previous.rejected) ? previous.rejected.filter(isTerminalRejectionRow) : []),
    ...candidates.filter((candidate) => isTerminalRejection(candidate.rejectionReason)).map(summarizeCandidate),
  ];
  const byKey = new Map();
  for (const row of rows) {
    const key = canonicalPostKey(row.url);
    if (key && !acceptedKeys.has(key)) byKey.set(key, row);
  }
  return [...byKey.values()].slice(-1200);
}

function trustedSourceDealPostDate(sourceDeal = {}) {
  const candidates = [
    {
      value: sourceDeal.sourcePublishedAt,
      source: sourceDeal.sourcePublishedAtSource || sourceDeal.pubDateSource,
    },
    { value: sourceDeal.postPublishedAt, source: sourceDeal.postPublishedAtSource },
    { value: sourceDeal.pubDate, source: sourceDeal.pubDateSource },
    { value: sourceDeal.postTimestamp, source: sourceDeal.postTimestampSource },
    { value: sourceDeal.timestamp, source: sourceDeal.timestampSource },
    { value: sourceDeal.takenAt, source: sourceDeal.takenAtSource },
  ];
  for (const candidate of candidates) {
    if (!candidate.value || !isTrustedPostDateSource(candidate.source)) continue;
    const date = new Date(candidate.value);
    if (Number.isNaN(date.getTime())) continue;
    return { date, source: cleanText(candidate.source, 180) };
  }
  return null;
}

function makeCandidate({ url, title = '', snippet = '', source = '', query = '', sourceDeal = null }) {
  const normalizedUrl = normalizeInstagramPostUrl(url);
  if (!normalizedUrl || isVorteilsclubDeal(sourceDeal) || isVorteilsclubDeal({ url, title, description: snippet })) return null;
  return {
    url: normalizedUrl,
    key: canonicalPostKey(normalizedUrl),
    title: cleanText(title, 300),
    snippet: cleanText(snippet, 1200),
    source: cleanText(source, 80),
    query: cleanText(query, 240),
    sourceDeal,
    sourceAccount: cleanText(
      sourceDeal?.profileAccount
      || sourceDeal?.instagramHandle
      || sourceDeal?.instagramUsername
      || sourceDeal?.ownerUsername
      || '',
      80,
    ),
    sourceCategory: cleanText(sourceDeal?.sourceCategory || '', 80),
    sourcePublishedAt: cleanText(sourceDeal?.sourcePublishedAt || '', 80),
    preview: null,
    score: 0,
    reasons: [],
    rejectionReason: '',
  };
}

function mergeSourceDealEvidence(left = {}, right = {}) {
  const merged = { ...left };
  const preferLonger = new Set(['caption', 'description', 'title', 'locationText', 'address', 'location']);
  for (const [field, value] of Object.entries(right || {})) {
    if (value === undefined || value === null || value === '') continue;
    const current = merged[field];
    if (current === undefined || current === null || current === '') {
      merged[field] = value;
      continue;
    }
    if (preferLonger.has(field) && String(value).length > String(current).length) merged[field] = value;
    if (field === 'viennaVerified' && value === true) merged[field] = true;
    if (field === 'viennaEvidence' && typeof value === 'object') merged[field] = value;
  }
  return merged;
}

function mergeCandidate(existing, candidate) {
  if (!existing) return candidate;
  const existingSourceDate = trustedSourceDealPostDate(existing.sourceDeal || {});
  const candidateSourceDate = trustedSourceDealPostDate(candidate.sourceDeal || {});
  const preferredSourceDeal = candidateSourceDate && !existingSourceDate
    ? mergeSourceDealEvidence(existing.sourceDeal, candidate.sourceDeal)
    : mergeSourceDealEvidence(candidate.sourceDeal, existing.sourceDeal);
  return {
    ...existing,
    title: existing.title || candidate.title,
    snippet: cleanText([existing.snippet, candidate.snippet].filter(Boolean).join(' '), 1600),
    source: [...new Set([existing.source, candidate.source].filter(Boolean))].join(', '),
    query: cleanText([...new Set([existing.query, candidate.query].filter(Boolean))].join(' | '), 500),
    sourceDeal: preferredSourceDeal,
    sourceAccount: existing.sourceAccount || candidate.sourceAccount,
    sourceCategory: existing.sourceCategory || candidate.sourceCategory,
    sourcePublishedAt: candidateSourceDate?.date?.toISOString()
      || existingSourceDate?.date?.toISOString()
      || existing.sourcePublishedAt
      || candidate.sourcePublishedAt,
  };
}

function addCandidate(map, candidate) {
  if (!candidate?.key) return false;
  if (!terminalHistoryKeysCache) terminalHistoryKeysCache = loadTerminalHistoryKeys();
  // A prior URL-level exclusion cannot adjudicate a changed caption or price.
  if (terminalHistoryKeysCache.has(candidate.key) && !candidate.sourceDeal && !candidate.snippet) return false;
  map.set(candidate.key, mergeCandidate(map.get(candidate.key), candidate));
  return true;
}

export async function searchDuckDuckGo(query) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(12000),
    headers: {
      'user-agent': USER_AGENT,
      'accept-language': 'de-AT,de;q=0.9,en;q=0.8',
    },
  });
  const html = await readPublicSearchResponse(response);
  return parseInstagramSearchResults(html)
    .map(result => makeCandidate({ ...result, source: 'duckduckgo', query }))
    .filter(Boolean);
}

export function loadWatchlist(options = {}) {
  const parsed = options.watchlist || readJson(WATCHLIST_PATH, {});
  const registry = options.registry || readJson(MERCHANT_REGISTRY_PATH, {});
  const envAccounts = splitEnvList(process.env.INSTAGRAM_AI_PROFILE_ACCOUNTS).map((username) => ({
    username,
    priority: 90,
    category: 'env',
    note: 'Configured through INSTAGRAM_AI_PROFILE_ACCOUNTS',
  }));
  const registryAccounts = Array.isArray(registry.accounts)
    ? registry.accounts.map((account) => ({
      ...account,
      username: account.username,
      priority: Number(account.priorityScore) || 50,
      category: 'registry',
      note: 'Discovered by merchant registry',
      accountType: account.accountType,
      viennaVerified: account.viennaVerified === true,
    }))
    : [];
  const baseAccounts = Array.isArray(parsed.accounts) ? parsed.accounts.map(account => ({
    ...account, origins: [...new Set([...(account.origins || []), 'watchlist'])],
  })) : [];
  const byUsername = new Map();
  for (const account of [...baseAccounts, ...CORE_PROFILE_ACCOUNTS, ...registryAccounts, ...envAccounts]) {
    const username = cleanText(account.username, 80).toLowerCase();
    if (!username) continue;
    const existing = byUsername.get(username);
    const preferred = !existing || (Number(account.priority) || 0) > (Number(existing.priority) || 0) ? account : existing;
    byUsername.set(username, {
      ...existing, ...preferred, username,
      origins: [...new Set([...(existing?.origins || []), ...(account.origins || [])])],
      category: existing?.origins?.includes('watchlist') ? existing.category : preferred.category,
      blockedByModeration: existing?.blockedByModeration === true || account.blockedByModeration === true,
    });
  }
  return selectInstagramFoodAccounts([...byUsername.values()]).accounts
    .sort((left, right) => (Number(right.priority) || 0) - (Number(left.priority) || 0));
}

function normalizeInstagramUsername(value = '') {
  return cleanText(value, 100)
    .replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, '')
    .replace(/^@/, '')
    .split(/[/?#\s]/)[0]
    .toLowerCase()
    .replace(/[^a-z0-9._]/g, '');
}

function loadViennaAccountContext() {
  if (viennaAccountContextCache) return viennaAccountContextCache;
  const byUsername = new Map();
  const watchlist = readJson(WATCHLIST_PATH, {});
  const registry = readJson(MERCHANT_REGISTRY_PATH, {});

  for (const account of [...(Array.isArray(watchlist.accounts) ? watchlist.accounts : []), ...CORE_PROFILE_ACCOUNTS]) {
    const username = normalizeInstagramUsername(account.username);
    const note = cleanText(account.note, 300);
    if (!username) continue;
    const existing = byUsername.get(username) || {};
    byUsername.set(username, {
      ...existing,
      source: 'curated-watchlist',
      username,
      detail: existing.detail || note || `@${username}`,
      category: existing.category || cleanText(account.category, 80),
      verified: existing.verified === true || account.viennaVerified === true || account.verifiedVienna === true,
    });
  }

  for (const account of Array.isArray(registry.accounts) ? registry.accounts : []) {
    const username = normalizeInstagramUsername(account.username);
    const occurrences = Math.max(1, Number(account.occurrences) || 1);
    const viennaHits = Number(account.viennaHits) || 0;
    const confidence = Number(account.confidence) || 0;
    const registryVerified = account.viennaVerified === true || account.verifiedVienna === true;
    if (!username || !registryVerified) continue;
    byUsername.set(username, {
      source: 'merchant-registry',
      username,
      accountType: account.blockedByModeration ? '' : account.accountType,
      category: cleanText(account.category, 80),
      verified: true,
      detail: [
        `Registry confidence ${confidence}, Vienna hits ${viennaHits}/${occurrences}`,
        ...(Array.isArray(account.viennaEvidence) ? account.viennaEvidence.slice(0, 2) : []),
      ].join(', '),
    });
  }

  viennaAccountContextCache = byUsername;
  return byUsername;
}

function candidateAccountUsernames(candidate) {
  const sourceDeal = candidate.sourceDeal || {};
  const values = [
    candidate.sourceAccount,
    sourceDeal.profileAccount,
    sourceDeal.ownerUsername,
    sourceDeal.instagramHandle,
    sourceDeal.instagramUsername,
    sourceDeal.owner?.username,
    sourceDeal.username,
    sourceDeal.account,
  ];
  // Caption mentions can point at unrelated accounts. Only structured owner
  // fields and a search-result byline may establish the posting account.
  const combined = [candidate.title, candidate.preview?.title].filter(Boolean).join(' ');
  for (const match of combined.matchAll(/(?:^|[-–]\s])([a-z0-9._]{2,40})\s+(?:am|on)\s+(?:january|february|march|april|may|june|july|august|september|october|november|december|januar|februar|maerz|märz|mai|juni|juli|oktober|dezember)\b/gi)) {
    values.push(match[1]);
  }
  return [...new Set(values.map(normalizeInstagramUsername).filter(Boolean))];
}

function resolveCandidateEntities(candidate, signal = '') {
  const sourceDeal = candidate?.sourceDeal || {};
  const ownerUsername = candidateAccountUsernames(candidate)[0] || '';
  const ownerAccount = {
    username: ownerUsername,
    accountType: sourceDeal.sourceAccountType || sourceDeal.accountType || '',
    category: sourceDeal.sourceCategory || sourceDeal.category || '',
    note: sourceDeal.watchlistNote || '',
    viennaVerified: sourceDeal.viennaVerified === true,
  };
  const baseIndex = instagramRoleIndexCache || buildInstagramRoleIndex([ownerAccount]);
  const roleIndex = new Map(baseIndex);
  if (ownerUsername && !roleIndex.has(ownerUsername)) {
    roleIndex.set(ownerUsername, {
      ...ownerAccount,
      accountType: buildInstagramRoleIndex([ownerAccount]).get(ownerUsername)?.accountType || 'unknown',
    });
  }
  return resolveInstagramPostEntities({
    ownerUsername,
    caption: signal || postSignal(candidate) || candidateSignal(candidate),
    account: ownerAccount,
    roleIndex,
  });
}

export function extractViennaLocation(signal = '') {
  const text = cleanText(signal, 4000);
  const postal = text.match(/\b(1(?:0[1-9]0|1[0-9]0|2[0-3]0))\s+Wien\b/i)?.[0];
  if (postal) return cleanText(postal, 120);
  const postalOnly = text.match(/\b(1(?:0[1-9]0|1[0-9]0|2[0-3]0))\b/)?.[1];
  if (postalOnly) return `${postalOnly} Wien`;
  const vienna = text.match(/\b(?:Wien|Vienna)\b/i)?.[0];
  return vienna ? (normalizeAscii(vienna) === 'vienna' ? 'Vienna' : 'Wien') : '';
}

function hasNegatedViennaLocation(signal = '') {
  const text = normalizeAscii(signal);
  return /\b(?:nicht|never|not|kein(?:e|en|er|es)?|no)\s+(?:direkt\s+)?(?:in\s+)?(?:wien|vienna)\b/.test(text)
    || /\b(?:ausserhalb|outside)\s+(?:(?:von|of)\s+)?(?:wien|vienna)\b/.test(text)
    || /\b(?:except|ausser)\s+(?:wien|vienna)\b/.test(text)
    || /\b(?:wien|vienna)\s+(?:ausgenommen|ausgeschlossen|excepted|excluded|nicht\s+verfuegbar|not\s+available)\b/.test(text);
}

function hasExplicitNonViennaLocation(signal = '') {
  return /\b(?:nur\s+)?(?:in|at|bei)\s+(?:münchen|munich|graz|salzburg|linz|innsbruck|klagenfurt|bregenz|berlin|hamburg|ried(?:\s+im\s+innkreis)?)\b/i.test(signal);
}

function trustedStructuredViennaEvidence(sourceDeal = {}) {
  const declared = sourceDeal.viennaEvidence || sourceDeal.evidence?.viennaEvidence;
  if (!declared || typeof declared !== 'object' || declared.verified !== true) return null;

  const evidenceSource = normalizeAscii(declared.source || declared.type);
  const detail = cleanText(declared.detail || declared.value || declared.location, 300);
  const location = extractViennaLocation(detail);
  if (!location || hasNegatedViennaLocation(detail)) return null;

  const provenance = normalizeAscii([
    sourceDeal.source,
    sourceDeal.originSource,
    sourceDeal.sourcePublishedAtSource,
    sourceDeal.pubDateSource,
  ].filter(Boolean).join(' '));
  const fromApify = /\bapify\b/.test(provenance) && /\bapify[-_ ]?location\b/.test(evidenceSource);
  const fromMeta = /\b(?:meta|graph)\b/.test(provenance)
    && /\b(?:meta[-_ ]?target[-_ ]?location|business[-_ ]?discovery|graph[-_ ]?location)\b/.test(evidenceSource);
  const trustedStructuredLocation = /\b(?:apify|meta|graph)\b/.test(provenance)
    && /\b(?:address|postal|coordinates|structured[-_ ]?location)\b/.test(evidenceSource);
  if (!fromApify && !fromMeta && !trustedStructuredLocation) return null;

  return {
    verified: true,
    source: 'structured-location',
    value: detail,
    detail,
    location,
  };
}

function resolveViennaEvidence(candidate) {
  const primarySignal = postSignal(candidate);
  if (candidate.preview?.captionEvidence === CAPTION_METADATA_ONLY && !primarySignal) return null;
  if (hasNegatedViennaLocation(primarySignal) || hasExplicitNonViennaLocation(primarySignal)) return null;

  const explicitLocation = extractViennaLocation(primarySignal);
  if (explicitLocation && hasPattern(VIENNA_PATTERNS, primarySignal)) {
    return {
      verified: true,
      source: 'instagram-post',
      value: explicitLocation,
      detail: explicitLocation,
      location: explicitLocation,
    };
  }

  if (hasViennaInstagramEvidence(primarySignal)) {
    const evidenceToken = cleanText(
      primarySignal.match(/[@#][a-z0-9._-]*(?:wien|vienna)\b/i)?.[0]
        || primarySignal.match(/\brotenturmstra(?:ß|ss)e\b/i)?.[0]
        || primarySignal.match(/\b(?:innere stadt|leopoldstadt|landstraße|landstrasse|wieden|margareten|mariahilf|neubau|josefstadt|alsergrund|favoriten|meidling|hietzing|penzing|rudolfsheim|ottakring|hernals|währing|waehring|döbling|doebling|brigittenau|floridsdorf|donaustadt|liesing)\b/i)?.[0]
        || 'Instagram-Wien-Signal',
      120,
    );
    const detail = `Wien – ${evidenceToken}`;
    return {
      verified: true,
      source: 'instagram-post',
      value: detail,
      detail,
      location: 'Wien',
    };
  }

  const sourceDeal = candidate.sourceDeal || {};
  const structuredEvidence = trustedStructuredViennaEvidence(sourceDeal);
  if (structuredEvidence) return structuredEvidence;

  const contexts = loadViennaAccountContext();
  for (const username of candidateAccountUsernames(candidate)) {
    const context = contexts.get(username);
    if (context?.verified === true) {
      return {
        verified: true,
        source: context.source === 'curated-watchlist' ? 'verified-account-watchlist' : context.source,
        value: `@${username}: ${context.detail}`,
        detail: `@${username}: ${context.detail}`,
        location: 'Wien',
      };
    }
  }
  return null;
}

function loadSeedFile() {
  const parsed = readJson(SEEDS_PATH, {});
  const urls = [];
  const queries = [];
  if (Array.isArray(parsed.urls)) urls.push(...parsed.urls);
  if (Array.isArray(parsed.queries)) queries.push(...parsed.queries);
  return {
    urls: urls.map((url) => cleanText(url, 1000)).filter(Boolean),
    queries: queries.map((query) => cleanText(query, 300)).filter(Boolean),
  };
}

function instagramRunBucket() {
  const explicit = Number(process.env.INSTAGRAM_AI_SHARD_INDEX || process.env.GITHUB_RUN_NUMBER);
  if (Number.isFinite(explicit)) return Math.max(0, Math.floor(explicit));
  return Math.floor(Date.now() / (6 * HOUR_MS));
}

function selectRotatingAccounts(accounts, limit) {
  const sorted = [...accounts]
    .sort((left, right) => (Number(right.priority) || 0) - (Number(left.priority) || 0));
  const safeLimit = Math.max(0, Math.min(Math.floor(limit), sorted.length));
  if (safeLimit === 0) return [];
  const selected = [];
  const seen = new Set();
  const add = (account) => {
    if (!account || seen.has(account.username) || selected.length >= safeLimit) return;
    seen.add(account.username);
    selected.push(account);
  };
  const provenBudget = Math.max(1, Math.floor(safeLimit * 0.7));
  const scoutBudget = Math.max(0, Math.floor(safeLimit * 0.2));
  const discoveryBudget = Math.max(0, safeLimit - provenBudget - scoutBudget);
  const bucket = instagramRunBucket();
  const addRotating = (pool, count, fixedRatio = 0.5) => {
    if (count <= 0 || pool.length === 0) return;
    const selectedBefore = selected.length;
    const fixedCount = Math.min(count, Math.max(1, Math.floor(count * fixedRatio)));
    pool.slice(0, fixedCount).forEach(add);
    const rotatingPool = pool.slice(fixedCount).filter((account) => !seen.has(account.username));
    const rotatingCount = Math.max(0, count - fixedCount);
    const start = rotatingPool.length ? (bucket * Math.max(1, rotatingCount)) % rotatingPool.length : 0;
    for (let offset = 0; offset < rotatingPool.length && offset < rotatingCount; offset += 1) {
      add(rotatingPool[(start + offset) % rotatingPool.length]);
    }
    for (const account of pool) {
      if (selected.length - selectedBefore >= count) break;
      add(account);
    }
  };

  const merchants = sorted.filter((account) => inferInstagramAccountRole(account) === 'merchant');
  const scouts = sorted.filter((account) => (
    ['creator', 'discovery', 'platform'].includes(inferInstagramAccountRole(account))
  ));
  addRotating(merchants, provenBudget, 0.5);
  addRotating(scouts, scoutBudget, 0.5);

  const discovery = sorted.filter((account) => (
    !seen.has(account.username) && inferInstagramAccountRole(account) === 'unknown'
  ));
  const discoveryStart = discovery.length
    ? (bucket * Math.max(1, discoveryBudget)) % discovery.length
    : 0;
  for (let offset = 0; offset < discovery.length && offset < discoveryBudget; offset += 1) {
    add(discovery[(discoveryStart + offset) % discovery.length]);
  }

  const remaining = sorted.filter((account) => !seen.has(account.username));
  const fillStart = remaining.length
    ? (bucket * Math.max(1, safeLimit - selected.length)) % remaining.length
    : 0;
  for (let offset = 0; offset < remaining.length && selected.length < safeLimit; offset += 1) {
    add(remaining[(fillStart + offset) % remaining.length]);
  }
  return selected;
}

function buildSearchQueries(accounts) {
  const seedFile = loadSeedFile();
  return planInstagramQueries({
    general: BASE_SEARCH_QUERIES,
    accounts: selectRotatingAccounts(accounts, 16),
    configured: [...splitEnvList(process.env.INSTAGRAM_AI_QUERIES), ...seedFile.queries],
    limit: CONFIG.maxSearchQueries,
    bucket: instagramRunBucket(),
  });
}

function addSeedCandidates(map) {
  const seedFile = loadSeedFile();
  const urls = [
    ...splitEnvList(process.env.INSTAGRAM_AI_URLS),
    ...seedFile.urls,
  ];
  for (const url of urls) {
    addCandidate(map, makeCandidate({ url, source: 'seed-url' }));
  }
  return urls.length;
}

export async function discoverProfileCandidates(accounts, map, options = {}) {
  const access = options.access || WEB_ACCESS;
  const stats = {
    accountsVisited: 0,
    timelineLinks: 0,
    skippedKnown: 0,
    discovered: 0,
    blocked: 0,
    noPostLinks: 0,
    rateLimited: false,
    stoppedEarly: false,
    stoppedReason: '',
    errors: [],
  };
  const allowedAccounts = accounts.filter(account => !isVorteilsclubDeal({ username: account?.username }));
  if (!(options.enabled ?? CONFIG.profileDiscoveryEnabled) || allowedAccounts.length === 0
    || CONFIG.maxProfilePostsPerAccount < 1 || CONFIG.maxProfileAccounts < 1) return stats;
  const pause = access.pause('profiles');
  if (pause) return { ...stats, stoppedEarly: true, stoppedReason: 'web-access-cooldown', nextRetryAt: pause.nextRetryAt };

  const selected = selectRotatingAccounts(allowedAccounts, CONFIG.maxProfileAccounts);
  const known = options.knownPosts || new Map();
  terminalHistoryKeysCache ??= loadTerminalHistoryKeys();

  const browser = await (options.browserType || chromium).launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    locale: 'de-AT',
    timezoneId: 'Europe/Vienna',
  });
  await applyInstagramCookies(context, activeInstagramCookies());

  try {
    let consecutiveUnavailable = 0;
    let consecutiveErrors = 0;
    for (const account of selected) {
      let stopProfileScan = false;
      const username = cleanText(account.username, 80);
      if (!username) continue;
      const page = await context.newPage();
      try {
        let data = null;
        let urls = [];
        let readableGrid = false;
        const profileUrls = [
          `https://www.instagram.com/${username}/`,
        ];
        for (const profileUrl of profileUrls) {
          const navigation = await page.goto(profileUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
          if ([401, 403, 429].includes(navigation?.status())) {
            const status = navigation.status();
            stats.blocked += 1;
            stats.rateLimited = status === 429;
            stats.stoppedEarly = true;
            stats.stoppedReason = `instagram-http-${status}`;
            stats.nextRetryAt = access.failure('all', { status, retryAfter: navigation.headers()['retry-after'] }).nextRetryAt;
            if (!options.access) openInstagramRuntimeCircuit(`profile-http-${status}`, { rateLimited: status === 429 });
            stopProfileScan = true;
            break;
          }
          await page.waitForTimeout(4500);
          await page.mouse.wheel(0, 900).catch(() => {});
          await page.waitForTimeout(700);
          data = await page.evaluate(() => ({
            finalUrl: location.href,
            title: document.title || '',
            text: document.body?.innerText || '',
            html: document.documentElement?.innerHTML || '',
          }));
          // Check the actual profile access before trusting embedded/cached links.
          const wall = instagramPageHasAccessWall({ ...data, bodyText: data.text });
          // Read the already rendered grid only. Hidden metadata, embeds and
          // unrelated accounts in scripts must not consume the six post slots.
          const timeline = !wall && navigation?.status() === 200 && data.finalUrl && !isProfileUnavailable(data)
            ? await readInstagramProfileTimeline(page, profileUrl, CONFIG.maxProfilePostsPerAccount * 3, 500)
            : null;
          if (wall || timeline?.status === 'blocked') {
            stats.blocked += 1;
            stats.stoppedEarly = true;
            stats.stoppedReason = 'login-wall';
            stats.nextRetryAt = access.failure('all', { reason: 'login-wall' }).nextRetryAt;
            if (!options.access) openInstagramRuntimeCircuit('profile-login-wall');
            stopProfileScan = true;
            break;
          }
          if (timeline?.status === 'readable') {
            readableGrid = true;
            options.recordTimeline?.(timeline.urls);
            const selectedKeys = new Set();
            for (const url of timeline.urls) {
              const key = canonicalInstagramPostKey(url);
              stats.timelineLinks++;
              if (!key || known.has(key) || map.has(key) || selectedKeys.has(key) || terminalHistoryKeysCache.has(key)) {
                stats.skippedKnown++;
                continue;
              }
              urls.push(url);
              selectedKeys.add(key);
              if (urls.length >= CONFIG.maxProfilePostsPerAccount) break;
            }
          }
        }

        if (!stopProfileScan && !readableGrid) {
          if (isProfileUnavailable(data)) {
            stats.blocked += 1;
            consecutiveUnavailable += 1;
          } else {
            stats.noPostLinks += 1;
            consecutiveUnavailable = 0;
          }
        } else {
          consecutiveUnavailable = 0;
          if (!stopProfileScan && readableGrid) access.success('profiles');
        }

        for (const url of urls) {
          addCandidate(map, makeCandidate({
            url,
            title: data.title,
            snippet: data.text,
            source: `profile:${username}`,
            query: `https://www.instagram.com/${username}/`,
            sourceDeal: {
              profileAccount: username,
              sourceCategory: account.category || '',
              brand: account.category === 'discovery' ? '' : username,
              title: `${username} Instagram profile`,
              description: account.note || '',
            },
          }));
        }
        stats.accountsVisited += 1;
        stats.discovered += urls.length;
        consecutiveErrors = 0;
        if (!stopProfileScan && consecutiveUnavailable >= 3) {
          stats.stoppedEarly = true;
          stats.stoppedReason = 'three-consecutive-profile-blocks';
          stats.nextRetryAt = access.failure('profiles', { reason: 'profile-unavailable' }).nextRetryAt;
          stopProfileScan = true;
        }
      } catch (error) {
        if (error?.code==='discovery-registration-failed') throw error;
        stats.errors.push({ account: username, error: error.message });
        if (++consecutiveErrors >= 3) {
          stats.stoppedEarly = true;
          stats.stoppedReason = 'three-consecutive-profile-errors';
          stats.nextRetryAt = access.failure('profiles', { reason: 'transport-failures' }).nextRetryAt;
          stopProfileScan = true;
        }
      } finally {
        await page.close();
      }
      if (stopProfileScan) break;
      await sleep(250);
    }
  } finally {
    await context.close();
    await browser.close();
  }

  return stats;
}

function isProfileUnavailable(data = {}) {
  const signal = normalizeAscii([data.title, data.text].filter(Boolean).join(' '));
  return /seite konnte nicht geladen werden|etwas ist schiefgelaufen|something went wrong|page could not be loaded/.test(signal);
}

function isInstagramLikeUrl(value) {
  return Boolean(normalizeInstagramPostUrl(value));
}

function collectExistingCandidates(map) {
  let count = 0;
  const index = readJson(CANDIDATES_INDEX_PATH, {});
  const candidates = Array.isArray(index.candidates) ? index.candidates : [];
  for (const row of candidates) {
    const url = row.url || row.postUrl || row.post_url || '';
    if (!isInstagramLikeUrl(url)) continue;
    addCandidate(map, makeCandidate({
      url,
      title: row.title,
      snippet: [row.description, row.brand, row.distance, row.sourceLabel].filter(Boolean).join(' '),
      source: row.sourceKey || 'deal-candidates-index',
      sourceDeal: row,
    }));
    count += 1;
  }

  for (const file of LOCAL_DEAL_CORPUS_FILES) {
    const parsed = readJson(path.join(DOCS_DIR, file), {});
    const deals = Array.isArray(parsed.deals) ? parsed.deals : [];
    for (const deal of deals) {
      const url = deal.url || deal.postUrl || deal.post_url || '';
      if (!isInstagramLikeUrl(url)) continue;
      addCandidate(map, makeCandidate({
        url,
        title: deal.title,
        snippet: [deal.description, deal.brand, deal.distance, deal.expires].filter(Boolean).join(' '),
        source: file.replace(/^deals-pending-/, '').replace(/\.json$/, ''),
        sourceDeal: deal,
      }));
      count += 1;
    }
  }
  return count;
}

function metaContent(html, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["'][^>]*>`, 'i');
  return stripTags(pattern.exec(html)?.[1] || '');
}

function extractJsonLdText(html) {
  const parts = [];
  const matches = [...String(html || '').matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const match of matches.slice(0, 4)) {
    try {
      const parsed = JSON.parse(decodeHtmlEntities(match[1]));
      const entries = Array.isArray(parsed) ? parsed : [parsed];
      for (const entry of entries) {
        parts.push(entry.name, entry.headline, entry.caption, entry.description, entry.uploadDate, entry.datePublished);
      }
    } catch {}
  }
  return cleanText(parts.filter(Boolean).join(' '), 1200);
}

function extractDateFromHtml(html) {
  const text = String(html || '');
  const candidates = [
    ...[...text.matchAll(/"(uploadDate|datePublished|dateCreated|taken_at_timestamp)"\s*:\s*"?([^",}]+)"?/gi)]
      .map((match) => ({ raw: match[2], source: `instagram-public-html-${match[1]}` })),
    ...[...text.matchAll(/<time[^>]+datetime=["']([^"']+)["']/gi)]
      .map((match) => ({ raw: match[1], source: 'instagram-public-html-time-datetime' })),
  ];

  for (const candidate of candidates) {
    const { raw } = candidate;
    const value = /^\d{10}$/.test(raw) ? Number(raw) * 1000 : raw;
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return { date: parsed.toISOString(), source: candidate.source };
  }
  return { date: '', source: '' };
}

export async function fetchInstagramPreview(url, options = {}) {
  const cookieHeader = activeInstagramCookieHeader();
  const response = await (options.fetcher || fetch)(url, {
    signal: AbortSignal.timeout(12000),
    redirect: 'follow',
    headers: {
      'user-agent': USER_AGENT,
      'accept-language': 'de-AT,de;q=0.9,en;q=0.8',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
    },
  });
  const html = response.ok ? await response.text() : '';
  if (!response.ok) await response.body?.cancel().catch(() => {});
  const finalUrl = response.url || url;
  const status = response.status;
  if (status === 429) openInstagramRuntimeCircuit('preview-http-429', { rateLimited: true });
  const loginWall = instagramPageHasAccessWall({ finalUrl, html });
  const preview = {
    status,
    finalUrl,
    loginWall,
    title: '',
    description: '',
    image: '',
    jsonLdText: '',
    pubDate: '',
    rateLimited: status === 429,
    retryAfter: response.headers.get('retry-after') || '',
  };

  if (response.ok && !loginWall) {
    preview.title = metaContent(html, 'og:title') || metaContent(html, 'twitter:title') || stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
    preview.description = metaContent(html, 'og:description') || metaContent(html, 'description') || metaContent(html, 'twitter:description');
    preview.image = metaContent(html, 'og:image') || metaContent(html, 'twitter:image');
    if (isInstagramOpenGraphHeaderOnly(preview.description)) {
      const samePost = normalizeInstagramPublicPostUrl(finalUrl) === normalizeInstagramPublicPostUrl(url);
      const structured = samePost ? readInstagramBoundStructuredCaption(html, url) : null;
      preview.captionEvidence = structured ? CAPTION_EXACT_ORIGINAL : CAPTION_METADATA_ONLY;
      preview.description = structured?.caption || '';
      preview.pubDate = structured?.date || '';
      preview.pubDateSource = structured?.date ? `instagram-public-html-${structured.dateField}` : '';
    } else {
      preview.jsonLdText = extractJsonLdText(html);
      const postDate = extractDateFromHtml(html);
      preview.pubDate = postDate.date;
      preview.pubDateSource = postDate.source;
    }
  }

  return preview;
}

function extractRenderedPostDate(data = {}) {
  const timeWithDateTime = (data.times || []).find((item) => item.dateTime);
  if (timeWithDateTime?.dateTime) {
    const parsed = new Date(timeWithDateTime.dateTime);
    if (!Number.isNaN(parsed.getTime())) return { date: parsed, source: 'instagram-rendered-time-datetime' };
  }

  const fromMeta = parseDateText([data.ogDescription, data.ogTitle].filter(Boolean).join(' '));
  if (fromMeta) return { date: fromMeta, source: 'instagram-rendered-og-post-date-text' };

  const absoluteTime = (data.times || []).find((item) => parseDateText(item.text));
  const fromTimeText = parseDateText(absoluteTime?.text || '');
  if (fromTimeText) return { date: fromTimeText, source: 'instagram-rendered-time-text' };

  return null;
}

export async function fetchRenderedInstagramPreview(page, url) {
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const status = response?.status() || 0;
  const retryAfter = response?.headers()['retry-after'] || '';
  if (status >= 400 || !status) return { status, retryAfter, finalUrl: url, loginWall: false, description: '', pubDate: '' };
  await page.waitForTimeout(4500);

  const data = await page.evaluate(() => {
    const meta = (name) => document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute('content') || '';
    return {
      finalUrl: location.href,
      title: document.title || '',
      ogTitle: meta('og:title'),
      ogDescription: meta('og:description') || meta('description') || meta('twitter:description'),
      image: meta('og:image') || meta('twitter:image'),
      times: Array.from(document.querySelectorAll('time')).map((node) => ({
        dateTime: node.getAttribute('datetime') || '',
        text: node.textContent || '',
      })).slice(0, 24),
      bodyText: document.body?.innerText || '',
      hasLoginForm: Array.from(document.querySelectorAll('form input[type="password"]')).some(node => node.getClientRects().length > 0),
      blockingDialogText: Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]'))
        .filter(node => node.getClientRects().length > 0).map(node => node.innerText || '').join(' '),
    };
  });

  let finalUrl = data.finalUrl;
  let loginWall = instagramPageHasAccessWall(data);
  const metadataOnly = isInstagramOpenGraphHeaderOnly(data.ogDescription);
  let caption = metadataOnly ? '' : cleanText(data.ogDescription, 2200);
  let captionEvidence = caption ? 'preview-caption' : '';
  let postDate = metadataOnly ? null : extractRenderedPostDate(data);
  if (metadataOnly) {
    captionEvidence = CAPTION_METADATA_ONLY;
    const original = normalizeInstagramPublicPostUrl(url);
    if (!loginWall && original && normalizeInstagramPublicPostUrl(data.finalUrl) === original) {
      const visible = await readInstagramBoundVisibleCaption(page, url).catch(() => '');
      const document = await instagramDocumentSnapshot(page).catch(() => null);
      if (document) {
        finalUrl = document.finalUrl;
        loginWall = instagramPageHasAccessWall(document);
      }
      if (document && !loginWall && normalizeInstagramPublicPostUrl(document.finalUrl) === original) {
        const structured = readInstagramBoundStructuredCaption(document.html, url);
        caption = structured?.caption || visible;
        if (caption) captionEvidence = CAPTION_EXACT_ORIGINAL;
        const linkedDate = instagramAbsoluteDate(await readInstagramPostLinkedDate(page, url).catch(() => ''));
        if (linkedDate) postDate = { date: new Date(linkedDate), source: 'instagram-rendered-time-datetime' };
        else if (structured?.date) postDate = {
          date: new Date(structured.date), source: `instagram-public-html-${structured.dateField}`,
        };
      }
    }
  }
  return {
    status,
    retryAfter,
    finalUrl,
    loginWall,
    title: cleanText(data.ogTitle || data.title, 1200),
    description: caption,
    ...(captionEvidence ? { captionEvidence } : {}),
    image: cleanText(data.image, 1200),
    jsonLdText: '',
    bodyText: cleanText(data.bodyText, 2500),
    pubDate: postDate?.date?.toISOString() || '',
    pubDateSource: postDate?.source || '',
    timeTags: data.times,
  };
}

function candidateSignal(candidate) {
  const deal = candidate.sourceDeal || {};
  const preview = candidate.preview || {};
  if ([CAPTION_METADATA_ONLY, CAPTION_EXACT_ORIGINAL].includes(preview.captionEvidence)) return postSignal(candidate);
  return [
    candidate.title,
    candidate.snippet,
    preview.title,
    preview.description,
    preview.jsonLdText,
    preview.bodyText,
    deal.title,
    deal.description,
    deal.brand,
    deal.distance,
    trustedSourceDealExpirySignal(deal),
  ].map((part) => cleanText(part, 1800)).filter(Boolean).join(' ');
}

function trustedSourceDealExpirySignal(deal = {}) {
  const value = cleanText(deal.expires, 180);
  if (!value) return '';
  const provenance = normalizeAscii([
    deal.expiresSource,
    deal.expirySource,
    deal.evidence?.offerTiming?.source,
  ].filter(Boolean).join(' '));
  if (!provenance || /(?:review|fallback|synthetic|ttl|agent-run|relative-post-date)/i.test(provenance)) return '';
  return /(?:caption|ocr|content[- ]?date|original[- ]?post|manual)/i.test(provenance) ? value : '';
}

function postSignal(candidate, maxPartLength = 1800) {
  const preview = candidate.preview || {};
  const sourceDeal = candidate.sourceDeal || {};
  const sourceDate = trustedSourceDealPostDate(sourceDeal);
  const scoped = [CAPTION_METADATA_ONLY, CAPTION_EXACT_ORIGINAL].includes(preview.captionEvidence);
  const postKey = scoped ? canonicalInstagramPostKey(candidate.url) : '';
  const exactSource = postKey && postKey === canonicalInstagramPostKey(sourceDeal.url || sourceDeal.postUrl || sourceDeal.post_url);
  const structuredSource = /(?:apify instagram|meta instagram|instagram[-_ ]?graph)/i.test([
    sourceDeal.originSource,
    sourceDeal.source,
    sourceDeal.pubDateSource,
  ].filter(Boolean).join(' '));
  const structuredCaption = sourceDate && (!scoped || exactSource)
    ? [
      sourceDeal.caption,
      sourceDeal.postCaption,
      sourceDeal.rawCaption,
      ...(scoped ? [sourceDeal.metaGraphCaption] : []),
      sourceDeal.media?.caption,
      ...(structuredSource ? [sourceDeal.title, sourceDeal.description] : []),
    ]
    : [];
  const previewParts = scoped
    ? preview.captionEvidence === CAPTION_EXACT_ORIGINAL ? [preview.description] : []
    : [preview.title, preview.description, preview.jsonLdText, preview.bodyText];
  return [...previewParts, ...structuredCaption].map((part) => cleanText(part, maxPartLength))
    .filter(part => part && (!scoped || !isInstagramOpenGraphHeaderOnly(part))).join(' ');
}

function offerDateSignal(candidate) {
  const preview = candidate.preview || {};
  const deal = candidate.sourceDeal || {};
  if ([CAPTION_METADATA_ONLY, CAPTION_EXACT_ORIGINAL].includes(preview.captionEvidence)) {
    return cleanText(postSignal(candidate, 4000), 4000);
  }
  return [
    candidate.title,
    candidate.snippet,
    preview.title,
    preview.description,
    preview.jsonLdText,
    deal.title,
    deal.description,
    trustedSourceDealExpirySignal(deal),
  ].map((part) => cleanText(part, 1200)).filter(Boolean).join(' ');
}

function hasPattern(patterns, value) {
  const normalized = patterns === STRONG_DEAL_PATTERNS
    ? stripFreeFromClaims(normalizeAscii(value))
    : normalizeAscii(value);
  return patterns.some((pattern) => pattern.test(normalized));
}

function hasExplicitExpiryLanguage(value) {
  return hasPattern(EXPLICIT_EXPIRY_PATTERNS, value);
}

function stripFreeFromClaims(value = '') {
  return String(value || '')
    .replace(/\b(?:gluten|sugar|zucker|alcohol|alkohol|dairy|lactose|laktose|cruelty|fat|caffeine|koffein)[-\s]?free\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePubDate(candidate) {
  // Structured Graph/Apify timestamps are authoritative. A newer rendered
  // preview must not launder an old structured post into the fresh window.
  const sourceDate = trustedSourceDealPostDate(candidate.sourceDeal || {});
  if (sourceDate) {
    if (sourceDate.date.getTime() > Date.now() + MAX_FUTURE_CLOCK_SKEW_MS) return null;
    return sourceDate;
  }

  const previewRaw = candidate.preview?.sourcePublishedAt || candidate.preview?.pubDate || '';
  const previewSource = candidate.preview?.sourcePublishedAt
    ? candidate.preview?.sourcePublishedAtSource
    : candidate.preview?.pubDateSource;
  const previewDate = new Date(previewRaw);
  if (
    previewRaw
    && !Number.isNaN(previewDate.getTime())
    && isTrustedPostDateSource(previewSource)
    && previewDate.getTime() <= Date.now() + MAX_FUTURE_CLOCK_SKEW_MS
  ) {
    return { date: previewDate, source: cleanText(previewSource, 180) };
  }
  return null;
}

function ageDays(date) {
  return Math.max(0, Math.floor((Date.now() - date.getTime()) / DAY_MS));
}

function ageDaysExact(date) {
  return Math.max(0, (Date.now() - date.getTime()) / DAY_MS);
}

function localDayEnd(year, month, day) {
  return new Date(year, month - 1, day, 23, 59, 59, 999);
}

function endOfLocalDay(date) {
  return localDayEnd(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

function addLocalDays(date, days) {
  return localDayEnd(date.getFullYear(), date.getMonth() + 1, date.getDate() + days);
}

const EXPLICIT_OFFER_DATE_PATTERN = /(?:\b20\d{2}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?\b|\b\d{1,2}\.?\s+(?:j[aä]nner|januar|februar|m[aä]rz|maerz|april|mai|juni|juli|august|september|oktober|november|dezember|january|february|march|april|may|june|july|august|september|october|november|december)(?:\s+20\d{2})?\b)/i;

function dateAtEndFromIso(value) {
  const match = cleanText(value, 40).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return localDayEnd(Number(match[1]), Number(match[2]), Number(match[3]));
}

function resolvedExplicitOfferWindow(signal, now = new Date()) {
  const text = cleanText(signal, 4000);
  if (!EXPLICIT_OFFER_DATE_PATTERN.test(text)) return null;
  const activeWindow = extractActiveOfferWindow(text, { now, pubDate: now });
  const shape = parseExpiryShape(text, { now, contextText: text });
  const activeStartDate = activeWindow?.startDate
    ? dateAtEndFromIso(activeWindow.startDate.toISOString().slice(0, 10))
    : null;
  const activeEndDate = activeWindow?.endDate
    ? dateAtEndFromIso(activeWindow.endDate.toISOString().slice(0, 10))
    : null;
  const startDate = activeStartDate
    || dateAtEndFromIso(shape.validFrom || shape.validOn || '');
  const endDate = activeEndDate
    || dateAtEndFromIso(shape.validUntil || shape.validOn || '');
  if (!startDate && !endDate) return null;
  return {
    kind: activeWindow?.kind || shape.kind || '',
    evidence: activeWindow?.evidence || shape.raw || text,
    startDate,
    endDate,
  };
}

function explicitOfferEnd(signal, now = new Date()) {
  const window = resolvedExplicitOfferWindow(signal, now);
  if (!window?.endDate) return null;
  return {
    kind: window.kind,
    date: window.endDate,
    text: cleanText(window.evidence, 100),
  };
}

function explicitOfferWindow(signal, now = new Date()) {
  const window = resolvedExplicitOfferWindow(signal, now);
  const validFrom = window?.startDate?.toISOString().slice(0, 10) || '';
  const validUntil = window?.endDate?.toISOString() || '';
  return {
    kind: window?.kind || '',
    validFrom,
    validUntil,
    explicitEnd: window?.endDate ? explicitOfferEnd(signal, now) : null,
  };
}

function hasFutureExplicitOfferEnd(signal, now = new Date()) {
  const end = explicitOfferEnd(signal, now);
  return Boolean(end?.date && end.date.getTime() >= endOfLocalDay(now).getTime());
}

function hasRelativeTomorrowSignal(signal = '') {
  const text = normalizeAscii(signal);
  const recurringMorning = /\b(?:jeden|jeder|jedes|every)\s+morgen\b/.test(text)
    || /\b(?:morgens|mornings)\b/.test(text)
    || /\b(?:am|zum)\s+morgen\b/.test(text);
  return !recurringMorning && /\b(?:morgen|tomorrow)\b/.test(text);
}

function relativeOfferWindowEnd(signal, pubDate = new Date()) {
  const text = normalizeAscii(signal);
  if (!text) return null;

  if (/\b(?:nur heute|heute gratis|today only|free today)\b/.test(text)) {
    return endOfLocalDay(pubDate);
  }

  if (/\b(?:bis morgen|nur morgen|tomorrow only|only tomorrow)\b/.test(text)) {
    return addLocalDays(pubDate, 1);
  }

  const weekdayMatch = hasRecurringWeekdaySchedule(text)
    ? null
    : text.match(/\b(?:bis|until)\s+(montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/);
  if (weekdayMatch) {
    const weekdayMap = {
      sonntag: 0,
      sunday: 0,
      montag: 1,
      monday: 1,
      dienstag: 2,
      tuesday: 2,
      mittwoch: 3,
      wednesday: 3,
      donnerstag: 4,
      thursday: 4,
      freitag: 5,
      friday: 5,
      samstag: 6,
      saturday: 6,
    };
    const target = weekdayMap[weekdayMatch[1]];
    const current = pubDate.getDay();
    const daysUntilTarget = (target - current + 7) % 7;
    return addLocalDays(pubDate, daysUntilTarget);
  }

  if (/\b(?:dieses wochenende|this weekend|weekend)\b/.test(text)) {
    const daysUntilSunday = (7 - pubDate.getDay()) % 7;
    return addLocalDays(pubDate, daysUntilSunday);
  }

  return null;
}

function hasExpiredRelativeOfferDate(signal, pubDate) {
  if (!pubDate) return false;
  const windowEnd = relativeOfferWindowEnd(signal, pubDate);
  return Boolean(windowEnd && windowEnd.getTime() < Date.now());
}

function freshnessRejectionReason(candidate, dateSignal = offerDateSignal(candidate)) {
  const pubDate = parsePubDate(candidate);
  if (!pubDate?.date) return 'kein echtes Instagram-Postdatum';
  const ageHours = Math.max(0, (Date.now() - pubDate.date.getTime()) / HOUR_MS);
  const maxAgeDays = Math.min(CONFIG.maxAgeDays, ABSOLUTE_MAX_POST_AGE_DAYS);
  if (ageHours > maxAgeDays * 24) return `Instagram-Post aelter als ${maxAgeDays} Tage`;
  return '';
}

function inferType(signal) {
  const text = stripFreeFromClaims(normalizeAscii(signal));
  if (/\b1\s*\+\s*1\b|\b2\s*(?:fuer|fur)\s*1\b|\bbogo\b/.test(text)
      || /\b(?:zweite(?:r|s|n)?|second)\s+\w+[^.!?]{0,45}\b(?:gratis|kostenlos|free|on\s+us|aufs\s+haus)\b/.test(text)) return 'bogo';
  if (/\bgratis\b|\bkostenlos\w*\b|\b0\s*(?:euro|eur)\b|\bon\s+us\b|\baufs\s+haus\b/.test(text)
      || CONCRETE_FREE_PATTERN.test(text)) return 'gratis';
  if (/\bgutschein|coupon|voucher\b/.test(text)) return 'gutschein';
  return 'rabatt';
}

function inferBrand(candidate, signal) {
  const dealBrand = cleanText(candidate.sourceDeal?.brand, 80);
  if (dealBrand && !/^instagram$/i.test(dealBrand) && !isWeakBrand(dealBrand)) return dealBrand;

  const sourceAccount = cleanText(candidate.sourceAccount || candidate.sourceDeal?.profileAccount || '', 80).toLowerCase();
  const handleMatches = [...signal.matchAll(/@([a-z0-9._]{2,40})/gi)]
    .map((match) => match[1])
    .filter((handle) => handle.toLowerCase() !== sourceAccount)
    .filter((handle) => !hasPattern(BLOCKED_SOURCE_PATTERNS, handle))
    .filter((handle) => !hasPattern(DISCOVERY_ACCOUNT_PATTERNS, handle));
  if (handleMatches.length > 0) return handleMatches[0];

  const title = cleanText(candidate.preview?.title || candidate.title, 160);
  const onInstagram = title.match(/^(.{2,70}?)\s+(?:on|auf)\s+instagram\b/i);
  if (
    onInstagram
    && !isWeakBrand(onInstagram[1])
    && !hasPattern(DISCOVERY_ACCOUNT_PATTERNS, onInstagram[1])
  ) {
    return cleanText(onInstagram[1].replace(/^@/, ''), 80);
  }

  const sourceTitle = cleanText(candidate.sourceDeal?.title || '', 180);
  const sourceOfferBrand = sourceTitle.match(/:\s*([A-Za-z][A-Za-z0-9 .'&-]{2,45})\s+(?:angebot|deal|aktion|gratis|menu|menue)\b/i)?.[1];
  if (sourceOfferBrand && !isWeakBrand(sourceOfferBrand)) return cleanText(sourceOfferBrand, 80);

  const quoted = signal.match(/^(.{2,45}?):\s/);
  if (quoted && !isWeakBrand(quoted[1])) return cleanText(quoted[1], 80);
  return 'Instagram Deal Wien';
}

function isWeakBrand(value) {
  const text = normalizeAscii(value);
  if (!text || /^instagram\b/.test(text) || text === 'wien' || text === 'vienna') return true;
  if (/^\d/.test(text)) return true;
  if (/(?:strasse|str\.?|gasse|platz|weg|ring|allee|markt|graben)/.test(text) && /\d/.test(text)) return true;
  if (/\b1(?:0[1-9]0|1[0-9]0|2[0-3]0)\b/.test(text)) return true;
  return false;
}

function hasSpecificBrand(candidate, signal) {
  return !isWeakBrand(inferBrand(candidate, signal));
}

function buildOfferTitle(brand, type, signal, candidate = null) {
  const sourceTitleCandidates = [
    candidate?.sourceDeal?.description,
    candidate?.sourceDeal?.title,
  ];
  for (const sourceCandidate of sourceTitleCandidates) {
    const sourceTitle = cleanText(String(sourceCandidate || '').split(/\s+[–-]\s+/)[0], 110);
    if (sourceTitle && hasPattern(STRONG_DEAL_PATTERNS, sourceTitle) && !isWeakTitleText(sourceTitle)) {
      return sourceTitle;
    }
  }

  const text = cleanText(signal, 260);
  const firstSentence = text.split(/[.!?]\s/).find((part) => part.length >= 16 && part.length <= 110);
  if (firstSentence && !/^instagram$/i.test(firstSentence) && !isWeakTitleText(firstSentence)) {
    return cleanText(firstSentence, 100);
  }

  if (type === 'gratis') return `${brand}: Gratis-Aktion in Wien`;
  if (type === 'bogo') return `${brand}: 1+1 Deal in Wien`;
  if (type === 'gutschein') return `${brand}: Gutschein-Aktion in Wien`;
  return `${brand}: Instagram-Deal in Wien`;
}

function isWeakTitleText(value) {
  const text = normalizeAscii(value);
  if (text.includes('|')) return true;
  if (/\b1(?:0[1-9]0|1[0-9]0|2[0-3]0)\b/.test(text) && /(?:strasse|str\.?|gasse|platz|weg|ring|allee)/.test(text)) return true;
  return false;
}

function extractExpiryText(signal, pubDate = null) {
  const text = cleanText(signal, 1000);
  const activeWindow = extractActiveOfferWindow(text, { pubDate });
  if (activeWindow?.endDate) return activeWindow.endDate.toISOString();
  const relativeEnd = pubDate ? relativeOfferWindowEnd(text, pubDate) : null;
  if (relativeEnd) return relativeEnd.toISOString();

  const matches = [
    text.match(/\b(?:bis|gueltig bis|valid until)\s+([0-3]?\d[./-][01]?\d(?:[./-]\d{2,4})?)/i)?.[0],
    text.match(/\b(?:nur heute|heute|dieses wochenende|this weekend|today only)\b/i)?.[0],
    hasRelativeTomorrowSignal(text) ? text.match(/\b(?:bis\s+morgen|nur\s+morgen|morgen|tomorrow)\b/i)?.[0] : '',
    text.match(/\b(?:bis sonntag|bis freitag|bis samstag)\b/i)?.[0],
  ].filter(Boolean);
  return cleanText(matches[0] || '', 80);
}

function offerTimingEvidence(timing) {
  return {
    kind: timing.offerWindow?.kind || (timing.recurring ? 'recurring' : ''),
    matchedText: cleanText(timing.offerWindow?.evidence || '', 180),
    validFrom: timing.offerWindow?.startDate?.toISOString() || '',
    validUntil: timing.offerWindow?.endDate?.toISOString() || '',
    recurring: Boolean(timing.recurring),
    activeOfferMaxAgeDays: timing.activeOfferMaxAgeDays,
  };
}

function resolveAcceptedViennaEvidence(candidate) {
  // Only evidence forms understood by the downstream validator may certify
  // Vienna. A legacy `distance: Wien` on an existing/community deal is a
  // label, not proof that the Instagram offer itself applies in Vienna.
  return resolveViennaEvidence(candidate);
}

function isSelfSyndicatedPost(candidate, signal) {
  const sourceDeal = candidate.sourceDeal || {};
  const identities = [
    sourceDeal.brand,
    sourceDeal.ownerUsername,
    sourceDeal.instagramHandle,
    sourceDeal.username,
    candidate.accountHint,
  ].map((value) => cleanText(value, 120)).filter(Boolean);
  return identities.some((value) => SELF_SYNDICATED_IDENTITY_PATTERN.test(value))
    || hasPattern(SELF_SYNDICATED_PATTERNS, signal);
}

function buildQualityScore(candidate, signal) {
  const reasons = [];
  let score = 0;

  const primarySignal = postSignal(candidate) || signal;
  const pubDate = parsePubDate(candidate);
  const dateSignal = offerDateSignal(candidate) || primarySignal;
  const offerTiming = evaluateInstagramOfferTiming({
    signal: dateSignal,
    pubDate: pubDate?.date,
    maxAgeDays: CONFIG.maxAgeDays,
    activeOfferMaxAgeDays: CONFIG.activeOfferMaxAgeDays,
    futureSkewMinutes: CONFIG.publicationFutureSkewMinutes,
  });
  const sourceDeal = candidate.sourceDeal || {};
  const viennaEvidence = resolveAcceptedViennaEvidence(candidate, primarySignal);
  const hasVienna = Boolean(viennaEvidence);
  const hasDeal = hasPattern(STRONG_DEAL_PATTERNS, primarySignal);
  const hasFoodDrink = hasPattern(FOOD_DRINK_PATTERNS, primarySignal);
  const hasCurrent = hasPattern(CURRENT_PATTERNS, primarySignal);
  const hasPreview = Boolean(candidate.preview?.description || candidate.preview?.title);

  if (hasVienna) {
    score += 22;
    reasons.push(`vienna-${viennaEvidence.source}`);
  }
  if (hasDeal) {
    score += 28;
    reasons.push('deal-signal');
  }
  if (hasFoodDrink) {
    score += 12;
    reasons.push('food-drink');
  }
  if (hasCurrent) {
    score += 10;
    reasons.push('current-language');
  }
  if (hasPreview) {
    score += 6;
    reasons.push('public-preview');
  }
  if (sourceDeal.brand || sourceDeal.title) {
    score += 8;
    reasons.push('existing-source-context');
  }
  if (/watchlist|instagram|firecrawl/i.test(candidate.source)) {
    score += 4;
    reasons.push('known-source');
  }

  if (pubDate?.date) {
    const age = ageDaysExact(pubDate.date);
    if (age <= 1) score += 14;
    else if (age <= 3) score += 11;
    else if (age <= 7) score += 8;
    else if (age <= CONFIG.maxAgeDays) score += 4;
    else if (offerTiming.eligibleByAge) {
      score += 4;
      reasons.push(offerTiming.recurring ? 'active-recurring-offer' : 'active-explicit-offer');
    } else score -= 18;
    reasons.push(`age-${ageDays(pubDate.date)}d`);
  } else {
    score -= 28;
    reasons.push('unknown-date');
  }

  if (hasPattern(BLOCKED_SOURCE_PATTERNS, signal)) {
    score -= 60;
    reasons.push('blocked-source');
  }
  if (isSelfSyndicatedPost(candidate, primarySignal)) {
    score -= 100;
    reasons.push('self-syndicated-post');
  }
  if (hasPattern(FALSE_POSITIVE_PATTERNS, primarySignal)) {
    score -= 28;
    reasons.push('false-positive-language');
  }
  if (hasExplicitExpiryLanguage(primarySignal)) {
    score -= 20;
    reasons.push('expired-language');
  }
  if (offerTiming.explicitExpired) {
    score -= 45;
    reasons.push('past-offer-date');
  }
  if (offerTiming.yesterdayOnly) {
    score -= 45;
    reasons.push('yesterday-only-offer');
  }
  if (offerTiming.futurePublication) {
    score -= 60;
    reasons.push('future-publication-date');
  }
  if (hasExpiredRelativeOfferDate(dateSignal, pubDate?.date)) {
    score -= 45;
    reasons.push('expired-relative-date');
  }
  if (candidate.preview?.loginWall) {
    score -= 3;
    reasons.push('preview-login-wall');
  }

  return { score: Math.max(0, Math.min(100, score)), reasons };
}

function getRejectionReason(candidate, signal, score) {
  const primarySignal = postSignal(candidate) || signal;
  if (candidateAccountUsernames(candidate).some(username => isVorteilsclubDeal({ username }))) return VORTEILSCLUB_REJECTION;
  if (candidate.preview?.captionEvidence === CAPTION_METADATA_ONLY && !postSignal(candidate)) {
    return 'Originalbeschreibung des Instagram-Posts nicht lesbar';
  }
  if (isSelfSyndicatedPost(candidate, primarySignal)) return 'selbst syndizierter FreeFinder-Post';
  const policy = discoveryRejection(primarySignal);
  if (policy) return policy;
  if (!signal) return 'kein Textsignal zum Post';
  if (hasPattern(BLOCKED_SOURCE_PATTERNS, signal)) return 'NeoTaste blockiert';
  const pubDate = parsePubDate(candidate);
  if (!pubDate?.date) return 'kein echtes Instagram-Postdatum';
  const dateSignal = offerDateSignal(candidate) || primarySignal;
  const offerTiming = evaluateInstagramOfferTiming({
    signal: dateSignal,
    pubDate: pubDate.date,
    maxAgeDays: CONFIG.maxAgeDays,
    activeOfferMaxAgeDays: CONFIG.activeOfferMaxAgeDays,
    futureSkewMinutes: CONFIG.publicationFutureSkewMinutes,
  });
  if (offerTiming.futurePublication) return 'Instagram-Postdatum liegt unplausibel in der Zukunft';
  if (offerTiming.explicitExpired) return 'explizites Aktionsende liegt in der Vergangenheit';
  if (offerTiming.yesterdayOnly) return 'Aktion galt ausdruecklich nur gestern';
  if (hasExpiredRelativeOfferDate(dateSignal, pubDate.date)) return 'relative Kurz-Aktion ist abgelaufen';
  if (!offerTiming.eligibleByAge) {
    if (offerTiming.ageDays > CONFIG.activeOfferMaxAgeDays) {
      return `Instagram-Post aelter als ${CONFIG.activeOfferMaxAgeDays} Tage`;
    }
    return `Instagram-Post aelter als ${CONFIG.maxAgeDays} Tage ohne belegte laufende Aktion`;
  }
  if (!resolveAcceptedViennaEvidence(candidate, primarySignal)) return 'kein eindeutiges Wien-Signal im Post oder verifiziertem Account-Kontext';
  if (!hasPattern(STRONG_DEAL_PATTERNS, primarySignal)) return 'kein starkes Gratis-/Deal-Signal im Instagram-Post';
  if (!hasSpecificBrand(candidate, signal)) return 'keine belastbare Marke/Quelle';
  if (hasPattern(FALSE_POSITIVE_PATTERNS, primarySignal)) return 'Gewinnspiel/Versand/Guide/sonstiges False-Positive-Signal';
  if (hasExplicitExpiryLanguage(primarySignal)) return 'explizit abgelaufen oder vorbei';
  if (score < CONFIG.minScore) return `Score zu niedrig (${score})`;
  return '';
}

function buildHeuristicDeal(candidate) {
  const signal = candidateSignal(candidate);
  const { score, reasons } = buildQualityScore(candidate, signal);
  candidate.score = score;
  candidate.reasons = reasons;
  candidate.rejectionReason = getRejectionReason(candidate, signal, score);
  if (candidate.rejectionReason) return null;

  const type = inferType(signal);
  const entities = resolveCandidateEntities(candidate, signal);
  const resolvedMerchantBrand = entities.scoutUsername && entities.merchantUsername
    ? instagramUsernameDisplayName(entities.merchantUsername)
    : '';
  const brand = resolvedMerchantBrand || inferBrand(candidate, signal);
  const category = normalizeCategoryForScraper('', [brand, signal]);
  const pubDate = parsePubDate(candidate);
  if (!pubDate?.date) {
    candidate.rejectionReason = 'kein echtes Instagram-Postdatum';
    return null;
  }
  const title = buildOfferTitle(brand, type, signal, candidate);
  const dateSignal = offerDateSignal(candidate) || signal;
  const offerTiming = evaluateInstagramOfferTiming({
    signal: dateSignal,
    pubDate: pubDate.date,
    maxAgeDays: CONFIG.maxAgeDays,
    activeOfferMaxAgeDays: CONFIG.activeOfferMaxAgeDays,
    futureSkewMinutes: CONFIG.publicationFutureSkewMinutes,
  });
  const expires = extractExpiryText(dateSignal, pubDate.date);
  const primarySignal = postSignal(candidate) || signal;
  const timingEvidence = offerTimingEvidence(offerTiming);
  const viennaEvidence = resolveAcceptedViennaEvidence(candidate, primarySignal);

  const rawDeal = {
    id: `instagram-ai-${stableHash(`${candidate.url}|${title}`)}`,
    brand,
    logo: 'IG',
    title,
    description: cleanText(`${unicodeSafeTruncate(primarySignal, 360)} Quelle: Instagram/Public Search.`, 520),
    type,
    category,
    source: 'Instagram AI Agent',
    originSource: 'instagram-ai-agent',
    url: candidate.url,
    expires,
    expiryKind: timingEvidence.kind,
    expiryDisplayText: timingEvidence.matchedText,
    validFrom: timingEvidence.validFrom.slice(0, 10),
    validUntil: timingEvidence.validUntil.slice(0, 10),
    expirySource: timingEvidence.kind ? 'content-date' : (expires ? 'relative-post-date' : ''),
    expiresSource: timingEvidence.kind ? 'content-date' : (expires ? 'relative-post-date' : ''),
    dateConfidence: timingEvidence.kind ? 'high' : '',
    distance: viennaEvidence?.location || viennaEvidence?.value || 'Wien',
    city: 'Wien',
    viennaVerified: Boolean(viennaEvidence),
    viennaEvidence,
    ownerUsername: entities.ownerUsername,
    sourceAccountType: entities.ownerRole,
    scoutUsername: entities.scoutUsername,
    merchantUsername: entities.merchantUsername,
    hot: type === 'gratis' || type === 'bogo',
    isNew: true,
    priority: score >= 78 ? 5 : 4,
    votes: score >= 78 ? 3 : 2,
    qualityScore: score,
    pubDate: pubDate.date.toISOString(),
    sourcePublishedAt: pubDate.date.toISOString(),
    sourcePublishedAtSource: pubDate.source,
    pubDateSource: pubDate.source,
    evidence: {
      heuristicReasons: reasons,
      source: candidate.source,
      query: candidate.query,
      previewStatus: candidate.preview?.status || null,
      previewLoginWall: Boolean(candidate.preview?.loginWall),
      postDateSource: pubDate.source,
      viennaEvidence,
      offerDateSignal: cleanText(dateSignal, 4000),
      offerTiming: timingEvidence,
      entityResolution: entities,
      textSample: cleanText(signal, 500),
    },
    confidence: Math.min(0.97, Math.max(0.45, score / 100)),
    reviewTier: score >= 78 ? 'high' : 'review',
  };

  const normalized = normalizeDealRecord(rawDeal);
  const discovered = advanceDealLifecycle(normalized, 'discovered', { at: candidate.discoveredAt });
  const deal = advanceDealLifecycle(discovered, 'extracted');
  if (isExpiredDealRecord(deal) || isFalsePositiveFreeDeal(deal)) {
    candidate.rejectionReason = 'Normalisierung/Validity-Filter blockiert Deal';
    return null;
  }
  return deal;
}

// The same post may have a different suggested title on every run. Compare
// only exact public shortcodes. Reuse an existing legacy ID only if it can
// be reconstructed from the old URL and title. Never inherit Slack data,
// decisions, evidence, dates or photos. All current validators still run.
export function identifyInstagramCandidates(rows, previous, moderation) {
  const prior = new Map(), duplicates = new Set();
  const postKey = url => canonicalInstagramPostKey(normalizeInstagramPublicPostUrl(url));
  for (const old of Array.isArray(previous) ? previous : []) {
    const key = postKey(old?.url);
    if (!key || old.originSource !== 'instagram-ai-agent') continue;
    if (prior.has(key)) duplicates.add(key);
    prior.set(key, old);
  }
  const normalized = [], removed = [];
  let recognized = 0;
  for (const row of rows) {
    const key = postKey(row.url);
    if (!key || row.originSource !== 'instagram-ai-agent') { normalized.push(row); continue; }
    const canonical = 'instagram-ai-' + stableHash(key);
    const old = prior.get(key);
    if (old) recognized++;
    const seed = old?.instagramIdSeed || old;
    const verifiedLegacy = old && !duplicates.has(key) && old.id !== canonical
      && typeof seed.title === 'string' && seed.title.length > 0 && seed.title.length <= 512
      && postKey(seed.url) === key && old.id === 'instagram-ai-' + stableHash(seed.url+'|'+seed.title);
    const next = { ...row, id:verifiedLegacy ? old.id : canonical };
    if (verifiedLegacy) next.instagramIdSeed = { url:seed.url, title:seed.title };
    // Check the former title-derived ID as well as today's and the stable
    // post ID. A new permalink shape cannot bypass URL moderation either.
    const options = [row, {...row, id:canonical}];
    if (old) options.push({...row,id:old.id,url:old.url});
    const code = key.slice('instagram:'.length);
    for (const kind of ['p','reel','tv']) options.push({...next,url:'https://www.instagram.com/'+kind+'/'+code+'/'});
    const blocked = filterModeratedDeals(options, moderation).removed[0];
    if (blocked) removed.push(blocked);
    else normalized.push(next);
  }
  const filtered = filterModeratedDeals(normalized,moderation);
  return {deals:filtered.deals,removed:[...removed,...filtered.removed],recognized};
}

function dedupeDeals(deals) {
  const byKey = new Map();
  for (const deal of deals) {
    const key = canonicalPostKey(deal.url) || `${normalizeAscii(deal.brand)}|${normalizeAscii(deal.title)}`;
    const existing = byKey.get(key);
    if (!existing || (deal.qualityScore || 0) > (existing.qualityScore || 0)) {
      byKey.set(key, deal);
    }
  }
  return [...byKey.values()]
    .sort((left, right) => (right.qualityScore || 0) - (left.qualityScore || 0));
}

function filterDealsRejectedByCandidates(deals, candidates) {
  const rejectedKeys = new Set(candidates
    .filter((candidate) => candidate.rejectionReason)
    .map((candidate) => candidate.key || canonicalPostKey(candidate.url))
    .filter(Boolean));
  return deals.filter((deal) => !rejectedKeys.has(canonicalPostKey(deal.url)));
}

function buildAiPrompt(candidates, originalCaptions) {
  return candidates.map((candidate, index) => {
    const pubDate = parsePubDate(candidate)?.date || null;
    return {
      index,
      url: candidate.url,
      heuristicScore: candidate.score,
      heuristicRejection: cleanText(candidate.rejectionReason, 220),
      evidence: originalCaptions?.get(candidate) ?? cleanText(candidateSignal(candidate), 1800),
      pubDate: pubDate?.toISOString() || '',
      postAgeDays: pubDate ? Number(ageDaysExact(pubDate).toFixed(2)) : null,
      maxPostAgeDays: Math.min(CONFIG.maxAgeDays, ABSOLUTE_MAX_POST_AGE_DAYS),
    };
  });
}

function isContradictedAiFreshnessRejection(candidate, reason) {
  const text = normalizeAscii(reason);
  const claimsPostIsOld = /(?:\bpost(?: date)?\b.{0,90}\b(?:older than|more than|over)\s+(?:7|seven)\s+days\b|\b(?:older than|more than|over)\s+(?:7|seven)\s+days\b.{0,50}\bpost\b|\bpost\b.{0,45}\btoo old\b|\b(?:post|beitrag)\b.{0,70}\b(?:aelter als|alter als)\s*7\s*tage\b)/i.test(text);
  if (!claimsPostIsOld) return false;

  const pubDate = parsePubDate(candidate);
  if (!pubDate?.date) return false;
  const dateSignal = offerDateSignal(candidate) || postSignal(candidate) || candidateSignal(candidate);
  const timing = evaluateInstagramOfferTiming({
    signal: dateSignal,
    pubDate: pubDate.date,
    maxAgeDays: CONFIG.maxAgeDays,
    activeOfferMaxAgeDays: CONFIG.activeOfferMaxAgeDays,
    futureSkewMinutes: CONFIG.publicationFutureSkewMinutes,
  });
  return Boolean(
    timing.eligibleByAge
    && !timing.futurePublication
    && !timing.explicitExpired
    && !timing.yesterdayOnly
    && !hasExpiredRelativeOfferDate(dateSignal, pubDate.date)
  );
}

function isAiReviewableCandidate(candidate) {
  if (Number(candidate?.score || 0) < Math.max(40, CONFIG.minScore - 20)) return false;
  const rejection = cleanText(candidate?.rejectionReason, 240);
  if (!rejection) return true;
  return /^(?:keine belastbare Marke\/Quelle|Score zu niedrig \(\d+\))$/i.test(rejection);
}

function coerceAiType(value) {
  const text = stripFreeFromClaims(normalizeAscii(value));
  if (text.includes('gratis') || text.includes('free')) return 'gratis';
  if (text.includes('bogo') || text.includes('1+1')) return 'bogo';
  if (text.includes('gutschein') || text.includes('coupon') || text.includes('voucher')) return 'gutschein';
  return 'rabatt';
}

function mergeAiDeal(candidate, aiRow) {
  const signal = candidateSignal(candidate);
  const primarySignal = postSignal(candidate) || signal;
  const confidence = Math.max(0, Math.min(1, Number(aiRow.confidence) || 0));
  if (!aiRow.accept || confidence < 0.58) {
    const reason = cleanText(aiRow.reason, 180);
    if (!aiRow.accept && isContradictedAiFreshnessRejection(candidate, reason)) {
      candidate.aiFreshnessVetoIgnored = true;
      candidate.aiFreshnessVetoReason = reason;
      return null;
    }
    candidate.rejectionReason = `LLM hat Kandidat abgelehnt${reason ? `: ${reason}` : ''}`;
    candidate.llmRejected = true;
    return null;
  }
  if (hasPattern(BLOCKED_SOURCE_PATTERNS, signal)) {
    candidate.rejectionReason = 'NeoTaste blockiert';
    return null;
  }

  const aiValidatedScore = Math.max(candidate.score, Math.round(confidence * 100));
  const hardRejection = getRejectionReason(candidate, signal, aiValidatedScore);
  const suggestedBrand = cleanText(aiRow.brand, 80);
  const aiResolvedSoftBrand = /^keine belastbare Marke\/Quelle$/i.test(hardRejection)
    && suggestedBrand
    && !isWeakBrand(suggestedBrand);
  if (hardRejection && !aiResolvedSoftBrand) {
    candidate.rejectionReason = hardRejection;
    return null;
  }

  const type = coerceAiType(aiRow.type || inferType(signal));
  const entities = resolveCandidateEntities(candidate, signal);
  const resolvedMerchantBrand = entities.scoutUsername && entities.merchantUsername
    ? instagramUsernameDisplayName(entities.merchantUsername)
    : '';
  const brand = resolvedMerchantBrand || suggestedBrand || inferBrand(candidate, signal);
  const category = normalizeCategoryForScraper(aiRow.category || '', [brand, aiRow.title, aiRow.description, primarySignal]);
  const pubDate = parsePubDate(candidate);
  if (!pubDate?.date) {
    candidate.rejectionReason = 'kein echtes Instagram-Postdatum';
    return null;
  }
  const dateSignal = offerDateSignal(candidate) || primarySignal;
  const offerTiming = evaluateInstagramOfferTiming({
    signal: dateSignal,
    pubDate: pubDate.date,
    maxAgeDays: CONFIG.maxAgeDays,
    activeOfferMaxAgeDays: CONFIG.activeOfferMaxAgeDays,
    futureSkewMinutes: CONFIG.publicationFutureSkewMinutes,
  });
  if (offerTiming.futurePublication) {
    candidate.rejectionReason = 'Instagram-Postdatum liegt unplausibel in der Zukunft';
    return null;
  }
  if (offerTiming.explicitExpired) {
    candidate.rejectionReason = 'explizites Aktionsende liegt in der Vergangenheit';
    return null;
  }
  if (offerTiming.yesterdayOnly) {
    candidate.rejectionReason = 'Aktion galt ausdruecklich nur gestern';
    return null;
  }
  if (hasExpiredRelativeOfferDate(dateSignal, pubDate.date)) {
    candidate.rejectionReason = 'relative Kurz-Aktion ist abgelaufen';
    return null;
  }
  if (!offerTiming.eligibleByAge) {
    candidate.rejectionReason = offerTiming.ageDays > CONFIG.activeOfferMaxAgeDays
      ? `Instagram-Post aelter als ${CONFIG.activeOfferMaxAgeDays} Tage`
      : `Instagram-Post aelter als ${CONFIG.maxAgeDays} Tage ohne belegte laufende Aktion`;
    return null;
  }
  const score = Math.max(candidate.score, Math.round(confidence * 100));
  const timingEvidence = offerTimingEvidence(offerTiming);
  const viennaEvidence = resolveAcceptedViennaEvidence(candidate, primarySignal);
  const rawDeal = {
    id: `instagram-ai-${stableHash(`${candidate.url}|${aiRow.title || brand}`)}`,
    brand,
    logo: 'IG',
    title: cleanText(aiRow.title, 110) || buildOfferTitle(brand, type, signal, candidate),
    description: cleanText(aiRow.description, 12000) || cleanText(signal, 12000),
    type,
    category,
    source: 'Instagram AI Agent',
    originSource: 'instagram-ai-agent',
    url: candidate.url,
    expires: cleanText(aiRow.expires, 90) || extractExpiryText(dateSignal || signal, pubDate?.date || null),
    expiryKind: timingEvidence.kind,
    expiryDisplayText: timingEvidence.matchedText,
    validFrom: timingEvidence.validFrom.slice(0, 10),
    validUntil: timingEvidence.validUntil.slice(0, 10),
    expirySource: timingEvidence.kind ? 'content-date' : '',
    expiresSource: timingEvidence.kind ? 'content-date' : '',
    dateConfidence: timingEvidence.kind ? 'high' : '',
    distance: viennaEvidence?.location || viennaEvidence?.value || 'Wien',
    city: 'Wien',
    viennaVerified: Boolean(viennaEvidence),
    viennaEvidence,
    ownerUsername: entities.ownerUsername,
    sourceAccountType: entities.ownerRole,
    scoutUsername: entities.scoutUsername,
    merchantUsername: entities.merchantUsername,
    hot: type === 'gratis' || type === 'bogo',
    isNew: true,
    priority: score >= 80 ? 5 : 4,
    votes: score >= 80 ? 3 : 2,
    qualityScore: score,
    pubDate: pubDate.date.toISOString(),
    sourcePublishedAt: pubDate.date.toISOString(),
    sourcePublishedAtSource: pubDate.source,
    pubDateSource: pubDate.source,
    evidence: {
      heuristicScore: candidate.score,
      heuristicReasons: candidate.reasons,
      aiReason: cleanText(aiRow.reason, 220),
      aiRescuedSoftRejection: cleanText(candidate.rejectionReason, 220),
      source: candidate.source,
      query: candidate.query,
      previewStatus: candidate.preview?.status || null,
      previewLoginWall: Boolean(candidate.preview?.loginWall),
      postDateSource: pubDate.source,
      viennaEvidence,
      offerDateSignal: cleanText(dateSignal, 4000),
      offerTiming: timingEvidence,
      entityResolution: entities,
      textSample: cleanText(signal, 500),
    },
    confidence,
    reviewTier: confidence >= 0.82 ? 'high' : 'review',
  };

  const normalized = normalizeDealRecord(rawDeal);
  const discovered = advanceDealLifecycle(normalized, 'discovered', { at: candidate.discoveredAt });
  const deal = advanceDealLifecycle(discovered, 'extracted');
  if (isExpiredDealRecord(deal) || isFalsePositiveFreeDeal(deal)) {
    candidate.rejectionReason = 'Normalisierung/Validity-Filter blockiert LLM-Deal';
    return null;
  }
  candidate.rejectionReason = '';
  return deal;
}

export async function classifyWithOpenAi(candidates, options = {}) {
  // Full redemption descriptions for 32 posts cannot reliably fit one bounded
  // completion. Keep the deadline and funding cap, not a larger unbounded call.
  const batchSize = 4;
  if (candidates.length <= batchSize) return classifyAiBatch(candidates, options);
  const result = { deals: [], errors: [], usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 }, health: { status: 'ok' } };
  for (let offset = 0; offset < candidates.length; offset += batchSize) {
    const batch = await classifyAiBatch(candidates.slice(offset, offset + batchSize), options);
    result.deals.push(...batch.deals);
    result.errors.push(...batch.errors);
    for (const key of Object.keys(result.usage)) result.usage[key] += batch.usage[key] || 0;
    if (!batch.errors.length && batch.health) result.health = {
      ...batch.health, completedCandidates: Math.min(offset + batchSize, candidates.length), deferredCandidates: 0,
    };
    if (batch.errors.length) {
      result.health = { ...batch.health, completedCandidates: offset, deferredCandidates: candidates.length - offset };
      break;
    }
  }
  return result;
}

async function classifyAiBatch(candidates, options = {}) {
  let submitted=false,rows;
  const result=await classifyAiRequest(candidates,options,{
    submit() {options.beforeBatch?.(candidates);submitted=true;},
    parsed(value) {rows=value;},
  });
  if(submitted)options.afterBatch?.(candidates,result,rows);
  return result;
}

async function classifyAiRequest(candidates, options,receipt) {
  const emptyUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  if (candidates.length === 0) return { deals: [], errors: [], usage: emptyUsage };
  if (!(options.enabled ?? CONFIG.aiEnabled)) return { deals: [], errors: ['LLM deaktiviert'], usage: emptyUsage };
  const apiKey = options.apiKey || process.env.OPENAI_API_KEY;
  if (!apiKey) return { deals: [], errors: ['OPENAI_API_KEY fehlt'], usage: emptyUsage };

  const payload = buildAiPrompt(candidates, options.originalCaptions);
  const viennaDateParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Vienna',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  const currentDateVienna = `${viennaDateParts.year}-${viennaDateParts.month}-${viennaDateParts.day}`;
  const body = {
    model: CONFIG.model,
    max_tokens: 4096,
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'instagram_deal_classification',
        strict: true,
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            deals: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  index: { type: 'integer' },
                  accept: { type: 'boolean' },
                  confidence: { type: 'number' },
                  brand: { type: 'string' },
                  title: { type: 'string' },
                  description: { type: 'string' },
                  type: { type: 'string', enum: ['gratis', 'bogo', 'gutschein', 'rabatt'] },
                  category: { type: 'string' },
                  expires: { type: 'string' },
                  reason: { type: 'string' },
                },
                required: ['index', 'accept', 'confidence', 'brand', 'title', 'description', 'type', 'category', 'expires', 'reason'],
              },
            },
          },
          required: ['deals'],
        },
      },
    },
    messages: [
      {
        role: 'system',
        content: [
          'You classify public Instagram/search snippets for FreeFinder Wien.',
          'Return exactly one decision per candidate, including each rejected candidate, using its original index once.',
          `The current calendar date in Vienna is ${currentDateVienna}.`,
          'Accept only concrete current deals in Vienna: free items, 1+1/BOGO, food/drink promos, vouchers, opening offers, or similar.',
          'Reject every post older than 7 days, even when it describes an active or recurring offer. A future offer start is allowed only when the post itself is fresh.',
          'The supplied pubDate and postAgeDays are authoritative and already validated. Never recalculate or guess post age. Never reject a candidate as older than 7 days when postAgeDays is 7 or less.',
          'Reject giveaways, free shipping, generic guides, expired offers, non-Vienna offers, and vague brand marketing.',
          'Use only the supplied evidence. Do not invent dates, prices, brands, or locations.',
          'Write description in German as a self-contained redemption guide: preserve every evidenced offer detail, price, quantity, exact address or participating branches, validity date and time, coupon code, required app or membership, purchase requirement, reservation step, exclusions and availability limit. The reader must be able to understand where, when, what and how to redeem without opening Instagram. Do not replace these facts with "see post" or a generic summary. Explicitly say when essential location or validity information is missing; do not guess it. Omit hashtags, engagement requests and repeated marketing copy.',
        ].join(' '),
      },
      {
        role: 'user',
        content: JSON.stringify({ candidates: payload }, null, 2),
      },
    ],
  };

  const background = options.background !== false;
  receipt.submit();
  const timeout = AbortSignal.timeout(background ? OPENAI_BACKGROUND_TIMEOUT_MS : OPENAI_MODEL_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  let responseReceived = false;
  let usage=emptyUsage;
  try {
    signal.throwIfAborted();
    const response = await requestOpenAi('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal,
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    }, {
      fetchImpl: options.fetchImpl,
      sleepImpl: options.sleepImpl || ((ms) => waitForDelay(ms, undefined, { signal })),
      budgetOptions: background ? { background: true } : undefined,
    });
    responseReceived = true;
    const text = await response.text();
    const parsed = JSON.parse(text);
    const tokens=value=>Number.isSafeInteger(value)&&value>=0?value:0;
    usage={inputTokens:tokens(parsed.usage?.prompt_tokens),outputTokens:tokens(parsed.usage?.completion_tokens),
      totalTokens:tokens(parsed.usage?.total_tokens)};
    if (parsed.choices?.[0]?.finish_reason && parsed.choices[0].finish_reason !== 'stop') throw Error('incomplete-classification');
    const classified = JSON.parse(parsed.choices?.[0]?.message?.content || '');
    const rows=classified?.deals;
    if (!Array.isArray(rows)||rows.length!==candidates.length||new Set(rows.map(r=>r?.index)).size!==rows.length
      ||rows.some(r=>!Number.isInteger(r?.index)||r.index<0||r.index>=candidates.length||typeof r.accept!=='boolean'
        ||!Number.isFinite(r.confidence)||r.confidence<0||r.confidence>1
        ||!['gratis','bogo','gutschein','rabatt'].includes(r.type)
        ||['brand','title','description','category','expires','reason'].some(k=>typeof r[k]!=='string')))
      throw Error('invalid-classification-rows');
    rows.sort((a,b)=>a.index-b.index);
    const deals = [];
    for (const [index,candidate] of candidates.entries()) {
      const row=rows[index];
      const deal = mergeAiDeal(candidate, row);
      candidate.modelReviewed = true;
      if (deal) deals.push(deal);
    }
    receipt.parsed(rows);
    return {
      deals,
      errors: [],
      health: { status: 'ok', requestMode: background ? 'background' : 'foreground' },
      usage,
    };
  } catch (error) {
    const httpStatus = Number.isInteger(error?.status) ? error.status : null;
    const budgetDeferred = error?.code === 'free_credit_budget_deferred';
    const timedOut = (signal.aborted && signal.reason?.name === 'TimeoutError')
      || error?.budgetReason === 'background-timeout';
    let code = 'request-failed';
    if (httpStatus) code = error.code || 'unclassified';
    else if (timedOut) code = 'request-timeout';
    else if (responseReceived) code = 'response-invalid';
    else if (budgetDeferred) code = 'free_credit_budget_deferred';
    const message = httpStatus ? `OpenAI HTTP ${httpStatus} (${code})` : `OpenAI classification unavailable (${code})`;
    return {
      deals: [],
      errors: [message],
      usage,
      health: {
        status: 'unavailable',
        requestMode: background ? 'background' : 'foreground',
        httpStatus,
        code,
        retryable: !/quota|billing|usage_limit|spend_limit|credit/.test(code) && (httpStatus === 429 || httpStatus >= 500),
        billingActionRequired: /quota|billing|usage_limit|spend_limit|credit_balance/.test(code),
        budgetDeferred,
        ...(budgetDeferred && error.budgetReason ? { budgetReason: error.budgetReason } : {}),
      },
    };
  }
}

// A synchronous failure in beforeBatch stops the call before requestOpenAi.
// The local manifest may already contain that reservation. Repair only that
// exact snapshot for the existing final publisher, without another push.
function restoreUnsentBatch(work,claims,local) {
  if (!local || work.store.source!=='instagram-ai') return;
  const saved=local.load();
  if (!saved || discoveryVersion(saved)!==discoveryVersion(work.store)) return;
  const pending=new Set(work.pending());
  const rows=new Map(saved.queue.map(row=>[discoveryReceiptKey(row.key,row.version),row]));
  const targets=[];
  for (const {row,model} of claims) {
    const token=discoveryReceiptKey(row.key,row.version);
    const target=rows.get(token);
    if (!pending.has(row) || row.model!==model || model.status!=='submitted'
        || model.version!==row.version || target?.reason!=='model-submitted'
        || discoveryVersion(target.model)!==discoveryVersion(model)
        || saved.receipts?.[token] || saved.receiptPending?.includes(token)
        || (saved.inFlight?.key===row.key && saved.inFlight.version===row.version)) return;
    targets.push(target);
  }
  for (const target of targets) {
    delete target.model;
    target.reason='model-pending';
  }
  local.save(saved);
  for (const {row} of claims) {
    delete row.model;
    work.defer(row,'model-pending');
  }
}

// Only an original caption belonging to this post can justify a new request.
// Search snippets, generated card copy and profile biographies are not evidence.
function instagramTextOffer(candidate, now) {
  const source = candidate.sourceDeal || {};
  const preview = candidate.preview || {};
  const postKey = url => canonicalInstagramPostKey(normalizeInstagramPublicPostUrl(url));
  const key = postKey(candidate.url);
  const sourceDate = trustedSourceDealPostDate(source);
  const sameSource = key && postKey(source.url || source.postUrl || source.post_url) === key;
  const linkedPreview = !preview.loginWall && preview.status === 200 && key
    && postKey(preview.finalUrl) === key && preview.captionEvidence !== CAPTION_METADATA_ONLY;
  const published = parsePubDate(candidate);
  const uncertain = {route:'defer', reason:'original-needed'};
  if (!published || (sourceDate && !sameSource) || (!sourceDate && !linkedPreview)) return uncertain;

  const original = sameSource && sourceDate && [
    source.caption, source.postCaption, source.rawCaption, source.media?.caption, source.metaGraphCaption,
    source.metaGraphVerified === true && source.originSource === 'Meta Instagram Graph Evidence' && source.description,
  ].find(value => typeof value === 'string' && value.trim());
  const caption = original || (linkedPreview && preview.description);
  if (typeof caption !== 'string' || !caption.trim() || caption.length>1800 || isInstagramOpenGraphHeaderOnly(caption)
      || isSocialRepost(source)) return uncertain;
  const username = sameSource ? normalizeInstagramUsername(source.ownerUsername) : '';
  const owner = username && loadViennaAccountContext().get(username);
  const merchant = owner?.source === 'merchant-registry' && owner.verified === true
    && owner.accountType === 'merchant' && source.sourceAccountType === 'merchant'
    && (!candidate.sourceAccount || normalizeInstagramUsername(candidate.sourceAccount) === username);
  const item = {id:key, username, timestamp:published.date.toISOString(), caption, permalink:candidate.url};
  const context = {sourceType:'account', account:{username, verifiedVienna:merchant, accountType:merchant?'merchant':'unknown'}};
  const gate = strongOfferGate({item,context}, {}, {now,config:{maxOrganicAgeWithExpiryDays:CONFIG.maxAgeDays}});
  return {...gate,caption};
}

// Durable before the background POST and after each bounded batch. A runner
// crash or an unknown transport outcome is never permission to buy it again.
export async function classifyInstagramWork(candidates,work,ready,options={}) {
  const rowOf=candidate=>ready.get(canonicalInstagramPostKey(candidate.url));
  const now=options.now??new Date();
  const requested=[],reused=[],seen=new Set(),pending=new Set(work.pending());
  const screened=new Map();
  const originalCaptions=new Map();
  const enforce=process.env.META_INSTAGRAM_STRONG_OFFER==='enforce';
  let receiptPending=0;
  for(const candidate of candidates) {
    const row=rowOf(candidate);
    if(!pending.has(row) || !exactInstagramInput(candidate,row) || seen.has(row.key)) throw Error('missing-instagram-work-row');
    seen.add(row.key);
    delete candidate.modelReviewed;
    if(instagramSettlementPending(work,row)) {
      if(['submitted','uncertain'].includes(row.model?.status)) work.defer(row,'model-receipt-pending');
      receiptPending++;
    } else if(row.model?.status==='complete'&&row.model.version===row.version) {
      const deal=mergeAiDeal(candidate,row.model.response);
      candidate.modelReviewed=true;
      if(deal)reused.push(deal);
    } else if(requested.length<CONFIG.aiCandidateLimit) {
      if(enforce) {
        const {route,caption}=instagramTextOffer(row.item,now);
        if(route!=='review') {
          // A local decision never substitutes for a positive model response.
          // An uncertain original remains recoverable under the same revision.
          screened.set(candidate,route);
          if(route==='reject') work.close(row,'strong-offer-excluded');
          else work.defer(row,'strong-offer-evidence-needed');
          continue;
        }
        originalCaptions.set(candidate,caption);
      }
      requested.push(candidate);
    }
  }
  const result=await classifyWithOpenAi(requested,{...options,originalCaptions,
    beforeBatch(batch) {
      const claims=[];
      for(const candidate of batch) {
        const row=rowOf(candidate);
        row.model={status:'submitted',version:row.version,at:now.toISOString()};
        claims.push({row,model:row.model});
        work.defer(row,'model-submitted');
      }
      try {
        work.checkpoint({},{force:true});
      } catch (error) {
        try { restoreUnsentBatch(work,claims,options.localCheckpoint); }
        catch { console.warn('Instagram local checkpoint recovery unavailable'); }
        throw error;
      }
    },
    afterBatch(batch,answer,rows) {
      const health=answer.health||{};
      const uncertain=['request-failed','request-timeout'].includes(health.code)
        ||['request-or-ledger-unavailable','background-timeout'].includes(health.budgetReason);
      for(const [index,candidate] of batch.entries()) {
        const row=rowOf(candidate);
        if(rows) {
          row.model={...row.model,status:'complete',response:rows[index]};
          work.defer(row,'verification-required');
        } else {
          delete candidate.modelReviewed;
          if(uncertain) {
            row.model.status='uncertain';receiptPending++;
            work.defer(row,'model-receipt-pending');
          } else {
            delete row.model;
            work.defer(row,'model-pending');
          }
        }
      }
      work.checkpoint({},{force:true});
    },
  });
  result.deals.push(...reused);
  if(receiptPending) {
    result.health={...result.health,status:result.errors.length?'unavailable':'partial',receiptPending};
  }
  return {result,requested,screened};
}

function rejectionCounts(candidates) {
  const counts = {};
  for (const candidate of candidates) {
    if (!candidate.rejectionReason) continue;
    counts[candidate.rejectionReason] = (counts[candidate.rejectionReason] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
}

function summarizeCandidate(candidate) {
  const pubDate = parsePubDate(candidate);
  const entities = resolveCandidateEntities(candidate);
  return {
    url: candidate.url,
    score: candidate.score,
    source: candidate.source,
    reason: candidate.rejectionReason || '',
    reasons: candidate.reasons,
    pubDate: pubDate?.date?.toISOString() || '',
    ageDays: pubDate?.date ? ageDays(pubDate.date) : null,
    ageDaysExact: pubDate?.date ? Number(ageDaysExact(pubDate.date).toFixed(2)) : null,
    postDateSource: pubDate?.source || '',
    title: cleanText(candidate.preview?.title || candidate.title || candidate.sourceDeal?.title || '', 180),
    textSample: cleanText(postSignal(candidate) || candidateSignal(candidate), 360),
    ownerUsername: entities.ownerUsername,
    ownerRole: entities.ownerRole,
    scoutUsername: entities.scoutUsername,
    merchantUsername: entities.merchantUsername,
  };
}

function freshRejectedCandidates(candidates) {
  return candidates
    .filter((candidate) => candidate.rejectionReason)
    .map(summarizeCandidate)
    .filter((candidate) => typeof candidate.ageDaysExact === 'number' && candidate.ageDaysExact <= CONFIG.maxAgeDays)
    .sort((left, right) => (right.score || 0) - (left.score || 0))
    .slice(0, 40);
}

function sourcePriority(candidate) {
  const source = candidate.source || '';
  if (source.includes('seed-url')) return 0;
  if (source.startsWith('profile:')) return 1;
  if (source.includes('duckduckgo') || source.includes('deferred-web') || source.includes(INSTAGRAM_TAVILY_SOURCE)) return 2;
  if (source.includes('instagram')) return 3;
  return 3;
}

function freshnessPriority(candidate) {
  const pubDate = parsePubDate(candidate);
  if (pubDate?.date) {
    const ageHours = Math.max(0, (Date.now() - pubDate.date.getTime()) / HOUR_MS);
    if (ageHours <= FRESH_PRIORITY_HOURS) return 0;
    if (ageHours <= ABSOLUTE_MAX_POST_AGE_DAYS * 24 && hasFutureExplicitOfferEnd(offerDateSignal(candidate))) return 2;
    if (ageHours <= ABSOLUTE_MAX_POST_AGE_DAYS * 24) return 4;
    return 6;
  }
  const source = candidate.source || '';
  if (source.includes('seed-url') || source.startsWith('profile:') || source.includes('duckduckgo') || source.includes('deferred-web')
    || source.includes(INSTAGRAM_TAVILY_SOURCE)) return 1;
  return 5;
}

function compareBigIntDesc(left, right) {
  if (left > right) return -1;
  if (left < right) return 1;
  return 0;
}

function rankCandidatesForScan(candidates,rows,now=new Date()) {
  return [...candidates].sort((left, right) => {
    const freshnessDiff = freshnessPriority(left) - freshnessPriority(right);
    if (freshnessDiff !== 0) return freshnessDiff;
    const priorityDiff = sourcePriority(left) - sourcePriority(right);
    if (priorityDiff !== 0) return priorityDiff;
    // Give due links precedence within the same freshness and source tier.
    // Preview and browser calls still use their independent admission gates.
    const due=c=>{
      const r=rows?.get(canonicalInstagramPostKey(c.url));
      return Number(r?.reason==='web-access-paused'&&Date.parse(r.webRetryAt)<=+now);
    };
    const retry=due(right)-due(left);
    if(retry)return retry;
    const shortcodeDiff = compareBigIntDesc(instagramShortcodeRank(left.url), instagramShortcodeRank(right.url));
    if (shortcodeDiff !== 0) return shortcodeDiff;
    return (Number(right.sourceDeal?.qualityScore) || 0) - (Number(left.sourceDeal?.qualityScore) || 0);
  });
}

export function knownInstagramPosts({ live = [], pending = [], seen = {} } = {}, now = new Date()) {
  const known = new Map();
  const recent = at => Number.isFinite(at) && at <= +now && +now - at <= 30 * DAY_MS;
  const add = (url, reason) => {
    const key = canonicalInstagramPostKey(url);
    if (key && !known.has(key)) known.set(key, reason);
  };
  for (const row of Array.isArray(live) ? live : []) add(row?.url, 'already-live');
  for (const row of Array.isArray(pending) ? pending : []) {
    // A raw community submission can still need independent offer enrichment.
    if (!row || isCommunitySubmission(row)) continue;
    const ts = typeof row.slackTs === 'string' && /^\d{10}\.\d{6}$/.test(row.slackTs) ? Number(row.slackTs) * 1000 : NaN;
    if (recent(ts)) add(row.url, 'already-queued-in-slack');
  }
  const generatedAt = Date.parse(seen?.generatedAt);
  if (recent(generatedAt) && seen.suppressionDays === 30 && Array.isArray(seen.seenPostKeys)) {
    for (const stored of seen.seenPostKeys.slice(0, 5000)) {
      const match = typeof stored === 'string' && /^instagram:(?:(?:p|reel|tv):)?([A-Za-z0-9_-]{5,20})$/.exec(stored);
      const recordedAt = seen.seenAtByKey?.[stored];
      const at = recordedAt === undefined ? generatedAt : Date.parse(recordedAt);
      if (match && recent(at)) add(`https://www.instagram.com/p/${match[1]}/`, 'seen-in-slack');
    }
  }
  return known;
}

export function filterKnownInstagramCandidates(candidates, known) {
  const skipped = {};
  const remaining = candidates.filter(candidate => {
    const reason = known.get(canonicalInstagramPostKey(candidate.url));
    if (!reason) return true;
    skipped[reason] = (skipped[reason] || 0) + 1;
    return false;
  });
  return { remaining, skipped };
}

// A search result is a lead only. Carry stripped public links across a
// preview pause without retaining snippets, merchant claims or post dates.
// Tavily and seed links already have their own bounded sources.
const MAX_DEFERRED_WEB_LINKS = 120;

export function readDeferredWebLinks(previousReport, now = new Date()) {
  const links = new Map();
  const saved = previousReport?.deferredWebLinks;
  if (!Array.isArray(saved)) return links;
  for (const row of saved.slice(0, MAX_DEFERRED_WEB_LINKS)) {
    const url = typeof row?.url === 'string' && normalizeInstagramPublicPostUrl(row.url);
    const firstSeen = Date.parse(instagramAbsoluteDate(row?.firstSeenAt));
    if (!url || !(firstSeen <= +now && firstSeen > +now - ABSOLUTE_MAX_POST_AGE_DAYS * DAY_MS)) continue;
    const key = canonicalInstagramPostKey(url);
    if (key && !links.has(key)) links.set(key, { url, firstSeenAt: new Date(firstSeen).toISOString() });
  }
  return links;
}

export function remainingWebLinks(remaining, saved, now = new Date()) {
  const result = [];
  for (const candidate of remaining) {
    if (!/(?:^|, )(?:profile:|duckduckgo\b|deferred-web\b)/.test(candidate.source || '')) continue;
    const url = normalizeInstagramPublicPostUrl(candidate.url);
    if (!url || isTerminalRejection(candidate.rejectionReason) || hasStructuredPostEvidence(candidate, now)) continue;
    const preview = candidate.preview;
    // A normal response, including a removed post, ends this queue entry.
    if (preview?.status && preview.status < 500 && ![401, 403, 429].includes(preview.status) && !preview.loginWall) continue;
    const prior = saved.get(canonicalInstagramPostKey(url));
    if (prior && Date.parse(prior.firstSeenAt) <= +now - ABSOLUTE_MAX_POST_AGE_DAYS * DAY_MS) continue;
    result.push({ url, firstSeenAt: prior?.firstSeenAt || now.toISOString() });
    if (result.length === MAX_DEFERRED_WEB_LINKS) break;
  }
  return result;
}

function instagramMaterial(candidate) {
  const d=candidate.sourceDeal || {}, p=candidate.preview || {};
  return [candidate.url, candidate.sourceAccount,candidate.title,candidate.snippet,candidate.description,
    candidate.sourcePublishedAt,candidate.pubDate,d.sourcePublishedAt || d.pubDate, d.caption,
    d.description, d.originalCaption, d.ocrText, d.title, d.brand, d.city, d.address, d.distance,
    d.locationText,d.postCaption,d.rawCaption,d.media?.caption,d.metaGraphCaption,d.contentHash,
    d.price,d.discount,d.validOn,d.validFrom,d.validUntil,trustedSourceDealExpirySignal(d),d.conditions,d.viennaEvidence,
    p.title,p.caption,p.description,p.bodyText,p.pubDate,p.jsonLdText,p.captionEvidence];
}

function instagramSettlementPending(work,row) {
  if(needsSettlement(row)) return true;
  if(row.model && (row.model.status!=='complete' || row.model.version!==row.version || !row.model.response)) return true;
  const state=work.store;
  if(state.inFlight?.key===row.key && state.inFlight.version===row.version) return true;
  const token=discoveryReceiptKey(row.key,row.version);
  return state.receiptPending?.includes(token) || state.receipts?.[token]?.stage==='candidate-retained';
}

// An Instagram URL can have several versions: a seed, a public preview and a
// rendered caption. A key alone must never bind one version to another's POST.
function exactInstagramInput(candidate,row) {
  return row && !row.parked && row.key===canonicalInstagramPostKey(candidate.url)
    && discoveryVersion(instagramMaterial(row.item))===discoveryVersion(instagramMaterial(candidate));
}

// Only a single, byte-equivalent internal import can consume an existing
// delivery. Mixed sources, previews and altered terms stay open for review.
export function reconcileCurrentInstagramCards(work,corpus,now=new Date(),apply=false) {
  const stats={checked:0,exact:0,held:0,merged:0,webHeld:0};
  if(work.store.source!=='instagram-ai')throw Error('wrong Instagram source');
  const live=Array.isArray(corpus?.live)?corpus.live:[];
  const pending=Array.isArray(corpus?.pending)?corpus.pending:[];
  const known=knownInstagramPosts({live,pending},now);
  for(const row of work.pending()){
    if(row.reason==='web-access-paused'){stats.webHeld++;continue;}
    const isLive=row.reason==='already-live';
    if(!isLive&&row.reason!=='already-queued-in-slack')continue;
    stats.checked++;
    const token=discoveryReceiptKey(row.key,row.version);
    const item=row.item,d=item.sourceDeal;
    if(!d?.id||!d.title||!d.description||!d.url||item.source!==(isLive?'deals':'all')
      ||row.parked||row.model||row.parent||row.children||row.evidence||row.parkedCandidateHash
      ||row.historicalMedia||row.mediaRetry||instagramSettlementPending(work,row)
      ||work.store.receipts?.[token]||work.store.decisions?.[token]||work.store.inFlight?.key===row.key
      ||known.get(row.key)!==row.reason||canonicalInstagramPostKey(d.url)!==row.key
      ||!/^https:\/\/(?:www\.)?instagram\.com\/(?:p|reels?|tv)\/[A-Za-z0-9_-]+\/?(?:\?.*)?$/.test(d.url)
      ||typeof d.slackTs!=='string'||!/^\d{10}\.\d{6}$/.test(d.slackTs)
      ||!(Number(d.slackTs)*1000<=Date.parse(row.firstSeenAt)&&Date.parse(row.firstSeenAt)<=+now)
      ||isCommunitySubmission(d)||d.submissionId||d.businessSubmissionId||d.isBusinessAdvertisement
      ||d.isBusiness||d.submittedContent||d.campaignId||/^(?:community|business|merchant)[:_-]/i.test(d.id)
      ||(d.originSource!=='Meta Instagram Business Discovery'&&/community|business|merchant-submission/i.test(d.originSource||''))
      ||(isLive?d.pipelineLifecycle?.manualDecision!=='approved':!!d.pipelineLifecycle?.manualDecision))continue;
    const matches=[...live,...pending].filter(m=>m?.id===d.id||m?.slackTs===d.slackTs||canonicalInstagramPostKey(m?.url)===row.key);
    if(matches.length!==1||discoveryVersion(matches[0])!==discoveryVersion(d))continue;
    const copy=makeCandidate({sourceDeal:d,url:d.url,title:d.title,source:item.source,
      snippet:[d.description,d.brand,d.distance,d.expires].filter(Boolean).join(' ')});
    if(!copy||discoveryVersion(copy)!==discoveryVersion(item))continue;
    const scratch=collectorState('instagram-ai',null,{now});
    const expected=scratch.receive(row.key,copy,instagramMaterial(copy));
    if(expected?.version!==row.version)continue;
    stats.exact++;
    if(apply) {
      work.close(row,'exact-internal-instagram-copy',true);
      if(work.store.decisions[token]?.status!=='merged')throw Error('missing-exact-copy-receipt');
      stats.merged++;
    }
  }
  stats.held=stats.checked-stats.exact;
  return stats;
}

export function registerInstagramInputs(work,candidates,known=new Map(),predecessors) {
  const rows=new Map(),observed=new Set();
  for(const candidate of candidates) {
    const key=canonicalInstagramPostKey(candidate.url);
    if(!key) continue;
    const row=work.receive(key,candidate,instagramMaterial(candidate));
    // At discovery, a retired seed must not mask its already-enriched, saved
    // successor after a crash. Only that successor's own item can be resumed.
    if(!predecessors && row?.parked && row.reason==='superseded-version') continue;
    observed.add(key);
    if(row && !row.parked) rows.set(key,row);
    else rows.delete(key);
  }
  for(const row of work.pending()) {
    if(row.parked || rows.get(row.key)===row) continue;
    if(!observed.has(row.key)) {
      // Resume independent saved work even on a run without new discoveries.
      if(!rows.has(row.key) || instagramSettlementPending(work,rows.get(row.key))) rows.set(row.key,row);
      continue;
    }
    // A repeat of an archived/closed/handed-off revision returns no row.
    // Never fall back to another revision. Retire only that preview's own
    // superseded seed in this case. Keep paid results and unsettled work.
    if(!rows.has(row.key) && predecessors?.get(row.key)!==row) continue;
    if(row.model || instagramSettlementPending(work,row)) continue;
    work.defer(row,'superseded-version');
    row.parked=true;
  }
  for(const [key,row] of rows) {
    if(!known.has(key)) continue;
    // URL-only matches avoid another send but are not an exact revision receipt.
    if(!row.model && !instagramSettlementPending(work,row)) work.defer(row,known.get(key));
    rows.delete(key);
  }
  work.checkpoint();
  return rows;
}

// Rebind after each enrichment, before the next browser or model call.
// An acknowledged model response is replayed without a new preview. A genuinely
// changed price or newly supplied evidence has its own row and remains eligible.
export async function prepareInstagramInputs(work,candidates,rows,known,options={}) {
  const rowOf=(map,c)=>map.get(canonicalInstagramPostKey(c.url));
  const eligible=(items,map)=>{
    const pending=new Set(work.pending());
    return items.filter(candidate=>{
      const row=rowOf(map,candidate);
      return pending.has(row) && exactInstagramInput(candidate,row) && !instagramSettlementPending(work,row);
    });
  };
  const initial=eligible(candidates,rows);
  const preview=initial.filter(c=>!rowOf(rows,c).model);
  const previewErrors=await enrichPreviews(preview,options.preview);
  const afterPreview=registerInstagramInputs(work,initial,known,rows);
  const available=eligible(initial,afterPreview);
  const render=available.filter(c=>!rowOf(afterPreview,c).model);
  const renderErrors=render.length?await enrichRenderedPreviews(render,options.render):[];
  const afterRender=registerInstagramInputs(work,available,known,afterPreview);
  const active=eligible(available,afterRender);
  const ready=new Map(active.map(c=>[canonicalInstagramPostKey(c.url),rowOf(afterRender,c)]));
  return {active,ready,previewErrors,renderErrors};
}

function webLead(candidate) {
  return (candidate.source || '').split(', ').some(source => source === 'duckduckgo'
    || source === INSTAGRAM_TAVILY_SOURCE || source === 'deferred-web' || source.startsWith('profile:'));
}

// During a website pause only an independently accepted original can turn
// a URL-only lead into evidence. Never combine a search snippet with Meta's
// date or let a cached post replace a preview, a model result or a receipt.
export function recoverInstagramGraphLeads(work,rows,knownPosts,byKey,now=new Date()) {
  const held=new Set([...work.outgoing(),...work.pending().filter(row=>row.model || instagramSettlementPending(work,row))]
    .map(row=>row.key));
  const recovered=[];
  for (const [key,row] of rows) {
    const item=row.item, post=byKey.get(key);
    if (!post || held.has(key) || knownPosts.has(key) || row.parked || !webLead(item)
        || item.preview || item.sourcePublishedAt || Object.keys(item.sourceDeal||{}).length
        || post.postKey!==key || canonicalInstagramPostKey(normalizeInstagramPublicPostUrl(post.url))!==key
        || post.graphAccepted!==true || post.graphRejection || post.blockingReason
        || post.isRepost!==false || isSocialRepost(post) || typeof post.mediaId!=='string' || !/^\d{8,25}$/.test(post.mediaId)
        || typeof post.ownerUsername!=='string' || !/^[a-z0-9._]{2,30}$/i.test(post.ownerUsername)
        || item.sourceAccount && String(item.sourceAccount).toLowerCase()!==post.ownerUsername.toLowerCase()
        || item.source.split(', ').some(source=>source.startsWith('profile:')
          && source.slice(8).toLowerCase()!==post.ownerUsername.toLowerCase())
        || post.sourcePublishedAtSource!=='instagram-graph-timestamp'
        || typeof post.caption!=='string' || !post.caption.trim() || post.caption.length>=1800
        || isInstagramOpenGraphHeaderOnly(post.caption)) continue;
    const published=Date.parse(instagramAbsoluteDate(post.sourcePublishedAt));
    const verified=Date.parse(instagramAbsoluteDate(post.verifiedAt));
    if (!(published<=verified && verified<=+now && +now-verified<=36*HOUR_MS
        && +now-published<=CONFIG.maxAgeDays*DAY_MS)) continue;
    const candidate=makeCandidate({url:item.url,source:item.source,sourceDeal:{
      url:post.url,originSource:'Meta Instagram Graph Evidence',ownerUsername:post.ownerUsername,
      sourceAccountType:post.sourceAccountType,description:post.caption,
      ...(post.sourceAccountType==='merchant' && Array.isArray(post.sourceTypes) && post.sourceTypes.includes('account')
        && {brand:instagramUsernameDisplayName(post.ownerUsername)}),
      sourcePublishedAt:post.sourcePublishedAt,sourcePublishedAtSource:post.sourcePublishedAtSource,
      metaGraphVerified:true,metaGraphVerifiedAt:post.verifiedAt,metaGraphMediaId:post.mediaId,
    }});
    if (candidate) recovered.push(candidate);
  }
  if (!recovered.length) return 0;
  const updated=registerInstagramInputs(work,recovered,knownPosts,rows);
  let count=0;
  for (const candidate of recovered) {
    const key=canonicalInstagramPostKey(candidate.url), row=updated.get(key);
    if (!exactInstagramInput(candidate,row)) rows.delete(key);
    else {rows.set(key,row);count++;}
  }
  return count;
}

async function discoverCandidates(accounts, knownPosts, work) {
  const map = new Map();
  const previousReport = readJson(REPORT_PATH, {});
  const saved = readDeferredWebLinks(previousReport);
  const stats = {
    seedUrls: addSeedCandidates(map),
    existingCandidates: 0,
    profileDiscovery: {
      accountsVisited: 0,
      discovered: 0,
      blocked: 0,
      noPostLinks: 0,
      errors: [],
    },
    searchQueries: [],
    searchErrors: [],
    searchDiscovered: 0,
  };
  const finish = () => {
    // Do not spend preview or model slots on exact posts already delivered or live.
    const { skipped } = filterKnownInstagramCandidates([...map.values()], knownPosts);
    const rows=registerInstagramInputs(work,map.values(),knownPosts);
    const paused = WEB_ACCESS.pause();
    stats.localGraphOriginals=paused ? recoverInstagramGraphLeads(work,rows,knownPosts,
      loadInstagramGraphEvidence(path.join(DOCS_DIR,'instagram-graph-post-evidence.json')).byKey) : 0;
    // A web cooldown must not overwrite an outstanding receipt/retention reason.
    const remaining=[...rows.values()].filter(row=>!instagramSettlementPending(work,row))
      .map(row=>structuredClone(row.item));
    stats.knownPostsSkipped = skipped;
    stats.discoveredCandidates = map.size;
    const ranked = rankCandidatesForScan(remaining,rows);
    // Keep unavailable URL-only leads out of the model/offer selection while
    // other sources can still provide their own dated, structured evidence.
    const available = paused ? ranked.filter(row => !webLead(row) || postSignal(row)) : ranked;
    stats.awaitingWebAccess = ranked.length - available.length;
    for (const candidate of ranked) if (!available.includes(candidate)) {
      const row=rows.get(canonicalInstagramPostKey(candidate.url));
      work.defer(row,'web-access-paused');
      if(row&&Number.isFinite(Date.parse(paused.nextRetryAt)))row.webRetryAt=paused.nextRetryAt;
    }
    work.checkpoint();
    return { candidates: available, stats, rows,
      deferredLinks: now => remainingWebLinks(ranked, saved, now) };
  };
  stats.existingCandidates = collectExistingCandidates(map);
  const index = readInstagramTavilyCache(path.join(ROOT, INSTAGRAM_TAVILY_CACHE));
  const indexedLeads = [...new Map([...getInstagramTavilyLeads(index),...savedIndexLeads('instagram')]
    .map(item=>[item.url,item])).values()];
  for (const { url, source } of indexedLeads) addCandidate(map, makeCandidate({ url, source }));
  stats.tavilyIndexLeads = indexedLeads.length;
  for (const { url } of saved.values()) addCandidate(map, makeCandidate({ url, source: 'deferred-web' }));
  registerInstagramInputs(work,map.values(),knownPosts);
  stats.profileDiscovery = await discoverProfileCandidates(accounts, map, { knownPosts,
    recordTimeline:urls=>{
      try {
        for(const url of urls) {
          const item=makeCandidate({url,source:'deferred-web'});
          if(!item || map.has(item.key)) continue;
          work.receive(canonicalInstagramPostKey(item.url),item,instagramMaterial(item));
        }
        work.checkpoint();
      } catch {
        throw Object.assign(Error('Instagram input registration failed'),{code:'discovery-registration-failed'});
      }
    },
  });
  registerInstagramInputs(work,map.values(),knownPosts);

  if (!CONFIG.searchEnabled) return finish();

  const queries = buildSearchQueries(accounts);
  stats.searchQueries = queries;
  const searched = await runInstagramSearchQueries(queries, {
    search: searchDuckDuckGo, sleep, previousReport,
  });
  for (const candidate of searched.candidates) addCandidate(map, candidate);
  stats.searchDiscovered = searched.candidates.length;
  stats.searchErrors = searched.errors;
  stats.searchSchedule = {
    attemptedQueries: searched.attemptedQueries, stoppedReason: searched.stoppedReason,
    nextRetryAt: searched.nextRetryAt, lastAttemptAt: searched.lastAttemptAt,
    nextQueryIndex: searched.nextQueryIndex, boundedRetry: searched.boundedRetry,
  };
  return finish();
}

export function hasStructuredPostEvidence(candidate, now = new Date()) {
  const deal = candidate.sourceDeal || {};
  if (!canonicalInstagramPostKey(deal.url) || canonicalInstagramPostKey(deal.url) !== canonicalInstagramPostKey(candidate.url)) return false;
  const published = trustedSourceDealPostDate(deal);
  if (!published || +published.date > +now || +now - +published.date > 7 * 86400000) return false;
  return postSignal({ ...candidate, preview: null }).length >= 80;
}

export async function enrichPreviews(candidates, options = {}) {
  const access = options.access || (options.fetchPreview ? createInstagramWebAccess() : WEB_ACCESS);
  const errors = [];
  errors.stats = { attempted: 0, structuredEvidence: 0, deferred: 0, stoppedReason: '' };
  if (!(options.enabled ?? CONFIG.previewFetchEnabled)) return errors;
  const pause = access.pause();
  if (pause) {
    errors.stats = { ...errors.stats, deferred: candidates.length, stoppedReason: 'web-access-cooldown', nextRetryAt: pause.nextRetryAt };
    return errors;
  }
  if (options.rateLimited ?? instagramRateLimitedDuringRun) {
    errors.stats.stoppedReason = 'http-429';
    errors.stats.deferred = candidates.length;
    errors.push({ url: '', error: 'Instagram preview fetch skipped after HTTP 429' });
    return errors;
  }

  const fetchPreview = options.fetchPreview || fetchInstagramPreview;
  const wait = options.sleep || sleep;
  let failures = 0;
  for (const candidate of candidates) {
    if (hasStructuredPostEvidence(candidate, options.now || new Date())) { errors.stats.structuredEvidence++; continue; }
    if (errors.stats.attempted >= (options.maxFetches ?? CONFIG.maxPreviewFetches)) { errors.stats.deferred++; continue; }
    errors.stats.attempted++;
    try {
      candidate.preview = await fetchPreview(candidate.url);
      const status = candidate.preview.status;
      if ([401, 403, 429].includes(status) || candidate.preview.loginWall) {
        errors.stats.stoppedReason = candidate.preview.loginWall ? 'login-wall' : `http-${status}`;
        errors.stats.nextRetryAt = access.failure('all', { status, retryAfter: candidate.preview.retryAfter,
          reason: candidate.preview.loginWall ? 'login-wall' : 'transport-failures' }).nextRetryAt;
        errors.push({ url: candidate.url, error: `Instagram ${errors.stats.stoppedReason}; remaining previews deferred` });
        break;
      }
      if (status >= 500 || !status) failures++;
      else { failures = 0; access.success(); }
    } catch (error) {
      candidate.preview = { status: 0, finalUrl: candidate.url, loginWall: false, title: '', description: '', image: '', jsonLdText: '', pubDate: '' };
      failures++;
      errors.push({ url: candidate.url, error: `${error.message}${error.cause?.code ? ` (${error.cause.code})` : ''}` });
    }
    if (failures >= 3) {
      errors.stats.stoppedReason = 'consecutive-preview-failures';
      errors.stats.nextRetryAt = access.failure('all', { reason: 'transport-failures' }).nextRetryAt;
      break;
    }
    await wait(300);
  }
  if (errors.stats.stoppedReason) {
    errors.stats.deferred = candidates.length - errors.stats.attempted - errors.stats.structuredEvidence;
    if (!options.fetchPreview) previewTransportBlocked = true;
  }
  return errors;
}

export async function enrichRenderedPreviews(candidates, options = {}) {
  const errors = [];
  const access = options.access || WEB_ACCESS;
  if (!(options.enabled ?? CONFIG.renderFetchEnabled)) return errors;
  const pause = access.pause();
  if (pause) return [{ url: '', error: 'Rendered previews deferred by website cooldown', nextRetryAt: pause.nextRetryAt }];
  if (previewTransportBlocked) return [{ url: '', error: 'Rendered previews deferred after preview access/transport circuit' }];
  if (instagramRateLimitedDuringRun) {
    return [{ url: '', error: 'Instagram rendered previews skipped after HTTP 429' }];
  }

  const browser = await (options.browserType || chromium).launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    locale: 'de-AT',
    timezoneId: 'Europe/Vienna',
  });
  await applyInstagramCookies(context, activeInstagramCookies());

  let fetched = 0;
  let failures = 0;
  try {
    for (const candidate of candidates) {
      if (fetched >= CONFIG.maxRenderFetches) break;
      if (hasStructuredPostEvidence(candidate)) continue;
      const page = await context.newPage();
      fetched += 1;
      try {
        const rendered = await fetchRenderedInstagramPreview(page, candidate.url);
        if ([401, 403, 429].includes(rendered.status) || rendered.loginWall) {
          const blocked = access.failure('all', { status: rendered.status, retryAfter: rendered.retryAfter, reason: 'login-wall' });
          errors.push({ url: candidate.url, error: rendered.loginWall ? 'Instagram login-wall' : `HTTP ${rendered.status}`, nextRetryAt: blocked.nextRetryAt });
          break;
        }
        if (rendered.status >= 400 || !rendered.status) {
          errors.push({ url: candidate.url, error: `HTTP ${rendered.status}` });
          failures = rendered.status >= 500 || !rendered.status ? failures + 1 : 0;
        } else {
          failures = 0;
          access.success();
          candidate.preview = {
            ...(candidate.preview || {}),
            ...rendered,
            ...((rendered.captionEvidence === CAPTION_METADATA_ONLY || !rendered.description)
              && candidate.preview?.captionEvidence === CAPTION_EXACT_ORIGINAL ? {
                captionEvidence: CAPTION_EXACT_ORIGINAL, description: candidate.preview.description,
                pubDate: candidate.preview.pubDate, pubDateSource: candidate.preview.pubDateSource,
              } : {}),
            loginWall: rendered.loginWall,
          };
        }
      } catch (error) {
        failures++;
        errors.push({ url: candidate.url, error: error.message });
      } finally {
        await page.close();
      }
      if (failures >= 3) { access.failure('all', { reason: 'transport-failures' }); break; }
      await sleep(250);
    }
  } finally {
    await context.close();
    await browser.close();
  }

  return errors;
}

async function main() {
  const work=openCollectorState('instagram-ai');
  console.log('Instagram AI Agent');
  console.log(
    `Discovery sources: public search/preview plus ${instagramCookieAccessEnabled ? 'authenticated' : 'public'} Instagram profiles.`,
  );

  const accounts = loadWatchlist();
  instagramRoleIndexCache = buildInstagramRoleIndex(accounts);
  const corpus = {
    live: readJson(path.join(DOCS_DIR, 'deals.json'), {})?.deals,
    pending: readJson(path.join(DOCS_DIR, 'deals-pending-all.json'), {})?.deals,
    seen: readJson(path.join(DOCS_DIR, 'slack-seen-posts.json'), {}),
  };
  const known=knownInstagramPosts(corpus);
  const { candidates, stats, deferredLinks, rows } = await discoverCandidates(accounts, known, work);
  const duplicateReview=reconcileCurrentInstagramCards(work,corpus,new Date(),true);
  if(duplicateReview.merged)work.checkpoint();
  console.log(`Candidates: ${candidates.length} (${stats.existingCandidates} existing, ${stats.searchDiscovered} search hits)`);

  const {previewErrors,renderErrors,ready,active}=await prepareInstagramInputs(work,candidates,rows,known);
  const heuristicDealsBeforeAi = active.map(buildHeuristicDeal).filter(Boolean);

  const aiNeeded = active
    .filter(isAiReviewableCandidate)
    .sort((left, right) => (
      Number(rows.get(canonicalInstagramPostKey(right.url))?.reason==='model-pending') -
        Number(rows.get(canonicalInstagramPostKey(left.url))?.reason==='model-pending')
      || Number(Boolean(right.rejectionReason)) - Number(Boolean(left.rejectionReason))
      || right.score - left.score
    ));
  for (const candidate of aiNeeded) candidate.aiRescueAttempt = Boolean(candidate.rejectionReason);
  const priorModelHolds=work.pending().filter(row=>['submitted','uncertain'].includes(row.model?.status)).length;
  const {result:aiResult,requested:aiCandidates,screened}=await classifyInstagramWork(aiNeeded,work,ready,{
    localCheckpoint:process.env.DISCOVERY_STATE_DURABLE==='1' ? {
      load:()=>loadDiscoveryState('instagram-ai'),
      save:state=>saveDiscoveryState('instagram-ai',state),
    } : undefined,
  });
  if(priorModelHolds) aiResult.health={...aiResult.health,status:aiResult.errors.length?'unavailable':'partial',
    receiptPending:priorModelHolds+(aiResult.health?.receiptPending||0)};
  const waiting=new Set(aiNeeded.filter(candidate=>!candidate.modelReviewed&&!screened.has(candidate)));
  for(const candidate of active) {
    const row=ready.get(canonicalInstagramPostKey(candidate.url));
    if(['submitted','uncertain'].includes(row?.model?.status))waiting.add(candidate);
  }
  const screenedUrls=new Set([...screened.keys()].map(candidate=>canonicalInstagramPostKey(candidate.url)));
  const pausedUrls=new Set([...screenedUrls,...[...waiting].map(candidate=>canonicalInstagramPostKey(candidate.url))]);

  const heuristicDeals = filterDealsRejectedByCandidates(heuristicDealsBeforeAi, candidates)
    .filter(deal=>!pausedUrls.has(canonicalInstagramPostKey(deal.url)));
  const candidateApprovedDeals = filterDealsRejectedByCandidates([...aiResult.deals, ...heuristicDeals], candidates);
  const outputTime = new Date();
  const admission = partitionInstagramAiDeals(candidateApprovedDeals, { config: CONFIG }, { now: outputTime });
  const preModerationDeals = dedupeDeals(admission.deals);
  const moderation = loadDealModeration();
  const previous = fs.existsSync(OUTPUT_PATH) ? JSON.parse(fs.readFileSync(OUTPUT_PATH,'utf8')) : {};
  const prior=previous.source==='instagram-ai-agent' ? previous.deals : [];
  if(!Array.isArray(prior)) throw Error('invalid-instagram-ai-outbox');
  const changed=new Set(active.map(c=>canonicalInstagramPostKey(c.url)));
  const retained=[...work.outgoing().map(row=>row.deal),...prior]
    .filter(d=>!changed.has(canonicalInstagramPostKey(d.url)))
    .map(({_discoveryWork,...deal})=>deal);
  const validated=partitionInstagramAiDeals(dedupeDeals(retained),{config:CONFIG},{now:outputTime,moderation});
  const moderationFilter = identifyInstagramCandidates([...preModerationDeals,...validated.deals],prior,moderation);
  const finalDeals = moderationFilter.deals;
  const admitted=new Map(finalDeals.map(deal=>[canonicalInstagramPostKey(deal.url),deal]));
  for(const old of work.outgoing()) if(changed.has(old.key) || !admitted.has(old.key)) work.park(old,'evidence-recheck');
  for(const candidate of active) {
    if(screened.has(candidate)) continue;
    const key=canonicalInstagramPostKey(candidate.url), row=ready.get(key);
    const reason=candidate.rejectionReason || '';
    if(admitted.has(key)) work.stage(row,admitted.get(key));
    else if(waiting.has(candidate)) work.defer(row,['submitted','uncertain'].includes(row.model?.status)
      ?'model-receipt-pending':'model-pending');
    else if(row.model?.response?.confidence<0.58)work.defer(row,'uncertain-model');
    else if(!postSignal(candidate) || !parsePubDate(candidate)?.date || /(?:aelter|älter) als/i.test(reason)) work.defer(row,'original-needed');
    else if(reason) work.close(row,reason);
    else work.defer(row,'verification-required');
  }
  const processing=work.checkpoint();
  const lastUpdated = outputTime.toISOString();
  const payload = {
    lastUpdated,
    source: 'instagram-ai-agent',
    totalDeals: finalDeals.length,
    deals: finalDeals,
  };
  const report = {
    lastUpdated,
    runProvenance: githubRunProvenance(),
    config: {
      ...CONFIG,
      aiEnabled: Boolean(CONFIG.aiEnabled && process.env.OPENAI_API_KEY),
      openAiKeyPresent: Boolean(process.env.OPENAI_API_KEY),
    },
    instagramAuth: instagramRuntimeAuthSummary(),
    watchlistAccounts: accounts.length,
    discoveredCandidates: candidates.length,
    processing,modelPending:waiting.size+priorModelHolds,retainedDeals:validated.deals.length,
    beforeKnownPostFilter: stats.discoveredCandidates,
    knownPostsSkipped: stats.knownPostsSkipped,
    acceptedDeals: finalDeals.length,
    recognizedFromPreviousOutput: moderationFilter.recognized,
    acceptedBeforeModeration: preModerationDeals.length,
    outputQuarantine: admission.quarantine,
    heuristicAccepted: heuristicDeals.length,
    heuristicAcceptedBeforeAi: heuristicDealsBeforeAi.length,
    heuristicVetoedByAi: heuristicDealsBeforeAi.filter(deal=>!screenedUrls.has(canonicalInstagramPostKey(deal.url))).length - heuristicDeals.length,
    ...(process.env.META_INSTAGRAM_STRONG_OFFER==='enforce' && {strongOfferText:{
      review:aiCandidates.length,
      deferred:[...screened.values()].filter(route=>route==='defer').length,
      rejected:[...screened.values()].filter(route=>route==='reject').length,
    }}),
    aiFreshnessVetoesIgnored: candidates.filter((candidate) => candidate.aiFreshnessVetoIgnored).length,
    aiAccepted: aiResult.deals.length,
    aiRescueCandidates: aiCandidates.filter((candidate) => candidate.aiRescueAttempt).length,
    aiRescued: aiCandidates.filter((candidate) => candidate.aiRescueAttempt && !candidate.rejectionReason).length,
    aiUsage: aiResult.usage,
    aiHealth: aiResult.health || { status: 'not-used' },
    moderation: {
      removed: moderationFilter.removed.length,
      reasons: moderationCounts(moderationFilter.removed),
      removedDeals: moderationFilter.removed.slice(0, 40),
    },
    search: {
      ...stats.searchSchedule,
      enabled: CONFIG.searchEnabled,
      queries: stats.searchQueries,
      discovered: stats.searchDiscovered,
      errors: stats.searchErrors,
    },
    existingCandidates: stats.existingCandidates,
    tavilyIndexLeads: stats.tavilyIndexLeads,
    awaitingWebAccess: stats.awaitingWebAccess,
    localGraphOriginals: stats.localGraphOriginals,
    deferredWebLinks: deferredLinks(outputTime),
    seedUrls: stats.seedUrls,
    profileDiscovery: stats.profileDiscovery,
    previewErrors,
    previewFetch: previewErrors.stats,
    duplicateReview,
    webAccess: WEB_ACCESS.snapshot(),
    renderErrors,
    aiErrors: aiResult.errors,
    rejectionReasons: rejectionCounts(candidates),
    terminalRejected: buildTerminalRejectionHistory(candidates, finalDeals),
    freshRejected: freshRejectedCandidates(candidates),
    rejected: candidates
      .filter((candidate) => candidate.rejectionReason)
      .slice(0, 180)
      .map(summarizeCandidate),
  };

  writeJson(OUTPUT_PATH, payload);
  writeJson(REPORT_PATH, report);
  console.log(`Wrote ${finalDeals.length} deals to ${OUTPUT_PATH}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((error) => {
    console.error('instagram-ai-agent failed:', error);
    process.exit(1);
  });
}

export {
  buildHeuristicDeal,
  buildQualityScore,
  explicitOfferEnd,
  explicitOfferWindow,
  filterDealsRejectedByCandidates,
  freshnessRejectionReason,
  getRejectionReason,
  isTerminalRejection,
  makeCandidate,
  mergeAiDeal,
  parsePubDate,
  rankCandidatesForScan,
  resolveViennaEvidence,
  selectRotatingAccounts,
};
