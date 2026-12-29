// Shared by index, agent and original-page classification. The verifier still
// owns locality, provenance, validity and evidence alignment.
const fold = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
const pair = /(?<![\p{L}\d_+])(?:1\s*[+&]\s*1|(?:2|zwei)[\s-]*(?:für|fuer|fur|for|zum preis (?:von )?)[\s-]*(?:1|ein(?:s|er|es|e)?)|bogo|buy one get one(?: free)?)(?![\p{L}\d_+]|[.,]\d|\s*(?:€|eur(?:o)?\b))/iu;
const spelledPair = /\b(?:zweite[rsn]?|2\.)\s+(?:(?:gleiche[rsn]?|gleichwertige[rsn]?)\s+)?(?:[\p{L}-]{2,36}\s+)?(?:gratis|kostenlos)\b|\b(?:zwei|2)\s+[\p{L}-]+(?:\s+[\p{L}-]+)?\s+zum preis (?:von )?(?:ein(?:er|es|em)?|1)\b(?!\s*(?:€|eur\b))/iu;
const quantity = /\b(?:[2-9]\s*\+\s*1|(?:3|drei)(?:\s+[\p{L}-]+){0,3}[\s-]*(?:für|fuer|for|zum preis (?:von )?)[\s-]*(?:2|zwei)|(?:4|vier)(?:\s+[\p{L}-]+){0,3}[\s-]*(?:für|fuer|for|zum preis (?:von )?)[\s-]*(?:3|drei))\b(?![.,]\d|\s*(?:€|eur\b))|\b(?:2|3|zwei|drei)\s+(?:[\p{L}-]+\s+){0,4}kaufen\b.{0,35}\bgratis\b|\b3\..{0,35}\bgratis beim kauf von (?:2|zwei)\b/iu;
const conditional = /\b(?:cashback|rückerstattung|geld zurück|gratis[- ]?versand|gratis[- ]?lieferung|(?:beim?|zum|mit) kauf|kauf(?:e|en|t|st)|bei mitbestellung|beim? abschluss|\p{L}*abo|\p{L}*vertrag(?:es|s)?|mitgliedschaft startet|(?:pro|je) bestellung|zu jed\p{L}*|zum hauptgericht|zur hauptspeise|mindest(?:bestell|einkaufs|umsatz|kauf)\p{L}*)\b|\b(?:ab|für|fuer)\s*(?:€\s*\d|\d+(?:[,.]\d+)?\s*(?:€|eur(?:o)?\b))/iu;
const indirect = /\b(?:cashback|rückerstattung|geld zurück|gewinnspiel|giveaway|nicht gratis)\b|kategorie\s+[„“"«»]*1\s*\+\s*1|\b(?:kein\w*|nicht|statt)\s+(?:1\s*\+\s*1|bogo|2 für 1)|\b(?:bogo|buy one get one|1\s*\+\s*1)\s*(?:[-:]\s*)?\d+\s*%/iu;
const free = /\b(?:gratis|kostenlos(?:e[nrsm]?)?|free|umsonst)\b|(?<![\d.,])\b0(?:[,.]00)?\s*€/iu;

// If the same passage quotes both prices, a pair at twice the unit price
// is not evidence that the second one is free, even under a '2 für 1' heading.
function contradictoryPrices(text) {
  const match = text.match(/\b(?:zwei|2)\s+[^€.!?]{1,60}?\bkosten\s+(?:insgesamt\s+)?(\d+(?:[.,]\d{1,2})?)\s*€.{0,130}?\beinzeln kostet\s+[^€.!?]{1,60}?\s(\d+(?:[.,]\d{1,2})?)\s*€/iu);
  return match && Number(match[1].replace(',','.')) >= 2 * Number(match[2].replace(',','.'));
}

function quantityIn(text) {
  if (quantity.test(text)) return 'multiple';
  if ((pair.test(text) || spelledPair.test(text)) && !indirect.test(text) && !contradictoryPrices(text)) return 'pair';
  return null;
}

export function firecrawlQuantity(value) {
  return quantityIn(fold(value));
}

export function firecrawlOfferType(value) {
  const text = fold(value)
    .replace(/\b(?:gratis|kostenlose?|free)[ -]*(?:nachfüllung|refills?)\b/gu, '')
    .replace(/\b(?:gratis|kostenlos)\s+(?:per |via )?sms\b/gu, '')
    .replace(/\b(?:feel free|free[ -]?flow|(?:gluten|sugar|lactose|dairy|alcohol)[ -]?free)\b/gu, '');
  const kind = quantityIn(text);
  if (kind === 'pair') return 'bogo';
  if (kind === 'multiple' || indirect.test(text) || conditional.test(text)) return 'rabatt';
  return free.test(text) ? 'gratis' : 'rabatt';
}
