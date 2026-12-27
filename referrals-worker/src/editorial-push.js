import { getViennaWeekKey, isFoodOrDrinkDeal } from '../../scraper/native-weekly-utils.js';
import { dailyFeaturedValue, featuredFreshness, weeklyRedeemableDays } from '../../scraper/daily-featured-policy.js';
import { digestTypes, eligiblePushDeals, pickDigestDeals, pickMarketingPush, viennaClock } from './daily-push-policy.js';

export function editorialAudience(type, device, env) {
  if (type !== 'daily_tip') return type;
  return device.dailyEnabled && ['pro', 'plus'].includes(device.plan) && env.DAILY_PUSH_ENABLED === '1'
    ? 'daily_tip_pro' : 'daily_tip';
}

export function editorialSource(source, now) {
  const { feed, state, featured, weekly } = source;
  const { day } = viennaClock(now);
  const week = getViennaWeekKey(now);
  const eligible = eligiblePushDeals(feed, state, now);
  const confirmed = featured?.date === day && (typeof featured.dealId === 'string' || featured.dealId === null);
  const dailyId = confirmed ? (featured.dealId || '').trim() : null;
  const locked = new Set([dailyId, state?.dailyDeal?.date === day && state.dailyDeal.dealId]);
  // A stale daily selection leaves the client's Pro-only item unknown.
  const unlocked = confirmed ? eligible.filter(d => !locked.has(d.id)) : [];
  const result = { day, week, eligible, unlocked, dailyId, feed, state };
  if (!confirmed || weekly?.week !== week || !weekly.dealId || locked.has(weekly.dealId) || weekly.eligibility?.eligible !== true) return result;
  const rows = eligiblePushDeals(feed, state, now, weekly.dealId);
  const deal = rows[0];
  if (rows.length !== 1 || !isFoodOrDrinkDeal(deal) || !deal.brand || !deal.url ||
      !['brand', 'title', 'url', 'category'].every(key => weekly[key] === deal[key])) return result;
  const [redeemDay] = weeklyRedeemableDays(deal, now, { verified: true });
  return { ...result, weekly: { deal, redeemDay } };
}

function rankTips(deals, history, now, day) {
  const merchant = d => String(d.brand || '').trim().toLowerCase();
  const recent = new Set(history.filter(c => Date.parse(day) - Date.parse(c.day) <= 2 * 86400000)
    .flatMap(c => (c.deals || [c.deal]).map(merchant)).filter(Boolean));
  return deals.map(deal => ({
    deal, ending: (deal.validUntil || deal.validOn) === day,
    repeated: recent.has(merchant(deal)), value: dailyFeaturedValue(deal), ...featuredFreshness(deal, now),
  })).sort((a, b) => Number(a.repeated) - Number(b.repeated) || Number(b.ending) - Number(a.ending) ||
    a.freshnessTier - b.freshnessTier || b.value - a.value ||
    (b.firstSeenAt || '').localeCompare(a.firstSeenAt || '') || a.deal.id.localeCompare(b.deal.id));
}

// Store a separate choice for each consent/entitlement cohort. APNs and FCM
// share the exact same selection and never receive a fabricated daily deal.
export function selectEditorial(source, audience, prior, now, excludeIds = []) {
  const { day, eligible, unlocked, dailyId, weekly, feed, state } = source;
  const digest = digestTypes.includes(audience);
  const dailyTips = ['daily_tip', 'daily_tip_pro'].includes(audience);
  const type = dailyTips ? 'daily_tip' : audience;
  const history = prior.filter(c => {
    const group = c.audience || c.type || 'daily_deal';
    return digest ? digestTypes.includes(group) || c.type === 'special_event' : group === audience;
  });
  const recent = history.flatMap(c => (c.deals || [c.deal]).map(d => d.id)).concat(excludeIds);
  const campaign = { day, type, audience, expires: (Math.floor(now / 3600000) + 1) * 3600000 };
  if ((dailyTips || digest) && weekly && !recent.includes(weekly.deal.id)) {
    return { ...campaign, kind: 'weekly', ...weekly };
  }
  const sunday = new Date(day).getUTCDay() === 0;
  if (digest || (dailyTips && sunday)) {
    const deals = pickDigestDeals({ ...feed, deals: unlocked }, state, recent, now, digest ? type : 'weekly_digest');
    if (deals.length) return { ...campaign, kind: type === 'discovery_digest' ? 'discovery' : 'recap', deal: deals[0], deals };
    if (digest) return null;
  }
  if (audience === 'daily_deal' || audience === 'daily_tip_pro') {
    const deal = eligible.find(d => d.id === dailyId && !recent.includes(d.id));
    if (deal) return { ...campaign, type: 'daily_deal', kind: 'daily', deal };
    if (!dailyTips) return null;
  }
  if (type === 'marketing_deal') {
    const deal = pickMarketingPush({ ...feed, deals: unlocked }, state, recent, now);
    return deal ? { ...campaign, deal } : null;
  }
  if (!dailyTips) return null;
  const [choice] = rankTips(unlocked.filter(d => !recent.includes(d.id)), history, now, day);
  return choice ? { ...campaign, kind: choice.ending ? 'ending' : 'tip', deal: choice.deal } : null;
}

export function refreshEditorial(campaign, source, now) {
  if (campaign.day !== source.day || campaign.expires <= now) return null;
  if (campaign.kind === 'weekly') {
    const weekly = source.weekly;
    return weekly?.deal.id === campaign.deal.id && weekly.redeemDay === campaign.redeemDay
      ? { ...campaign, ...weekly } : null;
  }
  const daily = campaign.type === 'daily_deal';
  if (daily && campaign.deal.id !== source.dailyId) return null;
  const candidates = daily ? source.eligible : source.unlocked;
  const current = (campaign.deals || [campaign.deal]).map(old => candidates.find(d => d.id === old.id));
  if (current.some(d => !d)) return null;
  const deal = current[0];
  if (campaign.kind === 'ending' && (deal.validUntil || deal.validOn) !== campaign.day) return null;
  return { ...campaign, deal, ...(campaign.deals ? { deals: current } : {}) };
}
