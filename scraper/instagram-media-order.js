import { extractLowFoodPrice, isFoodDrinkSource } from './food-discovery-utils.js';
import { discoveryRejection } from './deal-discovery-policy.js';
import { foodOfferIntent, hasDiscountHint, isSocialRepost } from './social-food-signals.js';

// Ranking only. These patterns never supply offer proof, a location or a date.
export function offerRank(entry, evidence, now) {
  const clean = value => String(value || '').slice(0, 4000)
    .replace(/https?:\/\/\S+|#[\p{L}\d_]+/giu, ' ');
  const caption = clean(entry.item.caption);
  // Opening times and ingredient claims are not promotions. Remove the
  // phrases for ranking only, never modify the original offer evidence.
  const text = (caption + ' ' + clean(evidence?.ocrText))
    .replace(/\bopening\s+(?:times?|hours?)\b|\b100\s*%\s*(?:vegan|bio|organic|natural|hausgemacht)\b/giu,' ');
  const intent = foodOfferIntent(text);
  if (intent < 0 || isSocialRepost(entry.item) || discoveryRejection(text)) return -1;
  const food = isFoodDrinkSource(text) || /\b(?:gratis)?(?:kaffee|cappuccino|coffee|espresso|kebap|kebab|döner|doener|dürüm|boba)\b/iu.test(text);
  const benefit = /\b(?:1\s*\+\s*1|2\s*(?:für|fuer|for)\s*1|bogo|for the price of one|zum preis (?:von|der|eines)|gratis(?:kaffee|kebap|kebab|döner)?|kostenlos(?:e|en|er|es)?|aufs\s+haus|on\s+us|free\s+(?:coffee|food|kebab|pizza|burger|drink))\b/iu.test(text);
  const other = hasDiscountHint(text) || /\b(?:neueröffnung|eröffnung|opening)\b/iu.test(text);
  const low = food && extractLowFoodPrice(text);
  const fresh = +now - Date.parse(entry.item.timestamp) <= 72 * 3600000;
  // Intent in the original beats a profile category. Within a tier, start
  // with recent posts. Older posts with a real date are still eligible.
  const tier = intent > 0 || (food && (benefit || low)) ? 5 : food && other ? 4 : benefit || low || other ? 3 : food ? 2 : 1;
  return tier * 2 + Number(fresh);
}

// The extra work is OCR only, within the original time limit and the asset
// envelope of the regular batch. Never increase Graph/AI calls for this work.
export function canExtendMediaRun({ config, report, deadline, now, maxAttempts, allowExtra }) {
  return config.mediaMaxPostsPerRun === 48 && report.analyzed >= 48
    && report.analyzed < (config.mediaAdaptiveOcr === true && config.mediaFlexPosts === 12
      ? 48 * Math.min(4, config.mediaMaxAssetsPerPost)
      : Math.min(60, 48 + Number(config.mediaFlexPosts || 0)))
    && report.ocrAvailable && !report.aiCircuit && !report.providerPaused
    && !report.runtimeDeferred && !report.mediaRefreshBlocked
    && report.downloadAttempts + maxAttempts <= 48 * Math.min(4,config.mediaMaxAssetsPerPost)
    && Number.isFinite(deadline) && deadline - now >= 45000
    && allowExtra?.() === true;
}
