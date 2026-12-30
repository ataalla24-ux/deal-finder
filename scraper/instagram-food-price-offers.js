import { extractActiveOfferWindow } from './instagram-ai-validity-utils.js';
import { isSocialRepost } from './social-food-signals.js';

// Match one quoted price block in the original organic caption. Never complete
// a missing item, price or condition with OCR, generated copy or another field.
const money = String.raw`([1-9]\d?(?:[,.]\d{1,2})?)\s*(?:€|eur(?:o)?\b)`;
const separator = String.raw`[\s:;,.\-–—\p{Extended_Pictographic}\uFE0F]*`;
const comparison = new RegExp(
  String.raw`\b(?:mittagsaktion|mittagsangebot|lunch[ -]special)\s*:?\s*` + money
  + String.raw`\s+pro Person\b(?:\s*\(([^()€]{1,75})\))?` + separator
  + String.raw`(?:regulär|regulaer|normalpreis|regulärer Preis)\s*:?\s*` + money
  + String.raw`\s+pro Person\b`, 'iu');
const bundle = new RegExp(
  String.raw`(?<![\p{L}\d.,/#@-])([2-6])\s+(shawarmas?|schawarmas?|döner|doener|dürüm|dueruem|keba[bp]s?|burgers?|wraps?|pizzen|pizzas?|kaffees?|coffees?|cappuccinos?|espressos?)\s+(?:um|für|fuer|for)\s+(?:nur\s+|only\s+)?`
  + money + String.raw`(?![\p{L}\d])`, 'iu');
const number = value => Number(value.replace(',', '.'));

export function instagramFoodPriceOffer(caption, publishedAt) {
  if (typeof caption !== 'string' || caption.length > 2200 || !/€|\beur(?:o)?\b/iu.test(caption)
      || isSocialRepost({caption}) || !Number.isFinite(Date.parse(publishedAt))) return null;
  const text = caption.replace(/\s+/gu, ' ').trim();
  if (/\b(?:kein\w*|nicht|nie|not|never|no|beispiel|vielleicht|wenn|wäre|könnte\w*|gewinn\w*|verlos\w*|chance|giveaway|raffle|win|vorbei|abgelaufen|beendet|ausverkauft|expired|ended|sold out|gestern|yesterday|bisher|früher|statt|aufpreis|zuschlag|gebühr\w*|pfand|mindest\w*|liefer\w*|versand|job\w*|mitarbeiter\w*|firmen\w*|b2b|nur für|software|testabo|kurs\w*|tickets?)\b/iu.test(text)) return null;

  const prices = text.match(/€|\beur(?:o)?\b/giu) || [];
  const pair = text.match(comparison);
  const dish = text.match(/(?<![#@\p{L}])(?:all you can eat|buffet|mittagsmenü|lunch menu)(?!\p{L})/iu);
  if (pair && dish && dish.index < pair.index) {
    // A headline may repeat the lunch price. A different third price or a
    // different unit could describe another menu, a child or an add-on.
    const [, current, terms, regular] = pair;
    const prefix = text.slice(0, pair.index);
    const repeated = new RegExp(String.raw`\bab\s+` + money, 'iu').exec(prefix);
    if (number(current) >= number(regular) || prices.length !== (repeated ? 3 : 2)
        || (repeated && number(repeated[1]) !== number(current))
        || (terms && /\b(?:kinder\w*|erwachsene\w*|abends?|inklusive|exklusive|menü)\b/iu.test(terms))) return null;
    // Fit the publication title before a preview or receipt binds it. The
    // complete original clause, including exclusions, stays on the card.
    const title = dish[0] + ' mittags ' + current + ' € statt ' + regular + ' € pro Person';
    return title.length <= 60 ? { kind: 'comparison', evidence: pair[0], title } : null;
  }

  const match = text.match(bundle);
  if (!match || prices.length !== 1 || /\?|\b(?:ab|from|je|pro|each|per|mini|extra|slice|stück|portion\w*|topping\w*|mittagsmenü|wochenmenü|tagesmenü|dauerhaft|regulär|täglich|jeden|every|daily)\b/iu.test(text)) return null;
  const [, count, product, total] = match;
  // Reject per-unit pricing. Allow a slash before a translation only when
  // the original count and total are repeated in the translated price.
  const suffix = text.slice(match.index + match[0].length).trim();
  if (suffix.startsWith('/')) {
    const translation = suffix.match(/^\/\s+(\d)\s+[\s\p{Script_Extensions=Arabic}]{2,36}(\d+(?:[,.]\d+)?)\s+يورو/iu);
    if (!translation || translation[1] !== count || number(translation[2]) !== number(total)) return null;
  }
  // Only rank a small-price bundle. Keep the actual quantity and total on
  // the card. Do not invent a single-item price, discount or free item.
  const ceiling = /^pizz/iu.test(product) ? 5 : /^(kaffee|coffee|cappuccino|espresso)/iu.test(product) ? 2 : 4;
  if (number(total) > Number(count) * ceiling) return null;
  const window = extractActiveOfferWindow(text, { pubDate: publishedAt });
  const start = window?.startDate || new Date(publishedAt);
  if (!window?.endDate || !['range','end','single'].includes(window.kind)
      || window.endDate < new Date(publishedAt) || window.endDate - start > 14 * 86400000) return null;
  const greeting = text.match(/\b(?:frohes neues jahr|happy new year)\s+(20\d{2})\b/iu);
  return { kind: 'bundle', evidence: match[0], title: match[0].replace(/(\d)€/u, '$1 €'),
    yearConflict: Boolean(greeting && Number(greeting[1]) !== window.endDate.getUTCFullYear()) };
}

export function graphFoodPriceOffer(deal) {
  if (!/^meta-ig-/.test(deal.id || '') || !/^Meta Instagram (?:Business Discovery|Hashtag API|Tagged Media API)$/.test(deal.originSource || '')
      || isSocialRepost(deal) || deal.metaGraphBlockingReason) return null;
  return instagramFoodPriceOffer(deal.metaGraphCaption || deal.caption, deal.sourcePublishedAt);
}
