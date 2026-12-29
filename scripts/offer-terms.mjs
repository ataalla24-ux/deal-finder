// Display semantics for already admitted rows. Never infer eligibility, dates
// or a price from a category. Positive quantities override historical labels.
import { firecrawlQuantity } from '../scraper/firecrawl-offer-type.js';

function bundleSize(text) {
  const size = text.match(/(?<![\d+])([2-9])\s*\+\s*1(?![\d+]|[.,]\d|\s*€)/u)?.[1];
  if (size) return +size;
  if (/\b(?:3|drei)(?:\s+[\p{L}-]+){0,3}\s+(?:für|fuer|for|zum preis von)\s+(?:2|zwei)\b|\b(?:2|zwei)\s+(?:[\p{L}-]+\s+){0,4}kaufen\b.{0,35}\bgratis\b/iu.test(text)) return 2;
  if (/\b(?:4|vier)(?:\s+[\p{L}-]+){0,3}\s+(?:für|fuer|for|zum preis von)\s+(?:3|drei)\b|\b(?:3|drei)\s+(?:[\p{L}-]+\s+){0,4}kaufen\b.{0,35}\bgratis\b/iu.test(text)) return 3;
  return 0;
}

export function offerTerms(deal) {
  const raw = String(deal.type || '').toLowerCase();
  const title = String(deal.title || '').normalize('NFKC');
  const text = (title + ' ' + (deal.description || '')).normalize('NFKC').replace(/\s+/g,' ')
    .replace(/\b(?:ohne|kein(?:e|en|em)?)\s+(?:einen?\s+)?mindest(?:bestellwert|einkauf|konsumation)\b/gi, '');
  const needsApp = /\b(?:in der|in deiner|mit der|über die|per|via|in die|mit)\s+(?:[\p{L}-]+[ -]){0,3}App\b|\bApp[- ](?:Coupon|Neuanmeldung|Registrierung|herunterladen|benötigt)\b/iu.test(text)
    && !/\b(?:ohne|keine)\s+(?:[\p{L}-]+[ -]){0,3}App\b/iu.test(text);
  const titleQuantity = firecrawlQuantity(title);
  const quantity = titleQuantity || firecrawlQuantity(text);
  const indirect = /\b(?:cashback|gewinnspiel|rückerstattung|geld zurück|nicht gratis)\b|\b(?:kein\w*|nicht|statt)\s+(?:1\s*\+\s*1|BOGO|2 für 1)|kategorie\s+[„“"«»]*1\s*\+\s*1/iu.test(text);
  const contract = /\b(?:mitgliedschaft|abo|vertrag)\b/i.test(text) && /\b(?:danach|anschließend|automatisch|kostenpflichtig|pro monat)\b/i.test(text);
  const purchase = /\b(?:zum kauf|beim? kauf|kauf(?:e|en|st|t)|gratiszugabe|mindest(?:bestellwert|einkauf|konsumation)|zum hauptgericht|gratis (?:zum|zur|beim)|gratisversand|gratis versand|ab (?:einem )?(?:bestell|einkaufs)wert)\b|\bab\s*(?:€\s*\d|\d+(?:[,.]\d+)?\s*(?:€|eur))/iu.test(text);
  let type = raw, paid = 0;
  if (indirect || contract) {
    if (['gratis','freebie','bogo'].includes(raw)) type = 'rabatt';
  } else if (quantity === 'multiple') {
    type = 'zugabe';
    paid = bundleSize(titleQuantity ? title : text);
  } else if (quantity === 'pair' || raw === 'bogo') {
    type = 'bogo';
    paid = 1;
  } else if (raw === 'freebie' || (raw === 'gratis' && purchase)) type = 'zugabe';
  const appType = type === 'zugabe' ? 'freebie' : type;
  // Positive hints only. Missing hints say nothing about eligibility. Never
  // pass through the free-text membership field or personal identifiers.
  const club = /\b(?:(?:drei|magenta)[ -]kund|(?:als|für) (?:alle )?(?:[\p{L}-]+ ){0,3}(?:club[- ]?)?mitglied|bonusclub[- ]app|ikea family mitglied)|jö[- ]mitglieder/iu;
  const needsMember = (deal.membershipRequired === true ||
    /^(?:Drei|Magenta) Kund:innen(?:; angebotsspezifische Tarifvoraussetzungen)?$/u.test(deal.membershipRequired) ||
    club.test(text)) && !/(?:ohne|keine?) (?:[\p{L}-]+ ){0,2}(?:mitglied|kundenkarte|club)|auch für nichtmitglieder/iu.test(text);
  const minInTitle = /(?:%|€|rabatt|gratis|gutschein|prämie).{0,26}\bab\s*\d+(?:[,.]\d+)?\s*(?:€|eur)/iu.test(title);
  const withPurchase = type === 'bogo' || type === 'zugabe' || (type !== 'gratis' &&
    (minInTitle || text.split(/[.!?;]\s+/u).some(part =>
      /\b(?:(?:beim|zum|bei einem) kauf|mindest(?:einkauf|bestellwert|konsumation)|ab (?:einem )?(?:bestell|einkaufs)wert|beide karten .{0,25}gekauft)\b/iu.test(part)
      && !/\b(?:liefer\w*|versand\w*|(?:ohne|kein\w*) (?:[\p{L}-]+ ){0,2}kauf)\b/iu.test(part))));
  return { type, appType, paid, needsApp, needsMember, withPurchase };
}
