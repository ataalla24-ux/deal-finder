import {listDiscoverySources} from '../scraper/discovery-work-state.js';
import {offerRank} from '../scraper/instagram-media-order.js';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
const {quickLook,quickLookText}=(()=>{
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
function quickLookText(source,row,{readPage}={}) {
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

function quickLook(source,row,{readPage}={}) {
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

return {quickLook,quickLookText};
})();
const clock=Date.now();
const normalize=s=>s.toLowerCase().normalize('NFKC').replace(/\s+/gu,' ').trim();
const advantage=/(?<!\d)(?:1\s*\+\s*1|2\s*(?:f[üu]r|zum preis von|for)\s*1|(?:100|[2-9]\d)\s*%(?:\s*(?:rabatt|sparen|off|günstiger|ermäßigung|auf|discount))?|gratis\b|kostenlos(?:e[nrms]?)?\b|geschenkt\b|umsonst\b|free\b)/giu;
const unrelated=/^(?:\s|[-:(),])*(?:wlan|wi-?fi|parken|parkplatz|zustellung|lieferung|versand|shipping|delivery|download|newsletter|stornierung|app|eintritt für kinder|abholung|anmeld\w*|reservierung|gluten|zucker|laktose|beratung|zugang)\b/iu;
const preceding=/(?:lieferung|versand|zustellung|delivery|app|reservierung|wlan|wi-?fi|parken|alkohol|gluten|zucker|laktose|dairy|sugar|fat|alcohol|nut|hassle|stress|barrier|tax|nicht|kein(?:e[nrms]?)?)\s*[-:]?\s*$/iu;
const quality=/gewinnspiel|verlosung|teilnahmeschluss|vorteilsclub|markiere.{0,30}freund|mit etwas gl[üu]ck|win a|cocktails?|happy hour|spritzer|prosecco|bier\b|vodka|weinglas|gl[üu]hwein|jackpot/iu;
const item=/kaffee|caff[eè]|coffee|cappuccino|latte|frühstück|espresso|matcha|bubble.?tea|eis(?:creme|kugel)?\b|pizza|pizz[ei]n|schnitzel|keb[ao]p|kebab|döner|dürüm|burger|wrap\b|sandwich|bagel|kuchen|torte|brunch|lunch|croissant|kipferl|pasta|ramen|nudel|bowl|sushi|snack|schoko|speis[en]+|getränk|gericht|dessert|backware|portion|gebäck|hot.?dog|falafel|restaurant|filiale|hotel|übernachtung|eintritt|ticket|gutschein|guthaben|produkt/iu;
const place=/(?:\bwien\b|\bvienna\b|wiener|#wien|#vienna|\b1(?:0[1-9]|1\d|2[0-3])0\b)/iu;
const time=/(?:\bbis(?: zum)?|\bendet(?: am)?|\bnur am)\s*(\d{1,2})\.\s*(\d{1,2})\.\s*(20\d\d)\b/gi;
export function detail(text,row) {
  const clean=normalize(text);
  let best='noClearBenefit';
  const date=Date.parse(row.item?.timestamp);
  const local=place.test(clean)||Boolean(row.context?.account?.address?.match?.(place));
  const recent=Number.isFinite(date) && date<=clock && clock-date<86400000;
  for(const match of clean.matchAll(advantage)){
    const pos=match.index, end=pos+match[0].length;
    const before=clean.slice(Math.max(0,pos-85),pos),after=clean.slice(end,end+100);
    const nearby=before+match[0]+after;
    if(quality.test(nearby)||unrelated.test(after)||preceding.test(before)||
       (/^\d+\s*%$/.test(match[0])&&!/[-−–]\s*$|rabatt|sparen|günstiger|ermäßigung|discount|preisvorteil|reduziert|geschenkt/.test(before)
        && !/^\s*(?:rabatt|sparen|auf|off)/.test(after))){
      if(best==='noClearBenefit')best='unrelated';
      continue;
    }
    const dates=[...nearby.matchAll(time)];
    if(dates.some(([,d,m,y])=>Date.UTC(+y,+m-1,+d,22,59,59)<clock)
        ||(!recent&&/\bnur heute\b|\bonly today\b/.test(nearby))){
      if(['noClearBenefit','unrelated'].includes(best))best='timeConflict';
      continue;
    }
    if(!local||!item.test(nearby)||/(?:mindestbestellwert|vorbehaltlich|liefergebühr|bis zu\s*$|solange der vorrat|nur für neukunden)/i.test(nearby)){
      best='weakContext';continue;
    }
    return 'benefit';
  }
  return best;
}
import fs from 'node:fs';
import {discoveryProcessingSummary} from './discovery-work.mjs';
import {archivedVersion,needsSettlement} from '../scraper/discovery-archive.js';
import {loadDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {discoveryCandidateHash,discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';
const token=r=>discoveryReceiptKey(r.key,r.version), start=Date.parse('2026-12-28T20:09:30.753Z'), now=Date.now();
const reason=r=>['superseded-version','version-changed','age-window-unreviewed','review-window-ended','historical-current-proof-required','metadata-missing','model-receipt-pending','media-or-evidence-missing','pending','unclassified','candidate-handoff-pending','model-submitted','uncertain-model','historical-media-incomplete','ad-evidence-pending','ad-received','media-retry','carousel-visual-coverage','carousel-next','model-deferred','original-evidence-required','provider-hold','model-error','ocr-pending','awaiting-selection','expired','delivered','no-concrete-offer','missing-original','non-vienna-location','truncated-text','ocr-deferred','visual-coverage','carousel-incomplete','packet','missing-text'].includes(r?.reason) ? r.reason:'other';
function stat(source,root,at){
 const s=loadDiscoveryState(source,{root}),arch=archivedCollectorRows(source,s), keys=new Map(),pending=new Set(s.receiptPending||[]);
 if(s.inFlight)pending.add(token(s.inFlight));
 const counts=discoveryProcessingSummary(source,s,new Date(at)).counts;
 for (const [k,rows] of Object.entries({queue:s.queue,delivery:s.outbox,decided:Object.values(s.decisions||{})}))for(const r of rows){
   const t=token(r),rec=s.receipts[t],tag=archivedVersion(source,r.key,r.version);
   const group=k!=='queue'?k:['superseded-version','version-changed','age-window-unreviewed','review-window-ended'].includes(r.reason)?'history':r.parked||['metadata-missing','historical-current-proof-required'].includes(r.reason)?'parked':arch.has(r)?'archive':'active';
   keys.set(t,{r,group,tag,pending:pending.has(t),rec,aged:at-Date.parse(r.firstSeenAt)>=86400000});
 }
 if([...keys.values()].filter(x=>x.group==='active'&&x.aged).length!==counts.over24HoursOperational)throw Error('totals');
 return {s,keys,counts};
}
const inc=(f,k)=>f[k]=(f[k]||0)+1;
function group(x){
 const r=x.r;
 if(x.group!=='active')return x.group;
 return x.pending||['submitted','uncertain'].includes(r.model?.status)?'model':
   needsSettlement(r)||x.rec?.stage==='candidate-retained'?'candidate':'ordinary';
}
function run(){
 const tally={time:new Date(now).toISOString(),screen:{},six:{},receiptReview:{}};
 for(const source of ['meta-instagram','instagram-ai']){
  const a=stat(source,'frozen',start),b=stat(source,'.',now),before=stat(source,'early',Date.parse('2026-12-28T19:31:19.542Z'));
  const all=[...a.keys].filter(([,v])=>v.aged&&v.group==='active');
  if(all.length!==(source==='instagram-ai'?3:45))throw Error('wrong snapshot');
  const obj=tally[source]={atCut:all.length,active:b.counts.openOperational,over24:b.counts.over24HoursOperational,invalid:b.counts.invalidRecords,transition:{},live:{},additionalAged:{},pending:b.counts.pendingModelReceipts,delivery:b.counts.awaitingDelivery};
  for(const [t,x]of all){
   const y=b.keys.get(t);
   const row=y?.r.item?y.r:x.r;
   const label=quickLook(source,row);
   const text=quickLookText(source,row);
   const d=detail(text,row);
   const status=y?group(y):'missing';
   const old=Date.parse(row.item?.timestamp)<now-7*864e5;
   const proof=!!y?.rec && discoveryDeliveryReceipt(t,y.rec);
   const archive=b.s.unsentPreparations?.[t];
   inc(tally.screen,[label,d,status,...(proof?['sent']:[]),...(old?['agedPost']:[]),...(archive?['unsent']:[])].join('/'));
   if(b.s.unsentPreparations?.[t]) inc(tally.receiptReview,'recoveredUnsent');
   if(b.s.lateDeliveryEvidence?.[t]&&discoveryDeliveryReceipt(t,b.s.receipts?.[t])) inc(tally.receiptReview,'delivered');
   if(source==='meta-instagram'&&group(x)==='model') {
     const f=row.evidence||{}, e=offerRank(row,f,new Date(now));
     const flags={caption:!!row.item.caption,ocr:!!f.ocrText,needsReceipt:!!f.aiFailure?.needsReceipt,media:!!f.aiPending,proof:!!f.ai};
     const recordings=[a,b,before].flatMap(st=>[st.keys.get(t)?.r?.evidence,st.s.mediaCache?.[row.item.id]]).filter(Boolean);
     for(const v of recordings.flatMap(o=>[o,o.awaitingVerification]).filter(Boolean)) {
       if(v.ai || v.localDecision)flags.cached=true;
       if(v.ai && v.contentKey && v.contentKey===f.contentKey && v.contextKey===f.contextKey
        && v.mediaIdentity?.digest && v.mediaIdentity.digest===f.mediaIdentity?.digest)flags.matched=true;
       if(v.ai?.responseId||v.responseId||v.aiFailure?.responseId)flags.responseId=true;
     }
     inc(tally.six,[label,d,e>=10?'high':e>=6?'possible':e<0?'negative':'low',...Object.keys(flags).filter(k=>flags[k])].join('/'));
   }
   inc(obj.transition,[before.keys.get(t)?.group||'new',group(x),reason(x.r),y?group(y):'missing',reason(y?.r)].join('/'));
  }
  for(const [t,x] of b.keys){
   if(!x.aged||x.group!=='active')continue;
   const r=x.r, row=r.item||{},e=r.evidence||{},d=r.deal||r.revisedCandidate?.deal||r.retainedCandidate?.deal;
   const expired=Date.parse(row.timestamp)<now-7*864e5;
   const prev=[...b.keys.values()].filter(v=>v.r.key===r.key&&v.r.version!==r.version);
   const sha=d&&discoveryCandidateHash(d);
   const match=!!sha && Object.entries(b.s.receipts||{}).some(([k,v])=>v.candidateHash===sha&&discoveryDeliveryReceipt(k,v));
   const parts=[group(x),reason(r),x.tag?'tagged':'untagged',r.kind==='ad'?'ad':row.id?'post':'other',expired?'7d+':row.timestamp?'recent':'undated'];
   const flags={pending:x.pending,submitted:r.model?.status==='submitted',uncertain:r.model?.status==='uncertain',response:!!(r.model?.response||r.model?.responseId||r.model?.result),rDeal:!!r.deal,retained:!!r.retainedCandidate,revised:!!r.revisedCandidate,retainedReceipt:x.rec?.stage==='candidate-retained',exactReceipt:!!x.rec&&discoveryDeliveryReceipt(t,x.rec),match,history:!!r.historicalMedia,ai:!!e.ai,aiFailed:!!e.aiError,needsReceipt:!!e.aiFailure?.needsReceipt,evidence:!!r.evidence,decision:!!e.localDecision,stored:!!b.s.mediaCache?.[row.id],sameKey:prev.length>0,otherDelivered:prev.some(v=>v.rec&&discoveryDeliveryReceipt(token(v.r),v.rec)),otherCandidate:prev.some(v=>v.group==='delivery'),coverage:!!r.mediaLastAttemptAt,hasMedia:!!row.media_url,hasCaption:!!row.caption,children:!!row.children?.data?.length};
   inc(all.some(([k])=>k===t)?obj.live:obj.additionalAged,[...parts,...Object.keys(flags).filter(k=>flags[k])].join('/'));
  }
 }
 const fc=stat('firecrawl2','.',now),f=fc.s;
 tally.firecrawl={active:!!f.activeAgentJob,pause:f.searchRetryAt>now,open:fc.counts.openOperational,delivery:fc.counts.awaitingDelivery,invalid:fc.counts.invalidRecords,stages:{}};
 for(const x of fc.keys.values())if(x.group==='active')inc(tally.firecrawl.stages,[reason(x.r),x.r.item?.kind==='agent'?'agent':'index',x.aged?'aged':'recent'].join('/'));
 tally.fireReasons={};
 for(const x of fc.keys.values())if(x.group==='active') {
   const reason=['verification-required','original-evidence-required','unconfirmed-retail-owner','unconfirmed-merchant','missing-date','unverified-original','no-concrete-offer','missing-original','incomplete','unconfirmed-location','received','no-offer-signal','original-needed','source-unavailable','non-vienna-location','missing-offer-signal','unconfirmed-age','original-required','not-concrete','missing-original-evidence','non-concrete-offer','missing-proof','missing-ownership','unconfirmed-owner','not-current','missing-title','invalid-url','no-freebie-signal','incomplete-candidate','missing-required-fields','no-required-offer-signal','unreadable-row','missing-concrete-offer','invalid-original-post-url','outside-post-verification-window','post-time-unavailable','original-post-unverified','missing-original-offer','missing-original-vienna','original-page-deferred','original-page-required','original-page-unavailable','generic-collection','graph-blocked'].includes(x.r.reason)?x.r.reason:'other';
   inc(tally.fireReasons,reason);
 }
 return {time:tally.time,screen:tally.screen,six:tally.six,fire:tally.fireReasons,receipts:tally.receiptReview};
}
try{console.log('AUDIT',JSON.stringify(run()));}catch{console.error('Aggregate check failed');process.exitCode=1}
