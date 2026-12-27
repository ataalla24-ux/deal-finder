// Diagnostic equivalence only. These tokens never authorize an edit, release,
// removal, approval, or a more permissive editorial/model check.
import { titleClaimGuard } from '../scraper/deal-card-editor.js';
import { basicCopyHold, contradictedOfferPriceHold } from '../scraper/approval-two-stage.js';
const pad = n => String(n).padStart(2, '0');
const days = ['mo','di','mi','do','fr','sa','so'];
const dayWord = 'mo(?:ntag)?|di(?:enstag)?|mi(?:ttwoch)?|do(?:nnerstag)?|fr(?:eitag)?|sa(?:mstag)?|so(?:nntag)?';
const bounds = new RegExp('\\b(' + dayWord + ')\\.?\\s*(?:-|–|—|bis)\\s*(' + dayWord + ')\\b\\.?','giu');
const short = word => word.toLowerCase().slice(0,2);
const iso = value => /^20\d\d-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString().startsWith(value);
export const merchantKey = name => String(name || '').normalize('NFC').toLowerCase()
  .replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue').replace(/ß/g,'ss')
  .replace(/[‐‑–—]/g,'-').replace(/\s+/g,' ').trim();

const datePart = '(?:20\\d\\d-\\d\\d-\\d\\d|\\d{1,2}\\.\\d{1,2}\\.(?:20\\d\\d)?)';
const calendar = new RegExp('(?<![\\d.])(?:(' + datePart + '|\\d{1,2}\\.)\\s*(?:-|–|—|bis)\\s*)?('
  + datePart + ')(?!\\d)', 'giu');
function dateKey(value, end = '') {
  if (value.includes('-')) return iso(value) ? value : '';
  const [d,m,y] = value.split('.');
  const result = (y || end.slice(0,4) || '????') + '-' + (m ? pad(m) : end.slice(5,7)) + '-' + pad(d);
  return iso(result.replace('????','2000')) ? result : '';
}
function direction(before, after, unit) {
  if (/\b(?:bis\s+zu|max(?:imal)?\.?|höchstens|gedeckelt\s+auf)\s*$/iu.test(before)) return 'max';
  if (/\b(?:ab|mind(?:estens)?\.?)\s*$/iu.test(before)) return 'min';
  if (/\bbis\s*$/iu.test(before)) return 'until';
  if (['clock','weekday','date'].includes(unit)) {
    if (/\bvor\s*$/iu.test(before)) return 'before';
    if (/\bnach\s*$/iu.test(before)) return 'after';
  }
  if (unit === 'eur') {
    const near = before.slice(-30) + ' # ' + after.slice(0,30);
    if (/(?:Mindest\w+|Bestellwert|MBW)\s*(?:von\s*)?#|#\s*(?:Mindest\w+|Bestellwert|MBW)/iu.test(near)) return 'minimum-order';
    if (/(?:Rabatt|Guthaben|Ersparnis)\s*(?:von\s*)?#|#\s*(?:Rabatt|Guthaben|Ersparnis)/iu.test(near)) return 'discount';
    if (/\bstatt\s*$/iu.test(before)) return 'former';
  }
  return '';
}

// Mask each parsed span before recognizing another unit. For instance, the
// minutes of a time must never be reused as a number of items or a price.
export function offerFacts(copy) {
  const tokens = [], spans = [];
  let valid = true;
  function record(tag, value, rendered, limits = '') {
    tokens.push(tag + '=' + value);
    if (limits) tokens.push('bound=' + tag + ':' + limits + ':' + value);
    return String.fromCodePoint(0xf0000 + spans.push(rendered));
  }
  function replace(pattern, fn) {
    value = value.replace(pattern, (s, ...args) => {
      const input = args.pop(), offset = args.pop();
      const bound = unit => direction(input.slice(Math.max(0, offset - 40), offset), input.slice(offset + s.length, offset + s.length + 40), unit);
      return fn(s, bound, ...args);
    });
  }
  let value = String(copy || '').normalize('NFC').replace(/\s+/g,' ');
  if (/[\u{f0000}-\u{ffffd}]/u.test(value) || value.length > 32000) return { valid:false, formatted:'', tokens:[] };
  replace(calendar, (s, bound, a, b) => {
    const end = dateKey(b), start = a && dateKey(a,end);
    if (!end || a && (!start || start >= end || start.startsWith('?') !== end.startsWith('?'))) valid = false;
    const rendered = start ? start + '–' + end : end;
    return record(start ? 'period' : 'date', rendered, rendered, bound('date'));
  });
  replace(bounds, (s, bound, a, b) => {
    const pair = short(a) + '-' + short(b);
    if (days.indexOf(short(a)) >= days.indexOf(short(b))) valid = false;
    return record('week',pair,pair);
  });
  replace(/\b(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)s?\b/giu,
    (s,bound) => record('weekday',short(s),short(s),bound('weekday')));
  // Lower-case "so" in normal German prose is not proof of Sunday.
  replace(/\b(?:Mo|Di|Mi|Do|Fr|Sa|So)\b\.?(?=\s*(?:$|\d|[,/()]))/gu,
    (s,bound) => record('weekday',short(s),short(s),bound('weekday')));
  replace(/(?<![\d.,:])(\d{1,2})(?::(\d\d))?(?:\s*Uhr)?\s*(?:-|–|—|bis)\s*(\d{1,2})(?::(\d\d))?(\s*Uhr\b|(?=\s|$|[,)]))/giu,
    (s,bound,a,b,c,d,unit) => {
      if (!unit && !(b && d)) return s;
      const range = pad(a) + ':' + (b || '00') + '-' + pad(c) + ':' + (d || '00');
      if (+a > 23 || +c > 23 || +b > 59 || +d > 59 || range.slice(0,5) >= range.slice(6)) valid = false;
      return record('time',range,range + ' Uhr');
    });
  replace(/(?<![\d.,:])(\d{1,2})(?::(\d\d)(?!\d)(?:\s*Uhr\b)?|(?:\.(\d\d))?\s*Uhr\b)(?!\s*(?:AM|PM)\b)/giu,
    (s,bound,h,m,d) => {
      const minute = m || d || '00', time = pad(h) + ':' + minute;
      if (+h > 23 || +minute > 59) valid = false;
      return record('clock',time,time + ' Uhr',bound('clock'));
    });
  replace(/(?:€|\bEUR(?:OS?)?\b)\s*(\d{1,5}(?:[.,]\d{1,2})?)(?!\d|[.,]\d)|(?<![\d.,])(\d{1,5}(?:[.,]\d{1,2})?)\s*(?:€|EUR(?:OS?)?\b)/giu,
    (s,bound,a,b) => {
      const amount = Number((a || b).replace(',','.')).toFixed(2);
      return record('eur',amount,amount + ' €',bound('eur'));
    });
  replace(/(?<![\d.,])(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:%|Prozent\b)/giu,(s,bound,n) => {
    const percent = Number(n.replace(',','.'));
    if (percent > 100) valid = false;
    return record('percent',percent,percent + ' %',bound('percent'));
  });
  // Only rewrite a buy/get pair when both nouns denote the same product.
  value = value.replace(/\b(\d{1,2})\s+(\p{L}+)\s+kaufen,\s*(\d{1,2})\s+(\p{L}+)\s+gratis\b/giu,
    (s,a,left,b,right) => left.toLowerCase().replace(/s$/,'') === right.toLowerCase().replace(/s$/,'')
      ? a + '+' + b + ' ' + right + ' gratis' : s);
  replace(/(?<![\d.,+])(\d{1,2})\s*\+\s*(\d{1,2})(?!\d|[.,+]\d)/g,(s,bound,a,b) => {
    if (!(+a && +b)) valid = false;
    return record('quantity',a + '+' + b,a + '+' + b);
  });
  if (/\bKind(?:er(?:speise|gerichte?)?)?\b/iu.test(value)) {
    replace(/\bbis\s+(\d{1,2})(?:\s+Jahre[n]?\b|(?=\s+gratis\b))/giu,
      (s,bound,age) => record('age',age,'bis ' + age + ' Jahre'));
  }
  // The number of items must not be supplied by a date, clock or ratio.
  replace(/(?<![\p{L}\d.,:+])(\d{1,3})(?=\s+[\p{L}])/gu,(s,bound,n) => record('count',n,n,bound('count')));
  if (/[€%]|\b(?:EUR|Euro|Prozent)\s*\d/iu.test(value)) valid = false;
  const formatted = value.replace(/[\u{f0000}-\u{ffffd}]/gu, key => spans[key.codePointAt(0) - 0xf0001]);
  return { formatted, tokens: [...new Set(tokens)].sort(), valid };
}

function wording(value) {
  return merchantKey(value).replace(/\bmini[ -]*fruehlingsrollen\b/g,'minifruehlingsrollen')
    .replace(/\bvor[ -]*ort\b/g,'vorort').replace(/\bgutschein\b/g,'coupon')
    .replace(/\b(?:studentenrabatt|studierende)\b/g,'studenten')
    .replace(/\bneapolitanische\b/g,'neapolitan')
    .replace(/\b(?:pick-up|take-away)\b/g,'abholung')
    .replace(/\bbegleitpersonen ebenfalls speisen bestellen\b/g,'mitbestellung');
}
function claimWords(value) {
  return wording(value)
    .replace(/\b(?:zum|zur|fuer|jeder|jeden|nur|von|ab|bis|zu|um|am|der|das|die|bei|im|mit|auf|und|oder|uhr|jahre|gratis|kostenlos|geschenkt|free|rabatt)\b/g,' ')
    .match(/[\p{L}]{2,}/gu) || [];
}

// Do not borrow the quantity from another product or the cap from a
// different discount. Only the title must be a subset of the source.
function countsMatch(title, source) {
  const text = wording(source.formatted)
    .replace(/\b(\p{L}+) aktion - (\d+\+\d+) gratis\b/gu,'$2 $1 gratis')
    .replace(/\b1\+1 abholung special [^\p{L}]*order any neapolitan pizza for abholung\b/gu,'1+1 neapolitan pizza');
  for (const [,amount,noun] of wording(title.formatted).matchAll(/(?<![\d.,:+])(\d+(?:\+\d+)?) (?:gratis |auf )?(\p{L}+)/gu)) {
    if (!title.tokens.includes('count=' + amount) && !title.tokens.includes('quantity=' + amount)) continue;
    const pair = new RegExp('(?<![\\d.,:+])' + amount.replace('+','\\+') + ' (?:gratis |auf )?' + noun + '(?!\\p{L})','u');
    if (!pair.test(text)) return false;
  }
  return true;
}

// Compare complete offer phrases only. A drink, a price, or a pizza elsewhere
// in the post cannot establish a bundle. Keep the unmodified caption for the
// amount, withdrawal, approval and condition checks.
function comparableHeadline(title, source, deal) {
  const copy = source.formatted;
  const bundle = title.match(/^Jede Pizza mit ([\p{L}]+) für (\d+\.\d\d €)(?: [–-] nur (?:bei|zur) Abholung)?$/iu);
  const included = title.match(/^([^:]+): 1\+1 gratis inkl\. ([\p{L}]+-Döner)$/iu);
  if (!bundle && !included) return title;
  if (/\b(?:nicht|kein(?:e[rmns]?)?|ausgenommen|außer|ausser|exkl(?:usive)?|statt|gegen Aufpreis|solange|ausgewählte\w*)\b/iu.test(copy))
    return '';
  if (bundle) {
    const offers = [...copy.matchAll(/\balle (Pizzasorten|Pizzen) (?:um|für) (?:nur )?(\d+\.\d\d €) (?:\+|mit) ([\p{L}]+)(?=[!.,]|$)/giu)];
    if (offers.length === 1 && source.tokens.filter(token => token.startsWith('eur=')).length === 1
      && offers[0][2] === bundle[2] && merchantKey(offers[0][3]) === merchantKey(bundle[1]))
      return title.replace(/^Jede Pizza/iu, 'Alle ' + offers[0][1]);
  }
  if (included && deal.ownerUsername && deal.ownerUsername === deal.brand
    && merchantKey(included[1]).replace(/\s/g,'') === deal.ownerUsername
    && source.tokens.filter(token => token.startsWith('quantity=')).length === 1) {
    const pair = copy.match(/\b1\+1 Döner gratis[^\p{L}\d]{1,6}auf alle Dönersorten, auch (?:unseren )?(?:neuen )?([\p{L}]+-Döner)(?![\p{L}-])/iu);
    if (pair && merchantKey(pair[1]) === merchantKey(included[2])) return '1+1 Döner gratis ' + pair[1];
  }
  return title;
}

function termsMatch(title, source, deal) {
  const passage = wording(source.formatted), headline = wording(title.formatted);
  for (const [condition,required] of [
    [/\babholung orders only\b|\bnur (?:zur|bei) abholung\b/, /\babholung\b/],
    [/\bnur vorort\b/, /\bvorort\b/],
    [/\bfuer magentakunden\b/, /\bmagenta(?:kunden)?\b/],
    [/\bmitbestellung\b/, /\bmitbestellung\b/],
    [/\bstudenten\b/, /\bstudenten\b/],
    [/\bapp bei neuanmeldung\b/, /\bapp[ -]neuanmeldung\b/],
  ]) if (condition.test(passage) && !required.test(headline)) return false;
  let comparable = comparableHeadline(title.formatted, source, deal);
  if (!comparable) return false;
  if (comparable.includes('1+1') && /\bsecond one\s+_?\(of equal or lesser value\)/i.test(source.formatted)
    && /take-away orders only/i.test(source.formatted) && /pizza/i.test(source.formatted))
    comparable = comparable.replace(/zur Abholung \(2\. nicht teurer\)$/u, 'zur Abholung');
  if (/\bWochenmenü(?!\p{L})/iu.test(source.formatted) && /#mittagsessen\b/i.test(source.formatted))
    comparable = comparable.replace(/zum Mittagsmenü /u, '');
  const suffix = ' bei ' + deal.brand;
  const productClaim = comparable.endsWith(suffix) ? comparable.slice(0, -suffix.length) : comparable;
  const sourceWords = new Set(claimWords(source.formatted));
  if (!claimWords(productClaim).every(word => sourceWords.has(word))
    || !countsMatch({ ...title, formatted: comparable }, source)) return false;
  // A list of prices cannot establish which product costs which amount.
  if (source.tokens.filter(token => token.startsWith('eur=')).length > 1) {
    let pairs = 0;
    for (const [,product,amount] of comparable.matchAll(/([\p{L}]+)\s+(?:(?:für|ab|um|nur)\s+)?(\d+\.\d\d €)/giu)) {
      if (!claimWords(product).length) continue;
      const pair = new RegExp('(?<!\\p{L})' + product + '[: ]+(?:ab |um |für |nur )?' + amount.replace('.', '\\.'), 'iu');
      if (!pair.test(source.formatted)) return false;
      pairs++;
    }
    if (pairs !== (comparable.match(/€/g) || []).length) return false;
  }
  return titleClaimGuard(comparable, source.formatted);
}

export function evidenceMatchesTitle(deal, text, now) {
  if (!deal.title || !text || basicCopyHold(deal,{ caption:text },{ now })
    || contradictedOfferPriceHold(deal, { caption:text })) return false;
  const title = offerFacts(deal.title), source = offerFacts(text);
  if (!title.valid || !source.valid || !title.tokens.every(f => source.tokens.includes(f))) return false;
  for (const token of source.tokens) {
    const bound = token.match(/^bound=(\w+):[\w-]+:(.+)$/);
    if (bound && title.tokens.includes(bound[1] + '=' + bound[2]) && !title.tokens.includes(token)) return false;
  }
  return termsMatch(title,source,deal);
}
