// These 30 names share one seven-day quota. Any future replacement needs
// a new handover before deployment, even if a recent scan found no posts.
export const DAILY_VIENNA_START = Date.parse('2026-12-31T20:00:00Z');
export const DAILY_VIENNA_TAGS = Object.freeze([
  'wien', 'viennafood', 'wiengastro', 'wienfood', 'wienessen', 'wienisst',
  'viennaeats', 'gratisinwien', 'essenwien', 'pizzawien', 'dönerwien', 'viennafoodie',
  'viennafoodguide', 'eatinvienna', 'viennarestaurants', 'restaurantvienna', 'wienfoodie',
  'esseninwien', 'halalwien', 'sushivienna', 'brunchwien', 'lunchwien', 'burgerwien',
  'cafevienna', 'veganwien', 'pizzeriawien', 'streetfoodwien', 'mittagsmenüwien',
  'viennarestaurant', 'restaurantwien',
]);

// Additional reviewed food-only names beyond the legacy food lists.
export const DAILY_FOOD_TAGS = Object.freeze([
  'viennafoodie', 'viennafoodguide', 'eatinvienna', 'restaurantvienna', 'esseninwien',
  'halalwien', 'sushivienna', 'brunchwien', 'lunchwien', 'cafevienna', 'veganwien',
  'pizzeriawien', 'streetfoodwien', 'viennarestaurant', 'restaurantwien',
]);
