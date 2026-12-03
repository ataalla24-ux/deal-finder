import {load} from 'cheerio';
import {createHash} from 'node:crypto';
import {coverageCategory,coverageDistrict,merchantUrl,rotation} from './catalog.mjs';
import {screen,sourceDates,viennaDay} from '../vienna-official-deals-v2/offers.mjs';

const clean=s=>String(s??'').replace(/\s+/gu,' ').trim();
const nodeText=selection=>{
 const chunks=[];
 const walk=n=>{if(n.type==='text')chunks.push(n.data);else for(const c of n.children||[])walk(c);};
 for(const n of selection.toArray())walk(n);
 return clean(chunks.join(' '));
};
const fold=s=>clean(s).normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'');
const food=/\b(?:kaffee|coffee|espresso|croissants?|pizza|burger|hot\s*dog|wurst|doner|kebap|kebab|schnitzel|suppe|sushi|maki|ramen|speisen?|gerichte?|meal|jause|snacks?|fruhstuck|lunch|brunch|bowls?|punsch|eis|kuchen|dessert|menu|backwaren|geb[a-z]+|palatschinken|nudeln|pasta|limonade|cola|saft|ayran|sandwich|wrap)\b/i;
const explicitOffer=/\b(?:aktion(?:spreis|sangebot)?|angebot|sonderpreis|probierpreis|rabatt|gutschein|nur heute|opening special|deal|eroffnungs(?:aktion|angebot))\b/i;
const invitation=/\b(?:gewinnspiel|gewinne|verlosung|raffle|giveaway|mit etwas gluck)\b/i;
const weakFree=/\b(?:gratis|kostenlos)\s+(?:versand|lieferung|anmelden|registrieren|eintritt|park\w*|wlan|wifi|herunterladen|stornier\w*)\b/i;
const shop=/\b(?:stiefel|jacke|gartengerat|mode|zeitschrift|spielzeug|schmuck|mobel|sessel|handy|fahrrad)\b/i;
const alcohol=/\b(?:wein(?:verkostung)?|beer|bier|vodka|gin|spritzer|cocktails?|prosecco|champagner|sekt|gluhwein|punsch mit rum)\b/i;
const neutralFood=/\b(?:speisen?|alkoholfrei|burger|pizza|schnitzel|kaffee|kuchen|nudeln|suppe)\b/i;
const offerPath=/(?:^|[\/_-])(?:aktionen?|angebote?|specials?|promotions?|gutscheine?|neuigkeiten|news|mittagstisch|wochenkarte|eroffnung|eröffnung|aktuelles|events?)(?:[\/_-]|$)/i;
const digest=s=>createHash('sha256').update(s).digest('hex');

function benefit(text){
 const plain=fold(text);
 if(invitation.test(plain)||weakFree.test(plain)||!food.test(plain)||shop.test(plain)||alcohol.test(plain)&&!neutralFood.test(plain))return null;
 if(/\b1\s*\+\s*1\b|\b2\s*(?:fur|zum preis von)\s*1\b/.test(plain))return {kind:'1+1',value:1};
 if(/\b(?:gratis|kostenlos|geschenkt)\b/.test(plain))return {kind:'free',value:0};
 const pct=plain.match(/\b([1-9]\d)\s*(?:%|prozent)\s*(?:rabatt|gunstiger|auf|ersparnis)/i);
 if (pct&&+pct[1]>=15) return {kind:'percent',value:+pct[1]};
 const price=plain.match(/\b(?:um|fur|nur|zum aktionspreis von)\s*(?:€\s*)?(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:€|euro\b)/i)
   ||plain.match(/\b(?:um|fur|nur)\s*€\s*(\d{1,2})(?:\s*,-|\s|$)/i);
 if(price&&explicitOffer.test(plain)&&Number(price[1].replace(',','.'))<=10)
   return {kind:'price-eur',value:Number(price[1].replace(',','.'))};
 return null;
}
function campaignTime(value){
 const t=fold(value), dates=sourceDates(value);
 const fromTo=/\b(?:vom|von|ab)\s+\d{1,2}\..{0,85}\bbis\b/.test(t);
 if(dates.length===2 && fromTo && dates[0]<=dates[1])return {validFrom:dates[0],validUntil:dates[1],datesVerified:true};
 if(dates.length===1 && /\b(?:gultig\s+)?bis(?:\s+einschliesslich)?\s+\d{1,2}\./.test(t))return {validFrom:'',validUntil:dates[0],datesVerified:true};
 if(dates.length===1 && /\b(?:nur\s+am|eroffnungstag\s+am|nur\s+an\s+diesem)\b/.test(t))return {validFrom:dates[0],validUntil:dates[0],datesVerified:true};
 return {validFrom:'',validUntil:'',datesVerified:false};
}
function located(fullText,address){
 const wanted=fold(address).replace(/[,/]/g,' ');
 const city=wanted.match(/\b(1\d{3})\s+wien\b/);
 if(!city||!new RegExp(`\\b${city[1]}\\s+wien\\b`,'i').test(fold(fullText)))return false;
 const street=clean(wanted.slice(0,city.index));
 if(street.length<7 || !/\d/.test(street))return false;
 return fold(fullText).replace(/[,/]/g,' ').replace(/\s+/g,' ').includes(street);
}
function row({source,url,brand,address,merchantRef,title,conditions,dateText,b,at}){
 return {source,url,brand,address,merchantRef,title:title.slice(0,170),conditions:conditions.slice(0,680),dateText:dateText.slice(0,500),
  ...campaignTime(dateText),benefit:b,checkedAt:at.toISOString(),evidenceHash:digest([url,title,conditions,address,dateText].join('\0'))};
}
export function readWebMerchant(html,target,url,at){
 const $=load(html);$('script,style,noscript,template').remove();
 const area=$('main').length?$('main'):$('body');
 const page=nodeText($('body')).slice(0,70_000);
 const applicable=target.addresses.filter(a=>located(page,a));
 const address=applicable.length===1?applicable[0]:'';
 const found=[];
 area.find('h1,h2,h3,h4,p,li').slice(0,400).each((_,e)=>{
   const headline=nodeText($(e));
   if(headline.length<12||headline.length>220) return;
   const text=nodeText($(e).parent());
   const local=text.length<=750?text:headline;
   const b=benefit(local);
   if(!b||!benefit(headline)&&!explicitOffer.test(fold(headline)))return;
   const window=campaignTime(local);
   const recurrent=/\b(?:jeden|jeder|taglich|bis auf widerruf)\b/.test(fold(local));
   if(!window.datesVerified&&!recurrent){
     if(found.length<6)found.push({hold:'offer-period-not-verified',title:headline});
     return;
   }
   if(!address){if(found.length<6)found.push({hold:'vienna-branch-not-confirmed',title:headline});return;}
   if(target.ambiguousBusiness){if(found.length<6)found.push({hold:'merchant-attribution-ambiguous',title:headline});return;}
   if(found.length<6)found.push({...row({source:'Händlerwebsite V2',url,brand:target.brand,address,merchantRef:target.merchantRef,
    title:headline,conditions:local,dateText:local,b,at}),
    coverage:{district:coverageDistrict(address.match(/\b(1\d{3})\s+Wien\b/i)?.[1]),category:coverageCategory(target.category||target.kind)}});
 });
 const next=[];
 $('body a[href]').slice(0,600).each((_,a)=>{
   if($(a).closest('footer').length)return;
   try{
    const x=merchantUrl(new URL($(a).attr('href'),url).href);
    if(!x||x===url||new URL(x).origin!==new URL(url).origin||!offerPath.test(new URL(x).pathname))return;
    if(!next.includes(x)&&next.length<5)next.push(x);
   }catch{}
 });
 return {row:found.find(x=>!x.hold)||null,held:found.find(x=>x.hold)||null,next};
}
export function instagramPostKey(value){
 try{const u=new URL(value);if(!/^https:$/.test(u.protocol)||! /^(?:www\.)?instagram\.com$/i.test(u.hostname)||u.username||u.password||u.port)return '';
  return /^\/(?:p|reels?|tv)\/([A-Za-z0-9_-]{5,32})\/?$/.exec(u.pathname)?.[1]||'';}catch{return '';}
}
export function reviewInstagram(roster,snapshot,{known=[],at=new Date(),limit=60}={}){
 const chosen=[...rotation(roster.filter(x=>x.verified),viennaDay(at),limit)];
 chosen.push(...rotation(roster.filter(x=>!x.verified),viennaDay(at),Math.max(0,limit-chosen.length)));
 const eligible=new Map(chosen.map(x=>[x.key,x]));
 const knownPost=new Set(known.map(x=>instagramPostKey(x.url)).filter(Boolean));
 const rows=[], held=[], counted=new Set(), seenPost=new Set();let duplicates=0, usableCachedPosts=0;
 for(const p of snapshot?.posts||[]){
   const source=eligible.get(String(p.ownerUsername||'').toLowerCase());
   const id=instagramPostKey(p.url);
   if(!source || !id || seenPost.has(id) || p.graphAccepted!==true || p.isRepost || p.graphRejection || p.blockingReason
      || p.sourceAccountType!=='merchant')continue;
   const age=+at-Date.parse(p.sourcePublishedAt), verifyAge=+at-Date.parse(p.verifiedAt);
   if(!Number.isFinite(age)||age<0||age>7*864e5||!Number.isFinite(verifyAge)||verifyAge<0||verifyAge>3*864e5)continue;
   counted.add(source.key);seenPost.add(id);usableCachedPosts++;
   if(knownPost.has(id)){duplicates++;continue;}
   const excerpt=clean(p.caption);
   const b=benefit(excerpt);
   if(!b)continue;
   const time=campaignTime(excerpt);
   if(time.validUntil && time.validUntil<viennaDay(at))continue;
   const match=source.addresses.filter(a=>located(excerpt,a));
   const postal=excerpt.match(/\b1\d{3}\s+Wien\b/i)?.[0];
   const place=match.length===1?match[0]:postal||'';
   if(!source.verified||!place||!time.datesVerified){
     held.push({url:`https://www.instagram.com/p/${id}/`,reason:!source.verified?'account-not-yet-verified':!place?'vienna-branch-not-explicit':'offer-period-not-verified'});
     continue;
   }
   rows.push(row({source:'Instagram · vorhandener Graph-Beleg',url:`https://www.instagram.com/p/${id}/`,
    brand:source.brand,address:place,title:excerpt.slice(0,150),conditions:excerpt,dateText:excerpt,b,at}));
 }
 return {rows,held,duplicates,accountsInRoster:roster.length,accountsSelected:chosen.length,verifiedAccountsSelected:chosen.filter(x=>x.verified).length,
   accountsWithUsableCachedPosts:counted.size,usableCachedPosts,newInstagramApiRequests:0,sourceSnapshotAt:snapshot?.generatedAt||null};
}
export function reviewResults(rows,known,at){
 return screen(rows,known,at);
}
