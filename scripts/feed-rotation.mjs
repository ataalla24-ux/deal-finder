import fs from 'node:fs';
import path from 'node:path';
import { syncFeaturedDealSnapshots } from '../scraper/native-weekly-utils.js';
import { featuredFreshness, rankDailyFeaturedDeals } from '../scraper/daily-featured-policy.js';

const viennaDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit',
});
const merchant = value => String(value || '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const slots = [9997, 9998, 9999]; // Last supported editorial ranks, behind explicit owner placements.
export const rotationPath = 'reviews/feed-rotation.json';
const DAY = 86400000;

// The broad discovery scorer also finds hotel stays mentioning restaurant credit.
// Editorial food positions require the offer itself to be food or drink.
const foodCategories = new Set(['essen', 'kaffee', 'trinken', 'getranke', 'getraenke', 'bars', 'food', 'drinks']);
const organicFood = d => foodCategories.has(merchant(d.category))
  && !d.flight && !d.sponsored && !d.isSponsored && !d.isAd && !d.isBusiness
  && !d.campaignId && !d.isBusinessAdvertisement && d.source !== 'Business-Anzeige'
  && !String(d.id).startsWith('merchant-');
const editedField = (d, key) => d.liveEditedFields?.includes(key) || d.slackEditedFields?.includes(key);

// Mobile clients rank hot above popularity even after an offer has left the
// three editorial positions. Retire only old, open-ended automatic boosts.
function retireOldBoost(deal, now) {
  if (deal.hot !== true || !organicFood(deal) || deal.pinnedRank > 0
      || editedField(deal, 'hot') || editedField(deal, 'pinnedRank')
      || deal.expires || deal.validUntil || deal.validOn || deal.validity?.expiryDate) return deal;
  const { firstSeenAt } = featuredFreshness(deal, now);
  return firstSeenAt && +now - Date.parse(firstSeenAt) > 30 * DAY ? { ...deal, hot: false } : deal;
}

// Approved photos may have different deal-specific prefixes but identical content.
function photoKey(deal) {
  const url = String(deal.photoUrl || '').trim();
  return url.match(/-([a-f0-9]{64})[.](?:jpe?g|png|webp)(?:[?#]|$)/i)?.[1]?.toLowerCase() || url;
}

// Compare Vienna calendar dates, never the number of hours since midnight.
// Use the original first appearance returned by the existing featured policy.
// An updated description, new image or repeated approval cannot reset its age.
function recommendation(row, day, history) {
  const { deal, firstSeenAt } = row;
  const brand = merchant(deal.brand);
  const ageInDays = date => date ? (Date.parse(day) - Date.parse(date)) / DAY : Number.MAX_SAFE_INTEGER;
  const age = firstSeenAt ? ageInDays(viennaDay.format(new Date(firstSeenAt))) : Infinity;
  const previous = history.filter(p => p.merchant === brand);
  const seen = history.some(p => p.id === deal.id);
  const shown = ageInDays(previous.at(-1)?.day);
  // A genuinely new offer may beat yesterday's promotion at the same shop.
  // Swapping among old flavours at that shop is not a new offer.
  const repeated = shown === 1 && (seen || age > 0);
  const streak = repeated && previous.some(p => ageInDays(p.day) === 2);
  const lastLeader = history.findLast(p => p.first);
  const leadYesterday = repeated && lastLeader?.merchant === brand && ageInDays(lastLeader.day) === 1;
  const terms = [deal.title, deal.description, deal.redemptionConditions].join(' ')
    .normalize('NFKD').replace(/\p{M}/gu, '');
  // A free child meal with a required purchase is not a generally free meal.
  const limited = /\b(?:mitbestellung|kinderspeise|kindermenu|kids.?meal|bei bestellung (?:einer|eines)|with purchase)\b/iu.test(terms);
  const value = limited ? Math.min(row.value, 12) : row.value;
  const fresh = age < 7;
  // Within the fresh pool, reward recent arrivals and concrete savings.
  // Older standbys rotate instead of letting an evergreen 1+1 dominate.
  const bonus = fresh ? Math.max(0, 24 - 5 * age) : Math.max(0, 30 - age);
  const endsToday = (deal.validOn || deal.validUntil) === day;
  const score = value + bonus + (endsToday ? 6 : 0);
  return { deal, brand, fresh, leadYesterday, repeated, streak, score,
    seen, shown, age };
}

function compareRecommendations(a, b, firstSlot) {
  return Number(b.fresh) - Number(a.fresh)
    || (firstSlot ? Number(a.leadYesterday) - Number(b.leadYesterday) : 0)
    || Number(a.repeated) - Number(b.repeated)
    || Number(a.streak) - Number(b.streak)
    || (!a.fresh ? Number(a.shown <= 2) - Number(b.shown <= 2) : 0)
    || b.score - a.score
    || Number(a.seen) - Number(b.seen)
    || b.shown - a.shown
    || a.age - b.age;
}

export function rotateRecommendations(deals, state, featured, now) {
  const day = viennaDay.format(now);
  if (state.version !== 1 || !Array.isArray(state.picks) || !Array.isArray(state.recent)
      || state.day > day || state.picks.some(p => !p.id || !slots.includes(p.rank))) {
    throw Error('Invalid or newer recommendation state');
  }
  // The reversible marker travels with a quarantined/restored deal. An explicit
  // owner edit always takes precedence, even one assigning the same rank.
  const edited = d => editedField(d, 'pinnedRank');
  const owned = d => slots.includes(d.pinnedRank) && d.feedRotationRank === d.pinnedRank && !edited(d);
  const manual = deals.filter(d => d.pinnedRank > 0 && !owned(d));
  const excluded = new Set([...featured.map(f => f.dealId), ...manual.map(d => d.id)]);
  // A replaced weekly pick must not immediately pop up again in a normal
  // recommendation under a different coupon ID from that merchant.
  for (const pick of featured) {
    if (pick.week && Array.isArray(pick.selectionHistory)) {
      for (const row of pick.selectionHistory) if (row.week === pick.week) excluded.add(row.dealId);
    }
  }
  const reserved = [...featured, ...deals.filter(d => excluded.has(d.id))];
  const used = new Set(reserved.map(d => merchant(d.brand)));
  const photos = new Set(reserved.map(photoKey).filter(Boolean));
  const availableSlots = slots.filter(rank => !manual.some(d => d.pinnedRank === rank));
  const eligible = deals.filter(d => d.id && merchant(d.brand) && !excluded.has(d.id)
    && !used.has(merchant(d.brand)) && !d.expiryEstimated && !d.queueValidationBlocked
    && !edited(d) && !d.isProOnly && !d.proOnly && !d.requiresPro
    && organicFood(d));
  const recent = state.recent.filter(row => Date.parse(day) - Date.parse(row.day) <= 7 * DAY);
  // Today's picks are for tomorrow's rotation. Penalizing them now would
  // make identical publication runs continually displace each other.
  const history = recent.filter(row => row.day < day);
  const candidates = rankDailyFeaturedDeals(eligible, now, { includeFixedPrices: true })
    .map(row => recommendation(row, day, history));
  const current = new Map((state.day === day ? state.picks : []).map(p => [p.id, p.rank]));
  const picks = [];
  for (const rank of availableSlots) {
    // Keep an equally good incumbent in its slot. A better new approval
    // can enter immediately without waiting for tomorrow's midnight run.
    const tie = id => {
      const prior = current.get(id);
      if (prior === rank) return 0;
      if (prior === undefined) return 2;
      return prior < rank ? 1 : 3;
    };
    const best = candidates.filter(c => !used.has(c.brand) && !photos.has(photoKey(c.deal))).sort((a, b) =>
      compareRecommendations(a, b, picks.length === 0)
      || tie(a.deal.id) - tie(b.deal.id)
      || a.deal.id.localeCompare(b.deal.id))[0];
    if (!best) break;
    used.add(best.brand);
    if (photoKey(best.deal)) photos.add(photoKey(best.deal));
    picks.push({ id: best.deal.id, merchant: best.brand, rank });
  }
  // When the only fresh merchant already led yesterday, keep that offer
  // near the top while giving the next pick a turn. Never lose a fresh slot.
  if (picks.length > 1 && candidates.some(c => c.deal.id === picks[0].id && c.leadYesterday)) {
    [picks[0], picks[1]] = [{ ...picks[1], rank: picks[0].rank }, { ...picks[0], rank: picks[1].rank }];
  }
  const ranks = new Map(picks.map(p => [p.id, p.rank]));
  const result = deals.map(deal => {
    const rank = ranks.get(deal.id);
    if (rank) return { ...deal, pinnedRank: rank, feedRotationRank: rank };
    if (!Object.hasOwn(deal, 'feedRotationRank')) return retireOldBoost(deal, now);
    const next = { ...deal };
    delete next.feedRotationRank;
    if (owned(deal)) delete next.pinnedRank;
    return retireOldBoost(next, now);
  });
  for (const { id, merchant, rank } of picks) {
    const first = rank === picks[0].rank;
    const i = recent.findIndex(row => row.day === day && row.id === id);
    if (i < 0) recent.push({ day, id, merchant, first });
    else if (first && !recent[i].first) recent[i] = { ...recent[i], first: true };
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
