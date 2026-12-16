import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

import { canonicalDealUrl } from '../scraper/deal-evidence-utils.js';
import { inspectDealUrlHealth } from '../scraper/expiry-utils.js';
import { sanitizeLlmProposedPatch } from './live-deal-llm-patch-utils.mjs';
import { AiCreditDeferred, safeProviderErrorCode, freeCreditOpenAiFetch, loadAiCreditPolicy, modelForTask, prepareFreeCreditCall, OPENAI_MODEL_TIMEOUT_MS, OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS, LIVE_DEAL_REVIEW_EXECUTION_PROFILE, executionProfileSettings } from '../scraper/ai-credit-budget.js';
import { cachedSourceReview, loadSourceReviewCache, rememberSourceReview, reviewClockContext,
  reviewFingerprint, saveSourceReviewCache } from '../scraper/source-review-cache.js';
import { canonicalReviewEvidence, canonicalReviewEvidenceBeforeInstagramFooter, reviewClockEvidence, resolveEvidenceAliases,
  sanitizeEvidenceAliases } from '../scraper/live-review-evidence.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'docs');
const DEALS_PATH = path.join(DOCS_DIR, 'deals.json');
const REPORT_PATH = path.join(DOCS_DIR, 'live-deal-llm-review.json');
const CACHE_PATH = path.join(DOCS_DIR, 'source-review-cache.json');
const CHECKPOINT_PATH = path.join(DOCS_DIR, 'live-deal-llm-checkpoint.json');

const MODEL = modelForTask('review');
const MAX_DEALS = numberEnv('DEAL_REVIEW_MAX_DEALS', 160);
const CHUNK_SIZE = Math.max(1, Math.min(24, numberEnv('DEAL_REVIEW_CHUNK_SIZE', 6)));
// Six POSTs is below the former seven nominal 24-deal batches for 160 deals.
// No extra POST is made to retry an ambiguous response within this run.
const MAX_BATCHES = Math.max(1, Math.min(6, numberEnv('DEAL_REVIEW_MAX_BATCHES', 6)));
// Orchestration time is distinct from the per-generation client wait.
// Live review waits longer between the same bounded number of status polls.
// Six sequential generations each receive the complete fixed live-review wait.
const MAX_ORCHESTRATION_MS = 6 * OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS + 60000;
const MAX_RUN_MS = Math.max(0, Math.min(MAX_ORCHESTRATION_MS,
  numberEnv('DEAL_REVIEW_MAX_RUN_MS', MAX_ORCHESTRATION_MS)));
const BACKGROUND_REVIEW = process.env.DEAL_REVIEW_BACKGROUND === '1';
const RECONCILE_ONLY = process.env.DEAL_REVIEW_RECONCILE_ONLY === '1';
const RETRY_WINDOW_MS = 72 * 3600000;
const MIN_REMOVE_CONFIDENCE = Math.max(0, Math.min(1, numberEnv('DEAL_REVIEW_MIN_REMOVE_CONFIDENCE', 0.86)));
const APPLY_REQUESTED = process.env.DEAL_REVIEW_APPLY === '1';
const LIVE_DEAL_REMOVALS_ENABLED = process.env.LIVE_DEAL_REMOVALS_ENABLED === '1';
const LLM_LIVE_REMOVALS_ALLOWED = process.env.ALLOW_LLM_LIVE_REMOVALS === '1';
const APPLY = APPLY_REQUESTED && LIVE_DEAL_REMOVALS_ENABLED && LLM_LIVE_REMOVALS_ALLOWED;
const TARGET_EVIDENCE_ENABLED = process.env.DEAL_REVIEW_TARGET_EVIDENCE !== '0';
const TARGET_EVIDENCE_CONCURRENCY = Math.max(1, Math.min(12, numberEnv('DEAL_REVIEW_TARGET_CONCURRENCY', 8)));
const TARGET_EVIDENCE_TIMEOUT_MS = numberEnv('DEAL_REVIEW_TARGET_TIMEOUT_MS', numberEnv('URL_CHECK_TIMEOUT_MS', 7000));
const MAX_TARGET_TEXT_CHARS = Math.max(0, Math.min(1800, numberEnv('DEAL_REVIEW_TARGET_TEXT_CHARS', 900)));
const AUTO_REMOVE_REASONS = new Set([
  'expired',
  'not_a_deal',
  'not_vienna',
  'bad_source',
  'duplicate',
  'missing_link',
]);
const PROTECTED_LIVE_DEAL_IDS = new Set([
  'icf-wien-events-20260622',
  'joe-omv-viva-free-taste-6qmpsq',
  'joe-omv-viva-free-taste-flur7',
  'joe-omv-viva-free-taste-l62fzo',
  'joe-omv-viva-free-taste-xipghf',
  'joe-omv-viva-free-taste-oiemx1',
  'g2-1iz7wun',
  'manual-foodora-genuss-20260423',
  'extra-20-20260222',
  'joe-omv-xlrh16',
  'joe-omv-p1b2lo',
  'joe-omv-liwfnv',
  'g2-10jufnd',
  'g2-12ucgbs',
]);
const OUTSIDE_VIENNA_PATTERN = /\b(graz|linz|salzburg|innsbruck|klagenfurt|villach|wels|st\.?\s*p[öo]lten|sankt\s+p[öo]lten|steyr|eisenstadt|tirol|vorarlberg|k[äa]rnten|steiermark|burgenland|ober[öo]sterreich|nieder[öo]sterreich)\b/i;
const GENERIC_TARGET_PATTERN = /\b(startseite|homepage|aggregator|google news|rss|weiterleitung zur startseite|ohne spezifische|keine spezifischen|kein klarer nachweis|no specific|without specific|not specific)\b/i;
const BLOCKED_OR_TRANSIENT_STATUSES = new Set(['blocked', 'transient']);

function cleanText(value, maxLength = 1000) {
  return String(value || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function numberEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}

function hostnameFromUrl(value) {
  const text = cleanText(value, 500);
  if (!/^https?:\/\//i.test(text)) return '';
  try {
    return new URL(text).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function compactList(values = [], maxItems = 5, maxLength = 160) {
  const seen = new Set();
  const result = [];
  for (const value of Array.isArray(values) ? values : []) {
    const text = cleanText(value, maxLength);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    result.push(text);
    seen.add(key);
    if (result.length >= maxItems) break;
  }
  return result;
}

function significantTokens(value) {
  return cleanText(value, 160)
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/gi, ' ')
    .split(/\s+/)
    .filter((token) => token.length >= 4 && !['gratis', 'free', 'deal', 'aktion', 'wien', 'vienna'].includes(token));
}

function hasTokenOverlap(targetText, value) {
  const text = cleanText(targetText, 3000).toLowerCase();
  const tokens = significantTokens(value);
  if (!text || !tokens.length) return false;
  return tokens.some((token) => text.includes(token));
}

function hasViennaSignal(value) {
  return /\b(wien|vienna)\b|(?:^|[^\d])(1(?:0[1-9]0|1[0-9]0|2[0-3]0))(?:\b|[^\d])/i.test(cleanText(value, 3000));
}

function hasDealSignal(value) {
  return /\b(gratis|kostenlos|free|rabatt|gutschein|coupon|gewinnspiel|aktion|deal|happy\s*hour|opening|eröffnung|eroeffnung)\b|(?:\b1\s*\+\s*1\b)|(?:\b2\s*(?:für|fuer|for)\s*1\b)|(?:\d+\s*%)/i.test(cleanText(value, 3000));
}

function summarizeHealthStatus(health) {
  if (!health) return 'not_checked';
  if (health.invalid) return 'invalid';
  if (health.blockedByProtection) return 'blocked';
  if (health.transientError) return 'transient';
  if (health.status) return 'ok';
  return 'checked';
}

function buildTargetSignals(deal, health) {
  const targetText = cleanText([
    health?.contentHints?.title,
    health?.contentHints?.description,
    health?.contentHints?.heading,
    ...(Array.isArray(health?.contentHints?.headings) ? health.contentHints.headings : []),
    health?.contentHints?.textSnippet,
  ].filter(Boolean).join(' '), 3500);

  return {
    mentionsVienna: hasViennaSignal(targetText),
    mentionsBrand: hasTokenOverlap(targetText, deal?.brand),
    mentionsDealTitle: hasTokenOverlap(targetText, deal?.title),
    mentionsDealTerms: hasDealSignal(targetText),
    hasPublicationDate: Boolean(cleanText(health?.dateHints?.publicationDate || '')),
    hasValidityDate: Boolean(
      cleanText(health?.dateHints?.validOn || '') ||
      cleanText(health?.dateHints?.validFrom || '') ||
      cleanText(health?.dateHints?.validUntil || '')
    ),
  };
}

function buildTargetEvidence(deal, health, checkedAt) {
  const url = cleanText(deal?.url, 500);
  const contentHints = health?.contentHints || {};
  const dateHints = health?.dateHints || {};
  return {
    dealID: cleanText(deal?.id, 120),
    sourceUrl: url,
    finalUrl: cleanText(health?.finalUrl || url, 500),
    finalHost: hostnameFromUrl(health?.finalUrl || url),
    status: summarizeHealthStatus(health),
    httpStatus: Number.isFinite(Number(health?.status)) ? Number(health.status) : null,
    invalid: Boolean(health?.invalid),
    transientError: Boolean(health?.transientError),
    blockedByProtection: Boolean(health?.blockedByProtection),
    reason: cleanText(health?.reason, 180),
    checkedAt: cleanText(health?.checkedAt || checkedAt, 80),
    page: {
      title: cleanText(contentHints.title, 220),
      description: cleanText(contentHints.description, 420),
      heading: cleanText(contentHints.heading, 180),
      headings: compactList(contentHints.headings, 5, 160),
      textSnippet: cleanText(contentHints.textSnippet, MAX_TARGET_TEXT_CHARS),
    },
    dates: {
      publicationDate: cleanText(dateHints.publicationDate, 80),
      publicationDateSource: cleanText(dateHints.publicationDateSource, 80),
      targetDateSource: cleanText(dateHints.targetDateSource, 80),
      targetDateRaw: cleanText(dateHints.targetDateRaw, 180),
      targetDateKind: cleanText(dateHints.targetDateKind, 40),
      validOn: cleanText(dateHints.validOn, 40),
      validFrom: cleanText(dateHints.validFrom, 40),
      validUntil: cleanText(dateHints.validUntil, 40),
    },
    signals: buildTargetSignals(deal, health),
  };
}

function buildMissingUrlEvidence(deal, checkedAt) {
  return {
    dealID: cleanText(deal?.id, 120),
    sourceUrl: cleanText(deal?.url, 500),
    finalUrl: '',
    finalHost: '',
    status: 'missing_link',
    httpStatus: null,
    invalid: true,
    transientError: false,
    blockedByProtection: false,
    reason: 'fehlende oder ungueltige Ziel-URL',
    checkedAt,
    page: { title: '', description: '', heading: '', headings: [], textSnippet: '' },
    dates: {
      publicationDate: '',
      publicationDateSource: '',
      targetDateSource: '',
      targetDateRaw: '',
      targetDateKind: '',
      validOn: '',
      validFrom: '',
      validUntil: '',
    },
    signals: {
      mentionsVienna: false,
      mentionsBrand: false,
      mentionsDealTitle: false,
      mentionsDealTerms: false,
      hasPublicationDate: false,
      hasValidityDate: false,
    },
  };
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(items.length || 1, Math.floor(concurrency) || 1));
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

async function inspectUrlWithCache(url, cache) {
  if (cache.has(url)) return cache.get(url);
  const promise = inspectDealUrlHealth(url, { timeoutMs: TARGET_EVIDENCE_TIMEOUT_MS });
  cache.set(url, promise);
  return promise;
}

function summarizeTargetEvidence(items) {
  const statusCounts = {};
  for (const item of items) {
    statusCounts[item.status] = (statusCounts[item.status] || 0) + 1;
  }
  return {
    enabled: TARGET_EVIDENCE_ENABLED,
    checkedDeals: items.length,
    urlConcurrency: TARGET_EVIDENCE_CONCURRENCY,
    timeoutMs: TARGET_EVIDENCE_TIMEOUT_MS,
    maxTextChars: MAX_TARGET_TEXT_CHARS,
    statusCounts,
    withPageText: items.filter((item) => Boolean(item.page?.title || item.page?.description || item.page?.textSnippet)).length,
    withPublicationDate: items.filter((item) => Boolean(item.dates?.publicationDate)).length,
    withValidityDate: items.filter((item) => Boolean(item.dates?.validOn || item.dates?.validFrom || item.dates?.validUntil)).length,
  };
}

async function collectTargetEvidence(deals, checkedAt) {
  if (!TARGET_EVIDENCE_ENABLED || !deals.length) {
    return {
      byDealId: new Map(),
      items: [],
      errors: [],
      summary: summarizeTargetEvidence([]),
    };
  }

  const cache = new Map();
  const errors = [];
  const items = await mapWithConcurrency(deals, TARGET_EVIDENCE_CONCURRENCY, async (deal) => {
    const url = cleanText(deal?.url, 500);
    if (!/^https?:\/\//i.test(url)) return buildMissingUrlEvidence(deal, checkedAt);
    try {
      const health = await inspectUrlWithCache(url, cache);
      return buildTargetEvidence(deal, health, checkedAt);
    } catch (error) {
      const message = error?.name === 'TimeoutError' ? 'target-timeout' : 'target-request-unavailable';
      errors.push(`${cleanText(deal?.id, 120) || 'unknown-deal'}: ${message}`);
      return buildTargetEvidence(deal, { transientError: true, reason: message, finalUrl: url }, checkedAt);
    }
  });

  return {
    byDealId: new Map(items.map((item) => [item.dealID, item])),
    items,
    errors,
    summary: summarizeTargetEvidence(items),
  };
}

function compactTargetEvidence(evidence = null) {
  if (!evidence) return null;
  return {
    status: evidence.status,
    httpStatus: evidence.httpStatus,
    reason: cleanText(evidence.reason, 160),
    finalUrl: cleanText(evidence.finalUrl, 360),
    finalHost: cleanText(evidence.finalHost, 120),
    page: {
      title: cleanText(evidence.page?.title, 180),
      description: cleanText(evidence.page?.description, 320),
      heading: cleanText(evidence.page?.heading, 160),
      headings: compactList(evidence.page?.headings, 4, 140),
      textSnippet: cleanText(evidence.page?.textSnippet, MAX_TARGET_TEXT_CHARS),
    },
    dates: evidence.dates || {},
    signals: evidence.signals || {},
  };
}

export function compactDeal(deal = {}, targetEvidence = null) {
  return {
    id: cleanText(deal.id, 120),
    brand: cleanText(deal.brand, 90),
    title: cleanText(deal.title, 180),
    description: cleanText(deal.description, 360),
    type: cleanText(deal.type, 50),
    category: cleanText(deal.category, 70),
    source: cleanText(deal.source || deal.originSource, 100),
    url: cleanText(deal.url, 260),
    expires: cleanText(deal.expiryDisplayText || deal.expires || deal.expiresOriginal, 140),
    validFrom: cleanText(deal.validFrom, 40),
    validUntil: cleanText(deal.validUntil, 40),
    location: cleanText(deal.location || deal.distance || deal.address, 160),
    publishedAt: cleanText(deal.pubDate || deal.createdAt || deal.discoveredAt || deal.lastUpdated, 80),
    publishedAtSource: cleanText(deal.pubDateSource, 80),
    qualityScore: Number.isFinite(Number(deal.qualityScore)) ? Number(deal.qualityScore) : null,
    targetEvidence: compactTargetEvidence(targetEvidence),
  };
}

function normalizeReason(value) {
  const text = cleanText(value, 40).toLowerCase().replace(/[^a-z_]/g, '_');
  if (AUTO_REMOVE_REASONS.has(text)) return text;
  if (['missing_link', 'weak_evidence', 'wrong_category', 'unclear', 'ok'].includes(text)) return text;
  return 'unclear';
}

function normalizeDecision(value) {
  const text = cleanText(value, 20).toLowerCase();
  if (text === 'remove' || text === 'flag' || text === 'keep') return text;
  return 'flag';
}

function normalizeProposedPatch(rawPatch, deal = {}) {
  if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) return {};
  const fields = [
    'brand',
    'title',
    'description',
    'category',
    'type',
    'distance',
    'validFrom',
    'validUntil',
    'expiryDisplayText',
  ];
  const patch = {};
  for (const field of fields) {
    let value = cleanText(rawPatch[field], field === 'description' ? 500 : 200);
    if (field === 'category' || field === 'type') value = value.toLowerCase();
    if (!value) continue;
    const current = cleanText(
      field === 'distance'
        ? (deal.distance || deal.location || deal.address)
        : deal[field],
      field === 'description' ? 500 : 200
    );
    if (value === current) continue;
    patch[field] = value;
  }
  return patch;
}

function normalizeReviews(rawReviews, dealById) {
  const reviews = [];
  for (const raw of Array.isArray(rawReviews) ? rawReviews : []) {
    const dealID = cleanText(raw?.dealID || raw?.id, 120);
    if (!dealID || !dealById.has(dealID)) continue;
    const deal = dealById.get(dealID) || {};
    const confidence = Math.max(0, Math.min(1, Number(raw?.confidence) || 0));
    reviews.push({
      id: `llm-${dealID}`,
      dealID,
      decision: normalizeDecision(raw?.decision),
      reason: normalizeReason(raw?.reason),
      confidence,
      message: cleanText(raw?.message, 240),
      suggestion: cleanText(raw?.suggestion, 240),
      proposedPatch: normalizeProposedPatch(raw?.proposedPatch, deal),
    });
  }
  return reviews;
}

function evidenceSearchText(evidence = {}) {
  return cleanText([
    evidence.finalUrl,
    evidence.finalHost,
    evidence.page?.title,
    evidence.page?.description,
    evidence.page?.heading,
    ...(Array.isArray(evidence.page?.headings) ? evidence.page.headings : []),
    evidence.page?.textSnippet,
  ].filter(Boolean).join(' '), 5000);
}

function isFlightDeal(deal = {}) {
  const signal = [
    deal.id,
    deal.category,
    deal.type,
    deal.title,
    deal.description,
    deal.source,
    deal.originSource,
  ].map((value) => cleanText(value, 200)).join(' ');
  return /\b(flug|flüge|flight|flights|airport|flughafen|ryanair|wizz\s*air|naples|neapel|iata)\b/i.test(signal);
}

function isBlockedOrTransientEvidence(evidence = {}) {
  return BLOCKED_OR_TRANSIENT_STATUSES.has(cleanText(evidence.status, 40));
}

function isProtectedLiveDealId(dealID) {
  return PROTECTED_LIVE_DEAL_IDS.has(cleanText(dealID, 120));
}

export function makePolicyOverride(review, deal = {}, evidence = {}) {
  const messageText = cleanText([review.message, review.suggestion].join(' '), 800);
  const targetText = evidenceSearchText(evidence);
  const combinedText = cleanText([messageText, targetText].join(' '), 5000);
  const blockedOrTransient = isBlockedOrTransientEvidence(evidence);
  const hasUrl = /^https?:\/\//i.test(cleanText(deal.url, 500));
  const reviewSaysNotVienna = /\b(not\s+wien|not\s+vienna|nicht\s+wien|nicht\s+in\s+wien|not\s+for\s+vienna|location mismatch|ort.*falsch|not\s+wien)\b/i.test(messageText);
  const targetHasVienna = hasViennaSignal(targetText);

  if (isProtectedLiveDealId(review.dealID) && review.decision === 'remove') {
    return {
      decision: 'keep',
      reason: 'ok',
      confidence: 1,
      message: 'Policy override: geschuetzter Best-Deal bleibt live und wird nicht automatisch per LLM entfernt.',
    };
  }

  if (blockedOrTransient) {
    return {
      decision: 'flag',
      reason: 'weak_evidence',
      confidence: Math.min(Math.max(review.confidence, 0.6), 0.8),
      message: 'Policy override: Zielseite blockiert die Prüfung oder ist vorübergehend nicht erreichbar; Deal manuell prüfen.',
    };
  }

  if (!hasUrl || cleanText(evidence.status, 40) === 'missing_link') {
    return {
      decision: 'remove',
      reason: 'missing_link',
      confidence: Math.max(review.confidence, 0.9),
      message: 'Policy override: Live-Deal hat keinen pruefbaren Ziellink und kann in der App nicht verifiziert werden.',
    };
  }

  const finalHost = cleanText(evidence.finalHost, 200).replace(/^www\./, '').toLowerCase();
  const isOpaqueSocialShell = (
    finalHost === 'instagram.com'
    || finalHost.endsWith('.instagram.com')
    || finalHost === 'tiktok.com'
    || finalHost.endsWith('.tiktok.com')
  )
    && evidence.signals?.mentionsDealTitle !== true
    && evidence.signals?.mentionsDealTerms !== true
    && evidence.signals?.hasValidityDate !== true;
  if (isOpaqueSocialShell && review.decision === 'remove') {
    return {
      decision: 'flag',
      reason: 'weak_evidence',
      confidence: Math.min(Math.max(review.confidence, 0.6), 0.8),
      message: 'Policy override: Öffentliche Social-Seite enthält keinen auslesbaren Deal-Inhalt; Originalpost manuell prüfen.',
    };
  }

  if (
    !blockedOrTransient &&
    review.decision !== 'keep' &&
    !isFlightDeal(deal) &&
    OUTSIDE_VIENNA_PATTERN.test(combinedText) &&
    (reviewSaysNotVienna || !targetHasVienna)
  ) {
    return {
      decision: 'remove',
      reason: 'not_vienna',
      confidence: Math.max(review.confidence, 0.9),
      message: `Policy override: Zielseiten-Evidence nennt einen Ort ausserhalb von Wien (${cleanText(review.message, 180) || 'nicht Wien'}).`,
    };
  }

  if (
    !blockedOrTransient &&
    review.decision === 'flag' &&
    review.reason === 'weak_evidence' &&
    GENERIC_TARGET_PATTERN.test(messageText) &&
    !evidence.signals?.mentionsDealTerms &&
    !evidence.signals?.hasValidityDate
  ) {
    return {
      decision: 'remove',
      reason: 'bad_source',
      confidence: Math.max(review.confidence, 0.88),
      message: `Policy override: Zielseite liefert keinen konkreten Deal-Nachweis (${cleanText(review.message, 180)}).`,
    };
  }

  return null;
}

function applyPolicyOverrides(reviews, dealById, evidenceByDealId) {
  const overrides = [];
  const adjustedReviews = reviews.map((review) => {
    const deal = dealById.get(review.dealID) || {};
    const evidence = evidenceByDealId.get(review.dealID) || {};
    const override = makePolicyOverride(review, deal, evidence);
    if (!override) return review;

    const adjusted = {
      ...review,
      decision: override.decision,
      reason: override.reason,
      confidence: override.confidence,
      message: override.message,
      suggestion: review.suggestion || 'Automatisch durch Zielseiten-Policy korrigiert.',
    };
    overrides.push({
      dealID: review.dealID,
      from: {
        decision: review.decision,
        reason: review.reason,
        confidence: review.confidence,
        message: review.message,
      },
      to: {
        decision: adjusted.decision,
        reason: adjusted.reason,
        confidence: adjusted.confidence,
        message: adjusted.message,
      },
    });
    return adjusted;
  });
  return { reviews: adjustedReviews, overrides };
}

function shouldRemove(review) {
  return review.decision === 'remove'
    && AUTO_REMOVE_REASONS.has(review.reason)
    && review.confidence >= MIN_REMOVE_CONFIDENCE;
}

const CHAT_COMPLETIONS_URL = 'https://api.openai.com/v1/chat/completions';
// Completed judgments never cross prompt policies. Known prior failed requests
// retain their source-bound cooldown/attempt ceiling after this prompt update.
const HISTORICAL_RETRY_POLICY_KEYS = Object.freeze([
  '99ece7def19af6a6b4e08da3ba60310a5638b1ae17bde5289aa6963d7bddda05',
]);

export function liveReviewRequest(deals, referenceDate, duplicateCandidates, model) {
  return {
    body: JSON.stringify({
      model,
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'freefinder_live_deal_review',
          strict: true,
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              reviews: {
                type: 'array',
                maxItems: CHUNK_SIZE,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    dealID: { type: 'string' },
                    duplicateDealID: { type: 'string' },
                    decision: { type: 'string', enum: ['keep', 'flag', 'remove'] },
                    reason: {
                      type: 'string',
                      enum: [
                        'ok',
                        'expired',
                        'not_a_deal',
                        'not_vienna',
                        'bad_source',
                        'duplicate',
                        'missing_link',
                        'weak_evidence',
                        'wrong_category',
                        'unclear',
                      ],
                    },
                    confidence: { type: 'number' },
                    message: { type: 'string' },
                    suggestion: { type: 'string' },
                    proposedPatch: {
                      type: 'object',
                      additionalProperties: false,
                      properties: {
                        brand: { type: 'string' },
                        title: { type: 'string' },
                        description: { type: 'string' },
                        category: { type: 'string' },
                        type: { type: 'string' },
                        distance: { type: 'string' },
                        validFrom: { type: 'string' },
                        validUntil: { type: 'string' },
                        expiryDisplayText: { type: 'string' },
                      },
                      required: [
                        'brand',
                        'title',
                        'description',
                        'category',
                        'type',
                        'distance',
                        'validFrom',
                        'validUntil',
                        'expiryDisplayText',
                      ],
                    },
                  },
                  required: ['dealID', 'duplicateDealID', 'decision', 'reason', 'confidence', 'message', 'suggestion', 'proposedPatch'],
                },
              },
            },
            required: ['reviews'],
          },
        },
      },
      messages: [
        {
          role: 'system',
          content: [
            'Du bist der zentrale FreeFinder Live-Deal-Pruefer fuer Wien.',
            'Pruefe nur, ob ein bereits veroeffentlichter App-Deal im Live-Feed bleiben darf.',
            'Jeder Deal kann targetEvidence von der Zielseite enthalten: Linkstatus, finale URL, Seitentitel, Beschreibung, sichtbarer Text, Datums-Hinweise und einfache Signale.',
            'Vergleiche alle App-Angaben mit der Zielseite: Titel, Marke, Beschreibung, Deal-Vorteil, Gueltigkeit/Ablauf, Wien-Bezug, Quelle und Veroeffentlichungsdatum.',
            'Wenn Slack/App-Daten der Zielseite widersprechen, vertraue der Zielseiten-Evidence staerker.',
            'Bewerte jeden Eintrag einzeln. Die anderen Pruefauftraege dieser Anfrage sind kein Beleg.',
            'Arbeite je Eintrag in dieser Reihenfolge: direkter Ziellink, Quellenstatus, eindeutige Ausschlussgruende, belegbare Korrekturen und Duplikate, sonst keep. Alle nachfolgenden Kriterien bleiben verbindlich.',
            'Fehlt der direkte Ziellink, folge der missing_link-Regel. Ist die Zielquelle wegen Schutz, Fehler oder leerer Social-Shell nicht verfuegbar, entscheide unmittelbar flag mit weak_evidence und leeren Patch-Feldern. Beende dann die Detailpruefung dieses Eintrags; spekuliere nicht ueber nicht sichtbare Inhalte.',
            'Vergleiche fuer Duplikate ausschliesslich die fuer diesen Eintrag gelisteten duplicateCandidateIDs aus duplicateCandidates. Gleiche Marke oder URL allein reichen nicht; Produkt, Konditionen, Zeitraum und Einloesung muessen uebereinstimmen.',
            'Gib nur bei einem belegten Duplikat die ID des anderen, beizubehaltenden Eintrags als duplicateDealID zurueck, sonst einen leeren String. Antworte nur fuer die IDs in deals.',
            'Entferne nur mit hoher Sicherheit: abgelaufen, kein echter Deal, nicht fuer Wien/online fuer Wien, unserioese Quelle oder eindeutiges Duplikat.',
            'Wenn targetEvidence eindeutig zeigt, dass die Zielseite nicht zum Deal passt, nutze bad_source und remove.',
            'Wenn die Zielseite eine andere Stadt/Region ausserhalb von Wien zeigt, nutze not_vienna und remove.',
            'Wenn ein Live-Deal keinen direkten pruefbaren Ziellink hat, nutze missing_link und remove.',
            'Wenn targetEvidence eine Homepage, Suchseite, News-Aggregator- oder Gutschein-Sammelseite ohne konkreten Deal-Nachweis ist, nutze bad_source und remove.',
            'Wenn targetEvidence nur wegen Bot-Schutz, HTTP 429 oder temporaerem Fehler unklar ist, nutze weak_evidence als flag statt remove.',
            'HTTP 401/403, Bot-Schutz oder eine leere Instagram-/TikTok-Shell sind niemals allein ein Entfernungsgrund; nutze weak_evidence als flag.',
            'Wenn targetEvidence ein abgelaufenes Datum oder bei Social Posts ein altes Veroeffentlichungsdatum zeigt, nutze expired.',
            'Markiere weak_evidence oder wrong_category nur als flag, nicht als remove.',
            'Wenn belegbare Felder falsch oder uneinheitlich sind, nutze flag und liefere proposedPatch. Verwende fuer unveraenderte oder nicht sicher belegte Felder leere Strings.',
            'proposedPatch darf nur Angaben aus Deal-Daten oder targetEvidence enthalten. Erfinde keine Marke, Adresse oder Gueltigkeit.',
            'Setze validFrom, validUntil und expiryDisplayText nur, wenn die Werte exakt aus targetEvidence.dates stammen und targetEvidence den konkreten Deal-Titel sowie Deal-Konditionen bestaetigt.',
            'Bei weak_evidence, bad_source, missing_link, not_vienna, expired oder unclear muss proposedPatch komplett leer bleiben.',
            'Lass Kirchen-/Community-/Event-Eintraege drin, solange sie nicht eindeutig abgelaufen oder irrelevant sind.',
            'message und suggestion enthalten jeweils hoechstens einen kurzen Satz mit maximal 160 Zeichen. Lasse suggestion leer, wenn kein sicher belegter Handlungsvorschlag noetig ist. Wiederhole keine kompletten Quellentexte.',
            'Gib alle neun proposedPatch-Felder zurueck; unveraenderte oder unbelegte Felder sind leere Strings. Eine korrigierte description hat hoechstens 400 Zeichen und muss alle wesentlichen belegten Konditionen enthalten. Passen diese nicht vollstaendig hinein oder bleiben Fakten unklar, nutze flag mit unclear und leeren Patch-Feldern statt Bedingungen wegzulassen oder Fakten zu erfinden.',
            'Antworte ausschliesslich im geforderten JSON-Schema.',
          ].join(' '),
        },
        {
          role: 'user',
          content: JSON.stringify({
            referenceDate,
            timezone: 'Europe/Vienna',
            removePolicy: {
              minConfidence: MIN_REMOVE_CONFIDENCE,
              autoRemoveReasons: Array.from(AUTO_REMOVE_REASONS),
            },
            deals,
            duplicateCandidates,
          }),
        },
      ],
    }),
  };
}

function requestedReviewExecutionProfile(model, background) {
  return background && model === 'gpt-6.2-sol' ? LIVE_DEAL_REVIEW_EXECUTION_PROFILE : 'default';
}

function configuredReviewExecution(model, background) {
  return { model, ...executionProfileSettings(requestedReviewExecutionProfile(model, background)) };
}

function reviewExecutionMetadata(value, model, { legacy = false } = {}) {
  const unknown = { executionProfile: legacy ? 'legacy-profile-not-recorded' : 'profile-not-recorded' };
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.model !== model
    || typeof value.executionProfile !== 'string') return unknown;
  try {
    const settings = executionProfileSettings(value.executionProfile);
    if (value.reasoningEffort !== settings.reasoningEffort || value.reasoningMode !== settings.reasoningMode) return unknown;
    return { model, ...settings };
  } catch { return unknown; }
}

export async function requestLiveDealChunk(deals, referenceDate, duplicateCandidates, model = MODEL,
  { remainingRunMs = MAX_RUN_MS, background = BACKGROUND_REVIEW, fetchWithBudget = freeCreditOpenAiFetch } = {}) {
  const requiredRunMs = background ? OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS + 5000 : OPENAI_MODEL_TIMEOUT_MS;
  if (!(remainingRunMs >= requiredRunMs)) throw new AiCreditDeferred('live-review-runtime-exhausted');
  // The shared budget transport alone owns the fixed live wait,
  // polling limits, cancellation and charging. Never truncate a later generation
  // merely because an earlier independent generation consumed wall-clock time.
  const init = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    ...liveReviewRequest(deals, referenceDate, duplicateCandidates, model),
  };
  const executionProfile = requestedReviewExecutionProfile(model, background);
  // Use the exact same fixed profile in sizing and dispatch. Provenance comes
  // from locally prepared settings, never from free-form provider output.
  const prepared = prepareFreeCreditCall(CHAT_COMPLETIONS_URL, init, { background, executionProfile });
  const execution = { model: prepared.model, executionProfile: prepared.executionProfile,
    reasoningEffort: prepared.reasoningEffort, reasoningMode: prepared.reasoningMode };
  const response = await fetchWithBudget(CHAT_COMPLETIONS_URL, init,
    { background, allowIncompleteBatchContinuation: true,
    ...(executionProfile !== 'default' ? { executionProfile } : {}),
    ...(background ? { backgroundWaitProfile: 'live-review' } : {}) });

  if (!response.ok) {
    const code = safeProviderErrorCode(await response.json().catch(() => null));
    const error = new ReviewFailure('provider-response', code, [401, 403, 429].includes(response.status));
    error.httpStatus = response.status;
    throw error;
  }
  try {
    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) throw new ReviewFailure('provider-response', 'missing-content');
    return { parsed: JSON.parse(content), usage: data?.usage || null, execution };
  } catch (error) {
    if (error instanceof ReviewFailure) throw error;
    throw new ReviewFailure('provider-response', 'unreadable-response');
  }
}

class ReviewFailure extends Error {
  constructor(phase, code, haltBatch = false) {
    super(code);
    this.phase = phase;
    this.code = code;
    this.haltBatch = haltBatch;
  }
}

function reviewStats() {
  return { aiCalls: 0, attemptedDeals: 0, aiReviewedDeals: 0, failedDeals: 0, deferredDeals: 0,
    cachedDeals: 0, cachedGroups: 0, uncachedIncompleteGroups: 0, failures: [],
    deferredDuplicateDealIDs: [], maxReviewAgeHours: 72, requiresMatchingInputEvidence: true, reusedReviews: [], completedReviewExecutions: [],
    retryDeferredDeals: 0, nextRetryAt: null, requestLimitReached: false, runtimeLimitReached: false,
    startBudgetDeferred: false, largestCompletedBatchMs: 0, requiredBatchRunMs: null, remainingRunMs: null,
    incompleteRefreshGroups: 0 };
}

export function liveReviewRetryState(value, now = new Date()) {
  const entries = Object.entries(value?.version === 1 && value.retries || {}).filter(([key, row]) =>
    /^[a-f0-9]{64}$/.test(key) && Number.isInteger(row?.attempts) && row.attempts >= 1 && row.attempts <= 3
    && Number.isFinite(Date.parse(row.firstFailedAt)) && Date.parse(row.firstFailedAt) <= +now
    && +now - Date.parse(row.firstFailedAt) < RETRY_WINDOW_MS
    && Number.isFinite(Date.parse(row.nextRetryAt))
    && Date.parse(row.nextRetryAt) >= Date.parse(row.firstFailedAt)
    && Date.parse(row.nextRetryAt) <= Date.parse(row.firstFailedAt) + RETRY_WINDOW_MS);
  return { version: 1, retries: Object.fromEntries(entries.slice(-256)),
    ...(value?.aliases ? { aliases: sanitizeEvidenceAliases(value.aliases, 'retry') } : {}) };
}

function deferFailedReview(retryState, batch, now, error) {
  for (const { key, retryKeys = [key], retry } of batch) {
    // Bind every removed key to its exact prior record. The short writer can
    // replace an unchanged baseline hold without counting its attempts twice.
    const superseded = [...new Set(retryKeys)].filter(previousKey => previousKey !== key
      && Object.hasOwn(retryState.retries, previousKey))
      .map(previousKey => ({ key: previousKey, recordHash: reviewFingerprint(retryState.retries[previousKey]) }));
    const previous = retry || retryState.retries[key];
    const attempts = Math.min(3, (previous?.attempts || 0) + 1);
    const firstFailedAt = previous?.firstFailedAt || now.toISOString();
    const backoffMs = attempts === 1 ? 3600000 : 6 * 3600000;
    const until = attempts >= 3 ? Date.parse(firstFailedAt) + RETRY_WINDOW_MS
      : Math.min(Date.parse(firstFailedAt) + RETRY_WINDOW_MS,
        +now + Math.max(backoffMs, Number(error?.retryAfterMs) || 0));
    retryState.retries[key] = { attempts, firstFailedAt, lastFailedAt: now.toISOString(),
      nextRetryAt: new Date(until).toISOString(), ...(superseded.length ? { superseded } : {}) };
    for (const previousKey of retryKeys) if (previousKey !== key) delete retryState.retries[previousKey];
  }
}

function finishReviewStats(stats, selectedDeals) {
  stats.freshnessMet = selectedDeals > 0 && stats.aiReviewedDeals + stats.cachedDeals === selectedDeals
    && !stats.deferredDuplicateDealIDs.length && !stats.uncachedIncompleteGroups;
  stats.status = !selectedDeals ? 'empty' : stats.freshnessMet && !stats.failedDeals ? 'complete' : 'degraded';
  return stats;
}

function completeReviews(value, deals) {
  const ids = new Map(deals.map(deal => [deal.id, deal.duplicateCandidateIDs]));
  const rows = value?.reviews;
  return Array.isArray(rows) && rows.length === ids.size
    && new Set(rows.map(row => row?.dealID)).size === ids.size
    && rows.every(row => ids.has(row?.dealID)
      && (row.reason !== 'duplicate' || ids.get(row.dealID)?.includes(row.duplicateDealID))
      && ['keep', 'flag', 'remove'].includes(row.decision)
      && [...AUTO_REMOVE_REASONS, 'ok', 'weak_evidence', 'wrong_category', 'unclear'].includes(row.reason)
      && Number.isFinite(row.confidence) && row.confidence >= 0 && row.confidence <= 1
      && typeof row.message === 'string' && typeof row.suggestion === 'string'
      && row.proposedPatch && !Array.isArray(row.proposedPatch) && typeof row.proposedPatch === 'object'
      && Object.values(row.proposedPatch).every(value => typeof value === 'string'));
}

// Candidate comparisons span the selected feed and remain stable when the feed
// is reordered. Keep the other offer's actual conditions in the model input.
export function duplicateIndex(deals) {
  const normalized = value => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const entries = deals.map(deal => ({
    id: deal.id, brand: normalized(deal.brand), title: normalized(deal.title),
    url: canonicalDealUrl(deal.url), tokens: new Set(significantTokens(deal.title)),
    summary: { id: deal.id, brand: deal.brand, title: deal.title, description: deal.description, url: deal.url,
      location: deal.location, expires: deal.expires, validFrom: deal.validFrom, validUntil: deal.validUntil,
      sourceStatus: deal.targetEvidence?.status },
  })).sort((a, b) => a.id.localeCompare(b.id, 'en'));
  function related(a, b) {
    if (a.brand && a.brand === b.brand || a.url && a.url === b.url || a.title && a.title === b.title) return true;
    const shared = [...a.tokens].filter(token => b.tokens.has(token)).length;
    return shared >= 2 && shared >= Math.min(a.tokens.size, b.tokens.size) / 2;
  }
  return new Map(entries.map(entry => [entry.id, entries
    .filter(other => other.id !== entry.id && related(entry, other)).map(other => other.summary)]));
}

// Ordering only. Neither a queue entry nor a previous report is evidence for
// a review. All source, clock, peer, retry and admission checks run afresh.
export function pendingReviewOrder(report, now) {
  const at = Date.parse(report?.generatedAt);
  if (report?.source !== 'github-live-deal-llm-review' || report.mode !== 'cache-reconcile'
      || report.apply !== false || report.inProgress !== false || !report.reconciliation
      || !Number.isFinite(at) || at > +now || +now - at > 7 * 86400000
      || !Array.isArray(report.reviews) || !Array.isArray(report.targetEvidence)) return [];
  const covered = new Set(report.reviews.map(row => row?.dealID));
  // Recover the missing set on first rollout from the last reconciled snapshot.
  const pending = Array.isArray(report.reviewCache?.pendingDealIDs) ? report.reviewCache.pendingDealIDs :
    [...report.targetEvidence.map(row => row?.dealID),
      ...(Array.isArray(report.reconciliation.excludedDealIds) ? report.reconciliation.excludedDealIds : [])];
  return [...new Set(pending.filter(id => typeof id === 'string' && id.length > 0 && id.length <= 120
    && !covered.has(id)))].slice(0, 160);
}

export async function reviewLiveDealBatches(compactDeals, { cache, originals = compactDeals,
  now = new Date(), model = MODEL, chunkSize = CHUNK_SIZE, classify = requestLiveDealChunk,
  retryState: savedRetries, checkpoint = async () => {}, maxBatches = Infinity,
  maxRunMs = Infinity, clock = Date.now, background = BACKGROUND_REVIEW,
  refreshCached = false, excludedDealIds = [], pendingDealIDs = [] } = {}) {
  const store = cache || { version: 1, entries: {} };
  const retryState = liveReviewRetryState(savedRetries, now);
  const startedAt = clock();
  const originalById = new Map(originals.map(deal => [deal.id, deal]));
  const comparisons = duplicateIndex(compactDeals);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vienna',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const policyKey = reviewFingerprint({ kind: 'live-review-per-deal-v2', model, prompt: liveReviewRequest.toString(),
    minConfidence: MIN_REMOVE_CONFIDENCE, reasons: [...AUTO_REMOVE_REASONS] });
  const reviews = new Map();
  const errors = [];
  const pending = [];
  const refresh = [];
  const excluded = new Set(excludedDealIds);
  const referenceDate = now.toISOString();
  const { mode, requestLimitUsd } = loadAiCreditPolicy();
  const uncappedRequestCost = mode === 'provider-enforced' && requestLimitUsd === null;
  function sizeIssue(inputs, peers) {
    try {
      const request = liveReviewRequest(inputs, referenceDate, peers, model);
      const prepared = prepareFreeCreditCall(CHAT_COMPLETIONS_URL, { method: 'POST', ...request },
        { background, executionProfile: requestedReviewExecutionProfile(model, background) });
      return !uncappedRequestCost && prepared.reservedUsd > requestLimitUsd ? 'request-cost-limit' : '';
    } catch (error) {
      if (error.budgetReason === 'input-limit') return error.budgetReason;
      throw error;
    }
  }
  const maxBatch = Math.max(1, Math.min(CHUNK_SIZE, Math.trunc(chunkSize) || CHUNK_SIZE));
  // Time passing can invalidate a cached decision, but it does not authorize an
  // early retry of the identical ambiguous request. Source evidence stays bound;
  // only explicitly known prior policies can carry a failure hold forward.
  const failedClocks = [...new Set(Object.values(retryState.retries)
    .map(row => row.lastFailedAt || row.firstFailedAt))]
    .filter(at => Number.isFinite(Date.parse(at)) && Date.parse(at) <= +now);
  const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const stats = reviewStats();
  stats.refreshedDeals = 0;
  stats.deferredRefreshDeals = 0;
  stats.calendarRefreshDeferredDeals = 0;
  for (const deal of compactDeals) {
    if (excluded.has(deal.id)) { stats.deferredDeals++; continue; }
    const peers = comparisons.get(deal.id);
    const input = { ...deal, duplicateCandidateIDs: peers.map(other => other.id) };
    const rawEvidence = { input, original: originalById.get(deal.id), peers };
    const evidence = canonicalReviewEvidence(rawEvidence);
    const previousEvidence = canonicalReviewEvidenceBeforeInstagramFooter(rawEvidence);
    // Existing keys still require every old source byte to match. Retaining
    // their frozen projection prevents a presentation fix from bypassing a
    // saved failure hold or discarding an otherwise identical completed review.
    const compatibleEvidence = [evidence];
    if (reviewFingerprint(previousEvidence) !== reviewFingerprint(evidence)) compatibleEvidence.push(previousEvidence);
    // A fresh source check with the same unavailable response or unknown end
    // adds no new evidence for the model. Explicit date/age boundaries and
    // relative wording still invalidate, and the 72-hour hard TTL remains.
    const clock = reviewClockContext(reviewClockEvidence(evidence), now, { liveFeedReview: true });
    const key = reviewFingerprint({ policyKey, evidence, clock });
    const retryKeys = new Set();
    for (const retryPolicyKey of new Set([policyKey, ...HISTORICAL_RETRY_POLICY_KEYS])) {
      for (const projection of compatibleEvidence) {
        const currentRetryKey = reviewFingerprint({ policyKey: retryPolicyKey, evidence: projection,
          clock: reviewClockContext(reviewClockEvidence(projection), now, { liveFeedReview: true }) });
        if (retryState.retries[currentRetryKey]) retryKeys.add(currentRetryKey);
        for (const aliasKey of resolveEvidenceAliases(retryState.aliases, { kind: 'retry', evidence: projection,
          policyKey: retryPolicyKey, now, records: retryState.retries })) retryKeys.add(aliasKey);
        for (const at of failedClocks) {
          const previousKey = reviewFingerprint({ policyKey: retryPolicyKey, evidence: projection,
            clock: reviewClockContext(reviewClockEvidence(projection), new Date(at), { liveFeedReview: true }) });
          if (retryState.retries[previousKey]) retryKeys.add(previousKey);
        }
      }
    }
    const matchingRetries = [...retryKeys].map(previousKey => retryState.retries[previousKey]);
    // Older versions could record the same evidence under several clocks.
    // Each distinct old key records separate failed calls. Preserve their known
    // attempts (capped at three) and every existing hold, not the first match.
    const attempts = Math.min(3, matchingRetries.reduce((sum, row) => sum + row.attempts, 0));
    const firstFailedMs = Math.min(...matchingRetries.map(row => Date.parse(row.firstFailedAt)));
    const retry = matchingRetries.length ? {
      attempts,
      firstFailedAt: new Date(firstFailedMs).toISOString(),
      nextRetryAt: new Date(Math.max(...matchingRetries.map(row => Date.parse(row.nextRetryAt)),
        attempts >= 3 ? firstFailedMs + RETRY_WINDOW_MS : 0)).toISOString(),
    } : undefined;
    const cacheKeys = [...new Set(compatibleEvidence.flatMap(projection => [
      reviewFingerprint({ policyKey, evidence: projection,
        clock: reviewClockContext(reviewClockEvidence(projection), now, { liveFeedReview: true }) }),
      ...resolveEvidenceAliases(store.aliases, { kind: 'cache', evidence: projection, policyKey, now, records: store.entries }),
    ]))];
    const cached = cacheKeys.map(cacheKey => cachedSourceReview(store, cacheKey, { now, liveFeedReview: true,
      validate: row => completeReviews({ reviews: [row] }, [input]) }))
      .filter(Boolean).sort((a, b) => Date.parse(b.reviewedAt) - Date.parse(a.reviewedAt))[0];
    if (cached && (cached.result.decision !== 'remove' || cached.day === today)) {
      // An older still-valid result must not erase a later failed refresh hold.
      const lastFailure = Math.max(0, ...matchingRetries.map(row => Date.parse(row.lastFailedAt || row.firstFailedAt)));
      if (Date.parse(cached.reviewedAt) >= lastFailure) {
        delete retryState.retries[key];
        for (const previousKey of retryKeys) delete retryState.retries[previousKey];
      }
      reviews.set(deal.id, cached.result);
      stats.cachedDeals++;
      stats.reusedReviews.push({ dealIDs: [deal.id], reviewedAt: cached.reviewedAt,
        execution: reviewExecutionMetadata(cached.execution, model, { legacy: !Object.hasOwn(cached, 'execution') }) });
      if (refreshCached && (!retry || Date.parse(retry.nextRetryAt) <= +now)) {
        const oldExpiryMs = Date.parse(cached.reviewedAt) + RETRY_WINDOW_MS;
        // Inspect only existing daily assessments. At TTL equality a source
        // clock change is still mandatory; TTL alone is not a source boundary.
        const nextClockBoundaryMs = [1, 2, 3].map(days => +now + days * 86400000).find(at => {
          const future = new Date(at);
          const futureClock = reviewClockContext(reviewClockEvidence(evidence), future, { liveFeedReview: true });
          const futureResultClock = reviewClockContext(cached.result, future, { liveFeedReview: true });
          const futureDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Vienna',
            year: 'numeric', month: '2-digit', day: '2-digit' }).format(future);
          return reviewFingerprint(clock) !== reviewFingerprint(futureClock)
            || futureResultClock.day && futureResultClock.day !== cached.day
            || cached.result.decision === 'remove' && futureDay !== cached.day;
        }) || Infinity;
        // An optional renewal cannot carry a known source/date/result boundary.
        // Keep mandatory work first and favor older rows whose renewal lasts.
        if (nextClockBoundaryMs <= oldExpiryMs) {
          stats.calendarRefreshDeferredDeals++;
          stats.deferredRefreshDeals++;
        } else refresh.push({ input, peers, key, retryKeys: [...retryKeys], retry,
          refresh: true, previousReviewedAt: cached.reviewedAt, nextClockBoundaryMs });
      }
    } else {
      if (retry && Date.parse(retry.nextRetryAt) > +now) {
        stats.deferredDeals++;
        stats.retryDeferredDeals++;
        if (!stats.nextRetryAt || retry.nextRetryAt < stats.nextRetryAt) stats.nextRetryAt = retry.nextRetryAt;
      } else pending.push({ input, peers, key, retryKeys: [...retryKeys], retry });
    }
  }
  // An old failing first group must not starve untouched offers on every
  // daily run. Retry the previously failed evidence after unattempted work.
  // Daily evidence changes can otherwise keep the first 48 offers ahead
  // of untouched work indefinitely. Preserve FIFO even if the feed reorders.
  const position = new Map(pendingDealIDs.map((id, i) => [id, i]));
  const priority = id => position.get(id) ?? position.size;
  pending.sort((a, b) => Number(Boolean(a.retry)) - Number(Boolean(b.retry))
    || priority(a.input.id) - priority(b.input.id));
  stats.priorPendingEligible = pending.filter(row => position.has(row.input.id)).length;
  // When fresh work would take every slot again, make room for a single
  // small group of previously deferred retries *after* the first new batch.
  // Active failure holds were filtered above. Never mix the two group types.
  const firstRetry = pending.findIndex(row => row.retry);
  if (maxBatches > 1 && firstRetry > (maxBatches - 1) * maxBatch) {
    const due = pending.slice(firstRetry, firstRetry + Math.min(3, maxBatch))
      .filter(row => position.has(row.input.id));
    if (due.length) pending.splice(maxBatch, 0, ...pending.splice(firstRetry, due.length));
  }
  refresh.sort((a, b) => Date.parse(a.previousReviewedAt) - Date.parse(b.previousReviewedAt)
    || Number(Number.isFinite(a.nextClockBoundaryMs)) - Number(Number.isFinite(b.nextClockBoundaryMs))
    || a.input.id.localeCompare(b.input.id));
  pending.push(...refresh);
  const snapshot = async () => checkpoint({ cache: store, retryState,
    stats: { ...stats }, reviews: [...reviews.values()], errors: [...errors], usage: { ...usage } });
  const deferRows = rows => {
    stats.deferredDeals += rows.filter(row => !row.refresh).length;
    stats.deferredRefreshDeals += rows.filter(row => row.refresh).length;
  };
  await snapshot();
  // Fit unique peer summaries and new reviews under the existing provider
  // input ceiling. Preserve the review chunk cap and never drop peer evidence.
  for (let start = 0; start < pending.length;) {
    if (stats.aiCalls >= maxBatches || clock() - startedAt >= maxRunMs) {
      stats.requestLimitReached = stats.aiCalls >= maxBatches;
      stats.runtimeLimitReached = clock() - startedAt >= maxRunMs;
      deferRows(pending.slice(start));
      break;
    }
    const recovering = Boolean(pending[start].retry);
    let end = Math.min(start + (recovering ? Math.min(3, maxBatch) : maxBatch), pending.length);
    // Retry only after the existing hold, with a smaller group. A known failed
    // row must not rejoin a full new-work batch or reset its per-row attempt count.
    for (let next = start + 1; next < end; next++) {
      if (Boolean(pending[next].retry) !== recovering) { end = next; break; }
    }
    // Fill the last new-work batch with the oldest valid refreshes. Keeping a
    // separate partial batch here wastes scarce generations and creates TTL gaps.
    let batch, inputs, peers, issue;
    do {
      batch = pending.slice(start, end);
      end--;
      inputs = batch.map(item => item.input);
      peers = [...new Map(batch.flatMap(item => item.peers).map(peer => [peer.id, peer])).values()];
      issue = sizeIssue(inputs, peers);
    } while (batch.length > 1 && issue);
    start += batch.length;
    // A single offer with unusually many comparison candidates still gets a
    // factual review. Report the outstanding comparison and never cache it.
    const incompleteComparison = Boolean(issue && peers.length);
    if (incompleteComparison) {
      stats.deferredDuplicateDealIDs.push(inputs[0].id);
      inputs = [{ ...inputs[0], duplicateCandidateIDs: [] }];
      peers = [];
      issue = sizeIssue(inputs, peers);
    }
    if (issue) {
      deferRows(batch);
      errors.push(`Review input deferred for ${inputs[0].id}: ${issue}`);
      continue;
    }
    const remainingRunMs = Math.max(0, maxRunMs - (clock() - startedAt));
    const requiredBatchRunMs = background ? OPENAI_LIVE_REVIEW_BACKGROUND_TIMEOUT_MS + 5000 : OPENAI_MODEL_TIMEOUT_MS;
    if (remainingRunMs < requiredBatchRunMs) {
      // Admit only if the complete live wait and cancellation allowance fit. A previous
      // faster generation is not a reliable latency bound for another offer.
      stats.startBudgetDeferred = true;
      stats.requiredBatchRunMs = requiredBatchRunMs;
      stats.remainingRunMs = remainingRunMs;
      deferRows([...batch, ...pending.slice(start)]);
      break;
    }
    const batchStartedAt = clock();
    const attemptAt = new Date(+now + Math.max(0, batchStartedAt - startedAt));
    const savedRetryRows = structuredClone(retryState.retries);
    // Persist a conservative hold before a paid request can leave this process.
    // A killed runner cannot turn an uncertain generation back into untouched work.
    deferFailedReview(retryState, batch, attemptAt);
    retryState.inFlight = { ordinal: stats.aiCalls + 1, startedAt: attemptAt.toISOString(),
      keys: batch.map(row => row.key) };
    await snapshot();
    let result;
    try {
      result = await classify(inputs, referenceDate, peers, model,
        { remainingRunMs, background });
    } catch (error) {
      retryState.retries = savedRetryRows;
      delete retryState.inFlight;
      const budget = error instanceof AiCreditDeferred;
      const phase = budget || error instanceof ReviewFailure ? error.phase : 'classification';
      const code = budget ? error.budgetReason : error instanceof ReviewFailure ? error.code : 'classification-failed';
      if (phase === 'admission') {
        deferRows(batch);
      } else {
        stats.aiCalls++;
        stats.attemptedDeals += inputs.length;
        stats.failedDeals += inputs.length;
        deferFailedReview(retryState, batch, new Date(+now + Math.max(0, clock() - startedAt)), error);
      }
      const httpStatus = error instanceof ReviewFailure ? error.httpStatus : null;
      stats.failures.push({ phase, code, deals: inputs.length, ...(httpStatus ? { httpStatus } : {}),
        ...(budget && error.transportCode ? { transportCode: error.transportCode } : {}),
        ...(error.backgroundDiagnostics ? { backgroundDiagnostics: error.backgroundDiagnostics } : {}) });
      errors.push(`${phase}: ${code}${httpStatus ? ' (HTTP ' + httpStatus + ')' : ''}`);
      // Unknown errors can also follow a dispatched POST. Do not retry or send
      // the next batch after an ambiguous transport failure in this process.
      const transportFailure = phase === 'provider-transport' || ['TimeoutError', 'AbortError'].includes(error?.name);
      if (error?.haltBatch === true || transportFailure) {
        deferRows(pending.slice(start));
        await snapshot();
        break;
      }
      await snapshot();
      continue;
    }
    retryState.retries = savedRetryRows;
    delete retryState.inFlight;
    stats.largestCompletedBatchMs = Math.max(stats.largestCompletedBatchMs, clock() - batchStartedAt);
    let completed = 0;
    for (const field of Object.keys(usage)) usage[field] += Number(result?.usage?.[field] || 0);
    stats.aiCalls++;
    stats.attemptedDeals += inputs.length;
    const refreshedIds = new Set(batch.filter(item => item.refresh).map(item => item.input.id));
    if (!completeReviews(result?.parsed, inputs)) {
      if (refreshedIds.size) stats.incompleteRefreshGroups++;
      if (inputs.some(input => !refreshedIds.has(input.id))) stats.uncachedIncompleteGroups++;
      errors.push(`Incomplete or invalid AI review group: ${inputs.map(deal => deal.id).join(', ')}`);
      // Preserve valid new suggestions only in this run. A partial response
      // cannot renew/replace a prior valid cache or create a durable new review.
      const partial = Array.isArray(result?.parsed?.reviews) ? result.parsed.reviews : [];
      for (const input of inputs) {
        if (refreshedIds.has(input.id)) continue;
        const rows = partial.filter(row => row?.dealID === input.id);
        if (rows.length === 1 && rows[0].reason !== 'duplicate' && completeReviews({ reviews: rows }, [input])) {
          reviews.set(input.id, rows[0]);
          completed++;
        }
      }
      stats.aiReviewedDeals += completed;
      stats.failedDeals += inputs.length - completed;
      stats.failures.push({ phase: 'validation', code: 'invalid-review-group', deals: inputs.length - completed });
      deferFailedReview(retryState, batch, new Date(+now + Math.max(0, clock() - startedAt)));
      await snapshot();
      continue;
    }
    stats.aiReviewedDeals += inputs.length;
    if (refreshedIds.size) {
      stats.cachedDeals -= refreshedIds.size;
      stats.refreshedDeals += refreshedIds.size;
      stats.reusedReviews = stats.reusedReviews.filter(row => !refreshedIds.has(row.dealIDs[0]));
    }
    const keyById = new Map(batch.map(({ input, key }) => [input.id, key]));
    const retryKeysById = new Map(batch.map(({ input, retryKeys }) => [input.id, retryKeys]));
    const execution = reviewExecutionMetadata(result.execution, model);
    for (const row of result.parsed.reviews) {
      reviews.set(row.dealID, row);
      stats.completedReviewExecutions.push({ dealIDs: [row.dealID], execution,
        stored: !incompleteComparison });
      if (!incompleteComparison) {
        rememberSourceReview(store, keyById.get(row.dealID), row, now);
        store.entries[keyById.get(row.dealID)].execution = structuredClone(execution);
      }
      delete retryState.retries[keyById.get(row.dealID)];
      for (const previousKey of retryKeysById.get(row.dealID)) delete retryState.retries[previousKey];
    }
    await snapshot();
  }
  for (const item of pending) {
    const row = retryState.retries[item.key];
    if (row && Date.parse(row.nextRetryAt) > +now
      && (!stats.nextRetryAt || row.nextRetryAt < stats.nextRetryAt)) stats.nextRetryAt = row.nextRetryAt;
  }
  const unresolved = new Set(stats.deferredDuplicateDealIDs);
  stats.pendingDealIDs = compactDeals.map(row => row.id).filter(id => !reviews.has(id) || unresolved.has(id))
    .sort((a, b) => priority(a) - priority(b));
  await snapshot();
  return { reviews: compactDeals.map(deal => reviews.get(deal.id)).filter(Boolean), usage, errors,
    stats: finishReviewStats(stats, compactDeals.length), cache: store, retryState };
}

async function writeJson(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temporary, filePath);
}

export function reconcileTargetEvidence(deals, baselineFeed, stagedReport, now = new Date()) {
  const baseline = new Map((baselineFeed?.deals || []).map(deal => [deal.id, deal]));
  const items = Array.isArray(stagedReport?.targetEvidence) ? stagedReport.targetEvidence : [];
  if (new Set(items.map(item => item.dealID)).size !== items.length) throw Error('Duplicate staged source evidence');
  const saved = new Map(items.map(item => [item.dealID, item]));
  const materialKey = deal => reviewFingerprint(canonicalReviewEvidence({ input: compactDeal(deal, null), original: deal, peers: [] }));
  const excludedDealIds = [], accepted = [];
  for (const deal of deals) {
    const original = baseline.get(deal.id), evidence = saved.get(deal.id);
    const age = +now - Date.parse(evidence?.checkedAt || '');
    if (!original || !evidence || materialKey(deal) !== materialKey(original)
      || !Number.isFinite(age) || age < 0 || age >= RETRY_WINDOW_MS
      || evidence.sourceUrl !== cleanText(original.url, 500)) {
      excludedDealIds.push(deal.id);
    } else accepted.push(evidence);
  }
  return { byDealId: new Map(accepted.map(item => [item.dealID, item])), items: accepted,
    errors: excludedDealIds.map(id => `${id}: staged-source-evidence-unavailable-or-changed`),
    summary: { ...summarizeTargetEvidence(accepted), fetchedNow: false }, excludedDealIds };
}

async function main() {
  const generatedAt = new Date().toISOString();
  const feedBytes = await readFile(DEALS_PATH, 'utf8');
  const payload = JSON.parse(feedBytes);
  const deals = Array.isArray(payload.deals) ? payload.deals : [];
  const selectedDeals = deals.slice(0, MAX_DEALS);
  const dealById = new Map(selectedDeals.map((deal) => [cleanText(deal.id, 120), deal]));
  let stagedManifest, stagedReport;
  let targetEvidence;
  if (RECONCILE_ONLY) {
    if (APPLY || !process.env.DEAL_REVIEW_STAGED_INPUT_DIR) throw Error('Invalid live-review reconciliation mode');
    const stage = path.resolve(ROOT, process.env.DEAL_REVIEW_STAGED_INPUT_DIR);
    stagedManifest = JSON.parse(await readFile(path.join(stage, 'manifest.json'), 'utf8'));
    stagedReport = JSON.parse(await readFile(path.join(stage, 'result/live-deal-llm-review.json'), 'utf8'));
    const baselineFeed = JSON.parse(await readFile(path.join(stage, 'baseline/feed.json'), 'utf8'));
    if (!/^[a-f0-9]{64}$/.test(stagedManifest.stageId || '')) throw Error('Invalid staged review identity');
    targetEvidence = reconcileTargetEvidence(selectedDeals, baselineFeed, stagedReport, new Date(generatedAt));
  } else targetEvidence = await collectTargetEvidence(selectedDeals, generatedAt);
  const compactDeals = selectedDeals.map((deal) => {
    const dealID = cleanText(deal.id, 120);
    return compactDeal(deal, targetEvidence.byDealId.get(dealID));
  });
  const errors = [];
  let reviews = [];
  let usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  let reviewCache = reviewStats();

  if (!process.env.OPENAI_API_KEY && !RECONCILE_ONLY) {
    reviewCache.deferredDeals = compactDeals.length;
    errors.push('OPENAI_API_KEY fehlt, LLM-Review uebersprungen.');
  } else if (!compactDeals.length) {
    errors.push('Keine Deals im Live-Feed gefunden.');
  } else {
    let retryState;
    try { retryState = JSON.parse(await readFile(CHECKPOINT_PATH, 'utf8')); } catch {}
    let previousReport;
    try { previousReport = JSON.parse(await readFile(REPORT_PATH, 'utf8')); } catch {}
    const result = await reviewLiveDealBatches(compactDeals, { cache: loadSourceReviewCache(CACHE_PATH),
      originals: selectedDeals, now: new Date(generatedAt), retryState,
      pendingDealIDs: pendingReviewOrder(previousReport, new Date(generatedAt)),
      maxBatches: RECONCILE_ONLY ? 0 : MAX_BATCHES, maxRunMs: MAX_RUN_MS,
      refreshCached: !RECONCILE_ONLY && process.env.DEAL_REVIEW_REFRESH_CACHED === '1',
      excludedDealIds: targetEvidence.excludedDealIds || [],
      checkpoint: async ({ cache, retryState, stats, reviews, errors, usage }) => {
        // Only complete, validated groups enter the shared source-bound cache.
        // Save before the next provider POST and before independent later jobs.
        saveSourceReviewCache(CACHE_PATH, cache, new Date(generatedAt));
        await writeJson(CHECKPOINT_PATH, { ...retryState, generatedAt, completed: false,
          selectedDeals: compactDeals.length, completedDeals: stats.aiReviewedDeals,
          cachedDeals: stats.cachedDeals, failedDeals: stats.failedDeals, deferredDeals: stats.deferredDeals,
          maxBatchDeals: CHUNK_SIZE, maxProviderCalls: MAX_BATCHES, maxRunMs: MAX_RUN_MS });
        if (!RECONCILE_ONLY) await writeJson(REPORT_PATH, {
          generatedAt, source: 'github-live-deal-llm-review', model: MODEL,
          newGenerationExecutionProfile: configuredReviewExecution(MODEL, BACKGROUND_REVIEW),
          inProgress: true, ...(retryState.inFlight ? { inFlight: retryState.inFlight } : {}),
          apply: false, removedCount: 0, mode: 'slack-review-only', status: 'degraded', freshnessMet: false,
          selectedDeals: compactDeals.length, totalDealsBefore: deals.length,
          attemptedDeals: stats.attemptedDeals, completedDeals: stats.aiReviewedDeals,
          cachedDeals: stats.cachedDeals, failedDeals: stats.failedDeals, deferredDeals: stats.deferredDeals,
          reviewCache: stats, reviews, errors, usage,
          targetEvidence: targetEvidence.items, targetEvidenceSummary: targetEvidence.summary,
        });
      } });
    reviews = normalizeReviews(result.reviews, dealById);
    usage = result.usage;
    errors.push(...result.errors);
    reviewCache = result.stats;
    saveSourceReviewCache(CACHE_PATH, result.cache, new Date(generatedAt));
    await writeJson(CHECKPOINT_PATH, { ...result.retryState, generatedAt, completed: reviewCache.freshnessMet,
      nextRetryAt: reviewCache.nextRetryAt, selectedDeals: compactDeals.length,
      completedDeals: reviewCache.aiReviewedDeals, cachedDeals: reviewCache.cachedDeals,
      failedDeals: reviewCache.failedDeals, deferredDeals: reviewCache.deferredDeals,
      maxBatchDeals: CHUNK_SIZE, maxProviderCalls: MAX_BATCHES, maxRunMs: MAX_RUN_MS });
  }

  finishReviewStats(reviewCache, compactDeals.length);
  if (!process.env.OPENAI_API_KEY && !RECONCILE_ONLY) {
    if (process.env.ENABLE_LIVE_DEAL_LLM_REVIEW === '1') {
      reviewCache.status = 'degraded';
      reviewCache.failures.push({ phase: 'admission', code: 'missing-api-key', deals: compactDeals.length });
    } else reviewCache.status = 'skipped';
  }
  if (RECONCILE_ONLY && (stagedReport.inProgress || stagedReport.failedDeals > 0)) {
    reviewCache.status = 'degraded';
    errors.push(stagedReport.inProgress ? 'producer-generation-interrupted' : 'producer-review-failure');
  }
  const policyResult = applyPolicyOverrides(reviews, dealById, targetEvidence.byDealId);
  const rawPatchFieldCount = policyResult.reviews
    .reduce((sum, review) => sum + Object.keys(review.proposedPatch || {}).length, 0);
  const finalReviews = policyResult.reviews.map((review) => ({
    ...review,
    proposedPatch: sanitizeLlmProposedPatch(
      review,
      dealById.get(review.dealID) || {},
      targetEvidence.byDealId.get(review.dealID) || {},
    ),
  }));
  const acceptedPatchFieldCount = finalReviews
    .reduce((sum, review) => sum + Object.keys(review.proposedPatch || {}).length, 0);
  const removeReviews = finalReviews.filter(shouldRemove);
  const removedIDs = new Set(removeReviews.map((review) => review.dealID));
  const keptDeals = APPLY && removedIDs.size
    ? deals.filter((deal) => !removedIDs.has(cleanText(deal.id, 120)))
    : deals;
  const removedDeals = removeReviews.map((review) => {
    const deal = dealById.get(review.dealID) || {};
    return {
      id: review.dealID,
      title: cleanText(deal.title, 180),
      brand: cleanText(deal.brand, 90),
      description: cleanText(deal.description, 1200),
      category: cleanText(deal.category, 80),
      type: cleanText(deal.type, 40),
      logo: cleanText(deal.logo, 16),
      distance: cleanText(deal.distance || deal.location || deal.address, 200),
      url: cleanText(deal.url, 260),
      source: cleanText(deal.source, 160),
      originSource: cleanText(deal.originSource || deal.source, 160),
      pubDate: cleanText(deal.pubDate, 80),
      expires: cleanText(deal.expires, 120),
      expiresOriginal: cleanText(deal.expiresOriginal || deal.expires, 180),
      expiresPrecision: cleanText(deal.expiresPrecision, 40),
      expiresSource: cleanText(deal.expiresSource, 80),
      expiresDetectedFromUrl: Boolean(deal.expiresDetectedFromUrl),
      validOn: cleanText(deal.validOn, 32),
      validFrom: cleanText(deal.validFrom, 32),
      validUntil: cleanText(deal.validUntil, 32),
      expiryKind: cleanText(deal.expiryKind, 40),
      expiryDisplayText: cleanText(deal.expiryDisplayText, 180),
      qualityScore: Number(deal.qualityScore) || 0,
      votes: Number(deal.votes) || 1,
      priority: Number(deal.priority) || 3,
      hot: Boolean(deal.hot),
      isNew: Boolean(deal.isNew),
      slackTs: cleanText(deal.slackTs, 120),
      slackThreadTs: cleanText(deal.slackThreadTs, 120),
      approvedAt: cleanText(deal.approvedAt, 80),
      removedAutomatically: APPLY,
      reason: review.reason,
      confidence: review.confidence,
      message: review.message,
      sourceSystem: APPLY ? 'llm-live-review' : 'llm-live-review-candidate',
    };
  });
  const reviewCandidates = finalReviews
    .filter((review) => review.decision !== 'keep' || Object.keys(review.proposedPatch || {}).length > 0)
    .map((review) => {
      const deal = dealById.get(review.dealID) || {};
      return {
        id: review.dealID,
        title: cleanText(deal.title, 180),
        brand: cleanText(deal.brand, 90),
        description: cleanText(deal.description, 1200),
        category: cleanText(deal.category, 80),
        type: cleanText(deal.type, 40),
        distance: cleanText(deal.distance || deal.location || deal.address, 200),
        url: cleanText(deal.url, 260),
        pubDate: cleanText(deal.pubDate, 80),
        expires: cleanText(deal.expires, 120),
        reason: review.reason,
        confidence: review.confidence,
        message: review.message,
        suggestion: review.suggestion,
        proposedPatch: review.proposedPatch || {},
        decision: review.decision,
        sourceSystem: 'llm-live-review-candidate',
      };
    });

  const report = {
    generatedAt,
    source: 'github-live-deal-llm-review',
    model: MODEL,
    newGenerationExecutionProfile: RECONCILE_ONLY ? null : configuredReviewExecution(MODEL, BACKGROUND_REVIEW),
    aiEnabled: Boolean(process.env.OPENAI_API_KEY),
    mode: RECONCILE_ONLY ? 'cache-reconcile' : APPLY ? 'apply-approved-llm-removals' : 'slack-review-only',
    inProgress: false,
    apply: APPLY,
    applyRequested: APPLY_REQUESTED,
    removalsEnabled: LIVE_DEAL_REMOVALS_ENABLED,
    llmLiveRemovalsAllowed: LLM_LIVE_REMOVALS_ALLOWED,
    removalsPaused: !APPLY,
    minRemoveConfidence: MIN_REMOVE_CONFIDENCE,
    totalDealsBefore: deals.length,
    selectedDeals: compactDeals.length,
    status: reviewCache.status,
    freshnessMet: reviewCache.freshnessMet,
    attemptedDeals: reviewCache.attemptedDeals,
    completedDeals: reviewCache.aiReviewedDeals,
    failedDeals: reviewCache.failedDeals,
    deferredDeals: reviewCache.deferredDeals,
    cachedDeals: reviewCache.cachedDeals,
    reviewedDeals: finalReviews.length,
    totalDealsAfter: keptDeals.length,
    removedCount: APPLY ? removedDeals.length : 0,
    wouldRemoveCount: removedDeals.length,
    flaggedCount: finalReviews.filter((review) => review.decision === 'flag').length,
    policyOverrides: policyResult.overrides,
    targetEvidenceSummary: targetEvidence.summary,
    targetEvidenceErrors: targetEvidence.errors.slice(0, 50),
    errors,
    usage,
    reviewCache,
    freshTargetEvidenceChecks: RECONCILE_ONLY ? 0 : targetEvidence.summary.checkedDeals,
    reusedTargetEvidenceChecks: RECONCILE_ONLY ? targetEvidence.summary.checkedDeals : 0,
    ...(RECONCILE_ONLY ? { reconciliation: { stageId: stagedManifest.stageId,
      currentFeedHash: createHash('sha256').update(feedBytes).digest('hex'), checkedAt: generatedAt,
      modelRequests: 0, sourceRequests: 0, excludedDealIds: targetEvidence.excludedDealIds },
      producerSummary: { generatedAt: stagedReport.generatedAt, status: stagedReport.status,
        newGenerationExecutionProfile: stagedReport.newGenerationExecutionProfile || null,
        inProgress: Boolean(stagedReport.inProgress), reviewCache: stagedReport.reviewCache,
        attemptedDeals: stagedReport.attemptedDeals, completedDeals: stagedReport.completedDeals,
        failedDeals: stagedReport.failedDeals, deferredDeals: stagedReport.deferredDeals,
        cachedDeals: stagedReport.cachedDeals, usage: stagedReport.usage, errors: stagedReport.errors } } : {}),
    patchSanitization: {
      rawFieldCount: rawPatchFieldCount,
      acceptedFieldCount: acceptedPatchFieldCount,
      droppedFieldCount: rawPatchFieldCount - acceptedPatchFieldCount,
    },
    reviewCandidates,
    removalCandidates: removedDeals,
    removedDeals,
    reviews: finalReviews,
    targetEvidence: targetEvidence.items,
  };

  if (APPLY && keptDeals.length !== deals.length) {
    payload.deals = keptDeals;
    payload.totalDeals = keptDeals.length;
    payload.lastUpdated = generatedAt;
    await writeJson(DEALS_PATH, payload);
  }

  await writeJson(REPORT_PATH, report);
  console.log(`LLM live deal review (${reviewCache.status}): ${reviewCache.attemptedDeals} attempted, ${reviewCache.aiReviewedDeals} newly reviewed, ${reviewCache.failedDeals} failed, ${reviewCache.deferredDeals} deferred, ${reviewCache.cachedDeals} reused, ${APPLY ? removedDeals.length : 0} removed, ${APPLY ? 0 : removedDeals.length} would remove, ${errors.length} errors.`);
  if (reviewCache.status === 'degraded') process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((error) => {
    console.error('review-live-deals-llm failed:', error);
    process.exit(1);
  });
}
