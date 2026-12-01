import { featuredFreshness } from './daily-featured-policy.js';

export const FEATURED_SELECTION_POLICY_VERSION = 2;

const merchantKey = value => String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Apply variety and freshness before the optional model. Its shortlist cannot
// reintroduce a recently featured or older offer while a fresher alternative exists.
export function rotationCandidatePool(ranked, { recentDealIds = new Set(), previousId = '',
  previousPicks = [], deals = ranked.map(row => row.deal), now = new Date() } = {}) {
  if (!ranked.length) return [];
  const unseen = ranked.filter(({ deal }) => !recentDealIds.has(deal.id));
  const alternatives = ranked.filter(({ deal }) => deal.id !== previousId);
  let pool = unseen.length ? unseen : alternatives.length ? alternatives : ranked;
  const tier = Math.min(...pool.map(({ deal }) => featuredFreshness(deal, now).freshnessTier));
  pool = pool.filter(({ deal }) => featuredFreshness(deal, now).freshnessTier === tier);
  const recentBrands = new Set([...deals.filter(deal => recentDealIds.has(deal.id)), ...previousPicks]
    .map(deal => merchantKey(deal?.brand)).filter(Boolean));
  const differentMerchants = pool.filter(({ deal }) => !recentBrands.has(merchantKey(deal.brand)));
  if (differentMerchants.length) pool = differentMerchants;
  return pool.slice(0, 8);
}
