const DAY_MS = 24 * 60 * 60 * 1000;

export function endOfUtcDay(year, monthIndex, day) {
  const date = new Date(Date.UTC(year, monthIndex, day, 23, 59, 59, 999));
  if (
    date.getUTCFullYear() !== Number(year)
    || date.getUTCMonth() !== Number(monthIndex)
    || date.getUTCDate() !== Number(day)
  ) {
    return new Date(Number.NaN);
  }
  return date;
}

// Interpret only the explicit date-picker grammar, never a publication date or
// yearless caption. Intl supplies Vienna's DST offsets; ambiguous clocks fail closed.
export function viennaInstant(day, time) {
  const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const wall = Date.parse(`${day}T${time}:00Z`);
  const stamps = new Set();
  for (const delta of [-DAY_MS, 0, DAY_MS]) {
    const sample = wall + delta;
    const parts = Object.fromEntries(formatter.formatToParts(new Date(sample)).map(p => [p.type, p.value]));
    const displayed = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
    const offset = Date.parse(`${displayed}:00Z`) - sample;
    const candidate = wall - offset;
    const actual = Object.fromEntries(formatter.formatToParts(new Date(candidate)).map(p => [p.type, p.value]));
    if (`${actual.year}-${actual.month}-${actual.day}T${actual.hour}:${actual.minute}` === `${day}T${time}`) stamps.add(candidate);
  }
  return stamps.size === 1 ? new Date([...stamps][0]).toISOString() : '';
}

export function parseExplicitOfferPeriod(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  const match = text.match(/^(\d{1,2})\.(\d{1,2})\.(20\d{2})(?:,\s*(\d{2}:\d{2}))?(?:\s+bis\s+(\d{1,2})\.(\d{1,2})\.(20\d{2})(?:,\s*(\d{2}:\d{2}))?)?(?:\s+Uhr)?$/);
  if (!match) return null;
  const [, d, m, y, startTime, ed, em, ey, endTime] = match;
  // A bare date retains its existing end-date semantics.
  if (!ed && !startTime) return null;
  const start = endOfUtcDay(+y, +m - 1, +d);
  const end = ed ? endOfUtcDay(+ey, +em - 1, +ed) : start;
  const error = { error: 'Aktionszeitraum ungültig oder Uhrzeit nicht eindeutig (Europe/Vienna)' };
  if (!Number.isFinite(+start) || !Number.isFinite(+end) || start > end
      || Boolean(startTime) !== Boolean(ed ? endTime : startTime)
      || [startTime, endTime].filter(Boolean).some(t => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t))) return error;
  const first = start.toISOString().slice(0, 10), last = end.toISOString().slice(0, 10);
  const startsAt = startTime ? viennaInstant(first, startTime) : '';
  const expires = startTime ? viennaInstant(last, ed ? endTime : startTime) : end.toISOString();
  if (!expires || (startTime && (!startsAt || startsAt > expires))) return error;
  return { kind: first === last ? 'single' : 'range', validFrom: first, validUntil: last,
    ...(first === last ? { validOn: first } : {}), expires };
}

// A source clock belongs only to its matching offer period. Calendar-only
// periods, review timers and a different selected day must retain their semantics.
export function matchingTimedOfferPeriod(literal, validFrom, validUntil) {
  if (!validUntil || !/\d{2}:\d{2}/.test(literal || '')) return null;
  const period = parseExplicitOfferPeriod(literal);
  if (!period?.expires || period.validUntil !== String(validUntil).slice(0, 10)
      || (validFrom && period.validFrom !== String(validFrom).slice(0, 10))) return null;
  return period;
}

const pairMonths = {
  januar: 1, jänner: 1, jaenner: 1, jan: 1, jän: 1, februar: 2, feb: 2, märz: 3, maerz: 3, mär: 3,
  april: 4, apr: 4, mai: 5, juni: 6, jun: 6, juli: 7, jul: 7, august: 8, aug: 8, september: 9,
  sept: 9, sep: 9, oktober: 10, okt: 10, november: 11, nov: 11, dezember: 12, dez: 12,
};
const pairMonth = side => `(?<${side}Month>\\d{1,2}|${Object.keys(pairMonths).join('|')})`
  + `(?:(?:\\.\\s*|\\s+)(?<${side}Year>20\\d{2})|\\.?)`;
const consecutiveDays = new RegExp(
  `(?<![\\p{L}\\d./:])(?<firstDay>\\d{1,2})\\.(?:\\s*${pairMonth('first')})?\\s*(?:und|&)\\s*(?:am\\s+)?`
  + `(?<lastDay>\\d{1,2})\\.\\s*${pairMonth('last')}(?![\\p{L}\\d]|[./:]\\s*\\d)`, 'iu');
const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', dateStyle: 'short' });

function isCalendarDay(value) {
  return typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function pairContext(before, after) {
  const fold = value => value.normalize('NFKD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss').toLowerCase().trim();
  const left = fold(before), right = fold(after);
  const context = (left + ' ' + right).replace(/\bnicht verpassen\b/g, ' ');
  // Count an explicit explanation of the same 1+1 on the same item only once.
  const copy = context.replace(/\b1\s*\+\s*1\s+(\w+)\s+gratis\b\W*beim kauf von 1 \1 ist (?:der|die|das) 2\. gratis\b/, '1+1 gratis');
  // A calendar list, a clock, or a differently scoped date is never evidence
  // for two whole offer days. "Zu jedem Döner" is a quantity, not recurrence.
  if (/\b\d{1,2}\.?(?:\s*(?:[,;&/–—-]|und|sowie|oder)\s*(?:am)?)?$/.test(left)
    || /^(?:\?|(?:(?:[,;&/–—-]|und|sowie|oder)\s*(?:am\s+)?)?\d)/.test(right)
    || /\d\s*[./:–—-]\s*\d|\b20\d\d\b|\b\d{1,2}\.|\b(?:am|den)\s+\d{1,2}\b|\b\d{1,2}\s*(?:jan|jaen|feb|mar|maer|apr|mai|jun|jul|aug|sep|okt|nov|dez)\w*\b/.test(copy)
    || /\b(?:uhr|uhrzeit|stunden?|vormittags?|mittags?|nachmittags?|abends?|nachts?|utc|mez|mesz|gmt|cet|cest|pm)\b|\d\s*(?:uhr|h|pm)\b/.test(context)
    || /\b(?:mo|di|mi|do|fr|sa|so|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)s?\b/.test(context)
    || /\b(?:nicht|kein\w*|not|nie|ausser|ausgenommen|statt|vorbei|abgelaufen|abgesagt|ausverkauft|beendet|geschlossen)\b/.test(context)
    || /\b(?:taglich|taeglich|wochen\w*|monatlich|jahrlich|jedes?|jeden|jedem tag|every|daily|weekly|immer|dauerhaft|unbefristet)\b/.test(context)
    || /\b(?:verlanger\w*|verlaenger\w*|weiterhin|geht weiter|danach|langer|morgen|heute|gestern|letztes jahr|last year|auch am|nur am (?:ersten|zweiten))\b/.test(context)
    || /\b(?:ungefahr|voraussichtlich|eventuell|vorerst|vielleicht|geplant|unverbindlich|anderungen vorbehalten|coming soon)\b/.test(context)
    || /\b(?:offnungszeiten|oeffnungszeiten|geoffnet|geoeffnet|offen|opening hours|gewinnspiel|giveaway|teilnahmeschluss|einsendeschluss)\b/.test(context)
    || /\b(?:repost\w*|throwback|ruckblick|archiv|gepostet|veroffentlicht|veroeffentlicht|verlosung|auslosung|anmeldung|reservierung|liefertermin|schulung|umbau)\b/.test(context)
    || /\b(?:ab|bis|vom|seit|zwischen|um|erst|until|from|starting|nach|vor|ausgabe|ende|start)\b/.test(context)
    || /[€%$]$/.test(left) || /^(?:[€%$]|eur\b|euro\b|prozent\b)/.test(right)) return false;

  const prices = copy.match(/\d\s*(?:€|euro\b|%|prozent\b)/g) || [];
  const free = [...copy.matchAll(/\b(?:gratis|kostenlos\w*|geschenkt|free)\b/g)];
  const combos = [...copy.matchAll(/\b\d+\s*\+\s*\d+\b/g)];
  if (prices.length + Math.max(free.length, combos.length) > 1
    || (free.length && combos.length && (free[0].index < combos[0].index
      || /\bund\b|[.!?;&]/.test(copy.slice(combos[0].index, free[0].index))))
    || ((free.length || combos.length) && /\b(?:gutschein|coupon|rabatt)\b/.test(copy))
    || /\b(?:andere|zweite|weitere|neue)\s+(?:aktion|angebote?|deals?)\b|\b(?:angebote|aktionen|deals)\b/.test(copy)) return false;
  // Hashtags do not tie an unrelated date to an offer elsewhere in the post.
  const cue = /\b(?:gratis|kostenlos\w*|rabatt|gutschein|coupon|geschenkt|free|aktion|aktionszeitraum|angebot|deal|gultig|gueltig)\b|\d\s*(?:€|euro\b|%)|\b\d+\s*\+\s*\d+\b/;
  const label = /^(?:(?:nur|am|gilt)\b|[\s:!.,📆📅⏰])*$/u;
  const parts = text => text.replace(/#\w+/g, '').split(/[!?;\n]|\.(?=\s)|,(?=\s+[a-z])/).filter(s => !label.test(s));
  return label.test(context) || cue.test(parts(left).at(-1)) || cue.test(parts(right)[0]);
}

/** A date pair is a range only if the two stated days are neighbours.
 * Resolve missing years against the original publication in Vienna, never
 * against the time of a later refresh. Leave timed and recurring offers alone.
 */
export function parseConsecutiveOfferDays(text, options) {
  if (typeof text !== 'string' || text.length > 16_000) return null;
  const match = consecutiveDays.exec(text);
  if (!match) return null;
  const referenceDate = options?.referenceDate;
  if (!(referenceDate instanceof Date)) {
    if (typeof referenceDate !== 'string' || !isCalendarDay(referenceDate.slice(0, 10))
      || !/^(?:T(?:[01]\d|2[0-3]):\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.test(referenceDate.slice(10))) return null;
  }
  const published = new Date(referenceDate);
  if (!Number.isFinite(+published)) return null;
  const publicationDay = viennaDay.format(published);
  if (!isCalendarDay(publicationDay) || !pairContext(text.slice(0, match.index), text.slice(match.index + match[0].length))) return null;
  const { firstDay, firstMonth, firstYear, lastDay, lastMonth, lastYear } = match.groups;
  const month = value => pairMonths[value.toLowerCase()] ?? Number(value);
  const agrees = (date, d, m, y) => date.getUTCDate() === Number(d)
    && date.getUTCMonth() + 1 === month(m) && (!y || date.getUTCFullYear() === Number(y));
  // Both civil dates must fit the 14-day publication horizon, even over New Year or DST.
  const day = Date.parse(publicationDay);
  for (let offset = 0; offset < 14; offset++) {
    const start = new Date(day + offset * DAY_MS), end = new Date(+start + DAY_MS);
    if (agrees(start, firstDay, firstMonth || lastMonth, firstYear) && agrees(end, lastDay, lastMonth, lastYear)) {
      return { validFrom: start.toISOString().slice(0, 10), validUntil: end.toISOString().slice(0, 10), quote: match[0] };
    }
  }
  return null;
}

/** Project only a proven adjacent pair to the all-day deal fields. */
export function consecutiveOfferPeriod(pair) {
  const { validFrom, validUntil } = pair || {};
  if (!isCalendarDay(validFrom) || !isCalendarDay(validUntil) || Date.parse(validUntil) - Date.parse(validFrom) !== DAY_MS) return null;
  const endMinute = viennaInstant(validUntil, '23:59');
  if (!endMinute) return null;
  const literal = [validFrom, validUntil].map(day => day.split('-').reverse().join('.')).join(' bis ');
  return { validFrom, validUntil, expiryKind: 'range', expiresOriginal: literal, expiryDisplayText: literal,
    expires: new Date(Date.parse(endMinute) + 59_999).toISOString(), expiresPrecision: 'day', dateConfidence: 'high' };
}
