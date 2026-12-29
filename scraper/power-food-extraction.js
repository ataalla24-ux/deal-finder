import { discoverCashbackLinks, extractCashbackCampaign } from "./power-marktguru-cashback.js";
import { load } from "cheerio";
import crypto from "node:crypto";
import { extractLowFoodPrice } from "./food-discovery-utils.js";
import { parseExpiryDetails } from "./expiry-utils.js";
import { foodBenefitPhrase, foodGift, isTwoForOne, misleadingFoodPrice, nonProductFreebie, unavailableFoodPromotion } from "./merchant-benefit-signals.js";
import { discoveryRejection } from "./deal-discovery-policy.js";
import {
  getNonGuaranteedPromotionReason,
  getInfrastructureOnlyPromotionReason,
  getMembershipOnlyPromotionReason,
} from "./promotion-quality-utils.js";
import { isAllowedFoodUrl } from "./power-food-sources.js";

const FOOD =
  /weckerl|laugenring|mohnschnecke|baguette|dinkel|kornspitz|kaffee|coffee|cappuccino|espresso|melange|matcha|tee\b|kakao|heißgetränk|heissgetraenk|mocktail|cocktail|drink|spritz|bier|beer|wein|limonade|getränk|burger|pizza|pizzen|pasta|spaghetti|\bsteak\b|pommes|fries|kebab|kebap|döner|doener|schnitzel|hot.?dog|frühstück|breakfast|jause|brot|br[eö]t|breze|gebäck|semmel|knopferl|topfini|croissant|kuchen|strudel|dessert|(?<!pr)eis\b|menü|menu|gericht|hauptspeise|teller|bällchen|waffel|sandwich|falafel|sushi|ramen|fish|fisch|backfisch|lachs|schollen|garnelen|chicken|backhuhn|backhendl|snack|minis\s*xxl|schoko|mozartkugel|trüffel|süßwaren|kostprobe|verkostung|mittagsangebot|bowl|\bcola\b/i;
export { FOOD as FOOD_PRODUCT };
const PRICE =
  /(?:(?:€|\bEUR\b)\s*\d{1,3}(?:[,.]\d{1,2})?|\d{1,3}(?:[,.]\d{1,2})?\s*(?:€|EUR\b|Euro\b))/i;
const BENEFIT =
  /(?:[-−]\s*\d+\s*%|\d+\s*%\s*(?:rabatt|sparen|günstiger|billiger|off|discount))|\d+\s*\+\s*\d+|\b(?:gratis|kostenlos|geschenkt|statt|rabatt|discount)\b|\bkostenlos(?:e[rmns]?)?\s+(?:verkostung(?:en)?|kostproben?)\b/i;
const hasBenefit = text => BENEFIT.test(text) || foodBenefitPhrase(text, FOOD);
const PROMO =
  /aktion|angebot|special|happy\s*hour|vappy\s*hour|sonderpreis|vorteilspreis|aktionspreis|preiskracher|deal[- ]preis|kombiaktion|kaffeejause|bäckerjause/i;
const VIENNA = /\bwien\b|\bvienna\b|\b1(?:0[1-9]|1[0-9]|2[0-3])0\b/i;
const NEGATIVE =
  /(?:nicht|außer|ausser|ausgenommen)\s+(?:in\s+)?wien\b|wien\s+(?:ausgenommen|ausgeschlossen)|nur\s+(?:in\s+)?(?:graz|linz|salzburg|innsbruck)\b/i;
const FOREIGN =
  /(?:nur|ausschließlich|exklusiv)\s+(?:in\s+)?(?:deutschland|graz|salzburg|linz|innsbruck)|\b(?:USD|CHF|\$)\b/i;
export const foodText = (value) =>
  String(value || "")
    .replace(/[\u00ad\u200b-\u200d\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
function textOf($, el) {
  const copy = $(el).clone();
  copy.find("br").replaceWith(" ");
  copy.find("p,div,h1,h2,h3,h4,li,span").append(" ");
  return foodText(copy.text());
}
function canonical(value) {
  const u = new URL(value);
  u.hash = "";
  for (const k of [...u.searchParams.keys()])
    if (/^utm_|^fbclid$/.test(k)) u.searchParams.delete(k);
  return u.href;
}
function titleKey(v) {
  return foodText(v)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

// Campaign cards carry the comparison price. Their separate legal blocks carry
// participation, article numbers and restrictions. Match both before combining.
function ikeaCampaign($, legal, title) {
  const terms = textOf($, legal);
  const article = terms.match(/\bArt\.\s*(\d{3})\.(\d{3})\.(\d{2})\b/);
  if (!article) return null;
  const id = article.slice(1).join("");
  const headings = $('h2[class*="campaign__content__title"]').filter((_, node) => foodText($(node).text()) === title);
  if (headings.length !== 1) return null;
  const card = headings.parent();
  const link = card.find('a[href]').attr('href') || '';
  const product = link.match(/^https:\/\/www\.ikea\.com\/at\/de\/p\/([a-z0-9-]+)-(\d{8})\/?$/);
  const copy = foodText(card.children('p').text());
  if (!product || product[2] !== id || !/statt\s*€\s*\d/i.test(copy)) return null;
  return {
    title,
    text: foodText([title, copy, terms.slice(title.length)].join(' ')),
    method: 'merchant-card',
    // This SKU's official product page identifies a 256 g chocolate calendar.
    // Other calendars (including non-food products) retain the normal food check.
    confirmedFood: id === '10646580' && product[1] === 'vintersaga-adventskalender' && /\b256\s*g\b/.test(terms),
  };
}

function extractMabelsMocktailOffer($, source, pageUrl) {
  if (source.nonAlcoholicHappyHour !== "mabels"
      || new URL(pageUrl).hostname !== "mabels.at"
      || new URL(pageUrl).pathname !== "/") return null;
  const headings = $("#karte-highlights .highlight-row-heading")
    .filter((i, el) => foodText($(el).find("h3").text()) === "Aus unserer Bar");
  if (headings.length !== 1) return null;
  const block = headings.clone();
  block.find(".highlight-controls").remove();
  const sourceText = textOf($, block);
  // Only this reviewed independent discount can be separated. Additional
  // conditions or changed layouts must not be silently discarded.
  const match = sourceText.match(/^Aus unserer Bar Tägliche Happy Hour von (\d{1,2})[–-](\d{1,2}) Uhr: Cocktails (\d{1,2}(?:[,.]\d{1,2})?) € und Mocktails (\d{1,2}(?:[,.]\d{1,2})?) € billiger\.$/);
  if (!match || +match[1] > 23 || +match[2] > 24 || +match[1] >= +match[2]
      || Number(match[4].replace(",", ".")) <= 0) return null;
  if ($(".location-card").length !== 1) return null;
  const location = $(".location-card > p").filter((i, el) =>
    /^Laxenburger Straße 90\s+1100 Wien · Ecke Troststraße$/.test(textOf($, el)));
  if (location.length !== 1) return null;
  const address = "Laxenburger Straße 90, 1100 Wien";
  return {
    title: `${match[4]} € Rabatt auf Mocktails (${match[1]}–${match[2]} Uhr)`,
    text: `Tägliche Happy Hour von ${match[1]}–${match[2]} Uhr: Mocktails ${match[4]} € billiger.`,
    sourceText,
    address,
    method: "official-nonalcoholic-happy-hour",
  };
}

// The current price and all redemption conditions live together in one
// section of a page shared with unrelated competitions and past promotions.
function vapianoPastaTerms($) {
  const heading = $('main h2').filter((_, el) =>
    /^[-\s]*Teilnahmebedingungen\s+„Pasta del Giorno“$/i.test(foodText($(el).text())));
  if (heading.length !== 1) return null;
  const section = heading.nextUntil('h1,h2,h3,h4');
  const nodes = heading.parents().add(heading).add(section).add(section.find('*'));
  if (nodes.is('[hidden],template,[aria-hidden="true"]') || nodes.filter('[style]').toArray()
    .some(el => /display\s*:\s*none|visibility\s*:\s*hidden/i.test($(el).attr('style')))) return null;
  const lines = section.map((_, el) => textOf($, el)).get();
  const regular = lines.find(line => /^Im Rahmen der Aktion „Pasta del Giorno“ wird täglich /i.test(line))
    ?.match(/zum Sonderpreis von EUR (\d{1,2},\d{2}) angeboten\.$/);
  const app = lines.find(line => /^Mit der VAPIANO Lovers App profitieren registrierte Mitglieder /i.test(line))
    ?.match(/zum exklusiven App-Sonderpreis von EUR (\d{1,2},\d{2})\.$/);
  const text = foodText(lines.join(' '));
  if (!regular || !app || Number(app[1].replace(',', '.')) >= Number(regular[1].replace(',', '.'))
    || !/Die Aktion gilt ab dem \d{2}\.\d{2}\.20\d{2} bis auf Widerruf\./.test(text)
    || !/Das Angebot gilt in allen VAPIANO Restaurants in Österreich\./.test(text)
    || !text.includes(`Der exklusive App-Sonderpreis von EUR ${app[1]} ist in allen österreichischen VAPIANO Restaurants verfügbar, ausgenommen VAPIANO Linz.`)
    // Recheck participation if any Vienna-specific condition appears.
    || /Wien|Herrengasse/i.test(text)
    || !/ausschließlich direkt im Restaurant oder als Take-away über die VAPIANO Lovers App erhältlich/.test(text)
    || !text.includes(`Der App-Sonderpreis von EUR ${app[1]} wird nur bei Verwendung der VAPIANO Lovers App gewährt.`)
    || !/nicht für Bestellungen über externe Lieferdienste/.test(text)
    || !/Zoodles sind von der Aktion ausgeschlossen/.test(text)
    || !/nur am jeweiligen Tag der Ausweisung und solange der Vorrat reicht/.test(text)
    || !/nicht mit anderen Aktionen, Rabatten, Gutscheinen oder Promotions kombinierbar/.test(text)
    || /Aktion (?:ist (?:bereits )?beendet|wurde (?:beendet|widerrufen))|(?:nicht mehr (?:verfügbar|gültig)|gilt nicht mehr)/i.test(text)) return null;
  return { text, title: `Pasta del Giorno mit der VAPIANO Lovers App um ${app[1]} € statt ${regular[1]} €`, method: 'official-campaign-terms' };
}

export function discoverFoodLinks(
  html,
  source,
  pageUrl = source.url,
  limit = 4,
  previousDetailUrl,
) {
  if (source.cashbackCampaigns) return discoverCashbackLinks(html, pageUrl, previousDetailUrl).slice(0, limit);
  const $ = load(html);
  const links = new Set();
  $("a[href]").each((i, e) => {
    try {
      const u = canonical(new URL($(e).attr("href"), pageUrl).href);
      if (
        u !== canonical(pageUrl) &&
        isAllowedFoodUrl(u, source) &&
        source.linkPattern.test(u) &&
        !/impressum|privacy|datenschutz|jobs|karriere|teilnahmebedingungen/i.test(
          u,
        )
      )
        links.add(u);
    } catch {}
  });
  return [...links].slice(0, limit);
}

export function extractFoodExpiry(text, now) {
  const year = Number(
    new Intl.DateTimeFormat("en", {
      year: "numeric",
      timeZone: "Europe/Vienna",
    }).format(now),
  );
  const iso = (d, m, y) => {
    const v = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const dt = new Date(v + "T12:00:00Z");
    return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === v
      ? v
      : "";
  };
  const end = text.match(
    /\b(?:bis\s+|(?:ablauf(?:datum)?|aktionsende)\s*:\s*)(?:(?:zum|inklusive|inkl\.)\s+)?(\d{1,2})\.\s*(\d{1,2})\.\s*(20\d{2})?/i,
  );
  const compact = text.match(
    /(\d{1,2})\.\s*[-–]\s*(\d{1,2})\.\s*(\d{1,2})\.\s*(20\d{2})/,
  );
  const namedEnd = text.match(/\bbis\s+(?:zum\s+)?(\d{1,2}\.?\s+[a-zäöü]+)(?:\s+(20\d{2}))?\b/i);
  // An old yearless May offer must not be revived as next May's campaign.
  const namedUntil = namedEnd
    ? parseExpiryDetails(`${namedEnd[1]} ${namedEnd[2] || year}`, { now })?.date?.toISOString().slice(0, 10) || ""
    : "";
  const start = text.match(
    /\b(?:ab(?:\s+dem)?|vom|von)\s+(\d{1,2})\.\s*(\d{1,2})\.\s*(20\d{2})?/i,
  );
  const validUntil = end
    ? iso(+end[1], +end[2], +(end[3] || year))
    : compact
      ? iso(+compact[2], +compact[3], +compact[4])
      : namedUntil;
  const validFrom = start
    ? iso(+start[1], +start[2], +(start[3] || end?.[3] || year))
    : compact
      ? iso(+compact[1], +compact[3], +compact[4])
      : "";
  return {
    validFrom,
    validUntil,
    raw: end?.[0] || start?.[0] || compact?.[0] || (namedUntil ? namedEnd[0] : ""),
    recurring:
      /bis auf widerruf|bis auf wiederuf|jeden|täglich|wochentags|montag bis|freitag und samstag|(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\s*[-–]\s*(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)\b|(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag) ist \w+tag|\b(?:daily|everyday|every\s+(?:day|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i.test(
        text,
      ),
  };
}

// This template omits the year in the visible offer. Bind it to this exact
// webpage's publication date, so a retained article can never recur next year.
function weeklyBakeryOffer($, pageUrl, branchUrl) {
  const product = $('.produktbeschreibung');
  const name = foodText(product.children('h1').text());
  const text = textOf($, product.children('p'));
  if (product.length !== 1 || product.children('h1').length !== 1 || product.children('p').length !== 1
      || $('main').length !== 1 || textOf($, $('main')) !== foodText(name + ' ' + text)
      || !name || !text.includes(name) || product.closest('[hidden],[aria-hidden="true"]').length
      || product.find('[hidden],[aria-hidden="true"]').length
      || /\b(?:nicht|keine?\w*|abgelaufen|beendet|zurückgezogen|nur online)\b/i.test(text)) return null;

  const terms = text.match(/\bVom (\d{1,2})\. bis zum (\d{1,2})\. ([a-zäöü]+) erhalten Sie [^.!?\d]+? in allen Filialen von Montag bis Samstag, ausgenommen an Feiertage[n]?, um (\d{1,2})\s*% vergünstigt für nur (\d{1,2},\d{2})\s*€\.$/i);
  if (!terms || +terms[1] > +terms[2] || +terms[4] === 0 || Number(terms[5].replace(',', '.')) <= 0) return null;

  const records = [];
  for (const script of $('script[type="application/ld+json"]').toArray()) {
    try {
      const graph = JSON.parse($(script).text());
      const nodes = Array.isArray(graph['@graph']) ? graph['@graph'] : [graph];
      records.push(...nodes.filter(node => node?.['@type'] === 'WebPage' && node.url === pageUrl
        && node['@id'] === pageUrl && node.name === name + ' - Bäckerei Der Mann'));
    } catch { /* Ignore unrelated JSON-LD. */ }
  }
  if (records.length !== 1 || !/^\d{4}-\d\d-\d\dT/.test(records[0].datePublished || '')) return null;
  const published = new Date(records[0].datePublished);
  if (!Number.isFinite(+published)) return null;
  const localDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna' }).format(published);
  const monthName = new Intl.DateTimeFormat('de-AT', { month: 'long', timeZone: 'Europe/Vienna' }).format(published);
  if (monthName.toLowerCase() !== terms[3].toLowerCase()) return null;
  const isoDay = day => localDate.slice(0, 8) + day.padStart(2, '0');
  const validFrom = isoDay(terms[1]);
  const validUntil = isoDay(terms[2]);
  if (![validFrom, validUntil].every(day => Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day))
      || Math.abs(Date.parse(localDate) - Date.parse(validFrom)) > 7 * 86400000) return null;
  return {
    title: `${name} für ${terms[5]} € (−${terms[4]} %)`,
    text, confirmedDiscount: true, branchUrl, method: 'weekly-bakery-offer',
    dates: { validFrom, validUntil, raw: terms[0].slice(0, terms[0].indexOf(' erhalten')), recurring: false },
  };
}

export function extractFoodOffers(html, source, options = {}) {
  const now = options.now || new Date();
  const pageUrl = options.pageUrl || source.url;
  if (!isAllowedFoodUrl(pageUrl, source))
    return {
      deals: [],
      rejected: [{ reason: "foreign-redirect", url: pageUrl }],
      links: [],
    };
  if (source.cashbackCampaigns) {
    const row = extractCashbackCampaign(html, source, pageUrl, now);
    return { deals: row ? [row] : [], rejected: row || pageUrl === source.url ? [] : [{ reason: 'unconfirmed-cashback', url: pageUrl }], links: [] };
  }
  if (source.mediaOnly) return {deals:[],rejected:[],links:[]};
  const $ = load(html);
  const bakeryDetail = source.weeklyBakeryBranchUrl && new URL(pageUrl).origin === 'https://www.dermann.at'
    && /^\/aktion\/[a-z0-9-]+\/$/.test(new URL(pageUrl).pathname)
    && /\d{1,2}\s*% vergünstigt für nur/i.test(textOf($, $('.produktbeschreibung')));
  const bakeryOffer = bakeryDetail ? weeklyBakeryOffer($, pageUrl, source.weeklyBakeryBranchUrl) : null;
  $("script,style,noscript,nav,footer,header").remove();
  const bodyText = textOf($, $("body"));
  // Some merchant cards share a restrictive heading, such as lunch only.
  // Never lose that condition or guess it after the page layout changes.
  let offerContext = '';
  if (source.offerContextSelector) {
    const context = $(source.offerContextSelector);
    offerContext = textOf($, context);
    if (context.length !== 1 || !offerContext || offerContext.length > 300
        || !source.offerContextPattern?.test(offerContext)) {
      return { deals: [], rejected: [{ reason: 'missing-offer-context', url: pageUrl }], links: [] };
    }
  }
  const blocks = [];
  const rejected = [];
  const mocktailOffer = extractMabelsMocktailOffer($, source, pageUrl);
  if (mocktailOffer) blocks.push(mocktailOffer);
  // This official campaign puts its binding product/date conditions in a
  // separate footnote. Keep both periods separate; never use the longer one
  // for the shorter-lived products or borrow terms from another campaign.
  if (source.foodoraFootnote && new URL(pageUrl).pathname === '/') {
    const heading=$('h2').filter((i,e)=>/^1\s*\+\s*1\s*=\s*1$/.test(foodText($(e).text())));
    const notes=$('.column_attr > p').filter((i,e)=>/^\*\*\s+Beim Kauf/.test(foodText($(e).text())));
    if(heading.length===1 && notes.length===1){
      const note=foodText(notes.text());
      const parts=note.match(/^\*\*\s+(Beim Kauf eines McMuffin Fresh Chicken, Nougatburgers oder Hashbrowns über die Bestellplattform foodora bis 10:30 Uhr und bis inklusive \d{2}\.\d{2}\.20\d{2}) oder (beim Kauf eines (.+?) über die Bestellplattform foodora bis inklusive \d{2}\.\d{2}\.20\d{2}) (erhalten .+)$/);
      // The current main campaign has different products. Its own title and
      // expiry must never extend the previous Royal TS / Nuggets offer.
      const mainTitle = new Map([
        ['Hamburger Royal TS, Crispy Veggie Burgers, Filet-o-Fish, 6er Chicken McNuggets oder McPops® Strawberry, McPops® Chocolate oder McPops® Stracciatella', '1+1 Burger, Nuggets oder McPops über foodora'],
        ['Big Mac, McChicken, Filet-o-Fish, Crispy Veggie Burger oder McPops® Strawberry, McPops® Chocolate oder McPops® Stracciatella', '1+1 Big Mac, McChicken, Filet-o-Fish, Crispy Veggie Burger oder McPops über foodora'],
      ]).get(parts?.[3]);
      if(parts && mainTitle && /ein zweites Exemplar des jeweils gewählten Produktes gratis/.test(parts[4])
          && /Mindestbestellwert unverändert/.test(parts[4])
          && /In allen teilnehmenden Restaurants in Österreich/.test(parts[4])
          && /www\.foodora\.at\/mcdonalds/.test(parts[4])){
        blocks.push({text:`${parts[1]} ${parts[4]}`,title:"1+1 Frühstück bei McDonald's über foodora",method:'official-campaign-footnote'});
        blocks.push({text:`${parts[2]} ${parts[4]}`,title:mainTitle,method:'official-campaign-footnote'});
      }else rejected.push({reason:'campaign-footnote-changed',url:pageUrl});
    }
  }
  // Only opt-in merchants with verified promotional image captions. Keep the
  // exact source text; this neither performs OCR nor establishes Vienna scope.
  if (source.imageOfferSelector) {
    $(source.imageOfferSelector).each((i, el) => {
      const image = $(el);
      if (image.closest('template,[hidden],[aria-hidden="true"]').length
          || image.parents().add(image).filter('[style]').toArray()
            .some(node => /display\s*:\s*none|visibility\s*:\s*hidden/i.test($(node).attr('style')))) return;
      const text = foodText(image.attr("alt"));
      const link = image.closest("a").attr("href") || "";
      if (text.length < 18 || text.length > 1600 || /jobs|karriere|gewinnspiel/i.test(link)) return;
      if (FOOD.test(text) && ((PROMO.test(text) && PRICE.test(text)) || hasBenefit(text))) {
        blocks.push({ text, title: text, method: "official-image-alt" });
      }
    });
  }
  const add = (el, method, title) => {
    if (source.name === 'IKEA Food' && pageUrl === source.url && method === 'merchant-card') {
      const heading = foodText($(el).children('h2').first().text());
      const campaign = ikeaCampaign($, el, heading);
      if (campaign) { blocks.push(campaign); return; }
    }
    const text = foodText([offerContext, textOf($, el)].filter(Boolean).join(' '));
    if (text.length >= 18 && text.length <= 16000)
      blocks.push({
        text,
        title: foodText(title || $(el).find(source.titleSelector || "h1,h2,h3,h4").first().text()),
        method,
      });
  };
  if (source.weeklyBakeryBranchUrl && new URL(pageUrl).origin === 'https://www.dermann.at'
    && new URL(pageUrl).pathname.startsWith('/verwoehnpass/')) {
    // The undated coffee pass shares a monthly page with a different stamp card.
    // Read the complete coffee terms together. A city in the product name is
    // not branch evidence, and the other offer's month is not a coffee expiry.
    const month = new Intl.DateTimeFormat('de-AT', { month: 'long', year: 'numeric', timeZone: 'Europe/Vienna' }).format(now);
    const heading = $('main h2').filter((_, el) => foodText($(el).text()) === 'DerMann verwöhnt aber auch Kaffeeliebhaber');
    const section = heading.parent('div').nextAll();
    const text = textOf($, section);
    const eligible = /^Wenn Sie bei uns immer wieder gerne eine Tasse ILLY-Caffè trinken, kommen Sie mit dem Kaffee-Pass in den Genuss einer Gratis-Tasse Wiener Melange! Verlangen Sie bitte bei Ihrem nächsten Besuch einen Kaffee-Pass und bei jeder Tasse Kaffee einen „Kaffeepunkt“, den Sie auf den Pass kleben\. Sind (\d{1,2}) Kaffeepunkte aufgeklebt, verwöhnen wir Sie mit einer Gratis-Tasse Wiener Melange\.$/.exec(text);
    const monthHeading = $('main h1');
    const hidden = monthHeading.parents().add(monthHeading).add(monthHeading.find('*'))
      .add(heading.parents()).add(heading).add(heading.find('*')).add(section).add(section.find('*'));
    if (monthHeading.length === 1 && foodText(monthHeading.text()) === month && heading.length === 1
      && eligible && Number(eligible[1]) > 0 && !hidden.is('template,[hidden],[inert],[aria-hidden="true"]')
      && !hidden.filter('[style]').toArray().some(el => /display\s*:\s*none|visibility\s*:\s*hidden/i.test($(el).attr('style')))
      && !/\b(?:nicht|außer|ausgenommen|beendet|abgelaufen|ausschließlich|erst ab)\b/i.test(bodyText)) {
      blocks.push({ text, title: `Wiener Melange gratis mit ${eligible[1]} Kaffeepunkten`, method: 'coffee-pass-terms',
        conditional: true });
    } else rejected.push({ reason: 'unconfirmed-coffee-pass-terms', url: pageUrl });
  } else if (bakeryDetail) {
    if (bakeryOffer) blocks.push(bakeryOffer);
    else rejected.push({ reason: 'unconfirmed-weekly-bakery-offer', url: pageUrl });
  } else if (source.name === 'Vapiano' && pageUrl === 'https://www.vapiano.at/teilnahmebedingungen/') {
    const offer = vapianoPastaTerms($);
    if (offer) blocks.push(offer);
    else rejected.push({ reason: 'unconfirmed-pasta-terms', url: pageUrl });
  } else if (source.adjacentOfferSelector) {
    $(source.adjacentOfferSelector).each((i, el) => {
      const next = $(el).next('.elementor-widget-heading');
      if (next.length) add($(el).add(next), 'merchant-card');
    });
  } else if (source.singleOfferPattern?.test(pageUrl))
    add($("main").length ? $("main") : $("body"), "official-detail");
  else {
    if (source.selector)
      $(source.selector)
        .filter((i, e) => !$(e).parents(source.selector).length)
        .each((i, e) => add(e, "merchant-card"));
    // Include self-contained offers outside links. Select the smallest block
    // containing a benefit and product; never stitch adjacent offers together.
    if (!source.selector)
      $('h1,h2,h3,h4,p,[class*="heading"],.featured-title').each((i, e) => {
        if (!PROMO.test($(e).text()) && !hasBenefit($(e).text())) return;
        let node = $(e);
        for (
          let depth = 0;
          depth < 5 && node.length;
          depth++, node = node.parent()
        ) {
          const txt = textOf($, node);
          if (node.is("h1,h2,h3,h4")) continue;
          if (txt.length > 2400) break;
          if (
            FOOD.test(txt) &&
            (hasBenefit(txt) || (PROMO.test(txt) && PRICE.test(txt))) &&
            txt.length > 30
          ) {
            add(node, "semantic-block", $(e).text());
            break;
          }
        }
      });
  }
  const found = new Map();
  for (const b of blocks) {
    const t = b.text;
    let reason = discoveryRejection({ title: b.title, description: t });
    if (reason) {
      rejected.push({ reason, title: b.title, text: t.slice(0, 220) });
      continue;
    }
    // Only the Vienna merchant parser supplies individually checked,
    // complete promotion cards like “50 % auf Pizza”. Keep the
    // normal page-wide benefit heuristic and the original text unchanged.
    const percentCard = b.method === 'merchant-card' && options.merchantPercentCards instanceof Set
      && source.name === 'merchant-website:' + new URL(pageUrl).hostname && options.merchantPercentCards.has(t);
    const pricePromotion =
      (PROMO.test(t) ||
        (b.method === "merchant-card" && source.currentOffers)) &&
      PRICE.test(t);
    if (!b.confirmedFood && !FOOD.test(t)) reason = "not-food-drink";
    else if (unavailableFoodPromotion(t)) reason = "inactive-promotion";
    else if (misleadingFoodPrice(t)) reason = "no-concrete-benefit";
    else if (!b.confirmedDiscount && !percentCard && !hasBenefit(t) && !pricePromotion && !extractLowFoodPrice(t))
      reason = "no-concrete-benefit";
    else if (
      nonProductFreebie.test(t) || /(?:gratis|kostenlos(?:er|e)?)\s+(?:versand|lieferung|abholung|wlan)/i.test(
        t,
      )
    )
      reason = "non-food-free-service";
    else
      reason =
        getNonGuaranteedPromotionReason(t) ||
        getInfrastructureOnlyPromotionReason(t) ||
        getMembershipOnlyPromotionReason(t);
    if (
      !reason &&
      /symbolfotos?.{0,60}kein anspruch|kein anspruch auf.{0,70}(?:gutschein|prämie)|mit etwas glück/i.test(
        t,
      )
    )
      reason = "unconfirmed-personalized-reward";
    if (
      !reason &&
      (NEGATIVE.test(t) ||
        FOREIGN.test(t) ||
        (/\b(?:filiale|standort|restaurant)\s+(?:in\s+)?(?:graz|linz|salzburg|innsbruck)\b/i.test(
          t,
        ) &&
          !VIENNA.test(t) &&
          !/allen|österreichweit/i.test(t)))
    )
      reason = "outside-vienna";
    if (
      !reason &&
      /gilt nicht im.{0,50}restaurant/i.test(t) &&
      /gutschein/i.test(t)
    )
      reason = "non-food-redemption";
    if (
      !reason &&
      /\b(?:B2B|franchisepartner|gastronomiebelieferung|tiefkühl-backwaren)\b/i.test(
        t,
      )
    )
      reason = "business-only";
    if (reason) {
      rejected.push({ reason, title: b.title, text: t.slice(0, 220) });
      continue;
    }
    const dates = b.dates || extractFoodExpiry(t, now);
    if (b.method === 'official-campaign-terms' && !dates.validFrom) {
      rejected.push({ reason: 'invalid-campaign-start', url: pageUrl });
      continue;
    }
    const today = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Europe/Vienna",
    }).format(now);
    if ((dates.validUntil || dates.validOn || "9999") < today) {
      rejected.push({
        reason: "offer-expired",
        title: b.title,
        text: t.slice(0, 220),
      });
      continue;
    }
    // An address in a site's footer alone does not establish campaign scope.
    const inText = VIENNA.test(t);
    const registeredAddress = b.address || (source.address && source.locationEvidenceUrl ? source.address : "");
    const registered = Boolean(registeredAddress);
    const nationwide =
      /in allen.{0,65}(?:österreich|oesterreich)|österreichweit|in ganz österreich/i.test(
        t,
      );
    const merchantAll =
      /in allen.{0,50}filialen/i.test(t) && (Boolean(b.branchUrl) || VIENNA.test(bodyText));
    const scope = inText
      ? "offer-text"
      : registered
        ? "merchant-address"
        : nationwide
          ? "austria-wide"
          : merchantAll
            ? "merchant-branches"
            : "";
    let title = b.title || t.split(/(?<=[.!?])\s/)[0];
    if (b.method === "official-detail") {
      const headings = $("h1,h2,h3,h4")
        .map((i, e) => foodText($(e).text()))
        .get();
      title = headings.find((h) => /\d+\s*%|\d+\s*\+\s*\d+/.test(h)) || title;
    }
    // Retain source wording; do not invent a summary or silently truncate it.
    if ((!b.confirmedFood && !FOOD.test(title)) || (!hasBenefit(title) && !PRICE.test(title))) {
      const clause = t
        .split(/(?<=[.!?])\s/)
        .find(
          (s) =>
            FOOD.test(s) &&
            (hasBenefit(s) || PRICE.test(s)) &&
            s.length <= 160,
        );
      if (clause && !/\d+\s*%|\d+\s*\+\s*\d+/.test(title)) title = clause;
    }
    if (title.length < 25 && !PRICE.test(title)) {
      const price = t.match(PRICE);
      const lead = price ? t.slice(0, price.index + price[0].length) : t;
      if (lead.length <= 180) title = lead;
    }
    if (title.length > 180)
      title = `${source.brand || source.name}: Angebot – Details ansehen`;
    const category =
      /kaffee|coffee|cappuccino|melange|heißgetränk|kaffeejause/i.test(title)
        ? "kaffee"
        : /cocktail|spritz|drink|getränk|bier|beer/i.test(title)
          ? "trinken"
          : source.category;
    const bogo = b.method === 'official-campaign-footnote' || /\d+\s*\+\s*\d+/.test(t) || isTwoForOne(t);
    const conditional =
      b.conditional === true || /\b(?:kauf|bestell|mitglied|punkte|coupon|markerl|ab einem|zu jedem|zweite|zweiten|mindestbestellwert|stempelkarte|ab \d+|bei anmeldung|bei registrierung|with purchase|when you buy)\w*/i.test(
        t,
      );
    // A printed zero is the benefit itself. Other prices and purchase
    // requirements keep the offer out of the unconditional free category.
    const paid = PRICE.test(t.replace(/\b(?:für|fuer)\s+0(?:[,.]00)?\s*(?:€|eur(?:o)?\b)/gi, ' '));
    const type = bogo
      ? "bogo"
      : (/\b(?:gratis|kostenlos\w*|geschenkt)\b/i.test(t) || foodGift(t)) && !conditional && !paid
        ? "gratis"
        : "rabatt";
    const key = titleKey(t);
    const url = canonical(pageUrl);
    const deal = {
      id:
        "power-food-" +
        crypto
          .createHash("sha1")
          .update(`${source.name}|${url}|${titleKey(title)}`)
          .digest("hex")
          .slice(0, 12),
      brand: source.brand || source.name,
      source: source.name,
      originSource: "power-official-food",
      title,
      description: t,
      url,
      category,
      type,
      logo: category === "kaffee" ? "☕" : category === "trinken" ? "🥤" : "🍽️",
      discoveredAt: now.toISOString(),
      lastCheckedAt: now.toISOString(),
      qualityScore: scope ? 78 : 48,
      priority: 2,
      votes: 0,
      hot: false,
      isNew: true,
      distance: registered
        ? registeredAddress
        : scope === "austria-wide"
          ? "Teilnehmende Filialen in Österreich – Wiener Filiale prüfen"
          : inText || merchantAll
            ? "Wien – Filiale laut Angebot"
            : "Ort prüfen",
      ...(registered ? { address: registeredAddress, city: "Wien" } : {}),
      ...(dates.validUntil ? { validUntil: dates.validUntil } : {}),
      ...(dates.validFrom ? { validFrom: dates.validFrom } : {}),
      ...(dates.validOn ? { validOn: dates.validOn } : {}),
      expires: dates.validUntil || dates.validOn || "Siehe Originalangebot",
      missingFields: [
        ...(!scope ? ["Ort"] : []),
        ...(!dates.validUntil && !dates.validOn ? ["Ablauf"] : []),
      ],
      evidence: {
        offerTiming: {
          kind: dates.validUntil
            ? "end"
            : dates.recurring
              ? "recurring"
              : "start",
          validFrom: dates.validFrom,
          validUntil: dates.validUntil,
          recurring: dates.recurring,
          matchedText: dates.raw,
        },
        source: "official-merchant-page",
        merchantSourceKey: source.name,
        sourceUrl: url,
        checkedAt: now.toISOString(),
        textSample: t,
        ...(b.sourceText ? { originalOfferText: b.sourceText } : {}),
        extractionMethod: b.method,
        contentHash: crypto.createHash("sha256").update(t).digest("hex"),
        locationScope: scope,
        locationEvidenceUrl: b.branchUrl || (registered && !b.address ? source.locationEvidenceUrl : url),
      },
      reviewRequired: true,
    };
    const previous = found.get(key);
    if (!previous || previous.description.length < t.length)
      found.set(key, deal);
  }
  const rows = [...found.values()];
  // Prefer complete merchant cards over nested title/paragraph duplicates.
  const deals = rows.filter(
    (a) =>
      !rows.some(
        (b) =>
          a !== b &&
          b.description.length > a.description.length &&
          b.description.includes(a.description),
      ),
  );
  return {
    deals,
    rejected,
    links: discoverFoodLinks(html, source, pageUrl),
    pageText: bodyText,
  };
}
