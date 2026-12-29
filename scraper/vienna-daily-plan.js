import { reservationGroups } from './vienna-reservation-status.js';
import { cityPages } from './vienna-official-categories.js';
import { fillSpare,completeQueue } from './vienna-subpage-queue.js';
import { sitemapPlan,isMap,mapRefused } from './vienna-yield-map-state.js';
import { addMenuLinks, extendedLinks, linkRank } from './vienna-yield-links.js';
import { createHash } from 'node:crypto';
import { merchantBenefitKind, excludedYieldTarget, sameResearchProof } from './vienna-merchant-discovery.js';
import { selectMerchantOfferPages, merchantPageDueAt } from './merchant-offer-discovery.js';
import { merchantFailureRecovery, merchantFailureDiagnostics } from './merchant-source-recovery.js';
import { recoveryRoutes, verifiedRoute } from './vienna-recovery.js';
import { instagramRecovery } from './vienna-recovery-instagram.js';
import { researchUrl, siteRestrictions } from './vienna-location-research.js';
import { siteHost, centrePagePlan } from './centre-merchant-pages.js';
import { discoveryContentHash } from './discovery-work-state.js';

export const dailyPath='source-state/vienna-daily.json';
const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Vienna'});
const hour=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Vienna',hour:'2-digit',hourCycle:'h23'});
const day=now=>date.format(now);
const pathKey=url=>siteHost(url)+new URL(url).pathname.replace(/\/$/,'');
const object=value=>value && typeof value==='object' && !Array.isArray(value);
const hash=value=>createHash('sha256').update(value).digest('hex');
const hourMs=3600000;
const today=(time,now)=>Date.parse(time)<=+now && day(new Date(time))===day(now);
const byNewest=([a,x],[b,y])=>Date.parse(y?.checkedAt||0)-Date.parse(x?.checkedAt||0)||a.localeCompare(b);
const signal=row=>row?.homepageDeals?.length || row?.deals?.length || row?.offerUrls?.length;
const count=tasks=>tasks.filter(t=>!t.merchant).length;
const failureKinds=new Set(['policy-deferred','access-paused','page-unavailable','source-unavailable','transient-source-error']);

// Only report fixed categories. Never expose the host, raw error or provider
// response in the workflow summary. Older receipts lack a classified failure.
function deferral(row,home,now) {
  if(row?.status!=='deferred' || !(Date.parse(row.checkedAt)<=+now)) return;
  const until=merchantPageDueAt(row,home,now);
  if(!(until>+now)) return;
  const reason=row.failureKind || merchantFailureRecovery({message:row.reason,httpStatus:row.httpStatus},
    undefined,new Date(row.checkedAt),home).failureKind;
  return {until,reason:failureKinds.has(reason)?reason:'source-unavailable',...merchantFailureDiagnostics(row)};
}

const increment=(counts,k)=>{ counts[k]=(counts[k]||0)+1; };
const detailKey=r=>r.failurePhase+'/'+r.failureDetail;

// Only a daily worker's own first failed read on the exact URL is eligible
// for one more try today. Failed ordinary scans and aliases are never replayed.
function retryDue(row,url,ledger,now) {
  if(!row || row!==ledger.websites[url] || row.status!=='deferred' || row.recoveryVersion!==1
    || row.failureKind!=='transient-source-error' || row.dailyRetryDay===day(now)
    || today(row.lastSuccessfulAt,now) || ![1,2].includes(row.consecutiveFailures)
    || !Number.isInteger(row.httpStatus)
    || (![0,408,425].includes(row.httpStatus) && !(row.httpStatus>=500 && row.httpStatus<=599))) return false;
  const due=Date.parse(row.retryAt);
  return due<=+now && due>=Date.parse(row.checkedAt)+6*hourMs*row.consecutiveFailures;
}

export function mergeDaily(ledger,state,offerState,now) {
  if (ledger?.version!==1 || !object(ledger.websites) || !object(ledger.offers)
    || ('lastSlot' in ledger && (!Number.isSafeInteger(ledger.lastSlot) || ledger.lastSlot<0 || ledger.lastSlot>Math.floor(+now/hourMs)))
    || ('unconfirmed' in ledger && (!Array.isArray(ledger.unconfirmed) || ledger.unconfirmed.some(v=>typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v)))))
    throw Error('Invalid Vienna daily ledger');
  // Compare active refusals before combining rows. A newer observation in
  // one store must never erase the other store's unexpired host pause.
  const uncertain=new Set(ledger.unconfirmed), denied=new Set(), held=new Set();
  if(ledger.sitemaps && !object(ledger.sitemaps)) throw Error('Invalid Vienna sitemap receipts');
  for(const [url,row] of Object.entries(ledger.sitemaps||{})) {
    if(!isMap(url,new URL('/',url).href) || !['ok','deferred'].includes(row?.status) || !(Date.parse(row.checkedAt)<=+now)
      || (row.status==='deferred' && !Number.isFinite(Date.parse(row.retryAt)))) throw Error('Invalid Vienna sitemap receipt');
    if(mapRefused(row,now)) denied.add(siteHost(url));
  }
  for (const data of [ledger.websites,ledger.offers,state,offerState]) {
    for (const [url,row] of Object.entries(data)) {
      if(!researchUrl(url)) continue;
      if (row?.retryAt && !(Date.parse(row.retryAt)<=+now)) held.add(pathKey(url));
      if ((row?.dailyHostUntil && !(Date.parse(row.dailyHostUntil)<=+now)) ||
        ([401,403,429].includes(row?.httpStatus) && (Date.parse(row.checkedAt)+14*86400000>+now || held.has(pathKey(url)))))
        denied.add(siteHost(url));
    }
  }
  for(const [newer,base] of [[ledger.websites,state],[ledger.offers,offerState]]) {
    for(const [url,row] of Object.entries(newer)) {
      if(!url || researchUrl(url)!==url || !['ok','deferred'].includes(row?.status)
        || (row.retryAt && !Number.isFinite(Date.parse(row.retryAt)))
        || !(Date.parse(row.checkedAt)<=+now)) throw Error('Invalid Vienna daily receipt');
      if(!base[url] || Date.parse(base[url].checkedAt)<Date.parse(row.checkedAt)) base[url]=row;
    }
  }
  // An interrupted runner cannot certify that no host returned Retry-After.
  return url=>!denied.has(siteHost(url)) && !held.has(pathKey(url)) && !uncertain.has(hash(siteHost(url)));
}

// Give one ordinary, unambiguous homepage per district an early turn.
// This changes order only. Due promotions, shared hosts under time pressure,
// released jobs and previously productive sources keep their precedence.
function districtLeads(ranked,directory,state,now,used,protectedHosts) {
  const districts=new Map(), seen=Array(24).fill(0);
  for(const {website,rotationDistrict:d} of directory.merchants) {
    if(!website) continue;
    const valid=Number.isInteger(d) && d>=1 && d<=23;
    districts.set(website,valid && (!districts.has(website) || districts.get(website)===d)?d:0);
  }
  for(const [url,d] of districts) {
    const row=state[url];
    if(d && row?.status==='ok' && today(row.checkedAt,now)) seen[d]++;
  }
  const tiers=new Map();
  for(const row of ranked) {
    const {task,paths,priority}=row;
    if(!task.homepageMerchant || task.pinnedFood || task.route || task.reopenedAt || paths!==1 || ![10,25,35].includes(priority)) continue;
    if(!tiers.has(priority)) tiers.set(priority,new Map());
    const candidates=tiers.get(priority);
    const d=districts.get(task.url);
    if(!d || candidates.has(d) || used.has(siteHost(task.url)) || protectedHosts.has(siteHost(task.url))) continue;
    candidates.set(d,row);
  }
  // Prefer districts with fewer successful reads today. Break ties in
  // favour of Simmering and Donaustadt, rotating the rest every hour.
  const slot=Math.floor(+now/hourMs);
  const tie=d=>d===11?-2:d===22?-1:(d+slot)%23;
  const leads=new Map();
  for(const candidates of tiers.values()) {
    [...candidates].sort(([a],[b])=>seen[a]-seen[b] || tie(a)-tie(b))
      .forEach(([,row],index)=>leads.set(row,index));
  }
  return leads;
}

export function dailyPlan({ledger,rawDirectory,directory,homepageMerchants,state,offerState,now,sources,powerReport,inputs,research,confirmed,city=false}) {
  const localDay=day(now), slot=Math.floor(+now/hourMs);
  const localHour=Number(hour.format(now));
  if (slot===ledger.lastSlot) return {duplicate:true,tasks:[],report:ledger.report};
  const checks=inputs.checks||{};
  const rules=siteRestrictions(state,offerState,powerReport,now,checks,true);
  const maps=ledger.sitemaps||{};
  const recent=new Set(), touched=new Map(), unsafeHosts=new Set(), multipleToday=new Set();
  for(const [url,row] of Object.entries(maps)) {
    if(Date.parse(row.checkedAt)>+now-30*60000) recent.add(siteHost(url));
  }
  for(const [url,row] of [...Object.entries(state),...Object.entries(offerState)].sort(byNewest)) {
    if(!researchUrl(url)) continue;
    if(!Number.isFinite(Date.parse(row?.checkedAt)) || Date.parse(row.checkedAt)>+now
      || (row.retryAt && !Number.isFinite(Date.parse(row.retryAt)))) unsafeHosts.add(siteHost(url));
    if(Date.parse(row.checkedAt)>+now-30*60000) recent.add(siteHost(url));
    if(today(row.checkedAt,now)) {
      if(touched.has(pathKey(url))) multipleToday.add(pathKey(url));
      else touched.set(pathKey(url),row);
    }
  }
  // The merged snapshot can contain a newer result while the independent
  // daily receipt still has a pause. The admission checks remain authoritative.
  const delays=new Map();
  for(const [data,home] of [[state,true],[offerState,false],[ledger.websites,true],[ledger.offers,false]]) {
    for(const [url,row] of Object.entries(data)) {
      const delay=deferral(row,home,now);
      if(!delay || !researchUrl(url)) continue;
      const key=pathKey(url);
      if(!delays.has(key) || delay.until>delays.get(key).until) delays.set(key,delay);
    }
  }
  const permitted=url=>confirmed(url) && !unsafeHosts.has(siteHost(url)) && rules.available(url);
  const eligible=url=>researchUrl(url)===url && !excludedYieldTarget(url) && permitted(url);
  const groups=new Map();
  let excluded=0;
  for (const [url,merchant] of homepageMerchants) {
    if(!url || researchUrl(url)!==url || !research.allowed(url,merchant)) { excluded++; continue; }
    const key=pathKey(url);
    if(!groups.has(key)) groups.set(key,[]);
    groups.get(key).push([url,merchant]);
  }
  const power=new Set();
  for (const src of powerReport.sources||[]) for(const url of [src.url,...(src.pages||[]).map(p=>p.url)]) {
    if(researchUrl(url)) power.add(pathKey(url));
  }
  // Keep the centre-only shops and PDFs on their original, pinned collectors.
  const centre=centrePagePlan(sources,state,offerState,powerReport,now);
  const homeSources=new Map(sources.filter(s=>s.kind==='food').map(s=>[s.website,s]));
  const pinnedPaths=new Map([...homeSources.values()].map(s=>[pathKey(s.website),s]));
  const owners=new Set(), homes=[], retries=[], menus=[];
  const groupedHosts=new Map(),mapTasks=new Map();
  const sourceRows=rawDirectory?.merchants || [];
  const originalSources=new Set(sourceRows.filter(m=>researchUrl(m.website)).map(m=>m.id));
  for(const {website:url} of [...sourceRows,...directory.merchants.filter(m=>!originalSources.has(m.id))])
    if(researchUrl(url)) groupedHosts.set(siteHost(url),1+(groupedHosts.get(siteHost(url))||0));
  const routes=recoveryRoutes({directory,state,offerState,inputs,now,allowed:research.allowed});
  const ig=instagramRecovery({directory,state,discovery:inputs.discovery||{},now,
    allowed:research.allowed,blocked:research.blocked||new Set()});
  const alternate={heldWithTarget:0,heldWithProfile:0,heldWithEither:0,proposed:{},
    planned:{},attempted:{},successful:{},menuPagesDue:0};
  const report={day:localDay,slot,urls:homepageMerchants.size,paths:groups.size,excluded,
    aliases:homepageMerchants.size-excluded-groups.size,ambiguous:0,otherCollector:0,held:0,
    checked:0,readable:0,remaining:0,offersDue:0,heldReasons:{},heldDetails:{},alternate,
    holdsExpiringToday:0,earliestHoldExpiry:null,recovery:{due:0,selected:0,attempted:0,successful:0}};
  for(const [key,entries] of groups) {
    const ambiguous=entries.some(([,m])=>!m) || new Set(entries.map(([,m])=>m?.name.trim().toLowerCase())).size>1;
    if(ambiguous) report.ambiguous++;
    // Use a single exact representative. Never copy page evidence to aliases.
    const [address,m]=entries.sort(([a],[b])=>Number(homeSources.has(b))-Number(homeSources.has(a))
      || Number(state[b]?.status==='ok')-Number(state[a]?.status==='ok') || a.localeCompare(b))[0];
    const pinned=pinnedPaths.get(key);
    const url=pinned?.website||address;
    const owner=ambiguous || address!==url ? null : m;
    if(owner) owners.add(url);
    const managed=power.has(key) || (centre.managedPath(url) && !pinned);
    const task={url,homepageMerchant:owner,...(pinned?{pinnedFood:true}:{})};
    // Both endpoints must be eligible. Never change host/path in the middle
    // of a read or use an alternate to escape a refusal, cooldown or lock.
    const choices=owner && !managed && !pinned ? (routes.get(url)||[]).filter(r=>
      !power.has(pathKey(r.url)) && !centre.managedPath(r.url) && !pinnedPaths.has(pathKey(r.url))) : [];
    const secondary=choices.length>0 && state[url]?.status==='ok';
    const route=secondary ? choices.filter(r=>r.kind==='menu' && !touched.has(pathKey(r.url)) && eligible(r.url))
      .sort((a,b)=>(Date.parse(state[a.url]?.checkedAt)||0)-(Date.parse(state[b.url]?.checkedAt)||0))[0] : choices[0];
    const targetKey=route && pathKey(route.url);
    const routed=route && {url:route.url,route,homepageMerchant:{...owner,website:route.url}};
    if(secondary && route && eligible(url))
      menus.push({...routed,extraMenu:true});
    const visitedAlternate=route && !secondary && touched.has(targetKey)
      && state[route.url]===touched.get(targetKey);
    if(touched.has(key) || visitedAlternate) {
      report.checked++;
      const row=touched.get(key) || touched.get(targetKey);
      if(row.status==='ok') report.readable++;
      else if(visitedAlternate && row===state[route.url] && !multipleToday.has(targetKey)
        && retryDue(row,route.url,ledger,now) && eligible(url) && eligible(route.url)) {
        retries.push({...routed,dailyRetry:true});
      }
      else if(!managed && !multipleToday.has(key) && row===state[url] && retryDue(row,url,ledger,now)
        && eligible(url) && (!pinned || research.allowed(url,pinned))) {
        retries.push({...task,dailyRetry:true});
      }
      continue;
    }
    if(managed) { report.otherCollector++; continue; }
    const blockedTarget=route && !secondary && (!eligible(route.url) || touched.has(targetKey));
    if(!eligible(url) || blockedTarget || (pinned && !research.allowed(url,pinned))) {
      report.held++;
      const delay=[delays.get(key),blockedTarget && delays.get(targetKey)]
        .filter(Boolean).sort((a,b)=>b.until-a.until)[0];
      const profile=owner && ig.websites.has(url);
      if(route) {
        alternate.heldWithTarget++;
        increment(alternate.proposed,route.kind);
      }
      if(profile) alternate.heldWithProfile++;
      if(route || profile) alternate.heldWithEither++;
      const reason=delay?.reason || (unsafeHosts.has(siteHost(url))?'invalid-state':
        !confirmed(url) || rules.paused(url)?'host-or-reservation':'other-source-rule');
      report.heldReasons[reason]=(report.heldReasons[reason]||0)+1;
      if(delay) {
        increment(report.heldDetails,detailKey(delay));
        if(day(delay.until)===localDay) report.holdsExpiringToday++;
        if(!report.earliestHoldExpiry || delay.until<Date.parse(report.earliestHoldExpiry))
          report.earliestHoldExpiry=new Date(delay.until).toISOString();
      }
      continue;
    }
    // Pin the reviewed tenant URL even for directory aliases. Never use an
    // alias or the centre catalogue to supply a different venue's identity.
    const next=route && !secondary ? routed : task;
    // A homepage whose wait ended today competes for an ordinary slot.
    // This is reached only after the full admission checks for both URLs.
    const receipt=state[url];
    if(receipt?.status==='deferred') {
      const due=merchantPageDueAt(receipt,true,now);
      if(Number.isFinite(due) && due<=+now && day(due)===localDay) next.reopenedAt=due;
    }
    homes.push(next);
  }
  const offers=selectMerchantOfferPages(directory,state,offerState,now,0,powerReport,[],{
    daily:true,
    extensions:(m,site)=>{
      if(!owners.has(m.website) || pinnedPaths.has(pathKey(m.website))) return new Map();
      const admit=(u,xml=false)=>(xml ? isMap(u,m.website) && permitted(u) : eligible(u))
        && research.allowed(u,m) && !centre.managedPath(u) && !power.has(pathKey(u))
        && (u===m.website || !groups.has(pathKey(u)));
      const singleHost=groupedHosts.get(siteHost(m.website))===1;
      const links=extendedLinks(site,m,now,u=>offerState[u],admit,singleHost);
      for(const route of routes.get(m.website)||[]) {
        const menu=state[route.url];
        if(route.kind==='menu' && verifiedRoute(route,menu,m,now))
          addMenuLinks(links,site,m,menu,now,admit);
      }
      if(site.mapSource && singleHost) {
        const discovered=sitemapPlan({site,m,now,maps,admit});
        for(const t of discovered.tasks) if(!today(maps[t.url]?.checkedAt,now)) mapTasks.set(t.url,t);
        for(const [u,task] of discovered.links) if(!links.has(u)) links.set(u,task);
      }
      return links;
    },
    allowPage:(url,m)=>owners.has(m.website) && eligible(url) && research.allowed(url,m)
      && !groups.has(pathKey(url)) && !touched.has(pathKey(url))
      && (!m.researchSource || sameResearchProof(m,state[m.website])),
  });
  const distinctOffers=[...new Map(offers.map(t=>[pathKey(t.url),centre.managedPath(t.url)?{...t,pinnedFood:true}:t])).values()];
  report.remaining=homes.length;
  report.offersDue=distinctOffers.length;
  // Keep the original daily assignment. New discovery uses only the bounded
  // spare share and never consumes a regular homepage or due retry slot.
  const extensions=distinctOffers.filter(t=>t.linkPath);
  const pending=[...homes,...distinctOffers.filter(t=>!t.linkPath)];
  const parents=new Set(Object.values(offerState).flatMap(row=>row.status==='ok'
    && Date.parse(row.checkedAt)>=+now-8*86400000 ? (row.deals||[]).map(d=>d.evidence?.directoryLead?.website) : []));
  const load=new Map();
  for(const t of pending) load.set(siteHost(t.url),(load.get(siteHost(t.url))||0)+1);
  function rank(task) {
    const row=(task.merchant?offerState:state)[task.url];
    const kind=task.benefitKind||merchantBenefitKind(task.url);
    const score=task.linkScore || (task.merchant && linkRank(state[task.merchant.website],task.merchant,task.url,now));
    const base=parents.has(task.url)&&!row?.coverageLinkEvidence?110:score ||
      (['promotion','lunch','opening'].includes(kind)?75:
        /\/(?:aktionen|angebote|specials)\/?$/i.test(task.url)?70:
        ['newsletter','coupons'].includes(kind)?15:task.merchant?45:signal(row)?35:task.homepageMerchant?.discoveryPriority?25:10);
    // An existing, allowed offer link can have a matching media lead.
    // Preserve all slot, host, age, moderation and access gates.
    const mediaTie=task.merchant&&!task.centre&&!task.pinnedFood&&inputs.mediaPages?.has(hash(task.url));
    const priority=base+(inputs.outcomes?.bonus(task.url)||0)+(mediaTie?0.01:0);
    return {task,paths:load.get(siteHost(task.url)),priority,at:Date.parse(row?.checkedAt)||0};
  }
  // Hourly triggers can arrive several hours apart. Only a completed slice
  // today is evidence for catching up. Do not expand an interrupted or
  // overloaded plan, and cap any extra intake at the cold-start batch size.
  const left=24-localHour;
  const completed=ledger.report?.status==='completed' && ledger.report.day===localDay
    && ledger.report.slot===ledger.lastSlot && ledger.report.run?.notStarted===0
    && Math.floor(Date.parse(ledger.reservedAt)/hourMs)===ledger.lastSlot;
  const cadence=completed?Math.min(4,slot-ledger.lastSlot):1;
  const catchUp=Math.ceil(pending.length/Math.ceil(left/cadence));
  const fair=Math.max(Math.ceil(pending.length/left),Math.min(180,catchUp));
  const cap=ledger.lastSlot?360:180;
  const limit=Math.min(cap,Math.max(fair,[...load.values()].filter(n=>n>=left).length));
  const ranked=pending.map(rank).sort((a,b)=>b.paths-a.paths || b.priority-a.priority || a.at-b.at || a.task.url.localeCompare(b.task.url));
  const used=new Set(recent),tasks=[];
  // Keep heavily shared domains on pace first. Within the ordinary share,
  // move at most a tenth (and never more than 18) of today's releases up.
  const lastPlan=Date.parse(ledger.reservedAt);
  const justReleased=t=>Number(t.reopenedAt>lastPlan);
  const freed=ranked.filter(({task})=>task.reopenedAt)
    .sort((a,b)=>justReleased(b.task)-justReleased(a.task) ||
      a.task.reopenedAt-b.task.reopenedAt || a.task.url.localeCompare(b.task.url));
  const maxMoved=Math.min(Math.floor(cap/20),Math.floor(limit/10));
  const protectedHosts=new Set(ranked.filter(r=>r.paths>=left).map(r=>siteHost(r.task.url)));
  const expedite=new Set();
  for(const {task} of freed) {
    if(expedite.size>=maxMoved) break;
    const host=siteHost(task.url);
    if(used.has(host) || protectedHosts.has(host)) continue;
    expedite.add(task);
    protectedHosts.add(host);
  }
  const order=r=>r.paths>=left?0:expedite.has(r.task)?1:2;
  const leads=districtLeads(ranked,directory,state,now,used,protectedHosts);
  ranked.sort((a,b)=>order(a)-order(b) || b.paths-a.paths || b.priority-a.priority
    || (leads.get(a)??24)-(leads.get(b)??24));
  for(const {task} of ranked) {
    if(tasks.length>=limit) break;
    const host=siteHost(task.url);
    if(used.has(host)) continue;
    tasks.push(task);
    used.add(host);
  }
  // Let all ordinary work retain its share. Spend at most 5% of the existing
  // hourly ceiling on due recoveries, strictly within that ceiling.
  report.recovery.due=retries.length;
  retries.sort((a,b)=>Date.parse(state[a.url].retryAt)-Date.parse(state[b.url].retryAt)||a.url.localeCompare(b.url));
  for(const task of retries) {
    if(tasks.length>=cap || report.recovery.selected>=Math.floor(cap/20)) break;
    const host=siteHost(task.url);
    if(used.has(host)) continue;
    tasks.push(task);
    used.add(host);
    report.recovery.selected++;
  }
  // Retries still have their original 5% cap. Validated public pages and
  // declared maps can use the remaining slots, one task per eligible host.
  alternate.menuPagesDue=menus.length;
  const subpageQueue=fillSpare({candidates:[...distinctOffers,...menus,...mapTasks.values()],
    tasks,used,cap,slot,ledger,rank,state,report});
  report.xml={due:mapTasks.size,selected:tasks.filter(t=>t.sitemap).length,attempted:0,successful:0};
  report.linkDiscovery={due:extensions.length,selected:tasks.filter(t=>t.linkPath).length,
    details:tasks.filter(t=>t.linkPath?.via).length,third:tasks.filter(t=>t.linkPath?.through).length,
    fromMap:tasks.filter(t=>t.linkPath?.sitemap).length};
  for(const task of tasks) if(task.route) increment(alternate.planned,task.route.kind);
  report.reopened={eligible:freed.length,selected:tasks.filter(t=>t.reopenedAt).length,
    sinceLastPlan:freed.filter(r=>justReleased(r.task)).length,selectedSinceLastPlan:tasks.filter(justReleased).length,
    attempted:0,successful:0};
  // A separate inventory of official city pages can only use spare slots.
  // Never compete with a merchant, centre page or provider on the same host.
  if(city) {
    const stats=report.city={selected:0,attempted:0,successful:0,candidates:0};
    const reserved=new Set([...sources.map(s=>s.website),...homepageMerchants.keys(),
      ...(powerReport.sources||[]).flatMap(s=>[s.url,s.finalUrl,...(s.pages||[]).map(p=>p.url)])]
      .filter(u=>researchUrl(u)).map(siteHost));
    for (const source of cityPages) {
      const {url}=source, host=siteHost(url);
      if(tasks.length>=cap || used.has(host) || reserved.has(host) || centre.managedPath(url)
        || !eligible(url) || !research.allowed(url,source) || touched.has(pathKey(url))
        || (state[url]?.checkedAt && Date.parse(state[url].checkedAt)>+now-24*hourMs)) continue;
      tasks.push({url,cityPage:true});
      used.add(host);
      stats.selected++;
    }
    report.queue.unused=cap-tasks.length;
  }
  report.selectedHomes=count(tasks)-(report.city?.selected||0);
  report.selectedOffers=tasks.length-report.selectedHomes-report.xml.selected-(report.city?.selected||0);
  return {tasks,report,slot,localDay,subpageQueue};
}

const dailyLane=task=>task.sitemap?'sitemaps':task.merchant?'offers':'websites';
export const dailyTaskKey=(url,lane)=>hash(JSON.stringify([url,lane]));
export const dailyHostKey=url=>hash(siteHost(url));
const taskKey=task=>dailyTaskKey(task.url,dailyLane(task));

// Keep only hashes in the public ledger. A later hourly claim must not
// destroy the binding between an interrupted slot and its private receipt.
function activeManifest(ledger) {
  const r=ledger.reservation;
  if(ledger.report?.status!=='reserved'||r?.version!==1||r.slot!==ledger.lastSlot)return;
  // Version 1 appended each reserved host in task order.
  const hosts=r.hosts??ledger.unconfirmed.slice(ledger.unconfirmed.length-r.targets.length);
  if(!Array.isArray(hosts)||hosts.length!==r.targets.length||new Set(hosts).size!==hosts.length
      ||new Set(r.targets).size!==r.targets.length||hosts.some(h=>!ledger.unconfirmed.includes(h)))
    throw Error('Invalid Vienna reservation manifest');
  return {slot:r.slot,claim:discoveryContentHash(ledger),day:ledger.report.day,reservedAt:ledger.reservedAt,
    targets:r.targets,hosts,resolved:{}};
}
export function claimBinding({slot,day,reservedAt,targets,hosts}) {
  return discoveryContentHash({slot,day,reservedAt,targets,hosts});
}
export function heldClaims(ledger) {
  const claims=ledger.heldReservations||[];
  const active=activeManifest(ledger);
  return active?[...claims,active]:claims;
}
function reservationSummary(out) {
  Object.assign(out.report,reservationGroups(out).counts);
}

export function reserveDaily(ledger,plan,now) {
  const {slot,tasks,report,localDay}=plan;
  const history=ledger.report?.day===localDay ? ledger.previousDay : ledger.report;
  const totals=ledger.report?.day===localDay ? ledger.report.totals : {};
  const recoveryTotals=ledger.report?.day===localDay ? ledger.report.recoveryTotals : undefined;
  const targets=tasks.map(taskKey),hosts=tasks.map(task=>dailyHostKey(task.url));
  const unconfirmed=[...(ledger.unconfirmed||[]),...hosts];
  if(new Set(hosts).size!==hosts.length||hosts.some(host=>ledger.unconfirmed?.includes(host)))
    throw Error('Repeated Vienna host reservation');
  const next={...ledger,subpageQueue:plan.subpageQueue,lastSlot:slot,reservedAt:now.toISOString(),previousDay:history,
    heldReservations:heldClaims(ledger),
    reservation:{version:1,slot,targets,hosts,owner:process.env.GITHUB_RUN_ID||'local',
      attempt:process.env.GITHUB_RUN_ATTEMPT||'1'},
    unconfirmed,
    report:{...report,status:'reserved',totals,recoveryTotals:recoveryTotals||{attempted:0,successful:0}}};
  assertViennaTransition(ledger,next);
  return next;
}

// No transition may replace one unbound host with another even if the total
// stays constant. Old unassigned holds cannot be removed by ordinary work.
export function assertViennaTransition(before,after) {
  function pending(state) {
    const {held,assigned,counts}=reservationGroups(state);
    if(held.size!==counts.unconfirmedHosts)throw Error('Repeated Vienna host');
    return new Set([...held].filter(id=>!assigned.has(id)));
  }
  const old=pending(before),next=pending(after);
  if(old.size!==next.size||[...old].some(id=>!next.has(id)))
    throw Error('Vienna unassigned reservation changed');
}

// This journal is persisted by the authenticated private state writer. Never
// import completion evidence from the public pending file or merchant cache.
export function dailyCompletion(reservation) {
  const manifest=activeManifest(reservation);
  return {version:1,slot:manifest.slot,claim:manifest.claim,binding:claimBinding(manifest),started:{},completed:{}};
}

export function recordDailyStart(proof,task,now) {
  const key=taskKey(task);
  if(Object.hasOwn(proof.started,key))throw Error('Repeated Vienna daily task start');
  proof.started[key]=now.toISOString();
}

export function recordDailyCompletion(proof,task,row,policies) {
  const lane=dailyLane(task),url=task.url;
  const key=taskKey(task);
  if(Object.hasOwn(proof.completed,key)) throw Error('Repeated Vienna daily task completion');
  proof.completed[key]={url,lane,row:structuredClone(row),
    ...(task.dailyRetry && {dailyRetry:true}),denials:structuredClone(policies?.[new URL(url).origin]??null)};
}

// Only a cleanly joined worker pool can attest that a request never began.
// A missing callback or a stale start marker by itself proves nothing.
export function sealDailyCompletion(proof,reservation,notStarted) {
  const targets=reservation.targets;
  if(!Number.isSafeInteger(notStarted)||notStarted<0||targets.length!==Object.keys(proof.completed).length+notStarted
      ||Object.keys(proof.started).length!==Object.keys(proof.completed).length
      ||Object.keys(proof.started).some(key=>!targets.includes(key)||!Object.hasOwn(proof.completed,key)))
    throw Error('Incomplete Vienna daily completion');
  proof.neverStarted=targets.filter(key=>!Object.hasOwn(proof.started,key));
}

// On a joined interruption a started request may lack a result. The
// private, authenticated cursor still proves that later tasks never ran.
// Never infer a skipped task from missing completion or from elapsed time.
export function interruptedCompletion(reservation,live,durable,cursor) {
  const active=activeManifest(reservation);
  if(!active || !Number.isSafeInteger(cursor) || cursor<0 || cursor>active.targets.length
      || live?.version!==1 || live.slot!==active.slot || live.claim!==active.claim
      || live.binding!==claimBinding(active) || !object(live.started)
      || live.neverStarted || live.interruptedAt!==undefined)
    throw Error('Invalid Vienna interruption');
  const prefix=active.targets.slice(0,cursor);
  if(Object.keys(live.started).length!==cursor || prefix.some(k=>!Object.hasOwn(live.started,k)))
    throw Error('Invalid Vienna cursor');
  const saved=durable?.claim===live.claim ? durable : null;
  if(saved && (saved.binding!==live.binding || saved.slot!==live.slot || saved.version!==1
      || !object(saved.completed) || !object(saved.started) || saved.neverStarted
      || saved.interruptedAt!==undefined
      || Object.keys(saved.started).some(k=>!prefix.includes(k)||saved.started[k]!==live.started[k])
      || Object.keys(saved.completed).some(k=>!Object.hasOwn(saved.started,k)
        || !Object.hasOwn(live.completed,k)
        || discoveryContentHash(saved.completed[k])!==discoveryContentHash(live.completed[k]))))
    throw Error('Invalid Vienna saved prefix');
  // Never claim a newly computed result unless the corresponding input
  // has already been saved. Unfinished requests keep their reservation.
  return {...dailyCompletion(reservation),started:{...live.started},completed:saved?.completed||{},
    interruptedAt:cursor,neverStarted:active.targets.slice(cursor)};
}

export function recoverDailyCompletion(ledger,proof,now) {
  if(!proof||proof.version!==1)return ledger;
  const claims=heldClaims(ledger);
  const original=claims.find(c=>proof.slot===c.slot&&proof.claim===c.claim);
  if(!original)return ledger;
  // Old journals have no secondary binding, so accept those only while
  // the exact original reservation is still the active public document.
  const active=ledger.report?.status==='reserved'&&ledger.lastSlot===proof.slot;
  if(proof.binding?proof.binding!==claimBinding(original):!active)return ledger;
  const {targets,hosts}=original;
  const started=proof.started||{}, skipped=proof.neverStarted||[];
  const cutoff=proof.interruptedAt;
  if(cutoff!==undefined && (!proof.binding || !Number.isSafeInteger(cutoff) || cutoff<0 || cutoff>targets.length
      || !object(proof.started) || !object(proof.completed) || !Array.isArray(proof.neverStarted)
      || Object.keys(started).length!==cutoff || skipped.length!==targets.length-cutoff
      || targets.slice(cutoff).some((k,i)=>skipped[i]!==k)
      || targets.slice(0,cutoff).some(k=>!Object.hasOwn(started,k)
        || !(Date.parse(started[k])>=Date.parse(original.reservedAt) && Date.parse(started[k])<=+now))
      || Object.keys(proof.completed).some(k=>!Object.hasOwn(started,k))))
    throw Error('Invalid Vienna interruption receipt');
  if(!object(proof.completed)||!object(started)||!Array.isArray(skipped)
      ||new Set(skipped).size!==skipped.length||targets.length!==hosts.length
      ||new Set(targets).size!==targets.length||new Set(hosts).size!==hosts.length
      ||(skipped.length&&(!proof.binding||(cutoff===undefined&&targets.length!==Object.keys(proof.completed).length+skipped.length)
          ||skipped.some(k=>!targets.includes(k)||Object.hasOwn(started,k)||Object.hasOwn(proof.completed,k))
          ||Object.keys(proof.completed).some(k=>!Object.hasOwn(started,k)))))
    throw Error('Invalid Vienna completion manifest');
  const out=structuredClone(ledger);
  const recovered={...original,resolved:{...original.resolved}};
  const complete=new Set();
  for(const [key,value] of [...Object.entries(proof.completed),...skipped.map(key=>[key,null])]) {
    const index=targets.indexOf(key),host=hosts[index];
    const digest=discoveryContentHash(value);
    if(Object.hasOwn(recovered.resolved,key)) {
      if(recovered.resolved[key]!==digest)throw Error('Invalid Vienna replacement evidence');
      continue;
    }
    if(index<0||!out.unconfirmed.includes(host)||complete.has(host))throw Error('Invalid Vienna completion target');
    complete.add(host);
    recovered.resolved[key]=digest;
    if(value===null&&skipped.includes(key))continue;
    const {url,lane,row,denials,dailyRetry}=value||{};
    if(!['offers','websites','sitemaps'].includes(lane)||key!==dailyTaskKey(url,lane)||host!==hash(siteHost(url))
        ||!['ok','deferred'].includes(row?.status)||!(Date.parse(row.checkedAt)>=Date.parse(original.reservedAt))
        ||!(Date.parse(row.checkedAt)<=+now)
        ||(row.status==='deferred'&&!(Date.parse(row.retryAt)>=Date.parse(row.checkedAt)))
        ||(out[lane]?.[url]&&!(Date.parse(out[lane][url].checkedAt)<Date.parse(row.checkedAt))))
      throw Error('Invalid Vienna completion evidence');
    out[lane]??={};
    out[lane][url]={...row,...(dailyRetry&&row.status==='deferred'&&{dailyRetryDay:original.day})};
    if(denials) {
      out.robotsDenials??={};
      const origin=new URL(url).origin;
      out.robotsDenials[origin]=[...new Set([...(out.robotsDenials[origin]||[]),...denials])];
    }
  }
  if(!complete.size)return ledger;
  out.unconfirmed=out.unconfirmed.filter(host=>!complete.has(host));
  out.heldReservations=claims.map(c=>c===original?recovered:c)
    .filter(c=>Object.keys(c.resolved).length<c.targets.length);
  if(out.report.status==='reserved')out.report.status='recovered';
  out.report.recoveredHosts=complete.size;
  out.lastRecovery={slot:proof.slot,recovered:complete.size,uncertain:targets.length-Object.keys(recovered.resolved).length};
  delete out.reservation;
  reservationSummary(out);
  assertViennaTransition(ledger,out);
  mergeDaily(out,{}, {},now);
  return out;
}

export function finishDaily(ledger,reservation,completed,state,offerState,metrics) {
  const out={...reservation,subpageQueue:{...reservation.subpageQueue},sitemaps:{...ledger.sitemaps},websites:{...ledger.websites},offers:{...ledger.offers},unconfirmed:ledger.unconfirmed||[]};
  delete out.reservation;
  const report=out.report={...reservation.report,status:'completed',queue:{...reservation.report.queue},xml:{...reservation.report.xml},recovery:{...reservation.report.recovery}};
  const run={runs:1,attempted:completed.length,successful:0,failed:0,blocked:0,conditional:metrics.conditional,
    identical:metrics.identical,parsed:0,offerChanges:0,reviewCandidates:0};
  const failures={};
  if(report.alternate) report.alternate=structuredClone(report.alternate);
  if(report.reopened) report.reopened={...report.reopened};
  if(report.city) report.city={...report.city};
  for (const {url,merchant,dailyRetry,route,extraMenu,reopenedAt,sitemap,cityPage} of completed) {
    const row=(sitemap?metrics.maps:merchant?offerState:state)[url];
    (sitemap?out.sitemaps:merchant?out.offers:out.websites)[url]=row;
    if(sitemap) {
      report.xml.attempted++;
      if(row.status==='ok') report.xml.successful++;
    }
    if(reopenedAt) {
      report.reopened.attempted++;
      if(row.status==='ok') report.reopened.successful++;
    }
    if(route) {
      increment(report.alternate.attempted,route.kind);
      if(row.status==='ok') increment(report.alternate.successful,route.kind);
    }
    if(cityPage) {
      report.city.attempted++;
      if(row.status==='ok') {
        report.city.successful++;
        report.city.candidates+=row.cityCards.length;
        const prior=ledger.websites[url];
        const seen=new Set(prior?.status==='ok' && prior.cityPage===url && Array.isArray(prior.cityCards)
          ? prior.cityCards.map(d=>d?.id):[]);
        const fresh=row.cityCards.filter(d=>!seen.has(d.id)).length;
        run.reviewCandidates+=fresh;
        if(fresh) run.offerChanges++;
      }
    } else if(dailyRetry) {
      // The first attempt already counted this path. Only a new success can
      // increase readability. Keep the retry marker off cacheable successes.
      report.recovery.attempted++;
      if(row.status==='ok') report.recovery.successful++;
      else out.websites[url]={...row,dailyRetryDay:report.day};
    } else if(sitemap) report.xml.due--;
    else if(merchant) report.offersDue--;
    else if(!extraMenu) { report.checked++; report.remaining--; }
    if(row.status==='ok') {
      run.successful++;
      if(!merchant && !extraMenu && !cityPage) report.readable++;
      if(!row.unchangedChecks && (row.deals||row.homepageDeals||[]).length) {
        run.offerChanges++;
        run.reviewCandidates+=(row.deals||row.homepageDeals).length;
      }
    } else {
      run.failed++;
      increment(failures,detailKey(merchantFailureDiagnostics(row)));
      if(['access-paused','policy-deferred'].includes(row.failureKind)) run.blocked++;
    }
  }
  run.parsed=run.successful-run.conditional-run.identical;
  if(metrics.robots) out.robotsDenials=metrics.robots.policies;
  completeQueue(out,completed);
  const old=ledger.report?.day===report.day ? ledger.report.xmlTotals : null;
  report.xmlTotals={attempted:(old?.attempted||0)+(report.xml?.attempted||0),
    successful:(old?.successful||0)+(report.xml?.successful||0)};
  report.html={attempted:run.attempted-(report.xml?.attempted||0),
    successful:run.successful-(report.xml?.successful||0)};
  run.notStarted=report.selectedHomes+report.selectedOffers+(report.xml?.selected||0)+(report.city?.selected||0)-run.attempted;
  report.run=run;
  report.failureDetails=failures;
  report.unreadable=report.checked-report.readable;
  report.open=report.held+report.remaining+report.unreadable;
  report.failureTotals={...(ledger.report?.day===report.day?ledger.report.failureTotals:{})};
  for(const [code,n] of Object.entries(failures))
    report.failureTotals[code]=(report.failureTotals[code]||0)+n;
  reservationSummary(out);
  assertViennaTransition(ledger,out);
  report.totals=Object.fromEntries(Object.entries(run).map(([k,n])=>[k,n+(report.totals?.[k]||0)]));
  report.recoveryTotals=Object.fromEntries(['attempted','successful'].map(k=>[k,report.recovery[k]+(report.recoveryTotals?.[k]||0)]));
  return out;
}

// Preserve the original candidate timestamps on unchanged evidence. Eligibility,
// weekday, terms and expiry still come from a fresh deterministic extraction.
export function stableDeals(row,previous,at) {
  const field=row.deals?'deals':'homepageDeals';
  if(!row[field]?.length || previous?.status!=='ok') return;
  row[field]=row[field].map(deal=>{
    const old=previous[field]?.find(d=>d.id===deal.id && d.url===deal.url && d.brand===deal.brand
      && d.evidence?.contentHash && d.evidence.contentHash===deal.evidence?.contentHash
      && d.title===deal.title && d.validUntil===deal.validUntil && d.validFrom===deal.validFrom && d.validOn===deal.validOn
      && d.evidence.weekdaySourceText===deal.evidence.weekdaySourceText
      && JSON.stringify(d.evidence.linkPath)===JSON.stringify(deal.evidence.linkPath)
      && d.evidence.recoveredHomepage===deal.evidence.recoveredHomepage
      && d.evidence.benefitKind===deal.evidence.benefitKind
      && (!d.evidence.weekdaySourceText || today(d.evidence.checkedAt,at))
      && JSON.stringify(d.evidence.directoryLead)===JSON.stringify(deal.evidence.directoryLead));
    return old && Date.parse(old.evidence.checkedAt)>=+at-7*86400000 && Date.parse(old.evidence.checkedAt)<=+at ? old : deal;
  });
}
