import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {catalog,coverageRotation,coverageDistrict,coverageCategory,districtCodes,buildInstagramRoster,merchantUrl} from './catalog.mjs';
import {createReader} from './network.mjs';
import {readWebMerchant,reviewInstagram,reviewResults} from './signals.mjs';
import {viennaDay} from '../vienna-official-deals-v2/offers.mjs';
import {merchantFailureDueAt} from '../../scraper/merchant-source-recovery.js';
import {sourceFailureFields} from '../../scraper/source-http-policy.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const read=f=>fs.readFile(path.join(root,f),'utf8').then(JSON.parse);
const DAY=864e5;
const recentlyRead=(value,now)=>{
  const age=+now-Date.parse(value);
  return age>=0&&age<3*DAY;
};
const hostname=value=>{try{return new URL(value).hostname.replace(/^www\./,'');}catch{return '';}};
const pageKey=value=>{
  const url=merchantUrl(value);
  return url?hostname(url)+new URL(url).pathname.replace(/\/$/,''):'';
};
const accessStatus=new Set([401,403,429,503]);
const failureLabel=reason=>/^(?:robots-http-\d{3}|http-\d{3}|known-cooldown|host-paused|robots-disallowed|non-public-dns|dns-timeout|page-limit|outside-allowed-url|outside-registry-host|challenge-page|non-html|body-limit|timeout)$/.test(reason)
  ? reason : 'transport-or-availability';

function priorWebsiteChecks(homepages,offerPages,powerReport,now) {
  const recent=new Set(), heldHosts=new Set(), heldUrls=new Set(), offerLinks=new Map();
  for(const [url,row] of Object.entries(homepages)){
    const host=hostname(url);
    if(!host||!row)continue;
    if(Date.parse(row.retryAt)>+now||row.status==='deferred'&&merchantFailureDueAt(row,true)>+now){
      heldHosts.add(host);
      continue;
    }
    if(recentlyRead(row.checkedAt,now)){
      if(row.status==='ok')recent.add(host);
      else if(row.status!=='deferred')heldHosts.add(host);
    }
    if(row.status!=='ok')continue;
    for(const raw of row.offerUrls||[]){
      const link=merchantUrl(raw);
      if(!link||link===url||new URL(link).origin!==new URL(url).origin
        || !/(?:angebote?|aktionen?|specials?|mittagstisch|news|aktuelles|wochenkarte|gutscheine?)/i.test(new URL(link).pathname))continue;
      if(!offerLinks.has(host))offerLinks.set(host,link);
    }
  }
  for(const [url,row] of Object.entries(offerPages)){
    if(!row||!(Date.parse(row.retryAt)>+now||row.status==='deferred'&&merchantFailureDueAt(row,false)>+now))continue;
    const link=pageKey(url);
    if(link)heldUrls.add(link);
    if(accessStatus.has(sourceFailureFields({message:row.reason,httpStatus:row.httpStatus}).httpStatus))heldHosts.add(hostname(url));
  }
  for(const source of powerReport.sources||[]){
    if(['access-denied','rate-limited'].includes(source.cooldown?.reason)&&Date.parse(source.cooldown.nextRetryAt)>+now)
      heldHosts.add(hostname(source.url));
    for(const [url,hold] of Object.entries(source.pageCooldowns||{})){
      const link=pageKey(url);
      if(link&&Date.parse(hold?.nextRetryAt)>+now)heldUrls.add(link);
    }
  }
  return {recent,heldHosts,heldUrls,offerLinks};
}

function webCoverage(directory,webCatalog,targets,history,observations,candidates) {
  const districts=new Map([...districtCodes,'unknown','multi-district'].map(code=>[code,{}]));
  const categories=new Map([['unknown',{}]]),districtCategories=new Map();
  const add=(district,category,key)=>{for(const [group,name] of [[districts,district],[categories,category],[districtCategories,district+'/'+category]]){
    const row=group.get(name)||{};
    row[key]=(row[key]||0)+1;
    group.set(name,row);
  }};
  let unknownDistrictRows=0,rowsWithoutEligibleWebsite=0;
  for(const item of directory.merchants||[]){
    const district=coverageDistrict(item.postcode),category=coverageCategory(item.kind);
    add(district,category,'directoryRows');
    if(district==='unknown')unknownDistrictRows++;
    if(!merchantUrl(item.website)){rowsWithoutEligibleWebsite++;add(district,category,'withoutEligibleWebsiteRows');}
  }
  for(const {district,category,key,ambiguousBusiness} of webCatalog){
    add(district,category,'catalogDomains');
    if(ambiguousBusiness)add(district,category,'ambiguousBusinessDomains');
    add(district,category,history[key]?.lastSuccessfulAt?'domainsReadByPilot':'domainsWithoutSuccessfulPilotRead');
  }
  for(const {district,category} of targets)add(district,category,'plannedDomains');
  for(const {target:{district,category},attempted,readable,offer,held} of observations){
    add(district,category,attempted?'attemptedPages':'notRequestedPages');
    if(readable)add(district,category,'readablePages');
    if(attempted&&!readable)add(district,category,'unreadableAttemptedPages');
    if(readable&&!offer&&!held)add(district,category,'readableWithoutOfferSignal');
    if(offer)add(district,category,'possibleOffers');
    if(held)add(district,category,'heldSignals');
  }
  for(const candidate of candidates){
    if(candidate.coverage) add(candidate.coverage.district,candidate.coverage.category,'reviewCandidates');
  }
  const zeros={directoryRows:0,withoutEligibleWebsiteRows:0,catalogDomains:0,ambiguousBusinessDomains:0,domainsReadByPilot:0,
    domainsWithoutSuccessfulPilotRead:0,plannedDomains:0,attemptedPages:0,notRequestedPages:0,
    readablePages:0,unreadableAttemptedPages:0,readableWithoutOfferSignal:0,possibleOffers:0,heldSignals:0,reviewCandidates:0};
  const format=group=>Object.fromEntries([...group].sort(([a],[b])=>a.localeCompare(b))
    .map(([key,row])=>[key,{...zeros,...row}]));
  return {denominator:'Directory rows and planned website domains. Only admitted requests and readable response bodies count as actual observations. Shared domains are grouped separately.',
    unknownDistrictRows,rowsWithoutEligibleWebsite,districts:format(districts),categories:format(categories),districtCategories:format(districtCategories)};
}

async function batches(rows,work){
  let k=0;
  await Promise.all(Array.from({length:Math.min(16,rows.length)},async()=>{
    while(k<rows.length){const one=rows[k++];await work(one);}
  }));
}

export async function runCoverage({directory,registry,snapshot,legacyState={},offerState={},powerReport={},known=[],
  at=new Date(),pages=40,state={},daily=false,readerFactory=createReader}){
  const day=viennaDay(at);
  if(daily&&state.lastDailyDay===day)return {state,report:{mode:'review-only',status:'daily-run-already-completed',localDay:day}};
  if(!Number.isInteger(pages)||pages<1||pages>300)throw Error('bad-page-budget');
  const webCatalog=catalog(directory),prior=priorWebsiteChecks(legacyState,offerState,powerReport,at);
  const oldCooldowns=Object.fromEntries(Object.entries(state.cooldowns||{}).filter(([,until])=>Number.isFinite(until)&&until>+at));
  const pausedHosts=new Set(Object.keys(oldCooldowns).map(host=>host.replace(/^www\./,'')));
  const history=Object.fromEntries(webCatalog.flatMap(({key})=>state.visits?.[key]?[ [key,{...state.visits[key]}] ]:[]));
  const ownRecent=new Set(webCatalog.filter(({key})=>recentlyRead(history[key]?.lastSuccessfulAt,at)).map(({key})=>key));
  const onHold=t=>prior.heldHosts.has(t.key)||pausedHosts.has(t.key)||prior.heldUrls.has(pageKey(t.url));
  const eligible=webCatalog.filter(t=>!prior.recent.has(t.key)&&!ownRecent.has(t.key)&&!onHold(t));
  const focused=coverageRotation(eligible.filter(t=>prior.offerLinks.has(t.key)&&!prior.heldUrls.has(pageKey(prior.offerLinks.get(t.key)))),
    day,Math.max(1,Math.floor(pages*.35)),history).map(x=>{
    const href=prior.offerLinks.get(x.key);
    return new URL(href).origin===new URL(x.url).origin?{...x,url:href}:x;
  });
  const used=new Set(focused.map(x=>x.key));
  const broad=coverageRotation(eligible.filter(x=>!used.has(x.key)),day,Math.ceil(pages*1.2)-focused.length,history);
  const targets=[...focused,...broad], first=targets.slice(0,Math.ceil(pages*.86));
  const {read:page,metrics,cooldowns}=readerFactory({targets,limit:pages,cooldowns:oldCooldowns});
  const errors={}, held=[], found=[], links=[], observations=[], visitedUrls=new Set();
  async function visit(t,url,discover){
    if(visitedUrls.has(url)||prior.heldUrls.has(pageKey(url)))return;
    visitedUrls.add(url);
    const response=await page(url);
    const attempted=response.pageAttempted===true;
    const readable=attempted&&typeof response.text==='string'&&Boolean(response.text.trim());
    const observation={target:t,attempted,readable,offer:false,held:false};
    observations.push(observation);
    if(attempted)history[t.key]={...history[t.key],lastAttemptAt:at.toISOString(),lastAttemptUrl:url};
    if(!readable){
      const reason=failureLabel(response.reason);
      errors[reason]=(errors[reason]||0)+1;
      return;
    }
    history[t.key]={...history[t.key],lastSuccessfulAt:at.toISOString(),lastSuccessfulUrl:url};
    const result=readWebMerchant(response.text,t,url,at);
    observation.offer=Boolean(result.row);
    observation.held=Boolean(result.held);
    if(result.row)found.push(result.row);
    if(result.held)held.push({...result.held,url,brand:t.ambiguousBusiness?null:t.brand});
    if(discover&&result.next[0]&&!prior.heldUrls.has(pageKey(result.next[0])))links.push({t,url:result.next[0]});
  }
  await batches(first,t=>visit(t,t.url,true));
  await batches(links.sort((a,b)=>a.t.key.localeCompare(b.t.key)).slice(0,Math.ceil(pages*.17)),x=>visit(x.t,x.url,false));
  await batches(targets.slice(first.length),t=>metrics.pageRequests<pages?visit(t,t.url,false):undefined);
  const ig=reviewInstagram(buildInstagramRoster(directory,registry),snapshot,{known,at});
  const screened=reviewResults([...found,...ig.rows],known,at);
  const {rows,held:igHeld,...instagram}=ig;
  const report={schemaVersion:2,mode:'review-only',generatedAt:at.toISOString(),localDay:day,
    comparedKnownRows:known.length,comparison:'checked-out App feed and shared pending list; private inbox excluded',
    web:{configuredPageLimit:pages,catalogDomains:webCatalog.length,ambiguousBusinessDomains:webCatalog.filter(t=>t.ambiguousBusiness).length,
      legacyRecentlyCheckedDomainsExcluded:webCatalog.filter(t=>prior.recent.has(t.key)).length,
      pilotRecentlyReadDomainsExcluded:ownRecent.size,
      legacyExclusionBasis:'Recent legacy status ok, including unchanged validators where used. Pilot read counts use this pilot’s actual response bodies.',
      domainsWithKnownPause:webCatalog.filter(onHold).length,
      entryTargets:targets.length,focusedOfferEntries:focused.length,offerLinksDiscovered:links.length,...metrics,errors,
      coverage:webCoverage(directory,webCatalog,targets,history,observations,screened.candidates)},
    instagram:{mode:'existing-evidence-read-only',...instagram},
    candidates:screened.candidates,duplicates:screened.duplicates,
    held:[...screened.held,...held,...igHeld],skipped:screened.skipped};
  const mergedCooldowns={...oldCooldowns};
  for(const [host,until] of Object.entries(cooldowns))mergedCooldowns[host]=Math.max(mergedCooldowns[host]||0,until);
  return {report,state:{cooldowns:mergedCooldowns,visits:history,lastDailyDay:daily?day:state.lastDailyDay||null}};
}

export async function verifyNewReportPath(out,stateFile){
  if(!out)return;
  if(out===stateFile)throw Error('Report and state need different files');
  const exists=await fs.lstat(out).then(()=>true,error=>{
    if(error.code!=='ENOENT')throw error;
    return false;
  });
  if(exists)throw Object.assign(Error('Review report already exists'),{code:'EEXIST'});
}

export async function saveCoverageResult(result,{out,stateFile,priorDailyDay=null}={}){
  const content=JSON.stringify(result.report,null,2)+'\n';
  let reportSaved=false;
  try{
    if(out){
      const temp=out+'.tmp-'+randomUUID();
      await fs.writeFile(temp,content,{flag:'wx',mode:0o600});
      try{await fs.link(temp,out);}finally{await fs.unlink(temp);}
    }
    reportSaved=true;
  }finally{
    if(stateFile){
      const state=reportSaved?result.state:{...result.state,lastDailyDay:priorDailyDay};
      const temp=stateFile+'.tmp-'+randomUUID();
      await fs.writeFile(temp,JSON.stringify(state)+'\n',{flag:'wx',mode:0o600});
      try{await fs.rename(temp,stateFile);}finally{await fs.rm(temp,{force:true});}
    }
  }
  return content;
}

async function main(){
  let pages=40,out,stateFile;
  const daily=process.env.FREEFINDER_V2_DAILY==='1';
  for(let i=2;i<process.argv.length;i++){
    const a=process.argv[i],v=process.argv[++i];
    if(a==='--pages'&&/^\d{1,3}$/.test(v)&&+v<=300&&+v>=1)pages=+v;
    else if(a==='--out'&&v)out=path.resolve(v);
    else if(a==='--state'&&v)stateFile=path.resolve(v);
    else throw Error('Use --pages 1..300 and/or --out <new file>');
  }
  const at=new Date();
  let state={};
  if(stateFile){
    try{state=JSON.parse(await fs.readFile(stateFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  }
  await verifyNewReportPath(out,stateFile);
  if(daily&&state.lastDailyDay===viennaDay(at)){
    const report={mode:'review-only',status:'daily-run-already-completed',localDay:viennaDay(at)};
    console.log(await saveCoverageResult({report},{out}));
    return;
  }
  const [directory,registry,snapshot,legacyState,offerState,powerReport,live,pending]=await Promise.all([
    'reviews/vienna-merchant-directory.json','docs/instagram-merchant-registry.json','docs/instagram-graph-post-evidence.json',
    'reviews/vienna-merchant-website-state.json','reviews/vienna-merchant-offer-state.json','docs/power-scraper-report.json',
    'docs/deals.json','docs/deals-pending-all.json',
  ].map(read));
  const result=await runCoverage({directory,registry,snapshot,legacyState,offerState,powerReport,
    known:[...live.deals,...pending.deals],at,pages,state,daily});
  console.log(await saveCoverageResult(result,{out,stateFile,priorDailyDay:state.lastDailyDay}));
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await main();
