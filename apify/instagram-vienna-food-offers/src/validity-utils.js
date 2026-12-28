const DAY_MS = 24 * 60 * 60 * 1000;

export function uniquePostUrl(value) {
  const raw = String(value || '').trim();
  if (!/^(?:https?:\/\/|\/)/i.test(raw) || /[\\\s]/.test(raw)) return '';
  try {
    const url = new URL(raw, 'https://www.instagram.com/');
    if (!/(^|\.)instagram\.com$/i.test(url.hostname) || url.username || url.password || url.port) return '';
    const match = url.pathname.match(/^\/(?:([a-z0-9._]{1,30})\/)?(p|reels?|tv)\/([a-z0-9_-]+)\/?$/i);
    if (!match || /^(?:accounts|challenge|login|signup|explore|stories|direct|p|reels?|tv)$/i.test(match[1])) return '';
    const type = /^reels?$/i.test(match[2]) ? 'reel' : match[2].toLowerCase();
    return `https://www.instagram.com/${type}/${match[3]}/`;
  } catch {
    return '';
  }
}

export function resolvePostUrl(snapshot, requestUrl) {
  const requested = uniquePostUrl(requestUrl);
  const loaded = uniquePostUrl(snapshot.url);
  const canonical = uniquePostUrl(snapshot.canonical);
  // A login wall, challenge or unrelated redirect must never inherit the seed's URL.
  if ((requestUrl && !requested) || (snapshot.url && !loaded)) return '';
  // Instagram may switch /p/ to /reel/ but the case-sensitive shortcode must match.
  const codes = [requested, loaded, canonical].filter(Boolean).map(url => url.split('/')[4]);
  if (new Set(codes).size !== 1) return '';
  if (canonical || loaded) return canonical || loaded;
  return !snapshot.canonical && snapshot.postPublishedAt && snapshot.caption ? requested : '';
}

const INSTAGRAM_BYLINE = /(?:\blikes?\b|\bcomments?\b|\bgefällt mir\b|\bkommentare?\b|\bon instagram\b|\bauf instagram\b)/i;

export function stripInstagramMetaDescriptionPrefix(value) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  const colonIndex = text.indexOf(':');
  if (colonIndex < 0) return text;
  const prefix = text.slice(0, colonIndex);
  if (!INSTAGRAM_BYLINE.test(prefix)) return text;
  return text.slice(colonIndex + 1).trim().replace(/^['"]|['"]$/g, '').trim();
}

export function extractPostDateFromMeta(value) {
  // Only the byline describes publication. A date in the caption may be an offer deadline.
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  const colonIndex = text.indexOf(':');
  if (colonIndex < 0) return null;
  const prefix = text.slice(0, colonIndex);
  if (!INSTAGRAM_BYLINE.test(prefix)) return null;
  const en = prefix.match(/\bon\s+(\p{L}+)\s+(\d{1,2}),?\s+(\d{4})\s*$/iu);
  const de = prefix.match(/\bam\s+(\d{1,2})\.\s*(\p{L}+)\s+(\d{4})\s*$/iu);
  if (!en && !de) return null;
  const monthIndex = MONTHS.get((en ? en[1] : de[2]).toLowerCase());
  if (monthIndex === undefined) return null;
  return validUtcDate((en || de)[3], monthIndex + 1, en ? en[2] : de[1]);
}

export function inferCaptionDateYear(monthIndex, day, now = new Date(), preferredYear = null) {
  if (Number.isInteger(preferredYear)) return preferredYear;
  const currentYear = now.getUTCFullYear();
  const currentDate = new Date(Date.UTC(currentYear, monthIndex, day, 23, 59, 59, 999));
  const nextDate = new Date(Date.UTC(currentYear + 1, monthIndex, day, 23, 59, 59, 999));
  return currentDate < now && nextDate.getTime() - now.getTime() <= 45 * DAY_MS
    ? currentYear + 1
    : currentYear;
}

function validUtcDate(year, month, day, endOfDay = false) {
  const date = new Date(Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    endOfDay ? 23 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 999 : 0,
  ));
  return date.getUTCFullYear() === Number(year)
    && date.getUTCMonth() === Number(month) - 1
    && date.getUTCDate() === Number(day)
    ? date
    : null;
}

function normalizeYear(value) {
  if (!value) return null;
  return String(value).length === 2 ? Number(`20${value}`) : Number(value);
}

function inferCrossYearEnd(startMonth, startDay, endMonth, endDay, now) {
  const crossesYear = startMonth > endMonth;
  if (!crossesYear) return now.getUTCFullYear();
  const currentYear = now.getUTCFullYear();
  const upcomingStart = validUtcDate(currentYear, startMonth, startDay);
  return upcomingStart && (now >= upcomingStart || upcomingStart.getTime() - now.getTime() <= 45 * DAY_MS)
    ? currentYear + 1
    : currentYear;
}

export function extractCaptionDateRange(text, now = new Date(), maxFutureValidityDays = 120, referenceDate = now) {
  const normalized = String(text || '');
  let match = normalized.match(/\b(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})?\s*(?:[-–—]|bis(?:\s+zum)?|to)\s*(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})?(?!\d)/i);
  let startDay;
  let startMonth;
  let startYear;
  let endDay;
  let endMonth;
  let endYear;

  if (match) {
    startDay = Number(match[1]);
    startMonth = Number(match[2]);
    startYear = normalizeYear(match[3]);
    endDay = Number(match[4]);
    endMonth = Number(match[5]);
    endYear = normalizeYear(match[6]);
  } else {
    match = normalized.match(/\b(\d{1,2})\.\s*(?:[-–—]|bis(?:\s+zum)?|to)\s*(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})?(?!\d)/i);
    if (!match) return null;
    startDay = Number(match[1]);
    endDay = Number(match[2]);
    endMonth = Number(match[3]);
    endYear = normalizeYear(match[4]);
    startMonth = startDay > endDay ? (endMonth === 1 ? 12 : endMonth - 1) : endMonth;
  }

  if (!endYear && startYear) {
    endYear = startYear + (startMonth > endMonth ? 1 : 0);
  }
  if (!endYear) endYear = inferCrossYearEnd(startMonth, startDay, endMonth, endDay, referenceDate);
  if (!startYear) {
    startYear = startMonth > endMonth
      ? endYear - 1
      : endYear;
  }

  const validFrom = validUtcDate(startYear, startMonth, startDay);
  const validUntil = validUtcDate(endYear, endMonth, endDay, true);
  if (!validFrom || !validUntil || validFrom > validUntil) return invalidCaptionDate();
  if (validUntil.getTime() - now.getTime() > maxFutureValidityDays * DAY_MS) {
    return { explicit: true, validFrom: validFrom.toISOString(), validUntil: null, isFuture: validFrom > now };
  }
  return {
    explicit: true,
    validFrom: validFrom.toISOString(),
    validUntil: validUntil.toISOString(),
    isFuture: validFrom > now,
  };
}

function datePartsInVienna(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Vienna',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { year: Number(byType.year), month: Number(byType.month), day: Number(byType.day) };
}

export function calendarDateKeyInVienna(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = datePartsInVienna(date);
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

export function isCalendarDateAfter(value, now = new Date()) {
  const explicitKey = String(value || '').match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
  return Boolean(explicitKey && explicitKey > calendarDateKeyInVienna(now));
}

export function isCalendarDateBefore(value, now = new Date()) {
  const explicitKey = String(value || '').match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
  return Boolean(explicitKey && explicitKey < calendarDateKeyInVienna(now));
}

function anchoredDay(referenceDate, offsetDays = 0) {
  const parts = datePartsInVienna(referenceDate);
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offsetDays, 12, 0, 0, 0));
}

function endOfUtcCalendarDay(date) {
  const result = new Date(date);
  result.setUTCHours(23, 59, 59, 999);
  return result.toISOString();
}

export function relativeCaptionValidity(text, now = new Date(), postPublishedAt = '') {
  const normalized = String(text || '').toLowerCase();
  const parsedPostDate = new Date(postPublishedAt);
  const anchor = Number.isNaN(parsedPostDate.getTime()) ? now : parsedPostDate;

  if (/\b(?:nur heute|today only|heute only)\b/.test(normalized)) {
    const day = anchoredDay(anchor);
    return { explicit: true, validFrom: null, validUntil: endOfUtcCalendarDay(day), isFuture: day > now };
  }
  if (/\b(?:nur morgen|tomorrow only)\b/.test(normalized)) {
    const day = anchoredDay(anchor, 1);
    return {
      explicit: true,
      validFrom: new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate())).toISOString(),
      validUntil: endOfUtcCalendarDay(day),
      isFuture: day > now,
    };
  }
  return null;
}

const MONTHS = new Map([
  ['january', 0], ['jan', 0], ['januar', 0], ['jänner', 0], ['jaenner', 0],
  ['february', 1], ['feb', 1], ['februar', 1],
  ['march', 2], ['mar', 2], ['märz', 2], ['maerz', 2],
  ['april', 3], ['apr', 3],
  ['may', 4], ['mai', 4],
  ['june', 5], ['jun', 5], ['juni', 5],
  ['july', 6], ['jul', 6], ['juli', 6],
  ['august', 7], ['aug', 7],
  ['september', 8], ['sep', 8], ['sept', 8],
  ['october', 9], ['oct', 9], ['oktober', 9], ['okt', 9],
  ['november', 10], ['nov', 10],
  ['december', 11], ['dec', 11], ['dezember', 11], ['dez', 11],
]);

function invalidCaptionDate() {
  // Explicit but unusable evidence must never fall back to a fresh post.
  return { explicit: true, validFrom: null, validUntil: null, isFuture: false };
}

function captionDates(text, anchor) {
  const tokens = [];
  function add(match, day, monthIndex, year) {
    if (monthIndex === undefined) return;
    const inferred = inferCaptionDateYear(monthIndex, Number(day), anchor, normalizeYear(year));
    const date = validUtcDate(inferred, monthIndex + 1, Number(day));
    tokens.push({ date, start: match.index, end: match.index + match[0].length });
  }
  for (const match of text.matchAll(/(?<![\d.])\b(\d{1,2})\.(\d{1,2})(?:\.(\d{4}|\d{2}))?(?!\.\d)\b/g)) {
    add(match, match[1], Number(match[2]) - 1, match[3]);
  }
  for (const match of text.matchAll(/\b(\d{1,2})\.\s*(\p{L}+)(?:\s+(\d{4}))?\b/gu)) {
    add(match, match[1], MONTHS.get(match[2].toLowerCase()), match[3]);
  }
  for (const match of text.matchAll(/\b(\p{L}+)\s+(\d{1,2})\b(?:,?\s+(\d{4})\b)?/gu)) {
    add(match, match[2], MONTHS.get(match[1].toLowerCase()), match[3]);
  }
  return tokens.sort((a,b) => a.start-b.start);
}

export function extractValidity(text, now = new Date(), postPublishedAt = '', maxFutureValidityDays = 120) {
  const post = postPublishedAt && Number.isFinite(Date.parse(postPublishedAt)) ? new Date(postPublishedAt) : null;
  const anchor = post || now;
  const cleaned = String(text || '').replace(/\s+/g,' ').trim()
    // Only strip decimals in unambiguous time/price contexts. Never mask a full calendar date.
    .replace(/(?:\b(?:um|at|eur|euro)\b|€|\$)\s*\d{1,4}\.\d{2}\b(?!\.\d)/gi, ' ')
    .replace(/\b(?:\d{1,2}\.\d{2}\s*[-–—]\s*)?\d{1,4}\.\d{2}\s*(?:uhr\b|[ap]m\b|eur(?:o)?\b|€|\$|%)/gi, ' ');
  if (/\b(?:abgelaufen|expired|ended|vorbei|ausverkauft|nicht mehr gültig)\b/iu.test(cleaned)) {
    return { explicit: true, validFrom: null, validUntil: new Date(+now - DAY_MS).toISOString(), isFuture: false };
  }
  const range = extractCaptionDateRange(cleaned, now, maxFutureValidityDays, anchor);
  if (range) return range;
  const tokens = captionDates(cleaned, anchor);
  if (tokens.some(token => !token.date)) return invalidCaptionDate();
  const unique = [...new Map(tokens.map(token => [+token.date, token])).values()];
  if (!unique.length) {
    return relativeCaptionValidity(cleaned, now, postPublishedAt)
      || { explicit: false, validFrom: null, validUntil: null, isFuture: Boolean(post && post > now) };
  }
  if (unique.length > 2) return invalidCaptionDate();
  const [first, last] = unique;
  const date = first.date;
  const until = last?.date || date;
  if (until - now > maxFutureValidityDays * DAY_MS) return invalidCaptionDate();
  if (last) {
    const between = cleaned.slice(first.end, last.start);
    if (date > until || !/^\.?\s*(?:bis(?:\s+zum)?|to|[-–—])\s*$/i.test(between)) return invalidCaptionDate();
    return { explicit: true, validFrom: date.toISOString(), validUntil: endOfUtcCalendarDay(until), isFuture: date > now };
  }
  const before = cleaned.slice(0, first.start);
  const start = /\b(?:ab|from|starting)\s*$/i.test(before);
  const end = /\b(?:bis(?:\s+zum)?|until)\s*$/i.test(before);
  return {
    explicit: true,
    validFrom: start || (!end && date > now) ? date.toISOString() : null,
    validUntil: start ? null : endOfUtcCalendarDay(date),
    isFuture: !end && date > now,
  };
}

export function captionStillValid(validity, now, postDate, maxAgeDays) {
  if (validity.validFrom && isCalendarDateAfter(validity.validFrom, now)) return false;
  if (validity.validUntil) return !isCalendarDateBefore(validity.validUntil, now) && new Date(validity.validUntil) >= now;
  if (validity.explicit && !validity.validFrom) return false;
  return Boolean(postDate && +postDate >= +now - maxAgeDays * DAY_MS);
}
