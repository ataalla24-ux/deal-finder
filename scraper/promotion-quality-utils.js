function cleanPromotionText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

const EXPLICIT_CONTEST_PATTERN = /\b(?:gewinnspiele?|verlosungen?|giveaways?|raffles?|sweepstakes?|lotter(?:y|ies)|contest|competition|zu\s+gewinnen|chance\s+(?:auf|to\s+win)|win\s+(?:a|an|the))\b/i;
const WINNER_OR_PRIZE_PATTERN = /\b(?:hauptpreis|gewinner(?:in(?:nen)?|innen)?|winners?|gewinnt|gewinnst|gewinne|gewinnen)\b/i;
const ENGAGEMENT_ACTION_PATTERN = /\b(?:likes?|liken|kommentier(?:e|st|t|en)?|comments?|tagg?(?:e|st|t|en)?|markier(?:e|st|t|en)?|follows?|folge(?:n|st|t)?|share|teilen?|teile)\b/i;
const NON_GUARANTEED_ALLOCATION_PATTERN = /\b(?:verschenk(?:e|st|t|en)?|give\s+away|given\s+away|auslos(?:e|ung|ungen|en|t)?|ausgew[aä]hlt|selected|einer\s+von\s+euch|one\s+(?:person|artist)|someone)\b/i;
const LIMITED_FREE_ALLOCATION_PATTERN = /\b\d{1,2}\s*[x×]\s*(?:free|gratis|kostenlos(?:e|er|es|en)?)\s+(?:tickets?|karten?|gutscheine?|vouchers?|gift\s*cards?|pl[aä]tze|spots?)\b/i;
const GUARANTEED_REDEMPTION_PATTERN = /\b(?:(?:je|pro)\s+(?:person|kunde|kundin|bestellung)|jede(?:r|n|m|s)?\s+(?:person|kunde|kundin)|f(?:ü|ue)r\s+alle|mit\s+(?:dem\s+)?(?:code|aktionscode|coupon))\b/i;
const FREE_TERM = '(?:gratis|kostenlos(?:e|er|es|en)?|kostenfrei|free)';
const INFRASTRUCTURE_TERM = '(?:pissoirs?|urinals?|klos?|toiletten?|toilets?|wc(?:-anlagen?)?|trinkwasser(?:brunnen|station(?:en)?|spender)?|trinkbrunnen|wasserspendern?|wasserbrunnen|(?:kunden[- ]?)?parkpl[aä]tze?|parkplatzsuche|parken|parkt|parkst|parking|ladestationen?|charging\\s+stations?|wlan|wi[- ]?fi)';
const FREE_INFRASTRUCTURE_PATTERN = new RegExp(
  `\\b(?:${FREE_TERM}\\b.{0,100}\\b${INFRASTRUCTURE_TERM}|${INFRASTRUCTURE_TERM}\\b.{0,100}\\b${FREE_TERM})\\b`,
  'i',
);
const PUBLIC_INFRASTRUCTURE_PATTERN = /\b(?:pissoirs?|urinals?|(?:public|öffentlich\w*)\s+(?:klos?|toiletten?|toilets?|wcs?|drinking[- ]?water|trinkwasser|wasser(?:brunnen|stationen?))|drinking[- ]?water\s+(?:fountains?|stations?)|water\s+(?:fountains?|stations?)|trinkwasserbrunnen)\b/i;
const INDEPENDENT_PROMOTION_PATTERN = /(?:\b\d{1,2}\s*%\s*(?:rabatt|discount|off)?\b|\b1\s*[+&]\s*1\b|\b2\s*(?:für|fuer|for)\s*1\b|\bbogo\b|\b(?:rabatt|gutschein|coupon|voucher|aktionscode|promo(?:code)?|happy\s*hour|halber\s+preis)\b|\b(?:statt|nur|only|um|für|fuer|for)\s+(?:nur\s+|only\s+)?(?:€\s*\d{1,3}(?:[,.]\d{1,2})?|\d{1,3}(?:[,.]\d{1,2})?\s*(?:€(?!\w)|euro\b|eur\b))|\b(?:gratis|kostenlos(?:e|er|es|en)?|kostenfrei|free)(?:\s+[A-Za-zÄÖÜäöüß'’-]+){0,2}\s+(?:eintritt|entry|admission|ticket|tickets|kaffee|coffee|essen|food|pizza|burger|kebab|kebap|drink|drinks|cocktail|dessert|menü|menue|styling|haarschnitt|goodie|goodies|probe|training|kurs|class|workshop|tasting|verkostung|fotobox|photobox|süßigkeiten|suessigkeiten|lizenz|lizenzen)\b)/i;
const FREE_MEMBERSHIP_PATTERN = /(?:\b(?:mitgliedschaft|membership|registrierung|registration)\b.{0,100}\b(?:gratis|kostenlos(?:e|er|es|en)?|kostenfrei|free)\b|\b(?:gratis|kostenlos(?:e|er|es|en)?|kostenfrei|free)\b.{0,100}\b(?:mitgliedschaft|membership|registrierung|registration)\b)/i;
const FREE_LEAD_ACTION_PATTERN = /(?:\b(?:book(?:ing|ed)?|reserv(?:e|ation|ierung|ieren)?|register|registration|contact|message|call|schedule|anfrag(?:e|en)?|buch(?:e|en|ung)?|kontakt(?:ier(?:e|en)?)?|meld(?:e|en)?)\b.{0,60}\b(?:for\s+free|gratis|kostenlos(?:e|er|es|en)?|kostenfrei|free)\b|\b(?:for\s+free|gratis|kostenlos(?:e|er|es|en)?|kostenfrei|free)\b.{0,60}\b(?:booking|reservation|registration|consultation|advice|quote|assessment|appointment|termin|beratung|kostenvoranschlag|buchung|reservierung|anmeldung)\b)/i;
const EDITORIAL_ROUNDUP_PATTERN = /(?:\b\d{1,2}\s+(?:ideen|events?|eventtipps?|tipps?|things\s+to\s+do)\b|\b(?:free|gratis|kostenlose?)\s+events?\s+(?:in|für|fuer)\s+(?:wien|vienna)\b|\bevents?\s+(?:in|für|fuer)\s+(?:wien|vienna)\b.{0,80}\b(?:nächste|naechste|kommende|this|next)\s+woche\b|\b(?:weitere|mehr)\s+(?:events?|ideen|tipps?)\b.{0,100}\b(?:blog|link\s+in\s+bio)\b|\b(?:ideen|events?|eventtipps?|tipps?)\b.{0,80}\b(?:teil|part)\s*\d+\b|\b(?:teil|part)\s*\d+\b.{0,80}\b(?:ideen|events?|eventtipps?|tipps?)\b)/i;
const EDITORIAL_BULLET_DATE_PATTERN = /(?:\b(?:until|through|bis|am|on)\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)?\s*,?\s*(?:\d{1,2}[./-])?\s*(?:january|february|march|april|may|june|july|august|september|october|november|december|jänner|jaenner|januar|februar|märz|maerz|mai|juni|juli|oktober|november|dezember)?\s*\d{1,2}(?:,?\s*20\d{2})?\b|\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jänner|jaenner|januar|februar|märz|maerz|mai|juni|juli|oktober|november|dezember)\s+\d{1,2}(?:,?\s*20\d{2})?\b|\b\d{1,2}[./-]\d{1,2}(?:[./-]20\d{2})?\b)/i;
const FOREIGN_REGISTRATION_SPAM_PATTERN = /\b(?:pendaftaran|daftar|hubungi|nomor\s+wa)\b.{0,160}\b(?:whats?app|wa|gratis)\b|\bwhats?app\s+pendaftaran\s+gratis\b/i;
const PUBLIC_POLICY_POST_PATTERN = /\b(?:spö|spoe|parlament|politik|forderung|fordern|muss|soll)\b.{0,180}\b(?:leitungswasser|wasser)\b.{0,100}\b(?:gratis|kostenlos|grundbedürfnis|grundbeduerfnis)\b|\b(?:leitungswasser|wasser)\b.{0,100}\b(?:muss|soll)\b.{0,40}\bgratis\s+sein\b/i;
const OPENING_TEASER_PATTERN = /\b(?:opening\s+soon|coming\s+soon|stay\s+tuned|eröffnung\s+bald|eroeffnung\s+bald|öffnet\s+bald|oeffnet\s+bald|bald\s+in\s+wien)\b/i;
const TOURISM_RECOMMENDATION_PATTERN = /\b(?:hidden\s+gems?|best\s+kept\s+secrets?|sightseeing|tourist(?:en)?attraktion|things\s+to\s+do|must[-\s]?visit|go\s+for\s+a\s+stroll|spaziergang|wandering|sights?\s+for\s+free|no\s+fee\s+to\s+enter)\b/i;
const INFORMATIONAL_WELLNESS_PATTERN = /\b(?:testosteron|testosterone|cortisol|hormon(?:e|haushalt)?)\b.{0,180}\b(?:wissen|erklärt|erklaert|gesundheit|health|symptom|level|levels|stress)\b|\b(?:wissen|gesundheit|health|symptom|stress)\b.{0,180}\b(?:testosteron|testosterone|cortisol|hormon(?:e|haushalt)?)\b/i;
const CONCRETE_CAMPAIGN_WINDOW_PATTERN = /(?:\b(?:heute|morgen|today|tomorrow|dieses\s+wochenende|this\s+weekend|bis|gültig|gueltig|valid\s+until)\b|\b(?:mo|di|mi|do|fr|sa|so|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b|\b\d{1,2}[./-]\d{1,2}(?:[./-]20\d{2})?\b|\b20\d{2}-\d{2}-\d{2}\b|\b(?:code|coupon|gutschein|voucher|aktion|deal|rabatt|1\s*[+&]\s*1|2\s*(?:für|fuer|for)\s*1)\b)/i;
const BIRTHDAY_CONTEXT_PATTERN = /\b(?:birthday[-\s]+(?:special|deal|offer)|geburtstag(?:s)?[-\s]+(?:special|deal|angebot|aktion)|du\s+hast\s+geburtstag|wenn\s+du\s+geburtstag\s+hast)\b/i;
const EURO_AMOUNT_BEFORE_ENTRY_PATTERN = /(?:nur\s+|only\s+|um\s+|für\s+|fuer\s+|jeweils\s+)?(?:€\s*(\d{1,3}(?:[,.]\d{1,2})?)|(\d{1,3}(?:[,.]\d{1,2})?)\s*(?:€|euro\b|eur\b))\s*(?:pro\s+person\s+)?(?:eintritt|entry|admission)\b/i;
const EURO_AMOUNT_AFTER_ENTRY_PATTERN = /\b(?:eintritt|entry|admission)\b.{0,80}?(?:nur\s+|only\s+|um\s+|für\s+|fuer\s+)?(?:€\s*(\d{1,3}(?:[,.]\d{1,2})?)|(\d{1,3}(?:[,.]\d{1,2})?)\s*(?:€|euro\b|eur\b))/i;
const VIENNA_DEPARTURE_PATTERN = /\b(?:from|ab|von|departing\s+from|departure\s+from|partenza\s+da|volo\s+da)\s+(?:wien|vienna)\b/i;
const INBOUND_VIENNA_TRAVEL_PATTERN = /(?:\b(?:trip|reise|viaggio|vacanza|city\s*break|travel\s+package|reisepaket)\s+(?:to|nach|a|in)\s+(?:wien|vienna)\b|\b(?:wien|vienna)\b.{0,180}\b(?:trip|reise|viaggio|vacanza|city\s*break|travel\s+package|reisepaket)\b)/i;
const TRAVEL_PACKAGE_WINDOW_PATTERN = /(?:\b(?:from|dal|vom)\s+\d{1,2}\b.{0,100}\b(?:to|al|bis)\s+\d{1,2}\b|\b(?:viaggi(?:are|o)?|pacchetto|a\s+soli|volo|hotel)\b.{0,160}(?:€\s*\d|\d\s*€))/i;

export function extractBirthdayEntryOffer(value) {
  const text = cleanPromotionText(value);
  const birthdayContext = text.match(BIRTHDAY_CONTEXT_PATTERN);
  if (!birthdayContext || !Number.isFinite(birthdayContext.index)) return null;

  // Restrict price extraction to the offer clause so unrelated event prices do
  // not override a genuine free promotion elsewhere in a long caption.
  const context = text.slice(birthdayContext.index, birthdayContext.index + 420);
  const priceMatch = context.match(EURO_AMOUNT_BEFORE_ENTRY_PATTERN)
    || context.match(EURO_AMOUNT_AFTER_ENTRY_PATTERN);
  if (!priceMatch) return null;

  const rawAmount = priceMatch[1] || priceMatch[2] || '';
  const amount = rawAmount.replace('.', ',').replace(/,00$/, '');
  if (!amount) return null;
  const evidenceEnd = Math.min(context.length, (priceMatch.index || 0) + priceMatch[0].length);
  return {
    amount,
    evidence: cleanPromotionText(context.slice(0, evidenceEnd)).slice(0, 220),
  };
}

// A game must actually be tied to the benefit. Game nights and instructions
// for setting a kitchen timer alone are not prize mechanics.
export function conditionalPrize(value) {
  const text = cleanPromotionText(value);
  const wheel = /\b(?:gl[üu]cksrad|gluecksrad|spin(?:ning)?\s+the\s+wheel|w[üu]rfelgl[üu]ck|wuerfelglueck|bei\s+einer?\s+sechs|mit\s+(?:etwas\s+)?gl(?:ü|ue)ck)\b/iu;
  const timer = /\b(?:stopp?uhr|stopwatch|timer|zeit\s+stoppen)\b/iu.test(text)
    && /\b(?:genau|exakt|auf\s+die\s+sekunde|exactly|treffe?n?)\b|\d+[,.]\d{2}\s*(?:s|sek\w*|seconds?)\b/iu.test(text);
  return (timer || wheel.test(text)) && /\b(?:gratis|kostenlos\w*|free|geschenkt|aufs\s+haus|rabatt|discount|gutschein)\b|\d\s*%/iu.test(text);
}

export function getNonGuaranteedPromotionReason(value, { strict = false } = {}) {
  const text = cleanPromotionText(value);
  if (!text) return '';
  if (EXPLICIT_CONTEST_PATTERN.test(text) || WINNER_OR_PRIZE_PATTERN.test(text) || conditionalPrize(text)) {
    // Keep an explicitly public, separately redeemable food offer discoverable.
    // The final card check uses strict mode and requires separate product proof.
    if (!strict && !/\b(?:nur\s+(?:mit|bei|wenn)|teilnehmer\w*|voraussetzung|mindest\w*|wenn|only\s+with)\b/iu.test(text)
        && text.split(/[!?;]|\.(?=\s|$)/u).some(part =>
          /\b(?:f(?:ü|ue)r\s+alle|for\s+everyone|ohne\s+teilnahme)\b/iu.test(part)
          && /\b(?:kaffee|pizza|burger|döner|keba[bp]|espresso|coffee)\b/iu.test(part)
          && /\b(?:gratis|kostenlos\w*|1\s*\+\s*1|free)\b/iu.test(part)
          && !/\b(?:kein\w*|nicht|gl(?:ü|ue)cksrad|stopp?uhr|timer|gewinne\w*)\b/iu.test(part)
          && !EXPLICIT_CONTEST_PATTERN.test(part) && !WINNER_OR_PRIZE_PATTERN.test(part))) return '';
    return 'Gewinnspiel/Verlosung statt direkt nutzbarem Deal';
  }
  if (ENGAGEMENT_ACTION_PATTERN.test(text) && NON_GUARANTEED_ALLOCATION_PATTERN.test(text)) {
    return 'Engagement-Aktion ohne garantierte Gegenleistung';
  }
  if (LIMITED_FREE_ALLOCATION_PATTERN.test(text) && !GUARANTEED_REDEMPTION_PATTERN.test(text)) {
    return 'Begrenzte Gratis-Vergabe statt allgemein nutzbarem Deal';
  }
  return '';
}

export function getInfrastructureOnlyPromotionReason(value) {
  const text = cleanPromotionText(value);
  if (!text) return '';
  const infrastructureSignal = FREE_INFRASTRUCTURE_PATTERN.test(text)
    || PUBLIC_INFRASTRUCTURE_PATTERN.test(text);
  if (!infrastructureSignal || INDEPENDENT_PROMOTION_PATTERN.test(text)) return '';
  return 'kostenlose Infrastruktur statt Deal';
}

export function getMembershipOnlyPromotionReason(value) {
  const text = cleanPromotionText(value);
  if (!text || !FREE_MEMBERSHIP_PATTERN.test(text)) return '';
  if (INDEPENDENT_PROMOTION_PATTERN.test(text)) return '';
  return 'kostenlose Mitgliedschaft/Registrierung statt Deal';
}

export function getLeadGenerationOnlyPromotionReason(value) {
  const text = cleanPromotionText(value);
  if (!text || !FREE_LEAD_ACTION_PATTERN.test(text)) return '';
  // The benefit itself is a tasting, not the administrative booking. Match
  // a direct free-food/drink noun phrase; "gratis Reservierung zur
  // Teeverkostung" is deliberately not enough.
  if (/\b(?:gratis|kostenlos(?:e[rmns]?)?|kostenfrei|free)\s+(?:tee|kaffee|schokoladen)verkostung(?:en)?\b/iu.test(text)
    && !/\b(?:keine?|nicht|nur)\s+(?:gratis|kostenlos(?:e[rmns]?)?|kostenfrei|free)\s+(?:tee|kaffee|schokoladen)verkostung/iu.test(text)) return '';
  if (INDEPENDENT_PROMOTION_PATTERN.test(text)) return '';
  return 'kostenlose Buchung/Kontaktaufnahme statt kostenloser Leistung';
}

function datedBullet(entry) {
  // A quoted preview may repeat the original with a closing quote, plain
  // hashtag labels or an explicit ellipsis. Keep every word, price and date.
  const text=entry.normalize('NFC').toLowerCase().replace(/[\uFE0E\uFE0F]/gu,'')
    .replace(/(^|\s)#(?=\p{L})/gu,'$1').replace(/["”’»][.\s]*$/u,'').trim();
  return {text:text.replace(/(?:…|\.{3})$/u,'').trimEnd(),truncated:/(?:…|\.{3})$/u.test(text)};
}

function repeatedDatedBullet(entries) {
  const bullets=entries.map(datedBullet).sort((a,b)=>b.text.length-a.text.length);
  const original=bullets[0]?.text;
  return bullets.every(({text,truncated})=>text===original
    || (truncated && text.length>=48 && original.startsWith(text)
      && !(/\d$/u.test(text) && /^\d/u.test(original.slice(text.length)))));
}

export function getEditorialRoundupPromotionReason(value, evidenceBlocks) {
  const text = cleanPromotionText(value);
  if (!text) return '';
  // Count every dated bullet inside a source block. Across blocks, a caption
  // and its preview can repeat the same dated bullet for one offer.
  const datedBulletEntriesByBlock = (evidenceBlocks || [text]).map(block => cleanPromotionText(block)
    .split(/[•▪◦]/)
    .slice(1)
    .map(entry => entry.trim())
    .filter(entry => entry.length >= 20 && EDITORIAL_BULLET_DATE_PATTERN.test(entry)));
  const hasMultipleDatedBullets = datedBulletEntriesByBlock.some(entries => entries.length >= 2)
    || !repeatedDatedBullet(datedBulletEntriesByBlock.flat());
  const numberedEventRoundup = /\b\d{1,2}\s+things\s+happening\s+in\s+(?:wien|vienna)\b/i.test(text);
  if (!EDITORIAL_ROUNDUP_PATTERN.test(text) && !numberedEventRoundup && !hasMultipleDatedBullets) return '';
  return 'redaktioneller Mehrfach-Roundup statt eindeutigem Einzelangebot';
}

export function isFreeFinderSyndication(value) {
  const text = cleanPromotionText(value);
  return /\b(?:eigen)?werbung\s+f(?:ü|ue)r\s+freefinder\b/i.test(text)
    || /\boriginal[- ]?link\b.{0,140}\b(?:direkt\s+)?in\s+freefinder\b/i.test(text)
    || /\balle aktuellen bedingungen\b.{0,180}\bfreefinder\b/i.test(text);
}

export function getNonOfferContentReason(value) {
  const text = cleanPromotionText(value);
  if (!text) return '';
  if (isFreeFinderSyndication(text)) {
    return 'FreeFinder-Eigenwerbung statt neuem Einzelangebot';
  }
  const recipeInstructions = /\b(?:schritt[- ]f(?:ü|ue)r[- ]schritt[- ]anleitungen?|step[- ]by[- ]step\s+(?:recipe|instructions))\b/i.test(text)
    && /\b(?:zutaten|ingredients)\b/i.test(text);
  const actualRedemption = /\b(?:bei\s+uns|bestell(?:e|en|t)|order\s+now|einl(?:ö|oe)sen|mit\s+(?:dem\s+)?(?:code|gutschein)|\d{1,2}\s*%\s*(?:rabatt|discount))\b/i.test(text);
  if (recipeInstructions && !actualRedemption) return 'Rezeptanleitung statt einloesbarem Angebot';
  if (/\bbaumpflanzaktion\b/i.test(text) && /\b(?:teilgenommen|verbrachten|begleitet\s+haben)\b/i.test(text)
      && !INDEPENDENT_PROMOTION_PATTERN.test(text)) return 'Veranstaltungsrueckblick statt aktuellem Angebot';
  const volunteerRecruitment = /\b(?:volunteers?\s+wanted|freiwillige\s+gesucht|helping\s+hand)\b/i.test(text);
  const publicFoodGift = text.split(/[.!?;]+/).some(clause =>
    /\b(?:g[aä]ste|gaeste|kunden|kundinnen|besucher|public)\b/i.test(clause)
    && /\b(?:gratis|kostenlos\w*|free)\b/i.test(clause)
    && /\b(?:kaffee|coffee|essen|food|pizza|burger|d[oö]ner|doener|kebap|kebab|drink|getr[aä]nk)\b/i.test(clause));
  if (volunteerRecruitment && !publicFoodGift) {
    return 'Freiwilligensuche mit Gegenleistung statt oeffentlichem Kundenangebot';
  }
  const offerDirectory = /\b(?:current\s+promotions|aktuelle\s+gastro\s+aktionen|hier\s+(?:finden\s+sie|findest\s+du)\s+(?:die\s+|alle\s+)?(?:aktuellen?\s+)?(?:gastronomie)?angebote)\b/i.test(text);
  const namedFreeFood = /\b(?:kaffee|coffee|pizza|burger|d[oö]ner|doener|kebap|kebab|getr[aä]nk)\s+(?:einmal\s+)?(?:gratis|kostenlos|free)\b/i.test(text);
  if (offerDirectory && !publicFoodGift && !namedFreeFood && !INDEPENDENT_PROMOTION_PATTERN.test(text)) {
    return 'Angebotsuebersicht ohne benannten konkreten Vorteil';
  }
  const freePriceDirectory = /\b(?:free|kostenlose?)\s+(?:map|karte|app)\b.{0,60}\b(?:real\s+prices|echten?\s+Preisen|Preisvergleich)\b/i.test(text);
  const freeOpeningHoursDirectory = /\baussteckzeiten\b/i.test(text)
    && /\b(?:gratis[- ]?app|kostenlose?\s+app)\b/i.test(text);
  if (!namedFreeFood && !INDEPENDENT_PROMOTION_PATTERN.test(text)) {
    if (freePriceDirectory) return 'kostenloses Preisverzeichnis statt konkretem Einzelangebot';
    if (freeOpeningHoursDirectory) return 'Aussteckzeiten-Verzeichnis statt konkretem Einzelangebot';
  }
  const ordinaryMenu = /\b(?:einblick\s+in\s+unser(?:e[ns]?)?\b|auf\s+dem\s+bild\s*:)/i.test(text)
    && /\b(?:tagesgerichte?|tageskarte|aktuelle\s+(?:speise)?karte)\b/i.test(text);
  if (ordinaryMenu && !namedFreeFood && !INDEPENDENT_PROMOTION_PATTERN.test(text)) {
    return 'Speisekartenvorschau ohne konkreten Angebotsvorteil';
  }
  const withoutIncidentalFree = text.replace(/\bfree\s+(?:trade|time|speech|spirit|cancellation|wifi|wi-fi)\b/gi, '');
  if (/\bfree\s+trade\b/i.test(text) && !INDEPENDENT_PROMOTION_PATTERN.test(withoutIncidentalFree)) return 'Freihandel ist kein Gratisangebot';
  if (/\b(?:itinerary|24\s*hours?\s+in|reiseplan)\b/i.test(text)
    && !/\b(?:rabatt|aktion|coupon|gutschein|bogo|1\s*\+\s*1|2\s*(?:for|für)\s*1)\b/i.test(text)) return 'Reiseplan statt konkretem Einzelangebot';
  if (/\bmercatin[oi]\s+di\s+natale\b/i.test(text)
      && /\bingresso\s+gratis\s*:\s*si\s+paga\s+solo\s+quello\s+che\s+compri\b/i.test(text)
      && !INDEPENDENT_PROMOTION_PATTERN.test(text)
      && !/\b(?:scont[oi]|buon[oi]|omagg[io]+)\b/i.test(text)) return 'Christkindlmarkt-Empfehlung ohne konkreten Vorteil';
  if (FOREIGN_REGISTRATION_SPAM_PATTERN.test(text)) {
    return 'ausländischer Registrierungs-/WhatsApp-Spam statt Wiener Deal';
  }
  if (PUBLIC_POLICY_POST_PATTERN.test(text) && !CONCRETE_CAMPAIGN_WINDOW_PATTERN.test(text)) {
    return 'politische Forderung statt tatsächlich verfügbarem Deal';
  }
  if (OPENING_TEASER_PATTERN.test(text) && !INDEPENDENT_PROMOTION_PATTERN.test(text)) {
    return 'Eröffnungs-Teaser ohne konkretes Angebot';
  }
  if (TOURISM_RECOMMENDATION_PATTERN.test(text) && !CONCRETE_CAMPAIGN_WINDOW_PATTERN.test(text)) {
    return 'Sehenswürdigkeits-/Freizeitempfehlung statt zeitlich begrenztem Deal';
  }
  if (INFORMATIONAL_WELLNESS_PATTERN.test(text) && !INDEPENDENT_PROMOTION_PATTERN.test(text)) {
    return 'Informationsbeitrag ohne konkretes Angebot';
  }
  return '';
}

export function getInboundForeignTravelPromotionReason(value) {
  const text = cleanPromotionText(value);
  if (!text || VIENNA_DEPARTURE_PATTERN.test(text)) return '';
  if (!INBOUND_VIENNA_TRAVEL_PATTERN.test(text) || !TRAVEL_PACKAGE_WINDOW_PATTERN.test(text)) return '';
  return 'Reisepaket nach Wien statt lokalem Wiener Deal';
}
