import '../sentry/instrument.mjs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { chromium } from 'playwright';

import { cleanText, normalizeCategoryForScraper } from './category-utils.js';
import { collectOmvPromotions, retainActiveOmvPromotions } from './omv-promotion-discovery.js';
import { assessJoeAuthPage } from './joe-auth-health.js';
import { buildPipelineRunReport, writePipelineRunReport } from './pipeline-run-report-utils.js';
import { retryAfterAt } from './source-http-policy.js';
import {openPageIntake} from './discovery-page-work.js';
import {discoveryVersion} from './discovery-collector-state.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');
const OUTPUT_DIR = process.env.JOE_OUTPUT_DIR || path.join(ROOT, 'docs');
const DEFAULT_JOE_STORAGE_STATE = path.join(ROOT, '.secrets', 'joe.storage-state.json');
const JOE_STORAGE_STATE = process.env.JOE_STORAGE_STATE || DEFAULT_JOE_STORAGE_STATE;
const JOE_PRIVATE_BENEFITS_URL = 'https://www.joe-club.at/vorteile';
const PRIVATE_RATE_LIMIT_MS = 24 * 60 * 60_000;

const USER_AGENT = 'Mozilla/5.0 (compatible; FreeFinderBot/1.0; +https://freefinder.wien)';
const TODAY = new Date();

const SOURCES = [
  {
    key: 'billa-actions',
    url: 'https://www.billa.at/unsere-aktionen/aktionen',
    brand: 'BILLA',
    source: 'jö Bonus Club',
    distance: 'BILLA & BILLA PLUS Wien',
  },
  {
    key: 'joe-benefits',
    url: 'https://www.billa.at/unsere-aktionen/jo-bonus-club-vorteile-billa',
    brand: 'jö Bonus Club',
    source: 'jö Bonus Club',
    distance: 'BILLA & BILLA PLUS Wien',
  },
  {
    key: 'omv-joe',
    url: 'https://www.joe-club.at/partner/omv',
    brand: 'OMV VIVA',
    source: 'jö Bonus Club',
    distance: 'OMV Stationen Wien',
  },
  {
    key: 'bipa-joe',
    url: 'https://www.joe-club.at/partner/bipa',
    brand: 'BIPA',
    source: 'jö Bonus Club',
    distance: 'BIPA Filialen Wien',
  },
];

function stableHash(str) {
  let hash = 5381;
  for (let i = 0; i < str.length; i += 1) {
    hash = ((hash << 5) + hash) ^ str.charCodeAt(i);
    hash >>>= 0;
  }
  return hash.toString(36);
}

function hasFile(filePath) {
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

function dealId(prefix, title, url) {
  return `${prefix}-${stableHash(`${title}|${url}`)}`;
}

function endOfDayUtc(year, monthIndex, day) {
  return new Date(Date.UTC(year, monthIndex, day, 23, 59, 59, 999));
}

function parseGermanDate(text) {
  const value = cleanText(text).toLowerCase();
  if (!value) return null;

  let match = value.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (match) {
    return endOfDayUtc(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
  }

  match = value.match(/(\d{1,2})\.(\d{1,2})\.(\d{2})(?!\d)/);
  if (match) {
    return endOfDayUtc(2000 + Number(match[3]), Number(match[2]) - 1, Number(match[1]));
  }

  match = value.match(/(\d{1,2})\.(\d{1,2})\.(?!\d)/);
  if (match) {
    return endOfDayUtc(TODAY.getUTCFullYear(), Number(match[2]) - 1, Number(match[1]));
  }

  match = value.match(
    /(\d{1,2})\.?\s+(jänner|januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)\s*(\d{4})?/i,
  );
  if (match) {
    const monthMap = {
      jänner: 0,
      januar: 0,
      februar: 1,
      märz: 2,
      april: 3,
      mai: 4,
      juni: 5,
      juli: 6,
      august: 7,
      september: 8,
      oktober: 9,
      november: 10,
      dezember: 11,
    };
    const year = match[3] ? Number(match[3]) : TODAY.getUTCFullYear();
    return endOfDayUtc(year, monthMap[match[2]], Number(match[1]));
  }

  return null;
}

function parseDateRangeEnd(text) {
  const value = cleanText(text);
  if (!value) return null;

  const explicitEnd = value.match(/bis\s+([^\n]+)/i);
  if (explicitEnd) {
    const parsed = parseGermanDate(explicitEnd[1]);
    if (parsed) return parsed;
  }

  const allDateTokens = value.match(/\d{1,2}\.\d{1,2}\.\d{2,4}|\d{1,2}\.\d{1,2}\.|\d{1,2}\.?\s+(?:jänner|januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)\s*\d{0,4}/gi) || [];
  let best = null;
  for (const token of allDateTokens) {
    const parsed = parseGermanDate(token);
    if (!parsed) continue;
    if (!best || parsed.getTime() > best.getTime()) best = parsed;
  }
  return best;
}

function formatIso(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  return date.toISOString();
}

function sentence(text) {
  const value = cleanText(text);
  if (!value) return '';
  return /[.!?]$/.test(value) ? value : `${value}.`;
}

function makeDescription(parts) {
  return parts.map(sentence).filter(Boolean).join(' ');
}

function decodeJsonString(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    return JSON.parse(`"${text.replace(/"/g, '\\"')}"`);
  } catch {
    return text
      .replace(/\\u002F/g, '/')
      .replace(/\\u003C/g, '<')
      .replace(/\\u003E/g, '>')
      .replace(/\\u0026/g, '&')
      .replace(/\\"/g, '"');
  }
}

function inferType(...parts) {
  const text = cleanText(parts.join(' ')).toLowerCase();
  if (!text) return 'rabatt';
  if (/(gratis|kostenlos|kostenfrei|free|1\+1|2 go bons|magazin gratis|produktneuheiten.*gratis)/i.test(text)) {
    return 'gratis';
  }
  return 'rabatt';
}

function buildDeal({
  prefix = 'joe',
  title,
  description,
  brand,
  source,
  url,
  expires = '',
  distance,
  category,
  type,
  badge = 'jö',
  hot = true,
  isNew = true,
  qualityScore = 75,
}) {
  const normalizedTitle = cleanText(title);
  const normalizedDescription = cleanText(description);
  if (!normalizedTitle || !normalizedDescription) return null;

  return {
    id: dealId(prefix, normalizedTitle, url),
    brand,
    logo: '💎',
    title: normalizedTitle,
    description: normalizedDescription,
    type,
    badge,
    category: normalizeCategoryForScraper(category, [
      normalizedTitle,
      normalizedDescription,
      brand,
      source,
      url,
    ]),
    source,
    url,
    expires,
    distance,
    hot,
    isNew,
    qualityScore,
    pubDate: new Date().toISOString(),
    pubDateSource: 'sourcePage',
  };
}

function cleanJoeAuthText(value) {
  return cleanText(value)
    .replace(/\bnoch\s+\d+\s+(tage|tag|stunden|stunde|std\.?|h)\b/gi, '')
    .replace(/\b\d+\s+ös\s+einlösen\b/gi, '')
    .replace(/\beinlösen\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function normalizeJoeAuthTitle(text, brand) {
  const cleaned = cleanJoeAuthText(text)
    .replace(/^BIPA\s+/i, '')
    .replace(/^OMV\s+/i, '')
    .replace(/^-\s*/, '')
    .replace(/\s*\.\.\.\s*/g, ' ')
    .trim();

  if (!cleaned) return '';

  if (/frühlings-bonusbox/i.test(cleaned)) {
    return 'Frühlings-Bonusbox für 250 Ös';
  }
  if (/deine bipa marken/i.test(cleaned)) {
    return 'Deine BIPA Marken im März und April für 50 Ös';
  }
  if (/viva kaffeespezialität/i.test(cleaned)) {
    return '50% auf eine VIVA Kaffeespezialität für 75 Ös';
  }
  if (/viva sandwich/i.test(cleaned)) {
    return '50% auf ein VIVA Sandwich für 100 Ös';
  }
  if (/top wash/i.test(cleaned)) {
    return '30% auf die beste OMV Top Wash Autowäsche für 150 Ös';
  }
  if (/scheibenklar/i.test(cleaned)) {
    return '-15% beim Kauf von zwei OMV Scheibenklar mit jö Karte';
  }
  if (/leifheit superduster floor/i.test(cleaned)) {
    return 'LEIFHEIT Superduster Floor mit jö Karte';
  }
  if (/leifheit bodenwischer profi xl/i.test(cleaned)) {
    return 'LEIFHEIT Bodenwischer Profi XL mit jö Karte';
  }
  if (/leifheit superduster xl/i.test(cleaned)) {
    return 'LEIFHEIT Superduster XL mit jö Karte';
  }
  if (/leifheit set combi clean/i.test(cleaned)) {
    return 'LEIFHEIT Set Combi Clean mit Fensterwischer mit jö Karte';
  }
  if (/leifheit superduster statt/i.test(cleaned)) {
    return 'LEIFHEIT Superduster mit jö Karte';
  }

  if (brand === 'BIPA' && !/^BIPA\b/i.test(cleaned) && !/deine bipa marken/i.test(cleaned)) {
    return `BIPA ${cleaned}`.trim();
  }
  if ((brand === 'OMV' || brand === 'OMV VIVA') && !/^OMV\b/i.test(cleaned) && !/^50% auf/i.test(cleaned) && !/^-15%/.test(cleaned) && !/^30%/.test(cleaned)) {
    return `OMV ${cleaned}`.trim();
  }
  return cleaned;
}

function extractJoeAuthExpiry(text) {
  const raw = cleanText(text);
  if (!raw) return '';
  let match = raw.match(/\bnoch\s+(\d+)\s+tage\b/i);
  if (match) return `Noch ${match[1]} Tage`;
  match = raw.match(/\bnoch\s+(\d+)\s+(stunden|stunde)\b/i);
  if (match) return `Noch ${match[1]} Std.`;
  match = raw.match(/\bnoch\s+(\d+)\s*h\b/i);
  if (match) return `Noch ${match[1]} Std.`;
  return '';
}

function looksLikeRelevantJoeAuthOffer(text) {
  const value = cleanJoeAuthText(text).toLowerCase();
  if (!value) return false;
  if (!/(omv|bipa)/.test(value)) return false;
  if (!/(gratis|bonusbox|kaffee|sandwich|top wash|scheibenklar|marken|leifheit|rabatt|%|ös|euro)/.test(value)) return false;
  if (/übersicht deiner persönlichen|vorteile funktionen|radio jö|partner radio|bonuswelt|vorteilsbons sichern/.test(value)) return false;
  return true;
}

function browserHost(url) {
  const host = new URL(url).hostname;
  return /(^|\.)joe-club\.at$/.test(host) ? 'joe-club.at' : host;
}

// Keep only status and timing, never response bodies or account URLs. A
// first-party bootstrap or API refusal applies to the next page on that host.
function browserWait(page, host, clock) {
  const wait = { limited: false, denied: false, retryAt: '' };
  const recorded = new WeakSet();
  const record = (response, document = false) => {
    const status = response?.status();
    if (!(status >= 400) || recorded.has(response)) return;
    const url = response.url?.() || response.request?.().url();
    if (!document && (!url || browserHost(url) !== host)) return;
    recorded.add(response);
    if (status === 429) wait.limited = true;
    // A missing image or font says nothing about account access. Keep
    // respecting all explicit Retry-After headers and rate-limit responses.
    const type = response.request?.()?.resourceType?.();
    if (status === 403 && (document || !type || ['document', 'script', 'xhr', 'fetch'].includes(type))) wait.denied = true;
    const retryAt = retryAfterAt(response.headers?.()['retry-after'], new Date(clock()));
    if (Date.parse(retryAt) > (Date.parse(wait.retryAt) || 0)) wait.retryAt = retryAt;
  };
  page.on('response', record);
  return { wait, record };
}

export async function readJoeBenefits(browser, storageState, { signalsOnly = false, clock = Date.now, intake } = {}) {
  const context = await browser.newContext({ userAgent: USER_AGENT, locale: 'de-AT', storageState });
  try {
    const page = await context.newPage();
    const technical = { documentStatus: null, bundleStatus: null, bundleMime: null, consentScriptStatus: null,
      bundleNetworkError: null, failedOwnRequests: 0, firstOwnHttpError: null, firstOwnScriptError: null };
    const { wait, record } = browserWait(page, 'joe-club.at', clock);
    const unavailable = () => {
      const denied = wait.denied || [technical.documentStatus, technical.bundleStatus].includes(403);
      const status = wait.limited ? 'provider-rate-limited' : denied ? 'provider-access-denied' : 'provider-unavailable';
      return { deals: [], health: { status, authenticated: false, readableOffers: 0, technical,
        ...(wait.retryAt ? { retryAt: wait.retryAt } : {}) } };
    };
    const classify = request => {
      const u = new URL(request.url());
      if (u.origin === 'https://web.cmp.usercentrics.eu' && u.pathname === '/ui/loader.js') return 'consent';
      if (u.protocol !== 'https:' || !/^(?:[a-z0-9-]+\.)*joe-club\.at$/i.test(u.hostname)) return '';
      if (u.origin === 'https://www.joe-club.at' && u.pathname === '/bundle.js') return 'bundle';
      return ['script', 'fetch', 'xhr'].includes(request.resourceType()) ? request.resourceType() : '';
    };
    page.on('response', response => {
      const kind = classify(response.request()), status = response.status();
      if (kind === 'consent') technical.consentScriptStatus = status;
      if (kind === 'bundle') {
        technical.bundleStatus = status;
        const mime = (response.headers()['content-type'] || '').toLowerCase();
        technical.bundleMime = /javascript|ecmascript/.test(mime) ? 'javascript' : mime.includes('html') ? 'html' : 'other';
      }
      if (kind && kind !== 'consent' && status >= 400) technical.firstOwnHttpError ??= { kind, status };
    });
    page.on('requestfailed', request => {
      const kind = classify(request);
      if (!kind || kind === 'consent') return;
      technical.failedOwnRequests++;
      if (kind === 'bundle') {
        const reason = request.failure()?.errorText;
        technical.bundleNetworkError = ['net::ERR_FAILED', 'net::ERR_ABORTED', 'net::ERR_CONNECTION_RESET',
          'net::ERR_BLOCKED_BY_RESPONSE', 'net::ERR_TIMED_OUT'].includes(reason) ? reason.slice(5) : 'other';
      }
    });
    page.on('pageerror', error => {
      if (technical.firstOwnScriptError || !/https:\/\/www\.joe-club\.at\/(?:bundle|[^/\s]+\.chunk)\.js(?=[?:)\s]|$)/.test(error.stack || '')) return;
      technical.firstOwnScriptError = ['TypeError', 'SyntaxError', 'ReferenceError', 'SecurityError', 'ChunkLoadError',
        'RangeError'].includes(error.name) ? error.name : 'other';
    });
    try {
      const response = await page.goto(JOE_PRIVATE_BENEFITS_URL, { waitUntil: 'domcontentloaded', timeout: 90_000 });
      technical.documentStatus = response?.status() ?? null;
      record(response, true);
      // Rejected entry documents and bootstrap scripts do not prove a bad login.
      if (wait.limited || wait.denied || !response || technical.documentStatus >= 400) return unavailable();
      await page.waitForTimeout(1500);
      if (wait.limited || wait.denied || technical.bundleStatus >= 400) return unavailable();
      const result = await extractLoggedInJoeBenefitsPage(page, { signalsOnly, intake });
      if (wait.limited || wait.denied || technical.bundleStatus >= 400) return unavailable();
      if (wait.retryAt) result.health.retryAt = wait.retryAt;
      result.health.technical = technical;
      return result;
    } catch (error) {
      intake?.check();
      if (wait.limited || wait.denied || wait.retryAt) return unavailable();
      throw error;
    }
  } finally { await context.close(); }
}

async function acceptJoeCookies(page) {
  try {
    const button = page.getByRole('button', { name: 'Einverstanden', exact: true });
    if (await button.isVisible({ timeout: 1500 })) {
      await button.click();
      await page.waitForTimeout(1200);
    }
  } catch {
    // Cookie banner is not always present.
  }
}

async function extractActionsPage(page, source,observe) {
  const pageData = await page.evaluate(() => {
    const text = document.body.innerText || '';
    const links = Array.from(document.querySelectorAll('a[href]')).map((link) => ({
      text: (link.innerText || '').trim(),
      href: link.href,
      context: (link.closest('a, article, div, section')?.innerText || link.innerText || '').trim(),
    }));
    return { text, links };
  });

  observe(pageData);
  const deals = [];
  const validityMatch = pageData.text.match(/Extrem Aktion\*?\s+Gültig von ([^\n]+)/i);
  const validityText = validityMatch ? cleanText(validityMatch[1]) : '';
  const validityEnd = parseDateRangeEnd(validityText);

  const extremDeal = validityEnd && buildDeal({
    title: 'jö Äpp Extrem Aktion bei BILLA',
    description: makeDescription([
      validityText,
      'Zusätzliche Aktionen für Ihren Einkauf bei BILLA und BILLA PLUS.',
      'Die konkreten Vorteilsartikel werden in der jö äpp bzw. im Aktionsslider angezeigt.',
    ]),
    brand: 'BILLA',
    source: source.source,
    url: source.url,
    expires: formatIso(validityEnd),
    distance: source.distance,
    category: 'supermarkt',
    type: 'rabatt',
    qualityScore: 68,
  });
  if (extremDeal) deals.push(extremDeal);

  const twoGo = pageData.links.find((entry) => /2 go bons/i.test(entry.text) || /2 go bons/i.test(entry.context));
  if (twoGo) {
    const text = cleanText(twoGo.context);
    const expires = /gültigkeit:\s*siehe bon/i.test(text) ? 'siehe Bon' : '';
    const deal = buildDeal({
      title: 'BILLA 2 Go Bons',
      description: makeDescription([
        text,
        'Digitale Bons für Snacks und Jausen unterwegs.',
      ]),
      brand: 'BILLA',
      source: source.source,
      url: twoGo.href,
      expires,
      distance: 'BILLA 2 Go / Wien',
      category: 'essen',
      type: 'rabatt',
      qualityScore: 78,
    });
    if (deal) deals.push(deal);
  }

  return deals;
}

async function extractJoeBenefitsPage(page, source,observe) {
  const sections = await page.evaluate(() => {
    const headingNodes = Array.from(document.querySelectorAll('h2, h3, h4'));
    return headingNodes.map((heading) => {
      let container = heading.parentElement;
      while (container && (container.innerText || '').trim().length < 40) {
        container = container.parentElement;
      }
      const text = (container?.innerText || heading.innerText || '').trim();
      const links = Array.from((container || heading.parentElement || document).querySelectorAll('a[href]'))
        .map((link) => link.href)
        .filter(Boolean);
      return {
        heading: (heading.textContent || '').trim(),
        text,
        links,
      };
    });
  });

  observe(sections);
  const findSection = (pattern) => sections.find((section) => pattern.test(section.heading) || pattern.test(section.text));
  const deals = [];

  const addSectionDeal = ({
    pattern,
    title,
    brand = 'jö Bonus Club',
    distance = source.distance,
    category = 'supermarkt',
    url = source.url,
    type,
    expires = '',
    extra = [],
    qualityScore = 76,
  }) => {
    const match = findSection(pattern);
    if (!match) return;
    const description = makeDescription([match.text, ...extra]);
    const deal = buildDeal({
      title,
      description,
      brand,
      source: source.source,
      url: match.links[0] || url,
      expires,
      distance,
      category,
      type: type || inferType(title, match.text, ...extra),
      qualityScore,
    });
    if (deal) deals.push(deal);
  };

  addSectionDeal({
    pattern: /jö\s*rabattsammler/i,
    title: 'jö Rabattsammler',
    extra: ['Bis zu 20% Rabatt auf einen gesamten Einkauf pro Monat.'],
    expires: 'Monatlich',
    type: 'rabatt',
    qualityScore: 82,
  });

  addSectionDeal({
    pattern: /jö äpp day/i,
    title: 'jö äpp Day',
    extra: ['Jeden Dienstag neue Vorteilsbons in der jö äpp.'],
    expires: 'Jeden Dienstag',
    type: 'rabatt',
    qualityScore: 80,
  });

  addSectionDeal({
    pattern: /jö einkaufsbonus/i,
    title: 'jö Einkaufsbonus',
    extra: ['100 Ös entsprechen 1 Euro Vergünstigung an der Kassa.'],
    expires: 'Regelmäßig',
    type: 'rabatt',
    qualityScore: 79,
  });

  addSectionDeal({
    pattern: /frisch gekocht magazin/i,
    title: 'Frisch Gekocht Magazin gratis',
    brand: 'BILLA',
    category: 'essen',
    type: 'gratis',
    qualityScore: 74,
  });

  addSectionDeal({
    pattern: /frisch gekocht kids magazin/i,
    title: 'Frisch Gekocht Kids Magazin gratis',
    brand: 'BILLA',
    category: 'essen',
    type: 'gratis',
    qualityScore: 72,
  });

  addSectionDeal({
    pattern: /probier mal was neues|produktneuheiten/i,
    title: 'BILLA PLUS: Probier mal was Neues',
    brand: 'BILLA PLUS',
    distance: 'BILLA PLUS Wien',
    category: 'supermarkt',
    expires: 'Regelmäßig',
    type: 'gratis',
    qualityScore: 77,
  });

  addSectionDeal({
    pattern: /voller vorteile|spielwaren/i,
    title: 'BILLA PLUS: Voller Vorteile Regal',
    brand: 'BILLA PLUS',
    distance: 'BILLA PLUS Wien',
    category: 'shopping',
    expires: 'Regelmäßig',
    type: 'rabatt',
    qualityScore: 70,
  });

  addSectionDeal({
    pattern: /jö\.reisen/i,
    title: 'jö.REISEN Vorteile',
    brand: 'BILLA Reisen',
    distance: 'Online / Österreich',
    category: 'reisen',
    url: 'https://www.billareisen.at/',
    expires: 'Kurzfristig wechselnd',
    type: 'rabatt',
    qualityScore: 76,
  });

  return deals;
}

async function extractOmvJoePage(page, source,observe) {
  await acceptJoeCookies(page);
  await page.waitForTimeout(1200);
  const pageData = await page.evaluate(() => {
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5'))
      .map((node) => (node.textContent || '').trim())
      .filter(Boolean);
    const listItems = Array.from(document.querySelectorAll('li'))
      .map((node) => (node.textContent || '').trim())
      .filter(Boolean);
    const text = document.body.innerText || '';
    const links = Array.from(document.querySelectorAll('a[href]')).map((link) => ({
      text: (link.innerText || '').trim(),
      href: link.href,
    }));
    return { text, links, headings, listItems };
  });

  observe(pageData);
  const text = cleanText(pageData.text);
  const deals = [];

  const findLink = (pattern, fallback = source.url) => {
    const match = pageData.links.find((entry) => pattern.test(`${entry.text} ${entry.href}`));
    return match?.href || fallback;
  };

  const addOmvDeal = ({
    title,
    description,
    brand,
    category,
    type,
    url,
    distance = source.distance,
    qualityScore = 80,
  }) => {
    const deal = buildDeal({
      prefix: 'joe-omv',
      title,
      description,
      brand,
      source: source.source,
      url,
      expires: 'Regelmäßig',
      distance,
      category,
      type,
      qualityScore,
    });
    if (deal) deals.push(deal);
  };

  if (/3 Cent pro Liter Rabatt/i.test(text) && /MaxxMotion/i.test(text)) {
    addOmvDeal({
      title: 'OMV MaxxMotion: 3 Cent pro Liter Rabatt',
      description: makeDescription([
        'Über jö gibt es bei OMV 3 Cent pro Liter Rabatt auf OMV MaxxMotion Performance Fuels.',
        'Laut jö Partnerseite gültig für eine Tankmenge von 100 Litern pro Einlösung.',
      ]),
      brand: 'OMV MaxxMotion',
      category: 'reisen',
      type: 'rabatt',
      url: findLink(/teilnehmenden OMV Stationen|OMV Webseite/i, source.url),
      qualityScore: 83,
    });
  }

  if (/50%\s+auf alle VIVA Kaffeespezialitäten/i.test(text) && /75 Ös/i.test(text)) {
    addOmvDeal({
      title: 'OMV VIVA: 50% auf Kaffeespezialitäten',
      description: makeDescription([
        'Über jö gibt es bei OMV VIVA 50% Rabatt auf alle VIVA Kaffeespezialitäten für 75 Ös.',
        'Einlösung laut OMV an teilnehmenden Stationen an der Kassa.',
      ]),
      brand: 'OMV VIVA',
      category: 'kaffee',
      type: 'rabatt',
      url: findLink(/OMV Webseite|teilnehmenden OMV Stationen/i),
      qualityScore: 86,
    });
  }

  if (/50%\s+auf alle VIVA Sandwiches/i.test(text) && /100 Ös/i.test(text)) {
    addOmvDeal({
      title: 'OMV VIVA: 50% auf Sandwiches',
      description: makeDescription([
        'Über jö gibt es bei OMV VIVA 50% Rabatt auf alle VIVA Sandwiches inklusive Leberkäs-Semmel für 100 Ös.',
        'Einlösung laut OMV an teilnehmenden Stationen an der Kassa.',
      ]),
      brand: 'OMV VIVA',
      category: 'essen',
      type: 'rabatt',
      url: findLink(/OMV Webseite|teilnehmenden OMV Stationen/i),
      qualityScore: 85,
    });
  }

  if (/30%\s+auf Top Wash Top\/Sensation/i.test(text) && /150 Ös/i.test(text)) {
    addOmvDeal({
      title: 'OMV TopWash: 30% Rabatt',
      description: makeDescription([
        'Über jö gibt es bei OMV 30% Rabatt auf Top Wash Top oder Sensation für 150 Ös.',
        'Einlösung laut OMV an teilnehmenden OMV Stationen an der Kassa.',
      ]),
      brand: 'OMV TopWash',
      category: 'reisen',
      type: 'rabatt',
      url: findLink(/OMV Webseite|teilnehmenden OMV Stationen/i),
      distance: 'OMV TopWash Wien',
      qualityScore: 78,
    });
  }

  return deals;
}

async function extractBipaJoePage(page, source,observe) {
  await acceptJoeCookies(page);
  await page.waitForTimeout(1200);
  const raw=await page.locator('body').innerText();
  observe(raw);
  const text = cleanText(raw);
  const deals = [];
  const actionLink = 'https://www.bipa.at/cp/joe-bonusclub';

  if (/Bis zu -20% Rabatt/i.test(text) && /Rabattsammler/i.test(text)) {
    deals.push(buildDeal({
      prefix: 'joe-bipa',
      title: 'BIPA jö Rabattsammler: bis zu -20%',
      description: makeDescription([
        'Laut jö Partnerseite ist der BIPA jö Rabattsammler einmal pro Monat bei einem Einkauf einlösbar.',
        'Es sind bis zu -20% Rabatt auf den Einkauf möglich.',
      ]),
      brand: 'BIPA',
      source: source.source,
      url: actionLink,
      expires: 'Monatlich',
      distance: source.distance,
      category: 'beauty',
      type: 'rabatt',
      qualityScore: 82,
    }));
  }

  if (/100 Ös/i.test(text) && /1 Euro/i.test(text) && /Einkaufsbonus/i.test(text)) {
    deals.push(buildDeal({
      prefix: 'joe-bipa',
      title: 'BIPA jö Einkaufsbonus: 100 Ös = 1€',
      description: makeDescription([
        'Auf der jö Partnerseite wird der BIPA Einkaufsbonus als direkter Kassarabatt beschrieben.',
        'Für 100 Ös reduziert sich die Rechnung um 1 Euro.',
      ]),
      brand: 'BIPA',
      source: source.source,
      url: actionLink,
      expires: 'Regelmäßig',
      distance: source.distance,
      category: 'beauty',
      type: 'rabatt',
      qualityScore: 78,
    }));
  }

  return deals.filter(Boolean);
}

export async function extractLoggedInJoeBenefitsPage(page, { signalsOnly = false,intake } = {}) {
  await page.waitForLoadState('domcontentloaded');
  // This SPA serves an empty document first. Wait for a guest or account control
  // before assessing the saved session, within the existing single navigation.
  await page.waitForFunction(() => Array.from(document.querySelectorAll('button,a,[role="button"]')).some(node =>
    /^(?:jetzt einloggen|abmelden|ausloggen|log\s*out)$/i.test((node.innerText || node.getAttribute('aria-label') || '').trim())),
    undefined, { timeout: 10_000 }).catch(() => {});

  const pageData = await page.evaluate(onlySignals => {
    const bodyText = (document.body?.innerText || '').trim();
    const visibleControls = Array.from(document.querySelectorAll('a,button,[role="button"]'))
      .filter(node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden');
    const label = node => (node.innerText || node.getAttribute('aria-label') || '').trim();
    const requiresLogin = Boolean(document.querySelector('input[type="password"],form[action*="login"]'));
    // The current guest page keeps /vorteile and opens passwordless login in a modal.
    const loginPrompt = visibleControls.some(node => /^jetzt einloggen$/i.test(label(node)));
    const authenticatedControls = visibleControls.some(node =>
      /^(?:abmelden|ausloggen|log\s*out)$/i.test(label(node)) || /\/(?:logout|abmelden)(?:[/?#]|$)/i.test(node.getAttribute('href') || ''));

    const candidates = onlySignals ? [] : Array.from(document.querySelectorAll('a[href], button, article, section, div'))
      .map((node) => {
        const text = (node.innerText || '').trim();
        if (!text || text.length < 24 || text.length > 700) return null;
        const rect = node.getBoundingClientRect();
        if (rect.width < 180 || rect.height < 60) return null;
        const href = node.tagName === 'A' ? node.href : node.querySelector('a[href]')?.href || '';
        const score =
          (/einlösen|aktivieren|vorteil|bonus|rabatt|gratis|coupon|bon/i.test(text) ? 3 : 0) +
          (/omv|bipa|viva|kaffee|box|frühlingsbox/i.test(text) ? 4 : 0) +
          (/ös|€|euro|%|prozent/i.test(text) ? 2 : 0);
        return { text, href, score };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);

    return {
      signals: {
        rootMounted: Boolean(document.querySelector('#root')?.childElementCount),
        bundleDeclared: Array.from(document.scripts).some(s => s.src === 'https://www.joe-club.at/bundle.js'),
        onBenefitsPage: location.origin === 'https://www.joe-club.at' && location.pathname.replace(/\/$/, '') === '/vorteile',
        readablePage: bodyText.length >= 120,
        benefitsHeading: Array.from(document.querySelectorAll('h1,h2')).some(n => /persönlichen jö Gutscheine|persönlichen Vorteilsbons/i.test(n.innerText)),
        loginButton: visibleControls.some(node => /^login$/i.test(label(node))),
        accountMenu: visibleControls.some(node => /^(?:mein konto|mein jö|mein profil|kontomenü)$/i.test(label(node))),
        guestPrompt: loginPrompt,
        accessDenied: /access denied|zugriff verweigert|anfrage blockiert/i.test(bodyText),
      },
      requiresLogin,
      loginPrompt,
      authenticatedControls,
      url: onlySignals ? location.origin + location.pathname : location.href,
      candidates,
    };
  }, signalsOnly);

  const health = assessJoeAuthPage(pageData);
  if (signalsOnly) return { deals: [], health: { ...health, signals: pageData.signals } };
  if (!health.authenticated) {
    console.log(`   ↳ jö Sitzung nicht als angemeldet bestätigt: ${health.status}`);
    return { deals: [], health: { ...health, signals: pageData.signals } };
  }

  // Never save the authenticated page, account controls, personal coupon
  // URLs, or raw member text. Only fingerprints identify pending readings.
  const privateRows=new Map();
  if(intake) {
    for(const item of pageData.candidates) {
      const digest=discoveryVersion([item.text,item.href]);
      privateRows.set(item,intake.work.receive('benefit:'+digest,{digest}));
    }
    intake.checkpoint();
  }
  const deals = [];
  for (const item of pageData.candidates) {
    const row=privateRows.get(item);
    const text = cleanText(item.text);
    if(!text||!looksLikeRelevantJoeAuthOffer(text)) {
      intake?.work.close(row,'no-relevant-benefit');
      continue;
    }
    if(/@|kundennummer|mitgliedsnummer|kartennummer|persönlicher code|gutscheincode|https?:\/\/|\d{9,}/i.test(text)) {
      intake?.work.defer(row,'private-offer-review');
      continue;
    }
    const lower = text.toLowerCase();

    let title = '';
    let brand = 'jö Bonus Club';
    let category = 'shopping';
    let type = inferType(text);

    if (/omv|viva/i.test(lower)) {
      brand = /viva/i.test(lower) ? 'OMV VIVA' : 'OMV';
      category = /kaffee|sandwich|snack/i.test(lower) ? 'essen' : 'reisen';
    } else if (/bipa/i.test(lower)) {
      brand = 'BIPA';
      category = 'beauty';
    } else {
      continue;
    }

    const expiry = extractJoeAuthExpiry(text);
    title = normalizeJoeAuthTitle(text, brand);
    if (!title) continue;

    const url = /^https:\/\/(?:www\.)?joe-club\.at\/(?:vorteile|partner\/(?:omv|bipa))\/?$/i.test(item.href||'')
      ? item.href : JOE_PRIVATE_BENEFITS_URL;
    const deal = buildDeal({
      prefix: 'joe-auth',
      title,
      description: makeDescription([
        cleanJoeAuthText(text),
        'Direkt aus dem eingeloggten jö Vorteile-Bereich erkannt.',
      ]),
      brand,
      source: 'jö Bonus Club (auth)',
      url,
      expires: expiry,
      distance: brand === 'BIPA' ? 'BIPA Filialen Wien' : brand.startsWith('OMV') ? 'OMV Stationen Wien' : 'Wien',
      category,
      type,
      badge: 'jö+',
      qualityScore: 88,
    });
    if (deal) {
      intake?.parsed(row,[deal]);
      deals.push(deal);
    }
  }

  const unique = dedupeDeals(deals);
  return { deals: unique, health: assessJoeAuthPage(pageData, unique.length) };
}

function dedupeDeals(deals) {
  const seen = new Set();
  return deals.filter((deal) => {
    if (!deal) return false;
    const key = deal.id || `${deal.source}|${deal.title}|${deal.url}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function savedPrivateAccessPause(previous, now) {
  const saved = previous.privateAccessPause;
  if (saved && !Number.isFinite(Date.parse(saved.retryAt))) throw Error('Invalid saved jö cooldown');
  if (saved && Date.parse(saved.retryAt) > +now) return saved;
  if (saved || previous.authenticatedCoverage?.status !== 'provider-rate-limited') return null;
  const observed = Date.parse(previous.generatedAt);
  if (!Number.isFinite(observed) || observed > +now) return null;
  const providerDeadline = Date.parse(previous.authenticatedCoverage.retryAt);
  const retryAt = providerDeadline > observed ? providerDeadline : observed + PRIVATE_RATE_LIMIT_MS;
  return retryAt > +now ? { reason: 'provider-rate-limited', retryAt: new Date(retryAt).toISOString(),
    observedAt: new Date(observed).toISOString(), providerWaitRecorded: providerDeadline > observed } : null;
}

function accessPause(retryAt, observedAt, { previous, denied = false } = {}) {
  // A second refusal after the daily wait calls for a longer rest. Only an
  // actual refused read advances the counter. Skipped runs reuse the deadline.
  const prior = previous ? Math.max(1, Number(previous.consecutiveRefusals) || 1) : 0;
  const consecutiveRefusals = Math.min(4, prior + 1);
  const days = Math.min(7, (denied ? 3 : 1) * 2 ** (consecutiveRefusals - 1));
  const providerWaitRecorded = Date.parse(retryAt) > +observedAt;
  const deadline = Math.max(+observedAt + days * PRIVATE_RATE_LIMIT_MS, Date.parse(retryAt) || 0);
  return { reason: denied ? 'provider-access-denied' : 'provider-rate-limited',
    observedAt: observedAt.toISOString(), providerWaitRecorded, consecutiveRefusals,
    retryAt: new Date(deadline).toISOString() };
}

// Only retain a public browser row from its own failed source for at most
// two daily passes. A skipped pass never advances the last observation.
function publicSource(deal) {
  if (deal.source !== 'jö Bonus Club' || !deal.title || !deal.url) return '';
  if (deal.id === dealId('joe-omv', deal.title, deal.url)) return 'omv-joe';
  if (deal.id === dealId('joe-bipa', deal.title, deal.url)) return 'bipa-joe';
  if (deal.id !== dealId('joe', deal.title, deal.url)) return '';
  if (deal.title === 'jö Äpp Extrem Aktion bei BILLA' && !deal.expires) return '';
  return ['jö Äpp Extrem Aktion bei BILLA', 'BILLA 2 Go Bons'].includes(deal.title) ? 'billa-actions' : 'joe-benefits';
}

export async function runJoeScraper(options = {}) {
  const startedAt = new Date();
  const now = options.now || startedAt;
  const intake=options.intake||openPageIntake('joe',{now});
  const outputDir = options.outputDir || OUTPUT_DIR;
  const outputPath = path.join(outputDir, 'deals-pending-joe.json');
  const reportPath = path.join(outputDir, 'joe-scraper-report.json');
  const storagePath = options.storageStatePath || JOE_STORAGE_STATE;
  console.log('💎 JÖ SCRAPER (PLAYWRIGHT)');
  console.log('========================================');

  const browser = await (options.browserType || chromium).launch({
    headless: true,
  });

  try {
    const allDeals = [];
    const previous = hasFile(reportPath) ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) : {};
    const previousDeals = hasFile(outputPath) ? JSON.parse(fs.readFileSync(outputPath, 'utf8')).deals : [];
    const previousById = new Map(previousDeals.map(row => [row.id, row]));
    const retained = retainActiveOmvPromotions([], previousDeals, now);
    const current = await (options.collectPublic || collectOmvPromotions)({ now, previous: previous.publicDiscovery || {}, knownCampaignUrls: retained.map(deal => deal.url),intake });
    const publicDeals = retainActiveOmvPromotions(current.deals, retained, now);
    allDeals.push(...publicDeals);
    const sourceReports = [];
    const clock = options.now ? () => +now : Date.now;
    const joeHost = browserHost(JOE_PRIVATE_BENEFITS_URL);
    const pauses = new Map();
    const saved = savedPrivateAccessPause(previous, now);
    if (saved) pauses.set(joeHost, saved);
    for (const row of previous.sources || []) {
      const match = SOURCES.find(source => source.key === row.source);
      if (!match || !(Date.parse(row.cooldown?.retryAt) > +now)) continue;
      const host = browserHost(match.url);
      if (Date.parse(row.cooldown.retryAt) > (Date.parse(pauses.get(host)?.retryAt) || 0)) pauses.set(host, row.cooldown);
    }

    // One saved-session navigation before any public jö partner page. A refusal
    // stops the remaining same-host pages, leaving BILLA and OMV independent.
    let auth = { status: 'not-configured', authenticated: false, readableOffers: 0 };
    let privateDeals = [];
    if (pauses.has(joeHost)) {
      const pause = pauses.get(joeHost);
      auth = { status: pause.reason === 'provider-access-denied' ? 'provider-access-denied' : 'provider-rate-limit-cooldown',
        authenticated: false, readableOffers: 0, retryAt: pause.retryAt };
    } else if (hasFile(storagePath)) {
      try {
        const result = await (options.readBenefits || readJoeBenefits)(browser, storagePath, { clock,intake });
        auth = result.health;
        const denied = auth.status === 'provider-access-denied';
        if (auth.status === 'provider-rate-limited' || denied || auth.retryAt) {
          const pause = accessPause(auth.retryAt, new Date(clock()), { previous: previous.privateAccessPause, denied });
          pauses.set(joeHost, pause);
          auth = { ...auth, retryAt: pause.retryAt };
        }
        if (auth.authenticated && !pauses.has(joeHost)) privateDeals = result.deals;
      } catch {
        intake.check();
        auth = { status: 'auth-read-error', authenticated: false, readableOffers: 0 };
      }
    }

    for (const source of options.sources || SOURCES) {
      const host = browserHost(source.url);
      const entry = { source: source.key, status: 'deferred', candidates: 0 };
      sourceReports.push(entry);
      let page, wait;
      try {
        if (pauses.has(host)) continue;
        page = await browser.newPage({ userAgent: USER_AGENT, locale: 'de-AT' });
        if (pauses.has(joeHost)) {
          await page.route(/^https?:\/\/(?:[a-z0-9-]+\.)*joe-club\.at\//i, route => route.abort());
        }
        const observer = browserWait(page, host, clock);
        wait = observer.wait;
        const response = await page.goto(source.url, { waitUntil: 'domcontentloaded', timeout: 90000 });
        observer.record(response, true);
        entry.httpStatus = response?.status() ?? null;
        if (!(entry.httpStatus >= 200 && entry.httpStatus < 300)) throw Error('document-unavailable');
        await page.waitForTimeout(1500);
        if (wait.limited || wait.denied || wait.retryAt) throw Error('provider-wait');
        let deals = [],observation;
        const observe=raw=>{observation=intake.capture('partner:'+source.key,raw,{url:source.url});};
        if (source.key === 'billa-actions') {
          deals = await extractActionsPage(page, source,observe);
        } else if (source.key === 'joe-benefits') {
          deals = await extractJoeBenefitsPage(page, source,observe);
        } else if (source.key === 'omv-joe') {
          deals = await extractOmvJoePage(page, source,observe);
        } else if (source.key === 'bipa-joe') {
          deals = await extractBipaJoePage(page, source,observe);
        }
        if (wait.limited || wait.denied || wait.retryAt) throw Error('provider-wait');
        for (const deal of deals) {
          const old = previousById.get(deal.id);
          // A recurring benefit with unchanged terms was not published anew.
          const same = old && old.expires === deal.expires && old.description === deal.description;
          deal.pubDate = (same && old.pubDate) || now.toISOString();
          deal.lastCheckedAt = now.toISOString();
        }
        intake.parsed(observation,deals);
        allDeals.push(...deals);
        entry.status = 'ok';
        entry.candidates = deals.length;
      } catch {
        intake.check();
        entry.status = 'error';
        entry.error = entry.httpStatus >= 400 ? `HTTP ${entry.httpStatus}` : 'page-unreadable';
      } finally {
        await page?.close();
        if (wait?.limited || wait?.denied || wait?.retryAt) {
          pauses.set(host, accessPause(wait.retryAt, new Date(clock()), { denied: wait.denied,
            previous: host === joeHost ? previous.privateAccessPause : undefined }));
        }
        if (pauses.has(host)) entry.cooldown = pauses.get(host);
      }
    }
    const privateAccessPause = pauses.get(joeHost);
    const unavailable = new Set(sourceReports.filter(row => row.status !== 'ok').map(row => row.source));
    const fallback = previousDeals.filter(row => {
      const age = +now - Date.parse(row.lastCheckedAt || row.pubDate);
      return unavailable.has(publicSource(row)) && age >= 0 && age <= 48 * 3600_000;
    });
    allDeals.push(...fallback, ...privateDeals);

    const expired = [];
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(now);
    const unique = dedupeDeals(allDeals).filter(deal => {
      const raw = deal.validUntil || deal.expires || '';
      const expiry = /^20\d{2}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : formatIso(parseDateRangeEnd(raw)).slice(0, 10);
      if (expiry && expiry < today) { expired.push({ id: deal.id, reason: 'offer-expired' }); return false; }
      return true;
    });
    for (const deal of unique) {
      const old = previousById.get(deal.id);
      if (old && deal.source === 'jö Bonus Club') {
        deal.isNew = false;
        if (old.discoveredAt && deal.discoveredAt) deal.discoveredAt = old.discoveredAt;
      }
    }
    intake.finish(unique);
    const newPendingCandidates = unique.filter(row => !previousById.has(row.id)).length;
    const errors = [...sourceReports.filter(row => row.status !== 'ok').map(row => `${row.source}: ${row.error || row.status}`),
      ...current.report.pages.filter(row => row.status !== 'ok').map(row => `${row.url}: ${row.error || row.status}`),
      ...(auth.status === 'authenticated-offers-read' ? [] : [`jö account coverage: ${auth.status}; readable offers: ${auth.readableOffers}`])];
    const report = { generatedAt: new Date().toISOString(), status: errors.length ? 'degraded' : 'ok',
      authenticatedCoverage: auth, publicDiscovery: current.report, sources: sourceReports,
      ...(privateAccessPause ? { privateAccessPause } : {}),
      expired, candidates: unique.length, publicOmvCandidates: current.deals.length,
      newPendingCandidates, retainedPreviousDeals: unique.length - newPendingCandidates,
      cachedBrowserCandidates: fallback.filter(row => unique.includes(row)).length,
      retainedPublicCampaigns: publicDeals.filter(deal => !current.deals.some(row => row.id === deal.id)).length, errors };
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    writePipelineRunReport(buildPipelineRunReport({ sourceKey: 'joe', sourceLabel: 'jö Bonus Club', startedAt,
      finishedAt: new Date(), status: errors.length ? 'completed-with-errors' : 'completed',
      rawCandidates: allDeals.length, normalizedCandidates: unique.length, acceptedDeals: unique.length,
      rejected: expired, outputFile: 'docs/deals-pending-joe.json', errors,
      diagnostics: { authenticatedCoverage: auth, publicOmvCandidates: current.deals.length, note: 'Candidates require normal Slack validation and human approval; zero readable private offers is not healthy account coverage.' } }), { docsDir: outputDir });
    if (errors.length) console.log(`::warning::jö source coverage is degraded (${auth.status}); see joe-scraper-report.json`);
    const payload = {
      lastUpdated: new Date().toISOString(),
      source: 'joe-scraper',
      totalDeals: unique.length,
      deals: unique,
    };

    fs.writeFileSync(outputPath, JSON.stringify(payload, null, 2));
    console.log(`💾 ${unique.length} Deals → ${outputPath}`);
    return { payload, report };
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) runJoeScraper().catch((error) => {
  console.error('❌ joe scraper failed:', error);
  process.exit(1);
});
