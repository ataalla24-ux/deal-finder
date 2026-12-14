import { admitted, paths, readVenueData, recent, venueUrl, clockDay } from './vienna-search-plan.js';
import { canInspectVenuePdf, inspectVenuePage } from './vienna-search-identity.js';
import { siteHost } from './centre-merchant-pages.js';
import { merchantCoverageProfile } from './vienna-merchant-discovery.js';
import { merchantFailureRecovery } from './merchant-source-recovery.js';

const pdf=url=>/\.pdf$/i.test(url);
function contactUrl(url,home,name) {
  if(typeof url!=='string') return false;
  const normal=pdf(url)?url.slice(0,-4):url;
  return !!venueUrl(normal,name) && new URL(url).origin===new URL(home).origin
    && (!pdf(url) || canInspectVenuePdf());
}
export function lookupChecks({read,owner,directory,now,rules,used,limit,managed}) {
  if (!owner || limit<1) return [];
  const data=readVenueData(read);
  data.directory=directory;
  const venues=admitted(data,now,'checks',owner);
  const checks=[];
  for(const v of venues) {
    if(checks.length>=Math.min(20,limit)) break;
    const prev=data.checks.entries[v.key],hit=data.web.entries[v.key];
    if(Date.parse(prev?.retryAt)>+now || (!v.direct&&!v.phone)
      || (prev?.at && (!Number.isFinite(Date.parse(prev.at)) || clockDay(new Date(prev.at))>=clockDay(now)))) continue;
    const resume=prev?.next && recent(prev.at,now,21) && venueUrl(prev.home,v.row.name);
    const candidates=[...(recent(hit?.at,now,21)?hit.urls||[]:[]),...(v.item.sites||[])];
    const valid=candidates.filter(u=>venueUrl(u,v.row.name) && v.allowed(u));
    if(!resume && new Set(valid.map(siteHost)).size!==1) continue;
    const home=resume || valid[0];
    const url=resume ? prev.next : home;
    if(!home || !contactUrl(url,home,v.row.name) || !v.allowed(url) || !v.allowed(home)
      || managed(url) || !rules.available(url) || used.has(siteHost(url))) continue;
    used.add(siteHost(url));
    checks.push({url,lookup:{v,home,previous:resume?prev:null},asPdf:pdf(url)});
  }
  return checks;
}

export function inspected(task,page,now) {
  const {v,home,previous}=task.lookup;
  const {url,asPdf}=task;
  if(page.url!==url || !(asPdf?/^application\/pdf(?:;|$)/i:/^text\/html(?:;|$)/i).test(page.headers['content-type']||''))
    throw Error('Unexpected Vienna research response');
  const at=now.toISOString();
  const proof=inspectVenuePage({body:page.body,url,type:asPdf?'pdf':'html',merchant:v.row,
    address:v.direct?v.address:'',phone:v.phone,now});
  const visited=[...(previous?.visited||[]),url].slice(-4);
  const noMatch={status:'unconfirmed',at,home,url};
  if(proof.conflict) return {...noMatch,status:'conflict'};
  // A suggested address is never passed in as evidence. A unique OSM
  // telephone match is accepted only on an identified first-party HTML page.
  const basis=!asPdf && v.direct && proof.identity ? 'directory-address'
    : !asPdf && v.phone && proof.phoneMatch ? 'unique-phone' : '';
  const verified=basis ? {basis,at,source:url,home,...(basis==='unique-phone'?{digest:v.phone}:{})}
    : previous?.verified && recent(previous.verified.at,now,21) ? previous.verified : null;
  const old=previous?.linked;
  const handle=v.direct||proof.phoneMatch ? proof.instagram : '';
  if(old && handle && old.username!==handle) return {...noMatch,status:'conflict'};
  const profile=handle && merchantCoverageProfile('https://www.instagram.com/'+handle+'/','instagram');
  const linked=profile && v.allowed(profile) && !v.blocked.has(handle)
    ? {username:handle,at,source:url} : old || null;
  const queue=[...new Set([...(previous?.queue||[]),...proof.links])]
    .filter(u=>!visited.includes(u)&&contactUrl(u,home,v.row.name)&&v.allowed(u)).slice(0,5);
  const next=visited.length<4 && !(linked&&verified) ? queue.shift() || '' : '';
  if(!next && !verified) return noMatch;
  return {at,home,url,status:verified?'verified':'pending',visited,queue,next,
    ...(linked?{linked}:{}),...(verified?{verified}:{})};
}

export function checkFailure(task,error,now) {
  const {home,previous}=task.lookup;
  const recovery=merchantFailureRecovery(error,previous,now,true);
  const retry=previous && recovery.failureKind==='transient-source-error' && recent(previous.at,now,21);
  return {...(retry ? previous : {}),status:'deferred',home,url:task.url,at:now.toISOString(),...recovery};
}

export function saveChecks(tasks,inputs,save,now) {
  const done=tasks.filter(t=>t.lookup&&t.result);
  if(!done.length)return;
  const entries=Object.fromEntries(Object.entries(inputs.checks.entries)
    .filter(([,v])=>recent(v?.at,now,90) || Date.parse(v?.retryAt)>+now));
  for(const t of done) entries[t.lookup.v.key]=t.result;
  inputs.checks={version:1,entries};
  save(paths.checks,inputs.checks);
}
