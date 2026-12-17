import fs from 'node:fs';
import path from 'node:path';
import { syncFeaturedDealSnapshots } from '../scraper/native-weekly-utils.js';
import { rankDailyFeaturedDeals } from '../scraper/daily-featured-policy.js';

const viennaDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit',
});
const merchant = value => String(value || '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const slots = [9997, 9998, 9999]; // Last supported editorial ranks, behind explicit owner placements.
export const rotationPath = 'reviews/feed-rotation.json';

export function rotateRecommendations(deals, state, featured, now) {
  const day = viennaDay.format(now);
  if (state.version !== 1 || !Array.isArray(state.picks) || !Array.isArray(state.recent)
      || state.day > day || state.picks.some(p => !p.id || !slots.includes(p.rank))) {
    throw Error('Invalid or newer recommendation state');
  }
  // The reversible marker travels with a quarantined/restored deal. An explicit
  // owner edit always takes precedence, even one assigning the same rank.
  const edited = d => d.liveEditedFields?.includes('pinnedRank') || d.slackEditedFields?.includes('pinnedRank');
  const owned = d => slots.includes(d.pinnedRank) && d.feedRotationRank === d.pinnedRank && !edited(d);
  const manual = deals.filter(d => d.pinnedRank > 0 && !owned(d));
  const excluded = new Set([...featured.map(f => f.dealId), ...manual.map(d => d.id)]);
  const used = new Set([...featured, ...deals.filter(d => excluded.has(d.id))].map(d => merchant(d.brand)));
  const availableSlots = slots.filter(rank => !manual.some(d => d.pinnedRank === rank));
  const eligible = deals.filter(d => d.id && merchant(d.brand) && !excluded.has(d.id)
    && !used.has(merchant(d.brand)) && !d.expiryEstimated && !d.queueValidationBlocked
    && !edited(d) && !d.flight && !d.sponsored && !d.isSponsored && !d.isAd && !d.isBusiness
    && d.source !== 'Business-Anzeige' && !d.id.startsWith('merchant-'));
  const candidates = rankDailyFeaturedDeals(eligible, now, { includeFixedPrices: true }).map(row => row.deal);
  const recent = state.recent.filter(row => Date.parse(day) - Date.parse(row.day) <= 7 * 86400000);
  const last = new Map(), previous = new Map(), lastDeal = new Map(), lastLead = new Map();
  for (const row of recent) {
    if (last.get(row.merchant) !== row.day) previous.set(row.merchant, last.get(row.merchant));
    last.set(row.merchant, row.day);
    if (row.first) lastLead.set(row.merchant, row.day);
    lastDeal.set(row.id, row.day);
  }
  // Keep the remaining choices in place across reloads, edits and new approvals.
  // If a deal disappears or its time window closes, fill only the vacancy.
  const picks = [];
  function add(deal, rank) {
    if (!deal || used.has(merchant(deal.brand))) return;
    used.add(merchant(deal.brand));
    picks.push({ id: deal.id, merchant: merchant(deal.brand), rank });
  }
  for (const p of state.day === day ? state.picks : []) {
    if (availableSlots.includes(p.rank)) add(candidates.find(d => d.id === p.id), p.rank);
  }
  // Stable sort preserves freshness and offer value among equally recent merchants.
  const previousFirst = state.day === day ? '' : state.picks[0]?.merchant;
  candidates.sort((a, b) => {
    const x = merchant(a.brand), y = merchant(b.brand);
    return (last.get(x) || '').localeCompare(last.get(y) || '')
      || Number(x === previousFirst) - Number(y === previousFirst)
      || (previous.get(x) || '').localeCompare(previous.get(y) || '')
      || (lastLead.get(x) || '').localeCompare(lastLead.get(y) || '')
      || (lastDeal.get(a.id) || '').localeCompare(lastDeal.get(b.id) || '');
  });
  for (const rank of availableSlots) {
    if (!picks.some(p => p.rank === rank)) add(candidates.find(d => !used.has(merchant(d.brand))), rank);
  }
  picks.sort((a, b) => a.rank - b.rank);
  const ranks = new Map(picks.map(p => [p.id, p.rank]));
  const result = deals.map(deal => {
    const rank = ranks.get(deal.id);
    if (rank) return { ...deal, pinnedRank: rank, feedRotationRank: rank };
    if (!Object.hasOwn(deal, 'feedRotationRank')) return deal;
    const next = { ...deal };
    delete next.feedRotationRank;
    if (owned(deal)) delete next.pinnedRank;
    return next;
  });
  for (const { id, merchant, rank } of picks) {
    if (lastDeal.get(id) !== day) recent.push({ day, id, merchant, first: rank === picks[0].rank });
  }
  return { deals: result, state: { version: 1, day, picks, recent } };
}

export function updateRecommendations({ root = process.cwd(), now = new Date() } = {}) {
  const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  const save = (file, obj) => fs.writeFileSync(path.join(root, file), JSON.stringify(obj, null, 2) + '\n');
  const feed = read('docs/deals.json');
  const state = read(rotationPath);
  // A midnight run can still be reading yesterday's snapshots. Apply the same
  // projection as the subsequent featured sync, without writing either feature.
  const { daily, weekly } = syncFeaturedDealSnapshots(feed,
    read('docs/deal-of-the-day.json'), read('docs/deal-of-the-week.json'), { now });
  const featured = [daily.payload, weekly.payload];
  const next = rotateRecommendations(feed.deals, state, featured, now);
  const changed = JSON.stringify(feed.deals) !== JSON.stringify(next.deals);
  // The existing publisher stamps and validates the final feed after this step.
  if (changed) save('docs/deals.json', { ...feed, deals: next.deals });
  if (JSON.stringify(state) !== JSON.stringify(next.state)) save(rotationPath, next.state);
  return changed;
}
