// Offline coverage only. A successful account read says nothing about an
// individual offer, its validity or the availability of any website.
const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
const maxProfileAge = 45 * 86400000; // same as discoveryAccounts
const complete = new Set(['exhausted', 'age-window', 'known-pages']);
const partial = new Set(['page-limit', 'request-budget', 'invalid-cursor', 'cursor-loop', 'cursor-rejected', 'page-error']);
const profileSources = new Set(['directory-tag', 'directory-and-website-link']);

function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return NaN;
  const ms = Date.parse(value);
  const expected = value.length === 20 ? value.slice(0, -1) + '.000Z' : value;
  return Number.isFinite(ms) && new Date(ms).toISOString() === expected ? ms : NaN;
}

function singleDistrict(account, fresh) {
  // The directory caps the number of branches per account. A chain or a
  // conflicting association must never fill a district's coverage gap.
  if (account.accountType !== 'merchant' || account.blockedByModeration ||
      !Array.isArray(account.merchants) || account.merchants.length !== 1) return 0;
  const merchant = account.merchants[0];
  const district = merchant?.rotationDistrict;
  if (!Number.isInteger(district) || district < 1 || district > 23 ||
      !profileSources.has(merchant.profileEvidenceKind) ||
      !fresh(merchant.observedAt) || !fresh(merchant.profileObservedAt) ||
      (merchant.postcode && merchant.postcode !== String(1000 + district * 10))) return 0;
  return district;
}

function receipt(username, source, today, now) {
  const { checkpoint, report, rows } = source ?? {};
  const at = instant(checkpoint?.lastAttemptAt);
  // The scan store holds the latest observation per source, not a log of
  // attempts. Failures before the first page leave no receipt in this file.
  if (!(at <= now) || at !== instant(source.updatedAt) || viennaDay.format(at) !== today ||
      report?.cacheHit || report?.skipped || !Number.isInteger(report?.pages) || report.pages < 1 ||
      !(complete.has(report.stopReason) || partial.has(report.stopReason))) return null;

  // Count only original rows actually present. Zero posts is meaningful,
  // but a non-empty response is not evidence that a deal was found.
  const posts = Array.isArray(rows) && rows.length === report.uniquePosts ? rows.length : null;
  let status = 'incomplete';
  let reason = partial.has(report.stopReason) ? report.stopReason
    : posts === null ? 'unconfirmed-post-count' : 'unconfirmed-read';
  if (report.stopReason === 'page-error' && report.incomplete === true) {
    // scanGraphPages returns pageError, but the persisted report omits its
    // HTTP status. A rejected cursor alone never proves an access block.
    const http = source.pageError?.status;
    status = [401, 403, 429].includes(http) ? 'blocked' : 'failed';
    if (Number.isInteger(http) && http >= 400 && http <= 599) reason = 'http-' + http;
  } else if (report.incomplete === false && complete.has(report.stopReason) &&
      at === instant(checkpoint.lastSuccessfulAt) && !checkpoint.resumeAfter && !source.pageError && posts !== null) {
    status = 'ok';
  }
  return { username, status, posts, at: new Date(at).toISOString(), ...(status === 'ok' ? {} : { reason }) };
}

export function districtAccountEvidence(discovery, scan, now) {
  const evidence = Array.from({ length: 24 }, () => []);
  if (!(now instanceof Date) || !Number.isFinite(+now) || !Array.isArray(discovery?.accounts) ||
      !scan?.sources || typeof scan.sources !== 'object' || Array.isArray(scan.sources)) return evidence;
  const fresh = value => {
    const time = instant(value);
    return time <= +now && time >= +now - maxProfileAge;
  };
  if (!fresh(discovery.generatedAt)) return evidence;
  const today = viennaDay.format(now);
  const districts = new Map();
  for (const account of discovery.accounts) {
    const name = account?.username;
    if (typeof name !== 'string' || !/^[a-z0-9_][a-z0-9_.]{0,29}$/.test(name) ||
        name.endsWith('.') || name.includes('..')) continue;
    const district = singleDistrict(account, fresh);
    districts.set(name, districts.has(name) && districts.get(name) !== district ? 0 : district);
  }
  for (const name of [...districts.keys()].sort()) {
    const district = districts.get(name);
    const key = 'account:' + name;
    if (!district || !Object.hasOwn(scan.sources, key)) continue;
    const row = receipt(name, scan.sources[key], today, +now);
    if (row) evidence[district].push(row);
  }
  return evidence;
}

export function districtAccountReads(discovery, scan, now) {
  return districtAccountEvidence(discovery, scan, now).map(rows => rows.filter(row => row.status === 'ok').length);
}
