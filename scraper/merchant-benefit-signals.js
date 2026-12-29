// Recognition only. Never supply missing terms, dates, locations or a price.
// Bound the product gap to avoid combining two sentences or offer cards.
const products = String.raw`(?:[\p{L}][\p{L}&'’-]*\s+){0,4}`;
const paired = new RegExp(String.raw`\b(?:1\s*\+\s*1|2\s*(?:für|fuer|for)\s*1|(?:2|zwei)\s+${products}zum\s+Preis\s+von\s+(?:1|ein(?:em|er|es))|(?:zweite[rsn]?|2\.)\s+${products}(?:gratis|kostenlos)|buy\s+(?:1|one)\s+${products}get\s+(?:1|one)\s+free)\b`, 'iu');
const halfPrice = /\b(?:zum\s+halben\s+Preis|um\s+die\s+Hälfte\s+(?:reduziert|günstiger|billiger))\b/i;

export const isTwoForOne = text => paired.test(text)
  && !/\b(?:2\s*(?:für|fuer|for)\s*1|Preis\s+von\s+1)(?:[.,]\d|\s*(?:€|Euro\b|EUR\b))/i.test(text);
export const isHalfPrice = text => halfPrice.test(text);
export const nonProductFreebie = /\b(?:gratis|kostenlos(?:e[rmns]?)?|free)\s+(?:SMS|WLAN|Wi-?Fi|Versand|Lieferung|delivery|shipping|Parken|Zustellung|Rückversand)\b|\b(?:Versand|Lieferung|WLAN|SMS|Zustellung)\s+(?:ist\s+)?(?:gratis|kostenlos)\b/i;
export const unavailablePromotion = /\b(?:beendet|abgelaufen|ausverkauft|vergriffen|ausgebucht|abgesagt|entfällt|eingestellt|nicht mehr (?:verfügbar|gültig)|gewinnspiel\w*|verlosung\w*|gewinnen|zu gewinnen|giveaway|sold out|expired|kein[enrs]*\s+(?:gratis|rabatt|1\s*\+\s*1|eintritt)|nicht\s+(?:gratis|kostenlos))\b/i;
