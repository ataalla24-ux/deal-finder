// This is an inspection retry ledger, not publication or moderation evidence.
// Only the original TikTok post can establish its publication date. Index hits
// never extend a deadline and successful/changed originals can replace it.
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_ENTRIES = 2000;
const VERSION = 1;
const canonicalVideo = /^https:\/\/www\.tiktok\.com\/@[a-zA-Z0-9._-]{2,40}\/video\/([1-9]\d{15,21})$/;
const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const retryDurations = {
  'old-original': 31 * DAY_MS,
  'mutable-rejection': 6 * HOUR_MS,
  'undated-original': HOUR_MS,
  'transient-read': HOUR_MS,
};

function videoId(url) {
  if (typeof url !== 'string') return null;
  const match = canonicalVideo.exec(url);
  return match && match[0] === url ? match[1] : null;
}

function timestamp(value) {
  return typeof value === 'string' && isoTimestamp.test(value) ? Date.parse(value) : NaN;
}

function policyAge(value) {
  return Number.isInteger(value) && value >= 1 && value <= 7 ? value : 7;
}

function cleanReason(value) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 240) : '';
}

function validEntry(row, now, maxAgeDays) {
  if (!row || !videoId(row.url) || !(row.outcome in retryDurations)) return null;
  const attemptedAt = timestamp(row.attemptedAt);
  const retryAt = timestamp(row.retryAt);
  if (!Number.isFinite(attemptedAt) || attemptedAt > +now || retryAt <= +now
      || retryAt !== attemptedAt + retryDurations[row.outcome]) return null;
  const reason = cleanReason(row.reason);
  if (!reason) return null;
  if (row.outcome === 'transient-read') {
    if (row.verifiedAt != null || row.publishedAt != null) return null;
    return { url: row.url, attemptedAt: row.attemptedAt, outcome: row.outcome, reason, retryAt: row.retryAt };
  }
  if (row.verifiedAt !== row.attemptedAt) return null;
  const publishedAt = timestamp(row.publishedAt);
  if (row.outcome === 'old-original'
      && (!Number.isFinite(publishedAt) || attemptedAt - publishedAt <= maxAgeDays * DAY_MS)) return null;
  if (row.outcome === 'mutable-rejection'
      && (!Number.isFinite(publishedAt) || publishedAt > attemptedAt || attemptedAt - publishedAt > maxAgeDays * DAY_MS)) return null;
  if (row.outcome === 'undated-original' && row.publishedAt != null) return null;
  return {
    url: row.url, attemptedAt: row.attemptedAt, verifiedAt: row.verifiedAt,
    ...(Number.isFinite(publishedAt) ? { publishedAt: row.publishedAt } : {}),
    outcome: row.outcome, reason, retryAt: row.retryAt,
  };
}

export function createTikTokOriginalInspections(previous, { now = new Date(), maxAgeDays = 7 } = {}) {
  const age = policyAge(maxAgeDays);
  const entries = new Map();
  if (Number.isFinite(+now) && previous?.version === VERSION && previous.maxAgeDays === age && Array.isArray(previous.entries)) {
    for (const raw of previous.entries.slice(0, MAX_ENTRIES)) {
      const row = validEntry(raw, now, age);
      if (!row) continue;
      const id = videoId(row.url);
      if (!entries.has(id) || entries.get(id).attemptedAt < row.attemptedAt) entries.set(id, row);
    }
  }

  return {
    deferred(url, at = now) {
      const row = entries.get(videoId(url));
      return row && +at >= timestamp(row.attemptedAt) && +at < timestamp(row.retryAt) ? row : null;
    },
    record({ url, originalUrl, publishedAt, reason, accepted = false, readFailed = false }, at = now) {
      const id = videoId(url);
      if (!id || !Number.isFinite(+at)) return false;
      if (accepted && videoId(originalUrl) === id) { entries.delete(id); return true; }
      const cleanedReason = cleanReason(reason);
      if (!cleanedReason) return false;
      const actualOriginal = videoId(originalUrl) === id;
      if (!actualOriginal && !readFailed) return false;
      const published = publishedAt instanceof Date ? +publishedAt : timestamp(publishedAt);
      const datedOriginal = actualOriginal && Number.isFinite(published) && published <= +at;
      const outcome = !actualOriginal ? 'transient-read' : !datedOriginal ? 'undated-original'
        : +at - published > age * DAY_MS ? 'old-original' : 'mutable-rejection';
      const attemptedAt = new Date(at).toISOString();
      entries.set(id, {
        url: actualOriginal ? originalUrl : url, attemptedAt,
        ...(actualOriginal ? { verifiedAt: attemptedAt } : {}),
        ...(datedOriginal ? { publishedAt: new Date(published).toISOString() } : {}),
        outcome, reason: cleanedReason,
        retryAt: new Date(+at + retryDurations[outcome]).toISOString(),
      });
      // Bound the in-memory ledger as well as the serialized report.
      if (entries.size > MAX_ENTRIES) {
        const oldest = [...entries].sort((a, b) => a[1].attemptedAt.localeCompare(b[1].attemptedAt))[0];
        entries.delete(oldest[0]);
      }
      return true;
    },
    forget(url) { entries.delete(videoId(url)); },
    snapshot(at = now) {
      return {
        version: VERSION, maxAgeDays: age,
        entries: [...entries.values()].filter(row => validEntry(row, at, age))
          .sort((a, b) => b.attemptedAt.localeCompare(a.attemptedAt) || a.url.localeCompare(b.url)).slice(0, MAX_ENTRIES),
      };
    },
  };
}
