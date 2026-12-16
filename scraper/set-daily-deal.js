import '../sentry/instrument.mjs';
// ============================================
// SET FEATURED DEALS - Reads your Slack replies and sets:
// - Deal des Tages via "deal 3" or just "3"
// - Deal der Woche via "woche 3" / "week 3"
// Runs at 13:30 Vienna (12:30 UTC), AFTER approve workflow at 13:00
// ============================================
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { cleanText, extractDealsFromThreadMessages, extractSlackMessageText } from './slack-digest-utils.js';
import { normalizeDealRecord } from './deal-normalization-utils.js';
import { freeCreditOpenAiFetch, modelForTask } from './ai-credit-budget.js';
import { inspectDealUrlHealth } from './expiry-utils.js';
import { featuredSelectionHistory, recentFeaturedDealIds, weeklyFeaturedSelectionHistory, recentWeeklyFeaturedDealIds } from './featured-selection-history.js';
import { FEATURED_SELECTION_POLICY_VERSION, rotationCandidatePool } from './featured-rotation-policy.js';
import { selectFeaturedDealWithOpenAI } from './featured-api-selection.js';
import { dailyAvailabilityReason, rankDailyFeaturedDeals, rankWeeklyFeaturedDeals, weeklyRedeemableDays } from './daily-featured-policy.js';
import { isVorteilsclubDeal, VORTEILSCLUB_REJECTION } from './deal-discovery-policy.js';
import { isApprovedChristmasConcert, isManualChristmasWeeklyPick } from './manual-weekly-event.js';
import { publicationTitleIssue } from './offer-title-utils.js';
import { cachedSourceReview, loadSourceReviewCache, rememberSourceReview, reviewClockContext,
    reviewFingerprint, saveSourceReviewCache } from './source-review-cache.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REVIEW_CACHE_PATH = path.join(__dirname, '..', 'docs', 'source-review-cache.json');

const SLACK_BOT_TOKEN = process.env.SLACK_BOT_TOKEN || '';
const SLACK_CHANNEL_ID = process.env.SLACK_CHANNEL_ID || '';
const FEATURED_LLM_MODEL = modelForTask('review');
const FEATURED_WEEKLY_LLM_REQUIRED = process.env.FEATURED_WEEKLY_LLM_REQUIRED === '1';
const FEATURED_API_SELECTION = 'automatic-openai-selection';
const FEATURED_ROTATION_FALLBACK = 'automatic-rotation-fallback';
const FEATURED_WEEKLY_LLM_MIN_CONFIDENCE = Math.max(0, Math.min(1, Number(process.env.FEATURED_WEEKLY_LLM_MIN_CONFIDENCE || 0.55)));
const FEATURED_TARGET_TIMEOUT_MS = Number(process.env.FEATURED_DEAL_TARGET_TIMEOUT_MS || process.env.URL_CHECK_TIMEOUT_MS || 7000);
const FOOD_DRINK_CATEGORIES = new Set(['essen', 'kaffee', 'trinken', 'getränke', 'getraenke', 'bars']);
const NON_FOOD_WEEKLY_CATEGORIES = new Set(['fitness', 'beauty', 'reisen', 'kultur', 'events', 'freizeit', 'kirche', 'gottesdienste', 'gemeinde', 'shopping', 'technik', 'streaming', 'gewinnspiel']);
const CHURCH_EVENT_SIGNAL_PATTERN = /\b(gottesdienst|kirche|freikirche|christlich|hillsong|icf|jesuszentrum|cig|gemeinde|worship|lobpreis|messe)\b/i;
const NON_FOOD_WEEKLY_OFFER_PATTERN = /\b(mini\s*golf|minigolf|golf|probetraining|fitness|fitnessstudio|museum|kino|kinoticket|festival|therme|ticket|flug|reise|shopping|parfum|beauty)\b/i;
const FOOD_DRINK_SIGNAL_PATTERN = /\b(essen|trinken|food|drink|drinks|getränk|getraenk|kaffee|coffee|espresso|latte|matcha|tee|tea|eis|eissalon|gelato|ice\s*cream|pizza|burger|döner|doener|kebab|falafel|sushi|ramen|nudel|noodle|brunch|frühstück|fruehstueck|croissant|bowl|restaurant|cafe|café|bistro|bar|cocktail|smoothie|saft|juice|cola|menü|menue|meal|lunch|dinner|snack|pommes|kuchen|torte|cookie|cookies|schoko\w*|erdbeer\w*|praline|wein|bier)\b/i;
const VIENNA_DAY_FORMATTER = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Vienna',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});

function getViennaDayKey(input = Date.now()) {
    const date = input instanceof Date ? input : new Date(input || Date.now());
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
    return VIENNA_DAY_FORMATTER.format(date);
}

function getViennaWeekKey(input = Date.now()) {
    const date = input instanceof Date ? input : new Date(input || Date.now());
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Europe/Vienna',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'short',
    }).formatToParts(date);
    const partMap = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const year = Number(partMap.year || 0);
    const month = Number(partMap.month || 0);
    const day = Number(partMap.day || 0);
    const weekday = String(partMap.weekday || '');
    const weekdayOffset = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[weekday];
    if (!year || !month || !day || typeof weekdayOffset !== 'number') return '';
    const monday = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    monday.setUTCDate(monday.getUTCDate() - weekdayOffset);
    return `${monday.getUTCFullYear()}-${String(monday.getUTCMonth() + 1).padStart(2, '0')}-${String(monday.getUTCDate()).padStart(2, '0')}`;
}

// ============================================
// Step 1: Find today's digest thread
// ============================================
async function findTodaysThread() {
    const res = await fetch(
          `https://slack.com/api/conversations.history?channel=${SLACK_CHANNEL_ID}&limit=20`,
      { headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}` } }
        );
    const data = await res.json();
    if (!data.ok) {
          console.log('Error fetching history:', data.error);
          return null;
    }

  // Find today's FreeFinder digest message
  const today = getViennaDayKey();
    const thread = data.messages.find(m => {
          const msgDate = getViennaDayKey(parseFloat(m.ts) * 1000);
          return msgDate === today && m.text && m.text.includes('FreeFinder Wien');
    });

  if (!thread) {
        console.log('No digest thread found for today');
        return null;
  }

  console.log('Found digest thread:', thread.ts);
    return thread.ts;
}

// ============================================
// Step 2: Read replies in thread, find your picks
// ============================================
function normalizePickCommandText(rawText) {
    return cleanText(rawText)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[.,;:!?()[\]{}"'/_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function parsePickCommand(rawText) {
    const text = normalizePickCommandText(rawText);
    if (!text) return null;

    let match = text.match(/^(?:deal(?:\s+der)?\s+woche|wochen\s*deal|wochendeal|woche|week|weekly|weekly\s*deal)\s*#?\s*(\d+)$/)
        || text.match(/^#?\s*(\d+)\s*(?:woche|wochendeal|week|weekly)$/);
    if (match) {
        return { kind: 'weekly', number: parseInt(match[1], 10) };
    }

    match = text.match(/^(?:deal(?:\s+des)?\s+tages|daily|today|heute|deal\s*#?\s*|#\s*)?(\d+)$/);
    if (match) {
        return { kind: 'daily', number: parseInt(match[1], 10) };
    }

    return null;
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

    const dmy = raw.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/);
    if (!dmy) return '';

    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]);
    const isoBase = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const iso = mode === 'expiry' ? `${isoBase}T23:59:59.999` : `${isoBase}T12:00:00.000`;
    const parsed = new Date(iso);
    return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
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

function applySlackEditsToDeals(deals, threadMessages) {
    const nextDeals = deals.map((deal, index) => ({
        ...deal,
        order: Number(deal?.order || index + 1),
    }));

    for (const message of threadMessages) {
        const parsed = parseSlackEditCommand(extractSlackMessageText(message));
        if (!parsed) continue;

        const targetIndex = findDealIndexByEditTarget(nextDeals, parsed.target);
        if (targetIndex < 0) continue;

        nextDeals[targetIndex] = {
            ...nextDeals[targetIndex],
            ...parsed.changes,
            editedInSlack: true,
            lastSlackEditTs: cleanText(message?.ts),
        };
    }

    return nextDeals;
}

async function findYourPicks(threadTs) {
    const res = await fetch(
          `https://slack.com/api/conversations.replies?channel=${SLACK_CHANNEL_ID}&ts=${threadTs}`,
      { headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}` } }
        );
    const data = await res.json();
    if (!data.ok) {
          console.log('Error fetching replies:', data.error);
          return null;
    }

  // Go through replies newest-first (skip the first message which is the bot's own digest)
  // Daily: "deal 3", "3"
  // Weekly: "woche 3", "week 3"
  const picks = { daily: null, weekly: null };
  for (const msg of data.messages.slice(1).reverse()) {
        const parsed = parsePickCommand(msg.text || '');
        if (!parsed) continue;
        if (!picks[parsed.kind]) {
            picks[parsed.kind] = parsed.number;
            picks[`${parsed.kind}PickedAt`] = new Date(Number(msg.ts) * 1000).toISOString();
            console.log(`Found ${parsed.kind} pick:`, parsed.number, 'from message:', msg.text);
        }
        if (picks.daily && picks.weekly) break;
  }

  if (!picks.daily && !picks.weekly) {
      console.log('No picks found in thread replies');
  }
    return picks;
}

async function getThreadMessages(threadTs) {
    const res = await fetch(
          `https://slack.com/api/conversations.replies?channel=${SLACK_CHANNEL_ID}&ts=${threadTs}&limit=200`,
      { headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}` } }
        );
    const data = await res.json();
    if (!data.ok) {
          console.log('Error fetching replies:', data.error);
          return [];
    }

    return Array.isArray(data.messages) ? data.messages : [];
}

async function getBotUserId() {
    const res = await fetch('https://slack.com/api/auth.test', {
      headers: { Authorization: `Bearer ${SLACK_BOT_TOKEN}` }
    });
    const data = await res.json();
    return data.ok ? (data.user_id || '') : '';
}

function findPickedDeal(deals, pickNumber) {
  const exactMatch = deals.find((deal) => Number(deal?.order) === Number(pickNumber));
  if (exactMatch) return exactMatch;

  return null;
}

function hasHumanApproval(message, botUserId) {
    const reactions = Array.isArray(message?.reactions) ? message.reactions : [];
    const checks = reactions.filter((r) => ['white_check_mark', 'heavy_check_mark', 'check'].includes(r.name));
    return checks.some((reaction) => Array.isArray(reaction.users) && reaction.users.some((user) => user && user !== botUserId));
}

function loadApprovedDeals() {
    const dealsPath = path.join(__dirname, '..', 'docs', 'deals.json');
    try {
        if (!fs.existsSync(dealsPath)) return [];
        const parsed = JSON.parse(fs.readFileSync(dealsPath, 'utf-8'));
        return Array.isArray(parsed?.deals) ? parsed.deals : [];
    } catch (error) {
        console.log('Could not read deals.json:', error.message);
        return [];
    }
}

function findApprovedDealMatch(approvedDeals, deal) {
    if (!deal) return null;
    const exact = deal.id && approvedDeals.find(candidate => candidate.id === deal.id);
    if (exact) return exact;
    const byUrl = deal.url ? approvedDeals.filter(candidate => candidate.url === deal.url) : [];
    return byUrl.length === 1 ? byUrl[0] : null;
}

// A digest reply chooses a live record. Its older text or a pending Slack
// edit must not override a title correction, source evidence or a newer expiry.
function resolveDigestFeaturedDeal(approvedDeals, pickedDeal) {
    const live = findApprovedDealMatch(approvedDeals, pickedDeal);
    if (!live || (pickedDeal.id && live.id !== pickedDeal.id)) return null;
    return live;
}

function clipText(value, maxLength = 1000) {
    return cleanText(value || '').slice(0, maxLength);
}

function compactFeaturedEvidence(health = null) {
    if (!health) return null;
    const hints = health.contentHints || {};
    const dates = health.dateHints || {};
    return {
        invalid: Boolean(health.invalid),
        transientError: Boolean(health.transientError),
        blockedByProtection: Boolean(health.blockedByProtection),
        status: health.status || null,
        reason: clipText(health.reason || '', 180),
        finalUrl: clipText(health.finalUrl || '', 360),
        pageTitle: clipText(hints.title || '', 220),
        pageDescription: clipText(hints.description || '', 360),
        pageHeading: clipText(hints.heading || '', 180),
        textSnippet: clipText(hints.textSnippet || '', 900),
        publicationDate: clipText(dates.publicationDate || '', 80),
        validOn: clipText(dates.validOn || '', 40),
        validFrom: clipText(dates.validFrom || '', 40),
        validUntil: clipText(dates.validUntil || '', 40),
        targetDateRaw: clipText(dates.targetDateRaw || '', 160),
    };
}

function isFoodDrinkDeal(deal = {}) {
    const normalized = normalizeDealRecord(deal || {});
    const category = cleanText(normalized.category || '').toLowerCase();
    const primarySignal = [normalized.brand, normalized.title, normalized.type]
        .map((value) => cleanText(value)).join(' ');
    const signal = [
        normalized.brand,
        normalized.title,
        normalized.description,
        normalized.distance,
        normalized.type,
        normalized.url,
    ].map((value) => cleanText(value)).join(' ');

    if (NON_FOOD_WEEKLY_CATEGORIES.has(category)) return false;
    if (CHURCH_EVENT_SIGNAL_PATTERN.test(signal)) return false;
    if (NON_FOOD_WEEKLY_OFFER_PATTERN.test(primarySignal)) return false;
    if (['event', 'info'].includes(cleanText(normalized.type || '').toLowerCase())) return false;
    if (FOOD_DRINK_CATEGORIES.has(category)) return true;

    if (category === 'supermarkt') return FOOD_DRINK_SIGNAL_PATTERN.test(signal);
    return FOOD_DRINK_SIGNAL_PATTERN.test(signal);
}

async function reviewWeeklyDealActiveWithLLM(deal, options = {}) {
    const now = options.now instanceof Date ? options.now : new Date();
    const normalized = normalizeDealRecord(deal || {});
    const url = cleanText(normalized.url || '');
    const resultBase = {
        enabled: Boolean(process.env.OPENAI_API_KEY),
        model: FEATURED_LLM_MODEL,
        checkedAt: now.toISOString(),
        decision: 'skipped',
        confidence: 0,
        reason: '',
        evidence: null,
    };

    if (!process.env.OPENAI_API_KEY) {
        return {
            ...resultBase,
            reason: 'OPENAI_API_KEY fehlt; deterministischer Aktivitätscheck verwendet.',
            allowed: !FEATURED_WEEKLY_LLM_REQUIRED,
        };
    }

    let evidence = null;
    if (/^https?:\/\//i.test(url)) {
        try {
            evidence = compactFeaturedEvidence(await (options.inspectUrl || inspectDealUrlHealth)(url, { timeoutMs: FEATURED_TARGET_TIMEOUT_MS }));
        } catch (error) {
            evidence = {
                invalid: false,
                transientError: true,
                blockedByProtection: false,
                status: null,
                reason: clipText(error?.message || error, 180),
                finalUrl: url,
            };
        }
    } else {
        evidence = {
            invalid: true,
            transientError: false,
            blockedByProtection: false,
            status: null,
            reason: 'fehlender prüfbarer Ziellink',
            finalUrl: '',
        };
    }

    if (evidence?.invalid && !evidence?.transientError && !evidence?.blockedByProtection) {
        return {
            ...resultBase,
            decision: 'inactive',
            confidence: 1,
            reason: `Ziellink ungültig: ${evidence.reason || 'unbekannt'}`,
            evidence,
            allowed: false,
        };
    }

    const cache = options.cache || loadSourceReviewCache(REVIEW_CACHE_PATH);
    const cacheable = evidence?.status >= 200 && evidence.status < 300 && !evidence.invalid
        && !evidence.transientError && !evidence.blockedByProtection
        && Boolean(evidence.pageTitle || evidence.pageHeading || evidence.textSnippet);
    const cacheKey = reviewFingerprint({ kind: 'weekly-active', model: FEATURED_LLM_MODEL,
        policy: reviewWeeklyDealActiveWithLLM.toString(), threshold: FEATURED_WEEKLY_LLM_MIN_CONFIDENCE,
        deal: normalized, evidence, day: getViennaDayKey(now), clock: reviewClockContext({ deal: normalized, evidence }, now) });
    const validate = value => value?.decision === 'active' && value.allowed === true
        && Number.isFinite(value.confidence) && value.confidence >= FEATURED_WEEKLY_LLM_MIN_CONFIDENCE
        && typeof value.reason === 'string';
    const cached = cacheable ? cachedSourceReview(cache, cacheKey, { now, maxAgeMs: 6 * 3600000, validate }) : null;
    if (cached) return { ...cached.result, evidence, cacheHit: true,
        reusedAt: now.toISOString(), reviewedAt: cached.reviewedAt };

    try {
        const response = await (options.request || freeCreditOpenAiFetch)('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
            },
            body: JSON.stringify({
                model: FEATURED_LLM_MODEL,
                response_format: {
                    type: 'json_schema',
                    json_schema: {
                        name: 'freefinder_featured_weekly_active_check',
                        strict: true,
                        schema: {
                            type: 'object',
                            additionalProperties: false,
                            properties: {
                                decision: { type: 'string', enum: ['active', 'inactive', 'unclear'] },
                                confidence: { type: 'number' },
                                reason: { type: 'string' },
                            },
                            required: ['decision', 'confidence', 'reason'],
                        },
                    },
                },
                messages: [
                    {
                        role: 'system',
                        content: [
                            'Du prüfst genau einen FreeFinder Deal der Woche für Wien.',
                            'Der Deal der Woche darf nur gesetzt werden, wenn er ein Essen- oder Trinken-Deal ist und heute noch aktiv wirkt.',
                            'Nutze die App-Daten und die Zielseiten-Evidence. Wenn ein Ablaufdatum in der Vergangenheit liegt, entscheide inactive.',
                            'Wenn der Zielseiten-Text den Deal, die Marke oder den Vorteil nicht bestätigt, entscheide unclear oder inactive.',
                            'Bei Bot-Schutz oder temporären Fehlern entscheide unclear, außer App-Daten zeigen eindeutig ein künftiges Ablaufdatum.',
                            'Antworte ausschließlich im JSON-Schema.',
                        ].join(' '),
                    },
                    {
                        role: 'user',
                        content: JSON.stringify({
                            referenceDate: now.toISOString(),
                            timezone: 'Europe/Vienna',
                            deal: {
                                id: clipText(normalized.id || '', 120),
                                brand: clipText(normalized.brand || '', 100),
                                title: clipText(normalized.title || '', 180),
                                description: clipText(normalized.description || '', 360),
                                category: clipText(normalized.category || '', 80),
                                type: clipText(normalized.type || '', 80),
                                distance: clipText(normalized.distance || '', 180),
                                url,
                                expires: clipText(normalized.expiryDisplayText || normalized.expires || normalized.expiresOriginal || '', 180),
                                validOn: clipText(normalized.validOn || '', 40),
                                validFrom: clipText(normalized.validFrom || '', 40),
                                validUntil: clipText(normalized.validUntil || '', 40),
                                pubDate: clipText(normalized.pubDate || normalized.approvedAt || '', 80),
                            },
                            targetEvidence: evidence,
                        }),
                    },
                ],
            }),
        });

        const text = await response.text();
        if (!response.ok) throw new Error(`OpenAI HTTP ${response.status}: ${text.slice(0, 220)}`);
        const parsed = JSON.parse(JSON.parse(text)?.choices?.[0]?.message?.content || '{}');
        const decision = cleanText(parsed.decision || '').toLowerCase();
        const confidence = Math.max(0, Math.min(1, Number(parsed.confidence) || 0));
        const allowed = decision === 'active' && confidence >= FEATURED_WEEKLY_LLM_MIN_CONFIDENCE;
        const result = {
            ...resultBase,
            decision,
            confidence,
            reason: clipText(parsed.reason || '', 240),
            evidence,
            allowed,
        };
        if (cacheable && validate(result)) {
            rememberSourceReview(cache, cacheKey, result, now);
            if (!options.cache) saveSourceReviewCache(REVIEW_CACHE_PATH, cache, now);
        }
        return { ...result, cacheHit: false };
    } catch (error) {
        return {
            ...resultBase,
            decision: 'error',
            confidence: 0,
            reason: clipText(error?.message || error, 240),
            evidence,
            allowed: !FEATURED_WEEKLY_LLM_REQUIRED,
        };
    }
}

function featuredTitleRejection(deal) {
    const reason = publicationTitleIssue(deal);
    return reason ? { eligible: false, reason, llmActiveCheck: null,
        message: `Bitte zuerst den Titel des Live-Deals korrigieren (${reason}).` } : null;
}

async function getFeaturedDealEligibility(deal, kind = 'daily', options = {}) {
    if (isVorteilsclubDeal(deal)) return { eligible: false, reason: VORTEILSCLUB_REJECTION, llmActiveCheck: null };
    const rejection = featuredTitleRejection(deal);
    if (rejection) return rejection;
    const now = options.now instanceof Date ? options.now : new Date();
    const normalized = normalizeDealRecord(deal || {});

    if (kind !== 'weekly') {
        const reason = !cleanText(normalized.id || normalized.url) ? 'not_live' : dailyAvailabilityReason(deal || {}, now);
        return { eligible: !reason, reason: reason || 'daily_live', llmActiveCheck: null };
    }

    if (options.manualEventPick === true && isApprovedChristmasConcert(deal, now)) {
        return { eligible: true, reason: 'weekly_approved_manual_event', llmActiveCheck: null };
    }

    if (!cleanText(normalized.id || normalized.url) || !weeklyRedeemableDays(deal || {}, now).length) {
        return { eligible: false, reason: 'weekly_no_remaining_redemption_day', llmActiveCheck: null };
    }

    if (!isFoodDrinkDeal(normalized)) {
        return { eligible: false, reason: 'weekly_not_food_or_drink', llmActiveCheck: null };
    }

    if (options.llmEnabled === false) {
        return {
            eligible: true,
            reason: 'weekly_food_or_drink_llm_disabled',
            llmActiveCheck: { enabled: false, decision: 'skipped', reason: 'LLM check disabled by caller.' },
        };
    }

    const llmActiveCheck = await reviewWeeklyDealActiveWithLLM(normalized, { ...options, now });
    return {
        eligible: Boolean(llmActiveCheck.allowed),
        reason: llmActiveCheck.allowed ? 'weekly_food_or_drink_llm_active' : 'weekly_llm_not_active',
        llmActiveCheck,
    };
}

function loadExistingFeaturedDeal(kind) {
    const fileName = kind === 'weekly' ? 'deal-of-the-week.json' : 'deal-of-the-day.json';
    const filePath = path.join(__dirname, '..', 'docs', fileName);
    try {
        if (!fs.existsSync(filePath)) return null;
        return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    } catch (error) {
        console.log(`Could not read ${fileName}:`, error.message);
        return null;
    }
}

function normalizeFeaturedDeal(deal = {}) {
    const rejection = featuredTitleRejection(deal);
    if (rejection) throw new Error(rejection.message);
    const normalized = normalizeDealRecord(deal);
    return {
        ...normalized,
        // The live feed is canonical. A second polishing pass can change an offer.
        title: deal.title,
        // An empty live logo is intentional after the cache rejected a broken URL.
        ...(Object.hasOwn(deal, 'logoUrl') ? { logoUrl: cleanText(deal.logoUrl || '') } : {}),
    };
}

function syncExistingFeaturedDeal(kind, existing, approvedDeal, eligibility = null) {
    if (!approvedDeal) return false;
    const normalized = normalizeFeaturedDeal(approvedDeal);
    const canonicalFields = {
        dealId: normalized.id,
        brand: normalized.brand,
        title: normalized.title,
        description: normalized.description,
        logo: normalized.logo || (kind === 'weekly' ? '🔥' : '🎯'),
        logoUrl: normalized.logoUrl || '',
        url: normalized.url,
        type: normalized.type,
        category: normalized.category || 'wien',
        distance: normalized.distance || 'Wien',
    };
    const changed = Object.entries(canonicalFields)
        .some(([field, value]) => cleanText(existing[field] || '') !== cleanText(value || ''));
    if (!changed) return false;

    const fileName = kind === 'weekly' ? 'deal-of-the-week.json' : 'deal-of-the-day.json';
    const outputPath = path.join(__dirname, '..', 'docs', fileName);
    const output = {
        ...existing,
        ...canonicalFields,
        ...(kind === 'weekly' ? { eligibility: eligibility || existing.eligibility || null } : {}),
        syncedAt: new Date().toISOString(),
    };
    fs.writeFileSync(outputPath, JSON.stringify(output, null, 2));
    console.log(`Synchronized existing ${kind} featured deal with live feed: ${normalized.brand} - ${normalized.title}`);
    return true;
}

async function isExistingFeaturedDealCurrent(kind, approvedDeals) {
    const existing = loadExistingFeaturedDeal(kind);
    if (!existing) return false;

    const expectedKey = kind === 'weekly' ? getViennaWeekKey() : getViennaDayKey();
    const actualKey = kind === 'weekly' ? cleanText(existing.week || '') : cleanText(existing.date || '');
    if (actualKey !== expectedKey) return false;

    const approvedDeal = findApprovedDealMatch(approvedDeals, {
        id: existing.dealId || existing.id || '',
        url: existing.url || '',
    });

    if (!approvedDeal) return false;

    if (kind === 'weekly' && existing.manualPick) {
        const manualEligibility = await getFeaturedDealEligibility(approvedDeal, kind, {
            llmEnabled: false, manualEventPick: isManualChristmasWeeklyPick(existing, approvedDeal),
        });
        if (!manualEligibility.eligible) {
            console.log(`Existing manual weekly featured deal is not eligible anymore: ${manualEligibility.reason}`);
        } else {
            syncExistingFeaturedDeal(kind, existing, approvedDeal, manualEligibility);
        }
        return manualEligibility.eligible;
    }

    const eligibility = await getFeaturedDealEligibility(approvedDeal || existing, kind);
    if (!eligibility.eligible) {
        console.log(`Existing ${kind} featured deal is not eligible anymore: ${eligibility.reason}`);
    } else {
        syncExistingFeaturedDeal(kind, existing, approvedDeal, eligibility);
    }
    return eligibility.eligible;
}

function isWeakAutomaticBrand(value) {
    const text = cleanText(value || '').toLowerCase();
    if (!text) return true;
    if (/^@/.test(text) || (/^[a-z0-9_.]{3,32}$/.test(text) && /[._]/.test(text))) return true;
    return /^(instagram|tiktok|wien|deal|gutschein|gratis|rabatt|angebot|restaurant|lieferung|jeder|jede|jedem|jeden)\b/.test(text)
        || /\bbestellung\b/.test(text);
}

function isAutomaticFeaturedPresentationReady(deal) {
    const normalized = normalizeDealRecord(deal || {});
    const title = cleanText(normalized.title || '');
    const description = cleanText(normalized.description || '');
    if (isWeakAutomaticBrand(normalized.brand)) return false;
    const offerPrefix = /^(?:App[- ]Coupons?|Drei[- ]Kunden):\s/i.test(title);
    if (!title || title.length > 140 || (/^[\w.@-]+:\s/i.test(title) && !offerPrefix)) return false;
    if (/&(?:[a-z][a-z0-9]+|#\d+|#x[a-f0-9]+);/i.test(`${title} ${description}`)) return false;
    if (description && normalizePickCommandText(description) === normalizePickCommandText(title)) return false;
    return true;
}

async function selectAutomaticFeaturedDeal(approvedDeals, options = {}) {
    const kind = options.kind || 'daily';
    const now = options.now instanceof Date ? options.now : new Date();
    const excludedIds = options.excludedIds instanceof Set ? options.excludedIds : new Set();
    const candidates = approvedDeals.filter(deal => isAutomaticFeaturedPresentationReady(deal) && isFoodDrinkDeal(deal));
    const recentDealIds = options.recentDealIds instanceof Set ? options.recentDealIds : new Set();
    let ranked = kind === 'daily'
        ? rankDailyFeaturedDeals(candidates.filter(deal => !excludedIds.has(deal.id)), now, { recentDealIds, currentId: options.currentId })
        : rankWeeklyFeaturedDeals(candidates, now, { excludedIds, recentDealIds, currentId: options.currentId });
    if (options.distinctFromId && ranked.some(({ deal }) => deal.id !== options.distinctFromId)) {
        ranked = ranked.filter(({ deal }) => deal.id !== options.distinctFromId);
    }
    if (!ranked.length) return null;
    const pinned = ranked.find(({ deal }) => deal.id === options.pinnedId);
    const verified = { eligible: true, reason: kind === 'daily' ? 'daily_verified_value' : 'weekly_verified_value' };
    const eligibilityFor = deal => kind === 'weekly' && FEATURED_WEEKLY_LLM_REQUIRED
        ? getFeaturedDealEligibility(deal, 'weekly', { ...options, now, llmEnabled: true }) : verified;
    if (pinned) {
        const eligibility = await eligibilityFor(pinned.deal);
        if (eligibility.eligible) return { ...pinned, eligibility, preserve: true };
        ranked = ranked.filter(candidate => candidate !== pinned);
        if (!ranked.length) return null;
    }

    ranked = rotationCandidatePool(ranked, { recentDealIds, previousId: options.previousId,
        previousPicks: options.previousPicks, deals: approvedDeals, now });
    let apiId = '';
    if (options.apiSelector) {
        apiId = await options.apiSelector(ranked, { kind, now });
        const selected = ranked.find(({ deal }) => deal.id === apiId);
        if (selected) ranked = [selected, ...ranked.filter(candidate => candidate !== selected)];
    }
    for (const candidate of ranked) {
        const { deal } = candidate;
        const eligibility = await eligibilityFor(deal);
        if (eligibility.eligible) return { ...candidate, eligibility, ...(options.apiSelector ? {
            selectionReason: deal.id === apiId ? FEATURED_API_SELECTION : FEATURED_ROTATION_FALLBACK,
        } : {}) };
        console.log(`Automatic weekly candidate skipped: ${deal.brand} - ${deal.title} (${eligibility.reason})`);
    }

    return null;
}

// ============================================
// Step 4: Write featured deal files
// ============================================
function buildDailyFeaturedSnapshot(deal, { manualPick = true, now = new Date(), existing = null,
    selectionReason = 'automatic-strongest-verified' } = {}) {
    const today = getViennaDayKey(now);
    const normalized = normalizeFeaturedDeal(deal);

  const output = {
        date: today,
        dealId: normalized.id,
        brand: normalized.brand,
        title: normalized.title,
        description: normalized.description,
        logo: normalized.logo || '🎯',
        logoUrl: normalized.logoUrl || '',
        url: normalized.url,
        type: normalized.type,
        category: normalized.category || 'wien',
        distance: normalized.distance || 'Wien',
        manualPick,
        selectionReason: manualPick ? 'slack-pick' : selectionReason,
        pickedAt: now.toISOString(),
        selectionPolicyVersion: FEATURED_SELECTION_POLICY_VERSION
  };

  output.selectionHistory = featuredSelectionHistory(existing, output, today);
  return output;
}

function saveDealOfTheDay(deal, options = {}) {
    const outputPath = path.join(__dirname, '..', 'docs', 'deal-of-the-day.json');
    const output = buildDailyFeaturedSnapshot(deal, { ...options, existing: loadExistingFeaturedDeal('daily') });
  fs.writeFileSync(outputPath, JSON.stringify(output, null, 2));
    console.log('Saved deal-of-the-day.json:', deal.brand, '-', deal.title);
}

function buildWeeklyFeaturedSnapshot(deal, options = {}) {
    const now = options.now || new Date();
    const week = getViennaWeekKey(now);
    const normalized = normalizeFeaturedDeal(deal);
    const manualPick = options.manualPick !== false;
    const manualEventPick = manualPick && options.manualEventPick === true && isApprovedChristmasConcert(deal, now);

    const output = {
        week,
        dealId: normalized.id,
        brand: normalized.brand,
        title: normalized.title,
        description: normalized.description,
        logo: normalized.logo || '🔥',
        logoUrl: normalized.logoUrl || '',
        url: normalized.url,
        type: normalized.type,
        category: normalized.category || 'wien',
        distance: normalized.distance || 'Wien',
        manualPick,
        ...(manualEventPick ? { manualEventPick: true } : {}),
        selectionReason: manualPick ? 'slack-pick' : options.selectionReason || 'automatic-strongest-verified',
        eligibility: options.eligibility || null,
        pickedAt: now.toISOString(),
        selectionPolicyVersion: FEATURED_SELECTION_POLICY_VERSION
    };
    output.selectionHistory = weeklyFeaturedSelectionHistory(options.existing, output, week);
    return output;
}

function saveDealOfTheWeek(deal, options = {}) {
    const outputPath = path.join(__dirname, '..', 'docs', 'deal-of-the-week.json');
    const output = buildWeeklyFeaturedSnapshot(deal, { ...options, existing: loadExistingFeaturedDeal('weekly') });
    fs.writeFileSync(outputPath, JSON.stringify(output, null, 2));
    console.log('Saved deal-of-the-week.json:', deal.brand, '-', deal.title);
}

// ============================================
// Step 5: Ensure the picked deal is approved (exists in deals.json)
// ============================================
function isDealApproved(deal, approvedDeals = []) {
  const deals = approvedDeals;

  // Check if the deal already exists (by id or url)
  const exists = deals.some(d =>
        (d.id && d.id === deal.id) ||
        (d.url && deal.url && d.url === deal.url)
                              );

  if (!exists) {
    console.log('Picked deal is not approved yet. Skipping daily deal update.');
    return false;
  }

  return true;
}

function isDealApprovedBySlack(message, botUserId) {
    return hasHumanApproval(message, botUserId);
}

// ============================================
// Main
// ============================================
async function main() {
    console.log('SET FEATURED DEALS');
    console.log('='.repeat(40));

  if (!SLACK_BOT_TOKEN || !SLACK_CHANNEL_ID) {
        console.log('Slack not configured, falling back to approved live deals');
  }

  const approvedDeals = loadApprovedDeals();
  if (process.argv.includes('--daily-only')) {
    if (!approvedDeals.length) throw new Error('No approved feed for daily-only selection');
    await refreshAutomaticDailyDeal(approvedDeals);
    return;
  }
  if (process.argv.includes('--weekly-only')) {
    if (!approvedDeals.length) throw new Error('No approved feed for weekly-only selection');
    await refreshAutomaticWeeklyDeal(approvedDeals);
    return;
  }
  let threadTs = null;
  let picks = { daily: null, weekly: null };
  let threadMessages = [];
  let deals = [];
  let botUserId = '';

  if (SLACK_BOT_TOKEN && SLACK_CHANNEL_ID) {
    threadTs = await findTodaysThread();
    if (threadTs) {
      picks = await findYourPicks(threadTs) || picks;
      threadMessages = await getThreadMessages(threadTs);
      deals = applySlackEditsToDeals(extractDealsFromThreadMessages(threadMessages), threadMessages);
      botUserId = await getBotUserId();
      if (deals.length === 0) {
            const sample = threadMessages.find((msg) => cleanText(msg?.ts) !== cleanText(threadTs));
            if (sample) {
                    console.log('Sample digest message text:', JSON.stringify(extractSlackMessageText(sample).slice(0, 1000)));
                    console.log('Sample digest message keys:', Object.keys(sample).slice(0, 20).join(','));
                    console.log('Sample digest has blocks:', Array.isArray(sample.blocks), 'blockCount:', Array.isArray(sample.blocks) ? sample.blocks.length : 0);
            }
            console.log('No digest deals found, falling back to approved live deals');
      }
    }
  }

  const maxOrder = deals.reduce((max, current) => Math.max(max, Number(current?.order) || 0), 0);

  async function maybePersistPick(kind, pickNumber) {
    const current = loadExistingFeaturedDeal(kind);
    if (shouldPreserveManualPick(current, picks[`${kind}PickedAt`])
      && await isExistingFeaturedDealCurrent(kind, approvedDeals)) return true;
    if (!pickNumber || deals.length === 0) return false;
    const deal = findPickedDeal(deals, pickNumber);
    if (!deal) {
      console.log(`${kind} pick #${pickNumber} not found in digest numbering (parsed deals: ${deals.length}, max order: ${maxOrder})`);
      return false;
    }
    console.log(`${kind} deal #${deal.order}: ${deal.brand} - ${deal.title}`);
    const pickedMessage = threadMessages.find((msg) => cleanText(msg?.ts) === cleanText(deal.slackTs));
    const approvedBySlack = isDealApprovedBySlack(pickedMessage, botUserId);
    if (!approvedBySlack && !isDealApproved(deal, approvedDeals)) {
      console.log(`${kind} pick is not approved yet, skipping`);
      return false;
    }
    const dealToPersist = resolveDigestFeaturedDeal(approvedDeals, deal);
    if (!dealToPersist) {
      console.log(`${kind} #${deal.order} ist noch keinem eindeutigen Live-Deal zugeordnet.`);
      return false;
    }
    const manualEventPick = kind === 'weekly' && isApprovedChristmasConcert(dealToPersist);
    const eligibility = await getFeaturedDealEligibility(dealToPersist, kind, { manualEventPick });
    if (!eligibility.eligible) {
      console.log(`${kind} pick is not eligible, skipping: ${eligibility.message || eligibility.reason}`);
      return false;
    }
    if (kind === 'daily') {
      saveDealOfTheDay(dealToPersist);
    } else if (kind === 'weekly') {
      saveDealOfTheWeek(dealToPersist, { eligibility, manualEventPick });
    }
    return true;
  }

  let savedDaily = await maybePersistPick('daily', picks.daily);
  let savedWeekly = await maybePersistPick('weekly', picks.weekly);

  if (!savedDaily) {
    savedDaily = Boolean(await refreshAutomaticDailyDeal(approvedDeals));
  }

  if (!savedWeekly) {
    savedWeekly = Boolean(await refreshAutomaticWeeklyDeal(approvedDeals));
  }

  if (!savedDaily && !savedWeekly) {
    console.log('No featured deal files updated');
    process.exit(0);
  }

  console.log('Done!');
}

async function resolveDailyFeaturedSelection(approvedDeals, existing, now = new Date(), { apiSelector, weekly } = {}) {
    const today = getViennaDayKey(now);
    const currentId = existing?.date === today ? existing.dealId : '';
    const current = currentId && approvedDeals.find(deal => deal.id === currentId);
    if (existing?.manualPick && current && (await getFeaturedDealEligibility(current, 'daily', { now })).eligible) {
        return { deal: current, preserve: true };
    }
    const recentDealIds = new Set([...recentFeaturedDealIds(existing, today),
        ...recentWeeklyFeaturedDealIds(weekly, getViennaWeekKey(now))]);
    const strongest = await selectAutomaticFeaturedDeal(approvedDeals, {
        kind: 'daily', now, currentId, recentDealIds, apiSelector,
        previousPicks: [existing, weekly].filter(Boolean),
        pinnedId: !existing?.manualPick && existing?.selectionPolicyVersion === FEATURED_SELECTION_POLICY_VERSION ? currentId : '',
        previousId: existing?.dealId,
        distinctFromId: weekly?.week === getViennaWeekKey(now) ? weekly.dealId : '',
    });
    return strongest && { ...strongest, preserve: Boolean(strongest.preserve) };
}

async function refreshAutomaticDailyDeal(approvedDeals) {
    const existing = loadExistingFeaturedDeal('daily');
    const now = new Date();
    const selected = await resolveDailyFeaturedSelection(approvedDeals, existing, now, {
        apiSelector: selectFeaturedDealWithOpenAI, weekly: loadExistingFeaturedDeal('weekly'),
    });
    if (!selected) {
        if (existing?.date === getViennaDayKey(now) && existing.dealId) {
            const output = { date: existing.date, dealId: '', manualPick: false, selectionReason: 'no-verified-daily-deal',
                selectionHistory: featuredSelectionHistory(existing, {}, existing.date) };
            fs.writeFileSync(path.join(__dirname, '..', 'docs', 'deal-of-the-day.json'), JSON.stringify(output, null, 2));
        }
        console.log('No verified live deal available for automatic daily selection');
        return '';
    }
    if (selected.preserve) syncExistingFeaturedDeal('daily', existing, selected.deal);
    else {
        console.log(`Daily selection ${selected.selectionReason}: ${selected.deal.id}`);
        saveDealOfTheDay(selected.deal, { manualPick: false, now, selectionReason: selected.selectionReason });
    }
    return selected.deal.id;
}

async function resolveWeeklyFeaturedSelection(approvedDeals, existing, daily, now = new Date(), { apiSelector } = {}) {
    const currentId = existing?.week === getViennaWeekKey(now) ? existing.dealId : '';
    const current = currentId && approvedDeals.find(deal => deal.id === currentId);
    if (existing?.manualPick && current) {
        const eligibility = await getFeaturedDealEligibility(current, 'weekly', { now, llmEnabled: false,
            manualEventPick: isManualChristmasWeeklyPick(existing, current, now) });
        if (eligibility.eligible) return { deal: current, preserve: true, eligibility };
    }
    const excludedIds = new Set(daily?.date === getViennaDayKey(now) && daily.dealId ? [daily.dealId] : []);
    const strongest = await selectAutomaticFeaturedDeal(approvedDeals, { kind: 'weekly', now, currentId, excludedIds, apiSelector,
        pinnedId: !existing?.manualPick && existing?.selectionPolicyVersion === FEATURED_SELECTION_POLICY_VERSION ? currentId : '',
        previousPicks: [existing, daily].filter(Boolean),
        recentDealIds: new Set([...recentWeeklyFeaturedDealIds(existing, getViennaWeekKey(now)),
            ...recentFeaturedDealIds(daily, getViennaDayKey(now))]), previousId: existing?.dealId });
    return strongest && { ...strongest, preserve: Boolean(strongest.preserve) };
}

async function refreshAutomaticWeeklyDeal(approvedDeals) {
    const existing = loadExistingFeaturedDeal('weekly');
    const now = new Date();
    const selected = await resolveWeeklyFeaturedSelection(approvedDeals, existing, loadExistingFeaturedDeal('daily'), now,
        { apiSelector: selectFeaturedDealWithOpenAI });
    if (!selected) {
        const week = getViennaWeekKey(now);
        if (existing?.week !== week || existing?.dealId || existing?.selectionReason !== 'no-verified-weekly-deal') {
            const output = { week, dealId: '', manualPick: false, selectionReason: 'no-verified-weekly-deal',
                selectionHistory: weeklyFeaturedSelectionHistory(existing, {}, week) };
            fs.writeFileSync(path.join(__dirname, '..', 'docs', 'deal-of-the-week.json'), JSON.stringify(output, null, 2));
        }
        console.log('No verified live deal available for automatic weekly selection');
        return '';
    }
    if (selected.preserve) syncExistingFeaturedDeal('weekly', existing, selected.deal, selected.eligibility);
    else {
        console.log(`Weekly selection ${selected.selectionReason} (${selected.days.length} remaining days): ${selected.deal.id}`);
        saveDealOfTheWeek(selected.deal, { manualPick: false, now, selectionReason: selected.selectionReason,
            eligibility: selected.eligibility });
    }
    return selected.deal.id;
}

// Replayed digest replies must not replace a newer manual selection.
function shouldPreserveManualPick(current, incomingPickedAt) {
    if (!current?.manualPick) return false;
    const incomingTime = Date.parse(incomingPickedAt || '');
    const currentTime = Date.parse(current.pickedAt || '');
    return !Number.isFinite(incomingTime) || !Number.isFinite(currentTime) || incomingTime <= currentTime;
}

export {
    buildDailyFeaturedSnapshot,
    buildWeeklyFeaturedSnapshot,
    shouldPreserveManualPick,
    getFeaturedDealEligibility,
    getViennaDayKey,
    getViennaWeekKey,
    isFoodDrinkDeal,
    normalizeFeaturedDeal,
    resolveDigestFeaturedDeal,
    resolveDailyFeaturedSelection,
    resolveWeeklyFeaturedSelection,
    selectAutomaticFeaturedDeal,
};

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    main().catch(err => {
        console.error('Error:', err.message);
        process.exit(1);
    });
}
