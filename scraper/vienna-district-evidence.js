import { merchantCoverageWebsite, sameResearchProof } from './vienna-merchant-discovery.js';
import { load } from 'cheerio';

const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
const phases = new Set(['robots', 'page', 'parse']);

// An HTTP 200 can still be a challenge or an empty shell. Record only the
// category. Ordinary content and any unresolved media stay in local review.
export function districtContentProblem(body) {
  if(typeof body!=='string' || /[\0\ufffd]/.test(body)) return 'unreadable';
  if(/<title[^>]*>\s*(?:access denied|just a moment|zugriff verweigert|attention required|forbidden|robot check|captcha|checking your browser)|\bcf-chl-|\bverify (?:that )?you are human\b/i.test(body))
    return 'challenge';
  const $=load(body);
  $('script,style,template,noscript,[hidden]').remove();
  return /\p{L}{3}/u.test($('body').text()) ? '' : 'unreadable';
}

function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return NaN;
  const ms = Date.parse(value);
  const canonical = value.length === 20 ? value.slice(0, -1) + '.000Z' : value;
  return Number.isFinite(ms) && new Date(ms).toISOString() === canonical ? ms : NaN;
}

// Keep the report limited to public directory URLs. A query, fragment,
// credential, private path or alternate redirect target must never be copied.
function siteKey(url) {
  const clean = merchantCoverageWebsite(url);
  if (!clean || (clean !== url && clean !== url + '/')) return '';
  const { hostname, pathname } = new URL(clean);
  if (/^(?:www\.)?(?:login|account|admin|auth|private|api|checkout|tracking|payments?|sso)\./i.test(hostname)
      || /@|(?:^|[\/._-])(?:sign[-_]?(?:in|up)|sso|api|konto|einloggen|activate|redeem|unsubscribe|anmelden|abmelden|secret|key)(?:$|[\/._-])/i.test(decodeURIComponent(pathname))) return '';
  return hostname.replace(/^www\./, '') + pathname.replace(/\/$/, '');
}

// Resolve ownership across spelling variants, but never assign one URL's
// receipt to another URL. Once a name or district conflicts, it stays unknown.
export function districtSiteIndex(directory) {
  const sites = new Map(), owners = new Map();
  for (const merchant of Array.isArray(directory?.merchants) ? directory.merchants : []) {
    const url = merchant?.website, key = siteKey(url);
    if (!key) continue;
    const d = merchant.rotationDistrict;
    const name = typeof merchant.name === 'string' ? merchant.name.trim().toLowerCase() : '';
    const first = owners.get(key);
    const definite = name && Number.isInteger(d) && d >= 1 && d <= 23
      && (!first || (first.name === name && first.district === d));
    owners.set(key, { name, district: definite ? d : 0 });
    sites.set(url, key);
  }
  for (const [url, key] of sites) sites.set(url, owners.get(key).district);
  return sites;
}

function classify(url, row, at, owners) {
  const phase = phases.has(row.failurePhase) ? { phase: row.failurePhase } : {};
  const other = (status, reason) => ({ url, status, candidates: null, at, ...phase, reason });
  const code = row.httpStatus;
  if (row.districtContentProblem === 'challenge') return other('blocked','challenge');
  if (row.districtContentProblem) return other('incomplete','unconfirmed-content');
  if (row.blocked || [401,403,429].includes(code) || ['access-paused','policy-deferred'].includes(row.failureKind))
    return other('blocked', [401,403,429].includes(code) ? 'http-' + code : 'policy');
  if (code === 304) return other('incomplete', 'not-modified');
  if (row.failurePhase === 'parse' || ['cache-unusable','merchant-identity','response-size','non-html'].includes(row.failureDetail))
    return other('incomplete', 'unconfirmed-content');
  if (Number.isInteger(code) && code >= 400 && code <= 599) return other('failed', 'http-' + code);
  if (['source-unavailable','page-unavailable','transient-source-error'].includes(row.failureKind))
    return other('failed', 'unavailable');

  const proof = row.coverageLinkEvidence;
  if (row.status !== 'ok' || row.policyVersion !== 2 || row.retryAt || row.failureKind || row.incomplete
      || (code != null && code !== 200) || instant(row.lastSuccessfulAt) !== +new Date(at)
      || proof?.basis !== 'same-merchant-host-response' || siteKey(proof.pageUrl) !== siteKey(url)
      || !owners.some(m => !m.researchSource || sameResearchProof(m, row)))
    return other('incomplete', 'missing-proof');
  // Both workers can advance checkedAt and lastSuccessfulAt after an HTTP 304.
  // Only a new body (including a byte-identical 200) renews observedAt.
  if (instant(proof.observedAt) !== +new Date(at)) return other('incomplete', 'stale-proof');
  if (!Array.isArray(row.homepageDeals) || !row.homepageDeals.every(d => typeof d?.id === 'string' && d.id.trim()))
    return other('incomplete', 'unconfirmed-candidates');
  // stableDeals can retain an earlier candidate's timestamp after re-extraction.
  // These are hints present in this response, not new or approved offers.
  return { url, status: 'ok', candidates: row.homepageDeals.length, at };
}

// One latest receipt per exact directory URL, not a history of all requests.
// The optional URL list stays local. Publish only per-district aggregates.
export function districtWebsiteEvidence(directory, state, now, asOf = now, sites = districtSiteIndex(directory)) {
  const rows = Array.from({ length: 24 }, () => []);
  if (!(now instanceof Date) || !Number.isFinite(+now) || !(asOf instanceof Date) || !Number.isFinite(+asOf)
      || !Array.isArray(directory?.merchants) || !state || typeof state !== 'object' || Array.isArray(state)) return rows;
  const day = viennaDay.format(now);
  const owners = new Map();
  for (const m of directory.merchants) {
    if (!sites.get(m?.website)) continue;
    if (!owners.has(m.website)) owners.set(m.website, []);
    owners.get(m.website).push(m);
  }
  for (const url of [...owners.keys()].sort()) {
    if (!Object.hasOwn(state, url)) continue;
    const row = state[url], ms = instant(row?.checkedAt);
    if (!(ms <= +asOf) || viennaDay.format(ms) !== day || !['ok','deferred'].includes(row.status)
        || row.skipped || row.planned || row.cacheHit || row.fromCache || row.cached
        || row.cityPage || row.centrePage || row.retailDeals || row.deals) continue;
    rows[sites.get(url)].push(classify(url, row, new Date(ms).toISOString(), owners.get(url)));
  }
  return rows;
}
