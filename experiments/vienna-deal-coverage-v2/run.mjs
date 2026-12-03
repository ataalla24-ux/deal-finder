import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {catalog,rotation,buildInstagramRoster,merchantUrl} from './catalog.mjs';
import {createReader} from './network.mjs';
import {readWebMerchant,reviewInstagram,reviewResults} from './signals.mjs';
import {viennaDay} from '../vienna-official-deals-v2/offers.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const read=f=>fs.readFile(path.join(root,f),'utf8').then(JSON.parse);
let pages=40,out,stateFile;
const daily=process.env.FREEFINDER_V2_DAILY==='1';
for(let i=2;i<process.argv.length;i++){
 const a=process.argv[i],v=process.argv[++i];
 if(a==='--pages'&&/^\d{1,3}$/.test(v)&&+v<=300&&+v>=1)pages=+v;
 else if(a==='--out'&&v)out=path.resolve(v);
 else if(a==='--state'&&v)stateFile=path.resolve(v);
 else throw Error('Use --pages 1..300 and/or --out <new file>');
}
const at=new Date(),day=viennaDay(at);
let state={};
if(stateFile){
 try{state=JSON.parse(await fs.readFile(stateFile,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
}
if(daily&&state.lastDailyDay===day){ console.log(JSON.stringify({mode:'review-only',status:'daily-run-already-completed',localDay:day}));process.exit(0); }
const [directory,registry,snapshot,legacyState,live,pending]=await Promise.all([
 'reviews/vienna-merchant-directory.json','docs/instagram-merchant-registry.json','docs/instagram-graph-post-evidence.json',
 'reviews/vienna-merchant-website-state.json','docs/deals.json','docs/deals-pending-all.json',
].map(read));
const known=[...live.deals,...pending.deals], webCatalog=catalog(directory);
const recentHosts=new Set(Object.entries(legacyState).filter(([,v])=>+at-Date.parse(v.checkedAt)>=0&&+at-Date.parse(v.checkedAt)<3*864e5)
 .map(([url])=>{try{return new URL(url).hostname.replace(/^www\./,'')}catch{return ''}}));
const knownOfferLinks=new Map();
for(const [url,s] of Object.entries(legacyState)){
  try{
    if(s.status!=='ok')continue;
    const origin=new URL(url), key=origin.hostname.replace(/^www\./,'');
    for(const href of s.offerUrls||[]){
      const link=merchantUrl(href);
      if(!link||link===url||new URL(link).origin!==origin.origin||!/(?:angebote?|aktionen?|specials?|mittagstisch|news|aktuelles|wochenkarte|gutscheine?)/i.test(new URL(link).pathname))continue;
      if(!knownOfferLinks.has(key))knownOfferLinks.set(key,link);
    }
  }catch{}
}
const eligible=webCatalog.filter(x=>!recentHosts.has(x.key));
const focused=rotation(eligible.filter(x=>knownOfferLinks.has(x.key)),day,Math.max(1,Math.floor(pages*.35))).map(x=>{
 const href=knownOfferLinks.get(x.key);
 return new URL(href).origin===new URL(x.url).origin?{...x,url:href}:x;
});
const used=new Set(focused.map(x=>x.key));
const broad=rotation(eligible.filter(x=>!used.has(x.key)),day,Math.ceil(pages*1.2)-focused.length);
const targets=[...focused,...broad], first=targets.slice(0,Math.ceil(pages*.86));
const {read:page,metrics,cooldowns}=createReader({targets,limit:pages,cooldowns:state.cooldowns});
const errors={}, held=[], found=[], links=[];
async function visit(t,url,discover){
 const response=await page(url);
 if(!response.text){const category=String(response.reason||'unavailable').split(/\s/)[0];errors[category]=(errors[category]||0)+1;return;}
 const result=readWebMerchant(response.text,t,url,at);
 if(result.row)found.push(result.row);
 if(result.held)held.push({...result.held,url,brand:t.brand});
 if(discover&&result.next[0])links.push({t,url:result.next[0]});
}
async function batches(rows,work){
 let k=0;
 await Promise.all(Array.from({length:Math.min(16,rows.length)},async()=>{
   while(k<rows.length){const one=rows[k++];await work(one);}
 }));
}
await batches(first,t=>visit(t,t.url,true));
await batches(links.sort((a,b)=>a.t.key.localeCompare(b.t.key)).slice(0,Math.ceil(pages*.17)),x=>visit(x.t,x.url,false));
await batches(targets.slice(first.length),t=>metrics.pageRequests<pages?visit(t,t.url,false):undefined);
const ig=reviewInstagram(buildInstagramRoster(directory,registry),snapshot,{known,at});
const screened=reviewResults([...found,...ig.rows],known,at);
const {rows,held:igHeld,...instagram}=ig;
const report={schemaVersion:1,mode:'review-only',generatedAt:at.toISOString(),localDay:day,
  comparedKnownRows:known.length,comparison:'checked-out App feed and shared pending list; private inbox excluded',
  web:{configuredPageLimit:pages,catalogDomains:webCatalog.length,legacyRecentlyCheckedDomainsExcluded:webCatalog.length-eligible.length,
    entryTargets:targets.length,focusedOfferEntries:focused.length,offerLinksDiscovered:links.length,...metrics,errors},
  instagram:{mode:'existing-evidence-read-only',...instagram},
  candidates:screened.candidates,duplicates:screened.duplicates,
  held:[...screened.held,...held,...igHeld],skipped:screened.skipped};
const content=JSON.stringify(report,null,2)+'\n';
if(out) await fs.writeFile(out,content,{flag:'wx'});
if(stateFile){
 const temp=stateFile+'.tmp';
 await fs.writeFile(temp,JSON.stringify({cooldowns,lastDailyDay:daily?day:state.lastDailyDay||null})+'\n',{mode:0o600});
 await fs.rename(temp,stateFile);
}
console.log(content);
