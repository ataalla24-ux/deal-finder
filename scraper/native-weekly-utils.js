import { dailyAvailabilityReason, rankDailyFeaturedDeals, rankWeeklyFeaturedDeals, weeklyRedeemableDays } from './daily-featured-policy.js';
import { isManualChristmasWeeklyPick } from './manual-weekly-event.js';
import { publicationTitleIssue } from './offer-title-utils.js';
import { featuredSelectionHistory, recentFeaturedDealIds, weeklyFeaturedSelectionHistory, recentWeeklyFeaturedDealIds } from './featured-selection-history.js';

import { FEATURED_SELECTION_POLICY_VERSION, rotationCandidatePool } from './featured-rotation-policy.js';

const VIENNA_DAY_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Vienna',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function cleanText(value) {
  return String(value ?? '').trim();
}

function normalizeText(value) {
  return cleanText(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function splitWords(value) {
  return normalizeText(value).split(/[^a-z0-9]+/).filter(Boolean);
}

function hasToken(value, tokens = [], prefixes = []) {
  const words = splitWords(value);
  return words.some((word) => tokens.includes(word) || prefixes.some((prefix) => word.startsWith(prefix)));
}

function containsAny(value, tokens = []) {
  const text = normalizeText(value);
  return tokens.some((token) => text.includes(normalizeText(token)));
}

function signalText(deal = {}) {
  return normalizeText([
    deal.brand,
    deal.title,
    deal.description,
    deal.category,
    deal.source,
    deal.placeText,
  ].filter(Boolean).join(' '));
}

function isChurchOrReligiousDeal(deal = {}) {
  const category = normalizeText(deal.category);
  const source = signalText(deal);
  return ['gottesdienste', 'kirche', 'gemeinde'].includes(category)
    || containsAny(source, ['gottesdienst', 'messe', 'kirche', 'freikirche', 'christlich', 'hillsong', 'icf', 'jesuszentrum', 'cig', 'gemeinde']);
}

function hasCoffeeSignal(value) {
  return hasToken(value, ['kaffee', 'coffee', 'espresso', 'latte', 'matcha', 'cafe', 'mccafe']);
}

function hasFoodSignal(value) {
  return hasToken(
    value,
    [
      'essen', 'food', 'restaurant', 'wolt', 'foodora', 'doner', 'doener', 'kebab',
      'falafel', 'bowl', 'sushi', 'ramen', 'schnitzel', 'sandwich', 'brunch', 'snack',
      'croissant', 'cheesecake', 'dessert', 'eis', 'cola', 'drink', 'drinks', 'getraenk',
    ],
    ['pizza', 'burger', 'eissalon', 'schoko', 'erdbeer', 'pancake', 'waffel', 'kuchen', 'torte'],
  );
}

function isFoodOrDrinkDeal(deal = {}) {
  if (isChurchOrReligiousDeal(deal)) return false;
  const category = normalizeText(deal.category);
  const source = signalText(deal);
  return category === 'essen'
    || category === 'kaffee'
    || hasFoodSignal(source)
    || hasCoffeeSignal(source);
}

function isFreeDeal(deal = {}) {
  return normalizeText(deal.type) === 'gratis' || /gratis/i.test(cleanText(deal.title));
}

function dailyDealPercent(deal = {}) {
  const match = signalText(deal).match(/\b([1-9][0-9])\s*%/);
  return match ? Number(match[1]) : 0;
}

function isStrongDailyDiscount(deal = {}) {
  const source = signalText(deal);
  const type = normalizeText(deal.type);
  return dailyDealPercent(deal) >= 40
    || containsAny(source, ['1+1', '2+1', '2 fur 1', '2 fuer 1', 'buy one get one', 'bogo', 'halber preis', '50 prozent', '60 prozent', '70 prozent'])
    || (type === 'rabatt' && containsAny(source, ['stark', 'mega', 'top', 'deal des tages', 'wochenangebot', 'nur heute', 'kostenlos testen']));
}

function voteCount(deal = {}) {
  const value = Number(deal.votes ?? deal.voteCount ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function dailyDealScore(deal = {}) {
  let score = 0;
  if (isFoodOrDrinkDeal(deal)) score += 120;
  if (isStrongDailyDiscount(deal)) score += 90 + dailyDealPercent(deal);
  if (deal.hot) score += 25;
  if (deal.isNew) score += 8;
  if (isFreeDeal(deal)) score += 18;
  score += Math.min(25, voteCount(deal));
  return score;
}

function getViennaDateParts(input = Date.now()) {
  const date = input instanceof Date ? input : new Date(input || Date.now());
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const parts = VIENNA_DAY_FORMATTER.formatToParts(date);
  const partMap = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const year = Number(partMap.year || 0);
  const month = Number(partMap.month || 0);
  const day = Number(partMap.day || 0);
  return year && month && day ? { year, month, day } : null;
}

function getViennaDayOfMonth(input = Date.now()) {
  return getViennaDateParts(input)?.day || 1;
}

function getViennaWeekKey(input = Date.now()) {
  const date = input instanceof Date ? input : new Date(input || Date.now());
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Vienna',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).formatToParts(date);
  const partMap = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const year = Number(partMap.year || 0);
  const month = Number(partMap.month || 0);
  const day = Number(partMap.day || 0);
  const weekdayOffset = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[String(partMap.weekday || '')];
  if (!year || !month || !day || typeof weekdayOffset !== 'number') return '';
  const monday = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  monday.setUTCDate(monday.getUTCDate() - weekdayOffset);
  return `${monday.getUTCFullYear()}-${String(monday.getUTCMonth() + 1).padStart(2, '0')}-${String(monday.getUTCDate()).padStart(2, '0')}`;
}

function getViennaWeekOfYear(input = Date.now()) {
  const parts = getViennaDateParts(input);
  if (!parts) return 1;
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
}

function selectNativeDailyDeal(deals = [], now = new Date()) {
  const candidates = deals
    .filter((deal) => !publicationTitleIssue(deal))
    .filter((deal) => !isChurchOrReligiousDeal(deal) && (isFoodOrDrinkDeal(deal) || isStrongDailyDiscount(deal)))
    .map((deal) => ({ deal, score: dailyDealScore(deal) }))
    .sort((left, right) => right.score - left.score || cleanText(left.deal.id).localeCompare(cleanText(right.deal.id)));
  if (!candidates.length) return null;
  const rotationCount = Math.min(candidates.length, 7);
  return candidates[getViennaDayOfMonth(now) % rotationCount]?.deal || null;
}

function weeklySource(deals = [], excludedId = '') {
  deals = deals.filter((deal) => !publicationTitleIssue(deal));
  const featured = deals.filter((deal) => (deal.hot || isFreeDeal(deal)) && isFoodOrDrinkDeal(deal));
  const fallback = deals.filter(isFoodOrDrinkDeal);
  const base = featured.length ? featured : fallback;
  const source = base.filter((deal) => cleanText(deal.id) !== excludedId);
  return source.length ? source : base;
}

const FEATURED_DEAL_FIELDS = [
  'brand',
  'title',
  'description',
  'url',
  'type',
  'category',
  'distance',
  'logo',
  'logoUrl',
];

function featuredIdentityKey(deal = {}) {
  const brand = normalizeText(deal.brand);
  const title = normalizeText(deal.title);
  return brand && title ? `${brand}|${title}` : '';
}

function featuredFallbackDeal(deals, kind, now, dailyDeal = null, previous = {}, otherPick = {}) {
  const recentDealIds = new Set([
    ...recentFeaturedDealIds(kind === 'daily' ? previous : otherPick, VIENNA_DAY_FORMATTER.format(now)),
    ...recentWeeklyFeaturedDealIds(kind === 'weekly' ? previous : otherPick, getViennaWeekKey(now)),
  ]);
  let ranked = kind === 'daily'
    ? rankDailyFeaturedDeals(deals.filter(isFoodOrDrinkDeal), now, { recentDealIds })
    : rankWeeklyFeaturedDeals(deals, now, { recentDealIds, excludedIds: new Set(dailyDeal?.id ? [dailyDeal.id] : []) });
  if (kind === 'daily' && otherPick?.week === getViennaWeekKey(now)
    && ranked.some(({ deal }) => deal.id !== otherPick.dealId)) ranked = ranked.filter(({ deal }) => deal.id !== otherPick.dealId);
  return rotationCandidatePool(ranked, { recentDealIds, previousId: previous?.dealId,
    previousPicks: [previous, otherPick, dailyDeal].filter(Boolean), deals, now })[0]?.deal || null;
}

function syncFeaturedDealReference(deals = [], pick = {}, options = {}) {
  const kind = options.kind === 'weekly' ? 'weekly' : 'daily';
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const period = kind === 'weekly' ? pick?.week : pick?.date;
  const currentPeriod = kind === 'weekly' ? getViennaWeekKey(now) : VIENNA_DAY_FORMATTER.format(now);
  const periodDate = typeof period === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(period)
    ? new Date(`${period}T00:00:00Z`) : null;
  const elapsedPeriod = periodDate && Number.isFinite(+periodDate)
    && periodDate.toISOString().slice(0, 10) === period
    && (kind !== 'weekly' || periodDate.getUTCDay() === 1) && period < currentPeriod;
  // Old records may remain for manual review; never promote them as the
  // replacement when a moderator removes the current featured deal.
  deals = deals.filter((deal) => {
    if (publicationTitleIssue(deal)) return false;
    if (kind === 'daily') return !dailyAvailabilityReason(deal, now);
    return ((isFoodOrDrinkDeal(deal) && weeklyRedeemableDays(deal, now).length > 0)
      || (kind === 'weekly' && isManualChristmasWeeklyPick(pick, deal, now)))
      && ((pick?.manualPick && !elapsedPeriod) || deal.id !== options.dailyDeal?.id);
  });
  const targetId = cleanText(pick?.dealId || pick?.id);
  let target = elapsedPeriod ? null : deals.find((deal) => cleanText(deal.id) === targetId) || null;
  let reason = target ? 'current_id' : '';

  if (!target && !elapsedPeriod && (pick?.manualPick || pick?.selectionPolicyVersion !== FEATURED_SELECTION_POLICY_VERSION)
    && pick?.selectionReason !== 'automatic-openai-selection') {
    const identityKey = featuredIdentityKey(pick);
    const identityMatches = identityKey
      ? deals.filter((deal) => featuredIdentityKey(deal) === identityKey)
      : [];
    if (identityMatches.length === 1) {
      [target] = identityMatches;
      reason = 'semantic_relink';
    }
  }

  if (!target) {
    target = featuredFallbackDeal(deals, kind, now, options.dailyDeal, pick, options.otherPick);
    reason = target ? 'automatic_fallback' : 'no_live_candidate';
  }
  if (!target && kind === 'daily' && (targetId || pick?.selectionReason !== 'no-verified-daily-deal')) {
    const date = VIENNA_DAY_FORMATTER.format(now);
    const payload = { date, dealId: '', manualPick: false, selectionReason: 'no-verified-daily-deal',
      selectionHistory: featuredSelectionHistory(pick, {}, date) };
    return { changed: true, payload, report: { kind, reason, previousId: targetId, targetId: '' } };
  }
  if (!target && kind === 'weekly' && (targetId || pick?.selectionReason !== 'no-verified-weekly-deal')) {
    const week = getViennaWeekKey(now);
    const payload = { week, dealId: '', manualPick: false, selectionReason: 'no-verified-weekly-deal',
      selectionHistory: weeklyFeaturedSelectionHistory(pick, {}, week) };
    return { changed: true, payload, report: { kind, reason, previousId: targetId, targetId: '' } };
  }
  if (!target) return { changed: false, payload: pick, report: { kind, reason, targetId } };

  const payload = {
    ...pick,
    dealId: cleanText(target.id),
  };
  for (const field of FEATURED_DEAL_FIELDS) {
    const fallback = field === 'category'
      ? 'wien'
      : (field === 'distance' ? 'Wien' : (field === 'logo' ? (kind === 'weekly' ? '🔥' : '🎯') : ''));
    payload[field] = target[field] ?? fallback;
  }
  if (reason === 'automatic_fallback') {
    payload.manualPick = false;
    delete payload.manualEventPick;
    payload.selectionReason = 'automatic-rotation-fallback';
    payload.selectionPolicyVersion = FEATURED_SELECTION_POLICY_VERSION;
    if (kind === 'daily') {
      payload.date = VIENNA_DAY_FORMATTER.format(now);
      payload.pickedAt = now.toISOString();
      payload.selectionHistory = featuredSelectionHistory(pick, payload, payload.date);
    } else {
      payload.week = getViennaWeekKey(now);
      payload.pickedAt = now.toISOString();
      payload.eligibility = { eligible: true, reason: 'weekly_verified_value' };
      payload.selectionHistory = weeklyFeaturedSelectionHistory(pick, payload, payload.week);
    }
  }

  const changed = JSON.stringify(payload) !== JSON.stringify(pick);
  return {
    changed,
    payload,
    report: {
      kind,
      reason,
      previousId: targetId,
      targetId: cleanText(target.id),
    },
  };
}

function syncFeaturedDealSnapshots(bundle, dailyPick = {}, weeklyPick = {}, options = {}) {
  const deals = dealArrayFromBundle(bundle) || [];
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const daily = syncFeaturedDealReference(deals, dailyPick, { kind: 'daily', now, otherPick: weeklyPick });
  const dailyDeal = daily.payload?.date === VIENNA_DAY_FORMATTER.format(now)
    ? deals.find((deal) => cleanText(deal.id) === cleanText(daily.payload?.dealId)) || null : null;
  const weekly = syncFeaturedDealReference(deals, weeklyPick, { kind: 'weekly', now, dailyDeal, otherPick: daily.payload });
  return {
    changed: daily.changed || weekly.changed,
    daily,
    weekly,
  };
}

function dealArrayFromBundle(bundle) {
  if (Array.isArray(bundle)) return bundle;
  if (Array.isArray(bundle?.deals)) return bundle.deals;
  return null;
}

function withDeals(bundle, deals) {
  if (Array.isArray(bundle)) return deals;
  return {
    ...bundle,
    deals,
    totalDeals: deals.length,
  };
}

function alignNativeWeeklyDealRotation(bundle, weeklyPick = {}, options = {}) {
  const deals = dealArrayFromBundle(bundle);
  const targetId = cleanText(weeklyPick?.dealId || weeklyPick?.id || options.dealId || '');
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  if (!deals || !targetId) return { changed: false, bundle, report: { reason: 'missing_deals_or_target' } };
  if (cleanText(weeklyPick?.week) && cleanText(weeklyPick.week) !== getViennaWeekKey(now)) {
    return { changed: false, bundle, report: { reason: 'weekly_pick_not_current' } };
  }

  const target = deals.find((deal) => cleanText(deal.id) === targetId);
  if (!target) return { changed: false, bundle, report: { reason: 'target_not_live', targetId } };
  const titleIssue = publicationTitleIssue(target);
  if (titleIssue) return { changed: false, bundle, report: { reason: titleIssue, targetId } };
  const manualEvent = isManualChristmasWeeklyPick(weeklyPick, target, now);
  // The new clients read the explicit featured ID. Preserve the food order used
  // by older clients instead of inserting an event into their weekly rotation.
  if (manualEvent) return { changed: false, bundle, report: { reason: 'manual_event_explicit_reference', targetId } };
  if (!isFoodOrDrinkDeal(target)) return { changed: false, bundle, report: { reason: 'target_not_food_or_drink', targetId } };

  const daily = selectNativeDailyDeal(deals, now);
  const excludedId = cleanText(daily?.id || '');
  const source = weeklySource(deals, excludedId);
  const week = getViennaWeekOfYear(now);
  const targetIndex = source.length ? week % source.length : 0;
  const currentIndex = source.findIndex((deal) => cleanText(deal.id) === targetId);

  if (currentIndex === targetIndex) {
    return {
      changed: false,
      bundle,
      report: { reason: 'already_aligned', targetId, currentIndex, targetIndex, sourceCount: source.length, week, excludedId },
    };
  }

  const withoutTarget = deals.filter((deal) => cleanText(deal.id) !== targetId);
  const sourceWithoutTarget = weeklySource(withoutTarget, excludedId);
  const beforeDeal = sourceWithoutTarget[targetIndex] || null;
  let insertAt = withoutTarget.length;
  if (beforeDeal) {
    insertAt = withoutTarget.findIndex((deal) => cleanText(deal.id) === cleanText(beforeDeal.id));
  } else if (sourceWithoutTarget.length) {
    const last = sourceWithoutTarget[sourceWithoutTarget.length - 1];
    const lastIndex = withoutTarget.findIndex((deal) => cleanText(deal.id) === cleanText(last.id));
    insertAt = lastIndex >= 0 ? lastIndex + 1 : withoutTarget.length;
  }
  if (insertAt < 0) insertAt = withoutTarget.length;

  const nextDeals = [...withoutTarget];
  nextDeals.splice(insertAt, 0, target);
  const nextBundle = withDeals(bundle, nextDeals);
  const nextSource = weeklySource(nextDeals, excludedId);
  const nextIndex = nextSource.findIndex((deal) => cleanText(deal.id) === targetId);

  return {
    changed: true,
    bundle: nextBundle,
    report: {
      reason: 'aligned',
      targetId,
      previousIndex: currentIndex,
      targetIndex,
      nextIndex,
      sourceCount: nextSource.length,
      week,
      excludedId,
    },
  };
}

export {
  alignNativeWeeklyDealRotation,
  getViennaWeekKey,
  getViennaWeekOfYear,
  isFoodOrDrinkDeal,
  selectNativeDailyDeal,
  syncFeaturedDealReference,
  syncFeaturedDealSnapshots,
  weeklySource,
};
