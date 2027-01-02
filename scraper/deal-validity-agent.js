import { curatedMerchantTask, extractMerchantOfferCandidates, isReviewedMerchantHome, readMerchantHomeOffer } from './merchant-offer-discovery.js';
import { currentReviewedCampaign } from './reviewed-pending-campaigns.js';
import { verifyOfficialFoodDeal } from './power-food-verification.js';
import { verifyViennaFoodBenefit } from './vienna-food-benefits.js';
import { verifyCarrierBenefit } from './carrier-benefits.js';
import { isPendingScsOffer, WESTFIELD_SOURCE_REQUIRED } from './centre-offers.js';
import { hasFreshActiveAdEvidence } from './meta-ad-library-coverage.js';
import { currentOriginalOffer } from './current-original-offer.js';
import { currentPublicVoucherEvidence } from './current-public-voucher-evidence.js';
import { reviewedCommunityHeadline } from './reviewed-community-pages.js';
import { currentCommunityOffer, communityCurrentOfferChecks } from './community-current-offer.js';
import { verifyReviewedSocialOfficialOffer } from './reviewed-social-official-source.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { extractLowFoodPrice, getAdFoodBenefitRejection, getMetaNonOfferRejection, weakFoodPromotionReason } from './food-discovery-utils.js';
import { concreteFoodPhrase, consumerOfferAssessment, isVorteilsclubDeal, VORTEILSCLUB_REJECTION } from './deal-discovery-policy.js';
import { graphFoodPriceOffer } from './instagram-food-price-offers.js';
import { normalizeDealFacts, locationConflictReason } from './deal-factual-guards.js';
import { inspectDealContentQuality } from './deal-content-quality-utils.js';

import { campaignRangeText, inspectDealUrlHealth, mediaMarktCampaignPeriod, isVagueExpiry, matchingGraphOfferDays, matchingTimedOfferPeriod, parseExpiryShape, parseExplicitOfferPeriod, repairObservationExpiry, sparhamsterCouponRoundPath } from './expiry-utils.js';
import { parseConsecutiveOfferDays } from './explicit-offer-period.js';
import { hasReviewedOfferPeriod, hasReviewExpiry, isReviewExpirySource } from './offer-period-fields.js';
import { isHumanReviewedCommunity, resolveCommunityYearlessDate } from './community-review-utils.js';
import {
  canonicalInstagramPostKey,
  decodeInstagramShortcodeDate,
  getPublicationEvidence,
  getViennaEvidence as getStructuredViennaEvidence,
  usesInstagramCaptionHashtag,
} from './deal-evidence-utils.js';
import { hasOriginalViennaExclusion, originalViennaHashtag } from './vienna-hashtag-evidence.js';
import {
  extractActiveOfferWindow,
  hasRecurringOfferSchedule,
} from './instagram-ai-validity-utils.js';
import {
  getEditorialRoundupPromotionReason,
  getInboundForeignTravelPromotionReason,
  getInfrastructureOnlyPromotionReason,
  getLeadGenerationOnlyPromotionReason,
  getMembershipOnlyPromotionReason,
  getNonOfferContentReason,
  getNonGuaranteedPromotionReason,
} from './promotion-quality-utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const DEFAULT_REPORT_PATH = path.join(DOCS_DIR, 'deal-validity-report.json');
const DAY_MS = 24 * 60 * 60 * 1000;
const FUTURE_CLOCK_SKEW_MS = 10 * 60 * 1000;
const MAX_SOCIAL_POST_AGE_DAYS = 7;
const DEFAULT_EXTENDED_MAX_AGE_DAYS = 45;
const DEFAULT_CHURCH_WEEKDAY = 1; // Monday, aligned with the Churches Wien weekly workflow.
const EXCLUDED_SOURCE_PATTERNS = [
  { label: 'DieRestaurantWoche', hostPattern: /(^|\.)dierestaurantwoche\.at$/i, textPattern: /\b(die\s*restaurantwoche|restaurantwoche|culinarius\s+restaurant\s+week)\b/i },
  { label: 'Neotaste', hostPattern: /(^|\.)neotaste\.com$/i, textPattern: /\bneotaste\b/i },
  { label: 'TheFork', hostPattern: /(^|\.)thefork\.(at|com)$/i, textPattern: /\bthe\s*fork\b|\bthefork\b/i },
  { label: 'gastro.news', hostPattern: /(^|\.)gastro\.news$/i, textPattern: /\bgastro\.news\b|\bgastro\s+news\b/i },
  { label: '1000things Website', hostPattern: /(^|\.)1000things(?:magazine)?\.(?:at|com)$/i },
  { label: 'Tripadvisor', hostPattern: /(^|\.)tripadvisor\.[a-z.]+$/i, textPattern: /\btripadvisor\b/i },
  { label: 'Yelp', hostPattern: /(^|\.)yelp\.[a-z.]+$/i, textPattern: /\byelp\b/i },
  { label: 'Starbucks US Rewards', textPattern: /\bstarbucks\.com\/rewards\b/i },
];
const VIENNA_SIGNAL_PATTERN = /\b(wien|vienna)\b|(?:^|[^\d])(1(?:0[1-9]0|1[0-9]0|2[0-3]0))(?:\b|[^\d])/i;
const VIENNA_NEGATION_PATTERN = /\b(?:nicht|kein(?:e[rmns]?)?|au(?:ß|ss)erhalb)\s+(?:in\s+)?(?:wien|vienna)\b|\b(?:wien|vienna)\s+(?:ausgeschlossen|ausgenommen)\b|\b(?:von|au(?:ß|ss)erhalb)\s+(?:wien|vienna)\s+entfernt\b/i;
const AUSTRIA_SCOPE_PATTERN = /(?:österreich(?:weit)?|\boesterreich(?:weit)?|\baustria(?:n|wide)?|\bbundesweit|\blandesweit)\b/i;
const ONLINE_SCOPE_PATTERN = /\b(?:onlineshop|online[-\s]angebot|online\s+einlösbar|online\s+einloesbar|im\s+online[-\s]?shop|webshop|österreichweiter\s+versand|oesterreichweiter\s+versand)\b/i;
const UNCERTAIN_LOCATION_PATTERN = /\b(?:not specified|unknown|nicht angegeben|unbekannt|suggests?|vermutlich|wahrscheinlich|möglicherweise|moeglicherweise)\b/i;
const NON_VIENNA_PLACE_PATTERN = /\b(?:graz|salzburg|linz|innsbruck|klagenfurt|villach|st\.?\s*pölten|st\.?\s*poelten|eisenstadt|bregenz|baden|wels|münchen|munich|berlin|hamburg|zürich|zurich|gading\s+serpong|jakarta|los\s+angeles|san\s+(?:francisco|diego|jose)|new\s+york|chicago|miami|boston|seattle|houston|dallas|las\s+vegas|niederösterreich|niederoesterreich|burgenland|steiermark|kärnten|kaernten|tirol|vorarlberg|deutschland|germany|schweiz|switzerland|indonesien|indonesia|united\s+states|vereinigte\s+staaten|u\.?s\.?a\.?|america)\b/i;
const PLACE_BOUND_OFFER_PATTERN = /\b(?:museum|museen|theater|oper|konzert|concert|festival|festwochen|veranstaltung|event|ausstellung|führung|fuehrung|ticket|kino|schloss|zentrum|center|arena|steinbruch)\w*/i;
const VERIFIED_VIENNA_MEMBER_BENEFIT_PATTERN = /\b(?:belvedere|leopold\s+museum|kinodonnerstag)\b/i;
const SYNTHETIC_PUBLICATION_SOURCE_PATTERN = /(?:firecrawl.*(?:run|crawl)|agent(?:\s|[-_])?run|crawl(?:ed|er)?(?:\s|[-_])?(?:at|run|time)|scrap(?:ed|er)?(?:\s|[-_])?(?:at|run|time)|discovered(?:\s|[-_])?at|generated(?:\s|[-_])?at|fallback|current(?:\s|[-_])?time|workflow(?:\s|[-_])?run)/i;
const TRUSTED_PUBLICATION_SOURCE_PATTERN = /(?:url\.publicationdate|time\.datetime|rendered[-_. ]?time|post[-_. ]?(?:date|time|timestamp)|source[-_. ]?published[-_. ]?at|published[-_. ]?(?:at|time|date)|article:published_time|og:published_time|instagram[-_. ]?(?:graph|timestamp)|tiktok[-_. ]?(?:timestamp|video[-_. ]?id)|apify[-_. ]?(?:timestamp|taken[-_. ]?at)|meta(?:[-_. ][a-z]+){0,3}[-_. ](?:timestamp|created[-_. ]?time)|slack[-_. ]?(?:human[-_. ]?review|digest[-_. ]?validated[-_. ]?source[-_. ]?date))/i;
const SELF_SYNDICATED_IDENTITY_PATTERN = /^@?freefinder(?:\.at|wien)?$/i;
const SELF_SYNDICATED_TEXT_PATTERNS = [
  /\balle aktuellen bedingungen\b.{0,180}\bfreefinder\b/i,
  /\boriginal[- ]?link\b.{0,180}\b(?:direkt\s+)?in\s+freefinder\b/i,
];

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

function toDate(value) {
  const text = cleanText(value);
  if (!text) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function toIsoDate(value) {
  const date = value instanceof Date ? value : toDate(value);
  if (!date) return '';
  return date.toISOString().slice(0, 10);
}

function startOfUtcDay(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

const viennaDayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Vienna' });
const viennaDay = d => viennaDayFormat.format(d);
function isBeforeToday(isoDate, now) {
  const text = cleanText(isoDate);
  const dateOnly = text.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/)?.[1];
  if (!dateOnly) return false;
  return dateOnly < viennaDay(now);
}

function ageDays(date, now) {
  if (!(date instanceof Date)) return null;
  const sourceDay = startOfUtcDay(date);
  const today = startOfUtcDay(now);
  return Math.max(0, Math.floor((today.getTime() - sourceDay.getTime()) / DAY_MS));
}

function normalizeUrl(value) {
  const text = cleanText(value);
  return /^https?:\/\//i.test(text) ? text : '';
}

function hostnameFromUrl(value) {
  const url = normalizeUrl(value);
  if (!url) return '';
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function locationValueToText(value) {
  if (!value) return '';
  if (typeof value !== 'object' || Array.isArray(value)) return cleanText(value);
  return [
    value.name,
    value.address,
    value.streetAddress,
    value.city,
    value.postalCode,
    value.zip,
  ].map(cleanText).filter(Boolean).join(' ');
}

function hasReliableHealthPayload(health) {
  const status = Number(health?.status);
  return Boolean(
    health
    && !health.invalid
    && !health.transientError
    && !health.blockedByProtection
    && Number.isFinite(status)
    && status >= 200
    && status < 400
  );
}

function reliableContentHints(health) {
  return hasReliableHealthPayload(health) && health.contentHints && typeof health.contentHints === 'object'
    ? health.contentHints
    : {};
}

function reliableDateHints(health) {
  return hasReliableHealthPayload(health) && health.dateHints && typeof health.dateHints === 'object'
    ? health.dateHints
    : {};
}

function decodeTikTokVideoDate(value) {
  const url = normalizeUrl(value);
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (!/(^|\.)tiktok\.com$/i.test(parsed.hostname)) return null;
    const match = parsed.pathname.match(/\/video\/(\d{16,22})(?:\/|$)/i);
    if (!match) return null;
    const timestamp = Number(BigInt(match[1]) >> 32n) * 1000;
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime()) || date < new Date('2016-01-01T00:00:00.000Z') ? null : date;
  } catch {
    return null;
  }
}

function getEncodedSocialPublication(value) {
  const instagramDate = decodeInstagramShortcodeDate(value);
  if (instagramDate) {
    return { source: 'url.instagramShortcode', date: instagramDate, rank: 110 };
  }
  const tiktokDate = decodeTikTokVideoDate(value);
  if (tiktokDate) {
    return { source: 'url.tiktokVideoId', date: tiktokDate, rank: 110 };
  }
  return null;
}

function isSocialPostDeal(deal) {
  const signal = [
    deal.url,
    deal.source,
    deal.originSource,
    deal.id,
  ].map(cleanText).join(' ').toLowerCase();
  const hostname = hostnameFromUrl(deal.url);
  const facebookPostPath = (() => {
    if (!/(^|\.)facebook\.com$/i.test(hostname)) return false;
    try {
      const pathname = new URL(deal.url).pathname;
      return /\/(?:posts|videos|reel|watch)\/|\/(?:permalink|story)\.php(?:\/|$)|^\/ads\/library\/?$/i.test(pathname);
    } catch {
      return false;
    }
  })();
  return deal.originSource === 'Meta Ad Library API' || deal.source === 'Meta Anzeige'
    || /(^|[^\w])(tiktok|instagram)([^\w]|$)/i.test(signal)
    || /(^|\.)tiktok\.com$/i.test(hostnameFromUrl(deal.url))
    || /(^|\.)instagram\.com$/i.test(hostnameFromUrl(deal.url))
    || facebookPostPath;
}

function isCrawlerDeal(deal) {
  const signal = [
    deal.source,
    deal.originSource,
    deal.id,
    deal.sourceKeys,
    deal.evidenceSources,
  ].flat().map(cleanText).join(' ');
  return /\b(?:firecrawl|crawler|scraper|scanner|apify|tripadvisor)\b/i.test(signal)
    || /(^|\.)tripadvisor\./i.test(hostnameFromUrl(deal.url));
}

function isNewsAggregatorDeal(deal) {
  const signal = [deal.url, deal.source, deal.originSource, deal.id].map(cleanText).join(' ');
  return /\bgoogle\s+news(?:\s+rss)?\b|\bnews\.google\.com\b|\bvorteilsportal\b|\bvpr-/i.test(signal);
}

function isSharedBenefitPageDeal(deal) {
  const signal = [deal.source, deal.originSource, deal.url, deal.id].map(cleanText).join(' ');
  return /\bmember-benefits-scraper\b|\bwienmobil\s+vorteilswelt\b|\bvorteilsclub\b|\bdrei\s+plus\b|\böamtc\b|\boeamtc\b/i.test(signal);
}

function isLegacyFirecrawlDeal(deal) {
  const signal = [deal.source, deal.originSource, deal.id, deal.sourceKeys, deal.evidenceSources]
    .flat()
    .map(cleanText)
    .join(' ');
  return /\bfirecrawl\b/i.test(signal);
}

function getDealSignalText(deal, health = null) {
  const contentHints = reliableContentHints(health);
  return [
    deal.id,
    deal.brand,
    deal.title,
    deal.description,
    deal.category,
    deal.type,
    deal.source,
    deal.originSource,
    deal.distance,
    locationValueToText(deal.location),
    deal.ort,
    deal.address,
    deal.city,
    deal.postalCode,
    deal.url,
    health?.finalUrl,
    contentHints.title,
    contentHints.description,
  ].map(cleanText).filter(Boolean).join(' ');
}

function isSelfSyndicatedSocialDeal(deal, health = null) {
  const identities = [
    deal.brand,
    deal.ownerUsername,
    deal.instagramHandle,
    deal.username,
  ].map(cleanText).filter(Boolean);
  if (identities.some((value) => SELF_SYNDICATED_IDENTITY_PATTERN.test(value))) return true;
  const signal = [
    getDealSignalText(deal, health),
    deal.caption,
    deal.evidence?.textSample,
    deal.evidence?.offerDateSignal,
  ].map(cleanText).filter(Boolean).join(' ');
  return SELF_SYNDICATED_TEXT_PATTERNS.some((pattern) => pattern.test(signal));
}

function getExcludedSourceMatch(deal, health = null) {
  const signal = getDealSignalText(deal, health);
  const hosts = [deal.url, health?.finalUrl].map(hostnameFromUrl).filter(Boolean);
  return EXCLUDED_SOURCE_PATTERNS.find((entry) => {
    if (entry.textPattern?.test(signal)) return true;
    return entry.hostPattern ? hosts.some((host) => entry.hostPattern.test(host)) : false;
  }) || null;
}

function hasViennaSignalInText(value) {
  return VIENNA_SIGNAL_PATTERN.test(cleanText(value));
}

function hasMissingLocation(deal) {
  return Array.isArray(deal.missingFields) && deal.missingFields.includes('Ort');
}

function hasViennaEvidence(deal, health = null) {
  const contentHints = reliableContentHints(health);
  const strongLocationText = [
    deal.address,
    locationValueToText(deal.location),
    deal.ort,
    deal.city,
    deal.postalCode,
    hasMissingLocation(deal) ? '' : deal.distance,
  ].map(cleanText).filter(Boolean).join(' ');

  if (VIENNA_NEGATION_PATTERN.test(strongLocationText)) return false;
  if (hasViennaSignalInText(strongLocationText)) return true;

  const contextText = [
    deal.brand,
    deal.title,
    deal.description,
    deal.brand,
    deal.url,
    health?.finalUrl,
    contentHints.title,
    contentHints.description,
  ].map(cleanText).filter(Boolean).join(' ');

  return !VIENNA_NEGATION_PATTERN.test(contextText) && hasViennaSignalInText(contextText);
}

function hasNonViennaPostalCode(value) {
  // A calendar year in an offer date is not an Austrian postal code.
  // Bare address postcodes (including 20xx) must still remain conflicting.
  const locationText = cleanText(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    // A year can also occur in prose or attached to a calendar hashtag.
    // Keep unlabelled four-digit values and explicit address postcodes.
    .replace(/\b(?:jahr(?:es)?|year|silvester|neujahr|jahreswechsel|new[ -]?year)[\s_-]*20\d{2}\b/gi, ' ')
    .replace(/\b20\d{2}-\d{2}-\d{2}(?=T|\b)/gi, ' ')
    .replace(/\b[0-3]?\d[./][01]?\d[./]20\d{2}\b/g, ' ')
    .replace(/\b(?:janner|jaenner|januar|january|jan|februar|february|feb|marz|maerz|march|mar|april|apr|mai|may|juni|june|jun|juli|july|jul|august|aug|september|sept?|oktober|october|okt|oct|november|nov|dezember|december|dez|dec)\.?\s+20\d{2}\b/gi, ' ');
  const matches = locationText.match(/(?:^|\D)(\d{4})(?=\D|$)/g) || [];
  return matches.some((match) => {
    const postalCode = Number(match.replace(/\D/g, ''));
    const isViennaPostalCode = postalCode >= 1010 && postalCode <= 1230 && postalCode % 10 === 0;
    return postalCode >= 1000 && postalCode <= 9999 && !isViennaPostalCode;
  });
}

// An address "bei Wien" can include a collector's default city. Check the
// actual postcode before either label can be used as evidence for Vienna.
export function hasViennaAreaConflict(deal) {
  const location = [deal.address, locationValueToText(deal.location), deal.ort, deal.postalCode,
    deal.zip, deal.city, deal.distance].map(cleanText).filter(Boolean).join(' ');
  const nearby = /\b(?:bei|nahe|n(?:ä|ae)he(?: von)?|gro(?:ß|ss)raum|umgebung(?: von)?|near) (?:wien|vienna)\b|\bwien[ -]umgebung\b/i;
  const copy = [deal.title, deal.description].map(cleanText).join(' ');
  if (!nearby.test(location) && !nearby.test(copy)) return false;
  // Also catch a venue quoted only in the offer. Do not treat arbitrary
  // numbers in its terms (years, prices, coupon codes) as postcodes.
  const quotedPlace = copy.match(/\b[2-9]\d{3} \p{Lu}[\p{L}-]{1,40}[^.!?\n]{0,40}/gu) || [];
  if (!hasNonViennaPostalCode(location)
    && !(hasNonViennaPostalCode(copy) && quotedPlace.some(place => nearby.test(place)))) return false;
  if (/\b1(?:0[1-9]|1\d|2[0-3])0 (?:wien|vienna)\b/i.test(location)) return false;
  const scope = [copy, deal.distance].map(cleanText).join(' ');
  return !(ONLINE_SCOPE_PATTERN.test(scope) && /(?:österreichweit|oesterreichweit|bundesweit|austria[- ]wide)\b/i.test(scope));
}

function isVerifiedViennaMemberBenefit(deal) {
  const source = [deal.source, deal.originSource].map(cleanText).join(' ');
  const partner = [deal.brand, deal.title].map(cleanText).join(' ');
  return /\b(?:member-benefits-scraper|drei\s+plus)\b/i.test(source)
    && VERIFIED_VIENNA_MEMBER_BENEFIT_PATTERN.test(partner);
}

function isViennaOriginFlight(deal) {
  const source = [deal.source, deal.originSource, deal.id].map(cleanText).join(' ');
  const route = [deal.title, deal.description, deal.url].map(cleanText).join(' ');
  const trustedFlightSource = /\b(?:flights?\s+vienna|flights-vienna-scraper)\b/i.test(source)
    || (deal.flight && typeof deal.flight === 'object');
  return trustedFlightSource
    && /(?:\boriginIata=VIE\b|\b(?:roundtrip|hin\s*&?\s*zurück|return)\b[^.!?]{0,80}\b(?:wien|vienna|VIE)\b|\b(?:wien|vienna|VIE)\b[^.!?]{0,80}\b(?:roundtrip|hin\s*&?\s*zurück|return)\b)/i.test(route);
}

function isExplicitlyUsableInVienna(deal, health = null, now = new Date()) {
  const contentHints = reliableContentHints(health);
  const verifiedLocationText = [
    deal.address,
    locationValueToText(deal.location),
    deal.ort,
    deal.city,
    deal.postalCode,
  ].map(cleanText).filter(Boolean).join(' ');
  let strongLocationText = [
    deal.address,
    locationValueToText(deal.location),
    deal.ort,
    deal.city,
    deal.postalCode,
    hasMissingLocation(deal) ? '' : deal.distance,
  ].map(cleanText).filter(Boolean).join(' ');
  let contextText = [
    deal.brand,
    deal.title,
    deal.description,
    deal.evidence?.textSample,
    contentHints.title,
    contentHints.description,
  ].map(cleanText).filter(Boolean).join(' ');
  const currentVoucher = currentPublicVoucherEvidence(deal, health, now);
  if (currentVoucher?.scope === 'AT-except-Linz') {
    // This current, exact voucher explicitly includes Austrian restaurants.
    // Keep every other location/conflict signal and keep the full public copy;
    // only its source-confirmed excluded city is not a positive venue claim.
    contextText = contextText.replace(/\b(?:außer|ausser|ausgenommen)(?:\s+im)?(?:\s+VAPIANO)?\s+Linz\b/gi, ' ');
    strongLocationText = strongLocationText.replace(/\b(?:außer|ausser|ausgenommen)(?:\s+im)?(?:\s+VAPIANO)?\s+Linz\b/gi, ' ');
    if (NON_VIENNA_PLACE_PATTERN.test(strongLocationText) || hasNonViennaPostalCode(strongLocationText)) return false;
  }
  const allText = `${strongLocationText} ${contextText}`.trim();

  if (VIENNA_NEGATION_PATTERN.test(allText)) return false;
  if (isViennaOriginFlight(deal)) return true;
  if (hasViennaAreaConflict(deal)) return false;
  if (hasViennaSignalInText(verifiedLocationText)) return true;
  if (NON_VIENNA_PLACE_PATTERN.test(contextText) && !hasViennaSignalInText(contextText)) return false;
  if (hasViennaSignalInText(strongLocationText)) return true;

  const structuredCity = cleanText(deal.city || (deal.location && typeof deal.location === 'object' ? deal.location.city : ''));
  const explicitOnlineLocation = /^(?:online|online[-\s]?shop|webshop)$/i.test(strongLocationText);
  const conflictingStructuredCity = structuredCity
    && !hasViennaSignalInText(structuredCity)
    && !AUSTRIA_SCOPE_PATTERN.test(structuredCity)
    && !ONLINE_SCOPE_PATTERN.test(structuredCity)
    && !/^(?:online|online[-\s]?shop|webshop)$/i.test(structuredCity);
  const conflictingLocation = VIENNA_NEGATION_PATTERN.test(allText)
    || hasNonViennaPostalCode(strongLocationText)
    || NON_VIENNA_PLACE_PATTERN.test(strongLocationText)
    || conflictingStructuredCity;
  if (conflictingLocation) return false;
  if (hasViennaSignalInText(contextText)) return true;
  if (NON_VIENNA_PLACE_PATTERN.test(contextText)) return false;
  if (currentVoucher?.scope === 'AT-except-Linz') return true;
  if (isVerifiedViennaMemberBenefit(deal)) return true;
  if (PLACE_BOUND_OFFER_PATTERN.test(contextText)) return false;

  const nationwide = (AUSTRIA_SCOPE_PATTERN.test(allText) && !UNCERTAIN_LOCATION_PATTERN.test(allText))
    || explicitOnlineLocation
    || ONLINE_SCOPE_PATTERN.test(contextText);
  return nationwide;
}

function hasSubstantiveSocialEvidence(deal, health = null) {
  const contentHints = reliableContentHints(health);
  return [
    deal.description,
    deal.evidence?.textSample,
    deal.offerText,
    contentHints.description,
  ].map(cleanText).some((value) => value.length >= 12);
}

function getUnsubstantiatedSocialFallbackReason(deal, health = null) {
  const source = [deal.source, deal.originSource, deal.id].map(cleanText).join(' ');
  if (!/\b(?:instagram|tiktok)[-\s]?(?:deals[-\s]?)?(?:scanner|scraper)\b/i.test(source)) return '';
  if (hasSubstantiveSocialEvidence(deal, health)) return '';

  const title = cleanText(deal.title);
  const brand = cleanText(deal.brand);
  if (/^(?:gratis|kostenlos|free)\s+(?:eintritt|entry)\s+(?:bei|at)\s+@[a-z0-9._-]+$/i.test(title)) {
    return 'kein konkretes Angebot: unbelegter generischer Social-Scanner-Titel';
  }
  if (/^(?:vorreservierung|reservierung|rabatt|gutschein|aktion|angebot|gratis|kostenlos)\b|\b\d{1,2}\s*%\b/i.test(brand)) {
    return 'kein konkretes Angebot: fehlerhaft erzeugter Social-Scanner-Titel';
  }
  return '';
}

function getMalformedAggregatorReason(deal) {
  const source = [deal.source, deal.originSource, deal.url].map(cleanText).join(' ');
  if (!/\bgutscheine\.at\b/i.test(source)) return '';
  const brand = cleanText(deal.brand);
  const offerText = [deal.title, deal.description].map(cleanText).join(' ');
  if (/^rabatt\s+(?:auf|bei)\b|^gutschein\s+exklusiv\b/i.test(brand)) {
    return 'kein konkretes Angebot: fehlerhaft gelesener Gutscheine.at-Händler';
  }
  if (/\bWolt\b[^.!?]{0,80}\bDyson\b|\bDyson\b[^.!?]{0,80}\bWolt\b/i.test(offerText)) {
    return 'kein konkretes Angebot: vermischte Gutscheine.at-Angebote';
  }
  return '';
}

function getEditorialPriceListingReason(deal, health = null) {
  const finalUrl = cleanText(health?.finalUrl || deal.url);
  if (!/https?:\/\/(?:www\.)?wienuncovered\.com\//i.test(finalUrl)) return '';
  const text = [deal.title, deal.description, deal.offerText].map(cleanText).join(' ');
  const explicitPromotion = /(?:\b\d{1,2}\s*%\s*(?:rabatt|off)?\b|\b1\s*[+&]\s*1\b|\b2\s*(?:für|fuer|for)\s*1\b|\b(?:gratis|kostenlos|gutschein|coupon|rabatt|aktion|happy\s*hour|statt)\b|\b(?:pay\s+what\s+you\s+want|zahl\w*\s+was\s+du\s+willst)\b)/i;
  return explicitPromotion.test(text)
    ? ''
    : 'redaktioneller Preis-/Restauranttipp statt zeitlich belegter Aktion';
}

function getOfferEvidenceBlocks(deal, health = null) {
  const contentHints = reliableContentHints(health);
  const title = cleanText(deal.title);
  const source = [deal.source, deal.originSource].map(cleanText).join(' ');
  const generatedSocialTitle = /\b(?:tiktok|instagram)[-\s]?(?:deals[-\s]?)?(?:scanner|scraper)\b/i.test([
    deal.source,
    deal.originSource,
  ].map(cleanText).join(' ')) && /\b(?:angebot|deal)$/i.test(title);
  const usableTitle = generatedSocialTitle || /^@?[a-z0-9._-]+\s+(?:angebot|deal)$/i.test(title) ? '' : title;
  const description = cleanText(deal.description);
  const syntheticDescription = /\b(?:apify|meta instagram business discovery)\b/i.test(source)
    && /^(?:1\s*\+\s*1|gratis|rabatt|aktuell(?:es|er)?)[-\s]+angebot\s+bei\b/i.test(description);
  return [
    usableTitle,
    syntheticDescription ? '' : description,
    deal.metaGraphCaption,
    deal.metaGraphOcrText,
    deal.evidence?.textSample,
    deal.offerText,
    /^(?:gratis|kostenlos\w*|free)$/iu.test(cleanText(deal.promotionEvidence)) ? '' : deal.promotionEvidence,
    deal.evidence?.mediaEvidence?.ocrText,
    deal.evidence?.mediaEvidence?.ai?.offerText,
    contentHints.title,
    contentHints.description,
  ].map(cleanText).filter(Boolean);
}

function getOfferText(deal, health = null) {
  return getOfferEvidenceBlocks(deal, health).join(' ');
}

function hasLowProductPrice(value, reviewedCommunity = false) {
  const text = cleanText(value);
  // Extend only human-reviewed intake; discovery keeps its existing vocabulary.
  const product = `(?:pizza|döner|doener|doner|kebab|kebap|dürüm|dueruem|burger|kaffee|coffee|espresso|latte|matcha|drink|cocktail|bier|spritzer|taco|wrap|falafel|croissant|baklava|cannoli|tiramisu|sushi|bowl|menü|menue${reviewedCommunity ? '|punsch' : ''})`;
  const amount = '(\\d{1,2}(?:[.,]\\d{1,2})?)';
  const patterns = [
    new RegExp(`\\b${product}\\b[^.!?]{0,24}\\b(?:um|ab|für|fuer)\\s*(?:je\\s*)?€\\s*${amount}(?![\\d.,])`, 'gi'),
    new RegExp(`\\b${product}\\b[^.!?]{0,24}\\b(?:um|ab|für|fuer)\\s*(?:je\\s*)?${amount}\\s*(?:€(?!\\w)|euro\\b|eur\\b)`, 'gi'),
    new RegExp(`€\\s*${amount}(?![\\d.,])\\s*${product}\\b`, 'gi'),
    new RegExp(`${amount}\\s*(?:€(?!\\w)|euro\\b|eur\\b)\\s*${product}\\b`, 'gi'),
  ];
  return patterns.some((pattern) => [...text.matchAll(pattern)].some((match) => (
    Number(String(match[1]).replace(',', '.')) <= 5
  )));
}

function getConcreteOfferDecision(deal, health = null, reviewedCommunity = false) {
  // A bare signup CTA stays a non-offer even when the destination's generic
  // page preview advertises unrelated discounts. Actual candidate terms win.
  const ownOfferText = getOfferText(deal);
  const bareSignup = /\b(?:(?:jetzt|hier)\s+)?(?:gratis|kostenlos|kostenfrei|free)\s+(?:anmelden|registrieren|sign[ -]?up)\b/gi;
  if (bareSignup.test(ownOfferText)
    && !ownOfferText.replace(bareSignup, '').replace(/[\s.!,:;|–-]+/g, '')) {
    return { concrete: false, reason: 'Anmeldung/Registrierung ohne eigenständigen Vorteil' };
  }
  // A contradictory original is a hold even if a future end date was parsed.
  // Never combine price fragments across fields or across products in a flyer.
  for (const raw of [deal.title,deal.description,deal.metaGraphCaption,deal.caption,deal.evidence?.textSample]) {
    const part = cleanText(raw);
    if (/\b(?:aktion|angebot)\s+(?:(?:ist|bereits)\s+){0,2}(?:beendet|abgelaufen)\b/iu.test(part))
      return {concrete:false,reason:'Aktion laut Angebotstext beendet oder abgelaufen'};
    const prices = part.match(/(?:^|[^\d.,])(\d{1,4}(?:[.,]\d{1,2})?)\s*€\s+statt\s+(\d{1,4}(?:[.,]\d{1,2})?)\s*€/iu);
    if (prices && (part.match(/€/gu) || []).length === 2
      && Number(prices[1].replace(',','.')) >= Number(prices[2].replace(',','.')))
      return {concrete:false,reason:'kein Preisvorteil im direkten Preisvergleich'};
  }
  const offerBlocks = getOfferEvidenceBlocks(deal, health);
  const offerText = offerBlocks.join(' ');
  const isMetaAd = deal.originSource === 'Meta Ad Library API' || ['Instagram Anzeige', 'Meta Anzeige'].includes(deal.source);
  let hasAdFoodBenefit = false;
  if (isMetaAd && deal.evidence?.foodBenefitRequired !== false) {
    // Use saved creative text, not a generic Ad Library page preview that could
    // accidentally supply unrelated food words to an old pending candidate.
    const foodRejection = getAdFoodBenefitRejection(deal.description || deal.title);
    if (foodRejection) return { concrete: false, reason: `Food-Werbung ohne konkreten Essens-/Getraenkevorteil (${foodRejection})` };
    hasAdFoodBenefit = true;
  }
  const socialFallbackReason = getUnsubstantiatedSocialFallbackReason(deal, health);
  if (socialFallbackReason) return { concrete: false, reason: socialFallbackReason };
  const malformedAggregatorReason = getMalformedAggregatorReason(deal);
  if (malformedAggregatorReason) return { concrete: false, reason: malformedAggregatorReason };
  const nonOfferContentReason = getNonOfferContentReason(offerText);
  if (nonOfferContentReason) return { concrete: false, reason: nonOfferContentReason };
  const editorialListingReason = getEditorialPriceListingReason(deal, health);
  if (editorialListingReason) return { concrete: false, reason: editorialListingReason };
  const graphPrice = graphFoodPriceOffer(deal);
  const weakFoodReason = graphPrice?.kind !== 'comparison' && weakFoodPromotionReason(offerText);
  if (weakFoodReason) return { concrete: false, reason: weakFoodReason };
  const nonGuaranteedPromotionReason = getNonGuaranteedPromotionReason(offerText);
  if (nonGuaranteedPromotionReason) return { concrete: false, reason: nonGuaranteedPromotionReason };
  const infrastructurePromotionReason = getInfrastructureOnlyPromotionReason(offerText);
  if (infrastructurePromotionReason) return { concrete: false, reason: infrastructurePromotionReason };
  const editorialRoundupPromotionReason = getEditorialRoundupPromotionReason(offerText, offerBlocks);
  if (editorialRoundupPromotionReason) return { concrete: false, reason: editorialRoundupPromotionReason };
  const inboundTravelPromotionReason = getInboundForeignTravelPromotionReason(offerText);
  if (inboundTravelPromotionReason) return { concrete: false, reason: inboundTravelPromotionReason };
  const membershipPromotionReason = getMembershipOnlyPromotionReason(offerText);
  if (membershipPromotionReason) return { concrete: false, reason: membershipPromotionReason };
  const leadGenerationPromotionReason = getLeadGenerationOnlyPromotionReason(offerText);
  if (leadGenerationPromotionReason) return { concrete: false, reason: leadGenerationPromotionReason };

  const recommendationLanguage = /\b(?:favou?rite|lieblings(?:restaurant|lokal|platz|spot|ort)|summer\s+spot|things\s+to\s+do|must[-\s]?visit|guide|tipps?|vibe|empfehl\w*|recommend\w*|save\s+(?:this|and)|send\s+this)\b/i;
  const explicitPromotionBeyondGenericFree = /(?:\b\d+\s*%|\b1\s*[+&]\s*1\b|\b2\s*(?:für|fuer|for)\s*1\b|\b(?:rabatt|gutschein|coupon|deal|aktion|angebot|special|happy\s*hour)\b|\b(?:statt|nur\s+heute|today\s+only)\b|\b(?:gratis|kostenlos|free)\s+(?:zu|zum|bei|with)\b|\b(?:nur|only|um|für|fuer|for)\s+\d{1,3}(?:[,.]\d{1,2})?\s*(?:€(?!\w)|euro\b|eur\b))/i;
  if (recommendationLanguage.test(offerText) && !explicitPromotionBeyondGenericFree.test(offerText) && !extractLowFoodPrice(offerText) && !hasAdFoodBenefit) {
    return { concrete: false, reason: 'allgemeine Empfehlung/Gratis-Event statt konkreter Aktion' };
  }
  const genericFreeEvent = /(?:\b(?:gratis|kostenlos|kostenfrei|free)\s+(?:eintritt|entry)\b[^.!?]{0,80}\b(?:festival|veranstaltung|event)\b|\b(?:festival|veranstaltung|event)\b[^.!?]{0,80}\b(?:gratis|kostenlos|kostenfrei|free)\s+(?:eintritt|entry)\b)/i;
  const eventPromotionMechanism = /\b(?:aktion|deal|rabatt|gutschein|coupon|1\s*[+&]\s*1|nur\s+heute|today\s+only|mitglieder|members|code)\b/i;
  if (genericFreeEvent.test(offerText) && !eventPromotionMechanism.test(offerText)) {
    return { concrete: false, reason: 'allgemeine Empfehlung/Gratis-Event statt konkreter Aktion' };
  }
  const genericFreeListing = /\b(?:amount\s+of|so\s+many|viele|zahlreiche)\s+(?:free|gratis|kostenlose\w*)\s+(?:events?|veranstaltungen?)\b|\bfree\s+events?\s+happening\s+all\s+the\s+time\b/i;
  if (genericFreeListing.test(offerText)) {
    return { concrete: false, reason: 'allgemeine Empfehlung/Gratis-Event statt konkreter Aktion' };
  }

  const shippingSignal = /\b(?:(?:gratis|kostenlos(?:e[rmns]?|en)?|free)\s+(?:lieferung|versand|zustellung|shipping|delivery)|(?:lieferung|versand|zustellung|shipping|delivery)\s+(?:gratis|kostenlos|free))\b/i;
  const auxiliary = /\b(?:gratis|kostenlos\w*|free)[ -]?(?:wlan|wifi|newsletter)\b/giu;
  const withoutShipping = offerText.replace(auxiliary,' ')
    .replace(/\b(?:(?:gratis|kostenlos(?:e[rmns]?|en)?|free)\s+(?:lieferung|versand|zustellung|shipping|delivery)|(?:lieferung|versand|zustellung|shipping|delivery)\s+(?:gratis|kostenlos|free))(?:\s+(?:in|nach|innerhalb)\s+[^.!?,;]{0,60})?/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const offerEvidenceText = withoutShipping
    .replace(/\b(?:gluten|sugar|zucker|alcohol|alkohol|dairy|lactose|laktose|cruelty|fat|caffeine|koffein)[-\s]?free\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const concreteOfferPatterns = [
    /(?:\b(?:rabatt|spare(?:n)?|save|minus|off)\b[^.!?]{0,20}\b\d{1,2}\s*%|\b\d{1,2}\s*%\s*(?:rabatt|off|günstiger|guenstiger|auf\b|weniger|on\s+top|extra))/i,
    /\b(?:1\s*[+&]\s*1|2\s*(?:für|fuer|zum\s+preis\s+von)\s*1(?![.,]\d|\s*(?:€|eur|\$))|buy\s+one\s+get\s+one|bogo)\b/i,
    /\b(?:gratis|kostenlos(?:e[rmns]?|en)?|kostenfrei|umsonst|geschenkt|free)\b/i,
    /\b(?:eintritt\s+(?:kostenlos|kostenfrei)|free\s+entry)\b/i,
    /\b(?:rabatt|gutschein|coupon|deal|aktion|angebot|special|happy\s*hour|sparen|ersparnis|ermäßig\w*|ermaessig\w*|reduziert|preisnachlass|sonderpreis|testabo)\b/i,
    /\b(?:zahl(?:e|en)?\s+was\s+du\s+willst|pay\s+what\s+you\s+want)\b/i,
    /\b(?:statt|nur)\s*(?:€\s*)?\d+(?:[.,]\d{1,2})?\s*(?:€|euro)?\b/i,
    /(?:€\s*)?\d+(?:[.,]\d{1,2})?\s*(?:€|euro)?\s+statt\b/i,
  ];
  const concrete = concreteOfferPatterns.some((pattern) => pattern.test(offerEvidenceText))
    // Both sizes and the price relationship must be in the same source
    // sentence. Neither a smaller pizza nor two disconnected sizes qualify.
    || offerBlocks.some(block => {
      const upgrade = block.match(/\bPizza\s+(?:in\s+)?([1-6]\d)\s*cm\s+zum\s+Preis\s+der\s+([1-6]\d)(?:er\b|\s*cm\b)/iu);
      return upgrade && +upgrade[1] > +upgrade[2] && !/\b(?:kein\w*|nicht|aufpreis|zuschlag)\b/iu.test(block);
    })
    || offerBlocks.some(block => block.split(/[.!?;]+/u).some(clause =>
      /\b(?:freie[rnm]\s+eintritt|eintritt\s+frei)\b/iu.test(clause)
      && !/\b(?:kein\w*|nicht|nie|entfällt|verlos\w*|gewinn\w*|abgelaufen|beendet)\b/iu.test(clause)))
    || concreteFoodPhrase(deal)
    || Boolean(graphPrice)
    || hasAdFoodBenefit
    || Boolean(extractLowFoodPrice(offerEvidenceText))
    || hasLowProductPrice(offerEvidenceText, reviewedCommunity)
    || (isViennaOriginFlight(deal)
      && /\b(?:hin\s*&?\s*zurück|roundtrip|return)\b[^.!?]{0,100}\bab\s*(?:€\s*)?\d+(?:[.,]\d{1,2})?/i.test(offerEvidenceText));
  if (!concrete && shippingSignal.test(offerText)) {
    return { concrete: false, reason: 'nur Gratis-Lieferung/Versand, kein eigentlicher Deal' };
  }
  if (!concrete) {
    return { concrete: false, reason: 'kein konkretes Angebot erkennbar' };
  }
  return { concrete: true, reason: '' };
}

function getRelativeOfferDecision(deal, selectedPublication, now, options = {}) {
  if (!selectedPublication?.date || options.activeValidity || options.recurring) return { blocked: false };
  const source = options.health?.approvalSourceEvidence;
  const text = hasReliableHealthPayload(options.health) && source?.sourceUrl === deal.url
    && !source.blockingReason && cleanText(source.caption)
    ? getOfferText(deal, { ...options.health, contentHints: { description: source.caption } })
    : getOfferText(deal, options.health);
  const mentionsToday = /\b(?:heute|today|tonight)\b/i.test(text)
    && !/\b(?:ab\s+heute|starting\s+today|from\s+today)\b/i.test(text);
  const oneDayOffer = mentionsToday && /\b(?:gratis|kostenlos|free\s+entry|free|rabatt|aktion|deal|special)\b/i.test(text);
  if (!oneDayOffer) return { blocked: false };

  const publicationDay = viennaDay(selectedPublication.date);
  const today = viennaDay(now);
  if (!publicationDay || publicationDay >= today) return { blocked: false };
  return {
    blocked: true,
    reason: `relative Kurz-Aktion abgelaufen (${publicationDay})`,
  };
}

function hasExactGraphViennaHashtag(deal, graphEvidence, now) {
  const postKey = canonicalInstagramPostKey(deal.url);
  const post = postKey && graphEvidence instanceof Map ? graphEvidence.get(postKey) : null;
  if (!post || post.postKey !== postKey || canonicalInstagramPostKey(post.url) !== postKey
      || post.sourcePublishedAtSource !== 'instagram-graph-timestamp' || !cleanText(post.mediaId)
      || post.isRepost === true || post.blockingReason) return false;
  if ([deal.evidence?.mediaId,deal.metaGraphMediaId].some(id=>id && String(id)!==String(post.mediaId))) return false;
  if (post.ownerUsername && [deal.evidence?.username,deal.ownerUsername].some(owner=>
    owner && cleanText(owner).replace(/^@/,'').toLowerCase()!==cleanText(post.ownerUsername).toLowerCase())) return false;
  const publishedAt = Date.parse(post.sourcePublishedAt);
  const verifiedAt = Date.parse(post.verifiedAt);
  if (!(publishedAt <= verifiedAt && verifiedAt <= +now)) return false;
  const place=[deal.address,deal.ort,deal.postalCode,deal.zip,deal.city,locationValueToText(deal.location)]
    .map(cleanText).filter(Boolean).join(' ');
  if (hasNonViennaPostalCode(place) || NON_VIENNA_PLACE_PATTERN.test(place)) return false;
  const caption = cleanText(post.caption);
  return Boolean(originalViennaHashtag(caption))
    && !/\b(?:repost|regram|throwback|rückblick|rueckblick)\b/i.test(caption)
    && !hasOriginalViennaExclusion(caption)
    && !hasNonViennaPostalCode(caption)
    && !locationConflictReason({ ...deal, metaGraphCaption: caption });
}

function hasSocialViennaEvidence(deal, context = {}) {
  if (hasViennaAreaConflict(deal)) return false;
  const structured = getStructuredViennaEvidence(deal, {
    registryUsernames: context.registryUsernames,
  });
  if (structured.hasViennaEvidence) return true;

  // For social posts a display/default value such as `distance: "Wien"` is
  // not evidence. If no structured evidence exists, require the post content
  // itself to name Vienna or a Vienna postcode.
  let postText = [
    deal.description,
    deal.evidence?.textSample,
  ].map(cleanText).filter(Boolean).join(' ');
  if (usesInstagramCaptionHashtag(deal)) {
    postText = postText.replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ').replace(/#[\p{L}\p{M}\p{N}_.-]+/gu, ' ');
    if (hasOriginalViennaExclusion(postText)) return false;
  }
  if (VIENNA_NEGATION_PATTERN.test(postText)
      || hasNonViennaPostalCode(postText)
      || NON_VIENNA_PLACE_PATTERN.test(postText)) return false;
  return hasViennaSignalInText(postText) || hasExactGraphViennaHashtag(deal, context.graphEvidence, context.now);
}

function isChurchServiceDeal(deal) {
  const signal = [
    deal.category,
    deal.source,
    deal.originSource,
    deal.title,
    deal.description,
  ].map(cleanText).join(' ').toLowerCase();

  return /\b(gottesdienste?|freikirche|freikirchen|church service|service times)\b/i.test(signal);
}

function shouldAllowChurchThisRun(now, options = {}) {
  const configured = Number(options.churchWeekday ?? process.env.DEAL_VALIDITY_CHURCH_WEEKDAY ?? DEFAULT_CHURCH_WEEKDAY);
  const weekday = Number.isFinite(configured) ? configured : DEFAULT_CHURCH_WEEKDAY;
  return startOfUtcDay(now).getUTCDay() === weekday;
}

function reviewedCommunityClockCalendar(deal, literal, now) {
  const review = deal.communityDateReview, lifecycle = deal.pipelineLifecycle;
  const reviewedAt = Date.parse(review?.at), decisionAt = Date.parse(lifecycle?.manualDecisionAt);
  const publishedAt = Date.parse(lifecycle?.publishedAt), approvedAt = Date.parse(deal.approvedAt);
  // Public records legitimately omit reviewer IDs. Their existing publication
  // provenance can retain a reviewed period without reconstructing an identity.
  const publishedReview = lifecycle?.manualDecision === 'approved' && Number.isFinite(publishedAt)
    && Number.isFinite(approvedAt) && approvedAt >= reviewedAt && publishedAt >= approvedAt
    && publishedAt <= now.getTime() + FUTURE_CLOCK_SKEW_MS;
  if ((!isHumanReviewedCommunity(deal) && !publishedReview)
    || deal.id !== `community:${deal.submissionId}` || deal.originSource !== 'community-submission'
    || lifecycle?.manualDecision !== 'approved' || !Number.isFinite(reviewedAt) || !Number.isFinite(decisionAt)
    || reviewedAt > decisionAt || decisionAt > now.getTime() + FUTURE_CLOCK_SKEW_MS
    || review?.yearAnchoredToSubmission !== true || cleanText(review.literal) !== literal || deal.communityApprovalIssue
    || deal.expirySource !== 'slack.community-human-review' || deal.expiresSource !== 'slack.community-human-review'
    || !['single', 'range'].includes(deal.expiryKind)) return null;
  const iso = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && toIsoDate(value) === value;
  const dates = deal.expiryKind === 'single' ? [deal.validOn] : [deal.validFrom, deal.validUntil];
  if (!dates.every(iso) || (deal.expiryKind === 'single' ? deal.validFrom || deal.validUntil : deal.validOn || dates[0] > dates[1])
    || deal.expires !== dates.at(-1) || deal.dateConfidence !== 'high') return null;
  // Verify the existing initial year anchor, without producing any date.
  const submittedAt = toDate(deal.submittedAt);
  if (!submittedAt || reviewedAt < submittedAt.getTime()
    || dates.some(date => {
      const [, month, day] = date.split('-').map(Number);
      return resolveCommunityYearlessDate(day, month, submittedAt) !== date;
    })) return null;
  const calendarToken = /\b(\d{1,2})\.(\d{1,2})(?:\.(20\d{2}))?\.?/g;
  const tokens = [...literal.matchAll(calendarToken)];
  if (tokens.length !== dates.length || tokens.some((token, index) => {
    const [year, month, day] = dates[index].split('-').map(Number);
    return +token[1] !== day || +token[2] !== month || token[3] && +token[3] !== year;
  })) return null;
  // This is a dated clock literal, not a weekly schedule or an unknown period.
  // Compare only with the already reviewed ISO dates; never infer a new year.
  const clock = /\b(?:[01]?\d|2[0-3]):[0-5]\d\b/g;
  if (!clock.test(literal) || literal.replace(calendarToken, '').replace(clock, '')
    .replace(/\b(?:am|um|uhr|nur|von|vom|bis|und)\b/gi, '').replace(/[\s,;:&–—-]/g, '')) return null;
  return {kind: deal.expiryKind, validOn: deal.validOn || '', validFrom: deal.validFrom || '', validUntil: deal.validUntil || '',
    confidence: 'high', evidenceSource: 'slack.community-human-review'};
}

function collectExpiryCandidates(deal, health, now, graphDays) {
  const candidates = [];
  const reviewedPeriod = hasReviewedOfferPeriod(deal);
  const add = (source, raw, shape = null, rank = 50) => {
    const text = cleanText(raw);
    const offerWindow = !shape && text ? extractActiveOfferWindow(text, { now }) : null;
    const parsedShape = shape || (offerWindow ? {
      kind: offerWindow.kind,
      raw: offerWindow.evidence || text,
      validFrom: offerWindow.startDate?.toISOString().slice(0, 10) || '',
      validUntil: offerWindow.endDate?.toISOString().slice(0, 10) || '',
      confidence: 'medium',
    } : (text ? parseExpiryShape(text, {
      now,
      contextText: [deal.title, deal.description, deal.category, deal.type].filter(Boolean).join(' '),
    }) : null));
    if (!parsedShape) return;
    candidates.push({
      source,
      raw: text || cleanText(parsedShape.raw),
      kind: cleanText(parsedShape.kind),
      validOn: cleanText(parsedShape.validOn),
      validFrom: cleanText(parsedShape.validFrom),
      validUntil: cleanText(parsedShape.validUntil),
      confidence: cleanText(parsedShape.confidence),
      evidenceSource: cleanText(parsedShape.evidenceSource),
      expires: cleanText(parsedShape.expires),
      rank,
    });
  };

  const rawDealExpiry = deal.expires || deal.expiresOriginal || deal.end_date || deal.validity_date || '';
  const rawExpiryProvenance = deal.expiresSource || deal.expirySource || deal.expiryKind;
  const reviewExpiry = hasReviewExpiry(deal) && !reviewedPeriod;
  const structuredEnd = toIsoDate(deal.validUntil);
  const matchesStructuredEnd = Boolean(structuredEnd && toIsoDate(rawDealExpiry) === structuredEnd);
  // Central may replace the source label with deal.structured while retaining
  // the review-ttl kind. A separately sourced terminal still takes precedence.
  const weakReviewTtl = reviewExpiry
    && (isReviewExpirySource(rawExpiryProvenance) || !structuredEnd || matchesStructuredEnd);
  const literal = cleanText(deal.expiresOriginal || deal.expiryDisplayText);
  const literalShape = parseExpiryShape(literal, { now });
  const explicitLiteralYear = /\b20\d{2}\b/.test(literal);
  if (reviewedPeriod && literal && literalShape.kind !== 'unknown'
      && (explicitLiteralYear || literalShape.kind === 'recurring')
      && (!deal.communityDateReview || parseExplicitOfferPeriod(literal) || literalShape.kind === 'recurring')) {
    const calendar = literalShape.kind === 'recurring' && !literalShape.validOn && !literalShape.validFrom && !literalShape.validUntil
      ? reviewedCommunityClockCalendar(deal, literal, now) : null;
    add('deal.reviewed-period', literal, calendar || literalShape, 105);
  }
  const flightDepartureAsExpiry = isViennaOriginFlight(deal)
    && /^\s*(?:abflug|departure|hinflug)\b/i.test(cleanText(rawDealExpiry));
  if (!flightDepartureAsExpiry) {
    const directOfferWindow = cleanText(rawDealExpiry)
      ? extractActiveOfferWindow(rawDealExpiry, { now })
      : null;
    const directExpiryShape = directOfferWindow
      ? {
          kind: directOfferWindow.kind,
          raw: directOfferWindow.evidence || cleanText(rawDealExpiry),
          validFrom: directOfferWindow.startDate?.toISOString().slice(0, 10) || '',
          validUntil: directOfferWindow.endDate?.toISOString().slice(0, 10) || '',
          confidence: 'medium',
        }
      : (cleanText(rawDealExpiry)
          ? parseExpiryShape(rawDealExpiry, {
              now,
              // A dated event title can turn a bare date into a single-day
              // offer. Free-form description words such as "heute" must not
              // reinterpret an otherwise explicit end date.
              contextText: [deal.title, deal.category, deal.type].filter(Boolean).join(' '),
            })
          : null);
    const rawShape = weakReviewTtl && directExpiryShape
      ? { ...directExpiryShape, kind: 'review-ttl', confidence: 'low' }
      : directExpiryShape;
    add('deal.expires', rawDealExpiry, rawShape, weakReviewTtl ? 30 : 50);
  }

  const offerTiming = deal.evidence?.offerTiming;
  if (offerTiming && (offerTiming.validFrom || offerTiming.validUntil || offerTiming.recurring)) {
    add('deal.evidence.offerTiming', offerTiming.matchedText || deal.evidence?.offerDateSignal || '', {
      kind: offerTiming.kind || (offerTiming.recurring ? 'recurring' : 'end'),
      raw: offerTiming.matchedText || deal.evidence?.offerDateSignal || '',
      validFrom: toIsoDate(offerTiming.validFrom),
      validUntil: toIsoDate(offerTiming.validUntil),
      confidence: 'high',
    }, 95);
  }

  if (deal.validOn || deal.validFrom || deal.validUntil) {
    const structuredReviewTtl = reviewExpiry
      && (matchesStructuredEnd || [deal.expirySource, deal.expiryKind].some(isReviewExpirySource));
    const structuredKind = deal.expiryKind || (deal.validOn ? 'single' : deal.validUntil ? 'end' : 'start');
    add('deal.structured', deal.expiryDisplayText || deal.expires || '', {
      kind: structuredReviewTtl ? 'review-ttl' : structuredKind,
      raw: deal.expiryDisplayText || deal.validUntil || deal.validOn || deal.expires || '',
      validOn: deal.validOn || '',
      validFrom: deal.validFrom || '',
      validUntil: deal.validUntil || '',
      confidence: structuredReviewTtl ? 'low' : deal.dateConfidence || '',
      evidenceSource: deal.communityDateReview && deal.expirySource === 'slack.community-human-review'
        ? deal.expirySource : '',
    }, structuredReviewTtl ? 40 : 90);
  }

  const hints = reliableDateHints(health);
  const contentHints = reliableContentHints(health);
  const manualPeriod = deal.communityDateReview || [deal.slackEditedFields, deal.liveEditedFields].flatMap(fields => Array.isArray(fields) ? fields : [])
    .some(field => /date|datum|valid|expir|ablauf|zeitraum/i.test(field));
  const addSocialWindow = (source, window, confidence, rank) => {
    if (!window) return;
    const validFrom = toIsoDate(window.startDate);
    const validUntil = toIsoDate(window.endDate);
    // The legacy "gültig am" heuristic stops after the first token. Never
    // truncate a proven Graph pair when re-reading the same caption.
    if (graphDays && window.kind === 'single' && validUntil === graphDays.validFrom) {
      if (source === 'deal.caption.offer-window') return;
      const pair = parseConsecutiveOfferDays(contentHints.title, { referenceDate: deal.sourcePublishedAt });
      if (pair?.validFrom === graphDays.validFrom && pair.validUntil === graphDays.validUntil) return;
    }
    // A start is useful for display, but does not disprove a separately
    // established end. It may replace an internal review deadline only.
    if (!validUntil && (window.kind !== 'start' || !validFrom
      || candidates.some(candidate => candidate.kind !== 'review-ttl' && (candidate.validOn || candidate.validUntil)))) return;
    const raw = window.kind === 'start' ? `Ab ${validFrom}` : window.evidence;
    add(source, raw, { kind: window.kind, raw, validFrom, validUntil, confidence }, rank);
  };
  if (isSocialPostDeal(deal) && !manualPeriod) {
    const captionWindow = extractActiveOfferWindow([deal.title, deal.description, deal.metaGraphCaption,
      deal.evidence?.textSample].filter(Boolean).join(' '), { now, pubDate: deal.sourcePublishedAt || deal.pubDate });
    addSocialWindow('deal.caption.offer-window', captionWindow, 'high', 94);
  }
  if (isSocialPostDeal(deal) && !manualPeriod && cleanText(contentHints.title)) {
    const contentWindow = extractActiveOfferWindow(contentHints.title, {
      now,
      pubDate: deal.sourcePublishedAt || deal.pubDate || deal.postTimestamp,
    });
    addSocialWindow('url.contentHints.title', contentWindow, 'url', 98);
  }
  const hintEvidence = cleanText(hints.targetDateEvidence);
  const hintRaw = cleanText(hints.targetDateRaw);
  const explicitHintLanguage = /\b(?:gültig|gueltig|einlösbar|einloesbar|aktion|angebot|deal|nur)\s+(?:bis|am|ab)\b|\b(?:endet|beendet|deadline|valid\s+until|until\s+further\s+notice)\b/i.test(hintRaw);
  const structuredHint = hintEvidence === 'structured-data'
    || /(?:validthrough|enddate|startdate|availabilityends|availabilitystarts)/i.test(cleanText(hints.targetDateSource));
  const trustedTargetHint = hintEvidence === 'explicit-phrase' || explicitHintLanguage || structuredHint;
  if (!isViennaOriginFlight(deal) && trustedTargetHint && (hints.validOn || hints.validFrom || hints.validUntil)) {
    add('url.dateHints', hints.targetDateRaw || hints.validOn || hints.validUntil || hints.validFrom, {
      kind: hints.targetDateKind || (hints.validOn ? 'single' : (hints.validUntil ? 'end' : 'start')),
      raw: hints.targetDateRaw || '',
      validOn: hints.validOn || '',
      validFrom: hints.validFrom || '',
      validUntil: hints.validUntil || '',
      confidence: 'url',
    }, 100);
  }

  return candidates.filter((candidate) => candidate.validOn || candidate.validFrom || candidate.validUntil || candidate.kind === 'recurring');
}

function confidenceRank(value) {
  const confidence = cleanText(value).toLowerCase();
  if (confidence === 'high' || confidence === 'url') return 3;
  if (confidence === 'medium') return 2;
  if (confidence === 'low') return 1;
  return 0;
}

function isAfterToday(isoDate, now) {
  const text = cleanText(isoDate);
  const dateOnly = text.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/)?.[1];
  if (dateOnly) return dateOnly > viennaDay(now);
  const timestamp = Date.parse(text);
  return Number.isFinite(timestamp) && timestamp > now.getTime();
}

function getExpiryDecision(expiryCandidates, now, deal) {
  const ranked = [...expiryCandidates].sort((left, right) => {
    const rankDifference = Number(right.rank || 0) - Number(left.rank || 0);
    if (rankDifference) return rankDifference;
    const confidenceDifference = confidenceRank(right.confidence) - confidenceRank(left.confidence);
    if (confidenceDifference) return confidenceDifference;
    const rightTerminal = Date.parse(right.validUntil || right.validOn || '') || 0;
    const leftTerminal = Date.parse(left.validUntil || left.validOn || '') || 0;
    return rightTerminal - leftTerminal;
  });
  const selected = ranked[0] || null;
  if (!selected) return { blocked: false, candidate: null };

  const timedPeriod = selected.kind !== 'review-ttl' && (!hasReviewExpiry(deal) || hasReviewedOfferPeriod(deal))
    && matchingTimedOfferPeriod(deal.expiresOriginal || deal.expiryDisplayText,
      selected.validFrom, selected.validUntil || selected.validOn);
  const sourceClosesAt = timedPeriod?.expires || '';
  const terminal = sourceClosesAt || selected.expires;
  const result = { source: selected.source, candidate: selected, sourceClosesAt };
  const expired = (terminal && Date.parse(terminal) <= now.getTime())
    || (selected.validOn && isBeforeToday(selected.validOn, now))
    || (selected.validUntil && isBeforeToday(selected.validUntil, now));
  if (expired) {
    return {
      blocked: true,
      reason: `abgelaufen (${selected.validOn || selected.validUntil})`,
      ...result,
    };
  }

  const startsOn = selected.validFrom || selected.validOn || '';
  if (startsOn && isAfterToday(startsOn, now)) {
    return {
      blocked: false,
      warning: `startet am ${startsOn}`,
      ...result,
    };
  }
  return { blocked: false, ...result };
}

function isTrustedPublicationSource(value) {
  const source = cleanText(value);
  if (/^(?:deal\.)?meta-ad-delivery-start$/.test(source)) return true;
  return Boolean(source)
    && !SYNTHETIC_PUBLICATION_SOURCE_PATTERN.test(source)
    && TRUSTED_PUBLICATION_SOURCE_PATTERN.test(source);
}

function getPublicationCandidates(deal, health, options = {}) {
  const dateHints = reliableDateHints(health);
  const candidates = [];
  const add = (source, value, rank = 50) => {
    const date = toDate(value);
    if (!date) return;
    candidates.push({
      source,
      iso: date.toISOString(),
      date,
      rank,
    });
  };

  if (!options.ignoreUrlPublicationDate && !options.socialPost) {
    add('url.publicationDate', dateHints.publicationDate, 100);
  }
  const encodedSocial = getEncodedSocialPublication(deal.url);
  if (encodedSocial) {
    add(encodedSocial.source, encodedSocial.date, encodedSocial.rank);
  }

  if (options.socialPost) {
    const publicationEvidence = getPublicationEvidence(deal);
    if (publicationEvidence.publicationEvidenceRank >= 4
        && !SYNTHETIC_PUBLICATION_SOURCE_PATTERN.test(publicationEvidence.sourcePublishedAtSource)) {
      add(
        `deal.${publicationEvidence.sourcePublishedAtSource || publicationEvidence.field || 'postTimestamp'}`,
        publicationEvidence.sourcePublishedAt,
        105,
      );
    }
  }

  const freshnessSensitive = Boolean(options.freshnessSensitive);
  const sourcePublishedAtSource = cleanText(
    deal.sourcePublishedAtSource
      || deal.sourceDateSource
      || deal.evidence?.sourcePublishedAtSource
  );
  if (!freshnessSensitive || isTrustedPublicationSource(sourcePublishedAtSource)) {
    add(
      `deal.${sourcePublishedAtSource || 'sourcePublishedAt'}`,
      deal.sourcePublishedAt || deal.source_published_at || deal.evidence?.sourcePublishedAt,
      90,
    );
  }

  const pubDateSource = cleanText(deal.pubDateSource);
  if (!freshnessSensitive || isTrustedPublicationSource(pubDateSource)) {
    add(`deal.${pubDateSource || 'pubDate'}`, deal.pubDate, 80);
  }

  if (freshnessSensitive) {
    return candidates;
  }
  add('deal.createdAt', deal.createdAt, 30);
  add('deal.submittedAt', deal.submittedAt, 25);
  add('deal.lastUpdated', deal.lastUpdated, 20);
  add('deal.discoveredAt', deal.discoveredAt, 10);
  return candidates;
}

function hasRecurringSchedule(deal, expiryCandidates = []) {
  const text = [
    deal.title,
    deal.description,
    deal.expires,
    deal.expiryDisplayText,
    deal.evidence?.offerDateSignal,
    deal.evidence?.textSample,
    ...expiryCandidates.map((candidate) => candidate.raw),
  ].map(cleanText).filter(Boolean).join(' ');
  return Boolean(deal.evidence?.offerTiming?.recurring) || hasRecurringOfferSchedule(text);
}

function hasActiveExplicitValidity(deal, expiryDecision, now) {
  if (expiryDecision.blocked || !expiryDecision.candidate) return false;
  const candidate = expiryDecision.candidate;
  const terminalDate = candidate.validUntil || candidate.validOn || '';
  if (candidate.kind === 'recurring') return false;
  const structuredValidity = Number(candidate.rank || 0) >= 90;
  const rawHasExplicitYear = /\b20\d{2}\b/.test(candidate.raw);
  const rawConfidence = confidenceRank(deal.dateConfidence) >= 2;
  const firecrawlDeal = isLegacyFirecrawlDeal(deal);
  if (!structuredValidity && !(candidate.source === 'deal.expires' && rawHasExplicitYear && (rawConfidence || firecrawlDeal))) {
    return false;
  }
  if (candidate.kind === 'ongoing' && candidate.validFrom) {
    const dateOnly = cleanText(candidate.validFrom).slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(dateOnly) && dateOnly <= viennaDay(now);
  }
  if (!terminalDate) return false;
  const dateOnly = cleanText(terminalDate).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(dateOnly) && dateOnly >= viennaDay(now);
}

function getFreshnessDecision(publicationCandidates, maxAgeDays, now, options = {}) {
  const extendedBy = options.activeValidity
    ? 'ausdrücklich noch aktive Gültigkeit'
    : (options.recurring ? 'wiederkehrender Zeitplan' : '');
  if (publicationCandidates.length === 0) {
    if (options.requireDate && options.activeValidity) {
      return {
        blocked: false,
        warning: 'kein verlässliches Quell-/Post-Datum; zugelassen: ausdrücklich noch aktive Gültigkeit',
        selected: null,
        ageDays: null,
      };
    }
    return {
      blocked: Boolean(options.requireDate),
      reason: options.requireDate
        ? (options.socialPost
            ? 'kein echtes Social-Post-Datum gefunden'
            : 'kein verlässliches Quell-/Post-Datum gefunden')
        : '',
      warning: 'kein Quell-/Post-Datum gefunden',
      selected: null,
    };
  }

  const selected = [...publicationCandidates].sort((left, right) => (
    Number(right.rank || 0) - Number(left.rank || 0)
    || right.date.getTime() - left.date.getTime()
  ))[0];

  if (selected.date.getTime() > now.getTime() + FUTURE_CLOCK_SKEW_MS) {
    return {
      blocked: true,
      reason: `Quell-/Post-Datum liegt in der Zukunft (${toIsoDate(selected.date)})`,
      selected,
      ageDays: null,
    };
  }

  const age = ageDays(selected.date, now);
  const currentSource = options.currentOfficialOffer ? 'aktueller offizieller Angebotsseite'
    : options.currentPublicVoucher ? 'aktueller öffentlicher Gutscheinseite' : '';
  if (age !== null && age > maxAgeDays && currentSource) {
    return { blocked: false, selected, ageDays: Number(age.toFixed(1)),
      warning: `Ursprüngliches Quelldatum bleibt ${toIsoDate(selected.date)}; identisches Angebot auf ${currentSource} erneut bestätigt` };
  }
  if (age !== null && age > maxAgeDays) {
    if (extendedBy && age <= options.extendedMaxAgeDays) {
      return {
        blocked: false,
        warning: `Post ist ${age} Tage alt; zugelassen wegen ${extendedBy}`,
        selected,
        ageDays: Number(age.toFixed(1)),
      };
    }
    return {
      blocked: true,
      reason: extendedBy && age > options.extendedMaxAgeDays
        ? `älter als ${options.extendedMaxAgeDays} Tage trotz ${extendedBy} (${toIsoDate(selected.date)})`
        : `älter als ${maxAgeDays} Tage (${toIsoDate(selected.date)})`,
      selected,
      ageDays: Number(age.toFixed(1)),
    };
  }

  return {
    blocked: false,
    selected,
    ageDays: Number(ageDays(selected.date, now).toFixed(1)),
  };
}

function summarizeUrlHealth(health) {
  if (!health) return 'nicht geprüft';
  if (health.invalid) return `ungültig: ${health.reason || 'URL ungültig'}`;
  if (health.transientError) return `unklar: ${health.reason || 'temporärer URL-Fehler'}`;
  if (health.status) return `HTTP ${health.status}`;
  return 'geprüft';
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Number.isFinite(concurrency) ? Math.max(1, Math.floor(concurrency)) : 1;
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function inspectUrlWithCache(url, cache, options) {
  if (!url) {
    return { invalid: true, reason: 'fehlende Ziel-URL' };
  }
  if (cache.has(url)) return cache.get(url);
  const inspector = options.inspectDealUrlHealth || inspectDealUrlHealth;
  const pending = Promise.resolve().then(() => inspector(url, options));
  cache.set(url, pending);
  try {
    const health = await pending;
    cache.set(url, health);
    return health;
  } catch (error) {
    if (cache.get(url) === pending) cache.delete(url);
    throw error;
  }
}

function buildPublicValidationMeta(decision) {
  return {
    status: decision.allowed ? (decision.warnings.length ? 'warning' : 'ok') : 'blocked',
    checkedAt: decision.checkedAt,
    reasons: decision.reasons,
    warnings: decision.warnings,
    sourceDate: decision.sourceDate,
    sourceDateSource: decision.sourceDateSource,
    sourceAgeDays: decision.sourceAgeDays,
    expiryDate: decision.expiryDate,
    expirySource: decision.expirySource,
    urlStatus: decision.urlStatus,
    finalUrl: decision.finalUrl,
  };
}

async function validateDeal(deal, context) {
  const now = context.now;
  deal = normalizeDealFacts(deal);
  const checkedAt = new Date().toISOString();
  const url = normalizeUrl(deal.url);
  if (isVorteilsclubDeal(deal)) {
    const decision = {
      allowed: false, checkedAt, reasons: [`Entdeckungsfilter (${VORTEILSCLUB_REJECTION})`], warnings: [],
      sourceDate: '', sourceDateSource: '', sourceAgeDays: null, expiryDate: '', expirySource: '',
      urlStatus: 'not-checked', finalUrl: url,
    };
    return { deal: { ...deal, validity: buildPublicValidationMeta(decision) }, decision };
  }
  repairObservationExpiry(deal, { now });
  const reviewedCommunity = context.communityApproval === true && isHumanReviewedCommunity(deal);
  // Only explicitly reviewed community offers may omit a link. A supplied
  // malformed/dead link still runs through the regular validation gates.
  const reviewedWithoutLink = reviewedCommunity && !String(deal.url || '').trim()
    && [deal.brand, deal.title, deal.distance || deal.address].every(value => String(value || '').trim());
  const reviewedOfficial = await verifyReviewedSocialOfficialOffer(deal, {
    ...context.reviewedSocialOfficialOptions, approvalContext: context.communityApproval,
    now, cache: context.officialFoodCache,
  });
  const viennaFood = await verifyViennaFoodBenefit(deal, { now, cache: context.officialFoodCache, fetchPage: context.fetchViennaBenefitPage });
  const verifiedBenefit = viennaFood || await verifyCarrierBenefit(deal, { now, cache: context.officialFoodCache, fetchPage: context.fetchCarrierBenefitPage });
  // This source already has a strict, paced fetcher with a persistent pause.
  // Do not issue an unpaced generic probe ahead of its own source guard.
  const health = reviewedOfficial ? (reviewedOfficial.health || { finalUrl: url, dateHints: {}, contentHints: {} })
    : verifiedBenefit ? { finalUrl:url,dateHints:{},contentHints:{},...(verifiedBenefit.ok ? {ok:true,status:200} : {}) } : reviewedWithoutLink
    ? { reason: 'Community-Angebot ohne Link manuell freigegeben', dateHints: {}, contentHints: {} }
    : await inspectUrlWithCache(url, context.urlCache, context.urlOptions);
  const reviewedHome = context.communityApproval && isReviewedMerchantHome(deal);
  const curatedMerchant = reviewedHome || deal.originSource === 'vienna-merchant-website'
    && (curatedMerchantTask(url) || curatedMerchantTask(deal.evidence?.sourceUrl));
  // Proof must come from this run's exact offer card on the reviewed merchant page.
  // Neither a saved candidate nor a date elsewhere on the page confirms availability.
  const homeRow = reviewedHome && health.merchantOffers?.find(row => row.id === deal.id);
  if (homeRow && !deal.editedInSlack && !deal.slackFormEditTs && !deal.liveEditedAt
    && !deal.slackEditedFields?.length && !deal.liveEditedFields?.length && !deal.address
    && !deal.postalCode && !deal.city && !deal.ort && !deal.location && !deal.coordinates
    && !deal.latitude && !deal.longitude && (!deal.distance || deal.distance === 'Ort prüfen')
    && health.checkedAt === now.toISOString() && !health.invalid && !health.blockedByProtection
    && !health.transientError && health.status === 200 && health.finalUrl === url
    && homeRow.url === url && homeRow.title === deal.title && homeRow.description === deal.description
    && homeRow.evidence.contentHash === deal.evidence?.contentHash) {
    deal = {...deal,address:homeRow.address,postalCode:'1220',city:'Wien',distance:homeRow.address};
  }
  const merchantMatch = curatedMerchant && health.status === 200 && !health.invalid && !health.transientError
    && health.finalUrl === url && health.checkedAt === now.toISOString()
    && deal.evidence?.source === 'official-merchant-page' && deal.evidence.sourceUrl === url
    && health.merchantOffers?.find(row => row.id === deal.id && row.brand === deal.brand
      && row.title === deal.title && row.description === deal.description && row.address && row.address === deal.address
      && row.evidence?.contentHash && row.evidence.contentHash === deal.evidence?.contentHash
      && row.url === deal.url
      && ['validOn', 'validFrom', 'validUntil'].every(field => !deal[field] || deal[field] === row[field]));
  const officialFood = verifiedBenefit || await verifyOfficialFoodDeal(deal, { now, cache: context.officialFoodCache, fetchPage: context.fetchOfficialFoodPage });
  if (officialFood?.ok) {
    // Restore extracted facts before checking and forwarding the candidate.
    // Caller-supplied location or dates cannot survive an evidence refresh.
    for (const field of ['validOn', 'validFrom', 'validUntil', 'expires', 'address', 'city', 'distance']) {
      deal = { ...deal, [field]: officialFood.deal[field] };
    }
  }
  if (verifiedBenefit?.ok && deal.carrierProvider) {
    deal = { ...deal, type:verifiedBenefit.deal.type, category:verifiedBenefit.deal.category,
      carrierOfferKey:verifiedBenefit.deal.carrierOfferKey, needsReview:true,
      missingFields:[...new Set([...(deal.missingFields || []),...(verifiedBenefit.deal.missingFields || [])])],
      reviewMissingFields:verifiedBenefit.deal.reviewMissingFields };
  }
  // A live, exact merchant block supplies its own dates. Page-level dates may
  // refer to a different offer or the original creation of an evergreen page.
  const communityCurrentOffer = reviewedCommunity && currentCommunityOffer(deal, health, now);
  if (context.communityApproval && communityCurrentOffer) deal = reviewedCommunityHeadline(deal, communityCurrentOffer);
  if (reviewedCommunity && !communityCurrentOffer) {
    const checks = communityCurrentOfferChecks(deal, health, now);
    if (checks) console.log('Community current-offer checks:', JSON.stringify(checks));
  }
  const evidenceHealth = officialFood?.ok || merchantMatch || communityCurrentOffer ? { ...health, dateHints: {} } : health;
  const excludedSource = getExcludedSourceMatch(deal, health);
  const socialPostDeal = isSocialPostDeal(deal);
  const selfSyndicatedSocialDeal = socialPostDeal && isSelfSyndicatedSocialDeal(deal, health);
  const newsAggregatorDeal = isNewsAggregatorDeal(deal);
  const sharedBenefitPageDeal = isSharedBenefitPageDeal(deal);
  const freshnessSensitive = socialPostDeal || newsAggregatorDeal || isCrawlerDeal(deal)
    || officialFood?.deal?.evidence?.extractionMethod === 'published-receipt-campaign';
  const expiryDeal = officialFood?.ok ? officialFood.deal : deal;
  const graphDays = matchingGraphOfferDays(expiryDeal);
  const expiryCandidates = collectExpiryCandidates(expiryDeal, evidenceHealth, now, graphDays);
  const expiry = getExpiryDecision(expiryCandidates, now, expiryDeal);
  const recurring = hasRecurringSchedule(deal, expiryCandidates);
  const activeValidity = hasActiveExplicitValidity(deal, expiry, now);
  const freshlyActiveAd = hasFreshActiveAdEvidence(deal, now);
  const currentOriginal = currentOriginalOffer(deal, now);
  const reviewedCampaign = context.communityApproval && currentReviewedCampaign(deal, health, now);
  const publicationCandidates = getPublicationCandidates(deal, health, {
    freshnessSensitive,
    ignoreUrlPublicationDate: sharedBenefitPageDeal || officialFood?.current === true || Boolean(merchantMatch),
    socialPost: socialPostDeal,
  });
  const couponPath = sparhamsterCouponRoundPath(url);
  const couponRound = !socialPostDeal && couponPath && couponPath === sparhamsterCouponRoundPath(health?.finalUrl)
    ? reliableDateHints(health).couponRound : null;
  const roundDate = toDate(couponRound?.updatedAt);
  const roundMatchesDeal = Boolean(couponRound?.validUntil
    && expiry.candidate?.validUntil === couponRound.validUntil
    && expiryCandidates.some(candidate => candidate.source.startsWith('deal.')
      && candidate.validUntil === couponRound.validUntil));
  if (roundDate && roundMatchesDeal) {
    // The original article date stays intact; only the matching round is fresh.
    publicationCandidates.push({ source: 'url.couponRoundUpdatedAt', date: roundDate, iso: roundDate.toISOString(), rank: 110 });
  }
  const freshnessMaxAgeDays = socialPostDeal
    ? Math.min(context.maxAgeDays, MAX_SOCIAL_POST_AGE_DAYS)
    : context.maxAgeDays;
  const freshness = getFreshnessDecision(publicationCandidates, freshnessMaxAgeDays, now, {
    // Crawler run timestamps are ignored, but an official non-social offer
    // page may legitimately have no publication date. Scraped social posts
    // still need a real platform timestamp, with a narrow current-original exception.
    requireDate: socialPostDeal || newsAggregatorDeal,
    socialPost: socialPostDeal,
    // A human-reviewed community offer with a concrete calendar window does
    // not need a platform post timestamp. Old dated social posts stay blocked.
    activeValidity: socialPostDeal
      ? freshlyActiveAd || Boolean(currentOriginal) || reviewedCampaign || reviewedOfficial?.ok || reviewedCommunity && !publicationCandidates.length && activeValidity
      : activeValidity,
    recurring: socialPostDeal ? false : recurring,
    currentOfficialOffer: !socialPostDeal && !newsAggregatorDeal && (Boolean(merchantMatch) || Boolean(communityCurrentOffer) || (deal.originSource === 'power-official-food'
      && officialFood?.ok === true && officialFood.currentOfferVerification?.checkedAt === now.toISOString())),
    currentPublicVoucher: !socialPostDeal && !newsAggregatorDeal ? currentPublicVoucherEvidence(deal, health, now) || reviewedCampaign : null,
    extendedMaxAgeDays: freshlyActiveAd ? 365 : currentOriginal ? 90 : reviewedOfficial?.ok ? 45 : context.extendedMaxAgeDays,
  });
  const relativeOffer = getRelativeOfferDecision(deal, freshness.selected, now, {
    activeValidity,
    health,
    recurring,
  });
  let offer = getConcreteOfferDecision(deal, health, reviewedCommunity);
  if (officialFood?.ok && offer.reason === 'kein konkretes Angebot erkennbar') offer = { concrete: true };
  const reasons = [];
  if (curatedMerchant && !merchantMatch) reasons.push('Offizielle Händleraktion auf der aktuellen Angebotsseite nicht bestätigt');
  if (deal.originSource === 'vienna-merchant-website' && !merchantMatch && !expiryCandidates.length && !recurring) {
    reasons.push('Aktionszeitraum auf Lokal-Website unklar');
  }
  if (couponRound && !roundMatchesDeal) reasons.push('Ablaufdatum passt nicht zur aktuellen Couponrunde der Quelle');
  const assessment = consumerOfferAssessment(deal);
  // An unresolved contradiction may reach a human review card, never the
  // app. Existing source/period checks decide genuinely unbounded offers.
  if (assessment.status === 'exclude'
      || (assessment.status === 'hold' && assessment.reason !== 'price-without-offer')
      || (context.communityApproval && assessment.status === 'review' && assessment.reason !== 'unknown-period')) {
    reasons.push(`Entdeckungsfilter (${assessment.reason})`);
  }
  const locationConflict = locationConflictReason(deal);
  if (locationConflict) reasons.push(locationConflict);
  if (/^Meta Instagram /i.test(String(deal.originSource || ''))) {
    const metaNonOffer = getMetaNonOfferRejection(deal.description || deal.title);
    if (metaNonOffer) reasons.push(`Kein konkreter Meta-Deal (${metaNonOffer})`);
  }
  const warnings = [];
  if (assessment.reason === 'offer-year-conflict') warnings.push(assessment.question);
  if (reviewedOfficial && !reviewedOfficial.ok) reasons.push(`Offizielle Vergleichsquelle nicht bestätigt (${reviewedOfficial.reason})`);
  if (reviewedOfficial?.ok) warnings.push('Bestehender manuell bestätigter Originalpost: identische Aktion und Wiener Standort im aktuellen offiziellen Homepage-Angebotssegment erneut bestätigt; ursprüngliches Postdatum unverändert');
  if (currentOriginal && currentOriginal.ageDays > 7) warnings.push('Älterer Originalpost: konkretes Aktionsende mit Jahr frisch über Graph bestätigt; keine automatische Freigabe');
  if (freshlyActiveAd) warnings.push('Aktive Meta-Anzeige frisch durch Meta bestätigt; Kampagnenstart bleibt unverändert, Ablauf und relative Aktionsdaten werden separat geprüft');
  if (reviewedCommunity && deal.communityApprovalIssue && !communityCurrentOffer) reasons.push(deal.communityApprovalIssue);
  if (communityCurrentOffer?.method === 'reviewed-community-page-v1') {
    warnings.push('Laufendes Angebot über die unveränderte offizielle Angebotsseite bestätigt. Kein Enddatum veröffentlicht.');
  } else if (communityCurrentOffer) warnings.push('Identisches Newsletter-Angebot auf offizieller Quelle aktuell bestätigt; kein öffentliches Ablaufdatum genannt. Persönliche Gutscheinbedingungen beachten.');
  if (officialFood && !officialFood.ok) reasons.push(officialFood.reason===WESTFIELD_SOURCE_REQUIRED
    ? `Offizielle Aktion nicht erneut bestätigt (${officialFood.reason}) – aktueller autorisierter Westfield-Angebotsbeleg fehlt`
    : `Offizielle Aktion nicht erneut bestätigt (${officialFood.reason})`);
  if (officialFood?.current) warnings.push('Aktueller Angebotsblock auf offizieller Anbieterseite erneut bestätigt; Abrufdatum ist kein Veröffentlichungsdatum');
  if (officialFood?.ok && deal.evidence?.media) warnings.push('Lokale Coupon-OCR: Produkt, Mengen, Bedingungen und Wiener Filialteilnahme am verlinkten Original vor Freigabe prüfen; kein garantierter OCR-Preis');

  const graphBlockingReason = cleanText(deal.metaGraphBlockingReason);
  if (graphBlockingReason && !(graphBlockingReason === 'post-too-old' && (currentOriginal || reviewedOfficial?.ok))) {
    reasons.push(`Meta-Graph-Widerspruch (${graphBlockingReason})`);
  }

  if (health?.invalid) {
    reasons.push(`URL ungültig (${health.reason || 'unbekannt'})`);
  } else if (health?.transientError) {
    warnings.push(`URL nicht eindeutig prüfbar (${health.reason || 'temporärer Fehler'})`);
  }

  if (excludedSource) {
    reasons.push(`ausgeschlossene Quelle (${excludedSource.label})`);
  }

  if (selfSyndicatedSocialDeal) {
    reasons.push('selbst syndizierter FreeFinder-Post');
  }

  const legacyFirecrawlDeal = isLegacyFirecrawlDeal(deal);
  const viennaConfirmed = Boolean(officialFood?.viennaBranchEvidence) || Boolean(reviewedOfficial?.ok) || (socialPostDeal && !legacyFirecrawlDeal
    ? hasSocialViennaEvidence(deal, context)
    : isExplicitlyUsableInVienna(deal, health, now));
  if (verifiedBenefit?.ok && verifiedBenefit.viennaVenue === true && verifiedBenefit.viennaBranchEvidence) {
    // Preserve the verified venue from the freshly read offer, not an implied
    // branch network. Keep the provider's eligibility and all review gates.
    warnings.push('Wiener Veranstaltungsort bestätigt. Berechtigung und Kontingent beim Anbieter prüfen.');
    deal = { ...deal, merchantLocationEvidence:{ url:verifiedBenefit.branchEvidenceUrl, text:verifiedBenefit.viennaBranchEvidence } };
  } else if (officialFood?.viennaBranchEvidence) {
    warnings.push('Wiener Filialnetz auf offizieller Seite bestätigt; Teilnahme der gewünschten Filiale prüfen');
    deal = { ...deal, distance: 'Wien – teilnehmende Filialen laut Anbieter', merchantLocationEvidence: { url: officialFood.branchEvidenceUrl, text: officialFood.viennaBranchEvidence }, missingFields: [...new Set([...(deal.missingFields || []).filter(field => field !== 'Ort'), 'Filialteilnahme'])] };
  }
  const scsConfirmed=verifiedBenefit?.ok===true && verifiedBenefit.verifiedScs===true;
  if (context.requireVienna && !viennaConfirmed && !scsConfirmed) {
    reasons.push(verifiedBenefit?.ok===false && isPendingScsOffer(deal)
      ? 'Teilnahme der SCS-Filiale in Vösendorf nicht aktuell bestätigt'
      : 'nicht eindeutig in Wien');
  }

  if (!offer.concrete) {
    reasons.push(offer.reason);
  }

  if (isChurchServiceDeal(deal) && !context.allowChurchThisRun) {
    reasons.push('Gottesdienste nur im Wochenlauf');
  }

  if (freshness.blocked) {
    reasons.push(freshness.reason);
  } else if (freshness.warning) {
    warnings.push(freshness.warning);
  }

  if (expiry.blocked) {
    reasons.push(expiry.reason);
  } else if (expiry.warning) {
    warnings.push(expiry.warning);
  } else if (expiryCandidates.length === 0) {
    warnings.push('kein Ablaufdatum gefunden');
  }

  const explicitPeriod = parseExplicitOfferPeriod(deal.expiresOriginal || deal.expiryDisplayText || '');
  if (explicitPeriod?.error) reasons.push(explicitPeriod.error);
  const reviewedCandidate = expiryCandidates.find(candidate => candidate.source === 'deal.reviewed-period') || graphDays;
  const sourceCandidate = expiryCandidates.find(candidate => candidate.source === 'url.dateHints')
    || (graphDays && expiryCandidates.find(candidate => candidate.source === 'url.contentHints.title'));
  if (reviewedCandidate && sourceCandidate && (
    ((reviewedCandidate.validUntil || reviewedCandidate.validOn) && (sourceCandidate.validUntil || sourceCandidate.validOn)
      && (reviewedCandidate.validUntil || reviewedCandidate.validOn) !== (sourceCandidate.validUntil || sourceCandidate.validOn))
    || (reviewedCandidate.kind === 'recurring' && !reviewedCandidate.validUntil && (sourceCandidate.validUntil || sourceCandidate.validOn))
    || (reviewedCandidate.validFrom && sourceCandidate.validFrom && reviewedCandidate.validFrom !== sourceCandidate.validFrom))) {
    reasons.push('Aktionszeitraum widersprüchlich: geprüfter Zeitraum und Angebotsquelle stimmen nicht überein');
  }

  if (relativeOffer.blocked) {
    reasons.push(relativeOffer.reason);
  }

  const selectedExpiry = expiry.candidate || null;
  const selectedDate = freshness.selected || null;
  const contentIssues = inspectDealContentQuality({
    ...deal,
    validOn: selectedExpiry?.validOn || deal.validOn,
    validFrom: selectedExpiry?.validFrom || deal.validFrom,
    validUntil: selectedExpiry?.validUntil || deal.validUntil,
  });
  if (contentIssues.length) {
    warnings.unshift(`Inhalt prüfen: ${contentIssues.map((issue) => issue.message).join('; ')}`);
  }
  const allowed = reasons.length === 0;
  const decision = {
    allowed,
    checkedAt,
    reasons,
    warnings,
    sourceDate: selectedDate?.iso || '',
    sourceDateSource: selectedDate?.source || '',
    sourceAgeDays: freshness.ageDays ?? null,
    expiryDate: selectedExpiry?.validOn || selectedExpiry?.validUntil || '',
    expirySource: selectedExpiry?.evidenceSource || selectedExpiry?.source || '',
    urlStatus: summarizeUrlHealth(health),
    finalUrl: health?.finalUrl || url,
  };

  const nextDeal = {
    ...deal,
    url: url || deal.url,
    validity: buildPublicValidationMeta(decision),
    ...(communityCurrentOffer ? { communityApprovalIssue: '', communityCurrentOfferReview: communityCurrentOffer } : {}),
    ...(officialFood?.ok || merchantMatch ? { officialFoodReverifiedAt: now.toISOString() } : {}),
    ...(reviewedOfficial?.ok ? { officialSourceCorroboration: reviewedOfficial.proof } : {}),
  };

  if (!reviewedOfficial?.ok) delete nextDeal.officialSourceCorroboration;

  if (!reviewedOfficial?.ok && selectedDate?.iso && selectedDate.source !== 'url.couponRoundUpdatedAt' && (
    !deal.pubDate
    || selectedDate.source.startsWith('url.')
    || !isTrustedPublicationSource(deal.pubDateSource)
  )) {
    nextDeal.pubDate = selectedDate.iso;
    nextDeal.pubDateSource = selectedDate.source;
    nextDeal.sourcePublishedAt = selectedDate.iso;
    nextDeal.sourcePublishedAtSource = selectedDate.source;
  }

  if (selectedExpiry?.validOn || selectedExpiry?.validFrom || selectedExpiry?.validUntil || selectedExpiry?.kind === 'recurring') {
    const replacedTimedPeriod = explicitPeriod?.expires
      && /\d{2}:\d{2}/.test(deal.expiresOriginal || deal.expiryDisplayText || '')
      && selectedExpiry.source.startsWith('url.') && selectedExpiry.validUntil
      && explicitPeriod.validUntil !== selectedExpiry.validUntil;
    const sourceStart = selectedExpiry.kind === 'start'
      && ['deal.caption.offer-window', 'url.contentHints.title'].includes(selectedExpiry.source);
    // A prior page-wide ISO hint must not replace the exact merchant range
    // when the approval worker normalizes the record without another GET.
    const hints = reliableDateHints(health);
    const campaign = selectedExpiry.source === 'url.dateHints' && selectedExpiry.kind === 'range'
      && health?.finalUrl === url && health.status === 200 && deal.brand === 'MediaMarkt'
      && hints.targetDateEvidence === 'explicit-phrase' && !deal.approvedExpiryEvidence
      && ![deal.expirySource,deal.expiresSource].some(source => /manual|slack|reviewed/i.test(source || ''))
      && ![...(deal.liveEditedFields || []), ...(deal.slackEditedFields || [])].some(field => /valid|expir|date/i.test(field))
      && mediaMarktCampaignPeriod(deal.title + ' ' + selectedExpiry.raw, url);
    const campaignRange = campaign && campaign.percent === hints.campaignPercent
      && campaign.start === selectedExpiry.validFrom && campaign.end === selectedExpiry.validUntil
      && !hasReviewedOfferPeriod(deal) ? campaignRangeText(campaign) : '';
    if (!hasReviewedOfferPeriod(deal) && (campaignRange || sourceStart || replacedTimedPeriod
      || (hasReviewExpiry(deal) && selectedExpiry.kind !== 'review-ttl'))) {
      // Keep the selected source date on subsequent normalization, including
      // when a newer source has replaced a timed offer or a review deadline.
      nextDeal.expiresOriginal = campaignRange || selectedExpiry.raw;
    }
    nextDeal.expiryKind = selectedExpiry.kind || nextDeal.expiryKind;
    nextDeal.expiryDisplayText = campaignRange || selectedExpiry.raw || nextDeal.expiryDisplayText;
    nextDeal.dateConfidence = selectedExpiry.confidence || nextDeal.dateConfidence;
    for (const field of ['validOn', 'validFrom', 'validUntil']) {
      delete nextDeal[field];
      if (selectedExpiry[field]) nextDeal[field] = selectedExpiry[field];
    }
    nextDeal.expires = expiry.sourceClosesAt || selectedExpiry.validUntil || selectedExpiry.validOn
      || (isVagueExpiry(nextDeal.expires) ? (nextDeal.expires || '') : '');
    if (expiry.sourceClosesAt) nextDeal.expiresPrecision = 'minute';
    else if (replacedTimedPeriod && deal.expiresPrecision === 'minute') nextDeal.expiresPrecision = 'day';
    nextDeal.expiresSource = selectedExpiry.evidenceSource || selectedExpiry.source;
    nextDeal.expirySource = selectedExpiry.evidenceSource || selectedExpiry.source;
  }

  return { deal: nextDeal, decision };
}

function buildSummary(results, maxAgeDays) {
  const allowed = results.filter((item) => item.decision.allowed);
  const blocked = results.filter((item) => !item.decision.allowed);
  const warning = allowed.filter((item) => item.decision.warnings.length > 0);
  const reasonCounts = {};
  const reasonCategoryCounts = {};
  const sourceCounts = {};
  for (const item of results) {
    const source = cleanText(item.deal.originSource || item.deal.source || 'Unbekannt');
    const stats = sourceCounts[source] || { total: 0, allowed: 0, blocked: 0, warnings: 0, reasonCategoryCounts: {} };
    stats.total += 1;
    if (item.decision.allowed) {
      stats.allowed += 1;
      if (item.decision.warnings.length > 0) stats.warnings += 1;
    } else {
      stats.blocked += 1;
      for (const reason of item.decision.reasons) {
        const category = classifyBlockReason(reason);
        stats.reasonCategoryCounts[category] = (stats.reasonCategoryCounts[category] || 0) + 1;
      }
    }
    sourceCounts[source] = stats;
  }
  for (const item of blocked) {
    for (const reason of item.decision.reasons) {
      reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
      const category = classifyBlockReason(reason);
      reasonCategoryCounts[category] = (reasonCategoryCounts[category] || 0) + 1;
    }
  }
  return {
    maxAgeDays,
    total: results.length,
    allowed: allowed.length,
    blocked: blocked.length,
    warnings: warning.length,
    reasonCounts,
    reasonCategoryCounts,
    sourceCounts: Object.fromEntries(Object.entries(sourceCounts).sort(([left], [right]) => left.localeCompare(right))),
  };
}

function classifyBlockReason(reason) {
  const text = cleanText(reason).toLowerCase();
  if (text.startsWith('entdeckungsfilter')) return 'Entdeckungsfilter';
  if (text.startsWith('meta-graph-widerspruch')) return 'Meta-Graph-Widerspruch';
  if (text.startsWith('älter') || text.startsWith('aelter')) return 'älter als 7 Tage';
  if (text.startsWith('abgelaufen')) return 'abgelaufen';
  if (text.startsWith('relative kurz-aktion abgelaufen')) return 'abgelaufen';
  if (text.startsWith('url ungültig')) return 'ungültige URL';
  if (text.startsWith('ausgeschlossene quelle')) return 'ausgeschlossene Quelle';
  if (text.startsWith('selbst syndizierter freefinder-post')) return 'selbst syndiziert';
  if (text.startsWith('nicht eindeutig in wien')) return 'nicht Wien';
  if (text.startsWith('kein konkretes angebot') || text.startsWith('nur gratis-lieferung') || text.startsWith('allgemeine empfehlung') || text.startsWith('redaktioneller preis-')) return 'kein konkreter Deal';
  if (text.startsWith('gewinnspiel')) return 'Gewinnspiel';
  if (text.startsWith('kein verlässliches quell') || text.startsWith('kein echtes social-post-datum')) return 'kein echtes Post-Datum';
  if (text.startsWith('quell-/post-datum liegt in der zukunft')) return 'Post-Datum in Zukunft';
  if (text.startsWith('noch nicht gestartet')) return 'noch nicht gestartet';
  if (text.startsWith('gottesdienste nur')) return 'Gottesdienste außerhalb Wochenlauf';
  return 'sonstiges';
}

function buildReport(results, summary) {
  const pick = (item) => ({
    id: item.deal.id,
    title: item.deal.title,
    brand: item.deal.brand,
    source: item.deal.originSource || item.deal.source,
    url: item.deal.url,
    reasons: item.decision.reasons,
    warnings: item.decision.warnings,
    sourceDate: item.decision.sourceDate,
    sourceDateSource: item.decision.sourceDateSource,
    sourceAgeDays: item.decision.sourceAgeDays,
    expiryDate: item.decision.expiryDate,
    expirySource: item.decision.expirySource,
    urlStatus: item.decision.urlStatus,
  });

  return {
    generatedAt: new Date().toISOString(),
    summary,
    allowed: results.filter((item) => item.decision.allowed).map(pick),
    blocked: results.filter((item) => !item.decision.allowed).map(pick),
  };
}

async function validateDealsForSlack(deals, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const configuredMaxAgeDays = Number(options.maxAgeDays || process.env.DEAL_VALIDITY_MAX_AGE_DAYS || 7);
  const maxAgeDays = Number.isFinite(configuredMaxAgeDays) && configuredMaxAgeDays >= 0 ? configuredMaxAgeDays : 7;
  const configuredExtendedMaxAgeDays = Number(
    options.extendedMaxAgeDays
      || process.env.DEAL_VALIDITY_EXTENDED_MAX_AGE_DAYS
      || DEFAULT_EXTENDED_MAX_AGE_DAYS
  );
  const extendedMaxAgeDays = Number.isFinite(configuredExtendedMaxAgeDays)
    && configuredExtendedMaxAgeDays >= maxAgeDays
    ? configuredExtendedMaxAgeDays
    : Math.max(DEFAULT_EXTENDED_MAX_AGE_DAYS, maxAgeDays);
  const concurrency = Number(options.concurrency || process.env.DEAL_VALIDITY_URL_CONCURRENCY || 8);
  const timeoutMs = Number(options.timeoutMs || process.env.URL_CHECK_TIMEOUT_MS || 7000);
  const urlCache = options.urlCache || new Map();
  const requireVienna = options.requireVienna ?? process.env.DEAL_VALIDITY_REQUIRE_VIENNA !== '0';
  const context = {
    communityApproval: options.communityApproval === true,
    now,
    maxAgeDays,
    extendedMaxAgeDays,
    requireVienna,
    allowChurchThisRun: options.allowChurchThisRun ?? shouldAllowChurchThisRun(now, options),
    registryUsernames: options.registryUsernames instanceof Set ? options.registryUsernames : new Set(),
    graphEvidence: options.graphEvidence,
    urlCache,
    officialFoodCache: new Map(),
    fetchOfficialFoodPage: options.fetchOfficialFoodPage,
    fetchViennaBenefitPage: options.fetchViennaBenefitPage,
    fetchCarrierBenefitPage: options.fetchCarrierBenefitPage,
    reviewedSocialOfficialOptions: options.reviewedSocialOfficialOptions,
    urlOptions: {
      now,
      timeoutMs,
      inspectDealUrlHealth: options.inspectDealUrlHealth,
      readCurrentMerchantOffers(html, url) {
        const task = curatedMerchantTask(url);
        if (task) return extractMerchantOfferCandidates(html, task, now);
        if (options.communityApproval) return readMerchantHomeOffer(html, url, now);
      },
    },
  };

  const results = await mapWithConcurrency(deals, concurrency, (deal) => validateDeal(deal, context));
  const summary = buildSummary(results, maxAgeDays);
  const report = buildReport(results, summary);

  return {
    allowedDeals: results.filter((item) => item.decision.allowed).map((item) => item.deal),
    blockedDeals: results.filter((item) => !item.decision.allowed).map((item) => item.deal),
    results,
    summary,
    report,
  };
}

function writeDealValidityReport(report, reportPath = DEFAULT_REPORT_PATH) {
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
}

export {
  DEFAULT_REPORT_PATH,
  buildSummary,
  buildReport,
  validateDealsForSlack,
  writeDealValidityReport,
};
