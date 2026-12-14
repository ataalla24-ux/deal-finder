import { createHash } from 'node:crypto';
import { merchantBenefitKind, sameResearchProof } from './vienna-merchant-discovery.js';
import { selectMerchantOfferPages } from './merchant-offer-discovery.js';
import { researchUrl, siteRestrictions } from './vienna-location-research.js';
import { siteHost, centrePagePlan } from './centre-merchant-pages.js';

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

export function mergeDaily(ledger,state,offerState,now) {
  if (ledger?.version!==1 || !object(ledger.websites) || !object(ledger.offers)
    || ('lastSlot' in ledger && (!Number.isSafeInteger(ledger.lastSlot) || ledger.lastSlot<0 || ledger.lastSlot>Math.floor(+now/hourMs)))
    || ('unconfirmed' in ledger && (!Array.isArray(ledger.unconfirmed) || ledger.unconfirmed.some(v=>typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v)))))
    throw Error('Invalid Vienna daily ledger');
  // Compare active refusals before combining rows. A newer observation in
  // one store must never erase the other store's unexpired host pause.
  const uncertain=new Set(ledger.unconfirmed), denied=new Set(), held=new Set();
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

export function dailyPlan({ledger,directory,homepageMerchants,state,offerState,now,sources,powerReport,inputs,research,confirmed}) {
  const localDay=day(now), slot=Math.floor(+now/hourMs);
  const localHour=Number(hour.format(now));
  if (slot===ledger.lastSlot) return {duplicate:true,tasks:[],report:ledger.report};
  const checks=inputs.checks||{};
  const rules=siteRestrictions(state,offerState,powerReport,now,checks,true);
  const recent=new Set(), touched=new Map(), unsafeHosts=new Set();
  for(const [url,row] of [...Object.entries(state),...Object.entries(offerState)].sort(byNewest)) {
    if(!researchUrl(url)) continue;
    if(!Number.isFinite(Date.parse(row?.checkedAt)) || Date.parse(row.checkedAt)>+now
      || (row.retryAt && !Number.isFinite(Date.parse(row.retryAt)))) unsafeHosts.add(siteHost(url));
    if(Date.parse(row.checkedAt)>+now-30*60000) recent.add(siteHost(url));
    if(today(row.checkedAt,now) && !touched.has(pathKey(url))) touched.set(pathKey(url),row);
  }
  const eligible=url=>researchUrl(url)===url && confirmed(url) && !unsafeHosts.has(siteHost(url)) && rules.available(url);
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
  const owners=new Set(), homes=[];
  const report={day:localDay,slot,urls:homepageMerchants.size,paths:groups.size,excluded,
    aliases:homepageMerchants.size-excluded-groups.size,ambiguous:0,otherCollector:0,held:0,
    checked:0,readable:0,remaining:0,offersDue:0};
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
    if(touched.has(key)) {
      report.checked++;
      if(touched.get(key).status==='ok') report.readable++;
      continue;
    }
    if(power.has(key) || (centre.managedPath(url) && !pinned)) { report.otherCollector++; continue; }
    if(!eligible(url) || (pinned && !research.allowed(url,pinned))) { report.held++; continue; }
    // Pin the reviewed tenant URL even for directory aliases. Never use an
    // alias or the centre catalogue to supply a different venue's identity.
    homes.push({url,homepageMerchant:owner,...(pinned?{pinnedFood:true}:{})});
  }
  const offers=selectMerchantOfferPages(directory,state,offerState,now,0,powerReport,[],{
    daily:true,allowPage:(url,m)=>owners.has(m.website) && eligible(url) && research.allowed(url,m)
      && !groups.has(pathKey(url)) && !touched.has(pathKey(url))
      && (!m.researchSource || sameResearchProof(m,state[m.website])),
  });
  const distinctOffers=[...new Map(offers.map(t=>[pathKey(t.url),centre.managedPath(t.url)?{...t,pinnedFood:true}:t])).values()];
  report.remaining=homes.length;
  report.offersDue=distinctOffers.length;
  const pending=[...homes,...distinctOffers];
  const parents=new Set(Object.values(offerState).flatMap(row=>row.status==='ok'
    && Date.parse(row.checkedAt)>=+now-8*86400000 ? (row.deals||[]).map(d=>d.evidence?.directoryLead?.website) : []));
  const load=new Map();
  for(const t of pending) load.set(siteHost(t.url),(load.get(siteHost(t.url))||0)+1);
  function rank(task) {
    const row=(task.merchant?offerState:state)[task.url];
    const kind=task.benefitKind||merchantBenefitKind(task.url);
    const priority=parents.has(task.url)&&!row?.coverageLinkEvidence?5:['happy-hour','promotion','lunch'].includes(kind)?4:
      task.merchant || /\/(?:aktionen|angebote|specials)\/?$/i.test(task.url)?3:signal(row)?2:task.homepageMerchant?.discoveryPriority?1:0;
    return {task,paths:load.get(siteHost(task.url)),priority,at:Date.parse(row?.checkedAt)||0};
  }
  // Distribute the remaining queue across the hours actually left. Missed
  // schedules increase the next shares, never beyond the bounded catch-up.
  const left=24-localHour;
  const fair=Math.ceil(pending.length/left);
  const cap=ledger.lastSlot?360:180;
  const limit=Math.min(cap,Math.max(fair,[...load.values()].filter(n=>n>=left).length));
  const ranked=pending.map(rank).sort((a,b)=>b.paths-a.paths || b.priority-a.priority || a.at-b.at || a.task.url.localeCompare(b.task.url));
  const used=new Set(recent),tasks=[];
  for(const {task} of ranked) {
    if(tasks.length>=limit) break;
    const host=siteHost(task.url);
    if(used.has(host)) continue;
    tasks.push(task);
    used.add(host);
  }
  report.selectedHomes=count(tasks);
  report.selectedOffers=tasks.length-report.selectedHomes;
  return {tasks,report,slot,localDay};
}

export function reserveDaily(ledger,plan,now) {
  const {slot,tasks,report,localDay}=plan;
  const history=ledger.report?.day===localDay ? ledger.previousDay : ledger.report;
  const totals=ledger.report?.day===localDay ? ledger.report.totals : {};
  return {...ledger,lastSlot:slot,reservedAt:now.toISOString(),previousDay:history,
    unconfirmed:[...(ledger.unconfirmed||[]),...tasks.map(task=>hash(siteHost(task.url)))],
    report:{...report,status:'reserved',totals}};
}

export function finishDaily(ledger,reservation,completed,state,offerState,metrics) {
  const out={...reservation,websites:{...ledger.websites},offers:{...ledger.offers},unconfirmed:ledger.unconfirmed||[]};
  const report=out.report={...reservation.report,status:'completed'};
  const run={runs:1,attempted:completed.length,successful:0,failed:0,blocked:0,conditional:metrics.conditional,
    identical:metrics.identical,parsed:0,offerChanges:0,reviewCandidates:0};
  for (const {url,merchant} of completed) {
    const row=(merchant?offerState:state)[url];
    (merchant?out.offers:out.websites)[url]=row;
    if(!merchant) { report.checked++; report.remaining--; }
    else report.offersDue--;
    if(row.status==='ok') {
      run.successful++;
      if(!merchant) report.readable++;
      if(!row.unchangedChecks && (row.deals||row.homepageDeals||[]).length) {
        run.offerChanges++;
        run.reviewCandidates+=(row.deals||row.homepageDeals).length;
      }
    } else {
      run.failed++;
      if(['access-paused','policy-deferred'].includes(row.failureKind)) run.blocked++;
    }
  }
  run.parsed=run.successful-run.conditional-run.identical;
  run.notStarted=report.selectedHomes+report.selectedOffers-run.attempted;
  report.run=run;
  report.unconfirmedHosts=out.unconfirmed.length;
  report.totals=Object.fromEntries(Object.entries(run).map(([k,n])=>[k,n+(report.totals?.[k]||0)]));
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
      && (!d.evidence.weekdaySourceText || today(d.evidence.checkedAt,at))
      && JSON.stringify(d.evidence.directoryLead)===JSON.stringify(deal.evidence.directoryLead));
    return old && Date.parse(old.evidence.checkedAt)>=+at-7*86400000 && Date.parse(old.evidence.checkedAt)<=+at ? old : deal;
  });
}
