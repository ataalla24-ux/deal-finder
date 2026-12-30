// Scheduling only. Never promotes a post or supplies a missing product, value,
// city or date. Only source copy, local OCR and speech may inform admission.
import {discoveryRejection, isVorteilsclubDeal} from './deal-discovery-policy.js';
import {locationConflictReason} from './deal-factual-guards.js';
import {extractActiveOfferWindow, hasViennaInstagramEvidence, isYesterdayOnlyOffer} from './instagram-ai-validity-utils.js';
import {isHalfPrice, isTwoForOne, misleadingFoodPrice, nonProductFreebie,
  unavailableFoodPromotion} from './merchant-benefit-signals.js';
import {isSocialRepost} from './social-food-signals.js';
import {completeEditorialPhoto} from './instagram-media-triage.js';

const dayMs = 86400000;
export const strongDiscountPercent = 30;
const local = new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Vienna',dateStyle:'short'});
const clock = new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Vienna',timeStyle:'short',hourCycle:'h23'});
const reject = reason=>({route:'reject',reason});
const defer = reason=>({route:'defer',reason});
const clean = value=>typeof value==='string' ? value.normalize('NFKC').trim() : '';
const city = /\b(?:wien|vienna|1(?:0[1-9]|1\d|2[0-3])0)\b/iu;
const districtAddress = text=>hasViennaInstagramEvidence(text) &&
  /\b[\p{L}-]+(?:stra(?:ß|ss)e|platz|gasse|weg|ring)\s+\d{1,4}\b/iu.test(text);
const elsewhere = /\b(?:graz|salzburg|linz|innsbruck|klagenfurt|villach|berlin|münchen|hamburg|zürich|prag|wiener neustadt|baden bei wien|parndorf|st\.? pölten)\b/iu;
const food = /(?<!\p{L})(?:kaffee|coffee|cappuccino|espresso|melange|latte|matcha|tee|tea|pizza|pizzen|pizzas|burger|döner|keba[bp]|dürüm|croissants?|waffeln?|desserts?|frühstück|breakfast|eis|eiskugel|kuchen|torte|drinks?|getränke?|limonade|snacks?|sushi|bowls?|pasta|gebäck|sandwich(?:es)?|menüs?|menus?|speisen|essen|gerichte?|food|buffet|brunch|lunch|mittagsmenü|eiskaffee|ramen|dumplings?|pommes|schnitzel|bagels?|donuts?|baklava|wraps?|smoothies?|cola|pepsi|bubbletea|eintritt|tickets?|entry|admission|krapfen|kindergerichte?|kinderspeisen?|nudeln|noodles?|lachsmaki|maki|softdrinks?|falafel|gelato|shawarmas?|pancakes?|ice cream|bubble tea)(?!\p{L})/iu;
const gift = /\b(?:gratis|kostenlos(?:e[rmns]?)?|kostenfrei(?:e[rmns]?)?|geschenkt|aufs haus|geht auf uns|spendier(?:e|en|t)|free|on the house|complimentary)\b|(?:für|um)\s+0(?:[.,]00)?\s*(?:€|euro\b)/iu;
const opening = /(?:eröff|eroeff|(?:re)?opening(?! hours)|neu eröffnet)/iu;
const clue = /(?:gratis|free|kostenl|aktion|angebot|vorteil|geschenk|rabatt|discount|deal|probiere|verkost|voucher|bogo|spendier|%|\d\s*\+\s*\d|aufs haus|auf uns|nur heute|statt|happy hour|halben preis)/iu;
const contest = /(?:gewinnspiel|verlosung|zu gewinnen|gewinne\b|giveaway|mit etwas glück|verlosen|chance (?:auf|to win)|preisverlosung)/iu;

// Keep benefits and products in one source and one clause. A menu in the
// caption cannot complete a disconnected "free" from an overlay.
function strength(block) {
  for (const part of block.split(/[!?;\n]|(?<!\d)\.(?=\s|$)/u)) {
    const clause=part.replace(/\b(?:gluten|dairy|sugar|alcohol|lactose|caffeine)[- ]free\b/giu,' ').trim();
    if ((!food.test(clause) && !/\b(?:alles|sortiment)\b/iu.test(clause)) || clause.length>550 || nonProductFreebie.test(clause)
        || misleadingFoodPrice(clause) || unavailableFoodPromotion(clause)
        || /\b(?:bis zu|up to|ab einem rabatt|beispiel|vielleicht|eventuell|könnte|kein\w*|nicht(?! verpassen)|never|no|not|testabo|free trial|kostenlose? lieferung)\b/iu.test(clause)) continue;
    if ((isTwoForOne(clause) || /\bbogo\b/iu.test(clause)) && !/1\s*\+\s*1\s*(?:=|€|eur|[.,]\d)/iu.test(clause)) return 'bogo';
    if (gift.test(clause) && food.test(clause) && !/\b(?:free|gratis|kostenlos\w*)[ -]+(?:app|download|probeabo|registrierung|anmeldung|reservierung|buchung|mitgliedschaft|membership|parking|delivery|shipping|flow|refill|wifi)\b/iu.test(clause)) return 'free';
    if (isHalfPrice(clause)) return 'discount';
    const percent=/(?:[-−–]\s*|(?:rabatt|discount|spare|save)\s*(?:von\s*)?)(\d{1,2})\s*%|(?<![\d.,])(\d{1,2})\s*%\s*(?:rabatt|discount|günstiger|billiger|weniger|off|auf)\b/giu;
    if ([...clause.matchAll(percent)].some(m=>Number(m[1]||m[2])>=strongDiscountPercent)) return 'discount';
    // Compare literal euro prices in cents. This test never emits a claim.
    const pair=clause.match(/(?<![\d.,])(?:€\s*)?\b(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:€|eur(?:o)?)?\s+statt\s+(?:€\s*)?(\d{1,3}(?:[.,]\d{1,2})?)(?![\d.,]\d)\s*(?:€|eur(?:o)?)?/iu);
    if (pair && /€|\beur(?:o)?\b/iu.test(pair[0])) {
      const [price,former]=pair.slice(1).map(v=>Math.round(Number(v.replace(',','.'))*100));
      if (price>0 && price*100<=former*(100-strongDiscountPercent)) return 'discount';
    }
  }
}

// Short date markers on opening flyers are meaningful. A bare price or
// clock is not a date. Keep a list of individual days distinct from a range.
function markedDays(text,reference) {
  const match=text.match(/(?:[📅🗓⏰]\ufe0f?\s*(?:wann\s*\?)?|\bwann\s*\?|\bam\b|\bnur am\b)\s*(\d{1,2}\.\d{1,2}(?:\.20\d\d)?\.?)(?:\s*(?:und|&|\+)\s*(\d{1,2}\.\d{1,2}(?:\.20\d\d)?\.?))?(?!\d|\s*(?:€|eur|uhr|h\b|%))/iu);
  if (!match) return [];
  return match.slice(1).filter(Boolean).map(date=>{
    const window=extractActiveOfferWindow('nur am '+date,{pubDate:reference});
    return window?.endDate?.toISOString().slice(0,10);
  });
}

function timeGate(source,stamp,now,maxDays) {
  const today=local.format(now), published=local.format(stamp);
  const reference=new Date(published+'T12:00:00Z');
  const text=source.replace(/bis einschließlich/giu,'bis').replace(/bis Ende (20\d\d)\b/giu,'bis 31.12.$1')
    .replace(/\b(1[0-2]|0?[1-9]):([0-5]\d)\s*([ap])m\b/giu,(_,h,m,meridian)=>
      String(+h%12+(meridian.toLowerCase()==='p'?12:0)).padStart(2,'0')+':'+m);
  const window=extractActiveOfferWindow(text,{pubDate:reference,now});
  const day=d=>d?.toISOString().slice(0,10);
  const dates=markedDays(text,reference);
  if (dates.some(d=>!d)) return defer('ambiguous-time');
  const dated=dates.length && (!window?.endDate || dates.length>1);
  if (isYesterdayOnlyOffer(text)) return reject('expired');
  if (dated && !dates.includes(today)) return dates.some(d=>d>today) ? defer('upcoming') : reject('expired');
  if (!dated && window?.endDate && day(window.endDate)<today) return reject('expired');
  if (!dated && window?.startDate && day(window.startDate)>today) return defer('upcoming');
  // Do not extend upstream discovery age limits. If a scheduled post is
  // presented for a second local check, only an explicit active window can
  // justify an older publication. A stale caption alone never can.
  if (+now-stamp>maxDays*dayMs && !dated && !window?.endDate) return reject('too-old');
  if (/\b(?:gestern|yesterday|throwback|rückblick|damals)\b/iu.test(text)) return defer('ambiguous-time');
  const sameDay=/\b(?:heute|today)\b/iu.test(text);
  const tomorrow=/\b(?:morgen|tomorrow)\b/iu.test(text) && !/guten morgen/iu.test(text);
  if (sameDay && tomorrow) return defer('ambiguous-time');
  if (/\b(?:nur heute|today only)\b/iu.test(text) && published!==today) return reject('expired');
  const relative=tomorrow ? day(new Date(+reference+dayMs)) : sameDay ? published : '';
  if (relative && relative>today) return defer('upcoming');
  if (relative && relative<today && !window?.endDate && !/\b(?:ab heute|from today)\b/iu.test(text)) return reject('expired');
  const weekday=new Date(today+'T12:00:00Z').getUTCDay();
  const weekdays=['sonntag','montag','dienstag','mittwoch','donnerstag','freitag','samstag'];
  const weekly=text.match(/\b(?:jeden|immer am|nur am)\s+(sonntag|montag|dienstag|mittwoch|donnerstag|freitag|samstag)\b/iu);
  if (weekly && weekdays.indexOf(weekly[1].toLowerCase())!==weekday) return defer('upcoming');
  if (/\b(?:nur|only) (?:montags|dienstags|mittwochs|donnerstags|freitags|samstags|sonntags)\b/iu.test(text))
    return defer('ambiguous-time');
  const workdays=/\b(?:montag bis freitag|an werktagen)\b/iu.test(text);
  if (workdays && !(weekday>=1 && weekday<=5)) return defer('upcoming');
  if (!dated && !window?.endDate && relative!==today && !weekly && !workdays) return defer('missing-time');
  const range=text.match(/\b([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:uhr\s*)?(?:bis|[-–—])\s*([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:uhr\b|h\b|(?<=:\d\d))/iu);
  const kitchen=range && text.match(/\b(?:kitchen until|küche bis)\s+([01]?\d|2[0-3]):([0-5]\d)\s*(?:uhr)?/iu);
  const remaining=range ? text.replace(range[0],' ') : text;
  const otherTimes=kitchen ? remaining.replace(kitchen[0],' ') : remaining;
  const bounds=otherTimes.match(/\b(?:ab|bis|until|from)\s+(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s*(?:uhr\b|h\b|(?<=:\d\d))/giu) || [];
  if (bounds.length>1 || (range && /\b\d{1,2}(?::\d\d|\s*uhr\b)/iu.test(otherTimes)))
    return defer('ambiguous-time');
  const wall=(hour,minute='00')=>hour.padStart(2,'0')+':'+minute;
  const time=clock.format(now);
  if (range) {
    const start=wall(range[1],range[2]), close=wall(range[3],range[4]);
    const end=kitchen && wall(kitchen[1],kitchen[2])<close ? wall(kitchen[1],kitchen[2]) : close;
    if (start>=end) return defer('ambiguous-time');
    if (time<start) return defer('upcoming');
    if (time>=end) return window?.endDate && day(window.endDate)>today ? defer('upcoming') : reject('expired');
  } else {
    const bound=text.match(/\b(ab|bis|until|from)\s+([01]?\d|2[0-3])(?::([0-5]\d))?\s*(?:uhr\b|h\b|(?<=:\d\d))/iu);
    if (bound) {
      const end=/bis|until/iu.test(bound[1]);
      if (end && time>=wall(bound[2],bound[3])) return reject('expired');
      if (!end && time<wall(bound[2],bound[3])) return defer('upcoming');
    } else if (/\b\d{1,2}(?::\d\d|\s*uhr\b)/iu.test(text)) return defer('ambiguous-time');
  }
}

export function strongOfferGate({item={},context={}},evidence={}, {now,config={}}) {
  const account=context.account, stamp=Date.parse(item.timestamp);
  const raw=[item.caption,evidence.ocrText,evidence.speech].map(clean).filter(Boolean);
  const original=raw.join('\n');
  if (isVorteilsclubDeal({caption:original,username:item.username,sourceAccount:account?.username,url:item.permalink})
    || /vorteils[ -]?club/iu.test(original)) return reject('vorteilsclub');
  if (!Number.isFinite(stamp) || !Number.isFinite(+now) || stamp>+now) return defer('missing-publication');
  if (isSocialRepost(item) || /\b(?:repost|regram)\b/iu.test(original)) return defer('repost');
  if (context.sourceType==='account' && account?.username && item.username!==account.username) return defer('owner-mismatch');
  const blocks=raw.map(s=>s.replace(/(?:https?:\/\/|[#@])\S+/giu,' ').replace(/[ \t]+/gu,' ').trim());
  const text=blocks.join('\n');
  if (+now-stamp>7*dayMs && !extractActiveOfferWindow(text.replace(/bis einschließlich/giu,'bis'),{pubDate:new Date(stamp),now})?.endDate)
    return reject('too-old');
  const benefit=blocks.map(strength).find(Boolean);
  if (contest.test(original)) return benefit ? defer('mixed-contest') : reject('contest');
  if (unavailableFoodPromotion(text)) return benefit ? defer('conflicting-terms') : reject('unavailable');
  if (locationConflictReason({description:text}) || elsewhere.test(text)) {
    return city.test(text) ? defer('conflicting-city') : reject('outside-vienna');
  }
  if (!benefit) {
    if (opening.test(original)) return defer('opening-recheck');
    if (clue.test(original)) return defer('weak-or-unclear');
    // A readable single original can independently corroborate a routine
    // post. Do not infer this from an empty OCR result or sampled frames.
    if (completeEditorialPhoto(item,evidence) && !/[0-9€$🎁]|gutschein|coupon|spar|probier|preis|happy hour|freebie|einlad|gewinn|[+×]|test[ea]|geschenk|für lau|überrasch|dazu|spezial|nur bis|inklusive|combo|bundle|doppelt/iu.test(original)
        && !/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(original)) {
      if (/\b(?:speisekarte|menüplan|menu|mittagstisch)\b/iu.test(text)) return reject('menu-only');
      if (['creator','discovery'].includes(account?.accountType)) return reject('creator-only');
      if (/(?:betriebsurlaub|winterpause|weihnachtspause|frohe weihnachten|frohes fest|guten rutsch|happy holidays|merry christmas|wir suchen dich|jetzt bewerben)/iu.test(text)) return reject('announcement');
    }
    if (/\b(?:speisekarte|mittagsmenü|tagesmenü|menüplan|menu|mittagstisch)\b/iu.test(text)) return defer('menu-only');
    if (['creator','discovery'].includes(account?.accountType)) return defer('creator-only');
    return defer('no-concrete-benefit');
  }
  const verifiedOwner=context.sourceType==='account' && account?.verifiedVienna===true
    && !account.graphRotationReplacement && account.accountType==='merchant' && account.username && account.username===item.username;
  if (/(?:\b(?:nur|only)\s+in\s+(?!wien\b|vienna\b|1(?:0[1-9]|1\d|2[0-3])0\b)\p{L}+|\b(?:frankfurt|gerasdorf|mödling|bratislava)\b|participating u\.s\. restaurants)/iu.test(text))
    return defer('conflicting-city');
  if (!city.test(text) && !verifiedOwner && !districtAddress(text)) return defer('missing-vienna');
  if (discoveryRejection({description:text})) return defer('policy-review');
  if (evidence.truncatedText || evidence.partialOriginal || evidence.errors?.length || evidence.warnings?.length
      || evidence.retryableFailure || evidence.mediaRetryAt || evidence.aiFailure || evidence.aiError
      || evidence.awaitingVerification || item.children?.incomplete) return defer('incomplete-original');
  return timeGate(text,stamp,now,Math.min(7,config.maxOrganicAgeWithExpiryDays || 7)) || {route:'review',reason:benefit};
}
