import {createHash} from 'node:crypto';
import {load} from 'cheerio';
import {discoveryRejection} from './deal-discovery-policy.js';

// Public information pages already identified in our local guides. An entry
// can only nominate a source. No static offer, address or expiry is imported.
export const cityPages = [
  ['culture','Wien Museum','https://www.wienmuseum.at/eintrittspreise'],
  ['culture','Belvedere','https://www.belvedere.at/besuch/belvedere-21'],
  ['events','Schubert Theater','https://schuberttheater.at/preise-gutscheine-und-abonnements/'],
  ['family','Technisches Museum Wien','https://www.technischesmuseum.at/tickets'],
  ['family','Museum der Illusionen','https://museumderillusionen.at/museum-kinder-wien/kindergeburtstag/'],
  ['leisure','Wiener Riesenrad','https://wienerriesenrad.com/'],
  ['leisure','3D PicArt Museum','https://www.3dpicart-museum.at/happy-birthday/'],
].map(([group,name,url])=>({group,name,url}));

// These are existing Power requests. Only the exact responses already seen
// for the selected Austrian endpoints are allowed. Never fetch an alias.
export const powerPages = [
  ['events','Wien Events','https://events.wien.info/de/','https://www.wien.info/de/aktuell/veranstaltungen'],
  ['culture','Museumsquartier','https://www.mqw.at/programm/','https://www.mqw.at/de/programm/events/'],
  ['supermarket','HOFER Aktionen','https://www.hofer.at/de/angebote.html','https://www.hofer.at/angebote'],
  ['supermarket','BILLA Plus','https://www.billa.at/aktionen'],
  ['supermarket','Spar','https://www.spar.at/aktionen/'],
  ['family','Tiergarten Schönbrunn','https://www.zoovienna.at/'],
  ['leisure','Schloss Schönbrunn','https://www.schoenbrunn.at/'],
  ['leisure','Therme Wien','https://www.thermewien.at/','https://thermewien.at/'],
].map(([group,name,url,canonical])=>({group,name,url,canonical}));

const categories={culture:'kultur',events:'veranstaltungen',family:'freizeit',leisure:'freizeit',supermarket:'supermarkt'};
const localDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'});
const digest=text=>createHash('sha256').update(text).digest('hex');
const clean=text=>text.normalize('NFC').replace(/\s+/gu,' ').trim();
const cards='article,.event-card,.event-item,.offer,.offer-card,.promotion,.promotion-card,.aktion,.product-card,[itemtype$="/Event"]';
const hidden='script,style,noscript,svg,dialog,details:not([open]),[hidden],[inert],[aria-hidden=true i],.hidden,.d-none,.sr-only,.visually-hidden,.expired,.inactive,.sold-out,.disabled,[aria-disabled=true i],[data-status=expired i],[data-status=inactive i],[data-status=sold-out i]';
const invisible=/(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\s|;|!|$)|font-size\s*:\s*0(?:px|em|rem|;|$))/i;
const exclude=/\b(?:ausverkauft|ausgenommen|ausnahme|anmeldung|reservierung|abgesagt|verschoben|abgelaufen|abgeschlossen|beendet|entfällt|entfaellt|eingestellt|nicht|kein\w*|außer|ausser|nur online|online|webshop|versand|lieferung|registrier\w*|anmeld\w*|gewinn\w*|verlosung|happy[ -]?hour|bis zu|solange|mitglied\w*|kundenkarte|club\w*|newsletter|gutschein\w*|coupon\w*|teilnehmend\w*|stattfindet nur|mitgliedschaft|aktion beendet|archiv|ausgeschlossen|verschoben|ab einem|bei kauf|sold out|ausgebucht|vergriffen|storniert|gratisversand|salzburg|linz|graz|kärnten|niederösterreich|oberösterreich|innsbruck|klagenfurt|vösendorf|scs|wiener neustadt|baden bei wien|schwechat|klosterneuburg|mödling|tulln|burgenland|steiermark|tirol|vorarlberg)\b|[*†‡¹²³…]|\b(?!1(?:0[1-9]|1\d|2[0-3])0\b)\d{4}\s+[A-ZÄÖÜ][a-zäöüß]/iu;
const city=/\b(?:in|für|Ort\s*:|1(?:0[1-9]|1\d|2[0-3])0)\s+(?:Wien|Vienna)\b/i;
const date=String.raw`\d{1,2}\.\s*\d{1,2}\.\s*20\d\d`;
const windowPattern=new RegExp(String.raw`(?:\b(?:vom|von)\s+)?(?:((?:${date}))\s*(?:bis|[–—-])\s*|(bis|am)\s+|^)\s*(${date})(?![\d.]+\d)`,'ig');
const admission=/\b(?:eintritt(?:\s+ist|\s*[:–-])?\s+(?:frei|kostenlos|gratis)|(?:freier|kostenloser|gratis)\s+eintritt|(?:familien?\w*|kinder\w*|workshop|führung|ausstellung|konzert|lesung|museum|eintrittskarte|theater|fahrt)\s+(?:gratis|kostenlos)|(?:gratis|kostenlose[rnms]?)\s+(?:führung|veranstaltung|konzert|lesung|workshop|familienführung|fahrt|kinderprogramm))\b/i;
const groceries=/(?<!\p{L})(?:brot|gebäck|milch|obst|gemüse|äpfel|bananen|butter|kaffee|tee|käse|reis|nudeln|pasta|pizza|eier|joghurt|müsli|schokolade|backwaren|erdbeeren|kartoffeln|erdäpfel|orangen|semmeln|wasser)(?!\p{L})/iu;
const benefit=/(?:^|\s)[−–-]?[1-9]\d?\s*%\s+(?:rabatt\s+)?auf\s+\p{L}|\b1\s*\+\s*1\s+gratis\b/iu;

function iso(value) {
  const [d,m,y]=value.split('.').map(Number);
  const stamp=new Date(Date.UTC(y,m-1,d));
  if(stamp.getUTCDate()!==d || stamp.getUTCMonth()!==m-1) return '';
  return stamp.toISOString().slice(0,10);
}

function period(text,now) {
  const occurrences=[...text.matchAll(new RegExp(date,'g'))];
  const windows=[...text.matchAll(windowPattern)];
  if(windows.length!==1 || occurrences.length!==(windows[0][1]?2:1)) return;
  const [,start,unit,end]=windows[0], today=localDay.format(now);
  const until=iso(end),from=start?iso(start):unit?.toLowerCase()==='am'?until:'';
  if(!until || start&&!from || until<today || from>until || from&&from>today || /^\d/.test(windows[0][0])&&!start) return;
  return {validUntil:until,...(from?{validFrom:from}:{})};
}

function candidate(source,url,title,text,now) {
  if(typeof title!=='string'||typeof text!=='string'||title.length<5||title.length>100||text.length>430
    || clean(text)!==text || !text.startsWith(title+' ') || !city.test(text)) return;
  const scrubbed=text.replace(new RegExp(date,'g'),'');
  if(exclude.test(scrubbed) || /[<>\p{Cf}]/u.test(text)) return;
  const dates=period(text,now);
  if(!dates || /\b\d{1,2}\.\s*\d{1,2}\./.test(scrubbed) || /\d{4}-\d{2}-\d{2}/.test(text)) return;
  const money=benefit.test(text);
  if(source.group==='supermarket' ? !groceries.test(text)||!money
    : !admission.test(text)&&!(money&&/\b(?:eintritt|tickets?|karten|führungen|fahrten)\b/i.test(text))) return;
  if((text.match(/%/g)||[]).length>1 || money&&admission.test(text)) return;
  const contentHash=digest(JSON.stringify([source.group,source.name,url,text]));
  const checkedAt=now.toISOString();
  const deal={
    id:'vienna-official-'+contentHash.slice(0,20),url,brand:source.name,title,description:text,
    category:categories[source.group],type:money?'rabatt':'gratis',source:source.name,
    originSource:'vienna-official-'+source.group,city:'Wien',distance:'Wien',
    ...dates,expires:dates.validUntil,qualityScore:65,priority:2,needsReview:true,reviewRequired:true,
    discoveredAt:checkedAt,lastCheckedAt:checkedAt,
    evidence:{source:'official-venue-page',extractionMethod:'vienna-official-card',sourceUrl:url,checkedAt,
      contentHash,textSample:text,locationScope:'offer-text',locationEvidenceUrl:url}
  };
  if(!discoveryRejection(deal)) return deal;
}

export function officialCards(html,source,url,now) {
  if(![...powerPages,...cityPages].includes(source) || typeof html!=='string' || !url
    || /<meta\b[^>]*\b(?:nofollow|none)\b/i.test(html)
    || !(now instanceof Date) || !Number.isFinite(+now) || (url!==source.url && url!==source.canonical)) return [];
  const $=load(html), unique=new Map();
  $('template').remove();
  for(const el of $(cards).toArray().slice(0,250)) {
    const card=$(el);
    if(card.parents(cards).length || card.find(cards).length || card.closest(hidden).length || card.find(hidden).length
      || card.parents().addBack().add(card.find('[style]')).toArray().some(n=>invisible.test($(n).attr('style')||''))) continue;
    const h=card.find('h1,h2,h3,h4,h5,h6,.offer-title,.product-title,.event-title');
    if(h.length!==1) continue;
    const copy=card.clone();
    copy.find('br,p,li,div,h1,h2,h3,h4,h5,h6,time,.offer-title,.product-title,.event-title').before(' ').after(' ');
    const deal=candidate(source,url,clean(h.text()),clean(copy.text()),now);
    if(deal) unique.set(deal.id,deal);
    if(unique.size>=10) break;
  }
  return [...unique.values()];
}

// A stored lead can never supply an approval, address or other dynamic field.
// Rebuild the exact original from its single, dated card on each handover.
export function currentCityCards(source,row,now) {
  if(!cityPages.includes(source) || row?.status!=='ok' || row.httpStatus!==200 || row.policyVersion!==2
    || !row.checkedAt || row.checkedAt!==row.lastSuccessfulAt || row.cityPage!==source.url || row.retryAt || row.failureKind || row.blocked
    || !Array.isArray(row.cityCards) || row.cityCards.length>10 || !Array.isArray(row.homepageDeals) || row.homepageDeals.length) return [];
  const at=new Date(row.checkedAt);
  if(!(at<=now && now-at<86400000)) return [];
  return row.cityCards.flatMap(d=>{
    const verified=candidate(source,source.url,d?.title,d?.evidence?.textSample,at);
    return verified && verified.validUntil>=localDay.format(now) && JSON.stringify(verified)===JSON.stringify(d)?[verified]:[];
  });
}

// Count category pages separately from the directory of gastronomic branches.
// Previous Power reports predate the card parser. Require its explicit marker.
export function officialInventory(daily,power,now) {
  const withinDay=stamp=>Date.parse(stamp)<=+now && +now-Date.parse(stamp)<86400000;
  const groups={};
  for(const s of [...cityPages,...powerPages]) {
    const group=groups[s.group]??={extraPages:0,existingPowerPages:0,parsedLast24h:0,candidates:0};
    if(cityPages.includes(s)) {
      group.extraPages++;
      const r=daily.websites?.[s.url];
      if(r?.cityPage===s.url && r.status==='ok' && withinDay(r.checkedAt)) {
        group.parsedLast24h++;
        group.candidates+=currentCityCards(s,r,now).length;
      }
    } else {
      group.existingPowerPages++;
      const r=power.sources?.find(item=>item.url===s.url && item.source===s.name && item.cityGroup===s.group);
      if(r?.status==='ok' && withinDay(power.finishedAt)) {
        group.parsedLast24h++;
        if(Number.isSafeInteger(r.deals) && r.deals>=0) group.candidates+=r.deals;
      }
    }
  }
  return groups;
}
