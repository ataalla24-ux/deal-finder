import { locationKey, researchLocations, readResearchInputs, researchUrl } from './vienna-location-research.js';
import { merchantProfileEvidence, merchantCoverageProfile } from './vienna-merchant-discovery.js';
import { searchAddress, hasDirectoryAddress } from './vienna-search-addresses.js';
import { lookupVenueHints } from './vienna-search-catalog.js';
import { districtDealCounts } from './vienna-district-deals.js';
import { districtSupply } from './vienna-district-rotation.js';
import { isVorteilsclubDeal } from './deal-discovery-policy.js';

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
  // Optional ranking inputs only. A missing feed is not evidence that any
  // particular district is underserved. Keep mandatory checks above strict.
  try {
    const feed=read('docs/deals.json',null), map=read('docs/deal-map-locations.json',null);
    if(Array.isArray(feed?.deals) && Array.isArray(map?.locations)) {
      data.feed=feed;
      data.map=map;
    }
  } catch { /* The reservation CLI's file reader throws on missing files. */ }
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
    if (isVorteilsclubDeal(row.name) || isVorteilsclubDeal(row.website) || !meta || meta.reason || meta.conflict || (meta.website && !pending) || profiles.has(row.sourceUrl)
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
  if (isVorteilsclubDeal(row.name) || isVorteilsclubDeal(row.website)) return '';
  const name=cleanTerm(row.name).slice(0,68);
  if (distinctive(name).length<4 || !/[a-z]{3}/.test(distinctive(name))) return '';
  const addressTerm=cleanTerm(address).replace(/\b(?:wien|vienna)\b/gi,'').trim().slice(0,74);
  const area=addressTerm || (district ? String(1000+district*10):'');
  return area ? '("'+name+'" "'+area.replace(/\s+1\d\d0$/,'')+'" Wien)' : '';
}

function balanced(rows,n,dayId,prefer=new Set()) {
  const buckets=Array.from({length:24},()=>[]);
  for(const venue of rows) buckets[venue.district||0].push(venue);
  const order=Array.from({length:24},(_,j)=>(j+dayId)%24)
    .sort((a,b)=>Number(prefer.has(b))-Number(prefer.has(a)));
  const out=[];
  for(let i=0;out.length<Math.min(n,rows.length);i++) {
    for(const d of order) {
      if(out.length>=n) break;
      const row=buckets[d][i];
      if(row) out.push(row);
    }
  }
  return out;
}

// A district's first place comes before repeats. Low deal supply then matters
// more than a large directory. Unknown addresses never count as a 24th district.
function districtPicks(pool,n,ordinal,counts,{previous=[],prefer=new Set(),web=false}={}) {
  const groups=Array.from({length:24},()=>[]),taken=Array(24).fill(0);
  for(const v of pool) groups[v.district].push(v);
  for(const v of previous) taken[v.district]++;
  const average=counts.slice(1).reduce((a,b)=>a+b,0)/23;
  const weights=groups.map((g,d)=>(web?1:Math.sqrt(g.length))/(1+(d?counts[d]:average)));
  const out=[];
  while(out.length<n) {
    let next=-1,bestPriority=-1,score=0;
    for(let j=0;j<24;j++) {
      const d=(j+ordinal)%24;
      if(!groups[d].length) continue;
      const priority=Number(d>0 && !taken[d] && (web || prefer.has(d)));
      const weight=weights[d]/(1+taken[d]);
      if(priority>bestPriority || (priority===bestPriority && weight>score)) {
        next=d; bestPriority=priority; score=weight;
      }
    }
    if(next<0) break;
    out.push(groups[next].shift());
    taken[next]++;
  }
  return out;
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
  const counts=data.feed && data.map ? districtSupply(districtDealCounts(data.feed,data.map,now)) : Array(24).fill(0);
  const available=rows.filter(v=>!recent(data.checks.entries[v.key]?.at,now,7));
  const freshDistricts=new Set(available.map(v=>v.district));
  const onlyPending=new Set(pending.map(v=>v.district).filter(d=>d && !freshDistricts.has(d)));
  const follow=districtPicks(pending,15,ordinal,counts,{prefer:onlyPending});
  const used=new Set(follow.map(r=>r.key));
  const fresh=available.filter(r=>!used.has(r.key));
  const oldest=(v)=>data.web.entries[v.key]?.at||'';
  const quality=v=>Number(v.direct || Boolean(v.phone))*2+Number(Boolean(v.address));
  const webPool=fresh.filter(r=>searchTerm(r)&&!recent(oldest(r),now,data.web.entries[r.key]?.status==='failed'?1:30))
    .sort((a,b)=>oldest(a).localeCompare(oldest(b)) || (ordinal%3 ? quality(b)-quality(a) : 0));
  // Twelve web leads are a subset of the local 50. Keep changes eligible
  // for both uses, but only count the venue once.
  const candidates=balanced(fresh.filter(v=>v.change && !recent(history[v.key],now,7)),10,ordinal+6);
  const candidateKeys=new Set(candidates.map(v=>v.key));
  const regularWeb=webPool.filter(v=>!candidateKeys.has(v.key));
  // Normally three searches for changes. Fill otherwise unused places from
  // the same weighted pool if fewer than nine regular venues can be searched.
  const changeSearches=districtPicks(webPool.filter(v=>candidateKeys.has(v.key)),
    Math.max(3,12-regularWeb.length),ordinal,counts,{web:true});
  const web=districtPicks(regularWeb,12-changeSearches.length,ordinal,counts,{web:true,previous:changeSearches});
  const forWeb=new Set([...web,...changeSearches].map(v=>v.key));
  // Even with all 15 follow-ups and 12 web places occupied, 23 slots remain.
  // A repeated change may use a slot only if all missing districts still fit.
  const fixed=[...follow,...web,...candidates.filter(v=>forWeb.has(v.key))];
  const missing=new Set(freshDistricts);
  missing.delete(0);
  for(const v of fixed) missing.delete(v.district);
  const changes=candidates.filter(v=>{
    if(forWeb.has(v.key)) return true;
    if(!missing.has(v.district) && fixed.length+missing.size>=50) return false;
    fixed.push(v);
    missing.delete(v.district);
    return true;
  });
  const changed=new Set(changes.map(v=>v.key));
  const ordinary=fresh.filter(v=>!changed.has(v.key)&&!forWeb.has(v.key));
  const rotating=balanced(ordinary,10,ordinal+12,missing);
  const rotated=new Set(rotating.map(v=>v.key));
  const gap=districtPicks(ordinary.filter(v=>!rotated.has(v.key)),50-fixed.length-rotating.length,
    ordinal,counts,{previous:[...fixed,...rotating],prefer:missing});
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
    if (isVorteilsclubDeal({url:raw,title:hit.title,description:hit.description})) continue;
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
