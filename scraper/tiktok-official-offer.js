// An editorial pre-check of an identity-verified original. No retrieval or publication.
import { discoveryRejection } from './deal-discovery-policy.js';
import { locationConflictReason } from './deal-factual-guards.js';
import { hasOriginalViennaExclusion, originalViennaHashtag } from './vienna-hashtag-evidence.js';
import { endOfUtcDay, viennaInstant } from './explicit-offer-period.js';
import { getNonGuaranteedPromotionReason, getInfrastructureOnlyPromotionReason,
  getMembershipOnlyPromotionReason, getLeadGenerationOnlyPromotionReason,
  getEditorialRoundupPromotionReason, getInboundForeignTravelPromotionReason } from './promotion-quality-utils.js';
import { extractAddresses } from '../scripts/deal-map-enrichment.mjs';

const viennaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit' });
const video = /^https:\/\/(?:(?:www|m)\.)?tiktok\.com\/@[\w.-]{2,40}\/video\/[1-9]\d{15,21}\/?$/;
const foreign = /\b(?:graz|salzburg|linz|villach|klagenfurt|innsbruck|st\.?\s*p[öo]lten|wiener\s*neustadt|schwechat|vösendorf|berlin|hamburg|münchen|munich|zürich|prag|bratislava|vienna\s*,?\s*(?:va|virginia)|virginia|usa|germany|deutschland)\b/i;
const district = /\b(?:innere stadt|leopoldstadt|landstra(?:ße|sse)|wieden|margareten|mariahilf|josefstadt|alsergrund|meidling|hietzing|penzing|rudolfsheim(?:-fünfhaus)?|ottakring|hernals|währing|waehring|döbling|doebling|brigittenau|floridsdorf|donaustadt|liesing)\b|\bin (?:neubau|favoriten)\b/i;
const zip = /\b1(?:0[1-9]|1\d|2[0-3])0\b/;

function locationOf(caption, text) {
  if (foreign.test(caption) || /\b(?:in|nur|standort|adresse)\s*:?\s*[2-9]\d{3}\b(?!\s*(?:€|eur|euro|%))/i.test(text)
      || hasOriginalViennaExclusion(caption) || locationConflictReason({ description: caption })
      || /\b(?:außer|ausser|ausgenommen|nicht|excluding|except|not)\b[^.!?;\n]{0,32}\b(?:wien|vienna)\b/i.test(caption)) return 'none';
  const city = /\b(?:wien|vienna)\b/i.test(text) || originalViennaHashtag(caption);
  const local = district.test(text) || zip.test(text.replace(/\b\d+\s*(?:€|euro|eur|%)/gi, ''));
  if (!city && !local) return 'none';
  // extractAddresses only captures postcodes ending in “Wien”. An explicit
  // foreign postcode at the actual venue prevails over a Vienna hashtag.
  const outside = /\b\d+[a-z]?(?:[-/]\d+[a-z]?)?\s*,?\s+(?:A-)?(\d{4,5})\b/gi;
  if ([...text.matchAll(outside)].some(m => !zip.test(m[1]))) return 'none';
  if (/\b(?:baden bei wien|in baden)\b/i.test(text)
      || /\b(?:A-)?(?!20\d\d\b)[2-9]\d{3,4}\s+\p{Lu}\p{L}+/u.test(text)) return 'none';
  const addresses = extractAddresses(text);
  if (addresses.some(a => a.postalCode && !zip.test(a.postalCode))) return 'none';
  if (addresses.length) return 'address';
  return local || (city && /\b(?:[1-9]|1\d|2[0-3])\.\s*bezirk\b/i.test(text)) ? 'district' : 'city';
}

const exclusions = [discoveryRejection, getNonGuaranteedPromotionReason, getInfrastructureOnlyPromotionReason,
  getMembershipOnlyPromotionReason, getLeadGenerationOnlyPromotionReason, getEditorialRoundupPromotionReason,
  getInboundForeignTravelPromotionReason];
const benefit = /\b(?:1\s*\+\s*1|2\s*(?:für|fuer|for)\s*1|bogo|eintritt\s+frei|freier\s+eintritt|halber\s+preis|half\s+price)\b|(?:^|[^\d.,])(?:100|[1-9]\d?)\s*%\s*(?:rabatt|discount|off|auf|sparen)\b|(?:^|[^\d.,])[1-9]\d?(?:[,.]\d{1,2})?\s*(?:€|euro|eur)\s*(?:rabatt|gutschein|discount|sparen)\b/i;
const item = /\b(?:kaffee|cappuccino|coffee|espresso|matcha|tee|tea|pizza|burger|döner|doener|kebap|kebab|eis|kuchen|frühstück|snacks?|getränke?|drinks?|cocktails?|essen|dessert|sushi|menü|eintritt|entry|admission|tickets?|fahrt|führung|workshop|training|kurs|probe|verkostung|tasting|haarschnitt|styling|goodie\s*bag|portion|sandwich|croissant|waffel|wrap|donut|bowl)(?!\p{L})/iu;
function concreteBenefit(text) {
  if (/\b(?:nicht|kein\w*|not|no|nie|ohne)\b[^.!?;\n]{0,38}(?:gratis|kostenlos|free|rabatt|aktion|discount|1\s*\+|2\s*für|\d+\s*%)|\b(?:abgesagt|ausverkauft|cancelled|sold out|fake deal)\b/i.test(text)) return false;
  if (/\b(?:gratis|kostenlos|free|rabatt|1\s*\+\s*1)\b[^.!;\n]{0,40}(?:\?\s*(?:nein|no)\b|\b(?:gibt\s+(?:es|s)|ist|gilt|existiert)\s+nicht\b)/i.test(text)) return false;
  const stripped = text.replace(/\b(?:gluten|zucker|sugar|koffein|alkohol|lactose|dairy|fat)[ -]?free\b/gi,' ')
    .replace(/\b(?:gratis|kostenlose?|free)\s*(?:lieferung|versand|zustellung|delivery|shipping|parken|wlan|wifi|beratung|anmeldung|reservierung)\b/gi, ' ');
  return stripped.split(/[!?;\n]|\.(?=\s|$)/u).some(part => benefit.test(part)
    || (item.test(part) && /(?:\b(?:gratis|kostenlos(?:e[rmns]?)?|kostenfrei|free|geschenkt|aufs haus)\b|(?:^|[^\d.,])0\s*€)/i.test(part)));
}

const months = ['jänner','februar','märz','april','mai','juni','juli','august','september','oktober','november','dezember'];
const datePattern = /\b(?:(20\d\d)-(\d\d)-(\d\d)|(\d{1,2})[./]\s*(\d{1,2})[./](20\d\d)|(\d{1,2})\.?\s+(jänner|januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)\s+(20\d\d))\b/gi;
const todayOrTomorrow = /\b(?:heute|today|morgen|tomorrow)\b/gi;
const clock = /\b(\d{1,2})(?::(\d\d)(?:\s*uhr)?|\s*uhr|(?=\s*(?:bis|to|[-–—])\s*\d{1,2}(?::\d\d|\s*uhr)))\b/gi;
const dayMs = 86_400_000;

function literalDay(m) {
  const d = endOfUtcDay(+(m[1] || m[6] || m[9]), m[8] ? months.indexOf(m[8].toLowerCase().replace('januar','jänner'))
    : +(m[2] || m[5]) - 1, +(m[3] || m[4] || m[7]));
  return Number.isFinite(+d) ? d.toISOString().slice(0, 10) : '';
}

function periodOf(text, published, now) {
  // A shared month/year must appear on the right, e.g. 14.–16.12.2026.
  text = text.replace(/\b(\d{1,2})\.(?:(\d{1,2})\.)?\s*(?:bis|[-–—])\s*(\d{1,2})\.(\d{1,2})\.(20\d\d)\b/gi,
    (_, d, m, end, month, year) => [d,m || month,year].join('.') + ' bis ' + [end,month,year].join('.'));
  text = text.replace(/\b(\d{1,2})\.?\s*(?:bis|[-–—])\s*(\d{1,2})\.?\s+(jänner|januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)\s+(20\d\d)\b/gi,
    (_, d, end, month, year) => [d,month,year].join(' ') + ' bis ' + [end,month,year].join(' '));
  if (/\b(?:abgelaufen|vorbei|beendet|expired|nicht mehr gültig|no longer valid)\b/i.test(text)) return 'expired';
  if (/\b(?:stand|copyright|gepostet|veröffentlicht|posted|published|upload|guten morgen|(?:vor)?gestern|yesterday|throwback|(?:heute|morgen) (?:gesehen|entdeckt|getestet|gefilmt|nur (?:bilder|fotos|videos?|impressionen))|geburtstag|voraussichtlich|ausgenommen|täglich|jeden|every|öffnungszeiten|opening hours|anmeldeschluss|bestellschluss|reservieren|geöffnet|rückblick)\b/i.test(text)) return 'unknown';
  const dates = [...text.matchAll(datePattern)], relative = [...text.matchAll(todayOrTomorrow)];
  const tokens = dates.length ? dates : relative;
  if (!tokens.length || tokens.length > 2 || (dates.length && relative.length)) return 'unknown';
  const day = m => dates.length ? literalDay(m) : new Date(Date.parse(viennaDay.format(published))
    + (/morgen|tomorrow/i.test(m[0]) ? dayMs : 0)).toISOString().slice(0, 10);
  const [a,b] = tokens;
  const before = text.slice(0,a.index);
  const suffix = text.slice(tokens.at(-1).index + tokens.at(-1)[0].length);
  const until = /\b(?:bis|until|through)(?:\s+zum)?\s*[:\-]?\s*$/i.test(before);
  if (until && /\b(?:ab|vom|von|from)\s+\d{1,2}\b/i.test(before)) return 'unknown';
  const end = day(b || a);
  const start = until ? '' : day(a);
  if (!end || (!until && !start)) return 'unknown';
  if (b) {
    const gap = text.slice(a.index+a[0].length,b.index).trim();
    if (until || start > end || !/^(?:bis|to|through|[-–—])$/i.test(gap)
      && !(relative.length && /^(?:und|and|&)$/.test(gap))) return 'unknown';
  } else if (dates.length && !until && !/\b(?:am|on|nur|gültig|gueltig|aktion|angebot)\s*:?\s*$/i.test(before)) {
    return 'unknown';
  } else if (relative.length && /\b(?:ab|from|seit)\s*$/i.test(before)) return 'unknown';
  // Never turn a second, incomplete date or a clock into all-day validity.
  const rest = text.replace(datePattern,' ');
  if (/\b\d{1,2}[./]\d{1,2}\b/.test(rest)) return 'unknown';
  const times = [...text.matchAll(clock)];
  const today = viennaDay.format(now);
  let startsAt, endsAt;
  if (times.length) {
    if (b || times.length > 2 || times[0].index < a.index || /\b(?:am|pm)\b/i.test(suffix)) return 'unknown';
    const [first, last] = times;
    const instant = t => +t[1] < 24 && +(t[2] || 0) < 60
      ? viennaInstant(end, t[1].padStart(2,'0') + ':' + (t[2] || '00')) : '';
    const prefix = text.slice(a.index+a[0].length,first.index).trim();
    if (last) {
      if (until || !/^(?:[,:]?\s*(?:von|from)?)$/i.test(prefix)
          || !/^(?:bis|to|[-–—])$/i.test(text.slice(first.index+first[0].length,last.index).trim())) return 'unknown';
      startsAt = instant(first);
      endsAt = instant(last);
      if (!startsAt || !endsAt || startsAt >= endsAt) return 'unknown';
    } else {
      if (/\b\d{1,2}\b/.test(prefix) || (!/\b(?:bis|until)\s*$/i.test(prefix) && !(until && /^(?:[, ]*|um|at)$/i.test(prefix)))) return 'unknown';
      endsAt = instant(first);
      if (!endsAt) return 'unknown';
    }
  } else if (/\b(?:bis|von|ab|um|until|from)\s*\d{1,2}\b|\b\d{1,2}\s*[-–—]\s*\d{1,2}\b/i.test(rest)) return 'unknown';
  if (today > end || (endsAt && +now >= Date.parse(endsAt))) return 'expired';
  if ((start && today < start) || (startsAt && +now < Date.parse(startsAt))) return 'future';
  return { ...(start && { validFrom: start }), validUntil: end, ...(endsAt && { expires: endsAt }) };
}

function evidence(caption, createTime, now) {
  if (!(now instanceof Date) || !Number.isFinite(+now)
      || typeof caption !== 'string' || !caption.trim() || caption.length > 1800 || !caption.isWellFormed()
      || !['string','number'].includes(typeof createTime) || !/^[1-9]\d{9}$/.test(String(createTime))
      || createTime * 1000 > +now || +now - createTime * 1000 > 7 * dayMs) return null;
  const normalized = caption.normalize('NFKC').replace(/\b(?:https?:\/\/|www\.)\S+/gi,' ');
  const prose = normalized.replace(/(?:#|@)[\p{L}\p{M}\d_.-]+/gu,' ').replace(/[ \t]+/g,' ');
  return { normalized, prose, period: periodOf(prose, new Date(createTime * 1000), now) };
}

// Reuse the exact same date decision as the pre-check. A bare “bis” never
// supplies a start date and a day without a closing hour never supplies a clock.
export function originalOfferPeriod(caption, createTime, now = new Date()) {
  const period = evidence(caption, createTime, now)?.period;
  return typeof period === 'object' ? period : null;
}

export function assessOriginalOffer(post, now = new Date()) {
  const { url, caption, createTime } = post || {};
  if (typeof url !== 'string' || url.length > 240 || !video.test(url))
    return { status: 'invalid', location: 'none', offer: false, validity: 'unknown' };
  return assessOfferEvidence(caption, createTime, now);
}

// API media has a separately authenticated source identity. Do not invent
// a public TikTok video URL to reuse the city, offer and period rules.
export function assessOfferEvidence(caption, createTime, now) {
  const data = evidence(caption, createTime, now);
  if (!data) return { status: 'invalid', location: 'none', offer: false, validity: 'unknown' };
  const { normalized, prose, period } = data;
  const location = locationOf(normalized, prose);
  const offer = !exclusions.some(check => check(normalized)) && concreteBenefit(prose);
  const validity = typeof period === 'object' ? 'current' : period;
  const status = !offer ? 'no-offer' : location === 'none' ? 'no-vienna' : validity === 'unknown' ? 'unconfirmed'
    : validity === 'current' ? 'eligible' : validity;
  return { status, location, offer, validity };
}
