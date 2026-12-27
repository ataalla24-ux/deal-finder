// Cheap, read-only first pass for every observed post, including the saved
// queue. A negative decision applies to this revision only. Nothing here
// supplies offer evidence, approves a deal or marks a post as seen.
import { offerRank } from './instagram-media-order.js';
import { foodOfferIntent, hasDiscountHint } from './social-food-signals.js';

const DAY = 86400000;
const clean = v => typeof v === 'string' ? v.normalize('NFKC').replace(/\s+/gu, ' ').trim() : '';
const prose = v => clean(v).replace(/(?:https?:\/\/|[#@])\S+/giu,' ').replace(/\s+/gu,' ').trim();
const words = text => text.match(/[\p{L}]{3,}/gu) || [];
const ordinary = reason => ['no-concrete-offer','general-recommendation'].includes(reason);

// Deliberately over-detect offers, including hashtags, OCR mistakes and
// international copy. Missing an offer is more costly than keeping a hint.
const offer = /(?:[%€$£₺🎁]|[0-9]\s*[+x×]\s*[0-9]|\b[12]\s*:\s*1\b|\b\d{1,3}[.,]\d{2}\b|euro|preis|nur\s+\d|um\s+\d|\bfor\s+\d|today only|heute nur|nur heute|billig|deal|proben?|2\s*(?:fuer|für|for|statt)|\b(?:1|ein[es]?|zwei|zweite[rs]?|doppelt|second|one|two)\s+(?:zahlen|bezahlen|kaufen|bekommen|mitnehmen|buy|pay|get)|die ersten|first \d+|sparen|gratis|kostenl|kostenfrei|geschenk|rabatt|günstig|billiger|angebot|gutschein|aktion|bonus|vorteil|gespart|spare?n?\b|verkost|probier|zugabe|aufs\s*haus|auf\s*uns|halb(?:er|en|e)?\s*preis|zum\s*preis|eröff|eroeff|jubiläum|geburtstag|special|promo|[o0]pening|new\s+locati|reopening|anniversary|free|bogo|giveaway|coupon|voucher|deal|offer|save\b|discount|on\s+us|two\s+for|zwei\s+für|complimentary|cadeau|gratuit|offert|sconto|omaggio|bedava|ücretsiz|indirim|ikram|hediye|besplat|popust|poklon|gr[aá]tis|degustation|مجانا|مجاني|خصم|скидк|бесплат|безкоштов|免费|半价|買一|买一)/iu;
const announcement = /(?:betriebsurlaub|winterpause|feiertags(?:pause|öffnungs)|feiertag(?:e|en)?\s+geschlossen|[öo]ffnungszeiten|öffnungszeit|\bgeschlossen\b|ruhetag|holiday (?:closure|break|hours)|closed (?:from|until|on|for)|we(?:'re| are) closed|weihnachtspause|frohe weihnachten|frohes fest|guten rutsch|merry christmas|happy holidays|happy new year|wir suchen (?:dich|verstärkung|mitarbeiter)|stellenanzeige|now hiring|we(?:'re| are) hiring|security incident|betrugswarnung|fraudulent messages|fake accounts?)/iu;
const unrelated = /(?:\bhandstandtraining\b|\b(?:fashion creators?|style club|outfit inspo|outfit of the day)\b|\bpostcard from (?:vienna|wien)\b|\bskyline photography\b|\bimmobilien(?:makler|markt)\b|\bwohnung (?:zu vermieten|zu verkaufen)\b|\bmietwohnung|\bhochzeitsfotograf|\bpersonal training\b|\bskin care routine\b|\bfitnessstudio|\breal estate agent\b|\bphotography tips\b)/iu;
const gastronomy = /(?:essen|trinken|frühstück|fruehstueck|mittag|speise|küche|kaffee|café|cafe|coffee|barista|bakery|bäckerei|restaurant|food|dinner|lunch|brunch|pizza|burger|döner|keba[bp]|sushi|pasta|ramen|bowl|wrap|brot|menu|menü|getränk|drink|gastronom|kuchen|eiscreme|torte|chocolate|schnitzel|buffet|dessert|waffel|latte|suppe|sandwich)/iu;
const multilingual = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;
const information = /(?:reservier|reservat|book (?:your|a) table|tisch buchen|unsere[mnr]? team|unser(?:e|er|en|em)? (?:küche|restaurant|team|lokal|geschichte|mitarbeiter)|hinter den kulissen|behind the scenes|hergestellt|zubereit|handgemacht|zutaten|rezept|hausgemacht|ingredients|recipe|homemade|tradition|weihnachtsfeier|atmosphäre|atmosphere|handcrafted|made with|meet (?:our|the)|einblick|rückblick|impressionen)/iu;

// A short announcement can be conclusive when the merchant and the complete
// original photo independently name the same subject. A generic invitation,
// product description or "#jobs" alone never supplies this corroboration.
const corroboratedNotices = [
  /\b(?:betriebsferien|sommerpause|sommerurlaub|urlaubspause|umbaupause|renovierungspause|feiertagsruhe|weihnachtsurlaub|auf urlaub|im urlaub|closed for renovations)\b/iu,
  /\b(?:(?:frohe|schöne|besinnliche|erholsame|friedliche|fröhliche) (?:feiertage|ostern|weihnachten)|frohes neues jahr|prosi?t neujahr|happy easter|season['’]s greetings)\b/iu,
  /\b(?:jetzt bewerben|bewirb dich|bewerbungen an|stellenausschreibung|verstärkung gesucht|mitarbeiter(?:innen)? gesucht|werde teil unseres teams|join our team)\b/iu,
];
const tableBooking = /\b(?:tischreservierung(?:en)?|tisch (?:reservieren|buchen)|reserviert euren tisch|reserviere deinen tisch|table reservations?|book your table)\b/iu;

// These are reasons to abstain, never proof of a deal. Preserve weak cues
// which OCR can split or obscure, including figures with no currency sign.
function ambiguousCopy(text) {
  const compact = text.toLowerCase().replace(/[\s._\-\u200b-\u200d]/gu,'');
  return offer.test(compact)
    || /(?:gratls|umsonst|aufshaus|gehtaufuns|reduziert|nachlass|prozent|freigetränk|freikaffee|einlösen|codewort|mitdemcode|gewinnspiel|verlosung|schenken|wirladeneuchein|wirladendichein|onthehouse|halfprice|buyone|payone|twofor|cashback|flashsale)/u.test(compact)
    || /(?:\b(?:code|sale|off|inklusive|inkl|statt|solange der vorrat|nur am|nur bis|nur für|bei bestellung|bei abholung|beim kauf|ab einem|happy hour|zweite[nrs]?|dazu|doppelt|plus|weniger|upgrade)\b|[+×🎟💸]|(?:swipe|mehr dazu|details im|nächsten bild|zweiten bild|link in (?:der )?bio))/iu.test(text)
    || /\p{N}/u.test(text.replace(/\b(?:[01]?\d|2[0-3]):[0-5]\d\b/gu,''));
}

// A video sample cannot establish silence throughout a reel. A merged OCR
// transcript does not prove that every panel in a gallery was legible.
export function completeEditorialPhoto(item, evidence) {
  const text = clean(evidence?.ocrText);
  const original = new Set(words(prose(item?.caption).toLowerCase()));
  const overlap = new Set(words(text.toLowerCase()).filter(word=>word.length>=4 && original.has(word)));
  return Boolean(overlap.size >= 2 && item?.media_type === 'IMAGE' && item.media_url && !item.children?.data?.length
    && !item.children?.incomplete && !item.children?.paging?.next && !item.children?.length
    && fullyRead(item,evidence) && !evidence.errors?.length && !evidence.warnings?.length
    && !evidence.aiFailure && !evidence.aiError && !evidence.awaitingVerification && !evidence.reviewGap
    && !evidence.panels && !evidence.segments && !evidence.videoFrameCount
    && !evidence.mediaRetryAt && !evidence.retryableFailure && !evidence.partialOriginal
    && words(text).length >= 4 && (text.match(/\p{L}/gu)?.length || 0) >= Math.max(18, text.length * .4)
    && text.length < 3900 && !evidence.truncatedText);
}

function fullyRead(item, evidence) {
  if (!evidence || evidence.assetCount < 1 || evidence.availableAssetCount !== evidence.assetCount
    || !Number.isSafeInteger(evidence.assetCount) || (!evidence.imageCount && !evidence.videoFrameCount)) return false;
  if (item.media_type === 'IMAGE') return evidence.imageCount === 1 && evidence.assetCount === 1;
  if (item.media_type === 'CAROUSEL_ALBUM') {
    const children = item.children?.data;
    return Array.isArray(children) && children.length === evidence.assetCount
      && children.every(v=>v?.media_type==='IMAGE') && evidence.imageCount===children.length;
  }
  return ['VIDEO','REELS'].includes(item.media_type) && evidence.videoFrameCount >= 4
    && Boolean(item.media_url);
}

export function assessMediaText(entry, validEvidence, now) {
  const item = entry.item;
  const caption = clean(item.caption), ocr = clean(validEvidence?.ocrText);
  const text = caption + '\n' + ocr;
  const rank = offerRank(entry, validEvidence, now);
  const direct = hasDiscountHint(caption) || foodOfferIntent(caption) > 0;
  if (/(?:opening\s+(?:hours?|times?)|100\s*%\s*(?:vegan|bio|organic))/iu.test(text)
      && !direct && rank<6) return 'uncertain';
  if (direct || rank >= 6 || offer.test(text)) return direct || rank>=8 ? 'offer-hint' : 'possible-offer';
  if (!caption || !prose(caption)) return 'media-needed';
  if (caption.length >= 3900 || ocr.length >= 3900 || multilingual.test(prose(text))) return 'uncertain';
  const original = prose(caption);
  if (words(original).length < 6) return 'uncertain';
  if (validEvidence && (ambiguousCopy(text) || multilingual.test(text))) return 'uncertain';
  // A specific off-topic or closure notice may be clear from the original
  // alone. Ambiguous business and general food posts still need the asset.
  if (!gastronomy.test(text) && unrelated.test(original)
      && ['creator','discovery'].includes(entry.context?.account?.accountType)) return 'other-topic';
  if (announcement.test(original) && !gastronomy.test(original)
      && /(?:\b(?:sind|bleiben|haben|ist|bleibt)\b.{0,45}\bgeschlossen\b|closed |betriebsurlaub|winterpause|weihnachtspause|security incident|betrugswarnung|now hiring|we(?:'re| are) hiring|stellenanzeige)/iu.test(original)) return 'notice';
  if (!fullyRead(item,validEvidence)) return 'media-needed';
  const letters = ocr.match(/\p{L}/gu)?.length || 0;
  if (letters < 18 || words(ocr).length < 4 || letters < ocr.length * .4) return 'uncertain';

  // With a fully read photo set, a substantial caption and matching,
  // legible editorial copy, absence of any benefit cue can close the local
  // review. Keep ambiguous, price-like and short image-only posts open.
  const distinct = new Set(words(original.toLowerCase()));
  const overlap = new Set(words(ocr.toLowerCase()).filter(w=>w.length>=4 && distinct.has(w)));
  if (distinct.size >= 15 && overlap.size >= 3 && !/\d/.test(ocr)
    && words(ocr).length >= 7 && item.media_type==='IMAGE') return 'editorial';
  if (overlap.size >= 2 && announcement.test(original)) return 'notice';
  if (overlap.size >= 2 && words(original).length >= 11 && information.test(original)) return 'editorial';
  if (completeEditorialPhoto(item,validEvidence)) {
    const printed = prose(ocr);
    if (corroboratedNotices.some(topic=>topic.test(original) && topic.test(printed))) return 'notice';
    if (tableBooking.test(original) && tableBooking.test(printed)) return 'editorial';
  }
  return 'uncertain';
}

export function screenMediaQueue({ entries, previous, now, maxAgeDays, cache, usable, reason, enabled, requireComplete = false }) {
  const decisions = new Map(), closed = new Map(), conflicts = new Set(), pendingIds = new Set();
  const counts = {}, types = {}, initial = new Set();
  const increment = (obj,key) => {obj[key]=(obj[key]||0)+1;};
  for (const e of previous || []) if (e?.item?.id) initial.add(String(e.item.id));
  const distinct = new Set();
  const consider = (row, oldOnly=false) => {
    const id = String(row?.item?.id || '').trim();
    if (!id || (oldOnly && distinct.has(id))) return;
    if (distinct.has(id)) conflicts.add(id);
    distinct.add(id);
    const cached = Object.hasOwn(cache,id) ? cache[id] : null;
    const valid = cached?.aiPending && !cached.ai && !cached.awaitingVerification && usable(row,cached) ? cached : null;
    const tag = assessMediaText(row,valid,now);
    const age = +now - Date.parse(row.item.timestamp);
    if (!decisions.has(id) || tag==='offer-hint') decisions.set(id,tag);
    if ((requireComplete && !completeEditorialPhoto(row.item,valid)) || oldOnly || !enabled || !Number.isFinite(age) || age < 0 || age > maxAgeDays*DAY
        || !['notice','other-topic','editorial'].includes(tag) || row.mediaRetry
        || row.item._mediaEvidence || (cached && !valid) || (row.mediaLastAttemptAt && !valid)
        || !ordinary(reason?.(row,valid || {}))) return;
    closed.set(id,tag);
  };
  for (const entry of entries) consider(entry);
  // Keep the text census complete even for queue rows just past their age
  // boundary. An age-out must not be reported as a successful review.
  for (const entry of previous || []) consider(entry,true);
  for (const id of conflicts) closed.delete(id);
  for (const [id,tag] of decisions) {increment(counts,tag); if(initial.has(id))pendingIds.add(id);}
  for (const tag of closed.values()) increment(types,tag);
  return { decisions,closed,conflicts,requireComplete, summary:{screened:decisions.size,prior:initial.size,priorScreened:pendingIds.size,
    bySignal:counts,closedBeforeOcr:closed.size,byDecision:types,closedAfterOcr:0} };
}

export function settleAfterOcr(screen,entry,evidence,now,reason) {
  const id=String(entry.item.id);
  if ((screen.requireComplete && !completeEditorialPhoto(entry.item,evidence)) || screen.conflicts.has(id) || entry.mediaRetry || !fullyRead(entry.item,evidence) || !evidence.ocrText || evidence.aiError || evidence.ai
    || evidence.mediaRetryAt || evidence.retryableFailure || evidence.errors?.length || evidence.warnings?.length) return false;
  const tag = assessMediaText(entry,evidence,now);
  if (!['notice','other-topic','editorial'].includes(tag) || !ordinary(reason?.(entry,evidence))) return false;
  screen.closed.set(id,tag);
  screen.summary.closedAfterOcr++;
  const totals=screen.summary.byDecision;
  totals[tag]=(totals[tag]||0)+1;
  return true;
}
