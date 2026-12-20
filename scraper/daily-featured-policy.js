import { discoveryRejection, foodDiscoveryPriority, isVorteilsclubDeal, VORTEILSCLUB_REJECTION } from './deal-discovery-policy.js';
import { matchingScheduledOffer } from './explicit-offer-period.js';
import { publicationTitleIssue } from './offer-title-utils.js';

const text = value => String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').toLowerCase();
const clock = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const weekdays = ['so|sonntag', 'mo|montag', 'di|dienstag', 'mi|mittwoch', 'do|donnerstag', 'fr|freitag', 'sa|samstag'];
const weekdayIndex = word => weekdays.findIndex(day => day.split('|').includes(word));
const dayNames = weekdays.join('|');
const weekdayRange = new RegExp(`\\b(${dayNames})(?:s)?\\.?\\s*(?:[-\u2013\u2014]|bis)\\s*(${dayNames})(?:s)?\\b`, 'g');
const weekdayWord = /\b(sonntag|montag|dienstag|mittwoch|donnerstag|freitag|samstag)s?\b/g;
const time = '(\\d{1,2})(?:[:.](\\d{2}))?';
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const boundedPeriods = new Set(['end', 'range', 'single', 'single_date', 'date', 'fixed']);
const cents = value => Math.round(Number(value.replace(',', '.')) * 100);
const money = '(\\d{1,4}(?:[,.]\\d{1,2})?)\\s*(?:\u20ac|eur\\b)';
const privateOffer = /\b(?:personalisier\w*|personlich\w*|privat\w*|personalised|personalized|invite.only|nur fur ausgewahlte (?:konten|kunden|nutzer))\b/;
const DAY = 86400000;

function originalTimestamp(value, now) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const source = value.trim();
  // Date-only and explicitly zoned timestamps are independent of the runner's timezone.
  const isoDay = source.match(/^(\d{4}-\d{2}-\d{2})(?:$|T)/i)?.[1];
  if (isoDay && (!Number.isFinite(Date.parse(`${isoDay}T00:00:00Z`))
    || new Date(`${isoDay}T00:00:00Z`).toISOString().slice(0, 10) !== isoDay)) return null;
  if (!dayPattern.test(source) && !/(?:Z|[+-]\d{2}:?\d{2}|\bGMT|\bUTC)$/i.test(source)) return null;
  const parsed = Date.parse(source);
  return Number.isFinite(parsed) && parsed <= now ? parsed : null;
}

export function featuredFreshness(deal, now) {
  const current = +now;
  if (!Number.isFinite(current)) throw new Error('Invalid featured freshness clock');
  const lifecycle = deal.pipelineLifecycle || {};
  const valid = values => values.map(value => originalTimestamp(value, current)).filter(value => value !== null);
  // Approval/publication describes when this offer first reached the app. A later
  // approval or repair must not rejuvenate an already published offer.
  const appTimes = valid([deal.approvedAt,
    lifecycle.manualDecision === 'approved' ? lifecycle.manualDecisionAt : undefined,
    lifecycle.publishedAt]);
  const sourceTimes = appTimes.length ? [] : valid([deal.sourcePublishedAt, deal.pubDate, deal.createdAt, deal.discoveredAt]);
  const timestamps = appTimes.length ? appTimes : sourceTimes;
  if (!timestamps.length) return { freshnessTier: 2 };
  const firstSeen = Math.min(...timestamps);
  const age = current - firstSeen;
  return { freshnessTier: age <= 7 * DAY ? 0 : age <= 30 * DAY ? 1 : 2,
    firstSeenAt: new Date(firstSeen).toISOString() };
}

function compareFeaturedRows(a, b, { recentDealIds, currentId, weekly = false }) {
  return Number(recentDealIds.has(a.deal.id)) - Number(recentDealIds.has(b.deal.id))
    || a.freshnessTier - b.freshnessTier
    || b.value - a.value
    || (weekly ? b.days.length - a.days.length : 0)
    || (b.firstSeenAt || '').localeCompare(a.firstSeenAt || '')
    || Number(b.deal.id === currentId) - Number(a.deal.id === currentId)
    || a.deal.id.localeCompare(b.deal.id);
}

function viennaTime(now) {
  const p = Object.fromEntries(clock.formatToParts(now).map(part => [part.type, part.value]));
  const day = `${p.year}-${p.month}-${p.day}`;
  return { day, weekday: new Date(`${day}T12:00:00Z`).getUTCDay(), minute: Number(p.hour) * 60 + Number(p.minute) };
}

export function dailyAvailabilityReason(deal, now, { verified = false } = {}) {
  if (isVorteilsclubDeal(deal)) return VORTEILSCLUB_REJECTION;
  if (deal.hidden || ['expired', 'invalid', 'removed'].includes(deal.status) || ['expired', 'invalid'].includes(deal.validity?.status)) return 'removed_or_expired';
  const { day, weekday, minute } = viennaTime(now);
  const starts = [deal.validFrom, deal.validOn, deal.validity?.startDate].filter(Boolean);
  const ends = [deal.validUntil, deal.validOn, deal.expires, deal.validity?.expiryDate].filter(Boolean);
  const calendarDay = value => {
    if (!dayPattern.test(value) || !Number.isFinite(Date.parse(value))) return false;
    return new Date(value).toISOString().slice(0, 10) === value;
  };
  if (starts.some(value => calendarDay(value) ? value > day : Date.parse(value) > +now)) return 'not_started';
  if (ends.some(value => calendarDay(value) ? value < day : Date.parse(value) <= +now)) return 'expired';
  const schedule = matchingScheduledOffer(deal);
  if (deal.expirySource === 'approved-original-schedule' && !schedule) return 'unclear_schedule';
  if (schedule && !schedule.days.includes(day)) return 'wrong_weekday';
  if (verified && (deal.dateConfidence !== 'high' || (!schedule && !boundedPeriods.has(deal.expiryKind)) || ![deal.validUntil, deal.validOn].some(calendarDay)
    || [...starts, ...ends].some(value => !calendarDay(value) && (dayPattern.test(value) || !Number.isFinite(Date.parse(value)))))) return 'unverified_dates';
  if (verified && deal.validOn && [deal.validFrom, deal.validUntil].some(value => value && value !== deal.validOn)) return 'conflicting_dates';
  const terms = text([deal.title, deal.description, deal.expiryDisplayText].filter(Boolean).join(' '));
  if (/\b(?:heute|today)\b/.test(terms) && /\b(?:nur heute|only today)\b/.test(terms)
    && deal.validOn !== day && !(deal.validFrom === day && deal.validUntil === day)) return 'unverified_today_only';
  if (verified && /(?:nicht bestatigt|nicht verifizierbar|nicht mehr einlosbar|bereits abgelaufen|vollstandig ausverkauft|bereits ausverkauft)/.test(terms)) return 'unverified_availability';

  const rangeDays = [...terms.matchAll(weekdayRange)].map(([, start, end]) => {
    const first = weekdayIndex(start), last = weekdayIndex(end);
    return (weekday - first + 7) % 7 <= (last - first + 7) % 7;
  });
  const singleDays = [...terms.replace(weekdayRange, ' ').matchAll(weekdayWord)].map(([, name]) => weekdayIndex(name));
  if ((rangeDays.length && !rangeDays.every(Boolean)) || (singleDays.length && !singleDays.includes(weekday))
    || (/\bwerktags\b/.test(terms) && [0, 6].includes(weekday))
    || (/\b(?:am wochenende|samstags? und sonntags?)\b/.test(terms) && ![0, 6].includes(weekday))) return 'wrong_weekday';
  if (/\b(?:ausser|nicht (?:am|an)|ausgenommen)\s+(?:sonntag|montag|dienstag|mittwoch|donnerstag|freitag|samstag|feiertag)/.test(terms)) return 'unclear_schedule';
  const lastTimes = [...terms.matchAll(new RegExp(`(?:\\b(?:bis(?: spatestens)?|vor)|[-\u2013\u2014])\\s*(?:${time}\\s*uhr\\b|(\\d{1,2}):([0-5]\\d)\\b)`, 'g'))]
    .map(([, hour, min, clockHour, clockMin]) => [Number(hour ?? clockHour), Number(min ?? clockMin ?? 0)])
    .filter(([hour, min]) => hour <= 24 && min < 60 && (hour < 24 || min === 0))
    .map(([hour, min]) => hour * 60 + min);
  if (lastTimes.some(end => end <= minute)) return 'ended_today';
  if (verified && /\bhappy hour\b/.test(terms) && !lastTimes.length) return 'unclear_schedule';
  if (schedule?.startTime) {
    const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
    if (minute >= minutes(schedule.endTime)) return 'ended_today';
    if (minute < minutes(schedule.startTime)) return 'later_today';
  }
  return '';
}

export function dailyFeaturedValue(deal, { includeFixedPrices = false } = {}) {
  // Both rankings and the automatic fallback must use a publishable live title.
  // Keep the separate availability checks purely about dates and restrictions.
  if (publicationTitleIssue(deal)) return 0;
  const title = text(deal.title);
  const terms = [title, text(deal.description)].join(' ');
  if (!deal.id || !title || deal.campaignId || deal.isBusinessAdvertisement || deal.pipelineLifecycle?.manualDecision === 'rejected'
    || privateOffer.test(terms) || discoveryRejection(deal) || !foodDiscoveryPriority(deal)) return 0;

  const threshold = terms.match(new RegExp(`\\b(?:ab|mindestbestellwert(?: von)?)\\s*${money}`));
  const minimum = threshold ? cents(threshold[1]) : 0;
  const pricePair = title.match(new RegExp(`${money}\\s+statt\\s+${money}`))
    || terms.match(new RegExp(`${money}\\s+statt\\s+${money}`));
  const euroOff = terms.match(new RegExp(`${money}\\s+(?:rabatt|gunstiger|ersparnis)\\b`));
  const pair = title.match(/\b([123])\s*\+\s*1\b|\b([234])\s+(?:\w+\s+){0,4}zum preis von\s+([123])\b/);
  const guaranteedPercent = title.match(/\b(100|\d{1,2})(?:\s*[-\u2013\u2014]\s*(?:100|\d{1,2}))?\s*%\s*(?:rabatt|auf|gunstiger|weniger|ersparnis|sparen)\b/);
  const percentIsCeiling = /\b(?:bis zu|maximal|up to)\b/.test(title);
  let value = 0;
  if (pricePair && cents(pricePair[2]) > cents(pricePair[1])) {
    const savings = cents(pricePair[2]) - cents(pricePair[1]);
    value = 100 * savings / cents(pricePair[2]) + Math.min(24, savings / 50);
  } else if (pair && (!pair[3] || Number(pair[2]) === Number(pair[3]) + 1)) {
    value = 100 / (pair[1] ? Number(pair[1]) + 1 : Number(pair[2])) + 8;
    if (/gunstigere\w*|cheaper/.test(terms)) value -= 8;
  } else if (euroOff) {
    const savings = cents(euroOff[1]);
    if (minimum > 0 && savings > minimum) return 0;
    value = (minimum > 0 ? Math.min(70, 100 * savings / minimum) : 24) + Math.min(24, savings / 50);
  } else if (guaranteedPercent && !percentIsCeiling) {
    value = Number(guaranteedPercent[1]);
  } else if (percentIsCeiling && guaranteedPercent) {
    value = 10;
  } else if (/\b(?:gratis|kostenlos|free)\b/.test(title)) {
    const paidPrice = new RegExp(`\\b(?:fur|um|ab)\\s+${money}`).test(title);
    value = paidPrice || minimum > 0 || /\b(?:beim kauf|zu jeder|als zugabe|zu einer bestellung|zum hauptgericht)\b/.test(terms) ? 28
      : /\b(?:kaffee|latte|espresso|cappuccino|tee|getrank|getraenk)\b/.test(title) ? 57 : 82;
  }
  // Feed suggestions may also include a concrete menu price without a reference price.
  // The daily and weekly featured selections still require their existing saving signals.
  if (includeFixedPrices && !value && !minimum && !percentIsCeiling && !pricePair) {
    const fixed = title.match(new RegExp(`(?:fur|um)\\s+${money}`));
    if (fixed && cents(fixed[1]) > 0 && cents(fixed[1]) <= 1500) value = 15;
    // A verified pizza size upgrade is concrete, but does not establish a
    // monetary discount. Only the feed accepts it, like a fixed menu price.
    const upgrade = title.match(/\b(\d{2})\s*cm zum preis von (\d{2})\s*cm\b/);
    if (upgrade && /\bpizza\b/.test(title) && +upgrade[1] > +upgrade[2] && +upgrade[2] > 0) value = 15;
  }
  if (/\b(?:neukund\w*|erstbestell\w*|erste\w* bestellung)\b/.test(terms)) value -= 14;
  if (/\b(?:mitglied\w*|vorteilsclub|jo app|mit jo|bonuspunkt\w*|magenta.kund\w*|drei.kund\w*)\b/.test(terms)) value -= 9;
  if (/\b(?:app.coupon\w*|nur in der app|nur in .*app|uber foodora|uber wolt|uber lieferando)\b/.test(terms)) value -= 4;
  if (/\b(?:erst nach|am selben tag.*einkauf|einkauf ab)\b/.test(terms)) value -= 10;
  return Math.max(0, Math.round((value - Math.min(12, minimum / 250)) * 100) / 100);
}

export function rankDailyFeaturedDeals(deals, now, { recentDealIds = new Set(), currentId = '', includeFixedPrices = false } = {}) {
  return deals.flatMap(deal => {
    if (dailyAvailabilityReason(deal, now, { verified: true })) return [];
    const value = dailyFeaturedValue(deal, { includeFixedPrices });
    return value > 0 ? [{ deal, value, ...featuredFreshness(deal, now) }] : [];
  }).sort((a, b) => compareFeaturedRows(a, b, { recentDealIds, currentId }));
}

export function weeklyRedeemableDays(deal, now, { verified = false } = {}) {
  const { day, weekday } = viennaTime(now);
  const todayReason = dailyAvailabilityReason(deal, now, { verified });
  if (todayReason && !['wrong_weekday', 'ended_today', 'later_today'].includes(todayReason)) return [];
  const days = todayReason && todayReason !== 'later_today' ? [] : [day];
  const remaining = (7 - weekday) % 7;
  for (let offset = 1; offset <= remaining; offset++) {
    const midnightUtc = Date.parse(day) + offset * 86400000;
    // The offset at UTC midnight is also the offset at local midnight in Vienna.
    const localStart = new Date(midnightUtc - viennaTime(new Date(midnightUtc)).minute * 60000);
    const reason = dailyAvailabilityReason(deal, localStart, { verified });
    if (!reason || reason === 'later_today') days.push(viennaTime(localStart).day);
  }
  return days;
}

export function rankWeeklyFeaturedDeals(deals, now, { excludedIds = new Set(), recentDealIds = new Set(), currentId = '' } = {}) {
  return deals.flatMap(deal => {
    if (excludedIds.has(deal.id)) return [];
    const value = dailyFeaturedValue(deal);
    const days = value > 0 ? weeklyRedeemableDays(deal, now, { verified: true }) : [];
    return days.length ? [{ deal, value, days, ...featuredFreshness(deal, now) }] : [];
  }).sort((a, b) => compareFeaturedRows(a, b, { recentDealIds, currentId, weekly: true }));
}
