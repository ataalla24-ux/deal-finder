import { viennaClock } from './daily-push-policy.js';

const HOUR = 3600000;
const BREAKFAST = 8 * 60 + 30;
const LUNCH = 10 * 60 + 30;
const DINNER = 16 * 60 + 30;
export const PRO_MORNING = 9 * 60;
export const RECAP = 18 * 60;

// Only clients explicitly advertising the additional delivery windows use
// these slots. The windows are half-open in Vienna time even across DST.
export function timedWindow(now) {
  const { day, hour } = viennaClock(now);
  const minute = hour * 60 + new Date(now).getUTCMinutes();
  const sunday = new Date(day).getUTCDay() === 0;
  let start;
  if (minute >= BREAKFAST && minute < PRO_MORNING) start = BREAKFAST;
  else if (hour === 9) start = PRO_MORNING;
  else if (minute >= LUNCH && minute < LUNCH + 60) start = LUNCH;
  else if (minute >= DINNER && minute < RECAP) start = DINNER;
  else if (sunday && hour === 18) start = RECAP;
  else return null;
  // Only pagination resets on the next quarter-hour tick. This lets a
  // corrected feed or new registration qualify within the same window.
  // Keep the provider expiry and durable per-device claims independent.
  const bucket = Math.floor(now / 900000);
  const expires = (Math.floor(now / HOUR) + 1) * HOUR - (hour === 11 ? 1800000 : 0);
  return { start, day, sunday, bucket, expires };
}

// In "17–21 Uhr" the trailing unit applies to both endpoints. Expand
// only clock ranges, leaving plain dates, prices and percentages alone.
function timeContext(deal) {
  return [deal.title, deal.description, deal.redemptionConditions, deal.expiryDisplayText].join(' ')
    .replace(/\b(\d{1,2})(?:[.:](\d{2}))?\s*(?:uhr|h)?\s*(?:[-–—]|bis|to)\s*(\d{1,2})(?:[.:](\d{2}))?\s*(?:uhr|h)\b/gi,
      (_, h, m, end, minutes) => h + ':' + (m || '00') + '–' + end + ':' + (minutes || '00'));
}

// An exact overnight interval proves that its end is on the next calendar
// day. Leave all ambiguous dates, other clocks and fallback rules untouched.
function eventClockText(deal) {
  const day = deal.validOn;
  if (deal.dateConfidence !== 'high' || deal.expiryKind !== 'single' || day !== deal.validUntil ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day) return timeContext(deal);
  const next = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
  const iso = (d, m, y) => [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-');
  const range = /\b(beginnt am (\d{1,2})\.(\d{1,2})\.(\d{4}) um (\d{1,2}) Uhr) und endet am (\d{1,2})\.(\d{1,2})\.(\d{4}) um (\d{1,2}) Uhr\b/i;
  const match = range.exec(deal.description || '');
  if (!match) return timeContext(deal);
  const [, start, d, m, y, h, ed, em, ey, end] = match;
  if (iso(d, m, y) !== day || iso(ed, em, ey) !== next || +h > 23 || +end >= +h) return timeContext(deal);
  return timeContext({ ...deal, description: deal.description.replace(range, start),
    expiryDisplayText: deal.expiryDisplayText === day + 'T00:00:00.000Z' ? '' : deal.expiryDisplayText });
}

export function earliestEventHour(deal) {
  let first = Infinity;
  for (const [, h, m, dot] of eventClockText(deal).matchAll(/\b(\d{1,2})(?::(\d{2})\b|(?:\.(\d{2}))?\s*(?:uhr|h)\b)/ig)) {
    if (+h > 23 || +(m ?? dot ?? 0) > 59) return -1;
    first = Math.min(first, +h);
  }
  return first;
}

// Hints affect scheduling only. Always re-run publication, access, location
// and validity checks on current sources immediately before claiming a send.
function preference({ deal, category }, day) {
  const title = String(deal.title || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (category === 'events') {
    // A concert from 16:00 to 21:00 needs notice before 16:00.
    const start = earliestEventHour(deal);
    return { target: start <= 12 ? BREAKFAST : start <= 18 ? LUNCH : DINNER, flexible: true };
  }
  if (category !== 'food') return { target: null };
  const context = timeContext(deal);
  const range = /\b(\d{1,2}):(\d{2})\s*(?:[-–—]|bis|to)\s*(\d{1,2}):(\d{2})\b/i.exec(context);
  const breakfast = { target: BREAKFAST, until: LUNCH };
  const lunch = { target: LUNCH, until: 14 * 60 };
  const dinner = { target: DINNER };
  if (range) {
    if (+range[3] <= 11) return breakfast;
    if (+range[1] >= 16) return dinner;
    if (+range[3] <= 17 || +range[1] >= 11) return lunch;
  }
  if (/abendessen|abendmenu|dinner|after.?work|cocktail|sundowner|abendbuffet|happy hour/.test(title)) return dinner;
  if (/mittag|lunch|tagesmenu|tagesgericht/.test(title)) return lunch;
  if (/fruhstuck|breakfast|brunch|kaffee|coffee|cappuccino|\blatte\b|espresso|croissant|melange|kipferl|flat white/.test(title)) return breakfast;
  // Rotate all-day food between lunch and dinner, consistently across devices.
  return { target: new Date(day).getUTCDay() % 2 ? LUNCH : DINNER, flexible: true };
}

export function tipDue(choice, timing, meal) {
  const { target, flexible } = preference(choice, timing.day);
  return target === timing.start || (meal && timing.start === PRO_MORNING && (flexible || target === BREAKFAST));
}

export function suitableForRecap(row, day) {
  const { until } = preference(row, day);
  return row.category === 'food' && !until;
}

export function timedChoices(choices, window, device, trial, recentIds = []) {
  if (!choices || !window) return null;
  const { start, sunday, day } = window;
  if (start === RECAP) return null;
  // An explicitly enabled Pro pick keeps its 09:00 appointment. Do not
  // consume its slot early or send that protected deal later in the day.
  // A repeat cannot be sent at 09:00, so it must not block a fresh breakfast.
  const daily = device.dailyEnabled && !recentIds.includes(choices.dailyId)
    && choices.rows.some(r => r.deal.id === choices.dailyId);
  if (start === BREAKFAST && daily) return null;
  if (sunday && !trial && start !== PRO_MORNING) return null;
  const rows = choices.rows.filter(row => {
    if (row.deal.id === choices.dailyId) return start === PRO_MORNING;
    if (start === PRO_MORNING) return trial && row.category === 'food' && tipDue(row, window, true);
    // Compare the best eligible offer with later candidates as well. A
    // leftover coffee should not crowd out a fresh local lunch every day.
    return preference(row, day).target >= start;
  });
  return { ...choices, rows };
}

// The profile's chosen hours are a hard limit. Avoid breakfast in the
// evening, but allow a shorter custom window to override an all-day hint.
// An optional second match must still be fresh, so never queue it for later.
export function personalChoices(choices, profile, now, extra) {
  if (!choices) return null;
  const { day, hour } = viennaClock(now);
  const minute = hour * 60 + new Date(now).getUTCMinutes();
  return { ...choices, rows: choices.rows.filter(row => {
    const { target, until, flexible } = preference(row, day);
    if (target === null || (flexible && (extra || target >= profile.endHour * 60))) return true;
    return minute >= target && (!until || minute < until);
  }) };
}
