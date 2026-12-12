import '../sentry/instrument.mjs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = process.cwd();
const DOCS_DIR = path.join(ROOT, 'docs');
const ENV_PATH = path.join(ROOT, '.env');
const DEFAULT_REPORT_PATH = path.join(DOCS_DIR, 'instagram-auth-health.json');
const DEFAULT_TEST_USERNAME = 'ciosgrill';
const INSTAGRAM_APP_ID = '936619743392459';

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function loadEnv() {
  if (!fs.existsSync(ENV_PATH)) return {};
  const out = {};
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
    out[key] = value;
  }
  return out;
}

const env = { ...loadEnv(), ...process.env };

export function parseCookiePairs(value) {
  const pairs = [];
  const raw = String(value || '').trim();
  if (!raw) return pairs;

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (trimmed.includes('\t')) {
      const columns = trimmed.split('\t').map((part) => part.trim());
      const name = columns.length >= 7 ? columns[5] : columns[0];
      const cookieValue = columns.length >= 7 ? columns[6] : columns[1];
      if (name && cookieValue) pairs.push({ name, value: cookieValue });
      continue;
    }

    for (const part of trimmed.split(';').map((item) => item.trim()).filter(Boolean)) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const name = part.slice(0, idx).trim();
      const cookieValue = part.slice(idx + 1).trim();
      if (name && cookieValue) pairs.push({ name, value: cookieValue });
    }
  }

  return pairs;
}

function collectCookiePairs() {
  const pairs = [];

  const addCookieText = (value) => {
    pairs.push(...parseCookiePairs(value));
  };

  addCookieText(env.INSTAGRAM_COOKIES);
  addCookieText(env.APIFY_INSTAGRAM_COOKIE_STRING);

  const cookieFile = cleanText(env.INSTAGRAM_COOKIES_FILE);
  if (cookieFile && fs.existsSync(cookieFile)) {
    addCookieText(fs.readFileSync(cookieFile, 'utf-8'));
  }

  const sessionId = cleanText(env.INSTAGRAM_SESSIONID || env.APIFY_INSTAGRAM_SESSIONID);
  if (sessionId && !pairs.some((cookie) => cookie.name === 'sessionid')) {
    pairs.push({ name: 'sessionid', value: sessionId });
  }

  const byName = new Map();
  for (const pair of pairs) {
    const name = cleanText(pair.name);
    const value = cleanText(pair.value);
    if (!name || !value) continue;
    byName.set(name, value);
  }

  return [...byName.entries()].map(([name, value]) => ({ name, value }));
}

function buildCookieHeader(cookies) {
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

function cookieDiagnostics(cookies) {
  const names = cookies.map((cookie) => cookie.name).filter(Boolean).sort();
  return {
    cookieCount: cookies.length,
    cookieNames: names.slice(0, 30),
    hasSessionCookie: names.includes('sessionid'),
    hasCsrfCookie: names.includes('csrftoken'),
  };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function toPositiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseRetryAfter(value, nowMs = Date.now()) {
  const raw = cleanText(value);
  if (!raw) return null;

  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    return new Date(nowMs + Math.max(0, Number(raw)) * 1000);
  }

  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? null : new Date(Math.max(nowMs, parsed));
}

function toIsoOrEmpty(value) {
  const timestamp = Date.parse(value || '');
  return Number.isNaN(timestamp) ? '' : new Date(timestamp).toISOString();
}

function previousRateLimitState(previousReport) {
  if (!previousReport || previousReport.status !== 'rate-limited') {
    return { consecutiveRateLimits: 0, nextRetryAt: '' };
  }

  return {
    consecutiveRateLimits: Math.max(1, Number(previousReport.consecutiveRateLimits || 1)),
    nextRetryAt: toIsoOrEmpty(previousReport.nextRetryAt),
  };
}

function rateLimitResult({
  username,
  diagnostics,
  previousReport,
  nowMs,
  response,
  bodySample = '',
  attempt = 1,
  circuitOpen = false,
  config = env,
}) {
  const previous = previousRateLimitState(previousReport);
  const consecutiveRateLimits = circuitOpen
    ? previous.consecutiveRateLimits
    : previous.consecutiveRateLimits + 1;
  const baseCooldownMs = toPositiveInt(config.INSTAGRAM_AUTH_RATE_LIMIT_COOLDOWN_MS, 15 * 60 * 1000);
  const maxCooldownMs = toPositiveInt(config.INSTAGRAM_AUTH_RATE_LIMIT_MAX_COOLDOWN_MS, 6 * 60 * 60 * 1000);
  const exponentialCooldownMs = Math.min(
    maxCooldownMs,
    baseCooldownMs * (2 ** Math.max(0, consecutiveRateLimits - 1)),
  );
  const retryAfterDate = circuitOpen
    ? (previous.nextRetryAt ? new Date(previous.nextRetryAt) : null)
    : parseRetryAfter(response?.headers?.get?.('retry-after'), nowMs);
  const nextRetryMs = circuitOpen && retryAfterDate
    ? retryAfterDate.getTime()
    : Math.max(
      nowMs + exponentialCooldownMs,
      retryAfterDate?.getTime?.() || 0,
    );
  const nextRetryAt = new Date(nextRetryMs).toISOString();

  return {
    ok: false,
    status: 'rate-limited',
    reason: circuitOpen
      ? `Instagram Auth-Check pausiert bis ${nextRetryAt}`
      : `Instagram rate-limited den Healthcheck (HTTP ${response?.status || 429}); Cookies werden nicht als ungültig markiert`,
    username,
    httpStatus: Number(response?.status || previousReport?.httpStatus || 429),
    diagnostics,
    apiUserFound: false,
    bodySample,
    attempts: attempt,
    rateLimited: true,
    circuitOpen,
    credentialsState: 'unknown',
    shouldRefreshCookies: false,
    canProceed: true,
    consecutiveRateLimits,
    retryAfter: retryAfterDate?.toISOString?.() || '',
    nextRetryAt,
    cooldownSeconds: Math.max(0, Math.ceil((nextRetryMs - nowMs) / 1000)),
  };
}

function instagramHeaders(cookieHeader, username) {
  return {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    Accept: '*/*',
    Cookie: cookieHeader,
    Referer: `https://www.instagram.com/${encodeURIComponent(username)}/`,
    'X-IG-App-ID': INSTAGRAM_APP_ID,
    'X-Requested-With': 'XMLHttpRequest',
  };
}

async function probeOwnProfile(cookies, username) {
  const { chromium } = await import('playwright');
  const { validateBrowserSession } = await import('./refresh-instagram-cookies.mjs');
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ locale: 'de-AT', timezoneId: 'Europe/Vienna' });
    await context.addCookies(cookies.map(({ name, value }) => ({ name, value, domain: '.instagram.com', path: '/', secure: true })));
    const restored = await context.cookies('https://www.instagram.com/');
    if (!restored.some(row => row.name === 'sessionid' && row.value)) {
      throw Object.assign(new Error('Session cookie was not restored'), { status: 'cookie-restore-failed' });
    }
    const page = await context.newPage();
    return await validateBrowserSession(page, { username, expectedUserId: restored.find(row => row.name === 'ds_user_id')?.value || '' });
  } finally {
    await browser.close();
  }
}

export async function validateInstagramAuth(cookies, options = {}) {
  const config = options.env || env;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const previousReport = options.previousReport || null;
  const fetchImpl = options.fetchImpl || fetchWithTimeout;
  const sleepImpl = options.sleepImpl || sleep;
  const username = cleanText(config.INSTAGRAM_AUTH_TEST_USERNAME) || DEFAULT_TEST_USERNAME;
  const diagnostics = cookieDiagnostics(cookies);
  const cookieHeader = buildCookieHeader(cookies);
  const maxAttempts = Math.max(1, toPositiveInt(config.INSTAGRAM_AUTH_ATTEMPTS || config.INSTAGRAM_AUTH_RETRIES, 1));
  const baseBackoffMs = toPositiveInt(config.INSTAGRAM_AUTH_BACKOFF_MS, 15000);

  if (!diagnostics.hasSessionCookie) {
    return {
      ok: false,
      status: 'missing-session',
      reason: 'Instagram sessionid fehlt',
      username,
      httpStatus: 0,
      diagnostics,
      credentialsState: 'missing',
      rateLimited: false,
      circuitOpen: false,
      shouldRefreshCookies: true,
      canProceed: false,
    };
  }

  const previous = previousRateLimitState(previousReport);
  if (previous.nextRetryAt && Date.parse(previous.nextRetryAt) > nowMs) {
    const paused = rateLimitResult({
      username,
      diagnostics,
      previousReport,
      nowMs,
      attempt: 0,
      circuitOpen: true,
      config,
    });
    if (config.INSTAGRAM_AUTH_METHOD === 'own-profile-ui') paused.canProceed = false;
    return paused;
  }

  if (config.INSTAGRAM_AUTH_METHOD === 'own-profile-ui') {
    const account = String(config.INSTAGRAM_USERNAME || '').trim();
    const base = { username: 'configured-account', diagnostics, apiUserFound: false, validationMethod: 'own-profile-ui', shouldRefreshCookies: false, credentialsState: 'unknown', rateLimited: false, circuitOpen: false, canProceed: false };
    if (!/^[a-z0-9._]{1,30}$/i.test(account)) return { ...base, ok: false, status: 'missing-account', reason: 'Scraper-Kontoname fehlt für die Profilprüfung', attempts: 0 };
    try {
      const result = await (options.browserProbe || probeOwnProfile)(cookies, account);
      if (result?.ok !== true || result?.accountMatched !== true) throw new Error('Profile not confirmed');
      return { ...base, ok: true, status: 'ok', reason: 'Sitzung und eigene Profilansicht bestätigt', attempts: 1, credentialsState: 'valid', canProceed: true, consecutiveRateLimits: 0, nextRetryAt: '', sessionUiAction: result.sessionUiAction === 'declined-optional-cookies' ? 'declined-optional-cookies' : 'none' };
    } catch (error) {
      if (error?.status === 'rate-limited') {
        const headers = new Headers();
        const retryAt = error.details?.retryAt;
        if (typeof retryAt === 'string' && Number.isFinite(Date.parse(retryAt))) headers.set('retry-after', new Date(retryAt).toISOString());
        return { ...rateLimitResult({ username: base.username, diagnostics, previousReport,
          nowMs: options.nowMs ?? Date.now(), response: { status: error.details?.httpStatus || 429, headers }, config }),
          validationMethod: 'own-profile-ui', canProceed: false };
      }
      if (error?.status === 'cookie-restore-failed') return { ...base, ok: false, status: 'validation-unconfirmed',
        reason: 'Gespeicherte Sitzung konnte im Browser nicht geladen werden.', validationFailure: 'cookie-restore-failed', attempts: 0 };
      // Only fixed categories leave the browser: never page text, challenge URLs,
      // account identifiers, email addresses, or the provider's error message.
      const pageState = ['challenge', 'email-code', 'two-factor'].includes(error?.details?.pageState) ? error.details.pageState : '';
      const httpStatus = Number.isInteger(error?.details?.httpStatus) && error.details.httpStatus >= 400 && error.details.httpStatus <= 599 ? error.details.httpStatus : null;
      const reasons = {
        challenge: 'Instagram verlangt eine persönliche Kontobestätigung; keine automatische Neuanmeldung',
        'email-code': 'Instagram verlangt eine persönliche E-Mail-Code-Bestätigung; keine automatische Neuanmeldung',
        'two-factor': 'Instagram verlangt eine persönliche Zwei-Faktor-Bestätigung; keine automatische Neuanmeldung',
      };
      const suppliedSignals = error?.details?.ownProfileSignals || {};
      const browserSignals = {};
      for (const key of ['sessionCookiePresent', 'ownerCookiePresent', 'ownerCookieMatchesExpected', 'editControlVisible', 'bodyHasText', 'cookieTextVisible', 'paidPlanChoiceVisible', 'advertisingChoiceVisible', 'legalTermsVisible', 'passwordInputVisible', 'editProfileHrefVisible', 'genericErrorVisible', 'cookieDialogVisible', 'saveLoginPromptVisible', 'notNowVisible', 'loginLinkVisible', 'ownProfileNavigationVisible', 'optionalCookiesDeclined', 'snapshotUnavailable']) {
        if (typeof suppliedSignals[key] === 'boolean') browserSignals[key] = suppliedSignals[key];
      }
      if (['own-profile', 'login', 'other'].includes(suppliedSignals.location)) browserSignals.location = suppliedSignals.location;
      if (['own-profile', 'home', 'save-login', 'challenge', 'login', 'consent', 'account-restricted', 'edit-profile', 'normal-section', 'other-profile', 'foreign-origin', 'other'].includes(suppliedSignals.route)) browserSignals.route = suppliedSignals.route;
      if (['loading', 'interactive', 'complete'].includes(suppliedSignals.documentState)) browserSignals.documentState = suppliedSignals.documentState;
      if (Number.isInteger(suppliedSignals.httpStatus) && suppliedSignals.httpStatus >= 0 && suppliedSignals.httpStatus <= 599) browserSignals.httpStatus = suppliedSignals.httpStatus;
      return classifyOwnProfileResult({ ...base, ok: false, status: error?.status === 'blocked' ? 'blocked' : 'validation-unconfirmed', reason: reasons[pageState] || (httpStatus ? `Eigene Profilansicht nicht bestätigt (HTTP ${httpStatus}); keine automatische Neuanmeldung` : 'Eigene Profilansicht nicht bestätigt; keine automatische Neuanmeldung'), validationFailure: pageState || (httpStatus ? `http-${httpStatus}` : error?.name === 'TimeoutError' ? 'browser-timeout' : 'own-profile-unconfirmed'), userInteractionRequired: Boolean(pageState), ...(Object.keys(browserSignals).length ? { browserSignals } : {}), attempts: 1 });
    }
  }

  const url = `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`;
  let lastFailure = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) {
      await sleepImpl(baseBackoffMs * (attempt - 1));
    }

    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: instagramHeaders(cookieHeader, username),
      }, Number(config.INSTAGRAM_AUTH_TIMEOUT_MS || 15000));

      const contentType = cleanText(response.headers.get('content-type')).toLowerCase();
      const bodyText = await response.text();
      let parsed = null;
      if (contentType.includes('json') || bodyText.trim().startsWith('{')) {
        try {
          parsed = JSON.parse(bodyText);
        } catch {
          parsed = null;
        }
      }

      const apiUser = parsed?.data?.user;
      if (response.ok && apiUser?.username) {
        return {
          ok: true,
          status: 'ok',
          reason: `Profil ${apiUser.username} erreichbar`,
          username,
          httpStatus: response.status,
          diagnostics,
          apiUserFound: true,
          attempts: attempt,
          credentialsState: 'valid',
          rateLimited: false,
          circuitOpen: false,
          consecutiveRateLimits: 0,
          nextRetryAt: '',
          shouldRefreshCookies: false,
          canProceed: true,
        };
      }

      const bodySample = cleanText(bodyText).slice(0, 500);
      const lowerSample = bodySample.toLowerCase();
      const loginWall = lowerSample.includes('login') || lowerSample.includes('log in') || lowerSample.includes('anmelden');
      const rateLimited = response.status === 429 || lowerSample.includes('please wait');
      const challengeRequired = lowerSample.includes('challenge_required')
        || lowerSample.includes('checkpoint_required')
        || lowerSample.includes('/challenge/');
      const blocked = response.status === 403 || challengeRequired;

      if (rateLimited) {
        return rateLimitResult({
          username,
          diagnostics,
          previousReport,
          nowMs,
          response,
          bodySample,
          attempt,
          config,
        });
      }

      const invalidSession = response.status === 401 || loginWall;
      const confirmedCredentialFailure = invalidSession || challengeRequired;
      const serviceUnavailable = response.status >= 500;

      lastFailure = {
        ok: false,
        status: blocked
          ? 'blocked'
          : (loginWall ? 'login-wall' : (invalidSession ? 'invalid-session' : (serviceUnavailable ? 'service-unavailable' : 'unexpected-response'))),
        reason: `Instagram API lieferte HTTP ${response.status}`,
        username,
        httpStatus: response.status,
        diagnostics,
        apiUserFound: false,
        bodySample,
        attempts: attempt,
        rateLimited: false,
        circuitOpen: false,
        credentialsState: confirmedCredentialFailure ? 'invalid' : 'unknown',
        shouldRefreshCookies: confirmedCredentialFailure,
        canProceed: false,
      };

      if (!serviceUnavailable || attempt === maxAttempts) return lastFailure;
    } catch (error) {
      lastFailure = {
        ok: false,
        status: 'error',
        reason: `Auth-Check fehlgeschlagen: ${error.message}`,
        username,
        httpStatus: 0,
        diagnostics,
        apiUserFound: false,
        attempts: attempt,
        rateLimited: false,
        circuitOpen: false,
        credentialsState: 'unknown',
        shouldRefreshCookies: false,
        canProceed: false,
      };
      if (attempt === maxAttempts) return lastFailure;
    }
  }

  return lastFailure || {
    ok: false,
    status: 'error',
    reason: 'Auth-Check fehlgeschlagen',
    username,
    httpStatus: 0,
    diagnostics,
    apiUserFound: false,
    attempts: maxAttempts,
    rateLimited: false,
    circuitOpen: false,
    credentialsState: 'unknown',
    shouldRefreshCookies: false,
    canProceed: false,
  };
}

export function classifyOwnProfileResult(report) {
  const signals = report?.browserSignals;
  if (report?.validationMethod === 'own-profile-ui' && report.ok === false && report.canProceed === false
    && report.status === 'validation-unconfirmed' && report.validationFailure === 'own-profile-unconfirmed'
    && report.diagnostics?.hasSessionCookie === true && signals?.sessionCookiePresent === false
    && ['home', 'login'].includes(signals.route) && signals.httpStatus === 200 && signals.documentState === 'complete') {
    return { ...report, validationFailure: 'session-lost-on-navigation',
      reason: 'Das Sitzungscookie fehlte nach dem Profilaufruf. Die Instagram-Websitzung muss manuell erneuert werden.',
      shouldRefreshCookies: false, credentialsState: 'unknown', userInteractionRequired: true };
  }
  if (report?.validationMethod !== 'own-profile-ui' || report.ok !== false || report.canProceed !== false
    || report.browserSignals?.route !== 'consent' || report.browserSignals.httpStatus !== 200
    || report.browserSignals.documentState !== 'complete') return report;
  return { ...report, status: 'blocked', validationFailure: 'consent-unconfirmed',
    reason: 'Instagram-Serverzugriff bleibt auf einer nicht bestätigten Einwilligungsseite; automatische Sammlung angehalten',
    shouldRefreshCookies: false, credentialsState: 'unknown' };
}

function readPreviousReport(reportPath) {
  if (!fs.existsSync(reportPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(reportPath, 'utf-8'));
  } catch {
    return null;
  }
}

function writeJson(filePath, payload) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`);
}

function buildEmptyPayload(source, report) {
  return {
    lastUpdated: report.updatedAt,
    source,
    totalDeals: 0,
    meta: {
      skippedDueToInstagramAuth: true,
      authStatus: report.status,
      authReason: report.reason,
    },
    deals: [],
  };
}

function clearPendingOutputsIfRequested(report) {
  if (report.ok || !report.shouldRefreshCookies || env.INSTAGRAM_AUTH_CLEAR_PENDING_ON_FAILURE !== '1') return [];

  const mode = cleanText(env.INSTAGRAM_AUTH_CLEAR_MODE).toLowerCase();
  const written = [];

  if (mode === 'daily-sync') {
    const files = [
      ['deals-pending-instagram.json', 'instagram-merged'],
      ['deals-pending-instagram-web.json', 'instagram-web-disabled'],
      ['deals-pending-instagram-discovery.json', 'instagram-daily-sync-v2'],
    ];
    for (const [file, source] of files) {
      const target = path.join(DOCS_DIR, file);
      writeJson(target, buildEmptyPayload(source, report));
      written.push(path.relative(ROOT, target));
    }

    const discoveryReport = {
      updatedAt: report.updatedAt,
      mode: 'skipped-auth-healthcheck',
      visitedSources: 0,
      totalCandidates: 0,
      visitedPosts: 0,
      savedDeals: 0,
      rejectionReasons: { instagramAuth: 1 },
      authStatus: report.status,
      authReason: report.reason,
      topSources: [],
      candidates: [],
    };
    const webReport = {
      updatedAt: report.updatedAt,
      mode: 'skipped-auth-healthcheck',
      note: 'Instagram auth healthcheck failed before scraping.',
      savedDeals: 0,
      authStatus: report.status,
      authReason: report.reason,
    };
    writeJson(path.join(DOCS_DIR, 'instagram-discovery-report.json'), discoveryReport);
    writeJson(path.join(DOCS_DIR, 'instagram-web-report.json'), webReport);
    written.push('docs/instagram-discovery-report.json', 'docs/instagram-web-report.json');
  }

  if (mode === 'apify') {
    const outputPath = path.join(DOCS_DIR, 'deals-pending-instagram-apify.json');
    const apifyReportPath = path.join(DOCS_DIR, 'apify-instagram-report.json');
    writeJson(outputPath, buildEmptyPayload('instagram-apify', report));
    writeJson(apifyReportPath, {
      updatedAt: report.updatedAt,
      actorId: cleanText(env.APIFY_INSTAGRAM_VIENNA_ACTOR_ID || env.APIFY_ACTOR_ID),
      runId: '',
      status: 'SKIPPED_AUTH',
      acceptedDeals: 0,
      rawDatasetItems: 0,
      summary: {
        authStatus: report.status,
        authReason: report.reason,
      },
    });
    written.push(path.relative(ROOT, outputPath), path.relative(ROOT, apifyReportPath));
  }

  return written;
}

function shouldNotifySlack(report, previousReport) {
  if (report.ok) return false;
  if (!env.SLACK_BOT_TOKEN || !env.SLACK_CHANNEL_ID) return false;
  if (env.INSTAGRAM_AUTH_NOTIFY_SLACK === '0') return false;

  const dedupHours = Math.max(0, Number(env.INSTAGRAM_AUTH_SLACK_DEDUP_HOURS || 6));
  if (!previousReport || previousReport.ok || dedupHours === 0) return true;

  const previousTs = Date.parse(previousReport.updatedAt || '');
  if (Number.isNaN(previousTs)) return true;
  const elapsedMs = Date.now() - previousTs;
  return elapsedMs > dedupHours * 60 * 60 * 1000;
}

async function postSlackWarning(report, clearedFiles) {
  const context = report.context || 'Instagram Auth';
  const cleared = clearedFiles.length ? `\nGeleerte Dateien: ${clearedFiles.join(', ')}` : '';
  const unresolvedConsent = report.validationFailure === 'consent-unconfirmed';
  const headline = unresolvedConsent ? `⏸️ *Instagram Web: Einwilligungsseite blockiert* (${context})` : report.rateLimited
    ? `⏸️ *Instagram Healthcheck rate-limited* (${context})`
    : `⚠️ *Instagram Auth kaputt* (${context})`;
  const recommendation = unresolvedConsent ? 'Die Sitzung ist dadurch nicht als ungültig belegt. Keine unbekannte Einwilligung automatisch bestätigen; bestehende offizielle Meta-Verbindung separat beurteilen.' : report.rateLimited
    ? 'Apify darf trotzdem anlaufen; Cookies nicht wegen HTTP 429 erneuern.'
    : report.validationFailure === 'session-lost-on-navigation'
      ? 'Bitte die Websitzung über die manuelle Instagram-Anmeldung erneuern. Der Graph-Zugang wird separat geprüft.'
      : 'Bitte die Instagram-Websitzung prüfen. Der Graph-Zugang wird separat geprüft.';
  const text = [
    headline,
    `Status: ${report.status}`,
    `Grund: ${report.reason}`,
    `Testprofil: ${report.username}`,
    `Cookies: sessionid=${report.diagnostics.hasSessionCookie ? 'ja' : 'nein'}, csrftoken=${report.diagnostics.hasCsrfCookie ? 'ja' : 'nein'}, gesamt=${report.diagnostics.cookieCount}`,
    recommendation,
    cleared,
  ].filter(Boolean).join('\n');

  try {
    const response = await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.SLACK_BOT_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ channel: env.SLACK_CHANNEL_ID, text }),
    });
    const data = await response.json();
    return Boolean(data.ok);
  } catch {
    return false;
  }
}

export function writeGithubOutputs(report) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) {
    // Keep the legacy `ok` gate collector-compatible: a throttled probe does
    // not prove invalid credentials and must not disable downstream syncs.
    fs.appendFileSync(outputPath, `ok=${report.canProceed ? 'true' : 'false'}\n`);
    fs.appendFileSync(outputPath, `auth_valid=${report.ok ? 'true' : 'false'}\n`);
    fs.appendFileSync(outputPath, `proceed=${report.canProceed ? 'true' : 'false'}\n`);
    fs.appendFileSync(outputPath, `status=${report.status}\n`);
    fs.appendFileSync(outputPath, `reason=${report.reason.replace(/\n/g, ' ')}\n`);
    fs.appendFileSync(outputPath, `rate_limited=${report.rateLimited ? 'true' : 'false'}\n`);
    fs.appendFileSync(outputPath, `should_refresh=${report.shouldRefreshCookies ? 'true' : 'false'}\n`);
  }

  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    fs.appendFileSync(summaryPath, [
      '### Instagram Auth Health',
      '',
      `- Status: ${report.ok ? 'OK' : (report.canProceed ? 'PROCEED' : 'FAILED')} (${report.status})`,
      `- Reason: ${report.reason}`,
      `- Test username: ${report.username}`,
      `- Attempts: ${report.attempts || 1}`,
      `- Collector may proceed: ${report.canProceed ? 'yes' : 'no'}`,
      `- Rate limited: ${report.rateLimited ? 'yes' : 'no'}`,
      `- Refresh cookies: ${report.shouldRefreshCookies ? 'yes' : 'no'}`,
      `- Session cookie: ${report.diagnostics.hasSessionCookie ? 'yes' : 'no'}`,
      `- CSRF cookie: ${report.diagnostics.hasCsrfCookie ? 'yes' : 'no'}`,
      '',
    ].join('\n'));
  }
}

export async function main() {
  const reportPath = cleanText(env.INSTAGRAM_AUTH_REPORT_PATH) || DEFAULT_REPORT_PATH;
  const previousReport = readPreviousReport(reportPath);
  const cookies = collectCookiePairs();
  const result = await validateInstagramAuth(cookies, { previousReport });
  const report = {
    updatedAt: new Date().toISOString(),
    context: cleanText(env.INSTAGRAM_AUTH_CONTEXT) || 'local',
    ...result,
  };

  const clearedFiles = clearPendingOutputsIfRequested(report);
  const notify = shouldNotifySlack(report, previousReport);
  let slackNotified = false;
  if (notify) {
    slackNotified = await postSlackWarning(report, clearedFiles);
  }

  const finalReport = {
    ...report,
    clearedFiles,
    slackNotified,
    slackNotificationSuppressed: !report.ok && !notify,
  };

  writeJson(reportPath, finalReport);
  writeGithubOutputs(finalReport);

  console.log('Instagram auth health:');
  console.log(`- context: ${finalReport.context}`);
  console.log(`- status: ${finalReport.status}`);
  console.log(`- ok: ${finalReport.ok ? 'true' : 'false'}`);
  console.log(`- reason: ${finalReport.reason}`);
  if (finalReport.browserSignals) console.log(`- browser signals: ${JSON.stringify(finalReport.browserSignals)}`);
  if (finalReport.sessionUiAction) console.log(`- session UI: ${finalReport.sessionUiAction}`);
  console.log(`- attempts: ${finalReport.attempts || 1}`);
  console.log(`- cookies: sessionid=${finalReport.diagnostics.hasSessionCookie ? 'yes' : 'no'}, csrftoken=${finalReport.diagnostics.hasCsrfCookie ? 'yes' : 'no'}, total=${finalReport.diagnostics.cookieCount}`);
  if (clearedFiles.length) console.log(`- cleared: ${clearedFiles.join(', ')}`);
  if (slackNotified) console.log('- slack: warning sent');
  else if (!finalReport.ok) console.log('- slack: warning not sent or suppressed');
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  main().catch((error) => {
    console.error(`Instagram auth healthcheck crashed: ${error.message}`);
    process.exit(1);
  });
}
