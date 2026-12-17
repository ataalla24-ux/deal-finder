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

export function ambiguousFoodOffer(text) {
  // A pair for €1 or €1.99 is a bundle price, not proof of a free second item.
  if (/\b2\s*(?:f[üu]r|fuer|for)\s*1(?:[.,]\d+|(?:,[-–])?\s*(?:€|eur(?:o)?\b|\$))/iu.test(text)) return 'ambiguous-bundle-price';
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
  return text.replace(/(?:(?<!\p{L})(?:öffnungszeiten|opening hours)\s*:?\s*|[🕐-🕧]\uFE0F?\s*)(?:täglich|daily)\s+\d{1,2}:\d\d\s*[-–—]\s*\d{1,2}:\d\d(?:\s*uhr)?(?:\s+#[\p{L}\d_]+)*\s*$/iu, '');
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
