import {createHash} from 'node:crypto';

const trim=s=>String(s??'').replace(/\s+/gu,' ').trim();
export const districtCodes=Array.from({length:23},(_,index)=>String(1010+10*index));
export const coverageDistrict=postcode=>districtCodes.includes(trim(postcode))?trim(postcode):'unknown';
export const coverageCategory=kind=>trim(kind)||'unknown';
const validViennaAddress=(address,postcode)=>{
  const district=coverageDistrict(postcode);
  return district!=='unknown'&&address.match(/\b(1\d{3})\s+Wien\b/i)?.[1]===district;
};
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
    if(!url||!brand||!validViennaAddress(address,item.postcode))continue;
    const site=new URL(url), key=site.hostname.replace(/^www\./,'');
    if(!groups.has(key))groups.set(key,{key,locations:new Map(),links:new Map(),districts:new Set(),categories:new Set(),businesses:new Set()});
    const group=groups.get(key);
    group.locations.set(address.toLowerCase(),address);
    group.links.set(url,{url,brand,address,merchantRef:trim(item.sourceUrl),kind:trim(item.kind),postalCode:item.postcode});
    group.districts.add(coverageDistrict(item.postcode));
    group.categories.add(coverageCategory(item.kind));
    group.businesses.add(brand.toLowerCase());
  }
  return [...groups.values()].map(g=>({
    ...[...g.links.values()].sort((a,b)=>a.url.length-b.url.length||a.url.localeCompare(b.url))[0],
    key:g.key,addresses:[...g.locations.values()],
    district:g.districts.size===1?[...g.districts][0]:'multi-district',
    category:g.categories.size===1?[...g.categories][0]:'multi-category',
    ambiguousBusiness:g.businesses.size>1,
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

// Rotate districts first and categories within each district. The oldest
// successful domain read wins within its group, with a rotating daily tie-break.
export function coverageRotation(rows,day,take,visits={}) {
  if(!take||!rows.length)return [];
  const date=value=>Date.parse(value)||0;
  const districts=new Map();
  for(const row of rows){
    if(!districts.has(row.district))districts.set(row.district,new Map());
    const categories=districts.get(row.district);
    if(!categories.has(row.category))categories.set(row.category,[]);
    categories.get(row.category).push(row);
  }
  const dailyOrder=key=>digest(day+'\0'+key);
  const age=(key,items)=>({
    order:dailyOrder(key),
    lastRead:Math.max(...items.map(item=>date(visits[item.key]?.lastSuccessfulAt))),
    lastAttempt:Math.max(...items.map(item=>date(visits[item.key]?.lastAttemptAt))),
  });
  const compare=(a,b)=>a.lastRead-b.lastRead||a.lastAttempt-b.lastAttempt||a.order.localeCompare(b.order);
  const queue=[...districts].map(([district,categories])=>({
    ...age(district,[...categories.values()].flat()),
    groups:[...categories].map(([category,items])=>({
      ...age(district+'/'+category,items),
      items:items.map(item=>({item,...age(item.key,[item])})).sort(compare).map(row=>row.item),
    })).sort(compare).map(row=>row.items),
  })).sort(compare).map(row=>row.groups);
  const selected=[];
  while(queue.length&&selected.length<take){
    const categories=queue.shift(),group=categories.shift();
    selected.push(group.shift());
    if(group.length)categories.push(group);
    if(categories.length)queue.push(categories);
  }
  return selected;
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
    if(!key||!validViennaAddress(address,d.postcode))continue;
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
