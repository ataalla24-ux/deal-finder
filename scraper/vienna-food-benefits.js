export function disabledViennaFoodReport() {
  return { status: 'disabled', reason: 'vienna-vorteilsclub', requests: 0, discovered: 0, checked: 0,
    accepted: 0, limited: false, rejected: [], errors: [], retryAt: '' };
}

// Old saved candidate rows still use this source identifier. Refuse them
// before any generic URL probe can turn a retired source into a fresh read.
export async function verifyViennaFoodBenefit(deal = {}) {
  return deal.originSource === 'vienna-food-benefits' ? { ok: false, reason: 'vienna-vorteilsclub' } : null;
}
