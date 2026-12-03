import { parseExpiryShape } from './expiry-utils.js';
import { isCommunitySubmission, isHumanReviewedCommunity } from './community-identity-utils.js';
export { isCommunitySubmission, isHumanReviewedCommunity } from './community-identity-utils.js';

function calendarDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : '';
}

export function resolveCommunityYearlessDate(day, month, reference) {
  if (!Number.isFinite(reference?.getTime())) return '';
  const year = reference.getUTCFullYear();
  const nearby = [year - 1, year, year + 1].map(value => calendarDate(value, month, day))
    .filter(value => value && Math.abs(Date.parse(value) - reference.getTime()) <= 60 * 86400000);
  return nearby.length === 1 ? nearby[0] : '';
}

// Only a recent human review can anchor a yearless community date. This is
// never used by extraction or crawler validation, and never invents a post date.
export function prepareCommunityApproval(deal, now = new Date()) {
  if (!isHumanReviewedCommunity(deal)) return deal;
  const raw = String(deal.expiresOriginal || deal.expires || '').trim();
  const fail = () => ({ ...deal, communityApprovalIssue: !raw
    ? 'Community-Aktionszeitraum unklar: kein Ablaufdatum angegeben. Aktuelles Angebot ohne Enddatum muss an der offiziellen Quelle bestätigt werden.'
    : 'Community-Aktionszeitraum unklar: Datum nicht eindeutig zuordenbar. Bitte den belegten Zeitraum unter Bearbeiten ergänzen.' });
  const structuredEnd = String(deal.validOn || deal.validUntil || deal.expires || '').slice(0, 10);
  const namedMonthRange = raw.match(/^(?:vom?\s+)?(\d{1,2})\.\s*(?:bis|[-–])\s*(\d{1,2})\.\s*([\p{L}]+)\s+(20\d{2})$/iu);
  if (namedMonthRange) {
    const [, firstDay, lastDay, monthName, year] = namedMonthRange;
    const months = {januar: 1, jänner: 1, februar: 2, märz: 3, maerz: 3, april: 4, mai: 5,
      juni: 6, juli: 7, august: 8, september: 9, oktober: 10, november: 11, dezember: 12};
    const month = months[monthName.toLowerCase()];
    const first = calendarDate(+year, month, +firstDay), last = calendarDate(+year, month, +lastDay);
    if (!first || !last || first > last || structuredEnd && structuredEnd !== last) return fail();
    const format = day => day.split('-').reverse().join('.');
    const prepared = prepareCommunityApproval({...deal, expiresOriginal: `${format(first)} bis ${format(last)}`}, now);
    if (prepared.communityApprovalIssue) return fail();
    return {...prepared, expiresOriginal: raw, expiryDisplayText: raw,
      communityDateReview: {...prepared.communityDateReview, literal: raw}};
  }
  const nativePeriod = raw.match(/^(\d{2})\.(\d{2})\.(20\d{2})(?:, ([0-2]\d):([0-5]\d))?(?: bis (\d{2})\.(\d{2})\.(20\d{2})(?:, ([0-2]\d):([0-5]\d))?)?(?: Uhr)?$/);
  if (nativePeriod) {
    const [, day, month, year, hour, minute, endDay, endMonth, endYear, endHour, endMinute] = nativePeriod;
    const first = calendarDate(+year, +month, +day);
    const last = endDay ? calendarDate(+endYear, +endMonth, +endDay) : first;
    const hasTime = hour !== undefined;
    const timeInvalid = hasTime && (+hour > 23 || (endDay && (endHour === undefined || +endHour > 23)))
      || !hasTime && endHour !== undefined;
    const firstStamp = `${first}T${hour || '00'}:${minute || '00'}`;
    const lastStamp = `${last}T${endDay ? endHour || '00' : hour || '00'}:${endDay ? endMinute || '00' : minute || '00'}`;
    if (!first || !last || timeInvalid || firstStamp > lastStamp) return fail();
    if ([deal.validOn, deal.validUntil].filter(Boolean).some(value => value !== last)
        || (deal.validFrom && deal.validFrom !== first)) return fail();
    // This exact native-picker format is a submitted offer window, not a
    // scraped publication date. Preserve its time wording for the public card.
    return {
      ...deal, validFrom: first, validUntil: last, validOn: '', expires: last,
      expiryKind: 'range', expiryDisplayText: raw,
      expirySource: 'slack.community-human-review', expiresSource: 'slack.community-human-review',
      dateConfidence: 'high', communityApprovalIssue: '',
      communityDateReview: { at: deal.pipelineLifecycle.manualDecisionAt,
        user: deal.pipelineLifecycle.manualDecisionUser, literal: raw, yearAnchoredToSubmission: false },
      missingFields: (deal.missingFields || []).filter(field => !['Ablauf', 'Aktionsdatum bestätigen', 'Gültigkeit'].includes(field)),
    };
  }
  if ([...raw.matchAll(/\b(\d{1,2}):(\d{2})\b/g)].some(([, h, m]) => +h > 23 || +m > 59)) return fail();
  if (/^\d{4}-\d{2}-\d{2}$/.test(structuredEnd)) {
    const [year, month, day] = structuredEnd.split('-').map(Number);
    const start = String(deal.validFrom || '').slice(0, 10);
    if (start && (!/^\d{4}-\d{2}-\d{2}$/.test(start)
        || !calendarDate(...start.split('-').map(Number)) || start > structuredEnd)) return fail();
    return calendarDate(year, month, day) ? { ...deal, communityApprovalIssue: '' } : fail();
  }
  if (!raw) return fail();
  if (/\b(?:ab|startet|beginnt)\b/i.test(raw) && !/\bbis\b/i.test(raw)) return fail();
  const tokens = [...raw.matchAll(/\b(\d{1,2})\.(\d{1,2})(?:\.(20\d{2}))?\.?/g)];
  if (tokens.length < 1 || tokens.length > 2) return fail();
  const explicitYears = new Set(tokens.map(match => match[3]).filter(Boolean));
  const yearless = explicitYears.size === 0;
  const reference = new Date(deal.submittedAt);
  const reviewAge = now - new Date(deal.pipelineLifecycle.manualDecisionAt);
  if (yearless && (!Number.isFinite(reference.getTime()) || now - reference < 0
      || now - reference > 14 * 86400000 || reviewAge < 0 || reviewAge > 86400000)) return fail();
  const year = yearless ? reference.getUTCFullYear() : Number([...explicitYears][0]);
  const dates = tokens.map(match => yearless
    ? resolveCommunityYearlessDate(Number(match[1]), Number(match[2]), reference)
    : calendarDate(Number(match[3]) || year, Number(match[2]), Number(match[1])));
  if (dates.some(date => !date) || dates[0] > dates.at(-1)) return fail();
  // Do not turn separated offer days into a continuous promotion.
  if (dates.length === 2) {
    const between = raw.slice(tokens[0].index + tokens[0][0].length, tokens[1].index).trim();
    if (/^(?:und|&)$/i.test(between)) {
      if (Date.parse(dates[1]) - Date.parse(dates[0]) !== 86400000) return fail();
    } else if (!/^(?:bis|[-–])$/i.test(between)) return fail();
  }
  if (yearless && dates.some(date => Math.abs(Date.parse(date) - reference.getTime()) > 60 * 86400000)) return fail();
  const shape = dates.length === 2
    ? { kind: 'range', validFrom: dates[0], validUntil: dates[1] }
    : /\bam\b/i.test(raw) ? { kind: 'single', validOn: dates[0] }
      : parseExpiryShape(raw.replace(tokens[0][0], dates[0]), { now });
  if (!shape.validUntil && !shape.validOn) return fail();
  return {
    ...deal,
    validFrom: shape.validFrom || '', validUntil: shape.validUntil || '', validOn: shape.validOn || '',
    expires: shape.validUntil || shape.validOn,
    expiryKind: shape.kind, expiryDisplayText: raw,
    expirySource: 'slack.community-human-review', expiresSource: 'slack.community-human-review',
    dateConfidence: 'high', communityApprovalIssue: '',
    communityDateReview: {
      at: deal.pipelineLifecycle.manualDecisionAt, user: deal.pipelineLifecycle.manualDecisionUser,
      literal: raw, yearAnchoredToSubmission: yearless,
    },
    missingFields: (deal.missingFields || []).filter(field => !['Ablauf', 'Aktionsdatum bestätigen', 'Gültigkeit'].includes(field)),
  };
}
