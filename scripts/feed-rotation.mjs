import fs from 'node:fs';
import path from 'node:path';
import { syncFeaturedDealSnapshots } from '../scraper/native-weekly-utils.js';
import { firecrawlQuantity } from '../scraper/firecrawl-offer-type.js';
import { offerTerms } from './offer-terms.mjs';
import { offerStart } from './public-offer-window.mjs';
import { readDate, viennaDay as calendarDay } from '../scraper/editorial-priority.js';
import { viennaInstant } from '../scraper/explicit-offer-period.js';
import { isReviewExpirySource } from '../scraper/offer-period-fields.js';
import { dailyAvailabilityReason, featuredFreshness, rankDailyFeaturedDeals } from '../scraper/daily-featured-policy.js';

const viennaDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit',
});
const merchant = value => String(value || '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const slots = [9997, 9998, 9999]; // Stable merchant rotation slots in the v1 history.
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

// v1 clients sort "Recommended" by pinnedRank before their category/hot/new
// buckets. Never change those flags or a timestamp to manufacture visibility.
const hour = 3_600_000;
const money = String.raw`(\d{1,4}(?:[,.]\d{1,2})?)\s*(?:€|eur(?:o)?\b)`;
const pricePair = new RegExp(money + String.raw`\s+statt\s+` + money, 'iu');
const voucher = new RegExp(money + String.raw`\s*(?:(?:[\p{L}]+-)?rabatt\s+|gutschein\s+)?ab\s*` + money, 'iu');
const cents = v => Math.round(Number(v.replace(',', '.')) * 100);

function foodValue(d) {
  const title = String(d.title || '').normalize('NFKC').toLowerCase();
  const text = title + ' ' + String(d.description || '').toLowerCase();
  if (!title || /gewinnspiel|verlosung|ausverkauft|aktion beendet|nicht mehr gültig|nicht gratis|cashback|geburtstag|vollzahlend|jede[rs]? (?:zehnte|fünfte|\d+\.)|für kinder|kindergericht|zum abschluss|zum abschied/u.test(text)) return 0;
  // A named "1+1" category, a minimum-spend extra and a percentage
  // ceiling do not prove a two-for-one price or a fixed saving.
  const quantity = firecrawlQuantity(title);
  const hints = offerTerms(d);
  const terms = text.replace(/\b(?:ohne|kein\w*)\s+mindest(?:bestellwert|umsatz|konsumation)\b/gu, '');
  const minimum = /mindest(?:bestellwert|umsatz|konsumation)|\bab\s*\d+(?:[,.]\d+)?\s*(?:€|eur)/u.test(terms);
  if (quantity && (minimum || /zum halben preis|(?:zweite\w*|2\.) .{0,26}\d+\s*%/u.test(terms))) return 0;
  let value = 0;
  if (quantity === 'pair' && firecrawlQuantity(text) === 'pair') value = 62;
  else if (quantity === 'multiple' && hints.paid > 1) value = Math.floor(100 / (1 + hints.paid));
  else if (hints.appType === 'gratis' && !hints.withPurchase && !minimum
      && !/(?:gratis dazu|dazu .{0,30}gratis|zu eine[rm]|bei jeder bestellung|mit (?:einem? |einer )?(?:croissant|menü|pizza|bestellung)\b)/u.test(terms)
      && /\b(?:gratis|kostenlos\w*|kostenfrei\w*|geschenkt)\b/u.test(title)
      && !/(?:beim kauf|bei (?:einer )?(?:bestellung|mitbestellung)|(?:zu|mit) jede[rm]|mindestbestell|stempel|sammel|nach \d+ (?:besuch|bestellung|eink)|pflichtkauf|begleitung|kinderbuffet|gratis bei|gratis zum|kein garantierter warenbestand|eintritt|rutschfahrt|lieferung|versand|wlan|wifi|anmeldegebühr|zustellung)/u.test(terms)) value = 68;
  else if (!/(?:bis zu|maximal|up to|(?:auf|für|ab) (?:den |die |das |dem |jede[snmr]? )?(?:zweite|2\.)|zweite\w* .{0,14}\d+\s*%)/u.test(text)) {
    const prices = title.match(pricePair);
    const coupon = title.match(voucher);
    const percent = title.match(/(?<![\d.,])([1-9]\d?)\s*%\s*(?:rabatt|auf\b|weniger|günstiger|nachlass|ersparnis)/u);
    if (prices || coupon) {
      const [,left,right] = prices || coupon;
      const base = cents(right), saving = prices ? base - cents(left) : cents(left);
      if (base > 0 && saving > 0 && saving <= base) {
        const rate = Math.floor(100 * saving / base);
        value = rate + (rate >= 30 ? Math.min(8, Math.floor(saving / 100)) : 0);
      }
    } else if (percent) value = Number(percent[1]);
    if (value >= 30) value += 8;
    value = Math.min(value, 69);
  }
  if (hints.needsMember || hints.needsApp) value -= 8;
  if (/neukund|neuanmeldung|erstbestell|studierend|schüler/u.test(text)) value -= 15;
  return Math.max(0, value);
}

// Calendar offers last through their last Vienna day, including 23/25-hour
// DST days. Never turn fallback expires, validity checks or review TTLs into
// a countdown. A precise end can refine, but cannot create, a public end.
function hoursLeft(d, now) {
  const end = d.validOn || d.validUntil;
  if (!end || d.expiryEstimated || d.dateConfidence === 'low'
      || [d.expirySource, d.expiresSource, d.expiryKind, d.validity?.expirySource]
        .some(v => isReviewExpirySource(v) || /^(?:review|review[-_ ](?:timer|date|deadline)|check|ttl|estimated)$/i.test(v || ''))) return Infinity;
  const day = readDate(end);
  if (!day || (d.validUntil && readDate(d.validUntil) !== day)) return Infinity;
  if (end.includes('T')) return (Date.parse(end) - now) / hour;
  if (d.expires && ['time','minute','second'].includes(d.expiresPrecision)) {
    if (readDate(d.expires) !== day) return Infinity;
    return (Date.parse(d.expires) - now) / hour;
  }
  const tomorrow = new Date(Date.parse(day) + 24 * hour).toISOString().slice(0, 10);
  return (Date.parse(viennaInstant(tomorrow, '00:00')) - now) / hour;
}

function appRecommendation(raw, now, rotated) {
  if (!organicFood(raw) || raw.hidden || raw.approvalBlock || raw.status === 'rejected'
      || raw.queueValidationBlocked || raw.isProOnly || raw.proOnly || raw.requiresPro
      || raw.pipelineLifecycle?.manualDecision === 'rejected') return;
  const d = { ...raw, validFrom: offerStart(raw) };
  if ([raw.publishedAt,raw.pipelineLifecycle?.publishedAt].some(t => readDate(t) && Date.parse(t) > +now)) return;
  if ([d.validOn, d.validFrom, d.validUntil].some(v => v && !readDate(v))
      || (d.validOn && [d.validFrom, d.validUntil].some(v => v && readDate(v) !== readDate(d.validOn)))
      || dailyAvailabilityReason(d, now)) return;
  // Unstructured dates alone cannot establish that an offer is available.
  // Leave them in the usual feed without inferring a date or changing access.
  const text = [d.title, d.description, d.expiryDisplayText].filter(Boolean).join(' ');
  const dates = text.matchAll(/\b(ab|vom|am|bis|nur)\s+(?:zum\s+)?(\d{1,2})\.\s*(\d{1,2}\.|j[aä]n\p{L}*|feb\p{L}*|märz?|apr\p{L}*|mai|jun\p{L}*|jul\p{L}*|aug\p{L}*|sep\p{L}*|okt\p{L}*|nov\p{L}*|dez\p{L}*)\s*(20\d\d)?/giu);
  for (const [, cue, date, month, year] of dates) {
    const end = /^bis$/i.test(cue);
    if (!year) {
      if (!(d.validOn || (end ? d.validUntil : d.validFrom))) return;
      continue;
    }
    const names = ['jan','feb','mär','apr','mai','jun','jul','aug','sep','okt','nov','dez'];
    const m = parseInt(month, 10) || names.indexOf(month.slice(0,3).toLowerCase().replace('jän','jan')) + 1;
    const day = readDate([year, String(m).padStart(2,'0'), date.padStart(2,'0')].join('-'));
    const today = calendarDay(now);
    if (!day || (end ? day < today : day > today) || (/^(am|nur)$/i.test(cue) && day !== today)) return;
  }
  const strength = foodValue(d);
  if (!strength) return;
  const remaining = hoursLeft(d, now);
  if (remaining <= 0) return;
  // Only actual approvals / publication. Discovery, edits, checks and
  // refreshed feed timestamps are not evidence of a newly published deal.
  const {firstSeenAt} = featuredFreshness({ approvedAt: raw.approvedAt, pipelineLifecycle: raw.pipelineLifecycle }, now);
  const published = [firstSeenAt, raw.publishedAt].filter(v => readDate(v) && Date.parse(v) <= +now).map(Date.parse);
  const first = published.length ? Math.min(...published) : 0;
  const age = first ? (+now - first) / hour : Infinity;
  const recent = age <= 24 ? 16 : age <= 48 ? 12 : age <= 72 ? 8 : age <= 168 ? 4 : 0;
  const expiry = remaining <= 24 ? 22 : remaining <= 48 ? 14 : 0;
  // Cap the bonus for weak offers. Do not pin the long tail: leave it
  // to the client's existing popularity and local tie breakers.
  const score = strength + Math.min(strength < 20 ? 10 : 38, recent + expiry) + (rotated ? 4 : 0);
  if (score >= 25) return {id: raw.id, score, day: Math.floor(first / (24 * hour))};
}

// Keep the three-merchant rotation and its history as a preference signal.
// Installed clients read deals.json. Newer clients read its compact projection.
// Use the same reversible marker on both paths, never the source array order.
const appSlots = 32;
const automaticRank = d => Number.isInteger(d.pinnedRank) && d.pinnedRank >= 10000 - appSlots
  && d.pinnedRank <= 9999 && d.pinnedRank === d.feedRotationRank && !editedField(d, 'pinnedRank');

function appRanks(rows, now, picks, reserved, original) {
  const preferred = new Set(picks.map(p => p.id));
  const blockedBrands = new Set(reserved.map(d => merchant(d.brand)).filter(Boolean));
  const blockedPhotos = new Set(reserved.map(photoKey).filter(Boolean));
  const blockedIDs = new Set(reserved.map(d => d.dealId || d.id));
  const candidates = [];
  let lastOwnerRank = 0;
  const cleaned = rows.map(row => {
    if (automaticRank(row)) {
      row = { ...row };
      delete row.feedRotationRank;
      delete row.pinnedRank;
    }
    if (row.pinnedRank != null || editedField(row, 'pinnedRank')) {
      if (Number.isInteger(row.pinnedRank) && row.pinnedRank > 0 && row.pinnedRank <= 9999)
        lastOwnerRank = Math.max(lastOwnerRank, row.pinnedRank);
      return row;
    }
    if (!blockedIDs.has(row.id) && !blockedBrands.has(merchant(row.brand)) && !blockedPhotos.has(photoKey(row))) {
      const candidate = appRecommendation(row, now, preferred.has(row.id));
      if (candidate) candidates.push({ ...candidate, brand: merchant(row.brand), photo: photoKey(row) });
    }
    return row;
  });
  candidates.sort((a, b) => b.score - a.score || b.day - a.day || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // The strongest variant represents each merchant. Keep all other offers
  // available for the native order and avoid reusing one promotional photo.
  const top = [];
  for (const row of candidates) {
    if (top.length >= Math.min(appSlots, 9999 - lastOwnerRank)) break;
    if (blockedBrands.has(row.brand) || blockedPhotos.has(row.photo)) continue;
    top.push(row);
    if (row.brand) blockedBrands.add(row.brand);
    if (row.photo) blockedPhotos.add(row.photo);
  }
  const ranks = new Map(top.map(({id}, i) => [id, 10000 - top.length + i]));
  return cleaned.map((row, i) => {
    const rank = ranks.get(row.id);
    // The publisher can move redemption/distance fields after the ranks.
    // Preserve the original property order for byte-exact snapshot replay.
    return rank ? { ...original[i], ...row, pinnedRank: rank, feedRotationRank: rank } : row;
  });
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
  const owned = automaticRank;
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
  return { deals: appRanks(result, now, picks, reserved, deals), state: { version: 1, day, picks, recent } };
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
  // A state-only update cannot be verified against a new feed snapshot.
  if (changed && JSON.stringify(state) !== JSON.stringify(next.state)) save(rotationPath, next.state);
  return changed;
}
