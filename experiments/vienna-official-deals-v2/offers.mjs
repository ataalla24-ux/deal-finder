import {load} from 'cheerio';
import {createHash} from 'node:crypto';
import {allowedPublicUrl,CITY} from './sources.mjs';

export const clean = s=>String(s??'').replace(/\s+/gu,' ').trim();
const fold=s=>clean(s).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/ß/g,'ss');
const food=/\b(?:kaffee|coffee|cafe|bäckerei|baeckerei|gebäck|kuchen|pastry|pizza|pizzeria|burger|döner|kebab|kebap|essen|speisen?|restaurant|schnitzel|punsch|wirtshaus|ramen|pho|croissant|mehlspeis\w*|wraps?|brunch|lunch|frühstück|schmarr\w*|palatschink\w*|dessert|nudeln|pasta|eis[ -]?café|suppe|bistro|gastwirtschaft|gulasch|bowl|sushi)\b/iu;
const isFood=s=>food.test(s)||/(?:cafe|kaffeehaus|konditorei|bistro|gaststatte)\b/u.test(fold(s));
const cityScope=/\b1\d{3}\s+Wien\b/iu;
const identity = s=>fold(s).replace(/[^a-z\d]+/g,' ').trim();
const alcoholOnly=/\b(?:wein\w*|bier\w*|cocktails?|prosecco|champagner|gin|schnaps|glühwein|spirituosen)\b/iu;
const benefits=s=>{
  const x=clean(s);
  if(/\b1\s*\+\s*1\b|\b(?:zweite\w*|zweites)\b.{0,30}\bgratis\b/iu.test(x)) return {kind:'1+1',value:1};
  const pct=x.match(/(?:^|[^\d])(?:minus\s+|[-−]\s*|bis zu\s+)?(\d{1,2})\s*(?:%|Prozent\b)/iu);
  if(pct && +pct[1]>=15) return {kind:'percent',value:+pct[1]};
  const price=x.match(/\b(?:um|für|nur|statt)\s+(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:€|Euro\b)/iu);
  if(price && !/\bstatt\s/i.test(price[0]) && Number(price[1].replace(',','.'))<=10)
    return {kind:'price-eur',value:Number(price[1].replace(',','.'))};
  if(/\b(?:gratis|kostenlos)\b/iu.test(x) && !/\b(?:eintritt|versand|lieferung|registrier\w*|vorbestellung|app|mitgliedschaft)\b/iu.test(x))
    return {kind:'free',value:0};
  return null;
};

const months={jan:1,jann:1,feb:2,mar:3,marz:3,apr:4,may:5,mai:5,jun:6,jul:7,aug:8,sep:9,oct:10,okt:10,nov:11,dec:12,dez:12};
const iso=(y,m,d)=>{
  if(y<2020||y>2100||m<1||m>12||d<1||d>31)return '';
  const x=new Date(Date.UTC(y,m-1,d)).toISOString().slice(0,10);
  return x===`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`?x:'';
};
export function sourceDates(s) {
  const x=fold(s);
  return [...x.matchAll(/\b(?:(\d{1,2})\s*\.?\s+([a-z]+)\.?\s+(20\d\d)|(\d{1,2})\.(\d{1,2})\.(20\d\d))\b/gu)]
    .map(m=>m[4]?iso(+m[6],+m[5],+m[4]):iso(+m[3],months[m[2].slice(0,3)]||0,+m[1])).filter(Boolean);
}
const isSeasonal = s=>/\b(?:weihnacht\w*|advent\w*|neueröffnung|eröffnungstag|nur\s+heute|(?:bis|am|vom)\s+\d{1,2}\.\s*(?:[a-zäöü]+|\d{1,2}\.))/iu.test(s);

const publicHtml=html=>{const $=load(html);$('script,style,noscript,template').remove();return $};
function link(raw,base){
  try {const u=new URL(raw,base);u.hash='';return allowedPublicUrl(u.href)?u.href:''}catch{return ''}
}
export function cityLinks(html,url) {
  const $=publicHtml(html), result=new Set();
  $('main h3[slot="heading"] a[href^="/meine-vorteile/"]').each((_,a)=>{
    const card=$(a).parent().parent(), title=clean($(a).text()), headline=clean(card.find('[slot="content"] p').first().text());
    if(isFood(title+' '+headline)&&benefits(headline)){
      const href=link($(a).attr('href'),url);
      if(href)result.add(href);
    }
  });
  return [...result];
}
export function venueLinks(html,url,kind) {
  const $=publicHtml(html), out=new Map();
  $('main a[href]').each((_,a)=>{
    const title=clean($(a).text()), href=link($(a).attr('href'),url);
    if(!href || (kind==='offer')!==href.includes('/restaurants/offers/') || !/\/\d+\/?$/.test(href)) return;
    if(!out.has(href))out.set(href,{href,title,isNew:/^neu\b|^neu[A-ZÄÖÜ]/u.test(title)});
  });
  return [...out.values()];
}
function row(source,url,brand,title,conditions,address,dateText,level='',explicitWindow=dateText) {
  const b=benefits(title);
  if(!brand||!title||!conditions||!b||!cityScope.test(address)||
    alcoholOnly.test(title) && !/\b(?:alkoholfrei\w*|speisen|essen|menü)\b/iu.test(title)) return null;
  const dates=sourceDates(explicitWindow), known=dates.length===2 && dates[0]<=dates[1];
  return {source,url,brand,title,conditions,address,level,benefit:b,dateText,
    validFrom:known?dates[0]:'',validUntil:known?dates[1]:'',datesVerified:known,
    evidenceHash:createHash('sha256').update(JSON.stringify([brand,title,conditions,address,dateText])).digest('hex')};
}
export function readCityOffer(html,url) {
  const $=publicHtml(html);
  const title=clean($('main wm-highlight strong').first().text());
  const brand=clean($('main wm-stage h1').first().text());
  const address=clean($('main wm-icon[iconid="pin"]').first().parent().find('span').text());
  const detail=$('main wm-accordion').filter((_,e)=>clean($(e).find('h3').first().text())==='Details').first();
  const conditions=detail.find('li').map((_,e)=>clean($(e).text())).get().filter(Boolean).join(' | ');
  const lead=clean($('main wm-highlight').first().parent().children('div').first().text());
  if(!isFood([brand,title,conditions,lead].join(' ')) || !/vorteilsclub|mitgliedskarte|mitglied\b/i.test(title+' '+conditions)) return null;
  if(alcoholOnly.test(brand) && !isFood(brand+' '+title)) return null;
  const dates=[title,lead,conditions].filter(v=>isSeasonal(v)||sourceDates(v).length).join(' | ');
  const explicit=[title,...conditions.split(' | '),lead].find(v=>/\bgültig\w*\s+(?:im zeitraum\s+)?(?:vom|von)\b.{0,80}\bbis\b/iu.test(v)&&sourceDates(v).length===2)||'';
  return row('Stadt Wien · Vorteilsclub',url,brand,title,conditions,address,dates,'',explicit);
}
export function readVenueOffer(html,url) {
  const $=publicHtml(html), title=clean($('main h1').first().text());
  const brand=clean($('main [class*="OfferDetail_shop__"] h1').first().text()).replace(/^(?:ABOUT|ÜBER)\s+/i,'');
  const level=clean($('main [class*="OpeningBanner_storeLocation"]').first().text());
  const period=clean($('main [class*="OfferDetail_date"]').first().text());
  const story=$('main [class*="OfferDetail_branded-description"]').first(), pieces=[];
  story.contents().each((_,e)=>{const s=clean($(e).text());if(s)pieces.push(s)});
  const terms=$('main [class*="OfferDetail_terms"],main [class*="OfferDetail_condition"],main [class*="OfferDetail_termsAndConditions"]').map((_,e)=>clean($(e).text())).get();
  const conditions=[...new Set([...pieces,...terms])].join(' | ');
  if(sourceDates(period).length!==2||!isFood(title+' '+conditions)||!level) return null;
  return row('Donau Zentrum · Anbieteraktion',url,brand,title,conditions,'Wagramer Straße 94, 1220 Wien',period,level);
}

export function readIkeaWienNord(html,url) {
  const $=publicHtml(html);
  if (!/IKEA Einrichtungshaus Wien Nord/i.test(clean($('h1').first().text()))) return null;
  const h=$('h2').filter((_,e)=>/^Jeden Freitag bis 21:00 Uhr geöffnet$/i.test(clean($(e).text()))).first();
  if(!h.length) return null;
  let section='';
  for(const node of h.parents().toArray().slice(0,6)){
    if (['main','body','html'].includes(node.name)) break;
    const paragraphs=$(node).find('p').map((_,e)=>clean($(e).text())).get();
    const text=paragraphs.join(' | ');
    if(text.length>1800 || $(node).find('h2').length!==1) continue;
    if(/Hot Dog/i.test(text) && /bis auf Widerruf/i.test(text)){section=text;break;}
  }
  if(!/Schwedischen Bistro.{0,100}Hot Dog ab 19:00 Uhr um nur €\s*1(?:[,.]-|[,.]00)?(?:[!\s|]|$)/i.test(section)
    || /(?:am|bis zum|gültig bis)\s+\d{1,2}\./i.test(section)) return null;
  const result=row('IKEA · Filialaktion',url,'IKEA Wien Nord','Hot Dog um 1 €',section,'Sverigestraße 1A, 1220 Wien','Jeden Freitag ab 19:00 Uhr, bis auf Widerruf');
  return result ? {...result,recurring:'friday',reviewWindow:'advertised-until-withdrawn'} : null;
}

export const viennaDay = (at = new Date())=>{
 const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Vienna',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(at);
 return ['year','month','day'].map(k=>p.find(x=>x.type===k).value).join('-');
};

function urlIdentity(raw) {
 try {
  const u=new URL(raw);
  if(u.origin===CITY) return u.origin+u.pathname.replace(/\/$/,'');
  if(u.hostname==='www.westfield.com' && u.pathname.includes('/restaurants/offers/')) return 'westfield:offer:'+u.pathname.match(/\d+\/?$/)?.[0].replace('/','');
  return u.origin+u.pathname.replace(/\/$/,'')+(u.hostname==='www.ikea.com'?u.search:'');
 } catch {return '';}
}
function tokens(s) {return new Set(identity(s).split(' ').filter(x=>x.length>3&&!['wien','angebot','aktion','vorteilsclub','mitglied','rabatt','gunstiger'].includes(x)))}
function close(a,b) {const x=tokens(a), y=tokens(b), common=[...x].filter(k=>y.has(k)).length;return common>=3&&common/Math.max(1,Math.min(x.size,y.size))>=0.75;}
function brandKey(s){return identity(s).replace(/\b(?:backerei|restaurant|gmbh|osterreich)\b/g,'').replace(/\s+/g,' ').trim()}
export function duplicateKind(candidate,known) {
  for(const old of known) {
    const url=urlIdentity(old.url||old.sourceUrl);
    const newUrl=urlIdentity(candidate.url);
    if(url&&url===newUrl)return 'same-source-url';
    const oldBrand=brandKey(old.brand||old.provider), newBrand=brandKey(candidate.brand);
    if(!oldBrand||oldBrand!==newBrand)continue;
    const a=identity(candidate.address).match(/\b1\d{3}\b/)?.[0];
    const b=identity(old.address||old.distance||old.location).match(/\b1\d{3}\b/)?.[0];
    if(a&&b&&a!==b) continue;
    const oldBenefit=old.benefit||benefits(old.title||''), f=candidate.benefit;
    if(oldBenefit?.kind===f.kind && oldBenefit?.value===f.value && close(old.title,candidate.title))
      return 'likely-same-offer-review';
  }
  return '';
}
export function screen(rows,known=[],at=new Date()) {
  const date=viennaDay(at), candidates=[], held=[], duplicates=[], skipped=[], admitted=[];
  for(const entry of rows.filter(Boolean)) {
    if(entry.datesVerified && entry.validUntil<date) {skipped.push({url:entry.url,reason:'ended'});continue;}
    const dupe=duplicateKind(entry,[...known,...admitted]);
    if(dupe){duplicates.push({url:entry.url,brand:entry.brand,title:entry.title,reason:dupe});continue;}
    if(!entry.datesVerified && isSeasonal(entry.dateText+' '+entry.title+' '+entry.conditions)){
      held.push({...entry,reason:'seasonal-date-not-explicit'});continue;
    }
    admitted.push(entry);
    const strength=entry.benefit.kind==='free'||entry.benefit.kind==='1+1'?80:entry.benefit.kind==='price-eur'?65:entry.benefit.value;
    const status=entry.validFrom>date?'upcoming':entry.datesVerified?'current-dated':'listed-no-public-end';
    candidates.push({...entry,status,score:strength+(entry.datesVerified?10:0)});
  }
  candidates.sort((a,b)=>b.score-a.score||a.brand.localeCompare(b.brand,'de'));
  return {candidates,held,duplicates,skipped};
}
