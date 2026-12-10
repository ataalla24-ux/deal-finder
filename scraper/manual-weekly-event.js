// A one-off, approved editorial pick. Automatic weekly discovery stays food-only.
export const CHRISTMAS_CONCERT_ID = 'community:d6d8634c-0021-4e05-a0e9-f98e96e6b8af';
export const CHRISTMAS_CONCERT_WEEK = '2026-12-07';
const CONCERT_DAY = '2026-12-12';
const CONCERT_URL = 'https://jesuszentrum.at/event/weihnachtskonzert-vcc-jesus-zentrum';
// 17:00 is the concert's starting time, not an evidenced ending time. The
// approved date-only offer remains valid through 12 December in Vienna.
const WEEK_START_UTC = Date.parse('2026-12-06T23:00:00Z');
const CONCERT_DAY_END_UTC = Date.parse('2026-12-12T23:00:00Z');

function hasLockedApprovedPhoto(deal) {
  const approval = deal?.approvedDealImage;
  const sha = approval?.sha256;
  const url = deal?.photoUrl;
  return approval?.status === 'locked' && typeof sha === 'string' && /^[a-f0-9]{64}$/.test(sha)
    && typeof url === 'string' && approval.photoUrl === url
    && url.startsWith('https://freefinder.at/assets/approved-deal-photos/')
    && new RegExp(`-${sha}\\.(?:jpg|jpeg|png|webp)$`).test(url);
}

export function isApprovedChristmasConcert(deal, now = new Date()) {
  const instant = +(now instanceof Date ? now : new Date(now));
  return Number.isFinite(instant) && instant >= WEEK_START_UTC && instant < CONCERT_DAY_END_UTC
    && deal?.id === CHRISTMAS_CONCERT_ID
    && deal?.url === CONCERT_URL
    && deal?.category === 'events'
    && deal?.type === 'event'
    && deal?.validOn === CONCERT_DAY
    && deal?.expires === CONCERT_DAY
    && !deal?.validFrom
    && !deal?.validUntil
    && !deal?.validity?.startDate
    && (!deal?.validity?.expiryDate || deal.validity.expiryDate === CONCERT_DAY)
    && deal?.expiryKind === 'single'
    && deal?.dateConfidence === 'high'
    && deal?.pipelineLifecycle?.manualDecision === 'approved'
    && deal?.pipelineLifecycle?.stage === 'published'
    && hasLockedApprovedPhoto(deal)
    && !deal?.hidden
    && !['expired', 'invalid', 'removed'].includes(deal?.status)
    && !['expired', 'invalid'].includes(deal?.validity?.status);
}

export function isManualChristmasWeeklyPick(pick, deal, now = new Date()) {
  return pick?.manualPick === true && pick?.manualEventPick === true
    && pick?.week === CHRISTMAS_CONCERT_WEEK && pick?.dealId === CHRISTMAS_CONCERT_ID
    && isApprovedChristmasConcert(deal, now);
}
