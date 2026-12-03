import {createHash} from 'node:crypto';

const trim=s=>String(s??'').replace(/\s+/gu,' ').trim();
const viennaPostcode=p=>/^1[0-9][0-9]0$/.test(String(p||''));
const hostRx=/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/i;
const blockedHosts=/(?:^|\.)(?:vorteilsclub\.wien\.at|freefinder\.at|www\.instagram\.com|instagram\.com|facebook\.com|tiktok\.com|lieferando\.at|foodora\.at|wolt\.com|presseportal\.de|linktr\.ee|tripadvisor\.at|google\.com|google\.at|openstreetmap\.org|maps\.app\.goo\.gl)$/i;
const forbiddenPath=/\b(?:login|register|account|cart|checkout|payment|korb|warenkorb|reservier\w*|booking|auth|subscription)\b/i;

export function merchantUrl(v) {
  try {
    const u=new URL(String(v||'').trim());
    if(u.protocol!=='https:'||u.port||u.username||u.password||!hostRx.test(u.hostname)
      || blockedHosts.test(u.hostname) || u.search || u.pathname.length>220 ||
      !/^\/[A-Za-z0-9_\-/%.~]*$/.test(u.pathname) || /%(?:2f|5c|00|2e)/i.test(u.pathname) ||
      forbiddenPath.test(decodeURIComponent(u.pathname)) || /\.(?:pdf|zip|jpg|gif|png|mp4|svg|json|xml)$/i.test(u.pathname))return '';
    u.hash='';
    return u.href;
  }catch{return '';}
}
export function catalog(directory) {
  const groups=new Map();
  for(const item of directory?.merchants||[]){
    const url=merchantUrl(item.website), address=trim(item.address), brand=trim(item.name);
    if(!url||!brand||!viennaPostcode(item.postcode)||!address||!/\b1\d{3}\s+Wien\b/i.test(address)) continue;
    const site=new URL(url), key=site.hostname.replace(/^www\./,'');
    if(!groups.has(key))groups.set(key,{key,locations:new Map(),links:new Map()});
    const group=groups.get(key);
    group.locations.set(address.toLowerCase(),address);
    group.links.set(url,{url,brand,address,merchantRef:trim(item.sourceUrl),kind:trim(item.kind),postalCode:item.postcode});
  }
  return [...groups.values()].map(g=>({
    ...[...g.links.values()].sort((a,b)=>a.url.length-b.url.length||a.url.localeCompare(b.url))[0],
    key:g.key,addresses:[...g.locations.values()],
  }));
}
const digest=s=>createHash('sha256').update(s).digest('hex');
export function rotation(rows, day, take) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))throw Error('invalid day');
  const dayIndex=Math.floor(Date.parse(day)/86400000);
  const items=[...rows].sort((a,b)=>digest(a.key).localeCompare(digest(b.key)));
  const start=(dayIndex*take)%Math.max(1,items.length);
  return [...items.slice(start),...items.slice(0,start)].slice(0,take);
}

export const instagramHandle=s=>{
 let x=trim(s);
 try{const u=new URL(x); if(!/^(?:www\.)?instagram\.com$/i.test(u.hostname)||!/^[\w.]+\/?$/.test(u.pathname.slice(1)))return '';x=u.pathname.split('/')[1];}catch{}
 x=x.toLowerCase().replace(/^@/,'');
 return /^[a-z0-9_.]{2,30}$/.test(x)?x:'';
};
export function buildInstagramRoster(directory,registry,limit=250) {
  const rows=new Map();
  for(const d of directory?.merchants||[]){
    const key=instagramHandle(d.instagram), address=trim(d.address);
    if(!key||!viennaPostcode(d.postcode)||!/\b1\d{3}\s+Wien\b/i.test(address))continue;
    if(!rows.has(key))rows.set(key,{key,brand:trim(d.name),addresses:[],verified:false});
    if(!rows.get(key).addresses.includes(address))rows.get(key).addresses.push(address);
  }
  for(const a of registry?.accounts||[]){
    const key=instagramHandle(a.username); if(!key)continue;
    if(a.blockedByModeration===true){rows.delete(key);continue;}
    if(a.accountType!=='merchant'||a.viennaVerified!==true)continue;
    if(!rows.has(key))rows.set(key,{key,brand:key,addresses:[],verified:true});
    else rows.get(key).verified=true;
  }
  return [...rows.values()].sort((a,b)=>Number(b.verified)-Number(a.verified)||a.key.localeCompare(b.key)).slice(0,limit);
}
