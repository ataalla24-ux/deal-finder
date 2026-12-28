// Diagnostic only. No queue operation or terminal-decision path.
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
globalThis.fetch=()=>{throw Error('offline');};
const at=path=>pathToFileURL(resolve('scraper',path+'.js')).href;
const {parseExpiryShape}=await import(at('expiry-utils'));
const {extractActiveOfferWindow,hasRecurringOfferSchedule,hasRecurringWeekdaySchedule}=await import(at('instagram-ai-validity-utils'));
const {discoveryContentHash:hash,discoveryReceiptKey:token,loadDiscoveryState}=await import(at('discovery-work-state'));
const {archivedCollectorRows}=await import(at('discovery-collector-state'));
const {originalAdItem,historicalGraphRecord}=await import(at('instagram-media-checkpoint'));
const {needsSettlement}=await import(at('discovery-archive'));
const fields=['ad_creative_bodies','ad_creative_link_titles','ad_creative_link_descriptions','ad_creative_link_captions'];
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const inc=(x,k)=>x[k]=(x[k]||0)+1;
function completeCreative(i){
 return /^\d+$/.test(i?.id)&&Array.isArray(i.publisher_platforms)&&i.publisher_platforms.some(p=>['facebook','instagram'].includes(String(p).toLowerCase()))&&
 fields.every(k=>i[k]==null || Array.isArray(i[k])&&i[k].every(s=>typeof s==='string'&&s.length<=1800))&&
 fields.slice(0,2).some(k=>i[k]?.some(s=>s.trim()))&&fields.flatMap(k=>i[k]||[]).join('\n').length<=6000;
}
const datePattern=/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/g;
const endPattern=/\b(?:aktion|angebot|rabatt|gutschein|coupon|deal|offer|promotion)\s+(?:(?:ist\s+)?(?:nur\s+)?(?:noch\s+)?g[üu]ltig\s+bis|endet\s+am|(?:nur\s+)?bis|valid\s+until)\s+(\d{1,2}\.\d{1,2}\.20\d{2})\b/i;
export function deadline(text,referenceDate,now){
 if(!text.trim()||!(Date.parse(referenceDate)<=+now)||text.length>6000)return 'incomplete';
 const dates=[...text.matchAll(datePattern)],explicit=endPattern.exec(text);
 if(!dates.length)return 'noFullDate';
 if(!explicit)return 'noOfferDeadline';
 if(dates.length!==1||hasRecurringOfferSchedule(text)||hasRecurringWeekdaySchedule(text)||/verläng|stattdessen|ab\s+(?:dem|heute|morgen|sofort|\d)|auch danach|weiterhin|unbefrist|extended|gültig ab|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|[.…]{3}/i.test(text))return 'ambiguous';
 const [,d,m,y]=dates[0],day=y+'-'+m.padStart(2,'0')+'-'+d.padStart(2,'0');
 const iso=new Date(day+'T23:59:59.999Z');
 if(!Number.isFinite(+iso)||iso.toISOString().slice(0,10)!==day||!(Date.parse(referenceDate)<=+iso&&+iso<+now))return 'invalidOrNotEnded';
 const shape=parseExpiryShape(text,{now,contextText:text,referenceDate,timeZone:'Europe/Vienna'});
 const window=extractActiveOfferWindow(text,{now,pubDate:referenceDate});
 if(!window?.endDate||+window.endDate!==+iso||shape?.confidence!=='high'||shape?.kind!=='end'||shape.validUntil!==day)return 'disagreement';
 return 'strictPastOfferDeadlineHint';
}
export function check(rows,state,now){
 const out={ads:{},hashtags:{}};
 for(const r of rows){
   const ad=r.kind==='ad';if(ad?!['missing-vienna-evidence','missing-vienna-redemption-evidence','non-food-ad'].includes(r.reason):r.reason!=='media-or-evidence-missing'||r.context?.sourceType!=='hashtag')continue;
   const o=ad?out.ads:out.hashtags,t=token(r.key,r.version);
   inc(o,'total');
   if(r.parked||r.model||r.evidence||r.historicalMedia||r.deal||r.retainedCandidate||r.revisedCandidate||r.mediaRetry||needsSettlement(r)||
      state.receiptPending?.includes(t)||state.receipts?.[t]||state.inFlight&&token(state.inFlight.key,state.inFlight.version)===t||state.outbox?.some(s=>token(s.key,s.version)===t)){inc(o,'protected');continue;}
   const i=ad?originalAdItem(r):r.item;
   const id=ad?{key:digest(['ad',i.id]),version:hash(i)}:historicalGraphRecord(r);
   if(id.key!==r.key||id.version!==r.version){inc(o,'mismatch');continue;}
   if(ad?!completeCreative(i):(!i.caption||i.caption.length>4000)){inc(o,'incomplete');continue;}
   if(ad&&fields.some(f=>i[f]?.length>1)){inc(o,'multiVariant');continue;}
   const text=ad?fields.flatMap(f=>i[f]||[]).join('\n'):i.caption;
   const ref=ad?i.ad_delivery_start_time||i.ad_creation_time:i.timestamp;
   inc(o,deadline(text,ref,now));
 }
 return out;
}
export function inspect(){
 const src='meta-instagram',state=loadDiscoveryState(src,{root:'frozen'}),arch=archivedCollectorRows(src,state);
 return check(state.queue.filter(r=>!arch.has(r)&&!r.parked),state,new Date());
}
if(import.meta.url===pathToFileURL(process.argv[1]).href){
 try{console.log('AUDIT',JSON.stringify(inspect()));}catch{console.error('Aggregate check failed');process.exitCode=1;}
}
