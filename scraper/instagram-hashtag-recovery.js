import { createHash } from 'node:crypto';
import { coverageDay } from './instagram-daily-coverage.js';
import { supportsHashtagAdmission, withHashtagAdmission } from './instagram-shared-quota.js';
import { DAILY_VIENNA_START } from './instagram-daily-priorities.js';
import { FIXED_VIENNA_TAGS, admitDailyViennaTag, fixedViennaTags, viennaCatalog, activeViennaTags, isRotatingHashtag,
  isViennaRotationActive, reserveViennaSlot, viennaWindow } from './instagram-vienna-hashtags.js';

const hour = 3600000;
const valid = (at, now) => Number.isSafeInteger(at) && at > 0 && at <= +now && +now - at < 24 * 24 * hour;

// Successful empty pages count. An ID, cache replay, lastRunAt or an older
// successful sweep underneath an unfinished cursor cannot close the queue.
function receipt(item, now) {
  const { checkpoint, report } = item;
  const at = Date.parse(checkpoint?.lastAttemptAt);
  if (!valid(at, now) || at !== Date.parse(item.updatedAt) || report?.cacheHit
      || !Array.isArray(item.rows) || !Number.isInteger(report?.pages) || report.pages < 1
      || report.pages > 3 || typeof report.incomplete !== 'boolean') return null;
  const partial = report.incomplete || !!checkpoint.resumeAfter || at !== Date.parse(checkpoint.lastSuccessfulAt)
    || !['exhausted', 'age-window', 'known-pages'].includes(report.stopReason);
  return { at, partial };
}

// One compact receipt per name outlives the 7-day page cache. Missing names
// are derived from UTC openings, so an entirely skipped job needs no writer.
// Fixed tags reset on Vienna midnight. Rotating tags reset on their own opening.
export function hashtagProgress({ now, scope, scanStore, previous, failures = {} }) {
  const key = createHash('sha256').update(scope).digest('hex');
  const saved = previous?.version === 1 && previous.scope === key ? previous.reads : {};
  const reads = {};
  const day = coverageDay(now);
  const summary = { day, asOf: new Date(+now).toISOString(), complete: [], partial: [], missing: [], notDue: [],
    paused: [], waitingForRotation: [], today: { complete: [], partial: [] } };
  const retry = new Map(), catchUp = [], cooling = new Set();
  const fixed = fixedViennaTags(now);
  for (const tag of viennaCatalog(now)) {
    const row = saved?.[tag];
    if (valid(row?.at, now) && typeof row.partial === 'boolean') reads[tag] = { at: row.at, partial: row.partial };
    const recent = receipt(scanStore.get('hashtag:' + tag, now), now);
    if (recent && (!reads[tag] || reads[tag].at < recent.at || (reads[tag].at === recent.at && recent.partial))) {
      reads[tag] = recent;
    }
    const last = reads[tag];
    const today = last && coverageDay(last.at) === day;
    if (today) summary.today[last.partial ? 'partial' : 'complete'].push(tag);
    const window = viennaWindow(tag, now);
    if (!fixed.includes(tag) && !window) {
      summary.notDue.push(tag);
      continue;
    }
    const read = window ? last && last.at >= window.open : today;
    const status = !read ? 'missing' : last.partial ? 'partial' : 'complete';
    summary[status].push(tag);
    if (last && +now - last.at < 3 * hour) cooling.add(tag);
    if (status === 'complete') continue;
    const paused = Date.parse(failures[tag]?.cooldownUntil) > +now;
    if (paused) summary.paused.push(tag);
    if (window && +now >= window.retryEnd) {
      summary.waitingForRotation.push(tag);
      continue;
    }
    if (paused) continue;
    // Keep the existing minimum three-hour rescan interval. A partial
    // response must not incur the 12/24/72-hour low-yield rescan delay.
    if (cooling.has(tag)) continue;
    const late = !!window && +now >= window.end;
    if (late) catchUp.push(tag);
    retry.set(tag, { daily: fixed.includes(tag) && !today, partial: status === 'partial', late, at: last?.at || 0 });
  }
  return { state: { version: 1, scope: key, reads }, summary, catchUp, retry, cooling };
}

// Do not allow current high-volume feeds to displace every missed name.
// Read fixed tags once per Vienna day before repeating earlier sources.
export function retryOrder(retry, a, b) {
  const left = retry?.get(a), right = retry?.get(b);
  if (!left || !right) return Number(!!right) - Number(!!left);
  return Number(!!right.daily) - Number(!!left.daily) || Number(right.partial) - Number(left.partial) || Number(right.late) - Number(left.late) || left.at - right.at;
}

// Both collectors use the same guard, even for an ID resolved in another run.
// An offline or standalone caller cannot make a late request or presume that
// the previous tag in this slot finished early.
export function hashtagFetch(fetchImpl, tag, clock, catchUp) {
  const at = +clock();
  if (!Number.isFinite(at)) return null;
  if (!isViennaRotationActive(at)) return fetchImpl;
  if (at >= DAILY_VIENNA_START) {
    if (catchUp || !activeViennaTags([tag], at).length) return null;
    if (FIXED_VIENNA_TAGS.includes(tag) || !supportsHashtagAdmission(fetchImpl)) return fetchImpl;
    return withHashtagAdmission(fetchImpl, (ledger, now) => admitDailyViennaTag(ledger, tag, now));
  }
  if (!isRotatingHashtag(tag, at)) return activeViennaTags([tag], at).length ? fetchImpl : null;
  const window = viennaWindow(tag, at);
  if (!window) return null;
  const deadline = catchUp ? window.retryEnd : window.end;
  if (at >= deadline) return null;
  if (!supportsHashtagAdmission(fetchImpl)) {
    return !catchUp && reserveViennaSlot(undefined, tag, at) ? fetchImpl : null;
  }
  return withHashtagAdmission(fetchImpl, (ledger, now) =>
    now >= window.open && now < deadline && reserveViennaSlot(ledger, tag, now));
}
