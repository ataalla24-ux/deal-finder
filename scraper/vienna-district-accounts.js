// Offline coverage only. A successful account read says nothing about an
// individual offer, its validity or the availability of any website.
const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' });
const maxProfileAge = 45 * 86400000; // same as discoveryAccounts
const complete = new Set(['exhausted', 'age-window', 'known-pages']);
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

function readToday(source, today, now) {
  const { checkpoint, report, rows } = source ?? {};
  // scanGraphPages retains a previous success on a partial read. Cached
  // replays must not advance the original observation into a new local day.
  if (report?.incomplete !== false || report.cacheHit || !complete.has(report.stopReason) ||
      !Number.isInteger(report.pages) || report.pages < 1 ||
      !Array.isArray(rows) || rows.length !== report.uniquePosts || checkpoint?.resumeAfter) return false;
  const at = instant(checkpoint?.lastSuccessfulAt);
  return at <= now && at === instant(checkpoint.lastAttemptAt) && at === instant(source.updatedAt)
    && viennaDay.format(at) === today;
}

export function districtAccountReads(discovery, scan, now) {
  const counts = Array(24).fill(0);
  if (!(now instanceof Date) || !Number.isFinite(+now) || !Array.isArray(discovery?.accounts) ||
      !scan?.sources || typeof scan.sources !== 'object' || Array.isArray(scan.sources)) return counts;
  const fresh = value => {
    const time = instant(value);
    return time <= +now && time >= +now - maxProfileAge;
  };
  if (!fresh(discovery.generatedAt)) return counts;
  const today = viennaDay.format(now);
  const districts = new Map();
  for (const account of discovery.accounts) {
    const name = account?.username;
    if (typeof name !== 'string' || !/^[a-z0-9_][a-z0-9_.]{0,29}$/.test(name) ||
        name.endsWith('.') || name.includes('..')) continue;
    const district = singleDistrict(account, fresh);
    districts.set(name, districts.has(name) && districts.get(name) !== district ? 0 : district);
  }
  for (const [name, district] of districts) {
    const key = 'account:' + name;
    if (district && Object.hasOwn(scan.sources, key) && readToday(scan.sources[key], today, +now))
      counts[district]++;
  }
  return counts;
}
