import { locationKey, researchLocations, readResearchInputs, researchUrl } from './vienna-location-research.js';
import { merchantProfileEvidence, merchantCoverageProfile } from './vienna-merchant-discovery.js';
import { searchAddress, hasDirectoryAddress } from './vienna-search-addresses.js';
import { lookupVenueHints } from './vienna-search-catalog.js';

const day=86400000;
const object=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const realDate=date=>/^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
  && new Date(date).toISOString().slice(0,10)===date;
export const clockDay=now=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'}).format(now);
export const paths={plan:'source-state/vienna-search-plan.json',web:'source-state/vienna-search-web.json',
  checks:'source-state/vienna-search-checks.json'};
export const recent=(at,now,days=45)=>Number.isFinite(Date.parse(at)) && Date.parse(at)<=+now && +now-Date.parse(at)<days*day;
const normalize=s=>String(s||'').normalize('NFKD').toLowerCase().replace(/ß/g,'ss').replace(/\p{M}/gu,'')
  .replace(/[^a-z0-9]+/g,' ').trim();
const generic=/^(bar|wien|vienna|imbiss|cafe|pizza|eis|kebab|kebap|burger|coffee|restaurant|gasthaus|grill|gastro|buffet|sushi|backerei|food|asia|pub|the|pizzeria|hotel|bistro|snack|stand|wurstelstand|kantine|markt|club)$/;
const distinctive=name=>normalize(name).split(' ').filter(x=>!generic.test(x)).join('');
const restricted=/(^|\.)(?:herold\.at|wko\.at|google\..*|facebook\.com|tiktok\.com|instagram\.com|youtube\.com|pinterest\..*|restaurantguru\..*|falstaff\..*|mapcarta\.com|eatbu\.com|westfield\..*|opentable\..*|foodora\..*|lieferando\..*|wolt\..*|quandoo\..*|tripadvisor\..*|mapquest\.com|tiktok\.com|firmenabc\.at|firmenwissen\..*|cylex\..*|wien\.(?:gv\.at|info)|speisekarte\..*|bewertungen\..*|linktr\.ee|yelp\..*|preisjaeger\.at|wogibtswas\.at|reddit\.com|wikipedia\.org|linkedin\.com|threads\..*|xing\.com|amazon\..*|ubereats\..*|thefork\..*|facebook\..*|wordpress\.com|business\.site|x\.com|t\.co|t\.me)$/;
export function venueUrl(value,name) {
  const clean=researchUrl(value);
  if (!clean || clean!==value || /%|(?:^|\/)(?:reservier|order|buy|shop|download|wp-admin|mailto|buchung|booking|ticket|impressum\.php\?)/i.test(clean)) return '';
  const domain=new URL(clean).hostname.replace(/^www\./,'');
  const label=distinctive(name);
  if (!label || restricted.test(domain) || domain.split('.').length>4) return '';
  const company=domain.split('.').at(-2);
  const simplified=company.replace(/-/g,'');
  const variants=[label,normalize(name).replaceAll(' ',''),distinctive(name.replaceAll('&',' und ')),
    distinctive(name.toLowerCase().replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue'))];
  return variants.some(s=>s.length>=4 && (simplified.includes(s) || (simplified.length>=5 && s.includes(simplified)))) ? clean : '';
}

export function readVenueData(read) {
  const inputs=readResearchInputs(read);
  if(!Array.isArray(inputs.moderation.blockedUrls)||!Array.isArray(inputs.moderation.hiddenDeals)
    ||!Array.isArray(inputs.registry.accounts)) throw Error('Vienna moderation unavailable');
  const data={inputs, directory:read('reviews/vienna-merchant-directory.json'),
    websites:read('reviews/vienna-merchant-website-state.json'),registry:read('reviews/vienna-coverage-registry.json'),
    places:read('reviews/map-location-catalog.json'),hints:read('reviews/vienna-search-hints.json'),
    addresses:read('reviews/vienna-search-addresses.json'),phones:read('reviews/vienna-search-phones.json'),
    web:read(paths.web),checks:read(paths.checks),plan:read(paths.plan)};
  for(const bucket of [data.web,data.checks]) if(bucket?.version!==1||!object(bucket.entries))
    throw Error('Missing Vienna search history');
  return data;
}

export function validPlan(plan,now) {
  return plan?.version===1 && plan.day===clockDay(now) && recent(plan.createdAt,now,2)
    && object(plan.owners) && object(plan.history) && Object.keys(plan.owners).length>0
    && Object.entries(plan.owners).every(([k,s])=>['local','web','checks'].includes(k)&&typeof s==='string'&&/^[a-zA-Z0-9-]{8,80}$/.test(s))
    && clockDay(new Date(plan.createdAt))===plan.day && Array.isArray(plan.items) && plan.items.length<=50
    && plan.items.every(r=>r && /^(?:node|way|relation)\/[1-9]\d*$/.test(r.id) && /^[a-f0-9]{20}$/.test(r.key))
    && plan.items.every(r=>typeof r.web==='boolean' && plan.history[r.key]===plan.day)
    && plan.items.filter(r=>r.web).length<=12
    && new Set(plan.items.map(r=>r.id)).size===plan.items.length
    && new Set(plan.items.map(r=>r.key)).size===plan.items.length;
}

export function openVenues(data,now,ids) {
  const directory=ids ? {merchants:data.directory.merchants.filter(v=>ids.has(v.id))} : data.directory;
  const overlay=researchLocations(directory,data.inputs,now);
  const profiles=merchantProfileEvidence(overlay.directory,data.websites,now,overlay.allowed);
  const open=new Map();
  for (const row of directory.merchants) {
    const meta=overlay.info.get(row.id);
    const key=locationKey(row);
    const pending=meta?.source==='verified-search' && data.checks.entries[key]?.next;
    if (!meta || meta.reason || meta.conflict || (meta.website && !pending) || profiles.has(row.sourceUrl)
      || !overlay.allowed('',row) || !recent(row.observedAt,now) || row.instagramConflict
      || typeof row.name!=='string' || row.name.length>110 || !row.name.trim()) continue;
    const address=searchAddress(row,data.addresses);
    const direct=hasDirectoryAddress(row,data.addresses);
    const tel=data.phones?.locations?.[row.id];
    const phone=tel?.key===key && recent(data.phones.observedAt,now,120)?tel.digest:'';
    open.set(row.id,{row,id:row.id,key,address,direct,phone,district:meta.district,change:meta.priority,
      allowed:url=>overlay.allowed(url,row),blocked:overlay.blocked});
  }
  return open;
}

function cleanTerm(s) {
  return String(s||'').normalize('NFKC').replace(/[^\p{L}\d&.'’ -]+/gu,' ').replace(/\s+/g,' ').trim();
}
export function searchTerm(venue) {
  const {row,address,district}=venue;
  const name=cleanTerm(row.name).slice(0,68);
  if (distinctive(name).length<4 || !/[a-z]{3}/.test(distinctive(name))) return '';
  const addressTerm=cleanTerm(address).replace(/\b(?:wien|vienna)\b/gi,'').trim().slice(0,74);
  const area=addressTerm || (district ? String(1000+district*10):'');
  return area ? '("'+name+'" "'+area.replace(/\s+1\d\d0$/,'')+'" Wien)' : '';
}

function balanced(rows,n,dayId) {
  const buckets=Array.from({length:24},()=>[]);
  for(const venue of rows) buckets[venue.district||0].push(venue);
  const out=[];
  for(let i=0;out.length<Math.min(n,rows.length);i++) {
    for(let j=0;j<24 && out.length<n;j++) {
      const row=buckets[(j+dayId)%24][i];
      if(row) out.push(row);
    }
  }
  return out;
}

// District weights use the actual unresolved and usable locations, never an
// inferred address. Count follow-ups and web searches inside the local sample.
// The shared deficits also prevent every sub-list selecting the same district.
function districtAllocator(rows,ordinal) {
  const size=Array(24).fill(0),taken=Array(24).fill(0);
  for(const v of rows) size[v.district||0]++;
  return (pool,n)=>{
    const groups=Array.from({length:24},()=>[]);
    for(const v of pool) groups[v.district||0].push(v);
    const out=[];
    while(out.length<n) {
      let next=-1,score=0;
      for(let j=0;j<24;j++) {
        const d=(j+ordinal)%24;
        if(!groups[d].length) continue;
        const weight=size[d]/(1+taken[d]);
        if(weight>score) { next=d; score=weight; }
      }
      if(next<0) break;
      out.push(groups[next].shift());
      taken[next]++;
    }
    return out;
  };
}

export function reserveVenues(data,now,role,nonce) {
  const prior=data.plan,today=clockDay(now);
  if (!['web','checks','local'].includes(role) || typeof nonce!=='string' || !/^[a-zA-Z0-9-]{8,80}$/.test(nonce)) throw Error('Invalid search owner');
  if (prior?.version!==1 || !object(prior.history)
    || !realDate(prior.day) || prior.day>today) throw Error('Invalid daily ledger');
  if (prior.day===today) {
    if(!validPlan(prior,now)) throw Error('Invalid current plan');
    if(role==='local' || prior.owners?.[role]) return null;
    return {...prior,owners:{...prior.owners,[role]:nonce}};
  }
  const open=openVenues(data,now);
  const ordinal=Date.parse(today)/day;
  const history=Object.fromEntries(Object.entries(prior.history).filter(([k,v])=>/^[a-f0-9]{20}$/.test(k)
    && Date.parse(v)>Date.parse(today)-180*day && v<today));
  const rows=[...open.values()].filter(v=>!(Date.parse(data.checks.entries[v.key]?.retryAt)>+now))
    .sort((a,b)=>(history[a.key]||'').localeCompare(history[b.key]||'')||a.key.localeCompare(b.key));
  const pending=rows.filter(v=>{
    const scan=data.checks.entries[v.key], hit=data.web.entries[v.key];
    return !!(v.direct||v.phone) && ((scan?.next && recent(scan.at,now,21) && !(Date.parse(scan.retryAt)>+now))
      || (hit?.urls?.length && recent(hit.at,now,21) && !(Date.parse(scan?.at)>=Date.parse(hit.at))));
  });
  const weighted=districtAllocator(rows,ordinal);
  const follow=weighted(pending,15);
  const used=new Set(follow.map(r=>r.key));
  const fresh=rows.filter(r=>!used.has(r.key)&&!recent(data.checks.entries[r.key]?.at,now,7));
  const oldest=(v)=>data.web.entries[v.key]?.at||'';
  const quality=v=>Number(v.direct || Boolean(v.phone))*2+Number(Boolean(v.address));
  const webPool=fresh.filter(r=>searchTerm(r)&&!recent(oldest(r),now,data.web.entries[r.key]?.status==='failed'?1:30))
    .sort((a,b)=>oldest(a).localeCompare(oldest(b)) || (ordinal%3 ? quality(b)-quality(a) : 0));
  // 30 gap-weighted + up to 10 newly observed/renamed/opening + 10 rotating.
  // Reserve changes before ordinary web searches. If those changes are
  // themselves eligible to search, the same venue occupies only one place.
  const changes=balanced(fresh.filter(v=>v.change && !recent(history[v.key],now,7)),10,ordinal+6);
  const changed=new Set(changes.map(v=>v.key));
  const changeSearches=webPool.filter(v=>changed.has(v.key)).slice(0,3);
  const web=weighted(webPool.filter(v=>!changed.has(v.key)),12-changeSearches.length);
  const forWeb=new Set([...web,...changeSearches].map(v=>v.key));
  if(forWeb.size<12) for(const v of webPool) {
    if(forWeb.size===12) break;
    if(changed.has(v.key)) forWeb.add(v.key);
  }
  const ordinary=fresh.filter(v=>!changed.has(v.key)&&!forWeb.has(v.key));
  const rotating=balanced(ordinary,10,ordinal+12);
  const rotated=new Set(rotating.map(v=>v.key));
  const gap=weighted(ordinary.filter(v=>!rotated.has(v.key)),
    50-follow.length-web.length-changes.length-rotating.length);
  const selected=[...follow,...web,...changes,...gap,...rotating];
  const items=selected.map(v=>{
    const hints=lookupVenueHints(v.row,{...data,now}).slice(0,8);
    const sites=[...new Set(hints.filter(h=>h.kind==='website' || h.kind==='menu')
      .map(h=>venueUrl(h.url,v.row.name)).filter(url=>url && v.allowed(url)))].slice(0,3);
    history[v.key]=today;
    return {id:v.id,key:v.key,district:v.district,web:forWeb.has(v.key),sites,
      allocation:changed.has(v.key)?'change':rotated.has(v.key)?'rotation':'gap',
      hints:[...new Set(hints.map(h=>h.kind).filter(k=>['website','instagram','social','directory','menu'].includes(k)))],
      address:v.address?(v.direct?'directory':'suggestion'):'unknown'};
  });
  return {version:1,day:today,createdAt:now.toISOString(),owners:{[role]:nonce},history,items};
}

export function admitted(data,now,role,nonce) {
  if (!nonce || !validPlan(data.plan,now) || nonce!==data.plan.owners?.[role]) return [];
  const open=openVenues(data,now,new Set(data.plan.items.map(r=>r.id)));
  return data.plan.items.flatMap(item=>{
    const v=open.get(item.id);
    return v && v.key===item.key ? [{...v,item}] : [];
  });
}

export function venueWebGroups(venues) {
  const rows=venues.filter(v=>v.item.web && searchTerm(v)).slice(0,12);
  return Array.from({length:4},(_,i)=>rows.slice(3*i,3*i+3)).filter(g=>g.length);
}

export function venueWebLeads(venue,results,now) {
  const urls=new Set(),profiles=new Set(),directories=new Set();
  const token=distinctive(venue.row.name);
  for(const hit of results.slice(0,12)){
    const raw=hit?.url||hit?.metadata?.sourceURL;
    if(typeof raw!=='string' || !/^https:\/\//.test(raw) || token.length<4) continue;
    const text=normalize(String(hit.title||'').slice(0,200)+' '+String(hit.description||'').slice(0,600));
    const words=normalize(venue.row.name).split(' ').filter(x=>!generic.test(x));
    if(!words.length || ![words.join(' '),normalize(venue.row.name)].some(phrase=>(' '+text+' ').includes(' '+phrase+' '))
      || !/\b(?:wien|vienna|1(?:0[1-9]|1\d|2[0-3])0)\b/.test(text)) continue;
    const profile=merchantCoverageProfile(raw,'instagram','tracking');
    if(profile && venue.allowed(profile)){
      const handle=new URL(profile).pathname.split('/')[1];
      if(!venue.blocked.has(handle)) profiles.add(handle);
      continue;
    }
    const clean=researchUrl(raw);
    if (!clean || !venue.allowed(clean)) continue;
    const {hostname,origin}=new URL(clean);
    const directory=/(?:^|\.)(wko\.at|herold\.at|firmenabc\.at)$/.exec(hostname);
    // Index-only provenance. No directory downloads, copied listings or social navigation.
    if(directory) { directories.add(directory[1]); continue; }
    const site=venueUrl(clean,venue.row.name);
    if(site && venue.allowed(origin+'/')) urls.add(site);
  }
  return {at:now.toISOString(),urls:[...urls].slice(0,3),profiles:[...profiles].slice(0,3),
    directories:[...directories],status:'searched'};
}
