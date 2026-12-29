import { load } from 'cheerio';
import { createHash } from 'node:crypto';
import { discoveryRejection } from './deal-discovery-policy.js';
import { moderationReasonForDeal } from './deal-moderation-utils.js';
import { sourceFailureFields } from './source-http-policy.js';
import { isTwoForOne, isHalfPrice, unavailablePromotion, nonProductFreebie } from './merchant-benefit-signals.js';

// Public HTML only. No account, app endpoint, arbitrary retailer host or query string.
const west = 'https://www.westfield.com';
// Westfield listing links and previously extracted offers are references
// only. They are not permission to collect a fresh copy from the website.
export const WESTFIELD_SOURCE_REQUIRED = 'westfield-authorized-source-required';
export const isWestfieldOrigin = origin => origin === west;
const dz = west + '/de/austria/donauzentrum';
const scs = west + '/de/austria/scs';
const scsName = 'Westfield Shopping City Süd';
const scsDistance = scsName + ' (SCS), Vösendorf';
const regional = new Map([
  ['https://wienmitte-themall.at/angebote/', ['Wien Mitte The Mall', 'article a[href*="/angebot/"]']],
  ['https://www.huma-eleven.at/de/aktuelles/angebote/', ['HUMA ELEVEN', '.double-teaser-item']],
  ['https://millennium-city.at/angebote/', ['Millennium City', 'a[href*="/angebote/"]:has(.teaser-content)']],
  ['https://www.auhofcenter.at/news/', ['Auhof Center', '.wpex-carousel-slide:has(.wpex-carousel-entry-title a)']],
  ['https://wienmitte-themall.at/mittagsangebote/', ['Wien Mitte The Mall', 'main article, main .menu-item']],
]);
export const centreOrigins = new Set([west, ...[...regional.keys()].map(url=>new URL(url).origin)]);
const offerPattern = /^\/(de|en)\/austria\/(donauzentrum|scs)\/(restaurants|geschafte|shops|unterhaltung|entertainments?)\/offers\/[a-z0-9-]{1,160}\/([1-9]\d{2,9})$/;
const storePattern = /^\/(de|en)\/austria\/(donauzentrum|scs)\/(restaurants|geschafte|shops|unterhaltung|entertainments?)\/([a-z0-9-]{1,100})\/([1-9]\d{2,9})$/;
const indexPattern = /^\/de\/austria\/(donauzentrum|scs)\/(restaurants|angebote|club)$/;
function matchWest(url, pattern) {
  if (typeof url !== 'string' || !url.startsWith(west+'/')) return null;
  return url.slice(west.length).match(pattern);
}
const regionalDetails=[
  [/^https:\/\/wienmitte-themall\.at\/angebot\/[a-z0-9-]{2,130}\/$/, 'Wien Mitte The Mall', 'main .htheme-content'],
  [/^https:\/\/www\.auhofcenter\.at\/[a-z0-9-]{2,100}-aktion-[a-z0-9-]{1,35}\/$/, 'Auhof Center', 'main .vcex-post-content-c'],
  [/^https:\/\/millennium-city\.at\/angebote\/[a-z0-9-]{2,130}\/$/, 'Millennium City', 'main .content-block__content'],
];
const regionalDetail=url=>regionalDetails.find(([pattern])=>typeof url==='string' && pattern.test(url));
const monthNames=['Jänner','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember'];
function percentages(text) {
  return [...text.matchAll(/\b(\d{1,3}(?:[.,]\d+)?)\s*%/g)].map(m=>Number(m[1].replace(',','.')));
}
function inconsistent(headline,body,dates) {
  const values=percentages(headline);
  if (values.some(n=>n<=0||n>100) || (values.length && percentages(body).some(n=>!values.includes(n)))) return true;
  if (/\bbis zu\b/i.test(body) && !/\bbis\b/i.test(headline)) return true;
  const fullDates=body.match(/\b\d{1,2}\.\s*(?:\d{1,2}\.|[A-Za-zä]+\.?\s+)\s*20\d{2}\b/g) || [];
  return fullDates.some(v=>![dates.validFrom,dates.validUntil].filter(Boolean).includes(isoDate(v)));
}

export function parseRegionalDetail(html,url,now=new Date()) {
  const config=regionalDetail(url);
  if (!config) return {reason:'invalid-detail'};
  const [,source,selector]=config, $=load(html);
  const heading=nodeText($('main h1')), body=nodeText($(selector));
  const parts=heading.match(/^([^:]{2,60}): (.+)$/);
  const by=heading.match(/^(.+) bei ([\p{L}\d &'.’-]{2,60})$/u);
  const brand=parts?.[1]||by?.[2];
  if ($('main h1').length!==1 || !brand || !body.toLowerCase().includes(brand.toLowerCase())
      || body.length>850 || heading.length>140 || /gewinnspiel|verlosung|neuanmeldung|vertragsbindung|monate bindung|nur für mitglieder|\*|…/i.test(body+heading)
      || !benefit.test(heading) || !benefit.test(body)) return {reason:'insufficient-detail-terms'};
  const end=body.match(/\bgültig bis\s+(\d{1,2}\.\d{1,2}\.20\d{2})\b/i);
  const named=body.match(/\bvon\s+(?:\p{L}{2}\.\s+)?(\d{1,2})\.\s+bis\s+(?:\p{L}{2}\.\s+)?(\d{1,2})\.\s+(\p{L}+)\s+(20\d{2})/iu);
  let dates;
  if (named) {
    const [,from,to,month,year]=named;
    dates=windowOf(from+'. '+month+' '+year+' bis '+to+'. '+month+' '+year,now);
    if (dates.reason) return dates;
  } else if (end && !/\b(?:ab|von|start|beginn)\s+(?:dem )?\d|\d{1,2}\.\d{1,2}\.\d{4}\s*[—–-]/i.test(body)) {
    const validUntil=isoDate(end[1]);
    if (!validUntil || validUntil<today(now)) return {reason:'inactive-or-invalid'};
    dates={validUntil};
  } else return {reason:'unclear-period'};
  const action=clean((parts?.[2]||by[1]).replace(/^[-–−]\s*(\d+)\s*%/,'$1 %'));
  const title=brand+': '+(/\bbis zu\b/i.test(body) && !/\bbis zu\b/i.test(action)?'bis zu ':'')+action;
  if (inconsistent(title,body,dates) || percentages(title).some(n=>!percentages(body).includes(n))) return {reason:'conflicting-details'};
  return candidate({id:'benefit-centre-detail-'+hash(url).slice(0,16),url,brand,title,
    description:source+' in Wien. '+body,source,now,dates,proof:[heading,body],
    category:/restaurant|kaffee|pizza|kuchen|speisen|menü/i.test(body)?'essen':'shopping'});
}

export function isCentreUrl(url) {
  return regional.has(url) || Boolean(regionalDetail(url)) || Boolean(matchWest(url,offerPattern) || matchWest(url,indexPattern) || matchWest(url,storePattern));
}
export function offerKey(url) {
  const match=matchWest(url,offerPattern);
  return match ? match[2]+'-'+match[4] : '';
}
// Diagnostic only. Neither an exact URL nor a saved shop ID proves that an
// offer remains available in Vösendorf. Only verifyCentreOffer can do that.
export function isPendingScsOffer(deal) {
  const route=matchWest(deal.url,offerPattern), shop=matchWest(deal.evidence?.branchUrl,storePattern);
  return route?.[2]==='scs' && shop?.[2]==='scs' && route[1]===shop[1]
    && deal.id==='benefit-centre-'+offerKey(deal.url) && deal.originSource==='member-benefits-scraper'
    && deal.evidence?.type==='official-centre-offer' && deal.evidence.sourceUrl===deal.url
    && deal.city==='Vösendorf' && deal.distance===scsDistance;
}
export function offerLinks(urls) {
  const byKey=new Map();
  for (const url of urls) {
    const key=offerKey(url);
    if (key && (!byKey.has(key) || url.startsWith(west+'/de/') && !byKey.get(key).startsWith(west+'/de/'))) byKey.set(key,url);
  }
  return [...byKey.values()];
}
// Known public entry points are links only. Every fact must be fetched and verified again.
const seeds = [
  dz+'/restaurants/offers/westfield-club-10percent-rabatt-auf-das-gesamte-sortiment/192033',
  dz+'/restaurants/offers/westfield-club-10percent-auf-das-kaffee-kuchen-angebot/205270',
  dz+'/restaurants/offers/westfield-club-10-percent-auf-kaffee-mehlspeise/131429',
  west+'/en/austria/donauzentrum/restaurants/offers/westfield-club-10-percent-auf-alles/128965',
  dz+'/restaurants/offers/westfield-club-bis-40percent/174849',
  west+'/en/austria/donauzentrum/shops/offers/westfield-club-10-percent-auf-alle-produkte/128977',
  west+'/en/austria/scs/restaurants/offers/westfield-club-10percent-rabatt-auf-das-gesamte-sortiment/192033',
  scs+'/restaurants/offers/westfield-club-bis-40percent/174850',
  scs+'/restaurants/offers/westfield-club-10percent-auf-alles/197643',
  scs+'/geschafte/offers/westfield-club-10percent-auf-alles/177195',
];
const clean = value => String(value || '').normalize('NFC').replace(/\s+/g,' ').trim();
const hash = text => createHash('sha256').update(text).digest('hex');
const today = now => new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Vienna'}).format(now);
const months = ['jan jän januar', 'feb', 'mar mär mrz', 'apr', 'mai may', 'jun', 'jul', 'aug', 'sep sept', 'okt oct', 'nov', 'dez dec'];
const benefit = /(?:\b(?:gratis|kostenlos|geschenkt|happy hour)\b|\b\d{1,2}(?:[.,]\d+)?\s*%|\b1\s*\+\s*1\b)/i;
function isoDate(raw) {
  const m=clean(raw).toLowerCase().match(/^(\d{1,2})(?:\s+|\.\s*)([a-zä]{3,9}|\d{1,2})(?:\.?\s+|\.)(20\d{2})$/);
  if (!m) return '';
  const month=Number(m[2]) || 1+monthNames.findIndex(name=>name.toLowerCase()===m[2]) || 1+months.findIndex(row=>row.split(' ').includes(m[2]));
  const iso=new Date(Date.UTC(+m[3],month-1,+m[1])).toISOString().slice(0,10);
  return iso === [m[3],String(month).padStart(2,'0'),m[1].padStart(2,'0')].join('-') ? iso : '';
}
function windowOf(text,now) {
  const pair=clean(text).split(/\s+(?:[—–-]|bis)\s+/);
  const [validFrom,validUntil]=pair.map(isoDate);
  if (pair.length!==2 || !validFrom || !validUntil || validFrom>validUntil) return {reason:'unclear-period'};
  if (validUntil<today(now)) return {reason:'expired'};
  if (validFrom>today(now)) return {reason:'upcoming'};
  return {validFrom,validUntil};
}
function nodeText(node) {
  const copy=node.clone();
  copy.find('script,style,noscript,svg').remove();
  copy.find('br,p,li,h1,h2,h3,h4,time').after(' ');
  return clean(copy.text());
}
function westLink(href) {
  return href?.startsWith('/') ? west+href : href;
}

export function parseWestfieldDirectory(html, url) {
  const center=matchWest(url,indexPattern)?.[1];
  if (!center || !url.endsWith('/restaurants')) throw Error('Invalid restaurant directory');
  const $=load(html), rows=new Map();
  for(const a of $('main a[href]').toArray()){
    const link=westLink($(a).attr('href')), m=matchWest(link,storePattern), name=nodeText($(a));
    if (m && m[2]===center && m[3]==='restaurants' && name && name.length<=95) rows.set(m[5],{name,url:link});
  }
  return [...rows.values()];
}
function westfieldTitle(headline) {
  return clean(headline.replace(/^westfield club\s*[:–-]?\s*/i,'').replace(/\*+$/,'')
    .replace(/^[-–−]\s*(\d+)\s*%/,'$1 %').replace(/%\s+Rabatt auf\b/i,'% auf').replace(/\bauf Alles\b/,'auf alles')
    .replace(/\bKaffee Kuchen Angebot\b/i,'Kaffee-Kuchen-Angebot').replace(/\bKaffee \+ Mehlspeise\b/i,'Kaffee und Mehlspeise'));
}
function candidate({id,url,brand,title,description,source,category,dates,now,proof,membershipRequired='',branchUrl=''}) {
  const isScs=matchWest(url,offerPattern)?.[2]==='scs';
  const deal={
    id,brand,title,description,source,category,url,originSource:'member-benefits-scraper',
    type:isTwoForOne(title)?'bogo':/gratis|kostenlos/i.test(title)?'gratis':'rabatt',
    ...(membershipRequired ? {membershipRequired}:{}), ...dates,
    expires:'Gültig bis '+dates.validUntil.split('-').reverse().join('.'),city:isScs?'Vösendorf':'Wien',
    distance:isScs ? scsDistance : branchUrl ? 'Westfield Donau Zentrum, 1220 Wien' : source+', Wien',
    votes:0,hot:false,isNew:true,priority:4,qualityScore:65,needsReview:true,lastCheckedAt:now.toISOString(),
    evidence:{type:'official-centre-offer',sourceUrl:url,branchUrl,checkedAt:now.toISOString(),
      contentHash:hash(JSON.stringify([id,brand,proof,dates,branchUrl]))},
  };
  return discoveryRejection(deal) ? {reason:'discovery-policy'} : {deal};
}

export function parseWestfieldOffer(html,url,now=new Date()) {
  const route=matchWest(url,offerPattern);
  if (!route) return {reason:'invalid-centre-url'};
  const $=load(html);
  const info=$('main [class*="OfferDetail_info__"]'), store=$('main [class*="OfferDetail_shop__"]');
  const heading=info.find('h1'), datesNode=info.find('[class*="OfferDetail_date__"]');
  const cta=store.find('a[class*="OfferDetail_shopCta__"]'), branchUrl=westLink(cta.attr('href'));
  const anchor=matchWest(branchUrl,storePattern), merchant=nodeText(store.find('h1'));
  if ([info,store,heading,datesNode,cta,store.find('h1')].some(n=>n.length!==1)
    || !anchor || anchor[2]!==route[2] || !/^(?:über|about) /i.test(merchant)) return {reason:'unclear-store'};
  const dates=windowOf(nodeText(datesNode),now);
  if (dates.reason) return dates;
  const brand=merchant.replace(/^(?:über|about) /i,'');
  const headline=nodeText(heading);
  const terms=[...new Set($('main [class*="OfferDetail_branded-description__"],main [class*="OfferDetail_terms_and_conditions__"]')
    .map((_,n)=>nodeText($(n)).replace(/^\*+\s*/,'')).get().filter(Boolean))].join(' ');
  const club=/westfield[\s-]+club/i.test(headline+' '+terms);
  if (!terms || !brand || brand.length>80 || headline.length>115 || terms.length>880 || !benefit.test(headline)
      || /gewinnspiel|verlosung|teilnahmebedingungen unter/i.test(headline+' '+terms)) return {reason:'unclear-terms'};
  const isScs=route[2]==='scs';
  if (isScs) {
    // The exact offer route and the linked store must both identify SCS.
    // The centre office in the footer confirms the town, never the shop pin.
    const footer=$('footer [class*="MainFooter_centerAddress__"]');
    const termsText=clean(headline+' '+terms);
    if (anchor[1]!==route[1] || footer.length!==1 || nodeText(footer.find('[role="heading"]'))!==scsName
        || !/\b2334\s+Vösendorf(?:-Süd)?\b/iu.test(nodeText(footer.find('address')))
        || /\b(?:nur|ausschlie(?:ß|ss)lich|exklusiv)\s+(?:gültig\s+)?(?:im|in|am|beim)\s+(?:westfield\s+)?(?:donau\s?zentrum|wien|vienna)\b/i.test(termsText)
        || /(?:nicht (?:gültig |einlösbar )?(?:in|im|bei)|ausgenommen|außer)\s+(?:der |die |dem )?(?:westfield )?(?:scs|shopping city s[üu]d|vösendorf)\b/i.test(termsText)
        || /\b(?:scs|shopping city süd|vösendorf)\b\s+(?:(?:ist |sind )?(?:ausgeschlossen|ausgenommen)|nicht (?:gültig|einlösbar))/i.test(termsText))
      return {reason:'unconfirmed-scs-location'};
  }
  if (inconsistent(headline,terms,dates) || /\b(?:bis|ab|nur am)\s+(?:zum\s+)?\d{1,2}\.(?!\d{1,2}\.\d{4})/i.test(terms))
    return {reason:'conflicting-details'};
  const action=isScs ? westfieldTitle(headline).replace(/\.$/,'').replace(/^Bis\s*[-–−]\s*(\d+)\s*%$/i,'bis zu $1 % Rabatt') : westfieldTitle(headline);
  const centreName=isScs ? scsName : 'Westfield Donau Zentrum';
  const prefix=club ? 'Mit Westfield Club' : 'Im '+centreName;
  const suffix=/ausgenommen|ausnahme/i.test(terms) ? ' (Ausnahmen gelten)' : '';
  const result=candidate({id:'benefit-centre-'+offerKey(url),url,brand,branchUrl,now,dates,proof:[headline,terms],
    title:brand+(isScs?' (SCS Vösendorf)':'')+': '+action+(club?' mit Westfield Club':'')+suffix,
    description:prefix+' bei '+brand+(club?' im '+centreName:'')+(isScs?' in Vösendorf. ':' in Wien. ')+action.replace(/[.]$/,'')+'. '+terms,
    category:route[3]==='restaurants'?'essen':/unterhaltung|entertainment/.test(route[3])?'freizeit':'shopping',
    source:club?'Westfield Club':centreName,membershipRequired:club?'Westfield Club':''});
  // Official store locators in reviews/map-location-catalog.json. Entries
  // in different wings have different numbers. Never use a mall-wide pin.
  const venues=isScs ? {
    '72069':['Nordsee Restaurant','nordsee-at-1438','Shopping City Süd, 2334 Vösendorf'],
  } : {
    '72333':['NORDSEE','nordsee-at-1427','Wagramer Straße 94, Top 710, 1220 Wien'],
    '72305':['Aida Café-Konditorei','aida-official-1227','Wagramer Straße 81, 1220 Wien'],
  };
  const venue=venues[anchor[5]];
  if (result.deal && venue?.[0]===brand) {
    result.deal.address=venue[2];
    result.deal.evidence.catalogLocationId=venue[1];
  }
  return result;
}

// A card is the largest unit of evidence. A neighboring date, publication timestamp
// or a weekly schedule alone cannot supply an offer's missing expiration.
const regionalDate = String.raw`\b\d{1,2}\.\s*(?:\d{1,2}\.\s*|[A-Za-zäÄ]{3,9}\.?\s+)20\d{2}\b`;
const regionalWindow = new RegExp(regionalDate+'(?:\\s+bis\\s+|\\s*[—–-]\\s*)'+regionalDate,'gi');
const regionalBenefit = text => benefit.test(text) || isTwoForOne(text) || isHalfPrice(text) || /\bkostenlose[rmns]?\b/i.test(text);
const unavailableBlock = '[hidden],[inert],[aria-hidden=true i],.hidden,.expired,.sold-out,template';

export function parseRegionalOffers(html,url,now=new Date()) {
  if (!regional.has(url)) throw Error('Invalid centre index');
  const [source,selector]=regional.get(url), $=load(html), deals=[],held=[],details=[],seen=new Set();
  for(const node of $(selector).toArray()) {
    const card=$(node), text=nodeText(card);
    if (!regionalBenefit(text) || seen.has(text)) continue;
    if (card.parents(selector).length || card.find(selector).length || card.closest(unavailableBlock).length
      || card.find(unavailableBlock).length || card.parents().addBack().add(card.find('[style]')).toArray()
        .some(n=>/display\s*:\s*none|visibility\s*:\s*hidden/i.test($(n).attr('style')||''))) {
      held.push({reason:'ambiguous-or-hidden-card'});continue;
    }
    seen.add(text);
    const heading=nodeText(card.find('h2,h3,.wpex-carousel-entry-title').first());
    const windowMatches=text.match(regionalWindow) || [];
    const dates=windowOf(windowMatches.length===1 ? windowMatches[0].replace(/[—–-]|\bbis\b/i,' bis ') : '',now);
    const href=card.is('a')?card.attr('href'):card.find('.wpex-carousel-entry-title a').attr('href');
    if (regionalDetail(href)?.[1]===source && !['expired','upcoming'].includes(dates.reason)) {
      details.push(href);continue;
    }
    const brand=card.is('.double-teaser-item')?heading:'';
    let reason=dates.reason;
    if (!reason && (!brand || !heading || text.length>650 || /(?:\*|…|\.\.\.|gewinnspiel|bedingungen unter|mehr erfahren|abgebildet)/i.test(text)))
      reason='insufficient-card-terms';
    if (reason) {held.push({reason,preview:text.slice(0,155)});continue;}
    const action=clean(text.replace(windowMatches[0],'').replace(/^Angebot\s+/,'').replace(/Zum Angebot$/,''));
    const title=card.is('.double-teaser-item') ? brand+': '+nodeText(card.find('.double-teaser-item__subtitle')) : heading;
    // Do not turn "bis zu" in the body into a fixed percentage in a headline.
    if (!regionalBenefit(title) || inconsistent(title,text,dates) || /nur mit|mitglied|clubkarte|registrier/i.test(text)
      || unavailablePromotion.test(text) || nonProductFreebie.test(title)
      || /\b\d{1,2}\.\s*(?:\d{1,2}\.|[A-Za-zäÄ]{3,9}\s+20\d{2})|\b20\d\d-\d\d-\d\d\b/.test(action)
      || card.find('h2,h3').length!==1 || card.find('.double-teaser-item__subtitle').length!==1) {
      held.push({reason:'verify-conditions',preview:text.slice(0,155)});continue;
    }
    const result=candidate({id:'benefit-centre-card-'+hash(JSON.stringify([url,brand,title,dates])).slice(0,16),
      url,brand,title,description:source+' in Wien. '+action,source,now,dates,proof:text,
      category:/salat|restaurant|kaffee|pizza|kuchen|speisen|menü/i.test(action)?'essen':'shopping'});
    if (result.deal) deals.push(result.deal);
    else held.push({reason:result.reason});
  }
  const unique=deals.filter(d=>deals.filter(other=>other.id===d.id).length===1);
  if (unique.length<deals.length) held.push({reason:'conflicting-cards'});
  return {deals:unique,held,details};
}

export async function verifyCentreOffer(deal,{now,fetchPage,cache}) {
  const {url,evidence}=deal;
  if ((!offerKey(url) && !regional.has(url) && !regionalDetail(url)) || evidence?.type!=='official-centre-offer' || evidence.sourceUrl!==url
      || deal.carrierProvider || !/^benefit-centre-/.test(deal.id)) return {ok:false,reason:'invalid-centre-evidence'};
  try {
    const key='centre:'+url;
    if (!cache.has(key)) cache.set(key,Promise.resolve().then(()=>fetchPage(url)));
    const page=await cache.get(key);
    if (page.finalUrl!==url) return {ok:false,reason:'centre-redirect'};
    const fresh=regional.has(url) ? parseRegionalOffers(page.html,url,now).deals.find(row=>row.id===deal.id)
      : regionalDetail(url) ? parseRegionalDetail(page.html,url,now).deal : parseWestfieldOffer(page.html,url,now).deal;
    if (!fresh || fresh.evidence.contentHash!==evidence.contentHash || fresh.evidence.branchUrl!==evidence.branchUrl ||
        ['latitude','longitude','postalCode','location','ort','coordinates'].some(k=>clean(deal[k])) ||
        clean(fresh.address)!==clean(deal.address) || fresh.evidence.catalogLocationId!==evidence.catalogLocationId ||
        ['id','brand','type','category','source','originSource','title','description','membershipRequired','validFrom','validUntil','validOn'].some(k=>clean(deal[k])!==clean(fresh[k])))
      return {ok:false,reason:'centre-offer-changed-or-inactive'};
    // This result only exists after a successful same-run fetch, including
    // store, centre and terms verification. Never trust a saved eligibility flag.
    if (matchWest(url,offerPattern)?.[2]==='scs') {
      if (deal.city!==fresh.city || deal.distance!==fresh.distance || deal.viennaEvidence?.verified===true ||
          ['postcode','zip','zipCode','addressLocality','venueAddress','streetAddress','lat','lng','lon'].some(k=>clean(deal[k])))
        return {ok:false,reason:'conflicting-scs-location'};
      return {ok:true,current:true,deal:fresh,verifiedScs:true};
    }
    return {ok:true,current:true,deal:fresh};
  } catch(error) {
    const reason=offerKey(url) && error?.code===WESTFIELD_SOURCE_REQUIRED
      ? WESTFIELD_SOURCE_REQUIRED : 'centre-source-unavailable';
    return {ok:false,reason,...sourceFailureFields(error)};
  }
}

function links(html) {
  const $=load(html);
  return offerLinks($('main a[href]').map((_,a)=>westLink($(a).attr('href'))).get());
}
// Normalize historical identities only. Network reads always require the original allowlist.
export function historicalKey(e) {
  try {
    const url=new URL(typeof e==='string'?e:e.url||e.value);
    if (!['westfield.com','www.westfield.com'].includes(url.hostname)) return '';
    return offerKey(west+url.pathname.replace(/\/$/,''));
  } catch {return '';}
}

// One paced client covers telecom, robots, directories, details and retries. The
// rotation persists links and attempt times, never pre-approved snippets or HTML.
export async function collectCentreOffers({client,previous={},live=[],moderation={},indexed=[],now=new Date(),maxDeals=80,
  observations,monitorLive=[]}) {
  const at=now.toISOString(), start=client.requests, pending=previous.deals || [], prior=previous.centreReport || {};
  const report={checkedAt:at,complete:false,pages:[],directories:{},held:[],knownLive:0,moderated:0};
  const known=new Set(live.map(historicalKey).filter(Boolean)), freshDirectories=new Set();
  const blocked=new Set([...(moderation.hiddenDeals||[]),...(moderation.blockedUrls||[])].map(historicalKey).filter(Boolean));
  const old=prior.attempts || {}, attempts=Object.fromEntries(Object.entries(old).filter(([url,time])=>regionalDetail(url)&&Date.parse(time)>+now-30*86400000).slice(-80)), deals=[], touched=new Set(), hints=[];
  const age=url=>Date.parse(old[url])||0;
  const oldest=urls=>[...urls].sort((a,b)=>age(a)-age(b));
  const eligible=d=>!known.has(offerKey(d.url)) && !live.some(l=>l.id===d.id || regionalDetail(d.url) && l.url===d.url)
    && !blocked.has(offerKey(d.url)) && !moderationReasonForDeal(d,moderation);
  function stage(d) {
    if (!eligible(d)) {report.moderated++;return;}
    if (!deals.some(other=>other.id===d.id) && deals.filter(other=>other.source===d.source).length<maxDeals) deals.push(d);
  }
  async function visit(url) {
    if (!isCentreUrl(url) || touched.has(url) || client.remaining<=0) return;
    const row={url};
    touched.add(url); report.pages.push(row);attempts[url]=at;
    try {
      const {html,finalUrl}=await client.fetchCentrePage(url);
      if (finalUrl!==url) throw Error('Centre redirect');
      if (regional.has(url)) {
        const result=parseRegionalOffers(html,url,now);
        result.deals.forEach(stage);
        for (const link of oldest(result.details).slice(0,1)) await visit(link);
        for (const held of result.held.slice(0,20)) report.held.push({url,...held});
        row.status='regional-index';row.candidates=result.deals.length;
      } else if (offerKey(url) || regionalDetail(url)) {
        const result=regionalDetail(url)?parseRegionalDetail(html,url,now):parseWestfieldOffer(html,url,now);
        if (result.deal && matchWest(url,offerPattern)?.[3]==='restaurants') {
          const center=matchWest(url,offerPattern)[2];
          const directory=report.directories[center];
          const id=matchWest(result.deal.evidence.branchUrl,storePattern)?.[5];
          if (!freshDirectories.has(center) || !directory.entries.some(entry=>matchWest(entry.url,storePattern)?.[2]===center &&
             matchWest(entry.url,storePattern)?.[5]===id &&
             clean(entry.name).toLowerCase()===clean(result.deal.brand).toLowerCase())) {
            row.status='branch-unconfirmed';report.held.push({url,reason:row.status});return;
          }
        }
        if (result.deal) {
          if (offerKey(url)) observations?.set(offerKey(url),result.deal);
          if (known.has(offerKey(url))) row.status='live-verified';
          else {stage(result.deal);row.status='verified';}
        }
        else {row.status=result.reason;report.held.push({url,...result});}
      } else {
        const found=links(html);
        hints.push(...found);row.offers=found.length;
        row.status=found.length?'linked-offers':'no-static-offer-links';
        if (url.endsWith('/restaurants')) {
          const center=matchWest(url,indexPattern)[1];
          const entries=parseWestfieldDirectory(html,url);
          if (!entries.length) throw Error('Empty directory');
          freshDirectories.add(center);
          report.directories[center]={checkedAt:at,entries}; row.status='directory';row.entries=entries.length;
        }
      }
    } catch(error) {
      row.status='unavailable';Object.assign(row,sourceFailureFields(error));
      if (error?.code===WESTFIELD_SOURCE_REQUIRED) {
        row.reason=WESTFIELD_SOURCE_REQUIRED;
        // There was no request. Do not refresh the last-attempt timestamp.
        delete attempts[url];
      }
      if (client.remaining===0 && error.message==='Carrier request limit') row.status='budget';
    }
  }
  for(const center of ['donauzentrum','scs']){
    const prev=prior.directories?.[center];
    if (prev?.entries?.length) report.directories[center]=prev;
  }
  // Give the less recently read directory the first slot on a tight day.
  const directories=[dz+'/restaurants',scs+'/restaurants'];
  // Both attempts usually carry the same run timestamp. Alternate ties.
  if(prior.pages?.[0]?.url===directories[0]) directories.reverse();
  const [first,second]=oldest(directories);
  await visit(first);
  const liveChecks=new Set(monitorLive.map(offerKey).filter(Boolean));
  const queue=offerLinks([...hints,...indexed,...seeds,...(prior.links||[]),...pending.map(d=>d.url)]).slice(0,240);
  const todo=oldest(queue.filter(url=>{
    if (known.has(offerKey(url))) {report.knownLive++;if (!liveChecks.has(offerKey(url))) return false;}
    if (blocked.has(offerKey(url))) {report.moderated++;return false;}
    return true;
  }));
  const offersFor=directory=>todo.filter(url=>matchWest(url,offerPattern)[2]===matchWest(directory,indexPattern)[1]);
  const firstOffers=offersFor(first), secondOffers=offersFor(second);
  const ordered=Array.from({length:Math.max(firstOffers.length,secondOffers.length)},(_,i)=>[firstOffers[i],secondOffers[i]]).flat().filter(Boolean);
  if (firstOffers.length) await visit(firstOffers[0]);
  await visit(second);
  for(const url of ordered.slice(0,8)) await visit(url);
  const indexes=oldest([dz+'/angebote',scs+'/angebote',dz+'/club',scs+'/club']);
  const regionalSites=oldest(regional.keys());
  await visit(indexes[0]);
  await visit(regionalSites[0]);
  const branches=center=>oldest((report.directories[center]?.entries||[]).map(d=>d.url)
    .filter(url=>matchWest(url,storePattern)?.[2]===center));
  const local=branches('donauzentrum'), nearby=branches('scs');
  if (local.length) await visit(local[0]);
  if (nearby.length) await visit(nearby[0]);
  for(const url of [...ordered.slice(8),...regionalSites.slice(1),...indexes.slice(1),...local.slice(1),...nearby.slice(1)]) {
    if (!client.remaining) break;
    await visit(url);
  }
  report.links=offerLinks([...hints,...queue]).slice(0,240);
  for (const url of [...directories,...report.links,...regionalSites,...indexes,...local,...nearby]) {
    if (!attempts[url] && Number.isFinite(Date.parse(old[url]))) attempts[url]=old[url];
  }
  report.attempts=attempts;
  // Retain a rotating candidate only until the original end, without renewing
  // its evidence. Slack and approval independently demand a current exact read.
  const triedKeys=new Set([...touched].map(offerKey).filter(Boolean));
  report.newlyVerified=deals.length;
  for (const d of pending) {
    if (d.evidence?.type==='official-centre-offer' && isCentreUrl(d.url) && !touched.has(d.url)
      && !triedKeys.has(offerKey(d.url)) && d.validUntil>=today(now) && !discoveryRejection(d)) stage(d);
  }
  report.requests=client.requests-start;report.totalRequests=client.requests;report.remaining=client.remaining;
  return {deals,report};
}
