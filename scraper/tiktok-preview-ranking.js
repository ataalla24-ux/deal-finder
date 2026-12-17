import { foodOfferIntent, hasDiscountHint } from './social-food-signals.js';

// A search card only determines the order in which to inspect originals.
// Neither the preview date nor the preview copy is evidence for an offer.
const MAX_CARDS = 1200;
const MAX_ORIGINALS = 20;
const DAY = 86_400_000;
const VIENNA = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Vienna', year: 'numeric', month: 'numeric', day: 'numeric',
});

function viennaDay(instant) {
  const values = Object.fromEntries(VIENNA.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(values.year, values.month - 1, values.day);
}

// A date without a time on the seven-day boundary can still qualify. Compare
// civil dates at both ends of the interval so daylight saving changes are safe.
function ageDays(label, today, cutoff) {
  if (typeof label !== 'string' || label.length > 48) return null;
  const text = label.trim().toLowerCase().replace(/\s+/g, ' ');
  if (/^(?:heute|gerade eben|today|just now)$/.test(text)) return 0;
  if (/^(?:gestern|yesterday)$/.test(text)) return 1;
  const relative = text.match(/^vor (\d{1,3}) ?(sek\.?|sekunden?|min\.?|minuten?|std\.?|stunden?|t\.?|tag(?:en?)?|w\.?|wochen?|mon\.?|monat(?:en?)?|j\.?|jahr(?:en?)?)$/)
    || text.match(/^(\d{1,3}) ?(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?|mo|months?|y|yrs?|years?)(?: ago)?$/);
  if (relative) {
    const n = Number(relative[1]);
    const unit = relative[2];
    if (/^(?:mo|j|y)/.test(unit)) return n > 0 ? 30 * n : null;
    if (unit.startsWith('w')) return n > 0 ? 7 * n : null;
    if (/^[dt]/.test(unit)) return n;
    if (/^(?:h|st)/.test(unit)) return n < 24 ? 0 : null;
    return n < 60 ? 0 : null;
  }

  // TikTok uses [YYYY-]M-D. German dotted labels use D.M.[YYYY].
  // Never look for dates in a caption, which may contain a promotion period.
  const iso = text.match(/^(?:(\d{4})-)?(\d{1,2})-(\d{1,2})$/);
  const local = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})?$/);
  if (!iso && !local) return null;
  const explicitYear = iso ? iso[1] : local[3];
  const month = Number(iso ? iso[2] : local[2]);
  const day = Number(iso ? iso[3] : local[1]);
  const year = explicitYear ? Number(explicitYear) : new Date(today).getUTCFullYear();
  if (year < 2016 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  let date = Date.UTC(year, month - 1, day);
  if (date > today && !explicitYear && new Date(cutoff).getUTCFullYear() < year) {
    date = Date.UTC(year - 1, month - 1, day);
  }
  if (new Date(date).getUTCDate() !== day || date > today) return null;
  if (date === cutoff) return null;
  // On the spring time change the whole previous Monday may be inside the
  // window even when its calendar date is seven days back.
  return date < cutoff ? 8 : Math.min(6, (today - date) / DAY);
}

function offerStrength(text) {
  const intent = foodOfferIntent(text);
  if (intent < 0) return 0;
  if (intent > 0) return 2;
  if (/\b(?:gewinnspiel|verlosung|giveaway|abgelaufen|vorbei)\b/.test(text)) return 0;
  const signal = text
    .replace(/\b(?:gratis|kostenlos|free) (?:versand|lieferung|shipping|delivery)\b/g, '')
    .replace(/\b(?:gluten|sugar|zucker|dairy|lactose|feel)[- ]?free\b/g, '');
  if (/\b(?:gratis|kostenlos(?:e[rmns]?)?|eintritt frei|freier eintritt|free|bogo|1 *\+ *1|2 *(?:für|fuer|for) *1)\b/.test(signal)
      || hasDiscountHint(signal)) return 2;
  if (/\b(?:aktion|angebot|deal|happy hour|neueröffnung|neueroeffnung|opening offer|sale)\b/.test(signal)
      || /\b\d{1,4}(?:[.,]\d{1,2})? *(?:€|euro\b)|€ *\d/.test(signal)) return 1;
  return 0;
}

// The browser has already canonicalized the video URLs and deduplicated IDs.
export function rankTikTokPreviews(cards, { now = new Date(), maxPosts = 16, skipVideo = () => false, priority } = {}) {
  const result = { selected: [], recentCount: 0, recentLocalOfferCount: 0, staleCount: 0 };
  if (!Array.isArray(cards) || !Number.isFinite(+now)) return result;
  const today = viennaDay(+now);
  const cutoff = viennaDay(+now - 7 * DAY);
  const limit = Number.isSafeInteger(maxPosts) ? Math.min(MAX_ORIGINALS, Math.max(0, maxPosts)) : 0;
  const ranked = [];
  for (const card of cards.slice(0, MAX_CARDS)) {
    if (!card || typeof card.url !== 'string' || !card.url) continue;
    const age = ageDays(card.dateLabel, today, cutoff);
    if (age !== null && age > 7) {
      result.staleCount++;
      continue;
    }
    const text = typeof card.text === 'string' ? card.text.slice(0, 1800).toLowerCase().replace(/\s+/g, ' ') : '';
    const local = /\b(?:wien|vienna|1(?:0[1-9]|1\d|2[0-3])0(?:wien)?)\b/.test(text)
      && !/\bvienna,? (?:va|virginia)\b/.test(text);
    const strength = offerStrength(text);
    const recent = age !== null && age < 7;
    if (recent) {
      result.recentCount++;
      if (local && strength) result.recentLocalOfferCount++;
    }
    if (skipVideo(card.url)) continue;
    // One point of evidence always beats the fractional within-week age bonus.
    const score = (recent ? 7 + (7 - age) / 8 : 0) + (local ? 5 : 0) + 4 * strength;
    let tie = 0;
    if (priority && recent && local && strength) {
      const account = /^https:\/\/www\.tiktok\.com\/@([a-z0-9._]{2,24})\/video\/[1-9]\d{15,21}$/.exec(card.url);
      if (account && account[0] === card.url)
        tie = priority.urls.has(card.url) ? 2 : priority.names.has(account[1]) ? 1 : 0;
    }
    ranked.push({ card, score, tie });
  }
  result.selected = ranked.sort((a, b) => b.score - a.score || b.tie - a.tie).slice(0, limit).map(entry => entry.card);
  return result;
}
