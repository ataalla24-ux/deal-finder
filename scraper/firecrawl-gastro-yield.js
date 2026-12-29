import { readFileSync } from 'node:fs';
import { isFirecrawlRateOrCreditError } from './firecrawl-agent-utils.js';

const dayMs = 86_400_000;
const day = value => Math.floor(+new Date(value) / dayMs);
const targetStats = run => Array.isArray(run?.diagnostics?.sourceStats) ? run.diagnostics.sourceStats : [];
const eligibleKinds = new Set(['instagram-account', 'instagram-hashtag']);

const comparison = new Map([
  ['https://www.instagram.com/explore/tags/gratiswien/', 0],
  ['https://www.instagram.com/explore/tags/wienfood/', 1],
  ['https://www.instagram.com/tastyfood.vienna/', 0],
  ['https://www.preisjaeger.at/gruppe/lebensmittel', 1],
]);

// Crossover in existing index slots only. For each target a given weekday
// changes arms the next week. No query changes unless explicitly enabled.
export function gastroSearchVariant(url, now, experiment) {
  if (experiment !== '1' || !comparison.has(url)) return 'standard';
  return (day(now) + comparison.get(url)) % 2 === 0 ? 'pair' : 'control';
}

// No extra HTTP requests. A missing or malformed local history supplies no ranking evidence.
export function readGastroHistory(source) {
  if (!['firecrawl4','firecrawl5','food3'].includes(source)) throw Error('Unsupported history');
  try {
    const data = JSON.parse(readFileSync('docs/deal-pipeline-runs-' + source + '.json', 'utf8'));
    return Array.isArray(data?.runs) ? data.runs.slice(0,90) : [];
  } catch {
    return [];
  }
}

// Replace at most one repeatedly empty hashtag using only the supplied
// allowlist. Keep a weekly recheck. Neither errors nor skips count as zeros.
// The substitute is index-only, so a change cannot add a paid agent pass.
export function rotateEmptyFoodTag(selected, alternatives, history, peers, now) {
  const observations = runs => runs.flatMap(run => {
    const at = Date.parse(run?.startedAt);
    if (!Number.isFinite(at) || at >= +now || +now - at > 21 * dayMs) return [];
    return targetStats(run).filter(row => row?.url && !row.error && !row.searchError
      && ['completed', 'completed-search', 'completed-search-empty', 'search-empty'].includes(row.status)
      && Number.isInteger(row.rawCandidates) && row.rawCandidates >= 0)
      .map(row => ({ ...row, at }));
  }).sort((a,b) => b.at - a.at);
  const own = observations(history);
  const quiet = selected.find(target => {
    if (target.kind !== 'instagram-hashtag') return false;
    const days = new Set();
    for (const row of own.filter(row => row.url === target.url)) {
      if (row.rawCandidates || row.newVerified || row.normalizedCandidates) return false;
      if (!days.size && +now - row.at >= 7 * dayMs) return false;
      days.add(day(row.at));
      if (days.size === 3) return true;
    }
    return false;
  });
  if (!quiet) return selected;
  const recent = [...own, ...observations(peers)];
  const available = alternatives.filter(t => t.kind === 'instagram-hashtag' &&
    !selected.some(s => s.url === t.url) && !recent.some(s => s.url === t.url && +now - s.at < dayMs));
  const ranked = available.map(target => {
    const rows = recent.filter(s => s.url === target.url);
    return { target, last: Math.max(0, ...rows.map(s => s.at)),
      verified: rows.some(s => s.newVerified > 0),
      hits: rows.filter(s => s.searchCandidates > 0).length };
  }).filter(s => s.verified || s.hits > 0)
    .sort((a, b) => b.verified - a.verified || a.last - b.last || b.hits - a.hits);
  if (!ranked.length) return selected;
  return selected.map(t => t === quiet ? { ...ranked[0].target, searchOnly: true, replaces: quiet.url } : t);
}

export function stopFirecrawl(error) {
  const status = Number(error?.statusCode ?? error?.status ?? error?.response?.status);
  return Boolean(error?.retryAt) || error?.cancelled === false || [401,402,403,429].includes(status)
    || isFirecrawlRateOrCreditError(error?.message)
    || /unauthorized|forbidden|payment required|out of credits|too many requests|credit balance|invalid api key/i.test(error?.message || '');
}

export function wasTargetedFallback(stat) {
  return eligibleKinds.has(stat?.kind) && (stat.fallbackAttempted === true
    || (stat.fallbackAttempted == null && ['completed','no-data','failed'].includes(stat.status)
      && stat.searchCandidates === 0));
}

// Only the current allowlisted targets can be selected. Prior reports influence order,
// never the URL, model or budget. Web agent output cannot pass requireOriginal.
// Retain Key 5's search-only protection for the nonproductive Mosquito profile.
export function chooseGastroFallbacks(stats, now, limit, history = [], peers = []) {
  const today = day(now);
  if (!Number.isInteger(limit) || limit < 1 || !Number.isFinite(today)) return [];
  const previous = new Map(), alreadyTried = new Set();
  for (const run of peers) {
    if (day(run?.startedAt) !== today || Date.parse(run.startedAt) >= +now) continue;
    for (const stat of targetStats(run)) if (stat?.url && !stat.searchOnly) alreadyTried.add(stat.url);
  }
  for (const run of history) {
    const at = day(run?.startedAt);
    if (!Number.isFinite(at) || at > today || Date.parse(run.startedAt) >= +now) continue;
    for (const stat of targetStats(run)) {
      if (!wasTargetedFallback(stat)) continue;
      const item = previous.get(stat.id) ?? {last: -Infinity, hits: 0};
      item.last = Math.max(at, item.last);
      if (today - at <= 30 && stat.agentNewVerified > 0) item.hits++;
      previous.set(stat.id, item);
    }
  }
  const eligible = stats.filter(s => eligibleKinds.has(s.kind) && s.status === 'search-empty'
    && s.searchCandidates === 0 && !s.searchError && !s.searchOnly
    && s.id !== 'account:mosquito_mexican' && !/\/mosquito_mexican\/?$/i.test(s.url)
    && !s.fallbackAttempted);
  // Alternate account and hashtag opportunities. Within each group, explore
  // untested targets, then the least recently attempted. Verified yield breaks ties.
  const preferred = today % 2 ? 'instagram-account' : 'instagram-hashtag';
  const ranked = eligible.map((s, index) => {
    const prior = previous.get(s.id);
    return {stat:s, overlap:alreadyTried.has(s.url), preferred:s.kind === preferred,
      age:prior ? today - prior.last : 91, hits:prior?.hits ?? 0,
      rotation:(index + today) % eligible.length};
  }).filter(item => item.age > 0);
  ranked.sort((a,b) => a.overlap - b.overlap || b.preferred - a.preferred
    || b.age - a.age || b.hits - a.hits || a.rotation - b.rotation);
  return ranked.slice(0,limit).map(item => item.stat);
}

export function gastroIndexRecorder(stat, record) {
  return (rows, ...args) => {
    record(rows, ...args); // preserve the unmodified checkpoint, including rejected URLs
    stat.indexRows = rows.length;
  };
}

// Count first-seen input versions separately from queue replays and earlier
// pending output. The same offer may have several sources. Deduplicate globally
// with the ID + URL rule used by mergeFirecrawlDealHistory, also per channel.
export function gastroYield(stats, normalized, verified, previous, now) {
  const key = d => JSON.stringify([d.id,d.url]);
  const old = new Set(previous.map(key));
  const at = now.toISOString();
  const firstSeen = normalized.filter(d => d.discoveredAt === at);
  const currentKeys = new Set(firstSeen.map(key));
  const checked = verified.filter(d => d.discoveredAt === at && currentKeys.has(key(d)));
  const verifiedKeys = new Map(checked.map(d => [key(d), d]));
  const total = {schemaVersion:1, indexRows:0, successfulIndexes:0, validUrls:0, concreteUrls:0,
    searchCandidates:0, freshNormalized:currentKeys.size, freshVerified:0, newVerified:0, newVerifiedPairs:0};
  for (const id of currentKeys) {
    if (!verifiedKeys.has(id)) continue;
    total.freshVerified++;
    if (old.has(id)) continue;
    total.newVerified++;
    if (verifiedKeys.get(id).type === 'bogo') total.newVerifiedPairs++;
  }
  for (const stat of stats) {
    if (Number.isInteger(stat.indexRows)) {
      total.successfulIndexes++;
      for (const field of ['indexRows','validUrls','concreteUrls','searchCandidates']) total[field] += stat[field] || 0;
    }
    const rows = firstSeen.filter(d => d.discoveryTarget === (stat.id || stat.url));
    const fresh = new Set(rows.map(key));
    const local = checked.filter(d => d.discoveryTarget === (stat.id || stat.url) && fresh.has(key(d)));
    const added = local.filter(d => !old.has(key(d)));
    const unique = list => new Set(list.map(key)).size;
    stat.freshNormalized = fresh.size;
    stat.freshVerified = unique(local);
    stat.newVerified = unique(added);
    stat.newVerifiedPairs = unique(added.filter(d => d.type === 'bogo'));
    stat.agentNewVerified = unique(added.filter(d => d.discoveryMethod === 'firecrawl-agent'));
    stat.indexNewVerified = unique(added.filter(d => d.discoveryMethod === 'firecrawl-search'));
    stat.indexNewVerifiedPairs = unique(added.filter(d => d.discoveryMethod === 'firecrawl-search' && d.type === 'bogo'));
  }
  return total;
}
