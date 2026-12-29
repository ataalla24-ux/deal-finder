import { concreteFoodPhrase } from './deal-discovery-policy.js';

// Recognition only. Never supply missing terms, dates, locations or a price.
// Bound the product gap to avoid combining two sentences or offer cards.
const products = String.raw`(?:[\p{L}][\p{L}&'’-]*\s+){0,4}`;
const paired = new RegExp(String.raw`\b(?:1\s*\+\s*1|2\s*(?:für|fuer|for)\s*1|(?:2|zwei)\s+${products}zum\s+Preis\s+von\s+(?:1|ein(?:em|er|es))|(?:zweite[rsn]?|2\.)\s+${products}(?:gratis|kostenlos)|buy\s+(?:1|one)(?:\s+[\p{L}][\p{L}&'’-]*){0,4}\s*,?\s+get\s+(?:1|one)\s+free|bogo\s+(?:auf|on)(?=\s+\p{L}))\b`, 'iu');
const halfPrice = /\b(?:zum\s+halben\s+Preis|um\s+die\s+Hälfte\s+(?:reduziert|günstiger|billiger))\b/i;

export const isTwoForOne = text => paired.test(text)
  && !/\b(?:2\s*(?:für|fuer|for)\s*1|Preis\s+von\s+1)(?:[.,]\d|\s*(?:€|Euro\b|EUR\b))/i.test(text);
export const isHalfPrice = text => halfPrice.test(text);
export const nonProductFreebie = /\b(?:gratis|kostenlos(?:e[rmns]?)?|free)\s+(?:SMS|WLAN|Wi-?Fi|Versand|Lieferung|delivery|shipping|Parken|Zustellung|Rückversand)\b|\b(?:Versand|Lieferung|WLAN|SMS|Zustellung)\s+(?:ist\s+)?(?:gratis|kostenlos)\b/i;
export const unavailablePromotion = /\b(?:beendet|abgelaufen|ausverkauft|vergriffen|ausgebucht|abgesagt|entfällt|eingestellt|nicht mehr (?:verfügbar|gültig)|gewinnspiel\w*|verlosung\w*|gewinnen|zu gewinnen|giveaway|sold out|expired|kein[enrs]*\s+(?:gratis|rabatt|1\s*\+\s*1|eintritt)|nicht\s+(?:gratis|kostenlos))\b/i;

// Require an actual food next to the newly supported gift expressions.
// "Free" in a dietary attribute or free delivery does not price a product.
const freeProduct = /\b(?:kostenlose[rmns]?|kostenfrei(?:e[rmns]?)?|free)\s+(?:kaffee|coffee|cappuccino|espresso|melange|tee|tea|pizza|pizzen|burger|döner|kebab|kebap|croissant|waffel|dessert|frühstück|breakfast|eis|kuchen|drink|getränk|limonade|snack|sushi|bowl|pasta|gebäck|sandwich)\b/i;
const dietary = /\b(?:gluten|sugar|zucker|alcohol|alkohol|dairy|lactose|laktose|cruelty|fat|caffeine|koffein)[-\s]?free\b/gi;
export function foodGift(text) {
  return freeProduct.test(text.replace(dietary,' '))
    || (/\b(?:aufs\s+Haus|(?:für|fuer)\s+0\b)/i.test(text) && concreteFoodPhrase({description:text}, {freeOnly:true}));
}
export function foodBenefitPhrase(text, food) {
  // Do not join a product on one line to a different promotion on another.
  return text.split(/[!?;\n]|(?<!\d)\.(?=\s|$)/u).some(part => food.test(part)
    && (isTwoForOne(part) || isHalfPrice(part) || foodGift(part)));
}
const negated = /\b(?:kein[enrs]*|nicht|nie|no|not|never)\s+(?:mehr\s+|longer\s+)?(?:free|gratis|kostenlos\w*|kostenfrei\w*|geschenkt|bogo|1\s*\+\s*1|2\s*(?:für|fuer|for)\s*1|zum halben preis|\d+\s*%\s*(?:billiger|rabatt|günstiger|off))\b/i;
export const unavailableFoodPromotion = text => unavailablePromotion.test(text) || negated.test(text)
  || /\b(?:cancelled|canceled|no longer available|not available|offer ended)\b/i.test(text);


// Both numbers must refer to the same explicit price comparison. Never
// compute a saving from a larger current price or percentages outside 0–100.
export function misleadingFoodPrice(text) {
  const comparison = /\b(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:euro|eur|€)?\s*statt\s*(?:€\s*)?(\d{1,3}(?:[.,]\d{1,2})?)\b/gi;
  for (const [, price, former] of text.matchAll(comparison)) {
    if (Number(price.replace(',', '.')) >= Number(former.replace(',', '.'))) return true;
  }
  for (const [, value] of text.matchAll(/\b(\d+(?:[.,]\d+)?)\s*%\s*(?:rabatt|auf|sparen|off|günstiger|billiger|discount)\b/gi)) {
    const discount = Number(value.replace(',', '.'));
    if (discount <= 0 || discount > 100) return true;
  }
  return false;
}
