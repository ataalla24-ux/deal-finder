import fs from 'node:fs';
import {discoveryProcessingSummary} from './discovery-work.mjs';
import {archivedVersion,needsSettlement} from '../scraper/discovery-archive.js';
import {loadDiscoveryState,discoveryReceiptKey} from '../scraper/discovery-work-state.js';
import {archivedCollectorRows} from '../scraper/discovery-collector-state.js';
import {discoveryCandidateHash,discoveryDeliveryReceipt} from '../scraper/discovery-work-handoff.js';
const token=r=>discoveryReceiptKey(r.key,r.version), start=Date.parse('2026-12-28T20:09:30.753Z'), now=Date.now();
const reason=r=>['superseded-version','version-changed','age-window-unreviewed','review-window-ended','historical-current-proof-required','metadata-missing','model-receipt-pending','media-or-evidence-missing','pending','unclassified','candidate-handoff-pending','model-submitted','uncertain-model','historical-media-incomplete','ad-evidence-pending','ad-received','media-retry','carousel-visual-coverage','carousel-next','model-deferred','original-evidence-required','provider-hold','model-error','ocr-pending','awaiting-selection','expired','delivered','no-concrete-offer','missing-original','non-vienna-location','truncated-text','ocr-deferred','visual-coverage','carousel-incomplete','packet','missing-text'].includes(r?.reason) ? r.reason:'other';
function stat(source,root,at){
 const s=loadDiscoveryState(source,{root}),arch=archivedCollectorRows(source,s), keys=new Map(),pending=new Set(s.receiptPending||[]);
 if(s.inFlight)pending.add(token(s.inFlight));
 const counts=discoveryProcessingSummary(source,s,new Date(at)).counts;
 for (const [k,rows] of Object.entries({queue:s.queue,delivery:s.outbox,decided:Object.values(s.decisions||{})}))for(const r of rows){
   const t=token(r),rec=s.receipts[t],tag=archivedVersion(source,r.key,r.version);
   const group=k!=='queue'?k:['superseded-version','version-changed','age-window-unreviewed','review-window-ended'].includes(r.reason)?'history':r.parked||['metadata-missing','historical-current-proof-required'].includes(r.reason)?'parked':arch.has(r)?'archive':'active';
   keys.set(t,{r,group,tag,pending:pending.has(t),rec,aged:at-Date.parse(r.firstSeenAt)>=86400000});
 }
 if([...keys.values()].filter(x=>x.group==='active'&&x.aged).length!==counts.over24HoursOperational)throw Error('totals');
 return {s,keys,counts};
}
const inc=(f,k)=>f[k]=(f[k]||0)+1;
function group(x){
 const r=x.r;
 if(x.group!=='active')return x.group;
 return x.pending||['submitted','uncertain'].includes(r.model?.status)?'model':
   needsSettlement(r)||x.rec?.stage==='candidate-retained'?'candidate':'ordinary';
}
function run(){
 const tally={};
 for(const source of ['meta-instagram','instagram-ai']){
  const a=stat(source,'frozen',start),b=stat(source,'.',now),before=stat(source,'early',Date.parse('2026-12-28T19:31:19.542Z'));
  const all=[...a.keys].filter(([,v])=>v.aged&&v.group==='active');
  if(all.length!==(source==='instagram-ai'?3:45))throw Error('wrong snapshot');
  const obj=tally[source]={atCut:all.length,active:b.counts.openOperational,over24:b.counts.over24HoursOperational,invalid:b.counts.invalidRecords,transition:{},live:{},additionalAged:{},pending:b.counts.pendingModelReceipts,delivery:b.counts.awaitingDelivery};
  for(const [t,x]of all){
   const y=b.keys.get(t);
   inc(obj.transition,[before.keys.get(t)?.group||'new',group(x),reason(x.r),y?group(y):'missing',reason(y?.r)].join('/'));
  }
  for(const [t,x] of b.keys){
   if(!x.aged||x.group!=='active')continue;
   const r=x.r, row=r.item||{},e=r.evidence||{},d=r.deal||r.revisedCandidate?.deal||r.retainedCandidate?.deal;
   const expired=Date.parse(row.timestamp)<now-7*864e5;
   const prev=[...b.keys.values()].filter(v=>v.r.key===r.key&&v.r.version!==r.version);
   const sha=d&&discoveryCandidateHash(d);
   const match=!!sha && Object.entries(b.s.receipts||{}).some(([k,v])=>v.candidateHash===sha&&discoveryDeliveryReceipt(k,v));
   const parts=[group(x),reason(r),x.tag?'tagged':'untagged',r.kind==='ad'?'ad':row.id?'post':'other',expired?'7d+':row.timestamp?'recent':'undated'];
   const flags={pending:x.pending,submitted:r.model?.status==='submitted',uncertain:r.model?.status==='uncertain',response:!!(r.model?.response||r.model?.responseId||r.model?.result),rDeal:!!r.deal,retained:!!r.retainedCandidate,revised:!!r.revisedCandidate,retainedReceipt:x.rec?.stage==='candidate-retained',exactReceipt:!!x.rec&&discoveryDeliveryReceipt(t,x.rec),match,history:!!r.historicalMedia,ai:!!e.ai,aiFailed:!!e.aiError,needsReceipt:!!e.aiFailure?.needsReceipt,evidence:!!r.evidence,decision:!!e.localDecision,stored:!!b.s.mediaCache?.[row.id],sameKey:prev.length>0,otherDelivered:prev.some(v=>v.rec&&discoveryDeliveryReceipt(token(v.r),v.rec)),otherCandidate:prev.some(v=>v.group==='delivery'),coverage:!!r.mediaLastAttemptAt,hasMedia:!!row.media_url,hasCaption:!!row.caption,children:!!row.children?.data?.length};
   inc(all.some(([k])=>k===t)?obj.live:obj.additionalAged,[...parts,...Object.keys(flags).filter(k=>flags[k])].join('/'));
  }
 }
 const fc=stat('firecrawl2','.',now),f=fc.s;
 tally.firecrawl={active:!!f.activeAgentJob,pause:f.searchRetryAt>now,open:fc.counts.openOperational,delivery:fc.counts.awaitingDelivery,invalid:fc.counts.invalidRecords,stages:{}};
 for(const x of fc.keys.values())if(x.group==='active')inc(tally.firecrawl.stages,[reason(x.r),x.r.item?.kind==='agent'?'agent':'index',x.aged?'aged':'recent'].join('/'));
 return tally;
}
try{console.log('AUDIT',JSON.stringify(run()));}catch{console.error('Aggregate check failed');process.exitCode=1}
