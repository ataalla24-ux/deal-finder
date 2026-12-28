import {discoveryProcessingSummary} from './discovery-work.mjs';
import {loadDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {metaWorkSummary} from '../scraper/instagram-work-routing.js';
import assert from 'node:assert/strict';
globalThis.fetch=()=>{throw Error('offline')};
const now=new Date(),key=r=>discoveryReceiptKey(r.key,r.version);
function position(root) {
 const source='meta-instagram',s=loadDiscoveryState(source,{root});
 const excluded=new Set('age-window-unreviewed version-changed superseded-version review-window-ended historical-current-proof-required metadata-missing'.split(' '));
 const arch=archivedCollectorRows(source,s);
 const rows=s.queue.filter(r=>!excluded.has(r.reason)&&!r.parked&&!arch.has(r));
 const summary=discoveryProcessingSummary(source,s,now);
 assert.equal(rows.length,summary.counts.openOperational);
 assert.equal(summary.counts.invalidRecords,0);
 assert.equal(summary.counts.duplicateOpen,0);
 if(root!=='earlier')assert.ok(summary.balanceStatus==='balanced');
 return {rows,summary,s};
}
function check(){
 const atStart=position('frozen'),end=position('.');
 const initial=new Set(atStart.rows.map(key));
 assert.equal(initial.size,113);
 const {s,rows,summary}=end;
 const pending=new Set(s.receiptPending||[]);
 if(s.inFlight)pending.add(key(s.inFlight));
 const hold=r=>pending.has(key(r));
 const matched=rows.filter(r=>initial.has(key(r)));
 const newRows=rows.filter(r=>!initial.has(key(r)));
 const similar=new Set(rows.map(r=>r.key));
 const still=new Set(matched.map(key));
 const closed={};
 const q=new Map(s.queue.map(r=>[key(r),r])),box=new Set(s.outbox.map(key));
 for (const r of atStart.rows) {
   const k=key(r);
   if(still.has(k))continue;
   const dest=similar.has(r.key)?'differentVersion':q.has(k)?'otherQueue':box.has(k)?'delivery':
     s.decisions[k]?.status==='excluded'?'excluded':s.receipts?.[k]?'receipt':'other';
   closed[dest]=(closed[dest]||0)+1;
 }
 const actualPosts=rows.filter(r=>r.kind!=='ad');
 const earlier=new Set(position('earlier').rows.map(key));
 assert.equal(earlier.size,104);
 for(const id of earlier)assert.ok(initial.has(id));
 const openEarlier=rows.filter(r=>earlier.has(key(r)));
 const postGroups=metaWorkSummary(actualPosts,now,hold);
 const wasIn=new Map(atStart.s.queue.map(r=>[key(r),r]));
 const oldOutbox=new Set(atStart.s.outbox.map(key));
 const origins={};
 for(const r of newRows){
   const k=key(r),prev=wasIn.get(k);
   const from=prev?prev.parked?'parked':prev.historicalMedia?'historicalMedia':'otherQueue':
     oldOutbox.has(k)?'priorDelivery':atStart.s.decisions?.[k]?'priorDecision':
     Date.parse(r.firstSeenAt)<Date.parse('2026-12-28T22:22:50Z')?'seenBefore':'newVersion';
   origins[from]=(origins[from]||0)+1;
 }
 const out={at:now,original:initial.size,active:summary.counts.openOperational,origins,postGroups,
   earlier:{original:earlier.size,stillOpen:openEarlier.length},
   before:{posts:atStart.rows.filter(r=>r.kind!=='ad').length,ads:atStart.rows.filter(r=>r.kind==='ad').length},
   historical:summary.counts.openHistorical,blocked:summary.counts.openBlocked,archived:summary.counts.archivedOnce||0,awaitingDelivery:summary.counts.awaitingDelivery,
   duplicateOpen:summary.counts.duplicateOpen,invalid:summary.counts.invalidRecords,
   postsOver24h:actualPosts.filter(r=>+now-Date.parse(r.firstSeenAt)>=86400000).length,
   uniquePostMediaIDs:new Set(actualPosts.map(x=>x.item?.id).filter(Boolean)).size,
   ads:rows.length-actualPosts.length,posts:actualPosts.length,uniquePostKeys:new Set(actualPosts.map(x=>x.key)).size,
   open:summary.metaWork,unresolved:metaWorkSummary(matched,now,hold),additional:metaWorkSummary(newRows,now,hold),
   over24h:summary.counts.over24HoursOperational,balance:summary.balanceStatus,closed};
 assert.equal(out.active,matched.length+newRows.length);
 assert.equal(out.original,matched.length+Object.values(closed).reduce((a,b)=>a+b,0));
 return out;
}
try{console.log('AUDIT',JSON.stringify(check()));}catch{console.error('Aggregate check failed');process.exitCode=1;}
