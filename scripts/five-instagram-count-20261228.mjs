import {discoveryProcessingSummary} from './discovery-work.mjs';
import {loadDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {metaWorkSummary} from '../scraper/instagram-work-routing.js';
import assert from 'node:assert/strict';
globalThis.fetch=()=>{throw Error('offline')};
const now=new Date(),key=r=>discoveryReceiptKey(r.key,r.version);
function position(root,source) {
 const s=loadDiscoveryState(source,{root});
 const excluded=new Set('age-window-unreviewed version-changed superseded-version review-window-ended historical-current-proof-required metadata-missing'.split(' '));
 const arch=archivedCollectorRows(source,s);
 const rows=s.queue.filter(r=>!excluded.has(r.reason)&&!r.parked&&!arch.has(r));
 const summary=discoveryProcessingSummary(source,s,now);
 assert.equal(rows.length,summary.counts.openOperational);
 assert.equal(summary.counts.invalidRecords,0);
 assert.equal(summary.counts.duplicateOpen,0);
 if(source==='meta-instagram')assert.ok(summary.balanceStatus==='balanced');
 return {rows,summary,s};
}
function postCodes(rows,field) {
 const codes=new Set();let missing=0;
 for(const r of rows) {
   try {
     const u=new URL(r.item?.[field]);
     const m=u.pathname.match(/^\/(?:[A-Za-z0-9._]+\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]+)\/?$/);
     if(!m || !/^(?:www\.|m\.)?instagram\.com$/i.test(u.hostname))throw Error();
     codes.add(m[1]);
   } catch {missing++;}
 }
 return {codes,missing};
}
function crossCheck(){
 const meta=position('.', 'meta-instagram');
 const ai=position('.', 'instagram-ai');
 const posts=meta.rows.filter(r=>r.kind!=='ad');
 const m=postCodes(posts,'permalink'),a=postCodes(ai.rows,'url');
 const rest={};
 for (const source of ['wien-combined','food-providers']) {
   const s=loadDiscoveryState(source,{root:'.'});
   const info=discoveryProcessingSummary(source,s,now);
   rest[source]={open:info.counts.openOperational,duplicate:info.counts.duplicateOpen,invalid:info.counts.invalidRecords};
 }
 const overlap=[...m.codes].filter(x=>a.codes.has(x)).length;
 const aiReasons={};
 for(const r of ai.rows) {
   const reason=['model-pending','web-access-paused','original-needed','evidence-recheck','verification-required','model-receipt-pending'].includes(r.reason)?r.reason:'other';
   aiReasons[reason]=(aiReasons[reason]||0)+1;
 }
 const current=new Map(meta.s.queue.map(r=>[key(r),r]));
 const old=position('frozen','meta-instagram').rows;
 const visible=new Set(meta.rows.map(key));
 const moved={};
 for(const r of old){
   const k=key(r);
   if(visible.has(k))continue;
   const dest=current.get(k);
   const name=['version-changed','metadata-missing','review-window-ended','age-window-unreviewed','historical-current-proof-required','superseded-version'].includes(dest?.reason)?dest.reason:dest?.parked?'parked':'other';
   moved[name]=(moved[name]||0)+1;
 }
 return {at:now,active:meta.rows.length,openInstagramAI:ai.rows.length,aiReasons,openMetaPosts:posts.length,
   metaCodes:m.codes.size,aiCodes:a.codes.size,unknownMeta:m.missing,unknownAI:a.missing,
   overlap,distinctCodes:new Set([...m.codes,...a.codes]).size,moved,rest};
}
try{console.log('AUDIT',JSON.stringify(crossCheck()));}catch{console.error('Aggregate check failed');process.exitCode=1;}
