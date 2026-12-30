import { getNonOfferContentReason, getNonGuaranteedPromotionReason, conditionalPrize } from './promotion-quality-utils.js';
import { locationConflictReason } from './deal-factual-guards.js';
import { isKitchenApplianceOffer } from './category-utils.js';
import { graphFoodPriceOffer } from './instagram-food-price-offers.js';

function normalize(value) {
  return String(value || '').toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue').replace(/ß/g, 'ss').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/#[\p{L}\p{N}_]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function offerText(value) {
  if (!value || typeof value !== 'object') return normalize(value);
  // Merchant names, addresses and whole-page menus are not the promoted product.
  return normalize([value.title, value.description, value.promotionEvidence].filter(v => typeof v === 'string').join('\n'));
}

export const VORTEILSCLUB_REJECTION = 'vienna-vorteilsclub';
const viennaClubSource = /^(?:vienna-food-benefits|vorteilsclub[- ](?:wien|der stadt wien))$/i;
const viennaClubAccount = /^@?vorteilsclub\.wien$/i;
const viennaClubDomain = /(?:^|[\s<([{:])(?:https?:\/\/)?(?:www\.)?vorteilsclub\.wien\.at(?=$|[/?#\s)\]>,!;]|\.(?=\s|$))/i;
const viennaClubProfile = /^https?:\/\/(?:www\.|m\.)?(?:instagram\.com\/@?vorteilsclub\.wien(?:\/(?:p|reels?|tv)\/[a-z\d_-]{5,32})?|facebook\.com\/vorteilsclub\.wien|tiktok\.com\/@vorteilsclub\.wien(?:\/video\/\d{12,24})?)\/?(?:[?#].*)?$/i;
const viennaClubName = /\b(?:vorteilsclubs?\s+(?:der|von der)\s+stadt\s+wien|stadt\s+wien[- ](?:vorteilsclub|vorteilskarte)|vorteilsclubs?[- ]wien(?![ -]?mobil))\b/i;
const viennaClubTag = /(?:^|[^\p{L}\p{M}\p{N}_.@#\/=-])#vorteilsclubwien(?![\p{L}\p{M}\p{N}_])/iu;
const clubMembership = /\b(?:vorteilsclub[-\s]+mitglied\w*|mitglied(?:schaft|skarte|ern?|sausweis)\w*|vorteilsclub[-\s]*(?:karte|app))\b/i;

function viennaClubText(value) {
  const text = value.replace(/\s+/gu, ' ').trim();
  return viennaClubDomain.test(text) || viennaClubProfile.test(text) || viennaClubAccount.test(text) || viennaClubName.test(text)
    || (viennaClubTag.test(text) && clubMembership.test(text));
}

export function isVorteilsclubDeal(value) {
  if (typeof value === 'string') return viennaClubText(value);
  if (!value || typeof value !== 'object') return false;
  // The original private submission survives enrichment and Slack edits. Its
  // exclusion cannot be cleared by replacing the displayed title or URL.
  if (value.originSource === 'community-submission' && value.submittedContent
      && isVorteilsclubDeal({ ...value.submittedContent, submittedContent: undefined })) return true;
  const sources = [value.source, value.originSource, value.sourceKey, value.auditSource, value.sourceLabel, value.evidence?.source];
  if (sources.some(source => typeof source === 'string' && viennaClubSource.test(source.trim()))
      || /^(?:benefit-vienna-food-|vorteilsclub-wien(?:$|[-:]))/i.test(value.id || '')) return true;
  const accounts = [value.ownerUsername, value.username, value.instagramHandle, value.instagramUsername,
    value.sourceAccount, value.profileAccount, value.accountUsername, value.owner?.username, value.evidence?.username];
  if (accounts.some(account => typeof account === 'string' && viennaClubAccount.test(account.trim()))) return true;
  const links = [value.url, value.sourceUrl, value.profileUrl, value.evidence?.sourceUrl];
  if (links.some(link => typeof link === 'string' && viennaClubText(link))) return true;
  return viennaClubText([
    value.brand, value.provider, value.title, value.description, value.text, value.caption, value.metaGraphCaption,
    value.originalCaption, value.promotionEvidence, value.redemptionConditions,
    value.membershipRequired, value.membership, value.terms,
    value.evidence?.caption, value.evidence?.textSample, value.evidence?.membershipRequired,
  ].filter(part => typeof part === 'string').join('\n'));
}

const ALCOHOL = '(?:(?:frei|weizen|weiss|fass|flaschen|dosen|zwickl|lager|craft|maerzen|stark|hell|dunkel|pils|oktoberfest)?biere?n?|frizzante|schaumwein|gluehmost|beers?|spritzer|spritz(?:getraenke?)?|aperol|campari|wein(?:e|verkostung)?|rotwein|weisswein|wines?|cuvees?|prosecco|rosecco|sekt|champagner|champagne|cocktails?|martinis?|shots?|longdrinks?|vodka|wodka|gin|rum|havana club (?:especial )?[0-9]{1,2}y|whisk[ey]+|tequila|likoer|schnaps|spirituosen|radler|gluehwein)';
const ALCOHOL_PATTERN = new RegExp(`\\b${ALCOHOL}\\b`, 'i');
const NON_ALCOHOLIC = '(?:alkoholfrei(?:e[rmns]?)?|alcohol[- ]free|non[- ]alcoholic|0[.,]0\\s*%)';
const FOOD = /\b(?:essen|speisen?|gerichte?|food|mahlzeiten?|mittagessen|restaurants?|getraenke?|pizza|burger|kebap|kebab|doener|dueruem|falafel|schnitzel|pasta|nudeln|noodles|ramen|sushi|bowls?|sandwich|wraps?|pommes|menue|mittagsmenue|lunch|brunch|fruehstueck|buffet|croissant|brot|semmel|gebaeck|backwaren|krapfen|topfen|kuchen|torte|desserts?|tiramisu|baklava|eis|gelato|kaffee|coffee|espresso|cappuccino|melange|kakao|latte|matcha|tee|tea|boba|ayran|limonade|softdrinks?|mocktails?|saefte|saft|smoothies?)\b/i;
const BENEFIT = /\b(?:gratis|kostenlos\w*|kostenfrei|free|rabatt|discount|guenstiger|billiger|geschenkt|coupon|gutschein)\b|\b1\s*\+\s*1\b|\d+\s*%/i;
const PROFESSIONAL = /\b(?:coaching|teamcoaching|erstgespraech|beratung|besichtigung\w*|entruempelung\w*|raeumung\w*|musterwohnungsraeumung|wohnungen?|wohnmesse|immobilien|buwog|webdesign|webseiten?[- ]check|seo[- ]check|reservierungssoftware|buchungssoftware|reservierungssystem|b2b)\b/i;

export function getNonConsumerOfferRejection(value) {
  const text = offerText(value);
  // Require all three signals in one original. A word like "Stempelkarte" or
  // a price-free digital loyalty card is not evidence of a software sale.
  const toolSources = typeof value === 'object' && value
    ? [value.description, value.metaGraphCaption, value.caption, value.originalCaption, value.evidence?.textSample] : [value];
  if (toolSources.some(source => {
    if (typeof source !== 'string') return false;
    const body = normalize(source);
    const tool = /\b(?:digital\w*\s+(?:stempel|treue|kunden)karten?|loyalty\s+(?:software|platform|app)|kundenbindungssoftware)\b/u;
    const audience = /\b(?:(?:deine?|eure?|ihre?)\s+(?:stammgaeste?|stammgast|gaeste|kunden|stammkunden|imbiss|lokal)|welches?\s+(?:kaffeehaus|lokal|cafe|restaurant)\b.{0,65}\bbraucht|wir\s+gestalten\s+dir\s+deine\s+eigene\s+karte|(?:restaurant|cafe|shop)\s+owners?)\b/u;
    const trial = /\b(?:\d+\s+(?:tage|wochen|monate)\s+(?:lang\s+)?(?:gratis|kostenlos)\s+(?:testen|ausprobieren)|(?:start|try)\s+(?:your\s+)?(?:\d+[- ]day\s+)?free\s+trial)\b/u;
    return tool.test(body) && audience.test(body) && trial.test(body) && !independentFoodClause(source);
  })) return 'business-lead-generation';
  const merchantMediaAudience = /\b(?:for\s+(?:vienna\s+)?(?:restaurants|bars|cafes|hotels)|fuer\s+(?:wiener\s+)?(?:restaurants|lokale|gastronomen)|restaurantbetreiber)\b/.test(text);
  const mediaService = /\b(?:reels?|edited\s+photos|bearbeitete\s+fotos|videoproduktion|werbevideos?|marketingpaket)\b/.test(text);
  const foodPerk = /\b(?:gratis|kostenlos\w*|free)\s+(?:kaffee|coffee|pizza|burger|essen|menue)\b|\b(?:kaffee|coffee|pizza|burger|essen|menue)\s+(?:gratis|kostenlos\w*|free)\b/.test(text)
    || /\b(?:\d{1,2}\s*%\s*(?:rabatt\s+)?(?:auf|off)|1\s*\+\s*1)\s+(?:(?:alle|unsere|the|our)\s+)?(?:speisen|essen|pizza|burger|kaffee|coffee|menues?|mocktails?)\b/.test(text);
  if (merchantMediaAudience && mediaService && BENEFIT.test(text) && !foodPerk) return 'business-lead-generation';
  const partnerRecruitment = /\b(?:partnerplaetze|partnerplatz|partner\s+in\s+wien)\b/.test(text)
    && /\b(?:handwerker|dienstleister|unternehmer|je\s+branche)\b/.test(text)
    && /\b(?:einrichtung|monatlich|netto\s*\/\s*monat)\b/.test(text);
  if (partnerRecruitment && !foodPerk) return 'business-lead-generation';
  const tradeAudience=/\b(?:fuer\s+(?:betriebe|installateure|elektriker|handwerksbetriebe)|(?:ihrem|ihren|eurem|euer)\s+betrieb|for\s+(?:businesses|plumbers|electricians))\b/.test(text);
  const jobMarketplace=/\b(?:provision|grundgebuehr|servicegebuehr|serviceabo|offene\s+auftraege|auftraege\s+(?:ansehen|finden)|commission|service\s+fee)\b/.test(text)
    && /\b(?:registrieren|registrierung|auftraege|auftrag|register|sign\s+up)\b/.test(text);
  // Free business registration or waived acquisition fees are not offers for
  // app users. Do not exclude a separate concrete food perk for tradespeople.
  if(tradeAudience && jobMarketplace && !FOOD.test(text))return 'business-lead-generation';
  const businessTool = /\b(?:software|saas|stempelkarten?|treuekarten?|kaffeestempel|loyalty\s+(?:app|software|platform|system)|kundenbindungs(?:system|software|tool))\b/.test(text);
  const merchantAudience = /\b(?:ihre[nenmrs]*\s+(?:gaeste|kunden|kundinnen)|your\s+(?:guests|customers)|(?:cafe|restaurant|shop)\s+owners?|fuer\s+(?:gastronomen|geschaeftsinhaber|cafe-betreiber))\b/.test(text);
  const exampleReward = /\b(?:z\.\s*b\.|zum\s+beispiel|beispielsweise|e\.\s*g\.|for\s+example|such\s+as)[^!?;]{0,100}\b(?:gratis|kostenlos\w*|free|geschenkt)\b/.test(text);
  const toolSalesPitch = /\b(?:einsatzbereit|demo\s+(?:buchen|anfragen)|jetzt\s+testen|start\s+(?:your\s+)?free\s+trial|book\s+a\s+demo|kundenbindung\s+steigern)\b/.test(text);
  // Concrete food words in a hypothetical reward do not turn software sales
  // copy into a cafe offer. Consumer loyalty cards have no merchant sales pitch.
  if (businessTool && merchantAudience && (exampleReward || toolSalesPitch)) return 'illustrative-business-reward';

  const amount = '\\d{1,3}(?:[.,]\\d{1,2})?';
  const euro = `(?:(?:€|\\beur)\\s*${amount}|${amount}\\s*(?:€|eur\\b|euro\\b))`;
  const surcharge = new RegExp(`${euro}\\s*(?:more|extra|additional|mehr|aufpreis|zuschlag)\\b(?!\\s+(?:rabatt|discount|sparen|ersparnis))|\\b(?:aufpreis|zuschlag|surcharge)\\s*(?:(?:von|nur|of|only)\\s+)?${euro}`, 'i');
  if (!surcharge.test(text)) return '';

  // Saved captions can retain a genuine discount cut off in the display copy.
  // Such mixed posts are not pure upsells; the ordinary approval checks remain.
  const sourceText = value && typeof value === 'object'
    ? normalize([value.metaGraphCaption, value.originalCaption, value.caption, value.evidence?.offerDateSignal]
      .filter(part => typeof part === 'string').join('\n')) : '';
  const benefitText = `${text} ${sourceText}`
    .replace(/\b(?:gluten|sugar|lactose|dairy|alcohol|caffeine|cruelty|plastic|smoke|tax|risk|fat|nut|gmo)[- ]free\b/g, '')
    .replace(/\b(?:kein\w*|ohne|no|not)\s+(?:\d{1,2}\s*%\s*)?(?:rabatt|discount|gratis|free)\b/g, '');
  const quantifiedSaving = /\b\d{1,2}\s*%\s*(?:rabatt|discount|off|guenstiger|billiger|weniger|auf)\b|\b(?:rabatt|discount)\s*(?:von\s+)?\d{1,2}\s*%/.test(benefitText)
    || new RegExp(`\\b(?:save|spare?n?|ersparnis|rabatt|discount)\\s*(?:von\\s+)?${euro}`, 'i').test(benefitText)
    || /\bearly[ -]?bird\b.{0,30}[-−]\s*\d{1,2}\s*%/.test(benefitText);
  const promotionalPrice = benefitText.split(/[.!?](?=\s|$)|[;\n]+/).some(clause => !surcharge.test(clause)
    && new RegExp(`\\b(?:sonderpreis|spezialpreis|aktionspreis|special\\s+price)\\b.{0,35}?${euro}`, 'i').test(clause));
  const freeProduct = /\b(?:gratis|kostenlos\w*|free)\s+(?:[a-z-]+\s+){0,2}(?:kaffee|coffee|espresso|pizza|burger|essen|food|dessert|getraenk|drink|eintritt|entry|admission|tickets?|upgrade)\b|\b(?:kaffee|coffee|espresso|pizza|burger|dessert|getraenk|drink)\s+(?:gratis|kostenlos\w*|free)\b/.test(benefitText);
  const bogo = /\b(?:1\s*[+&]\s*1|2\s*(?:fuer|for)\s*1|bogo)\b/.test(benefitText);
  const euroAmount = `(?:€\\s*(${amount})|(${amount})\\s*(?:€|eur\\b|euro\\b))`;
  const priceReduction = [...benefitText.matchAll(new RegExp(`${euroAmount}\\s*(?:statt|instead\\s+of)\\s*${euroAmount}`, 'g'))]
    .some(match => {
      const current = Number((match[1] || match[2]).replace(',', '.'));
      const previous = Number((match[3] || match[4]).replace(',', '.'));
      return current > 0 && current < previous;
    });
  // "Only 25 EUR more" is a surcharge, but a separate real discount in the
  // same post still belongs in review (for example a discounted duo ticket).
  return quantifiedSaving || promotionalPrice || freeProduct || bogo || priceReduction ? '' : 'paid-upsell-without-saving';
}

function withoutAlcoholFreeProducts(text) {
  return text
    .replace(/\b(?:ingwer|ginger|vitamin|immunity|kurkuma|turmeric|wheatgrass)[- ]shots?\b/gi, ' nonalcoholicproduct ')
    .replace(/\b(?:espresso|coffee|kaffee)[- ]shots?\b/gi, ' coffee ')
    .replace(/\b(?:camera|photo|food)[- ]shots?\b|\bshots?\s+of\b/gi, '')
    .replace(/\b(?:komm(?:t|en)?|schau(?:t|en)?)\s+(?:(?:gerne?|doch|mal|heute)\s+){0,3}rum\b/gi, '')
    .replace(new RegExp(`\\b(?:ausgenommen|ohne|except|excluding)\\s+${ALCOHOL}(?:\\s*(?:,|und|oder|and|or|/|&)\\s*${ALCOHOL})*\\b`, 'gi'), '')
    .replace(new RegExp(`\\b${NON_ALCOHOLIC}\\s+${ALCOHOL}\\b`, 'gi'), ' nonalcoholicproduct ')
    .replace(new RegExp(`\\b${ALCOHOL}\\s*[(,:-]?\\s*(?:${NON_ALCOHOLIC}|ohne alkohol)(?:\\b|(?<=%))\\)?`, 'gi'), ' nonalcoholicproduct ')
    .replace(/\b(?:kein(?:en)?|ohne)\s+alkohol\b/gi, '');
}

export function consumerFoodExclusion(value) {
  const text = offerText(value);
  const example = /\bz\.\s*b\.|\b(?:zum beispiel|beispielsweise|for example)\b|\be\.\s*g\./i;
  const publicGift = text.split(/[!?;\n]|\.(?=\s)/).some(clause =>
    !example.test(clause) && FOOD.test(clause) && /\b(?:gratis|kostenlos\w*|free|geschenkt)\b/.test(clause)
    && /\b(?:(?:fuer|an)\s+(?:alle|jeden)|(?:alle|unsere)\s+(?:gaeste|kunden|besucher)|jeder\s+(?:gast|kunde|besucher)|public|everyone)\b/.test(clause));
  const software = /\b(?:software|saas|gastroapp|kassensystem\w*|kassenabschluss|buchhaltung\w*|bilanz|steuerberater|mwst|digitale?\s+(?:kaffeestempel|stempelkarte\w*)|loyalty\s*(?:app|program)|kundenbindung|kundenbindungssoftware)\b/.test(text);
  const businessAudience = /\b(?:fuer\s+gastronomen|fuer\s+gastronomiebetriebe|restaurantbetreiber|coffee\s+shop\s+owners|ihre[nm]?\s+(?:gaeste|kunden)|your\s+(?:guests|customers)|steuerberater|kassenabschluss)\b/.test(text);
  if (software && businessAudience && (!publicGift || example.test(text))) return 'business-lead-generation';
  const helpers = /\b(?:volunteers?(?:\s+wanted)?|helfer\w*\s+gesucht|hiring|mitarbeiter\w*\s+gesucht|helping\s+hand)\b/.test(text);
  if (helpers && /\b(?:unterstuetzung|hilfe|mitarbeit\w*|helping\s+hand|kochkurse?|team|arbeit\w*|wanted)\b/.test(text)
      && !publicGift) return 'employment-only-food-benefit';
  return '';
}

const directAdvantage = /\b(?:gratis|kostenlos\w*|kostenfrei\w*|free|geschenkt|aufs\s+haus|on\s+the\s+house|bogo|1\s*\+\s*1|2\s*(?:fuer|for)\s+1|zum\s+preis\s+(?:der|von|einer?)|for\s+the\s+price\s+of|bedava|uecretsiz|besplatno)\b|\b[1-9]\d?\s*%\s*(?:rabatt|auf|discount|off|guenstiger|weniger)/iu;
const publicBenefit = /\b(?:fuer\s+(?:alle|jeden)|jede[rns]?\s+(?:gast|kunde|kundin|besucher)|alle\s+(?:gaeste|kunden|besucher)|for\s+everyone|unabhaengig\s+(?:davon|vom|von)|ohne\s+teilnahme)\b/u;
const sharedTerms = /\b(?:nur\s+(?:mit|bei|wenn|nach)|mindest\w+|voraussetzung|bedingung\w*|zusammen\s+mit|(?:beim|bei|nach|zum)\s+(?:dem\s+)?(?:kauf|bestell\w*|konsum\w*)|mitglieder|gegen\s+vorlage|teilnehmer\w*|wenn|only\s+with|with\s+purchase)\b/u;
const containsAlcohol = text => ALCOHOL_PATTERN.test(withoutAlcoholFreeProducts(normalize(text)));
const foodProduct = text => FOOD.test(text) || /\b(?:pizzen|pepsi|cola|waffel|doner|dueruem|sc?hawarmas?|burek|eiskugel|latte|pide|lahmacun)\b/u.test(text);
const originalBlocks = d => [...new Set([d?.metaGraphCaption, d?.originalCaption, d?.caption,
  d?.evidence?.textSample, d?.description, d?.metaGraphOcrText, d?.evidence?.mediaEvidence?.ocrText,
  d?.redemptionConditions, d?.terms, d?.promotionEvidence].filter(s => typeof s === 'string' && s.trim()))];

// Split only explicitly independent customer offers within a single source.
// Never strip a possible common condition. A title in a different field cannot
// make an unrelated lottery prize, alcohol purchase or software trial safe.
function independentFoodClause(value) {
  const text = String(value || '');
  const parts = text.split(/[!?;\n]|[.](?=\s|$)/u).map(part => part.trim()).filter(Boolean);
  if (parts.length < 2 || sharedTerms.test(normalize(text))) return '';
  const matches = parts.filter(part => {
    const body = normalize(part);
    return publicBenefit.test(body) && foodProduct(body) && directAdvantage.test(body)
      && !/\b(?:beispiel\w*|kein\w*|nicht|software|testen|gewinne\w*|stopp?uhr|timer|gluecksrad|wuerfel\w*|nur\s+fuer)\b/u.test(body)
      && !containsAlcohol(part) && !getNonGuaranteedPromotionReason(part);
  });
  return matches.length === 1 ? matches[0] : '';
}

function independentOf(value, conflict) {
  if (typeof value === 'string') return Boolean(independentFoodClause(value));
  if (!value || conflict(value.title || '')) return false;
  const blocks = originalBlocks(value);
  const affected = blocks.filter(conflict);
  if (!affected.length || blocks.some(block => sharedTerms.test(normalize(block)))) return false;
  const title = normalize(value.title);
  return affected.every(block => {
    const clause = normalize(independentFoodClause(block));
    // The title of the review card must point at the independent product.
    return clause && (!title || title.split(/\s+/).some(word => foodProduct(word) && clause.split(/\s+/).includes(word)));
  });
}

export function discoveryRejection(value) {
  if (isVorteilsclubDeal(value)) return VORTEILSCLUB_REJECTION;
  const text = offerText(value);
  if ((/^meta-ig-/.test(value?.id || '') || /^Meta Instagram\b/i.test(value?.originSource || ''))
      && locationConflictReason(value)) return 'non-vienna-location';
  if (value?.originSource === 'vienna-merchant-website') {
    // A restaurant directory can link to a mall or an international hotel site.
    // Its category/address must not turn unrelated offers into Vienna food deals.
    const food = FOOD.test(text) || /\b(?:pizzen|kinder(?:menues?|menu)|menuepass|backhuhn|salat|chicken|fish|fisch|backfisch|lachs|garnelen|weckerl|baguettes?|brezeln?|strudel|waffeln?|snacks?|breakfast|dumplings?|gyoza|bao|knopferl|topfini|schoko|mozartkugeln?|trueffel|schokoladen?|kostproben?|(?:tee|kaffee|schokoladen)?verkostung(?:en)?|mittagsangebote?)\b/.test(text);
    if (!food) return 'non-food-merchant-offer';
    if (/\b(?:connecting rooms|your stay|hotelaufenthalt|uebernachtung\w*|\d+\s+(?:nacht|naechte|nights?))\b/.test(text)) return 'hotel-package-not-food-offer';
    if (/\b(?:prague|prag|alcron)\b/.test(text) && !/\b(?:wien|vienna)\b/.test(text)) return 'non-vienna-merchant-offer';
    if (/\bsportsbars in noe, bgld, stmk, ktn, ooe und sbg\b/.test(text) && !/\bwien\b/.test(text)) return 'non-vienna-merchant-offer';
  }
  if (containsAlcohol(text) && !independentOf(value, containsAlcohol)) return 'alcohol-offer';
  if (conditionalPrize(text) && !independentOf(value, conditionalPrize)) return 'conditional-game-prize';
  const nonConsumerOffer = getNonConsumerOfferRejection(value);
  if (nonConsumerOffer) return nonConsumerOffer;
  const consumerExclusion = consumerFoodExclusion(value);
  if (consumerExclusion) return consumerExclusion;
  // The social-food review lane must not bypass the ordinary offer guards.
  if (getNonOfferContentReason(text)) return 'non-offer-content';
  if (/\b(?:free to read|read (?:it|the story) for free)\b/.test(text)
      && !/\b(?:free|gratis)\s+(?:coffee|kaffee|food|essen)\b/.test(text)) return 'non-offer-content';
  // A free sales contact or business tool is not a consumer saving. Keep an
  // independently promised food benefit even if booking/contact is mentioned.
  if (PROFESSIONAL.test(text) && BENEFIT.test(text)
      && !(FOOD.test(text) && /\b(?:gratis|kostenlos\w*|free)\s+(?:kaffee|coffee|pizza|essen|menue)\b/.test(text))) {
    return 'business-lead-generation';
  }
  if (value?.socialFoodReview === true && /\b(?:seo|webseiten?|suchmaschinen|google rankt)\b/.test(text)
      && !FOOD.test(text)) return 'non-food-review';
  return '';
}

const amount = /\b(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:€|eur(?:o)?\b)|€\s*(\d{1,4}(?:[.,]\d{1,2})?)\b/giu;
const euroPrices = text => [...text.matchAll(amount)].map(m => Number((m[1] || m[2]).replace(',', '.')));

// Conflicts are grounds to ask for a correction, never to substitute the
// neighbouring item's price or the flyer-wide date for the selected item.
function flyerConflict(deal, originals) {
  const title = normalize(deal.title);
  const prices = euroPrices(title);
  if (!prices.length || (prices.length > 1 && !(prices.length === 2 && /\bstatt\b/.test(title)))) return '';
  for (const original of originals) {
    const items = original.split(/[\n;•▪]|\p{Extended_Pictographic}/u)
      .map(normalize).filter(item => euroPrices(item).length);
    if (items.length < 2) continue;
    const labels = new Map();
    for (const item of items) {
      for (const word of new Set(item.match(/\b[a-z]{4,}\b/g))) {
        labels.set(word, labels.has(word) ? null : item);
      }
    }
    const matching = new Set((title.match(/\b[a-z]{4,}\b/g) || [])
      .filter(word => !/^(?:statt|euro|fuer|preis|pfand|angebot|aktion|gratis|rabatt|abholung|wien|gueltig|heute|packung|liter|jetzt|alle|unser\w*)$/.test(word))
      .map(word => labels.get(word)).filter(Boolean));
    if (matching.size !== 1) continue;
    const [item] = matching;
    const itemPrices = euroPrices(item);
    if (itemPrices.length > 1 && !(itemPrices.length === 2 && /\bstatt\b/.test(item))) continue;
    if (!prices.every((p,i) => itemPrices[i] === p)) return 'product-price-conflict';
    const single = item.match(/\bnur\s+am\s+(?:\p{L}+,?\s+)?(\d{1,2})[./](\d{1,2})[./](20\d{2})\b/u);
    if (single) {
      const expected = [single[3],single[2].padStart(2,'0'),single[1].padStart(2,'0')].join('-');
      if (![deal.validOn,deal.validFrom,deal.validUntil].some(Boolean)
          || [deal.validOn,deal.validFrom,deal.validUntil].some(day => day && String(day).slice(0,10) !== expected)) {
        return 'product-date-conflict';
      }
    }
  }
  return '';
}

const verdict = (status, reason = '', question = '') => ({ status, reason, question });
const hasContest = value => Boolean(getNonGuaranteedPromotionReason(value, {strict:true}));

const foodNoun = '(?:kaffee|coffee|espresso|pizza|pizzen|burger|doener|kebab|kebap|eis|tee|sushi|croissant|vorspeise|hauptspeise|falafel|bowl)';
const explicitPair = new RegExp('\\b(?:(?:2|zwei) '+foodNoun+' zum preis von (?:1(?![.,]\\d| *(?:€|eur|\\$))|ein(?:em|er|es))|2 *(?:for|fuer) *1 (?:auf )?'+foodNoun+'|'+foodNoun+' 2 *(?:for|fuer) *1(?![.,]\\d| *(?:€|eur|\\$)))\\b','u');
const freeItem = new RegExp('\\b'+foodNoun+' (?:(?:geht |gehen )?aufs haus\\b|fuer 0(?:[.,]00)? *(?:euro?\\b|€))','u');

const reducedItem = new RegExp('\\b'+foodNoun+' (?:zum halben preis|[1-9]\\d? *% *billiger)\\b','u');

// A product and its explicit benefit must occur together. Do not construct
// a free product from a tag, a generated summary or two unrelated fragments.
export function concreteFoodPhrase(deal, { freeOnly = false } = {}) {
  const sources = [deal.metaGraphCaption,deal.originalCaption,deal.caption,deal.evidence?.textSample]
    .filter(text => typeof text === 'string' && text.trim());
  const blocks = sources.length ? sources : [deal.description || deal.title];
  return blocks.some(text => typeof text === 'string' && text.split(/[!?;\n]|[.](?=\s|$)/u).some(part => {
    const clause = normalize(part.replace(/https?:\/\/\S+|[#@][\p{L}\d_.]+/giu,' '));
    if (/\b(?:kein\w*|nicht|nie|no|not|never|beispiel|versand\w*|lieferung|liefergebuehr\w*|lieferkosten|zustellung|pfand|zuschlag|gewinn\w*|verlos\w*|ausverkauft|beendet|abgelaufen|aufpreis)\b/u.test(clause)) return false;
    return freeItem.test(clause) || (!freeOnly && (explicitPair.test(clause) || reducedItem.test(clause)));
  }));
}

// Applies to scraper candidates only. A review is a question, not evidence.
// The same source conflicts remain blocking at publication, even after a tick.
export function consumerOfferAssessment(deal = {}) {
  const rejection = discoveryRejection(deal);
  if (rejection) return verdict('exclude', rejection);
  const blocks = originalBlocks(deal);
  if (deal.isRepost === true || deal.is_repost === true || deal.metaGraphIsRepost === true
      || blocks.some(block => /(?:^|[\s#])(?:repost(?:ed)?|regram|throwback|rückblick|rueckblick)(?=[\s:@.!#]|$)/iu.test(block))) {
    return verdict('hold','original-post-required');
  }
  const originals = [deal.title, ...blocks].filter(s => typeof s === 'string');
  if (Array.isArray(deal.key4Decision?.reasons) && deal.key4Decision.reasons.includes('chance-based-offer')) {
    return verdict('exclude','conditional-game-prize');
  }
  let independent = false;
  for (const [conflict, reason] of [[containsAlcohol,'alcohol-offer'],[hasContest,'conditional-game-prize']]) {
    if (!originals.some(conflict)) continue;
    if (!independentOf(deal,conflict)) return verdict('exclude', reason);
    independent = true;
  }
  if (independent && [deal.description,deal.promotionEvidence].some(s => s && (containsAlcohol(s) || hasContest(s)))) {
    return verdict('review','separate-offer-required','Welche unabhängig einlösbare Essensaktion ist im Original belegt? Bitte nur diese Aktion in den Kartentext übernehmen.');
  }
  const graphPrice = graphFoodPriceOffer(deal);
  const food = graphPrice || /^(?:essen|kaffee|trinken|food|gastro)$/i.test(deal.category || '') || deal.socialFoodReview === true
    || foodProduct(normalize(deal.title));
  if (!food) return verdict('pass');
  const conflict = flyerConflict(deal, blocks);
  if (conflict === 'product-price-conflict') return verdict('review',conflict,'Welcher Preis gehört laut Original genau zu diesem Produkt?');
  if (conflict === 'product-date-conflict') return verdict('review',conflict,'An welchem Tag gilt das Angebot für genau dieses Produkt?');
  const texts = originals.map(normalize);
  if (texts.some(t => /\b(?:nur|ausschliesslich|only)\s+(?:gueltig\s+)?(?:in|im|at)\s+(?:graz|salzburg|linz|innsbruck|berlin|muenchen|frankfurt|main[- ]taunus[- ]zentrum)\b/u.test(t)
      && !/\b(?:und|auch in|and)\s+(?:wien|vienna|scs|voesendorf)\b/u.test(t))) return verdict('exclude','non-vienna-location');
  if (texts.some(t => /\b(?:kein\w*|nicht|nie|no|not|never)\s+(?:mehr\s+|longer\s+)?(?:gratis|kostenlos\w*|free|rabatt|discount|angebot|aktion|1\s*\+\s*1)\b/u.test(t))) {
    return verdict('hold','negated-offer');
  }
  const evidence = texts.some(t => directAdvantage.test(t) || /\b(?:sonderpreis|aktionspreis|spezialpreis|coupon|gutschein|voucher|eroeffnungsangebot|rabatt|discount|zum\s+gleichen\s+preis|ohne\s+aufpreis|statt\s+€?\s*\d+)\b|[-−]\s*\d{1,2}\s*%/u.test(t));
  if (graphPrice?.yearConflict)
    return verdict('review','offer-year-conflict','Der Neujahrsgruß nennt ein anderes Jahr. Für welchen Jahreswechsel gilt die Aktion laut Anbieter?');
  if (!graphPrice && !evidence && texts.some(t => foodProduct(t) && euroPrices(t).length) && !concreteFoodPhrase(deal)
      && deal.offerKind !== 'low-price' && !texts.some(t => /\b(?:eroeffnung|opening|aktion\w*|angebote?|deal|special|neukunden|statt|nur\s+€?\s*\d)\b/u.test(t))) {
    return verdict('hold','price-without-offer');
  }
  if (evidence && (deal.expiryKind === 'review-ttl' || deal.expirySource === 'short-review-ttl')) {
    return verdict('review','unknown-period','Welchen Einlösezeitraum nennt der Anbieter im Original?');
  }
  return verdict('pass');
}

// A promotional word or a product for sale is not, on its own, a saving.
// This additional screen applies only to new automated Slack suggestions.
// Keep existing validity checks and human submissions on their own paths.
const admission = /\b(?:(?:eintritt|einlass)\s+(?:ist\s+)?(?:frei|gratis|kostenlos)|(?:freier|kostenloser|gratis)\s+eintritt|free\s+(?:entry|admission))\b/u;
function mandatorySpend(text) {
  const minimum = /\b(?:mindest[ -]?(?:konsum(?:ation)?|verzehr|umsatz)|minimum\s+(?:spend|consumption))\b/g;
  for (const match of text.matchAll(minimum)) {
    const before = text.slice(Math.max(0,match.index-48),match.index);
    const after = text.slice(match.index+match[0].length,match.index+match[0].length+48);
    if (/\b(?:kein\w*|ohne|no|without)\s+(?:\d+(?:[.,]\d+)?\s*(?:€|eur|euro)\s*)?$/.test(before)
        || /^\s*(?:entfaellt|nicht erforderlich|waived)\b/.test(after)) continue;
    if (euroPrices(before).some(n=>n>0) || euroPrices(after).some(n=>n>0)) return true;
  }
  return false;
}

// Only compare a saving and a mandatory cost in one assertion. A minimum
// order is a condition, not a fee. Never infer prices across products.
function guestCostQuestion(deal, texts) {
  if (!texts.some(foodProduct) && !/^(?:essen|kaffee|trinken|food|gastro)$/i.test(deal.category||'')) return;
  const spend = /\b(?:mindest[ -]?(?:bestellwert|bestellmenge|umsatz|konsum(?:ation)?|verzehr|einkauf\w*)|minimum (?:order|spend)|mbw)\b/;
  const charge = /\b(?:liefer|service|bearbeitungs|bestell|buchungs|verpackungs)[ -]?(?:kosten|gebuehr(?:en)?)\b|\b(?:service|delivery) fee\b/;
  const required = texts.map(t=>t.replace(/\b(?:ohne|keine?n?|kein|no|entfaellt)\s+(?:\d+(?:[.,]\d+)?\s*€\s*)?(?:mindest\w+|lieferkosten|(?:service|liefer)gebuehr|mbw|minimum (?:order|spend)|(?:service|delivery) fee)\b/g,' '));
  const terms = required.some(t=>spend.test(t) || charge.test(t));
  if (!terms) return;
  // Ambiguous or optional fees can only prompt review, never a rejection.
  const rebate = /(?:^|[^\d.,])(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:€|eur(?:o)?\b)\s*(?:rabatt|ersparnis|nachlass|gutschein|off)\b/gu;
  const mandatory = /\b(?:zzgl\.?|zuzueglich|plus|verpflichtend\w*|obligatorisch\w*)\s+(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:€|eur(?:o)?\b)\s*(?:(?:liefer|service|bearbeitungs|bestell|buchungs|verpackungs)[ -]?gebuehr|service fee)\b/gu;
  const cents = match => Math.round(Number(match[1].replace(',','.'))*100);
  const benefits = new Set(), zero = new Set();
  for (const t of required) {
    const savings = [...t.matchAll(rebate)];
    for (const s of savings) benefits.add(cents(s));
    const fees = [...t.matchAll(mandatory)];
    if (savings.length!==1 || fees.length!==1 || !cents(savings[0]) || cents(fees[0])<cents(savings[0])) continue;
    const between=t.slice(savings[0].index+savings[0][0].length,fees[0].index);
    if (/^[\s,;()+:–-]*$/.test(between) && !/\b(?:optional|alternativ|oder|entfaellt|abholung|ausgenommen|nur bei|gratis|kostenlos|weitere|falls|sofern|statt|keine?|nicht)\b|%|1\s*\+\s*1/.test(t))
      zero.add(cents(savings[0]));
  }
  if (benefits.size===1 && zero.has([...benefits][0]) && !texts.some(t=>directAdvantage.test(t) || /%|\b(?:oder|optional|entfaellt|abholung|ausgenommen|statt|bei lieferung|nur bei|zusaetzlich|zweite\w*)\b/.test(t)))
    return verdict('hold','mandatory-fee-cancels-saving');
  if (texts.some(t=>directAdvantage.test(t) || /\b(?:rabatt|nachlass|ersparnis|statt|gutschein)\b|[-−]\s*\d+\s*%/.test(t)))
    return verdict('review','net-food-benefit','Welcher Preisvorteil bleibt beim erforderlichen Bestellwert nach allen Pflichtgebühren tatsächlich übrig?');
}

export function automaticSlackOfferAssessment(deal = {}) {
  const base = consumerOfferAssessment(deal);
  if (base.status==='exclude'||base.status==='hold'
      || deal.submissionId || deal.businessSubmissionId || deal.submittedContent
      || /^(?:(?:community|business)[_:-]|merchant:|merchant[-_]submission[_:-])/i.test(deal.id||'')
      || /^(?:community|business|merchant)-submission$/i.test(deal.originSource||'')) return base;
  const texts = [...new Set([deal.title,...originalBlocks(deal),deal.postCaption,deal.evidence?.originalOcrText]
    .filter(s=>typeof s==='string'&&s.trim()).map(normalize))];
  if (texts.some(t=>admission.test(t)) && texts.some(mandatorySpend))
    return verdict('hold','free-entry-with-minimum-spend');

  // Identify what is free before interpreting a standalone "kostenlos".
  // A notification or a mock-up for shop owners is not a reward for guests.
  const clauses = texts.flatMap(t=>t.split(/[!?;]|\.(?=\s|$)/u));
  const alert = /\b(?:(?:wohnungs|immobilien|mietwohnungs)[ -]?(?:alarm|alert|suche|suchagent|benachrichtigung)|(?:apartment|rental|property) alerts?)\b/;
  const prototype = /\b(?:entwurf|entwuerfe|designvorschlag|mock[ -]?up|prototyp\w*|demo(?:version)?)\b/;
  const reward = clauses.some(t=>foodProduct(t) && directAdvantage.test(t) && !alert.test(t)
    && !prototype.test(t) && !/\b(?:beispiel|beispielsweise|muster|software|vorlage)\b/.test(t));
  if (!reward && texts.some(t=>alert.test(t) && /\b(?:meldung|nachricht\w*|benachrichtig\w*|notify|notification\w*|suchagent|alarm|alerts?)\b/.test(t)))
    return verdict('hold','housing-notification-service');
  if (!reward && texts.some(t=>/\b(?:stempel\w*|treuekarte\w*|kundenbindung\w*|loyalty card\w*|bonuskarte\w*)\b/.test(t)
      && prototype.test(t) && /\b(?:bau\w*|gestalt\w*|erstell\w*|kommentier\w*|anfordern|design\w*|request|build)\b/.test(t)))
    return verdict('hold','business-card-prototype');

  // Ignore incidental free services when looking for a separate customer
  // benefit. A joke hashtag alone never disqualifies a merchant's promotion.
  const benefits = texts.filter(t=>!/^(?:gratis|kostenlos\w*|kostenfrei\w*|free)$/u.test(t)).map(t=>t
    .replace(/\bfree[\s\p{Pd}]+flow(?:ing)?\b/gu,' ')
    .replace(/\b(?:gratis|kostenlos|kostenfrei|free)\s*[,!.–-]?\s*(?:link (?:in (?:der )?bio|im profil)|download (?:now|the app))\b/g,' ')
    .replace(/\b(?:tauben?|spatzen?|moewen?)\s+(?:fahren|fliegen|reisen)\s+(?:gratis|kostenlos|kostenfrei)\b/g,' ')
    .replace(/\b(?:gratis|kostenlos\w*|kostenfrei\w*|free)\s+(?:auf\s+\w+\s+)?(?:nachholen|nachschauen|ansehen|streamen|anschauen|versand|lieferung|shipping|delivery|download|ausdrucken)\b/g,' ')
    .replace(/\b(?:versand|lieferung|download|shipping|delivery)\s+(?:ist\s+)?(?:gratis|kostenlos|kostenfrei|free)\b/g,' ')
    .replace(/\b(?:gluten|sugar|alcohol|dairy|lactose|nut)[- ]free\b/g,' '));
  const saving = benefits.some(t=>directAdvantage.test(t)
    || /\b(?:ohne\s+aufpreis|zum\s+gleichen\s+preis|halber\s+preis|halbpreis|half\s+price|[1-9]\s*\+\s*[1-9]|[1-9]\s*=\s*[1-9])\b|[-−]\s*[1-9]\d?\s*%/u.test(t)
    || /\b(?:statt|ersparnis|spar\w*|rabatt|discount|save|bonus)\s+(?:von\s+)?€?\s*[1-9]\d*|\b[1-9]\d*(?:[.,]\d+)?\s*(?:€|eur(?:o)?\b|%)\s*(?:rabatt|cashback|bonus|sparen|guenstiger|weniger|off|discount)\b/u.test(t));
  const cost = guestCostQuestion(deal,texts);
  if (cost?.status==='hold') return cost;
  if (saving) return base.status==='review' ? base : cost || base;
  if (texts.some(t=>/\bfree[\s\p{Pd}]+flow(?:ing)?\b/u.test(t)))
    return verdict('hold','free-flow-without-saving');
  if (!reward && texts.some(t=>/\b(?:mitspieler\w*|spielpartner\w*|trainingspartner\w*|matchmaking|find (?:a |your )?partner)\b/.test(t))
      && texts.some(t=>/\b(?:link im profil|link in (?:der )?bio|download (?:now|the app))\b/.test(t)))
    return verdict('hold','matching-service-without-offer');
  if (texts.some(t=>/\b(?:tauben?|spatzen?|moewen?)\s+(?:fahren|fliegen|reisen)\s+(?:gratis|kostenlos|kostenfrei)\b/.test(t)))
    return verdict('exclude','non-customer-free-claim');
  if (texts.some(t=>/\b(?:gratis|kostenlos\w*|kostenfrei\w*)\s+auf\s+\w+\s+(?:nachholen|nachschauen|ansehen|streamen|anschauen)\b/.test(t))
      && texts.some(t=>/\b(?:folge\w*|clips?|sendung\w*|streamen|tv|serie\w*)\b/.test(t)))
    return verdict('hold','free-viewing-reference');
  const course = texts.some(t=>/\b(?:(?:koch|back|barista|ramen)?kurse?|masterclass\w*|cooking\s+class(?:es)?)\b/.test(t));
  const gift = texts.some(t=>/\b(?:\w*gutscheine?|gift\s+(?:cards?|vouchers?)|wertkarten?)\b/.test(t))
    && texts.some(t=>/\b(?:verschenk\w*|schenk\w*|geschenk\w*|weihnachtsgeschenk\w*|selber\s+ausdrucken|unterm\s+baum|zum\s+ausdrucken|\w*gutscheine?\s+(?:jetzt\s+)?(?:online\s+)?(?:kaufen|bestellen|erhaeltlich))\b/.test(t));
  if (gift && texts.some(t=>{
    const [value,cost]=euroPrices(t);
    return value>cost && cost>0 && /\b\w*gutschein\w*\b.{0,45}\b(?:fuer|um)\b/.test(t);
  })) return base;
  if (gift || (course && texts.some(t=>/\b(?:buchung|buchen|bucht|anmelden|reservieren|gutscheine?)\b/.test(t))))
    return verdict('hold','sale-without-saving');

  if (deal.offerKind==='low-price' || texts.some(t=>/\b(?:(?:neu|wieder)?eroeffnung\w*|(?:grand\s+)?opening|aktionspreis\w*|sonderpreis\w*|spezialpreis\w*|special\s+price|neukunden\w*|nur\s+(?:heute|morgen|am\s+\d+|bis\s+\d+)|erste[nr]?\s+\d+|(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?[ -]special)\b/.test(t)))
    return base;
  const price = texts.some(t=>euroPrices(t).length);
  if (price && texts.some(t=>/\b(?:\w*tickets?|eintritts(?:karte|preis)\w*|kartenpreis\w*|family pass)\b/.test(t))
      && !texts.some(t=>/\b(?:early[ -]?bird|fruehbucher\w*|ermaessigt\w*|guenstiger|preisvorteil|sparpreis|eintritt frei)\b/.test(t)))
    return verdict('hold','ticket-price-without-saving');
  const menu = texts.some(t=>/\b(?:mittags?[ -]?(?:menue|teller|karte|gericht|deal|special|angebot)\w*|lunch[ -]?(?:special|menu|deal)s?|wochenmenue|tagesmenue)\b/.test(t));
  // Keep priced combinations and short promotional hours. Ordinary opening
  // hours printed on a lunch menu do not make that menu a promotion.
  if (price && texts.some(t=>foodProduct(t) && /\baktion\b/.test(t) &&
      (/\b(?:obendrauf|dazu|inklusive)\b/u.test(t) || /\+\s*(?:\w+\s+)?(?:getraenk|pepsi|cola|ayran|kaffee|pommes|dessert)\b/u.test(t)
      || !menu && /\b\d{1,2}(?::\d\d)?\s*(?:[-–]|bis)\s*\d{1,2}(?::\d\d)?\s*uhr\b/u.test(t)))) return base;
  if (price && graphFoodPriceOffer(deal)) return base;
  if (menu || (price && texts.some(t=>/\baktion\b/.test(t))))
    return verdict('hold','promotion-without-saving');
  const brand = normalize(deal.brand);
  if (!price && texts.length && texts.every(t=>{
    const label=brand&&t.startsWith(brand+':')?t.slice(brand.length+1):t;
    return /^(?:(?:angebot|aktion|special|deal|details|ansehen|mehr|erfahren|jetzt|hier|klicken)\b|[\s\p{P}\p{S}\p{M}])+$/u.test(label);
  }))
    return verdict('hold','offer-boilerplate');
  return base;
}

export function foodDiscoveryPriority(value) {
  if (discoveryRejection(value)) return 0;
  if (isKitchenApplianceOffer(typeof value === 'object' ? [value.title, value.description].join(' ') : value)) return 0;
  const title = normalize(value?.title);
  // Do not trust inferred "essen" categories: ticket/software ads had them too.
  if (FOOD.test(title) || /\b(?:dumplings?|gyoza|bao)\b/.test(title) || withoutAlcoholFreeProducts(title).includes('nonalcoholicproduct')) return 1;
  if (/\b(?:eintritt|tickets?|software|workshop|konzert)\b/.test(title)) return 0;
  const text = offerText(value);
  return FOOD.test(text) || /\b(?:dumplings?|gyoza|bao)\b/.test(text) || withoutAlcoholFreeProducts(text).includes('nonalcoholicproduct') ? 1 : 0;
}

export function filterDiscoveryDeals(deals, { automatic = false } = {}) {
  const kept = [];
  const removed = [];
  const reasonCounts = {};
  const heldCounts = {};
  for (const deal of deals) {
    const assessment = automatic ? automaticSlackOfferAssessment(deal) : null;
    if (assessment?.status === 'hold') {
      heldCounts[assessment.reason] = (heldCounts[assessment.reason] || 0) + 1;
      continue;
    }
    const reason = assessment ? (assessment.status === 'exclude' ? assessment.reason : '') : discoveryRejection(deal);
    if (!reason) kept.push(deal);
    else {
      removed.push({ deal, reason });
      reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
    }
  }
  return { deals: kept, removed, reasonCounts, ...(automatic ? {heldCounts} : {}) };
}
