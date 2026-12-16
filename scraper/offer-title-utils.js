// Select a complete, evidenced offer sentence; never manufacture prices or terms.
export function isPromotionalIntro(value = '') {
  return /\b(?:macht? euch bereit|aufgepasst|seid ihr bereit)\b/i.test(value)
    || /^(?:hey|hallo|achtung|aufgepasst)[!,\s]|\bdiesen deal\b|\b(?:das|ein) (?:absolute[sr]? |neue[sr]? )?highlight\b/i.test(value);
}

export function stripSlackEmojiCodes(value = '') {
  return String(value).replace(/:[a-z][a-z0-9_+-]*:/gi, ' ').replace(/\s+/g, ' ').trim();
}

export function socialOfferDisplayText(caption = '', ocrText = '') {
  const source = stripSlackEmojiCodes(caption);
  const readable = [...new Set(String(ocrText).split(/\n+/).map(line => stripSlackEmojiCodes(line)).filter(line => {
    if (!line || source.toLowerCase().includes(line.toLowerCase())) return false;
    const words = line.match(/[\p{L}\p{N}]+/gu) || [];
    const letters = (line.match(/[\p{L}\p{N}]/gu) || []).length;
    // Keep readable conditions/quantities, but not OCR's single-letter soup.
    return words.length >= 3 && letters / line.length >= 0.55
      && words.filter(word => /^\p{L}{1,2}$/u.test(word)).length / words.length < 0.55;
  }))];
  if (!ocrText) return source;
  return [source, readable.length ? `Bildtext (automatisch erkannt, Original prüfen): ${readable.join(' ')}`
    : 'Zusätzlicher Bildtext erkannt; Bedingungen am verlinkten Originalpost prüfen.'].filter(Boolean).join(' ');
}

export function isSocialInstructionTitle(value = '') {
  return /^(?:kommentier(?:e|t)?|folg(?:e|t)|markier(?:e|t)?|schreib(?:e|t)?|teil(?:e|t)?)\b|\b(?:per DM|direktnachricht)\b/iu.test(String(value).trim());
}

// Advisory only: a benefit or eligibility clause alone does not name the offer.
export function isBenefitOnlyTitle(value = '') {
  const title = stripSlackEmojiCodes(value).replace(/\p{Extended_Pictographic}|\uFE0F/gu, '').trim();
  return /^\d+(?:[,.]\d+)?\s*(?:%|prozent)\s+(?:weniger|g(?:ü|ue)nstiger)[.!]*$/iu.test(title)
    || /^(?:(?:jetzt|bis zu|ab)\s+)?(?:\d+(?:[,.]\d+)?\s*(?:%|prozent|€|euro)\s*(?:rabatt|sparen|ersparnis|preisvorteil)?|[12]\s*\+\s*1(?:\s+gratis)?|gratis|kostenlos)(?:\s+(?:mit|für|fuer)\s+.+)?[.!]*$/iu.test(title);
}

const perCustomerOrOrder = '(?:pro|je) (?:rechnung|bestellung|einkauf|person|haushalt)';
const singleVoucher = '(?:nur |maximal |höchstens )?(?:ein|1) (?:gutschein|coupon)';
const voucherLimitTitle = new RegExp(
  `^(?:${perCustomerOrOrder} (?:(?:kann|darf) ${singleVoucher} (?:eingelöst|verwendet) werden`
    + `|ist ${singleVoucher} einlösbar|(?:gilt )?${singleVoucher}(?: einlösbar)?)`
    + `|${singleVoucher} ${perCustomerOrOrder}(?: einlösbar)?)$`, 'iu');

// A standalone redemption condition can come from the source without naming the deal.
export function isConditionOnlyOfferTitle(value = '') {
  const title = stripSlackEmojiCodes(String(value || '').replace(/\p{Extended_Pictographic}|\uFE0F/gu, ' ')).replace(/\s*[.!]+$/, '');
  return voucherLimitTitle.test(title)
    || /^nicht mit anderen (?:rabatten|aktionen|gutscheinen)(?: (?:oder|und) (?:rabatten|aktionen|gutscheinen))? kombinierbar$/iu.test(title)
    || /^nur (?:gültig )?(?:bei (?:abholung|lieferung)|für (?:neukunden|mitglieder))$/iu.test(title);
}

// Bind the benefit to its grammatical object. An included drink, a hashtag
// or a second menu item mentioned elsewhere does not identify a 1+1 product.
const bogoProducts = [
  ['All You Can Eat & Drink Buffet', /all[ -]+you[ -]+can[ -]+eat\s*(?:&|und|and)\s*drink[ -]+buffet/i],
  ['Buffet', /buffets?/i], ['Pizza', /pizz(?:a|as|en)/i], ['Burger', /burgers?/i],
  ['Döner', /d(?:ö|oe)ners?/i], ['Kebap', /keba[bp]s?/i], ['Eis', /eis/i],
  ['Sushi', /sushi/i], ['Gebäck', /geb(?:ä|ae)ck/i], ['Ramen', /ramen/i],
  ['Bowl', /bowls?/i], ['Kaffee', /kaffees?/i], ['Getränk', /getr(?:ä|ae)nk(?:e)?|drinks?/i],
];
const productPattern = bogoProducts.map(([, pattern]) => pattern.source).join('|');
const titleProduct = new RegExp(`^1\\s*\\+\\s*1[ -]+(${productPattern})(?=$|[ :])`, 'iu');
const statedProduct = new RegExp(`(?:\\b1\\s*\\+\\s*1[ -]+(?:auf\\s+)?|\\bgilt\\s+für\\s+(?:unser(?:e[ns]?)?\\s+|das\\s+|die\\s+)?)(${productPattern})(?=$|[\\s.!?,;✅])`, 'giu');
const labelFor = value => bogoProducts.find(([, pattern]) => new RegExp(`^(?:${pattern.source})$`, 'iu').test(value))?.[0];

export function explicitBogoProduct(source = '') {
  const text = stripSlackEmojiCodes(source);
  if ([...text.matchAll(/\b1\s*\+\s*1\b/gu)].length !== 1 || /\b(?:nicht|kein\w*|statt|vorbei|abgelaufen|oder|wahlweise|zusätzlich|außerdem|ausgenommen|außer)\b/iu.test(text)
    || /\b(?!1\s*\+\s*1\b)\d+\s*\+\s*\d+\b/u.test(text)) return '';
  const products = new Set();
  for (const match of text.matchAll(statedProduct)) {
    if (/^gilt/iu.test(match[0]) && !/\b(?:eine Person zahlt,? die zweite (?:isst und trinkt|isst|trinkt) gratis)\s*[✅.!]?\s*$/iu.test(text.slice(0, match.index))) continue;
    const after = text.slice(match.index + match[0].length);
    // Keep compound offers (e.g. "1+1 Pizza und Burger") and variants out of
    // this narrow editor. A complete noun must end at a clause or condition.
    if (!/^(?:$|\s*(?:[.!?;✅📍]|,\s*(?:nur|vom|am|bis|mit)\b)|\s+(?:bei|nur|mit|vom|am|bis|für)\b)/iu.test(after)) return '';
    products.add(labelFor(match[1]));
  }
  return products.size === 1 ? [...products][0] : '';
}

export function bogoTitleMismatch(title, source) {
  const displayed = String(title || '').match(titleProduct);
  if (!displayed) return '';
  const suffix = String(title).slice(displayed[0].length);
  if (suffix && !/^ (?:bei|nur|mit|für|vom|am|bis)\b/iu.test(suffix)) return '';
  const product = explicitBogoProduct(source);
  const label = labelFor(displayed[1]);
  if (!product || product === label || product.endsWith(' Buffet') && label === 'Buffet') return '';
  return product;
}

// Only replace a generated bare title. Preserve any individually stated
// qualifiers for the editor and final source check.
export function correctedBogoTitle(deal, source) {
  const product = bogoTitleMismatch(deal.title, source);
  if (!product) return '';
  const match = deal.title.match(titleProduct);
  const suffix = deal.title.slice(match[0].length);
  if (suffix && suffix !== ` bei ${deal.brand}`) return '';
  const offer = `1+1 ${product}`;
  return offer.length + suffix.length > 50 ? offer : offer + suffix;
}

// A menu heading or discovery tag is not evidence of a venue name.
export function isMenuLabel(value = '') {
  return /^(?:(?:wochen|mittags?|tages|abend|frühstücks?)[\s-]*men(?:ü|ue|u)|men(?:ü|ue|u)preis|mittagstisch|mittagessen|lunch[\s-]*(?:menu|special)|daily[\s-]*menu)$/iu
    .test(String(value).normalize('NFC').trim());
}

export function hasPlaceholderMerchant(value = '') {
  const suffix = String(value).match(/\s+bei\s+([^!?.]+)[!?.]*$/iu)?.[1]?.trim();
  return Boolean(suffix && (isMenuLabel(suffix) || /^(?:Instagram|TikTok|Facebook|Meta Anzeige|Community Fund)$/iu.test(suffix)));
}

// Keep a drink in the context of its actual price list. A menu heading
// alone (especially in a hashtag) cannot prove a mandatory purchase.
export function menuPriceHeading(source = '') {
  const text = String(source).normalize('NFC').replace(/#[\p{L}\p{N}_-]+/gu, ' ');
  const label = text.match(/(?<![\p{L}\p{N}])((?:wochen|mittags?|tages|abend)[ -]*men(?:ü|ue|u))(?!\p{L})/iu);
  if (!label || !/men(?:ü|ue|u)preis\s*[:–-]?\s*(?:€\s*\d|\d{1,3}(?:[.,]\d{1,2})?\s*(?:€|eur\b|euro\b))/iu.test(text)
    || /\b(?:ohne|unabhängig|separat|ausgenommen|kein|statt|außerhalb)\b/iu.test(text)) return '';
  return label[1][0].toUpperCase() + label[1].slice(1);
}

export function foodPriceTitle(price, brand, source) {
  const heading = ['coffee', 'drink'].includes(price.productKind) ? menuPriceHeading(source) : '';
  const offer = price.product + ' um ' + String(price.amount).replace('.', ',') + ' €';
  const core = heading ? heading + ' · ' + offer : 'Preis-Tipp: ' + offer;
  const suffix = brand && !/^[@#]/.test(brand) && !hasPlaceholderMerchant(core + ' bei ' + brand)
    ? ' bei ' + brand : '';
  return heading && core.length + suffix.length > 50 ? core : core + suffix;
}

export function needsSourceBackedTitle(value = '', originalSource = '') {
  const title = String(value || '').replace(/\s+/g, ' ').trim();
  return title.length > 50 || !title || Boolean(bogoTitleMismatch(title, originalSource))
    || /^1\s*\+\s*1(?:[- ]Angebot)? bei /iu.test(title) || isBenefitOnlyTitle(title) || isConditionOnlyOfferTitle(title)
    || /^(?:Instagram|TikTok|Community[- ]Deal)|gemeinsam schmeckt|jetzt sichern|mega deal/i.test(title);
}

// Check the text itself, independent of the preferred 50-character target.
// A complete 51–60 character proposal can retain important offer conditions.
export function isIncompleteLiveTitle(value = '', originalSource = '') {
  const title = stripSlackEmojiCodes(value || '').normalize('NFC');
  if (!title || /(?:\.{3}|…|[,;:&/]|\s\+|\p{L}-|\s[–—-])$/u.test(title)
    || /\([^)]*$/u.test(title)
    || /(?:^|\s)(?:und|oder|für|mit|ohne|ab|bis|bei|beim|auf|von|vom|zu|zum|zur|im|wenn|falls|nur|statt|der|die|das|den|dem|ein|eine|einer|einem|einen)$/iu.test(title)) return true;

  // Only identify a cut word or unfinished condition when the original
  // contains the whole prefix. Never use a similar phrase to complete it.
  if (!originalSource || title.length < 12 || !/\p{L}$/u.test(title)) return false;
  const source = stripSlackEmojiCodes(originalSource).normalize('NFC').toLowerCase();
  const prefix = title.toLowerCase();
  const start = source.indexOf(prefix);
  if (start < 0 || (start > 0 && /[\p{L}\p{N}]/u.test(source[start - 1]))) return false;
  const rest = source.slice(start + prefix.length);
  return /^\p{L}/u.test(rest)
    || (/\b(?:wenn|falls)\s/iu.test(title) && /^ (?:bestellen|kaufen|konsumieren|einlösen|bezahlen)\b/u.test(rest));
}

// Quality check for a proposed publication, independent of the softer
// 50-character editorial target. A reason is never permission to reword a deal.
export function publicationTitleIssue(deal) {
  const title = typeof deal?.title === 'string' ? stripSlackEmojiCodes(deal.title).normalize('NFC') : '';
  if (!title || !/[\p{L}\p{N}]/u.test(title)) return 'missing-title';
  if (/^deal$/iu.test(title) || deal.brand && title === String(deal.brand).trim() + ' Deal') return 'placeholder-title';
  if (isIncompleteLiveTitle(title) || [deal.metaGraphCaption, deal.caption, deal.evidence?.textSample]
    .some(source => typeof source === 'string' && source && isIncompleteLiveTitle(title, source))) return 'incomplete-title';
  if (isSocialInstructionTitle(title) || /(?:^|\s)[#@][\p{L}\d_.]+|https?:\/\/|(?:^|\s)\*Empfehlung\b|\b(?:link in bio|jetzt kommentieren)\b/iu.test(title))
    return 'social-title';
  if (isConditionOnlyOfferTitle(title)) return 'condition-only-title';
  if (isBenefitOnlyTitle(title)) return 'benefit-only-title';
  if (hasPlaceholderMerchant(title)
    || /^(?:geteilter deal-link|neuer deal|angebot des tages|aktion des tages|community[- ]deal|instagram-angebot|unbekannt|k\.?\s?a\.?)[.!]*$/iu.test(title))
    return 'placeholder-title';
  return [...title].length > 60 ? 'title-too-long' : '';
}

// Live review only. These hints never supply a missing product or authorize a change.
export function needsLiveTitleRepair(value = '', originalSource = '') {
  const title = stripSlackEmojiCodes(value || '').replace(/\p{Extended_Pictographic}|\uFE0F/gu, '').trim();
  return needsSourceBackedTitle(value, originalSource) || isIncompleteLiveTitle(title, originalSource)
    || hasPlaceholderMerchant(title)
    || (/^Preis-Tipp:\s*(?:Espresso|Kaffee|Cappuccino|Latte|Coffee|Matcha|Limonade|Ayran|Saft|Softdrink|Smoothie)\s+/iu.test(title)
      && Boolean(menuPriceHeading(originalSource)))
    || /^1\s*\+\s*1(?:[ –-]+(?:aktion|angebot|deal|gratis))?(?:[ :–-]+bei\b.*|[.!]*)$/iu.test(title)
    || /^(?:geteilter deal-link|neuer deal|angebot des tages|aktion des tages)[.!]*$/iu.test(title);
}

// Rewrite only complete, evidenced patterns. Unknown or ambiguous copy stays for review.
export function polishOfferTitle(value = '', description = '') {
  const original = String(value).trim();
  const text = stripSlackEmojiCodes(original)
    .replace(/^[🎉🔥📣\s\uFE0F]+/u, '')
    .replace(/\s+/g, ' ').trim();
  if (text.length > 110 || isPromotionalIntro(text)) {
    const concise = concreteFoodOfferTitle(description);
    if (concise) return concise;
  }
  const comparison = text.replace(/\p{Extended_Pictographic}|\uFE0F/gu, '').trim()
    .match(/^(?:nur\s+)?(\d+(?:[,.]\d{1,2})?)\s*€\s+statt\s+(\d+(?:[,.]\d{1,2})?)\s*€[!.]*$/iu);
  if (comparison && !/\b(?:ab\s+\d|mindest\w*|neukunden?|bei\s+(?:kauf|bestellung|einem\s+einkauf)|mit\s+(?:code|coupon|gutschein))\b/iu.test(description)) {
    const products = [...description.matchAll(/\bUnsere?\s+([\p{L}\p{N}][\p{L}\p{N} '-]{1,45}?)(?:\s*[–—-]\s*[^.!?()]{1,70})?\s*\((\d+\s*(?:g|kg|ml|l))\)\s+gibt(?:[’']s|\s+es)/giu)];
    const prices = [...description.matchAll(/(\d+(?:[,.]\d{1,2})?)\s*€\s+statt\s+(\d+(?:[,.]\d{1,2})?)\s*€/giu)];
    if (products.length === 1 && prices.length === 1 && prices[0][1] === comparison[1] && prices[0][2] === comparison[2]) {
      return `${products[0][2]} ${products[0][1].trim()}: ${comparison[1]} € statt ${comparison[2]} €`;
    }
  }
  const translated = text.match(/^([^:!\n]{2,60}):\s*\d{1,2}% off, now (\d+(?:[,.]\d{1,2})?) € instead of (\d+(?:[,.]\d{1,2})?) €, for (\d+) persons(?: \([\d,.]+ € per person\))?$/u);
  if (translated) return `${translated[1]}: ${translated[2]} € statt ${translated[3]} € für ${translated[4]} Personen`;
  if (isSocialInstructionTitle(text)
      && /\b(?:die\s+)?zweite Pizza übernehmen wir[.!]/iu.test(description)
      && /\b(?:die\s+)?günstigere Pizza ist gratis[.!]/iu.test(description)
      && /\bGutschein\b/iu.test(description)) {
    return 'Zweite Pizza gratis mit Gutschein';
  }
  const opening = text.match(/^GRAND OPENING AM (\d{2}\.\d{2}\.\d{4})\s+Wir feiern Neueröffnung und die ersten (\d+) Personen essen GRATIS[!.]*$/iu);
  if (opening) return `Gratis Essen für die ersten ${opening[2]} Personen am ${opening[1]}`;
  const bonus = text.match(/^Zu jedem (Döner|Kebap|Burger) gibt[’']?s (?:ein(?:en)? )?(?:leckeres? )?(Tiramisu|Ayran) gratis[!.]*$/iu);
  if (bonus) {
    const product = bonus[1][0].toUpperCase() + bonus[1].slice(1).toLowerCase();
    const extra = bonus[2][0].toUpperCase() + bonus[2].slice(1).toLowerCase();
    return `Gratis ${extra} zu jedem ${product}`;
  }
  let candidate = text;
  if (/\bWo\??\s*:/iu.test(description)) candidate = candidate.replace(/\s+Wo\??$/iu, '');
  candidate = candidate.replace(/^(?:große|grosse|mega|tolle) Aktion\s*:\s*/iu, '');
  // A dangling word is not a license to invent the missing end of a sentence.
  if (/\b(?:wo|und|oder|mit|für|ab|bis|nur|bei)$/iu.test(candidate)) return original;
  if (candidate !== text && concreteFoodOfferTitle(candidate) === candidate) {
    return candidate.replace(/\bGRATIS\b/g, 'gratis').replace(/\b([12])\s*\+\s*1\b/g, '$1+1');
  }
  // Keep meaningful symbols such as a plus sign between quantities unchanged.
  return text || original;
}

export function concreteFoodOfferTitle(value = '') {
  const text = stripSlackEmojiCodes(value).replace(/\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F/gu, ' ');
  const sentences = text.split(/[!?;\n]|(?<!\d)\.(?=\s|$)/u);
  for (const raw of sentences) {
    const sentence = raw.trim().replace(/\b(?:unglaubliche|unschlagbare)\s+(?=\d)/gi, '').replace(/(\d)\s*€/g, '$1 €').replace(/\s+/g, ' ');
    if (!sentence || sentence.length > 110 || isPromotionalIntro(sentence) || isSocialInstructionTitle(sentence)) continue;
    if (!/\b(?:döner|doner|kebap|kebab|pizza|burger|wrap|dürüm|köfte|kaffee|coffee|latte|matcha|espresso|eis|eiskaffee|sushi|bowl|frühstück|getränk|drink|ayran|kuchen|cheesecake)\b/i.test(sentence)) continue;
    if (!/\d+(?:[,.]\d{1,2})?\s*(?:€|euro\b)|\b(?:gratis|kostenlos)\b|\b[12]\s*\+\s*1\b/i.test(sentence)) continue;
    if (/\b(?:nicht|kein|keine|vorbei|abgelaufen|statt|früher)\b/i.test(sentence) || /[=,:-]$/.test(sentence)) continue;
    return sentence;
  }
  if (!/\b(?:nicht|kein\w*|statt|früher|abgelaufen)\b/iu.test(text)) {
    const prices = [...text.matchAll(/(?:^|[^\p{L}])((?:(?:[cç]i[gğ]k[öo]fte)[- ]+)?(?:wrap|döner|kebap|kebab|kaffee|cappuccino|pizza))\s+(?:für|fuer|um|for)\s+(?:nur\s+)?(\d+(?:[,.]\d{1,2})?)\s*€/giu)];
    const unique = [...new Set(prices.map(m => `${m[1]} um ${m[2]} €`))];
    if (unique.length === 1) return unique[0];
  }
  return '';
}
// Drafts only. Match complete clauses in a verified original, never a clipped
// headline or an AI summary. Keep separate prices separate. An absent currency
// cannot be borrowed from another offer in the same post.
export function structuredOfferTitle(source) {
  if (typeof source !== 'string' || source.length > 2000) return null;
  const text = source.replace(/\s+/gu, ' ').trim();
  if (/https?:|[<>]|\b(?:abgelaufen|ausverkauft|beendet|vorbei|repost|sold out|nicht mehr|kein\w*|früher|stattdessen|bisher|nur solange|ausgenommen|statt|mindest\w*|neukunden?|mitglieder|exklusiv|code|app)\b/iu.test(text)) return null;

  // Coupon cards: keep the strict lower bound, all portions, the volume and
  // the coupon requirement. Price, product and wording may vary by campaign.
  const menu = text.match(/^((Lachsfilet|Seelachsfilet|Fischfilet|Hühnerfilet|Hähnchenfilet|Schnitzel|Backfisch|Burger)( vom Grill)? & Beilage \+ 1 Softdrink (0,[1-9]) l: Mehr als ([1-9]\d?) % Rabatt (?:Gutschein|Coupon))\.(?: |$)/u);
  if (menu) {
    const [,quote,item,,volume,percent] = menu;
    return { title: `${item}, Beilage, 1 Softdrink ${volume}l: mehr als ${percent}% (Coupon)`, quote };
  }

  // Never absorb a second price (for example a separate student offer)
  // into the tasting set. Accept only an explicit, fully delimited next offer.
  const tasting = text.match(/(?:^| )((?:Tasting Special|Probierangebot|Probieraktion): ([2-9]) Mini[ -](Bowls|Becher|Portionen) für ([1-9]\d?,\d\d)( ?€)?)(?:[.!])?(?: Schüleraktion: [1-9]\d?,\d\d ?€ für 1 Mini[ -](?:Bowl|Becher|Portion)[.!]?)?(?: #[\p{L}\d_]+)*$/iu);
  if (tasting) {
    const products = [...text.slice(0, tasting.index).matchAll(/\b(Grießbrei|Milchreis|Porridge|Speiseeis|Frozen Yogurt)\b/giu)];
    if (products.length !== 1 || /\b(?:nicht|heute|jetzt|nur|ab|bis|beim|wenn|mit|für|gutschein|coupon|follower)\b|[€%]/iu.test(text.slice(0,tasting.index))) return null;
    const [,quote,count,unit,price,currency] = tasting;
    return { title: `${products[0][1]}-Tasting: ${count} Mini-${unit} für ${price}${currency ? ' €' : ''}`, quote };
  }

  // A location after the clock is not another price. Keep the two variants
  // paired with their amounts and give the verifier the FULL caption below.
  const pair = text.match(/^((?:[\p{L}]*aktion|Angebot) für Schüler(?: und Schülerinnen)?[!: ]+[\p{Extended_Pictographic}\uFE0F ]*(?:Hühner|Hähnchen)[ -]Döner (?:nur )?([1-9]\d?,\d\d) ?€[\p{Extended_Pictographic}\uFE0F ,]+Steak[ -]Döner (?:nur )?([1-9]\d?,\d\d) ?€[\p{Extended_Pictographic}\uFE0F ,]+ab ([01]?\d|2[0-3]):00)(?: 📍[\p{L}. ,\d-]{4,80})?(?: 👉Nur für unsere Follower!)?(?: #[\p{L}\d_]+)*$/iu);
  if (pair) {
    const [,quote,chicken,steak,hour] = pair;
    const title = /Nur für unsere Follower/iu.test(text)
      ? `Schüler-Döner ab ${hour} Uhr für Follower: Huhn ${chicken}€/Steak ${steak}€`
      : `Döner für Schüler ab ${hour} Uhr: Huhn ${chicken} €, Steak ${steak} €`;
    return { title, quote };
  }
  // Plain price headlines are often followed by a truncated address or
  // a hashtag trail. Keep the original complete clause, never clip by length.
  const first = text.match(/^([\p{Lu}][\p{L}\d -]{2,38} (?:für|um|ab|nur) [1-9]\d?,\d\d ?€)(?:[.!])?(?: 📍[\p{L}. -]{2,54} \d{1,4}, 1\d{3} Wien)?(?: #(?:wien|vienna|food|deal|angebot))*$/u);
  if (first && !/\b(?:follower|statt|vorher)\b/iu.test(text)) {
    return { title: first[1].replace(/(\d)€$/u,'$1 €'), quote: first[1] };
  }
  return null;
}
