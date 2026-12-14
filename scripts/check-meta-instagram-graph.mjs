import { sharedInstagramFetch, fetchWithGraphRequestTimeout } from '../scraper/instagram-shared-quota.js';
import { FIXED_VIENNA_TAGS } from '../scraper/instagram-vienna-hashtags.js';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DOCS_DIR = path.join(ROOT, 'docs');
const ENV_PATH = path.join(ROOT, '.env');
const DEFAULT_REPORT_PATH = path.join(DOCS_DIR, 'meta-instagram-auth-health.json');
const DEFAULT_BUSINESS_DISCOVERY_TEST_ACCOUNT = 'ciosgrill';

function cleanText(value, max = 2000) {
  return String(value || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function loadEnvFile(filePath = ENV_PATH) {
  if (!fs.existsSync(filePath)) return {};
  const out = {};
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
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

function booleanEnv(env, name, fallback = false) {
  const value = cleanText(env[name], 20).toLowerCase();
  if (!value) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value);
}

function numberEnv(env, name, fallback, min, max) {
  const value = Number(env[name]);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tempPath, filePath);
}

function redact(value, secrets) {
  let out = cleanText(value, 3000);
  for (const secret of secrets.filter(Boolean)) {
    out = out.split(secret).join('[redacted]');
    try {
      out = out.split(encodeURIComponent(secret)).join('[redacted]');
    } catch {
      // Raw replacement above still protects non-URL messages.
    }
  }
  return out.replace(/([?&](?:access_token|input_token|token|client_secret)=)[^&\s"']+/gi, '$1[redacted]');
}

function safeUrl(value, secrets) {
  try {
    const url = new URL(value);
    for (const key of ['access_token', 'input_token', 'token', 'client_secret']) {
      if (url.searchParams.has(key)) url.searchParams.set(key, '[redacted]');
    }
    return redact(url.toString(), secrets);
  } catch {
    return redact(value, secrets);
  }
}

function classifyMetaError(error) {
  if (['TimeoutError', 'AbortError'].includes(error?.name)) return 'temporary-meta-error';
  const status = Number(error?.status || 0);
  const code = cleanText(error?.code, 40);
  const message = cleanText(error?.message, 1200);
  if (code === 'SCAN_BUDGET') {
    if (error?.storage) return 'quota-storage-unavailable';
    const reason = message.replace(/^Instagram shared quota paused: /, '');
    return /^(?:shared cooldown|rolling-hour budget exhausted|quota contention|Meta rate limit|Meta usage headroom)$/.test(reason)
      ? 'quota-deferred' : 'quota-unavailable';
  }
  if (code === '190' || /bad signature|invalid oauth|expired token|malformed access token/i.test(message)) {
    return 'invalid-token';
  }
  if (status === 401 || /not authorized|unauthorized/i.test(message)) return 'unauthorized-token';
  if (/permission|requires.+permission|access to this data/i.test(message)) return 'missing-permission';
  if (/instagram_business_account|no linked instagram|does not exist|unsupported get request/i.test(message)) {
    return 'wrong-token-type-or-missing-page-link';
  }
  return status >= 500 || status === 429 || ['4', '17', '32', '613', '80002'].includes(code)
    ? 'temporary-meta-error' : 'meta-api-error';
}

function failureAction(status) {
  if (status === 'quota-deferred') return 'Wait for the existing shared Meta cooldown or rolling-hour allowance; collection will resume on a later scheduled run.';
  if (status === 'quota-storage-unavailable') return 'Check shared GitHub quota storage availability before retrying; retain the existing reservations.';
  if (status === 'quota-unavailable') return 'Check the shared quota or transport failure before retrying; token validity has not been established.';
  if (status === 'temporary-meta-error') return 'Wait for Meta service recovery or the reported retry time before retrying.';
  return status === 'invalid-token'
    ? 'Replace the GitHub secret INSTAGRAM_ACCESS_TOKEN with a fresh Meta Graph access token.'
    : 'Check the token type and Meta app permissions.';
}

function graphUrl(config, pathname, params = {}, token = config.instagramAccessToken) {
  const url = new URL(`https://graph.facebook.com/${config.graphVersion}/${pathname.replace(/^\/+/, '')}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  if (token) url.searchParams.set('access_token', token);
  return url.toString();
}

async function fetchMetaJson(url, config, tokenName = 'instagram', fetchImpl = fetch) {
  const response = await fetchWithGraphRequestTimeout(fetchImpl, url, {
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
      ok: true,
      payload,
      usage: {
        app: cleanText(response.headers.get('x-app-usage'), 500),
        business: cleanText(response.headers.get('x-business-use-case-usage'), 500),
      },
    };
  }

  const err = new Error(payload?.error?.message || payload?.raw || `Meta API ${response.status}`);
  err.status = response.status;
  err.code = payload?.error?.code;
  err.type = payload?.error?.type;
  err.tokenName = tokenName;
  throw err;
}

function addCheck(report, check) {
  report.checks.push({
    name: cleanText(check.name, 100),
    status: cleanText(check.status, 40),
    detail: cleanText(check.detail, 500),
    ...(check.url ? { url: check.url } : {}),
    ...(check.code ? { code: cleanText(check.code, 80) } : {}),
    ...(check.httpStatus ? { httpStatus: Number(check.httpStatus) } : {}),
  });
}

async function runCheck(options = {}) {
  const env = { ...loadEnvFile(), ...process.env, ...(options.env || {}) };
  const fetchImpl = sharedInstagramFetch(options.fetchImpl || fetch, env);
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const config = {
    graphVersion: cleanText(env.META_GRAPH_VERSION || env.INSTAGRAM_GRAPH_VERSION || 'v26.0', 20),
    instagramAccessToken: cleanText(env.INSTAGRAM_ACCESS_TOKEN || env.META_INSTAGRAM_ACCESS_TOKEN || '', 2000),
    instagramUserId: cleanText(env.INSTAGRAM_USER_ID || env.IG_USER_ID || '', 100),
    adLibraryToken: cleanText(env.META_AD_LIBRARY_ACCESS_TOKEN || '', 2000),
    reportPath: cleanText(env.META_INSTAGRAM_AUTH_REPORT_PATH, 500) || DEFAULT_REPORT_PATH,
    requestTimeoutMs: numberEnv(env, 'META_INSTAGRAM_REQUEST_TIMEOUT_MS', 15000, 1000, 60000),
    requireConfiguredSource: booleanEnv(env, 'META_INSTAGRAM_REQUIRE_SOURCE', false),
    businessDiscoveryTestAccount: cleanText(env.META_INSTAGRAM_HEALTHCHECK_ACCOUNT || DEFAULT_BUSINESS_DISCOVERY_TEST_ACCOUNT, 100)
      .replace(/^@/, '')
      .toLowerCase(),
    hashtagTest: cleanText(env.META_INSTAGRAM_HEALTHCHECK_HASHTAG || '', 100).replace(/^#/, '').toLowerCase(),
    taggedMediaEnabled: booleanEnv(env, 'META_INSTAGRAM_TAGGED_MEDIA_ENABLED', false),
    tokenExpiresAt: cleanText(env.META_INSTAGRAM_TOKEN_EXPIRES_AT || '', 100),
    expectedAppId: cleanText(env.META_INSTAGRAM_APP_ID || '', 100),
  };
  const secrets = [config.instagramAccessToken, config.adLibraryToken];
  const report = {
    generatedAt: now.toISOString(),
    source: 'meta-instagram-auth-health',
    graphVersion: config.graphVersion,
    status: 'running',
    configured: {
      instagramGraph: Boolean(config.instagramAccessToken),
      instagramUserId: Boolean(config.instagramUserId),
      adLibrary: Boolean(config.adLibraryToken),
    },
    checks: [],
    nextAction: '',
  };
  const finish = (ok) => {
    if (fetchImpl.quotaStats) {
      const stats = fetchImpl.quotaStats;
      report.sharedQuota = {
        requests: stats.requests, reserved: stats.reserved, stopped: stats.stopped,
        waitedMs: stats.waitedMs, pacingMs: stats.pacingMs,
        reason: redact(stats.reason, secrets), retryAt: stats.retryAt,
        storageFailure: stats.storageFailure,
      };
      if (stats.stopped && report.status === 'ok') {
        report.status = classifyMetaError({ code: 'SCAN_BUDGET', message: stats.reason, storage: stats.storageFailure });
        report.nextAction = failureAction(report.status);
        ok = false;
      }
    }
    if (options.write !== false) writeJsonAtomic(config.reportPath, report);
    return { report, ok, deferred: report.status === 'quota-deferred' };
  };

  const tokenExpiryTimestamp = Date.parse(config.tokenExpiresAt);
  if (Number.isFinite(tokenExpiryTimestamp)) {
    const daysRemaining = Number(((tokenExpiryTimestamp - now.getTime()) / (24 * 60 * 60 * 1000)).toFixed(1));
    report.tokenExpiry = {
      expiresAt: new Date(tokenExpiryTimestamp).toISOString(),
      source: 'configured-metadata',
      daysRemaining,
      status: tokenExpiryTimestamp <= +now ? 'expired' : (daysRemaining <= 14 ? 'expiring-soon' : 'ok'),
    };
    addCheck(report, {
      name: 'token-expiry',
      status: report.tokenExpiry.status,
      detail: `Configured token expiry is ${report.tokenExpiry.expiresAt} (${daysRemaining} days remaining).`,
    });
  } else {
    report.tokenExpiry = { expiresAt: '', daysRemaining: null, status: 'unknown', source: 'configured-metadata' };
    addCheck(report, {
      name: 'token-expiry',
      status: 'unknown',
      detail: 'Set META_INSTAGRAM_TOKEN_EXPIRES_AT so expiry can be monitored before collection stops.',
    });
  }

  if (!config.instagramAccessToken) {
    report.status = config.requireConfiguredSource && !config.adLibraryToken ? 'missing-credentials' : 'skipped';
    report.nextAction = config.adLibraryToken
      ? 'Instagram Graph is not configured; Ad Library can still run.'
      : 'Set INSTAGRAM_ACCESS_TOKEN, and preferably INSTAGRAM_USER_ID, in GitHub Secrets.';
    addCheck(report, {
      name: 'instagram-access-token',
      status: report.status,
      detail: report.nextAction,
    });
    return finish(report.status === 'skipped');
  }

  let graphToken = config.instagramAccessToken;
  let igUserId = config.instagramUserId;
  let username = '';

  try {
    const meFields = igUserId
      ? 'id,name'
      : 'id,name,instagram_business_account{id,username}';
    const me = await fetchMetaJson(graphUrl(config, '/me', { fields: meFields }, graphToken), config, 'instagram', fetchImpl);
    const linkedIg = me.payload?.instagram_business_account || null;
    if (!igUserId && linkedIg?.id) {
      igUserId = cleanText(linkedIg.id, 100);
      username = cleanText(linkedIg.username, 100);
    }
    addCheck(report, {
      name: 'token-basic',
      status: 'ok',
      detail: `Token resolved /me${username ? ` for @${username}` : ''}.`,
    });
  } catch (error) {
    report.status = classifyMetaError(error);
    report.nextAction = failureAction(report.status);
    addCheck(report, {
      name: 'token-basic',
      status: report.status,
      detail: redact(error?.message || error, secrets),
      code: error?.code,
      httpStatus: error?.status,
    });
    return finish(false);
  }

  // Meta permits an app developer's user token to inspect tokens for that app.
  // Inspection is read-only; it cannot renew a Facebook Login user token.
  try {
    const inspection = await fetchMetaJson(graphUrl(config, '/debug_token', {
      input_token: config.instagramAccessToken,
    }), config, 'instagram', fetchImpl);
    const data = inspection.payload?.data;
    if (typeof data?.is_valid !== 'boolean') throw new Error('Meta returned no token validity metadata.');
    const appId = cleanText(data.app_id, 100);
    report.tokenInspection = { source: 'meta-debug-token', valid: data.is_valid, appId, type: cleanText(data.type, 40) };
    if (!data.is_valid || (config.expectedAppId && appId !== config.expectedAppId)) {
      report.status = !data.is_valid ? 'invalid-token' : 'wrong-token-app';
      report.nextAction = 'Generate a valid token for the configured Meta app before replacing INSTAGRAM_ACCESS_TOKEN.';
      addCheck(report, { name: 'token-inspection', status: report.status, detail: report.nextAction });
      return finish(false);
    }
    const expiryIso = (value) => Number.isFinite(Number(value)) && Number(value) > 0 && Number(value) < 8640000000000
      ? new Date(Number(value) * 1000).toISOString() : '';
    const accessTokenExpiresAt = expiryIso(data.expires_at);
    const dataAccessExpiresAt = expiryIso(data.data_access_expires_at);
    const expiresAt = [accessTokenExpiresAt, dataAccessExpiresAt].filter(Boolean).sort()[0] || '';
    const daysRemaining = expiresAt ? Number(((Date.parse(expiresAt) - +now) / 86400000).toFixed(1)) : null;
    report.tokenExpiry = {
      source: 'meta-debug-token', expiresAt, accessTokenExpiresAt, dataAccessExpiresAt, daysRemaining,
      status: expiresAt ? (Date.parse(expiresAt) <= +now ? 'expired' : daysRemaining <= 14 ? 'expiring-soon' : 'ok') : 'unknown',
      configuredExpiresAt: config.tokenExpiresAt,
    };
    report.checks = report.checks.filter((check) => check.name !== 'token-expiry');
    addCheck(report, { name: 'token-inspection', status: 'ok', detail: `Meta confirmed a valid ${report.tokenInspection.type || 'access'} token for app ${appId}.` });
    addCheck(report, { name: 'token-expiry', status: report.tokenExpiry.status,
      detail: expiresAt ? `Provider-verified access expires at ${expiresAt} (${daysRemaining} days remaining).` : 'Meta reports no finite expiry; no renewal date is assumed.' });
  } catch (error) {
    addCheck(report, { name: 'token-inspection', status: 'unavailable',
      detail: `Provider expiry could not be verified; configured metadata is the fallback. ${redact(error?.message || error, secrets)}`,
      code: error?.code, httpStatus: error?.status });
  }

  try {
    const permissions = await fetchMetaJson(graphUrl(config, '/me/permissions', {}, graphToken), config, 'instagram', fetchImpl);
    const rows = Array.isArray(permissions.payload?.data) ? permissions.payload.data : [];
    const granted = rows.filter((row) => row?.status === 'granted').map((row) => cleanText(row.permission, 100)).filter(Boolean);
    report.grantedPermissions = granted;
    addCheck(report, {
      name: 'token-permissions',
      status: 'ok',
      detail: `${granted.length} granted permission(s): ${granted.join(', ') || 'none reported'}.`,
    });
  } catch (error) {
    addCheck(report, {
      name: 'token-permissions',
      status: classifyMetaError(error),
      detail: redact(error?.message || error, secrets),
      code: error?.code,
      httpStatus: error?.status,
    });
  }

  if (!igUserId) {
    try {
      const accountsUrl = graphUrl(config, '/me/accounts', {
        fields: 'id,name,access_token,tasks,instagram_business_account{id,username}',
      }, graphToken);
      const accounts = await fetchMetaJson(accountsUrl, config, 'instagram', fetchImpl);
      const pages = Array.isArray(accounts.payload?.data) ? accounts.payload.data : [];
      const page = pages.find((entry) => cleanText(entry?.instagram_business_account?.id, 100));
      if (page) {
        igUserId = cleanText(page.instagram_business_account.id, 100);
        username = cleanText(page.instagram_business_account.username, 100);
        graphToken = cleanText(page.access_token, 2000) || graphToken;
        addCheck(report, {
          name: 'linked-page',
          status: 'ok',
          detail: `Found linked Instagram professional account${username ? ` @${username}` : ''}.`,
        });
      } else {
        addCheck(report, {
          name: 'linked-page',
          status: 'not-found',
          detail: 'No managed Facebook Page returned an instagram_business_account.',
        });
      }
    } catch (error) {
      addCheck(report, {
        name: 'linked-page',
        status: classifyMetaError(error),
        detail: redact(error?.message || error, secrets),
        code: error?.code,
        httpStatus: error?.status,
      });
    }
  } else {
    addCheck(report, {
      name: 'instagram-user-id',
      status: 'configured',
      detail: `Using INSTAGRAM_USER_ID=${igUserId}.`,
    });
  }

  if (!igUserId) {
    report.status = 'no-linked-instagram-account';
    report.nextAction = 'Use a Business/Creator Instagram account linked to a Facebook Page, or set INSTAGRAM_USER_ID with a matching Page token.';
    return finish(false);
  }

  try {
    const media = await fetchMetaJson(graphUrl(config, `/${igUserId}/media`, {
      fields: 'id,caption,media_type,permalink,timestamp',
      limit: '3',
    }, graphToken), config, 'instagram', fetchImpl);
    const rows = Array.isArray(media.payload?.data) ? media.payload.data : [];
    addCheck(report, {
      name: 'own-media',
      status: 'ok',
      detail: `Read ${rows.length} recent media row(s); timestamp/permalink fields are available.`,
    });
  } catch (error) {
    addCheck(report, {
      name: 'own-media',
      status: classifyMetaError(error),
      detail: redact(error?.message || error, secrets),
      code: error?.code,
      httpStatus: error?.status,
    });
  }

  if (config.taggedMediaEnabled) {
    try {
      const tagged = await fetchMetaJson(graphUrl(config, `/${igUserId}/tags`, {
        fields: 'id,caption,media_type,permalink,timestamp',
        limit: '3',
      }, graphToken), config, 'instagram', fetchImpl);
      const rows = Array.isArray(tagged.payload?.data) ? tagged.payload.data : [];
      addCheck(report, {
        name: 'tagged-media',
        status: 'ok',
        detail: `Tagged media endpoint works; ${rows.length} recent media row(s) returned.`,
      });
    } catch (error) {
      addCheck(report, {
        name: 'tagged-media',
        status: classifyMetaError(error),
        detail: redact(error?.message || error, secrets),
        code: error?.code,
        httpStatus: error?.status,
      });
    }
  } else {
    addCheck(report, {
      name: 'tagged-media',
      status: 'skipped',
      detail: 'Set META_INSTAGRAM_TAGGED_MEDIA_ENABLED=1 after the endpoint healthcheck succeeds.',
    });
  }

  if (config.businessDiscoveryTestAccount) {
    try {
      const fields = `business_discovery.username(${config.businessDiscoveryTestAccount}){username,name,media.limit(1){id,caption,media_type,permalink,timestamp}}`;
      const discovery = await fetchMetaJson(graphUrl(config, `/${igUserId}`, { fields }, graphToken), config, 'instagram', fetchImpl);
      const mediaRows = discovery.payload?.business_discovery?.media?.data || [];
      addCheck(report, {
        name: 'business-discovery',
        status: 'ok',
        detail: `Business Discovery works for @${config.businessDiscoveryTestAccount}; ${mediaRows.length} media row(s) returned.`,
      });
    } catch (error) {
      addCheck(report, {
        name: 'business-discovery',
        status: classifyMetaError(error),
        detail: redact(error?.message || error, secrets),
        code: error?.code,
        httpStatus: error?.status,
      });
    }
  }

  if (config.hashtagTest && !FIXED_VIENNA_TAGS.includes(config.hashtagTest)) {
    addCheck(report, {
      name: 'hashtag-search',
      status: 'skipped',
      detail: 'Optional probes are restricted to the six fixed Vienna hashtags.',
    });
  } else if (config.hashtagTest) {
    try {
      const search = await fetchMetaJson(graphUrl(config, '/ig_hashtag_search', {
        user_id: igUserId,
        q: config.hashtagTest,
      }, graphToken), config, 'instagram', fetchImpl);
      const hashtagId = cleanText(search.payload?.data?.[0]?.id, 100);
      if (!hashtagId) {
        addCheck(report, {
          name: 'hashtag-search',
          status: 'not-found',
          detail: `No hashtag id returned for #${config.hashtagTest}.`,
        });
      } else {
        const media = await fetchMetaJson(graphUrl(config, `/${hashtagId}/recent_media`, {
          user_id: igUserId,
          fields: 'id,caption,media_type,permalink,timestamp',
          limit: '3',
        }, graphToken), config, 'instagram', fetchImpl);
        addCheck(report, {
          name: 'hashtag-search',
          status: 'ok',
          detail: `Hashtag #${config.hashtagTest} works; ${(media.payload?.data || []).length} recent media row(s) returned.`,
        });
      }
    } catch (error) {
      addCheck(report, {
        name: 'hashtag-search',
        status: classifyMetaError(error),
        detail: redact(error?.message || error, secrets),
        code: error?.code,
        httpStatus: error?.status,
      });
    }
  } else {
    addCheck(report, {
      name: 'hashtag-search',
      status: 'skipped',
      detail: 'Set META_INSTAGRAM_HEALTHCHECK_HASHTAG to test hashtag access; this counts toward Meta hashtag limits.',
    });
  }

  const hardFailures = new Set([
    'invalid-token',
    'unauthorized-token',
    'missing-permission',
    'wrong-token-type-or-missing-page-link',
    'no-linked-instagram-account',
    'meta-api-error',
    'temporary-meta-error',
    'quota-deferred',
    'quota-storage-unavailable',
    'quota-unavailable',
  ]);
  const failedChecks = report.checks.filter((check) => hardFailures.has(check.status));
  const requiredChecks = new Set([
    'own-media',
    'business-discovery',
    ...(config.taggedMediaEnabled ? ['tagged-media'] : []),
  ]);
  const requiredFailures = failedChecks.filter((check) => requiredChecks.has(check.name));
  if (report.tokenExpiry?.status === 'expired') {
    report.status = report.tokenExpiry.source === 'meta-debug-token' ? 'expired-token' : 'expired-token-metadata';
    report.nextAction = `Renew INSTAGRAM_ACCESS_TOKEN and update META_INSTAGRAM_TOKEN_EXPIRES_AT; ${report.tokenExpiry.source} expiry was ${report.tokenExpiry.expiresAt}.`;
  } else if (requiredFailures.length) {
    report.status = requiredFailures[0].status;
    report.nextAction = failureAction(report.status);
  } else {
    report.status = 'ok';
    report.nextAction = report.tokenExpiry?.status === 'expiring-soon'
      ? `Renew INSTAGRAM_ACCESS_TOKEN before ${report.tokenExpiry.expiresAt}.`
      : 'Meta Instagram Graph is ready for the deal collector.';
  }

  return finish(report.status === 'ok');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCheck().then(({ report, ok, deferred }) => {
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT,
      `ready=${report.status === 'ok'}\nstatus=${report.status}\n`);
    console.log(`Meta Instagram Graph health: ${report.status}`);
    for (const check of report.checks) {
      const detail = check.detail ? ` - ${check.detail}` : '';
      console.log(`  ${check.name}: ${check.status}${detail}`);
      if (check.url) console.log(`    ${safeUrl(check.url, [])}`);
    }
    console.log(`  next: ${report.nextAction}`);
    if (report.sharedQuota?.retryAt) console.log(`  retry after: ${report.sharedQuota.retryAt}`);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `## Meta Graph health\n\n- Status: **${report.status}**\n- Ready for collection: ${report.status === 'ok'}\n- ${report.nextAction}\n${report.sharedQuota?.retryAt ? `- Retry after: ${report.sharedQuota.retryAt}\n` : ''}`);
    if (!ok && !deferred) process.exitCode = 1;
  }).catch((error) => {
    console.error(`Meta Instagram Graph health failed: ${cleanText(error?.stack || error?.message || error, 2000)}`);
    process.exitCode = 1;
  });
}

export { runCheck };
