// Preview and OCR ranking only. None of these hints may establish a price,
// a merchant, an address or eligibility for publication.
export function hasDiscountHint(text) {
  // "100 % vegan" refers to ingredients. "Findet statt" describes an
  // event. A real percentage off or a comparative price still ranks high.
  return /\b(?:rabatt|discount|gutschein|coupon|voucher)\b|\bstatt\s+(?:€\s*\d|\d{1,4}(?:[.,]\d{1,2})?\s*(?:€|eur(?:o)?\b))|\b[1-9]\d?\s*%|\b100\s*%\s*(?:off|auf|nachlass|günstiger)\b/iu.test(text);
}

export function foodOfferIntent(value) {
  const source = String(value || '').slice(0, 8000).normalize('NFC');
  const text = source.replace(/https?:\/\/\S+|[#@][\p{L}\d_.]+/giu, ' ').replace(/[^\S\n]+/g, ' ');
  if (isSocialRepost({ caption: source }) || ambiguousFoodOffer(text)
      || /(?<!\p{L})(?:gewinnspiel|verlosung|giveaway|raffle|ausverkauft|beendet|abgelaufen|sold out|expired|çekiliş)(?!\p{L})/iu.test(text)) return -1;
  const clean = text.replace(/(?<!\p{L})(?:gratis|kostenlos\w*|free|ücretsiz)\s+(?:versand|lieferung|shipping|delivery|kargo|wifi|wlan|parking)\b/giu, '')
    .replace(/\b(?:gluten|sugar|zucker|dairy|lactose|feel|alcohol|nut|fat)[- ]?free\b/giu, '');
  const food = /(?<![\p{L}\d])(?:gratis)?(?:kaffee|caffè|kahve|coffee|cappuccino|espresso|latte|pizza|pizzen|burger|döner|doener|d[üu]r[üu]m|keba[bp]|falafel|sushi|boba|bubble tea|pepsi|ayran|pide|lahmacun|baklava|burek|ćevapi|cevapi|croissant|gelato|kava|kafa|palačinke)s?(?![\p{L}\d])/iu;
  const benefit = /(?<![\p{L}\d])(?:gratis(?:kaffee|kebap|kebab|döner)?|kostenlos\w*|aufs haus|kostenfrei|free|on us|on the house|bogo|1\s*\+\s*1|2\s*(?:für|fuer|for)\s*1|zum preis (?:von|eines|einer|der)|for the price of (?:one|1)|bedava|ücretsiz|hediye|ikram|indirim|besplatno|popust|omaggio|sconto|offerto|gratuite?)(?![\p{L}\d])/iu;
  return clean.split(/[.!?;\n]/u).some(part => food.test(part) && benefit.test(part)) ? 1 : 0;
}

export function isSocialRepost(raw) {
  return raw?.is_repost === true || raw?.isRepost === true || raw?.metaGraphIsRepost === true
    || /(?:^|[\s#])(?:repost(?:ed)?|regram|throwback|rückblick|rueckblick)(?=[\s:@.!#]|$)/iu.test(raw?.caption || '');
}

// Product and benefit must be adjacent in the original organic caption.
// The alias is only for re-running the existing classifiers. Never use it
// as evidence, copy, a calculated saving or a substitute for the original.
const item = '(?:pizza|burger|kaffee|coffee|espresso|döner|kebab|kebap|croissant|sushi|bowl|eis|falafel)';
const pairItem = '(?:pizzen|kaffees|burgers|coffees|pizzas|' + item + ')';
const flags = 'iu';
const pair = new RegExp('^(?:2|zwei) (' + pairItem + ') zum preis von (?:1|ein(?:em|er|es))\\b', flags);
const buyGet = new RegExp('^buy one (' + item + '),? get one free\\b', flags);
const second = new RegExp('^(' + item + ') kaufen,? zweite[rs]? \\1 (?:gratis|kostenlos)\\b', flags);
const gift = new RegExp('^(?:ein(?:e|en)? )?(' + item + ') (?:geschenkt\\b|(?:geht )?aufs haus\\b|(?:für|fuer) 0(?:[.,]00)? *(?:euro?\\b|€))', flags);
const reduction = new RegExp('^(' + item + ') (?:zum halben preis|um die hälfte (?:reduziert|günstiger|billiger)|(?:um )?([1-9]\\d?) *% billiger)\\b', flags);
const negatedGift = new RegExp('\\b(?:kein[ersn]?|nicht|nie)\\s+' + item + '\\s+(?:geschenkt|für 0|aufs haus)\\b', flags);
const uncertainGift = new RegExp('\\b' + item + '\\s+geschenkt\\s*\\?', flags);

export function organicFoodPhrase(caption) {
  if (typeof caption !== 'string' || caption.length > 4000 || isSocialRepost({caption})
      || /[?<>]|\b(?:kein\w*|nicht|nie|not|no|never|vielleicht|wenn|wäre|könnte\w*|gewinn\w*|verlos\w*|glück|beispiel|chance|giveaway|raffle|win|vorbei|abgelaufen|beendet|ausverkauft|expired|ended|sold out|gestern|yesterday|bisher|früher|statt|aufpreis|zuschlag|gebühr\w*|pfand|mindest\w*|liefer\w*|versand|job\w*|mitarbeiter\w*|firmen\w*|b2b|nur für)\b|\bab \d+\s*(?:eur|€)/iu.test(caption)) return null;
  const text = caption.trim().replace(/[^\S\n\r]+/gu, ' ')
    .replace(/^(?:[^\p{L}\d#@/_\r\n-]+)?(?:(?:wien|vienna|nur heute|heute|jetzt)[: ]+)?/iu, '');
  const two = text.match(pair) || text.match(buyGet) || text.match(second);
  const free = text.match(gift);
  const match = two || free || text.match(reduction);
  if (!match) return null;
  const after = text.slice(match[0].length);
  if (after && !/^(?:[.,!;](?=\s|$)|[\r\n]| (?:in|bis|am|heute|nur heute|für alle|bei uns)\b)/iu.test(after)) return null;
  // A second price or benefit may belong to a different menu item.
  if (/[€%$]|\b(?:eur(?:o)?|gratis|kostenlos\w*|free|geschenkt|1\s*\+\s*1|bogo|halben preis|rabatt|discount)\b/iu.test(after)) return null;
  if (free && /\b(?:kauf\w*|bestell\w*|mitglied\w*|ab|beim|buchung|abo|vertrag|zu jedem|gratis dazu|konsumation|verzehr|hauptgericht|hauptspeise|stempel\w*|zweite\w*|bezahlt\w*)\b/iu.test(caption)) return null;
  const product = ({pizzen:'Pizza',pizzas:'Pizza',kaffees:'Kaffee',burgers:'Burger',coffees:'Coffee'})[match[1].toLowerCase()] || match[1];
  if (two) return { type:'bogo', evidence:match[0], alias:'1+1 '+product };
  if (free) return { type:'gratis', evidence:match[0], alias:'Gratis '+product };
  const percent = Number(match[2] || 50);
  return { type:'rabatt', evidence:match[0], alias:product+' '+percent+' % günstiger', percent };
}

export function ambiguousFoodOffer(text) {
  // A pair for €1 or €1.99 is a bundle price, not proof of a free second item.
  if (/\b2\s*(?:f[üu]r|fuer|for)\s*1(?:[.,]\d+|(?:,[-–])?\s*(?:€|eur(?:o)?\b|\$))/iu.test(text)) return 'ambiguous-bundle-price';
  if (/\b(?:2|zwei|two)\s+[\p{L}]+(?:\s+to go)?\s+(?:zum preis von|for the price of)\s+1(?:[.,]\s*\d|(?:,\s*[-–])?\s*(?:€|eur(?:o)?\b|\$|usd\b))/iu.test(text)) return 'ambiguous-bundle-price';
  if (negatedGift.test(text)) return 'negated-offer';
  if (uncertainGift.test(text)) return 'ambiguous-gift';
  if (/\b(?:kein(?:e|en|er|es)?|nicht|nie|no|not|never)\s+(?:mehr\s+|longer\s+)?(?:gratis\w*|kostenlos\w*|free|rabatt|discount|1\s*\+\s*1|2\s*(?:für|fuer|for)\s*1|bogo)\b/iu.test(text))
    return 'negated-offer';
  // A dated exception inside a weekly flyer cannot inherit the weekly end.
  if (/\bgültig\s+vo[mn]\s*:?\s*\d{1,2}\.\d{1,2}\./iu.test(text)
      && /\bnur am (?:\p{L}+,? )?\d{1,2}\.\d{1,2}\./iu.test(text)
      && /€[^€]+€/u.test(text)) return 'ambiguous-product-validity';
  return '';
}

// Remove only a standalone store-hours footer for timing analysis. Keep the
// entire caption as evidence and leave schedules attached to an offer intact.
export function withoutStoreHours(text) {
  return text.replace(/[🕐-🕧]\uFE0F?\s*täglich\s+(?:von\s+)?\d{1,2}:\d\d\s*(?:bis|[-–—])\s*\d{1,2}:\d\d\s*uhr\s*(?=[🚗🛵]\s*Lieferung\b)/iu, ' ')
    .replace(/(?:(?<!\p{L})(?:öffnungszeiten|opening hours)\s*:?\s*|[🕐-🕧]\uFE0F?\s*)(?:täglich|daily)\s+\d{1,2}:\d\d\s*[-–—]\s*\d{1,2}:\d\d(?:\s*uhr)?(?:\s+#[\p{L}\d_]+)*\s*$/iu, '');
}

// Source-bound drafts only. Each price, amount and optional deposit comes
// from one complete list item. Never join caption, OCR and model fragments.
export function socialFoodDraft(caption) {
  if (typeof caption !== 'string' || caption.length > 2000 || ambiguousFoodOffer(caption)
      || isSocialRepost({ caption }) || /https?:|@|\b(?:nicht|kein\w*|ausverkauft|beendet|abgelaufen|mindest\w*|neukunden?|mitglieder|exklusiv|code|coupon|app|follower|ausgenommen|ab|pro|beim)\b/iu.test(caption)) return null;
  const text = withoutStoreHours(caption).replace(/\s+/gu, ' ').trim();
  const pickup = text.match(/^(?:Dafür, dass du selbst zu uns gekommen bist\? )?(Gibt[’']s eine (Pepsi|Cola|Limonade) gratis dazu[.!] [\p{Extended_Pictographic}\uFE0F ]*Bei direkter Bestellung und Abholung)(?: belohnen wir deinen Besuch – und deine Pizza wartet natürlich auch schon auf dich)?[.!](?: 📍 [\p{L}\d ,.-]{4,80})?$/iu);
  if (pickup) return { title: pickup[2] + ' gratis bei direkter Bestellung und Abholung', quote: pickup[1] };

  if (!/\b(?:angebote|aktion)\b/iu.test(text) || !/\bgültig vo[mn]\b/iu.test(text)) return null;
  const fish = [...text.matchAll(/🐟 (([\p{Lu}][\p{L}-]{2,28}) \([\p{L}-]+\) [–—-] (1 kg): (\d{1,2},\d{2}) €)(?= [\p{Extended_Pictographic}]|$)/gu)];
  if (fish.length >= 2 && /\bFischwoche\b/iu.test(text) && !/\b(?:statt|pfand|zusätzlich|nur am)\b/iu.test(text)) {
    const cheapest = fish.filter(m => +m[4].replace(',', '.') > 0)
      .sort((a,b) => +a[4].replace(',', '.') - +b[4].replace(',', '.'))[0];
    if (cheapest) return { title: 'Fischwoche – ' + cheapest[3] + ' ' + cheapest[2] + ' für ' + cheapest[4] + ' €', quote: cheapest[1] };
  }
  const drink = text.match(/⚡ (([\p{Lu}][\p{L}-]{2,22}) \(([1-9]\d{1,3} ml), \+ Pfand\) [–—-] nur (\d{1,2},\d{2}) € \(statt (\d{1,2},\d{2}) €\))(?= [\p{Extended_Pictographic}]|$)/u);
  if (drink && +drink[4].replace(',', '.') > 0 && +drink[4].replace(',', '.') < +drink[5].replace(',', '.')) {
    return { title: drink[2] + ' (' + drink[3] + ') ' + drink[4] + ' € statt ' + drink[5] + ' € + Pfand', quote: drink[1] };
  }
  return null;
}

// Only for ordering existing manual review candidates within their budget.
// Untrusted wording never creates a date, an approval or a new candidate.
// Rank only after the available media were processed. A title, caption
// and OCR line can each contain an offer, but must never complete one another.
export function foodReviewPriority(row) {
  const sources = [...new Set([row.title,row.description,row.textSample,row.originalOcrText,
    row.metaGraphCaption,row.metaGraphOcrText,row.caption,row.postCaption,row.originalCaption,
    row.evidence?.mediaEvidence?.ocrText,row.evidence?.originalOcrText,row.evidence?.textSample,
    row.terms,row.redemptionConditions].filter(v=>typeof v==='string' && v.trim()).map(v=>v.slice(0,8000)))];
  if (isSocialRepost(row) || sources.some(text=>foodOfferIntent(text)<0
    || /(?:happy\s*hour|vorteilsclub|alkohol|cocktails?|spritzer|\bbier\b|\bwine\b)/iu.test(text))) return 0;
  // Conditions require review. Do not rank gross discounts as unconditional.
  const conditional = sources.some(t=>/\b(?:mindest\w*|mbw|minimum (?:order|spend)|\w*gebühr\w*|lieferkosten|service fee|delivery fee|bis zu|up to|neukunden\w*|mitglied\w*|mit punkten|ab \d+\s*€)/iu.test(
    t.replace(/\b(?:ohne|kein\w*|no)\s+(?:mindest\w+|\w*gebühr\w*|lieferkosten|minimum (?:order|spend))\b/giu,' ')));
  let best=0;
  for (const source of sources) {
    const launch = /(?:neu|wieder)?eröffnung|(?:re|grand )?opening|jubiläum|açılış|otvorenje/iu.test(source);
    const short = /(?:nur heute|heute nur|today only|only today|sadece bugün|nur am \d{1,2}\.)/iu.test(source);
    for(const text of source.split(/[!?;\n•]|\.(?=\s|$)/u)) {
      if(!text.trim()) continue;
      const food = /(?<!\p{L})(?:keba[bp]|döner|doener|d[üu]r[üu]m|burger|kaffee|pizza|coffee|sushi|falafel|ramen|bubble tea|espresso|croissant|waffel|eis|gelato|krapfen|schnitzel|bagel|bowls?|menü|speisen|essen|getränke?)s?(?!\p{L})/iu.test(text);
      const low = /\b(?:keba[bp]|döner|burger|kaffee|pizza|coffee)\b[^.!?\n\d]{0,20}(?:[012](?:[.,]00)?\s*(?:€|euro\b)|€\s*[012](?![\d.,]))/iu.test(text);
      const high = /(?:^|[^\d.,])[4-9]\d\s*%\s*(?:auf|off|rabatt|günstiger)/iu.test(text);
      const pair = text.match(/(?:^|[^\d.,])(\d{1,3}(?:[.,]\d\d?)?)\s*(?:€|eur(?:o)?\b)\s+statt\s+(\d{1,3}(?:[.,]\d\d?)?)\s*(?:€|eur(?:o)?\b)/iu);
      const prices = pair && (text.match(/€|\beur(?:o)?\b/giu)||[]).length===2
        && Number(pair[1].replace(',','.'))>0 && Number(pair[1].replace(',','.'))<=0.6*Number(pair[2].replace(',','.'));
      const extra = /\b(?:1\s*\+\s*1|bogo|gratis|kostenlos\w*|free)\b(?!\s*(?:versand|lieferung|delivery|shipping|wifi|wlan|download|flow)\b)/iu.test(text.replace(/\b(?:gluten|sugar|alcohol|nut|dairy|fat)[- ]free\b/giu,''));
      const explicit = organicFoodPhrase(text);
      const benefit = foodOfferIntent(text)>0 || (explicit && (explicit.percent ?? 100) >= 40)
        || (food && (high || prices || extra)) || (low && (launch || short || hasDiscountHint(text)));
      if(benefit) best=Math.max(best,4+2*Number(short)+Number(launch));
      else if(launch && hasDiscountHint(text)) best=Math.max(best,1);
    }
  }
  return conditional ? Math.min(best,2) : best;
}

export function foodReviewQuestion(deal) {
  const kind = deal.evidence?.socialFoodAudit?.lossCategory || deal.socialFoodReviewReason;
  if (kind === 'weak-merchant-evidence' || (!deal.merchantUsername && deal.scoutUsername))
    return 'Welches Lokal bietet die Aktion laut Originalbeitrag an?';
  if (kind === 'missing-vienna-evidence' || deal.evidence?.socialFoodAudit?.locationEvidenceKind === 'original-vienna-hashtag-city-only')
    return 'Für welche Wiener Filiale gilt die Aktion laut Originalbeitrag?';
  if (kind === 'no-concrete-offer' || kind === 'media-access-or-reading')
    return 'Welchen konkreten Preisvorteil für das Produkt zeigt das Original?';
  if (deal.expiryKind === 'review-ttl' || !deal.validUntil)
    return 'Welchen Einlösezeitraum nennt der Anbieter im Original?';
  return 'Welche Einlösebedingungen nennt der Anbieter für dieses Angebot?';
}
