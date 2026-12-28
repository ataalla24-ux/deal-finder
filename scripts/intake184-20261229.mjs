import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as eq} from 'node:util';
const at=path=>pathToFileURL(resolve('scraper',path+'.js')).href;
const read=(dir,name,sha)=>{
 const b=readFileSync(resolve(dir,'docs',name+'.json'));
 if(sha && createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex')!==sha)throw Error('snapshot drift');
 return JSON.parse(b).deals;
};
const inc=(d,k)=>d[k]=(d[k]||0)+1;
const snapshot=(dir,a,b)=>({live:read(dir,'deals',a),pending:read(dir,'deals-pending-all',b)});
export function compare(rows,current,intake,{known,key,hash}){
 const out={all:0};
 for(const r of rows){
   const why=r.reason;
   if(!['already-live','already-queued-in-slack'].includes(why))continue;
   const d=r.item?.sourceDeal,x=out[why]??={};
   inc(out,'all');inc(x,'all');
   if(!(Date.parse(r.firstSeenAt)>=Date.parse('2026-12-28T20:39:29Z')&&Date.parse(r.firstSeenAt)<Date.parse('2026-12-28T20:40:46Z'))){inc(x,'outsideWindow');continue;}
   if(!d?.id||!d.title||!d.description||!r.key||key(d.url)!==r.key||key(r.item.url)!==r.key||!/^\d{10}\.\d{6}$/.test(d.slackTs)||r.model){inc(x,'unbound');continue;}
   const find=data=>{
     const list=[...data.live,...data.pending].filter(t=>t.id===d.id&&key(t.url)===r.key&&t.slackTs===d.slackTs);
     return list.length===1&&known(data,new Date(r.firstSeenAt)).get(r.key)===why?list[0]:null;
   };
   const now=find(current),old=find(intake);
   if(now&&hash(now)===hash(d)){inc(x,'current');continue;}
   if(!old){inc(x,'intakeMissing');continue;}
   if(hash(old)===hash(d)){
     inc(x,'intakeOnly');if(now)inc(x,'intakeOnlyCurrentIdentity');continue;
   }
   inc(x,'intakeDifferent');
   const extra=Object.keys(d).filter(k=>!(k in old));
   const keys=new Set(['title','description','price','discount','address','conditions','distance','validOn','validFrom','validUntil','expires','viennaEvidence','brand','caption','originalCaption','metaGraphCaption','sourcePublishedAt','sourceKey','sourceLabel','file','signature','stableSignature','alternateSignature','hasViennaSignal','hasFoodDrinkSignal','hasPromoSignal','withUrl','ageDays','isFresh1d','isFresh7d','clusterSize','sharedAcrossSources','sharedSourceKeys']);
   for (const k of new Set([...Object.keys(d),...Object.keys(old)]))if(!eq(d[k],old[k]))inc(x.changed??={},keys.has(k)?k:'other');
   if(hash(old)===hash(Object.fromEntries(Object.entries(d).filter(([k])=>!extra.includes(k)))))inc(x,'onlyAdditionalFields');
 }
 return out;
}
export async function inspect(){
 globalThis.fetch=()=>{throw Error('offline');};
 const {loadDiscoveryState}=await import(at('discovery-work-state')),{archivedCollectorRows}=await import(at('discovery-collector-state'));
 const {knownInstagramPosts:known}=await import(at('instagram-ai-agent'));
 const {canonicalInstagramPostKey:key}=await import(at('deal-evidence-utils')),{discoveryCandidateHash:hash}=await import(at('discovery-work-handoff'));
 const src='instagram-ai',state=loadDiscoveryState(src,{root:'frozen'}),arch=archivedCollectorRows(src,state);
 const rows=state.queue.filter(r=>!arch.has(r)&&!r.parked);
 const current=snapshot('.'),intake=snapshot('intake','b090c4462c1c96f949a9d3ec12be8c3332dbee8c','e88cc3648dea5c83c51e25b443f2b2b653835a32');
 const out={intake:compare(rows,current,intake,{known,key,hash})};
 return out;
}
if(import.meta.url===pathToFileURL(process.argv[1]).href){
 try{console.log('AUDIT',JSON.stringify(await inspect()));}catch{console.error('Aggregate check failed');process.exitCode=1;}
}
