// One-pass statistics about saved text only. No queue transitions, time/area
// verification, model decisions, delivery, or permission to discard a record.
// The reader is injected so this module never opens an archive or a network.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const MAX_PAGE = 4 * 1024 * 1024;
const MAX_TEXT = 256 * 1024;
const pages = new Set(['vienna-websites','vienna-merchants','food-providers','member-benefits','gutscheine','joe']);
const firecrawl = new Set(['firecrawl2','firecrawl4','firecrawl5','food3','gastro2']);
const hash = data => createHash('sha256').update(data).digest('hex');
const utf8 = new TextDecoder('utf-8',{fatal:true});
const list = value => Array.isArray(value) ? value : [];
const values = value => value && typeof value === 'object' ? Object.values(value) : [];
const canonical = value => JSON.stringify(value,(_,v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);

function inflate(data,limit) {
  if (typeof data !== 'string' || data.length > 2 * limit + 1024) throw Error();
  const packed = Buffer.from(data,'base64');
  if (packed.toString('base64') !== data) throw Error();
  return gunzipSync(packed,{maxOutputLength:limit});
}

// The private ad collector moves only the bodies into gzip-json-v1. Keep the
// size and canonical-revision checks of originalAdItem without loading an SDK.
function creative(row) {
  if (!row.item.creativeArchive) return row.item;
  const {creativeArchive:{codec,bytes,data},...m} = row.item;
  if (row.kind !== 'ad' || codec !== 'gzip-json-v1' || !Number.isSafeInteger(bytes)
    || bytes < 4096 || bytes > 8388608 || typeof data !== 'string' || data.length >= bytes
    || Object.hasOwn(m,'ad_creative_bodies')) throw Error();
  const raw = inflate(data,bytes);
  if (raw.length !== bytes) throw Error();
  m.ad_creative_bodies = JSON.parse(utf8.decode(raw));
  if (!Array.isArray(m.ad_creative_bodies) || hash(canonical(m)) !== row.version) throw Error();
  return m;
}

function pageText(source,row,readPage) {
  const m = row.item, vienna = source === 'vienna-websites';
  if (!m.content || m.kind === 'sitemap' || m.status === 'conditional'
    || (m.type && !/^(?:text\/(?:html|plain)|application\/(?:xhtml\+xml|json))$/i.test(m.type))) return '';
  const content = vienna && readPage ? readPage(row) : m.content;
  // Accept readViennaPageContent's base64 gzip or caller-verified decoded HTML.
  let bytes;
  if (content instanceof Uint8Array) {
    if (content.byteLength>MAX_PAGE) return '';
    bytes = content[0]===31 && content[1]===139 ? gunzipSync(content,{maxOutputLength:vienna ? 2500000 : MAX_PAGE}) : Buffer.from(content);
  }
  else if (typeof content === 'string' && content.startsWith('H4sI')) bytes = inflate(content,vienna ? 2500000 : MAX_PAGE);
  else if (vienna && readPage && typeof content === 'string') bytes = Buffer.from(content);
  else return '';
  if (bytes.length > (vienna ? 2500000 : MAX_PAGE) || (vienna && m.html && hash(bytes) !== m.html)) return '';
  const text = utf8.decode(bytes);
  if (text.startsWith('%PDF-') || /[\0\ufffd]/.test(text)) return '';
  return text;
}

const entities = {amp:'&',lt:'<',gt:'>',nbsp:' ',euro:'€',plus:'+',percnt:'%',minus:'-',ndash:'-',mdash:'-',
  auml:'ä',ouml:'ö',uuml:'ü',szlig:'ß',quot:'"',apos:"'",shy:''};
const decode = s => s.replace(/&(#x[a-f0-9]{1,6}|#\d{1,7}|[a-z]{2,8});/gi,(_,code) => {
  if (code[0]!=='#') return entities[code.toLowerCase()] ?? ' ';
  const n = Number.parseInt(code.slice(code[1].toLowerCase()==='x' ? 2 : 1),code[1].toLowerCase()==='x' ? 16 : 10);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
});

// Scan forward, never run scripts. Unclosed script/attribute regions must not
// expose hidden text. This is intentionally not an HTML renderer.
const hidden = new Set(['script','style','template','svg','noscript','nav','footer','iframe','canvas','form']);
const voidTag = new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
const breaks = new Set(['article','section','li','h1','h2','h3','h4','p','div','tr','br','hr','main','title']);
function visible(html,add) {
  if (!html || html.length>MAX_PAGE) return;
  const stack=[];
  const tagName = /^<\s*(\/?)\s*([a-z][\w:-]*)/i;
  const attrs = /\s([a-z:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/gi;
  const chunks=[];
  let i=0, size=0;
  while (i<html.length && size<MAX_TEXT) {
    const start=html.indexOf('<',i);
    if (!stack.length) {
      const part=html.slice(i,start<0 ? html.length : start);
      chunks.push(part); size+=part.length;
    }
    if (start<0) break;
    if (html.startsWith('<!--',start)) {
      const end=html.indexOf('-->',start+4);
      if (end<0) break;
      i=end+3; continue;
    }
    const match=tagName.exec(html.slice(start,start+100));
    if (!match) { i=start+1; continue; }
    let end=start+match[0].length, quote='';
    for (;end<html.length;end++) {
      const c=html[end];
      if (quote) { if (c===quote) quote=''; }
      else if (c==='>' || c==='<') break;
      else if (c==='"' || c==="'") quote=c;
    }
    if (end>=html.length) break;
    i=end+(html[end]==='>' ? 1 : 0);
    const name=match[2].toLowerCase(), close=Boolean(match[1]);
    if (stack.length) {
      const last=stack[stack.length-1];
      if (name===last && close) stack.pop();
      else if (name===last && !['script','style'].includes(name)) stack.push(name);
      continue;
    }
    if (breaks.has(name)) { chunks.push('\n'); size++; }
    if (close) continue;
    if (hidden.has(name)) { stack.push(name); continue; }
    const raw=html.slice(start,Math.min(end,start+4096));
    let skip=false, alt='';
    for (const [,key,a,b,c] of raw.matchAll(attrs)) {
      const attr=key.toLowerCase(), value=a??b??c??'';
      if (attr==='hidden' || (attr==='aria-hidden' && value==='true')
          || (attr==='style' && /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(value))) skip=true;
      if (name==='img' && (attr==='alt' || attr==='title')) alt+=' '+value;
    }
    if (skip && !voidTag.has(name)) stack.push(name);
    if (!skip && alt) { add(alt); size+=alt.length; }
  }
  add(chunks.join(' '));
  if (size>=MAX_TEXT) add.markGap();
}

function media(e,add) {
  if (!e) return;
  add(e.ocrText,e.previewText,e.speech,e.transcript,...list(e.panels?.parts).slice(0,128));
  for (const video of values(e.segments)) {
    for (const frame of list(video?.frames)) add(frame?.text);
    for (const voice of list(video?.voice)) add(voice?.text);
  }
}
function offer(d,add) {
  if (!d) return;
  add(d.title,d.description,d.caption,d.originalCaption,d.postCaption,d.rawCaption,d.media?.caption,
    d.metaGraphCaption,d.ocrText,d.metaGraphOcrText,d.conditions,d.promotionEvidence,d.evidence?.textSample,
    d.evidence?.offerText,d.evidence?.originalPost?.captionSample,d.evidence?.originalPost?.ocrSample);
  media(d.evidence?.mediaEvidence,add);
}
function gather(source,row,readPage,add) {
  const m=row.item;
  if (m.deal) { offer(m.deal,add); media(row.evidence,add); return; }
  if (pages.has(source)) {
    const text=pageText(source,row,readPage);
    if (source==='joe' && /^\s*[[{]/.test(text)) {
      const data=JSON.parse(text);
      for (const part of Array.isArray(data)?data:[data]) add(part?.heading,part?.text);
    } else visible(text,add);
    return;
  }
  if (firecrawl.has(source)) {
    const r=m.raw;
    if (m.kind==='agent') add(r?.item_given_away,r?.item_or_service,r?.product_type,r?.offer_type,
      r?.offer_description,r?.participation_conditions);
    else add(r?.title,r?.description,r?.markdown,r?.metadata?.title,r?.metadata?.description);
    return;
  }
  if (source==='power' || source==='churches' || source==='freikirchen') {
    if (typeof m.html==='string') visible(m.html,add);
    return;
  }
  if (source==='flights' && m.kind==='fare') {
    const price=m.fare?.summary?.price, city=m.fare?.outbound?.arrivalAirport?.city?.name;
    if (typeof city==='string' && price?.currencyCode==='EUR' && Number.isFinite(price.value) && price.value>0)
      add('Hin- und Rückflug nach '+city+' '+price.value+' €');
    return;
  }
  if (source==='vienna-promo-radar') { add(m.article?.title); return; }
  if (source==='meta-instagram' && row.kind==='ad') {
    const a=creative(row);
    for (const fields of [a.ad_creative_bodies,a.ad_creative_link_titles,a.ad_creative_link_descriptions,a.ad_creative_link_captions])
      for (const entry of list(fields)) add(entry);
    return;
  }
  if (source==='meta-instagram' || source==='wien-combined') {
    const raw=source==='wien-combined'?m.raw:m;
    add(raw?.caption);
    for (const child of list(raw?.children?.data)) add(child?.caption);
    media(raw?._mediaEvidence,add);
  } else if (source==='instagram-ai') {
    if (m.sourceDeal && !denied(m.sourceDeal)) offer(m.sourceDeal,add);
    add(m.caption,m.ocrText,m.title,m.description,m.snippet);
    const p=m.preview;
    if (p && !p.loginWall && p.captionEvidence!=='open-graph-header-only') {
      add(p.caption,p.description,p.ocrText);
      if (p.captionEvidence!=='exact-original-caption') add(p.title,p.bodyText,p.jsonLdText);
    }
  } else if (source==='instagram-daily' || source==='tiktok-browser' || source==='tiktok-import') {
    offer(m.data,add); add(m.data?.ldCaption,m.data?.ogDescription);
  } else if (source==='apify-discovery' || source==='apify-import') {
    add(m.caption,m.description,m.ocrText);
    for (const text of values(row.ocr)) add(text);
  } else if (source==='google') offer(m,add);
  // A social index row, search query, account name, source label, ad targeting
  // or flight search is not an offer. Do not copy model guesses into the text.
  media(row.evidence,add);
}

const wall = /\b(?:attention required|access denied|zugriff verweigert|captcha|just a moment|enable javascript|checking your browser|log in to (?:see|continue)|anmelden, um|seite nicht gefunden|page not found|internal server error|bad gateway|service unavailable)\b/i;
const club = /(?:\bvorteilsclubs?[ -]+(?:(?:der|von der) stadt )?wien\b(?![- ]mobil)|\bstadt wien[- ]vorteilsclub\b)/i;
const clubUrl = /^https:\/\/(?:(?:www\.)?vorteilsclub\.wien\.at(?:[/?#]|$)|(?:www\.)?instagram\.com\/vorteilsclub\.wien(?:[/?#]|$))/i;
const missing = /^(?:original-needed|metadata-missing|original-evidence-required|missing-original|ocr-[\w-]+|media-or-evidence-missing|media-or-original-needed|media-retry|partial-original|page-unavailable|access-paused|policy-deferred|web-access-paused|transient-source-error|source-unavailable|verification-required|evidence-recheck|missing-post-url|provider-hold|unreadable|child-pending)$/;
const denied = m => !m || typeof m!=='object' || m.blockedByModeration || m.isPrivate
  || m.submittedContent || m.submissionId || m.businessSubmissionId || /^(?:(?:community|business)[:_-]|merchant[-_]submission[:_-])/i.test(m.id)
  || ['community-submission','business-submission'].includes(m.originSource);

// Intentionally keep only the names of content fields on an allowlist; never
// serialize an item, a query, a tracking URL, a model answer or an exception.
function inspect(source,row,readPage) {
  const m=row?.item;
  if (source==='social-tavily-index' || denied(m) || (m.deal && denied(m.deal)) || row.children || m.kind==='group') return {text:'',gap:true};
  const seen=new Set(), output=[];
  let gap=Boolean(row.parked || missing.test(row.reason) || row.evidence?.reviewGap || row.evidence?.truncatedText
    || row.evidence?.partialOriginal || m.partial || m.truncated || m.incompleteGallery || m.preview?.loginWall);
  let length=0;
  function add(...strings) {
    for (let raw of strings) {
      if (typeof raw!=='string' || !raw) continue;
      if (length>=MAX_TEXT) { gap=true; return; }
      if (raw.length>MAX_TEXT-length) { gap=true; raw=raw.slice(0,MAX_TEXT-length); }
      const text=decode(raw).normalize('NFKC').replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g,'')
        .replace(/(?:https?:\/\/|www\.)[^\s<>"']+/giu,' ')
        .replace(/[\p{L}\d._%+-]{1,80}@[\p{L}\d.-]{1,200}\.\p{L}{2,25}|@[\p{L}\d._]+/gu,' ')
        .replace(/(?:\+43|0043|06[5-9][0-9])(?:[ ()/.-]*\d){7,13}\b/g,' ')
        .replace(/[^\S\n]+/g,' ').replace(/ *\n(?:[ \n]*)/g,'\n').trim();
      if (!text || seen.has(text)) continue;
      if (wall.test(text)) { gap=true; continue; }
      length+=text.length+1;
      seen.add(text); output.push(text);
    }
  }
  add.markGap=()=>{ gap=true; };
  gather(source,row,readPage,add);
  return {text:output.join('\n'),gap};
}

// Hand off only in process. Callers must never persist/log private excerpts.
export function quickLookText(source,row,{readPage}={}) {
  try { return inspect(source,row,readPage).text; } catch { return ''; }
}

const beverage = /\b(?:bier(?:e|en)?|beer|wein|rotwein|weisswein|gluhwein|sekt|prosecco|champagner|aperol|cocktails?|vodka|wodka|gin|rum|whisk(?:e)?y|spritzer|spritz|schnaps|radler|longdrinks?|tequila|happy[- ]?hour)\b/;
const game = /\b(?:gewinnspiel(?:e|en)?|verlosung|auslosung|verlosen|gewinnchance|zu gewinnen|gewinne(?:n)? (?:jetzt|ein\w*|heute|mit|bei|\d+|gratis|kostenlos\w*)|give[- ]?away|raffle|win a|chance to win|cekilis)\b/;
const ended = /\b(?:aktion|angebot|deal|rabatt|gutschein|coupon|promotion|offer|sale|special)\s+(?:(?:ist|leider|schon|bereits|jetzt|nun|has|is)\s+){0,4}(?:abgelaufen|vorbei|beendet|ausverkauft|nicht mehr gultig|expired|ended|over|sold out)\b/;
const exceptions = /\b(?:kein(?:e|er|en|em|es)?|ohne)\s+(?:gewinnspiel|verlosung|giveaway|raffle|teilnahme|alkohol)\b/g;
const neutral = /\b(?:(?:gluten|sugar|lactose|dairy|caffeine|alcohol|plastic|smoke|tax|risk|fat|nut|gmo|stress|cruelty|hassle)[- ]free|free[- ](?:of|from)|free church|free wifi|kostenlos(?:e[smnr]?)?\s+(?:stornierung|wlan|anmeldung|registrieren|registrierung|newsletter|newsletteranmeldung)|gratis[- ]?(?:wlan|wifi|newsletter|app)|(?:gratis|kostenlos)\s+(?:herunterladen|downloaden|anmelden|registrieren)|free download)\b/g;
const delivery = /\b(?:(?:gratis|kostenlos(?:e[snrm]?)?|free)[- ]?(?:zustellung|versand|lieferung|delivery|shipping)|(?:versand|lieferung|zustellung) (?:ist )?(?:kostenlos|gratis)|versandkostenfrei)\b/g;
const buy = /\b(?:ab (?:einem )?(?:einkauf|bestellwert|warenwert|mindest|umsatz)|mindestbestellwert|mindesteinkauf|zuzahlung|gegen aufpreis|zzgl\.? gebuhren|bei (?:jedem |einem )?(?:kauf|einkauf)|minimum spend|with (?:any )?purchase|nur fur neukunden|nur mit (?:karte|abo|mitgliedschaft)|solange der vorrat)\b/;
const opening = /\b(?:neu[- ]?eroffnung(?:s\w*)?|(?:wieder[- ]?)?eroffnung(?:s\w*)?|neu eroffnet|wir (?:eroffnen|offnen)|(?:grand|soft|new) opening|opening (?:day|week|special)|yeni acilis|acilisa ozel|neu in wien)\b/;
const label = /\b(?:deal(?:s|tage?)?|aktionen?|aktion|aktions\w+|sonderangebot\w*|wochenangebot\w*|angebote?|specials?|tagesdeal|sparpreis|schnappchen|rabatt\w*|vergunstig\w*|ermassig\w*|sale|ausverkauf|reduziert|preisnachlass|spar(?:e|en|st|t)|gutschein\w*|coupon\w*|voucher\w*|promocode|promo code|discount\w*|offer\w*|bogo|special price|half price|indirim\w*|kampanya\w*|hediye|pay 1|nur heute|heute nur|statt|jetzt nur|zahl \d|halber preis|zum halben preis|zweite gratis)\b/;
const product = /\b(?:pizza\w*|pizzen|doner\w*|doener\w*|kebab\w*|kebap\w*|durum\w*|dueruem\w*|falafel|schnitzel\w*|burger\w*|cheeseburger|hamburger|sandwich\w*|wraps?|ramen|bowls?|nudeln|pasta|sushi|tacos?|frites|pommes|hotdog|semmel\w*|croissant\w*|krapfen|kuchen|eis|gelato|matcha|kaffee\w*|cappuccino|coffee|latte|espresso|melange|tee|drinks?|getrank\w*|getraenk\w*|essen|speisen?|gerichte?|menu\w*|fruhstuck|brunch|lunch|buffet|tickets?|eintritt|eintritte|mitgliedschaft|probemonat|probetraining|testmonat|training|kino\w*|museum\w*|reise\w*|ubernachtung\w*|fahrt\w*|flug\w*|artikel|produkt\w*|schuhe|kleidung|kopfhorer|soundbar|haarschnitt|massage|behandlung|wasche|gut(?:schein|haben)\w*|geschenk|probe|verkostung|workshop|kurs|beratung|konzert|veranstaltung)\b/;
// Require a price next to the named product. In particular 'Kaffee 21 €'
// must not match '1 €' and 'Kebap statt 1 € jetzt 8 €' is not a cheap meal.
const cheapFood = /\b(?:doner|doener|keba[bp]|durum|dueruem|burger|schnitzel|pizza|falafel|wrap)\b[ :!-]*(?:(?:fur|um|nur|ab|jetzt|heute)\s+){0,3}(?:€\s*[0-2](?:[.,]\d\d)?(?!\d|[.,]\d)|[0-2](?:[.,]\d\d)?\s*(?:€|eur(?:o)?\b)|[0-2][.,]-(?!\d))/;
const cheapDrink = /\b(?:kaffee|cappuccino|coffee|espresso|melange|eis|krapfen)\b[ :!-]*(?:(?:fur|um|nur|jetzt|heute)\s+){0,3}(?:€\s*[01](?:[.,]\d\d)?(?!\d|[.,]\d)|[01](?:[.,]\d\d)?\s*(?:€|eur(?:o)?\b)|[01][.,]-(?!\d))/;
const lowCost = /(?:^|[^\d.,])[0-4](?:[.,]\d\d)?\s*(?:€|eur(?:o)?\b)|€\s*[0-4](?:[.,]\d\d)?(?!\d|[.,]\d)/;
const gift = /\b(?:gratis|freier eintritt|eintritt frei|kostenlos(?:e[snrm]?)?|kostenfrei(?:e[snrm]?)?|umsonst|geschenkt|aufs haus|gratis dazu|free|for free|freebies?|bedava|ucretsiz|ikram|(?<![\d.,])0(?:[.,]00)?\s*(?:eur(?:o)?\b|€))(?![\p{L}\d])/u;
const pair = /(?:^|[^\d.,])(?:[1-3]\s*(?:\+|plus)\s*1|2\s*(?:fur|fuer|for|zum preis von)\s*1|3\s*(?:fur|fuer|for)\s*2)(?![\d.,]\d|\d)|\b(?:buy one get one|bogo|zum halben preis|halber preis|half price|bir alana bir)\b/;
const promoCost = /\b(?:nur|statt|fur nur|jetzt um|ab heute um|aktionspreis|today only|only)\s*(?:€\s*)?\d{1,4}(?:[.,]\d{1,2})?\s*(?:€|eur(?:o)?\b)/;
const tag = /#(?:gratis\w*|free\w*|kostenlos\w*|rabatt\w*|aktionen?|aktion|angebot\w*|deal\w*|[12]plus1|voucher|coupon\w*|gutschein\w*|(?:neu)?eroffnung\w*|(?:grand)?opening\w*|bedava\w*|indirim\w*)\b/;
const contradict = /\b(?:nicht|kein(?:e[smnr]?)?|nie|leider nicht)\s+(?:(?:mehr|ganz|wirklich)\s+)?(?:gratis|kostenlos|free|im angebot|gultig|erhaltlich|ermassigt|[12]\s*\+\s*1)\b/;

function discount(text) {
  let best=0;
  for (const match of text.matchAll(/(?<![\d.,])(\d{1,3})(?:[.,]\d{1,2})?\s*(?:%|prozent\b|percent\b)/g)) {
    const n=Number(match[1]);
    if (n<1 || n>100) continue;
    const before=text.slice(Math.max(0,match.index-28),match.index);
    const after=text.slice(match.index+match[0].length,match.index+match[0].length+30);
    if (/(?:-|minus|spar(?:e|en|st|t)|save|rabatt|indirim|bis zu|erhalte\w*)\s*$/.test(before)
      || /^\s*(?:rabatt|off\b|auf\b|ermassigung|gunstiger|billiger|discount|weniger|reduziert|indirim|preisnachlass|sparen)/.test(after))
      best=Math.max(best,n);
  }
  return best;
}

// Work in short local passages. Do not combine a "free" shipping notice in
// one section with a menu price elsewhere. Collect all classifications first
// so constraints and offers on different panels cannot silently cancel out.
function score(text) {
  let possible=false, strong=false, excluded=false, material=false, deliveryOnly=false;
  for (const block of text.split(/\n+/)) {
    if (!block.trim()) continue;
    const trimmed=block.replace(exceptions,' ').replace(neutral,' ');
    const stripped=trimmed.replace(delivery,' ');
    if (stripped!==trimmed) deliveryOnly=true;
    const part=stripped.replace(/#[\p{L}\p{N}_]+/gu,' ').trim();
    if (!part && !tag.test(stripped) && !game.test(stripped)) continue;
    if (/\p{L}{3}/u.test(part)) material=true;
    const conflict=game.test(trimmed) || ended.test(trimmed) || club.test(trimmed);
    const alcohol=beverage.test(part) && !/\b(?:alkoholfrei\w*|alcohol[- ]free|non[- ]alcoholic|0[.,]0\s*%|mocktail\w*)/.test(block);
    if (conflict || alcohol || contradict.test(part)) {
      excluded=true;
      // A food offer and alcohol on the same menu can be unrelated. Keep
      // mixed or explicitly public benefits for manual inspection.
      if ((alcohol && !conflict && !contradict.test(part) && product.test(part) && (gift.test(part) || pair.test(part) || discount(part)))
        || (/(?:ohne teilnahme|fur alle|for everyone)/.test(block) && product.test(part) && gift.test(part))) possible=true;
      continue;
    }
    if (tag.test(stripped)) possible=true;
    const rate=discount(part);
    const concrete=pair.test(part) || rate>=20 || cheapFood.test(part) || cheapDrink.test(part)
      || (gift.test(part) && product.test(part))
      || (promoCost.test(part) && product.test(part) && /\bstatt\b/.test(part));
    if (concrete && !buy.test(part) && !/\bbis zu\b/.test(part)) strong=true;
    else if (concrete || rate || gift.test(part) || label.test(part) || opening.test(part)
      || (product.test(part) && (promoCost.test(part) || lowCost.test(part)))) possible=true;
  }
  return {strong,possible,excluded:excluded||(!possible&&!strong&&deliveryOnly),material};
}

export function quickLook(source,row,{readPage}={}) {
  try {
    const {text,gap}=inspect(source,row,readPage);
    if (!text) return 'unclear';
    if (clubUrl.test(row.item.url) || /^@?vorteilsclub\.wien$/i.test(row.item.username)) return 'excluded';
    const normalized=text.toLowerCase().replace(/ß/g,'ss').replace(/ı/g,'i').normalize('NFKD')
      .replace(/[\u0300-\u036f]/g,'').replace(/[‐‑‒–—−]/g,'-');
    const {strong,possible,excluded,material}=score(normalized);
    if (strong && !excluded && !buy.test(normalized)) return 'strong';
    if (strong || possible) return 'possible';
    if (excluded) return 'excluded';
    return material && !gap ? 'no-signal' : 'unclear';
  } catch { return 'unclear'; }
}
