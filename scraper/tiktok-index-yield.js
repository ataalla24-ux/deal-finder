import { createHash } from 'node:crypto';
import { semanticCrossPlatformOfferKey } from './deal-evidence-utils.js';

const DAY = 86400000;
export const TIKTOK_QUERY_FAMILIES = ['opening', 'two-for-one', 'loyalty', 'tasting', 'meal', 'price', 'vienna-profile'];
export function queryFamily(query) {
  if (/eröffn|eroeffn|opening|neueröffnung/i.test(query)) return 'opening';
  if (/1\s*\+\s*1|2 für 1|zweites?|2 for 1/i.test(query)) return 'two-for-one';
  if (/stempel|gutschein|coupon|bonus|punkte|app\b/i.test(query)) return 'loyalty';
  if (/verkost|kostprobe|tasting/i.test(query)) return 'tasting';
  if (/mittag|menü|buffet|frühstück|brunch/i.test(query)) return 'meal';
  return 'price';
}

const hash = value => createHash('sha256').update(value).digest('hex');
export function campaignHash(deal) {
  const identity = semanticCrossPlatformOfferKey(deal);
  return identity ? hash(identity) : '';
}

function recent(rows, now) {
  return (Array.isArray(rows) ? rows : []).filter(row => {
    const age = +now - Date.parse(row?.at);
    return age >= 0 && age <= 14 * DAY;
  });
}

// Only scheduled runs that actually entered the scanner (and persisted a report)
// are observed. Manual reruns and inferred cron slots cannot create observations.
export function scheduledStarts(previous, provenance, started) {
  const starts = recent(previous, started).filter(row => /^\d+$/.test(row.id));
  const id = String(provenance?.runId || '');
  if (provenance?.event === 'schedule' && /^\d+$/.test(id) && !starts.some(row => row.id === id)) {
    starts.push({id, at: started.toISOString()});
  }
  return starts.slice(-40);
}

export function cadenceForecast(starts, now, history = []) {
  const rows = recent(starts, now);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const first = Math.min(...rows.map(row => Date.parse(row.at)));
  const start = Math.floor(first / DAY) * DAY + DAY;
  const fullDays = Math.max(0, (today - start) / DAY);
  if (!Number.isFinite(fullDays) || fullDays < 3) return null;
  const unique = new Set(rows.filter(row => Date.parse(row.at) >= start && Date.parse(row.at) < today)
    .map(row => row.id));
  // Watchdog dispatches also spend search credits. Count completed index work
  // separately so it can only reduce the catch-up allowance. The same run may
  // appear in both histories, so never add the two totals.
  const completed = new Set(recent(history, now).filter(row => {
    const time = Date.parse(row.at);
    return time >= start && time < today && TIKTOK_QUERY_FAMILIES.some(name => {
      const count = row.families?.[name]?.completedQueries;
      return Number.isSafeInteger(count) && count > 0;
    });
  }).map(row => Date.parse(row.at)));
  const observed = Math.max(unique.size, completed.size);
  return { fullDays, observedScheduledStarts: unique.size, observedIndexRuns: completed.size,
    startsPerDay: Math.max(1, Math.min(2, observed / fullDays)) };
}

export function preferredQueryFamily(history, now) {
  const scores = new Map();
  for (const row of recent(history, now)) {
    for (const family of TIKTOK_QUERY_FAMILIES) {
      // This separate slot is never one of the ordinary keyword searches.
      if (family === 'vienna-profile') continue;
      const results = row.families?.[family];
      if (!results) continue;
      const score = scores.get(family) || { queries: 0, newCampaigns: 0 };
      score.queries += results.completedQueries || 0;
      score.newCampaigns += results.confirmedNewCampaigns || 0;
      scores.set(family, score);
    }
  }
  return [...scores].filter(([,s]) => s.newCampaigns > 0 && s.queries > 0)
    .sort((a,b) => b[1].newCampaigns / b[1].queries - a[1].newCampaigns / a[1].queries)[0]?.[0] || '';
}

function originalVideoId(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port
      || !['tiktok.com', 'www.tiktok.com', 'm.tiktok.com'].includes(url.hostname)) return '';
    return /^\/@[a-z0-9._-]{2,40}\/video\/([1-9]\d{15,21})\/?$/i.exec(url.pathname)?.[1] || '';
  } catch { return ''; }
}

// The scan report contains hashes and aggregate counts. Only an exact, dated
// original from a single query family can earn confirmed incremental yield.
export function recordIndexYield(previous, now, queryCounts, visits, knownCampaigns) {
  const history = recent(previous, now);
  const videos = new Set(history.flatMap(row => row.videoHashes || []));
  const campaigns = new Set([...knownCampaigns, ...history.flatMap(row => row.campaignHashes || [])]);
  const families = {};
  const videoHashes = [], campaignHashes = [];
  for (const family of TIKTOK_QUERY_FAMILIES) {
    if (queryCounts?.[family]) families[family] = { completedQueries: queryCounts[family] };
  }
  const attributedFamilies = new Map();
  for (const visit of visits) {
    if (!visit.dealCampaign) continue;
    const group = attributedFamilies.get(visit.dealCampaign) || new Set();
    group.add(visit.queryFamily || 'unattributed');
    attributedFamilies.set(visit.dealCampaign, group);
  }
  for (const visit of visits) {
    const family = visit.queryFamily;
    const post = originalVideoId(visit.url);
    if (!TIKTOK_QUERY_FAMILIES.includes(family) || !post || post !== originalVideoId(visit.originalUrl)) continue;
    const stats = families[family] ||= { completedQueries: 0 };
    stats.originalReads = (stats.originalReads || 0) + 1;
    if (!visit.dated || !visit.currentVienna) continue;
    const id = hash(post);
    if (videos.has(id)) continue;
    videos.add(id);
    videoHashes.push(id);
    stats.newCurrentViennaOriginals = (stats.newCurrentViennaOriginals || 0) + 1;
    if (!visit.accepted || !visit.dealCampaign || campaigns.has(visit.dealCampaign) || attributedFamilies.get(visit.dealCampaign)?.size !== 1) continue;
    campaigns.add(visit.dealCampaign);
    campaignHashes.push(visit.dealCampaign);
    stats.confirmedNewCampaigns = (stats.confirmedNewCampaigns || 0) + 1;
  }
  if (Object.keys(families).length) history.push({ at:now.toISOString(), families, videoHashes, campaignHashes });
  return history.slice(-40);
}
